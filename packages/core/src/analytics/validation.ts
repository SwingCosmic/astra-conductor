import {
  ANALYTICS_LIMITS,
  analyticsSectionLayouts,
  isAnalyticsGrain,
  isAnalyticsSafeId,
  isSummaryScope,
  isValidAnalyticsText,
  isValidIanaTimeZone,
  validateAnalyticsPanel,
  validateAnalyticsTimeAxis,
  validateChoiceList,
  validateSummaryMetrics,
  validateUnit,
  type AnalyticsData,
  type AnalyticsGrain,
  type AnalyticsSection,
  type AnalyticsTimeAxis,
  type Choice,
  type Panel,
  type UnavailablePanel,
  type Unit,
} from "@astra-conductor/contract/common";
import { AppError } from "../errors.js";
import type { AnalyticsDefinition } from "./types.js";

const MAX_WINDOWS = 32;
const MAX_DIMENSIONS = 32;

function failUpstream(message: string): never {
  throw new AppError("upstream", message, false);
}

/**
 * Validates a provider's static/dynamic `AnalyticsDefinition` before exposing it
 * or resolving query windows/filters. Throws `AppError("upstream")` on invariant violation.
 */
export function validateAnalyticsDefinition(definition: AnalyticsDefinition): void {
  if (!definition || typeof definition !== "object") {
    failUpstream("分析能力定义无效");
  }
  if (!isAnalyticsSafeId(definition.version)) {
    failUpstream("分析能力版本标识无效");
  }
  if (!isValidIanaTimeZone(definition.timeZone)) {
    failUpstream("分析能力时区配置无效");
  }
  if (typeof definition.resolveRange !== "function") {
    failUpstream("分析能力缺少区间解析函数");
  }

  const viewIds = new Set<string>();
  if (definition.views !== undefined) {
    if (!Array.isArray(definition.views) || definition.views.length === 0) {
      failUpstream("分析视角列表不能为空数组");
    }
    const viewIssues = validateChoiceList(
      definition.views,
      "views",
      ANALYTICS_LIMITS.maxViews,
    );
    if (viewIssues.length > 0) {
      failUpstream(`分析视角定义无效：${viewIssues[0]!.message}`);
    }
    for (const view of definition.views) viewIds.add(view.id);
    if (!definition.defaultViewId || !viewIds.has(definition.defaultViewId)) {
      failUpstream("分析默认视角未在 views 中声明");
    }
  } else if (definition.defaultViewId !== undefined) {
    failUpstream("未声明 views 时不能指定 defaultViewId");
  }

  if (
    !Array.isArray(definition.dimensions) ||
    definition.dimensions.length > MAX_DIMENSIONS
  ) {
    failUpstream("分析维度定义无效");
  }
  const dimensionIds = new Set<string>();
  for (let i = 0; i < definition.dimensions.length; i++) {
    const dim = definition.dimensions[i];
    if (!dim || typeof dim !== "object") {
      failUpstream("分析维度项无效");
    }
    if (!isAnalyticsSafeId(dim.id) || dimensionIds.has(dim.id)) {
      failUpstream("分析维度标识无效或重复");
    }
    dimensionIds.add(dim.id);
    if (!isValidAnalyticsText(dim.label)) {
      failUpstream("分析维度名称无效");
    }
    if (dim.sectionId !== undefined && !isAnalyticsSafeId(dim.sectionId)) {
      failUpstream("分析维度分区标识无效");
    }
    if (dim.viewIds !== undefined) {
      if (!Array.isArray(dim.viewIds) || dim.viewIds.length === 0) {
        failUpstream("分析维度视角范围无效");
      }
      for (const vid of dim.viewIds) {
        if (!viewIds.has(vid)) {
          failUpstream("分析维度引用了未声明的视角");
        }
      }
    }
    const allowAll = dim.allowAll ?? true;
    if (typeof allowAll !== "boolean") {
      failUpstream("分析维度 allowAll 字段无效");
    }
    if (Array.isArray(dim.options)) {
      const optIssues = validateChoiceList(
        dim.options,
        `dimensions[${i}].options`,
        ANALYTICS_LIMITS.maxOptionsPerDimension,
      );
      if (optIssues.length > 0) {
        failUpstream(`分析维度选项无效：${optIssues[0]!.message}`);
      }
      const optionIds = new Set(dim.options.map(opt => opt.id));
      if (!allowAll) {
        if (!dim.defaultOptionId || !optionIds.has(dim.defaultOptionId)) {
          failUpstream("必选分析维度缺少合法的 defaultOptionId");
        }
      } else if (
        dim.defaultOptionId !== undefined &&
        !optionIds.has(dim.defaultOptionId)
      ) {
        failUpstream("分析维度 defaultOptionId 不在静态选项中");
      }
    } else if (typeof dim.options === "function") {
      if (!allowAll) {
        if (!isAnalyticsSafeId(dim.defaultOptionId)) {
          failUpstream("必选动态分析维度必须声明合法的 defaultOptionId");
        }
      } else if (
        dim.defaultOptionId !== undefined &&
        !isAnalyticsSafeId(dim.defaultOptionId)
      ) {
        failUpstream("分析维度 defaultOptionId 无效");
      }
    } else {
      failUpstream("分析维度 options 必须为选项数组或异步加载函数");
    }
  }

  if (
    !Array.isArray(definition.windows) ||
    definition.windows.length === 0 ||
    definition.windows.length > MAX_WINDOWS
  ) {
    failUpstream("分析时间窗口定义无效");
  }
  const windowsById = new Map<string, (typeof definition.windows)[number]>();
  for (const win of definition.windows) {
    if (!win || typeof win !== "object") {
      failUpstream("分析时间窗口项无效");
    }
    if (!isAnalyticsSafeId(win.id) || windowsById.has(win.id)) {
      failUpstream("分析时间窗口标识无效或重复");
    }
    if (!isValidAnalyticsText(win.label)) {
      failUpstream("分析时间窗口名称无效");
    }
    if (!isAnalyticsGrain(win.grain)) {
      failUpstream("分析时间窗口粒度无效");
    }
    if (win.sectionId !== undefined && !isAnalyticsSafeId(win.sectionId)) {
      failUpstream("分析时间窗口分区标识无效");
    }
    if (win.viewIds !== undefined) {
      if (!Array.isArray(win.viewIds) || win.viewIds.length === 0) {
        failUpstream("分析时间窗口视角范围无效");
      }
      for (const vid of win.viewIds) {
        if (!viewIds.has(vid)) {
          failUpstream("分析时间窗口引用了未声明的视角");
        }
      }
    }
    if (!Array.isArray(win.dimensionIds)) {
      failUpstream("分析时间窗口维度列表无效");
    }
    const seenWinDims = new Set<string>();
    for (const dimId of win.dimensionIds) {
      if (
        !isAnalyticsSafeId(dimId) ||
        !dimensionIds.has(dimId) ||
        seenWinDims.has(dimId)
      ) {
        failUpstream("分析时间窗口引用了未声明或重复的维度");
      }
      seenWinDims.add(dimId);
    }
    windowsById.set(win.id, win);
  }

  const defaultWindow = windowsById.get(definition.defaultWindowId);
  if (!defaultWindow || defaultWindow.sectionId !== undefined) {
    failUpstream("默认分析时间窗口未声明或不是全局窗口");
  }

  if (definition.defaultSectionWindowIds !== undefined) {
    if (
      !definition.defaultSectionWindowIds ||
      typeof definition.defaultSectionWindowIds !== "object" ||
      Array.isArray(definition.defaultSectionWindowIds)
    ) {
      failUpstream("默认分区时间窗口映射无效");
    }
    for (const [sectionId, windowId] of Object.entries(
      definition.defaultSectionWindowIds,
    )) {
      if (!isAnalyticsSafeId(sectionId)) {
        failUpstream("默认分区时间窗口键无效");
      }
      const secWin = windowsById.get(windowId);
      if (!secWin || secWin.sectionId !== sectionId) {
        failUpstream("默认分区时间窗口未绑定到对应分区");
      }
    }
  }
}

