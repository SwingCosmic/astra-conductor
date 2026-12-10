import { Hono } from "hono";
import type { StartupUpgradeStatus } from "@astra-conductor/contract/common";
import {
  CURRENT_BUSINESS_DATA_VERSION,
  CURRENT_CREDENTIAL_DATA_VERSION,
} from "../providers/identity-migration.js";
import type { StartupUpgradeRunOutcome, StartupUpgradeStatusEmitter } from "./upgrade-runner.js";

const PROGRESS_THROTTLE_MS = 30;
const HEARTBEAT_INTERVAL_MS = 15_000;

const RECOVERY_ALLOWED_ROUTES: ReadonlyArray<{ method: "GET" | "POST"; path: string }> = [
  { method: "GET", path: "/api/v1/credential-sharing/status" },
  { method: "POST", path: "/api/v1/credential-sharing/return-to-private" },
  { method: "POST", path: "/api/v1/credential-sharing/switch-to-private" },
  { method: "POST", path: "/api/v1/credential-sharing/retry" },
];

const RECOVERY_RETRIGGER_PATHS = new Set([
  "/api/v1/credential-sharing/return-to-private",
  "/api/v1/credential-sharing/switch-to-private",
]);

export interface StartupGateControllerOptions {
  readonly targetBusinessVersion?: number;
  readonly targetCredentialVersion?: number;
  readonly execute: (
    emitter: StartupUpgradeStatusEmitter,
  ) => Promise<StartupUpgradeRunOutcome<Hono>>;
  readonly onExit?: () => void;
  readonly getRecoveryApp?: () => Promise<Hono | null> | Hono | null;
}

interface GateStreamClient {
  sendStatus(status: StartupUpgradeStatus): void;
  handoff(businessApp: Hono, finalStatus: StartupUpgradeStatus): void;
  close(): void;
}

export class StartupGateController {
  private readonly targetBusinessVersion: number;
  private readonly targetCredentialVersion: number;
  private status: StartupUpgradeStatus;
  private businessApp: Hono | null = null;
  private running = false;
  private disposed = false;
  private readonly listeners = new Set<(status: StartupUpgradeStatus) => void>();
  private readonly streams = new Set<GateStreamClient>();
  private throttleTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingBroadcastStatus: StartupUpgradeStatus | null = null;
  private lastBroadcastAt = 0;

  private resolveReady!: () => void;
  private rejectReady!: (error: Error) => void;
  readonly ready: Promise<void>;
  private readySettled = false;
  private currentAttempt: Promise<StartupUpgradeStatus> | null = null;

  readonly app: Hono;

  constructor(private readonly options: StartupGateControllerOptions) {
    this.targetBusinessVersion = options.targetBusinessVersion ?? CURRENT_BUSINESS_DATA_VERSION;
    this.targetCredentialVersion =
      options.targetCredentialVersion ?? CURRENT_CREDENTIAL_DATA_VERSION;
    this.status = this.initialStatus();
    this.ready = new Promise<void>((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
    });
    // Prevent unhandled rejection when caller does not explicitly await `ready`.
    this.ready.catch(() => undefined);
    this.app = this.createProxyApp();
  }

  private initialStatus(): StartupUpgradeStatus {
    return {
      phase: "initializing",
      targetBusinessVersion: this.targetBusinessVersion,
      targetCredentialVersion: this.targetCredentialVersion,
      total: 0,
      completed: 0,
      percent: 0,
      currentLabel: "",
    };
  }

  getStatus(): StartupUpgradeStatus {
    return this.status;
  }

  isReady(): boolean {
    return this.businessApp !== null;
  }

