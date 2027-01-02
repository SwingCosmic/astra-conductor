import { hasC0Control } from "@astra-conductor/contract/common";
import { lstatSync, readlinkSync, realpathSync } from "node:fs";
import path from "node:path";
import {
  createToolError,
  MAX_FILE_PATH_LENGTH,
  type LocalToolError,
  type NormalizedPathFeatures,
  type NormalizedPathTarget,
} from "./types.js";

const WINDOWS_DRIVE_ABSOLUTE_RE = /^[a-zA-Z]:[\\/]/;
const WINDOWS_UNC_VALID_RE = /^\\\\([^\\/]+)\\([^\\/]+)(?:[\\/].*)?$/;
const WINDOWS_ILLEGAL_SEGMENT_CHARS_RE = /[<>:"|?*]/;
const LINUX_MOUNT_OR_DEVICE_RE = /^\/(?:mnt|media|dev|proc|sys|run\/media)(?:\/|$)/;
const MAX_SYMLINK_EXPANSION_DEPTH = 32;

export interface ValidateFilePathInput {
  readonly rawPath?: string;
  readonly directoryId?: string;
  /** Base directory used when rawPath is relative (or omitted when allowEmpty is true). */
  readonly baseDir?: string;
  /** Only enabled for files_list, allowing undefined / "" / "." to denote the default directory. */
  readonly allowEmpty?: boolean;
  /** Platform override for deterministic syntax/feature tests. Defaults to process.platform. */
  readonly platform?: NodeJS.Platform;
  /** Whether to inspect the local filesystem for symlinks and realPath. Defaults to true. */
  readonly resolveRealPath?: boolean;
  /** Whether to perform filesystem probing on remote UNC paths. Defaults to false to avoid SMB timeouts. */
  readonly probeUnc?: boolean;
}

export type ValidateFilePathResult =
  | { readonly ok: true; readonly target: NormalizedPathTarget }
  | { readonly ok: false; readonly error: LocalToolError };

/**
 * Produces a canonical comparison key for a resolved filesystem path.
 * Normalizes trailing slashes (preserving roots) and lowercases on Windows.
 */
export function toCanonicalPathKey(
  filePath: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const pathMod = platform === "win32" ? path.win32 : path.posix;
  const resolved = pathMod.resolve(filePath);
  const parsed = pathMod.parse(resolved);
  const stripped =
    resolved === parsed.root ? resolved : resolved.replace(/[\\/]+$/, "") || parsed.root;
  return platform === "win32" ? stripped.toLowerCase() : stripped;
}

/**
 * Returns true if candidatePath is identical to or strictly nested within parentPath.
 */
export function isPathSameOrInside(
  parentPath: string,
  candidatePath: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const pathMod = platform === "win32" ? path.win32 : path.posix;
  const parentKey = toCanonicalPathKey(parentPath, platform);
  const candidateKey = toCanonicalPathKey(candidatePath, platform);
  if (parentKey === candidateKey) return true;
  const rel = pathMod.relative(parentKey, candidateKey);
  if (!rel || pathMod.isAbsolute(rel)) return false;
  const firstSegment = rel.split(/[\\/]/)[0];
  return firstSegment !== "..";
}

function hasParentTraversalSegment(rawPath: string): boolean {
  return rawPath.split(/[\\/]+/).some(seg => seg === "..");
}

function isLinuxMountedOrDevicePath(rawPath: string, resolvedPath: string): boolean {
  if (LINUX_MOUNT_OR_DEVICE_RE.test(rawPath.replace(/\\/g, "/"))) return true;
  return LINUX_MOUNT_OR_DEVICE_RE.test(resolvedPath.replace(/\\/g, "/"));
}

function hasIllegalWindowsSegment(fragment: string): boolean {
  return fragment
    .split(/[\\/]+/)
    .some(seg => seg.length > 0 && WINDOWS_ILLEGAL_SEGMENT_CHARS_RE.test(seg));
}

function isInvalidUncPart(part: string): boolean {
  return part === "." || part === ".." || WINDOWS_ILLEGAL_SEGMENT_CHARS_RE.test(part);
}

function validateWindowsUncSyntax(rawPath: string): LocalToolError | null {
  const uncMatch = WINDOWS_UNC_VALID_RE.exec(rawPath);
  if (!uncMatch) {
    return createToolError(
      "INVALID_ARGUMENT",
      "Malformed Windows UNC path: expected \\\\server\\share[\\...].",
    );
  }
  const server = uncMatch[1] ?? "";
  const share = uncMatch[2] ?? "";
  if (isInvalidUncPart(server) || isInvalidUncPart(share)) {
    return createToolError(
      "INVALID_ARGUMENT",
      "Malformed Windows UNC path: invalid server or share segment.",
    );
  }
  const remainder = rawPath.slice(2 + server.length + 1 + share.length);
  if (hasIllegalWindowsSegment(remainder)) {
    return createToolError(
      "INVALID_ARGUMENT",
      "Path contains characters not permitted in Windows file paths.",
    );
  }
  return null;
}

function validateWindowsSyntax(rawPath: string): LocalToolError | null {
  if (rawPath.startsWith("\\\\")) {
    return validateWindowsUncSyntax(rawPath);
  }
  const isDriveAbsolute = WINDOWS_DRIVE_ABSOLUTE_RE.test(rawPath);
  if (!isDriveAbsolute && /^[a-zA-Z]:/.test(rawPath)) {
    return createToolError(
      "INVALID_ARGUMENT",
      "Malformed Windows drive path: drive letter must be followed by a path separator.",
    );
  }
  const remainder = isDriveAbsolute ? rawPath.slice(3) : rawPath;
  if (hasIllegalWindowsSegment(remainder)) {
    return createToolError(
      "INVALID_ARGUMENT",
      "Path contains characters not permitted in Windows file paths.",
    );
  }
  return null;
}

interface RealPathResolution {
  readonly ok: true;
  readonly realPath: string;
  readonly hasSymlinkOrReparsePoint: boolean;
}

interface RealPathLoopError {
  readonly ok: false;
  readonly error: LocalToolError;
}

function hasSymlinkAncestor(startPath: string): boolean {
  let prev = startPath;
  let ancestor = path.dirname(startPath);
  while (ancestor !== prev) {
    try {
      if (lstatSync(ancestor).isSymbolicLink()) return true;
    } catch {
      return false;
    }
    prev = ancestor;
    ancestor = path.dirname(ancestor);
  }
  return false;
}

function findDeepestExistingCursor(resolvedTarget: string):
  | {
      readonly kind: "found";
      readonly cursor: string;
      readonly missingSegments: readonly string[];
      readonly isSymlink: boolean;
    }
  | { readonly kind: "fallback"; readonly realPath: string }
  | { readonly kind: "loop"; readonly error: LocalToolError } {
  const missingSegments: string[] = [];
  let cursor = resolvedTarget;

  while (true) {
    try {
      const stat = lstatSync(cursor);
      return {
        kind: "found",
        cursor,
        missingSegments,
        isSymlink: stat.isSymbolicLink(),
      };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") {
        const parent = path.dirname(cursor);
        if (parent === cursor) {
          return { kind: "fallback", realPath: resolvedTarget };
        }
        missingSegments.unshift(path.basename(cursor));
        cursor = parent;
        continue;
      }
      if (code === "ELOOP") {
        return {
          kind: "loop",
          error: createToolError(
            "INVALID_ARGUMENT",
            "Path contains an unresolvable symbolic link loop.",
          ),
        };
      }
      return { kind: "fallback", realPath: resolvedTarget };
    }
  }
}

