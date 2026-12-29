import { describe, expect, it, vi, beforeEach } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import type {
  ChatCandidatesSnapshot,
  IGraphAgentService,
  PrepareChatResult,
} from "@astra-conductor/contract/graph-agent";
import {
  ICON_ASSET_META,
  THEME_PRESETS,
  disposeThemeRuntime,
  selectTheme,
  setThemeMode,
} from "@astra-conductor/shared-ui";
import { graphServiceKey } from "../src/services/graph-agent-service";
import {
  advanceActivityTimeline,
  appendDelta,
  createActivityTimelineState,
  finishActivityTimeline,
  finishContent,
  toAssistantMessages,
} from "../src/components/test-chat/chat-content";
import { formatWorkDuration } from "../src/components/test-chat/chat-duration";
import { parseSafeExternalHref } from "../src/components/test-chat/chat-links";
import {
  isSupportedChatShikiThemeId,
  resolveChatShikiThemeId,
} from "../src/components/test-chat/chat-markdown";
import { resolveToolMeta } from "../src/components/test-chat/chat-tool-meta";
import TestChatPage from "../src/pages/TestChatPage.vue";

// happy-dom 没有 Vite 静态资源服务器，直接从安装包加载同一份 Oniguruma WASM。
vi.mock("shiki/onig.wasm?init", async () => {
  const { readFile } = await import("node:fs/promises");
  const { createRequire } = await import("node:module");
  const wasm = await readFile(createRequire(import.meta.url).resolve("shiki/onig.wasm"));
  return {
    default: async (imports: WebAssembly.Imports) =>
      (await WebAssembly.instantiate(wasm, imports)).instance,
  };
});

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
    // 1 user message + 2 collapsed work-span groups + 2 text reply bubbles
    expect(wrapper.findAll(".omnichat-message")).toHaveLength(5);
    expect(wrapper.findAll(".ai-activity-group")).toHaveLength(2);
    expect(wrapper.findAll('[data-kind="server-tool"]')).toHaveLength(2);
    expect(wrapper.findAll(".stream-message")).toHaveLength(2);
    for (const groupSummary of wrapper.findAll(".ai-activity-group__summary")) {
      expect(groupSummary.attributes("aria-expanded")).toBe("false");
      expect(groupSummary.text()).toMatch(/^已工作 \d+ 秒$/);
    }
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

    // Open model selector -> defaults to current provider (OpenAI); switch to Anthropic for inline refresh + native-state model
    await wrapper.find(".model-picker-trigger").trigger("click");
    expect(wrapper.find(".provider-switch-label").text()).toBe("OpenAI");
    await wrapper.find(".provider-switch-btn").trigger("click");
    const anthropicOpt = wrapper
      .findAll(".provider-option")
      .find(b => b.text().includes("Anthropic"))!;
    await anthropicOpt.trigger("click");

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

  it("defaults model picker to the selected model's provider and locates the selected model on open", async () => {
    const scrollSpy = vi.fn();
    const originalScrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrollSpy;
    try {
      const { service } = createMockService(makeCandidates());
      const wrapper = mount(TestChatPage, {
        global: { provide: { [graphServiceKey as symbol]: service } },
      });
      await flushPromises();

      // Open model picker when GPT-5 Demo (OpenAI) is selected -> defaults to OpenAI and scrolls to selected row
      await wrapper.get(".model-picker-trigger").trigger("click");
      await flushPromises();
      expect(wrapper.get(".provider-switch-label").text()).toBe("OpenAI");
      expect(wrapper.findAll(".model-account-group")).toHaveLength(1);
      expect(wrapper.get(".model-row-btn.is-selected").text()).toContain("GPT-5 Demo");
      expect(scrollSpy).toHaveBeenCalledTimes(1);

      // Switch to Anthropic and select Claude Native Demo
      await wrapper.get(".provider-switch-btn").trigger("click");
      await wrapper
        .findAll(".provider-option")
        .find(b => b.text().includes("Anthropic"))!
        .trigger("click");
      await wrapper
        .findAll(".model-row-btn")
        .find(b => b.text().includes("Claude Native Demo"))!
        .trigger("click");

      // Re-open model picker -> now defaults to Anthropic and locates Claude Native Demo
      scrollSpy.mockClear();
      await wrapper.get(".model-picker-trigger").trigger("click");
      await flushPromises();
      expect(wrapper.get(".provider-switch-label").text()).toBe("Anthropic");
      expect(wrapper.findAll(".model-account-group")).toHaveLength(1);
      expect(wrapper.get(".model-row-btn.is-selected").text()).toContain(
        "Claude Native Demo",
      );
      expect(scrollSpy).toHaveBeenCalledTimes(1);

      // User can still switch back to "全部供应商"
      await wrapper.get(".provider-switch-btn").trigger("click");
      await wrapper
        .findAll(".provider-option")
        .find(b => b.text().includes("全部供应商"))!
        .trigger("click");
      expect(wrapper.findAll(".model-account-group")).toHaveLength(2);
      wrapper.unmount();
    } finally {
      Element.prototype.scrollIntoView = originalScrollIntoView;
    }
  });

  it("keeps only the latest active step open, preserves manual opens, folds prior steps into '已工作' groups on each text reply, and ticks reasoning duration", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-29T12:00:00Z"));
    try {
      const encoder = new TextEncoder();
      let streamController!: ReadableStreamDefaultController<Uint8Array>;
      const pushEvent = (payload: Record<string, unknown>) => {
        streamController.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
      };
      const { service, nativeChat } = createMockService(makeCandidates());
      nativeChat.mockImplementationOnce(
        async () =>
          new Response(
            new ReadableStream({
              start(controller) {
                streamController = controller;
              },
            }),
            { status: 200, headers: { "content-type": "text/event-stream" } },
          ),
      );

      const wrapper = mount(TestChatPage, {
        global: { provide: { [graphServiceKey as symbol]: service } },
      });
      await flushPromises();
      await wrapper.find("textarea").setValue("分步执行");
      await wrapper.find("form.ai-composer-wrap").trigger("submit");
      await flushPromises();

      // 1. Reasoning arrives -> latest step auto-expands and ticks live duration in seconds
      pushEvent({
        type: "response.reasoning_summary_text.delta",
        item_id: "r1",
        output_index: 0,
        summary_index: 0,
        delta: "先思考第一步",
      });
      await flushPromises();
      expect(wrapper.get(".omnichat").attributes("data-omnichat-theme")).toBe(
        "graph-agent",
      );
      expect(wrapper.findAll(".omnichat-message")).toHaveLength(2);
      const activityRow = wrapper.findAll(".omnichat-message")[1]!;
      expect(activityRow.classes()).toContain("omnichat-message--plain");
      expect(activityRow.classes()).toContain("omnichat-message--compact");
      expect(activityRow.find(".omnichat-message__bubble").exists()).toBe(false);
      expect(wrapper.get(".ai-activity__summary").attributes("aria-expanded")).toBe(
        "true",
      );
      expect(wrapper.get(".ai-activity__summary").text()).toContain("思考中");
      expect(wrapper.get(".ai-activity__summary").text()).toContain("1 秒");

      await vi.advanceTimersByTimeAsync(4000);
      expect(wrapper.get(".ai-activity__summary").text()).toContain("4 秒");

      // 2. First tool call arrives -> ONLY latest step (tool) stays auto-expanded; reasoning collapses & freezes at 4 秒
      pushEvent({
        type: "response.output_item.added",
        output_index: 1,
        item: { type: "web_search_call", id: "t1", status: "in_progress" },
      });
      await flushPromises();
      expect(wrapper.findAll(".omnichat-message")).toHaveLength(3);
      expect(
        wrapper
          .findAll(".ai-activity__summary")
          .map(el => el.attributes("aria-expanded")),
      ).toEqual(["false", "true"]);
      expect(wrapper.findAll(".ai-activity__summary")[0]!.text()).toContain(
        "持续了 4 秒",
      );

      // User manually expands the earlier reasoning step -> pinned open!
      await wrapper.findAll(".ai-activity__summary")[0]!.trigger("click");
      expect(
        wrapper
          .findAll(".ai-activity__summary")
          .map(el => el.attributes("aria-expanded")),
      ).toEqual(["true", "true"]);

      // 3. Another step arrives -> manually opened reasoning stays open, prior unpinned tool auto-collapses, latest expands
      await vi.advanceTimersByTimeAsync(3000);
      pushEvent({
        type: "response.reasoning_summary_text.delta",
        item_id: "r2",
        output_index: 2,
        summary_index: 0,
        delta: "再整理结论",
      });
      await flushPromises();
      expect(
        wrapper
          .findAll(".ai-activity__summary")
          .map(el => el.attributes("aria-expanded")),
      ).toEqual(["true", "false", "true"]);

      // 4. First normal text reply starts -> all 3 prior steps fold into ONE borderless group showing total span time (4+3+2=9 秒)
      await vi.advanceTimersByTimeAsync(2000);
      pushEvent({
        type: "response.output_text.delta",
        item_id: "m1",
        output_index: 3,
        content_index: 0,
        delta: "第一段正文",
      });
      await flushPromises();
      // 1 user + 1 collapsed group + 1 text bubble = 3 messages
      expect(wrapper.findAll(".omnichat-message")).toHaveLength(3);
      expect(wrapper.findAll(".ai-activity-group")).toHaveLength(1);
      const groupRow = wrapper.findAll(".omnichat-message")[1]!;
      expect(groupRow.classes()).toContain("omnichat-message--plain");
      expect(groupRow.classes()).toContain("omnichat-message--compact");
      expect(groupRow.attributes("data-primary-type")).toBe("ai-activity-group");
      expect(groupRow.find(".omnichat-message__bubble").exists()).toBe(false);
      expect(wrapper.get(".ai-activity-group__summary").attributes("aria-expanded")).toBe(
        "false",
      );
      expect(wrapper.get(".ai-activity-group__summary").text()).toBe("已工作 9 秒");
      expect(wrapper.findAll(".stream-message")).toHaveLength(1);

      // Expanding the group reveals all 3 steps inside; previously user-pinned step retains its open state
      await wrapper.get(".ai-activity-group__summary").trigger("click");
      expect(wrapper.get(".ai-activity-group__summary").attributes("aria-expanded")).toBe(
        "true",
      );
      expect(wrapper.findAll(".ai-activity-group [data-kind]")).toHaveLength(3);
      expect(
        wrapper
          .findAll(".ai-activity-group .ai-activity__summary")
          .map(el => el.attributes("aria-expanded")),
      ).toEqual(["true", "false", "false"]);

      // 5. New tool call after text 1 starts a fresh open span -> auto-expanded
      await vi.advanceTimersByTimeAsync(2000);
      pushEvent({
        type: "response.output_item.added",
        output_index: 4,
        item: { type: "code_interpreter_call", id: "t2", status: "in_progress" },
      });
      await flushPromises();
      expect(wrapper.findAll(".omnichat-message")).toHaveLength(4);

      // 6. Second normal text reply starts -> second tool call folds into a second '已工作' group (2+5=7 秒 since text 1 finished)
      await vi.advanceTimersByTimeAsync(5000);
      pushEvent({
        type: "response.output_text.delta",
        item_id: "m2",
        output_index: 5,
        content_index: 0,
        delta: "第二段最终回答",
      });
      await flushPromises();
      // 1 user + group1 + text1 + group2 + text2 = 5 messages
      expect(wrapper.findAll(".omnichat-message")).toHaveLength(5);
      expect(wrapper.findAll(".ai-activity-group")).toHaveLength(2);
      expect(wrapper.findAll(".stream-message")).toHaveLength(2);
      expect(wrapper.findAll(".ai-activity-group__summary")[1]!.text()).toBe(
        "已工作 7 秒",
      );
      expect(
        wrapper.findAll(".ai-activity-group__summary")[1]!.attributes("aria-expanded"),
      ).toBe("false");

      pushEvent({ type: "response.completed", response: { output: [] } });
      streamController.close();
      await flushPromises();
      wrapper.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it("replays preset historical messages in test/dev mode without calling real model APIs", async () => {
    const { service, prepareChat, nativeChat } = createMockService(makeCandidates());
    const wrapper = mount(TestChatPage, {
      global: { provide: { [graphServiceKey as symbol]: service } },
    });
    await flushPromises();

    // Open dev/test replay bar
    await wrapper.get('[data-testid="chat-replay-toggle"]').trigger("click");
    const replayBar = wrapper.get('[data-testid="chat-replay-bar"]');

    // Switch to long-duration preset and render historical final state directly
    await replayBar.get('select[aria-label="选择回放剧本"]').setValue("long-duration");
    await replayBar
      .findAll("button")
      .find(b => b.text().includes("一键渲染历史"))!
      .trigger("click");
    await flushPromises();

    expect(prepareChat).not.toHaveBeenCalled();
    expect(nativeChat).not.toHaveBeenCalled();
    const groupHeaders = wrapper
      .findAll(".ai-activity-group__summary")
      .map(el => el.text());
    expect(groupHeaders).toEqual(["已工作 7分钟28秒", "已工作 3小时54分钟"]);

    // Switch to all-tool-icons preset and verify planned local tools (file_edit, git_diff, terminal, etc.)
    await replayBar.get('select[aria-label="选择回放剧本"]').setValue("all-tool-icons");
    await replayBar
      .findAll("button")
      .find(b => b.text().includes("一键渲染历史"))!
      .trigger("click");
    await flushPromises();
    await wrapper.get(".ai-activity-group__summary").trigger("click");
    const toolNames = wrapper
      .findAll('[data-kind="server-tool"]')
      .map(el => el.attributes("data-tool-name"));
    expect(toolNames).toEqual([
      "file_read",
      "file_edit",
      "file_search",
      "git_diff",
      "terminal",
      "subagent",
    ]);
    expect(wrapper.text()).toContain("编辑文件");
    expect(wrapper.text()).toContain("Git 差异");
    wrapper.unmount();
  });

  it("typesets math, highlights a streaming code fence once closed, and updates colors when the app theme changes", async () => {
    disposeThemeRuntime();
    const { service } = createMockService(makeCandidates());
    const wrapper = mount(TestChatPage, {
      global: { provide: { [graphServiceKey as symbol]: service } },
    });
    try {
      await flushPromises();
      await wrapper.get('[data-testid="chat-replay-toggle"]').trigger("click");
      const bar = wrapper.get('[data-testid="chat-replay-bar"]');
      await bar.get('select[aria-label="选择回放剧本"]').setValue("code-math");
      const step = bar.findAll("button").find(button => button.text() === "单步推进")!;
      await step.trigger("click");
      await vi.waitFor(
        () => expect(wrapper.findAll(".stream-message .katex")).toHaveLength(3),
        {
          timeout: 4000,
        },
      );
      expect(wrapper.find(".katex-display .katex-html").exists()).toBe(true);
      expect(wrapper.get("pre code").text()).toContain("function");
      expect(wrapper.find("pre.shiki").exists()).toBe(false);

      await step.trigger("click");
      await vi.waitFor(() => expect(wrapper.find("pre.shiki").exists()).toBe(true));
      const highlighted = wrapper.get("pre.shiki").element;
      expect(wrapper.get("pre.shiki").classes()).toContain("light-plus");
      const lightPreStyle = wrapper.get("pre.shiki").attributes("style") ?? "";
      const lightTokenStyle =
        wrapper.get("pre.shiki code.language-ts .line span").attributes("style") ?? "";
      expect(lightPreStyle).toContain("background-color:");
      expect(lightTokenStyle).toContain("color:");

      await step.trigger("click");
      expect(wrapper.text()).toContain("返回 5");
      expect(wrapper.get("pre.shiki").element).toBe(highlighted);

      // 切换至深色 Catppuccin Mocha 主题后，已渲染代码块跟随 shikiThemeId 更新色板。
      setThemeMode("dark");
      selectTheme("catppuccin-mocha");
      await vi.waitFor(() =>
        expect(wrapper.get("pre.shiki").classes()).toContain("catppuccin-mocha"),
      );
      const mochaPreStyle = wrapper.get("pre.shiki").attributes("style") ?? "";
      const mochaTokenStyle =
        wrapper.get("pre.shiki code.language-ts .line span").attributes("style") ?? "";
      expect(mochaPreStyle).not.toBe(lightPreStyle);
      expect(mochaTokenStyle).not.toBe(lightTokenStyle);

      // 切换至浅色 Sakura Pink（shikiThemeId: rose-pine-dawn）并切回默认浅色（light-plus）。
      selectTheme("sakura-pink");
      await vi.waitFor(() =>
        expect(wrapper.get("pre.shiki").classes()).toContain("rose-pine-dawn"),
      );
      selectTheme("default-light");
      await vi.waitFor(() =>
        expect(wrapper.get("pre.shiki").classes()).toContain("light-plus"),
      );
      expect(wrapper.get("pre.shiki").attributes("style")).toBe(lightPreStyle);
    } finally {
      wrapper.unmount();
      disposeThemeRuntime();
    }
  });

  it("prevents in-app navigation for all reply links and only opens valid http/https links externally", async () => {
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
    try {
      const { service, nativeChat } = createMockService(makeCandidates());
      nativeChat.mockResolvedValueOnce(
        Response.json({
          status: "completed",
          output: [
            {
              type: "message",
              id: "msg-links",
              content: [
                {
                  type: "output_text",
                  text: [
                    "[合法 HTTPS](https://example.com/docs?q=1)",
                    "[合法 HTTP](http://example.org/info)",
                    "[相对路径](/nonexistent/path)",
                    "[裸路径](docs/readme.md)",
                    "[畸形地址](http://exa mple.invalid)",
                    "[本地文件](file:///C:/Windows/win.ini)",
                    "[片段锚点](#section)",
                  ].join("\n"),
                },
              ],
            },
          ],
        }),
      );

      const wrapper = mount(TestChatPage, {
        global: { provide: { [graphServiceKey as symbol]: service } },
      });
      await flushPromises();
      await wrapper.find("textarea").setValue("给我一些链接");
      await wrapper.find("form.ai-composer-wrap").trigger("submit");
      await flushPromises();

      const anchors = wrapper.findAll(".stream-message a");
      expect(anchors.length).toBeGreaterThanOrEqual(5);

      const clickAnchor = (label: string) => {
        const el = anchors.find(a => a.text() === label)!.element;
        const ev = new MouseEvent("click", { bubbles: true, cancelable: true });
        el.dispatchEvent(ev);
        return ev;
      };

      const httpsEvent = clickAnchor("合法 HTTPS");
      expect(httpsEvent.defaultPrevented).toBe(true);
      expect(openSpy).toHaveBeenCalledTimes(1);
      expect(openSpy).toHaveBeenLastCalledWith(
        "https://example.com/docs?q=1",
        "_blank",
        "noopener,noreferrer",
      );

      openSpy.mockClear();
      const httpEvent = clickAnchor("合法 HTTP");
      expect(httpEvent.defaultPrevented).toBe(true);
      expect(openSpy).toHaveBeenCalledTimes(1);
      expect(openSpy).toHaveBeenLastCalledWith(
        "http://example.org/info",
        "_blank",
        "noopener,noreferrer",
      );

      openSpy.mockClear();
      for (const badLabel of ["相对路径", "裸路径", "片段锚点"]) {
        const ev = clickAnchor(badLabel);
        expect(ev.defaultPrevented).toBe(true);
      }
      expect(openSpy).not.toHaveBeenCalled();

      // Middle-click (auxclick button=1) is also prevented and opens valid external link safely once
      const httpsEl = anchors.find(a => a.text() === "合法 HTTPS")!.element;
      const auxEvent = new MouseEvent("auxclick", {
        bubbles: true,
        cancelable: true,
        button: 1,
      });
      httpsEl.dispatchEvent(auxEvent);
      expect(auxEvent.defaultPrevented).toBe(true);
      expect(openSpy).toHaveBeenCalledTimes(1);
      expect(openSpy).toHaveBeenCalledWith(
        "https://example.com/docs?q=1",
        "_blank",
        "noopener,noreferrer",
      );

      wrapper.unmount();
    } finally {
      openSpy.mockRestore();
    }
  });

  it("preserves prior messages across follow-up questions in Responses API and resets only on 新对话", async () => {
    const { service, nativeChat } = createMockService(makeCandidates());
    nativeChat
      .mockResolvedValueOnce(
        Response.json({
          status: "completed",
          output: [
            { type: "web_search_call", id: "ws-1", status: "completed" },
            {
              type: "message",
              id: "msg-1",
              content: [{ type: "output_text", text: "第一轮回复内容" }],
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          status: "completed",
          output: [
            { type: "web_search_call", id: "ws-2", status: "completed" },
            {
              type: "message",
              id: "msg-2",
              content: [{ type: "output_text", text: "第二轮追问回复" }],
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          status: "completed",
          output: [
            {
              type: "message",
              id: "msg-3",
              content: [{ type: "output_text", text: "全新会话回复" }],
            },
          ],
        }),
      );

    const wrapper = mount(TestChatPage, {
      global: { provide: { [graphServiceKey as symbol]: service } },
    });
    await flushPromises();

    // Turn 1
    await wrapper.find("textarea").setValue("第一个问题");
    await wrapper.find("form.ai-composer-wrap").trigger("submit");
    await flushPromises();
    expect(wrapper.text()).toContain("第一个问题");
    expect(wrapper.text()).toContain("第一轮回复内容");
    expect(wrapper.findAll(".ai-activity-group")).toHaveLength(1);

    // Expand Turn 1's collapsed group before asking follow-up
    await wrapper.find(".ai-activity-group__summary").trigger("click");
    expect(wrapper.find(".ai-activity-group__summary").attributes("aria-expanded")).toBe(
      "true",
    );

    // Turn 2 (follow-up)
    await wrapper.find("textarea").setValue("继续追问第二个问题");
    await wrapper.find("form.ai-composer-wrap").trigger("submit");
    await flushPromises();

    // Both turns remain visible on screen, with independent group expansion state
    expect(wrapper.text()).toContain("第一个问题");
    expect(wrapper.text()).toContain("第一轮回复内容");
    expect(wrapper.text()).toContain("继续追问第二个问题");
    expect(wrapper.text()).toContain("第二轮追问回复");
    const groups = wrapper.findAll(".ai-activity-group__summary");
    expect(groups).toHaveLength(2);
    expect(groups[0]!.attributes("aria-expanded")).toBe("true");
    expect(groups[1]!.attributes("aria-expanded")).toBe("false");

    // Second Responses API request carries Turn 1 history using input_text / output_text
    expect(nativeChat).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        protocol: "openai-responses",
        body: expect.objectContaining({
          input: [
            { role: "user", content: [{ type: "input_text", text: "第一个问题" }] },
            {
              role: "assistant",
              content: [{ type: "output_text", text: "第一轮回复内容" }],
            },
            {
              role: "user",
              content: [{ type: "input_text", text: "继续追问第二个问题" }],
            },
          ],
        }),
      }),
      expect.any(AbortSignal),
    );

    // Clicking 新对话 resets visible messages and conversation history
    const newChatBtn = wrapper.findAll("button").find(b => b.text().trim() === "新对话")!;
    await newChatBtn.trigger("click");
    await flushPromises();
    expect(wrapper.findAll(".omnichat-message")).toHaveLength(0);

    // Turn 3 after 新对话 sends only the new question
    await wrapper.find("textarea").setValue("新会话首个问题");
    await wrapper.find("form.ai-composer-wrap").trigger("submit");
    await flushPromises();
    expect(nativeChat).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({
        protocol: "openai-responses",
        body: expect.objectContaining({
          input: [
            { role: "user", content: [{ type: "input_text", text: "新会话首个问题" }] },
          ],
        }),
      }),
      expect.any(AbortSignal),
    );

    wrapper.unmount();
  });
});

