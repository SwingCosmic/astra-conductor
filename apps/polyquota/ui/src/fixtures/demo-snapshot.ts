import {
  POLYQUOTA_SCHEMA_VERSION,
  type PolyQuotaSnapshot,
  type PublicAccount,
  type PublicProviderDescriptor,
  type PublicUsage,
  type ResetCreditRedemption,
  type UsageQuota,
  type UsageQuotaGroup,
} from "../models";
import { createDemoAnalyticsEntries } from "./demo-analytics";

/**
 * 浏览器预览（无 Electron 后端）的综合演示数据：覆盖每个供应商接入点与
 * 多种展示场景——健康/告警/临界用量、旧版套餐、未识别档位、分体与聚合
 * 重置机会、附加信息、原始量刻度、停用账号、尚无用量。
 * 数据是纯展示虚构，不对应任何真实账号；重置卡的消耗模拟见
 * `consumeDemoResetCredit`。
 */

interface DemoAccountSpec {
  id: string;
  provider: string;
  offeringId: string;
  authMethod: string;
  displayName: string;
  maskedIdentifier: string;
  enabled?: boolean;
  credentialState?: PublicAccount["credentialState"];
  tokenExpiresAt?: string | null;
}

function demoAccount(spec: DemoAccountSpec, index: number): PublicAccount {
  const createdAt = new Date(Date.now() - (index + 1) * 86_400_000).toISOString();
  return {
    id: spec.id,
    provider: spec.provider,
    offeringId: spec.offeringId,
    authMethod: spec.authMethod,
    displayName: spec.displayName,
    maskedIdentifier: spec.maskedIdentifier,
    enabled: spec.enabled ?? true,
    credentialState: spec.credentialState ?? "available",
    tokenExpiresAt: spec.tokenExpiresAt ?? null,
    publicMetadata: {},
    createdAt,
    updatedAt: createdAt,
  };
}

/** 偏移分钟数的未来时间：重置时间展示为将来时刻，避免演示数据"已过期"。 */
function inMinutes(minutes: number): string {
  return new Date(Date.now() + minutes * 60_000).toISOString();
}

function percentQuota(
  key: string,
  usedPercent: number,
  options: Partial<UsageQuota> = {},
): UsageQuota {
  const remainingPercentage = 100 - usedPercent;
  const total = options.total ?? 100;
  const used = (usedPercent / 100) * total;
  return {
    key,
    displayName: null,
    windowSeconds: null,
    used,
    total,
    remaining: total - used,
    remainingPercentage,
    resetAt: null,
    unlimited: false,
    ...options,
  };
}

function group(
  key: string,
  quotas: UsageQuota[],
  displayName: string | null = null,
): UsageQuotaGroup {
  return { key, displayName, quotas };
}

/** Grok 的产品用量与账户周额度共用结算时刻，产品行不另标窗口时长。 */
function grokGroup(
  resetAt: string,
  weekly: number,
  used: { chat: number; build: number; bot: number },
): UsageQuotaGroup {
  return group("default", [
    percentQuota("weekly", weekly, { windowSeconds: 604_800, resetAt }),
    percentQuota("product_grokchat", used.chat, { displayName: "GrokChat", resetAt }),
    percentQuota("product_grok_build", used.build, { displayName: "GrokBuild", resetAt }),
    percentQuota("product_grokbot", used.bot, { displayName: "GrokBot", resetAt }),
  ]);
}

function codexCredits(remaining: number): NonNullable<PublicUsage["extraCredits"]> {
  return {
    kind: "aggregate",
    labelKey: "paid-credits",
    entries: [
      {
        key: "paid",
        displayName: null,
        expiresAt: null,
        balance: { kind: "credits", remaining, total: null },
      },
    ],
  };
}

