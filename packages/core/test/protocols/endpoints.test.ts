import { describe, expect, it } from "vitest";
import type {
  EndpointProtocol,
  ModelParameters,
  ModelRoute,
  ProtocolFamilyPolicy,
} from "@astra-conductor/contract/common";
import {
  buildBaseRequestPlan,
  codexModelPolicy,
  compileModelRequestPlan,
  deepSeekModelPolicy,
  genericModelPolicy,
  grokBuildModelPolicy,
  kimiApiKeyModelPolicy,
  modelAuthorization,
  previewModelChat,
  protocolRegistry,
  validateNativeBody,
  type Account,
  type RequestPlan,
} from "../../src/internal.js";
import { chatEffort, chatModel, chatSamples, sampleProtocols } from "./samples.js";

type SampleProtocol = (typeof sampleProtocols)[number];

const route = (
  protocol: EndpointProtocol,
  extra: Partial<ModelRoute> = {},
): ModelRoute => ({
  protocol,
  baseUrl: "https://relay.invalid/v1",
  protocolVersion: null,
  bindingRevision: "fictional-binding",
  ...extra,
});
const parameters: ModelParameters = {
  thinkingEnabled: true,
  effort: chatEffort.plan,
  contextWindow: null,
  maxOutputTokens: 100,
  temperature: 0.25,
  topP: 0.9,
};
/** A plan whose alias has already resolved to the upstream model. */
function plan(overrides: Partial<RequestPlan> = {}): RequestPlan {
  return {
    ...buildBaseRequestPlan(chatModel.local, { reasoningMode: "effort" }, parameters),
    upstreamModelId: chatModel.upstream,
    ...overrides,
  };
}
/** Thinking switched off by the user on a model that can reason. */
function off(): RequestPlan {
  return plan({
    chat: { thinkingActive: false },
    parameters: { ...parameters, thinkingEnabled: false, effort: null },
  });
}
const parts = (
  body: Record<string, unknown>,
  query = "",
  params: Record<string, string> = {},
) => ({
  params,
  query: new URLSearchParams(query),
  body,
});
const action = (model: string, name: string, query = "") =>
  // The host router decodes the path segment before the endpoint reads it.
  parts({ contents: [] }, query, { modelAction: model + ":" + name });
const search = (query: Record<string, string>) => {
  const text = new URLSearchParams(query).toString();
  return text ? "?" + text : "";
};

const restoredAlias: Record<SampleProtocol, Record<string, unknown>> = {
  "openai-chat": {
    ...chatSamples["openai-chat"].alias,
    model: chatModel.upstream,
    reasoning_effort: chatEffort.plan,
  },
  "openai-responses": {
    ...chatSamples["openai-responses"].alias,
    model: chatModel.upstream,
    reasoning: { summary: "auto", effort: chatEffort.plan },
  },
  "anthropic-messages": {
    ...chatSamples["anthropic-messages"].alias,
    model: chatModel.upstream,
    output_config: { effort: chatEffort.plan },
  },
  // Gemini names the model in the path, so only the effort is restored.
  "gemini-generate-content": {
    ...chatSamples["gemini-generate-content"].alias,
    generationConfig: {
      temperature: 0.5,
      thinkingConfig: { thinkingLevel: chatEffort.gemini },
    },
  },
};

