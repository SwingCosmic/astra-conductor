import type {
  PrepareChatResult,
  SendChatMessageRequest,
  UnifiedChatMessage,
} from "@astra-conductor/contract/graph-agent";
import type {
  BindingFingerprint,
  LocalToolCandidate,
  PairedLocalToolResult,
  PendingLocalToolCall,
  ReasoningDisplayConfig,
  RequestMetaContextBudget,
  StepExecutionOutcome,
  StoredContinuationState,
  ToolDetailPayload,
} from "../ports.js";
import type { DisplayMetaBase } from "../stream/single-turn-helpers.js";

export type ActiveLoopProfileId = "chat" | "work";

export interface LoopLimits {
  /** Max model reasoning steps per turn (inclusive of step 0). chat: 32 (1..64), work: 128 (1..256). */
  readonly maxStepsPerTurn: number;
  /** Safety-net max cumulative local tool calls per turn. Default: 512. */
  readonly maxToolCallsPerTurn: number;
  /** Max concurrently executing local tool calls within a single step batch. Batch 1 default: 4. */
  readonly maxConcurrentToolCalls: number;
  /** Max CallAttempts per step (including initial attempt). chat: 2, work: 3. */
  readonly maxCallAttemptsPerStep: number;
}

export interface LoopLimitsOverride {
  readonly maxStepsPerTurn?: number;
  readonly maxToolCallsPerTurn?: number;
  readonly maxConcurrentToolCalls?: number;
  readonly maxCallAttemptsPerStep?: number;
}

export interface LoopPolicyOverrides extends LoopLimitsOverride {
  readonly allowContinuation?: boolean;
}

export interface LoopProfilePolicy {
  readonly profileId: ActiveLoopProfileId;
  readonly limits: LoopLimits;
  /** Whether the host may automatically continue after local tools or pause_turn. */
  readonly allowContinuation: boolean;
}

export type LoopTerminalStatus = "completed" | "failed" | "cancelled" | "incomplete";

export type LoopStopReason =
  | "completed"
  | "cancelled"
  | "max-steps-reached"
  | "max-tool-calls-reached"
  | "max-attempts-reached"
  | "context-insufficient"
  | "binding-mismatch"
  | "missing-continuation"
  | "unknown-tool-effect"
  | "permission-revoked"
  | "guard-stopped"
  | "model-length"
  | "content-filter"
  | "step-failed"
  | "step-interrupted";

export interface LoopPosition {
  readonly loopId: string;
  readonly conversationId: string;
  readonly workspaceId: string;
  readonly executionEpoch: number;
  readonly turnId: string;
  readonly messageId: string;
  readonly stepId: string;
  readonly stepIndex: number;
  readonly attemptIndex: number;
  readonly callId?: string;
}

export interface LoopCheckpoint {
  readonly checkpointId: string;
  readonly position: LoopPosition;
  readonly profileId: ActiveLoopProfileId;
  readonly maxStepsPerTurn: number;
  readonly consumedInputIds: readonly string[];
  readonly pendingToolCallIds: readonly string[];
  readonly lastPromptSnapshotId?: string;
  readonly lastPromptSnapshotHash?: string;
  readonly stopReason?: LoopStopReason;
  readonly createdAt: string;
}

export interface LoopGuardContext {
  readonly policy: LoopProfilePolicy;
  readonly position: LoopPosition;
  readonly outcome: StepExecutionOutcome;
  readonly totalLocalToolCallsDispatched?: number;
}

export type LoopGuardVerdict =
  | { readonly action: "continue" }
  | {
      readonly action: "stop";
      readonly reason: LoopStopReason;
      readonly noticeText?: string;
    };

/** Pluggable step-boundary guard hook. Batch 1 registers no heuristic repetition/duplicate detectors. */
export interface LoopGuard {
  readonly id: string;
  evaluateAfterStep(ctx: LoopGuardContext): LoopGuardVerdict;
}

export type LoopStepDecision =
  | {
      readonly kind: "finish";
      readonly status: LoopTerminalStatus;
      readonly reason: LoopStopReason;
      readonly noticeText?: string;
    }
  | {
      readonly kind: "retry-step";
      readonly nextAttemptIndex: number;
    }
  | {
      readonly kind: "dispatch-tools";
      readonly calls: readonly PendingLocalToolCall[];
      readonly nextStepIndex: number;
    }
  | {
      readonly kind: "continue-pause-turn";
      readonly nextStepIndex: number;
    };

export interface StepPrepareInput {
  readonly request: SendChatMessageRequest;
  readonly conversationId: string;
  readonly workspaceId: string;
  readonly turnId: string;
  readonly messageId: string;
  readonly stepId: string;
  readonly stepIndex: number;
  readonly attemptIndex: number;
  readonly profileId: ActiveLoopProfileId;
  readonly historyMessages: readonly UnifiedChatMessage[];
  readonly priorContinuation: StoredContinuationState | null;
  readonly pairedToolResults: readonly PairedLocalToolResult[];
  readonly signal: AbortSignal;
}

export interface StepPrepareReady {
  readonly kind: "ready";
  readonly prepared?: PrepareChatResult;
  readonly localTools?: readonly LocalToolCandidate[];
  readonly historyMessages?: readonly UnifiedChatMessage[];
  readonly bindingFingerprint?: BindingFingerprint;
  readonly displayMetaBase?: DisplayMetaBase;
  readonly reasoningDisplay?: ReasoningDisplayConfig;
  readonly promptSnapshotId?: string;
  readonly promptSnapshotHash?: string;
  readonly contextBudget?: RequestMetaContextBudget;
}

export interface StepPrepareContextInsufficient {
  readonly kind: "context-insufficient";
  readonly estimatedTokens?: number;
  readonly availableTokens?: number;
  readonly reason?: string;
  readonly noticeText?: string;
}

export type StepPrepareResult = StepPrepareReady | StepPrepareContextInsufficient;

export type LoopToolExecutionStatus =
  | "completed"
  | "failed"
  | "cancelled"
  | "unknown-effect";

export interface LoopToolError {
  readonly code: string;
  readonly message: string;
  readonly retryable: boolean;
  readonly effect: "none" | "possible" | "confirmed";
  readonly details?: Record<string, unknown>;
}

export interface LoopToolDispatchRequest {
  readonly conversationId: string;
  readonly workspaceId: string;
  readonly turnId: string;
  readonly messageId: string;
  readonly stepId: string;
  readonly stepIndex: number;
  readonly call: PendingLocalToolCall;
  readonly effectiveLocalTools: readonly LocalToolCandidate[];
  readonly signal: AbortSignal;
}

export interface LoopToolExecutionResult {
  readonly operationId: string;
  readonly callId: string;
  readonly toolName: string;
  readonly status: LoopToolExecutionStatus;
  readonly data?: Record<string, unknown>;
  readonly error?: LoopToolError;
  readonly truncated?: boolean;
  readonly summaryText: string;
  readonly outputPreview?: string;
  readonly modelOutput: string;
  readonly detailPayload?: ToolDetailPayload;
}

/**
 * Port bridging the Agent Loop tool-batch coordinator to a local tool dispatcher.
 * LOOP-1.1 tests inject lightweight stubs; Wave 2 wires `LocalToolDispatcher`.
 */
export interface LoopToolDispatchPort {
  executeToolCall(request: LoopToolDispatchRequest): Promise<LoopToolExecutionResult>;
}
