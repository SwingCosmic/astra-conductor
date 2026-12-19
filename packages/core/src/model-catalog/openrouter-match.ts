import type { RouterModel } from "../protocols/openrouter/catalog.js";

const aliases = new Map([
  ["anthropic/claude-sonnet-4-5", "anthropic/claude-sonnet-4.5"],
  ["anthropic/claude-sonnet-4-6", "anthropic/claude-sonnet-4.6"],
  ["anthropic/claude-opus-4-6", "anthropic/claude-opus-4.6"],
]);

const namespaces = new Map([
  ["openai", "openai"],
  ["anthropic", "anthropic"],
  ["google", "google"],
  ["deepseek", "deepseek"],
  ["moonshot", "moonshotai"],
  ["moonshotai", "moonshotai"],
  ["xai", "x-ai"],
  ["x-ai", "x-ai"],
  ["zai", "z-ai"],
  ["z-ai", "z-ai"],
  ["qwen", "qwen"],
  ["mistralai", "mistralai"],
  ["meta-llama", "meta-llama"],
]);

export function matchOpenRouterModels(
  models: readonly RouterModel[],
  id: string,
  vendor?: string,
): RouterModel[] {
  const exact = models.filter((r) => r.model.modelId === id);
  if (exact.length) return exact;
  const canonical = models.filter((r) => r.canonicalSlug === id);
  if (canonical.length) return canonical;
  const namespace = namespaces.get(vendor?.toLowerCase() ?? "");
  const qualified = id.includes("/") ? id : namespace ? namespace + "/" + id : undefined;
  if (!qualified) return [];
  const target = aliases.get(qualified) ?? qualified;
  return models.filter((r) => r.model.modelId === target || r.canonicalSlug === target);
}
