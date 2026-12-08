import { describe, expect, it } from "vitest";
import { providerCatalog } from "@astra-conductor/core/internal";
import { bundledModelPack } from "../src/server/model-pack.js";

describe("bundled model presets & canonical vendor matching", () => {
  it("validates the bundled model pack and scopes openai rate card to canonical providerId openai", () => {
    const pack = bundledModelPack();
    const openaiRateCard = [...pack.rates.values()].find(
      (card) => card.rateCardId === "openai/gpt-4.1-mini/api",
    );
    expect(openaiRateCard).toBeDefined();
    expect(openaiRateCard?.scope?.providerId).toBe("openai");
    expect(openaiRateCard?.scope?.offeringId).toBe("openai-api-key");
  });

  it("matches all 7 primary model vendors directly by canonical providerId", () => {
    const pack = bundledModelPack();
    const presetVendors = new Set(pack.presets.map((preset) => preset.vendor.toLowerCase()));
    const registeredProviders = new Set(providerCatalog.map((descriptor) => descriptor.provider));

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
