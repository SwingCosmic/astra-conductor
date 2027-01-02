import { randomUUID } from "node:crypto";
import {
  isNativeChatProtocol,
  type ConversationActorRef,
  type GraphChatChangeReason,
  type MessageErrorSummary,
  type MessageMentions,
  type NormalizedUsage,
  type SendChatMessageRequest,
  type SendChatMessageResult,
  type UnifiedChatMessage,
} from "@astra-conductor/contract/graph-agent";
import {
  AppError,
  toPublicError,
  type NormalizedStopReason,
} from "@astra-conductor/core/internal";
import type {
  BindingFingerprint,
  ICommitQueue,
  IConversationObjectStore,
  IConversationStore,
  IRunStreamHub,
  ITranslationExecutor,
  LocalToolCandidate,
  PairedLocalToolResult,
  PendingLocalToolCall,
  PersistedMessageSegment,
  PersistedToolMessageSegment,
  StepExecutionOutcome,
  StoredContinuationState,
} from "../ports.js";
import { SegmentAccumulator } from "../stream/SegmentAccumulator.js";
import { clonePersistedSegment } from "../stream/segment-timing.js";
import {
  resolveDisplayMetaBase,
  type DisplayMetaBase,
} from "../stream/single-turn-helpers.js";
import {
  aggregateNormalizedUsage,
  createEmptyUsage,
} from "../stream/usage-aggregation.js";
import {
  createLoopCheckpoint,
  InMemoryLoopCheckpointSink,
  type ILoopCheckpointSink,
} from "./checkpoint.js";
import { decideNextLoopAction, validatePriorContinuation } from "./decision.js";
import { resolveLoopPolicy } from "./limits.js";
import { buildLoopStopNotice } from "./stop-notices.js";
import { cancelPendingLocalToolSegments, executeLocalToolBatch } from "./tool-batch.js";
import type {
  ActiveLoopProfileId,
  LoopGuard,
  LoopPolicyOverrides,
  LoopPosition,
  LoopProfilePolicy,
  LoopStopReason,
  LoopTerminalStatus,
  LoopToolDispatchPort,
  LoopToolExecutionResult,
  StepPrepareInput,
  StepPrepareReady,
  StepPrepareResult,
} from "./types.js";

const UNSUPPORTED_TOOL_DISPATCHER: LoopToolDispatchPort = {
  async executeToolCall(request) {
    return {
      operationId: randomUUID(),
      callId: request.call.callId,
      toolName: request.call.name,
      status: "failed",
      error: {
        code: "UNSUPPORTED_CAPABILITY",
        message: "当前运行时未挂载本地工具派发器",
        retryable: false,
        effect: "none",
      },
      summaryText: `工具 ${request.call.name} 不可用`,
      modelOutput: JSON.stringify({
        ok: false,
        error: {
          code: "UNSUPPORTED_CAPABILITY",
          message: "No local tool dispatcher is mounted for this runtime.",
          retryable: false,
        },
      }),
    };
  },
};

const CANCEL_PENDING_TOOLS_REASONS = new Set<LoopStopReason>([
  "max-steps-reached",
  "max-tool-calls-reached",
  "cancelled",
  "guard-stopped",
  "missing-continuation",
  "binding-mismatch",
]);

export interface AgentLoopControllerOptions {
  readonly store: IConversationStore;
  readonly commitQueue: ICommitQueue;
  readonly streamHub: IRunStreamHub;
  readonly executor: ITranslationExecutor;
  readonly objectStore?: IConversationObjectStore;
  /** Explicit loop policy (validated on construction). Takes precedence over profileId/limitOverrides. */
  readonly policy?: LoopProfilePolicy;
  /** Loop profile ("chat" | "work"). Defaults to "chat". */
  readonly profileId?: ActiveLoopProfileId;
  /** Optional limit overrides validated against profile bounds. */
  readonly limitOverrides?: LoopPolicyOverrides;
  /** Fresh per-attempt preparation hook (called on every step and every host retry). */
  readonly prepareStep?: (input: StepPrepareInput) => Promise<StepPrepareResult>;
  /** Local tool dispatcher port used to execute approved PendingLocalToolCalls. */
  readonly toolDispatcher?: LoopToolDispatchPort;
  /** Pluggable step-boundary guards. Defaults to [] in Batch 1. */
  readonly guards?: readonly LoopGuard[];
  /** Structured checkpoint sink. Defaults to an InMemoryLoopCheckpointSink. */
  readonly checkpointSink?: ILoopCheckpointSink;
  /** Optional global notification callback (e.g. GET /api/v1/events graph-agent.chat channel). */
  readonly onChatChanged?: (reasons: readonly GraphChatChangeReason[]) => void;
  /** Optional actor identity for user messages. Defaults to builtin-im local-user. */
  readonly defaultUserSender?: ConversationActorRef;
  /** Optional observer for late tool results settling after cancellation/finalization. */
  readonly onLateToolResult?: (result: LoopToolExecutionResult) => void;
  readonly now?: () => number;
  readonly idGenerator?: () => string;
}

