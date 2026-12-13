import type { OfferingRouteConfig } from "@astra-conductor/contract/common";
import type { ProviderDescriptor } from "../types.js";
import type { ProviderOfferingModelPolicy } from "../model-policy.js";
import { openRouterBase } from "../openrouter-receipt.js";
export * from "./model-catalog.js";
const routes: OfferingRouteConfig = {
  mode: "fixed",
  allowedProtocols: ["openai-chat", "openai-responses"],
  defaults: [
    { protocol: "openai-chat", baseUrl: openRouterBase },
    { protocol: "openai-responses", baseUrl: openRouterBase },
  ],
};
export const openRouterDescriptor: ProviderDescriptor = {
  provider: "openrouter",
  displayName: "OpenRouter",
  iconKey: "openrouter",
  capabilities: ["multiple-accounts", "model-catalog", "inference"],
  offerings: [
    {
      id: "openrouter-api-key",
      provider: "openrouter",
      displayName: "OpenRouter API",
      iconKey: "openrouter",
      description: "使用 OpenRouter API Key，按实际调用回执记录费用。",
      supportsSubscriptionUsage: false,
      connectionKind: "fixed-routes",
      routeConfig: routes,
      authMethods: [{ method: "api-key", interaction: "secret-form", sourceLabel: "API Key" }],
      plans: [],
    },
  ],
};
export const openRouterModelPolicy: ProviderOfferingModelPolicy = {
  offeringId: "openrouter-api-key",
  routeConfig: routes,
  discoveryMode: "vendor-full",
  catalogMode: "vendor",
  publicCatalogProvider: "openrouter",
  requiresEndpointDeclaration: true,
};
