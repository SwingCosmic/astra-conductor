<script setup lang="ts">
import AppIcon from "./AppIcon.vue";

export interface TagOption {
  value: string;
  label: string;
  /** 可选图标（如供应商图标）；选中时由勾选图标替代。 */
  icon?: string | null;
  /** 可选计数徽标，用于筛选芯片展示命中数量。 */
  count?: number;
}

const props = defineProps<{
  values: readonly string[] | null;
  options: readonly TagOption[];
  disabled?: boolean;
  ariaLabel?: string;
  /** 用作筛选器时隐藏“未知 / 无”状态提示。 */
  hideStateNote?: boolean;
}>();

const emit = defineEmits<{ toggle: [value: string] }>();

function isSelected(value: string) {
  return Array.isArray(props.values) && props.values.includes(value);
}
</script>

<template>
  <div class="tag-toggle-group" role="group" :aria-label="ariaLabel">
    <button
      v-for="option in options"
      :key="option.value"
      type="button"
      class="tag-toggle-chip"
      :class="{ 'is-selected': isSelected(option.value) }"
      :aria-pressed="isSelected(option.value)"
      :disabled="disabled"
      @click="emit('toggle', option.value)"
    >
      <AppIcon v-if="isSelected(option.value)" name="check" :size="13" :stroke-width="2.2" />
      <img v-else-if="option.icon" class="tag-toggle-icon" :src="option.icon" alt="" />
      <span>{{ option.label }}</span>
      <span v-if="option.count !== undefined" class="tag-toggle-count">{{ option.count }}</span>
    </button>
    <template v-if="!hideStateNote">
      <span v-if="values === null" class="tag-state-note">未知</span>
      <span v-else-if="values.length === 0" class="tag-state-note">无</span>
    </template>
  </div>
</template>

<style scoped>
.tag-toggle-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.tag-toggle-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: var(--control-h-sm);
  padding: 0 9px;
  border: 1px solid var(--border-control);
  border-radius: var(--radius-sm);
  background: var(--surface);
  color: var(--text-secondary);
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition:
    background-color 0.14s ease,
    border-color 0.14s ease,
    color 0.14s ease;
}

.tag-toggle-chip:hover:not(:disabled) {
  border-color: var(--border-control-hover);
  background: var(--surface-subtle);
}

.tag-toggle-chip.is-selected {
  border-color: var(--brand-border);
  background: var(--brand-selected);
  color: var(--brand-text);
  font-weight: 600;
}

.tag-toggle-chip:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}

.tag-toggle-icon {
  flex: 0 0 auto;
  width: 14px;
  height: 14px;
  object-fit: contain;
}

.tag-toggle-count {
  min-width: 18px;
  height: 16px;
  padding: 0 5px;
  border-radius: var(--radius-xs);
  background: var(--surface-soft);
  color: var(--text-muted);
  font-size: 11px;
  font-weight: 600;
  line-height: 16px;
  text-align: center;
  font-variant-numeric: tabular-nums;
}

.tag-toggle-chip.is-selected .tag-toggle-count {
  background: color-mix(in srgb, var(--brand-accent) 14%, transparent);
  color: var(--brand-text);
}

.tag-state-note {
  color: var(--text-muted);
  font-size: 12px;
  padding-left: 4px;
}
</style>
