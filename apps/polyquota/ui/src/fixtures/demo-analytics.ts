import type {
  AnalyticsEntry,
  AnalyticsSelection,
  AnalyticsTimeAxis,
  AnalyticsWindow,
  Bucket,
  Dimension,
  Panel,
  Series,
  Unit,
  UsageAnalyticsRequest,
  UsageAnalyticsResult,
} from "../models";

const TOKENS_UNIT: Unit = {
  id: "tokens",
  kind: "tokens",
  label: "Tokens",
  fractionDigits: 0,
};

const COUNT_UNIT: Unit = {
  id: "count",
  kind: "count",
  label: "次",
  fractionDigits: 0,
};

const PERCENT_UNIT: Unit = {
  id: "percent",
  kind: "percent",
  label: "%",
  fractionDigits: 1,
};

const CREDITS_UNIT: Unit = {
  id: "credits",
  kind: "credits",
  label: "Credits",
  fractionDigits: 1,
};

const DURATION_MS_UNIT: Unit = {
  id: "duration-ms",
  kind: "duration-ms",
  label: "ms",
  fractionDigits: 0,
};

const DAYS_UNIT: Unit = {
  id: "days",
  kind: "days",
  label: "天",
  fractionDigits: 0,
};

const RATE_TPS_UNIT: Unit = {
  id: "tps",
  kind: "rate",
  label: "tokens/s",
  fractionDigits: 1,
};

export function createDemoAnalyticsEntries(): Record<string, AnalyticsEntry> {
  return {
    "demo-qwen": {
      binding: "demo-qwen-v1",
      availability: { state: "enabled" },
    },
    "demo-bigmodel-pro": {
      binding: "demo-zcode-v1",
      availability: { state: "enabled" },
    },
    "demo-zai-lite": {
      binding: "demo-zai-disabled-v1",
      availability: { state: "disabled", reason: "账号已停用或凭据已锁定" },
    },
  };
}

/** 生成东八区自然日零点对齐的时间轴。 */
function buildShanghaiDayAxis(
  id: string,
  days: number,
  nowMs: number,
): AnalyticsTimeAxis {
  const offsetMs = 8 * 3_600_000;
  const localDayMs = Math.floor((nowMs + offsetMs) / 86_400_000) * 86_400_000;
  const todayStartMs = localDayMs - offsetMs;
  const startMs = todayStartMs - (days - 1) * 86_400_000;
  const endMs = todayStartMs + 86_400_000;
  const buckets: Bucket[] = [];
  for (let i = 0; i < days; i += 1) {
    const bStart = startMs + i * 86_400_000;
    buckets.push({
      startMs: bStart,
      endMs: bStart + 86_400_000,
      state: i === days - 1 ? "partial" : "closed",
    });
  }
  return { id, grain: "day", startMs, endMs, buckets };
}

function buildShanghaiStepAxis(
  id: string,
  grain: "hour" | "minute",
  stepMs: number,
  bucketCount: number,
  nowMs: number,
): AnalyticsTimeAxis {
  const offsetMs = 8 * 3_600_000;
  const localDayMs = Math.floor((nowMs + offsetMs) / 86_400_000) * 86_400_000;
  const todayStartMs = localDayMs - offsetMs;
  const startMs =
    grain === "hour" && bucketCount > 24
      ? todayStartMs - (Math.ceil(bucketCount / 24) - 1) * 86_400_000
      : todayStartMs;
  const endMs = startMs + bucketCount * stepMs;
  const buckets: Bucket[] = [];
  for (let i = 0; i < bucketCount; i += 1) {
    const bStart = startMs + i * stepMs;
    const bEnd = bStart + stepMs;
    const state: Bucket["state"] =
      bStart > nowMs ? "missing" : bEnd > nowMs ? "partial" : "closed";
    buckets.push({ startMs: bStart, endMs: bEnd, state });
  }
  return { id, grain, startMs, endMs, buckets };
}

