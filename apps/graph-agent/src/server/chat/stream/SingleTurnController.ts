import { randomUUID } from "node:crypto";
import type {
  ConversationActorRef,
  GraphChatChangeReason,
  MessageErrorSummary,
  MessageMentions,
  PrepareChatResult,
  SendChatMessageRequest,
  SendChatMessageResult,
  UnifiedChatMessage,
} from "@astra-conductor/contract/graph-agent";
import {
  toPublicError,
  type NormalizedStopReason,
  type ReasoningDisplayConfig,
} from "@astra-conductor/core/internal";
import type {
  ICommitQueue,
  IConversationStore,
  IRunStreamHub,
  ITranslationExecutor,
  PersistedMessageSegment,
  StepExecutionOutcome,
} from "../ports.js";
import {
  buildCancelledOutcome,
  buildFinalRunAccumulator,
  resolveDisplayMetaBase,
  type DisplayMetaBase,
} from "./single-turn-helpers.js";
import { createEmptyUsage } from "./usage-aggregation.js";

export interface PreparedTurnContext {
  prepared?: PrepareChatResult;
  displayMetaBase?: DisplayMetaBase;
  reasoningDisplay?: ReasoningDisplayConfig;
}

export interface SingleTurnControllerOptions {
  store: IConversationStore;
  commitQueue: ICommitQueue;
  streamHub: IRunStreamHub;
  executor: ITranslationExecutor;
  /** Optional hook executed before step dispatch (e.g. prepareChat). Excluded from response timing. */
  prepareTurn?: (
    input: SendChatMessageRequest,
    signal: AbortSignal,
  ) => Promise<PreparedTurnContext>;
  /** Optional global notification callback (e.g. GET /api/v1/events graph-agent.chat channel). */
  onChatChanged?: (reasons: readonly GraphChatChangeReason[]) => void;
  /** Optional actor identity for user messages. Defaults to builtin-im user. */
  defaultUserSender?: ConversationActorRef;
  now?: () => number;
  idGenerator?: () => string;
}

/**
 * Single-turn Chat run lifecycle controller (§4.5, §5.3, Stage 2.4).
 *
 * Accepts turn idempotently via `store.acceptTurn`, executes one step via `ITranslationExecutor`,
 * appends single-turn stop notices, drains `CommitQueue`, calls `store.finalizeRun` ONCE,
 * and publishes `message-finalized`.
 */
export class SingleTurnController {
  private readonly store: IConversationStore;
  private readonly commitQueue: ICommitQueue;
  private readonly streamHub: IRunStreamHub;
  private readonly executor: ITranslationExecutor;
  private readonly prepareTurn?: SingleTurnControllerOptions["prepareTurn"];
  private readonly onChatChanged?: SingleTurnControllerOptions["onChatChanged"];
  private readonly defaultUserSender: ConversationActorRef;
  private readonly now: () => number;
  private readonly idGenerator: () => string;

  private readonly activeRunTasks = new Map<string, Promise<UnifiedChatMessage>>();
  private stopping = false;

