import type {
  MessageDisplayMeta,
  MessageSegment,
  NoticeMessageSegment,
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
  createReasoningSegmentEntry,
  createTextSegmentEntry,
  createToolSegmentEntry,
} from "./segment-creators.js";
import {
  buildStepFinishSegment,
  buildUpdatedToolSegment,
  closeOpenTextSegments,
  freezeOpenReasoningSegments,
  toPublicToolDelta,
  updateExistingReasoningSegment,
  updateExistingTextSegment,
  type CompletedSegmentBoundary,
  type SegmentApplyResult,
} from "./segment-reducers.js";
import {
  clonePersistedSegment,
  computeFinalResponseDurationMs,
  isTerminalToolState,
  resolveFinalPendingToolState,
  resolveReasoningEndState,
} from "./segment-timing.js";

export interface SegmentAccumulatorOptions {
  initialSegments?: readonly PersistedMessageSegment[];
  initialWorkSpanDurationsMs?: Readonly<Record<string, number>>;
  responseStartedAt?: number | null;
  /** Optional prefix applied to decoded event keys to prevent cross-step/attempt ID collisions. */
  keyPrefix?: string;
}

function toolPublicFieldsEqual(
  a: PersistedToolMessageSegment,
  b: PersistedToolMessageSegment,
): boolean {
  if (
    a.name !== b.name ||
    a.state !== b.state ||
    a.summaryText !== b.summaryText ||
    a.inputPreview !== b.inputPreview ||
    a.outputPreview !== b.outputPreview ||
    a.sources.length !== b.sources.length
  ) {
    return false;
  }
  for (let i = 0; i < a.sources.length; i++) {
    const sa = a.sources[i]!;
    const sb = b.sources[i]!;
    if (sa.url !== sb.url || sa.title !== sb.title) return false;
  }
  return true;
}

/**
 * Server-authoritative segment & activity timeline state machine (migrated from chat-content.ts).
 *
 * Enforces §3.1 timing invariants, detects all 5 segment completion boundaries (§4.4),
 * handles `local-tool-call`, and keeps `tool.detailObjectId` internal on persisted segments.
 */
export class SegmentAccumulator {
  private readonly segments: PersistedMessageSegment[];
  private readonly keyPrefix: string;
  private readonly workSpanDurationsMs: Record<string, number>;
  private readonly pendingToolDetails = new Map<string, ToolDetailPayload>();

  private nextSeq: number;
  private responseStartedAt: number | null;
  private responseDurationMs: number | null = null;
  private activeSpanStartedAt: number | null = null;
  private activeTextId: string | null = null;
  private activeTextDone = false;

  constructor(options: SegmentAccumulatorOptions = {}) {
    this.segments = (options.initialSegments ?? []).map(clonePersistedSegment);
    this.keyPrefix = options.keyPrefix ?? "";
    this.workSpanDurationsMs = { ...(options.initialWorkSpanDurationsMs ?? {}) };
    this.responseStartedAt = options.responseStartedAt ?? null;
    this.nextSeq = this.segments.reduce((max, seg) => Math.max(max, seg.seq), 0) + 1;

    const lastText = [...this.segments].reverse().find(seg => seg.kind === "text");
    if (lastText) {
      this.activeTextId = lastText.id;
      this.activeTextDone = lastText.state !== "streaming";
    }
  }

  /** Called once upstream dispatch starts (AFTER prepareChat and local turn assembly). */
  markRequestDispatched(nowMs: number): void {
    if (this.responseStartedAt === null) this.responseStartedAt = nowMs;
    if (this.activeSpanStartedAt === null) this.activeSpanStartedAt = nowMs;
  }

