import type { NormalizedUsage } from "@astra-conductor/contract/graph-agent";
import { emptyUsage, mergeNormalizedUsages } from "@astra-conductor/core/internal";

export function createEmptyUsage(): NormalizedUsage {
  return emptyUsage();
}

/**
 * Aggregate message-level usage across multiple CallAttempts of the same assistant message.
 * Ignores `unavailable` entries so a failed retry attempt does not downgrade valid provider usage.
 */
export function aggregateNormalizedUsage(
  prior: NormalizedUsage | undefined,
  next: NormalizedUsage,
): NormalizedUsage {
  if (!prior || prior.provenance === "unavailable") return { ...next };
  if (next.provenance === "unavailable") return { ...prior };
  return mergeNormalizedUsages([prior, next]);
}
