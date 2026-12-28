import { installPageCsp, guardPage } from "./page-security.js";
import { Services } from "../../server/runtime/register-common-services.js";
import {
  startRuntime,
  type PolyQuotaRuntime,
} from "../../server/runtime/start-runtime.js";
import { registerElectronServices } from "./register-electron-services.js";
import { ElectronProtocolAdapter, BUSINESS_SCHEME } from "./protocol-adapter.js";
import { ElectronDynamicResourceService } from "./dynamic-resources.js";
import { createHonoApp } from "../../server/http/create-hono-app.js";
import { createPolyQuotaUpgradePlan } from "../../server/startup/polyquota-upgrader.js";
import { createPolyQuotaBrokerHost } from "../common/credential-broker-host.js";
import { SqliteStorage } from "../common/sqlite-storage.js";
import {
  app,
  BrowserWindow,
  dialog,
  Menu,
  Tray,
  nativeImage,
  nativeTheme,
  protocol,
  powerMonitor,
  session,
  shell,
  type NativeImage,
} from "electron";
import { existsSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  StartupGateController,
  StartupUpgradeRunner,
  type LoggerPort,
} from "@astra-conductor/core/internal";
import {
  createStartupRecoveryApp,
  type StartupRecoveryHandle,
} from "@astra-conductor/core/http";
import type { PollingService } from "../../server/polling-service.js";
import type { PolyQuotaApplicationService } from "../../server/polyquota-application-service.js";
import { envProxyAddress } from "../common/proxy-detection.js";
import {
  resolveSystemTrayPolarity,
  taskbarProgress,
  trayIconFilenameForTone,
  trayTone,
  trayTooltip,
  type TrayPolarity,
  type TrayTone,
} from "./quota-chrome.js";
import type { RefreshScheduler } from "../../server/refresh-scheduler.js";
import { ElectronSafeStorageCipher } from "./safe-storage-cipher.js";
import {
  acquireProfileLock,
  ProfileInUseError,
} from "@astra-conductor/core/host/profile-lock";
import { runStorageSmoke, verifyStorageSmoke } from "../common/storage-smoke.js";

