import type { DiscoveredModel } from "../../providers/model-policy.js";
import { parseStandardListPage, parseStandardModelEntry } from "../shared.js";
import type { FamilyCatalogProtocol } from "../types.js";

/** Anthropic protocol-level key catalog: GET {root}/models paginated with `after_id`. */
export const anthropicCatalog: FamilyCatalogProtocol = {
  protocol: "anthropic",
  auth: "account-key",
  scope: "protocol-family",
  authoritativeMembership: true,
  source: "anthropic",
  family: "anthropic",
  maxBytes: 4 * 1024 * 1024,
  page: (cursor) => {
    const query: Record<string, string> = cursor ? { after_id: cursor } : {};
    return { relativePath: "models", query };
  },
  parsePage: (raw) => parseStandardListPage(raw, { entryKindField: "type" }),
  parseModel: (entry): DiscoveredModel =>
    parseStandardModelEntry(entry, {
      source: "anthropic",
      acceptMaxTokens: true,
      entryKindField: "type",
    }),
};
