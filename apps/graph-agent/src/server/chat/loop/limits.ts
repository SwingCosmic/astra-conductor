import { AppError } from "@astra-conductor/core/internal";
import type {
  ActiveLoopProfileId,
  LoopLimits,
  LoopPolicyOverrides,
  LoopProfilePolicy,
} from "./types.js";

export interface NumericRange {
  readonly min: number;
  readonly max: number;
}

export interface LoopLimitRanges {
  readonly maxStepsPerTurn: NumericRange;
  readonly maxToolCallsPerTurn: NumericRange;
  readonly maxConcurrentToolCalls: NumericRange;
  readonly maxCallAttemptsPerStep: NumericRange;
}

export const DEFAULT_MAX_TOOL_CALLS_PER_TURN = 512;
export const DEFAULT_MAX_CONCURRENT_TOOL_CALLS = 4;

export const LOOP_PROFILE_DEFAULTS: Readonly<Record<ActiveLoopProfileId, LoopLimits>> = {
  chat: {
    maxStepsPerTurn: 32,
    maxToolCallsPerTurn: DEFAULT_MAX_TOOL_CALLS_PER_TURN,
    maxConcurrentToolCalls: DEFAULT_MAX_CONCURRENT_TOOL_CALLS,
    maxCallAttemptsPerStep: 2,
  },
  work: {
    maxStepsPerTurn: 128,
    maxToolCallsPerTurn: DEFAULT_MAX_TOOL_CALLS_PER_TURN,
    maxConcurrentToolCalls: DEFAULT_MAX_CONCURRENT_TOOL_CALLS,
    maxCallAttemptsPerStep: 3,
  },
};

export const LOOP_LIMIT_RANGES: Readonly<Record<ActiveLoopProfileId, LoopLimitRanges>> = {
  chat: {
    maxStepsPerTurn: { min: 1, max: 64 },
    maxToolCallsPerTurn: { min: 1, max: 4096 },
    maxConcurrentToolCalls: { min: 1, max: 16 },
    maxCallAttemptsPerStep: { min: 1, max: 5 },
  },
  work: {
    maxStepsPerTurn: { min: 1, max: 256 },
    maxToolCallsPerTurn: { min: 1, max: 4096 },
    maxConcurrentToolCalls: { min: 1, max: 16 },
    maxCallAttemptsPerStep: { min: 1, max: 5 },
  },
};

function assertValidProfileId(
  profileId: string,
): asserts profileId is ActiveLoopProfileId {
  if (profileId !== "chat" && profileId !== "work") {
    throw new AppError("validation", `不支持的循环模式配置: ${String(profileId)}`);
  }
}

function validateLimitValue(
  name: keyof LoopLimits,
  value: number,
  range: NumericRange,
): number {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    !Number.isInteger(value) ||
    value < range.min ||
    value > range.max
  ) {
    throw new AppError(
      "validation",
      `${name} 必须为 ${range.min}..${range.max} 范围内的整数，实际值: ${String(value)}`,
    );
  }
  return value;
}

/**
 * Resolves and validates a `LoopProfilePolicy` for `"chat"` or `"work"`.
 * Rejects 0, negative numbers, non-integers, NaN, Infinity, or out-of-range overrides.
 */
export function resolveLoopPolicy(
  profileId: ActiveLoopProfileId,
  overrides?: LoopPolicyOverrides,
): LoopProfilePolicy {
  assertValidProfileId(profileId);
  const defaults = LOOP_PROFILE_DEFAULTS[profileId];
  const ranges = LOOP_LIMIT_RANGES[profileId];

  const limits: LoopLimits = {
    maxStepsPerTurn: validateLimitValue(
      "maxStepsPerTurn",
      overrides?.maxStepsPerTurn ?? defaults.maxStepsPerTurn,
      ranges.maxStepsPerTurn,
    ),
    maxToolCallsPerTurn: validateLimitValue(
      "maxToolCallsPerTurn",
      overrides?.maxToolCallsPerTurn ?? defaults.maxToolCallsPerTurn,
      ranges.maxToolCallsPerTurn,
    ),
    maxConcurrentToolCalls: validateLimitValue(
      "maxConcurrentToolCalls",
      overrides?.maxConcurrentToolCalls ?? defaults.maxConcurrentToolCalls,
      ranges.maxConcurrentToolCalls,
    ),
    maxCallAttemptsPerStep: validateLimitValue(
      "maxCallAttemptsPerStep",
      overrides?.maxCallAttemptsPerStep ?? defaults.maxCallAttemptsPerStep,
      ranges.maxCallAttemptsPerStep,
    ),
  };

  return {
    profileId,
    limits,
    allowContinuation: overrides?.allowContinuation ?? true,
  };
}
