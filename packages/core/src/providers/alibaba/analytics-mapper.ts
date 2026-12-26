import type {
  AnalyticsData,
  AnalyticsGrain,
  AnalyticsTimeAxis,
  Bucket,
  Panel,
  PanelAnnotation,
  Series,
  Unit,
} from "@astra-conductor/contract/common";
import { AppError } from "../../errors.js";

/**
 * 千问 Token Plan 个人版用量监控映射器：
 * - 固定统计时区 `Asia/Shanghai`（UTC+8，无夏令时），5 个左闭右开 `[startMs, endMs)` 窗口；
 * - 按 `bucketStart = timestamp - step * 1000` 对齐（允许乱序，拒绝重复、未对齐和越界点），
 *   覆盖当前时刻的桶标 `partial`，截断未到达的未来桶；
 * - 映射单个 `qwen-usage`（`layout: "tabs"`）分区，包含 `tokens`（模型用量 + 逐桶/区间加权缓存命中率）
 *   与 `tools`（工具用量）两个面板；
 * - 严格执行千问稀疏省略规则与单面板故障隔离（Token 等式违背仅隔离 `tokens` 面板）。
 */
export const QIANWEN_ANALYTICS_TIME_ZONE = "Asia/Shanghai";

const UTC_PLUS_8_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 86_400_000;

export type QianwenAnalyticsWindowId =
  | "last-30-days"
  | "last-7-days"
  | "today-hourly"
  | "last-30-days-hourly"
  | "today-minute";

export type QianwenAnalyticsGrain = Extract<AnalyticsGrain, "minute" | "hour" | "day">;

export interface QianwenWindowSpec {
  readonly id: QianwenAnalyticsWindowId;
  readonly label: string;
  readonly grain: QianwenAnalyticsGrain;
  readonly stepSec: number;
  readonly supportsModelDimension: boolean;
}

export const QIANWEN_ANALYTICS_WINDOWS: readonly QianwenWindowSpec[] = [
  {
    id: "last-30-days",
    label: "近 30 天 · 按天",
    grain: "day",
    stepSec: 86_400,
    supportsModelDimension: true,
  },
  {
    id: "last-7-days",
    label: "近 7 天 · 按天",
    grain: "day",
    stepSec: 86_400,
    supportsModelDimension: true,
  },
  {
    id: "today-hourly",
    label: "今天 · 按小时",
    grain: "hour",
    stepSec: 3_600,
    supportsModelDimension: false,
  },
  {
    id: "last-30-days-hourly",
    label: "近 30 天 · 按小时",
    grain: "hour",
    stepSec: 3_600,
    supportsModelDimension: false,
  },
  {
    id: "today-minute",
    label: "今天 · 按分钟",
    grain: "minute",
    stepSec: 60,
    supportsModelDimension: false,
  },
] as const;

export const QIANWEN_DEFAULT_WINDOW_ID: QianwenAnalyticsWindowId = "last-30-days";

const WINDOW_BY_ID = new Map<string, QianwenWindowSpec>(
  QIANWEN_ANALYTICS_WINDOWS.map(spec => [spec.id, spec]),
);

export function getQianwenWindowSpec(windowId: string): QianwenWindowSpec {
  const spec = WINDOW_BY_ID.get(windowId);
  if (!spec) {
    throw new AppError("validation", `不支持的时间窗口：${windowId}`);
  }
  return spec;
}

/** 计算给定时刻在 `Asia/Shanghai` 下当日 00:00:00.000 的 UTC epoch 毫秒。 */
export function shanghaiDayStartMs(nowMs: number): number {
  const shifted = nowMs + UTC_PLUS_8_OFFSET_MS;
  return Math.floor(shifted / DAY_MS) * DAY_MS - UTC_PLUS_8_OFFSET_MS;
}

