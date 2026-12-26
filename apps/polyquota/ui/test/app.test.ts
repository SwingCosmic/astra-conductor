import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "../src/App.vue";
import { createDemoSnapshot } from "../src/fixtures/demo-snapshot";
import { AuthDialog as AuthModal, providerServiceKey } from "@astra-conductor/shared-ui";
import QuotaCard from "../src/components/QuotaCard.vue";
import type {
  PolyQuotaSnapshot,
  PublicAccount,
  PublicOfferingDescriptor,
  PublicProviderDescriptor,
  PublicUsage,
} from "../src/models";
import { ProvidersPage as ProvidersView } from "@astra-conductor/shared-ui";
import UsageView from "../src/pages/UsageView.vue";
import {
  EmptyPolyQuotaService,
  type IPolyQuotaService,
} from "../src/services/polyquota-service";
import { polyQuotaServiceKey } from "../src/services/polyquota-service-vue";
import {
  accountPresentation,
  authMethodLabel,
  catalogPresentations,
  extraLabel,
  isLegacyPlan,
  isMissingPlan,
  isUnrecognizedPlan,
  planTagLabel,
  quotaLabel,
  resetCreditTypeLabel,
} from "../src/presentation";
import {
  alertCount,
  attentionCount,
  defaultUsageFilter,
  visibleAccounts,
} from "../src/usage-filters";
import {
  POLYQUOTA_SCHEMA_VERSION,
  emptyCompositeRemaining,
} from "@astra-conductor/contract/polyquota";

const codexPlans: PublicOfferingDescriptor["plans"] = [
  { key: "plus", displayName: "Plus" },
  { key: "pro-100", displayName: "Pro 100" },
];

const providerCatalogFixture: PublicProviderDescriptor[] = [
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
        plans: codexPlans,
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
        description: "查看 Grok Build 订阅用量。",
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
        plans: [
          { key: "copilot-pro", displayName: "Copilot Pro" },
          { key: "copilot-pro-plus", displayName: "Copilot Pro+" },
        ],
      },
    ],
  },
];

const account: PublicAccount = {
  id: "account-1",
  provider: "openai",
  offeringId: "codex",
  authMethod: "cli-import",
  displayName: "test@example.test",
  maskedIdentifier: "te***@example.test",
  enabled: true,
  credentialState: "available",
  tokenExpiresAt: null,
  publicMetadata: {},
  createdAt: "2026-09-24T00:00:00.000Z",
  updatedAt: "2026-09-24T00:00:00.000Z",
};

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function mountApp(service: IPolyQuotaService) {
  return mount(App, {
    global: {
      provide: {
        [polyQuotaServiceKey as symbol]: service,
        [providerServiceKey as symbol]: service.providers,
      },
    },
  });
}

function snapshot(
  accounts: PublicAccount[],
  usageByAccountId: Record<string, PublicUsage | null> = Object.fromEntries(
    accounts.map(item => [item.id, null]),
  ),
  revision = 1,
): PolyQuotaSnapshot {
  return {
    schemaVersion: POLYQUOTA_SCHEMA_VERSION,
    instanceId: "test-instance",
    revision,
    generatedAt: "2026-09-27T00:00:00.000Z",
    providers: providerCatalogFixture,
    accounts,
    usageByAccountId,
    analyticsByAccountId: {},
    compositeRemaining: emptyCompositeRemaining(),
    operations: [],
    settings: {
      pollingEnabled: true,
      pollingIntervalMinutes: 15,
      taskbarProgressEnabled: true,
    },
    scheduler: {
      status: "waiting",
      intervalMinutes: 15,
      nextRunAt: "2026-09-27T00:15:00.000Z",
      lastRunStartedAt: null,
      lastRunFinishedAt: null,
      lastResult: null,
    },
  };
}

function serviceWithSnapshot(
  value: PolyQuotaSnapshot,
  overrides: Partial<EmptyPolyQuotaService> = {},
): IPolyQuotaService {
  const service = new EmptyPolyQuotaService();
  vi.spyOn(service, "getSnapshot").mockResolvedValue({ ok: true, value });
  return Object.assign(service, overrides);
}

function catalogRow(offeringId: string) {
  const row = catalogPresentations(providerCatalogFixture).find(
    item => item.id === offeringId,
  );
  if (!row) throw new Error(`missing presentation: ${offeringId}`);
  return row;
}

