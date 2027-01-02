import type {
  FileMessageSegment,
  MessageSegment,
  RawRetentionState,
  ReasoningMessageSegment,
  ToolMessageSegment,
  UnifiedChatMessage,
} from "@astra-conductor/contract/graph-agent";
import type {
  ChatMessage,
  MessageSegment as OmniMessageSegment,
} from "@lovekicher/omnichat";
import { optionalField, sanitizeSources } from "./chat-sanitize.js";

export { sanitizePublicMessage, sanitizePublicSegment } from "./chat-sanitize.js";
export {
  applyConversationStreamEvent,
  createConversationStreamState,
  type ConversationStreamState,
} from "./chat-stream-reducer.js";

export type ReasoningActivityState = ReasoningMessageSegment["state"];
export type ToolActivityState = ToolMessageSegment["state"];

export interface ReasoningActivity {
  kind: "reasoning";
  mode: ReasoningMessageSegment["mode"];
  state: ReasoningActivityState;
  text: string;
  startedAt: number;
  endedAt?: number;
  durationMs?: number;
}

export interface ToolActivity {
  kind: "tool";
  origin: ToolMessageSegment["origin"];
  callId: string;
  name: string;
  state: ToolActivityState;
  text: string;
  sources: Array<{ url: string; title: string }>;
  inputPreview?: string;
  outputPreview?: string;
  startedAt: number;
  endedAt?: number;
  durationMs?: number;
  purged?: boolean;
}

export type Activity = ReasoningActivity | ToolActivity;

export interface ActivityGroupItem {
  id: string;
  activity: Activity;
}

export interface ActivityGroupData {
  groupId: string;
  durationMs: number;
  items: ActivityGroupItem[];
}

export interface ChatNoticeData {
  level: "info" | "warning" | "error";
  code: string;
  text: string;
}

export interface ChatFileData {
  name: string;
  mediaType: string;
  sizeBytes: number;
  objectId: string;
  previewUrl?: string;
  purged: boolean;
}

declare module "@lovekicher/omnichat" {
  interface MessageDataTypeMap {
    "ai-activity": Activity;
    "ai-activity-group": ActivityGroupData;
    "chat-notice": ChatNoticeData;
    "chat-file": ChatFileData;
  }
}

export interface ProjectionOptions {
  rawRetentionState?: RawRetentionState;
}

function toActivity(
  segment: ReasoningMessageSegment | ToolMessageSegment,
  purged: boolean,
): Activity {
  if (segment.kind === "reasoning") {
    return {
      kind: "reasoning",
      mode: segment.mode,
      state: segment.state,
      text: segment.text,
      startedAt: segment.startedAt,
      ...optionalField("endedAt", segment.endedAt),
      ...optionalField("durationMs", segment.durationMs),
    };
  }
  const detailText =
    segment.summaryText || segment.outputPreview || segment.inputPreview || "";
  return {
    kind: "tool",
    origin: segment.origin,
    callId: segment.callId,
    name: segment.name,
    state: segment.state,
    text: detailText,
    sources: sanitizeSources(segment.sources),
    ...optionalField("inputPreview", segment.inputPreview),
    ...optionalField("outputPreview", segment.outputPreview),
    startedAt: segment.startedAt,
    ...optionalField("endedAt", segment.endedAt),
    ...optionalField("durationMs", segment.durationMs),
    ...(purged ? { purged: true } : {}),
  };
}

function resolveGroupDurationMs(
  items: readonly ActivityGroupItem[],
  serverDurationMs: number | undefined,
): number {
  let maxStepDurationMs = 0;
  for (const item of items) {
    if (
      item.activity.kind === "reasoning" &&
      typeof item.activity.durationMs === "number"
    ) {
      maxStepDurationMs = Math.max(maxStepDurationMs, item.activity.durationMs);
    }
  }
  const baseDuration =
    typeof serverDurationMs === "number" && Number.isFinite(serverDurationMs)
      ? serverDurationMs
      : maxStepDurationMs;
  return Math.max(1000, baseDuration, maxStepDurationMs);
}

function sortedParts(parts: readonly MessageSegment[]): MessageSegment[] {
  return parts
    .map((part, idx) => ({ part, idx }))
    .sort((a, b) => a.part.seq - b.part.seq || a.idx - b.idx)
    .map(item => item.part);
}

function messageTimestamp(message: UnifiedChatMessage): number {
  const parsed = Date.parse(message.createdAt);
  return Number.isFinite(parsed) ? parsed : 0;
}

function toFileSegmentData(segment: FileMessageSegment, purged: boolean): ChatFileData {
  return {
    name: segment.name,
    mediaType: segment.mediaType,
    sizeBytes: segment.sizeBytes,
    objectId: segment.objectId,
    ...(!purged && segment.previewUrl ? { previewUrl: segment.previewUrl } : {}),
    purged,
  };
}

function projectUserMessage(
  message: UnifiedChatMessage,
  purged: boolean,
): ChatMessage | null {
  const content: OmniMessageSegment[] = [];
  for (const segment of sortedParts(message.parts)) {
    if (segment.kind === "text") {
      content.push({ id: segment.id, type: "text", data: { text: segment.text } });
    } else if (segment.kind === "file") {
      content.push({
        id: segment.id,
        type: "chat-file",
        data: toFileSegmentData(segment, purged),
      });
    }
  }
  if (!content.length) return null;
  return {
    id: message.messageId,
    createUser: "user",
    role: "user",
    timestamp: messageTimestamp(message),
    content,
  };
}

