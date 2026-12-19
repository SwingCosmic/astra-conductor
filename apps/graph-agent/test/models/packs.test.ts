import { describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import {
  bundledModelPack,
  readModelPackDirectory,
  validateModelPack,
} from "../../src/server/models/pack.js";
import { type GraphModelSnapshot } from "@astra-conductor/contract/graph-agent";

import { temporaryDirectory, cipher, fixture } from "../helpers/graph-server.js";

describe("2B model packs", () => {
  it("checks all shard digests and manifest references atomically, updates from the admin source, and reopens the selected revision", async () => {
    const directory = await temporaryDirectory();
    const pack = readModelPackDirectory(
      new URL("../../resources/model-presets/", import.meta.url),
    );
    const next = { ...pack, revision: "fixture-update" };
    const http = { fetch: vi.fn(async () => Response.json(next)) };
    vi.stubEnv("GRAPH_AGENT_MODEL_PACK_URL", "https://packs.example.test/models.json");
    try {
      const graph = await fixture(directory, cipher(), { http });
      const root = "/api/v1/graph-agent/models/";
      const snapshot = async () =>
        (await (await graph.app.request(root + "snapshot")).json())
          .value as GraphModelSnapshot;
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
      const file = expanded.files.find(f => f.path === "families/openai.json")!;
      const example = file.presets[0] as Record<string, unknown>;
      for (let i = 0; i < 140; i++)
        file.presets.push({ ...example, key: "fixture/" + i, modelId: "fixture-" + i });
      // 与校验器同口径：摘要在 {presets, families?, templates?, sources?, rateCards?} 全量上计算。
      file.sha256 = createHash("sha256")
        .update(
          JSON.stringify({
            presets: file.presets,
            ...(file.families !== undefined && { families: file.families }),
            ...(file.templates !== undefined && { templates: file.templates }),
            ...(file.sources !== undefined && { sources: file.sources }),
            ...(file.rateCards !== undefined && { rateCards: file.rateCards }),
          }),
        )
        .digest("hex");
      const manifestEntry = expanded.manifest.find(m => m.path === file.path)!;
      manifestEntry.sha256 = file.sha256;
      expect(Buffer.byteLength(JSON.stringify(expanded))).toBeGreaterThan(65536);
      const imported = await change("import", { pack: expanded });
      expect(imported.status, JSON.stringify((await imported.json()).error)).toBe(200);
      expect((await change("rollback")).status).toBe(200);
      const beforeInvalid = (await snapshot()).settingsRevision;
      expect(
        await (
          await change("import", { pack: { ...next, files: next.files.slice(1) } })
        ).json(),
      ).toMatchObject({ ok: false });
      const corrupt = structuredClone(next);
      const dataShard = corrupt.files.find(f => f.presets.length)!;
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

  it("declares valid iconKeys for all bundled named families across 14 shards, allows presets without family, and remains backward-compatible with legacy v2 packs without families[]", () => {
    const bundled = bundledModelPack();
    const familyShards = bundled.document.files.filter(f =>
      f.path.startsWith("families/"),
    );
    expect(familyShards).toHaveLength(14);

    const presetFamilies = new Set(
      bundled.presets.map(p => p.family).filter((f): f is string => Boolean(f)),
    );
    expect(presetFamilies.size).toBe(14);
    for (const family of presetFamilies) {
      const iconKey = bundled.familyIcons.get(family.toLowerCase());
      expect(iconKey, `bundled family '${family}' should declare iconKey`).toMatch(
        /^[a-z0-9][a-z0-9-]{0,63}$/,
      );
    }
    expect(bundled.familyIcons.get("glm")).toBe("zai");
    expect(bundled.familyIcons.get("qwen")).toBe("qwen");
    expect(bundled.familyIcons.get("gpt")).toBe("openai");
    expect(bundled.familyIcons.get("gpt image")).toBe("openai");
    expect(bundled.familyIcons.get("hunyuan")).toBe("hunyuan");
    expect(bundled.familyIcons.get("minimax")).toBe("minimax");
    expect(bundled.familyIcons.get("mimo")).toBe("mimo");
    expect(bundled.familyIcons.get("muse")).toBe("meta");
    // Standalone/unfamilied presets should not pollute global family list
    expect(bundled.familyIcons.has("rerank")).toBe(false);
    expect(bundled.familyIcons.has("decision")).toBe(false);
    expect(bundled.familyIcons.has("openai")).toBe(false);
    expect(bundled.byKey.get("cohere/rerank-v3.5")?.family).toBeUndefined();
    expect(bundled.byKey.get("microsoft/Microsoft-Decision-1")?.family).toBeUndefined();
    expect(bundled.byKey.get("openai/whisper-1")?.family).toBeUndefined();
    expect(bundled.byKey.get("openai/text-embedding-3-small")?.family).toBeUndefined();
    expect(bundled.byKey.get("openai/gpt-image-1")?.family).toBe("GPT Image");

    // Legacy v2 pack without any families[] fields still validates with empty familyIcons
    const legacy = structuredClone(bundled.document);
    legacy.revision = "legacy-v2-no-families";
    for (const f of legacy.files) {
      delete f.families;
      f.sha256 = createHash("sha256")
        .update(
          JSON.stringify({
            presets: f.presets,
            ...(f.templates !== undefined && { templates: f.templates }),
            ...(f.sources !== undefined && { sources: f.sources }),
            ...(f.rateCards !== undefined && { rateCards: f.rateCards }),
          }),
        )
        .digest("hex");
    }
    legacy.manifest = legacy.files.map(f => ({ path: f.path, sha256: f.sha256 }));
    const validatedLegacy = validateModelPack(legacy);
    expect(validatedLegacy.familyIcons.size).toBe(0);

    // Invalid iconKey slug is rejected
    const badSlug = structuredClone(bundled.document);
    const zaiShard = badSlug.files.find(f => f.path === "families/zai.json")!;
    zaiShard.families = [{ name: "GLM", iconKey: "INVALID_KEY" }];
    zaiShard.sha256 = createHash("sha256")
      .update(
        JSON.stringify({
          presets: zaiShard.presets,
          families: zaiShard.families,
          ...(zaiShard.templates !== undefined && { templates: zaiShard.templates }),
          ...(zaiShard.sources !== undefined && { sources: zaiShard.sources }),
          ...(zaiShard.rateCards !== undefined && { rateCards: zaiShard.rateCards }),
        }),
      )
      .digest("hex");
    badSlug.manifest = badSlug.files.map(f => ({ path: f.path, sha256: f.sha256 }));
    expect(() => validateModelPack(badSlug)).toThrow(/family\.iconKey/);

    // Missing preset.family in declared families[] is rejected
    const missingFamily = structuredClone(bundled.document);
    const googleShard = missingFamily.files.find(f => f.path === "families/google.json")!;
    googleShard.families = [{ name: "Gemini", iconKey: "gemini" }];
    googleShard.sha256 = createHash("sha256")
      .update(
        JSON.stringify({
          presets: googleShard.presets,
          families: googleShard.families,
          ...(googleShard.templates !== undefined && {
            templates: googleShard.templates,
          }),
          ...(googleShard.sources !== undefined && { sources: googleShard.sources }),
          ...(googleShard.rateCards !== undefined && {
            rateCards: googleShard.rateCards,
          }),
        }),
      )
      .digest("hex");
    missingFamily.manifest = missingFamily.files.map(f => ({
      path: f.path,
      sha256: f.sha256,
    }));
    expect(() => validateModelPack(missingFamily)).toThrow(/family\.Lyria/);
  });
});
