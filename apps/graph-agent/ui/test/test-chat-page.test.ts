import { describe, expect, it, vi, beforeEach } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import type {
  ChatCandidatesSnapshot,
  IGraphAgentService,
  PrepareChatResult,
} from "@astra-conductor/contract/graph-agent";
import { ICON_ASSET_META } from "@astra-conductor/shared-ui";
import { graphServiceKey } from "../src/services/graph-agent-service";
import TestChatPage from "../src/pages/TestChatPage.vue";

function makeCandidates(
  overrides: Partial<ChatCandidatesSnapshot> = {},
): ChatCandidatesSnapshot {
  return {
    instanceId: "inst-1",
    contextId: "ctx-1",
    settingsRevision: "set-1",
    generatedAt: "2026-12-15T00:00:00Z",
    accounts: [
      {
        providerId: "openai",
        providerDisplayName: "OpenAI",
        providerIconKey: "openai",
        offeringId: "openai-api-key",
        offeringDisplayName: "OpenAI API Key",
        accountId: "acc-oa-1",
        accountDisplayName: "Work OpenAI",
        discoveryMode: "protocol-native",
        catalog: {
          state: "ready",
          catalogRevision: "cat-1",
          fetchedAt: "2026-12-15T00:00:00Z",
          stale: false,
        },
        refreshing: false,
        incomplete: false,
        access: { state: "enabled" },
        refresh: { state: "enabled" },
        models: [
          {
            modelId: "gpt-5-demo",
            displayName: "GPT-5 Demo",
            presence: "remote",
            endpoints: [
              {
                protocol: "openai-responses",
                protocolFamily: "openai",
                label: "OpenAI Responses",
                relativePath: "responses",
                bindingRevision: "bind-oa-resp",
                reasoningMode: "effort",
                reasoningOutputMode: "summary",
                // 服务端按由低到高返回档位，前端不再自行排序。
                effortLevels: ["low", "medium", "high", "max"],
                defaultEffort: "medium",
                defaultThinkingEnabled: true,
                contextWindow: 128000,
                maxOutputTokens: 8192,
                parameters: {
                  thinkingEnabled: true,
                  effort: "medium",
                  contextWindow: 128000,
                  maxOutputTokens: 8192,
                },
              },
              {
                protocol: "openai-chat",
                protocolFamily: "openai",
                label: "OpenAI Chat Completions",
                relativePath: "chat/completions",
                bindingRevision: "bind-oa-chat",
                reasoningMode: "effort",
                reasoningOutputMode: "none",
                effortLevels: ["low", "high"],
                defaultEffort: "low",
                defaultThinkingEnabled: true,
                contextWindow: 128000,
                maxOutputTokens: 4096,
                parameters: {
                  thinkingEnabled: true,
                  effort: "low",
                  contextWindow: 128000,
                  maxOutputTokens: 4096,
                },
              },
            ],
          },
          {
            modelId: "plain-text-demo",
            displayName: "Plain Text Demo",
            presence: "remote",
            endpoints: [
              {
                protocol: "openai-chat",
                protocolFamily: "openai",
                label: "OpenAI Chat Completions",
                relativePath: "chat/completions",
                bindingRevision: "bind-oa-chat",
                reasoningMode: "none",
                reasoningOutputMode: "none",
                effortLevels: [],
                defaultEffort: null,
                defaultThinkingEnabled: false,
                contextWindow: 64000,
                maxOutputTokens: 4096,
                parameters: {
                  thinkingEnabled: false,
                  effort: null,
                  contextWindow: 64000,
                  maxOutputTokens: 4096,
                },
              },
            ],
          },
        ],
      },
      {
        providerId: "anthropic",
        providerDisplayName: "Anthropic",
        providerIconKey: "anthropic",
        offeringId: "anthropic-api-key",
        offeringDisplayName: "Anthropic API",
        accountId: "acc-an-1",
        accountDisplayName: "Personal Claude",
        discoveryMode: "protocol-native",
        catalog: { state: "not-loaded" },
        refreshing: false,
        incomplete: false,
        access: { state: "enabled" },
        refresh: { state: "enabled" },
        models: [
          {
            modelId: "claude-native-demo",
            displayName: "Claude Native Demo",
            presence: "manual",
            endpoints: [
              {
                protocol: "anthropic-messages",
                protocolFamily: "anthropic",
                label: "Anthropic Messages",
                relativePath: "messages",
                bindingRevision: "bind-an-msg",
                reasoningMode: "native-state",
                reasoningOutputMode: "summary",
                effortLevels: [],
                defaultEffort: null,
                defaultThinkingEnabled: true,
                contextWindow: 200000,
                maxOutputTokens: 8192,
                parameters: {
                  thinkingEnabled: true,
                  effort: null,
                  contextWindow: 200000,
                  maxOutputTokens: 8192,
                },
              },
            ],
          },
        ],
      },
    ],
    ...overrides,
  };
}

