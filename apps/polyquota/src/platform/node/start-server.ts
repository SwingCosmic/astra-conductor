import { serve } from "@hono/node-server";
import { mkdirSync, realpathSync, existsSync } from "node:fs";
import path from "node:path";
import { homedir } from "node:os";
import type { Hono } from "hono";
import type { BrokerHost } from "@astra-conductor/credentials/host/windows";
import {
  StartupGateController,
  StartupUpgradeRunner,
  type CredentialCipherPort,
} from "@astra-conductor/core/internal";
import { createPolyQuotaBrokerHost } from "../common/credential-broker-host.js";
import { createHonoApp } from "../../server/http/create-hono-app.js";
import { withPageBoundary } from "../../server/http/inbound-adapter.js";
import {
  startRuntime,
  type PolyQuotaRuntime,
} from "../../server/runtime/start-runtime.js";
import { createPolyQuotaUpgradePlan } from "../../server/startup/polyquota-upgrader.js";
import { acquireProfileLock } from "@astra-conductor/core/host/profile-lock";
import { NodeHttpService } from "./http-service.js";
import { registerNodeServices } from "./register-node-services.js";

export interface ServerOptions {
  port?: number;
  dataDirectory?: string;
  origins?: readonly string[];
  env?: NodeJS.ProcessEnv;
  homeDirectory?: string;
  cipher?: CredentialCipherPort;
  host?: BrokerHost;
  requireSharedBrokerOnline?: boolean;
}

export async function startServer(options: ServerOptions = {}) {
  const env = options.env ?? process.env;
  const port = options.port ?? Number(env.POLYQUOTA_SERVER_PORT ?? 4877);
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new Error("Invalid server port");
  const directory = path.resolve(
    options.dataDirectory ??
      env.POLYQUOTA_SERVER_DATA ??
      path.join(homedir(), ".astra-conductor", "polyquota-server-dev"),
  );
  mkdirSync(directory, { recursive: true });
  const dataDirectory = realpathSync(directory);
  const forbidden = [
    env.APPDATA ? path.join(env.APPDATA, "AstraConductor", "PolyQuota") : undefined,
    env.POLYQUOTA_USER_DATA,
  ].filter((value): value is string => Boolean(value));
  if (
    forbidden.some(
      value =>
        (existsSync(value) ? realpathSync(value) : path.resolve(value)).toLowerCase() ===
        dataDirectory.toLowerCase(),
    )
  )
    throw new Error("Node server cannot open the desktop product data directory");

  // Acquire exclusive profile ownership before opening the HTTP socket.
  const releaseProfile = acquireProfileLock(dataDirectory);
  let runtime: PolyQuotaRuntime | null = null;
  let businessApp: Hono | null = null;
  let activeHttp: NodeHttpService | null = null;
  let stopped = false;

  const startupGate = new StartupGateController({
    execute: async emitter => {
      const http = new NodeHttpService(env);
      activeHttp = http;
      const host =
        options.host ??
        createPolyQuotaBrokerHost(
          dataDirectory,
          env,
          (input, init) => http.fetchWithTimeout(input, init, 240_000),
          options.homeDirectory,
        );
      const runner = new StartupUpgradeRunner(
        createPolyQuotaUpgradePlan({
          dataDir: dataDirectory,
          cipher: options.cipher,
          host,
          canSwitchToPrivate: false,
          requireSharedBrokerOnline: options.requireSharedBrokerOnline,
          activate: async () => {
            if (stopped) throw new Error("Server stopped before activation");
            const available = options.cipher ? await options.cipher.isAvailable() : false;
            const started = await startRuntime(
              registry =>
                registerNodeServices(registry, {
                  dataDirectory,
                  http,
                  cipher: options.cipher,
                  credentialsAvailable: available,
                  env,
                  homeDirectory: options.homeDirectory,
                }),
              () => http.abort(),
            );
            if (stopped) {
              await started.stop();
              throw new Error("Server stopped during activation");
            }
            runtime = started;
            businessApp = createHonoApp(started);
            return businessApp;
          },
        }),
      );
      const outcome = await runner.run(emitter);
      if (outcome.kind !== "ready") {
        if (activeHttp === http) activeHttp = null;
        await http.dispose().catch(() => undefined);
      }
      return outcome;
    },
  });

  const origins = new Set(options.origins ?? ["http://127.0.0.1:5173"]);
  let server: ReturnType<typeof serve>;
  try {
    server = await new Promise<ReturnType<typeof serve>>((resolve, reject) => {
      const listening = serve(
        {
          overrideGlobalObjects: false,
          port,
          hostname: "127.0.0.1",
          fetch: request => {
            const url = new URL(request.url);
            if (url.hostname !== "127.0.0.1" || request.headers.get("host") !== url.host)
              return new Response(null, { status: 403 });
            return withPageBoundary(request, origins, () => {
              return url.pathname.startsWith("/api/")
                ? startupGate.app.fetch(request)
                : new Response(null, { status: 404 });
            });
          },
        },
        () => resolve(listening),
      );
      listening.once("error", reject);
    });
  } catch (error) {
    startupGate.dispose();
    releaseProfile();
    throw error;
  }

  const address = server.address();
  if (!address || typeof address === "string") {
    startupGate.dispose();
    releaseProfile();
    throw new Error("No listening address");
  }

  // Kick off background initialization & upgrade after socket is already listening.
  void startupGate.start();

  let stopping: Promise<void> | undefined;
  return {
    get runtime(): PolyQuotaRuntime {
      if (!runtime) throw new Error("PolyQuota runtime is not ready yet");
      return runtime;
    },
    get businessApp(): Hono | null {
      return businessApp;
    },
    app: startupGate.app,
    startupGate,
    ready: startupGate.ready,
    dataDirectory,
    url: `http://127.0.0.1:${address.port}/api`,
    stop(): Promise<void> {
      stopping ??= (async () => {
        stopped = true;
        const closed = new Promise<void>((resolve, reject) =>
          server.close(error => (error ? reject(error) : resolve())),
        );
        startupGate.dispose();
        const stopRuntime = runtime ? runtime.stop() : null;
        try {
          if (stopRuntime) {
            await stopRuntime;
          } else {
            await startupGate.settled().catch(() => undefined);
            if (runtime) await runtime.stop();
            else if (activeHttp) await activeHttp.dispose().catch(() => undefined);
          }
        } finally {
          try {
            if ("closeAllConnections" in server) server.closeAllConnections();
            await closed;
          } finally {
            // A drain timeout reports failure before the last SQLite operation finishes.
            const deferred = runtime?.deferredDisposal;
            if (deferred) void deferred.then(releaseProfile, releaseProfile);
            else releaseProfile();
          }
        }
      })();
      return stopping;
    },
  };
}
