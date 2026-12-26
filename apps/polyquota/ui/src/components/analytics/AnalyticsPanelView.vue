<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import {
  buildSeriesStyleMap,
  CHART_TYPE_LABELS,
  computeBreakdownBucketStats,
  computeCategoryBreakdownSummary,
  computeTimeBreakdownSummary,
  resolveActiveChart,
  resolveAllowedCharts,
} from "../../analytics/chart-state";
import {
  formatBucketLabel,
  formatBucketStateBadge,
  formatSharePercent,
  formatUnitValue,
} from "../../analytics/format";
import { computePieLayout, type PieInputItem } from "../../analytics/layout";
import type {
  AnalyticsTimeAxis,
  ChartType,
  DataPanel,
  Panel,
  TimePanel,
  TooltipAnchor,
} from "../../analytics/types";
import AnalyticsBarChart from "./AnalyticsBarChart.vue";
import AnalyticsHeatmapChart from "./AnalyticsHeatmapChart.vue";
import AnalyticsLineChart from "./AnalyticsLineChart.vue";
import AnalyticsPieChart from "./AnalyticsPieChart.vue";

const PAGE_SIZE = 50;

const props = defineProps<{
  panel: Panel;
  axis: AnalyticsTimeAxis | null;
  timeZone: string;
  rememberedChart?: ChartType;
  visibleSeriesIds?: ReadonlySet<string>;
  selectedBucketIndex?: number | null;
  hoveredBucketIndex?: number | null;
  pinnedBucketIndex?: number | null;
  trendSeriesId?: string;
  firstDayOfWeek?: number;
}>();

const emit = defineEmits<{
  "change-chart": [chart: ChartType];
  "toggle-series": [seriesId: string];
  "reset-series": [];
  "select-all-series": [];
  "hover-bucket": [index: number | null];
  "select-bucket": [index: number];
  "unpin-bucket": [];
  "update:trendSeriesId": [seriesId: string];
}>();

const showTable = ref(false);
const tablePage = ref(1);
const hoveredCategoryId = ref<string | null>(null);
const pinnedCategoryId = ref<string | null>(null);

const stageRef = ref<HTMLElement | null>(null);
const tooltipRef = ref<HTMLElement | null>(null);
const tooltipAnchor = ref<TooltipAnchor>({ x: 0, y: 0 });
const tooltipStyle = ref<Record<string, string>>({ left: "12px", top: "12px" });
const localHoverActive = ref(false);

const dataPanel = computed<DataPanel | null>(() => {
  if (props.panel.kind === "empty" || props.panel.kind === "unavailable") return null;
  return props.panel;
});

const timePanel = computed<TimePanel | null>(() => {
  if (props.panel.kind === "time-breakdown" || props.panel.kind === "time-trend") {
    return props.panel;
  }
  return null;
});

const allowedCharts = computed<ChartType[]>(() =>
  dataPanel.value ? resolveAllowedCharts(dataPanel.value, props.axis) : [],
);

const activeChart = computed<ChartType>(() =>
  dataPanel.value
    ? resolveActiveChart(dataPanel.value, props.axis, props.rememberedChart)
    : "bar",
);

const styleMap = computed(() => {
  if (!dataPanel.value) return new Map();
  if (
    dataPanel.value.kind === "time-breakdown" ||
    dataPanel.value.kind === "time-trend"
  ) {
    return buildSeriesStyleMap(dataPanel.value.series);
  }
  return buildSeriesStyleMap(dataPanel.value.items);
});

/**
 * 热力图模式下不在左上角渲染系列 chips（由热力图自带左上角热度色阶图例），
 * 饼图自带右侧分项列表也不重复渲染系列图例。
 */
const showLegend = computed(() => {
  if (!timePanel.value || timePanel.value.series.length <= 1) return false;
  if (activeChart.value === "pie") return false;
  if (activeChart.value === "calendar-heatmap") return false;
  return true;
});

const hasHiddenSeries = computed(() => {
  if (!timePanel.value || !props.visibleSeriesIds) return false;
  return props.visibleSeriesIds.size < timePanel.value.series.length;
});

const breakdownSummary = computed(() => {
  if (props.panel.kind !== "time-breakdown" || !props.axis) return null;
  return computeTimeBreakdownSummary(props.panel, props.axis, props.visibleSeriesIds);
});

