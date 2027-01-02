import type {
  BindingFingerprint,
  StepExecutionOutcome,
  StoredContinuationState,
} from "../ports.js";
import type {
  LoopGuard,
  LoopPosition,
  LoopProfilePolicy,
  LoopStepDecision,
  LoopStopReason,
} from "./types.js";

/**
 * Strictly compares all 6 fields of a protocol binding fingerprint.
 */
export function isMatchingBindingFingerprint(
  a: BindingFingerprint | null | undefined,
  b: BindingFingerprint | null | undefined,
): boolean {
  if (!a || !b) return false;
  return (
    a.providerId === b.providerId &&
    a.offeringId === b.offeringId &&
    a.accountId === b.accountId &&
    a.protocol === b.protocol &&
    a.upstreamModelId === b.upstreamModelId &&
    a.bindingRevision === b.bindingRevision
  );
}

export type ContinuationValidationResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: "missing-continuation" | "binding-mismatch" };

/**
 * Validates in-memory continuation state before dispatching stepIndex >= 1.
 */
export function validatePriorContinuation(
  priorContinuation: StoredContinuationState | null | undefined,
  currentBinding: BindingFingerprint | null | undefined,
): ContinuationValidationResult {
  if (!priorContinuation || priorContinuation.nativeItems.length === 0) {
    return { ok: false, reason: "missing-continuation" };
  }
  if (
    !currentBinding ||
    priorContinuation.protocol !== currentBinding.protocol ||
    !isMatchingBindingFingerprint(priorContinuation.bindingFingerprint, currentBinding)
  ) {
    return { ok: false, reason: "binding-mismatch" };
  }
  return { ok: true };
}

export interface DecideNextLoopActionInput {
  readonly policy: LoopProfilePolicy;
  readonly position: LoopPosition;
  readonly outcome: StepExecutionOutcome;
  readonly aborted: boolean;
  readonly hasLocalSideEffectsInStep: boolean;
  readonly totalLocalToolCallsDispatched: number;
  readonly guards?: readonly LoopGuard[];
}

function resolveTerminalFailureReason(
  outcome: StepExecutionOutcome,
  retryEligibleExceptAttempts: boolean,
): LoopStopReason {
  if (retryEligibleExceptAttempts) return "max-attempts-reached";
  if (outcome.status === "incomplete" || outcome.stopReason === "interrupted") {
    return "step-interrupted";
  }
  return "step-failed";
}

function decideRetryOrFailure(input: DecideNextLoopActionInput): LoopStepDecision {
  const { policy, position, outcome, hasLocalSideEffectsInStep } = input;
  const canRetryWithoutAttemptCap =
    outcome.error?.retryable === true && !hasLocalSideEffectsInStep;
  if (
    canRetryWithoutAttemptCap &&
    position.attemptIndex < policy.limits.maxCallAttemptsPerStep
  ) {
    return { kind: "retry-step", nextAttemptIndex: position.attemptIndex + 1 };
  }
  return {
    kind: "finish",
    status: outcome.status === "incomplete" ? "incomplete" : "failed",
    reason: resolveTerminalFailureReason(outcome, canRetryWithoutAttemptCap),
  };
}

function evaluateLoopGuards(input: DecideNextLoopActionInput): LoopStepDecision | null {
  if (!input.guards || input.guards.length === 0) return null;
  for (const guard of input.guards) {
    const verdict = guard.evaluateAfterStep({
      policy: input.policy,
      position: input.position,
      outcome: input.outcome,
      totalLocalToolCallsDispatched: input.totalLocalToolCallsDispatched,
    });
    if (verdict.action === "stop") {
      return {
        kind: "finish",
        status: "incomplete",
        reason: verdict.reason,
        ...(verdict.noticeText !== undefined ? { noticeText: verdict.noticeText } : {}),
      };
    }
  }
  return null;
}

function decideNormalCompletion(outcome: StepExecutionOutcome): LoopStepDecision {
  if (outcome.stopReason === "length") {
    return { kind: "finish", status: "incomplete", reason: "model-length" };
  }
  if (outcome.stopReason === "content-filter") {
    return { kind: "finish", status: "incomplete", reason: "content-filter" };
  }
  if (outcome.stopReason === "interrupted") {
    return { kind: "finish", status: "incomplete", reason: "step-interrupted" };
  }
  return { kind: "finish", status: "completed", reason: "completed" };
}

function decideContinuation(input: DecideNextLoopActionInput): LoopStepDecision {
  const { policy, position, outcome } = input;
  if (!policy.allowContinuation) {
    return { kind: "finish", status: "incomplete", reason: "guard-stopped" };
  }
  if (position.stepIndex + 1 >= policy.limits.maxStepsPerTurn) {
    return { kind: "finish", status: "incomplete", reason: "max-steps-reached" };
  }
  const pendingCalls = outcome.pendingLocalToolCalls;
  if (pendingCalls.length > 0) {
    if (
      input.totalLocalToolCallsDispatched + pendingCalls.length >
      policy.limits.maxToolCallsPerTurn
    ) {
      return { kind: "finish", status: "incomplete", reason: "max-tool-calls-reached" };
    }
    return {
      kind: "dispatch-tools",
      calls: pendingCalls,
      nextStepIndex: position.stepIndex + 1,
    };
  }
  if (!outcome.continuationState || outcome.continuationState.nativeItems.length === 0) {
    return { kind: "finish", status: "incomplete", reason: "missing-continuation" };
  }
  return { kind: "continue-pause-turn", nextStepIndex: position.stepIndex + 1 };
}

/**
 * Pure step-completion decision function enforcing strict §5.3 priority:
 * 1. Cancellation
 * 2. Retryable failure/incomplete (zero local side effects & within attempt limit)
 * 3. Pluggable LoopGuard[] hooks (Batch 1 registers no repetition/duplicate detectors)
 * 4. Normal completion (no pending local tools and no pause_turn continuation)
 * 5. Step limit & fallback tool-call limit -> dispatch-tools or continue-pause-turn
 */
export function decideNextLoopAction(input: DecideNextLoopActionInput): LoopStepDecision {
  const { outcome, aborted } = input;

  if (aborted || outcome.status === "cancelled" || outcome.stopReason === "cancelled") {
    return { kind: "finish", status: "cancelled", reason: "cancelled" };
  }

  if (outcome.status === "failed" || outcome.status === "incomplete") {
    return decideRetryOrFailure(input);
  }

  const guardDecision = evaluateLoopGuards(input);
  if (guardDecision) return guardDecision;

  if (
    outcome.pendingLocalToolCalls.length === 0 &&
    !outcome.requiresPauseTurnContinuation
  ) {
    return decideNormalCompletion(outcome);
  }

  return decideContinuation(input);
}
