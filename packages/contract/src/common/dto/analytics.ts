import { hasC0Control } from "../validation/control-characters.js";
import { exact, fail, object } from "../validation/request.js";

export type Choice = {
  id: string;
  label: string;
};

export const analyticsGrains = ["minute", "hour", "day", "week", "month"] as const;
export type AnalyticsGrain = (typeof analyticsGrains)[number];

export const unitKinds = [
  "tokens",
  "count",
  "credits",
  "currency",
  "duration-ms",
  "duration-sec",
  "days",
  "percent",
  "rate",
  "custom",
] as const;
export type UnitKind = (typeof unitKinds)[number];

export type Unit = {
  id: string;
  kind: UnitKind;
  label: string;
  fractionDigits: number;
  currencyCode?: string;
};

export type AnalyticsWindow = Choice & {
  grain: AnalyticsGrain;
  dimensionIds: string[];
  /** 省略表示作用于整个视角；填写时只作用于对应分区。 */
  sectionId?: string;
  viewIds?: string[];
};

export type Dimension = Choice & {
  options: Choice[];
  /** 默认 true（提供“全部”）；false 表示始终单选一项（如“Credits / 用量”）。 */
  allowAll?: boolean;
  defaultOptionId?: string;
  sectionId?: string;
  viewIds?: string[];
};

export const summaryScopes = ["lifetime", "billing-cycle"] as const;
export type SummaryScope = (typeof summaryScopes)[number];

export const summaryDeltaPolarities = ["up-good", "down-good", "neutral"] as const;
export type SummaryDeltaPolarity = (typeof summaryDeltaPolarities)[number];

export type SummaryMetricDelta = {
  value: number;
  unit: Unit;
  polarity?: SummaryDeltaPolarity;
};

export type SummaryMetric = {
  id: string;
  label: string;
  value: number | null;
  unit: Unit;
  secondaryText?: string;
  delta?: SummaryMetricDelta;
};

export const bucketStates = ["closed", "partial", "missing"] as const;
export type BucketState = (typeof bucketStates)[number];

export type Bucket = {
  startMs: number;
  endMs: number;
  state: BucketState;
};

export type AnalyticsTimeAxis = {
  id: string;
  grain: AnalyticsGrain;
  startMs: number;
  endMs: number;
  buckets: Bucket[];
};

export type SeriesSegment = Choice & {
  values: (number | null)[];
};

export type Series = Choice & {
  values: (number | null)[];
  /**
   * 仅适用于 `time-breakdown`：表达该系列内部可加子构成（如单个模型内的
   * 缓存输入 / 未缓存输入 / 输出）。只允许一层嵌套，禁止递归嵌套。
   */
  segments?: SeriesSegment[];
};

export type PanelAnnotation = Choice & {
  unit: Unit;
  values: (number | null)[];
  /** 整个轴范围内的汇总值（如加权缓存命中率），由适配器按原始分子分母计算。 */
  summaryValue?: number | null;
};

export type CategoryAnnotation = {
  id: string;
  label: string;
  value: number | null;
  unit: Unit;
};

export type CategoryItem = Choice & {
  value: number | null;
  annotations?: CategoryAnnotation[];
};

export const chartTypes = ["bar", "line", "pie", "calendar-heatmap"] as const;
export type ChartType = (typeof chartTypes)[number];

export type TimeBreakdownPanel = Choice & {
  kind: "time-breakdown";
  axisId: string;
  unit: Unit;
  defaultChart: ChartType;
  allowedCharts?: ChartType[];
  defaultVisibleSeriesCount?: number;
  series: Series[];
  annotations?: PanelAnnotation[];
};

export type TimeTrendPanel = Choice & {
  kind: "time-trend";
  axisId: string;
  unit: Unit;
  defaultChart: Exclude<ChartType, "pie">;
  allowedCharts?: Exclude<ChartType, "pie">[];
  defaultVisibleSeriesCount?: number;
  series: Series[];
  annotations?: PanelAnnotation[];
};

export type CategoryBreakdownPanel = Choice & {
  kind: "category-breakdown";
  unit: Unit;
  defaultChart: "pie" | "bar";
  allowedCharts?: ("pie" | "bar")[];
  items: CategoryItem[];
};

export type CategoryMetricPanel = Choice & {
  kind: "category-metric";
  unit: Unit;
  defaultChart: "bar";
  items: CategoryItem[];
};

export type EmptyPanel = Choice & {
  kind: "empty";
  unit?: Unit;
  reason: "no-data" | "not-reported";
};

export type UnavailablePanel = Choice & {
  kind: "unavailable";
  unit?: Unit;
  message: string;
};

export type Panel =
  | TimeBreakdownPanel
  | TimeTrendPanel
  | CategoryBreakdownPanel
  | CategoryMetricPanel
  | EmptyPanel
  | UnavailablePanel;

export const analyticsSectionLayouts = ["tabs", "stack", "grid"] as const;
export type AnalyticsSectionLayout = (typeof analyticsSectionLayouts)[number];

export type AnalyticsSection = {
  id: string;
  title?: string;
  layout: AnalyticsSectionLayout;
  summaries?: SummaryMetric[];
  panels: Panel[];
};

export type AnalyticsData = {
  /** 顶层汇总 KPI 的统计口径：仅允许全量累计或当前订阅周期累计；提供 `summaries` 时必填。 */
  summaryScope?: SummaryScope;
  summaries?: SummaryMetric[];
  axes: AnalyticsTimeAxis[];
  sections: AnalyticsSection[];
};

export type AnalyticsFilterSelection = {
  dimensionId: string;
  optionId: string;
};

export type AnalyticsSelection = {
  viewId?: string;
  windowId: string;
  sectionWindowIds?: Record<string, string>;
  filters: AnalyticsFilterSelection[];
};

export const ANALYTICS_ID_PATTERN = /^[a-zA-Z0-9._:-]{1,64}$/;
export const ANALYTICS_SEGMENT_SUM_EPSILON = 1e-6;

