import type {
  ActiveRunSummary,
  ConversationStreamEvent,
  MessageSegment,
  RawRetentionState,
  ReasoningMessageSegment,
  TextMessageSegment,
  ToolMessageSegment,
  UnifiedChatMessage,
} from "@astra-conductor/contract/graph-agent";
import {
  optionalField,
  sanitizePublicMessage,
  sanitizePublicSegment,
  sanitizeSources,
} from "./chat-sanitize.js";

export interface ConversationStreamState {
  conversationId: string;
  localSeq: number;
  messages: UnifiedChatMessage[];
  activeRun: ActiveRunSummary | null;
  rawRetentionState: RawRetentionState;
  needsResync: boolean;
}

export function createConversationStreamState(
  conversationId = "",
  rawRetentionState: RawRetentionState = "active",
): ConversationStreamState {
  return {
    conversationId,
    localSeq: 0,
    messages: [],
    activeRun: null,
    rawRetentionState,
    needsResync: false,
  };
}

function upsertMessageByRevision(
  messages: readonly UnifiedChatMessage[],
  incoming: UnifiedChatMessage,
): UnifiedChatMessage[] {
  const clean = sanitizePublicMessage(incoming);
  const index = messages.findIndex(m => m.messageId === clean.messageId);
  if (index < 0) {
    return [...messages, clean].sort((a, b) => a.messageSeq - b.messageSeq);
  }
  const existing = messages[index]!;
  if (existing.revision > clean.revision) return [...messages];
  const next = [...messages];
  next[index] = clean;
  return next.sort((a, b) => a.messageSeq - b.messageSeq);
}

function nextPartSeq(parts: readonly MessageSegment[]): number {
  let maxSeq = 0;
  for (const part of parts) {
    if (part.seq > maxSeq) maxSeq = part.seq;
  }
  return maxSeq + 1;
}

function pickNumber(
  patchValue: number | undefined,
  prevValue: number | undefined,
  fallback: number,
): number {
  if (typeof patchValue === "number") return patchValue;
  if (typeof prevValue === "number") return prevValue;
  return fallback;
}

function firstDefined<T>(...values: Array<T | undefined>): T | undefined {
  for (const value of values) {
    if (value !== undefined) return value;
  }
  return undefined;
}

function mergeDeltaText(
  patchText: string | undefined,
  prevText: string | undefined,
  delta: string | undefined,
): string {
  if (typeof patchText === "string") return patchText;
  return `${prevText ?? ""}${delta ?? ""}`;
}

type SegmentDeltaEvent = Extract<ConversationStreamEvent, { type: "segment-delta" }>;

function applyTextDelta(
  existing: MessageSegment | undefined,
  event: SegmentDeltaEvent,
  fallbackSeq: number,
  now: number,
): TextMessageSegment {
  const base: Partial<TextMessageSegment> =
    existing && existing.kind === "text" ? existing : {};
  const patch = (event.segmentPatch ?? {}) as Partial<TextMessageSegment>;
  return {
    id: event.segmentId,
    seq: pickNumber(patch.seq, base.seq, fallbackSeq),
    kind: "text",
    ...optionalField(
      "workSpanDurationMs",
      firstDefined(patch.workSpanDurationMs, base.workSpanDurationMs),
    ),
    text: mergeDeltaText(patch.text, base.text, event.delta),
    state: firstDefined(patch.state, base.state, "streaming")!,
    startedAt: pickNumber(patch.startedAt, base.startedAt, now),
    ...optionalField("endedAt", firstDefined(patch.endedAt, base.endedAt)),
  };
}

function applyReasoningDelta(
  existing: MessageSegment | undefined,
  event: SegmentDeltaEvent,
  fallbackSeq: number,
  now: number,
): ReasoningMessageSegment {
  const base: Partial<ReasoningMessageSegment> =
    existing && existing.kind === "reasoning" ? existing : {};
  const patch = (event.segmentPatch ?? {}) as Partial<ReasoningMessageSegment>;
  return {
    id: event.segmentId,
    seq: pickNumber(patch.seq, base.seq, fallbackSeq),
    kind: "reasoning",
    mode: firstDefined(patch.mode, base.mode, "full")!,
    text: mergeDeltaText(patch.text, base.text, event.delta),
    state: firstDefined(patch.state, base.state, "running")!,
    startedAt: pickNumber(patch.startedAt, base.startedAt, now),
    ...optionalField("endedAt", firstDefined(patch.endedAt, base.endedAt)),
    ...optionalField("durationMs", firstDefined(patch.durationMs, base.durationMs)),
  };
}

