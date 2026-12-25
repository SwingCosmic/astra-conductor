<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from "vue";
import AppIcon from "./AppIcon.vue";
import ChevronIcon from "./ChevronIcon.vue";
import ProviderMark from "./ProviderMark.vue";
import type { IconAssetMeta } from "../presentation";
import type { IconName } from "./icons";

export interface RichSelectOption {
  value: string;
  label: string;
  subtitle?: string;
  searchText?: string;
  tag?: string;
  tagTone?: "neutral" | "brand" | "blue" | "green" | "amber";
  icon?: string | IconAssetMeta | null;
  iconName?: IconName;
  showMark?: boolean;
  disabled?: boolean;
}

const props = withDefaults(
  defineProps<{
    modelValue: string;
    options: readonly RichSelectOption[];
    label?: string;
    required?: boolean;
    ariaLabel?: string;
    placeholder?: string;
    disabledPlaceholder?: string;
    searchPlaceholder?: string;
    emptyText?: string;
    searchable?: boolean;
    allowCustom?: boolean;
    disabled?: boolean;
    size?: "sm" | "md";
  }>(),
  {
    placeholder: "请选择",
    searchPlaceholder: "搜索…",
    emptyText: "没有匹配项",
    searchable: false,
    allowCustom: false,
    disabled: false,
    size: "md",
  },
);

const emit = defineEmits<{
  select: [value: string];
  "update:modelValue": [value: string];
}>();

const root = ref<HTMLElement>();
const trigger = ref<HTMLButtonElement>();
const popover = ref<HTMLElement>();
const searchInput = ref<HTMLInputElement>();
const open = ref(false);
const openAbove = ref(false);
const popoverStyle = ref<Record<string, string>>({});
const query = ref("");
const activeIndex = ref(0);
const listboxId = useId();
const labelId = useId();

function updatePlacement() {
  if (typeof window === "undefined" || !trigger.value) return;
  const rect = trigger.value.getBoundingClientRect();
  const spaceBelow = window.innerHeight - rect.bottom;
  const spaceAbove = rect.top;
  const hasSubtitle = filtered.value.some(item => Boolean(item.subtitle));
  const hasRichMeta =
    props.searchable ||
    props.options.some(item => Boolean(item.subtitle || item.tag || item.showMark));
  const rowHeight = hasSubtitle ? 54 : 36;
  const estimatedHeight = Math.min(
    300,
    (props.searchable ? 48 : 0) + Math.max(1, filtered.value.length) * rowHeight + 14,
  );
  const measuredHeight =
    popover.value && popover.value.scrollHeight > 0
      ? Math.min(300, popover.value.scrollHeight + 2)
      : 0;
  const neededHeight = measuredHeight > 0 ? measuredHeight : estimatedHeight;
  openAbove.value = spaceBelow < neededHeight + 12 && spaceAbove > spaceBelow;
  if (rect.width === 0 && rect.height === 0) {
    popoverStyle.value = {};
    return;
  }
  const minPopoverWidth = hasRichMeta ? 220 : 140;
  const popoverWidth = Math.min(
    Math.max(rect.width, minPopoverWidth),
    window.innerWidth - 16,
  );
  const left = Math.min(Math.max(8, rect.left), window.innerWidth - popoverWidth - 8);
  const availableHeight = Math.max(
    48,
    Math.floor((openAbove.value ? spaceAbove : spaceBelow) - 12),
  );
  popoverStyle.value = {
    position: "fixed",
    left: `${left}px`,
    right: "auto",
    width: `${popoverWidth}px`,
    minWidth: "0",
    maxHeight: `${Math.min(300, availableHeight)}px`,
    ...(openAbove.value
      ? { top: "auto", bottom: `${window.innerHeight - rect.top + 4}px` }
      : { top: `${rect.bottom + 4}px`, bottom: "auto" }),
  };
}

function isControlDisabled() {
  return props.disabled || Boolean(trigger.value?.disabled);
}

