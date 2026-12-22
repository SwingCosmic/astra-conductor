import type { ProviderDescriptor } from "../types.js";
import { GROK_CLI_IMPORT_PATH_HINT } from "./auth-flow.js";
import { grokBuildRouteConfig } from "./model-policy.js";

export const xAiDescriptor: ProviderDescriptor = {
  provider: "xai",
  displayName: "xAI",
  iconKey: "xai",
  capabilities: ["account", "usage", "model-catalog", "inference"],
  offerings: [
    {
      id: "grok-build",
      provider: "xai",
      displayName: "Grok Build",
      description: "查看 Grok Build 订阅用量、重置次数和额外额度。",
      iconKey: "grok",
      routeConfig: grokBuildRouteConfig,
      authMethods: [
        { method: "device-code", interaction: "device-code" },
        { method: "browser-oauth", interaction: "browser-callback" },
        {
          method: "cli-import",
          interaction: "local-import",
          sourceLabel: "Grok CLI",
          sourcePathHint: GROK_CLI_IMPORT_PATH_HINT,
        },
      ],
      // subscriptionTier 透传。改版后新档复用内部档位串（Premium→`GrokPro`、
      // Plus→`SuperGrokLite`），其余按 `Grok<X>` 防御正则兜底，旧 SuperGrok 档
      // 按 legacy 保留。样本沿革见 docs/common/core/tier-drift-log/
      // 2026-10-15-grok.md 与 2026-12-16-grok.md。
      plans: [
        {
          key: "plus",
          displayName: "Plus",
          match: [
            "plus",
            "superGrokLite",
            /^grok\s*plus$/,
            /^super\s*grok\s*lite$/,
            /\bplus\b/,
          ],
          multiplier: 1,
          source: "published",
          sourceUrl: "https://x.ai/pricing",
          verifiedAt: "2026-12-16",
        },
        {
          key: "premium",
          displayName: "Premium",
          match: ["premium", "grokpro", /^grok\s*premium$/, /\bpremium\b/],
          multiplier: 4,
          source: "published",
          sourceUrl: "https://x.ai/pricing",
          verifiedAt: "2026-11-17",
        },
        {
          key: "super",
          displayName: "Super",
          match: ["super", /^grok\s*super$/, /\bsuper\b/],
          multiplier: 15,
          source: "published",
          sourceUrl: "https://x.ai/pricing",
          verifiedAt: "2026-10-14",
        },
        {
          key: "ultra",
          displayName: "Ultra",
          match: ["ultra", /^grok\s*ultra$/, /\bultra\b/],
          multiplier: 50,
          source: "published",
          sourceUrl: "https://x.ai/pricing",
          verifiedAt: "2026-10-14",
        },
        {
          key: "supergrok-pro",
          displayName: "SuperGrok Pro",
          match: ["supergrokpro", "supergrok pro"],
          multiplier: 5,
          source: "inferred",
          legacy: true,
        },
        {
          key: "supergrok-heavy",
          displayName: "SuperGrok Heavy",
          match: ["supergrok heavy", "supergrokheavy"],
          multiplier: 20,
          source: "inferred",
          legacy: true,
        },
        {
          // 免费态：无付费订阅时上报产品名或由叶子缺省合成，非订阅档、不标
          // legacy；倍率随官方 Free 档预估 0.1。
          key: "free",
          displayName: "Free",
          match: ["grok build", "free", /\bfree\b/],
          multiplier: 0.1,
          source: "inferred",
        },
      ],
    },
  ],
};
