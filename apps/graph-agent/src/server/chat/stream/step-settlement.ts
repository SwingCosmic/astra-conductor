import type { MessageErrorSummary } from "@astra-conductor/contract/graph-agent";
import type { NormalizedStopReason } from "@astra-conductor/core/internal";
import {
  serializeBindingFingerprint,
  type NativeProxyInvocationResult,
  type ObjectCaptureState,
  type StepExecutionOutcome,
} from "../ports.js";
import type { BoundedRawArchiveWriter } from "./BoundedRawArchiveWriter.js";
import { isSecretGuardError, type SinglePumpResult } from "./single-pump.js";
import {
  buildStepFingerprint,
  classifyInvokeFailure,
  classifyPumpOutcome,
  extractPublicHttpErrorMessage,
  isRetryableHttpStatus,
  type StepRuntimeContext,
} from "./step-metrics.js";
import {
  enqueueCallEndCommit,
  ensureCallBaseline,
  persistSummaryToolDetails,
  writeContinuationObject,
  type StepPersistenceDeps,
} from "./step-persistence.js";

export function settleInvokeFailure(
  deps: StepPersistenceDeps,
  ctx: StepRuntimeContext,
  invokeError: unknown,
): StepExecutionOutcome {
  const endMs = deps.now();
  const { status, stopReason, error } = classifyInvokeFailure(
    invokeError,
    ctx.watchdogs,
    ctx.input.signal,
  );
  const captureState: ObjectCaptureState = ctx.requestWriteFailed
    ? "write-failed"
    : "incomplete";
  ensureCallBaseline(deps, ctx, undefined, captureState);
  ctx.accumulator.finishCall(status, endMs);

  deps.store.finalizeCall({
    callId: ctx.callId,
    transportAttemptCount: ctx.transportAttemptCount,
    authRefreshCount: ctx.authRefreshCount,
    responseObjectId: null,
    continuationObjectId: null,
    continuationBindingFingerprint: serializeBindingFingerprint(
      buildStepFingerprint(ctx),
    ),
    toolDetailObjectIds: ctx.toolDetailObjectIds,
    objectCaptureState: captureState,
    usage: ctx.latestUsage,
    usageRaw: ctx.latestRawUsage,
    finishReason: null,
    stopReasonNormalized: stopReason,
    httpStatus: ctx.httpStatus,
    error,
    firstByteAt: null,
    firstTokenAt: null,
    completedAt: new Date(endMs).toISOString(),
    ttftMs: null,
    durationMs: Math.max(0, endMs - ctx.startedAtMs),
  });

  return {
    callId: ctx.callId,
    messageId: ctx.input.messageId,
    status,
    segments: ctx.accumulator.getPublicSegments(),
    persistedSegments: ctx.accumulator.getPersistedSegments(),
    displayMeta: ctx.accumulator.buildDisplayMeta(ctx.input.displayMetaBase, false),
    messageRevision: ctx.currentRevision,
    usage: ctx.latestUsage,
    stopReason,
    finishReason: null,
    error,
    objectCaptureState: captureState,
    pendingLocalToolCalls: [],
    requiresPauseTurnContinuation: false,
    continuationState: null,
  };
}

