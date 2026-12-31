import type { JsonValue } from "@astra-conductor/contract/graph-agent";
import {
  AppError,
  type ChatDecodeSummary,
  type ChatProtocolStreamDecoder,
  type DecodedNativeEvent,
} from "@astra-conductor/core/internal";
import type { BoundedRawArchiveWriter } from "./BoundedRawArchiveWriter.js";
import { WatchdogTimeoutError, type StreamWatchdogs } from "./watchdogs.js";

const MAX_SSE_FRAME_CHARS = 4 * 1024 * 1024;

export type SinglePumpTermination =
  | "clean"
  | "cancelled"
  | "watchdog-timeout"
  | "secret-blocked"
  | "stream-error";

export interface SinglePumpInput {
  body: ReadableStream<Uint8Array>;
  contentType: string;
  decoder: ChatProtocolStreamDecoder;
  archiveWriter: BoundedRawArchiveWriter | null;
  watchdogs: StreamWatchdogs;
  /** Server-owned abort signal (combines explicit stop, binding watch, and watchdog timeouts). */
  signal: AbortSignal;
  now?: () => number;
  onFirstByte?: (nowMs: number) => void;
  onEvents: (events: readonly DecodedNativeEvent[], nowMs: number) => void;
}

export interface SinglePumpResult {
  termination: SinglePumpTermination;
  summary: ChatDecodeSummary;
  error: unknown;
  firstByteAtMs: number | null;
  totalBytesRead: number;
}

/**
 * Incremental UTF-8 SSE frame parser supporting CRLF, LF, CR, comments (heartbeats),
 * and multi-line data fields. Heartbeats and empty blocks do NOT emit events.
 */
class SseFrameParser {
  private readonly textDecoder = new TextDecoder("utf-8");
  private buffer = "";
  private eventType = "message";
  private dataLines: string[] = [];
  private frameChars = 0;

  private processLine(
    line: string,
    emit: (eventType: string, data: string) => void,
  ): void {
    if (line === "") {
      if (this.dataLines.length > 0) {
        emit(this.eventType, this.dataLines.join("\n"));
      }
      this.eventType = "message";
      this.dataLines = [];
      this.frameChars = 0;
      return;
    }
    // Comment line (e.g. `: ping` heartbeat): ignored without disarming first-content watchdog.
    if (line.startsWith(":")) return;

    const colon = line.indexOf(":");
    const field = colon < 0 ? line : line.slice(0, colon);
    const value = colon < 0 ? "" : line.slice(colon + 1).replace(/^ /, "");
    if (field === "event") {
      this.eventType = value || "message";
    } else if (field === "data") {
      this.frameChars += value.length;
      if (this.frameChars > MAX_SSE_FRAME_CHARS) {
        throw new AppError("upstream", "上游事件流单帧超过大小限制");
      }
      this.dataLines.push(value);
    }
  }

  push(chunk: Uint8Array, emit: (eventType: string, data: string) => void): void {
    this.buffer += this.textDecoder.decode(chunk, { stream: true });
    this.drain(false, emit);
  }

  flush(emit: (eventType: string, data: string) => void): void {
    this.buffer += this.textDecoder.decode();
    this.drain(true, emit);
    if (this.buffer.length > 0) {
      this.processLine(this.buffer, emit);
      this.buffer = "";
    }
    if (this.dataLines.length > 0) {
      emit(this.eventType, this.dataLines.join("\n"));
      this.eventType = "message";
      this.dataLines = [];
      this.frameChars = 0;
    }
  }

  private drain(done: boolean, emit: (eventType: string, data: string) => void): void {
    let match: RegExpExecArray | null;
    while ((match = /\r\n|\r|\n/.exec(this.buffer))) {
      // A trailing CR may be the first byte of a CRLF split across chunks.
      if (!done && match[0] === "\r" && match.index === this.buffer.length - 1) {
        break;
      }
      this.processLine(this.buffer.slice(0, match.index), emit);
      this.buffer = this.buffer.slice(match.index + match[0].length);
    }
  }
}

export function isSecretGuardError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  if (error instanceof AppError) {
    return error.code === "upstream" && error.message.includes("无法安全转发模型响应");
  }
  const maybe = error as { code?: unknown; name?: unknown; message?: unknown };
  if (maybe.code === "secret-guard" || maybe.name === "SecretGuardError") {
    return true;
  }
  if (
    typeof maybe.message === "string" &&
    maybe.message.includes("无法安全转发模型响应")
  ) {
    return true;
  }
  return false;
}

