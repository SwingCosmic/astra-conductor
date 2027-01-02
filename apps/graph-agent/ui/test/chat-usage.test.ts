import { nextTick } from "vue";
import { mount } from "@vue/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import type {
  ChatCandidateAccount,
  ChatCandidateEndpoint,
  ChatCandidateModel,
  ConversationUsageSummary,
} from "@astra-conductor/contract/graph-agent";
import ChatComposer from "../src/components/chat/ChatComposer.vue";
import ChatUsagePopover from "../src/components/chat/ChatUsagePopover.vue";
import ChatUsageRing from "../src/components/chat/ChatUsageRing.vue";
import {
  buildEmptyDraftUsageSummary,
  formatCompactTokens,
  formatCurrencyAmount,
  resolveUsageTone,
} from "../src/components/chat/chat-usage.js";

function makeSummary(
  overrides: Partial<ConversationUsageSummary> = {},
): ConversationUsageSummary {
  const base: ConversationUsageSummary = {
    conversationId: "conv-1",
    callCount: 3,
    distinctModelCount: 1,
    compactionCount: 0,
    context: {
      windowTokens: 200_000,
      configuredWindowTokens: 200_000,
      referenceWindowTokens: 200_000,
      windowStatus: "valid",
      maxOutputTokens: 16_384,
      usedTokens: 47_600,
      usedSource: "provider",
      trimmedHistoryCount: 0,
      composition: [
        { key: "messages", label: "消息", tokens: 30_000, shareOfUsed: 30_000 / 47_600 },
        {
          key: "system-tools",
          label: "系统工具",
          tokens: 12_600,
          shareOfUsed: 12_600 / 47_600,
        },
        {
          key: "system-prompt",
          label: "系统提示词",
          tokens: 5_000,
          shareOfUsed: 5_000 / 47_600,
        },
      ],
    },
    tokens: {
      totalTokens: 180_000,
      tokensIn: 160_000,
      tokensOut: 20_000,
      tokensCacheRead: 100_000,
      tokensCacheWrite: 10_000,
      tokensReasoning: 6_000,
      cacheHitRate: 100_000 / 160_000,
      provenance: "provider",
      rows: [
        {
          key: "uncached-input",
          label: "未缓存输入",
          tokens: 50_000,
          shareOfTotal: 50_000 / 180_000,
          costs: [{ currency: "USD", amount: "0.15" }],
        },
        {
          key: "cache-read",
          label: "缓存读取",
          tokens: 100_000,
          shareOfTotal: 100_000 / 180_000,
          costs: [{ currency: "USD", amount: "0.03" }],
        },
        {
          key: "cache-write",
          label: "缓存写入",
          tokens: 10_000,
          shareOfTotal: 10_000 / 180_000,
          costs: [{ currency: "USD", amount: "0.0375" }],
        },
        {
          key: "regular-output",
          label: "常规输出",
          tokens: 14_000,
          shareOfTotal: 14_000 / 180_000,
          costs: [{ currency: "USD", amount: "0.21" }],
        },
        {
          key: "reasoning",
          label: "推理思考",
          tokens: 6_000,
          shareOfTotal: 6_000 / 180_000,
          costs: [{ currency: "USD", amount: "0.09" }],
        },
      ],
    },
    cost: {
      totals: [{ currency: "USD", amount: "0.5175", status: "estimated" }],
      pricingCoverage: "full",
      unpricedCallCount: 0,
    },
    updatedAt: "2026-04-01T00:00:00.000Z",
  };
  return {
    ...base,
    ...overrides,
    context: { ...base.context, ...(overrides.context ?? {}) },
    tokens: { ...base.tokens, ...(overrides.tokens ?? {}) },
  };
}

const sampleEndpoint: ChatCandidateEndpoint = {
  protocol: "anthropic-messages",
  protocolFamily: "anthropic",
  label: "Anthropic Messages",
  relativePath: "/v1/messages",
  bindingRevision: "bind-1",
  reasoningMode: "effort",
  reasoningOutputMode: "full",
  effortLevels: ["low", "medium", "high"],
  defaultEffort: "medium",
  defaultThinkingEnabled: true,
  contextWindow: 200_000,
  maxOutputTokens: 16_384,
  parameters: { maxOutputTokens: 16_384, contextWindow: 200_000, effort: "medium" },
};

const sampleModel: ChatCandidateModel = {
  modelId: "claude-sonnet-4-5",
  displayName: "Claude Sonnet 4.5",
  family: "Claude",
  familyIconKey: null,
  presence: "remote",
  endpoints: [sampleEndpoint],
};

const sampleAccount: ChatCandidateAccount = {
  providerId: "anthropic",
  providerDisplayName: "Anthropic",
  providerIconKey: null,
  providerIcon: null,
  providerTemplateKind: null,
  offeringId: "anthropic-api",
  offeringDisplayName: "Anthropic API",
  accountId: "acc-1",
  accountDisplayName: "Main",
  discoveryMode: "protocol-native",
  catalog: {
    state: "ready",
    catalogRevision: "rev-1",
    fetchedAt: "2026-04-01T00:00:00.000Z",
    stale: false,
  },
  refreshing: false,
  incomplete: false,
  access: { state: "enabled" },
  refresh: { state: "enabled" },
  models: [sampleModel],
};

