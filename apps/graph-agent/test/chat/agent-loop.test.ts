import { createHash, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_CHAT_WORKSPACE_ID,
  type ActiveRunSummary,
  type ConversationListItem,
  type ConversationListPage,
  type ConversationMessagesPage,
  type ConversationStreamEvent,
  type JsonValue,
  type MessageDisplayMeta,
  type ModelSelection,
  type NormalizedUsage,
  type PrepareChatResult,
  type SendChatMessageRequest,
  type ToolMessageSegment,
} from "@astra-conductor/contract/graph-agent";
import { AppError } from "@astra-conductor/core/internal";
import {
  toPublicMessage,
  type AcceptTurnInput,
  type AcceptTurnResult,
  type BindingFingerprint,
  type CommitSegmentInput,
  type CommitSegmentResult,
  type CreateConversationInput,
  type ExternalObjectMeta,
  type FinalizeCallInput,
  type FinalizeCallResult,
  type FinalizeRunInput,
  type FinalizeRunResult,
  type IConversationObjectStore,
  type IConversationStore,
  type IExternalObjectStreamWriter,
  type ITranslationExecutor,
  type ListConversationsQuery,
  type ListMessagesQuery,
  type LocalToolCandidate,
  type PendingLocalToolCall,
  type PersistedChatMessage,
  type PersistedMessageSegment,
  type PersistedToolMessageSegment,
  type StepExecutionInput,
  type StepExecutionOutcome,
  type StoredContinuationState,
  type WriteExternalObjectInput,
} from "../../src/server/chat/ports.js";
import { CommitQueue } from "../../src/server/chat/store/index.js";
import { RunStreamHub, createEmptyUsage } from "../../src/server/chat/stream/index.js";
import {
  AgentLoopController,
  InMemoryLoopCheckpointSink,
  buildLoopStopNotice,
  decideNextLoopAction,
  isMatchingBindingFingerprint,
  resolveLoopPolicy,
  type LoopGuard,
  type LoopPosition,
  type LoopToolDispatchPort,
  type LoopToolDispatchRequest,
  type LoopToolExecutionResult,
  type StepPrepareInput,
  type StepPrepareResult,
} from "../../src/server/chat/loop/index.js";

const encoder = new TextEncoder();
const decoderUtf8 = new TextDecoder("utf-8");

const SAMPLE_SELECTION: ModelSelection = {
  accountId: "acc-1",
  providerId: "anthropic",
  protocol: "anthropic-messages",
  modelId: "claude-sonnet-4",
};

const SAMPLE_BINDING: BindingFingerprint = {
  providerId: "anthropic",
  offeringId: "anthropic-api",
  accountId: "acc-1",
  protocol: "anthropic-messages",
  upstreamModelId: "claude-sonnet-4-20250514",
  bindingRevision: "bind-rev-1",
};

const SAMPLE_DISPLAY_META_BASE: Omit<
  MessageDisplayMeta,
  "responseStartedAt" | "responseDurationMs" | "workSpanDurationsMs"
> = {
  providerId: "anthropic",
  providerDisplayName: "Anthropic",
  offeringId: "anthropic-api",
  accountId: "acc-1",
  accountDisplayName: "Main Account",
  modelId: "claude-sonnet-4",
  modelDisplayName: "Claude Sonnet 4",
  protocol: "anthropic-messages",
  endpointLabel: "Messages",
  thinkingSummary: "enabled",
};

const SAMPLE_LOCAL_TOOLS: readonly LocalToolCandidate[] = [
  { name: "files_list", description: "List files" },
  { name: "files_read", description: "Read file" },
  { name: "files_write", description: "Write file" },
  { name: "files_edit", description: "Edit file" },
];

function makeUsage(
  tokensIn: number,
  tokensOut: number,
  extras?: Partial<NormalizedUsage>,
): NormalizedUsage {
  return {
    tokensIn,
    tokensOut,
    tokensCacheRead: extras?.tokensCacheRead ?? null,
    tokensCacheWrite: extras?.tokensCacheWrite ?? null,
    tokensReasoning: extras?.tokensReasoning ?? null,
    provenance: extras?.provenance ?? "provider",
    ...(extras?.toolUsage ? { toolUsage: extras.toolUsage } : {}),
  };
}

function makeContinuation(
  binding: BindingFingerprint = SAMPLE_BINDING,
  tag = "step-item",
): StoredContinuationState {
  return {
    protocol: binding.protocol,
    bindingFingerprint: { ...binding },
    nativeItems: [{ type: "assistant_turn", tag }],
  };
}

function makeLocalToolSegment(
  call: PendingLocalToolCall,
  seq: number,
  startedAt: number,
  idPrefix = "s0-a1-",
): PersistedToolMessageSegment {
  return {
    id: `${idPrefix}local-tool-${call.callId}`,
    seq,
    kind: "tool",
    origin: "local",
    callId: call.callId,
    name: call.name,
    state: "pending",
    summaryText: "",
    sources: [],
    inputPreview: call.rawArguments,
    startedAt,
  };
}

function makePreparedChat(
  prepareId: string,
  binding: BindingFingerprint = SAMPLE_BINDING,
): PrepareChatResult {
  return {
    prepareId,
    expiresAt: new Date(Date.now() + 300_000).toISOString(),
    instanceId: "inst-1",
    contextId: "ctx-1",
    selection: {
      accountId: binding.accountId,
      providerId: binding.providerId,
      protocol: binding.protocol,
      modelId: SAMPLE_SELECTION.modelId,
    },
    bindingRevision: binding.bindingRevision,
    settingsRevision: "settings-rev-1",
    protocol: binding.protocol,
    method: "POST",
    baseUrl: "https://api.example.test",
    relativePath: "/v1/messages",
    upstreamModelId: binding.upstreamModelId,
    consumedParameters: [],
    effectiveThinking: {
      reasoningMode: "effort",
      thinkingEnabled: true,
      effort: "medium",
    },
    systemPrompt: "System prompt",
    environment: {
      localTime: new Date().toISOString(),
      timeZone: "UTC",
      platform: "win32",
      arch: "x64",
      hostRuntime: "web",
      mode: "chat",
      securityPolicy: "chat-restricted",
      providerId: binding.providerId,
      offeringId: binding.offeringId,
      modelId: SAMPLE_SELECTION.modelId,
      protocol: binding.protocol,
      contextWindow: 200_000,
      maxOutputTokens: 8_192,
    },
    headers: {},
    body: {},
    warnings: [],
  };
}

function makeSendRequest(
  conversationId: string,
  overrides: Partial<SendChatMessageRequest> = {},
): SendChatMessageRequest {
  return {
    conversationId,
    instanceId: "inst-1",
    contextId: "ctx-1",
    clientMessageId: overrides.clientMessageId ?? randomUUID(),
    parts: overrides.parts ?? [{ kind: "text", text: "Hello loop" }],
    selection: overrides.selection ?? SAMPLE_SELECTION,
    expectedSettingsRevision: overrides.expectedSettingsRevision ?? "settings-rev-1",
    expectedBindingRevision:
      overrides.expectedBindingRevision ?? SAMPLE_BINDING.bindingRevision,
    ...overrides,
  };
}

class InMemoryObjectStore implements IConversationObjectStore {
  readonly objects = new Map<string, { meta: ExternalObjectMeta; data: Uint8Array }>();

  private key(conversationId: string, objectId: string): string {
    return `${conversationId}/${objectId}`;
  }

  async writeObject(input: WriteExternalObjectInput): Promise<ExternalObjectMeta> {
    const objectId = input.objectId ?? randomUUID();
    const bytes =
      typeof input.data === "string"
        ? encoder.encode(input.data)
        : new Uint8Array(input.data);
    const meta: ExternalObjectMeta = {
      objectId,
      conversationId: input.conversationId,
      objectType: input.objectType,
      contentType: input.contentType,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      byteLength: bytes.byteLength,
      createdAt: new Date().toISOString(),
    };
    this.objects.set(this.key(input.conversationId, objectId), { meta, data: bytes });
    return meta;
  }

  async writeJsonObject(input: {
    conversationId: string;
    objectType: WriteExternalObjectInput["objectType"];
    value: JsonValue;
    objectId?: string;
  }): Promise<ExternalObjectMeta> {
    return this.writeObject({
      conversationId: input.conversationId,
      objectType: input.objectType,
      contentType: "application/json",
      data: JSON.stringify(input.value),
      objectId: input.objectId,
    });
  }

  openStreamWriter(): IExternalObjectStreamWriter {
    throw new Error("Stream writer not used in loop unit tests");
  }

  async readObject(
    conversationId: string,
    objectId: string,
  ): Promise<{ meta: ExternalObjectMeta; data: Uint8Array } | null> {
    return this.objects.get(this.key(conversationId, objectId)) ?? null;
  }

  async readJsonObject<T = JsonValue>(
    conversationId: string,
    objectId: string,
  ): Promise<{ meta: ExternalObjectMeta; value: T } | null> {
    const found = await this.readObject(conversationId, objectId);
    if (!found) return null;
    return {
      meta: found.meta,
      value: JSON.parse(decoderUtf8.decode(found.data)) as T,
    };
  }

  async deleteConversationObjects(conversationId: string): Promise<number> {
    let count = 0;
    for (const key of [...this.objects.keys()]) {
      if (key.startsWith(`${conversationId}/`)) {
        this.objects.delete(key);
        count += 1;
      }
    }
    return count;
  }
}

class InMemoryConversationStore implements IConversationStore {
  readonly conversations = new Map<string, ConversationListItem>();
  readonly messages = new Map<string, PersistedChatMessage>();
  readonly messagesByConv = new Map<string, string[]>();
  readonly clientMessageIndex = new Map<
    string,
    { userId: string; assistantId: string; turnId: string }
  >();
  readonly segmentCommitLog: Array<{
    expectedRevision: number;
    newRevision: number;
    parts: PersistedMessageSegment[];
  }> = [];
  finalizeRunCalls: FinalizeRunInput[] = [];

  changeConversation(): void {
    throw new Error("Not used");
  }

