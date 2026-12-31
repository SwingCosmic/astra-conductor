import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import type {
  ActiveRunSummary,
  ConversationActorRef,
  ConversationMessagesPage,
  RawRetentionState,
} from "@astra-conductor/contract/graph-agent";
import {
  toPublicMessage,
  type AcceptTurnInput,
  type AcceptTurnResult,
  type ListMessagesQuery,
  type PersistedChatMessage,
} from "../ports.js";
import { ChatStoreError } from "./ChatStoreError.js";
import { createConversationTx, findActiveRunInDb } from "./conversation-queries.js";
import {
  extractTextPreview,
  normalizeLimit,
  rowToPersistedMessage,
} from "./row-mappers.js";
import type { ChatMessageRow, ConversationRow } from "./row-types.js";

const MAX_AUTO_TITLE_LENGTH = 60;
const DEFAULT_ASSISTANT_ACTOR: ConversationActorRef = {
  kind: "agent",
  instanceId: "default-assistant",
};

export function nextWorkspaceArchiveSeq(
  db: Database.Database,
  workspaceId: string,
): number {
  const row = db
    .prepare(
      "SELECT COALESCE(MAX(archive_seq), 0) AS max_seq FROM chat_messages WHERE workspace_id = ?",
    )
    .get(workspaceId) as { max_seq: number };
  return row.max_seq + 1;
}

export function listMessagesPage(
  db: Database.Database,
  query: ListMessagesQuery,
  activeRun?: ActiveRunSummary | null,
): ConversationMessagesPage {
  const conv = db
    .prepare(
      "SELECT conversation_id, raw_retention_state FROM conversations WHERE conversation_id = ?",
    )
    .get(query.conversationId) as
    | { conversation_id: string; raw_retention_state: RawRetentionState }
    | undefined;
  if (!conv) {
    throw new ChatStoreError(
      "CONVERSATION_NOT_FOUND",
      `会话不存在：${query.conversationId}`,
    );
  }

  const limit = normalizeLimit(query.limit);
  const rows = (
    query.beforeSeq !== undefined
      ? db
          .prepare(
            `SELECT * FROM chat_messages
             WHERE conversation_id = ? AND message_seq < ?
             ORDER BY message_seq DESC
             LIMIT ?`,
          )
          .all(query.conversationId, query.beforeSeq, limit + 1)
      : db
          .prepare(
            `SELECT * FROM chat_messages
             WHERE conversation_id = ?
             ORDER BY message_seq DESC
             LIMIT ?`,
          )
          .all(query.conversationId, limit + 1)
  ) as ChatMessageRow[];

  const hasMore = rows.length > limit;
  const pageRowsAsc = [...(hasMore ? rows.slice(0, limit) : rows)].reverse();
  const messages = pageRowsAsc.map(row => toPublicMessage(rowToPersistedMessage(row)));
  const firstSeq = pageRowsAsc[0]?.message_seq ?? null;

  return {
    conversationId: query.conversationId,
    messages,
    hasMore,
    nextBeforeSeq: hasMore ? firstSeq : null,
    activeRun:
      activeRun !== undefined ? activeRun : findActiveRunInDb(db, query.conversationId),
    rawRetentionState: conv.raw_retention_state,
  };
}

export function getPersistedMessage(
  db: Database.Database,
  messageId: string,
): PersistedChatMessage | null {
  const row = db
    .prepare("SELECT * FROM chat_messages WHERE message_id = ?")
    .get(messageId) as ChatMessageRow | undefined;
  return row ? rowToPersistedMessage(row) : null;
}

function findDeduplicatedTurn(
  db: Database.Database,
  conversationId: string,
  clientMessageId: string,
): AcceptTurnResult | null {
  const existingUser = db
    .prepare(
      `SELECT * FROM chat_messages
       WHERE conversation_id = ? AND client_message_id = ?`,
    )
    .get(conversationId, clientMessageId) as ChatMessageRow | undefined;
  if (!existingUser) return null;
  if (!existingUser.turn_id) {
    throw new ChatStoreError(
      "MESSAGE_REVISION_CONFLICT",
      `已存在的用户消息缺少 turn_id：${existingUser.message_id}`,
    );
  }
  const existingAssistant = db
    .prepare(
      `SELECT * FROM chat_messages
       WHERE conversation_id = ? AND turn_id = ? AND role = 'assistant'
       ORDER BY message_seq ASC
       LIMIT 1`,
    )
    .get(conversationId, existingUser.turn_id) as ChatMessageRow | undefined;
  if (!existingAssistant) {
    throw new ChatStoreError(
      "MESSAGE_NOT_FOUND",
      `去重命中的轮次缺少助手消息占位：${existingUser.turn_id}`,
    );
  }
  return {
    userMessage: toPublicMessage(rowToPersistedMessage(existingUser)),
    assistantMessage: toPublicMessage(rowToPersistedMessage(existingAssistant)),
    turnId: existingUser.turn_id,
    deduplicated: true,
  };
}

