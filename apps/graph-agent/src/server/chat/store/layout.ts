import { hasC0Control } from "@astra-conductor/contract/common";
import { randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  realpathSync,
  rmSync,
  writeFileSync,
  type Stats,
} from "node:fs";
import path from "node:path";
import type { UserDataDirectoryLayout } from "../ports.js";
import { ChatStoreError } from "./ChatStoreError.js";

const MAX_DATA_DIRECTORY_PATH_LENGTH = 4096;
const WINDOWS_ABSOLUTE_PATH_PATTERN = /^(?:[a-zA-Z]:[\\/]|\\\\[^\\]+\\[^\\]+)/;

export interface PrepareUserDataDirectoryOptions {
  /** Profile root (`<graphAgentDataRoot>`). If provided, enforces overlap protection while explicitly allowing `<graphAgentDataRoot>/data`. */
  graphAgentDataRoot?: string;
  /** Additional forbidden directories (e.g. shared vault directory) that must not overlap `<userDataDir>`. */
  forbiddenDirectories?: readonly string[];
  /** Whether to create optional reserved sub-buckets on initialization. Defaults to false (`objects/` is always created). */
  createReservedSubdirs?: boolean;
}

function normalizeCanonicalKey(resolvedPath: string): string {
  const normalized =
    path.resolve(resolvedPath).replace(/[\\/]+$/, "") || path.parse(resolvedPath).root;
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

/**
 * Computes the default user data directory `<graphAgentDataRoot>/data` without performing I/O.
 */
export function defaultUserDataDirectory(graphAgentDataRoot: string): string {
  return path.join(path.resolve(graphAgentDataRoot), "data");
}

/**
 * Pure zero-I/O path layout helper for `<userDataDir>`.
 */
export function createUserDataDirectoryLayout(root: string): UserDataDirectoryLayout {
  const resolvedRoot = path.resolve(root);
  return {
    root: resolvedRoot,
    canonicalKey: normalizeCanonicalKey(resolvedRoot),
    stateDbPath: path.join(resolvedRoot, "state.sqlite3"),
    objectsDir: path.join(resolvedRoot, "objects"),
    memoriesDir: path.join(resolvedRoot, "memories"),
    skillsDir: path.join(resolvedRoot, "skills"),
    promptsDir: path.join(resolvedRoot, "prompts"),
    artifactsDir: path.join(resolvedRoot, "artifacts"),
    cacheDir: path.join(resolvedRoot, "cache"),
    chatTempDir: path.join(resolvedRoot, "chat-temp"),
    lockFilePath: path.join(resolvedRoot, ".graph-agent-data.lock"),
  };
}

function isSameOrInside(parent: string, child: string): boolean {
  const parentKey = normalizeCanonicalKey(parent);
  const childKey = normalizeCanonicalKey(child);
  if (parentKey === childKey) return true;
  const rel = path.relative(parentKey, childKey);
  return !path.isAbsolute(rel) && rel !== "" && rel.split(path.sep)[0] !== "..";
}

function isRootDirectory(resolvedPath: string): boolean {
  const parsed = path.parse(resolvedPath);
  return normalizeCanonicalKey(parsed.root) === normalizeCanonicalKey(resolvedPath);
}

/**
 * Validates raw user data directory path syntax (fail-closed, no I/O).
 */
export function validateUserDataDirectoryPathSyntax(rawPath: string): string {
  if (
    typeof rawPath !== "string" ||
    !rawPath.trim() ||
    rawPath.length > MAX_DATA_DIRECTORY_PATH_LENGTH ||
    hasC0Control(rawPath) ||
    !path.isAbsolute(rawPath)
  ) {
    throw new ChatStoreError(
      "INVALID_DATA_DIRECTORY_PATH",
      "用户数据目录必须为合法的绝对路径且不含控制字符",
    );
  }
  if (process.platform === "win32" && !WINDOWS_ABSOLUTE_PATH_PATTERN.test(rawPath)) {
    throw new ChatStoreError(
      "INVALID_DATA_DIRECTORY_PATH",
      "Windows 用户数据目录必须为有效的盘符绝对路径或 UNC 路径",
    );
  }
  const resolved = path.resolve(rawPath);
  if (isRootDirectory(resolved)) {
    throw new ChatStoreError(
      "DATA_DIRECTORY_OVERLAPS_FORBIDDEN_PATH",
      "用户数据目录不能为文件系统根目录",
    );
  }
  return resolved;
}

function pathsOverlap(first: string, second: string): boolean {
  return isSameOrInside(first, second) || isSameOrInside(second, first);
}

function resolveCanonicalOrAbsolute(dir: string): string {
  return existsSync(dir) ? realpathSync(dir) : path.resolve(dir);
}

function verifyExistingPathEntry(
  cursor: string,
  stat: Stats,
  resolvedTarget: string,
  isTargetItself: boolean,
): void {
  if (isTargetItself) {
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new ChatStoreError(
        "INVALID_DATA_DIRECTORY_PATH",
        `用户数据目录不能是文件或符号链接：${resolvedTarget}`,
      );
    }
    return;
  }

  if (stat.isSymbolicLink()) {
    try {
      const resolvedAncestor = realpathSync(cursor);
      if (!lstatSync(resolvedAncestor).isDirectory()) {
        throw new ChatStoreError(
          "INVALID_DATA_DIRECTORY_PATH",
          `用户数据目录父级路径不是有效目录：${cursor}`,
        );
      }
    } catch (error) {
      if (error instanceof ChatStoreError) throw error;
      throw new ChatStoreError(
        "INVALID_DATA_DIRECTORY_PATH",
        `用户数据目录父级存在失效符号链接：${cursor}`,
        { cause: error },
      );
    }
    return;
  }

  if (!stat.isDirectory()) {
    throw new ChatStoreError(
      "INVALID_DATA_DIRECTORY_PATH",
      `用户数据目录父级路径不是目录：${cursor}`,
    );
  }
}