const providers: PublicProviderDescriptor[] = [
  {
    provider: "alibaba",
    displayName: "阿里云",
    iconKey: "qwen",
    offerings: [
      {
        id: "aliyun-token-plan-subscription",
        provider: "alibaba",
        displayName: "百炼 / 千问 Token Plan",
        description: "查看个人版订阅用量和加油包。",
        iconKey: "qwen",
        authMethods: [{ method: "device-code", interaction: "device-code" }],
        plans: [],
      },
    ],
  },
  {
    provider: "openai",
    displayName: "OpenAI",
    iconKey: "openai",
    offerings: [
      {
        id: "codex",
        provider: "openai",
        displayName: "OpenAI Codex",
        description: "查看 ChatGPT 订阅中的 Codex 用量。",
        iconKey: "codex",
        authMethods: [
          { method: "browser-oauth", interaction: "browser-callback" },
          { method: "device-code", interaction: "device-code" },
          {
            method: "cli-import",
            interaction: "local-import",
            sourceLabel: "Codex CLI",
            sourcePathHint: "~/.codex/auth.json",
          },
        ],
        plans: [],
      },
    ],
  },
  {
    provider: "zai",
    displayName: "智谱 / Z.ai",
    iconKey: "zai",
    offerings: [
      {
        id: "bigmodel-coding-plan",
        provider: "zai",
        displayName: "BigModel Coding Plan",
        description: "智谱国内 Coding Plan，查看 5 小时、周配额和重置额度。",
        iconKey: "bigmodel",
        authMethods: [
          {
            method: "cli-import",
            interaction: "local-import",
            sourceLabel: "ZCode",
            sourcePathHint: "~/.zcode/v2/credentials.json",
          },
          { method: "api-key", interaction: "secret-form" },
        ],
        plans: [],
      },
      {
        id: "zai-coding-plan",
        provider: "zai",
        displayName: "Z.ai Coding Plan",
        description: "智谱国际版 Coding Plan，查看 5 小时、周配额和重置额度。",
        iconKey: "zai",
        authMethods: [
          {
            method: "cli-import",
            interaction: "local-import",
            sourceLabel: "ZCode",
            sourcePathHint: "~/.zcode/v2/credentials.json",
          },
          { method: "api-key", interaction: "secret-form" },
        ],
        plans: [],
      },
    ],
  },
  {
    provider: "xai",
    displayName: "xAI",
    iconKey: "xai",
    offerings: [
      {
        id: "grok-build",
        provider: "xai",
        displayName: "Grok Build",
        description: "查看 Grok Build 订阅用量、重置次数和额外额度。",
        iconKey: "grok",
        authMethods: [
          { method: "device-code", interaction: "device-code" },
          { method: "browser-oauth", interaction: "browser-callback" },
          {
            method: "cli-import",
            interaction: "local-import",
            sourceLabel: "Grok CLI",
            sourcePathHint: "~/.grok/auth.json",
          },
        ],
        plans: [],
      },
    ],
  },
  {
    provider: "google",
    displayName: "Google",
    iconKey: "google",
    offerings: [
      {
        id: "antigravity",
        provider: "google",
        displayName: "Antigravity",
        description: "查看 Antigravity 订阅用量。",
        iconKey: "antigravity",
        authMethods: [{ method: "browser-oauth", interaction: "browser-callback" }],
        plans: [],
      },
    ],
  },
  {
    provider: "anthropic",
    displayName: "Anthropic",
    iconKey: "anthropic",
    offerings: [
      {
        id: "claude-code",
        provider: "anthropic",
        displayName: "Claude Code",
        description: "读取 Claude Code OAuth 凭据并查看订阅用量。",
        iconKey: "claude",
        authMethods: [
          {
            method: "cli-import",
            interaction: "local-import",
            sourceLabel: "Claude Code",
            sourcePathHint: "~/.claude/.credentials.json",
          },
        ],
        plans: [],
      },
    ],
  },
  {
    provider: "opencode",
    displayName: "OpenCode",
    iconKey: "opencode",
    offerings: [
      {
        id: "opencode-go",
        provider: "opencode",
        displayName: "OpenCode Go",
        description: "查看 OpenCode Go 的 5 小时、周和月用量。",
        iconKey: "opencode",
        authMethods: [{ method: "api-key", interaction: "secret-form" }],
        plans: [],
      },
    ],
  },
  {
    provider: "github",
    displayName: "GitHub",
    iconKey: "github",
    offerings: [
      {
        id: "github-copilot",
        provider: "github",
        displayName: "GitHub Copilot",
        description: "通过 GitHub 设备码授权查看 Copilot 的月度请求配额。",
        iconKey: "copilot",
        authMethods: [{ method: "device-code", interaction: "device-code" }],
        plans: [],
      },
    ],
  },
];

