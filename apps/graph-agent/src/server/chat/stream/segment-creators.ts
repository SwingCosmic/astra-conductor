import type {
  ReasoningMessageSegment,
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
  closeOpenTextSegments,
  freezeOpenReasoningSegments,
  toPublicToolDelta,
  type CompletedSegmentBoundary,
  type SegmentApplyResult,
} from "./segment-reducers.js";
import {
  clonePersistedSegment,
  computePrecedingActivityStats,
  isTerminalToolState,
} from "./segment-timing.js";

export function createTextSegmentEntry(params: {
  id: string;
  seq: number;
  event: Extract<DecodedNativeEvent, { kind: "text" }>;
  nowMs: number;
  segments: PersistedMessageSegment[];
  activeSpanStartedAt: number | null;
  workSpanDurationsMs: Record<string, number>;
}): SegmentApplyResult {
  const { id, seq, event, nowMs, segments, activeSpanStartedAt, workSpanDurationsMs } =
    params;
  const completedBoundaries: CompletedSegmentBoundary[] = [
    ...freezeOpenReasoningSegments(segments, nowMs, "completed"),
    ...closeOpenTextSegments(segments, nowMs, "completed"),
  ];

  const { hasPrecedingActivity, maxReasoningDurationMs } =
    computePrecedingActivityStats(segments);
  if (hasPrecedingActivity) {
    const spanElapsed =
      activeSpanStartedAt !== null ? Math.max(1000, nowMs - activeSpanStartedAt) : 1000;
    workSpanDurationsMs[id] = Math.max(spanElapsed, maxReasoningDurationMs);
  }

  const created: TextMessageSegment = {
    id,
    seq,
    ...(hasPrecedingActivity ? { workSpanDurationMs: workSpanDurationsMs[id] } : {}),
    kind: "text",
    text: event.delta,
    state: event.done ? "completed" : "streaming",
    startedAt: nowMs,
    ...(event.done ? { endedAt: nowMs } : {}),
  };
  segments.push(created);

  if (event.done) {
    completedBoundaries.push({
      reason: "text-closed",
      segment: clonePersistedSegment(created),
    });
  }
  return {
    meaningfulContent: event.delta.length > 0,
    deltas: [
      {
        segmentId: id,
        kind: "text",
        delta: event.delta,
        segmentPatch: toPublicSegment(created),
        toolStateChanged: false,
      },
    ],
    completedBoundaries,
  };
}

export function createReasoningSegmentEntry(params: {
  id: string;
  seq: number;
  event: Extract<DecodedNativeEvent, { kind: "reasoning" }>;
  nowMs: number;
  segments: PersistedMessageSegment[];
}): SegmentApplyResult {
  const { id, seq, event, nowMs, segments } = params;
  const completedBoundaries: CompletedSegmentBoundary[] = [
    ...freezeOpenReasoningSegments(segments, nowMs, "completed"),
    ...closeOpenTextSegments(segments, nowMs, "completed"),
  ];

  const done = Boolean(event.done);
  const created: ReasoningMessageSegment = {
    id,
    seq,
    kind: "reasoning",
    mode: event.mode,
    text: event.delta,
    state: done ? "completed" : "running",
    startedAt: nowMs,
    ...(done ? { endedAt: nowMs, durationMs: 1000 } : {}),
  };
  segments.push(created);

  if (done) {
    completedBoundaries.push({
      reason: "reasoning-closed",
      segment: clonePersistedSegment(created),
    });
  }
  return {
    meaningfulContent: event.delta.length > 0 || event.mode === "activity-only" || !done,
    deltas: [
      {
        segmentId: id,
        kind: "reasoning",
        delta: event.delta,
        segmentPatch: toPublicSegment(created),
        toolStateChanged: false,
      },
    ],
    completedBoundaries,
  };
}

export function createToolSegmentEntry(params: {
  id: string;
  seq: number;
  event: Extract<DecodedNativeEvent, { kind: "tool" }>;
  nowMs: number;
  segments: PersistedMessageSegment[];
  consumeToolDetail: (id: string) => ToolDetailPayload | undefined;
}): SegmentApplyResult {
  const { id, seq, event, nowMs, segments, consumeToolDetail } = params;
  const completedBoundaries: CompletedSegmentBoundary[] = [
    ...freezeOpenReasoningSegments(segments, nowMs, "completed"),
    ...closeOpenTextSegments(segments, nowMs, "completed"),
  ];

  const terminal = isTerminalToolState(event.state);
  const created: PersistedToolMessageSegment = {
    id,
    seq,
    kind: "tool",
    origin: event.origin,
    callId: event.callId,
    name: event.name,
    state: event.state,
    summaryText: event.summaryText,
    sources: event.sources.map(source => ({ ...source })),
    ...(event.inputPreview !== undefined ? { inputPreview: event.inputPreview } : {}),
    ...(event.outputPreview !== undefined ? { outputPreview: event.outputPreview } : {}),
    startedAt: nowMs,
    ...(terminal ? { endedAt: nowMs, durationMs: 1000 } : {}),
  };
  segments.push(created);

  if (terminal) {
    const toolDetail = consumeToolDetail(id);
    completedBoundaries.push({
      reason: "tool-terminal",
      segment: clonePersistedSegment(created),
      ...(toolDetail ? { toolDetail } : {}),
    });
  }
  return {
    meaningfulContent: true,
    deltas: [toPublicToolDelta(created, true)],
    completedBoundaries,
  };
}
