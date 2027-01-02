import { computed, nextTick, ref, shallowRef, type ComputedRef, type Ref } from "vue";
import {
  DEFAULT_CHAT_WORKSPACE_ID,
  type ChatCandidatesSnapshot,
  type ChatThinkingOverride,
  type ConversationListItem,
  type IGraphAgentService,
  type ModelSelection,
  type SendChatMessageResult,
} from "@astra-conductor/contract/graph-agent";
import type { ChatMessage, InputContext, MessageOperations } from "@lovekicher/omnichat";
import {
  createConversationStreamState,
  projectToOmniChatMessages,
  sanitizePublicMessage,
} from "./chat-content.js";
import type { ChatReplayPreset } from "./chat-replay.js";
import { describeThinking, resolveEffectiveThinking } from "./chat-thinking.js";
import { useChatExpand } from "./use-chat-expand.js";
import type { ResolvedChatTarget } from "./use-chat-selection.js";
import { useChatStreamRunner } from "./use-chat-stream-runner.js";

/** 展示头部的模型元信息，优先取服务端冻结的 displayMeta。 */
export interface SentMetadata {
  modelDisplayName: string;
  providerDisplayName: string;
  accountDisplayName: string;
  endpointLabel: string;
  thinkingSummary: string | null;
}

const currentUser = { id: "user", name: "你" };
const users = [currentUser, { id: "assistant", name: "AI 助手" }];

export interface ChatSessionOptions {
  service: IGraphAgentService;
  candidates: Readonly<Ref<ChatCandidatesSnapshot | null>>;
  active: ComputedRef<ResolvedChatTarget | null>;
  thinkingOverride: Readonly<Ref<ChatThinkingOverride | null>>;
  /** 没有可用模型或状态已过期时为真，此时不能发送。 */
  isBlocked: () => boolean;
  /** 发送失败后回调，页面借此重新读取候选。 */
  onStale: () => void;
  /** 切换会话时同步会话默认模型选型。 */
  onSelectDefaultModel?: (selection: ModelSelection | undefined) => void;
  /** 会话切换、步骤完成或消息结算时通知刷新用量快照。 */
  onUsageInvalidated?: () => void;
}

