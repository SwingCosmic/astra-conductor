import { randomUUID } from "node:crypto";
import {
  isNativeChatProtocol,
  type JsonValue,
  type NativeChatProtocol,
} from "@astra-conductor/contract/graph-agent";
import {
  AppError,
  protocolRegistry,
  type ChatProtocolId,
  type ChatProtocolTranslator,
  type DecodedNativeEvent,
  type RequestMetaSummary,
} from "@astra-conductor/core/internal";
import type {
  ICommitQueue,
  IConversationObjectStore,
  IConversationStore,
  INativeProxyInvoker,
  IRunStreamHub,
  ITranslationExecutor,
  NativeProxyInvocationResult,
  StepExecutionInput,
  StepExecutionOutcome,
} from "../ports.js";
import { BoundedRawArchiveWriter } from "./BoundedRawArchiveWriter.js";
import { SegmentAccumulator } from "./SegmentAccumulator.js";
import { runSinglePump } from "./single-pump.js";
import {
  buildStepFingerprint,
  linkAbortSignals,
  resolveReasoningDisplay,
  resolveStepBindingDefaults,
  type StepRuntimeContext,
} from "./step-metrics.js";
import {
  archivePreparedRequest,
  scheduleSegmentBoundaryCommit,
  type StepPersistenceDeps,
} from "./step-persistence.js";
import {
  settle2xxPumpResult,
  settleInvokeFailure,
  settleNon2xxResponse,
} from "./step-settlement.js";
import { createEmptyUsage } from "./usage-aggregation.js";
import { createStreamWatchdogs, type WatchdogConfig } from "./watchdogs.js";

export interface TranslationExecutorOptions {
  store: IConversationStore;
  objectStore: IConversationObjectStore;
  commitQueue: ICommitQueue;
  streamHub: IRunStreamHub;
  proxyInvoker: INativeProxyInvoker;
  /** Defaults to `protocolRegistry.resolveChatTranslator(protocol)` from `@astra-conductor/core/internal`. */
  translators?:
    | ReadonlyMap<ChatProtocolId, ChatProtocolTranslator>
    | ((protocol: ChatProtocolId) => ChatProtocolTranslator);
  watchdogConfig?: WatchdogConfig;
  now?: () => number;
  idGenerator?: () => string;
}

/**
 * Step-level bidirectional translation executor (`ITranslationExecutor`, §4.2–§4.5, §6.3).
 *
 * Executes ONE logical `CallAttempt`, settles ONLY that call via `store.finalizeCall`,
 * and returns `StepExecutionOutcome` (with in-memory `continuationState`, `pendingLocalToolCalls`,
 * and `requiresPauseTurnContinuation`). MUST NOT seal the assistant message or call `finalizeRun`.
 */
export class TranslationExecutor implements ITranslationExecutor {
  private readonly persistence: StepPersistenceDeps;
  private readonly proxyInvoker: INativeProxyInvoker;
  private readonly resolveTranslator: (
    protocol: ChatProtocolId,
  ) => ChatProtocolTranslator;
  private readonly watchdogConfig?: WatchdogConfig;
  private readonly idGenerator: () => string;

  constructor(options: TranslationExecutorOptions) {
    this.persistence = {
      store: options.store,
      objectStore: options.objectStore,
      commitQueue: options.commitQueue,
      streamHub: options.streamHub,
      now: options.now ?? Date.now,
    };
    this.proxyInvoker = options.proxyInvoker;
    this.resolveTranslator = this.buildTranslatorResolver(options.translators);
    this.watchdogConfig = options.watchdogConfig;
    this.idGenerator = options.idGenerator ?? randomUUID;
  }

  private buildTranslatorResolver(
    translators: TranslationExecutorOptions["translators"],
  ): (protocol: ChatProtocolId) => ChatProtocolTranslator {
    if (!translators) {
      return protocol => protocolRegistry.resolveChatTranslator(protocol);
    }
    if (typeof translators === "function") return translators;
    return protocol => {
      const found = translators.get(protocol);
      if (!found) throw new Error(`No protocol translator registered for ${protocol}`);
      return found;
    };
  }