export const ANALYTICS_LIMITS = {
  maxViews: 8,
  maxSummaries: 12,
  maxSections: 8,
  maxPanels: 16,
  maxAxes: 8,
  maxSeriesPerPanel: 24,
  maxSegmentsPerSeries: 8,
  maxAnnotationsPerPanel: 8,
  maxItemsPerCategoryPanel: 24,
  maxOptionsPerDimension: 256,
  maxFilters: 32,
  maxTextLength: 512,
  maxBucketsByGrain: {
    minute: 1500,
    hour: 1000,
    day: 400,
    week: 160,
    month: 60,
  },
} as const satisfies {
  maxViews: number;
  maxSummaries: number;
  maxSections: number;
  maxPanels: number;
  maxAxes: number;
  maxSeriesPerPanel: number;
  maxSegmentsPerSeries: number;
  maxAnnotationsPerPanel: number;
  maxItemsPerCategoryPanel: number;
  maxOptionsPerDimension: number;
  maxFilters: number;
  maxTextLength: number;
  maxBucketsByGrain: Record<AnalyticsGrain, number>;
};

export interface AnalyticsValidationIssue {
  path: string;
  message: string;
}

const protoKeys = new Set(["__proto__", "prototype", "constructor"]);
const currencyCodePattern = /^[A-Z]{3}$/;
const integerUnitKinds = new Set<UnitKind>(["tokens", "count", "days"]);

export function isAnalyticsSafeId(value: unknown): value is string {
  return (
    typeof value === "string" && ANALYTICS_ID_PATTERN.test(value) && !protoKeys.has(value)
  );
}

export function isValidAnalyticsText(
  value: unknown,
  allowEmpty = false,
): value is string {
  if (typeof value !== "string") return false;
  if (value.length > ANALYTICS_LIMITS.maxTextLength) return false;
  if (hasC0Control(value)) return false;
  return allowEmpty ? true : value.trim().length > 0;
}

export function isValidIanaTimeZone(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.length > 128 ||
    hasC0Control(value)
  ) {
    return false;
  }
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export function isAnalyticsGrain(value: unknown): value is AnalyticsGrain {
  return (
    typeof value === "string" && (analyticsGrains as readonly string[]).includes(value)
  );
}

export function isUnitKind(value: unknown): value is UnitKind {
  return typeof value === "string" && (unitKinds as readonly string[]).includes(value);
}

export function isSummaryScope(value: unknown): value is SummaryScope {
  return (
    typeof value === "string" && (summaryScopes as readonly string[]).includes(value)
  );
}

export function isChartType(value: unknown): value is ChartType {
  return typeof value === "string" && (chartTypes as readonly string[]).includes(value);
}

export function isValidAnalyticsNumber(
  value: unknown,
  unitKind: UnitKind,
  options?: { nonNegative?: boolean; allowNegativeInteger?: boolean },
): value is number | null {
  if (value === null) return true;
  if (typeof value !== "number" || !Number.isFinite(value)) return false;
  if (integerUnitKinds.has(unitKind)) {
    if (!Number.isSafeInteger(value)) return false;
    if (!options?.allowNegativeInteger && value < 0) return false;
  }
  if (options?.nonNegative && value < 0) return false;
  return true;
}

export function getLegalChartTypes(
  panel: Pick<Panel, "kind"> & { series?: readonly Series[] },
  axisGrain?: AnalyticsGrain,
): ChartType[] {
  switch (panel.kind) {
    case "time-breakdown": {
      const charts: ChartType[] = ["bar", "line"];
      if (axisGrain === "day") charts.push("calendar-heatmap");
      if ((panel.series?.length ?? 0) > 1) charts.push("pie");
      return charts;
    }
    case "time-trend": {
      const charts: ChartType[] = ["line", "bar"];
      if (axisGrain === "day") charts.push("calendar-heatmap");
      return charts;
    }
    case "category-breakdown":
      return ["pie", "bar"];
    case "category-metric":
      return ["bar"];
    case "empty":
    case "unavailable":
      return [];
  }
}

export function resolveAllowedCharts(
  panel: Panel,
  axisGrain?: AnalyticsGrain,
): ChartType[] {
  const legal = getLegalChartTypes(panel, axisGrain);
  if (
    panel.kind === "empty" ||
    panel.kind === "unavailable" ||
    panel.kind === "category-metric"
  ) {
    return legal;
  }
  if (!panel.allowedCharts) return legal;
  return panel.allowedCharts.filter(chart => legal.includes(chart));
}

export function validateUnit(unit: unknown, path = "unit"): AnalyticsValidationIssue[] {
  const issues: AnalyticsValidationIssue[] = [];
  if (!unit || typeof unit !== "object" || Array.isArray(unit)) {
    return [{ path, message: "Unit must be an object" }];
  }
  const record = unit as Record<string, unknown>;
  if (!isAnalyticsSafeId(record.id)) {
    issues.push({ path: `${path}.id`, message: "Invalid unit id" });
  }
  if (!isUnitKind(record.kind)) {
    issues.push({ path: `${path}.kind`, message: "Invalid unit kind" });
  }
  if (!isValidAnalyticsText(record.label)) {
    issues.push({ path: `${path}.label`, message: "Invalid unit label" });
  }
  if (
    typeof record.fractionDigits !== "number" ||
    !Number.isInteger(record.fractionDigits) ||
    record.fractionDigits < 0 ||
    record.fractionDigits > 6
  ) {
    issues.push({
      path: `${path}.fractionDigits`,
      message: "fractionDigits must be an integer between 0 and 6",
    });
  }
  if (record.kind === "currency") {
    if (
      typeof record.currencyCode !== "string" ||
      !currencyCodePattern.test(record.currencyCode)
    ) {
      issues.push({
        path: `${path}.currencyCode`,
        message: "Currency unit requires a 3-letter ISO currencyCode",
      });
    }
  } else if (
    record.currencyCode !== undefined &&
    (typeof record.currencyCode !== "string" ||
      !currencyCodePattern.test(record.currencyCode))
  ) {
    issues.push({
      path: `${path}.currencyCode`,
      message: "Invalid currencyCode",
    });
  }
  return issues;
}

