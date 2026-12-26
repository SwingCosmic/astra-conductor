import { describe, expect, it } from "vitest";
import {
  chatPath,
  geminiChatPath,
  nativeChatPaths,
  type GraphModelSnapshot,
  type NativeChatProtocol,
  type PrepareChatResult,
  type PublicConnection,
} from "@astra-conductor/contract/graph-agent";
import {
  cipher,
  fictionalSecret,
  fixture,
  temporaryDirectory,
} from "../helpers/graph-server.js";
import { recordingHttp } from "../helpers/recording-http.js";

const upstreamModel = "team/flash";
// Gemini resolves a local alias, so its path may carry either name.
const geminiModel = "demo";
const message = { role: "user", content: "hi" };
const extensions = {
  signature: "fictional-signature",
  nested: { keep: true, list: [1, 2] },
};

/** A native body that already matches the plan, and the same body with its effort omitted. */
const bodies: Record<
  NativeChatProtocol,
  { model: string; complete: Record<string, unknown>; restored: Record<string, unknown> }
> = {
  "openai-chat": {
    model: upstreamModel,
    complete: {
      model: upstreamModel,
      messages: [message],
      reasoning_effort: "high",
      metadata: extensions,
    },
    restored: {
      model: upstreamModel,
      messages: [message],
      metadata: extensions,
    },
  },
  "openai-responses": {
    model: upstreamModel,
    complete: {
      model: upstreamModel,
      input: [{ role: "user", content: [{ type: "input_text", text: "hi" }] }],
      reasoning: { effort: "high", summary: "auto" },
      include: ["reasoning.encrypted_content"],
      store: false,
      metadata: extensions,
    },
    // A sibling inside the effort's parent has to survive the restore.
    restored: {
      model: upstreamModel,
      input: [{ role: "user", content: [{ type: "input_text", text: "hi" }] }],
      reasoning: { summary: "auto" },
      include: ["reasoning.encrypted_content"],
      store: false,
      metadata: extensions,
    },
  },
  "anthropic-messages": {
    model: upstreamModel,
    complete: {
      model: upstreamModel,
      max_tokens: 1024,
      messages: [message],
      output_config: { effort: "high" },
      metadata: extensions,
    },
    restored: {
      model: upstreamModel,
      max_tokens: 1024,
      messages: [message],
      metadata: extensions,
    },
  },
  "gemini-generate-content": {
    model: geminiModel,
    complete: {
      contents: [message],
      generationConfig: {
        temperature: 0.5,
        thinkingConfig: { thinkingLevel: "HIGH", includeThoughts: true },
      },
      labels: extensions,
    },
    restored: {
      contents: [message],
      generationConfig: { temperature: 0.5, thinkingConfig: { includeThoughts: true } },
      labels: extensions,
    },
  },
};
const tamperedEffort: Record<NativeChatProtocol, Record<string, unknown>> = {
  "openai-chat": { reasoning_effort: "low" },
  "openai-responses": { reasoning: { effort: "low", summary: "auto" } },
  "anthropic-messages": { output_config: { effort: "low" } },
  "gemini-generate-content": {
    generationConfig: { thinkingConfig: { thinkingLevel: "LOW" } },
  },
};

/** The same JSON with irregular whitespace: unchanged bytes must reach the upstream as received. */
const spaced = (body: Record<string, unknown>) =>
  JSON.stringify(body).replace(/,/g, ", ").replace(/:/g, ": ");
const decode = (bytes: ArrayBuffer | null) =>
  new TextDecoder().decode(bytes ?? undefined);

