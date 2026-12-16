<script setup lang="ts">
import { computed } from "vue";
import AppIcon from "./AppIcon.vue";
import type { IconName } from "./icons";
import { getModalityMeta, MODALITY_ORDER } from "./modality-meta";

const props = withDefaults(
  defineProps<{
    inputs?: readonly string[];
    outputs?: readonly string[];
    primaryInput?: string;
    primaryOutput?: string;
    editable?: boolean;
    side?: "input" | "output";
    disabled?: boolean;
    unknown?: boolean;
    size?: "sm" | "md";
  }>(),
  {
    inputs: () => [],
    outputs: () => [],
    editable: false,
    unknown: false,
    size: "md",
  },
);

const emit = defineEmits<{ toggle: [side: "input" | "output", modality: string] }>();

const iconSize = computed(() => (props.size === "sm" ? 13 : 15));
const arrowSize = computed(() => (props.size === "sm" ? 11 : 12));

function label(modality: string): string {
  return getModalityMeta(modality)?.label ?? modality;
}

function iconName(modality: string): IconName {
  return getModalityMeta(modality)?.icon ?? "modality-file";
}

function tone(modality: string): string {
  return getModalityMeta(modality)?.tone ?? "file";
}

function role(
  side: "input" | "output",
  modality: string,
  index: number,
): "主输入" | "主输出" | "可选" {
  if (
    side === "output" &&
    (modality === props.primaryOutput || (!props.primaryOutput && index === 0))
  ) {
    return "主输出";
  }
  if (
    side === "input" &&
    (modality === props.primaryInput || (!props.primaryInput && index === 0))
  ) {
    return "主输入";
  }
  return "可选";
}

function isOptional(side: "input" | "output", modality: string, index: number): boolean {
  return role(side, modality, index) === "可选";
}

function tooltip(side: "input" | "output", modality: string, index: number): string {
  const name = label(modality);
  return isOptional(side, modality, index) ? `${name}（可选）` : name;
}

function accessible(side: "input" | "output", modality: string, index: number): string {
  return `${side === "input" ? "输入" : "输出"}：${label(modality)}（${role(side, modality, index)}）`;
}

const summary = computed(() => {
  if (props.unknown) return "模态待核实";
  const input = props.inputs
    .map((item, index) => `${label(item)}（${role("input", item, index)}）`)
    .join("、");
  const output = props.outputs
    .map((item, index) => `${label(item)}（${role("output", item, index)}）`)
    .join("、");
  if (!input && !output) return "模态待核实";
  return `输入：${input || "未知"}；输出：${output || "未知"}`;
});

const sides = computed(() => (props.side ? [props.side] : (["input", "output"] as const)));
function items(side: "input" | "output") {
  const selected = side === "input" ? props.inputs : props.outputs;
  return (
    props.editable && props.side ? [...new Set([...MODALITY_ORDER, ...selected])] : selected
  ).map((key) => {
    const index = selected.indexOf(key);
    const active = index >= 0;
    const primary = active && !isOptional(side, key, index);
    return {
      key,
      active,
      primary,
      interactive: props.editable && !(side === "output" && primary),
      label: active
        ? accessible(side, key, index)
        : (side === "input" ? "输入" : "输出") + "：" + label(key) + "（未选）",
      title: active ? tooltip(side, key, index) : label(key) + "（未选）",
    };
  });
}
</script>
<template>
  <div class="modality-icons" :class="`is-${size}`" role="group" :aria-label="summary">
    <span
      v-if="unknown"
      class="modality-badge is-unknown"
      title="待核实：补充型号类型或模态"
      role="img"
      aria-label="模态待核实"
    >
      <AppIcon name="question" :size="iconSize" :stroke-width="1.9" />
    </span>
    <template v-for="(direction, i) in unknown ? [] : sides" :key="direction">
      <span v-if="i" class="modality-arrow" aria-hidden="true">
        <AppIcon name="arrow-right" :size="arrowSize" :stroke-width="1.8" />
      </span>
      <span class="modality-side">
        <component
          v-for="item in items(direction)"
          :key="item.key"
          :is="item.interactive ? 'button' : 'span'"
          class="modality-badge"
          :class="[
            'is-' + tone(item.key),
            item.primary ? 'is-primary' : item.active ? 'is-optional' : 'is-off',
            { 'is-interactive': item.interactive },
          ]"
          :data-direction="direction"
          :data-modality="item.key"
          :type="item.interactive ? 'button' : undefined"
          :disabled="item.interactive && disabled"
          :aria-pressed="item.interactive ? item.active : undefined"
          :role="item.interactive ? undefined : 'img'"
          :title="item.title"
          :aria-label="item.label"
          @click="item.interactive && !disabled && emit('toggle', direction, item.key)"
        >
          <AppIcon
            :name="iconName(item.key)"
            :size="iconSize"
            :stroke-width="item.primary ? 1.95 : 1.75"
          />
        </component>
      </span>
    </template>
  </div>