  subscribe(listener: (status: StartupUpgradeStatus) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  start(): Promise<StartupUpgradeStatus> {
    if (this.currentAttempt) return this.currentAttempt;
    if (this.businessApp) return Promise.resolve(this.status);
    return this.runAttempt();
  }

  settled(): Promise<StartupUpgradeStatus> {
    return this.currentAttempt ?? Promise.resolve(this.status);
  }

  retry(): Promise<StartupUpgradeStatus> | null {
    if (this.businessApp || this.running || this.disposed) return null;
    if (this.status.phase !== "blocked" && this.status.phase !== "failed") return null;
    return this.runAttempt();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.throttleTimer !== null) {
      clearTimeout(this.throttleTimer);
      this.throttleTimer = null;
    }
    this.pendingBroadcastStatus = null;
    for (const stream of [...this.streams]) {
      stream.close();
    }
    this.streams.clear();
    this.listeners.clear();
    if (!this.readySettled) {
      this.readySettled = true;
      this.rejectReady(new Error("Startup gate disposed before ready"));
    }
  }

  private broadcast(next: StartupUpgradeStatus, immediate = false): void {
    if (this.disposed) return;
    this.status = next;
    const now = Date.now();
    const shouldSendNow =
      immediate ||
      (this.throttleTimer === null && now - this.lastBroadcastAt >= PROGRESS_THROTTLE_MS);

    if (shouldSendNow) {
      if (this.throttleTimer !== null) {
        clearTimeout(this.throttleTimer);
        this.throttleTimer = null;
      }
      this.pendingBroadcastStatus = null;
      this.lastBroadcastAt = now;
      this.dispatchBroadcast(next);
      return;
    }

    this.pendingBroadcastStatus = next;
    if (this.throttleTimer === null) {
      const delay = Math.max(1, PROGRESS_THROTTLE_MS - (now - this.lastBroadcastAt));
      this.throttleTimer = setTimeout(() => {
        this.throttleTimer = null;
        if (this.disposed || !this.pendingBroadcastStatus) return;
        const flushed = this.pendingBroadcastStatus;
        this.pendingBroadcastStatus = null;
        this.lastBroadcastAt = Date.now();
        this.dispatchBroadcast(flushed);
      }, delay);
      this.throttleTimer.unref?.();
    }
  }

