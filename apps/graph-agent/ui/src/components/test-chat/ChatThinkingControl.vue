<script setup lang="ts">
import { computed } from "vue";
import type {
  ChatCandidateEndpoint,
  ChatThinkingOverride,
} from "@astra-conductor/contract/graph-agent";
import { AppIcon } from "@astra-conductor/shared-ui";
import { formatEffortLabel, resolveEffectiveThinking } from "./chat-thinking";

const props = defineProps<{
  endpoint: ChatCandidateEndpoint | null;
  override: ChatThinkingOverride | null;
  open: boolean;
  streaming: boolean;
}>();

const emit = defineEmits<{
  toggle: [];
  "update:override": [value: ChatThinkingOverride | null];
}>();

const effortLevels = computed(() => props.endpoint?.effortLevels ?? []);
const effective = computed(() => resolveEffectiveThinking(props.endpoint, props.override));
const isCustom = computed(() => props.override !== null);

const buttonLabel = computed(() =>
  effective.value.thinkingEnabled ? formatEffortLabel(effective.value.effort) : "思考关",
);

const activeIndex = computed(() => {
  const levels = effortLevels.value;
  if (!levels.length) return 0;
  const current = effective.value.effort;
  const idx = current ? levels.indexOf(current) : -1;
  return idx >= 0 ? idx : 0;
});

/** 档位在轨道上的百分比位置；只有一个档位时点位居中、填充占满。 */
function trackPercent(index: number, singleLevel: number) {
  const total = effortLevels.value.length;
  return total > 1 ? (index / (total - 1)) * 100 : singleLevel;
}
const fillWidth = computed(() => `${trackPercent(activeIndex.value, 100)}%`);
const stopPosition = (index: number) => `${trackPercent(index, 50)}%`;

function isAdjustable() {
  return !props.streaming && props.endpoint?.reasoningMode === "effort";
}

function toggleEnabled() {
  if (!isAdjustable()) return;
  if (effective.value.thinkingEnabled) {
    emit("update:override", { thinkingEnabled: false, effort: null });
  } else {
    const nextEffort = props.endpoint?.defaultEffort ?? effortLevels.value[0] ?? null;
    emit("update:override", { thinkingEnabled: true, effort: nextEffort });
  }
}

function onSliderInput(event: Event) {
  if (!isAdjustable()) return;
  const level = effortLevels.value[Number((event.target as HTMLInputElement).value)];
  if (level) {
    emit("update:override", { thinkingEnabled: true, effort: level });
  }
}

function resetToDefault() {
  if (props.streaming) return;
  emit("update:override", null);
}

function onToggle() {
  if (props.streaming) return;
  emit("toggle");
}
</script>

<template>
  <div class="composer-popover-anchor">
    <button
      type="button"
      class="composer-pill thinking-trigger"
      :class="{ 'is-off': !effective.thinkingEnabled }"
      :disabled="streaming"
      :aria-expanded="open"
      @click.stop="onToggle"
    >
      <span class="pill-label">{{ buttonLabel }}</span>
      <AppIcon name="chevron-down" :size="12" />
    </button>

    <div
      v-if="open"
      class="composer-popover thinking-popover"
      role="dialog"
      aria-label="思考强度控制"
      @click.stop
    >
      <!-- Row 1: Standard Toggle Switch | Current effort text | Reset to default -->
      <div class="thinking-row-head">
        <button
          type="button"
          role="switch"
          class="thinking-switch"
          :aria-checked="effective.thinkingEnabled"
          aria-label="思考开关"
          @click="toggleEnabled"
        >
          <span class="thinking-switch-thumb" />
        </button>
        <span class="thinking-current-label">
          {{ effective.thinkingEnabled ? formatEffortLabel(effective.effort) : "思考已关闭" }}
        </span>
        <button
          type="button"
          class="thinking-reset-btn"
          :disabled="!isCustom"
          title="恢复模型默认"
          aria-label="恢复模型默认"
          @click="resetToDefault"
        >
          <AppIcon name="refresh" :size="14" />
        </button>
      </div>

      <!-- Row 2: Solid stepped pill slider -->
      <div class="thinking-slider-row" :class="{ 'is-disabled': !effective.thinkingEnabled }">
        <div class="thinking-slider-track">
          <div class="thinking-slider-fill" :style="{ width: fillWidth }" />
          <span
            v-for="(level, idx) in effortLevels"
            :key="level"
            class="thinking-stop-dot"
            :class="{ 'is-filled': idx <= activeIndex }"
            :style="{ left: stopPosition(idx) }"
          />
          <input
            type="range"
            class="thinking-range-input"
            min="0"
            :max="Math.max(0, effortLevels.length - 1)"
            step="1"
            :value="activeIndex"
            :disabled="!effective.thinkingEnabled"
            aria-label="思考强度档位"
            @input="onSliderInput"
          />
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.thinking-trigger.is-off {
  color: var(--text-muted);
}
.thinking-popover {
  width: 248px;
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.thinking-row-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.thinking-switch {
  position: relative;
  width: 34px;
  height: 20px;
  border-radius: 999px;
  border: 0;
  background: var(--border);
  padding: 2px;
  cursor: pointer;
  transition: background-color 0.15s ease;
}
.thinking-switch[aria-checked="true"] {
  background: var(--brand-accent);
}
.thinking-switch-thumb {
  display: block;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--text-on-brand);
  transform: translateX(0);
  transition: transform 0.15s ease;
}
.thinking-switch[aria-checked="true"] .thinking-switch-thumb {
  transform: translateX(14px);
}
.thinking-current-label {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
}
.thinking-reset-btn {
  width: 26px;
  height: 26px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 6px;
  border: 0;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
}
.thinking-reset-btn:hover:not(:disabled) {
  background: var(--surface-subtle);
}
.thinking-reset-btn:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}
.thinking-slider-row.is-disabled {
  opacity: 0.45;
}
.thinking-slider-track {
  position: relative;
  height: 22px;
  border-radius: 999px;
  background: var(--surface-subtle);
  border: 1px solid var(--border-subtle);
  overflow: visible;
}
.thinking-slider-fill {
  position: absolute;
  top: 0;
  left: 0;
  bottom: 0;
  border-radius: 999px;
  background: var(--brand-accent);
  pointer-events: none;
}
.thinking-stop-dot {
  position: absolute;
  top: 50%;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  transform: translate(-50%, -50%);
  background: var(--text-muted);
  opacity: 0.5;
  pointer-events: none;
}
.thinking-stop-dot.is-filled {
  background: var(--text-on-brand);
  opacity: 0.75;
}
.thinking-range-input {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  margin: 0;
  opacity: 0;
  cursor: pointer;
}
.thinking-range-input:disabled {
  cursor: not-allowed;
}
</style>
