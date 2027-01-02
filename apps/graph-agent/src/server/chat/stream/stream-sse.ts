import type {
  ConversationStreamEvent,
  MessageSegment,
  ToolMessageSegment,
  UnifiedChatMessage,
} from "@astra-conductor/contract/graph-agent";
import {
  toPublicMessage,
  toPublicSegment,
  type PersistedChatMessage,
  type PersistedMessageSegment,
  type PublishableStreamEvent,
} from "../ports.js";

const encoder = new TextEncoder();

export class RunStoppedError extends Error {
  readonly runId: string;

  constructor(runId: string) {
    super(`Run ${runId} stopped by explicit request`);
    this.name = "RunStoppedError";
    this.runId = runId;
  }
}

export interface StreamSubscriber {
  id: number;
  controller: ReadableStreamDefaultController<Uint8Array>;
  signal: AbortSignal;
  onAbort: () => void;
  heartbeatTimer: ReturnType<typeof setInterval> | null;
  closed: boolean;
  queuedEvents: number;
  queuedBytes: number;
}

export function formatSseFrame(event: ConversationStreamEvent): Uint8Array {
  return encoder.encode(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
}

function sanitizeSegmentPatch(
  patch: Partial<MessageSegment> | undefined,
): Partial<MessageSegment> | undefined {
  if (!patch) return undefined;
  const clone = { ...patch } as Record<string, unknown>;
  delete clone.detailObjectId;
  delete clone.signature;
  delete clone.thoughtSignature;
  delete clone.encrypted_content;
  return clone as Partial<MessageSegment>;
}

/** Defense-in-depth sanitizer stripping internal object pointers/signatures from public events. */
export function sanitizePublicEvent(
  event: PublishableStreamEvent,
): PublishableStreamEvent {
  if (event.type === "message-created" || event.type === "message-finalized") {
    return {
      ...event,
      message: toPublicMessage(event.message as PersistedChatMessage),
    };
  }
  if (event.type === "segment-committed") {
    return {
      ...event,
      segment: toPublicSegment(event.segment as PersistedMessageSegment),
    };
  }
  if (event.type === "segment-delta") {
    const patch = sanitizeSegmentPatch(event.segmentPatch);
    return {
      ...event,
      ...(patch !== undefined ? { segmentPatch: patch } : {}),
    };
  }
  if (event.type === "snapshot") {
    return {
      ...event,
      messages: event.messages.map(msg => toPublicMessage(msg as PersistedChatMessage)),
    };
  }
  return event;
}

function createLiveSegmentFromDelta(
  parts: MessageSegment[],
  event: Extract<ConversationStreamEvent, { type: "segment-delta" }>,
): MessageSegment | null {
  const patch = event.segmentPatch;
  if (patch && patch.kind === event.kind && typeof patch.id === "string") {
    if (event.kind === "text" || event.kind === "reasoning") {
      const fallbackText = "text" in patch ? (patch.text ?? "") : "";
      return { ...patch, text: event.delta ?? fallbackText } as MessageSegment;
    }
    return { ...patch } as MessageSegment;
  }

  const seq = parts.reduce((max, seg) => Math.max(max, seg.seq), 0) + 1;
  if (event.kind === "text") {
    return {
      id: event.segmentId,
      seq,
      kind: "text",
      text: event.delta ?? "",
      state: "streaming",
      startedAt: Date.now(),
    };
  }
  if (event.kind === "reasoning") {
    return {
      id: event.segmentId,
      seq,
      kind: "reasoning",
      mode: "full",
      text: event.delta ?? "",
      state: "running",
      startedAt: Date.now(),
    };
  }
  return null;
}

function stripTextField<T extends { text?: unknown }>(
  patch: T | undefined,
): Omit<T, "text"> {
  if (!patch) return {} as Omit<T, "text">;
  const copy = { ...patch };
  delete copy.text;
  return copy;
}

export function applyDeltaToLiveMessage(
  live: UnifiedChatMessage,
  event: Extract<ConversationStreamEvent, { type: "segment-delta" }>,
): void {
  const parts = live.parts;
  const idx = parts.findIndex(seg => seg.id === event.segmentId);
  if (idx < 0) {
    const created = createLiveSegmentFromDelta(parts, event);
    if (created) parts.push(created);
    return;
  }

  const existing = parts[idx]!;
  const patch = event.segmentPatch;
  if (existing.kind === "text" && event.kind === "text") {
    const rest = stripTextField(patch as Partial<typeof existing> | undefined);
    parts[idx] = { ...existing, ...rest, text: existing.text + (event.delta ?? "") };
  } else if (existing.kind === "reasoning" && event.kind === "reasoning") {
    const rest = stripTextField(patch as Partial<typeof existing> | undefined);
    parts[idx] = { ...existing, ...rest, text: existing.text + (event.delta ?? "") };
  } else if (existing.kind === "tool" && event.kind === "tool") {
    parts[idx] = { ...existing, ...(patch as Partial<typeof existing> | undefined) };
  }
}

export function mergePersistedAndLiveParts(
  persisted: readonly MessageSegment[],
  live: readonly MessageSegment[],
): MessageSegment[] {
  const byId = new Map<string, MessageSegment>();
  for (const seg of persisted) byId.set(seg.id, seg);
  for (const seg of live) byId.set(seg.id, seg);
  return [...byId.values()].sort((a, b) => a.seq - b.seq);
}

export interface LiveRunOverlayTarget {
  messageId: string;
  status: UnifiedChatMessage["status"];
  liveMessage: UnifiedChatMessage | null;
}

/** Updates a run's in-memory active message overlay as events are sequenced. */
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
    return { ...incoming };
  }
  const sourcesByUrl = new Map(existing.sources.map(s => [s.url, { ...s }]));
  for (const source of incoming.sources) {
    const prior = sourcesByUrl.get(source.url);
    sourcesByUrl.set(source.url, {
      url: source.url,
      title: source.title || prior?.title || "",
    });
  }
  const inputPreview = incoming.inputPreview ?? existing.inputPreview;
  const outputPreview = incoming.outputPreview ?? existing.outputPreview;
  return {
    ...incoming,
    summaryText: incoming.summaryText || existing.summaryText,
    sources: [...sourcesByUrl.values()],
    ...(inputPreview !== undefined ? { inputPreview } : {}),
    ...(outputPreview !== undefined ? { outputPreview } : {}),
  };
}

