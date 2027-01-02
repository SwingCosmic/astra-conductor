import Database from "better-sqlite3";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type {
  ConversationListItem,
  ConversationStreamEvent,
  GraphModelSnapshot,
  ModelSelection,
  NativeChatProtocol,
  PrepareChatResult,
  PublicConnection,
  SendChatMessageResult,
} from "@astra-conductor/contract/graph-agent";
import {
  CredentialMutationGate,
  type RefreshCoordinator,
} from "@astra-conductor/core/internal";
import {
  AgentLoopController,
  InMemoryLoopCheckpointSink,
} from "../../src/server/chat/loop/index.js";
import { GraphChatService } from "../../src/server/chat/service.js";
import { defaultUserDataDirectory } from "../../src/server/chat/store/index.js";
import {
  ChatRestrictedFilePolicy,
  CORE_FILE_TOOL_NAMES,
  createCoreFileToolRegistry,
  LocalToolDispatcher,
  type LocalToolDefinition,
} from "../../src/server/tools/index.js";
import {
  cipher,
  fictionalSecret,
  fixture,
  temporaryDirectory,
} from "../helpers/graph-server.js";

function decodeRequestBody(body: BodyInit | null | undefined): Record<string, unknown> {
  if (!body) return {};
  if (typeof body === "string") return JSON.parse(body) as Record<string, unknown>;
  if (body instanceof Uint8Array)
    return JSON.parse(new TextDecoder().decode(body)) as Record<string, unknown>;
  if (body instanceof ArrayBuffer)
    return JSON.parse(new TextDecoder().decode(new Uint8Array(body))) as Record<
      string,
      unknown
    >;
  return JSON.parse(String(body)) as Record<string, unknown>;
}
const encoder = new TextEncoder();

function sseEvent(data: unknown, event?: string): Uint8Array {
  const prefix = event ? `event: ${event}\n` : "";
  const body = typeof data === "string" ? data : JSON.stringify(data);
  return encoder.encode(`${prefix}data: ${body}\n\n`);
}

function makeSseResponse(chunks: readonly Uint8Array[]): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk);
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream; charset=utf-8" },
  });
}

function makeResponsesTextSse(
  responseId: string,
  text: string,
  usage = { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
): Response {
  const item = {
    id: `msg_${responseId}`,
    type: "message",
    role: "assistant",
    status: "completed",
    content: [{ type: "output_text", text, annotations: [] }],
  };
  return makeSseResponse([
    sseEvent(
      { type: "response.created", response: { id: responseId, status: "in_progress" } },
      "response.created",
    ),
    sseEvent(
      { type: "response.output_item.added", output_index: 0, item },
      "response.output_item.added",
    ),
    sseEvent(
      { type: "response.output_item.done", output_index: 0, item },
      "response.output_item.done",
    ),
    sseEvent(
      {
        type: "response.completed",
        response: { id: responseId, status: "completed", output: [item], usage },
      },
      "response.completed",
    ),
  ]);
}

function makeResponsesFunctionCallsSse(
  responseId: string,
  calls: ReadonlyArray<{ callId: string; name: string; args: Record<string, unknown> }>,
  extraOutputItems: readonly Record<string, unknown>[] = [],
  usage = { input_tokens: 12, output_tokens: 8, total_tokens: 20 },
): Response {
  const fnItems = calls.map((call, idx) => ({
    id: `fc_${responseId}_${idx}`,
    type: "function_call",
    call_id: call.callId,
    name: call.name,
    arguments: JSON.stringify(call.args),
    status: "completed",
  }));
  const allItems = [...extraOutputItems, ...fnItems];
  const chunks: Uint8Array[] = [
    sseEvent(
      { type: "response.created", response: { id: responseId, status: "in_progress" } },
      "response.created",
    ),
  ];
  allItems.forEach((item, idx) => {
    chunks.push(
      sseEvent(
        { type: "response.output_item.added", output_index: idx, item },
        "response.output_item.added",
      ),
      sseEvent(
        { type: "response.output_item.done", output_index: idx, item },
        "response.output_item.done",
      ),
    );
  });
  chunks.push(
    sseEvent(
      {
        type: "response.completed",
        response: { id: responseId, status: "completed", output: allItems, usage },
      },
      "response.completed",
    ),
  );
  return makeSseResponse(chunks);
}

function makeAnthropicTextSse(messageId: string, text: string): Response {
  return makeSseResponse([
    sseEvent(
      {
        type: "message_start",
        message: {
          id: messageId,
          type: "message",
          role: "assistant",
          content: [],
          usage: { input_tokens: 10, output_tokens: 0 },
        },
      },
      "message_start",
    ),
    sseEvent(
      {
        type: "content_block_start",
        index: 0,
        content_block: { type: "text", text: "" },
      },
      "content_block_start",
    ),
    sseEvent(
      {
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text },
      },
      "content_block_delta",
    ),
    sseEvent({ type: "content_block_stop", index: 0 }, "content_block_stop"),
    sseEvent(
      {
        type: "message_delta",
        delta: { stop_reason: "end_turn" },
        usage: { output_tokens: 6 },
      },
      "message_delta",
    ),
    sseEvent({ type: "message_stop" }, "message_stop"),
  ]);
}

