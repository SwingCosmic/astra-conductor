<script setup lang="ts">
import { computed, ref } from "vue";
import { buildSeriesStyleMap, getVisibleSeries } from "../../analytics/chart-state";
import { formatAxisTickValue, formatBucketLabel } from "../../analytics/format";
import {
  buildLineSeriesPaths,
  computeNiceScale,
  hitTestBucketIndex,
  selectXAxisTickIndices,
  type LinePlotPoint,
} from "../../analytics/layout";
import type {
  AnalyticsTimeAxis,
  TimeBreakdownPanel,
  TimeTrendPanel,
  TooltipAnchor,
} from "../../analytics/types";

const props = defineProps<{
  panel: TimeBreakdownPanel | TimeTrendPanel;
  axis: AnalyticsTimeAxis;
  timeZone: string;
  visibleSeriesIds?: ReadonlySet<string>;
  selectedBucketIndex?: number | null;
  hoveredBucketIndex?: number | null;
  pinnedBucketIndex?: number | null;
}>();

const emit = defineEmits<{
  "hover-bucket": [index: number | null, anchor?: TooltipAnchor];
  "select-bucket": [index: number, anchor?: TooltipAnchor];
}>();

const svgRef = ref<SVGSVGElement | null>(null);

const VIEW_W = 720;
const VIEW_H = 236;
const PAD_LEFT = 56;
const PAD_RIGHT = 14;
const PAD_TOP = 14;
const PAD_BOTTOM = 30;
const PLOT_W = VIEW_W - PAD_LEFT - PAD_RIGHT;
const PLOT_H = VIEW_H - PAD_TOP - PAD_BOTTOM;

const styleMap = computed(() => buildSeriesStyleMap(props.panel.series));
const visibleSeries = computed(() =>
  getVisibleSeries(props.panel.series, props.visibleSeriesIds),
);
const bucketCount = computed(() => props.axis.buckets.length);
const activeBucketIndex = computed(
  () =>
    props.hoveredBucketIndex ??
    props.pinnedBucketIndex ??
    props.selectedBucketIndex ??
    null,
);

const allNumericValues = computed(() => {
  const vals: number[] = [];
  for (const s of visibleSeries.value) {
    for (let i = 0; i < props.axis.buckets.length; i += 1) {
      if (props.axis.buckets[i]?.state === "missing") continue;
      const v = s.values[i];
      if (v !== null && v !== undefined && Number.isFinite(v)) vals.push(v);
    }
  }
  return vals.length > 0 ? vals : [0];
});

const yScale = computed(() =>
  computeNiceScale(allNumericValues.value, {
    targetTicks: 4,
    forceZeroBase:
      props.panel.kind === "time-breakdown" || allNumericValues.value.every(v => v >= 0),
  }),
);

function mapX(index: number): number {
  const n = bucketCount.value;
  if (n <= 1) return PAD_LEFT + PLOT_W / 2;
  const slotWidth = PLOT_W / n;
  return PAD_LEFT + (index + 0.5) * slotWidth;
}

function mapY(value: number): number {
  const range = yScale.value.max - yScale.value.min || 1;
  return PAD_TOP + PLOT_H - ((value - yScale.value.min) / range) * PLOT_H;
}

const missingBands = computed(() => {
  const n = bucketCount.value;
  if (n === 0) return [];
  const slotWidth = PLOT_W / n;
  const bands: { index: number; x: number; width: number }[] = [];
  for (let i = 0; i < n; i += 1) {
    if (props.axis.buckets[i]?.state === "missing") {
      bands.push({
        index: i,
        x: PAD_LEFT + i * slotWidth,
        width: Math.max(1.5, slotWidth),
      });
    }
  }
  return bands;
});

