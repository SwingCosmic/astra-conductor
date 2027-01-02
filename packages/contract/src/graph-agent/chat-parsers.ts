import { hasAsciiControl } from "../common/validation/control-characters.js";
import type { CommandContext } from "../common/service.js";
import {
  exact,
  fail,
  object,
  parseCommandContext,
} from "../common/validation/request.js";
import {
  parseChatRevision,
  parseChatSelection,
  parseThinkingOverride,
} from "./chat-native.js";
import type {
  ConversationStreamQuery,
  ConversationStreamRequest,
  ChangeConversationRequest,
  CreateConversationRequest,
  GetConversationUsageRequest,
  ListConversationMessagesQuery,
  ListConversationMessagesRequest,
  ListConversationsRequest,
  SendChatMessageBody,
  SendChatMessagePart,
  SendChatMessageRequest,
  StopConversationRunRequest,
} from "./chat-types.js";

const conversationIdPattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;
const workspaceIdPattern = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const clientMessageIdPattern = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
const MAX_CHAT_TEXT_LENGTH = 1_000_000;
const MAX_CHAT_PARTS = 64;

export function parseConversationId(value: unknown, path = "conversationId"): string {
  if (typeof value !== "string" || !conversationIdPattern.test(value)) return fail(path);
  return value;
}

export function parseRunId(value: unknown, path = "runId"): string {
  if (typeof value !== "string" || !conversationIdPattern.test(value)) return fail(path);
  return value;
}

export function parseWorkspaceId(value: unknown, path = "workspaceId"): string {
  if (typeof value !== "string" || !workspaceIdPattern.test(value)) return fail(path);
  return value;
}

export function parseClientMessageId(value: unknown, path = "clientMessageId"): string {
  if (typeof value !== "string" || !clientMessageIdPattern.test(value)) return fail(path);
  return value;
}

function parseBoundedInteger(
  value: unknown,
  path: string,
  min: number,
  max: number,
): number {
  let parsed: number;
  if (typeof value === "number") {
    parsed = value;
  } else if (typeof value === "string" && /^\d+$/.test(value)) {
    parsed = Number(value);
  } else {
    return fail(path);
  }
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) return fail(path);
  return parsed;
}

function parseCursor(value: unknown, path = "cursor"): string {
  if (
    typeof value !== "string" ||
    !value ||
    value.length > 256 ||
    /\s/.test(value) ||
    hasAsciiControl(value)
  ) {
    return fail(path);
  }
  return value;
}

function parseOptionalTitle(value: unknown, path = "title"): string {
  if (typeof value !== "string" || value.length > 256 || hasAsciiControl(value)) {
    return fail(path);
  }
  return value.trim();
}

export function parseChangeConversationRequest(
  value: unknown,
): ChangeConversationRequest {
  const row = object(value, "changeConversation");
  exact(
    row,
    [
      "instanceId",
      "contextId",
      "conversationId",
      "action",
      ...(row.action === "rename" ? ["title"] : []),
    ],
    "changeConversation",
  );
  const base = {
    ...parseCommandContext(row),
    conversationId: parseConversationId(row.conversationId),
  };
  if (row.action === "delete") return { ...base, action: "delete" };
  if (row.action !== "rename") return fail("changeConversation.action");
  const title = parseOptionalTitle(row.title);
  if (!title) return fail("changeConversation.title");
  return { ...base, action: "rename", title };
}

export function parseCreateConversationRequest(
  value: unknown,
): CreateConversationRequest {
  if (value === undefined) return {};
  const row = object(value, "createConversation");
  exact(row, ["workspaceId", "title", "defaultSelection"], "createConversation");
  return {
    ...(row.workspaceId !== undefined && {
      workspaceId: parseWorkspaceId(row.workspaceId, "createConversation.workspaceId"),
    }),
    ...(row.title !== undefined && {
      title: parseOptionalTitle(row.title, "createConversation.title"),
    }),
    ...(row.defaultSelection !== undefined && {
      defaultSelection: parseChatSelection(row.defaultSelection),
    }),
  };
}