export function validateChoiceList(
  choices: unknown,
  path: string,
  maxLength: number,
): AnalyticsValidationIssue[] {
  const issues: AnalyticsValidationIssue[] = [];
  if (!Array.isArray(choices)) {
    return [{ path, message: "Expected an array of choices" }];
  }
  if (choices.length > maxLength) {
    issues.push({ path, message: `Exceeds maximum length of ${maxLength}` });
  }
  const seenIds = new Set<string>();
  for (let i = 0; i < choices.length; i++) {
    const item = choices[i];
    const itemPath = `${path}[${i}]`;
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      issues.push({ path: itemPath, message: "Choice must be an object" });
      continue;
    }
    const record = item as Record<string, unknown>;
    if (!isAnalyticsSafeId(record.id)) {
      issues.push({ path: `${itemPath}.id`, message: "Invalid choice id" });
    } else if (seenIds.has(record.id)) {
      issues.push({ path: `${itemPath}.id`, message: `Duplicate id "${record.id}"` });
    } else {
      seenIds.add(record.id);
    }
    if (!isValidAnalyticsText(record.label)) {
      issues.push({ path: `${itemPath}.label`, message: "Invalid choice label" });
    }
  }
  return issues;
}

export function validateSummaryMetrics(
  summaries: unknown,
  path = "summaries",
): AnalyticsValidationIssue[] {
  const issues: AnalyticsValidationIssue[] = [];
  if (!Array.isArray(summaries)) {
    return [{ path, message: "Summaries must be an array" }];
  }
  if (summaries.length > ANALYTICS_LIMITS.maxSummaries) {
    issues.push({
      path,
      message: `Summaries exceed maximum count of ${ANALYTICS_LIMITS.maxSummaries}`,
    });
  }
  const seenIds = new Set<string>();
  for (let i = 0; i < summaries.length; i++) {
    const item = summaries[i];
    const itemPath = `${path}[${i}]`;
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      issues.push({ path: itemPath, message: "Summary metric must be an object" });
      continue;
    }
    const record = item as Record<string, unknown>;
    if (!isAnalyticsSafeId(record.id)) {
      issues.push({ path: `${itemPath}.id`, message: "Invalid summary id" });
    } else if (seenIds.has(record.id)) {
      issues.push({
        path: `${itemPath}.id`,
        message: `Duplicate summary id "${record.id}"`,
      });
    } else {
      seenIds.add(record.id);
    }
    if (!isValidAnalyticsText(record.label)) {
      issues.push({ path: `${itemPath}.label`, message: "Invalid summary label" });
    }
    const unitIssues = validateUnit(record.unit, `${itemPath}.unit`);
    issues.push(...unitIssues);
    const unitKind =
      unitIssues.length === 0 ? (record.unit as Unit).kind : ("custom" as UnitKind);
    if (!isValidAnalyticsNumber(record.value, unitKind)) {
      issues.push({ path: `${itemPath}.value`, message: "Invalid summary metric value" });
    }
    if (
      record.secondaryText !== undefined &&
      !isValidAnalyticsText(record.secondaryText, true)
    ) {
      issues.push({
        path: `${itemPath}.secondaryText`,
        message: "Invalid secondaryText",
      });
    }
    if (record.delta !== undefined) {
      if (
        !record.delta ||
        typeof record.delta !== "object" ||
        Array.isArray(record.delta)
      ) {
        issues.push({ path: `${itemPath}.delta`, message: "Delta must be an object" });
      } else {
        const delta = record.delta as Record<string, unknown>;
        const deltaUnitIssues = validateUnit(delta.unit, `${itemPath}.delta.unit`);
        issues.push(...deltaUnitIssues);
        const deltaKind =
          deltaUnitIssues.length === 0
            ? (delta.unit as Unit).kind
            : ("custom" as UnitKind);
        if (
          delta.value === null ||
          !isValidAnalyticsNumber(delta.value, deltaKind, { allowNegativeInteger: true })
        ) {
          issues.push({
            path: `${itemPath}.delta.value`,
            message: "Invalid summary delta value",
          });
        }
        if (
          delta.polarity !== undefined &&
          (typeof delta.polarity !== "string" ||
            !(summaryDeltaPolarities as readonly string[]).includes(delta.polarity))
        ) {
          issues.push({
            path: `${itemPath}.delta.polarity`,
            message: "Invalid summary delta polarity",
          });
        }
      }
    }
  }
  return issues;
}

