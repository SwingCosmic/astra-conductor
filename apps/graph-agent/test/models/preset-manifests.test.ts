import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { temporaryDirectory } from "../helpers/graph-server.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const script = "scripts/refresh-presets-manifest.mjs";
const presets = "resources/presets";
const run = (cwd: string, ...args: string[]) =>
  spawnSync(process.execPath, [script, ...args], { cwd, encoding: "utf8" });

describe("bundled preset manifests", () => {
  it("checks both shipped manifests and keeps the native Qwen tool name", () => {
    const result = run(root, "--check");
    expect(result.status, result.stderr).toBe(0);
    const shard = JSON.parse(
      readFileSync(
        join(root, presets, "provider/alibaba/aliyun-token-plan.json"),
        "utf8",
      ),
    );
    expect(shard.tools).toContainEqual(
      expect.objectContaining({
        name: "web_extractor",
        standardName: "web_extract",
        protocols: ["openai-responses"],
      }),
    );
  });

  it("checks changes without writing and validates both packs before refreshing", async () => {
    const cwd = await temporaryDirectory();
    mkdirSync(join(cwd, "scripts"));
    cpSync(join(root, script), join(cwd, script));
    cpSync(join(root, presets), join(cwd, presets), { recursive: true });
    const path = (file: string) => join(cwd, presets, file);
    const read = (file: string) => readFileSync(path(file), "utf8");
    const model = "model/manifest.json";
    const provider = "provider/manifest.json";
    const shard = "provider/alibaba/aliyun-token-plan.json";
    const before = [read(model), read(provider)];
    const original = read(shard);
    writeFileSync(path("model/families/example.json"), '{"presets":[]}');
    writeFileSync(path(shard), original.replace("网页抓取", "网页提取"));
    const check = run(cwd, "--check");
    expect(check.status).toBe(1);
    expect(check.stderr).toContain("model 清单");
    expect(check.stderr).toContain("provider 清单");
    expect([read(model), read(provider)]).toEqual(before);

    for (const [from, to, field] of [
      ['"web_extract"', '"web extract"', "standardName"],
      ['"openai-responses"', '"openai-images-generations"', "protocols"],
      ['"image_search"', '"web_search"', "name"],
    ]) {
      writeFileSync(path(shard), original.replace(from, to));
      const invalid = run(cwd);
      expect(invalid.status).toBe(1);
      expect(invalid.stderr).toContain("." + field);
      expect([read(model), read(provider)]).toEqual(before);
    }
    writeFileSync(path(shard), original.replace("网页抓取", "网页提取"));
    expect(run(cwd).status).toBe(0);
    expect(read(model)).not.toBe(before[0]);
    expect(read(provider)).not.toBe(before[1]);
    expect(run(cwd, "--check").status).toBe(0);
  });
});
