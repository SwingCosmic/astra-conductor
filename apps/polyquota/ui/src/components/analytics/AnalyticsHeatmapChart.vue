<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { extractHeatmapDailyValues } from "../../analytics/chart-state";
import {
  detectFirstDayOfWeek,
  formatBucketStateBadge,
  formatUnitValue,
} from "../../analytics/format";
import { computeCalendarHeatmap, type HeatmapCell } from "../../analytics/layout";
import type {
  AnalyticsTimeAxis,
  TimeBreakdownPanel,
  TimeTrendPanel,
  TooltipAnchor,
} from "../../analytics/types";

const GAP_PX = 4;
const WEEKDAY_COL_PX = 30;
const SHORT_SPAN_CELL_PX = 22;
const MIN_LONG_SPAN_CELL_PX = 8;

const props = defineProps<{
  panel: TimeBreakdownPanel | TimeTrendPanel;
  axis: AnalyticsTimeAxis;
  timeZone: string;
  visibleSeriesIds?: ReadonlySet<string>;
  selectedBucketIndex?: number | null;
  hoveredBucketIndex?: number | null;
  pinnedBucketIndex?: number | null;
  trendSeriesId?: string;
  /** 可选覆盖一周起始日（0=Sun..6=Sat）；省略时自动检测浏览器 locale 默认值 */
  firstDayOfWeek?: number;
}>();

const emit = defineEmits<{
  "hover-bucket": [index: number | null, anchor?: TooltipAnchor];
  "select-bucket": [index: number, anchor?: TooltipAnchor];
  "update:trendSeriesId": [seriesId: string];
}>();

const rootRef = ref<HTMLElement | null>(null);
const scrollContainer = ref<HTMLElement | null>(null);
const gridRef = ref<HTMLElement | null>(null);
const containerWidth = ref(0);
let resizeObserver: ResizeObserver | null = null;

const resolvedFirstDayOfWeek = computed(() =>
  props.firstDayOfWeek !== undefined ? props.firstDayOfWeek : detectFirstDayOfWeek(),
);

const showTrendSeriesSelector = computed(
  () => props.panel.kind === "time-trend" && props.panel.series.length > 1,
);

const effectiveTrendSeriesId = computed(() => {
  if (props.panel.kind !== "time-trend") return undefined;
  const match = props.panel.series.find(s => s.id === props.trendSeriesId);
  return match?.id ?? props.panel.series[0]?.id;
});

const dailyValues = computed(() =>
  extractHeatmapDailyValues(props.panel, props.axis, {
    visibleIds: props.visibleSeriesIds,
    trendSeriesId: effectiveTrendSeriesId.value,
  }),
);

const matrix = computed(() =>
  computeCalendarHeatmap(
    props.axis,
    dailyValues.value,
    props.timeZone,
    resolvedFirstDayOfWeek.value,
  ),
);

const cellSizePx = computed(() => {
  if (matrix.value.isShortSpan) return SHORT_SPAN_CELL_PX;
  const weeks = Math.max(1, matrix.value.weekCount);
  const avail = containerWidth.value;
  if (avail <= 0) return 12;
  // 扣除星期列宽度与所有列间固定 4px 间隙，向下取整保证每格严格等宽正方且无亚像素抖动
  const usable = avail - WEEKDAY_COL_PX - weeks * GAP_PX - 2;
  return Math.max(MIN_LONG_SPAN_CELL_PX, Math.min(20, Math.floor(usable / weeks)));
});

const activeBucketIndex = computed(
  () =>
    props.hoveredBucketIndex ??
    props.pinnedBucketIndex ??
    props.selectedBucketIndex ??
    null,
);

const dayIndexToBucket = computed(() => {
  const map = new Map<number, number>();
  for (const col of matrix.value.columns) {
    for (const cell of col) {
      if (cell.inRange && cell.bucketIndex !== null) {
        map.set(cell.dayIndex, cell.bucketIndex);
      }
    }
  }
  return map;
});

const bucketToCell = computed(() => {
  const map = new Map<number, HeatmapCell>();
  for (const col of matrix.value.columns) {
    for (const cell of col) {
      if (cell.bucketIndex !== null) map.set(cell.bucketIndex, cell);
    }
  }
  return map;
});

const flatCells = computed(() => matrix.value.columns.flat());

const monthByColumn = computed(() => {
  const map = new Map<number, string>();
  for (const item of matrix.value.monthLabels) {
    map.set(item.col, item.text);
  }
  return map;
});

function cellTitle(cell: HeatmapCell): string {
  if (!cell.inRange || cell.state === "out-of-range") return "";
  if (cell.state === "missing") return `${cell.dateKey} · 缺测`;
  const valStr = formatUnitValue(cell.value, props.panel.unit);
  const badge = formatBucketStateBadge(cell.state);
  return badge
    ? `${cell.dateKey} · ${valStr}（${badge}）`
    : `${cell.dateKey} · ${valStr}`;
}