interface LoopTerminalOutcome {
  readonly status: LoopTerminalStatus;
  readonly stopReason: LoopStopReason;
  readonly lastNormalizedStopReason?: NormalizedStopReason;
  readonly error: MessageErrorSummary | null;
  readonly noticeText?: string;
  readonly cancelPendingLocalTools: boolean;
}

interface ActiveLoopState {
  readonly request: SendChatMessageRequest;
  readonly conversationId: string;
  readonly workspaceId: string;
  readonly runId: string;
  readonly scopeKey: string;
  readonly loopId: string;
  readonly executionEpoch: number;
  readonly assistantMessage: UnifiedChatMessage;
  readonly abortController: AbortController;
  readonly consumedInputIds: string[];
  stepIndex: number;
  attemptIndex: number;
  stepId: string;
  priorContinuation: StoredContinuationState | null;
  pairedToolResults: readonly PairedLocalToolResult[];
  currentSegments: readonly PersistedMessageSegment[];
  currentRevision: number;
  responseStartedAt: number | undefined;
  workSpanDurationsMs: Record<string, number> | undefined;
  cumulativeUsage: NormalizedUsage;
  totalLocalToolCallsDispatched: number;
  latestDisplayMetaBase: DisplayMetaBase | undefined;
  latestOutcome: StepExecutionOutcome | null;
  lastPromptSnapshotId: string | undefined;
  lastPromptSnapshotHash: string | undefined;
  finalizedFlag: boolean;
}

type PreparedStepCheck =
  | {
      readonly ok: true;
      readonly prepared: StepPrepareReady;
      readonly effectiveLocalTools: readonly LocalToolCandidate[];
      readonly historyMessages: readonly UnifiedChatMessage[];
    }
  | { readonly ok: false; readonly terminal: LoopTerminalOutcome };

function resolveBindingFingerprint(
  stepPrepared: StepPrepareReady,
  request: SendChatMessageRequest,
  displayMetaBase: DisplayMetaBase | undefined,
): BindingFingerprint | null {
  if (stepPrepared.bindingFingerprint) return stepPrepared.bindingFingerprint;
  const prepared = stepPrepared.prepared;
  if (prepared) {
    return {
      providerId: prepared.selection.providerId,
      offeringId: prepared.environment.offeringId,
      accountId: prepared.selection.accountId,
      protocol: prepared.protocol,
      upstreamModelId: prepared.upstreamModelId,
      bindingRevision: prepared.bindingRevision,
    };
  }
  const protocol = request.selection.protocol ?? displayMetaBase?.protocol;
  if (!protocol || !isNativeChatProtocol(protocol)) return null;
  return {
    providerId: request.selection.providerId,
    offeringId: displayMetaBase?.offeringId ?? request.selection.providerId,
    accountId: request.selection.accountId,
    protocol,
    upstreamModelId: request.selection.modelId,
    bindingRevision: request.expectedBindingRevision,
  };
}

function mergeStoredToolDetailObjectIds(
  liveSegments: readonly PersistedMessageSegment[],
  storedSegments: readonly PersistedMessageSegment[] | undefined,
): PersistedMessageSegment[] {
  if (!storedSegments || storedSegments.length === 0) {
    return liveSegments.map(clonePersistedSegment);
  }
  const storedDetailIds = new Map<string, string>();
  for (const seg of storedSegments) {
    if (seg.kind === "tool" && seg.detailObjectId) {
      storedDetailIds.set(seg.id, seg.detailObjectId);
    }
  }
  if (storedDetailIds.size === 0) {
    return liveSegments.map(clonePersistedSegment);
  }
  return liveSegments.map(seg => {
    const cloned = clonePersistedSegment(seg);
    if (cloned.kind === "tool" && !cloned.detailObjectId) {
      const detailObjectId = storedDetailIds.get(cloned.id);
      if (detailObjectId) {
        (cloned as PersistedToolMessageSegment).detailObjectId = detailObjectId;
      }
    }
    return cloned;
  });
}