/**
 * Inspects ancestor chain up to the deepest existing path to ensure fail-closed handling
 * of symlinks, broken reparse points, unmounted drives, and non-directory targets.
 */
function verifyPathChainAndResolve(resolvedTarget: string): string {
  const parsed = path.parse(resolvedTarget);
  if (!existsSync(parsed.root)) {
    throw new ChatStoreError(
      "DATA_DIRECTORY_UNAVAILABLE",
      `用户数据目录所在挂载点或磁盘不可用：${resolvedTarget}`,
    );
  }

  const missingSegments: string[] = [];
  let cursor = resolvedTarget;
  while (true) {
    let stat: Stats;
    try {
      stat = lstatSync(cursor);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        const parent = path.dirname(cursor);
        if (parent === cursor) {
          throw new ChatStoreError(
            "DATA_DIRECTORY_UNAVAILABLE",
            `用户数据目录根路径不可访问：${resolvedTarget}`,
            { cause: error },
          );
        }
        missingSegments.unshift(path.basename(cursor));
        cursor = parent;
        continue;
      }
      throw new ChatStoreError(
        "DATA_DIRECTORY_UNAVAILABLE",
        `无法访问用户数据目录路径：${cursor}`,
        { cause: error },
      );
    }

    verifyExistingPathEntry(cursor, stat, resolvedTarget, missingSegments.length === 0);

    try {
      const realCursor = realpathSync(cursor);
      return missingSegments.length === 0
        ? realCursor
        : path.join(realCursor, ...missingSegments);
    } catch (error) {
      throw new ChatStoreError(
        "INVALID_DATA_DIRECTORY_PATH",
        `用户数据目录路径解析失败：${cursor}`,
        { cause: error },
      );
    }
  }
}

