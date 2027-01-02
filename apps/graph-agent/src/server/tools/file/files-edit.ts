import type { ChatJsonObject } from "@astra-conductor/core/internal";
import { lstat, readFile } from "node:fs/promises";
import {
  createToolError,
  MAX_EDIT_REPLACEMENTS,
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
  computeLineSpans,
  countLinesFromBytes,
  decodeStrictUtf8Text,
  resolveAndAuthorizeFileTarget,
  sanitizeWithPolicy,
  UTF8_BOM,
  type DecodedUtf8File,
} from "./revision.js";

export interface FilesEditReplacement {
  readonly oldText: string;
  readonly newText: string;
  readonly expectedMatches: number;
}

export interface FilesEditInput {
  readonly directoryId?: string;
  readonly path: string;
  readonly baseRevision: string;
  readonly replacements: readonly FilesEditReplacement[];
}

export const FILES_EDIT_SCHEMA: ChatJsonObject = {
  type: "object",
  additionalProperties: false,
  required: ["path", "baseRevision", "replacements"],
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
    baseRevision: {
      type: "string",
      description:
        "Required SHA-256 fileRevision from files_read or prior write receipt.",
    },
    replacements: {
      type: "array",
      minItems: 1,
      maxItems: MAX_EDIT_REPLACEMENTS,
      description:
        "One or more exact literal replacements evaluated against the same original file revision.",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["oldText", "newText"],
        properties: {
          oldText: {
            type: "string",
            minLength: 1,
            description: "Exact literal text to match (non-empty).",
          },
          newText: {
            type: "string",
            description:
              "Exact literal replacement text (written verbatim without $1 expansion).",
          },
          expectedMatches: {
            type: "integer",
            minimum: 1,
            description:
              "Expected exact occurrence count in the original file (default 1).",
          },
        },
      },
    },
  },
};

function validateReplacementItem(
  item: unknown,
  index: number,
):
  | { readonly ok: true; readonly value: FilesEditReplacement }
  | { readonly ok: false; readonly error: LocalToolError } {
  if (typeof item !== "object" || item === null || Array.isArray(item)) {
    return {
      ok: false,
      error: createToolError(
        "INVALID_ARGUMENT",
        `Field 'replacements[${index}]' must be an object.`,
      ),
    };
  }
  const record = item as Record<string, unknown>;
  if (typeof record.oldText !== "string" || record.oldText.length === 0) {
    return {
      ok: false,
      error: createToolError(
        "INVALID_ARGUMENT",
        `Field 'replacements[${index}].oldText' must be a non-empty string.`,
      ),
    };
  }
  if (typeof record.newText !== "string") {
    return {
      ok: false,
      error: createToolError(
        "INVALID_ARGUMENT",
        `Field 'replacements[${index}].newText' must be a string.`,
      ),
    };
  }
  let expectedMatches = 1;
  if (record.expectedMatches !== undefined) {
    if (
      typeof record.expectedMatches !== "number" ||
      !Number.isInteger(record.expectedMatches) ||
      record.expectedMatches < 1
    ) {
      return {
        ok: false,
        error: createToolError(
          "INVALID_ARGUMENT",
          `Field 'replacements[${index}].expectedMatches' must be a positive integer (>= 1).`,
        ),
      };
    }
    expectedMatches = record.expectedMatches;
  }
  return {
    ok: true,
    value: { oldText: record.oldText, newText: record.newText, expectedMatches },
  };
}