const devServer = process.env.POLYQUOTA_DEV_SERVER?.trim() || undefined;
const smoke = process.env.POLYQUOTA_SMOKE === "1";
const desktopSmoke = process.env.POLYQUOTA_DESKTOP_SMOKE === "1";
const storageSmoke = process.env.POLYQUOTA_STORAGE_SMOKE === "1";
const storageVerify = process.env.POLYQUOTA_STORAGE_SMOKE === "verify";
const resetData = process.env.POLYQUOTA_RESET_DATA === "1";
const codexCliSmoke = process.env.POLYQUOTA_CODEX_CLI_SMOKE === "1";
const userDataOverride = process.env.POLYQUOTA_USER_DATA;
const productUserData = path.join(app.getPath("appData"), "AstraConductor", "PolyQuota");
const databaseName = "polyquota.db";
const productAppUserModelId = "io.astraconductor.polyquota";
let runtime: PolyQuotaRuntime | null = null;
let releaseProfile: (() => void) | undefined;
let startupGate: StartupGateController | null = null;
let recoveryHandle: StartupRecoveryHandle | null = null;
let protocolAdapter: ElectronProtocolAdapter | null = null;
let protocolRegistered = false;
const outgoing = new AbortController();
const appPartition = "persist:polyquota-app";
protocol.registerSchemesAsPrivileged([
  {
    scheme: BUSINESS_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);
let polling: PollingService | null = null;
let polyQuotaService: PolyQuotaApplicationService | null = null;
let refreshScheduler: RefreshScheduler | null = null;
let tray: Tray | null = null;
let mainWindow: BrowserWindow | null = null;
let detachAppearance: (() => void) | null = null;
let quitting = false;
let shutdownComplete = false;
let shutdownPromise: Promise<void> | null = null;

function isWindowsNsisInstall(): boolean {
  return (
    process.platform === "win32" &&
    app.isPackaged &&
    existsSync(path.join(path.dirname(process.execPath), "Uninstall PolyQuota.exe"))
  );
}

app.setName("PolyQuota");
app.setPath(
  "userData",
  userDataOverride ? path.resolve(userDataOverride) : productUserData,
);
if (isWindowsNsisInstall()) {
  app.setAppUserModelId(productAppUserModelId);
}

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  if (resetData) {
    console.error("无法清除数据：PolyQuota 仍在运行，请先退出应用");
    app.exit(2);
  } else {
    app.quit();
  }
}

function appDir(): string {
  return path.dirname(fileURLToPath(import.meta.url));
}

/** 主进程统一控制台日志：协调器的失败原因在此可见，便于真实账号排查。 */
const mainLogger: LoggerPort = {
  info: (message, context) => console.info("PolyQuota", message, context ?? {}),
  error: (message, context) => console.error("PolyQuota", message, context ?? {}),
};

function sqliteNativeBindingPath(): string {
  const root = app.isPackaged ? process.resourcesPath : app.getAppPath();
  return path.join(root, "lib", "better-sqlite3", "better_sqlite3.node");
}

function iconResourcePath(filename: string): string {
  const root = app.isPackaged
    ? path.join(process.resourcesPath, "icons")
    : path.join(app.getAppPath(), "assets", "icons");
  return path.join(root, filename);
}

function loadProductIcon(filename: string, fallback = "polyquota.png"): NativeImage {
  for (const candidate of new Set([filename, fallback])) {
    const icon = nativeImage.createFromPath(iconResourcePath(candidate));
    if (!icon.isEmpty()) return icon;
  }
  throw new Error(`Unable to load PolyQuota icon: ${filename}`);
}

function currentTrayPolarity(): TrayPolarity {
  return resolveSystemTrayPolarity(nativeTheme, process.platform);
}

function loadTrayStatusIcon(
  tone: TrayTone,
  polarity: TrayPolarity = currentTrayPolarity(),
): NativeImage {
  const candidates = [
    trayIconFilenameForTone(tone, polarity, process.platform),
    trayIconFilenameForTone("unknown", polarity, process.platform),
    process.platform === "win32" ? "tray-unknown.ico" : "polyquota-unknown.png",
    process.platform === "win32" ? "polyquota.ico" : "polyquota.png",
    "polyquota.png",
  ];
  for (const candidate of new Set(candidates)) {
    const icon = nativeImage.createFromPath(iconResourcePath(candidate));
    if (!icon.isEmpty()) return icon;
  }
  throw new Error(`Unable to load PolyQuota tray icon: ${tone} (${polarity})`);
}

function handleNativeThemeUpdated(): void {
  if (quitting) return;
  if (polyQuotaService) {
    applyQuotaChrome();
    return;
  }
  if (tray) {
    tray.setImage(loadTrayStatusIcon("unknown"));
  }
}

function windowOnTaskbar(): boolean {
  const win = mainWindow;
  if (!win || win.isDestroyed()) return false;
  return win.isVisible() || win.isMinimized();
}

function applyTaskbarProgress(
  remaining: Parameters<typeof taskbarProgress>[0],
  enabled: boolean,
): void {
  const win = mainWindow;
  if (!win || win.isDestroyed()) return;
  const mapped = taskbarProgress(remaining, {
    enabled,
    windowOnTaskbar: windowOnTaskbar(),
  });
  if (!mapped) {
    win.setProgressBar(-1);
    return;
  }
  win.setProgressBar(mapped.progress, { mode: mapped.mode });
}

function applyQuotaChrome(): void {
  if (!polyQuotaService || quitting) return;
  void polyQuotaService
    .getSnapshot()
    .then(snapshot => {
      if (quitting) return;
      const remaining = snapshot.compositeRemaining;
      if (tray) {
        tray.setImage(loadTrayStatusIcon(trayTone(remaining)));
        tray.setToolTip(trayTooltip(remaining));
      }
      applyTaskbarProgress(remaining, snapshot.settings.taskbarProgressEnabled);
    })
    .catch((error: unknown) => {
      console.error(
        "PolyQuota quota chrome failed",
        error instanceof Error ? error.message : "unknown error",
      );
    });
}

/**
 * 窗口加载后的异步初始化阶段仅在存在代理环境变量时调用 fixed_servers；
 * 无代理环境变量时跳过 setProxy({ mode: "system" }) 以避免阻塞持久分区与建窗。
 */
async function configureSessionProxy(): Promise<void> {
  const address = envProxyAddress(process.env);
  if (!address) return;
  const environmentBypass = process.env.NO_PROXY?.trim().replaceAll(",", ";");
  await session.fromPartition(appPartition).setProxy({
    mode: "fixed_servers",
    proxyRules: address,
    proxyBypassRules: ["<local>", "localhost", "127.0.0.1", environmentBypass]
      .filter(Boolean)
      .join(";"),
  });
}

function resolveInitialWindowBackground(): string {
  return nativeTheme.shouldUseDarkColors ? "#1e1e1e" : "#f3f3f3";
}

async function disposeRecovery(): Promise<void> {
  const current = recoveryHandle;
  recoveryHandle = null;
  if (current) {
    await current.dispose().catch(() => undefined);
  }
}

async function createWindow(): Promise<void> {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 760,
    minHeight: 560,
    show: false,
    backgroundColor: resolveInitialWindowBackground(),
    title: "PolyQuota",
    icon: loadProductIcon(
      process.platform === "win32" ? "polyquota.ico" : "polyquota.png",
    ),
    webPreferences: {
      partition: appPartition,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });
  mainWindow = win;

  win.once("ready-to-show", () => {
    if (!desktopSmoke && !smoke) win.show();
  });

  win.on("close", event => {
    if (!quitting && !smoke && !desktopSmoke) {
      event.preventDefault();
      win.hide();
    }
  });

  guardPage(
    win,
    devServer ?? pathToFileURL(path.join(appDir(), "../../../renderer/index.html")).href,
    () => protocolAdapter?.abortRequests(),
  );
  win.on("closed", () => {
    if (mainWindow === win) mainWindow = null;
  });
  win.on("show", () => applyQuotaChrome());
  win.on("hide", () => applyQuotaChrome());
  win.on("minimize", () => applyQuotaChrome());
  win.on("restore", () => applyQuotaChrome());

  win.webContents.on("did-fail-load", (_event, code, description) => {
    console.error(`renderer failed: ${code} ${description}`);
    if (smoke) {
      app.exit(1);
    }
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) void shell.openExternal(url);
    return { action: "deny" };
  });

  win.webContents.on("did-finish-load", async () => {
    if (smoke) {
      await startupGate?.ready.catch(() => undefined);
      console.log("POLYQUOTA_SMOKE_OK");
      setTimeout(() => app.quit(), 250);
      return;
    }
    if (desktopSmoke) {
      try {
        await startupGate?.ready;
        const smokeScript = process.env.POLYQUOTA_DESKTOP_SMOKE_SCRIPT;
        if (!smokeScript) throw new Error("Desktop smoke script is required");
        const result = (await win.webContents.executeJavaScript(
          await readFile(smokeScript, "utf8"),
        )) as { revision: number; reasons: string[] };
        console.log(
          `POLYQUOTA_DESKTOP_SMOKE_OK revision=${result.revision} reasons=${result.reasons.join(",")}`,
        );
        app.quit();
      } catch (error) {
        console.error(
          "POLYQUOTA_DESKTOP_SMOKE_FAILED",
          error instanceof Error ? error.message : "unknown error",
        );
        app.exit(1);
      }
    }
  });

  if (devServer) {
    await win.loadURL(devServer);
    return;
  }

  await win.loadFile(path.join(appDir(), "../../../renderer/index.html"));
}