function resolveDanglingSymlink(
  cursor: string,
  missingSegments: readonly string[],
  resolvedTarget: string,
  depth: number,
): RealPathResolution | RealPathLoopError {
  try {
    const linkTarget = readlinkSync(cursor);
    const expandedCursor = path.resolve(path.dirname(cursor), linkTarget);
    const expandedFull =
      missingSegments.length === 0
        ? expandedCursor
        : path.join(expandedCursor, ...missingSegments);
    const nested = resolveDeepestRealPath(expandedFull, depth + 1);
    if (!nested.ok) return nested;
    return {
      ok: true,
      realPath: nested.realPath,
      hasSymlinkOrReparsePoint: true,
    };
  } catch {
    return {
      ok: true,
      realPath: resolvedTarget,
      hasSymlinkOrReparsePoint: true,
    };
  }
}

function resolveDeepestRealPath(
  resolvedTarget: string,
  depth = 0,
): RealPathResolution | RealPathLoopError {
  if (depth > MAX_SYMLINK_EXPANSION_DEPTH) {
    return {
      ok: false,
      error: createToolError(
        "INVALID_ARGUMENT",
        "Path contains an unresolvable symbolic link loop.",
      ),
    };
  }

  const probe = findDeepestExistingCursor(resolvedTarget);
  if (probe.kind === "loop") return { ok: false, error: probe.error };
  if (probe.kind === "fallback") {
    return { ok: true, realPath: probe.realPath, hasSymlinkOrReparsePoint: false };
  }

  const hasSymlink = probe.isSymlink || hasSymlinkAncestor(probe.cursor);

  try {
    const realCursor = realpathSync(probe.cursor);
    const joined =
      probe.missingSegments.length === 0
        ? realCursor
        : path.join(realCursor, ...probe.missingSegments);
    return { ok: true, realPath: joined, hasSymlinkOrReparsePoint: hasSymlink };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ELOOP") {
      return {
        ok: false,
        error: createToolError(
          "INVALID_ARGUMENT",
          "Path contains an unresolvable symbolic link loop.",
        ),
      };
    }
    if (probe.isSymlink && (code === "ENOENT" || code === "ENOTDIR")) {
      return resolveDanglingSymlink(
        probe.cursor,
        probe.missingSegments,
        resolvedTarget,
        depth,
      );
    }
    return { ok: true, realPath: resolvedTarget, hasSymlinkOrReparsePoint: hasSymlink };
  }
}

