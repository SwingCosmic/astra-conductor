import { createServer } from "node:http";
import { once } from "node:events";
import { describe, expect, it, vi } from "vitest";
import {
  bindModelRoutes,
  createIdleTimer,
  createNativeBinding,
  createProtocolRegistry,
  protocolRegistry,
  readNativeChat,
  readUpstreamStatus,
  routeRevisionKey,
  transferNative,
  type Account,
  type ChatProtocol,
  type CredentialEnvelope,
  type NativeDispatch,
  type NativeFamily,
} from "../../src/internal.js";
import { recordingHttp } from "../helpers/recording-http.js";

function makeFixture(baseUrl: string) {
  const secret = "fictional-transfer-key";
  const [rawRoute] = bindModelRoutes(
    [{ protocol: "gemini-generate-content", baseUrl }],
    secret,
  );
  const route = { ...rawRoute, familyBindingRevision: "family-rev-1" };
  const account: Account = {
    id: "stall-account",
    provider: "compatible-api-key",
    offeringId: "compatible-api-key",
    authMethod: "api-key",
    displayName: "Stall",
    stableIdentity: "stall-account",
    maskedIdentifier: "***",
    enabled: true,
    credentialState: "available",
    publicMetadata: {
      [routeRevisionKey("gemini-generate-content")]: route.bindingRevision,
    },
    createdAt: "2026-01-01",
    updatedAt: "2026-01-01",
  };
  const envelope: CredentialEnvelope = {
    version: 1,
    accountId: account.id,
    authMethod: "api-key",
    provider: account.provider,
    expiresAt: null,
    secrets: { apiKey: secret },
    modelRoutes: [route],
  } as CredentialEnvelope;
  const dispatch: NativeDispatch = {
    binding: createNativeBinding(route),
    relativePath: "models/stall-model:generateContent",
    query: {},
    headers: {},
    upstreamModelId: "stall-model",
    method: "POST",
    contentType: "application/json",
    responseTypes: ["application/json"],
    bytes: new TextEncoder().encode(JSON.stringify({ contents: [] }))
      .buffer as ArrayBuffer,
  };
  return { account, envelope, route, dispatch, secret };
}

describe("core transferNative", () => {
  it("renews the idle deadline on activity and stops on cleanup", () => {
    vi.useFakeTimers();
    try {
      const timer = createIdleTimer(100);
      timer.armIdleTimer();
      vi.advanceTimersByTime(90);
      timer.armIdleTimer();
      vi.advanceTimersByTime(99);
      expect(timer.idleAbort.signal.aborted).toBe(false);
      vi.advanceTimersByTime(1);
      expect(timer.idleAbort.signal.reason).toMatchObject({ code: "network" });
      const cancelled = createIdleTimer(100);
      cancelled.armIdleTimer();
      cancelled.clearIdleTimer();
      vi.advanceTimersByTime(100);
      expect(cancelled.idleAbort.signal.aborted).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    [401, "authentication_error"],
    [429, "rate_limit_error"],
  ] as const)("filters secrets from %i responses", async (status, type) => {
    const family = protocolRegistry.findNativeFamily("openai");
    const response = () =>
      Response.json({ error: { type } }, { status, headers: { "retry-after": "123" } });
    expect(await readUpstreamStatus(response(), [], family)).toMatchObject({
      status,
      nativeType: type,
      retryAfter: "123",
    });
    expect(await readUpstreamStatus(response(), ["error", "23"], family)).toMatchObject({
      status,
      nativeType: undefined,
      retryAfter: null,
    });
  });

  it("aborts a stalled upstream on the idle deadline before forwarding any bytes", async () => {
    const stalls = [
      (response: import("node:http").ServerResponse) => {
        response.writeHead(200, { "content-type": "application/json" });
        response.write('{"candidates":[');
      },
      () => {},
    ];
    for (const stall of stalls) {
      const server = createServer((request, response) => {
        request.resume();
        stall(response);
      });
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      try {
        const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1beta`;
        const { account, envelope, route, dispatch } = makeFixture(baseUrl);
        let opened = false;
        const started = Date.now();
        await expect(
          transferNative(dispatch, {
            http: { fetch },
            account,
            envelope,
            route,
            idleTimeoutMs: 400,
            signal: new AbortController().signal,
            requestSignal: new AbortController().signal,
            check() {},
            open() {
              opened = true;
            },
            abort() {},
          }),
        ).rejects.toMatchObject({
          code: "network",
          message: "上游模型响应超时（长时间未收到数据）",
        });
        expect(Date.now() - started).toBeLessThan(5_000);
        expect(opened).toBe(false);
      } finally {
        server.closeAllConnections();
        server.close();
      }
    }
  }, 20_000);

  it("aborts SSE cleanly when check() revokes access mid-stream and works with a test endpoint double", async () => {
    const encoder = new TextEncoder();
    const { account, envelope, route, dispatch } = makeFixture(
      "https://stream.invalid/v1beta",
    );
    let revoked = false;
    let cancelCount = 0;
    let publishedResponse: Response | undefined;
    const { http } = recordingHttp(
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(encoder.encode('data: {"ok":1}\n\n'));
              controller.enqueue(encoder.encode('data: {"ok":2}\n\n'));
            },
            cancel() {
              cancelCount++;
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        ),
    );

    const abort = new AbortController();
    const run = transferNative(
      { ...dispatch, responseTypes: ["text/event-stream", "application/json"] },
      {
        http,
        account,
        envelope,
        route,
        signal: abort.signal,
        requestSignal: new AbortController().signal,
        check() {
          if (revoked) throw new Error("revoked");
        },
        open(response) {
          publishedResponse = response;
        },
        abort() {
          abort.abort();
        },
      },
    );

    await vi.waitFor(() => expect(publishedResponse).toBeDefined());
    const reader = publishedResponse!.body!.getReader();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toBe('data: {"ok":1}\n\n');
    revoked = true;
    await expect(reader.read()).rejects.toThrow();
    await expect(run).rejects.toThrow("revoked");
    expect(cancelCount).toBe(1);

    // Fictional endpoint double runs through readNativeChat -> transferNative with zero Core changes.
    const fictionalFamily: NativeFamily = {
      family: "openai",
      versionHeaders: () => ({}),
      readErrorType: () => undefined,
      formatError: detail => ({ error: detail }),
    };
    const fictionalChat: ChatProtocol = {
      protocol: "openai-chat",
      encode: () => ({ relativePath: "custom/chat", body: {}, headers: {}, query: {} }),
      parse: () => ({ model: "fictional", stream: false }),
      restore: body => body,
      validate() {},
      target: () => ({ relativePath: "custom/chat", query: {} }),
    };
    const testRegistry = createProtocolRegistry(
      [fictionalChat],
      [fictionalFamily],
      [...protocolRegistry.list("catalog").filter(c => c.family === "openai")],
    );
    const parsed = await readNativeChat(
      testRegistry.resolveNativeChat("openai-chat"),
      new Request("http://local/custom", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "fictional", messages: [] }),
      }),
      {},
      testRegistry,
    );
    expect(parsed.protocol).toBe("openai-chat");
  });
});
