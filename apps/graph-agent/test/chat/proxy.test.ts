import { describe, expect, it, vi } from "vitest";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { once } from "node:events";
import { serve } from "@hono/node-server";
import path from "node:path";
import {
  chatPath,
  type GraphModelSnapshot,
  type PrepareChatResult,
  type PublicConnection,
} from "@astra-conductor/contract/graph-agent";

import {
  fictionalSecret,
  temporaryDirectory,
  cipher,
  fixture,
  relay,
  prepareChat,
} from "../helpers/graph-server.js";

describe("GraphAgent single-turn chat route", () => {
  it("streams across both loopback HTTP connections and cancels the upstream socket on disconnect", async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    let closed!: () => void;
    const upstreamClosed = new Promise<void>(resolve => {
      closed = resolve;
    });
    let drains = 0;
    const first = 'data: {"choices":[{"delta":{"content":"first"}}]}\n\n';
    const large =
      'data: {"choices":[{"delta":{"content":"' + "a".repeat(128 * 1024) + '"}}]}\n\n';
    const upstream = createServer(async (request, response) => {
      expect(request.headers.authorization).toBe("Bearer " + fictionalSecret);
      request.resume();
      response.on("close", closed);
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      response.write(first);
      await gate;
      for (let i = 0; i < 4 && !response.destroyed; i++) {
        if (!response.write(large)) {
          drains++;
          await once(response, "drain");
        }
      }
      // Keep the response open until the downstream client disconnects.
    });
    upstream.listen(0, "127.0.0.1");
    await once(upstream, "listening");
    const port = (upstream.address() as { port: number }).port;
    const graph = await fixture(await temporaryDirectory(), cipher(), {
      http: { fetch },
    });
    const host = serve({
      port: 0,
      hostname: "127.0.0.1",
      overrideGlobalObjects: false,
      fetch: graph.app.fetch,
    });
    await once(host, "listening");
    try {
      const { connection } = await relay(
        graph.command,
        "TCP",
        "http://127.0.0.1:" + port + "/v1",
        "tcp-proxy",
      );
      const root = "/api/v1/graph-agent/models/";
      const snapshot = (await (await graph.app.request(root + "snapshot")).json()).value;
      const selection = {
        providerId: connection.providerId,
        accountId: connection.accountId,
        protocol: "openai-chat",
        modelId: "tcp/model",
      };
      const binding = { expectedBindingRevision: connection.routes[0].bindingRevision };
      const registered = (
        await (
          await graph.command(root + "entries/edit", {
            selection,
            ...binding,
            expectedSettingsRevision: snapshot.settingsRevision,
            change: { operation: "upsert", displayName: "TCP model" },
          })
        ).json()
      ).value;
      const prepared = await prepareChat(graph.command, {
        selection,
        ...binding,
        expectedSettingsRevision: registered.settingsRevision,
      });
      const cancel = new AbortController();
      const response = await fetch(
        "http://127.0.0.1:" +
          (host.address() as { port: number }).port +
          "/api/v1/graph-agent/proxy/openai/v1/chat/completions",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-GraphAgent-Prepare-Id": prepared.prepareId!,
          },
          body: JSON.stringify({
            model: "tcp/model",
            messages: [{ role: "user", content: "hello" }],
            stream: true,
          }),
          signal: cancel.signal,
        },
      );
      expect(response.status).toBe(200);
      const reader = response.body!.getReader();
      expect(new TextDecoder().decode((await reader.read()).value)).toBe(first);
      release();
      let received = 0;
      while (received < large.length * 4) {
        const part = await reader.read();
        expect(part.done).toBe(false);
        received += part.value!.byteLength;
      }
      expect(drains).toBeGreaterThan(0);
      expect(received).toBe(large.length * 4);
      cancel.abort();
      await upstreamClosed;
    } finally {
      release();
      host.close();
      upstream.closeAllConnections();
      upstream.close();
    }
  });
  it.each([
    ["openai-chat", "openai", "chat/completions"],
    ["openai-responses", "openai", "responses"],
    ["anthropic-messages", "anthropic", "messages"],
  ] as const)(
    "proxies %s native bytes, consumes the first frame before EOF and cancels a closed result",
    async (routeId, family, path) => {
      let incoming!: ReadableStreamDefaultController<Uint8Array>;
      let stopped = false;
      let sent = 0;
      let status = 200;
      let jsonAnswer = "";
      const bytes = new TextEncoder();
      const body =
        routeId === "openai-responses"
          ? '{ "model": "native/model", "input": [{"role":"user","content":"你好"}], "stream": true, "ext":[{"x":5}] }'
          : '{ "model": "native/model", "messages": [{"role":"user","content":"你好"}], "stream": true, "ext":[{"x":5}] }';
      const directory =
        family === "openai"
          ? '{"object":"list","data":[{"id":"e"}]}'
          : '{"data":[],"first_id":null,"last_id":null,"has_more":false}';
      const graph = await fixture(await temporaryDirectory(), cipher(), {
        http: {
          fetch: async (url, init) => {
            ++sent;
            expect(init?.redirect).toBe("manual");
            const headers = new Headers(init?.headers);
            expect(headers.has("x-graphagent-context-id") || headers.has("cookie")).toBe(
              false,
            );
            if (family === "openai")
              expect(headers.get("Authorization")).toBe("Bearer " + fictionalSecret);
            else {
              expect(headers.get("x-api-key")).toBe(fictionalSecret);
              expect(headers.get("anthropic-version")).toBe("2023-06-01");
            }
            if (String(url) === "https://proxy-fixture.invalid/tenant/v1/models?limit=5")
              return new Response(directory, {
                headers: { "content-type": "application/json" },
              });
            expect(String(url)).toBe("https://proxy-fixture.invalid/tenant/v1/" + path);
            expect(new TextDecoder().decode(init?.body as ArrayBuffer)).toBe(body);
            if (status !== 200)
              return new Response(fictionalSecret, {
                status,
                headers: { "retry-after": "17" },
              });
            if (jsonAnswer)
              return new Response(jsonAnswer, {
                headers: { "content-type": "application/json; charset=utf-8" },
              });
            return new Response(
              new ReadableStream({
                start(c) {
                  incoming = c;
                },
                cancel() {
                  stopped = true;
                },
              }),
              {
                headers: {
                  "content-type": "text/event-stream",
                  "set-cookie": "never=exposed",
                },
              },
            );
          },
        },
      });
      const prov = (
        await (
          await graph.command("/api/v1/graph-agent/custom-providers/create", {
            operationId: "native-test",
            name: "Native",
            icon: null,
            offerings: [
              {
                name: "Site",
                offeringId: "site",
                routes: [
                  {
                    protocol: routeId,
                    baseUrl: "https://proxy-fixture.invalid/tenant/v1",
                  },
                ],
              },
            ],
          })
        ).json()
      ).value;
      const account = (
        await (
          await graph.command("/api/v1/accounts/connections/create", {
            providerId: prov.providerId,
            offeringId: "site",
            operationId: "native-key",
            displayName: "Key",
            apiKey: fictionalSecret,
          })
        ).json()
      ).value as PublicConnection;
      const models = "/api/v1/graph-agent/models/";
      const snapshot = (await (await graph.app.request(models + "snapshot")).json())
        .value as GraphModelSnapshot;
      const h = new Headers({
        "X-GraphAgent-Instance-Id": snapshot.stamp.instanceId,
        "X-GraphAgent-Context-Id": snapshot.backend.contextId,
        "X-GraphAgent-Account-Id": account.accountId,
        "X-GraphAgent-Family-Binding-Revision": account.routes[0].familyBindingRevision!,
        Authorization: "client-credential",
        Cookie: "untrusted=cookie",
      });
      const base = "/api/v1/graph-agent/proxy/" + family + "/v1/";
      expect(
        (await graph.app.request(base + "models?limit=5", { headers: h })).status,
      ).toBe(404);
      expect(sent).toBe(0);
      const selection = {
        accountId: account.accountId,
        providerId: prov.providerId,
        modelId: "native/model",
        protocol: routeId,
      };
      const binding = { expectedBindingRevision: account.routes[0].bindingRevision };
      const registered = (
        await (
          await graph.command(models + "entries/edit", {
            selection,
            ...binding,
            expectedSettingsRevision: snapshot.settingsRevision,
            change: { operation: "upsert", displayName: "Native" },
          })
        ).json()
      ).value;
      const nextPrepareId = async () =>
        (
          await prepareChat(graph.command, {
            selection,
            ...binding,
            expectedSettingsRevision: registered.settingsRevision,
          })
        ).prepareId!;
      const post = async (payload = body, prepareId?: string) => {
        const id = prepareId ?? (await nextPrepareId());
        return graph.app.request(base + path, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "X-GraphAgent-Prepare-Id": id,
          },
          body: payload,
        });
      };
      expect((await post(body.replace("native/model", "other"))).status).toBe(400);
      expect((await post(body, "00000000-0000-4000-8000-000000000000")).status).toBe(409);
      if (family === "openai") {
        const wrong = await graph.app.request(
          "/api/v1/graph-agent/proxy/anthropic/v1/messages",
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "X-GraphAgent-Prepare-Id": await nextPrepareId(),
            },
            body: JSON.stringify({ model: "native/model", messages: [] }),
          },
        );
        expect(wrong.status).toBe(409);
        expect((await wrong.json()).type).toBe("error");
      }
      expect(sent).toBe(0);
      const streamAbort = new AbortController();
      const streamPrepareId = await nextPrepareId();
      const response = await graph.app.request(base + path, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "X-GraphAgent-Prepare-Id": streamPrepareId,
        },
        body,
        signal: streamAbort.signal,
      });
      expect(response.headers.get("set-cookie")).toBeNull();
      expect(response.status).toBe(200);
      // prepareId is single-use: replaying it must be rejected
      expect((await post(body, streamPrepareId)).status).toBe(409);
      const first =
        'event: extension\r\ndata: {"value":"你好","nested":{ "x":42 }}\r\n\r\n';
      const reader = response.body!.getReader();
      const raw = bytes.encode(first);
      for (const byte of raw) incoming.enqueue(Uint8Array.of(byte));
      const chunks: Uint8Array[] = [];
      let receivedBytes = 0;
      while (receivedBytes < raw.length) {
        const part = await reader.read();
        expect(part.done).toBe(false);
        chunks.push(part.value!);
        receivedBytes += part.value!.byteLength;
      }
      expect(Uint8Array.from(Buffer.concat(chunks))).toEqual(raw);
      streamAbort.abort();
      await vi.waitFor(() => expect(stopped).toBe(true));
      const result = await post();
      const payload = { ok: true };
      const event =
        routeId === "openai-responses"
          ? { type: "response.completed", response: payload }
          : routeId === "anthropic-messages"
            ? { type: "message_delta", ...payload }
            : { choices: [], ...payload };
      const frame = "data: " + JSON.stringify(event) + "\n\n";
      incoming.enqueue(bytes.encode(frame + frame));
      incoming.close();
      expect(await result.text()).toBe(frame + frame);
      jsonAnswer = JSON.stringify({ unknown: { nested: "你好" } }, null, 2);
      const json = await post();
      expect(await json.text()).toBe(jsonAnswer);
      jsonAnswer = JSON.stringify({ unknown: fictionalSecret });
      const blocked = await post();
      expect(blocked.status).toBe(502);
      expect(await blocked.text()).not.toContain(fictionalSecret);
      status = 429;
      const denied = await post();
      expect(denied.status).toBe(429);
      expect(denied.headers.get("retry-after")).toBe("17");
      const nativeError = await denied.json();
      expect(nativeError.error.type).toBe("rate_limit_error");
      expect(nativeError.type).toBe(family === "anthropic" ? "error" : undefined);
      expect(JSON.stringify(nativeError)).not.toContain(fictionalSecret);
      expect((await post(" ".repeat(4 * 1024 * 1024 + 1))).status).toBe(400);
      expect(sent).toBe(5);
    },
  );
  it("uses the saved binding, validates chat prepare and cancels in-flight native calls when the binding changes", async () => {
    const directory = await temporaryDirectory();
    const delivered: unknown[] = [];
    let inFlightSignal: AbortSignal | null = null;
    let started!: () => void;
    let release!: () => void;
    const waiting = new Promise<void>(resolve => (started = resolve));
    const upstreamGate = new Promise<void>(resolve => (release = resolve));
    const { command, app } = await fixture(directory, cipher(), {
      http: {
        fetch: async (url, init) => {
          expect(String(url)).toBe("https://relay.example/prefix/v1/chat/completions");
          expect(new Headers(init?.headers).get("authorization")).toBe(
            "Bearer " + fictionalSecret,
          );
          const body = JSON.parse(
            typeof init?.body === "string"
              ? init.body
              : new TextDecoder().decode(init?.body as BufferSource),
          );
          delivered.push(body.messages);
          if (delivered.length === 2) {
            inFlightSignal = init!.signal!;
            started();
            await upstreamGate;
          }
          return Response.json({
            choices: [{ message: { content: "fictional answer from the gateway" } }],
          });
        },
      },
    });
    const { connection, editUrl } = await relay(
      command,
      "Isolated relay",
      "https://relay.example/prefix/v1",
      "isolated-relay",
    );
    const root = "/api/v1/graph-agent/models/";
    const snapshot = (await (await app.request(root + "snapshot")).json())
      .value as GraphModelSnapshot;
    const expectedBindingRevision = connection.routes[0].bindingRevision;
    const selection = {
      accountId: connection.accountId,
      providerId: connection.providerId,
      protocol: "openai-chat",
      modelId: "custom/deployment",
    };
    const registered = (
      await (
        await command(root + "entries/edit", {
          selection,
          expectedBindingRevision,
          expectedSettingsRevision: snapshot.settingsRevision,
          change: { operation: "upsert", displayName: "Deployment" },
        })
      ).json()
    ).value as GraphModelSnapshot;
    const input = {
      selection,
      expectedSettingsRevision: registered.settingsRevision,
      expectedBindingRevision,
    };
    expect(
      (
        await command(chatPath + "/prepare", {
          ...input,
          expectedBindingRevision: "changed",
        })
      ).status,
    ).toBe(409);
    expect(
      (await command(chatPath + "/prepare", { ...input, prompt: "hello" })).status,
    ).toBe(400);
    expect(delivered).toHaveLength(0);
    const send = async (prepared: PrepareChatResult) =>
      app.request("/api/v1/graph-agent/proxy/openai/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-GraphAgent-Prepare-Id": prepared.prepareId!,
        },
        body: JSON.stringify(prepared.body),
      });
    const completed = await send(await prepareChat(command, input));
    expect(completed.status).toBe(200);

    const pending = send(await prepareChat(command, input));
    try {
      await waiting;
      const changed = await editUrl("https://new.example/v1");
      expect(changed.status).toBe(200);
      expect(inFlightSignal).toHaveProperty("aborted", true);
    } finally {
      release();
    }
    expect((await pending).status).toBe(409);
    expect(delivered).toMatchObject([
      [
        { role: "system", content: expect.stringContaining("GraphAgent Chat mode") },
        { role: "user", content: "Hello from GraphAgent." },
      ],
      [
        { role: "system", content: expect.stringContaining("GraphAgent Chat mode") },
        { role: "user", content: "Hello from GraphAgent." },
      ],
    ]);
    const database = await readFile(
      path.join(directory, "private-business.json"),
      "utf8",
    );
    for (const content of [
      fictionalSecret,
      "Hello from GraphAgent.",
      "fictional answer from the gateway",
    ]) {
      expect(database).not.toContain(content);
    }
  });
});

