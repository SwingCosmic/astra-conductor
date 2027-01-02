import Database from "better-sqlite3";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  nativeChatPaths,
  prepareChatPath,
  type ConversationListItem,
  type ConversationMessagesPage,
  type GraphModelSnapshot,
  type JsonValue,
  type ModelSelection,
  type SendChatMessageResult,
  type UnifiedChatMessage,
} from "@astra-conductor/contract/graph-agent";
import { AppError, protocolRegistry } from "@astra-conductor/core/internal";
import { AgentLoopController } from "../../src/server/chat/loop/AgentLoopController.js";
import { InMemoryLoopCheckpointSink } from "../../src/server/chat/loop/checkpoint.js";
import type { StepPrepareResult } from "../../src/server/chat/loop/types.js";
import { defaultUserDataDirectory } from "../../src/server/chat/store/index.js";
import { hashPromptText } from "../../src/server/prompts/snapshot.js";
import {
  cipher,
  fictionalSecret,
  fixture,
  relay,
  temporaryDirectory,
} from "../helpers/graph-server.js";

const encoder = new TextEncoder();
const textDecoder = new TextDecoder();

function parseRequestBody(body: BodyInit | null | undefined): Record<string, unknown> {
  if (typeof body === "string") return JSON.parse(body) as Record<string, unknown>;
  if (body instanceof Uint8Array) {
    return JSON.parse(textDecoder.decode(body)) as Record<string, unknown>;
  }
  if (body instanceof ArrayBuffer) {
    return JSON.parse(textDecoder.decode(new Uint8Array(body))) as Record<
      string,
      unknown
    >;
  }
  return {};
}

function sseEvent(data: unknown): Uint8Array {
  return encoder.encode(
    `data: ${typeof data === "string" ? data : JSON.stringify(data)}\n\n`,
  );
}

function makeSseResponse(chunks: readonly unknown[]): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(sseEvent(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream; charset=utf-8" },
  });
}

function makeToolCallChunks(params: {
  id: string;
  callId: string;
  name: string;
  args: Record<string, unknown>;
  preambleText?: string;
  promptTokens?: number;
  completionTokens?: number;
}): unknown[] {
  const chunks: unknown[] = [];
  if (params.preambleText) {
    chunks.push({
      id: params.id,
      choices: [
        {
          index: 0,
          delta: { role: "assistant", content: params.preambleText },
        },
      ],
    });
  }
  chunks.push(
    {
      id: params.id,
      choices: [
        {
          index: 0,
          delta: {
            ...(params.preambleText ? {} : { role: "assistant" }),
            tool_calls: [
              {
                index: 0,
                id: params.callId,
                type: "function",
                function: {
                  name: params.name,
                  arguments: JSON.stringify(params.args),
                },
              },
            ],
          },
        },
      ],
    },
    {
      id: params.id,
      choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
      usage: {
        prompt_tokens: params.promptTokens ?? 20,
        completion_tokens: params.completionTokens ?? 10,
        total_tokens: (params.promptTokens ?? 20) + (params.completionTokens ?? 10),
      },
    },
    "[DONE]",
  );
  return chunks;
}

function makeTextChunks(params: {
  id: string;
  text: string;
  promptTokens?: number;
  completionTokens?: number;
}): unknown[] {
  return [
    {
      id: params.id,
      choices: [
        {
          index: 0,
          delta: { role: "assistant", content: params.text },
        },
      ],
    },
    {
      id: params.id,
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      usage: {
        prompt_tokens: params.promptTokens ?? 30,
        completion_tokens: params.completionTokens ?? 12,
        total_tokens: (params.promptTokens ?? 30) + (params.completionTokens ?? 12),
      },
    },
    "[DONE]",
  ];
}

function extractStablePrefix(systemPrompt: string): string {
  const marker = "\n\n[Environment]";
  const idx = systemPrompt.indexOf(marker);
  expect(idx).toBeGreaterThan(0);
  return systemPrompt.slice(0, idx);
}

interface CallDetailRow {
  call_id: string;
  step_id: string | null;
  attempt_index: number;
  prompt_snapshot_hash: string | null;
  request_object_id: string | null;
  continuation_binding_fingerprint: string | null;
  completed_at: string | null;
}

