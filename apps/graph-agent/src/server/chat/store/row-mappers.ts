import type {
  ConversationActivityStatus,
  ConversationActorRef,
  ConversationErrorSummary,
  ConversationLastRunStatus,
  ConversationListItem,
  MessageDisplayMeta,
  MessageErrorSummary,
  MessageMentions,
  ModelSelection,
  NormalizedToolUsage,
  NormalizedUsage,
} from "@astra-conductor/contract/graph-agent";
import type { PersistedChatMessage, PersistedMessageSegment } from "../ports.js";
import type {
  ChatMessageRow,
  ConversationRow,
  ModelCallDetailRecord,
  ModelCallDetailRow,
} from "./row-types.js";

const DEFAULT_LIST_LIMIT = 50;
const MAX_LIST_LIMIT = 200;
const MAX_PREVIEW_LENGTH = 160;

export function parseJsonOrNull<T>(raw: string | null): T | null {
  if (raw === null) return null;
  return JSON.parse(raw) as T;
}

export function normalizeLimit(limit: number | undefined): number {
  if (limit === undefined) return DEFAULT_LIST_LIMIT;
  return Math.min(Math.max(1, Math.trunc(limit)), MAX_LIST_LIMIT);
}

export function extractTextPreview(parts: readonly PersistedMessageSegment[]): string {
  const chunks: string[] = [];
  for (const part of parts) {
    if (part.kind === "text" && part.text.trim()) {
      chunks.push(part.text.trim());
    }
  }
  if (chunks.length === 0) return "";
  return chunks.join(" ").replace(/\s+/g, " ").trim().slice(0, MAX_PREVIEW_LENGTH);
}

export function resolveActivityStatus(
  isRunning: boolean,
  lastRunStatus: ConversationLastRunStatus,
  hasUnread: boolean,
): ConversationActivityStatus {
  if (isRunning) return "running";
  if (lastRunStatus === "failed") return "failed";
  if (hasUnread) return "completed_unread";
  return "idle";
}

export function projectConversationRow(
  row: ConversationRow,
  resolvedActiveRunId: string | undefined,
  isRunning: boolean,
): ConversationListItem {
  const hasUnread = row.last_message_seq > row.last_read_seq;
  const unreadCount = Math.max(0, row.last_message_seq - row.last_read_seq);
  const item: ConversationListItem = {
    conversationId: row.conversation_id,
    workspaceId: row.workspace_id,
    kind: row.kind,
    purpose: row.purpose,
    title: row.title,
    titleSource: row.title_source,
    messageCount: row.message_count,
    lastMessageSeq: row.last_message_seq,
    lastReadSeq: row.last_read_seq,
    lastMessagePreview: row.last_message_preview,
    activityStatus: resolveActivityStatus(isRunning, row.last_run_status, hasUnread),
    hasUnread,
    unreadCount,
    lastRunStatus: row.last_run_status,
    rawRetentionState: row.raw_retention_state,
    canUnarchive: row.archived_at !== null && row.raw_retention_state === "reclaimable",
    revision: row.revision,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };

  const defaultSelection = parseJsonOrNull<ModelSelection>(row.default_selection_json);
  if (defaultSelection !== null) item.defaultSelection = defaultSelection;
  if (row.last_message_at !== null) item.lastMessageAt = row.last_message_at;
  if (resolvedActiveRunId !== undefined) item.activeRunId = resolvedActiveRunId;
  const lastErrorSummary = parseJsonOrNull<ConversationErrorSummary>(row.last_error_json);
  if (lastErrorSummary !== null) item.lastErrorSummary = lastErrorSummary;
  if (row.archived_at !== null) item.archivedAt = row.archived_at;
  if (row.reclaim_eligible_at !== null) item.reclaimEligibleAt = row.reclaim_eligible_at;
  if (row.raw_purged_at !== null) item.rawPurgedAt = row.raw_purged_at;
  if (row.raw_purge_reason !== null) item.rawPurgeReason = row.raw_purge_reason;
  return item;
}

export function rowToPersistedMessage(row: ChatMessageRow): PersistedChatMessage {
  const displayMeta = parseJsonOrNull<MessageDisplayMeta>(row.display_meta_json);
  const usageSummary = parseJsonOrNull<NormalizedUsage>(row.usage_summary_json);
  const error = parseJsonOrNull<MessageErrorSummary>(row.error_json);

  return {
    messageId: row.message_id,
    conversationId: row.conversation_id,
    workspaceId: row.workspace_id,
    ...(row.thread_id !== null && { threadId: row.thread_id }),
    messageSeq: row.message_seq,
    ...(row.turn_id !== null && { turnId: row.turn_id }),
    role: row.role,
    sender: JSON.parse(row.sender_json) as ConversationActorRef,
    ...(row.client_message_id !== null && { clientMessageId: row.client_message_id }),
    ...(row.reply_to_message_id !== null && {
      replyToMessageId: row.reply_to_message_id,
    }),
    mentions: JSON.parse(row.mentions_json) as MessageMentions,
    status: row.status,
    parts: JSON.parse(row.parts_json) as PersistedMessageSegment[],
    ...(displayMeta !== null && { displayMeta }),
    ...(usageSummary !== null && { usageSummary }),
    ...(error !== null && { error }),
    revision: row.revision,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.completed_at !== null && { completedAt: row.completed_at }),
  };
}

export function rowToCallDetail(row: ModelCallDetailRow): ModelCallDetailRecord {
  return {
    callId: row.call_id,
    conversationId: row.conversation_id,
    workspaceId: row.workspace_id,
    messageId: row.message_id,
    turnId: row.turn_id,
    stepId: row.step_id,
    attemptIndex: row.attempt_index,
    transportAttemptCount: row.transport_attempt_count,
    authRefreshCount: row.auth_refresh_count,
    providerId: row.provider_id,
    offeringId: row.offering_id,
    accountId: row.account_id,
    modelId: row.model_id,
    upstreamModelId: row.upstream_model_id,
    protocol: row.protocol,
    bindingRevision: row.binding_revision,
    promptSnapshotHash: row.prompt_snapshot_hash,
    requestMetaJson: row.request_meta_json,
    requestObjectId: row.request_object_id,
    responseObjectId: row.response_object_id,
    continuationObjectId: row.continuation_object_id,
    continuationBindingFingerprint: row.continuation_binding_fingerprint,
    toolDetailObjectIds: JSON.parse(row.tool_detail_object_ids_json) as string[],
    objectCaptureState: row.object_capture_state,
    tokensIn: row.tokens_in,
    tokensOut: row.tokens_out,
    tokensCacheRead: row.tokens_cache_read,
    tokensCacheWrite: row.tokens_cache_write,
    tokensReasoning: row.tokens_reasoning,
    usageProvenance: row.usage_provenance,
    usageRawJson: row.usage_raw_json,
    toolUsage: parseJsonOrNull<NormalizedToolUsage>(row.tool_usage_json),
    finishReason: row.finish_reason,
    stopReasonNormalized: row.stop_reason_normalized,
    httpStatus: row.http_status,
    error: parseJsonOrNull<MessageErrorSummary>(row.error_json),
    startedAt: row.started_at,
    firstByteAt: row.first_byte_at,
    firstTokenAt: row.first_token_at,
    completedAt: row.completed_at,
    ttftMs: row.ttft_ms,
    durationMs: row.duration_ms,
    revision: row.revision,
  };
}