function buildCancelledTerminal(): LoopTerminalOutcome {
  return {
    status: "cancelled",
    stopReason: "cancelled",
    error: null,
    cancelPendingLocalTools: true,
  };
}

/**
 * Multi-step host-driven Agent Loop controller (LOOP-1.1).
 *
 * Preserves the `sendMessage / stopRun / waitForRun / stopAll` public API,
 * drives step-by-step preparation -> model execution -> tool batch dispatch ->
 * next-step continuation, and seals the assistant message ONCE at turn exit.
 */
export class AgentLoopController {
  readonly policy: LoopProfilePolicy;
  readonly checkpointSink: ILoopCheckpointSink;

  private readonly store: IConversationStore;
  private readonly commitQueue: ICommitQueue;
  private readonly streamHub: IRunStreamHub;
  private readonly executor: ITranslationExecutor;
  private readonly objectStore?: IConversationObjectStore;
  private readonly prepareStep?: AgentLoopControllerOptions["prepareStep"];
  private readonly toolDispatcher?: LoopToolDispatchPort;
  private readonly guards: readonly LoopGuard[];
  private readonly onChatChanged?: AgentLoopControllerOptions["onChatChanged"];
  private readonly defaultUserSender: ConversationActorRef;
  private readonly onLateToolResult?: AgentLoopControllerOptions["onLateToolResult"];
  private readonly now: () => number;
  private readonly idGenerator: () => string;

  private readonly activeRunTasks = new Map<string, Promise<UnifiedChatMessage>>();
  private stopping = false;

  constructor(options: AgentLoopControllerOptions) {
    this.policy = options.policy
      ? resolveLoopPolicy(options.policy.profileId, {
          ...options.policy.limits,
          allowContinuation: options.policy.allowContinuation,
        })
      : resolveLoopPolicy(options.profileId ?? "chat", options.limitOverrides);
    this.checkpointSink = options.checkpointSink ?? new InMemoryLoopCheckpointSink();
    this.store = options.store;
    this.commitQueue = options.commitQueue;
    this.streamHub = options.streamHub;
    this.executor = options.executor;
    this.objectStore = options.objectStore;
    this.prepareStep = options.prepareStep;
    this.toolDispatcher = options.toolDispatcher;
    this.guards = options.guards ? [...options.guards] : [];
    this.onChatChanged = options.onChatChanged;
    this.defaultUserSender = options.defaultUserSender ?? {
      kind: "user",
      userId: "local-user",
    };
    this.onLateToolResult = options.onLateToolResult;
    this.now = options.now ?? Date.now;
    this.idGenerator = options.idGenerator ?? randomUUID;
  }

  sendMessage(
    request: SendChatMessageRequest,
    options?: {
      sender?: ConversationActorRef;
      mentions?: MessageMentions;
    },
  ): SendChatMessageResult {
    if (this.stopping) {
      throw new AppError(
        "service-unavailable",
        "Chat controller is shutting down and cannot accept new messages",
      );
    }
    if (
      !Array.isArray(request.parts) ||
      request.parts.length === 0 ||
      request.parts.every(
        part => typeof part.text !== "string" || part.text.trim().length === 0,
      )
    ) {
      throw new AppError("validation", "消息内容不能为空");
    }

    const acceptedAtMs = this.now();
    const acceptedAtIso = new Date(acceptedAtMs).toISOString();
    const userParts: PersistedMessageSegment[] = request.parts.map((part, idx) => ({
      id: `user-text-${idx + 1}`,
      seq: idx + 1,
      kind: "text",
      text: part.text,
      state: "completed",
      startedAt: acceptedAtMs,
      endedAt: acceptedAtMs,
    }));

    const accepted = this.store.acceptTurn({
      createIfMissing: request.createIfMissing,
      conversationId: request.conversationId,
      clientMessageId: request.clientMessageId,
      sender: options?.sender ?? this.defaultUserSender,
      parts: userParts,
      ...(request.replyToMessageId ? { replyToMessageId: request.replyToMessageId } : {}),
      ...(options?.mentions ? { mentions: options.mentions } : {}),
      selection: request.selection,
      nowIso: acceptedAtIso,
    });

    if (accepted.deduplicated) {
      return {
        userMessage: accepted.userMessage,
        assistantMessage: accepted.assistantMessage,
        runId: accepted.turnId,
        streamCursor: this.streamHub.getStreamCursor(request.conversationId),
        deduplicated: true,
      };
    }

    const runId = accepted.turnId;
    const runAbortController = new AbortController();

    this.streamHub.registerRun({
      conversationId: request.conversationId,
      runId,
      messageId: accepted.assistantMessage.messageId,
      abortController: runAbortController,
      status: "pending",
    });

    this.streamHub.publish(request.conversationId, {
      type: "message-created",
      conversationId: request.conversationId,
      message: accepted.userMessage,
    });
    this.streamHub.publish(request.conversationId, {
      type: "message-created",
      conversationId: request.conversationId,
      message: accepted.assistantMessage,
    });

    const streamCursor = this.streamHub.getStreamCursor(request.conversationId);
    this.onChatChanged?.(["conversations", "messages", "run-state"]);

    const runTask = this.runLoop({
      request,
      runId,
      userMessage: accepted.userMessage,
      assistantMessage: accepted.assistantMessage,
      abortController: runAbortController,
    }).finally(() => {
      this.activeRunTasks.delete(runId);
    });

    this.activeRunTasks.set(runId, runTask);

    return {
      userMessage: accepted.userMessage,
      assistantMessage: accepted.assistantMessage,
      runId,
      streamCursor,
    };
  }

