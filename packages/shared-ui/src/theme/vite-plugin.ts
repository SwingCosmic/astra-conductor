import { readFile } from "node:fs/promises";
import path from "node:path";
import postcss from "postcss";
import type { Plugin } from "vite";
import { previewKeys, type ThemeVariables } from "#theme-variables";

export function extractThemeVariables(css: string, file: string): ThemeVariables {
  const root = postcss.parse(css, { from: file });
  const id = path.basename(path.dirname(file));
  const selector = `:root[data-theme="${id}"]`;
  const result: ThemeVariables = { base: {}, products: {} };
  const required: string[] = Object.values(previewKeys);
  for (const rule of root.nodes) {
    if (rule.type === "comment") continue;
    if (rule.type !== "rule") throw rule.error("Expected a top-level theme rule");
    let target = result.base;
    if (rule.selector !== selector) {
      const product = (["polyquota", "graph-agent"] as const).find(
        (name) => rule.selector === `${selector}[data-product="${name}"]`,
      );
      if (!product) throw rule.error("Unsupported theme selector");
      target = result.products[product] ??= {};
    }
    for (const decl of rule.nodes) {
      if (decl.type === "comment") continue;
      if (decl.type !== "decl" || !decl.prop.startsWith("--") || decl.important)
        throw decl.error("Expected a custom property without !important");
      const key = decl.prop.slice(2);
      if (
        (required.includes(key) || key.startsWith("status-")) &&
        !/^#[0-9a-f]{6}$/i.test(decl.value)
      )
        throw decl.error(`Expected a six-digit hex color for ${decl.prop}`);
      target[key] = decl.value;
    }
  }
  for (const key of required) {
    if (!Object.hasOwn(result.base, key)) throw root.error(`Missing --${key}`);
  }
  return result;
}

// A JS module id keeps dictionary imports outside the CSS injection pipeline.
export function themePresetsPlugin(): Plugin {
  return {
    name: "astra-theme-variables",
    enforce: "pre",
    async resolveId(source, importer) {
      const [file, query] = source.split("?");
      if (!new URLSearchParams(query).has("theme-vars")) return;
      const resolved = await this.resolve(file, importer, { skipSelf: true });
      if (resolved) return resolved.id + ".theme-vars.js";
    },
    handleHotUpdate({ file, server }) {
      const dictionary = server.moduleGraph.getModuleById(file + ".theme-vars.js");
      if (!dictionary) return;
      server.moduleGraph.invalidateModule(dictionary);
      server.ws.send({ type: "full-reload" });
    },
    async load(id) {
      if (!id.endsWith(".theme-vars.js")) return;
      const file = id.slice(0, -".theme-vars.js".length);
      this.addWatchFile(file);
      const variables = extractThemeVariables(await readFile(file, "utf8"), file);
      return `export default ${JSON.stringify(variables)}`;
    },
  };
}