async function readNon2xxBody(
  deps: StepPersistenceDeps,
  ctx: StepRuntimeContext,
  body: ReadableStream<Uint8Array>,
  archiveWriter: BoundedRawArchiveWriter,
): Promise<{
  bytes: Uint8Array;
  secretBlocked: boolean;
  cancelled: boolean;
  streamReadFailed: boolean;
}> {
  const errorChunks: Uint8Array[] = [];
  let errorTotalBytes = 0;
  let secretBlocked = false;
  let cancelled = false;
  let streamReadFailed = false;
  const reader = body.getReader();

  try {
    for (;;) {
      if (ctx.stepAbortController.signal.aborted) {
        cancelled = !ctx.watchdogs.triggered;
        break;
      }
      const { done, value } = await reader.read();
      if (value && value.byteLength > 0) {
        if (ctx.firstByteAtMs === null) ctx.firstByteAtMs = deps.now();
        ctx.watchdogs.notifyRawBytes(value.byteLength);
        await archiveWriter.write(value);
        const copy = new Uint8Array(value.byteLength);
        copy.set(value);
        errorChunks.push(copy);
        errorTotalBytes += value.byteLength;
      }
      if (done) break;
    }
  } catch (err) {
    if (isSecretGuardError(err)) secretBlocked = true;
    else if (ctx.input.signal.aborted && !ctx.watchdogs.triggered) cancelled = true;
    else streamReadFailed = true;
  } finally {
    ctx.watchdogs.dispose();
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }

  const bytes = new Uint8Array(errorTotalBytes);
  let offset = 0;
  for (const chunk of errorChunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { bytes, secretBlocked, cancelled, streamReadFailed };
}

export async function settleNon2xxResponse(
  deps: StepPersistenceDeps,
  ctx: StepRuntimeContext,
  proxyResult: NativeProxyInvocationResult,
  archiveWriter: BoundedRawArchiveWriter,
): Promise<StepExecutionOutcome> {
  const httpStatus = proxyResult.httpStatus;
  const { bytes, secretBlocked, cancelled, streamReadFailed } = await readNon2xxBody(
    deps,
    ctx,
    proxyResult.body,
    archiveWriter,
  );

  const archiveResult = await archiveWriter.finish({
    requestArchived: ctx.requestArchived,
    requestWriteFailed: ctx.requestWriteFailed,
    streamCompletedCleanly: !streamReadFailed && !cancelled && !secretBlocked,
    cancelled,
    secretBlocked,
  });

  const endMs = deps.now();
  const status: StepExecutionOutcome["status"] = cancelled ? "cancelled" : "failed";
  const stopReason: NormalizedStopReason = cancelled ? "cancelled" : "error";
  let error: MessageErrorSummary | null = null;
  if (!cancelled) {
    error = secretBlocked
      ? { code: "secret-guard", message: "无法安全转发模型响应", retryable: false }
      : {
          code: "upstream",
          message: extractPublicHttpErrorMessage(bytes, httpStatus),
          retryable: isRetryableHttpStatus(httpStatus),
        };
  }

  ensureCallBaseline(deps, ctx, undefined, archiveResult.captureState);
  ctx.accumulator.finishCall(status, endMs);

  deps.store.finalizeCall({
    callId: ctx.callId,
    transportAttemptCount: ctx.transportAttemptCount,
    authRefreshCount: ctx.authRefreshCount,
    responseObjectId: archiveResult.responseObjectId,
    continuationObjectId: null,
    continuationBindingFingerprint: serializeBindingFingerprint(
      buildStepFingerprint(ctx),
    ),
    toolDetailObjectIds: ctx.toolDetailObjectIds,
    objectCaptureState: archiveResult.captureState,
    usage: ctx.latestUsage,
    usageRaw: ctx.latestRawUsage,
    finishReason: null,
    stopReasonNormalized: stopReason,
    httpStatus,
    error,
    firstByteAt:
      ctx.firstByteAtMs !== null ? new Date(ctx.firstByteAtMs).toISOString() : null,
    firstTokenAt: null,
    completedAt: new Date(endMs).toISOString(),
    ttftMs: null,
    durationMs: Math.max(0, endMs - ctx.startedAtMs),
  });

  return {
    callId: ctx.callId,
    messageId: ctx.input.messageId,
    status,
    segments: ctx.accumulator.getPublicSegments(),
    persistedSegments: ctx.accumulator.getPersistedSegments(),
    displayMeta: ctx.accumulator.buildDisplayMeta(ctx.input.displayMetaBase, false),
    messageRevision: ctx.currentRevision,
    usage: ctx.latestUsage,
    stopReason,
    finishReason: null,
    error,
    objectCaptureState: archiveResult.captureState,
    pendingLocalToolCalls: [],
    requiresPauseTurnContinuation: false,
    continuationState: null,
  };
}

export async function settle2xxPumpResult(
  deps: StepPersistenceDeps,
  ctx: StepRuntimeContext,
  pumpResult: SinglePumpResult,
  archiveWriter: BoundedRawArchiveWriter,
): Promise<StepExecutionOutcome> {
  deps.streamHub.flush(ctx.input.conversationId);

  const endMs = deps.now();
  const summary = pumpResult.summary;
  const finalUsage =
    summary.usage.provenance !== "unavailable" ? summary.usage : ctx.latestUsage;
  const finalRawUsage = summary.rawUsage ?? ctx.latestRawUsage;
  const finalFinishReason = summary.finishReason ?? ctx.decoderFinishReason;

  const { status, stopReason, error } = classifyPumpOutcome({
    pumpResult,
    summary,
    protocolError: ctx.protocolError,
    decoderStopReason: ctx.decoderStopReason,
  });

  const callEndBoundaries = ctx.accumulator.finishCall(status, endMs);
  await persistSummaryToolDetails(deps, ctx, summary);
  enqueueCallEndCommit(deps, ctx, callEndBoundaries, finalUsage);

  const streamCompletedCleanly =
    pumpResult.termination === "clean" && summary.endedCleanly;
  const [archiveResult, continuationObjectId] = await Promise.all([
    archiveWriter.finish({
      requestArchived: ctx.requestArchived,
      requestWriteFailed: ctx.requestWriteFailed,
      streamCompletedCleanly,
      cancelled: pumpResult.termination === "cancelled",
      secretBlocked: pumpResult.termination === "secret-blocked",
    }),
    writeContinuationObject(deps, ctx, summary),
    Promise.all(ctx.pendingCommitPromises),
  ]);

  const hasWriteFailure =
    archiveResult.captureState === "write-failed" ||
    ctx.requestWriteFailed ||
    ctx.auxiliaryWriteFailed;
  const finalCaptureState: ObjectCaptureState = hasWriteFailure
    ? "write-failed"
    : archiveResult.captureState;

  ensureCallBaseline(deps, ctx, undefined, finalCaptureState);

  const ttftMs =
    ctx.firstTokenAtMs !== null
      ? Math.max(0, ctx.firstTokenAtMs - ctx.startedAtMs)
      : null;

  // Settle ONLY this CallAttempt; NEVER call finalizeRun here!
  deps.store.finalizeCall({
    callId: ctx.callId,
    transportAttemptCount: ctx.transportAttemptCount,
    authRefreshCount: ctx.authRefreshCount,
    responseObjectId: archiveResult.responseObjectId,
    continuationObjectId,
    continuationBindingFingerprint: serializeBindingFingerprint(
      buildStepFingerprint(ctx),
    ),
    toolDetailObjectIds: ctx.toolDetailObjectIds,
    objectCaptureState: finalCaptureState,
    usage: finalUsage,
    usageRaw: finalRawUsage,
    finishReason: finalFinishReason,
    stopReasonNormalized: stopReason,
    httpStatus: ctx.httpStatus,
    error,
    firstByteAt:
      ctx.firstByteAtMs !== null ? new Date(ctx.firstByteAtMs).toISOString() : null,
    firstTokenAt:
      ctx.firstTokenAtMs !== null ? new Date(ctx.firstTokenAtMs).toISOString() : null,
    completedAt: new Date(endMs).toISOString(),
    ttftMs,
    durationMs: Math.max(0, endMs - ctx.startedAtMs),
  });

  return {
    callId: ctx.callId,
    messageId: ctx.input.messageId,
    status,
    segments: ctx.accumulator.getPublicSegments(),
    persistedSegments: ctx.accumulator.getPersistedSegments(),
    displayMeta: ctx.accumulator.buildDisplayMeta(ctx.input.displayMetaBase, false),
    messageRevision: ctx.currentRevision,
    usage: finalUsage,
    stopReason,
    finishReason: finalFinishReason,
    error,
    objectCaptureState: finalCaptureState,
    pendingLocalToolCalls: summary.pendingLocalToolCalls,
    requiresPauseTurnContinuation: summary.requiresPauseTurnContinuation,
    continuationState: summary.continuationState,
  };
}
