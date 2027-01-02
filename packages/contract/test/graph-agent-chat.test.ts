import { describe, expect, it } from "vitest";
import {
  ContractValidationError,
  DEFAULT_CHAT_WORKSPACE_ID,
  conversationMessagesRoutePath,
  conversationStopRunRoutePath,
  conversationStreamOperation,
  conversationStreamPath,
  conversationStreamRoutePath,
  conversationUsageRoutePath,
  conversationsPath,
  changeConversationOperation,
  createConversationOperation,
  getConversationUsageOperation,
  graphChatEventChannel,
  graphChatOperations,
  listConversationMessagesOperation,
  listConversationsOperation,
  nativeChatOperation,
  parseClientMessageId,
  parseConversationId,
  parseConversationStreamQuery,
  parseConversationStreamRequest,
  parseCreateConversationRequest,
  parseGetConversationUsageRequest,
  parseListConversationMessagesQuery,
  parseListConversationMessagesRequest,
  parseListConversationsQuery,
  parsePrepareChatRequest,
  parseRunId,
  parseSendChatMessageBody,
  parseSendChatMessageRequest,
  parseStopConversationRunBody,
  parseStopConversationRunRequest,
  parseWorkspaceId,
  prepareChatOperation,
  sendChatMessageOperation,
  stopConversationRunOperation,
  type MessageSegment,
  type ToolMessageSegment,
} from "../src/graph-agent/index.js";

function expectValidationPath(fn: () => unknown, expectedPath: string) {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(ContractValidationError);
  expect((caught as ContractValidationError).fieldPath).toBe(expectedPath);
}

const validSelection = {
  accountId: "acc_1",
  providerId: "openai",
  protocol: "openai-responses" as const,
  modelId: "gpt-5",
};

const validContext = {
  instanceId: "inst-1",
  contextId: "private:epoch-1",
};

