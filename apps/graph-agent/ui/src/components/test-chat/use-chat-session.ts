import { nextTick, ref, shallowRef, type ComputedRef, type Ref } from "vue";
import type {
  ChatCandidatesSnapshot,
  ChatThinkingOverride,
  IGraphAgentService,
} from "@astra-conductor/contract/graph-agent";
import type {
  ChatMessage,
  InputContext,
  MessageOperations,
  MessageSegment,
} from "@lovekicher/omnichat";
import {
  buildNativeChatBody,
  type ChatHistoryTurn,
} from "../../services/native-chat-body";
import { readNativeReply, type ReplyDelta } from "../../services/native-chat-reply";
import {
  advanceActivityTimeline,
  appendDelta,
  createActivityTimelineState,
  finishActivityTimeline,
  finishContent,
  toAssistantMessages,
  type ActivityState,
  type ActivityTimelineState,
} from "./chat-content";
import type { ChatReplayPreset } from "./chat-replay";
import { describeThinking, resolveEffectiveThinking } from "./chat-thinking";
import type { ResolvedChatTarget } from "./use-chat-selection";

/** 最近一轮已发送消息的模型信息；切换模型后保持不变，直到下一轮发送。 */
interface SentMetadata {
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
}

/** Chat 会话收发状态：多轮消息列表、历史上下文、草稿、进行中的请求、步骤分组与计时展开状态。 */
export function useChatSession(options: ChatSessionOptions) {
  const { service, candidates, active, thinkingOverride, isBlocked, onStale } = options;
  const messages = shallowRef<ChatMessage[]>([]);
  const lastSentMeta = shallowRef<SentMetadata | null>(null);
  const draft = ref("");
  const statusText = ref("");
  const error = ref("");
  const controller = shallowRef<AbortController | null>(null);
  const userExpanded = ref<Record<string, boolean>>({});
  const groupExpanded = ref<Record<string, boolean>>({});
  const timeline = shallowRef<ActivityTimelineState>(createActivityTimelineState());
  const lastResponseDurationMs = ref<number | null>(null);
  const nowTick = ref(Date.now());
  let generation = 0;
  let tickTimer: ReturnType<typeof setInterval> | null = null;

  // 已完成历史轮次的展示消息与可迁移文本历史；仅在点击「新对话」或切换后端上下文时清空。
  let completedMessages: ChatMessage[] = [];
  let conversationTurns: ChatHistoryTurn[] = [];
  let isReplaySession = false;

  // 当前活跃轮次（真实流式或开发/测试回放）的内部累积状态。
  let activeRunId = 0;
  let activeUserMessage: ChatMessage | null = null;
  let activeUserPromptText = "";
  let activeReplyTimestamp = 0;
  let activeSegments: MessageSegment[] = [];

  function stopTicker() {
    if (tickTimer !== null) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
  }

  function syncTicker(nowMs = Date.now()) {
    const hasRunningReasoning = activeSegments.some(
      segment =>
        segment.type === "ai-activity" &&
        segment.data.kind === "reasoning" &&
        segment.data.state === "running",
    );
    if (hasRunningReasoning) {
      if (tickTimer === null) {
        nowTick.value = nowMs;
        tickTimer = setInterval(() => {
          nowTick.value = Date.now();
        }, 1000);
      }
    } else {
      stopTicker();
    }
  }

  function buildActiveTurnMessages(): ChatMessage[] {
    if (!activeUserMessage) return [];
    return [
      activeUserMessage,
      ...toAssistantMessages(
        activeRunId,
        activeSegments,
        activeReplyTimestamp,
        timeline.value.groupDurationsMs,
      ),
    ];
  }

  function projectMessages() {
    messages.value = [...completedMessages, ...buildActiveTurnMessages()];
  }

  function applyDeltaToActiveRun(change: ReplyDelta, nowMs = Date.now()) {
    const scopedChange: ReplyDelta = {
      ...change,
      key: `r${activeRunId}-${change.key}`,
    };
    const previous = activeSegments;
    activeSegments = appendDelta(previous, scopedChange, nowMs);
    timeline.value = advanceActivityTimeline(
      timeline.value,
      previous,
      scopedChange,
      nowMs,
    );
    nowTick.value = nowMs;
    projectMessages();
    syncTicker(nowMs);
  }

  function finish(state: ActivityState, nowMs = Date.now()) {
    stopTicker();
    activeSegments = finishContent(activeSegments, state, nowMs);
    timeline.value = finishActivityTimeline(timeline.value, nowMs);
    lastResponseDurationMs.value = timeline.value.responseDurationMs;
    nowTick.value = nowMs;
    if (activeUserMessage) {
      const finalizedTurnMessages = buildActiveTurnMessages();
      completedMessages = [...completedMessages, ...finalizedTurnMessages];
      if (!isReplaySession && activeUserPromptText) {
        const assistantText = activeSegments
          .filter(
            (segment): segment is Extract<MessageSegment, { type: "stream" }> =>
              segment.type === "stream",
          )
          .map(segment => segment.data.markdown)
          .join("\n\n")
          .trim();
        if (assistantText) {
          conversationTurns = [
            ...conversationTurns,
            { role: "user", text: activeUserPromptText },
            { role: "assistant", text: assistantText },
          ];
        }
      }
      activeUserMessage = null;
      activeUserPromptText = "";
      activeSegments = [];
      timeline.value = createActivityTimelineState();
      projectMessages();
    } else {
      messages.value = messages.value.map(m =>
        m.role === "assistant"
          ? { ...m, content: finishContent(m.content, state, nowMs) }
          : m,
      );
    }
  }

  function cancel() {
    stopTicker();
    controller.value?.abort();
    controller.value = null;
  }

  function stop() {
    cancel();
    finish("cancelled");
    statusText.value = "已停止等待回复";
  }

  function resetState() {
    stopTicker();
    completedMessages = [];
    conversationTurns = [];
    isReplaySession = false;
    messages.value = [];
    lastSentMeta.value = null;
    userExpanded.value = {};
    groupExpanded.value = {};
    timeline.value = createActivityTimelineState();
    lastResponseDurationMs.value = null;
    activeUserMessage = null;
    activeUserPromptText = "";
    activeSegments = [];
    error.value = "";
    statusText.value = "";
  }

  /** “新对话”：丢弃当前消息并复位状态。 */
  function resetConversation() {
    if (controller.value) stop();
    resetState();
  }

  /** 后端上下文变化时清空整轮会话。 */
  function clear() {
    cancel();
    resetState();
  }

  /**
   * 规则 2：
   * - 用户手动点击过的步骤，始终尊重用户选择；
   * - 在未折叠活跃区中默认仅展开最新一个步骤；
   * - 在已折叠分组内部默认收起，等待用户展开查阅。
   */
  function isActivityExpanded(id: string | undefined, inGroup = false) {
    if (!id) return false;
    if (Object.hasOwn(userExpanded.value, id)) {
      return Boolean(userExpanded.value[id]);
    }
    if (inGroup) return false;
    return timeline.value.activeStepKey === id;
  }

  function toggleActivity(id: string | undefined, inGroup = false) {
    if (!id) return;
    const currentlyOpen = isActivityExpanded(id, inGroup);
    userExpanded.value = { ...userExpanded.value, [id]: !currentlyOpen };
  }

  function isGroupExpanded(groupId: string | undefined) {
    return Boolean(groupId && groupExpanded.value[groupId]);
  }

  function toggleGroup(groupId: string | undefined) {
    if (!groupId) return;
    groupExpanded.value = {
      ...groupExpanded.value,
      [groupId]: !groupExpanded.value[groupId],
    };
  }

  // ---- 开发 / 测试专用：预置历史消息数据回放（复用同一渲染状态机） ----
  function startReplay(preset: ChatReplayPreset, startedAt = Date.now()) {
    cancel();
    completedMessages = [];
    conversationTurns = [];
    isReplaySession = true;
    const run = ++generation;
    activeRunId = run;
    activeReplyTimestamp = startedAt;
    activeSegments = [];
    activeUserPromptText = preset.prompt;
    userExpanded.value = {};
    groupExpanded.value = {};
    timeline.value = createActivityTimelineState(startedAt);
    error.value = "";
    statusText.value = "回放中…";
    lastSentMeta.value = { ...preset.meta };
    activeUserMessage = {
      id: `user-replay-${run}`,
      createUser: currentUser.id,
      role: "user",
      timestamp: startedAt,
      content: [{ id: `prompt-${run}`, type: "text", data: { text: preset.prompt } }],
    };
    projectMessages();
  }

  function applyReplayEvent(preset: ChatReplayPreset, index: number, nowMs = Date.now()) {
    const item = preset.events[index];
    if (!item) return;
    if (item.delta) {
      applyDeltaToActiveRun(item.delta, nowMs);
      statusText.value =
        item.delta.kind === "server-tool" && item.delta.activity.state === "running"
          ? "正在使用服务端工具…"
          : "回放中…";
    }
    if (item.done) {
      finish("completed", nowMs);
      statusText.value = item.notice ?? "回放完成";
    }
  }

  function replayPresetInstant(preset: ChatReplayPreset, endMs = Date.now()) {
    const totalSimMs = preset.events.reduce(
      (sum, ev) => sum + (ev.simStepMs ?? Math.max(1000, ev.delayMs)),
      0,
    );
    let simTime = endMs - Math.max(1000, totalSimMs);
    startReplay(preset, simTime);
    for (let i = 0; i < preset.events.length; i++) {
      const ev = preset.events[i]!;
      simTime += ev.simStepMs ?? Math.max(1000, ev.delayMs);
      applyReplayEvent(preset, i, simTime);
    }
  }

  async function submit(context: InputContext) {
    const prompt = draft.value.trim();
    if (isBlocked() || controller.value || !prompt) return;
    if (isReplaySession) {
      resetState();
      await nextTick();
      if (isBlocked() || controller.value) return;
    } else {
      error.value = "";
    }
    context.currentText = prompt;
    await context.sendMessage();
  }

  const operations: MessageOperations = {
    async sendMessage(input) {
      const snap = candidates.value;
      const target = active.value;
      const text = input.content.find(s => s.type === "text")?.data.text;
      if (!snap || !target || isBlocked() || controller.value || !text) return null;

      const run = ++generation;
      const sentAt = Date.now();
      const user: ChatMessage = {
        ...input,
        createUser: currentUser.id,
        id: "user-" + run,
        role: "user",
        timestamp: sentAt,
      };
      const request = new AbortController();
      controller.value = request;
      statusText.value = "正在准备请求…";
      draft.value = "";

      const historySnapshot = [...conversationTurns];
      isReplaySession = false;
      activeRunId = run;
      activeUserMessage = user;
      activeUserPromptText = text;
      activeReplyTimestamp = sentAt;
      activeSegments = [];
      timeline.value = createActivityTimelineState();
      projectMessages();

      const { account, model, endpoint } = target;
      const { instanceId, contextId, settingsRevision } = snap;
      const promptText = text;
      const protocol = endpoint.protocol;
      const sentThinking = thinkingOverride.value
        ? { ...thinkingOverride.value }
        : undefined;
      lastSentMeta.value = {
        modelDisplayName: model.displayName,
        providerDisplayName: account.providerDisplayName,
        accountDisplayName: account.accountDisplayName,
        endpointLabel: endpoint.label,
        thinkingSummary: describeThinking(
          endpoint,
          resolveEffectiveThinking(endpoint, sentThinking ?? null),
        ),
      };

      async function receive() {
        try {
          const prepared = await service.prepareChat({
            instanceId,
            contextId,
            expectedSettingsRevision: settingsRevision,
            expectedBindingRevision: endpoint.bindingRevision,
            selection: {
              providerId: account.providerId,
              accountId: account.accountId,
              modelId: model.modelId,
              protocol,
            },
            ...(sentThinking ? { thinking: sentThinking } : {}),
          });
          if (request.signal.aborted || generation !== run) return;
          if (!prepared.ok) throw new Error(prepared.error.message);
          if (!prepared.value.prepareId) throw new Error("服务端未返回对话准备上下文");

          // 请求准备完成后发出上游调用：从此刻起计入服务端等待时间与整轮响应总时长，
          // 不包含此前本地准备阶段的客户端空档。
          timeline.value = createActivityTimelineState(Date.now());
          statusText.value = "正在等待模型回复…";
          const response = await service.nativeChat(
            {
              prepareId: prepared.value.prepareId,
              protocol,
              body: buildNativeChatBody(
                protocol,
                prepared.value.body,
                promptText,
                historySnapshot,
              ),
              // Gemini 在 URL 路径里携带模型与流式动作。
              ...(protocol === "gemini-generate-content" && {
                model: prepared.value.upstreamModelId,
                stream: true,
              }),
            },
            request.signal,
          );
          if (request.signal.aborted || generation !== run) {
            await response.body?.cancel();
            return;
          }

          const display = {
            thinkingEnabled: prepared.value.effectiveThinking.thinkingEnabled,
            mode: endpoint.reasoningOutputMode,
          };

          const result = await readNativeReply(
            protocol,
            response,
            display,
            change => {
              if (request.signal.aborted || generation !== run) return;
              applyDeltaToActiveRun(change, Date.now());
              statusText.value =
                change.kind === "server-tool" && change.activity.state === "running"
                  ? "正在使用服务端工具…"
                  : "正在回复…";
            },
            request.signal,
          );
          if (request.signal.aborted || generation !== run) return;
          finish("completed");
          const usage = result.toolUsage;
          statusText.value = [
            result.notice,
            usage?.searches ? `搜索 ${usage.searches} 次` : "",
            usage?.fetches ? `网页读取 ${usage.fetches} 次` : "",
            usage?.imageSearches ? `图片搜索 ${usage.imageSearches} 次` : "",
            usage?.codeExecutions ? `代码执行 ${usage.codeExecutions} 次` : "",
          ]
            .filter(Boolean)
            .join(" · ");
        } catch (reason) {
          if (!request.signal.aborted && generation === run) {
            finish("failed");
            statusText.value = "";
            error.value = reason instanceof Error ? reason.message : "无法读取模型回复";
            onStale();
          }
        } finally {
          if (controller.value === request) {
            controller.value = null;
          }
        }
      }

      void receive();
      return user;
    },
  };

  return {
    currentUser,
    users,
    messages,
    lastSentMeta,
    draft,
    statusText,
    error,
    controller,
    lastResponseDurationMs,
    nowTick,
    operations,
    submit,
    stop,
    cancel,
    resetConversation,
    clear,
    isActivityExpanded,
    toggleActivity,
    isGroupExpanded,
    toggleGroup,
    startReplay,
    applyReplayEvent,
    replayPresetInstant,
  };
}
