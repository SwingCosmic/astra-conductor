import type {
  ConversationKind,
  ConversationLastRunStatus,
  ConversationPurpose,
  ConversationTitleSource,
  MessageErrorSummary,
  MessageStatus,
  NormalizedToolUsage,
  RawPurgeReason,
  RawRetentionState,
  UsageProvenance,
} from "@astra-conductor/contract/graph-agent";
import type { ObjectCaptureState } from "../ports.js";

export interface ConversationRow {
  conversation_id: string;
  workspace_id: string;
  kind: ConversationKind;
  purpose: ConversationPurpose;
  title: string;
  title_source: ConversationTitleSource;
  member_refs_json: string;
  default_selection_json: string | null;
  message_count: number;
  last_message_seq: number;
  last_read_seq: number;
  last_run_status: ConversationLastRunStatus;
  last_error_json: string | null;
  last_message_preview: string;
  last_message_at: string | null;
  revision: number;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
  raw_retention_state: RawRetentionState;
  reclaim_eligible_at: string | null;
  raw_purged_at: string | null;
  raw_purge_reason: RawPurgeReason | null;
}

export interface ChatMessageRow {
  message_id: string;
  conversation_id: string;
  workspace_id: string;
  thread_id: string | null;
  message_seq: number;
  turn_id: string | null;
  role: "user" | "assistant" | "system" | "tool";
  sender_json: string;
  client_message_id: string | null;
  reply_to_message_id: string | null;
  mentions_json: string;
  status: MessageStatus;
  parts_json: string;
  display_meta_json: string | null;
  usage_summary_json: string | null;
  error_json: string | null;
  revision: number;
  archive_seq: number | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

export interface ModelCallDetailRow {
  call_id: string;
  conversation_id: string;
  workspace_id: string;
  message_id: string;
  turn_id: string | null;
  step_id: string | null;
  attempt_index: number;
  transport_attempt_count: number;
  auth_refresh_count: number;
  provider_id: string;
  offering_id: string;
  account_id: string;
  model_id: string;
  upstream_model_id: string;
  protocol: string;
  binding_revision: string;
  prompt_snapshot_hash: string | null;
  request_meta_json: string | null;
  request_object_id: string | null;
  response_object_id: string | null;
  continuation_object_id: string | null;
  continuation_binding_fingerprint: string | null;
  tool_detail_object_ids_json: string;
  object_capture_state: ObjectCaptureState;
  tokens_in: number | null;
  tokens_out: number | null;
  tokens_cache_read: number | null;
  tokens_cache_write: number | null;
  tokens_reasoning: number | null;
  usage_provenance: UsageProvenance | null;
  usage_raw_json: string | null;
  tool_usage_json: string | null;
  finish_reason: string | null;
  stop_reason_normalized: string | null;
  http_status: number | null;
  error_json: string | null;
  started_at: string;
  first_byte_at: string | null;
  first_token_at: string | null;
  completed_at: string | null;
  ttft_ms: number | null;
  duration_ms: number | null;
  revision: number;
}

export interface ModelCallDetailRecord {
  callId: string;
  conversationId: string;
  workspaceId: string;
  messageId: string;
  turnId: string | null;
  stepId: string | null;
  attemptIndex: number;
  transportAttemptCount: number;
  authRefreshCount: number;
  providerId: string;
  offeringId: string;
  accountId: string;
  modelId: string;
  upstreamModelId: string;
  protocol: string;
  bindingRevision: string;
  promptSnapshotHash: string | null;
  requestMetaJson: string | null;
  requestObjectId: string | null;
  responseObjectId: string | null;
  continuationObjectId: string | null;
  continuationBindingFingerprint: string | null;
  toolDetailObjectIds: string[];
  objectCaptureState: ObjectCaptureState;
  tokensIn: number | null;
  tokensOut: number | null;
  tokensCacheRead: number | null;
  tokensCacheWrite: number | null;
  tokensReasoning: number | null;
  usageProvenance: UsageProvenance | null;
  usageRawJson: string | null;
  toolUsage: NormalizedToolUsage | null;
  finishReason: string | null;
  stopReasonNormalized: string | null;
  httpStatus: number | null;
  error: MessageErrorSummary | null;
  startedAt: string;
  firstByteAt: string | null;
  firstTokenAt: string | null;
  completedAt: string | null;
  ttftMs: number | null;
  durationMs: number | null;
  revision: number;
}
