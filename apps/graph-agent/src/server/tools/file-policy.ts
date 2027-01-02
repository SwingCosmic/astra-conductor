import { existsSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { isPathSameOrInside, toCanonicalPathKey } from "./path-guard.js";
import {
  DEFAULT_CHAT_TEMP_QUOTA_BYTES,
  type AttachedFileRef,
  type FileAccessDecision,
  type FileAccessIntent,
  type IFileAccessPolicy,
  type NormalizedPathTarget,
  type VirtualDirectoryEntry,
  type WriteQuotaScope,
} from "./types.js";

export const CHAT_TEMP_DIRECTORY_ID = "chat-temp";
export const ATTACHMENTS_DIRECTORY_ID = "attachments";

function resolveCanonicalDir(dirPath: string): string {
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

function toPosixRelative(baseDir: string, targetPath: string): string {
  const rel = path.relative(baseDir, targetPath);
  if (!rel || rel === ".") return ".";
  return rel.split(path.sep).join("/");
}

function compareAscii(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

export interface ChatRestrictedFilePolicyOptions {
  /** Session-scoped `<userDataDir>/chat-temp/<conversationId>/` directory. */
  readonly agentTempDir: string;
  /** Maximum total bytes allowed in `agentTempDir`. Defaults to 32 MiB. */
  readonly quotaBytes?: number;
  /** Registered read-only user-uploaded attachments (shared with files_read and future media_view). */
  readonly attachedFileRefs?: readonly AttachedFileRef[];
  /** Additional host paths that must never be echoed in sanitized error output. */
  readonly redactedRoots?: readonly string[];
}

interface IndexedAttachment {
  readonly ref: AttachedFileRef;
  readonly canonicalKey: string;
  readonly realPath: string;
}

/**
 * Security policy for restricted Chat mode:
 * 1. Allows list/read/write strictly inside the session's `agentTempDir` (32 MiB quota),
 *    blocking `..` traversal and symlink escapes with PERMISSION_REQUIRED.
 * 2. Allows read-only access to registered `attachedFileRefs` (shared by files_read & media_view);
 *    denies writes to attachments with PERMISSION_REQUIRED.
 * 3. Denies all other paths without leaking host absolute root paths.
 */
export class ChatRestrictedFilePolicy implements IFileAccessPolicy {
  readonly policyId = "chat-restricted" as const;

  readonly agentTempDir: string;
  readonly quotaBytes: number;
  private readonly attachmentsByKey = new Map<string, IndexedAttachment>();
  private readonly attachmentsByRefId = new Map<string, IndexedAttachment>();
  private readonly attachmentsByDisplayName = new Map<string, IndexedAttachment | null>();
  private readonly attachmentList: readonly IndexedAttachment[];
  private readonly redactedRoots: readonly string[];

  constructor(options: ChatRestrictedFilePolicyOptions) {
    this.agentTempDir = resolveCanonicalDir(options.agentTempDir);
    this.quotaBytes = options.quotaBytes ?? DEFAULT_CHAT_TEMP_QUOTA_BYTES;

    const indexed: IndexedAttachment[] = [];
    for (const ref of options.attachedFileRefs ?? []) {
      const realPath = resolveCanonicalDir(ref.absolutePath);
      const canonicalKey = toCanonicalPathKey(realPath);
      const entry: IndexedAttachment = { ref, canonicalKey, realPath };
      indexed.push(entry);
      this.attachmentsByKey.set(canonicalKey, entry);
      this.attachmentsByRefId.set(ref.refId, entry);
      if (ref.displayName) {
        if (this.attachmentsByDisplayName.has(ref.displayName)) {
          // Mark ambiguous display names as null so only unambiguous matches resolve by displayName.
          this.attachmentsByDisplayName.set(ref.displayName, null);
        } else {
          this.attachmentsByDisplayName.set(ref.displayName, entry);
        }
      }
    }
    this.attachmentList = indexed;

    const roots = new Set<string>([
      this.agentTempDir,
      path.resolve(options.agentTempDir),
      path.dirname(this.agentTempDir),
      path.dirname(path.dirname(this.agentTempDir)),
    ]);
    for (const extra of options.redactedRoots ?? []) {
      if (extra) {
        roots.add(path.resolve(extra));
        roots.add(resolveCanonicalDir(extra));
      }
    }
    for (const item of indexed) {
      roots.add(path.dirname(item.realPath));
      roots.add(item.realPath);
    }
    // Sort longest first so more specific prefixes are redacted before shorter ancestors.
    this.redactedRoots = [...roots].sort((a, b) => b.length - a.length);
  }

  /** Returns the registered read-only attachment references (shared with files_read and media_view). */
  getAttachedFileRefs(): readonly AttachedFileRef[] {
    return this.attachmentList.map(item => item.ref);
  }

  resolveBaseDirectory(directoryId?: string): string | undefined {
    if (!directoryId || directoryId === CHAT_TEMP_DIRECTORY_ID) {
      return this.agentTempDir;
    }
    return undefined;
  }

  resolveAttachmentRef(
    directoryId: string | undefined,
    rawPath: string,
  ): AttachedFileRef | undefined {
    if (directoryId === ATTACHMENTS_DIRECTORY_ID) {
      const normalized = rawPath.replace(/\\/g, "/").replace(/^\.\//, "");
      const byId = this.attachmentsByRefId.get(normalized);
      if (byId) return byId.ref;
      const byName = this.attachmentsByDisplayName.get(normalized);
      if (byName) return byName.ref;
      return undefined;
    }
    return undefined;
  }

  listVirtualEntries(directoryId: string): readonly VirtualDirectoryEntry[] | undefined {
    if (directoryId !== ATTACHMENTS_DIRECTORY_ID) return undefined;
    return this.attachmentList
      .map(item => {
        let sizeBytes = item.ref.byteLength;
        if (sizeBytes === undefined) {
          try {
            const st = statSync(item.realPath);
            if (st.isFile()) sizeBytes = st.size;
          } catch {
            // Omit sizeBytes when unreadable.
          }
        }
        return {
          directoryId: ATTACHMENTS_DIRECTORY_ID,
          relativePath: item.ref.refId,
          kind: "file" as const,
          ...(sizeBytes !== undefined ? { sizeBytes } : {}),
        };
      })
      .sort((a, b) => compareAscii(a.relativePath, b.relativePath));
  }

  getWriteQuotaRoot(target: NormalizedPathTarget): WriteQuotaScope | undefined {
    if (isPathSameOrInside(this.agentTempDir, target.realPath)) {
      return {
        rootRealPath: this.agentTempDir,
        maxTotalBytes: this.quotaBytes,
      };
    }
    return undefined;
  }

  isUninitializedAllowedDirectory(target: NormalizedPathTarget): boolean {
    return (
      toCanonicalPathKey(target.realPath) === toCanonicalPathKey(this.agentTempDir) &&
      !existsSync(this.agentTempDir)
    );
  }

  authorize(target: NormalizedPathTarget, intent: FileAccessIntent): FileAccessDecision {
    // 1. Registered attachments are strictly read-only.
    const attachmentHit = this.attachmentsByKey.get(toCanonicalPathKey(target.realPath));
    if (attachmentHit) {
      if (intent === "read") {
        return {
          decision: "allow",
          displayLocation: {
            directoryId: ATTACHMENTS_DIRECTORY_ID,
            relativePath: attachmentHit.ref.refId,
          },
        };
      }
      return {
        decision: "deny",
        reason:
          "Registered attachments are read-only and cannot be modified or listed as directories.",
      };
    }

    // Reject unknown directoryIds explicitly.
    if (
      target.directoryId !== undefined &&
      target.directoryId !== CHAT_TEMP_DIRECTORY_ID &&
      target.directoryId !== ATTACHMENTS_DIRECTORY_ID
    ) {
      return {
        decision: "deny",
        reason: `Directory scope '${target.directoryId}' is not permitted in restricted chat mode.`,
      };
    }

    // If explicitly targeting attachments scope without matching a registered ref, deny.
    if (target.directoryId === ATTACHMENTS_DIRECTORY_ID) {
      return {
        decision: "deny",
        reason: "Target is not a registered read-only attachment in this conversation.",
      };
    }

    // 2. Session agentTempDir allows list, read, and write strictly inside canonical realPath.
    if (isPathSameOrInside(this.agentTempDir, target.realPath)) {
      // Also guard against resolvedPath escaping even if symlink points back, or vice versa:
      // target.realPath is authoritative for actual disk location; for writes reject symlinks.
      if (intent === "write" && target.features.hasSymlinkOrReparsePoint) {
        // Only deny if the symlink is inside agentTempDir (not an OS temp ancestor like /var -> /private/var).
        if (!isPathSameOrInside(this.agentTempDir, target.resolvedPath)) {
          return {
            decision: "deny",
            reason: "Path resolves outside the allowed session temporary directory.",
          };
        }
      }
      return {
        decision: "allow",
        displayLocation: {
          directoryId: CHAT_TEMP_DIRECTORY_ID,
          relativePath: toPosixRelative(this.agentTempDir, target.realPath),
        },
      };
    }

    // 3. Everything else is denied without leaking host paths.
    return {
      decision: "deny",
      reason:
        "Access denied: in restricted chat mode, only the session temporary directory (chat-temp) and registered read-only attachments are accessible.",
    };
  }

  sanitizeText(text: string): string {
    let result = text;
    for (const root of this.redactedRoots) {
      if (!root || root.length < 2) continue;
      if (process.platform === "win32") {
        const escaped = root.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        result = result.replace(new RegExp(escaped, "gi"), "<redacted-path>");
        const forward = root.replace(/\\/g, "/");
        if (forward !== root) {
          const escapedForward = forward.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          result = result.replace(new RegExp(escapedForward, "gi"), "<redacted-path>");
        }
      } else {
        result = result.split(root).join("<redacted-path>");
      }
    }
    return result;
  }
}
