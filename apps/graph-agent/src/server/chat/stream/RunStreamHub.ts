import type {
  ActiveRunSummary,
  ConversationStreamEvent,
  MessageStatus,
} from "@astra-conductor/contract/graph-agent";
import {
  toPublicMessage,
  type ConversationSnapshotProvider,
  type IRunStreamHub,
  type PersistedChatMessage,
  type PublishableStreamEvent,
} from "../ports.js";
import { ActiveRunStreamBuffer } from "./ActiveRunStreamBuffer.js";
import {
  RunStoppedError,
  formatSseFrame,
  mergePersistedAndLiveParts,
  type StreamSubscriber,
} from "./stream-sse.js";

export interface RunStreamHubOptions {
  /** Snapshot provider backed by IConversationStore (and optionally live state). */
  snapshotProvider: ConversationSnapshotProvider;
  /** Coalescing window for segment-delta by (messageId, segmentId). Default: 24ms (within 16-50ms). */
  coalesceWindowMs?: number;
  /** Max buffered events per conversation ring buffer. Default: 512. */
  maxBufferEvents?: number;
  /** Max buffered bytes per conversation ring buffer. Default: 512 KiB. */
  maxBufferBytes?: number;
  /** Retention window for ring buffer after run completes. Default: 30s. */
  postRunRetentionMs?: number;
  /** Max outbound queued chunks per subscriber before detaching slow subscriber. Default: 256. */
  maxSubscriberQueueEvents?: number;
  /** Max outbound queued bytes per subscriber before detaching slow subscriber. Default: 256 KiB. */
  maxSubscriberQueueBytes?: number;
  /** Optional SSE heartbeat interval in ms. 0 disables periodic heartbeats. Default: 0. */
  heartbeatIntervalMs?: number;
}

interface ConversationChannel {
  buffer: ActiveRunStreamBuffer;
  subscribers: Set<StreamSubscriber>;
}

/**
 * In-process `IRunStreamHub` coordinating per-conversation `ActiveRunStreamBuffer`s
 * and isolated SSE subscribers (§5.2, §5.3, §6.3).
 */
export class RunStreamHub implements IRunStreamHub {
  private readonly snapshotProvider: ConversationSnapshotProvider;
  private readonly coalesceWindowMs: number;
  private readonly maxBufferEvents: number;
  private readonly maxBufferBytes: number;
  private readonly postRunRetentionMs: number;
  private readonly maxSubscriberQueueEvents: number;
  private readonly maxSubscriberQueueBytes: number;
  private readonly heartbeatIntervalMs: number;

  private readonly channels = new Map<string, ConversationChannel>();
  private nextSubscriberId = 1;

  constructor(options: RunStreamHubOptions) {
    this.snapshotProvider = options.snapshotProvider;
    this.coalesceWindowMs = options.coalesceWindowMs ?? 24;
    this.maxBufferEvents = options.maxBufferEvents ?? 512;
    this.maxBufferBytes = options.maxBufferBytes ?? 512 * 1024;
    this.postRunRetentionMs = options.postRunRetentionMs ?? 30_000;
    this.maxSubscriberQueueEvents = options.maxSubscriberQueueEvents ?? 256;
    this.maxSubscriberQueueBytes = options.maxSubscriberQueueBytes ?? 256 * 1024;
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? 0;
  }

  private cleanupChannelIfIdle(conversationId: string): void {
    const channel = this.channels.get(conversationId);
    if (!channel) return;
    if (channel.buffer.isEmpty && channel.subscribers.size === 0) {
      this.channels.delete(conversationId);
    }
  }

  private getOrCreateChannel(conversationId: string): ConversationChannel {
    let channel = this.channels.get(conversationId);
    if (channel) return channel;

    const subscribers = new Set<StreamSubscriber>();
    const buffer = new ActiveRunStreamBuffer({
      conversationId,
      coalesceWindowMs: this.coalesceWindowMs,
      maxBufferEvents: this.maxBufferEvents,
      maxBufferBytes: this.maxBufferBytes,
      postRunRetentionMs: this.postRunRetentionMs,
      onEmitFrame: frame => this.deliverFrame(conversationId, subscribers, frame),
      onRetentionExpired: () => this.cleanupChannelIfIdle(conversationId),
    });
    channel = { buffer, subscribers };
    this.channels.set(conversationId, channel);
    return channel;
  }