const categorySummary = computed(() => {
  if (props.panel.kind !== "category-breakdown") return null;
  return computeCategoryBreakdownSummary(props.panel);
});

const panelSummaryText = computed(() => {
  if (breakdownSummary.value && props.panel.kind === "time-breakdown") {
    const s = breakdownSummary.value;
    if (s.total === null) return s.label;
    const parts: string[] = [];
    if (s.missingCount > 0) parts.push(`${s.missingCount} 个缺测`);
    if (s.partialCount > 0) parts.push(`${s.partialCount} 个进行中`);
    if (s.incompleteCount > 0) parts.push(`${s.incompleteCount} 个分项不全`);
    const note = parts.length ? `（含 ${parts.join("、")}）` : "";
    return `${s.label}：${formatUnitValue(s.total, props.panel.unit)}${note}`;
  }
  if (categorySummary.value && props.panel.kind === "category-breakdown") {
    const s = categorySummary.value;
    if (s.total === null) return s.label;
    const note = s.missingCount > 0 ? `（含 ${s.missingCount} 项缺测）` : "";
    return `${s.label}：${formatUnitValue(s.total, props.panel.unit)}${note}`;
  }
  if (dataPanel.value?.unit.label) {
    return `单位：${dataPanel.value.unit.label}`;
  }
  return null;
});

/** 区间级附注汇总（如「区间缓存命中率 94.1%」）直接展示在面板头部元数据区。 */
const headerAnnotationSummaries = computed(() => {
  const panel = timePanel.value;
  if (!panel?.annotations?.length) return [];
  return panel.annotations
    .filter(ann => ann.summaryValue !== undefined && ann.summaryValue !== null)
    .map(ann => ({
      id: ann.id,
      text: `区间${ann.label} ${formatUnitValue(ann.summaryValue!, ann.unit)}`,
    }));
});

const pieItems = computed<PieInputItem[]>(() => {
  if (props.panel.kind === "category-breakdown") {
    return props.panel.items.map(item => ({
      id: item.id,
      label: item.label,
      value: item.value,
      color: styleMap.value.get(item.id)?.color ?? "var(--chart-series-1)",
    }));
  }
  if (props.panel.kind === "time-breakdown" && breakdownSummary.value) {
    const hasComplete = breakdownSummary.value.completeCount > 0;
    return props.panel.series.map(s => ({
      id: s.id,
      label: s.label,
      value: hasComplete ? (breakdownSummary.value!.seriesTotals.get(s.id) ?? 0) : null,
      color: styleMap.value.get(s.id)?.color ?? "var(--chart-series-1)",
    }));
  }
  return [];
});

const pieSummaryLabel = computed(() => {
  if (props.panel.kind === "category-breakdown") {
    return categorySummary.value?.label ?? "合计";
  }
  if (props.panel.kind === "time-breakdown") {
    return breakdownSummary.value?.label ?? "合计";
  }
  return "合计";
});

// 浮动 Tooltip 仅在悬停/聚焦或点击固定时展示（不再固定占用底部空间）
const tooltipBucketIndex = computed<number | null>(() => {
  if (activeChart.value === "pie") return null;
  if (!timePanel.value || !props.axis) return null;
  if (
    localHoverActive.value &&
    props.hoveredBucketIndex !== null &&
    props.hoveredBucketIndex !== undefined
  ) {
    return props.hoveredBucketIndex;
  }
  if (props.pinnedBucketIndex !== null && props.pinnedBucketIndex !== undefined) {
    return props.pinnedBucketIndex;
  }
  return null;
});

