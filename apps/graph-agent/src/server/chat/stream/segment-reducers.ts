import type {
  MessageSegment,
  ReasoningMessageSegment,
  StepBoundaryMessageSegment,
  TextMessageSegment,
} from "@astra-conductor/contract/graph-agent";
import type {
  DecodedNativeEvent,
  ToolDetailPayload,
} from "@astra-conductor/core/internal";
import {
  toPublicSegment,
  type PersistedMessageSegment,
  type PersistedToolMessageSegment,
} from "../ports.js";
import {
  clonePersistedSegment,
  computeTextSuffix,
  isTerminalToolState,
  resolveOptionalPreview,
} from "./segment-timing.js";

export type SegmentBoundaryReason =
  | "reasoning-closed"
  | "text-closed"
  | "tool-terminal"
  | "step-finish"
  | "call-end";

export interface CompletedSegmentBoundary {
  reason: SegmentBoundaryReason;
  segment: PersistedMessageSegment;
  toolDetail?: ToolDetailPayload;
}

export interface AccumulatedDeltaEvent {
  segmentId: string;
  kind: "text" | "reasoning" | "tool";
  delta?: string;
  segmentPatch?: Partial<MessageSegment>;
  /** True when a tool segment is newly created or transitions state (requires hard flush). */
  toolStateChanged: boolean;
}

export interface SegmentApplyResult {
  meaningfulContent: boolean;
  deltas: AccumulatedDeltaEvent[];
  completedBoundaries: CompletedSegmentBoundary[];
}

export function freezeOpenReasoningSegments(
  segments: PersistedMessageSegment[],
  nowMs: number,
  targetState: ReasoningMessageSegment["state"],
  excludeId?: string,
): CompletedSegmentBoundary[] {
  const closed: CompletedSegmentBoundary[] = [];
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]!;
    if (seg.kind !== "reasoning" || seg.state !== "running" || seg.id === excludeId) {
      continue;
    }
    const frozen: ReasoningMessageSegment = {
      ...seg,
      state: targetState,
      endedAt: nowMs,
      durationMs: Math.max(1000, nowMs - seg.startedAt),
    };
    segments[i] = frozen;
    closed.push({
      reason: "reasoning-closed",
      segment: clonePersistedSegment(frozen),
    });
  }
  return closed;
}

export function closeOpenTextSegments(
  segments: PersistedMessageSegment[],
  nowMs: number,
  targetState: "completed" | "incomplete",
  excludeId?: string,
): CompletedSegmentBoundary[] {
  const closed: CompletedSegmentBoundary[] = [];
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]!;
    if (seg.kind !== "text" || seg.state !== "streaming" || seg.id === excludeId) {
      continue;
    }
    const closedSeg: TextMessageSegment = { ...seg, state: targetState, endedAt: nowMs };
    segments[i] = closedSeg;
    closed.push({ reason: "text-closed", segment: clonePersistedSegment(closedSeg) });
  }
  return closed;
}

export function updateExistingTextSegment(params: {
  segments: PersistedMessageSegment[];
  idx: number;
  existing: TextMessageSegment;
  event: Extract<DecodedNativeEvent, { kind: "text" }>;
  nowMs: number;
  activeTextId: string | null;
  activeTextDone: boolean;
}): {
  result: SegmentApplyResult;
  nextActiveSpanStartedAt?: number;
  nextActiveTextDone?: boolean;
} {
  const { segments, idx, existing, event, nowMs, activeTextId, activeTextDone } = params;
  const suffix = computeTextSuffix(existing.text, event.delta, event.snapshot);

  if (existing.state !== "streaming") {
    if (suffix.length === 0) {
      return {
        result: { meaningfulContent: false, deltas: [], completedBoundaries: [] },
      };
    }
    segments[idx] = { ...existing, text: existing.text + suffix };
    const isCurrent = existing.id === activeTextId;
    return {
      result: {
        meaningfulContent: true,
        deltas: [
          {
            segmentId: existing.id,
            kind: "text",
            delta: suffix,
            toolStateChanged: false,
          },
        ],
        completedBoundaries: [],
      },
      ...(isCurrent ? { nextActiveSpanStartedAt: nowMs, nextActiveTextDone: true } : {}),
    };
  }

  const done = Boolean(event.done);
  const updated: TextMessageSegment = {
    ...existing,
    text: existing.text + suffix,
    state: done ? "completed" : "streaming",
    ...(done ? { endedAt: nowMs } : {}),
  };
  segments[idx] = updated;

  const deltas: AccumulatedDeltaEvent[] = [];
  if (suffix.length > 0 || done) {
    deltas.push({
      segmentId: existing.id,
      kind: "text",
      ...(suffix.length > 0 ? { delta: suffix } : {}),
      ...(done ? { segmentPatch: { state: "completed", endedAt: nowMs } } : {}),
      toolStateChanged: false,
    });
  }
  const completedBoundaries: CompletedSegmentBoundary[] = done
    ? [{ reason: "text-closed", segment: clonePersistedSegment(updated) }]
    : [];
  const shouldRefreshSpan =
    existing.id === activeTextId && (!activeTextDone || suffix.length > 0);

  return {
    result: { meaningfulContent: suffix.length > 0, deltas, completedBoundaries },
    ...(shouldRefreshSpan
      ? { nextActiveSpanStartedAt: nowMs, nextActiveTextDone: done }
      : {}),
  };
}

