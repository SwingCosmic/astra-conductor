<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from "vue";
import AppIcon from "./AppIcon.vue";
import type { BuiltinIconName } from "./icons";
import {
  getThemePreset,
  getThemePreview,
  type ColorMode,
  type ProductThemeScope,
  type ThemePresetMeta,
} from "../theme/registry";
import { useTheme } from "../theme/runtime";

interface ModeOption {
  readonly value: ColorMode;
  readonly label: string;
  readonly icon: BuiltinIconName;
}

const MODE_OPTIONS: readonly ModeOption[] = [
  { value: "system", label: "跟随系统", icon: "sun-moon" },
  { value: "light", label: "浅色", icon: "sun" },
  { value: "dark", label: "深色", icon: "moon" },
];

const props = withDefaults(
  defineProps<{
    presets?: readonly ThemePresetMeta[];
    product?: ProductThemeScope;
    showChangeTheme?: boolean;
    compact?: boolean;
  }>(),
  {
    showChangeTheme: true,
    compact: false,
  },
);

const emit = defineEmits<{ openThemeSettings: [] }>();

const theme = useTheme();

const rootRef = ref<HTMLElement>();
const triggerRef = ref<HTMLButtonElement>();
const menuRef = ref<HTMLElement>();
const open = ref(false);
const activeIndex = ref(0);
const popoverStyle = ref<Record<string, string>>({});
const popoverId = useId();

const currentProduct = computed<ProductThemeScope>(
  () => props.product ?? theme.product.value,
);
const activeModeOption = computed<ModeOption>(
  () =>
    MODE_OPTIONS.find(item => item.value === theme.preference.value.mode) ??
    MODE_OPTIONS[0]!,
);
const activePreset = computed(
  () =>
    getThemePreset(theme.activeThemeId.value, props.presets) ?? theme.activePreset.value,
);
const activePreview = computed(() =>
  getThemePreview(activePreset.value, currentProduct.value),
);

const triggerAriaLabel = computed(
  () =>
    `外观模式：${activeModeOption.value.label}（当前主题：${activePreset.value.label}）`,
);

function syncActiveIndex() {
  const index = MODE_OPTIONS.findIndex(
    item => item.value === theme.preference.value.mode,
  );
  activeIndex.value = index >= 0 ? index : 0;
}

function getMenuItems(): HTMLButtonElement[] {
  if (!menuRef.value) return [];
  return Array.from(
    menuRef.value.querySelectorAll<HTMLButtonElement>(
      '[role="menuitemradio"], [role="menuitem"]',
    ),
  );
}

