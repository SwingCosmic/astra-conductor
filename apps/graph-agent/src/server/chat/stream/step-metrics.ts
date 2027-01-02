import type {
  JsonValue,
  MessageErrorSummary,
  NativeChatProtocol,
  NormalizedUsage,
} from "@astra-conductor/contract/graph-agent";
import {
  toPublicError,
  type ChatDecodeSummary,
  type NormalizedStopReason,
  type ReasoningDisplayConfig,
  type RequestMetaSummary,
} from "@astra-conductor/core/internal";
import type {
  BindingFingerprint,
  StepExecutionInput,
  StepExecutionOutcome,
} from "../ports.js";
import type { SegmentAccumulator } from "./SegmentAccumulator.js";
import { isSecretGuardError, type SinglePumpResult } from "./single-pump.js";
import { WatchdogTimeoutError, type StreamWatchdogs } from "./watchdogs.js";

const DEFAULT_REASONING_DISPLAY: ReasoningDisplayConfig = {
  thinkingEnabled: true,
  mode: "full",
};

export interface StepRuntimeContext {
  readonly input: StepExecutionInput;
  readonly callId: string;
  readonly protocol: NativeChatProtocol;
  readonly runId: string;
  readonly scopeKey: string;
  readonly keyPrefix: string;
  readonly requestMeta: RequestMetaSummary;
  readonly accumulator: SegmentAccumulator;
  readonly priorUsageSummary: NormalizedUsage | undefined;
  readonly startedAtMs: number;
  readonly startedAtIso: string;
  readonly stepAbortController: AbortController;
  readonly watchdogs: StreamWatchdogs;
  readonly resolvedDetailObjectIds: Map<string, string>;
  readonly toolDetailObjectIds: string[];
  readonly writtenToolDetailDigests: Map<string, string>;
  readonly pendingCommitPromises: Array<Promise<void>>;
  currentRevision: number;
  transportAttemptCount: number;
  authRefreshCount: number;
  baselineCreated: boolean;
  requestObjectId: string | undefined;
  requestArchived: boolean;
  requestWriteFailed: boolean;
  auxiliaryWriteFailed: boolean;
  upstreamModelId: string;
  bindingRevision: string;
  offeringId: string;
  firstByteAtMs: number | null;
  firstTokenAtMs: number | null;
  httpStatus: number | null;
  latestUsage: NormalizedUsage;
  latestRawUsage: JsonValue | null;
  protocolError: MessageErrorSummary | null;
  decoderFinishReason: string | null;
  decoderStopReason: NormalizedStopReason | null;
}

export function buildStepFingerprint(ctx: StepRuntimeContext): BindingFingerprint {
  return {
    providerId: ctx.input.selection.providerId,
    offeringId: ctx.offeringId,
    accountId: ctx.input.selection.accountId,
    protocol: ctx.protocol,
    upstreamModelId: ctx.upstreamModelId,
    bindingRevision: ctx.bindingRevision,
  };
}

export function resolveStepBindingDefaults(input: StepExecutionInput): {
  upstreamModelId: string;
  bindingRevision: string;
  offeringId: string;
} {
  const prepared = input.prepared;
  return {
    upstreamModelId: prepared ? prepared.upstreamModelId : input.selection.modelId,
    bindingRevision: prepared ? prepared.bindingRevision : input.expectedBindingRevision,
    offeringId:
      prepared?.environment.offeringId ??
      input.displayMetaBase?.offeringId ??
      input.selection.providerId,
  };
}

export function resolveReasoningDisplay(
  input: StepExecutionInput,
): ReasoningDisplayConfig {
  if (input.reasoningDisplay) return input.reasoningDisplay;
  if (!input.prepared) return DEFAULT_REASONING_DISPLAY;
  return {
    thinkingEnabled: input.prepared.effectiveThinking.thinkingEnabled,
    mode: input.prepared.effectiveThinking.reasoningMode === "none" ? "none" : "full",
  };
}