  /** Attach an internal tool-call-detail object ID onto a persisted tool segment by id or callId. */
  attachToolDetailObjectId(
    segmentId: string,
    detailObjectId: string,
    callId?: string,
  ): string | null {
    let seg = this.segments.find(
      (item): item is PersistedToolMessageSegment =>
        item.kind === "tool" && item.id === segmentId,
    );
    if (!seg && callId) {
      seg = [...this.segments]
        .reverse()
        .find(
          (item): item is PersistedToolMessageSegment =>
            item.kind === "tool" && item.callId === callId,
        );
    }
    if (!seg) return null;
    seg.detailObjectId = detailObjectId;
    return seg.id;
  }

  private scopedId(rawKey: string): string {
    return this.keyPrefix ? `${this.keyPrefix}${rawKey}` : rawKey;
  }

  private consumePendingToolDetail(id: string): ToolDetailPayload | undefined {
    const detail = this.pendingToolDetails.get(id);
    if (detail) this.pendingToolDetails.delete(id);
    return detail;
  }

  private applyTextEvent(
    event: Extract<DecodedNativeEvent, { kind: "text" }>,
    nowMs: number,
  ): SegmentApplyResult {
    const id = this.scopedId(event.key);
    const idx = this.segments.findIndex(seg => seg.id === id);
    const existing = idx >= 0 ? this.segments[idx] : undefined;
    if (!existing || existing.kind !== "text") {
      if (!event.delta && !event.done) {
        return { meaningfulContent: false, deltas: [], completedBoundaries: [] };
      }
      const res = createTextSegmentEntry({
        id,
        seq: this.nextSeq++,
        event,
        nowMs,
        segments: this.segments,
        activeSpanStartedAt: this.activeSpanStartedAt,
        workSpanDurationsMs: this.workSpanDurationsMs,
      });
      this.responseStartedAt ??= nowMs;
      this.activeSpanStartedAt = nowMs;
      this.activeTextId = id;
      this.activeTextDone = Boolean(event.done);
      return res;
    }

    const updated = updateExistingTextSegment({
      segments: this.segments,
      idx,
      existing,
      event,
      nowMs,
      activeTextId: this.activeTextId,
      activeTextDone: this.activeTextDone,
    });
    if (updated.nextActiveSpanStartedAt !== undefined) {
      this.activeSpanStartedAt = updated.nextActiveSpanStartedAt;
    }
    if (updated.nextActiveTextDone !== undefined) {
      this.activeTextDone = updated.nextActiveTextDone;
    }
    return updated.result;
  }

  private applyReasoningEvent(
    event: Extract<DecodedNativeEvent, { kind: "reasoning" }>,
    nowMs: number,
  ): SegmentApplyResult {
    const id = this.scopedId(event.key);
    const idx = this.segments.findIndex(seg => seg.id === id);
    const existing = idx >= 0 ? this.segments[idx] : undefined;
    if (!existing || existing.kind !== "reasoning") {
      this.responseStartedAt ??= nowMs;
      this.activeSpanStartedAt ??= nowMs;
      this.activeTextDone = true;
      return createReasoningSegmentEntry({
        id,
        seq: this.nextSeq++,
        event,
        nowMs,
        segments: this.segments,
      });
    }
    return updateExistingReasoningSegment({
      segments: this.segments,
      idx,
      existing,
      event,
      nowMs,
    });
  }

