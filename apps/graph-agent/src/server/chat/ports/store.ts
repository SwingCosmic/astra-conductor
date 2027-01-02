import type {
  ActiveRunSummary,
  ConversationActivityStatus,
  ConversationActorRef,
  ConversationKind,
  ConversationListItem,
  ConversationListPage,
  ConversationMessagesPage,
  ConversationPurpose,
  ConversationTitleSource,
  JsonValue,
  MessageDisplayMeta,
  MessageErrorSummary,
  MessageMentions,
  ModelSelection,
  NativeChatProtocol,
  NormalizedUsage,
  UnifiedChatMessage,
} from "@astra-conductor/contract/graph-agent";
import type {
  NormalizedStopReason,
  RequestMetaSummary,
} from "@astra-conductor/core/internal";
import type { ModelCallDetailRecord } from "../store/row-types.js";
import type { PersistedChatMessage, PersistedMessageSegment } from "./projection.js";

/** Pure zero-I/O user data directory path layout (§2.1, §6.3). */
export interface UserDataDirectoryLayout {
  readonly root: string;
  readonly canonicalKey: string;
  readonly stateDbPath: string;
  readonly objectsDir: string;
  readonly memoriesDir: string;
  readonly skillsDir: string;
  readonly promptsDir: string;
  readonly artifactsDir: string;
  readonly cacheDir: string;
  readonly chatTempDir: string;
  readonly lockFilePath: string;
}

export type ExternalObjectType =
  | "native-request"
  | "native-response"
  | "native-sse-log"
  | "tool-call-detail"
  | "attachment-blob"
  | "continuation-state";

export interface ExternalObjectMeta {
  objectId: string;
  conversationId: string;
  objectType: ExternalObjectType;
  contentType: string;
  sha256: string;
  byteLength: number;
  createdAt: string;
}

export type ObjectCaptureState = "pending" | "complete" | "incomplete" | "write-failed";

export interface WriteExternalObjectInput {
  conversationId: string;
  objectType: ExternalObjectType;
  contentType: string;
  data: Uint8Array | string;
  objectId?: string;
}

export interface IExternalObjectStreamWriter {
  readonly objectId: string;
  readonly conversationId: string;
  readonly objectType: "native-response" | "native-sse-log";
  write(chunk: Uint8Array): Promise<void>;
  commit(): Promise<ExternalObjectMeta>;
  abort(): Promise<void>;
}

export interface IConversationObjectStore {
  writeObject(input: WriteExternalObjectInput): Promise<ExternalObjectMeta>;
  writeJsonObject(input: {
    conversationId: string;
    objectType: ExternalObjectType;
    value: JsonValue;
    objectId?: string;
  }): Promise<ExternalObjectMeta>;
  openStreamWriter(input: {
    conversationId: string;
    objectType: "native-response" | "native-sse-log";
    contentType: string;
    objectId?: string;
  }): IExternalObjectStreamWriter;
  readObject(
    conversationId: string,
    objectId: string,
  ): Promise<{ meta: ExternalObjectMeta; data: Uint8Array } | null>;
  readJsonObject<T = JsonValue>(
    conversationId: string,
    objectId: string,
  ): Promise<{ meta: ExternalObjectMeta; value: T } | null>;
  deleteConversationObjects(conversationId: string): Promise<number>;
}

export interface ICommitQueue {
  enqueue<TPrepared, TResult = void>(
    scopeKey: string,
    prepare: () => Promise<TPrepared>,
    commit: (prepared: TPrepared) => TResult,
  ): { commitSeq: number; done: Promise<TResult> };
  drain(scopeKey: string, timeoutMs?: number): Promise<void>;
  drainAll(timeoutMs?: number): Promise<void>;
}

export interface CreateConversationInput {
  conversationId?: string;
  workspaceId?: string;
  kind?: ConversationKind;
  purpose?: ConversationPurpose;
  title?: string;
  titleSource?: ConversationTitleSource;
  defaultSelection?: ModelSelection;
  nowIso?: string;
}

export interface ListConversationsQuery {
  workspaceId?: string;
  archived?: "false" | "true" | "all";
  status?: ConversationActivityStatus;
  cursor?: string;
  limit?: number;
}

export interface ListMessagesQuery {
  conversationId: string;
  beforeSeq?: number;
  limit?: number;
}

