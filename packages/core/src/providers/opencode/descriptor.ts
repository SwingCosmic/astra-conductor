import type { ProviderDescriptor } from "../types.js";
import { openCodeGoRouteConfig } from "./model-policy.js";

export const opencodeDescriptor: ProviderDescriptor = {
  provider: "opencode",
  displayName: "OpenCode",
  iconKey: "opencode",
  capabilities: ["account", "usage", "model-catalog", "inference"],
  offerings: [
    {
      id: "opencode-go",
      provider: "opencode",
      displayName: "OpenCode Go",
      description: "查看 OpenCode Go 的 5 小时、周和月用量。",
      websiteUrl: "https://opencode.ai/zen",
      iconKey: "opencode",
      routeConfig: openCodeGoRouteConfig,
      authMethods: [{ method: "api-key", interaction: "secret-form" }],
      // Single product, no published relative ladder. "Go" here is the product name.
      plans: [
        {
          key: "opencode-go",
          displayName: "OpenCode Go",
          match: ["opencode go"],
          multiplier: 5,
          source: "inferred",
        },
      ],
    },
  ],
};