const selected = computed<RichSelectOption | undefined>(() => {
  const found = props.options.find(item => item.value === props.modelValue);
  if (found) return found;
  if (props.allowCustom && props.modelValue) {
    return { value: props.modelValue, label: props.modelValue };
  }
  return undefined;
});
const filtered = computed<readonly RichSelectOption[]>(() => {
  const raw = query.value.trim();
  const term = raw.toLowerCase();
  const matched = !term
    ? props.options
    : props.options.filter(
        item =>
          item.label.toLowerCase().includes(term) ||
          item.value.toLowerCase().includes(term) ||
          item.subtitle?.toLowerCase().includes(term) ||
          item.searchText?.toLowerCase().includes(term) ||
          item.tag?.toLowerCase().includes(term),
      );
  if (props.allowCustom && raw && !props.options.some(item => item.value === raw)) {
    return [
      ...matched,
      {
        value: raw,
        label: raw,
        tag: "自定义",
        tagTone: "neutral",
      },
    ];
  }
  return matched;
});

function attachPositionListeners() {
  if (typeof window === "undefined") return;
  window.addEventListener("scroll", updatePlacement, true);
  window.addEventListener("resize", updatePlacement);
}

function detachPositionListeners() {
  if (typeof window === "undefined") return;
  window.removeEventListener("scroll", updatePlacement, true);
  window.removeEventListener("resize", updatePlacement);
}

watch(open, async isOpen => {
  if (!isOpen) {
    detachPositionListeners();
    query.value = "";
    return;
  }
  updatePlacement();
  attachPositionListeners();
  const idx = filtered.value.findIndex(
    item => item.value === props.modelValue && !item.disabled,
  );
  activeIndex.value = idx >= 0 ? idx : filtered.value.findIndex(item => !item.disabled);
  await nextTick();
  updatePlacement();
  if (props.searchable) searchInput.value?.focus();
});

watch(query, () => {
  activeIndex.value = filtered.value.findIndex(item => !item.disabled);
});

watch(
  () => filtered.value.length,
  async () => {
    if (!open.value) return;
    await nextTick();
    updatePlacement();
  },
);

watch(
  () => props.disabled,
  isDisabled => {
    if (isDisabled) open.value = false;
  },
);

function toggle() {
  if (isControlDisabled()) return;
  open.value = !open.value;
}

function close(restoreFocus = false) {
  if (!open.value) return;
  open.value = false;
  if (restoreFocus) void nextTick(() => trigger.value?.focus());
}

function choose(option: RichSelectOption) {
  if (option.disabled) return;
  open.value = false;
  if (option.value !== props.modelValue) {
    emit("update:modelValue", option.value);
    emit("select", option.value);
  }
  void nextTick(() => trigger.value?.focus());
}

function move(delta: number) {
  const list = filtered.value;
  if (!list.length) return;
  let index = activeIndex.value;
  for (let step = 0; step < list.length; step++) {
    index = (index + delta + list.length) % list.length;
    if (!list[index]?.disabled) {
      activeIndex.value = index;
      return;
    }
  }
}

function onKeydown(event: KeyboardEvent) {
  if (isControlDisabled()) return;
  if (!open.value) {
    if (
      event.key === "ArrowDown" ||
      event.key === "ArrowUp" ||
      event.key === "Enter" ||
      event.key === " "
    ) {
      event.preventDefault();
      open.value = true;
    }
    return;
  }
  if (event.key === "Escape") {
    event.preventDefault();
    close(true);
  } else if (event.key === "ArrowDown") {
    event.preventDefault();
    move(1);
  } else if (event.key === "ArrowUp") {
    event.preventDefault();
    move(-1);
  } else if (event.key === "Home") {
    event.preventDefault();
    activeIndex.value = filtered.value.findIndex(item => !item.disabled);
  } else if (event.key === "End") {
    event.preventDefault();
    for (let i = filtered.value.length - 1; i >= 0; i--) {
      if (!filtered.value[i]?.disabled) {
        activeIndex.value = i;
        break;
      }
    }
  } else if (event.key === "Enter") {
    event.preventDefault();
    const candidate = filtered.value[activeIndex.value];
    if (candidate && !candidate.disabled) choose(candidate);
  } else if (event.key === "Tab") {
    close(false);
  }
}

function onDocumentPointerDown(event: PointerEvent) {
  if (open.value && root.value && !root.value.contains(event.target as Node))
    close(false);
}

onMounted(() => document.addEventListener("pointerdown", onDocumentPointerDown));
onBeforeUnmount(() => {
  detachPositionListeners();
  document.removeEventListener("pointerdown", onDocumentPointerDown);
});
</script>

