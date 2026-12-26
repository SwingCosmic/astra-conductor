<script setup lang="ts">
import { computed, ref } from "vue";
import {
  buildSeriesStyleMap,
  computeBreakdownBucketStats,
  computeCategoryBreakdownSummary,
  getVisibleSeries,
  segmentShadeColor,
} from "../../analytics/chart-state";
import {
  formatAxisTickValue,
  formatBucketLabel,
  formatSharePercent,
  formatUnitValue,
} from "../../analytics/format";
import {
  computeNiceScale,
  hitTestBucketIndex,
  selectXAxisTickIndices,
} from "../../analytics/layout";
import type {
  AnalyticsTimeAxis,
  CategoryBreakdownPanel,
  CategoryMetricPanel,
  TimeBreakdownPanel,
  TimeTrendPanel,
  TooltipAnchor,
} from "../../analytics/types";

const props = defineProps<{
  panel:
    | TimeBreakdownPanel
    | TimeTrendPanel
    | CategoryBreakdownPanel
    | CategoryMetricPanel;
  axis: AnalyticsTimeAxis | null;
  timeZone: string;
  visibleSeriesIds?: ReadonlySet<string>;
  selectedBucketIndex?: number | null;
  hoveredBucketIndex?: number | null;
  pinnedBucketIndex?: number | null;
  selectedCategoryId?: string | null;
}>();

const emit = defineEmits<{
  "hover-bucket": [index: number | null, anchor?: TooltipAnchor];
  "select-bucket": [index: number, anchor?: TooltipAnchor];
  "hover-category": [id: string | null, anchor?: TooltipAnchor];
  "select-category": [id: string, anchor?: TooltipAnchor];
}>();

const rootRef = ref<HTMLElement | null>(null);
const svgRef = ref<SVGSVGElement | null>(null);
const patternId = `analytics-partial-hatch-${Math.random().toString(36).slice(2, 9)}`;

const isCategoryPanel = computed(
  () =>
    props.panel.kind === "category-breakdown" || props.panel.kind === "category-metric",
);

const timePanel = computed(() =>
  props.panel.kind === "time-breakdown" || props.panel.kind === "time-trend"
    ? props.panel
    : null,
);

const categoryPanel = computed(() =>
  props.panel.kind === "category-breakdown" || props.panel.kind === "category-metric"
    ? props.panel
    : null,
);

const styleMap = computed(() =>
  timePanel.value
    ? buildSeriesStyleMap(timePanel.value.series)
    : categoryPanel.value
      ? buildSeriesStyleMap(categoryPanel.value.items)
      : new Map(),
);

const visibleSeries = computed(() =>
  timePanel.value ? getVisibleSeries(timePanel.value.series, props.visibleSeriesIds) : [],
);

const hasSegments = computed(
  () =>
    timePanel.value?.kind === "time-breakdown" &&
    visibleSeries.value.some(s => (s.segments?.length ?? 0) > 0),
);

const bucketCount = computed(() => props.axis?.buckets.length ?? 0);
const isDense = computed(() => bucketCount.value > 120);

const activeBucketIndex = computed(
  () =>
    props.hoveredBucketIndex ??
    props.pinnedBucketIndex ??
    props.selectedBucketIndex ??
    null,
);

// SVG 视口几何常量
const VIEW_W = 720;
const VIEW_H = 236;
const PAD_LEFT = 56;
const PAD_RIGHT = 14;
const PAD_TOP = 14;
const PAD_BOTTOM = 30;
const PLOT_W = VIEW_W - PAD_LEFT - PAD_RIGHT;
const PLOT_H = VIEW_H - PAD_TOP - PAD_BOTTOM;