/** 计算 `Asia/Shanghai` 下左闭右开 `[startMs, endMs)` 查询区间。 */
export function resolveQianwenWindowRange(
  windowId: string,
  nowMs: number,
): { startMs: number; endMs: number } {
  const spec = getQianwenWindowSpec(windowId);
  const todayStart = shanghaiDayStartMs(nowMs);
  const tomorrowStart = todayStart + DAY_MS;
  switch (spec.id) {
    case "last-30-days":
    case "last-30-days-hourly":
      return { startMs: todayStart - 29 * DAY_MS, endMs: tomorrowStart };
    case "last-7-days":
      return { startMs: todayStart - 6 * DAY_MS, endMs: tomorrowStart };
    case "today-hourly":
    case "today-minute":
      return { startMs: todayStart, endMs: tomorrowStart };
  }
}

export const QIANWEN_TOKEN_UNIT: Unit = {
  id: "tokens",
  kind: "tokens",
  label: "Tokens",
  fractionDigits: 0,
};

export const QIANWEN_CACHE_HIT_RATE_UNIT: Unit = {
  id: "percent",
  kind: "percent",
  label: "%",
  fractionDigits: 1,
};

export const QIANWEN_TOOL_UNIT: Unit = {
  id: "count",
  kind: "count",
  label: "次",
  fractionDigits: 0,
};

const TOKEN_USAGE_TYPES = new Set([
  "input_tokens",
  "cached_tokens",
  "output_tokens",
  "total_tokens",
] as const);

type TokenUsageType = "input_tokens" | "cached_tokens" | "output_tokens" | "total_tokens";

const TOOL_SPECS = [
  { id: "code-interpreter", label: "代码解释器", usageType: "code_interpreter_count" },
  { id: "i2i-search", label: "图搜图", usageType: "i2i_search_count" },
  { id: "t2i-search", label: "文搜图", usageType: "t2i_search_count" },
  { id: "web-extractor", label: "网页抓取", usageType: "web_extractor_count" },
  { id: "web-search", label: "网页搜索", usageType: "web_search_count" },
] as const;

type ToolUsageType = (typeof TOOL_SPECS)[number]["usageType"];

const TOOL_USAGE_TYPES = new Set<string>(TOOL_SPECS.map(spec => spec.usageType));

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function buildBuckets(
  startMs: number,
  endMs: number,
  stepMs: number,
  nowMs: number,
): Bucket[] {
  if (
    !Number.isSafeInteger(startMs) ||
    !Number.isSafeInteger(endMs) ||
    !Number.isSafeInteger(stepMs) ||
    stepMs <= 0 ||
    endMs <= startMs ||
    (endMs - startMs) % stepMs !== 0
  ) {
    throw new AppError("validation", "用量查询时间范围无效");
  }

  const buckets: Bucket[] = [];
  for (let bucketStart = startMs; bucketStart < endMs; bucketStart += stepMs) {
    // 截断尚未到达的未来桶；覆盖当前时刻的桶标为 partial。
    if (bucketStart > nowMs) break;
    const bucketEnd = bucketStart + stepMs;
    const state: Bucket["state"] = bucketEnd <= nowMs ? "closed" : "partial";
    buckets.push({ startMs: bucketStart, endMs: bucketEnd, state });
  }
  return buckets;
}

interface ParsedSeriesCollection {
  readonly tokens: Partial<Record<TokenUsageType, (number | null)[]>>;
  readonly tools: Partial<Record<ToolUsageType, (number | null)[]>>;
  readonly toolCount?: (number | null)[];
  readonly hasObservedTokenPoint: boolean;
  readonly hasObservedToolPoint: boolean;
}

