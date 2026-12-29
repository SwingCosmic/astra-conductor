import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { graphUiResource } from "../../src/platform/resources.js";

it("allows the bundled Shiki WASM engine while keeping scripts same-origin and disabling JS eval", async () => {
  const root = fileURLToPath(new URL("../../ui/", import.meta.url));
  const response = await graphUiResource(root, "/");
  expect(response.status).toBe(200);
  const policy = response.headers.get("Content-Security-Policy")?.split(/;\s*/);
  expect(policy).toContain("script-src 'self' 'wasm-unsafe-eval'");
  expect(policy).toContain("connect-src 'self'");
});

it("serves Oniguruma with the MIME type required for streaming WASM compilation", async () => {
  const wasm = createRequire(import.meta.url).resolve("shiki/onig.wasm");
  const response = await graphUiResource(path.dirname(wasm), path.basename(wasm));
  expect(response.status).toBe(200);
  expect(response.headers.get("Content-Type")).toBe("application/wasm");
});
