import type { ChatJsonObject } from "@astra-conductor/core/internal";
import type { FileResourceLockManager } from "./resource-lock.js";

export const DEFAULT_MAX_CONCURRENT_TOOL_CALLS = 4;
export const DEFAULT_MAX_READ_FILE_BYTES = 16 * 1024 * 1024;
export const DEFAULT_MAX_WRITE_FILE_BYTES = 4 * 1024 * 1024;
export const DEFAULT_CHAT_TEMP_QUOTA_BYTES = 32 * 1024 * 1024;
export const DEFAULT_READ_MAX_LINES = 1000;
export const MAX_READ_MAX_LINES = 5000;
export const DEFAULT_READ_MAX_BYTES = 262_144;
export const MAX_FILE_PATH_LENGTH = 4096;
export const MAX_OUTPUT_PREVIEW_CHARS = 512;
export const MAX_EDIT_REPLACEMENTS = 50;

export type ToolMode = "chat" | "work";
export type ToolCategory = "file-read" | "file-write" | "other";
export type ToolConcurrencyMode = "parallel-read" | "serial-write";
export type FileAccessIntent = "list" | "read" | "write";

export type FileAccessPolicyId =
  | "chat-restricted"
  | "confirm"
  | "auto-approve"
  | "full-access"
  | "security-research";

export interface NormalizedPathFeatures {
  readonly isAbsolute: boolean;
  readonly isRootPath: boolean;
  readonly isDriveAbsolute: boolean;
  readonly isUncPath: boolean;
  readonly isLinuxMountedOrDevicePath: boolean;
  readonly hasParentTraversal: boolean;
  readonly hasSymlinkOrReparsePoint: boolean;
}

export interface NormalizedPathTarget {
  readonly rawPath: string;
  readonly directoryId?: string;
  /** Normalized absolute path resolved via path.resolve. */
  readonly resolvedPath: string;
  /** Canonical path resolved via the deepest existing ancestor's realpath. */
  readonly realPath: string;
  /** Structural and risk features annotated for security policy evaluation. */
  readonly features: NormalizedPathFeatures;
}

export interface FileDisplayLocation {
  readonly directoryId: string;
  readonly relativePath: string;
}

export interface FileAccessDecision {
  readonly decision: "allow" | "deny" | "require-approval";
  readonly reason?: string;
  /** Sanitized display location visible to the model and UI. */
  readonly displayLocation?: FileDisplayLocation;
}

export interface FileOperationMeta {
  readonly toolName?: string;
  readonly isDirectoryProbe?: boolean;
}

export interface WriteQuotaScope {
  readonly rootRealPath: string;
  readonly maxTotalBytes: number;
}

/** Shared read-only attachment reference consumed by files_read and future media_view. */
export interface AttachedFileRef {
  /** Logical identifier exposed inside the "attachments" directory scope. */
  readonly refId: string;
  /** Optional display filename for user-facing labels or secondary lookup. */
  readonly displayName?: string;
  /** Absolute host filesystem path to the attachment blob. */
  readonly absolutePath: string;
  /** Optional MIME media type (e.g. "text/plain", "image/png"). */
  readonly mediaType?: string;
  /** Optional known byte size. */
  readonly byteLength?: number;
}

export interface VirtualDirectoryEntry {
  readonly directoryId: string;
  readonly relativePath: string;
  readonly kind: "file" | "directory";
  readonly sizeBytes?: number;
}

export interface IFileAccessPolicy {
  readonly policyId: FileAccessPolicyId;
  authorize(
    target: NormalizedPathTarget,
    intent: FileAccessIntent,
    operationMeta?: FileOperationMeta,
  ): FileAccessDecision;
  /** Resolves the base directory for relative paths under a given directoryId. */
  resolveBaseDirectory?(directoryId?: string): string | undefined;
  /** Resolves a registered read-only attachment ref by directoryId/path if applicable. */
  resolveAttachmentRef?(
    directoryId: string | undefined,
    rawPath: string,
  ): AttachedFileRef | undefined;
  /** Lists registered virtual entries for virtual scopes such as "attachments". */
  listVirtualEntries?(directoryId: string): readonly VirtualDirectoryEntry[] | undefined;
  /** Returns quota scope if writes to this target are bounded by a directory total quota. */
  getWriteQuotaRoot?(target: NormalizedPathTarget): WriteQuotaScope | undefined;
  /** Returns true when a missing directory is an allowed lazy-initialized root (e.g. chat-temp). */
  isUninitializedAllowedDirectory?(target: NormalizedPathTarget): boolean;
  /** Redacts host absolute root paths from error messages or previews. */
  sanitizeText?(text: string): string;
}

