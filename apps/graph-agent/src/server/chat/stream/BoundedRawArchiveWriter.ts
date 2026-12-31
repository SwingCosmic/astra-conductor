import type {
  ExternalObjectMeta,
  IExternalObjectStreamWriter,
  ObjectCaptureState,
} from "../ports.js";

export interface BoundedRawArchiveOptions {
  /** High-water mark in bytes for the bounded write queue. Waits for disk; NEVER truncates. Default: 512 KiB. */
  maxQueuedBytes?: number;
  /** High-water mark in chunk count for the bounded write queue. Default: 64. */
  maxQueuedChunks?: number;
}

export interface RawArchiveFinishInput {
  requestArchived: boolean;
  requestWriteFailed: boolean;
  streamCompletedCleanly: boolean;
  cancelled: boolean;
  secretBlocked: boolean;
}

export interface RawArchiveFinishResult {
  responseObjectId: string | null;
  meta: ExternalObjectMeta | null;
  captureState: ObjectCaptureState;
  bytesWritten: number;
  writeError?: unknown;
}

const DEFAULT_MAX_QUEUED_BYTES = 512 * 1024;
const DEFAULT_MAX_QUEUED_CHUNKS = 64;

/**
 * Bounded-queue raw safe byte archive writer (§2.5.1, §4.3).
 *
 * - Streams raw safe bytes (already scanned by SecretGuard in native proxy) in EXACT original
 *   order BEFORE frame parsing.
 * - Awaits disk drain on backpressure, NEVER truncates normal responses, and NEVER re-serializes
 *   parsed events as the raw archive.
 * - Integrity state machine: `pending` -> `complete` | `incomplete` | `write-failed`.
 */
export class BoundedRawArchiveWriter {
  private readonly maxQueuedBytes: number;
  private readonly maxQueuedChunks: number;

  private readonly queue: Uint8Array[] = [];
  private queuedBytes = 0;
  private draining = false;
  private closed = false;
  private writeFailed = false;
  private writeError: unknown = null;
  private bytesWritten = 0;

  private drainResolvers: Array<() => void> = [];
  private idleResolvers: Array<() => void> = [];

  constructor(
    private readonly writer: IExternalObjectStreamWriter,
    options: BoundedRawArchiveOptions = {},
  ) {
    this.maxQueuedBytes = options.maxQueuedBytes ?? DEFAULT_MAX_QUEUED_BYTES;
    this.maxQueuedChunks = options.maxQueuedChunks ?? DEFAULT_MAX_QUEUED_CHUNKS;
  }

  get objectId(): string {
    return this.writer.objectId;
  }

  get hasWriteFailed(): boolean {
    return this.writeFailed;
  }

  get totalBytesWritten(): number {
    return this.bytesWritten;
  }

  private notifyDrainWaiters(): void {
    if (
      this.queuedBytes < this.maxQueuedBytes &&
      this.queue.length < this.maxQueuedChunks
    ) {
      const waiters = this.drainResolvers.splice(0);
      for (const resolve of waiters) resolve();
    }
  }

  private notifyIdleWaiters(): void {
    if (!this.draining && this.queue.length === 0) {
      const waiters = this.idleResolvers.splice(0);
      for (const resolve of waiters) resolve();
    }
  }

  private startDrain(): void {
    if (this.draining) return;
    this.draining = true;
    void this.drainLoop();
  }

  private async drainLoop(): Promise<void> {
    try {
      while (this.queue.length > 0) {
        const chunk = this.queue.shift()!;
        this.queuedBytes -= chunk.byteLength;
        this.notifyDrainWaiters();

        if (this.writeFailed) continue;
        try {
          await this.writer.write(chunk);
          this.bytesWritten += chunk.byteLength;
        } catch (err) {
          this.writeFailed = true;
          this.writeError = err;
          this.queue.length = 0;
          this.queuedBytes = 0;
          this.notifyDrainWaiters();
          await this.writer.abort().catch(() => undefined);
          break;
        }
      }
    } finally {
      this.draining = false;
      this.notifyDrainWaiters();
      this.notifyIdleWaiters();
    }
  }

  private waitForIdle(): Promise<void> {
    if (!this.draining && this.queue.length === 0) {
      return Promise.resolve();
    }
    return new Promise<void>(resolve => {
      this.idleResolvers.push(resolve);
    });
  }

  /**
   * Enqueues raw safe bytes in strict arrival order.
   * Awaits disk drain when the bounded queue reaches high-water mark (never truncates).
   */
  async write(chunk: Uint8Array): Promise<void> {
    if (this.closed || this.writeFailed || chunk.byteLength === 0) return;

    while (
      !this.writeFailed &&
      !this.closed &&
      (this.queuedBytes >= this.maxQueuedBytes ||
        this.queue.length >= this.maxQueuedChunks)
    ) {
      await new Promise<void>(resolve => {
        this.drainResolvers.push(resolve);
      });
    }

    if (this.closed || this.writeFailed) return;

    const copy = new Uint8Array(chunk.byteLength);
    copy.set(chunk);
    this.queue.push(copy);
    this.queuedBytes += copy.byteLength;
    this.startDrain();
  }

  /**
   * Flushes queued bytes, atomically commits verified safe bytes when applicable,
   * and returns the authoritative ObjectCaptureState.
   */
  async finish(input: RawArchiveFinishInput): Promise<RawArchiveFinishResult> {
    this.closed = true;
    await this.waitForIdle();

    if (this.writeFailed) {
      await this.writer.abort().catch(() => undefined);
      return {
        responseObjectId: null,
        meta: null,
        captureState: "write-failed",
        bytesWritten: this.bytesWritten,
        writeError: this.writeError,
      };
    }

    const fullyClean =
      input.requestArchived &&
      !input.requestWriteFailed &&
      input.streamCompletedCleanly &&
      !input.cancelled &&
      !input.secretBlocked;

    if (this.bytesWritten === 0 && !fullyClean) {
      await this.writer.abort().catch(() => undefined);
      return {
        responseObjectId: null,
        meta: null,
        captureState: input.requestWriteFailed ? "write-failed" : "incomplete",
        bytesWritten: 0,
      };
    }

    try {
      const meta = await this.writer.commit();
      let captureState: ObjectCaptureState;
      if (input.requestWriteFailed) {
        captureState = "write-failed";
      } else if (fullyClean) {
        captureState = "complete";
      } else {
        captureState = "incomplete";
      }
      return {
        responseObjectId: meta.objectId,
        meta,
        captureState,
        bytesWritten: this.bytesWritten,
      };
    } catch (err) {
      this.writeFailed = true;
      this.writeError = err;
      await this.writer.abort().catch(() => undefined);
      return {
        responseObjectId: null,
        meta: null,
        captureState: "write-failed",
        bytesWritten: this.bytesWritten,
        writeError: err,
      };
    }
  }
}
