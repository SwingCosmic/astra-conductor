import { describe, expect, it } from "vitest";
import { formatNativeError } from "../../src/http/index.js";
import {
  AppError,
  protocolRegistry,
  readUpstreamStatus,
  UpstreamStatus,
} from "../../src/internal.js";

const openai = protocolRegistry.findNativeFamily("openai");
const anthropic = protocolRegistry.findNativeFamily("anthropic");
const secret = "fictional-upstream-key";

describe("upstream refusals", () => {
  it("keeps a known native type and a safe retry hint, never the body", async () => {
    const response = () =>
      Response.json(
        { error: { type: "rate_limit_error", message: secret } },
        { status: 429, headers: { "retry-after": "17" } },
      );
    const status = await readUpstreamStatus(response(), [secret], openai);
    expect(status).toMatchObject({
      status: 429,
      nativeType: "rate_limit_error",
      retryAfter: "17",
      code: "upstream",
    });
    expect(status.message).not.toContain(secret);
    expect(
      (await readUpstreamStatus(response(), [secret], undefined)).nativeType,
    ).toBeUndefined();
    const httpDate = Response.json(
      {},
      { status: 503, headers: { "retry-after": "Wed, 21 Oct 2026 07:28:00 GMT" } },
    );
    expect((await readUpstreamStatus(httpDate, [], openai)).retryAfter).toBe(
      "Wed, 21 Oct 2026 07:28:00 GMT",
    );
  });

  it("drops a type or hint that is unknown, malformed or carries a credential", async () => {
    const read = (body: unknown, headers: Record<string, string> = {}) =>
      readUpstreamStatus(Response.json(body, { status: 400, headers }), [secret], openai);
    expect(await read({ error: { type: "fictional_type", message: "x" } })).toMatchObject(
      {
        nativeType: undefined,
      },
    );
    expect(await read({ error: { type: "api_" + secret, message: "x" } })).toMatchObject({
      nativeType: undefined,
    });
    expect(
      await read({ error: { type: "api_error" } }, { "retry-after": "17" }),
    ).toMatchObject({
      nativeType: "api_error",
      retryAfter: "17",
    });
    for (const retryAfter of [
      "soon",
      "1234567890",
      "1e5",
      "17, 5",
      secret,
      "Wed, 21 Oct 2026 07:28:00 GMT extra",
    ]) {
      expect(
        (await read({}, { "retry-after": retryAfter })).retryAfter,
        retryAfter,
      ).toBeNull();
    }
  });

  it("reads no type from a body that is not bounded JSON and releases it", async () => {
    let cancelled = false;
    const stream = () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("not json at all"));
          },
          cancel() {
            cancelled = true;
          },
        }),
        { status: 500, headers: { "content-type": "text/html" } },
      );
    expect(await readUpstreamStatus(stream(), [], openai)).toMatchObject({
      status: 500,
      nativeType: undefined,
      retryAfter: null,
    });
    expect(cancelled).toBe(true);
    // More than 16 KiB is not parsed at all.
    const oversized = Response.json(
      { error: { type: "api_error", message: "x".repeat(17 * 1024) } },
      { status: 500 },
    );
    expect((await readUpstreamStatus(oversized, [], openai)).nativeType).toBeUndefined();
    const invalid = new Response("{not json", {
      status: 502,
      headers: { "content-type": "application/json" },
    });
    expect((await readUpstreamStatus(invalid, [], openai)).nativeType).toBeUndefined();
  });

  it("reports a first authentication refusal with the authentication code", async () => {
    expect(
      await readUpstreamStatus(new Response(null, { status: 401 }), [], anthropic),
    ).toMatchObject({
      status: 401,
      code: "authentication",
      nativeType: undefined,
      retryAfter: null,
    });
  });
});

describe("native error responses", () => {
  it("takes the shell of the entry family and the status of the public projection", async () => {
    const validation = formatNativeError(
      anthropic,
      new AppError("validation", "请求无效"),
    );
    expect(validation.status).toBe(400);
    expect(validation.headers.get("cache-control")).toBe("no-store");
    expect(await validation.json()).toEqual({
      type: "error",
      error: { type: "invalid_request_error", message: "请求无效" },
    });
    const missing = formatNativeError(openai, new AppError("not-found", "未知协议端点"));
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({
      error: { type: "not_found_error", message: "未知协议端点" },
    });
    // An unknown family still answers in the plain shell.
    const unknown = formatNativeError(undefined, new AppError("not-found", "未知协议族"));
    expect(await unknown.json()).toEqual({
      error: { type: "not_found_error", message: "未知协议族" },
    });
    const conflict = formatNativeError(openai, new AppError("conflict", "上下文已使用"));
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toEqual({
      error: { type: "invalid_request_error", message: "上下文已使用" },
    });
  });

  it("keeps the status, type and retry hint of a controlled upstream refusal", async () => {
    const limited = formatNativeError(
      anthropic,
      new UpstreamStatus(429, "17", "rate_limit_error"),
    );
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("17");
    expect(await limited.json()).toEqual({
      type: "error",
      error: { type: "rate_limit_error", message: "上游接口请求失败（HTTP 429）" },
    });
    const unavailable = formatNativeError(openai, new UpstreamStatus(503, null));
    expect(unavailable.status).toBe(503);
    expect(await unavailable.json()).toEqual({
      error: { type: "api_error", message: "上游接口请求失败（HTTP 503）" },
    });
    const unauthorized = formatNativeError(openai, new UpstreamStatus(401, null));
    expect(await unauthorized.json()).toEqual({
      error: { type: "authentication_error", message: "上游接口请求失败（HTTP 401）" },
    });
    // 304 has no entity.
    const notModified = formatNativeError(openai, new UpstreamStatus(304, null));
    expect(notModified.status).toBe(304);
    expect(await notModified.text()).toBe("");
  });

  it("reduces an unexpected failure to a safe internal error", async () => {
    const response = formatNativeError(openai, new TypeError(secret));
    expect(response.status).toBe(500);
    const text = await response.text();
    expect(text).not.toContain(secret);
    expect(JSON.parse(text)).toEqual({
      error: { type: "api_error", message: "操作未能完成" },
    });
  });
});
