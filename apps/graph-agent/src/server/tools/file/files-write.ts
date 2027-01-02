import type { ChatJsonObject } from "@astra-conductor/core/internal";
import { lstat, readFile } from "node:fs/promises";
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
import {
  atomicWriteAndVerifyFile,
  computeFileRevision,
  countLinesFromBytes,
  encodeUtf8WithBomOption,
  hasUtf8Bom,
  resolveAndAuthorizeFileTarget,
  sanitizeWithPolicy,
} from "./revision.js";

export interface FilesWriteInput {
  readonly directoryId?: string;
  readonly path: string;
  readonly mode: "create" | "replace";
  readonly content: string;
  readonly baseRevision?: string;
  readonly createParents: boolean;
}

export const FILES_WRITE_SCHEMA: ChatJsonObject = {
  type: "object",
  additionalProperties: false,
  required: ["path", "mode", "content"],
  properties: {
    directoryId: {
      type: "string",
      description:
        "Optional logical directory scope (defaults to 'chat-temp' in Chat mode).",
    },
    path: {
      type: "string",
      description: "Target file path.",
    },
    mode: {
      type: "string",
      enum: ["create", "replace"],
      description:
        "'create' fails if the target already exists; 'replace' requires a matching baseRevision.",
    },
    content: {
      type: "string",
      description: "Complete UTF-8 text content to write (empty string allowed).",
    },
    baseRevision: {
      type: "string",
      description:
        "Required for mode='replace' (from files_read or prior write receipt); forbidden for mode='create'.",
    },
    createParents: {
      type: "boolean",
      description:
        "Create missing parent directories within authorized scope (default true).",
    },
  },
};

function validateWriteRevisionForMode(
  mode: "create" | "replace",
  baseRevision: unknown,
): LocalToolError | null {
  if (mode === "create") {
    return baseRevision !== undefined
      ? createToolError(
          "INVALID_ARGUMENT",
          "Field 'baseRevision' must not be provided when mode is 'create'.",
        )
      : null;
  }
  if (typeof baseRevision !== "string" || baseRevision.trim().length === 0) {
    return createToolError(
      "INVALID_ARGUMENT",
      "Field 'baseRevision' is required when mode is 'replace'.",
    );
  }
  return null;
}

function validateFilesWriteInput(
  raw: Record<string, unknown>,
): InputValidationResult<FilesWriteInput> {
  if (raw.directoryId !== undefined && typeof raw.directoryId !== "string") {
    return {
      ok: false,
      error: createToolError("INVALID_ARGUMENT", "Field 'directoryId' must be a string."),
    };
  }
  if (typeof raw.path !== "string" || raw.path.trim().length === 0) {
    return {
      ok: false,
      error: createToolError(
        "INVALID_ARGUMENT",
        "Field 'path' must be a non-empty string.",
      ),
    };
  }
  if (raw.mode !== "create" && raw.mode !== "replace") {
    return {
      ok: false,
      error: createToolError(
        "INVALID_ARGUMENT",
        "Field 'mode' must be either 'create' or 'replace'.",
      ),
    };
  }
  if (typeof raw.content !== "string") {
    return {
      ok: false,
      error: createToolError("INVALID_ARGUMENT", "Field 'content' must be a string."),
    };
  }
  const revError = validateWriteRevisionForMode(raw.mode, raw.baseRevision);
  if (revError) return { ok: false, error: revError };

  if (raw.createParents !== undefined && typeof raw.createParents !== "boolean") {
    return {
      ok: false,
      error: createToolError(
        "INVALID_ARGUMENT",
        "Field 'createParents' must be a boolean.",
      ),
    };
  }

  return {
    ok: true,
    value: {
      ...(raw.directoryId !== undefined ? { directoryId: raw.directoryId } : {}),
      path: raw.path,
      mode: raw.mode,
      content: raw.content,
      ...(typeof raw.baseRevision === "string" ? { baseRevision: raw.baseRevision } : {}),
      createParents: raw.createParents ?? true,
    },
  };
}

