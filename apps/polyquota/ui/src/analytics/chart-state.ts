import type {
  AnalyticsTimeAxis,
  CategoryBreakdownPanel,
  ChartType,
  DataPanel,
  Series,
  TimeBreakdownPanel,
  TimePanel,
  TimeTrendPanel,
} from "./types";

export const CHART_TYPE_LABELS: Record<ChartType, string> = {
  bar: "柱状图",
  line: "折线图",
  pie: "饼图",
  "calendar-heatmap": "日期热力图",
};

const CANONICAL_CHART_ORDER: readonly ChartType[] = [
  "bar",
  "line",
  "calendar-heatmap",
  "pie",
];

/** 按第 3.3 节合法互切矩阵推导该面板在给定时间轴下的完整合法视图集合。 */
export function getLegalChartsForPanel(
  panel: DataPanel,
  axis: AnalyticsTimeAxis | null,
): ChartType[] {
  if (panel.kind === "category-breakdown") {
    return ["pie", "bar"];
  }
  if (panel.kind === "category-metric") {
    return ["bar"];
  }
  if (panel.kind === "time-trend") {
    const charts: ChartType[] = ["bar", "line"];
    if (axis?.grain === "day") charts.push("calendar-heatmap");
    return charts;
  }
  // time-breakdown
  const charts: ChartType[] = ["bar", "line"];
  if (axis?.grain === "day") charts.push("calendar-heatmap");
  if (panel.series.length > 1) charts.push("pie");
  return charts;
}

/** 结合契约声明的 `allowedCharts` 子集与合法互切矩阵，计算最终可切换视图列表。 */
export function resolveAllowedCharts(
  panel: DataPanel,
  axis: AnalyticsTimeAxis | null,
): ChartType[] {
  const legal = getLegalChartsForPanel(panel, axis);
  const declared = panel.kind === "category-metric" ? undefined : panel.allowedCharts;
  if (!declared || declared.length === 0) {
    return legal;
  }
  const legalSet = new Set<ChartType>(legal);
  const filtered = declared.filter(chart => legalSet.has(chart));
  const unique = CANONICAL_CHART_ORDER.filter(chart => filtered.includes(chart));
  return unique.length > 0 ? unique : legal;
}

/**
 * 解析面板当前激活的图表类型：
 * 1. 若用户记忆的图型在当前合法集合内，保持用户选择；
 * 2. 否则使用面板 `defaultChart`（若合法）；
 * 3. 若因窗口从 `day` 切到非日粒度导致 `calendar-heatmap` 失效，
 *    `time-breakdown` 回退到 `bar`，`time-trend` 回退到 `line`。
 */
export function resolveActiveChart(
  panel: DataPanel,
  axis: AnalyticsTimeAxis | null,
  remembered?: ChartType,
): ChartType {
  const allowed = resolveAllowedCharts(panel, axis);
  if (remembered && allowed.includes(remembered)) {
    return remembered;
  }
  if (allowed.includes(panel.defaultChart)) {
    return panel.defaultChart;
  }
  if (panel.kind === "time-breakdown" && allowed.includes("bar")) {
    return "bar";
  }
  if (panel.kind === "time-trend" && allowed.includes("line")) {
    return "line";
  }
  return allowed[0] ?? "bar";
}

export interface SeriesVisualStyle {
  id: string;
  index: number;
  color: string;
  /** 超出 8 色循环时的纹理/点型索引（0 为实心） */
  cycle: number;
}

export function seriesColorVar(index: number): string {
  return `var(--chart-series-${(index % 8) + 1})`;
}

/** 基于稳定系列顺序分配主题变量色板，零值或隐藏系列不改变其余系列配色。 */
export function buildSeriesStyleMap(
  series: readonly { id: string }[],
): Map<string, SeriesVisualStyle> {
  const map = new Map<string, SeriesVisualStyle>();
  for (let i = 0; i < series.length; i += 1) {
    const item = series[i]!;
    map.set(item.id, {
      id: item.id,
      index: i,
      color: seriesColorVar(i),
      cycle: Math.floor(i / 8),
    });
  }
  return map;
}