function parseRawSeries(
  rawSeries: readonly unknown[],
  startMs: number,
  endMs: number,
  stepSec: number,
  bucketCount: number,
): ParsedSeriesCollection {
  const stepMs = stepSec * 1000;
  const tokens: Partial<Record<TokenUsageType, (number | null)[]>> = {};
  const tools: Partial<Record<ToolUsageType, (number | null)[]>> = {};
  let toolCount: (number | null)[] | undefined;
  let hasObservedTokenPoint = false;
  let hasObservedToolPoint = false;
  const seenUsageTypes = new Set<string>();

  for (const item of rawSeries) {
    const entry = record(item);
    if (!entry) {
      throw new AppError("upstream", "千问用量序列格式异常", true);
    }
    if (
      entry.metricName !== "model_usage" ||
      entry.aggMethod !== "sum" ||
      entry.step !== stepSec
    ) {
      throw new AppError("upstream", "千问用量序列元数据与查询不匹配", true);
    }
    const labels = record(entry.labels);
    const usageType =
      typeof labels?.usage_type === "string" ? labels.usage_type.trim() : "";
    const unit = typeof labels?.unit === "string" ? labels.unit.trim() : "";
    if (!usageType || !unit) {
      throw new AppError("upstream", "千问用量序列缺少必要标签", true);
    }

    // 同一指标出现多条序列（例如未知额外标签导致的同名冲突）视为数据异常。
    if (seenUsageTypes.has(usageType)) {
      throw new AppError("upstream", "千问用量序列出现重复指标冲突", true);
    }
    seenUsageTypes.add(usageType);

    if (!Array.isArray(entry.points)) {
      throw new AppError("upstream", "千问用量序列缺少数据点列表", true);
    }

    const isTokenType = TOKEN_USAGE_TYPES.has(usageType as TokenUsageType);
    const isToolType = TOOL_USAGE_TYPES.has(usageType);
    const isToolTotal = usageType === "tool_count";

    if (isTokenType && unit.toLowerCase() !== "tokens") {
      throw new AppError("upstream", "千问 Token 指标单位异常", true);
    }
    if ((isToolType || isToolTotal) && unit.toLowerCase() === "tokens") {
      throw new AppError("upstream", "千问工具指标单位异常", true);
    }

    const values: (number | null)[] = Array.from({ length: bucketCount }, () => null);
    const seenBuckets = new Set<number>();

    for (const rawPoint of entry.points) {
      const point = record(rawPoint);
      if (!point) {
        throw new AppError("upstream", "千问用量数据点格式异常", true);
      }
      const { timestamp, value } = point;
      if (
        typeof timestamp !== "number" ||
        !Number.isSafeInteger(timestamp) ||
        !isNonNegativeSafeInteger(value)
      ) {
        throw new AppError("upstream", "千问用量数据点包含非法时间戳或数值", true);
      }

      const bucketStart = timestamp - stepMs;
      if (
        bucketStart < startMs ||
        bucketStart + stepMs > endMs ||
        (bucketStart - startMs) % stepMs !== 0
      ) {
        throw new AppError("upstream", "千问用量数据点时间戳越界或未按步长对齐", true);
      }
      if (seenBuckets.has(bucketStart)) {
        throw new AppError("upstream", "千问用量数据存在重复时段记录", true);
      }
      seenBuckets.add(bucketStart);

      const index = (bucketStart - startMs) / stepMs;
      // 尚未到达的未来桶已截断，不写入面板数据。
      if (index >= bucketCount) continue;

      values[index] = value;
      if (isTokenType) hasObservedTokenPoint = true;
      if (isToolType) hasObservedToolPoint = true;
    }

    if (isTokenType) {
      tokens[usageType as TokenUsageType] = values;
    } else if (isToolType) {
      tools[usageType as ToolUsageType] = values;
    } else if (isToolTotal) {
      toolCount = values;
    }
  }

  return {
    tokens,
    tools,
    toolCount,
    hasObservedTokenPoint,
    hasObservedToolPoint,
  };
}