async function executeCreateWrite(
  input: FilesWriteInput,
  ctx: LocalToolExecutionContext,
): Promise<LocalToolHandlerOutcome> {
  const proposedBytes = encodeUtf8WithBomOption(input.content, false);
  const afterLines = countLinesFromBytes(proposedBytes);

  const writeRes = await atomicWriteAndVerifyFile({
    rawPath: input.path,
    directoryId: input.directoryId,
    mode: "create",
    proposedBytes,
    createParents: input.createParents,
    existingTargetBytes: 0,
    toolName: "files_write",
    ctx,
  });

  if (!writeRes.ok) {
    return {
      status: writeRes.status,
      error: writeRes.error,
      summaryText: `files_write create failed: ${writeRes.error.code}`,
    };
  }

  return {
    status: "completed",
    truncated: false,
    data: {
      outcome: "applied",
      summary: { requestedFiles: 1, changedFiles: 1, unchangedFiles: 0, failedFiles: 0 },
      files: [
        {
          directoryId: writeRes.displayLocation.directoryId,
          relativePath: writeRes.displayLocation.relativePath,
          action: "create",
          beforeRevision: null,
          afterRevision: writeRes.afterRevision,
          beforeBytes: 0,
          afterBytes: writeRes.afterBytes,
          lineDelta: afterLines,
        },
      ],
      verification: writeRes.verification,
    },
    summaryText: `Created ${writeRes.displayLocation.directoryId}:${writeRes.displayLocation.relativePath} (${writeRes.afterBytes} bytes)`,
    outputPreview: `created ${writeRes.displayLocation.relativePath} (${writeRes.afterRevision})`,
  };
}

async function loadExistingForReplace(
  target: NormalizedPathTarget,
  displayLocation: FileDisplayLocation,
  ctx: LocalToolExecutionContext,
): Promise<
  | { readonly ok: true; readonly existingBytes: Buffer }
  | { readonly ok: false; readonly outcome: LocalToolHandlerOutcome }
