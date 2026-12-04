<script setup lang="ts">
import { computed, ref } from "vue";
import ActionButton from "./ActionButton.vue";
import AppIcon from "./AppIcon.vue";
import SegmentedControl, { type SegmentOption } from "./SegmentedControl.vue";
import {
  getThemePreview,
  getThemesByScheme,
  type ColorMode,
  type ProductThemeScope,
  type ResolvedColorScheme,
  type ThemeId,
  type ThemePresetMeta,
  type ThemePreviewColors,
} from "../theme/registry";
import { useTheme } from "../theme/runtime";

const props = withDefaults(
  defineProps<{
    presets?: readonly ThemePresetMeta[];
    product?: ProductThemeScope;
    hint?: string;
  }>(),
  {
    hint: "外观偏好即时生效并自动保存至配置文件",
  },
);

const theme = useTheme();

const modeOptions: readonly SegmentOption[] = [
  { value: "system", label: "跟随系统", icon: "sun-moon" },
  { value: "light", label: "浅色", icon: "sun" },
  { value: "dark", label: "深色", icon: "moon" },
];

const lightGroupRef = ref<HTMLElement>();
const darkGroupRef = ref<HTMLElement>();
const pendingNotice = ref<{
  scheme: ResolvedColorScheme;
  themeId: ThemeId;
  message: string;
} | null>(null);

const currentProduct = computed<ProductThemeScope>(() => props.product ?? theme.product.value);
const lightThemes = computed(() => getThemesByScheme("light", props.presets));
const darkThemes = computed(() => getThemesByScheme("dark", props.presets));

const selectedLightLabel = computed(
  () =>
    lightThemes.value.find((preset) => preset.id === theme.preference.value.lightTheme)?.label ??
    theme.preference.value.lightTheme,
);
const selectedDarkLabel = computed(
  () =>
    darkThemes.value.find((preset) => preset.id === theme.preference.value.darkTheme)?.label ??
    theme.preference.value.darkTheme,
);

const lightStatusText = computed(() => {
  if (theme.resolvedScheme.value === "light") return "当前生效";
  return theme.preference.value.mode === "system" ? "系统切浅色时启用" : "点击立即切换";
});

const darkStatusText = computed(() => {
  if (theme.resolvedScheme.value === "dark") return "当前生效";
  return theme.preference.value.mode === "system" ? "系统切深色时启用" : "点击立即切换";
});

function previewFor(preset: ThemePresetMeta): ThemePreviewColors {
  return getThemePreview(preset, currentProduct.value);
}

function isSelected(preset: ThemePresetMeta): boolean {
  return preset.scheme === "light"
    ? theme.preference.value.lightTheme === preset.id
    : theme.preference.value.darkTheme === preset.id;
}

function cardTabIndex(list: readonly ThemePresetMeta[], index: number): number {
  const selectedIndex = list.findIndex((item) => isSelected(item));
  if (selectedIndex >= 0) return selectedIndex === index ? 0 : -1;
  return index === 0 ? 0 : -1;
}

function handleModeChange(value: string) {
  pendingNotice.value = null;
  if (value === "system" || value === "light" || value === "dark") {
    theme.setMode(value as ColorMode);
  }
}

function handleSelectTheme(preset: ThemePresetMeta) {
  const result = theme.selectTheme(preset.id);
  if (!result.appliedImmediately && result.savedForScheme) {
    const schemeLabel = result.savedForScheme === "light" ? "浅色" : "深色";
    pendingNotice.value = {
      scheme: result.savedForScheme,
      themeId: preset.id,
      message: `已保存为${schemeLabel}主题，系统切换后生效`,
    };
  } else {
    pendingNotice.value = null;
  }
}

function handleGroupKeydown(
  scheme: ResolvedColorScheme,
  list: readonly ThemePresetMeta[],
  index: number,
  event: KeyboardEvent,
) {
  if (!list.length) return;
  let nextIndex = index;
  if (event.key === "ArrowRight" || event.key === "ArrowDown") {
    nextIndex = (index + 1) % list.length;
  } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
    nextIndex = (index - 1 + list.length) % list.length;
  } else if (event.key === "Home") {
    nextIndex = 0;
  } else if (event.key === "End") {
    nextIndex = list.length - 1;
  } else {
    return;
  }
  event.preventDefault();
  const nextPreset = list[nextIndex];
  if (!nextPreset) return;
  handleSelectTheme(nextPreset);
  const groupEl = scheme === "light" ? lightGroupRef.value : darkGroupRef.value;
  const radios = groupEl?.querySelectorAll<HTMLButtonElement>('[role="radio"]');
  radios?.[nextIndex]?.focus();
}