const accountSpecs: DemoAccountSpec[] = [
  {
    id: "demo-qwen",
    provider: "alibaba",
    offeringId: "aliyun-token-plan-subscription",
    authMethod: "device-code",
    displayName: "千问账号",
    maskedIdentifier: "12***90",
  },
  {
    id: "demo-codex-plus",
    provider: "openai",
    offeringId: "codex",
    authMethod: "cli-import",
    displayName: "codex-main@example.test",
    maskedIdentifier: "co***@example.test",
  },
  {
    id: "demo-codex-pro-100",
    provider: "openai",
    offeringId: "codex",
    authMethod: "browser-oauth",
    displayName: "codex-second@example.test",
    maskedIdentifier: "cs***@example.test",
    tokenExpiresAt: inMinutes(3 * 24 * 60),
  },
  {
    id: "demo-bigmodel-pro",
    provider: "zai",
    offeringId: "bigmodel-coding-plan",
    authMethod: "cli-import",
    displayName: "智谱主力号",
    maskedIdentifier: "c8***4e",
  },
  {
    id: "demo-zai-lite",
    provider: "zai",
    offeringId: "zai-coding-plan",
    authMethod: "api-key",
    displayName: "zai-backup",
    maskedIdentifier: "za***8x",
    enabled: false,
    credentialState: "locked",
  },
  {
    id: "demo-grok-legacy",
    provider: "xai",
    offeringId: "grok-build",
    authMethod: "device-code",
    displayName: "grok-存量号",
    maskedIdentifier: "gr***@example.test",
  },
  {
    id: "demo-grok-ultra",
    provider: "xai",
    offeringId: "grok-build",
    authMethod: "browser-oauth",
    displayName: "grok-ultra@example.test",
    maskedIdentifier: "gu***@example.test",
    tokenExpiresAt: inMinutes(5 * 60),
  },
  {
    id: "demo-antigravity-edge",
    provider: "google",
    offeringId: "antigravity",
    authMethod: "browser-oauth",
    displayName: "antigravity@example.test",
    maskedIdentifier: "an***@example.test",
    tokenExpiresAt: inMinutes(50),
  },
  {
    id: "demo-claude-max",
    provider: "anthropic",
    offeringId: "claude-code",
    authMethod: "cli-import",
    displayName: "claude@example.test",
    maskedIdentifier: "cj***@example.test",
  },
  {
    id: "demo-opencode-go",
    provider: "opencode",
    offeringId: "opencode-go",
    authMethod: "api-key",
    displayName: "opencode-go",
    maskedIdentifier: "oc***7q",
  },
  {
    id: "demo-copilot-free",
    provider: "github",
    offeringId: "github-copilot",
    authMethod: "device-code",
    displayName: "copilot@example.test",
    maskedIdentifier: "oct***ot",
  },
];

