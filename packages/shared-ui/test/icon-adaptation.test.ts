import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mount } from "@vue/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import {
  AppShell,
  BrandGlyph,
  ICON_ASSET_META,
  ProviderMark,
  RichSelect,
  StartupUpgradeOverlay,
  TagToggleGroup,
  disposeThemeRuntime,
  initTheme,
  resolveCustomProviderIcon,
  resolveIconDisplay,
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
  expect(raw, `${filePath} should contain an <svg> root`).toMatch(/<svg[\s>]/);
  expect(raw, `${filePath} should close </svg>`).toContain("</svg>");
  for (const match of raw.matchAll(/<!--([\s\S]*?)-->/g)) {
    const body = match[1] ?? "";
    expect(body, `${filePath} comment must not contain '--' (XML 1.0)`).not.toContain("--");
    expect(body.endsWith("-"), `${filePath} comment must not end with '-'`).toBe(false);
  }
}

describe("icon dark/light adaptation and SVG XML hygiene", () => {
  afterEach(() => {
    disposeThemeRuntime();
  });

  it("ensures every built-in vendor SVG and product master SVG is valid XML 1.0", () => {
    const vendorSvgs = readdirSync(vendorIconDir).filter((file) => file.endsWith(".svg"));
    expect(vendorSvgs).toContain("opencode-dark.svg");
    expect(vendorSvgs).toContain("kimi-dark.svg");
    for (const file of vendorSvgs) {
      assertStrictSvgXml(path.join(vendorIconDir, file));
    }

    const productSvgs = readdirSync(productIconDir).filter((file) => file.endsWith(".svg"));
    expect(productSvgs).toContain("polyquota.svg");
    expect(productSvgs).toContain("graphagent.svg");
    for (const file of productSvgs) {
      assertStrictSvgXml(path.join(productIconDir, file));
    }
  });

  it("classifies built-in icon metadata and resolves light/dark variants accurately", () => {
    for (const key of [
      "openai",
      "codex",
      "anthropic",
      "xai",
      "grok",
      "moonshot",
      "github",
      "copilot",
      "api-key",
    ]) {
      expect(ICON_ASSET_META[key]?.kind).toBe("monochrome");
      expect(ICON_ASSET_META[key]?.plate).toBe("theme");
    }

    expect(ICON_ASSET_META.zai?.kind).toBe("self-backed");
    expect(ICON_ASSET_META.zai?.plate).toBe("none");
    expect(ICON_ASSET_META.kimi?.kind).toBe("self-backed");
    expect(ICON_ASSET_META.kimi?.plate).toBe("none");
    expect(ICON_ASSET_META.kimi?.dark).toBeTruthy();

    expect(ICON_ASSET_META.opencode?.kind).toBe("color");
    expect(ICON_ASSET_META.opencode?.plate).toBe("theme");
    expect(ICON_ASSET_META.opencode?.dark).toBeTruthy();

    const opencodeLight = resolveProviderIcon({ iconKey: "opencode" }, "light");
    const opencodeDark = resolveProviderIcon({ iconKey: "opencode" }, "dark");
    expect(opencodeLight).toBeTruthy();
    expect(opencodeDark).toBeTruthy();
    expect(opencodeDark).not.toBe(opencodeLight);

    const kimiLight = resolveOfferingIcon({ iconKey: "kimi" }, null, "light");
    const kimiDark = resolveOfferingIcon({ iconKey: "kimi" }, null, "dark");
    expect(kimiLight).toBeTruthy();
    expect(kimiDark).toBeTruthy();
    expect(kimiDark).not.toBe(kimiLight);

    const newApi = resolveCustomProviderIcon({ templateKind: "new-api" });
    expect(resolveIconDisplay(newApi, "dark")).toEqual({
      src: ICON_ASSET_META.newapi?.light,
      kind: "color",
      plate: "theme",
    });

    const externalUrl = "https://example.com/custom-logo.png";
    expect(resolveIconDisplay(externalUrl, "dark")).toEqual({
      src: externalUrl,
      kind: "color",
      plate: "high-contrast",
    });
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

  it("applies container plate strategies across ProviderMark (md/sm), RichSelect, and TagToggleGroup", async () => {
    initTheme({ product: "polyquota", storage: null, matchMedia: null, root: null });
    setThemeMode("dark");

    // Large (md) monochrome -> theme plate + mask glyph
    const mdMono = mount(ProviderMark, {
      props: { name: "OpenAI", icon: ICON_ASSET_META.openai!.light },
    });
    expect(mdMono.classes()).toContain("provider-mark--plate-theme");
    expect(mdMono.find(".brand-glyph--mask").exists()).toBe(true);
    mdMono.unmount();

    // Large (md) self-backed -> no outer plate
    const mdZai = mount(ProviderMark, {
      props: { name: "Z.ai", icon: ICON_ASSET_META.zai!.light },
    });
    expect(mdZai.classes()).toContain("provider-mark--plate-none");
    mdZai.unmount();

    // Small (sm) monochrome -> borderless (plate-none)
    const smMono = mount(ProviderMark, {
      props: { name: "GitHub", icon: ICON_ASSET_META.github!.light, size: "sm" },
    });
    expect(smMono.classes()).toContain("provider-mark--plate-none");
    smMono.unmount();

    // Small (sm) external URL -> high-contrast safety plate
    const smExt = mount(ProviderMark, {
      props: { name: "Custom", icon: "https://example.com/logo.svg", size: "sm" },
    });
    expect(smExt.classes()).toContain("provider-mark--plate-high-contrast");
    smExt.unmount();

    // RichSelect renders sm ProviderMark without white plate for built-ins, with high-contrast plate for external URLs
    const select = mount(RichSelect, {
      props: {
        modelValue: "openai",
        options: [
          { value: "openai", label: "OpenAI", icon: ICON_ASSET_META.openai!.light, showMark: true },
          {
            value: "ext",
            label: "External",
            icon: "https://example.com/logo.svg",
            showMark: true,
          },
        ],
      },
    });
    await select.get('[role="combobox"]').trigger("click");
    const marks = select.findAll('[role="option"] .provider-mark');
    expect(marks).toHaveLength(2);
    expect(marks[0]?.classes()).toContain("provider-mark--plate-none");
    expect(marks[1]?.classes()).toContain("provider-mark--plate-high-contrast");
    select.unmount();

    // TagToggleGroup renders mask glyph for monochrome and safety plate only for external URLs
    const tags = mount(TagToggleGroup, {
      props: {
        values: [],
        hideStateNote: true,
        options: [
          { value: "openai", label: "OpenAI", icon: ICON_ASSET_META.openai!.light },
          { value: "ext", label: "External", icon: "https://example.com/logo.svg" },
        ],
      },
    });
    const wraps = tags.findAll(".tag-toggle-icon-wrap");
    expect(wraps).toHaveLength(2);
    expect(wraps[0]?.classes()).not.toContain("is-high-contrast");
    expect(wraps[0]?.find(".brand-glyph--mask").exists()).toBe(true);
    expect(wraps[1]?.classes()).toContain("is-high-contrast");
    tags.unmount();
  });

  it("wraps product icons in presentation-layer brand plates in AppShell and StartupUpgradeOverlay", () => {
    const shell = mount(AppShell, {
      props: {
        brand: { name: "GraphAgent", icon: "graphagent.svg", theme: "purple" },
        activeId: "home",
        navigation: [{ id: "home", label: "测试对话", icon: "chat" }],
      },
    });
    const plate = shell.get(".brand-mark-plate");
    expect(plate.attributes("data-product")).toBe("graph-agent");
    expect(plate.find("img.brand-mark").attributes("src")).toBe("graphagent.svg");
    shell.unmount();

    const overlay = mount(StartupUpgradeOverlay, {
      props: {
        brand: { name: "PolyQuota", icon: "polyquota.svg", product: "polyquota" },
        status: {
          phase: "initializing",
          targetBusinessVersion: 2,
          targetCredentialVersion: 2,
          total: 0,
          completed: 0,
          percent: 0,
          currentLabel: "",
        },
        readyToFade: false,
      },
    });
    const splashIcon = overlay.get(".startup-splash-icon");
    expect(splashIcon.attributes("data-product")).toBe("polyquota");
    expect(splashIcon.find("img").attributes("src")).toBe("polyquota.svg");
    overlay.unmount();
  });
});