  stopRun(conversationId: string, runId: string): boolean {
    return this.streamHub.requestStop(conversationId, runId);
  }

  async waitForRun(runId: string): Promise<UnifiedChatMessage | null> {
    const task = this.activeRunTasks.get(runId);
    if (!task) return null;
    return task;
  }

  async stopAll(timeoutMs = 3_000): Promise<void> {
    this.stopping = true;
    this.streamHub.stopAll();
    const tasks = [...this.activeRunTasks.values()];
    if (tasks.length > 0) {
      let timer: ReturnType<typeof setTimeout> | null = null;
      try {
        await Promise.race([
          Promise.allSettled(tasks),
          new Promise<void>(resolve => {
            timer = setTimeout(resolve, timeoutMs);
            if (typeof timer === "object" && "unref" in timer) timer.unref();
          }),
        ]);
      } finally {
        if (timer !== null) clearTimeout(timer);
      }
    }
    await this.commitQueue.drainAll(timeoutMs);
  }

  private loadHistoryMessages(
    conversationId: string,
    assistantMessageId: string,
  ): UnifiedChatMessage[] {
    const page = this.store.listMessages({ conversationId, limit: 500 });
    return page.messages.filter(msg => msg.messageId !== assistantMessageId);
  }

  private buildPosition(state: ActiveLoopState, callId?: string): LoopPosition {
    return {
      loopId: state.loopId,
      conversationId: state.conversationId,
      workspaceId: state.workspaceId,
      executionEpoch: state.executionEpoch,
      turnId: state.runId,
      messageId: state.assistantMessage.messageId,
      stepId: state.stepId,
      stepIndex: state.stepIndex,
      attemptIndex: state.attemptIndex,
      ...(callId !== undefined ? { callId } : {}),
    };
  }

  private recordCheckpoint(
    state: ActiveLoopState,
    opts: {
      callId?: string;
      pendingToolCallIds?: readonly string[];
      stopReason?: LoopStopReason;
    },
  ): void {
    this.checkpointSink.record(
      createLoopCheckpoint({
        checkpointId: this.idGenerator(),
        position: this.buildPosition(state, opts.callId),
        profileId: this.policy.profileId,
        maxStepsPerTurn: this.policy.limits.maxStepsPerTurn,
        consumedInputIds: state.consumedInputIds,
        pendingToolCallIds: opts.pendingToolCallIds ?? [],
        ...(state.lastPromptSnapshotId !== undefined
          ? { lastPromptSnapshotId: state.lastPromptSnapshotId }
          : {}),
        ...(state.lastPromptSnapshotHash !== undefined
          ? { lastPromptSnapshotHash: state.lastPromptSnapshotHash }
          : {}),
        ...(opts.stopReason !== undefined ? { stopReason: opts.stopReason } : {}),
        createdAt: new Date(this.now()).toISOString(),
      }),
    );
  }

