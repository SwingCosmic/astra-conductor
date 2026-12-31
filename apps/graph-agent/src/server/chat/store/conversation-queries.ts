import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import {
  DEFAULT_CHAT_WORKSPACE_ID,
  type ActiveRunSummary,
  type ConversationActorRef,
  type ConversationKind,
  type ConversationListItem,
  type ConversationListPage,
  type ConversationPurpose,
  type ConversationTitleSource,
  type MessageStatus,
} from "@astra-conductor/contract/graph-agent";
import type { CreateConversationInput, ListConversationsQuery } from "../ports.js";
import { ChatStoreError } from "./ChatStoreError.js";
import { normalizeLimit, projectConversationRow } from "./row-mappers.js";
import type { ConversationRow } from "./row-types.js";

const DEFAULT_DIRECT_MEMBERS: ConversationActorRef[] = [
  { kind: "user", userId: "local-user" },
  { kind: "agent", instanceId: "default-assistant" },
];

interface ConversationCursor {
  updatedAt: string;
  conversationId: string;
}

function encodeCursor(cursor: ConversationCursor): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

function decodeCursor(raw: string): ConversationCursor {
  try {
    const parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as unknown;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      typeof (parsed as ConversationCursor).updatedAt !== "string" ||
      typeof (parsed as ConversationCursor).conversationId !== "string"
    ) {
      throw new Error("Invalid cursor shape");
    }
    return parsed as ConversationCursor;
  } catch (error) {
    throw new ChatStoreError("INVALID_PAGINATION_CURSOR", "无效的会话分页游标", {
      cause: error,
    });
  }
}

export function findActiveRunInDb(
  db: Database.Database,
  conversationId: string,
): ActiveRunSummary | null {
  const row = db
    .prepare(
      `SELECT message_id, turn_id, status
       FROM chat_messages
       WHERE conversation_id = ? AND role = 'assistant' AND status IN ('pending', 'streaming')
       ORDER BY message_seq DESC
       LIMIT 1`,
    )
    .get(conversationId) as
    | { message_id: string; turn_id: string | null; status: MessageStatus }
    | undefined;
  if (!row || !row.turn_id) return null;
  return { runId: row.turn_id, messageId: row.message_id, status: row.status };
}

function projectWithActiveRuns(
  db: Database.Database,
  row: ConversationRow,
  activeRuns?: ReadonlyMap<string, string>,
): ConversationListItem {
  const hubRunId = activeRuns?.get(row.conversation_id);
  const isRunning = hubRunId !== undefined || row.last_run_status === "running";
  const activeRunId = isRunning
    ? (hubRunId ?? findActiveRunInDb(db, row.conversation_id)?.runId)
    : undefined;
  return projectConversationRow(row, activeRunId, isRunning);
}

export function createConversationTx(
  db: Database.Database,
  input: CreateConversationInput = {},
): ConversationListItem {
  const conversationId = input.conversationId ?? randomUUID();
  const workspaceId = input.workspaceId ?? DEFAULT_CHAT_WORKSPACE_ID;
  const kind: ConversationKind = input.kind ?? "direct";
  const purpose: ConversationPurpose = input.purpose ?? "discussion";
  const title = input.title?.trim() ?? "";
  const titleSource: ConversationTitleSource =
    input.titleSource ?? (title ? "user" : "auto");
  const defaultSelectionJson = input.defaultSelection
    ? JSON.stringify(input.defaultSelection)
    : null;
  const nowIso = input.nowIso ?? new Date().toISOString();

  const row = db.transaction(() => {
    db.prepare(
      `INSERT INTO conversations (
        conversation_id, workspace_id, kind, purpose, title, title_source,
        member_refs_json, default_selection_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      conversationId,
      workspaceId,
      kind,
      purpose,
      title,
      titleSource,
      JSON.stringify(DEFAULT_DIRECT_MEMBERS),
      defaultSelectionJson,
      nowIso,
      nowIso,
    );

    return db
      .prepare("SELECT * FROM conversations WHERE conversation_id = ?")
      .get(conversationId) as ConversationRow;
  })();

  return projectWithActiveRuns(db, row);
}

export function getConversationItem(
  db: Database.Database,
  conversationId: string,
  activeRuns?: ReadonlyMap<string, string>,
): ConversationListItem | null {
  const row = db
    .prepare("SELECT * FROM conversations WHERE conversation_id = ?")
    .get(conversationId) as ConversationRow | undefined;
  return row ? projectWithActiveRuns(db, row, activeRuns) : null;
}

function buildConversationListWhere(query: ListConversationsQuery): {
  sql: string;
  params: unknown[];
} {
  const workspaceId = query.workspaceId ?? DEFAULT_CHAT_WORKSPACE_ID;
  const archived = query.archived ?? "false";
  const cursor = query.cursor ? decodeCursor(query.cursor) : null;

  const conditions: string[] = ["workspace_id = ?"];
  const params: unknown[] = [workspaceId];

  if (archived === "false") {
    conditions.push("archived_at IS NULL");
  } else if (archived === "true") {
    conditions.push("archived_at IS NOT NULL");
  }

  if (cursor) {
    conditions.push("(updated_at < ? OR (updated_at = ? AND conversation_id < ?))");
    params.push(cursor.updatedAt, cursor.updatedAt, cursor.conversationId);
  }

  return {
    sql: `SELECT * FROM conversations WHERE ${conditions.join(" AND ")} ORDER BY updated_at DESC, conversation_id DESC`,
    params,
  };
}

function paginateRows(
  rows: ReadonlyArray<{ row: ConversationRow; item: ConversationListItem }>,
  limit: number,
): ConversationListPage {
  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const lastRow = page[page.length - 1]?.row;
  return {
    items: page.map(entry => entry.item),
    nextCursor:
      hasMore && lastRow
        ? encodeCursor({
            updatedAt: lastRow.updated_at,
            conversationId: lastRow.conversation_id,
          })
        : null,
  };
}

export function listConversationsPage(
  db: Database.Database,
  query: ListConversationsQuery,
  activeRuns: ReadonlyMap<string, string>,
): ConversationListPage {
  const limit = normalizeLimit(query.limit);
  const { sql, params } = buildConversationListWhere(query);

  if (!query.status) {
    const rows = db
      .prepare(`${sql} LIMIT ?`)
      .all(...params, limit + 1) as ConversationRow[];
    return paginateRows(
      rows.map(row => ({ row, item: projectWithActiveRuns(db, row, activeRuns) })),
      limit,
    );
  }

  const allRows = db.prepare(sql).all(...params) as ConversationRow[];
  const matched: Array<{ row: ConversationRow; item: ConversationListItem }> = [];
  for (const row of allRows) {
    const item = projectWithActiveRuns(db, row, activeRuns);
    if (item.activityStatus === query.status) {
      matched.push({ row, item });
      if (matched.length > limit) break;
    }
  }
  return paginateRows(matched, limit);
}