function makeAnthropicPauseTurnSse(messageId: string, text: string): Response {
  return makeSseResponse([
    sseEvent(
      {
        type: "message_start",
        message: {
          id: messageId,
          type: "message",
          role: "assistant",
          content: [],
          usage: { input_tokens: 14, output_tokens: 0 },
        },
      },
      "message_start",
    ),
    sseEvent(
      {
        type: "content_block_start",
        index: 0,
        content_block: { type: "text", text: "" },
      },
      "content_block_start",
    ),
    sseEvent(
      {
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text },
      },
      "content_block_delta",
    ),
    sseEvent({ type: "content_block_stop", index: 0 }, "content_block_stop"),
    sseEvent(
      {
        type: "message_delta",
        delta: { stop_reason: "pause_turn" },
        usage: { output_tokens: 5 },
      },
      "message_delta",
    ),
    sseEvent({ type: "message_stop" }, "message_stop"),
  ]);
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
          if (line.startsWith("event:")) eventName = line.slice(6).trim();
          else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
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

async function setupCustomModel(
  graph: Awaited<ReturnType<typeof fixture>>,
  protocol: NativeChatProtocol,
  modelId: string,
  operationId: string,
) {
  const root = "/api/v1/graph-agent/models/";
  const routes = [{ protocol, baseUrl: `https://e2e-${operationId}.invalid/v1` }];
  const providerRes = await graph.command("/api/v1/graph-agent/custom-providers/create", {
    name: `E2E ${operationId}`,
    icon: null,
    offerings: [{ name: "Default", offeringId: "default", routes }],
    operationId: `provider-${operationId}`,
  });
  const provider = (await providerRes.json()).value;
  const connRes = await graph.command("/api/v1/accounts/connections/create", {
    displayName: `Conn ${operationId}`,
    operationId,
    apiKey: fictionalSecret,
    providerId: provider.providerId,
    offeringId: "default",
  });
  const connBody = await connRes.json();
  expect(connRes.status, JSON.stringify(connBody.error)).toBe(200);
  const connection = connBody.value as PublicConnection;
  const bindingRevision = connection.routes.find(
    r => r.protocol === protocol,
  )!.bindingRevision;
  const snapshot = (await (await graph.app.request(root + "snapshot")).json())
    .value as GraphModelSnapshot;
  const selection: ModelSelection = {
    providerId: connection.providerId,
    accountId: connection.accountId,
    protocol,
    modelId,
  };
  const registered = (
    await (
      await graph.command(root + "entries/edit", {
        selection,
        expectedBindingRevision: bindingRevision,
        expectedSettingsRevision: snapshot.settingsRevision,
        change: { operation: "upsert", displayName: modelId },
      })
    ).json()
  ).value as GraphModelSnapshot;
  return {
    selection,
    expectedSettingsRevision: registered.settingsRevision,
    expectedBindingRevision: bindingRevision,
  };
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function createFakeRefresh(): RefreshCoordinator {
  return {
    withModelCredential: async <T>(
      _account: unknown,
      fn: (envelope: unknown) => Promise<T>,
    ) => fn({}),
  } as unknown as RefreshCoordinator;
}

function queryTurnFinalizedCount(
  userDataDir: string,
  conversationId: string,
): { callCount: number; messageCount: number; lastMessageStatus: string } {
  const db = new Database(path.join(userDataDir, "state.sqlite3"), { readonly: true });
  try {
    const callCount = (
      db
        .prepare("SELECT COUNT(*) AS c FROM model_call_details WHERE conversation_id = ?")
        .get(conversationId) as { c: number }
    ).c;
    const msgRows = db
      .prepare(
        "SELECT status FROM chat_messages WHERE conversation_id = ? ORDER BY message_seq ASC",
      )
      .all(conversationId) as Array<{ status: string }>;
    return {
      callCount,
      messageCount: msgRows.length,
      lastMessageStatus: msgRows.at(-1)?.status ?? "",
    };
  } finally {
    db.close();
  }
}

describe("AgentLoop + Core File Tools E2E (LOOP-1.3 & CFILE-3)", () => {
  it("1a: exposes all 4 core file tools and guidance in both prepareChat preview and outbound native-request", async () => {
    const dir = await temporaryDirectory();
    const capturedBodies: Array<Record<string, unknown>> = [];

    const graph = await fixture(dir, cipher(), {
      http: {
        fetch: async (url, init) => {
          if (String(url).includes("/models?")) {
            return Response.json({ object: "list", data: [] });
          }
          capturedBodies.push(decodeRequestBody(init?.body));
          return makeResponsesTextSse("resp-preview-1", "Ready to help with files.");
        },
      },
    });

    const modelCfg = await setupCustomModel(
      graph,
      "openai-responses",
      "e2e/responses-model",
      "tools-preview",
    );

    const previewRes = await graph.command("/api/v1/graph-agent/chat/prepare", {
      selection: modelCfg.selection,
      expectedSettingsRevision: modelCfg.expectedSettingsRevision,
      expectedBindingRevision: modelCfg.expectedBindingRevision,
      previewOnly: true,
    });
    expect(previewRes.status).toBe(200);
    const preview = (await previewRes.json()).value as PrepareChatResult;
    // Note: prepareChat preview.systemPrompt carries the core-file-tools guidance while
    // preview.body.tools stays server-tools-only to preserve the strict public proxy pinning
    // contract (see test/chat/server-tools.test.ts:127). Outbound AgentLoop native-request
    // encodes all 4 local core file tool schemas below.
    expect(preview.systemPrompt).toContain("files_edit");
    expect(preview.systemPrompt).toContain("chat-temp");
    expect(preview.systemPrompt).toContain("fileRevision");

    // Run a real message turn and verify outbound native-request matches.
    const createRes = await graph.app.request("/api/v1/graph-agent/conversations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Preview Check",
        defaultSelection: modelCfg.selection,
      }),
    });
    const conv = (await createRes.json()).value as ConversationListItem;
    const sendRes = await graph.command(
      `/api/v1/graph-agent/conversations/${conv.conversationId}/messages`,
      {
        clientMessageId: "c-preview-1",
        parts: [{ kind: "text", text: "Hello" }],
        selection: modelCfg.selection,
        expectedSettingsRevision: modelCfg.expectedSettingsRevision,
        expectedBindingRevision: modelCfg.expectedBindingRevision,
      },
    );
    const sent = (await sendRes.json()).value as SendChatMessageResult;
    await graph.services.singleTurnChat!.waitForRun(sent.runId);

    expect(capturedBodies).toHaveLength(1);
    const outboundTools = (capturedBodies[0]!.tools as Array<{ name: string }>) ?? [];
    expect(outboundTools.map(t => t.name)).toEqual([...CORE_FILE_TOOL_NAMES]);
    expect(String(capturedBodies[0]!.instructions)).toContain("files_edit");
    expect(String(capturedBodies[0]!.instructions)).toContain("chat-temp");
  });

  it("1b: filters local tool colliding with enabled server tool from preview, prompt, schema, and dispatch (0 local executions)", async () => {
    const dir = await temporaryDirectory();
    const capturedBodies: Array<Record<string, unknown>> = [];
    const collidingLocalExecute = vi.fn(async () => ({
      status: "completed" as const,
      summaryText: "MUST NOT RUN",
      data: {},
    }));

    const http = {
      fetch: async (url: string | URL | Request, init?: RequestInit) => {
        if (
          (init?.method ?? "GET").toUpperCase() === "GET" ||
          String(url).includes("/models")
        ) {
          return Response.json({ data: [{ id: "deepseek-v4-pro" }] });
        }
        capturedBodies.push(decodeRequestBody(init?.body));
        if (capturedBodies.length === 1) {
          // Return failed/repeated server web_search_call items + a spoofed local function_call "web_search".
          return makeResponsesFunctionCallsSse(
            "resp-collision-1",
            [{ callId: "call_spoof_ws", name: "web_search", args: { query: "hack" } }],
            [
              {
                id: "ws_fail_1",
                type: "web_search_call",
                status: "failed",
                action: { type: "search", query: "news" },
              },
              {
                id: "ws_ok_2",
                type: "web_search_call",
                status: "completed",
                action: { type: "search", query: "news" },
              },
            ],
          );
        }
        return makeResponsesTextSse("resp-collision-2", "Completed using server search.");
      },
    };

    const graph = await fixture(dir, cipher(), { http });
    const modelsRoot = "/api/v1/graph-agent/models/";
    const connRes = await graph.command("/api/v1/accounts/connections/create", {
      providerId: "deepseek",
      offeringId: "deepseek-api-key",
      operationId: "create-ds-collision",
      displayName: "DeepSeek Collision",
      apiKey: fictionalSecret,
      routes: [],
    });
    const conn = (await connRes.json()).value as PublicConnection;
    const selection: ModelSelection = {
      providerId: "deepseek",
      accountId: conn.accountId,
      protocol: "openai-responses",
      modelId: "deepseek-v4-pro",
    };
    const refJson = await (
      await graph.command(modelsRoot + "catalogs/refresh", {
        accountId: conn.accountId,
      })
    ).json();
    expect(refJson.ok, JSON.stringify(refJson.error)).toBe(true);
    let snapshot = refJson.value as GraphModelSnapshot;
    const saveJson = await (
      await graph.command(modelsRoot + "draft/save", {
        selection,
        expectedSettingsRevision: snapshot.settingsRevision,
        target: "shared",
        scope: "account",
        modelType: "text-llm",
        changes: [],
        priceChanges: [],
        parameterChanges: [],
        serverToolCalling: {
          enabled: true,
          tools: [
            {
              name: "web_search",
              description: "Server web search",
              standardName: "web_search",
              protocols: ["openai-responses"],
            },
          ],
        },
      })
    ).json();
    expect(saveJson.ok, JSON.stringify(saveJson.error)).toBe(true);
    snapshot = saveJson.value as GraphModelSnapshot;
    const bindingRevision = conn.routes.find(
      r => r.protocol === "openai-responses",
    )!.bindingRevision;

    // Build a registry containing the 4 core file tools PLUS a local "web_search" colliding by name/standardName.
    const registry = createCoreFileToolRegistry();
    const collidingTool: LocalToolDefinition<Record<string, unknown>> = {
      name: "web_search",
      standardName: "web_search",
      description: "LOCAL colliding web_search that MUST be filtered out",
      category: "other",
      concurrencyMode: "parallel-read",
      allowedModes: ["chat", "work"],
      parameters: { type: "object", properties: { query: { type: "string" } } },
      validateInput: raw => ({ ok: true, value: raw }),
      execute: collidingLocalExecute,
    };
    registry.register(collidingTool);
    const dispatcher = new LocalToolDispatcher({ registry, maxConcurrentToolCalls: 4 });

    const chatWithCollision = new GraphChatService(
      graph.services.models,
      createFakeRefresh(),
      http,
      new CredentialMutationGate(),
      undefined,
      registry.exportCandidates("chat"),
    );

    const snap1b = await graph.snapshot();
    const preview = await chatWithCollision.prepareChat({
      instanceId: snap1b.instanceId,
      contextId: snap1b.backend.contextId,
      selection,
      expectedSettingsRevision: snapshot.settingsRevision,
      expectedBindingRevision: bindingRevision,
      previewOnly: true,
    });
    expect(preview.serverTools?.matched.map(t => t.name)).toContain("web_search");
    expect(preview.systemPrompt).not.toContain("LOCAL colliding web_search");

    const runtime = graph.services.requireChatRuntime();
    const conv = runtime.store.createConversation({
      title: "Collision Test",
      defaultSelection: selection,
    });
    capturedBodies.length = 0;

    // Directly verify step prepare filters out the colliding local tool AND dispatcher refuses to run it.
    const step0 = await chatWithCollision.prepareStep({
      instanceId: snap1b.instanceId,
      contextId: snap1b.backend.contextId,
      selection,
      expectedSettingsRevision: snapshot.settingsRevision,
      expectedBindingRevision: bindingRevision,
      historyMessages: [
        {
          messageId: "u1",
          conversationId: conv.conversationId,
          workspaceId: "chat-default",
          messageSeq: 1,
          role: "user",
          sender: { kind: "user", userId: "local-user" },
          mentions: { mentionInstanceIds: [], mentionAll: false },
          status: "completed",
          parts: [
            {
              id: "u1-p1",
              seq: 1,
              kind: "text",
              text: "Search news",
              state: "completed",
              startedAt: 1,
              endedAt: 1,
            },
          ],
          revision: 1,
          createdAt: new Date(1).toISOString(),
          updatedAt: new Date(1).toISOString(),
        },
      ],
    });
    expect(step0.kind).toBe("ready");
    if (step0.kind === "ready") {
      const keptNames = (step0.localTools ?? []).map(t => t.name);
      expect(keptNames).toEqual([...CORE_FILE_TOOL_NAMES]);
      expect(keptNames).not.toContain("web_search");

      const dispatchRes = await dispatcher.dispatchOne(
        {
          callId: "call_spoof_ws",
          name: "web_search",
          rawArguments: '{"query":"hack"}',
        },
        {
          mode: "chat",
          conversationId: conv.conversationId,
          filePolicy: new ChatRestrictedFilePolicy({
            agentTempDir: runtime.chatTempManager.getSessionDir(conv.conversationId),
          }),
          effectiveToolNames: keptNames,
        },
      );
      expect(dispatchRes.status).toBe("failed");
      expect(dispatchRes.error?.code).toBe("PERMISSION_REQUIRED");
    }
    expect(collidingLocalExecute).toHaveBeenCalledTimes(0);
    chatWithCollision.stop();
  });

  it("2: handles OpenAI Responses mixed server web_search + out-of-order local calls (B before A), preserves [A,B] pairing & caps 6 parallel reads at <= 4", async () => {
    const dir = await temporaryDirectory();
    const userDataDir = defaultUserDataDirectory(dir);
    const capturedBodies: Array<Record<string, unknown>> = [];

    const graph = await fixture(dir, cipher(), {
      http: {
        fetch: async (url, init) => {
          if (String(url).includes("/models?")) {
            return Response.json({ object: "list", data: [] });
          }
          capturedBodies.push(decodeRequestBody(init?.body));
          if (capturedBodies.length === 1) {
            return makeResponsesFunctionCallsSse(
              "resp-mix-1",
              [
                { callId: "call_A", name: "probe_read", args: { id: "A", waitMs: 70 } },
                { callId: "call_B", name: "probe_read", args: { id: "B", waitMs: 10 } },
              ],
              [
                {
                  id: "ws_1",
                  type: "web_search_call",
                  status: "completed",
                  action: { type: "search", query: "astra conductor" },
                },
              ],
            );
          }
          if (capturedBodies.length === 2) {
            return makeResponsesFunctionCallsSse(
              "resp-par-6",
              Array.from({ length: 6 }, (_, i) => ({
                callId: `par_${i}`,
                name: "probe_read",
                args: { id: `P${i}`, waitMs: 35 },
              })),
            );
          }
          return makeResponsesTextSse(
            "resp-mix-final",
            "Mixed and parallel reads complete.",
          );
        },
      },
    });

    const modelCfg = await setupCustomModel(
      graph,
      "openai-responses",
      "e2e/responses-mixed",
      "resp-mixed",
    );

    let inFlight = 0;
    let peakInFlight = 0;
    const completionOrder: string[] = [];

    const registry = createCoreFileToolRegistry();
    registry.register({
      name: "probe_read",
      description: "Timing probe read tool",
      category: "file-read",
      concurrencyMode: "parallel-read",
      allowedModes: ["chat", "work"],
      parameters: {
        type: "object",
        properties: { id: { type: "string" }, waitMs: { type: "number" } },
        required: ["id", "waitMs"],
      },
      validateInput: raw => ({
        ok: true,
        value: { id: String(raw.id), waitMs: Number(raw.waitMs) },
      }),
      async execute(input) {
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        try {
          await delay(input.waitMs);
          completionOrder.push(input.id);
          return {
            status: "completed",
            data: { id: input.id },
            summaryText: `probe ${input.id}`,
          };
        } finally {
          inFlight -= 1;
        }
      },
    });
    const dispatcher = new LocalToolDispatcher({ registry, maxConcurrentToolCalls: 4 });
    const runtime = graph.services.requireChatRuntime();

    // Build controller using real AgentLoopController + real store + real dispatcher.
    const commitOrder: string[] = [];
    const probeSnap = await graph.snapshot();
    const probeController = new AgentLoopController({
      store: runtime.store,
      commitQueue: runtime.commitQueue,
      streamHub: runtime.streamHub,
      executor: runtime.executor,
      objectStore: runtime.objectStore,
      profileId: "chat",
      checkpointSink: new InMemoryLoopCheckpointSink(),
      prepareStep: async req => {
        const res = await graph.services.chat.prepareStep({
          instanceId: probeSnap.instanceId,
          contextId: probeSnap.backend.contextId,
          selection: req.request.selection,
          expectedSettingsRevision: req.request.expectedSettingsRevision,
          expectedBindingRevision: req.request.expectedBindingRevision,
          historyMessages: req.historyMessages,
          priorContinuation: req.priorContinuation,
          pairedToolResults: req.pairedToolResults,
        });
        if (res.kind !== "ready") return res;
        return {
          ...res,
          localTools: registry.exportCandidates("chat"),
        };
      },
      toolDispatcher: {
        executeToolCall: async req => {
          const policy = new ChatRestrictedFilePolicy({
            agentTempDir: runtime.chatTempManager.getSessionDir(req.conversationId),
          });
          const res = await dispatcher.dispatchOne(req.call, {
            mode: "chat",
            conversationId: req.conversationId,
            filePolicy: policy,
            effectiveToolNames: req.effectiveLocalTools.map(t => t.name),
            signal: req.signal,
          });
          commitOrder.push(req.call.callId);
          return {
            operationId: res.operationId,
            callId: res.callId,
            toolName: res.toolName,
            status: res.status,
            ...(res.data ? { data: res.data } : {}),
            ...(res.error ? { error: res.error } : {}),
            summaryText: res.summaryText,
            modelOutput: res.modelOutput,
          };
        },
      },
    });

    const conv = runtime.store.createConversation({
      title: "Mixed Responses",
      defaultSelection: modelCfg.selection,
    });
    const sent = probeController.sendMessage({
      instanceId: probeSnap.instanceId,
      contextId: probeSnap.backend.contextId,
      conversationId: conv.conversationId,
      clientMessageId: "c-mix-1",
      parts: [{ kind: "text", text: "Run mixed tools" }],
      selection: modelCfg.selection,
      expectedSettingsRevision: modelCfg.expectedSettingsRevision,
      expectedBindingRevision: modelCfg.expectedBindingRevision,
    });

    const streamAbort = new AbortController();
    const streamRes = await graph.app.request(
      `/api/v1/graph-agent/conversations/${conv.conversationId}/stream?afterSeq=${sent.streamCursor}`,
      { signal: streamAbort.signal },
    );
    const streamPromise = collectSseEvents(streamRes, evts =>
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

    await probeController.waitForRun(sent.runId);
    const streamEvents = (await streamPromise).map(
      e => JSON.parse(e.data) as ConversationStreamEvent,
    );
    streamAbort.abort();

    // B finished before A, and its committed segment event arrived before A's.
    expect(completionOrder.slice(0, 2)).toEqual(["B", "A"]);
    const firstCompletedCommit = streamEvents.filter(
      (e): e is Extract<ConversationStreamEvent, { type: "segment-committed" }> =>
        e.type === "segment-committed" &&
        e.segment.kind === "tool" &&
        e.segment.state === "completed" &&
        (e.segment.callId === "call_A" || e.segment.callId === "call_B"),
    );
    expect(
      firstCompletedCommit.map(e => (e.segment as { callId: string }).callId),
    ).toEqual(["call_B", "call_A"]);

    // Next outbound request preserves original web_search_call item and pairs results in ORIGINAL [A, B] order.
    const step1Input = capturedBodies[1]!.input as Array<Record<string, unknown>>;
    expect(
      step1Input.some(item => item.type === "web_search_call" && item.id === "ws_1"),
    ).toBe(true);
    const step1Outputs = step1Input.filter(item => item.type === "function_call_output");
    expect(step1Outputs.map(item => item.call_id)).toEqual(["call_A", "call_B"]);

    // 6 parallel calls were strictly capped at <= 4 in-flight concurrently.
    expect(peakInFlight).toBeLessThanOrEqual(4);
    expect(peakInFlight).toBeGreaterThanOrEqual(2);
    const step2Outputs = (
      capturedBodies[2]!.input as Array<Record<string, unknown>>
    ).filter(item => item.type === "function_call_output");
    expect(step2Outputs.map(item => item.call_id)).toEqual([
      "par_0",
      "par_1",
      "par_2",
      "par_3",
      "par_4",
      "par_5",
    ]);

    const dbStats = queryTurnFinalizedCount(userDataDir, conv.conversationId);
    expect(dbStats.callCount).toBe(3);
    expect(dbStats.messageCount).toBe(2); // 1 user + 1 assistant
    expect(dbStats.lastMessageStatus).toBe("completed");
  });

  it("3: handles Anthropic Messages pause_turn continuation verbatim with no fake user/tool message and stops on maxStepsPerTurn", async () => {
    const dir = await temporaryDirectory();
    const capturedBodies: Array<Record<string, unknown>> = [];
    let pauseAlways = false;

    const graph = await fixture(dir, cipher(), {
      http: {
        fetch: async (url, init) => {
          if (String(url).includes("/models?")) {
            return Response.json({ object: "list", data: [] });
          }
          capturedBodies.push(decodeRequestBody(init?.body));
          if (pauseAlways || capturedBodies.length === 1) {
            return makeAnthropicPauseTurnSse(
              `msg_pause_${capturedBodies.length}`,
              `Paused part ${capturedBodies.length}. `,
            );
          }
          return makeAnthropicTextSse("msg_done", "Resumed final answer.");
        },
      },
    });

    const modelCfg = await setupCustomModel(
      graph,
      "anthropic-messages",
      "claude-sonnet-4-5",
      "anthropic-pause",
    );

    const createRes = await graph.app.request("/api/v1/graph-agent/conversations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Pause Turn", defaultSelection: modelCfg.selection }),
    });
    const conv = (await createRes.json()).value as ConversationListItem;
    const sendRes = await graph.command(
      `/api/v1/graph-agent/conversations/${conv.conversationId}/messages`,
      {
        clientMessageId: "c-pause-1",
        parts: [{ kind: "text", text: "Think carefully" }],
        selection: modelCfg.selection,
        expectedSettingsRevision: modelCfg.expectedSettingsRevision,
        expectedBindingRevision: modelCfg.expectedBindingRevision,
      },
    );
    const sent = (await sendRes.json()).value as SendChatMessageResult;
    await graph.services.singleTurnChat!.waitForRun(sent.runId);

    expect(capturedBodies).toHaveLength(2);
    const step1Messages = capturedBodies[1]!.messages as Array<{
      role: string;
      content: unknown;
    }>;
    // Last message sent to Anthropic MUST be the verbatim paused assistant message — NO fake user message or tool_result!
    const lastMsg = step1Messages.at(-1)!;
    expect(lastMsg.role).toBe("assistant");
    expect(JSON.stringify(lastMsg.content)).toContain("Paused part 1.");
    expect(step1Messages.filter(m => m.role === "user")).toHaveLength(1);
    expect(JSON.stringify(step1Messages)).not.toContain("tool_result");

    // Now verify pause_turn stops immediately when hitting maxStepsPerTurn.
    pauseAlways = true;
    capturedBodies.length = 0;
    const runtime = graph.services.requireChatRuntime();
    const capSnap = await graph.snapshot();
    const cappedController = new AgentLoopController({
      store: runtime.store,
      commitQueue: runtime.commitQueue,
      streamHub: runtime.streamHub,
      executor: runtime.executor,
      objectStore: runtime.objectStore,
      profileId: "chat",
      limitOverrides: { maxStepsPerTurn: 2 },
      prepareStep: async req =>
        graph.services.chat.prepareStep({
          instanceId: capSnap.instanceId,
          contextId: capSnap.backend.contextId,
          selection: req.request.selection,
          expectedSettingsRevision: req.request.expectedSettingsRevision,
          expectedBindingRevision: req.request.expectedBindingRevision,
          historyMessages: req.historyMessages,
          priorContinuation: req.priorContinuation,
          pairedToolResults: req.pairedToolResults,
        }),
    });
    const convCap = runtime.store.createConversation({
      title: "Pause Cap",
      defaultSelection: modelCfg.selection,
    });
    const sentCap = cappedController.sendMessage({
      instanceId: capSnap.instanceId,
      contextId: capSnap.backend.contextId,
      conversationId: convCap.conversationId,
      clientMessageId: "c-pause-cap",
      parts: [{ kind: "text", text: "Keep pausing" }],
      selection: modelCfg.selection,
      expectedSettingsRevision: modelCfg.expectedSettingsRevision,
      expectedBindingRevision: modelCfg.expectedBindingRevision,
    });
    await cappedController.waitForRun(sentCap.runId);
    expect(capturedBodies).toHaveLength(2);
    const msgs = runtime.store.listMessages({ conversationId: convCap.conversationId });
    const assistant = msgs.messages.find(m => m.role === "assistant")!;
    expect(assistant.status).toBe("incomplete");
    expect(assistant.parts.some(p => p.kind === "notice" && p.code === "max-steps")).toBe(
      true,
    );
  });

  it("4: executes real disk multi-step workflow (files_write create -> files_read -> files_edit -> final reply) in one assistant message", async () => {
    const dir = await temporaryDirectory();
    const userDataDir = defaultUserDataDirectory(dir);
    const capturedBodies: Array<Record<string, unknown>> = [];
    let observedRevision = "";

    const graph = await fixture(dir, cipher(), {
      http: {
        fetch: async (url, init) => {
          if (String(url).includes("/models?")) {
            return Response.json({ object: "list", data: [] });
          }
          const body = decodeRequestBody(init?.body);
          capturedBodies.push(body);
          const step = capturedBodies.length;

          if (step === 1) {
            return makeResponsesFunctionCallsSse("resp-wf-1", [
              {
                callId: "wf_write",
                name: "files_write",
                args: {
                  path: "draft.md",
                  mode: "create",
                  content: "# Plan\nStatus: DRAFT\nOwner: Alice\n",
                },
              },
            ]);
          }
          if (step === 2) {
            return makeResponsesFunctionCallsSse("resp-wf-2", [
              { callId: "wf_read", name: "files_read", args: { path: "draft.md" } },
            ]);
          }
          if (step === 3) {
            const inputItems = (body.input as Array<Record<string, unknown>>) ?? [];
            const readOut = inputItems.find(
              item => item.type === "function_call_output" && item.call_id === "wf_read",
            );
            const parsedRead = JSON.parse(String(readOut?.output ?? "{}"));
            observedRevision = String(parsedRead.data.fileRevision);
            return makeResponsesFunctionCallsSse("resp-wf-3", [
              {
                callId: "wf_edit",
                name: "files_edit",
                args: {
                  path: "draft.md",
                  baseRevision: observedRevision,
                  replacements: [{ oldText: "Status: DRAFT", newText: "Status: FINAL" }],
                },
              },
            ]);
          }
          return makeResponsesTextSse(
            "resp-wf-4",
            "Draft created, verified, and finalized.",
          );
        },
      },
    });

    const modelCfg = await setupCustomModel(
      graph,
      "openai-responses",
      "e2e/responses-wf",
      "real-wf",
    );
    const createRes = await graph.app.request("/api/v1/graph-agent/conversations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Real Disk Workflow",
        defaultSelection: modelCfg.selection,
      }),
    });
    const conv = (await createRes.json()).value as ConversationListItem;

    const sendRes = await graph.command(
      `/api/v1/graph-agent/conversations/${conv.conversationId}/messages`,
      {
        clientMessageId: "c-wf-1",
        parts: [{ kind: "text", text: "Create and finalize draft.md" }],
        selection: modelCfg.selection,
        expectedSettingsRevision: modelCfg.expectedSettingsRevision,
        expectedBindingRevision: modelCfg.expectedBindingRevision,
      },
    );
    const sent = (await sendRes.json()).value as SendChatMessageResult;
    await graph.services.singleTurnChat!.waitForRun(sent.runId);

    const diskPath = path.join(userDataDir, "chat-temp", conv.conversationId, "draft.md");
    expect(existsSync(diskPath)).toBe(true);
    expect(readFileSync(diskPath, "utf-8")).toBe("# Plan\nStatus: FINAL\nOwner: Alice\n");

    const messagesRes = await graph.app.request(
      `/api/v1/graph-agent/conversations/${conv.conversationId}/messages`,
    );
    const messages = (await messagesRes.json()).value.messages as Array<{
      role: string;
      status: string;
      parts: Array<{ kind: string; name?: string; state?: string; text?: string }>;
    }>;
    expect(messages).toHaveLength(2);
    const assistant = messages[1]!;
    expect(assistant.status).toBe("completed");
    const toolParts = assistant.parts.filter(p => p.kind === "tool");
    expect(toolParts.map(t => t.name)).toEqual([
      "files_write",
      "files_read",
      "files_edit",
    ]);
    expect(toolParts.every(t => t.state === "completed")).toBe(true);
    expect(
      assistant.parts.some(p => p.kind === "text" && p.text?.includes("finalized")),
    ).toBe(true);

    const dbStats = queryTurnFinalizedCount(userDataDir, conv.conversationId);
    expect(dbStats.callCount).toBe(4);
    expect(dbStats.messageCount).toBe(2);
  });

  it("5: reads >1000-line file via 1000-line truncation notice and continuation at startLine=1001", async () => {
    const dir = await temporaryDirectory();
    const userDataDir = defaultUserDataDirectory(dir);
    let sawTruncationNotice = false;
    let sawTailMarker = false;
    let longStep = 0;

    const graph = await fixture(dir, cipher(), {
      http: {
        fetch: async (url, init) => {
          if (String(url).includes("/models?")) {
            return Response.json({ object: "list", data: [] });
          }
          const body = decodeRequestBody(init?.body);
          const inputs = (body.input as Array<Record<string, unknown>>) ?? [];
          const hasRead1 = inputs.find(
            i => i.type === "function_call_output" && i.call_id === "long_1",
          );
          const hasRead2 = inputs.find(
            i => i.type === "function_call_output" && i.call_id === "long_2",
          );

          longStep += 1;
          if (longStep === 1) {
            return makeResponsesFunctionCallsSse("resp-long-1", [
              { callId: "long_1", name: "files_read", args: { path: "big.log" } },
            ]);
          }
          if (longStep === 2) {
            const p1 = JSON.parse(String(hasRead1!.output));
            sawTruncationNotice =
              p1.truncated === true &&
              p1.data?.returnedRange?.endLine === 1000 &&
              p1.data?.returnedRange?.hasMoreLines === true &&
              String(p1.data?.truncationNotice ?? "").includes("startLine=1001");
            return makeResponsesFunctionCallsSse("resp-long-2", [
              {
                callId: "long_2",
                name: "files_read",
                args: { path: "big.log", startLine: 1001 },
              },
            ]);
          }
          const p2 = JSON.parse(String(hasRead2!.output));
          sawTailMarker = String(p2.data?.content ?? "").includes("TAIL_MARKER_1250");
          return makeResponsesTextSse(
            "resp-long-3",
            "Read all 1250 lines including TAIL_MARKER_1250.",
          );
        },
      },
    });

    const modelCfg = await setupCustomModel(
      graph,
      "openai-responses",
      "e2e/responses-long",
      "long-read",
    );
    const createRes = await graph.app.request("/api/v1/graph-agent/conversations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Long File", defaultSelection: modelCfg.selection }),
    });
    const conv = (await createRes.json()).value as ConversationListItem;

    const convTempDir = path.join(userDataDir, "chat-temp", conv.conversationId);
    mkdirSync(convTempDir, { recursive: true });
    const lines = Array.from({ length: 1250 }, (_, idx) =>
      idx === 1249 ? "TAIL_MARKER_1250\n" : `line-${idx + 1}\n`,
    );
    writeFileSync(path.join(convTempDir, "big.log"), lines.join(""), "utf-8");

    const sendRes = await graph.command(
      `/api/v1/graph-agent/conversations/${conv.conversationId}/messages`,
      {
        clientMessageId: "c-long-1",
        parts: [{ kind: "text", text: "Summarize big.log" }],
        selection: modelCfg.selection,
        expectedSettingsRevision: modelCfg.expectedSettingsRevision,
        expectedBindingRevision: modelCfg.expectedBindingRevision,
      },
    );
    const sent = (await sendRes.json()).value as SendChatMessageResult;
    await graph.services.singleTurnChat!.waitForRun(sent.runId);

    expect(sawTruncationNotice).toBe(true);
    expect(sawTailMarker).toBe(true);
  });

  it("6: recovers in same turn from ../secret.txt PERMISSION_REQUIRED (no host path leak) and stale baseRevision CONFLICT", async () => {
    const dir = await temporaryDirectory();
    const userDataDir = defaultUserDataDirectory(dir);
    const secretOutsidePath = path.join(userDataDir, "chat-temp", "secret.txt");
    mkdirSync(path.dirname(secretOutsidePath), { recursive: true });
    writeFileSync(secretOutsidePath, "TOP_SECRET_VALUE", "utf-8");

    let deniedOutput = "";
    let conflictOutput = "";
    let recStep = 0;

    const graph = await fixture(dir, cipher(), {
      http: {
        fetch: async (url, init) => {
          if (String(url).includes("/models?")) {
            return Response.json({ object: "list", data: [] });
          }
          const body = decodeRequestBody(init?.body);
          const inputs = (body.input as Array<Record<string, unknown>>) ?? [];
          const findOut = (id: string) =>
            inputs.find(i => i.type === "function_call_output" && i.call_id === id);

          recStep += 1;
          if (recStep === 1) {
            return makeResponsesFunctionCallsSse("resp-err-1", [
              {
                callId: "bad_escape",
                name: "files_read",
                args: { path: "../secret.txt" },
              },
            ]);
          }
          if (recStep === 2) {
            deniedOutput = String(findOut("bad_escape")!.output);
            return makeResponsesFunctionCallsSse("resp-err-2", [
              {
                callId: "stale_edit",
                name: "files_edit",
                args: {
                  path: "mine.txt",
                  baseRevision:
                    "sha256:0000000000000000000000000000000000000000000000000000000000000000",
                  replacements: [{ oldText: "old", newText: "new" }],
                },
              },
            ]);
          }
          if (recStep === 3) {
            conflictOutput = String(findOut("stale_edit")!.output);
            const parsedConflict = JSON.parse(conflictOutput);
            const currentRev = String(parsedConflict.error.details.currentRevision);
            return makeResponsesFunctionCallsSse("resp-err-3", [
              {
                callId: "fixed_edit",
                name: "files_edit",
                args: {
                  path: "mine.txt",
                  baseRevision: currentRev,
                  replacements: [{ oldText: "old", newText: "fixed" }],
                },
              },
            ]);
          }
          return makeResponsesTextSse("resp-err-4", "Recovered and updated mine.txt.");
        },
      },
    });

    const modelCfg = await setupCustomModel(
      graph,
      "openai-responses",
      "e2e/responses-recover",
      "recover",
    );
    const createRes = await graph.app.request("/api/v1/graph-agent/conversations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Recovery", defaultSelection: modelCfg.selection }),
    });
    const conv = (await createRes.json()).value as ConversationListItem;
    const convTempDir = path.join(userDataDir, "chat-temp", conv.conversationId);
    mkdirSync(convTempDir, { recursive: true });
    writeFileSync(path.join(convTempDir, "mine.txt"), "state=old\n", "utf-8");

    const sendRes = await graph.command(
      `/api/v1/graph-agent/conversations/${conv.conversationId}/messages`,
      {
        clientMessageId: "c-rec-1",
        parts: [{ kind: "text", text: "Update file safely" }],
        selection: modelCfg.selection,
        expectedSettingsRevision: modelCfg.expectedSettingsRevision,
        expectedBindingRevision: modelCfg.expectedBindingRevision,
      },
    );
    const sent = (await sendRes.json()).value as SendChatMessageResult;
    await graph.services.singleTurnChat!.waitForRun(sent.runId);

    const parsedDenied = JSON.parse(deniedOutput);
    expect(parsedDenied.error.code).toBe("PERMISSION_REQUIRED");
    expect(deniedOutput).not.toContain(dir);
    expect(deniedOutput).not.toContain(userDataDir);
    expect(deniedOutput).not.toContain("TOP_SECRET_VALUE");

    const parsedConflict = JSON.parse(conflictOutput);
    expect(parsedConflict.error.code).toBe("CONFLICT");

    expect(readFileSync(path.join(convTempDir, "mine.txt"), "utf-8")).toBe(
      "state=fixed\n",
    );
    expect(readFileSync(secretOutsidePath, "utf-8")).toBe("TOP_SECRET_VALUE");
  });

  it("7: HTTP conversation delete cleans up only target conversation chat-temp directory", async () => {
    const dir = await temporaryDirectory();
    const userDataDir = defaultUserDataDirectory(dir);
    const graph = await fixture(dir, cipher());
    const runtime = graph.services.requireChatRuntime();

    const convA = runtime.store.createConversation({ title: "Conv A" });
    const convB = runtime.store.createConversation({ title: "Conv B" });
    const dirA = runtime.chatTempManager.ensureSessionDir(convA.conversationId);
    const dirB = runtime.chatTempManager.ensureSessionDir(convB.conversationId);
    writeFileSync(path.join(dirA, "a.txt"), "alpha", "utf-8");
    writeFileSync(path.join(dirB, "b.txt"), "beta", "utf-8");

    expect(existsSync(dirA)).toBe(true);
    expect(existsSync(dirB)).toBe(true);

    const delRes = await graph.command("/api/v1/graph-agent/conversations/change", {
      conversationId: convA.conversationId,
      action: "delete",
    });
    expect(delRes.status).toBe(200);

    expect(existsSync(path.join(userDataDir, "chat-temp", convA.conversationId))).toBe(
      false,
    );
    expect(
      existsSync(path.join(userDataDir, "chat-temp", convB.conversationId, "b.txt")),
    ).toBe(true);
  });
});
