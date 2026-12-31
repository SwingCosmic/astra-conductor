import type {
  ActiveRunSummary,
  ConversationStreamEvent,
  MessageSegment,
  MessageStatus,
  UnifiedChatMessage,
} from "@astra-conductor/contract/graph-agent";
import type { PublishableStreamEvent } from "../ports.js";
import {
  formatSseFrame,
  sanitizePublicEvent,
  updateActiveLiveOverlay,
} from "./stream-sse.js";

export interface ActiveRunStreamBufferOptions {
  conversationId: string;
  coalesceWindowMs: number;
  maxBufferEvents: number;
  maxBufferBytes: number;
  postRunRetentionMs: number;
  onEmitFrame: (frame: Uint8Array) => void;
  onRetentionExpired?: () => void;
}

interface BufferedEntry {
  fromSeq: number;
  toSeq: number;
  event: ConversationStreamEvent;
  byteLength: number;
}

interface PendingDeltaState {
  conversationId: string;
  messageId: string;
  runId: string;
  segmentId: string;
  kind: "text" | "reasoning" | "tool";
  delta: string;
  hasDelta: boolean;
  segmentPatch?: Partial<MessageSegment>;
}

interface ActiveRunRecord {
  runId: string;
  messageId: string;
  status: MessageStatus;
  abortController: AbortController;
  liveMessage: UnifiedChatMessage | null;
}

function mergeDeltaIntoPending(
  pending: PendingDeltaState,
  clean: Extract<PublishableStreamEvent, { type: "segment-delta" }>,
): void {
  if (clean.delta !== undefined) {
    pending.delta += clean.delta;
    pending.hasDelta = true;
  }
  if (clean.segmentPatch !== undefined) {
    pending.segmentPatch = {
      ...(pending.segmentPatch ?? {}),
      ...clean.segmentPatch,
    } as Partial<MessageSegment>;
  }
  if (
    pending.segmentPatch &&
    (pending.kind === "text" || pending.kind === "reasoning") &&
    "text" in pending.segmentPatch
  ) {
    (pending.segmentPatch as { text?: string }).text = pending.delta;
  }
}

/**
 * Per-conversation bounded ring buffer & 16–50ms coalescer (§5.2, §5.3).
 *
 * - Maintains monotonic `streamSeq`, bounded ring buffer (512 events / 512 KiB), and 30s post-run retention.
 * - Coalesces `segment-delta` by `(messageId, segmentId)` with immediate hard flush before
 *   lifecycle events and tool status changes.
 * - Maintains live active-message overlay so snapshots never miss uncommitted streaming deltas.
 */
export class ActiveRunStreamBuffer {
  readonly conversationId: string;

  private readonly coalesceWindowMs: number;
  private readonly maxBufferEvents: number;
  private readonly maxBufferBytes: number;
  private readonly postRunRetentionMs: number;
  private readonly onEmitFrame: (frame: Uint8Array) => void;
  private readonly onRetentionExpired?: () => void;

  private streamSeq = 0;
  private activeRun: ActiveRunRecord | null = null;
  private pendingDelta: PendingDeltaState | null = null;
  private coalesceTimer: ReturnType<typeof setTimeout> | null = null;
  private retentionTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly ringBuffer: BufferedEntry[] = [];
  private ringBufferBytes = 0;

  constructor(options: ActiveRunStreamBufferOptions) {
    this.conversationId = options.conversationId;
    this.coalesceWindowMs = options.coalesceWindowMs;
    this.maxBufferEvents = options.maxBufferEvents;
    this.maxBufferBytes = options.maxBufferBytes;
    this.postRunRetentionMs = options.postRunRetentionMs;
    this.onEmitFrame = options.onEmitFrame;
    this.onRetentionExpired = options.onRetentionExpired;
  }

  get cursor(): number {
    return this.streamSeq;
  }

  get isEmpty(): boolean {
    return !this.activeRun && this.ringBuffer.length === 0;
  }

  getActiveRunSummary(): ActiveRunSummary | null {
    if (!this.activeRun) return null;
    return {
      runId: this.activeRun.runId,
      messageId: this.activeRun.messageId,
      status: this.activeRun.status,
    };
  }

  getActiveRunId(): string | null {
    return this.activeRun?.runId ?? null;
  }

  getLiveMessage(): UnifiedChatMessage | null {
    return this.activeRun?.liveMessage ?? null;
  }

  private clearCoalesceTimer(): void {
    if (this.coalesceTimer !== null) {
      clearTimeout(this.coalesceTimer);
      this.coalesceTimer = null;
    }
  }

  private clearRetentionTimer(): void {
    if (this.retentionTimer !== null) {
      clearTimeout(this.retentionTimer);
      this.retentionTimer = null;
    }
  }

  private pushToRingBuffer(
    event: ConversationStreamEvent,
    fromSeq: number,
    toSeq: number,
    byteLength: number,
  ): void {
    this.ringBuffer.push({ fromSeq, toSeq, event, byteLength });
    this.ringBufferBytes += byteLength;
    while (
      this.ringBuffer.length > this.maxBufferEvents ||
      (this.ringBuffer.length > 1 && this.ringBufferBytes > this.maxBufferBytes)
    ) {
      const evicted = this.ringBuffer.shift()!;
      this.ringBufferBytes -= evicted.byteLength;
    }
  }

