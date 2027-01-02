import { randomUUID } from "node:crypto";
import type {
  JsonValue,
  MessageDisplayMeta,
  NormalizedUsage,
} from "@astra-conductor/contract/graph-agent";
import {
  toPublicSegment,
  type ICommitQueue,
  type IConversationObjectStore,
  type IConversationStore,
  type IRunStreamHub,
  type LocalToolCandidate,
  type PairedLocalToolResult,
  type PendingLocalToolCall,
  type PersistedMessageSegment,
  type PersistedToolMessageSegment,
  type ToolDetailPayload,
} from "../ports.js";
import { clonePersistedSegment } from "../stream/segment-timing.js";
import type {
  LoopToolDispatchPort,
  LoopToolExecutionResult,
  LoopToolExecutionStatus,
} from "./types.js";

const MAX_OUTPUT_PREVIEW_CHARS = 512;
const ABORT_RACE_SENTINEL = Symbol("loop-tool-abort-race");

export interface ExecuteLocalToolBatchInput {
  readonly conversationId: string;
  readonly workspaceId: string;
  readonly turnId: string;
  readonly messageId: string;
  readonly stepId: string;
  readonly stepIndex: number;
  readonly calls: readonly PendingLocalToolCall[];
  readonly effectiveLocalTools: readonly LocalToolCandidate[];
  readonly maxConcurrentToolCalls: number;
  readonly dispatcher: LoopToolDispatchPort;
  readonly store: IConversationStore;
  readonly objectStore?: IConversationObjectStore;
  readonly commitQueue: ICommitQueue;
  readonly streamHub: IRunStreamHub;
  readonly segments: readonly PersistedMessageSegment[];
  readonly currentRevision: number;
  readonly displayMeta?: MessageDisplayMeta;
  readonly cumulativeUsage: NormalizedUsage;
  readonly signal: AbortSignal;
  readonly isFinalized?: () => boolean;
  readonly onLateToolResult?: (result: LoopToolExecutionResult) => void;
  readonly now?: () => number;
  readonly idGenerator?: () => string;
}

export interface ExecuteLocalToolBatchResult {
  readonly pairedResults: readonly PairedLocalToolResult[];
  readonly executionResults: readonly LoopToolExecutionResult[];
  readonly persistedSegments: readonly PersistedMessageSegment[];
  readonly messageRevision: number;
  /** Number of calls actually dispatched to `dispatcher.executeToolCall`. */
  readonly dispatchedCount: number;
  /** Total pending local calls handled in this batch. */
  readonly processedCount: number;
  readonly hasUnknownEffect: boolean;
  readonly unknownEffectCallIds: readonly string[];
  readonly cancelled: boolean;
}

/**
 * Converges all non-terminal `origin === "local" && state === "pending"` segments to `"cancelled"`
 * when the loop stops before dispatching a step's pending local tool calls.
 */
export function cancelPendingLocalToolSegments(
  segments: readonly PersistedMessageSegment[],
  nowMs: number,
): PersistedMessageSegment[] {
  return segments.map(seg => {
    const cloned = clonePersistedSegment(seg);
    if (
      cloned.kind === "tool" &&
      cloned.origin === "local" &&
      cloned.state === "pending"
    ) {
      return {
        ...cloned,
        state: "cancelled",
        endedAt: nowMs,
        durationMs: Math.max(1000, nowMs - cloned.startedAt),
      };
    }
    return cloned;
  });
}

function truncatePreview(value: string): string {
  if (value.length <= MAX_OUTPUT_PREVIEW_CHARS) return value;
  return `${value.slice(0, MAX_OUTPUT_PREVIEW_CHARS - 3)}...`;
}

function mapToolStatusToSegmentState(
  status: LoopToolExecutionStatus,
): PersistedToolMessageSegment["state"] {
  switch (status) {
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    case "cancelled":
      return "cancelled";
    case "unknown-effect":
      return "incomplete";
  }
}

function tryParseArguments(
  call: PendingLocalToolCall,
): { ok: true; value: JsonValue } | { ok: false; message: string } {
  if (call.parsedArguments !== undefined) {
    return { ok: true, value: call.parsedArguments };
  }
  const raw = call.rawArguments.trim();
  if (raw.length === 0) {
    return { ok: false, message: "工具调用参数为空或未完整闭合" };
  }
  try {
    return { ok: true, value: JSON.parse(raw) as JsonValue };
  } catch (error) {
    const detail = error instanceof Error ? error.message : "JSON 解析失败";
    return { ok: false, message: `工具调用参数 JSON 无效或截断: ${detail}` };
  }
}