afterEach(() => {
  document.body.innerHTML = "";
});

describe("chat-usage PolyQuota thresholds & formatting", () => {
  it("matches exact PolyQuota remaining-percentage thresholds and overrun/anomaly tones", () => {
    const at = (used: number, window = 100_000, status: "valid" | "exceeded" = "valid") =>
      resolveUsageTone(
        makeSummary({
          context: {
            ...makeSummary().context,
            windowTokens: window,
            configuredWindowTokens: window,
            windowStatus: status,
            usedTokens: used,
          },
        }).context,
      );

    expect(at(23_800).tone).toBe("ok");
    expect(at(49_900).tone).toBe("ok");
    expect(at(50_000).tone).toBe("warning");
    expect(at(79_900).tone).toBe("warning");
    expect(at(80_000).tone).toBe("danger");
    expect(at(94_900).tone).toBe("danger");
    expect(at(95_000).tone).toBe("critical");
    expect(at(100_000).tone).toBe("critical");
    expect(at(109_000, 100_000, "exceeded").tone).toBe("exceeded");
    expect(at(109_000, 100_000, "exceeded").statusLabel).toBe("超出配置上限");

    const ignored = resolveUsageTone(
      makeSummary({
        context: {
          ...makeSummary().context,
          windowTokens: null,
          configuredWindowTokens: 100_000,
          referenceWindowTokens: 1_000_000,
          windowStatus: "ignored",
          windowAnomalyReason: "far-below-reference",
          usedTokens: 162_400,
        },
      }).context,
    );
    expect(ignored.tone).toBe("unknown");
    expect(ignored.statusLabel).toBe("已忽略异常上限");

    const unconfigured = resolveUsageTone(
      makeSummary({
        context: {
          ...makeSummary().context,
          windowTokens: null,
          configuredWindowTokens: null,
          windowStatus: "unconfigured",
          usedTokens: 40_000,
        },
      }).context,
    );
    expect(unconfigured.tone).toBe("unknown");
    expect(unconfigured.statusLabel).toBe("未配置上限");

    const empty = resolveUsageTone(buildEmptyDraftUsageSummary(sampleEndpoint).context);
    expect(empty.tone).toBe("unknown");
    expect(empty.statusLabel).toBe("空会话");
  });

  it("formats compact tokens and currency amounts cleanly", () => {
    expect(formatCompactTokens(47_600)).toBe("47.6K");
    expect(formatCompactTokens(200_000, { trimTrailingZero: true })).toBe("200K");
    expect(formatCompactTokens(1_640_000)).toBe("1.64M");
    expect(formatCurrencyAmount("USD", "0.5175")).toBe("$0.5175");
    expect(formatCurrencyAmount("CNY", "12.5")).toBe("¥12.50");
    expect(formatCurrencyAmount("USD", "0.00002")).toBe("<$0.0001");
  });
});

