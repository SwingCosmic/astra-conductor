<script setup lang="ts">
import { computed } from "vue";
import { emptyCompositeRemaining, type PublicCompositeRemaining } from "../models";

const props = defineProps<{ remaining?: PublicCompositeRemaining | null }>();

const state = computed(() => props.remaining ?? emptyCompositeRemaining());
const radius = 52;
const circumference = 2 * Math.PI * radius;

const bandTexts: Record<PublicCompositeRemaining["sessionBand"], string> = {
  healthy: "充足",
  attention: "偏低",
  critical: "紧张",
  unknown: "暂无数据",
};

function ring(
  score: number | null,
  band: PublicCompositeRemaining["sessionBand"],
  caption: string,
  hint: string,
) {
  if (score === null) {
    return {
      caption,
      hint,
      band: "unknown" as const,
      bandText: bandTexts.unknown,
      label: "—",
      offset: circumference,
      valueNow: undefined,
    };
  }
  const percent = Math.min(100, Math.max(0, Math.round(score)));
  return {
    caption,
    hint,
    band,
    bandText: bandTexts[band],
    label: String(percent),
    offset: circumference * (1 - percent / 100),
    valueNow: percent,
  };
}

const session = computed(() =>
  ring(state.value.sessionScore, state.value.sessionBand, "5 小时", "短周期窗口"),
);
const weekly = computed(() =>
  ring(state.value.weeklyScore, state.value.weeklyBand, "本周", "周周期窗口"),
);
</script>

<template>
  <div class="usage-score-rings" role="group" aria-label="综合剩余">
    <div
      v-for="item in [session, weekly]"
      :key="item.caption"
      class="usage-score-ring"
      :class="`is-${item.band}`"
    >
      <div class="usage-score-dial">
        <svg
          viewBox="0 0 120 120"
          role="meter"
          :aria-label="`${item.caption}综合剩余`"
          aria-valuemin="0"
          aria-valuemax="100"
          :aria-valuenow="item.valueNow"
        >
          <circle class="usage-score-track" cx="60" cy="60" :r="radius" />
          <circle
            class="usage-score-fill"
            :class="`score-band-${item.band}`"
            cx="60"
            cy="60"
            :r="radius"
            :stroke-dasharray="circumference"
            :stroke-dashoffset="item.offset"
          />
        </svg>
        <div class="usage-score-center">
          <span class="usage-score-value">{{ item.label }}</span>
          <span class="usage-score-unit">综合剩余</span>
        </div>
      </div>
      <div class="usage-score-meta">
        <span class="usage-score-caption">{{ item.caption }}</span>
        <span class="usage-score-band">{{ item.bandText }}</span>
        <span class="usage-score-hint">{{ item.hint }}</span>
      </div>
    </div>
  </div>
</template>
