import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ExternalObjectMeta, IExternalObjectStreamWriter } from "../ports.js";

export interface FileExternalObjectStreamWriterInput {
  objectsDir: string;
  conversationId: string;
  objectType: "native-response" | "native-sse-log";
  contentType: string;
  objectId?: string;
}

/**
 * Standalone temp-file + fsync + atomic-rename implementation of IExternalObjectStreamWriter
 * matching §2.5.1 (<objectsDir>/<conversationId>/<objectId> + <objectId>.meta.json).
 */
export class FileExternalObjectStreamWriter implements IExternalObjectStreamWriter {
  readonly objectId: string;
  readonly conversationId: string;
  readonly objectType: "native-response" | "native-sse-log";

  private readonly contentType: string;
  private readonly convDir: string;
  private readonly tempPath: string;
  private readonly finalPath: string;
  private readonly tempMetaPath: string;
  private readonly finalMetaPath: string;
  private readonly hash = createHash("sha256");

  private fileHandle: Awaited<ReturnType<typeof open>> | null = null;
  private byteLength = 0;
  private finished = false;

  constructor(input: FileExternalObjectStreamWriterInput) {
    this.objectId = input.objectId ?? randomUUID();
    this.conversationId = input.conversationId;
    this.objectType = input.objectType;
    this.contentType = input.contentType;
    this.convDir = join(input.objectsDir, input.conversationId);
    const suffix = randomUUID().slice(0, 8);
    this.tempPath = join(this.convDir, `.${this.objectId}.${suffix}.tmp`);
    this.finalPath = join(this.convDir, this.objectId);
    this.tempMetaPath = join(this.convDir, `.${this.objectId}.${suffix}.meta.tmp`);
    this.finalMetaPath = join(this.convDir, `${this.objectId}.meta.json`);
  }

  private async ensureOpen(): Promise<Awaited<ReturnType<typeof open>>> {
    if (this.fileHandle) return this.fileHandle;
    await mkdir(this.convDir, { recursive: true });
    this.fileHandle = await open(this.tempPath, "wx");
    return this.fileHandle;
  }

  async write(chunk: Uint8Array): Promise<void> {
    if (this.finished) throw new Error("Stream archive writer is already closed");
    if (chunk.byteLength === 0) return;
    const handle = await this.ensureOpen();
    let offset = 0;
    while (offset < chunk.byteLength) {
      const { bytesWritten } = await handle.write(
        chunk,
        offset,
        chunk.byteLength - offset,
      );
      if (bytesWritten <= 0) {
        throw new Error("Short write to raw archive temp file");
      }
      offset += bytesWritten;
    }
    this.hash.update(chunk);
    this.byteLength += chunk.byteLength;
  }

  async commit(): Promise<ExternalObjectMeta> {
    if (this.finished) throw new Error("Stream archive writer is already closed");
    this.finished = true;

    const handle = await this.ensureOpen();
    await handle.sync();
    await handle.close();
    this.fileHandle = null;

    await rename(this.tempPath, this.finalPath);

    const meta: ExternalObjectMeta = {
      objectId: this.objectId,
      conversationId: this.conversationId,
      objectType: this.objectType,
      contentType: this.contentType,
      sha256: this.hash.digest("hex"),
      byteLength: this.byteLength,
      createdAt: new Date().toISOString(),
    };
    await writeFile(this.tempMetaPath, JSON.stringify(meta, null, 2), "utf8");
    await rename(this.tempMetaPath, this.finalMetaPath);
    return meta;
  }

  async abort(): Promise<void> {
    if (this.finished && !this.fileHandle) return;
    this.finished = true;
    if (this.fileHandle) {
      const handle = this.fileHandle;
      this.fileHandle = null;
      await handle.close().catch(() => undefined);
    }
    await rm(this.tempPath, { force: true }).catch(() => undefined);
    await rm(this.tempMetaPath, { force: true }).catch(() => undefined);
  }
}