function normalizeRawPathInput(
  input: ValidateFilePathInput,
):
  | { readonly ok: true; readonly effectiveRawPath: string }
  | { readonly ok: false; readonly error: LocalToolError } {
  if (input.rawPath === undefined || input.rawPath === "") {
    if (!input.allowEmpty) {
      return {
        ok: false,
        error: createToolError("INVALID_ARGUMENT", "Path must be a non-empty string."),
      };
    }
    return { ok: true, effectiveRawPath: "." };
  }
  if (typeof input.rawPath !== "string") {
    return {
      ok: false,
      error: createToolError("INVALID_ARGUMENT", "Path must be a string."),
    };
  }
  if (input.rawPath.trim().length === 0) {
    return {
      ok: false,
      error: createToolError("INVALID_ARGUMENT", "Path must not be empty or whitespace."),
    };
  }
  if (input.rawPath.length > MAX_FILE_PATH_LENGTH) {
    return {
      ok: false,
      error: createToolError(
        "INVALID_ARGUMENT",
        `Path length exceeds maximum of ${MAX_FILE_PATH_LENGTH} characters.`,
      ),
    };
  }
  if (input.rawPath.includes("\0") || hasC0Control(input.rawPath)) {
    return {
      ok: false,
      error: createToolError(
        "INVALID_ARGUMENT",
        "Path must not contain NUL bytes or C0 control characters.",
      ),
    };
  }
  return { ok: true, effectiveRawPath: input.rawPath };
}

function resolveLogicalPath(
  effectiveRawPath: string,
  isAbsolute: boolean,
  isWinForeignOnPosix: boolean,
  baseDir: string | undefined,
  pathMod: typeof path.win32 | typeof path.posix,
): string {
  if (isAbsolute) {
    return isWinForeignOnPosix ? effectiveRawPath : pathMod.resolve(effectiveRawPath);
  }
  const base = baseDir ? pathMod.resolve(baseDir) : pathMod.resolve(".");
  return pathMod.resolve(base, effectiveRawPath);
}