function makePreviewResult(
  overrides: Partial<PrepareChatResult> = {},
): PrepareChatResult {
  return {
    prepareId: "00000000-0000-4000-8000-000000000001",
    expiresAt: "2026-12-15T00:05:00Z",
    instanceId: "inst-1",
    contextId: "ctx-1",
    selection: {
      providerId: "openai",
      accountId: "acc-oa-1",
      modelId: "gpt-5-demo",
      protocol: "openai-responses",
    },
    bindingRevision: "bind-oa-resp",
    settingsRevision: "set-1",
    protocol: "openai-responses",
    method: "POST",
    baseUrl: "https://api.example.invalid/v1",
    relativePath: "responses",
    upstreamModelId: "gpt-5-demo",
    consumedParameters: [],
    effectiveThinking: {
      reasoningMode: "effort",
      thinkingEnabled: true,
      effort: "medium",
    },
    systemPrompt:
      "[Host Policy & Identity]\nYou are the assistant in GraphAgent Chat mode.",
    environment: {
      localTime: "2026-12-15 22:00:00",
      timeZone: "Asia/Shanghai",
      platform: "win32",
      arch: "x64",
      hostRuntime: "web",
      mode: "chat",
      securityPolicy: "chat-restricted",
      providerId: "openai",
      offeringId: "openai-api-key",
      modelId: "gpt-5-demo",
      protocol: "openai-responses",
      contextWindow: 128000,
      maxOutputTokens: 8192,
    },
    headers: { "content-type": "application/json" },
    body: {
      model: "gpt-5-demo",
      instructions:
        "[Host Policy & Identity]\nYou are the assistant in GraphAgent Chat mode.",
      input: [
        {
          role: "user",
          content: [{ type: "input_text", text: "Hello from GraphAgent." }],
        },
      ],
      reasoning: { effort: "medium" },
      store: false,
    },
    warnings: [],
    ...overrides,
  };
}

function createMockService(candidates: ChatCandidatesSnapshot) {
  const listChatCandidates = vi.fn(async () => ({
    ok: true as const,
    value: candidates,
  }));
  const prepareChat = vi.fn(async () => ({
    ok: true as const,
    value: makePreviewResult(),
  }));
  const refreshCatalog = vi.fn(async () => ({ ok: true as const, value: {} as never }));
  const nativeChat = vi.fn(async () => {
    const sse =
      'data: {"type":"response.output_text.delta","output_index":0,"content_index":0,"delta":"你好"}\n\n' +
      'data: {"type":"response.completed","response":{"output":[{"type":"message","role":"assistant","content":[{"type":"output_text","text":"你好"}]}]}}\n\n';
    return new Response(sse, {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });
  });
  const subscribe = vi.fn(() => () => undefined);
  const service = {
    listChatCandidates,
    prepareChat,
    refreshCatalog,
    nativeChat,
    subscribe,
  } as unknown as IGraphAgentService;
  return { service, listChatCandidates, prepareChat, refreshCatalog, nativeChat };
}

