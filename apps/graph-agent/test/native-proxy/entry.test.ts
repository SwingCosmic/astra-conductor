import { describe, expect, it, vi } from "vitest";
import {
  geminiChatPath,
  nativeChatPaths,
  protocolFamilyDescriptors,
  type GraphModelSnapshot,
  type NativeChatProtocol,
  type PublicConnection,
} from "@astra-conductor/contract/graph-agent";
import type { HttpPort } from "@astra-conductor/core/internal";
import {
  cipher,
  fictionalSecret,
  fixture,
  prepareChat,
  temporaryDirectory,
} from "../helpers/graph-server.js";
import { recordingHttp } from "../helpers/recording-http.js";
import type { JsonValue } from "@astra-conductor/contract/graph-agent";

function buildSinglePromptNativeBody(
  protocol: NativeChatProtocol,
  preparedBody: Record<string, JsonValue>,
  promptText: string,
): Record<string, JsonValue> {
  if (protocol === "gemini-generate-content") {
    return {
      ...preparedBody,
      contents: [{ role: "user", parts: [{ text: promptText }] }],
    };
  }
  const body: Record<string, JsonValue> = { ...preparedBody, stream: true };
  if (protocol === "openai-responses") {
    return {
      ...body,
      input: [{ role: "user", content: [{ type: "input_text", text: promptText }] }],
    };
  }
  if (protocol === "openai-chat") {
    const existing = Array.isArray(body.messages) ? body.messages : [];
    const systemMsgs = existing.filter(
      m =>
        m &&
        typeof m === "object" &&
        !Array.isArray(m) &&
        (m as { role?: unknown }).role === "system",
    );
    return {
      ...body,
      messages: [...systemMsgs, { role: "user", content: promptText }],
    };
  }
  return {
    ...body,
    messages: [{ role: "user", content: promptText }],
  };
}

const model = "native/model";
const protocols = Object.keys(nativeChatPaths) as NativeChatProtocol[];
const families = ["openai", "anthropic", "gemini"] as const;
type Family = (typeof families)[number];
const roots: Record<Family, string> = {
  openai: "https://native.invalid/v1",
  anthropic: "https://native.invalid/v1",
  gemini: "https://native.invalid/v1beta",
};
const pages: Record<Family, unknown> = {
  openai: { object: "list", data: [{ id: model }] },
  anthropic: { data: [{ id: model }], has_more: false },
  gemini: { models: [{ name: "models/" + model }] },
};
/** One entry per protocol: its family, a local path and a valid body that needs no plan choice. */
const chatEntries: Record<
  NativeChatProtocol,
  {
    family: Family;
    path: (stream: boolean) => string;
    body: () => Record<string, unknown>;
  }
> = {
  "openai-chat": {
    family: "openai",
    path: () => nativeChatPaths["openai-chat"],
    body: () => ({ model, messages: [{ role: "user", content: "hi" }] }),
  },
  "openai-responses": {
    family: "openai",
    path: () => nativeChatPaths["openai-responses"],
    body: () => ({ model, input: "hi" }),
  },
  "anthropic-messages": {
    family: "anthropic",
    path: () => nativeChatPaths["anthropic-messages"],
    body: () => ({ model, messages: [{ role: "user", content: "hi" }] }),
  },
  // Gemini names the model in the path and selects streaming through the action.
  "gemini-generate-content": {
    family: "gemini",
    path: stream => geminiChatPath(model, stream),
    body: () => ({ contents: [{ role: "user", parts: [{ text: "hi" }] }] }),
  },
};
const protocolOf = (family: Family) =>
  protocols.find(protocol => chatEntries[protocol].family === family)!;
const shell = (family: Family, type: string, message: string) =>
  family === "anthropic"
    ? { type: "error", error: { type, message } }
    : { error: { type, message } };
const prepareHeaders = (prepareId: string, extra: Record<string, string> = {}) => ({
  "content-type": "application/json",
  "X-GraphAgent-Prepare-Id": prepareId,
  ...extra,
});