function deterministicWave(seed: number, index: number, amplitude: number): number {
  const raw = Math.sin((index + 1) * 0.73 + seed * 1.9) * 0.5 + 0.5;
  const spike = (index + seed) % 7 === 0 ? 1.45 : 1;
  return Math.round(raw * amplitude * spike);
}

/** 夹具 1：千问 Token Plan 个人版（5 窗口、模型单选、tokens 含缓存命中率 + tools 双页签） */
export function buildQwenDemoAnalytics(
  request: UsageAnalyticsRequest,
  nowMs = Date.now(),
): UsageAnalyticsResult {
  const windows: AnalyticsWindow[] = [
    {
      id: "last-30-days",
      label: "近 30 天 · 按天",
      grain: "day",
      dimensionIds: ["model"],
    },
    { id: "last-7-days", label: "近 7 天 · 按天", grain: "day", dimensionIds: ["model"] },
    { id: "today-hourly", label: "今天 · 按小时", grain: "hour", dimensionIds: [] },
    {
      id: "last-30-days-hourly",
      label: "近 30 天 · 按小时",
      grain: "hour",
      dimensionIds: [],
    },
    { id: "today-minute", label: "今天 · 按分钟", grain: "minute", dimensionIds: [] },
  ];

  const dimensions: Dimension[] = [
    {
      id: "model",
      label: "模型",
      allowAll: true,
      options: [
        { id: "qwen3-coder-plus", label: "Qwen3 Coder Plus" },
        { id: "qwen3.5-plus", label: "Qwen3.5 Plus" },
        { id: "qwen-max", label: "Qwen Max" },
      ],
    },
  ];

  const requestedWindowId = request.selection?.windowId;
  const activeWindow = windows.find(w => w.id === requestedWindowId) ?? windows[0]!;

  const requestedModel = request.selection?.filters.find(
    f => f.dimensionId === "model",
  )?.optionId;
  const validModel =
    activeWindow.dimensionIds.includes("model") &&
    dimensions[0]!.options.some(o => o.id === requestedModel)
      ? requestedModel
      : undefined;

  const selection: AnalyticsSelection = {
    windowId: activeWindow.id,
    filters: validModel ? [{ dimensionId: "model", optionId: validModel }] : [],
  };

  let axis: AnalyticsTimeAxis;
  if (activeWindow.id === "last-7-days") {
    axis = buildShanghaiDayAxis("primary", 7, nowMs);
  } else if (activeWindow.id === "today-hourly") {
    axis = buildShanghaiStepAxis("primary", "hour", 3_600_000, 24, nowMs);
  } else if (activeWindow.id === "last-30-days-hourly") {
    axis = buildShanghaiStepAxis("primary", "hour", 3_600_000, 30 * 24, nowMs);
  } else if (activeWindow.id === "today-minute") {
    axis = buildShanghaiStepAxis("primary", "minute", 60_000, 240, nowMs);
  } else {
    axis = buildShanghaiDayAxis("primary", 30, nowMs);
  }

  const modelScale =
    validModel === "qwen-max" ? 0.35 : validModel === "qwen3.5-plus" ? 0.55 : 1;
  const uncached: (number | null)[] = [];
  const cached: (number | null)[] = [];
  const output: (number | null)[] = [];
  const cacheHitRates: (number | null)[] = [];

  let totalCached = 0;
  let totalInput = 0;

  for (let i = 0; i < axis.buckets.length; i += 1) {
    const bucket = axis.buckets[i]!;
    if (bucket.state === "missing") {
      uncached.push(null);
      cached.push(null);
      output.push(null);
      cacheHitRates.push(null);
      continue;
    }
    const baseScale =
      activeWindow.grain === "minute"
        ? 600
        : activeWindow.grain === "hour"
          ? 9_000
          : 140_000;
    const isZeroBucket = activeWindow.grain === "day" && i === 3;
    if (isZeroBucket) {
      uncached.push(0);
      cached.push(0);
      output.push(0);
      cacheHitRates.push(null);
      continue;
    }
    const u = Math.round(deterministicWave(1, i, baseScale) * modelScale);
    const c = Math.round(deterministicWave(2, i, baseScale * 1.4) * modelScale);
    const o = Math.round(deterministicWave(3, i, baseScale * 0.45) * modelScale);
    uncached.push(u);
    cached.push(c);
    output.push(o);
    const inputSum = u + c;
    totalCached += c;
    totalInput += inputSum;
    cacheHitRates.push(inputSum > 0 ? Number(((c / inputSum) * 100).toFixed(1)) : null);
  }

  const toolSeriesDefs = [
    { id: "code-interpreter", label: "代码解释器", seed: 4, amp: 14 },
    { id: "i2i-search", label: "图搜图", seed: 5, amp: 5 },
    { id: "t2i-search", label: "文搜图", seed: 6, amp: 6 },
    { id: "web-extractor", label: "网页抓取", seed: 7, amp: 18 },
    { id: "web-search", label: "网页搜索", seed: 8, amp: 24 },
  ];

  const toolSeries: Series[] = toolSeriesDefs.map(def => ({
    id: def.id,
    label: def.label,
    values: axis.buckets.map((bucket, i) => {
      if (bucket.state === "missing") return null;
      if (activeWindow.grain === "day" && i === 3) return 0;
      const factor =
        activeWindow.grain === "minute" ? 0.15 : activeWindow.grain === "hour" ? 0.35 : 1;
      return Math.round(deterministicWave(def.seed, i, def.amp) * factor * modelScale);
    }),
  }));

  return {
    accountId: request.accountId,
    binding: request.binding,
    fetchedAt: new Date(nowMs).toISOString(),
    timeZone: "Asia/Shanghai",
    selection,
    windows,
    dimensions,
    axes: [axis],
    sections: [
      {
        id: "qwen-usage",
        title: "用量明细",
        layout: "tabs",
        panels: [
          {
            id: "tokens",
            label: "模型用量",
            kind: "time-breakdown",
            axisId: "primary",
            unit: TOKENS_UNIT,
            defaultChart: "bar",
            series: [
              { id: "uncached-input", label: "未缓存输入", values: uncached },
              { id: "cached-input", label: "缓存输入", values: cached },
              { id: "output", label: "输出", values: output },
            ],
            annotations: [
              {
                id: "cache-hit-rate",
                label: "缓存命中率",
                unit: PERCENT_UNIT,
                values: cacheHitRates,
                summaryValue:
                  totalInput > 0
                    ? Number(((totalCached / totalInput) * 100).toFixed(1))
                    : null,
              },
            ],
          },
          {
            id: "tools",
            label: "工具用量",
            kind: "time-breakdown",
            axisId: "primary",
            unit: COUNT_UNIT,
            defaultChart: "bar",
            series: toolSeries,
          },
        ],
      },
    ],
  };
}

