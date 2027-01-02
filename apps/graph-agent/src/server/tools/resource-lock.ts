import { toCanonicalPathKey } from "./path-guard.js";

export type ResourceLockMode = "read" | "write";

export interface ResourceLockHandle {
  readonly key: string;
  readonly mode: ResourceLockMode;
  release(): void;
}

export class ResourceLockAbortedError extends Error {
  constructor() {
    super("Resource lock acquisition was cancelled.");
    this.name = "ResourceLockAbortedError";
  }
}

interface LockWaiter {
  readonly mode: ResourceLockMode;
  readonly grant: () => void;
  readonly cancel: (error: Error) => void;
  cancelled: boolean;
}

interface LockEntry {
  activeReaders: number;
  activeWriter: boolean;
  readonly queue: LockWaiter[];
}

/**
 * Per-canonical-path reader/writer lock manager.
 * - Multiple reads on the same canonical realPath run in parallel.
 * - Writes on the same canonical realPath are exclusive and serialized.
 * - Queued writers block subsequent readers on the same key to prevent starvation.
 * - Distinct canonical paths never block each other.
 */
export class FileResourceLockManager {
  private readonly entries = new Map<string, LockEntry>();

  acquire(
    canonicalPath: string,
    mode: ResourceLockMode,
    signal?: AbortSignal,
  ): Promise<ResourceLockHandle> {
    if (signal?.aborted) {
      return Promise.reject(new ResourceLockAbortedError());
    }

    const key = toCanonicalPathKey(canonicalPath);
    let entry = this.entries.get(key);
    if (!entry) {
      entry = { activeReaders: 0, activeWriter: false, queue: [] };
      this.entries.set(key, entry);
    }

    const canGrantImmediately =
      mode === "read"
        ? !entry.activeWriter && entry.queue.length === 0
        : !entry.activeWriter && entry.activeReaders === 0 && entry.queue.length === 0;

    if (canGrantImmediately) {
      if (mode === "read") {
        entry.activeReaders += 1;
      } else {
        entry.activeWriter = true;
      }
      return Promise.resolve(this.createHandle(key, mode));
    }

    return new Promise<ResourceLockHandle>((resolve, reject) => {
      const targetEntry = entry;
      const waiter: LockWaiter = {
        mode,
        cancelled: false,
        grant: () => {
          cleanupAbort();
          resolve(this.createHandle(key, mode));
        },
        cancel: (error: Error) => {
          cleanupAbort();
          reject(error);
        },
      };

      const onAbort = () => {
        if (waiter.cancelled) return;
        waiter.cancelled = true;
        const idx = targetEntry.queue.indexOf(waiter);
        if (idx !== -1) {
          targetEntry.queue.splice(idx, 1);
        }
        waiter.cancel(new ResourceLockAbortedError());
        this.drainQueue(key);
      };

      const cleanupAbort = () => {
        signal?.removeEventListener("abort", onAbort);
      };

      signal?.addEventListener("abort", onAbort, { once: true });
      targetEntry.queue.push(waiter);
    });
  }

  async withLock<T>(
    canonicalPath: string,
    mode: ResourceLockMode,
    fn: () => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    const handle = await this.acquire(canonicalPath, mode, signal);
    try {
      return await fn();
    } finally {
      handle.release();
    }
  }

  /** Diagnostic helper returning currently active lock count (optionally for a specific path). */
  getActiveCount(canonicalPath?: string): number {
    if (canonicalPath !== undefined) {
      const entry = this.entries.get(toCanonicalPathKey(canonicalPath));
      if (!entry) return 0;
      return entry.activeReaders + (entry.activeWriter ? 1 : 0);
    }
    let total = 0;
    for (const entry of this.entries.values()) {
      total += entry.activeReaders + (entry.activeWriter ? 1 : 0);
    }
    return total;
  }

  private createHandle(key: string, mode: ResourceLockMode): ResourceLockHandle {
    let released = false;
    return {
      key,
      mode,
      release: () => {
        if (released) return;
        released = true;
        const entry = this.entries.get(key);
        if (!entry) return;
        if (mode === "read") {
          entry.activeReaders = Math.max(0, entry.activeReaders - 1);
        } else {
          entry.activeWriter = false;
        }
        this.drainQueue(key);
      },
    };
  }

  private drainQueue(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;

    while (entry.queue.length > 0) {
      const head = entry.queue[0];
      if (!head) break;
      if (head.cancelled) {
        entry.queue.shift();
        continue;
      }

      if (head.mode === "write") {
        if (entry.activeWriter || entry.activeReaders > 0) break;
        entry.queue.shift();
        entry.activeWriter = true;
        head.grant();
        break;
      }

      // Read waiter: can proceed if no writer is currently active.
      if (entry.activeWriter) break;
      entry.queue.shift();
      entry.activeReaders += 1;
      head.grant();
    }

    if (entry.activeReaders === 0 && !entry.activeWriter && entry.queue.length === 0) {
      this.entries.delete(key);
    }
  }
}
