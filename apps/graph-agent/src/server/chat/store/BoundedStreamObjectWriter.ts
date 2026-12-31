import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, rename, rm, type FileHandle } from "node:fs/promises";
import path from "node:path";
import type { ExternalObjectMeta, IExternalObjectStreamWriter } from "../ports.js";
import { ChatStoreError } from "./ChatStoreError.js";
import { writeAtomicFile } from "./object-io.js";

export interface ConversationObjectStreamWriter extends IExternalObjectStreamWriter {
  readonly contentType: string;
  readonly bytesAccepted: number;
  readonly peakQueuedBytes: number;
  write(chunk: Uint8Array | string): Promise<void>;
}

/**
 * Streaming chunked writer for `native-response` / `native-sse-log` with bounded queue
 * backpressure, defensive buffer copies, and atomic same-dir temp-file + fsync + rename.
 */
export class BoundedStreamObjectWriter implements ConversationObjectStreamWriter {
  readonly objectId: string;
  readonly conversationId: string;
  readonly objectType: "native-response" | "native-sse-log";
  readonly contentType: string;

  private readonly convDir: string;
  private readonly targetPath: string;
  private readonly metaPath: string;
  private readonly tempPath: string;
  private readonly maxQueuedBytes: number;
  private readonly maxQueuedChunks: number;

  private readonly hash = createHash("sha256");
  private readonly queue: Buffer[] = [];
  private queuedBytes = 0;
  private _bytesAccepted = 0;
  private _peakQueuedBytes = 0;
  private bytesWritten = 0;

  private handle: FileHandle | null = null;
  private initPromise: Promise<FileHandle> | null = null;
  private drainPromise: Promise<void> | null = null;
  private draining = false;
  private drainWaiters: Array<{ resolve: () => void; reject: (err: Error) => void }> = [];
  private emptyWaiters: Array<{ resolve: () => void; reject: (err: Error) => void }> = [];
  private failure: Error | null = null;
  private ending = false;
  private closed = false;
  private committedMeta: ExternalObjectMeta | null = null;

  constructor(
    convDir: string,
    conversationId: string,
    objectId: string,
    objectType: "native-response" | "native-sse-log",
    contentType: string,
    maxQueuedBytes?: number,
    maxQueuedChunks?: number,
  ) {
    this.convDir = convDir;
    this.conversationId = conversationId;
    this.objectId = objectId;
    this.objectType = objectType;
    this.contentType = contentType;
    this.targetPath = path.join(convDir, objectId);
    this.metaPath = path.join(convDir, `${objectId}.meta.json`);
    this.tempPath = path.join(convDir, `.tmp-${objectId}-${randomUUID()}.part`);
    this.maxQueuedBytes = Math.max(1, maxQueuedBytes ?? 512 * 1024);
    this.maxQueuedChunks = Math.max(1, maxQueuedChunks ?? 64);
  }

  get bytesAccepted(): number {
    return this._bytesAccepted;
  }

  get peakQueuedBytes(): number {
    return this._peakQueuedBytes;
  }

  private ensureHandle(): Promise<FileHandle> {
    if (this.handle) return Promise.resolve(this.handle);
    if (!this.initPromise) {
      this.initPromise = (async () => {
        await mkdir(this.convDir, { recursive: true });
        const fh = await open(this.tempPath, "wx", 0o600);
        this.handle = fh;
        return fh;
      })();
    }
    return this.initPromise;
  }

  private isOverWaterMark(): boolean {
    return (
      this.queuedBytes >= this.maxQueuedBytes || this.queue.length >= this.maxQueuedChunks
    );
  }

  private notifyDrainWaiters(): void {
    if (this.failure) {
      const err = this.failure;
      for (const w of this.drainWaiters.splice(0)) w.reject(err);
      for (const w of this.emptyWaiters.splice(0)) w.reject(err);
      return;
    }
    if (!this.isOverWaterMark() && this.drainWaiters.length > 0) {
      for (const w of this.drainWaiters.splice(0)) w.resolve();
    }
    if (!this.draining && this.queue.length === 0 && this.emptyWaiters.length > 0) {
      for (const w of this.emptyWaiters.splice(0)) w.resolve();
    }
  }

  private startDrain(): void {
    if (this.draining || this.failure || this.closed) return;
    this.draining = true;
    const promise = this.drainLoop().finally(() => {
      if (this.drainPromise === promise) this.drainPromise = null;
    });
    this.drainPromise = promise;
  }