/** 同系列内部 `segments` 子层的明暗阶配色（基于主色 color-mix 渐变）。 */
export function segmentShadeColor(
  baseColor: string,
  segmentIndex: number,
  totalSegments: number,
): string {
  if (totalSegments <= 1 || segmentIndex === 0) return baseColor;
  const ratio = Math.min(0.68, (segmentIndex / Math.max(1, totalSegments - 1)) * 0.56);
  const basePct = Math.round((1 - ratio) * 100);
  const mixTarget = segmentIndex % 2 === 1 ? "var(--surface)" : "var(--text-primary)";
  return `color-mix(in srgb, ${baseColor} ${basePct}%, ${mixTarget})`;
}

export function initVisibleSeries(
  panel: TimePanel,
  previous?: ReadonlySet<string>,
): Set<string> {
  const allIds = panel.series.map(s => s.id);
  if (previous && previous.size > 0) {
    const preserved = allIds.filter(id => previous.has(id));
    if (preserved.length > 0) return new Set(preserved);
  }
  const limit = panel.defaultVisibleSeriesCount;
  if (limit !== undefined && limit > 0 && allIds.length > limit) {
    return new Set(allIds.slice(0, limit));
  }
  return new Set(allIds);
}

export function toggleSeriesVisibility(
  current: ReadonlySet<string>,
  seriesId: string,
  allSeriesIds: readonly string[],
): Set<string> {
  if (!allSeriesIds.includes(seriesId)) return new Set(current);
  const next = new Set(current);
  if (next.has(seriesId)) {
    // 至少保留 1 项可见
    if (next.size <= 1) return next;
    next.delete(seriesId);
  } else {
    next.add(seriesId);
  }
  return next;
}

export function resetVisibleSeries(panel: TimePanel): Set<string> {
  return initVisibleSeries(panel);
}

export function selectAllSeries(panel: TimePanel): Set<string> {
  return new Set(panel.series.map(s => s.id));
}

export function getVisibleSeries<T extends Series>(
  series: readonly T[],
  visibleIds?: ReadonlySet<string>,
): T[] {
  if (!visibleIds || visibleIds.size === 0) return [...series];
  const filtered = series.filter(item => visibleIds.has(item.id));
  return filtered.length > 0 ? filtered : [...series];
}

export interface BreakdownBucketStats {
  bucketIndex: number;
  state: "closed" | "partial" | "missing";
  /** 桶内全部系列均非 null 且桶非 missing 时为 true */
  complete: boolean;
  /** 全部可见系列的合计（仅在 complete 为 true 时有效，否则 null） */
  visibleTotal: number | null;
  /** 全部系列的合计（仅在 complete 为 true 时有效，否则 null） */
  fullTotal: number | null;
  hasAnyReported: boolean;
}

export function computeBreakdownBucketStats(
  panel: TimeBreakdownPanel,
  axis: AnalyticsTimeAxis,
  bucketIndex: number,
  visibleIds?: ReadonlySet<string>,
): BreakdownBucketStats {
  const bucket = axis.buckets[bucketIndex];
  if (!bucket || bucket.state === "missing") {
    return {
      bucketIndex,
      state: "missing",
      complete: false,
      visibleTotal: null,
      fullTotal: null,
      hasAnyReported: false,
    };
  }

  let complete = panel.series.length > 0;
  let fullTotal = 0;
  let visibleTotal = 0;
  let hasAnyReported = false;
  const visibleSet =
    visibleIds && visibleIds.size > 0 ? visibleIds : new Set(panel.series.map(s => s.id));

  for (const s of panel.series) {
    const val = s.values[bucketIndex] ?? null;
    if (val === null || !Number.isFinite(val)) {
      complete = false;
    } else {
      hasAnyReported = true;
      fullTotal += val;
      if (visibleSet.has(s.id)) visibleTotal += val;
    }
  }

  return {
    bucketIndex,
    state: bucket.state,
    complete,
    visibleTotal: complete ? visibleTotal : null,
    fullTotal: complete ? fullTotal : null,
    hasAnyReported,
  };
}

export interface BreakdownSummary {
  total: number | null;
  completeCount: number;
  missingCount: number;
  partialCount: number;
  incompleteCount: number;
  isPartialSummary: boolean;
  label: string;
  seriesTotals: Map<string, number>;
}

/**
 * 按第 3.2 节汇总 `time-breakdown`：
 * 仅累加全分项齐全且非 missing 的桶；若存在 missing / partial / 缺项桶，
 * 标签标为「已上报合计」并注明缺测/进行中桶数。
 */
