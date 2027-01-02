import type { ChatJsonObject } from "@astra-conductor/core/internal";
import type { Dirent } from "node:fs";
import { lstat, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { toCanonicalPathKey, validateAndNormalizeFilePath } from "../path-guard.js";
import {
  createToolError,
  type FileDisplayLocation,
  type InputValidationResult,
  type LocalToolDefinition,
  type LocalToolError,
  type LocalToolExecutionContext,
  type LocalToolHandlerOutcome,
  type NormalizedPathTarget,
  type PreDispatchCheckResult,
} from "../types.js";
import { resolveAndAuthorizeFileTarget, sanitizeWithPolicy } from "./revision.js";

export interface FilesListInput {
  readonly directoryId?: string;
  readonly path?: string;
  readonly recursive: boolean;
  readonly maxDepth: number;
  readonly glob?: string;
  readonly limit: number;
}

export interface FilesListEntry {
  readonly directoryId: string;
  readonly relativePath: string;
  readonly kind: "file" | "directory";
  readonly sizeBytes?: number;
}

interface CompiledGlob {
  readonly matchFullPath: boolean;
  readonly regex: RegExp;
}

const DEFAULT_MAX_DEPTH = 3;
const MIN_MAX_DEPTH = 1;
const MAX_MAX_DEPTH = 8;
const DEFAULT_LIMIT = 200;
const MIN_LIMIT = 1;
const MAX_LIMIT = 500;

export const FILES_LIST_SCHEMA: ChatJsonObject = {
  type: "object",
  additionalProperties: false,
  properties: {
    directoryId: {
      type: "string",
      description:
        "Optional logical directory scope (e.g. 'chat-temp' or 'attachments' in Chat mode).",
    },
    path: {
      type: "string",
      description: "Target directory path. Defaults to '.' (scope root).",
    },
    recursive: {
      type: "boolean",
      description: "Whether to traverse subdirectories recursively. Defaults to false.",
    },
    maxDepth: {
      type: "integer",
      minimum: MIN_MAX_DEPTH,
      maximum: MAX_MAX_DEPTH,
      description: "Maximum traversal depth when recursive is true (1..8, default 3).",
    },
    glob: {
      type: "string",
      description: "Optional glob filter supporting *, ?, and **.",
    },
    limit: {
      type: "integer",
      minimum: MIN_LIMIT,
      maximum: MAX_LIMIT,
      description: "Maximum number of entries to return (1..500, default 200).",
    },
  },
};

function compareAscii(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function compileGlobPattern(pattern: string): CompiledGlob {
  const normalized = pattern.replace(/\\/g, "/");
  const matchFullPath = normalized.includes("/");
  let out = "^";
  let i = 0;
  while (i < normalized.length) {
    const ch = normalized[i]!;
    if (ch === "*") {
      if (normalized[i + 1] === "*") {
        while (normalized[i] === "*") i += 1;
        if (normalized[i] === "/") {
          out += "(?:.*/)?";
          i += 1;
        } else {
          out += ".*";
        }
      } else {
        out += "[^/]*";
        i += 1;
      }
    } else if (ch === "?") {
      out += "[^/]";
      i += 1;
    } else {
      out += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      i += 1;
    }
  }
  out += "$";
  return { matchFullPath, regex: new RegExp(out) };
}

function matchesGlob(
  compiled: CompiledGlob,
  relativeFromListedDir: string,
  entryName: string,
): boolean {
  const candidate = compiled.matchFullPath ? relativeFromListedDir : entryName;
  return compiled.regex.test(candidate);
}

function parseOptionalBoundedInt(
  raw: unknown,
  field: string,
  min: number,
  max: number,
  fallback: number,
):
  | { readonly ok: true; readonly value: number }
  | { readonly ok: false; readonly error: LocalToolError } {
  if (raw === undefined) return { ok: true, value: fallback };
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < min || raw > max) {
    return {
      ok: false,
      error: createToolError(
        "INVALID_ARGUMENT",
        `Field '${field}' must be an integer between ${min} and ${max}.`,
      ),
    };
  }
  return { ok: true, value: raw };
}

function validateOptionalListFlags(raw: Record<string, unknown>): LocalToolError | null {
  if (raw.directoryId !== undefined && typeof raw.directoryId !== "string") {
    return createToolError("INVALID_ARGUMENT", "Field 'directoryId' must be a string.");
  }
  if (raw.path !== undefined && typeof raw.path !== "string") {
    return createToolError("INVALID_ARGUMENT", "Field 'path' must be a string.");
  }
  if (raw.recursive !== undefined && typeof raw.recursive !== "boolean") {
    return createToolError("INVALID_ARGUMENT", "Field 'recursive' must be a boolean.");
  }
  if (raw.glob !== undefined && (typeof raw.glob !== "string" || raw.glob.length === 0)) {
    return createToolError(
      "INVALID_ARGUMENT",
      "Field 'glob' must be a non-empty string.",
    );
  }
  return null;
}

function validateFilesListInput(
  raw: Record<string, unknown>,
): InputValidationResult<FilesListInput> {
  const basicErr = validateOptionalListFlags(raw);
  if (basicErr) return { ok: false, error: basicErr };

  const maxDepth = parseOptionalBoundedInt(
    raw.maxDepth,
    "maxDepth",
    MIN_MAX_DEPTH,
    MAX_MAX_DEPTH,
    DEFAULT_MAX_DEPTH,
  );
  if (!maxDepth.ok) return maxDepth;

  const limit = parseOptionalBoundedInt(
    raw.limit,
    "limit",
    MIN_LIMIT,
    MAX_LIMIT,
    DEFAULT_LIMIT,
  );
  if (!limit.ok) return limit;

  return {
    ok: true,
    value: {
      ...(typeof raw.directoryId === "string" ? { directoryId: raw.directoryId } : {}),
      ...(typeof raw.path === "string" ? { path: raw.path } : {}),
      recursive: typeof raw.recursive === "boolean" ? raw.recursive : false,
      maxDepth: maxDepth.value,
      ...(typeof raw.glob === "string" ? { glob: raw.glob } : {}),
      limit: limit.value,
    },
  };
}

function isVirtualRootListing(
  input: FilesListInput,
  ctx: LocalToolExecutionContext,
): boolean {
  if (!input.directoryId) return false;
  if (input.path !== undefined && input.path !== "" && input.path !== ".") return false;
  return ctx.filePolicy.listVirtualEntries?.(input.directoryId) !== undefined;
}

function joinPosixRelative(baseRel: string, childRel: string): string {
  if (!baseRel || baseRel === ".") return childRel;
  return `${baseRel.replace(/\/+$/, "")}/${childRel}`;
}

function buildVirtualScopeOutcome(
  directoryId: string,
  limit: number,
  compiledGlob: CompiledGlob | undefined,
  ctx: LocalToolExecutionContext,
): LocalToolHandlerOutcome {
  const virtualAll = ctx.filePolicy.listVirtualEntries?.(directoryId) ?? [];
  const filtered: FilesListEntry[] = virtualAll
    .filter(
      entry =>
        !compiledGlob ||
        matchesGlob(
          compiledGlob,
          entry.relativePath,
          path.posix.basename(entry.relativePath),
        ),
    )
    .map(entry => ({
      directoryId: entry.directoryId,
      relativePath: entry.relativePath,
      kind: entry.kind,
      ...(entry.sizeBytes !== undefined ? { sizeBytes: entry.sizeBytes } : {}),
    }));
  filtered.sort((a, b) => compareAscii(a.relativePath, b.relativePath));
  const truncated = filtered.length > limit;
  const entries = truncated ? filtered.slice(0, limit) : filtered;
  return {
    status: "completed",
    truncated,
    data: {
      directoryId,
      basePath: ".",
      entries,
      totalReturned: entries.length,
      truncated,
      skippedSymlinks: 0,
    },
    summaryText: `Listed ${entries.length} entries in ${directoryId}:.`,
    outputPreview: `entries=${entries.length}, truncated=${truncated}`,
  };
}

interface InspectedEntry {
  readonly kind: "file" | "directory" | null;
  readonly sizeBytes?: number;
  readonly recurseRealPath?: string;
  readonly skippedSymlink: boolean;
}

async function inspectSymlinkDirent(
  childDiskPath: string,
  directoryId: string,
  isRecursiveWithinLimit: boolean,
  ctx: LocalToolExecutionContext,
): Promise<InspectedEntry> {
  const validatedLink = validateAndNormalizeFilePath({
    rawPath: childDiskPath,
    directoryId,
    resolveRealPath: true,
  });
  if (!validatedLink.ok) {
    return { kind: null, skippedSymlink: true };
  }
  const decision = ctx.filePolicy.authorize(validatedLink.target, "list", {
    toolName: "files_list",
  });
  if (decision.decision !== "allow") {
    return { kind: null, skippedSymlink: true };
  }
  try {
    const linkTargetStat = await stat(validatedLink.target.realPath);
    if (linkTargetStat.isDirectory()) {
      return { kind: "directory", skippedSymlink: isRecursiveWithinLimit };
    }
    if (linkTargetStat.isFile()) {
      return { kind: "file", sizeBytes: linkTargetStat.size, skippedSymlink: false };
    }
    return { kind: null, skippedSymlink: true };
  } catch {
    return { kind: null, skippedSymlink: true };
  }
}

async function inspectDirent(
  dirent: Dirent,
  childDiskPath: string,
  directoryId: string,
  isRecursiveWithinLimit: boolean,
  ctx: LocalToolExecutionContext,
): Promise<InspectedEntry> {
  if (dirent.isSymbolicLink()) {
    return inspectSymlinkDirent(childDiskPath, directoryId, isRecursiveWithinLimit, ctx);
  }
  if (dirent.isDirectory()) {
    return { kind: "directory", recurseRealPath: childDiskPath, skippedSymlink: false };
  }
  if (dirent.isFile()) {
    let sizeBytes: number | undefined;
    try {
      const fileStat = await lstat(childDiskPath);
      sizeBytes = fileStat.size;
    } catch {
      // Ignore transient stat errors.
    }
    return {
      kind: "file",
      ...(sizeBytes !== undefined ? { sizeBytes } : {}),
      skippedSymlink: false,
    };
  }
  return { kind: null, skippedSymlink: false };
}

interface WalkResult {
  readonly completed: boolean;
  readonly entries: FilesListEntry[];
  readonly skippedSymlinks: number;
}

async function collectDirectoryEntries(
  rootRealPath: string,
  displayLocation: FileDisplayLocation,
  input: FilesListInput,
  compiledGlob: CompiledGlob | undefined,
  ctx: LocalToolExecutionContext,
): Promise<WalkResult> {
  const collected: FilesListEntry[] = [];
  let skippedSymlinks = 0;
  const maxDepthAllowed = input.recursive ? input.maxDepth : 1;
  const visitedDirs = new Set<string>([toCanonicalPathKey(rootRealPath)]);

  function maybePushEntry(
    inspected: InspectedEntry,
    childRelFromListed: string,
    entryName: string,
  ): void {
    if (inspected.kind === null) return;
    if (compiledGlob && !matchesGlob(compiledGlob, childRelFromListed, entryName)) return;
    collected.push({
      directoryId: displayLocation.directoryId,
      relativePath: joinPosixRelative(displayLocation.relativePath, childRelFromListed),
      kind: inspected.kind,
      ...(inspected.kind === "file" && inspected.sizeBytes !== undefined
        ? { sizeBytes: inspected.sizeBytes }
        : {}),
    });
  }

  async function walk(
    currentDirRealPath: string,
    relFromListedPosix: string,
    depth: number,
  ): Promise<boolean> {
    if (ctx.signal.aborted) return false;
    let dirents: Dirent[];
    try {
      dirents = await readdir(currentDirRealPath, { withFileTypes: true });
    } catch {
      return true;
    }

    dirents.sort((a, b) => compareAscii(a.name, b.name));

    for (const dirent of dirents) {
      if (ctx.signal.aborted) return false;
      const childDiskPath = path.join(currentDirRealPath, dirent.name);
      const childRelFromListed = relFromListedPosix
        ? `${relFromListedPosix}/${dirent.name}`
        : dirent.name;
      const inspected = await inspectDirent(
        dirent,
        childDiskPath,
        displayLocation.directoryId,
        input.recursive && depth < maxDepthAllowed,
        ctx,
      );
      if (inspected.skippedSymlink) skippedSymlinks += 1;
      maybePushEntry(inspected, childRelFromListed, dirent.name);

      if (inspected.recurseRealPath && depth < maxDepthAllowed) {
        const dirKey = toCanonicalPathKey(inspected.recurseRealPath);
        if (!visitedDirs.has(dirKey)) {
          visitedDirs.add(dirKey);
          if (!(await walk(inspected.recurseRealPath, childRelFromListed, depth + 1))) {
            return false;
          }
        }
      }
    }
    return true;
  }

  const completed = await walk(rootRealPath, "", 1);
  return { completed, entries: collected, skippedSymlinks };
}

async function verifyListRootDirectory(
  target: NormalizedPathTarget,
  displayLocation: FileDisplayLocation,
  ctx: LocalToolExecutionContext,
): Promise<LocalToolHandlerOutcome | null> {
  try {
    const rootStat = await stat(target.realPath);
    if (!rootStat.isDirectory()) {
      return {
        status: "failed",
        error: createToolError(
          "INVALID_ARGUMENT",
          "Target path is a file, not a directory; use files_read instead.",
        ),
        summaryText: `files_list invalid target: ${displayLocation.relativePath}`,
      };
    }
    return null;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" && ctx.filePolicy.isUninitializedAllowedDirectory?.(target)) {
      return {
        status: "completed",
        truncated: false,
        data: {
          directoryId: displayLocation.directoryId,
          basePath: displayLocation.relativePath,
          entries: [],
          totalReturned: 0,
          truncated: false,
          skippedSymlinks: 0,
        },
        summaryText: `Listed 0 entries in ${displayLocation.directoryId}:${displayLocation.relativePath}`,
        outputPreview: "entries=0, truncated=false",
      };
    }
    return {
      status: "failed",
      error:
        code === "ENOENT"
          ? createToolError(
              "NOT_FOUND",
              `Directory not found: ${displayLocation.directoryId}:${displayLocation.relativePath}`,
            )
          : createToolError(
              "INTERNAL_ERROR",
              sanitizeWithPolicy(ctx, `Failed to inspect directory (${code ?? "IO"}).`),
            ),
      summaryText:
        code === "ENOENT"
          ? `files_list not found: ${displayLocation.relativePath}`
          : "files_list failed",
    };
  }
}

