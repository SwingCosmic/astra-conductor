import type Database from "better-sqlite3";
import type {
  ActiveRunSummary,
  ConversationListItem,
  ConversationListPage,
  ConversationMessagesPage,
  NormalizedUsage,
} from "@astra-conductor/contract/graph-agent";
import type {
  AcceptTurnInput,
  AcceptTurnResult,
  CommitSegmentInput,
  CommitSegmentResult,
  CreateCallBaselineInput,
  CreateConversationInput,
  FinalizeCallInput,
  FinalizeCallResult,
  FinalizeRunInput,
  FinalizeRunResult,
  IConversationStore,
  ListConversationsQuery,
  ListMessagesQuery,
  PersistedChatMessage,
  UserDataDirectoryLayout,
} from "../ports.js";
import {
  aggregateMessageCallUsage,
  createCallBaselineTx,
  finalizeCallTx,
  getCallDetailRecord,
  listCallDetailRecords,
  listConversationCallDetailRecords,
} from "./call-mutations.js";
import { ChatStoreError } from "./ChatStoreError.js";
import { CommitQueue } from "./CommitQueue.js";
import {
  createConversationTx,
  getConversationItem,
  listConversationsPage,
} from "./conversation-queries.js";
import { ConversationObjectStore } from "./ConversationObjectStore.js";
import {
  defaultUserDataDirectory,
  validateAndPrepareUserDataDirectory,
  type PrepareUserDataDirectoryOptions,
} from "./layout.js";
import { acquireUserDataDirectoryLock } from "./lock.js";
import { commitSegmentSnapshotTx, finalizeRunTx } from "./message-finalize.js";
import {
  acceptTurnTx,
  getPersistedMessage,
  listMessagesPage,
} from "./message-queries.js";
import type { ModelCallDetailRecord } from "./row-types.js";
import { openChatStateDatabase } from "./schema.js";

const DEFAULT_CLOSE_DRAIN_TIMEOUT_MS = 3_000;

export interface OpenConversationStoreOptions extends PrepareUserDataDirectoryOptions {
  /** Target `<userDataDir>` directory path. */
  userDataDir: string;
  /** Optional explicit `better-sqlite3` native binding override. */
  nativeBinding?: string;
  /** Optional externally managed CommitQueue instance. */
  commitQueue?: CommitQueue;
  /** Graceful shutdown commit-queue drain timeout in ms. Default: 3000. */
  closeDrainTimeoutMs?: number;
}

/**
 * Standalone `<userDataDir>/state.sqlite3` v1 store facade owning the exclusive
 * `.graph-agent-data.lock`, external `ConversationObjectStore`, and ordered `CommitQueue`.
 */
export class SqliteConversationStore implements IConversationStore {
  readonly layout: UserDataDirectoryLayout;
  readonly db: Database.Database;
  readonly objectStore: ConversationObjectStore;
  readonly commitQueue: CommitQueue;

  private readonly releaseLock: () => void;
  private readonly closeDrainTimeoutMs: number;
  private closing = false;
  private closed = false;

  private constructor(
    layout: UserDataDirectoryLayout,
    db: Database.Database,
    releaseLock: () => void,
    commitQueue: CommitQueue,
    closeDrainTimeoutMs: number,
  ) {
    this.layout = layout;
    this.db = db;
    this.releaseLock = releaseLock;
    this.objectStore = new ConversationObjectStore(layout.objectsDir);
    this.commitQueue = commitQueue;
    this.closeDrainTimeoutMs = closeDrainTimeoutMs;
  }

  static open(options: OpenConversationStoreOptions): SqliteConversationStore {
    const layout = validateAndPrepareUserDataDirectory(options.userDataDir, options);
    const releaseLock = acquireUserDataDirectoryLock(layout.root);
    try {
      const db = openChatStateDatabase(layout.stateDbPath, options.nativeBinding);
      return new SqliteConversationStore(
        layout,
        db,
        releaseLock,
        options.commitQueue ?? new CommitQueue(),
        options.closeDrainTimeoutMs ?? DEFAULT_CLOSE_DRAIN_TIMEOUT_MS,
      );
    } catch (error) {
      releaseLock();
      throw error;
    }
  }

  static openDefault(
    graphAgentDataRoot: string,
    options?: Omit<OpenConversationStoreOptions, "userDataDir" | "graphAgentDataRoot">,
  ): SqliteConversationStore {
    return SqliteConversationStore.open({
      ...options,
      graphAgentDataRoot,
      userDataDir: defaultUserDataDirectory(graphAgentDataRoot),
    });
  }

