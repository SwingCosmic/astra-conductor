import type {
  ChangedEvent,
  CommandContext,
  ModelSelection,
  ServiceResult,
} from "../common/index.js";
import type {
  ChatThinkingOverride,
  NativeChatProtocol,
  PrepareChatRequest,
  PrepareChatResult,
} from "./chat-native.js";

export const DEFAULT_CHAT_WORKSPACE_ID = "chat-default" as const;

export type MessageStatus =
  | "pending"
  | "streaming"
  | "completed"
  | "failed"
  | "cancelled"
  | "incomplete";

export type SegmentState =
  | "pending"
  | "running"
  | "streaming"
  | "completed"
  | "failed"
  | "cancelled"
  | "incomplete";

export type ConversationKind = "direct" | "group";

export type ConversationPurpose =
  | "discussion"
  | "work"
  | "temporary"
  | "recap"
  | "dream"
  | "review";

export type ConversationTitleSource = "auto" | "user";

export type ConversationActivityStatus =
  | "running"
  | "failed"
  | "completed_unread"
  | "idle";

export type ConversationLastRunStatus =
  | "idle"
  | "running"
  | "completed"
  | "failed"
  | "cancelled"
  | "incomplete";

export type RawRetentionState = "active" | "reclaimable" | "purged";

export type RawPurgeReason = "manual" | "quota-pressure" | "retention-expired";

export type UsageProvenance = "provider" | "partial" | "estimated" | "unavailable";

export type ConversationActorRef =
  | { kind: "user"; userId: string }
  | { kind: "agent"; instanceId: string };

export interface MessageMentions {
  mentionInstanceIds: string[];
  mentionAll: boolean;
}

export interface MessageErrorSummary {
  code: string;
  message: string;
  retryable: boolean;
}

export interface ConversationErrorSummary {
  code: string;
  message: string;
  occurredAt: string;
}

