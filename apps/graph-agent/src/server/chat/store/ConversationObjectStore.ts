import { createHash, randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { mkdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import type { JsonValue } from "@astra-conductor/contract/graph-agent";
import type {
  ExternalObjectMeta,
  ExternalObjectType,
  IConversationObjectStore,
  WriteExternalObjectInput,
} from "../ports.js";
import {
  BoundedStreamObjectWriter,
  type ConversationObjectStreamWriter,
} from "./BoundedStreamObjectWriter.js";
import { ChatStoreError } from "./ChatStoreError.js";
import {
  assertSafeObjectId,
  computeDirectoryBytes,
  writeAtomicFile,
} from "./object-io.js";

export interface OpenStreamWriterInput {
  conversationId: string;
  objectType: "native-response" | "native-sse-log";
  contentType: string;
  objectId?: string;
  /** Maximum queued bytes before `write()` awaits disk drain (backpressure). Default: 512 KiB. */
  maxQueuedBytes?: number;
  /** Maximum queued chunks before `write()` awaits disk drain (backpressure). Default: 64. */
  maxQueuedChunks?: number;
}

/**
 * Per-conversation isolated external object store rooted at `<userDataDir>/objects`.
 * Every write uses a same-directory temp file + fsync + atomic rename BEFORE SQLite commit.
 */
export class ConversationObjectStore implements IConversationObjectStore {
  readonly objectsDir: string;

  constructor(objectsDir: string) {
    this.objectsDir = objectsDir;
  }

  conversationDir(conversationId: string): string {
    return path.join(
      this.objectsDir,
      assertSafeObjectId(conversationId, "conversationId"),
    );
  }

  objectPath(conversationId: string, objectId: string): string {
    return path.join(
      this.conversationDir(conversationId),
      assertSafeObjectId(objectId, "objectId"),
    );
  }

  metaPath(conversationId: string, objectId: string): string {
    return `${this.objectPath(conversationId, objectId)}.meta.json`;
  }

  async writeObject(input: WriteExternalObjectInput): Promise<ExternalObjectMeta> {
    const conversationId = assertSafeObjectId(input.conversationId, "conversationId");
    const objectId = assertSafeObjectId(input.objectId ?? randomUUID(), "objectId");
    const convDir = this.conversationDir(conversationId);
    const bytes =
      typeof input.data === "string"
        ? Buffer.from(input.data, "utf8")
        : Buffer.from(input.data);

    try {
      await mkdir(convDir, { recursive: true });
      await writeAtomicFile(path.join(convDir, objectId), bytes);

      const meta: ExternalObjectMeta = {
        objectId,
        conversationId,
        objectType: input.objectType,
        contentType: input.contentType,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        byteLength: bytes.byteLength,
        createdAt: new Date().toISOString(),
      };
      await writeAtomicFile(
        path.join(convDir, `${objectId}.meta.json`),
        Buffer.from(`${JSON.stringify(meta, null, 2)}\n`, "utf8"),
      );
      return meta;
    } catch (error) {
      if (error instanceof ChatStoreError) throw error;
      throw new ChatStoreError(
        "OBJECT_WRITE_FAILED",
        `写入外置对象失败 (${input.objectType}/${objectId})`,
        { cause: error },
      );
    }
  }

  async writeJsonObject(input: {
    conversationId: string;
    objectType: ExternalObjectType;
    value: JsonValue;
    objectId?: string;
    contentType?: string;
  }): Promise<ExternalObjectMeta> {
    return this.writeObject({
      conversationId: input.conversationId,
      objectType: input.objectType,
      contentType: input.contentType ?? "application/json; charset=utf-8",
      data: JSON.stringify(input.value),
      objectId: input.objectId,
    });
  }

  openStreamWriter(input: OpenStreamWriterInput): ConversationObjectStreamWriter {
    const conversationId = assertSafeObjectId(input.conversationId, "conversationId");
    const objectId = assertSafeObjectId(input.objectId ?? randomUUID(), "objectId");
    return new BoundedStreamObjectWriter(
      this.conversationDir(conversationId),
      conversationId,
      objectId,
      input.objectType,
      input.contentType,
      input.maxQueuedBytes,
      input.maxQueuedChunks,
    );
  }

  async readMeta(
    conversationId: string,
    objectId: string,
  ): Promise<ExternalObjectMeta | null> {
    try {
      const raw = await readFile(this.metaPath(conversationId, objectId), "utf8");
      return JSON.parse(raw) as ExternalObjectMeta;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw new ChatStoreError(
        "DATA_DIRECTORY_UNAVAILABLE",
        `读取外置对象元数据失败 (${conversationId}/${objectId})`,
        { cause: error },
      );
    }
  }

  async readObject(
    conversationId: string,
    objectId: string,
  ): Promise<{ meta: ExternalObjectMeta; data: Uint8Array } | null> {
    let data: Buffer;
    try {
      data = await readFile(this.objectPath(conversationId, objectId));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw new ChatStoreError(
        "DATA_DIRECTORY_UNAVAILABLE",
        `读取外置对象失败 (${conversationId}/${objectId})`,
        { cause: error },
      );
    }
    const meta = await this.readMeta(conversationId, objectId);
    return meta ? { meta, data } : null;
  }

  async readJsonObject<T = JsonValue>(
    conversationId: string,
    objectId: string,
  ): Promise<{ meta: ExternalObjectMeta; value: T } | null> {
    const obj = await this.readObject(conversationId, objectId);
    if (!obj) return null;
    try {
      return {
        meta: obj.meta,
        value: JSON.parse(Buffer.from(obj.data).toString("utf8")) as T,
      };
    } catch (error) {
      throw new ChatStoreError(
        "OBJECT_WRITE_FAILED",
        `外置 JSON 对象解析失败 (${conversationId}/${objectId})`,
        { cause: error },
      );
    }
  }

  async deleteConversationObjects(conversationId: string): Promise<number> {
    const dir = this.conversationDir(conversationId);
    const bytes = await computeDirectoryBytes(dir);
    await rm(dir, { recursive: true, force: true });
    return bytes;
  }

  deleteConversationObjectsSync(conversationId: string): void {
    rmSync(this.conversationDir(conversationId), { recursive: true, force: true });
  }
}