  private applyToolEvent(
    event: Extract<DecodedNativeEvent, { kind: "tool" }>,
    nowMs: number,
  ): SegmentApplyResult {
    const id = this.scopedId(event.key);
    if (event.detailPayload) this.pendingToolDetails.set(id, event.detailPayload);

    const idx = this.segments.findIndex(seg => seg.id === id);
    const existing = idx >= 0 ? this.segments[idx] : undefined;
    if (!existing || existing.kind !== "tool") {
      this.responseStartedAt ??= nowMs;
      this.activeSpanStartedAt ??= nowMs;
      this.activeTextDone = true;
      return createToolSegmentEntry({
        id,
        seq: this.nextSeq++,
        event,
        nowMs,
        segments: this.segments,
        consumeToolDetail: segId => this.consumePendingToolDetail(segId),
      });
    }

    const wasTerminal = isTerminalToolState(existing.state);
    const nextState: PersistedToolMessageSegment["state"] =
      existing.state === "failed" && event.state === "running"
        ? existing.state
        : event.state;
    const updated = buildUpdatedToolSegment(existing, event, nextState, nowMs);
    this.segments[idx] = updated;

    const completedBoundaries: CompletedSegmentBoundary[] = [];
    const terminalEnriched =
      wasTerminal &&
      isTerminalToolState(nextState) &&
      !toolPublicFieldsEqual(existing, updated);
    if ((!wasTerminal && isTerminalToolState(nextState)) || terminalEnriched) {
      const toolDetail = this.consumePendingToolDetail(id);
      completedBoundaries.push({
        reason: "tool-terminal",
        segment: clonePersistedSegment(updated),
        ...(toolDetail ? { toolDetail } : {}),
      });
    }
    return {
      meaningfulContent: true,
      deltas: [toPublicToolDelta(updated, existing.state !== nextState)],
      completedBoundaries,
    };
  }

  private applyLocalToolCallEvent(
    event: Extract<DecodedNativeEvent, { kind: "local-tool-call" }>,
    nowMs: number,
  ): SegmentApplyResult {
    const trimmedArgs = event.rawArguments.trim();
    let inputPreview: string | undefined;
    if (trimmedArgs.length > 240) inputPreview = `${trimmedArgs.slice(0, 237)}...`;
    else if (trimmedArgs.length > 0) inputPreview = trimmedArgs;

    return this.applyToolEvent(
      {
        kind: "tool",
        key: `local-tool-${event.callId}`,
        origin: "local",
        callId: event.callId,
        name: event.name,
        state: "pending",
        summaryText: "",
        sources: [],
        ...(inputPreview !== undefined ? { inputPreview } : {}),
      },
      nowMs,
    );
  }

  applyEvent(
    event: DecodedNativeEvent,
    nowMs: number,
    stepMeta?: { callId: string; stepIndex: number; attemptIndex: number },
  ): SegmentApplyResult {
    if (event.kind === "text") return this.applyTextEvent(event, nowMs);
    if (event.kind === "reasoning") return this.applyReasoningEvent(event, nowMs);
    if (event.kind === "tool") return this.applyToolEvent(event, nowMs);
    if (event.kind === "local-tool-call") {
      return this.applyLocalToolCallEvent(event, nowMs);
    }
    if (event.kind === "step-finish") {
      const completedBoundaries: CompletedSegmentBoundary[] = [
        ...freezeOpenReasoningSegments(this.segments, nowMs, "completed"),
        ...closeOpenTextSegments(this.segments, nowMs, "completed"),
      ];
      if (stepMeta) {
        const stepSeg = buildStepFinishSegment({
          id: this.scopedId(`step-finish-${this.nextSeq}`),
          seq: this.nextSeq++,
          event,
          stepMeta,
        });
        this.segments.push(stepSeg);
        completedBoundaries.push({
          reason: "step-finish",
          segment: clonePersistedSegment(stepSeg),
        });
      }
      return { meaningfulContent: false, deltas: [], completedBoundaries };
    }
    if (event.kind === "notice") {
      this.appendNotice(event.level, event.code, event.text);
    }
    return { meaningfulContent: false, deltas: [], completedBoundaries: [] };
  }

  appendNotice(
    level: NoticeMessageSegment["level"],
    code: string,
    text: string,
  ): NoticeMessageSegment | null {
    if (this.segments.some(seg => seg.kind === "notice" && seg.code === code)) {
      return null;
    }
    const notice: NoticeMessageSegment = {
      id: this.scopedId(`notice-${code}-${this.nextSeq}`),
      seq: this.nextSeq++,
      kind: "notice",
      level,
      code,
      text,
    };
    this.segments.push(notice);
    return clonePersistedSegment(notice);
  }