  private emitSequenced(event: PublishableStreamEvent): number {
    const clean = sanitizePublicEvent(event);
    if (clean.type === "snapshot" || clean.type === "heartbeat") {
      this.onEmitFrame(formatSseFrame({ ...clean, streamSeq: this.streamSeq }));
      return this.streamSeq;
    }

    const fromSeq = this.streamSeq;
    const toSeq = fromSeq + 1;
    this.streamSeq = toSeq;

    const fullEvent: ConversationStreamEvent = { ...clean, fromSeq, toSeq };
    if (this.activeRun) updateActiveLiveOverlay(this.activeRun, fullEvent);
    const frame = formatSseFrame(fullEvent);
    this.pushToRingBuffer(fullEvent, fromSeq, toSeq, frame.byteLength);
    this.onEmitFrame(frame);
    return toSeq;
  }

  flush(): void {
    this.clearCoalesceTimer();
    const pending = this.pendingDelta;
    if (!pending) return;
    this.pendingDelta = null;

    this.emitSequenced({
      type: "segment-delta",
      conversationId: pending.conversationId,
      messageId: pending.messageId,
      runId: pending.runId,
      segmentId: pending.segmentId,
      kind: pending.kind,
      ...(pending.hasDelta ? { delta: pending.delta } : {}),
      ...(pending.segmentPatch !== undefined
        ? { segmentPatch: pending.segmentPatch }
        : {}),
    });
  }

  private canCoalesce(
    event: Extract<PublishableStreamEvent, { type: "segment-delta" }>,
  ): boolean {
    const pending = this.pendingDelta;
    return (
      pending !== null &&
      pending.messageId === event.messageId &&
      pending.segmentId === event.segmentId &&
      pending.kind === event.kind &&
      pending.runId === event.runId
    );
  }

  private publishSegmentDelta(
    clean: Extract<PublishableStreamEvent, { type: "segment-delta" }>,
  ): number {
    const isToolStatusChange =
      clean.kind === "tool" &&
      clean.segmentPatch !== undefined &&
      "state" in clean.segmentPatch;

    if (isToolStatusChange || this.coalesceWindowMs <= 0) {
      this.flush();
      return this.emitSequenced(clean);
    }

    if (this.canCoalesce(clean)) {
      mergeDeltaIntoPending(this.pendingDelta!, clean);
      return this.streamSeq;
    }

    this.flush();
    this.pendingDelta = {
      conversationId: this.conversationId,
      messageId: clean.messageId,
      runId: clean.runId,
      segmentId: clean.segmentId,
      kind: clean.kind,
      delta: clean.delta ?? "",
      hasDelta: clean.delta !== undefined,
      ...(clean.segmentPatch !== undefined ? { segmentPatch: clean.segmentPatch } : {}),
    };
    this.coalesceTimer = setTimeout(() => this.flush(), this.coalesceWindowMs);
    if (typeof this.coalesceTimer === "object" && "unref" in this.coalesceTimer) {
      this.coalesceTimer.unref();
    }
    return this.streamSeq;
  }

  publish(event: PublishableStreamEvent): number {
    const clean = sanitizePublicEvent(event);
    if (clean.type === "segment-delta") {
      return this.publishSegmentDelta(clean);
    }
    this.flush();
    return this.emitSequenced(clean);
  }

  registerRun(input: {
    runId: string;
    messageId: string;
    abortController: AbortController;
    status?: MessageStatus;
  }): number {
    this.clearRetentionTimer();
    this.activeRun = {
      runId: input.runId,
      messageId: input.messageId,
      status: input.status ?? "pending",
      abortController: input.abortController,
      liveMessage: null,
    };
    return this.streamSeq;
  }

  updateRunStatus(runId: string, status: MessageStatus): void {
    if (!this.activeRun || this.activeRun.runId !== runId) return;
    this.activeRun.status = status;
    if (this.activeRun.liveMessage) this.activeRun.liveMessage.status = status;
  }

  requestStop(runId: string, reason: Error): boolean {
    if (!this.activeRun || this.activeRun.runId !== runId) return false;
    this.activeRun.abortController.abort(reason);
    return true;
  }

  completeRun(runId: string): void {
    this.flush();
    if (this.activeRun && this.activeRun.runId === runId) {
      this.activeRun = null;
    }
    this.scheduleRetentionCleanup();
  }

  private scheduleRetentionCleanup(): void {
    this.clearRetentionTimer();
    if (this.postRunRetentionMs <= 0) {
      this.ringBuffer.length = 0;
      this.ringBufferBytes = 0;
      this.onRetentionExpired?.();
      return;
    }
    this.retentionTimer = setTimeout(() => {
      this.retentionTimer = null;
      if (this.activeRun) return;
      this.ringBuffer.length = 0;
      this.ringBufferBytes = 0;
      this.onRetentionExpired?.();
    }, this.postRunRetentionMs);
    if (typeof this.retentionTimer === "object" && "unref" in this.retentionTimer) {
      this.retentionTimer.unref();
    }
  }

  getBufferedEventsSince(afterSeq: number): readonly ConversationStreamEvent[] | null {
    if (afterSeq === this.streamSeq) return [];
    if (this.ringBuffer.length === 0) return null;
    const earliest = this.ringBuffer[0]!.fromSeq;
    if (afterSeq < earliest || afterSeq > this.streamSeq) return null;
    return this.ringBuffer
      .filter(entry => entry.fromSeq >= afterSeq)
      .map(entry => entry.event);
  }

  stop(reasonFactory: (runId: string) => Error): void {
    this.clearCoalesceTimer();
    this.clearRetentionTimer();
    if (this.activeRun) {
      this.activeRun.abortController.abort(reasonFactory(this.activeRun.runId));
      this.activeRun = null;
    }
    this.ringBuffer.length = 0;
    this.ringBufferBytes = 0;
  }
}
