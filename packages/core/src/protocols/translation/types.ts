import type { EndpointProtocol, JsonValue } from "@astra-conductor/contract/common";

export type ChatJsonObject = Record<string, JsonValue>;

/** The four standard chat protocols supporting bidirectional IR translation. */
export type ChatProtocolId = Extract<
  EndpointProtocol,
  "openai-chat" | "openai-responses" | "anthropic-messages" | "gemini-generate-content"
>;

export type UsageProvenance = "provider" | "partial" | "estimated" | "unavailable";

export interface NormalizedToolUsage {
  searches?: number;
  fetches?: number;
  imageSearches?: number;
  codeExecutions?: number;
  byTool?: Array<{
    name: string;
    count: number;
    failedCount: number;
  }>;
}

export interface NormalizedUsage {
  tokensIn: number | null;
  tokensOut: number | null;
  tokensCacheRead: number | null;
  tokensCacheWrite: number | null;
  tokensReasoning: number | null;
  provenance: UsageProvenance;
  toolUsage?: NormalizedToolUsage;
}

export type NormalizedStopReason =
  | "stop"
  | "length"
  | "content-filter"
  | "tool-calls"
  | "pause-turn"
  | "interrupted"
  | "cancelled"
  | "error"
  | "unknown";

export type NormalizedToolState =
  | "pending"
  | "running"
  | "completed"
  | "failed"
  | "cancelled"
  | "incomplete";

export interface PublicToolSource {
  url: string;
  title: string;
}

/** Structural subset of a persisted chat message used for portable history encoding. */
export interface PortableHistoryMessagePart {
  readonly kind: string;
  readonly text?: string;
}

export interface PortableHistoryMessage {
  readonly role: "user" | "assistant" | "system" | "tool";
  readonly parts: readonly PortableHistoryMessagePart[];
}

export interface ChatLocalToolCandidate {
  readonly name: string;
  readonly standardName?: string;
  readonly description?: string;
  readonly parameters?: ChatJsonObject;
}

export interface PairedLocalToolResult {
  callId: string;
  name: string;
  output: string;
  isError?: boolean;
}

export interface ReasoningDisplayConfig {
  thinkingEnabled: boolean;
  mode: "none" | "full" | "summary" | "activity-only" | "unknown";
}

export interface ChatBindingFingerprint {
  providerId: string;
  offeringId: string;
  accountId: string;
  protocol: ChatProtocolId;
  upstreamModelId: string;
  bindingRevision: string;
}

export interface StoredContinuationState {
  protocol: ChatProtocolId;
  bindingFingerprint: ChatBindingFingerprint;
  /** Protocol-native items (with signatures, encrypted blocks, server tools, pause_turn). */
  nativeItems: readonly JsonValue[];
  metadata?: ChatJsonObject;
}

export interface RequestMetaContextBudgetComposition {
  messages?: number;
  "system-tools"?: number;
  "system-prompt"?: number;
  "mcp-tools"?: number;
  skills?: number;
  other?: number;
}

export interface RequestMetaContextBudget {
  windowTokens: number | null;
  maxOutputTokens: number | null;
  estimatedTotalTokens: number;
  trimmedHistoryCount: number;
  composition: RequestMetaContextBudgetComposition;
}

/** Lightweight queryable summary stored in model_call_details.request_meta_json. */
export interface RequestMetaSummary {
  temperature?: number | null;
  maxTokens?: number | null;
  reasoningEffort?: string | null;
  toolNames: string[];
  historyCount: number;
  stream: boolean;
  contextBudget?: RequestMetaContextBudget;
}

export interface ChatEncodeInput {
  preparedBody: ChatJsonObject;
  systemPrompt?: string;
  historyMessages: readonly PortableHistoryMessage[];
  localTools: readonly ChatLocalToolCandidate[];
  pairedToolResults?: readonly PairedLocalToolResult[];
  priorContinuation?: StoredContinuationState | null;
  stream?: boolean;
  reasoningEffort?: string | null;
  maxOutputTokens?: number | null;
  temperature?: number | null;
}

