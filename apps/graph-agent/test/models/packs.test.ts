import { describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { readModelPackDirectory } from "../../src/server/models/pack.js";
import { type GraphModelSnapshot } from "@astra-conductor/contract/graph-agent";

import { temporaryDirectory, cipher, fixture } from "../helpers/graph-server.js";

describe("2B model packs", () => {
  it("checks all shard digests and manifest references atomically, updates from the admin source, and reopens the selected revision", async () => {
    const directory = await temporaryDirectory();
    const pack = readModelPackDirectory(new URL("../../resources/model-presets/", import.meta.url));
    const next = { ...pack, revision: "fixture-update" };
    const http = { fetch: vi.fn(async () => Response.json(next)) };
    vi.stubEnv("GRAPH_AGENT_MODEL_PACK_URL", "https://packs.example.test/models.json");
    try {
      const graph = await fixture(directory, cipher(), { http });
      const root = "/api/v1/graph-agent/models/";
      const snapshot = async () =>
        (await (await graph.app.request(root + "snapshot")).json()).value as GraphModelSnapshot;
      const change = async (action: string, extra: Record<string, unknown> = {}) =>
        graph.command(root + "packs/change", {
          expectedSettingsRevision: (await snapshot()).settingsRevision,
          action,
          ...extra,
        });
      const initial = await snapshot();
      expect(initial.pack.active).toBe(pack.revision);
      const expanded = structuredClone(pack);
      expanded.revision = "large-local-fixture";
      const file = expanded.files.find((f) => f.path === "families/openai.json")!;
      const example = file.presets[0] as Record<string, unknown>;
      for (let i = 0; i < 140; i++)
        file.presets.push({ ...example, key: "fixture/" + i, modelId: "fixture-" + i });
      // 与校验器同口径：摘要在 {presets, templates?, sources?, rateCards?} 全量上计算。
      file.sha256 = createHash("sha256")
        .update(
          JSON.stringify({
            presets: file.presets,
            ...(file.templates !== undefined && { templates: file.templates }),
            ...(file.sources !== undefined && { sources: file.sources }),
            ...(file.rateCards !== undefined && { rateCards: file.rateCards }),
          }),
        )
        .digest("hex");
      const manifestEntry = expanded.manifest.find((m) => m.path === file.path)!;
      manifestEntry.sha256 = file.sha256;
      expect(Buffer.byteLength(JSON.stringify(expanded))).toBeGreaterThan(65536);
      const imported = await change("import", { pack: expanded });
      expect(imported.status, JSON.stringify((await imported.json()).error)).toBe(200);
      expect((await change("rollback")).status).toBe(200);
      const beforeInvalid = (await snapshot()).settingsRevision;
      expect(
        await (await change("import", { pack: { ...next, files: next.files.slice(1) } })).json(),
      ).toMatchObject({ ok: false });
      const corrupt = structuredClone(next);
      const dataShard = corrupt.files.find((f) => f.presets.length)!;
      (dataShard.presets[0] as { displayName: unknown }).displayName = "tampered";
      expect((await change("import", { pack: corrupt })).status).toBe(400);
      expect((await snapshot()).settingsRevision).toBe(beforeInvalid);
      expect(await (await change("update")).json()).toMatchObject({
        value: { pack: { active: "fixture-update", previous: pack.revision } },
      });
      expect(http.fetch).toHaveBeenCalledTimes(1);
      expect((await change("rollback")).status).toBe(200);
      await graph.services.stop();
      const restored = await fixture(directory, cipher());
      const reopened = await (await restored.app.request(root + "snapshot")).json();
      expect(reopened.value.pack).toMatchObject({
        active: pack.revision,
        previous: "fixture-update",
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