  private async prepareCurrentStep(state: ActiveLoopState): Promise<PreparedStepCheck> {
    const baseHistory = this.loadHistoryMessages(
      state.conversationId,
      state.assistantMessage.messageId,
    );
    const stepPrepared = await this.invokePrepareHook(state, baseHistory);
    if (!stepPrepared.ok) return stepPrepared;

    const ready = stepPrepared.prepared;
    if (ready.displayMetaBase) state.latestDisplayMetaBase = ready.displayMetaBase;
    if (ready.promptSnapshotId !== undefined) {
      state.lastPromptSnapshotId = ready.promptSnapshotId;
    }
    if (ready.promptSnapshotHash !== undefined) {
      state.lastPromptSnapshotHash = ready.promptSnapshotHash;
    }

    if (state.stepIndex >= 1) {
      const currentBinding = resolveBindingFingerprint(
        ready,
        state.request,
        state.latestDisplayMetaBase,
      );
      const check = validatePriorContinuation(state.priorContinuation, currentBinding);
      if (!check.ok) {
        this.recordCheckpoint(state, { stopReason: check.reason });
        return {
          ok: false,
          terminal: {
            status: "incomplete",
            stopReason: check.reason,
            error: null,
            cancelPendingLocalTools: true,
          },
        };
      }
    }

    return {
      ok: true,
      prepared: ready,
      effectiveLocalTools: ready.localTools ?? [],
      historyMessages: (ready.historyMessages ?? baseHistory).filter(
        msg => msg.messageId !== state.assistantMessage.messageId,
      ),
    };
  }

  private async invokePrepareHook(
    state: ActiveLoopState,
    baseHistory: readonly UnifiedChatMessage[],
  ): Promise<
    | { readonly ok: true; readonly prepared: StepPrepareReady }
    | { readonly ok: false; readonly terminal: LoopTerminalOutcome }
  > {
    if (!this.prepareStep) {
      return { ok: true, prepared: { kind: "ready" } };
    }
    let result: StepPrepareResult;
    try {
      result = await this.prepareStep({
        request: state.request,
        conversationId: state.conversationId,
        workspaceId: state.workspaceId,
        turnId: state.runId,
        messageId: state.assistantMessage.messageId,
        stepId: state.stepId,
        stepIndex: state.stepIndex,
        attemptIndex: state.attemptIndex,
        profileId: this.policy.profileId,
        historyMessages: baseHistory,
        priorContinuation: state.priorContinuation,
        pairedToolResults: state.pairedToolResults,
        signal: state.abortController.signal,
      });
    } catch (err) {
      if (state.abortController.signal.aborted) {
        this.recordCheckpoint(state, { stopReason: "cancelled" });
        return { ok: false, terminal: buildCancelledTerminal() };
      }
      this.recordCheckpoint(state, { stopReason: "step-failed" });
      return {
        ok: false,
        terminal: {
          status: "failed",
          stopReason: "step-failed",
          error: toPublicError(err),
          cancelPendingLocalTools: true,
        },
      };
    }

    if (state.abortController.signal.aborted) {
      this.recordCheckpoint(state, { stopReason: "cancelled" });
      return { ok: false, terminal: buildCancelledTerminal() };
    }
    if (result.kind === "context-insufficient") {
      this.recordCheckpoint(state, { stopReason: "context-insufficient" });
      return {
        ok: false,
        terminal: {
          status: "incomplete",
          stopReason: "context-insufficient",
          error: null,
          ...(result.noticeText !== undefined ? { noticeText: result.noticeText } : {}),
          cancelPendingLocalTools: true,
        },
      };
    }
    return { ok: true, prepared: result };
  }

  private buildStepExecutionInput(
    state: ActiveLoopState,
    prep: Extract<PreparedStepCheck, { ok: true }>,
  ) {
    const preStepMsg = this.store.getMessage(state.assistantMessage.messageId);
    const prepared = prep.prepared.prepared;
    return {
      conversationId: state.conversationId,
      workspaceId: state.workspaceId,
      messageId: state.assistantMessage.messageId,
      turnId: state.runId,
      stepId: state.stepId,
      stepIndex: state.stepIndex,
      attemptIndex: state.attemptIndex,
      selection: prepared?.selection ?? state.request.selection,
      expectedSettingsRevision:
        prepared?.settingsRevision ?? state.request.expectedSettingsRevision,
      expectedBindingRevision:
        prepared?.bindingRevision ?? state.request.expectedBindingRevision,
      thinking: state.request.thinking,
      localTools: prep.effectiveLocalTools,
      historyMessages: prep.historyMessages,
      priorContinuation: state.priorContinuation,
      ...(state.pairedToolResults.length > 0
        ? { pairedToolResults: state.pairedToolResults }
        : {}),
      commandContext: {
        instanceId: state.request.instanceId,
        contextId: state.request.contextId,
      },
      prepared,
      ...(prep.prepared.contextBudget
        ? { contextBudget: prep.prepared.contextBudget }
        : {}),
      reasoningDisplay: prep.prepared.reasoningDisplay,
      displayMetaBase: state.latestDisplayMetaBase,
      ...(state.responseStartedAt !== undefined
        ? { responseStartedAt: state.responseStartedAt }
        : {}),
      initialMessageRevision: preStepMsg?.revision ?? state.currentRevision,
      initialSegments:
        state.currentSegments.length > 0
          ? state.currentSegments
          : (preStepMsg?.parts ?? []),
      signal: state.abortController.signal,
    };
  }