/** 夹具 2：ZCode / Coding Plan 风格多视角仪表盘（双视角 + 顶层 KPI + 全年日历热力图 + 分区摘要/子构成柱 + 速率趋势） */
export function buildZCodeDemoAnalytics(
  request: UsageAnalyticsRequest,
  nowMs = Date.now(),
): UsageAnalyticsResult {
  const views = [
    { id: "app-usage", label: "应用用量" },
    { id: "coding-plan", label: "个人套餐" },
  ];
  const viewId = views.find(v => v.id === request.selection?.viewId)?.id ?? "app-usage";

  const windows: AnalyticsWindow[] = [
    { id: "year-365", label: "近 365 天", grain: "day", dimensionIds: [] },
    {
      id: "range-7d",
      label: "近 7 日",
      grain: "day",
      dimensionIds: [],
      sectionId: "range-detail",
      viewIds: ["app-usage"],
    },
    {
      id: "range-30d",
      label: "近 30 日",
      grain: "day",
      dimensionIds: [],
      sectionId: "range-detail",
      viewIds: ["app-usage"],
    },
    {
      id: "cp-7d",
      label: "近 7 日",
      grain: "day",
      dimensionIds: ["metric", "subject"],
      sectionId: "detail",
      viewIds: ["coding-plan"],
    },
    {
      id: "cp-30d",
      label: "近 30 日",
      grain: "day",
      dimensionIds: ["metric", "subject"],
      sectionId: "detail",
      viewIds: ["coding-plan"],
    },
  ];

  const dimensions: Dimension[] = [
    {
      id: "metric",
      label: "指标",
      allowAll: false,
      defaultOptionId: "credits",
      sectionId: "detail",
      viewIds: ["coding-plan"],
      options: [
        { id: "credits", label: "Credits" },
        { id: "tokens", label: "用量" },
      ],
    },
    {
      id: "subject",
      label: "对象",
      allowAll: false,
      defaultOptionId: "models",
      sectionId: "detail",
      viewIds: ["coding-plan"],
      options: [
        { id: "models", label: "模型" },
        { id: "tools", label: "工具" },
      ],
    },
  ];

  const yearAxis = buildShanghaiDayAxis("year-daily", 365, nowMs);
  const yearTokens = yearAxis.buckets.map((bucket, i) => {
    if (bucket.state === "missing") return null;
    if (i % 19 === 0) return 0;
    return deterministicWave(11, i, 480_000);
  });
  const yearTurns = yearAxis.buckets.map((bucket, i) =>
    bucket.state === "missing" ? null : Math.round((yearTokens[i] ?? 0) / 14_000),
  );
  const yearTools = yearAxis.buckets.map((bucket, i) =>
    bucket.state === "missing" ? null : Math.round((yearTokens[i] ?? 0) / 28_000),
  );

  const totalLifetimeTokens = yearTokens.reduce<number>((sum, v) => sum + (v ?? 0), 0);
  const peakDailyTokens = Math.max(...yearTokens.map(v => v ?? 0));

  const topSummaries = [
    {
      id: "total-tokens",
      label: "累计 Token",
      value: totalLifetimeTokens,
      unit: TOKENS_UNIT,
    },
    {
      id: "peak-tokens",
      label: "单日峰值 Token",
      value: peakDailyTokens,
      unit: TOKENS_UNIT,
      secondaryText: "峰值日期 2026-12-18",
    },
    {
      id: "active-duration",
      label: "累计活跃时长",
      value: 187_260_000,
      unit: DURATION_MS_UNIT,
      secondaryText: "最长单日 4 小时 12 分钟",
    },
    { id: "current-streak", label: "当前连续天数", value: 14, unit: DAYS_UNIT },
    { id: "longest-streak", label: "最长连续天数", value: 42, unit: DAYS_UNIT },
  ];

  if (viewId === "app-usage") {
    const requestedRangeWin = request.selection?.sectionWindowIds?.["range-detail"];
    const rangeWinId = requestedRangeWin === "range-30d" ? "range-30d" : "range-7d";
    const rangeDays = rangeWinId === "range-30d" ? 30 : 7;
    const rangeAxis = buildShanghaiDayAxis("range-axis", rangeDays, nowMs);

    const modelDefs = [
      { id: "glm-5", label: "GLM-5", seed: 21, amp: 220_000 },
      { id: "glm-4.5-air", label: "GLM-4.5 Air", seed: 22, amp: 130_000 },
      { id: "glm-4.5-flash", label: "GLM-4.5 Flash", seed: 23, amp: 65_000 },
    ];
    const modelSeries: Series[] = modelDefs.map(def => ({
      id: def.id,
      label: def.label,
      values: rangeAxis.buckets.map((b, i) =>
        b.state === "missing" ? null : deterministicWave(def.seed, i, def.amp),
      ),
    }));

    const categoryItems = modelSeries.map(s => ({
      id: s.id,
      label: s.label,
      value: s.values.reduce<number>((sum, v) => sum + (v ?? 0), 0),
    }));

    return {
      accountId: request.accountId,
      binding: request.binding,
      fetchedAt: new Date(nowMs).toISOString(),
      timeZone: "Asia/Shanghai",
      views,
      windows,
      dimensions,
      selection: {
        viewId,
        windowId: "year-365",
        sectionWindowIds: { "range-detail": rangeWinId },
        filters: [],
      },
      summaryScope: "lifetime",
      summaries: topSummaries,
      axes: [yearAxis, rangeAxis],
      sections: [
        {
          id: "activity",
          title: "Token 活动",
          layout: "stack",
          panels: [
            {
              id: "activity-heatmap",
              label: "全年按日 Token 活动",
              kind: "time-breakdown",
              axisId: "year-daily",
              unit: TOKENS_UNIT,
              defaultChart: "calendar-heatmap",
              series: [{ id: "daily-tokens", label: "每日 Token", values: yearTokens }],
              annotations: [
                { id: "turns", label: "对话轮次", unit: COUNT_UNIT, values: yearTurns },
                {
                  id: "tool-calls",
                  label: "工具调用",
                  unit: COUNT_UNIT,
                  values: yearTools,
                },
              ],
            },
          ],
        },
        {
          id: "range-detail",
          title: "范围趋势与模型占比",
          layout: "grid",
          panels: [
            {
              id: "range-model-trend",
              label: "按日模型用量",
              kind: "time-breakdown",
              axisId: "range-axis",
              unit: TOKENS_UNIT,
              defaultChart: "line",
              series: modelSeries,
            },
            {
              id: "range-model-share",
              label: "区间模型占比",
              kind: "category-breakdown",
              unit: TOKENS_UNIT,
              defaultChart: "pie",
              items: categoryItems,
            },
          ],
        },
      ],
    };
  }

  // coding-plan 视角
  const requestedDetailWin = request.selection?.sectionWindowIds?.["detail"];
  const detailWinId = requestedDetailWin === "cp-30d" ? "cp-30d" : "cp-7d";
  const detailDays = detailWinId === "cp-30d" ? 30 : 7;
  const metricOpt =
    request.selection?.filters.find(f => f.dimensionId === "metric")?.optionId ===
    "tokens"
      ? "tokens"
      : "credits";
  const subjectOpt =
    request.selection?.filters.find(f => f.dimensionId === "subject")?.optionId ===
    "tools"
      ? "tools"
      : "models";

  const detailAxis = buildShanghaiDayAxis("detail-axis", detailDays, nowMs);
  const healthAxis = buildShanghaiDayAxis("health-7d", 7, nowMs);

  const unit = metricOpt === "credits" ? CREDITS_UNIT : TOKENS_UNIT;
  const scale = metricOpt === "credits" ? 1 : 1_000;

  let detailPanel: Panel;
  if (subjectOpt === "models") {
    const modelDefs = [
      { id: "glm-5", label: "GLM-5", seed: 31, amp: 120 },
      { id: "glm-4.5-air", label: "GLM-4.5 Air", seed: 32, amp: 85 },
      { id: "glm-4.5-pro", label: "GLM-4.5 Pro", seed: 33, amp: 60 },
      { id: "glm-4.5-flash", label: "GLM-4.5 Flash", seed: 34, amp: 35 },
      { id: "glm-4-plus", label: "GLM-4 Plus", seed: 35, amp: 20 },
    ];
    const series: Series[] = modelDefs.map(def => {
      const segCached: (number | null)[] = [];
      const segUncached: (number | null)[] = [];
      const segOutput: (number | null)[] = [];
      const totals: (number | null)[] = [];
      for (let i = 0; i < detailAxis.buckets.length; i += 1) {
        if (detailAxis.buckets[i]!.state === "missing") {
          segCached.push(null);
          segUncached.push(null);
          segOutput.push(null);
          totals.push(null);
          continue;
        }
        const c = Number(
          (deterministicWave(def.seed, i, def.amp * 0.45) * scale).toFixed(1),
        );
        const u = Number(
          (deterministicWave(def.seed + 1, i, def.amp * 0.35) * scale).toFixed(1),
        );
        const o = Number(
          (deterministicWave(def.seed + 2, i, def.amp * 0.25) * scale).toFixed(1),
        );
        segCached.push(c);
        segUncached.push(u);
        segOutput.push(o);
        totals.push(Number((c + u + o).toFixed(1)));
      }
      return {
        id: def.id,
        label: def.label,
        values: totals,
        segments: [
          { id: "cached-input", label: "缓存输入", values: segCached },
          { id: "uncached-input", label: "未缓存输入", values: segUncached },
          { id: "output", label: "输出", values: segOutput },
        ],
      };
    });

    detailPanel = {
      id: "cp-model-detail",
      label: "模型消耗子构成",
      kind: "time-breakdown",
      axisId: "detail-axis",
      unit,
      defaultChart: "bar",
      defaultVisibleSeriesCount: 3,
      series,
    };
  } else {
    detailPanel = {
      id: "cp-tool-detail",
      label: "工具调用消耗",
      kind: "time-breakdown",
      axisId: "detail-axis",
      unit: COUNT_UNIT,
      defaultChart: "bar",
      series: [
        {
          id: "web-search",
          label: "联网搜索",
          values: detailAxis.buckets.map((_, i) => deterministicWave(41, i, 32)),
        },
        {
          id: "code-exec",
          label: "代码沙箱",
          values: detailAxis.buckets.map((_, i) => deterministicWave(42, i, 18)),
        },
      ],
    };
  }

  return {
    accountId: request.accountId,
    binding: request.binding,
    fetchedAt: new Date(nowMs).toISOString(),
    timeZone: "Asia/Shanghai",
    views,
    windows,
    dimensions,
    selection: {
      viewId,
      windowId: "year-365",
      sectionWindowIds: { detail: detailWinId },
      filters: [
        { dimensionId: "metric", optionId: metricOpt },
        { dimensionId: "subject", optionId: subjectOpt },
      ],
    },
    summaryScope: "lifetime",
    summaries: topSummaries,
    axes: [detailAxis, healthAxis],
    sections: [
      {
        id: "detail",
        title: "Coding Plan 详情",
        layout: "stack",
        summaries: [
          {
            id: "cp-cache-rate",
            label: "区间缓存命中率",
            value: 68.4,
            unit: PERCENT_UNIT,
            delta: { value: 4.2, unit: PERCENT_UNIT, polarity: "up-good" },
          },
          {
            id: "cp-total-credits",
            label: "区间总 Credits",
            value: detailDays === 30 ? 4820.5 : 1190.2,
            unit: CREDITS_UNIT,
            delta: { value: -6.5, unit: PERCENT_UNIT, polarity: "down-good" },
          },
          {
            id: "cp-daily-avg",
            label: "日均 Credits",
            value: detailDays === 30 ? 160.7 : 170.0,
            unit: CREDITS_UNIT,
            delta: { value: 2.1, unit: PERCENT_UNIT, polarity: "neutral" },
          },
        ],
        panels: [detailPanel],
      },
      {
        id: "health",
        title: "服务健康度（近 7 天解码速率）",
        layout: "stack",
        panels: [
          {
            id: "decode-speed",
            label: "解码速度",
            kind: "time-trend",
            axisId: "health-7d",
            unit: RATE_TPS_UNIT,
            defaultChart: "line",
            series: [
              {
                id: "pro-max-decode",
                label: "Pro/Max 通道",
                values: [72.4, 75.1, 69.8, 78.2, 76.5, 74.0, 77.3],
              },
              {
                id: "lite-decode",
                label: "Lite 通道",
                values: [54.2, 56.8, null, 58.1, 55.9, 57.4, 59.0],
              },
            ],
          },
        ],
      },
    ],
  };
}
