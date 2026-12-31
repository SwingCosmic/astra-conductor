import { row } from "../../translation/json.js";
import {
  normalizeUsage,
  safeTokenCount,
  type NormalizeUsageOptions,
} from "../../translation/usage.js";

export function readUsage(raw: unknown, options: NormalizeUsageOptions = {}) {
  const usage = row(raw);
  const promptDetails = row(usage.prompt_tokens_details);
  const completionDetails = row(usage.completion_tokens_details);
  return normalizeUsage(
    {
      tokensIn: safeTokenCount(usage.prompt_tokens),
      tokensCacheRead:
        safeTokenCount(promptDetails.cached_tokens) ??
        safeTokenCount(usage.prompt_cache_hit_tokens),
      tokensCacheWrite: null,
      tokensOut: safeTokenCount(usage.completion_tokens),
      tokensReasoning: safeTokenCount(completionDetails.reasoning_tokens),
    },
    options,
  );
}