function updatePlacement() {
  if (typeof window === "undefined" || !triggerRef.value) return;
  const rect = triggerRef.value.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) {
    popoverStyle.value = {};
    return;
  }
  const width = Math.min(228, window.innerWidth - 16);
  const estimatedHeight = props.showChangeTheme ? 216 : 168;
  const spaceBelow = window.innerHeight - rect.bottom;
  const openAbove = rect.top > spaceBelow && spaceBelow < estimatedHeight;
  const isRightAligned = rect.left + width > window.innerWidth - 8;

  const style: Record<string, string> = {
    position: "fixed",
    width: `${width}px`,
  };
  if (isRightAligned) {
    const rightOffset = Math.max(8, window.innerWidth - rect.right);
    style.right = `${Math.min(rightOffset, Math.max(8, window.innerWidth - width - 8))}px`;
    style.left = "auto";
  } else {
    style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))}px`;
    style.right = "auto";
  }
  if (openAbove) {
    style.top = "auto";
    style.bottom = `${window.innerHeight - rect.top + 6}px`;
  } else {
    style.top = `${rect.bottom + 6}px`;
    style.bottom = "auto";
  }
  popoverStyle.value = style;
}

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

function focusActiveItem() {
  const buttons = getMenuItems();
  buttons[activeIndex.value]?.focus();
}

watch(open, async isOpen => {
  if (!isOpen) {
    detachPositionListeners();
    return;
  }
  syncActiveIndex();
  updatePlacement();
  attachPositionListeners();
  await nextTick();
  focusActiveItem();
});

function toggle() {
  open.value = !open.value;
}

function close(restoreFocus = false) {
  if (!open.value) return;
  open.value = false;
  if (restoreFocus) void nextTick(() => triggerRef.value?.focus());
}

function handleSelectMode(mode: ColorMode) {
  theme.setMode(mode);
}

function handleOpenThemeSettings() {
  close(false);
  emit("openThemeSettings");
}

function move(delta: number) {
  const buttons = getMenuItems();
  if (!buttons.length) return;
  activeIndex.value = (activeIndex.value + delta + buttons.length) % buttons.length;
  focusActiveItem();
}

function onTriggerKeydown(event: KeyboardEvent) {
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    open.value = true;
  } else if (event.key === "Escape" && open.value) {
    event.preventDefault();
    close(true);
  }
}

function onPopoverKeydown(event: KeyboardEvent) {
  if (event.key === "Escape") {
    event.preventDefault();
    close(true);
    return;
  }
  if (event.key === "ArrowDown") {
    event.preventDefault();
    move(1);
  } else if (event.key === "ArrowUp") {
    event.preventDefault();
    move(-1);
  } else if (event.key === "Home") {
    event.preventDefault();
    activeIndex.value = 0;
    focusActiveItem();
  } else if (event.key === "End") {
    event.preventDefault();
    activeIndex.value = Math.max(0, getMenuItems().length - 1);
    focusActiveItem();
  }
}

function onModeItemKeydown(mode: ColorMode, event: KeyboardEvent) {
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    handleSelectMode(mode);
  }
}

function onChangeThemeKeydown(event: KeyboardEvent) {
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    handleOpenThemeSettings();
  }
}

function onDocumentPointerDown(event: PointerEvent) {
  if (open.value && rootRef.value && !rootRef.value.contains(event.target as Node)) {
    close(false);
  }
}

onMounted(() => document.addEventListener("pointerdown", onDocumentPointerDown));
onBeforeUnmount(() => {
  document.removeEventListener("pointerdown", onDocumentPointerDown);
  detachPositionListeners();
});
</script>

<template>
  <div
    ref="rootRef"
    class="theme-quick-switch"
    :class="{ 'is-open': open, 'is-compact': compact }">
    <button
      ref="triggerRef"
      type="button"
      class="theme-quick-trigger"
      :class="{ 'is-open': open }"
      :aria-label="triggerAriaLabel"
      :title="triggerAriaLabel"
      aria-haspopup="menu"
      :aria-expanded="open"
      :aria-controls="popoverId"
      @click="toggle"
      @keydown="onTriggerKeydown">
      <AppIcon :name="activeModeOption.icon" :size="15" class="theme-quick-mode-icon" />
      <span class="theme-quick-label">{{ activeModeOption.label }}</span>
      <AppIcon
        name="chevron-down"
        :size="13"
        class="theme-quick-chevron"
        :class="{ 'is-open': open }" />
    </button>

    <div
      v-if="open"
      :id="popoverId"
      ref="menuRef"
      class="theme-quick-popover"
      role="menu"
      aria-label="外观模式"
      :style="popoverStyle"
      @keydown="onPopoverKeydown">
      <div class="theme-quick-list">
        <button
          v-for="(option, index) in MODE_OPTIONS"
          :key="option.value"
          type="button"
          role="menuitemradio"
          class="theme-quick-item"
          :class="{
            'is-selected': option.value === theme.preference.value.mode,
            'is-active': index === activeIndex,
          }"
          :aria-checked="option.value === theme.preference.value.mode"
          :data-mode="option.value"
          @mouseenter="activeIndex = index"
          @click="handleSelectMode(option.value)"
          @keydown="onModeItemKeydown(option.value, $event)">
          <AppIcon :name="option.icon" :size="15" class="theme-quick-item-icon" />
          <span class="theme-quick-item-label">{{ option.label }}</span>
          <AppIcon
            v-if="option.value === theme.preference.value.mode"
            name="check"
            :size="14"
            class="theme-quick-check" />
        </button>
      </div>

      <div class="theme-quick-theme-box">
        <div class="theme-quick-current">
          <span
            class="theme-quick-dot"
            :style="{
              backgroundColor: activePreview.accent,
              boxShadow: `0 0 0 2px ${activePreview.canvas}`,
            }"
            aria-hidden="true" />
          <div class="theme-quick-current-copy">
            <span class="theme-quick-current-caption">当前主题</span>
            <strong class="theme-quick-current-name">{{ activePreset.label }}</strong>
          </div>
        </div>

        <button
          v-if="showChangeTheme"
          type="button"
          role="menuitem"
          class="theme-quick-change-btn"
          :class="{ 'is-active': activeIndex === MODE_OPTIONS.length }"
          @mouseenter="activeIndex = MODE_OPTIONS.length"
          @click="handleOpenThemeSettings"
          @keydown="onChangeThemeKeydown">
          <span>更换主题</span>
          <AppIcon name="chevron-right" :size="13" />
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.theme-quick-switch {
  position: relative;
  width: 100%;
}

.theme-quick-switch.is-compact {
  width: auto;
  flex: 0 0 auto;
}

.theme-quick-switch.is-compact .theme-quick-trigger {
  width: auto;
  height: 30px;
  padding: 0 8px;
  gap: 5px;
}

.theme-quick-switch.is-compact .theme-quick-label {
  flex: 0 0 auto;
}

.theme-quick-trigger {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  height: 30px;
  padding: 0 9px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--surface);
  color: var(--text-primary);
  font-size: 12px;
  font-weight: 500;
  text-align: left;
  cursor: pointer;
  transition:
    background-color 0.14s ease,
    border-color 0.14s ease,
    color 0.14s ease;
}

.theme-quick-trigger:hover {
  background: var(--surface-hover);
  border-color: var(--border-control-hover);
}

.theme-quick-trigger.is-open {
  background: var(--brand-selected);
  border-color: var(--brand-border);
  color: var(--brand-text);
  font-weight: 600;
}

.theme-quick-mode-icon {
  flex: 0 0 auto;
  color: var(--text-muted);
}

.theme-quick-trigger.is-open .theme-quick-mode-icon {
  color: var(--brand-text);
}

.theme-quick-label {
  flex: 1 1 auto;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.theme-quick-chevron {
  flex: 0 0 auto;
  color: var(--text-subtle);
  transition: transform 0.14s ease;
}

.theme-quick-trigger.is-open .theme-quick-chevron {
  color: var(--brand-text);
  transform: rotate(180deg);
}

.theme-quick-popover {
  position: absolute;
  z-index: 60;
  left: 0;
  bottom: calc(100% + 6px);
  width: 228px;
  padding: 8px;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--surface);
  box-shadow: var(--shadow-popover);
  display: grid;
  gap: 8px;
}

.theme-quick-list {
  display: grid;
  gap: 2px;
}

.theme-quick-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  height: 30px;
  padding: 0 8px;
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-secondary);
  font-size: 12.5px;
  font-weight: 500;
  text-align: left;
  cursor: pointer;
  transition:
    background-color 0.12s ease,
    border-color 0.12s ease,
    color 0.12s ease;
}

.theme-quick-item:hover,
.theme-quick-item:focus-visible,
.theme-quick-item.is-active {
  background: var(--surface-hover);
  color: var(--text-primary);
  outline: none;
}

.theme-quick-item.is-selected {
  background: var(--brand-selected);
  border-color: var(--brand-border);
  color: var(--brand-text);
  font-weight: 600;
}

.theme-quick-item-icon {
  flex: 0 0 auto;
}

.theme-quick-item-label {
  flex: 1 1 auto;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.theme-quick-check {
  flex: 0 0 auto;
  color: var(--brand-text);
}

.theme-quick-theme-box {
  display: grid;
  gap: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--border-subtle);
}

.theme-quick-current {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 4px;
}

.theme-quick-dot {
  width: 10px;
  height: 10px;
  border-radius: 999px;
  flex: 0 0 auto;
}

.theme-quick-current-copy {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  flex: 1 1 auto;
  min-width: 0;
}

.theme-quick-current-caption {
  font-size: 11px;
  color: var(--text-muted);
  flex: 0 0 auto;
}

.theme-quick-current-name {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.theme-quick-change-btn {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  height: 30px;
  padding: 0 9px;
  border: 1px solid var(--border-control);
  border-radius: var(--radius-sm);
  background: var(--surface-subtle);
  color: var(--text-primary);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition:
    background-color 0.12s ease,
    border-color 0.12s ease,
    color 0.12s ease;
}

.theme-quick-change-btn:hover,
.theme-quick-change-btn:focus-visible,
.theme-quick-change-btn.is-active {
  background: var(--surface-hover);
  border-color: var(--border-control-hover);
  color: var(--brand-text);
  outline: none;
}

@media (max-width: 720px) {
  .theme-quick-switch {
    width: auto;
  }

  .theme-quick-trigger {
    width: 30px;
    height: 30px;
    padding: 0;
    justify-content: center;
  }

  .theme-quick-label,
  .theme-quick-chevron {
    display: none;
  }

  .theme-quick-popover {
    left: auto;
    right: 0;
    top: calc(100% + 6px);
    bottom: auto;
  }
}

@media (prefers-reduced-motion: reduce) {
  .theme-quick-trigger,
  .theme-quick-chevron,
  .theme-quick-item,
  .theme-quick-change-btn {
    transition-duration: 0ms !important;
  }
}
</style>
