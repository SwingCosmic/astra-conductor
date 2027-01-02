import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { defineComponent } from "vue";
import type {
  ChatCandidatesSnapshot,
  ConversationListItem,
  GraphChatChangedEvent,
  IGraphAgentService,
} from "@astra-conductor/contract/graph-agent";
import type {
  IStartupUpgradeService,
  StartupUpgradeStatus,
} from "@astra-conductor/contract/common";
import {
  credentialServiceKey,
  providerServiceKey,
  startupUpgradeServiceKey,
} from "@astra-conductor/shared-ui";
import App from "../src/App.vue";
import SidebarConversationList from "../src/components/chat/SidebarConversationList.vue";
import SidebarProjectsPlaceholder from "../src/components/chat/SidebarProjectsPlaceholder.vue";
import { graphServiceKey } from "../src/services/graph-agent-service";

function makeConversation(
  conversationId: string,
  overrides: Partial<ConversationListItem> = {},
): ConversationListItem {
  return {
    conversationId,
    workspaceId: "chat-default",
    kind: "direct",
    purpose: "discussion",
    title: `会话 ${conversationId}`,
    titleSource: "auto",
    activityStatus: "idle",
    hasUnread: false,
    unreadCount: 0,
    lastReadSeq: 0,
    lastRunStatus: "completed",
    rawRetentionState: "active",
    canUnarchive: false,
    messageCount: 2,
    lastMessageSeq: 2,
    lastMessagePreview: "预览",
    revision: 1,
    createdAt: "2027-01-01T00:00:00.000Z",
    updatedAt: "2027-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeCandidates(contextId = "ctx-1"): ChatCandidatesSnapshot {
  return {
    instanceId: "inst-1",
    contextId,
    settingsRevision: "set-1",
    generatedAt: "2027-01-01T00:00:00.000Z",
    accounts: [],
  };
}

function createAppMockService(initialConversations: ConversationListItem[]) {
  let conversations = [...initialConversations];
  let chatListener: ((event: GraphChatChangedEvent) => void) | undefined;
  const listConversations = vi.fn(async () => ({
    ok: true as const,
    value: { items: conversations, nextCursor: null },
  }));
  const listMessages = vi.fn(async ({ conversationId }: { conversationId: string }) => ({
    ok: true as const,
    value: {
      conversationId,
      messages: [],
      activeRun: null,
      rawRetentionState: "active" as const,
      hasMore: false,
      nextCursor: null,
    },
  }));
  const changeConversation = vi.fn(async () => ({
    ok: true as const,
    value: { ok: true as const },
  }));
  const subscribeChat = vi.fn((cb: (event: GraphChatChangedEvent) => void) => {
    chatListener = cb;
    return () => {
      chatListener = undefined;
    };
  });
  const providers = {
    getSnapshot: vi.fn(async () => ({
      ok: true as const,
      value: {
        instanceId: "inst-1",
        revision: 1,
        backend: { contextId: "ctx-1", kind: "private" as const, ready: true },
        providers: [],
        accounts: [],
        connections: [],
      },
    })),
    subscribe: vi.fn(() => () => undefined),
  };
  const credentials = {
    getStatus: vi.fn(async () => ({
      ok: true as const,
      value: {
        wizard: { requiresAttention: true, summary: "有待继续的凭据设置" },
      },
    })),
    subscribe: vi.fn(() => () => undefined),
  };

  const service = {
    providers,
    credentials,
    appearance: {
      get: vi.fn(async () => ({ ok: true as const, value: null })),
      save: vi.fn(async () => ({ ok: true as const, value: null })),
    },
    waitForEvents: vi.fn(async () => ({ ok: true as const, value: undefined })),
    getSnapshot: vi.fn(async () => ({ ok: true as const, value: {} })),
    subscribe: vi.fn(() => () => undefined),
    subscribeChat,
    listChatCandidates: vi.fn(async () => ({
      ok: true as const,
      value: makeCandidates("ctx-1"),
    })),
    listConversations,
    listMessages,
    changeConversation,
    refreshCatalog: vi.fn(async () => ({ ok: true as const, value: {} })),
  } as unknown as IGraphAgentService;

  return {
    service,
    providers,
    credentials,
    listConversations,
    listMessages,
    setConversations(next: ConversationListItem[]) {
      conversations = next;
    },
    emitChatEvent(event: GraphChatChangedEvent) {
      chatListener?.(event);
    },
  };
}

beforeEach(() => {
  window.localStorage.clear();
});

describe("SidebarConversationList & SidebarProjectsPlaceholder", () => {
  it("uses floating DropdownMenu, disables archive and running delete, confirms delete via dialog, and renames inline", async () => {
    const idleItem = makeConversation("c-idle", {
      title: "普通会话",
      activityStatus: "idle",
    });
    const runningItem = makeConversation("c-run", {
      title: "运行中会话",
      activityStatus: "running",
    });
    const wrapper = mount(SidebarConversationList, {
      props: {
        conversations: [idleItem, runningItem],
        activeConversationId: "c-idle",
        isChatActive: true,
        loading: false,
        saving: false,
      },
    });

    // Running item's delete action is disabled in the popup menu.
    const triggers = wrapper.findAll(".dropdown-trigger");
    await triggers[1]!.trigger("click");
    const runningItems = wrapper.findAll('[role="menuitem"]');
    expect(
      runningItems.find(b => b.text().includes("归档"))?.attributes("disabled"),
    ).toBeDefined();
    expect(
      runningItems.find(b => b.text().includes("删除"))?.attributes("disabled"),
    ).toBeDefined();
    // Close running menu.
    await triggers[1]!.trigger("click");

    // Idle item inline rename + Escape cancel.
    await triggers[0]!.trigger("click");
    await wrapper
      .findAll('[role="menuitem"]')
      .find(b => b.text().includes("重命名"))!
      .trigger("click");
    await flushPromises();
    const input = wrapper.get(".sb-rename-input");
    await input.setValue("临时改名");
    await input.trigger("keydown", { key: "Escape" });
    expect(wrapper.find(".sb-rename-input").exists()).toBe(false);
    expect(wrapper.emitted("rename")).toBeUndefined();

    // Idle item inline rename + submit. (Re-query trigger since row re-mounted after rename.)
    await wrapper.findAll(".dropdown-trigger")[0]!.trigger("click");
    await wrapper
      .findAll('[role="menuitem"]')
      .find(b => b.text().includes("重命名"))!
      .trigger("click");
    await flushPromises();
    await wrapper.get(".sb-rename-input").setValue("已重命名标题");
    await wrapper.get(".sb-rename-form").trigger("submit");
    await flushPromises();
    expect(wrapper.emitted("rename")).toEqual([["c-idle", "已重命名标题"]]);

    // Idle item delete opens FormDialog confirmation instead of expanding list row.
    await wrapper.findAll(".dropdown-trigger")[0]!.trigger("click");
    await wrapper
      .findAll('[role="menuitem"]')
      .find(b => b.text().includes("删除"))!
      .trigger("click");
    const dialog = wrapper.get("dialog");
    expect(dialog.text()).toContain("永久删除此会话");
    await dialog
      .findAll("button")
      .find(b => b.text().includes("确认删除"))!
      .trigger("click");
    expect(wrapper.emitted("delete")).toEqual([["c-idle"]]);
    expect(wrapper.find("dialog").exists()).toBe(false);

    wrapper.unmount();
  });

  it("renders collapsible projects placeholder without fake buttons", async () => {
    const wrapper = mount(SidebarProjectsPlaceholder);
    expect(wrapper.text()).toContain("即将支持");
    expect(wrapper.text()).toContain("项目任务列表尚未开放");
    await wrapper.get(".sb-section-head").trigger("click");
    expect(wrapper.find(".sb-project-placeholder").exists()).toBe(false);
    wrapper.unmount();
  });
});

describe("App harness sidebar integration", () => {
  it("keeps 3 bottom nav items, places settings beside compact theme switch, enforces mayLeave guard, and refreshes sidebar on background chat events", async () => {
    const conv1 = makeConversation("c1", { title: "首条对话" });
    const conv2 = makeConversation("c2", { title: "第二条对话" });
    const mock = createAppMockService([conv1, conv2]);
    const mayLeave = vi.fn(async () => false);

    const ModelsStub = defineComponent({
      name: "ModelsPage",
      setup(_, { expose }) {
        expose({ mayLeave });
        return {};
      },
      template: `<div data-testid="models-stub">Models</div>`,
    });
    const ChatStub = defineComponent({
      name: "ChatPage",
      props: { sidebarCollapsed: Boolean },
      emits: ["configure", "expandSidebar", "newConversation"],
      template: `<div data-testid="chat-stub" :data-collapsed="sidebarCollapsed">Chat</div>`,
    });
    const SettingsStub = defineComponent({
      name: "SettingsPage",
      template: `<div data-testid="settings-stub">Settings</div>`,
    });

    const wrapper = mount(App, {
      global: {
        provide: {
          [graphServiceKey as symbol]: mock.service,
          [providerServiceKey as symbol]: mock.providers,
          [credentialServiceKey as symbol]: mock.credentials,
        },
        stubs: {
          StartupGate: { template: `<div><slot /></div>` },
          ModelsPage: ModelsStub,
          ChatPage: ChatStub,
          SettingsPage: SettingsStub,
          ProvidersPage: {
            template: `<div data-testid="providers-stub">Providers</div>`,
          },
          CredentialsPage: {
            template: `<div data-testid="credentials-stub">Credentials</div>`,
          },
        },
      },
    });
    await flushPromises();

    // Bottom navigation has 3 items (models, providers, credentials); settings is in footer.
    const navButtons = wrapper.findAll("nav[aria-label='主导航'] button");
    expect(navButtons.map(b => b.text())).toEqual(["模型配置", "供应商", "凭据管理"]);
    expect(wrapper.find("nav[aria-label='主导航'] .nav-badge").exists()).toBe(true);
    expect(wrapper.find(".theme-quick-switch.is-compact").exists()).toBe(true);
    expect(wrapper.find('[data-testid="sidebar-settings-btn"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="sidebar-projects-placeholder"]').exists()).toBe(
      true,
    );

    // Navigate to ModelsPage and block leaving via mayLeave() = false.
    await navButtons[0]!.trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-testid="models-stub"]').exists()).toBe(true);

    await wrapper.get('[data-conversation-id="c2"]').trigger("click");
    await flushPromises();
    expect(mayLeave).toHaveBeenCalledTimes(1);
    expect(wrapper.find('[data-testid="models-stub"]').exists()).toBe(true);

    await wrapper.get('[data-testid="chat-new-conversation"]').trigger("click");
    await flushPromises();
    expect(mayLeave).toHaveBeenCalledTimes(2);
    expect(wrapper.find('[data-testid="models-stub"]').exists()).toBe(true);

    // Allow leaving -> navigates to ChatPage and selects c2.
    mayLeave.mockResolvedValueOnce(true);
    await wrapper.get('[data-conversation-id="c2"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-testid="chat-stub"]').exists()).toBe(true);
    expect(mock.listMessages).toHaveBeenCalledWith({ conversationId: "c2", limit: 100 });

    // Navigate to Settings via footer button, receive background chat event -> sidebar refreshes.
    await wrapper.get('[data-testid="sidebar-settings-btn"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-testid="settings-stub"]').exists()).toBe(true);
    expect(wrapper.get('[data-testid="sidebar-settings-btn"]').classes()).toContain(
      "active",
    );

    const callsBefore = mock.listConversations.mock.calls.length;
    mock.setConversations([
      conv1,
      conv2,
      makeConversation("c3", { title: "后台新增会话", activityStatus: "running" }),
    ]);
    mock.emitChatEvent({
      stamp: {
        scope: "graph-agent.chat",
        instanceId: "inst-1",
        revision: 2,
      },
      contextId: "ctx-1",
      resync: false,
      reasons: ["conversations"],
    });
    await flushPromises();
    expect(mock.listConversations.mock.calls.length).toBeGreaterThan(callsBefore);
    expect(wrapper.find('[data-conversation-id="c3"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="settings-stub"]').exists()).toBe(true);

    // Collapse sidebar from top bar shows expand button on management page.
    await wrapper.get('[data-testid="shell-sidebar-collapse"]').trigger("click");
    expect(wrapper.find('[data-testid="mgmt-expand-sidebar"]').exists()).toBe(true);
    await wrapper.get('[data-testid="mgmt-expand-sidebar"]').trigger("click");
    expect(wrapper.find('[data-testid="mgmt-expand-sidebar"]').exists()).toBe(false);

    wrapper.unmount();
  });

  it("defers chat workspace requests until StartupGate completes initialization", async () => {
    const mock = createAppMockService([makeConversation("c1", { title: "已有会话" })]);
    let statusListener: ((status: StartupUpgradeStatus) => void) | undefined;
    const initializingStatus: StartupUpgradeStatus = {
      phase: "initializing",
      targetBusinessVersion: 2,
      targetCredentialVersion: 2,
      total: 0,
      completed: 0,
      percent: 0,
      currentLabel: "正在初始化",
    };
    const startupService: IStartupUpgradeService = {
      getStatus: vi.fn(async () => ({ ok: true as const, value: initializingStatus })),
      retry: vi.fn(async () => ({ ok: true as const, value: initializingStatus })),
      subscribe: vi.fn(cb => {
        statusListener = cb;
        return () => {
          statusListener = undefined;
        };
      }),
    };

    const wrapper = mount(App, {
      global: {
        provide: {
          [graphServiceKey as symbol]: mock.service,
          [providerServiceKey as symbol]: mock.providers,
          [credentialServiceKey as symbol]: mock.credentials,
          [startupUpgradeServiceKey as symbol]: startupService,
        },
        stubs: {
          ChatPage: defineComponent({ template: '<div data-testid="chat-stub" />' }),
          ModelsPage: true,
          ProvidersPage: true,
          CredentialsPage: true,
          SettingsPage: true,
        },
      },
    });
    await flushPromises();

    // While backend startup gate is still initializing, no chat/credential API calls fire.
    expect(mock.listConversations).not.toHaveBeenCalled();
    expect(mock.service.listChatCandidates).not.toHaveBeenCalled();
    expect(mock.credentials.getStatus).not.toHaveBeenCalled();

    // Once startup completes, prepareStartup runs and mounts chat workspace cleanly.
    statusListener?.({ ...initializingStatus, phase: "idle", percent: 100 });
    await flushPromises();
    expect(mock.listConversations).toHaveBeenCalledTimes(1);
    expect(mock.service.listChatCandidates).toHaveBeenCalledTimes(1);
    expect(mock.credentials.getStatus).toHaveBeenCalledTimes(1);

    wrapper.unmount();
  });
});
