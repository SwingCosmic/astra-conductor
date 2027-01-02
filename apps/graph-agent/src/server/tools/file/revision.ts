import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";
import { checkDirectoryWriteQuota } from "../chat-temp.js";
import { validateAndNormalizeFilePath } from "../path-guard.js";
import {
  createToolError,
  type FileAccessIntent,
  type FileDisplayLocation,
  type LocalToolError,
  type LocalToolExecutionContext,
  type NormalizedPathTarget,
} from "../types.js";

export const UTF8_BOM = Uint8Array.of(0xef, 0xbb, 0xbf);

export type LineEndingKind = "lf" | "crlf" | "mixed" | "none";

export interface DecodedUtf8File {
  readonly ok: true;
  readonly text: string;
  /** UTF-8 content bytes with optional 3-byte BOM stripped. */
  readonly contentBytes: Uint8Array;
  readonly hasBom: boolean;
  readonly lineEnding: LineEndingKind;
  readonly revision: string;
  readonly byteLength: number;
}

export interface DecodeUtf8Failure {
  readonly ok: false;
  readonly reason: "binary" | "invalid-utf8";
}

export interface LineByteSpan {
  /** 1-based line number. */
  readonly lineNumber: number;
  /** Inclusive UTF-8 byte start within contentBytes (without BOM). */
  readonly byteStart: number;
  /** Exclusive UTF-8 byte end within contentBytes (includes trailing line ending). */
  readonly byteEnd: number;
}

export interface WriteVerificationReceipt {
  readonly proposedDigest: string;
  readonly readBackDigest: string;
  readonly readBackMatchesProposed: boolean;
  readonly checkedAt: string;
}

export function computeFileRevision(bytes: Uint8Array): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

export function hasUtf8Bom(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
  );
}

export function containsNulByte(bytes: Uint8Array): boolean {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).includes(0x00);
}

export function detectLineEnding(contentBytes: Uint8Array): LineEndingKind {
  let crlfCount = 0;
  let lfOnlyCount = 0;
  for (let i = 0; i < contentBytes.byteLength; i++) {
    if (contentBytes[i] === 0x0a) {
      if (i > 0 && contentBytes[i - 1] === 0x0d) {
        crlfCount += 1;
      } else {
        lfOnlyCount += 1;
      }
    }
  }
  if (crlfCount === 0 && lfOnlyCount === 0) return "none";
  if (crlfCount > 0 && lfOnlyCount === 0) return "crlf";
  if (lfOnlyCount > 0 && crlfCount === 0) return "lf";
  return "mixed";
}

/**
 * Strictly decodes raw file bytes as UTF-8 text and rejects binary (NUL byte) or invalid UTF-8.
 */
export function decodeStrictUtf8Text(
  bytes: Uint8Array,
): DecodedUtf8File | DecodeUtf8Failure {
  if (containsNulByte(bytes)) {
    return { ok: false, reason: "binary" };
  }
  const bom = hasUtf8Bom(bytes);
  const contentBytes = bom ? bytes.subarray(3) : bytes;
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(contentBytes);
  } catch {
    return { ok: false, reason: "invalid-utf8" };
  }
  return {
    ok: true,
    text,
    contentBytes,
    hasBom: bom,
    lineEnding: detectLineEnding(contentBytes),
    revision: computeFileRevision(bytes),
    byteLength: bytes.byteLength,
  };
}

/**
 * Computes 1-based line byte spans over UTF-8 content bytes (excluding BOM).
 * Preserves exact line endings inside each span so joining contiguous spans is byte-lossless.
 */
export function computeLineSpans(contentBytes: Uint8Array): LineByteSpan[] {
  if (contentBytes.byteLength === 0) return [];
  const spans: LineByteSpan[] = [];
  let lineStart = 0;
  let lineNumber = 1;
  for (let i = 0; i < contentBytes.byteLength; i++) {
    if (contentBytes[i] === 0x0a) {
      spans.push({ lineNumber, byteStart: lineStart, byteEnd: i + 1 });
      lineStart = i + 1;
      lineNumber += 1;
    }
  }
  if (lineStart < contentBytes.byteLength) {
    spans.push({ lineNumber, byteStart: lineStart, byteEnd: contentBytes.byteLength });
  }
  return spans;
}

