import type Database from "better-sqlite3";
import type {
  ConversationErrorSummary,
  NormalizedUsage,
} from "@astra-conductor/contract/graph-agent";
import {
  toPublicMessage,
  type CommitSegmentInput,
  type CommitSegmentResult,
  type FinalizeRunInput,
  type FinalizeRunResult,
} from "../ports.js";
import { aggregateMessageCallUsage } from "./call-mutations.js";
import { ChatStoreError } from "./ChatStoreError.js";
import { nextWorkspaceArchiveSeq } from "./message-queries.js";
import {
  extractTextPreview,
  parseJsonOrNull,
  rowToPersistedMessage,
} from "./row-mappers.js";
import type { ChatMessageRow } from "./row-types.js";

/** Conditional segment snapshot commit; rolls back entire tx if 0 rows match. */
export function commitSegmentSnapshotTx(
  db: Database.Database,
  input: CommitSegmentInput,
): CommitSegmentResult {
  const nowIso = input.nowIso ?? new Date().toISOString();
  const nextStatus = input.status ?? "streaming";

  return db.transaction(() => {
    const result = db
      .prepare(
        `UPDATE chat_messages
         SET
           status = ?,
           parts_json = ?,
           display_meta_json = COALESCE(?, display_meta_json),
           usage_summary_json = COALESCE(?, usage_summary_json),
           updated_at = ?,
           revision = revision + 1
         WHERE message_id = ?
           AND conversation_id = ?
           AND revision = ?
           AND completed_at IS NULL`,
      )
      .run(
        nextStatus,
        JSON.stringify(input.parts),
        input.displayMeta ? JSON.stringify(input.displayMeta) : null,
        input.usageSummary ? JSON.stringify(input.usageSummary) : null,
        nowIso,
        input.messageId,
        input.conversationId,
        input.expectedRevision,
      );

    if (result.changes === 0) {
      const existing = db
        .prepare(
          "SELECT conversation_id, revision, completed_at FROM chat_messages WHERE message_id = ?",
        )
        .get(input.messageId) as
        | { conversation_id: string; revision: number; completed_at: string | null }
        | undefined;
      if (!existing || existing.conversation_id !== input.conversationId) {
        throw new ChatStoreError("MESSAGE_NOT_FOUND", `消息不存在：${input.messageId}`);
      }
      if (existing.completed_at !== null) {
        throw new ChatStoreError(
          "MESSAGE_ALREADY_FINALIZED",
          `消息已进入终态，拒绝迟到段写入：${input.messageId}`,
        );
      }
      throw new ChatStoreError(
        "MESSAGE_REVISION_CONFLICT",
        `消息修订冲突（预期 ${input.expectedRevision}，当前 ${existing.revision}）：${input.messageId}`,
      );
    }

    const preview = extractTextPreview(input.parts);
    if (preview) {
      db.prepare(
        `UPDATE conversations
         SET last_message_preview = ?, last_message_at = ?, updated_at = ?
         WHERE conversation_id = ?`,
      ).run(preview, nowIso, nowIso, input.conversationId);
    }

    const updated = db
      .prepare("SELECT * FROM chat_messages WHERE message_id = ?")
      .get(input.messageId) as ChatMessageRow;

    return {
      message: toPublicMessage(rowToPersistedMessage(updated)),
      revision: updated.revision,
    };
  })();
}

function updateConversationAfterFinalize(
  db: Database.Database,
  input: FinalizeRunInput,
  completedAt: string,
): void {
  const conversationErrorJson =
    input.status === "failed" && input.error
      ? JSON.stringify({
          code: input.error.code,
          message: input.error.message,
          occurredAt: completedAt,
        } satisfies ConversationErrorSummary)
      : null;

  const assistantPreview = extractTextPreview(input.parts);
  db.prepare(
    `UPDATE conversations
     SET
       last_run_status = ?,
       last_error_json = ?,
       last_message_preview = CASE WHEN ? <> '' THEN ? ELSE last_message_preview END,
       last_message_at = CASE WHEN ? <> '' THEN ? ELSE last_message_at END,
       updated_at = ?,
       revision = revision + 1
     WHERE conversation_id = ?`,
  ).run(
    input.status,
    conversationErrorJson,
    assistantPreview,
    assistantPreview,
    assistantPreview,
    completedAt,
    completedAt,
    input.conversationId,
  );
}

/** Seals the assistant message ONCE in a single tx; idempotent on repeated finalize. */
export function finalizeRunTx(
  db: Database.Database,
  input: FinalizeRunInput,
): FinalizeRunResult {
  return db.transaction(() => {
    const existing = db
      .prepare("SELECT * FROM chat_messages WHERE message_id = ? AND conversation_id = ?")
      .get(input.messageId, input.conversationId) as ChatMessageRow | undefined;
    if (!existing) {
      throw new ChatStoreError("MESSAGE_NOT_FOUND", `消息不存在：${input.messageId}`);
    }
    if (existing.turn_id !== input.turnId) {
      throw new ChatStoreError(
        "RUN_OWNERSHIP_MISMATCH",
        `运行归属不匹配（预期 ${existing.turn_id ?? "null"}，收到 ${input.turnId}）`,
      );
    }
    if (existing.completed_at !== null) {
      return {
        message: toPublicMessage(rowToPersistedMessage(existing)),
        alreadyFinalized: true,
      };
    }
    if (
      input.expectedRevision !== undefined &&
      existing.revision !== input.expectedRevision
    ) {
      throw new ChatStoreError(
        "MESSAGE_REVISION_CONFLICT",
        `收尾修订冲突（预期 ${input.expectedRevision}，当前 ${existing.revision}）：${input.messageId}`,
      );
    }

    const completedAt = input.completedAt ?? new Date().toISOString();
    const archiveSeq = nextWorkspaceArchiveSeq(db, existing.workspace_id);
    const aggregatedUsage =
      input.usageSummary ??
      aggregateMessageCallUsage(db, input.messageId) ??
      parseJsonOrNull<NormalizedUsage>(existing.usage_summary_json);

    const updateResult = db
      .prepare(
        `UPDATE chat_messages
         SET
           status = ?,
           parts_json = ?,
           display_meta_json = COALESCE(?, display_meta_json),
           usage_summary_json = ?,
           error_json = ?,
           archive_seq = ?,
           completed_at = ?,
           updated_at = ?,
           revision = revision + 1
         WHERE message_id = ?
           AND conversation_id = ?
           AND turn_id = ?
           AND revision = ?
           AND completed_at IS NULL`,
      )
      .run(
        input.status,
        JSON.stringify(input.parts),
        input.displayMeta ? JSON.stringify(input.displayMeta) : null,
        aggregatedUsage ? JSON.stringify(aggregatedUsage) : null,
        input.error ? JSON.stringify(input.error) : null,
        archiveSeq,
        completedAt,
        completedAt,
        input.messageId,
        input.conversationId,
        input.turnId,
        existing.revision,
      );

    if (updateResult.changes === 0) {
      throw new ChatStoreError(
        "MESSAGE_REVISION_CONFLICT",
        `消息并发冲突导致收尾失败：${input.messageId}`,
      );
    }

    updateConversationAfterFinalize(db, input, completedAt);

    const finalized = db
      .prepare("SELECT * FROM chat_messages WHERE message_id = ?")
      .get(input.messageId) as ChatMessageRow;

    return {
      message: toPublicMessage(rowToPersistedMessage(finalized)),
      alreadyFinalized: false,
    };
  })();
}