export function validateAnalyticsTimeAxis(
  axis: unknown,
  path = "axis",
): AnalyticsValidationIssue[] {
  const issues: AnalyticsValidationIssue[] = [];
  if (!axis || typeof axis !== "object" || Array.isArray(axis)) {
    return [{ path, message: "Time axis must be an object" }];
  }
  const record = axis as Record<string, unknown>;
  if (!isAnalyticsSafeId(record.id)) {
    issues.push({ path: `${path}.id`, message: "Invalid axis id" });
  }
  if (!isAnalyticsGrain(record.grain)) {
    issues.push({ path: `${path}.grain`, message: "Invalid axis grain" });
  }
  const validStart =
    typeof record.startMs === "number" && Number.isFinite(record.startMs);
  const validEnd = typeof record.endMs === "number" && Number.isFinite(record.endMs);
  if (!validStart) {
    issues.push({ path: `${path}.startMs`, message: "startMs must be a finite number" });
  }
  if (!validEnd) {
    issues.push({ path: `${path}.endMs`, message: "endMs must be a finite number" });
  }
  if (validStart && validEnd && (record.startMs as number) >= (record.endMs as number)) {
    issues.push({ path, message: "Axis startMs must be less than endMs" });
  }
  if (!Array.isArray(record.buckets)) {
    issues.push({ path: `${path}.buckets`, message: "buckets must be an array" });
    return issues;
  }
  if (isAnalyticsGrain(record.grain)) {
    const cap = ANALYTICS_LIMITS.maxBucketsByGrain[record.grain];
    if (record.buckets.length > cap) {
      issues.push({
        path: `${path}.buckets`,
        message: `Bucket count ${record.buckets.length} exceeds cap ${cap} for grain "${record.grain}"`,
      });
    }
  }
  let prevStartMs: number | null = null;
  let prevEndMs: number | null = null;
  for (let i = 0; i < record.buckets.length; i++) {
    const bucket = record.buckets[i];
    const bucketPath = `${path}.buckets[${i}]`;
    if (!bucket || typeof bucket !== "object" || Array.isArray(bucket)) {
      issues.push({ path: bucketPath, message: "Bucket must be an object" });
      continue;
    }
    const b = bucket as Record<string, unknown>;
    const bStartValid = typeof b.startMs === "number" && Number.isFinite(b.startMs);
    const bEndValid = typeof b.endMs === "number" && Number.isFinite(b.endMs);
    if (!bStartValid || !bEndValid || (b.startMs as number) >= (b.endMs as number)) {
      issues.push({
        path: bucketPath,
        message: "Bucket must have finite startMs < endMs",
      });
    } else {
      const bStart = b.startMs as number;
      const bEnd = b.endMs as number;
      if (validStart && bStart < (record.startMs as number)) {
        issues.push({
          path: bucketPath,
          message: "Bucket startMs precedes axis startMs",
        });
      }
      if (validEnd && bEnd > (record.endMs as number)) {
        issues.push({
          path: bucketPath,
          message: "Bucket endMs exceeds axis endMs",
        });
      }
      if (prevStartMs !== null && prevEndMs !== null) {
        if (bStart <= prevStartMs || bStart < prevEndMs) {
          issues.push({
            path: bucketPath,
            message: "Buckets must be strictly increasing and non-overlapping",
          });
        }
      }
      prevStartMs = bStart;
      prevEndMs = bEnd;
    }
    if (
      typeof b.state !== "string" ||
      !(bucketStates as readonly string[]).includes(b.state)
    ) {
      issues.push({ path: `${bucketPath}.state`, message: "Invalid bucket state" });
    }
  }
  return issues;
}

export function validatePanelChartConfig(
  panel: Panel,
  axisGrain?: AnalyticsGrain,
  path = "panel",
): AnalyticsValidationIssue[] {
  const issues: AnalyticsValidationIssue[] = [];
  if (panel.kind === "empty" || panel.kind === "unavailable") {
    return issues;
  }
  const legal = getLegalChartTypes(panel, axisGrain);
  if (!isChartType(panel.defaultChart) || !legal.includes(panel.defaultChart)) {
    issues.push({
      path: `${path}.defaultChart`,
      message: `Chart "${String(panel.defaultChart)}" is not legal for ${panel.kind}${axisGrain ? ` (${axisGrain})` : ""}`,
    });
  }
  if (panel.kind === "category-metric") {
    if (
      "allowedCharts" in panel &&
      (panel as { allowedCharts?: unknown }).allowedCharts !== undefined
    ) {
      issues.push({
        path: `${path}.allowedCharts`,
        message: "category-metric only supports bar and does not accept allowedCharts",
      });
    }
    return issues;
  }
  if (panel.allowedCharts !== undefined) {
    if (!Array.isArray(panel.allowedCharts) || panel.allowedCharts.length === 0) {
      issues.push({
        path: `${path}.allowedCharts`,
        message: "allowedCharts must be a non-empty array when provided",
      });
      return issues;
    }
    const seen = new Set<ChartType>();
    for (let i = 0; i < panel.allowedCharts.length; i++) {
      const chart = panel.allowedCharts[i];
      if (!isChartType(chart) || !legal.includes(chart)) {
        issues.push({
          path: `${path}.allowedCharts[${i}]`,
          message: `Chart "${String(chart)}" is not legal for ${panel.kind}${axisGrain ? ` (${axisGrain})` : ""}`,
        });
      } else if (seen.has(chart)) {
        issues.push({
          path: `${path}.allowedCharts[${i}]`,
          message: `Duplicate chart "${chart}" in allowedCharts`,
        });
      } else {
        seen.add(chart);
      }
    }
    if (isChartType(panel.defaultChart) && !seen.has(panel.defaultChart)) {
      issues.push({
        path: `${path}.defaultChart`,
        message: "defaultChart must be included in allowedCharts",
      });
    }
    if (panel.kind === "time-breakdown" || panel.kind === "time-trend") {
      if (!seen.has("bar") || !seen.has("line")) {
        issues.push({
          path: `${path}.allowedCharts`,
          message: "Time panels must include both bar and line in allowedCharts",
        });
      }
      if (seen.has("calendar-heatmap") && axisGrain !== "day") {
        issues.push({
          path: `${path}.allowedCharts`,
          message: "calendar-heatmap is only allowed on day-grain axes",
        });
      }
    } else if (panel.kind === "category-breakdown") {
      if (!seen.has("pie") || !seen.has("bar")) {
        issues.push({
          path: `${path}.allowedCharts`,
          message: "category-breakdown must include both pie and bar in allowedCharts",
        });
      }
    }
  }
  return issues;
}