describe("ChatUsageRing, ChatUsagePopover & ChatComposer integration", () => {
  it("renders ChatUsageRing in ChatComposer, toggles popover even while streaming, and closes on Escape / outside click", async () => {
    const summary = makeSummary();
    const wrapper = mount(ChatComposer, {
      attachTo: document.body,
      props: {
        draft: "",
        accounts: [sampleAccount],
        selected: {
          providerId: sampleAccount.providerId,
          accountId: sampleAccount.accountId,
          modelId: sampleModel.modelId,
        },
        activeAccount: sampleAccount,
        activeModel: sampleModel,
        activeEndpoint: sampleEndpoint,
        thinkingOverride: null,
        streaming: true,
        blocked: false,
        refreshingAccounts: {},
        usageSummary: summary,
      },
    });

    const trigger = wrapper.find('[data-testid="chat-usage-trigger"]');
    expect(trigger.exists()).toBe(true);
    expect(trigger.attributes("data-usage-tone")).toBe("ok");

    // Clickable even while streaming === true
    await trigger.trigger("click");
    await nextTick();
    expect(wrapper.emitted("openUsage")).toHaveLength(1);
    const popover = document.body.querySelector('[data-testid="chat-usage-popover"]');
    expect(popover).not.toBeNull();
    expect(popover!.textContent).toContain("47.6K / 200K (23.8%)");
    expect(popover!.textContent).toContain("回复进行中，随步骤更新");

    // Escape closes popover
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await nextTick();
    expect(document.body.querySelector('[data-testid="chat-usage-popover"]')).toBeNull();

    // Open again and click outside closes popover
    await trigger.trigger("click");
    await nextTick();
    expect(
      document.body.querySelector('[data-testid="chat-usage-popover"]'),
    ).not.toBeNull();
    document.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await nextTick();
    expect(document.body.querySelector('[data-testid="chat-usage-popover"]')).toBeNull();

    wrapper.unmount();
  });

  it("displays compactionCount > 0 with cumulative tokens exceeding context window, priced 4-column table, and multi-currency totals", () => {
    const compacted = makeSummary({
      callCount: 18,
      distinctModelCount: 2,
      compactionCount: 3,
      context: {
        ...makeSummary().context,
        usedTokens: 85_200,
        windowTokens: 200_000,
      },
      tokens: {
        ...makeSummary().tokens,
        totalTokens: 1_640_000,
      },
      cost: {
        totals: [
          { currency: "USD", amount: "2.45", status: "estimated" },
          { currency: "CNY", amount: "8.20", status: "estimated" },
        ],
        pricingCoverage: "full",
        unpricedCallCount: 0,
      },
    });

    const wrapper = mount(ChatUsagePopover, {
      attachTo: document.body,
      props: {
        open: true,
        summary: compacted,
        streaming: false,
        anchorEl: null,
      },
    });

    const popover = document.body.querySelector('[data-testid="chat-usage-popover"]')!;
    expect(popover.textContent).toContain("85.2K / 200K (42.6%)");
    expect(popover.textContent).toContain("已压缩 3 次");
    expect(popover.textContent).toContain("1.64M");
    expect(popover.textContent).toContain("$2.45");
    expect(popover.textContent).toContain("¥8.20");
    expect(popover.querySelector('[data-testid="usage-cost-col-header"]')).not.toBeNull();

    wrapper.unmount();
  });

  it("hides cost total & 4th column and explains in footer when model has no pricing", () => {
    const unpriced = makeSummary({
      cost: null,
      tokens: {
        ...makeSummary().tokens,
        rows: makeSummary().tokens.rows.map(({ costs: _costs, ...rest }) => rest),
      },
    });

    const wrapper = mount(ChatUsagePopover, {
      attachTo: document.body,
      props: {
        open: true,
        summary: unpriced,
        streaming: false,
        anchorEl: null,
      },
    });

    const popover = document.body.querySelector('[data-testid="chat-usage-popover"]')!;
    expect(popover.querySelector('[data-testid="usage-total-cost"]')).toBeNull();
    expect(popover.querySelector('[data-testid="usage-cost-col-header"]')).toBeNull();
    expect(
      popover.querySelector('[data-testid="usage-unpriced-note"]')?.textContent,
    ).toContain("当前模型未配置报价");

    wrapper.unmount();
  });

  it("renders exceeded limit tick and ignored anomaly notice accurately", () => {
    const exceeded = makeSummary({
      context: {
        ...makeSummary().context,
        windowTokens: 200_000,
        configuredWindowTokens: 200_000,
        windowStatus: "exceeded",
        usedTokens: 218_000,
      },
    });
    const ring = mount(ChatUsageRing, {
      props: { summary: exceeded, open: false },
    });
    expect(
      ring.find('[data-testid="chat-usage-trigger"]').attributes("data-usage-tone"),
    ).toBe("exceeded");
    expect(ring.find(".usage-ring-dot").exists()).toBe(true);
    ring.unmount();

    const exceededPop = mount(ChatUsagePopover, {
      attachTo: document.body,
      props: { open: true, summary: exceeded, streaming: false, anchorEl: null },
    });
    const pop1 = document.body.querySelector('[data-testid="chat-usage-popover"]')!;
    expect(pop1.textContent).toContain("218.0K / 200K (109.0%)");
    expect(pop1.querySelector('[data-testid="usage-limit-tick"]')).not.toBeNull();
    expect(pop1.querySelector('[data-testid="usage-exceeded-notice"]')).not.toBeNull();
    exceededPop.unmount();

    const ignored = makeSummary({
      context: {
        ...makeSummary().context,
        windowTokens: null,
        configuredWindowTokens: 100_000,
        referenceWindowTokens: 1_000_000,
        windowStatus: "ignored",
        windowAnomalyReason: "far-below-reference",
        usedTokens: 162_400,
      },
    });
    const ignoredPop = mount(ChatUsagePopover, {
      attachTo: document.body,
      props: { open: true, summary: ignored, streaming: false, anchorEl: null },
    });
    const pop2 = document.body.querySelector('[data-testid="chat-usage-popover"]')!;
    expect(
      pop2.querySelector('[data-testid="usage-status-pill"]')?.textContent?.trim(),
    ).toBe("已忽略异常上限");
    expect(
      pop2.querySelector('[data-testid="usage-context-headline"]')?.textContent?.trim(),
    ).toBe("已用 162.4K");
    expect(
      pop2.querySelector('[data-testid="usage-ignored-notice"]')?.textContent,
    ).toContain("100K");
    expect(
      pop2.querySelector('[data-testid="usage-ignored-notice"]')?.textContent,
    ).toContain("1M");
    ignoredPop.unmount();
  });
});
