import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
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
} from "@astra-conductor/contract/graph-agent";
import {
  AppError,
  type ChatDecodeSummary,
  type ChatEncodeInput,
  type ChatEncodeResult,
  type ChatProtocolId,
  type ChatProtocolStreamDecoder,
  type ChatProtocolTranslator,
  type DecodedNativeEvent,
  type NormalizedStopReason,
  type StoredContinuationState,
  type ToolDetailPayload,
} from "@astra-conductor/core/internal";
import {
  toPublicMessage,
  type AcceptTurnInput,
  type AcceptTurnResult,
  type CommitSegmentInput,
  type CommitSegmentResult,
  type CreateCallBaselineInput,
  type CreateConversationInput,
  type ExternalObjectMeta,
  type FinalizeCallInput,
  type FinalizeCallResult,
  type FinalizeRunInput,
  type FinalizeRunResult,
  type IConversationObjectStore,
  type IConversationStore,
  type IExternalObjectStreamWriter,
  type INativeProxyInvoker,
  type ListConversationsQuery,
  type ListMessagesQuery,
  type NativeProxyInvocationInput,
  type NativeProxyInvocationResult,
  type PersistedChatMessage,
  type PersistedToolMessageSegment,
  type WriteExternalObjectInput,
} from "../../src/server/chat/ports.js";
import { CommitQueue } from "../../src/server/chat/store/index.js";
import {
  BoundedRawArchiveWriter,
  FileExternalObjectStreamWriter,
  RunStreamHub,
  SegmentAccumulator,
  SingleTurnController,
  TranslationExecutor,
  createEmptyUsage,
  createStreamWatchdogs,
  type WatchdogConfig,
  type WatchdogTimeoutError,
} from "../../src/server/chat/stream/index.js";

const encoder = new TextEncoder();
const decoderUtf8 = new TextDecoder("utf-8");

const SAMPLE_SELECTION: ModelSelection = {
  accountId: "acc-1",
  providerId: "anthropic",
  protocol: "anthropic-messages",
  modelId: "claude-sonnet-4",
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

// --- Offline Test Doubles ---

class InMemoryObjectStore implements IConversationObjectStore {
  readonly objects = new Map<string, { meta: ExternalObjectMeta; data: Uint8Array }>();
  readonly readCalls: Array<{ conversationId: string; objectId: string }> = [];
  failOnObjectTypes = new Set<string>();
  writeDelayByType = new Map<string, number>();

  private key(conversationId: string, objectId: string): string {
    return `${conversationId}/${objectId}`;
  }

  async writeObject(input: WriteExternalObjectInput): Promise<ExternalObjectMeta> {
    const delay = this.writeDelayByType.get(input.objectType) ?? 0;
    if (delay > 0) {
      await new Promise(resolve => setTimeout(resolve, delay));
    }
    if (this.failOnObjectTypes.has(input.objectType)) {
      throw new Error(`Simulated disk write error for ${input.objectType}`);
    }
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

  openStreamWriter(input: {
    conversationId: string;
    objectType: "native-response" | "native-sse-log";
    contentType: string;
    objectId?: string;
  }): IExternalObjectStreamWriter {
    const objectId = input.objectId ?? randomUUID();
    const chunks: Uint8Array[] = [];
    let aborted = false;

    return {
      objectId,
      conversationId: input.conversationId,
      objectType: input.objectType,
      write: async (chunk: Uint8Array): Promise<void> => {
        if (this.failOnObjectTypes.has(input.objectType)) {
          throw new Error(`Simulated stream archive disk error for ${input.objectType}`);
        }
        const copy = new Uint8Array(chunk.byteLength);
        copy.set(chunk);
        chunks.push(copy);
      },
      commit: async (): Promise<ExternalObjectMeta> => {
        if (aborted) throw new Error("Writer aborted");
        if (this.failOnObjectTypes.has(input.objectType)) {
          throw new Error(
            `Simulated stream archive commit error for ${input.objectType}`,
          );
        }
        const total = chunks.reduce((sum, c) => sum + c.byteLength, 0);
        const merged = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) {
          merged.set(chunk, offset);
          offset += chunk.byteLength;
        }
        return this.writeObject({
          conversationId: input.conversationId,
          objectType: input.objectType,
          contentType: input.contentType,
          data: merged,
          objectId,
        });
      },
      abort: async (): Promise<void> => {
        aborted = true;
        chunks.length = 0;
      },
    };
  }

  async readObject(
    conversationId: string,
    objectId: string,
  ): Promise<{ meta: ExternalObjectMeta; data: Uint8Array } | null> {
    this.readCalls.push({ conversationId, objectId });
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
  changeConversation(): void {
    throw new Error("Not used by stream tests");
  }
  readonly conversations = new Map<string, ConversationListItem>();
  readonly messages = new Map<string, PersistedChatMessage>();
  readonly messagesByConv = new Map<string, string[]>();
  readonly clientMessageIndex = new Map<
    string,
    { userId: string; assistantId: string; turnId: string }
  >();
  readonly callBaselines: CreateCallBaselineInput[] = [];
  readonly finalizedCalls: FinalizeCallInput[] = [];
  readonly segmentCommitLog: Array<{
    expectedRevision: number;
    newRevision: number;
    partIds: string[];
  }> = [];
  finalizeRunCount = 0;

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
      ...(input.defaultSelection ? { defaultSelection: input.defaultSelection } : {}),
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
      rawRetentionState:
        this.conversations.get(query.conversationId)?.rawRetentionState ?? "active",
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
      ...(input.replyToMessageId ? { replyToMessageId: input.replyToMessageId } : {}),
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
      ...(input.displayMeta ? { displayMeta: { ...input.displayMeta } } : {}),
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
    conv.lastReadSeq = Math.max(conv.lastReadSeq, userSeq);
    conv.lastRunStatus = "running";
    conv.lastErrorSummary = undefined;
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
      partIds: updated.parts.map(p => p.id),
    });
    return {
      message: toPublicMessage(updated),
      revision: nextRevision,
    };
  }

  createCallBaseline(input: CreateCallBaselineInput): void {
    this.callBaselines.push({ ...input });
  }

  finalizeCall(input: FinalizeCallInput): FinalizeCallResult {
    const already = this.finalizedCalls.some(c => c.callId === input.callId);
    if (already) return { callId: input.callId, alreadyFinalized: true };
    this.finalizedCalls.push({ ...input });
    return { callId: input.callId, alreadyFinalized: false };
  }

  finalizeRun(input: FinalizeRunInput): FinalizeRunResult {
    const msg = this.messages.get(input.messageId);
    if (!msg) throw new Error(`Message ${input.messageId} not found`);
    if (msg.completedAt) {
      return { message: toPublicMessage(msg), alreadyFinalized: true };
    }
    this.finalizeRunCount += 1;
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
      if (input.status === "failed" && input.error) {
        conv.lastErrorSummary = {
          code: input.error.code,
          message: input.error.message,
          occurredAt: completedAt,
        };
      }
    }
    return { message: toPublicMessage(updated), alreadyFinalized: false };
  }

  async close(): Promise<void> {
    // no-op
  }
}

/**
 * Flexible offline test protocol translator decoding JSON SSE payloads of the form:
 *   event: frame
 *   data: { events?: DecodedNativeEvent[], continuation?: StoredContinuationState,
 *           usage?: NormalizedUsage, stopReason?: NormalizedStopReason,
 *           finishReason?: string, pendingLocalToolCalls?: [...],
 *           requiresPauseTurnContinuation?: boolean, endedCleanly?: boolean }
 */
interface StubFramePayload {
  events?: DecodedNativeEvent[];
  continuation?: StoredContinuationState;
  usage?: NormalizedUsage;
  stopReason?: NormalizedStopReason;
  finishReason?: string;
  pendingLocalToolCalls?: Array<{
    callId: string;
    name: string;
    rawArguments: string;
    parsedArguments?: JsonValue;
  }>;
  requiresPauseTurnContinuation?: boolean;
  toolDetails?: Record<string, ToolDetailPayload>;
  endedCleanly?: boolean;
}

function createStubTranslator(
  protocol: ChatProtocolId = "anthropic-messages",
  onEncode?: (input: ChatEncodeInput) => void,
): ChatProtocolTranslator {
  const createDecoder = (): ChatProtocolStreamDecoder => {
    let usage: NormalizedUsage = createEmptyUsage();
    let stopReason: NormalizedStopReason = "unknown";
    let finishReason: string | null = null;
    let continuationState: StoredContinuationState | null = null;
    let pendingLocalToolCalls: ChatDecodeSummary["pendingLocalToolCalls"] = [];
    let requiresPauseTurnContinuation = false;
    let endedCleanly = false;
    const toolDetails = new Map<string, ToolDetailPayload>();

    const handlePayload = (payload: StubFramePayload): readonly DecodedNativeEvent[] => {
      if (payload.usage) usage = payload.usage;
      if (payload.stopReason) stopReason = payload.stopReason;
      if (payload.finishReason !== undefined) finishReason = payload.finishReason;
      if (payload.continuation) continuationState = payload.continuation;
      if (payload.pendingLocalToolCalls) {
        pendingLocalToolCalls = payload.pendingLocalToolCalls;
      }
      if (payload.requiresPauseTurnContinuation !== undefined) {
        requiresPauseTurnContinuation = payload.requiresPauseTurnContinuation;
      }
      if (payload.toolDetails) {
        for (const [k, v] of Object.entries(payload.toolDetails)) {
          toolDetails.set(k, v);
        }
      }
      if (payload.endedCleanly) endedCleanly = true;
      return payload.events ?? [];
    };

    return {
      pushSseEvent(_eventType: string, data: string): readonly DecodedNativeEvent[] {
        if (!data.trim() || data === "[DONE]") {
          if (data === "[DONE]") endedCleanly = true;
          return [];
        }
        return handlePayload(JSON.parse(data) as StubFramePayload);
      },
      pushJsonResponse(payload: JsonValue): readonly DecodedNativeEvent[] {
        endedCleanly = true;
        return handlePayload(payload as unknown as StubFramePayload);
      },
      finish(interrupted: boolean) {
        return {
          events: [],
          summary: {
            usage,
            rawUsage:
              usage.provenance !== "unavailable" ? (usage as unknown as JsonValue) : null,
            finishReason,
            stopReason:
              interrupted && stopReason === "unknown" ? "interrupted" : stopReason,
            pendingLocalToolCalls,
            requiresPauseTurnContinuation,
            continuationState,
            toolDetails,
            endedCleanly: interrupted ? false : endedCleanly,
          },
        };
      },
    };
  };

  return {
    protocol,
    encodeRequest(input: ChatEncodeInput): ChatEncodeResult {
      onEncode?.(input);
      return {
        nativeBody: {
          model: "claude-sonnet-4",
          stream: input.stream ?? true,
          historyCount: input.historyMessages.length,
          hasPriorContinuation: input.priorContinuation != null,
          pairedToolCount: input.pairedToolResults?.length ?? 0,
        },
        requestMeta: {
          toolNames: input.localTools.map(t => t.name),
          historyCount: input.historyMessages.length,
          stream: input.stream ?? true,
        },
        stream: input.stream ?? true,
      };
    },
    createStreamDecoder: () => createDecoder(),
    decodeJsonResponse(_context, payload) {
      const dec = createDecoder();
      const events = dec.pushJsonResponse(payload);
      const finished = dec.finish(false);
      return { events: [...events, ...finished.events], summary: finished.summary };
    },
    normalizeStopReason(raw: string | null | undefined): NormalizedStopReason {
      if (!raw) return "unknown";
      return raw as NormalizedStopReason;
    },
    extractSystemPrompt(): string {
      return "";
    },
  };
}

