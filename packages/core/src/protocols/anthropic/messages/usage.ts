import { row } from "../../translation/json.js";
import {
  normalizeUsage,
  safeTokenCount,
  type NormalizeUsageOptions,
} from "../../translation/usage.js";

export function readUsage(raw: unknown, options: NormalizeUsageOptions = {}) {
  const usage = row(raw);
  const rawInput = safeTokenCount(usage.input_tokens);
  const tokensCacheRead = safeTokenCount(usage.cache_read_input_tokens);
  const tokensCacheWrite = safeTokenCount(usage.cache_creation_input_tokens);
  let tokensIn: number | null = null;
  if (rawInput !== null) {
    tokensIn = rawInput + (tokensCacheRead ?? 0) + (tokensCacheWrite ?? 0);
  } else if (tokensCacheRead !== null || tokensCacheWrite !== null) {
    tokensIn = (tokensCacheRead ?? 0) + (tokensCacheWrite ?? 0);
  }
  const outputDetails = row(usage.output_tokens_details);
  return normalizeUsage(
    {
      tokensIn,
      tokensCacheRead,
      tokensCacheWrite,
      tokensOut: safeTokenCount(usage.output_tokens),
      tokensReasoning:
        safeTokenCount(usage.reasoning_tokens) ??
        safeTokenCount(outputDetails.reasoning_tokens),
    },
    options,
  );
}
