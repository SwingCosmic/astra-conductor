import type { DiscoveredModel } from "../../providers/model-policy.js";
import { catalogLabel, catalogRecord, invalidCatalog } from "../shared.js";
import type { CatalogProtocol } from "../types.js";
import { openRouterApiBase } from "./catalog.js";

/** Membership only. An authenticated empty list revokes every previous member. */
export const openRouterKeyCatalog: CatalogProtocol<DiscoveredModel, undefined> = {
  protocol: "openrouter-key",
  source: "openrouter-key",
  scope: "provider-site",
  auth: "account-key",
  authoritativeMembership: true,
  root: openRouterApiBase,
  maxBytes: 16 * 1024 * 1024,
  page: () => ({ relativePath: "models/user", query: { output_modalities: "all" } }),
  parsePage(raw) {
    const body = catalogRecord(raw);
    if (!Array.isArray(body.data) || body.error || body.has_more || body.nextPageToken)
      return invalidCatalog();
    return { entries: body.data, hasMore: false, data: undefined };
  },
  parseModel(entry) {
    const modelId = catalogLabel(catalogRecord(entry).id) ?? invalidCatalog();
    return { modelId, displayName: modelId, facts: {}, prices: [] };
  },
};