const tooltipBucketData = computed(() => {
  const panel = timePanel.value;
  const axis = props.axis;
  const idx = tooltipBucketIndex.value;
  if (!panel || !axis || idx === null || idx < 0 || idx >= axis.buckets.length) {
    return null;
  }
  const bucket = axis.buckets[idx]!;
  const label = formatBucketLabel(bucket, axis.grain, props.timeZone, "detail");
  const badge = formatBucketStateBadge(bucket.state);
  const breakdownStats =
    panel.kind === "time-breakdown"
      ? computeBreakdownBucketStats(panel, axis, idx, props.visibleSeriesIds)
      : null;

  const seriesRows = panel.series.map(s => {
    const raw = bucket.state === "missing" ? null : (s.values[idx] ?? null);
    const share =
      breakdownStats?.complete && breakdownStats.fullTotal && raw !== null
        ? formatSharePercent(raw, breakdownStats.fullTotal)
        : null;
    const segments = s.segments?.map(seg => {
      const sv = bucket.state === "missing" ? null : (seg.values[idx] ?? null);
      return {
        id: seg.id,
        label: seg.label,
        formatted: sv === null ? "缺测" : formatUnitValue(sv, panel.unit),
      };
    });
    return {
      id: s.id,
      label: s.label,
      color: styleMap.value.get(s.id)?.color ?? "var(--chart-series-1)",
      isMissing: raw === null,
      formatted: raw === null ? "缺测" : formatUnitValue(raw, panel.unit),
      share,
      segments,
      hidden:
        activeChart.value !== "calendar-heatmap" && props.visibleSeriesIds
          ? !props.visibleSeriesIds.has(s.id)
          : false,
    };
  });

  const annotations = (panel.annotations ?? []).map(ann => {
    const val = bucket.state === "missing" ? null : (ann.values[idx] ?? null);
    return {
      id: ann.id,
      label: ann.label,
      formatted: val === null ? "—" : formatUnitValue(val, ann.unit),
    };
  });

  return {
    bucketIndex: idx,
    label,
    state: bucket.state,
    badge,
    isPinned: props.pinnedBucketIndex === idx,
    breakdownTotal:
      breakdownStats?.complete && breakdownStats.fullTotal !== null
        ? formatUnitValue(breakdownStats.fullTotal, panel.unit)
        : null,
    incompleteBreakdown:
      panel.kind === "time-breakdown" &&
      bucket.state !== "missing" &&
      breakdownStats !== null &&
      !breakdownStats.complete,
    seriesRows,
    annotations,
  };
});

const tooltipCategoryId = computed(
  () => hoveredCategoryId.value ?? pinnedCategoryId.value,
);

const tooltipCategoryData = computed(() => {
  const targetId = tooltipCategoryId.value;
  if (!targetId || !dataPanel.value) return null;

  if (activeChart.value === "pie") {
    const layout = computePieLayout(pieItems.value);
    const slice = layout.slices.find(s => s.id === targetId);
    if (slice) {
      return {
        id: slice.id,
        label: slice.label,
        color: slice.color,
        formatted: formatUnitValue(slice.value, dataPanel.value.unit),
        share: `${(slice.share * 100).toFixed(1)}%`,
        isPinned: pinnedCategoryId.value === targetId,
        annotations: [] as { id: string; label: string; formatted: string }[],
      };
    }
    const item = layout.listItems.find(i => i.id === targetId);
    if (!item) return null;
    return {
      id: item.id,
      label: item.label,
      color: item.color,
      formatted:
        item.value === null ? "缺测" : formatUnitValue(item.value, dataPanel.value.unit),
      share:
        item.value !== null && layout.total > 0
          ? formatSharePercent(item.value, layout.total)
          : null,
      isPinned: pinnedCategoryId.value === targetId,
      annotations: [] as { id: string; label: string; formatted: string }[],
    };
  }

  if (
    dataPanel.value.kind === "category-breakdown" ||
    dataPanel.value.kind === "category-metric"
  ) {
    const item = dataPanel.value.items.find(i => i.id === targetId);
    if (!item) return null;
    const share =
      dataPanel.value.kind === "category-breakdown" && categorySummary.value?.total
        ? formatSharePercent(item.value, categorySummary.value.total)
        : null;
    return {
      id: item.id,
      label: item.label,
      color: styleMap.value.get(item.id)?.color ?? "var(--chart-series-1)",
      formatted:
        item.value === null ? "缺测" : formatUnitValue(item.value, dataPanel.value.unit),
      share,
      isPinned: pinnedCategoryId.value === targetId,
      annotations: (item.annotations ?? []).map(a => ({
        id: a.id,
        label: a.label,
        formatted: formatUnitValue(a.value, a.unit),
      })),
    };
  }
  return null;
});

const tooltipVisible = computed(() =>
  Boolean(tooltipBucketData.value || tooltipCategoryData.value),
);

const tooltipPinned = computed(() =>
  Boolean(tooltipBucketData.value?.isPinned || tooltipCategoryData.value?.isPinned),
);

