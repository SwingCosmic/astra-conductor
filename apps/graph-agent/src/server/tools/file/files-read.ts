import type { ChatJsonObject } from "@astra-conductor/core/internal";
import { readFile, stat } from "node:fs/promises";
import {
  createToolError,
  DEFAULT_READ_MAX_BYTES,
  DEFAULT_READ_MAX_LINES,
  MAX_READ_MAX_LINES,
  type FileDisplayLocation,
  type InputValidationResult,
  type LocalToolDefinition,
  type LocalToolError,
  type LocalToolExecutionContext,
  type LocalToolHandlerOutcome,
  type PreDispatchCheckResult,
} from "../types.js";
import {
  computeLineSpans,
  decodeStrictUtf8Text,
  resolveAndAuthorizeFileTarget,
  sanitizeWithPolicy,
  sliceUtf8Prefix,
  type DecodedUtf8File,
} from "./revision.js";

export interface FilesReadInput {
  readonly directoryId?: string;
  readonly path: string;
  readonly startLine: number;
  readonly endLine?: number;
  readonly maxLines?: number;
  readonly maxBytes?: number;
}

export const FILES_READ_SCHEMA: ChatJsonObject = {
  type: "object",
  additionalProperties: false,
  required: ["path"],
  properties: {
    directoryId: {
      type: "string",
      description:
        "Optional logical directory scope ('chat-temp' or 'attachments' in Chat mode; defaults to 'chat-temp').",
    },
    path: {
      type: "string",
      description: "Target file path or registered attachment identifier.",
    },
    startLine: {
      type: "integer",
      minimum: 1,
      description: "1-based start line number (default 1).",
    },
    endLine: {
      type: "integer",
      minimum: 1,
      description: "Optional 1-based inclusive end line number (must be >= startLine).",
    },
    maxLines: {
      type: "integer",
      minimum: 1,
      maximum: MAX_READ_MAX_LINES,
      description: `Maximum lines returned per read (1..${MAX_READ_MAX_LINES}, default ${DEFAULT_READ_MAX_LINES}).`,
    },
    maxBytes: {
      type: "integer",
      minimum: 1,
      description: `Maximum UTF-8 content bytes returned per read (default ${DEFAULT_READ_MAX_BYTES}).`,
    },
  },
};

function parseOptionalIntRange(
  raw: unknown,
  field: string,
  min: number,
  max?: number,
):
  | { readonly ok: true; readonly value: number | undefined }
  | { readonly ok: false; readonly error: LocalToolError } {
  if (raw === undefined) return { ok: true, value: undefined };
  const outOfRange =
    typeof raw !== "number" ||
    !Number.isInteger(raw) ||
    raw < min ||
    (max !== undefined && raw > max);
  if (outOfRange) {
    const rangeLabel = max !== undefined ? `between ${min} and ${max}` : `>= ${min}`;
    return {
      ok: false,
      error: createToolError(
        "INVALID_ARGUMENT",
        `Field '${field}' must be an integer ${rangeLabel}.`,
      ),
    };
  }
  return { ok: true, value: raw };
}

function validateFilesReadInput(
  raw: Record<string, unknown>,
): InputValidationResult<FilesReadInput> {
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

  const startLineRes = parseOptionalIntRange(raw.startLine, "startLine", 1);
  if (!startLineRes.ok) return startLineRes;
  const startLine = startLineRes.value ?? 1;

  const endLineRes = parseOptionalIntRange(raw.endLine, "endLine", startLine);
  if (!endLineRes.ok) return endLineRes;

  const maxLinesRes = parseOptionalIntRange(
    raw.maxLines,
    "maxLines",
    1,
    MAX_READ_MAX_LINES,
  );
  if (!maxLinesRes.ok) return maxLinesRes;

  const maxBytesRes = parseOptionalIntRange(raw.maxBytes, "maxBytes", 1);
  if (!maxBytesRes.ok) return maxBytesRes;

  return {
    ok: true,
    value: {
      ...(raw.directoryId !== undefined ? { directoryId: raw.directoryId } : {}),
      path: raw.path,
      startLine,
      ...(endLineRes.value !== undefined ? { endLine: endLineRes.value } : {}),
      ...(maxLinesRes.value !== undefined ? { maxLines: maxLinesRes.value } : {}),
      ...(maxBytesRes.value !== undefined ? { maxBytes: maxBytesRes.value } : {}),
    },
  };
}