function handleReset() {
  pendingNotice.value = null;
  theme.resetTheme();
}
</script>

<template>
  <div class="theme-settings-panel">
    <div class="theme-mode-row">
      <div class="theme-mode-copy">
        <strong>外观模式</strong>
        <small>按系统明暗自动切换浅色与深色配对主题</small>
      </div>
      <div class="theme-mode-control">
        <SegmentedControl
          :model-value="theme.preference.value.mode"
          :options="modeOptions"
          aria-label="外观模式"
          @update:model-value="handleModeChange"
        />
      </div>
    </div>

    <div class="theme-group">
      <div class="theme-group-header">
        <div class="theme-group-title">
          <strong>浅色主题</strong>
          <span
            class="theme-group-badge"
            :class="{ 'is-active': theme.resolvedScheme.value === 'light' }"
            >{{ lightStatusText }}</span
          >
        </div>
        <span class="theme-group-current">{{ selectedLightLabel }}</span>
      </div>
      <p
        v-if="pendingNotice && pendingNotice.scheme === 'light'"
        class="theme-pending-notice"
        role="status"
      >
        {{ pendingNotice.message }}
      </p>
      <div ref="lightGroupRef" class="theme-swatch-grid" role="radiogroup" aria-label="浅色主题">
        <button
          v-for="(preset, index) in lightThemes"
          :key="preset.id"
          type="button"
          role="radio"
          class="theme-swatch-card"
          :class="{
            'is-selected': isSelected(preset),
            'is-active-scheme': theme.resolvedScheme.value === 'light',
          }"
          :aria-checked="isSelected(preset)"
          :tabindex="cardTabIndex(lightThemes, index)"
          :data-theme-id="preset.id"
          :title="preset.description"
          :style="{
            backgroundColor: previewFor(preset).canvas,
            color: previewFor(preset).text,
          }"
          @click="handleSelectTheme(preset)"
          @keydown="handleGroupKeydown('light', lightThemes, index, $event)"
        >
          <span class="theme-swatch-top">
            <span class="theme-swatch-chips" aria-hidden="true">
              <span
                class="theme-swatch-chip"
                :style="{ backgroundColor: previewFor(preset).surface }"
              />
              <span
                class="theme-swatch-chip"
                :style="{ backgroundColor: previewFor(preset).accent }"
              />
              <span
                class="theme-swatch-chip"
                :style="{ backgroundColor: previewFor(preset).selected }"
              />
            </span>
            <span v-if="isSelected(preset)" class="theme-swatch-check" aria-hidden="true">
              <AppIcon name="check" :size="11" />
            </span>
          </span>
          <span class="theme-swatch-label">{{ preset.label }}</span>
        </button>
      </div>
    </div>

    <div class="theme-group">
      <div class="theme-group-header">
        <div class="theme-group-title">
          <strong>深色主题</strong>
          <span
            class="theme-group-badge"
            :class="{ 'is-active': theme.resolvedScheme.value === 'dark' }"
            >{{ darkStatusText }}</span
          >
        </div>
        <span class="theme-group-current">{{ selectedDarkLabel }}</span>
      </div>
      <p
        v-if="pendingNotice && pendingNotice.scheme === 'dark'"
        class="theme-pending-notice"
        role="status"
      >
        {{ pendingNotice.message }}
      </p>
      <div ref="darkGroupRef" class="theme-swatch-grid" role="radiogroup" aria-label="深色主题">
        <button
          v-for="(preset, index) in darkThemes"
          :key="preset.id"
          type="button"
          role="radio"
          class="theme-swatch-card"
          :class="{
            'is-selected': isSelected(preset),
            'is-active-scheme': theme.resolvedScheme.value === 'dark',
          }"
          :aria-checked="isSelected(preset)"
          :tabindex="cardTabIndex(darkThemes, index)"
          :data-theme-id="preset.id"
          :title="preset.description"
          :style="{
            backgroundColor: previewFor(preset).canvas,
            color: previewFor(preset).text,
          }"
          @click="handleSelectTheme(preset)"
          @keydown="handleGroupKeydown('dark', darkThemes, index, $event)"
        >
          <span class="theme-swatch-top">
            <span class="theme-swatch-chips" aria-hidden="true">
              <span
                class="theme-swatch-chip"
                :style="{ backgroundColor: previewFor(preset).surface }"
              />
              <span
                class="theme-swatch-chip"
                :style="{ backgroundColor: previewFor(preset).accent }"
              />
              <span
                class="theme-swatch-chip"
                :style="{ backgroundColor: previewFor(preset).selected }"
              />
            </span>
            <span v-if="isSelected(preset)" class="theme-swatch-check" aria-hidden="true">
              <AppIcon name="check" :size="11" />
            </span>
          </span>
          <span class="theme-swatch-label">{{ preset.label }}</span>
        </button>
      </div>
    </div>

    <div class="theme-panel-footer">
      <span class="theme-panel-hint">{{ hint }}</span>
      <ActionButton variant="outline" size="sm" @click="handleReset">恢复默认</ActionButton>
    </div>
  </div>