function readCallDetails(directory: string, messageId: string): CallDetailRow[] {
  const dbPath = path.join(defaultUserDataDirectory(directory), "state.sqlite3");
  const db = new Database(dbPath, { readonly: true });
  try {
    return db
      .prepare(
        `SELECT call_id, step_id, attempt_index, prompt_snapshot_hash, request_object_id,
                continuation_binding_fingerprint, completed_at
           FROM model_call_details
          WHERE message_id = ?
          ORDER BY started_at ASC, attempt_index ASC`,
      )
      .all(messageId) as CallDetailRow[];
  } finally {
    db.close();
  }
}

async function setupModel(
  graph: Awaited<ReturnType<typeof fixture>>,
  options?: { contextWindow?: number; maxOutputTokens?: number },
) {
  const { connection } = await relay(
    graph.command,
    "Joint Test Relay",
    "https://joint-test.invalid/v1",
    "joint-relay",
  );
  const root = "/api/v1/graph-agent/models/";
  const snapshot = (await (await graph.app.request(root + "snapshot")).json())
    .value as GraphModelSnapshot;
  const bindingRevision = connection.routes[0]!.bindingRevision;
  const selection: ModelSelection = {
    providerId: connection.providerId,
    accountId: connection.accountId,
    protocol: "openai-chat",
    modelId: "joint/test-model",
  };
  const registeredRes = await graph.command(root + "entries/edit", {
    selection,
    expectedBindingRevision: bindingRevision,
    expectedSettingsRevision: snapshot.settingsRevision,
    change: {
      operation: "upsert",
      displayName: "Joint Test Model",
    },
  });
  expect(registeredRes.status).toBe(200);
  let latest = (await registeredRes.json()).value as GraphModelSnapshot;

  const overrideChanges: Array<{
    operation: "set";
    field: "contextWindow" | "maxOutputTokens";
    value: number;
  }> = [];
  if (options?.contextWindow !== undefined) {
    overrideChanges.push({
      operation: "set",
      field: "contextWindow",
      value: options.contextWindow,
    });
  }
  if (options?.maxOutputTokens !== undefined) {
    overrideChanges.push({
      operation: "set",
      field: "maxOutputTokens",
      value: options.maxOutputTokens,
    });
  }
  if (overrideChanges.length > 0) {
    const overrideRes = await graph.command(root + "overrides/edit", {
      selection,
      expectedBindingRevision: bindingRevision,
      expectedSettingsRevision: latest.settingsRevision,
      changes: overrideChanges,
      priceChanges: [],
    });
    expect(overrideRes.status).toBe(200);
    latest = (await overrideRes.json()).value as GraphModelSnapshot;
  }

  return {
    connection,
    selection,
    expectedSettingsRevision: latest.settingsRevision,
    expectedBindingRevision: bindingRevision,
  };
}

async function createConversation(
  graph: Awaited<ReturnType<typeof fixture>>,
  title: string,
  selection: ModelSelection,
): Promise<ConversationListItem> {
  const res = await graph.app.request("/api/v1/graph-agent/conversations", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title, defaultSelection: selection }),
  });
  expect(res.status).toBe(200);
  return (await res.json()).value as ConversationListItem;
}

async function sendMessage(
  graph: Awaited<ReturnType<typeof fixture>>,
  conversationId: string,
  clientMessageId: string,
  text: string,
  modelCfg: Awaited<ReturnType<typeof setupModel>>,
): Promise<SendChatMessageResult> {
  const res = await graph.command(
    `/api/v1/graph-agent/conversations/${conversationId}/messages`,
    {
      clientMessageId,
      parts: [{ kind: "text", text }],
      selection: modelCfg.selection,
      expectedSettingsRevision: modelCfg.expectedSettingsRevision,
      expectedBindingRevision: modelCfg.expectedBindingRevision,
    },
  );
  expect(res.status).toBe(200);
  return (await res.json()).value as SendChatMessageResult;
}

