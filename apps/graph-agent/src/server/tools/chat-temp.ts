import { existsSync, lstatSync, mkdirSync, realpathSync } from "node:fs";
import { lstat, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { isPathSameOrInside } from "./path-guard.js";
import { DEFAULT_CHAT_TEMP_QUOTA_BYTES } from "./types.js";

const VALID_CONVERSATION_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

export function isValidConversationId(conversationId: string): boolean {
  return (
    typeof conversationId === "string" && VALID_CONVERSATION_ID_RE.test(conversationId)
  );
}

export function assertValidConversationId(conversationId: string): string {
  if (!isValidConversationId(conversationId)) {
    throw new Error(
      "Invalid conversationId: must be a single segment containing only [A-Za-z0-9_-] (1..128 chars).",
    );
  }
  return conversationId;
}

function resolveCanonicalBase(dirPath: string): string {
  const resolved = path.resolve(dirPath);
  const missing: string[] = [];
  let cursor = resolved;
  while (true) {
    try {
      const real = realpathSync(cursor);
      return missing.length === 0 ? real : path.join(real, ...missing);
    } catch {
      const parent = path.dirname(cursor);
      if (parent === cursor) return resolved;
      missing.unshift(path.basename(cursor));
      cursor = parent;
    }
  }
}

export interface ChatTempCleanupResult {
  readonly removed: boolean;
  readonly error?: string;
}

export interface DirectoryQuotaCheckResult {
  readonly allowed: boolean;
  readonly currentBytes: number;
  readonly projectedBytes: number;
  readonly maxBytes: number;
}

/**
 * Recursively sums the byte size of regular files within `rootDir`.
 * Does not follow symlinks; returns 0 if `rootDir` does not yet exist.
 */
export async function measureDirectoryBytes(rootDir: string): Promise<number> {
  if (!existsSync(rootDir)) return 0;
  let total = 0;

  async function walk(dir: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") return;
      throw error;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      let stat;
      try {
        stat = await lstat(full);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT") continue;
        throw error;
      }
      if (stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) {
        await walk(full);
      } else if (stat.isFile()) {
        total += stat.size;
      }
    }
  }

  await walk(rootDir);
  return total;
}

export async function checkDirectoryWriteQuota(
  rootDir: string,
  maxTotalBytes: number,
  existingTargetBytes: number,
  proposedBytes: number,
): Promise<DirectoryQuotaCheckResult> {
  const currentBytes = await measureDirectoryBytes(rootDir);
  const projectedBytes = Math.max(0, currentBytes - existingTargetBytes) + proposedBytes;
  return {
    allowed: projectedBytes <= maxTotalBytes,
    currentBytes,
    projectedBytes,
    maxBytes: maxTotalBytes,
  };
}

/**
 * Manages lazy per-conversation `<userDataDir>/chat-temp/<conversationId>/` directories
 * with a default 32 MiB quota and deletion-coupled cleanup.
 */
export class ChatTempDirectoryManager {
  readonly chatTempRoot: string;
  readonly quotaBytes: number;

  constructor(chatTempDir: string, quotaBytes: number = DEFAULT_CHAT_TEMP_QUOTA_BYTES) {
    this.chatTempRoot = resolveCanonicalBase(chatTempDir);
    this.quotaBytes = quotaBytes;
  }

  /** Computes the canonical session temp directory path without creating it. */
  getSessionDir(conversationId: string): string {
    const safeId = assertValidConversationId(conversationId);
    const canonicalRoot = resolveCanonicalBase(this.chatTempRoot);
    const sessionDir = path.join(canonicalRoot, safeId);
    if (!isPathSameOrInside(canonicalRoot, sessionDir)) {
      throw new Error("Resolved session temp directory escapes chat-temp root.");
    }
    return sessionDir;
  }

  /** Returns true only if the session temp directory already exists on disk. */
  sessionDirExists(conversationId: string): boolean {
    const dir = this.getSessionDir(conversationId);
    return existsSync(dir);
  }

  /** Lazily creates the session temp directory on first write and verifies it is not a symlink. */
  ensureSessionDir(conversationId: string): string {
    const dir = this.getSessionDir(conversationId);
    mkdirSync(dir, { recursive: true });
    const stat = lstatSync(dir);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error("Session temporary directory must be a real directory.");
    }
    return realpathSync(dir);
  }

  /** Measures total regular file bytes currently stored in the session temp directory. */
  async getSessionUsedBytes(conversationId: string): Promise<number> {
    const dir = this.getSessionDir(conversationId);
    return measureDirectoryBytes(dir);
  }

  /**
   * Removes `<userDataDir>/chat-temp/<conversationId>/` when a conversation is deleted.
   * Never throws on missing directories or cleanup failures; callers may log `result.error`.
   */
  async cleanupSessionDir(conversationId: string): Promise<ChatTempCleanupResult> {
    if (!isValidConversationId(conversationId)) {
      return { removed: false, error: "Invalid conversationId for chat-temp cleanup." };
    }
    try {
      const canonicalRoot = resolveCanonicalBase(this.chatTempRoot);
      const dir = this.getSessionDir(conversationId);
      if (!isPathSameOrInside(canonicalRoot, dir) || dir === canonicalRoot) {
        return {
          removed: false,
          error: "Refused to clean up path outside chat-temp root.",
        };
      }
      if (!existsSync(dir)) {
        return { removed: false };
      }
      await rm(dir, { recursive: true, force: true });
      return { removed: true };
    } catch (error) {
      return {
        removed: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
}