describe("OpenRouter native chat", () => {
  it("returns the native answer without a follow-up generation request", async () => {
    const urls: string[] = [];
    const graph = await fixture(await temporaryDirectory(), cipher(), {
      http: {
        fetch: async (url, init) => {
          const u = new URL(String(url));
          urls.push(u.pathname);
          expect(new Headers(init?.headers).get("authorization")).toBe(
            "Bearer " + fictionalSecret,
          );
          return Response.json({
            id: "gen-sample1",
            choices: [{ message: { content: "done" } }],
            usage: { prompt_tokens: 1, completion_tokens: 2 },
          });
        },
      },
    });
    const { connection } = await relay(
      graph.command,
      "router",
      "https://openrouter.ai/api/v1",
      "router",
    );
    const root = "/api/v1/graph-agent/models/";
    const selection = {
      providerId: connection.providerId,
      accountId: connection.accountId,
      protocol: "openai-chat",
      modelId: "some-model",
    };
    const bind = {
      selection,
      expectedBindingRevision: connection.routes[0].bindingRevision,
    };
    const get = async () =>
      (await (await graph.app.request(root + "snapshot")).json()).value.settingsRevision;
    await graph.command(root + "entries/edit", {
      ...bind,
      expectedSettingsRevision: await get(),
      change: { operation: "upsert", displayName: "some-model" },
    });
    const rateCard = {
      rateCardId: "sample",
      revision: "one",
      currency: "USD",
      chargeLines: [
        {
          lineId: "req",
          meter: "requests",
          amount: "0.02",
          per: { quantity: 1, unit: "request" },
        },
      ],
      overrides: [],
      entitlements: [],
    };
    await graph.command(root + "draft/save", {
      ...bind,
      expectedSettingsRevision: await get(),
      scope: "account",
      changes: [],
      priceChanges: [],
      parameterChanges: [],
      rateCard,
    });
    const prepared = await prepareChat(graph.command, {
      selection: bind.selection,
      expectedSettingsRevision: await get(),
      expectedBindingRevision: bind.expectedBindingRevision,
    });
    const answer = await graph.app.request(
      "/api/v1/graph-agent/proxy/openai/v1/chat/completions",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-GraphAgent-Prepare-Id": prepared.prepareId!,
        },
        body: JSON.stringify(prepared.body),
      },
    );
    expect(answer.status).toBe(200);
    expect(
      ((await answer.json()) as { choices: { message: { content: string } }[] }).choices,
    ).toMatchObject([{ message: { content: "done" } }]);
    expect(urls).toEqual(["/api/v1/chat/completions"]);
  });
});