function applyToolDelta(
  existing: MessageSegment | undefined,
  event: SegmentDeltaEvent,
  fallbackSeq: number,
  now: number,
): ToolMessageSegment {
  const base: Partial<ToolMessageSegment> =
    existing && existing.kind === "tool" ? existing : {};
  const patch = (event.segmentPatch ?? {}) as Partial<ToolMessageSegment>;
  const sources =
    patch.sources !== undefined ? sanitizeSources(patch.sources) : (base.sources ?? []);
  return {
    id: event.segmentId,
    seq: pickNumber(patch.seq, base.seq, fallbackSeq),
    kind: "tool",
    origin: firstDefined(patch.origin, base.origin, "server")!,
    callId: firstDefined(patch.callId, base.callId, event.segmentId)!,
    name: firstDefined(patch.name, base.name, "tool")!,
    state: firstDefined(patch.state, base.state, "running")!,
    summaryText: mergeDeltaText(patch.summaryText, base.summaryText, event.delta),
    sources,
    ...optionalField("inputPreview", firstDefined(patch.inputPreview, base.inputPreview)),
    ...optionalField(
      "outputPreview",
      firstDefined(patch.outputPreview, base.outputPreview),
    ),
    startedAt: pickNumber(patch.startedAt, base.startedAt, now),
    ...optionalField("endedAt", firstDefined(patch.endedAt, base.endedAt)),
    ...optionalField("durationMs", firstDefined(patch.durationMs, base.durationMs)),
  };
}

function buildUpdatedDeltaSegment(
  existing: MessageSegment | undefined,
  event: SegmentDeltaEvent,
  fallbackSeq: number,
  now: number,
): MessageSegment {
  if (event.kind === "text") return applyTextDelta(existing, event, fallbackSeq, now);
  if (event.kind === "reasoning") {
    return applyReasoningDelta(existing, event, fallbackSeq, now);
  }
  return applyToolDelta(existing, event, fallbackSeq, now);
}

function applySegmentDeltaEvent(
  state: ConversationStreamState,
  event: SegmentDeltaEvent,
): ConversationStreamState {
  const idx = state.messages.findIndex(m => m.messageId === event.messageId);
  if (idx < 0) return { ...state, localSeq: event.toSeq, needsResync: true };
  const target = state.messages[idx]!;
  const segIdx = target.parts.findIndex(p => p.id === event.segmentId);
  const existing = segIdx >= 0 ? target.parts[segIdx] : undefined;
  const updated = buildUpdatedDeltaSegment(
    existing,
    event,
    nextPartSeq(target.parts),
    Date.now(),
  );

  const nextParts = [...target.parts];
  if (segIdx >= 0) nextParts[segIdx] = updated;
  else nextParts.push(updated);

  const nextMessages = [...state.messages];
  nextMessages[idx] = {
    ...target,
    status: target.status === "pending" ? "streaming" : target.status,
    parts: nextParts,
  };
  return {
    ...state,
    localSeq: event.toSeq,
    messages: nextMessages,
    activeRun: state.activeRun ?? {
      runId: event.runId,
      messageId: event.messageId,
      status: "streaming",
    },
    needsResync: false,
  };
}

const TERMINAL_TOOL_STATES = new Set<ToolMessageSegment["state"]>([
  "completed",
  "failed",
  "cancelled",
  "incomplete",
]);