  createConversation(input: CreateConversationInput = {}): ConversationListItem {
    const conversationId = input.conversationId ?? randomUUID();
    const nowIso = input.nowIso ?? new Date().toISOString();
    const item: ConversationListItem = {
      conversationId,
      workspaceId: input.workspaceId ?? DEFAULT_CHAT_WORKSPACE_ID,
      kind: input.kind ?? "direct",
      purpose: input.purpose ?? "discussion",
      title: input.title ?? "",
      titleSource: input.titleSource ?? "auto",
      messageCount: 0,
      lastMessageSeq: 0,
      lastReadSeq: 0,
      lastMessagePreview: "",
      activityStatus: "idle",
      hasUnread: false,
      unreadCount: 0,
      lastRunStatus: "idle",
      rawRetentionState: "active",
      canUnarchive: false,
      revision: 1,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    this.conversations.set(conversationId, item);
    this.messagesByConv.set(conversationId, []);
    return item;
  }

  getConversation(
    conversationId: string,
    activeRuns?: ReadonlyMap<string, string>,
  ): ConversationListItem | null {
    const conv = this.conversations.get(conversationId);
    if (!conv) return null;
    const activeRunId = activeRuns?.get(conversationId);
    return {
      ...conv,
      ...(activeRunId ? { activeRunId, activityStatus: "running" as const } : {}),
    };
  }

  listConversations(
    query: ListConversationsQuery,
    activeRuns: ReadonlyMap<string, string>,
  ): ConversationListPage {
    const items = [...this.conversations.values()]
      .filter(c => !query.workspaceId || c.workspaceId === query.workspaceId)
      .map(c => this.getConversation(c.conversationId, activeRuns)!);
    return { items, nextCursor: null };
  }

  listMessages(
    query: ListMessagesQuery,
    activeRun?: ActiveRunSummary | null,
  ): ConversationMessagesPage {
    const ids = this.messagesByConv.get(query.conversationId) ?? [];
    const msgs = ids
      .map(id => this.messages.get(id)!)
      .filter(m => query.beforeSeq === undefined || m.messageSeq < query.beforeSeq)
      .map(toPublicMessage);
    const limit = query.limit ?? 100;
    const sliced = msgs.slice(-limit);
    return {
      conversationId: query.conversationId,
      messages: sliced,
      hasMore: msgs.length > sliced.length,
      nextBeforeSeq: sliced.length > 0 ? sliced[0]!.messageSeq : null,
      activeRun: activeRun ?? null,
      rawRetentionState: "active",
    };
  }

  getMessage(messageId: string): PersistedChatMessage | null {
    const msg = this.messages.get(messageId);
    if (!msg) return null;
    return {
      ...msg,
      parts: msg.parts.map(p => ({ ...p })),
      ...(msg.displayMeta ? { displayMeta: { ...msg.displayMeta } } : {}),
      ...(msg.usageSummary ? { usageSummary: { ...msg.usageSummary } } : {}),
    };
  }

  acceptTurn(input: AcceptTurnInput): AcceptTurnResult {
    const conv = this.conversations.get(input.conversationId);
    if (!conv) throw new Error(`Conversation ${input.conversationId} not found`);
    const dedupeKey = `${input.conversationId}:${input.clientMessageId}`;
    const existing = this.clientMessageIndex.get(dedupeKey);
    if (existing) {
      return {
        userMessage: toPublicMessage(this.messages.get(existing.userId)!),
        assistantMessage: toPublicMessage(this.messages.get(existing.assistantId)!),
        turnId: existing.turnId,
        deduplicated: true,
      };
    }
    if (conv.lastRunStatus === "running") {
      throw new AppError("conflict", "会话已有活跃运行");
    }

    const nowIso = input.nowIso ?? new Date().toISOString();
    const turnId = input.turnId ?? randomUUID();
    const userMessageId = input.userMessageId ?? randomUUID();
    const assistantMessageId = input.assistantMessageId ?? randomUUID();
    const userSeq = conv.lastMessageSeq + 1;
    const assistantSeq = conv.lastMessageSeq + 2;

    const userMsg: PersistedChatMessage = {
      messageId: userMessageId,
      conversationId: input.conversationId,
      workspaceId: conv.workspaceId,
      messageSeq: userSeq,
      turnId,
      role: "user",
      sender: input.sender,
      clientMessageId: input.clientMessageId,
      mentions: input.mentions ?? { mentionInstanceIds: [], mentionAll: false },
      status: "completed",
      parts: input.parts.map(p => ({ ...p })),
      revision: 1,
      createdAt: nowIso,
      updatedAt: nowIso,
      completedAt: nowIso,
    };

    const assistantMsg: PersistedChatMessage = {
      messageId: assistantMessageId,
      conversationId: input.conversationId,
      workspaceId: conv.workspaceId,
      messageSeq: assistantSeq,
      turnId,
      role: "assistant",
      sender: { kind: "agent", instanceId: "assistant" },
      mentions: { mentionInstanceIds: [], mentionAll: false },
      status: "pending",
      parts: [],
      revision: 1,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    this.messages.set(userMessageId, userMsg);
    this.messages.set(assistantMessageId, assistantMsg);
    this.messagesByConv
      .get(input.conversationId)!
      .push(userMessageId, assistantMessageId);
    this.clientMessageIndex.set(dedupeKey, {
      userId: userMessageId,
      assistantId: assistantMessageId,
      turnId,
    });
    conv.messageCount += 2;
    conv.lastMessageSeq = assistantSeq;
    conv.lastRunStatus = "running";
    conv.updatedAt = nowIso;

    return {
      userMessage: toPublicMessage(userMsg),
      assistantMessage: toPublicMessage(assistantMsg),
      turnId,
      deduplicated: false,
    };
  }

  commitSegmentSnapshot(input: CommitSegmentInput): CommitSegmentResult {
    const msg = this.messages.get(input.messageId);
    if (!msg) throw new Error(`Message ${input.messageId} not found`);
    if (msg.completedAt) {
      throw new AppError("conflict", "Message is already finalized");
    }
    if (msg.revision !== input.expectedRevision) {
      throw new AppError(
        "conflict",
        `Revision mismatch: expected ${input.expectedRevision}, actual ${msg.revision}`,
      );
    }
    const nextRevision = msg.revision + 1;
    const updated: PersistedChatMessage = {
      ...msg,
      status: input.status ?? msg.status,
      parts: input.parts.map(p => ({ ...p })),
      ...(input.displayMeta ? { displayMeta: { ...input.displayMeta } } : {}),
      ...(input.usageSummary ? { usageSummary: { ...input.usageSummary } } : {}),
      revision: nextRevision,
      updatedAt: input.nowIso ?? new Date().toISOString(),
    };
    this.messages.set(input.messageId, updated);
    this.segmentCommitLog.push({
      expectedRevision: input.expectedRevision,
      newRevision: nextRevision,
      parts: updated.parts.map(p => ({ ...p })),
    });
    return { message: toPublicMessage(updated), revision: nextRevision };
  }

  createCallBaseline(): void {
    // stub
  }

  finalizeCall(input: FinalizeCallInput): FinalizeCallResult {
    return { callId: input.callId, alreadyFinalized: false };
  }

  finalizeRun(input: FinalizeRunInput): FinalizeRunResult {
    const msg = this.messages.get(input.messageId);
    if (!msg) throw new Error(`Message ${input.messageId} not found`);
    if (msg.completedAt) {
      return { message: toPublicMessage(msg), alreadyFinalized: true };
    }
    this.finalizeRunCalls.push({ ...input });
    const completedAt = input.completedAt ?? new Date().toISOString();
    const updated: PersistedChatMessage = {
      ...msg,
      status: input.status,
      parts: input.parts.map(p => ({ ...p })),
      ...(input.displayMeta ? { displayMeta: { ...input.displayMeta } } : {}),
      ...(input.usageSummary ? { usageSummary: { ...input.usageSummary } } : {}),
      ...(input.error ? { error: { ...input.error } } : {}),
      revision: msg.revision + 1,
      updatedAt: completedAt,
      completedAt,
    };
    this.messages.set(input.messageId, updated);
    const conv = this.conversations.get(input.conversationId);
    if (conv) {
      conv.lastRunStatus = input.status;
      conv.updatedAt = completedAt;
    }
    return { message: toPublicMessage(updated), alreadyFinalized: false };
  }

  async close(): Promise<void> {
    // no-op
  }
}

function createRuntimeHarness() {
  const store = new InMemoryConversationStore();
  const objectStore = new InMemoryObjectStore();
  const commitQueue = new CommitQueue();
  const streamHub = new RunStreamHub({
    coalesceWindowMs: 0,
    snapshotProvider: conversationId => {
      const page = store.listMessages({ conversationId, limit: 200 }, null);
      return {
        messages: page.messages,
        activeRun: null,
        rawRetentionState: page.rawRetentionState,
      };
    },
  });
  const checkpointSink = new InMemoryLoopCheckpointSink();
  const conv = store.createConversation({ conversationId: "conv-1" });
  return { store, objectStore, commitQueue, streamHub, checkpointSink, conv };
}

function makeDefaultPosition(overrides: Partial<LoopPosition> = {}): LoopPosition {
  return {
    loopId: "loop-1",
    conversationId: "conv-1",
    workspaceId: DEFAULT_CHAT_WORKSPACE_ID,
    executionEpoch: 1,
    turnId: "turn-1",
    messageId: "msg-1",
    stepId: "step-1",
    stepIndex: 0,
    attemptIndex: 1,
    callId: "call-1",
    ...overrides,
  };
}

function makeOutcome(
  overrides: Partial<StepExecutionOutcome> = {},
): StepExecutionOutcome {
  return {
    callId: "model-call-1",
    messageId: "msg-1",
    status: "completed",
    segments: [],
    persistedSegments: [],
    messageRevision: 1,
    usage: makeUsage(10, 5),
    stopReason: "stop",
    pendingLocalToolCalls: [],
    requiresPauseTurnContinuation: false,
    continuationState: null,
    ...overrides,
  };
}

// --- 1. Policy & Limits ---

describe("resolveLoopPolicy and limit validation", () => {
  it("resolves chat and work defaults with distinct step limits and retry limits", () => {
    const chat = resolveLoopPolicy("chat");
    expect(chat).toEqual({
      profileId: "chat",
      limits: {
        maxStepsPerTurn: 32,
        maxToolCallsPerTurn: 512,
        maxConcurrentToolCalls: 4,
        maxCallAttemptsPerStep: 2,
      },
      allowContinuation: true,
    });

    const work = resolveLoopPolicy("work");
    expect(work).toEqual({
      profileId: "work",
      limits: {
        maxStepsPerTurn: 128,
        maxToolCallsPerTurn: 512,
        maxConcurrentToolCalls: 4,
        maxCallAttemptsPerStep: 3,
      },
      allowContinuation: true,
    });
  });

  it("accepts valid boundary overrides and rejects 0, negative, non-integer, NaN, Infinity, or out-of-range values", () => {
    expect(resolveLoopPolicy("chat", { maxStepsPerTurn: 1 }).limits.maxStepsPerTurn).toBe(
      1,
    );
    expect(
      resolveLoopPolicy("chat", { maxStepsPerTurn: 64 }).limits.maxStepsPerTurn,
    ).toBe(64);
    expect(
      resolveLoopPolicy("work", { maxStepsPerTurn: 256 }).limits.maxStepsPerTurn,
    ).toBe(256);

    const invalidCases: Array<() => unknown> = [
      () => resolveLoopPolicy("chat", { maxStepsPerTurn: 0 }),
      () => resolveLoopPolicy("chat", { maxStepsPerTurn: -1 }),
      () => resolveLoopPolicy("chat", { maxStepsPerTurn: 12.5 }),
      () => resolveLoopPolicy("chat", { maxStepsPerTurn: Number.NaN }),
      () => resolveLoopPolicy("chat", { maxStepsPerTurn: Number.POSITIVE_INFINITY }),
      () => resolveLoopPolicy("chat", { maxStepsPerTurn: 65 }),
      () => resolveLoopPolicy("work", { maxStepsPerTurn: 257 }),
      () => resolveLoopPolicy("chat", { maxToolCallsPerTurn: 0 }),
      () => resolveLoopPolicy("chat", { maxToolCallsPerTurn: Number.POSITIVE_INFINITY }),
      () => resolveLoopPolicy("chat", { maxConcurrentToolCalls: 0 }),
      () => resolveLoopPolicy("chat", { maxCallAttemptsPerStep: 0 }),
      () => resolveLoopPolicy("work", { maxCallAttemptsPerStep: -2 }),
    ];

    for (const invoke of invalidCases) {
      expect(invoke).toThrow(AppError);
    }
  });
});

// --- 2. Decision & Binding Fingerprint ---

describe("isMatchingBindingFingerprint and decideNextLoopAction", () => {
  it("verifies all 6 fields of BindingFingerprint strictly", () => {
    expect(isMatchingBindingFingerprint(SAMPLE_BINDING, { ...SAMPLE_BINDING })).toBe(
      true,
    );
    expect(isMatchingBindingFingerprint(SAMPLE_BINDING, null)).toBe(false);
    expect(isMatchingBindingFingerprint(null, SAMPLE_BINDING)).toBe(false);

    const fields: Array<keyof BindingFingerprint> = [
      "providerId",
      "offeringId",
      "accountId",
      "protocol",
      "upstreamModelId",
      "bindingRevision",
    ];
    for (const field of fields) {
      const mutated: BindingFingerprint = {
        ...SAMPLE_BINDING,
        [field]: field === "protocol" ? "openai-responses" : "changed-value",
      };
      expect(isMatchingBindingFingerprint(SAMPLE_BINDING, mutated)).toBe(false);
    }
  });

  it("enforces priority: cancelled > retryable failure > LoopGuard > normal completion > limits > dispatch/pause", () => {
    const policy = resolveLoopPolicy("chat");
    const pendingCall: PendingLocalToolCall = {
      callId: "tc-1",
      name: "files_read",
      rawArguments: '{"path":"a.txt"}',
    };

    // Priority 1: cancelled beats retryable failure and guards.
    const stopGuard: LoopGuard = {
      id: "test-guard",
      evaluateAfterStep: () => ({ action: "stop", reason: "guard-stopped" }),
    };
    expect(
      decideNextLoopAction({
        policy,
        position: makeDefaultPosition(),
        outcome: makeOutcome({
          status: "failed",
          error: { code: "upstream", message: "503", retryable: true },
        }),
        aborted: true,
        hasLocalSideEffectsInStep: false,
        totalLocalToolCallsDispatched: 0,
        guards: [stopGuard],
      }),
    ).toEqual({ kind: "finish", status: "cancelled", reason: "cancelled" });

    // Priority 2: retryable failure retries ONLY when zero side effects and attemptIndex < cap.
    expect(
      decideNextLoopAction({
        policy,
        position: makeDefaultPosition({ attemptIndex: 1 }),
        outcome: makeOutcome({
          status: "failed",
          stopReason: "error",
          error: { code: "upstream", message: "503", retryable: true },
        }),
        aborted: false,
        hasLocalSideEffectsInStep: false,
        totalLocalToolCallsDispatched: 0,
      }),
    ).toEqual({ kind: "retry-step", nextAttemptIndex: 2 });

    // No retry when local side effects already occurred.
    expect(
      decideNextLoopAction({
        policy,
        position: makeDefaultPosition({ attemptIndex: 1 }),
        outcome: makeOutcome({
          status: "failed",
          stopReason: "error",
          error: { code: "upstream", message: "503", retryable: true },
        }),
        aborted: false,
        hasLocalSideEffectsInStep: true,
        totalLocalToolCallsDispatched: 0,
      }),
    ).toEqual({ kind: "finish", status: "failed", reason: "step-failed" });

    // Exhausted attempts -> max-attempts-reached.
    expect(
      decideNextLoopAction({
        policy,
        position: makeDefaultPosition({ attemptIndex: 2 }),
        outcome: makeOutcome({
          status: "incomplete",
          stopReason: "interrupted",
          error: { code: "stream-interrupted", message: "cut", retryable: true },
        }),
        aborted: false,
        hasLocalSideEffectsInStep: false,
        totalLocalToolCallsDispatched: 0,
      }),
    ).toEqual({ kind: "finish", status: "incomplete", reason: "max-attempts-reached" });

    // Priority 3: LoopGuard stops before pending tools.
    expect(
      decideNextLoopAction({
        policy,
        position: makeDefaultPosition(),
        outcome: makeOutcome({
          pendingLocalToolCalls: [pendingCall],
          continuationState: makeContinuation(),
        }),
        aborted: false,
        hasLocalSideEffectsInStep: false,
        totalLocalToolCallsDispatched: 0,
        guards: [
          {
            id: "custom-guard",
            evaluateAfterStep: () => ({
              action: "stop",
              reason: "guard-stopped",
              noticeText: "Custom guard halt",
            }),
          },
        ],
      }),
    ).toEqual({
      kind: "finish",
      status: "incomplete",
      reason: "guard-stopped",
      noticeText: "Custom guard halt",
    });

    // Priority 4: length and content-filter normal completion.
    expect(
      decideNextLoopAction({
        policy,
        position: makeDefaultPosition(),
        outcome: makeOutcome({ stopReason: "length" }),
        aborted: false,
        hasLocalSideEffectsInStep: false,
        totalLocalToolCallsDispatched: 0,
      }),
    ).toEqual({ kind: "finish", status: "incomplete", reason: "model-length" });

    expect(
      decideNextLoopAction({
        policy,
        position: makeDefaultPosition(),
        outcome: makeOutcome({ stopReason: "content-filter" }),
        aborted: false,
        hasLocalSideEffectsInStep: false,
        totalLocalToolCallsDispatched: 0,
      }),
    ).toEqual({ kind: "finish", status: "incomplete", reason: "content-filter" });

    // Priority 5: step limit checked before tool dispatch.
    expect(
      decideNextLoopAction({
        policy,
        position: makeDefaultPosition({ stepIndex: 31 }),
        outcome: makeOutcome({
          pendingLocalToolCalls: [pendingCall],
          continuationState: makeContinuation(),
        }),
        aborted: false,
        hasLocalSideEffectsInStep: false,
        totalLocalToolCallsDispatched: 0,
      }),
    ).toEqual({ kind: "finish", status: "incomplete", reason: "max-steps-reached" });

    // Priority 5: fallback tool call limit checked before tool dispatch.
    expect(
      decideNextLoopAction({
        policy,
        position: makeDefaultPosition({ stepIndex: 2 }),
        outcome: makeOutcome({
          pendingLocalToolCalls: [pendingCall, { ...pendingCall, callId: "tc-2" }],
          continuationState: makeContinuation(),
        }),
        aborted: false,
        hasLocalSideEffectsInStep: false,
        totalLocalToolCallsDispatched: 511,
      }),
    ).toEqual({ kind: "finish", status: "incomplete", reason: "max-tool-calls-reached" });

    // Priority 5: pause_turn requires valid continuationState.
    expect(
      decideNextLoopAction({
        policy,
        position: makeDefaultPosition({ stepIndex: 0 }),
        outcome: makeOutcome({
          stopReason: "pause-turn",
          requiresPauseTurnContinuation: true,
          continuationState: null,
        }),
        aborted: false,
        hasLocalSideEffectsInStep: false,
        totalLocalToolCallsDispatched: 0,
      }),
    ).toEqual({ kind: "finish", status: "incomplete", reason: "missing-continuation" });

    expect(
      decideNextLoopAction({
        policy,
        position: makeDefaultPosition({ stepIndex: 0 }),
        outcome: makeOutcome({
          stopReason: "pause-turn",
          requiresPauseTurnContinuation: true,
          continuationState: makeContinuation(),
        }),
        aborted: false,
        hasLocalSideEffectsInStep: false,
        totalLocalToolCallsDispatched: 0,
      }),
    ).toEqual({ kind: "continue-pause-turn", nextStepIndex: 1 });
  });

  it("maps terminal stop notices cleanly and emits none on normal completion", () => {
    const policy = resolveLoopPolicy("chat");
    expect(buildLoopStopNotice({ reason: "completed", policy })).toBeNull();
    expect(buildLoopStopNotice({ reason: "max-steps-reached", policy })?.code).toBe(
      "max-steps",
    );
    expect(buildLoopStopNotice({ reason: "max-tool-calls-reached", policy })?.code).toBe(
      "max-tool-calls",
    );
    expect(buildLoopStopNotice({ reason: "context-insufficient", policy })?.code).toBe(
      "context-insufficient",
    );
    expect(buildLoopStopNotice({ reason: "binding-mismatch", policy })?.code).toBe(
      "binding-mismatch",
    );
    expect(buildLoopStopNotice({ reason: "unknown-tool-effect", policy })?.code).toBe(
      "unknown-tool-effect",
    );
    expect(buildLoopStopNotice({ reason: "model-length", policy })?.code).toBe("length");
    expect(buildLoopStopNotice({ reason: "content-filter", policy })?.code).toBe(
      "content-filter",
    );
    expect(buildLoopStopNotice({ reason: "step-interrupted", policy })?.code).toBe(
      "interrupted",
    );
    expect(buildLoopStopNotice({ reason: "cancelled", policy })?.code).toBe("cancelled");
  });
});

// --- 3. Admission, Deduplication, Single-Step, and Concurrency ---

describe("AgentLoopController admission and single-step lifecycle", () => {
  it("rejects empty input with zero executor calls, deduplicates clientMessageId, and blocks concurrent active runs", async () => {
    const { store, commitQueue, streamHub, checkpointSink } = createRuntimeHarness();
    let releaseFirstStep!: () => void;
    const firstStepStarted = new Promise<void>(resolve => {
      releaseFirstStep = resolve;
    });
    let releaseExecution!: () => void;
    const executionGate = new Promise<void>(resolve => {
      releaseExecution = resolve;
    });

    const executedInputs: StepExecutionInput[] = [];
    const executor: ITranslationExecutor = {
      async executeStep(input) {
        executedInputs.push(input);
        releaseFirstStep();
        await executionGate;
        return makeOutcome({
          callId: "call-single-1",
          messageId: input.messageId,
          persistedSegments: [
            {
              id: "s0-a1-txt-1",
              seq: 1,
              kind: "text",
              text: "Done!",
              state: "completed",
              startedAt: 1000,
              endedAt: 2000,
            },
          ],
          usage: makeUsage(40, 20),
        });
      },
    };

    const controller = new AgentLoopController({
      store,
      commitQueue,
      streamHub,
      executor,
      checkpointSink,
    });

    // Empty / whitespace-only inputs are rejected before admission.
    expect(() =>
      controller.sendMessage(makeSendRequest("conv-1", { parts: [] })),
    ).toThrow(AppError);
    expect(() =>
      controller.sendMessage(
        makeSendRequest("conv-1", { parts: [{ kind: "text", text: "   " }] }),
      ),
    ).toThrow(AppError);
    expect(executedInputs).toHaveLength(0);

    // First send starts run.
    const first = controller.sendMessage(
      makeSendRequest("conv-1", { clientMessageId: "cm-1" }),
    );
    expect(first.deduplicated).toBeUndefined();
    await firstStepStarted;

    // Duplicate clientMessageId returns existing identity without launching a second loop.
    const dup = controller.sendMessage(
      makeSendRequest("conv-1", { clientMessageId: "cm-1" }),
    );
    expect(dup.deduplicated).toBe(true);
    expect(dup.runId).toBe(first.runId);
    expect(dup.assistantMessage.messageId).toBe(first.assistantMessage.messageId);
    expect(executedInputs).toHaveLength(1);

    // Concurrent send with a different clientMessageId on the same active conversation is rejected.
    expect(() =>
      controller.sendMessage(makeSendRequest("conv-1", { clientMessageId: "cm-2" })),
    ).toThrow(AppError);

    releaseExecution();
    const finalized = await controller.waitForRun(first.runId);
    expect(finalized?.status).toBe("completed");
    expect(store.finalizeRunCalls).toHaveLength(1);
    expect(finalized?.parts.filter(p => p.kind === "notice")).toHaveLength(0);
    expect(finalized?.usageSummary).toMatchObject({ tokensIn: 40, tokensOut: 20 });
  });
});

// --- 4. Multi-step Tool Roundtrip, Usage Aggregation, and Checkpoints ---

describe("AgentLoopController multi-step execution, usage aggregation, and checkpoints", () => {
  it("executes a 3-step tool loop sharing one turnId/messageId, calls finalizeRun once, aggregates usage without double counting, and records checkpoints", async () => {
    const { store, objectStore, commitQueue, streamHub, checkpointSink } =
      createRuntimeHarness();
    const prepareCalls: StepPrepareInput[] = [];
    const executeCalls: StepExecutionInput[] = [];
    let nowMs = 10_000;

    const toolDispatcher: LoopToolDispatchPort = {
      async executeToolCall(
        req: LoopToolDispatchRequest,
      ): Promise<LoopToolExecutionResult> {
        return {
          operationId: `op-${req.call.callId}`,
          callId: req.call.callId,
          toolName: req.call.name,
          status: "completed",
          data: { ok: true, step: req.stepIndex },
          summaryText: `read ok (${req.call.callId})`,
          outputPreview: `preview-${req.call.callId}`,
          modelOutput: JSON.stringify({ ok: true, call: req.call.callId }),
        };
      },
    };

    const executor: ITranslationExecutor = {
      async executeStep(input) {
        executeCalls.push(input);
        const existingSegs = [...(input.initialSegments ?? [])];
        const nextSeq = existingSegs.reduce((max, s) => Math.max(max, s.seq), 0) + 1;
        nowMs += 1_500;

        if (input.stepIndex === 0) {
          const tc: PendingLocalToolCall = {
            callId: "tool-call-1",
            name: "files_list",
            rawArguments: '{"path":"."}',
          };
          const toolSeg = makeLocalToolSegment(tc, nextSeq, nowMs, "s0-a1-");
          const persistedSegments = [...existingSegs, toolSeg];
          const committed = store.commitSegmentSnapshot({
            conversationId: input.conversationId,
            messageId: input.messageId,
            expectedRevision: input.initialMessageRevision ?? 1,
            parts: persistedSegments,
            status: "streaming",
          });
          return makeOutcome({
            callId: "model-call-step-0",
            messageId: input.messageId,
            persistedSegments,
            messageRevision: committed.revision,
            usage: makeUsage(100, 25, { tokensCacheRead: 10, tokensReasoning: 5 }),
            stopReason: "tool-calls",
            pendingLocalToolCalls: [tc],
            continuationState: makeContinuation(SAMPLE_BINDING, "step-0"),
            displayMeta: { ...SAMPLE_DISPLAY_META_BASE, responseStartedAt: 10_000 },
          });
        }

        if (input.stepIndex === 1) {
          const tc: PendingLocalToolCall = {
            callId: "tool-call-2",
            name: "files_read",
            rawArguments: '{"path":"notes.md"}',
          };
          const toolSeg = makeLocalToolSegment(tc, nextSeq, nowMs, "s1-a1-");
          const persistedSegments = [...existingSegs, toolSeg];
          const committed = store.commitSegmentSnapshot({
            conversationId: input.conversationId,
            messageId: input.messageId,
            expectedRevision: input.initialMessageRevision ?? 1,
            parts: persistedSegments,
            status: "streaming",
          });
          return makeOutcome({
            callId: "model-call-step-1",
            messageId: input.messageId,
            persistedSegments,
            messageRevision: committed.revision,
            usage: makeUsage(200, 50, { tokensCacheRead: 20, tokensReasoning: 15 }),
            stopReason: "tool-calls",
            pendingLocalToolCalls: [tc],
            continuationState: makeContinuation(SAMPLE_BINDING, "step-1"),
          });
        }

        // Step 2: final answer.
        const textSeg: PersistedMessageSegment = {
          id: "s2-a1-text-1",
          seq: nextSeq,
          kind: "text",
          text: "Final synthesized answer.",
          state: "completed",
          startedAt: nowMs,
          endedAt: nowMs + 500,
        };
        const persistedSegments = [...existingSegs, textSeg];
        const committed = store.commitSegmentSnapshot({
          conversationId: input.conversationId,
          messageId: input.messageId,
          expectedRevision: input.initialMessageRevision ?? 1,
          parts: persistedSegments,
          status: "streaming",
        });
        return makeOutcome({
          callId: "model-call-step-2",
          messageId: input.messageId,
          persistedSegments,
          messageRevision: committed.revision,
          usage: makeUsage(300, 75, { tokensCacheRead: 30, tokensReasoning: 20 }),
          stopReason: "stop",
          pendingLocalToolCalls: [],
          continuationState: makeContinuation(SAMPLE_BINDING, "step-2"),
        });
      },
    };

    let prepSeq = 0;
    const controller = new AgentLoopController({
      store,
      objectStore,
      commitQueue,
      streamHub,
      executor,
      toolDispatcher,
      checkpointSink,
      now: () => nowMs,
      prepareStep: async input => {
        prepareCalls.push(input);
        prepSeq += 1;
        return {
          kind: "ready",
          prepared: makePreparedChat(`prep-${prepSeq}`, SAMPLE_BINDING),
          localTools: SAMPLE_LOCAL_TOOLS,
          bindingFingerprint: SAMPLE_BINDING,
          displayMetaBase: SAMPLE_DISPLAY_META_BASE,
          promptSnapshotId: `snap-${prepSeq}`,
          promptSnapshotHash: `hash-${prepSeq}`,
        };
      },
    });

    const sent = controller.sendMessage(makeSendRequest("conv-1"));
    const finalMsg = await controller.waitForRun(sent.runId);

    expect(finalMsg).not.toBeNull();
    expect(finalMsg!.status).toBe("completed");
    expect(finalMsg!.messageId).toBe(sent.assistantMessage.messageId);
    expect(finalMsg!.turnId).toBe(sent.runId);

    // 3 steps executed, each with fresh prepareId, sharing turnId & messageId.
    expect(prepareCalls).toHaveLength(3);
    expect(executeCalls).toHaveLength(3);
    expect(executeCalls.map(c => c.prepared?.prepareId)).toEqual([
      "prep-1",
      "prep-2",
      "prep-3",
    ]);
    expect(executeCalls.map(c => c.stepIndex)).toEqual([0, 1, 2]);
    expect(executeCalls.every(c => c.turnId === sent.runId)).toBe(true);
    expect(
      executeCalls.every(c =>
        c.historyMessages.every(m => m.messageId !== sent.assistantMessage.messageId),
      ),
    ).toBe(true);

    // Paired tool results use tool callId (NOT model callId).
    expect(executeCalls[1]!.pairedToolResults).toEqual([
      {
        callId: "tool-call-1",
        name: "files_list",
        output: JSON.stringify({ ok: true, call: "tool-call-1" }),
      },
    ]);
    expect(executeCalls[2]!.pairedToolResults).toEqual([
      {
        callId: "tool-call-2",
        name: "files_read",
        output: JSON.stringify({ ok: true, call: "tool-call-2" }),
      },
    ]);

    // Finalized ONCE; zero notices; exact summed usage (no double count, no overwrite).
    expect(store.finalizeRunCalls).toHaveLength(1);
    expect(finalMsg!.parts.filter(p => p.kind === "notice")).toHaveLength(0);
    expect(finalMsg!.usageSummary).toMatchObject({
      tokensIn: 600,
      tokensOut: 150,
      tokensCacheRead: 60,
      tokensReasoning: 40,
      provenance: "provider",
    });

    // Both tool segments transitioned to completed and detailObjectId is stripped from public message.
    const toolParts = finalMsg!.parts.filter(p => p.kind === "tool");
    expect(toolParts).toHaveLength(2);
    expect(toolParts.every(p => p.state === "completed")).toBe(true);
    expect(toolParts.every(p => !("detailObjectId" in p))).toBe(true);
    // Persisted store retains detailObjectId on tool segments.
    const storedMsg = store.getMessage(sent.assistantMessage.messageId)!;
    const storedTools = storedMsg.parts.filter(
      (p): p is PersistedToolMessageSegment => p.kind === "tool",
    );
    expect(storedTools.every(p => typeof p.detailObjectId === "string")).toBe(true);

    // Checkpoints recorded at step 0, batch 0, step 1, batch 1, step 2 (5 checkpoints).
    const checkpoints = checkpointSink.listByTurn(sent.runId);
    expect(checkpoints).toHaveLength(5);
    expect(checkpoints[0]!.pendingToolCallIds).toEqual(["tool-call-1"]);
    expect(checkpoints[0]!.lastPromptSnapshotId).toBe("snap-1");
    expect(checkpoints[0]!.lastPromptSnapshotHash).toBe("hash-1");
    expect(checkpoints[1]!.pendingToolCallIds).toEqual([]);
    expect(checkpoints[4]!.stopReason).toBe("completed");
  });
});

// --- 5. Tool Batch Concurrency (4), Out-of-Order Completion, Original-Order Pairing, Filtering ---

describe("Local tool batch concurrency, out-of-order completion, filtering, and pairing", () => {
  it("caps parallel execution at 4, commits out-of-order completions as they finish, strips detailObjectId on stream events, and pairs in original call order", async () => {
    const { store, objectStore, commitQueue, streamHub } = createRuntimeHarness();
    const calls: PendingLocalToolCall[] = [
      { callId: "tc-1", name: "files_read", rawArguments: '{"path":"1.txt"}' },
      { callId: "tc-2", name: "files_read", rawArguments: '{"path":"2.txt"}' },
      { callId: "tc-3", name: "files_read", rawArguments: '{"path":"3.txt"}' },
      { callId: "tc-4", name: "files_read", rawArguments: '{"path":"4.txt"}' },
      { callId: "tc-5", name: "files_read", rawArguments: '{"path":"5.txt"}' },
      { callId: "tc-6", name: "files_read", rawArguments: '{"path":"6.txt"}' },
    ];
    // Make earlier calls slower than later calls to guarantee out-of-order completion.
    const delaysMs: Record<string, number> = {
      "tc-1": 60,
      "tc-2": 10,
      "tc-3": 45,
      "tc-4": 5,
      "tc-5": 15,
      "tc-6": 5,
    };

    let inFlight = 0;
    let peakInFlight = 0;
    const completionOrder: string[] = [];
    const executeInputs: StepExecutionInput[] = [];

    const toolDispatcher: LoopToolDispatchPort = {
      async executeToolCall(req) {
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        try {
          await new Promise(resolve =>
            setTimeout(resolve, delaysMs[req.call.callId] ?? 5),
          );
          completionOrder.push(req.call.callId);
          return {
            operationId: `op-${req.call.callId}`,
            callId: "intentionally-wrong-id-from-stub",
            toolName: req.call.name,
            status: "completed",
            data: { file: req.call.callId },
            summaryText: `done ${req.call.callId}`,
            outputPreview: `out ${req.call.callId}`,
            modelOutput: JSON.stringify({ file: req.call.callId }),
          };
        } finally {
          inFlight -= 1;
        }
      },
    };

    const executor: ITranslationExecutor = {
      async executeStep(input) {
        executeInputs.push(input);
        if (input.stepIndex === 0) {
          const segs = calls.map((c, idx) => makeLocalToolSegment(c, idx + 1, 1000));
          const committed = store.commitSegmentSnapshot({
            conversationId: input.conversationId,
            messageId: input.messageId,
            expectedRevision: input.initialMessageRevision ?? 1,
            parts: segs,
            status: "streaming",
          });
          return makeOutcome({
            callId: "model-call-NOT-TOOL-ID",
            messageId: input.messageId,
            persistedSegments: segs,
            messageRevision: committed.revision,
            stopReason: "tool-calls",
            pendingLocalToolCalls: calls,
            continuationState: makeContinuation(),
          });
        }
        return makeOutcome({
          callId: "model-call-final",
          messageId: input.messageId,
          persistedSegments: input.initialSegments,
          messageRevision: input.initialMessageRevision,
          stopReason: "stop",
        });
      },
    };

    const controller = new AgentLoopController({
      store,
      objectStore,
      commitQueue,
      streamHub,
      executor,
      toolDispatcher,
      prepareStep: async () => ({
        kind: "ready",
        localTools: SAMPLE_LOCAL_TOOLS,
        bindingFingerprint: SAMPLE_BINDING,
      }),
    });

    const sent = controller.sendMessage(makeSendRequest("conv-1"));
    const finalMsg = await controller.waitForRun(sent.runId);

    expect(finalMsg?.status).toBe("completed");
    // Bounded concurrency strictly <= 4, and actually utilized parallelism (> 1).
    expect(peakInFlight).toBeLessThanOrEqual(4);
    expect(peakInFlight).toBeGreaterThan(1);
    // Out-of-order completion occurred (tc-4/tc-2 finished before tc-1).
    expect(completionOrder.indexOf("tc-2")).toBeLessThan(completionOrder.indexOf("tc-1"));
    expect(completionOrder.indexOf("tc-4")).toBeLessThan(completionOrder.indexOf("tc-1"));

    // Paired results are strictly in ORIGINAL PendingLocalToolCall order, keyed by call.callId!
    const step1Paired = executeInputs[1]!.pairedToolResults!;
    expect(step1Paired.map(r => r.callId)).toEqual([
      "tc-1",
      "tc-2",
      "tc-3",
      "tc-4",
      "tc-5",
      "tc-6",
    ]);
    expect(step1Paired.every(r => r.callId !== "model-call-NOT-TOOL-ID")).toBe(true);

    // Buffered SSE events never leak internal detailObjectId.
    const buffered = streamHub.getBufferedEventsSince("conv-1", 0) ?? [];
    const committedToolEvents = buffered.filter(
      (e): e is Extract<ConversationStreamEvent, { type: "segment-committed" }> =>
        e.type === "segment-committed" && e.segment.kind === "tool",
    );
    expect(committedToolEvents).toHaveLength(6);
    for (const ev of committedToolEvents) {
      expect("detailObjectId" in ev.segment).toBe(false);
    }
  });

  it("filters unauthorized tools and malformed JSON arguments before dispatch without aborting sibling valid calls", async () => {
    const { store, commitQueue, streamHub } = createRuntimeHarness();
    const dispatchedCallIds: string[] = [];
    const executeInputs: StepExecutionInput[] = [];

    const toolDispatcher: LoopToolDispatchPort = {
      async executeToolCall(req) {
        dispatchedCallIds.push(req.call.callId);
        return {
          operationId: `op-${req.call.callId}`,
          callId: req.call.callId,
          toolName: req.call.name,
          status: "completed",
          summaryText: "ok",
          modelOutput: '{"ok":true}',
        };
      },
    };

    const batchCalls: PendingLocalToolCall[] = [
      { callId: "unauth-1", name: "terminal_run", rawArguments: '{"cmd":"ls"}' },
      { callId: "bad-json-2", name: "files_read", rawArguments: '{"path":' },
      { callId: "valid-3", name: "files_read", rawArguments: '{"path":"ok.txt"}' },
    ];

    const executor: ITranslationExecutor = {
      async executeStep(input) {
        executeInputs.push(input);
        if (input.stepIndex === 0) {
          const segs = batchCalls.map((c, idx) => makeLocalToolSegment(c, idx + 1, 1000));
          return makeOutcome({
            messageId: input.messageId,
            persistedSegments: segs,
            messageRevision: input.initialMessageRevision,
            stopReason: "tool-calls",
            pendingLocalToolCalls: batchCalls,
            continuationState: makeContinuation(),
          });
        }
        return makeOutcome({
          messageId: input.messageId,
          persistedSegments: input.initialSegments,
          messageRevision: input.initialMessageRevision,
          stopReason: "stop",
        });
      },
    };

    const controller = new AgentLoopController({
      store,
      commitQueue,
      streamHub,
      executor,
      toolDispatcher,
      prepareStep: async () => ({
        kind: "ready",
        localTools: [{ name: "files_read" }],
        bindingFingerprint: SAMPLE_BINDING,
      }),
    });

    const sent = controller.sendMessage(makeSendRequest("conv-1"));
    const finalMsg = await controller.waitForRun(sent.runId);
    expect(finalMsg?.status).toBe("completed");
    expect(dispatchedCallIds).toEqual(["valid-3"]);

    const paired = executeInputs[1]!.pairedToolResults!;
    expect(paired.map(p => p.callId)).toEqual(["unauth-1", "bad-json-2", "valid-3"]);
    expect(paired[0]!.isError).toBe(true);
    expect(JSON.parse(paired[0]!.output).error.code).toBe("PERMISSION_REQUIRED");
    expect(paired[1]!.isError).toBe(true);
    expect(JSON.parse(paired[1]!.output).error.code).toBe("INVALID_ARGUMENT");
    expect(paired[2]!.isError).toBeUndefined();
  });

  it("retains all tool detailObjectIds in persisted DB snapshots when objectStore writes settle asynchronously out-of-order", async () => {
    const { store, objectStore, commitQueue, streamHub } = createRuntimeHarness();

    // Wrap objectStore.writeJsonObject so the first queued write resolves SLOWER than the second.
    let writeCounter = 0;
    const delayedObjectStore: IConversationObjectStore = {
      writeObject: input => objectStore.writeObject(input),
      openStreamWriter: () => objectStore.openStreamWriter(),
      readObject: (c, id) => objectStore.readObject(c, id),
      readJsonObject: (c, id) => objectStore.readJsonObject(c, id),
      deleteConversationObjects: c => objectStore.deleteConversationObjects(c),
      async writeJsonObject(input) {
        writeCounter += 1;
        const delayMs = writeCounter === 1 ? 45 : 5;
        await new Promise(resolve => setTimeout(resolve, delayMs));
        return objectStore.writeJsonObject(input);
      },
    };

    const calls: PendingLocalToolCall[] = [
      { callId: "async-a", name: "files_read", rawArguments: '{"path":"a.txt"}' },
      { callId: "async-b", name: "files_read", rawArguments: '{"path":"b.txt"}' },
    ];

    const toolDispatcher: LoopToolDispatchPort = {
      async executeToolCall(req) {
        // Both calls finish nearly immediately, well before commit #1's 45ms writeJsonObject resolves.
        await new Promise(resolve =>
          setTimeout(resolve, req.call.callId === "async-b" ? 1 : 3),
        );
        return {
          operationId: `op-${req.call.callId}`,
          callId: req.call.callId,
          toolName: req.call.name,
          status: "completed",
          data: { id: req.call.callId },
          summaryText: `ok ${req.call.callId}`,
          modelOutput: JSON.stringify({ id: req.call.callId }),
        };
      },
    };

    const executor: ITranslationExecutor = {
      async executeStep(input) {
        if (input.stepIndex === 0) {
          const segs = calls.map((c, idx) => makeLocalToolSegment(c, idx + 1, 1000));
          const committed = store.commitSegmentSnapshot({
            conversationId: input.conversationId,
            messageId: input.messageId,
            expectedRevision: input.initialMessageRevision ?? 1,
            parts: segs,
            status: "streaming",
          });
          return makeOutcome({
            messageId: input.messageId,
            persistedSegments: segs,
            messageRevision: committed.revision,
            stopReason: "tool-calls",
            pendingLocalToolCalls: calls,
            continuationState: makeContinuation(),
          });
        }
        return makeOutcome({
          messageId: input.messageId,
          persistedSegments: input.initialSegments,
          messageRevision: input.initialMessageRevision,
          stopReason: "stop",
        });
      },
    };

    const controller = new AgentLoopController({
      store,
      objectStore: delayedObjectStore,
      commitQueue,
      streamHub,
      executor,
      toolDispatcher,
      prepareStep: async () => ({
        kind: "ready",
        localTools: SAMPLE_LOCAL_TOOLS,
        bindingFingerprint: SAMPLE_BINDING,
      }),
    });

    const sent = controller.sendMessage(makeSendRequest("conv-1"));
    const finalMsg = await controller.waitForRun(sent.runId);
    expect(finalMsg?.status).toBe("completed");

    // Verify commit #2 (the last tool batch commit) did NOT overwrite/drop commit #1's detailObjectId.
    const lastBatchCommit = store.segmentCommitLog[store.segmentCommitLog.length - 1]!;
    const lastBatchTools = lastBatchCommit.parts.filter(
      (p): p is PersistedToolMessageSegment => p.kind === "tool",
    );
    expect(lastBatchTools).toHaveLength(2);
    expect(lastBatchTools.every(t => typeof t.detailObjectId === "string")).toBe(true);

    // Final persisted message retains BOTH distinct detailObjectIds.
    const storedFinal = store.getMessage(sent.assistantMessage.messageId)!;
    const storedTools = storedFinal.parts.filter(
      (p): p is PersistedToolMessageSegment => p.kind === "tool",
    );
    expect(storedTools).toHaveLength(2);
    expect(storedTools[0]!.detailObjectId).toBeTruthy();
    expect(storedTools[1]!.detailObjectId).toBeTruthy();
    expect(storedTools[0]!.detailObjectId).not.toBe(storedTools[1]!.detailObjectId);
  });
});

// --- 6. Iteration Limits (chat 32 vs work 128) & Fallback Tool Cap ---

describe("AgentLoopController profile step caps and fallback tool-call cap", () => {
  it("stops chat profile at step 32 with zero tool dispatch on step 32, converged cancelled tool segment, and max-steps notice", async () => {
    const { store, commitQueue, streamHub } = createRuntimeHarness();
    let modelCalls = 0;
    const dispatchedSteps: number[] = [];

    const toolDispatcher: LoopToolDispatchPort = {
      async executeToolCall(req) {
        dispatchedSteps.push(req.stepIndex);
        return {
          operationId: `op-${req.stepIndex}`,
          callId: req.call.callId,
          toolName: req.call.name,
          status: "completed",
          summaryText: "ok",
          modelOutput: '{"ok":true}',
        };
      },
    };

    const executor: ITranslationExecutor = {
      async executeStep(input) {
        modelCalls += 1;
        const tc: PendingLocalToolCall = {
          callId: `tc-step-${input.stepIndex}`,
          name: "files_read",
          rawArguments: '{"path":"loop.txt"}',
        };
        const prev = [...(input.initialSegments ?? [])];
        const seg = makeLocalToolSegment(
          tc,
          prev.length + 1,
          1000,
          `s${input.stepIndex}-`,
        );
        return makeOutcome({
          callId: `call-${input.stepIndex}`,
          messageId: input.messageId,
          persistedSegments: [...prev, seg],
          messageRevision: input.initialMessageRevision,
          stopReason: "tool-calls",
          pendingLocalToolCalls: [tc],
          continuationState: makeContinuation(),
        });
      },
    };

    const controller = new AgentLoopController({
      store,
      commitQueue,
      streamHub,
      executor,
      toolDispatcher,
      profileId: "chat",
      prepareStep: async () => ({
        kind: "ready",
        localTools: SAMPLE_LOCAL_TOOLS,
        bindingFingerprint: SAMPLE_BINDING,
      }),
    });

    const sent = controller.sendMessage(makeSendRequest("conv-1"));
    const finalMsg = await controller.waitForRun(sent.runId);

    // 32 model steps executed (indices 0..31); NO 33rd model step.
    expect(modelCalls).toBe(32);
    // Steps 0..30 dispatched tools (31 total); step 31 (32nd step) dispatched ZERO tools!
    expect(dispatchedSteps).toHaveLength(31);
    expect(dispatchedSteps.includes(31)).toBe(false);

    expect(finalMsg?.status).toBe("incomplete");
    const lastTool = finalMsg!.parts
      .filter(p => p.kind === "tool")
      .find(p => p.callId === "tc-step-31");
    expect(lastTool?.state).toBe("cancelled");
    const notice = finalMsg!.parts.find(p => p.kind === "notice");
    expect(notice).toMatchObject({ level: "warning", code: "max-steps" });
    expect(notice?.text).toContain("32");
  });

  it("allows work profile to surpass 32 steps and stops cleanly at 128 steps without dispatching step 128 tools", async () => {
    const { store, commitQueue, streamHub } = createRuntimeHarness();
    let modelCalls = 0;
    const dispatchedSteps: number[] = [];

    const toolDispatcher: LoopToolDispatchPort = {
      async executeToolCall(req) {
        dispatchedSteps.push(req.stepIndex);
        return {
          operationId: `op-${req.stepIndex}`,
          callId: req.call.callId,
          toolName: req.call.name,
          status: "completed",
          summaryText: "ok",
          modelOutput: '{"ok":true}',
        };
      },
    };

    const executor: ITranslationExecutor = {
      async executeStep(input) {
        modelCalls += 1;
        const tc: PendingLocalToolCall = {
          callId: `tc-work-${input.stepIndex}`,
          name: "files_list",
          rawArguments: '{"path":"."}',
        };
        return makeOutcome({
          callId: `work-call-${input.stepIndex}`,
          messageId: input.messageId,
          persistedSegments: [makeLocalToolSegment(tc, 1, 1000, `s${input.stepIndex}-`)],
          messageRevision: input.initialMessageRevision,
          stopReason: "tool-calls",
          pendingLocalToolCalls: [tc],
          continuationState: makeContinuation(),
        });
      },
    };

    const controller = new AgentLoopController({
      store,
      commitQueue,
      streamHub,
      executor,
      toolDispatcher,
      profileId: "work",
      prepareStep: async () => ({
        kind: "ready",
        localTools: SAMPLE_LOCAL_TOOLS,
        bindingFingerprint: SAMPLE_BINDING,
      }),
    });

    const sent = controller.sendMessage(makeSendRequest("conv-1"));
    const finalMsg = await controller.waitForRun(sent.runId);

    // Note: repeated identical tool calls are NOT halted by any heuristic detector in Batch 1!
    expect(modelCalls).toBe(128);
    expect(dispatchedSteps).toHaveLength(127);
    expect(dispatchedSteps.includes(127)).toBe(false);
    expect(finalMsg?.status).toBe("incomplete");
    const notice = finalMsg!.parts.find(p => p.kind === "notice");
    expect(notice).toMatchObject({ level: "warning", code: "max-steps" });
    expect(notice?.text).toContain("128");
  });

  it("enforces maxToolCallsPerTurn with zero tool dispatch on the overflowing batch and attaches max-tool-calls notice", async () => {
    const { store, commitQueue, streamHub } = createRuntimeHarness();
    const dispatchedCallIds: string[] = [];

    const toolDispatcher: LoopToolDispatchPort = {
      async executeToolCall(req) {
        dispatchedCallIds.push(req.call.callId);
        return {
          operationId: `op-${req.call.callId}`,
          callId: req.call.callId,
          toolName: req.call.name,
          status: "completed",
          summaryText: "ok",
          modelOutput: '{"ok":true}',
        };
      },
    };

    const executor: ITranslationExecutor = {
      async executeStep(input) {
        const pair: PendingLocalToolCall[] = [
          {
            callId: `s${input.stepIndex}-a`,
            name: "files_read",
            rawArguments: '{"path":"a"}',
          },
          {
            callId: `s${input.stepIndex}-b`,
            name: "files_read",
            rawArguments: '{"path":"b"}',
          },
        ];
        const prev = [...(input.initialSegments ?? [])];
        const nextSegs = pair.map((c, i) =>
          makeLocalToolSegment(c, prev.length + i + 1, 1000, `s${input.stepIndex}-`),
        );
        return makeOutcome({
          messageId: input.messageId,
          persistedSegments: [...prev, ...nextSegs],
          messageRevision: input.initialMessageRevision,
          stopReason: "tool-calls",
          pendingLocalToolCalls: pair,
          continuationState: makeContinuation(),
        });
      },
    };

    const controller = new AgentLoopController({
      store,
      commitQueue,
      streamHub,
      executor,
      toolDispatcher,
      profileId: "chat",
      limitOverrides: { maxToolCallsPerTurn: 3 },
      prepareStep: async () => ({
        kind: "ready",
        localTools: SAMPLE_LOCAL_TOOLS,
        bindingFingerprint: SAMPLE_BINDING,
      }),
    });

    const sent = controller.sendMessage(makeSendRequest("conv-1"));
    const finalMsg = await controller.waitForRun(sent.runId);

    // Step 0 dispatched 2 calls (total = 2). Step 1 requested 2 calls (2 + 2 = 4 > 3) -> ZERO dispatched on step 1.
    expect(dispatchedCallIds).toEqual(["s0-a", "s0-b"]);
    expect(finalMsg?.status).toBe("incomplete");
    const step1Tools = finalMsg!.parts.filter(
      (p): p is ToolMessageSegment => p.kind === "tool" && p.callId.startsWith("s1-"),
    );
    expect(step1Tools).toHaveLength(2);
    expect(step1Tools.every(p => p.state === "cancelled")).toBe(true);
    expect(finalMsg!.parts.find(p => p.kind === "notice")).toMatchObject({
      level: "warning",
      code: "max-tool-calls",
    });
  });
});

// --- 7. Controlled Retry, Truncated Stream, unknown-effect, Context Insufficient, Binding Mismatch, pause_turn ---

describe("AgentLoopController retries, safety halts, and pause_turn continuation", () => {
  it("retries retryable failures preserving stepId/stepIndex, incrementing attemptIndex, calling fresh prepareStep, and stopping at maxCallAttemptsPerStep", async () => {
    const { store, commitQueue, streamHub } = createRuntimeHarness();
    const prepareHistory: Array<{
      stepId: string;
      stepIndex: number;
      attemptIndex: number;
    }> = [];
    const executeHistory: Array<{
      stepId: string;
      stepIndex: number;
      attemptIndex: number;
      prepareId?: string;
    }> = [];

    let attemptCounter = 0;
    const executor: ITranslationExecutor = {
      async executeStep(input) {
        executeHistory.push({
          stepId: input.stepId,
          stepIndex: input.stepIndex,
          attemptIndex: input.attemptIndex,
          prepareId: input.prepared?.prepareId,
        });
        attemptCounter += 1;
        if (attemptCounter === 1) {
          return makeOutcome({
            callId: "call-attempt-1",
            messageId: input.messageId,
            status: "failed",
            stopReason: "error",
            usage: createEmptyUsage(),
            error: { code: "upstream", message: "HTTP 503", retryable: true },
          });
        }
        return makeOutcome({
          callId: "call-attempt-2",
          messageId: input.messageId,
          status: "completed",
          stopReason: "stop",
          usage: makeUsage(80, 30),
          persistedSegments: [
            {
              id: "s0-a2-txt",
              seq: 1,
              kind: "text",
              text: "Recovered on retry!",
              state: "completed",
              startedAt: 1000,
              endedAt: 1500,
            },
          ],
        });
      },
    };

    let prepIdx = 0;
    const controller = new AgentLoopController({
      store,
      commitQueue,
      streamHub,
      executor,
      profileId: "chat",
      prepareStep: async input => {
        prepareHistory.push({
          stepId: input.stepId,
          stepIndex: input.stepIndex,
          attemptIndex: input.attemptIndex,
        });
        prepIdx += 1;
        return {
          kind: "ready",
          prepared: makePreparedChat(`retry-prep-${prepIdx}`),
          bindingFingerprint: SAMPLE_BINDING,
        };
      },
    });

    const sent = controller.sendMessage(makeSendRequest("conv-1"));
    const finalMsg = await controller.waitForRun(sent.runId);

    expect(finalMsg?.status).toBe("completed");
    expect(prepareHistory).toHaveLength(2);
    expect(executeHistory).toHaveLength(2);
    // Same stepId and stepIndex, incremented attemptIndex, distinct prepareId.
    expect(executeHistory[0]!.stepId).toBe(executeHistory[1]!.stepId);
    expect(executeHistory[0]!.stepIndex).toBe(0);
    expect(executeHistory[1]!.stepIndex).toBe(0);
    expect(executeHistory[0]!.attemptIndex).toBe(1);
    expect(executeHistory[1]!.attemptIndex).toBe(2);
    expect(executeHistory[0]!.prepareId).toBe("retry-prep-1");
    expect(executeHistory[1]!.prepareId).toBe("retry-prep-2");
    expect(finalMsg?.usageSummary).toMatchObject({ tokensIn: 80, tokensOut: 30 });
  });

  it("never dispatches tools when stream interrupts with truncated arguments and stops after maxCallAttemptsPerStep", async () => {
    const { store, commitQueue, streamHub } = createRuntimeHarness();
    let toolDispatchCount = 0;
    let modelAttempts = 0;

    const toolDispatcher: LoopToolDispatchPort = {
      async executeToolCall(req) {
        toolDispatchCount += 1;
        return {
          operationId: "op",
          callId: req.call.callId,
          toolName: req.call.name,
          status: "completed",
          summaryText: "ok",
          modelOutput: "{}",
        };
      },
    };

    const executor: ITranslationExecutor = {
      async executeStep(input) {
        modelAttempts += 1;
        return makeOutcome({
          callId: `interrupted-${modelAttempts}`,
          messageId: input.messageId,
          status: "incomplete",
          stopReason: "interrupted",
          error: {
            code: "stream-interrupted",
            message: "Stream broken",
            retryable: true,
          },
          pendingLocalToolCalls: [
            {
              callId: "trunc-1",
              name: "files_write",
              rawArguments: '{"path":"a.txt","content":',
            },
          ],
          continuationState: makeContinuation(),
        });
      },
    };

    const controller = new AgentLoopController({
      store,
      commitQueue,
      streamHub,
      executor,
      toolDispatcher,
      profileId: "chat",
      prepareStep: async () => ({
        kind: "ready",
        localTools: SAMPLE_LOCAL_TOOLS,
        bindingFingerprint: SAMPLE_BINDING,
      }),
    });

    const sent = controller.sendMessage(makeSendRequest("conv-1"));
    const finalMsg = await controller.waitForRun(sent.runId);

    expect(modelAttempts).toBe(2); // chat maxCallAttemptsPerStep = 2
    expect(toolDispatchCount).toBe(0);
    expect(finalMsg?.status).toBe("incomplete");
    expect(finalMsg?.parts.find(p => p.kind === "notice")).toMatchObject({
      level: "warning",
      code: "interrupted",
    });
  });

  it("halts immediately on unknown-tool-effect without retrying or starting next step", async () => {
    const { store, commitQueue, streamHub, checkpointSink } = createRuntimeHarness();
    let modelCalls = 0;

    const toolDispatcher: LoopToolDispatchPort = {
      async executeToolCall(req) {
        return {
          operationId: "op-unknown",
          callId: req.call.callId,
          toolName: req.call.name,
          status: "unknown-effect",
          error: {
            code: "POST_WRITE_CONFLICT",
            message: "Read-back digest mismatch",
            retryable: false,
            effect: "possible",
          },
          summaryText: "写入结果待核对",
          modelOutput: '{"ok":false,"error":{"code":"POST_WRITE_CONFLICT"}}',
        };
      },
    };

    const executor: ITranslationExecutor = {
      async executeStep(input) {
        modelCalls += 1;
        const tc: PendingLocalToolCall = {
          callId: "write-1",
          name: "files_write",
          rawArguments: '{"path":"a.txt","mode":"create","content":"hi"}',
        };
        return makeOutcome({
          messageId: input.messageId,
          persistedSegments: [makeLocalToolSegment(tc, 1, 1000)],
          messageRevision: input.initialMessageRevision,
          stopReason: "tool-calls",
          pendingLocalToolCalls: [tc],
          continuationState: makeContinuation(),
        });
      },
    };

    const controller = new AgentLoopController({
      store,
      commitQueue,
      streamHub,
      executor,
      toolDispatcher,
      checkpointSink,
      prepareStep: async () => ({
        kind: "ready",
        localTools: SAMPLE_LOCAL_TOOLS,
        bindingFingerprint: SAMPLE_BINDING,
      }),
    });

    const sent = controller.sendMessage(makeSendRequest("conv-1"));
    const finalMsg = await controller.waitForRun(sent.runId);

    expect(modelCalls).toBe(1);
    expect(finalMsg?.status).toBe("incomplete");
    const unknownToolSeg = finalMsg?.parts.find(p => p.kind === "tool");
    expect(unknownToolSeg?.kind === "tool" ? unknownToolSeg.state : undefined).toBe(
      "incomplete",
    );
    expect(finalMsg?.parts.find(p => p.kind === "notice")).toMatchObject({
      level: "warning",
      code: "unknown-tool-effect",
    });
    expect(checkpointSink.getLatest(sent.runId)?.stopReason).toBe("unknown-tool-effect");
  });

  it("halts before upstream call when prepareStep returns context-insufficient or bindingFingerprint mismatches", async () => {
    // Case A: context-insufficient on step 1 preserves step 0 output & makes no step 1 model call.
    {
      const { store, commitQueue, streamHub } = createRuntimeHarness();
      let modelCalls = 0;
      const toolDispatcher: LoopToolDispatchPort = {
        async executeToolCall(req) {
          return {
            operationId: "op-1",
            callId: req.call.callId,
            toolName: req.call.name,
            status: "completed",
            summaryText: "ok",
            modelOutput: '{"ok":true}',
          };
        },
      };
      const executor: ITranslationExecutor = {
        async executeStep(input) {
          modelCalls += 1;
          const tc: PendingLocalToolCall = {
            callId: "tc-ctx",
            name: "files_read",
            rawArguments: '{"path":"big.txt"}',
          };
          return makeOutcome({
            messageId: input.messageId,
            persistedSegments: [makeLocalToolSegment(tc, 1, 1000)],
            messageRevision: input.initialMessageRevision,
            usage: makeUsage(150, 40),
            stopReason: "tool-calls",
            pendingLocalToolCalls: [tc],
            continuationState: makeContinuation(),
          });
        },
      };
      const controller = new AgentLoopController({
        store,
        commitQueue,
        streamHub,
        executor,
        toolDispatcher,
        prepareStep: async (input): Promise<StepPrepareResult> => {
          if (input.stepIndex === 1) {
            return {
              kind: "context-insufficient",
              estimatedTokens: 210_000,
              availableTokens: 190_000,
            };
          }
          return {
            kind: "ready",
            localTools: SAMPLE_LOCAL_TOOLS,
            bindingFingerprint: SAMPLE_BINDING,
          };
        },
      });
      const sent = controller.sendMessage(makeSendRequest("conv-1"));
      const finalMsg = await controller.waitForRun(sent.runId);
      expect(modelCalls).toBe(1);
      expect(finalMsg?.status).toBe("incomplete");
      expect(finalMsg?.usageSummary).toMatchObject({ tokensIn: 150, tokensOut: 40 });
      expect(finalMsg?.parts.find(p => p.kind === "notice")).toMatchObject({
        level: "warning",
        code: "context-insufficient",
      });
    }

    // Case B: bindingFingerprint mismatch on step 1 prevents step 1 model call.
    {
      const { store, commitQueue, streamHub } = createRuntimeHarness();
      let modelCalls = 0;
      const toolDispatcher: LoopToolDispatchPort = {
        async executeToolCall(req) {
          return {
            operationId: "op-2",
            callId: req.call.callId,
            toolName: req.call.name,
            status: "completed",
            summaryText: "ok",
            modelOutput: '{"ok":true}',
          };
        },
      };
      const executor: ITranslationExecutor = {
        async executeStep(input) {
          modelCalls += 1;
          const tc: PendingLocalToolCall = {
            callId: "tc-bind",
            name: "files_read",
            rawArguments: '{"path":"x.txt"}',
          };
          return makeOutcome({
            messageId: input.messageId,
            persistedSegments: [makeLocalToolSegment(tc, 1, 1000)],
            messageRevision: input.initialMessageRevision,
            stopReason: "tool-calls",
            pendingLocalToolCalls: [tc],
            continuationState: makeContinuation(SAMPLE_BINDING),
          });
        },
      };
      const controller = new AgentLoopController({
        store,
        commitQueue,
        streamHub,
        executor,
        toolDispatcher,
        prepareStep: async input => ({
          kind: "ready",
          localTools: SAMPLE_LOCAL_TOOLS,
          bindingFingerprint:
            input.stepIndex === 0
              ? SAMPLE_BINDING
              : { ...SAMPLE_BINDING, bindingRevision: "bind-rev-CHANGED" },
        }),
      });
      const sent = controller.sendMessage(makeSendRequest("conv-1"));
      const finalMsg = await controller.waitForRun(sent.runId);
      expect(modelCalls).toBe(1);
      expect(finalMsg?.status).toBe("incomplete");
      expect(finalMsg?.parts.find(p => p.kind === "notice")).toMatchObject({
        level: "warning",
        code: "binding-mismatch",
      });
    }
  });

  it("continues pause_turn cleanly in the same turn with empty pairedToolResults and zero pause-turn notice", async () => {
    const { store, commitQueue, streamHub } = createRuntimeHarness();
    const executeInputs: StepExecutionInput[] = [];
    const pausedContinuation = makeContinuation(SAMPLE_BINDING, "anthropic-pause-turn");

    const executor: ITranslationExecutor = {
      async executeStep(input) {
        executeInputs.push(input);
        if (input.stepIndex === 0) {
          return makeOutcome({
            callId: "call-pause-0",
            messageId: input.messageId,
            persistedSegments: [
              {
                id: "s0-txt",
                seq: 1,
                kind: "text",
                text: "Part 1 ",
                state: "completed",
                startedAt: 1000,
                endedAt: 1500,
              },
            ],
            usage: makeUsage(50, 20),
            stopReason: "pause-turn",
            requiresPauseTurnContinuation: true,
            continuationState: pausedContinuation,
          });
        }
        return makeOutcome({
          callId: "call-pause-1",
          messageId: input.messageId,
          persistedSegments: [
            ...(input.initialSegments ?? []),
            {
              id: "s1-txt",
              seq: 2,
              kind: "text",
              text: "Part 2.",
              state: "completed",
              startedAt: 2000,
              endedAt: 2500,
            },
          ],
          usage: makeUsage(60, 25),
          stopReason: "stop",
          requiresPauseTurnContinuation: false,
          continuationState: makeContinuation(SAMPLE_BINDING, "done"),
        });
      },
    };

    const controller = new AgentLoopController({
      store,
      commitQueue,
      streamHub,
      executor,
      prepareStep: async () => ({
        kind: "ready",
        bindingFingerprint: SAMPLE_BINDING,
      }),
    });

    const sent = controller.sendMessage(makeSendRequest("conv-1"));
    const finalMsg = await controller.waitForRun(sent.runId);

    expect(executeInputs).toHaveLength(2);
    expect(executeInputs[1]!.priorContinuation).toEqual(pausedContinuation);
    expect(executeInputs[1]!.pairedToolResults).toBeUndefined();
    expect(finalMsg?.status).toBe("completed");
    expect(finalMsg?.parts.filter(p => p.kind === "notice")).toHaveLength(0);
    expect(finalMsg?.usageSummary).toMatchObject({ tokensIn: 110, tokensOut: 45 });
  });
});

// --- 8. Cancellation & Late Tool Callbacks ---

describe("AgentLoopController cancellation and late tool callback isolation", () => {
  it("aborts in-flight streaming model step on stopRun and finalizes once as cancelled", async () => {
    const { store, commitQueue, streamHub, checkpointSink } = createRuntimeHarness();
    let stepStarted!: () => void;
    const startedPromise = new Promise<void>(resolve => {
      stepStarted = resolve;
    });

    const executor: ITranslationExecutor = {
      async executeStep(input) {
        stepStarted();
        return new Promise<StepExecutionOutcome>(resolve => {
          input.signal.addEventListener(
            "abort",
            () => {
              resolve(
                makeOutcome({
                  callId: "call-aborted",
                  messageId: input.messageId,
                  status: "cancelled",
                  stopReason: "cancelled",
                }),
              );
            },
            { once: true },
          );
        });
      },
    };

    const controller = new AgentLoopController({
      store,
      commitQueue,
      streamHub,
      executor,
      checkpointSink,
    });

    const sent = controller.sendMessage(makeSendRequest("conv-1"));
    await startedPromise;
    expect(controller.stopRun("conv-1", sent.runId)).toBe(true);
    const finalMsg = await controller.waitForRun(sent.runId);

    expect(finalMsg?.status).toBe("cancelled");
    expect(store.finalizeRunCalls).toHaveLength(1);
    expect(finalMsg?.parts.find(p => p.kind === "notice")).toMatchObject({
      level: "info",
      code: "cancelled",
    });
    expect(checkpointSink.getLatest(sent.runId)?.stopReason).toBe("cancelled");
  });

  it("cancels queued tools on stopRun and ensures late tool callback never restarts loop or mutates finalized message", async () => {
    const { store, commitQueue, streamHub } = createRuntimeHarness();
    const dispatchedIds: string[] = [];
    const lateResults: LoopToolExecutionResult[] = [];
    let modelCalls = 0;

    let firstToolStarted!: () => void;
    const firstToolStartedPromise = new Promise<void>(resolve => {
      firstToolStarted = resolve;
    });
    let resolveLateTool!: (result: LoopToolExecutionResult) => void;
    const lateToolDeferred = new Promise<LoopToolExecutionResult>(resolve => {
      resolveLateTool = resolve;
    });

    const toolDispatcher: LoopToolDispatchPort = {
      async executeToolCall(req) {
        dispatchedIds.push(req.call.callId);
        if (req.call.callId === "slow-1") {
          firstToolStarted();
          return lateToolDeferred;
        }
        return {
          operationId: `op-${req.call.callId}`,
          callId: req.call.callId,
          toolName: req.call.name,
          status: "completed",
          summaryText: "should never run",
          modelOutput: '{"ok":true}',
        };
      },
    };

    const pendingCalls: PendingLocalToolCall[] = [
      { callId: "slow-1", name: "files_read", rawArguments: '{"path":"slow.txt"}' },
      { callId: "queued-2", name: "files_read", rawArguments: '{"path":"queued.txt"}' },
    ];

    const executor: ITranslationExecutor = {
      async executeStep(input) {
        modelCalls += 1;
        return makeOutcome({
          messageId: input.messageId,
          persistedSegments: pendingCalls.map((c, i) =>
            makeLocalToolSegment(c, i + 1, 1000),
          ),
          messageRevision: input.initialMessageRevision,
          stopReason: "tool-calls",
          pendingLocalToolCalls: pendingCalls,
          continuationState: makeContinuation(),
        });
      },
    };

    const controller = new AgentLoopController({
      store,
      commitQueue,
      streamHub,
      executor,
      toolDispatcher,
      limitOverrides: { maxConcurrentToolCalls: 1 },
      onLateToolResult: result => lateResults.push(result),
      prepareStep: async () => ({
        kind: "ready",
        localTools: SAMPLE_LOCAL_TOOLS,
        bindingFingerprint: SAMPLE_BINDING,
      }),
    });

    const sent = controller.sendMessage(makeSendRequest("conv-1"));
    await firstToolStartedPromise;

    // Trigger explicit cancellation while slow-1 is in flight and queued-2 is waiting for slot.
    expect(controller.stopRun("conv-1", sent.runId)).toBe(true);
    const finalMsg = await controller.waitForRun(sent.runId);

    expect(finalMsg?.status).toBe("cancelled");
    expect(dispatchedIds).toEqual(["slow-1"]); // queued-2 was NEVER dispatched!
    expect(store.finalizeRunCalls).toHaveLength(1);
    const snapshotAfterFinalize = JSON.stringify(
      store.getMessage(sent.assistantMessage.messageId),
    );
    const commitCountAfterFinalize = store.segmentCommitLog.length;

    // Now simulate the late tool callback resolving AFTER finalization!
    resolveLateTool({
      operationId: "op-late",
      callId: "slow-1",
      toolName: "files_read",
      status: "completed",
      summaryText: "late completion",
      modelOutput: '{"late":true}',
    });
    await new Promise(resolve => setTimeout(resolve, 25));

    // Late callback observed safely, loop did NOT restart, finalized message untouched.
    expect(lateResults).toHaveLength(1);
    expect(modelCalls).toBe(1);
    expect(store.finalizeRunCalls).toHaveLength(1);
    expect(store.segmentCommitLog.length).toBe(commitCountAfterFinalize);
    expect(JSON.stringify(store.getMessage(sent.assistantMessage.messageId))).toBe(
      snapshotAfterFinalize,
    );
  });
});
