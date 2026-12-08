import type { OfferingRouteConfig } from "@astra-conductor/contract/common";
import type { ProviderOfferingModelPolicy } from "../model-policy.js";

export const geminiRouteConfig: OfferingRouteConfig = {
  mode: "editable",
  groupByFamily: true,
  allowedProtocols: ["gemini-generate-content", "gemini-tts", "gemini-interactions-tts"],
  defaults: [
    {
      protocol: "gemini-generate-content",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      protocolVersion: "v1beta",
    },
    {
      protocol: "gemini-tts",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      protocolVersion: "v1beta",
    },
  ],
};

/** Antigravity 仅支持订阅用量，无模型目录与推理路由；声明空占位策略以满足注册表不变量。 */
export const antigravityModelPolicy: ProviderOfferingModelPolicy = {
  offeringId: "antigravity",
};

export const geminiModelPolicy: ProviderOfferingModelPolicy = {
  offeringId: "gemini-api-key",
  routeConfig: geminiRouteConfig,

  transformModelFacts(facts, { operation }) {
    if (operation !== "chat" || facts.reasoningOutputMode) return facts;
    return {
      ...facts,
      reasoningOutputMode: facts.reasoningMode === "none" ? "none" : "summary",
    };
  },
};
