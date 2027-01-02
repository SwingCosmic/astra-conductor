import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import type {
  ChatCandidatesSnapshot,
  ConversationListItem,
  ConversationStreamEvent,
  GraphChatChangedEvent,
  IGraphAgentService,
  SendChatMessageResult,
  UnifiedChatMessage,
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
  applyConversationStreamEvent,
  createConversationStreamState,
  projectToOmniChatMessages,
} from "../src/components/chat/chat-content";
import { formatWorkDuration } from "../src/components/chat/chat-duration";
import { parseSafeExternalHref } from "../src/components/chat/chat-links";
import {
  isSupportedChatShikiThemeId,
  resolveChatShikiThemeId,
} from "../src/components/chat/chat-markdown";
import { resolveToolMeta } from "../src/components/chat/chat-tool-meta";
import ChatPage from "../src/pages/ChatPage.vue";
import GraphAgentSidebar from "../src/components/chat/GraphAgentSidebar.vue";
import {
  chatWorkspaceKey,
  createChatWorkspace,
} from "../src/components/chat/use-chat-workspace";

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
    generatedAt: "2026-12-30T00:00:00Z",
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
          fetchedAt: "2026-12-30T00:00:00Z",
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
                label: "OpenAI Chat",
                relativePath: "chat/completions",
                bindingRevision: "bind-oa-chat",
                reasoningMode: "effort",
                reasoningOutputMode: "full",
                effortLevels: ["low", "high"],
                defaultEffort: "low",
                defaultThinkingEnabled: true,
                contextWindow: 128000,
                maxOutputTokens: 8192,
                parameters: {
                  thinkingEnabled: true,
                  effort: "low",
                  contextWindow: 128000,
                  maxOutputTokens: 8192,
                },
              },
            ],
          },
          {
            modelId: "gpt-4o-plain",
            displayName: "GPT-4o Plain",
            presence: "remote",
            endpoints: [
              {
                protocol: "openai-chat",
                protocolFamily: "openai",
                label: "OpenAI Chat",
                relativePath: "chat/completions",
                bindingRevision: "bind-oa-chat",
                reasoningMode: "none",
                reasoningOutputMode: "none",
                effortLevels: [],
                defaultEffort: null,
                defaultThinkingEnabled: false,
                contextWindow: 128000,
                maxOutputTokens: 4096,
                parameters: {
                  thinkingEnabled: false,
                  effort: null,
                  contextWindow: 128000,
                  maxOutputTokens: 4096,
                },
              },
            ],
          },
        ],
      },
      {
        providerId: "deepseek",
        providerDisplayName: "DeepSeek",
        providerIconKey: "deepseek",
        offeringId: "deepseek-api",
        offeringDisplayName: "DeepSeek API",
        accountId: "acc-ds-1",
        accountDisplayName: "DeepSeek Key",
        discoveryMode: "protocol-native",
        catalog: {
          state: "ready",
          catalogRevision: "cat-ds",
          fetchedAt: "2026-12-30T00:00:00Z",
          stale: false,
        },
        refreshing: false,
        incomplete: false,
        access: { state: "enabled" },
        refresh: { state: "enabled" },
        models: [
          {
            modelId: "deepseek-r1",
            displayName: "DeepSeek R1",
            family: "DeepSeek",
            familyIconKey: "deepseek",
            presence: "remote",
            endpoints: [
              {
                protocol: "openai-chat",
                protocolFamily: "openai",
                label: "OpenAI Chat",
                relativePath: "chat/completions",
                bindingRevision: "bind-ds-chat",
                reasoningMode: "native-state",
                reasoningOutputMode: "full",
                effortLevels: [],
                defaultEffort: null,
                defaultThinkingEnabled: true,
                contextWindow: 64000,
                maxOutputTokens: 8192,
                parameters: {
                  thinkingEnabled: true,
                  effort: null,
                  contextWindow: 64000,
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

function makeConversation(
  id: string,
  overrides: Partial<ConversationListItem> = {},
): ConversationListItem {
  return {
    conversationId: id,
    workspaceId: "chat-default",
    kind: "direct",
    purpose: "discussion",
    title: "默认对话",
    titleSource: "auto",
    messageCount: 0,
    lastMessageSeq: 0,
    lastReadSeq: 0,
    lastMessagePreview: "",
    activityStatus: "idle",
    hasUnread: false,
    unreadCount: 0,
    lastRunStatus: "idle",
    rawRetentionState: "active",
    canUnarchive: false,
    revision: 1,
    createdAt: "2026-12-30T08:00:00.000Z",
    updatedAt: "2026-12-30T08:00:00.000Z",
    ...overrides,
  };
}

function makeUserMessage(
  conversationId: string,
  messageId: string,
  messageSeq: number,
  text: string,
  turnId = "run-1",
): UnifiedChatMessage {
  return {
    messageId,
    conversationId,
    workspaceId: "chat-default",
    messageSeq,
    turnId,
    role: "user",
    sender: { kind: "user", userId: "local-user" },
    mentions: { mentionInstanceIds: [], mentionAll: false },
    status: "completed",
    parts: [
      {
        id: `${messageId}-text`,
        seq: 1,
        kind: "text",
        text,
        state: "completed",
        startedAt: 1000,
        endedAt: 1000,
      },
    ],
    revision: 1,
    createdAt: "2026-12-30T08:00:00.000Z",
    updatedAt: "2026-12-30T08:00:00.000Z",
    completedAt: "2026-12-30T08:00:00.000Z",
  };
}

function makeAssistantMessage(
  conversationId: string,
  messageId: string,
  messageSeq: number,
  overrides: Partial<UnifiedChatMessage> = {},
): UnifiedChatMessage {
  return {
    messageId,
    conversationId,
    workspaceId: "chat-default",
    messageSeq,
    turnId: "run-1",
    role: "assistant",
    sender: { kind: "agent", instanceId: "inst-1" },
    mentions: { mentionInstanceIds: [], mentionAll: false },
    status: "pending",
    parts: [],
    displayMeta: {
      providerId: "openai",
      providerDisplayName: "OpenAI",
      offeringId: "openai-api-key",
      accountId: "acc-oa-1",
      accountDisplayName: "Work OpenAI",
      modelId: "gpt-5-demo",
      modelDisplayName: "GPT-5 Demo",
      protocol: "openai-responses",
      endpointLabel: "OpenAI Responses",
      thinkingSummary: "思考 Medium",
      responseStartedAt: 1000,
    },
    revision: 1,
    createdAt: "2026-12-30T08:00:00.000Z",
    updatedAt: "2026-12-30T08:00:00.000Z",
    ...overrides,
  };
}

function sseResponse(events: readonly ConversationStreamEvent[]): Response {
  const body = events.map(ev => `data: ${JSON.stringify(ev)}\n\n`).join("");
  return new Response(body, {
    headers: { "content-type": "text/event-stream" },
  });
}

function controllableSseStream() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(ctrl) {
      controller = ctrl;
    },
  });
  return {
    response: new Response(stream, {
      headers: { "content-type": "text/event-stream" },
    }),
    push(event: ConversationStreamEvent) {
      controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
    },
    close() {
      controller.close();
    },
  };
}

function createMockService(
  snapshot: ChatCandidatesSnapshot,
  initialConversations: ConversationListItem[] = [],
  initialMessagesByConv: Record<string, UnifiedChatMessage[]> = {},
) {
  let convCounter = initialConversations.length;
  const conversations = [...initialConversations];
  const chatListeners: Array<(ev: GraphChatChangedEvent) => void> = [];

  const listChatCandidates = vi.fn(async () => ({ ok: true as const, value: snapshot }));
  const refreshCatalog = vi.fn(async () => ({ ok: true as const, value: {} }));
  const listConversations = vi.fn(async () => ({
    ok: true as const,
    value: { items: [...conversations], nextCursor: null },
  }));
  const createConversation = vi.fn(async (input?: { title?: string }) => {
    const id = `conv-${++convCounter}`;
    const item = makeConversation(id, { title: input?.title ?? "" });
    conversations.unshift(item);
    initialMessagesByConv[id] = [];
    return { ok: true as const, value: item };
  });
  const listMessages = vi.fn(async (input: { conversationId: string }) => ({
    ok: true as const,
    value: {
      conversationId: input.conversationId,
      messages: initialMessagesByConv[input.conversationId] ?? [],
      hasMore: false,
      nextBeforeSeq: null,
      activeRun: null,
      rawRetentionState: "active" as const,
    },
  }));
  const sendMessage = vi.fn(
    async (input: {
      conversationId: string;
      parts: Array<{ kind: "text"; text: string }>;
    }): Promise<{ ok: true; value: SendChatMessageResult }> => {
      const existing = initialMessagesByConv[input.conversationId] ?? [];
      const userSeq = existing.length + 1;
      const userMsg = makeUserMessage(
        input.conversationId,
        `m-u-${userSeq}`,
        userSeq,
        input.parts[0]!.text,
        "run-1",
      );
      const assistantMsg = makeAssistantMessage(
        input.conversationId,
        `m-a-${userSeq + 1}`,
        userSeq + 1,
        { turnId: "run-1", status: "pending" },
      );
      initialMessagesByConv[input.conversationId] = [...existing, userMsg, assistantMsg];
      return {
        ok: true,
        value: {
          userMessage: userMsg,
          assistantMessage: assistantMsg,
          runId: "run-1",
          streamCursor: 0,
        },
      };
    },
  );
  const openConversationStream = vi.fn<
    (
      input: { conversationId: string; afterSeq?: number; runId?: string },
      signal?: AbortSignal,
    ) => Promise<Response>
  >(async () => sseResponse([]));
  const stopRun = vi.fn(async () => ({ ok: true as const, value: { stopped: true } }));
  const subscribeChat = vi.fn((listener: (ev: GraphChatChangedEvent) => void) => {
    chatListeners.push(listener);
    return () => {
      const idx = chatListeners.indexOf(listener);
      if (idx >= 0) chatListeners.splice(idx, 1);
    };
  });

  const prepareChat = vi.fn(async () => ({
    ok: true as const,
    value: {
      instanceId: "inst-1",
      contextId: "ctx-1",
      selection: {
        providerId: "openai",
        accountId: "acc-oa-1",
        modelId: "gpt-5-demo",
        protocol: "openai-responses" as const,
      },
      bindingRevision: "bind-oa-resp",
      settingsRevision: "set-1",
      protocol: "openai-responses" as const,
      method: "POST" as const,
      baseUrl: "https://api.openai.com/v1",
      relativePath: "/responses",
      upstreamModelId: "gpt-5",
      consumedParameters: ["effort" as const],
      effectiveThinking: {
        reasoningMode: "effort" as const,
        thinkingEnabled: true,
        effort: "medium",
      },
      systemPrompt: "You are GraphAgent Chat.",
      environment: {
        localTime: "2027-01-02T12:00:00+08:00",
        timeZone: "Asia/Shanghai",
        platform: "win32",
        arch: "x64",
        hostRuntime: "desktop" as const,
        mode: "chat" as const,
        securityPolicy: "chat-restricted" as const,
        providerId: "openai",
        offeringId: "openai-api-key",
        modelId: "gpt-5-demo",
        protocol: "openai-responses" as const,
        contextWindow: 400000,
        maxOutputTokens: 16384,
      },
      serverTools: {
        enabled: true,
        protocol: "openai-responses" as const,
        matched: [
          {
            name: "web_search",
            label: "联网搜索",
            activation: "declared" as const,
            source: "default" as const,
          },
        ],
        excluded: [],
      },
      headers: { "Content-Type": "application/json" },
      body: { model: "gpt-5", stream: true },
      warnings: [],
    },
  }));

  const service = {
    listChatCandidates,
    refreshCatalog,
    subscribe: vi.fn(() => () => undefined),
    prepareChat,
    listConversations,
    changeConversation: vi.fn(async () => ({ ok: true })),
    createConversation,
    listMessages,
    sendMessage,
    openConversationStream,
    stopRun,
    subscribeChat,
  } as unknown as IGraphAgentService;

  return {
    service,
    listChatCandidates,
    prepareChat,
    listConversations,
    createConversation,
    listMessages,
    sendMessage,
    openConversationStream,
    stopRun,
    emitChatEvent(event: GraphChatChangedEvent) {
      for (const listener of chatListeners) listener(event);
    },
  };
}

beforeEach(() => {
  window.localStorage.clear();
});

describe("ChatPage (Built-in IM Batch 1)", () => {
  it("loads persisted conversations via shared workspace, switches conversations, creates new conversation, and opens request preview drawer", async () => {
    const conv1 = makeConversation("conv-1", {
      title: "历史对话 A",
      activityStatus: "completed_unread",
      lastMessagePreview: "第一条回复",
      messageCount: 2,
      lastMessageSeq: 2,
    });
    const conv2 = makeConversation("conv-2", {
      title: "历史对话 B",
      lastMessagePreview: "第二条回复",
      messageCount: 2,
      lastMessageSeq: 2,
      defaultSelection: {
        providerId: "deepseek",
        accountId: "acc-ds-1",
        modelId: "deepseek-r1",
        protocol: "openai-chat",
      },
    });
    const { service, prepareChat, listMessages, createConversation, sendMessage } =
      createMockService(makeCandidates(), [conv1, conv2], {
        "conv-1": [
          makeUserMessage("conv-1", "u1", 1, "问 A"),
          makeAssistantMessage("conv-1", "a1", 2, {
            status: "completed",
            parts: [
              {
                id: "t-a1",
                seq: 1,
                kind: "text",
                text: "第一条回复",
                state: "completed",
                startedAt: 1000,
                endedAt: 2000,
              },
            ],
          }),
        ],
        "conv-2": [
          makeUserMessage("conv-2", "u2", 1, "问 B"),
          makeAssistantMessage("conv-2", "a2", 2, {
            status: "completed",
            parts: [
              {
                id: "t-a2",
                seq: 1,
                kind: "text",
                text: "第二条回复",
                state: "completed",
                startedAt: 1000,
                endedAt: 2000,
              },
            ],
          }),
        ],
      });

    const workspace = createChatWorkspace(service);
    workspace.mount();
    const wrapper = mount(
      {
        components: { GraphAgentSidebar, ChatPage },
        setup: () => ({ workspace }),
        template: `
          <div>
            <button data-testid="chat-new-conversation" @click="workspace.session.createNewConversation()">新建对话</button>
            <GraphAgentSidebar :is-chat-active="true" @select-conversation="workspace.session.selectConversation($event)" />
            <ChatPage />
          </div>
        `,
      },
      {
        global: {
          provide: {
            [graphServiceKey as symbol]: service,
            [chatWorkspaceKey as symbol]: workspace,
          },
        },
      },
    );
    await flushPromises();

    // ChatPage no longer embeds a duplicate conversation sidebar.
    expect(wrapper.findComponent(ChatPage).find(".chat-sidebar").exists()).toBe(false);

    // Request preview button is always available and uses previewOnly: true.
    const previewToggle = wrapper.get('[data-testid="chat-preview-toggle"]');
    expect(previewToggle.text()).toBe("环境与请求预览");
    expect(previewToggle.attributes("disabled")).toBeUndefined();
    await previewToggle.trigger("click");
    await flushPromises();
    expect(prepareChat).toHaveBeenCalledWith(
      expect.objectContaining({ previewOnly: true }),
    );
    const previewDrawer = wrapper.get('[aria-label="环境与请求预览"]');
    expect(previewDrawer.text()).toContain("You are GraphAgent Chat.");
    expect(previewDrawer.text()).toContain("宿主环境快照");
    expect(previewDrawer.text()).toContain("本轮服务端工具");
    expect(previewDrawer.text()).toContain("联网搜索");
    expect(previewDrawer.text()).toContain("原生请求体模板");
    await previewDrawer
      .findAll("button")
      .find(b => b.text() === "收起")!
      .trigger("click");
    await flushPromises();
    expect(wrapper.find('[aria-label="环境与请求预览"]').exists()).toBe(false);
    expect(sendMessage).not.toHaveBeenCalled();

    expect(wrapper.findAll('[data-testid="chat-conversation-item"]')).toHaveLength(2);
    expect(wrapper.text()).toContain("第一条回复");

    // Switch to conv-2: loads saved messages and syncs defaultSelection to DeepSeek R1.
    await wrapper.get('[data-conversation-id="conv-2"]').trigger("click");
    await flushPromises();
    expect(listMessages).toHaveBeenCalledWith({ conversationId: "conv-2", limit: 100 });
    expect(wrapper.text()).toContain("第二条回复");
    expect(wrapper.text()).toContain("DeepSeek R1");

    const sidebar = wrapper.get('[data-testid="chat-conversation-sidebar"]');
    expect(sidebar.text()).not.toContain("未读");
    expect(sidebar.text()).not.toContain("第一条回复");
    await sidebar.get(".dropdown-trigger").trigger("click");
    const menuItems = sidebar.findAll('[role="menuitem"]');
    const archiveBtn = menuItems.find(b => b.text().includes("归档"))!;
    expect(archiveBtn.attributes("disabled")).toBeDefined();
    await menuItems.find(b => b.text().includes("重命名"))!.trigger("click");
    await flushPromises();
    await sidebar.get(".sb-rename-input").setValue("新标题");
    await sidebar.get(".sb-rename-form").trigger("submit");
    await flushPromises();
    expect(service.changeConversation).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "rename",
        title: "新标题",
        conversationId: "conv-1",
      }),
    );
    await wrapper.get('[data-testid="chat-new-conversation"]').trigger("click");
    await wrapper.get('[data-testid="chat-new-conversation"]').trigger("click");
    await flushPromises();
    expect(createConversation).not.toHaveBeenCalled();
    expect(wrapper.text()).not.toContain("第二条回复");
    expect(wrapper.findAll('[data-testid="chat-conversation-item"]')).toHaveLength(2);
    await wrapper.find("textarea").setValue("新的问题");
    await wrapper.find("form.ai-composer-wrap").trigger("submit");
    await flushPromises();
    expect(service.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ createIfMissing: true }),
    );
    expect(createConversation).not.toHaveBeenCalled();
    wrapper.unmount();
    workspace.dispose();
  });

  it("keeps a rejected first send in the draft without a history entry", async () => {
    const { service, createConversation, sendMessage } =
      createMockService(makeCandidates());
    sendMessage.mockRejectedValueOnce(new Error("发送被拒绝"));
    const wrapper = mount(ChatPage, {
      global: { provide: { [graphServiceKey as symbol]: service } },
    });
    await flushPromises();
    await wrapper.find("textarea").setValue("保留这条草稿");
    await wrapper.find("form.ai-composer-wrap").trigger("submit");
    await flushPromises();
    expect(wrapper.get("textarea").element.value).toBe("保留这条草稿");
    expect(createConversation).not.toHaveBeenCalled();
    expect(wrapper.findAll('[data-testid="chat-conversation-item"]')).toHaveLength(0);
    wrapper.unmount();
  });

  it("sends unified message, updates bubble incrementally via ConversationStreamEvent, and isolates unmount/pagehide from stopRun", async () => {
    const live = controllableSseStream();
    let capturedSignal: AbortSignal | undefined;
    const conv1 = makeConversation("conv-1", { title: "实时对话" });
    const { service, sendMessage, openConversationStream, stopRun } = createMockService(
      makeCandidates(),
      [conv1],
      { "conv-1": [] },
    );
    openConversationStream.mockImplementationOnce(async (_input, signal) => {
      capturedSignal = signal;
      return live.response;
    });

    const wrapper = mount(ChatPage, {
      global: { provide: { [graphServiceKey as symbol]: service } },
    });
    await flushPromises();

    await wrapper.find("textarea").setValue("请帮我分析日志");
    await wrapper.find("form.ai-composer-wrap").trigger("submit");
    await flushPromises();

    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: "conv-1",
        instanceId: "inst-1",
        contextId: "ctx-1",
        expectedSettingsRevision: "set-1",
        expectedBindingRevision: "bind-oa-resp",
        parts: [{ kind: "text", text: "请帮我分析日志" }],
        clientMessageId: expect.any(String),
      }),
    );
    expect(openConversationStream).toHaveBeenCalledTimes(1);

    live.push({
      type: "segment-delta",
      conversationId: "conv-1",
      messageId: "m-a-2",
      runId: "run-1",
      fromSeq: 0,
      toSeq: 1,
      segmentId: "r-1",
      kind: "reasoning",
      delta: "先排查错误栈",
      segmentPatch: { seq: 1, mode: "full", state: "running", startedAt: 1000 },
    });
    await flushPromises();
    expect(wrapper.find('[data-kind="reasoning"]').exists()).toBe(true);
    expect(wrapper.text()).toContain("先排查错误栈");

    for (const fromSeq of [1, 2]) {
      live.push({
        type: "segment-delta",
        conversationId: "conv-1",
        messageId: "m-a-2",
        runId: "run-1",
        fromSeq,
        toSeq: fromSeq + 1,
        segmentId: "answer",
        kind: "text",
        delta: "正文",
        ...(fromSeq === 1 && {
          segmentPatch: { seq: 2, startedAt: 9000, workSpanDurationMs: 8000 },
        }),
      });
      await flushPromises();
      expect(wrapper.text()).toContain("已工作 8 秒");
    }

    // pagehide MUST ONLY abort client SSE subscription, NEVER call stopRun!
    window.dispatchEvent(new Event("pagehide"));
    await flushPromises();
    expect(capturedSignal?.aborted).toBe(true);
    expect(stopRun).not.toHaveBeenCalled();

    // Unmount also NEVER calls stopRun.
    wrapper.unmount();
    expect(stopRun).not.toHaveBeenCalled();
  });

  it("calls explicit stopRun ONLY when user clicks Stop button during an active run", async () => {
    const live = controllableSseStream();
    const conv1 = makeConversation("conv-1", { title: "停止测试" });
    const { service, openConversationStream, stopRun } = createMockService(
      makeCandidates(),
      [conv1],
      { "conv-1": [] },
    );
    openConversationStream.mockResolvedValueOnce(live.response);

    const wrapper = mount(ChatPage, {
      global: { provide: { [graphServiceKey as symbol]: service } },
    });
    await flushPromises();

    await wrapper.find("textarea").setValue("写一段长文");
    await wrapper.find("form.ai-composer-wrap").trigger("submit");
    await flushPromises();

    const stopBtn = wrapper.get('button[aria-label="停止回复"]');
    await stopBtn.trigger("click");
    await flushPromises();

    expect(stopRun).toHaveBeenCalledTimes(1);
    expect(stopRun).toHaveBeenCalledWith({
      conversationId: "conv-1",
      runId: "run-1",
      instanceId: "inst-1",
      contextId: "ctx-1",
    });

    live.push({
      type: "message-finalized",
      conversationId: "conv-1",
      messageId: "m-a-2",
      runId: "run-1",
      fromSeq: 0,
      toSeq: 1,
      message: makeAssistantMessage("conv-1", "m-a-2", 2, {
        status: "cancelled",
        revision: 2,
        parts: [
          {
            id: "t-partial",
            seq: 1,
            kind: "text",
            text: "已收到的半段正文",
            state: "incomplete",
            startedAt: 1000,
            endedAt: 2000,
          },
        ],
      }),
    });
    live.close();
    await flushPromises();

    expect(wrapper.text()).toContain("已收到的半段正文");
    expect(wrapper.text()).toContain("已停止等待回复");
    wrapper.unmount();
  });

  it("finalizes status and detaches SSE when a fast run already completed before initial snapshot arrives", async () => {
    const live = controllableSseStream();
    let capturedSignal: AbortSignal | undefined;
    const conv1 = makeConversation("conv-1", { title: "快跑收敛" });
    const { service, openConversationStream } = createMockService(
      makeCandidates(),
      [conv1],
      { "conv-1": [] },
    );
    openConversationStream.mockImplementationOnce(async (_input, signal) => {
      capturedSignal = signal;
      return live.response;
    });

    const wrapper = mount(ChatPage, {
      global: { provide: { [graphServiceKey as symbol]: service } },
    });
    await flushPromises();

    await wrapper.find("textarea").setValue("快速回答");
    await wrapper.find("form.ai-composer-wrap").trigger("submit");
    await flushPromises();

    // Fast run finished before GET /stream connected: initial snapshot already has activeRun: null
    // and a terminal completed assistant message (no subsequent message-finalized frame).
    live.push({
      type: "snapshot",
      conversationId: "conv-1",
      streamSeq: 4,
      activeRun: null,
      rawRetentionState: "active",
      messages: [
        makeUserMessage("conv-1", "m-u-1", 1, "快速回答"),
        makeAssistantMessage("conv-1", "m-a-2", 2, {
          status: "completed",
          revision: 3,
          usageSummary: {
            tokensIn: 12,
            tokensOut: 8,
            tokensCacheRead: null,
            tokensCacheWrite: null,
            tokensReasoning: null,
            provenance: "provider",
            toolUsage: { searches: 2 },
          },
          parts: [
            {
              id: "t-fast",
              seq: 1,
              kind: "text",
              text: "瞬间完成的答案",
              state: "completed",
              startedAt: 1000,
              endedAt: 1200,
            },
          ],
          completedAt: "2026-12-30T08:00:01.200Z",
        }),
      ],
    });
    await flushPromises();

    expect(wrapper.text()).toContain("瞬间完成的答案");
    expect(wrapper.text()).not.toContain("正在等待模型回复");
    expect(wrapper.text()).toContain("搜索 2 次");
    expect(capturedSignal?.aborted).toBe(true);
    wrapper.unmount();
  });

  it("shows server web_search and web_fetch sources immediately during streaming and after group collapse/finalization", async () => {
    const live = controllableSseStream();
    const conv1 = makeConversation("conv-1", { title: "联网搜索流式" });
    const { service, openConversationStream } = createMockService(
      makeCandidates(),
      [conv1],
      { "conv-1": [] },
    );
    openConversationStream.mockResolvedValueOnce(live.response);

    const wrapper = mount(ChatPage, {
      global: { provide: { [graphServiceKey as symbol]: service } },
    });
    await flushPromises();

    await wrapper.find("textarea").setValue("查一下 PDF 支持");
    await wrapper.find("form.ai-composer-wrap").trigger("submit");
    await flushPromises();

    live.push({
      type: "segment-delta",
      conversationId: "conv-1",
      messageId: "m-a-2",
      runId: "run-1",
      fromSeq: 0,
      toSeq: 1,
      segmentId: "0-tool-0",
      kind: "tool",
      segmentPatch: {
        id: "0-tool-0",
        seq: 1,
        kind: "tool",
        origin: "server",
        callId: "ws-1",
        name: "web_search",
        state: "running",
        summaryText: "",
        sources: [],
        startedAt: 1000,
      },
    });
    await flushPromises();
    expect(wrapper.text()).toContain("联网搜索");

    // Completed with query & sources (and a sparser late commit must not wipe them).
    live.push({
      type: "segment-delta",
      conversationId: "conv-1",
      messageId: "m-a-2",
      runId: "run-1",
      fromSeq: 1,
      toSeq: 2,
      segmentId: "0-tool-0",
      kind: "tool",
      segmentPatch: {
        id: "0-tool-0",
        seq: 1,
        kind: "tool",
        origin: "server",
        callId: "ws-1",
        name: "web_search",
        state: "completed",
        summaryText: "Anthropic PDF support 32MB",
        sources: [{ url: "https://platform.claude.com/docs/pdf", title: "PDF Docs" }],
        startedAt: 1000,
        endedAt: 2000,
        durationMs: 1000,
      },
    });
    live.push({
      type: "segment-committed",
      conversationId: "conv-1",
      messageId: "m-a-2",
      runId: "run-1",
      fromSeq: 2,
      toSeq: 3,
      messageRevision: 2,
      segment: {
        id: "0-tool-0",
        seq: 1,
        kind: "tool",
        origin: "server",
        callId: "ws-1",
        name: "web_search",
        state: "completed",
        summaryText: "",
        sources: [],
        startedAt: 1000,
        endedAt: 1500,
        durationMs: 1000,
      },
    });
    await flushPromises();
    expect(wrapper.text()).toContain("1 个来源");
    expect(wrapper.text()).toContain("Anthropic PDF support 32MB");
    expect(wrapper.text()).toContain("https://platform.claude.com/docs/pdf");
    expect(wrapper.text()).not.toContain("未返回可展示的工具摘要。");

    live.push({
      type: "segment-delta",
      conversationId: "conv-1",
      messageId: "m-a-2",
      runId: "run-1",
      fromSeq: 3,
      toSeq: 4,
      segmentId: "0-tool-1",
      kind: "tool",
      segmentPatch: {
        id: "0-tool-1",
        seq: 2,
        kind: "tool",
        origin: "server",
        callId: "wf-1",
        name: "web_fetch",
        state: "completed",
        summaryText: "PDF Docs",
        sources: [{ url: "https://platform.claude.com/docs/pdf", title: "PDF Docs" }],
        startedAt: 2000,
        endedAt: 3000,
        durationMs: 1000,
      },
    });
    live.push({
      type: "segment-delta",
      conversationId: "conv-1",
      messageId: "m-a-2",
      runId: "run-1",
      fromSeq: 4,
      toSeq: 5,
      segmentId: "answer",
      kind: "text",
      delta: "支持最大 32MB PDF。",
      segmentPatch: {
        seq: 3,
        state: "streaming",
        startedAt: 3000,
        workSpanDurationMs: 2000,
      },
    });
    await flushPromises();
    expect(wrapper.text()).toContain("支持最大 32MB PDF。");
    await wrapper.get(".ai-activity-group__summary").trigger("click");
    await flushPromises();
    const steps = wrapper.findAll('[data-kind="tool"]');
    expect(steps).toHaveLength(2);
    expect(steps[0]!.text()).toContain("1 个来源");
    expect(steps[0]!.text()).toContain("Anthropic PDF support 32MB");
    expect(steps[1]!.text()).toContain("网页读取");
    expect(steps[1]!.text()).toContain("1 个来源");
    expect(steps[1]!.text()).toContain("PDF Docs");
    expect(wrapper.text()).not.toContain("未返回可展示的工具摘要。");
    wrapper.unmount();
  });

  it("keeps composer visible with disabled send button and shows actionable empty state when no callable models exist", async () => {
    const emptySnapshot = makeCandidates({ accounts: [] });
    const { service } = createMockService(emptySnapshot);
    const wrapper = mount(ChatPage, {
      global: { provide: { [graphServiceKey as symbol]: service } },
    });
    await flushPromises();

    expect(wrapper.text()).toContain("暂无可用模型");
    const submitBtn = wrapper.find('button[aria-label="发送消息"]');
    expect(submitBtn.exists()).toBe(true);
    expect(submitBtn.attributes("disabled")).toBeDefined();
    wrapper.unmount();
  });

  it("prefers model family icon over provider icon in chat picker rows and trigger", async () => {
    const { service } = createMockService(makeCandidates());
    const wrapper = mount(ChatPage, {
      global: { provide: { [graphServiceKey as symbol]: service } },
    });
    await flushPromises();

    const pickerTrigger = wrapper.get(".model-picker-trigger");
    await pickerTrigger.trigger("click");
    await flushPromises();

    await wrapper.get(".provider-switch-btn").trigger("click");
    await flushPromises();

    const deepseekTab = wrapper
      .findAll(".provider-option")
      .find(el => el.text().includes("DeepSeek"));
    expect(deepseekTab).toBeDefined();
    await deepseekTab!.trigger("click");
    await flushPromises();

    const r1Item = wrapper
      .findAll(".model-row-btn")
      .find(el => el.text().includes("DeepSeek R1"));
    expect(r1Item).toBeDefined();
    expect(ICON_ASSET_META.deepseek).toBeDefined();
    await r1Item!.trigger("click");
    await flushPromises();
    expect(wrapper.get(".model-picker-trigger").text()).toContain("DeepSeek R1");
    wrapper.unmount();
  });

  it("replays preset historical messages via ConversationStreamEvent without calling backend sendMessage", async () => {
    const { service, sendMessage } = createMockService(makeCandidates());
    const wrapper = mount(ChatPage, {
      global: { provide: { [graphServiceKey as symbol]: service } },
    });
    await flushPromises();

    await wrapper.get('[data-testid="chat-replay-toggle"]').trigger("click");
    const replayBar = wrapper.get('[data-testid="chat-replay-bar"]');

    await replayBar.get('select[aria-label="选择回放剧本"]').setValue("long-duration");
    await replayBar
      .findAll("button")
      .find(b => b.text().includes("一键渲染历史"))!
      .trigger("click");
    await flushPromises();

    expect(sendMessage).not.toHaveBeenCalled();
    const groupHeaders = wrapper
      .findAll(".ai-activity-group__summary")
      .map(el => el.text());
    expect(groupHeaders).toEqual(["已工作 7分钟28秒", "已工作 3小时54分钟"]);

    await replayBar.get('select[aria-label="选择回放剧本"]').setValue("all-tool-icons");
    await replayBar
      .findAll("button")
      .find(b => b.text().includes("一键渲染历史"))!
      .trigger("click");
    await flushPromises();
    await wrapper.get(".ai-activity-group__summary").trigger("click");
    const toolNames = wrapper
      .findAll('[data-kind="tool"]')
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
    const wrapper = mount(ChatPage, {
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
        { timeout: 4000 },
      );
      expect(wrapper.find(".katex-display .katex-html").exists()).toBe(true);
      expect(wrapper.get("pre code").text()).toContain("function");
      expect(wrapper.find("pre.shiki").exists()).toBe(false);

      await step.trigger("click");
      await vi.waitFor(() => expect(wrapper.find("pre.shiki").exists()).toBe(true));
      const highlighted = wrapper.get("pre.shiki").element;
      expect(wrapper.get("pre.shiki").classes()).toContain("light-plus");
      const lightPreStyle = wrapper.get("pre.shiki").attributes("style") ?? "";

      await step.trigger("click");
      expect(wrapper.text()).toContain("返回 5");
      expect(wrapper.get("pre.shiki").element).toBe(highlighted);

      setThemeMode("dark");
      selectTheme("catppuccin-mocha");
      await vi.waitFor(() =>
        expect(wrapper.get("pre.shiki").classes()).toContain("catppuccin-mocha"),
      );
      expect(wrapper.get("pre.shiki").attributes("style")).not.toBe(lightPreStyle);

      selectTheme("default-light");
      await vi.waitFor(() =>
        expect(wrapper.get("pre.shiki").classes()).toContain("light-plus"),
      );
    } finally {
      wrapper.unmount();
      disposeThemeRuntime();
    }
  });

  it("prevents in-app navigation for all reply links and only opens valid http/https links externally", async () => {
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
    try {
      const conv1 = makeConversation("conv-1", { title: "链接测试" });
      const linkMsg = makeAssistantMessage("conv-1", "m-links", 2, {
        status: "completed",
        parts: [
          {
            id: "seg-links",
            seq: 1,
            kind: "text",
            text: [
              "[合法 HTTPS](https://example.com/docs?q=1)",
              "[合法 HTTP](http://example.org/info)",
              "[相对路径](/nonexistent/path)",
              "[裸路径](docs/readme.md)",
              "[片段锚点](#section)",
            ].join("\n"),
            state: "completed",
            startedAt: 1000,
            endedAt: 1500,
          },
        ],
      });
      const { service } = createMockService(makeCandidates(), [conv1], {
        "conv-1": [makeUserMessage("conv-1", "m-u1", 1, "给我一些链接"), linkMsg],
      });

      const wrapper = mount(ChatPage, {
        global: { provide: { [graphServiceKey as symbol]: service } },
      });
      await flushPromises();

      const anchors = wrapper.findAll(".stream-message a");
      expect(anchors.length).toBeGreaterThanOrEqual(5);

      const clickAnchor = (label: string) => {
        const el = anchors.find(a => a.text() === label)!.element;
        const ev = new MouseEvent("click", { bubbles: true, cancelable: true });
        el.dispatchEvent(ev);
        return ev;
      };

      expect(clickAnchor("合法 HTTPS").defaultPrevented).toBe(true);
      expect(openSpy).toHaveBeenCalledWith(
        "https://example.com/docs?q=1",
        "_blank",
        "noopener,noreferrer",
      );

      openSpy.mockClear();
      for (const badLabel of ["相对路径", "裸路径", "片段锚点"]) {
        expect(clickAnchor(badLabel).defaultPrevented).toBe(true);
      }
      expect(openSpy).not.toHaveBeenCalled();

      wrapper.unmount();
    } finally {
      openSpy.mockRestore();
    }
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

describe("server-authoritative timing projection", () => {
  it("never recomputes or shrinks server workSpanDurationsMs during projection", () => {
    const state = applyConversationStreamEvent(createConversationStreamState("conv-1"), {
      type: "snapshot",
      conversationId: "conv-1",
      streamSeq: 1,
      activeRun: null,
      rawRetentionState: "active",
      messages: [
        makeAssistantMessage("conv-1", "a-1", 1, {
          status: "completed",
          displayMeta: {
            providerId: "openai",
            providerDisplayName: "OpenAI",
            offeringId: "openai-api",
            accountId: "acc-1",
            accountDisplayName: "Work",
            modelId: "gpt-5",
            modelDisplayName: "GPT-5",
            protocol: "openai-responses",
            endpointLabel: "OpenAI Responses",
            thinkingSummary: "思考 Medium",
            responseStartedAt: 1000,
            responseDurationMs: 18_000,
            workSpanDurationsMs: { "text-1": 9_000 },
          },
          parts: [
            {
              id: "r-1",
              seq: 1,
              kind: "reasoning",
              mode: "full",
              text: "分析中",
              state: "completed",
              startedAt: 1000,
              endedAt: 5000,
              durationMs: 4000,
            },
            {
              id: "text-1",
              seq: 2,
              kind: "text",
              text: "结果",
              state: "completed",
              startedAt: 10_000,
              endedAt: 19_000,
            },
          ],
        }),
      ],
    });
    const projected = projectToOmniChatMessages(state.messages);
    const group = projected[0]!.content[0]!;
    expect(group.type).toBe("ai-activity-group");
    if (group.type === "ai-activity-group") {
      expect(group.data.durationMs).toBe(9_000);
    }
  });
});