export interface AcceptTurnInput {
  createIfMissing?: boolean;
  conversationId: string;
  clientMessageId: string;
  userMessageId?: string;
  assistantMessageId?: string;
  turnId?: string;
  sender: ConversationActorRef;
  parts: readonly PersistedMessageSegment[];
  replyToMessageId?: string;
  mentions?: MessageMentions;
  selection?: ModelSelection;
  displayMeta?: MessageDisplayMeta;
  nowIso?: string;
}

export interface AcceptTurnResult {
  userMessage: UnifiedChatMessage;
  assistantMessage: UnifiedChatMessage;
  turnId: string;
  deduplicated: boolean;
}

export interface CommitSegmentInput {
  conversationId: string;
  messageId: string;
  expectedRevision: number;
  parts: readonly PersistedMessageSegment[];
  status?: "pending" | "streaming";
  displayMeta?: MessageDisplayMeta;
  usageSummary?: NormalizedUsage;
  nowIso?: string;
}

export interface CommitSegmentResult {
  message: UnifiedChatMessage;
  revision: number;
}

export interface CreateCallBaselineInput {
  callId: string;
  conversationId: string;
  workspaceId: string;
  messageId: string;
  turnId?: string;
  stepId?: string;
  attemptIndex: number;
  providerId: string;
  offeringId: string;
  accountId: string;
  modelId: string;
  upstreamModelId: string;
  protocol: NativeChatProtocol;
  bindingRevision: string;
  promptSnapshotHash?: string;
  requestMeta?: RequestMetaSummary;
  requestObjectId?: string;
  continuationBindingFingerprint?: string;
  objectCaptureState?: ObjectCaptureState;
  startedAt: string;
}

export interface FinalizeCallInput {
  callId: string;
  transportAttemptCount: number;
  authRefreshCount: number;
  responseObjectId?: string | null;
  continuationObjectId?: string | null;
  continuationBindingFingerprint?: string | null;
  toolDetailObjectIds?: readonly string[];
  objectCaptureState: ObjectCaptureState;
  usage?: NormalizedUsage | null;
  usageRaw?: JsonValue | null;
  finishReason?: string | null;
  stopReasonNormalized: NormalizedStopReason;
  httpStatus?: number | null;
  error?: MessageErrorSummary | null;
  firstByteAt?: string | null;
  firstTokenAt?: string | null;
  completedAt: string;
  ttftMs?: number | null;
  durationMs?: number | null;
}

export interface FinalizeCallResult {
  callId: string;
  alreadyFinalized: boolean;
}

export interface FinalizeRunInput {
  conversationId: string;
  messageId: string;
  turnId: string;
  expectedRevision?: number;
  status: "completed" | "failed" | "cancelled" | "incomplete";
  parts: readonly PersistedMessageSegment[];
  displayMeta?: MessageDisplayMeta;
  usageSummary?: NormalizedUsage;
  error?: MessageErrorSummary | null;
  completedAt?: string;
}

export interface FinalizeRunResult {
  message: UnifiedChatMessage;
  alreadyFinalized: boolean;
}

export interface IConversationStore {
  changeConversation(
    conversationId: string,
    change: { action: "rename"; title: string } | { action: "delete" },
  ): void;
  createConversation(input?: CreateConversationInput): ConversationListItem;
  getConversation(
    conversationId: string,
    activeRuns?: ReadonlyMap<string, string>,
  ): ConversationListItem | null;
  listConversations(
    query: ListConversationsQuery,
    activeRuns: ReadonlyMap<string, string>,
  ): ConversationListPage;
  listMessages(
    query: ListMessagesQuery,
    activeRun?: ActiveRunSummary | null,
  ): ConversationMessagesPage;
  getMessage(messageId: string): PersistedChatMessage | null;
  listConversationCallDetails?(conversationId: string): ModelCallDetailRecord[];
  acceptTurn(input: AcceptTurnInput): AcceptTurnResult;
  commitSegmentSnapshot(input: CommitSegmentInput): CommitSegmentResult;
  createCallBaseline(input: CreateCallBaselineInput): void;
  finalizeCall(input: FinalizeCallInput): FinalizeCallResult;
  finalizeRun(input: FinalizeRunInput): FinalizeRunResult;
  close(): Promise<void>;
}