async function nativeEntry(http?: HttpPort) {
  const recorded = recordingHttp(async attempt =>
    attempt.method === "GET"
      ? Response.json(
          pages[
            new URL(attempt.url).pathname.includes("v1beta")
              ? "gemini"
              : attempt.headers["anthropic-version"]
                ? "anthropic"
                : "openai"
          ],
        )
      : Response.json({ ok: true }),
  );
  const graph = await fixture(await temporaryDirectory(), cipher(), {
    http: http ?? recorded.http,
  });
  const provider = (
    await (
      await graph.command("/api/v1/graph-agent/custom-providers/create", {
        operationId: "native-provider",
        name: "Native",
        icon: null,
        offerings: [
          {
            name: "Site",
            offeringId: "site",
            routes: protocols.map(protocol => ({
              protocol,
              baseUrl: roots[chatEntries[protocol].family],
            })),
          },
        ],
      })
    ).json()
  ).value as { providerId: string };
  const account = (
    await (
      await graph.command("/api/v1/accounts/connections/create", {
        providerId: provider.providerId,
        offeringId: "site",
        operationId: "native-key",
        displayName: "Key",
        apiKey: fictionalSecret,
      })
    ).json()
  ).value as PublicConnection;
  const models = "/api/v1/graph-agent/models/";
  const snapshot = async () =>
    (await (await graph.app.request(models + "snapshot")).json())
      .value as GraphModelSnapshot;
  const registered = (
    await (
      await graph.command(models + "entries/edit", {
        expectedSettingsRevision: (await snapshot()).settingsRevision,
        selection: {
          providerId: provider.providerId,
          accountId: account.accountId,
          modelId: model,
        },
        endpointSelection: { endpoints: protocols },
        change: { operation: "upsert", displayName: "Native", modelType: "text-llm" },
      })
    ).json()
  ).value as GraphModelSnapshot;
  const prepare = (protocol: NativeChatProtocol, previewOnly = false) =>
    prepareChat(graph.command, {
      previewOnly,
      selection: {
        accountId: account.accountId,
        providerId: provider.providerId,
        protocol,
        modelId: model,
      },
      expectedSettingsRevision: registered.settingsRevision,
      expectedBindingRevision: account.routes.find(route => route.protocol === protocol)!
        .bindingRevision,
    });
  const post = async (
    protocol: NativeChatProtocol,
    options: {
      body?: unknown;
      init?: RequestInit;
      prepareId?: string;
      stream?: boolean;
    } = {},
  ) =>
    graph.app.request(chatEntries[protocol].path(options.stream ?? false), {
      method: "POST",
      body: JSON.stringify(options.body ?? chatEntries[protocol].body()),
      ...options.init,
      // Extra headers join the prepare header instead of replacing it.
      headers: {
        ...prepareHeaders(options.prepareId ?? (await prepare(protocol)).prepareId!),
        ...((options.init?.headers as Record<string, string> | undefined) ?? {}),
      },
    });
  const familyRoute = (family: Family) =>
    account.routes.find(route => route.protocolFamily === family)!;
  const getDirectory = async (family: Family, query?: Record<string, string>) => {
    const current = await snapshot();
    const versionPath = protocolFamilyDescriptors[family].nativeVersionPath;
    const search = query ? "?" + new URLSearchParams(query).toString() : "";
    return graph.app.request(
      `/api/v1/graph-agent/proxy/${family}${versionPath}/models${search}`,
      {
        headers: {
          "X-GraphAgent-Instance-Id": current.stamp.instanceId,
          "X-GraphAgent-Context-Id": current.backend.contextId,
          "X-GraphAgent-Account-Id": account.accountId,
          "X-GraphAgent-Family-Binding-Revision":
            familyRoute(family).familyBindingRevision!,
        },
      },
    );
  };
  return { graph, attempts: recorded.attempts, prepare, post, getDirectory };
}