export function validateAnalyticsPanel(
  panel: unknown,
  axesById: ReadonlyMap<string, AnalyticsTimeAxis>,
  path = "panel",
): AnalyticsValidationIssue[] {
  const issues: AnalyticsValidationIssue[] = [];
  if (!panel || typeof panel !== "object" || Array.isArray(panel)) {
    return [{ path, message: "Panel must be an object" }];
  }
  const record = panel as Record<string, unknown>;
  if (!isAnalyticsSafeId(record.id)) {
    issues.push({ path: `${path}.id`, message: "Invalid panel id" });
  }
  if (!isValidAnalyticsText(record.label)) {
    issues.push({ path: `${path}.label`, message: "Invalid panel label" });
  }
  const kind = record.kind;
  if (kind === "empty") {
    if (record.reason !== "no-data" && record.reason !== "not-reported") {
      issues.push({ path: `${path}.reason`, message: "Invalid empty panel reason" });
    }
    if (record.unit !== undefined) {
      issues.push(...validateUnit(record.unit, `${path}.unit`));
    }
    return issues;
  }
  if (kind === "unavailable") {
    if (!isValidAnalyticsText(record.message)) {
      issues.push({
        path: `${path}.message`,
        message: "Unavailable panel requires a non-empty plain-text message",
      });
    }
    if (record.unit !== undefined) {
      issues.push(...validateUnit(record.unit, `${path}.unit`));
    }
    return issues;
  }
  if (kind === "time-breakdown" || kind === "time-trend") {
    const unitIssues = validateUnit(record.unit, `${path}.unit`);
    issues.push(...unitIssues);
    const unitKind =
      unitIssues.length === 0 ? (record.unit as Unit).kind : ("custom" as UnitKind);
    const axisId = record.axisId;
    const axis = typeof axisId === "string" ? axesById.get(axisId) : undefined;
    if (!isAnalyticsSafeId(axisId) || !axis) {
      issues.push({
        path: `${path}.axisId`,
        message: `Panel references unknown axis "${String(axisId)}"`,
      });
    }
    if (record.defaultVisibleSeriesCount !== undefined) {
      if (
        typeof record.defaultVisibleSeriesCount !== "number" ||
        !Number.isSafeInteger(record.defaultVisibleSeriesCount) ||
        record.defaultVisibleSeriesCount < 1
      ) {
        issues.push({
          path: `${path}.defaultVisibleSeriesCount`,
          message: "defaultVisibleSeriesCount must be a positive integer",
        });
      }
    }
    if (!Array.isArray(record.series)) {
      issues.push({ path: `${path}.series`, message: "series must be an array" });
    } else {
      if (record.series.length > ANALYTICS_LIMITS.maxSeriesPerPanel) {
        issues.push({
          path: `${path}.series`,
          message: `Series count exceeds cap ${ANALYTICS_LIMITS.maxSeriesPerPanel}`,
        });
      }
      const seenSeriesIds = new Set<string>();
      const nonNegative = kind === "time-breakdown";
      for (let sIdx = 0; sIdx < record.series.length; sIdx++) {
        const s = record.series[sIdx];
        const sPath = `${path}.series[${sIdx}]`;
        if (!s || typeof s !== "object" || Array.isArray(s)) {
          issues.push({ path: sPath, message: "Series must be an object" });
          continue;
        }
        const sr = s as Record<string, unknown>;
        if (!isAnalyticsSafeId(sr.id)) {
          issues.push({ path: `${sPath}.id`, message: "Invalid series id" });
        } else if (seenSeriesIds.has(sr.id)) {
          issues.push({
            path: `${sPath}.id`,
            message: `Duplicate series id "${sr.id}"`,
          });
        } else {
          seenSeriesIds.add(sr.id);
        }
        if (!isValidAnalyticsText(sr.label)) {
          issues.push({ path: `${sPath}.label`, message: "Invalid series label" });
        }
        if (!Array.isArray(sr.values)) {
          issues.push({
            path: `${sPath}.values`,
            message: "Series values must be an array",
          });
        } else {
          if (axis && sr.values.length !== axis.buckets.length) {
            issues.push({
              path: `${sPath}.values`,
              message: `Series values length ${sr.values.length} does not match axis bucket count ${axis.buckets.length}`,
            });
          }
          for (let bIdx = 0; bIdx < sr.values.length; bIdx++) {
            const v = sr.values[bIdx];
            if (
              axis &&
              bIdx < axis.buckets.length &&
              axis.buckets[bIdx]?.state === "missing"
            ) {
              if (v !== null) {
                issues.push({
                  path: `${sPath}.values[${bIdx}]`,
                  message: "Missing bucket must have null value",
                });
              }
            } else if (!isValidAnalyticsNumber(v, unitKind, { nonNegative })) {
              issues.push({
                path: `${sPath}.values[${bIdx}]`,
                message: "Invalid series value",
              });
            }
          }
        }
        if (sr.segments !== undefined) {
          if (kind !== "time-breakdown") {
            issues.push({
              path: `${sPath}.segments`,
              message: "segments are only allowed on time-breakdown panels",
            });
          } else if (!Array.isArray(sr.segments)) {
            issues.push({
              path: `${sPath}.segments`,
              message: "segments must be an array",
            });
          } else {
            if (sr.segments.length > ANALYTICS_LIMITS.maxSegmentsPerSeries) {
              issues.push({
                path: `${sPath}.segments`,
                message: `Segments exceed cap ${ANALYTICS_LIMITS.maxSegmentsPerSeries}`,
              });
            }
            const seenSegIds = new Set<string>();
            const validSegments: SeriesSegment[] = [];
            for (let gIdx = 0; gIdx < sr.segments.length; gIdx++) {
              const seg = sr.segments[gIdx];
              const gPath = `${sPath}.segments[${gIdx}]`;
              if (!seg || typeof seg !== "object" || Array.isArray(seg)) {
                issues.push({ path: gPath, message: "Segment must be an object" });
                continue;
              }
              const gr = seg as Record<string, unknown>;
              if ("segments" in gr && gr.segments !== undefined) {
                issues.push({
                  path: `${gPath}.segments`,
                  message: "Nested segments are forbidden (max depth 1)",
                });
              }
              if (!isAnalyticsSafeId(gr.id)) {
                issues.push({ path: `${gPath}.id`, message: "Invalid segment id" });
              } else if (seenSegIds.has(gr.id)) {
                issues.push({
                  path: `${gPath}.id`,
                  message: `Duplicate segment id "${gr.id}"`,
                });
              } else {
                seenSegIds.add(gr.id);
              }
              if (!isValidAnalyticsText(gr.label)) {
                issues.push({ path: `${gPath}.label`, message: "Invalid segment label" });
              }
              if (!Array.isArray(gr.values)) {
                issues.push({
                  path: `${gPath}.values`,
                  message: "Segment values must be an array",
                });
              } else {
                if (axis && gr.values.length !== axis.buckets.length) {
                  issues.push({
                    path: `${gPath}.values`,
                    message: `Segment values length ${gr.values.length} does not match axis bucket count ${axis.buckets.length}`,
                  });
                }
                let segValuesValid = true;
                for (let bIdx = 0; bIdx < gr.values.length; bIdx++) {
                  const v = gr.values[bIdx];
                  if (
                    axis &&
                    bIdx < axis.buckets.length &&
                    axis.buckets[bIdx]?.state === "missing"
                  ) {
                    if (v !== null) {
                      segValuesValid = false;
                      issues.push({
                        path: `${gPath}.values[${bIdx}]`,
                        message: "Missing bucket must have null segment value",
                      });
                    }
                  } else if (
                    !isValidAnalyticsNumber(v, unitKind, { nonNegative: true })
                  ) {
                    segValuesValid = false;
                    issues.push({
                      path: `${gPath}.values[${bIdx}]`,
                      message: "Invalid segment value",
                    });
                  }
                }
                if (segValuesValid) {
                  validSegments.push(seg as SeriesSegment);
                }
              }
            }
            // Verify segment sum matches series value per bucket
            if (
              Array.isArray(sr.values) &&
              sr.segments.length > 0 &&
              validSegments.length === sr.segments.length
            ) {
              const bucketCount = sr.values.length;
              for (let bIdx = 0; bIdx < bucketCount; bIdx++) {
                const parentVal = sr.values[bIdx];
                if (parentVal !== null && typeof parentVal !== "number") continue;
                let hasNonNullSeg = false;
                let sum = 0;
                for (const seg of validSegments) {
                  if (bIdx >= seg.values.length) {
                    hasNonNullSeg = false;
                    break;
                  }
                  const sv = seg.values[bIdx];
                  if (typeof sv === "number") {
                    hasNonNullSeg = true;
                    sum += sv;
                  }
                }
                if (parentVal === null) {
                  if (hasNonNullSeg) {
                    issues.push({
                      path: `${sPath}.segments`,
                      message: `Bucket ${bIdx} has non-null segment values while series value is null`,
                    });
                  }
                } else if (!hasNonNullSeg) {
                  issues.push({
                    path: `${sPath}.segments`,
                    message: `Bucket ${bIdx} has non-null series value while all segment values are null`,
                  });
                } else if (Math.abs(sum - parentVal) > ANALYTICS_SEGMENT_SUM_EPSILON) {
                  issues.push({
                    path: `${sPath}.segments`,
                    message: `Bucket ${bIdx} segment sum ${sum} does not match series value ${parentVal}`,
                  });
                }
              }
            }
          }
        }
      }
    }
    if (record.annotations !== undefined) {
      if (!Array.isArray(record.annotations)) {
        issues.push({
          path: `${path}.annotations`,
          message: "annotations must be an array",
        });
      } else {
        if (record.annotations.length > ANALYTICS_LIMITS.maxAnnotationsPerPanel) {
          issues.push({
            path: `${path}.annotations`,
            message: `Annotations exceed cap ${ANALYTICS_LIMITS.maxAnnotationsPerPanel}`,
          });
        }
        const seenAnnIds = new Set<string>();
        for (let aIdx = 0; aIdx < record.annotations.length; aIdx++) {
          const ann = record.annotations[aIdx];
          const aPath = `${path}.annotations[${aIdx}]`;
          if (!ann || typeof ann !== "object" || Array.isArray(ann)) {
            issues.push({ path: aPath, message: "Annotation must be an object" });
            continue;
          }
          const ar = ann as Record<string, unknown>;
          if (!isAnalyticsSafeId(ar.id)) {
            issues.push({ path: `${aPath}.id`, message: "Invalid annotation id" });
          } else if (seenAnnIds.has(ar.id)) {
            issues.push({
              path: `${aPath}.id`,
              message: `Duplicate annotation id "${ar.id}"`,
            });
          } else {
            seenAnnIds.add(ar.id);
          }
          if (!isValidAnalyticsText(ar.label)) {
            issues.push({ path: `${aPath}.label`, message: "Invalid annotation label" });
          }
          const annUnitIssues = validateUnit(ar.unit, `${aPath}.unit`);
          issues.push(...annUnitIssues);
          const annKind =
            annUnitIssues.length === 0 ? (ar.unit as Unit).kind : ("custom" as UnitKind);
          if (!Array.isArray(ar.values)) {
            issues.push({
              path: `${aPath}.values`,
              message: "Annotation values must be an array",
            });
          } else {
            if (axis && ar.values.length !== axis.buckets.length) {
              issues.push({
                path: `${aPath}.values`,
                message: `Annotation values length ${ar.values.length} does not match axis bucket count ${axis.buckets.length}`,
              });
            }
            for (let bIdx = 0; bIdx < ar.values.length; bIdx++) {
              const v = ar.values[bIdx];
              if (
                axis &&
                bIdx < axis.buckets.length &&
                axis.buckets[bIdx]?.state === "missing"
              ) {
                if (v !== null) {
                  issues.push({
                    path: `${aPath}.values[${bIdx}]`,
                    message: "Missing bucket must have null annotation value",
                  });
                }
              } else if (!isValidAnalyticsNumber(v, annKind)) {
                issues.push({
                  path: `${aPath}.values[${bIdx}]`,
                  message: "Invalid annotation value",
                });
              }
            }
          }
          if (
            ar.summaryValue !== undefined &&
            !isValidAnalyticsNumber(ar.summaryValue, annKind)
          ) {
            issues.push({
              path: `${aPath}.summaryValue`,
              message: "Invalid annotation summaryValue",
            });
          }
        }
      }
    }
    if (axis) {
      issues.push(...validatePanelChartConfig(panel as Panel, axis.grain, path));
    }
    return issues;
  }
  if (kind === "category-breakdown" || kind === "category-metric") {
    const unitIssues = validateUnit(record.unit, `${path}.unit`);
    issues.push(...unitIssues);
    const unitKind =
      unitIssues.length === 0 ? (record.unit as Unit).kind : ("custom" as UnitKind);
    const nonNegative = kind === "category-breakdown";
    if (!Array.isArray(record.items)) {
      issues.push({ path: `${path}.items`, message: "items must be an array" });
    } else {
      if (record.items.length > ANALYTICS_LIMITS.maxItemsPerCategoryPanel) {
        issues.push({
          path: `${path}.items`,
          message: `Category items exceed cap ${ANALYTICS_LIMITS.maxItemsPerCategoryPanel}`,
        });
      }
      const seenItemIds = new Set<string>();
      for (let i = 0; i < record.items.length; i++) {
        const item = record.items[i];
        const iPath = `${path}.items[${i}]`;
        if (!item || typeof item !== "object" || Array.isArray(item)) {
          issues.push({ path: iPath, message: "Category item must be an object" });
          continue;
        }
        const ir = item as Record<string, unknown>;
        if (!isAnalyticsSafeId(ir.id)) {
          issues.push({ path: `${iPath}.id`, message: "Invalid item id" });
        } else if (seenItemIds.has(ir.id)) {
          issues.push({
            path: `${iPath}.id`,
            message: `Duplicate item id "${ir.id}"`,
          });
        } else {
          seenItemIds.add(ir.id);
        }
        if (!isValidAnalyticsText(ir.label)) {
          issues.push({ path: `${iPath}.label`, message: "Invalid item label" });
        }
        if (!isValidAnalyticsNumber(ir.value, unitKind, { nonNegative })) {
          issues.push({ path: `${iPath}.value`, message: "Invalid category item value" });
        }
        if (ir.annotations !== undefined) {
          if (!Array.isArray(ir.annotations)) {
            issues.push({
              path: `${iPath}.annotations`,
              message: "Item annotations must be an array",
            });
          } else {
            if (ir.annotations.length > ANALYTICS_LIMITS.maxAnnotationsPerPanel) {
              issues.push({
                path: `${iPath}.annotations`,
                message: `Item annotations exceed cap ${ANALYTICS_LIMITS.maxAnnotationsPerPanel}`,
              });
            }
            const seenAnnIds = new Set<string>();
            for (let aIdx = 0; aIdx < ir.annotations.length; aIdx++) {
              const ann = ir.annotations[aIdx];
              const aPath = `${iPath}.annotations[${aIdx}]`;
              if (!ann || typeof ann !== "object" || Array.isArray(ann)) {
                issues.push({ path: aPath, message: "Annotation must be an object" });
                continue;
              }
              const ar = ann as Record<string, unknown>;
              if (!isAnalyticsSafeId(ar.id)) {
                issues.push({ path: `${aPath}.id`, message: "Invalid annotation id" });
              } else if (seenAnnIds.has(ar.id)) {
                issues.push({
                  path: `${aPath}.id`,
                  message: `Duplicate annotation id "${ar.id}"`,
                });
              } else {
                seenAnnIds.add(ar.id);
              }
              if (!isValidAnalyticsText(ar.label)) {
                issues.push({
                  path: `${aPath}.label`,
                  message: "Invalid annotation label",
                });
              }
              const annUnitIssues = validateUnit(ar.unit, `${aPath}.unit`);
              issues.push(...annUnitIssues);
              const annKind =
                annUnitIssues.length === 0
                  ? (ar.unit as Unit).kind
                  : ("custom" as UnitKind);
              if (!isValidAnalyticsNumber(ar.value, annKind)) {
                issues.push({
                  path: `${aPath}.value`,
                  message: "Invalid annotation value",
                });
              }
            }
          }
        }
      }
    }
    issues.push(...validatePanelChartConfig(panel as Panel, undefined, path));
    return issues;
  }
  issues.push({ path: `${path}.kind`, message: `Unknown panel kind "${String(kind)}"` });
  return issues;
}

