import {
  computed,
  inject,
  ref,
  shallowRef,
  watch,
  type ComputedRef,
  type InjectionKey,
  type Ref,
} from "vue";
import type {
  ChangeConversationRequest,
  ChatCandidatesSnapshot,
  ConversationUsageSummary,
  IGraphAgentService,
  ModelSelection,
} from "@astra-conductor/contract/graph-agent";
import { buildEmptyDraftUsageSummary } from "./chat-usage.js";
import { useChatSelection } from "./use-chat-selection.js";
import { useChatSession } from "./use-chat-session.js";

export interface ChatWorkspace {
  service: IGraphAgentService;
  candidates: Ref<ChatCandidatesSnapshot | null>;
  loadError: Ref<string>;
  loading: Ref<boolean>;
  refreshingAccounts: Ref<Record<string, boolean>>;
  savingConversation: Ref<boolean>;
  selection: ReturnType<typeof useChatSelection>;
  session: ReturnType<typeof useChatSession>;
  conversationUsage: ComputedRef<ConversationUsageSummary>;
  usageLoading: Ref<boolean>;
  blocked: ComputedRef<boolean>;
  activeConversationTitle: ComputedRef<string>;
  loadCandidates: () => Promise<void>;
  refreshConversationUsage: () => Promise<void>;
  ensureUsageFresh: () => Promise<void>;
  refreshAccountCatalog: (accountId: string) => Promise<void>;
  renameConversation: (conversationId: string, title: string) => Promise<boolean>;
  deleteConversation: (conversationId: string) => Promise<boolean>;
  mount: () => void;
  dispose: () => void;
}

export const chatWorkspaceKey: InjectionKey<ChatWorkspace> = Symbol(
  "graphAgentChatWorkspace",
);

/**
 * 根级聊天工作区状态：
 * - 供左侧主侧栏（新建对话、会话列表）与正式 ChatPage 共享；
 * - 管理模型候选、会话列表与 SSE 失效事件订阅；
 * - 页面卸载或 pagehide 仅分离客户端增量流，绝不中止服务端上游任务。
 */
