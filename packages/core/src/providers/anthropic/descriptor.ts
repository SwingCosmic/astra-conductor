import type { ProviderDescriptor } from "../types.js";
import { CLAUDE_CLI_IMPORT_PATH_HINT } from "./auth-flow.js";

export const anthropicDescriptor: ProviderDescriptor = {
  provider: "anthropic",
  displayName: "Anthropic",
  iconKey: "anthropic",
  capabilities: ["account", "usage"],
  offerings: [
    {
      id: "claude-code",
      provider: "anthropic",
      displayName: "Claude Code",
      description: "读取 Claude Code OAuth 凭据并查看订阅用量。",
      websiteUrl: "https://claude.ai/settings/usage",
      iconKey: "claude",
      excludedUsageGroups: ["model-limits"],
      authMethods: [
        {
          method: "cli-import",
          interaction: "local-import",
          sourceLabel: "Claude Code",
          sourcePathHint: CLAUDE_CLI_IMPORT_PATH_HINT,
        },
      ],
      // Official 5h multiples vs Pro. Bare `max` is the top identifier rung (20).
      plans: [
        {
          key: "pro",
          displayName: "Pro",
          match: ["pro"],
          multiplier: 1,
          source: "published",
        },
        {
          key: "max-5x",
          displayName: "Max 5x",
          match: ["max 5x", "max5x", "5x", "default claude max 5x"],
          multiplier: 5,
          source: "published",
        },
        {
          key: "max-20x",
          displayName: "Max 20x",
          match: ["max 20x", "max20x", "20x", "default claude max 20x"],
          multiplier: 20,
          source: "published",
        },
        {
          key: "max",
          displayName: "Max",
          match: ["max"],
          multiplier: 20,
          source: "inferred",
        },
      ],
    },
  ],
};