function generateClientMessageId(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return `client-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * 内置 IM 会话状态（薄客户端）：
 * - 持久化会话与消息全部以服务端为唯一权威；
 * - 实时流经 ConversationStreamEvent 归约后由纯函数 projectToOmniChatMessages 投影；
 * - 退订/卸载/切页仅断开客户端 SSE 订阅，绝不中断服务端上游运行。
 */
export function useChatSession(options: ChatSessionOptions) {
  const {
    service,
    candidates,
    active,
    thinkingOverride,
    isBlocked,
    onStale,
    onSelectDefaultModel,
    onUsageInvalidated,
  } = options;

  const conversations = shallowRef<ConversationListItem[]>([]);
  const activeConversationId = ref<string | null>(null);
  const conversationsLoading = ref(false);
  const pendingSentMeta = shallowRef<SentMetadata | null>(null);
  const draft = ref("");
  const sending = ref(false);

  let conversationLoadSeq = 0;
  let listLoadSeq = 0;

  let syncTickerRef: () => void = () => undefined;
  let stopTickerRef: () => void = () => undefined;

  const runner = useChatStreamRunner({
    service,
    candidates,
    activeConversationId,
    onSyncTicker: () => syncTickerRef(),
    onStopTicker: () => stopTickerRef(),
    onStepFinished: () => onUsageInvalidated?.(),
    onRunFinalized: () => {
      void refreshConversations();
      onUsageInvalidated?.();
    },
  });
  const {
    streamState,
    activeRun,
    statusText,
    error,
    stopping,
    isReplaySession,
    detachStream,
    attachStream,
    handleStreamEvent,
    stop,
  } = runner;

  const unifiedMessages = computed(() => streamState.value.messages);
  const expand = useChatExpand(unifiedMessages);
  syncTickerRef = () => expand.syncTicker();
  stopTickerRef = () => expand.stopTicker();

  const messages = computed<ChatMessage[]>(() =>
    projectToOmniChatMessages(streamState.value.messages, {
      rawRetentionState: streamState.value.rawRetentionState,
    }),
  );

  const streaming = computed(() => sending.value || activeRun.value !== null);

  const lastSentMeta = computed<SentMetadata | null>(() => {
    const list = streamState.value.messages;
    for (let i = list.length - 1; i >= 0; i--) {
      const meta = list[i]?.displayMeta;
      if (meta) {
        return {
          modelDisplayName: meta.modelDisplayName,
          providerDisplayName: meta.providerDisplayName,
          accountDisplayName: meta.accountDisplayName,
          endpointLabel: meta.endpointLabel,
          thinkingSummary: meta.thinkingSummary,
        };
      }
    }
    return pendingSentMeta.value;
  });

  async function refreshConversations(): Promise<ConversationListItem[]> {
    const seq = ++listLoadSeq;
    conversationsLoading.value = conversations.value.length === 0;
    try {
      const res = await service.listConversations({
        workspaceId: DEFAULT_CHAT_WORKSPACE_ID,
        limit: 50,
      });
      if (seq !== listLoadSeq) return conversations.value;
      if (!res.ok) {
        error.value = res.error.message;
        return conversations.value;
      }
      conversations.value = res.value.items;
      return res.value.items;
    } catch (err) {
      if (seq === listLoadSeq) {
        error.value = err instanceof Error ? err.message : "读取会话列表失败";
      }
      return conversations.value;
    } finally {
      if (seq === listLoadSeq) conversationsLoading.value = false;
    }
  }

  async function loadConversations() {
    const seq = conversationLoadSeq;
    const items = await refreshConversations();
    if (seq !== conversationLoadSeq || sending.value) return;
    if (isReplaySession.value) return;
    const currentId = activeConversationId.value;
    if (currentId && items.some(item => item.conversationId === currentId)) {
      return;
    }
    const first = items[0];
    if (first) await selectConversation(first.conversationId);
  }

  async function selectConversation(conversationId: string) {
    const seq = ++conversationLoadSeq;
    isReplaySession.value = false;
    detachStream();
    activeConversationId.value = conversationId;
    draft.value = "";
    streamState.value = createConversationStreamState(conversationId);
    expand.resetExpanded();
    pendingSentMeta.value = null;
    error.value = "";
    statusText.value = "";

    const listed = conversations.value.find(c => c.conversationId === conversationId);
    if (listed?.defaultSelection) onSelectDefaultModel?.(listed.defaultSelection);
    onUsageInvalidated?.();

    try {
      const res = await service.listMessages({ conversationId, limit: 100 });
      if (seq !== conversationLoadSeq || activeConversationId.value !== conversationId) {
        return;
      }
      if (!res.ok) {
        error.value = res.error.message;
        streamState.value = createConversationStreamState(conversationId);
        return;
      }
      streamState.value = {
        conversationId,
        localSeq: 0,
        messages: res.value.messages
          .map(sanitizePublicMessage)
          .sort((a, b) => a.messageSeq - b.messageSeq),
        activeRun: res.value.activeRun,
        rawRetentionState: res.value.rawRetentionState,
        needsResync: false,
      };
      expand.syncTicker();
      if (res.value.activeRun) {
        statusText.value = "正在回复…";
        attachStream(conversationId, null, res.value.activeRun.runId);
      }
    } catch (err) {
      if (seq === conversationLoadSeq) {
        error.value = err instanceof Error ? err.message : "读取会话消息失败";
      }
    }
  }

  function createNewConversation() {
    ++conversationLoadSeq;
    detachStream();
    isReplaySession.value = false;
    activeConversationId.value = null;
    streamState.value = createConversationStreamState();
    pendingSentMeta.value = null;
    expand.resetExpanded();
    draft.value = "";
    error.value = "";
    statusText.value = "";
    onUsageInvalidated?.();
  }

  /** 后端上下文变化时断开订阅并清空视图状态（不主动取消服务端任务）。 */
  function clear() {
    ++conversationLoadSeq;
    ++listLoadSeq;
    conversationsLoading.value = false;
    draft.value = "";
    detachStream();
    isReplaySession.value = false;
    activeConversationId.value = null;
    conversations.value = [];
    streamState.value = createConversationStreamState();
    pendingSentMeta.value = null;
    expand.resetExpanded();
    error.value = "";
    statusText.value = "";
    sending.value = false;
    stopping.value = false;
    onUsageInvalidated?.();
  }

  // ---- 开发 / 测试专用：消费统一 ConversationStreamEvent 回放剧本 ----
  function startReplay(preset: ChatReplayPreset) {
    ++conversationLoadSeq;
    detachStream();
    isReplaySession.value = true;
    expand.resetExpanded();
    error.value = "";
    statusText.value = "回放中…";
    pendingSentMeta.value = {
      modelDisplayName: preset.displayMeta.modelDisplayName,
      providerDisplayName: preset.displayMeta.providerDisplayName,
      accountDisplayName: preset.displayMeta.accountDisplayName,
      endpointLabel: preset.displayMeta.endpointLabel,
      thinkingSummary: preset.displayMeta.thinkingSummary,
    };
    streamState.value = createConversationStreamState(
      preset.steps[0]?.event.conversationId ?? "",
    );
  }

  function applyReplayStep(preset: ChatReplayPreset, index: number) {
    const step = preset.steps[index];
    if (!step) return;
    handleStreamEvent(step.event);
    if (step.statusText !== undefined) statusText.value = step.statusText;
  }

  function replayPresetInstant(preset: ChatReplayPreset) {
    startReplay(preset);
    for (let i = 0; i < preset.steps.length; i++) applyReplayStep(preset, i);
  }

  function resetReplay() {
    detachStream();
    isReplaySession.value = false;
    expand.resetExpanded();
    pendingSentMeta.value = null;
    error.value = "";
    statusText.value = "";
    if (activeConversationId.value) void selectConversation(activeConversationId.value);
    else streamState.value = createConversationStreamState();
  }

  async function submit(context: InputContext) {
    const prompt = draft.value.trim();
    if (isBlocked() || streaming.value || !prompt) return;
    if (isReplaySession.value) {
      isReplaySession.value = false;
      streamState.value = createConversationStreamState(activeConversationId.value ?? "");
      await nextTick();
      if (isBlocked() || streaming.value) return;
    } else {
      error.value = "";
    }
    context.currentText = prompt;
    await context.sendMessage();
  }

  function applySendAccepted(convId: string, accepted: SendChatMessageResult) {
    const cleanUser = sanitizePublicMessage(accepted.userMessage);
    const cleanAssistant = sanitizePublicMessage(accepted.assistantMessage);
    const existing = streamState.value.messages.filter(
      m =>
        m.messageId !== cleanUser.messageId && m.messageId !== cleanAssistant.messageId,
    );
    streamState.value = {
      ...streamState.value,
      conversationId: convId,
      localSeq: accepted.streamCursor,
      messages: [...existing, cleanUser, cleanAssistant].sort(
        (a, b) => a.messageSeq - b.messageSeq,
      ),
      activeRun: {
        runId: accepted.runId,
        messageId: cleanAssistant.messageId,
        status: cleanAssistant.status,
      },
      needsResync: false,
    };
    statusText.value = "正在等待模型回复…";
    attachStream(convId, accepted.streamCursor, accepted.runId);
    void refreshConversations();
    return cleanUser;
  }

  function recordPendingMeta(
    target: ResolvedChatTarget,
    sentThinking: ChatThinkingOverride | undefined,
  ) {
    const { account, model, endpoint } = target;
    pendingSentMeta.value = {
      modelDisplayName: model.displayName,
      providerDisplayName: account.providerDisplayName,
      accountDisplayName: account.accountDisplayName,
      endpointLabel: endpoint.label,
      thinkingSummary: describeThinking(
        endpoint,
        resolveEffectiveThinking(endpoint, sentThinking ?? null),
      ),
    };
  }

  function restoreFailedDraft(text: string, message: string) {
    error.value = message;
    statusText.value = "";
    draft.value = text;
    onStale();
  }

  const operations: MessageOperations = {
    async sendMessage(input) {
      const snap = candidates.value;
      const target = active.value;
      const text = input.content.find(s => s.type === "text")?.data.text?.trim();
      if (!snap || !target || isBlocked() || streaming.value || !text) return null;

      const seq = ++conversationLoadSeq;
      sending.value = true;
      error.value = "";
      statusText.value = "正在发送…";
      draft.value = "";
      const sentThinking = thinkingOverride.value
        ? { ...thinkingOverride.value }
        : undefined;
      recordPendingMeta(target, sentThinking);

      try {
        const convId = activeConversationId.value ?? generateClientMessageId();
        const { account, model, endpoint } = target;
        const res = await service.sendMessage({
          conversationId: convId,
          ...(!activeConversationId.value && { createIfMissing: true as const }),
          instanceId: snap.instanceId,
          contextId: snap.contextId,
          clientMessageId: generateClientMessageId(),
          parts: [{ kind: "text", text }],
          selection: {
            providerId: account.providerId,
            accountId: account.accountId,
            modelId: model.modelId,
            protocol: endpoint.protocol,
          },
          expectedSettingsRevision: snap.settingsRevision,
          expectedBindingRevision: endpoint.bindingRevision,
          ...(sentThinking ? { thinking: sentThinking } : {}),
        });
        if (seq !== conversationLoadSeq) {
          if (res.ok) void refreshConversations();
          return null;
        }
        if (!res.ok) {
          restoreFailedDraft(text, res.error.message);
          return null;
        }
        activeConversationId.value = convId;
        const cleanUser = applySendAccepted(convId, res.value);
        return {
          ...input,
          createUser: currentUser.id,
          id: cleanUser.messageId,
          role: "user",
          timestamp: Date.parse(cleanUser.createdAt) || Date.now(),
        };
      } catch (err) {
        if (seq !== conversationLoadSeq) return null;
        restoreFailedDraft(text, err instanceof Error ? err.message : "发送消息失败");
        return null;
      } finally {
        sending.value = false;
      }
    },
  };

  return {
    currentUser,
    users,
    conversations,
    activeConversationId,
    conversationsLoading,
    messages,
    lastSentMeta,
    draft,
    statusText,
    error,
    streaming,
    isReplaySession,
    activeRun,
    nowTick: expand.nowTick,
    operations,
    submit,
    stop,
    detachStream,
    clear,
    loadConversations,
    refreshConversations,
    selectConversation,
    createNewConversation,
    isActivityExpanded: expand.isActivityExpanded,
    toggleActivity: expand.toggleActivity,
    isGroupExpanded: expand.isGroupExpanded,
    toggleGroup: expand.toggleGroup,
    startReplay,
    applyReplayStep,
    replayPresetInstant,
    resetReplay,
  };
}