function demoUsage(): Record<string, PublicUsage | null> {
  const now = new Date();
  const fetchedAt = now.toISOString();
  const copilotResetAt = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1),
  ).toISOString();
  // OpenCode Go 每周一 00:00 UTC 重置。
  const nextMonday = new Date(now);
  nextMonday.setUTCDate(now.getUTCDate() + ((8 - now.getUTCDay()) % 7 || 7));
  nextMonday.setUTCHours(0, 0, 0, 0);
  const subscriptionEnd = new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(inMinutes(85 * 24 * 60)));
  const usage = (partial: Omit<PublicUsage, "accountId" | "fetchedAt">): PublicUsage => ({
    accountId: "",
    fetchedAt,
    ...partial,
  });
  const byId: Record<string, PublicUsage | null> = {
    "demo-qwen": usage({
      plan: "lite",
      planKey: "lite",
      planLabel: "Lite",
      overallRemainingPercentage: 96,
      groups: [
        group("default", [
          {
            key: "monthly",
            displayName: "月 Credits",
            windowSeconds: 2592000,
            used: 800,
            total: 20000,
            remaining: 19200,
            remainingPercentage: 96,
            resetAt: inMinutes(25 * 24 * 60),
            unlimited: false,
            rawAmounts: true,
          },
        ]),
      ],
      extras: [
        { key: "subscription-end", value: `${subscriptionEnd}（剩余 85 天）` },
        { key: "auto-renew", value: "未开启" },
      ],
      resetCredits: null,
      extraCredits: {
        labelKey: "addon-pack",
        kind: "itemized",
        entries: [20_000, 20_000].map((remaining, i) => ({
          key: "pack-" + (i + 1),
          displayName: null,
          expiresAt: null,
          balance: { kind: "credits", remaining, total: 20000 },
        })),
      },
    }),
    // Codex Plus：健康档、重置次数与额外额度。
    "demo-codex-plus": usage({
      plan: "plus",
      planKey: "plus",
      planLabel: "Plus",
      overallRemainingPercentage: 72,
      groups: [
        group("default", [
          percentQuota("session", 28, {
            windowSeconds: 18_000,
            resetAt: inMinutes(180),
          }),
          percentQuota("weekly", 19, {
            windowSeconds: 604_800,
            resetAt: inMinutes(4 * 24 * 60),
          }),
        ]),
      ],
      extras: [],
      extraCredits: codexCredits(12.5),
      resetCredits: {
        labelKey: "reset-opportunity",
        canRedeem: true,
        kind: "aggregate",
        totals: [{ type: "banked", total: 2 }],
      },
    }),
    // Codex Pro 100：主窗口本身就是周额度。
    "demo-codex-pro-100": usage({
      plan: "prolite",
      planKey: "pro-100",
      planLabel: "Pro 100",
      overallRemainingPercentage: 8,
      groups: [
        group("default", [
          percentQuota("session", 92, {
            displayName: "Weekly",
            windowSeconds: 604_800,
            resetAt: inMinutes(2 * 24 * 60),
          }),
        ]),
      ],
      extras: [],
      extraCredits: codexCredits(0),
      resetCredits: {
        labelKey: "reset-opportunity",
        canRedeem: true,
        kind: "itemized",
        items: [],
      },
    }),
    // BigModel Pro：真实原始量刻度（积分）+ 逐项重置额度（带过期时间）。
    "demo-bigmodel-pro": usage({
      plan: "Glm Coding Pro",
      planKey: "pro",
      planLabel: "Pro",
      overallRemainingPercentage: 38,
      groups: [
        group("default", [
          {
            key: "session",
            displayName: "5 Hours Quota",
            windowSeconds: 18_000,
            used: 7_440,
            total: 12_000,
            remaining: 4_560,
            remainingPercentage: 38,
            resetAt: inMinutes(160),
            unlimited: false,
            rawAmounts: true,
          },
          {
            key: "weekly",
            displayName: "Weekly Quota",
            windowSeconds: 604_800,
            used: 37_200,
            total: 60_000,
            remaining: 22_800,
            remainingPercentage: 38,
            resetAt: inMinutes(3 * 24 * 60),
            unlimited: false,
            rawAmounts: true,
          },
        ]),
      ],
      extras: [],
      extraCredits: null,
      resetCredits: {
        labelKey: "reset-card",
        canRedeem: true,
        kind: "itemized",
        items: [
          {
            id: "demo-reset-hourly",
            type: "five-hour",
            expiresAt: inMinutes(3 * 24 * 60),
          },
          { id: "demo-reset-weekly", type: "weekly", expiresAt: inMinutes(9 * 24 * 60) },
        ],
      },
    }),
    // Z.ai Lite：停用账号 + 尚无用量（卡片空态 + 停用提示叠加）。
    "demo-zai-lite": null,
    // Grok 存量 SuperGrok Pro：旧版套餐（原始串仍报 SuperGrok Pro 形态）+
    // 逐次重置、只读余额与自动充值状态。
    "demo-grok-legacy": usage({
      plan: "SuperGrok Pro",
      planKey: "supergrok-pro",
      planLabel: "SuperGrok Pro",
      planLegacy: true,
      overallRemainingPercentage: 45,
      groups: [grokGroup(inMinutes(5 * 24 * 60), 55, { chat: 17, build: 31, bot: 7 })],
      extras: [{ key: "auto-top-up", value: "已停用" }],
      extraCredits: {
        kind: "aggregate",
        labelKey: "extra-credits",
        entries: [
          {
            key: "prepaid",
            displayName: null,
            expiresAt: null,
            balance: {
              kind: "money",
              currency: "USD",
              remainingCents: 1234,
              totalCents: null,
            },
          },
        ],
      },
      resetCredits: {
        kind: "itemized",
        labelKey: "reset-opportunity",
        canRedeem: true,
        items: [
          { id: "demo-grok-first", type: "grok-reset", expiresAt: inMinutes(5400) },
          { id: "demo-grok-second", type: "grok-reset", expiresAt: null },
        ],
      },
    }),
    // Grok Ultra：新档位、健康用量。
    "demo-grok-ultra": usage({
      plan: "ultra",
      planKey: "ultra",
      planLabel: "Ultra",
      overallRemainingPercentage: 88,
      groups: [grokGroup(inMinutes(6 * 24 * 60), 12, { chat: 3, build: 7, bot: 2 })],
      extras: [],
      extraCredits: null,
      resetCredits: null,
    }),
    // 未识别套餐仍保留原名，已知模型族按官方窗口展示（other_models 排除，双组等权平均 35%）。
    "demo-antigravity-edge": usage({
      plan: "Antigravity Edge Quota",
      planKey: null,
      planLabel: "Antigravity Edge Quota",
      overallRemainingPercentage: 35,
      groups: [
        ...[
          { key: "gemini_models", name: "Gemini Models", weekly: 45, fiveHour: 70 },
          {
            key: "claude_and_gpt_models",
            name: "Claude and GPT models",
            weekly: 60,
            fiveHour: 30,
          },
        ].map(({ key, name, weekly, fiveHour }) =>
          group(
            key,
            [
              percentQuota("weekly", weekly, {
                displayName: "Weekly Limit Remaining",
                windowSeconds: 604_800,
                resetAt: inMinutes(4 * 24 * 60),
              }),
              percentQuota("five_hour", fiveHour, {
                displayName: "Five Hour Limit Remaining",
                windowSeconds: 18_000,
                resetAt: inMinutes(190),
              }),
            ],
            name,
          ),
        ),
        group(
          "other_models",
          [
            percentQuota("remaining", 0, {
              displayName: "模型最低剩余额度",
              detail: "上游未提供模型分组或额度周期",
            }),
          ],
          "其它",
        ),
      ],
      extras: [],
      extraCredits: {
        labelKey: "google-one-ai",
        kind: "aggregate",
        entries: [100, 50].map((remaining, i) => ({
          key: "google-one-ai-" + (i + 1),
          displayName: null,
          expiresAt: null,
          balance: { kind: "credits", remaining, total: null },
        })),
      },
      resetCredits: null,
    }),
    // Claude Max：会话与周配额。
    "demo-claude-max": usage({
      plan: "max",
      planKey: "max-5x",
      planLabel: "Max",
      overallRemainingPercentage: 67,
      groups: [
        group("default", [
          percentQuota("session", 24, {
            displayName: "5-hour",
            windowSeconds: 18_000,
            resetAt: inMinutes(210),
          }),
          percentQuota("weekly", 33, {
            displayName: "Weekly",
            windowSeconds: 604_800,
            resetAt: inMinutes(5 * 24 * 60),
          }),
        ]),
      ],
      extras: [],
      extraCredits: null,
      resetCredits: null,
    }),
    // OpenCode Go：三个独立的有限窗口。
    "demo-opencode-go": usage({
      plan: "OpenCode Go",
      planKey: "opencode-go",
      planLabel: "OpenCode Go",
      overallRemainingPercentage: 64,
      groups: [
        group("default", [
          percentQuota("session", 36, {
            displayName: "$12 / 5-hour",
            total: 12,
            windowSeconds: 18_000,
            resetAt: inMinutes(150),
          }),
          percentQuota("weekly", 22, {
            displayName: "$30 / week",
            total: 30,
            windowSeconds: 604_800,
            resetAt: nextMonday.toISOString(),
          }),
          percentQuota("monthly", 15, {
            displayName: "$60 / month",
            total: 60,
            windowSeconds: 30 * 86_400,
            resetAt: inMinutes(20 * 24 * 60),
          }),
        ]),
      ],
      extras: [],
      extraCredits: null,
      resetCredits: null,
    }),
    // Copilot Free：对话和代码补全分别计数。
    "demo-copilot-free": usage({
      plan: "individual",
      planKey: "copilot-free",
      planLabel: "Copilot Free",
      overallRemainingPercentage: 68,
      groups: [
        group("default", [
          percentQuota("chat", 32, {
            displayName: "对话补全",
            windowSeconds: 30 * 86_400,
            resetAt: copilotResetAt,
            total: 200,
            rawAmounts: true,
          }),
          percentQuota("completions", 25, {
            displayName: "代码补全",
            windowSeconds: 30 * 86_400,
            resetAt: copilotResetAt,
            total: 2_000,
            rawAmounts: true,
          }),
        ]),
      ],
      extras: [],
      extraCredits: null,
      resetCredits: null,
    }),
  };
  for (const spec of accountSpecs) {
    const value = byId[spec.id] ?? null;
    if (value) value.accountId = spec.id;
    byId[spec.id] = value;
  }
  return byId;
}

