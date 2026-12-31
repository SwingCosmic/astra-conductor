import type { ReasoningDisplayConfig } from "./types.js";
export interface ResolvedReasoningPolicy {
  readonly enabled: boolean;
  readonly showFullText: boolean;
  readonly showSummaryText: boolean;
  readonly publicMode: "full" | "summary" | "activity-only";
}

export function resolveReasoningPolicy(
  display: ReasoningDisplayConfig,
): ResolvedReasoningPolicy {
  const enabled = display.thinkingEnabled && display.mode !== "none";
  const showFullText = enabled && (display.mode === "full" || display.mode === "unknown");
  const showSummaryText = enabled && (display.mode === "summary" || showFullText);
  let publicMode: "full" | "summary" | "activity-only" = "full";
  if (display.mode === "summary") publicMode = "summary";
  else if (display.mode === "activity-only") publicMode = "activity-only";
  return { enabled, showFullText, showSummaryText, publicMode };
}