  private async executeCurrentStep(
    state: ActiveLoopState,
    prep: Extract<PreparedStepCheck, { ok: true }>,
  ): Promise<
    | { readonly ok: true; readonly outcome: StepExecutionOutcome }
    | { readonly ok: false; readonly terminal: LoopTerminalOutcome }
  > {
    try {
      const outcome = await this.executor.executeStep(
        this.buildStepExecutionInput(state, prep),
      );
      return { ok: true, outcome };
    } catch (err) {
      if (state.abortController.signal.aborted) {
        this.recordCheckpoint(state, { stopReason: "cancelled" });
        return { ok: false, terminal: buildCancelledTerminal() };
      }
      this.recordCheckpoint(state, { stopReason: "step-failed" });
      return {
        ok: false,
        terminal: {
          status: "failed",
          stopReason: "step-failed",
          error: toPublicError(err),
          cancelPendingLocalTools: true,
        },
      };
    }
  }

  private applySettledOutcome(
    state: ActiveLoopState,
    outcome: StepExecutionOutcome,
  ): void {
    state.latestOutcome = outcome;
    state.cumulativeUsage = aggregateNormalizedUsage(
      state.cumulativeUsage,
      outcome.usage,
    );
    if (outcome.persistedSegments !== undefined) {
      state.currentSegments = outcome.persistedSegments;
    }
    state.currentRevision =
      outcome.messageRevision ??
      this.store.getMessage(state.assistantMessage.messageId)?.revision ??
      state.currentRevision;
    if (
      state.responseStartedAt === undefined &&
      outcome.displayMeta?.responseStartedAt !== undefined
    ) {
      state.responseStartedAt = outcome.displayMeta.responseStartedAt;
    }
    if (outcome.displayMeta?.workSpanDurationsMs) {
      state.workSpanDurationsMs = {
        ...(state.workSpanDurationsMs ?? {}),
        ...outcome.displayMeta.workSpanDurationsMs,
      };
    }
    state.latestDisplayMetaBase = resolveDisplayMetaBase(
      state.latestDisplayMetaBase,
      outcome.displayMeta,
    );
  }

  private async dispatchStepToolBatch(
    state: ActiveLoopState,
    outcome: StepExecutionOutcome,
    calls: readonly PendingLocalToolCall[],
    effectiveLocalTools: readonly LocalToolCandidate[],
    nextStepIndex: number,
  ): Promise<LoopTerminalOutcome | null> {
    if (
      !outcome.continuationState ||
      outcome.continuationState.nativeItems.length === 0
    ) {
      this.recordCheckpoint(state, {
        callId: outcome.callId,
        pendingToolCallIds: calls.map(call => call.callId),
        stopReason: "missing-continuation",
      });
      return {
        status: "incomplete",
        stopReason: "missing-continuation",
        error: null,
        cancelPendingLocalTools: true,
      };
    }

    const batchResult = await executeLocalToolBatch({
      conversationId: state.conversationId,
      workspaceId: state.workspaceId,
      turnId: state.runId,
      messageId: state.assistantMessage.messageId,
      stepId: state.stepId,
      stepIndex: state.stepIndex,
      calls,
      effectiveLocalTools,
      maxConcurrentToolCalls: this.policy.limits.maxConcurrentToolCalls,
      dispatcher: this.toolDispatcher ?? UNSUPPORTED_TOOL_DISPATCHER,
      store: this.store,
      objectStore: this.objectStore,
      commitQueue: this.commitQueue,
      streamHub: this.streamHub,
      segments: state.currentSegments,
      currentRevision: state.currentRevision,
      displayMeta: outcome.displayMeta,
      cumulativeUsage: state.cumulativeUsage,
      signal: state.abortController.signal,
      isFinalized: () => state.finalizedFlag,
      onLateToolResult: this.onLateToolResult,
      now: this.now,
      idGenerator: this.idGenerator,
    });

    state.currentSegments = batchResult.persistedSegments;
    state.currentRevision = batchResult.messageRevision;
    state.totalLocalToolCallsDispatched += batchResult.processedCount;
    for (const call of calls) {
      state.consumedInputIds.push(call.callId);
    }

    if (state.abortController.signal.aborted || batchResult.cancelled) {
      this.recordCheckpoint(state, {
        callId: outcome.callId,
        pendingToolCallIds: [],
        stopReason: "cancelled",
      });
      return buildCancelledTerminal();
    }

    if (batchResult.hasUnknownEffect) {
      this.recordCheckpoint(state, {
        callId: outcome.callId,
        pendingToolCallIds: batchResult.unknownEffectCallIds,
        stopReason: "unknown-tool-effect",
      });
      return {
        status: "incomplete",
        stopReason: "unknown-tool-effect",
        error: null,
        cancelPendingLocalTools: false,
      };
    }

    this.recordCheckpoint(state, {
      callId: outcome.callId,
      pendingToolCallIds: [],
    });

    state.priorContinuation = outcome.continuationState;
    state.pairedToolResults = batchResult.pairedResults;
    state.stepIndex = nextStepIndex;
    state.attemptIndex = 1;
    state.stepId = this.idGenerator();
    return null;
  }