  private detachSubscriber(
    conversationId: string,
    subscribers: Set<StreamSubscriber>,
    subscriber: StreamSubscriber,
  ): void {
    if (subscriber.closed) return;
    subscriber.closed = true;
    subscriber.signal.removeEventListener("abort", subscriber.onAbort);
    if (subscriber.heartbeatTimer !== null) {
      clearInterval(subscriber.heartbeatTimer);
      subscriber.heartbeatTimer = null;
    }
    subscribers.delete(subscriber);
    try {
      subscriber.controller.close();
    } catch {
      // Stream already closed or errored by client.
    }
    this.cleanupChannelIfIdle(conversationId);
  }

  private deliverFrame(
    conversationId: string,
    subscribers: Set<StreamSubscriber>,
    frame: Uint8Array,
  ): void {
    for (const subscriber of [...subscribers]) {
      if (subscriber.closed) continue;
      const desired = subscriber.controller.desiredSize;
      if (desired !== null && desired <= 0) {
        subscriber.queuedEvents += 1;
        subscriber.queuedBytes += frame.byteLength;
        if (
          subscriber.queuedEvents > this.maxSubscriberQueueEvents ||
          subscriber.queuedBytes > this.maxSubscriberQueueBytes
        ) {
          this.detachSubscriber(conversationId, subscribers, subscriber);
          continue;
        }
      } else {
        subscriber.queuedEvents = 0;
        subscriber.queuedBytes = 0;
      }

      try {
        subscriber.controller.enqueue(frame);
      } catch {
        this.detachSubscriber(conversationId, subscribers, subscriber);
      }
    }
  }

  private buildSnapshot(
    conversationId: string,
    channel: ConversationChannel,
  ): Extract<ConversationStreamEvent, { type: "snapshot" }> {
    const base = this.snapshotProvider(conversationId);
    const messages = base.messages.map(msg =>
      toPublicMessage(msg as PersistedChatMessage),
    );
    const activeSummary = channel.buffer.getActiveRunSummary();
    const live = channel.buffer.getLiveMessage();

    if (activeSummary && live) {
      const liveCopy = toPublicMessage(live as PersistedChatMessage);
      const idx = messages.findIndex(m => m.messageId === liveCopy.messageId);
      if (idx >= 0) {
        const persisted = messages[idx]!;
        if (persisted.status === "pending" || persisted.status === "streaming") {
          messages[idx] = {
            ...persisted,
            status: activeSummary.status,
            parts: mergePersistedAndLiveParts(persisted.parts, liveCopy.parts),
            displayMeta: liveCopy.displayMeta ?? persisted.displayMeta,
            revision: Math.max(persisted.revision, liveCopy.revision),
          };
        }
      } else {
        messages.push(liveCopy);
      }
    }

    return {
      type: "snapshot",
      conversationId,
      streamSeq: channel.buffer.cursor,
      messages,
      activeRun: activeSummary ?? base.activeRun,
      rawRetentionState: base.rawRetentionState,
    };
  }

  private armHeartbeat(
    conversationId: string,
    channel: ConversationChannel,
    subscriber: StreamSubscriber,
  ): void {
    if (this.heartbeatIntervalMs <= 0) return;
    subscriber.heartbeatTimer = setInterval(() => {
      if (subscriber.closed) return;
      const heartbeat: ConversationStreamEvent = {
        type: "heartbeat",
        conversationId,
        streamSeq: channel.buffer.cursor,
      };
      try {
        subscriber.controller.enqueue(formatSseFrame(heartbeat));
      } catch {
        this.detachSubscriber(conversationId, channel.subscribers, subscriber);
      }
    }, this.heartbeatIntervalMs);
    if (
      typeof subscriber.heartbeatTimer === "object" &&
      "unref" in subscriber.heartbeatTimer
    ) {
      subscriber.heartbeatTimer.unref();
    }
  }

