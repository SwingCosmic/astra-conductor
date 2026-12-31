import type {
  FileMessageSegment,
  MessageSegment,
  NoticeMessageSegment,
  ReasoningMessageSegment,
  StepBoundaryMessageSegment,
  TextMessageSegment,
  ToolMessageSegment,
  UnifiedChatMessage,
} from "@astra-conductor/contract/graph-agent";

/** Server-internal tool segment retaining `tool-call-detail` pointer; stripped in public projections. */
export interface PersistedToolMessageSegment extends ToolMessageSegment {
  detailObjectId?: string;
}

export type PersistedMessageSegment =
  | TextMessageSegment
  | ReasoningMessageSegment
  | PersistedToolMessageSegment
  | FileMessageSegment
  | NoticeMessageSegment
  | StepBoundaryMessageSegment;

export type PersistedChatMessage = Omit<UnifiedChatMessage, "parts"> & {
  parts: PersistedMessageSegment[];
};

export function toPublicSegment(segment: PersistedMessageSegment): MessageSegment {
  if (segment.kind !== "tool") return segment;
  const publicTool: PersistedToolMessageSegment = { ...segment };
  delete publicTool.detailObjectId;
  return publicTool;
}

export function toPublicMessage(message: PersistedChatMessage): UnifiedChatMessage {
  return {
    ...message,
    parts: message.parts.map(toPublicSegment),
  };
}