export function computeTimeBreakdownSummary(
  panel: TimeBreakdownPanel,
  axis: AnalyticsTimeAxis,
  visibleIds?: ReadonlySet<string>,
): BreakdownSummary {
  const seriesTotals = new Map<string, number>();
  for (const s of panel.series) seriesTotals.set(s.id, 0);

  let total = 0;
  let completeCount = 0;
  let missingCount = 0;
  let partialCount = 0;
  let incompleteCount = 0;

  for (let i = 0; i < axis.buckets.length; i += 1) {
    const bucket = axis.buckets[i]!;
    if (bucket.state === "missing") {
      missingCount += 1;
      continue;
    }
    if (bucket.state === "partial") {
      partialCount += 1;
    }
    const stats = computeBreakdownBucketStats(panel, axis, i, visibleIds);
    if (!stats.complete || stats.visibleTotal === null) {
      incompleteCount += 1;
      continue;
    }
    completeCount += 1;
    total += stats.visibleTotal;
    for (const s of panel.series) {
      const val = s.values[i] ?? 0;
      seriesTotals.set(s.id, (seriesTotals.get(s.id) ?? 0) + val);
    }
  }

  const isPartialSummary = missingCount > 0 || partialCount > 0 || incompleteCount > 0;
  const label =
    completeCount === 0 ? "暂无可汇总数据" : isPartialSummary ? "已上报合计" : "合计";

  return {
    total: completeCount > 0 ? total : null,
    completeCount,
    missingCount,
    partialCount,
    incompleteCount,
    isPartialSummary,
    label,
    seriesTotals,
  };
}

export interface CategorySummary {
  total: number | null;
  reportedCount: number;
  missingCount: number;
  isPartialSummary: boolean;
  label: string;
}

export function computeCategoryBreakdownSummary(
  panel: CategoryBreakdownPanel,
): CategorySummary {
  let total = 0;
  let reportedCount = 0;
  let missingCount = 0;
  for (const item of panel.items) {
    if (item.value === null || !Number.isFinite(item.value)) {
      missingCount += 1;
    } else {
      reportedCount += 1;
      total += item.value;
    }
  }
  const isPartialSummary = missingCount > 0;
  const label =
    reportedCount === 0 ? "暂无可汇总数据" : isPartialSummary ? "已上报合计" : "合计";
  return {
    total: reportedCount > 0 ? total : null,
    reportedCount,
    missingCount,
    isPartialSummary,
    label,
  };
}

/**
 * 默认选中最近一个非零时段，全零时选中最近一个已上报时段。
 */
export function findDefaultBucketIndex(
  panel: TimePanel,
  axis: AnalyticsTimeAxis,
  visibleIds?: ReadonlySet<string>,
): number | null {
  const visible = getVisibleSeries(panel.series, visibleIds);
  let latestReported: number | null = null;
  for (let i = axis.buckets.length - 1; i >= 0; i -= 1) {
    const bucket = axis.buckets[i]!;
    if (bucket.state === "missing") continue;
    let hasReported = false;
    let hasNonZero = false;
    for (const s of visible) {
      const val = s.values[i] ?? null;
      if (val !== null && Number.isFinite(val)) {
        hasReported = true;
        if (val !== 0) hasNonZero = true;
      }
    }
    if (hasNonZero) return i;
    if (hasReported && latestReported === null) latestReported = i;
  }
  return latestReported;
}

/**
 * 为 `calendar-heatmap` 抽取每日单值序列：
 * - `time-breakdown`：全分项齐全的桶取可见系列之和（任一缺项为 null）；
 * - `time-trend`：按所选单一系列 `activeSeriesId` 取值，严禁把不可加系列相加。
 */
export function extractHeatmapDailyValues(
  panel: TimePanel,
  axis: AnalyticsTimeAxis,
  options: { visibleIds?: ReadonlySet<string>; trendSeriesId?: string } = {},
): (number | null)[] {
  if (panel.kind === "time-breakdown") {
    return axis.buckets.map((_, index) => {
      const stats = computeBreakdownBucketStats(panel, axis, index, options.visibleIds);
      return stats.complete ? stats.visibleTotal : null;
    });
  }
  const selectedSeries =
    panel.series.find(s => s.id === options.trendSeriesId) ?? panel.series[0];
  if (!selectedSeries) return axis.buckets.map(() => null);
  return axis.buckets.map((bucket, index) => {
    if (bucket.state === "missing") return null;
    const val = selectedSeries.values[index] ?? null;
    return val !== null && Number.isFinite(val) ? val : null;
  });
}