const scaleValues = computed(() => {
  const panel = timePanel.value;
  const axis = props.axis;
  if (!panel || !axis) return [0];
  const values: number[] = [];

  if (panel.kind === "time-breakdown") {
    for (let i = 0; i < axis.buckets.length; i += 1) {
      const stats = computeBreakdownBucketStats(panel, axis, i, props.visibleSeriesIds);
      if (!stats.complete) continue;
      if (hasSegments.value) {
        for (const s of visibleSeries.value) {
          const v = s.values[i];
          if (v !== null && v !== undefined && Number.isFinite(v)) values.push(v);
        }
      } else if (stats.visibleTotal !== null) {
        values.push(stats.visibleTotal);
      }
    }
  } else {
    for (const s of visibleSeries.value) {
      for (let i = 0; i < axis.buckets.length; i += 1) {
        if (axis.buckets[i]?.state === "missing") continue;
        const v = s.values[i];
        if (v !== null && v !== undefined && Number.isFinite(v)) values.push(v);
      }
    }
  }
  return values.length > 0 ? values : [0];
});

const yScale = computed(() =>
  computeNiceScale(scaleValues.value, {
    targetTicks: 4,
    forceZeroBase: timePanel.value?.kind === "time-breakdown",
  }),
);

function mapY(value: number): number {
  const range = yScale.value.max - yScale.value.min || 1;
  return PAD_TOP + PLOT_H - ((value - yScale.value.min) / range) * PLOT_H;
}

const yZero = computed(() => mapY(0));

interface BarRect {
  key: string;
  bucketIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
  fill: string;
  partial: boolean;
}

interface MissingSlot {
  index: number;
  x: number;
  width: number;
}

const barGeometry = computed(() => {
  const panel = timePanel.value;
  const axis = props.axis;
  if (!panel || !axis || axis.buckets.length === 0) {
    return {
      rects: [] as BarRect[],
      missingSlots: [] as MissingSlot[],
      slotWidth: 0,
      topYByBucket: new Map<number, number>(),
    };
  }

  const n = axis.buckets.length;
  const slotWidth = PLOT_W / n;
  const gap = isDense.value ? 0 : Math.min(8, Math.max(1.5, slotWidth * 0.22));
  const usableWidth = Math.max(1, slotWidth - gap);
  const rects: BarRect[] = [];
  const missingSlots: MissingSlot[] = [];
  const topYByBucket = new Map<number, number>();

  const recordTopY = (idx: number, y: number) => {
    const prev = topYByBucket.get(idx);
    if (prev === undefined || y < prev) topYByBucket.set(idx, y);
  };

  if (panel.kind === "time-breakdown") {
    for (let i = 0; i < n; i += 1) {
      const bucket = axis.buckets[i]!;
      const stats = computeBreakdownBucketStats(panel, axis, i, props.visibleSeriesIds);
      const slotX = PAD_LEFT + i * slotWidth + gap / 2;

      if (!stats.complete) {
        missingSlots.push({ index: i, x: slotX, width: usableWidth });
        continue;
      }

      if (hasSegments.value) {
        const seriesCount = Math.max(1, visibleSeries.value.length);
        const subGap = isDense.value ? 0 : Math.min(3, usableWidth * 0.08);
        const subWidth = Math.max(
          0.8,
          (usableWidth - subGap * (seriesCount - 1)) / seriesCount,
        );

        for (let sIdx = 0; sIdx < visibleSeries.value.length; sIdx += 1) {
          const s = visibleSeries.value[sIdx]!;
          const baseColor = styleMap.value.get(s.id)?.color ?? "var(--chart-series-1)";
          const subX = slotX + sIdx * (subWidth + subGap);

          if (s.segments && s.segments.length > 0) {
            let acc = 0;
            for (let segIdx = 0; segIdx < s.segments.length; segIdx += 1) {
              const seg = s.segments[segIdx]!;
              const val = seg.values[i] ?? 0;
              if (!Number.isFinite(val) || val <= 0) continue;
              const yBottom = mapY(acc);
              acc += val;
              const yTop = mapY(acc);
              recordTopY(i, yTop);
              rects.push({
                key: `${i}-${s.id}-${seg.id}`,
                bucketIndex: i,
                x: subX,
                y: yTop,
                width: subWidth,
                height: Math.max(0.5, yBottom - yTop),
                fill: segmentShadeColor(baseColor, segIdx, s.segments.length),
                partial: bucket.state === "partial",
              });
            }
          } else {
            const val = s.values[i] ?? 0;
            if (!Number.isFinite(val) || val <= 0) continue;
            const yTop = mapY(val);
            const yBottom = yZero.value;
            recordTopY(i, yTop);
            rects.push({
              key: `${i}-${s.id}`,
              bucketIndex: i,
              x: subX,
              y: yTop,
              width: subWidth,
              height: Math.max(0.5, yBottom - yTop),
              fill: baseColor,
              partial: bucket.state === "partial",
            });
          }
        }
      } else {
        let acc = 0;
        for (const s of visibleSeries.value) {
          const val = s.values[i] ?? 0;
          if (!Number.isFinite(val) || val <= 0) continue;
          const color = styleMap.value.get(s.id)?.color ?? "var(--chart-series-1)";
          const yBottom = mapY(acc);
          acc += val;
          const yTop = mapY(acc);
          recordTopY(i, yTop);
          rects.push({
            key: `${i}-${s.id}`,
            bucketIndex: i,
            x: slotX,
            y: yTop,
            width: usableWidth,
            height: Math.max(0.5, yBottom - yTop),
            fill: color,
            partial: bucket.state === "partial",
          });
        }
      }
    }
  } else {
    const seriesCount = Math.max(1, visibleSeries.value.length);
    const subGap = isDense.value ? 0 : Math.min(3, usableWidth * 0.1);
    const subWidth = Math.max(
      0.8,
      (usableWidth - subGap * (seriesCount - 1)) / seriesCount,
    );

    for (let i = 0; i < n; i += 1) {
      const bucket = axis.buckets[i]!;
      const slotX = PAD_LEFT + i * slotWidth + gap / 2;
      if (bucket.state === "missing") {
        missingSlots.push({ index: i, x: slotX, width: usableWidth });
        continue;
      }

      for (let sIdx = 0; sIdx < visibleSeries.value.length; sIdx += 1) {
        const s = visibleSeries.value[sIdx]!;
        const val = s.values[i];
        if (val === null || val === undefined || !Number.isFinite(val)) continue;
        const color = styleMap.value.get(s.id)?.color ?? "var(--chart-series-1)";
        const yVal = mapY(val);
        const yTop = Math.min(yVal, yZero.value);
        const height = Math.max(0.8, Math.abs(yZero.value - yVal));
        recordTopY(i, yTop);
        rects.push({
          key: `${i}-${s.id}`,
          bucketIndex: i,
          x: slotX + sIdx * (subWidth + subGap),
          y: yTop,
          width: subWidth,
          height,
          fill: color,
          partial: bucket.state === "partial",
        });
      }
    }
  }

  return { rects, missingSlots, slotWidth, topYByBucket };
});

