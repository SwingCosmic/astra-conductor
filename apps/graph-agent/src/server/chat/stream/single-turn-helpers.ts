import type {
  MessageDisplayMeta,
  NoticeMessageSegment,
  UnifiedChatMessage,
} from "@astra-conductor/contract/graph-agent";
import {
  stopReasonNotice,
  type NormalizedStopReason,
} from "@astra-conductor/core/internal";
import type { IConversationStore, StepExecutionOutcome } from "../ports.js";
import { SegmentAccumulator } from "./SegmentAccumulator.js";
import { createEmptyUsage } from "./usage-aggregation.js";

export type DisplayMetaBase = Omit<
  MessageDisplayMeta,
  "responseStartedAt" | "responseDurationMs" | "workSpanDurationsMs"
>;

const SINGLE_TURN_NOTICE_LEVELS: Readonly<
  Partial<Record<NormalizedStopReason, NoticeMessageSegment["level"]>>
> = {
  length: "warning",
  "content-filter": "warning",
  "tool-calls": "info",
  "pause-turn": "info",
  interrupted: "warning",
  cancelled: "info",
};

/** Maps normalized stop reasons to the single-turn Chat notice segments specified in §4.4. */
export function buildSingleTurnStopNotice(
  stopReason: NormalizedStopReason,
): Pick<NoticeMessageSegment, "level" | "code" | "text"> | null {
  const level = SINGLE_TURN_NOTICE_LEVELS[stopReason];
  if (!level) return null;
  const text = stopReasonNotice(stopReason);
  if (!text) return null;
  return { level, code: stopReason, text };
}

export function buildCancelledOutcome(
  callId: string,
  assistantMessage: UnifiedChatMessage,
): StepExecutionOutcome {
  return {
    callId,
    messageId: assistantMessage.messageId,
    status: "cancelled",
    segments: [],
    persistedSegments: [],
    messageRevision: assistantMessage.revision,
    usage: createEmptyUsage(),
    stopReason: "cancelled",
    pendingLocalToolCalls: [],
    requiresPauseTurnContinuation: false,
    continuationState: null,
  };
}

export function resolveDisplayMetaBase(
  preparedBase: DisplayMetaBase | undefined,
  outcomeMeta: MessageDisplayMeta | undefined,
): DisplayMetaBase | undefined {
  if (preparedBase) return preparedBase;
  if (!outcomeMeta) return undefined;
  return {
    providerId: outcomeMeta.providerId,
    providerDisplayName: outcomeMeta.providerDisplayName,
    offeringId: outcomeMeta.offeringId,
    accountId: outcomeMeta.accountId,
    accountDisplayName: outcomeMeta.accountDisplayName,
    modelId: outcomeMeta.modelId,
    modelDisplayName: outcomeMeta.modelDisplayName,
    protocol: outcomeMeta.protocol,
    endpointLabel: outcomeMeta.endpointLabel,
    thinkingSummary: outcomeMeta.thinkingSummary,
  };
}

export function buildFinalRunAccumulator(params: {
  outcome: StepExecutionOutcome | null;
  latestStored: ReturnType<IConversationStore["getMessage"]>;
  finalStatus: "completed" | "failed" | "cancelled" | "incomplete";
  finalStopReason: NormalizedStopReason;
  endMs: number;
}): SegmentAccumulator {
  const { outcome, latestStored, finalStatus, finalStopReason, endMs } = params;
  const outcomeMeta = outcome?.displayMeta;
  const storedMeta = latestStored?.displayMeta;
  const acc = new SegmentAccumulator({
    initialSegments: outcome?.persistedSegments ?? latestStored?.parts ?? [],
    initialWorkSpanDurationsMs:
      outcomeMeta?.workSpanDurationsMs ?? storedMeta?.workSpanDurationsMs,
    responseStartedAt:
      outcomeMeta?.responseStartedAt ?? storedMeta?.responseStartedAt ?? endMs,
  });
  const stopNotice = buildSingleTurnStopNotice(finalStopReason);
  if (stopNotice) {
    acc.appendNotice(stopNotice.level, stopNotice.code, stopNotice.text);
  }
  acc.finalizeRunTiming(finalStatus, endMs);
  return acc;
}
