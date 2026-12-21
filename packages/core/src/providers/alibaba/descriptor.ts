import type { ProviderDescriptor } from "../types.js";
import {
  aliyunApiKeyRouteConfig,
  aliyunCodingPlanRouteConfig,
  aliyunTokenPlanRouteConfig,
} from "./model-policy.js";

export const alibabaDescriptor: ProviderDescriptor = {
  provider: "alibaba",
  displayName: "阿里巴巴",
  iconKey: "alibaba",
  capabilities: ["multiple-accounts", "model-catalog", "inference"],
  offerings: [
    {
      id: "aliyun-api-key",
      provider: "alibaba",
      displayName: "百炼 / 千问 API（按量）",
      description: "使用阿里云百炼或千问AI平台按量 API Key，支持国内/海外多地域选择。",
      websiteUrl: "https://help.aliyun.com/zh/model-studio/regions",
      iconKey: "qwen",
      supportsSubscriptionUsage: false,
      connectionKind: "editable-routes",
      routeConfig: aliyunApiKeyRouteConfig,
      authMethods: [{ method: "api-key", interaction: "secret-form" }],
      plans: [],
    },
    {
      id: "aliyun-token-plan",
      provider: "alibaba",
      displayName: "百炼 / 千问 Token Plan",
      description: "使用 Token Plan（个人版 / 团队版）API Key，可选千问或百炼官方地址。",
      websiteUrl: "https://help.aliyun.com/zh/model-studio/token-plan-overview",
      iconKey: "qwen",
      supportsSubscriptionUsage: false,
      connectionKind: "editable-routes",
      routeConfig: aliyunTokenPlanRouteConfig,
      authMethods: [{ method: "api-key", interaction: "secret-form" }],
      plans: [],
    },
    {
      id: "aliyun-coding-plan",
      provider: "alibaba",
      displayName: "百炼 Coding Plan（旧版）",
      description: "使用阿里云百炼 Coding Plan（旧版） API Key",
      websiteUrl: "https://help.aliyun.com/zh/model-studio/coding-plan",
      iconKey: "alibaba",
      supportsSubscriptionUsage: false,
      connectionKind: "fixed-routes",
      routeConfig: aliyunCodingPlanRouteConfig,
      authMethods: [{ method: "api-key", interaction: "secret-form" }],
      plans: [],
    },
  ],
};
