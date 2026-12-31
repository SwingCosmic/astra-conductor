import Database from "better-sqlite3";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { ChatStoreError } from "./ChatStoreError.js";

export const STATE_DB_SCHEMA_VERSION = 1;

export const stateSchemaV1 = `
CREATE TABLE conversations (
  conversation_id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'direct' CHECK(kind IN ('direct', 'group')),
  purpose TEXT NOT NULL DEFAULT 'discussion'
    CHECK(purpose IN ('discussion', 'work', 'temporary', 'recap', 'dream', 'review')),
  title TEXT NOT NULL DEFAULT '',
  title_source TEXT NOT NULL DEFAULT 'auto' CHECK(title_source IN ('auto', 'user')),
  member_refs_json TEXT NOT NULL DEFAULT '[]',
  goal_id TEXT,
  ephemeral INTEGER NOT NULL DEFAULT 0 CHECK(ephemeral IN (0, 1)),
  parent_conversation_id TEXT,
  workstream_id TEXT,
  idle_activation_json TEXT,
  default_selection_json TEXT,
  message_count INTEGER NOT NULL DEFAULT 0,
  last_message_seq INTEGER NOT NULL DEFAULT 0,
  last_read_seq INTEGER NOT NULL DEFAULT 0,
  last_run_status TEXT NOT NULL DEFAULT 'idle'
    CHECK(last_run_status IN ('idle', 'running', 'completed', 'failed', 'cancelled', 'incomplete')),
  last_error_json TEXT,
  last_message_preview TEXT NOT NULL DEFAULT '',
  last_message_at TEXT,
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  archived_at TEXT,
  raw_retention_state TEXT NOT NULL DEFAULT 'active'
    CHECK(raw_retention_state IN ('active', 'reclaimable', 'purged')),
  reclaim_eligible_at TEXT,
  raw_purged_at TEXT,
  raw_purge_reason TEXT
    CHECK(raw_purge_reason IN ('manual', 'quota-pressure', 'retention-expired'))
);

CREATE INDEX idx_conversations_workspace_updated
  ON conversations(workspace_id, archived_at, updated_at DESC);
CREATE INDEX idx_conversations_workspace_status
  ON conversations(workspace_id, archived_at, last_run_status, updated_at DESC);
CREATE INDEX idx_conversations_reclaimable
  ON conversations(workspace_id, raw_retention_state, archived_at ASC)
  WHERE raw_retention_state = 'reclaimable';
CREATE INDEX idx_conversations_goal
  ON conversations(goal_id) WHERE goal_id IS NOT NULL;

CREATE TABLE chat_messages (
  message_id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(conversation_id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL,
  thread_id TEXT,
  message_seq INTEGER NOT NULL,
  turn_id TEXT,
  role TEXT NOT NULL CHECK(role IN ('user', 'assistant', 'system', 'tool')),
  sender_json TEXT NOT NULL,
  client_message_id TEXT,
  reply_to_message_id TEXT,
  mentions_json TEXT NOT NULL DEFAULT '{"mentionInstanceIds":[],"mentionAll":false}',
  status TEXT NOT NULL
    CHECK(status IN ('pending', 'streaming', 'completed', 'failed', 'cancelled', 'incomplete')),
  parts_json TEXT NOT NULL DEFAULT '[]',
  display_meta_json TEXT,
  usage_summary_json TEXT,
  error_json TEXT,
  revision INTEGER NOT NULL DEFAULT 1,
  archive_seq INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT,
  UNIQUE(conversation_id, message_seq)
);

CREATE UNIQUE INDEX idx_chat_messages_client_id
  ON chat_messages(conversation_id, client_message_id)
  WHERE client_message_id IS NOT NULL;
CREATE INDEX idx_chat_messages_conv_seq
  ON chat_messages(conversation_id, message_seq);
CREATE INDEX idx_chat_messages_turn
  ON chat_messages(turn_id) WHERE turn_id IS NOT NULL;
CREATE INDEX idx_chat_messages_archive
  ON chat_messages(workspace_id, archive_seq) WHERE archive_seq IS NOT NULL;

CREATE TABLE model_call_details (
  call_id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(conversation_id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL,
  message_id TEXT NOT NULL REFERENCES chat_messages(message_id) ON DELETE CASCADE,
  turn_id TEXT,
  step_id TEXT,
  attempt_index INTEGER NOT NULL DEFAULT 1,
  transport_attempt_count INTEGER NOT NULL DEFAULT 0,
  auth_refresh_count INTEGER NOT NULL DEFAULT 0,
  provider_id TEXT NOT NULL,
  offering_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  upstream_model_id TEXT NOT NULL,
  protocol TEXT NOT NULL,
  binding_revision TEXT NOT NULL,
  prompt_snapshot_hash TEXT,
  request_meta_json TEXT,
  request_object_id TEXT,
  response_object_id TEXT,
  continuation_object_id TEXT,
  continuation_binding_fingerprint TEXT,
  tool_detail_object_ids_json TEXT NOT NULL DEFAULT '[]',
  object_capture_state TEXT NOT NULL DEFAULT 'pending'
    CHECK(object_capture_state IN ('pending', 'complete', 'incomplete', 'write-failed')),
  tokens_in INTEGER,
  tokens_out INTEGER,
  tokens_cache_read INTEGER,
  tokens_cache_write INTEGER,
  tokens_reasoning INTEGER,
  usage_provenance TEXT
    CHECK(usage_provenance IN ('provider', 'partial', 'estimated', 'unavailable')),
  usage_raw_json TEXT,
  tool_usage_json TEXT,
  finish_reason TEXT,
  stop_reason_normalized TEXT,
  http_status INTEGER,
  error_json TEXT,
  started_at TEXT NOT NULL,
  first_byte_at TEXT,
  first_token_at TEXT,
  completed_at TEXT,
  ttft_ms INTEGER,
  duration_ms INTEGER,
  revision INTEGER NOT NULL DEFAULT 1
);

CREATE INDEX idx_model_call_details_message
  ON model_call_details(message_id, attempt_index);
CREATE INDEX idx_model_call_details_conv_started
  ON model_call_details(conversation_id, started_at DESC);
CREATE INDEX idx_model_call_details_account_started
  ON model_call_details(account_id, started_at DESC);
CREATE INDEX idx_model_call_details_continuation
  ON model_call_details(conversation_id, continuation_binding_fingerprint, completed_at DESC)
  WHERE continuation_object_id IS NOT NULL;
`;