function detectIsRootPath(
  effectiveRawPath: string,
  resolvedPath: string,
  pathMod: typeof path.win32 | typeof path.posix,
): boolean {
  if (effectiveRawPath === "/" || effectiveRawPath === "\\") return true;
  const parsed = pathMod.parse(resolvedPath);
  if (parsed.root.length === 0) return false;
  return (
    resolvedPath === parsed.root ||
    resolvedPath.replace(/[\\/]+$/, "") === parsed.root.replace(/[\\/]+$/, "")
  );
}

function detectIsAbsolutePath(
  effectiveRawPath: string,
  platform: NodeJS.Platform,
  pathMod: typeof path.win32 | typeof path.posix,
  isDriveAbsolute: boolean,
  isUncPath: boolean,
): boolean {
  if (isDriveAbsolute || isUncPath || effectiveRawPath.startsWith("/")) return true;
  if (platform === "win32" && effectiveRawPath.startsWith("\\")) return true;
  return pathMod.isAbsolute(effectiveRawPath);
}

function shouldProbeLocalFs(
  input: ValidateFilePathInput,
  platform: NodeJS.Platform,
  isUncPath: boolean,
): boolean {
  if (input.resolveRealPath === false) return false;
  if (platform !== process.platform) return false;
  return !isUncPath || input.probeUnc === true;
}

/**
 * Validates file path syntax and normalizes/annotates path features ONLY.
 *
 * Legal high-risk paths (POSIX root `/`, drive-letter `C:\...`, UNC `\\host\share\...`,
 * Linux `/mnt` or `/dev`, `..` traversal, and symlinks) ALWAYS pass syntax validation here;
 * all access permission decisions are delegated to `IFileAccessPolicy`.
 */
export function validateAndNormalizeFilePath(
  input: ValidateFilePathInput,
): ValidateFilePathResult {
  const platform = input.platform ?? process.platform;
  const pathMod = platform === "win32" ? path.win32 : path.posix;

  const rawCheck = normalizeRawPathInput(input);
  if (!rawCheck.ok) return rawCheck;
  const { effectiveRawPath } = rawCheck;

  if (platform === "win32") {
    const winError = validateWindowsSyntax(effectiveRawPath);
    if (winError) return { ok: false, error: winError };
  }

  const isDriveAbsolute = WINDOWS_DRIVE_ABSOLUTE_RE.test(effectiveRawPath);
  const isUncPath = WINDOWS_UNC_VALID_RE.test(effectiveRawPath);
  const isAbsolute = detectIsAbsolutePath(
    effectiveRawPath,
    platform,
    pathMod,
    isDriveAbsolute,
    isUncPath,
  );

  const resolvedPath = resolveLogicalPath(
    effectiveRawPath,
    isAbsolute,
    platform !== "win32" && (isDriveAbsolute || isUncPath),
    input.baseDir,
    pathMod,
  );

  let realPath = resolvedPath;
  let hasSymlinkOrReparsePoint = false;

  if (shouldProbeLocalFs(input, platform, isUncPath)) {
    const resolvedReal = resolveDeepestRealPath(resolvedPath);
    if (!resolvedReal.ok) return resolvedReal;
    realPath = resolvedReal.realPath;
    hasSymlinkOrReparsePoint = resolvedReal.hasSymlinkOrReparsePoint;
  }

  const features: NormalizedPathFeatures = {
    isAbsolute,
    isRootPath: detectIsRootPath(effectiveRawPath, resolvedPath, pathMod),
    isDriveAbsolute,
    isUncPath,
    isLinuxMountedOrDevicePath: isLinuxMountedOrDevicePath(
      effectiveRawPath,
      resolvedPath,
    ),
    hasParentTraversal: hasParentTraversalSegment(effectiveRawPath),
    hasSymlinkOrReparsePoint,
  };

  return {
    ok: true,
    target: {
      rawPath: input.rawPath ?? "",
      ...(input.directoryId !== undefined ? { directoryId: input.directoryId } : {}),
      resolvedPath,
      realPath,
      features,
    },
  };
}