function sseFrame(payload: StubFramePayload, eventType = "frame"): string {
  return `event: ${eventType}\ndata: ${JSON.stringify(payload)}\n\n`;
}

async function readAllSseEvents(
  response: Response,
  stopPredicate?: (event: ConversationStreamEvent) => boolean,
): Promise<ConversationStreamEvent[]> {
  const events: ConversationStreamEvent[] = [];
  const reader = response.body!.getReader();
  const textDec = new TextDecoder("utf-8");
  let buffer = "";

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (value) {
        buffer += textDec.decode(value, { stream: true });
      }
      let idx: number;
      while ((idx = buffer.indexOf("\n\n")) >= 0) {
        const block = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        const dataLines = block
          .split("\n")
          .filter(line => line.startsWith("data:"))
          .map(line => line.slice(5).trimStart());
        if (dataLines.length > 0) {
          const parsed = JSON.parse(dataLines.join("\n")) as ConversationStreamEvent;
          events.push(parsed);
          if (stopPredicate?.(parsed)) {
            await reader.cancel().catch(() => undefined);
            return events;
          }
        }
      }
      if (done) break;
    }
  } finally {
    reader.releaseLock();
  }
  return events;
}

const tempDirs: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

// --- 1. SegmentAccumulator Timing Invariants & 5 Boundaries ---

describe("SegmentAccumulator timing invariants and segment boundaries", () => {
  it("excludes prepareChat gap, enforces reasoning <= workSpan <= responseDurationMs, and never overwrites frozen timestamps on terminal snapshot replay", () => {
    const acc = new SegmentAccumulator();
    // Simulate prepareChat finishing at t=10_000 (clock must NOT start before markRequestDispatched).
    expect(acc.getResponseStartedAt()).toBeNull();

    // Request dispatched at t=10_000.
    acc.markRequestDispatched(10_000);
    expect(acc.getResponseStartedAt()).toBe(10_000);

    // Reasoning starts at t=12_000 (2s TTFT).
    const r1 = acc.applyEvent(
      { kind: "reasoning", key: "r1", mode: "full", delta: "Thinking..." },
      12_000,
    );
    expect(r1.meaningfulContent).toBe(true);
    expect(r1.completedBoundaries).toHaveLength(0);

    // Tool starts at t=15_000 -> Boundary 1: reasoning auto-closed with durationMs = 3000ms.
    const t1 = acc.applyEvent(
      {
        kind: "tool",
        key: "tool-1",
        origin: "server",
        callId: "ws-1",
        name: "web_search",
        state: "running",
        summaryText: "searching docs",
        sources: [],
        detailPayload: {
          callId: "ws-1",
          name: "web_search",
          origin: "server",
          input: { q: "docs" },
        },
      },
      15_000,
    );
    expect(t1.completedBoundaries).toHaveLength(1);
    expect(t1.completedBoundaries[0]!.reason).toBe("reasoning-closed");
    expect(t1.deltas[0]!.toolStateChanged).toBe(true);

    // Tool completes at t=17_000 -> Boundary 3: tool terminal state.
    const t1Done = acc.applyEvent(
      {
        kind: "tool",
        key: "tool-1",
        origin: "server",
        callId: "ws-1",
        name: "web_search",
        state: "completed",
        summaryText: "found 2 docs",
        sources: [{ url: "https://example.com", title: "Docs" }],
      },
      17_000,
    );
    expect(t1Done.completedBoundaries).toHaveLength(1);
    expect(t1Done.completedBoundaries[0]!.reason).toBe("tool-terminal");
    expect(t1Done.completedBoundaries[0]!.toolDetail?.callId).toBe("ws-1");

    // Attach internal detailObjectId onto persisted tool segment and verify public stripping.
    acc.attachToolDetailObjectId("tool-1", "obj-tool-secret-ptr");
    const persistedTool = acc
      .getPersistedSegments()
      .find(s => s.id === "tool-1") as PersistedToolMessageSegment;
    expect(persistedTool.detailObjectId).toBe("obj-tool-secret-ptr");
    const publicTool = acc.getPublicSegments().find(s => s.id === "tool-1")!;
    expect("detailObjectId" in publicTool).toBe(false);

    // Text starts at t=18_000 -> freezes preceding work span (10_000 -> 18_000 = 8000ms).
    const firstText = acc.applyEvent(
      { kind: "text", key: "txt-1", delta: "Answer: " },
      18_000,
    );
    expect(firstText.deltas[0]?.segmentPatch).toMatchObject({ workSpanDurationMs: 8000 });
    // Text finishes at t=21_000 -> Boundary 2: explicit text close.
    const txtDone = acc.applyEvent(
      { kind: "text", key: "txt-1", delta: "42", done: true },
      21_000,
    );
    expect(txtDone.completedBoundaries).toHaveLength(1);
    expect(txtDone.completedBoundaries[0]!.reason).toBe("text-closed");

    // Terminal snapshot replay at t=25_000: appends missing suffix ONLY, MUST NOT overwrite frozen endedAt/durationMs!
    acc.applyEvent(
      {
        kind: "reasoning",
        key: "r1",
        mode: "full",
        delta: "Thinking... done.",
        snapshot: true,
        done: true,
      },
      25_000,
    );
    acc.applyEvent(
      {
        kind: "text",
        key: "txt-1",
        delta: "Answer: 42!",
        snapshot: true,
        done: true,
      },
      25_000,
    );

    // Step finish boundary (Boundary 4) at t=25_500.
    const stepFin = acc.applyEvent(
      { kind: "step-finish", finishReason: "end_turn" },
      25_500,
      { callId: "call-1", stepIndex: 0, attemptIndex: 1 },
    );
    expect(stepFin.completedBoundaries.some(b => b.reason === "step-finish")).toBe(true);

    // Finalize run at t=26_000.
    acc.finalizeRunTiming("completed", 26_000);

    const reasoningSeg = acc.getPublicSegments().find(s => s.id === "r1")!;
    const textSeg = acc.getPublicSegments().find(s => s.id === "txt-1")!;
    expect(reasoningSeg.kind === "reasoning" && reasoningSeg.text).toBe(
      "Thinking... done.",
    );
    expect(reasoningSeg.kind === "reasoning" && reasoningSeg.endedAt).toBe(15_000);
    expect(reasoningSeg.kind === "reasoning" && reasoningSeg.durationMs).toBe(3_000);

    expect(textSeg.kind === "text" && textSeg.text).toBe("Answer: 42!");
    expect(textSeg.kind === "text" && textSeg.endedAt).toBe(21_000);

    const workSpans = acc.getWorkSpanDurationsMs();
    const responseDurationMs = acc.getResponseDurationMs()!;
    expect(workSpans["txt-1"]).toBe(8_000);
    expect(responseDurationMs).toBe(16_000);
    expect(
      reasoningSeg.kind === "reasoning" &&
        reasoningSeg.durationMs! <= workSpans["txt-1"]! &&
        workSpans["txt-1"]! <= responseDurationMs,
    ).toBe(true);
  });

  it("detects text close on transition to reasoning/tool and call-end boundary", () => {
    const acc = new SegmentAccumulator();
    acc.markRequestDispatched(1_000);
    acc.applyEvent({ kind: "text", key: "t1", delta: "First part" }, 1_500);
    // Transition from open text to reasoning -> closes t1 (Boundary 2).
    const r = acc.applyEvent(
      { kind: "reasoning", key: "r2", mode: "full", delta: "Checking" },
      2_500,
    );
    expect(r.completedBoundaries.map(b => b.reason)).toContain("text-closed");

    // Call end (Boundary 5) freezes still-running reasoning r2 as cancelled.
    const ended = acc.finishCall("cancelled", 4_000);
    expect(ended).toHaveLength(1);
    expect(ended[0]!.segment.kind === "reasoning" && ended[0]!.segment.state).toBe(
      "cancelled",
    );
  });
});

// --- 2. Three Independent Watchdogs ---

describe("createStreamWatchdogs", () => {
  it("resets raw-byte stall on bytes, disarms first-content stall on meaningful content, and enforces non-resettable total duration cap", () => {
    vi.useFakeTimers();

    // Case A: Raw byte stall resets on raw bytes, fires when silent.
    const firedA: WatchdogTimeoutError[] = [];
    const wA = createStreamWatchdogs({
      config: {
        rawByteStallMs: 1_000,
        firstContentStallMs: 5_000,
        totalCallDurationMs: 10_000,
      },
      onTimeout: err => firedA.push(err),
    });
    vi.advanceTimersByTime(700);
    wA.notifyRawBytes(10); // resets raw byte timer
    vi.advanceTimersByTime(700);
    expect(firedA).toHaveLength(0);
    vi.advanceTimersByTime(400);
    expect(firedA).toHaveLength(1);
    expect(firedA[0]!.kind).toBe("raw-byte-stall");
    wA.dispose();

    // Case B: Heartbeats keep raw-byte alive, but first-content stall still fires!
    const firedB: WatchdogTimeoutError[] = [];
    const wB = createStreamWatchdogs({
      config: {
        rawByteStallMs: 1_000,
        firstContentStallMs: 1_500,
        totalCallDurationMs: 10_000,
      },
      onTimeout: err => firedB.push(err),
    });
    vi.advanceTimersByTime(800);
    wB.notifyRawBytes(12); // heartbeat raw bytes, NO meaningful content
    vi.advanceTimersByTime(800);
    expect(firedB).toHaveLength(1);
    expect(firedB[0]!.kind).toBe("first-content-stall");
    wB.dispose();

    // Case C: Meaningful content disarms first-content stall; total duration cap never resets!
    const firedC: WatchdogTimeoutError[] = [];
    const wC = createStreamWatchdogs({
      config: {
        rawByteStallMs: 1_000,
        firstContentStallMs: 500,
        totalCallDurationMs: 2_500,
      },
      onTimeout: err => firedC.push(err),
    });
    vi.advanceTimersByTime(300);
    wC.notifyRawBytes(16);
    wC.notifyMeaningfulContent(); // permanently disarms first-content timer
    for (let i = 0; i < 3; i++) {
      vi.advanceTimersByTime(700);
      wC.notifyRawBytes(16);
    }
    // Total elapsed = 2400ms; neither raw-byte nor first-content fired.
    expect(firedC).toHaveLength(0);
    vi.advanceTimersByTime(200); // 2600ms > 2500ms total cap
    expect(firedC).toHaveLength(1);
    expect(firedC[0]!.kind).toBe("total-call-duration");
    wC.dispose();
  });
});

