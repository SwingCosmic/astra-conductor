import type { DecoderContext } from "../../translation/translator.js";
import type { JsonValue } from "@astra-conductor/contract/common";
import type {
  ChatDecodeSummary,
  ChatProtocolStreamDecoder,
  DecodedNativeEvent,
  NormalizedStopReason,
  NormalizedUsage,
  PendingLocalToolCall,
  ToolDetailPayload,
} from "../../translation/types.js";
import { parseJsonSafe, row, str, type NativeRow } from "../../translation/json.js";
import { mergeNormalizedUsages } from "../../translation/usage.js";
import { createResponsesReply } from "./decode-reply.js";

const TERMINAL_TYPES = new Set([
  "response.completed",
  "response.incomplete",
  "response.failed",
]);

export function createOpenAiResponsesDecoder(
  context: DecoderContext,
): ChatProtocolStreamDecoder {
  let replySeq = 0;
  let reply = createResponsesReply(context, `${replySeq++}-`);
  let currentId = "";
  const previousIds = new Set<string>();

  const collectedUsages: NormalizedUsage[] = [];
  const collectedLocalCalls: PendingLocalToolCall[] = [];
  const collectedNativeItems: JsonValue[] = [];
  const collectedToolDetails = new Map<string, ToolDetailPayload>();
  let lastRawUsage: JsonValue | null = null;
  let lastFinishReason: string | null = null;
  let lastStopReason: NormalizedStopReason = "stop";

  function collectCompletedReply(): DecodedNativeEvent[] {
    const res = reply.finalizeReply(false);
    collectedUsages.push(res.usage);
    collectedLocalCalls.push(...res.pendingLocalToolCalls);
    collectedNativeItems.push(...res.nativeItems);
    for (const [k, v] of res.toolDetails) collectedToolDetails.set(k, v);
    if (res.rawUsage !== null) lastRawUsage = res.rawUsage;
    if (res.finishReason !== null) lastFinishReason = res.finishReason;
    lastStopReason = res.stopReason;
    return [
      ...res.events,
      {
        kind: "step-finish",
        ...(res.finishReason ? { finishReason: res.finishReason } : {}),
        stopReason: res.stopReason,
        usage: res.usage,
      },
    ];
  }

  function handleEvent(data: NativeRow, type?: string): DecodedNativeEvent[] {
    const events: DecodedNativeEvent[] = [];
    const id = str(row(data.response).id ?? data.response_id ?? data.id);
    if (id && previousIds.has(id)) return events;
    if (reply.ended && id && id === currentId && type && TERMINAL_TYPES.has(type)) {
      return events;
    }

    const newStart =
      type === "response.created" ||
      type === "response.output_item.added" ||
      type === undefined;
    if (reply.ended && (newStart || (id && id !== currentId))) {
      events.push(...collectCompletedReply());
      if (currentId && id !== currentId) previousIds.add(currentId);
      currentId = "";
      reply = createResponsesReply(context, `${replySeq++}-`);
    }
    currentId ||= id;

    if (type === undefined) {
      const status = str(data.status || "completed");
      reply.processEvent(`response.${status}`, { response: data });
    } else {
      reply.processEvent(type, data);
    }
    events.push(...reply.drainEvents());
    return events;
  }

  return {
    pushSseEvent(eventType: string, data: string): readonly DecodedNativeEvent[] {
      const trimmed = data.trim();
      if (!trimmed || trimmed === "[DONE]") return [];
      const parsed = parseJsonSafe(trimmed);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return [
          {
            kind: "error",
            code: "malformed-sse",
            message: "模型返回了无效的事件数据",
            retryable: false,
          },
        ];
      }
      const obj = row(parsed);
      const type = str(obj.type) || eventType || "";
      return handleEvent(obj, type);
    },

    pushJsonResponse(payload: JsonValue): readonly DecodedNativeEvent[] {
      if (Array.isArray(payload)) {
        return payload.flatMap(item => handleEvent(row(item), undefined));
      }
      return handleEvent(row(payload), undefined);
    },

    finish(interrupted: boolean) {
      const finalRes = reply.finalizeReply(interrupted);
      collectedUsages.push(finalRes.usage);
      collectedLocalCalls.push(...finalRes.pendingLocalToolCalls);
      collectedNativeItems.push(...finalRes.nativeItems);
      for (const [k, v] of finalRes.toolDetails) collectedToolDetails.set(k, v);
      if (finalRes.rawUsage !== null) lastRawUsage = finalRes.rawUsage;
      if (finalRes.finishReason !== null) lastFinishReason = finalRes.finishReason;
      lastStopReason = finalRes.stopReason;

      const mergedUsage = mergeNormalizedUsages(collectedUsages);
      const events: DecodedNativeEvent[] = [
        ...finalRes.events,
        {
          kind: "usage",
          usage: mergedUsage,
          ...(lastRawUsage !== null ? { rawUsage: lastRawUsage } : {}),
        },
        {
          kind: "finish",
          ...(lastFinishReason ? { finishReason: lastFinishReason } : {}),
          stopReason: lastStopReason,
          requiresPauseTurnContinuation: false,
        },
      ];

      const summary: ChatDecodeSummary = {
        usage: mergedUsage,
        rawUsage: lastRawUsage,
        finishReason: lastFinishReason,
        stopReason: lastStopReason,
        pendingLocalToolCalls: collectedLocalCalls,
        requiresPauseTurnContinuation: false,
        continuationState:
          collectedNativeItems.length > 0
            ? {
                protocol: "openai-responses",
                bindingFingerprint: context.bindingFingerprint,
                nativeItems: collectedNativeItems,
              }
            : null,
        toolDetails: collectedToolDetails,
        endedCleanly: finalRes.endedCleanly,
      };

      return { events, summary };
    },
  };
}