function assertNoForbiddenOverlap(
  canonicalTarget: string,
  options?: PrepareUserDataDirectoryOptions,
): void {
  if (options?.graphAgentDataRoot) {
    const profileRoot = resolveCanonicalOrAbsolute(options.graphAgentDataRoot);
    const allowedDefault = path.join(profileRoot, "data");
    const isAllowedDefault =
      normalizeCanonicalKey(canonicalTarget) === normalizeCanonicalKey(allowedDefault);

    if (!isAllowedDefault) {
      const credentialSharingDir = path.join(profileRoot, "credential-sharing");
      if (
        pathsOverlap(canonicalTarget, profileRoot) ||
        pathsOverlap(canonicalTarget, credentialSharingDir)
      ) {
        throw new ChatStoreError(
          "DATA_DIRECTORY_OVERLAPS_FORBIDDEN_PATH",
          "用户数据目录不能与 Profile 根目录、其祖先目录或凭据共享目录重叠",
        );
      }
    }
  }

  for (const forbidden of options?.forbiddenDirectories ?? []) {
    if (!forbidden) continue;
    const canonicalForbidden = resolveCanonicalOrAbsolute(forbidden);
    if (pathsOverlap(canonicalForbidden, canonicalTarget)) {
      throw new ChatStoreError(
        "DATA_DIRECTORY_OVERLAPS_FORBIDDEN_PATH",
        "用户数据目录不能与受保护的凭据库目录重叠",
      );
    }
  }
}

function probeDirectoryWritable(directory: string): void {
  const probeFile = path.join(directory, `.graph-agent-write-probe-${randomUUID()}.tmp`);
  let fd: number | undefined;
  try {
    fd = openSync(probeFile, "wx", 0o600);
    writeFileSync(fd, "ok");
    fsyncSync(fd);
  } catch (error) {
    throw new ChatStoreError(
      "DATA_DIRECTORY_NOT_WRITABLE",
      `用户数据目录不可写：${directory}`,
      { cause: error },
    );
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close error during cleanup.
      }
    }
    try {
      rmSync(probeFile, { force: true });
    } catch {
      // Ignore cleanup error.
    }
  }
}

/**
 * Validates `<userDataDir>` fail-closed, creates the root and `objects/` directories,
 * probes write permissions, and returns the canonical layout.
 */
export function validateAndPrepareUserDataDirectory(
  rawRoot: string,
  options?: PrepareUserDataDirectoryOptions,
): UserDataDirectoryLayout {
  const resolvedSyntax = validateUserDataDirectoryPathSyntax(rawRoot);
  const canonicalTarget = verifyPathChainAndResolve(resolvedSyntax);
  assertNoForbiddenOverlap(canonicalTarget, options);

  try {
    mkdirSync(canonicalTarget, { recursive: true });
  } catch (error) {
    throw new ChatStoreError(
      "DATA_DIRECTORY_NOT_WRITABLE",
      `无法创建用户数据目录：${canonicalTarget}`,
      { cause: error },
    );
  }

  // Re-verify target is a real directory and not a symlink after creation.
  let finalRealPath: string;
  try {
    const stat = lstatSync(canonicalTarget);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new ChatStoreError(
        "INVALID_DATA_DIRECTORY_PATH",
        `用户数据目录不能是文件或符号链接：${canonicalTarget}`,
      );
    }
    finalRealPath = realpathSync(canonicalTarget);
  } catch (error) {
    if (error instanceof ChatStoreError) throw error;
    throw new ChatStoreError(
      "DATA_DIRECTORY_UNAVAILABLE",
      `用户数据目录校验失败：${canonicalTarget}`,
      { cause: error },
    );
  }

  probeDirectoryWritable(finalRealPath);

  const layout = createUserDataDirectoryLayout(finalRealPath);
  try {
    mkdirSync(layout.objectsDir, { recursive: true });
    if (options?.createReservedSubdirs) {
      mkdirSync(layout.memoriesDir, { recursive: true });
      mkdirSync(layout.skillsDir, { recursive: true });
      mkdirSync(layout.promptsDir, { recursive: true });
      mkdirSync(layout.artifactsDir, { recursive: true });
      mkdirSync(layout.cacheDir, { recursive: true });
    }
  } catch (error) {
    throw new ChatStoreError(
      "DATA_DIRECTORY_NOT_WRITABLE",
      `无法初始化用户数据子目录：${finalRealPath}`,
      { cause: error },
    );
  }

  return layout;
}