export function countLinesFromBytes(rawBytes: Uint8Array): number {
  const contentBytes = hasUtf8Bom(rawBytes) ? rawBytes.subarray(3) : rawBytes;
  if (contentBytes.byteLength === 0) return 0;
  let lines = 0;
  for (let i = 0; i < contentBytes.byteLength; i++) {
    if (contentBytes[i] === 0x0a) lines += 1;
  }
  if (contentBytes[contentBytes.byteLength - 1] !== 0x0a) {
    lines += 1;
  }
  return lines;
}

/**
 * Slices a UTF-8 byte buffer to at most `maxBytes` without splitting a multi-byte character.
 */
export function sliceUtf8Prefix(bytes: Uint8Array, maxBytes: number): Uint8Array {
  if (maxBytes <= 0) return bytes.subarray(0, 0);
  if (bytes.byteLength <= maxBytes) return bytes;
  let end = maxBytes;
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) {
    end -= 1;
  }
  return bytes.subarray(0, end);
}

/**
 * Encodes UTF-8 string into raw bytes, optionally prepending a UTF-8 BOM without duplicating it.
 */
export function encodeUtf8WithBomOption(content: string, includeBom: boolean): Buffer {
  const body = Buffer.from(content, "utf-8");
  if (!includeBom || hasUtf8Bom(body)) return body;
  return Buffer.concat([UTF8_BOM, body]);
}

export function sanitizeWithPolicy(ctx: LocalToolExecutionContext, text: string): string {
  return ctx.filePolicy.sanitizeText ? ctx.filePolicy.sanitizeText(text) : text;
}

export interface AuthorizedFileTarget {
  readonly ok: true;
  readonly target: NormalizedPathTarget;
  readonly displayLocation: FileDisplayLocation;
}

export interface UnauthorizedFileTarget {
  readonly ok: false;
  readonly error: LocalToolError;
}

export function resolveAndAuthorizeFileTarget(options: {
  readonly rawPath?: string;
  readonly directoryId?: string;
  readonly allowEmpty?: boolean;
  readonly intent: FileAccessIntent;
  readonly toolName: string;
  readonly ctx: LocalToolExecutionContext;
}): AuthorizedFileTarget | UnauthorizedFileTarget {
  const { rawPath, directoryId, allowEmpty, intent, toolName, ctx } = options;

  const baseDir =
    ctx.filePolicy.resolveBaseDirectory?.(directoryId) ?? ctx.defaultBaseDir;
  const syntaxCheck = validateAndNormalizeFilePath({
    rawPath,
    directoryId,
    baseDir,
    allowEmpty,
    resolveRealPath: false,
  });
  if (!syntaxCheck.ok) return syntaxCheck;

  const attachedRef =
    rawPath !== undefined
      ? ctx.filePolicy.resolveAttachmentRef?.(directoryId, rawPath)
      : undefined;

  const validated = attachedRef
    ? validateAndNormalizeFilePath({
        rawPath: attachedRef.absolutePath,
        directoryId,
        resolveRealPath: true,
      })
    : validateAndNormalizeFilePath({
        rawPath,
        directoryId,
        baseDir,
        allowEmpty,
        resolveRealPath: true,
      });

  if (!validated.ok) return validated;

  const decision = ctx.filePolicy.authorize(validated.target, intent, { toolName });
  if (decision.decision !== "allow") {
    const rawReason =
      decision.reason ??
      (decision.decision === "require-approval"
        ? "File operation requires explicit approval under the active security policy."
        : "Access denied by active file access policy.");
    return {
      ok: false,
      error: createToolError("PERMISSION_REQUIRED", sanitizeWithPolicy(ctx, rawReason), {
        effect: "none",
        retryable: false,
        details: {
          policyId: ctx.filePolicy.policyId,
          policyDecision: decision.decision,
        },
      }),
    };
  }

  const displayLocation: FileDisplayLocation = decision.displayLocation ?? {
    directoryId: validated.target.directoryId ?? "default",
    relativePath: validated.target.rawPath || ".",
  };

  return { ok: true, target: validated.target, displayLocation };
}