function updateTooltipPosition(): void {
  void nextTick(() => {
    const stage = stageRef.value;
    const tip = tooltipRef.value;
    if (!stage || !tip) return;
    const stageW = stage.clientWidth;
    const stageH = stage.clientHeight;
    const tipW = tip.offsetWidth || 240;
    const tipH = tip.offsetHeight || 110;
    if (stageW <= 0 || stageH <= 0) {
      tooltipStyle.value = { left: "12px", top: "12px" };
      return;
    }

    const { x, y } = tooltipAnchor.value;
    const pad = 8;
    const gap = 14;

    // 水平方向优先右侧，超出边界时自动翻转到左侧，并限制在容器范围内
    let left = x + gap;
    if (left + tipW > stageW - pad) {
      left = x - tipW - gap;
    }
    left = Math.max(pad, Math.min(stageW - tipW - pad, left));

    // 垂直方向优先锚点上方偏齐，超出顶部时自动翻转至下方，不遮挡目标元素
    let top = y - tipH - 10;
    if (top < pad) {
      top = y + 14;
    }
    if (top + tipH > stageH - pad) {
      top = Math.max(pad, stageH - tipH - pad);
    }

    tooltipStyle.value = {
      left: `${Math.round(left)}px`,
      top: `${Math.round(top)}px`,
    };
  });
}

watch(
  [tooltipVisible, tooltipBucketIndex, tooltipCategoryId, tooltipAnchor],
  ([visible]) => {
    if (visible) updateTooltipPosition();
  },
  { flush: "post" },
);

function onChartHoverBucket(index: number | null, anchor?: TooltipAnchor): void {
  localHoverActive.value = index !== null;
  if (anchor) tooltipAnchor.value = anchor;
  emit("hover-bucket", index);
}

function onChartSelectBucket(index: number, anchor?: TooltipAnchor): void {
  if (anchor) tooltipAnchor.value = anchor;
  emit("select-bucket", index);
}

function onChartHoverCategory(id: string | null, anchor?: TooltipAnchor): void {
  hoveredCategoryId.value = id;
  if (anchor) tooltipAnchor.value = anchor;
}

function onChartSelectCategory(id: string | null, anchor?: TooltipAnchor): void {
  pinnedCategoryId.value = pinnedCategoryId.value === id ? null : id;
  if (anchor) tooltipAnchor.value = anchor;
}

function handleDocumentClick(event: MouseEvent): void {
  const stage = stageRef.value;
  if (!stage) return;
  if (stage.contains(event.target as Node)) return;
  if (pinnedCategoryId.value !== null) pinnedCategoryId.value = null;
  if (props.pinnedBucketIndex !== null && props.pinnedBucketIndex !== undefined) {
    emit("unpin-bucket");
  }
}

watch(activeChart, () => {
  localHoverActive.value = false;
  hoveredCategoryId.value = null;
  pinnedCategoryId.value = null;
});

onMounted(() => {
  if (typeof document !== "undefined") {
    document.addEventListener("click", handleDocumentClick);
  }
});

onBeforeUnmount(() => {
  if (typeof document !== "undefined") {
    document.removeEventListener("click", handleDocumentClick);
  }
});

// 可读数据表（超过 100 行按 50 行分页）
interface TableRow {
  key: string;
  cells: string[];
}