describe.each(sampleProtocols)("%s endpoint", protocol => {
  const sample = chatSamples[protocol];
  const entry = protocolRegistry.resolveNativeChat(protocol);
  const bodyModel = entry.descriptor.modelIdLocation === "body";

  it("derives the draft path and both actions from one target", () => {
    const single = entry.endpoint.target(chatModel.upstream, false);
    const stream = entry.endpoint.target(chatModel.upstream, true);
    expect(single.relativePath).toBe(sample.upstreamPath);
    expect(stream.relativePath + search(stream.query)).toBe(sample.upstreamStreamPath);
    const input = {
      facts: { reasoningMode: "effort" as const },
      prompt: "hello",
      systemPrompt: "policy",
    };
    const draft = entry.endpoint.encode(plan(), { ...input, route: route(protocol) });
    expect(draft.relativePath).toBe(sample.upstreamPath);
    expect(draft.headers).toEqual({
      "content-type": "application/json",
      accept: "application/json",
    });
    expect(draft.query).toEqual({});
    const familyPolicy: ProtocolFamilyPolicy = { query: { tenant: "fictional" } };
    expect(
      entry.endpoint.encode(plan(), {
        ...input,
        route: route(protocol, { familyPolicy }),
      }).query,
    ).toEqual({
      tenant: "fictional",
    });
  });

  it("parses the model and the stream intent from the slots the protocol defines", () => {
    if (protocol === "gemini-generate-content") {
      expect(
        entry.endpoint.parse(action("models/team/flash", "generateContent")),
      ).toEqual({
        model: "models/team/flash",
        stream: false,
      });
      expect(
        entry.endpoint.parse(action("models/demo", "streamGenerateContent", "alt=sse")),
      ).toEqual({
        model: "models/demo",
        stream: true,
      });
      // A body model never selects the target.
      const ignored = parts({ contents: [], model: "other" }, "", {
        modelAction: "models/demo:generateContent",
      });
      expect(entry.endpoint.parse(ignored).model).toBe("models/demo");
      for (const [query, params, message] of [
        ["", { modelAction: "models/demo" }, "{model}"],
        ["", { modelAction: ":generateContent" }, "{model}"],
        ["", { modelAction: "models/demo:countTokens" }, "{model}"],
        ["", { modelAction: "models/demo:streamGenerateContent" }, "alt=sse"],
        ["alt=json", { modelAction: "models/demo:streamGenerateContent" }, "alt=sse"],
        [
          "alt=sse&key=leak",
          { modelAction: "models/demo:streamGenerateContent" },
          "alt=sse",
        ],
        [
          "alt=sse&alt=sse",
          { modelAction: "models/demo:streamGenerateContent" },
          "alt=sse",
        ],
        ["alt=sse", { modelAction: "models/demo:generateContent" }, "查询参数"],
      ] as const) {
        expect(
          () => entry.endpoint.parse(parts({ contents: [] }, query, params)),
          query,
        ).toThrow(message);
      }
      const streaming = parts({ contents: [], stream: true }, "alt=sse", {
        modelAction: "models/demo:streamGenerateContent",
      });
      expect(() => entry.endpoint.parse(streaming)).toThrow("stream");
      expect(() =>
        entry.endpoint.parse({ ...streaming, body: { systemInstruction: {} } }),
      ).toThrow("型号或输入");
      return;
    }
    expect(entry.endpoint.parse(parts(sample.request))).toEqual({
      model: chatModel.upstream,
      stream: false,
    });
    expect(entry.endpoint.parse(parts({ ...sample.request, stream: true }))).toEqual({
      model: chatModel.upstream,
      stream: true,
    });
    const missing = "缺少所选协议要求的型号或输入";
    const inputField = protocol === "openai-responses" ? "input" : "messages";
    for (const broken of [
      { ...sample.request, model: "" },
      { ...sample.request, model: 5 },
      { ...sample.request, stream: "yes" },
      { ...sample.request, [inputField]: 5 },
    ]) {
      expect(() => entry.endpoint.parse(parts(broken))).toThrow(missing);
    }
    expect(() => entry.endpoint.parse(parts(sample.request, "alt=sse"))).toThrow(
      "原生聊天接口不接受查询参数",
    );
  });

  it("returns an unmodified request unchanged and fills in only the planned fields", () => {
    expect(entry.endpoint.restore(sample.request, plan())).toBe(sample.request);
    const restored = entry.endpoint.restore(sample.alias, plan());
    expect(restored).toEqual(restoredAlias[protocol]);
    expect(sample.alias).toEqual(chatSamples[protocol].alias);
    expect(() => entry.endpoint.restore(sample.tampered, plan())).toThrow(
      "请求体中的思考强度与准备上下文不符",
    );
    const absent = "当前调用已关闭思考或不允许传递思考强度";
    // With thinking off nothing is written; only the local model name is still resolved.
    const offRestored = entry.endpoint.restore(sample.alias, off());
    if (bodyModel) {
      expect(offRestored).toEqual({ ...sample.alias, model: chatModel.upstream });
    } else {
      expect(offRestored).toBe(sample.alias);
    }
    expect(() => entry.endpoint.restore(sample.request, off())).toThrow(absent);
    const consumed = plan({ consumedParameters: ["effort"] });
    const consumedRestored = entry.endpoint.restore(sample.alias, consumed);
    if (bodyModel) {
      expect(consumedRestored).toEqual({ ...sample.alias, model: chatModel.upstream });
    } else {
      expect(consumedRestored).toBe(sample.alias);
    }
    expect(() => entry.endpoint.restore(sample.request, consumed)).toThrow(absent);
    const foreign = { ...sample.alias, model: "other" };
    if (bodyModel) {
      expect(() => entry.endpoint.restore(foreign, plan())).toThrow(
        "请求体中的模型标识与准备上下文不符",
      );
    } else {
      expect(entry.endpoint.restore(foreign, plan())).toEqual({
        ...restoredAlias[protocol],
        model: "other",
      });
    }
  });

  it("rejects a parent of the effort path that is not an object instead of replacing it", () => {
    const parents: Record<SampleProtocol, Record<string, unknown> | null> = {
      "openai-chat": null,
      "openai-responses": { reasoning: "high" },
      "anthropic-messages": { output_config: [] },
      "gemini-generate-content": { generationConfig: "x" },
    };
    const parent = parents[protocol];
    if (!parent) return;
    expect(() => entry.endpoint.restore({ ...sample.alias, ...parent }, plan())).toThrow(
      "请求体字段所在位置不是对象",
    );
    expect(() =>
      entry.endpoint.restore(
        { ...sample.alias, [Object.keys(parent)[0]!]: null },
        plan(),
      ),
    ).toThrow("请求体字段所在位置不是对象");
  });

  it("validates the body model, the thinking-off rules and a consumed effort", () => {
    const effort: Record<SampleProtocol, Record<string, unknown>> = {
      "openai-chat": { reasoning_effort: "high" },
      "openai-responses": { reasoning: { effort: "high" } },
      "anthropic-messages": { output_config: { effort: "high" } },
      "gemini-generate-content": {
        generationConfig: { thinkingConfig: { thinkingLevel: "HIGH" } },
      },
    };
    const base = bodyModel
      ? { model: chatModel.upstream, messages: [] }
      : { contents: [] };
    const validate = (body: Record<string, unknown>, next: RequestPlan) =>
      validateNativeBody(body, next, protocol);
    expect(() => validate({ ...base, ...effort[protocol] }, off())).toThrow();
    expect(() => validate(base, off())).not.toThrow();
    expect(() => validate({ ...base, ...effort[protocol] }, plan())).not.toThrow();
    expect(() =>
      validate(
        { ...base, ...effort[protocol] },
        plan({ consumedParameters: ["effort"] }),
      ),
    ).toThrow();
    if (bodyModel) {
      expect(() => validate({ ...base, model: "other" }, plan())).toThrow(
        expect.objectContaining({ code: "conflict" }),
      );
    }
  });
});