describe("desktop account UI", () => {
  it.each(["antigravity", "codex"])(
    "opens only the first quota group and preserves manual toggles on refresh for %s",
    async provider => {
      const usage: PublicUsage = {
        accountId: account.id,
        plan: "Pro",
        planKey: "pro",
        planLabel: "Pro",
        overallRemainingPercentage: null,
        groups: ["first", "second", "third"].map(key => ({
          key,
          displayName: key,
          quotas: [],
        })),
        extras: [],
        extraCredits: null,
        resetCredits: null,
        fetchedAt: "2026-11-28T00:00:00Z",
      };
      const wrapper = mount(QuotaCard, {
        props: {
          account: { ...account, provider, offeringId: provider },
          busy: false,
          usage: null,
        },
      });
      await wrapper.setProps({ usage });
      const expanded = () =>
        wrapper
          .findAll(".group-toggle")
          .map(toggle => toggle.attributes("aria-expanded"));
      expect(expanded()).toEqual(["true", "false", "false"]);

      const [first, second] = wrapper.findAll(".group-toggle");
      await first!.trigger("click");
      await second!.trigger("click");
      await wrapper.setProps({ usage: { ...usage, fetchedAt: "2026-11-28T00:05:00Z" } });
      expect(expanded()).toEqual(["false", "true", "false"]);
      expect(
        wrapper.findAll(".collapsible-panel").map(panel => panel.attributes("data-open")),
      ).toEqual(["false", "true", "false"]);
    },
  );

  it("shows session and weekly rings from the snapshot remaining scores", async () => {
    const wrapper = mountApp(
      serviceWithSnapshot({
        ...snapshot([]),
        compositeRemaining: {
          status: "complete",
          sessionScore: 80,
          weeklyScore: 40.4,
          remaining: 40.4,
          band: "attention",
          sessionBand: "healthy",
          weeklyBand: "attention",
          enabledAccountCount: 2,
          scoredAccountCount: 2,
        },
      }),
    );
    await flushPromises();

    const values = wrapper.findAll(".usage-score-value");
    expect(values).toHaveLength(2);
    expect(values[0]?.text()).toBe("80");
    expect(values[1]?.text()).toBe("40");
    expect(wrapper.find(".usage-score-fill.score-band-healthy").exists()).toBe(true);
    expect(wrapper.find(".usage-score-fill.score-band-attention").exists()).toBe(true);
  });

  it("derives presentation rows purely from the catalog", () => {
    const codex = catalogRow("codex");
    expect(codex.provider).toBe("openai");
    expect(codex.name).toBe("OpenAI Codex");
    expect(codex.description).toBe("查看 ChatGPT 订阅中的 Codex 用量。");
    // 占位字符统一取展示名首字符大写，只在无图标资产时渲染。
    expect(codex.mark).toBe("O");
    expect(codex.icon).toMatch(/openai\.svg$/);
    expect(codex.cliImportPath).toBe("~/.codex/auth.json");
    expect(codex.authMethods.map(method => method.label)).toEqual([
      "浏览器 OAuth",
      "设备码",
      "Codex CLI",
    ]);
    // 套餐标签直接消费主进程解析结果（planLabel），前端不做任何匹配；
    // 未识别档位以 planKey: null 显式暴露，展示回退原文并带可见提示。
    const resolvedUsage = (
      plan: string,
      planKey: string | null,
      planLabel: string | null,
    ) =>
      ({
        accountId: account.id,
        plan,
        planKey,
        planLabel,
        overallRemainingPercentage: null,
        groups: [],
        extras: [],
        extraCredits: null,
        resetCredits: null,
        fetchedAt: "2026-09-27T00:00:00.000Z",
      }) satisfies PublicUsage;
    expect(planTagLabel(resolvedUsage("prolite", "pro-100", "Pro 100"))).toBe("Pro 100");
    expect(planTagLabel(resolvedUsage("mystery-tier", null, "mystery-tier"))).toBe(
      "mystery-tier",
    );
    expect(planTagLabel(null)).toBeNull();
    expect(isUnrecognizedPlan(resolvedUsage("mystery-tier", null, "mystery-tier"))).toBe(
      true,
    );
    expect(isUnrecognizedPlan(resolvedUsage("prolite", "pro-100", "Pro 100"))).toBe(
      false,
    );
    expect(isUnrecognizedPlan(resolvedUsage("", null, null))).toBe(false);
    // 档位缺失（有窗口但上游停报等级，如 2026-12-17 的 Kimi 旧档观测）必须
    // 可见；无窗口的空 plan 是 Free / Go 的正常形态，不算缺失。
    const withWindows = (plan: string) =>
      ({
        ...resolvedUsage(plan, plan ? "plus" : null, plan || null),
        groups: [
          {
            key: "default",
            displayName: null,
            quotas: [
              {
                key: "weekly",
                displayName: null,
                windowSeconds: 604_800,
                used: 0,
                total: 100,
                remaining: 100,
                remainingPercentage: 100,
                resetAt: null,
                unlimited: false,
              },
            ],
          },
        ],
      }) satisfies PublicUsage;
    expect(isMissingPlan(withWindows(""))).toBe(true);
    expect(isMissingPlan(withWindows("plus"))).toBe(false);
    expect(isMissingPlan(resolvedUsage("", null, null))).toBe(false);
    expect(isMissingPlan(null)).toBe(false);
    // 占位符跟随名称首字符；未知 offering 不回退到第一行。
    expect(catalogRow("grok-build").mark).toBe("G");
    const unknown = accountPresentation(
      { ...account, offeringId: "unknown-offering" },
      providerCatalogFixture,
    );
    expect(unknown.name).toBe("unknown-offering");
    expect(unknown.mark).toBe("U");
  });

  it("maps quota labels through native names and window durations only", () => {
    expect(
      quotaLabel({
        key: "session",
        displayName: null,
        windowSeconds: 18_000,
        used: 10,
        total: 100,
        remaining: 90,
        remainingPercentage: 90,
        resetAt: null,
        unlimited: false,
      }),
    ).toBe("5 Hours");
    expect(
      quotaLabel({
        key: "session",
        displayName: "Weekly",
        windowSeconds: 604_800,
        used: 10,
        total: 100,
        remaining: 90,
        remainingPercentage: 90,
        resetAt: null,
        unlimited: false,
      }),
    ).toBe("Weekly");
    expect(
      quotaLabel({
        key: "weekly",
        displayName: "Session",
        windowSeconds: 18_000,
        used: 10,
        total: 100,
        remaining: 90,
        remainingPercentage: 90,
        resetAt: null,
        unlimited: false,
      }),
    ).toBe("5 Hours");
    // 原生名已携带窗口信息时不再追加时长后缀（分隔符/复数差异不算新信息）：
    expect(
      quotaLabel({
        key: "3p-5h",
        displayName: "Five Hour Limit Remaining",
        windowSeconds: 18000,
        used: 0,
        total: 100,
        remaining: 100,
        remainingPercentage: 100,
        resetAt: null,
        unlimited: false,
      }),
    ).toBe("Five Hour Limit Remaining");
    // GLM 的 "5 Hours Quota" 不再展示成 "5 Hours Quota · 5-hour"。
    expect(
      quotaLabel({
        key: "session",
        displayName: "5 Hours Quota",
        windowSeconds: 18_000,
        used: 10,
        total: 100,
        remaining: 90,
        remainingPercentage: 90,
        resetAt: null,
        unlimited: false,
      }),
    ).toBe("5 Hours Quota");
    expect(
      quotaLabel({
        key: "weekly",
        displayName: "Weekly Quota",
        windowSeconds: 604_800,
        used: 10,
        total: 100,
        remaining: 90,
        remainingPercentage: 90,
        resetAt: null,
        unlimited: false,
      }),
    ).toBe("Weekly Quota");
    // 原生名不含窗口信息时后缀仍有增益。
    expect(
      quotaLabel({
        key: "premium",
        displayName: "Premium",
        windowSeconds: 18_000,
        used: 10,
        total: 100,
        remaining: 90,
        remainingPercentage: 90,
        resetAt: null,
        unlimited: false,
      }),
    ).toBe("Premium · 5 Hours");
    expect(
      quotaLabel({
        key: "code_review",
        displayName: null,
        windowSeconds: null,
        used: 0,
        total: 0,
        remaining: null,
        remainingPercentage: null,
        resetAt: null,
        unlimited: false,
      }),
    ).toBe("code review");
    expect(resetCreditTypeLabel("five-hour")).toBe("5 小时周期");
    expect(resetCreditTypeLabel("weekly")).toBe("每周周期");
    expect(resetCreditTypeLabel("banked")).toBe("结转额度");
    expect(resetCreditTypeLabel("future-kind")).toBe("future kind");
    expect(extraLabel({ key: "auto-top-up", value: "已停用" })).toBe("自动充值");
    expect(extraLabel({ key: "future-extra", value: "x" })).toBe("future extra");
    expect(extraLabel({ key: "month-code-share", value: "4.3%" })).toBe("本月 Code 占用");
    // 阿里 Token Plan 订阅：状态、到期与自动续费。
    expect(extraLabel({ key: "subscription-end", value: "x" })).toBe("订阅到期");
    expect(extraLabel({ key: "auto-renew", value: "已开启" })).toBe("自动续费");
    // 旧版套餐判定：消费 planLegacy，只对已识别档位生效。
    const legacyUsage = (planKey: string | null, planLegacy: boolean) =>
      ({
        accountId: "legacy-check",
        plan: "SuperGrok Pro",
        planKey,
        planLabel: "SuperGrok Pro",
        planLegacy,
        overallRemainingPercentage: null,
        groups: [],
        extras: [],
        extraCredits: null,
        resetCredits: null,
        fetchedAt: "2026-09-27T00:00:00.000Z",
      }) satisfies PublicUsage;
    expect(isLegacyPlan(legacyUsage("supergrok-pro", true))).toBe(true);
    expect(isLegacyPlan(legacyUsage("supergrok-pro", false))).toBe(false);
    expect(isLegacyPlan(legacyUsage(null, true))).toBe(false);
    expect(isLegacyPlan(null)).toBe(false);
    expect(authMethodLabel("cli-import")).toBe("CLI 导入");
  });

  it("renders the CLI import hint from the catalog source path", async () => {
    const catalogCodex = catalogRow("codex");
    expect(catalogCodex.cliImportPath).toBe("~/.codex/auth.json");
    expect(catalogRow("bigmodel-coding-plan").cliImportPath).toBe(
      "~/.zcode/v2/credentials.json",
    );

    const service = Object.assign(new EmptyPolyQuotaService(), {
      startAuth: vi.fn().mockResolvedValue({
        ok: true,
        value: { status: "completed", account },
      }),
    });
    const wrapper = mount(AuthModal, {
      props: { provider: catalogCodex },
      global: {
        provide: {
          [polyQuotaServiceKey as symbol]: service,
          [providerServiceKey as symbol]: service.providers,
        },
      },
    });
    const cliTab = wrapper
      .findAll(".auth-tabs button")
      .find(button => button.text() === "Codex CLI");
    await cliTab!.trigger("click");

    expect(wrapper.text()).toContain("检测本地 Codex CLI 凭据文件");
    expect(wrapper.text()).toContain("~/.codex/auth.json");
  });

  it("marks unrecognized plan tiers visibly instead of silently defaulting", () => {
    const wrapper = mount(QuotaCard, {
      props: {
        account,
        busy: false,
        providers: providerCatalogFixture,
        usage: {
          accountId: account.id,
          // 目录未命中：展示回退原文，且套餐标签旁有可见提示（不再无声落默认倍率）。
          plan: "ChatGPT Super Ultra",
          planKey: null,
          planLabel: "ChatGPT Super Ultra",
          overallRemainingPercentage: 80,
          groups: [],
          extras: [],
          extraCredits: null,
          resetCredits: null,
          fetchedAt: "2026-09-24T00:00:00.000Z",
        },
      },
    });
    const tag = wrapper.get(".plan-tag");
    expect(tag.text()).toBe("ChatGPT Super Ultra?");
    expect(tag.classes()).toContain("is-unrecognized");
    expect(tag.attributes("title")).toContain("未识别的订阅档位");
    // 未识别档位无从判断新旧，不展示旧版标记。
    expect(wrapper.find(".plan-tag-legacy").exists()).toBe(false);
  });

  it("renders a visible placeholder tag when a windowed account carries no plan at all", () => {
    // 2026-12-17 Kimi 旧档观测：/usages 停报会员等级而额度窗口仍在——标签若
    // 无声消失，漂移样本就无从收集。占位"无档位?"与未识别共用虚线问号提示。
    const wrapper = mount(QuotaCard, {
      props: {
        account: { ...account, provider: "moonshot", offeringId: "kimi-code-cn" },
        busy: false,
        providers: providerCatalogFixture,
        usage: {
          accountId: account.id,
          plan: "",
          planKey: null,
          planLabel: null,
          overallRemainingPercentage: 42,
          groups: [
            {
              key: "default",
              displayName: null,
              quotas: [
                {
                  key: "session",
                  displayName: null,
                  windowSeconds: 18_000,
                  used: 58,
                  total: 100,
                  remaining: 42,
                  remainingPercentage: 42,
                  resetAt: null,
                  unlimited: false,
                },
              ],
            },
          ],
          extras: [],
          extraCredits: null,
          resetCredits: null,
          fetchedAt: "2026-12-17T00:00:00.000Z",
        },
      },
    });
    const tag = wrapper.get(".plan-tag");
    expect(tag.text()).toBe("无档位?");
    expect(tag.classes()).toContain("is-unrecognized");
    expect(tag.attributes("title")).toContain("上游未返回会员等级");
    // 无窗口的空 plan（Free / Go 形态）维持不渲染标签。
    const windowless = mount(QuotaCard, {
      props: {
        account,
        busy: false,
        providers: providerCatalogFixture,
        usage: {
          accountId: account.id,
          plan: "",
          planKey: null,
          planLabel: null,
          overallRemainingPercentage: null,
          groups: [{ key: "default", displayName: null, quotas: [] }],
          extras: [],
          extraCredits: null,
          resetCredits: null,
          fetchedAt: "2026-12-17T00:00:00.000Z",
        },
      },
    });
    expect(windowless.find(".plan-tag").exists()).toBe(false);
  });

  it("opens the plan detail popover from the plan tag with raw identifiers and resolved keys", async () => {
    // 2026-12-16 真实样本形态：上游原文 SuperGrokLite，目录解析 plus（1x）。
    const service = serviceWithSnapshot(snapshot([]), {
      getUsagePlanDetail: vi.fn().mockResolvedValue({
        ok: true as const,
        value: {
          accountId: account.id,
          provider: "xai",
          offeringId: "grok-build",
          plan: "SuperGrokLite",
          rawPlanLabel: null,
          planKey: "plus",
          planDisplayName: "Plus",
          planLegacy: false,
          multiplier: 1,
          fetchedAt: "2026-12-16T00:00:00.000Z",
        },
      }),
    });
    const wrapper = mount(QuotaCard, {
      props: {
        account: { ...account, provider: "xai", offeringId: "grok-build" },
        busy: false,
        providers: providerCatalogFixture,
        usage: {
          accountId: account.id,
          plan: "SuperGrokLite",
          planKey: "plus",
          planLabel: "Plus",
          overallRemainingPercentage: 99,
          groups: [],
          extras: [],
          extraCredits: null,
          resetCredits: null,
          fetchedAt: "2026-12-16T00:00:00.000Z",
        },
      },
      global: { provide: { [polyQuotaServiceKey as symbol]: service } },
    });
    // 浮层经 Teleport 渲染到 body（卡片 overflow: hidden 会剪裁）。
    expect(document.querySelector(".plan-popover")).toBeNull();
    await wrapper.get(".plan-tag").trigger("click");
    await flushPromises();
    const popover = document.querySelector(".plan-popover");
    expect(popover?.textContent).toContain("SuperGrokLite");
    expect(popover?.textContent).toContain("Plus");
    expect(popover?.textContent).toContain("1x");
    await document
      .querySelector(".plan-popover-backdrop")!
      .dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await flushPromises();
    expect(document.querySelector(".plan-popover")).toBeNull();
  });

  it("shows a retryable failure mask in the popover when the detail request fails", async () => {
    // 孤立挂载没有宿主服务：遮罩态给出可见失败提示（原始标识始终在标签上可见）。
    const wrapper = mount(QuotaCard, {
      props: {
        account,
        busy: false,
        providers: providerCatalogFixture,
        usage: {
          accountId: account.id,
          plan: "ChatGPT Super Ultra",
          planKey: null,
          planLabel: "ChatGPT Super Ultra",
          overallRemainingPercentage: 80,
          groups: [],
          extras: [],
          extraCredits: null,
          resetCredits: null,
          fetchedAt: "2026-09-24T00:00:00.000Z",
        },
      },
    });
    await wrapper.get(".plan-tag").trigger("click");
    await flushPromises();
    const popover = document.querySelector(".plan-popover");
    expect(popover?.querySelector(".plan-popover-mask")?.textContent).toContain(
      "获取失败",
    );
    // 失败态点击遮罩重试：仍无服务，保持失败提示。
    await document
      .querySelector(".plan-popover-mask")!
      .dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await flushPromises();
    expect(
      document.querySelector(".plan-popover-mask")?.classList.contains("is-failed"),
    ).toBe(true);
    await document
      .querySelector(".plan-popover-backdrop")!
      .dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await flushPromises();
    expect(document.querySelector(".plan-popover")).toBeNull();
  });

  it("shows a legacy badge next to the plan tag for catalog legacy plans", () => {
    const wrapper = mount(QuotaCard, {
      props: {
        account: { ...account, provider: "xai", offeringId: "grok-build" },
        busy: false,
        providers: providerCatalogFixture,
        usage: {
          accountId: account.id,
          // 目录命中 legacy 条目：planLegacy 随快照下发，标签右侧追加"旧版"。
          plan: "SuperGrok Pro",
          planKey: "supergrok-pro",
          planLabel: "SuperGrok Pro",
          planLegacy: true,
          overallRemainingPercentage: 45,
          groups: [],
          extras: [],
          extraCredits: null,
          resetCredits: null,
          fetchedAt: "2026-09-24T00:00:00.000Z",
        },
      },
    });
    const tags = wrapper.findAll(".provider-title .plan-tag");
    expect(tags).toHaveLength(2);
    expect(tags[0]?.text()).toBe("SuperGrok Pro");
    expect(tags[1]?.text()).toBe("旧版");
    expect(tags[1]?.classes()).toContain("plan-tag-legacy");
    expect(tags[1]?.attributes("title")).toContain("旧版套餐");
  });

  it("keeps refresh available before the first usage snapshot", async () => {
    const wrapper = mount(QuotaCard, {
      props: { account, busy: false, usage: null, providers: providerCatalogFixture },
    });
    expect(wrapper.text()).toContain("尚无用量数据");
    const refresh = wrapper
      .findAll("button")
      .find(button => button.text().includes("刷新"));
    expect(refresh).toBeDefined();
    await refresh!.trigger("click");
    expect(wrapper.emitted("refresh")).toHaveLength(1);
  });

  it("explains a subscription without any quota window instead of leaving the card blank", () => {
    const wrapper = mount(QuotaCard, {
      props: {
        account,
        busy: false,
        providers: providerCatalogFixture,
        usage: {
          accountId: account.id,
          // 已连接但订阅不含额度窗口（如 Kimi Code 的 Free / Go）：套餐名照常展示，
          // 用量区给出说明；与“尚无用量数据”（尚未刷新）区分。
          plan: "free",
          planKey: "free",
          planLabel: "Free",
          overallRemainingPercentage: null,
          groups: [{ key: "default", displayName: null, quotas: [] }],
          extras: [{ key: "extra-usage", value: "不可用" }],
          extraCredits: null,
          resetCredits: null,
          fetchedAt: "2026-12-02T14:00:00.000Z",
        },
      },
    });
    expect(wrapper.get(".plan-tag").text()).toBe("Free");
    expect(wrapper.get(".empty-quota").text()).toBe("当前订阅暂无套餐配额");
    expect(wrapper.find(".quota-window").exists()).toBe(false);
    expect(wrapper.find(".empty-usage").exists()).toBe(false);
    expect(wrapper.text()).toContain("不可用");
  });

  it("keeps the shared provider row and method-specific authorization explanation", async () => {
    const service = serviceWithSnapshot(snapshot([]));
    const wrapper = mount(ProvidersView, {
      global: { provide: { [providerServiceKey as symbol]: service.providers } },
    });
    await flushPromises();
    const row = wrapper
      .findAll(".provider-row")
      .find(item => item.text().includes("Z.ai Coding Plan"))!;
    expect(row.get(".provider-name-row h2").text()).toBe("Z.ai Coding Plan");
    expect(row.get(".provider-status").text()).toContain("尚未接入");
    await row.get(".accent-action").trigger("click");
    expect(wrapper.text()).toContain("只读取现有凭据并保存应用自己的加密副本");
    expect(wrapper.find(".method-summary").exists()).toBe(false);
    wrapper.unmount();
  });

  it("shows expiry and invokes the injected common credential refresh method", async () => {
    const oauthAccount = {
      ...account,
      authMethod: "browser-oauth",
      tokenExpiresAt: "2099-09-25T13:00:00.000Z",
    };
    const refreshCredentials = vi.fn().mockResolvedValue({
      ok: true,
      value: {
        status: "updated",
        accountId: account.id,
        tokenExpiresAt: oauthAccount.tokenExpiresAt,
      },
    });
    const service = serviceWithSnapshot(snapshot([oauthAccount]), { refreshCredentials });
    const wrapper = mount(ProvidersView, {
      global: { provide: { [providerServiceKey as symbol]: service.providers } },
    });
    await flushPromises();
    expect(wrapper.text()).toContain("令牌到期：");
    const refreshButton = wrapper.get('button[data-action="refresh-credentials"]');
    await refreshButton.trigger("click");
    await flushPromises();
    expect(refreshCredentials).toHaveBeenCalledWith(account.id);
    expect(wrapper.text()).toContain("令牌已刷新");
    wrapper.unmount();
  });

  it("shows Token Plan add-on credits", () => {
    const usage = {
      accountId: account.id,
      plan: "pro",
      planKey: "pro",
      planLabel: "Pro",
      overallRemainingPercentage: null,
      groups: [],
      extras: [],
      extraCredits: {
        kind: "itemized",
        labelKey: "addon-pack",
        entries: [
          {
            key: "one",
            displayName: null,
            expiresAt: null,
            balance: { kind: "credits", remaining: 500, total: 20000 },
          },
        ],
      } as const,
      resetCredits: null,
      fetchedAt: "2026-12-22T00:00:00.000Z",
    };
    const wrapper = mount(QuotaCard, {
      props: {
        account: {
          ...account,
          provider: "alibaba",
          offeringId: "aliyun-token-plan-subscription",
        },
        busy: false,
        usage,
      },
    });
    expect(wrapper.get(".extra-button").text()).toContain("加油包");
    expect(wrapper.get(".extra-value").text()).toBe("剩余 500 / 20,000 Credits");
    wrapper.unmount();
  });

  it("groups credit rows separately, keeps a read-only dialog live and closes it on removal", async () => {
    const usage: PublicUsage = {
      accountId: account.id,
      plan: "",
      planKey: null,
      planLabel: null,
      overallRemainingPercentage: null,
      groups: [],
      extras: [{ key: "auto-top-up", value: "已停用" }],
      fetchedAt: "2026-12-22T00:00:00.000Z",
      resetCredits: {
        kind: "inventory",
        labelKey: "reset-opportunity",
        canRedeem: false,
        items: [{ expiresAt: null }, { expiresAt: "2099-01-02T00:00:00.000Z" }],
      },
      extraCredits: {
        labelKey: "addon-pack",
        kind: "itemized",
        entries: [
          {
            key: "a",
            displayName: "赠送包",
            expiresAt: null,
            balance: { kind: "credits", remaining: 8000, total: 20000 },
          },
          {
            key: "b",
            displayName: "赠送包",
            expiresAt: "2099-01-01T00:00:00.000Z",
            balance: { kind: "credits", remaining: 250, total: 20000 },
          },
        ],
      },
    };
    const wrapper = mount(QuotaCard, { props: { usage, account, busy: false } });
    const rows = wrapper.findAll(".extra-list--credits button");
    expect(rows).toHaveLength(2);
    expect(wrapper.get(".extra-list--information").text()).toContain("自动充值");
    expect(rows[1]!.text()).toContain("2 个 · 剩余 8,250 / 40,000 Credits");
    await rows[0]!.trigger("click");
    expect(wrapper.findAll("dialog li")).toHaveLength(2);
    expect(wrapper.find(".credit-redeem-action").exists()).toBe(false);
    await wrapper.get("dialog .icon-button").trigger("click");
    await rows[1]!.trigger("click");
    const packs = wrapper.findAll("dialog li");
    expect(packs).toHaveLength(2);
    expect(packs[0]!.text()).toContain("赠送包 1");
    expect(packs[0]!.text()).toContain("250 / 20,000 Credits");
    expect(packs[1]!.text()).toContain("8,000 / 20,000 Credits");
    expect(wrapper.find(".credit-redeem-action").exists()).toBe(false);
    await wrapper.setProps({
      usage: {
        ...usage,
        extraCredits: { kind: "itemized", labelKey: "addon-pack", entries: [] },
      },
    });
    expect(wrapper.get("dialog").text()).toContain("暂无生效的加油包");
    await wrapper.setProps({ usage: { ...usage, extraCredits: null } });
    expect(wrapper.find("dialog").exists()).toBe(false);
    expect(wrapper.emitted("redeem")).toBeUndefined();
    wrapper.unmount();
  });

  it("confirms the selected Grok opportunity while the wallet stays read-only", async () => {
    const snapshot = createDemoSnapshot();
    const account = snapshot.accounts.find(a => a.id === "demo-grok-legacy")!;
    const wrapper = mount(QuotaCard, {
      props: {
        account,
        busy: false,
        providers: snapshot.providers,
        usage: snapshot.usageByAccountId[account.id]!,
      },
    });
    const rows = wrapper.findAll(".extra-list--credits button");
    await rows[1]!.trigger("click");
    expect(wrapper.find(".credit-redeem-action").exists()).toBe(false);
    await wrapper.get("dialog .icon-button").trigger("click");
    await rows[0]!.trigger("click");
    const items = wrapper.findAll("dialog li");
    expect(items[0]!.text()).toContain("有效期至");
    expect(items[1]!.text()).toContain("第 2 次重置");
    const confirm = vi
      .spyOn(window, "confirm")
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true);
    await items[0]!.get("button").trigger("click");
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("有效期至"));
    expect(wrapper.emitted("redeem")).toBeUndefined();
    await items[1]!.get("button").trigger("click");
    expect(confirm).toHaveBeenLastCalledWith(expect.stringContaining("第 2 次重置"));
    expect(wrapper.emitted("redeem")).toEqual([
      [{ kind: "item", itemId: "demo-grok-second" }],
    ]);
    wrapper.unmount();
  });

  it("renders GLM reset-card type and expiry details", async () => {
    const glmAccount: PublicAccount = {
      ...account,
      provider: "zai",
      offeringId: "bigmodel-coding-plan",
    };
    const wrapper = mount(QuotaCard, {
      props: {
        account: glmAccount,
        busy: false,
        providers: providerCatalogFixture,
        usage: {
          accountId: glmAccount.id,
          plan: "Pro",
          planKey: "pro",
          planLabel: "Pro",
          overallRemainingPercentage: 75,
          groups: [],
          extras: [],
          extraCredits: null,
          resetCredits: {
            labelKey: "reset-card",
            canRedeem: true,
            kind: "itemized",
            items: [
              {
                id: "record-1",
                type: "five-hour",
                expiresAt: "2099-09-25T13:00:00.000Z",
              },
              { id: "record-2", type: "weekly", expiresAt: "2099-09-26T13:00:00.000Z" },
            ],
          },
          fetchedAt: "2026-09-25T12:00:00.000Z",
        },
      },
    });
    expect(wrapper.text()).toContain("BigModel Coding Plan");
    expect(wrapper.text()).toContain("重置额度 2 次");
    await wrapper.get(".extra-button").trigger("click");
    expect(wrapper.text()).toContain("5 小时周期");
    expect(wrapper.text()).toContain("每周周期");
    expect(wrapper.text()).toContain("有效期至");
    expect(wrapper.findAll(".credit-items li")).toHaveLength(2);
    expect(wrapper.findAll(".credit-redeem-action")).toHaveLength(2);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    await wrapper.setProps({ busy: true });
    expect(wrapper.get(".credit-redeem-action").attributes()).toHaveProperty("disabled");
    await wrapper.setProps({ busy: false, account: { ...glmAccount, enabled: false } });
    expect(wrapper.get(".credit-redeem-action").attributes()).toHaveProperty("disabled");
    await wrapper.setProps({ account: glmAccount });
    await wrapper.get(".credit-redeem-action").trigger("click");
    expect(wrapper.emitted("redeem")).toBeUndefined();
    confirm.mockReturnValue(true);
    await wrapper.get(".credit-redeem-action").trigger("click");
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(wrapper.emitted("redeem")?.[0]).toEqual([
      { kind: "item", itemId: "record-1" },
    ]);
  });

  it("renders aggregate reset credits as per-type buckets", async () => {
    const codexAccount: PublicAccount = { ...account };
    const wrapper = mount(QuotaCard, {
      props: {
        account: codexAccount,
        busy: false,
        providers: providerCatalogFixture,
        usage: {
          accountId: codexAccount.id,
          plan: "plus",
          planKey: "plus",
          planLabel: "Plus",
          overallRemainingPercentage: 80,
          groups: [],
          extras: [],
          extraCredits: null,
          resetCredits: {
            labelKey: "reset-opportunity",
            canRedeem: true,
            kind: "aggregate",
            totals: [
              { type: "banked", total: 2 },
              { type: "five-hour", total: 1 },
            ],
          },
          fetchedAt: "2026-09-25T12:00:00.000Z",
        },
      },
    });
    expect(wrapper.text()).toContain("重置次数 3 次");
    await wrapper.get(".extra-button").trigger("click");
    const rows = wrapper.findAll(".credit-items li");
    expect(rows).toHaveLength(2);
    expect(rows[0]?.text()).toContain("结转额度");
    expect(rows[0]?.text()).toContain("2 次");
    expect(rows[1]?.text()).toContain("5 小时周期");
    expect(rows[1]?.text()).toContain("1 次");
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await rows[1]!.get(".credit-redeem-action").trigger("click");
    expect(wrapper.emitted("redeem")?.[0]).toEqual([
      { kind: "aggregate", type: "five-hour" },
    ]);
  });

  it.each(["updated", "failed", "snapshot-error"])(
    "reports a successful redemption even when refresh status is %s",
    async status => {
      const glmAccount: PublicAccount = {
        ...account,
        provider: "zai",
        offeringId: "bigmodel-coding-plan",
        authMethod: "api-key",
      };
      const usage: PublicUsage = {
        accountId: glmAccount.id,
        plan: "Pro",
        planKey: "pro",
        planLabel: "Pro",
        overallRemainingPercentage: 75,
        groups: [],
        extras: [],
        extraCredits: null,
        resetCredits: {
          labelKey: "reset-card",
          canRedeem: true,
          kind: "itemized",
          items: [{ id: "record-1", type: "five-hour", expiresAt: null }],
        },
        fetchedAt: "2026-09-27T00:00:00.000Z",
      };
      const redeemResetCredit = vi.fn().mockResolvedValue({
        ok: true,
        value: {
          status: "redeemed",
          accountId: glmAccount.id,
          refreshStatus: status === "failed" ? "failed" : "updated",
          remainingResetCredits: 0,
        },
      });
      const service = serviceWithSnapshot(
        snapshot([glmAccount], { [glmAccount.id]: usage }),
        {
          redeemResetCredit,
        },
      );
      vi.spyOn(window, "confirm").mockReturnValue(true);
      const wrapper = mountApp(service);
      await flushPromises();
      if (status === "snapshot-error")
        vi.spyOn(service, "getSnapshot").mockRejectedValueOnce(
          new Error("snapshot failed"),
        );
      await wrapper.get(".extra-button").trigger("click");
      await wrapper.get(".credit-redeem-action").trigger("click");
      await vi.waitFor(() =>
        expect(redeemResetCredit).toHaveBeenCalledWith(glmAccount.id, {
          kind: "item",
          itemId: "record-1",
        }),
      );
      await vi.waitFor(() =>
        expect(wrapper.get(".global-message").text()).toBe(
          "重置额度使用成功，剩余 0 次" +
            (status === "updated" ? "" : "，最新用量暂未刷新"),
        ),
      );
      expect(wrapper.get(".global-message").classes()).toContain("message-success");
    },
  );

  it("renders provider-independent quota groups", async () => {
    const wrapper = mount(QuotaCard, {
      props: {
        account: { ...account, provider: "google", offeringId: "antigravity" },
        busy: false,
        providers: providerCatalogFixture,
        usage: {
          accountId: account.id,
          plan: "Starter",
          planKey: "starter",
          planLabel: "Starter",
          overallRemainingPercentage: 75,
          groups: [
            {
              key: "gemini-models",
              displayName: "Gemini Models",
              quotas: [
                {
                  key: "weekly",
                  displayName: "Weekly Quota",
                  windowSeconds: 604_800,
                  used: 25,
                  total: 100,
                  remaining: 75,
                  remainingPercentage: 75,
                  resetAt: null,
                  unlimited: false,
                },
              ],
            },
          ],
          extras: [],
          extraCredits: null,
          resetCredits: null,
          fetchedAt: "2026-09-24T00:00:00.000Z",
        },
      },
    });
    expect(wrapper.text()).toContain("Antigravity");
    expect(wrapper.text()).toContain("Gemini Models");
    expect(wrapper.text()).toContain("Weekly Quota");
    expect(wrapper.text()).toContain("75% 剩余");
    await wrapper.get(".group-toggle").trigger("click");
    expect(wrapper.get(".group-summary").text()).toBe("75%");
    expect(wrapper.get(".group-summary").classes()).toContain("text-ok");
  });

  it("lays accounts out in one auto-fill grid keeping the visual order", () => {
    const accounts: PublicAccount[] = [
      account,
      {
        ...account,
        id: "account-2",
        provider: "zai",
        offeringId: "bigmodel-coding-plan",
      },
      { ...account, id: "account-3", provider: "xai", offeringId: "grok-build" },
      { ...account, id: "account-4", provider: "google", offeringId: "antigravity" },
    ];
    const wrapper = mount(UsageView, {
      props: { accounts, usage: {}, busy: false, providers: providerCatalogFixture },
    });

    // 自动列数网格（卡片最小 450px）：单一网格容器，卡片按账号顺序排列。
    expect(wrapper.findAll(".quota-column")).toHaveLength(0);
    const cards = wrapper.findAll(".quota-grid .quota-card");
    expect(cards).toHaveLength(4);
    expect(cards.map(card => card.get(".provider-identity h2").text())).toEqual([
      "OpenAI Codex",
      "BigModel Coding Plan",
      "Grok Build",
      "Antigravity",
    ]);
  });

  describe("usage filters", () => {
    const usageFor = (id: string, overall: number | null): PublicUsage => ({
      accountId: id,
      plan: "Pro",
      planKey: "pro",
      planLabel: "Pro",
      overallRemainingPercentage: overall,
      groups: [],
      extras: [],
      extraCredits: null,
      resetCredits: null,
      fetchedAt: "2026-11-28T00:00:00Z",
    });
    const accounts: PublicAccount[] = [
      account,
      { ...account, id: "account-2", provider: "xai", offeringId: "grok-build" },
      { ...account, id: "account-3", enabled: false },
      { ...account, id: "account-4", provider: "google", offeringId: "antigravity" },
    ];
    const usage = {
      "account-1": usageFor("account-1", 72),
      "account-2": usageFor("account-2", 15),
      "account-3": usageFor("account-3", 4),
      "account-4": null,
    };
    const mountView = () =>
      mount(UsageView, {
        props: { accounts, usage, busy: false, providers: providerCatalogFixture },
      });
    const cardIds = (wrapper: ReturnType<typeof mountView>) =>
      wrapper
        .findAll(".quota-card")
        .map(card => `${card.get("h2").text()}|${card.get(".switch-label").text()}`);

    it("summarizes accounts and defaults to enabled filter", async () => {
      const wrapper = mountView();
      const labels = wrapper.findAll(".usage-stat dt").map(item => item.text());
      const stats = wrapper.findAll(".usage-stat dd").map(item => item.text());
      // 已接入 4、已启用 3、需关注（黄色 20<p≤50）0、告警（红色 p≤20）1（停用账号不计入）。
      expect(labels).toEqual(["已接入账号", "已启用", "需关注", "告警"]);
      expect(stats).toEqual(["4", "3", "0", "1"]);
      const segments = wrapper.findAll(".usage-status-filter [role='radio']");
      expect(segments.map(item => item.text())).toEqual([
        "全部 4",
        "已启用 3",
        "已停用 1",
      ]);
      // 启动时默认选中“已启用”，只展示启用账号。
      expect(segments[1]!.attributes("aria-checked")).toBe("true");
      expect(cardIds(wrapper)).toEqual([
        "OpenAI Codex|已启用",
        "Grok Build|已启用",
        "Antigravity|已启用",
      ]);
      expect(wrapper.get(".usage-result-count").text()).toContain("显示 3 / 4 个账号");

      await segments[2]!.trigger("click");
      expect(cardIds(wrapper)).toEqual(["OpenAI Codex|已停用"]);
      expect(wrapper.get(".usage-result-count").text()).toContain("显示 1 / 4 个账号");

      await segments[0]!.trigger("click");
      expect(wrapper.findAll(".quota-card")).toHaveLength(4);
      expect(wrapper.find(".usage-result-count").exists()).toBe(false);
    });

    it("scopes provider tags and counts to the active enabled-status filter", async () => {
      const wrapper = mountView();
      const segments = () => wrapper.findAll(".usage-status-filter [role='radio']");
      const chips = () => wrapper.findAll(".usage-provider-filter button");

      // 默认“已启用”状态下，供应商标签与计数仅统计已启用账号（OpenAI Codex 为 1 而非 2）。
      expect(chips().map(chip => chip.text())).toEqual([
        "全部供应商",
        "OpenAI Codex1",
        "Grok Build1",
        "Antigravity1",
      ]);
      expect(chips()[0]!.attributes("aria-pressed")).toBe("true");

      // 选中 Grok Build + Antigravity 后，卡片数与标签计数一致。
      await chips()[2]!.trigger("click");
      expect(cardIds(wrapper)).toEqual(["Grok Build|已启用"]);
      await chips()[3]!.trigger("click");
      expect(wrapper.findAll(".quota-card").map(card => card.get("h2").text())).toEqual([
        "Grok Build",
        "Antigravity",
      ]);
      expect(chips()[0]!.attributes("aria-pressed")).toBe("false");

      // 切换到“已停用”后，供应商标签同步收敛为停用账号所属供应商，并丢弃不在当前状态内的旧选择。
      await segments()[2]!.trigger("click");
      expect(chips().map(chip => chip.text())).toEqual(["全部供应商", "OpenAI Codex1"]);
      expect(chips()[0]!.attributes("aria-pressed")).toBe("true");
      expect(cardIds(wrapper)).toEqual(["OpenAI Codex|已停用"]);

      // 若已选供应商在目标状态下仍有账号，切换状态后保留该选择并更新计数。
      await chips()[1]!.trigger("click");
      expect(chips()[1]!.attributes("aria-pressed")).toBe("true");
      await segments()[0]!.trigger("click");
      expect(chips().map(chip => chip.text())).toEqual([
        "全部供应商",
        "OpenAI Codex2",
        "Grok Build1",
        "Antigravity1",
      ]);
      expect(chips()[1]!.attributes("aria-pressed")).toBe("true");
      expect(cardIds(wrapper)).toEqual(["OpenAI Codex|已启用", "OpenAI Codex|已停用"]);

      // 清除筛选后回到“全部”与“全部供应商”。
      await wrapper.get(".usage-result-count button").trigger("click");
      expect(wrapper.findAll(".quota-card")).toHaveLength(4);
      expect(wrapper.find(".usage-result-count").exists()).toBe(false);
    });

    it("shows empty state and hides provider tags when no accounts match status", async () => {
      const enabledOnly = accounts.filter(item => item.enabled);
      const wrapper = mount(UsageView, {
        props: {
          accounts: enabledOnly,
          usage,
          busy: false,
          providers: providerCatalogFixture,
        },
      });
      await wrapper.findAll(".usage-status-filter [role='radio']")[2]!.trigger("click");
      expect(wrapper.find(".usage-provider-filter").exists()).toBe(false);
      expect(wrapper.find(".quota-grid").exists()).toBe(false);
      expect(wrapper.get(".usage-filter-empty").text()).toContain("没有符合条件的账号");
      await wrapper.get(".usage-filter-empty button").trigger("click");
      expect(wrapper.findAll(".quota-card")).toHaveLength(3);
      expect(wrapper.find(".usage-result-count").exists()).toBe(false);
    });

    it("keeps the filter when the parent binds it with v-model", async () => {
      const wrapper = mount(UsageView, {
        props: {
          accounts,
          usage,
          busy: false,
          providers: providerCatalogFixture,
          filter: {
            status: "all",
            offerings: ["antigravity", "removed-offering"],
            sort: "default",
          },
        },
      });
      // 已删除供应商的残留选择被忽略，不会留下无法取消的隐形条件。
      expect(wrapper.findAll(".quota-card").map(card => card.get("h2").text())).toEqual([
        "Antigravity",
      ]);
      await wrapper.findAll(".usage-provider-filter button")[0]!.trigger("click");
      expect(wrapper.emitted("update:filter")?.at(-1)).toEqual([
        { status: "all", offerings: [], sort: "default" },
      ]);
    });
  });

  it("sorts visible accounts by remaining percentage with disabled accounts last", () => {
    const usageFor = (id: string, overall: number | null) =>
      ({ overallRemainingPercentage: overall, accountId: id }) as PublicUsage;
    const accounts: PublicAccount[] = [
      { ...account, id: "a" },
      { ...account, id: "b", enabled: false },
      { ...account, id: "c" },
      { ...account, id: "d" },
      { ...account, id: "e" },
      { ...account, id: "f", enabled: false },
    ];
    const usage = {
      a: usageFor("a", 80),
      b: usageFor("b", 1),
      c: null,
      d: usageFor("d", 12),
      e: usageFor("e", 50),
      f: usageFor("f", 35),
    };
    const sorted = visibleAccounts(accounts, usage, {
      ...defaultUsageFilter(),
      status: "all",
      sort: "remaining",
    });
    expect(sorted.map(item => item.id)).toEqual(["d", "e", "a", "c", "b", "f"]);
    expect(accounts.map(item => item.id)).toEqual(["a", "b", "c", "d", "e", "f"]);
    expect(attentionCount(accounts, usage)).toBe(1);
    expect(alertCount(accounts, usage)).toBe(1);
  });

  it("loads accounts without exposing credentials to the renderer", async () => {
    const service = serviceWithSnapshot(snapshot([account]), {
      getSystemStatus: vi.fn().mockResolvedValue({
        ok: true,
        value: { proxyMode: "system", proxyAddress: "127.0.0.1:7890" },
      }),
    });
    const wrapper = mountApp(service);
    await vi.waitFor(() => expect(wrapper.text()).toContain("te***@example.test"));
    expect(wrapper.text()).not.toMatch(/accessToken|refreshToken|idToken/);
    const settingsButton = wrapper
      .findAll("button")
      .find(button => button.text().includes("设置"));
    expect(settingsButton).toBeDefined();
    await settingsButton!.trigger("click");
    await vi.waitFor(() => expect(wrapper.text()).toContain("系统代理：127.0.0.1:7890"));
  });

  it("subscribes before the first snapshot and reloads after a newer revision", async () => {
    const order: string[] = [];
    let listener!: Parameters<IPolyQuotaService["subscribe"]>[0];
    const dispose = vi.fn();
    const getSnapshot = vi
      .fn()
      .mockImplementationOnce(async () => {
        order.push("snapshot");
        return { ok: true as const, value: snapshot([], {}, 1) };
      })
      .mockResolvedValue({ ok: true, value: snapshot([account], undefined, 2) });
    const service = serviceWithSnapshot(snapshot([], {}, 1), {
      getSnapshot,
      subscribe: vi.fn(nextListener => {
        order.push("subscribe");
        listener = nextListener;
        return dispose;
      }),
    });

    const wrapper = mountApp(service);
    await vi.waitFor(() => expect(getSnapshot).toHaveBeenCalledOnce());
    expect(order).toEqual(["subscribe", "snapshot"]);

    listener({
      schemaVersion: POLYQUOTA_SCHEMA_VERSION,
      instanceId: "test-instance",
      revision: 2,
      reasons: ["accounts"],
      occurredAt: "2026-09-27T00:01:00.000Z",
    });
    await vi.waitFor(() => expect(wrapper.text()).toContain("te***@example.test"));
    expect(getSnapshot).toHaveBeenCalledTimes(2);

    wrapper.unmount();
    expect(dispose).toHaveBeenCalledOnce();
  });

  it("accepts a low revision after a backend restart and ignores a delayed old snapshot", async () => {
    let listener!: Parameters<IPolyQuotaService["subscribe"]>[0];
    let finishOld!: (value: { ok: true; value: PolyQuotaSnapshot }) => void;
    const first = { ...snapshot([account], undefined, 30), instanceId: "first" };
    const second = { ...snapshot([], {}, 0), instanceId: "second" };
    const getSnapshot = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, value: first })
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            finishOld = resolve;
          }),
      )
      .mockResolvedValue({ ok: true, value: second });
    const wrapper = mountApp(
      serviceWithSnapshot(first, {
        getSnapshot,
        subscribe: next => {
          listener = next;
          return () => undefined;
        },
      }),
    );
    await vi.waitFor(() => expect(wrapper.text()).toContain("te***@example.test"));
    listener({
      schemaVersion: POLYQUOTA_SCHEMA_VERSION,
      instanceId: "first",
      revision: 31,
      reasons: ["accounts"],
      occurredAt: "now",
    });
    await vi.waitFor(() => expect(getSnapshot).toHaveBeenCalledTimes(2));
    listener({
      schemaVersion: POLYQUOTA_SCHEMA_VERSION,
      instanceId: "second",
      revision: 0,
      reasons: [],
      occurredAt: "now",
      resync: true,
    });
    finishOld({ ok: true, value: { ...first, revision: 31 } });
    await vi.waitFor(() => expect(getSnapshot).toHaveBeenCalledTimes(3));
    await flushPromises();
    expect(wrapper.text()).not.toContain("te***@example.test");
    listener({
      schemaVersion: POLYQUOTA_SCHEMA_VERSION,
      instanceId: "second",
      revision: 0,
      reasons: [],
      occurredAt: "now",
      resync: true,
    });
    await vi.waitFor(() => expect(getSnapshot).toHaveBeenCalledTimes(4));
    wrapper.unmount();
  });

  it("refreshes a newly connected account before loading its first snapshot", async () => {
    const getSnapshot = vi
      .fn()
      .mockResolvedValue({ ok: true, value: snapshot([account]) });
    const refreshAccount = vi.fn().mockResolvedValue({
      ok: true,
      value: {
        status: "updated",
        accountId: account.id,
        snapshot: {
          accountId: account.id,
          plan: "plus",
          planKey: "plus",
          planLabel: "Plus",
          overallRemainingPercentage: 100,
          groups: [],
          extras: [],
          extraCredits: null,
          resetCredits: null,
          fetchedAt: "2026-09-27T00:00:00.000Z",
        },
      },
    });
    const service = serviceWithSnapshot(snapshot([account]), {
      getSnapshot,
      refreshAccount,
    });
    const wrapper = mountApp(service);
    await vi.waitFor(() => expect(getSnapshot).toHaveBeenCalledOnce());
    await flushPromises();
    const providersButton = wrapper
      .findAll("button")
      .find(button => button.text().includes("供应商"));
    expect(providersButton).toBeDefined();
    await providersButton!.trigger("click");

    wrapper.findComponent(ProvidersView).vm.$emit("connected", account);

    await vi.waitFor(() => expect(refreshAccount).toHaveBeenCalledWith(account.id));
    await vi.waitFor(() =>
      expect(getSnapshot.mock.calls.length).toBeGreaterThanOrEqual(3),
    );
    await vi.waitFor(() => expect(wrapper.text()).toContain("账号已接入并刷新用量"));
  });

  it("refreshes OAuth credentials from the provider account row", async () => {
    const oauthAccount: PublicAccount = {
      ...account,
      authMethod: "browser-oauth",
      tokenExpiresAt: "2099-09-25T13:00:00.000Z",
    };
    const getSnapshot = vi
      .fn()
      .mockResolvedValue({ ok: true, value: snapshot([oauthAccount]) });
    const refreshCredentials = vi.fn().mockResolvedValue({
      ok: true,
      value: {
        status: "updated",
        accountId: oauthAccount.id,
        tokenExpiresAt: "2099-09-25T15:00:00.000Z",
      },
    });
    const service = serviceWithSnapshot(snapshot([oauthAccount]), {
      getSnapshot,
      refreshCredentials,
    });
    const wrapper = mountApp(service);
    await vi.waitFor(() => expect(getSnapshot).toHaveBeenCalledOnce());
    const providersButton = wrapper
      .findAll("button")
      .find(button => button.text().includes("供应商"));
    await providersButton!.trigger("click");
    await flushPromises();
    const refreshButton = wrapper.find('button[data-action="refresh-credentials"]');
    expect(refreshButton.exists()).toBe(true);
    expect(refreshButton.attributes("disabled")).toBeUndefined();
    await refreshButton.trigger("click");

    await vi.waitFor(() =>
      expect(refreshCredentials).toHaveBeenCalledWith(oauthAccount.id),
    );
    await vi.waitFor(() => expect(wrapper.text()).toContain("令牌已刷新"));
  });

  it("toggles a usage card before the provider management page has been opened", async () => {
    const service = serviceWithSnapshot(snapshot([account]));
    const readManagement = vi.spyOn(service.providers, "getSnapshot");
    const toggle = vi
      .spyOn(service.providers, "setAccountEnabled")
      .mockResolvedValue({ ok: true, value: undefined });
    const wrapper = mountApp(service);
    await flushPromises();
    await wrapper.get(".quota-card .switch-field input").setValue(false);
    await flushPromises();
    expect(readManagement).toHaveBeenCalledOnce();
    expect(toggle).toHaveBeenCalledWith(account.id, false, {
      instanceId: "test-instance",
      contextId: "demo",
    });
    wrapper.unmount();
  });

  it("dismisses the global message automatically", async () => {
    vi.useFakeTimers();
    const service = serviceWithSnapshot(snapshot([account]), {
      refreshAccount: vi.fn().mockResolvedValue({
        ok: true,
        value: {
          status: "updated",
          accountId: account.id,
          snapshot: {
            accountId: account.id,
            plan: "plus",
            overallRemainingPercentage: 100,
            groups: [],
            extras: [],
            extraCredits: null,
            resetCredits: null,
            fetchedAt: "2026-09-27T00:00:00.000Z",
          },
        },
      }),
    });
    const wrapper = mountApp(service);
    await flushPromises();
    await wrapper.get(".quota-card-foot button").trigger("click");
    await flushPromises();

    expect(wrapper.get(".global-message").text()).toBe("用量已刷新");
    await vi.advanceTimersByTimeAsync(8_000);
    await flushPromises();
    expect(wrapper.find(".global-message").exists()).toBe(false);
  });
});
