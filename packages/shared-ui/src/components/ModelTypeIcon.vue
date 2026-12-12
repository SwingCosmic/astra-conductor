<script setup lang="ts">
import { computed } from "vue";
import AppIcon from "./AppIcon.vue";
import { getModelTypeMeta, type ModelTypeVisualMeta } from "./modality-meta";

const props = withDefaults(
  defineProps<{
    modelType?: string | null;
    modelTypes?: readonly string[];
    unknown?: boolean;
    size?: "sm" | "md";
  }>(),
  {
    modelType: null,
    modelTypes: undefined,
    unknown: false,
    size: "sm",
  },
);

const iconSize = computed(() => (props.size === "sm" ? 13 : 15));

const resolvedItems = computed<readonly ModelTypeVisualMeta[]>(() => {
  if (props.unknown) return [];
  const raw = props.modelTypes?.length
    ? props.modelTypes
    : props.modelType
      ? [props.modelType]
      : [];
  const seen = new Set<string>();
  const items: ModelTypeVisualMeta[] = [];
  for (const type of raw) {
    if (seen.has(type)) continue;
    const meta = getModelTypeMeta(type);
    if (meta) {
      seen.add(type);
      items.push(meta);
    }
  }
  return items;
});

const isUnknown = computed(() => props.unknown || resolvedItems.value.length === 0);
</script>

<template>
  <span class="model-type-icons" :class="`is-${size}`">
    <span
      v-if="isUnknown"
      class="model-type-badge is-unknown"
      title="待核实"
      role="img"
      aria-label="待核实"
    >
      <AppIcon name="question" :size="iconSize" :stroke-width="1.9" />
    </span>
    <span
      v-for="item in resolvedItems"
      v-else
      :key="item.key"
      class="model-type-badge"
      :class="'is-' + item.tone"
      :title="item.label"
      role="img"
      :aria-label="item.label"
    >
      <AppIcon :name="item.icon" :size="iconSize" :stroke-width="1.9" />
    </span>
  </span>
</template>

<style scoped>
.model-type-icons {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  flex: 0 0 auto;
}

.model-type-icons.is-md {
  gap: 4px;
}

.model-type-badge {
  --type-fg: var(--status-neutral-fg);
  --type-bg: var(--status-neutral-bg);
  --type-border: var(--status-neutral-border);

  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  width: 20px;
  height: 20px;
  border: 1px solid var(--type-border);
  border-radius: 5px;
  background: var(--type-bg);
  color: var(--type-fg);
}

.model-type-icons.is-md .model-type-badge {
  width: 24px;
  height: 24px;
  border-radius: var(--radius-sm);
}

.model-type-badge.is-text {
  --type-fg: var(--aux-blue-fg);
  --type-bg: var(--aux-blue-bg);
  --type-border: var(--aux-blue-border);
}

.model-type-badge.is-image {
  --type-fg: var(--aux-green-fg);
  --type-bg: var(--aux-green-bg);
  --type-border: var(--aux-green-border);
}

.model-type-badge.is-audio {
  --type-fg: var(--aux-purple-fg);
  --type-bg: var(--aux-purple-bg);
  --type-border: var(--aux-purple-border);
}

.model-type-badge.is-video {
  --type-fg: var(--aux-orange-fg);
  --type-bg: var(--aux-orange-bg);
  --type-border: var(--aux-orange-border);
}

.model-type-badge.is-file {
  --type-fg: var(--aux-pink-fg);
  --type-bg: var(--aux-pink-bg);
  --type-border: var(--aux-pink-border);
}

.model-type-badge.is-choice {
  --type-fg: var(--aux-cyan-fg);
  --type-bg: var(--aux-cyan-bg);
  --type-border: var(--aux-cyan-border);
}

.model-type-badge.is-vector {
  --type-fg: var(--aux-indigo-fg);
  --type-bg: var(--aux-indigo-bg);
  --type-border: var(--aux-indigo-border);
}

.model-type-badge.is-scores {
  --type-fg: var(--aux-amber-fg);
  --type-bg: var(--aux-amber-bg);
  --type-border: var(--aux-amber-border);
}

.model-type-badge.is-unknown {
  background: transparent;
  border: 1px dashed var(--border-control);
  color: var(--text-muted);
}
</style>
