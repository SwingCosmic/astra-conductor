import { describe, expect, it, vi } from "vitest";
import { approvedProxyBytes } from "../../src/internal.js";

const encoder = new TextEncoder();

function approved(
  parts: (string | Uint8Array)[],
  stream = true,
  secrets: string[] = ["secret-key-123"],
) {
  const reader = new ReadableStream<Uint8Array>({
    start(c) {
      for (const p of parts) {
        c.enqueue(typeof p === "string" ? encoder.encode(p) : p);
      }
      c.close();
    },
  }).getReader();
  return approvedProxyBytes(reader, stream, secrets, new AbortController().signal);
}

async function drainUntilError(stream: AsyncGenerator<Uint8Array>) {
  const emitted: Uint8Array[] = [];
  let error: unknown;
  try {
    for await (const chunk of stream) emitted.push(chunk);
  } catch (cause) {
    error = cause;
  }
  return { error, emitted: Buffer.concat(emitted).toString() };
}

describe("core native proxy response boundary", () => {
  it("forwards chat SSE without JSON decoding", async () => {
    const frame = 'data: {"data":[]}\n\n';
    const parse = vi.spyOn(JSON, "parse");
    try {
      const chat = await drainUntilError(approved([frame]));
      expect(parse).not.toHaveBeenCalled();
      expect(chat).toEqual({ error: undefined, emitted: frame });
    } finally {
      parse.mockRestore();
    }
  });

  it("blocks a plaintext secret spanning chunk boundaries before emitting affected bytes", async () => {
    const safePrefix =
      'data: {"choices":[{"delta":{"content":"safe-padding-0123456789"}}]}\n\n';
    const { error, emitted } = await drainUntilError(
      approved([
        safePrefix,
        'data: {"choices":[{"delta":{"content":"prefix-secr',
        'et-key-123"}}]}\n\n',
      ]),
    );
    expect(error).toBeInstanceOf(Error);
    expect(emitted).not.toContain("secr");
    expect(emitted).not.toContain("secret-key-123");
  });

  it("blocks JSON-escaped secrets in both non-streaming JSON and chunked SSE streams", async () => {
    const secretWithEscapes = 'sec"ret\\key-123';
    const escaped = JSON.stringify(secretWithEscapes).slice(1, -1);
    const jsonResult = await drainUntilError(
      approved(['{"extension":"' + escaped + '"}'], false, [secretWithEscapes]),
    );
    expect(jsonResult.error).toBeInstanceOf(Error);
    expect(jsonResult.emitted).toBe("");

    const safePrefix =
      'data: {"type":"response.output_text.delta","delta":"safe-0123456789"}\n\n';
    const splitPoint = Math.floor(escaped.length / 2);
    const sseResult = await drainUntilError(
      approved(
        [
          safePrefix,
          'data: {"type":"response.output_text.delta","delta":"' +
            escaped.slice(0, splitPoint),
          escaped.slice(splitPoint) + '"}\n\n',
        ],
        true,
        [secretWithEscapes],
      ),
    );
    expect(sseResult.error).toBeInstanceOf(Error);
    expect(sseResult.emitted).not.toContain(escaped.slice(0, splitPoint));
    expect(sseResult.emitted).not.toContain(escaped);
  });

  it("handles split UTF-8 multibyte characters and surrogate pairs safely", async () => {
    const emoji = "😀";
    const text = `data: {"delta":"你好${emoji}sec"}\n\n`;
    const raw = encoder.encode(text);
    const chunks: Uint8Array[] = [];
    for (let i = 0; i < raw.length; i += 2) {
      chunks.push(raw.subarray(i, i + 2));
    }
    const result = await drainUntilError(approved(chunks, true, ["secret-key-123"]));
    expect(result.error).toBeUndefined();
    expect(result.emitted).toBe(text);
  });

  it("rejects malformed JSON and responses exceeding the 8 MiB limit", async () => {
    const invalidJson = await drainUntilError(approved(["{broken"], false, []));
    expect(invalidJson.error).toMatchObject({ code: "upstream" });
    expect(invalidJson.emitted).toBe("");

    const oversized = await drainUntilError(
      approved([new Uint8Array(8 * 1024 * 1024 + 1)], true, []),
    );
    expect(oversized.error).toMatchObject({
      code: "upstream",
      message: "模型响应超过读取上限",
    });
  });

  it("blocks plaintext secrets in non-streaming JSON without emitting bytes", async () => {
    const result = await drainUntilError(
      approved(['{"content":"secret-key-123"}'], false),
    );
    expect(result.error).toBeInstanceOf(Error);
    expect(result.emitted).toBe("");
  });

  it("releases unmatched candidate prefixes, comments, multiline and unknown frames verbatim", async () => {
    const parts = [
      ": beat\r\n\r\n",
      'data: {"choices":[{"delta":{"content":"sec"}}]}\n\n',
      'data: {"choices":[\n',
      'data: {"delta":{"content":"tion"}}]}\n\n',
      "data: [DONE]\r\n\r\n",
    ];
    const result = await drainUntilError(approved(parts, true, ["secret-key-123"]));
    expect(result.error).toBeUndefined();
    expect(result.emitted).toBe(parts.join(""));
  });
});