export function createDemoSnapshot(): PolyQuotaSnapshot {
  return {
    schemaVersion: POLYQUOTA_SCHEMA_VERSION,
    instanceId: "test-instance",
    revision: 1,
    generatedAt: new Date().toISOString(),
    providers,
    accounts: accountSpecs.map((spec, index) => demoAccount(spec, index)),
    usageByAccountId: demoUsage(),
    analyticsByAccountId: createDemoAnalyticsEntries(),
    // 聚合剩余度取演示数据中具有代表性的读数，不在此复算 core 的加权逻辑。
    compositeRemaining: {
      status: "complete",
      sessionScore: 52,
      weeklyScore: 28,
      remaining: 28,
      band: "attention",
      sessionBand: "attention",
      weeklyBand: "attention",
      enabledAccountCount: 10,
      scoredAccountCount: 10,
    },
    operations: [],
    settings: {
      pollingEnabled: false,
      pollingIntervalMinutes: 15,
      taskbarProgressEnabled: true,
    },
    scheduler: {
      status: "disabled",
      intervalMinutes: 15,
      nextRunAt: null,
      lastRunStartedAt: null,
      lastRunFinishedAt: null,
      lastResult: null,
    },
  };
}

/**
 * 重置卡消耗模拟：移除对应的演示重置机会（分体按 id、聚合按类型扣减，
 * 耗尽后保留零值），并把该账号全部配额与总体剩余度回满。
 * 返回兑换结果；账号不存在或没有匹配的重置机会时返回 null。
 */
