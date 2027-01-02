import type {
  ConversationStreamEvent,
  MessageDisplayMeta,
  MessageSegment,
  NativeChatProtocol,
  UnifiedChatMessage,
} from "@astra-conductor/contract/graph-agent";

export interface ChatReplayStep {
  /** 流式回放时相对上一事件的播放间隔（毫秒）。 */
  delayMs: number;
  /** 统一会话事件流帧（直接驱动 applyConversationStreamEvent -> projectToOmniChatMessages）。 */
  event: ConversationStreamEvent;
  /** 可选状态栏文案提示。 */
  statusText?: string;
}

export interface ChatReplayPreset {
  id: string;
  label: string;
  prompt: string;
  displayMeta: MessageDisplayMeta;
  steps: readonly ChatReplayStep[];
}

export const REPLAY_WORKSPACE = "chat-default";
export const REPLAY_BASE_TS = Date.UTC(2026, 11, 30, 8, 0, 0);

export function replayIso(ts: number): string {
  return new Date(ts).toISOString();
}

export function makeReplayMeta(
  protocol: NativeChatProtocol,
  meta: {
    modelDisplayName: string;
    providerDisplayName: string;
    accountDisplayName: string;
    endpointLabel: string;
    thinkingSummary: string | null;
    responseDurationMs?: number;
    workSpanDurationsMs?: Record<string, number>;
  },
): MessageDisplayMeta {
  return {
    providerId: meta.providerDisplayName.toLowerCase(),
    providerDisplayName: meta.providerDisplayName,
    offeringId: "replay-offering",
    accountId: "replay-account",
    accountDisplayName: meta.accountDisplayName,
    modelId: meta.modelDisplayName,
    modelDisplayName: meta.modelDisplayName,
    protocol,
    endpointLabel: meta.endpointLabel,
    thinkingSummary: meta.thinkingSummary,
    responseStartedAt: REPLAY_BASE_TS,
    ...(meta.responseDurationMs !== undefined
      ? { responseDurationMs: meta.responseDurationMs }
      : {}),
    ...(meta.workSpanDurationsMs !== undefined
      ? { workSpanDurationsMs: meta.workSpanDurationsMs }
      : {}),
  };
}

export function makeReplayUserMessage(
  conversationId: string,
  turnId: string,
  text: string,
): UnifiedChatMessage {
  return {
    messageId: `${conversationId}-user-1`,
    conversationId,
    workspaceId: REPLAY_WORKSPACE,
    messageSeq: 1,
    turnId,
    role: "user",
    sender: { kind: "user", userId: "local-user" },
    mentions: { mentionInstanceIds: [], mentionAll: false },
    status: "completed",
    parts: [
      {
        id: `${conversationId}-prompt`,
        seq: 1,
        kind: "text",
        text,
        state: "completed",
        startedAt: REPLAY_BASE_TS,
        endedAt: REPLAY_BASE_TS,
      },
    ],
    revision: 1,
    createdAt: replayIso(REPLAY_BASE_TS),
    updatedAt: replayIso(REPLAY_BASE_TS),
    completedAt: replayIso(REPLAY_BASE_TS),
  };
}

export function makeReplayAssistantMessage(
  conversationId: string,
  turnId: string,
  status: UnifiedChatMessage["status"],
  parts: MessageSegment[],
  displayMeta: MessageDisplayMeta,
  revision: number,
  completedAt?: string,
): UnifiedChatMessage {
  return {
    messageId: `${conversationId}-assistant-1`,
    conversationId,
    workspaceId: REPLAY_WORKSPACE,
    messageSeq: 2,
    turnId,
    role: "assistant",
    sender: { kind: "agent", instanceId: "replay" },
    mentions: { mentionInstanceIds: [], mentionAll: false },
    status,
    parts,
    displayMeta,
    revision,
    createdAt: replayIso(REPLAY_BASE_TS),
    updatedAt: completedAt ?? replayIso(REPLAY_BASE_TS),
    ...(completedAt ? { completedAt } : {}),
  };
}
