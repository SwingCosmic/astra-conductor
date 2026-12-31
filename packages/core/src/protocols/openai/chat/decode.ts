import type { DecoderContext } from "../../translation/translator.js";
import { readToolUsage } from "../../translation/tool-usage.js";
import { resolveReasoningPolicy } from "../../translation/reasoning.js";
import { readUsage } from "./usage.js";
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
import {
  list,
  parseJsonSafe,
  row,
  safeIndex,
  str,
  toVerbatimJsonValue,
  type NativeRow,
} from "../../translation/json.js";
import { ToolActivityTracker } from "../../translation/ToolActivityTracker.js";
import { emptyUsage, mergeNormalizedUsages } from "../../translation/usage.js";
import { OpenAiChatToolCallAccumulator } from "./OpenAiChatToolCallAccumulator.js";

function extractContentText(content: unknown): string {
  if (typeof content === "string") return content;
  return list(content)
    .filter(item => item.type === "text")
    .map(item => str(item.text))
    .join("");
}

function buildAssistantNativeMessage(options: {
  text: string;
  reasoningText: string;
  nativeToolCalls: JsonValue[];
}): JsonValue | null {
  if (
    !options.text.length &&
    !options.reasoningText.length &&
    !options.nativeToolCalls.length
  ) {
    return null;
  }
  const message: Record<string, JsonValue> = {
    role: "assistant",
    content: options.text.length > 0 ? options.text : null,
  };
  if (options.reasoningText.length > 0) {
    message.reasoning_content = options.reasoningText;
  }
  if (options.nativeToolCalls.length > 0) {
    message.tool_calls = options.nativeToolCalls;
  }
  return message;
}

