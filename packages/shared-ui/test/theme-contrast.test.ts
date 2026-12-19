import { existsSync, readFileSync } from "node:fs";
import postcss from "postcss";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  THEME_PRESETS,
  getThemePreview,
  type ProductThemeScope,
} from "../src/theme/registry";
import { extractThemeVariables } from "../src/theme/vite-plugin";

const themeDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../src/theme",
);
const stylesEntryPath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../src/styles/index.ts",
);
const stylesIndexPath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../src/styles/index.scss",
);

interface CssRuleBlock {
  selectors: string[];
  declarations: Record<string, string>;
}

function parseCssBlocks(css: string): CssRuleBlock[] {
  const blocks: CssRuleBlock[] = [];
  postcss.parse(css).walkRules(rule => {
    const declarations: Record<string, string> = {};
    rule.walkDecls(decl => {
      declarations[decl.prop] = decl.value;
    });
    blocks.push({ selectors: rule.selectors, declarations });
  });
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
  const [r, g, b] = parseHexRgb(hex).map(channel => {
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

function resolveVar(
  tokens: Record<string, string>,
  tokenName: string,
  depth = 0,
): string {
  if (depth > 8) throw new Error(`Circular CSS variable reference at ${tokenName}`);
  const value = tokens[tokenName];
  if (!value) throw new Error(`Missing CSS token ${tokenName}`);
  const refMatch = /^var\((--[a-z0-9-]+)\)$/.exec(value);
  if (refMatch) return resolveVar(tokens, refMatch[1], depth + 1);
  return value;
}

function loadThemeCascade() {
  const files = import.meta.glob<{
    id: string;
    enabled?: boolean;
    usesProductBrand?: boolean;
  }>("../src/theme/presets/**/meta.json", { eager: true, import: "default" });
  const all = Object.entries(files).map(([file, meta]) => {
    const metaPath = path.resolve(themeDir, file.slice("../src/theme/".length));
    return { ...meta, metaPath, cssPath: path.join(path.dirname(metaPath), "theme.css") };
  });
  const activePresets = all.filter(p => p.enabled !== false);
  const discovered = {
    tokensPath: path.join(themeDir, "tokens.css"),
    activePresets,
    archivedPresets: all.filter(p => p.enabled === false),
    defaultPresets: activePresets.filter(p => p.usesProductBrand),
    upstreamPresets: activePresets.filter(p => !p.usesProductBrand),
  };
  const tokensCss = readFileSync(discovered.tokensPath, "utf8");
  const upstreamCss = discovered.upstreamPresets
    .map(preset => readFileSync(preset.cssPath, "utf8"))
    .join("\n");
  const defaultCss = discovered.defaultPresets
    .map(preset => readFileSync(preset.cssPath, "utf8"))
    .join("\n");
  return {
    discovered,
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

describe("theme contrast, single-source extraction & baseline guarantees", () => {
  const { discovered, upstreamCss, defaultCss, allBlocks } = loadThemeCascade();

  it("keeps legacy light baseline archived in standalone legacy.css and sets :root defaults to Default Light", () => {
    const legacyPath = path.join(themeDir, "legacy.css");
    expect(existsSync(legacyPath)).toBe(true);
    const legacyCss = readFileSync(legacyPath, "utf8");
    expect(legacyCss).toContain("--bg-canvas: #f4f6fa;");
    expect(legacyCss).toContain("--brand-accent: #1475f7;");

    const stylesEntry = readFileSync(stylesEntryPath, "utf8");
    const stylesIndex = readFileSync(stylesIndexPath, "utf8");
    expect(stylesEntry).not.toContain("legacy");
    expect(stylesIndex).not.toContain("legacy");
    expect(stylesEntry).toContain('import "../theme/tokens.css";');
    expect(stylesEntry).toContain('import "./index.scss";');
    expect(stylesEntry.indexOf('import "../theme/tokens.css";')).toBeLessThan(
      stylesEntry.indexOf('import "./index.scss";'),
    );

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

  it("extracts metadata and preview swatches directly from per-theme folders with CSS as single color source", () => {
    expect(THEME_PRESETS.map(preset => preset.id).sort()).toEqual(
      discovered.activePresets.map(preset => preset.id).sort(),
    );
    expect(discovered.defaultPresets.map(preset => preset.id).sort()).toEqual([
      "default-dark",
      "default-light",
    ]);

    for (const diskPreset of [
      ...discovered.activePresets,
      ...discovered.archivedPresets,
    ]) {
      const rawMeta = readFileSync(diskPreset.metaPath, "utf8");
      // Color literals must live strictly in theme.css, never duplicated in meta.json.
      expect(
        rawMeta,
        `${diskPreset.id}/meta.json should not contain hex colors`,
      ).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      const css = readFileSync(diskPreset.cssPath, "utf8");
      const variables = extractThemeVariables(css, diskPreset.cssPath);
      for (const group of [variables.base, ...Object.values(variables.products)]) {
        expect(Object.keys(group).every(key => !key.startsWith("--"))).toBe(true);
      }
      expect(css, `${diskPreset.id}/theme.css`).toContain(
        `:root[data-theme="${diskPreset.id}"]`,
      );
    }

    for (const preset of THEME_PRESETS) {
      const baseTokens = collectTokensFor(allBlocks, [
        ":root",
        `:root[data-color-scheme="${preset.scheme}"]`,
        `:root[data-theme="${preset.id}"]`,
      ]);
      expect(preset.preview, `${preset.id} base preview`).toEqual({
        canvas: resolveVar(baseTokens, "--bg-canvas"),
        surface: resolveVar(baseTokens, "--surface"),
        accent: resolveVar(baseTokens, "--brand-accent"),
        selected: resolveVar(baseTokens, "--brand-selected"),
        text: resolveVar(baseTokens, "--text-primary"),
      });

      if (preset.usesProductBrand) {
        for (const product of ["polyquota", "graph-agent"] as const) {
          const productTokens = collectTokensFor(allBlocks, [
            ":root",
            `:root[data-color-scheme="${preset.scheme}"]`,
            `:root[data-theme="${preset.id}"]`,
            `:root[data-theme="${preset.id}"][data-product="${product}"]`,
          ]);
          expect(
            getThemePreview(preset, product),
            `${preset.id} (${product}) preview`,
          ).toEqual({
            canvas: resolveVar(productTokens, "--bg-canvas"),
            surface: resolveVar(productTokens, "--surface"),
            accent: resolveVar(productTokens, "--brand-accent"),
            selected: resolveVar(productTokens, "--brand-selected"),
            text: resolveVar(productTokens, "--text-primary"),
          });
        }
      }
    }

    const activeIds = new Set<string>(THEME_PRESETS.map(preset => preset.id));
    expect(discovered.archivedPresets.length).toBeGreaterThan(0);
    for (const archived of discovered.archivedPresets) {
      expect(activeIds.has(archived.id), `${archived.id} should stay hidden`).toBe(false);
    }
  });

  it("ensures independent upstream themes never declare [data-product] overrides", () => {
    const upstreamSelectors = parseCssBlocks(upstreamCss).flatMap(
      block => block.selectors,
    );
    expect(upstreamSelectors.some(selector => selector.includes("data-product"))).toBe(
      false,
    );
    const defaultSelectors = parseCssBlocks(defaultCss).flatMap(block => block.selectors);
    for (const preset of THEME_PRESETS) {
      if (preset.usesProductBrand) continue;
      expect(
        defaultSelectors.some(selector =>
          selector.includes(`[data-theme="${preset.id}"]`),
        ),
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

  it("meets WCAG 2.1 AA contrast across all discovered active theme/product combinations", () => {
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

    expect(combinations.length).toBeGreaterThanOrEqual(4);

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
      const textSubtle = resolveVar(tokens, "--text-subtle");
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
        contrastRatio(textSubtle, surface),
        `${combo.label}: --text-subtle vs --surface`,
      ).toBeGreaterThanOrEqual(3.0);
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

  it("declares and verifies WCAG 2.1 AA contrast for all 5 status semantic groups per active theme", () => {
    const statusGroups = ["success", "warning", "danger", "info", "neutral"] as const;
    const requiredStatusTokens = [
      ...statusGroups.flatMap(group => [
        `--status-${group}`,
        `--status-${group}-fg`,
        `--status-${group}-bg`,
        `--status-${group}-border`,
      ]),
      "--status-danger-emphasis",
    ];

    const presetBlocks = [...parseCssBlocks(defaultCss), ...parseCssBlocks(upstreamCss)];
    const defaultLightStatus = collectTokensFor(presetBlocks, [
      ':root[data-theme="default-light"]',
    ]);
    const defaultDarkStatus = collectTokensFor(presetBlocks, [
      ':root[data-theme="default-dark"]',
    ]);

    for (const preset of THEME_PRESETS) {
      const ownSelector = `:root[data-theme="${preset.id}"]`;
      const ownTokens = collectTokensFor(presetBlocks, [ownSelector]);
      for (const token of requiredStatusTokens) {
        expect(
          ownTokens[token],
          `${preset.id} must explicitly declare ${token}`,
        ).toBeDefined();
      }

      if (!preset.usesProductBrand) {
        const baseline =
          preset.scheme === "light" ? defaultLightStatus : defaultDarkStatus;
        const differs = statusGroups.some(
          group => ownTokens[`--status-${group}`] !== baseline[`--status-${group}`],
        );
        expect(
          differs,
          `${preset.id} should harmonize status colors with its own palette`,
        ).toBe(true);
      }

      const tokens = collectTokensFor(allBlocks, [
        ":root",
        `:root[data-color-scheme="${preset.scheme}"]`,
        ownSelector,
      ]);
      const surface = resolveVar(tokens, "--surface");
      const surfaceSubtle = resolveVar(tokens, "--surface-subtle");

      for (const group of statusGroups) {
        const solid = resolveVar(tokens, `--status-${group}`);
        const fg = resolveVar(tokens, `--status-${group}-fg`);
        const bg = resolveVar(tokens, `--status-${group}-bg`);
        expect(
          contrastRatio(fg, bg),
          `${preset.id} --status-${group}-fg vs -bg`,
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          contrastRatio(fg, surface),
          `${preset.id} --status-${group}-fg vs --surface`,
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          contrastRatio(fg, surfaceSubtle),
          `${preset.id} --status-${group}-fg vs --surface-subtle`,
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          contrastRatio(solid, surface),
          `${preset.id} --status-${group} vs --surface`,
        ).toBeGreaterThanOrEqual(3.0);
      }

      const dangerEmphasis = resolveVar(tokens, "--status-danger-emphasis");
      const dangerBg = resolveVar(tokens, "--status-danger-bg");
      expect(
        contrastRatio(dangerEmphasis, dangerBg),
        `${preset.id} --status-danger-emphasis vs --status-danger-bg`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(dangerEmphasis, surface),
        `${preset.id} --status-danger-emphasis vs --surface`,
      ).toBeGreaterThanOrEqual(4.5);
    }
  });
});
