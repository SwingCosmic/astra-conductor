import { createHash } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
  ModelSelection,
  NormalizedUsage,
} from "@astra-conductor/contract/graph-agent";
import type { PersistedMessageSegment } from "../../src/server/chat/ports.js";
import {
  ChatStoreError,
  CommitQueue,
  createUserDataDirectoryLayout,
  defaultUserDataDirectory,
  SqliteConversationStore,
} from "../../src/server/chat/store/index.js";

const SAMPLE_SELECTION: ModelSelection = {
  accountId: "acc-1",
  providerId: "openai",
  protocol: "openai-responses",
  modelId: "gpt-5",
};

const USER_SENDER = { kind: "user" as const, userId: "user-1" };

function textSegment(
  id: string,
  seq: number,
  text: string,
  state: "streaming" | "completed" | "incomplete" = "completed",
): PersistedMessageSegment {
  return {
    id,
    seq,
    kind: "text",
    text,
    state,
    startedAt: 1_700_000_000_000 + seq * 100,
    ...(state !== "streaming" && { endedAt: 1_700_000_000_000 + seq * 100 + 50 }),
  };
}

describe("GraphAgent Chat Store (Batch 1 Stage 1.2-1.4)", () => {
  let tempRoot: string;
  const openStores: SqliteConversationStore[] = [];

  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(tmpdir(), "graph-agent-chat-store-"));
  });

  afterEach(async () => {
    while (openStores.length > 0) {
      const store = openStores.pop()!;
      if (!store.isClosed) {
        await store.close();
      }
    }
    rmSync(tempRoot, { recursive: true, force: true });
  });

  function openDefaultStore(profileName = "profile"): SqliteConversationStore {
    const profileRoot = path.join(tempRoot, profileName);
    const store = SqliteConversationStore.openDefault(profileRoot);
    openStores.push(store);
    return store;
  }

  it("creates history atomically with a first turn and protects active conversations from deletion", () => {
    const store = openDefaultStore();
    const conversationId = "first-turn";
    const input = {
      conversationId,
      createIfMissing: true,
      clientMessageId: "first",
      sender: USER_SENDER,
      parts: [textSegment("u", 1, "第一条消息")],
    };
    expect(() =>
      store.acceptTurn({ ...input, userMessageId: "same", assistantMessageId: "same" }),
    ).toThrow();
    expect(store.getConversation(conversationId)).toBeNull();
    const turn = store.acceptTurn(input);
    expect(store.acceptTurn(input).deduplicated).toBe(true);
    expect(store.getConversation(conversationId)).toMatchObject({
      title: "第一条消息",
      messageCount: 2,
    });
    expect(() =>
      store.changeConversation(conversationId, { action: "delete" }),
    ).toThrow();
    store.changeConversation(conversationId, { action: "rename", title: "已改名" });
    store.finalizeRun({
      conversationId,
      messageId: turn.assistantMessage.messageId,
      turnId: turn.turnId,
      status: "completed",
      parts: [textSegment("a", 1, "回复")],
    });
    expect(store.getConversation(conversationId)).toMatchObject({
      title: "已改名",
      titleSource: "user",
    });
    store.changeConversation(conversationId, { action: "delete" });
    expect(store.getConversation(conversationId)).toBeNull();
    expect(
      store.db
        .prepare("SELECT 1 FROM chat_messages WHERE conversation_id=?")
        .get(conversationId),
    ).toBeUndefined();
  });

  describe("UserDataDirectoryLayout, initialization, reopen & exclusive lock", () => {
    it("computes layout with zero I/O and initializes <graphAgentDataRoot>/data state.sqlite3 v1", async () => {
      const profileRoot = path.join(tempRoot, "profile-init");
      const defaultDir = defaultUserDataDirectory(profileRoot);
      const layout = createUserDataDirectoryLayout(defaultDir);

      // Zero-I/O check: nothing created on disk yet.
      expect(existsSync(profileRoot)).toBe(false);
      expect(existsSync(defaultDir)).toBe(false);
      expect(layout.stateDbPath).toBe(path.join(defaultDir, "state.sqlite3"));
      expect(layout.objectsDir).toBe(path.join(defaultDir, "objects"));
      expect(layout.memoriesDir).toBe(path.join(defaultDir, "memories"));
      expect(layout.skillsDir).toBe(path.join(defaultDir, "skills"));
      expect(layout.promptsDir).toBe(path.join(defaultDir, "prompts"));
      expect(layout.artifactsDir).toBe(path.join(defaultDir, "artifacts"));
      expect(layout.cacheDir).toBe(path.join(defaultDir, "cache"));
      expect(layout.lockFilePath).toBe(path.join(defaultDir, ".graph-agent-data.lock"));

      const store = SqliteConversationStore.openDefault(profileRoot);
      openStores.push(store);

      // Profile business DB MUST remain untouched / not created here.
      expect(existsSync(path.join(profileRoot, "graph-agent.sqlite3"))).toBe(false);
      expect(existsSync(store.layout.stateDbPath)).toBe(true);
      expect(existsSync(store.layout.objectsDir)).toBe(true);
      expect(existsSync(store.layout.lockFilePath)).toBe(true);

      // Verify SQLite PRAGMAs.
      expect(
        String(store.db.pragma("journal_mode", { simple: true })).toLowerCase(),
      ).toBe("wal");
      expect(store.db.pragma("foreign_keys", { simple: true })).toBe(1);
      expect(store.db.pragma("busy_timeout", { simple: true })).toBe(5000);

      // Verify schema_migrations v1 & exact 3 tables.
      const migrations = store.db
        .prepare("SELECT version, checksum FROM schema_migrations ORDER BY version")
        .all() as Array<{ version: number; checksum: string }>;
      expect(migrations).toHaveLength(1);
      expect(migrations[0]?.version).toBe(1);
      expect(migrations[0]?.checksum).toMatch(/^[a-f0-9]{64}$/);

      const tables = (
        store.db
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
          )
          .all() as Array<{ name: string }>
      ).map(r => r.name);
      expect(tables).toEqual([
        "chat_messages",
        "conversations",
        "model_call_details",
        "schema_migrations",
      ]);

      // Write data, close, reopen and verify persistence.
      const conv = store.createConversation({
        title: "Persistence Check",
        defaultSelection: SAMPLE_SELECTION,
      });
      await store.close();

      const reopened = SqliteConversationStore.openDefault(profileRoot);
      openStores.push(reopened);
      const loaded = reopened.getConversation(conv.conversationId);
      expect(loaded).not.toBeNull();
      expect(loaded?.title).toBe("Persistence Check");
      expect(loaded?.defaultSelection).toEqual(SAMPLE_SELECTION);
    });

    it("rejects invalid, symlink, file, forbidden-overlap, and locked directories fail-closed", async () => {
      // Relative path
      expect(() =>
        SqliteConversationStore.open({ userDataDir: "relative/data" }),
      ).toThrowError(ChatStoreError);
      try {
        SqliteConversationStore.open({ userDataDir: "relative/data" });
      } catch (err) {
        expect(err).toBeInstanceOf(ChatStoreError);
        expect((err as ChatStoreError).reason).toBe("INVALID_DATA_DIRECTORY_PATH");
        expect((err as ChatStoreError).code).toBe("validation");
      }

      // Control characters in path
      expect(() =>
        SqliteConversationStore.open({
          userDataDir: path.join(tempRoot, "bad\u0007dir"),
        }),
      ).toThrowError(ChatStoreError);

      // File target instead of directory
      const fileTarget = path.join(tempRoot, "not-a-dir");
      writeFileSync(fileTarget, "content");
      try {
        SqliteConversationStore.open({ userDataDir: fileTarget });
        expect.unreachable("Should reject file target");
      } catch (err) {
        expect(err).toBeInstanceOf(ChatStoreError);
        expect((err as ChatStoreError).reason).toBe("INVALID_DATA_DIRECTORY_PATH");
      }

      // Symlink / junction target
      const realTarget = path.join(tempRoot, "real-dir");
      const firstStore = SqliteConversationStore.open({ userDataDir: realTarget });
      await firstStore.close();
      const linkTarget = path.join(tempRoot, "link-dir");
      symlinkSync(realTarget, linkTarget, "junction");
      try {
        SqliteConversationStore.open({ userDataDir: linkTarget });
        expect.unreachable("Should reject symlink/junction target");
      } catch (err) {
        expect(err).toBeInstanceOf(ChatStoreError);
        expect((err as ChatStoreError).reason).toBe("INVALID_DATA_DIRECTORY_PATH");
      }

      // Forbidden overlap with Profile root & credential-sharing & vault directory
      const profileRoot = path.join(tempRoot, "overlap-profile");
      try {
        SqliteConversationStore.open({
          userDataDir: profileRoot,
          graphAgentDataRoot: profileRoot,
        });
        expect.unreachable("Should reject profile root itself");
      } catch (err) {
        expect(err).toBeInstanceOf(ChatStoreError);
        expect((err as ChatStoreError).reason).toBe(
          "DATA_DIRECTORY_OVERLAPS_FORBIDDEN_PATH",
        );
        expect((err as ChatStoreError).code).toBe("conflict");
      }

      try {
        SqliteConversationStore.open({
          userDataDir: path.join(profileRoot, "credential-sharing", "sub"),
          graphAgentDataRoot: profileRoot,
        });
        expect.unreachable("Should reject credential-sharing overlap");
      } catch (err) {
        expect(err).toBeInstanceOf(ChatStoreError);
        expect((err as ChatStoreError).reason).toBe(
          "DATA_DIRECTORY_OVERLAPS_FORBIDDEN_PATH",
        );
      }

      const vaultDir = path.join(tempRoot, "shared-vault");
      try {
        SqliteConversationStore.open({
          userDataDir: path.join(vaultDir, "nested"),
          forbiddenDirectories: [vaultDir],
        });
        expect.unreachable("Should reject vault overlap");
      } catch (err) {
        expect(err).toBeInstanceOf(ChatStoreError);
        expect((err as ChatStoreError).reason).toBe(
          "DATA_DIRECTORY_OVERLAPS_FORBIDDEN_PATH",
        );
      }

      // Exclusive directory lock (.graph-agent-data.lock)
      const lockedDir = path.join(tempRoot, "locked-dir");
      const holder = SqliteConversationStore.open({ userDataDir: lockedDir });
      openStores.push(holder);
      try {
        SqliteConversationStore.open({ userDataDir: lockedDir });
        expect.unreachable("Second opener should fail with DATA_DIRECTORY_LOCKED");
      } catch (err) {
        expect(err).toBeInstanceOf(ChatStoreError);
        expect((err as ChatStoreError).reason).toBe("DATA_DIRECTORY_LOCKED");
        expect((err as ChatStoreError).code).toBe("conflict");
      }

      // After holder closes, lock is released cleanly.
      await holder.close();
      const reopened = SqliteConversationStore.open({ userDataDir: lockedDir });
      openStores.push(reopened);
      expect(reopened.isClosed).toBe(false);
    });

    it("rejects tampered schema_migrations checksum on reopen", async () => {
      const dir = path.join(tempRoot, "corrupt-schema");
      const store = SqliteConversationStore.open({ userDataDir: dir });
      store.db
        .prepare("UPDATE schema_migrations SET checksum = ? WHERE version = 1")
        .run("deadbeef");
      await store.close();

      try {
        SqliteConversationStore.open({ userDataDir: dir });
        expect.unreachable("Should reject tampered checksum");
      } catch (err) {
        expect(err).toBeInstanceOf(ChatStoreError);
        expect((err as ChatStoreError).reason).toBe("SCHEMA_INCOMPATIBLE");
        expect((err as ChatStoreError).code).toBe("storage");
      }
    });
  });

  describe("Conversation listing, activityStatus priority & message pagination", () => {
    it("computes deterministic activityStatus (running > failed > completed_unread > idle) and unread counts", () => {
      const store = openDefaultStore();

      const cIdle = store.createConversation({
        title: "Idle",
        nowIso: "2026-01-01T00:00:01.000Z",
      });
      const cUnread = store.createConversation({
        title: "Unread",
        nowIso: "2026-01-01T00:00:02.000Z",
      });
      const cFailed = store.createConversation({
        title: "Failed",
        nowIso: "2026-01-01T00:00:03.000Z",
      });
      const cRunning = store.createConversation({
        title: "Running",
        nowIso: "2026-01-01T00:00:04.000Z",
      });

      // cUnread: accept turn -> finalize completed (last_read_seq=1, last_message_seq=2 => unreadCount=1)
      const tUnread = store.acceptTurn({
        conversationId: cUnread.conversationId,
        clientMessageId: "cm-unread",
        sender: USER_SENDER,
        parts: [textSegment("u1", 1, "Hi unread")],
        nowIso: "2026-01-01T00:01:00.000Z",
      });
      store.finalizeRun({
        conversationId: cUnread.conversationId,
        messageId: tUnread.assistantMessage.messageId,
        turnId: tUnread.turnId,
        status: "completed",
        parts: [textSegment("a1", 1, "Reply unread")],
        completedAt: "2026-01-01T00:01:05.000Z",
      });

      // cFailed: accept turn -> finalize failed (hasUnread=true AND last_run_status=failed => activityStatus=failed)
      const tFailed = store.acceptTurn({
        conversationId: cFailed.conversationId,
        clientMessageId: "cm-failed",
        sender: USER_SENDER,
        parts: [textSegment("u2", 1, "Hi failed")],
        nowIso: "2026-01-01T00:02:00.000Z",
      });
      store.finalizeRun({
        conversationId: cFailed.conversationId,
        messageId: tFailed.assistantMessage.messageId,
        turnId: tFailed.turnId,
        status: "failed",
        parts: [],
        error: { code: "upstream", message: "Upstream 502", retryable: true },
        completedAt: "2026-01-01T00:02:05.000Z",
      });

      // cRunning: accept turn and stay running
      const tRunning = store.acceptTurn({
        conversationId: cRunning.conversationId,
        clientMessageId: "cm-running",
        sender: USER_SENDER,
        parts: [textSegment("u3", 1, "Hi running")],
        nowIso: "2026-01-01T00:03:00.000Z",
      });

      const activeRuns = new Map<string, string>([
        [cRunning.conversationId, tRunning.turnId],
      ]);
      const page = store.listConversations({}, activeRuns);
      expect(page.items.map(i => i.conversationId)).toEqual([
        cRunning.conversationId,
        cFailed.conversationId,
        cUnread.conversationId,
        cIdle.conversationId,
      ]);

      const byId = new Map(page.items.map(i => [i.conversationId, i]));
      expect(byId.get(cRunning.conversationId)).toMatchObject({
        activityStatus: "running",
        activeRunId: tRunning.turnId,
        lastReadSeq: 1,
        lastMessageSeq: 2,
        hasUnread: true,
        unreadCount: 1,
        canUnarchive: false,
      });
      expect(byId.get(cFailed.conversationId)).toMatchObject({
        activityStatus: "failed",
        lastRunStatus: "failed",
        hasUnread: true,
        unreadCount: 1,
        lastErrorSummary: {
          code: "upstream",
          message: "Upstream 502",
          occurredAt: "2026-01-01T00:02:05.000Z",
        },
      });
      expect(byId.get(cUnread.conversationId)).toMatchObject({
        activityStatus: "completed_unread",
        lastRunStatus: "completed",
        hasUnread: true,
        unreadCount: 1,
      });
      expect(byId.get(cIdle.conversationId)).toMatchObject({
        activityStatus: "idle",
        lastRunStatus: "idle",
        hasUnread: false,
        unreadCount: 0,
      });

      // Active run in hub overrides failed status in DB (running > failed).
      const overridden = store.getConversation(
        cFailed.conversationId,
        new Map([[cFailed.conversationId, "hub-run-override"]]),
      );
      expect(overridden?.activityStatus).toBe("running");
      expect(overridden?.activeRunId).toBe("hub-run-override");

      // canUnarchive is true ONLY when archived_at IS NOT NULL and raw_retention_state === 'reclaimable'.
      store.db
        .prepare(
          "UPDATE conversations SET archived_at = ?, raw_retention_state = 'reclaimable' WHERE conversation_id = ?",
        )
        .run("2026-01-02T00:00:00.000Z", cIdle.conversationId);
      expect(store.getConversation(cIdle.conversationId)?.canUnarchive).toBe(true);

      store.db
        .prepare(
          "UPDATE conversations SET raw_retention_state = 'purged', raw_purged_at = ?, raw_purge_reason = 'manual' WHERE conversation_id = ?",
        )
        .run("2026-01-03T00:00:00.000Z", cIdle.conversationId);
      expect(store.getConversation(cIdle.conversationId)?.canUnarchive).toBe(false);
    });

    it("paginates messages strictly in message_seq ASC order with beforeSeq and limit", () => {
      const store = openDefaultStore();
      const conv = store.createConversation({ title: "Pagination" });

      // Create 3 turns => 6 messages (seq 1..6)
      for (let i = 1; i <= 3; i++) {
        const turn = store.acceptTurn({
          conversationId: conv.conversationId,
          clientMessageId: `msg-${i}`,
          sender: USER_SENDER,
          parts: [textSegment(`u-${i}`, 1, `User ${i}`)],
          nowIso: `2026-01-01T00:0${i}:00.000Z`,
        });
        store.finalizeRun({
          conversationId: conv.conversationId,
          messageId: turn.assistantMessage.messageId,
          turnId: turn.turnId,
          status: "completed",
          parts: [textSegment(`a-${i}`, 1, `Assistant ${i}`)],
          completedAt: `2026-01-01T00:0${i}:30.000Z`,
        });
      }

      const page1 = store.listMessages({ conversationId: conv.conversationId, limit: 2 });
      expect(page1.messages.map(m => m.messageSeq)).toEqual([5, 6]);
      expect(page1.hasMore).toBe(true);
      expect(page1.nextBeforeSeq).toBe(5);

      const page2 = store.listMessages({
        conversationId: conv.conversationId,
        beforeSeq: page1.nextBeforeSeq!,
        limit: 2,
      });
      expect(page2.messages.map(m => m.messageSeq)).toEqual([3, 4]);
      expect(page2.hasMore).toBe(true);
      expect(page2.nextBeforeSeq).toBe(3);

      const page3 = store.listMessages({
        conversationId: conv.conversationId,
        beforeSeq: page2.nextBeforeSeq!,
        limit: 2,
      });
      expect(page3.messages.map(m => m.messageSeq)).toEqual([1, 2]);
      expect(page3.hasMore).toBe(false);
      expect(page3.nextBeforeSeq).toBeNull();
    });
  });

  describe("Turn acceptance dedupe, active-run conflict & revision guards", () => {
    it("deduplicates by (conversation_id, client_message_id) BEFORE active-run conflict check and rejects racing sends", () => {
      const store = openDefaultStore();
      const conv = store.createConversation();

      const first = store.acceptTurn({
        conversationId: conv.conversationId,
        clientMessageId: "client-dedupe-1",
        sender: USER_SENDER,
        parts: [textSegment("u-seg-1", 1, "Hello first turn")],
        selection: SAMPLE_SELECTION,
      });

      expect(first.deduplicated).toBe(false);
      expect(first.userMessage.status).toBe("completed");
      expect(first.userMessage.messageSeq).toBe(1);
      expect(first.assistantMessage.status).toBe("pending");
      expect(first.assistantMessage.messageSeq).toBe(2);
      expect(first.userMessage.turnId).toBe(first.turnId);
      expect(first.assistantMessage.turnId).toBe(first.turnId);

      // Verify user message received archive_seq while assistant placeholder has NULL archive_seq.
      const userRow = store.db
        .prepare("SELECT archive_seq FROM chat_messages WHERE message_id = ?")
        .get(first.userMessage.messageId) as { archive_seq: number | null };
      const assistantRow = store.db
        .prepare("SELECT archive_seq FROM chat_messages WHERE message_id = ?")
        .get(first.assistantMessage.messageId) as { archive_seq: number | null };
      expect(userRow.archive_seq).toBe(1);
      expect(assistantRow.archive_seq).toBeNull();

      // Auto-title populated from first user message; last_read_seq advanced to userSeq (1).
      const convAfter = store.getConversation(conv.conversationId)!;
      expect(convAfter.title).toBe("Hello first turn");
      expect(convAfter.lastReadSeq).toBe(1);
      expect(convAfter.lastRunStatus).toBe("running");

      // Retry SAME clientMessageId while run is STILL running -> MUST dedupe, never throw 409!
      const retry = store.acceptTurn({
        conversationId: conv.conversationId,
        clientMessageId: "client-dedupe-1",
        sender: USER_SENDER,
        parts: [textSegment("u-seg-1", 1, "Hello first turn")],
        selection: SAMPLE_SELECTION,
      });
      expect(retry.deduplicated).toBe(true);
      expect(retry.turnId).toBe(first.turnId);
      expect(retry.userMessage.messageId).toBe(first.userMessage.messageId);
      expect(retry.assistantMessage.messageId).toBe(first.assistantMessage.messageId);

      // Racing send with a DIFFERENT clientMessageId while run is active -> 409 CONVERSATION_RUN_ACTIVE!
      try {
        store.acceptTurn({
          conversationId: conv.conversationId,
          clientMessageId: "client-racing-2",
          sender: USER_SENDER,
          parts: [textSegment("u-seg-2", 1, "Racing message")],
        });
        expect.unreachable("Should reject racing turn while run is active");
      } catch (err) {
        expect(err).toBeInstanceOf(ChatStoreError);
        expect((err as ChatStoreError).reason).toBe("CONVERSATION_RUN_ACTIVE");
        expect((err as ChatStoreError).code).toBe("conflict");
      }

      // Message count stays 2 (no partial rows inserted).
      expect(
        store.listMessages({ conversationId: conv.conversationId }).messages,
      ).toHaveLength(2);

      // Rejects send to archived conversation.
      store.finalizeRun({
        conversationId: conv.conversationId,
        messageId: first.assistantMessage.messageId,
        turnId: first.turnId,
        status: "completed",
        parts: [textSegment("a-seg-1", 1, "Done")],
      });
      store.db
        .prepare(
          "UPDATE conversations SET archived_at = ?, raw_retention_state = 'reclaimable' WHERE conversation_id = ?",
        )
        .run("2026-01-05T00:00:00.000Z", conv.conversationId);
      try {
        store.acceptTurn({
          conversationId: conv.conversationId,
          clientMessageId: "client-after-archive",
          sender: USER_SENDER,
          parts: [textSegment("u-seg-3", 1, "Should fail")],
        });
        expect.unreachable("Should reject send on archived conversation");
      } catch (err) {
        expect(err).toBeInstanceOf(ChatStoreError);
        expect((err as ChatStoreError).reason).toBe("CONVERSATION_ARCHIVED");
        expect((err as ChatStoreError).code).toBe("conflict");
      }
    });

    it("rejects stale revision and late segment snapshots against terminal state, and strips internal detailObjectId from public projections", () => {
      const store = openDefaultStore();
      const conv = store.createConversation({ title: "Revisions" });
      const turn = store.acceptTurn({
        conversationId: conv.conversationId,
        clientMessageId: "cm-rev",
        sender: USER_SENDER,
        parts: [textSegment("u1", 1, "Run tool")],
      });

      const toolSegmentWithInternalPointer: PersistedMessageSegment = {
        id: "seg-tool-1",
        seq: 1,
        kind: "tool",
        origin: "server",
        callId: "tool-call-1",
        name: "web_search",
        state: "completed",
        summaryText: "Searched docs",
        sources: [{ url: "https://example.com", title: "Example" }],
        inputPreview: '{"q":"docs"}',
        outputPreview: "1 result",
        detailObjectId: "internal-secret-obj-id-123",
        startedAt: 1000,
        endedAt: 1500,
        durationMs: 500,
      };

      const snap1 = store.commitSegmentSnapshot({
        conversationId: conv.conversationId,
        messageId: turn.assistantMessage.messageId,
        expectedRevision: 1,
        parts: [
          toolSegmentWithInternalPointer,
          textSegment("seg-txt-1", 2, "Partial", "streaming"),
        ],
      });
      expect(snap1.revision).toBe(2);

      // Public projection MUST NOT leak detailObjectId.
      const publicTool = snap1.message.parts[0]!;
      expect(publicTool.kind).toBe("tool");
      expect("detailObjectId" in publicTool).toBe(false);

      // Server-internal getMessage() retains detailObjectId for backend use.
      const internalMsg = store.getMessage(turn.assistantMessage.messageId)!;
      expect(internalMsg.parts[0]).toMatchObject({
        kind: "tool",
        detailObjectId: "internal-secret-obj-id-123",
      });

      // listMessages() also strips detailObjectId.
      const listed = store.listMessages({ conversationId: conv.conversationId });
      const listedAssistant = listed.messages.find(
        m => m.messageId === turn.assistantMessage.messageId,
      )!;
      expect("detailObjectId" in listedAssistant.parts[0]!).toBe(false);

      // Stale revision (expectedRevision: 1 when current is 2) -> rollback entire tx, throw conflict!
      try {
        store.commitSegmentSnapshot({
          conversationId: conv.conversationId,
          messageId: turn.assistantMessage.messageId,
          expectedRevision: 1,
          parts: [textSegment("stale", 1, "SHOULD NOT OVERWRITE")],
        });
        expect.unreachable("Should reject stale revision");
      } catch (err) {
        expect(err).toBeInstanceOf(ChatStoreError);
        expect((err as ChatStoreError).reason).toBe("MESSAGE_REVISION_CONFLICT");
        expect((err as ChatStoreError).code).toBe("conflict");
      }
      expect(store.getConversation(conv.conversationId)?.lastMessagePreview).toBe(
        "Partial",
      );

      // Finalize the run.
      const finalized = store.finalizeRun({
        conversationId: conv.conversationId,
        messageId: turn.assistantMessage.messageId,
        turnId: turn.turnId,
        expectedRevision: 2,
        status: "completed",
        parts: [
          toolSegmentWithInternalPointer,
          textSegment("seg-txt-1", 2, "Final Answer"),
        ],
      });
      expect(finalized.alreadyFinalized).toBe(false);
      expect(finalized.message.revision).toBe(3);
      expect(finalized.message.status).toBe("completed");
      expect("detailObjectId" in finalized.message.parts[0]!).toBe(false);

      // Late segment after terminal state (even with matching revision 3!) MUST be rejected!
      try {
        store.commitSegmentSnapshot({
          conversationId: conv.conversationId,
          messageId: turn.assistantMessage.messageId,
          expectedRevision: 3,
          parts: [textSegment("late", 1, "LATE OVERWRITE")],
        });
        expect.unreachable("Should reject late segment after finalize");
      } catch (err) {
        expect(err).toBeInstanceOf(ChatStoreError);
        expect((err as ChatStoreError).reason).toBe("MESSAGE_ALREADY_FINALIZED");
        expect((err as ChatStoreError).code).toBe("conflict");
      }
      expect(store.getMessage(turn.assistantMessage.messageId)?.status).toBe("completed");
      expect(store.getMessage(turn.assistantMessage.messageId)?.revision).toBe(3);
    });
  });

  describe("External object store & CommitQueue ordering", () => {
    it("writes external objects atomically with metadata and streams native-sse-log under bounded backpressure without truncation", async () => {
      const store = openDefaultStore();
      const conv = store.createConversation({ title: "Objects" });

      // One-shot JSON write
      const reqPayload = {
        model: "claude-sonnet-4",
        messages: [{ role: "user", content: "hello" }],
        unknown_field: { kept: true },
      };
      const reqMeta = await store.objectStore.writeJsonObject({
        conversationId: conv.conversationId,
        objectType: "native-request",
        value: reqPayload,
      });

      expect(reqMeta.objectType).toBe("native-request");
      expect(reqMeta.contentType).toContain("application/json");
      expect(reqMeta.byteLength).toBe(Buffer.byteLength(JSON.stringify(reqPayload)));
      expect(reqMeta.sha256).toBe(
        createHash("sha256").update(JSON.stringify(reqPayload)).digest("hex"),
      );

      const loadedJson = await store.objectStore.readJsonObject<typeof reqPayload>(
        conv.conversationId,
        reqMeta.objectId,
      );
      expect(loadedJson?.value).toEqual(reqPayload);
      expect(loadedJson?.meta).toEqual(reqMeta);

      // Streaming write with tiny backpressure threshold (no truncation!)
      const writer = store.objectStore.openStreamWriter({
        conversationId: conv.conversationId,
        objectType: "native-sse-log",
        contentType: "text/event-stream; charset=utf-8",
        maxQueuedBytes: 64,
        maxQueuedChunks: 2,
      });

      const frames: string[] = [];
      for (let i = 0; i < 120; i++) {
        const frame = `event: delta\ndata: {"seq":${i},"text":"chunk-${i}-payload"}\n\n`;
        frames.push(frame);
        await writer.write(Buffer.from(frame, "utf8"));
      }
      const streamMeta = await writer.commit();
      const expectedText = frames.join("");

      expect(streamMeta.objectType).toBe("native-sse-log");
      expect(streamMeta.byteLength).toBe(Buffer.byteLength(expectedText, "utf8"));
      expect(streamMeta.sha256).toBe(
        createHash("sha256").update(expectedText, "utf8").digest("hex"),
      );

      const loadedStream = await store.objectStore.readObject(
        conv.conversationId,
        streamMeta.objectId,
      );
      expect(Buffer.from(loadedStream!.data).toString("utf8")).toBe(expectedText);

      // Verify zero leftover temp files in conversation object dir.
      const files = readdirSync(store.objectStore.conversationDir(conv.conversationId));
      expect(files.some(name => name.startsWith(".tmp-"))).toBe(false);

      // Aborted stream during active writes cleanly awaits in-flight I/O and leaves zero .tmp-* files.
      const aborted = store.objectStore.openStreamWriter({
        conversationId: conv.conversationId,
        objectType: "native-response",
        contentType: "application/json",
        maxQueuedBytes: 1024,
        maxQueuedChunks: 4,
      });
      const inFlightWrites: Array<Promise<void>> = [];
      for (let i = 0; i < 16; i++) {
        inFlightWrites.push(
          aborted
            .write(Buffer.from(`chunk-${i}-${"x".repeat(128)}\n`, "utf8"))
            .catch(() => undefined),
        );
      }
      await aborted.abort();
      await Promise.allSettled(inFlightWrites);
      expect(
        await store.objectStore.readObject(conv.conversationId, aborted.objectId),
      ).toBeNull();
      const filesAfterAbort = readdirSync(
        store.objectStore.conversationDir(conv.conversationId),
      );
      expect(filesAfterAbort.some(name => name.startsWith(".tmp-"))).toBe(false);

      // Caller buffer reuse after write() MUST NOT mutate queued bytes.
      const copyWriter = store.objectStore.openStreamWriter({
        conversationId: conv.conversationId,
        objectType: "native-sse-log",
        contentType: "text/event-stream; charset=utf-8",
      });
      const reusable = Buffer.from("AAAA-original-frame\n", "utf8");
      const firstWrite = copyWriter.write(reusable);
      reusable.fill(0x5a); // overwrite with 'Z' immediately before disk drain completes
      await firstWrite;
      const copyMeta = await copyWriter.commit();
      const copied = await store.objectStore.readObject(
        conv.conversationId,
        copyMeta.objectId,
      );
      expect(Buffer.from(copied!.data).toString("utf8")).toBe("AAAA-original-frame\n");

      // Invalid pagination cursor uses dedicated INVALID_PAGINATION_CURSOR reason.
      try {
        store.listConversations({ cursor: "!!!not-a-cursor!!!" }, new Map());
        expect.unreachable("Should reject malformed cursor");
      } catch (err) {
        expect(err).toBeInstanceOf(ChatStoreError);
        expect((err as ChatStoreError).reason).toBe("INVALID_PAGINATION_CURSOR");
        expect((err as ChatStoreError).code).toBe("validation");
      }

      // Path traversal IDs rejected.
      await expect(
        store.objectStore.writeObject({
          conversationId: "../escape",
          objectType: "native-request",
          contentType: "application/json",
          data: "{}",
        }),
      ).rejects.toMatchObject({ reason: "INVALID_OBJECT_ID" });
    });

    it("executes CommitQueue SQLite commits strictly in registered commitSeq order even when async prepare completes out of order", async () => {
      const store = openDefaultStore();
      const conv = store.createConversation({ title: "Ordered Queue" });
      const turn = store.acceptTurn({
        conversationId: conv.conversationId,
        clientMessageId: "cm-queue",
        sender: USER_SENDER,
        parts: [textSegment("u1", 1, "Order test")],
      });

      const queue = new CommitQueue();
      const prepareCompleted: number[] = [];
      const commitExecuted: number[] = [];
      let currentRevision = turn.assistantMessage.revision;

      const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

      // Task 1: slowest async prepare (70ms), registered FIRST (commitSeq = 1)
      const q1 = queue.enqueue(
        turn.assistantMessage.messageId,
        async () => {
          await delay(70);
          prepareCompleted.push(1);
          return "Step 1";
        },
        text => {
          commitExecuted.push(1);
          const res = store.commitSegmentSnapshot({
            conversationId: conv.conversationId,
            messageId: turn.assistantMessage.messageId,
            expectedRevision: currentRevision,
            parts: [textSegment("s1", 1, text, "streaming")],
          });
          currentRevision = res.revision;
          return res.revision;
        },
      );

      // Task 2: fastest async prepare (10ms), registered SECOND (commitSeq = 2)
      const q2 = queue.enqueue(
        turn.assistantMessage.messageId,
        async () => {
          await delay(10);
          prepareCompleted.push(2);
          return "Step 1 + Step 2";
        },
        text => {
          commitExecuted.push(2);
          const res = store.commitSegmentSnapshot({
            conversationId: conv.conversationId,
            messageId: turn.assistantMessage.messageId,
            expectedRevision: currentRevision,
            parts: [textSegment("s1", 1, text, "streaming")],
          });
          currentRevision = res.revision;
          return res.revision;
        },
      );

      // Task 3: medium async prepare (35ms), registered THIRD (commitSeq = 3)
      const q3 = queue.enqueue(
        turn.assistantMessage.messageId,
        async () => {
          await delay(35);
          prepareCompleted.push(3);
          return "Step 1 + Step 2 + Step 3";
        },
        text => {
          commitExecuted.push(3);
          const res = store.commitSegmentSnapshot({
            conversationId: conv.conversationId,
            messageId: turn.assistantMessage.messageId,
            expectedRevision: currentRevision,
            parts: [textSegment("s1", 1, text, "completed")],
          });
          currentRevision = res.revision;
          return res.revision;
        },
      );

      // commitSeq allocated synchronously before any async prepare resolves.
      expect([q1.commitSeq, q2.commitSeq, q3.commitSeq]).toEqual([1, 2, 3]);

      const revisions = await Promise.all([q1.done, q2.done, q3.done]);
      expect(revisions).toEqual([2, 3, 4]);
      // Async prepares finished out of order (2, 3, 1), yet commits executed strictly 1, 2, 3!
      expect(prepareCompleted).toEqual([2, 3, 1]);
      expect(commitExecuted).toEqual([1, 2, 3]);

      const msg = store.getMessage(turn.assistantMessage.messageId)!;
      expect(msg.revision).toBe(4);
      expect(msg.parts[0]).toMatchObject({
        kind: "text",
        text: "Step 1 + Step 2 + Step 3",
      });
    });

    it("records write-failed on external object write failure while still committing displayable content, usage, and error", async () => {
      const store = openDefaultStore();
      const conv = store.createConversation({ title: "Write Failure" });
      const turn = store.acceptTurn({
        conversationId: conv.conversationId,
        clientMessageId: "cm-write-fail",
        sender: USER_SENDER,
        parts: [textSegment("u1", 1, "Trigger object write failure")],
      });

      const callId = "call-write-fail-1";
      store.createCallBaseline({
        callId,
        conversationId: conv.conversationId,
        workspaceId: conv.workspaceId,
        messageId: turn.assistantMessage.messageId,
        turnId: turn.turnId,
        attemptIndex: 1,
        providerId: "openai",
        offeringId: "openai-default",
        accountId: "acc-1",
        modelId: "gpt-5",
        upstreamModelId: "gpt-5",
        protocol: "openai-responses",
        bindingRevision: "b1",
        startedAt: "2026-01-01T00:00:00.000Z",
      });

      // Block `<objectsDir>/<conversationId>` with a regular file to force disk write error.
      writeFileSync(store.objectStore.conversationDir(conv.conversationId), "blocker");

      const { done } = store.commitQueue.enqueue(
        turn.assistantMessage.messageId,
        async () => {
          try {
            const meta = await store.objectStore.writeObject({
              conversationId: conv.conversationId,
              objectType: "native-response",
              contentType: "application/json",
              data: '{"ok":true}',
            });
            return {
              captureState: "complete" as const,
              responseObjectId: meta.objectId,
            };
          } catch (err) {
            expect(err).toBeInstanceOf(ChatStoreError);
            expect((err as ChatStoreError).reason).toBe("OBJECT_WRITE_FAILED");
            return {
              captureState: "write-failed" as const,
              responseObjectId: null,
            };
          }
        },
        prepared => {
          store.finalizeCall({
            callId,
            transportAttemptCount: 1,
            authRefreshCount: 0,
            responseObjectId: prepared.responseObjectId,
            objectCaptureState: prepared.captureState,
            usage: {
              tokensIn: 42,
              tokensOut: 18,
              tokensCacheRead: 0,
              tokensCacheWrite: null,
              tokensReasoning: null,
              provenance: "provider",
            },
            finishReason: "stop",
            stopReasonNormalized: "stop",
            httpStatus: 200,
            completedAt: "2026-01-01T00:00:02.000Z",
            ttftMs: 120,
            durationMs: 2000,
          });
          return store.finalizeRun({
            conversationId: conv.conversationId,
            messageId: turn.assistantMessage.messageId,
            turnId: turn.turnId,
            status: "completed",
            parts: [textSegment("a1", 1, "Displayable reply preserved")],
            completedAt: "2026-01-01T00:00:02.000Z",
          });
        },
      );

      const finalized = await done;
      expect(finalized.message.status).toBe("completed");
      expect(finalized.message.parts[0]).toMatchObject({
        kind: "text",
        text: "Displayable reply preserved",
      });
      expect(finalized.message.usageSummary).toMatchObject({
        tokensIn: 42,
        tokensOut: 18,
        tokensCacheRead: 0,
        tokensCacheWrite: null,
        tokensReasoning: null,
        provenance: "provider",
      });

      const call = store.getCallDetail(callId)!;
      expect(call.objectCaptureState).toBe("write-failed");
      expect(call.responseObjectId).toBeNull();
    });
  });

  describe("Multi-call independent finalizeCall + single finalizeRun sealing", () => {
    it("settles multiple calls independently without double-counting, preserves null vs 0, and seals the turn ONCE", () => {
      const store = openDefaultStore();
      const conv = store.createConversation({ title: "Multi-Call" });
      const turn = store.acceptTurn({
        conversationId: conv.conversationId,
        clientMessageId: "cm-multi",
        sender: USER_SENDER,
        parts: [textSegment("u1", 1, "Multi step")],
      });

      // Call 1 (with 401 refresh: 2 transports, 1 refresh, tokensOut=0, tokensCacheWrite=null)
      store.createCallBaseline({
        callId: "call-step-1",
        conversationId: conv.conversationId,
        workspaceId: conv.workspaceId,
        messageId: turn.assistantMessage.messageId,
        turnId: turn.turnId,
        stepId: "step-1",
        attemptIndex: 1,
        providerId: "anthropic",
        offeringId: "anthropic-direct",
        accountId: "acc-anth",
        modelId: "claude-sonnet-4",
        upstreamModelId: "claude-sonnet-4-20250514",
        protocol: "anthropic-messages",
        bindingRevision: "b-anth-1",
        requestObjectId: "req-obj-1",
        startedAt: "2026-01-01T00:00:00.000Z",
      });

      const call1Usage: NormalizedUsage = {
        tokensIn: 100,
        tokensOut: 0,
        tokensCacheRead: 0,
        tokensCacheWrite: null,
        tokensReasoning: null,
        provenance: "provider",
        toolUsage: {
          searches: 1,
          byTool: [{ name: "web_search", count: 1, failedCount: 0 }],
        },
      };

      const fin1 = store.finalizeCall({
        callId: "call-step-1",
        transportAttemptCount: 2,
        authRefreshCount: 1,
        responseObjectId: "res-obj-1",
        toolDetailObjectIds: ["tool-detail-1"],
        objectCaptureState: "complete",
        usage: call1Usage,
        finishReason: "tool_use",
        stopReasonNormalized: "tool-calls",
        httpStatus: 200,
        firstByteAt: "2026-01-01T00:00:00.300Z",
        firstTokenAt: "2026-01-01T00:00:00.500Z",
        completedAt: "2026-01-01T00:00:01.000Z",
        ttftMs: 500,
        durationMs: 1000,
      });
      expect(fin1.alreadyFinalized).toBe(false);

      // Idempotent re-finalize of call-step-1 MUST NOT double-count or overwrite.
      const fin1Again = store.finalizeCall({
        callId: "call-step-1",
        transportAttemptCount: 99,
        authRefreshCount: 99,
        objectCaptureState: "incomplete",
        usage: {
          tokensIn: 9999,
          tokensOut: 9999,
          tokensCacheRead: 9999,
          tokensCacheWrite: 9999,
          tokensReasoning: 9999,
          provenance: "estimated",
        },
        stopReasonNormalized: "interrupted",
        completedAt: "2026-01-01T00:09:00.000Z",
      });
      expect(fin1Again.alreadyFinalized).toBe(true);

      const savedCall1 = store.getCallDetail("call-step-1")!;
      expect(savedCall1.transportAttemptCount).toBe(2);
      expect(savedCall1.authRefreshCount).toBe(1);
      expect(savedCall1.tokensIn).toBe(100);
      expect(savedCall1.tokensOut).toBe(0);
      expect(savedCall1.tokensCacheRead).toBe(0);
      expect(savedCall1.tokensCacheWrite).toBeNull();
      expect(savedCall1.tokensReasoning).toBeNull();

      // Call 2 on the SAME assistant message
      store.createCallBaseline({
        callId: "call-step-2",
        conversationId: conv.conversationId,
        workspaceId: conv.workspaceId,
        messageId: turn.assistantMessage.messageId,
        turnId: turn.turnId,
        stepId: "step-2",
        attemptIndex: 2,
        providerId: "anthropic",
        offeringId: "anthropic-direct",
        accountId: "acc-anth",
        modelId: "claude-sonnet-4",
        upstreamModelId: "claude-sonnet-4-20250514",
        protocol: "anthropic-messages",
        bindingRevision: "b-anth-1",
        requestObjectId: "req-obj-2",
        startedAt: "2026-01-01T00:00:02.000Z",
      });
      store.finalizeCall({
        callId: "call-step-2",
        transportAttemptCount: 1,
        authRefreshCount: 0,
        responseObjectId: "res-obj-2",
        objectCaptureState: "complete",
        usage: {
          tokensIn: 50,
          tokensOut: 30,
          tokensCacheRead: 10,
          tokensCacheWrite: null,
          tokensReasoning: 12,
          provenance: "provider",
          toolUsage: {
            searches: 2,
            byTool: [{ name: "web_search", count: 2, failedCount: 1 }],
          },
        },
        finishReason: "end_turn",
        stopReasonNormalized: "stop",
        httpStatus: 200,
        completedAt: "2026-01-01T00:00:03.000Z",
        ttftMs: 250,
        durationMs: 1000,
      });

      // Wrong runId rejected before sealing.
      expect(() =>
        store.finalizeRun({
          conversationId: conv.conversationId,
          messageId: turn.assistantMessage.messageId,
          turnId: "wrong-turn-id",
          status: "completed",
          parts: [textSegment("a1", 1, "Nope")],
        }),
      ).toThrowError(ChatStoreError);

      // Finalize turn ONCE — automatically aggregates usage across both calls without double-counting!
      const sealed = store.finalizeRun({
        conversationId: conv.conversationId,
        messageId: turn.assistantMessage.messageId,
        turnId: turn.turnId,
        status: "completed",
        parts: [textSegment("a1", 1, "Final multi-call reply")],
        completedAt: "2026-01-01T00:00:03.500Z",
      });
      expect(sealed.alreadyFinalized).toBe(false);
      expect(sealed.message.usageSummary).toEqual({
        tokensIn: 150,
        tokensOut: 30,
        tokensCacheRead: 10,
        tokensCacheWrite: null,
        tokensReasoning: 12,
        provenance: "provider",
        toolUsage: {
          searches: 3,
          byTool: [{ name: "web_search", count: 3, failedCount: 1 }],
        },
      });

      const archiveRow = store.db
        .prepare(
          "SELECT archive_seq, completed_at FROM chat_messages WHERE message_id = ?",
        )
        .get(turn.assistantMessage.messageId) as {
        archive_seq: number | null;
        completed_at: string | null;
      };
      expect(archiveRow.archive_seq).toBe(2); // user message was 1, assistant message is 2
      expect(archiveRow.completed_at).toBe("2026-01-01T00:00:03.500Z");

      // Repeated finalizeRun is idempotent: returns alreadyFinalized=true without changing revision or archive_seq.
      const sealedAgain = store.finalizeRun({
        conversationId: conv.conversationId,
        messageId: turn.assistantMessage.messageId,
        turnId: turn.turnId,
        status: "failed",
        parts: [],
        completedAt: "2026-01-01T00:09:00.000Z",
      });
      expect(sealedAgain.alreadyFinalized).toBe(true);
      expect(sealedAgain.message.status).toBe("completed");
      expect(sealedAgain.message.revision).toBe(sealed.message.revision);
      expect(sealedAgain.message.completedAt).toBe("2026-01-01T00:00:03.500Z");
    });
  });

  describe("Graceful shutdown (close)", () => {
    it("stops accepting new turns immediately, drains pending commits, checkpoints WAL, closes DB, and releases lock", async () => {
      const profileRoot = path.join(tempRoot, "shutdown-profile");
      const store = SqliteConversationStore.openDefault(profileRoot);
      openStores.push(store);

      const conv = store.createConversation({ title: "Shutdown" });
      const turn = store.acceptTurn({
        conversationId: conv.conversationId,
        clientMessageId: "cm-shutdown",
        sender: USER_SENDER,
        parts: [textSegment("u1", 1, "Before close")],
      });

      // Enqueue a pending commit that takes 80ms to prepare.
      const pending = store.commitQueue.enqueue(
        turn.assistantMessage.messageId,
        async () => {
          await new Promise<void>(resolve => setTimeout(resolve, 80));
          return "Drained before close";
        },
        text =>
          store.finalizeRun({
            conversationId: conv.conversationId,
            messageId: turn.assistantMessage.messageId,
            turnId: turn.turnId,
            status: "cancelled",
            parts: [textSegment("a1", 1, text, "incomplete")],
            completedAt: "2026-01-01T00:05:00.000Z",
          }),
      );

      // Start close() while commit is still pending.
      const closingPromise = store.close();

      // New writes MUST be rejected immediately while closing.
      try {
        store.createConversation({ title: "Should fail" });
        expect.unreachable("Should reject new conversation during shutdown");
      } catch (err) {
        expect(err).toBeInstanceOf(ChatStoreError);
        expect((err as ChatStoreError).reason).toBe("STORE_CLOSING");
        expect((err as ChatStoreError).code).toBe("service-unavailable");
      }

      await closingPromise;
      await pending.done;
      expect(store.isClosed).toBe(true);

      // Idempotent second close().
      await store.close();

      // Reopen immediately succeeds (lock released!) and sees the drained commit.
      const reopened = SqliteConversationStore.openDefault(profileRoot);
      openStores.push(reopened);
      const msg = reopened.getMessage(turn.assistantMessage.messageId)!;
      expect(msg.status).toBe("cancelled");
      expect(msg.parts[0]).toMatchObject({
        kind: "text",
        text: "Drained before close",
      });
    });
  });
});
