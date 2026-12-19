<script setup lang="ts">
import AppIcon from "./AppIcon.vue";
import type { IconName } from "./icons";

export interface SegmentOption {
  value: string;
  label: string;
  icon?: IconName;
  disabled?: boolean;
}

defineProps<{
  modelValue: string;
  options: readonly SegmentOption[];
  ariaLabel?: string;
  disabled?: boolean;
}>();

const emit = defineEmits<{ "update:modelValue": [value: string] }>();
</script>

<template>
  <div class="segmented-control" role="radiogroup" :aria-label="ariaLabel">
    <button
      v-for="option in options"
      :key="option.value"
      type="button"
      role="radio"
      class="segmented-option"
      :class="{ 'is-selected': modelValue === option.value }"
      :aria-checked="modelValue === option.value"
      :disabled="disabled || option.disabled"
      @click="emit('update:modelValue', option.value)">
      <AppIcon
        v-if="option.icon"
        :name="option.icon"
        :size="14"
        class="segmented-option-icon" />
      <span>{{ option.label }}</span>
    </button>
  </div>
</template>

<style scoped>
.segmented-control {
  display: inline-flex;
  width: 100%;
  height: var(--control-h-md);
  border: 1px solid var(--border-control);
  border-radius: var(--radius-sm);
  background: var(--surface-subtle);
  overflow: hidden;
}

.segmented-option {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  flex: 1 1 0;
  min-width: 0;
  height: 100%;
  padding: 0 10px;
  border: 0;
  background: transparent;
  color: var(--text-secondary);
  font: inherit;
  font-size: 12.5px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition:
    background-color 0.14s ease,
    color 0.14s ease;
}

.segmented-option-icon {
  flex: 0 0 auto;
}

.segmented-option + .segmented-option {
  border-left: 1px solid var(--border-control);
}

.segmented-option:hover:not(:disabled):not(.is-selected) {
  background: var(--surface-hover);
  color: var(--text-primary);
}

.segmented-option.is-selected {
  background: var(--brand-accent);
  color: var(--text-on-brand);
  font-weight: 600;
}

.segmented-option:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}
</style>