export function validateAnalyticsQueryRange(
  range: { startMs: number; endMs: number },
  grain: AnalyticsGrain,
): void {
  if (
    !range ||
    typeof range.startMs !== "number" ||
    typeof range.endMs !== "number" ||
    !Number.isFinite(range.startMs) ||
    !Number.isFinite(range.endMs) ||
    range.startMs >= range.endMs ||
    !isAnalyticsGrain(grain)
  ) {
    failUpstream("分析查询时间区间无效");
  }
}

export function validateResolvedAnalyticsDimensionOptions(options: unknown): Choice[] {
  const issues = validateChoiceList(
    options,
    "dimension.options",
    ANALYTICS_LIMITS.maxOptionsPerDimension,
  );
  if (issues.length > 0) {
    failUpstream(`动态维度选项校验失败：${issues[0]!.message}`);
  }
  return (options as Choice[]).map(({ id, label }) => ({ id, label }));
}

export interface GuardAnalyticsDataOptions {
  /** Optional expected bounds per axisId to cross-check returned axes against resolved query windows. */
  expectedAxes?: ReadonlyMap<
    string,
    { grain?: AnalyticsGrain; startMs?: number; endMs?: number }
  >;
}

/**
 * Core guard run on every provider adapter's `AnalyticsData`.
 * - Structural, summary, or time-axis corruption throws `AppError("upstream")`.
 * - A single corrupted but identifiable panel is isolated to `kind: "unavailable"`
 *   so sibling panels remain usable.
 * - If every panel in the response fails validation (leaving zero trustworthy panels),
 *   throws `AppError("upstream")`.
 */