  private async drainLoop(): Promise<void> {
    try {
      const fh = await this.ensureHandle();
      while (this.queue.length > 0) {
        if (this.closed) break;
        const buf = this.queue.shift()!;
        this.queuedBytes -= buf.byteLength;
        if (buf.byteLength > 0) {
          let offset = 0;
          while (offset < buf.byteLength) {
            const { bytesWritten } = await fh.write(buf, offset, buf.byteLength - offset);
            offset += bytesWritten;
          }
          this.hash.update(buf);
          this.bytesWritten += buf.byteLength;
        }
        this.notifyDrainWaiters();
      }
    } catch (error) {
      this.failure =
        error instanceof ChatStoreError
          ? error
          : new ChatStoreError(
              "OBJECT_WRITE_FAILED",
              `写入外置对象流失败 (${this.objectType}/${this.objectId})`,
              { cause: error },
            );
    } finally {
      this.draining = false;
      this.notifyDrainWaiters();
    }
  }

  async write(chunk: Uint8Array | string): Promise<void> {
    if (this.failure) throw this.failure;
    if (this.ending || this.closed) {
      throw new ChatStoreError(
        "OBJECT_WRITE_FAILED",
        `外置对象写入流已结束，不能继续写入 (${this.objectId})`,
      );
    }

    const buf =
      typeof chunk === "string" ? Buffer.from(chunk, "utf8") : Buffer.from(chunk);

    this.queue.push(buf);
    this.queuedBytes += buf.byteLength;
    this._bytesAccepted += buf.byteLength;
    if (this.queuedBytes > this._peakQueuedBytes) {
      this._peakQueuedBytes = this.queuedBytes;
    }

    this.startDrain();

    if (this.isOverWaterMark()) {
      await new Promise<void>((resolve, reject) => {
        if (this.failure) {
          reject(this.failure);
          return;
        }
        if (!this.isOverWaterMark()) {
          resolve();
          return;
        }
        this.drainWaiters.push({ resolve, reject });
      });
    }
  }

  private async waitUntilEmpty(): Promise<void> {
    if (this.failure) throw this.failure;
    if (!this.draining && this.queue.length === 0) return;
    await new Promise<void>((resolve, reject) => {
      if (this.failure) {
        reject(this.failure);
        return;
      }
      if (!this.draining && this.queue.length === 0) {
        resolve();
        return;
      }
      this.emptyWaiters.push({ resolve, reject });
    });
  }

  async commit(): Promise<ExternalObjectMeta> {
    if (this.committedMeta) return this.committedMeta;
    if (this.closed) {
      throw new ChatStoreError(
        "OBJECT_WRITE_FAILED",
        `外置对象写入流已中止 (${this.objectId})`,
      );
    }
    this.ending = true;
    try {
      this.startDrain();
      await this.waitUntilEmpty();
      const fh = await this.ensureHandle();
      await fh.sync();
      await fh.close();
      this.handle = null;
      this.closed = true;

      await rename(this.tempPath, this.targetPath);

      const meta: ExternalObjectMeta = {
        objectId: this.objectId,
        conversationId: this.conversationId,
        objectType: this.objectType,
        contentType: this.contentType,
        sha256: this.hash.digest("hex"),
        byteLength: this.bytesWritten,
        createdAt: new Date().toISOString(),
      };
      await writeAtomicFile(
        this.metaPath,
        Buffer.from(`${JSON.stringify(meta, null, 2)}\n`, "utf8"),
      );
      this.committedMeta = meta;
      return meta;
    } catch (error) {
      await this.cleanupTemp();
      if (error instanceof ChatStoreError) throw error;
      throw new ChatStoreError(
        "OBJECT_WRITE_FAILED",
        `提交外置对象失败 (${this.objectType}/${this.objectId})`,
        { cause: error },
      );
    }
  }

  async abort(): Promise<void> {
    if (this.closed) return;
    this.ending = true;
    this.closed = true;
    this.queue.length = 0;
    this.queuedBytes = 0;
    if (!this.failure) {
      this.failure = new ChatStoreError(
        "OBJECT_WRITE_FAILED",
        `外置对象写入已中止 (${this.objectId})`,
      );
    }
    this.notifyDrainWaiters();
    if (this.drainPromise) {
      try {
        await this.drainPromise;
      } catch {
        // Ignore drain error on abort.
      }
    }
    if (this.initPromise) {
      try {
        await this.initPromise;
      } catch {
        // Ignore init error on abort.
      }
    }
    await this.cleanupTemp();
  }

  private async cleanupTemp(): Promise<void> {
    this.closed = true;
    if (this.handle) {
      const fh = this.handle;
      this.handle = null;
      try {
        await fh.close();
      } catch {
        // Ignore close error on cleanup.
      }
    }
    try {
      await rm(this.tempPath, { force: true });
    } catch {
      // Ignore temp removal error.
    }
  }
}