function buildTokensPanel(parsed: ParsedSeriesCollection, bucketCount: number): Panel {
  const { input_tokens, cached_tokens, output_tokens, total_tokens } = parsed.tokens;
  const hasAnySeries =
    input_tokens !== undefined ||
    cached_tokens !== undefined ||
    output_tokens !== undefined ||
    total_tokens !== undefined;

  if (!hasAnySeries || !parsed.hasObservedTokenPoint || bucketCount === 0) {
    return {
      id: "tokens",
      label: "模型用量",
      kind: "empty",
      unit: { ...QIANWEN_TOKEN_UNIT },
      reason: "no-data",
    };
  }

  const cachedOmittedEntirely = cached_tokens === undefined;
  const hasCoreTriple =
    input_tokens !== undefined &&
    output_tokens !== undefined &&
    total_tokens !== undefined;

  const uncachedValues: (number | null)[] = Array.from(
    { length: bucketCount },
    () => null,
  );
  const cachedValues: (number | null)[] = Array.from({ length: bucketCount }, () => null);
  const outputValues: (number | null)[] = Array.from({ length: bucketCount }, () => null);
  const cacheHitRateValues: (number | null)[] = Array.from(
    { length: bucketCount },
    () => null,
  );

  let completeInputSum = 0;
  let completeCachedSum = 0;

  for (let i = 0; i < bucketCount; i++) {
    const inp = input_tokens?.[i] ?? null;
    const out = output_tokens?.[i] ?? null;
    const tot = total_tokens?.[i] ?? null;
    const cachedRaw = cached_tokens?.[i] ?? null;

    // 校验数值一致性：违背等式或子项越界时仅隔离 tokens 面板为 unavailable。
    if (
      (inp !== null && out !== null && tot !== null && inp + out !== tot) ||
      (inp !== null && cachedRaw !== null && cachedRaw > inp) ||
      (tot !== null && inp !== null && inp > tot) ||
      (tot !== null && out !== null && out > tot) ||
      (tot !== null && cachedRaw !== null && cachedRaw > tot)
    ) {
      return {
        id: "tokens",
        label: "模型用量",
        kind: "unavailable",
        unit: { ...QIANWEN_TOKEN_UNIT },
        message: "模型用量分项与总量数据不一致，暂无法展示",
      };
    }

    // 千问稀疏省略规则：当 input/output/total 齐全且等式成立、cached_tokens 整条被省略时记为 0；
    // 已返回序列中的中间缺测桶保持 null，不补零。
    const cachedVal = cachedOmittedEntirely
      ? hasCoreTriple && inp !== null && out !== null && tot !== null
        ? 0
        : null
      : cachedRaw;

    const uncachedVal = inp !== null && cachedVal !== null ? inp - cachedVal : null;
    const outputVal = out;

    uncachedValues[i] = uncachedVal;
    cachedValues[i] = cachedVal;
    outputValues[i] = outputVal;

    if (inp !== null && cachedVal !== null && inp > 0) {
      cacheHitRateValues[i] = (cachedVal / inp) * 100;
    }

    if (
      uncachedVal !== null &&
      cachedVal !== null &&
      outputVal !== null &&
      inp !== null
    ) {
      completeInputSum += inp;
      completeCachedSum += cachedVal;
    }
  }

  const summaryValue =
    completeInputSum > 0 ? (completeCachedSum / completeInputSum) * 100 : null;

  const annotations: PanelAnnotation[] = [
    {
      id: "cache-hit-rate",
      label: "缓存命中率",
      unit: { ...QIANWEN_CACHE_HIT_RATE_UNIT },
      values: cacheHitRateValues,
      summaryValue,
    },
  ];

  return {
    id: "tokens",
    label: "模型用量",
    kind: "time-breakdown",
    axisId: "primary",
    unit: { ...QIANWEN_TOKEN_UNIT },
    defaultChart: "bar",
    series: [
      { id: "uncached-input", label: "未缓存输入", values: uncachedValues },
      { id: "cached-input", label: "缓存输入", values: cachedValues },
      { id: "output", label: "输出", values: outputValues },
    ],
    annotations,
  };
}

