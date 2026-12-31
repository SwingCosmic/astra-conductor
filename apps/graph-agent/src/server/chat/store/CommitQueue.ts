import type { ICommitQueue } from "../ports.js";

interface PendingSlot<TPrepared = unknown, TResult = unknown> {
  readonly commitSeq: number;
  settled: boolean;
  prepared?: TPrepared;
  prepareError?: unknown;
  hasPrepareError: boolean;
  readonly commit: (prepared: TPrepared) => TResult;
  readonly resolve: (value: TResult) => void;
  readonly reject: (reason?: unknown) => void;
}

interface ScopeQueueState {
  lastSeq: number;
  nextCommitSeq: number;
  readonly pending: Map<number, PendingSlot<unknown, unknown>>;
  readonly drainWaiters: Array<() => void>;
}

/**
 * Per-scope (messageId / conversationId) ordered commit queue (§4.5).
 * Synchronously allocates monotonic `commitSeq` before async `prepare()`, then executes
 * synchronous SQLite `commit()` strictly in `commitSeq` order.
 */
export class CommitQueue implements ICommitQueue {
  private readonly queues = new Map<string, ScopeQueueState>();
  private readonly globalDrainWaiters: Array<() => void> = [];

  private getOrCreate(scopeKey: string): ScopeQueueState {
    let state = this.queues.get(scopeKey);
    if (!state) {
      state = {
        lastSeq: 0,
        nextCommitSeq: 1,
        pending: new Map(),
        drainWaiters: [],
      };
      this.queues.set(scopeKey, state);
    }
    return state;
  }

  enqueue<TPrepared, TResult = void>(
    scopeKey: string,
    prepare: () => Promise<TPrepared>,
    commit: (prepared: TPrepared) => TResult,
  ): { commitSeq: number; done: Promise<TResult> } {
    const state = this.getOrCreate(scopeKey);
    const commitSeq = ++state.lastSeq;

    let resolveOuter!: (value: TResult) => void;
    let rejectOuter!: (reason?: unknown) => void;
    const done = new Promise<TResult>((resolve, reject) => {
      resolveOuter = resolve;
      rejectOuter = reject;
    });

    const slot: PendingSlot<TPrepared, TResult> = {
      commitSeq,
      settled: false,
      hasPrepareError: false,
      commit,
      resolve: resolveOuter,
      reject: rejectOuter,
    };
    state.pending.set(commitSeq, slot as PendingSlot<unknown, unknown>);

    let preparePromise: Promise<TPrepared>;
    try {
      preparePromise = Promise.resolve(prepare());
    } catch (error) {
      preparePromise = Promise.reject(error);
    }

    preparePromise.then(
      prepared => {
        slot.prepared = prepared;
        slot.settled = true;
        this.flush(state);
      },
      error => {
        slot.prepareError = error;
        slot.hasPrepareError = true;
        slot.settled = true;
        this.flush(state);
      },
    );

    return { commitSeq, done };
  }

  private flush(state: ScopeQueueState): void {
    while (true) {
      const slot = state.pending.get(state.nextCommitSeq);
      if (!slot || !slot.settled) break;

      state.pending.delete(state.nextCommitSeq);
      state.nextCommitSeq++;

      if (slot.hasPrepareError) {
        slot.reject(slot.prepareError);
      } else {
        try {
          slot.resolve(slot.commit(slot.prepared));
        } catch (error) {
          slot.reject(error);
        }
      }
    }

    if (state.pending.size === 0) {
      const waiters = state.drainWaiters.splice(0);
      for (const resolve of waiters) resolve();
      this.notifyGlobalDrainIfIdle();
    }
  }

  private totalPendingCount(): number {
    let count = 0;
    for (const state of this.queues.values()) {
      count += state.pending.size;
    }
    return count;
  }

  private notifyGlobalDrainIfIdle(): void {
    if (this.totalPendingCount() === 0 && this.globalDrainWaiters.length > 0) {
      const waiters = this.globalDrainWaiters.splice(0);
      for (const resolve of waiters) resolve();
    }
  }

  pendingCount(scopeKey?: string): number {
    if (scopeKey !== undefined) {
      return this.queues.get(scopeKey)?.pending.size ?? 0;
    }
    return this.totalPendingCount();
  }

  private async waitDrain(
    scopeKey: string | undefined,
    timeoutMs?: number,
  ): Promise<boolean> {
    if (this.pendingCount(scopeKey) === 0) return true;

    const waitForDrain = new Promise<boolean>(resolve => {
      if (scopeKey !== undefined) {
        const state = this.queues.get(scopeKey);
        if (!state || state.pending.size === 0) {
          resolve(true);
          return;
        }
        state.drainWaiters.push(() => resolve(true));
      } else {
        if (this.totalPendingCount() === 0) {
          resolve(true);
          return;
        }
        this.globalDrainWaiters.push(() => resolve(true));
      }
    });

    if (timeoutMs === undefined) return waitForDrain;

    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        waitForDrain,
        new Promise<boolean>(resolve => {
          timer = setTimeout(() => resolve(false), Math.max(0, timeoutMs));
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  async drain(scopeKey: string, timeoutMs?: number): Promise<void> {
    await this.waitDrain(scopeKey, timeoutMs);
  }

  async drainAll(timeoutMs?: number): Promise<void> {
    await this.waitDrain(undefined, timeoutMs);
  }

  async drainAllWithStatus(timeoutMs?: number): Promise<boolean> {
    return this.waitDrain(undefined, timeoutMs);
  }
}
