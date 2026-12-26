import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FetchServiceTransport } from "@astra-conductor/shared-ui/services";
import QuotaCard from "../src/components/QuotaCard.vue";
import UsageAnalyticsView from "../src/components/UsageAnalyticsView.vue";
import AnalyticsHeatmapChart from "../src/components/analytics/AnalyticsHeatmapChart.vue";
import { createDemoSnapshot } from "../src/fixtures/demo-snapshot";
import type {
  AnalyticsEntry,
  PublicAccount,
  ServiceResult,
  UsageAnalyticsRequest,
  UsageAnalyticsResult,
} from "../src/models";
import UsageView from "../src/pages/UsageView.vue";
import { HttpPolyQuotaService } from "../src/services/http-polyquota-service";
import { EmptyPolyQuotaService } from "../src/services/polyquota-service";
import { polyQuotaServiceKey } from "../src/services/polyquota-service-vue";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const uiSrcDir = path.resolve(__dirname, "../src");

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
});

function makeRegionLatencyResult(
  accountId: string,
  binding: string,
): UsageAnalyticsResult {
  const day0 = Date.parse("2026-12-20T00:00:00+08:00");
  const day1 = day0 + 86_400_000;
  return {
    accountId,
    binding,
    fetchedAt: "2026-12-21T08:00:00.000Z",
    timeZone: "Asia/Shanghai",
    selection: { windowId: "last-2-days", filters: [] },
    windows: [
      { id: "last-2-days", label: "近 2 天", grain: "day", dimensionIds: ["region"] },
    ],
    dimensions: [
      {
        id: "region",
        label: "地区",
        allowAll: true,
        options: [
          { id: "cn", label: "中国" },
          { id: "us", label: "美国" },
        ],
      },
    ],
    axes: [
      {
        id: "axis-1",
        grain: "day",
        startMs: day0,
        endMs: day1 + 86_400_000,
        buckets: [
          { startMs: day0, endMs: day1, state: "closed" },
          { startMs: day1, endMs: day1 + 86_400_000, state: "closed" },
        ],
      },
    ],
    sections: [
      {
        id: "ops",
        title: "请求与延迟",
        layout: "stack",
        panels: [
          {
            id: "requests",
            label: "请求构成",
            kind: "time-breakdown",
            axisId: "axis-1",
            unit: { id: "cnt", kind: "count", label: "次", fractionDigits: 0 },
            defaultChart: "bar",
            series: [
              { id: "ok", label: "成功", values: [8, 6] },
              { id: "failed", label: "失败", values: [2, 0] },
            ],
          },
          {
            id: "latency",
            label: "响应延迟",
            kind: "time-trend",
            axisId: "axis-1",
            unit: { id: "ms", kind: "duration-ms", label: "ms", fractionDigits: 0 },
            defaultChart: "line",
            series: [
              { id: "p50", label: "中位数", values: [80, 75] },
              { id: "p95", label: "P95", values: [260, null] },
            ],
          },
        ],
      },
    ],
  };
}

describe("Zero vendor-specific branching in analytics UI", () => {
  it("contains no provider, offeringId, or vendor metric conditionals in analytics components", () => {
    const filesToAudit = [
      "analytics/format.ts",
      "analytics/chart-state.ts",
      "analytics/layout.ts",
      "components/analytics/AnalyticsBarChart.vue",
      "components/analytics/AnalyticsLineChart.vue",
      "components/analytics/AnalyticsPieChart.vue",
      "components/analytics/AnalyticsHeatmapChart.vue",
      "components/analytics/AnalyticsPanelView.vue",
      "components/UsageAnalyticsView.vue",
      "components/QuotaCard.vue",
    ];
    const forbidden =
      /\b(aliyun|qwen|zcode|bigmodel|cached_tokens|model_usage|TokenPlanPersonal)\b|account\.provider|account\.offeringId/i;
    for (const rel of filesToAudit) {
      const content = readFileSync(path.join(uiSrcDir, rel), "utf8");
      expect(content, `${rel} should have zero vendor branching`).not.toMatch(forbidden);
    }
  });
});