export function consumeDemoResetCredit(
  snapshot: PolyQuotaSnapshot,
  accountId: string,
  redemption: ResetCreditRedemption,
): { remainingResetCredits: number } | null {
  const usage = snapshot.usageByAccountId[accountId];
  if (!usage?.resetCredits?.canRedeem || usage.resetCredits.kind === "inventory")
    return null;
  const credits = usage.resetCredits;
  let remaining: number;
  if (credits.kind === "itemized") {
    if (redemption.kind !== "item") return null;
    // items 是 readonly 数组，替换引用而不是原地 splice。
    const next = credits.items.filter(item => item.id !== redemption.itemId);
    if (next.length === credits.items.length) return null;
    credits.items = next;
    remaining = next.length;
  } else {
    if (redemption.kind !== "aggregate") return null;
    if (redemption.type === undefined && credits.totals.length !== 1) return null;
    const bucket = redemption.type
      ? credits.totals.find(total => total.type === redemption.type)
      : (credits.totals[0] ?? null);
    if (!bucket || bucket.total <= 0) return null;
    bucket.total -= 1;
    remaining = credits.totals.reduce((sum, total) => sum + total.total, 0);
  }
  refillDemoUsage(usage);
  return { remainingResetCredits: remaining };
}

/** 用量回满：有限配额 used 归零、剩余与百分比回满，无限与未提供刻度保持原样。 */
function refillDemoUsage(usage: PublicUsage): void {
  const percentages: number[] = [];
  for (const quotaGroup of usage.groups) {
    for (const quota of quotaGroup.quotas) {
      if (quota.unlimited) continue;
      quota.used = 0;
      if (quota.total > 0) {
        quota.remaining = quota.total;
        quota.remainingPercentage = 100;
        percentages.push(100);
      } else {
        quota.remaining = null;
        quota.remainingPercentage = null;
      }
    }
  }
  usage.overallRemainingPercentage = percentages.length ? Math.min(...percentages) : null;
  usage.fetchedAt = new Date().toISOString();
}