function buildSyntheticErrorResult(params: {
  operationId: string;
  call: PendingLocalToolCall;
  code: string;
  message: string;
  summaryText: string;
}): LoopToolExecutionResult {
  const { operationId, call, code, message, summaryText } = params;
  return {
    operationId,
    callId: call.callId,
    toolName: call.name,
    status: "failed",
    error: {
      code,
      message,
      retryable: false,
      effect: "none",
    },
    summaryText,
    outputPreview: truncatePreview(message),
    modelOutput: JSON.stringify({
      ok: false,
      error: {
        code,
        message,
        retryable: false,
      },
    }),
  };
}

function buildCancelledToolResult(
  operationId: string,
  call: PendingLocalToolCall,
): LoopToolExecutionResult {
  return {
    operationId,
    callId: call.callId,
    toolName: call.name,
    status: "cancelled",
    error: {
      code: "CANCELLED",
      message: "工具调用已取消",
      retryable: false,
      effect: "none",
    },
    summaryText: "已取消",
    modelOutput: JSON.stringify({
      ok: false,
      error: {
        code: "CANCELLED",
        message: "Tool execution was cancelled.",
        retryable: false,
      },
    }),
  };
}

function buildToolDetailPayload(
  call: PendingLocalToolCall,
  parsedInput: JsonValue | undefined,
  result: LoopToolExecutionResult,
): ToolDetailPayload {
  if (result.detailPayload) return result.detailPayload;
  return {
    callId: call.callId,
    name: call.name,
    origin: "local",
    input: parsedInput ?? call.rawArguments,
    output:
      result.data !== undefined
        ? (result.data as unknown as JsonValue)
        : result.modelOutput,
    ...(result.error ? { error: result.error as unknown as JsonValue } : {}),
  };
}

function applyResolvedToolDetailIds(
  segments: readonly PersistedMessageSegment[],
  resolvedDetailObjectIds: ReadonlyMap<string, string>,
): PersistedMessageSegment[] {
  if (resolvedDetailObjectIds.size === 0) {
    return segments.map(clonePersistedSegment);
  }
  return segments.map(seg => {
    const cloned = clonePersistedSegment(seg);
    if (cloned.kind === "tool" && !cloned.detailObjectId) {
      const detailObjectId = resolvedDetailObjectIds.get(cloned.id);
      if (detailObjectId) {
        (cloned as PersistedToolMessageSegment).detailObjectId = detailObjectId;
      }
    }
    return cloned;
  });
}

function findMatchingLocalToolSegmentIndex(
  segments: readonly PersistedMessageSegment[],
  callId: string,
): number {
  for (let i = segments.length - 1; i >= 0; i--) {
    const seg = segments[i]!;
    if (seg.kind === "tool" && seg.origin === "local" && seg.callId === callId) {
      return i;
    }
  }
  return -1;
}

