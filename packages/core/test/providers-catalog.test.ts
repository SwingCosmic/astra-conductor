import { describe, expect, it } from "vitest";
import {
  DEFAULT_PLAN_MULTIPLIER,
  findOffering,
  getProviderDescriptor,
  groupMultiplier,
  isUsageGroupExcluded,
  matchOfferingPlan,
  planMultiplier,
  providerCatalog,
  toPublicProviderDescriptor,
  validateProviderCatalog,
  type ProviderAuthOptionDescriptor,
  type ProviderDescriptor,
} from "../src/internal.js";

const catalogFixture: ProviderDescriptor = {
  provider: "codex",
  displayName: "Codex",
  capabilities: ["account", "usage"],
  offerings: [
    {
      id: "codex",
      provider: "codex",
      displayName: "Codex",
      iconKey: "codex",
      authMethods: [{ method: "browser-oauth", interaction: "browser-callback" }],
      plans: [],
    },
  ],
};

describe("provider catalog", () => {
  it("collects the implemented providers with their offerings", () => {
    expect(providerCatalog.map(descriptor => descriptor.provider)).toEqual([
      "openai",
      "zai",
      "xai",
      "google",
      "anthropic",
      "opencode",
      "github",
      "moonshot",
      "compatible-api-key",
      "deepseek",
      "openrouter",
      "alibaba",
    ]);
    expect(getProviderDescriptor("zai").offerings.map(offering => offering.id)).toEqual([
      "bigmodel-coding-plan",
      "zai-coding-plan",
    ]);
    expect(
      getProviderDescriptor("google").offerings.map(offering => offering.id),
    ).toEqual(["antigravity", "gemini-api-key"]);
    expect(findOffering("gemini-api-key")?.offering.supportsSubscriptionUsage).toBe(
      false,
    );
    expect(findOffering("gemini-api-key")?.offering.connectionKind).toBe(
      "editable-routes",
    );
    // Kimi Code 国内版 / 国际版是同一供应商的两个订阅接入点，按量 API 是第三个接入点。
    expect(
      getProviderDescriptor("moonshot").offerings.map(offering => offering.id),
    ).toEqual(["kimi-code-cn", "kimi-code-global", "kimi-api-key"]);
    for (const id of ["kimi-code-cn", "kimi-code-global"]) {
      const offering = findOffering(id)?.offering;
      expect(offering?.authMethods.map(method => method.method)).toEqual([
        "api-key",
        "device-code",
      ]);
      expect(offering?.authMethods[0]?.interaction).toBe("secret-form");
      expect(offering?.supportsSubscriptionUsage).toBeUndefined();
      expect(offering?.routeConfig).toBeUndefined();
    }
    expect(findOffering("kimi-api-key")?.offering.supportsSubscriptionUsage).toBe(false);
    expect(findOffering("kimi-api-key")?.offering.connectionKind).toBe("editable-routes");
    // 前三个是 Key 连接接入点；Token Plan 订阅账号独立注册，用千问设备码承载订阅用量。
    expect(
      getProviderDescriptor("alibaba").offerings.map(offering => offering.id),
    ).toEqual([
      "aliyun-api-key",
      "aliyun-token-plan",
      "aliyun-coding-plan",
      "aliyun-token-plan-subscription",
    ]);
    for (const id of ["aliyun-api-key", "aliyun-token-plan", "aliyun-coding-plan"]) {
      const offering = findOffering(id)?.offering;
      expect(offering?.id.startsWith("aliyun-")).toBe(true);
      expect(offering?.supportsSubscriptionUsage).toBe(false);
      expect(offering?.plans).toEqual([]);
      expect(offering?.authMethods).toEqual([
        { method: "api-key", interaction: "secret-form" },
      ]);
    }
    const subscription = findOffering("aliyun-token-plan-subscription")?.offering;
    expect(subscription?.id.startsWith("aliyun-")).toBe(true);
    expect(subscription?.supportsSubscriptionUsage).toBeUndefined();
    expect(subscription?.connectionKind).toBeUndefined();
    expect(subscription?.routeConfig).toBeUndefined();
    expect(subscription?.authMethods).toEqual([
      {
        method: "device-code",
        interaction: "device-code",
        options: [expect.objectContaining({ key: "cli-identity", default: false })],
      },
    ]);
    expect(subscription?.plans.map(plan => [plan.key, plan.multiplier])).toEqual([
      ["lite", 1],
      ["essential", 2.25],
      ["standard", 4],
      ["pro", 10],
    ]);
    for (const plan of subscription?.plans ?? []) {
      expect(plan.source).toBe("published");
      expect(plan.sourceUrl).toMatch(/^https:\/\/platform\.qianwenai\.com\//);
      expect(plan.verifiedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
    expect(findOffering("aliyun-api-key")?.offering.routeConfig?.mode).toBe("editable");
    expect(
      findOffering("aliyun-api-key")?.offering.routeConfig?.allowKeyReuseAcrossPresets,
    ).toBeUndefined();
    expect(findOffering("aliyun-token-plan")?.offering.routeConfig?.mode).toBe(
      "preset-only",
    );
    expect(
      findOffering("aliyun-token-plan")?.offering.routeConfig?.allowKeyReuseAcrossPresets,
    ).toBe(true);
    expect(findOffering("aliyun-coding-plan")?.offering.routeConfig?.mode).toBe("fixed");
    expect(
      findOffering("aliyun-coding-plan")?.offering.routeConfig?.allowedProtocols,
    ).toEqual(["openai-chat", "anthropic-messages"]);
    expect(
      getProviderDescriptor("openai").offerings[0]!.authMethods.map(
        method => method.method,
      ),
    ).toEqual(["browser-oauth", "device-code", "cli-import"]);
    expect(getProviderDescriptor("anthropic").offerings[0]!.id).toBe("claude-code");
    expect(getProviderDescriptor("anthropic").offerings[0]!.authMethods[0]?.method).toBe(
      "cli-import",
    );
    expect(getProviderDescriptor("opencode").offerings[0]!.authMethods[0]?.method).toBe(
      "api-key",
    );
  });

  it("declares offering facts (iconKey, sourcePathHint) without any region field", () => {
    for (const descriptor of providerCatalog) {
      expect(descriptor.iconKey, descriptor.provider).toMatch(
        /^[a-z0-9][a-z0-9-]{0,63}$/,
      );
      expect(toPublicProviderDescriptor(descriptor).iconKey).toBe(descriptor.iconKey);
      for (const offering of descriptor.offerings) {
        expect(offering, descriptor.provider).not.toHaveProperty("region");
        expect(offering.iconKey, offering.id).toMatch(/^[a-z0-9][a-z0-9-]{0,63}$/);
        for (const method of offering.authMethods) {
          if (method.method === "cli-import") {
            expect(method.sourcePathHint, offering.id).toBeTruthy();
          } else {
            expect(method.sourcePathHint ?? "").toBe("");
          }
        }
      }
    }
    expect(getProviderDescriptor("openai").iconKey).toBe("openai");
    expect(
      getProviderDescriptor("openai").offerings.map(offering => offering.iconKey),
    ).toEqual(["codex", "openai"]);
    expect(getProviderDescriptor("google").iconKey).toBe("google");
    expect(
      getProviderDescriptor("google").offerings.map(offering => offering.iconKey),
    ).toEqual(["antigravity", "gemini"]);
    expect(
      getProviderDescriptor("zai").offerings.map(offering => offering.iconKey),
    ).toEqual(["bigmodel", "zai"]);
    expect(
      getProviderDescriptor("openai").offerings[0]!.authMethods.find(
        method => method.method === "cli-import",
      )?.sourcePathHint,
    ).toBe("~/.codex/auth.json");
  });

  it("declares only implemented capabilities on every provider", () => {
    for (const descriptor of providerCatalog) {
      const modelProvider = [
        "openai",
        "zai",
        "xai",
        "google",
        "opencode",
        "moonshot",
        "compatible-api-key",
        "deepseek",
        "openrouter",
        "alibaba",
      ].includes(descriptor.provider);
      expect(descriptor.capabilities.includes("usage")).toBe(
        !["deepseek", "compatible-api-key", "openrouter"].includes(descriptor.provider),
      );
      expect(descriptor.capabilities.includes("model-catalog")).toBe(modelProvider);
      expect(descriptor.capabilities.includes("inference")).toBe(modelProvider);
    }
  });

  it("resolves offerings back to their owning provider", () => {
    expect(findOffering("zai-coding-plan")?.provider).toBe("zai");
    expect(findOffering("grok-build")?.provider).toBe("xai");
    expect(findOffering("grok-build")?.offering.displayName).toBe("Grok Build");
    expect(findOffering("claude-code")?.provider).toBe("anthropic");
    expect(findOffering("antigravity")?.provider).toBe("google");
    expect(findOffering("gemini-api-key")?.provider).toBe("google");
    expect(findOffering("opencode-go")?.provider).toBe("opencode");
    expect(findOffering("unknown-offering")).toBeNull();
  });

  it("rejects duplicate providers, offerings, methods and broken ownership", () => {
    expect(() =>
      validateProviderCatalog([catalogFixture, { ...catalogFixture }]),
    ).toThrow(/duplicate provider/);
    expect(() =>
      validateProviderCatalog([
        {
          ...catalogFixture,
          offerings: [...catalogFixture.offerings, { ...catalogFixture.offerings[0]! }],
        },
      ]),
    ).toThrow(/duplicate offering/);
    expect(() =>
      validateProviderCatalog([
        {
          ...catalogFixture,
          offerings: [
            {
              ...catalogFixture.offerings[0]!,
              authMethods: [
                ...catalogFixture.offerings[0]!.authMethods,
                ...catalogFixture.offerings[0]!.authMethods,
              ],
            },
          ],
        },
      ]),
    ).toThrow(/duplicate method/);
    expect(() =>
      validateProviderCatalog([
        {
          ...catalogFixture,
          offerings: [{ ...catalogFixture.offerings[0]!, provider: "glm" }],
        },
      ]),
    ).toThrow(/owned by/);
    expect(() => validateProviderCatalog([{ ...catalogFixture, offerings: [] }])).toThrow(
      /no offerings/,
    );
  });

  it("rejects duplicate plan keys, match keys, and invalid multipliers per offering", () => {
    const plan = {
      key: "plus",
      displayName: "Plus",
      match: ["plus"],
      multiplier: 1,
      source: "published" as const,
    };
    expect(() =>
      validateProviderCatalog([
        {
          ...catalogFixture,
          offerings: [
            {
              ...catalogFixture.offerings[0]!,
              plans: [plan, { ...plan, match: ["plus-alias"] }],
            },
          ],
        },
      ]),
    ).toThrow(/duplicate plan/);
    expect(() =>
      validateProviderCatalog([
        {
          ...catalogFixture,
          offerings: [
            {
              ...catalogFixture.offerings[0]!,
              plans: [plan, { ...plan, key: "plus-2", match: ["PLUS"] }],
            },
          ],
        },
      ]),
    ).toThrow(/duplicate plan match/);
    expect(() =>
      validateProviderCatalog([
        {
          ...catalogFixture,
          offerings: [
            { ...catalogFixture.offerings[0]!, plans: [{ ...plan, multiplier: 0 }] },
          ],
        },
      ]),
    ).toThrow(/invalid plan multiplier/);
  });

  it("enforces legacy pairing, ISO dates, and source URLs on plan entries", () => {
    const plan = {
      key: "legacy-tier",
      displayName: "Legacy",
      match: ["legacy tier"],
      multiplier: 5,
      source: "published" as const,
    };
    const withPlan = (overrides: Record<string, unknown>) =>
      validateProviderCatalog([
        {
          ...catalogFixture,
          offerings: [
            { ...catalogFixture.offerings[0]!, plans: [{ ...plan, ...overrides }] },
          ],
        },
      ]);

    expect(() => withPlan({ legacyUntil: "2026-10-29" })).toThrow(
      /legacyUntil without legacy/,
    );
    expect(() => withPlan({ legacy: true, legacyUntil: "2026-10-29" })).not.toThrow();
    expect(() => withPlan({ legacy: true, legacyUntil: "2026-10-29T00:00:00Z" })).toThrow(
      /invalid legacyUntil/,
    );
    expect(() => withPlan({ legacy: true, legacyUntil: "2026-02-30" })).toThrow(
      /invalid legacyUntil/,
    );
    expect(() => withPlan({ sourceUrl: "x.ai/pricing" })).toThrow(/invalid sourceUrl/);
    expect(() => withPlan({ sourceUrl: "https://x.ai/pricing" })).not.toThrow();
    expect(() => withPlan({ verifiedAt: "2026-10-14" })).not.toThrow();
    expect(() => withPlan({ verifiedAt: "yesterday" })).toThrow(/invalid verifiedAt/);
  });

  it("rejects regex keys that would swallow every unrecognized tier", () => {
    const plan = {
      key: "catch-all",
      displayName: "Catch All",
      multiplier: 1,
      source: "inferred" as const,
    };
    const withMatch = (match: (string | RegExp)[]) =>
      validateProviderCatalog([
        {
          ...catalogFixture,
          offerings: [{ ...catalogFixture.offerings[0]!, plans: [{ ...plan, match }] }],
        },
      ]);

    expect(() => withMatch([/^/])).toThrow(/match-all regex/);
    expect(() => withMatch([/./])).toThrow(/match-all regex/);
    expect(() => withMatch([/.*/])).toThrow(/match-all regex/);
    expect(() => withMatch([/^a?/])).toThrow(/match-all regex/);
    // 有指向性的兜底正则不受影响；正则之间的重复不参与静态查重。
    expect(() =>
      withMatch([/^self serve business/, /^self serve business/]),
    ).not.toThrow();
    expect(() => withMatch([/starter/])).not.toThrow();
  });

  it("rejects unknown capabilities and malformed offering facts", () => {
    expect(() =>
      validateProviderCatalog([
        { ...catalogFixture, capabilities: ["account", "usage", "ghost" as never] },
      ]),
    ).toThrow(/unknown capability: ghost/);
    expect(() =>
      validateProviderCatalog([{ ...catalogFixture, iconKey: "Bad Key" }]),
    ).toThrow(/invalid icon key/);
    expect(() =>
      validateProviderCatalog([
        {
          ...catalogFixture,
          offerings: [{ ...catalogFixture.offerings[0]!, iconKey: "Bad Key" }],
        },
      ]),
    ).toThrow(/invalid icon key/);
    expect(() =>
      validateProviderCatalog([
        {
          ...catalogFixture,
          offerings: [
            {
              ...catalogFixture.offerings[0]!,
              authMethods: [
                {
                  method: "cli-import",
                  interaction: "local-import",
                  sourcePathHint: " ",
                },
              ],
            },
          ],
        },
      ]),
    ).toThrow(/invalid source path hint/);
  });

  it("validates declarative auth options on catalog methods", () => {
    // 故意传入非法形态，断言目录校验逐项拒绝。
    const withOptions = (options: unknown[]): void =>
      validateProviderCatalog([
        {
          ...catalogFixture,
          offerings: [
            {
              ...catalogFixture.offerings[0]!,
              authMethods: [
                {
                  method: "device-code",
                  interaction: "device-code",
                  options: options as ProviderAuthOptionDescriptor[],
                },
              ],
            },
          ],
        },
      ]);
    const option = { key: "cli-identity", type: "boolean", label: "兼容模式" };

    expect(() => withOptions([option])).not.toThrow();
    expect(() =>
      withOptions([{ ...option, default: false, description: "说明" }]),
    ).not.toThrow();
    expect(() => withOptions([option, option])).toThrow(/duplicate auth option/);
    expect(() => withOptions([{ ...option, key: "Bad Key" }])).toThrow(
      /invalid auth option key/,
    );
    expect(() => withOptions([{ ...option, type: "string" }])).toThrow(
      /invalid auth option type/,
    );
    expect(() => withOptions([{ ...option, label: " " }])).toThrow(
      /empty auth option label/,
    );
    expect(() => withOptions([{ ...option, description: "" }])).toThrow(
      /invalid auth option description/,
    );
    expect(() => withOptions([{ ...option, default: "yes" }])).toThrow(
      /invalid auth option default/,
    );
    expect(() =>
      withOptions(
        Array.from({ length: 9 }, (_, index) => ({ ...option, key: `option-${index}` })),
      ),
    ).toThrow(/too many auth options/);
  });

  it("projects declared auth options into the public catalog snapshot", () => {
    const moonshot = toPublicProviderDescriptor(getProviderDescriptor("moonshot"));
    const cnDeviceCode = moonshot.offerings[0]!.authMethods.find(
      method => method.method === "device-code",
    );
    expect(cnDeviceCode?.options).toEqual([
      {
        key: "cli-identity",
        type: "boolean",
        label: "兼容模式：以 Kimi Code CLI 客户端身份请求",
        description: expect.stringContaining("篡改客户端身份"),
        default: false,
      },
    ]);
    // 未声明选项的认证方式不携带空的 options 字段。
    expect(moonshot.offerings[0]!.authMethods[0]).not.toHaveProperty("options");
    expect(
      toPublicProviderDescriptor(getProviderDescriptor("zai")).offerings[0]!
        .authMethods[0],
    ).not.toHaveProperty("options");
  });
});

describe("provider plan catalog", () => {
  it("matches known identifiers per offering without guessing unmatched names", () => {
    expect(planMultiplier("codex", "go")).toBe(0.1);
    expect(planMultiplier("codex", "plus")).toBe(1);
    // Pro 100（`prolite`）：2026-10-29 官方翻倍 Work/Codex allowance，
    // 按原 5x 实测口径同比推算为 10x。
    expect(planMultiplier("codex", "prolite")).toBe(10);
    expect(planMultiplier("codex", "pro 100")).toBe(10);
    // 旧展示形态键（pro 5x）随改名移除：未识别串显式落默认倍率。
    expect(planMultiplier("codex", "pro_5x")).toBe(DEFAULT_PLAN_MULTIPLIER);
    // Pro 200（`pro`）：2026-10-29 官方取消 09-29 宣布的削减，恢复 20x 口径。
    expect(planMultiplier("codex", "pro")).toBe(20);
    expect(planMultiplier("codex", "pro 20x")).toBe(20);
    expect(planMultiplier("codex", "team")).toBe(5);
    expect(matchOfferingPlan("codex", "ChatGPT Super Ultra")).toBeNull();
    expect(planMultiplier("codex", "ChatGPT Super Ultra")).toBe(DEFAULT_PLAN_MULTIPLIER);

    expect(planMultiplier("bigmodel-coding-plan", "Glm Coding Pro")).toBe(6);
    expect(planMultiplier("zai-coding-plan", "max")).toBe(14);
    expect(planMultiplier("claude-code", "pro")).toBe(1);
    // 2026-12-18 官方改名：$100 档为 Max、$200 档为 Ultra（内部串不变），
    // 裸 `max` 随官方 Max 归 5x，`ultra` 落 20x 档。
    expect(planMultiplier("claude-code", "max")).toBe(5);
    expect(planMultiplier("claude-code", "default_claude_max_20x")).toBe(20);
    expect(matchOfferingPlan("claude-code", "ultra")?.key).toBe("max-20x");
    expect(planMultiplier("claude-code", "ultra")).toBe(20);
    // 2026-12-18 样本：新 Pro 账号 rateLimitTier 报 `default_claude_ai`，归 pro（1x）。
    expect(matchOfferingPlan("claude-code", "default_claude_ai")?.key).toBe("pro");
    expect(planMultiplier("claude-code", "default_claude_ai")).toBe(1);
    expect(planMultiplier("claude-code", "Max 5x")).toBe(5);
    expect(planMultiplier("antigravity", "Free")).toBe(0.25);
    // 2026-12-18 官方口径：Free 与 Google AI Plus 同属 Starter 额度带，Plus 随 Free 取 0.25。
    expect(planMultiplier("antigravity", "Plus")).toBe(0.25);
    // 官方已发布 Pro 为 1x 基线（2026-05-19 改版）。
    expect(planMultiplier("antigravity", "Pro")).toBe(1);
    expect(planMultiplier("antigravity", "Ultra 5x")).toBe(5);
    expect(planMultiplier("antigravity", "Ultra")).toBe(20);
    expect(planMultiplier("grok-build", "SuperGrok Pro")).toBe(5);
    expect(planMultiplier("grok-build", "SuperGrok Heavy")).toBe(20);
    // 2026-12-16 样本：改版后 Plus 上报内部串 SuperGrokLite，精确键与空白变体归 plus。
    expect(planMultiplier("grok-build", "SuperGrokLite")).toBe(1);
    expect(matchOfferingPlan("grok-build", "SuperGrokLite")).toMatchObject({
      key: "plus",
      displayName: "Plus",
    });
    expect(planMultiplier("grok-build", "super_grok_lite")).toBe(1);
    expect(planMultiplier("opencode-go", "OpenCode Go")).toBe(5);
    // AI Credits 合计口径（7000/1500 ≈ 4.6）与新增 Max 档（20000/1500 ≈ 13.3）。
    // copilot_plan 实测为短词（free / pro / PRO_PLUS / business …），与
    // access_type_sku 形态（copilot_pro_plus / copilot_business_seat）同表覆盖。
    expect(planMultiplier("github-copilot", "Copilot Pro+")).toBe(4.6);
    expect(planMultiplier("github-copilot", "copilot_pro_plus")).toBe(4.6);
    expect(planMultiplier("github-copilot", "PRO_PLUS")).toBe(4.6);
    expect(planMultiplier("github-copilot", "pro")).toBe(1);
    expect(planMultiplier("github-copilot", "Copilot Max")).toBe(13.3);
    expect(planMultiplier("github-copilot", "max")).toBe(13.3);
    expect(planMultiplier("github-copilot", "Copilot Business")).toBe(1);
    expect(planMultiplier("github-copilot", "copilot_business_seat")).toBe(1);
    expect(planMultiplier("github-copilot", "student")).toBe(1);
    expect(planMultiplier("github-copilot", "enterprise")).toBe(3.3);
    // 实测免费账号：copilot_plan 短词与 access_type_sku 两种形态都命中；
    // "individual" 为真实账号观测（2026-10-15，免费档配额形态）。
    expect(planMultiplier("github-copilot", "Copilot Free")).toBe(0.1);
    expect(planMultiplier("github-copilot", "free")).toBe(0.1);
    expect(planMultiplier("github-copilot", "free_limited")).toBe(0.1);
    expect(planMultiplier("github-copilot", "individual")).toBe(0.1);
    // Kimi Code：数据层标识是叶子层映射后的档位名；新档倍率按官方会员定价页
    // 折算（Plus = 1），旧档按 legacy 保留、倍率按价格阶梯预估（inferred）。
    expect(planMultiplier("kimi-code-cn", "Allegro")).toBe(7);
    expect(matchOfferingPlan("kimi-code-cn", "Allegro")).toMatchObject({
      key: "allegro",
      legacy: true,
    });
    expect(planMultiplier("kimi-code-cn", "Andante")).toBe(0.5);
    expect(planMultiplier("kimi-code-cn", "Allegretto")).toBe(2);
    expect(planMultiplier("kimi-code-global", "moderato")).toBe(1);
    for (const [plan, multiplier] of [
      ["go", 0.5],
      ["plus", 1],
      ["pro", 2],
      ["max", 7],
      ["ultra", 14],
    ] as const) {
      expect(matchOfferingPlan("kimi-code-cn", plan)).toMatchObject({
        key: plan,
        multiplier,
        source: "published",
        sourceUrl: "https://www.kimi.com/help/membership/membership-pricing",
        verifiedAt: "2026-12-03",
      });
    }
    expect(planMultiplier("kimi-code-global", "LEVEL_PLUS")).toBe(1);
    expect(matchOfferingPlan("kimi-code-cn", "Kimi Code Ultra")?.key).toBe("ultra");
    // Free 与 Go 不含 Kimi Code 额度；Free 账号无等级无窗口时由适配器归为 free。
    const kimiFree = matchOfferingPlan("kimi-code-cn", "free");
    expect(kimiFree).toMatchObject({
      key: "free",
      displayName: "Free",
      source: "inferred",
    });
    expect(kimiFree?.legacy).toBeUndefined();
    expect(planMultiplier("kimi-code-global", "free")).toBe(0.1);
    // "Kimi Coding" 是叶子上游的缺省标识，不是档位：落默认倍率。
    expect(planMultiplier("kimi-code-cn", "Kimi Coding")).toBe(DEFAULT_PLAN_MULTIPLIER);
    // 按量 API 接入点没有套餐目录。
    expect(matchOfferingPlan("kimi-api-key", "plus")).toBeNull();
    expect(planMultiplier("bigmodel-coding-plan", "")).toBe(DEFAULT_PLAN_MULTIPLIER);
    // 未知接入点不查表、不回退到相似 provider 的目录。
    expect(planMultiplier("unknown-offering", "plus")).toBe(DEFAULT_PLAN_MULTIPLIER);
  });

  it("matches Grok's new tiers and keeps the legacy SuperGrok entries", () => {
    // 改版后 Premium 上报内部串 `GrokPro`，精确键归 premium。
    expect(planMultiplier("grok-build", "plus")).toBe(1);
    expect(planMultiplier("grok-build", "GrokPro")).toBe(4);
    expect(matchOfferingPlan("grok-build", "GrokPro")?.key).toBe("premium");
    expect(matchOfferingPlan("grok-build", "GrokPro")?.legacy).toBeFalsy();
    // 同形态的 `Grok<X>` 串由防御正则接住，宽泛 `\b<X>\b` 只兜未知单词形态。
    expect(matchOfferingPlan("grok-build", "GrokUltra")?.key).toBe("ultra");
    expect(planMultiplier("grok-build", "super")).toBe(15);
    expect(planMultiplier("grok-build", "ultra")).toBe(50);
    // 免费态并入 free 档（产品名/叶子缺省合成两形态），倍率取免费档 0.1。
    const grokFree = matchOfferingPlan("grok-build", "Grok Build");
    expect(grokFree).toMatchObject({ key: "free", displayName: "Free" });
    expect(grokFree?.legacy).toBeFalsy();
    expect(planMultiplier("grok-build", "Grok Build")).toBe(0.1);
    expect(planMultiplier("grok-build", "free")).toBe(0.1);
    const legacyPro = matchOfferingPlan("grok-build", "SuperGrok Pro");
    expect(legacyPro).toMatchObject({ key: "supergrok-pro", legacy: true });
    const legacyHeavy = matchOfferingPlan("grok-build", "SuperGrok Heavy");
    expect(legacyHeavy).toMatchObject({ key: "supergrok-heavy", legacy: true });
  });

  it("recognizes Google One unified subscription tier names on antigravity", () => {
    // loadCodeAssist 返回 `Google AI Pro` 等完整 paidTier.name（实测 2026-11-23），
    // 不识别会以上游原文展示并追加未识别标记、按默认倍率估算。
    expect(matchOfferingPlan("antigravity", "Google AI Pro")?.key).toBe("pro");
    expect(planMultiplier("antigravity", "Google AI Pro")).toBe(1);
    expect(matchOfferingPlan("antigravity", "g1-pro-tier")?.key).toBe("pro");
    expect(matchOfferingPlan("antigravity", "Antigravity Pro Quota")?.key).toBe("pro");
    expect(matchOfferingPlan("antigravity", "free-tier")).toBeNull();
    expect(matchOfferingPlan("antigravity", "google_ai_pro")?.key).toBe("pro");
    expect(matchOfferingPlan("antigravity", "Google One AI Pro")?.key).toBe("pro");
    // Pro trial 防御条目：声明在 pro 之前避免被 /google ai pro/ 吞入，倍率待样本校准。
    expect(matchOfferingPlan("antigravity", "Google AI Pro Trial")?.key).toBe(
      "pro-trial",
    );
    expect(planMultiplier("antigravity", "Google AI Pro Trial")).toBe(0.5);
    expect(matchOfferingPlan("antigravity", "google ai pro (trial)")?.key).toBe(
      "pro-trial",
    );
    expect(matchOfferingPlan("antigravity", "Antigravity Pro Trial Quota")?.key).toBe(
      "pro-trial",
    );
    // 2026-12-18 官方口径：AI Plus 与 Free 同带，随 Free 取 0.25。
    expect(matchOfferingPlan("antigravity", "Google AI Plus")?.key).toBe("plus");
    expect(matchOfferingPlan("antigravity", "GOOGLE ONE AI PLUS")?.key).toBe("plus");
    expect(planMultiplier("antigravity", "Google AI Plus")).toBe(0.25);
    // Starter 带标签（Free / AI Plus / 无席位 Workspace 共用）与 Free 同值。
    expect(planMultiplier("antigravity", "Antigravity Starter Quota")).toBe(0.25);
    // Ultra 完整名默认落 20x rung；带 5x 标记的形态由 ultra-5x 精确键/正则抢先。
    expect(matchOfferingPlan("antigravity", "Google AI Ultra")?.key).toBe("ultra");
    expect(matchOfferingPlan("antigravity", "google-ai-ultra-20x")?.key).toBe("ultra");
    expect(matchOfferingPlan("antigravity", "Google AI Ultra 5x")?.key).toBe("ultra-5x");
    expect(planMultiplier("antigravity", "Google AI Ultra 5x")).toBe(5);
    expect(planMultiplier("antigravity", "Google AI Ultra")).toBe(20);
  });

  it("adds Codex promax and folds B-side variants through regex fallback keys", () => {
    // Pro 500（`promax`）：2026-10-29 allowance 翻倍，按官方 ~25x 口径推算为 50x。
    expect(planMultiplier("codex", "promax")).toBe(50);
    expect(matchOfferingPlan("codex", "promax")).toMatchObject({
      key: "promax",
      displayName: "Pro 500",
    });
    expect(planMultiplier("codex", "self_serve_business_prolite")).toBe(5);
    expect(matchOfferingPlan("codex", "self_serve_business_usage_based")?.key).toBe(
      "business",
    );
    expect(planMultiplier("codex", "ent26")).toBe(5);
    expect(matchOfferingPlan("codex", "enterprise_cbp_automation")?.key).toBe(
      "enterprise",
    );
    expect(planMultiplier("codex", "edu_plus")).toBe(5);
    expect(matchOfferingPlan("codex", "edu_pro")?.key).toBe("edu");
    expect(planMultiplier("codex", "business")).toBe(5);
  });

  it("keeps exact string keys ahead of regex fallback keys", () => {
    // 先精确后正则：`starter` 精确键必须赢过同为子串语义的正则顺序竞争，
    // 而未声明的宽泛模式（如 /pro/）抢不走 `prolite` 的精确命中。
    expect(matchOfferingPlan("antigravity", "starter")?.key).toBe("starter");
    expect(matchOfferingPlan("codex", "prolite")?.key).toBe("pro-100");
    // 正则只作用于规范化后的小写串：声明端按小写书写。
    expect(matchOfferingPlan("antigravity", "Antigravity Starter Quota")?.key).toBe(
      "starter",
    );
    expect(matchOfferingPlan("antigravity", "ANTIGRAVITY ULTRA 5X (BETA)")?.key).toBe(
      "ultra-5x",
    );
    // ultra-5x 声明在 ultra 之前，具体正则先于宽泛兜底求值。
    expect(matchOfferingPlan("antigravity", "Antigravity Ultra (Yearly)")?.key).toBe(
      "ultra",
    );
    // 单词边界：`super` 正则不得吞掉 `supergrok` 形态（旧档走 legacy 精确键）。
    expect(matchOfferingPlan("grok-build", "SuperGrok Pro")?.legacy).toBe(true);
    // grok 的 \bsuper\b 不命中 "supergrok"（无边界），也不命中任何已声明键。
    expect(matchOfferingPlan("grok-build", "supergrok")).toBeNull();
    expect(matchOfferingPlan("grok-build", "Super Tier X")?.key).toBe("super");
    // 多个兜底词同时命中时按条目声明顺序取第一个（正则只是纯兜底，真实
    // subscriptionTier 预期为单词档位形态，此类输入本就未识别）。
    expect(matchOfferingPlan("grok-build", "X Premium Plus")?.key).toBe("plus");
  });

  it("lists a plan catalog on every registered offering", () => {
    for (const descriptor of providerCatalog) {
      for (const offering of descriptor.offerings) {
        expect(offering.plans.length > 0, offering.id).toBe(
          offering.supportsSubscriptionUsage !== false,
        );
      }
    }
  });

  it("resolves per-group weights and exclusions without leaking them into public descriptors", () => {
    expect(isUsageGroupExcluded("claude-code", "model-limits")).toBe(true);
    expect(isUsageGroupExcluded("claude-code", "default")).toBe(false);
    expect(isUsageGroupExcluded("antigravity", "other_models")).toBe(true);
    expect(isUsageGroupExcluded("antigravity", "gemini_models")).toBe(false);
    expect(isUsageGroupExcluded("antigravity", "claude_and_gpt_models")).toBe(false);

    // Pro 及以下：主 Gemini 按官方比例，第三方统一 0.1；Ultra：第三方按 Pro 主分组 1x。
    expect(groupMultiplier("antigravity", "Google AI Pro", "gemini_models")).toBe(1);
    expect(groupMultiplier("antigravity", "Google AI Pro", "claude_and_gpt_models")).toBe(
      0.1,
    );
    for (const plan of ["Google AI Plus", "free", "starter", "lite"]) {
      expect(groupMultiplier("antigravity", plan, "claude_and_gpt_models"), plan).toBe(
        0.1,
      );
    }
    expect(groupMultiplier("antigravity", "Google AI Ultra 5x", "gemini_models")).toBe(5);
    expect(
      groupMultiplier("antigravity", "Google AI Ultra 5x", "claude_and_gpt_models"),
    ).toBe(1);
    expect(groupMultiplier("antigravity", "Google AI Ultra", "gemini_models")).toBe(20);
    expect(
      groupMultiplier("antigravity", "Google AI Ultra", "claude_and_gpt_models"),
    ).toBe(1);

    // 未单独声明分组时回退至套餐 multiplier；未识别档位回退至 DEFAULT_PLAN_MULTIPLIER。
    expect(groupMultiplier("antigravity", "Google AI Pro", "future_pool")).toBe(1);
    expect(groupMultiplier("codex", "plus", "default")).toBe(1);
    expect(groupMultiplier("antigravity", "mystery-tier", "gemini_models")).toBe(
      DEFAULT_PLAN_MULTIPLIER,
    );

    const publicGoogle = toPublicProviderDescriptor(getProviderDescriptor("google"));
    expect(publicGoogle.offerings[0]).not.toHaveProperty("excludedUsageGroups");
    for (const plan of publicGoogle.offerings[0]!.plans) {
      expect(plan).not.toHaveProperty("groupMultipliers");
    }
  });

  it("rejects invalid excludedUsageGroups and groupMultipliers in catalog validation", () => {
    const withOffering = (
      offeringPatch: Partial<ProviderDescriptor["offerings"][number]>,
    ): ProviderDescriptor[] => [
      {
        ...catalogFixture,
        offerings: [{ ...catalogFixture.offerings[0]!, ...offeringPatch }],
      },
    ];
    expect(() =>
      validateProviderCatalog(withOffering({ excludedUsageGroups: ["Bad Key"] })),
    ).toThrow(/invalid excluded usage group/);
    expect(() =>
      validateProviderCatalog(
        withOffering({ excludedUsageGroups: ["other_models", "other_models"] }),
      ),
    ).toThrow(/duplicate excluded usage group/);
    expect(() =>
      validateProviderCatalog(
        withOffering({
          plans: [
            {
              key: "pro",
              displayName: "Pro",
              match: ["pro"],
              multiplier: 1,
              groupMultipliers: { "": 1 },
              source: "published",
            },
          ],
        }),
      ),
    ).toThrow(/invalid group multiplier key/);
    expect(() =>
      validateProviderCatalog(
        withOffering({
          excludedUsageGroups: ["other_models"],
          plans: [
            {
              key: "pro",
              displayName: "Pro",
              match: ["pro"],
              multiplier: 1,
              groupMultipliers: { other_models: 0.5 },
              source: "published",
            },
          ],
        }),
      ),
    ).toThrow(/excluded usage group/);
    expect(() =>
      validateProviderCatalog(
        withOffering({
          plans: [
            {
              key: "pro",
              displayName: "Pro",
              match: ["pro"],
              multiplier: 1,
              groupMultipliers: { gemini_models: 0 },
              source: "published",
            },
          ],
        }),
      ),
    ).toThrow(/invalid group multiplier/);
    expect(() =>
      validateProviderCatalog(
        withOffering({
          plans: [
            {
              key: "pro",
              displayName: "Pro",
              match: ["pro"],
              multiplier: 1,
              groupMultipliers: { gemini_models: Number.POSITIVE_INFINITY },
              source: "published",
            },
          ],
        }),
      ),
    ).toThrow(/invalid group multiplier/);
  });
});