async function effortFixture() {
  const upstream = recordingHttp(async () => Response.json({ ok: true }));
  const graph = await fixture(await temporaryDirectory(), cipher(), {
    http: upstream.http,
  });
  const provider = (
    await (
      await graph.command("/api/v1/graph-agent/custom-providers/create", {
        operationId: "effort-provider",
        name: "Effort",
        icon: null,
        offerings: [
          {
            name: "Site",
            offeringId: "site",
            routes: [
              { protocol: "openai-chat", baseUrl: "https://native.invalid/v1" },
              { protocol: "openai-responses", baseUrl: "https://native.invalid/v1" },
              { protocol: "anthropic-messages", baseUrl: "https://native.invalid/v1" },
              {
                protocol: "gemini-generate-content",
                baseUrl: "https://native.invalid/v1beta",
                requestRule: {
                  operation: "chat",
                  aliases: { [geminiModel]: upstreamModel },
                },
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
        providerId: provider.providerId,
        offeringId: "site",
        operationId: "effort-key",
        displayName: "Key",
        apiKey: fictionalSecret,
      })
    ).json()
  ).value as PublicConnection;
  const models = "/api/v1/graph-agent/models/";
  const snapshot = async () =>
    (await (await graph.app.request(models + "snapshot")).json())
      .value as GraphModelSnapshot;
  for (const [modelId, endpoints] of [
    [upstreamModel, ["openai-chat", "openai-responses", "anthropic-messages"]],
    [geminiModel, ["gemini-generate-content"]],
  ] as const) {
    const selection = {
      providerId: provider.providerId,
      accountId: account.accountId,
      modelId,
    };
    for (const [route, body] of [
      [
        "entries/edit",
        {
          selection,
          endpointSelection: { endpoints: [...endpoints] },
          change: { operation: "upsert", displayName: modelId, modelType: "text-llm" },
        },
      ],
      [
        "draft/save",
        {
          selection,
          scope: "account",
          changes: [
            { field: "reasoningMode", operation: "set", value: "effort" },
            { field: "effortLevels", operation: "set", value: ["low", "high"] },
          ],
          priceChanges: [],
          parameterChanges: [],
        },
      ],
    ] as const) {
      const response = await graph.command(models + route, {
        expectedSettingsRevision: (await snapshot()).settingsRevision,
        ...body,
      });
      expect(response.status, await response.clone().text()).toBe(200);
    }
  }
  const prepare = async (protocol: NativeChatProtocol) =>
    (
      await (
        await graph.command(chatPath + "/prepare", {
          selection: {
            providerId: provider.providerId,
            accountId: account.accountId,
            protocol,
            modelId: bodies[protocol].model,
          },
          expectedSettingsRevision: (await snapshot()).settingsRevision,
          expectedBindingRevision: account.routes.find(
            route => route.protocol === protocol,
          )!.bindingRevision,
          thinking: { thinkingEnabled: true, effort: "high" },
        })
      ).json()
    ).value.prepareId as string;
  const send = async (protocol: NativeChatProtocol, text: string, path?: string) =>
    graph.app.request(
      path ??
        (protocol === "gemini-generate-content"
          ? geminiChatPath(bodies[protocol].model, false)
          : nativeChatPaths[protocol]),
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "X-GraphAgent-Prepare-Id": await prepare(protocol),
        },
        body: text,
      },
    );
  return { attempts: upstream.attempts, prepare, send };
}

describe("native effort restore", () => {
  it.each(Object.keys(bodies) as NativeChatProtocol[])(
    "%s forwards matching bytes unchanged and adds only the planned effort",
    async protocol => {
      const { attempts, send } = await effortFixture();
      const { complete, restored } = bodies[protocol];
      // The original bytes, whitespace included, reach the upstream untouched.
      const text = spaced(complete);
      expect((await send(protocol, text)).status).toBe(200);
      expect(decode(attempts[0]!.bytes)).toBe(text);
      // Omitting the effort adds the planned field and leaves everything else as it was.
      expect((await send(protocol, JSON.stringify(restored))).status).toBe(200);
      expect(JSON.parse(decode(attempts[1]!.bytes))).toEqual(complete);
      // Unrelated metadata remains transparent, but Chat never authorized client tools.
      for (const extra of [
        { tools: [{ type: "function", name: "lookup" }] },
        { tool_choice: "required" },
        { enable_search: true },
        { enable_code_interpreter: true },
        { toolConfig: { functionCallingConfig: { mode: "ANY" } } },
      ]) {
        expect(
          (await send(protocol, JSON.stringify({ ...complete, ...extra }))).status,
        ).toBe(400);
      }
      const tampered = await send(
        protocol,
        JSON.stringify({ ...complete, ...tamperedEffort[protocol] }),
      );
      expect(tampered.status).toBe(400);
      expect(
        ((await tampered.json()) as { error: { message: string } }).error.message,
      ).toBe("请求体中的思考强度与准备上下文不符");
      expect(attempts).toHaveLength(2);
    },
  );

  it("sends the same Gemini body through both actions of one mapped path", async () => {
    const { attempts, send } = await effortFixture();
    const text = spaced(bodies["gemini-generate-content"].complete);
    // The path may name the local alias or the mapped upstream model, encoded as one segment.
    expect(
      (await send("gemini-generate-content", text, geminiChatPath(geminiModel, false)))
        .status,
    ).toBe(200);
    expect(
      (await send("gemini-generate-content", text, geminiChatPath(upstreamModel, true)))
        .status,
    ).toBe(200);
    expect(attempts.map(attempt => attempt.url)).toEqual([
      "https://native.invalid/v1beta/models/team%2Fflash:generateContent",
      "https://native.invalid/v1beta/models/team%2Fflash:streamGenerateContent?alt=sse",
    ]);
    // Only the path and the Accept header change; the body is not encoded again.
    for (const attempt of attempts) expect(decode(attempt.bytes)).toBe(text);
    expect(attempts[0]!.headers.accept).toBe("application/json");
    expect(attempts[1]!.headers.accept).toBe("text/event-stream, application/json");
  });

  it("sends the off value DeepSeek's Responses template carries when thinking is off", async () => {
    const upstream = recordingHttp(async () => Response.json({ ok: true }));
    const graph = await fixture(await temporaryDirectory(), cipher(), {
      http: upstream.http,
    });
    const connection = (
      await (
        await graph.command("/api/v1/accounts/connections/create", {
          providerId: "deepseek",
          offeringId: "deepseek-api-key",
          operationId: "deepseek-key",
          displayName: "DeepSeek",
          apiKey: fictionalSecret,
          routes: [],
        })
      ).json()
    ).value as PublicConnection;
    const accountId = connection.accountId;
    const models = "/api/v1/graph-agent/models/";
    const snapshot = async () =>
      (await (await graph.app.request(models + "snapshot")).json())
        .value as GraphModelSnapshot;
    const selection = {
      providerId: "deepseek",
      accountId,
      protocol: "openai-responses",
      modelId: "deepseek-reasoner",
    };
    const edited = await graph.command(models + "entries/edit", {
      expectedSettingsRevision: (await snapshot()).settingsRevision,
      selection,
      change: {
        operation: "upsert",
        displayName: "DeepSeek Reasoner",
        modelType: "text-llm",
      },
    });
    expect(edited.status, await edited.clone().text()).toBe(200);
    const bindingRevision = connection.routes.find(
      route => route.protocol === "openai-responses",
    )!.bindingRevision;
    const prepare = async () =>
      (
        await (
          await graph.command(chatPath + "/prepare", {
            selection,
            expectedSettingsRevision: (await snapshot()).settingsRevision,
            expectedBindingRevision: bindingRevision,
            thinking: { thinkingEnabled: false },
          })
        ).json()
      ).value as PrepareChatResult;
    const post = (body: unknown, prepareId: string) =>
      graph.app.request(nativeChatPaths["openai-responses"], {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "X-GraphAgent-Prepare-Id": prepareId,
        },
        body: JSON.stringify(body),
      });
    // The policy turns thinking off through the standard field; the template can be sent as it is.
    const template = await prepare();
    const { reasoning, ...rest } = template.body;
    expect(reasoning).toEqual({ effort: "none" });
    expect((await post(template.body, template.prepareId!)).status).toBe(200);
    expect(upstream.attempts.map(attempt => attempt.url)).toEqual([
      "https://api.deepseek.com/responses",
    ]);
    // Removing the value or choosing another one is refused; nothing is filled in for the client.
    for (const body of [rest, { ...template.body, reasoning: { effort: "high" } }]) {
      const rejected = await post(body, (await prepare()).prepareId!);
      expect(rejected.status).toBe(400);
    }
    expect(upstream.attempts).toHaveLength(1);
  });
});
