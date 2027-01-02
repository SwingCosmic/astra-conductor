import type Database from "better-sqlite3";
import type {
  NormalizedToolUsage,
  NormalizedUsage,
  UsageProvenance,
} from "@astra-conductor/contract/graph-agent";
import type {
  CreateCallBaselineInput,
  FinalizeCallInput,
  FinalizeCallResult,
} from "../ports.js";
import { ChatStoreError } from "./ChatStoreError.js";
import { parseJsonOrNull, rowToCallDetail } from "./row-mappers.js";
import type { ModelCallDetailRecord, ModelCallDetailRow } from "./row-types.js";

type ToolUsageCounterKey = "searches" | "fetches" | "imageSearches" | "codeExecutions";

const TOOL_USAGE_COUNTER_KEYS: readonly ToolUsageCounterKey[] = [
  "searches",
  "fetches",
  "imageSearches",
  "codeExecutions",
];

function sumNullable(values: ReadonlyArray<number | null>): number | null {
  let hasNumber = false;
  let total = 0;
  for (const val of values) {
    if (val !== null) {
      hasNumber = true;
      total += val;
    }
  }
  return hasNumber ? total : null;
}

function sumToolUsageCounter(
  usages: ReadonlyArray<NormalizedToolUsage>,
  key: ToolUsageCounterKey,
): number | undefined {
  let seen = false;
  let total = 0;
  for (const usage of usages) {
    const val = usage[key];
    if (val !== undefined) {
      seen = true;
      total += val;
    }
  }
  return seen ? total : undefined;
}

function mergeByToolEntries(
  usages: ReadonlyArray<NormalizedToolUsage>,
): Array<{ name: string; count: number; failedCount: number }> {
  const byToolMap = new Map<
    string,
    { name: string; count: number; failedCount: number }
  >();
  for (const usage of usages) {
    for (const item of usage.byTool ?? []) {
      const existing = byToolMap.get(item.name);
      if (existing) {
        existing.count += item.count;
        existing.failedCount += item.failedCount;
      } else {
        byToolMap.set(item.name, { ...item });
      }
    }
  }
  return [...byToolMap.values()];
}

function mergeToolUsages(
  rawUsages: ReadonlyArray<NormalizedToolUsage | null>,
): NormalizedToolUsage | undefined {
  const usages = rawUsages.filter((u): u is NormalizedToolUsage => u !== null);
  if (usages.length === 0) return undefined;

  const result: NormalizedToolUsage = {};
  let hasAny = false;
  for (const key of TOOL_USAGE_COUNTER_KEYS) {
    const summed = sumToolUsageCounter(usages, key);
    if (summed !== undefined) {
      result[key] = summed;
      hasAny = true;
    }
  }
  const byTool = mergeByToolEntries(usages);
  if (byTool.length > 0) {
    result.byTool = byTool;
    hasAny = true;
  }
  return hasAny ? result : undefined;
}

function mergeProvenance(
  provenances: ReadonlyArray<UsageProvenance | null>,
): UsageProvenance {
  const present = provenances.filter((p): p is UsageProvenance => p !== null);
  if (present.length === 0) return "unavailable";
  if (present.every(p => p === "provider")) return "provider";
  if (present.every(p => p === "unavailable")) return "unavailable";
  if (present.every(p => p === "provider" || p === "estimated")) return "estimated";
  return "partial";
}

function extractCallUsageColumns(input: FinalizeCallInput) {
  const usage = input.usage ?? null;
  return {
    tokensIn: usage !== null ? usage.tokensIn : null,
    tokensOut: usage !== null ? usage.tokensOut : null,
    tokensCacheRead: usage !== null ? usage.tokensCacheRead : null,
    tokensCacheWrite: usage !== null ? usage.tokensCacheWrite : null,
    tokensReasoning: usage !== null ? usage.tokensReasoning : null,
    usageProvenance: usage !== null ? usage.provenance : null,
    toolUsageJson: usage?.toolUsage ? JSON.stringify(usage.toolUsage) : null,
    usageRawJson:
      input.usageRaw !== undefined && input.usageRaw !== null
        ? JSON.stringify(input.usageRaw)
        : null,
  };
}

export function listCallDetailRecords(
  db: Database.Database,
  messageId: string,
): ModelCallDetailRecord[] {
  const rows = db
    .prepare(
      "SELECT * FROM model_call_details WHERE message_id = ? ORDER BY attempt_index ASC, started_at ASC",
    )
    .all(messageId) as ModelCallDetailRow[];
  return rows.map(rowToCallDetail);
}

export function listConversationCallDetailRecords(
  db: Database.Database,
  conversationId: string,
): ModelCallDetailRecord[] {
  const rows = db
    .prepare(
      "SELECT * FROM model_call_details WHERE conversation_id = ? ORDER BY started_at ASC, attempt_index ASC, rowid ASC",
    )
    .all(conversationId) as ModelCallDetailRow[];
  return rows.map(rowToCallDetail);
}

export function getCallDetailRecord(
  db: Database.Database,
  callId: string,
): ModelCallDetailRecord | null {
  const row = db
    .prepare("SELECT * FROM model_call_details WHERE call_id = ?")
    .get(callId) as ModelCallDetailRow | undefined;
  return row ? rowToCallDetail(row) : null;
}

