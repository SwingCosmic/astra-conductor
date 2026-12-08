import type { ProviderDescriptor } from "../types.js";
import { geminiRouteConfig } from "./model-policy.js";

export const googleDescriptor: ProviderDescriptor = {
  provider: "google",
  displayName: "Google",
  iconKey: "google",
  capabilities: ["account", "usage", "model-catalog", "inference"],
  offerings: [
    {
      id: "antigravity",
      provider: "google",
      displayName: "Antigravity",
      description: "查看 Antigravity 订阅用量。",
      iconKey: "antigravity",
      excludedUsageGroups: ["other_models"],
      authMethods: [{ method: "browser-oauth", interaction: "browser-callback" }],
      // 2026-05-19 改版后官方口径以 Pro 为 1x 基线；Ultra 拆为 5x / 20x 两档
      // （叶子透传原始 tier 名，由精确键与正则区分，ultra-5x 声明在 ultra
      // 之前保证正则先于宽泛模式求值）。防御性 rung 保留；tier 长名
      // （`Antigravity Starter Quota` 形态）由子串正则接住。
      // Google One 统一订阅（Google AI Pro / Plus / Ultra）经 loadCodeAssist
      // 返回的 paidTier.name 为 `Google AI Pro` 等完整形态，而非 `pro` 裸档位
      // 名，须按完整名精确匹配后才能落到对应 rung（2026-11-23 实测）。
      plans: [
        {
          key: "pro",
          displayName: "Pro",
          match: [
            "pro",
            "google ai pro",
            "g1-pro-tier",
            "Antigravity Pro Quota",
            /google\s*(one\s*)?ai\s*pro/,
          ],
          multiplier: 1,
          // 官方 1 Pro = 2 Plus = 4 Free 仅对应主 Gemini 用量；Pro 及以下第三方组统一取 0.1。
          groupMultipliers: {
            gemini_models: 1,
            claude_and_gpt_models: 0.1,
          },
          source: "published",
          sourceUrl: "https://antigravity.google/blog/changes-to-antigravity-plans",
          verifiedAt: "2026-11-23",
        },
        {
          key: "ultra-5x",
          displayName: "Ultra 5x",
          match: [
            "ultra 5x",
            "ultra5x",
            "google ai ultra 5x",
            /google\s*(one\s*)?ai\s*ultra\s*5x/,
            /ultra\s*5x/,
          ],
          multiplier: 5,
          // Ultra 下 Claude / GPT 分组用量相当于 Pro 主分组（1x）。
          groupMultipliers: {
            gemini_models: 5,
            claude_and_gpt_models: 1,
          },
          source: "published",
          sourceUrl: "https://antigravity.google/blog/changes-to-antigravity-plans",
          verifiedAt: "2026-11-23",
        },
        {
          key: "ultra",
          displayName: "Ultra 20x",
          match: [
            "ultra",
            "ultra 20x",
            "ultra20x",
            "google ai ultra",
            "google ai ultra 20x",
            /google\s*(one\s*)?ai\s*ultra(\s*20x)?/,
            /ultra\s*20x/,
            /\bultra\b/,
          ],
          multiplier: 20,
          groupMultipliers: {
            gemini_models: 20,
            claude_and_gpt_models: 1,
          },
          source: "published",
          sourceUrl: "https://antigravity.google/blog/changes-to-antigravity-plans",
          verifiedAt: "2026-11-23",
        },
        {
          key: "starter",
          displayName: "Starter",
          match: ["starter", /starter/],
          multiplier: 0.25,
          groupMultipliers: {
            gemini_models: 0.25,
            claude_and_gpt_models: 0.1,
          },
          source: "inferred",
        },
        {
          key: "free",
          displayName: "Free",
          // 官方口径 1 Pro = 2 Plus = 4 Free（Pro 1x 基线下主 Gemini Free 为 0.25x）。
          match: ["free"],
          multiplier: 0.25,
          groupMultipliers: {
            gemini_models: 0.25,
            claude_and_gpt_models: 0.1,
          },
          source: "published",
          sourceUrl: "https://antigravity.google/blog/changes-to-antigravity-plans",
          verifiedAt: "2026-11-23",
        },
        {
          key: "lite",
          displayName: "Lite",
          match: ["lite"],
          multiplier: 0.25,
          groupMultipliers: {
            gemini_models: 0.25,
            claude_and_gpt_models: 0.1,
          },
          source: "inferred",
        },
        {
          key: "plus",
          displayName: "Plus",
          // 官方口径 1 Pro = 2 Plus = 4 Free（Pro 1x 基线下主 Gemini Plus 为 0.5x）；
          // Google One 统一订阅的 Plus 经 `Google AI Plus` 完整名识别。
          match: ["plus", "google ai plus", /google\s*(one\s*)?ai\s*plus/],
          multiplier: 0.5,
          groupMultipliers: {
            gemini_models: 0.5,
            claude_and_gpt_models: 0.1,
          },
          source: "published",
          sourceUrl: "https://antigravity.google/blog/changes-to-antigravity-plans",
          verifiedAt: "2026-11-23",
        },
        {
          key: "business",
          displayName: "Business",
          match: ["business"],
          multiplier: 5,
          source: "inferred",
        },
        {
          key: "enterprise",
          displayName: "Enterprise",
          match: ["enterprise"],
          multiplier: 5,
          source: "inferred",
        },
      ],
    },
    {
      id: "gemini-api-key",
      provider: "google",
      displayName: "Gemini API",
      description:
        "使用 Google Gemini API Key，支持原生 GenerateContent / TTS 与模型目录发现，可自定义协议基础地址。",
      websiteUrl: "https://ai.google.dev/",
      iconKey: "gemini",
      supportsSubscriptionUsage: false,
      connectionKind: "editable-routes",
      routeConfig: geminiRouteConfig,
      authMethods: [{ method: "api-key", interaction: "secret-form", sourceLabel: "API Key" }],
      plans: [],
    },
  ],
};
