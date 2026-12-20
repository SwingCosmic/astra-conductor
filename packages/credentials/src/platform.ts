import path from "node:path";
import { lstat } from "node:fs/promises";
import { BrokerError, requireValue } from "./format.js";

export function brokerRid(platform = process.platform, arch = process.arch) {
  if (platform === "win32" && arch === "x64") return "win-x64";
  if (platform === "linux" && (arch === "x64" || arch === "arm64"))
    return arch === "x64" ? "linux-x64" : "linux-arm64";
  return undefined;
}
export const linux = process.platform === "linux";
export const controllerName = linux ? "brokerctl" : "brokerctl.exe";
export const grantExtension = linux ? ".sskey" : ".dpapi";
export const archiveName = (version: string) =>
  "astra-credential-broker-" + version + "-" + brokerRid() + (linux ? ".tar.gz" : ".zip");

export function brokerRoot(env: NodeJS.ProcessEnv, home: string) {
  const data = env.XDG_DATA_HOME;
  const base = linux
    ? data && path.isAbsolute(data)
      ? data
      : path.join(home, ".local", "share")
    : (env.LOCALAPPDATA ?? path.join(home, "AppData", "Local"));
  return path.join(base, "AstraCredentialBroker");
}

export function linuxSocketPath(suffix: string, env: NodeJS.ProcessEnv) {
  const runtime = env.XDG_RUNTIME_DIR;
  const base = runtime || env.TMPDIR || "/tmp";
  requireValue(path.posix.isAbsolute(base), "insecure-runtime-directory");
  const address = runtime
    ? path.posix.join(base, "astra-credential-broker", "v1-" + suffix)
    : path.posix.join(base, "CoreFxPipe_astra-credentials-v1-" + suffix);
  requireValue(Buffer.byteLength(address) <= 107, "pipe-path-too-long");
  return address;
}

export async function linuxSocket(owner: string, suffix: string) {
  const uid = process.geteuid!();
  requireValue(owner === "uid:" + uid, "invalid-owner");
  const address = linuxSocketPath(suffix, process.env);
  const parent = path.dirname(address);
  const inspect = (file: string) =>
    lstat(file).catch(() => {
      throw new BrokerError("broker-pipe-unavailable");
    });
  if (process.env.XDG_RUNTIME_DIR) {
    for (const dir of [process.env.XDG_RUNTIME_DIR, parent]) {
      const info = await inspect(dir);
      requireValue(
        info.isDirectory() && info.uid === uid && (info.mode & 0o777) === 0o700,
        "insecure-runtime-directory",
      );
    }
  } else {
    const info = await inspect(parent);
    requireValue(
      info.isDirectory() &&
        ((info.uid === uid && !(info.mode & 0o022)) || info.mode & 0o1000),
      "insecure-pipe-directory",
    );
  }
  const socket = await inspect(address);
  requireValue(socket.isSocket() && socket.uid === uid, "invalid-owner");
  return address;
}
