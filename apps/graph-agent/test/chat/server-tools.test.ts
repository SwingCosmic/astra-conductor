import { describe, expect, it } from "vitest";
import {
  nativeChatPaths,
  prepareChatPath,
  type GraphModelSnapshot,
  type PrepareChatResult,
  type PublicConnection,
  type ServerToolCallingInput,
} from "@astra-conductor/contract/graph-agent";
import {
  cipher,
  fictionalSecret,
  fixture,
  temporaryDirectory,
} from "../helpers/graph-server.js";
import { recordingHttp } from "../helpers/recording-http.js";
import { resolveChatTools } from "../../src/server/chat/server-tools.js";

const models = "/api/v1/graph-agent/models/";
const search = { type: "web_search" };
const result = {
  id: "reply",
  status: "completed",
  output: [
    { type: "web_search_call", id: "search", status: "completed" },
    {
      type: "message",
      role: "assistant",
      content: [{ type: "output_text", text: "answer" }],
    },
  ],
};

async function setup(offeringId = "deepseek-api-key", qwenModel = "qwen4-max") {
  const providerId = offeringId === "deepseek-api-key" ? "deepseek" : "alibaba";
  const host =
    offeringId === "aliyun-token-plan"
      ? "token-plan.maas.qianwenaiapi.com"
      : "cn-beijing.maas.qianwenaiapi.com";
  const modelId = providerId === "deepseek" ? "deepseek-v4-pro" : qwenModel;
  const { attempts, http } = recordingHttp(({ method }) =>
    method === "GET" ? Response.json({ data: [{ id: modelId }] }) : Response.json(result),
  );
  const graph = await fixture(await temporaryDirectory(), cipher(), { http });
  async function command<T>(path: string, input: Record<string, unknown>) {
    const response = await graph.command(path, input);
    const body = await response.json();
    expect(body.ok, JSON.stringify(body.error)).toBe(true);
    return body.value as T;
  }
  const account = await command<PublicConnection>("/api/v1/accounts/connections/create", {
    providerId,
    offeringId,
    operationId: "create-" + offeringId,
    displayName: "Tools",
    apiKey: fictionalSecret,
    routes:
      providerId === "deepseek"
        ? []
        : [
            { protocol: "openai-chat", baseUrl: `https://${host}/compatible-mode/v1` },
            {
              protocol: "openai-responses",
              baseUrl: `https://${host}/compatible-mode/v1`,
            },
            {
              protocol: "anthropic-messages",
              baseUrl: `https://${host}/apps/anthropic/v1`,
              protocolVersion: "2023-06-01",
            },
          ],
  });
  const selection = { providerId, accountId: account.accountId, modelId };
  let snapshot = await command<GraphModelSnapshot>(models + "catalogs/refresh", {
    accountId: account.accountId,
  });
  async function save(serverToolCalling?: ServerToolCallingInput) {
    snapshot = await command<GraphModelSnapshot>(models + "draft/save", {
      selection,
      expectedSettingsRevision: snapshot.settingsRevision,
      target: "shared",
      scope: "account",
      modelType: "text-llm",
      changes: [],
      priceChanges: [],
      parameterChanges: [],
      ...(offeringId === "aliyun-api-key" && {
        endpointSelection: {
          endpoints: ["openai-chat", "openai-responses", "anthropic-messages"],
        },
      }),
      serverToolCalling,
    });
  }
  await save();
  attempts.length = 0;
  const input = (protocol = "openai-responses") => ({
    selection: { ...selection, protocol },
    expectedSettingsRevision: snapshot.settingsRevision,
    expectedBindingRevision: account.routes.find(r => r.protocol === protocol)!
      .bindingRevision,
  });
  const prepare = (protocol?: string, extra: Record<string, unknown> = {}) =>
    command<PrepareChatResult>(prepareChatPath, { ...input(protocol), ...extra });
  const post = (prepared: PrepareChatResult, body: unknown = prepared.body) =>
    graph.app.request(nativeChatPaths["openai-responses"], {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "X-GraphAgent-Prepare-Id": prepared.prepareId!,
      },
      body: JSON.stringify(body),
    });
  return {
    attempts,
    save,
    prepare,
    post,
  };
}