export interface AtomicWriteFileInput {
  readonly rawPath: string;
  readonly directoryId?: string;
  readonly mode: "create" | "replace";
  readonly proposedBytes: Uint8Array;
  readonly createParents: boolean;
  readonly existingTargetBytes: number;
  readonly toolName: string;
  readonly ctx: LocalToolExecutionContext;
}

export type AtomicWriteFailure = {
  readonly ok: false;
  readonly status: "failed" | "cancelled" | "unknown-effect";
  readonly error: LocalToolError;
};

export type AtomicWriteFileResult =
  | {
      readonly ok: true;
      readonly afterRevision: string;
      readonly afterBytes: number;
      readonly verification: WriteVerificationReceipt;
      readonly displayLocation: FileDisplayLocation;
    }
  | AtomicWriteFailure;

function makeTempFileName(targetBaseName: string, operationId: string): string {
  const safeOp =
    operationId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 24) || randomUUID().slice(0, 12);
  const nonce = randomUUID().slice(0, 8);
  return `.${targetBaseName}.${safeOp}.${nonce}.tmp`;
}

function failWrite(
  status: "failed" | "cancelled" | "unknown-effect",
  error: LocalToolError,
): AtomicWriteFailure {
  return { ok: false, status, error };
}

async function inspectTargetBeforeWrite(
  resolvedPath: string,
  mode: "create" | "replace",
  ctx: LocalToolExecutionContext,
): Promise<AtomicWriteFailure | null> {
  try {
    const existingStat = await lstat(resolvedPath);
    if (existingStat.isSymbolicLink()) {
      return failWrite(
        "failed",
        createToolError(
          "PERMISSION_REQUIRED",
          "Refusing to write through a symbolic link target.",
        ),
      );
    }
    if (existingStat.isDirectory()) {
      return failWrite(
        "failed",
        createToolError(
          "INVALID_ARGUMENT",
          "Target path is a directory and cannot be overwritten as a file.",
        ),
      );
    }
    if (mode === "create") {
      return failWrite(
        "failed",
        createToolError(
          "CONFLICT",
          "Target file already exists; use mode 'replace' with baseRevision to overwrite.",
        ),
      );
    }
    return null;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") {
      return failWrite(
        "failed",
        createToolError(
          "INTERNAL_ERROR",
          sanitizeWithPolicy(
            ctx,
            `Failed to inspect target path before write (${code ?? "IO"}).`,
          ),
        ),
      );
    }
    if (mode === "replace") {
      return failWrite(
        "failed",
        createToolError("NOT_FOUND", "Target file does not exist for replace."),
      );
    }
    return null;
  }
}

async function ensureWriteParentDir(
  parentDir: string,
  directoryId: string | undefined,
  createParents: boolean,
  ctx: LocalToolExecutionContext,
): Promise<AtomicWriteFailure | null> {
  try {
    const parentStat = await lstat(parentDir);
    if (!parentStat.isDirectory()) {
      return failWrite(
        "failed",
        createToolError("INVALID_ARGUMENT", "Parent path is not a directory."),
      );
    }
    return null;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") {
      return failWrite(
        "failed",
        createToolError(
          "INTERNAL_ERROR",
          sanitizeWithPolicy(
            ctx,
            `Failed to inspect parent directory (${code ?? "IO"}).`,
          ),
        ),
      );
    }
  }

  const parentTarget = validateAndNormalizeFilePath({
    rawPath: parentDir,
    directoryId,
    resolveRealPath: true,
  });
  const isLazyAllowedRoot =
    parentTarget.ok &&
    Boolean(ctx.filePolicy.isUninitializedAllowedDirectory?.(parentTarget.target));

  if (!createParents && !isLazyAllowedRoot) {
    return failWrite(
      "failed",
      createToolError(
        "NOT_FOUND",
        "Parent directory does not exist and createParents is false.",
      ),
    );
  }

  try {
    await mkdir(parentDir, { recursive: true });
    return null;
  } catch (mkdirError) {
    const mkdirCode = (mkdirError as NodeJS.ErrnoException).code;
    return failWrite(
      "failed",
      createToolError(
        "INTERNAL_ERROR",
        sanitizeWithPolicy(
          ctx,
          `Failed to create parent directory (${mkdirCode ?? "IO"}).`,
        ),
      ),
    );
  }
}