export function createCallBaselineTx(
  db: Database.Database,
  input: CreateCallBaselineInput,
): void {
  db.transaction(() => {
    db.prepare(
      `INSERT INTO model_call_details (
        call_id, conversation_id, workspace_id, message_id, turn_id, step_id,
        attempt_index, transport_attempt_count, auth_refresh_count,
        provider_id, offering_id, account_id, model_id, upstream_model_id,
        protocol, binding_revision, prompt_snapshot_hash, request_meta_json,
        request_object_id, continuation_binding_fingerprint, object_capture_state,
        started_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      input.callId,
      input.conversationId,
      input.workspaceId,
      input.messageId,
      input.turnId ?? null,
      input.stepId ?? null,
      input.attemptIndex,
      input.providerId,
      input.offeringId,
      input.accountId,
      input.modelId,
      input.upstreamModelId,
      input.protocol,
      input.bindingRevision,
      input.promptSnapshotHash ?? null,
      input.requestMeta ? JSON.stringify(input.requestMeta) : null,
      input.requestObjectId ?? null,
      input.continuationBindingFingerprint ?? null,
      input.objectCaptureState ?? "pending",
      input.startedAt,
    );
  })();
}

/** Independent per-call settlement (§4.5). Idempotent on repeated finalize; preserves null vs 0. */
export function finalizeCallTx(
  db: Database.Database,
  input: FinalizeCallInput,
): FinalizeCallResult {
  const cols = extractCallUsageColumns(input);

  return db.transaction(() => {
    const existing = db
      .prepare("SELECT call_id, completed_at FROM model_call_details WHERE call_id = ?")
      .get(input.callId) as { call_id: string; completed_at: string | null } | undefined;

    if (!existing) {
      throw new ChatStoreError("CALL_NOT_FOUND", `模型调用不存在：${input.callId}`);
    }
    if (existing.completed_at !== null) {
      return { callId: input.callId, alreadyFinalized: true };
    }

    const result = db
      .prepare(
        `UPDATE model_call_details
         SET
           transport_attempt_count = ?,
           auth_refresh_count = ?,
           response_object_id = COALESCE(?, response_object_id),
           continuation_object_id = COALESCE(?, continuation_object_id),
           continuation_binding_fingerprint = COALESCE(?, continuation_binding_fingerprint),
           tool_detail_object_ids_json = ?,
           object_capture_state = ?,
           tokens_in = ?,
           tokens_out = ?,
           tokens_cache_read = ?,
           tokens_cache_write = ?,
           tokens_reasoning = ?,
           usage_provenance = ?,
           usage_raw_json = ?,
           tool_usage_json = ?,
           finish_reason = ?,
           stop_reason_normalized = ?,
           http_status = ?,
           error_json = ?,
           first_byte_at = ?,
           first_token_at = ?,
           completed_at = ?,
           ttft_ms = ?,
           duration_ms = ?,
           revision = revision + 1
         WHERE call_id = ? AND completed_at IS NULL`,
      )
      .run(
        input.transportAttemptCount,
        input.authRefreshCount,
        input.responseObjectId ?? null,
        input.continuationObjectId ?? null,
        input.continuationBindingFingerprint ?? null,
        JSON.stringify(input.toolDetailObjectIds ?? []),
        input.objectCaptureState,
        cols.tokensIn,
        cols.tokensOut,
        cols.tokensCacheRead,
        cols.tokensCacheWrite,
        cols.tokensReasoning,
        cols.usageProvenance,
        cols.usageRawJson,
        cols.toolUsageJson,
        input.finishReason ?? null,
        input.stopReasonNormalized,
        input.httpStatus ?? null,
        input.error ? JSON.stringify(input.error) : null,
        input.firstByteAt ?? null,
        input.firstTokenAt ?? null,
        input.completedAt,
        input.ttftMs ?? null,
        input.durationMs ?? null,
        input.callId,
      );

    return { callId: input.callId, alreadyFinalized: result.changes === 0 };
  })();
}

/** Aggregates normalized usage across all finalized `model_call_details` rows for `messageId`. */
export function aggregateMessageCallUsage(
  db: Database.Database,
  messageId: string,
): NormalizedUsage | undefined {
  const rows = db
    .prepare(
      `SELECT
         tokens_in, tokens_out, tokens_cache_read, tokens_cache_write,
         tokens_reasoning, usage_provenance, tool_usage_json
       FROM model_call_details
       WHERE message_id = ? AND completed_at IS NOT NULL
       ORDER BY attempt_index ASC, started_at ASC`,
    )
    .all(messageId) as Array<{
    tokens_in: number | null;
    tokens_out: number | null;
    tokens_cache_read: number | null;
    tokens_cache_write: number | null;
    tokens_reasoning: number | null;
    usage_provenance: UsageProvenance | null;
    tool_usage_json: string | null;
  }>;

  if (rows.length === 0) return undefined;

  const toolUsage = mergeToolUsages(
    rows.map(r => parseJsonOrNull<NormalizedToolUsage>(r.tool_usage_json)),
  );
  return {
    tokensIn: sumNullable(rows.map(r => r.tokens_in)),
    tokensOut: sumNullable(rows.map(r => r.tokens_out)),
    tokensCacheRead: sumNullable(rows.map(r => r.tokens_cache_read)),
    tokensCacheWrite: sumNullable(rows.map(r => r.tokens_cache_write)),
    tokensReasoning: sumNullable(rows.map(r => r.tokens_reasoning)),
    provenance: mergeProvenance(rows.map(r => r.usage_provenance)),
    ...(toolUsage !== undefined && { toolUsage }),
  };
}