export function guardAnalyticsData(
  data: AnalyticsData,
  options?: GuardAnalyticsDataOptions,
): AnalyticsData {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    failUpstream("分析响应结构无效");
  }
  const raw = data as unknown as Record<string, unknown>;

  if (raw.summaryScope !== undefined && !isSummaryScope(raw.summaryScope)) {
    failUpstream("顶层摘要统计口径无效");
  }
  if (raw.summaries !== undefined) {
    const summaryIssues = validateSummaryMetrics(raw.summaries, "summaries");
    if (summaryIssues.length > 0) {
      failUpstream(`顶层摘要指标校验失败：${summaryIssues[0]!.message}`);
    }
    if (Array.isArray(raw.summaries) && raw.summaries.length > 0) {
      if (!isSummaryScope(raw.summaryScope)) {
        failUpstream("提供顶层摘要指标时必须声明 summaryScope");
      }
    }
  }

  if (!Array.isArray(raw.axes)) {
    failUpstream("分析时间轴列表缺失");
  }
  if (raw.axes.length > ANALYTICS_LIMITS.maxAxes) {
    failUpstream("分析时间轴数量超出上限");
  }
  const axesById = new Map<string, AnalyticsTimeAxis>();
  for (let i = 0; i < raw.axes.length; i++) {
    const axis = raw.axes[i];
    const axisIssues = validateAnalyticsTimeAxis(axis, `axes[${i}]`);
    if (axisIssues.length > 0) {
      failUpstream(`分析时间轴校验失败：${axisIssues[0]!.message}`);
    }
    const typedAxis = axis as AnalyticsTimeAxis;
    if (axesById.has(typedAxis.id)) {
      failUpstream(`分析时间轴标识重复：${typedAxis.id}`);
    }
    const expected = options?.expectedAxes?.get(typedAxis.id);
    if (expected) {
      if (expected.grain !== undefined && typedAxis.grain !== expected.grain) {
        failUpstream(`分析时间轴粒度与请求不一致：${typedAxis.id}`);
      }
      if (expected.startMs !== undefined && typedAxis.startMs < expected.startMs) {
        failUpstream(`分析时间轴起点越界：${typedAxis.id}`);
      }
      if (expected.endMs !== undefined && typedAxis.endMs > expected.endMs) {
        failUpstream(`分析时间轴终点越界：${typedAxis.id}`);
      }
    }
    axesById.set(typedAxis.id, typedAxis);
  }

  if (!Array.isArray(raw.sections)) {
    failUpstream("分析分区列表缺失");
  }
  if (raw.sections.length > ANALYTICS_LIMITS.maxSections) {
    failUpstream("分析分区数量超出上限");
  }

  const seenSectionIds = new Set<string>();
  const seenPanelIds = new Set<string>();
  let totalPanels = 0;
  let isolatedCount = 0;
  let trustworthyPanelCount = 0;
  const sanitizedSections: AnalyticsSection[] = [];
  const referencedAxisIds = new Set<string>();

  for (let sIdx = 0; sIdx < raw.sections.length; sIdx++) {
    const section = raw.sections[sIdx];
    if (!section || typeof section !== "object" || Array.isArray(section)) {
      failUpstream("分析分区项结构无效");
    }
    const sr = section as Record<string, unknown>;
    if (!isAnalyticsSafeId(sr.id) || seenSectionIds.has(sr.id)) {
      failUpstream("分析分区标识无效或重复");
    }
    seenSectionIds.add(sr.id);
    if (sr.title !== undefined && !isValidAnalyticsText(sr.title)) {
      failUpstream("分析分区标题无效");
    }
    if (
      typeof sr.layout !== "string" ||
      !(analyticsSectionLayouts as readonly string[]).includes(sr.layout)
    ) {
      failUpstream("分析分区排布模式无效");
    }
    if (sr.summaries !== undefined) {
      const secSummaryIssues = validateSummaryMetrics(
        sr.summaries,
        `sections[${sIdx}].summaries`,
      );
      if (secSummaryIssues.length > 0) {
        failUpstream(`分区摘要指标校验失败：${secSummaryIssues[0]!.message}`);
      }
    }
    if (!Array.isArray(sr.panels)) {
      failUpstream("分析分区面板列表无效");
    }
    totalPanels += sr.panels.length;
    if (totalPanels > ANALYTICS_LIMITS.maxPanels) {
      failUpstream("分析面板总数超出上限");
    }

    const sanitizedPanels: Panel[] = [];
    for (let pIdx = 0; pIdx < sr.panels.length; pIdx++) {
      const panel = sr.panels[pIdx];
      if (!panel || typeof panel !== "object" || Array.isArray(panel)) {
        failUpstream("分析面板项结构无效");
      }
      const pr = panel as Record<string, unknown>;
      if (!isAnalyticsSafeId(pr.id)) {
        failUpstream("分析面板标识无效");
      }
      if (seenPanelIds.has(pr.id)) {
        failUpstream(`分析面板标识重复：${pr.id}`);
      }
      seenPanelIds.add(pr.id);

      const panelIssues = validateAnalyticsPanel(
        panel,
        axesById,
        `sections[${sIdx}].panels[${pIdx}]`,
      );
      if (panelIssues.length === 0) {
        const validPanel = panel as Panel;
        sanitizedPanels.push(validPanel);
        if (validPanel.kind !== "unavailable") {
          trustworthyPanelCount += 1;
        }
        if (validPanel.kind === "time-breakdown" || validPanel.kind === "time-trend") {
          referencedAxisIds.add(validPanel.axisId);
        }
      } else {
        isolatedCount += 1;
        const unit =
          pr.unit !== undefined && validateUnit(pr.unit).length === 0
            ? (pr.unit as Unit)
            : undefined;
        const isolated: UnavailablePanel = {
          id: pr.id,
          label: isValidAnalyticsText(pr.label) ? pr.label : pr.id,
          kind: "unavailable",
          ...(unit ? { unit } : {}),
          message: "该面板数据异常，暂时无法展示",
        };
        sanitizedPanels.push(isolated);
      }
    }

    sanitizedSections.push({
      id: sr.id,
      ...(sr.title !== undefined ? { title: sr.title as string } : {}),
      layout: sr.layout as AnalyticsSection["layout"],
      ...(sr.summaries !== undefined
        ? { summaries: sr.summaries as AnalyticsSection["summaries"] }
        : {}),
      panels: sanitizedPanels,
    });
  }

  if (isolatedCount > 0 && trustworthyPanelCount === 0) {
    failUpstream("分析面板数据校验失败，暂无可信数据");
  }

  const keptAxes = (raw.axes as AnalyticsTimeAxis[]).filter(axis =>
    referencedAxisIds.has(axis.id),
  );

  return {
    ...(raw.summaryScope !== undefined
      ? { summaryScope: raw.summaryScope as AnalyticsData["summaryScope"] }
      : {}),
    ...(raw.summaries !== undefined
      ? { summaries: raw.summaries as AnalyticsData["summaries"] }
      : {}),
    axes: keptAxes,
    sections: sanitizedSections,
  };
}
