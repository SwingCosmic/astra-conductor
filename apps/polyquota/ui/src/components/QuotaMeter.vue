<script setup lang="ts">
import { computed } from "vue";
import type { UsageQuota } from "../models";
import { quotaLabel, remainingTone, shortTimeLabel } from "../presentation";

const props = defineProps<{ quota: UsageQuota }>();

const label = computed(() => quotaLabel(props.quota));
const tone = computed(() =>
  props.quota.unlimited ? "ok" : remainingTone(props.quota.remainingPercentage),
);
const width = computed(() => {
  // 无限额度画满条，避免与“未提供”的灰色空条混淆。
  if (props.quota.unlimited) return "100%";
  return props.quota.remainingPercentage === null
    ? "0%"
    : `${Math.min(100, Math.max(0, props.quota.remainingPercentage))}%`;
});
const remaining = computed(() => {
  if (props.quota.unlimited) return "无限";
  if (props.quota.remainingPercentage === null) return "未提供";
  return `${props.quota.remainingPercentage.toFixed(0)}% 剩余`;
});
/** 原始量展示：仅当上游真实上报了 used/total（credit/token/请求数），百分比合成刻度不展示。 */
const amounts = computed(() => {
  const quota = props.quota;
  if (quota.unlimited || !quota.rawAmounts || quota.total <= 0) return null;
  return `${quota.used.toLocaleString("zh-CN")} / ${quota.total.toLocaleString("zh-CN")}`;
});
/** 上游原始标识（模型 id 等）：名称回退成 id 时与展示名相同，不再重复展示。 */
const detail = computed(() => {
  const value = props.quota.detail?.trim();
  if (!value) return null;
  return value.toLowerCase() === label.value.trim().toLowerCase() ? null : value;
});
const resetAt = computed(() => shortTimeLabel(props.quota.resetAt));
</script>

<template>
  <div class="quota-window">
    <div class="quota-window-head">
      <h3 :title="label">{{ label }}</h3>
      <strong class="remaining" :class="`text-${tone}`">{{ remaining }}</strong>
    </div>
    <p v-if="detail" class="quota-detail" :title="detail">{{ detail }}</p>
    <div
      class="progress-track"
      role="meter"
      :aria-label="label"
      aria-valuemin="0"
      aria-valuemax="100"
      :aria-valuenow="quota.remainingPercentage ?? undefined"
    >
      <div class="progress-fill" :class="`tone-${tone}`" :style="{ width }" />
    </div>
    <p v-if="resetAt || amounts" class="reset-time">
      <span v-if="resetAt">重置时间：{{ resetAt }}</span>
      <span v-if="amounts" class="quota-amounts">{{ amounts }}</span>
    </p>
  </div>
</template>
