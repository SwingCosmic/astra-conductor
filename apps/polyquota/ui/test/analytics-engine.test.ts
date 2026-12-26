import { describe, expect, it } from "vitest";
import {
  buildSeriesStyleMap,
  computeBreakdownBucketStats,
  computeTimeBreakdownSummary,
  extractHeatmapDailyValues,
  findDefaultBucketIndex,
  getLegalChartsForPanel,
  initVisibleSeries,
  resolveActiveChart,
  resolveAllowedCharts,
  toggleSeriesVisibility,
} from "../src/analytics/chart-state";
import {
  detectFirstDayOfWeek,
  formatBucketLabel,
  formatSummaryDelta,
  formatSummaryScopeLabel,
  formatTimeZoneLabel,
  formatUnitValue,
  getCalendarDayParts,
  getRotatedWeekdayLabels,
} from "../src/analytics/format";
import {
  buildLineSeriesPaths,
  buildMonotoneCubicPath,
  classifyHeatmapLevel,
  computeCalendarHeatmap,
  computeHeatmapThresholds,
  computePieLayout,
  hitTestBucketIndex,
  selectXAxisTickIndices,
} from "../src/analytics/layout";
import type {
  AnalyticsTimeAxis,
  CategoryBreakdownPanel,
  CategoryMetricPanel,
  TimeBreakdownPanel,
  TimeTrendPanel,
  Unit,
} from "../src/models";

const UNIT_TOKENS: Unit = {
  id: "tok",
  kind: "tokens",
  label: "Tokens",
  fractionDigits: 0,
};
const UNIT_COUNT: Unit = { id: "cnt", kind: "count", label: "次", fractionDigits: 0 };
const UNIT_CREDITS: Unit = {
  id: "cr",
  kind: "credits",
  label: "Credits",
  fractionDigits: 1,
};
const UNIT_USD: Unit = {
  id: "usd",
  kind: "currency",
  label: "USD",
  fractionDigits: 2,
  currencyCode: "USD",
};
const UNIT_MS: Unit = { id: "ms", kind: "duration-ms", label: "ms", fractionDigits: 0 };
const UNIT_SEC: Unit = {
  id: "sec",
  kind: "duration-sec",
  label: "秒",
  fractionDigits: 0,
};
const UNIT_DAYS: Unit = { id: "d", kind: "days", label: "天", fractionDigits: 0 };
const UNIT_PCT: Unit = { id: "pct", kind: "percent", label: "%", fractionDigits: 1 };
const UNIT_RATE: Unit = { id: "tps", kind: "rate", label: "tokens/s", fractionDigits: 1 };
const UNIT_CUSTOM: Unit = { id: "cu", kind: "custom", label: "ops", fractionDigits: 2 };

function makeDayAxis(
  days: number,
  startIso = "2026-12-01T00:00:00+08:00",
): AnalyticsTimeAxis {
  const startMs = Date.parse(startIso);
  const buckets = Array.from({ length: days }, (_, i) => ({
    startMs: startMs + i * 86_400_000,
    endMs: startMs + (i + 1) * 86_400_000,
    state: (i === days - 1 ? "partial" : "closed") as "closed" | "partial",
  }));
  return {
    id: "axis-day",
    grain: "day",
    startMs,
    endMs: startMs + days * 86_400_000,
    buckets,
  };
}