function validateFilesEditInput(
  raw: Record<string, unknown>,
): InputValidationResult<FilesEditInput> {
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
  if (typeof raw.baseRevision !== "string" || raw.baseRevision.trim().length === 0) {
    return {
      ok: false,
      error: createToolError(
        "INVALID_ARGUMENT",
        "Field 'baseRevision' must be a non-empty string.",
      ),
    };
  }
  if (
    !Array.isArray(raw.replacements) ||
    raw.replacements.length === 0 ||
    raw.replacements.length > MAX_EDIT_REPLACEMENTS
  ) {
    return {
      ok: false,
      error: createToolError(
        "INVALID_ARGUMENT",
        `Field 'replacements' must be an array with 1..${MAX_EDIT_REPLACEMENTS} items.`,
      ),
    };
  }

  const replacements: FilesEditReplacement[] = [];
  for (let i = 0; i < raw.replacements.length; i++) {
    const itemRes = validateReplacementItem(raw.replacements[i], i);
    if (!itemRes.ok) return itemRes;
    replacements.push(itemRes.value);
  }

  return {
    ok: true,
    value: {
      ...(raw.directoryId !== undefined ? { directoryId: raw.directoryId } : {}),
      path: raw.path,
      baseRevision: raw.baseRevision,
      replacements,
    },
  };
}

function findLineNumberForByte(
  lineStarts: readonly number[],
  byteOffset: number,
): number {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (lineStarts[mid]! <= byteOffset) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return Math.max(1, hi + 1);
}

interface MatchedSpan {
  readonly editIndex: number;
  readonly byteStart: number;
  readonly byteEnd: number;
  readonly lineStart: number;
  readonly lineEnd: number;
  readonly newBuf: Buffer;
}

interface EditReceiptItem {
  readonly editIndex: number;
  readonly expectedMatches: number;
  readonly actualMatches: number;
  readonly changedMatches: number;
  readonly ranges: Array<{
    readonly beforeByteStart: number;
    readonly beforeByteEnd: number;
    readonly lineStart: number;
    readonly lineEnd: number;
  }>;
}

function applySpansReverseBytes(
  original: Buffer,
  spansSortedAsc: readonly MatchedSpan[],
): Buffer {
  const reversedChunks: Buffer[] = [];
  let cursor = original.byteLength;
  for (let i = spansSortedAsc.length - 1; i >= 0; i--) {
    const span = spansSortedAsc[i]!;
    if (span.byteEnd < cursor) {
      reversedChunks.push(original.subarray(span.byteEnd, cursor));
    }
    reversedChunks.push(span.newBuf);
    cursor = span.byteStart;
  }
  if (cursor > 0) {
    reversedChunks.push(original.subarray(0, cursor));
  }
  reversedChunks.reverse();
  return Buffer.concat(reversedChunks);
}

async function readTargetForEdit(
  target: NormalizedPathTarget,
  displayLocation: FileDisplayLocation,
  baseRevision: string,
  ctx: LocalToolExecutionContext,
): Promise<
  | {
      readonly ok: true;
      readonly existingBytes: Buffer;
      readonly decoded: DecodedUtf8File;
    }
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
                `File not found for edit: ${displayLocation.directoryId}:${displayLocation.relativePath}`,
              )
            : createToolError(
                "INTERNAL_ERROR",
                sanitizeWithPolicy(
                  ctx,
                  `Failed to inspect file before edit (${code ?? "IO"}).`,
                ),
              ),
        summaryText:
          code === "ENOENT"
            ? `files_edit target not found: ${displayLocation.relativePath}`
            : "files_edit failed",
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
          "Refusing to edit through a symbolic link target.",
        ),
        summaryText: `files_edit rejected symlink: ${displayLocation.relativePath}`,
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
          "Target path is a directory and cannot be edited as a file.",
        ),
        summaryText: `files_edit invalid directory target: ${displayLocation.relativePath}`,
      },
    };
  }
  if (!existingStat.isFile()) {
    return {
      ok: false,
      outcome: {
        status: "failed",
        error: createToolError("UNSUPPORTED_CAPABILITY", "Target is not a regular file."),
        summaryText: `files_edit unsupported target: ${displayLocation.relativePath}`,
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
          `File size (${existingStat.size} bytes) exceeds maximum read limit of ${ctx.limits.maxReadFileBytes} bytes.`,
        ),
        summaryText: `files_edit file too large: ${displayLocation.relativePath}`,
      },
    };
  }

  let existingBytes: Buffer;
  try {
    existingBytes = await readFile(target.realPath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return {
      ok: false,
      outcome: {
        status: "failed",
        error: createToolError(
          code === "ENOENT" ? "NOT_FOUND" : "INTERNAL_ERROR",
          sanitizeWithPolicy(ctx, `Failed to read file before edit (${code ?? "IO"}).`),
        ),
        summaryText: "files_edit failed",
      },
    };
  }

  const currentRevision = computeFileRevision(existingBytes);
  if (currentRevision !== baseRevision) {
    return {
      ok: false,
      outcome: {
        status: "failed",
        error: createToolError(
          "CONFLICT",
          "File revision mismatch: target file has changed since baseRevision was read.",
          {
            retryable: true,
            details: { currentRevision, expectedBaseRevision: baseRevision },
          },
        ),
        summaryText: `files_edit revision conflict on ${displayLocation.relativePath}`,
      },
    };
  }

  const decoded = decodeStrictUtf8Text(existingBytes);
  if (!decoded.ok) {
    return {
      ok: false,
      outcome: {
        status: "failed",
        error: createToolError(
          "UNSUPPORTED_CAPABILITY",
          "Target file is binary or not valid UTF-8 and cannot be edited with files_edit.",
          { details: { reason: decoded.reason } },
        ),
        summaryText: `files_edit rejected binary/non-UTF-8 file: ${displayLocation.relativePath}`,
      },
    };
  }

  return { ok: true, existingBytes, decoded };
}