</template>

<style scoped>
.theme-settings-panel {
  display: grid;
  gap: 16px;
}

.theme-mode-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px 16px;
  padding-bottom: 14px;
  border-bottom: 1px solid var(--border-subtle);
}

.theme-mode-copy {
  display: grid;
  gap: 2px;
}

.theme-mode-copy strong {
  font-size: 13.5px;
  color: var(--text-primary);
}

.theme-mode-copy small {
  font-size: 12px;
  color: var(--text-muted);
}

.theme-mode-control {
  width: 276px;
  max-width: 100%;
  flex: 0 0 auto;
}

.theme-group {
  display: grid;
  gap: 10px;
}

.theme-group + .theme-group {
  padding-top: 14px;
  border-top: 1px solid var(--border-subtle);
}

.theme-group-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.theme-group-title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.theme-group-title strong {
  font-size: 13px;
  color: var(--text-primary);
}

.theme-group-badge {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 7px;
  border-radius: var(--radius-xs);
  background: var(--surface-soft);
  color: var(--text-muted);
  font-size: 11px;
  font-weight: 500;
}

.theme-group-badge.is-active {
  background: var(--brand-soft);
  color: var(--brand-text);
  font-weight: 600;
}

.theme-group-current {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-muted);
}

.theme-pending-notice {
  margin: 0;
  padding: 7px 10px;
  border: 1px solid var(--brand-border);
  border-radius: var(--radius-sm);
  background: var(--brand-soft);
  color: var(--brand-text);
  font-size: 12px;
  font-weight: 500;
}

.theme-swatch-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(156px, 1fr));
  gap: 10px;
}

.theme-swatch-card {
  position: relative;
  display: grid;
  gap: 10px;
  padding: 10px;
  border: 1.5px solid var(--border-control);
  border-radius: var(--radius-sm);
  text-align: left;
  cursor: pointer;
  transition:
    border-color 0.14s ease,
    box-shadow 0.14s ease,
    transform 0.14s ease;
}

.theme-swatch-card:hover {
  border-color: var(--border-control-hover);
  box-shadow: var(--shadow-card-hover);
}

.theme-swatch-card.is-selected {
  border-color: var(--brand-accent);
  box-shadow: 0 0 0 1px var(--brand-accent);
}

.theme-swatch-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.theme-swatch-chips {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.theme-swatch-chip {
  width: 20px;
  height: 20px;
  border-radius: var(--radius-xs);
  border: 1px solid var(--border);
  flex: 0 0 auto;
}

.theme-swatch-check {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  border-radius: 999px;
  background: var(--brand-accent);
  color: var(--text-on-brand);
  flex: 0 0 auto;
}

.theme-swatch-label {
  font-size: 12px;
  font-weight: 600;
  line-height: 1.3;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.theme-panel-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 14px;
  padding-top: 12px;
  border-top: 1px solid var(--border-subtle);
}

.theme-panel-hint {
  font-size: 12px;
  color: var(--text-muted);
}

@media (prefers-reduced-motion: reduce) {
  .theme-swatch-card {
    transition-duration: 0ms !important;
  }
}
</style>