export function updateActiveLiveOverlay(
  active: LiveRunOverlayTarget,
  event: ConversationStreamEvent,
): void {
  if (event.type === "message-created" && event.message.messageId === active.messageId) {
    active.liveMessage = {
      ...event.message,
      parts: event.message.parts.map(seg => ({ ...seg })),
    };
    return;
  }

  if (event.type === "segment-delta" && event.messageId === active.messageId) {
    if (!active.liveMessage) {
      active.liveMessage = {
        messageId: active.messageId,
        conversationId: event.conversationId,
        workspaceId: "chat-default",
        messageSeq: 0,
        role: "assistant",
        sender: { kind: "agent", instanceId: "assistant" },
        mentions: { mentionInstanceIds: [], mentionAll: false },
        status: active.status,
        parts: [],
        revision: 1,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
    }
    active.liveMessage.status = active.status;
    applyDeltaToLiveMessage(active.liveMessage, event);
    return;
  }

  if (event.type === "segment-committed" && event.messageId === active.messageId) {
    if (!active.liveMessage) return;
    const idx = active.liveMessage.parts.findIndex(seg => seg.id === event.segment.id);
    if (idx >= 0) {
      active.liveMessage.parts[idx] = mergeCommittedToolSegment(
        active.liveMessage.parts[idx]!,
        event.segment,
      );
    } else {
      active.liveMessage.parts.push({ ...event.segment });
    }
    active.liveMessage.revision = Math.max(
      active.liveMessage.revision,
      event.messageRevision,
    );
    if (event.displayMeta) active.liveMessage.displayMeta = { ...event.displayMeta };
    return;
  }

  if (event.type === "message-finalized" && event.messageId === active.messageId) {
    active.liveMessage = null;
  }
}
