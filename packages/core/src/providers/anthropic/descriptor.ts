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
      // Official multiples vs Pro. 2026-12-18 official rename: the $100 tier is
      // marketed as Max (5x) and the $200 tier as Ultra; internal rateLimitTier
      // vocabulary is unchanged (`default_claude_max_*`, `default_claude_ai`).
      plans: [
        {
          key: "pro",
          displayName: "Pro",
          // `default claude ai` 为新 Pro 账号 organization_rate_limit_tier 观测串
          // （2026-12-18，与 Max 档 default_claude_max_* 同命名族）。
          match: ["pro", "default claude ai"],
          multiplier: 1,
          source: "published",
        },
        {
          key: "max-5x",
          displayName: "Max",
          // Officially the $100 tier since 2026-12-18; bare `max` merged here
          // (the old "bare max = top tier" inference is superseded).
          match: ["max 5x", "max5x", "5x", "default claude max 5x", "max"],
          multiplier: 5,
          source: "published",
        },
        {
          key: "max-20x",
          displayName: "Ultra",
          // Officially the $200 tier since 2026-12-18 (upgrade id `max_20x`,
          // internal strings unchanged); `ultra` keys catch marketing forms.
          match: [
            "max 20x",
            "max20x",
            "20x",
            "default claude max 20x",
            "ultra",
            /\bultra\b/,
          ],
          multiplier: 20,
          source: "published",
        },
      ],
    },
  ],
};
