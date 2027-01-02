<script setup lang="ts">
import { computed } from "vue";
import type { ConversationUsageSummary } from "@astra-conductor/contract/graph-agent";
import { formatUsageRingTooltip, resolveUsageTone } from "./chat-usage.js";

const props = defineProps<{
  summary: ConversationUsageSummary;
  open: boolean;
}>();

const emit = defineEmits<{
  toggle: [];
}>();

const RADIUS = 7.5;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

const assessment = computed(() => resolveUsageTone(props.summary.context));
const tooltipText = computed(() => formatUsageRingTooltip(props.summary));
const isIgnored = computed(() => props.summary.context.windowStatus === "ignored");
const dashOffset = computed(() => {
  const fill = assessment.value.ringFill;
  if (fill <= 0) return CIRCUMFERENCE;
  // Ensure a small positive fill remains visible on the mini ring.
  const visualFill = Math.max(0.03, Math.min(1, fill));
  return CIRCUMFERENCE * (1 - visualFill);
});
</script>

<template>
  <button
    type="button"
    class="usage-ring-btn"
    :class="[`is-${assessment.tone}`, { 'is-open': open, 'is-ignored': isIgnored }]"
    :aria-expanded="open"
    aria-haspopup="dialog"
    :aria-label="tooltipText"
    :title="tooltipText"
    :data-usage-tone="assessment.tone"
    data-testid="chat-usage-trigger"
    @click.stop="emit('toggle')">
    <svg
      class="usage-ring-svg"
      width="18"
      height="18"
      viewBox="0 0 20 20"
      aria-hidden="true">
      <circle
        v-if="assessment.tone === 'critical'"
        class="usage-ring-halo"
        cx="10"
        cy="10"
        r="9"
        fill="none"
        stroke-width="1.2" />
      <circle
        class="usage-ring-track"
        :class="{ 'is-dashed': isIgnored }"
        cx="10"
        cy="10"
        :r="RADIUS"
        fill="none"
        stroke-width="2.4" />
      <circle
        v-if="assessment.ringFill > 0"
        class="usage-ring-arc"
        cx="10"
        cy="10"
        :r="RADIUS"
        fill="none"
        stroke-width="2.4"
        stroke-linecap="round"
        :stroke-dasharray="CIRCUMFERENCE"
        :stroke-dashoffset="dashOffset"
        transform="rotate(-90 10 10)" />
    </svg>
    <span
      v-if="assessment.tone === 'exceeded'"
      class="usage-ring-dot"
      aria-hidden="true" />
  </button>
</template>

<style scoped>
.usage-ring-btn {
  position: relative;
  display: inline-grid;
  place-items: center;
  width: 30px;
  height: 30px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  color: var(--status-neutral);
  cursor: pointer;
  transition:
    background-color 0.14s ease,
    border-color 0.14s ease;
}

.usage-ring-btn:hover,
.usage-ring-btn.is-open {
  background: var(--surface-soft);
  border-color: var(--border-subtle);
}

.usage-ring-btn:focus-visible {
  outline: none;
  box-shadow: var(--focus-ring);
}

.usage-ring-svg {
  display: block;
}

.usage-ring-track {
  stroke: var(--track-bg);
}

.usage-ring-track.is-dashed {
  stroke: var(--status-neutral);
  stroke-dasharray: 2.5 2.5;
  opacity: 0.72;
}

.usage-ring-arc {
  transition: stroke-dashoffset 0.2s ease;
}

.usage-ring-btn.is-ok .usage-ring-arc {
  stroke: var(--status-success);
}

.usage-ring-btn.is-warning .usage-ring-arc,
.usage-ring-btn.is-exceeded .usage-ring-arc {
  stroke: var(--status-warning);
}

.usage-ring-btn.is-danger .usage-ring-arc,
.usage-ring-btn.is-critical .usage-ring-arc {
  stroke: var(--status-danger);
}

.usage-ring-halo {
  stroke: var(--status-danger-emphasis);
  opacity: 0.65;
}

.usage-ring-dot {
  position: absolute;
  top: 4px;
  right: 4px;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--status-warning);
  box-shadow: 0 0 0 1.5px var(--surface);
}
</style>