async function stageTempFile(
  tmpPath: string,
  proposedBytes: Uint8Array,
  ctx: LocalToolExecutionContext,
): Promise<AtomicWriteFailure | null> {
  let tmpCreated = false;
  try {
    const handle = await open(tmpPath, "wx", 0o600);
    tmpCreated = true;
    try {
      await handle.writeFile(proposedBytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    return null;
  } catch (error) {
    if (tmpCreated) {
      await rm(tmpPath, { force: true }).catch(() => undefined);
    }
    const code = (error as NodeJS.ErrnoException).code;
    return failWrite(
      "failed",
      createToolError(
        "INTERNAL_ERROR",
        sanitizeWithPolicy(
          ctx,
          `Failed to stage temporary write file (${code ?? "IO"}).`,
        ),
      ),
    );
  }
}

async function verifyExclusiveCreateAbsent(
  finalTargetPath: string,
  tmpPath: string,
  ctx: LocalToolExecutionContext,
): Promise<AtomicWriteFailure | null> {
  try {
    await lstat(finalTargetPath);
    await rm(tmpPath, { force: true }).catch(() => undefined);
    return failWrite(
      "failed",
      createToolError(
        "CONFLICT",
        "Target file was created concurrently; aborting exclusive create.",
      ),
    );
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return null;
    await rm(tmpPath, { force: true }).catch(() => undefined);
    return failWrite(
      "failed",
      createToolError(
        "INTERNAL_ERROR",
        sanitizeWithPolicy(
          ctx,
          `Failed to verify target before create (${code ?? "IO"}).`,
        ),
      ),
    );
  }
}

async function commitRenameAndVerifyReadback(
  tmpPath: string,
  finalTargetPath: string,
  proposedBytes: Uint8Array,
  displayLocation: FileDisplayLocation,
  ctx: LocalToolExecutionContext,
): Promise<AtomicWriteFileResult> {
  try {
    await rename(tmpPath, finalTargetPath);
  } catch (error) {
    await rm(tmpPath, { force: true }).catch(() => undefined);
    const code = (error as NodeJS.ErrnoException).code;
    return failWrite(
      "unknown-effect",
      createToolError(
        "POST_WRITE_CONFLICT",
        sanitizeWithPolicy(
          ctx,
          `Atomic commit rename failed (${code ?? "IO"}); target file state must be verified.`,
        ),
        { effect: "possible" },
      ),
    );
  }

  const proposedDigest = computeFileRevision(proposedBytes);
  const checkedAt = new Date().toISOString();
  let readBackBytes: Uint8Array;
  try {
    readBackBytes = await readFile(finalTargetPath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return failWrite(
      "unknown-effect",
      createToolError(
        "POST_WRITE_CONFLICT",
        sanitizeWithPolicy(
          ctx,
          `Post-write readback failed (${code ?? "IO"}); file state could not be confirmed.`,
        ),
        { effect: "possible", details: { proposedDigest, checkedAt } },
      ),
    );
  }

  const readBackDigest = computeFileRevision(readBackBytes);
  if (readBackDigest !== proposedDigest) {
    return failWrite(
      "unknown-effect",
      createToolError(
        "POST_WRITE_CONFLICT",
        "Post-write readback digest did not match proposed content; file may have been modified concurrently.",
        {
          effect: "possible",
          details: {
            proposedDigest,
            readBackDigest,
            readBackMatchesProposed: false,
            checkedAt,
          },
        },
      ),
    );
  }

  return {
    ok: true,
    afterRevision: readBackDigest,
    afterBytes: readBackBytes.byteLength,
    verification: {
      proposedDigest,
      readBackDigest,
      readBackMatchesProposed: true,
      checkedAt,
    },
    displayLocation,
  };
}

/**
 * Performs pre-write size/quota/TOCTOU/policy checks, writes a sibling temporary file with fsync,
 * atomically renames into place, and verifies the written bytes via readback SHA-256 comparison.
 */
export async function atomicWriteAndVerifyFile(
  input: AtomicWriteFileInput,
): Promise<AtomicWriteFileResult> {
  const {
    rawPath,
    directoryId,
    mode,
    proposedBytes,
    createParents,
    existingTargetBytes,
    toolName,
    ctx,
  } = input;

  if (ctx.signal.aborted) {
    return failWrite(
      "cancelled",
      createToolError("CANCELLED", "File write cancelled before writing."),
    );
  }

  if (proposedBytes.byteLength > ctx.limits.maxWriteFileBytes) {
    return failWrite(
      "failed",
      createToolError(
        "OUTPUT_LIMIT",
        `File write size (${proposedBytes.byteLength} bytes) exceeds maximum limit of ${ctx.limits.maxWriteFileBytes} bytes.`,
        {
          details: {
            proposedBytes: proposedBytes.byteLength,
            maxWriteFileBytes: ctx.limits.maxWriteFileBytes,
          },
        },
      ),
    );
  }

  const rechecked = resolveAndAuthorizeFileTarget({
    rawPath,
    directoryId,
    intent: "write",
    toolName,
    ctx,
  });
  if (!rechecked.ok) return failWrite("failed", rechecked.error);

  const inspectErr = await inspectTargetBeforeWrite(
    rechecked.target.resolvedPath,
    mode,
    ctx,
  );
  if (inspectErr) return inspectErr;

  const quotaScope = ctx.filePolicy.getWriteQuotaRoot?.(rechecked.target);
  if (quotaScope) {
    const quota = await checkDirectoryWriteQuota(
      quotaScope.rootRealPath,
      quotaScope.maxTotalBytes,
      existingTargetBytes,
      proposedBytes.byteLength,
    );
    if (!quota.allowed) {
      return failWrite(
        "failed",
        createToolError(
          "STORAGE_QUOTA_EXCEEDED",
          `Write would exceed directory storage quota (${quota.projectedBytes} > ${quota.maxBytes} bytes).`,
          {
            details: {
              currentBytes: quota.currentBytes,
              projectedBytes: quota.projectedBytes,
              maxBytes: quota.maxBytes,
            },
          },
        ),
      );
    }
  }

  if (ctx.signal.aborted) {
    return failWrite(
      "cancelled",
      createToolError(
        "CANCELLED",
        "File write cancelled before creating temporary file.",
      ),
    );
  }

  const parentErr = await ensureWriteParentDir(
    path.dirname(rechecked.target.realPath),
    directoryId,
    createParents,
    ctx,
  );
  if (parentErr) return parentErr;

  const postMkdirCheck = resolveAndAuthorizeFileTarget({
    rawPath,
    directoryId,
    intent: "write",
    toolName,
    ctx,
  });
  if (!postMkdirCheck.ok) return failWrite("failed", postMkdirCheck.error);

  const finalTargetPath = postMkdirCheck.target.realPath;
  const tmpPath = path.join(
    path.dirname(finalTargetPath),
    makeTempFileName(path.basename(finalTargetPath), ctx.operationId),
  );

  const stageErr = await stageTempFile(tmpPath, proposedBytes, ctx);
  if (stageErr) return stageErr;

  if (ctx.signal.aborted) {
    await rm(tmpPath, { force: true }).catch(() => undefined);
    return failWrite(
      "cancelled",
      createToolError("CANCELLED", "File write cancelled before atomic commit."),
    );
  }

  if (mode === "create") {
    const createErr = await verifyExclusiveCreateAbsent(finalTargetPath, tmpPath, ctx);
    if (createErr) return createErr;
  }

  return commitRenameAndVerifyReadback(
    tmpPath,
    finalTargetPath,
    proposedBytes,
    postMkdirCheck.displayLocation,
    ctx,
  );
}