describe("UsageAnalyticsView full-window UX, floating tooltip, heatmap, and load stability", () => {
  it("renders full-window view with top-left Back button, header annotation summary, floating tooltip (no bottom detail strip), 4-chart switching with 0 reloads, grain downgrade, and table pagination", async () => {
    const service = new EmptyPolyQuotaService();
    const querySpy = vi.spyOn(service, "queryUsageAnalytics");
    const snap = createDemoSnapshot();
    const qwenAccount = snap.accounts.find(a => a.id === "demo-qwen")!;
    const qwenEntry = snap.analyticsByAccountId["demo-qwen"]!;

    const wrapper = mount(UsageAnalyticsView, {
      props: {
        account: qwenAccount,
        entry: qwenEntry,
        accountLabel: "千问账号",
        firstDayOfWeek: 0,
      },
      global: { provide: { [polyQuotaServiceKey as symbol]: service } },
    });
    await flushPromises();

    // Full-window view (no <dialog>), top-left Back button, header annotation summary, no bottom detail strip
    expect(wrapper.find("dialog").exists()).toBe(false);
    expect(wrapper.get('[data-action="close-analytics"]').text()).toContain("返回");
    expect(wrapper.find(".analytics-detail-strip").exists()).toBe(false);
    expect(wrapper.find(".analytics-panel-meta-pill").text()).toContain("区间缓存命中率");
    expect(wrapper.find('[data-role="analytics-tooltip"]').exists()).toBe(false);

    expect(querySpy).toHaveBeenCalledTimes(1);
    expect(wrapper.text()).toContain("模型用量");
    expect(wrapper.text()).toContain("工具用量");

    // Switch tab -> 0 network requests
    await wrapper.get('[data-tab-panel="tools"]').trigger("click");
    expect(querySpy).toHaveBeenCalledTimes(1);
    expect(wrapper.text()).toContain("代码解释器");

    // Switch back to tokens tab
    await wrapper.get('[data-tab-panel="tokens"]').trigger("click");

    // Switch to calendar-heatmap -> series chips hidden, heat legend in top-left, full 7-cell week columns + all 7 English weekday labels
    await wrapper.get('[data-chart-type="calendar-heatmap"]').trigger("click");
    expect(querySpy).toHaveBeenCalledTimes(1);
    expect(wrapper.find('[data-role="analytics-initial-loading"]').exists()).toBe(false);
    expect(wrapper.find('[data-role="analytics-loading-pill"]').exists()).toBe(false);
    expect(wrapper.find(".analytics-legend").exists()).toBe(false);
    expect(wrapper.find(".heatmap-toolbar .heatmap-legend").exists()).toBe(true);

    const weekdayTexts = wrapper
      .findAll(".heatmap-weekday-label")
      .map(node => node.text().trim());
    expect(weekdayTexts).toEqual(["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]);

    // Full 7-cell columns: total cells === 7 * weekCount, including muted out-of-range placeholders
    const allCells = wrapper.findAll(".heatmap-matrix-grid .hm-cell");
    expect(allCells.length % 7).toBe(0);
    expect(allCells.length).toBeGreaterThanOrEqual(35);
    expect(wrapper.findAll(".hm-cell--out").length).toBeGreaterThan(0);

    // Hover & click-pin bucket 5 -> floating tooltip appears with breakdown + cache-hit-rate, no bottom strip
    const cell5 = wrapper.get('[data-bucket-index="5"]');
    await cell5.trigger("mouseenter");
    const hoverTooltip = wrapper.get('[data-role="analytics-tooltip"]');
    expect(hoverTooltip.text()).toContain("未缓存输入");
    expect(hoverTooltip.text()).toContain("缓存命中率");

    await cell5.trigger("click");
    const pinnedText = wrapper.get('[data-role="analytics-tooltip"]').text();
    expect(pinnedText).toContain("已固定");

    // Switching chart types preserves selected bucket and fires 0 requests & 0 loading states
    await wrapper.get('[data-chart-type="line"]').trigger("click");
    expect(wrapper.find(".chart-line-path").exists()).toBe(true);
    expect(wrapper.get('[data-role="analytics-tooltip"]').text()).toContain("已固定");

    await wrapper.get('[data-chart-type="pie"]').trigger("click");
    expect(wrapper.find(".analytics-pie-svg").exists()).toBe(true);

    await wrapper.get('[data-chart-type="calendar-heatmap"]').trigger("click");
    expect(querySpy).toHaveBeenCalledTimes(1);
    expect(wrapper.find('[data-role="analytics-loading-pill"]').exists()).toBe(false);

    // First Esc unpins tooltip (does not close); second Esc closes view
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await flushPromises();
    expect(wrapper.emitted("close")).toBeUndefined();
    expect(wrapper.find('[data-role="analytics-tooltip"]').exists()).toBe(false);

    // Switch global window from day -> hour -> auto-downgrades calendar-heatmap to bar without error
    await wrapper.get('[data-filter="global-window"]').setValue("today-hourly");
    await flushPromises();
    expect(querySpy).toHaveBeenCalledTimes(2);
    expect(wrapper.find('[data-chart-type="calendar-heatmap"]').exists()).toBe(false);
    expect(wrapper.find('[data-chart-type="bar"].is-active').exists()).toBe(true);

    // Switch to today-minute (240 buckets > 120): single pointer overlay + thinned X ticks + 50-row table pagination
    await wrapper.get('[data-filter="global-window"]').setValue("today-minute");
    await flushPromises();
    expect(wrapper.find('[data-role="pointer-overlay"]').exists()).toBe(true);
    expect(wrapper.findAll(".chart-x-axis text").length).toBeLessThanOrEqual(10);

    await wrapper.get(".table-toggle-btn").trigger("click");
    expect(wrapper.findAll(".analytics-data-table tbody tr")).toHaveLength(50);
    expect(wrapper.find(".analytics-table-pager").text()).toContain("共 240 行");

    // Second Esc closes now that nothing is pinned
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await flushPromises();
    expect(wrapper.emitted("close")).toHaveLength(1);

    wrapper.unmount();
  });

  it("fires exactly 1 query on open even when snapshot updates pass a new entry object with the same binding", async () => {
    const service = new EmptyPolyQuotaService();
    const querySpy = vi.spyOn(service, "queryUsageAnalytics");
    const snap = createDemoSnapshot();
    const qwenAccount = snap.accounts.find(a => a.id === "demo-qwen")!;
    const qwenEntry = snap.analyticsByAccountId["demo-qwen"]!;

    const wrapper = mount(UsageAnalyticsView, {
      props: {
        account: { ...qwenAccount },
        entry: { ...qwenEntry },
        accountLabel: "千问账号",
      },
      global: { provide: { [polyQuotaServiceKey as symbol]: service } },
    });
    await flushPromises();
    expect(querySpy).toHaveBeenCalledTimes(1);
    expect(wrapper.find(".analytics-svg").exists()).toBe(true);

    // Simulate repeated SSE/polling snapshot ticks yielding brand-new object references with identical binding
    await wrapper.setProps({
      account: { ...qwenAccount, updatedAt: new Date().toISOString() },
      entry: { binding: qwenEntry.binding, availability: { state: "enabled" } },
    });
    await flushPromises();
    await wrapper.setProps({
      account: { ...qwenAccount, updatedAt: new Date(Date.now() + 1000).toISOString() },
      entry: { binding: qwenEntry.binding, availability: { state: "enabled" } },
    });
    await flushPromises();

    // Must NOT re-query or wipe the loaded chart
    expect(querySpy).toHaveBeenCalledTimes(1);
    expect(wrapper.find('[data-role="analytics-initial-loading"]').exists()).toBe(false);
    expect(wrapper.find(".analytics-svg").exists()).toBe(true);

    wrapper.unmount();
  });

  it("opens full-window UsageAnalyticsView from UsageView and restores quota list and filter state on Back", async () => {
    const service = new EmptyPolyQuotaService();
    const querySpy = vi.spyOn(service, "queryUsageAnalytics");
    const snap = createDemoSnapshot();

    const wrapper = mount(UsageView, {
      props: {
        accounts: snap.accounts,
        usage: snap.usageByAccountId,
        analyticsByAccountId: snap.analyticsByAccountId,
        busy: false,
        providers: snap.providers,
        remaining: snap.compositeRemaining,
      },
      global: { provide: { [polyQuotaServiceKey as symbol]: service } },
    });

    // Click the first enabled "用量详情 · 查看图表" button on QuotaCard
    const openBtn = wrapper
      .findAll('[data-action="open-analytics"]')
      .find(b => b.attributes("disabled") === undefined)!;
    await openBtn.trigger("click");
    await flushPromises();

    expect(querySpy).toHaveBeenCalledTimes(1);
    expect(wrapper.find(".analytics-page").exists()).toBe(true);
    expect(wrapper.find(".usage-page").isVisible()).toBe(false);

    // Click top-left Back button -> returns to quota list
    await wrapper.get('[data-action="close-analytics"]').trigger("click");
    await flushPromises();
    expect(wrapper.find(".analytics-page").exists()).toBe(false);
    expect(wrapper.find(".usage-page").isVisible()).toBe(true);

    wrapper.unmount();
  });

  it("renders ZCode / Coding Plan multi-view dashboard without any UI specialization", async () => {
    const service = new EmptyPolyQuotaService();
    const snap = createDemoSnapshot();
    const account = snap.accounts.find(a => a.id === "demo-bigmodel-pro")!;
    const entry = snap.analyticsByAccountId["demo-bigmodel-pro"]!;

    const wrapper = mount(UsageAnalyticsView, {
      props: { account, entry, accountLabel: "智谱主力号", firstDayOfWeek: 1 },
      global: { provide: { [polyQuotaServiceKey as symbol]: service } },
    });
    await flushPromises();

    // Top-level lifetime KPI bar + 2 views + 365d heatmap + range line + category pie
    expect(wrapper.find(".analytics-scope-badge").text()).toBe("全量累计");
    expect(wrapper.text()).toContain("应用用量");
    expect(wrapper.text()).toContain("个人套餐");
    expect(wrapper.find(".heatmap-matrix-grid.is-long-span").exists()).toBe(true);
    expect(wrapper.find(".analytics-pie-svg").exists()).toBe(true);

    // Switch to coding-plan view
    const codingPlanBtn = wrapper
      .findAll(".segmented-control button, button")
      .find(b => b.text().trim() === "个人套餐");
    expect(codingPlanBtn).toBeDefined();
    await codingPlanBtn!.trigger("click");
    await flushPromises();

    expect(wrapper.text()).toContain("区间缓存命中率");
    expect(wrapper.text()).toContain("+4.2%");
    const detailPanel = wrapper.get('[data-panel-id="cp-model-detail"]');
    expect(detailPanel.findAll(".legend-item")).toHaveLength(5);
    expect(detailPanel.findAll(".legend-item.is-hidden")).toHaveLength(2);

    const healthPanel = wrapper.get('[data-panel-id="decode-speed"]');
    expect(healthPanel.find('[data-chart-type="pie"]').exists()).toBe(false);
    expect(healthPanel.text()).toContain("tokens/s");

    wrapper.unmount();
  });

  it("renders region/latency fixture with grouped bars and inline single-series heatmap toolbar for time-trend", async () => {
    const service = new EmptyPolyQuotaService();
    vi.spyOn(service, "queryUsageAnalytics").mockImplementation(async req => ({
      ok: true,
      value: makeRegionLatencyResult(req.accountId, req.binding),
    }));
    const snap = createDemoSnapshot();
    const account = snap.accounts[0]!;
    const entry: AnalyticsEntry = {
      binding: "region-v1",
      availability: { state: "enabled" },
    };

    const wrapper = mount(UsageAnalyticsView, {
      props: { account, entry, accountLabel: "测试账号", firstDayOfWeek: 1 },
      global: { provide: { [polyQuotaServiceKey as symbol]: service } },
    });
    await flushPromises();

    const latencyPanel = wrapper.get('[data-panel-id="latency"]');
    expect(latencyPanel.find('[data-chart-type="pie"]').exists()).toBe(false);

    // Switch time-trend to bar -> grouped bars (NOT stacked)
    await latencyPanel.get('[data-chart-type="bar"]').trigger("click");
    const bars = latencyPanel.findAll(".chart-bar-rect");
    expect(bars.length).toBe(3);
    const x0 = Number(bars[0]!.attributes("x"));
    const x1 = Number(bars[1]!.attributes("x"));
    expect(x1).toBeGreaterThan(x0);

    // Switch time-trend to calendar-heatmap -> heat legend + single-series selector inline in top-left toolbar
    await latencyPanel.get('[data-chart-type="calendar-heatmap"]').trigger("click");
    expect(latencyPanel.find(".heatmap-toolbar .heatmap-legend").exists()).toBe(true);
    expect(latencyPanel.findAll(".heatmap-toolbar .heatmap-series-pill")).toHaveLength(2);
    expect(latencyPanel.find(".analytics-legend").exists()).toBe(false);

    // Requests time-breakdown switches to pie showing 87.5% / 12.5%
    const reqPanel = wrapper.get('[data-panel-id="requests"]');
    await reqPanel.get('[data-chart-type="pie"]').trigger("click");
    expect(reqPanel.text()).toContain("87.5%");
    expect(reqPanel.text()).toContain("12.5%");

    wrapper.unmount();
  });

  it("guards against out-of-order responses, aborts on close, and handles authentication & stale-binding errors", async () => {
    const service = new EmptyPolyQuotaService();
    const resolvers: {
      req: UsageAnalyticsRequest;
      signal?: AbortSignal;
      resolve: (res: ServiceResult<UsageAnalyticsResult>) => void;
    }[] = [];

    vi.spyOn(service, "queryUsageAnalytics").mockImplementation(
      (req, signal) =>
        new Promise(resolve => {
          resolvers.push({ req, signal, resolve });
        }),
    );

    const snap = createDemoSnapshot();
    const account = snap.accounts[0]!;
    const entry: AnalyticsEntry = { binding: "b1", availability: { state: "enabled" } };

    const wrapper = mount(UsageAnalyticsView, {
      props: { account, entry, accountLabel: "账号" },
      global: { provide: { [polyQuotaServiceKey as symbol]: service } },
    });

    const baseResult = makeRegionLatencyResult(account.id, "b1");
    resolvers[0]!.resolve({ ok: true, value: baseResult });
    await flushPromises();

    // Trigger filter change (request 1) -> keeps chart visible with subtle loading pill
    await wrapper.get('[data-filter="dim-region"]').setValue("cn");
    expect(resolvers[1]!.signal?.aborted).toBe(false);
    expect(wrapper.find('[data-role="analytics-loading-pill"]').exists()).toBe(true);

    // Update binding while request 1 is in-flight -> aborts request 1 and fires request 2
    await wrapper.setProps({
      entry: { binding: "b2", availability: { state: "enabled" } },
    });
    expect(resolvers[1]!.signal?.aborted).toBe(true);

    // Resolve request 2 with authentication error
    resolvers[2]!.resolve({
      ok: false,
      error: { code: "authentication", message: "登录已过期", retryable: false },
    });
    await flushPromises();
    expect(wrapper.find('[data-action="analytics-reauthorize"]').exists()).toBe(true);
    await wrapper.get('[data-action="analytics-reauthorize"]').trigger("click");
    expect(wrapper.emitted("reauthorize")).toHaveLength(1);

    // Late resolution of request 1 must be ignored
    resolvers[1]!.resolve({ ok: true, value: baseResult });
    await flushPromises();
    expect(wrapper.find('[data-action="analytics-reauthorize"]').exists()).toBe(true);

    // Close view aborts any in-flight request
    await wrapper.setProps({
      entry: { binding: "b3", availability: { state: "enabled" } },
    });
    const latestSignal = resolvers[3]!.signal;
    expect(latestSignal?.aborted).toBe(false);
    await wrapper.get('[data-action="close-analytics"]').trigger("click");
    expect(latestSignal?.aborted).toBe(true);
    expect(wrapper.emitted("close")).toHaveLength(1);
  });
});

describe("AnalyticsHeatmapChart 2D keyboard navigation & weekday rotation", () => {
  it("supports ArrowUp/Down (+/-1d), ArrowLeft/Right (+/-1w), Home, End, and 7 rotated English labels", async () => {
    const startMs = Date.parse("2026-12-07T00:00:00+08:00"); // Monday
    const axis = {
      id: "hm-axis",
      grain: "day" as const,
      startMs,
      endMs: startMs + 14 * 86_400_000,
      buckets: Array.from({ length: 14 }, (_, i) => ({
        startMs: startMs + i * 86_400_000,
        endMs: startMs + (i + 1) * 86_400_000,
        state: "closed" as const,
      })),
    };
    const panel = {
      id: "hm-panel",
      label: "活动",
      kind: "time-breakdown" as const,
      axisId: "hm-axis",
      unit: { id: "tok", kind: "tokens" as const, label: "Tokens", fractionDigits: 0 },
      defaultChart: "calendar-heatmap" as const,
      series: [
        { id: "s", label: "S", values: Array.from({ length: 14 }, (_, i) => i * 10) },
      ],
    };

    const wrapper = mount(AnalyticsHeatmapChart, {
      props: {
        panel,
        axis,
        timeZone: "Asia/Shanghai",
        selectedBucketIndex: 8,
        firstDayOfWeek: 1,
      },
    });

    expect(wrapper.findAll(".heatmap-weekday-label").map(n => n.text().trim())).toEqual([
      "Mon",
      "Tue",
      "Wed",
      "Thu",
      "Fri",
      "Sat",
      "Sun",
    ]);

    const cell8 = wrapper.get('[data-bucket-index="8"]');
    await cell8.trigger("keydown", { key: "ArrowUp" });
    await cell8.trigger("keydown", { key: "ArrowDown" });
    await cell8.trigger("keydown", { key: "ArrowLeft" });
    await cell8.trigger("keydown", { key: "Home" });
    await cell8.trigger("keydown", { key: "End" });

    expect(wrapper.emitted("select-bucket")?.map(args => args[0])).toEqual([
      7, 9, 1, 0, 13,
    ]);
  });
});

describe("QuotaCard analytics entry and login expiry indicator", () => {
  it("renders analytics entry, disabled state, and login expiry reauthorize banner", async () => {
    const snap = createDemoSnapshot();
    const baseAccount: PublicAccount = {
      ...snap.accounts.find(a => a.id === "demo-qwen")!,
      tokenExpiresAt: new Date(Date.now() - 60_000).toISOString(),
      tokenExpiryWarningAt: new Date(Date.now() - 3_600_000).toISOString(),
    };

    const wrapper = mount(QuotaCard, {
      props: {
        account: baseAccount,
        usage: snap.usageByAccountId["demo-qwen"]!,
        analyticsEntry: {
          binding: "demo-qwen-v1",
          availability: { state: "disabled", reason: "登录已过期" },
        },
        busy: false,
        providers: snap.providers,
      },
    });

    const analyticsBtn = wrapper.get('[data-action="open-analytics"]');
    expect(analyticsBtn.attributes("disabled")).toBeDefined();
    expect(analyticsBtn.text()).toContain("用量详情");
    expect(analyticsBtn.text()).toContain("查看图表");

    const banner = wrapper.get('[data-role="login-expiry-banner"]');
    expect(banner.text()).toContain("登录已过期");
    await wrapper.get('[data-action="card-reauthorize"]').trigger("click");
    expect(wrapper.emitted("reauthorize")).toHaveLength(1);
    expect(wrapper.text()).toContain("月 Credits");
  });
});

describe("HttpPolyQuotaService.queryUsageAnalytics", () => {
  it("posts to usage-analytics query endpoint with binding and selection", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      Response.json({
        ok: true,
        value: makeRegionLatencyResult("account-1", "bind-1"),
      }),
    );
    const service = new HttpPolyQuotaService(
      new FetchServiceTransport({ baseUrl: "http://127.0.0.1:4877/api", fetchImpl }),
    );
    const controller = new AbortController();
    const res = await service.queryUsageAnalytics(
      { accountId: "account-1", binding: "bind-1", selection: null },
      controller.signal,
    );
    expect(res.ok).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(String(url)).toBe(
      "http://127.0.0.1:4877/api/v1/polyquota/accounts/account-1/usage-analytics/query",
    );
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({
      binding: "bind-1",
      selection: null,
    });
    service.dispose();
  });
});
