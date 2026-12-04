export type ProductThemeScope = "polyquota" | "graph-agent";
export type ColorMode = "system" | "light" | "dark";
export type ResolvedColorScheme = "light" | "dark";
export type ThemeFamily = "default" | "vscode" | "github" | "solarized" | "catppuccin" | "one";

export type LightThemeId = "default-light" | "vscode-light-plus";
export type DarkThemeId = "default-dark" | "vscode-dark-plus";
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
  /** Whether data-product brand overrides apply: true only for default-light and default-dark. */
  readonly usesProductBrand: boolean;
  /** Thumbnail swatch colors (L0 canvas / L1 surface / accent / selected / text). */
  readonly preview: Readonly<ThemePreviewColors>;
  /** Product-specific swatch overrides used when usesProductBrand is true. */
  readonly productPreviews?: Readonly<
    Record<ProductThemeScope, Readonly<Partial<ThemePreviewColors>>>
  >;
}

export const DEFAULT_LIGHT_THEME_ID: LightThemeId = "default-light";
export const DEFAULT_DARK_THEME_ID: DarkThemeId = "default-dark";

export const DEFAULT_THEME_PREFERENCE: Readonly<ThemePreference> = Object.freeze({
  mode: "system",
  lightTheme: DEFAULT_LIGHT_THEME_ID,
  darkTheme: DEFAULT_DARK_THEME_ID,
});

export const THEME_PRESETS: readonly ThemePresetMeta[] = Object.freeze([
  Object.freeze({
    id: "default-light",
    family: "default",
    label: "Default Light",
    description: "产品默认浅色主题",
    scheme: "light",
    shikiThemeId: "light-plus",
    usesProductBrand: true,
    preview: Object.freeze({
      canvas: "#f3f3f3",
      surface: "#ffffff",
      accent: "#0d6ce8",
      selected: "#e6f0ff",
      text: "#1f1f1f",
    }),
    productPreviews: Object.freeze({
      polyquota: Object.freeze({
        accent: "#0d6ce8",
        selected: "#e6f0ff",
      }),
      "graph-agent": Object.freeze({
        accent: "#6554c9",
        selected: "#efeafd",
      }),
    }),
  }),
  Object.freeze({
    id: "vscode-light-plus",
    family: "vscode",
    label: "VS Code Light+",
    description: "经典 VS Code 原版浅色主题",
    scheme: "light",
    shikiThemeId: "light-plus",
    usesProductBrand: false,
    preview: Object.freeze({
      canvas: "#f3f3f3",
      surface: "#ffffff",
      accent: "#007acc",
      selected: "#e4f0fb",
      text: "#1f1f1f",
    }),
  }),
  Object.freeze({
    id: "default-dark",
    family: "default",
    label: "Default Dark",
    description: "产品默认深色主题",
    scheme: "dark",
    shikiThemeId: "dark-plus",
    usesProductBrand: true,
    preview: Object.freeze({
      canvas: "#1e1e1e",
      surface: "#252526",
      accent: "#1362cf",
      selected: "#1c3554",
      text: "#e0e0e0",
    }),
    productPreviews: Object.freeze({
      polyquota: Object.freeze({
        accent: "#1362cf",
        selected: "#1c3554",
      }),
      "graph-agent": Object.freeze({
        accent: "#6350c4",
        selected: "#2f2752",
      }),
    }),
  }),
  Object.freeze({
    id: "vscode-dark-plus",
    family: "vscode",
    label: "VS Code Dark+",
    description: "经典 VS Code 原版深色主题",
    scheme: "dark",
    shikiThemeId: "dark-plus",
    usesProductBrand: false,
    preview: Object.freeze({
      canvas: "#1e1e1e",
      surface: "#252526",
      accent: "#0e639c",
      selected: "#1f3a54",
      text: "#e0e0e0",
    }),
  }),
]);

export function getThemesByScheme(
  scheme: ResolvedColorScheme,
  presets: readonly ThemePresetMeta[] = THEME_PRESETS,
): ThemePresetMeta[] {
  return presets.filter((preset) => preset.scheme === scheme);
}

export function getThemePreset(
  id: string,
  presets: readonly ThemePresetMeta[] = THEME_PRESETS,
): ThemePresetMeta | undefined {
  return presets.find((preset) => preset.id === id);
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
