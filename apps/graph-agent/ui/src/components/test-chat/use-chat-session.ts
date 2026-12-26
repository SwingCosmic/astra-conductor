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
import { buildNativeChatBody } from "../../services/native-chat-body";
import { readNativeReply } from "../../services/native-chat-reply";
import { appendDelta, finishContent, type ActivityState } from "./chat-content";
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

/** 单轮会话的收发状态：消息列表、草稿、进行中的请求以及思考过程的展开状态。 */
export function useChatSession(options: ChatSessionOptions) {
  const { service, candidates, active, thinkingOverride, isBlocked, onStale } = options;
  const messages = shallowRef<ChatMessage[]>([]);
  const lastSentMeta = shallowRef<SentMetadata | null>(null);
  const draft = ref("");
  const statusText = ref("");
  const error = ref("");
  const controller = shallowRef<AbortController | null>(null);
  const expanded = ref<Record<string, boolean>>({});
  let generation = 0;

  function finish(state: ActivityState) {
    messages.value = messages.value.map(m =>
      m.role === "assistant" ? { ...m, content: finishContent(m.content, state) } : m,
    );
  }

  function cancel() {
    controller.value?.abort();
    controller.value = null;
  }

  function stop() {
    cancel();
    finish("cancelled");
    statusText.value = "已停止等待回复";
  }

  /** “新对话”：丢弃当前消息并复位状态。 */
  function resetConversation() {
    if (controller.value) stop();
    messages.value = [];
    lastSentMeta.value = null;
    expanded.value = {};
    error.value = "";
    statusText.value = "";
  }

  /** 后端上下文变化时清空整轮会话。 */
  function clear() {
    cancel();
    messages.value = [];
    lastSentMeta.value = null;
    error.value = "";
    statusText.value = "";
  }

  function isActivityExpanded(id: string | undefined) {
    return Boolean(id && expanded.value[id]);
  }

  function toggleActivity(id: string | undefined) {
    if (!id) return;
    expanded.value = { ...expanded.value, [id]: !expanded.value[id] };
  }

  async function submit(context: InputContext) {
    const prompt = draft.value.trim();
    if (isBlocked() || controller.value || !prompt) return;
    expanded.value = {};
    messages.value = [];
    error.value = "";
    await nextTick();
    if (isBlocked() || controller.value) return;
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
      const user: ChatMessage = {
        ...input,
        createUser: currentUser.id,
        id: "user-" + run,
        role: "user",
        timestamp: Date.now(),
      };
      const request = new AbortController();
      controller.value = request;
      statusText.value = "正在准备请求…";
      draft.value = "";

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

          statusText.value = "正在等待模型回复…";
          const response = await service.nativeChat(
            {
              prepareId: prepared.value.prepareId,
              protocol,
              body: buildNativeChatBody(protocol, prepared.value.body, promptText),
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
          let content: MessageSegment[] = [];
          const reply: ChatMessage = {
            id: "assistant-" + run,
            createUser: "assistant",
            role: "assistant",
            timestamp: Date.now(),
            content,
          };

          const result = await readNativeReply(
            protocol,
            response,
            display,
            change => {
              if (request.signal.aborted || generation !== run) return;
              content = appendDelta(content, change);
              messages.value = [user, { ...reply, content }];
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
    operations,
    submit,
    stop,
    cancel,
    resetConversation,
    clear,
    isActivityExpanded,
    toggleActivity,
  };
}