function raceWithAbort<T>(
  work: Promise<T>,
  signal: AbortSignal,
  onLateSettle: (value: T) => void,
): Promise<T | typeof ABORT_RACE_SENTINEL> {
  if (signal.aborted) {
    work.then(onLateSettle, () => undefined);
    return Promise.resolve(ABORT_RACE_SENTINEL);
  }

  let settled = false;
  let onAbort: (() => void) | null = null;

  const abortPromise = new Promise<typeof ABORT_RACE_SENTINEL>(resolve => {
    onAbort = () => {
      // Yield a microtask so signal-aware dispatchers settling synchronously win the race.
      queueMicrotask(() => resolve(ABORT_RACE_SENTINEL));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });

  const guardedWork: Promise<T | typeof ABORT_RACE_SENTINEL> = work.then(
    value => {
      if (settled) {
        onLateSettle(value);
      }
      return value;
    },
    (error: unknown): typeof ABORT_RACE_SENTINEL => {
      if (settled) {
        return ABORT_RACE_SENTINEL;
      }
      throw error;
    },
  );

  return Promise.race([guardedWork, abortPromise]).finally(() => {
    settled = true;
    if (onAbort) {
      signal.removeEventListener("abort", onAbort);
    }
  });
}

/**
 * Executes a single step's local tool batch with:
 * - pre-dispatch filtering against `effectiveLocalTools` & JSON integrity check
 * - bounded concurrency (`maxConcurrentToolCalls`, Batch 1 default 4)
 * - live segment updates (`pending -> running -> completed/failed/cancelled/incomplete`)
 * - externalized `tool-call-detail` persistence (when `objectStore` is provided)
 * - ordered `CommitQueue` snapshots & sanitized `segment-delta` / `segment-committed` events
 * - `PairedLocalToolResult[]` strictly ordered by original `PendingLocalToolCall` order and keyed by `call.callId`
 */
export async function executeLocalToolBatch(
  input: ExecuteLocalToolBatchInput,
): Promise<ExecuteLocalToolBatchResult> {
  const now = input.now ?? Date.now;
  const idGenerator = input.idGenerator ?? randomUUID;
  const scopeKey = `${input.conversationId}:${input.messageId}`;
  const workingSegments: PersistedMessageSegment[] =
    input.segments.map(clonePersistedSegment);
  const allowedToolNames = new Set(input.effectiveLocalTools.map(tool => tool.name));
  const concurrency = Math.max(1, Math.floor(input.maxConcurrentToolCalls));

  let currentRevision = input.currentRevision;
  let dispatchedCount = 0;
  let anyCancelled = false;
  const unknownEffectCallIds: string[] = [];
  const commitPromises: Array<Promise<void>> = [];
  const resolvedDetailObjectIds = new Map<string, string>();

  const executionResults = new Array<LoopToolExecutionResult>(input.calls.length);
  const pairedResults = new Array<PairedLocalToolResult>(input.calls.length);

  const isLocked = (): boolean => Boolean(input.isFinalized?.());

  const publishToolDelta = (segment: PersistedToolMessageSegment): void => {
    if (isLocked()) return;
    input.streamHub.publish(input.conversationId, {
      type: "segment-delta",
      conversationId: input.conversationId,
      messageId: input.messageId,
      runId: input.turnId,
      segmentId: segment.id,
      kind: "tool",
      segmentPatch: toPublicSegment(segment),
    });
  };

  const markSegmentRunning = (callId: string): PersistedToolMessageSegment | null => {
    const idx = findMatchingLocalToolSegmentIndex(workingSegments, callId);
    if (idx < 0) return null;
    const existing = workingSegments[idx] as PersistedToolMessageSegment;
    const updated: PersistedToolMessageSegment = {
      ...existing,
      state: "running",
    };
    workingSegments[idx] = updated;
    publishToolDelta(updated);
    return updated;
  };

  const settleSegmentAndCommit = (
    call: PendingLocalToolCall,
    parsedInput: JsonValue | undefined,
    result: LoopToolExecutionResult,
  ): void => {
    const idx = findMatchingLocalToolSegmentIndex(workingSegments, call.callId);
    if (idx < 0) return;

    const existing = workingSegments[idx] as PersistedToolMessageSegment;
    const doneMs = now();
    const nextState = mapToolStatusToSegmentState(result.status);
    const updated: PersistedToolMessageSegment = {
      ...existing,
      state: nextState,
      summaryText: result.summaryText || existing.summaryText,
      ...(result.outputPreview !== undefined
        ? { outputPreview: truncatePreview(result.outputPreview) }
        : {}),
      endedAt: doneMs,
      durationMs: Math.max(1000, doneMs - existing.startedAt),
    };
    workingSegments[idx] = updated;
    publishToolDelta(updated);

    if (isLocked()) return;

    const detailPayload = buildToolDetailPayload(call, parsedInput, result);
    const partsSnapshot = workingSegments.map(clonePersistedSegment);
    const targetSegId = updated.id;
    const committedSegmentCopy = clonePersistedSegment(updated);

    const enqueued = input.commitQueue.enqueue(
      scopeKey,
      async () => {
        let detailObjectId: string | undefined;
        if (input.objectStore) {
          try {
            const meta = await input.objectStore.writeJsonObject({
              conversationId: input.conversationId,
              objectType: "tool-call-detail",
              value: detailPayload as unknown as JsonValue,
            });
            detailObjectId = meta.objectId;
          } catch {
            // Auxiliary detail write failure must not abort main loop.
          }
        }
        return { detailObjectId };
      },
      prepared => {
        if (isLocked()) return;
        if (prepared.detailObjectId) {
          resolvedDetailObjectIds.set(targetSegId, prepared.detailObjectId);
          const liveIdx = workingSegments.findIndex(seg => seg.id === targetSegId);
          if (liveIdx >= 0 && workingSegments[liveIdx]!.kind === "tool") {
            (workingSegments[liveIdx] as PersistedToolMessageSegment).detailObjectId =
              prepared.detailObjectId;
          }
          committedSegmentCopy.detailObjectId = prepared.detailObjectId;
        }
        const mergedParts = applyResolvedToolDetailIds(
          partsSnapshot,
          resolvedDetailObjectIds,
        );
        try {
          const committed = input.store.commitSegmentSnapshot({
            conversationId: input.conversationId,
            messageId: input.messageId,
            expectedRevision: currentRevision,
            parts: mergedParts,
            status: "streaming",
            ...(input.displayMeta ? { displayMeta: input.displayMeta } : {}),
            usageSummary: input.cumulativeUsage,
            nowIso: new Date(now()).toISOString(),
          });
          currentRevision = committed.revision;
          input.streamHub.publish(input.conversationId, {
            type: "segment-committed",
            conversationId: input.conversationId,
            messageId: input.messageId,
            runId: input.turnId,
            segment: toPublicSegment(committedSegmentCopy),
            ...(input.displayMeta ? { displayMeta: input.displayMeta } : {}),
            messageRevision: currentRevision,
          });
        } catch {
          // Stale revision or already finalized message: skip publishing stale commit event.
        }
      },
    );
    commitPromises.push(enqueued.done.catch(() => undefined));
  };

  const recordOutcome = (
    index: number,
    call: PendingLocalToolCall,
    parsedInput: JsonValue | undefined,
    result: LoopToolExecutionResult,
  ): void => {
    executionResults[index] = result;
    if (result.status === "cancelled") {
      anyCancelled = true;
    }
    if (result.status === "unknown-effect") {
      unknownEffectCallIds.push(call.callId);
    }
    pairedResults[index] = {
      callId: call.callId,
      name: call.name,
      output: result.modelOutput,
      ...(result.status === "failed" || result.status === "unknown-effect"
        ? { isError: true }
        : {}),
    };
    settleSegmentAndCommit(call, parsedInput, result);
  };

  const runSingleCall = async (index: number): Promise<void> => {
    const call = input.calls[index]!;

    if (input.signal.aborted) {
      recordOutcome(
        index,
        call,
        call.parsedArguments,
        buildCancelledToolResult(idGenerator(), call),
      );
      return;
    }

    if (!allowedToolNames.has(call.name)) {
      const result = buildSyntheticErrorResult({
        operationId: idGenerator(),
        call,
        code: "PERMISSION_REQUIRED",
        message: `本地工具 "${call.name}" 不在本步生效的工具清单中`,
        summaryText: `工具 ${call.name} 未获授权`,
      });
      recordOutcome(index, call, call.parsedArguments, result);
      return;
    }

    const parsed = tryParseArguments(call);
    if (!parsed.ok) {
      const result = buildSyntheticErrorResult({
        operationId: idGenerator(),
        call,
        code: "INVALID_ARGUMENT",
        message: parsed.message,
        summaryText: `工具 ${call.name} 参数无效`,
      });
      recordOutcome(index, call, undefined, result);
      return;
    }

    const normalizedCall: PendingLocalToolCall = {
      callId: call.callId,
      name: call.name,
      rawArguments: call.rawArguments,
      parsedArguments: parsed.value,
    };

    markSegmentRunning(call.callId);
    dispatchedCount += 1;

    try {
      const dispatchPromise = input.dispatcher.executeToolCall({
        conversationId: input.conversationId,
        workspaceId: input.workspaceId,
        turnId: input.turnId,
        messageId: input.messageId,
        stepId: input.stepId,
        stepIndex: input.stepIndex,
        call: normalizedCall,
        effectiveLocalTools: input.effectiveLocalTools,
        signal: input.signal,
      });

      const raced = await raceWithAbort(dispatchPromise, input.signal, lateResult => {
        input.onLateToolResult?.(lateResult);
      });

      if (raced === ABORT_RACE_SENTINEL) {
        recordOutcome(
          index,
          call,
          parsed.value,
          buildCancelledToolResult(idGenerator(), call),
        );
        return;
      }

      // Always enforce original call.callId & call.name on the recorded outcome.
      const sanitizedResult: LoopToolExecutionResult = {
        ...raced,
        callId: call.callId,
        toolName: call.name,
      };
      recordOutcome(index, call, parsed.value, sanitizedResult);
    } catch (error) {
      if (input.signal.aborted) {
        recordOutcome(
          index,
          call,
          parsed.value,
          buildCancelledToolResult(idGenerator(), call),
        );
        return;
      }
      const message =
        error instanceof Error && error.message.trim().length > 0
          ? error.message
          : "本地工具执行发生未知错误";
      const result = buildSyntheticErrorResult({
        operationId: idGenerator(),
        call,
        code: "INTERNAL_ERROR",
        message,
        summaryText: `工具 ${call.name} 执行失败`,
      });
      recordOutcome(index, call, parsed.value, result);
    }
  };

  let nextCursor = 0;
  const workerCount = Math.min(concurrency, input.calls.length);
  const workers = Array.from({ length: workerCount }, async () => {
    while (true) {
      const index = nextCursor++;
      if (index >= input.calls.length) break;
      await runSingleCall(index);
    }
  });

  await Promise.all(workers);
  await Promise.all(commitPromises);

  return {
    pairedResults,
    executionResults,
    persistedSegments: applyResolvedToolDetailIds(
      workingSegments,
      resolvedDetailObjectIds,
    ),
    messageRevision: currentRevision,
    dispatchedCount,
    processedCount: input.calls.length,
    hasUnknownEffect: unknownEffectCallIds.length > 0,
    unknownEffectCallIds,
    cancelled: anyCancelled || input.signal.aborted,
  };
}