const renderedSeries = computed(() => {
  return visibleSeries.value.map(s => {
    const style = styleMap.value.get(s.id);
    const color = style?.color ?? "var(--chart-series-1)";
    const cycle = style?.cycle ?? 0;
    const points: LinePlotPoint[] = props.axis.buckets.map((bucket, idx) => {
      const val = s.values[idx];
      return {
        index: idx,
        x: mapX(idx),
        y:
          bucket.state !== "missing" &&
          val !== null &&
          val !== undefined &&
          Number.isFinite(val)
            ? mapY(val)
            : null,
        state: bucket.state,
      };
    });
    const paths = buildLineSeriesPaths(points, 120);
    const activeIdx = activeBucketIndex.value;
    const activePoint =
      activeIdx !== null && points[activeIdx] && points[activeIdx]!.y !== null
        ? { x: points[activeIdx]!.x, y: points[activeIdx]!.y! }
        : null;

    return {
      id: s.id,
      label: s.label,
      color,
      cycle,
      points,
      ...paths,
      activePoint,
    };
  });
});

const xTicks = computed(() => {
  const indices = selectXAxisTickIndices(bucketCount.value, 8);
  return indices.map(idx => ({
    index: idx,
    x: mapX(idx),
    label: formatBucketLabel(
      props.axis.buckets[idx]!,
      props.axis.grain,
      props.timeZone,
      "tick",
    ),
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
  const svgX = mapX(index);
  let bestY = PAD_TOP + PLOT_H * 0.45;
  for (const s of renderedSeries.value) {
    const pt = s.points[index];
    if (pt && pt.y !== null && pt.y < bestY) bestY = pt.y;
  }
  const x = (svgX / VIEW_W) * rect.width;
  const y = pointerEvent
    ? Math.max(8, Math.min(rect.height - 8, pointerEvent.clientY - rect.top))
    : (bestY / VIEW_H) * rect.height;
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
</script>

<template>
  <div
    class="analytics-svg-chart"
    tabindex="0"
    role="img"
    :aria-label="`${panel.label} 折线图`"
    @keydown="handleKeydown">
    <svg
      ref="svgRef"
      :viewBox="`0 0 ${VIEW_W} ${VIEW_H}`"
      class="analytics-svg"
      preserveAspectRatio="xMidYMid meet">
      <!-- Y 轴网格 -->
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
            {{ formatAxisTickValue(tick, panel.unit) }}
          </text>
        </template>
      </g>

      <!-- 缺测区间淡色标记 -->
      <g class="chart-missing-bands">
        <rect
          v-for="band in missingBands"
          :key="'mb-' + band.index"
          class="line-missing-band"
          :x="band.x"
          :y="PAD_TOP"
          :width="band.width"
          :height="PLOT_H" />
      </g>

      <!-- 悬停 / 选中参考线 -->
      <line
        v-if="activeBucketIndex !== null"
        class="chart-crosshair"
        :class="{ 'is-pinned': pinnedBucketIndex === activeBucketIndex }"
        :x1="mapX(activeBucketIndex)"
        :x2="mapX(activeBucketIndex)"
        :y1="PAD_TOP"
        :y2="PAD_TOP + PLOT_H" />

      <!-- 折线路径、末段 partial 虚线与孤立单点 -->
      <g v-for="series in renderedSeries" :key="series.id" class="chart-line-series">
        <path
          v-for="(d, idx) in series.solidPaths"
          :key="'s-' + idx"
          class="chart-line-path"
          :d="d"
          fill="none"
          :stroke="series.color"
          :stroke-dasharray="series.cycle > 0 ? '8 3' : undefined" />
        <path
          v-for="(d, idx) in series.dashedPaths"
          :key="'d-' + idx"
          class="chart-line-path chart-line-path--partial"
          :d="d"
          fill="none"
          :stroke="series.color"
          stroke-dasharray="5 4" />
        <circle
          v-for="pt in series.isolatedPoints"
          :key="'iso-' + pt.index"
          class="chart-line-isolated-dot"
          :class="{ 'is-partial': pt.partial }"
          :cx="pt.x"
          :cy="pt.y"
          r="3.5"
          :fill="series.color" />
        <circle
          v-if="series.activePoint"
          class="chart-line-active-dot"
          :cx="series.activePoint.x"
          :cy="series.activePoint.y"
          r="4.2"
          :fill="series.color" />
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

      <!-- 单一透明指针层 -->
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