// --- 3. Raw Archive Writer Fidelity, Backpressure & Disk Failure Modes ---

describe("BoundedRawArchiveWriter & FileExternalObjectStreamWriter", () => {
  it("preserves exact byte order without truncation under strict backpressure and writes atomic file + meta.json", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ga-raw-archive-"));
    tempDirs.push(dir);

    const fileWriter = new FileExternalObjectStreamWriter({
      objectsDir: dir,
      conversationId: "conv-raw",
      objectType: "native-sse-log",
      contentType: "text/event-stream",
      objectId: "obj-1",
    });

    // Tiny bounded queue (8 bytes, 2 chunks) to force backpressure waiting without truncating.
    const writer = new BoundedRawArchiveWriter(fileWriter, {
      maxQueuedBytes: 8,
      maxQueuedChunks: 2,
    });

    const parts = [
      ": heartbeat\r\n\r\n",
      'event: content_block_delta\ndata: {"type":"thinking","signature":"sig-secret-123"}\n\n',
      'event: content_block_delta\ndata: {"type":"text","text":"hello world","unknown_field":{"nested":true}}\n\n',
    ];
    for (const part of parts) {
      await writer.write(encoder.encode(part));
    }

    const finished = await writer.finish({
      requestArchived: true,
      requestWriteFailed: false,
      streamCompletedCleanly: true,
      cancelled: false,
      secretBlocked: false,
    });

    expect(finished.captureState).toBe("complete");
    expect(finished.responseObjectId).toBe("obj-1");

    const rawOnDisk = await readFile(join(dir, "conv-raw", "obj-1"), "utf8");
    const expected = parts.join("");
    expect(rawOnDisk).toBe(expected);

    const metaOnDisk = JSON.parse(
      await readFile(join(dir, "conv-raw", "obj-1.meta.json"), "utf8"),
    ) as ExternalObjectMeta;
    expect(metaOnDisk.sha256).toBe(createHash("sha256").update(expected).digest("hex"));
    expect(metaOnDisk.byteLength).toBe(Buffer.byteLength(expected, "utf8"));
  });

  it("marks incomplete on cancel/secret-block/missing-request and write-failed on disk error", async () => {
    const objStore = new InMemoryObjectStore();

    // Cancelled after partial bytes -> retains verified safe prefix, captureState = incomplete.
    const w1 = new BoundedRawArchiveWriter(
      objStore.openStreamWriter({
        conversationId: "c1",
        objectType: "native-sse-log",
        contentType: "text/event-stream",
      }),
    );
    await w1.write(encoder.encode("data: safe-prefix\n\n"));
    const res1 = await w1.finish({
      requestArchived: true,
      requestWriteFailed: false,
      streamCompletedCleanly: false,
      cancelled: true,
      secretBlocked: false,
    });
    expect(res1.captureState).toBe("incomplete");
    expect(res1.responseObjectId).not.toBeNull();
    const saved1 = await objStore.readObject("c1", res1.responseObjectId!);
    expect(decoderUtf8.decode(saved1!.data)).toBe("data: safe-prefix\n\n");

    // Disk write error -> captureState = write-failed, no throw.
    objStore.failOnObjectTypes.add("native-sse-log");
    const w2 = new BoundedRawArchiveWriter(
      objStore.openStreamWriter({
        conversationId: "c1",
        objectType: "native-sse-log",
        contentType: "text/event-stream",
      }),
    );
    await w2.write(encoder.encode("data: chunk\n\n"));
    const res2 = await w2.finish({
      requestArchived: true,
      requestWriteFailed: false,
      streamCompletedCleanly: true,
      cancelled: false,
      secretBlocked: false,
    });
    expect(res2.captureState).toBe("write-failed");
    expect(res2.responseObjectId).toBeNull();
  });
});

// --- 4. RunStreamHub Coalescing, Hard Flush, Snapshot+Delta, Slow Subscriber & Disconnect Isolation ---

describe("RunStreamHub", () => {
  it("coalesces segment-delta, hard flushes before lifecycle/tool events, delivers snapshot+live deltas, and isolates client disconnect", async () => {
    const store = new InMemoryConversationStore();
    const conv = store.createConversation({ conversationId: "conv-hub" });
    const hub = new RunStreamHub({
      snapshotProvider: id => {
        const page = store.listMessages({ conversationId: id }, hub.getActiveRun(id));
        return {
          messages: page.messages,
          activeRun: page.activeRun,
          rawRetentionState: page.rawRetentionState,
        };
      },
      coalesceWindowMs: 30,
      maxBufferEvents: 8,
      postRunRetentionMs: 50,
    });

    const accepted = store.acceptTurn({
      conversationId: conv.conversationId,
      clientMessageId: "cm-1",
      sender: { kind: "user", userId: "u1" },
      parts: [
        {
          id: "u-1",
          seq: 1,
          kind: "text",
          text: "Hi",
          state: "completed",
          startedAt: 100,
          endedAt: 100,
        },
      ],
    });

    const runAbort = new AbortController();
    hub.registerRun({
      conversationId: conv.conversationId,
      runId: accepted.turnId,
      messageId: accepted.assistantMessage.messageId,
      abortController: runAbort,
      status: "streaming",
    });
    hub.publish(conv.conversationId, {
      type: "message-created",
      conversationId: conv.conversationId,
      message: accepted.assistantMessage,
    });

    // Emit deltas BEFORE subscriber connects -> snapshot MUST include them without losing first segment!
    hub.publish(conv.conversationId, {
      type: "segment-delta",
      conversationId: conv.conversationId,
      messageId: accepted.assistantMessage.messageId,
      runId: accepted.turnId,
      segmentId: "t1",
      kind: "text",
      delta: "Hel",
      segmentPatch: {
        id: "t1",
        seq: 1,
        kind: "text",
        text: "Hel",
        state: "streaming",
        startedAt: 200,
      },
    });
    hub.publish(conv.conversationId, {
      type: "segment-delta",
      conversationId: conv.conversationId,
      messageId: accepted.assistantMessage.messageId,
      runId: accepted.turnId,
      segmentId: "t1",
      kind: "text",
      delta: "lo",
    });

    const clientAbort = new AbortController();
    const response = hub.subscribe(conv.conversationId, 0, clientAbort.signal);

    // Emit two more deltas that should coalesce into ONE frame, then a tool status change (hard flush!).
    hub.publish(conv.conversationId, {
      type: "segment-delta",
      conversationId: conv.conversationId,
      messageId: accepted.assistantMessage.messageId,
      runId: accepted.turnId,
      segmentId: "t1",
      kind: "text",
      delta: " ",
    });
    hub.publish(conv.conversationId, {
      type: "segment-delta",
      conversationId: conv.conversationId,
      messageId: accepted.assistantMessage.messageId,
      runId: accepted.turnId,
      segmentId: "t1",
      kind: "text",
      delta: "world",
    });
    // Tool state change MUST hard-flush " world" BEFORE emitting tool delta, AND strip detailObjectId!
    hub.publish(conv.conversationId, {
      type: "segment-delta",
      conversationId: conv.conversationId,
      messageId: accepted.assistantMessage.messageId,
      runId: accepted.turnId,
      segmentId: "tool-1",
      kind: "tool",
      segmentPatch: {
        id: "tool-1",
        seq: 2,
        kind: "tool",
        origin: "server",
        callId: "c1",
        name: "web_search",
        state: "running",
        summaryText: "q",
        sources: [],
        startedAt: 300,
        detailObjectId: "MUST_BE_STRIPPED",
      } as Partial<PersistedToolMessageSegment>,
    });

    const events = await readAllSseEvents(
      response,
      ev => ev.type === "segment-delta" && ev.kind === "tool",
    );

    // Client disconnect via abort must NOT abort upstream runAbort!
    clientAbort.abort();
    expect(runAbort.signal.aborted).toBe(false);

    expect(events[0]!.type).toBe("snapshot");
    if (events[0]!.type === "snapshot") {
      const assistantInSnap = events[0]!.messages.find(
        m => m.messageId === accepted.assistantMessage.messageId,
      )!;
      expect(assistantInSnap.parts).toHaveLength(1);
      expect(
        assistantInSnap.parts[0]!.kind === "text" && assistantInSnap.parts[0]!.text,
      ).toBe("Hello");
    }

    // Subsequent deltas are contiguous from snapshot.streamSeq!
    const snapSeq = events[0]!.type === "snapshot" ? events[0]!.streamSeq : -1;
    expect(events[1]!.type).toBe("segment-delta");
    if (events[1]!.type === "segment-delta") {
      expect(events[1]!.fromSeq).toBe(snapSeq);
      expect(events[1]!.delta).toBe(" world"); // coalesced " " + "world"
    }
    expect(events[2]!.type).toBe("segment-delta");
    if (events[2]!.type === "segment-delta") {
      expect(events[2]!.kind).toBe("tool");
      expect(JSON.stringify(events[2])).not.toContain("MUST_BE_STRIPPED");
    }

    hub.completeRun(conv.conversationId, accepted.turnId);
    // Wait for post-run retention cleanup (50ms)
    await new Promise(resolve => setTimeout(resolve, 80));
    expect(hub.getBufferedEventsSince(conv.conversationId, 0)).toBeNull();
  });

  it("detaches slow subscribers without blocking upstream publish or healthy subscribers", async () => {
    const hub = new RunStreamHub({
      snapshotProvider: () => ({
        messages: [],
        activeRun: null,
        rawRetentionState: "active",
      }),
      coalesceWindowMs: 0,
      maxSubscriberQueueEvents: 2,
      maxSubscriberQueueBytes: 128,
    });

    const slowAbort = new AbortController();
    const fastAbort = new AbortController();
    // Never read from slowRes while publishing -> its desiredSize drops <= 0 and triggers detachment.
    const slowRes = hub.subscribe("c-slow", null, slowAbort.signal);
    const fastRes = hub.subscribe("c-slow", null, fastAbort.signal);

    // Start consuming fastRes concurrently while slowRes sits unread.
    const fastEventsPromise = readAllSseEvents(
      fastRes,
      ev => ev.type === "segment-delta" && ev.toSeq === 20,
    );

    // Publish 20 events; slow subscriber is detached without blocking pump or fast subscriber.
    for (let i = 0; i < 20; i++) {
      hub.publish("c-slow", {
        type: "segment-delta",
        conversationId: "c-slow",
        messageId: "m1",
        runId: "r1",
        segmentId: "s1",
        kind: "text",
        delta: `chunk-${i}-padding-to-exceed-watermark`,
      });
      await Promise.resolve();
    }

    const fastEvents = await fastEventsPromise;
    expect(fastEvents.length).toBe(21); // 1 snapshot + 20 deltas
    expect(fastEvents.at(-1)!.type).toBe("segment-delta");

    // Verify slow subscriber was closed/detached early (far fewer than 20 deltas).
    const slowEvents = await readAllSseEvents(slowRes);
    expect(slowEvents.length).toBeLessThan(20);

    slowAbort.abort();
    fastAbort.abort();
  });
});

