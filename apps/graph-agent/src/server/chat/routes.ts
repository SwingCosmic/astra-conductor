import { Hono } from "hono";
import {
  changeConversationPath,
  parseChangeConversationRequest,
  conversationMessagesRoutePath,
  conversationsPath,
  conversationStopRunRoutePath,
  conversationStreamRoutePath,
  conversationUsageRoutePath,
  parseConversationStreamRequest,
  parseCreateConversationRequest,
  parseGetConversationUsageRequest,
  parseListConversationMessagesRequest,
  parseListConversationsQuery,
  parsePrepareChatRequest,
  parseSendChatMessageRequest,
  parseStopConversationRunRequest,
  prepareChatPath,
} from "@astra-conductor/contract/graph-agent";
import { readJsonBody } from "@astra-conductor/core/http";
import { ChatStoreError } from "./store/index.js";
import { aggregateConversationUsage } from "./usage.js";
import type { GraphServices } from "../services.js";

export function createGraphChatRoutes(
  services: Pick<
    GraphServices,
    "chat" | "models" | "providers" | "requireChatRuntime" | "notifyChatChanged" | "track"
  >,
): Hono {
  const app = new Hono();

  // Keep existing single-turn prepare endpoint intact for native proxy compatibility.
  app.post(prepareChatPath, async c => {
    const value = await services.track(async () => {
      const input = parsePrepareChatRequest(await readJsonBody(c));
      return services.chat.prepareChat(input);
    });
    return c.json({ ok: true, value });
  });

  // POST /api/v1/graph-agent/conversations
  app.post(conversationsPath, async c => {
    const value = await services.track(async () => {
      const input = parseCreateConversationRequest(await readJsonBody(c));
      const runtime = services.requireChatRuntime();
      const created = runtime.store.createConversation(input);
      services.notifyChatChanged(["conversations"]);
      return created;
    });
    return c.json({ ok: true, value });
  });

  app.post(changeConversationPath, async c => {
    const value = await services.track(async () => {
      const input = parseChangeConversationRequest(await readJsonBody(c));
      services.providers.assertContext({
        instanceId: input.instanceId,
        contextId: input.contextId,
      });
      const runtime = services.requireChatRuntime();
      if (
        input.action === "delete" &&
        runtime.streamHub.getActiveRun(input.conversationId)
      )
        throw new ChatStoreError("CONVERSATION_RUN_ACTIVE", "请等待回复结束后再删除会话");
      runtime.store.changeConversation(input.conversationId, input);
      if (input.action === "delete") {
        const cleanup = await runtime.chatTempManager.cleanupSessionDir(
          input.conversationId,
        );
        if (cleanup.error) {
          console.warn(
            `[graph-agent] Failed to clean up temporary directory for deleted conversation ${input.conversationId}`,
          );
        }
      }
      services.notifyChatChanged(["conversations"]);
      return { conversationId: input.conversationId };
    });
    return c.json({ ok: true, value });
  });

  // GET /api/v1/graph-agent/conversations
  app.get(conversationsPath, async c => {
    const value = await services.track(() => {
      const query = parseListConversationsQuery(c.req.query());
      const runtime = services.requireChatRuntime();
      return runtime.store.listConversations(query, runtime.streamHub.listActiveRuns());
    });
    return c.json({ ok: true, value });
  });

  // GET /api/v1/graph-agent/conversations/:conversationId/messages
  app.get(conversationMessagesRoutePath, async c => {
    const value = await services.track(() => {
      const input = parseListConversationMessagesRequest({
        ...c.req.query(),
        conversationId: c.req.param("conversationId"),
      });
      const runtime = services.requireChatRuntime();
      return runtime.store.listMessages(
        input,
        runtime.streamHub.getActiveRun(input.conversationId),
      );
    });
    return c.json({ ok: true, value });
  });

  // GET /api/v1/graph-agent/conversations/:conversationId/usage
  app.get(conversationUsageRoutePath, async c => {
    const value = await services.track(() => {
      const input = parseGetConversationUsageRequest({
        ...c.req.query(),
        conversationId: c.req.param("conversationId"),
      });
      const runtime = services.requireChatRuntime();
      return aggregateConversationUsage({
        store: runtime.store,
        models: services.models,
        conversationId: input.conversationId,
        ...(input.selection ? { selection: input.selection } : {}),
      });
    });
    return c.json({ ok: true, value });
  });

  // POST /api/v1/graph-agent/conversations/:conversationId/messages
  app.post(conversationMessagesRoutePath, async c => {
    const value = await services.track(async () => {
      const body = await readJsonBody(c);
      const input = parseSendChatMessageRequest({
        ...body,
        conversationId: c.req.param("conversationId"),
      });
      services.providers.assertContext({
        instanceId: input.instanceId,
        contextId: input.contextId,
      });
      const runtime = services.requireChatRuntime();
      return runtime.controller.sendMessage(input);
    });
    return c.json({ ok: true, value });
  });

  // GET /api/v1/graph-agent/conversations/:conversationId/stream
  // Client SSE disconnect MUST only detach the subscriber and never cancel the upstream run.
  app.get(conversationStreamRoutePath, c => {
    const input = parseConversationStreamRequest({
      ...c.req.query(),
      conversationId: c.req.param("conversationId"),
    });
    const runtime = services.requireChatRuntime();
    if (!runtime.store.getConversation(input.conversationId)) {
      throw new ChatStoreError(
        "CONVERSATION_NOT_FOUND",
        `会话不存在：${input.conversationId}`,
      );
    }
    return runtime.streamHub.subscribe(
      input.conversationId,
      input.afterSeq ?? null,
      c.req.raw.signal,
    );
  });

  // POST /api/v1/graph-agent/conversations/:conversationId/runs/:runId/stop
  app.post(conversationStopRunRoutePath, async c => {
    const value = await services.track(async () => {
      const body = await readJsonBody(c);
      const input = parseStopConversationRunRequest({
        ...body,
        conversationId: c.req.param("conversationId"),
        runId: c.req.param("runId"),
      });
      services.providers.assertContext({
        instanceId: input.instanceId,
        contextId: input.contextId,
      });
      const runtime = services.requireChatRuntime();
      if (!runtime.store.getConversation(input.conversationId)) {
        throw new ChatStoreError(
          "CONVERSATION_NOT_FOUND",
          `会话不存在：${input.conversationId}`,
        );
      }
      return { stopped: runtime.controller.stopRun(input.conversationId, input.runId) };
    });
    return c.json({ ok: true, value });
  });

  return app;
}