describe("GraphAgent Batch 1 chat contracts", () => {
  it("preserves existing prepareChat/nativeChat exports and defines Batch 1 route constants", () => {
    expect(DEFAULT_CHAT_WORKSPACE_ID).toBe("chat-default");
    expect(conversationsPath).toBe("/api/v1/graph-agent/conversations");
    expect(conversationMessagesRoutePath).toBe(
      "/api/v1/graph-agent/conversations/:conversationId/messages",
    );
    expect(conversationUsageRoutePath).toBe(
      "/api/v1/graph-agent/conversations/:conversationId/usage",
    );
    expect(conversationStreamRoutePath).toBe(
      "/api/v1/graph-agent/conversations/:conversationId/stream",
    );
    expect(conversationStopRunRoutePath).toBe(
      "/api/v1/graph-agent/conversations/:conversationId/runs/:runId/stop",
    );
    expect(prepareChatOperation.method).toBe("POST");
    expect(nativeChatOperation.method).toBe("POST");
    expect(typeof parsePrepareChatRequest).toBe("function");
    expect(graphChatOperations).toEqual({
      changeConversation: changeConversationOperation,
      createConversation: createConversationOperation,
      listConversations: listConversationsOperation,
      listMessages: listConversationMessagesOperation,
      getConversationUsage: getConversationUsageOperation,
      sendMessage: sendChatMessageOperation,
      stream: conversationStreamOperation,
      stopRun: stopConversationRunOperation,
    });
  });

  it("validates bounded identifiers and rejects path traversal or control characters", () => {
    expect(parseConversationId("00000000-0000-4000-8000-000000000001")).toBe(
      "00000000-0000-4000-8000-000000000001",
    );
    expect(parseRunId("run_abc-123")).toBe("run_abc-123");
    expect(parseWorkspaceId("chat-default")).toBe("chat-default");
    expect(parseWorkspaceId("ws.project_1")).toBe("ws.project_1");
    expect(parseClientMessageId("client:msg-1.0")).toBe("client:msg-1.0");

    for (const bad of [
      "",
      "../etc",
      "a/b",
      "a b",
      "id\n1",
      "-leading",
      "a".repeat(129),
    ]) {
      expectValidationPath(() => parseConversationId(bad), "conversationId");
      expectValidationPath(() => parseRunId(bad), "runId");
      expectValidationPath(() => parseWorkspaceId(bad), "workspaceId");
      expectValidationPath(() => parseClientMessageId(bad), "clientMessageId");
    }
  });

  it("validates createConversation requests strictly", () => {
    expect(parseCreateConversationRequest(undefined)).toEqual({});
    expect(parseCreateConversationRequest({})).toEqual({});
    expect(
      parseCreateConversationRequest({
        workspaceId: "chat-default",
        title: "  架构讨论  ",
        defaultSelection: validSelection,
      }),
    ).toEqual({
      workspaceId: "chat-default",
      title: "架构讨论",
      defaultSelection: validSelection,
    });
    expect(createConversationOperation.method).toBe("POST");
    expect(createConversationOperation.path({})).toBe(conversationsPath);

    expectValidationPath(
      () => parseCreateConversationRequest({ title: "ok", unexpected: true }),
      "createConversation",
    );
    expectValidationPath(
      () => parseCreateConversationRequest({ title: "line1\nline2" }),
      "createConversation.title",
    );
    expectValidationPath(
      () => parseCreateConversationRequest({ title: "a".repeat(257) }),
      "createConversation.title",
    );
    expectValidationPath(
      () =>
        parseCreateConversationRequest({
          defaultSelection: { ...validSelection, protocol: "openai-embeddings" },
        }),
      "selection.protocol",
    );
  });

  it("validates listConversations queries, boundaries, and URL generation", () => {
    expect(parseListConversationsQuery(undefined)).toEqual({});
    expect(
      parseListConversationsQuery({
        workspaceId: "chat-default",
        cursor: "cursor_2026-01",
        limit: "25",
      }),
    ).toEqual({
      workspaceId: "chat-default",
      cursor: "cursor_2026-01",
      limit: 25,
    });
    expect(listConversationsOperation.path({})).toBe(conversationsPath);
    expect(
      listConversationsOperation.path({
        workspaceId: "chat-default",
        cursor: "c1",
        limit: 50,
      }),
    ).toBe(`${conversationsPath}?workspaceId=chat-default&cursor=c1&limit=50`);

    expectValidationPath(
      () => parseListConversationsQuery({ limit: 0 }),
      "listConversations.limit",
    );
    expectValidationPath(
      () => parseListConversationsQuery({ limit: 101 }),
      "listConversations.limit",
    );
    expectValidationPath(
      () => parseListConversationsQuery({ limit: 12.5 }),
      "listConversations.limit",
    );
    expectValidationPath(
      () => parseListConversationsQuery({ limit: "abc" }),
      "listConversations.limit",
    );
    expectValidationPath(
      () => parseListConversationsQuery({ cursor: "has space" }),
      "listConversations.cursor",
    );
    // Reject unknown / out-of-batch fields via exact().
    expectValidationPath(
      () => parseListConversationsQuery({ archived: "true" }),
      "listConversations",
    );
  });

  it("validates listConversationMessages queries, requests, and URL generation", () => {
    expect(parseListConversationMessagesQuery(undefined)).toEqual({});
    expect(parseListConversationMessagesQuery({ beforeSeq: "10", limit: "50" })).toEqual({
      beforeSeq: 10,
      limit: 50,
    });
    expect(
      parseListConversationMessagesRequest({
        conversationId: "conv-1",
        beforeSeq: 42,
        limit: 200,
      }),
    ).toEqual({
      conversationId: "conv-1",
      beforeSeq: 42,
      limit: 200,
    });
    expect(
      listConversationMessagesOperation.path({
        conversationId: "conv-1",
        beforeSeq: 42,
        limit: 20,
      }),
    ).toBe(`${conversationsPath}/conv-1/messages?beforeSeq=42&limit=20`);

    expectValidationPath(
      () => parseListConversationMessagesQuery({ beforeSeq: 0 }),
      "listConversationMessages.beforeSeq",
    );
    expectValidationPath(
      () => parseListConversationMessagesQuery({ limit: 201 }),
      "listConversationMessages.limit",
    );
    expectValidationPath(
      () =>
        parseListConversationMessagesRequest({
          conversationId: "conv-1",
          extra: "nope",
        }),
      "listConversationMessages",
    );
  });

  it("validates getConversationUsage requests and URL generation", () => {
    expect(parseGetConversationUsageRequest({ conversationId: "conv-1" })).toEqual({
      conversationId: "conv-1",
    });
    expect(getConversationUsageOperation.method).toBe("GET");
    expect(getConversationUsageOperation.path({ conversationId: "conv-1" })).toBe(
      `${conversationsPath}/conv-1/usage`,
    );

    expect(
      parseGetConversationUsageRequest({
        conversationId: "conv-1",
        selection: validSelection,
      }),
    ).toEqual({
      conversationId: "conv-1",
      selection: validSelection,
    });
    expect(
      parseGetConversationUsageRequest({
        conversationId: "conv-1",
        ...validSelection,
      }),
    ).toEqual({
      conversationId: "conv-1",
      selection: validSelection,
    });
    expect(
      getConversationUsageOperation.path({
        conversationId: "conv-1",
        selection: validSelection,
      }),
    ).toBe(
      `${conversationsPath}/conv-1/usage?providerId=openai&accountId=acc_1&protocol=openai-responses&modelId=gpt-5`,
    );

    expectValidationPath(
      () =>
        parseGetConversationUsageRequest({
          conversationId: "conv-1",
          selection: validSelection,
          modelId: "gpt-5",
        }),
      "getConversationUsage.selection",
    );
    expectValidationPath(
      () => parseGetConversationUsageRequest({ conversationId: "conv-1", extra: 1 }),
      "getConversationUsage",
    );
  });

  it("validates sendChatMessage body/request, allows multiline text, and rejects invalid parts or extra fields", () => {
    const bodyInput = {
      ...validContext,
      clientMessageId: "msg-client-1",
      parts: [{ kind: "text" as const, text: "第一行\n\t第二行" }],
      selection: validSelection,
      expectedSettingsRevision: "rev-1",
      expectedBindingRevision: "bind-1",
      thinking: { thinkingEnabled: true, effort: "high" },
      replyToMessageId: "msg-prev-1",
    };

    expect(parseSendChatMessageBody(bodyInput)).toEqual(bodyInput);
    const fullRequest = { conversationId: "conv-1", ...bodyInput };
    expect(parseSendChatMessageRequest(fullRequest)).toEqual(fullRequest);
    expect(sendChatMessageOperation.path(fullRequest)).toBe(
      `${conversationsPath}/conv-1/messages`,
    );
    expect(sendChatMessageOperation.body?.(fullRequest)).toEqual(bodyInput);

    // Reject empty or whitespace-only parts.
    expectValidationPath(
      () => parseSendChatMessageBody({ ...bodyInput, parts: [] }),
      "sendChatMessage.parts",
    );
    expectValidationPath(
      () =>
        parseSendChatMessageBody({
          ...bodyInput,
          parts: [{ kind: "text", text: "   \n\t  " }],
        }),
      "sendChatMessage.parts",
    );
    // Reject NUL byte in text content.
    expectValidationPath(
      () =>
        parseSendChatMessageBody({
          ...bodyInput,
          parts: [{ kind: "text", text: "hello\0world" }],
        }),
      "sendChatMessage.parts[0].text",
    );
    // Reject non-text part kinds in Batch 1.
    expectValidationPath(
      () =>
        parseSendChatMessageBody({
          ...bodyInput,
          parts: [{ kind: "file", objectId: "obj-1" }],
        }),
      "sendChatMessage.parts[0]",
    );
    // Reject extra fields at top level and part level.
    expectValidationPath(
      () => parseSendChatMessageBody({ ...bodyInput, detailObjectId: "leak" }),
      "sendChatMessage",
    );
    expectValidationPath(
      () =>
        parseSendChatMessageBody({
          ...bodyInput,
          parts: [{ kind: "text", text: "hi", extra: 1 }],
        }),
      "sendChatMessage.parts[0]",
    );
    // Reject > 64 parts.
    expectValidationPath(
      () =>
        parseSendChatMessageBody({
          ...bodyInput,
          parts: Array.from({ length: 65 }, () => ({ kind: "text", text: "x" })),
        }),
      "sendChatMessage.parts",
    );
  });

  it("validates conversationStream query/path/headers and stopRun commands", () => {
    expect(parseConversationStreamQuery(undefined)).toEqual({});
    expect(parseConversationStreamQuery({ afterSeq: "0", runId: "run-1" })).toEqual({
      afterSeq: 0,
      runId: "run-1",
    });
    expect(
      parseConversationStreamRequest({
        conversationId: "conv-1",
        afterSeq: 12,
        runId: "run-1",
      }),
    ).toEqual({
      conversationId: "conv-1",
      afterSeq: 12,
      runId: "run-1",
    });
    expect(
      conversationStreamPath({ conversationId: "conv-1", afterSeq: 0, runId: "run-1" }),
    ).toBe(`${conversationsPath}/conv-1/stream?afterSeq=0&runId=run-1`);
    expect(conversationStreamOperation.headers()).toEqual({
      Accept: "text/event-stream",
    });

    expectValidationPath(
      () => parseConversationStreamQuery({ afterSeq: -1 }),
      "conversationStream.afterSeq",
    );
    expectValidationPath(
      () => parseConversationStreamQuery({ extra: "bad" }),
      "conversationStream",
    );

    expect(parseStopConversationRunBody(validContext)).toEqual(validContext);
    const stopInput = {
      conversationId: "conv-1",
      runId: "run-1",
      ...validContext,
    };
    expect(parseStopConversationRunRequest(stopInput)).toEqual(stopInput);
    expect(stopConversationRunOperation.path(stopInput)).toBe(
      `${conversationsPath}/conv-1/runs/run-1/stop`,
    );
    expect(stopConversationRunOperation.body?.(stopInput)).toEqual(validContext);

    expectValidationPath(
      () => parseStopConversationRunBody({ ...validContext, extra: 1 }),
      "stopConversationRun",
    );
    expectValidationPath(
      () => parseStopConversationRunRequest({ ...stopInput, force: true }),
      "stopConversationRun",
    );
  });

  it("filters graph-agent.chat events cleanly via graphChatEventChannel", () => {
    const validEvent = {
      stamp: { instanceId: "inst-1", scope: "graph-agent.chat", revision: 7 },
      contextId: "private:epoch-1",
      reasons: ["conversations", "run-state", "unknown-reason"],
    };
    expect(graphChatEventChannel.accepts(validEvent)).toBe(true);
    expect(graphChatEventChannel.parse(validEvent, true)).toEqual({
      stamp: { instanceId: "inst-1", scope: "graph-agent.chat", revision: 7 },
      contextId: "private:epoch-1",
      reasons: ["conversations", "run-state"],
      resync: true,
    });

    expect(
      graphChatEventChannel.accepts({
        stamps: [
          { instanceId: "inst-1", scope: "graph-agent.models", revision: 1 },
          { instanceId: "inst-1", scope: "graph-agent.chat", revision: 2 },
        ],
      }),
    ).toBe(true);
    expect(
      graphChatEventChannel.accepts({
        stamp: { instanceId: "inst-1", scope: "graph-agent.models", revision: 1 },
      }),
    ).toBe(false);
    expect(graphChatEventChannel.accepts(null)).toBe(false);
  });

  it("keeps public MessageSegment free of internal object pointers, signatures, and encrypted payloads", () => {
    type ForbiddenToolKeys =
      | "detailObjectId"
      | "signature"
      | "thoughtSignature"
      | "encryptedContent"
      | "encrypted_content"
      | "nativePayload";
    type LeakedToolKey = Extract<keyof ToolMessageSegment, ForbiddenToolKeys>;
    const noLeakedToolKey: [LeakedToolKey] extends [never] ? true : false = true;
    expect(noLeakedToolKey).toBe(true);

    const sampleTool: MessageSegment = {
      id: "seg-1",
      seq: 1,
      kind: "tool",
      origin: "server",
      callId: "call-1",
      name: "web_search",
      state: "completed",
      summaryText: "searched docs",
      sources: [{ url: "https://example.com", title: "Example" }],
      startedAt: 1000,
      endedAt: 2000,
      durationMs: 1000,
    };
    expect("detailObjectId" in sampleTool).toBe(false);
  });
});
