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
import { createAnthropicReply } from "./decode-reply.js";

export function createAnthropicMessagesDecoder(
  context: DecoderContext,
): ChatProtocolStreamDecoder {
  let replySeq = 0;
  let reply = createAnthropicReply(context, `${replySeq++}-`);
  let currentId = "";
  const previousIds = new Set<string>();

  const collectedUsages: NormalizedUsage[] = [];
  const collectedLocalCalls: PendingLocalToolCall[] = [];
  const collectedNativeItems: JsonValue[] = [];
  const collectedToolDetails = new Map<string, ToolDetailPayload>();
  let lastRawUsage: JsonValue | null = null;
  let lastFinishReason: string | null = null;
  let lastStopReason: NormalizedStopReason = "stop";
  let lastRequiresPauseTurn = false;

  function collectCompletedReply(): DecodedNativeEvent[] {
    const res = reply.finalizeReply(false);
    collectedUsages.push(res.usage);
    collectedLocalCalls.push(...res.pendingLocalToolCalls);
    collectedNativeItems.push(...res.nativeItems);
    for (const [k, v] of res.toolDetails) collectedToolDetails.set(k, v);
    if (res.rawUsage !== null) lastRawUsage = res.rawUsage;
    if (res.finishReason !== null) lastFinishReason = res.finishReason;
    lastStopReason = res.stopReason;
    lastRequiresPauseTurn = res.requiresPauseTurnContinuation;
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

  function handleMessage(data: NativeRow, type?: string): DecodedNativeEvent[] {
    const events: DecodedNativeEvent[] = [];
    const id = str(row(data.message).id ?? data.id);
    if (id && previousIds.has(id)) return events;

    const newStart =
      type === "message_start" || type === "content_block_start" || type === undefined;
    if (reply.ended && (newStart || (id && id !== currentId))) {
      events.push(...collectCompletedReply());
      if (currentId && id !== currentId) previousIds.add(currentId);
      currentId = "";
      reply = createAnthropicReply(context, `${replySeq++}-`);
    }
    currentId ||= id;

    if (type === undefined) reply.processJsonMessage(data);
    else reply.processEvent(type, data);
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
      if (type === "ping") return [];
      return handleMessage(obj, type);
    },

    pushJsonResponse(payload: JsonValue): readonly DecodedNativeEvent[] {
      if (Array.isArray(payload)) {
        return payload.flatMap(item => handleMessage(row(item), undefined));
      }
      return handleMessage(row(payload), undefined);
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
      lastRequiresPauseTurn = finalRes.requiresPauseTurnContinuation;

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
          requiresPauseTurnContinuation: lastRequiresPauseTurn,
        },
      ];

      const summary: ChatDecodeSummary = {
        usage: mergedUsage,
        rawUsage: lastRawUsage,
        finishReason: lastFinishReason,
        stopReason: lastStopReason,
        pendingLocalToolCalls: collectedLocalCalls,
        requiresPauseTurnContinuation: lastRequiresPauseTurn,
        continuationState:
          collectedNativeItems.length > 0
            ? {
                protocol: "anthropic-messages",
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