function locateAndValidateSpans(
  contentBuf: Buffer,
  replacements: readonly FilesEditReplacement[],
  currentRevision: string,
  relativePath: string,
):
  | {
      readonly ok: true;
      readonly spansSortedAsc: readonly MatchedSpan[];
      readonly editReceipts: readonly EditReceiptItem[];
      readonly totalExpectedMatches: number;
      readonly totalActualMatches: number;
      readonly totalChangedMatches: number;
    }
  | { readonly ok: false; readonly outcome: LocalToolHandlerOutcome } {
  const lineStarts = computeLineSpans(contentBuf).map(s => s.byteStart);
  const allSpans: MatchedSpan[] = [];
  const editReceipts: EditReceiptItem[] = [];
  let totalExpectedMatches = 0;
  let totalActualMatches = 0;
  let totalChangedMatches = 0;

  for (let editIndex = 0; editIndex < replacements.length; editIndex++) {
    const rep = replacements[editIndex]!;
    const oldBuf = Buffer.from(rep.oldText, "utf-8");
    const newBuf = Buffer.from(rep.newText, "utf-8");
    const matches: MatchedSpan[] = [];

    let searchFrom = 0;
    while (searchFrom <= contentBuf.byteLength - oldBuf.byteLength) {
      const found = contentBuf.indexOf(oldBuf, searchFrom);
      if (found === -1) break;
      const byteEnd = found + oldBuf.byteLength;
      matches.push({
        editIndex,
        byteStart: found,
        byteEnd,
        lineStart: findLineNumberForByte(lineStarts, found),
        lineEnd: findLineNumberForByte(lineStarts, Math.max(found, byteEnd - 1)),
        newBuf,
      });
      searchFrom = found + 1;
    }

    if (matches.length === 0) {
      return {
        ok: false,
        outcome: {
          status: "failed",
          error: createToolError(
            "NO_MATCH",
            `Replacement #${editIndex} did not match any text in the target file.`,
            {
              details: {
                editIndex,
                expectedMatches: rep.expectedMatches,
                actualMatches: 0,
                currentRevision,
              },
            },
          ),
          summaryText: `files_edit NO_MATCH at replacement #${editIndex}`,
        },
      };
    }

    if (matches.length !== rep.expectedMatches) {
      return {
        ok: false,
        outcome: {
          status: "failed",
          error: createToolError(
            "AMBIGUOUS_MATCH",
            `Replacement #${editIndex} matched ${matches.length} times, expected ${rep.expectedMatches}.`,
            {
              details: {
                editIndex,
                expectedMatches: rep.expectedMatches,
                actualMatches: matches.length,
                candidateLines: matches.slice(0, 20).map(m => m.lineStart),
                currentRevision,
              },
            },
          ),
          summaryText: `files_edit AMBIGUOUS_MATCH at replacement #${editIndex} (${matches.length} vs ${rep.expectedMatches})`,
        },
      };
    }

    const changedMatches = oldBuf.equals(newBuf) ? 0 : matches.length;
    totalExpectedMatches += rep.expectedMatches;
    totalActualMatches += matches.length;
    totalChangedMatches += changedMatches;
    editReceipts.push({
      editIndex,
      expectedMatches: rep.expectedMatches,
      actualMatches: matches.length,
      changedMatches,
      ranges: matches.map(m => ({
        beforeByteStart: m.byteStart,
        beforeByteEnd: m.byteEnd,
        lineStart: m.lineStart,
        lineEnd: m.lineEnd,
      })),
    });
    allSpans.push(...matches);
  }

  allSpans.sort((a, b) => a.byteStart - b.byteStart || a.byteEnd - b.byteEnd);
  for (let i = 1; i < allSpans.length; i++) {
    const prev = allSpans[i - 1]!;
    const curr = allSpans[i]!;
    if (prev.byteEnd > curr.byteStart) {
      return {
        ok: false,
        outcome: {
          status: "failed",
          error: createToolError(
            "CONFLICT",
            `Overlapping replacement ranges detected between replacement #${prev.editIndex} and #${curr.editIndex}.`,
            {
              details: {
                code: "OVERLAPPING_EDITS",
                editIndexes: [prev.editIndex, curr.editIndex],
                currentRevision,
              },
            },
          ),
          summaryText: `files_edit overlapping edits conflict on ${relativePath}`,
        },
      };
    }
  }

  return {
    ok: true,
    spansSortedAsc: allSpans,
    editReceipts,
    totalExpectedMatches,
    totalActualMatches,
    totalChangedMatches,
  };
}