<template>
  <div
    ref="root"
    class="rich-select"
    :class="[`rich-select--${size}`, { 'is-open': open, 'is-disabled': disabled }]">
    <span v-if="label" :id="labelId" class="rich-select-label"
      >{{ label
      }}<span v-if="required" class="select-required" aria-hidden="true"> *</span></span
    >
    <button
      ref="trigger"
      type="button"
      class="rich-select-trigger"
      role="combobox"
      :aria-required="required || undefined"
      :disabled="disabled"
      :aria-expanded="open"
      :aria-controls="listboxId"
      :aria-label="!label ? ariaLabel : undefined"
      :aria-labelledby="label ? labelId : undefined"
      aria-haspopup="listbox"
      @click.stop="toggle"
      @keydown="onKeydown">
      <span class="rich-select-value">
        <template v-if="selected">
          <ProviderMark
            v-if="selected.showMark"
            class="rich-select-mark"
            size="sm"
            :name="selected.label"
            :icon="selected.icon" />
          <AppIcon
            v-else-if="selected.iconName"
            class="rich-select-icon"
            :name="selected.iconName"
            :size="16" />
          <span class="rich-select-text">{{ selected.label }}</span>
          <span
            v-if="selected.tag"
            class="rich-select-tag"
            :class="`tone-${selected.tagTone ?? 'neutral'}`">
            {{ selected.tag }}
          </span>
        </template>
        <span v-else class="rich-select-placeholder">
          {{ disabled && disabledPlaceholder ? disabledPlaceholder : placeholder }}
        </span>
      </span>
      <ChevronIcon
        :collapsed="false"
        class="rich-select-chevron"
        :class="{ 'is-rotated': open }" />
    </button>

    <div
      v-if="open"
      ref="popover"
      class="rich-select-popover"
      :class="{ 'is-above': openAbove }"
      :style="popoverStyle"
      @click.stop
      @keydown="onKeydown">
      <div v-if="searchable" class="rich-select-search" @click.stop>
        <AppIcon name="search" :size="15" class="rich-select-search-icon" />
        <input
          ref="searchInput"
          v-model="query"
          type="search"
          :placeholder="searchPlaceholder"
          :aria-label="searchPlaceholder" />
      </div>
      <ul
        :id="listboxId"
        role="listbox"
        :aria-label="!label ? ariaLabel : undefined"
        :aria-labelledby="label ? labelId : undefined"
        class="rich-select-list"
        @click.stop.prevent>
        <li
          v-for="(option, index) in filtered"
          :key="option.value"
          role="option"
          class="rich-select-option"
          :data-value="option.value"
          :class="{
            'is-selected': option.value === modelValue,
            'is-active': index === activeIndex,
            'is-disabled': option.disabled,
          }"
          :aria-selected="option.value === modelValue"
          :aria-disabled="option.disabled || undefined"
          @mouseenter="activeIndex = index"
          @mousedown.prevent
          @click.stop.prevent="choose(option)">
          <ProviderMark
            v-if="option.showMark"
            class="rich-select-mark"
            size="sm"
            :name="option.label"
            :icon="option.icon" />
          <AppIcon
            v-else-if="option.iconName"
            class="rich-select-icon"
            :name="option.iconName"
            :size="16" />
          <span class="rich-select-option-copy">
            <span class="rich-select-option-label">{{ option.label }}</span>
            <small v-if="option.subtitle" class="rich-select-option-sub">{{
              option.subtitle
            }}</small>
          </span>
          <span
            v-if="option.tag"
            class="rich-select-tag"
            :class="`tone-${option.tagTone ?? 'neutral'}`">
            {{ option.tag }}
          </span>
        </li>
        <li v-if="!filtered.length" class="rich-select-empty">{{ emptyText }}</li>
      </ul>
    </div>
  </div>
</template>

<style scoped>
.select-required {
  color: var(--status-danger-fg);
}
.rich-select {
  position: relative;
  display: grid;
  gap: 6px;
  width: 100%;
  min-width: 0;
  font-weight: 400;
}

.rich-select-label {
  color: var(--text-primary);
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.4;
}

