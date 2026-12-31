import type { DecoderContext } from "../../translation/translator.js";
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

function createGeminiReply(context: DecoderContext, keyPrefix: string) {
  const policy = resolveReasoningPolicy(context.reasoningDisplay);
  const pendingEvents: DecodedNativeEvent[] = [];
  const tools = new ToolActivityTracker(change => {
    closeActivePart();
    pendingEvents.push(tools.toDecodedEvent(change, keyPrefix));
  });

  const nativeParts: JsonValue[] = [];
  const pendingLocalToolCalls: PendingLocalToolCall[] = [];
  const localDetails = new Map<string, ToolDetailPayload>();

  let activeKind: "text" | "reasoning" | undefined;
  let activeKey = "";
  let partSeq = 0;
  let functionCallSeq = 0;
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
            delta: policy.showSummaryText ? delta : "",
          }
        : { kind: "text", key: activeKey, delta },
    );
  }

  function processFunctionCallPart(fcRaw: NativeRow) {
    closeActivePart();
    const name = str(fcRaw.name) || "unknown_tool";
    const callId = str(fcRaw.id) || `gemini-fc-${++functionCallSeq}`;
    const args = toVerbatimJsonValue(fcRaw.args) ?? {};
    const rawArguments = JSON.stringify(args);
    pendingLocalToolCalls.push({ callId, name, rawArguments, parsedArguments: args });
    localDetails.set(callId, { callId, name, origin: "local", input: args });
    pendingEvents.push({
      kind: "local-tool-call",
      callId,
      name,
      rawArguments,
      parsedArguments: args,
    });
  }

  function processChunk(data: NativeRow, isJson: boolean) {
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

    if (data.usageMetadata && typeof data.usageMetadata === "object") {
      const captured = toVerbatimJsonValue(data.usageMetadata);
      if (captured !== undefined) rawUsage = captured;
    }

    const candidate = list(data.candidates).find(c => safeIndex(c.index) === 0);
    tools.searchResults(
      list(row(candidate?.groundingMetadata).groundingChunks).map(chunk => chunk.web),
    );

    const reasons = [candidate?.finishReason, row(data.promptFeedback).blockReason]
      .map(str)
      .filter(Boolean);
    if (reasons.length > 0) {
      finishReason = reasons.at(-1)!;
      ended = true;
    }

    for (const part of list(row(candidate?.content).parts)) {
      const verbatim = toVerbatimJsonValue(part);
      if (verbatim !== undefined) nativeParts.push(verbatim);

      if (part.functionCall && typeof part.functionCall === "object") {
        processFunctionCallPart(row(part.functionCall));
        continue;
      }

      const text = str(part.text);
      if (!text) continue;
      pushPart(part.thought === true ? "reasoning" : "text", text);
    }

    if (isJson || ended) {
      closeActivePart();
      if (isJson) ended = true;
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
    else if (
      pendingLocalToolCalls.length > 0 &&
      (!finishReason || finishReason.toUpperCase() === "STOP")
    ) {
      stopReason = "tool-calls";
    } else if (finishReason) stopReason = context.normalizeStopReason(finishReason);
    else stopReason = "stop";

    const toolDetails = new Map<string, ToolDetailPayload>();
    for (const [k, v] of tools.details) toolDetails.set(k, v);
    for (const [k, v] of localDetails) toolDetails.set(k, v);

    return {
      events: drainEvents(),
      usage,
      rawUsage,
      finishReason,
      stopReason,
      pendingLocalToolCalls,
      nativeItems: nativeParts,
      toolDetails,
      endedCleanly,
    };
  }

  return {
    get ended() {
      return ended;
    },
    processChunk,
    drainEvents,
    finalizeReply,
  };
}

export function createGeminiGenerateContentDecoder(
  context: DecoderContext,
): ChatProtocolStreamDecoder {
  let replySeq = 0;
  let reply = createGeminiReply(context, `${replySeq++}-`);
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
    const id = str(data.responseId ?? data.id);
    if (id && previousIds.has(id)) return events;

    if (reply.ended && (isJson || (id && id !== currentId))) {
      events.push(...collectCompletedReply());
      if (currentId && id !== currentId) previousIds.add(currentId);
      currentId = "";
      reply = createGeminiReply(context, `${replySeq++}-`);
    }
    currentId ||= id;
    reply.processChunk(data, isJson);
    events.push(...reply.drainEvents());
    return events;
  }

  return {
    pushSseEvent(_eventType: string, data: string): readonly DecodedNativeEvent[] {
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
                protocol: "gemini-generate-content",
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