export function isRetryableHttpStatus(status: number): boolean {
  return status === 408 || status === 429 || (status >= 500 && status <= 599);
}

export function extractPublicHttpErrorMessage(bytes: Uint8Array, status: number): string {
  if (bytes.byteLength > 0) {
    try {
      const text = new TextDecoder("utf-8").decode(bytes);
      const parsed = JSON.parse(text) as {
        error?: { message?: unknown };
        message?: unknown;
      };
      let msg = "";
      if (typeof parsed?.error?.message === "string") {
        msg = parsed.error.message;
      } else if (typeof parsed?.message === "string") {
        msg = parsed.message;
      }
      if (msg.trim()) return msg.trim().slice(0, 500);
    } catch {
      // Fall back to generic HTTP status message.
    }
  }
  return `模型服务返回 HTTP ${status}`;
}

export function linkAbortSignals(
  parent: AbortSignal,
  child: AbortController,
): () => void {
  if (parent.aborted) {
    child.abort(parent.reason);
    return () => undefined;
  }
  const onAbort = () => child.abort(parent.reason);
  parent.addEventListener("abort", onAbort, { once: true });
  return () => parent.removeEventListener("abort", onAbort);
}

export function classifyInvokeFailure(
  invokeError: unknown,
  watchdogs: StreamWatchdogs,
  callerSignal: AbortSignal,
): {
  status: StepExecutionOutcome["status"];
  stopReason: NormalizedStopReason;
  error: MessageErrorSummary | null;
} {
  if (invokeError instanceof WatchdogTimeoutError || watchdogs.triggered !== null) {
    const err = watchdogs.triggered ?? (invokeError as Error);
    return {
      status: "incomplete",
      stopReason: "interrupted",
      error: { code: "watchdog-timeout", message: err.message, retryable: true },
    };
  }
  if (isSecretGuardError(invokeError)) {
    return {
      status: "failed",
      stopReason: "error",
      error: { code: "secret-guard", message: "无法安全转发模型响应", retryable: false },
    };
  }
  if (callerSignal.aborted) {
    return { status: "cancelled", stopReason: "cancelled", error: null };
  }
  return { status: "failed", stopReason: "error", error: toPublicError(invokeError) };
}

export function classifyPumpOutcome(params: {
  pumpResult: SinglePumpResult;
  summary: ChatDecodeSummary;
  protocolError: MessageErrorSummary | null;
  decoderStopReason: NormalizedStopReason | null;
}): {
  status: StepExecutionOutcome["status"];
  stopReason: NormalizedStopReason;
  error: MessageErrorSummary | null;
} {
  const { pumpResult, summary, protocolError, decoderStopReason } = params;
  if (pumpResult.termination === "watchdog-timeout") {
    const errMsg =
      pumpResult.error instanceof Error ? pumpResult.error.message : "上游响应超时中断";
    return {
      status: "incomplete",
      stopReason: "interrupted",
      error: { code: "watchdog-timeout", message: errMsg, retryable: true },
    };
  }
  if (pumpResult.termination === "cancelled") {
    return { status: "cancelled", stopReason: "cancelled", error: null };
  }
  if (pumpResult.termination === "secret-blocked") {
    return {
      status: "failed",
      stopReason: "error",
      error: { code: "secret-guard", message: "无法安全转发模型响应", retryable: false },
    };
  }
  if (pumpResult.termination === "stream-error" || !summary.endedCleanly) {
    return {
      status: "incomplete",
      stopReason: "interrupted",
      error: protocolError ?? {
        code: "stream-interrupted",
        message: "模型回复意外中断，已保留已收到的内容",
        retryable: true,
      },
    };
  }
  if (protocolError) {
    return { status: "failed", stopReason: "error", error: protocolError };
  }
  const stopReason =
    summary.stopReason !== "unknown" ? summary.stopReason : (decoderStopReason ?? "stop");
  return { status: "completed", stopReason, error: null };
}
