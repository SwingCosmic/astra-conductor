import { modelDisplayName, modelFamily } from "../../src/model-family.js";
import { describe, expect, it } from "vitest";
import { providerCatalog } from "@astra-conductor/core/internal";
import { bundledModelPack, matchPreset } from "../../src/server/models/pack.js";

describe("bundled model presets & canonical vendor matching", () => {
  it("keeps catalog family spelling when generating variant names", () => {
    const { presets, familyNames } = bundledModelPack();
    expect(modelDisplayName("glm-5.3-flashx-legal", familyNames)).toBe(
      "GLM 5.3 Flashx Legal",
    );
    expect(modelDisplayName("deepseek-v4-pro", familyNames)).toBe("DeepSeek V4 Pro");
    expect(modelDisplayName("qwen3.7-max", familyNames)).toBe("Qwen3.7 Max");
    expect(modelDisplayName("provider/glm-9", familyNames)).toBe("provider/GLM 9");
    expect(modelFamily("provider/GLM-9", presets)).toBe("GLM");
    expect(modelFamily("qwen7-max", presets)).toBe("Qwen");
    expect(modelFamily("hy4", presets)).toBe("Hunyuan");
    expect(modelFamily("glmore", presets)).toBeUndefined();
  });

  it.each([
    ["gpt-4.1-mini-2025-04-14", "GPT 4.1 Mini 2025-04-14"],
    ["provider/glm-5.3-2026-01-02-preview", "provider/GLM 5.3 2026-01-02 Preview"],
    ["model-v2-12-03-4b", "Model V2 12-03 4b"],
  ])("keeps hyphens only between numeric words in %s", (id, expected) => {
    expect(modelDisplayName(id, bundledModelPack().familyNames)).toBe(expected);
  });

  it("matches the longest word prefix without splitting version numbers", () => {
    const example = bundledModelPack().presets[0]!;
    const ids = [
      "glm-5.3-flashx-legal",
      "glm-5.3-flashx",
      "glm-5.3-flash",
      "glm-5.3",
      "claude-opus-5",
    ];
    const index = new Map(ids.map(modelId => [modelId, [{ ...example, modelId }]]));
    for (const id of ids.slice(0, 4)) {
      expect(matchPreset(index, ids[0]!)?.modelId).toBe(id);
      index.delete(id);
    }
    expect(matchPreset(index, "claude-opus-5.5")).toBeUndefined();
    expect(matchPreset(index, "claude-opus-51")).toBeUndefined();
    expect(matchPreset(index, "claude-opus-5-latest")?.modelId).toBe("claude-opus-5");
  });

  it("validates the bundled model pack and scopes openai rate card to canonical providerId openai", () => {
    const pack = bundledModelPack();
    const openaiRateCard = [...pack.rates.values()].find(
      card => card.rateCardId === "openai/gpt-4.1-mini/api",
    );
    expect(openaiRateCard).toBeDefined();
    expect(openaiRateCard?.scope?.providerId).toBe("openai");
    expect(openaiRateCard?.scope?.offeringId).toBe("openai-api-key");
  });

  it("matches all 7 primary model vendors directly by canonical providerId", () => {
    const pack = bundledModelPack();
    const presetVendors = new Set(
      pack.presets.map(preset => preset.vendor.toLowerCase()),
    );
    const registeredProviders = new Set(
      providerCatalog.map(descriptor => descriptor.provider),
    );

    for (const vendor of [
      "openai",
      "anthropic",
      "google",
      "zai",
      "xai",
      "moonshot",
      "deepseek",
    ] as const) {
      expect(registeredProviders.has(vendor), `missing provider ${vendor}`).toBe(true);
      expect(presetVendors.has(vendor), `missing preset vendor ${vendor}`).toBe(true);
    }
  });
});
