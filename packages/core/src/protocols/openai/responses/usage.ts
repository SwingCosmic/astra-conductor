import { row } from "../../translation/json.js";
import {
  normalizeUsage,
  safeTokenCount,
  type NormalizeUsageOptions,
} from "../../translation/usage.js";

export function readUsage(raw: unknown, options: NormalizeUsageOptions = {}) {
  const usage = row(raw);
  const inputDetails = row(usage.input_tokens_details);
  const outputDetails = row(usage.output_tokens_details);
  return normalizeUsage(
    {
      tokensIn: safeTokenCount(usage.input_tokens),
      tokensCacheRead: safeTokenCount(inputDetails.cached_tokens),
      tokensCacheWrite: null,
      tokensOut: safeTokenCount(usage.output_tokens),
      tokensReasoning: safeTokenCount(outputDetails.reasoning_tokens),
    },
    options,
  );
}