</template>
<style scoped>
.modality-icons {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}

.modality-icons.is-sm {
  gap: 4px;
}

.modality-badge.is-off {
  color: var(--text-muted);
  background: transparent;
  border: 1px solid var(--border-control);
}
.modality-badge.is-interactive:hover {
  border-color: var(--mod-fg);
}
.modality-side {
  flex-wrap: wrap;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.modality-icons.is-sm .modality-side {
  gap: 3px;
}

.modality-arrow {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--text-subtle);
}

.modality-badge {
  --mod-fg: var(--status-neutral-fg);
  --mod-bg: var(--status-neutral-bg);
  --mod-border: var(--status-neutral-border);

  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 1px solid var(--mod-border);
  border-radius: var(--radius-sm);
  background: var(--mod-bg);
  color: var(--mod-fg);
  cursor: default;
  transition:
    background-color 0.14s ease,
    border-color 0.14s ease,
    color 0.14s ease,
    box-shadow 0.14s ease;
}

.modality-icons.is-sm .modality-badge {
  width: 20px;
  height: 20px;
  border-radius: 5px;
}

.modality-badge.is-text {
  --mod-fg: var(--aux-blue-fg);
  --mod-bg: var(--aux-blue-bg);
  --mod-border: var(--aux-blue-border);
}

.modality-badge.is-image {
  --mod-fg: var(--aux-green-fg);
  --mod-bg: var(--aux-green-bg);
  --mod-border: var(--aux-green-border);
}

.modality-badge.is-audio {
  --mod-fg: var(--aux-purple-fg);
  --mod-bg: var(--aux-purple-bg);
  --mod-border: var(--aux-purple-border);
}

.modality-badge.is-video {
  --mod-fg: var(--aux-orange-fg);
  --mod-bg: var(--aux-orange-bg);
  --mod-border: var(--aux-orange-border);
}

.modality-badge.is-file {
  --mod-fg: var(--aux-pink-fg);
  --mod-bg: var(--aux-pink-bg);
  --mod-border: var(--aux-pink-border);
}

.modality-badge.is-choice {
  --mod-fg: var(--aux-cyan-fg);
  --mod-bg: var(--aux-cyan-bg);
  --mod-border: var(--aux-cyan-border);
}

.modality-badge.is-vector {
  --mod-fg: var(--aux-indigo-fg);
  --mod-bg: var(--aux-indigo-bg);
  --mod-border: var(--aux-indigo-border);
}

.modality-badge.is-scores {
  --mod-fg: var(--aux-amber-fg);
  --mod-bg: var(--aux-amber-bg);
  --mod-border: var(--aux-amber-border);
}

.modality-badge.is-primary {
  background: var(--mod-bg);
  border-color: var(--mod-border);
  color: var(--mod-fg);
}

.modality-badge.is-optional {
  background: color-mix(in srgb, var(--mod-bg) 40%, transparent);
  border-color: color-mix(in srgb, var(--mod-border) 55%, transparent);
  color: color-mix(in srgb, var(--mod-fg) 82%, var(--text-muted));
}

.modality-badge.is-optional:hover,
.modality-badge.is-optional:focus-visible {
  background: color-mix(in srgb, var(--mod-bg) 72%, transparent);
  border-color: var(--mod-border);
  color: var(--mod-fg);
}

.modality-badge.is-interactive {
  cursor: pointer;
}

.modality-badge.is-interactive:focus-visible {
  outline: none;
  box-shadow: var(--focus-ring);
}

.modality-badge.is-unknown {
  background: transparent;
  border: 1px dashed var(--border-control);
  color: var(--text-muted);
}
</style>
