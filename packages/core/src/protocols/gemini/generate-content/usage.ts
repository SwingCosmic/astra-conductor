import { row } from "../../translation/json.js";
import {
  normalizeUsage,
  safeTokenCount,
  type NormalizeUsageOptions,
} from "../../translation/usage.js";

export function readUsage(raw: unknown, options: NormalizeUsageOptions = {}) {
  const usage = row(raw);
  const tokensReasoning = safeTokenCount(usage.thoughtsTokenCount);
  const candidates = safeTokenCount(usage.candidatesTokenCount);
  return normalizeUsage(
    {
      tokensIn: safeTokenCount(usage.promptTokenCount),
      tokensCacheRead: safeTokenCount(usage.cachedContentTokenCount),
      tokensCacheWrite: null,
      tokensOut:
        candidates !== null || tokensReasoning !== null
          ? (candidates ?? 0) + (tokensReasoning ?? 0)
          : null,
      tokensReasoning,
    },
    options,
  );
}