const xTicks = computed(() => {
  const axis = props.axis;
  if (!axis || axis.buckets.length === 0) return [];
  const indices = selectXAxisTickIndices(axis.buckets.length, 8);
  const slotWidth = PLOT_W / axis.buckets.length;
  return indices.map(idx => ({
    index: idx,
    x: PAD_LEFT + (idx + 0.5) * slotWidth,
    label: formatBucketLabel(axis.buckets[idx]!, axis.grain, props.timeZone, "tick"),
  }));
});

function anchorForBucket(
  index: number,
  pointerEvent?: PointerEvent | MouseEvent,
): TooltipAnchor {
  const svg = svgRef.value;
  if (!svg || bucketCount.value === 0) return { x: 0, y: 0 };
  const rect = svg.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 };
  const slotWidth = PLOT_W / bucketCount.value;
  const svgX = PAD_LEFT + (index + 0.5) * slotWidth;
  const svgY = barGeometry.value.topYByBucket.get(index) ?? PAD_TOP + PLOT_H * 0.5;
  const x = (svgX / VIEW_W) * rect.width;
  const y = pointerEvent
    ? Math.max(8, Math.min(rect.height - 8, pointerEvent.clientY - rect.top))
    : (svgY / VIEW_H) * rect.height;
  return { x, y };
}

function pointerEventToBucket(event: PointerEvent | MouseEvent): number | null {
  const svg = svgRef.value;
  if (!svg || bucketCount.value === 0) return null;
  const rect = svg.getBoundingClientRect();
  if (rect.width <= 0) return null;
  const svgX = ((event.clientX - rect.left) / rect.width) * VIEW_W;
  return hitTestBucketIndex(svgX, PAD_LEFT, PLOT_W, bucketCount.value);
}