  private dispatchBroadcast(next: StartupUpgradeStatus): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(next);
      } catch {
        // Ignore individual listener errors.
      }
    }
    for (const stream of [...this.streams]) {
      stream.sendStatus(next);
    }
  }

  private runAttempt(): Promise<StartupUpgradeStatus> {
    this.running = true;
    this.broadcast(this.initialStatus(), true);

    const emitter: StartupUpgradeStatusEmitter = {
      emit: (next, immediate = false) => {
        if (this.disposed || this.businessApp) return;
        this.broadcast(next, immediate);
      },
    };

    let attempt!: Promise<StartupUpgradeStatus>;
    attempt = (async (): Promise<StartupUpgradeStatus> => {
      try {
        const outcome = await this.options.execute(emitter);
        if (this.disposed) return this.status;

        if (outcome.kind === "ready") {
          const finalStatus: StartupUpgradeStatus = outcome.upgraded
            ? {
                phase: "completed",
                targetBusinessVersion: this.targetBusinessVersion,
                targetCredentialVersion: this.targetCredentialVersion,
                total: this.status.total,
                completed: this.status.total,
                percent: 100,
                currentLabel:
                  this.status.total > 0
                    ? `全部 ${this.status.total} 条数据升级完成`
                    : "数据升级完成",
                ...(this.status.backupDir ? { backupDir: this.status.backupDir } : {}),
              }
            : {
                phase: "idle",
                targetBusinessVersion: this.targetBusinessVersion,
                targetCredentialVersion: this.targetCredentialVersion,
                total: 0,
                completed: 0,
                percent: 100,
                currentLabel: "",
              };

          // Atomically swap business routes BEFORE notifying clients of idle/completed.
          this.businessApp = outcome.activated;
          this.status = finalStatus;
          if (this.throttleTimer !== null) {
            clearTimeout(this.throttleTimer);
            this.throttleTimer = null;
          }
          this.pendingBroadcastStatus = null;

          for (const listener of [...this.listeners]) {
            try {
              listener(finalStatus);
            } catch {
              // Ignore listener errors.
            }
          }
          for (const stream of [...this.streams]) {
            stream.handoff(outcome.activated, finalStatus);
          }

          if (!this.readySettled) {
            this.readySettled = true;
            this.resolveReady();
          }
          return finalStatus;
        }

        if (this.status !== outcome.status) {
          this.broadcast(outcome.status, true);
        }
        return outcome.status;
      } catch (error) {
        if (this.disposed) return this.status;
        const message =
          error instanceof Error && error.message.trim()
            ? error.message.trim()
            : "后台初始化异常，请重试";
        const failedStatus: StartupUpgradeStatus = {
          phase: "failed",
          targetBusinessVersion: this.targetBusinessVersion,
          targetCredentialVersion: this.targetCredentialVersion,
          total: this.status.total,
          completed: this.status.completed,
          percent: this.status.percent,
          currentLabel: "启动初始化失败",
          ...(this.status.backupDir ? { backupDir: this.status.backupDir } : {}),
          error: {
            code: "startup-init-failed",
            message,
            retryable: true,
          },
        };
        this.broadcast(failedStatus, true);
        return failedStatus;
      } finally {
        this.running = false;
        if (this.currentAttempt === attempt) {
          this.currentAttempt = null;
        }
      }
    })();

    this.currentAttempt = attempt;
    return attempt;
  }

  private canUseRecoveryRoutes(): boolean {
    return (
      !this.businessApp &&
      this.status.phase === "blocked" &&
      this.status.error?.code === "broker-not-writable" &&
      this.status.error?.canSwitchToPrivate === true &&
      typeof this.options.getRecoveryApp === "function"
    );
  }

  private isRecoveryRoute(method: string, pathname: string): boolean {
    return RECOVERY_ALLOWED_ROUTES.some(
      (route) => route.method === method && route.path === pathname,
    );
  }

  private createStartupEventStream(request: Request): Response {
    const encoder = new TextEncoder();
    const signal = request.signal;
    let cleanup = (): void => undefined;

    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => {
        let closed = false;
        let handedOff = false;
        let heartbeat: ReturnType<typeof setInterval> | undefined;

        const safeEnqueue = (chunk: Uint8Array): void => {
          if (closed) return;
          try {
            controller.enqueue(chunk);
          } catch {
            cleanup();
          }
        };

        const sendFrame = (type: string, data: unknown): void => {
          if (closed) return;
          const text =
            type === "heartbeat"
              ? ": heartbeat\n\n"
              : `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
          safeEnqueue(encoder.encode(text));
        };

        const client: GateStreamClient = {
          sendStatus: (next) => {
            if (closed || handedOff) return;
            sendFrame("startup-upgrade", next);
          },
          handoff: (businessApp, finalStatus) => {
            if (closed || handedOff) return;
            handedOff = true;
            this.streams.delete(client);
            clearInterval(heartbeat);
            sendFrame("startup-upgrade", finalStatus);
            void (async () => {
              try {
                const upstream = await businessApp.fetch(
                  new Request(request.url, { method: "GET", signal }),
                );
                if (!upstream.ok || !upstream.body || closed) {
                  cleanup();
                  return;
                }
                const reader = upstream.body.getReader();
                try {
                  while (!closed && !signal.aborted) {
                    const { value, done } = await reader.read();
                    if (done) break;
                    if (value && value.byteLength > 0) safeEnqueue(value);
                  }
                } finally {
                  await reader.cancel().catch(() => undefined);
                  reader.releaseLock();
                }
              } catch {
                // Stream ended or aborted.
              } finally {
                cleanup();
              }
            })();
          },
          close: () => {
            cleanup();
          },
        };

        cleanup = () => {
          if (closed) return;
          closed = true;
          clearInterval(heartbeat);
          this.streams.delete(client);
          signal.removeEventListener("abort", cleanup);
          try {
            controller.close();
          } catch {
            // Already closed.
          }
        };

        if (signal.aborted || this.disposed) {
          cleanup();
          return;
        }
        signal.addEventListener("abort", cleanup, { once: true });

        // If business app activated right before stream started, hand off immediately.
        if (this.businessApp) {
          sendFrame("ready", {
            schemaVersion: 1,
            instanceId: "startup-gate",
            stamps: [],
          });
          client.handoff(this.businessApp, this.status);
          return;
        }

        this.streams.add(client);
        sendFrame("ready", {
          schemaVersion: 1,
          instanceId: "startup-gate",
          stamps: [],
        });
        sendFrame("startup-upgrade", this.status);

        heartbeat = setInterval(() => {
          if (!closed && !handedOff) sendFrame("heartbeat", null);
        }, HEARTBEAT_INTERVAL_MS);
        heartbeat.unref?.();
      },
      cancel() {
        cleanup();
      },
    });

    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        "X-Accel-Buffering": "no",
      },
    });
  }

  private createProxyApp(): Hono {
    const app = new Hono();

    app.get("/api/v1/startup/upgrade", (c) => {
      c.header("Cache-Control", "no-store");
      return c.json({ ok: true, value: this.status });
    });

    app.post("/api/v1/startup/upgrade/retry", (c) => {
      c.header("Cache-Control", "no-store");
      const retried = this.retry();
      if (!retried) {
        return c.json(
          {
            ok: false,
            error: {
              code: "conflict",
              message: "当前状态不支持重试启动升级",
              retryable: false,
            },
          },
          409,
        );
      }
      return c.json({ ok: true, value: this.status });
    });

    app.post("/api/v1/startup/exit", (c) => {
      c.header("Cache-Control", "no-store");
      if (!this.options.onExit) {
        return c.json(
          {
            ok: false,
            error: {
              code: "desktop-unavailable",
              message: "当前宿主不支持退出应用操作",
              retryable: false,
            },
          },
          501,
        );
      }
      if (this.status.phase !== "blocked" && this.status.phase !== "failed") {
        return c.json(
          {
            ok: false,
            error: {
              code: "conflict",
              message: "当前状态不支持通过启动门控退出应用",
              retryable: false,
            },
          },
          409,
        );
      }
      const onExit = this.options.onExit;
      setImmediate(() => {
        try {
          onExit();
        } catch {
          // Ignore host exit errors after response is scheduled.
        }
      });
      return c.json({ ok: true, value: null });
    });

    app.get("/api/v1/events", (c) => {
      if (this.businessApp) {
        return this.businessApp.fetch(c.req.raw);
      }
      return this.createStartupEventStream(c.req.raw);
    });

    app.all("*", async (c) => {
      if (this.businessApp) {
        return this.businessApp.fetch(c.req.raw);
      }

      const method = c.req.method.toUpperCase();
      const pathname = c.req.path;
      if (this.canUseRecoveryRoutes() && this.isRecoveryRoute(method, pathname)) {
        const recoveryApp = await this.options.getRecoveryApp!();
        if (recoveryApp) {
          const response = await recoveryApp.fetch(c.req.raw);
          if (RECOVERY_RETRIGGER_PATHS.has(pathname) && response.ok) {
            try {
              const cloned = (await response.clone().json()) as { ok?: boolean };
              if (cloned?.ok === true) {
                setImmediate(() => {
                  void this.retry();
                });
              }
            } catch {
              // Ignore parse failure on recovery response.
            }
          }
          return response;
        }
      }

      c.header("Cache-Control", "no-store");
      if (this.status.phase === "initializing") {
        return c.json(
          {
            ok: false,
            error: {
              code: "startup-initializing",
              message: "应用正在初始化，请稍候",
              retryable: true,
            },
          },
          503,
        );
      }
      return c.json(
        {
          ok: false,
          error: {
            code: "upgrade-in-progress",
            message: "应用正在进行启动数据升级或等待恢复",
            retryable: true,
          },
        },
        503,
      );
    });

    return app;
  }
}