  get isClosing(): boolean {
    return this.closing;
  }

  get isClosed(): boolean {
    return this.closed;
  }

  private assertAcceptingWrites(): void {
    if (this.closing || this.closed) {
      throw new ChatStoreError(
        "STORE_CLOSING",
        "会话存储正在关闭或已关闭，不再接纳新写入",
      );
    }
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new ChatStoreError("STORE_CLOSING", "会话存储已关闭");
    }
  }

  createConversation(input?: CreateConversationInput): ConversationListItem {
    this.assertAcceptingWrites();
    return createConversationTx(this.db, input);
  }

  changeConversation(
    conversationId: string,
    change: Parameters<IConversationStore["changeConversation"]>[1],
  ) {
    this.assertAcceptingWrites();
    const item = this.getConversation(conversationId);
    if (!item) throw new ChatStoreError("CONVERSATION_NOT_FOUND", "会话不存在");
    if (change.action === "rename") {
      this.db
        .prepare(
          "UPDATE conversations SET title=?,title_source='user', revision=revision+1 WHERE conversation_id=?",
        )
        .run(change.title, conversationId);
      return;
    }
    if (item.activityStatus === "running")
      throw new ChatStoreError("CONVERSATION_RUN_ACTIVE", "请等待回复结束后再删除会话");
    this.db
      .prepare("DELETE FROM conversations WHERE conversation_id=?")
      .run(conversationId);
    this.objectStore.deleteConversationObjectsSync(conversationId);
  }

  getConversation(
    conversationId: string,
    activeRuns?: ReadonlyMap<string, string>,
  ): ConversationListItem | null {
    this.assertOpen();
    return getConversationItem(this.db, conversationId, activeRuns);
  }

  listConversations(
    query: ListConversationsQuery,
    activeRuns: ReadonlyMap<string, string>,
  ): ConversationListPage {
    this.assertOpen();
    return listConversationsPage(this.db, query, activeRuns);
  }

  listMessages(
    query: ListMessagesQuery,
    activeRun?: ActiveRunSummary | null,
  ): ConversationMessagesPage {
    this.assertOpen();
    return listMessagesPage(this.db, query, activeRun);
  }

  getMessage(messageId: string): PersistedChatMessage | null {
    this.assertOpen();
    return getPersistedMessage(this.db, messageId);
  }

  listCallDetails(messageId: string): ModelCallDetailRecord[] {
    this.assertOpen();
    return listCallDetailRecords(this.db, messageId);
  }

  listConversationCallDetails(conversationId: string): ModelCallDetailRecord[] {
    this.assertOpen();
    return listConversationCallDetailRecords(this.db, conversationId);
  }

  getCallDetail(callId: string): ModelCallDetailRecord | null {
    this.assertOpen();
    return getCallDetailRecord(this.db, callId);
  }

  acceptTurn(input: AcceptTurnInput): AcceptTurnResult {
    this.assertAcceptingWrites();
    return acceptTurnTx(this.db, input);
  }

  commitSegmentSnapshot(input: CommitSegmentInput): CommitSegmentResult {
    this.assertOpen();
    return commitSegmentSnapshotTx(this.db, input);
  }

  createCallBaseline(input: CreateCallBaselineInput): void {
    this.assertOpen();
    createCallBaselineTx(this.db, input);
  }

  finalizeCall(input: FinalizeCallInput): FinalizeCallResult {
    this.assertOpen();
    return finalizeCallTx(this.db, input);
  }

  aggregateMessageUsage(messageId: string): NormalizedUsage | undefined {
    this.assertOpen();
    return aggregateMessageCallUsage(this.db, messageId);
  }

  finalizeRun(input: FinalizeRunInput): FinalizeRunResult {
    this.assertOpen();
    return finalizeRunTx(this.db, input);
  }

  /**
   * Graceful shutdown (§6.2): stop accepting writes, drain CommitQueue,
   * checkpoint WAL, close SQLite, and release `.graph-agent-data.lock`.
   */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closing = true;
    try {
      await this.commitQueue.drainAll(this.closeDrainTimeoutMs);
    } finally {
      try {
        try {
          this.db.pragma("wal_checkpoint(TRUNCATE)");
        } catch {
          // Best-effort WAL checkpoint before closing.
        }
        this.db.close();
      } finally {
        this.closed = true;
        this.releaseLock();
      }
    }
  }
}
