import type {
  ActiveRunSummary,
  ChatThinkingOverride,
  CommandContext,
  ConversationStreamEvent,
  MessageDisplayMeta,
  MessageErrorSummary,
  MessageSegment,
  MessageStatus,
  ModelSelection,
  NormalizedUsage,
  PrepareChatResult,
  RawRetentionState,
  UnifiedChatMessage,
} from "@astra-conductor/contract/graph-agent";
import type {
  ChatDecodeContext,
  ChatDecodeResult,
  ChatDecodeSummary,
  ChatEncodeInput,
  ChatEncodeResult,
  ChatProtocolStreamDecoder,
  ChatProtocolTranslator,
  DecodedNativeEvent,
  NormalizedStopReason,
  PairedLocalToolResult,
  PendingLocalToolCall,
  ReasoningDisplayConfig,
  RequestMetaContextBudget,
  RequestMetaSummary,
  StoredContinuationState,
  ToolDetailPayload,
} from "@astra-conductor/core/internal";
import type { LocalToolCandidate as BaseLocalToolCandidate } from "../../models/server-tool-filter.js";
import type { PersistedMessageSegment } from "./projection.js";
import type { JsonObject } from "./proxy.js";
import type { ObjectCaptureState } from "./store.js";

export type DistributiveOmit<T, K extends PropertyKey> = T extends unknown
  ? Omit<T, K>
  : never;

export type {
  ChatDecodeContext,
  ChatDecodeResult,
  ChatDecodeSummary,
  ChatEncodeInput,
  ChatEncodeResult,
  ChatProtocolStreamDecoder,
  ChatProtocolTranslator,
  DecodedNativeEvent,
  NormalizedStopReason,
  PairedLocalToolResult,
  PendingLocalToolCall,
  ReasoningDisplayConfig,
  RequestMetaContextBudget,
  RequestMetaSummary,
  StoredContinuationState,
  ToolDetailPayload,
};

export interface LocalToolCandidate extends BaseLocalToolCandidate {
  readonly description?: string;
  readonly parameters?: JsonObject;
}

export interface StepExecutionInput {
  conversationId: string;
  workspaceId: string;
  messageId: string;
  turnId: string;
  stepId: string;
  stepIndex: number;
  attemptIndex: number;
  selection: ModelSelection;
  expectedSettingsRevision: string;
  expectedBindingRevision: string;
  thinking?: ChatThinkingOverride;
  localTools: readonly LocalToolCandidate[];
  historyMessages: readonly UnifiedChatMessage[];
  priorContinuation?: StoredContinuationState | null;
  pairedToolResults?: readonly PairedLocalToolResult[];
  commandContext?: CommandContext;
  prepared?: PrepareChatResult;
  contextBudget?: RequestMetaContextBudget;
  reasoningDisplay?: ReasoningDisplayConfig;
  displayMetaBase?: Omit<
    MessageDisplayMeta,
    "responseStartedAt" | "responseDurationMs" | "workSpanDurationsMs"
  >;
  responseStartedAt?: number;
  initialMessageRevision?: number;
  initialSegments?: readonly PersistedMessageSegment[];
  signal: AbortSignal;
}

export interface StepExecutionOutcome {
  callId: string;
  messageId: string;
  status: "completed" | "failed" | "cancelled" | "incomplete";
  segments: readonly MessageSegment[];
  persistedSegments?: readonly PersistedMessageSegment[];
  displayMeta?: MessageDisplayMeta;
  messageRevision?: number;
  usage: NormalizedUsage;
  stopReason: NormalizedStopReason;
  finishReason?: string | null;
  error?: MessageErrorSummary | null;
  objectCaptureState?: ObjectCaptureState;
  pendingLocalToolCalls: readonly PendingLocalToolCall[];
  requiresPauseTurnContinuation: boolean;
  continuationState: StoredContinuationState | null;
}

export interface ITranslationExecutor {
  executeStep(input: StepExecutionInput): Promise<StepExecutionOutcome>;
}

export type PublishableStreamEvent = DistributiveOmit<
  ConversationStreamEvent,
  "fromSeq" | "toSeq" | "streamSeq"
>;

export interface ConversationSnapshotData {
  messages: UnifiedChatMessage[];
  activeRun: ActiveRunSummary | null;
  rawRetentionState: RawRetentionState;
}

export type ConversationSnapshotProvider = (
  conversationId: string,
) => ConversationSnapshotData;

export interface IRunStreamHub {
  registerRun(input: {
    conversationId: string;
    runId: string;
    messageId: string;
    abortController: AbortController;
    status?: MessageStatus;
  }): number;
  updateRunStatus(conversationId: string, runId: string, status: MessageStatus): void;
  completeRun(conversationId: string, runId: string): void;
  publish(conversationId: string, event: PublishableStreamEvent): number;
  flush(conversationId: string): void;
  getStreamCursor(conversationId: string): number;
  subscribe(
    conversationId: string,
    afterSeq: number | null,
    signal: AbortSignal,
  ): Response;
  requestStop(conversationId: string, runId: string): boolean;
  getActiveRun(conversationId: string): ActiveRunSummary | null;
  listActiveRuns(): ReadonlyMap<string, string>;
  stopAll(): void;
}
