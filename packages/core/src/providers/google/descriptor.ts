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
      // 官方口径以 Pro 为 1x 基线，Ultra 拆 5x / 20x 两档（具体条目声明在前，
      // 正则先于宽泛模式求值）；loadCodeAssist 报 `Google AI Pro` 等完整
      // paidTier.name（2026-11-23 实测）。带结构、免费带归属与倍率沿革见
      // docs/common/core/tier-drift-log/2026-12-18-antigravity.md。
      plans: [
        {
          key: "pro-trial",
          displayName: "Pro Trial",
          // 官方 trial 独立更低带的防御条目：声明在 pro 之前避免 trial 词形被
          // /google ai pro/ 吞入，倍率取 Free 与 Pro 中位 0.5 待样本校准。
          match: [
            "google ai pro trial",
            "google ai pro (trial)",
            "pro trial",
            /google\s*(one\s*)?ai\s*pro[\s(]*trial/,
            /\bpro\b[\s(]*trial\b/,
          ],
          multiplier: 0.5,
          groupMultipliers: {
            gemini_models: 0.5,
            claude_and_gpt_models: 0.1,
          },
          source: "inferred",
        },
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
          // 第三方模型走独立固定限额，Pro 及以下第三方组统一取 0.1。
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
          // `Antigravity Starter Quota` 是入门带标签（Free / AI Plus / 无席位
          // Workspace 共用），倍率随 Free 取 0.25。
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
          // 数值比例无官方出处，0.25 沿用官方 Gemini 应用比例（1 Pro = 2 Plus = 4 Free）的代理口径。
          match: ["free"],
          multiplier: 0.25,
          groupMultipliers: {
            gemini_models: 0.25,
            claude_and_gpt_models: 0.1,
          },
          source: "inferred",
          verifiedAt: "2026-12-18",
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
          // AI Plus 与 Free 同带（2026-12-18 官方确认），随 Free 取 0.25。
          match: ["plus", "google ai plus", /google\s*(one\s*)?ai\s*plus/],
          multiplier: 0.25,
          groupMultipliers: {
            gemini_models: 0.25,
            claude_and_gpt_models: 0.1,
          },
          source: "inferred",
          sourceUrl: "https://antigravity.google/docs/plans.md",
          verifiedAt: "2026-12-18",
        },
        {
          key: "business",
          displayName: "Business",
          // 官方 Team Standard ≈1x Pro / Team Premium 5x，上游串待样本后拆分。
          match: ["business"],
          multiplier: 5,
          source: "inferred",
        },
        {
          key: "enterprise",
          displayName: "Enterprise",
          // Gemini Enterprise 池化席位，无公开相对倍率，维持占位值。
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
      authMethods: [
        { method: "api-key", interaction: "secret-form", sourceLabel: "API Key" },
      ],
      plans: [],
    },
  ],
};
