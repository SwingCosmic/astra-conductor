import { computed, ref, shallowRef, type Ref } from "vue";
import type {
  ChatCandidatesSnapshot,
  ConversationStreamEvent,
  IGraphAgentService,
  NormalizedToolUsage,
  UnifiedChatMessage,
} from "@astra-conductor/contract/graph-agent";
import {
  subscribeConversationStream,
  type ConversationStreamSubscription,
} from "../../services/graph-chat.js";
import {
  applyConversationStreamEvent,
  createConversationStreamState,
  type ConversationStreamState,
} from "./chat-stream-reducer.js";

export function formatToolUsageSummary(usage: NormalizedToolUsage | undefined): string {
  if (!usage) return "";
  return [
    usage.searches ? `搜索 ${usage.searches} 次` : "",
    usage.fetches ? `网页读取 ${usage.fetches} 次` : "",
    usage.imageSearches ? `图片搜索 ${usage.imageSearches} 次` : "",
    usage.codeExecutions ? `代码执行 ${usage.codeExecutions} 次` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

function isTerminalStatus(status: UnifiedChatMessage["status"]): boolean {
  return status !== "pending" && status !== "streaming";
}

export interface ChatStreamRunnerOptions {
  service: Pick<IGraphAgentService, "openConversationStream" | "stopRun">;
  candidates: Readonly<Ref<ChatCandidatesSnapshot | null>>;
  activeConversationId: Readonly<Ref<string | null>>;
  onSyncTicker: () => void;
  onStopTicker: () => void;
  onStepFinished?: () => void;
  onRunFinalized: () => void;
}

/**
 * 管理单会话 SSE 订阅、断连重连、快跑 snapshot 收敛与显式停止。
 * 退订只会关闭客户端 SSE，绝不调用服务端 stopRun。
 */
export function useChatStreamRunner(options: ChatStreamRunnerOptions) {
  const {
    service,
    candidates,
    activeConversationId,
    onSyncTicker,
    onStopTicker,
    onStepFinished,
    onRunFinalized,
  } = options;

  const streamState = shallowRef<ConversationStreamState>(
    createConversationStreamState(),
  );
  const statusText = ref("");
  const error = ref("");
  const stopping = ref(false);
  const isReplaySession = ref(false);

  let streamSub: ConversationStreamSubscription | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let reconnectAttempt = 0;

  const activeRun = computed(() => streamState.value.activeRun);

  function clearReconnectTimer() {
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  /** 仅断开当前客户端 SSE 订阅与本地定时器，绝不调用服务端 stopRun。 */
  function detachStream() {
    clearReconnectTimer();
    onStopTicker();
    if (streamSub) {
      streamSub.close();
      streamSub = null;
    }
    reconnectAttempt = 0;
  }

  function applyFinalizedMessage(msg: UnifiedChatMessage) {
    stopping.value = false;
    if (msg.status === "cancelled") {
      statusText.value = "已停止等待回复";
    } else if (msg.status === "failed") {
      statusText.value = "";
      error.value = msg.error?.message || "模型回复失败";
    } else {
      statusText.value = formatToolUsageSummary(msg.usageSummary?.toolUsage);
      if (msg.error) error.value = msg.error.message;
    }
    if (!isReplaySession.value) {
      detachStream();
      onRunFinalized();
    }
  }

  function scheduleReconnect(conversationId: string, runId?: string) {
    if (activeConversationId.value !== conversationId || isReplaySession.value) return;
    if (!streamState.value.activeRun) return;
    clearReconnectTimer();
    const delays = [500, 1000, 2000, 5000];
    const delay = delays[Math.min(reconnectAttempt, delays.length - 1)]!;
    reconnectAttempt++;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (activeConversationId.value !== conversationId || !streamState.value.activeRun) {
        return;
      }
      attachStream(conversationId, streamState.value.localSeq, runId);
    }, delay);
  }

  function reconcileFastCompletedSnapshot(
    prevActiveMessageId: string,
    next: ConversationStreamState,
  ) {
    const settled =
      next.messages.find(m => m.messageId === prevActiveMessageId) ??
      [...next.messages].reverse().find(m => m.role === "assistant");
    if (settled && isTerminalStatus(settled.status)) {
      applyFinalizedMessage(settled);
      return;
    }
    stopping.value = false;
    statusText.value = "";
    if (!isReplaySession.value) {
      detachStream();
      onRunFinalized();
    }
  }

  function handleStreamEvent(event: ConversationStreamEvent) {
    const prevActiveRun = streamState.value.activeRun;
    const next = applyConversationStreamEvent(streamState.value, event);
    streamState.value = next;
    onSyncTicker();

    if (next.needsResync && !isReplaySession.value && activeConversationId.value) {
      const convId = activeConversationId.value;
      const runId = next.activeRun?.runId;
      detachStream();
      attachStream(convId, next.localSeq, runId);
      return;
    }

    if (event.type === "snapshot") {
      if (prevActiveRun !== null && next.activeRun === null) {
        reconcileFastCompletedSnapshot(prevActiveRun.messageId, next);
      }
      return;
    }

    if (event.type === "segment-delta") {
      if (event.kind === "tool") statusText.value = "正在使用工具…";
      else if (event.kind === "reasoning") statusText.value = "正在思考…";
      else statusText.value = "正在回复…";
    } else if (
      event.type === "segment-committed" &&
      event.segment.kind === "step-boundary" &&
      event.segment.phase === "finish"
    ) {
      onStepFinished?.();
    } else if (event.type === "message-finalized") {
      applyFinalizedMessage(event.message);
    }
  }

  function attachStream(conversationId: string, afterSeq: number | null, runId?: string) {
    detachStream();
    if (isReplaySession.value) return;
    const sub = subscribeConversationStream(
      service,
      {
        conversationId,
        ...(afterSeq !== null ? { afterSeq } : {}),
        ...(runId ? { runId } : {}),
      },
      {
        onEvent(event) {
          if (streamSub !== sub || activeConversationId.value !== conversationId) return;
          reconnectAttempt = 0;
          handleStreamEvent(event);
        },
        onError() {
          if (streamSub !== sub) return;
          streamSub = null;
          scheduleReconnect(conversationId, runId);
        },
        onClose() {
          if (streamSub !== sub) return;
          streamSub = null;
          if (streamState.value.activeRun) {
            scheduleReconnect(conversationId, runId);
          }
        },
      },
    );
    streamSub = sub;
  }

  /** 显式点击“停止”按钮：向服务端发送 stopRun 中止当前运行。 */
  async function stop() {
    const convId = activeConversationId.value;
    const run = streamState.value.activeRun;
    const snap = candidates.value;
    if (isReplaySession.value) {
      statusText.value = "已停止回放";
      return;
    }
    if (!convId || !run || !snap || stopping.value) return;
    stopping.value = true;
    statusText.value = "正在停止回复…";
    try {
      const res = await service.stopRun({
        conversationId: convId,
        runId: run.runId,
        instanceId: snap.instanceId,
        contextId: snap.contextId,
      });
      if (!res.ok) {
        error.value = res.error.message;
        stopping.value = false;
      }
    } catch (err) {
      error.value = err instanceof Error ? err.message : "停止回复失败";
      stopping.value = false;
    }
  }

  return {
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
  };
}
