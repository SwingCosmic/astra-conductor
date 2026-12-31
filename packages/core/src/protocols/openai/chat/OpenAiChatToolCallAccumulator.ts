import type { JsonValue } from "@astra-conductor/contract/common";
import type {
  DecodedNativeEvent,
  PendingLocalToolCall,
  ToolDetailPayload,
} from "../../translation/types.js";
import { list, nonNegativeInt, parseJsonSafe, row, str } from "../../translation/json.js";

interface ToolCallEntry {
  slot: number;
  callId: string;
  name: string;
  rawArguments: string;
  type: string;
}

/**
 * Splits concatenated JSON objects such as `{"a":1}{"b":2}` produced when a buggy relay
 * reuses the same `tool_calls[].index`/`id`. Returns null unless 2+ complete objects exist.
 */
function splitConcatenatedJsonObjects(raw: string): string[] | null {
  const segments: string[] = [];
  let inString = false;
  let escaped = false;
  let depth = 0;
  let start = -1;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      if (depth === 0) return null;
      inString = true;
      continue;
    }
    if (ch === "{") {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === "}") {
      if (depth === 0) return null;
      depth--;
      if (depth === 0 && start >= 0) {
        const candidate = raw.slice(start, i + 1);
        if (parseJsonSafe(candidate) === undefined) return null;
        segments.push(candidate);
        start = -1;
      }
    } else if (depth === 0 && !/\s/.test(ch)) {
      return null;
    }
  }

  return depth === 0 && !inString && segments.length >= 2 ? segments : null;
}

/**
 * Malformed-stream resilient accumulator for OpenAI Chat `tool_calls` (§4.3):
 * - Maintains bidirectional `id <-> slot` and `wireIndex <-> slot` alias maps.
 * - Splits concatenated `{...}{...}` JSON argument payloads at valid object boundaries.
 */
export class OpenAiChatToolCallAccumulator {
  private readonly entries = new Map<number, ToolCallEntry>();
  private readonly idToSlot = new Map<string, number>();
  private readonly wireIndexToSlot = new Map<number, number>();
  private nextSlot = 0;
  private lastSlot: number | undefined;

  private allocateSlot(callId: string, wireIndex?: number): ToolCallEntry {
    const slot = this.nextSlot++;
    const resolvedId = callId || `call_${slot}`;
    const entry: ToolCallEntry = {
      slot,
      callId: resolvedId,
      name: "",
      rawArguments: "",
      type: "function",
    };
    this.entries.set(slot, entry);
    if (callId) this.idToSlot.set(callId, slot);
    if (wireIndex !== undefined) this.wireIndexToSlot.set(wireIndex, slot);
    this.lastSlot = slot;
    return entry;
  }

  private resolveSlot(callId: string, wireIndex: number | undefined): ToolCallEntry {
    if (callId) {
      const existingSlot = this.idToSlot.get(callId);
      if (existingSlot !== undefined) {
        if (wireIndex !== undefined) this.wireIndexToSlot.set(wireIndex, existingSlot);
        this.lastSlot = existingSlot;
        return this.entries.get(existingSlot)!;
      }
    }
    if (wireIndex !== undefined) {
      const mappedSlot = this.wireIndexToSlot.get(wireIndex);
      if (mappedSlot !== undefined) {
        const existing = this.entries.get(mappedSlot)!;
        const existingHasRealId = this.idToSlot.get(existing.callId) === mappedSlot;
        if (!callId || !existingHasRealId) {
          if (callId) {
            existing.callId = callId;
            this.idToSlot.set(callId, mappedSlot);
          }
          this.lastSlot = mappedSlot;
          return existing;
        }
        return this.allocateSlot(callId, wireIndex);
      }
      return this.allocateSlot(callId, wireIndex);
    }
    if (!callId && this.lastSlot !== undefined) {
      return this.entries.get(this.lastSlot)!;
    }
    return this.allocateSlot(callId);
  }

  push(toolCallsValue: unknown): void {
    for (const item of list(toolCallsValue)) {
      const wireIndex = nonNegativeInt(item.index);
      const callId = str(item.id);
      const fn = row(item.function);
      const fnName = str(fn.name);
      const fnArgs = typeof fn.arguments === "string" ? fn.arguments : "";
      const type = str(item.type);

      let entry = this.resolveSlot(callId, wireIndex);
      if (
        fnArgs &&
        entry.rawArguments.trim().startsWith("{") &&
        fnArgs.trimStart().startsWith("{") &&
        parseJsonSafe(entry.rawArguments) !== undefined &&
        (fnName || parseJsonSafe(entry.rawArguments + fnArgs) === undefined)
      ) {
        const siblingId = callId
          ? `${callId}__${this.nextSlot}`
          : `${entry.callId}__${this.nextSlot}`;
        const prevName = entry.name;
        entry = this.allocateSlot(siblingId, wireIndex);
        entry.name = fnName || prevName;
      }

      if (type) entry.type = type;
      if (fnName) {
        if (!entry.name) entry.name = fnName;
        else if (entry.name !== fnName && !entry.rawArguments) entry.name += fnName;
      }
      if (fnArgs) entry.rawArguments += fnArgs;
    }
  }

  get hasCalls(): boolean {
    return this.entries.size > 0;
  }

  finalize(): {
    pendingCalls: PendingLocalToolCall[];
    events: DecodedNativeEvent[];
    nativeToolCalls: JsonValue[];
    details: Map<string, ToolDetailPayload>;
  } {
    const pendingCalls: PendingLocalToolCall[] = [];
    const events: DecodedNativeEvent[] = [];
    const nativeToolCalls: JsonValue[] = [];
    const details = new Map<string, ToolDetailPayload>();

    const ordered = [...this.entries.values()].sort((a, b) => a.slot - b.slot);
    for (const entry of ordered) {
      const argumentChunks = splitConcatenatedJsonObjects(entry.rawArguments) ?? [
        entry.rawArguments,
      ];
      argumentChunks.forEach((rawArgs, partIndex) => {
        const callId = partIndex === 0 ? entry.callId : `${entry.callId}__${partIndex}`;
        const name = entry.name || "unknown_tool";
        const parsedArguments = parseJsonSafe(rawArgs);
        pendingCalls.push({
          callId,
          name,
          rawArguments: rawArgs,
          ...(parsedArguments !== undefined ? { parsedArguments } : {}),
        });
        events.push({
          kind: "local-tool-call",
          callId,
          name,
          rawArguments: rawArgs,
          ...(parsedArguments !== undefined ? { parsedArguments } : {}),
        });
        nativeToolCalls.push({
          id: callId,
          type: entry.type || "function",
          function: { name, arguments: rawArgs },
        });
        details.set(callId, {
          callId,
          name,
          origin: "local",
          input: parsedArguments ?? rawArgs,
        });
      });
    }

    return { pendingCalls, events, nativeToolCalls, details };
  }
}
