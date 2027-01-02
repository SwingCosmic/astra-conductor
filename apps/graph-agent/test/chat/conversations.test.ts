import Database from "better-sqlite3";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { ModelRoute } from "@astra-conductor/contract/common";
import type {
  ConversationListItem,
  ConversationListPage,
  ConversationMessagesPage,
  ConversationStreamEvent,
  GraphModelSnapshot,
  ModelSelection,
  SendChatMessageResult,
} from "@astra-conductor/contract/graph-agent";
import {
  AppError,
  CredentialMutationGate,
  protocolRegistry,
  resolveModelRoutes,
  type Account,
  type CredentialEnvelope,
  type HttpPort,
  type ProviderOfferingModelPolicy,
  type RefreshCoordinator,
} from "@astra-conductor/core/internal";
import { GraphChatService } from "../../src/server/chat/service.js";
import { NativeProxyInvoker } from "../../src/server/chat/NativeProxyInvoker.js";
import {
  acquireUserDataDirectoryLock,
  defaultUserDataDirectory,
  SqliteConversationStore,
} from "../../src/server/chat/store/index.js";
import { RunStreamHub, TranslationExecutor } from "../../src/server/chat/stream/index.js";
import type { GraphModelService } from "../../src/server/models/service.js";
import {
  cipher,
  fictionalSecret,
  fixture,
  relay,
  temporaryDirectory,
} from "../helpers/graph-server.js";

const encoder = new TextEncoder();

function sseEvent(data: unknown): Uint8Array {
  return encoder.encode(
    `data: ${typeof data === "string" ? data : JSON.stringify(data)}\n\n`,
  );
}

interface ParsedSseMessage {
  event: string;
  data: string;
}

async function collectSseEvents(
  response: Response,
  stopWhen: (events: ParsedSseMessage[]) => boolean,
): Promise<ParsedSseMessage[]> {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  const events: ParsedSseMessage[] = [];
  let buffer = "";

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      for (;;) {
        const idx = buffer.indexOf("\n\n");
        if (idx < 0) break;
        const block = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        let eventName = "message";
        const dataLines: string[] = [];
        for (const line of block.split(/\r?\n/)) {
          if (line.startsWith("event:")) {
            eventName = line.slice(6).trim();
          } else if (line.startsWith("data:")) {
            dataLines.push(line.slice(5).trim());
          }
        }
        if (dataLines.length > 0) {
          events.push({ event: eventName, data: dataLines.join("\n") });
        }
      }
      if (stopWhen(events)) break;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return events;
}

async function setupChatModel(graph: Awaited<ReturnType<typeof fixture>>) {
  const { connection } = await relay(
    graph.command,
    "E2E Chat Relay",
    "https://chat-e2e.invalid/v1",
    "chat-e2e",
  );
  const root = "/api/v1/graph-agent/models/";
  const snapshot = (await (await graph.app.request(root + "snapshot")).json())
    .value as GraphModelSnapshot;
  const bindingRevision = connection.routes[0]!.bindingRevision;
  const selection: ModelSelection = {
    providerId: connection.providerId,
    accountId: connection.accountId,
    protocol: "openai-chat",
    modelId: "e2e/chat-model",
  };
  const registered = (
    await (
      await graph.command(root + "entries/edit", {
        selection,
        expectedBindingRevision: bindingRevision,
        expectedSettingsRevision: snapshot.settingsRevision,
        change: { operation: "upsert", displayName: "E2E Chat Model" },
      })
    ).json()
  ).value as GraphModelSnapshot;
  return {
    selection,
    expectedSettingsRevision: registered.settingsRevision,
    expectedBindingRevision: bindingRevision,
  };
}