function handleOverlayMove(event: PointerEvent): void {
  const idx = pointerEventToBucket(event);
  if (idx !== null) emit("hover-bucket", idx, anchorForBucket(idx, event));
}

function handleOverlayLeave(): void {
  emit("hover-bucket", null);
}

function handleOverlayClick(event: MouseEvent): void {
  const idx = pointerEventToBucket(event);
  if (idx !== null) emit("select-bucket", idx, anchorForBucket(idx, event));
}

function handleKeydown(event: KeyboardEvent): void {
  const count = bucketCount.value;
  if (count === 0) return;
  const current = activeBucketIndex.value ?? count - 1;
  let next: number | null = null;
  if (event.key === "ArrowLeft") next = Math.max(0, current - 1);
  else if (event.key === "ArrowRight") next = Math.min(count - 1, current + 1);
  else if (event.key === "Home") next = 0;
  else if (event.key === "End") next = count - 1;
  else return;
  event.preventDefault();
  emit("select-bucket", next, anchorForBucket(next));
}

function categoryAnchorFromEvent(event: Event): TooltipAnchor | undefined {
  const root = rootRef.value;
  const el = event.currentTarget as HTMLElement | null;
  if (!root || !el) return undefined;
  const rootRect = root.getBoundingClientRect();
  const rowRect = el.getBoundingClientRect();
  return {
    x: rowRect.left - rootRect.left + rowRect.width * 0.55,
    y: rowRect.top - rootRect.top + rowRect.height / 2,
  };
}

// 分类水平条形图数据
const categoryRows = computed(() => {
  const panel = categoryPanel.value;
  if (!panel) return [];
  const isBreakdown = panel.kind === "category-breakdown";
  const summary = isBreakdown ? computeCategoryBreakdownSummary(panel) : null;
  const maxVal = panel.items.reduce((acc, item) => {
    if (
      item.value !== null &&
      Number.isFinite(item.value) &&
      Math.abs(item.value) > acc
    ) {
      return Math.abs(item.value);
    }
    return acc;
  }, 0);

  return panel.items.map(item => {
    const color = styleMap.value.get(item.id)?.color ?? "var(--chart-series-1)";
    const isMissing = item.value === null || !Number.isFinite(item.value);
    const widthPct =
      !isMissing && maxVal > 0 ? Math.max(0, (Math.abs(item.value!) / maxVal) * 100) : 0;
    const share =
      isBreakdown && summary?.total && !isMissing
        ? formatSharePercent(item.value, summary.total)
        : null;
    return {
      id: item.id,
      label: item.label,
      value: item.value,
      isMissing,
      formattedValue: isMissing ? "缺测" : formatUnitValue(item.value, panel.unit),
      share,
      widthPct,
      color,
    };
  });
});
</script>

