import { describe, expect, it } from "vitest";
import {
  ANALYTICS_LIMITS,
  ContractValidationError,
  getLegalChartTypes,
  isAnalyticsSafeId,
  isValidIanaTimeZone,
  parseAnalyticsSelection,
  parseStartAuthRequest,
  parseUsageAnalyticsQueryBody,
  parseUsageAnalyticsRequest,
  polyQuotaOperations,
  resolveAllowedCharts,
  validateAnalyticsData,
  validateAnalyticsPanel,
  validateAnalyticsTimeAxis,
  validatePanelChartConfig,
  validateUnit,
  type AnalyticsData,
  type AnalyticsTimeAxis,
  type CategoryBreakdownPanel,
  type CategoryMetricPanel,
  type TimeBreakdownPanel,
  type TimeTrendPanel,
  type Unit,
} from "../src/polyquota/index";

const tokensUnit: Unit = {
  id: "tokens",
  kind: "tokens",
  label: "Tokens",
  fractionDigits: 0,
};

const percentUnit: Unit = {
  id: "percent",
  kind: "percent",
  label: "%",
  fractionDigits: 1,
};

const rateUnit: Unit = {
  id: "tps",
  kind: "rate",
  label: "tokens/s",
  fractionDigits: 1,
};

const durationUnit: Unit = {
  id: "ms",
  kind: "duration-ms",
  label: "ms",
  fractionDigits: 0,
};

const dayAxis: AnalyticsTimeAxis = {
  id: "daily",
  grain: "day",
  startMs: 1_700_000_000_000,
  endMs: 1_700_000_000_000 + 2 * 86_400_000,
  buckets: [
    {
      startMs: 1_700_000_000_000,
      endMs: 1_700_000_000_000 + 86_400_000,
      state: "closed",
    },
    {
      startMs: 1_700_000_000_000 + 86_400_000,
      endMs: 1_700_000_000_000 + 2 * 86_400_000,
      state: "partial",
    },
  ],
};

const hourAxis: AnalyticsTimeAxis = {
  id: "hourly",
  grain: "hour",
  startMs: 1_700_000_000_000,
  endMs: 1_700_000_000_000 + 2 * 3_600_000,
  buckets: [
    {
      startMs: 1_700_000_000_000,
      endMs: 1_700_000_000_000 + 3_600_000,
      state: "closed",
    },
    {
      startMs: 1_700_000_000_000 + 3_600_000,
      endMs: 1_700_000_000_000 + 2 * 3_600_000,
      state: "missing",
    },
  ],
};