describe("parseSafeExternalHref", () => {
  it("accepts explicit http/https URLs and rejects relative, malformed, credentialed or non-http schemes", () => {
    expect(parseSafeExternalHref("https://example.com/a?b=1#c")).toBe(
      "https://example.com/a?b=1#c",
    );
    expect(parseSafeExternalHref("  http://localhost:3000/test  ")).toBe(
      "http://localhost:3000/test",
    );
    expect(parseSafeExternalHref("")).toBeNull();
    expect(parseSafeExternalHref(null)).toBeNull();
    expect(parseSafeExternalHref("/relative/path")).toBeNull();
    expect(parseSafeExternalHref("docs/readme.md")).toBeNull();
    expect(parseSafeExternalHref("#heading")).toBeNull();
    expect(parseSafeExternalHref("http:missing-slashes")).toBeNull();
    expect(parseSafeExternalHref("https://user:pass@example.com/")).toBeNull();
    expect(parseSafeExternalHref("javascript:alert(1)")).toBeNull();
    expect(parseSafeExternalHref("file:///C:/Windows/win.ini")).toBeNull();
    expect(parseSafeExternalHref("mailto:test@example.com")).toBeNull();
    expect(parseSafeExternalHref("https://exa mple.com")).toBeNull();
  });
});

describe("formatWorkDuration", () => {
  it("formats durations adaptively across seconds, minutes, hours and days", () => {
    expect(formatWorkDuration(0)).toBe("1 秒");
    expect(formatWorkDuration(8_000)).toBe("8 秒");
    expect(formatWorkDuration(59_400)).toBe("59 秒");
    expect(formatWorkDuration(60_000)).toBe("1分钟");
    expect(formatWorkDuration((7 * 60 + 28) * 1000)).toBe("7分钟28秒");
    expect(formatWorkDuration(3_600_000)).toBe("1小时");
    expect(formatWorkDuration((3 * 3600 + 54 * 60 + 19) * 1000)).toBe("3小时54分钟");
    expect(formatWorkDuration((26 * 3600 + 12 * 60) * 1000)).toBe("1天2小时");
    expect(formatWorkDuration(48 * 3600 * 1000)).toBe("2天");
  });
});