function createTray(): void {
  if (tray) return;
  tray = new Tray(loadTrayStatusIcon("unknown"));
  nativeTheme.removeListener("updated", handleNativeThemeUpdated);
  nativeTheme.on("updated", handleNativeThemeUpdated);
  tray.setToolTip("PolyQuota");
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "显示 PolyQuota", click: () => BrowserWindow.getAllWindows()[0]?.show() },
      {
        label: "刷新全部账号",
        click: () => void polyQuotaService?.refreshAll("tray"),
      },
      { type: "separator" },
      {
        label: "退出",
        click: requestGracefulQuit,
      },
    ]),
  );
  tray.on("double-click", () => BrowserWindow.getAllWindows()[0]?.show());
}

function requestGracefulQuit(): void {
  quitting = true;
  app.quit();
}

async function shutdownServices(): Promise<void> {
  startupGate?.dispose();
  await startupGate?.settled();
  startupGate = null;
  await disposeRecovery();
  detachAppearance?.();
  detachAppearance = null;
  mainWindow?.destroy();
  mainWindow = null;
  powerMonitor.removeListener("resume", handleSystemResume);
  nativeTheme.removeListener("updated", handleNativeThemeUpdated);
  tray?.destroy();
  tray = null;
  await runtime?.stop();
  releaseProfile?.();
  releaseProfile = undefined;
  if (protocolRegistered) {
    session.fromPartition(appPartition).protocol.unhandle(BUSINESS_SCHEME);
    protocolRegistered = false;
  }
  protocolAdapter = null;
  refreshScheduler = null;
  polyQuotaService = null;
  polling = null;
  runtime = null;
}

