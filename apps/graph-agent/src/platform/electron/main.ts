import {
  app,
  BrowserWindow,
  dialog,
  Menu,
  nativeTheme,
  net,
  protocol,
  safeStorage,
  shell,
  type MenuItemConstructorOptions,
} from "electron";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import {
  AppError,
  MigrationProfileUpgradeRequired,
  StartupGateController,
  StartupUpgradeRunner,
  createElectronDirectoryPicker,
  type CredentialCipherPort,
} from "@astra-conductor/core/internal";
import {
  createStartupRecoveryApp,
  type StartupRecoveryHandle,
} from "@astra-conductor/core/http";
import { createGraphServices, type GraphServices } from "../../server/services.js";
import { createGraphHonoApp } from "../../server/create-hono-app.js";
import { createGraphAgentUpgradePlan } from "../../server/startup/graph-agent-upgrader.js";
import { GraphBusinessDatabase } from "../business-database.js";
import {
  acquireProfileLock,
  ProfileInUseError,
} from "@astra-conductor/core/host/profile-lock";
import { GraphStorage } from "../storage.js";
import { graphProfileDirectory } from "../profile-directory.js";
import { createGraphBrokerHost } from "../broker-host.js";
import { startOAuthCallbackServer } from "../callback-server.js";
import { graphUiResource } from "../resources.js";

function buildApplicationMenu(): Menu {
  const template: MenuItemConstructorOptions[] = [];
  if (process.platform === "darwin") {
    template.push({ role: "appMenu" }, { role: "editMenu" });
  }
  template.push({
    label: "工具",
    submenu: [{ label: "开发者工具", role: "toggleDevTools" }],
  });
  return Menu.buildFromTemplate(template);
}

