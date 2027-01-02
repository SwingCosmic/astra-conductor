import type { DecoderContext } from "../../translation/translator.js";
import { readToolUsage } from "../../translation/tool-usage.js";
import { resolveReasoningPolicy } from "../../translation/reasoning.js";
import type { JsonValue } from "@astra-conductor/contract/common";
import type {
  DecodedNativeEvent,
  NormalizedStopReason,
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
import { AnthropicUsageAccumulator } from "./AnthropicUsageAccumulator.js";
import { applyAnthropicToolBlock } from "./server-tools.js";

interface AnthropicBlockState {
  index: number;
  type: string;
  rawBlock: Record<string, JsonValue>;
  text: string;
  thinking: string;
  signature: string;
  toolId: string;
  toolName: string;
  partialJson: string;
  toolEmitted: boolean;
}

export function createAnthropicReply(context: DecoderContext, keyPrefix: string) {
  const policy = resolveReasoningPolicy(context.reasoningDisplay);
  const blocks = new Map<number, AnthropicBlockState>();
  const parts = new Map<string, string>();
  const doneKeys = new Set<string>();
  const usageAcc = new AnthropicUsageAccumulator();
  const pendingEvents: DecodedNativeEvent[] = [];

  const tools = new ToolActivityTracker(change => {
    pendingEvents.push(tools.toDecodedEvent(change, keyPrefix));
  });

  let finishReason: string | null = null;
  let ended = false;
  let hasError = false;

  function emitPart(
    localKey: string,
    kind: "text" | "reasoning",
    value: unknown,
    snapshot: boolean,
    done: boolean,
  ) {
    if (kind === "reasoning" && !policy.enabled) return;
    const text = str(value);
    const old = parts.get(localKey);
    let delta = text;
    if (snapshot) {
      delta = text.startsWith(old ?? "") ? text.slice(old?.length ?? 0) : "";
    }
    if (!old && !delta && kind === "text") return;
    const emitDone = done && !doneKeys.has(localKey);
    if (!delta && old !== undefined && !emitDone) return;

    parts.set(localKey, (old ?? "") + delta);
    if (done) doneKeys.add(localKey);
    pendingEvents.push(
      kind === "reasoning"
        ? {
            kind: "reasoning",
            key: keyPrefix + localKey,
            mode: policy.publicMode,
            delta,
            ...(emitDone ? { done: true } : {}),
          }
        : {
            kind: "text",
            key: keyPrefix + localKey,
            delta,
            ...(emitDone ? { done: true } : {}),
          },
    );
  }

  function emitLocalToolCall(state: AnthropicBlockState) {
    if (state.type !== "tool_use" || state.toolEmitted) return;
    state.toolEmitted = true;
    const rawArguments = state.partialJson || "{}";
    const parsedArguments = parseJsonSafe(rawArguments);
    pendingEvents.push({
      kind: "local-tool-call",
      callId: state.toolId || `tool_${state.index}`,
      name: state.toolName || "unknown_tool",
      rawArguments,
      ...(parsedArguments !== undefined ? { parsedArguments } : {}),
    });
  }

  function finalizeServerToolUse(state: AnthropicBlockState) {
    if (state.type !== "server_tool_use" || state.toolEmitted) return;
    state.toolEmitted = true;
    const rawArguments = state.partialJson.trim();
    if (!rawArguments) return;
    const parsed = parseJsonSafe(rawArguments);
    const isPlainObject =
      parsed !== undefined &&
      typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed);
    if (!isPlainObject) return;
    state.rawBlock = { ...state.rawBlock, input: parsed };
    applyAnthropicToolBlock(tools, state.rawBlock, state.index);
  }

  function startBlock(blockIndex: number, raw: NativeRow, done = false) {
    const type = str(raw.type);
    const verbatim = toVerbatimJsonValue(raw);
    const rawBlock =
      verbatim && typeof verbatim === "object" && !Array.isArray(verbatim)
        ? { ...verbatim }
        : { type };

    const state: AnthropicBlockState = {
      index: blockIndex,
      type,
      rawBlock,
      text: str(raw.text),
      thinking: str(raw.thinking),
      signature: str(raw.signature),
      toolId: str(raw.id),
      toolName: str(raw.name),
      partialJson:
        (type === "tool_use" || type === "server_tool_use") &&
        raw.input !== undefined &&
        Object.keys(row(raw.input)).length > 0
          ? JSON.stringify(raw.input)
          : "",
      toolEmitted: false,
    };
    blocks.set(blockIndex, state);
    applyAnthropicToolBlock(tools, raw, blockIndex);

    if (type === "thinking") {
      emitPart(
        `block-${blockIndex}`,
        "reasoning",
        policy.showSummaryText ? state.thinking : "",
        true,
        done,
      );
    } else if (type === "text") {
      emitPart(`block-${blockIndex}`, "text", state.text, true, done);
    } else if (type === "tool_use" && done) {
      emitLocalToolCall(state);
    }
  }

  function processBlockDelta(blockIndex: number, delta: NativeRow) {
    const state = blocks.get(blockIndex);
    if (delta.type === "citations_delta") {
      tools.citations([delta.citation]);
    } else if (delta.type === "thinking_delta") {
      const chunk = str(delta.thinking);
      if (state) state.thinking += chunk;
      emitPart(
        `block-${blockIndex}`,
        "reasoning",
        policy.showSummaryText ? chunk : "",
        false,
        false,
      );
    } else if (delta.type === "signature_delta") {
      // Preserved ONLY in continuation-state / raw archive, NEVER public output.
      if (state) state.signature += str(delta.signature);
    } else if (delta.type === "text_delta") {
      const chunk = str(delta.text);
      if (state) state.text += chunk;
      emitPart(`block-${blockIndex}`, "text", chunk, false, false);
    } else if (delta.type === "input_json_delta") {
      if (state) state.partialJson += str(delta.partial_json);
    }
  }

  function processEvent(type: string, data: NativeRow) {
    if (data.error || type === "error") {
      hasError = true;
      pendingEvents.push({
        kind: "error",
        code: "upstream-stream-error",
        message: "模型在生成过程中发生错误",
        retryable: false,
      });
      return;
    }

    if (type === "message_start") {
      const msg = row(data.message);
      usageAcc.recordMessageStart(msg.usage);
      tools.recordUsage(readToolUsage(msg));
      return;
    }

    const blockIndex = safeIndex(data.index);
    if (type === "content_block_start") {
      startBlock(blockIndex, row(data.content_block), false);
    } else if (type === "content_block_delta") {
      processBlockDelta(blockIndex, row(data.delta));
    } else if (type === "content_block_stop") {
      const state = blocks.get(blockIndex);
      if (!state) return;
      if (state.type === "thinking")
        emitPart(`block-${blockIndex}`, "reasoning", "", false, true);
      else if (state.type === "text")
        emitPart(`block-${blockIndex}`, "text", "", false, true);
      else if (state.type === "tool_use") emitLocalToolCall(state);
      else if (state.type === "server_tool_use") finalizeServerToolUse(state);
    } else if (type === "message_delta") {
      tools.recordUsage(readToolUsage(data));
      usageAcc.recordMessageDelta(data.usage);
      const reason = str(row(data.delta).stop_reason);
      if (reason) finishReason = reason;
    } else if (type === "message_stop") {
      ended = true;
    }
  }

  function processJsonMessage(data: NativeRow) {
    if (data.error) {
      hasError = true;
      pendingEvents.push({
        kind: "error",
        code: "upstream-stream-error",
        message: "模型在生成过程中发生错误",
        retryable: false,
      });
      return;
    }
    tools.recordUsage(readToolUsage(data));
    usageAcc.recordComplete(data.usage);
    list(data.content).forEach((block, i) => startBlock(i, block, true));
    const reason = str(data.stop_reason);
    if (reason) finishReason = reason;
    ended = true;
  }

  function drainEvents(): DecodedNativeEvent[] {
    return pendingEvents.splice(0, pendingEvents.length);
  }

  function finalizeReply(interrupted: boolean) {
    const pendingLocalToolCalls: PendingLocalToolCall[] = [];
    const localDetails = new Map<string, ToolDetailPayload>();
    const nativeItems: JsonValue[] = [];

    for (const state of [...blocks.values()].sort((a, b) => a.index - b.index)) {
      if (state.type === "thinking") {
        nativeItems.push({
          ...state.rawBlock,
          type: "thinking",
          thinking: state.thinking,
          ...(state.signature ? { signature: state.signature } : {}),
        });
      } else if (state.type === "text") {
        nativeItems.push({ ...state.rawBlock, type: "text", text: state.text });
      } else if (state.type === "tool_use") {
        emitLocalToolCall(state);
        const rawArguments = state.partialJson || "{}";
        const parsedArguments = parseJsonSafe(rawArguments);
        const callId = state.toolId || `tool_${state.index}`;
        const name = state.toolName || "unknown_tool";
        pendingLocalToolCalls.push({
          callId,
          name,
          rawArguments,
          ...(parsedArguments !== undefined ? { parsedArguments } : {}),
        });
        localDetails.set(callId, {
          callId,
          name,
          origin: "local",
          input: parsedArguments ?? rawArguments,
        });
        const isObj =
          parsedArguments !== undefined &&
          typeof parsedArguments === "object" &&
          parsedArguments !== null &&
          !Array.isArray(parsedArguments);
        nativeItems.push({
          ...state.rawBlock,
          type: "tool_use",
          id: callId,
          name,
          input: isObj ? parsedArguments : {},
        });
      } else {
        if (state.type === "server_tool_use") finalizeServerToolUse(state);
        nativeItems.push(state.rawBlock);
      }
    }

    const endedCleanly = ended && !interrupted && !hasError;
    const usage = usageAcc.finalize(!endedCleanly, tools.usage);
    const rawUsage = usageAcc.rawUsage
      ? (toVerbatimJsonValue(usageAcc.rawUsage) ?? null)
      : null;

    let stopReason: NormalizedStopReason;
    if (hasError) stopReason = "error";
    else if (!endedCleanly) stopReason = "interrupted";
    else if (finishReason) stopReason = context.normalizeStopReason(finishReason);
    else if (pendingLocalToolCalls.length > 0) stopReason = "tool-calls";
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
      requiresPauseTurnContinuation: stopReason === "pause-turn",
      nativeItems,
      toolDetails,
      endedCleanly,
    };
  }

  return {
    get ended() {
      return ended;
    },
    processEvent,
    processJsonMessage,
    drainEvents,
    finalizeReply,
  };
}