.rich-select-trigger {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
  height: var(--control-h-md);
  min-height: var(--control-h-md);
  padding: 0 10px;
  border: 1px solid var(--border-control);
  border-radius: var(--radius-sm);
  background: var(--surface);
  color: var(--text-primary);
  font: inherit;
  font-size: 13px;
  font-weight: 400;
  line-height: 1.4;
  text-align: left;
  cursor: pointer;
  transition:
    border-color 0.15s ease,
    box-shadow 0.15s ease;
}

.rich-select--sm .rich-select-trigger {
  height: var(--control-h-sm);
  min-height: var(--control-h-sm);
  padding: 0 8px;
  font-size: 12.5px;
}

.rich-select-trigger:hover:not(:disabled) {
  border-color: var(--border-control-hover);
}

.rich-select.is-open .rich-select-trigger,
.rich-select-trigger:focus-visible {
  border-color: var(--brand-accent);
  box-shadow: var(--focus-ring);
  outline: none;
}

.rich-select-trigger:disabled {
  background: var(--surface-disabled);
  color: var(--text-muted);
  cursor: not-allowed;
  opacity: 0.72;
}

.rich-select-value {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
  flex: 1;
}

.rich-select-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 500;
}

.rich-select-placeholder {
  color: var(--text-subtle);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rich-select-icon {
  color: var(--text-muted);
}

.rich-select-chevron {
  color: var(--text-muted);
  transition: transform 0.15s ease;
}

.rich-select-chevron.is-rotated {
  transform: rotate(180deg);
}

.rich-select-popover {
  position: absolute;
  z-index: 120;
  top: calc(100% + 4px);
  left: 0;
  right: 0;
  min-width: 180px;
  display: flex;
  flex-direction: column;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--surface);
  color: var(--text-primary);
  font-weight: 400;
  text-align: left;
  box-shadow: var(--shadow-popover);
  overflow: hidden;
}

.rich-select-popover.is-above {
  top: auto;
  bottom: calc(100% + 4px);
}

.rich-select-search {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 9px;
  border-bottom: 1px solid var(--border-subtle);
}

.rich-select-search-icon {
  color: var(--text-subtle);
}

.rich-select-search input {
  width: 100%;
  min-width: 0;
  height: var(--control-h-sm);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  padding: 0 8px;
  font: inherit;
  font-size: 12.5px;
  color: var(--text-primary);
  background: var(--surface-subtle);
}

.rich-select-search input:focus {
  outline: none;
  border-color: var(--brand-accent);
  background: var(--surface);
}

.rich-select-list {
  flex: 1 1 auto;
  min-height: 0;
  list-style: none;
  margin: 0;
  padding: 4px;
  max-height: 260px;
  overflow-y: auto;
}

.rich-select-option {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 7px 9px;
  border-radius: var(--radius-sm);
  cursor: pointer;
  font-size: 13px;
  transition: background-color 0.12s ease;
}

.rich-select-option.is-active {
  background: var(--surface-hover);
}

.rich-select-option.is-selected {
  background: var(--brand-selected);
  color: var(--brand-text);
}

.rich-select-option.is-disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.rich-select-option-copy {
  display: grid;
  gap: 2px;
  min-width: 0;
  flex: 1;
}

.rich-select-option-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 500;
}

.rich-select-option-sub {
  color: var(--text-muted);
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rich-select-tag {
  flex: 0 0 auto;
  padding: 1px 7px;
  border-radius: var(--radius-xs);
  font-size: 11px;
  font-weight: 600;
  line-height: 1.5;
  white-space: nowrap;
}

.rich-select-tag.tone-neutral {
  color: var(--status-neutral-fg);
  background: var(--surface-soft);
}

.rich-select-tag.tone-brand {
  color: var(--brand-text);
  background: var(--brand-selected);
}

.rich-select-tag.tone-blue {
  color: var(--status-info-fg);
  background: var(--status-info-bg);
}

.rich-select-tag.tone-green {
  color: var(--status-success-fg);
  background: var(--status-success-bg);
}

.rich-select-tag.tone-amber {
  color: var(--status-warning-fg);
  background: var(--status-warning-bg);
}

.rich-select-empty {
  padding: 16px 12px;
  text-align: center;
  color: var(--text-muted);
  font-size: 13px;
}
</style>