  constructor(options: SingleTurnControllerOptions) {
    this.store = options.store;
    this.commitQueue = options.commitQueue;
    this.streamHub = options.streamHub;
    this.executor = options.executor;
    this.prepareTurn = options.prepareTurn;
    this.onChatChanged = options.onChatChanged;
    this.defaultUserSender = options.defaultUserSender ?? {
      kind: "user",
      userId: "local-user",
    };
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
      throw new Error("Chat controller is shutting down and cannot accept new messages");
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

    const runTask = this.runSingleTurn({
      request,
      runId,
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

  private async executeTurnStep(params: {
    request: SendChatMessageRequest;
    runId: string;
    assistantMessage: UnifiedChatMessage;
    abortController: AbortController;
  }): Promise<{
    preparedCtx: PreparedTurnContext;
    outcome: StepExecutionOutcome | null;
    unexpectedError: MessageErrorSummary | null;
  }> {
    const { request, runId, assistantMessage, abortController } = params;
    let preparedCtx: PreparedTurnContext = {};
    try {
      if (this.prepareTurn) {
        preparedCtx = await this.prepareTurn(request, abortController.signal);
      }
      if (abortController.signal.aborted) {
        return {
          preparedCtx,
          outcome: buildCancelledOutcome(this.idGenerator(), assistantMessage),
          unexpectedError: null,
        };
      }
      const historyMessages = this.loadHistoryMessages(
        request.conversationId,
        assistantMessage.messageId,
      );
      const outcome = await this.executor.executeStep({
        conversationId: request.conversationId,
        workspaceId: assistantMessage.workspaceId,
        messageId: assistantMessage.messageId,
        turnId: runId,
        stepId: this.idGenerator(),
        stepIndex: 0,
        attemptIndex: 1,
        selection: request.selection,
        expectedSettingsRevision: request.expectedSettingsRevision,
        expectedBindingRevision: request.expectedBindingRevision,
        thinking: request.thinking,
        localTools: [],
        historyMessages,
        priorContinuation: null,
        commandContext: {
          instanceId: request.instanceId,
          contextId: request.contextId,
        },
        prepared: preparedCtx.prepared,
        reasoningDisplay: preparedCtx.reasoningDisplay,
        displayMetaBase: preparedCtx.displayMetaBase,
        initialMessageRevision: assistantMessage.revision,
        initialSegments: [],
        signal: abortController.signal,
      });
      return { preparedCtx, outcome, unexpectedError: null };
    } catch (err) {
      if (abortController.signal.aborted) {
        return {
          preparedCtx,
          outcome: buildCancelledOutcome(this.idGenerator(), assistantMessage),
          unexpectedError: null,
        };
      }
      return { preparedCtx, outcome: null, unexpectedError: toPublicError(err) };
    }
  }

  private async runSingleTurn(params: {
    request: SendChatMessageRequest;
    runId: string;
    assistantMessage: UnifiedChatMessage;
    abortController: AbortController;
  }): Promise<UnifiedChatMessage> {
    const { request, runId, assistantMessage } = params;
    const { conversationId } = request;
    const scopeKey = `${conversationId}:${assistantMessage.messageId}`;

    const { preparedCtx, outcome, unexpectedError } = await this.executeTurnStep(params);

    await this.commitQueue.drain(scopeKey);
    const latestStored = this.store.getMessage(assistantMessage.messageId);

    const finalStatus = outcome ? outcome.status : "failed";
    const finalStopReason: NormalizedStopReason = outcome ? outcome.stopReason : "error";
    const finalError = outcome ? (outcome.error ?? null) : unexpectedError;
    const finalUsage = outcome?.usage ?? createEmptyUsage();
    const endMs = this.now();

    const finalAccumulator = buildFinalRunAccumulator({
      outcome,
      latestStored,
      finalStatus,
      finalStopReason,
      endMs,
    });

    const finalDisplayMeta = finalAccumulator.buildDisplayMeta(
      resolveDisplayMetaBase(preparedCtx.displayMetaBase, outcome?.displayMeta),
      true,
    );

    const finalized = this.store.finalizeRun({
      conversationId,
      messageId: assistantMessage.messageId,
      turnId: runId,
      expectedRevision: latestStored?.revision ?? outcome?.messageRevision,
      status: finalStatus,
      parts: finalAccumulator.getPersistedSegments(),
      ...(finalDisplayMeta ? { displayMeta: finalDisplayMeta } : {}),
      usageSummary: finalUsage,
      error: finalError,
      completedAt: new Date(endMs).toISOString(),
    });

    this.streamHub.flush(conversationId);
    this.streamHub.publish(conversationId, {
      type: "message-finalized",
      conversationId,
      messageId: finalized.message.messageId,
      runId,
      message: finalized.message,
    });
    this.streamHub.completeRun(conversationId, runId);
    this.onChatChanged?.(["conversations", "messages", "run-state"]);

    return finalized.message;
  }
}