<template>
  <!-- 分类水平条形图 -->
  <div
    v-if="isCategoryPanel"
    ref="rootRef"
    class="analytics-category-bars"
    role="list"
    :aria-label="`${panel.label} 条形图`">
    <button
      v-for="row in categoryRows"
      :key="row.id"
      type="button"
      role="listitem"
      class="category-bar-row"
      :class="{
        'is-selected': selectedCategoryId === row.id,
        'is-missing': row.isMissing,
      }"
      @mouseenter="$emit('hover-category', row.id, categoryAnchorFromEvent($event))"
      @mouseleave="$emit('hover-category', null)"
      @focus="$emit('hover-category', row.id, categoryAnchorFromEvent($event))"
      @click.stop="$emit('select-category', row.id, categoryAnchorFromEvent($event))">
      <span class="category-bar-label" :title="row.label">
        <i
          class="series-dot"
          :style="{ backgroundColor: row.color }"
          aria-hidden="true" />
        <span class="category-bar-name">{{ row.label }}</span>
      </span>
      <span class="category-bar-track" aria-hidden="true">
        <span
          v-if="!row.isMissing"
          class="category-bar-fill"
          :style="{ width: `${row.widthPct}%`, backgroundColor: row.color }" />
        <span v-else class="category-bar-missing-slot" />
      </span>
      <span class="category-bar-metric tabular-nums">
        <strong>{{ row.formattedValue }}</strong>
        <span v-if="row.share" class="category-bar-share">{{ row.share }}</span>
      </span>
    </button>
  </div>

  <!-- 时间轴柱状图（堆叠 / 分组堆叠 / 分组） -->
  <div
    v-else-if="timePanel && axis"
    ref="rootRef"
    class="analytics-svg-chart"
    tabindex="0"
    role="img"
    :aria-label="`${panel.label} 柱状图`"
    @keydown="handleKeydown">
    <svg
      ref="svgRef"
      :viewBox="`0 0 ${VIEW_W} ${VIEW_H}`"
      class="analytics-svg"
      preserveAspectRatio="xMidYMid meet">
      <defs>
        <pattern
          :id="patternId"
          width="6"
          height="6"
          patternUnits="userSpaceOnUse"
          patternTransform="rotate(45)">
          <line
            x1="0"
            y1="0"
            x2="0"
            y2="6"
            stroke="var(--surface)"
            stroke-opacity="0.45"
            stroke-width="2" />
        </pattern>
      </defs>

      <!-- Y 轴网格与刻度 -->
      <g class="chart-grid">
        <template v-for="tick in yScale.ticks" :key="tick">
          <line
            :x1="PAD_LEFT"
            :x2="VIEW_W - PAD_RIGHT"
            :y1="mapY(tick)"
            :y2="mapY(tick)"
            :class="tick === 0 ? 'chart-axis-baseline' : 'chart-grid-line'" />
          <text
            :x="PAD_LEFT - 8"
            :y="mapY(tick) + 4"
            text-anchor="end"
            class="chart-axis-label">
            {{ formatAxisTickValue(tick, timePanel.unit) }}
          </text>
        </template>
      </g>

      <!-- 选中 / 悬停列高亮背景 -->
      <rect
        v-if="activeBucketIndex !== null && barGeometry.slotWidth > 0"
        class="chart-active-band"
        :class="{ 'is-pinned': pinnedBucketIndex === activeBucketIndex }"
        :x="PAD_LEFT + activeBucketIndex * barGeometry.slotWidth"
        :y="PAD_TOP"
        :width="Math.max(2, barGeometry.slotWidth)"
        :height="PLOT_H" />

      <!-- 缺测或分项不全的虚线空槽 -->
      <g class="chart-missing-slots">
        <rect
          v-for="slot in barGeometry.missingSlots"
          :key="'m-' + slot.index"
          class="bar-missing-slot"
          :x="slot.x"
          :y="PAD_TOP + PLOT_H - 18"
          :width="slot.width"
          height="18"
          rx="2" />
      </g>

      <!-- 数据柱 -->
      <g class="chart-bars">
        <template v-for="bar in barGeometry.rects" :key="bar.key">
          <rect
            class="chart-bar-rect"
            :class="{ 'is-partial': bar.partial }"
            :x="bar.x"
            :y="bar.y"
            :width="bar.width"
            :height="bar.height"
            :fill="bar.fill"
            :rx="isDense ? 0 : 1.5" />
          <rect
            v-if="bar.partial"
            class="chart-bar-partial-overlay"
            :x="bar.x"
            :y="bar.y"
            :width="bar.width"
            :height="bar.height"
            :fill="`url(#${patternId})`"
            :rx="isDense ? 0 : 1.5" />
        </template>
      </g>

      <!-- X 轴刻度 -->
      <g class="chart-x-axis">
        <text
          v-for="tick in xTicks"
          :key="tick.index"
          :x="tick.x"
          :y="VIEW_H - 8"
          text-anchor="middle"
          class="chart-axis-label">
          {{ tick.label }}
        </text>
      </g>

      <!-- 单一透明指针交互层（兼容普通与 >120 桶高密度场景） -->
      <rect
        class="chart-pointer-overlay"
        data-role="pointer-overlay"
        :x="PAD_LEFT"
        :y="PAD_TOP"
        :width="PLOT_W"
        :height="PLOT_H"
        fill="transparent"
        @pointermove="handleOverlayMove"
        @pointerleave="handleOverlayLeave"
        @click.stop="handleOverlayClick" />
    </svg>
  </div>
</template>