export function updateExistingReasoningSegment(params: {
  segments: PersistedMessageSegment[];
  idx: number;
  existing: ReasoningMessageSegment;
  event: Extract<DecodedNativeEvent, { kind: "reasoning" }>;
  nowMs: number;
}): SegmentApplyResult {
  const { segments, idx, existing, event, nowMs } = params;
  const suffix = computeTextSuffix(existing.text, event.delta, event.snapshot);
  const meaningfulContent = suffix.length > 0;

  if (existing.state !== "running") {
    if (suffix.length === 0) {
      return { meaningfulContent: false, deltas: [], completedBoundaries: [] };
    }
    segments[idx] = { ...existing, text: existing.text + suffix };
    return {
      meaningfulContent: true,
      deltas: [
        {
          segmentId: existing.id,
          kind: "reasoning",
          delta: suffix,
          toolStateChanged: false,
        },
      ],
      completedBoundaries: [],
    };
  }

  const followedByText = segments.slice(idx + 1).some(seg => seg.kind === "text");
  if (event.done || followedByText) {
    const durationMs = Math.max(1000, nowMs - existing.startedAt);
    const frozen: ReasoningMessageSegment = {
      ...existing,
      mode: event.mode,
      text: existing.text + suffix,
      state: "completed",
      endedAt: nowMs,
      durationMs,
    };
    segments[idx] = frozen;
    return {
      meaningfulContent,
      deltas: [
        {
          segmentId: existing.id,
          kind: "reasoning",
          ...(suffix.length > 0 ? { delta: suffix } : {}),
          segmentPatch: { state: "completed", endedAt: nowMs, durationMs },
          toolStateChanged: false,
        },
      ],
      completedBoundaries: [
        { reason: "reasoning-closed", segment: clonePersistedSegment(frozen) },
      ],
    };
  }

  segments[idx] = { ...existing, mode: event.mode, text: existing.text + suffix };
  const deltas: AccumulatedDeltaEvent[] =
    suffix.length > 0
      ? [
          {
            segmentId: existing.id,
            kind: "reasoning",
            delta: suffix,
            toolStateChanged: false,
          },
        ]
      : [];
  return { meaningfulContent, deltas, completedBoundaries: [] };
}

export function buildUpdatedToolSegment(
  existing: PersistedToolMessageSegment,
  event: Extract<DecodedNativeEvent, { kind: "tool" }>,
  nextState: PersistedToolMessageSegment["state"],
  nowMs: number,
): PersistedToolMessageSegment {
  const wasTerminal = isTerminalToolState(existing.state);
  const nowTerminal = isTerminalToolState(nextState);
  const mergedSources = new Map(existing.sources.map(s => [s.url, s]));
  for (const source of event.sources) mergedSources.set(source.url, { ...source });

  const inputPreview = resolveOptionalPreview(event.inputPreview, existing.inputPreview);
  const outputPreview = resolveOptionalPreview(
    event.outputPreview,
    existing.outputPreview,
  );
  const endedAt = !wasTerminal && nowTerminal ? nowMs : existing.endedAt;
  const durationMs =
    !wasTerminal && nowTerminal
      ? Math.max(1000, nowMs - existing.startedAt)
      : existing.durationMs;

  return {
    ...existing,
    origin: event.origin,
    callId: event.callId || existing.callId,
    name: event.name || existing.name,
    state: nextState,
    summaryText: event.summaryText || existing.summaryText,
    sources: [...mergedSources.values()],
    ...(inputPreview !== undefined ? { inputPreview } : {}),
    ...(outputPreview !== undefined ? { outputPreview } : {}),
    ...(endedAt !== undefined ? { endedAt } : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
  };
}

export function buildStepFinishSegment(params: {
  id: string;
  seq: number;
  event: Extract<DecodedNativeEvent, { kind: "step-finish" }>;
  stepMeta: { callId: string; stepIndex: number; attemptIndex: number };
}): StepBoundaryMessageSegment {
  return {
    id: params.id,
    seq: params.seq,
    kind: "step-boundary",
    phase: "finish",
    callId: params.stepMeta.callId,
    stepIndex: params.stepMeta.stepIndex,
    attemptIndex: params.stepMeta.attemptIndex,
    ...(params.event.finishReason !== undefined
      ? { finishReason: params.event.finishReason }
      : {}),
    ...(params.event.usage !== undefined ? { usage: params.event.usage } : {}),
  };
}

export function toPublicToolDelta(
  segment: PersistedToolMessageSegment,
  stateChanged: boolean,
): AccumulatedDeltaEvent {
  return {
    segmentId: segment.id,
    kind: "tool",
    segmentPatch: toPublicSegment(segment),
    toolStateChanged: stateChanged,
  };
}