const migrations = [stateSchemaV1] as const;

export function resolveSqliteNativeBinding(nativeBinding?: string): string | undefined {
  return (
    nativeBinding ??
    (process.versions.electron
      ? fileURLToPath(
          new URL("../../../../lib/better-sqlite3/better_sqlite3.node", import.meta.url),
        )
      : undefined)
  );
}

/**
 * Opens `<userDataDir>/state.sqlite3` with WAL mode, foreign keys, busy_timeout = 5000,
 * and independent `schema_migrations` starting at v1.
 */
export function openChatStateDatabase(
  dbPath: string,
  nativeBinding?: string,
): Database.Database {
  let db: Database.Database;
  try {
    db = new Database(dbPath, {
      nativeBinding: resolveSqliteNativeBinding(nativeBinding),
    });
  } catch (error) {
    throw new ChatStoreError(
      "DATA_DIRECTORY_UNAVAILABLE",
      `无法打开聊天状态数据库：${dbPath}`,
      { cause: error },
    );
  }

  try {
    db.pragma("foreign_keys = ON");
    db.pragma("journal_mode = WAL");
    db.pragma("busy_timeout = 5000");

    db.transaction(() => {
      db.exec(
        "CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY, checksum TEXT NOT NULL, applied_at TEXT NOT NULL)",
      );
      const applied = db
        .prepare("SELECT version, checksum FROM schema_migrations ORDER BY version")
        .all() as { version: number; checksum: string }[];

      if (
        applied.length > migrations.length ||
        applied.some((row, index) => row.version !== index + 1)
      ) {
        throw new ChatStoreError(
          "SCHEMA_INCOMPATIBLE",
          "用户数据目录的 state.sqlite3 版本不兼容",
        );
      }

      migrations.forEach((sql, index) => {
        const checksum = createHash("sha256").update(sql).digest("hex");
        const existing = applied[index];
        if (existing) {
          if (existing.checksum !== checksum) {
            throw new ChatStoreError(
              "SCHEMA_INCOMPATIBLE",
              `用户数据目录的 state.sqlite3 v${index + 1} 结构校验失败`,
            );
          }
          return;
        }
        db.exec(sql);
        db.prepare(
          "INSERT INTO schema_migrations(version, checksum, applied_at) VALUES (?, ?, ?)",
        ).run(index + 1, checksum, new Date().toISOString());
      });
    })();

    return db;
  } catch (error) {
    try {
      db.close();
    } catch {
      // Ignore secondary close error on failed initialization.
    }
    if (error instanceof ChatStoreError) throw error;
    throw new ChatStoreError(
      "DATA_DIRECTORY_UNAVAILABLE",
      `初始化聊天状态数据库失败：${dbPath}`,
      { cause: error },
    );
  }
}