describe("analytics/format", () => {
  it("formats every UnitKind including rate, duration, currency, percent, and null", () => {
    expect(formatUnitValue(null, UNIT_TOKENS)).toBe("—");
    expect(formatUnitValue(12500, UNIT_TOKENS)).toBe("12,500 Tokens");
    expect(formatUnitValue(12, UNIT_COUNT)).toBe("12 次");
    expect(formatUnitValue(42.5, UNIT_CREDITS)).toBe("42.5 Credits");
    expect(formatUnitValue(19.5, UNIT_USD)).toContain("19.50");
    expect(formatUnitValue(80, UNIT_MS)).toBe("80 ms");
    expect(formatUnitValue(2500, UNIT_MS)).toBe("2.5 s");
    expect(formatUnitValue(7260, UNIT_SEC)).toBe("2 小时 1 分钟");
    expect(formatUnitValue(14, UNIT_DAYS)).toBe("14 天");
    expect(formatUnitValue(92.6, UNIT_PCT)).toBe("92.6%");
    expect(formatUnitValue(65.2, UNIT_RATE)).toBe("65.2 tokens/s");
    expect(formatUnitValue(3.14, UNIT_CUSTOM)).toBe("3.14 ops");
  });

  it("formats SummaryMetricDelta signs and polarity tones", () => {
    expect(
      formatSummaryDelta({ value: 4.2, unit: UNIT_PCT, polarity: "up-good" }),
    ).toEqual({ text: "+4.2%", direction: "up", tone: "good" });
    expect(
      formatSummaryDelta({ value: -6.5, unit: UNIT_PCT, polarity: "down-good" }),
    ).toEqual({ text: "-6.5%", direction: "down", tone: "good" });
    expect(
      formatSummaryDelta({ value: 2.1, unit: UNIT_PCT, polarity: "down-good" }),
    ).toEqual({ text: "+2.1%", direction: "up", tone: "bad" });
    expect(formatSummaryDelta({ value: 0, unit: UNIT_PCT, polarity: "up-good" })).toEqual(
      { text: "0.0%", direction: "flat", tone: "neutral" },
    );
  });

  it("formats summary scope badges and IANA time zones without DST drift", () => {
    expect(formatSummaryScopeLabel("lifetime")).toBe("全量累计");
    expect(formatSummaryScopeLabel("billing-cycle")).toBe("本周期累计");
    expect(formatTimeZoneLabel("Asia/Shanghai")).toContain("Asia/Shanghai");

    // 2026-12-01 00:30+08:00 is 2026-11-30 in UTC, must resolve to 2026-12-01 in Asia/Shanghai
    const ms = Date.parse("2026-12-01T00:30:00+08:00");
    const sh = getCalendarDayParts(ms, "Asia/Shanghai");
    const utc = getCalendarDayParts(ms, "UTC");
    expect(sh.key).toBe("2026-12-01");
    expect(utc.key).toBe("2026-11-30");

    const label = formatBucketLabel(
      { startMs: ms, endMs: ms + 86_400_000, state: "closed" },
      "day",
      "Asia/Shanghai",
      "detail",
    );
    expect(label).toContain("2026-12-01");
  });
});

describe("analytics/chart-state", () => {
  const dayAxis = makeDayAxis(7);
  const hourAxis: AnalyticsTimeAxis = {
    ...dayAxis,
    id: "axis-hour",
    grain: "hour",
  };

  const singleBreakdown: TimeBreakdownPanel = {
    id: "p1",
    label: "单系列",
    kind: "time-breakdown",
    axisId: "axis-day",
    unit: UNIT_TOKENS,
    defaultChart: "calendar-heatmap",
    series: [{ id: "s1", label: "S1", values: [1, 2, 3, 4, 5, 6, 7] }],
  };

  const multiBreakdown: TimeBreakdownPanel = {
    id: "p2",
    label: "多系列构成",
    kind: "time-breakdown",
    axisId: "axis-day",
    unit: UNIT_TOKENS,
    defaultChart: "bar",
    defaultVisibleSeriesCount: 2,
    series: [
      { id: "a", label: "A", values: [10, 20, null, 0, 5, 10, 15] },
      { id: "b", label: "B", values: [5, 10, 8, 0, 5, 10, 5] },
      { id: "c", label: "C", values: [1, 2, 3, 0, 1, 2, 3] },
    ],
  };

  const multiTrend: TimeTrendPanel = {
    id: "p3",
    label: "延迟趋势",
    kind: "time-trend",
    axisId: "axis-day",
    unit: UNIT_MS,
    defaultChart: "line",
    series: [
      { id: "p50", label: "P50", values: [80, 75, 90, 85, 70, 72, 78] },
      { id: "p95", label: "P95", values: [260, null, 240, 230, 220, 250, 245] },
    ],
  };

  const catBreakdown: CategoryBreakdownPanel = {
    id: "p4",
    label: "模型占比",
    kind: "category-breakdown",
    unit: UNIT_TOKENS,
    defaultChart: "pie",
    items: [
      { id: "m1", label: "M1", value: 80 },
      { id: "m2", label: "M2", value: 20 },
    ],
  };

  const catMetric: CategoryMetricPanel = {
    id: "p5",
    label: "模型延迟",
    kind: "category-metric",
    unit: UNIT_MS,
    defaultChart: "bar",
    items: [{ id: "m1", label: "M1", value: 80 }],
  };

  it("enforces the legal chart switching matrix and auto-downgrades on non-day grain", () => {
    expect(getLegalChartsForPanel(singleBreakdown, dayAxis)).toEqual([
      "bar",
      "line",
      "calendar-heatmap",
    ]);
    expect(getLegalChartsForPanel(multiBreakdown, dayAxis)).toEqual([
      "bar",
      "line",
      "calendar-heatmap",
      "pie",
    ]);
    expect(getLegalChartsForPanel(multiBreakdown, hourAxis)).toEqual([
      "bar",
      "line",
      "pie",
    ]);
    expect(getLegalChartsForPanel(multiTrend, dayAxis)).toEqual([
      "bar",
      "line",
      "calendar-heatmap",
    ]);
    expect(getLegalChartsForPanel(multiTrend, hourAxis)).toEqual(["bar", "line"]);
    expect(getLegalChartsForPanel(catBreakdown, null)).toEqual(["pie", "bar"]);
    expect(getLegalChartsForPanel(catMetric, null)).toEqual(["bar"]);

    // Downgrade calendar-heatmap when moving from day -> hour
    expect(resolveActiveChart(singleBreakdown, hourAxis, "calendar-heatmap")).toBe("bar");
    expect(resolveActiveChart(multiTrend, hourAxis, "calendar-heatmap")).toBe("line");
    // Respect valid remembered chart
    expect(resolveActiveChart(multiBreakdown, hourAxis, "pie")).toBe("pie");
    expect(resolveAllowedCharts(multiBreakdown, dayAxis)).toContain("calendar-heatmap");
  });

  it("manages series visibility keeping >=1 visible, honoring defaultVisibleSeriesCount and stable colors", () => {
    const initial = initVisibleSeries(multiBreakdown);
    expect([...initial]).toEqual(["a", "b"]);

    const afterHideA = toggleSeriesVisibility(initial, "a", ["a", "b", "c"]);
    expect([...afterHideA]).toEqual(["b"]);

    // Cannot hide last visible series
    const afterTryHideLast = toggleSeriesVisibility(afterHideA, "b", ["a", "b", "c"]);
    expect([...afterTryHideLast]).toEqual(["b"]);

    const colors = buildSeriesStyleMap(multiBreakdown.series);
    expect(colors.get("b")?.color).toBe("var(--chart-series-2)");
  });

  it("computes breakdown summaries excluding incomplete buckets and never sums time-trend heatmap", () => {
    const incompleteBucket = computeBreakdownBucketStats(multiBreakdown, dayAxis, 2);
    expect(incompleteBucket.complete).toBe(false);
    expect(incompleteBucket.fullTotal).toBeNull();

    const summary = computeTimeBreakdownSummary(multiBreakdown, dayAxis);
    expect(summary.isPartialSummary).toBe(true);
    expect(summary.label).toBe("已上报合计");
    expect(summary.incompleteCount).toBe(1);
    expect(summary.partialCount).toBe(1);

    // Default bucket selects latest non-zero
    expect(findDefaultBucketIndex(multiBreakdown, dayAxis)).toBe(6);

    // Heatmap values for time-trend must pick ONLY the selected series (never p50 + p95)
    expect(
      extractHeatmapDailyValues(multiTrend, dayAxis, { trendSeriesId: "p95" })[0],
    ).toBe(260);
    expect(
      extractHeatmapDailyValues(multiTrend, dayAxis, { trendSeriesId: "p95" })[1],
    ).toBeNull();
  });
});