  private handleDecodedEvents(
    ctx: StepRuntimeContext,
    events: readonly DecodedNativeEvent[],
    ts: number,
  ): void {
    for (const event of events) {
      if (event.kind === "usage") {
        ctx.latestUsage = event.usage;
        if (event.rawUsage !== undefined) ctx.latestRawUsage = event.rawUsage;
        continue;
      }
      if (event.kind === "error") {
        ctx.protocolError = {
          code: event.code,
          message: event.message,
          retryable: event.retryable,
        };
        continue;
      }
      if (event.kind === "finish") {
        if (event.finishReason !== undefined)
          ctx.decoderFinishReason = event.finishReason;
        ctx.decoderStopReason = event.stopReason;
        continue;
      }

      const applied = ctx.accumulator.applyEvent(event, ts, {
        callId: ctx.callId,
        stepIndex: ctx.input.stepIndex,
        attemptIndex: ctx.input.attemptIndex,
      });

      if (applied.meaningfulContent && ctx.firstTokenAtMs === null) {
        ctx.firstTokenAtMs = ts;
        ctx.watchdogs.notifyMeaningfulContent();
      }

      for (const delta of applied.deltas) {
        this.persistence.streamHub.publish(ctx.input.conversationId, {
          type: "segment-delta",
          conversationId: ctx.input.conversationId,
          messageId: ctx.input.messageId,
          runId: ctx.runId,
          segmentId: delta.segmentId,
          kind: delta.kind,
          ...(delta.delta !== undefined ? { delta: delta.delta } : {}),
          ...(delta.segmentPatch !== undefined
            ? { segmentPatch: delta.segmentPatch }
            : {}),
        });
      }

      for (const boundary of applied.completedBoundaries) {
        scheduleSegmentBoundaryCommit(this.persistence, ctx, boundary);
      }
    }
  }

  private createStepContext(
    input: StepExecutionInput,
    protocol: NativeChatProtocol,
    requestMeta: RequestMetaSummary,
  ): { ctx: StepRuntimeContext; unlinkAbort: () => void } {
    const existingMsg = this.persistence.store.getMessage(input.messageId);
    const existingMeta = existingMsg?.displayMeta;
    const keyPrefix = `s${input.stepIndex}-a${input.attemptIndex}-`;
    const accumulator = new SegmentAccumulator({
      initialSegments: input.initialSegments ?? existingMsg?.parts ?? [],
      initialWorkSpanDurationsMs: existingMeta?.workSpanDurationsMs,
      responseStartedAt:
        input.responseStartedAt ?? existingMeta?.responseStartedAt ?? null,
      keyPrefix,
    });

    const startedAtMs = this.persistence.now();
    const stepAbortController = new AbortController();
    const unlinkAbort = linkAbortSignals(input.signal, stepAbortController);
    const watchdogs = createStreamWatchdogs({
      config: this.watchdogConfig,
      onTimeout: timeoutErr => {
        if (!stepAbortController.signal.aborted) stepAbortController.abort(timeoutErr);
      },
    });
    const binding = resolveStepBindingDefaults(input);

    return {
      unlinkAbort,
      ctx: {
        input,
        callId: this.idGenerator(),
        protocol,
        runId: input.turnId,
        scopeKey: `${input.conversationId}:${input.messageId}`,
        keyPrefix,
        requestMeta,
        accumulator,
        priorUsageSummary: existingMsg?.usageSummary,
        startedAtMs,
        startedAtIso: new Date(startedAtMs).toISOString(),
        stepAbortController,
        watchdogs,
        resolvedDetailObjectIds: new Map(),
        toolDetailObjectIds: [],
        writtenToolDetailDigests: new Map(),
        pendingCommitPromises: [],
        currentRevision: input.initialMessageRevision ?? existingMsg?.revision ?? 1,
        transportAttemptCount: 0,
        authRefreshCount: 0,
        baselineCreated: false,
        requestObjectId: undefined,
        requestArchived: false,
        requestWriteFailed: false,
        auxiliaryWriteFailed: false,
        upstreamModelId: binding.upstreamModelId,
        bindingRevision: binding.bindingRevision,
        offeringId: binding.offeringId,
        firstByteAtMs: null,
        firstTokenAtMs: null,
        httpStatus: null,
        latestUsage: createEmptyUsage(),
        latestRawUsage: null,
        protocolError: null,
        decoderFinishReason: null,
        decoderStopReason: null,
      },
    };
  }

  private encodeStepRequest(
    translator: ChatProtocolTranslator,
    input: StepExecutionInput,
  ): ReturnType<ChatProtocolTranslator["encodeRequest"]> {
    const prepared = input.prepared;
    return translator.encodeRequest({
      preparedBody: prepared ? prepared.body : {},
      systemPrompt: prepared?.systemPrompt,
      historyMessages: input.historyMessages,
      localTools: input.localTools,
      pairedToolResults: input.pairedToolResults,
      priorContinuation: input.priorContinuation ?? null,
      stream: true,
      reasoningEffort:
        prepared?.effectiveThinking.effort ?? input.thinking?.effort ?? null,
      maxOutputTokens: prepared?.environment.maxOutputTokens ?? null,
    });
  }