export const filesListTool: LocalToolDefinition<FilesListInput> = {
  name: "files_list",
  standardName: "files_list",
  description:
    "List files and directories inside an authorized directory with optional recursion, glob filter, and ASCII stable sorting.",
  category: "file-read",
  concurrencyMode: "parallel-read",
  allowedModes: ["chat", "work"],
  parameters: FILES_LIST_SCHEMA,
  validateInput: validateFilesListInput,
  prepareDispatch(input, ctx): PreDispatchCheckResult {
    if (isVirtualRootListing(input, ctx)) return { ok: true };
    const auth = resolveAndAuthorizeFileTarget({
      rawPath: input.path,
      directoryId: input.directoryId,
      allowEmpty: true,
      intent: "list",
      toolName: "files_list",
      ctx,
    });
    if (!auth.ok) return auth;
    return { ok: true, lock: { canonicalPath: auth.target.realPath, mode: "read" } };
  },
  async execute(input, ctx): Promise<LocalToolHandlerOutcome> {
    if (ctx.signal.aborted) {
      return {
        status: "cancelled",
        error: createToolError("CANCELLED", "files_list cancelled before execution."),
        summaryText: "files_list cancelled",
      };
    }

    const compiledGlob = input.glob ? compileGlobPattern(input.glob) : undefined;
    if (isVirtualRootListing(input, ctx) && input.directoryId) {
      return buildVirtualScopeOutcome(input.directoryId, input.limit, compiledGlob, ctx);
    }

    const auth = resolveAndAuthorizeFileTarget({
      rawPath: input.path,
      directoryId: input.directoryId,
      allowEmpty: true,
      intent: "list",
      toolName: "files_list",
      ctx,
    });
    if (!auth.ok) {
      return {
        status: "failed",
        error: auth.error,
        summaryText: `files_list denied: ${auth.error.code}`,
      };
    }

    const earlyOutcome = await verifyListRootDirectory(
      auth.target,
      auth.displayLocation,
      ctx,
    );
    if (earlyOutcome) return earlyOutcome;

    const walked = await collectDirectoryEntries(
      auth.target.realPath,
      auth.displayLocation,
      input,
      compiledGlob,
      ctx,
    );
    if (!walked.completed || ctx.signal.aborted) {
      return {
        status: "cancelled",
        error: createToolError("CANCELLED", "files_list cancelled during traversal."),
        summaryText: "files_list cancelled",
      };
    }

    walked.entries.sort((a, b) => compareAscii(a.relativePath, b.relativePath));
    const truncated = walked.entries.length > input.limit;
    const entries = truncated ? walked.entries.slice(0, input.limit) : walked.entries;

    return {
      status: "completed",
      truncated,
      data: {
        directoryId: auth.displayLocation.directoryId,
        basePath: auth.displayLocation.relativePath,
        entries,
        totalReturned: entries.length,
        truncated,
        skippedSymlinks: walked.skippedSymlinks,
      },
      summaryText: `Listed ${entries.length} entries in ${auth.displayLocation.directoryId}:${auth.displayLocation.relativePath}${truncated ? " (truncated)" : ""}`,
      outputPreview: entries
        .slice(0, 12)
        .map(e => `${e.kind === "directory" ? "[dir] " : ""}${e.relativePath}`)
        .join("\n"),
    };
  },
};