function buildToolsPanel(parsed: ParsedSeriesCollection, bucketCount: number): Panel {
  const returnedToolCount = Object.keys(parsed.tools).length;
  if (returnedToolCount === 0) {
    return {
      id: "tools",
      label: "工具用量",
      kind: "empty",
      unit: { ...QIANWEN_TOOL_UNIT },
      reason: "not-reported",
    };
  }

  if (!parsed.hasObservedToolPoint || bucketCount === 0) {
    return {
      id: "tools",
      label: "工具用量",
      kind: "empty",
      unit: { ...QIANWEN_TOOL_UNIT },
      reason: "no-data",
    };
  }

  // 记录至少有一条已返回工具序列出现观测值的桶索引，供整条被省略的其他工具序列补 0。
  const observedToolBuckets = Array.from({ length: bucketCount }, () => false);
  for (const seriesValues of Object.values(parsed.tools)) {
    if (!seriesValues) continue;
    for (let i = 0; i < bucketCount; i++) {
      if (seriesValues[i] !== null) observedToolBuckets[i] = true;
    }
  }

  const mappedSeries: Series[] = TOOL_SPECS.map(spec => {
    const existing = parsed.tools[spec.usageType];
    if (existing !== undefined) {
      // 已返回的序列保留原始缺测（中间缺失桶保持 null，不补零）。
      return { id: spec.id, label: spec.label, values: [...existing] };
    }
    // 整条被省略的已知工具序列在已有工具观测的桶范围内补 0，其余桶保持 null。
    return {
      id: spec.id,
      label: spec.label,
      values: observedToolBuckets.map(observed => (observed ? 0 : null)),
    };
  });

  // 若上游返回了汇总字段 `tool_count`，仅作校验不叠加为额外系列；违背一致性时隔离 tools 面板。
  if (parsed.toolCount) {
    for (let i = 0; i < bucketCount; i++) {
      const total = parsed.toolCount[i];
      if (total === null || total === undefined) continue;
      let sum = 0;
      let allPresent = true;
      for (const s of mappedSeries) {
        const val = s.values[i];
        if (val === null || val === undefined) {
          allPresent = false;
        } else {
          sum += val;
        }
      }
      if ((allPresent && sum !== total) || sum > total) {
        return {
          id: "tools",
          label: "工具用量",
          kind: "unavailable",
          unit: { ...QIANWEN_TOOL_UNIT },
          message: "工具用量分项与总量数据不一致，暂无法展示",
        };
      }
    }
  }

  return {
    id: "tools",
    label: "工具用量",
    kind: "time-breakdown",
    axisId: "primary",
    unit: { ...QIANWEN_TOOL_UNIT },
    defaultChart: "bar",
    series: mappedSeries,
  };
}

export interface MapQianwenMonitorOptions {
  readonly windowId: string;
  readonly startMs: number;
  readonly endMs: number;
  readonly nowMs: number;
}

/**
 * 将千问 `getModelMonitorDataWithOss` 原始序列数组映射为通用 `AnalyticsData`。
 */
export function mapQianwenMonitorData(
  rawSeries: readonly unknown[],
  options: MapQianwenMonitorOptions,
): AnalyticsData {
  const spec = getQianwenWindowSpec(options.windowId);
  const stepMs = spec.stepSec * 1000;
  const buckets = buildBuckets(options.startMs, options.endMs, stepMs, options.nowMs);
  const parsed = parseRawSeries(
    rawSeries,
    options.startMs,
    options.endMs,
    spec.stepSec,
    buckets.length,
  );

  const tokensPanel = buildTokensPanel(parsed, buckets.length);
  const toolsPanel = buildToolsPanel(parsed, buckets.length);

  // 两面板全部不可信时按设计视为整体上游异常；仅单面板异常时保持局部隔离。
  if (tokensPanel.kind === "unavailable" && toolsPanel.kind === "unavailable") {
    throw new AppError("upstream", "千问用量数据校验未通过，暂无法展示", true);
  }

  const needsAxis =
    tokensPanel.kind === "time-breakdown" || toolsPanel.kind === "time-breakdown";

  const axes: AnalyticsTimeAxis[] = needsAxis
    ? [
        {
          id: "primary",
          grain: spec.grain,
          startMs: options.startMs,
          endMs: buckets.length > 0 ? buckets[buckets.length - 1]!.endMs : options.endMs,
          buckets,
        },
      ]
    : [];

  return {
    axes,
    sections: [
      {
        id: "qwen-usage",
        layout: "tabs",
        panels: [tokensPanel, toolsPanel],
      },
    ],
  };
}
