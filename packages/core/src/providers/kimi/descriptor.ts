import type { ProviderAuthOptionDescriptor, ProviderDescriptor } from "../types.js";
import { kimiApiKeyRouteConfig } from "./model-policy.js";

/**
 * 设备码授权的声明式附加选项。默认以本应用的真实客户端身份发起授权、刷新与
 * 用量请求；官方社区规范允许兼容的编程工具使用订阅，但明确禁止伪造客户端
 * 身份，因此 CLI 指纹只能由用户显式开启，并在账号元数据记录
 * `clientIdentity = "kimi-code-cli"`。
 */
export const KIMI_CLI_IDENTITY_OPTION_KEY = "cli-identity";

export const KIMI_CLI_IDENTITY_OPTION: ProviderAuthOptionDescriptor = {
  key: KIMI_CLI_IDENTITY_OPTION_KEY,
  type: "boolean",
  label: "兼容模式：以 Kimi Code CLI 客户端身份请求",
  description:
    "默认使用本应用的真实身份。仅当真实身份被上游拒绝时再开启：开启后授权、刷新与用量请求会携带官方 Kimi Code CLI 的客户端标识，属于官方社区规范禁止的“篡改客户端身份”，可能导致会员权益被暂停。",
  default: false,
};

// 数据层标识符是叶子上游映射后的档位名：会员等级 LEVEL_BASIC / LEVEL_INTERMEDIATE /
// LEVEL_ADVANCED / LEVEL_STANDARD 映射为旧档 Moderato / Allegretto / Allegro / Vivace，
// 其余等级去掉 LEVEL_ 前缀小写透传（新档 go / plus / pro / max / ultra 的预期形态，
// 待真实账号确认）。2026-12-02 真实账号验证：Free 账号的 /usages 不带会员等级，
// 适配器在“无等级且无任何窗口”时归为 free。新档倍率来自官方会员定价页：Plus /
// Pro / Max / Ultra 相对 Go 分别是 2 / 4 / 14 / 28 倍 Agent 额度，按 Plus = 1 折算
// 即 go 0.5 / plus 1 / pro 2 / max 7 / ultra 14（Kimi Code 与会员共享同一额度，见
// https://www.kimi.com/code/docs/kimi-code/membership.html）。Free 与 Go 不含
// Kimi Code 额度：没有窗口就不参与加权；Go 仍按官方倍数取值，Free 取目录内
// 最小档。旧档仍可继续使用，按 legacy 保留，倍率取默认中档。
const KIMI_MEMBERSHIP_PRICING_URL = "https://www.kimi.com/help/membership/membership-pricing";
const kimiPlanVerifiedAt = "2026-12-03";
const kimiCodePlans: ProviderDescriptor["offerings"][number]["plans"] = [
  {
    key: "free",
    displayName: "Free",
    match: ["free", /\bfree\b/],
    multiplier: 0.1,
    source: "inferred",
  },
  {
    key: "go",
    displayName: "Go",
    match: ["go"],
    multiplier: 0.5,
    source: "published",
    sourceUrl: KIMI_MEMBERSHIP_PRICING_URL,
    verifiedAt: kimiPlanVerifiedAt,
  },
  {
    key: "plus",
    displayName: "Plus",
    match: ["plus", /\bplus\b/],
    multiplier: 1,
    source: "published",
    sourceUrl: KIMI_MEMBERSHIP_PRICING_URL,
    verifiedAt: kimiPlanVerifiedAt,
  },
  {
    key: "pro",
    displayName: "Pro",
    match: ["pro", /\bpro\b/],
    multiplier: 2,
    source: "published",
    sourceUrl: KIMI_MEMBERSHIP_PRICING_URL,
    verifiedAt: kimiPlanVerifiedAt,
  },
  {
    key: "max",
    displayName: "Max",
    match: ["max", /\bmax\b/],
    multiplier: 7,
    source: "published",
    sourceUrl: KIMI_MEMBERSHIP_PRICING_URL,
    verifiedAt: kimiPlanVerifiedAt,
  },
  {
    key: "ultra",
    displayName: "Ultra",
    match: ["ultra", /\bultra\b/],
    multiplier: 14,
    source: "published",
    sourceUrl: KIMI_MEMBERSHIP_PRICING_URL,
    verifiedAt: kimiPlanVerifiedAt,
  },
  {
    key: "andante",
    displayName: "Andante",
    match: ["andante"],
    multiplier: 5,
    source: "inferred",
    legacy: true,
  },
  {
    key: "moderato",
    displayName: "Moderato",
    match: ["moderato"],
    multiplier: 5,
    source: "inferred",
    legacy: true,
  },
  {
    key: "allegretto",
    displayName: "Allegretto",
    match: ["allegretto"],
    multiplier: 5,
    source: "inferred",
    legacy: true,
  },
  {
    key: "allegro",
    displayName: "Allegro",
    match: ["allegro"],
    multiplier: 5,
    source: "inferred",
    legacy: true,
  },
  {
    key: "vivace",
    displayName: "Vivace",
    match: ["vivace"],
    multiplier: 5,
    source: "inferred",
    legacy: true,
  },
];

export const kimiDescriptor: ProviderDescriptor = {
  provider: "kimi",
  // displayName 的首个词须与模型预置的 vendor（moonshot）一致，预置按此绑定到
  // 按量 API 接入点。
  displayName: "Moonshot Kimi",
  capabilities: ["account", "usage", "model-catalog", "inference"],
  offerings: [
    {
      id: "kimi-code-cn",
      provider: "kimi",
      displayName: "Kimi Code 国内版",
      description: "Kimi Code 会员订阅，查看 5 小时、周 / 月配额与加油包余额。",
      websiteUrl: "https://www.kimi.com/code",
      iconKey: "kimi",
      authMethods: [
        { method: "api-key", interaction: "secret-form" },
        { method: "device-code", interaction: "device-code", options: [KIMI_CLI_IDENTITY_OPTION] },
      ],
      plans: kimiCodePlans,
    },
    {
      id: "kimi-code-global",
      provider: "kimi",
      displayName: "Kimi Code 国际版",
      description: "Kimi Code 会员订阅（国际版），查看 5 小时、周 / 月配额与加油包余额。",
      websiteUrl: "https://www.kimi.com/code",
      iconKey: "kimi",
      authMethods: [
        { method: "api-key", interaction: "secret-form" },
        { method: "device-code", interaction: "device-code", options: [KIMI_CLI_IDENTITY_OPTION] },
      ],
      plans: kimiCodePlans,
    },
    {
      id: "kimi-api-key",
      provider: "kimi",
      displayName: "Kimi API",
      description:
        "使用 Moonshot 开放平台 API Key 访问 Kimi 模型，支持 Chat、Responses 与 Messages 协议，可配置协议基础地址。",
      websiteUrl: "https://platform.moonshot.cn",
      iconKey: "kimi",
      supportsSubscriptionUsage: false,
      connectionKind: "editable-routes",
      routeConfig: kimiApiKeyRouteConfig,
      authMethods: [{ method: "api-key", interaction: "secret-form", sourceLabel: "API Key" }],
      plans: [],
    },
  ],
};