describe("native thinking-off declarations", () => {
  const disable = (protocol: EndpointProtocol) =>
    protocolRegistry.resolveNativeChat(protocol).endpoint.nativeDisable;
  it("names the constraint field of each endpoint that can turn thinking off by itself", () => {
    expect(disable("openai-chat")).toEqual({ field: "thinking.type", value: "disabled" });
    expect(disable("openai-responses")).toEqual({
      field: "reasoning.effort",
      value: "none",
    });
    expect(disable("anthropic-messages")).toEqual({
      field: "thinking.type",
      value: "disabled",
    });
    // Gemini turns thinking off through thinkingBudget, which the encoder writes itself.
    expect(disable("gemini-generate-content")).toBeUndefined();
  });

  it("drops the thinking hint only when a policy requires the endpoint's declared value", () => {
    const hint = "thinking-display-disabled";
    const offParameters: ModelParameters = {
      thinkingEnabled: false,
      effort: null,
      contextWindow: null,
      maxOutputTokens: 512,
    };
    const warnings = (
      protocol: EndpointProtocol,
      policy?: Parameters<typeof compileModelRequestPlan>[0]["policy"],
    ) =>
      compileModelRequestPlan({
        providerId: "fictional",
        offeringId: "fictional",
        route: route(protocol),
        localModelId: "fictional-model",
        facts: { reasoningMode: "effort" },
        parameters: offParameters,
        policy,
      }).warnings.map(warning => warning.code);
    for (const protocol of sampleProtocols) {
      expect(warnings(protocol), protocol).toContain(hint);
    }
    for (const protocol of [
      "openai-chat",
      "openai-responses",
      "anthropic-messages",
    ] as const) {
      expect(warnings(protocol, deepSeekModelPolicy), protocol).not.toContain(hint);
    }
    // The same endpoint with another policy keeps the hint.
    expect(warnings("openai-responses", genericModelPolicy)).toContain(hint);
  });
});

