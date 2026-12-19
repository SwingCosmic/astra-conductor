import { it, expect, vi } from "vitest";
import { createServer } from "node:http";
import { once } from "node:events";
import {
  bindModelRoutes,
  routeRevisionKey,
  type Account,
  type CredentialEnvelope,
} from "@astra-conductor/core/internal";
import {
  transferNative,
  createIdleTimer,
  mapUpstreamStatus,
} from "../../src/server/native-proxy/transfer.js";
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
  const response = () =>
    Response.json({ error: { type } }, { status, headers: { "retry-after": "123" } });
  expect(await mapUpstreamStatus(response(), [])).toMatchObject({
    status,
    nativeType: type,
    retryAfter: "123",
  });
  expect(await mapUpstreamStatus(response(), ["error", "23"])).toMatchObject({
    status,
    nativeType: undefined,
    retryAfter: null,
  });
});
it("aborts a stalled upstream on the idle deadline before forwarding any bytes", async () => {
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
    publicMetadata: {},
    createdAt: "2026-01-01",
    updatedAt: "2026-01-01",
  };
  const stalls = [
    // Headers arrive, then the JSON body stalls mid-document.
    (response: import("node:http").ServerResponse) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.write('{"candidates":[');
    },
    // Nothing arrives at all.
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
      const [route] = bindModelRoutes(
        [{ protocol: "gemini-generate-content", baseUrl }],
        "fictional-stall-key",
      );
      const envelope: CredentialEnvelope = {
        version: 1,
        accountId: account.id,
        authMethod: "api-key",
        provider: account.provider,
        expiresAt: null,
        secrets: { apiKey: "fictional-stall-key" },
        modelRoutes: [route],
      } as CredentialEnvelope;
      let opened = false;
      const started = Date.now();
      await expect(
        transferNative(
          {
            prepareId: "00000000-0000-4000-8000-000000000001",
            protocol: "gemini-generate-content",
            bytes: new ArrayBuffer(0),
            body: { contents: [] },
          },
          {
            http: { fetch },
            account: {
              ...account,
              publicMetadata: {
                [routeRevisionKey("gemini-generate-content")]: route.bindingRevision,
              },
            },
            envelope,
            route,
            url: new URL(baseUrl + "/models/stall-model:generateContent"),
            idleTimeoutMs: 400,
            signal: new AbortController().signal,
            requestSignal: new AbortController().signal,
            check() {},
            open() {
              opened = true;
            },
            abort() {},
          },
        ),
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
