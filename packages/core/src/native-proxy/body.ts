import { AppError } from "../errors.js";

export const maxResponseBytes = 8 * 1024 * 1024;
const encoder = new TextEncoder();
const unsafe = () => new AppError("upstream", "无法安全转发模型响应");

/**
 * Lightweight single-channel sliding-window text scanner for credential echo prevention.
 * Scans decoded UTF-8 text against both plaintext secrets and their JSON-escaped forms,
 * withholding at most `maxNeedleLen - 1` trailing characters across chunk boundaries.
 */
export class SecretGuard {
  private readonly needles: readonly string[];
  private readonly maxTailLen: number;
  private readonly decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  private pending = "";

  constructor(secrets: readonly string[]) {
    const needles: string[] = [];
    const seen = new Set<string>();
    for (const secret of secrets) {
      if (!secret) continue;
      for (const form of [secret, JSON.stringify(secret).slice(1, -1)]) {
        if (form && !seen.has(form)) {
          seen.add(form);
          needles.push(form);
        }
      }
    }
    this.needles = needles;
    this.maxTailLen = needles.length ? Math.max(...needles.map((n) => n.length)) - 1 : 0;
  }

  private assertSafe(text: string): void {
    for (const needle of this.needles) {
      if (text.includes(needle)) throw unsafe();
    }
  }

  private holdLength(text: string): number {
    const limit = Math.min(text.length, this.maxTailLen);
    for (let len = limit; len > 0; len--) {
      const suffix = text.slice(text.length - len);
      if (this.needles.some((needle) => needle.startsWith(suffix))) return len;
    }
    return 0;
  }

  push(bytes: Uint8Array): string {
    let decoded: string;
    try {
      decoded = this.decoder.decode(bytes, { stream: true });
    } catch {
      throw unsafe();
    }
    if (!decoded) return "";
    const combined = this.pending + decoded;
    this.assertSafe(combined);
    const hold = this.holdLength(combined);
    if (hold === 0) {
      this.pending = "";
      return combined;
    }
    let safeLen = combined.length - hold;
    if (
      safeLen > 0 &&
      combined.charCodeAt(safeLen - 1) >= 0xd800 &&
      combined.charCodeAt(safeLen - 1) <= 0xdbff
    ) {
      safeLen -= 1;
    }
    this.pending = combined.slice(safeLen);
    return combined.slice(0, safeLen);
  }

  flush(): string {
    let tail: string;
    try {
      tail = this.decoder.decode();
    } catch {
      throw unsafe();
    }
    const combined = this.pending + tail;
    this.pending = "";
    if (!combined) return "";
    this.assertSafe(combined);
    return combined;
  }
}

function decodeJson(text: string): void {
  try {
    JSON.parse(text);
  } catch {
    throw unsafe();
  }
}

/**
 * Scans upstream chat bytes through the sliding-window secret guard. JSON responses are
 * fully decoded and validated before yielding; SSE streams pass through without JSON parsing.
 */
export async function* approvedProxyBytes(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  stream: boolean,
  secrets: readonly string[],
  signal: AbortSignal,
): AsyncGenerator<Uint8Array> {
  const guard = new SecretGuard(secrets);
  const jsonParts: string[] = [];
  let total = 0;

  for (;;) {
    signal.throwIfAborted();
    const { done, value } = await reader.read();
    signal.throwIfAborted();
    if (value?.byteLength) {
      total += value.byteLength;
      if (total > maxResponseBytes) throw new AppError("upstream", "模型响应超过读取上限");
      const safe = guard.push(value);
      if (safe) {
        if (stream) yield encoder.encode(safe);
        else jsonParts.push(safe);
      }
    }
    if (done) break;
  }

  const tail = guard.flush();
  if (stream) {
    if (tail) yield encoder.encode(tail);
    return;
  }

  if (tail) jsonParts.push(tail);
  const fullText = jsonParts.join("");
  decodeJson(fullText.replace(/^\uFEFF/, ""));
  yield encoder.encode(fullText);
}

/** Preserve arbitrary binary bytes, withholding possible secret prefixes across chunk boundaries. */
export async function* approvedBinaryBytes(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  secrets: readonly string[],
  signal: AbortSignal,
) {
  const needles = secrets.filter(Boolean).map((s) => Buffer.from(s));
  const hold = Math.max(0, ...needles.map((n) => n.length - 1));
  let pending = Buffer.alloc(0),
    total = 0;
  for (;;) {
    signal.throwIfAborted();
    const part = await reader.read();
    signal.throwIfAborted();
    if (part.done) break;
    total += part.value.byteLength;
    if (total > maxResponseBytes) throw new AppError("upstream", "模型响应超过读取上限");
    const data = Buffer.concat([pending, part.value]);
    if (needles.some((n) => data.includes(n))) throw unsafe();
    const end = Math.max(0, data.length - hold);
    pending = Buffer.from(data.subarray(end));
    if (end) yield data.subarray(0, end);
  }
  if (pending.length) yield pending;
}
