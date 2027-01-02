import { apiOperation } from "../common/api.js";
import type { EventChannel } from "../common/index.js";
import {
  parseChangeConversationRequest,
  parseConversationId,
  parseConversationStreamRequest,
  parseCreateConversationRequest,
  parseGetConversationUsageRequest,
  parseListConversationMessagesRequest,
  parseListConversationsQuery,
  parseRunId,
  parseSendChatMessageRequest,
  parseStopConversationRunRequest,
} from "./chat-parsers.js";
import type {
  ChangeConversationRequest,
  ConversationListItem,
  ConversationListPage,
  ConversationMessagesPage,
  ConversationStreamRequest,
  ConversationUsageSummary,
  CreateConversationRequest,
  GetConversationUsageRequest,
  GraphChatChangeReason,
  GraphChatChangedEvent,
  ListConversationMessagesRequest,
  ListConversationsRequest,
  SendChatMessageRequest,
  SendChatMessageResult,
  StopConversationRunRequest,
  StopConversationRunResult,
} from "./chat-types.js";

export const conversationsPath = "/api/v1/graph-agent/conversations";
export const conversationMessagesRoutePath =
  conversationsPath + "/:conversationId/messages";
export const conversationUsageRoutePath = conversationsPath + "/:conversationId/usage";
export const conversationStreamRoutePath = conversationsPath + "/:conversationId/stream";
export const conversationStopRunRoutePath =
  conversationsPath + "/:conversationId/runs/:runId/stop";

function appendQuery(
  basePath: string,
  params: Record<string, string | number | undefined>,
) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) search.set(key, String(value));
  }
  const query = search.toString();
  return query ? `${basePath}?${query}` : basePath;
}

export function conversationStreamPath(input: ConversationStreamRequest): string {
  const parsed = parseConversationStreamRequest(input);
  return appendQuery(
    `${conversationsPath}/${encodeURIComponent(parsed.conversationId)}/stream`,
    {
      afterSeq: parsed.afterSeq,
      runId: parsed.runId,
    },
  );
}

export const changeConversationPath = conversationsPath + "/change";
export const changeConversationOperation = apiOperation<
  ChangeConversationRequest,
  { conversationId: string }
>("POST", changeConversationPath, {
  body: input => input,
  parseInput: parseChangeConversationRequest,
});

export const createConversationOperation = apiOperation<
  CreateConversationRequest,
  ConversationListItem
>("POST", conversationsPath, {
  body: input => input,
  parseInput: parseCreateConversationRequest,
});

export const listConversationsOperation = apiOperation<
  ListConversationsRequest,
  ConversationListPage
>(
  "GET",
  input => {
    const parsed = parseListConversationsQuery(input);
    return appendQuery(conversationsPath, {
      workspaceId: parsed.workspaceId,
      cursor: parsed.cursor,
      limit: parsed.limit,
    });
  },
  { parseInput: parseListConversationsQuery },
);

export const listConversationMessagesOperation = apiOperation<
  ListConversationMessagesRequest,
  ConversationMessagesPage
>(
  "GET",
  input => {
    const parsed = parseListConversationMessagesRequest(input);
    return appendQuery(
      `${conversationsPath}/${encodeURIComponent(parsed.conversationId)}/messages`,
      {
        beforeSeq: parsed.beforeSeq,
        limit: parsed.limit,
      },
    );
  },
  { parseInput: parseListConversationMessagesRequest },
);

export const getConversationUsageOperation = apiOperation<
  GetConversationUsageRequest,
  ConversationUsageSummary
>(
  "GET",
  input => {
    const parsed = parseGetConversationUsageRequest(input);
    return appendQuery(
      `${conversationsPath}/${encodeURIComponent(parsed.conversationId)}/usage`,
      parsed.selection
        ? {
            providerId: parsed.selection.providerId,
            accountId: parsed.selection.accountId,
            protocol: parsed.selection.protocol,
            modelId: parsed.selection.modelId,
          }
        : {},
    );
  },
  { parseInput: parseGetConversationUsageRequest },
);

export const sendChatMessageOperation = apiOperation<
  SendChatMessageRequest,
  SendChatMessageResult
>(
  "POST",
  input =>
    `${conversationsPath}/${encodeURIComponent(parseConversationId(input.conversationId))}/messages`,
  {
    body: input => {
      const rest: Partial<SendChatMessageRequest> = { ...input };
      delete rest.conversationId;
      return rest;
    },
    parseInput: parseSendChatMessageRequest,
  },
);

export const conversationStreamOperation = {
  method: "GET" as const,
  path: conversationStreamPath,
  headers: () => ({
    Accept: "text/event-stream",
  }),
};

export const stopConversationRunOperation = apiOperation<
  StopConversationRunRequest,
  StopConversationRunResult
>(
  "POST",
  input =>
    `${conversationsPath}/${encodeURIComponent(parseConversationId(input.conversationId))}/runs/${encodeURIComponent(parseRunId(input.runId))}/stop`,
  {
    body: ({ instanceId, contextId }) => ({ instanceId, contextId }),
    parseInput: parseStopConversationRunRequest,
  },
);

export const graphChatOperations = {
  changeConversation: changeConversationOperation,
  createConversation: createConversationOperation,
  listConversations: listConversationsOperation,
  listMessages: listConversationMessagesOperation,
  getConversationUsage: getConversationUsageOperation,
  sendMessage: sendChatMessageOperation,
  stream: conversationStreamOperation,
  stopRun: stopConversationRunOperation,
} as const;

const graphChatChangeReasons: readonly GraphChatChangeReason[] = [
  "conversations",
  "messages",
  "run-state",
  "read-state",
  "data-directory",
];

function chatEventStamp(value: unknown): GraphChatChangedEvent["stamp"] | undefined {
  if (!value || typeof value !== "object") return undefined;
  const row = value as { stamp?: unknown; stamps?: unknown };
  const stamps = Array.isArray(row.stamps) ? row.stamps : [row.stamp];
  return stamps.find(
    (item): item is GraphChatChangedEvent["stamp"] =>
      !!item &&
      typeof item === "object" &&
      (item as { scope?: unknown }).scope === "graph-agent.chat" &&
      typeof (item as { instanceId?: unknown }).instanceId === "string" &&
      Number.isSafeInteger((item as { revision?: unknown }).revision),
  );
}

export const graphChatEventChannel: EventChannel<GraphChatChangedEvent> = {
  type: "changed",
  accepts: value => !!chatEventStamp(value),
  parse(value, resync) {
    const row = value as Partial<GraphChatChangedEvent>;
    const reasons = Array.isArray(row.reasons)
      ? row.reasons.filter((reason): reason is GraphChatChangeReason =>
          graphChatChangeReasons.includes(reason as GraphChatChangeReason),
        )
      : [];
    return {
      stamp: chatEventStamp(value)!,
      contextId: typeof row.contextId === "string" ? row.contextId : "",
      reasons,
      resync,
    };
  },
};