  private openArchiveWriter(
    conversationId: string,
    contentType: string,
  ): BoundedRawArchiveWriter {
    const isSse = contentType.toLowerCase().startsWith("text/event-stream");
    return new BoundedRawArchiveWriter(
      this.persistence.objectStore.openStreamWriter({
        conversationId,
        objectType: isSse ? "native-sse-log" : "native-response",
        contentType: contentType || (isSse ? "text/event-stream" : "application/json"),
      }),
    );
  }

  private async invokeProxySafe(
    ctx: StepRuntimeContext,
    nativeBody: Record<string, JsonValue>,
    stream: boolean,
  ): Promise<{ result: NativeProxyInvocationResult | null; error: unknown }> {
    try {
      const result = await this.proxyInvoker.invoke({
        protocol: ctx.protocol,
        selection: ctx.input.selection,
        expectedSettingsRevision: ctx.input.expectedSettingsRevision,
        expectedBindingRevision: ctx.input.expectedBindingRevision,
        thinking: ctx.input.thinking,
        nativeBody,
        commandContext: ctx.input.commandContext,
        prepareId: ctx.input.prepared?.prepareId,
        stream,
        model: ctx.upstreamModelId,
        onTransportAttempt: event => {
          if (event === "send") ctx.transportAttemptCount += 1;
          else if (event === "auth-refresh") ctx.authRefreshCount += 1;
        },
        onPreparedDispatch: dispatch =>
          archivePreparedRequest(this.persistence, ctx, dispatch),
        signal: ctx.stepAbortController.signal,
      });
      return { result, error: null };
    } catch (error) {
      return { result: null, error };
    }
  }

  async executeStep(input: StepExecutionInput): Promise<StepExecutionOutcome> {
    const rawProtocol = input.prepared?.protocol ?? input.selection.protocol;
    if (!rawProtocol || !isNativeChatProtocol(rawProtocol)) {
      throw new AppError("validation", `不支持的聊天协议: ${String(rawProtocol ?? "")}`);
    }
    const protocol: NativeChatProtocol = rawProtocol;
    const translator = this.resolveTranslator(protocol);
    const encoded = this.encodeStepRequest(translator, input);
    const requestMeta: RequestMetaSummary = input.contextBudget
      ? { ...encoded.requestMeta, contextBudget: input.contextBudget }
      : encoded.requestMeta;
    const { ctx, unlinkAbort } = this.createStepContext(input, protocol, requestMeta);

    ctx.accumulator.markRequestDispatched(ctx.startedAtMs);
    this.persistence.streamHub.updateRunStatus(
      input.conversationId,
      ctx.runId,
      "streaming",
    );

    const invoked = await this.invokeProxySafe(ctx, encoded.nativeBody, encoded.stream);
    if (!invoked.result) {
      ctx.watchdogs.dispose();
      unlinkAbort();
      return settleInvokeFailure(this.persistence, ctx, invoked.error);
    }

    const proxyResult = invoked.result;
    ctx.httpStatus = proxyResult.httpStatus;
    const archiveWriter = this.openArchiveWriter(
      input.conversationId,
      proxyResult.contentType,
    );

    if (ctx.httpStatus < 200 || ctx.httpStatus >= 300) {
      try {
        return await settleNon2xxResponse(
          this.persistence,
          ctx,
          proxyResult,
          archiveWriter,
        );
      } finally {
        unlinkAbort();
      }
    }

    const decoder = translator.createStreamDecoder({
      protocol,
      bindingFingerprint: buildStepFingerprint(ctx),
      reasoningDisplay: resolveReasoningDisplay(input),
      callId: ctx.callId,
      stepIndex: input.stepIndex,
      attemptIndex: input.attemptIndex,
    });

    const pumpResult = await runSinglePump({
      body: proxyResult.body,
      contentType: proxyResult.contentType,
      decoder,
      archiveWriter,
      watchdogs: ctx.watchdogs,
      signal: ctx.stepAbortController.signal,
      now: this.persistence.now,
      onFirstByte: ts => {
        ctx.firstByteAtMs = ts;
      },
      onEvents: (events, ts) => this.handleDecodedEvents(ctx, events, ts),
    });
    unlinkAbort();

    return settle2xxPumpResult(this.persistence, ctx, pumpResult, archiveWriter);
  }
}