describe("resolveToolMeta", () => {
  it("maps current server tools and planned local tools to semantic labels and icons", () => {
    expect(resolveToolMeta("web_search")).toEqual({ label: "联网搜索", icon: "search" });
    expect(resolveToolMeta("web_fetch")).toEqual({ label: "网页读取", icon: "globe" });
    expect(resolveToolMeta("file_edit")).toEqual({ label: "编辑文件", icon: "edit" });
    expect(resolveToolMeta("apply_patch")).toEqual({ label: "应用补丁", icon: "edit" });
    expect(resolveToolMeta("read_file")).toEqual({
      label: "读取文件",
      icon: "modality-file",
    });
    expect(resolveToolMeta("file_search")).toEqual({
      label: "文件搜索",
      icon: "file-search",
    });
    expect(resolveToolMeta("git_diff")).toEqual({
      label: "Git 差异",
      icon: "git-branch",
    });
    expect(resolveToolMeta("terminal")).toEqual({
      label: "终端命令",
      icon: "terminal",
    });
    expect(resolveToolMeta("subagent")).toEqual({
      label: "子代理任务",
      icon: "users",
    });
    expect(resolveToolMeta("custom_patch_tool").icon).toBe("edit");
    expect(resolveToolMeta("unknown_xyz").icon).toBe("wrench");
  });
});

