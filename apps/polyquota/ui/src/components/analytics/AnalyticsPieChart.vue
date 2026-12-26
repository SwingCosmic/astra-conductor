<script setup lang="ts">
import { computed, ref } from "vue";
import { formatSharePercent, formatUnitValue } from "../../analytics/format";
import { computePieLayout, type PieInputItem } from "../../analytics/layout";
import type { TooltipAnchor, Unit } from "../../analytics/types";

const props = withDefaults(
  defineProps<{
    items: readonly PieInputItem[];
    unit: Unit;
    label: string;
    summaryLabel?: string;
    emptyText?: string;
    selectedId?: string | null;
  }>(),
  {
    summaryLabel: "合计",
    emptyText: "暂无可汇总数据",
    selectedId: null,
  },
);

const emit = defineEmits<{
  hover: [id: string | null, anchor?: TooltipAnchor];
  select: [id: string | null, anchor?: TooltipAnchor];
}>();

const rootRef = ref<HTMLElement | null>(null);
const hoveredSliceId = ref<string | null>(null);
const hoveredItemId = ref<string | null>(null);

const layout = computed(() =>
  computePieLayout(props.items, { cx: 90, cy: 90, outerR: 76, innerR: 48 }),
);

const centerValue = computed(() => {
  if (layout.value.isEmpty) {
    return props.items.some(i => i.value === 0) ? "0" : "—";
  }
  return formatUnitValue(layout.value.total, props.unit, {
    compact: true,
    includeUnit: false,
  });
});

const centerCaption = computed(() => {
  if (layout.value.isEmpty && !props.items.some(i => i.value === 0)) {
    return props.emptyText;
  }
  return props.unit.label
    ? `${props.summaryLabel} · ${props.unit.label}`
    : props.summaryLabel;
});

function anchorFromEvent(event: Event): TooltipAnchor | undefined {
  const root = rootRef.value;
  if (!root) return undefined;
  const rootRect = root.getBoundingClientRect();
  if (event instanceof MouseEvent) {
    return {
      x: event.clientX - rootRect.left,
      y: event.clientY - rootRect.top,
    };
  }
  const el = event.currentTarget as HTMLElement | SVGElement | null;
  if (!el) return undefined;
  const elRect = el.getBoundingClientRect();
  return {
    x: elRect.left - rootRect.left + elRect.width / 2,
    y: elRect.top - rootRect.top + elRect.height / 2,
  };
}

function isSliceHighlighted(sliceId: string): boolean {
  if (hoveredSliceId.value) return hoveredSliceId.value === sliceId;
  if (hoveredItemId.value) {
    const item = layout.value.listItems.find(entry => entry.id === hoveredItemId.value);
    return item?.sliceId === sliceId;
  }
  if (props.selectedId) {
    const item = layout.value.listItems.find(entry => entry.id === props.selectedId);
    return item?.sliceId === sliceId || props.selectedId === sliceId;
  }
  return false;
}

function isListItemHighlighted(itemId: string, sliceId: string | null): boolean {
  if (hoveredItemId.value) return hoveredItemId.value === itemId;
  if (hoveredSliceId.value) return sliceId === hoveredSliceId.value;
  if (props.selectedId)
    return props.selectedId === itemId || props.selectedId === sliceId;
  return false;
}

function hoverSlice(id: string | null, event?: Event): void {
  hoveredSliceId.value = id;
  emit("hover", id, id && event ? anchorFromEvent(event) : undefined);
}

function hoverItem(id: string | null, event?: Event): void {
  hoveredItemId.value = id;
  emit("hover", id, id && event ? anchorFromEvent(event) : undefined);
}

function toggleSelect(id: string, event?: Event): void {
  const next = props.selectedId === id ? null : id;
  emit("select", next, next && event ? anchorFromEvent(event) : undefined);
}
</script>

<template>
  <div ref="rootRef" class="analytics-pie-layout">
    <div class="analytics-pie-dial">
      <svg
        viewBox="0 0 180 180"
        class="analytics-pie-svg"
        role="img"
        :aria-label="`${label} 环形占比图`">
        <!-- 零值或无有效可汇总桶：中性空环轨，避免 NaN 弧路径 -->
        <circle
          v-if="layout.isEmpty"
          class="pie-empty-track"
          cx="90"
          cy="90"
          r="62"
          fill="none"
          stroke-width="26" />
        <g v-else>
          <path
            v-for="slice in layout.slices"
            :key="slice.id"
            class="pie-slice"
            :class="{
              'is-highlighted': isSliceHighlighted(slice.id),
              'is-dimmed':
                (hoveredSliceId !== null ||
                  hoveredItemId !== null ||
                  selectedId !== null) &&
                !isSliceHighlighted(slice.id),
            }"
            :d="slice.path"
            :fill="slice.color"
            :data-slice-id="slice.id"
            tabindex="0"
            role="button"
            :aria-label="`${slice.label}：${formatUnitValue(slice.value, unit)}（${(slice.share * 100).toFixed(1)}%）`"
            @mouseenter="hoverSlice(slice.id, $event)"
            @mousemove="hoverSlice(slice.id, $event)"
            @mouseleave="hoverSlice(null)"
            @focus="hoverSlice(slice.id, $event)"
            @blur="hoverSlice(null)"
            @click.stop="toggleSelect(slice.id, $event)"
            @keydown.enter.prevent="toggleSelect(slice.id, $event)"
            @keydown.space.prevent="toggleSelect(slice.id, $event)" />
        </g>
      </svg>
      <div class="analytics-pie-center">
        <strong class="tabular-nums">{{ centerValue }}</strong>
        <span>{{ centerCaption }}</span>
      </div>
    </div>

    <ul class="analytics-pie-list" :aria-label="`${label} 分项明细`">
      <li v-for="item in layout.listItems" :key="item.id">
        <button
          type="button"
          class="pie-list-row"
          :class="{
            'is-highlighted': isListItemHighlighted(item.id, item.sliceId),
            'is-missing': item.value === null,
          }"
          @mouseenter="hoverItem(item.id, $event)"
          @mouseleave="hoverItem(null)"
          @focus="hoverItem(item.id, $event)"
          @blur="hoverItem(null)"
          @click.stop="toggleSelect(item.id, $event)">
          <span class="pie-list-label" :title="item.label">
            <i
              class="series-dot"
              :style="{ backgroundColor: item.color }"
              aria-hidden="true" />
            <span class="pie-list-name">{{ item.label }}</span>
          </span>
          <span class="pie-list-values tabular-nums">
            <strong>{{
              item.value === null ? "缺测" : formatUnitValue(item.value, unit)
            }}</strong>
            <span v-if="item.value !== null && layout.total > 0" class="pie-list-share">
              {{ formatSharePercent(item.value, layout.total) }}
            </span>
          </span>
        </button>
      </li>
    </ul>
  </div>
</template>