describe("single-turn Chat server tools", () => {
  it("pins one DeepSeek declaration, rejects changes and returns the native answer once", async () => {
    const { attempts, prepare, post, save } = await setup();
    const preview = await prepare("openai-responses", { previewOnly: true });
    expect(preview.prepareId).toBeUndefined();
    expect(preview.body.tools).toEqual([search]);
    expect(preview.serverTools?.matched).toMatchObject([
      { name: "web_search", activation: "declaration" },
    ]);
    expect(preview.systemPrompt).toContain("web_search");
    expect(preview.systemPrompt).toContain("Cite only real source URLs");
    const mismatch = await prepare("openai-chat");
    expect(mismatch.body).not.toHaveProperty("tools");
    expect(mismatch.systemPrompt).not.toMatch(/web_search|Cite only/);
    for (const extra of [
      { tools: undefined },
      { tools: [search, search] },
      { tools: [{ ...search, filters: {} }] },
      { tool_choice: "none" },
      { tools: [{ type: "function", name: "local" }] },
      { parallel_tool_calls: true },
    ]) {
      const prepared = await prepare();
      expect((await post(prepared, { ...prepared.body, ...extra })).status).toBe(400);
      expect((await post(prepared)).status).toBe(409);
    }
    expect(attempts).toHaveLength(0);
    const ready = await prepare();
    expect(await (await post(ready)).json()).toEqual(result);
    expect(attempts).toHaveLength(1);
    expect(JSON.parse(new TextDecoder().decode(attempts[0]!.bytes!)).instructions).toBe(
      ready.systemPrompt,
    );
    expect(JSON.parse(new TextDecoder().decode(attempts[0]!.bytes!)).tools).toEqual([
      search,
    ]);
    const stale = await prepare();
    await save({ enabled: false, tools: [] });
    expect((await post(stale)).status).toBe(409);
    expect((await prepare()).body).not.toHaveProperty("tools");
    expect(attempts).toHaveLength(1);
  });

  it("encodes the three Qwen API protocols, including dependent fetch and thinking restrictions", async () => {
    const { prepare, save, attempts } = await setup("aliyun-api-key");
    const chat = await prepare("openai-chat");
    expect(chat.body.enable_search).toBe(true);
    expect(chat.systemPrompt).toContain("web_search");
    expect(chat.systemPrompt).not.toMatch(/web_fetch|web_extractor/);
    expect(chat.body).not.toHaveProperty("tools");
    const responses = await prepare("openai-responses", {
      thinking: { thinkingEnabled: true },
    });
    const extra = [
      { type: "web_search_image" },
      { type: "image_search" },
      { type: "code_interpreter" },
    ];
    expect(responses.body.tools).toEqual([search, { type: "web_extractor" }, ...extra]);
    expect(responses.systemPrompt).toContain("Use web_extractor");
    expect(responses.serverTools?.matched.map(t => t.name)).toEqual([
      "web_search",
      "web_extractor",
      ...extra.map(t => t.type),
    ]);
    const off = await prepare("openai-responses", {
      thinking: { thinkingEnabled: false },
    });
    expect(off.body.tools).toEqual([search, ...extra]);
    expect(off.systemPrompt).not.toContain("web_extractor");
    expect(off.serverTools?.excluded).toContainEqual(
      expect.objectContaining({ name: "web_extractor", code: "adapter-unavailable" }),
    );
    const messages = await prepare("anthropic-messages");
    expect(messages.systemPrompt).toContain("Use web_fetch");
    expect(messages.body.tools).toEqual([
      { type: "web_search_20250305", name: "web_search" },
      { type: "web_fetch_20250910", name: "web_fetch" },
    ]);
    expect(messages.body.system).toEqual([
      { type: "text", text: expect.stringContaining("cc_entrypoint=cli") },
      { type: "text", text: messages.systemPrompt },
    ]);
    await save({
      enabled: true,
      tools: [{ name: "web_extractor", protocols: ["openai-responses"] }],
    });
    const lone = await prepare();
    expect(lone.body).not.toHaveProperty("tools");
    expect(lone.serverTools?.matched).toEqual([]);
    expect(lone.systemPrompt).not.toMatch(/web_extractor|Cite only/);
    expect(attempts).toHaveLength(0);
  });

  it("declares Token Plan built-ins for automatic selection independently of host tool permissions", async () => {
    const { prepare, post, save, attempts } = await setup("aliyun-token-plan");
    const known = [
      "web_search",
      "web_search_image",
      "image_search",
      "web_extractor",
      "code_interpreter",
    ];
    const notThinking = await prepare("openai-responses", {
      previewOnly: true,
      thinking: { thinkingEnabled: false },
    });
    expect(notThinking.body.tools).toEqual([
      search,
      { type: "web_search_image" },
      { type: "image_search" },
    ]);
    expect(notThinking.systemPrompt).not.toMatch(/web_extractor|code_interpreter/);
    expect(notThinking.serverTools?.excluded).toMatchObject([
      { name: "web_extractor", code: "adapter-unavailable" },
      {
        name: "code_interpreter",
        code: "adapter-unavailable",
        reason: expect.stringContaining("思考"),
      },
    ]);
    for (const disabled of [false, true]) {
      if (disabled) await save({ enabled: false, tools: [] });
      const prepared = await prepare();
      if (disabled) expect(prepared.body).not.toHaveProperty("tools");
      else expect(prepared.body.tools).toEqual(known.map(type => ({ type })));
      expect(prepared.serverTools?.matched.map(t => t.name)).toEqual(
        disabled ? [] : known,
      );
      expect(prepared.systemPrompt).toContain("model service may provide");
      if (disabled)
        expect(prepared.systemPrompt).not.toMatch(
          /web_search|Cite only|code_interpreter/,
        );
      else {
        for (const name of known) expect(prepared.systemPrompt).toContain(name);
        expect(prepared.systemPrompt).toContain("Avoid repeating a search");
      }
      expect((await post(prepared)).status).toBe(200);
    }
    expect(attempts).toHaveLength(2);
    const sent = attempts.map(req => JSON.parse(new TextDecoder().decode(req.bytes!)));
    expect(sent[0].tools).toEqual(known.map(type => ({ type })));
    expect(sent[0].instructions).toContain("web_extractor");
    expect(sent[1]).not.toHaveProperty("tools");
    expect(sent[1].instructions).not.toContain("web_extractor");
  });

  it("uses only declarations accepted by the selected Token Plan model", async () => {
    const { prepare } = await setup("aliyun-token-plan", "deepseek-v4-pro");
    const preview = await prepare("openai-responses", { previewOnly: true });
    expect(preview.body.tools).toEqual([search, { type: "web_extractor" }]);
    expect(preview.systemPrompt).toContain("Use web_extractor");
    expect(preview.systemPrompt).not.toMatch(
      /code_interpreter|web_search_image|image_search/,
    );
  });

  it("declares a standalone interpreter only on supported streaming Chat requests with thinking", async () => {
    const { prepare, save } = await setup("aliyun-api-key", "qwen3.5-plus");
    await save({
      enabled: true,
      tools: [
        { name: "code_interpreter", protocols: ["openai-chat", "openai-responses"] },
      ],
    });
    const chat = await prepare("openai-chat", { thinking: { thinkingEnabled: true } });
    expect(chat.body).toMatchObject({ enable_code_interpreter: true, stream: true });
    expect(chat.body).not.toHaveProperty("enable_search");
    const off = await prepare("openai-chat", { thinking: { thinkingEnabled: false } });
    expect(off.body).not.toHaveProperty("enable_code_interpreter");
    expect(off.serverTools?.excluded).toMatchObject([
      { name: "code_interpreter", code: "adapter-unavailable" },
    ]);
    expect((await prepare()).body.tools).toEqual([{ type: "code_interpreter" }]);
  });

  it("filters only effective names, detects forced local conflicts and keeps manually named automatic tools", async () => {
    const { prepare, save } = await setup();
    await save({
      enabled: true,
      tools: [
        { name: "web_search", standardName: "lookup", protocols: ["openai-responses"] },
        { name: "run_code", standardName: "web_search", protocols: ["openai-chat"] },
      ],
    });
    const preview = await prepare("openai-responses", { previewOnly: true });
    const local = [{ name: "lookup" }, { name: "other" }];
    expect(resolveChatTools(preview.serverTools!, [], local).localTools.kept).toEqual(
      local,
    );
    expect(
      resolveChatTools(preview.serverTools!, ["web_search"], local).localTools.kept,
    ).toEqual([local[1]]);
    expect(() =>
      resolveChatTools(preview.serverTools!, ["web_search"], local, "lookup"),
    ).toThrow("强制指定");
    const manual = await prepare("openai-chat");
    expect(manual.serverTools?.matched).toMatchObject([
      { name: "run_code", standardName: "web_search", activation: "automatic" },
    ]);
    expect(manual.body).not.toHaveProperty("tools");
    expect(manual.systemPrompt).toContain("run_code");
    expect(manual.systemPrompt).not.toContain("web_search");
  });
});
