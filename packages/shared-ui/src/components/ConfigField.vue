<script setup lang="ts">
import DropdownMenu from "./DropdownMenu.vue";

defineProps<{
  label: string;
  source?: string;
  tone?: "local" | "preset" | "neutral";
  unknownable?: boolean;
  hideUnknown?: boolean;
  disabled?: boolean;
  details?: string;
  hint?: string;
  unit?: string;
  dirty?: boolean;
  required?: boolean;
  group?: boolean;
  resettable?: boolean;
}>();

const emit = defineEmits<{ reset: []; unknown: [] }>();
</script>
<template>
  <div class="config-field" :class="[tone && 'is-' + tone, { 'is-disabled': disabled }]">
    <div class="config-field-head">
      <component :is="group ? 'div' : 'label'" class="config-field-label">
        <span class="config-field-title">
          {{ label
          }}<span v-if="required" class="config-required" role="img" aria-label="必填"
            >*</span
          >
          <span v-if="dirty" role="img" aria-label="未保存" class="config-dirty" />
        </span>
        <span class="config-field-control" :class="{ 'has-unit': !!unit }">
          <slot />
          <span v-if="unit" class="config-field-unit">{{ unit }}</span>
        </span>
      </component>
      <DropdownMenu
        v-if="source"
        class="config-source-badge"
        :class="'is-' + (tone ?? 'neutral')"
        :title="details"
        :trigger-label="source"
        :aria-label="label + '来源：' + source"
        :items="
          hideUnknown
            ? [{ id: 'reset', label: '重置', disabled: !resettable }]
            : [
                { id: 'unknown', label: '设为未知', disabled: disabled || !unknownable },
                { id: 'reset', label: '重置', disabled: !resettable },
              ]
        "
        @select="$event === 'reset' ? emit('reset') : emit('unknown')" />
    </div>
    <small v-if="hint" class="config-field-hint">{{ hint }}</small>
  </div>
</template>

<style scoped>
.config-field {
  display: grid;
  align-content: start;
  min-width: 0;
  gap: 5px;
}

.config-field-head {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  align-items: center;
  gap: 5px 8px;
  min-width: 0;
}
.config-field-label {
  display: contents;
  color: var(--text-primary);
  font-size: 12.5px;
  font-weight: 600;
}
.config-field-control {
  grid-row: 2;
}
.config-dirty {
  display: inline-block;
  width: 6px;
  height: 6px;
  margin-left: 6px;
  vertical-align: middle;
  border-radius: 50%;
  background: var(--brand-accent);
}
.config-required {
  color: var(--status-danger-fg);
  margin-left: 3px;
}
.config-field.is-local {
  --source-border: var(--status-warning);
}
.config-field.is-preset {
  --source-border: var(--brand-accent);
}
:root[data-color-scheme="dark"] .config-field.is-preset {
  --source-border: var(--brand-text);
}
.config-field:is(.is-local, .is-preset).is-disabled {
  --field-border: color-mix(
    in srgb,
    var(--source-border) 60%,
    var(--control-disabled-bg)
  );
}
.config-field[class*="is-"]
  .config-field-control
  :deep(
    :is(
      input:not([type="checkbox"]),
      .rich-select-trigger,
      select,
      .tag-toggle-group,
      .modality-icons
    )
  ) {
  border-color: var(--field-border, var(--source-border, var(--border-control)));
}
.config-field-control :deep(:is(.tag-toggle-group, .modality-icons)) {
  border: 1px solid var(--border-control);
  border-radius: var(--radius-sm);
  padding: 6px;
  flex-wrap: wrap;
  width: 100%;
}
.config-field-control :deep(.modality-icons) {
  box-sizing: border-box;
  min-height: var(--control-h-md);
  padding: 3px 6px;
}
.config-field-control:has(> input[type="checkbox"]) {
  height: var(--control-h-md);
  box-sizing: border-box;
  border: 1px solid var(--field-border, var(--source-border, var(--border-control)));
  background: var(--surface);
  border-radius: var(--radius-sm);
  padding: 0 10px;
  font-size: 13px;
  font-weight: 400;
  cursor: pointer;
}
.config-field-control:has(> input[type="checkbox"]:disabled) {
  color: var(--text-muted);
  background: var(--surface-disabled);
  cursor: default;
}
.config-field-control:has(> input[type="checkbox"]:focus-visible) {
  box-shadow: var(--focus-ring);
}
.config-field-control :deep(input[type="checkbox"]) {
  margin: 0;
  width: 15px;
  height: 15px;
  accent-color: var(--brand-accent);
  cursor: inherit;
}
.config-field-control :deep(.rich-select) {
  min-width: 0;
  flex: 1;
}
.config-field-title {
  line-height: 1.4;
}

.config-source-badge {
  justify-self: start;
  padding: 0;
  border-radius: var(--radius-xs);
  font-size: 11px;
  font-weight: 500;
  line-height: 1.5;
  white-space: nowrap;
  max-width: 100%;
}

.config-source-badge.is-neutral {
  color: var(--status-neutral-fg);
  background: var(--status-neutral-bg);
}

.config-source-badge.is-preset {
  color: var(--brand-text);
  background: var(--brand-selected);
}
.config-source-badge.is-local {
  color: var(--status-warning-fg);
  background: var(--status-warning-bg);
}
.config-source-badge :deep(.dropdown-text-trigger) {
  color: inherit;
  font: inherit;
  background: none;
  border: 0;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 1px 5px 1px 6px;
  cursor: pointer;
}
.config-source-badge :deep(.dropdown-text-trigger:hover) {
  text-decoration: underline;
}

.config-field-control {
  grid-column: 1 / -1;
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.config-field-unit {
  flex: 0 0 auto;
  color: var(--text-muted);
  font-size: 12.5px;
  font-weight: 400;
  white-space: nowrap;
}

.config-field-hint {
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.45;
}

.config-field :deep(input:not([type="checkbox"])),
.config-field :deep(select) {
  width: 100%;
  min-width: 0;
  height: var(--control-h-md);
  padding: 0 10px;
  border: 1px solid var(--border-control);
  border-radius: var(--radius-sm);
  background: var(--surface);
  color: var(--text-primary);
  font: inherit;
  font-size: 13px;
  font-weight: 400;
  transition: border-color 0.14s ease;
}

.config-field :deep(textarea) {
  width: 100%;
  min-width: 0;
  padding: 6px 10px;
  border: 1px solid var(--border-control);
  border-radius: var(--radius-sm);
  background: var(--surface);
  color: var(--text-primary);
  font: inherit;
  font-size: 13px;
  font-weight: 400;
  line-height: 1.5;
  transition: border-color 0.14s ease;
}

.config-field :deep(input:not([type="checkbox"]):focus),
.config-field :deep(select:focus),
.config-field :deep(textarea:focus) {
  border-color: var(--brand-accent);
  outline: none;
  box-shadow: var(--focus-ring);
}

.config-field :deep(input:disabled),
.config-field :deep(select:disabled),
.config-field :deep(textarea:disabled) {
  background: var(--surface-disabled);
  color: var(--text-muted);
}
</style>
