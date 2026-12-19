import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mount } from "@vue/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import type {
  PublicOfferingDescriptor,
  PublicProviderDescriptor,
} from "@astra-conductor/contract/common";
import {
  BrandGlyph,
  ICON_ASSET_META,
  ProviderMark,
  disposeThemeRuntime,
  initTheme,
  resolveModelIconMeta,
  resolveOfferingIcon,
  resolveProviderIcon,
  setThemeMode,
} from "../src/index";

const sharedUiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(sharedUiRoot, "../..");
const vendorIconDir = path.join(sharedUiRoot, "src", "assets", "icon");
const productIconDir = path.join(repoRoot, "docs", "common", "icon-design");

function assertStrictSvgXml(filePath: string): void {
  const raw = readFileSync(filePath, "utf8");
  expect(raw, `${filePath} should contain an <svg> root with viewBox`).toMatch(
    /<svg\b[^>]*\bviewBox="[^"]+"/,
  );
  expect(raw.trim(), `${filePath} should end with </svg>`).toMatch(/<\/svg>$/);
  for (const match of raw.matchAll(/<!--([\s\S]*?)-->/g)) {
    const body = match[1] ?? "";
    expect(body, `${filePath} comment must not contain '--' (XML 1.0)`).not.toContain(
      "--",
    );
    expect(body.endsWith("-"), `${filePath} comment must not end with '-'`).toBe(false);
  }
}

describe("icon dark/light adaptation, provider icon fallback and SVG XML hygiene", () => {
  afterEach(() => {
    disposeThemeRuntime();
  });

  it("ensures every built-in vendor SVG and product master SVG is valid XML 1.0", () => {
    const vendorSvgs = readdirSync(vendorIconDir).filter(file => file.endsWith(".svg"));
    expect(vendorSvgs).toContain("opencode-dark.svg");
    expect(vendorSvgs).toContain("kimi-dark.svg");
    for (const file of vendorSvgs) {
      assertStrictSvgXml(path.join(vendorIconDir, file));
    }

    const productSvgs = readdirSync(productIconDir).filter(file => file.endsWith(".svg"));
    expect(productSvgs).toContain("polyquota.svg");
    expect(productSvgs).toContain("graphagent.svg");
    for (const file of productSvgs) {
      assertStrictSvgXml(path.join(productIconDir, file));
    }
  });

  it("renders monochrome icons via CSS mask-image and switches dual-variant icons with theme polarity", async () => {
    initTheme({ product: "polyquota", storage: null, matchMedia: null, root: null });
    setThemeMode("light");

    const mono = mount(BrandGlyph, {
      props: { icon: ICON_ASSET_META.openai!.light },
    });
    expect(mono.find(".brand-glyph--mask").exists()).toBe(true);
    expect(mono.find("img").exists()).toBe(false);
    mono.unmount();

    const dual = mount(BrandGlyph, {
      props: { icon: ICON_ASSET_META.opencode!.light },
    });
    expect(dual.find("img").attributes("src")).toBe(ICON_ASSET_META.opencode!.light);

    setThemeMode("dark");
    await dual.vm.$nextTick();
    expect(dual.find("img").attributes("src")).toBe(ICON_ASSET_META.opencode!.dark);
    dual.unmount();
  });

  it("never borrows child offering icons for providers and degrades unknown iconKeys cleanly", () => {
    const googleProvider: PublicProviderDescriptor = {
      provider: "google",
      displayName: "Google",
      iconKey: "google",
      offerings: [
        {
          id: "antigravity",
          provider: "google",
          displayName: "Antigravity",
          iconKey: "antigravity",
          authMethods: [],
          plans: [],
        },
        {
          id: "gemini-api-key",
          provider: "google",
          displayName: "Gemini API",
          iconKey: "gemini",
          authMethods: [],
          plans: [],
        },
      ],
    };
    const missingProvider: PublicProviderDescriptor = {
      provider: "mystery-vendor",
      displayName: "Mystery Vendor",
      iconKey: "nonexistent-brand",
      offerings: [
        {
          id: "mystery-sub",
          provider: "mystery-vendor",
          displayName: "Mystery Sub",
          iconKey: "claude",
          authMethods: [],
          plans: [],
        },
      ],
    };
    expect(resolveProviderIcon(missingProvider)).toBeUndefined();
    expect(resolveProviderIcon({ iconKey: "toString" })).toBeUndefined();

    // Offering without its own asset falls back to same provider's iconKey, or undefined if neither exists.
    const offeringWithoutKey: PublicOfferingDescriptor = {
      id: "google-extra",
      provider: "google",
      displayName: "Google Extra",
      authMethods: [],
      plans: [],
    };
    expect(resolveOfferingIcon(offeringWithoutKey, googleProvider)).toMatch(
      /google\.svg$/,
    );
    expect(resolveOfferingIcon(offeringWithoutKey, missingProvider)).toBeUndefined();

    const mark = mount(ProviderMark, {
      props: {
        name: missingProvider.displayName,
        icon: resolveProviderIcon(missingProvider),
      },
    });
    expect(mark.classes()).toContain("is-fallback");
    expect(mark.text()).toBe("M");
    expect(mark.find("img").exists()).toBe(false);
    mark.unmount();
  });

  it("registers all supplemented brand/family icons and resolves model icon fallback chain", () => {
    const requiredKeys = [
      "openai",
      "claude",
      "gemini",
      "google",
      "deepseek",
      "kimi",
      "grok",
      "zai",
      "qwen",
      "cohere",
      "alibaba",
      "minimax",
      "meta",
      "mimo",
    ];
    for (const key of requiredKeys) {
      expect(
        ICON_ASSET_META[key],
        `ICON_ASSET_META should register '${key}'`,
      ).toBeDefined();
    }
    expect(ICON_ASSET_META.qwen?.kind).toBe("monochrome");
    expect(ICON_ASSET_META.qwen?.plate).toBe("theme");
    expect(ICON_ASSET_META.mimo?.kind).toBe("self-backed");
    expect(ICON_ASSET_META.mimo?.plate).toBe("none");
    expect(ICON_ASSET_META.cohere?.kind).toBe("color");
    expect(ICON_ASSET_META.alibaba?.kind).toBe("color");
    expect(ICON_ASSET_META.minimax?.kind).toBe("color");
    expect(ICON_ASSET_META.meta?.kind).toBe("color");

    // 1. Model family icon takes priority over provider icon
    expect(
      resolveModelIconMeta({ familyIconKey: "claude" }, ICON_ASSET_META.openrouter),
    ).toBe(ICON_ASSET_META.claude);
    // 2. Missing/unsupplemented family icon falls back to provider icon
    expect(
      resolveModelIconMeta({ familyIconKey: "hunyuan" }, ICON_ASSET_META.openrouter),
    ).toBe(ICON_ASSET_META.openrouter);
    expect(resolveModelIconMeta({ familyIconKey: null }, ICON_ASSET_META.openai)).toBe(
      ICON_ASSET_META.openai,
    );
    // 3. No family icon and no provider icon returns undefined (ProviderMark initial fallback)
    expect(
      resolveModelIconMeta({ familyIconKey: "microsoft" }, undefined),
    ).toBeUndefined();
    expect(resolveModelIconMeta(null, null)).toBeUndefined();
  });
});