function createOpenAiChatReply(context: DecoderContext, keyPrefix: string) {
  const policy = resolveReasoningPolicy(context.reasoningDisplay);
  const toolCalls = new OpenAiChatToolCallAccumulator();
  const pendingEvents: DecodedNativeEvent[] = [];
  const tools = new ToolActivityTracker(change => {
    closeActivePart();
    pendingEvents.push(tools.toDecodedEvent(change, keyPrefix));
  });

  let activeKind: "text" | "reasoning" | undefined;
  let activeKey = "";
  let partSeq = 0;
  let fullText = "";
  let fullReasoning = "";
  let rawUsage: JsonValue | null = null;
  let finishReason: string | null = null;
  let ended = false;
  let hasError = false;
  let finalized = false;

  function closeActivePart() {
    if (!activeKind || !activeKey) return;
    pendingEvents.push(
      activeKind === "reasoning"
        ? {
            kind: "reasoning",
            key: activeKey,
            mode: policy.publicMode,
            delta: "",
            done: true,
          }
        : { kind: "text", key: activeKey, delta: "", done: true },
    );
    activeKind = undefined;
    activeKey = "";
  }

  function pushPart(kind: "text" | "reasoning", delta: string) {
    if (kind === "reasoning" && !policy.enabled) return;
    if (kind === "text" && !delta) return;
    if (activeKind !== kind) {
      closeActivePart();
      partSeq++;
      activeKind = kind;
      activeKey = `${keyPrefix}choice-${partSeq}`;
    }
    pendingEvents.push(
      kind === "reasoning"
        ? {
            kind: "reasoning",
            key: activeKey,
            mode: policy.publicMode,
            delta: policy.showFullText ? delta : "",
          }
        : { kind: "text", key: activeKey, delta },
    );
  }

  function processChunk(data: NativeRow, snapshot: boolean) {
    if (data.error) {
      hasError = true;
      closeActivePart();
      pendingEvents.push({
        kind: "error",
        code: "upstream-stream-error",
        message: "模型在生成过程中发生错误",
        retryable: false,
      });
      return;
    }

    tools.recordUsage(readToolUsage(data));
    tools.searchResults(row(data.search_info).search_results);

    if (data.usage && typeof data.usage === "object") {
      const captured = toVerbatimJsonValue(data.usage);
      if (captured !== undefined) rawUsage = captured;
    }

    const choice = list(data.choices).find(c => safeIndex(c.index) === 0);
    if (!choice) return;

    const message = row(snapshot ? choice.message : choice.delta);
    tools.searchResults(row(message.search_info).search_results);
    tools.citations(message.annotations);

    if (
      typeof message.reasoning_content === "string" &&
      message.reasoning_content.length > 0
    ) {
      fullReasoning += message.reasoning_content;
      pushPart("reasoning", message.reasoning_content);
    }

    const content = extractContentText(message.content);
    const refusal = str(message.refusal);
    if (content || refusal) {
      const chunkText = content || refusal;
      fullText += chunkText;
      pushPart("text", chunkText);
    }

    if (Array.isArray(message.tool_calls) && message.tool_calls.length > 0) {
      closeActivePart();
      toolCalls.push(message.tool_calls);
    }

    const reason = str(choice.finish_reason);
    if (reason) finishReason = reason;
    if (snapshot) {
      closeActivePart();
      ended = true;
    }
  }

  function drainEvents(): DecodedNativeEvent[] {
    return pendingEvents.splice(0, pendingEvents.length);
  }

  function finalizeReply(interrupted: boolean) {
    if (!finalized) {
      finalized = true;
      closeActivePart();
    }

    const finalizedTools = toolCalls.finalize();
    const events = [...drainEvents(), ...finalizedTools.events];
    const endedCleanly = ended && !interrupted && !hasError;
    const usage =
      rawUsage !== null
        ? readUsage(rawUsage, {
            partial: !endedCleanly,
            toolUsage: tools.usage,
          })
        : emptyUsage(tools.usage);

    let stopReason: NormalizedStopReason;
    if (hasError) stopReason = "error";
    else if (!endedCleanly) stopReason = "interrupted";
    else if (finishReason) stopReason = context.normalizeStopReason(finishReason);
    else if (finalizedTools.pendingCalls.length > 0) stopReason = "tool-calls";
    else stopReason = "stop";

    const nativeItems: JsonValue[] = [];
    const assistantMsg = buildAssistantNativeMessage({
      text: fullText,
      reasoningText: fullReasoning,
      nativeToolCalls: finalizedTools.nativeToolCalls,
    });
    if (assistantMsg) nativeItems.push(assistantMsg);

    const toolDetails = new Map<string, ToolDetailPayload>();
    for (const [k, v] of tools.details) toolDetails.set(k, v);
    for (const [k, v] of finalizedTools.details) toolDetails.set(k, v);

    return {
      events,
      usage,
      rawUsage,
      finishReason,
      stopReason,
      pendingLocalToolCalls: finalizedTools.pendingCalls,
      nativeItems,
      toolDetails,
      endedCleanly,
    };
  }

  return {
    get ended() {
      return ended;
    },
    markDone() {
      closeActivePart();
      ended = true;
    },
    processChunk,
    drainEvents,
    finalizeReply,
  };
}

export function createOpenAiChatDecoder(
  context: DecoderContext,
): ChatProtocolStreamDecoder {
  let replySeq = 0;
  let reply = createOpenAiChatReply(context, `${replySeq++}-`);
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

  function handleData(data: NativeRow, isJson: boolean): DecodedNativeEvent[] {
    const events: DecodedNativeEvent[] = [];
    const id = str(data.id);
    if (id && previousIds.has(id)) return events;

    if (reply.ended && (isJson || (id && id !== currentId))) {
      events.push(...collectCompletedReply());
      if (currentId && id !== currentId) previousIds.add(currentId);
      currentId = "";
      reply = createOpenAiChatReply(context, `${replySeq++}-`);
    }
    currentId ||= id;
    reply.processChunk(data, isJson);
    events.push(...reply.drainEvents());
    return events;
  }

  return {
    pushSseEvent(_eventType: string, data: string): readonly DecodedNativeEvent[] {
      const trimmed = data.trim();
      if (!trimmed) return [];
      if (trimmed === "[DONE]") {
        reply.markDone();
        return reply.drainEvents();
      }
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
      return handleData(row(parsed), false);
    },

    pushJsonResponse(payload: JsonValue): readonly DecodedNativeEvent[] {
      if (Array.isArray(payload)) {
        return payload.flatMap(item => handleData(row(item), true));
      }
      return handleData(row(payload), true);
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
                protocol: "openai-chat",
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
