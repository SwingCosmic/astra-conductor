import { brokerRid, controllerName, grantExtension, linux } from "../../platform.js";
import { openLinuxGrant } from "./linux.js";
export { brokerRoot, grantExtension } from "../../platform.js";

import {
  BrokerRelease,
  type ReleaseApiTokenProvider,
  type ReleaseDownloadStatus,
} from "./release.js";
import { existsSync, readdirSync } from "node:fs";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { cp, mkdtemp, readFile, lstat, readdir, realpath, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import {
  ApiDecimal,
  BrokerClient,
  BrokerError,
  assertComponentCompatibility,
  apiLevelText,
  isComponentVersion,
  compareComponentVersions,
  id,
  object,
  parseJson,
  parseCompatibilityJson,
  requireValue,
  text,
  unb64,
} from "../../index.js";
export { BROKER_COMPATIBILITY, BROKER_DISTRIBUTION } from "../../index.js";

const pathKey = (value: string) => (linux ? value : value.toLowerCase());
/** Preserve an existing manually staged package from older clients. New installs use a stable path. */
export function localBrokerPackageDirectory(brokerRoot: string): string {
  const parent = path.join(brokerRoot, "downloads", brokerRid() ?? "unsupported");
  const manual = path.join(parent, "manual");
  if (existsSync(manual) || !existsSync(parent)) return manual;
  try {
    const previous = readdirSync(parent, { withFileTypes: true })
      .filter(
        entry =>
          entry.isDirectory() &&
          isComponentVersion(entry.name) &&
          existsSync(path.join(parent, entry.name, "component.json")),
      )
      .sort((a, b) => compareComponentVersions(b.name, a.name))[0];
    return previous ? path.join(parent, previous.name) : manual;
  } catch {
    // The downloads directory may be offline while an installed broker is in use.
    return manual;
  }
}

export interface ComponentInstallation {
  installState: "not-installed" | "installed" | "damaged" | "incompatible" | "unknown";
  installedVersion: string | null;
  installedApiLevel?: string | null;
  installationDirectory: string | null;
}
export type LocalPackageState = "missing" | "ready" | "invalid" | "unknown";

export interface BrokerConnection {
  call(method: string, params?: unknown): Promise<unknown>;
  close(): void;
}
export interface BrokerHost {
  localPackageDirectory: string;
  inspect(): Promise<ComponentInstallation>;
  clearExportTarget?(
    vault: string,
    clientId: string,
    operationId: string,
    vaultId: string,
  ): Promise<void>;
  prepareExport?(
    vault: string,
    clientId: string,
    operationId: string,
    observedVaultId: string | null,
  ): Promise<string>;
  status?(vault: string): Promise<{ serviceState: string; brokerOwnership: string }>;
  releaseStatus?(): Promise<ReleaseDownloadStatus>;
  setReleaseTokenProvider?(provider?: ReleaseApiTokenProvider): void;
  checkRelease?(): Promise<void>;
  installRelease?(cachedOnly?: boolean): Promise<void>;
  inspectPackage?(): Promise<LocalPackageState>;
  install(): Promise<void>;
  uninstall(): Promise<void>;
  relocateVault?(
    previous: string,
    directory: string,
    vaultId: string,
    storageVersion: string,
  ): Promise<void>;
  forgetGrant?(vaultId: string, clientId: string): Promise<void>;
  revokeGrant?(vault: string, vaultId: string, clientId: string): Promise<void>;
  connect(
    vault: string,
    clientId: string,
    instanceId: string,
    options?: { existingGrantOnly?: boolean },
  ): Promise<BrokerConnection>;
}
// Only documented, non-sensitive error codes may cross the native controller boundary.
const controllerErrors = new Set([
  "secret-service-unavailable",
  "secret-service-no-default-keyring",
  "secret-service-locked",
  "secret-service-prompt-timeout",
  "secret-service-key-missing",
  "insecure-runtime-directory",
  "insecure-pipe-directory",
  "pipe-path-too-long",
  "insecure-directory-permissions",
  "insecure-file-permissions",
  "owner-mismatch",
  "directory-permissions-too-broad",
  "directory-owner-mismatch",
  "file-permissions-too-broad",
  "file-owner-mismatch",
  "vault-not-registered",
  "vault-identity-mismatch",
  "service-maintenance",
  "lock-busy",
  "vault-directory-not-empty",
  "vault-already-running",
  "access-denied",
  "io-failure",
  "vault-in-use",
  "export-target-conflict",
  "export-no-longer-conflicts",
  "overlapping-vault-paths",
  "service-exit-unconfirmed",
  "control-database-missing",
  "component-incompatible",
  "protocol-incompatible",
  "api-incompatible",
  "invalid-component-version",
]);
/** Arguments never pass through a shell; stdin/stdout stay private to the backend. */
export function runPrivate(
  executable: string,
  args: string[],
  input = "",
  timeout = linux ? 150_000 : 90_000,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const chunks: Buffer[] = [];
    const errorChunks: Buffer[] = [];
    let errorLength = 0;
    let length = 0;
    let finished = false;
    const finish = (error?: Error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (error) {
        child.kill();
        reject(error);
      } else resolve(Buffer.concat(chunks));
      for (const chunk of chunks) chunk.fill(0);
    };
    const timer = setTimeout(
      () => finish(new BrokerError("controller-timeout")),
      timeout,
    );
    child.on("error", () => finish(new BrokerError("controller-unavailable")));
    child.stdout.on("data", (chunk: Buffer) => {
      if (finished) {
        chunk.fill(0);
        return;
      }
      length += chunk.length;
      if (length > 3 * 1024 * 1024) finish(new BrokerError("message-too-large"));
      else chunks.push(chunk);
    });
    // Never forward raw stderr, exception text, or unknown controller output.
    child.stderr.on("data", (chunk: Buffer) => {
      errorLength += chunk.length;
      if (errorLength <= 4096) errorChunks.push(chunk);
    });
    child.stdin.on("error", () => undefined);
    child.on("close", code => {
      let errorCode = "controller-command-failed";
      if (code !== 0 && errorLength <= 4096) {
        try {
          const result = object(parseJson(Buffer.concat(errorChunks)));
          if (
            Object.keys(result).every(
              k =>
                k === "error" || (k === "message" && typeof result.message === "string"),
            ) &&
            typeof result.error === "string" &&
            controllerErrors.has(result.error)
          )
            errorCode = result.error;
        } catch {
          /* Malformed or untrusted stderr stays private. */
        }
      }
      for (const chunk of errorChunks) chunk.fill(0);
      finish(code === 0 ? undefined : new BrokerError(errorCode));
    });
    child.stdin.end(input);
  });
}
const dpapiScript = `
$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName System.Security
  $request = [Console]::In.ReadToEnd() | ConvertFrom-Json
  if ([Security.Principal.WindowsIdentity]::GetCurrent().User.Value -ne $request.ownerSid) { exit 1 }
  $entropy = [Text.Encoding]::UTF8.GetBytes('astra-credential-broker.v1:' + $request.purpose)
  $bytes = [Convert]::FromBase64String($request.ciphertext)
  $plain = [Security.Cryptography.ProtectedData]::Unprotect($bytes, $entropy, [Security.Cryptography.DataProtectionScope]::CurrentUser)
  [Console]::Out.Write([Convert]::ToBase64String($plain))
  [Array]::Clear($plain, 0, $plain.Length)
} catch { exit 1 }
`;
async function openWindowsGrant(
  ciphertext: Buffer,
  vaultId: string,
  ownerSid: string,
): Promise<Buffer> {
  const shell = path.join(
    process.env.SystemRoot ?? "C:\\Windows",
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  const output = await runPrivate(
    shell,
    [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
      Buffer.from(dpapiScript, "utf16le").toString("base64"),
    ],
    JSON.stringify({
      purpose: `cli-secret:${vaultId}`,
      ownerSid,
      ciphertext: ciphertext.toString("base64"),
    }),
    15_000,
  );
  const bytes = Buffer.from(output.toString("utf8"), "base64");
  output.fill(0);
  return bytes;
}
async function grantVerifier(
  ciphertext: Buffer,
  vaultId: string,
  ownerSid: string,
  clientId: string,
) {
  if (linux) requireValue(ownerSid === "uid:" + process.geteuid!(), "invalid-owner");
  const bytes = linux
    ? await openLinuxGrant(ciphertext, vaultId, args =>
        runPrivate("/usr/bin/secret-tool", args),
      )
    : await openWindowsGrant(ciphertext, vaultId, ownerSid);
  try {
    const access = object(parseJson(bytes), ["clientId", "accessToken"]);
    requireValue(access.clientId === clientId, "client-identity-mismatch");
    const token = unb64(access.accessToken, 32);
    try {
      return createHash("sha256").update(token).digest();
    } finally {
      token.fill(0);
    }
  } finally {
    bytes.fill(0);
  }
}
async function readGrant(file: string) {
  if (linux) {
    // brokerctl 0.3.2 requires a private parent but writes CLI secrets using the session umask.
    const info = await lstat(file);
    const parent = await lstat(path.dirname(file));
    const uid = process.geteuid!();
    requireValue(
      parent.isDirectory() && parent.uid === uid && !(parent.mode & 0o077),
      "insecure-directory-permissions",
    );
    requireValue(info.isFile() && info.uid === uid, "insecure-file-permissions");
  }
  return readFile(file);
}
async function exists(filename: string): Promise<boolean> {
  try {
    await lstat(filename);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}
/** Validate every listed file and reject unlisted files/reparse points before executing a controller. */
export async function verifyComponent(
  directory: string,
  expectedManifestHash?: string,
): Promise<void> {
  requireValue(path.isAbsolute(directory), "invalid-component-path");
  let ancestor = path.resolve(directory);
  for (;;) {
    const info = await lstat(ancestor);
    requireValue(!info.isSymbolicLink(), "unsafe-component-path");
    if (linux && ancestor === path.resolve(directory)) {
      requireValue(
        info.uid === process.geteuid!() && !(info.mode & 0o022),
        "unsafe-component-path",
      );
    }
    const parent = path.dirname(ancestor);
    if (parent === ancestor) break;
    ancestor = parent;
  }
  const bytes = await readFile(path.join(directory, "component.json"));
  if (expectedManifestHash)
    requireValue(
      createHash("sha256").update(bytes).digest("base64url") === expectedManifestHash,
      "component-integrity-failed",
    );
  let manifest: Record<string, unknown>;
  try {
    manifest = object(parseCompatibilityJson(bytes));
  } catch (error) {
    if (
      error instanceof BrokerError &&
      ["noncanonical-number", "invalid-api-level"].includes(error.code)
    )
      throw new BrokerError("component-incompatible");
    throw error;
  }
  assertComponentCompatibility(manifest);
  requireValue(
    Array.isArray(manifest.files) &&
      manifest.files.length > 0 &&
      manifest.files.length <= 2000,
  );
  const files = new Set<string>();
  for (const value of manifest.files) {
    const file = object(value, ["path", "size", "sha256"]);
    const relative = text(file.path);
    requireValue(
      relative
        .split("/")
        .every(
          part =>
            /^[a-zA-Z0-9_.-]+$/.test(part) &&
            part !== "." &&
            part !== ".." &&
            !part.endsWith("."),
        ),
      "unsafe-component-path",
    );
    requireValue(!files.has(pathKey(relative)), "duplicate-component-file");
    files.add(pathKey(relative));
    const filename = path.join(directory, relative);
    if (linux) {
      const stat = await lstat(filename);
      requireValue(
        stat.isFile() && stat.uid === process.geteuid!() && !(stat.mode & 0o022),
        "unsafe-component-path",
      );
    }
    const content = await readFile(filename);
    requireValue(
      content.length === file.size &&
        createHash("sha256").update(content).digest("hex") === file.sha256,
      "component-integrity-failed",
    );
  }
  for (const required of [
    controllerName,
    "brokerctl.dll",
    "brokerctl.deps.json",
    "brokerctl.runtimeconfig.json",
    pathKey("System.Private.CoreLib.dll"),
    ...(linux
      ? ["libhostfxr.so", "libhostpolicy.so", "libcoreclr.so", "libe_sqlite3.so"]
      : ["hostfxr.dll", "hostpolicy.dll", "coreclr.dll", "e_sqlite3.dll"]),
  ])
    requireValue(files.has(required), "component-integrity-failed");
  const walk = async (current: string, prefix = ""): Promise<void> => {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      requireValue(!entry.isSymbolicLink(), "unsafe-component-path");
      const relative = prefix + entry.name;
      if (entry.isDirectory()) await walk(path.join(current, entry.name), `${relative}/`);
      else
        requireValue(
          entry.isFile() &&
            (relative === "component.json" || files.has(pathKey(relative))),
          "unlisted-component-file",
        );
    }
  };
  await walk(directory);
  if (linux)
    requireValue(
      (await lstat(path.join(directory, controllerName))).mode & 0o100,
      "component-not-executable",
    );
}
interface RegisteredEndpoint {
  vault: string;
  vaultId: string;
  ownerSid: string;
  generation: string;
  clientId: string;
  file: string;
  ciphertext: Buffer;
  fingerprint: string;
}
interface LiveGrant {
  vault: string;
  clientId: string;
  fingerprint: string;
  verifier: Buffer;
  connections: number;
}
export class DesktopBrokerHost implements BrokerHost {
  private readonly grants = new Map<string, Promise<void>>();
  private readonly live = new Map<string, LiveGrant>();
  private readonly authorizationGenerations = new Map<string, number>();
  private authorizationSequence = 0;
  private componentQueue: Promise<void> = Promise.resolve();
  private readonly release: BrokerRelease;
  constructor(
    readonly home: string,
    readonly localPackageDirectory: string,
    private readonly clientDirectory: string,
    private readonly existingAuthorizationOnly = false,
    releaseFetch: typeof fetch = fetch,
    releaseTokenProvider?: ReleaseApiTokenProvider,
  ) {
    this.release = new BrokerRelease(
      localPackageDirectory,
      releaseFetch,
      !existingAuthorizationOnly && !!brokerRid(),
      releaseTokenProvider,
    );
  }
  releaseStatus() {
    return this.release.status();
  }
  setReleaseTokenProvider(provider?: ReleaseApiTokenProvider) {
    this.release.setApiTokenProvider(provider);
  }
  async inspectPackage(): Promise<LocalPackageState> {
    if (!(await exists(this.localPackageDirectory))) return "missing";
    try {
      await verifyComponent(this.localPackageDirectory);
      return "ready";
    } catch {
      return "invalid";
    }
  }
  private enqueueComponent<T>(action: () => Promise<T>): Promise<T> {
    const run = this.componentQueue.then(action);
    this.componentQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
  inspect(): ReturnType<BrokerHost["inspect"]> {
    return this.enqueueComponent(() => this.inspectUnlocked());
  }
  private async inspectUnlocked(): ReturnType<BrokerHost["inspect"]> {
    const details: Pick<
      ComponentInstallation,
      "installedVersion" | "installationDirectory" | "installedApiLevel"
    > = {
      installedVersion: null,
      installationDirectory: null,
      installedApiLevel: null,
    };
    if (!brokerRid()) return { ...details, installState: "incompatible" };
    try {
      const filename = path.join(this.home, "installation.json");
      if (!(await exists(filename))) return { ...details, installState: "not-installed" };
      const installation = object(parseJson(await readFile(filename)), [
        "version",
        "directory",
        "manifestHash",
      ]);
      const directory = text(installation.directory);
      details.installedVersion = text(installation.version);
      details.installationDirectory = directory;
      requireValue(
        pathKey(path.dirname(directory)) === pathKey(path.join(this.home, "components")),
        "unsafe-installation-path",
      );
      const manifest = object(
        parseCompatibilityJson(await readFile(path.join(directory, "component.json"))),
      );
      if (typeof manifest.version === "string")
        details.installedVersion = manifest.version;
      try {
        details.installedApiLevel = apiLevelText(manifest.apiRevision);
      } catch {
        /* Missing or invalid API remains unavailable. */
      }
      await verifyComponent(directory, text(installation.manifestHash));
      return {
        installState: "installed",
        ...details,
      };
    } catch (error) {
      return {
        ...details,
        installState:
          error instanceof BrokerError &&
          ["component-incompatible", "invalid-api-level", "noncanonical-number"].includes(
            error.code,
          )
            ? "incompatible"
            : "damaged",
      };
    }
  }
  private controller(
    command: string,
    args: string[] = [],
    input?: unknown,
    external?: string,
    manifestHash?: string,
  ): Promise<unknown> {
    return this.enqueueComponent(() =>
      this.controllerUnlocked(command, args, input, external, manifestHash),
    );
  }
  private async controllerUnlocked(
    command: string,
    args: string[],
    input?: unknown,
    external?: string,
    manifestHash?: string,
  ): Promise<unknown> {
    let directory = external ?? this.localPackageDirectory;
    if (!external) {
      const installed = await this.inspectUnlocked();
      requireValue(installed.installState !== "incompatible", "component-incompatible");
      requireValue(
        installed.installState === "installed" && installed.installationDirectory,
        "component-not-installed",
      );
      directory = installed.installationDirectory;
    } else await verifyComponent(directory, manifestHash);
    const output = await runPrivate(
      path.join(directory, controllerName),
      [command, "--home", this.home, ...args],
      input === undefined ? "" : JSON.stringify(input),
    );
    try {
      return parseJson(output);
    } finally {
      output.fill(0);
    }
  }
  async status(
    vault: string,
  ): Promise<{ serviceState: string; brokerOwnership: string }> {
    try {
      const grant = [...this.live.values()].find(
        item => pathKey(item.vault) === pathKey(path.resolve(vault)),
      );
      if (grant) {
        const endpoint = await this.registeredEndpoint(vault, grant.clientId);
        if (endpoint?.fingerprint === grant.fingerprint) {
          let connection: BrokerClient | undefined;
          try {
            connection = await this.openPipe(endpoint, grant.verifier, randomUUID());
            const status = object(await connection.call("status"));
            return {
              serviceState: text(status.serviceStatus),
              brokerOwnership: text(status.ownership),
            };
          } catch {
            // A stopped or replacing broker is diagnosed by the verified controller below.
          } finally {
            if (connection) {
              await connection.call("disconnect").catch(() => undefined);
              connection.close();
            }
          }
        }
      }
      const result = object(await this.controller("status", ["--vault", vault]));
      if (result.runtime === null)
        return {
          serviceState: text(result.offlineState),
          brokerOwnership: "NOT_CHECKED",
        };
      const runtime = object(result.runtime);
      return {
        serviceState: text(runtime.serviceStatus),
        brokerOwnership: text(runtime.ownership),
      };
    } catch (error) {
      if (error instanceof BrokerError && error.code === "vault-not-registered")
        return { serviceState: "NOT_REGISTERED", brokerOwnership: "NOT_CHECKED" };
      return { serviceState: "UNAVAILABLE", brokerOwnership: "NOT_CHECKED" };
    }
  }
  async prepareExport(
    vault: string,
    clientId: string,
    operationId: string,
    observedVaultId: string | null,
  ): Promise<string> {
    requireValue(!this.existingAuthorizationOnly, "access-denied");
    const installation = await this.inspect();
    if (
      !installation.installedApiLevel ||
      ApiDecimal.parse(installation.installedApiLevel).compare(ApiDecimal.parse("3.1")) <
        0
    ) {
      // Older controllers can still create unused paths or resume this client's own grant.
      if (observedVaultId) {
        requireValue(
          await exists(this.clientFile(observedVaultId, clientId)),
          "export-component-upgrade-required",
        );
        return observedVaultId;
      }
      requireValue(
        (await this.status(vault)).serviceState === "NOT_REGISTERED",
        "export-component-upgrade-required",
      );
      const registered = object(
        await this.controller("register-vault", ["--vault", vault, "--no-relocate"]),
      );
      return id(registered.vaultId);
    }
    const result = object(
      await this.controller("prepare-export", [
        "--vault",
        vault,
        "--client-id",
        id(clientId),
        "--operation",
        id(operationId),
        ...(observedVaultId ? ["--observed-id", id(observedVaultId)] : []),
      ]),
    );
    const current = id(result.vaultId);
    if (result.retiredVaultId) {
      const old = id(result.retiredVaultId);
      requireValue(
        old !== current && /^[0-9a-f]{32}$/.test(old),
        "vault-identity-mismatch",
      );
      await this.forgetVaultGrants(old);
    }
    return current;
  }
  private async forgetVaultGrants(old: string) {
    if (await exists(this.clientDirectory))
      for (const file of await readdir(this.clientDirectory)) {
        if (file.startsWith(old + ".") && file.endsWith(grantExtension))
          await this.forgetGrant(old, file.slice(old.length + 1, -6));
      }
  }
  async clearExportTarget(
    vault: string,
    clientId: string,
    operationId: string,
    vaultId: string,
  ) {
    requireValue(
      !this.existingAuthorizationOnly && /^[0-9a-f]{32}$/.test(vaultId),
      "access-denied",
    );
    const reply = object(
      await this.controller("clear-export", [
        "--vault",
        vault,
        "--client-id",
        id(clientId),
        "--operation",
        id(operationId),
        "--observed-id",
        vaultId,
      ]),
    );
    requireValue(reply.cleared === true, "controller-command-failed");
    await this.forgetVaultGrants(vaultId);
  }
  async install(): Promise<void> {
    await this.controller(
      "install-local",
      ["--source", this.localPackageDirectory],
      undefined,
      this.localPackageDirectory,
    );
  }
  async checkRelease(): Promise<void> {
    await this.release.check();
  }
  async installRelease(cachedOnly = false): Promise<void> {
    const installed = await this.inspect();
    return this.release.withPackage(
      async (directory, hash) => {
        await this.controller(
          "install-local",
          ["--source", directory],
          undefined,
          directory,
          hash,
        );
      },
      !cachedOnly,
      installed.installState === "installed" ? installed.installedVersion : null,
    );
  }
  async uninstall(): Promise<void> {
    if ((await this.releaseStatus()).cachedVersion) {
      await this.release.withPackage(async (directory, hash) => {
        await this.controller("uninstall", [], undefined, directory, hash);
      }, false);
      return;
    }
    if ((await this.inspectPackage()) === "ready") {
      await this.controller("uninstall", [], undefined, this.localPackageDirectory);
      return;
    }
    // Older clients cached only the ZIP. Use an external copy of the registered
    // installation for offline removal when a signed cache is not available.
    const installed = await this.inspect();
    requireValue(
      installed.installState === "installed" && installed.installationDirectory,
      "component-not-installed",
    );
    const registration = object(
      parseJson(await readFile(path.join(this.home, "installation.json"))),
    );
    requireValue(
      registration.directory === installed.installationDirectory,
      "installation-changed",
    );
    const stage = await mkdtemp(path.join(tmpdir(), "astra-broker-uninstall-"));
    try {
      await cp(installed.installationDirectory, stage, { recursive: true });
      await this.controller(
        "uninstall",
        [],
        undefined,
        stage,
        text(registration.manifestHash),
      );
    } finally {
      await rm(stage, { recursive: true, force: true, maxRetries: 3 });
    }
  }
  async relocateVault(
    previous: string,
    directory: string,
    vaultId: string,
    storageVersion: string,
  ): Promise<void> {
    requireValue(!this.existingAuthorizationOnly, "access-denied");
    await this.controller("register-vault", [
      "--vault",
      directory,
      "--previous-root",
      previous,
      "--vault-id",
      id(vaultId),
      "--storage-version",
      id(storageVersion),
    ]);
  }
  private clientFile(vaultId: string, clientId: string): string {
    return path.join(
      this.clientDirectory,
      id(vaultId) + "." + id(clientId) + grantExtension,
    );
  }
  async forgetGrant(vaultId: string, clientId: string): Promise<void> {
    const file = this.clientFile(vaultId, clientId);
    const pending = [
      this.grants.get(file + ":grant"),
      this.grants.get(file + ":upgrade"),
    ];
    this.clearAuthorization(file);
    await Promise.allSettled(pending);
    await rm(file, { force: true });
  }
  async revokeGrant(vault: string, vaultId: string, clientId: string): Promise<void> {
    requireValue(!this.existingAuthorizationOnly, "access-denied");
    const manifest = object(parseJson(await readFile(path.join(vault, "manifest.json"))));
    requireValue(manifest.vaultId === vaultId, "vault-identity-mismatch");
    await this.controller("ensure-running", ["--vault", vault]);
    await this.controller("rpc", ["--vault", vault, "--admin"], {
      method: "revokeClient",
      params: { clientId: id(clientId) },
    });
    this.clearAuthorization(this.clientFile(vaultId, clientId));
  }
  private clearAuthorization(file: string) {
    this.authorizationGenerations.set(file, ++this.authorizationSequence);
    this.dropLive(file);
    this.grants.delete(file + ":upgrade");
    this.grants.delete(file + ":grant");
  }
  private async authorize(
    vault: string,
    clientFile: string,
    clientId: string,
    upgrade: boolean,
  ): Promise<void> {
    const present = await exists(clientFile);
    if (this.existingAuthorizationOnly) {
      requireValue(present, "access-denied");
      return;
    }
    const previousScopes = [
      "initialize",
      "import",
      "handoff",
      "describe",
      "read",
      "events",
      "update",
    ];
    const grant = {
      clientId,
      scopes: [...previousScopes, "create", "delete"],
      credentialIds: [],
      allCredentials: true,
    };
    if (present) {
      if (upgrade)
        await this.controller("rpc", ["--vault", vault, "--admin"], {
          method: "updateClientGrant",
          params: { ...grant, previousScopes },
        });
    } else {
      requireValue(!upgrade, "access-denied");
      await this.controller("grant", ["--vault", vault, "--out", clientFile], grant);
    }
  }
  private async requireInstalled() {
    const installed = await this.inspect();
    requireValue(installed.installState !== "incompatible", "component-incompatible");
    requireValue(
      installed.installState === "installed" &&
        installed.installationDirectory &&
        installed.installedVersion,
      "component-not-installed",
    );
  }
  private async prepareGrant(
    vault: string,
    clientFile: string,
    clientId: string,
    upgrade = false,
  ): Promise<void> {
    const key = clientFile + (upgrade ? ":upgrade" : ":grant");
    let pending = this.grants.get(key);
    if (pending) return pending;
    pending = this.authorize(vault, clientFile, clientId, upgrade);
    this.grants.set(key, pending);
    try {
      await pending;
    } finally {
      if (this.grants.get(key) === pending) this.grants.delete(key);
    }
  }

  private dropLive(file: string) {
    this.live.get(file)?.verifier.fill(0);
    this.live.delete(file);
  }

  /** Only an already registered, running vault can skip starting a native controller. */
  private async registeredEndpoint(
    vault: string,
    clientId: string,
  ): Promise<RegisteredEndpoint | undefined> {
    const root = path.resolve(vault);
    try {
      const [location, maintenance, journal, manifestBytes] = await Promise.all([
        realpath(root),
        exists(path.join(this.home, "maintenance.json")),
        exists(path.join(this.home, "install-journal.json")),
        readFile(path.join(root, "manifest.json")),
      ]);
      if (maintenance || journal) return;
      requireValue(pathKey(location) === pathKey(root), "vault-identity-mismatch");
      const manifest = object(parseJson(manifestBytes));
      const vaultId = id(manifest.vaultId);
      const file = this.clientFile(vaultId, clientId);
      const [registrationBytes, runtimeBytes, installation, ciphertext] =
        await Promise.all([
          readFile(path.join(this.home, "vaults", vaultId + ".json")),
          readFile(path.join(root, "runtime", "endpoint.json")),
          readFile(path.join(this.home, "installation.json")),
          readGrant(file),
        ]);
      const ownerSid = text(manifest.ownerSid);
      const registration = object(parseJson(registrationBytes));
      requireValue(
        manifest.layoutVersion === 1 &&
          registration.vaultId === vaultId &&
          registration.ownerSid === ownerSid &&
          registration.directoryIdentity === manifest.directoryIdentity &&
          pathKey(path.resolve(text(registration.root))) === pathKey(root),
        "vault-identity-mismatch",
      );
      // Process start ticks in this local hint can exceed JS safe integers. Only the generation
      // is used, and is checked against the mutually authenticated protocol greeting below.
      const runtime = object(JSON.parse(runtimeBytes.toString("utf8")));
      if (
        !runtime.generation ||
        ["FAILED", "STOPPED", "STARTING"].includes(String(runtime.state))
      )
        return;
      const generation = id(runtime.generation);
      const fingerprint = createHash("sha256")
        .update(manifestBytes)
        .update(registrationBytes)
        .update(runtimeBytes)
        .update(installation)
        .update(ciphertext)
        .digest("hex");
      return {
        vault: root,
        vaultId,
        ownerSid,
        generation,
        clientId,
        file,
        ciphertext,
        fingerprint,
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
  }

  private async openPipe(
    endpoint: RegisteredEndpoint,
    verifier: Buffer,
    instanceId: string,
  ) {
    const signingKey = Buffer.from(verifier);
    let connection: BrokerClient;
    try {
      connection = await BrokerClient.connect({
        vaultId: endpoint.vaultId,
        ownerSid: endpoint.ownerSid,
        clientId: endpoint.clientId,
        instanceId,
        verifier: signingKey,
      });
    } finally {
      signingKey.fill(0);
    }
    if (connection.generation !== endpoint.generation) {
      connection.close();
      throw new BrokerError("broker-generation-changed");
    }
    return connection;
  }

  private async connectRegistered(
    endpoint: RegisteredEndpoint,
    instanceId: string,
    preflight: boolean,
  ): Promise<BrokerConnection> {
    const { file, vault, clientId, fingerprint } = endpoint;
    const generation = this.authorizationGenerations.get(file);
    let grant = this.live.get(file);
    if (grant && grant.fingerprint !== fingerprint) {
      this.dropLive(file);
      grant = undefined;
    }
    const reused = grant !== undefined;
    if (!grant) {
      if (preflight) await this.requireInstalled();
      const verifier = await grantVerifier(
        endpoint.ciphertext,
        endpoint.vaultId,
        endpoint.ownerSid,
        clientId,
      );
      grant = { vault, clientId, fingerprint, verifier, connections: 0 };
    }
    let pipe: BrokerClient | undefined;
    grant.connections++;
    try {
      pipe = await this.openPipe(endpoint, grant.verifier, instanceId);
      let connection = pipe;
      const checked = await this.registeredEndpoint(vault, clientId);
      requireValue(checked?.fingerprint === fingerprint, "client-identity-mismatch");
      requireValue(
        generation === this.authorizationGenerations.get(file),
        "access-denied",
      );
      const current = this.live.get(file);
      requireValue(!reused || current === grant, "client-identity-mismatch");
      if (current && current !== grant) {
        requireValue(current.fingerprint === fingerprint, "broker-generation-changed");
        grant.connections--;
        if (!grant.connections) grant.verifier.fill(0);
        grant = current;
        grant.connections++;
      }
      this.live.set(file, grant);
      const held = grant;
      let closed = false;
      const release = () => {
        if (closed) return;
        closed = true;
        if (--held.connections === 0 && this.live.get(file) === held) this.dropLive(file);
      };
      const observeClose = (socket: BrokerClient) =>
        socket.onClose(() => {
          if (socket === connection) release();
        });
      observeClose(connection);
      let repairAttempted = false;
      let tail: Promise<void> = Promise.resolve();
      const call = async (method: string, params?: unknown): Promise<unknown> => {
        requireValue(!closed, "broker-disconnected");
        if (this.live.get(file) !== held) {
          connection.close();
          throw new BrokerError("access-denied");
        }
        try {
          return await connection.call(method, params);
        } catch (error) {
          const needsNewScope =
            method === "createCredential" ||
            (method === "commitUpdate" &&
              params &&
              typeof params === "object" &&
              "delete" in params &&
              params.delete === true);
          if (
            this.existingAuthorizationOnly ||
            repairAttempted ||
            !needsNewScope ||
            !(error instanceof BrokerError) ||
            error.code !== "forbidden"
          )
            throw error;
          const stillCurrent = async () => {
            const latest = await this.registeredEndpoint(vault, clientId);
            requireValue(
              !closed &&
                this.live.get(file) === held &&
                latest?.fingerprint === fingerprint,
              "client-identity-mismatch",
            );
          };
          await stillCurrent();
          await this.prepareGrant(vault, file, clientId, true);
          await stillCurrent();
          const next = await this.openPipe(endpoint, held.verifier, instanceId);
          if (closed || this.live.get(file) !== held) {
            next.close();
            throw new BrokerError("client-closed");
          }
          const previous = connection;
          connection = next;
          observeClose(next);
          previous.close();
          repairAttempted = true;
          return next.call(method, params);
        }
      };
      return {
        call: (method, params) => {
          const result = tail.then(() => call(method, params));
          tail = result.then(
            () => undefined,
            () => undefined,
          );
          return result;
        },
        close: () => {
          release();
          connection.close();
        },
      };
    } catch (error) {
      pipe?.close();
      if (--grant.connections === 0) {
        if (this.live.get(file) === grant) this.dropLive(file);
        else grant.verifier.fill(0);
      }
      throw error;
    }
  }

  async connect(
    vault: string,
    clientId: string,
    instanceId: string,
    options?: { existingGrantOnly?: boolean },
  ): Promise<BrokerConnection> {
    const started = this.authorizationSequence;
    requireValue(brokerRid(), "platform-feature-unavailable");
    const active = await this.registeredEndpoint(vault, clientId);
    if (active) {
      requireValue(
        (this.authorizationGenerations.get(active.file) ?? 0) <= started,
        "access-denied",
      );
      try {
        return await this.connectRegistered(active, instanceId, true);
      } catch (error) {
        if (
          !(error instanceof BrokerError) ||
          !/^broker-(?:disconnected|pipe-|handshake-|generation-changed|request-timeout)/.test(
            error.code,
          )
        )
          throw error;
      }
    }
    const existingOnly =
      this.existingAuthorizationOnly || options?.existingGrantOnly === true;
    const webManifest = existingOnly
      ? object(parseJson(await readFile(path.join(vault, "manifest.json"))))
      : undefined;
    if (webManifest)
      requireValue(
        await exists(this.clientFile(id(webManifest.vaultId), clientId)),
        "access-denied",
      );
    const registration =
      webManifest ??
      object(
        await this.controller("register-vault", ["--vault", vault, "--no-relocate"]),
      );
    const vaultId = id(registration.vaultId);
    requireValue(
      existingOnly ||
        pathKey(path.resolve(text(registration.root))) === pathKey(path.resolve(vault)),
      "vault-identity-mismatch",
    );
    const file = this.clientFile(vaultId, clientId);
    const generation = this.authorizationGenerations.get(file);
    requireValue((generation ?? 0) <= started, "access-denied");
    await this.controller("ensure-running", ["--vault", vault]);
    requireValue(generation === this.authorizationGenerations.get(file), "access-denied");
    if (!existingOnly) await this.prepareGrant(vault, file, clientId);
    const endpoint = await this.registeredEndpoint(vault, clientId);
    requireValue(generation === this.authorizationGenerations.get(file), "access-denied");
    requireValue(endpoint && endpoint.vaultId === vaultId, "vault-identity-mismatch");
    return this.connectRegistered(endpoint, instanceId, false);
  }
}

export { DesktopBrokerHost as WindowsBrokerHost };