describe("policies that require the endpoint's own off value", () => {
  const responses = protocolRegistry.resolveNativeChat("openai-responses").endpoint;
  const compile = (
    parameters: ModelParameters,
    policy: Parameters<typeof compileModelRequestPlan>[0]["policy"],
    extra: Partial<ModelRoute> = {},
  ) =>
    compileModelRequestPlan({
      providerId: "fictional",
      offeringId: "fictional",
      route: route("openai-responses", extra),
      localModelId: "fictional-model",
      facts: { reasoningMode: "effort" },
      parameters,
      policy,
    });
  const offParameters: ModelParameters = {
    thinkingEnabled: false,
    effort: null,
    contextWindow: null,
    maxOutputTokens: 512,
  };
  const onParameters: ModelParameters = {
    ...offParameters,
    thinkingEnabled: true,
    effort: "high",
  };
  const template: Record<string, unknown> = {
    model: "fictional-model",
    input: "hi",
    reasoning: { effort: "none" },
    store: false,
  };

  it("accepts the off value DeepSeek requires and refuses a missing or changed one", () => {
    const offPlan = compile(offParameters, deepSeekModelPolicy);
    expect(offPlan.constraints.requiredFields["reasoning.effort"]).toBe("none");
    expect(offPlan.chat?.suppressEffortField).toBe(true);
    expect(responses.restore(template, offPlan)).toBe(template);
    expect(() => validateNativeBody(template, offPlan, "openai-responses")).not.toThrow();
    // The off value is never filled in for the client and no other value is accepted.
    for (const reasoning of [undefined, { effort: "high" }]) {
      const body = { ...template, reasoning };
      expect(() => responses.restore(body, offPlan), JSON.stringify(reasoning)).toThrow();
      expect(() => validateNativeBody(body, offPlan, "openai-responses")).toThrow();
    }
    // Restore only judges the effort; a summary is still refused while thinking is off.
    const summarized = { ...template, reasoning: { effort: "none", summary: "auto" } };
    expect(responses.restore(summarized, offPlan)).toBe(summarized);
    expect(() => validateNativeBody(summarized, offPlan, "openai-responses")).toThrow();
  });

  it("keeps the exception with the policy, so a generic connection on the same host does not inherit it", () => {
    const generic = compile(offParameters, genericModelPolicy);
    expect(generic.constraints.requiredFields).toEqual({});
    expect(() => responses.restore(template, generic)).toThrow(
      "当前调用已关闭思考或不允许传递思考强度",
    );
  });

  it("refuses an effort the model template already consumed", () => {
    const consumed = compile(onParameters, deepSeekModelPolicy, {
      requestRule: { operation: "chat", consume: ["effort"] },
    });
    expect(consumed.consumedParameters).toContain("effort");
    const bare = { model: "fictional-model", input: "hi" };
    expect(responses.restore(bare, consumed)).toBe(bare);
    expect(() =>
      responses.restore({ ...bare, reasoning: { effort: "high" } }, consumed),
    ).toThrow("当前调用已关闭思考或不允许传递思考强度");
    expect(() =>
      validateNativeBody(
        { ...bare, reasoning: { effort: "high" } },
        consumed,
        "openai-responses",
      ),
    ).toThrow();
  });

  it("lets Codex and Grok policies act through generic constraints", () => {
    // Codex requires a non-empty instructions field.
    const codex = compile(
      { ...onParameters, effort: null, maxOutputTokens: null },
      codexModelPolicy,
    );
    expect(codex.constraints.requiredNonEmptyStrings).toContain("instructions");
    const codexBody = {
      model: "fictional-model",
      input: "hi",
      stream: true,
      store: false,
    };
    expect(() =>
      validateNativeBody({ ...codexBody, instructions: " " }, codex, "openai-responses"),
    ).toThrow("instructions");
    expect(() =>
      validateNativeBody(
        { ...codexBody, instructions: "policy" },
        codex,
        "openai-responses",
      ),
    ).not.toThrow();
    // Grok requires an include entry and pins the effort it selected.
    const grok = compileModelRequestPlan({
      providerId: "fictional",
      offeringId: "fictional",
      route: route("openai-responses"),
      localModelId: "grok-4.6",
      facts: { reasoningMode: "effort" },
      parameters: { ...onParameters, effort: null, maxOutputTokens: null },
      policy: grokBuildModelPolicy,
    });
    expect(grok.constraints.requiredArrayItems).toEqual({
      include: ["reasoning.encrypted_content"],
    });
    const grokBody = {
      model: "grok-4.6",
      input: "hi",
      stream: true,
      reasoning: { effort: "high" },
      include: ["other"],
    };
    expect(() => validateNativeBody(grokBody, grok, "openai-responses")).toThrow(
      "include",
    );
    expect(() =>
      validateNativeBody(
        { ...grokBody, include: ["reasoning.encrypted_content", "other"] },
        grok,
        "openai-responses",
      ),
    ).not.toThrow();
    // A required effort that is not an off value is still filled in when omitted.
    expect(responses.restore({ model: "grok-4.6", input: "hi" }, grok)).toEqual({
      model: "grok-4.6",
      input: "hi",
      reasoning: { effort: "high" },
    });
  });
});