// --- 5. Single-Turn Controller + TranslationExecutor End-to-End & Failure Modes ---

describe("SingleTurnController + TranslationExecutor", () => {
  function setupHarness(options: {
    proxyInvoke: (
      input: NativeProxyInvocationInput,
    ) => Promise<NativeProxyInvocationResult>;
    watchdogConfig?: WatchdogConfig;
    now?: () => number;
    onEncode?: (input: ChatEncodeInput) => void;
    prepareTurn?: () => Promise<void>;
  }) {
    const store = new InMemoryConversationStore();
    const objectStore = new InMemoryObjectStore();
    const commitQueue = new CommitQueue();
    const streamHub = new RunStreamHub({
      snapshotProvider: conversationId => {
        const page = store.listMessages(
          { conversationId },
          streamHub.getActiveRun(conversationId),
        );
        return {
          messages: page.messages,
          activeRun: page.activeRun,
          rawRetentionState: page.rawRetentionState,
        };
      },
      coalesceWindowMs: 16,
    });
    const proxyInvoker: INativeProxyInvoker = {
      invoke: options.proxyInvoke,
    };
    const translator = createStubTranslator("anthropic-messages", options.onEncode);
    const executor = new TranslationExecutor({
      store,
      objectStore,
      commitQueue,
      streamHub,
      proxyInvoker,
      translators: new Map([["anthropic-messages", translator]]),
      watchdogConfig: options.watchdogConfig,
      now: options.now,
    });
    const chatChangedReasons: string[][] = [];
    const controller = new SingleTurnController({
      store,
      commitQueue,
      streamHub,
      executor,
      prepareTurn: async () => {
        await options.prepareTurn?.();
        return { displayMetaBase: SAMPLE_DISPLAY_META_BASE };
      },
      onChatChanged: reasons => chatChangedReasons.push([...reasons]),
      now: options.now,
    });
    const conv = store.createConversation({ conversationId: "conv-1" });
    return {
      store,
      objectStore,
      commitQueue,
      streamHub,
      executor,
      controller,
      conv,
      chatChangedReasons,
    };
  }

  it("handles single-turn send, real-time streaming, verbatim raw archive, ordered CommitQueue, zero secret/pointer leaks, and clientMessageId dedupe", async () => {
    let clock = 50_000;
    const rawSsePayloads = [
      ": keepalive-comment\n\n",
      sseFrame({
        events: [{ kind: "reasoning", key: "r1", mode: "full", delta: "Analyzing..." }],
      }),
      sseFrame({
        events: [
          { kind: "reasoning", key: "r1", mode: "full", delta: " done", done: true },
          {
            kind: "tool",
            key: "tool-1",
            origin: "server",
            callId: "srv-1",
            name: "web_search",
            state: "completed",
            summaryText: "Searched weather",
            sources: [{ url: "https://weather.example", title: "Weather" }],
            detailPayload: {
              callId: "srv-1",
              name: "web_search",
              origin: "server",
              input: { query: "weather" },
              output: { rawHtml: "<html>very long output</html>" },
            },
          },
        ],
      }),
      sseFrame({
        events: [
          { kind: "text", key: "t1", delta: "It is " },
          { kind: "text", key: "t1", delta: "sunny.", done: true },
          {
            kind: "usage",
            usage: {
              tokensIn: 120,
              tokensOut: 45,
              tokensCacheRead: 20,
              tokensCacheWrite: 0,
              tokensReasoning: 15,
              provenance: "provider",
            },
          },
        ],
        stopReason: "stop",
        finishReason: "end_turn",
        // Also populate summary.toolDetails keyed by provider callId (matching real decoders)
        // to verify zero duplicate tool-call-detail writes!
        toolDetails: {
          "srv-1": {
            callId: "srv-1",
            name: "web_search",
            origin: "server",
            input: { query: "weather" },
            output: { rawHtml: "<html>very long output</html>" },
          },
        },
        continuation: {
          protocol: "anthropic-messages",
          bindingFingerprint: {
            providerId: "anthropic",
            offeringId: "anthropic-api",
            accountId: "acc-1",
            protocol: "anthropic-messages",
            upstreamModelId: "claude-sonnet-4",
            bindingRevision: "b-1",
          },
          nativeItems: [
            {
              type: "thinking",
              thinking: "Analyzing... done",
              signature: "COT_SIGNATURE_SECRET_XYZ",
              encrypted_content: "ENCRYPTED_BLOB_ABC",
            },
          ],
        },
        endedCleanly: true,
      }),
    ];
    const expectedVerbatimSse = rawSsePayloads.join("");

    const h = setupHarness({
      now: () => (clock += 500),
      prepareTurn: async () => {
        // Simulate 5 seconds of prepareChat work (MUST be excluded from response timing!).
        clock += 5_000;
      },
      proxyInvoke: async input => {
        input.onTransportAttempt("send");
        await input.onPreparedDispatch({
          credentialFreeBody: {
            ...input.nativeBody,
            compiled: true,
          },
          promptSnapshotHash: "sha256-prompt",
          upstreamModelId: "claude-sonnet-4",
          bindingRevision: "b-1",
          offeringId: "anthropic-api",
        });

        const stream = new ReadableStream<Uint8Array>({
          async start(controller) {
            for (const frame of rawSsePayloads) {
              controller.enqueue(encoder.encode(frame));
              await new Promise(resolve => setTimeout(resolve, 5));
            }
            controller.close();
          },
        });
        return {
          httpStatus: 200,
          contentType: "text/event-stream; charset=utf-8",
          body: stream,
        };
      },
    });

    // Make tool-call-detail write slower than text commit to prove CommitQueue preserves order!
    h.objectStore.writeDelayByType.set("tool-call-detail", 25);

    const sendRes = h.controller.sendMessage({
      conversationId: h.conv.conversationId,
      instanceId: "inst-1",
      contextId: "ctx-1",
      clientMessageId: "client-msg-1",
      parts: [{ kind: "text", text: "What is the weather?" }],
      selection: SAMPLE_SELECTION,
      expectedSettingsRevision: "s-1",
      expectedBindingRevision: "b-1",
    });

    // Duplicate send with same clientMessageId returns deduplicated without starting a new run!
    const dupRes = h.controller.sendMessage({
      conversationId: h.conv.conversationId,
      instanceId: "inst-1",
      contextId: "ctx-1",
      clientMessageId: "client-msg-1",
      parts: [{ kind: "text", text: "What is the weather?" }],
      selection: SAMPLE_SELECTION,
      expectedSettingsRevision: "s-1",
      expectedBindingRevision: "b-1",
    });
    expect(dupRes.deduplicated).toBe(true);
    expect(dupRes.runId).toBe(sendRes.runId);

    // Subscribe to live stream
    const subAbort = new AbortController();
    const sseRes = h.streamHub.subscribe(
      h.conv.conversationId,
      sendRes.streamCursor,
      subAbort.signal,
    );
    const [streamEvents, finalized] = await Promise.all([
      readAllSseEvents(sseRes, ev => ev.type === "message-finalized"),
      h.controller.waitForRun(sendRes.runId),
    ]);
    subAbort.abort();

    expect(finalized).not.toBeNull();
    expect(finalized!.status).toBe("completed");
    expect(h.store.finalizeRunCount).toBe(1);
    expect(h.store.finalizedCalls).toHaveLength(1);

    const call = h.store.finalizedCalls[0]!;
    expect(call.objectCaptureState).toBe("complete");
    expect(call.transportAttemptCount).toBe(1);
    expect(call.authRefreshCount).toBe(0);
    expect(call.stopReasonNormalized).toBe("stop");
    expect(call.responseObjectId).toBeTruthy();
    expect(call.continuationObjectId).toBeTruthy();
    expect(call.toolDetailObjectIds).toHaveLength(1);

    // Verify raw SSE archive matches verbatim byte-for-byte!
    const archivedSse = await h.objectStore.readObject(
      h.conv.conversationId,
      call.responseObjectId!,
    );
    expect(decoderUtf8.decode(archivedSse!.data)).toBe(expectedVerbatimSse);

    // Verify CommitQueue committed strictly in monotonic revision order (no skipped/out-of-order revisions).
    for (let i = 1; i < h.store.segmentCommitLog.length; i++) {
      expect(h.store.segmentCommitLog[i]!.expectedRevision).toBe(
        h.store.segmentCommitLog[i - 1]!.newRevision,
      );
    }

    // Verify persisted segment keeps internal detailObjectId, while public DTO & all SSE events strip it & all signatures!
    const storedAssistant = h.store.getMessage(sendRes.assistantMessage.messageId)!;
    const storedTool = storedAssistant.parts.find(
      p => p.kind === "tool",
    ) as PersistedToolMessageSegment;
    expect(storedTool.detailObjectId).toBe(call.toolDetailObjectIds![0]);

    const serializedPublicMessage = JSON.stringify(finalized);
    const serializedAllStreamEvents = JSON.stringify(streamEvents);
    for (const leaked of [
      "detailObjectId",
      "COT_SIGNATURE_SECRET_XYZ",
      "ENCRYPTED_BLOB_ABC",
      "very long output",
    ]) {
      expect(serializedPublicMessage).not.toContain(leaked);
      expect(serializedAllStreamEvents).not.toContain(leaked);
    }

    // Verify timing invariants: prepareChat 5s gap excluded; reasoning <= workSpan <= responseDurationMs.
    expect(finalized!.displayMeta!.responseStartedAt).toBeGreaterThanOrEqual(55_000);
    const textSeg = finalized!.parts.find(p => p.kind === "text")!;
    const reasoningSeg = finalized!.parts.find(p => p.kind === "reasoning")!;
    const workSpanMs = finalized!.displayMeta!.workSpanDurationsMs![textSeg.id]!;
    const totalMs = finalized!.displayMeta!.responseDurationMs!;
    expect(
      reasoningSeg.kind === "reasoning" && reasoningSeg.durationMs! <= workSpanMs,
    ).toBe(true);
    expect(workSpanMs <= totalMs).toBe(true);
  });

  it("handles explicit stop (preserving received segments + cancelled) and proves client disconnect does NOT cancel upstream", async () => {
    let releaseSecondChunk!: () => void;
    const secondChunkGate = new Promise<void>(resolve => {
      releaseSecondChunk = resolve;
    });
    let firstChunkSent!: () => void;
    const firstChunkReady = new Promise<void>(resolve => {
      firstChunkSent = resolve;
    });

    const h = setupHarness({
      proxyInvoke: async input => {
        input.onTransportAttempt("send");
        await input.onPreparedDispatch({
          credentialFreeBody: input.nativeBody,
          upstreamModelId: "claude-sonnet-4",
          bindingRevision: "b-1",
        });
        const stream = new ReadableStream<Uint8Array>({
          async start(controller) {
            controller.enqueue(
              encoder.encode(
                sseFrame({
                  events: [{ kind: "text", key: "t1", delta: "Partial answer" }],
                }),
              ),
            );
            firstChunkSent();
            await secondChunkGate;
            if (!input.signal.aborted) {
              controller.enqueue(
                encoder.encode(
                  sseFrame({
                    events: [
                      { kind: "text", key: "t1", delta: " continued", done: true },
                    ],
                    stopReason: "stop",
                    endedCleanly: true,
                  }),
                ),
              );
              controller.close();
            }
          },
        });
        return {
          httpStatus: 200,
          contentType: "text/event-stream",
          body: stream,
        };
      },
    });

    const sendRes = h.controller.sendMessage({
      conversationId: h.conv.conversationId,
      instanceId: "inst-1",
      contextId: "ctx-1",
      clientMessageId: "cm-stop",
      parts: [{ kind: "text", text: "Long story" }],
      selection: SAMPLE_SELECTION,
      expectedSettingsRevision: "s-1",
      expectedBindingRevision: "b-1",
    });

    const subAbort = new AbortController();
    const subRes = h.streamHub.subscribe(
      h.conv.conversationId,
      sendRes.streamCursor,
      subAbort.signal,
    );
    await firstChunkReady;
    await new Promise(resolve => setTimeout(resolve, 30));

    // Client disconnects -> MUST NOT stop upstream run!
    subAbort.abort();
    await subRes.body?.cancel().catch(() => undefined);
    expect(h.streamHub.getActiveRun(h.conv.conversationId)).not.toBeNull();

    // Now user explicitly clicks Stop!
    expect(h.controller.stopRun(h.conv.conversationId, sendRes.runId)).toBe(true);
    releaseSecondChunk();

    const finalized = await h.controller.waitForRun(sendRes.runId);
    expect(finalized!.status).toBe("cancelled");
    const textPart = finalized!.parts.find(p => p.kind === "text");
    expect(textPart?.kind === "text" && textPart.text).toBe("Partial answer");
    expect(
      finalized!.parts.some(p => p.kind === "notice" && p.code === "cancelled"),
    ).toBe(true);
    expect(h.store.finalizedCalls[0]!.objectCaptureState).toBe("incomplete");
    expect(h.store.finalizedCalls[0]!.stopReasonNormalized).toBe("cancelled");
  });

  it("handles SecretGuard block mid-stream (retaining only verified safe bytes as incomplete) and disk write-failed (still saving displayable content)", async () => {
    // Part A: SecretGuard blocks mid-stream -> incomplete, safe prefix only, zero secret leaked.
    const hSecret = setupHarness({
      proxyInvoke: async input => {
        input.onTransportAttempt("send");
        await input.onPreparedDispatch({
          credentialFreeBody: input.nativeBody,
          upstreamModelId: "claude-sonnet-4",
          bindingRevision: "b-1",
        });
        let sent = 0;
        const stream = new ReadableStream<Uint8Array>({
          pull(controller) {
            if (sent === 0) {
              sent += 1;
              controller.enqueue(
                encoder.encode(
                  sseFrame({
                    events: [{ kind: "text", key: "t1", delta: "Safe prefix " }],
                  }),
                ),
              );
              return;
            }
            // SecretGuard in native proxy rejects before yielding the unsafe chunk!
            controller.error(new AppError("upstream", "无法安全转发模型响应"));
          },
        });
        return { httpStatus: 200, contentType: "text/event-stream", body: stream };
      },
    });

    const sendSecret = hSecret.controller.sendMessage({
      conversationId: hSecret.conv.conversationId,
      instanceId: "inst-1",
      contextId: "ctx-1",
      clientMessageId: "cm-secret",
      parts: [{ kind: "text", text: "Echo secret" }],
      selection: SAMPLE_SELECTION,
      expectedSettingsRevision: "s-1",
      expectedBindingRevision: "b-1",
    });
    const finSecret = await hSecret.controller.waitForRun(sendSecret.runId);
    expect(finSecret!.status).toBe("failed");
    expect(finSecret!.error?.code).toBe("secret-guard");
    expect(hSecret.store.finalizedCalls[0]!.objectCaptureState).toBe("incomplete");
    const safeArchive = await hSecret.objectStore.readObject(
      hSecret.conv.conversationId,
      hSecret.store.finalizedCalls[0]!.responseObjectId!,
    );
    expect(decoderUtf8.decode(safeArchive!.data)).toContain("Safe prefix ");

    // Part B: Disk write fails for native-sse-log -> objectCaptureState = write-failed,
    // while displayable text & usage are STILL saved to SQLite!
    const hWriteFail = setupHarness({
      proxyInvoke: async input => {
        input.onTransportAttempt("send");
        await input.onPreparedDispatch({
          credentialFreeBody: input.nativeBody,
          upstreamModelId: "claude-sonnet-4",
          bindingRevision: "b-1",
        });
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                sseFrame({
                  events: [
                    { kind: "text", key: "t1", delta: "Still visible!", done: true },
                    {
                      kind: "usage",
                      usage: {
                        tokensIn: 10,
                        tokensOut: 5,
                        tokensCacheRead: null,
                        tokensCacheWrite: null,
                        tokensReasoning: null,
                        provenance: "provider",
                      },
                    },
                  ],
                  stopReason: "stop",
                  endedCleanly: true,
                }),
              ),
            );
            controller.close();
          },
        });
        return { httpStatus: 200, contentType: "text/event-stream", body: stream };
      },
    });
    hWriteFail.objectStore.failOnObjectTypes.add("native-sse-log");

    const sendFail = hWriteFail.controller.sendMessage({
      conversationId: hWriteFail.conv.conversationId,
      instanceId: "inst-1",
      contextId: "ctx-1",
      clientMessageId: "cm-diskfail",
      parts: [{ kind: "text", text: "Hello" }],
      selection: SAMPLE_SELECTION,
      expectedSettingsRevision: "s-1",
      expectedBindingRevision: "b-1",
    });
    const finWriteFail = await hWriteFail.controller.waitForRun(sendFail.runId);
    expect(finWriteFail!.status).toBe("completed");
    expect(finWriteFail!.parts.find(p => p.kind === "text")).toMatchObject({
      text: "Still visible!",
    });
    expect(finWriteFail!.usageSummary?.tokensOut).toBe(5);
    expect(hWriteFail.store.finalizedCalls[0]!.objectCaptureState).toBe("write-failed");
  });

  it("triggers first-content watchdog when upstream only sends heartbeats and appends interrupted notice", async () => {
    const h = setupHarness({
      watchdogConfig: {
        rawByteStallMs: 500,
        firstContentStallMs: 60,
        totalCallDurationMs: 2_000,
      },
      proxyInvoke: async input => {
        input.onTransportAttempt("send");
        await input.onPreparedDispatch({
          credentialFreeBody: input.nativeBody,
          upstreamModelId: "claude-sonnet-4",
          bindingRevision: "b-1",
        });
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            const iv = setInterval(() => {
              if (input.signal.aborted) {
                clearInterval(iv);
                return;
              }
              try {
                controller.enqueue(encoder.encode(": ping\n\n"));
              } catch {
                clearInterval(iv);
              }
            }, 15);
            input.signal.addEventListener("abort", () => clearInterval(iv), {
              once: true,
            });
          },
        });
        return { httpStatus: 200, contentType: "text/event-stream", body: stream };
      },
    });

    const sendRes = h.controller.sendMessage({
      conversationId: h.conv.conversationId,
      instanceId: "inst-1",
      contextId: "ctx-1",
      clientMessageId: "cm-wd",
      parts: [{ kind: "text", text: "Stall test" }],
      selection: SAMPLE_SELECTION,
      expectedSettingsRevision: "s-1",
      expectedBindingRevision: "b-1",
    });

    const finalized = await h.controller.waitForRun(sendRes.runId);
    expect(finalized!.status).toBe("incomplete");
    expect(finalized!.error?.code).toBe("watchdog-timeout");
    expect(
      finalized!.parts.some(p => p.kind === "notice" && p.code === "interrupted"),
    ).toBe(true);
    expect(h.store.finalizedCalls[0]!.stopReasonNormalized).toBe("interrupted");
    expect(h.store.finalizedCalls[0]!.objectCaptureState).toBe("incomplete");
  });

  it("emits single-turn notices for length, content-filter, tool-calls, and pause-turn", async () => {
    for (const stopReason of [
      "length",
      "content-filter",
      "tool-calls",
      "pause-turn",
    ] as const) {
      const h = setupHarness({
        proxyInvoke: async input => {
          input.onTransportAttempt("send");
          await input.onPreparedDispatch({
            credentialFreeBody: input.nativeBody,
            upstreamModelId: "claude-sonnet-4",
            bindingRevision: "b-1",
          });
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                encoder.encode(
                  sseFrame({
                    events: [{ kind: "text", key: "t1", delta: "Output", done: true }],
                    stopReason,
                    endedCleanly: true,
                  }),
                ),
              );
              controller.close();
            },
          });
          return { httpStatus: 200, contentType: "text/event-stream", body: stream };
        },
      });
      const res = h.controller.sendMessage({
        conversationId: h.conv.conversationId,
        instanceId: "inst-1",
        contextId: "ctx-1",
        clientMessageId: `cm-${stopReason}`,
        parts: [{ kind: "text", text: "test" }],
        selection: SAMPLE_SELECTION,
        expectedSettingsRevision: "s-1",
        expectedBindingRevision: "b-1",
      });
      const finalized = await h.controller.waitForRun(res.runId);
      expect(
        finalized!.parts.some(p => p.kind === "notice" && p.code === stopReason),
      ).toBe(true);
    }
  });
});

