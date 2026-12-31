import { AppError, type AppErrorCode } from "@astra-conductor/core/internal";

export type ChatStoreErrorReason =
  | "INVALID_DATA_DIRECTORY_PATH"
  | "DATA_DIRECTORY_OVERLAPS_FORBIDDEN_PATH"
  | "DATA_DIRECTORY_NOT_WRITABLE"
  | "DATA_DIRECTORY_LOCKED"
  | "DATA_DIRECTORY_UNAVAILABLE"
  | "CONVERSATION_NOT_FOUND"
  | "CONVERSATION_ARCHIVED"
  | "CONVERSATION_RUN_ACTIVE"
  | "CONVERSATION_RAW_DATA_PURGED"
  | "MESSAGE_NOT_FOUND"
  | "MESSAGE_REVISION_CONFLICT"
  | "MESSAGE_ALREADY_FINALIZED"
  | "CALL_NOT_FOUND"
  | "RUN_OWNERSHIP_MISMATCH"
  | "STORE_CLOSING"
  | "INVALID_OBJECT_ID"
  | "INVALID_PAGINATION_CURSOR"
  | "OBJECT_WRITE_FAILED"
  | "OBJECT_NOT_FOUND"
  | "SCHEMA_INCOMPATIBLE";

const reasonToAppErrorCode: Record<ChatStoreErrorReason, AppErrorCode> = {
  INVALID_DATA_DIRECTORY_PATH: "validation",
  DATA_DIRECTORY_OVERLAPS_FORBIDDEN_PATH: "conflict",
  DATA_DIRECTORY_NOT_WRITABLE: "validation",
  DATA_DIRECTORY_LOCKED: "conflict",
  DATA_DIRECTORY_UNAVAILABLE: "service-unavailable",
  CONVERSATION_NOT_FOUND: "not-found",
  CONVERSATION_ARCHIVED: "conflict",
  CONVERSATION_RUN_ACTIVE: "conflict",
  CONVERSATION_RAW_DATA_PURGED: "conflict",
  MESSAGE_NOT_FOUND: "not-found",
  MESSAGE_REVISION_CONFLICT: "conflict",
  MESSAGE_ALREADY_FINALIZED: "conflict",
  CALL_NOT_FOUND: "not-found",
  RUN_OWNERSHIP_MISMATCH: "conflict",
  STORE_CLOSING: "service-unavailable",
  INVALID_OBJECT_ID: "validation",
  INVALID_PAGINATION_CURSOR: "validation",
  OBJECT_WRITE_FAILED: "storage",
  OBJECT_NOT_FOUND: "not-found",
  SCHEMA_INCOMPATIBLE: "storage",
};

export class ChatStoreError extends AppError {
  readonly reason: ChatStoreErrorReason;

  constructor(
    reason: ChatStoreErrorReason,
    message: string,
    options?: { retryable?: boolean; cause?: unknown },
  ) {
    super(reasonToAppErrorCode[reason], message, options?.retryable ?? false, {
      ...(options?.cause !== undefined && { cause: options.cause }),
    });
    this.name = "ChatStoreError";
    this.reason = reason;
  }
}
