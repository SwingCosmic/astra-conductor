import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { THEME_PRESETS, type ProductThemeScope } from "../src/theme/registry";

const themeDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src/theme");
const stylesIndexPath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../src/styles/index.scss",
);

interface CssRuleBlock {
  selectors: string[];
  declarations: Record<string, string>;
}

function parseCssBlocks(css: string): CssRuleBlock[] {
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const blocks: CssRuleBlock[] = [];
  const ruleRegex = /([^{}]+)\{([^{}]*)\}/g;
  let match: RegExpExecArray | null;
  while ((match = ruleRegex.exec(withoutComments)) !== null) {
    const selectors = match[1]
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const declarations: Record<string, string> = {};
    for (const part of match[2].split(";")) {
      const colon = part.indexOf(":");
      if (colon === -1) continue;
      const prop = part.slice(0, colon).trim();
      const val = part.slice(colon + 1).trim();
      if (prop.startsWith("--") && val) {
        declarations[prop] = val;
      }
    }
    blocks.push({ selectors, declarations });
  }
  return blocks;
}

function parseHexRgb(hex: string): [number, number, number] {
  const normalized = hex.trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(normalized)) {
    throw new Error(`Expected 6-digit hex color, received: "${hex}"`);
  }
  return [
    Number.parseInt(normalized.slice(0, 2), 16),
    Number.parseInt(normalized.slice(2, 4), 16),
    Number.parseInt(normalized.slice(4, 6), 16),
  ];
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = parseHexRgb(hex).map((channel) => {
    const srgb = channel / 255;
    return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(foreground: string, background: string): number {
  const l1 = relativeLuminance(foreground);
  const l2 = relativeLuminance(background);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function resolveVar(tokens: Record<string, string>, tokenName: string, depth = 0): string {
  if (depth > 8) throw new Error(`Circular CSS variable reference at ${tokenName}`);
  const value = tokens[tokenName];
  if (!value) throw new Error(`Missing CSS token ${tokenName}`);
  const refMatch = /^var\((--[a-z0-9-]+)\)$/.exec(value);
  if (refMatch) return resolveVar(tokens, refMatch[1], depth + 1);
  return value;
}

function loadThemeCascade(): {
  tokensCss: string;
  upstreamCss: string;
  defaultCss: string;
  allBlocks: CssRuleBlock[];
} {
  const tokensCss = readFileSync(path.join(themeDir, "tokens.css"), "utf8");
  const upstreamCss = readFileSync(path.join(themeDir, "presets/upstream.css"), "utf8");
  const defaultCss = readFileSync(path.join(themeDir, "presets/default.css"), "utf8");
  return {
    tokensCss,
    upstreamCss,
    defaultCss,
    allBlocks: [
      ...parseCssBlocks(tokensCss),
      ...parseCssBlocks(upstreamCss),
      ...parseCssBlocks(defaultCss),
    ],
  };
}

function collectTokensFor(
  blocks: CssRuleBlock[],
  selectorOrder: readonly string[],
): Record<string, string> {
  const resolved: Record<string, string> = {};
  for (const targetSelector of selectorOrder) {
    for (const block of blocks) {
      if (block.selectors.includes(targetSelector)) {
        Object.assign(resolved, block.declarations);
      }
    }
  }
  return resolved;
}

describe("theme contrast & default baseline guarantees", () => {
  const { upstreamCss, defaultCss, allBlocks } = loadThemeCascade();

  it("keeps legacy light baseline archived in standalone legacy.css and sets :root defaults to Default Light", () => {
    const legacyPath = path.join(themeDir, "legacy.css");
    expect(existsSync(legacyPath)).toBe(true);
    const legacyCss = readFileSync(legacyPath, "utf8");
    expect(legacyCss).toContain("--bg-canvas: #f4f6fa;");
    expect(legacyCss).toContain("--brand-accent: #1475f7;");

    const stylesIndex = readFileSync(stylesIndexPath, "utf8");
    expect(stylesIndex).not.toContain("legacy");
    expect(stylesIndex).toContain('@use "../theme/tokens";');
    expect(stylesIndex).toContain('@use "../theme/presets/upstream";');
    expect(stylesIndex).toContain('@use "../theme/presets/default";');

    const rootPolyQuota = collectTokensFor(allBlocks, [":root"]);
    const defaultLightPolyQuota = collectTokensFor(allBlocks, [
      ":root",
      ':root[data-color-scheme="light"]',
      ':root[data-theme="default-light"]',
      ':root[data-theme="default-light"][data-product="polyquota"]',
    ]);
    for (const token of [
      "--bg-canvas",
      "--surface",
      "--surface-subtle",
      "--text-primary",
      "--text-secondary",
      "--text-muted",
      "--border",
      "--brand-accent",
      "--brand-hover",
      "--brand-text",
      "--brand-selected",
      "--brand-soft",
    ]) {
      expect(rootPolyQuota[token], token).toBe(defaultLightPolyQuota[token]);
    }

    const rootGraphAgent = collectTokensFor(allBlocks, [
      ":root",
      ':root:not([data-theme])[data-product="graph-agent"]',
    ]);
    const defaultLightGraphAgent = collectTokensFor(allBlocks, [
      ":root",
      ':root[data-color-scheme="light"]',
      ':root[data-theme="default-light"]',
      ':root[data-theme="default-light"][data-product="graph-agent"]',
    ]);
    for (const token of [
      "--brand-accent",
      "--brand-hover",
      "--brand-text",
      "--brand-selected",
      "--brand-soft",
    ]) {
      expect(rootGraphAgent[token], token).toBe(defaultLightGraphAgent[token]);
    }
  });

  it("ensures frozen upstream themes never declare [data-product] overrides", () => {
    const upstreamSelectors = parseCssBlocks(upstreamCss).flatMap((block) => block.selectors);
    expect(upstreamSelectors.some((selector) => selector.includes("data-product"))).toBe(false);
    const defaultSelectors = parseCssBlocks(defaultCss).flatMap((block) => block.selectors);
    for (const preset of THEME_PRESETS) {
      if (preset.usesProductBrand) continue;
      expect(
        defaultSelectors.some((selector) => selector.includes(`[data-theme="${preset.id}"]`)),
      ).toBe(false);
      const pq = collectTokensFor(allBlocks, [
        ":root",
        `:root[data-color-scheme="${preset.scheme}"]`,
        `:root[data-theme="${preset.id}"]`,
        `:root[data-theme="${preset.id}"][data-product="polyquota"]`,
      ]);
      const ga = collectTokensFor(allBlocks, [
        ":root",
        `:root[data-color-scheme="${preset.scheme}"]`,
        `:root[data-theme="${preset.id}"]`,
        `:root[data-theme="${preset.id}"][data-product="graph-agent"]`,
      ]);
      expect(ga, preset.id).toEqual(pq);
    }
  });

  it("meets WCAG 2.1 AA contrast across all registered theme/product combinations", () => {
    const combinations: Array<{
      id: string;
      scheme: "light" | "dark";
      product: ProductThemeScope;
      label: string;
    }> = [];

    for (const preset of THEME_PRESETS) {
      if (preset.usesProductBrand) {
        combinations.push({
          id: preset.id,
          scheme: preset.scheme,
          product: "polyquota",
          label: `${preset.id} (polyquota)`,
        });
        combinations.push({
          id: preset.id,
          scheme: preset.scheme,
          product: "graph-agent",
          label: `${preset.id} (graph-agent)`,
        });
      } else {
        combinations.push({
          id: preset.id,
          scheme: preset.scheme,
          product: "polyquota",
          label: preset.id,
        });
      }
    }

    expect(combinations.length).toBeGreaterThanOrEqual(6);

    for (const combo of combinations) {
      const tokens = collectTokensFor(allBlocks, [
        ":root",
        `:root[data-color-scheme="${combo.scheme}"]`,
        `:root[data-theme="${combo.id}"]`,
        `:root[data-theme="${combo.id}"][data-product="${combo.product}"]`,
      ]);

      const bgCanvas = resolveVar(tokens, "--bg-canvas");
      const surface = resolveVar(tokens, "--surface");
      const textPrimary = resolveVar(tokens, "--text-primary");
      const textSecondary = resolveVar(tokens, "--text-secondary");
      const textMuted = resolveVar(tokens, "--text-muted");
      const textOnBrand = resolveVar(tokens, "--text-on-brand");
      const brandAccent = resolveVar(tokens, "--brand-accent");
      const brandHover = resolveVar(tokens, "--brand-hover");
      const brandText = resolveVar(tokens, "--brand-text");
      const brandSelected = resolveVar(tokens, "--brand-selected");
      const brandSoft = resolveVar(tokens, "--brand-soft");

      expect(
        contrastRatio(textPrimary, surface),
        `${combo.label}: --text-primary vs --surface`,
      ).toBeGreaterThanOrEqual(7.0);
      expect(
        contrastRatio(textPrimary, bgCanvas),
        `${combo.label}: --text-primary vs --bg-canvas`,
      ).toBeGreaterThanOrEqual(6.5);
      expect(
        contrastRatio(textSecondary, surface),
        `${combo.label}: --text-secondary vs --surface`,
      ).toBeGreaterThanOrEqual(5.5);
      expect(
        contrastRatio(textMuted, surface),
        `${combo.label}: --text-muted vs --surface`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(textMuted, bgCanvas),
        `${combo.label}: --text-muted vs --bg-canvas`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(textOnBrand, brandAccent),
        `${combo.label}: --text-on-brand vs --brand-accent`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(textOnBrand, brandHover),
        `${combo.label}: --text-on-brand vs --brand-hover`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(brandText, surface),
        `${combo.label}: --brand-text vs --surface`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(brandText, brandSelected),
        `${combo.label}: --brand-text vs --brand-selected`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(brandText, brandSoft),
        `${combo.label}: --brand-text vs --brand-soft`,
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("meets WCAG 2.1 AA contrast for light and dark status semantic colors", () => {
    const statusGroups = ["success", "warning", "danger", "info", "neutral"] as const;

    for (const scheme of ["light", "dark"] as const) {
      const presetId = scheme === "light" ? "default-light" : "default-dark";
      const tokens = collectTokensFor(allBlocks, [
        ":root",
        `:root[data-color-scheme="${scheme}"]`,
        `:root[data-theme="${presetId}"]`,
      ]);
      const surface = resolveVar(tokens, "--surface");

      for (const group of statusGroups) {
        const fg = resolveVar(tokens, `--status-${group}-fg`);
        const bg = resolveVar(tokens, `--status-${group}-bg`);
        expect(
          contrastRatio(fg, bg),
          `${scheme} --status-${group}-fg vs -bg`,
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          contrastRatio(fg, surface),
          `${scheme} --status-${group}-fg vs --surface`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});
