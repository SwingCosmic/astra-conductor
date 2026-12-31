import type { NormalizedToolUsage, NormalizedUsage, UsageProvenance } from "./types.js";

/** Strictly distinguishes unreported (`null`) from explicitly reported zero (`0`). */
export function safeTokenCount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : null;
}

export function emptyUsage(toolUsage?: NormalizedToolUsage): NormalizedUsage {
  return {
    tokensIn: null,
    tokensOut: null,
    tokensCacheRead: null,
    tokensCacheWrite: null,
    tokensReasoning: null,
    provenance: "unavailable",
    ...(toolUsage ? { toolUsage } : {}),
  };
}

/**
 * Enforces cross-protocol token invariants (§4.4):
 * - `tokensCacheRead <= tokensIn`
 * - `tokensReasoning <= tokensOut`
 * while preserving strict `null` vs `0` semantics.
 */
export function enforceUsageInvariants(usage: NormalizedUsage): NormalizedUsage {
  let { tokensIn, tokensOut, tokensCacheRead, tokensReasoning } = usage;
  const { tokensCacheWrite } = usage;

  if (tokensCacheRead !== null) {
    if (tokensIn === null) {
      tokensIn = tokensCacheRead;
    } else if (tokensCacheRead > tokensIn) {
      tokensCacheRead = tokensIn;
    }
  }

  if (tokensReasoning !== null) {
    if (tokensOut === null) {
      tokensOut = tokensReasoning;
    } else if (tokensReasoning > tokensOut) {
      tokensReasoning = tokensOut;
    }
  }

  const hasAnyToken =
    tokensIn !== null ||
    tokensOut !== null ||
    tokensCacheRead !== null ||
    tokensCacheWrite !== null ||
    tokensReasoning !== null;

  const provenance: UsageProvenance = hasAnyToken ? usage.provenance : "unavailable";

  return {
    tokensIn,
    tokensOut,
    tokensCacheRead,
    tokensCacheWrite,
    tokensReasoning,
    provenance,
    ...(usage.toolUsage ? { toolUsage: usage.toolUsage } : {}),
  };
}

export interface NormalizeUsageOptions {
  readonly partial?: boolean;
  readonly estimated?: boolean;
  readonly toolUsage?: NormalizedToolUsage;
}

export function normalizeUsage(
  tokens: Omit<NormalizedUsage, "provenance" | "toolUsage">,
  options: NormalizeUsageOptions = {},
): NormalizedUsage {
  return enforceUsageInvariants({
    ...tokens,
    provenance: options.partial
      ? "partial"
      : options.estimated
        ? "estimated"
        : "provider",
    ...(options.toolUsage ? { toolUsage: options.toolUsage } : {}),
  });
}

function addNullable(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return a + b;
}

export function mergeToolUsages(
  usages: readonly (NormalizedToolUsage | undefined)[],
): NormalizedToolUsage | undefined {
  let searches: number | undefined;
  let fetches: number | undefined;
  let imageSearches: number | undefined;
  let codeExecutions: number | undefined;
  const byToolMap = new Map<
    string,
    { name: string; count: number; failedCount: number }
  >();

  for (const item of usages) {
    if (!item) continue;
    if (item.searches !== undefined) searches = (searches ?? 0) + item.searches;
    if (item.fetches !== undefined) fetches = (fetches ?? 0) + item.fetches;
    if (item.imageSearches !== undefined)
      imageSearches = (imageSearches ?? 0) + item.imageSearches;
    if (item.codeExecutions !== undefined)
      codeExecutions = (codeExecutions ?? 0) + item.codeExecutions;
    for (const entry of item.byTool ?? []) {
      const existing = byToolMap.get(entry.name);
      if (existing) {
        existing.count += entry.count;
        existing.failedCount += entry.failedCount;
      } else {
        byToolMap.set(entry.name, { ...entry });
      }
    }
  }

  const result: NormalizedToolUsage = {
    ...(searches !== undefined ? { searches } : {}),
    ...(fetches !== undefined ? { fetches } : {}),
    ...(imageSearches !== undefined ? { imageSearches } : {}),
    ...(codeExecutions !== undefined ? { codeExecutions } : {}),
    ...(byToolMap.size > 0 ? { byTool: [...byToolMap.values()] } : {}),
  };

  return Object.keys(result).length > 0 ? result : undefined;
}

/** Aggregates normalized usages across multiple responses within one stream/call. */
export function mergeNormalizedUsages(
  usages: readonly NormalizedUsage[],
): NormalizedUsage {
  if (usages.length === 0) return emptyUsage();

  let tokensIn: number | null = null;
  let tokensOut: number | null = null;
  let tokensCacheRead: number | null = null;
  let tokensCacheWrite: number | null = null;
  let tokensReasoning: number | null = null;
  let hasProvider = false;
  let hasPartial = false;
  let hasEstimated = false;
  let hasUnavailable = false;

  for (const item of usages) {
    tokensIn = addNullable(tokensIn, item.tokensIn);
    tokensOut = addNullable(tokensOut, item.tokensOut);
    tokensCacheRead = addNullable(tokensCacheRead, item.tokensCacheRead);
    tokensCacheWrite = addNullable(tokensCacheWrite, item.tokensCacheWrite);
    tokensReasoning = addNullable(tokensReasoning, item.tokensReasoning);
    if (item.provenance === "provider") hasProvider = true;
    else if (item.provenance === "partial") hasPartial = true;
    else if (item.provenance === "estimated") hasEstimated = true;
    else hasUnavailable = true;
  }

  const toolUsage = mergeToolUsages(usages.map(u => u.toolUsage));

  let provenance: UsageProvenance;
  if (!hasProvider && !hasPartial && !hasEstimated) {
    provenance = "unavailable";
  } else if (hasPartial || (hasProvider && hasUnavailable)) {
    provenance = "partial";
  } else if (hasEstimated) {
    provenance = "estimated";
  } else {
    provenance = "provider";
  }

  return enforceUsageInvariants({
    tokensIn,
    tokensOut,
    tokensCacheRead,
    tokensCacheWrite,
    tokensReasoning,
    provenance,
    ...(toolUsage ? { toolUsage } : {}),
  });
}