export interface ChatEncodeResult {
  nativeBody: ChatJsonObject;
  requestMeta: RequestMetaSummary;
  stream: boolean;
}

export interface ChatDecodeContext {
  protocol: ChatProtocolId;
  bindingFingerprint: ChatBindingFingerprint;
  reasoningDisplay: ReasoningDisplayConfig;
  callId: string;
  stepIndex: number;
  attemptIndex: number;
}

/** Full sanitized tool detail payload prepared for the `tool-call-detail` external object. */
export interface ToolDetailPayload {
  callId: string;
  name: string;
  origin: "server" | "local";
  input?: JsonValue;
  output?: JsonValue;
  error?: JsonValue;
  sources?: PublicToolSource[];
}

export type DecodedNativeEvent =
  | {
      kind: "text";
      key: string;
      delta: string;
      snapshot?: boolean;
      done?: boolean;
    }
  | {
      kind: "reasoning";
      key: string;
      mode: "full" | "summary" | "activity-only";
      delta: string;
      snapshot?: boolean;
      done?: boolean;
    }
  | {
      kind: "tool";
      key: string;
      origin: "server" | "local";
      callId: string;
      name: string;
      state: NormalizedToolState;
      summaryText: string;
      sources: PublicToolSource[];
      inputPreview?: string;
      outputPreview?: string;
      /** Server-internal detail payload for `tool-call-detail`, never projected publicly. */
      detailPayload?: ToolDetailPayload;
    }
  | {
      kind: "local-tool-call";
      callId: string;
      name: string;
      rawArguments: string;
      parsedArguments?: JsonValue;
    }
  | {
      kind: "usage";
      usage: NormalizedUsage;
      rawUsage?: JsonValue;
    }
  | {
      kind: "step-finish";
      finishReason?: string;
      stopReason?: NormalizedStopReason;
      usage?: NormalizedUsage;
    }
  | {
      kind: "finish";
      finishReason?: string;
      stopReason: NormalizedStopReason;
      requiresPauseTurnContinuation?: boolean;
    }
  | {
      kind: "notice";
      level: "info" | "warning" | "error";
      code: string;
      text: string;
    }
  | {
      kind: "error";
      code: string;
      message: string;
      retryable: boolean;
    };

export interface PendingLocalToolCall {
  callId: string;
  name: string;
  rawArguments: string;
  parsedArguments?: JsonValue;
}

export interface ChatDecodeSummary {
  usage: NormalizedUsage;
  rawUsage: JsonValue | null;
  finishReason: string | null;
  stopReason: NormalizedStopReason;
  pendingLocalToolCalls: readonly PendingLocalToolCall[];
  requiresPauseTurnContinuation: boolean;
  continuationState: StoredContinuationState | null;
  toolDetails: ReadonlyMap<string, ToolDetailPayload>;
  endedCleanly: boolean;
}

export interface ChatDecodeResult {
  events: readonly DecodedNativeEvent[];
  summary: ChatDecodeSummary;
}

export interface ChatProtocolStreamDecoder {
  pushSseEvent(eventType: string, data: string): readonly DecodedNativeEvent[];
  pushJsonResponse(payload: JsonValue): readonly DecodedNativeEvent[];
  finish(interrupted: boolean): ChatDecodeResult;
}

/**
 * Unified per-protocol translator registered in `ProtocolRegistry`.
 * Adding a new protocol requires implementing this interface in one directory
 * and registering it once in `ProtocolRegistry`.
 */
export interface ChatProtocolTranslator {
  readonly protocol: ChatProtocolId;
  encodeRequest(input: ChatEncodeInput): ChatEncodeResult;
  createStreamDecoder(context: ChatDecodeContext): ChatProtocolStreamDecoder;
  decodeJsonResponse(context: ChatDecodeContext, payload: JsonValue): ChatDecodeResult;
  normalizeStopReason(raw: string | null | undefined): NormalizedStopReason;
  extractSystemPrompt(body: ChatJsonObject): string;
}