describe("Common analytics DTOs and invariants", () => {
  it("validates safe IDs and IANA time zones", () => {
    expect(isAnalyticsSafeId("qwen-3.5:plus_v1")).toBe(true);
    expect(isAnalyticsSafeId("a".repeat(64))).toBe(true);
    expect(isAnalyticsSafeId("a".repeat(65))).toBe(false);
    expect(isAnalyticsSafeId("")).toBe(false);
    expect(isAnalyticsSafeId("bad id")).toBe(false);
    expect(isAnalyticsSafeId("bad/id")).toBe(false);
    expect(isAnalyticsSafeId("__proto__")).toBe(false);
    expect(isAnalyticsSafeId("constructor")).toBe(false);

    expect(isValidIanaTimeZone("Asia/Shanghai")).toBe(true);
    expect(isValidIanaTimeZone("UTC")).toBe(true);
    expect(isValidIanaTimeZone("Mars/Olympus")).toBe(false);
    expect(isValidIanaTimeZone("")).toBe(false);
  });

  it("validates units including rate, currencyCode, and fractionDigits bounds", () => {
    expect(validateUnit(tokensUnit)).toEqual([]);
    expect(validateUnit(rateUnit)).toEqual([]);
    expect(
      validateUnit({
        id: "usd",
        kind: "currency",
        label: "USD",
        fractionDigits: 2,
        currencyCode: "USD",
      }),
    ).toEqual([]);
    expect(
      validateUnit({
        id: "usd",
        kind: "currency",
        label: "USD",
        fractionDigits: 2,
      }).length,
    ).toBeGreaterThan(0);
    expect(
      validateUnit({
        id: "bad-digits",
        kind: "credits",
        label: "Credits",
        fractionDigits: 7,
      }).length,
    ).toBeGreaterThan(0);
    expect(
      validateUnit({
        id: "neg-digits",
        kind: "credits",
        label: "Credits",
        fractionDigits: -1,
      }).length,
    ).toBeGreaterThan(0);
  });

  it("validates time axis monotonicity, bounds, and per-grain bucket caps", () => {
    expect(validateAnalyticsTimeAxis(dayAxis)).toEqual([]);
    expect(validateAnalyticsTimeAxis(hourAxis)).toEqual([]);

    // Overlapping buckets rejected
    expect(
      validateAnalyticsTimeAxis({
        ...dayAxis,
        buckets: [
          { startMs: dayAxis.startMs, endMs: dayAxis.startMs + 50_000, state: "closed" },
          {
            startMs: dayAxis.startMs + 40_000,
            endMs: dayAxis.startMs + 90_000,
            state: "closed",
          },
        ],
      }).length,
    ).toBeGreaterThan(0);

    // Out-of-range bucket rejected
    expect(
      validateAnalyticsTimeAxis({
        ...dayAxis,
        buckets: [
          {
            startMs: dayAxis.startMs - 1,
            endMs: dayAxis.startMs + 1000,
            state: "closed",
          },
        ],
      }).length,
    ).toBeGreaterThan(0);

    // Grain cap enforced
    const tooManyMonths = Array.from(
      { length: ANALYTICS_LIMITS.maxBucketsByGrain.month + 1 },
      (_, i) => ({
        startMs: i * 1000,
        endMs: (i + 1) * 1000,
        state: "closed" as const,
      }),
    );
    expect(
      validateAnalyticsTimeAxis({
        id: "months",
        grain: "month",
        startMs: 0,
        endMs: tooManyMonths.length * 1000,
        buckets: tooManyMonths,
      }).length,
    ).toBeGreaterThan(0);
  });

  it("enforces chart switching matrix invariants", () => {
    const multiDayBreakdown: TimeBreakdownPanel = {
      id: "tokens",
      label: "Tokens",
      kind: "time-breakdown",
      axisId: "daily",
      unit: tokensUnit,
      defaultChart: "bar",
      series: [
        { id: "in", label: "Input", values: [100, 200] },
        { id: "out", label: "Output", values: [50, 80] },
      ],
    };
    expect(getLegalChartTypes(multiDayBreakdown, "day")).toEqual([
      "bar",
      "line",
      "calendar-heatmap",
      "pie",
    ]);
    expect(getLegalChartTypes(multiDayBreakdown, "hour")).toEqual(["bar", "line", "pie"]);
    expect(resolveAllowedCharts(multiDayBreakdown, "day")).toEqual([
      "bar",
      "line",
      "calendar-heatmap",
      "pie",
    ]);
    expect(validatePanelChartConfig(multiDayBreakdown, "day")).toEqual([]);

    // Missing paired line in allowedCharts rejected
    expect(
      validatePanelChartConfig(
        { ...multiDayBreakdown, allowedCharts: ["bar", "pie"] },
        "day",
      ).length,
    ).toBeGreaterThan(0);

    // calendar-heatmap on non-day grain rejected
    expect(
      validatePanelChartConfig(
        {
          ...multiDayBreakdown,
          defaultChart: "calendar-heatmap",
          allowedCharts: ["bar", "line", "calendar-heatmap"],
        },
        "hour",
      ).length,
    ).toBeGreaterThan(0);

    // Single-series time-breakdown cannot declare pie
    const singleSeriesBreakdown: TimeBreakdownPanel = {
      ...multiDayBreakdown,
      series: [{ id: "only", label: "Only", values: [10, 20] }],
      defaultChart: "pie",
    };
    expect(validatePanelChartConfig(singleSeriesBreakdown, "day").length).toBeGreaterThan(
      0,
    );

    // time-trend never allows pie, allows bar/line/calendar-heatmap(day)
    const latencyPanel: TimeTrendPanel = {
      id: "latency",
      label: "Latency",
      kind: "time-trend",
      axisId: "daily",
      unit: durationUnit,
      defaultChart: "line",
      series: [
        { id: "p50", label: "p50", values: [80, 75] },
        { id: "p95", label: "p95", values: [260, null] },
      ],
    };
    expect(getLegalChartTypes(latencyPanel, "day")).toEqual([
      "line",
      "bar",
      "calendar-heatmap",
    ]);
    expect(validatePanelChartConfig(latencyPanel, "day")).toEqual([]);
    expect(
      validatePanelChartConfig({ ...latencyPanel, allowedCharts: ["line"] }, "day")
        .length,
    ).toBeGreaterThan(0);

    // category-breakdown requires pie and bar paired when allowedCharts is set
    const catBreakdown: CategoryBreakdownPanel = {
      id: "models",
      label: "Models",
      kind: "category-breakdown",
      unit: tokensUnit,
      defaultChart: "pie",
      items: [{ id: "m1", label: "Model 1", value: 100 }],
    };
    expect(validatePanelChartConfig(catBreakdown)).toEqual([]);
    expect(
      validatePanelChartConfig({ ...catBreakdown, allowedCharts: ["pie"] }).length,
    ).toBeGreaterThan(0);

    // category-metric only supports bar
    const catMetric: CategoryMetricPanel = {
      id: "avg-latency",
      label: "Avg Latency",
      kind: "category-metric",
      unit: durationUnit,
      defaultChart: "bar",
      items: [{ id: "m1", label: "Model 1", value: 120 }],
    };
    expect(validatePanelChartConfig(catMetric)).toEqual([]);
  });

  it("enforces missing buckets null-only, non-negative breakdowns, and 1-level segments sum", () => {
    const axes = new Map<string, AnalyticsTimeAxis>([
      ["daily", dayAxis],
      ["hourly", hourAxis],
    ]);

    // Missing bucket with non-null value is rejected
    expect(
      validateAnalyticsPanel(
        {
          id: "tokens-h",
          label: "Tokens",
          kind: "time-breakdown",
          axisId: "hourly",
          unit: tokensUnit,
          defaultChart: "bar",
          series: [{ id: "in", label: "In", values: [10, 5] }],
        },
        axes,
      ).length,
    ).toBeGreaterThan(0);

    // Missing bucket with null value is accepted
    expect(
      validateAnalyticsPanel(
        {
          id: "tokens-h",
          label: "Tokens",
          kind: "time-breakdown",
          axisId: "hourly",
          unit: tokensUnit,
          defaultChart: "bar",
          series: [{ id: "in", label: "In", values: [10, null] }],
          annotations: [
            {
              id: "hit",
              label: "Cache Hit",
              unit: percentUnit,
              values: [50, null],
              summaryValue: 50,
            },
          ],
        },
        axes,
      ),
    ).toEqual([]);

    // Negative breakdown value rejected
    expect(
      validateAnalyticsPanel(
        {
          id: "credits",
          label: "Credits",
          kind: "time-breakdown",
          axisId: "daily",
          unit: { id: "cr", kind: "credits", label: "Credits", fractionDigits: 2 },
          defaultChart: "bar",
          series: [{ id: "s1", label: "S1", values: [-1, 2] }],
        },
        axes,
      ).length,
    ).toBeGreaterThan(0);

    // Non-finite numbers rejected
    expect(
      validateAnalyticsPanel(
        {
          id: "rate",
          label: "Rate",
          kind: "time-trend",
          axisId: "daily",
          unit: rateUnit,
          defaultChart: "line",
          series: [{ id: "s1", label: "S1", values: [Number.NaN, 10] }],
        },
        axes,
      ).length,
    ).toBeGreaterThan(0);

    // Valid 1-level segments summing to series value
    const validSegmentsPanel: TimeBreakdownPanel = {
      id: "models-daily",
      label: "Models",
      kind: "time-breakdown",
      axisId: "daily",
      unit: tokensUnit,
      defaultChart: "bar",
      series: [
        {
          id: "qwen",
          label: "Qwen",
          values: [150, null],
          segments: [
            { id: "cached", label: "Cached", values: [50, null] },
            { id: "uncached", label: "Uncached", values: [60, null] },
            { id: "output", label: "Output", values: [40, null] },
          ],
        },
      ],
    };
    expect(validateAnalyticsPanel(validSegmentsPanel, axes)).toEqual([]);

    // Mismatched segment sum rejected
    expect(
      validateAnalyticsPanel(
        {
          ...validSegmentsPanel,
          series: [
            {
              id: "qwen",
              label: "Qwen",
              values: [150, 100],
              segments: [
                { id: "cached", label: "Cached", values: [50, 40] },
                { id: "uncached", label: "Uncached", values: [60, 40] },
              ],
            },
          ],
        },
        axes,
      ).length,
    ).toBeGreaterThan(0);

    // Segments on time-trend rejected
    expect(
      validateAnalyticsPanel(
        {
          id: "trend-seg",
          label: "Trend",
          kind: "time-trend",
          axisId: "daily",
          unit: rateUnit,
          defaultChart: "line",
          series: [
            {
              id: "s1",
              label: "S1",
              values: [10, 20],
              segments: [{ id: "g1", label: "G1", values: [10, 20] }],
            },
          ],
        },
        axes,
      ).length,
    ).toBeGreaterThan(0);
  });

  it("enforces top-level summaryScope rule and duplicate ID rejection across AnalyticsData", () => {
    const baseData: AnalyticsData = {
      summaryScope: "lifetime",
      summaries: [
        {
          id: "total-tokens",
          label: "Total Tokens",
          value: 1000,
          unit: tokensUnit,
          delta: { value: -50, unit: tokensUnit, polarity: "neutral" },
        },
      ],
      axes: [dayAxis],
      sections: [
        {
          id: "main",
          layout: "tabs",
          summaries: [
            { id: "range-hit", label: "Cache Hit", value: 62.5, unit: percentUnit },
          ],
          panels: [
            {
              id: "tokens",
              label: "Tokens",
              kind: "time-breakdown",
              axisId: "daily",
              unit: tokensUnit,
              defaultChart: "bar",
              series: [
                { id: "in", label: "In", values: [100, 200] },
                { id: "out", label: "Out", values: [50, 50] },
              ],
            },
          ],
        },
      ],
    };
    expect(validateAnalyticsData(baseData)).toEqual([]);

    // Non-empty top-level summaries without summaryScope rejected
    const { summaryScope: _, ...missingScope } = baseData;
    expect(validateAnalyticsData(missingScope).length).toBeGreaterThan(0);

    // Duplicate panel IDs across sections rejected
    expect(
      validateAnalyticsData({
        ...baseData,
        sections: [
          baseData.sections[0]!,
          {
            id: "second",
            layout: "stack",
            panels: [{ id: "tokens", label: "Dup", kind: "empty", reason: "no-data" }],
          },
        ],
      }).length,
    ).toBeGreaterThan(0);
  });

  it("parses AnalyticsSelection, UsageAnalyticsRequest, and StartAuthRequest.target", () => {
    expect(
      parseAnalyticsSelection({
        viewId: "coding-plan",
        windowId: "last-30-days",
        sectionWindowIds: { detail: "last-7-days" },
        filters: [{ dimensionId: "model", optionId: "qwen3-coder-plus" }],
      }),
    ).toEqual({
      viewId: "coding-plan",
      windowId: "last-30-days",
      sectionWindowIds: { detail: "last-7-days" },
      filters: [{ dimensionId: "model", optionId: "qwen3-coder-plus" }],
    });

    // Duplicate filter dimension rejected
    expect(() =>
      parseAnalyticsSelection({
        windowId: "last-30-days",
        filters: [
          { dimensionId: "model", optionId: "a" },
          { dimensionId: "model", optionId: "b" },
        ],
      }),
    ).toThrow(ContractValidationError);

    expect(
      parseUsageAnalyticsQueryBody({ binding: "bnd_1:v1", selection: null }),
    ).toEqual({
      binding: "bnd_1:v1",
      selection: null,
    });
    expect(
      parseUsageAnalyticsRequest({
        accountId: "acc-1",
        binding: "bnd_1:v1",
        selection: { windowId: "last-7-days", filters: [] },
      }),
    ).toEqual({
      accountId: "acc-1",
      binding: "bnd_1:v1",
      selection: { windowId: "last-7-days", filters: [] },
    });
    expect(() =>
      parseUsageAnalyticsQueryBody({
        binding: "bad binding with spaces",
        selection: null,
      }),
    ).toThrow(ContractValidationError);

    expect(
      polyQuotaOperations.queryUsageAnalytics.path({
        accountId: "acc_1",
        binding: "b1",
        selection: null,
      }),
    ).toBe("/api/v1/polyquota/accounts/acc_1/usage-analytics/query");

    // StartAuthRequest.target validation
    expect(
      parseStartAuthRequest({
        offeringId: "aliyun-token-plan-subscription",
        method: "device-code",
        target: {
          accountId: "acc-1",
          expectedRecordRevision: "private:3",
        },
      }),
    ).toEqual({
      offeringId: "aliyun-token-plan-subscription",
      method: "device-code",
      target: {
        accountId: "acc-1",
        expectedRecordRevision: "private:3",
      },
    });
    for (const badTarget of [
      {},
      { accountId: "acc-1" },
      { expectedRecordRevision: "rev-1" },
      { accountId: "../bad", expectedRecordRevision: "rev-1" },
      { accountId: "acc-1", expectedRecordRevision: "" },
      { accountId: "acc-1", expectedRecordRevision: "bad rev" },
      { accountId: "acc-1", expectedRecordRevision: "rev-1", extra: true },
    ]) {
      expect(() =>
        parseStartAuthRequest({
          offeringId: "aliyun-token-plan-subscription",
          method: "device-code",
          target: badTarget,
        }),
      ).toThrow(ContractValidationError);
    }
  });
});