// --- 6. Multi-Step Host Simulation (Acceptance Items 5 & 6) ---

describe("Multi-step host simulation via IConversationStore + ITranslationExecutor + IRunStreamHub", () => {
  it("drives tool-call -> pause_turn -> transient retry -> final text updating the SAME assistant message, settling each call independently, sealing ONCE, using in-memory continuationState without reading historical continuation objects", async () => {
    let clock = 100_000;
    const store = new InMemoryConversationStore();
    const objectStore = new InMemoryObjectStore();
    const commitQueue = new CommitQueue();
    const streamHub = new RunStreamHub({
      snapshotProvider: conversationId => {
        const page = store.listMessages(
          { conversationId },
          streamHub.getActiveRun(conversationId),
        );
        return {
          messages: page.messages,
          activeRun: page.activeRun,
          rawRetentionState: page.rawRetentionState,
        };
      },
      coalesceWindowMs: 0,
    });

    const receivedEncodeInputs: ChatEncodeInput[] = [];
    const translator = createStubTranslator("anthropic-messages", encodeInput => {
      receivedEncodeInputs.push(encodeInput);
    });

    let callCounter = 0;
    const proxyInvoker: INativeProxyInvoker = {
      async invoke(
        input: NativeProxyInvocationInput,
      ): Promise<NativeProxyInvocationResult> {
        callCounter += 1;
        input.onTransportAttempt("send");
        await input.onPreparedDispatch({
          credentialFreeBody: input.nativeBody,
          upstreamModelId: "claude-sonnet-4",
          bindingRevision: "b-1",
          offeringId: "anthropic-api",
        });

        // Call 1: reasoning + local tool call
        if (callCounter === 1) {
          const cont1: StoredContinuationState = {
            protocol: "anthropic-messages",
            bindingFingerprint: {
              providerId: "anthropic",
              offeringId: "anthropic-api",
              accountId: "acc-1",
              protocol: "anthropic-messages",
              upstreamModelId: "claude-sonnet-4",
              bindingRevision: "b-1",
            },
            nativeItems: [
              { type: "thinking", thinking: "Step 1 plan", signature: "SIG_STEP_1" },
              {
                type: "tool_use",
                id: "tc-1",
                name: "read_file",
                input: { path: "a.ts" },
              },
            ],
          };
          const body = new ReadableStream<Uint8Array>({
            start(c) {
              c.enqueue(
                encoder.encode(
                  sseFrame({
                    events: [
                      {
                        kind: "reasoning",
                        key: "r",
                        mode: "full",
                        delta: "Need file",
                        done: true,
                      },
                      {
                        kind: "tool",
                        key: "tc-1",
                        origin: "local",
                        callId: "tc-1",
                        name: "read_file",
                        state: "pending",
                        summaryText: "read a.ts",
                        sources: [],
                        inputPreview: '{"path":"a.ts"}',
                      },
                      {
                        kind: "usage",
                        usage: {
                          tokensIn: 100,
                          tokensOut: 30,
                          tokensCacheRead: 0,
                          tokensCacheWrite: 0,
                          tokensReasoning: 10,
                          provenance: "provider",
                        },
                      },
                    ],
                    pendingLocalToolCalls: [
                      {
                        callId: "tc-1",
                        name: "read_file",
                        rawArguments: '{"path":"a.ts"}',
                        parsedArguments: { path: "a.ts" },
                      },
                    ],
                    continuation: cont1,
                    stopReason: "tool-calls",
                    finishReason: "tool_use",
                    endedCleanly: true,
                  }),
                ),
              );
              c.close();
            },
          });
          return { httpStatus: 200, contentType: "text/event-stream", body };
        }

        // Call 2: pause_turn continuation
        if (callCounter === 2) {
          const cont2: StoredContinuationState = {
            protocol: "anthropic-messages",
            bindingFingerprint: {
              providerId: "anthropic",
              offeringId: "anthropic-api",
              accountId: "acc-1",
              protocol: "anthropic-messages",
              upstreamModelId: "claude-sonnet-4",
              bindingRevision: "b-1",
            },
            nativeItems: [
              { type: "text", text: "Checking further..." },
              {
                type: "server_tool_use",
                id: "st-1",
                name: "web_search",
                encrypted_content: "ENC_2",
              },
            ],
          };
          const body = new ReadableStream<Uint8Array>({
            start(c) {
              c.enqueue(
                encoder.encode(
                  sseFrame({
                    events: [
                      {
                        kind: "text",
                        key: "t",
                        delta: "Checking further...",
                        done: true,
                      },
                      {
                        kind: "usage",
                        usage: {
                          tokensIn: 150,
                          tokensOut: 20,
                          tokensCacheRead: 50,
                          tokensCacheWrite: 0,
                          tokensReasoning: null,
                          provenance: "provider",
                        },
                      },
                    ],
                    requiresPauseTurnContinuation: true,
                    continuation: cont2,
                    stopReason: "pause-turn",
                    finishReason: "pause_turn",
                    endedCleanly: true,
                  }),
                ),
              );
              c.close();
            },
          });
          return { httpStatus: 200, contentType: "text/event-stream", body };
        }

        // Call 3: Step 3 attempt 1 -> transient broken stream (retryable!)
        if (callCounter === 3) {
          const body = new ReadableStream<Uint8Array>({
            start(c) {
              c.error(new Error("ECONNRESET"));
            },
          });
          return { httpStatus: 200, contentType: "text/event-stream", body };
        }

        // Call 4: Step 3 attempt 2 -> final text answer!
        const body = new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(
              encoder.encode(
                sseFrame({
                  events: [
                    {
                      kind: "text",
                      key: "t",
                      delta: "Final verified answer.",
                      done: true,
                    },
                    {
                      kind: "usage",
                      usage: {
                        tokensIn: 180,
                        tokensOut: 25,
                        tokensCacheRead: 80,
                        tokensCacheWrite: 0,
                        tokensReasoning: null,
                        provenance: "provider",
                      },
                    },
                  ],
                  stopReason: "stop",
                  finishReason: "end_turn",
                  endedCleanly: true,
                }),
              ),
            );
            c.close();
          },
        });
        return { httpStatus: 200, contentType: "text/event-stream", body };
      },
    };

    const executor = new TranslationExecutor({
      store,
      objectStore,
      commitQueue,
      streamHub,
      proxyInvoker,
      translators: new Map([["anthropic-messages", translator]]),
      now: () => (clock += 1_000),
    });

    // Host creates conversation, accepts turn, subscribes to stream.
    const conv = store.createConversation({ conversationId: "conv-agent" });
    const accepted = store.acceptTurn({
      conversationId: conv.conversationId,
      clientMessageId: "agent-turn-1",
      sender: { kind: "user", userId: "u1" },
      parts: [
        {
          id: "u-1",
          seq: 1,
          kind: "text",
          text: "Inspect a.ts and summarize",
          state: "completed",
          startedAt: clock,
          endedAt: clock,
        },
      ],
    });
    const runId = accepted.turnId;
    const assistantId = accepted.assistantMessage.messageId;
    const runAbort = new AbortController();

    streamHub.registerRun({
      conversationId: conv.conversationId,
      runId,
      messageId: assistantId,
      abortController: runAbort,
      status: "pending",
    });
    streamHub.publish(conv.conversationId, {
      type: "message-created",
      conversationId: conv.conversationId,
      message: accepted.assistantMessage,
    });

    const subAbort = new AbortController();
    const sseRes = streamHub.subscribe(conv.conversationId, 0, subAbort.signal);
    const streamEventsPromise = readAllSseEvents(
      sseRes,
      ev => ev.type === "message-finalized",
    );

    const historyMessages = [accepted.userMessage];

    // --- Step 1: tool call ---
    const step1 = await executor.executeStep({
      conversationId: conv.conversationId,
      workspaceId: conv.workspaceId,
      messageId: assistantId,
      turnId: runId,
      stepId: "step-1",
      stepIndex: 0,
      attemptIndex: 1,
      selection: SAMPLE_SELECTION,
      expectedSettingsRevision: "s-1",
      expectedBindingRevision: "b-1",
      localTools: [{ name: "read_file", description: "Read a file" }],
      historyMessages,
      displayMetaBase: SAMPLE_DISPLAY_META_BASE,
      initialMessageRevision: accepted.assistantMessage.revision,
      signal: runAbort.signal,
    });

    expect(step1.status).toBe("completed");
    expect(step1.stopReason).toBe("tool-calls");
    expect(step1.pendingLocalToolCalls).toHaveLength(1);
    expect(step1.continuationState).not.toBeNull();
    // Message MUST remain open (NOT finalized by executeStep!) and local tool stays pending!
    expect(store.finalizeRunCount).toBe(0);
    expect(store.getMessage(assistantId)!.completedAt).toBeUndefined();
    const pendingToolSeg = step1.persistedSegments!.find(s => s.kind === "tool");
    expect(pendingToolSeg?.kind === "tool" && pendingToolSeg.state).toBe("pending");

    // Host executes local tool offline and updates the tool segment on the SAME assistant message.
    const updatedAfterTool = step1.persistedSegments!.map(seg =>
      seg.kind === "tool" && seg.callId === "tc-1"
        ? {
            ...seg,
            state: "completed" as const,
            outputPreview: "export const x = 42;",
            endedAt: (clock += 500),
            durationMs: 1_000,
          }
        : seg,
    );
    const toolCommitted = store.commitSegmentSnapshot({
      conversationId: conv.conversationId,
      messageId: assistantId,
      expectedRevision: step1.messageRevision!,
      parts: updatedAfterTool,
      status: "streaming",
    });

    // --- Step 2: pass in-memory continuationState + pairedToolResults (NO DB/object read!) -> pause_turn ---
    const step2 = await executor.executeStep({
      conversationId: conv.conversationId,
      workspaceId: conv.workspaceId,
      messageId: assistantId,
      turnId: runId,
      stepId: "step-2",
      stepIndex: 1,
      attemptIndex: 1,
      selection: SAMPLE_SELECTION,
      expectedSettingsRevision: "s-1",
      expectedBindingRevision: "b-1",
      localTools: [{ name: "read_file", description: "Read a file" }],
      historyMessages,
      priorContinuation: step1.continuationState,
      pairedToolResults: [
        { callId: "tc-1", name: "read_file", output: "export const x = 42;" },
      ],
      displayMetaBase: SAMPLE_DISPLAY_META_BASE,
      responseStartedAt: step1.displayMeta!.responseStartedAt,
      initialMessageRevision: toolCommitted.revision,
      initialSegments: updatedAfterTool,
      signal: runAbort.signal,
    });

    expect(step2.status).toBe("completed");
    expect(step2.requiresPauseTurnContinuation).toBe(true);
    expect(step2.continuationState).not.toBeNull();
    expect(receivedEncodeInputs[1]!.priorContinuation).toBe(step1.continuationState);
    expect(store.finalizeRunCount).toBe(0);

    // --- Step 3 Attempt 1: transient failure ---
    const step3Attempt1 = await executor.executeStep({
      conversationId: conv.conversationId,
      workspaceId: conv.workspaceId,
      messageId: assistantId,
      turnId: runId,
      stepId: "step-3",
      stepIndex: 2,
      attemptIndex: 1,
      selection: SAMPLE_SELECTION,
      expectedSettingsRevision: "s-1",
      expectedBindingRevision: "b-1",
      localTools: [],
      historyMessages,
      priorContinuation: step2.continuationState,
      displayMetaBase: SAMPLE_DISPLAY_META_BASE,
      responseStartedAt: step1.displayMeta!.responseStartedAt,
      initialMessageRevision: step2.messageRevision,
      initialSegments: step2.persistedSegments,
      signal: runAbort.signal,
    });
    expect(step3Attempt1.status).toBe("incomplete");
    expect(store.finalizeRunCount).toBe(0);

    // --- Step 3 Attempt 2 (retry): succeeds with final text ---
    const step3Attempt2 = await executor.executeStep({
      conversationId: conv.conversationId,
      workspaceId: conv.workspaceId,
      messageId: assistantId,
      turnId: runId,
      stepId: "step-3",
      stepIndex: 2,
      attemptIndex: 2,
      selection: SAMPLE_SELECTION,
      expectedSettingsRevision: "s-1",
      expectedBindingRevision: "b-1",
      localTools: [],
      historyMessages,
      priorContinuation: step2.continuationState,
      displayMetaBase: SAMPLE_DISPLAY_META_BASE,
      responseStartedAt: step1.displayMeta!.responseStartedAt,
      initialMessageRevision: step3Attempt1.messageRevision,
      initialSegments: step3Attempt1.persistedSegments,
      signal: runAbort.signal,
    });
    expect(step3Attempt2.status).toBe("completed");
    expect(step3Attempt2.stopReason).toBe("stop");
    expect(receivedEncodeInputs[3]!.priorContinuation).toBe(step2.continuationState);

    // Host drains CommitQueue and seals the SAME assistant message ONCE!
    await commitQueue.drain(`${conv.conversationId}:${assistantId}`);
    const latestStored = store.getMessage(assistantId)!;
    const finalAcc = new SegmentAccumulator({
      initialSegments: step3Attempt2.persistedSegments,
      initialWorkSpanDurationsMs: step3Attempt2.displayMeta?.workSpanDurationsMs,
      responseStartedAt: step1.displayMeta!.responseStartedAt,
    });
    finalAcc.finalizeRunTiming("completed", (clock += 500));

    const finalized = store.finalizeRun({
      conversationId: conv.conversationId,
      messageId: assistantId,
      turnId: runId,
      expectedRevision: latestStored.revision,
      status: "completed",
      parts: finalAcc.getPersistedSegments(),
      displayMeta: finalAcc.buildDisplayMeta(SAMPLE_DISPLAY_META_BASE, true),
      usageSummary: latestStored.usageSummary,
    });
    streamHub.publish(conv.conversationId, {
      type: "message-finalized",
      conversationId: conv.conversationId,
      messageId: assistantId,
      runId,
      message: finalized.message,
    });
    streamHub.completeRun(conv.conversationId, runId);

    const streamEvents = await streamEventsPromise;
    subAbort.abort();

    // Verify Acceptance items 5 & 6:
    // 1. 4 distinct CallAttempts settled independently; turn sealed ONCE!
    expect(store.finalizedCalls).toHaveLength(4);
    expect(new Set(store.finalizedCalls.map(c => c.callId)).size).toBe(4);
    expect(store.finalizeRunCount).toBe(1);

    // 2. Host completed all same-turn next steps WITHOUT reading historical continuation objects!
    expect(objectStore.readCalls).toHaveLength(0);

    // 3. Same assistant message accumulated reasoning + completed local tool + step2 text + step3 final text!
    const parts = finalized.message.parts;
    expect(parts.some(p => p.kind === "reasoning" && p.text === "Need file")).toBe(true);
    expect(parts.some(p => p.kind === "tool" && p.state === "completed")).toBe(true);
    expect(parts.some(p => p.kind === "text" && p.text === "Checking further...")).toBe(
      true,
    );
    expect(
      parts.some(p => p.kind === "text" && p.text === "Final verified answer."),
    ).toBe(true);

    // 4. Aggregated usage across all steps: 100+150+180 = 430 in, 30+20+25 = 75 out!
    expect(finalized.message.usageSummary?.tokensIn).toBe(430);
    expect(finalized.message.usageSummary?.tokensOut).toBe(75);
    expect(finalized.message.usageSummary?.tokensCacheRead).toBe(130);

    // 5. Zero signatures, encrypted blocks, or internal pointers leaked publicly!
    const pubJson = JSON.stringify({ message: finalized.message, streamEvents });
    expect(pubJson).not.toContain("SIG_STEP_1");
    expect(pubJson).not.toContain("ENC_2");
    expect(pubJson).not.toContain("detailObjectId");
  });

  it("handles DecodedNativeEvent kind='local-tool-call' on pure tool-calling steps: disarms first-content watchdog, records ttftMs, creates pending local tool segment, and attaches detailObjectId internally only", async () => {
    const store = new InMemoryConversationStore();
    const objectStore = new InMemoryObjectStore();
    const commitQueue = new CommitQueue();
    const streamHub = new RunStreamHub({
      snapshotProvider: conversationId => {
        const page = store.listMessages(
          { conversationId },
          streamHub.getActiveRun(conversationId),
        );
        return {
          messages: page.messages,
          activeRun: page.activeRun,
          rawRetentionState: page.rawRetentionState,
        };
      },
      coalesceWindowMs: 0,
    });

    const longArgs = JSON.stringify({ path: "src/index.ts", payload: "x".repeat(400) });
    const proxyInvoker: INativeProxyInvoker = {
      async invoke(input) {
        input.onTransportAttempt("send");
        await input.onPreparedDispatch({
          credentialFreeBody: input.nativeBody,
          upstreamModelId: "claude-sonnet-4",
          bindingRevision: "b-1",
          offeringId: "anthropic-api",
        });

        const body = new ReadableStream<Uint8Array>({
          async start(controller) {
            // Emit local-tool-call quickly (disarms 80ms first-content watchdog).
            await new Promise(resolve => setTimeout(resolve, 20));
            controller.enqueue(
              encoder.encode(
                sseFrame({
                  events: [
                    {
                      kind: "local-tool-call",
                      callId: "call_local_42",
                      name: "edit_file",
                      rawArguments: longArgs,
                    },
                  ],
                }),
              ),
            );
            // Wait past firstContentStallMs (80ms) before finishing — must NOT trip watchdog!
            await new Promise(resolve => setTimeout(resolve, 110));
            controller.enqueue(
              encoder.encode(
                sseFrame({
                  pendingLocalToolCalls: [
                    {
                      callId: "call_local_42",
                      name: "edit_file",
                      rawArguments: longArgs,
                    },
                  ],
                  toolDetails: {
                    call_local_42: {
                      callId: "call_local_42",
                      name: "edit_file",
                      origin: "local",
                      input: { path: "src/index.ts", payload: "x".repeat(400) },
                    },
                  },
                  stopReason: "tool-calls",
                  finishReason: "tool_use",
                  endedCleanly: true,
                }),
              ),
            );
            controller.close();
          },
        });
        return { httpStatus: 200, contentType: "text/event-stream", body };
      },
    };

    const executor = new TranslationExecutor({
      store,
      objectStore,
      commitQueue,
      streamHub,
      proxyInvoker,
      translators: new Map([
        ["anthropic-messages", createStubTranslator("anthropic-messages")],
      ]),
      watchdogConfig: {
        rawByteStallMs: 500,
        firstContentStallMs: 80,
        totalCallDurationMs: 2_000,
      },
    });

    const conv = store.createConversation({ conversationId: "conv-local-tool" });
    const accepted = store.acceptTurn({
      conversationId: conv.conversationId,
      clientMessageId: "cm-local-tool",
      sender: { kind: "user", userId: "u1" },
      parts: [
        {
          id: "u-1",
          seq: 1,
          kind: "text",
          text: "Edit src/index.ts",
          state: "completed",
          startedAt: Date.now(),
          endedAt: Date.now(),
        },
      ],
    });
    const runAbort = new AbortController();
    streamHub.registerRun({
      conversationId: conv.conversationId,
      runId: accepted.turnId,
      messageId: accepted.assistantMessage.messageId,
      abortController: runAbort,
      status: "pending",
    });

    const subAbort = new AbortController();
    const sseRes = streamHub.subscribe(conv.conversationId, 0, subAbort.signal);
    const eventsPromise = readAllSseEvents(
      sseRes,
      ev => ev.type === "segment-delta" && ev.kind === "tool",
    );

    const outcome = await executor.executeStep({
      conversationId: conv.conversationId,
      workspaceId: conv.workspaceId,
      messageId: accepted.assistantMessage.messageId,
      turnId: accepted.turnId,
      stepId: "step-local-1",
      stepIndex: 0,
      attemptIndex: 1,
      selection: SAMPLE_SELECTION,
      expectedSettingsRevision: "s-1",
      expectedBindingRevision: "b-1",
      localTools: [{ name: "edit_file" }],
      historyMessages: [accepted.userMessage],
      displayMetaBase: SAMPLE_DISPLAY_META_BASE,
      initialMessageRevision: accepted.assistantMessage.revision,
      signal: runAbort.signal,
    });

    const streamEvents = await eventsPromise;
    subAbort.abort();

    // Did NOT trip first-content-stall watchdog despite waiting > 80ms after local-tool-call!
    expect(outcome.status).toBe("completed");
    expect(outcome.stopReason).toBe("tool-calls");

    // Recorded TTFT & firstTokenAt on finalized call!
    const call = store.finalizedCalls[0]!;
    expect(call.firstTokenAt).not.toBeNull();
    expect(call.ttftMs).not.toBeNull();
    expect(call.toolDetailObjectIds).toHaveLength(1);

    // Public segment is pending local tool with capped inputPreview and ZERO detailObjectId!
    const pubTool = outcome.segments.find(s => s.kind === "tool");
    expect(pubTool).toBeDefined();
    expect(pubTool?.kind === "tool" && pubTool.origin).toBe("local");
    expect(pubTool?.kind === "tool" && pubTool.state).toBe("pending");
    expect(pubTool?.kind === "tool" && pubTool.callId).toBe("call_local_42");
    expect(
      pubTool?.kind === "tool" && (pubTool.inputPreview?.length ?? 0),
    ).toBeLessThanOrEqual(240);
    expect(JSON.stringify(outcome.segments)).not.toContain("detailObjectId");
    expect(JSON.stringify(streamEvents)).not.toContain("detailObjectId");

    // Internal persisted segment HAS detailObjectId attached by callId and stays open (not finalized)!
    const persistedTool = outcome.persistedSegments!.find(
      s => s.kind === "tool",
    ) as PersistedToolMessageSegment;
    expect(persistedTool.detailObjectId).toBe(call.toolDetailObjectIds![0]);
    expect(store.finalizeRunCount).toBe(0);
    expect(
      store.getMessage(accepted.assistantMessage.messageId)!.completedAt,
    ).toBeUndefined();
  });

  it("never regresses enriched post-terminal tool sources/summary when an earlier CommitQueue write finishes later", async () => {
    const store = new InMemoryConversationStore();
    const baseObjectStore = new InMemoryObjectStore();
    let releaseFirstDetail!: () => void;
    let detailWriteIndex = 0;
    const objectStore: IConversationObjectStore = {
      writeObject: input => baseObjectStore.writeObject(input),
      openStreamWriter: input => baseObjectStore.openStreamWriter(input),
      readObject: (cid, oid) => baseObjectStore.readObject(cid, oid),
      readJsonObject: (cid, oid) => baseObjectStore.readJsonObject(cid, oid),
      deleteConversationObjects: cid => baseObjectStore.deleteConversationObjects(cid),
      async writeJsonObject(input) {
        if (input.objectType === "tool-call-detail") {
          const idx = ++detailWriteIndex;
          if (idx === 1) {
            await new Promise<void>(resolve => {
              releaseFirstDetail = resolve;
            });
          }
        }
        return baseObjectStore.writeJsonObject(input);
      },
    };
    const commitQueue = new CommitQueue();
    const streamHub = new RunStreamHub({
      snapshotProvider: cid => ({
        messages: store.listMessages({ conversationId: cid }).messages,
        activeRun: null,
        rawRetentionState: "active",
      }),
      coalesceWindowMs: 0,
    });

    let emitEnriched!: () => void;
    const translator: ChatProtocolTranslator = {
      protocol: "openai-responses",
      encodeRequest: () => ({
        nativeBody: { model: "gpt-5" },
        stream: true,
        requestMeta: {
          toolNames: ["web_search"],
          historyCount: 1,
          stream: true,
        },
      }),
      extractSystemPrompt: () => "",
      normalizeStopReason: () => "stop",
      createStreamDecoder: () => ({
        pushSseEvent(_eventType, data) {
          if (data === "initial-terminal") {
            return [
              {
                kind: "tool",
                key: "tool-0",
                origin: "server",
                callId: "ws_race",
                name: "web_search",
                state: "completed",
                summaryText: "",
                sources: [],
                detailPayload: {
                  callId: "ws_race",
                  name: "web_search",
                  origin: "server",
                },
              },
            ];
          }
          if (data === "enriched-terminal") {
            return [
              {
                kind: "tool",
                key: "tool-0",
                origin: "server",
                callId: "ws_race",
                name: "web_search",
                state: "completed",
                summaryText: "Anthropic PDF support",
                sources: [{ url: "https://platform.claude.com/docs", title: "PDF" }],
                detailPayload: {
                  callId: "ws_race",
                  name: "web_search",
                  origin: "server",
                  input: { query: "Anthropic PDF support" },
                  sources: [{ url: "https://platform.claude.com/docs", title: "PDF" }],
                },
              },
            ];
          }
          return [];
        },
        pushJsonResponse: () => [],
        finish: () => ({
          events: [],
          summary: {
            usage: {
              tokensIn: 10,
              tokensOut: 5,
              tokensCacheRead: null,
              tokensCacheWrite: null,
              tokensReasoning: null,
              provenance: "provider",
            },
            rawUsage: null,
            finishReason: "completed",
            stopReason: "stop",
            pendingLocalToolCalls: [],
            requiresPauseTurnContinuation: false,
            continuationState: null,
            toolDetails: new Map([
              [
                "ws_race",
                {
                  callId: "ws_race",
                  name: "web_search",
                  origin: "server",
                  input: { query: "Anthropic PDF support" },
                  sources: [{ url: "https://platform.claude.com/docs", title: "PDF" }],
                },
              ],
            ]),
            endedCleanly: true,
          },
        }),
      }),
      decodeJsonResponse: () => {
        throw new Error("unused");
      },
    };

    const executor = new TranslationExecutor({
      store,
      objectStore,
      commitQueue,
      streamHub,
      proxyInvoker: {
        async invoke() {
          const encoder = new TextEncoder();
          const body = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(encoder.encode("data: initial-terminal\n\n"));
              emitEnriched = () => {
                controller.enqueue(encoder.encode("data: enriched-terminal\n\n"));
                controller.close();
              };
            },
          });
          return { httpStatus: 200, contentType: "text/event-stream", body };
        },
      },
      translators: new Map([["openai-responses", translator]]),
      now: () => 5_000,
    });

    const conv = store.createConversation({ conversationId: "conv-tool-race" });
    const accepted = store.acceptTurn({
      conversationId: conv.conversationId,
      clientMessageId: "cm-race",
      sender: { kind: "user", userId: "u1" },
      parts: [
        {
          id: "u-1",
          seq: 1,
          kind: "text",
          text: "search",
          state: "completed",
          startedAt: 5_000,
          endedAt: 5_000,
        },
      ],
    });
    const runAbort = new AbortController();
    streamHub.registerRun({
      conversationId: conv.conversationId,
      runId: accepted.turnId,
      messageId: accepted.assistantMessage.messageId,
      abortController: runAbort,
      status: "pending",
    });

    const publishedEvents: ConversationStreamEvent[] = [];
    const subAbort = new AbortController();
    const sseRes = streamHub.subscribe(conv.conversationId, 0, subAbort.signal);
    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();
    const collectTask = (async () => {
      let buf = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        for (const frame of buf.split("\n\n")) {
          const dataLine = frame.split("\n").find(line => line.startsWith("data: "));
          if (dataLine) {
            publishedEvents.push(
              JSON.parse(dataLine.slice(6)) as ConversationStreamEvent,
            );
          }
        }
        buf = buf.endsWith("\n\n") ? "" : (buf.split("\n\n").at(-1) ?? "");
      }
    })();

    const stepPromise = executor.executeStep({
      conversationId: conv.conversationId,
      workspaceId: conv.workspaceId,
      messageId: accepted.assistantMessage.messageId,
      turnId: accepted.turnId,
      stepId: "step-race-1",
      stepIndex: 0,
      attemptIndex: 1,
      selection: { ...SAMPLE_SELECTION, protocol: "openai-responses" },
      expectedSettingsRevision: "s-1",
      expectedBindingRevision: "b-1",
      localTools: [],
      historyMessages: [accepted.userMessage],
      displayMetaBase: SAMPLE_DISPLAY_META_BASE,
      initialMessageRevision: accepted.assistantMessage.revision,
      signal: runAbort.signal,
    });

    // Wait until the first (sparse) tool-call-detail write is blocked, then push enriched update
    // BEFORE releasing the first write so CommitQueue executes T1's commit callback after T2 enriched the accumulator.
    await vi.waitFor(() => expect(releaseFirstDetail).toBeDefined());
    emitEnriched();
    await new Promise(resolve => setTimeout(resolve, 10));
    releaseFirstDetail();

    const outcome = await stepPromise;
    await commitQueue.drainAll();
    subAbort.abort();
    await collectTask.catch(() => undefined);

    expect(outcome.status).toBe("completed");
    const committedToolEvents = publishedEvents.filter(
      (e): e is Extract<ConversationStreamEvent, { type: "segment-committed" }> =>
        e.type === "segment-committed" && e.segment.kind === "tool",
    );
    expect(committedToolEvents.length).toBeGreaterThanOrEqual(1);
    for (const ev of committedToolEvents) {
      if (ev.segment.kind !== "tool") continue;
      expect(ev.segment.summaryText).toBe("Anthropic PDF support");
      expect(ev.segment.sources).toEqual([
        { url: "https://platform.claude.com/docs", title: "PDF" },
      ]);
    }

    const persistedMsg = store.getMessage(accepted.assistantMessage.messageId)!;
    const persistedTool = persistedMsg.parts.find(
      p => p.kind === "tool",
    ) as PersistedToolMessageSegment;
    expect(persistedTool.summaryText).toBe("Anthropic PDF support");
    expect(persistedTool.sources).toEqual([
      { url: "https://platform.claude.com/docs", title: "PDF" },
    ]);
    expect(persistedTool.detailObjectId).toBeTruthy();

    const detailObj = baseObjectStore.objects.get(
      `${conv.conversationId}/${persistedTool.detailObjectId!}`,
    );
    expect(detailObj).toBeDefined();
    expect(JSON.parse(new TextDecoder().decode(detailObj!.data))).toMatchObject({
      callId: "ws_race",
      input: { query: "Anthropic PDF support" },
      sources: [{ url: "https://platform.claude.com/docs", title: "PDF" }],
    });
  });
});