function cellClasses(cell: HeatmapCell): Record<string, boolean> {
  return {
    "hm-cell": true,
    "hm-cell--out": !cell.inRange,
    "hm-cell--missing": cell.state === "missing",
    "hm-cell--partial": cell.state === "partial",
    [`hm-cell--l${cell.level ?? 0}`]:
      cell.inRange && cell.state !== "missing" && cell.level !== null,
    "is-active":
      cell.bucketIndex !== null && activeBucketIndex.value === cell.bucketIndex,
    "is-pinned":
      cell.bucketIndex !== null && props.pinnedBucketIndex === cell.bucketIndex,
  };
}

function computeAnchorFromElement(el: HTMLElement | null): TooltipAnchor | undefined {
  const root = rootRef.value;
  if (!el || !root) return undefined;
  const rootRect = root.getBoundingClientRect();
  const cellRect = el.getBoundingClientRect();
  return {
    x: cellRect.left - rootRect.left + cellRect.width / 2,
    y: cellRect.top - rootRect.top + cellRect.height / 2,
  };
}

function handleCellHover(cell: HeatmapCell, event: Event): void {
  if (cell.bucketIndex === null) return;
  emit(
    "hover-bucket",
    cell.bucketIndex,
    computeAnchorFromElement(event.currentTarget as HTMLElement | null),
  );
}

function handleCellClick(cell: HeatmapCell, event: Event): void {
  if (cell.bucketIndex === null) return;
  emit(
    "select-bucket",
    cell.bucketIndex,
    computeAnchorFromElement(event.currentTarget as HTMLElement | null),
  );
}

function moveDay(fromBucketIndex: number, deltaDays: number): number | null {
  const current = bucketToCell.value.get(fromBucketIndex);
  if (!current) return null;
  const targetDay = current.dayIndex + deltaDays;
  const exact = dayIndexToBucket.value.get(targetDay);
  if (exact !== undefined) return exact;

  const step = deltaDays > 0 ? 1 : -1;
  const allDays = Array.from(dayIndexToBucket.value.keys()).sort((a, b) => a - b);
  if (allDays.length === 0) return null;
  if (step > 0) {
    const next = allDays.find(d => d >= targetDay);
    return next !== undefined ? (dayIndexToBucket.value.get(next) ?? null) : null;
  }
  const prev = [...allDays].reverse().find(d => d <= targetDay);
  return prev !== undefined ? (dayIndexToBucket.value.get(prev) ?? null) : null;
}

function focusBucketCell(bucketIndex: number): void {
  void nextTick(() => {
    const targetEl = gridRef.value?.querySelector<HTMLElement>(
      `[data-bucket-index="${bucketIndex}"]`,
    );
    targetEl?.focus({ preventScroll: true });
    if (targetEl) {
      emit("hover-bucket", bucketIndex, computeAnchorFromElement(targetEl));
    }
  });
}

function handleCellKeydown(event: KeyboardEvent, cell: HeatmapCell): void {
  if (cell.bucketIndex === null) return;
  let target: number | null = null;
  if (event.key === "ArrowUp") target = moveDay(cell.bucketIndex, -1);
  else if (event.key === "ArrowDown") target = moveDay(cell.bucketIndex, 1);
  else if (event.key === "ArrowLeft") target = moveDay(cell.bucketIndex, -7);
  else if (event.key === "ArrowRight") target = moveDay(cell.bucketIndex, 7);
  else if (event.key === "Home") target = matrix.value.firstInteractiveBucket;
  else if (event.key === "End") target = matrix.value.lastInteractiveBucket;
  else return;

  event.preventDefault();
  if (target !== null) {
    const targetEl = gridRef.value?.querySelector<HTMLElement>(
      `[data-bucket-index="${target}"]`,
    );
    emit("select-bucket", target, computeAnchorFromElement(targetEl ?? null));
    focusBucketCell(target);
  }
}

function measureContainer(): void {
  if (scrollContainer.value) {
    containerWidth.value = scrollContainer.value.clientWidth;
  }
}

function alignScrollToLatest(): void {
  void nextTick(() => {
    measureContainer();
    const el = scrollContainer.value;
    if (el && el.scrollWidth > el.clientWidth) {
      el.scrollLeft = el.scrollWidth;
    }
  });
}

onMounted(() => {
  alignScrollToLatest();
  if (typeof ResizeObserver !== "undefined" && scrollContainer.value) {
    resizeObserver = new ResizeObserver(() => {
      measureContainer();
    });
    resizeObserver.observe(scrollContainer.value);
  }
});

onBeforeUnmount(() => {
  resizeObserver?.disconnect();
  resizeObserver = null;
});

watch(() => matrix.value.weekCount, alignScrollToLatest);
</script>

