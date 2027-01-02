import {
  graphChatEventChannel,
  graphChatOperations,
  prepareChatOperation,
  type ConversationStreamEvent,
  type ConversationStreamRequest,
  type IGraphAgentConversationService,
  type IGraphAgentService,
} from "@astra-conductor/contract/graph-agent";
import {
  defineServiceSlice,
  readEventStream,
  type ServiceClientBase,
} from "@astra-conductor/shared-ui/services";

export const withGraphChat = defineServiceSlice(
  [
    "prepareChat",
    "changeConversation",
    "createConversation",
    "listConversations",
    "listMessages",
    "getConversationUsage",
    "sendMessage",
    "openConversationStream",
    "stopRun",
    "subscribeChat",
  ],
  (Base: typeof ServiceClientBase) =>
    class GraphChatSlice extends Base {
      prepareChat: IGraphAgentService["prepareChat"] = input =>
        this.transport.request(prepareChatOperation, input);
      changeConversation: IGraphAgentService["changeConversation"] = input =>
        this.transport.request(graphChatOperations.changeConversation, input);
      createConversation: IGraphAgentService["createConversation"] = (input = {}) =>
        this.transport.request(graphChatOperations.createConversation, input);
      listConversations: IGraphAgentService["listConversations"] = (input = {}) =>
        this.transport.request(graphChatOperations.listConversations, input);
      listMessages: IGraphAgentService["listMessages"] = input =>
        this.transport.request(graphChatOperations.listMessages, input);
      getConversationUsage: IGraphAgentService["getConversationUsage"] = input =>
        this.transport.request(graphChatOperations.getConversationUsage, input);
      sendMessage: IGraphAgentService["sendMessage"] = input =>
        this.transport.request(graphChatOperations.sendMessage, input);
      openConversationStream: IGraphAgentService["openConversationStream"] = (
        input,
        signal,
      ) => this.transport.requestRaw(graphChatOperations.stream, input, signal);
      stopRun: IGraphAgentService["stopRun"] = input =>
        this.transport.request(graphChatOperations.stopRun, input);
      subscribeChat: IGraphAgentService["subscribeChat"] = listener =>
        this.transport.subscribe(graphChatEventChannel, listener);
    },
);

const VALID_STREAM_EVENT_TYPES = new Set<ConversationStreamEvent["type"]>([
  "snapshot",
  "message-created",
  "segment-delta",
  "segment-committed",
  "message-finalized",
  "heartbeat",
]);

function parseConversationStreamEvent(rawData: string): ConversationStreamEvent | null {
  try {
    const parsed = JSON.parse(rawData) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const type = (parsed as { type?: unknown }).type;
    if (
      typeof type !== "string" ||
      !VALID_STREAM_EVENT_TYPES.has(type as ConversationStreamEvent["type"])
    ) {
      return null;
    }
    return parsed as ConversationStreamEvent;
  } catch {
    return null;
  }
}

export interface ConversationStreamSubscription {
  /** 仅分离客户端 SSE 订阅连接，绝不触发服务端 stopRun。 */
  close(): void;
  readonly done: Promise<void>;
}

export interface SubscribeConversationStreamHandlers {
  onEvent: (event: ConversationStreamEvent) => void;
  onError?: (error: unknown) => void;
  onClose?: () => void;
}

/**
 * 订阅单会话统一消息流（SSE），通过共享 IServiceTransport 发起连接并解析 ConversationStreamEvent。
 * 退订只会中止客户端连接，不会停止服务端正在运行的任务。
 */
export function subscribeConversationStream(
  service: Pick<IGraphAgentConversationService, "openConversationStream">,
  input: ConversationStreamRequest,
  handlers: SubscribeConversationStreamHandlers,
): ConversationStreamSubscription {
  const controller = new AbortController();
  const done = (async () => {
    try {
      const response = await service.openConversationStream(input, controller.signal);
      if (controller.signal.aborted) {
        await response.body?.cancel().catch(() => undefined);
        return;
      }
      await readEventStream(
        response,
        frame => {
          if (controller.signal.aborted) return;
          const event = parseConversationStreamEvent(frame.data);
          if (event) handlers.onEvent(event);
        },
        controller.signal,
      );
      if (!controller.signal.aborted) handlers.onClose?.();
    } catch (error) {
      if (!controller.signal.aborted) handlers.onError?.(error);
    }
  })();

  return {
    close() {
      controller.abort();
    },
    done,
  };
}