export function validateAnalyticsData(data: unknown): AnalyticsValidationIssue[] {
  const issues: AnalyticsValidationIssue[] = [];
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return [{ path: "data", message: "AnalyticsData must be an object" }];
  }
  const record = data as Record<string, unknown>;

  if (record.summaryScope !== undefined && !isSummaryScope(record.summaryScope)) {
    issues.push({
      path: "summaryScope",
      message: 'summaryScope must be "lifetime" or "billing-cycle"',
    });
  }
  if (record.summaries !== undefined) {
    issues.push(...validateSummaryMetrics(record.summaries, "summaries"));
    if (Array.isArray(record.summaries) && record.summaries.length > 0) {
      if (!isSummaryScope(record.summaryScope)) {
        issues.push({
          path: "summaryScope",
          message: "summaryScope is required when top-level summaries are non-empty",
        });
      }
    }
  }

  const axesById = new Map<string, AnalyticsTimeAxis>();
  if (!Array.isArray(record.axes)) {
    issues.push({ path: "axes", message: "axes must be an array" });
  } else {
    if (record.axes.length > ANALYTICS_LIMITS.maxAxes) {
      issues.push({
        path: "axes",
        message: `Axes count exceeds cap ${ANALYTICS_LIMITS.maxAxes}`,
      });
    }
    for (let i = 0; i < record.axes.length; i++) {
      const axis = record.axes[i];
      const axisPath = `axes[${i}]`;
      const axisIssues = validateAnalyticsTimeAxis(axis, axisPath);
      issues.push(...axisIssues);
      if (axis && typeof axis === "object" && !Array.isArray(axis)) {
        const id = (axis as Record<string, unknown>).id;
        if (isAnalyticsSafeId(id)) {
          if (axesById.has(id)) {
            issues.push({
              path: `${axisPath}.id`,
              message: `Duplicate axis id "${id}"`,
            });
          } else if (axisIssues.length === 0) {
            axesById.set(id, axis as AnalyticsTimeAxis);
          }
        }
      }
    }
  }

  if (!Array.isArray(record.sections)) {
    issues.push({ path: "sections", message: "sections must be an array" });
  } else {
    if (record.sections.length > ANALYTICS_LIMITS.maxSections) {
      issues.push({
        path: "sections",
        message: `Sections count exceeds cap ${ANALYTICS_LIMITS.maxSections}`,
      });
    }
    const seenSectionIds = new Set<string>();
    const seenPanelIds = new Set<string>();
    let totalPanels = 0;
    for (let sIdx = 0; sIdx < record.sections.length; sIdx++) {
      const section = record.sections[sIdx];
      const sPath = `sections[${sIdx}]`;
      if (!section || typeof section !== "object" || Array.isArray(section)) {
        issues.push({ path: sPath, message: "Section must be an object" });
        continue;
      }
      const sr = section as Record<string, unknown>;
      if (!isAnalyticsSafeId(sr.id)) {
        issues.push({ path: `${sPath}.id`, message: "Invalid section id" });
      } else if (seenSectionIds.has(sr.id)) {
        issues.push({
          path: `${sPath}.id`,
          message: `Duplicate section id "${sr.id}"`,
        });
      } else {
        seenSectionIds.add(sr.id);
      }
      if (sr.title !== undefined && !isValidAnalyticsText(sr.title)) {
        issues.push({ path: `${sPath}.title`, message: "Invalid section title" });
      }
      if (
        typeof sr.layout !== "string" ||
        !(analyticsSectionLayouts as readonly string[]).includes(sr.layout)
      ) {
        issues.push({ path: `${sPath}.layout`, message: "Invalid section layout" });
      }
      if (sr.summaries !== undefined) {
        issues.push(...validateSummaryMetrics(sr.summaries, `${sPath}.summaries`));
      }
      if (!Array.isArray(sr.panels)) {
        issues.push({
          path: `${sPath}.panels`,
          message: "Section panels must be an array",
        });
      } else {
        totalPanels += sr.panels.length;
        for (let pIdx = 0; pIdx < sr.panels.length; pIdx++) {
          const panel = sr.panels[pIdx];
          const pPath = `${sPath}.panels[${pIdx}]`;
          if (panel && typeof panel === "object" && !Array.isArray(panel)) {
            const panelId = (panel as Record<string, unknown>).id;
            if (isAnalyticsSafeId(panelId)) {
              if (seenPanelIds.has(panelId)) {
                issues.push({
                  path: `${pPath}.id`,
                  message: `Duplicate panel id "${panelId}"`,
                });
              } else {
                seenPanelIds.add(panelId);
              }
            }
          }
          issues.push(...validateAnalyticsPanel(panel, axesById, pPath));
        }
      }
    }
    if (totalPanels > ANALYTICS_LIMITS.maxPanels) {
      issues.push({
        path: "sections",
        message: `Total panel count ${totalPanels} exceeds cap ${ANALYTICS_LIMITS.maxPanels}`,
      });
    }
  }

  return issues;
}