beforeEach(() => {
  window.localStorage.clear();
});

describe("TestChatPage (formal Chat mode)", () => {
  it("displays interleaved upstream calls and messages without a second host request", async () => {
    const { service, nativeChat } = createMockService(makeCandidates());
    nativeChat.mockResolvedValueOnce(
      Response.json({
        status: "completed",
        output: [
          { type: "web_search_call", id: "s", status: "completed" },
          {
            type: "message",
            id: "first",
            content: [{ type: "output_text", text: "查到两个来源" }],
          },
          { type: "code_interpreter_call", id: "c", status: "completed", output: "42" },
          {
            type: "message",
            id: "second",
            content: [{ type: "output_text", text: "计算结果是42" }],
          },
        ],
      }),
    );
    const wrapper = mount(TestChatPage, {
      global: { provide: { [graphServiceKey as symbol]: service } },
    });
    await flushPromises();
    await wrapper.find("textarea").setValue("先查询再计算");
    await wrapper.find("form.ai-composer-wrap").trigger("submit");
    await flushPromises();
    expect(nativeChat).toHaveBeenCalledTimes(1);
    expect(wrapper.findAll('[data-kind="server-tool"]')).toHaveLength(2);
    expect(wrapper.text()).toMatch(/联网搜索.*查到两个来源.*代码解释器.*计算结果是42/s);
    wrapper.unmount();
  });

  it("shows allowed and excluded tools, one expandable result and upstream usage with no follow-up", async () => {
    const { service, prepareChat, nativeChat } = createMockService(makeCandidates());
    const serverTools: NonNullable<PrepareChatResult["serverTools"]> = {
      enabled: true,
      protocol: "openai-responses",
      matched: [
        {
          name: "web_search",
          label: "联网搜索",
          source: "preset",
          activation: "declaration",
        },
      ],
      excluded: [
        {
          name: "code_interpreter",
          source: "preset",
          code: "protocol-mismatch",
          reason: "仅适用于其他协议",
        },
      ],
    };
    prepareChat.mockImplementation(async () => ({
      ok: true,
      value: makePreviewResult({ serverTools }),
    }));
    nativeChat.mockResolvedValueOnce(
      Response.json({
        status: "completed",
        output: [
          {
            type: "web_search_call",
            id: "s1",
            status: "completed",
            action: { sources: [{ url: "https://example.org/", title: "Source" }] },
          },
        ],
        usage: { server_tool_use: { tool_search: 1 } },
      }),
    );
    const wrapper = mount(TestChatPage, {
      global: { provide: { [graphServiceKey as symbol]: service } },
    });
    await flushPromises();
    await wrapper
      .findAll("button")
      .find(b => b.text().includes("环境与请求预览"))!
      .trigger("click");
    await flushPromises();
    const drawer = wrapper.get(".preview-drawer");
    expect(drawer.text()).toContain("随请求声明");
    expect(drawer.text()).toContain("仅适用于其他协议");
    await wrapper.find("textarea").setValue("查询");
    await wrapper.find("form.ai-composer-wrap").trigger("submit");
    await flushPromises();
    expect(nativeChat).toHaveBeenCalledTimes(1);
    expect(wrapper.text()).toContain("搜索 1 次");
    expect(wrapper.findAll('[data-kind="server-tool"]')).toHaveLength(1);
    await wrapper.get(".ai-activity__summary").trigger("click");
    expect(wrapper.get(".ai-activity__result a").attributes("href")).toBe(
      "https://example.org/",
    );
    expect(drawer.text()).toContain("自身提示词");
    wrapper.unmount();
  });

  it("renders formal Chat header without security policy selector, allows provider/model/protocol switching, and hides thinking for none & native-state", async () => {
    const { service, refreshCatalog } = createMockService(makeCandidates());
    const wrapper = mount(TestChatPage, {
      global: { provide: { [graphServiceKey as symbol]: service } },
    });
    await flushPromises();

    expect(wrapper.find("h1").text()).toBe("对话");
    expect(wrapper.text()).toContain("Chat 模式");
    // Security policy selector is hidden in Chat mode
    expect(wrapper.text()).not.toContain("安全策略选择");

    // Default model is GPT-5 Demo (effort mode) -> thinking trigger visible with capitalized English label
    expect(wrapper.find(".model-picker-trigger").text()).toContain("GPT-5 Demo");
    expect(wrapper.find(".thinking-trigger").exists()).toBe(true);
    expect(wrapper.find(".thinking-trigger").text()).toContain("Medium");
    // Brand icons resolve to provider marks (not raw protocol string "openai")
    expect(wrapper.find('.model-picker-trigger img[src="openai"]').exists()).toBe(false);
    expect(wrapper.find(".model-picker-trigger .provider-mark").exists()).toBe(true);
    expect(wrapper.find(".protocol-icon-trigger .brand-glyph").exists()).toBe(true);

    // Effort slider follows the server-provided order, from low (index 0) to max (index 3)
    await wrapper.find(".thinking-trigger").trigger("click");
    const slider = wrapper.get<HTMLInputElement>(".thinking-range-input");
    expect(slider.element.value).toBe("1"); // "medium" is index 1 in [low, medium, high, max]
    await slider.setValue("0");
    expect(wrapper.find(".thinking-trigger").text()).toContain("Low");
    await slider.setValue("3");
    expect(wrapper.find(".thinking-trigger").text()).toContain("Max");
    await wrapper.find(".thinking-trigger").trigger("click");

    // Open protocol icon dropdown and switch to openai-chat
    await wrapper.find(".protocol-icon-trigger").trigger("click");
    const protoOpts = wrapper.findAll(".protocol-option");
    expect(protoOpts).toHaveLength(2);
    await protoOpts[1]!.trigger("click");
    expect(wrapper.find(".protocol-icon-trigger").attributes("title")).toContain(
      "OpenAI Chat Completions",
    );

    // Open thinking popover: standard toggle switch + slider + reset
    await wrapper.find(".thinking-trigger").trigger("click");
    const switchBtn = wrapper.find('button[role="switch"]');
    expect(switchBtn.attributes("aria-checked")).toBe("true");
    await switchBtn.trigger("click");
    expect(switchBtn.attributes("aria-checked")).toBe("false");
    expect(wrapper.find(".thinking-trigger").text()).toContain("思考关");

    // Preserve draft across model switches
    const textarea = wrapper.find("textarea");
    await textarea.setValue("草稿必须保留");

    // Open model selector, switch to Plain Text Demo (reasoningMode = none) -> thinking control completely hidden
    await wrapper.find(".model-picker-trigger").trigger("click");
    const modelButtons = wrapper.findAll(".model-row-btn");
    const plainBtn = modelButtons.find(b => b.text().includes("Plain Text Demo"))!;
    await plainBtn.trigger("click");
    expect(wrapper.find(".thinking-trigger").exists()).toBe(false);
    expect((wrapper.find("textarea").element as HTMLTextAreaElement).value).toBe(
      "草稿必须保留",
    );

    // Open model selector -> inline refresh for not-loaded Anthropic account + select native-state model
    await wrapper.find(".model-picker-trigger").trigger("click");
    await wrapper.find(".inline-refresh-btn").trigger("click");
    expect(refreshCatalog).toHaveBeenCalledWith({
      instanceId: "inst-1",
      contextId: "ctx-1",
      accountId: "acc-an-1",
    });

    const nativeBtn = wrapper
      .findAll(".model-row-btn")
      .find(b => b.text().includes("Claude Native Demo"))!;
    await nativeBtn.trigger("click");
    // native-state also shows nothing for thinking
    expect(wrapper.find(".thinking-trigger").exists()).toBe(false);
  });

  it("opens Environment & Request Preview drawer and sends via prepareChat + single-header nativeChat while locking controls during streaming", async () => {
    let release!: () => void;
    const gate = new Promise<void>(r => {
      release = r;
    });
    const { service, prepareChat, nativeChat } = createMockService(makeCandidates());
    nativeChat.mockImplementationOnce(async () => {
      const enc = new TextEncoder();
      return new Response(
        new ReadableStream({
          async start(controller) {
            controller.enqueue(
              enc.encode(
                'data: {"type":"response.output_text.delta","output_index":0,"content_index":0,"delta":"流式回复"}\n\n',
              ),
            );
            await gate;
            controller.enqueue(
              enc.encode(
                'data: {"type":"response.completed","response":{"output":[{"type":"message","role":"assistant","content":[{"type":"output_text","text":"流式回复"}]}]}}\n\n',
              ),
            );
            controller.close();
          },
        }),
        { status: 200, headers: { "content-type": "text/event-stream" } },
      );
    });

    const wrapper = mount(TestChatPage, {
      global: { provide: { [graphServiceKey as symbol]: service } },
    });
    await flushPromises();

    // Open preview drawer
    const previewBtn = wrapper
      .findAll("button")
      .find(b => b.text().includes("环境与请求预览"))!;
    await previewBtn.trigger("click");
    await flushPromises();
    expect(prepareChat).toHaveBeenCalledWith(
      expect.objectContaining({ previewOnly: true }),
    );
    expect(wrapper.find(".preview-drawer").text()).toContain("GraphAgent Chat mode");

    // Send a message -> controls lock during streaming
    await wrapper.find("textarea").setValue("你好");
    await wrapper.find("form.ai-composer-wrap").trigger("submit");
    await flushPromises();

    expect(wrapper.find(".model-picker-trigger").attributes("disabled")).toBeDefined();
    expect(wrapper.find(".protocol-icon-trigger").attributes("disabled")).toBeDefined();
    expect(wrapper.find(".thinking-trigger").attributes("disabled")).toBeDefined();
    expect(nativeChat).toHaveBeenCalledWith(
      expect.objectContaining({
        prepareId: "00000000-0000-4000-8000-000000000001",
        protocol: "openai-responses",
      }),
      expect.any(AbortSignal),
    );

    // Finish stream -> controls unlock and previous reply + frozen metadata remain when switching models
    release();
    await flushPromises();
    expect(wrapper.find(".model-picker-trigger").attributes("disabled")).toBeUndefined();
    expect(wrapper.find(".sent-meta-strip").text()).toContain("GPT-5 Demo");

    await wrapper.find(".model-picker-trigger").trigger("click");
    await wrapper
      .findAll(".model-row-btn")
      .find(b => b.text().includes("Plain Text Demo"))!
      .trigger("click");
    // Frozen metadata still reflects the sent model
    expect(wrapper.find(".sent-meta-strip").text()).toContain("GPT-5 Demo");
  });

  it("keeps composer visible with disabled send button and shows actionable empty state when no callable models exist", async () => {
    const empty = makeCandidates({
      accounts: [
        {
          providerId: "openai",
          providerDisplayName: "OpenAI",
          offeringId: "openai-api-key",
          offeringDisplayName: "OpenAI API Key",
          accountId: "acc-empty",
          accountDisplayName: "Empty Account",
          discoveryMode: "protocol-native",
          catalog: { state: "not-loaded" },
          refreshing: false,
          incomplete: false,
          access: { state: "enabled" },
          refresh: { state: "enabled" },
          models: [],
        },
      ],
    });
    const { service } = createMockService(empty);
    const wrapper = mount(TestChatPage, {
      global: { provide: { [graphServiceKey as symbol]: service } },
    });
    await flushPromises();

    expect(wrapper.text()).toContain("暂无可用模型");
    expect(wrapper.text()).toContain("尚未读取远端模型目录");
    expect(wrapper.find("textarea").exists()).toBe(true);
    expect(wrapper.find(".ai-send-button").attributes("disabled")).toBeDefined();
  });

  it("prefers model family icon over provider icon in chat picker rows and trigger, falling back to provider icon when missing", async () => {
    const candidates = makeCandidates({
      accounts: [
        {
          providerId: "openrouter",
          providerDisplayName: "OpenRouter",
          providerIconKey: "openrouter",
          offeringId: "openrouter-api-key",
          offeringDisplayName: "OpenRouter API",
          accountId: "acc-or-1",
          accountDisplayName: "OpenRouter Main",
          discoveryMode: "vendor-full",
          catalog: {
            state: "ready",
            catalogRevision: "cat-or",
            fetchedAt: "2026-12-15T00:00:00Z",
            stale: false,
          },
          refreshing: false,
          incomplete: false,
          access: { state: "enabled" },
          refresh: { state: "enabled" },
          models: [
            {
              modelId: "anthropic/claude-opus-5-5",
              displayName: "Claude Opus 5.5",
              family: "Claude",
              familyIconKey: "claude",
              presence: "remote",
              endpoints: makeCandidates().accounts[0]!.models[0]!.endpoints,
            },
            {
              modelId: "tencent/hunyuan-turbo",
              displayName: "Hunyuan Turbo",
              family: "Hunyuan",
              familyIconKey: "hunyuan",
              presence: "remote",
              endpoints: makeCandidates().accounts[0]!.models[0]!.endpoints,
            },
          ],
        },
      ],
    });
    const { service } = createMockService(candidates);
    const wrapper = mount(TestChatPage, {
      global: { provide: { [graphServiceKey as symbol]: service } },
    });
    await flushPromises();

    // Auto-selected first model (Claude) shows claude color icon in trigger pill
    expect(wrapper.get(".model-picker-trigger img").attributes("src")).toBe(
      ICON_ASSET_META.claude?.light,
    );

    // Open model picker popover
    await wrapper.get(".model-picker-trigger").trigger("click");
    const rows = wrapper.findAll(".model-row-btn");
    expect(rows).toHaveLength(2);
    // Row 1: Claude family icon
    expect(rows[0]!.get("img").attributes("src")).toBe(ICON_ASSET_META.claude?.light);
    // Row 2: Unsupplemented hunyuan falls back to OpenRouter monochrome mask
    expect(rows[1]!.find(".brand-glyph--mask").exists()).toBe(true);
    expect(rows[1]!.find("img").exists()).toBe(false);

    // Select Row 2 -> trigger falls back to OpenRouter provider icon
    await rows[1]!.trigger("click");
    expect(wrapper.find(".model-picker-trigger .brand-glyph--mask").exists()).toBe(true);
    wrapper.unmount();
  });

  it("selects a Gemini GenerateContent endpoint and sends through the streaming path action", async () => {
    const selection = {
      providerId: "google",
      accountId: "acc-gm-1",
      modelId: "gemini-2.5-flash",
      protocol: "gemini-generate-content" as const,
    };
    const candidates = makeCandidates({
      accounts: [
        {
          providerId: "google",
          providerDisplayName: "Google Gemini",
          providerIconKey: "gemini",
          offeringId: "gemini-api-key",
          offeringDisplayName: "Gemini API Key",
          accountId: "acc-gm-1",
          accountDisplayName: "Personal Gemini",
          discoveryMode: "protocol-native",
          catalog: {
            state: "ready",
            catalogRevision: "cat-gm",
            fetchedAt: "2026-12-15T00:00:00Z",
            stale: false,
          },
          refreshing: false,
          incomplete: false,
          access: { state: "enabled" },
          refresh: { state: "enabled" },
          models: [
            {
              modelId: "gemini-2.5-flash",
              displayName: "Gemini 2.5 Flash",
              presence: "remote",
              endpoints: [
                {
                  protocol: "gemini-generate-content",
                  protocolFamily: "gemini",
                  label: "Gemini GenerateContent",
                  relativePath: "models/{model}:generateContent",
                  bindingRevision: "bind-gm-gen",
                  reasoningMode: "effort",
                  reasoningOutputMode: "summary",
                  effortLevels: ["low", "high"],
                  defaultEffort: "low",
                  defaultThinkingEnabled: true,
                  contextWindow: 1048576,
                  maxOutputTokens: 65536,
                  parameters: {
                    thinkingEnabled: true,
                    effort: "low",
                    contextWindow: 1048576,
                    maxOutputTokens: 65536,
                  },
                },
              ],
            },
          ],
        },
      ],
    });
    const systemPrompt =
      "[Host Policy & Identity]\nYou are the assistant in GraphAgent Chat mode.";
    const { service, prepareChat, nativeChat } = createMockService(candidates);
    prepareChat.mockResolvedValue({
      ok: true as const,
      value: makePreviewResult({
        selection,
        bindingRevision: "bind-gm-gen",
        protocol: "gemini-generate-content",
        baseUrl: "https://generativelanguage.googleapis.com/v1beta",
        relativePath: "models/gemini-2.5-flash:generateContent",
        upstreamModelId: "gemini-2.5-flash",
        systemPrompt,
        environment: {
          ...makePreviewResult().environment,
          providerId: "google",
          offeringId: "gemini-api-key",
          modelId: "gemini-2.5-flash",
          protocol: "gemini-generate-content",
        },
        body: {
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: "user", parts: [{ text: "Hello from GraphAgent." }] }],
          generationConfig: {
            thinkingConfig: { thinkingLevel: "LOW", includeThoughts: true },
          },
        },
      }),
    });
    nativeChat.mockImplementationOnce(
      async () =>
        new Response(
          'data: {"candidates":[{"content":{"parts":[{"text":"思考摘要","thought":true}],"role":"model"},"index":0}]}\n\n' +
            'data: {"candidates":[{"content":{"parts":[{"text":"Gemini 的回答"}],"role":"model"},"index":0,"finishReason":"STOP"}]}\n\n',
          { status: 200, headers: { "content-type": "text/event-stream" } },
        ),
    );
    const wrapper = mount(TestChatPage, {
      global: { provide: { [graphServiceKey as symbol]: service } },
    });
    await flushPromises();

    // The registered Gemini endpoint is selectable and names itself on the protocol trigger.
    expect(wrapper.find(".model-picker-trigger").text()).toContain("Gemini 2.5 Flash");
    expect(wrapper.find(".protocol-icon-trigger").attributes("title")).toContain(
      "Gemini GenerateContent",
    );

    await wrapper.find("textarea").setValue("你好");
    await wrapper.find("form.ai-composer-wrap").trigger("submit");
    await flushPromises();

    expect(prepareChat).toHaveBeenCalledWith(expect.objectContaining({ selection }));
    // Gemini names the model and the streaming action in the URL; its body has no stream field.
    expect(nativeChat).toHaveBeenCalledWith(
      {
        prepareId: "00000000-0000-4000-8000-000000000001",
        protocol: "gemini-generate-content",
        model: "gemini-2.5-flash",
        stream: true,
        body: {
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: "user", parts: [{ text: "你好" }] }],
          generationConfig: {
            thinkingConfig: { thinkingLevel: "LOW", includeThoughts: true },
          },
        },
      },
      expect.any(AbortSignal),
    );
    expect(wrapper.text()).toContain("Gemini 的回答");
    expect(wrapper.find(".sent-meta-strip").text()).toContain("Gemini 2.5 Flash");
    expect(wrapper.find(".model-picker-trigger").attributes("disabled")).toBeUndefined();
    wrapper.unmount();
  });
});