const scheme = "graph-agent-app";
const origin = `${scheme}://app`;
protocol.registerSchemesAsPrivileged([
  {
    scheme,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      corsEnabled: true,
    },
  },
]);
app.setName("GraphAgent");
app.setPath("userData", graphProfileDirectory(process.env.GRAPH_AGENT_USER_DATA));
if (process.platform === "win32") app.setAppUserModelId("com.astraconductor.graphagent");
if (!app.requestSingleInstanceLock()) app.quit();
else {
  let window: BrowserWindow | undefined;
  let services: GraphServices | undefined;
  let startupGate: StartupGateController | undefined;
  let recoveryHandle:
    | { handle: StartupRecoveryHandle; closeExtra: () => void }
    | undefined;
  let release: (() => void) | undefined;
  let detachAppearance: (() => void) | undefined;
  let closing = false;
  const requests = new AbortController();

  const disposeRecovery = async (): Promise<void> => {
    const current = recoveryHandle;
    recoveryHandle = undefined;
    if (current) {
      await current.handle.dispose().catch(() => undefined);
      try {
        current.closeExtra();
      } catch {
        // Ignore cleanup errors.
      }
    }
  };

  app.on("second-instance", () => {
    window?.show();
    window?.focus();
  });
  app
    .whenReady()
    .then(async () => {
      const directory = app.getPath("userData");
      release = acquireProfileLock(directory);
      const nativeBinding = path.join(
        app.isPackaged ? process.resourcesPath : app.getAppPath(),
        "lib",
        "better-sqlite3",
        "better_sqlite3.node",
      );
      const requireCipher = () => {
        if (!safeStorage.isEncryptionAvailable())
          throw new AppError("secure-storage", "系统安全存储不可用");
      };
      const cipher: CredentialCipherPort = {
        isAvailable: async () => safeStorage.isEncryptionAvailable(),
        encrypt: async plaintext => {
          requireCipher();
          return safeStorage.encryptString(plaintext);
        },
        decrypt: async ciphertext => {
          requireCipher();
          return {
            plaintext: safeStorage.decryptString(Buffer.from(ciphertext)),
            shouldReEncrypt: false,
          };
        },
      };
      const httpFetch: typeof fetch = (input, init) =>
        net.fetch(input instanceof Request ? input : String(input), init);

      startupGate = new StartupGateController({
        onExit: () => app.quit(),
        getRecoveryApp: () => {
          if (!recoveryHandle) {
            const business = new GraphBusinessDatabase(directory, nativeBinding);
            const vaultFile = new GraphStorage(
              path.join(directory, "private-business.json"),
              "credentials",
            );
            const appSettings = new GraphStorage(
              path.join(directory, "app-settings.json"),
              "settings",
            );
            const base = business.source("private", vaultFile, true);
            const privateStorage = {
              ...base,
              settings: {
                get: (key: string) =>
                  appSettings.settings.get(key) ?? vaultFile.settings.get(key),
                save: appSettings.settings.save,
              },
              transaction: <T>(op: () => T) =>
                base.transaction(() => appSettings.transaction(op)),
              close: () => {
                base.close();
                appSettings.close();
              },
            };
            const handle = createStartupRecoveryApp({
              product: "graph-agent",
              cacheDirectory: path.join(directory, "credential-sharing"),
              privateDataDirectory: directory,
              storage: privateStorage,
              cipher,
              host: createGraphBrokerHost(directory, false, httpFetch),
            });
            recoveryHandle = {
              handle,
              closeExtra: () => business.db.close(),
            };
          }
          return recoveryHandle.handle.app;
        },
        execute: async emitter => {
          await disposeRecovery();
          const host = createGraphBrokerHost(directory, false, httpFetch);
          const runner = new StartupUpgradeRunner(
            createGraphAgentUpgradePlan({
              directory,
              nativeBinding,
              cipher,
              host,
              hasPrivateStorage: true,
              activate: async () => {
                const created = await createGraphServices({
                  nativeBinding,
                  directory,
                  host,
                  http: { fetch: httpFetch },
                  cipher,
                  files: { readText: filename => readFile(filename, "utf8") },
                  callbackServer: { start: startOAuthCallbackServer },
                  authorization: {
                    present: async ({ url }) => {
                      if (new URL(url).protocol !== "https:")
                        throw new AppError("validation", "授权地址必须使用 HTTPS");
                      await shell.openExternal(url);
                      return "opened";
                    },
                  },
                  directoryPicker: createElectronDirectoryPicker(dialog, BrowserWindow),
                });
                services = created;
                nativeTheme.themeSource = created.appearance.getPreference().mode;
                detachAppearance?.();
                detachAppearance = created.appearance.onChanged(preference => {
                  nativeTheme.themeSource = preference.mode;
                });
                return createGraphHonoApp(created);
              },
            }),
          );
          return runner.run(emitter);
        },
      });

      const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
      protocol.handle(scheme, request => {
        const url = new URL(request.url);
        const source = request.headers.get("origin");
        if (
          url.protocol !== `${scheme}:` ||
          url.host !== "app" ||
          url.username ||
          url.password ||
          (source !== null && source !== origin)
        )
          return new Response(null, { status: 403 });
        const scoped = new Request(request, {
          signal: AbortSignal.any([request.signal, requests.signal]),
        });
        if (url.pathname.startsWith("/api/")) return startupGate!.app.fetch(scoped);
        return graphUiResource(path.join(root, "ui/dist"), url.pathname);
      });

      // Kick off background initialization concurrently with immediate window creation.
      void startupGate.start();

      Menu.setApplicationMenu(buildApplicationMenu());

      window = new BrowserWindow({
        width: 1180,
        height: 830,
        minWidth: 820,
        minHeight: 600,
        show: false,
        title: "GraphAgent",
        icon: path.join(root, "assets/icons/graphagent.ico"),
        backgroundColor: nativeTheme.shouldUseDarkColors ? "#1e1e1e" : "#f3f3f3",
        webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
      });
      window.webContents.on("before-input-event", (event, input) => {
        if (
          input.type === "keyDown" &&
          input.key === "F12" &&
          !input.control &&
          !input.alt &&
          !input.meta
        ) {
          event.preventDefault();
          window?.webContents.toggleDevTools();
        }
      });
      window.once("ready-to-show", () => window?.show());
      window.webContents.setWindowOpenHandler(({ url }) => {
        try {
          const parsed = new URL(url);
          if (
            (parsed.protocol === "https:" || parsed.protocol === "http:") &&
            !parsed.username &&
            !parsed.password
          ) {
            void shell.openExternal(parsed.href).catch(() => undefined);
          }
        } catch {
          // 忽略非法 URL，始终拒绝创建弹窗。
        }
        return { action: "deny" };
      });
      const entryUrl = `${origin}/`;
      window.webContents.on("will-navigate", event => event.preventDefault());
      window.webContents.on("will-frame-navigate", event => {
        try {
          const candidate = new URL(event.url);
          candidate.hash = "";
          if (!event.isMainFrame || candidate.href !== entryUrl) {
            event.preventDefault();
          }
        } catch {
          event.preventDefault();
        }
      });
      window.webContents.on("will-attach-webview", event => event.preventDefault());
      await window.loadURL(entryUrl);
    })
    .catch(async (error: unknown) => {
      startupGate?.dispose();
      await startupGate?.settled();
      await disposeRecovery();
      await services?.stop();
      release?.();
      release = undefined;
      dialog.showErrorBox(
        "GraphAgent",
        error instanceof MigrationProfileUpgradeRequired ||
          error instanceof ProfileInUseError
          ? error.message
          : "应用启动失败，请检查本机组件、数据目录与安全存储后重试。",
      );
      app.exit(1);
    });
  app.on("window-all-closed", () => app.quit());
  app.on("before-quit", event => {
    if (closing) return;
    event.preventDefault();
    closing = true;
    requests.abort();
    void (async () => {
      startupGate?.dispose();
      await startupGate?.settled();
      await disposeRecovery();
      detachAppearance?.();
      detachAppearance = undefined;
      await services?.stop();
      release?.();
      app.quit();
    })();
  });
}
