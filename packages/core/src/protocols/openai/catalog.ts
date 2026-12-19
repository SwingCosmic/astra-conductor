import type { DiscoveredModel } from "../../providers/model-policy.js";
import { parseStandardListPage, parseStandardModelEntry } from "../shared.js";
import type { FamilyCatalogProtocol } from "../types.js";

/** OpenAI protocol-level key catalog: GET {root}/models paginated with `after`. */
export const openAiCatalog: FamilyCatalogProtocol = {
  protocol: "openai",
  auth: "account-key",
  scope: "protocol-family",
  authoritativeMembership: true,
  source: "openai",
  family: "openai",
  maxBytes: 4 * 1024 * 1024,
  page: (cursor) => {
    const query: Record<string, string> = cursor ? { after: cursor } : {};
    return { relativePath: "models", query };
  },
  parsePage: (raw) => parseStandardListPage(raw, { entryKindField: "object" }),
  parseModel: (entry): DiscoveredModel =>
    parseStandardModelEntry(entry, { source: "openai", entryKindField: "object" }),
};