export function parseListConversationsQuery(value: unknown): ListConversationsRequest {
  if (value === undefined) return {};
  const row = object(value, "listConversations");
  exact(row, ["workspaceId", "cursor", "limit"], "listConversations");
  return {
    ...(row.workspaceId !== undefined && {
      workspaceId: parseWorkspaceId(row.workspaceId, "listConversations.workspaceId"),
    }),
    ...(row.cursor !== undefined && {
      cursor: parseCursor(row.cursor, "listConversations.cursor"),
    }),
    ...(row.limit !== undefined && {
      limit: parseBoundedInteger(row.limit, "listConversations.limit", 1, 100),
    }),
  };
}

export function parseListConversationMessagesQuery(
  value: unknown,
): ListConversationMessagesQuery {
  if (value === undefined) return {};
  const row = object(value, "listConversationMessages");
  exact(row, ["beforeSeq", "limit"], "listConversationMessages");
  return {
    ...(row.beforeSeq !== undefined && {
      beforeSeq: parseBoundedInteger(
        row.beforeSeq,
        "listConversationMessages.beforeSeq",
        1,
        Number.MAX_SAFE_INTEGER,
      ),
    }),
    ...(row.limit !== undefined && {
      limit: parseBoundedInteger(row.limit, "listConversationMessages.limit", 1, 200),
    }),
  };
}

export function parseListConversationMessagesRequest(
  value: unknown,
): ListConversationMessagesRequest {
  const row = object(value, "listConversationMessages");
  exact(row, ["conversationId", "beforeSeq", "limit"], "listConversationMessages");
  const { conversationId, ...rest } = row;
  return {
    conversationId: parseConversationId(
      conversationId,
      "listConversationMessages.conversationId",
    ),
    ...parseListConversationMessagesQuery(rest),
  };
}

function parseSendChatMessageParts(value: unknown): SendChatMessagePart[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_CHAT_PARTS) {
    return fail("sendChatMessage.parts");
  }
  const parts: SendChatMessagePart[] = [];
  let hasNonEmptyText = false;
  for (let i = 0; i < value.length; i++) {
    const itemPath = `sendChatMessage.parts[${i}]`;
    const part = object(value[i], itemPath);
    exact(part, ["kind", "text"], itemPath);
    if (part.kind !== "text") return fail(`${itemPath}.kind`);
    if (
      typeof part.text !== "string" ||
      part.text.length > MAX_CHAT_TEXT_LENGTH ||
      part.text.includes("\0")
    ) {
      return fail(`${itemPath}.text`);
    }
    if (part.text.trim().length > 0) hasNonEmptyText = true;
    parts.push({ kind: "text", text: part.text });
  }
  if (!hasNonEmptyText) return fail("sendChatMessage.parts");
  return parts;
}

export function parseSendChatMessageBody(value: unknown): SendChatMessageBody {
  const row = object(value, "sendChatMessage");
  exact(
    row,
    [
      "instanceId",
      "contextId",
      "createIfMissing",
      "clientMessageId",
      "parts",
      "selection",
      "expectedSettingsRevision",
      "expectedBindingRevision",
      "thinking",
      "replyToMessageId",
    ],
    "sendChatMessage",
  );
  return {
    ...parseCommandContext(row),
    ...(row.createIfMissing === undefined
      ? {}
      : row.createIfMissing === true
        ? { createIfMissing: true as const }
        : fail("sendChatMessage.createIfMissing")),
    clientMessageId: parseClientMessageId(
      row.clientMessageId,
      "sendChatMessage.clientMessageId",
    ),
    parts: parseSendChatMessageParts(row.parts),
    selection: parseChatSelection(row.selection),
    expectedSettingsRevision: parseChatRevision(row, "expectedSettingsRevision"),
    expectedBindingRevision: parseChatRevision(row, "expectedBindingRevision"),
    ...(row.thinking !== undefined && {
      thinking: parseThinkingOverride(row.thinking),
    }),
    ...(row.replyToMessageId !== undefined && {
      replyToMessageId: parseConversationId(
        row.replyToMessageId,
        "sendChatMessage.replyToMessageId",
      ),
    }),
  };
}