describe("chat Shiki theme resolution", () => {
  it("supports every shikiThemeId declared by shared-ui presets and falls back by scheme", () => {
    expect(THEME_PRESETS.length).toBeGreaterThan(0);
    for (const preset of THEME_PRESETS) {
      expect(
        isSupportedChatShikiThemeId(preset.shikiThemeId),
        `missing shiki theme bundle for preset ${preset.id} (${preset.shikiThemeId})`,
      ).toBe(true);
      expect(resolveChatShikiThemeId(preset.shikiThemeId, preset.scheme)).toBe(
        preset.shikiThemeId,
      );
    }
    expect(resolveChatShikiThemeId("unknown-theme", "light")).toBe("light-plus");
    expect(resolveChatShikiThemeId("unknown-theme", "dark")).toBe("dark-plus");
  });
});

describe("activity duration consistency", () => {
  it("preserves frozen reasoning duration when terminal snapshots arrive after text streaming", () => {
    let segments = appendDelta(
      [],
      { key: "r1-0-reasoning", kind: "reasoning", delta: "First thought" },
      1_000,
    );
    let timeline = advanceActivityTimeline(
      createActivityTimelineState(),
      [],
      { key: "r1-0-reasoning", kind: "reasoning", delta: "First thought" },
      1_000,
    );

    const step = (event: Parameters<typeof appendDelta>[1], nowMs: number) => {
      const prev = segments;
      segments = appendDelta(prev, event, nowMs);
      timeline = advanceActivityTimeline(timeline, prev, event, nowMs);
    };

    // Reasoning completes at t = 4s (3s elapsed), then text begins at t = 4s.
    step({ key: "r1-0-reasoning", kind: "reasoning", delta: "", done: true }, 4_000);
    step({ key: "r1-1-text", kind: "text", delta: "Here is the code" }, 4_000);

    // Text streams for 5 more seconds; response.completed re-emits reasoning at t = 9s.
    step(
      { key: "r1-1-text", kind: "text", delta: " and explanation", done: true },
      9_000,
    );
    step(
      {
        key: "r1-0-reasoning",
        kind: "reasoning",
        delta: " (summary)",
        done: true,
      },
      9_000,
    );
    segments = finishContent(segments, "completed", 9_000);

    const messages = toAssistantMessages(1, segments, 1_000, timeline.groupDurationsMs);
    const groupSegment = messages[0]?.content[0];
    expect(groupSegment?.type).toBe("ai-activity-group");
    if (groupSegment?.type === "ai-activity-group") {
      expect(groupSegment.data.durationMs).toBe(3_000);
      const reasoning = groupSegment.data.items[0]?.activity;
      expect(reasoning?.kind).toBe("reasoning");
      if (reasoning?.kind === "reasoning") {
        expect(reasoning.durationMs).toBe(3_000);
        expect(reasoning.text).toBe("First thought (summary)");
        expect(groupSegment.data.durationMs).toBeGreaterThanOrEqual(
          reasoning.durationMs!,
        );
      }
    }
  });

  it("freezes non-trailing running reasoning segments before text starts so group duration is never shorter", () => {
    let segments = [] as ReturnType<typeof appendDelta>;
    let timeline = createActivityTimelineState();
    const step = (event: Parameters<typeof appendDelta>[1], nowMs: number) => {
      const prev = segments;
      segments = appendDelta(prev, event, nowMs);
      timeline = advanceActivityTimeline(timeline, prev, event, nowMs);
    };

    step({ key: "r1-0-reasoning", kind: "reasoning", delta: "Step 1" }, 1_000);
    step(
      {
        key: "r1-0-tool",
        kind: "server-tool",
        activity: {
          kind: "server-tool",
          name: "web_search",
          state: "completed",
          text: "query",
          sources: [],
        },
      },
      2_000,
    );
    // Reasoning receives another streaming delta while a tool segment sits after it.
    step({ key: "r1-0-reasoning", kind: "reasoning", delta: " + Step 2" }, 3_000);
    // Text starts at t = 4s (3s total work span); finish happens much later at t = 9s.
    step({ key: "r1-1-text", kind: "text", delta: "Final answer" }, 4_000);
    segments = finishContent(segments, "completed", 9_000);

    const messages = toAssistantMessages(1, segments, 1_000, timeline.groupDurationsMs);
    const groupSegment = messages[0]?.content[0];
    expect(groupSegment?.type).toBe("ai-activity-group");
    if (groupSegment?.type === "ai-activity-group") {
      expect(groupSegment.data.durationMs).toBe(3_000);
      const reasoning = groupSegment.data.items[0]?.activity;
      expect(reasoning?.kind).toBe("reasoning");
      if (reasoning?.kind === "reasoning") {
        expect(reasoning.state).toBe("completed");
        expect(reasoning.durationMs).toBe(3_000);
        expect(groupSegment.data.durationMs).toBeGreaterThanOrEqual(
          reasoning.durationMs!,
        );
      }
    }
  });

  it("measures work spans from user message send and previous text completion until the next text starts", () => {
    let segments = [] as ReturnType<typeof appendDelta>;
    // User sent message at t = 0s.
    let timeline = createActivityTimelineState(0);
    const step = (event: Parameters<typeof appendDelta>[1], nowMs: number) => {
      const prev = segments;
      segments = appendDelta(prev, event, nowMs);
      timeline = advanceActivityTimeline(timeline, prev, event, nowMs);
    };

    // 3s TTFT wait before first reasoning arrives at t = 3s; reasoning lasts 4s until t = 7s.
    step({ key: "r1-r1", kind: "reasoning", delta: "Analyzing..." }, 3_000);
    step({ key: "r1-m1", kind: "text", delta: "First part" }, 7_000);
    // First text continues streaming until t = 10s, followed by duplicate terminal done at t = 10.5s.
    step({ key: "r1-m1", kind: "text", delta: " complete" }, 9_000);
    step({ key: "r1-m1", kind: "text", delta: "", done: true }, 10_000);
    step({ key: "r1-m1", kind: "text", delta: "", done: true }, 10_500);

    // 2s silent wait after text 1 finished -> tool arrives at t = 12s -> text 2 starts at t = 15s.
    step(
      {
        key: "r1-t1",
        kind: "server-tool",
        activity: {
          kind: "server-tool",
          name: "web_search",
          state: "completed",
          text: "docs",
          sources: [],
        },
      },
      12_000,
    );
    step({ key: "r1-m2", kind: "text", delta: "Second part", done: true }, 15_000);
    // Terminal snapshot replays m1 & r1 at t = 20s; neither span nor reasoning duration changes.
    step({ key: "r1-r1", kind: "reasoning", delta: "", done: true }, 20_000);
    step({ key: "r1-m1", kind: "text", delta: "", done: true }, 20_000);
    segments = finishContent(segments, "completed", 20_000);

    const messages = toAssistantMessages(1, segments, 0, timeline.groupDurationsMs);
    const groups = messages
      .map(m => m.content[0])
      .filter(s => s?.type === "ai-activity-group");
    expect(groups).toHaveLength(2);
    // Span 1: user send (0s) -> text 1 start (7s) = 7s; reasoning inside was 3s -> 7s = 4s.
    expect(groups[0]!.data.durationMs).toBe(7_000);
    const firstReasoning = groups[0]!.data.items[0]?.activity;
    expect(firstReasoning?.kind === "reasoning" ? firstReasoning.durationMs : 0).toBe(
      4_000,
    );
    // Span 2: text 1 finish (10s) -> text 2 start (15s) = 5s (includes 2s post-text wait + 3s tool).
    expect(groups[1]!.data.durationMs).toBe(5_000);

    // Total response duration spans from outbound request start (0s) until response stops (20s),
    // covering all work spans and all intermediate/final text blocks.
    const finished = finishActivityTimeline(timeline, 20_000);
    expect(finished.responseDurationMs).toBe(20_000);
    expect(finished.activeSpanStartedAt).toBeNull();
  });

  it("excludes client prepareChat gap from work duration while including server wait time", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-29T12:00:00Z"));
    try {
      const encoder = new TextEncoder();
      let streamController!: ReadableStreamDefaultController<Uint8Array>;
      const pushEvent = (payload: Record<string, unknown>) => {
        streamController.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
      };
      const { service, prepareChat, nativeChat } = createMockService(makeCandidates());
      let resolvePrepare!: (value: { ok: true; value: PrepareChatResult }) => void;
      prepareChat.mockImplementationOnce(
        () =>
          new Promise(resolve => {
            resolvePrepare = resolve;
          }),
      );
      nativeChat.mockImplementationOnce(
        async () =>
          new Response(
            new ReadableStream({
              start(controller) {
                streamController = controller;
              },
            }),
            { status: 200, headers: { "content-type": "text/event-stream" } },
          ),
      );

      const wrapper = mount(TestChatPage, {
        global: { provide: { [graphServiceKey as symbol]: service } },
      });
      await flushPromises();
      await wrapper.find("textarea").setValue("测量服务端等待");
      await wrapper.find("form.ai-composer-wrap").trigger("submit");
      await flushPromises();

      // 2s local prepareChat gap (client-side) must NOT be counted as work duration.
      await vi.advanceTimersByTimeAsync(2000);
      resolvePrepare({
        ok: true,
        value: makePreviewResult({ prepareId: "prep-timing" }),
      });
      await flushPromises();

      // 3s server wait (TTFT) before reasoning arrives -> included in work span.
      await vi.advanceTimersByTimeAsync(3000);
      pushEvent({
        type: "response.reasoning_summary_text.delta",
        item_id: "r1",
        output_index: 0,
        summary_index: 0,
        delta: "服务端思考中",
      });
      await flushPromises();

      // 4s reasoning -> text starts -> work span = 3 + 4 = 7 秒, reasoning = 4 秒.
      await vi.advanceTimersByTimeAsync(4000);
      pushEvent({
        type: "response.output_text.delta",
        item_id: "m1",
        output_index: 1,
        content_index: 0,
        delta: "正文输出",
      });
      await flushPromises();

      expect(wrapper.get(".ai-activity-group__summary").text()).toBe("已工作 7 秒");
      await wrapper.get(".ai-activity-group__summary").trigger("click");
      expect(wrapper.get(".ai-activity-group .ai-activity__summary").text()).toContain(
        "持续了 4 秒",
      );

      pushEvent({ type: "response.completed", response: { output: [] } });
      streamController.close();
      await flushPromises();
      wrapper.unmount();
    } finally {
      vi.useRealTimers();
    }
  });
});
