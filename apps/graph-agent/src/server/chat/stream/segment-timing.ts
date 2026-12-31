import type { ReasoningMessageSegment } from "@astra-conductor/contract/graph-agent";
import type { PersistedMessageSegment, PersistedToolMessageSegment } from "../ports.js";

const TERMINAL_TOOL_STATES = new Set<PersistedToolMessageSegment["state"]>([
  "completed",
  "failed",
  "cancelled",
  "incomplete",
]);

export function isTerminalToolState(
  state: PersistedToolMessageSegment["state"],
): boolean {
  return TERMINAL_TOOL_STATES.has(state);
}

export function clonePersistedSegment<T extends PersistedMessageSegment>(segment: T): T {
  if (segment.kind === "tool") {
    return {
      ...segment,
      sources: segment.sources.map(source => ({ ...source })),
    };
  }
  if (segment.kind === "step-boundary" && segment.usage) {
    return {
      ...segment,
      usage: {
        ...segment.usage,
        ...(segment.usage.toolUsage
          ? {
              toolUsage: {
                ...segment.usage.toolUsage,
                ...(segment.usage.toolUsage.byTool
                  ? {
                      byTool: segment.usage.toolUsage.byTool.map(item => ({ ...item })),
                    }
                  : {}),
              },
            }
          : {}),
      },
    };
  }
  return { ...segment };
}

/**
 * Terminal snapshot may ONLY append a missing text suffix; never overwrite or duplicate existing text.
 */
export function computeTextSuffix(
  existing: string,
  incoming: string,
  snapshot?: boolean,
): string {
  if (!snapshot) return incoming;
  if (incoming.startsWith(existing)) {
    return incoming.slice(existing.length);
  }
  return "";
}

export function resolveReasoningEndState(
  outcomeStatus: "completed" | "failed" | "cancelled" | "incomplete",
): ReasoningMessageSegment["state"] {
  if (outcomeStatus === "completed") return "completed";
  if (outcomeStatus === "cancelled") return "cancelled";
  return "failed";
}

export function resolveFinalPendingToolState(
  outcomeStatus: "completed" | "failed" | "cancelled" | "incomplete",
): PersistedToolMessageSegment["state"] {
  if (outcomeStatus === "cancelled") return "cancelled";
  if (outcomeStatus === "failed") return "failed";
  return "incomplete";
}

export function resolveOptionalPreview(
  incoming: string | undefined,
  existing: string | undefined,
): string | undefined {
  return incoming !== undefined ? incoming : existing;
}

export function computePrecedingActivityStats(
  segments: readonly PersistedMessageSegment[],
): {
  hasPrecedingActivity: boolean;
  maxReasoningDurationMs: number;
} {
  let hasPrecedingActivity = false;
  let maxReasoningDurationMs = 0;
  for (let i = segments.length - 1; i >= 0; i--) {
    const seg = segments[i]!;
    if (seg.kind === "text") break;
    if (seg.kind === "reasoning") {
      hasPrecedingActivity = true;
      if (typeof seg.durationMs === "number") {
        maxReasoningDurationMs = Math.max(maxReasoningDurationMs, seg.durationMs);
      }
    } else if (seg.kind === "tool") {
      hasPrecedingActivity = true;
    }
  }
  return { hasPrecedingActivity, maxReasoningDurationMs };
}

/**
 * Guarantees the §3.1 timing invariant:
 *   single reasoning duration <= workSpanDurationMs <= responseDurationMs.
 */
export function computeFinalResponseDurationMs(params: {
  responseStartedAt: number | null;
  nowMs: number;
  workSpanDurationsMs: Readonly<Record<string, number>>;
  segments: readonly PersistedMessageSegment[];
}): number {
  const rawDuration =
    params.responseStartedAt !== null
      ? Math.max(1000, params.nowMs - params.responseStartedAt)
      : 1000;
  let maxSpan = 0;
  for (const value of Object.values(params.workSpanDurationsMs)) {
    if (value > maxSpan) maxSpan = value;
  }
  let maxReasoning = 0;
  for (const seg of params.segments) {
    if (seg.kind === "reasoning" && typeof seg.durationMs === "number") {
      if (seg.durationMs > maxReasoning) maxReasoning = seg.durationMs;
    }
  }
  return Math.max(rawDuration, maxSpan, maxReasoning);
}
