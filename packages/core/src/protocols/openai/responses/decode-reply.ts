import type { DecoderContext } from "../../translation/translator.js";
import { readToolUsage } from "../../translation/tool-usage.js";
import { resolveReasoningPolicy } from "../../translation/reasoning.js";
import { readUsage } from "./usage.js";
import type { JsonValue } from "@astra-conductor/contract/common";
import type {
  DecodedNativeEvent,
  NormalizedStopReason,
  PendingLocalToolCall,
  ToolDetailPayload,
} from "../../translation/types.js";
import {
  createItemIndex,
  list,
  parseJsonSafe,
  row,
  safeIndex,
  str,
  toVerbatimJsonValue,
  type NativeRow,
} from "../../translation/json.js";
import { ToolActivityTracker } from "../../translation/ToolActivityTracker.js";
import { emptyUsage } from "../../translation/usage.js";
import { applyResponsesToolEvent, applyResponsesToolItem } from "./server-tools.js";

interface FunctionCallBuffer {
  key: number;
  callId: string;
  itemId: string;
  name: string;
  arguments: string;
  emitted: boolean;
}

const TEXT_EVENT_RE =
  /^response\.(output_text|refusal|reasoning_summary_text|reasoning_text|content_part)\.(added|delta|done)$/;

export function createResponsesReply(context: DecoderContext, keyPrefix: string) {
  const policy = resolveReasoningPolicy(context.reasoningDisplay);
  const itemIndices = createItemIndex();
  const parts = new Map<string, string>();
  const doneKeys = new Set<string>();
  const firstReasoningPart = new Map<number, string>();
  const functionCalls = new Map<number, FunctionCallBuffer>();
  const nativeOutputItems = new Map<number, JsonValue>();
  const pendingEvents: DecodedNativeEvent[] = [];

  const tools = new ToolActivityTracker(change => {
    pendingEvents.push(tools.toDecodedEvent(change, keyPrefix));
  });

  let rawUsage: JsonValue | null = null;
  let finishReason: string | null = null;
  let ended = false;
  let hasError = false;
  let terminalOutput: JsonValue[] | null = null;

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

  function emitThought(
    itemKey: number,
    field: string,
    text: unknown,
    snapshot: boolean,
    done: boolean,
  ) {
    if (field && text && !firstReasoningPart.has(itemKey)) {
      firstReasoningPart.set(itemKey, field);
    }
    const first = `${itemKey}-reasoning`;
    const primary = firstReasoningPart.get(itemKey);
    const key =
      !field || !primary || primary === field || (snapshot && parts.get(first) === text)
        ? first
        : `${itemKey}-${field}`;
    emitPart(key, "reasoning", text, snapshot, done);
  }

  function emitLocalCallIfNeeded(fc: FunctionCallBuffer) {
    if (fc.emitted) return;
    fc.emitted = true;
    const parsedArguments = parseJsonSafe(fc.arguments);
    pendingEvents.push({
      kind: "local-tool-call",
      callId: fc.callId,
      name: fc.name || "unknown_tool",
      rawArguments: fc.arguments,
      ...(parsedArguments !== undefined ? { parsedArguments } : {}),
    });
  }

  function upsertFunctionCall(itemKey: number, item: NativeRow, done: boolean) {
    const existing = functionCalls.get(itemKey) ?? {
      key: itemKey,
      callId: str(item.call_id) || str(item.id) || `fc_${itemKey}`,
      itemId: str(item.id),
      name: str(item.name),
      arguments: "",
      emitted: false,
    };
    if (str(item.call_id)) existing.callId = str(item.call_id);
    if (str(item.id)) existing.itemId = str(item.id);
    if (str(item.name)) existing.name = str(item.name);
    if (typeof item.arguments === "string") {
      if (item.arguments.startsWith(existing.arguments) || !existing.arguments) {
        existing.arguments = item.arguments;
      }
    }
    functionCalls.set(itemKey, existing);
    if (done) emitLocalCallIfNeeded(existing);
  }

  function processOutputItem(item: NativeRow, slot: number, done: boolean) {
    const itemKey = itemIndices(item.id, slot);
    const verbatim = toVerbatimJsonValue(item);
    if (verbatim !== undefined) nativeOutputItems.set(itemKey, verbatim);

    applyResponsesToolItem(tools, item, slot, done);

    if (item.type === "function_call" || item.type === "custom_tool_call") {
      upsertFunctionCall(itemKey, item, done);
      if (!finishReason) finishReason = "function_call";
    }

    if (item.type === "reasoning") {
      const summary = list(item.summary);
      const content = list(item.content);
      if (!summary.length && !content.length) emitThought(itemKey, "", "", true, done);
      summary.forEach((block, j) => {
        if (block.type === "summary_text") {
          emitThought(
            itemKey,
            `summary-${j}`,
            policy.publicMode === "activity-only" ? "" : block.text,
            true,
            done,
          );
        }
      });
      content.forEach((block, j) => {
        if (block.type === "reasoning_text") {
          emitThought(
            itemKey,
            `thought-${j}`,
            policy.showFullText ? block.text : "",
            true,
            done,
          );
        }
      });
    }

    if (item.type === "message" && (!item.role || item.role === "assistant")) {
      list(item.content).forEach((block, j) => {
        tools.citations(block.annotations);
        if (block.type === "output_text" || block.type === "refusal") {
          emitPart(
            `${itemKey}-text-${j}`,
            "text",
            block.text ?? block.refusal,
            true,
            done,
          );
        }
      });
    }
  }

  function processFunctionArgsEvent(
    type: string,
    data: NativeRow,
    slot: number | undefined,
  ) {
    const itemKey = itemIndices(data.item_id, slot ?? (data.item_id ? undefined : 0));
    const existing = functionCalls.get(itemKey) ?? {
      key: itemKey,
      callId: str(data.call_id) || str(data.item_id) || `fc_${itemKey}`,
      itemId: str(data.item_id),
      name: str(data.name),
      arguments: "",
      emitted: false,
    };
    if (str(data.name)) existing.name = str(data.name);
    if (type.endsWith(".delta")) existing.arguments += str(data.delta);
    else if (typeof data.arguments === "string") existing.arguments = data.arguments;
    functionCalls.set(itemKey, existing);
    if (type.endsWith(".done")) emitLocalCallIfNeeded(existing);
  }

  function processTextEvent(
    kind: string,
    type: string,
    data: NativeRow,
    slot: number | undefined,
  ) {
    const itemKey = itemIndices(data.item_id, slot ?? (data.item_id ? undefined : 0));
    const contentIdx = safeIndex(data.content_index);
    const done = type.endsWith(".done");
    const value = done ? (data.text ?? data.refusal) : data.delta;
    if (kind === "reasoning_summary_text") {
      emitThought(
        itemKey,
        `summary-${safeIndex(data.summary_index)}`,
        policy.publicMode === "activity-only" ? "" : value,
        done,
        done,
      );
    } else if (kind === "reasoning_text") {
      emitThought(
        itemKey,
        `thought-${contentIdx}`,
        policy.showFullText ? value : "",
        done,
        done,
      );
    } else if (kind === "content_part") {
      const block = row(data.part);
      if (block.type === "output_text" || block.type === "refusal") {
        emitPart(
          `${itemKey}-text-${contentIdx}`,
          "text",
          block.text ?? block.refusal,
          true,
          done,
        );
      }
    } else {
      emitPart(`${itemKey}-text-${contentIdx}`, "text", value, done, done);
    }
  }

  function processTerminalEvent(type: string, data: NativeRow) {
    const terminal = row(data.response);
    tools.recordUsage(readToolUsage(terminal));
    if (terminal.usage && typeof terminal.usage === "object") {
      const captured = toVerbatimJsonValue(terminal.usage);
      if (captured !== undefined) rawUsage = captured;
    }

    list(terminal.output).forEach((item, idx) => processOutputItem(item, idx, true));
    if (Array.isArray(terminal.output)) {
      const verbatimOutput = toVerbatimJsonValue(terminal.output);
      if (Array.isArray(verbatimOutput)) terminalOutput = verbatimOutput;
    }

    if (type === "response.failed") {
      hasError = true;
      finishReason = "failed";
      pendingEvents.push({
        kind: "error",
        code: "upstream-stream-error",
        message: "模型生成失败",
        retryable: false,
      });
    } else if (type === "response.incomplete") {
      finishReason = str(row(terminal.incomplete_details).reason) || "incomplete";
    } else if (!finishReason) {
      finishReason = functionCalls.size > 0 ? "function_call" : "completed";
    }
    ended = true;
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

    applyResponsesToolEvent(tools, type, data);
    const slot =
      typeof data.output_index === "number" ? safeIndex(data.output_index) : undefined;

    if (type === "response.output_item.added" || type === "response.output_item.done") {
      processOutputItem(row(data.item), slot ?? 0, type.endsWith(".done"));
      return;
    }
    if (
      type === "response.function_call_arguments.delta" ||
      type === "response.function_call_arguments.done"
    ) {
      processFunctionArgsEvent(type, data, slot);
      return;
    }
    const textMatch = TEXT_EVENT_RE.exec(type);
    if (textMatch) {
      processTextEvent(textMatch[1]!, type, data, slot);
      return;
    }
    if (
      type === "response.completed" ||
      type === "response.incomplete" ||
      type === "response.failed"
    ) {
      processTerminalEvent(type, data);
    }
  }

  function drainEvents(): DecodedNativeEvent[] {
    return pendingEvents.splice(0, pendingEvents.length);
  }

  function finalizeReply(interrupted: boolean) {
    const pendingLocalToolCalls: PendingLocalToolCall[] = [];
    const localDetails = new Map<string, ToolDetailPayload>();

    for (const fc of [...functionCalls.values()].sort((a, b) => a.key - b.key)) {
      emitLocalCallIfNeeded(fc);
      const parsedArguments = parseJsonSafe(fc.arguments);
      pendingLocalToolCalls.push({
        callId: fc.callId,
        name: fc.name || "unknown_tool",
        rawArguments: fc.arguments,
        ...(parsedArguments !== undefined ? { parsedArguments } : {}),
      });
      localDetails.set(fc.callId, {
        callId: fc.callId,
        name: fc.name || "unknown_tool",
        origin: "local",
        input: parsedArguments ?? fc.arguments,
      });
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
    else if (finishReason) {
      stopReason =
        finishReason === "incomplete"
          ? "interrupted"
          : context.normalizeStopReason(finishReason);
    } else if (pendingLocalToolCalls.length > 0) stopReason = "tool-calls";
    else stopReason = "stop";

    const nativeItems: JsonValue[] =
      terminalOutput ??
      [...nativeOutputItems.entries()].sort(([a], [b]) => a - b).map(([, v]) => v);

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
    drainEvents,
    finalizeReply,
  };
}