const tableModel = computed(() => {
  const panel = dataPanel.value;
  if (!panel) return { headers: [] as string[], rows: [] as TableRow[] };

  if (panel.kind === "time-breakdown" || panel.kind === "time-trend") {
    const axis = props.axis;
    if (!axis) return { headers: [] as string[], rows: [] as TableRow[] };
    const headers = [
      "时段",
      "状态",
      ...panel.series.map(s => `${s.label} (${panel.unit.label || panel.unit.kind})`),
    ];
    if (panel.kind === "time-breakdown") {
      headers.push(`合计 (${panel.unit.label || panel.unit.kind})`);
    }
    for (const ann of panel.annotations ?? []) {
      headers.push(`${ann.label} (${ann.unit.label || ann.unit.kind})`);
    }

    const rows: TableRow[] = axis.buckets.map((bucket, idx) => {
      const stateText =
        bucket.state === "missing"
          ? "缺测"
          : bucket.state === "partial"
            ? "进行中"
            : "已结束";
      const cells = [
        formatBucketLabel(bucket, axis.grain, props.timeZone, "detail"),
        stateText,
      ];
      for (const s of panel.series) {
        const val = bucket.state === "missing" ? null : (s.values[idx] ?? null);
        cells.push(val === null ? "缺测" : formatUnitValue(val, panel.unit));
      }
      if (panel.kind === "time-breakdown") {
        const stats = computeBreakdownBucketStats(panel, axis, idx);
        cells.push(
          stats.complete && stats.fullTotal !== null
            ? formatUnitValue(stats.fullTotal, panel.unit)
            : "缺测/不全",
        );
      }
      for (const ann of panel.annotations ?? []) {
        const val = bucket.state === "missing" ? null : (ann.values[idx] ?? null);
        cells.push(val === null ? "—" : formatUnitValue(val, ann.unit));
      }
      return { key: `b-${idx}`, cells };
    });

    return { headers, rows };
  }

  const isBreakdown = panel.kind === "category-breakdown";
  const summary = isBreakdown ? computeCategoryBreakdownSummary(panel) : null;
  const headers = [
    "分类",
    `数值 (${panel.unit.label || panel.unit.kind})`,
    ...(isBreakdown ? ["占比"] : []),
  ];
  const rows: TableRow[] = panel.items.map(item => {
    const isMissing = item.value === null || !Number.isFinite(item.value);
    const cells = [
      item.label,
      isMissing ? "缺测" : formatUnitValue(item.value, panel.unit),
    ];
    if (isBreakdown) {
      cells.push(
        !isMissing && summary?.total
          ? (formatSharePercent(item.value, summary.total) ?? "—")
          : "—",
      );
    }
    return { key: item.id, cells };
  });
  return { headers, rows };
});

const needsPagination = computed(() => tableModel.value.rows.length > 100);
const totalPages = computed(() =>
  needsPagination.value
    ? Math.max(1, Math.ceil(tableModel.value.rows.length / PAGE_SIZE))
    : 1,
);

watch(
  () => tableModel.value.rows.length,
  () => {
    tablePage.value = 1;
  },
);

const visibleTableRows = computed(() => {
  if (!needsPagination.value) return tableModel.value.rows;
  const start = (tablePage.value - 1) * PAGE_SIZE;
  return tableModel.value.rows.slice(start, start + PAGE_SIZE);
});
</script>