> {
  let existingStat;
  try {
    existingStat = await lstat(target.resolvedPath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return {
      ok: false,
      outcome: {
        status: "failed",
        error:
          code === "ENOENT"
            ? createToolError(
                "NOT_FOUND",
                `File not found for replace: ${displayLocation.directoryId}:${displayLocation.relativePath}`,
              )
            : createToolError(
                "INTERNAL_ERROR",
                sanitizeWithPolicy(
                  ctx,
                  `Failed to inspect file before replace (${code ?? "IO"}).`,
                ),
              ),
        summaryText:
          code === "ENOENT"
            ? `files_write target not found: ${displayLocation.relativePath}`
            : "files_write failed",
      },
    };
  }

  if (existingStat.isSymbolicLink()) {
    return {
      ok: false,
      outcome: {
        status: "failed",
        error: createToolError(
          "PERMISSION_REQUIRED",
          "Refusing to write through a symbolic link target.",
        ),
        summaryText: `files_write rejected symlink: ${displayLocation.relativePath}`,
      },
    };
  }
  if (existingStat.isDirectory()) {
    return {
      ok: false,
      outcome: {
        status: "failed",
        error: createToolError(
          "INVALID_ARGUMENT",
          "Target path is a directory and cannot be replaced as a file.",
        ),
        summaryText: `files_write invalid directory target: ${displayLocation.relativePath}`,
      },
    };
  }
  if (!existingStat.isFile()) {
    return {
      ok: false,
      outcome: {
        status: "failed",
        error: createToolError("UNSUPPORTED_CAPABILITY", "Target is not a regular file."),
        summaryText: `files_write unsupported target: ${displayLocation.relativePath}`,
      },
    };
  }
  if (existingStat.size > ctx.limits.maxReadFileBytes) {
    return {
      ok: false,
      outcome: {
        status: "failed",
        error: createToolError(
          "OUTPUT_LIMIT",
          `Existing file size (${existingStat.size} bytes) exceeds maximum readable limit of ${ctx.limits.maxReadFileBytes} bytes.`,
        ),
        summaryText: `files_write existing file too large: ${displayLocation.relativePath}`,
      },
    };
  }

  try {
    const existingBytes = await readFile(target.realPath);
    return { ok: true, existingBytes };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return {
      ok: false,
      outcome: {
        status: "failed",
        error: createToolError(
          code === "ENOENT" ? "NOT_FOUND" : "INTERNAL_ERROR",
          sanitizeWithPolicy(ctx, `Failed to read existing file (${code ?? "IO"}).`),
        ),
        summaryText: "files_write failed",
      },
    };
  }
}

async function executeReplaceWrite(
  input: FilesWriteInput,
  target: NormalizedPathTarget,
  displayLocation: FileDisplayLocation,
  ctx: LocalToolExecutionContext,
): Promise<LocalToolHandlerOutcome> {
  const loaded = await loadExistingForReplace(target, displayLocation, ctx);
  if (!loaded.ok) return loaded.outcome;

  const { existingBytes } = loaded;
  const currentRevision = computeFileRevision(existingBytes);
  if (currentRevision !== input.baseRevision) {
    return {
      status: "failed",
      error: createToolError(
        "CONFLICT",
        "File revision mismatch: target file has changed since baseRevision was read.",
        {
          retryable: true,
          details: { currentRevision, expectedBaseRevision: input.baseRevision },
        },
      ),
      summaryText: `files_write conflict on ${displayLocation.relativePath}`,
    };
  }

  const proposedBytes = encodeUtf8WithBomOption(input.content, hasUtf8Bom(existingBytes));
  if (Buffer.compare(proposedBytes, existingBytes) === 0) {
    return {
      status: "completed",
      truncated: false,
      data: {
        outcome: "no-change",
        summary: {
          requestedFiles: 1,
          changedFiles: 0,
          unchangedFiles: 1,
          failedFiles: 0,
        },
        files: [
          {
            directoryId: displayLocation.directoryId,
            relativePath: displayLocation.relativePath,
            action: "no-change",
            beforeRevision: currentRevision,
            afterRevision: currentRevision,
            beforeBytes: existingBytes.byteLength,
            afterBytes: existingBytes.byteLength,
            lineDelta: 0,
          },
        ],
        verification: {
          proposedDigest: currentRevision,
          readBackDigest: currentRevision,
          readBackMatchesProposed: true,
          checkedAt: new Date().toISOString(),
        },
      },
      summaryText: `No change for ${displayLocation.directoryId}:${displayLocation.relativePath}`,
      outputPreview: `no-change ${displayLocation.relativePath} (${currentRevision})`,
    };
  }

  const beforeLines = countLinesFromBytes(existingBytes);
  const afterLines = countLinesFromBytes(proposedBytes);
  const writeRes = await atomicWriteAndVerifyFile({
    rawPath: input.path,
    directoryId: input.directoryId,
    mode: "replace",
    proposedBytes,
    createParents: input.createParents,
    existingTargetBytes: existingBytes.byteLength,
    toolName: "files_write",
    ctx,
  });

  if (!writeRes.ok) {
    return {
      status: writeRes.status,
      error: writeRes.error,
      summaryText: `files_write replace failed: ${writeRes.error.code}`,
    };
  }

  return {
    status: "completed",
    truncated: false,
    data: {
      outcome: "applied",
      summary: { requestedFiles: 1, changedFiles: 1, unchangedFiles: 0, failedFiles: 0 },
      files: [
        {
          directoryId: writeRes.displayLocation.directoryId,
          relativePath: writeRes.displayLocation.relativePath,
          action: "replace",
          beforeRevision: currentRevision,
          afterRevision: writeRes.afterRevision,
          beforeBytes: existingBytes.byteLength,
          afterBytes: writeRes.afterBytes,
          lineDelta: afterLines - beforeLines,
        },
      ],
      verification: writeRes.verification,
    },
    summaryText: `Replaced ${writeRes.displayLocation.directoryId}:${writeRes.displayLocation.relativePath} (${writeRes.afterBytes} bytes)`,
    outputPreview: `replaced ${writeRes.displayLocation.relativePath} (${writeRes.afterRevision})`,
  };
}

export const filesWriteTool: LocalToolDefinition<FilesWriteInput> = {
  name: "files_write",
  standardName: "files_write",
  description:
    "Create a new UTF-8 text file exclusively (mode='create') or atomically replace an existing file guarded by baseRevision (mode='replace'), with post-write readback verification.",
  category: "file-write",
  concurrencyMode: "serial-write",
  allowedModes: ["chat", "work"],
  parameters: FILES_WRITE_SCHEMA,
  validateInput: validateFilesWriteInput,
  prepareDispatch(input, ctx): PreDispatchCheckResult {
    const auth = resolveAndAuthorizeFileTarget({
      rawPath: input.path,
      directoryId: input.directoryId,
      intent: "write",
      toolName: "files_write",
      ctx,
    });
    if (!auth.ok) return auth;
    return { ok: true, lock: { canonicalPath: auth.target.realPath, mode: "write" } };
  },
  async execute(input, ctx): Promise<LocalToolHandlerOutcome> {
    if (ctx.signal.aborted) {
      return {
        status: "cancelled",
        error: createToolError("CANCELLED", "files_write cancelled before execution."),
        summaryText: "files_write cancelled",
      };
    }

    const auth = resolveAndAuthorizeFileTarget({
      rawPath: input.path,
      directoryId: input.directoryId,
      intent: "write",
      toolName: "files_write",
      ctx,
    });
    if (!auth.ok) {
      return {
        status: "failed",
        error: auth.error,
        summaryText: `files_write denied: ${auth.error.code}`,
      };
    }

    if (input.mode === "create") {
      return executeCreateWrite(input, ctx);
    }
    return executeReplaceWrite(input, auth.target, auth.displayLocation, ctx);
  },
};
