import { previewKeys, type ThemeVariables } from "#theme-variables";
export type ProductThemeScope = "polyquota" | "graph-agent";
export type ColorMode = "system" | "light" | "dark";
export type ResolvedColorScheme = "light" | "dark";
export type ThemeFamily = string;
export type LightThemeId = string;
export type DarkThemeId = string;
export type ThemeId = LightThemeId | DarkThemeId;

export interface ThemePreference {
  mode: ColorMode;
  lightTheme: LightThemeId;
  darkTheme: DarkThemeId;
}

export interface ThemePreviewColors {
  canvas: string;
  surface: string;
  accent: string;
  selected: string;
  text: string;
}

export interface ThemePresetMeta {
  readonly id: ThemeId;
  readonly family: ThemeFamily;
  readonly label: string;
  readonly description: string;
  readonly scheme: ResolvedColorScheme;
  /** Corresponding @shikijs/themes (tm-themes) theme ID for traceability and future code highlighting. */
  readonly shikiThemeId: string;
  /** Whether data-product brand overrides apply: true only for product default themes. */
  readonly usesProductBrand: boolean;
  /** Thumbnail swatch colors statically extracted at build time from theme.css (single source of truth). */
  readonly preview: Readonly<ThemePreviewColors>;
  /** Product-specific swatch overrides statically extracted from [data-product] rules in theme.css. */
  readonly productPreviews?: Readonly<
    Partial<Record<ProductThemeScope, Readonly<Partial<ThemePreviewColors>>>>
  >;
}

export const DEFAULT_LIGHT_THEME_ID: LightThemeId = "default-light";
export const DEFAULT_DARK_THEME_ID: DarkThemeId = "default-dark";

export const DEFAULT_THEME_PREFERENCE: Readonly<ThemePreference> = Object.freeze({
  mode: "system",
  lightTheme: DEFAULT_LIGHT_THEME_ID,
  darkTheme: DEFAULT_DARK_THEME_ID,
});

type Manifest = Omit<
  ThemePresetMeta,
  "preview" | "productPreviews" | "usesProductBrand"
> & {
  order?: number;
  enabled?: boolean;
  usesProductBrand?: boolean;
};

const manifests = import.meta.glob<Manifest>("./presets/**/meta.json", {
  eager: true,
  import: "default",
});
const dictionaries = import.meta.glob<ThemeVariables>("./presets/**/theme.css", {
  eager: true,
  query: "?theme-vars",
  import: "default",
});
const styles = import.meta.glob("./presets/**/theme.css");
const entries = new Map<
  string,
  { variables: ThemeVariables; load: () => Promise<unknown> }
>();

function preview(colors: Record<string, string>): ThemePreviewColors {
  return {
    accent: colors[previewKeys.accent],
    surface: colors[previewKeys.surface],
    text: colors[previewKeys.text],
    canvas: colors[previewKeys.canvas],
    selected: colors[previewKeys.selected],
  };
}

const presets = Object.entries(manifests).map(([file, meta]) => {
  const css = file.replace(/meta\.json$/, "theme.css");
  const variables = dictionaries[css];
  if (
    !variables ||
    !styles[css] ||
    meta.id !== file.split("/").at(-2) ||
    entries.has(meta.id)
  )
    throw new Error(`Invalid theme package: ${file}`);
  if (
    !["light", "dark"].includes(meta.scheme) ||
    ![meta.label, meta.family, meta.description, meta.shikiThemeId].every(
      v => typeof v === "string" && v.trim(),
    ) ||
    (meta.enabled !== undefined && typeof meta.enabled !== "boolean") ||
    (meta.usesProductBrand !== undefined && typeof meta.usesProductBrand !== "boolean") ||
    (meta.order !== undefined && !Number.isFinite(meta.order))
  )
    throw new Error(`Invalid theme metadata: ${file}`);
  if (!meta.usesProductBrand && Object.keys(variables.products).length)
    throw new Error(`Product overrides require usesProductBrand: ${file}`);
  entries.set(meta.id, { variables, load: styles[css] });
  return {
    ...meta,
    usesProductBrand: meta.usesProductBrand ?? false,
    preview: preview(variables.base),
    productPreviews: Object.fromEntries(
      Object.entries(variables.products).map(([product, values]) => [
        product,
        preview({ ...variables.base, ...values }),
      ]),
    ),
  };
});

if (entries.size !== Object.keys(styles).length)
  throw new Error("Theme stylesheet missing meta.json");
export const THEME_PRESETS: readonly ThemePresetMeta[] = presets
  .filter(p => p.enabled !== false)
  .sort(
    (a, b) =>
      Number(a.scheme === "dark") - Number(b.scheme === "dark") ||
      Number(b.usesProductBrand) - Number(a.usesProductBrand) ||
      (a.order ?? 100) - (b.order ?? 100) ||
      a.id.localeCompare(b.id),
  );
if (
  !isValidThemeId(DEFAULT_LIGHT_THEME_ID, "light") ||
  !isValidThemeId(DEFAULT_DARK_THEME_ID, "dark")
)
  throw new Error("Default themes must be enabled");

export function getThemeColors(
  id: string,
  product: ProductThemeScope,
): Record<string, string> {
  if (!isValidThemeId(id)) throw new Error(`Unknown theme: ${id}`);
  const { variables } = entries.get(id)!;
  return { ...variables.base, ...variables.products[product] };
}

export async function loadThemeStyle(id: string): Promise<void> {
  if (!isValidThemeId(id)) throw new Error(`Unknown theme: ${id}`);
  await entries.get(id)!.load();
}

export function getThemesByScheme(
  scheme: ResolvedColorScheme,
  presets: readonly ThemePresetMeta[] = THEME_PRESETS,
): ThemePresetMeta[] {
  return presets.filter(preset => preset.scheme === scheme);
}

export function getThemePreset(
  id: string,
  presets: readonly ThemePresetMeta[] = THEME_PRESETS,
): ThemePresetMeta | undefined {
  return presets.find(preset => preset.id === id);
}

export function isValidThemeId(
  id: string,
  scheme?: ResolvedColorScheme,
  presets: readonly ThemePresetMeta[] = THEME_PRESETS,
): id is ThemeId {
  const preset = getThemePreset(id, presets);
  if (!preset) return false;
  return scheme ? preset.scheme === scheme : true;
}

export function getThemePreview(
  preset: ThemePresetMeta,
  product: ProductThemeScope,
): ThemePreviewColors {
  if (!preset.usesProductBrand || !preset.productPreviews) {
    return { ...preset.preview };
  }
  return {
    ...preset.preview,
    ...preset.productPreviews[product],
  };
}