export interface ConversationListItem {
  conversationId: string;
  workspaceId: string;
  kind: ConversationKind;
  purpose: ConversationPurpose;
  title: string;
  titleSource: ConversationTitleSource;
  defaultSelection?: ModelSelection;
  messageCount: number;
  lastMessageSeq: number;
  lastReadSeq: number;
  lastMessagePreview: string;
  lastMessageAt?: string;
  /** 按确定性优先级计算的会话列表状态：running > failed > completed_unread > idle */
  activityStatus: ConversationActivityStatus;
  activeRunId?: string;
  hasUnread: boolean;
  unreadCount: number;
  lastRunStatus: ConversationLastRunStatus;
  lastErrorSummary?: ConversationErrorSummary;
  archivedAt?: string;
  rawRetentionState: RawRetentionState;
  reclaimEligibleAt?: string;
  rawPurgedAt?: string;
  rawPurgeReason?: RawPurgeReason;
  /** 仅当已归档且 rawRetentionState === "reclaimable" 时为 true */
  canUnarchive: boolean;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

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

export interface TextMessageSegment {
  /** Frozen before the first text delta. */
  workSpanDurationMs?: number;
  id: string;
  seq: number;
  kind: "text";
  text: string;
  state: "streaming" | "completed" | "incomplete";
  startedAt: number;
  endedAt?: number;
}

export interface ReasoningMessageSegment {
  id: string;
  seq: number;
  kind: "reasoning";
  mode: "full" | "summary" | "activity-only";
  text: string;
  state: "running" | "completed" | "failed" | "cancelled";
  startedAt: number;
  endedAt?: number;
  durationMs?: number;
}

/** 公开工具段仅保留公开摘要与短预览；禁止包含内部对象指针、原生载荷或签名。 */
export interface ToolMessageSegment {
  id: string;
  seq: number;
  kind: "tool";
  origin: "server" | "local";
  callId: string;
  name: string;
  state: "pending" | "running" | "completed" | "failed" | "cancelled" | "incomplete";
  summaryText: string;
  sources: Array<{ url: string; title: string }>;
  /** 轻量短预览，完整工具入参与返回体强制外置于 tool-call-detail 对象 */
  inputPreview?: string;
  outputPreview?: string;
  startedAt: number;
  endedAt?: number;
  durationMs?: number;
}

export interface FileMessageSegment {
  id: string;
  seq: number;
  kind: "file";
  name: string;
  mediaType: string;
  sizeBytes: number;
  /** 媒体批次提供的消息附件标识，与内部档案地址隔离。 */
  objectId: string;
  previewUrl?: string;
}

export interface NoticeMessageSegment {
  id: string;
  seq: number;
  kind: "notice";
  level: "info" | "warning" | "error";
  code: string;
  text: string;
}

export interface StepBoundaryMessageSegment {
  id: string;
  seq: number;
  kind: "step-boundary";
  phase: "start" | "finish";
  callId: string;
  stepIndex: number;
  attemptIndex: number;
  finishReason?: string;
  workSpanDurationMs?: number;
  usage?: NormalizedUsage;
}

export type MessageSegment =
  | TextMessageSegment
  | ReasoningMessageSegment
  | ToolMessageSegment
  | FileMessageSegment
  | NoticeMessageSegment
  | StepBoundaryMessageSegment;

export interface MessageDisplayMeta {
  providerId: string;
  providerDisplayName: string;
  offeringId: string;
  accountId: string;
  accountDisplayName: string;
  modelId: string;
  modelDisplayName: string;
  protocol: NativeChatProtocol;
  endpointLabel: string;
  thinkingSummary: string | null;
  responseStartedAt: number;
  responseDurationMs?: number;
  /** 正文段 ID -> 其前序折叠工作区间的服务端权威耗时（ms） */
  workSpanDurationsMs?: Record<string, number>;
}

export interface UnifiedChatMessage {
  messageId: string;
  conversationId: string;
  workspaceId: string;
  threadId?: string;
  messageSeq: number;
  turnId?: string;
  role: "user" | "assistant" | "system" | "tool";
  sender: ConversationActorRef;
  clientMessageId?: string;
  replyToMessageId?: string;
  mentions: MessageMentions;
  status: MessageStatus;
  parts: MessageSegment[];
  displayMeta?: MessageDisplayMeta;
  usageSummary?: NormalizedUsage;
  error?: MessageErrorSummary;
  revision: number;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}

export type ImInboundMessagePart =
  | { kind: "text"; text: string }
  | { kind: "file"; objectId: string; name: string; mediaType: string };

export interface ImInboundMessage {
  platform: "builtin-im" | string;
  conversationId: string;
  threadId?: string;
  clientMessageId: string;
  sender: { kind: "user"; userId: string };
  parts: ImInboundMessagePart[];
  replyToMessageId?: string;
  mentions?: MessageMentions;
  selection?: ModelSelection;
  thinking?: ChatThinkingOverride;
}

export interface ActiveRunSummary {
  runId: string;
  messageId: string;
  status: MessageStatus;
}

export type ConversationStreamEvent =
  | {
      type: "snapshot";
      conversationId: string;
      streamSeq: number;
      messages: UnifiedChatMessage[];
      activeRun: ActiveRunSummary | null;
      rawRetentionState: RawRetentionState;
    }
  | {
      type: "message-created";
      conversationId: string;
      fromSeq: number;
      toSeq: number;
      message: UnifiedChatMessage;
    }
  | {
      type: "segment-delta";
      conversationId: string;
      messageId: string;
      runId: string;
      fromSeq: number;
      toSeq: number;
      segmentId: string;
      kind: "text" | "reasoning" | "tool";
      delta?: string;
      segmentPatch?: Partial<MessageSegment>;
    }
  | {
      type: "segment-committed";
      conversationId: string;
      messageId: string;
      runId: string;
      fromSeq: number;
      toSeq: number;
      segment: MessageSegment;
      displayMeta?: MessageDisplayMeta;
      messageRevision: number;
    }
  | {
      type: "message-finalized";
      conversationId: string;
      messageId: string;
      runId: string;
      fromSeq: number;
      toSeq: number;
      message: UnifiedChatMessage;
    }
  | {
      type: "heartbeat";
      conversationId: string;
      streamSeq: number;
    };

export interface CreateConversationRequest {
  workspaceId?: string;
  title?: string;
  defaultSelection?: ModelSelection;
}

export interface ListConversationsRequest {
  workspaceId?: string;
  cursor?: string;
  limit?: number;
}

export interface ConversationListPage {
  items: ConversationListItem[];
  nextCursor: string | null;
}

export interface ListConversationMessagesQuery {
  beforeSeq?: number;
  limit?: number;
}

export interface ListConversationMessagesRequest extends ListConversationMessagesQuery {
  conversationId: string;
}

export interface ConversationMessagesPage {
  conversationId: string;
  messages: UnifiedChatMessage[];
  hasMore: boolean;
  nextBeforeSeq: number | null;
  activeRun: ActiveRunSummary | null;
  rawRetentionState: RawRetentionState;
}

export type SendChatMessagePart = { kind: "text"; text: string };

export interface SendChatMessageBody extends CommandContext {
  createIfMissing?: true;
  clientMessageId: string;
  parts: SendChatMessagePart[];
  selection: ModelSelection;
  expectedSettingsRevision: string;
  expectedBindingRevision: string;
  thinking?: ChatThinkingOverride;
  replyToMessageId?: string;
}

export interface SendChatMessageRequest extends SendChatMessageBody {
  conversationId: string;
}

export interface SendChatMessageResult {
  userMessage: UnifiedChatMessage;
  assistantMessage: UnifiedChatMessage;
  runId: string;
  streamCursor: number;
  deduplicated?: boolean;
}

export interface ConversationStreamQuery {
  afterSeq?: number;
  runId?: string;
}

export interface ConversationStreamRequest extends ConversationStreamQuery {
  conversationId: string;
}

export interface StopConversationRunRequest extends CommandContext {
  conversationId: string;
  runId: string;
}

export interface StopConversationRunResult {
  stopped: boolean;
}

export type GraphChatChangeReason =
  | "conversations"
  | "messages"
  | "run-state"
  | "read-state"
  | "data-directory";

export type GraphChatChangedEvent = ChangedEvent<
  "graph-agent.chat",
  GraphChatChangeReason
>;

export type ChangeConversationRequest = CommandContext & { conversationId: string } & (
    | { action: "rename"; title: string }
    | { action: "delete" }
  );

export type ContextCompositionKey =
  | "messages"
  | "system-tools"
  | "system-prompt"
  | "mcp-tools"
  | "skills"
  | "other";

export interface ContextCompositionItem {
  key: ContextCompositionKey;
  label: string;
  tokens: number;
  /** 占当前已用上下文的比例（0..1） */
  shareOfUsed: number;
}

export type ContextWindowStatus = "valid" | "exceeded" | "ignored" | "unconfigured";

export type ContextWindowAnomalyReason =
  | "too-small"
  | "lte-max-output"
  | "far-below-reference"
  | "greatly-exceeded";

export interface ContextUsageSnapshot {
  /** 经合理性校验后生效的上下文上限；未配置或因明显配置错误被忽略时为 null */
  windowTokens: number | null;
  /** 原始模型配置中的上下文上限（用于 ignored 态回显，方便用户识别漏 0 等误填） */
  configuredWindowTokens: number | null;
  /** 远端或预置目录给出的可信参考上下文上限（若有），用于辅助判别配置误填 */
  referenceWindowTokens: number | null;
  windowStatus: ContextWindowStatus;
  windowAnomalyReason?: ContextWindowAnomalyReason;
  maxOutputTokens: number | null;
  /** 当前最近一次有效请求的上下文占用；空会话为 0，无任何样本且无估算时为 null */
  usedTokens: number | null;
  usedSource: "provider" | "estimated" | "empty";
  /** 最近一次请求因窗口预算自动裁剪的历史消息数（与主动压缩次数区分） */
  trimmedHistoryCount: number;
  /** 上下文构成明细（按 tokens 降序，仅含 > 0 分类） */
  composition: ContextCompositionItem[];
}

export type TokenCategoryKey =
  | "uncached-input"
  | "cache-read"
  | "cache-write"
  | "regular-output"
  | "reasoning";

export interface CurrencyCostTotal {
  currency: string;
  /** Decimal 精确字符串，由前端按币种格式化 */
  amount: string;
  status: "estimated" | "partial" | "included";
}

export interface TokenBreakdownRow {
  key: TokenCategoryKey;
  label: string;
  tokens: number;
  /** 占全会话 totalTokens 的比例（0..1） */
  shareOfTotal: number;
  /** 仅在对应类型可由模型报价估算时返回，按币种列出 */
  costs?: Array<{ currency: string; amount: string }>;
}

export interface ConversationUsageSummary {
  conversationId: string;
  /** 本会话已完成的模型调用总次数（含压缩前所有轮次及压缩调用自身） */
  callCount: number;
  /** 涉及的不同模型数，用于底栏多模型说明 */
  distinctModelCount: number;
  /** 本会话已执行的上下文压缩次数（压缩能力上线前固定为 0） */
  compactionCount: number;
  context: ContextUsageSnapshot;
  tokens: {
    /** 全会话累计总 Token（含压缩前全部消耗，= tokensIn + tokensOut，无重复计数） */
    totalTokens: number | null;
    tokensIn: number | null;
    tokensOut: number | null;
    tokensCacheRead: number | null;
    tokensCacheWrite: number | null;
    tokensReasoning: number | null;
    /** 缓存读取占总输入比例（0..1），无输入或未上报缓存时为 null */
    cacheHitRate: number | null;
    provenance: UsageProvenance;
    rows: TokenBreakdownRow[];
  };
  /** 当会话中至少有一次调用匹配到有效报价时返回；完全无报价配置时为 null */
  cost: {
    totals: CurrencyCostTotal[];
    pricingCoverage: "full" | "partial" | "included";
    /** 若存在未配置报价或缺少条件字段的调用，记录数量用于提示 */
    unpricedCallCount: number;
  } | null;
  updatedAt: string;
}

export interface GetConversationUsageRequest {
  conversationId: string;
  /** 可选：当前输入框选中的模型，用于实时按新模型上限评估当前上下文压力 */
  selection?: ModelSelection;
}

export interface IGraphAgentConversationService {
  prepareChat(input: PrepareChatRequest): Promise<ServiceResult<PrepareChatResult>>;
  changeConversation(
    input: ChangeConversationRequest,
  ): Promise<ServiceResult<{ conversationId: string }>>;
  createConversation(
    input?: CreateConversationRequest,
  ): Promise<ServiceResult<ConversationListItem>>;
  listConversations(
    input?: ListConversationsRequest,
  ): Promise<ServiceResult<ConversationListPage>>;
  listMessages(
    input: ListConversationMessagesRequest,
  ): Promise<ServiceResult<ConversationMessagesPage>>;
  getConversationUsage(
    input: GetConversationUsageRequest,
  ): Promise<ServiceResult<ConversationUsageSummary>>;
  sendMessage(
    input: SendChatMessageRequest,
  ): Promise<ServiceResult<SendChatMessageResult>>;
  openConversationStream(
    input: ConversationStreamRequest,
    signal?: AbortSignal,
  ): Promise<Response>;
  stopRun(
    input: StopConversationRunRequest,
  ): Promise<ServiceResult<StopConversationRunResult>>;
  subscribeChat(listener: (event: GraphChatChangedEvent) => void): () => void;
}