function assertCanAcceptNewTurn(db: Database.Database, conv: ConversationRow): void {
  if (conv.archived_at !== null) {
    throw new ChatStoreError("CONVERSATION_ARCHIVED", "已归档会话为只读，无法发送新消息");
  }
  const activeMessage = db
    .prepare(
      `SELECT message_id FROM chat_messages
       WHERE conversation_id = ? AND status IN ('pending', 'streaming')
       LIMIT 1`,
    )
    .get(conv.conversation_id) as { message_id: string } | undefined;
  if (conv.last_run_status === "running" || activeMessage) {
    throw new ChatStoreError(
      "CONVERSATION_RUN_ACTIVE",
      "当前会话已有进行中的回复，请等待完成或先停止",
    );
  }
}

/** Single-transaction turn acceptance: dedupe FIRST, then archive/active-run checks, then insert pair. */
export function acceptTurnTx(
  db: Database.Database,
  input: AcceptTurnInput,
): AcceptTurnResult {
  return db.transaction(() => {
    if (
      input.createIfMissing &&
      !db
        .prepare("SELECT 1 FROM conversations WHERE conversation_id = ?")
        .get(input.conversationId)
    ) {
      createConversationTx(db, {
        conversationId: input.conversationId,
        nowIso: input.nowIso,
      });
    }
    const conv = db
      .prepare("SELECT * FROM conversations WHERE conversation_id = ?")
      .get(input.conversationId) as ConversationRow | undefined;
    if (!conv) {
      throw new ChatStoreError(
        "CONVERSATION_NOT_FOUND",
        `会话不存在：${input.conversationId}`,
      );
    }

    const deduped = findDeduplicatedTurn(db, input.conversationId, input.clientMessageId);
    if (deduped) return deduped;

    assertCanAcceptNewTurn(db, conv);

    const nowIso = input.nowIso ?? new Date().toISOString();
    const turnId = input.turnId ?? randomUUID();
    const userMessageId = input.userMessageId ?? randomUUID();
    const assistantMessageId = input.assistantMessageId ?? randomUUID();
    const userSeq = conv.last_message_seq + 1;
    const assistantSeq = conv.last_message_seq + 2;
    const userArchiveSeq = nextWorkspaceArchiveSeq(db, conv.workspace_id);
    const mentionsJson = JSON.stringify(
      input.mentions ?? { mentionInstanceIds: [], mentionAll: false },
    );

    db.prepare(
      `INSERT INTO chat_messages (
        message_id, conversation_id, workspace_id, message_seq, turn_id,
        role, sender_json, client_message_id, reply_to_message_id, mentions_json,
        status, parts_json, archive_seq, created_at, updated_at, completed_at
      ) VALUES (?, ?, ?, ?, ?, 'user', ?, ?, ?, ?, 'completed', ?, ?, ?, ?, ?)`,
    ).run(
      userMessageId,
      conv.conversation_id,
      conv.workspace_id,
      userSeq,
      turnId,
      JSON.stringify(input.sender),
      input.clientMessageId,
      input.replyToMessageId ?? null,
      mentionsJson,
      JSON.stringify(input.parts),
      userArchiveSeq,
      nowIso,
      nowIso,
      nowIso,
    );

    db.prepare(
      `INSERT INTO chat_messages (
        message_id, conversation_id, workspace_id, message_seq, turn_id,
        role, sender_json, reply_to_message_id, mentions_json,
        status, parts_json, display_meta_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'assistant', ?, ?, ?, 'pending', '[]', ?, ?, ?)`,
    ).run(
      assistantMessageId,
      conv.conversation_id,
      conv.workspace_id,
      assistantSeq,
      turnId,
      JSON.stringify(DEFAULT_ASSISTANT_ACTOR),
      userMessageId,
      JSON.stringify({ mentionInstanceIds: [], mentionAll: false }),
      input.displayMeta ? JSON.stringify(input.displayMeta) : null,
      nowIso,
      nowIso,
    );

    const userPreview = extractTextPreview(input.parts);
    const nextTitle =
      conv.title === "" && conv.title_source === "auto" && userPreview
        ? userPreview.slice(0, MAX_AUTO_TITLE_LENGTH)
        : conv.title;

    db.prepare(
      `UPDATE conversations
       SET
         title = ?,
         default_selection_json = COALESCE(?, default_selection_json),
         message_count = message_count + 2,
         last_message_seq = ?,
         last_read_seq = MAX(last_read_seq, ?),
         last_run_status = 'running',
         last_error_json = NULL,
         last_message_preview = ?,
         last_message_at = ?,
         updated_at = ?,
         revision = revision + 1
       WHERE conversation_id = ?`,
    ).run(
      nextTitle,
      input.selection ? JSON.stringify(input.selection) : null,
      assistantSeq,
      userSeq,
      userPreview || conv.last_message_preview,
      nowIso,
      nowIso,
      conv.conversation_id,
    );

    const insertedUser = db
      .prepare("SELECT * FROM chat_messages WHERE message_id = ?")
      .get(userMessageId) as ChatMessageRow;
    const insertedAssistant = db
      .prepare("SELECT * FROM chat_messages WHERE message_id = ?")
      .get(assistantMessageId) as ChatMessageRow;

    return {
      userMessage: toPublicMessage(rowToPersistedMessage(insertedUser)),
      assistantMessage: toPublicMessage(rowToPersistedMessage(insertedAssistant)),
      turnId,
      deduplicated: false,
    };
  })();
}