  private async runSingleIteration(
    state: ActiveLoopState,
  ): Promise<LoopTerminalOutcome | null> {
    if (state.abortController.signal.aborted) {
      this.recordCheckpoint(state, { stopReason: "cancelled" });
      return buildCancelledTerminal();
    }

    const prep = await this.prepareCurrentStep(state);
    if (!prep.ok) return prep.terminal;

    const executed = await this.executeCurrentStep(state, prep);
    if (!executed.ok) return executed.terminal;

    const outcome = executed.outcome;
    this.applySettledOutcome(state, outcome);

    const decision = decideNextLoopAction({
      policy: this.policy,
      position: this.buildPosition(state, outcome.callId),
      outcome,
      aborted: state.abortController.signal.aborted,
      hasLocalSideEffectsInStep: false,
      totalLocalToolCallsDispatched: state.totalLocalToolCallsDispatched,
      guards: this.guards,
    });

    this.recordCheckpoint(state, {
      callId: outcome.callId,
      pendingToolCallIds: outcome.pendingLocalToolCalls.map(call => call.callId),
      ...(decision.kind === "finish" ? { stopReason: decision.reason } : {}),
    });

    if (decision.kind === "finish") {
      return {
        status: decision.status,
        stopReason: decision.reason,
        lastNormalizedStopReason: outcome.stopReason,
        error: outcome.error ?? null,
        ...(decision.noticeText !== undefined ? { noticeText: decision.noticeText } : {}),
        cancelPendingLocalTools: CANCEL_PENDING_TOOLS_REASONS.has(decision.reason),
      };
    }

    if (decision.kind === "retry-step") {
      state.attemptIndex = decision.nextAttemptIndex;
      return null;
    }

    if (decision.kind === "continue-pause-turn") {
      state.priorContinuation = outcome.continuationState;
      state.pairedToolResults = [];
      state.stepIndex = decision.nextStepIndex;
      state.attemptIndex = 1;
      state.stepId = this.idGenerator();
      return null;
    }

    return this.dispatchStepToolBatch(
      state,
      outcome,
      decision.calls,
      prep.effectiveLocalTools,
      decision.nextStepIndex,
    );
  }

  private resolveFinalTimingSeeds(
    state: ActiveLoopState,
    latestStored: ReturnType<IConversationStore["getMessage"]>,
    endMs: number,
  ): {
    initialWorkSpanDurationsMs: Record<string, number> | undefined;
    responseStartedAt: number;
  } {
    const storedMeta = latestStored?.displayMeta;
    const outcomeMeta = state.latestOutcome?.displayMeta;
    return {
      initialWorkSpanDurationsMs:
        state.workSpanDurationsMs ??
        outcomeMeta?.workSpanDurationsMs ??
        storedMeta?.workSpanDurationsMs,
      responseStartedAt:
        state.responseStartedAt ??
        outcomeMeta?.responseStartedAt ??
        storedMeta?.responseStartedAt ??
        endMs,
    };
  }