<template>
  <article class="analytics-panel" :data-panel-id="panel.id">
    <div class="analytics-panel-toolbar">
      <div class="analytics-panel-title">
        <h4>{{ panel.label }}</h4>
        <span v-if="panelSummaryText" class="analytics-panel-summary-tag">
          {{ panelSummaryText }}
        </span>
        <span
          v-for="ann in headerAnnotationSummaries"
          :key="ann.id"
          class="analytics-panel-meta-pill tabular-nums">
          {{ ann.text }}
        </span>
      </div>

      <div v-if="dataPanel" class="analytics-panel-actions">
        <div
          v-if="allowedCharts.length > 1"
          class="chart-switcher"
          role="group"
          :aria-label="`${panel.label} 图表类型切换`">
          <button
            v-for="chart in allowedCharts"
            :key="chart"
            type="button"
            :data-chart-type="chart"
            :class="{ 'is-active': activeChart === chart }"
            :aria-pressed="activeChart === chart"
            @click="$emit('change-chart', chart)">
            {{ CHART_TYPE_LABELS[chart] }}
          </button>
        </div>

        <button
          type="button"
          class="table-toggle-btn"
          :class="{ 'is-active': showTable }"
          :aria-expanded="showTable"
          @click="showTable = !showTable">
          {{ showTable ? "隐藏表格" : "查看表格" }}
        </button>
      </div>
    </div>

    <!-- 空态与局部不可用态 -->
    <div v-if="panel.kind === 'empty'" class="analytics-state-box" role="status">
      <strong>{{
        panel.reason === "not-reported"
          ? "该类别当前未上报"
          : "当前筛选范围内暂无用量数据"
      }}</strong>
      <p>可切换时间范围或筛选条件查看其他统计时段。</p>
    </div>

    <div
      v-else-if="panel.kind === 'unavailable'"
      class="analytics-state-box"
      role="alert">
      <strong>该面板暂不可用</strong>
      <p>{{ panel.message }}</p>
    </div>

    <template v-else-if="dataPanel">
      <!-- 多系列图例显隐控制（热力图与饼图模式隐藏，避免与热力图色阶重复） -->
      <div
        v-if="showLegend && timePanel"
        class="analytics-legend"
        role="group"
        :aria-label="`${panel.label} 系列图例`">
        <button
          v-for="s in timePanel.series"
          :key="s.id"
          type="button"
          class="legend-item"
          :class="{ 'is-hidden': visibleSeriesIds && !visibleSeriesIds.has(s.id) }"
          :aria-pressed="!visibleSeriesIds || visibleSeriesIds.has(s.id)"
          @click="$emit('toggle-series', s.id)">
          <i
            class="series-dot"
            :style="{ backgroundColor: styleMap.get(s.id)?.color }"
            aria-hidden="true" />
          <span>{{ s.label }}</span>
        </button>
        <button
          v-if="hasHiddenSeries"
          type="button"
          class="legend-reset-btn"
          @click="$emit('select-all-series')">
          全选
        </button>
        <button
          v-if="
            timePanel.defaultVisibleSeriesCount &&
            timePanel.series.length > timePanel.defaultVisibleSeriesCount
          "
          type="button"
          class="legend-reset-btn"
          @click="$emit('reset-series')">
          重置默认
        </button>
      </div>

      <!-- 图表舞台 + 浮动 Tooltip（悬停/聚焦预览，点击固定，自动翻转不遮挡） -->
      <div ref="stageRef" class="analytics-chart-stage">
        <AnalyticsBarChart
          v-if="activeChart === 'bar'"
          :panel="dataPanel"
          :axis="axis"
          :time-zone="timeZone"
          :visible-series-ids="visibleSeriesIds"
          :selected-bucket-index="selectedBucketIndex"
          :hovered-bucket-index="hoveredBucketIndex"
          :pinned-bucket-index="pinnedBucketIndex"
          :selected-category-id="pinnedCategoryId"
          @hover-bucket="onChartHoverBucket"
          @select-bucket="onChartSelectBucket"
          @hover-category="onChartHoverCategory"
          @select-category="onChartSelectCategory" />

        <AnalyticsLineChart
          v-else-if="activeChart === 'line' && timePanel && axis"
          :panel="timePanel"
          :axis="axis"
          :time-zone="timeZone"
          :visible-series-ids="visibleSeriesIds"
          :selected-bucket-index="selectedBucketIndex"
          :hovered-bucket-index="hoveredBucketIndex"
          :pinned-bucket-index="pinnedBucketIndex"
          @hover-bucket="onChartHoverBucket"
          @select-bucket="onChartSelectBucket" />

        <AnalyticsPieChart
          v-else-if="activeChart === 'pie'"
          :items="pieItems"
          :unit="dataPanel.unit"
          :label="dataPanel.label"
          :summary-label="pieSummaryLabel"
          :selected-id="pinnedCategoryId"
          @hover="onChartHoverCategory"
          @select="onChartSelectCategory" />

        <AnalyticsHeatmapChart
          v-else-if="activeChart === 'calendar-heatmap' && timePanel && axis"
          :panel="timePanel"
          :axis="axis"
          :time-zone="timeZone"
          :visible-series-ids="visibleSeriesIds"
          :selected-bucket-index="selectedBucketIndex"
          :hovered-bucket-index="hoveredBucketIndex"
          :pinned-bucket-index="pinnedBucketIndex"
          :trend-series-id="trendSeriesId"
          :first-day-of-week="firstDayOfWeek"
          @hover-bucket="onChartHoverBucket"
          @select-bucket="onChartSelectBucket"
          @update:trend-series-id="$emit('update:trendSeriesId', $event)" />

        <!-- 浮动 Tooltip -->
        <div
          v-if="tooltipVisible"
          ref="tooltipRef"
          class="analytics-floating-tooltip"
          :class="{ 'is-pinned': tooltipPinned }"
          :style="tooltipStyle"
          :role="tooltipPinned ? 'status' : 'tooltip'"
          data-role="analytics-tooltip"
          @click.stop>
          <template v-if="tooltipBucketData">
            <div class="tooltip-head">
              <strong>{{ tooltipBucketData.label }}</strong>
              <span
                v-if="tooltipBucketData.badge"
                class="analytics-detail-badge"
                :class="`is-${tooltipBucketData.state}`">
                {{ tooltipBucketData.badge }}
              </span>
              <span v-if="tooltipBucketData.isPinned" class="analytics-detail-badge">
                已固定
              </span>
            </div>

            <div
              v-if="tooltipBucketData.breakdownTotal"
              class="tooltip-total tabular-nums">
              <span>合计</span>
              <strong>{{ tooltipBucketData.breakdownTotal }}</strong>
            </div>
            <div v-else-if="tooltipBucketData.incompleteBreakdown" class="tooltip-note">
              部分分项缺测，不计算合计与占比
            </div>

            <ul class="tooltip-list">
              <li
                v-for="row in tooltipBucketData.seriesRows"
                :key="row.id"
                class="tooltip-row"
                :style="{ opacity: row.hidden ? 0.5 : 1 }">
                <span class="tooltip-row-name">
                  <i
                    class="series-dot"
                    :style="{ backgroundColor: row.color }"
                    aria-hidden="true" />
                  <span>{{ row.label }}</span>
                </span>
                <span class="tooltip-row-val tabular-nums">
                  <strong>{{ row.formatted }}</strong>
                  <span v-if="row.share" class="tooltip-share">{{ row.share }}</span>
                </span>
                <div v-if="row.segments?.length" class="tooltip-segments">
                  <span v-for="seg in row.segments" :key="seg.id">
                    {{ seg.label }} {{ seg.formatted }}
                  </span>
                </div>
              </li>
            </ul>

            <div v-if="tooltipBucketData.annotations.length" class="tooltip-annotations">
              <div
                v-for="ann in tooltipBucketData.annotations"
                :key="ann.id"
                class="tooltip-ann-row tabular-nums">
                <span>{{ ann.label }}</span>
                <strong>{{ ann.formatted }}</strong>
              </div>
            </div>
          </template>

          <template v-else-if="tooltipCategoryData">
            <div class="tooltip-head">
              <span class="tooltip-row-name">
                <i
                  class="series-dot"
                  :style="{ backgroundColor: tooltipCategoryData.color }"
                  aria-hidden="true" />
                <strong>{{ tooltipCategoryData.label }}</strong>
              </span>
              <span v-if="tooltipCategoryData.isPinned" class="analytics-detail-badge">
                已固定
              </span>
            </div>
            <div class="tooltip-total tabular-nums">
              <span>数值</span>
              <span>
                <strong>{{ tooltipCategoryData.formatted }}</strong>
                <span v-if="tooltipCategoryData.share" class="tooltip-share">
                  ({{ tooltipCategoryData.share }})
                </span>
              </span>
            </div>
            <div
              v-if="tooltipCategoryData.annotations.length"
              class="tooltip-annotations">
              <div
                v-for="ann in tooltipCategoryData.annotations"
                :key="ann.id"
                class="tooltip-ann-row tabular-nums">
                <span>{{ ann.label }}</span>
                <strong>{{ ann.formatted }}</strong>
              </div>
            </div>
          </template>
        </div>
      </div>

      <!-- 可读数据表（超过 100 行按 50 行分页） -->
      <div v-if="showTable" class="analytics-table-wrap">
        <table class="analytics-data-table">
          <thead>
            <tr>
              <th v-for="header in tableModel.headers" :key="header" scope="col">
                {{ header }}
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in visibleTableRows" :key="row.key">
              <td v-for="(cell, cIdx) in row.cells" :key="cIdx">{{ cell }}</td>
            </tr>
          </tbody>
        </table>
        <div v-if="needsPagination" class="analytics-table-pager">
          <span>
            共 {{ tableModel.rows.length }} 行 · 第 {{ tablePage }} /
            {{ totalPages }} 页（每页 {{ PAGE_SIZE }} 行）
          </span>
          <div>
            <button
              type="button"
              class="table-toggle-btn"
              :disabled="tablePage <= 1"
              @click="tablePage -= 1">
              上一页
            </button>
            <button
              type="button"
              class="table-toggle-btn"
              :disabled="tablePage >= totalPages"
              @click="tablePage += 1">
              下一页
            </button>
          </div>
        </div>
      </div>
    </template>
  </article>
</template>