export function parseAnalyticsSelection(
  value: unknown,
  path = "selection",
): AnalyticsSelection {
  const record = object(value, path);
  exact(record, ["viewId", "windowId", "sectionWindowIds", "filters"], path);

  let viewId: string | undefined;
  if (record.viewId !== undefined) {
    if (!isAnalyticsSafeId(record.viewId)) return fail(`${path}.viewId`);
    viewId = record.viewId;
  }

  if (!isAnalyticsSafeId(record.windowId)) return fail(`${path}.windowId`);
  const windowId = record.windowId;

  let sectionWindowIds: Record<string, string> | undefined;
  if (record.sectionWindowIds !== undefined) {
    const mapRecord = object(record.sectionWindowIds, `${path}.sectionWindowIds`);
    const entries = Object.entries(mapRecord);
    if (entries.length > ANALYTICS_LIMITS.maxSections) {
      return fail(`${path}.sectionWindowIds`);
    }
    sectionWindowIds = {};
    for (const [sectionId, secWindowId] of entries) {
      if (!isAnalyticsSafeId(sectionId) || !isAnalyticsSafeId(secWindowId)) {
        return fail(`${path}.sectionWindowIds`);
      }
      sectionWindowIds[sectionId] = secWindowId;
    }
  }

  if (!Array.isArray(record.filters)) return fail(`${path}.filters`);
  if (record.filters.length > ANALYTICS_LIMITS.maxFilters) {
    return fail(`${path}.filters`);
  }
  const seenDimensions = new Set<string>();
  const filters: AnalyticsFilterSelection[] = [];
  for (let i = 0; i < record.filters.length; i++) {
    const itemPath = `${path}.filters[${i}]`;
    const filterRecord = object(record.filters[i], itemPath);
    exact(filterRecord, ["dimensionId", "optionId"], itemPath);
    if (!isAnalyticsSafeId(filterRecord.dimensionId)) {
      return fail(`${itemPath}.dimensionId`);
    }
    if (seenDimensions.has(filterRecord.dimensionId)) {
      return fail(`${itemPath}.dimensionId`);
    }
    seenDimensions.add(filterRecord.dimensionId);
    if (!isAnalyticsSafeId(filterRecord.optionId)) {
      return fail(`${itemPath}.optionId`);
    }
    filters.push({
      dimensionId: filterRecord.dimensionId,
      optionId: filterRecord.optionId,
    });
  }

  return {
    ...(viewId !== undefined ? { viewId } : {}),
    windowId,
    ...(sectionWindowIds !== undefined ? { sectionWindowIds } : {}),
    filters,
  };
}