describe("analytics/layout", () => {
  it("monotone cubic curve never overshoots below zero baseline and switches to polyline >120 buckets", () => {
    // SVG Y coordinates: baseline (0) is y=200, spike (100) is y=20.
    // Overshooting below 0 in value space means SVG control point y > 200.
    const pts = [
      { x: 0, y: 200 },
      { x: 50, y: 200 },
      { x: 100, y: 20 },
      { x: 150, y: 200 },
      { x: 200, y: 200 },
    ];
    const path = buildMonotoneCubicPath(pts);
    expect(path).toContain("C");
    // Extract every y coordinate from cubic commands and ensure none exceeds 200 or drops below 20
    const pairs = [...path.matchAll(/([0-9.-]+),([0-9.-]+)/g)].map(m => Number(m[2]));
    expect(Math.max(...pairs)).toBeLessThanOrEqual(200);
    expect(Math.min(...pairs)).toBeGreaterThanOrEqual(20);

    // Line series: breaks on null, renders isolated dot, dashed final partial segment
    const output = buildLineSeriesPaths([
      { index: 0, x: 10, y: 100, state: "closed" },
      { index: 1, x: 20, y: null, state: "missing" },
      { index: 2, x: 30, y: 80, state: "closed" },
      { index: 3, x: 40, y: 60, state: "closed" },
      { index: 4, x: 50, y: 50, state: "partial" },
    ]);
    expect(output.isolatedPoints).toHaveLength(1);
    expect(output.isolatedPoints[0]!.index).toBe(0);
    expect(output.solidPaths).toHaveLength(1);
    expect(output.dashedPaths).toHaveLength(1);

    // >120 buckets switches to straight polyline (L commands, no C)
    const densePts = Array.from({ length: 150 }, (_, i) => ({
      index: i,
      x: i * 4,
      y: 100 + Math.sin(i) * 40,
      state: "closed" as const,
    }));
    const denseOut = buildLineSeriesPaths(densePts, 120);
    expect(denseOut.solidPaths[0]).not.toContain("C");
    expect(denseOut.solidPaths[0]).toContain("L");
  });

  it("thins X ticks to 6-10 and hit-tests high-density pointer positions accurately", () => {
    const ticks = selectXAxisTickIndices(1440, 8);
    expect(ticks.length).toBeGreaterThanOrEqual(6);
    expect(ticks.length).toBeLessThanOrEqual(10);
    expect(ticks[0]).toBe(0);
    expect(ticks[ticks.length - 1]).toBe(1439);

    expect(hitTestBucketIndex(56, 56, 650, 1440)).toBe(0);
    expect(hitTestBucketIndex(56 + 325, 56, 650, 1440)).toBe(720);
    expect(hitTestBucketIndex(56 + 650, 56, 650, 1440)).toBe(1439);
  });

  it("handles all-zero pie cleanly (no NaN) and merges >8 tail slices <1% visually into 其他", () => {
    const emptyPie = computePieLayout([
      { id: "a", label: "A", value: 0, color: "#111" },
      { id: "b", label: "B", value: 0, color: "#222" },
    ]);
    expect(emptyPie.isEmpty).toBe(true);
    expect(emptyPie.slices).toEqual([]);
    expect(emptyPie.listItems).toHaveLength(2);

    const manyItems = [
      ...Array.from({ length: 8 }, (_, i) => ({
        id: `top-${i}`,
        label: `Top ${i}`,
        value: 1000 - i * 50,
        color: `var(--chart-series-${i + 1})`,
      })),
      { id: "tail-1", label: "Tail 1", value: 20, color: "var(--chart-series-1)" },
      { id: "tail-2", label: "Tail 2", value: 15, color: "var(--chart-series-2)" },
    ];
    const layout = computePieLayout(manyItems);
    expect(layout.isEmpty).toBe(false);
    expect(layout.slices.some(s => s.isOther && s.label === "其他")).toBe(true);
    expect(layout.slices.every(s => !s.path.includes("NaN"))).toBe(true);
    // List still retains all 10 original items
    expect(layout.listItems).toHaveLength(10);
  });

  it("builds 7-row daily calendar heatmap with P25/P50/P75 quantization and span detection", () => {
    // Quantization resists single extreme outlier
    const values = [0, 10, 20, 30, 40, 50, 60, 70, 80, 100_000];
    const thresholds = computeHeatmapThresholds(values);
    expect(thresholds.mode).toBe("quantile");
    expect(classifyHeatmapLevel(0, thresholds)).toBe(0);
    expect(classifyHeatmapLevel(20, thresholds)).toBe(1);
    expect(classifyHeatmapLevel(50, thresholds)).toBe(2);
    expect(classifyHeatmapLevel(70, thresholds)).toBe(3);
    expect(classifyHeatmapLevel(100_000, thresholds)).toBe(4);
    expect(classifyHeatmapLevel(null, thresholds)).toBeNull();

    // Short span (30d) vs long span (365d) with explicit firstDayOfWeek rotation
    const shortAxis = makeDayAxis(30);
    const shortMatrix = computeCalendarHeatmap(
      shortAxis,
      shortAxis.buckets.map((_, i) => (i === 2 ? null : i * 10)),
      "Asia/Shanghai",
      0, // Sunday start
    );
    expect(shortMatrix.isShortSpan).toBe(true);
    expect(shortMatrix.firstDayOfWeek).toBe(0);
    expect(shortMatrix.weekdayLabels).toEqual([
      "Sun",
      "Mon",
      "Tue",
      "Wed",
      "Thu",
      "Fri",
      "Sat",
    ]);
    expect(shortMatrix.columns.every(col => col.length === 7)).toBe(true);
    expect(shortMatrix.hasMissing).toBe(true);
    expect(shortMatrix.hasPartial).toBe(true);
    // Out-of-range cells complete first/last week columns to full 7 cells
    expect(
      shortMatrix.columns[0]!.some(cell => cell.state === "out-of-range") ||
        shortMatrix.columns[shortMatrix.columns.length - 1]!.some(
          cell => cell.state === "out-of-range",
        ),
    ).toBe(true);

    // Monday start rotation & locale detection
    expect(getRotatedWeekdayLabels(1)).toEqual([
      "Mon",
      "Tue",
      "Wed",
      "Thu",
      "Fri",
      "Sat",
      "Sun",
    ]);
    expect(detectFirstDayOfWeek("en-US")).toBe(0);
    expect(detectFirstDayOfWeek("en-GB")).toBe(1);

    const yearAxis = makeDayAxis(365, "2026-01-01T00:00:00+08:00");
    const yearMatrix = computeCalendarHeatmap(
      yearAxis,
      yearAxis.buckets.map((_, i) => (i % 10 === 0 ? 0 : i * 100)),
      "Asia/Shanghai",
      1,
    );
    expect(yearMatrix.isShortSpan).toBe(false);
    expect(yearMatrix.weekCount).toBeGreaterThanOrEqual(52);
    expect(yearMatrix.columns.every(col => col.length === 7)).toBe(true);
  });
});