  /** Boundary 5: settles open segments for a single CallAttempt without sealing the run. */
  finishCall(
    outcomeStatus: "completed" | "failed" | "cancelled" | "incomplete",
    nowMs: number,
  ): CompletedSegmentBoundary[] {
    const closed: CompletedSegmentBoundary[] = [
      ...freezeOpenReasoningSegments(
        this.segments,
        nowMs,
        resolveReasoningEndState(outcomeStatus),
      ),
      ...closeOpenTextSegments(
        this.segments,
        nowMs,
        outcomeStatus === "completed" ? "completed" : "incomplete",
      ),
    ];

    for (let i = 0; i < this.segments.length; i++) {
      const seg = this.segments[i]!;
      if (seg.kind !== "tool" || isTerminalToolState(seg.state)) continue;
      if (
        seg.origin === "local" &&
        seg.state === "pending" &&
        outcomeStatus === "completed"
      ) {
        continue;
      }
      const nextState: PersistedToolMessageSegment["state"] =
        outcomeStatus === "completed" ? "incomplete" : outcomeStatus;
      const updated: PersistedToolMessageSegment = {
        ...seg,
        state: nextState,
        endedAt: nowMs,
        durationMs: Math.max(1000, nowMs - seg.startedAt),
      };
      this.segments[i] = updated;
      const toolDetail = this.consumePendingToolDetail(seg.id);
      closed.push({
        reason: "call-end",
        segment: clonePersistedSegment(updated),
        ...(toolDetail ? { toolDetail } : {}),
      });
    }
    return closed;
  }

  /** Finalizes the entire assistant message run ONCE and freezes responseDurationMs. */
  finalizeRunTiming(
    outcomeStatus: "completed" | "failed" | "cancelled" | "incomplete",
    nowMs: number,
  ): void {
    this.finishCall(outcomeStatus, nowMs);
    const pendingToolState = resolveFinalPendingToolState(outcomeStatus);
    for (let i = 0; i < this.segments.length; i++) {
      const seg = this.segments[i]!;
      if (seg.kind === "tool" && !isTerminalToolState(seg.state)) {
        this.segments[i] = {
          ...seg,
          state: pendingToolState,
          endedAt: nowMs,
          durationMs: Math.max(1000, nowMs - seg.startedAt),
        };
      }
    }
    this.responseDurationMs = computeFinalResponseDurationMs({
      responseStartedAt: this.responseStartedAt,
      nowMs,
      workSpanDurationsMs: this.workSpanDurationsMs,
      segments: this.segments,
    });
    this.activeSpanStartedAt = null;
    this.activeTextDone = true;
  }

  getResponseStartedAt(): number | null {
    return this.responseStartedAt;
  }

  getResponseDurationMs(): number | null {
    return this.responseDurationMs;
  }

  getWorkSpanDurationsMs(): Record<string, number> {
    return { ...this.workSpanDurationsMs };
  }

  getPersistedSegment(id: string): PersistedMessageSegment | undefined {
    const found = this.segments.find(seg => seg.id === id);
    return found ? clonePersistedSegment(found) : undefined;
  }

  getPersistedSegments(): PersistedMessageSegment[] {
    return this.segments.map(clonePersistedSegment);
  }

  getPublicSegments(): MessageSegment[] {
    return this.segments.map(seg => toPublicSegment(clonePersistedSegment(seg)));
  }

  buildDisplayMeta(
    base:
      | Omit<
          MessageDisplayMeta,
          "responseStartedAt" | "responseDurationMs" | "workSpanDurationsMs"
        >
      | undefined,
    includeResponseDuration: boolean,
  ): MessageDisplayMeta | undefined {
    if (!base) return undefined;
    const hasSpans = Object.keys(this.workSpanDurationsMs).length > 0;
    return {
      ...base,
      responseStartedAt: this.responseStartedAt ?? Date.now(),
      ...(includeResponseDuration && this.responseDurationMs !== null
        ? { responseDurationMs: this.responseDurationMs }
        : {}),
      ...(hasSpans ? { workSpanDurationsMs: { ...this.workSpanDurationsMs } } : {}),
    };
  }
}
