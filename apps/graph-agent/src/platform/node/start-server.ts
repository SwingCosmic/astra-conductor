import { isNativeChatPath } from "@astra-conductor/contract/graph-agent";
import { serve } from "@hono/node-server";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Hono } from "hono";
import type { BrokerHost } from "@astra-conductor/credentials/host/windows";
import {
  StartupGateController,
  StartupUpgradeRunner,
} from "@astra-conductor/core/internal";
import { createGraphServices, type GraphServices } from "../../server/services.js";
import { createGraphHonoApp } from "../../server/create-hono-app.js";
import { createGraphAgentUpgradePlan } from "../../server/startup/graph-agent-upgrader.js";
import { acquireProfileLock } from "@astra-conductor/core/host/profile-lock";
import { graphProfileDirectory } from "../profile-directory.js";
import { resolveWebBrokerBinding } from "../broker-binding.js";
import { createGraphBrokerHost } from "../broker-host.js";
import { createNodeDirectoryPicker } from "@astra-conductor/core/host/node-directory-picker";
import { startOAuthCallbackServer } from "../callback-server.js";
import { graphUiResource } from "../resources.js";

export interface GraphServerOptions {
  port?: number;
  directory?: string;
  env?: NodeJS.ProcessEnv;
  host?: BrokerHost;
  requireSharedBrokerOnline?: boolean;
}

/** Formal Web host: business state is local; credential payloads only come from broker. */
export async function startGraphServer(options: GraphServerOptions = {}) {
  const env = options.env ?? process.env;
  const port = options.port ?? Number(env.GRAPH_AGENT_PORT ?? 4878);
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new Error("Invalid GraphAgent port");
  const directory = graphProfileDirectory(
    options.directory ?? env.GRAPH_AGENT_DATA_DIR,
    env,
  );
  const release = acquireProfileLock(directory);
  let resolved: ReturnType<typeof resolveWebBrokerBinding>;
  try {
    resolved = resolveWebBrokerBinding(directory, env);
  } catch (error) {
    release();
    throw error;
  }

  const controller = new AbortController();
  let services: GraphServices | null = null;
  let businessApp: Hono | null = null;
  let stopped = false;

  const startupGate = new StartupGateController({
    execute: async emitter => {
      const host = options.host ?? createGraphBrokerHost(directory, true);
      const runner = new StartupUpgradeRunner(
        createGraphAgentUpgradePlan({
          directory,
          host,
          brokerBinding: resolved.binding,
          hasPrivateStorage: false,
          requireSharedBrokerOnline: options.requireSharedBrokerOnline,
          activate: async () => {
            if (stopped) throw new Error("GraphAgent server stopped before activation");
            const created = await createGraphServices({
              directory,
              directoryPicker: createNodeDirectoryPicker(),
              host,
              http: {
                fetch: (input, init) => {
                  const request = new Request(input, init);
                  const modelCall =
                    request.method === "POST" &&
                    isNativeChatPath(new URL(request.url).pathname);
                  return fetch(request, {
                    signal: AbortSignal.any(
                      modelCall
                        ? [request.signal, controller.signal]
                        : [
                            request.signal,
                            controller.signal,
                            AbortSignal.timeout(30_000),
                          ],
                    ),
                  });
                },
              },
              files: { readText: filename => readFile(filename, "utf8") },
              callbackServer: { start: startOAuthCallbackServer },
              authorization: { present: async () => "awaiting-user" },
              brokerBinding: resolved.binding,
              rememberedBindingError: resolved.rememberedError ?? null,
            });
            if (stopped) {
              await created.stop();
              throw new Error("GraphAgent server stopped during activation");
            }
            services = created;
            businessApp = createGraphHonoApp(created);
            return businessApp;
          },
        }),
      );
      return runner.run(emitter);
    },
  });

  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
  let server: ReturnType<typeof serve>;
  try {
    server = await new Promise<ReturnType<typeof serve>>((resolve, reject) => {
      const listening = serve(
        {
          overrideGlobalObjects: false,
          hostname: "127.0.0.1",
          port,
          fetch: request => {
            const url = new URL(request.url);
            const origin = request.headers.get("origin");
            if (
              url.hostname !== "127.0.0.1" ||
              request.headers.get("host") !== url.host ||
              (origin !== null && origin !== url.origin) ||
              request.headers.get("sec-fetch-site") === "cross-site"
            )
              return new Response(null, { status: 403 });
            if (url.pathname.startsWith("/api/")) return startupGate.app.fetch(request);
            if (request.method !== "GET" && request.method !== "HEAD")
              return new Response(null, { status: 405 });
            return graphUiResource(path.join(root, "ui/dist"), url.pathname);
          },
        },
        () => resolve(listening),
      );
      // Long SSE chats use the proxy idle timer. Keep the separate header timeout in place.
      if ("requestTimeout" in listening) listening.requestTimeout = 0;
      listening.once("error", reject);
    });
  } catch (error) {
    startupGate.dispose();
    release();
    throw error;
  }

  const address = server.address();
  if (!address || typeof address === "string") {
    startupGate.dispose();
    release();
    throw new Error("GraphAgent has no listening address");
  }

  // Kick off background initialization & upgrade after socket is already listening.
  void startupGate.start();

  let stopping: Promise<void> | undefined;
  return {
    app: startupGate.app,
    get businessApp(): Hono | null {
      return businessApp;
    },
    get services(): GraphServices {
      if (!services) throw new Error("GraphAgent services are not ready yet");
      return services;
    },
    startupGate,
    ready: startupGate.ready,
    directory,
    url: `http://127.0.0.1:${address.port}`,
    stop(): Promise<void> {
      stopping ??= (async () => {
        stopped = true;
        const closed = new Promise<void>((resolve, reject) =>
          server.close(error => (error ? reject(error) : resolve())),
        );
        controller.abort();
        startupGate.dispose();
        const stopServices = services ? services.stop() : null;
        try {
          if (stopServices) {
            await stopServices;
          } else {
            await startupGate.settled().catch(() => undefined);
            if (services) await services.stop();
          }
        } finally {
          try {
            if ("closeAllConnections" in server) server.closeAllConnections();
            await closed;
          } finally {
            release();
          }
        }
      })();
      return stopping;
    },
  };
}
