export interface ThemeVariables {
  base: Record<string, string>;
  products: Partial<Record<"polyquota" | "graph-agent", Record<string, string>>>;
}

export const previewKeys = {
  canvas: "bg-canvas",
  surface: "surface",
  accent: "brand-accent",
  selected: "brand-selected",
  text: "text-primary",
} as const;