export function createChatWorkspace(service: IGraphAgentService): ChatWorkspace {
  const candidates = shallowRef<ChatCandidatesSnapshot | null>(null);
  const loadError = ref("");
  const loading = ref(true);
  const refreshingAccounts = ref<Record<string, boolean>>({});
  const savingConversation = ref(false);

  const rawUsage = shallowRef<ConversationUsageSummary | null>(null);
  const usageLoading = ref(false);
  const usageStale = ref(true);
  let usageSeq = 0;

  const selection = useChatSelection(candidates, () => session.streaming.value);
  const blocked = computed(
    () => Boolean(loadError.value) || !candidates.value || !selection.active.value,
  );
  const session = useChatSession({
    service,
    candidates,
    active: selection.active,
    thinkingOverride: selection.thinkingOverride,
    isBlocked: () => blocked.value,
    onStale: () => void loadCandidates(),
    onSelectDefaultModel: target => selection.applySelection(target),
    onUsageInvalidated: () => {
      usageStale.value = true;
      void refreshConversationUsage();
    },
  });

  function currentSelectionForUsage(): ModelSelection | undefined {
    const target = selection.active.value;
    if (!target) return undefined;
    return {
      providerId: target.account.providerId,
      accountId: target.account.accountId,
      modelId: target.model.modelId,
      protocol: target.endpoint.protocol,
    };
  }

  async function refreshConversationUsage(): Promise<void> {
    const convId = session.activeConversationId.value;
    if (!convId || session.isReplaySession.value) {
      ++usageSeq;
      rawUsage.value = null;
      usageLoading.value = false;
      usageStale.value = false;
      return;
    }
    if (typeof service.getConversationUsage !== "function") {
      usageStale.value = false;
      return;
    }
    const seq = ++usageSeq;
    usageLoading.value = true;
    try {
      const sel = currentSelectionForUsage();
      const res = await service.getConversationUsage({
        conversationId: convId,
        ...(sel ? { selection: sel } : {}),
      });
      if (seq !== usageSeq || session.activeConversationId.value !== convId) return;
      if (res.ok) {
        rawUsage.value = res.value;
        usageStale.value = false;
      }
    } catch {
      // Usage fetch is best-effort read-only; never interrupt chat flow.
    } finally {
      if (seq === usageSeq) usageLoading.value = false;
    }
  }

  async function ensureUsageFresh(): Promise<void> {
    const convId = session.activeConversationId.value;
    if (!convId || session.isReplaySession.value) return;
    if (usageStale.value || !rawUsage.value || rawUsage.value.conversationId !== convId) {
      await refreshConversationUsage();
    }
  }

  const conversationUsage = computed<ConversationUsageSummary>(() => {
    const convId = session.activeConversationId.value;
    if (!convId || session.isReplaySession.value) {
      return buildEmptyDraftUsageSummary(selection.active.value?.endpoint ?? null);
    }
    if (rawUsage.value && rawUsage.value.conversationId === convId) {
      return rawUsage.value;
    }
    return buildEmptyDraftUsageSummary(selection.active.value?.endpoint ?? null);
  });

  const activeConversationTitle = computed(() => {
    const id = session.activeConversationId.value;
    if (!id) return "新对话";
    const match = session.conversations.value.find(item => item.conversationId === id);
    return match?.title || "新对话";
  });

  let loadSeq = 0;
  async function loadCandidates() {
    const seq = ++loadSeq;
    loading.value = !candidates.value;
    try {
      const res = await service.listChatCandidates();
      if (seq !== loadSeq) return;
      if (!res.ok) {
        loadError.value = res.error.message;
        return;
      }
      loadError.value = "";
      const previous = candidates.value;
      candidates.value = res.value;
      if (previous && previous.contextId !== res.value.contextId) {
        session.clear();
        selection.reset();
        void session.loadConversations();
      }
      selection.reconcile(res.value);
    } catch (err) {
      if (seq === loadSeq) {
        loadError.value = err instanceof Error ? err.message : "读取可用模型失败";
      }
    } finally {
      if (seq === loadSeq) loading.value = false;
    }
  }

  async function refreshAccountCatalog(accountId: string) {
    const snap = candidates.value;
    if (!snap || refreshingAccounts.value[accountId]) return;
    refreshingAccounts.value = { ...refreshingAccounts.value, [accountId]: true };
    try {
      const res = await service.refreshCatalog({
        instanceId: snap.instanceId,
        contextId: snap.contextId,
        accountId,
      });
      if (!res.ok) {
        session.error.value = res.error.message;
      } else {
        await loadCandidates();
      }
    } catch (err) {
      session.error.value = err instanceof Error ? err.message : "读取模型目录失败";
    } finally {
      const next = { ...refreshingAccounts.value };
      delete next[accountId];
      refreshingAccounts.value = next;
    }
  }

  async function mutateConversation(
    request: ChangeConversationRequest,
    fallbackMessage: string,
  ): Promise<boolean> {
    const snap = candidates.value;
    if (!snap || savingConversation.value) return false;
    savingConversation.value = true;
    try {
      const res = await service.changeConversation(request);
      if (candidates.value?.contextId !== snap.contextId) return false;
      if (!res.ok) {
        session.error.value = res.error.message;
        return false;
      }
      if (
        request.action === "delete" &&
        session.activeConversationId.value === request.conversationId
      ) {
        session.createNewConversation();
      }
      await session.refreshConversations();
      return true;
    } catch (err) {
      session.error.value = err instanceof Error ? err.message : fallbackMessage;
      return false;
    } finally {
      savingConversation.value = false;
    }
  }

  async function renameConversation(
    conversationId: string,
    title: string,
  ): Promise<boolean> {
    const snap = candidates.value;
    const trimmed = title.trim();
    if (!snap || !trimmed) return false;
    return mutateConversation(
      {
        conversationId,
        instanceId: snap.instanceId,
        contextId: snap.contextId,
        action: "rename",
        title: trimmed,
      },
      "重命名会话失败",
    );
  }

  async function deleteConversation(conversationId: string): Promise<boolean> {
    const snap = candidates.value;
    if (!snap) return false;
    return mutateConversation(
      {
        conversationId,
        instanceId: snap.instanceId,
        contextId: snap.contextId,
        action: "delete",
      },
      "删除会话失败",
    );
  }

  let mounted = false;
  let stopModelEvents: undefined | (() => void);
  let stopChatEvents: undefined | (() => void);
  let stopSelectionWatch: undefined | (() => void);

  function handlePageHide() {
    // 页面卸载或隐藏仅分离客户端 SSE 订阅，绝不中止服务端上游任务。
    session.detachStream();
  }

  function mount() {
    if (mounted) return;
    mounted = true;
    if (typeof window !== "undefined") {
      window.addEventListener("pagehide", handlePageHide);
    }
    void loadCandidates();
    void session.loadConversations();
    stopSelectionWatch = watch(
      () => {
        const target = selection.active.value;
        if (!target) return "";
        return `${target.account.providerId}:${target.account.accountId}:${target.model.modelId}:${target.endpoint.protocol}:${target.endpoint.contextWindow ?? ""}`;
      },
      (nextKey, prevKey) => {
        if (nextKey !== prevKey && session.activeConversationId.value) {
          usageStale.value = true;
          void refreshConversationUsage();
        }
      },
    );
    stopModelEvents = service.subscribe(event => {
      if (
        event.resync ||
        event.reasons.includes("bindings") ||
        event.reasons.includes("catalogs") ||
        event.reasons.includes("model-settings")
      ) {
        void loadCandidates();
        if (session.activeConversationId.value) {
          usageStale.value = true;
          void refreshConversationUsage();
        }
      }
    });
    stopChatEvents = service.subscribeChat(event => {
      if (
        event.resync ||
        event.reasons.includes("conversations") ||
        event.reasons.includes("messages") ||
        event.reasons.includes("run-state")
      ) {
        void session.refreshConversations();
        if (
          session.activeConversationId.value &&
          (event.resync ||
            event.reasons.includes("messages") ||
            event.reasons.includes("run-state"))
        ) {
          usageStale.value = true;
          void refreshConversationUsage();
        }
      }
    });
  }

  function dispose() {
    if (!mounted) return;
    mounted = false;
    session.detachStream();
    if (typeof window !== "undefined") {
      window.removeEventListener("pagehide", handlePageHide);
    }
    stopModelEvents?.();
    stopChatEvents?.();
    stopSelectionWatch?.();
    stopModelEvents = undefined;
    stopChatEvents = undefined;
    stopSelectionWatch = undefined;
  }

  return {
    service,
    candidates,
    loadError,
    loading,
    refreshingAccounts,
    savingConversation,
    selection,
    session,
    conversationUsage,
    usageLoading,
    blocked,
    activeConversationTitle,
    loadCandidates,
    refreshConversationUsage,
    ensureUsageFresh,
    refreshAccountCatalog,
    renameConversation,
    deleteConversation,
    mount,
    dispose,
  };
}

export function useChatWorkspace(): ChatWorkspace {
  const workspace = inject(chatWorkspaceKey);
  if (!workspace) throw new Error("GraphAgent chat workspace was not provided");
  return workspace;
}