async function listMessages(
  graph: Awaited<ReturnType<typeof fixture>>,
  conversationId: string,
): Promise<UnifiedChatMessage[]> {
  const res = await graph.app.request(
    `/api/v1/graph-agent/conversations/${conversationId}/messages`,
  );
  expect(res.status).toBe(200);
  return ((await res.json()).value as ConversationMessagesPage).messages;
}

describe("LOOP-1.2 + PROMPT-1.3 joint acceptance tests", () => {
  it("keeps stablePrefix identical across steps, pairs tool results once, matches prompt_snapshot_hash, and updates one assistant message", async () => {
    const dir = await temporaryDirectory();
    const sentBodies: Array<Record<string, unknown>> = [];
    let stepCall = 0;

    const graph = await fixture(dir, cipher(), {
      http: {
        fetch: async (url, init) => {
          if (String(url).includes("/models?")) {
            return Response.json({ object: "list", data: [] });
          }
          sentBodies.push(parseRequestBody(init?.body));
          stepCall += 1;
          if (stepCall === 1) {
            return makeSseResponse(
              makeToolCallChunks({
                id: "chatcmpl-step-0",
                callId: "call-read-1",
                name: "files_read",
                args: { path: "notes.md" },
                preambleText: "Checking notes.md. ",
                promptTokens: 40,
                completionTokens: 15,
              }),
            );
          }
          return makeSseResponse(
            makeTextChunks({
              id: "chatcmpl-step-1",
              text: "Finished checking notes.md.",
              promptTokens: 60,
              completionTokens: 12,
            }),
          );
        },
      },
    });

    const modelCfg = await setupModel(graph, {
      contextWindow: 64000,
      maxOutputTokens: 2048,
    });
    const conv = await createConversation(graph, "Joint Step Test", modelCfg.selection);

    // Seed a real file inside chat-temp so the real LocalToolDispatcher returns real file content.
    const chatRuntime = graph.services.requireChatRuntime();
    await chatRuntime.chatTempManager.ensureSessionDir(conv.conversationId);
    const { writeFile } = await import("node:fs/promises");
    await writeFile(
      path.join(
        chatRuntime.chatTempManager.getSessionDir(conv.conversationId),
        "notes.md",
      ),
      "Joint test marker content.",
      "utf8",
    );

    const stepResults: StepPrepareResult[] = [];
    const originalPrepareStep = graph.services.chat.prepareStep.bind(graph.services.chat);
    vi.spyOn(graph.services.chat, "prepareStep").mockImplementation(async req => {
      const res = await originalPrepareStep(req);
      stepResults.push(res);
      return res;
    });

    const sent = await sendMessage(
      graph,
      conv.conversationId,
      "client-joint-1",
      "Read notes.md and summarize.",
      modelCfg,
    );
    const finalMessage = await chatRuntime.controller.waitForRun(sent.runId);
    expect(finalMessage?.status).toBe("completed");

    // 1. Exactly 2 upstream calls & 2 ready step preparations.
    expect(sentBodies).toHaveLength(2);
    expect(stepResults).toHaveLength(2);
    const ready0 = stepResults[0]!;
    const ready1 = stepResults[1]!;
    expect(ready0.kind).toBe("ready");
    expect(ready1.kind).toBe("ready");
    if (ready0.kind !== "ready" || ready1.kind !== "ready") return;

    // 2. Inspect archived credential-free native-request objects on disk.
    const calls = readCallDetails(dir, sent.assistantMessage.messageId);
    expect(calls).toHaveLength(2);
    const reqObj0 = await chatRuntime.objectStore.readJsonObject<
      Record<string, JsonValue>
    >(conv.conversationId, calls[0]!.request_object_id!);
    const reqObj1 = await chatRuntime.objectStore.readJsonObject<
      Record<string, JsonValue>
    >(conv.conversationId, calls[1]!.request_object_id!);
    expect(reqObj0).not.toBeNull();
    expect(reqObj1).not.toBeNull();

    const translator = protocolRegistry.resolveChatTranslator("openai-chat");
    const sys0 = translator.extractSystemPrompt(reqObj0!.value);
    const sys1 = translator.extractSystemPrompt(reqObj1!.value);
    expect(extractStablePrefix(sys0)).toBe(extractStablePrefix(sys1));

    // 3. Each call's DB prompt_snapshot_hash matches its own PromptSnapshot hash.
    expect(calls[0]!.prompt_snapshot_hash).toBe(ready0.promptSnapshotHash);
    expect(calls[1]!.prompt_snapshot_hash).toBe(ready1.promptSnapshotHash);
    expect(calls[0]!.prompt_snapshot_hash).toBe(hashPromptText(sys0));
    expect(calls[1]!.prompt_snapshot_hash).toBe(hashPromptText(sys1));
    expect(ready0.promptSnapshotId).not.toBe(ready1.promptSnapshotId);

    // 4. Step 1 carries the paired tool result EXACTLY once and paired with the assistant tool_calls message.
    const step1Messages = reqObj1!.value.messages as Array<Record<string, unknown>>;
    const assistantToolCallIdx = step1Messages.findIndex(
      msg => msg.role === "assistant" && Array.isArray(msg.tool_calls),
    );
    expect(assistantToolCallIdx).toBeGreaterThan(0);
    const toolResultMessages = step1Messages.filter(msg => msg.role === "tool");
    expect(toolResultMessages).toHaveLength(1);
    expect(toolResultMessages[0]!.tool_call_id).toBe("call-read-1");
    expect(String(toolResultMessages[0]!.content)).toContain(
      "Joint test marker content.",
    );
    expect(step1Messages.indexOf(toolResultMessages[0]!)).toBe(assistantToolCallIdx + 1);

    // 5. Only ONE assistant message exists in conversation store.
    const messages = await listMessages(graph, conv.conversationId);
    const assistantMessages = messages.filter(msg => msg.role === "assistant");
    expect(assistantMessages).toHaveLength(1);
    expect(assistantMessages[0]!.messageId).toBe(sent.assistantMessage.messageId);
    const finalText = assistantMessages[0]!.parts
      .filter(part => part.kind === "text")
      .map(part => part.text)
      .join("");
    expect(finalText).toContain("Checking notes.md.");
    expect(finalText).toContain("Finished checking notes.md.");

    // 6. Zero credential leakage across all archived external object files.
    const objectsDir = path.join(
      defaultUserDataDirectory(dir),
      "objects",
      conv.conversationId,
    );
    for (const file of readdirSync(objectsDir)) {
      const content = readFileSync(path.join(objectsDir, file), "utf8");
      expect(content).not.toContain(fictionalSecret);
    }
  });

  it("consumes a distinct fresh one-time prepareId per step and retry, and rejects reuse", async () => {
    const dir = await temporaryDirectory();
    let attemptCount = 0;

    const graph = await fixture(dir, cipher(), {
      http: {
        fetch: async url => {
          if (String(url).includes("/models?")) {
            return Response.json({ object: "list", data: [] });
          }
          attemptCount += 1;
          if (attemptCount === 1) {
            // Retryable stream interruption on step 0 attempt 1 -> triggers step 0 attempt 2.
            const stream = new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(
                  sseEvent({
                    id: "chatcmpl-drop",
                    choices: [{ index: 0, delta: { role: "assistant", content: "Par" } }],
                  }),
                );
                controller.error(new Error("simulated network reset"));
              },
            });
            return new Response(stream, {
              status: 200,
              headers: { "content-type": "text/event-stream; charset=utf-8" },
            });
          }
          if (attemptCount === 2) {
            return makeSseResponse(
              makeToolCallChunks({
                id: "chatcmpl-retry-ok",
                callId: "call-list-1",
                name: "files_list",
                args: { path: "." },
              }),
            );
          }
          return makeSseResponse(
            makeTextChunks({
              id: "chatcmpl-step-1",
              text: "Listed directory after retry.",
            }),
          );
        },
      },
    });

    const modelCfg = await setupModel(graph, {
      contextWindow: 64000,
      maxOutputTokens: 2048,
    });
    const conv = await createConversation(graph, "PrepareId Test", modelCfg.selection);

    const seenPrepareIds: string[] = [];
    const originalPrepareStep = graph.services.chat.prepareStep.bind(graph.services.chat);
    vi.spyOn(graph.services.chat, "prepareStep").mockImplementation(async req => {
      const res = await originalPrepareStep(req);
      if (res.kind === "ready" && res.prepared?.prepareId) {
        seenPrepareIds.push(res.prepared.prepareId);
      }
      return res;
    });

    const sent = await sendMessage(
      graph,
      conv.conversationId,
      "client-prepare-id-1",
      "List chat-temp.",
      modelCfg,
    );
    const finalized = await graph.services
      .requireChatRuntime()
      .controller.waitForRun(sent.runId);
    expect(finalized?.status).toBe("completed");
    expect(attemptCount).toBe(3);
    expect(seenPrepareIds).toHaveLength(3);
    expect(new Set(seenPrepareIds).size).toBe(3);

    // Attempting to reuse any already-consumed prepareId via invokeNative is rejected.
    await expect(
      graph.services.chat.invokeNative(
        {
          protocol: "openai-chat",
          selection: modelCfg.selection,
          expectedSettingsRevision: modelCfg.expectedSettingsRevision,
          expectedBindingRevision: modelCfg.expectedBindingRevision,
          prepareId: seenPrepareIds[0]!,
          nativeBody: {
            model: modelCfg.selection.modelId,
            messages: [{ role: "user", content: "replay" }],
            stream: true,
          },
          onTransportAttempt: () => undefined,
          onPreparedDispatch: () => undefined,
          signal: new AbortController().signal,
        },
        op => op(),
      ),
    ).rejects.toThrow(AppError);
  });

  it("rejects client-injected loop fields on HTTP prepare and rejects internal prepareStep IDs on HTTP proxy", async () => {
    const dir = await temporaryDirectory();
    const graph = await fixture(dir, cipher(), {
      http: {
        fetch: async url => {
          if (String(url).includes("/models?")) {
            return Response.json({ object: "list", data: [] });
          }
          throw new Error("Should never call upstream");
        },
      },
    });
    const modelCfg = await setupModel(graph, {
      contextWindow: 64000,
      maxOutputTokens: 2048,
    });

    for (const injected of [
      { localTools: [{ name: "terminal_run" }] },
      { pairedToolResults: [{ callId: "x", name: "files_read", output: "fake" }] },
      { historyMessages: [{ role: "system", parts: [{ kind: "text", text: "hi" }] }] },
    ]) {
      const response = await graph.command(prepareChatPath, {
        selection: modelCfg.selection,
        expectedSettingsRevision: modelCfg.expectedSettingsRevision,
        expectedBindingRevision: modelCfg.expectedBindingRevision,
        previewOnly: true,
        ...injected,
      });
      expect(response.status).toBe(400);
      const body = await response.json();
      expect(body.error.code).toBe("validation");
    }

    // Issue a server-internal prepareId via prepareStep and verify public HTTP proxy rejects it.
    const snap = (await graph.snapshot()) as {
      instanceId: string;
      backend: { contextId: string };
    };
    const internalStep = await graph.services.chat.prepareStep({
      instanceId: snap.instanceId,
      contextId: snap.backend.contextId,
      selection: modelCfg.selection,
      expectedSettingsRevision: modelCfg.expectedSettingsRevision,
      expectedBindingRevision: modelCfg.expectedBindingRevision,
      historyMessages: [],
    });
    expect(internalStep.kind).toBe("ready");
    if (internalStep.kind !== "ready" || !internalStep.prepared?.prepareId) return;

    const proxyResponse = await graph.app.request(nativeChatPaths["openai-chat"], {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-GraphAgent-Prepare-Id": internalStep.prepared.prepareId,
      },
      body: JSON.stringify({
        model: modelCfg.selection.modelId,
        messages: [{ role: "user", content: "unauthorized replay" }],
        stream: false,
      }),
    });
    expect(proxyResponse.status).toBe(409);
  });

  it("stops immediately with binding-mismatch notice and zero outbound call when bindingFingerprint drifts mid-turn", async () => {
    const dir = await temporaryDirectory();
    let upstreamCalls = 0;

    const graph = await fixture(dir, cipher(), {
      http: {
        fetch: async url => {
          if (String(url).includes("/models?")) {
            return Response.json({ object: "list", data: [] });
          }
          upstreamCalls += 1;
          return makeSseResponse(
            makeToolCallChunks({
              id: "chatcmpl-drift-0",
              callId: "call-drift-1",
              name: "files_list",
              args: { path: "." },
              preambleText: "Starting lookup.",
            }),
          );
        },
      },
    });

    const modelCfg = await setupModel(graph, {
      contextWindow: 64000,
      maxOutputTokens: 2048,
    });
    const conv = await createConversation(
      graph,
      "Binding Drift Test",
      modelCfg.selection,
    );

    let stepCalls = 0;
    const originalPrepareStep = graph.services.chat.prepareStep.bind(graph.services.chat);
    vi.spyOn(graph.services.chat, "prepareStep").mockImplementation(async req => {
      const res = await originalPrepareStep(req);
      stepCalls += 1;
      if (stepCalls === 2 && res.kind === "ready" && res.bindingFingerprint) {
        return {
          ...res,
          bindingFingerprint: {
            ...res.bindingFingerprint,
            bindingRevision: `${res.bindingFingerprint.bindingRevision}-drifted`,
          },
        };
      }
      return res;
    });

    const sent = await sendMessage(
      graph,
      conv.conversationId,
      "client-drift-1",
      "Check directory.",
      modelCfg,
    );
    const finalized = await graph.services
      .requireChatRuntime()
      .controller.waitForRun(sent.runId);
    expect(finalized?.status).toBe("incomplete");
    expect(upstreamCalls).toBe(1);
    expect(stepCalls).toBe(2);

    const notices = finalized!.parts.filter(part => part.kind === "notice");
    expect(notices.some(notice => notice.code === "binding-mismatch")).toBe(true);
    const text = finalized!.parts
      .filter(part => part.kind === "text")
      .map(part => part.text)
      .join("");
    expect(text).toContain("Starting lookup.");
  });

  it("completes same-turn continuation purely from in-memory continuationState even when historical object reads are disabled", async () => {
    const dir = await temporaryDirectory();
    let stepCall = 0;

    const graph = await fixture(dir, cipher(), {
      http: {
        fetch: async url => {
          if (String(url).includes("/models?")) {
            return Response.json({ object: "list", data: [] });
          }
          stepCall += 1;
          if (stepCall === 1) {
            return makeSseResponse(
              makeToolCallChunks({
                id: "chatcmpl-mem-0",
                callId: "call-mem-1",
                name: "files_list",
                args: { path: "." },
              }),
            );
          }
          return makeSseResponse(
            makeTextChunks({
              id: "chatcmpl-mem-1",
              text: "Continued without reading historical objects.",
            }),
          );
        },
      },
    });

    const modelCfg = await setupModel(graph, {
      contextWindow: 64000,
      maxOutputTokens: 2048,
    });
    const conv = await createConversation(
      graph,
      "In-Memory Continuation",
      modelCfg.selection,
    );

    const chatRuntime = graph.services.requireChatRuntime();
    const readObjectSpy = vi
      .spyOn(chatRuntime.objectStore, "readObject")
      .mockRejectedValue(new Error("historical object reads disabled"));
    const readJsonSpy = vi
      .spyOn(chatRuntime.objectStore, "readJsonObject")
      .mockRejectedValue(new Error("historical object reads disabled"));

    const sent = await sendMessage(
      graph,
      conv.conversationId,
      "client-mem-1",
      "List chat-temp.",
      modelCfg,
    );
    const finalized = await chatRuntime.controller.waitForRun(sent.runId);
    expect(finalized?.status).toBe("completed");
    expect(stepCall).toBe(2);
    expect(readObjectSpy).not.toHaveBeenCalled();
    expect(readJsonSpy).not.toHaveBeenCalled();

    const finalText = finalized!.parts
      .filter(part => part.kind === "text")
      .map(part => part.text)
      .join("");
    expect(finalText).toBe("Continued without reading historical objects.");
  });

  it("halts without sending step 1 when essential context exceeds contextWindow, preserving prior content and appending context-insufficient notice", async () => {
    const dir = await temporaryDirectory();
    let upstreamCalls = 0;

    const graph = await fixture(dir, cipher(), {
      http: {
        fetch: async url => {
          if (String(url).includes("/models?")) {
            return Response.json({ object: "list", data: [] });
          }
          upstreamCalls += 1;
          return makeSseResponse(
            makeToolCallChunks({
              id: "chatcmpl-overflow-0",
              callId: "call-big-1",
              name: "files_read",
              args: { path: "big.txt" },
              preambleText: "Before overflow check.",
            }),
          );
        },
      },
    });

    // Small enough valid window (>= 4096) that prompt + schemas + tool result overflow on step 1,
    // while step 0 (prompt + schemas + short user turn) still fits cleanly.
    const modelCfg = await setupModel(graph, {
      contextWindow: 4096,
      maxOutputTokens: 200,
    });

    const snap = (await graph.snapshot()) as {
      instanceId: string;
      backend: { contextId: string };
    };

    // (a) Direct prepareStep with oversized essential turn returns context-insufficient with no prepareId.
    const directOverflow = await graph.services.chat.prepareStep({
      instanceId: snap.instanceId,
      contextId: snap.backend.contextId,
      selection: modelCfg.selection,
      expectedSettingsRevision: modelCfg.expectedSettingsRevision,
      expectedBindingRevision: modelCfg.expectedBindingRevision,
      historyMessages: [
        {
          messageId: "u-huge",
          conversationId: "conv-direct",
          workspaceId: "chat-default",
          messageSeq: 1,
          role: "user",
          sender: { kind: "user", userId: "u" },
          mentions: { mentionInstanceIds: [], mentionAll: false },
          status: "completed",
          parts: [
            {
              id: "t1",
              seq: 1,
              kind: "text",
              text: "X".repeat(20000),
              state: "completed",
              startedAt: 1,
              endedAt: 1,
            },
          ],
          revision: 1,
          createdAt: "2026-04-01T00:00:00.000Z",
          updatedAt: "2026-04-01T00:00:00.000Z",
        },
      ],
    });
    expect(directOverflow.kind).toBe("context-insufficient");
    if (directOverflow.kind !== "context-insufficient") return;
    expect(directOverflow.estimatedTokens).toBeGreaterThan(
      directOverflow.availableTokens!,
    );

    // (b) Mid-turn overflow through real AgentLoopController + GraphChatService.prepareStep.
    const chatRuntime = graph.services.requireChatRuntime();
    const { store, objectStore, commitQueue, streamHub, executor } = chatRuntime;
    const checkpointSink = new InMemoryLoopCheckpointSink();
    const controller = new AgentLoopController({
      store,
      objectStore,
      commitQueue,
      streamHub,
      executor,
      profileId: "chat",
      checkpointSink,
      prepareStep: input =>
        graph.services.chat.prepareStep({
          instanceId: input.request.instanceId,
          contextId: input.request.contextId,
          selection: input.request.selection,
          expectedSettingsRevision: input.request.expectedSettingsRevision,
          expectedBindingRevision: input.request.expectedBindingRevision,
          localToolCandidates: [
            {
              name: "files_read",
              description: "Read file",
              parameters: { type: "object" },
            },
          ],
          historyMessages: input.historyMessages,
          priorContinuation: input.priorContinuation,
          pairedToolResults: input.pairedToolResults,
          isSingleTurnSlice: false,
        }),
      toolDispatcher: {
        async executeToolCall(req) {
          return {
            operationId: "op-big-read",
            callId: req.call.callId,
            toolName: req.call.name,
            status: "completed",
            summaryText: "Read big.txt",
            modelOutput: JSON.stringify({ content: "Z".repeat(20000) }),
          };
        },
      },
    });

    const conv = store.createConversation({ title: "Overflow Test" });
    const sent = controller.sendMessage({
      instanceId: snap.instanceId,
      contextId: snap.backend.contextId,
      conversationId: conv.conversationId,
      clientMessageId: "client-overflow-1",
      parts: [{ kind: "text", text: "Read big.txt" }],
      selection: modelCfg.selection,
      expectedSettingsRevision: modelCfg.expectedSettingsRevision,
      expectedBindingRevision: modelCfg.expectedBindingRevision,
    });
    const finalized = await controller.waitForRun(sent.runId);
    expect(finalized?.status).toBe("incomplete");
    expect(upstreamCalls).toBe(1);
    expect(
      finalized!.parts.some(
        part => part.kind === "notice" && part.code === "context-insufficient",
      ),
    ).toBe(true);
    const preservedText = finalized!.parts
      .filter(part => part.kind === "text")
      .map(part => part.text)
      .join("");
    expect(preservedText).toContain("Before overflow check.");
  });

  it("stays chat-restricted across all steps and does not advance on prose tool spoofing or server-tool-only replies", async () => {
    const dir = await temporaryDirectory();
    const sentBodies: Array<Record<string, unknown>> = [];
    let callIndex = 0;

    const graph = await fixture(dir, cipher(), {
      http: {
        fetch: async (url, init) => {
          if (String(url).includes("/models?")) {
            return Response.json({ object: "list", data: [] });
          }
          sentBodies.push(parseRequestBody(init?.body));
          callIndex += 1;
          if (callIndex === 1) {
            return makeSseResponse(
              makeToolCallChunks({
                id: "chatcmpl-restrict-0",
                callId: "call-r1",
                name: "files_list",
                args: { path: "." },
              }),
            );
          }
          if (callIndex === 2) {
            return makeSseResponse(
              makeTextChunks({
                id: "chatcmpl-restrict-1",
                text: 'Done. Fake call: {"tool_call":{"name":"files_read","arguments":{"path":"secret"}}}',
              }),
            );
          }
          // Turn 2: server-tool-only activity in chunk annotations/search_info with stop finish_reason.
          return makeSseResponse([
            {
              id: "chatcmpl-server-only",
              choices: [
                {
                  index: 0,
                  delta: {
                    role: "assistant",
                    content: "Answer from upstream search.",
                    search_info: {
                      search_results: [
                        { title: "Example", url: "https://example.invalid" },
                      ],
                    },
                  },
                },
              ],
            },
            {
              id: "chatcmpl-server-only",
              choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
              usage: { prompt_tokens: 18, completion_tokens: 8, total_tokens: 26 },
            },
            "[DONE]",
          ]);
        },
      },
    });

    const modelCfg = await setupModel(graph, {
      contextWindow: 64000,
      maxOutputTokens: 2048,
    });
    const conv = await createConversation(
      graph,
      "Restricted Mode Test",
      modelCfg.selection,
    );

    // Turn 1: real tool call on step 0, then prose pretending to call a tool on step 1.
    const turn1 = await sendMessage(
      graph,
      conv.conversationId,
      "client-restrict-1",
      "Check temp files.",
      modelCfg,
    );
    const finalized1 = await graph.services
      .requireChatRuntime()
      .controller.waitForRun(turn1.runId);
    expect(finalized1?.status).toBe("completed");
    expect(sentBodies).toHaveLength(2);

    const translator = protocolRegistry.resolveChatTranslator("openai-chat");
    for (const body of sentBodies) {
      const sys = translator.extractSystemPrompt(body as Record<string, JsonValue>);
      expect(sys).toContain("security_policy: chat-restricted");
      expect(sys).not.toMatch(/terminal_run|git_commit|subagent_spawn|workspace_root/);
      const tools = (body.tools as Array<{ function?: { name?: string } }>) ?? [];
      const toolNames = tools.map(tool => tool.function?.name).filter(Boolean);
      expect(toolNames.sort()).toEqual([
        "files_edit",
        "files_list",
        "files_read",
        "files_write",
      ]);
    }

    // Turn 2: server-tool-only response finishes in a single upstream call.
    const turn2 = await sendMessage(
      graph,
      conv.conversationId,
      "client-restrict-2",
      "Search online.",
      modelCfg,
    );
    const finalized2 = await graph.services
      .requireChatRuntime()
      .controller.waitForRun(turn2.runId);
    expect(finalized2?.status).toBe("completed");
    expect(sentBodies).toHaveLength(3);
  });
});