function readLimitOutcome(
  byteLength: number,
  displayLocation: FileDisplayLocation,
  ctx: LocalToolExecutionContext,
): LocalToolHandlerOutcome {
  return {
    status: "failed",
    error: createToolError(
      "OUTPUT_LIMIT",
      `File size (${byteLength} bytes) exceeds maximum read limit of ${ctx.limits.maxReadFileBytes} bytes.`,
      { details: { byteLength, maxReadFileBytes: ctx.limits.maxReadFileBytes } },
    ),
    summaryText: `files_read exceeded read limit: ${displayLocation.relativePath}`,
  };
}

async function statReadableRegularFile(
  realPath: string,
  displayLocation: FileDisplayLocation,
  ctx: LocalToolExecutionContext,
): Promise<LocalToolHandlerOutcome | null> {
  let fileStat;
  try {
    fileStat = await stat(realPath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return {
      status: "failed",
      error:
        code === "ENOENT"
          ? createToolError(
              "NOT_FOUND",
              `File not found: ${displayLocation.directoryId}:${displayLocation.relativePath}`,
            )
          : createToolError(
              "INTERNAL_ERROR",
              sanitizeWithPolicy(ctx, `Failed to inspect file (${code ?? "IO"}).`),
            ),
      summaryText:
        code === "ENOENT"
          ? `files_read not found: ${displayLocation.relativePath}`
          : "files_read failed",
    };
  }
  if (fileStat.isDirectory()) {
    return {
      status: "failed",
      error: createToolError(
        "INVALID_ARGUMENT",
        "Target path is a directory; use files_list to inspect directories.",
      ),
      summaryText: `files_read invalid target: ${displayLocation.relativePath}`,
    };
  }
  if (!fileStat.isFile()) {
    return {
      status: "failed",
      error: createToolError(
        "UNSUPPORTED_CAPABILITY",
        "Target is not a regular readable file.",
      ),
      summaryText: `files_read unsupported target: ${displayLocation.relativePath}`,
    };
  }
  if (fileStat.size > ctx.limits.maxReadFileBytes) {
    return readLimitOutcome(fileStat.size, displayLocation, ctx);
  }
  return null;
}

async function readAndDecodeUtf8File(
  realPath: string,
  displayLocation: FileDisplayLocation,
  ctx: LocalToolExecutionContext,
): Promise<
  | { readonly ok: true; readonly decoded: DecodedUtf8File }
  | { readonly ok: false; readonly outcome: LocalToolHandlerOutcome }
> {
  const statOutcome = await statReadableRegularFile(realPath, displayLocation, ctx);
  if (statOutcome) return { ok: false, outcome: statOutcome };

  if (ctx.signal.aborted) {
    return {
      ok: false,
      outcome: {
        status: "cancelled",
        error: createToolError("CANCELLED", "files_read cancelled before reading file."),
        summaryText: "files_read cancelled",
      },
    };
  }

  let rawBytes: Uint8Array;
  try {
    rawBytes = await readFile(realPath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return {
      ok: false,
      outcome: {
        status: "failed",
        error: createToolError(
          code === "ENOENT" ? "NOT_FOUND" : "INTERNAL_ERROR",
          sanitizeWithPolicy(ctx, `Failed to read file (${code ?? "IO"}).`),
        ),
        summaryText: "files_read failed",
      },
    };
  }

  if (rawBytes.byteLength > ctx.limits.maxReadFileBytes) {
    return {
      ok: false,
      outcome: readLimitOutcome(rawBytes.byteLength, displayLocation, ctx),
    };
  }

  if (ctx.signal.aborted) {
    return {
      ok: false,
      outcome: {
        status: "cancelled",
        error: createToolError("CANCELLED", "files_read cancelled during read."),
        summaryText: "files_read cancelled",
      },
    };
  }

  const decoded = decodeStrictUtf8Text(rawBytes);
  if (!decoded.ok) {
    const msg =
      decoded.reason === "binary"
        ? "Binary file detected (contains NUL byte); files_read supports UTF-8 text only (use media_view for media attachments)."
        : "File is not valid UTF-8 text; files_read supports strict UTF-8 text only.";
    return {
      ok: false,
      outcome: {
        status: "failed",
        error: createToolError("UNSUPPORTED_CAPABILITY", msg, {
          details: { reason: decoded.reason },
        }),
        summaryText: `files_read rejected non-UTF-8/binary file: ${displayLocation.relativePath}`,
      },
    };
  }

  return { ok: true, decoded };
}

function buildTruncationNotice(params: {
  readonly partialSingleLine: boolean;
  readonly truncatedByBytes: boolean;
  readonly startLine: number;
  readonly actualEndLine: number;
  readonly totalLines: number;
  readonly maxLines: number;
  readonly maxBytes: number;
}): string {
  const {
    partialSingleLine,
    truncatedByBytes,
    startLine,
    actualEndLine,
    totalLines,
    maxLines,
    maxBytes,
  } = params;
  const remainingLines = Math.max(0, totalLines - actualEndLine);
  if (partialSingleLine) {
    return `Content truncated at maxBytes (${maxBytes} bytes) within line ${startLine} of ${totalLines}. Remaining lines: ${remainingLines}. Increase maxBytes or call files_read with startLine=${actualEndLine + 1} for subsequent lines.`;
  }
  if (truncatedByBytes) {
    return `Content truncated at maxBytes (${maxBytes} bytes): returned lines ${startLine}-${actualEndLine} of ${totalLines} (${remainingLines} more lines remaining). Call files_read with startLine=${actualEndLine + 1} to continue reading.`;
  }
  return `Content truncated at maxLines (${maxLines} lines): returned lines ${startLine}-${actualEndLine} of ${totalLines} (${remainingLines} more lines remaining). Call files_read with startLine=${actualEndLine + 1} to continue reading.`;
}

function sliceLinesForRead(
  decoded: DecodedUtf8File,
  input: FilesReadInput,
  displayLocation: FileDisplayLocation,
  ctx: LocalToolExecutionContext,
): LocalToolHandlerOutcome {
  const spans = computeLineSpans(decoded.contentBytes);
  const totalLines = spans.length;
  const startLine = input.startLine;
  const maxLines = input.maxLines ?? ctx.limits.defaultReadMaxLines;
  const maxBytes = input.maxBytes ?? ctx.limits.defaultReadMaxBytes;

  if (totalLines === 0 || startLine > totalLines) {
    return {
      status: "completed",
      truncated: false,
      data: {
        directoryId: displayLocation.directoryId,
        relativePath: displayLocation.relativePath,
        fileRevision: decoded.revision,
        encoding: "utf-8",
        hasBom: decoded.hasBom,
        lineEnding: decoded.lineEnding,
        byteLength: decoded.byteLength,
        totalLines,
        returnedRange: {
          startLine,
          endLine: Math.max(0, startLine - 1),
          hasMoreLines: false,
        },
        content: "",
      },
      summaryText: `Read 0 lines of ${displayLocation.directoryId}:${displayLocation.relativePath} (${totalLines} total lines)`,
      outputPreview: "",
    };
  }

  const requestedEndLine =
    input.endLine !== undefined ? Math.min(input.endLine, totalLines) : totalLines;
  const effectiveMaxEndLine = Math.min(requestedEndLine, startLine + maxLines - 1);
  const truncatedByLines = requestedEndLine > effectiveMaxEndLine;

  const decoder = new TextDecoder("utf-8", { fatal: true });
  let actualEndLine = startLine - 1;
  let sliceByteStart = spans[startLine - 1]!.byteStart;
  let sliceByteEnd = sliceByteStart;
  let truncatedByBytes = false;
  let partialSingleLine = false;

  for (let lineNum = startLine; lineNum <= effectiveMaxEndLine; lineNum++) {
    const span = spans[lineNum - 1]!;
    if (span.byteEnd - sliceByteStart > maxBytes) {
      truncatedByBytes = true;
      if (actualEndLine < startLine) {
        const lineSlice = decoded.contentBytes.subarray(span.byteStart, span.byteEnd);
        const safePrefix = sliceUtf8Prefix(lineSlice, maxBytes);
        sliceByteStart = span.byteStart;
        sliceByteEnd = span.byteStart + safePrefix.byteLength;
        actualEndLine = lineNum;
        partialSingleLine = true;
      }
      break;
    }
    sliceByteEnd = span.byteEnd;
    actualEndLine = lineNum;
  }

  const content = decoder.decode(
    decoded.contentBytes.subarray(sliceByteStart, sliceByteEnd),
  );
  const truncated = truncatedByLines || truncatedByBytes;
  const hasMoreLines = actualEndLine < totalLines || partialSingleLine;
  const truncationNotice = truncated
    ? buildTruncationNotice({
        partialSingleLine,
        truncatedByBytes,
        startLine,
        actualEndLine,
        totalLines,
        maxLines,
        maxBytes,
      })
    : undefined;

  return {
    status: "completed",
    truncated,
    data: {
      directoryId: displayLocation.directoryId,
      relativePath: displayLocation.relativePath,
      fileRevision: decoded.revision,
      encoding: "utf-8",
      hasBom: decoded.hasBom,
      lineEnding: decoded.lineEnding,
      byteLength: decoded.byteLength,
      totalLines,
      returnedRange: { startLine, endLine: actualEndLine, hasMoreLines },
      content,
      ...(truncationNotice !== undefined ? { truncationNotice } : {}),
    },
    summaryText: `Read lines ${startLine}-${actualEndLine} of ${totalLines} from ${displayLocation.directoryId}:${displayLocation.relativePath}${truncated ? " (truncated)" : ""}`,
    outputPreview: content,
  };
}

export const filesReadTool: LocalToolDefinition<FilesReadInput> = {
  name: "files_read",
  standardName: "files_read",
  description:
    "Read UTF-8 text file content by line range with SHA-256 fileRevision, encoding/BOM/lineEnding metadata, and automatic 1000-line truncation guidance.",
  category: "file-read",
  concurrencyMode: "parallel-read",
  allowedModes: ["chat", "work"],
  parameters: FILES_READ_SCHEMA,
  validateInput: validateFilesReadInput,
  prepareDispatch(input, ctx): PreDispatchCheckResult {
    const auth = resolveAndAuthorizeFileTarget({
      rawPath: input.path,
      directoryId: input.directoryId,
      intent: "read",
      toolName: "files_read",
      ctx,
    });
    if (!auth.ok) return auth;
    return { ok: true, lock: { canonicalPath: auth.target.realPath, mode: "read" } };
  },
  async execute(input, ctx): Promise<LocalToolHandlerOutcome> {
    if (ctx.signal.aborted) {
      return {
        status: "cancelled",
        error: createToolError("CANCELLED", "files_read cancelled before reading."),
        summaryText: "files_read cancelled",
      };
    }

    const auth = resolveAndAuthorizeFileTarget({
      rawPath: input.path,
      directoryId: input.directoryId,
      intent: "read",
      toolName: "files_read",
      ctx,
    });
    if (!auth.ok) {
      return {
        status: "failed",
        error: auth.error,
        summaryText: `files_read denied: ${auth.error.code}`,
      };
    }

    const loaded = await readAndDecodeUtf8File(
      auth.target.realPath,
      auth.displayLocation,
      ctx,
    );
    if (!loaded.ok) return loaded.outcome;

    return sliceLinesForRead(loaded.decoded, input, auth.displayLocation, ctx);
  },
};
