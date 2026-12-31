export type WatchdogTimeoutKind =
  | "raw-byte-stall"
  | "first-content-stall"
  | "total-call-duration";

export interface WatchdogConfig {
  /** Resets on every raw upstream byte chunk. Default: 180s. */
  rawByteStallMs?: number;
  /** One-shot timer; permanently disarmed on first meaningful text/reasoning/tool delta. Default: 120s. */
  firstContentStallMs?: number;
  /** Hard cap for a single call attempt; never resets. Default: 30m. */
  totalCallDurationMs?: number;
}

export const DEFAULT_WATCHDOG_CONFIG: Required<WatchdogConfig> = {
  rawByteStallMs: 180_000,
  firstContentStallMs: 120_000,
  totalCallDurationMs: 30 * 60_000,
};

export class WatchdogTimeoutError extends Error {
  readonly kind: WatchdogTimeoutKind;
  readonly timeoutMs: number;

  constructor(kind: WatchdogTimeoutKind, timeoutMs: number) {
    super(formatWatchdogMessage(kind, timeoutMs));
    this.name = "WatchdogTimeoutError";
    this.kind = kind;
    this.timeoutMs = timeoutMs;
  }
}

function formatWatchdogMessage(kind: WatchdogTimeoutKind, timeoutMs: number): string {
  switch (kind) {
    case "raw-byte-stall":
      return `上游响应字节流停滞超过 ${timeoutMs}ms`;
    case "first-content-stall":
      return `上游响应首个有效内容停滞超过 ${timeoutMs}ms`;
    case "total-call-duration":
      return `单次模型调用总时长超过上限 ${timeoutMs}ms`;
  }
}

export interface StreamWatchdogs {
  /** Call when any non-empty raw byte chunk arrives from upstream. Resets raw-byte stall timer. */
  notifyRawBytes(byteLength: number): void;
  /**
   * Call when the first meaningful text, reasoning, or tool delta arrives.
   * Permanently disarms the one-shot first-content stall timer.
   * Heartbeats and empty frames MUST NOT call this method.
   */
  notifyMeaningfulContent(): void;
  /** Clear all timers. Idempotent. */
  dispose(): void;
  /** Whether a watchdog timer has fired. */
  readonly triggered: WatchdogTimeoutError | null;
  /** Whether first meaningful content has been observed. */
  readonly firstContentReceived: boolean;
}

export interface CreateStreamWatchdogsOptions {
  config?: WatchdogConfig;
  onTimeout: (error: WatchdogTimeoutError) => void;
}

/**
 * Three independent configurable watchdogs for a single upstream model call (§4.3):
 * 1. Raw byte stall (default 180s): resets on every raw upstream byte chunk.
 * 2. First-content stall (default 120s): one-shot, permanently disarmed on first meaningful
 *    text/reasoning/tool delta; ignores heartbeats and empty frames.
 * 3. Total call duration cap (default 30m): never resets, cleared only on dispose/fire.
 */
export function createStreamWatchdogs(
  options: CreateStreamWatchdogsOptions,
): StreamWatchdogs {
  const rawByteStallMs =
    options.config?.rawByteStallMs ?? DEFAULT_WATCHDOG_CONFIG.rawByteStallMs;
  const firstContentStallMs =
    options.config?.firstContentStallMs ?? DEFAULT_WATCHDOG_CONFIG.firstContentStallMs;
  const totalCallDurationMs =
    options.config?.totalCallDurationMs ?? DEFAULT_WATCHDOG_CONFIG.totalCallDurationMs;

  let rawByteTimer: ReturnType<typeof setTimeout> | null = null;
  let firstContentTimer: ReturnType<typeof setTimeout> | null = null;
  let totalDurationTimer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;
  let firstContentReceived = false;
  let triggered: WatchdogTimeoutError | null = null;

  const clearAll = () => {
    if (rawByteTimer !== null) {
      clearTimeout(rawByteTimer);
      rawByteTimer = null;
    }
    if (firstContentTimer !== null) {
      clearTimeout(firstContentTimer);
      firstContentTimer = null;
    }
    if (totalDurationTimer !== null) {
      clearTimeout(totalDurationTimer);
      totalDurationTimer = null;
    }
  };

  const fire = (kind: WatchdogTimeoutKind, timeoutMs: number) => {
    if (disposed || triggered !== null) return;
    triggered = new WatchdogTimeoutError(kind, timeoutMs);
    disposed = true;
    clearAll();
    options.onTimeout(triggered);
  };

  const armRawByteTimer = () => {
    if (disposed || rawByteStallMs <= 0 || !Number.isFinite(rawByteStallMs)) return;
    if (rawByteTimer !== null) {
      clearTimeout(rawByteTimer);
    }
    rawByteTimer = setTimeout(
      () => fire("raw-byte-stall", rawByteStallMs),
      rawByteStallMs,
    );
    if (typeof rawByteTimer === "object" && "unref" in rawByteTimer) {
      rawByteTimer.unref();
    }
  };

  const armFirstContentTimer = () => {
    if (
      disposed ||
      firstContentReceived ||
      firstContentStallMs <= 0 ||
      !Number.isFinite(firstContentStallMs)
    ) {
      return;
    }
    firstContentTimer = setTimeout(
      () => fire("first-content-stall", firstContentStallMs),
      firstContentStallMs,
    );
    if (typeof firstContentTimer === "object" && "unref" in firstContentTimer) {
      firstContentTimer.unref();
    }
  };

  const armTotalDurationTimer = () => {
    if (disposed || totalCallDurationMs <= 0 || !Number.isFinite(totalCallDurationMs))
      return;
    totalDurationTimer = setTimeout(
      () => fire("total-call-duration", totalCallDurationMs),
      totalCallDurationMs,
    );
    if (typeof totalDurationTimer === "object" && "unref" in totalDurationTimer) {
      totalDurationTimer.unref();
    }
  };

  armRawByteTimer();
  armFirstContentTimer();
  armTotalDurationTimer();

  return {
    notifyRawBytes(byteLength: number) {
      if (disposed || byteLength <= 0) return;
      armRawByteTimer();
    },
    notifyMeaningfulContent() {
      if (firstContentReceived) return;
      firstContentReceived = true;
      if (firstContentTimer !== null) {
        clearTimeout(firstContentTimer);
        firstContentTimer = null;
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      clearAll();
    },
    get triggered() {
      return triggered;
    },
    get firstContentReceived() {
      return firstContentReceived;
    },
  };
}