function buildGroupBubble(
  messageId: string,
  textSegmentId: string,
  timestamp: number,
  items: ActivityGroupItem[],
  serverDurationMs: number | undefined,
): ChatMessage {
  const groupId = `${messageId}:group-before-${textSegmentId}`;
  return {
    id: groupId,
    createUser: "assistant",
    role: "assistant",
    timestamp,
    presentation: { chrome: "plain", density: "compact" },
    content: [
      {
        id: groupId,
        type: "ai-activity-group",
        data: {
          groupId,
          durationMs: resolveGroupDurationMs(items, serverDurationMs),
          items,
        },
      },
    ],
  };
}

function projectAssistantMessage(
  message: UnifiedChatMessage,
  purged: boolean,
): ChatMessage[] {
  const result: ChatMessage[] = [];
  const baseTs = messageTimestamp(message);
  const workSpanMap = message.displayMeta?.workSpanDurationsMs;
  let pending: ActivityGroupItem[] = [];
  let order = 0;

  for (const segment of sortedParts(message.parts)) {
    if (segment.kind === "step-boundary") continue;
    if (segment.kind === "reasoning" || segment.kind === "tool") {
      pending.push({ id: segment.id, activity: toActivity(segment, purged) });
      continue;
    }
    if (segment.kind === "text") {
      if (pending.length > 0) {
        result.push(
          buildGroupBubble(
            message.messageId,
            segment.id,
            baseTs + order++,
            pending,
            segment.workSpanDurationMs ?? workSpanMap?.[segment.id],
          ),
        );
        pending = [];
      }
      result.push({
        id: `${message.messageId}:text:${segment.id}`,
        createUser: "assistant",
        role: "assistant",
        timestamp: baseTs + order++,
        content: [
          {
            id: segment.id,
            type: "stream",
            data: { markdown: segment.text, isFinished: segment.state !== "streaming" },
          },
        ],
      });
      continue;
    }
    if (segment.kind === "notice") {
      result.push({
        id: `${message.messageId}:notice:${segment.id}`,
        createUser: "assistant",
        role: "assistant",
        timestamp: baseTs + order++,
        presentation: { chrome: "plain", density: "compact" },
        content: [
          {
            id: segment.id,
            type: "chat-notice",
            data: { level: segment.level, code: segment.code, text: segment.text },
          },
        ],
      });
      continue;
    }
    result.push({
      id: `${message.messageId}:file:${segment.id}`,
      createUser: "assistant",
      role: "assistant",
      timestamp: baseTs + order++,
      content: [
        {
          id: segment.id,
          type: "chat-file",
          data: toFileSegmentData(segment, purged),
        },
      ],
    });
  }

  for (const item of pending) {
    result.push({
      id: `${message.messageId}:activity:${item.id}`,
      createUser: "assistant",
      role: "assistant",
      timestamp: baseTs + order++,
      presentation: { chrome: "plain", density: "compact" },
      content: [{ id: item.id, type: "ai-activity", data: item.activity }],
    });
  }

  return result;
}

/**
 * 纯投影函数（§3.2）：将服务端权威 UnifiedChatMessage[] 投影为 OmniChat 0.5.1 ChatMessage[]。
 */
export function projectToOmniChatMessages(
  messages: readonly UnifiedChatMessage[],
  options: ProjectionOptions = {},
): ChatMessage[] {
  const purged = options.rawRetentionState === "purged";
  const ordered = [...messages].sort((a, b) => a.messageSeq - b.messageSeq);
  const projected: ChatMessage[] = [];

  for (const message of ordered) {
    if (message.role === "user") {
      const bubble = projectUserMessage(message, purged);
      if (bubble) projected.push(bubble);
    } else if (message.role === "assistant") {
      projected.push(...projectAssistantMessage(message, purged));
    }
  }

  return projected;
}

/** 找到当前尚未折叠的尾部活跃步骤 ID（仅在消息仍在进行时默认展开最新一步）。 */
export function findLatestActiveStepId(
  messages: readonly UnifiedChatMessage[],
): string | null {
  const ordered = [...messages].sort((a, b) => a.messageSeq - b.messageSeq);
  for (let i = ordered.length - 1; i >= 0; i--) {
    const msg = ordered[i]!;
    if (msg.role !== "assistant") continue;
    if (msg.status !== "pending" && msg.status !== "streaming") return null;
    let lastTrailing: string | null = null;
    for (const part of sortedParts(msg.parts)) {
      if (part.kind === "reasoning" || part.kind === "tool") {
        lastTrailing = part.id;
      } else if (part.kind === "text") {
        lastTrailing = null;
      }
    }
    return lastTrailing;
  }
  return null;
}

/** 仅当存在 state === "running" 的活跃思考段时才启动本地 1 秒视觉节拍器。 */
export function hasRunningReasoningSegment(
  messages: readonly UnifiedChatMessage[],
): boolean {
  return messages.some(msg =>
    msg.parts.some(part => part.kind === "reasoning" && part.state === "running"),
  );
}