function mergeCommittedToolSegment(
  existing: MessageSegment,
  incoming: MessageSegment,
): MessageSegment {
  if (
    existing.kind !== "tool" ||
    incoming.kind !== "tool" ||
    !TERMINAL_TOOL_STATES.has(existing.state) ||
    !TERMINAL_TOOL_STATES.has(incoming.state)
  ) {
    return incoming;
  }
  const sourcesByUrl = new Map(existing.sources.map(s => [s.url, { ...s }]));
  for (const source of incoming.sources) {
    const prior = sourcesByUrl.get(source.url);
    sourcesByUrl.set(source.url, {
      url: source.url,
      title: source.title || prior?.title || "",
    });
  }
  return {
    ...incoming,
    summaryText: incoming.summaryText || existing.summaryText,
    sources: [...sourcesByUrl.values()],
    ...optionalField("inputPreview", incoming.inputPreview ?? existing.inputPreview),
    ...optionalField("outputPreview", incoming.outputPreview ?? existing.outputPreview),
  };
}

function applySegmentCommittedEvent(
  state: ConversationStreamState,
  event: Extract<ConversationStreamEvent, { type: "segment-committed" }>,
): ConversationStreamState {
  const idx = state.messages.findIndex(m => m.messageId === event.messageId);
  if (idx < 0) return { ...state, localSeq: event.toSeq, needsResync: true };
  const target = state.messages[idx]!;
  if (target.revision > event.messageRevision) {
    return { ...state, localSeq: event.toSeq };
  }
  const cleanSegment = sanitizePublicSegment(event.segment);
  const segIdx = target.parts.findIndex(p => p.id === cleanSegment.id);
  const nextParts = [...target.parts];
  if (segIdx >= 0) {
    nextParts[segIdx] = mergeCommittedToolSegment(nextParts[segIdx]!, cleanSegment);
  } else {
    nextParts.push(cleanSegment);
  }

  const nextMessages = [...state.messages];
  nextMessages[idx] = {
    ...target,
    status: target.status === "pending" ? "streaming" : target.status,
    parts: nextParts,
    ...optionalField("displayMeta", event.displayMeta),
    revision: event.messageRevision,
  };
  return {
    ...state,
    localSeq: event.toSeq,
    messages: nextMessages,
    needsResync: false,
  };
}

/**
 * 客户端三条严格投影不变式（§5.3）：
 * 1. snapshot 原子替换整个会话消息列表与 localSeq。
 * 2. 增量事件严格校验 fromSeq === localSeq；重复旧帧忽略，缺口置 needsResync = true。
 * 3. 按稳定 messageId 与 segmentId 更新原气泡，按 revision 去重且不降级。
 */
export function applyConversationStreamEvent(
  state: ConversationStreamState,
  event: ConversationStreamEvent,
): ConversationStreamState {
  if (state.conversationId && event.conversationId !== state.conversationId) {
    return state;
  }

  if (event.type === "snapshot") {
    return {
      conversationId: event.conversationId,
      localSeq: event.streamSeq,
      messages: event.messages
        .map(sanitizePublicMessage)
        .sort((a, b) => a.messageSeq - b.messageSeq),
      activeRun: event.activeRun,
      rawRetentionState: event.rawRetentionState,
      needsResync: false,
    };
  }

  if (event.type === "heartbeat") {
    return {
      ...state,
      conversationId: state.conversationId || event.conversationId,
      localSeq: Math.max(state.localSeq, event.streamSeq),
    };
  }

  if (event.toSeq <= state.localSeq) return state;
  if (event.fromSeq !== state.localSeq) return { ...state, needsResync: true };

  if (event.type === "message-created") {
    return {
      ...state,
      conversationId: state.conversationId || event.conversationId,
      localSeq: event.toSeq,
      messages: upsertMessageByRevision(state.messages, event.message),
      needsResync: false,
    };
  }
  if (event.type === "segment-delta") return applySegmentDeltaEvent(state, event);
  if (event.type === "segment-committed") return applySegmentCommittedEvent(state, event);

  const activeRun =
    state.activeRun && state.activeRun.runId === event.runId ? null : state.activeRun;
  return {
    ...state,
    localSeq: event.toSeq,
    messages: upsertMessageByRevision(state.messages, event.message),
    activeRun,
    needsResync: false,
  };
}