export function parseSendChatMessageRequest(value: unknown): SendChatMessageRequest {
  const row = object(value, "sendChatMessage");
  exact(
    row,
    [
      "conversationId",
      "instanceId",
      "contextId",
      "createIfMissing",
      "clientMessageId",
      "parts",
      "selection",
      "expectedSettingsRevision",
      "expectedBindingRevision",
      "thinking",
      "replyToMessageId",
    ],
    "sendChatMessage",
  );
  const { conversationId, ...rest } = row;
  return {
    conversationId: parseConversationId(conversationId, "sendChatMessage.conversationId"),
    ...parseSendChatMessageBody(rest),
  };
}

export function parseConversationStreamQuery(value: unknown): ConversationStreamQuery {
  if (value === undefined) return {};
  const row = object(value, "conversationStream");
  exact(row, ["afterSeq", "runId"], "conversationStream");
  return {
    ...(row.afterSeq !== undefined && {
      afterSeq: parseBoundedInteger(
        row.afterSeq,
        "conversationStream.afterSeq",
        0,
        Number.MAX_SAFE_INTEGER,
      ),
    }),
    ...(row.runId !== undefined && {
      runId: parseRunId(row.runId, "conversationStream.runId"),
    }),
  };
}

export function parseConversationStreamRequest(
  value: unknown,
): ConversationStreamRequest {
  const row = object(value, "conversationStream");
  exact(row, ["conversationId", "afterSeq", "runId"], "conversationStream");
  const { conversationId, ...rest } = row;
  return {
    conversationId: parseConversationId(
      conversationId,
      "conversationStream.conversationId",
    ),
    ...parseConversationStreamQuery(rest),
  };
}

export function parseStopConversationRunBody(value: unknown): CommandContext {
  const row = object(value, "stopConversationRun");
  exact(row, ["instanceId", "contextId"], "stopConversationRun");
  return parseCommandContext(row);
}

export function parseGetConversationUsageRequest(
  value: unknown,
): GetConversationUsageRequest {
  const row = object(value, "getConversationUsage");
  exact(
    row,
    ["conversationId", "selection", "providerId", "accountId", "protocol", "modelId"],
    "getConversationUsage",
  );
  const conversationId = parseConversationId(
    row.conversationId,
    "getConversationUsage.conversationId",
  );
  const hasFlatSelection =
    row.providerId !== undefined ||
    row.accountId !== undefined ||
    row.protocol !== undefined ||
    row.modelId !== undefined;
  if (row.selection !== undefined && hasFlatSelection) {
    return fail("getConversationUsage.selection");
  }
  if (row.selection !== undefined) {
    return {
      conversationId,
      selection: parseChatSelection(row.selection),
    };
  }
  if (hasFlatSelection) {
    return {
      conversationId,
      selection: parseChatSelection({
        providerId: row.providerId,
        accountId: row.accountId,
        protocol: row.protocol,
        modelId: row.modelId,
      }),
    };
  }
  return { conversationId };
}

export function parseStopConversationRunRequest(
  value: unknown,
): StopConversationRunRequest {
  const row = object(value, "stopConversationRun");
  exact(
    row,
    ["conversationId", "runId", "instanceId", "contextId"],
    "stopConversationRun",
  );
  return {
    conversationId: parseConversationId(
      row.conversationId,
      "stopConversationRun.conversationId",
    ),
    runId: parseRunId(row.runId, "stopConversationRun.runId"),
    ...parseCommandContext(row),
  };
}