  registerRun(input: {
    conversationId: string;
    runId: string;
    messageId: string;
    abortController: AbortController;
    status?: MessageStatus;
  }): number {
    return this.getOrCreateChannel(input.conversationId).buffer.registerRun(input);
  }

  updateRunStatus(conversationId: string, runId: string, status: MessageStatus): void {
    this.channels.get(conversationId)?.buffer.updateRunStatus(runId, status);
  }

  completeRun(conversationId: string, runId: string): void {
    this.channels.get(conversationId)?.buffer.completeRun(runId);
  }

  publish(conversationId: string, event: PublishableStreamEvent): number {
    return this.getOrCreateChannel(conversationId).buffer.publish(event);
  }

  flush(conversationId: string): void {
    this.channels.get(conversationId)?.buffer.flush();
  }

  getStreamCursor(conversationId: string): number {
    return this.channels.get(conversationId)?.buffer.cursor ?? 0;
  }

  /** Inspect retained ring buffer events after `afterSeq` (used by tests & Batch 2 catch-up). */
  getBufferedEventsSince(
    conversationId: string,
    afterSeq: number,
  ): readonly ConversationStreamEvent[] | null {
    return (
      this.channels.get(conversationId)?.buffer.getBufferedEventsSince(afterSeq) ?? null
    );
  }

  subscribe(
    conversationId: string,
    _afterSeq: number | null,
    signal: AbortSignal,
  ): Response {
    const channel = this.getOrCreateChannel(conversationId);
    channel.buffer.flush();

    let subscriberRef: StreamSubscriber | null = null;
    const stream = new ReadableStream<Uint8Array>(
      {
        start: controller => {
          if (signal.aborted) {
            controller.close();
            return;
          }
          const onAbort = () => {
            if (subscriberRef) {
              this.detachSubscriber(conversationId, channel.subscribers, subscriberRef);
            }
          };
          const subscriber: StreamSubscriber = {
            id: this.nextSubscriberId++,
            controller,
            signal,
            onAbort,
            heartbeatTimer: null,
            closed: false,
            queuedEvents: 0,
            queuedBytes: 0,
          };
          subscriberRef = subscriber;
          signal.addEventListener("abort", onAbort, { once: true });

          const snapshot = this.buildSnapshot(conversationId, channel);
          try {
            controller.enqueue(formatSseFrame(snapshot));
          } catch {
            this.detachSubscriber(conversationId, channel.subscribers, subscriber);
            return;
          }

          channel.subscribers.add(subscriber);
          this.armHeartbeat(conversationId, channel, subscriber);
        },
        cancel: () => {
          // Client disconnect ONLY detaches subscriber — NEVER aborts upstream run.
          if (subscriberRef) {
            this.detachSubscriber(conversationId, channel.subscribers, subscriberRef);
          }
        },
      },
      { highWaterMark: Math.max(1, Math.min(16, this.maxSubscriberQueueEvents)) },
    );

    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      },
    });
  }

  requestStop(conversationId: string, runId: string): boolean {
    return (
      this.channels
        .get(conversationId)
        ?.buffer.requestStop(runId, new RunStoppedError(runId)) ?? false
    );
  }

  getActiveRun(conversationId: string): ActiveRunSummary | null {
    return this.channels.get(conversationId)?.buffer.getActiveRunSummary() ?? null;
  }

  listActiveRuns(): ReadonlyMap<string, string> {
    const result = new Map<string, string>();
    for (const [conversationId, channel] of this.channels) {
      const runId = channel.buffer.getActiveRunId();
      if (runId) result.set(conversationId, runId);
    }
    return result;
  }

  stopAll(): void {
    for (const [conversationId, channel] of [...this.channels]) {
      channel.buffer.stop(runId => new RunStoppedError(runId));
      for (const subscriber of [...channel.subscribers]) {
        this.detachSubscriber(conversationId, channel.subscribers, subscriber);
      }
      this.channels.delete(conversationId);
    }
  }
}
