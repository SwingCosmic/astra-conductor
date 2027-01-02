import {
  computed,
  inject,
  ref,
  shallowRef,
  type ComputedRef,
  type InjectionKey,
  type Ref,
} from "vue";
import type {
  ChangeConversationRequest,
  ChatCandidatesSnapshot,
  IGraphAgentService,
} from "@astra-conductor/contract/graph-agent";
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
  blocked: ComputedRef<boolean>;
  activeConversationTitle: ComputedRef<string>;
  loadCandidates: () => Promise<void>;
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
    stopModelEvents = service.subscribe(event => {
      if (
        event.resync ||
        event.reasons.includes("bindings") ||
        event.reasons.includes("catalogs") ||
        event.reasons.includes("model-settings")
      ) {
        void loadCandidates();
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
    stopModelEvents = undefined;
    stopChatEvents = undefined;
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
    blocked,
    activeConversationTitle,
    loadCandidates,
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
