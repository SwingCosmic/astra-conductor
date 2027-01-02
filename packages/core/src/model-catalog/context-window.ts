/**
 * Shared context-window sanity check and backend compaction hard-cap resolver.
 *
 * Used by:
 * 1. Chat usage visualization (`ConversationUsageAggregator`) — consumes `effectiveWindowTokens`
 * 2. Step prompt budget trimming (`budget.ts`) — consumes `compactionWindowTokens`
 * 3. Future context compaction triggers — consumes `compactionWindowTokens`
 */

export const FALLBACK_COMPACTION_WINDOW_TOKENS = 1_000_000 as const;

const MIN_PLAUSIBLE_CONTEXT_WINDOW_TOKENS = 4096;
const MIN_REFERENCE_FOR_RATIO_CHECK = 32768;
const FAR_BELOW_REFERENCE_RATIO = 0.2;
const GREATLY_EXCEEDED_RATIO = 1.25;

export type ContextWindowStatus = "valid" | "exceeded" | "ignored" | "unconfigured";

export type ContextWindowAnomalyReason =
  | "too-small"
  | "lte-max-output"
  | "far-below-reference"
  | "greatly-exceeded";

export type CompactionCapSource = "configured" | "fallback-1m" | "none";

export interface ContextWindowResolutionInput {
  /** Model's configured/resolved context window limit. */
  readonly configuredWindowTokens: number | null;
  /** Trusted reference context window from remote catalog or preset pack, if known. */
  readonly referenceWindowTokens?: number | null;
  /** Model's effective max output tokens, if known. */
  readonly maxOutputTokens?: number | null;
  /**
   * Latest upstream authoritative accepted input token count.
   * Only pass upstream-reported provider values (never local heuristic estimates).
   */
  readonly observedInputTokens?: number | null;
}

export interface ContextWindowResolution {
  /**
   * Display denominator for frontend usage ring & popover:
   * - `valid` / `exceeded` -> `configuredWindowTokens`
   * - `ignored` / `unconfigured` -> `null` (1M backend fallback is never exposed as UI denominator)
   */
  readonly effectiveWindowTokens: number | null;
  /**
   * Backend budget trimming & compaction hard cap:
   * - `valid` -> `configuredWindowTokens` (`compactionCapSource: "configured"`)
   * - `ignored` -> `1_000_000` (`compactionCapSource: "fallback-1m"`)
   * - `exceeded` -> `1_000_000` when `configuredWindowTokens < 1_000_000`, else `null`
   * - `unconfigured` -> `null` (`compactionCapSource: "none"`)
   */
  readonly compactionWindowTokens: number | null;
  readonly compactionCapSource: CompactionCapSource;
  readonly configuredWindowTokens: number | null;
  readonly referenceWindowTokens: number | null;
  readonly status: ContextWindowStatus;
  readonly anomalyReason?: ContextWindowAnomalyReason;
}

function normalizePositiveInt(value: number | null | undefined): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return null;
  }
  return Math.floor(value);
}

export function resolveEffectiveContextWindow(
  input: ContextWindowResolutionInput,
): ContextWindowResolution {
  const configured = normalizePositiveInt(input.configuredWindowTokens);
  const reference = normalizePositiveInt(input.referenceWindowTokens);
  const maxOutput = normalizePositiveInt(input.maxOutputTokens);
  const observed = normalizePositiveInt(input.observedInputTokens);

  if (configured === null) {
    return {
      effectiveWindowTokens: null,
      compactionWindowTokens: null,
      compactionCapSource: "none",
      configuredWindowTokens: null,
      referenceWindowTokens: reference,
      status: "unconfigured",
    };
  }

  let anomalyReason: ContextWindowAnomalyReason | undefined;
  if (configured < MIN_PLAUSIBLE_CONTEXT_WINDOW_TOKENS) {
    anomalyReason = "too-small";
  } else if (maxOutput !== null && configured <= maxOutput) {
    anomalyReason = "lte-max-output";
  } else if (
    reference !== null &&
    reference >= MIN_REFERENCE_FOR_RATIO_CHECK &&
    configured <= reference * FAR_BELOW_REFERENCE_RATIO
  ) {
    anomalyReason = "far-below-reference";
  } else if (observed !== null && observed > configured * GREATLY_EXCEEDED_RATIO) {
    anomalyReason = "greatly-exceeded";
  }

  if (anomalyReason !== undefined) {
    return {
      effectiveWindowTokens: null,
      compactionWindowTokens: FALLBACK_COMPACTION_WINDOW_TOKENS,
      compactionCapSource: "fallback-1m",
      configuredWindowTokens: configured,
      referenceWindowTokens: reference,
      status: "ignored",
      anomalyReason,
    };
  }

  if (observed !== null && observed > configured) {
    const useFallback = configured < FALLBACK_COMPACTION_WINDOW_TOKENS;
    return {
      effectiveWindowTokens: configured,
      compactionWindowTokens: useFallback ? FALLBACK_COMPACTION_WINDOW_TOKENS : null,
      compactionCapSource: useFallback ? "fallback-1m" : "none",
      configuredWindowTokens: configured,
      referenceWindowTokens: reference,
      status: "exceeded",
    };
  }

  return {
    effectiveWindowTokens: configured,
    compactionWindowTokens: configured,
    compactionCapSource: "configured",
    configuredWindowTokens: configured,
    referenceWindowTokens: reference,
    status: "valid",
  };
}