const account: Account = {
  id: "fictional-kimi",
  provider: "moonshot",
  offeringId: "kimi-api-key",
  authMethod: "api-key",
  stableIdentity: "fictional-kimi",
  displayName: "Kimi",
  maskedIdentifier: "***",
  enabled: true,
  credentialState: "available",
  publicMetadata: {},
  createdAt: "2026-01-01",
  updatedAt: "2026-01-01",
};

describe("family rules composed with policies", () => {
  it("keeps the family version header when a policy replaces the credential header", () => {
    const headers = (extra: Partial<ModelRoute>) =>
      modelAuthorization(
        account,
        null,
        route("anthropic-messages", extra),
        undefined,
        "chat",
        undefined,
        kimiApiKeyModelPolicy,
      );
    expect(headers({})).toEqual({
      "anthropic-version": "2023-06-01",
      Authorization: "<redacted>",
    });
    expect(headers({ protocolVersion: "2024-10-01" })["anthropic-version"]).toBe(
      "2024-10-01",
    );
  });

  it("sends a bound family version and the family's default through the preview", () => {
    const preview = previewModelChat(
      account,
      route("anthropic-messages", { protocolVersion: "2023-06-01" }),
      "kimi-k3",
      { ...parameters, temperature: null, topP: null },
      undefined,
      { policy: kimiApiKeyModelPolicy },
    );
    expect(preview.headers["anthropic-version"]).toBe("2023-06-01");
    expect(preview.relativePath).toBe("messages");
  });
});
