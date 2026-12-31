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

export function sanitizeSources(
  sources: ReadonlyArray<{ url: string; title: string }> | undefined,
): Array<{ url: string; title: string }> {
  if (!Array.isArray(sources)) return [];
  const safe: Array<{ url: string; title: string }> = [];
  for (const item of sources) {
    if (!item || typeof item.url !== "string") continue;
    safe.push({
      url: item.url,
      title: typeof item.title === "string" ? item.title : "",
    });
  }
  return safe;
}

export function optionalField<K extends string, V>(
  key: K,
  value: V | undefined,
): Partial<Record<K, V>> {
  return value === undefined ? {} : ({ [key]: value } as Partial<Record<K, V>>);
}

function sanitizeTextSegment(segment: TextMessageSegment): TextMessageSegment {
  return {
    id: segment.id,
    seq: segment.seq,
    kind: "text",
    text: segment.text,
    state: segment.state,
    ...optionalField("workSpanDurationMs", segment.workSpanDurationMs),
    startedAt: segment.startedAt,
    ...optionalField("endedAt", segment.endedAt),
  };
}

function sanitizeReasoningSegment(
  segment: ReasoningMessageSegment,
): ReasoningMessageSegment {
  return {
    id: segment.id,
    seq: segment.seq,
    kind: "reasoning",
    mode: segment.mode,
    text: segment.text,
    state: segment.state,
    startedAt: segment.startedAt,
    ...optionalField("endedAt", segment.endedAt),
    ...optionalField("durationMs", segment.durationMs),
  };
}

function sanitizeToolSegment(segment: ToolMessageSegment): ToolMessageSegment {
  return {
    id: segment.id,
    seq: segment.seq,
    kind: "tool",
    origin: segment.origin,
    callId: segment.callId,
    name: segment.name,
    state: segment.state,
    summaryText: segment.summaryText,
    sources: sanitizeSources(segment.sources),
    ...optionalField("inputPreview", segment.inputPreview),
    ...optionalField("outputPreview", segment.outputPreview),
    startedAt: segment.startedAt,
    ...optionalField("endedAt", segment.endedAt),
    ...optionalField("durationMs", segment.durationMs),
  };
}

function sanitizeFileSegment(segment: FileMessageSegment): FileMessageSegment {
  return {
    id: segment.id,
    seq: segment.seq,
    kind: "file",
    name: segment.name,
    mediaType: segment.mediaType,
    sizeBytes: segment.sizeBytes,
    objectId: segment.objectId,
    ...optionalField("previewUrl", segment.previewUrl),
  };
}

function sanitizeNoticeSegment(segment: NoticeMessageSegment): NoticeMessageSegment {
  return {
    id: segment.id,
    seq: segment.seq,
    kind: "notice",
    level: segment.level,
    code: segment.code,
    text: segment.text,
  };
}

function sanitizeStepBoundarySegment(
  segment: StepBoundaryMessageSegment,
): StepBoundaryMessageSegment {
  return {
    id: segment.id,
    seq: segment.seq,
    kind: "step-boundary",
    phase: segment.phase,
    callId: segment.callId,
    stepIndex: segment.stepIndex,
    attemptIndex: segment.attemptIndex,
    ...optionalField("finishReason", segment.finishReason),
    ...optionalField("workSpanDurationMs", segment.workSpanDurationMs),
    ...optionalField("usage", segment.usage),
  };
}

/** 仅按公开白名单拷贝消息段，确保任何内部字段（detailObjectId/签名/加密块）不会进入展示状态。 */
export function sanitizePublicSegment(segment: MessageSegment): MessageSegment {
  switch (segment.kind) {
    case "text":
      return sanitizeTextSegment(segment);
    case "reasoning":
      return sanitizeReasoningSegment(segment);
    case "tool":
      return sanitizeToolSegment(segment);
    case "file":
      return sanitizeFileSegment(segment);
    case "notice":
      return sanitizeNoticeSegment(segment);
    case "step-boundary":
      return sanitizeStepBoundarySegment(segment);
  }
}

export function sanitizePublicMessage(message: UnifiedChatMessage): UnifiedChatMessage {
  return {
    messageId: message.messageId,
    conversationId: message.conversationId,
    workspaceId: message.workspaceId,
    ...optionalField("threadId", message.threadId),
    messageSeq: message.messageSeq,
    ...optionalField("turnId", message.turnId),
    role: message.role,
    sender:
      message.sender.kind === "user"
        ? { kind: "user", userId: message.sender.userId }
        : { kind: "agent", instanceId: message.sender.instanceId },
    ...optionalField("clientMessageId", message.clientMessageId),
    ...optionalField("replyToMessageId", message.replyToMessageId),
    mentions: {
      mentionInstanceIds: [...message.mentions.mentionInstanceIds],
      mentionAll: message.mentions.mentionAll,
    },
    status: message.status,
    parts: message.parts.map(sanitizePublicSegment),
    ...optionalField("displayMeta", message.displayMeta),
    ...optionalField("usageSummary", message.usageSummary),
    ...optionalField("error", message.error),
    revision: message.revision,
    createdAt: message.createdAt,
    updatedAt: message.updatedAt,
    ...optionalField("completedAt", message.completedAt),
  };
}