<template>
  <div ref="rootRef" class="analytics-heatmap">
    <!-- 左上角热度色阶图例（多系列 time-trend 并排提供单系列选择器） -->
    <div class="heatmap-toolbar">
      <div class="heatmap-legend" aria-label="热度色阶图例">
        <span class="heatmap-legend-scale">
          <span>少</span>
          <i class="hm-swatch hm-cell--l0" title="0（已确认零值）" />
          <i class="hm-swatch hm-cell--l1" title="第 1 档" />
          <i class="hm-swatch hm-cell--l2" title="第 2 档" />
          <i class="hm-swatch hm-cell--l3" title="第 3 档" />
          <i class="hm-swatch hm-cell--l4" title="第 4 档" />
          <span>多</span>
        </span>
        <span v-if="matrix.hasMissing" class="heatmap-legend-extra">
          <i class="hm-swatch hm-cell--missing" /> 缺测
        </span>
        <span v-if="matrix.hasPartial" class="heatmap-legend-extra">
          <i class="hm-swatch hm-cell--l2 hm-cell--partial" /> 进行中
        </span>
      </div>

      <div
        v-if="showTrendSeriesSelector"
        class="heatmap-series-selector"
        role="radiogroup"
        aria-label="选择热力图单一系列">
        <span class="heatmap-series-hint">单系列：</span>
        <button
          v-for="s in panel.series"
          :key="s.id"
          type="button"
          role="radio"
          class="heatmap-series-pill"
          :aria-checked="effectiveTrendSeriesId === s.id"
          :class="{ 'is-selected': effectiveTrendSeriesId === s.id }"
          @click="$emit('update:trendSeriesId', s.id)">
          {{ s.label }}
        </button>
      </div>
    </div>

    <!-- 单一统一 CSS 网格：7 行英文星期标签 + 完整 7×N 矩形格 + 底部月份标签，横纵间距严格一致 -->
    <div
      ref="scrollContainer"
      class="heatmap-scroll"
      :class="{ 'is-short-span': matrix.isShortSpan }">
      <div
        ref="gridRef"
        class="heatmap-matrix-grid"
        :class="{
          'is-short-span': matrix.isShortSpan,
          'is-long-span': !matrix.isShortSpan,
        }"
        :style="{
          '--hm-weeks': matrix.weekCount,
          '--hm-cell-size': `${cellSizePx}px`,
          '--hm-gap': `${GAP_PX}px`,
        }"
        role="grid"
        :aria-label="`${panel.label} 7 行按日日历热力图`">
        <!-- 全部 7 行英文星期缩写（按浏览器 locale 一周起始日旋转） -->
        <span
          v-for="(label, rowIdx) in matrix.weekdayLabels"
          :key="`wd-${rowIdx}`"
          class="heatmap-weekday-label"
          :style="{ gridColumn: 1, gridRow: rowIdx + 1 }"
          aria-hidden="true">
          {{ label }}
        </span>

        <!-- 完整 7×N 矩阵单元格（首尾周范围外格以低对比占位方格补齐矩形） -->
        <template v-for="cell in flatCells" :key="`${cell.col}-${cell.row}`">
          <button
            v-if="cell.inRange && cell.bucketIndex !== null"
            type="button"
            role="gridcell"
            :class="cellClasses(cell)"
            :style="{ gridColumn: cell.col + 2, gridRow: cell.row + 1 }"
            :data-bucket-index="cell.bucketIndex"
            :data-col="cell.col"
            :data-row="cell.row"
            :data-date="cell.dateKey"
            :data-level="cell.level ?? 'missing'"
            :aria-label="cellTitle(cell)"
            :aria-selected="activeBucketIndex === cell.bucketIndex"
            :tabindex="
              activeBucketIndex === cell.bucketIndex ||
              (activeBucketIndex === null &&
                cell.bucketIndex === matrix.lastInteractiveBucket)
                ? 0
                : -1
            "
            @mouseenter="handleCellHover(cell, $event)"
            @mouseleave="$emit('hover-bucket', null)"
            @focus="handleCellHover(cell, $event)"
            @click.stop="handleCellClick(cell, $event)"
            @keydown="handleCellKeydown($event, cell)" />
          <span
            v-else-if="cell.inRange"
            role="gridcell"
            :class="cellClasses(cell)"
            :style="{ gridColumn: cell.col + 2, gridRow: cell.row + 1 }"
            :data-col="cell.col"
            :data-row="cell.row"
            :data-date="cell.dateKey"
            data-level="missing"
            :aria-label="cellTitle(cell)" />
          <span
            v-else
            class="hm-cell hm-cell--out"
            :style="{ gridColumn: cell.col + 2, gridRow: cell.row + 1 }"
            :data-col="cell.col"
            :data-row="cell.row"
            data-state="out-of-range"
            aria-hidden="true" />
        </template>

        <!-- 底部月份标签（与对应周列对齐） -->
        <span
          v-for="(_, colIdx) in matrix.columns"
          :key="`month-${colIdx}`"
          class="heatmap-month-slot"
          :style="{ gridColumn: colIdx + 2, gridRow: 8 }"
          aria-hidden="true">
          {{ monthByColumn.get(colIdx) ?? "" }}
        </span>
      </div>
    </div>
  </div>
</template>