  private buildFinalAccumulator(
    state: ActiveLoopState,
    terminal: LoopTerminalOutcome,
    latestStored: ReturnType<IConversationStore["getMessage"]>,
    endMs: number,
  ): SegmentAccumulator {
    const rawSegments =
      state.currentSegments.length > 0
        ? state.currentSegments
        : (latestStored?.parts ?? []);
    const mergedSegments = mergeStoredToolDetailObjectIds(
      rawSegments,
      latestStored?.parts,
    );
    const finalBaseSegments = terminal.cancelPendingLocalTools
      ? cancelPendingLocalToolSegments(mergedSegments, endMs)
      : mergedSegments;

    const timing = this.resolveFinalTimingSeeds(state, latestStored, endMs);
    const finalAccumulator = new SegmentAccumulator({
      initialSegments: finalBaseSegments,
      initialWorkSpanDurationsMs: timing.initialWorkSpanDurationsMs,
      responseStartedAt: timing.responseStartedAt,
    });

    const stopNotice = buildLoopStopNotice({
      reason: terminal.stopReason,
      policy: this.policy,
      lastNormalizedStopReason: terminal.lastNormalizedStopReason,
      customNoticeText: terminal.noticeText,
    });
    if (stopNotice) {
      finalAccumulator.appendNotice(stopNotice.level, stopNotice.code, stopNotice.text);
    }
    finalAccumulator.finalizeRunTiming(terminal.status, endMs);
    return finalAccumulator;
  }

  private async finalizeTurn(
    state: ActiveLoopState,
    terminal: LoopTerminalOutcome,
  ): Promise<UnifiedChatMessage> {
    state.finalizedFlag = true;
    await this.commitQueue.drain(state.scopeKey);
    const latestStored = this.store.getMessage(state.assistantMessage.messageId);
    const endMs = this.now();
    const finalAccumulator = this.buildFinalAccumulator(
      state,
      terminal,
      latestStored,
      endMs,
    );
    const finalDisplayMeta = finalAccumulator.buildDisplayMeta(
      resolveDisplayMetaBase(
        state.latestDisplayMetaBase,
        state.latestOutcome?.displayMeta,
      ),
      true,
    );

    const finalized = this.store.finalizeRun({
      conversationId: state.conversationId,
      messageId: state.assistantMessage.messageId,
      turnId: state.runId,
      expectedRevision: latestStored?.revision ?? state.currentRevision,
      status: terminal.status,
      parts: finalAccumulator.getPersistedSegments(),
      ...(finalDisplayMeta ? { displayMeta: finalDisplayMeta } : {}),
      usageSummary: state.cumulativeUsage,
      error: terminal.error,
      completedAt: new Date(endMs).toISOString(),
    });

    this.streamHub.flush(state.conversationId);
    this.streamHub.publish(state.conversationId, {
      type: "message-finalized",
      conversationId: state.conversationId,
      messageId: finalized.message.messageId,
      runId: state.runId,
      message: finalized.message,
    });
    this.streamHub.completeRun(state.conversationId, state.runId);
    this.onChatChanged?.(["conversations", "messages", "run-state"]);

    return finalized.message;
  }

  private async runLoop(params: {
    request: SendChatMessageRequest;
    runId: string;
    userMessage: UnifiedChatMessage;
    assistantMessage: UnifiedChatMessage;
    abortController: AbortController;
  }): Promise<UnifiedChatMessage> {
    const state: ActiveLoopState = {
      request: params.request,
      conversationId: params.request.conversationId,
      workspaceId: params.assistantMessage.workspaceId,
      runId: params.runId,
      scopeKey: `${params.request.conversationId}:${params.assistantMessage.messageId}`,
      loopId: this.idGenerator(),
      executionEpoch: 1,
      assistantMessage: params.assistantMessage,
      abortController: params.abortController,
      consumedInputIds: [params.userMessage.messageId],
      stepIndex: 0,
      attemptIndex: 1,
      stepId: this.idGenerator(),
      priorContinuation: null,
      pairedToolResults: [],
      currentSegments: [],
      currentRevision: params.assistantMessage.revision,
      responseStartedAt: undefined,
      workSpanDurationsMs: undefined,
      cumulativeUsage: createEmptyUsage(),
      totalLocalToolCallsDispatched: 0,
      latestDisplayMetaBase: undefined,
      latestOutcome: null,
      lastPromptSnapshotId: undefined,
      lastPromptSnapshotHash: undefined,
      finalizedFlag: false,
    };

    let terminal: LoopTerminalOutcome | null = null;
    while (terminal === null) {
      terminal = await this.runSingleIteration(state);
    }
    return this.finalizeTurn(state, terminal);
  }
}
