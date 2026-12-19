import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { build } from "esbuild";
import electron from "electron";
import { startServer } from "../dist/platform/node/start-server.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ui = path.resolve(root, "../../apps/polyquota/ui");
const require = createRequire(path.join(root, "package.json"));
const viteRoot = path.dirname(require.resolve("vite/package.json"));
const { createServer } = await import(
  pathToFileURL(path.join(viteRoot, "dist/node/index.js"))
);
const bundles = [
  path.join(root, "dist/protocol-smoke.mjs"),
  path.join(root, "dist/protocol-client.js"),
];
const temporary = await mkdtemp(path.join(tmpdir(), "polyquota-protocol-"));
if (path.dirname(temporary) !== path.resolve(tmpdir()))
  throw new Error("Unexpected temporary path");
let backend;
let vite;
const failures = [];
try {
  await build({
    entryPoints: [path.join(root, "test/protocol-smoke-entry.ts")],
    outfile: bundles[0],
    bundle: true,
    platform: "node",
    format: "esm",
    packages: "external",
  });
  await build({
    stdin: {
      contents:
        'export { HttpPolyQuotaService } from "./http-polyquota-service.ts"; export { FetchServiceTransport } from "@astra-conductor/shared-ui/services";',
      resolveDir: path.join(ui, "src/services"),
      loader: "ts",
    },
    outfile: bundles[1],
    bundle: true,
    platform: "browser",
    format: "iife",
    globalName: "ProtocolClient",
  });
  backend = await startServer({
    port: 0,
    dataDirectory: path.join(temporary, "node"),
    env: {},
    origins: ["http://127.0.0.1:5179"],
  });
  vite = await createServer({
    root: ui,
    configFile: path.join(ui, "vite.config.ts"),
    server: { host: "127.0.0.1", port: 5179, strictPort: true },
    define: {
      "import.meta.env.VITE_POLYQUOTA_MODE": JSON.stringify("web"),
      "import.meta.env.VITE_POLYQUOTA_API_BASE": JSON.stringify(backend.url),
    },
  });
  await vite.listen();
  const url = vite.resolvedUrls.local[0];
  const child = spawn(electron, [path.join(root, "dist/protocol-smoke.mjs")], {
    cwd: root,
    stdio: ["inherit", "inherit", "inherit", "ipc"],
    windowsHide: true,
    env: {
      ...process.env,
      POLYQUOTA_PROTOCOL_DATA: path.join(temporary, "electron"),
      POLYQUOTA_PROTOCOL_VITE: url,
      POLYQUOTA_PROTOCOL_BACKEND: backend.url,
    },
  });
  child.on("message", message => {
    if (message?.type !== "polyquota:test-notification") return;
    void backend.runtime.browserNotifications
      .deliver({ title: "Quota test", body: "Controlled delivery" })
      .then(delivered => {
        if (child.connected)
          child.send({ type: "polyquota:test-notification-result", delivered });
      });
  });
  const timeout = setTimeout(() => {
    console.error("Protocol smoke exceeded 60 seconds");
    child.kill();
  }, 60_000);
  try {
    process.exitCode = await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", code => resolve(code ?? 1));
    });
  } finally {
    clearTimeout(timeout);
  }
} catch (error) {
  failures.push(error);
}

const stopped = await Promise.allSettled([vite?.close(), backend?.stop()]);
const cleanup = await Promise.allSettled(
  bundles.map(filename => rm(filename, { force: true })),
);
for (const result of [...stopped, ...cleanup]) {
  if (result.status === "rejected") failures.push(result.reason);
}
if (stopped.every(result => result.status === "fulfilled")) {
  try {
    await rm(temporary, { recursive: true, force: true });
  } catch (error) {
    failures.push(error);
  }
}
if (failures.length === 1) throw failures[0];
if (failures.length > 1) throw new AggregateError(failures, "Protocol smoke failed");