async function readNextChunk(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal,
): Promise<ReadableStreamReadResult<Uint8Array>> {
  if (signal.aborted) {
    throw signal.reason ?? new DOMException("Aborted", "AbortError");
  }
  return new Promise<ReadableStreamReadResult<Uint8Array>>((resolve, reject) => {
    const onAbort = () => {
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    reader.read().then(
      result => {
        signal.removeEventListener("abort", onAbort);
        resolve(result);
      },
      err => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

function decodeMergedJsonChunks(
  chunks: readonly Uint8Array[],
  totalBytes: number,
): JsonValue {
  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const part of chunks) {
    merged.set(part, offset);
    offset += part.byteLength;
  }
  const text = new TextDecoder("utf-8").decode(merged).replace(/^\uFEFF/, "");
  return JSON.parse(text) as JsonValue;
}

function classifyPumpError(
  err: unknown,
  watchdogs: StreamWatchdogs,
  signal: AbortSignal,
): { termination: SinglePumpTermination; error: unknown } {
  if (err instanceof WatchdogTimeoutError || watchdogs.triggered !== null) {
    return { termination: "watchdog-timeout", error: watchdogs.triggered ?? err };
  }
  if (isSecretGuardError(err)) {
    return { termination: "secret-blocked", error: err };
  }
  if (signal.aborted) {
    return { termination: "cancelled", error: err };
  }
  return { termination: "stream-error", error: err };
}

/**
 * Single-pump upstream stream consumer (§4.3).
 *
 * - NEVER uses `ReadableStream.tee()`.
 * - Driven by a single async read loop under the server-owned `AbortSignal`.
 * - Streams raw safe bytes IN ORIGINAL ORDER BEFORE frame parsing into `BoundedRawArchiveWriter`.
 * - Feeds parsed SSE events or complete JSON body into the protocol decoder and forwards
 *   resulting `DecodedNativeEvent[]` to the caller's fan-out handler.
 */
export async function runSinglePump(input: SinglePumpInput): Promise<SinglePumpResult> {
  const now = input.now ?? Date.now;
  const isSse = input.contentType.toLowerCase().startsWith("text/event-stream");
  const reader = input.body.getReader();
  const sseParser = isSse ? new SseFrameParser() : null;
  const jsonChunks: Uint8Array[] = [];

  let firstByteAtMs: number | null = null;
  let totalBytesRead = 0;
  let termination: SinglePumpTermination = "clean";
  let caughtError: unknown = null;

  const emitSseEvent = (eventType: string, data: string) => {
    const events = input.decoder.pushSseEvent(eventType, data);
    if (events.length > 0) input.onEvents(events, now());
  };

  const handleChunk = async (value: Uint8Array): Promise<void> => {
    const ts = now();
    if (firstByteAtMs === null) {
      firstByteAtMs = ts;
      input.onFirstByte?.(ts);
    }
    totalBytesRead += value.byteLength;
    input.watchdogs.notifyRawBytes(value.byteLength);

    // Branch 2 FIRST: archive raw safe bytes verbatim BEFORE frame parsing.
    await input.archiveWriter?.write(value);

    if (sseParser) {
      sseParser.push(value, emitSseEvent);
      return;
    }
    const copy = new Uint8Array(value.byteLength);
    copy.set(value);
    jsonChunks.push(copy);
  };

  try {
    for (;;) {
      const { done, value } = await readNextChunk(reader, input.signal);
      if (value && value.byteLength > 0) {
        await handleChunk(value);
      }
      if (done) break;
    }

    if (sseParser) {
      sseParser.flush(emitSseEvent);
    } else if (jsonChunks.length > 0) {
      const parsed = decodeMergedJsonChunks(jsonChunks, totalBytesRead);
      const events = input.decoder.pushJsonResponse(parsed);
      if (events.length > 0) input.onEvents(events, now());
    }
  } catch (err) {
    const classified = classifyPumpError(err, input.watchdogs, input.signal);
    termination = classified.termination;
    caughtError = classified.error;
  } finally {
    input.watchdogs.dispose();
    if (termination !== "clean") {
      await reader.cancel().catch(() => undefined);
    }
    reader.releaseLock();
  }

  const finished = input.decoder.finish(termination !== "clean");
  if (finished.events.length > 0) {
    input.onEvents(finished.events, now());
  }

  return {
    termination,
    summary: finished.summary,
    error: caughtError,
    firstByteAtMs,
    totalBytesRead,
  };
}