describe("native proxy entries", () => {
  it("uses identical Chat instructions in previews and outbound native system slots on a fixed clock", async () => {
    const { attempts, prepare, post } = await nativeEntry();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-06-21T16:35:31Z"));
    try {
      for (const protocol of protocols) {
        const preview = await prepare(protocol, true);
        const prepared = await prepare(protocol);
        expect(preview.prepareId).toBeUndefined();
        expect(preview.environment).toEqual(prepared.environment);
        expect(preview.systemPrompt).toBe(prepared.systemPrompt);
        expect(preview.body).toEqual(prepared.body);
        expect(prepared.systemPrompt).toContain(prepared.environment.localTime);
        expect(prepared.systemPrompt).not.toContain(fictionalSecret);
        const body = buildSinglePromptNativeBody(protocol, prepared.body, "{{modelId}}");
        const response = await post(protocol, {
          body,
          prepareId: prepared.prepareId,
          stream: true,
        });
        expect(response.status).toBe(200);
        await response.text();
        const sent = JSON.parse(new TextDecoder().decode(attempts.at(-1)!.bytes!));
        const slots = {
          "openai-chat": sent.messages?.[0].content,
          "openai-responses": sent.instructions,
          "anthropic-messages": sent.system,
          "gemini-generate-content": sent.systemInstruction?.parts[0].text,
        };
        expect(slots[protocol]).toBe(preview.systemPrompt);
        expect(JSON.stringify(sent)).toContain("{{modelId}}");
      }
      expect(attempts).toHaveLength(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it("routes the four chat POSTs and answers removed directory GETs with 404 in the family shell", async () => {
    const { attempts, getDirectory, post } = await nativeEntry();
    for (const protocol of protocols) {
      for (const stream of protocol === "gemini-generate-content"
        ? [false, true]
        : [false]) {
        expect((await post(protocol, { stream })).status, protocol).toBe(200);
      }
    }
    expect(attempts.map(attempt => attempt.url)).toEqual([
      roots.openai + "/chat/completions",
      roots.openai + "/responses",
      roots.anthropic + "/messages",
      roots.gemini + "/models/native%2Fmodel:generateContent",
      roots.gemini + "/models/native%2Fmodel:streamGenerateContent?alt=sse",
    ]);
    expect(attempts.map(attempt => attempt.method)).toEqual(Array(5).fill("POST"));
    for (const family of families) {
      const response = await getDirectory(family);
      expect(response.status, family).toBe(404);
      expect(await response.json(), family).toEqual(
        shell(family, "not_found_error", "未知协议端点"),
      );
    }
    expect(attempts).toHaveLength(5);
  });

  it("answers unknown families, actions, methods and unopened endpoints in the family shell without outbound attempts", async () => {
    const { attempts, graph } = await nativeEntry();
    const notFound = (family: Family, message: string) =>
      shell(family, "not_found_error", message);
    const send = (method: string, path: string) =>
      graph.app.request(path, {
        method,
        headers: prepareHeaders("00000000-0000-4000-8000-000000000000"),
        ...(method === "GET" ? {} : { body: "{}" }),
      });
    const cases: readonly [string, string, unknown][] = [
      [
        "GET",
        "/api/v1/graph-agent/proxy/unknown/v1/models",
        notFound("openai", "未知协议族"),
      ],
      // Embeddings are a registered endpoint of the openai family that the product did not open.
      [
        "POST",
        "/api/v1/graph-agent/proxy/openai/v1/embeddings",
        notFound("openai", "未知协议端点"),
      ],
      [
        "GET",
        "/api/v1/graph-agent/proxy/openai/v1/chat/completions",
        notFound("openai", "未知协议端点"),
      ],
      [
        "POST",
        "/api/v1/graph-agent/proxy/openai/v1/models",
        notFound("openai", "未知协议端点"),
      ],
      [
        "DELETE",
        "/api/v1/graph-agent/proxy/anthropic/v1/messages",
        notFound("anthropic", "未知协议端点"),
      ],
      [
        "POST",
        "/api/v1/graph-agent/proxy/anthropic/v1/messages/count_tokens",
        notFound("anthropic", "未知协议端点"),
      ],
      [
        "PUT",
        "/api/v1/graph-agent/proxy/gemini/v1beta/models",
        notFound("gemini", "未知协议端点"),
      ],
    ];
    for (const [method, path, body] of cases) {
      const response = await send(method, path);
      expect(response.status, method + " " + path).toBe(404);
      expect(await response.json(), path).toEqual(body);
    }
    // An unmounted path is not found; a mounted path with an unknown action is an invalid request.
    const action = await send(
      "POST",
      "/api/v1/graph-agent/proxy/gemini/v1beta/models/native%2Fmodel:countTokens",
    );
    expect(action.status).toBe(400);
    expect(await action.json()).toEqual(
      shell(
        "gemini",
        "invalid_request_error",
        "Gemini 原生路径需要 {model}:generateContent 或 :streamGenerateContent",
      ),
    );
    expect(attempts).toHaveLength(0);
  });

  it.each(families)(
    "limits %s chat bodies by the bytes actually read and keeps the ID for entry failures",
    async family => {
      const protocol = protocolOf(family);
      const encoder = new TextEncoder();
      const { attempts, graph, prepare } = await nativeEntry();
      const { prepareId } = await prepare(protocol);
      const streamed = (headers: Record<string, string>, chunks: Uint8Array[]) =>
        new Request("http://graph-agent.invalid" + chatEntries[protocol].path(false), {
          method: "POST",
          headers: prepareHeaders(prepareId!, headers),
          body: new ReadableStream<Uint8Array>({
            start(controller) {
              for (const chunk of chunks) controller.enqueue(chunk);
              controller.close();
            },
          }),
          duplex: "half",
        } as RequestInit);
      const tooLarge = shell(family, "invalid_request_error", "请求体超过大小限制");
      // A declared length above the limit is refused before the body is read.
      const declared = await graph.app.request(
        streamed({ "content-length": String(4 * 1024 * 1024 + 1) }, [
          encoder.encode("{}"),
        ]),
      );
      expect(declared.status).toBe(400);
      expect(await declared.json()).toEqual(tooLarge);
      // A forged small length does not bypass the limit on the bytes actually read.
      const forged = await graph.app.request(
        streamed({ "content-length": "2" }, [new Uint8Array(4 * 1024 * 1024 + 1024)]),
      );
      expect(forged.status).toBe(400);
      expect(await forged.json()).toEqual(tooLarge);
      // Bytes that are not UTF-8 are refused as well.
      const valid = encoder.encode(JSON.stringify(chatEntries[protocol].body()));
      const broken = await graph.app.request(
        streamed({}, [
          valid.subarray(0, valid.length - 1),
          Uint8Array.of(0xc3, 0x28),
          Uint8Array.of(0x7d),
        ]),
      );
      expect(broken.status).toBe(400);
      expect(await broken.json()).toEqual(
        shell(family, "invalid_request_error", "原生 JSON 请求无效"),
      );
      expect(attempts).toHaveLength(0);
      // None of the entry failures consumed the ID: the same ID now sends a body without a length.
      const sent = await graph.app.request(streamed({}, [valid]));
      expect(sent.status).toBe(200);
      expect(attempts).toHaveLength(1);
      expect(new TextDecoder().decode(attempts[0]!.bytes!)).toBe(
        JSON.stringify(chatEntries[protocol].body()),
      );
    },
  );

  it("tells entry failures, consumed-ID failures, pre-publish failures and in-stream failures apart", async () => {
    const encoder = new TextEncoder();
    let script: "answer" | "denied" | "stream" = "answer";
    let cancelled = false;
    const upstream = recordingHttp(async () => {
      if (script === "denied")
        return new Response(fictionalSecret, {
          status: 429,
          headers: { "retry-after": "17" },
        });
      if (script === "stream")
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(encoder.encode('data: {"choices":[]}\n\n'));
            },
            cancel() {
              cancelled = true;
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        );
      return Response.json({ ok: true });
    }, [fictionalSecret]);
    const { graph, post, prepare } = await nativeEntry(upstream.http);
    const attempts = upstream.attempts;
    const streaming = {
      model,
      messages: [{ role: "user", content: "hi" }],
      stream: true,
    };

    // 1. An entry failure keeps the ID: the next well-formed request with it succeeds.
    const kept = (await prepare("openai-chat")).prepareId!;
    const entryFailure = await graph.app.request(nativeChatPaths["openai-chat"], {
      method: "POST",
      headers: { "content-type": "text/plain", "X-GraphAgent-Prepare-Id": kept },
      body: "{}",
    });
    expect(entryFailure.status).toBe(400);
    expect(attempts).toHaveLength(0);
    expect((await post("openai-chat", { prepareId: kept })).status).toBe(200);
    expect(attempts).toHaveLength(1);

    // 2. A request that parses but targets another protocol consumes the ID before failing.
    const consumed = (await prepare("openai-chat")).prepareId!;
    const mismatch = await post("anthropic-messages", { prepareId: consumed });
    expect(mismatch.status).toBe(409);
    expect((await mismatch.json()).type).toBe("error");
    expect((await post("anthropic-messages", { prepareId: consumed })).status).toBe(409);
    expect(attempts).toHaveLength(1);

    // 3. An upstream refusal fails before anything is published and keeps its status.
    script = "denied";
    const denied = await post("openai-chat");
    expect(denied.status).toBe(429);
    expect(denied.headers.get("retry-after")).toBe("17");
    expect(await denied.json()).toEqual({
      error: { type: "rate_limit_error", message: "上游接口请求失败（HTTP 429）" },
    });
    expect(attempts).toHaveLength(2);

    // 4. A failure after publication only ends the stream; nothing is sent again.
    script = "stream";
    const abort = new AbortController();
    const stream = await post("openai-chat", {
      body: streaming,
      init: { signal: abort.signal },
    });
    expect(stream.status).toBe(200);
    const reader = stream.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe(
      'data: {"choices":[]}\n\n',
    );
    abort.abort();
    await vi.waitFor(() => expect(cancelled).toBe(true));
    expect(attempts).toHaveLength(3);
    for (const attempt of attempts) {
      expect(attempt).toMatchObject({
        method: "POST",
        url: roots.openai + "/chat/completions",
        secretHeaders: ["authorization"],
      });
    }
    expect(attempts[2]!.headers).toMatchObject({
      accept: "text/event-stream, application/json",
      "content-type": "application/json",
    });
    expect(JSON.parse(new TextDecoder().decode(attempts[2]!.bytes!))).toEqual(streaming);
  });
  it("refuses another family's version header before the ID is consumed and a wrong own version after", async () => {
    const { attempts, post, prepare } = await nativeEntry();
    // A header registered by another family cannot describe this entry.
    const kept = (await prepare("openai-chat")).prepareId!;
    const foreign = await post("openai-chat", {
      prepareId: kept,
      init: { headers: { "anthropic-version": "2023-06-01" } },
    });
    expect(foreign.status).toBe(400);
    expect(((await foreign.json()) as { error: { message: string } }).error.message).toBe(
      "协议版本与当前绑定不符",
    );
    expect(attempts).toHaveLength(0);
    expect((await post("openai-chat", { prepareId: kept })).status).toBe(200);
    // The entry's own version has to equal the bound one; a mismatch consumes the ID.
    const consumed = (await prepare("anthropic-messages")).prepareId!;
    const mismatch = await post("anthropic-messages", {
      prepareId: consumed,
      init: { headers: { "anthropic-version": "2024-01-01" } },
    });
    expect(mismatch.status).toBe(400);
    expect(
      ((await mismatch.json()) as { error: { message: string } }).error.message,
    ).toBe("协议版本与当前绑定不符");
    expect((await post("anthropic-messages", { prepareId: consumed })).status).toBe(409);
    expect(attempts).toHaveLength(1);
    // The bound version itself is accepted and reaches the upstream.
    const matching = await post("anthropic-messages", {
      init: { headers: { "anthropic-version": "2023-06-01" } },
    });
    expect(matching.status).toBe(200);
    expect(attempts[1]!.headers["anthropic-version"]).toBe("2023-06-01");
  });

  it("enforces single-use concurrent consumption, omits internal plan from DTO, and clears IDs on stop", async () => {
    const { attempts, graph, post, prepare } = await nativeEntry();
    const prepared = await prepare("openai-chat");
    expect(prepared).not.toHaveProperty("plan");
    expect(prepared).not.toHaveProperty("ruleHeaders");
    expect(prepared).not.toHaveProperty("fixedQuery");
    expect(prepared.headers.authorization).toBe("<redacted>");

    const [first, second] = await Promise.all([
      post("openai-chat", { prepareId: prepared.prepareId }),
      post("openai-chat", { prepareId: prepared.prepareId }),
    ]);
    expect([first.status, second.status].sort((a, b) => a - b)).toEqual([200, 409]);
    expect(attempts).toHaveLength(1);

    const pending = await prepare("openai-chat");
    graph.services.chat.stop();
    expect((await post("openai-chat", { prepareId: pending.prepareId })).status).toBe(
      409,
    );
    expect(attempts).toHaveLength(1);
  });
});
