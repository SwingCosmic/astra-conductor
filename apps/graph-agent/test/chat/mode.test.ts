import { describe, it, expect, vi } from "vitest";
import type { ChatCandidatesSnapshot } from "@astra-conductor/contract/graph-agent";
import type { HttpPort } from "@astra-conductor/core/internal";
import {
  fixture,
  temporaryDirectory,
  cipher,
  prepareChat,
} from "../helpers/graph-server.js";
async function createTestServer(fetchImpl: HttpPort["fetch"]) {
  const { app, command } = await fixture(await temporaryDirectory(), cipher(), {
    http: { fetch: fetchImpl },
  });
  const snap = async () =>
    (await (await app.request("/api/v1/graph-agent/models/snapshot")).json()).value;
  return { app, command, snap };
}
describe("formal Chat mode candidates, prepare, and single-header native proxy", () => {
  it("lists cross-account same-ID models, expands multi-endpoint text models, and excludes non-text/unadapted endpoints", async () => {
    const upstream = vi.fn<HttpPort["fetch"]>(async () => Response.json({ data: [] }));
    const { app, command, snap } = await createTestServer(upstream);

    // Create a custom provider offering openai-responses + anthropic-messages + gemini-generate-content + openai-images-generations
    const created = (
      await (
        await command("/api/v1/graph-agent/custom-providers/create", {
          name: "MultiProto",
          operationId: "op-multi",
          offerings: [
            {
              offeringId: "main",
              name: "Main",
              routes: [
                { protocol: "openai-responses", baseUrl: "https://multi.invalid/v1" },
                { protocol: "anthropic-messages", baseUrl: "https://multi.invalid/v1" },
                {
                  protocol: "gemini-generate-content",
                  baseUrl: "https://multi.invalid/v1beta",
                },
                {
                  protocol: "openai-images-generations",
                  baseUrl: "https://multi.invalid/v1",
                },
              ],
            },
          ],
        })
      ).json()
    ).value;
    const providerId = created.providerId as string;

    const addAccount = async (id: string, name: string, key: string) => {
      const res = await command("/api/v1/accounts/connections/create", {
        providerId,
        offeringId: "main",
        operationId: "conn-" + id,
        displayName: name,
        apiKey: key,
      });
      expect(res.status).toBe(200);
      return (await res.json()).value;
    };

    const accA = await addAccount("a", "Account A", "sk-fictional-a");
    const accB = await addAccount("b", "Account B", "sk-fictional-b");

    // Register same modelId on both accounts, plus an image model on Account A
    let current = await snap();
    expect(
      (
        await command("/api/v1/graph-agent/models/entries/edit", {
          expectedSettingsRevision: current.settingsRevision,
          selection: { providerId, accountId: accA.accountId, modelId: "shared-llm" },
          endpointSelection: {
            endpoints: [
              "openai-responses",
              "anthropic-messages",
              "gemini-generate-content",
            ],
          },
          change: {
            operation: "upsert",
            displayName: "Shared LLM",
            modelType: "text-llm",
          },
        })
      ).status,
    ).toBe(200);
    current = await snap();
    await command("/api/v1/graph-agent/models/entries/edit", {
      expectedSettingsRevision: current.settingsRevision,
      selection: { providerId, accountId: accA.accountId, modelId: "image-only" },
      endpointSelection: { endpoints: ["openai-images-generations"] },
      change: { operation: "upsert", displayName: "Image Only", modelType: "image" },
    });
    current = await snap();
    await command("/api/v1/graph-agent/models/entries/edit", {
      expectedSettingsRevision: current.settingsRevision,
      selection: { providerId, accountId: accB.accountId, modelId: "shared-llm" },
      endpointSelection: { endpoints: ["openai-responses"] },
      change: { operation: "upsert", displayName: "Shared LLM", modelType: "text-llm" },
    });

    // Listing candidates must not trigger any remote catalog fetch
    const candRes = await app.request("/api/v1/graph-agent/models/chat-candidates");
    expect(candRes.status).toBe(200);
    expect(upstream).not.toHaveBeenCalled();

    const body = (await candRes.json()).value as ChatCandidatesSnapshot;
    expect(body.accounts).toHaveLength(2);
    const aView = body.accounts.find(a => a.accountId === accA.accountId)!;
    const bView = body.accounts.find(a => a.accountId === accB.accountId)!;

    expect(aView.catalog.state).toBe("not-loaded");
    expect(aView.models.map(m => m.modelId)).toEqual(["shared-llm"]);
    expect(bView.models.map(m => m.modelId)).toEqual(["shared-llm"]);
    // Multi-endpoint text model exposes every registered native chat protocol; the image endpoint stays out.
    expect(aView.models[0]!.endpoints.map(e => e.protocol).sort()).toEqual([
      "anthropic-messages",
      "gemini-generate-content",
      "openai-responses",
    ]);
  });

  it("prepares Chat context, rejects out-of-range effort, enforces single-use X-GraphAgent-Prepare-Id, and ignores unrelated model edits during streaming", async () => {
    let releaseStream!: () => void;
    const streamGate = new Promise<void>(r => {
      releaseStream = r;
    });
    const receivedBodies: Record<string, unknown>[] = [];
    const upstream = vi.fn<HttpPort["fetch"]>(async (_url, init) => {
      const rawBody =
        typeof init?.body === "string"
          ? init.body
          : new TextDecoder().decode(init?.body as BufferSource);
      receivedBodies.push(JSON.parse(rawBody) as Record<string, unknown>);
      const enc = new TextEncoder();
      return new Response(
        new ReadableStream({
          async start(controller) {
            controller.enqueue(
              enc.encode('data: {"choices":[{"index":0,"delta":{"content":"hi"}}]}\n\n'),
            );
            await streamGate;
            controller.enqueue(enc.encode("data: [DONE]\n\n"));
            controller.close();
          },
        }),
        { status: 200, headers: { "content-type": "text/event-stream" } },
      );
    });

    const { app, command, snap } = await createTestServer(upstream);
    const created = (
      await (
        await command("/api/v1/graph-agent/custom-providers/create", {
          name: "ChatGateway",
          operationId: "op-chat-gw",
          offerings: [
            {
              offeringId: "main",
              name: "Main",
              routes: [
                { protocol: "openai-chat", baseUrl: "https://chat-gw.invalid/v1" },
              ],
            },
          ],
        })
      ).json()
    ).value;
    const providerId = created.providerId as string;
    const connRes = await command("/api/v1/accounts/connections/create", {
      providerId,
      offeringId: "main",
      operationId: "conn-primary",
      displayName: "Primary",
      apiKey: "sk-secret-do-not-leak",
    });
    expect(connRes.status).toBe(200);
    const conn = (await connRes.json()).value;
    let current = await snap();
    const bindingRevision = current.accountCatalogs[0].endpoints[0]
      .bindingRevision as string;
    expect(
      (
        await command("/api/v1/graph-agent/models/entries/edit", {
          expectedSettingsRevision: current.settingsRevision,
          selection: { providerId, accountId: conn.accountId, modelId: "think-model" },
          endpointSelection: { endpoints: ["openai-chat"] },
          change: {
            operation: "upsert",
            displayName: "Think Model",
            modelType: "text-llm",
          },
        })
      ).status,
    ).toBe(200);
    current = await snap();
    expect(
      (
        await command("/api/v1/graph-agent/models/draft/save", {
          expectedSettingsRevision: current.settingsRevision,
          selection: { providerId, accountId: conn.accountId, modelId: "think-model" },
          scope: "account",
          changes: [
            { field: "reasoningMode", operation: "set", value: "effort" },
            { field: "effortLevels", operation: "set", value: ["low", "high"] },
          ],
          priceChanges: [],
          parameterChanges: [],
        })
      ).status,
    ).toBe(200);
    current = await snap();
    expect(
      (
        await command("/api/v1/graph-agent/models/entries/edit", {
          expectedSettingsRevision: current.settingsRevision,
          selection: {
            providerId,
            accountId: conn.accountId,
            modelId: "unrelated-model",
          },
          change: {
            operation: "upsert",
            displayName: "Unrelated",
            modelType: "text-llm",
          },
        })
      ).status,
    ).toBe(200);
    current = await snap();

    const selection = {
      providerId,
      accountId: conn.accountId,
      modelId: "think-model",
      protocol: "openai-chat" as const,
    };

    // Out-of-range effort rejected before any upstream call
    const badEffort = await command("/api/v1/graph-agent/chat/prepare", {
      expectedSettingsRevision: current.settingsRevision,
      expectedBindingRevision: bindingRevision,
      selection,
      thinking: { thinkingEnabled: true, effort: "ultra-invalid" },
    });
    expect(badEffort.status, JSON.stringify(await badEffort.clone().json())).toBe(400);

    // previewOnly does not allocate prepareId and leaks no secret
    const preview = await prepareChat(command, {
      expectedSettingsRevision: current.settingsRevision,
      expectedBindingRevision: bindingRevision,
      selection,
      thinking: { thinkingEnabled: false },
      previewOnly: true,
    });
    expect(preview.prepareId).toBeUndefined();
    expect(preview.systemPrompt).toContain("GraphAgent Chat mode");
    expect(preview.systemPrompt).not.toContain("sk-secret-do-not-leak");
    expect(preview.body.reasoning_effort).toBeUndefined();

    // Formal prepare returns prepareId with temporary effort override
    const prep = await prepareChat(command, {
      expectedSettingsRevision: current.settingsRevision,
      expectedBindingRevision: bindingRevision,
      selection,
      thinking: { thinkingEnabled: true, effort: "high" },
    });
    expect(prep.prepareId).toBeTruthy();

    // Native proxy accepts ONLY X-GraphAgent-Prepare-Id and streams response
    const streamRes = await app.request(
      "/api/v1/graph-agent/proxy/openai/v1/chat/completions",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "X-GraphAgent-Prepare-Id": prep.prepareId!,
        },
        body: JSON.stringify({
          ...prep.body,
          stream: true,
        }),
      },
    );
    expect(streamRes.status).toBe(200);
    expect(receivedBodies[0]?.reasoning_effort).toBe("high");

    // Editing an unrelated model while streaming must NOT interrupt the in-flight stream
    await command("/api/v1/graph-agent/models/entries/edit", {
      expectedSettingsRevision: current.settingsRevision,
      selection: { providerId, accountId: conn.accountId, modelId: "unrelated-model" },
      change: {
        operation: "upsert",
        displayName: "Unrelated Renamed",
        modelType: "text-llm",
      },
    });

    releaseStream();
    const text = await streamRes.text();
    expect(text).toContain('"content":"hi"');
    expect(text).toContain("[DONE]");
  });

  it("prepares the required Anthropic max_tokens from the declared output limit instead of a fixed small cap", async () => {
    const receivedBodies: Record<string, unknown>[] = [];
    const upstream = vi.fn<HttpPort["fetch"]>(async (url, init) => {
      if (!String(url).endsWith("/messages")) return Response.json({ data: [] });
      receivedBodies.push(
        JSON.parse(
          typeof init?.body === "string"
            ? init.body
            : new TextDecoder().decode(init?.body as BufferSource),
        ) as Record<string, unknown>,
      );
      return new Response('data: {"type":"message_stop"}\n\n', {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    });
    const { app, command, snap } = await createTestServer(upstream);
    const created = (
      await (
        await command("/api/v1/graph-agent/custom-providers/create", {
          name: "AnthropicRelay",
          operationId: "op-anthropic",
          offerings: [
            {
              offeringId: "main",
              name: "Main",
              routes: [
                { protocol: "anthropic-messages", baseUrl: "https://relay.invalid/v1" },
              ],
            },
          ],
        })
      ).json()
    ).value;
    const providerId = created.providerId as string;
    const connRes = await command("/api/v1/accounts/connections/create", {
      providerId,
      offeringId: "main",
      operationId: "conn-anthropic",
      displayName: "Relay",
      apiKey: "sk-secret-do-not-leak",
    });
    expect(connRes.status).toBe(200);
    const accountId = (await connRes.json()).value.accountId as string;
    let current = await snap();
    const bindingRevision = current.accountCatalogs[0].endpoints[0]
      .bindingRevision as string;
    for (const modelId of ["declared-llm", "undeclared-llm"]) {
      current = await snap();
      expect(
        (
          await command("/api/v1/graph-agent/models/entries/edit", {
            expectedSettingsRevision: current.settingsRevision,
            selection: { providerId, accountId, modelId },
            endpointSelection: { endpoints: ["anthropic-messages"] },
            change: { operation: "upsert", displayName: modelId, modelType: "text-llm" },
          })
        ).status,
      ).toBe(200);
    }
    current = await snap();
    expect(
      (
        await command("/api/v1/graph-agent/models/draft/save", {
          expectedSettingsRevision: current.settingsRevision,
          selection: { providerId, accountId, modelId: "declared-llm" },
          scope: "account",
          changes: [{ field: "maxOutputTokens", operation: "set", value: 131072 }],
          priceChanges: [],
          parameterChanges: [],
        })
      ).status,
    ).toBe(200);
    current = await snap();

    const prepare = (modelId: string) =>
      prepareChat(command, {
        expectedSettingsRevision: current.settingsRevision,
        expectedBindingRevision: bindingRevision,
        selection: { providerId, accountId, modelId, protocol: "anthropic-messages" },
      });
    // No request budget is set, so the body follows the declared limit the prompt already reports.
    const declared = await prepare("declared-llm");
    expect(declared.body.max_tokens).toBe(131072);
    expect(declared.systemPrompt).toContain("max_output_tokens=131072");
    // An undeclared limit falls back to a cap large enough for a full answer.
    const undeclared = await prepare("undeclared-llm");
    expect(undeclared.body.max_tokens).toBe(65536);
    expect(undeclared.systemPrompt).not.toContain("max_output_tokens=");

    // The prepared value is what reaches the upstream through the native proxy.
    const proxied = await app.request("/api/v1/graph-agent/proxy/anthropic/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "X-GraphAgent-Prepare-Id": declared.prepareId!,
      },
      body: JSON.stringify({ ...declared.body, stream: true }),
    });
    expect(proxied.status).toBe(200);
    expect(receivedBodies).toHaveLength(1);
    expect(receivedBodies[0]?.max_tokens).toBe(131072);
  });

  it("lists Gemini GenerateContent endpoints and proxies them through the model-and-action path", async () => {
    const received: { url: string; headers: Headers; body: Record<string, unknown> }[] =
      [];
    const candidate = {
      content: { parts: [{ text: "回答" }], role: "model" },
      index: 0,
      finishReason: "STOP",
    };
    const upstream = vi.fn<HttpPort["fetch"]>(async (url, init) => {
      const target = String(url);
      // The two actions differ in the case of their first letter after the stream prefix.
      if (!/:(stream)?[gG]enerateContent/.test(target))
        return Response.json({ models: [] });
      received.push({
        url: target,
        headers: new Headers(init?.headers),
        body: JSON.parse(
          typeof init?.body === "string"
            ? init.body
            : new TextDecoder().decode(init?.body as BufferSource),
        ) as Record<string, unknown>,
      });
      return new URL(target).searchParams.has("alt")
        ? new Response("data: " + JSON.stringify({ candidates: [candidate] }) + "\n\n", {
            status: 200,
            headers: { "content-type": "text/event-stream" },
          })
        : Response.json({ candidates: [candidate] });
    });
    const { app, command, snap } = await createTestServer(upstream);
    // The alias proves the path may carry the local model ID while the upstream gets the mapped one.
    const created = (
      await (
        await command("/api/v1/graph-agent/custom-providers/create", {
          name: "GeminiRelay",
          operationId: "op-gemini",
          offerings: [
            {
              offeringId: "main",
              name: "Main",
              routes: [
                {
                  protocol: "gemini-generate-content",
                  baseUrl: "https://relay.invalid/v1beta",
                  requestRule: {
                    operation: "chat",
                    aliases: { "gemini-demo": "gemini-2.5-flash" },
                  },
                },
              ],
            },
          ],
        })
      ).json()
    ).value;
    const providerId = created.providerId as string;
    const connRes = await command("/api/v1/accounts/connections/create", {
      providerId,
      offeringId: "main",
      operationId: "conn-gemini",
      displayName: "Relay",
      apiKey: "sk-secret-do-not-leak",
    });
    expect(connRes.status).toBe(200);
    const accountId = (await connRes.json()).value.accountId as string;
    const selection = {
      providerId,
      accountId,
      modelId: "gemini-demo",
      protocol: "gemini-generate-content" as const,
    };
    let current = await snap();
    const bindingRevision = current.accountCatalogs[0].endpoints[0]
      .bindingRevision as string;
    expect(
      (
        await command("/api/v1/graph-agent/models/entries/edit", {
          expectedSettingsRevision: current.settingsRevision,
          selection,
          endpointSelection: { endpoints: ["gemini-generate-content"] },
          change: {
            operation: "upsert",
            displayName: "Gemini Demo",
            modelType: "text-llm",
          },
        })
      ).status,
    ).toBe(200);
    current = await snap();
    expect(
      (
        await command("/api/v1/graph-agent/models/draft/save", {
          expectedSettingsRevision: current.settingsRevision,
          selection,
          scope: "account",
          changes: [
            { field: "reasoningMode", operation: "set", value: "effort" },
            { field: "effortLevels", operation: "set", value: ["low", "high"] },
          ],
          priceChanges: [],
          parameterChanges: [],
        })
      ).status,
    ).toBe(200);
    current = await snap();

    // Registering the protocol is enough for the endpoint to enter the Chat candidates.
    const listed = (
      await (await app.request("/api/v1/graph-agent/models/chat-candidates")).json()
    ).value as ChatCandidatesSnapshot;
    const listedEndpoints = listed.accounts
      .find(a => a.accountId === accountId)!
      .models.find(m => m.modelId === "gemini-demo")!.endpoints;
    expect(listedEndpoints.map(e => e.protocol)).toEqual(["gemini-generate-content"]);

    const input = {
      expectedSettingsRevision: current.settingsRevision,
      expectedBindingRevision: bindingRevision,
      selection,
      thinking: { thinkingEnabled: true, effort: "high" },
    };
    const prepared = await prepareChat(command, input);
    expect(prepared.upstreamModelId).toBe("gemini-2.5-flash");
    expect(prepared.relativePath).toBe("models/gemini-2.5-flash:generateContent");
    expect(prepared.body).toEqual({
      systemInstruction: { parts: [{ text: prepared.systemPrompt }] },
      contents: [{ role: "user", parts: [{ text: "Hello from GraphAgent." }] }],
      generationConfig: { thinkingConfig: { thinkingLevel: "HIGH" } },
    });

    const sent = {
      ...prepared.body,
      contents: [{ role: "user", parts: [{ text: "你好" }] }],
    };
    const post = (path: string, body: unknown = sent, prepareId = prepared.prepareId!) =>
      app.request("/api/v1/graph-agent/proxy/gemini/v1beta/" + path, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "X-GraphAgent-Prepare-Id": prepareId,
        },
        body: JSON.stringify(body),
      });
    const local = "models/gemini-demo";
    // Malformed paths, queries and bodies are rejected at the route, before any credential read.
    for (const [path, body, message] of [
      [local + ":streamGenerateContent", sent, "alt=sse"],
      [local + ":streamGenerateContent?alt=json", sent, "alt=sse"],
      [local + ":streamGenerateContent?alt=sse&key=leak", sent, "alt=sse"],
      [local + ":generateContent?alt=sse", sent, "查询参数"],
      [local + ":countTokens", sent, "{model}"],
      [local + ":streamGenerateContent?alt=sse", { ...sent, stream: true }, "stream"],
      [local + ":streamGenerateContent?alt=sse", { systemInstruction: {} }, "型号或输入"],
    ] as const) {
      const rejected = await post(path, body);
      expect(rejected.status, path).toBe(400);
      expect(
        ((await rejected.json()) as { error: { message: string } }).error.message,
      ).toContain(message);
    }
    // No action at all never reaches the chat route.
    expect((await post("")).status).toBe(404);
    expect(received).toHaveLength(0);
    // A tampered model or effort is rejected by the prepared context, which consumes it.
    for (const [path, body, message] of [
      ["models/gemini-other:streamGenerateContent?alt=sse", sent, "路径中的模型标识"],
      [
        local + ":streamGenerateContent?alt=sse",
        { ...sent, generationConfig: { thinkingConfig: { thinkingLevel: "LOW" } } },
        "思考强度",
      ],
    ] as const) {
      const rejected = await post(
        path,
        body,
        (await prepareChat(command, input)).prepareId,
      );
      expect(rejected.status, path).toBe(400);
      expect(
        ((await rejected.json()) as { error: { message: string } }).error.message,
      ).toContain(message);
    }
    expect(received).toHaveLength(0);

    // Streaming uses the SSE form of streamGenerateContent and maps the path to the upstream ID.
    const stream = await post(local + ":streamGenerateContent?alt=sse");
    expect(stream.status).toBe(200);
    expect(stream.headers.get("content-type")).toBe("text/event-stream");
    expect(await stream.text()).toBe(
      'data: {"candidates":[' + JSON.stringify(candidate) + "]}\n\n",
    );
    // The non-streaming action returns the whole JSON answer.
    const single = await post(
      "models/gemini-2.5-flash:generateContent",
      sent,
      (await prepareChat(command, input)).prepareId,
    );
    expect(single.status).toBe(200);
    expect(single.headers.get("content-type")).toBe("application/json");
    expect(await single.json()).toEqual({ candidates: [candidate] });
    expect(received.map(r => r.url)).toEqual([
      "https://relay.invalid/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse",
      "https://relay.invalid/v1beta/models/gemini-2.5-flash:generateContent",
    ]);
    for (const call of received) {
      expect(call.headers.get("x-goog-api-key")).toBe("sk-secret-do-not-leak");
      expect(call.headers.get("accept")).toContain(
        call.url.includes("streamGenerateContent")
          ? "text/event-stream"
          : "application/json",
      );
      expect(call.body).toEqual(sent);
    }
  });
});