export type ToolErrorCode =
  | "INVALID_ARGUMENT"
  | "UNSUPPORTED_CAPABILITY"
  | "NOT_FOUND"
  | "NO_MATCH"
  | "AMBIGUOUS_MATCH"
  | "CONFLICT"
  | "PERMISSION_REQUIRED"
  | "OUTPUT_LIMIT"
  | "STORAGE_QUOTA_EXCEEDED"
  | "POST_WRITE_CONFLICT"
  | "CANCELLED"
  | "INTERNAL_ERROR";

export interface LocalToolError {
  readonly code: ToolErrorCode;
  readonly message: string;
  readonly retryable: boolean;
  readonly effect: "none" | "possible" | "confirmed";
  readonly details?: Record<string, unknown>;
}

export type LocalToolExecutionStatus =
  | "completed"
  | "failed"
  | "cancelled"
  | "unknown-effect";

export interface LocalToolExecutionResult {
  readonly operationId: string;
  readonly callId: string;
  readonly toolName: string;
  readonly status: LocalToolExecutionStatus;
  readonly data?: Record<string, unknown>;
  readonly error?: LocalToolError;
  readonly truncated?: boolean;
  /** Concise summary text for UI activity display. */
  readonly summaryText: string;
  /** Bounded short preview (max 512 chars) for UI activity display. */
  readonly outputPreview?: string;
  /** Serialized JSON string sent back into the next model step. */
  readonly modelOutput: string;
}

export interface LocalToolRuntimeLimits {
  readonly maxReadFileBytes: number;
  readonly maxWriteFileBytes: number;
  readonly chatTempQuotaBytes: number;
  readonly defaultReadMaxLines: number;
  readonly defaultReadMaxBytes: number;
}

export const DEFAULT_LOCAL_TOOL_RUNTIME_LIMITS: LocalToolRuntimeLimits = {
  maxReadFileBytes: DEFAULT_MAX_READ_FILE_BYTES,
  maxWriteFileBytes: DEFAULT_MAX_WRITE_FILE_BYTES,
  chatTempQuotaBytes: DEFAULT_CHAT_TEMP_QUOTA_BYTES,
  defaultReadMaxLines: DEFAULT_READ_MAX_LINES,
  defaultReadMaxBytes: DEFAULT_READ_MAX_BYTES,
};

export interface LocalToolExecutionContext {
  readonly operationId: string;
  readonly callId: string;
  readonly mode: ToolMode;
  readonly conversationId?: string;
  readonly filePolicy: IFileAccessPolicy;
  readonly resourceLocks: FileResourceLockManager;
  readonly defaultBaseDir?: string;
  readonly signal: AbortSignal;
  readonly limits: LocalToolRuntimeLimits;
}

export interface LocalToolHandlerOutcome {
  readonly status: LocalToolExecutionStatus;
  readonly data?: Record<string, unknown>;
  readonly error?: LocalToolError;
  readonly truncated?: boolean;
  readonly summaryText: string;
  readonly outputPreview?: string;
}

export type InputValidationResult<TInput> =
  | { readonly ok: true; readonly value: TInput }
  | { readonly ok: false; readonly error: LocalToolError };

export interface ToolResourceLockRequest {
  readonly canonicalPath: string;
  readonly mode: "read" | "write";
}

export type PreDispatchCheckResult =
  | { readonly ok: true; readonly lock?: ToolResourceLockRequest }
  | { readonly ok: false; readonly error: LocalToolError };

export interface LocalToolDefinition<TInput = Record<string, unknown>> {
  readonly name: string;
  readonly standardName?: string;
  readonly description: string;
  readonly category: ToolCategory;
  readonly concurrencyMode: ToolConcurrencyMode;
  readonly allowedModes: readonly ToolMode[];
  readonly parameters: ChatJsonObject;
  validateInput(raw: Record<string, unknown>): InputValidationResult<TInput>;
  prepareDispatch?(input: TInput, ctx: LocalToolExecutionContext): PreDispatchCheckResult;
  execute(
    input: TInput,
    ctx: LocalToolExecutionContext,
  ): Promise<LocalToolHandlerOutcome>;
}

export function createToolError(
  code: ToolErrorCode,
  message: string,
  options?: {
    readonly retryable?: boolean;
    readonly effect?: "none" | "possible" | "confirmed";
    readonly details?: Record<string, unknown>;
  },
): LocalToolError {
  return {
    code,
    message,
    retryable: options?.retryable ?? false,
    effect: options?.effect ?? "none",
    ...(options?.details !== undefined ? { details: options.details } : {}),
  };
}
