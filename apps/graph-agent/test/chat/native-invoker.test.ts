import { describe, expect, it, vi } from "vitest";
import type { ModelRoute } from "@astra-conductor/contract/common";
import type {
  GraphModelSnapshot,
  NativeChatProtocol,
  PublicConnection,
} from "@astra-conductor/contract/graph-agent";
import {
  AppError,
  CredentialMutationGate,
  resolveModelRoutes,
  type Account,
  type CredentialEnvelope,
  type HttpPort,
  type ProviderOfferingModelPolicy,
  type RefreshCoordinator,
} from "@astra-conductor/core/internal";
import { GraphChatService } from "../../src/server/chat/service.js";
import { NativeProxyInvoker } from "../../src/server/chat/NativeProxyInvoker.js";
import type { PreparedNativeDispatchEvent } from "../../src/server/chat/ports.js";
import type { GraphModelService } from "../../src/server/models/service.js";
import {
  cipher,
  fictionalSecret,
  fixture,
  relay,
  temporaryDirectory,
} from "../helpers/graph-server.js";

async function readStreamText(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

describe("INativeProxyInvoker", () => {
  it("invokes onPreparedDispatch once with credential-free body and whitelisted metadata before sending on a localRoute, and tracks transport attempts", async () => {
    const order: string[] = [];
    const sentBodies: string[] = [];
    const graph = await fixture(await temporaryDirectory(), cipher(), {
      http: {
        fetch: async (_url, init) => {
          order.push("fetch");
          const headers = new Headers(init?.headers);
          expect(headers.get("authorization")).toBe("Bearer " + fictionalSecret);
          sentBodies.push(new TextDecoder().decode(init?.body as ArrayBuffer));
          return Response.json({
            choices: [{ index: 0, message: { content: "hello" }, finish_reason: "stop" }],
          });
        },
      },
    });
    const { connection } = await relay(
      graph.command,
      "Local Route Relay",
      "https://local-route.invalid/v1",
      "local-route",
    );
    const root = "/api/v1/graph-agent/models/";
    const snapshot = (await (await graph.app.request(root + "snapshot")).json())
      .value as GraphModelSnapshot;
    const bindingRevision = connection.routes[0]!.bindingRevision;
    const selection = {
      providerId: connection.providerId,
      accountId: connection.accountId,
      protocol: "openai-chat" as const,
      modelId: "local/model",
    };
    const registered = (
      await (
        await graph.command(root + "entries/edit", {
          selection,
          expectedBindingRevision: bindingRevision,
          expectedSettingsRevision: snapshot.settingsRevision,
          change: { operation: "upsert", displayName: "Local Model" },
        })
      ).json()
    ).value as GraphModelSnapshot;

    const invoker = new NativeProxyInvoker(graph.services.chat, graph.services.track);
    const dispatches: PreparedNativeDispatchEvent[] = [];
    const attempts: Array<"send" | "auth-refresh"> = [];

    const result = await invoker.invoke({
      protocol: "openai-chat",
      selection,
      expectedSettingsRevision: registered.settingsRevision,
      expectedBindingRevision: bindingRevision,
      nativeBody: {
        model: "local/model",
        messages: [
          { role: "system", content: "System instructions" },
          { role: "user", content: "Ping" },
        ],
        stream: false,
      },
      onPreparedDispatch: async dispatch => {
        order.push("onPreparedDispatch");
        dispatches.push(dispatch);
        // Mutating the copy passed to onPreparedDispatch must NOT alter bytes sent upstream.
        (dispatch.credentialFreeBody as Record<string, unknown>).tampered = true;
      },
      onTransportAttempt: event => {
        order.push(`attempt:${event}`);
        attempts.push(event);
      },
      signal: new AbortController().signal,
    });

    expect(result.httpStatus).toBe(200);
    expect(result.contentType).toBe("application/json");
    const responseText = await readStreamText(result.body);
    expect(JSON.parse(responseText)).toMatchObject({
      choices: [{ message: { content: "hello" } }],
    });

    expect(order).toEqual(["onPreparedDispatch", "attempt:send", "fetch"]);
    expect(attempts).toEqual(["send"]);
    expect(dispatches).toHaveLength(1);
    const captured = dispatches[0]!;
    expect(Object.keys(captured).sort()).toEqual([
      "bindingRevision",
      "credentialFreeBody",
      "offeringId",
      "promptSnapshotHash",
      "upstreamModelId",
    ]);
    expect(captured.upstreamModelId).toBe("local/model");
    expect(captured.bindingRevision).toBe(bindingRevision);
    expect(captured.promptSnapshotHash).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(captured)).not.toContain(fictionalSecret);
    expect(sentBodies).toHaveLength(1);
    expect(JSON.parse(sentBodies[0]!)).not.toHaveProperty("tampered");
  });

  it("supports credential-envelope-dependent routes (!localRoute) and records 1 onPreparedDispatch, 2 sends, and 1 auth-refresh on 401 single refresh retry", async () => {
    const initialToken = "oauth-initial-secret-token-111";
    const refreshedToken = "oauth-refreshed-secret-token-222";
    const dynamicBaseUrl = "https://tenant-from-envelope.invalid/v1";

    const account: Account = {
      id: "acc-oauth-1",
      provider: "custom-oauth",
      offeringId: "enterprise",
      authMethod: "oauth",
      stableIdentity: "oauth-1",
      displayName: "OAuth Account",
      maskedIdentifier: "o***1",
      enabled: true,
      credentialState: "available",
      publicMetadata: {},
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };

    const policy: ProviderOfferingModelPolicy = {
      offeringId: "enterprise",
      routeConfig: {
        mode: "fixed",
        allowedProtocols: ["openai-chat"],
        defaults: [{ protocol: "openai-chat", baseUrl: dynamicBaseUrl }],
      },
    };
    const makeEnv = (token: string): CredentialEnvelope => ({
      version: 1,
      accountId: account.id,
      provider: account.provider,
      authMethod: "oauth",
      secrets: { accessToken: token },
      expiresAt: null,
    });
    const envelopeRoute: ModelRoute = resolveModelRoutes(
      account,
      makeEnv(initialToken),
      undefined,
      policy,
    )[0]!;

    const modelsStub: Pick<
      GraphModelService,
      "readChatCall" | "watchCall" | "assertContext"
    > & { getSnapshot: GraphModelService["getSnapshot"] } = {
      assertContext: () => undefined,
      watchCall: () => () => undefined,
      getSnapshot: () =>
        ({
          stamp: { instanceId: "inst-1", scope: "graph-agent.models", revision: 1 },
          backend: { contextId: "ctx-1", selected: "private", active: "private" },
        }) as unknown as GraphModelSnapshot,
      readChatCall: () =>
        ({
          account,
          entry: {
            fields: {
              contextWindow: { value: 128000 },
              maxOutputTokens: { value: 4096 },
            },
            serverToolCalling: undefined,
          },
          policy,
          facts: { reasoningMode: "none" },
          catalogModels: [],
          // Credential-envelope-dependent route: localRoute is intentionally undefined!
          localRoute: undefined,
          selection: {
            providerId: account.provider,
            accountId: account.id,
            protocol: "openai-chat" as const,
            modelId: "env/model",
          },
          protocol: "openai-chat" as const,
          bindingRevision: envelopeRoute.bindingRevision,
          settingsRevision: "settings-1",
          modelId: "env/model",
          parameters: {
            contextWindow: null,
            maxOutputTokens: null,
            temperature: null,
            topP: null,
            thinkingEnabled: false,
            effort: null,
          },
          reasoningMode: "none" as const,
          validateParameters: () => undefined,
          check: () => undefined,
          source: undefined,
          route: (envelope: CredentialEnvelope) => {
            expect(envelope.secrets.accessToken).toBeTruthy();
            return resolveModelRoutes(account, envelope, undefined, policy)[0]!;
          },
        }) as unknown as ReturnType<GraphModelService["readChatCall"]>,
    };

    // Simulate RefreshCoordinator.withModelCredential 401 rotation
    let activeToken = initialToken;
    const credentialsStub: Pick<RefreshCoordinator, "withModelCredential"> = {
      async withModelCredential(_acc, operation, beforeRefresh, options) {
        beforeRefresh?.(makeEnv(activeToken));
        try {
          return await operation(makeEnv(activeToken));
        } catch (err) {
          if (
            err instanceof AppError &&
            err.code === "authentication" &&
            options?.retryOn?.(err)
          ) {
            activeToken = refreshedToken;
            return await operation(makeEnv(activeToken));
          }
          throw err;
        }
      },
    };

    const seenAuthHeaders: string[] = [];
    const seenBodies: string[] = [];
    const http: HttpPort = {
      async fetch(url, init) {
        expect(String(url)).toBe(`${dynamicBaseUrl}/chat/completions`);
        const auth = new Headers(init?.headers).get("authorization") ?? "";
        seenAuthHeaders.push(auth);
        seenBodies.push(new TextDecoder().decode(init?.body as ArrayBuffer));
        if (seenAuthHeaders.length === 1) {
          return new Response(
            JSON.stringify({ error: { type: "authentication_error" } }),
            {
              status: 401,
              headers: { "content-type": "application/json" },
            },
          );
        }
        return Response.json({
          choices: [
            { index: 0, message: { content: "recovered" }, finish_reason: "stop" },
          ],
        });
      },
    };

    const chatService = new GraphChatService(
      modelsStub,
      credentialsStub,
      http,
      new CredentialMutationGate(),
    );
    const invoker = new NativeProxyInvoker(chatService);
    const dispatches: PreparedNativeDispatchEvent[] = [];
    const transportEvents: Array<"send" | "auth-refresh"> = [];

    const result = await invoker.invoke({
      protocol: "openai-chat",
      selection: {
        providerId: account.provider,
        accountId: account.id,
        protocol: "openai-chat",
        modelId: "env/model",
      },
      expectedSettingsRevision: "settings-1",
      expectedBindingRevision: envelopeRoute.bindingRevision,
      nativeBody: {
        model: "env/model",
        messages: [{ role: "user", content: "retry me" }],
        stream: false,
      },
      onPreparedDispatch: dispatch => {
        dispatches.push(dispatch);
      },
      onTransportAttempt: event => {
        transportEvents.push(event);
      },
      signal: new AbortController().signal,
    });

    expect(result.httpStatus).toBe(200);
    expect(await readStreamText(result.body)).toContain("recovered");

    // Critical invariant: 1 logical call -> 1 onPreparedDispatch, 2 sends, 1 auth-refresh!
    expect(dispatches).toHaveLength(1);
    expect(transportEvents).toEqual(["send", "auth-refresh", "send"]);
    expect(seenAuthHeaders).toEqual([
      `Bearer ${initialToken}`,
      `Bearer ${refreshedToken}`,
    ]);
    expect(seenBodies[0]).toBe(seenBodies[1]);
    expect(JSON.stringify(dispatches[0])).not.toContain(initialToken);
    expect(JSON.stringify(dispatches[0])).not.toContain(refreshedToken);

    // Also verify failure path: 401 triggers auth-refresh, refresh throws -> ["send", "auth-refresh"] still recorded!
    const failingCredentials: Pick<RefreshCoordinator, "withModelCredential"> = {
      async withModelCredential(_acc, operation, beforeRefresh, options) {
        const env: CredentialEnvelope = {
          version: 1,
          accountId: account.id,
          provider: account.provider,
          authMethod: "oauth",
          secrets: { accessToken: initialToken },
          expiresAt: null,
          modelRoutes: [envelopeRoute],
        };
        beforeRefresh?.(env);
        try {
          return await operation(env);
        } catch (err) {
          if (
            err instanceof AppError &&
            err.code === "authentication" &&
            options?.retryOn?.(err)
          ) {
            throw new AppError("authentication", "刷新令牌失败");
          }
          throw err;
        }
      },
    };
    const always401Http: HttpPort = {
      async fetch() {
        return new Response(JSON.stringify({ error: { type: "authentication_error" } }), {
          status: 401,
          headers: { "content-type": "application/json" },
        });
      },
    };
    const failInvoker = new NativeProxyInvoker(
      new GraphChatService(
        modelsStub,
        failingCredentials,
        always401Http,
        new CredentialMutationGate(),
      ),
    );
    const failDispatches: PreparedNativeDispatchEvent[] = [];
    const failEvents: Array<"send" | "auth-refresh"> = [];
    await expect(
      failInvoker.invoke({
        protocol: "openai-chat",
        selection: {
          providerId: account.provider,
          accountId: account.id,
          protocol: "openai-chat",
          modelId: "env/model",
        },
        expectedSettingsRevision: "settings-1",
        expectedBindingRevision: envelopeRoute.bindingRevision,
        nativeBody: {
          model: "env/model",
          messages: [{ role: "user", content: "fail refresh" }],
          stream: false,
        },
        onPreparedDispatch: d => {
          failDispatches.push(d);
        },
        onTransportAttempt: e => {
          failEvents.push(e);
        },
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow("刷新令牌失败");
    expect(failDispatches).toHaveLength(1);
    expect(failEvents).toEqual(["send", "auth-refresh"]);
  });

  it("re-verifies abort and live binding after awaiting onPreparedDispatch before sending", async () => {
    let fetchCalled = 0;
    const graph = await fixture(await temporaryDirectory(), cipher(), {
      http: {
        fetch: async () => {
          fetchCalled++;
          return Response.json({ choices: [{ message: { content: "nope" } }] });
        },
      },
    });
    const { connection, editUrl } = await relay(
      graph.command,
      "Recheck Relay",
      "https://recheck.invalid/v1",
      "recheck",
    );
    const root = "/api/v1/graph-agent/models/";
    const snapshot = (await (await graph.app.request(root + "snapshot")).json())
      .value as GraphModelSnapshot;
    const bindingRevision = connection.routes[0]!.bindingRevision;
    const selection = {
      providerId: connection.providerId,
      accountId: connection.accountId,
      protocol: "openai-chat" as const,
      modelId: "recheck/model",
    };
    const registered = (
      await (
        await graph.command(root + "entries/edit", {
          selection,
          expectedBindingRevision: bindingRevision,
          expectedSettingsRevision: snapshot.settingsRevision,
          change: { operation: "upsert", displayName: "Recheck Model" },
        })
      ).json()
    ).value as GraphModelSnapshot;

    const invoker = new NativeProxyInvoker(graph.services.chat, graph.services.track);

    // 1. Abort during async onPreparedDispatch -> must NOT send!
    const abortCtrl = new AbortController();
    const abortAttempts: string[] = [];
    await expect(
      invoker.invoke({
        protocol: "openai-chat",
        selection,
        expectedSettingsRevision: registered.settingsRevision,
        expectedBindingRevision: bindingRevision,
        nativeBody: {
          model: "recheck/model",
          messages: [{ role: "user", content: "abort me" }],
          stream: false,
        },
        onPreparedDispatch: async () => {
          abortCtrl.abort(new AppError("network", "cancelled before send"));
        },
        onTransportAttempt: event => abortAttempts.push(event),
        signal: abortCtrl.signal,
      }),
    ).rejects.toThrow();
    expect(fetchCalled).toBe(0);
    expect(abortAttempts).toEqual([]);

    // 2. Binding changes during async onPreparedDispatch -> must NOT send!
    const staleAttempts: string[] = [];
    await expect(
      invoker.invoke({
        protocol: "openai-chat",
        selection,
        expectedSettingsRevision: registered.settingsRevision,
        expectedBindingRevision: bindingRevision,
        nativeBody: {
          model: "recheck/model",
          messages: [{ role: "user", content: "stale me" }],
          stream: false,
        },
        onPreparedDispatch: async () => {
          const edited = await editUrl("https://changed.invalid/v1");
          expect(edited.status).toBe(200);
        },
        onTransportAttempt: event => staleAttempts.push(event),
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow();
    expect(fetchCalled).toBe(0);
    expect(staleAttempts).toEqual([]);
  });

  it("blocks credential echo via SecretGuard on both JSON and SSE responses, and routes Gemini streaming path cleanly", async () => {
    let mode: "json-echo" | "sse-echo" | "gemini-sse" = "json-echo";
    const urls: string[] = [];
    const graph = await fixture(await temporaryDirectory(), cipher(), {
      http: {
        fetch: async url => {
          urls.push(String(url));
          if (mode === "json-echo") {
            return Response.json({
              choices: [{ message: { content: `leak: ${fictionalSecret}` } }],
            });
          }
          if (mode === "sse-echo") {
            const encoder = new TextEncoder();
            return new Response(
              new ReadableStream<Uint8Array>({
                start(controller) {
                  controller.enqueue(
                    encoder.encode(
                      `data: {"choices":[{"delta":{"content":"safe "}}]}\n\n`,
                    ),
                  );
                  controller.enqueue(
                    encoder.encode(
                      `data: {"choices":[{"delta":{"content":"${fictionalSecret}"}}]}\n\n`,
                    ),
                  );
                  controller.close();
                },
              }),
              { headers: { "content-type": "text/event-stream" } },
            );
          }
          return new Response(
            `data: ${JSON.stringify({
              candidates: [
                { index: 0, content: { parts: [{ text: "ok" }] }, finishReason: "STOP" },
              ],
            })}\n\n`,
            { headers: { "content-type": "text/event-stream" } },
          );
        },
      },
    });

    const prov = (
      await (
        await graph.command("/api/v1/graph-agent/custom-providers/create", {
          operationId: "guard-prov",
          name: "Guard",
          icon: null,
          offerings: [
            {
              name: "Site",
              offeringId: "site",
              routes: [
                { protocol: "openai-chat", baseUrl: "https://guard.invalid/v1" },
                {
                  protocol: "gemini-generate-content",
                  baseUrl: "https://guard.invalid/v1beta",
                },
              ],
            },
          ],
        })
      ).json()
    ).value as { providerId: string };
    const account = (
      await (
        await graph.command("/api/v1/accounts/connections/create", {
          providerId: prov.providerId,
          offeringId: "site",
          operationId: "guard-key",
          displayName: "Key",
          apiKey: fictionalSecret,
        })
      ).json()
    ).value as PublicConnection;
    const root = "/api/v1/graph-agent/models/";
    const snap = (await (await graph.app.request(root + "snapshot")).json())
      .value as GraphModelSnapshot;
    const registered = (
      await (
        await graph.command(root + "entries/edit", {
          expectedSettingsRevision: snap.settingsRevision,
          selection: {
            providerId: prov.providerId,
            accountId: account.accountId,
            modelId: "guard/model",
          },
          endpointSelection: {
            endpoints: ["openai-chat", "gemini-generate-content"] as NativeChatProtocol[],
          },
          change: {
            operation: "upsert",
            displayName: "Guard Model",
            modelType: "text-llm",
          },
        })
      ).json()
    ).value as GraphModelSnapshot;

    const invoker = new NativeProxyInvoker(graph.services.chat, graph.services.track);
    const chatRev = account.routes.find(
      r => r.protocol === "openai-chat",
    )!.bindingRevision;
    const geminiRev = account.routes.find(
      r => r.protocol === "gemini-generate-content",
    )!.bindingRevision;

    // 1. JSON echo blocked before response is opened
    mode = "json-echo";
    await expect(
      invoker.invoke({
        protocol: "openai-chat",
        selection: {
          providerId: prov.providerId,
          accountId: account.accountId,
          protocol: "openai-chat",
          modelId: "guard/model",
        },
        expectedSettingsRevision: registered.settingsRevision,
        expectedBindingRevision: chatRev,
        nativeBody: {
          model: "guard/model",
          messages: [{ role: "user", content: "hi" }],
          stream: false,
        },
        onPreparedDispatch: vi.fn(),
        onTransportAttempt: vi.fn(),
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow("无法安全转发模型响应");

    // 2. SSE echo blocked mid-stream without leaking secret bytes
    mode = "sse-echo";
    const sseRes = await invoker.invoke({
      protocol: "openai-chat",
      selection: {
        providerId: prov.providerId,
        accountId: account.accountId,
        protocol: "openai-chat",
        modelId: "guard/model",
      },
      expectedSettingsRevision: registered.settingsRevision,
      expectedBindingRevision: chatRev,
      nativeBody: {
        model: "guard/model",
        messages: [{ role: "user", content: "hi" }],
        stream: true,
      },
      onPreparedDispatch: vi.fn(),
      onTransportAttempt: vi.fn(),
      signal: new AbortController().signal,
    });
    const collected: string[] = [];
    const reader = sseRes.body.getReader();
    await expect(
      (async () => {
        for (;;) {
          const part = await reader.read();
          if (part.done) break;
          collected.push(new TextDecoder().decode(part.value));
        }
      })(),
    ).rejects.toThrow();
    expect(collected.join("")).not.toContain(fictionalSecret);

    // 3. Gemini streaming action routed to :streamGenerateContent?alt=sse with no `stream` in body
    mode = "gemini-sse";
    const geminiDispatches: PreparedNativeDispatchEvent[] = [];
    const gemRes = await invoker.invoke({
      protocol: "gemini-generate-content",
      selection: {
        providerId: prov.providerId,
        accountId: account.accountId,
        protocol: "gemini-generate-content",
        modelId: "guard/model",
      },
      expectedSettingsRevision: registered.settingsRevision,
      expectedBindingRevision: geminiRev,
      nativeBody: {
        contents: [{ role: "user", parts: [{ text: "hello" }] }],
      },
      stream: true,
      onPreparedDispatch: dispatch => {
        geminiDispatches.push(dispatch);
      },
      onTransportAttempt: vi.fn(),
      signal: new AbortController().signal,
    });
    expect(gemRes.httpStatus).toBe(200);
    expect(await readStreamText(gemRes.body)).toContain('"ok"');
    expect(urls.at(-1)).toBe(
      "https://guard.invalid/v1beta/models/guard%2Fmodel:streamGenerateContent?alt=sse",
    );
    expect(geminiDispatches).toHaveLength(1);
    expect(geminiDispatches[0]!.credentialFreeBody).not.toHaveProperty("stream");
  });
});