function handleSystemResume(): void {
  refreshScheduler?.resume();
}

process.on("message", (message: unknown) => {
  if (
    !app.isPackaged &&
    message &&
    typeof message === "object" &&
    (message as { type?: unknown }).type === "polyquota:dev-restart"
  ) {
    requestGracefulQuit();
  }
});

async function deleteStoredData(databaseFile: string): Promise<void> {
  for (const filename of [databaseFile, `${databaseFile}-wal`, `${databaseFile}-shm`]) {
    await rm(filename, { force: true });
  }
}

if (hasSingleInstanceLock) {
  app
    .whenReady()
    .then(async () => {
      const dataDir = app.getPath("userData");
      releaseProfile = acquireProfileLock(dataDir);
      const databaseFile = path.join(dataDir, databaseName);
      if (resetData) {
        await deleteStoredData(databaseFile);
        console.log("POLYQUOTA_RESET_DATA_OK");
        app.quit();
        return;
      }
      if (storageSmoke) {
        await runStorageSmoke(databaseFile, sqliteNativeBindingPath());
        console.log("POLYQUOTA_STORAGE_SMOKE_OK");
        app.quit();
        return;
      }
      if (storageVerify) {
        await verifyStorageSmoke(databaseFile, sqliteNativeBindingPath());
        console.log("POLYQUOTA_EXISTING_CIPHERTEXT_OK");
        app.quit();
        return;
      }

      const appSession = session.fromPartition(appPartition);
      const nativeBinding = sqliteNativeBindingPath();

      startupGate = new StartupGateController({
        onExit: requestGracefulQuit,
        getRecoveryApp: () => {
          if (!recoveryHandle) {
            const cipher = new ElectronSafeStorageCipher();
            const host = createPolyQuotaBrokerHost(dataDir, process.env);
            const storage = new SqliteStorage(databaseFile, { nativeBinding });
            recoveryHandle = createStartupRecoveryApp({
              product: "polyquota",
              cacheDirectory: path.join(dataDir, "credential-sharing"),
              privateDataDirectory: dataDir,
              storage,
              cipher,
              host,
            });
          }
          return recoveryHandle.app;
        },
        execute: async emitter => {
          await disposeRecovery();
          await configureSessionProxy();
          const cipher = new ElectronSafeStorageCipher();
          const host = createPolyQuotaBrokerHost(dataDir, process.env);
          const runner = new StartupUpgradeRunner(
            createPolyQuotaUpgradePlan({
              dataDir,
              nativeBinding,
              cipher,
              host,
              canSwitchToPrivate: true,
              activate: async () => {
                const started = await startRuntime(
                  registry =>
                    registerElectronServices(registry, {
                      dataDirectory: dataDir,
                      nativeBinding: sqliteNativeBindingPath(),
                      session: appSession,
                      signal: outgoing.signal,
                      logger: mainLogger,
                      credentialsAvailable: false,
                      openExternal: url => shell.openExternal(url),
                      showWindow: () => mainWindow?.show(),
                    }),
                  () => outgoing.abort(),
                );
                runtime = started;
                started.host.capabilities.credentials = await cipher.isAvailable();
                nativeTheme.themeSource = started.appearance.getPreference().mode;
                detachAppearance?.();
                detachAppearance = started.appearance.onChanged(preference => {
                  nativeTheme.themeSource = preference.mode;
                });
                polyQuotaService = started.application;
                refreshScheduler = started.scheduler;
                polling = started.registry.get(Services.polling);
                started.events.subscribe(event => {
                  if (event.type !== "changed" || quitting) return;
                  applyQuotaChrome();
                });
                powerMonitor.on("resume", handleSystemResume);
                if (!codexCliSmoke) {
                  createTray();
                  applyQuotaChrome();
                }
                return createHonoApp(started);
              },
            }),
          );
          return runner.run(emitter);
        },
      });

      protocolAdapter = new ElectronProtocolAdapter(
        startupGate.app,
        new ElectronDynamicResourceService(
          path.dirname(iconResourcePath("polyquota.png")),
          new Map([["product-icon", "polyquota.png"]]),
        ),
        new Set(["null", ...(devServer ? [new URL(devServer).origin] : [])]),
      );
      appSession.protocol.handle(BUSINESS_SCHEME, request =>
        protocolAdapter!.handle(request),
      );
      protocolRegistered = true;
      installPageCsp(appSession, devServer ? new URL(devServer).origin : undefined);

      // Start background initialization concurrently with immediate window creation.
      void startupGate.start();

      if (codexCliSmoke) {
        await startupGate.ready;
        const auth = runtime!.auth;
        const authResult = await auth.start("codex", "cli-import");
        if (authResult.status !== "completed")
          throw new Error("Codex CLI import did not complete");
        const account = authResult.account;
        const outcome = await polling!.refresh(account.id);
        if (outcome.status !== "updated")
          throw new Error("Codex CLI live refresh failed");
        console.log(
          `POLYQUOTA_CODEX_CLI_SMOKE_OK account=${account.maskedIdentifier} plan=${outcome.snapshot.plan} quotas=${outcome.snapshot.groups
            .flatMap(group => group.quotas)
            .map(quota => quota.key)
            .join(",")}`,
        );
        app.quit();
        return;
      }

      await createWindow();
    })
    .catch(async (error: unknown) => {
      const detail =
        error instanceof Error ? `${error.name}: ${error.message}` : "未知错误";
      console.error("PolyQuota startup failed", detail);
      quitting = true;
      try {
        // showErrorBox blocks until dismissed, including before a window exists.
        dialog.showErrorBox(
          "PolyQuota 启动失败",
          error instanceof ProfileInUseError
            ? error.message
            : `发生致命错误，PolyQuota 无法启动。关闭此对话框后应用将退出。\n\n${detail}`,
        );
      } finally {
        await shutdownServices().catch(() => undefined);
        app.exit(1);
      }
    });

  app.on("second-instance", () => {
    const window = BrowserWindow.getAllWindows()[0];
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
}

app.on("before-quit", event => {
  quitting = true;
  if (shutdownComplete) return;
  event.preventDefault();
  if (!shutdownPromise) {
    shutdownPromise = shutdownServices()
      .catch((error: unknown) => {
        console.error(
          "PolyQuota shutdown failed",
          error instanceof Error ? error.message : "unknown error",
        );
      })
      .finally(() => {
        shutdownComplete = true;
        app.quit();
      });
  }
});

app.on("window-all-closed", () => {
  if (process.platform !== "win32") app.quit();
});