describe("GraphAgent Chat Hono Routes & GraphServices E2E (Batch 1 Stage 3.1)", () => {
  it("creates/lists conversations, streams snapshot+deltas+finalized without missing first segment, emits graph-agent.chat events, persists across restart, and keeps graph-agent.sqlite3 at v7", async () => {
    const dir = await temporaryDirectory();
    const protection = cipher();
    let releaseSecondChunk!: () => void;
    const secondChunkGate = new Promise<void>(resolve => {
      releaseSecondChunk = resolve;
    });

    const graph = await fixture(dir, protection, {
      http: {
        fetch: async (url, init) => {
          if (String(url).includes("/models?")) {
            return Response.json({ object: "list", data: [] });
          }
          const headers = new Headers(init?.headers);
          expect(headers.get("authorization")).toBe("Bearer " + fictionalSecret);
          const stream = new ReadableStream<Uint8Array>({
            async start(controller) {
              controller.enqueue(
                sseEvent({
                  id: "chatcmpl-1",
                  choices: [
                    { index: 0, delta: { role: "assistant", content: "Hello " } },
                  ],
                }),
              );
              await secondChunkGate;
              controller.enqueue(
                sseEvent({
                  id: "chatcmpl-1",
                  choices: [
                    { index: 0, delta: { content: "world!" }, finish_reason: "stop" },
                  ],
                  usage: {
                    prompt_tokens: 24,
                    completion_tokens: 6,
                    total_tokens: 30,
                  },
                }),
              );
              controller.enqueue(sseEvent("[DONE]"));
              controller.close();
            },
          });
          return new Response(stream, {
            status: 200,
            headers: { "content-type": "text/event-stream; charset=utf-8" },
          });
        },
      },
    });

    const modelCfg = await setupChatModel(graph);

    // Subscribe to global /api/v1/events to verify graph-agent.chat ready stamp & changed notifications.
    const eventsAbort = new AbortController();
    const eventsResponse = await graph.app.request("/api/v1/events", {
      signal: eventsAbort.signal,
    });
    expect(eventsResponse.status).toBe(200);
    const globalEventsPromise = collectSseEvents(eventsResponse, evts => {
      const chatChangedCount = evts.filter(
        e => e.event === "changed" && e.data.includes('"scope":"graph-agent.chat"'),
      ).length;
      return chatChangedCount >= 3; // create + turn start + turn finalize
    });

    // 1. Create conversation
    const createRes = await graph.app.request("/api/v1/graph-agent/conversations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "E2E Chat", defaultSelection: modelCfg.selection }),
    });
    expect(createRes.status).toBe(200);
    const created = (await createRes.json()).value as ConversationListItem;
    expect(created.title).toBe("E2E Chat");
    expect(created.activityStatus).toBe("idle");

    // 2. List conversations
    const listRes = await graph.app.request("/api/v1/graph-agent/conversations");
    expect(listRes.status).toBe(200);
    const listPage = (await listRes.json()).value as ConversationListPage;
    expect(listPage.items.map(item => item.conversationId)).toContain(
      created.conversationId,
    );

    // 3. Send message
    const sendRes = await graph.command(
      `/api/v1/graph-agent/conversations/${created.conversationId}/messages`,
      {
        clientMessageId: "client-e2e-1",
        parts: [{ kind: "text", text: "Say hello world" }],
        selection: modelCfg.selection,
        expectedSettingsRevision: modelCfg.expectedSettingsRevision,
        expectedBindingRevision: modelCfg.expectedBindingRevision,
      },
    );
    expect(sendRes.status).toBe(200);
    const sent = (await sendRes.json()).value as SendChatMessageResult;
    expect(sent.runId).toBeTruthy();
    expect(sent.userMessage.status).toBe("completed");
    expect(sent.assistantMessage.status).toBe("pending");

    // 4. Subscribe to conversation SSE stream; release second chunk after subscribing.
    const streamAbort = new AbortController();
    const streamRes = await graph.app.request(
      `/api/v1/graph-agent/conversations/${created.conversationId}/stream?afterSeq=${sent.streamCursor}`,
      { signal: streamAbort.signal },
    );
    expect(streamRes.status).toBe(200);
    expect(streamRes.headers.get("content-type")).toContain("text/event-stream");

    const streamEventsPromise = collectSseEvents(streamRes, evts =>
      evts.some(e => {
        try {
          return (
            (JSON.parse(e.data) as ConversationStreamEvent).type === "message-finalized"
          );
        } catch {
          return false;
        }
      }),
    );

    releaseSecondChunk();
    const rawStreamEvents = await streamEventsPromise;
    streamAbort.abort();

    const parsedEvents = rawStreamEvents.map(
      e => JSON.parse(e.data) as ConversationStreamEvent,
    );
    expect(parsedEvents[0]?.type).toBe("snapshot");
    const finalizedEvent = parsedEvents.find(
      (e): e is Extract<ConversationStreamEvent, { type: "message-finalized" }> =>
        e.type === "message-finalized",
    );
    expect(finalizedEvent).toBeDefined();
    expect(finalizedEvent!.message.status).toBe("completed");
    const finalText = finalizedEvent!.message.parts
      .filter(p => p.kind === "text")
      .map(p => p.text)
      .join("");
    expect(finalText).toBe("Hello world!");
    expect(finalizedEvent!.message.usageSummary).toMatchObject({
      tokensIn: 24,
      tokensOut: 6,
      provenance: "provider",
    });
    // Zero credential leaks anywhere in SSE stream.
    expect(JSON.stringify(parsedEvents)).not.toContain(fictionalSecret);

    // Verify global /api/v1/events had ready stamp + changed events for graph-agent.chat.
    const globalEvents = await globalEventsPromise;
    eventsAbort.abort();
    const readyEvent = globalEvents.find(e => e.event === "ready");
    expect(readyEvent?.data).toContain('"scope":"graph-agent.chat"');

    // Verify credential-free external object archiving on disk.
    const objectsConvDir = path.join(
      defaultUserDataDirectory(dir),
      "objects",
      created.conversationId,
    );
    expect(existsSync(objectsConvDir)).toBe(true);
    const objectFiles = readdirSync(objectsConvDir).filter(
      f => !f.endsWith(".meta.json"),
    );
    expect(objectFiles.length).toBeGreaterThanOrEqual(2); // native-request + native-sse-log
    for (const file of objectFiles) {
      const content = readFileSync(path.join(objectsConvDir, file), "utf8");
      expect(content).not.toContain(fictionalSecret);
    }

    const changePath = "/api/v1/graph-agent/conversations/change";
    const renamed = await graph.command(changePath, {
      conversationId: created.conversationId,
      action: "rename",
      title: "修改标题",
    });
    expect(renamed.status).toBe(200);
    // 5. Stop services cleanly, inspect DB schema versions, and reopen verifying persistence.
    await graph.services.stop();

    const profileDb = new Database(path.join(dir, "graph-agent.sqlite3"), {
      readonly: true,
    });
    try {
      const profileVersion = profileDb
        .prepare("SELECT MAX(version) AS v FROM schema_migrations")
        .get() as { v: number };
      expect(profileVersion.v).toBe(7);
    } finally {
      profileDb.close();
    }

    const stateDb = new Database(
      path.join(defaultUserDataDirectory(dir), "state.sqlite3"),
      { readonly: true },
    );
    try {
      const stateVersion = stateDb
        .prepare("SELECT MAX(version) AS v FROM schema_migrations")
        .get() as { v: number };
      expect(stateVersion.v).toBe(1);
    } finally {
      stateDb.close();
    }

    // Reopen on the same profile directory and verify persisted messages via HTTP.
    const reopened = await fixture(dir, protection);
    const messagesRes = await reopened.app.request(
      `/api/v1/graph-agent/conversations/${created.conversationId}/messages`,
    );
    expect(messagesRes.status).toBe(200);
    const page = (await messagesRes.json()).value as ConversationMessagesPage;
    expect(page.messages).toHaveLength(2);
    expect(page.messages.map(m => m.messageSeq)).toEqual([1, 2]);
    expect(page.messages[1]?.status).toBe("completed");
    expect(
      page.messages[1]?.parts
        .filter(p => p.kind === "text")
        .map(p => p.text)
        .join(""),
    ).toBe("Hello world!");
    expect(
      reopened.services.conversationStore?.getConversation(created.conversationId)?.title,
    ).toBe("修改标题");
    const removed = await reopened.command(changePath, {
      conversationId: created.conversationId,
      action: "delete",
    });
    expect(removed.status).toBe(200);
    expect(existsSync(objectsConvDir)).toBe(false);
    expect(
      reopened.services.conversationStore?.getConversation(created.conversationId),
    ).toBeNull();
  });

  it("does not abort upstream run when client SSE disconnects mid-stream", async () => {
    const dir = await temporaryDirectory();
    let releaseRest!: () => void;
    const restGate = new Promise<void>(resolve => {
      releaseRest = resolve;
    });
    let upstreamAborted = false;

    const graph = await fixture(dir, cipher(), {
      http: {
        fetch: async (url, init) => {
          if (String(url).includes("/models?")) {
            return Response.json({ object: "list", data: [] });
          }
          init?.signal?.addEventListener("abort", () => {
            upstreamAborted = true;
          });
          const stream = new ReadableStream<Uint8Array>({
            async start(controller) {
              controller.enqueue(
                sseEvent({
                  choices: [{ index: 0, delta: { content: "First part. " } }],
                }),
              );
              await restGate;
              controller.enqueue(
                sseEvent({
                  choices: [
                    {
                      index: 0,
                      delta: { content: "Second part after disconnect." },
                      finish_reason: "stop",
                    },
                  ],
                }),
              );
              controller.enqueue(sseEvent("[DONE]"));
              controller.close();
            },
          });
          return new Response(stream, {
            status: 200,
            headers: { "content-type": "text/event-stream; charset=utf-8" },
          });
        },
      },
    });

    const modelCfg = await setupChatModel(graph);
    const conv = { conversationId: "first-send" };
    const rejected = await graph.command(
      "/api/v1/graph-agent/conversations/first-send/messages",
      {
        ...modelCfg,
        createIfMissing: true,
        clientMessageId: "cm-invalid",
        parts: [{ kind: "text", text: "  " }],
      },
    );
    expect(rejected.ok).toBe(false);
    expect(
      graph.services.conversationStore?.getConversation(conv.conversationId),
    ).toBeNull();

    const sent = (
      await (
        await graph.command(
          `/api/v1/graph-agent/conversations/${conv.conversationId}/messages`,
          {
            createIfMissing: true,
            clientMessageId: "cm-disconnect",
            parts: [{ kind: "text", text: "Keep going after I disconnect" }],
            selection: modelCfg.selection,
            expectedSettingsRevision: modelCfg.expectedSettingsRevision,
            expectedBindingRevision: modelCfg.expectedBindingRevision,
          },
        )
      ).json()
    ).value as SendChatMessageResult;

    expect(
      graph.services.conversationStore?.getConversation(conv.conversationId),
    ).toMatchObject({ messageCount: 2, title: "Keep going after I disconnect" });
    // Subscribe and disconnect as soon as the first delta/snapshot arrives.
    const clientAbort = new AbortController();
    const streamRes = await graph.app.request(
      `/api/v1/graph-agent/conversations/${conv.conversationId}/stream`,
      { signal: clientAbort.signal },
    );
    await collectSseEvents(streamRes, evts =>
      evts.some(e => e.data.includes("First part.")),
    );
    clientAbort.abort();

    // Release upstream and wait for server-owned background run to finish.
    releaseRest();
    const finalMsg = await graph.services.singleTurnChat!.waitForRun(sent.runId);
    expect(upstreamAborted).toBe(false);
    expect(finalMsg?.status).toBe("completed");

    const messagesPage = (
      await (
        await graph.app.request(
          `/api/v1/graph-agent/conversations/${conv.conversationId}/messages`,
        )
      ).json()
    ).value as ConversationMessagesPage;
    expect(messagesPage.messages[1]?.status).toBe("completed");
    expect(
      messagesPage.messages[1]?.parts
        .filter(p => p.kind === "text")
        .map(p => p.text)
        .join(""),
    ).toBe("First part. Second part after disconnect.");
  });

  it("handles explicit stop preserving received segments and sealing as cancelled", async () => {
    const dir = await temporaryDirectory();
    let firstSent!: () => void;
    const firstChunkDelivered = new Promise<void>(resolve => {
      firstSent = resolve;
    });

    const graph = await fixture(dir, cipher(), {
      http: {
        fetch: async (url, init) => {
          if (String(url).includes("/models?")) {
            return Response.json({ object: "list", data: [] });
          }
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                sseEvent({
                  choices: [{ index: 0, delta: { content: "Partial before stop" } }],
                }),
              );
              firstSent();
              init?.signal?.addEventListener("abort", () => {
                controller.error(new DOMException("Aborted", "AbortError"));
              });
            },
          });
          return new Response(stream, {
            status: 200,
            headers: { "content-type": "text/event-stream; charset=utf-8" },
          });
        },
      },
    });

    const modelCfg = await setupChatModel(graph);
    const conv = (
      await (
        await graph.app.request("/api/v1/graph-agent/conversations", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: "Stop Test" }),
        })
      ).json()
    ).value as ConversationListItem;

    const sent = (
      await (
        await graph.command(
          `/api/v1/graph-agent/conversations/${conv.conversationId}/messages`,
          {
            clientMessageId: "cm-stop",
            parts: [{ kind: "text", text: "Stream forever" }],
            selection: modelCfg.selection,
            expectedSettingsRevision: modelCfg.expectedSettingsRevision,
            expectedBindingRevision: modelCfg.expectedBindingRevision,
          },
        )
      ).json()
    ).value as SendChatMessageResult;

    const streamAbort = new AbortController();
    const streamRes = await graph.app.request(
      `/api/v1/graph-agent/conversations/${conv.conversationId}/stream`,
      { signal: streamAbort.signal },
    );
    await firstChunkDelivered;

    const finalizedPromise = collectSseEvents(streamRes, evts =>
      evts.some(e => e.data.includes('"type":"message-finalized"')),
    );

    const stopRes = await graph.command(
      `/api/v1/graph-agent/conversations/${conv.conversationId}/runs/${sent.runId}/stop`,
    );
    expect(stopRes.status).toBe(200);
    expect((await stopRes.json()).value).toEqual({ stopped: true });

    await finalizedPromise;
    streamAbort.abort();
    await graph.services.singleTurnChat!.waitForRun(sent.runId);

    const messagesPage = (
      await (
        await graph.app.request(
          `/api/v1/graph-agent/conversations/${conv.conversationId}/messages`,
        )
      ).json()
    ).value as ConversationMessagesPage;
    const assistant = messagesPage.messages[1]!;
    expect(assistant.status).toBe("cancelled");
    expect(
      assistant.parts
        .filter(p => p.kind === "text")
        .map(p => p.text)
        .join(""),
    ).toBe("Partial before stop");
    expect(assistant.parts.some(p => p.kind === "notice" && p.code === "cancelled")).toBe(
      true,
    );
  });

  it("deduplicates duplicate clientMessageId to one model call and rejects concurrent second send with 409", async () => {
    const dir = await temporaryDirectory();
    let releaseUpstream!: () => void;
    const upstreamGate = new Promise<void>(resolve => {
      releaseUpstream = resolve;
    });
    let modelFetchCount = 0;

    const graph = await fixture(dir, cipher(), {
      http: {
        fetch: async url => {
          if (String(url).includes("/models?")) {
            return Response.json({ object: "list", data: [] });
          }
          modelFetchCount += 1;
          await upstreamGate;
          return Response.json({
            choices: [
              {
                index: 0,
                message: { content: "Single call reply" },
                finish_reason: "stop",
              },
            ],
          });
        },
      },
    });

    const modelCfg = await setupChatModel(graph);
    const conv = (
      await (
        await graph.app.request("/api/v1/graph-agent/conversations", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: "Dedupe & Conflict" }),
        })
      ).json()
    ).value as ConversationListItem;

    const payload = {
      clientMessageId: "cm-idempotent-1",
      parts: [{ kind: "text", text: "Once only" }],
      selection: modelCfg.selection,
      expectedSettingsRevision: modelCfg.expectedSettingsRevision,
      expectedBindingRevision: modelCfg.expectedBindingRevision,
    };

    const firstRes = await graph.command(
      `/api/v1/graph-agent/conversations/${conv.conversationId}/messages`,
      payload,
    );
    expect(firstRes.status).toBe(200);
    const first = (await firstRes.json()).value as SendChatMessageResult;

    // Duplicate clientMessageId while active -> deduplicated, NOT 409, NO second model call!
    const dupRes = await graph.command(
      `/api/v1/graph-agent/conversations/${conv.conversationId}/messages`,
      payload,
    );
    expect(dupRes.status).toBe(200);
    const dup = (await dupRes.json()).value as SendChatMessageResult;
    expect(dup.deduplicated).toBe(true);
    expect(dup.runId).toBe(first.runId);
    expect(dup.userMessage.messageId).toBe(first.userMessage.messageId);
    expect(dup.assistantMessage.messageId).toBe(first.assistantMessage.messageId);

    // Concurrent send with DIFFERENT clientMessageId -> 409 Conflict!
    const racingRes = await graph.command(
      `/api/v1/graph-agent/conversations/${conv.conversationId}/messages`,
      {
        ...payload,
        clientMessageId: "cm-racing-2",
        parts: [{ kind: "text", text: "Concurrent message" }],
      },
    );
    expect(racingRes.status).toBe(409);
    const racingBody = await racingRes.json();
    expect(racingBody.ok).toBe(false);
    expect(racingBody.error.code).toBe("conflict");

    releaseUpstream();
    await graph.services.singleTurnChat!.waitForRun(first.runId);
    expect(modelFetchCount).toBe(1);
  });

  it("blocks upstream secret echo via SecretGuard with zero leak in DTO, SSE, SQLite, or archives", async () => {
    const dir = await temporaryDirectory();
    const graph = await fixture(dir, cipher(), {
      http: {
        fetch: async url => {
          if (String(url).includes("/models?")) {
            return Response.json({ object: "list", data: [] });
          }
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                sseEvent({
                  choices: [{ index: 0, delta: { content: "Safe prefix " } }],
                }),
              );
              controller.enqueue(
                sseEvent({
                  choices: [{ index: 0, delta: { content: `LEAK=${fictionalSecret}` } }],
                }),
              );
              controller.close();
            },
          });
          return new Response(stream, {
            status: 200,
            headers: { "content-type": "text/event-stream; charset=utf-8" },
          });
        },
      },
    });

    const modelCfg = await setupChatModel(graph);
    const conv = (
      await (
        await graph.app.request("/api/v1/graph-agent/conversations", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: "SecretGuard E2E" }),
        })
      ).json()
    ).value as ConversationListItem;

    const streamAbort = new AbortController();
    const streamRes = await graph.app.request(
      `/api/v1/graph-agent/conversations/${conv.conversationId}/stream`,
      { signal: streamAbort.signal },
    );
    const ssePromise = collectSseEvents(streamRes, evts =>
      evts.some(e => e.data.includes('"type":"message-finalized"')),
    );

    const sent = (
      await (
        await graph.command(
          `/api/v1/graph-agent/conversations/${conv.conversationId}/messages`,
          {
            clientMessageId: "cm-secret-echo",
            parts: [{ kind: "text", text: "Echo secret" }],
            selection: modelCfg.selection,
            expectedSettingsRevision: modelCfg.expectedSettingsRevision,
            expectedBindingRevision: modelCfg.expectedBindingRevision,
          },
        )
      ).json()
    ).value as SendChatMessageResult;

    const finalMsg = await graph.services.singleTurnChat!.waitForRun(sent.runId);
    const sseEvents = await ssePromise;
    streamAbort.abort();

    expect(finalMsg).not.toBeNull();
    expect(finalMsg!.status).toBe("failed");
    expect(finalMsg!.error?.code).toBe("secret-guard");
    expect(finalMsg!.error?.retryable).toBe(false);
    expect(JSON.stringify(finalMsg)).not.toContain(fictionalSecret);
    expect(JSON.stringify(sseEvents)).not.toContain(fictionalSecret);

    // Check model_call_details: capture state MUST NOT be 'complete'.
    const store = graph.services.conversationStore as SqliteConversationStore;
    const calls = store.listCallDetails(sent.assistantMessage.messageId);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.objectCaptureState).toBe("incomplete");

    // Check every archived object file on disk for zero secret leakage.
    const convObjDir = store.objectStore.conversationDir(conv.conversationId);
    if (existsSync(convObjDir)) {
      for (const file of readdirSync(convObjDir)) {
        const content = readFileSync(path.join(convObjDir, file), "utf8");
        expect(content).not.toContain(fictionalSecret);
      }
    }
  });

  it("records 1 logical call, 2 transport sends, 1 auth refresh, and credential-free request archive on 401 refresh retry", async () => {
    const dir = await temporaryDirectory();
    const store = SqliteConversationStore.openDefault(dir);
    try {
      const initialToken = "oauth-initial-secret-token-e2e-1";
      const refreshedToken = "oauth-refreshed-secret-token-e2e-2";
      const account: Account = {
        id: "acc-oauth-e2e",
        provider: "custom-oauth",
        offeringId: "enterprise",
        authMethod: "oauth",
        stableIdentity: "oauth-e2e-1",
        displayName: "OAuth E2E",
        maskedIdentifier: "o***e",
        enabled: true,
        credentialState: "available",
        publicMetadata: {},
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      };
      const policy: ProviderOfferingModelPolicy = {
        offeringId: "enterprise",
        routeConfig: {
          mode: "fixed",
          allowedProtocols: ["openai-chat"],
          defaults: [
            { protocol: "openai-chat", baseUrl: "https://oauth-e2e.invalid/v1" },
          ],
        },
      };
      const makeEnv = (token: string): CredentialEnvelope => ({
        version: 1,
        accountId: account.id,
        provider: account.provider,
        authMethod: "oauth",
        secrets: { accessToken: token },
        expiresAt: null,
      });
      const route: ModelRoute = resolveModelRoutes(
        account,
        makeEnv(initialToken),
        undefined,
        policy,
      )[0]!;

      const modelsStub: Pick<
        GraphModelService,
        "readChatCall" | "watchCall" | "assertContext"
      > & { getSnapshot: GraphModelService["getSnapshot"] } = {
        assertContext: () => undefined,
        watchCall: () => () => undefined,
        getSnapshot: () =>
          ({
            stamp: { instanceId: "inst-oauth", scope: "graph-agent.models", revision: 1 },
            backend: { contextId: "ctx-oauth", selected: "private", active: "private" },
          }) as unknown as GraphModelSnapshot,
        readChatCall: () =>
          ({
            account,
            entry: {
              fields: {
                contextWindow: { value: 128000 },
                maxOutputTokens: { value: 4096 },
              },
              serverToolCalling: undefined,
            },
            policy,
            facts: { reasoningMode: "none" },
            catalogModels: [],
            localRoute: undefined,
            selection: {
              providerId: account.provider,
              accountId: account.id,
              protocol: "openai-chat" as const,
              modelId: "oauth/model",
            },
            protocol: "openai-chat" as const,
            bindingRevision: route.bindingRevision,
            settingsRevision: "settings-oauth-1",
            modelId: "oauth/model",
            parameters: {
              contextWindow: null,
              maxOutputTokens: null,
              temperature: null,
              topP: null,
              thinkingEnabled: false,
              effort: null,
            },
            reasoningMode: "none" as const,
            validateParameters: () => undefined,
            check: () => undefined,
            source: undefined,
            route: (envelope: CredentialEnvelope) =>
              resolveModelRoutes(account, envelope, undefined, policy)[0]!,
          }) as unknown as ReturnType<GraphModelService["readChatCall"]>,
      };

      let activeToken = initialToken;
      const credentialsStub: Pick<RefreshCoordinator, "withModelCredential"> = {
        async withModelCredential(_acc, operation, beforeRefresh, options) {
          beforeRefresh?.(makeEnv(activeToken));
          try {
            return await operation(makeEnv(activeToken));
          } catch (err) {
            if (
              err instanceof AppError &&
              err.code === "authentication" &&
              options?.retryOn?.(err)
            ) {
              activeToken = refreshedToken;
              return await operation(makeEnv(activeToken));
            }
            throw err;
          }
        },
      };

      let attempt = 0;
      const httpStub: HttpPort = {
        fetch: async (_url, init) => {
          attempt += 1;
          const auth = new Headers(init?.headers).get("authorization");
          if (attempt === 1) {
            expect(auth).toBe("Bearer " + initialToken);
            return new Response(JSON.stringify({ error: { message: "expired" } }), {
              status: 401,
              headers: { "content-type": "application/json" },
            });
          }
          expect(auth).toBe("Bearer " + refreshedToken);
          return Response.json({
            choices: [
              { index: 0, message: { content: "Refreshed OK" }, finish_reason: "stop" },
            ],
            usage: { prompt_tokens: 15, completion_tokens: 5 },
          });
        },
      };

      const chatService = new GraphChatService(
        modelsStub,
        credentialsStub,
        httpStub,
        new CredentialMutationGate(),
      );
      const streamHub = new RunStreamHub({
        snapshotProvider: conversationId => {
          const p = store.listMessages({ conversationId, limit: 200 }, null);
          return {
            messages: p.messages,
            activeRun: null,
            rawRetentionState: p.rawRetentionState,
          };
        },
      });
      const executor = new TranslationExecutor({
        store,
        objectStore: store.objectStore,
        commitQueue: store.commitQueue,
        streamHub,
        proxyInvoker: new NativeProxyInvoker(chatService),
        translators: protocol => protocolRegistry.resolveChatTranslator(protocol),
      });

      const conv = store.createConversation({ title: "OAuth 401 Retry" });
      const turn = store.acceptTurn({
        conversationId: conv.conversationId,
        clientMessageId: "cm-401",
        sender: { kind: "user", userId: "u1" },
        parts: [
          {
            id: "u-1",
            seq: 1,
            kind: "text",
            text: "Test 401 refresh",
            state: "completed",
            startedAt: 1000,
            endedAt: 1000,
          },
        ],
      });

      const prepared = await chatService.prepareChat({
        instanceId: "inst-oauth",
        contextId: "ctx-oauth",
        selection: {
          providerId: account.provider,
          accountId: account.id,
          protocol: "openai-chat",
          modelId: "oauth/model",
        },
        expectedSettingsRevision: "settings-oauth-1",
        expectedBindingRevision: route.bindingRevision,
      });

      const outcome = await executor.executeStep({
        conversationId: conv.conversationId,
        workspaceId: conv.workspaceId,
        messageId: turn.assistantMessage.messageId,
        turnId: turn.turnId,
        stepId: "step-401",
        stepIndex: 0,
        attemptIndex: 1,
        selection: {
          providerId: account.provider,
          accountId: account.id,
          protocol: "openai-chat",
          modelId: "oauth/model",
        },
        expectedSettingsRevision: "settings-oauth-1",
        expectedBindingRevision: route.bindingRevision,
        localTools: [],
        historyMessages: [turn.userMessage],
        commandContext: { instanceId: "inst-oauth", contextId: "ctx-oauth" },
        prepared,
        signal: new AbortController().signal,
      });

      expect(outcome.status).toBe("completed");
      const calls = store.listCallDetails(turn.assistantMessage.messageId);
      expect(calls).toHaveLength(1);
      expect(calls[0]!.transportAttemptCount).toBe(2);
      expect(calls[0]!.authRefreshCount).toBe(1);
      expect(calls[0]!.objectCaptureState).toBe("complete");
      expect(calls[0]!.requestObjectId).toBeTruthy();

      const reqObj = await store.objectStore.readObject(
        conv.conversationId,
        calls[0]!.requestObjectId!,
      );
      const reqText = Buffer.from(reqObj!.data).toString("utf8");
      expect(reqText).not.toContain(initialToken);
      expect(reqText).not.toContain(refreshedToken);
    } finally {
      await store.close();
    }
  });

  it("fails open on startup when default data directory is locked while failing closed with 503 on chat routes, and exposes direct host ports when ready", async () => {
    const dir = await temporaryDirectory();
    const defaultDataDir = defaultUserDataDirectory(dir);
    mkdirSync(defaultDataDir, { recursive: true });
    const releaseLock = acquireUserDataDirectoryLock(defaultDataDir);

    try {
      const lockedGraph = await fixture(dir, cipher());
      // Non-chat routes stay healthy (fail-open startup).
      expect((await lockedGraph.app.request("/api/v1/status")).status).toBe(200);
      expect((await lockedGraph.app.request("/api/v1/providers")).status).toBe(200);
      expect(lockedGraph.services.chatDataDirectory.status).toBe("unavailable");
      expect(lockedGraph.services.conversationStore).toBeNull();

      // Chat endpoints fail closed with 503 and zero raw filesystem path leakage.
      for (const req of [
        lockedGraph.app.request("/api/v1/graph-agent/conversations"),
        lockedGraph.app.request("/api/v1/graph-agent/conversations", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: "Should fail 503" }),
        }),
        lockedGraph.app.request("/api/v1/graph-agent/conversations/conv-1/messages"),
        lockedGraph.app.request("/api/v1/graph-agent/conversations/conv-1/stream"),
      ]) {
        const res = await req;
        expect(res.status).toBe(503);
        const body = await res.json();
        expect(body.ok).toBe(false);
        expect(body.error.code).toBe("service-unavailable");
        expect(body.error.message).toContain("DATA_DIRECTORY_UNAVAILABLE");
        expect(body.error.message).not.toContain(dir);
      }
      await lockedGraph.services.stop();
    } finally {
      releaseLock();
    }

    // Once lock is released, host ports are directly exposed and usable on GraphServices.
    const readyGraph = await fixture(dir, cipher());
    expect(readyGraph.services.chatDataDirectory.status).toBe("ready");
    expect(readyGraph.services.conversationStore).not.toBeNull();
    expect(readyGraph.services.translationExecutor).not.toBeNull();
    expect(readyGraph.services.runStreamHub).not.toBeNull();
    expect(readyGraph.services.singleTurnChat).not.toBeNull();

    const directConv = readyGraph.services.conversationStore!.createConversation({
      title: "Direct Host Port",
    });
    const listPage = readyGraph.services.conversationStore!.listConversations(
      {},
      readyGraph.services.runStreamHub!.listActiveRuns(),
    );
    expect(listPage.items.some(i => i.conversationId === directConv.conversationId)).toBe(
      true,
    );
  });
});
