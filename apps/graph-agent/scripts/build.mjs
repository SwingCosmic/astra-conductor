import { readdir, rm } from "node:fs/promises";
// Remove obsolete compiled business preload and flat entries from earlier builds.
for (const filename of [
  "platform/node/shell-directory-picker.js",
  "platform/node/directory-picker.exe",
  "platform/node/directory-picker.ilk",
  "platform/node/directory-picker.pdb",
  "main.js",
  "main.js.map",
  "preload.js",
  "preload.js.map",
  "preload.cjs",
  "renderer.js",
  "renderer.js.map",
  "runtime.js",
  "runtime.js.map",
  "import-service.js",
  "import-service.js.map",
  "server/import-service.js",
  "server/import-service.js.map",
  "contract.js",
  "contract.js.map",
])
  await rm(new URL(`../dist/${filename}`, import.meta.url), { force: true });

// tsc leaves old JS and source maps behind when server modules move.
// The desktop package includes dist/**, so exclude outputs without a matching source.
const server = new URL("../dist/server/", import.meta.url);
const sources = new Set(
  await readdir(new URL("../src/server/", import.meta.url), { recursive: true }),
);
for (const file of await readdir(server, { recursive: true })) {
  if (!/\.js(?:\.map)?$/.test(file)) continue;
  if (!sources.has(file.replace(/\.js(?:\.map)?$/, ".ts"))) {
    await rm(new URL(file.replaceAll("\\", "/"), server));
  }
}