export const filesEditTool: LocalToolDefinition<FilesEditInput> = {
  name: "files_edit",
  standardName: "files_edit",
  description:
    "Apply one or more exact literal text replacements against the same baseRevision of a UTF-8 file, failing with zero writes on any revision mismatch, missing/ambiguous match, or overlap.",
  category: "file-write",
  concurrencyMode: "serial-write",
  allowedModes: ["chat", "work"],
  parameters: FILES_EDIT_SCHEMA,
  validateInput: validateFilesEditInput,
  prepareDispatch(input, ctx): PreDispatchCheckResult {
    const auth = resolveAndAuthorizeFileTarget({
      rawPath: input.path,
      directoryId: input.directoryId,
      intent: "write",
      toolName: "files_edit",
      ctx,
    });
    if (!auth.ok) return auth;
    return { ok: true, lock: { canonicalPath: auth.target.realPath, mode: "write" } };
  },
  async execute(input, ctx): Promise<LocalToolHandlerOutcome> {
    if (ctx.signal.aborted) {
      return {
        status: "cancelled",
        error: createToolError("CANCELLED", "files_edit cancelled before execution."),
        summaryText: "files_edit cancelled",
      };
    }

    const auth = resolveAndAuthorizeFileTarget({
      rawPath: input.path,
      directoryId: input.directoryId,
      intent: "write",
      toolName: "files_edit",
      ctx,
    });
    if (!auth.ok) {
      return {
        status: "failed",
        error: auth.error,
        summaryText: `files_edit denied: ${auth.error.code}`,
      };
    }

    const loaded = await readTargetForEdit(
      auth.target,
      auth.displayLocation,
      input.baseRevision,
      ctx,
    );
    if (!loaded.ok) return loaded.outcome;

    const { existingBytes, decoded } = loaded;
    const contentBuf = Buffer.from(
      decoded.contentBytes.buffer,
      decoded.contentBytes.byteOffset,
      decoded.contentBytes.byteLength,
    );

    const located = locateAndValidateSpans(
      contentBuf,
      input.replacements,
      decoded.revision,
      auth.displayLocation.relativePath,
    );
    if (!located.ok) return located.outcome;

    const newContentBuf = applySpansReverseBytes(contentBuf, located.spansSortedAsc);
    const proposedBytes = decoded.hasBom
      ? Buffer.concat([UTF8_BOM, newContentBuf])
      : newContentBuf;

    if (proposedBytes.byteLength > ctx.limits.maxWriteFileBytes) {
      return {
        status: "failed",
        error: createToolError(
          "OUTPUT_LIMIT",
          `Edited file size (${proposedBytes.byteLength} bytes) exceeds maximum write limit of ${ctx.limits.maxWriteFileBytes} bytes.`,
          {
            details: {
              proposedBytes: proposedBytes.byteLength,
              maxWriteFileBytes: ctx.limits.maxWriteFileBytes,
            },
          },
        ),
        summaryText: `files_edit exceeded write limit on ${auth.displayLocation.relativePath}`,
      };
    }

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
            expectedMatches: located.totalExpectedMatches,
            actualMatches: located.totalActualMatches,
            changedMatches: 0,
          },
          files: [
            {
              directoryId: auth.displayLocation.directoryId,
              relativePath: auth.displayLocation.relativePath,
              action: "no-change",
              beforeRevision: decoded.revision,
              afterRevision: decoded.revision,
              beforeBytes: existingBytes.byteLength,
              afterBytes: existingBytes.byteLength,
              lineDelta: 0,
            },
          ],
          edits: located.editReceipts,
          verification: {
            proposedDigest: decoded.revision,
            readBackDigest: decoded.revision,
            readBackMatchesProposed: true,
            checkedAt: new Date().toISOString(),
          },
        },
        summaryText: `No change for ${auth.displayLocation.directoryId}:${auth.displayLocation.relativePath}`,
        outputPreview: `no-change ${auth.displayLocation.relativePath} (${decoded.revision})`,
      };
    }

    const beforeLines = countLinesFromBytes(existingBytes);
    const afterLines = countLinesFromBytes(proposedBytes);
    const writeRes = await atomicWriteAndVerifyFile({
      rawPath: input.path,
      directoryId: input.directoryId,
      mode: "replace",
      proposedBytes,
      createParents: false,
      existingTargetBytes: existingBytes.byteLength,
      toolName: "files_edit",
      ctx,
    });

    if (!writeRes.ok) {
      return {
        status: writeRes.status,
        error: writeRes.error,
        summaryText: `files_edit failed: ${writeRes.error.code}`,
      };
    }

    return {
      status: "completed",
      truncated: false,
      data: {
        outcome: "applied",
        summary: {
          requestedFiles: 1,
          changedFiles: 1,
          unchangedFiles: 0,
          failedFiles: 0,
          expectedMatches: located.totalExpectedMatches,
          actualMatches: located.totalActualMatches,
          changedMatches: located.totalChangedMatches,
        },
        files: [
          {
            directoryId: writeRes.displayLocation.directoryId,
            relativePath: writeRes.displayLocation.relativePath,
            action: "replace",
            beforeRevision: decoded.revision,
            afterRevision: writeRes.afterRevision,
            beforeBytes: existingBytes.byteLength,
            afterBytes: writeRes.afterBytes,
            lineDelta: afterLines - beforeLines,
          },
        ],
        edits: located.editReceipts,
        verification: writeRes.verification,
      },
      summaryText: `Edited ${writeRes.displayLocation.directoryId}:${writeRes.displayLocation.relativePath} (${located.totalChangedMatches} replacement${located.totalChangedMatches === 1 ? "" : "s"})`,
      outputPreview: `edited ${writeRes.displayLocation.relativePath} (${located.totalChangedMatches} matches, ${writeRes.afterRevision})`,
    };
  },
};