describe("native proxy limits", () => {
  const modelRoot = "/api/v1/graph-agent/models/";
  it("allows native proxy bodies above 64 KB up to 4 MB, rejects above 4 MB, and decrypts credentials once only after validation", async () => {
    const protection = cipher();
    const decrypt = vi.spyOn(protection, "decrypt");
    let upstreamCalls = 0;
    const graph = await fixture(await temporaryDirectory(), protection, {
      http: {
        fetch: async () => {
          upstreamCalls++;
          return Response.json({
            choices: [
              { message: { role: "assistant", content: "ok" }, finish_reason: "stop" },
            ],
          });
        },
      },
    });
    const { connection } = await relay(
      graph.command,
      "Large Body Relay",
      "https://large-proxy.invalid/v1",
      "large-proxy",
    );
    const snap = (await (await graph.app.request(modelRoot + "snapshot")).json())
      .value as GraphModelSnapshot;
    const selection = {
      providerId: connection.providerId,
      accountId: connection.accountId,
      protocol: "openai-chat" as const,
      modelId: "large/model",
    };
    const bindingRevision = connection.routes[0].bindingRevision;
    const registered = (
      await (
        await graph.command(modelRoot + "entries/edit", {
          selection,
          expectedBindingRevision: bindingRevision,
          expectedSettingsRevision: snap.settingsRevision,
          change: { operation: "upsert", displayName: "Large Model" },
        })
      ).json()
    ).value as GraphModelSnapshot;
    const nextPrepareId = async () =>
      (
        await prepareChat(graph.command, {
          selection,
          expectedSettingsRevision: registered.settingsRevision,
          expectedBindingRevision: bindingRevision,
        })
      ).prepareId!;
    const send = async (payload: string) =>
      graph.app.request("/api/v1/graph-agent/proxy/openai/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-GraphAgent-Prepare-Id": await nextPrepareId(),
        },
        body: payload,
      });

    decrypt.mockClear();
    const invalidModel = await send(
      JSON.stringify({
        model: "wrong/model",
        messages: [{ role: "user", content: "hi" }],
      }),
    );
    expect(invalidModel.status).toBe(400);
    expect(decrypt).not.toHaveBeenCalled();
    expect(upstreamCalls).toBe(0);

    const largePayload = JSON.stringify({
      model: "large/model",
      messages: [{ role: "user", content: "a".repeat(80 * 1024) }],
    });
    expect(Buffer.byteLength(largePayload)).toBeGreaterThan(64 * 1024);
    const largeOk = await send(largePayload);
    expect(largeOk.status).toBe(200);
    expect(upstreamCalls).toBe(1);
    expect(decrypt).toHaveBeenCalledTimes(1);

    decrypt.mockClear();
    const tooLarge = await send(
      JSON.stringify({
        model: "large/model",
        messages: [{ role: "user", content: "a".repeat(4 * 1024 * 1024 + 1) }],
      }),
    );
    expect(tooLarge.status).toBe(400);
    expect(decrypt).not.toHaveBeenCalled();
    expect(upstreamCalls).toBe(1);
  });
});
