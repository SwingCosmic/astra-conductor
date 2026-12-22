import type { ProviderDescriptor } from "../types.js";
import {
  aliyunApiKeyRouteConfig,
  aliyunCodingPlanRouteConfig,
  aliyunTokenPlanRouteConfig,
} from "./model-policy.js";
import {
  ALIYUN_QIANWEN_CLI_IDENTITY_OPTION,
  ALIYUN_TOKEN_PLAN_SUBSCRIPTION_DISPLAY_NAME,
  ALIYUN_TOKEN_PLAN_SUBSCRIPTION_OFFERING_ID,
} from "./subscription.js";

const ALIYUN_TOKEN_PLAN_PERSONAL_OVERVIEW_URL =
  "https://platform.qianwenai.com/docs/token-plan/personal/token-plan-personal-overview";

// 个人版档位按官方文档的月度 Credits 取值（Lite 20,000 / Essential 45,000 / Standard 80,000 /
// Pro 200,000），倍率相对 Lite 线性折算。数据层标识是订阅接口返回的 `specCode`。
const aliyunTokenPlanVerifiedAt = "2026-12-22";
const aliyunTokenPlanPersonalPlans: ProviderDescriptor["offerings"][number]["plans"] = [
  {
    key: "lite",
    displayName: "Lite",
    match: ["lite"],
    multiplier: 1,
    source: "published",
    sourceUrl: ALIYUN_TOKEN_PLAN_PERSONAL_OVERVIEW_URL,
    verifiedAt: aliyunTokenPlanVerifiedAt,
  },
  {
    key: "essential",
    displayName: "Essential",
    match: ["essential"],
    multiplier: 2.25,
    source: "published",
    sourceUrl: ALIYUN_TOKEN_PLAN_PERSONAL_OVERVIEW_URL,
    verifiedAt: aliyunTokenPlanVerifiedAt,
  },
  {
    key: "standard",
    displayName: "Standard",
    match: ["standard"],
    multiplier: 4,
    source: "published",
    sourceUrl: ALIYUN_TOKEN_PLAN_PERSONAL_OVERVIEW_URL,
    verifiedAt: aliyunTokenPlanVerifiedAt,
  },
  {
    key: "pro",
    displayName: "Pro",
    match: ["pro"],
    multiplier: 10,
    source: "published",
    sourceUrl: ALIYUN_TOKEN_PLAN_PERSONAL_OVERVIEW_URL,
    verifiedAt: aliyunTokenPlanVerifiedAt,
  },
];

export const alibabaDescriptor: ProviderDescriptor = {
  provider: "alibaba",
  displayName: "阿里巴巴",
  iconKey: "alibaba",
  capabilities: ["account", "usage", "multiple-accounts", "model-catalog", "inference"],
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
      description:
        "使用 Token Plan（个人版 / 团队版）API Key，可选千问或百炼官方地址；获取用量信息需要额外接入。",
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
    {
      id: ALIYUN_TOKEN_PLAN_SUBSCRIPTION_OFFERING_ID,
      provider: "alibaba",
      displayName: ALIYUN_TOKEN_PLAN_SUBSCRIPTION_DISPLAY_NAME,
      description:
        "登录千问AI平台账号，查看 Token Plan 个人版的到期时间、套餐与加油包额度；无法接入模型。",
      websiteUrl: ALIYUN_TOKEN_PLAN_PERSONAL_OVERVIEW_URL,
      iconKey: "qwen",
      authMethods: [
        {
          method: "device-code",
          interaction: "device-code",
          options: [ALIYUN_QIANWEN_CLI_IDENTITY_OPTION],
        },
      ],
      plans: aliyunTokenPlanPersonalPlans,
    },
  ],
};
