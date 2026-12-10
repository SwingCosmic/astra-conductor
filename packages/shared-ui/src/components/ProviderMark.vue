<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { resolveIconDisplay, type IconAssetMeta } from "../presentation";
import { useTheme } from "../theme/runtime";
import BrandGlyph from "./BrandGlyph.vue";

const props = withDefaults(
  defineProps<{
    name: string;
    icon?: string | IconAssetMeta | null;
    size?: "md" | "sm";
  }>(),
  {
    size: "md",
  },
);

const { resolvedScheme } = useTheme();
const failed = ref(false);
const resolvedIcon = computed(() => resolveIconDisplay(props.icon, resolvedScheme.value));
const hasIcon = computed(() => Boolean(resolvedIcon.value && !failed.value));
const fallbackChar = computed(() => props.name.trim().charAt(0).toUpperCase() || "?");

const plateClass = computed(() => {
  if (!hasIcon.value || !resolvedIcon.value) return "is-fallback";
  const plate = resolvedIcon.value.plate;
  if (props.size === "sm") {
    return plate === "high-contrast"
      ? "provider-mark--plate-high-contrast"
      : "provider-mark--plate-none";
  }
  if (plate === "none") return "provider-mark--plate-none";
  if (plate === "high-contrast") return "provider-mark--plate-high-contrast";
  return "provider-mark--plate-theme";
});

watch(
  () => props.icon,
  () => {
    failed.value = false;
  },
);
</script>

<template>
  <span
    class="provider-mark"
    :class="[`provider-mark--${size}`, plateClass]"
    :data-icon-kind="hasIcon ? resolvedIcon?.kind : 'fallback'"
    aria-hidden="true"
  >
    <BrandGlyph
      v-if="hasIcon && props.icon"
      class="provider-mark__glyph"
      :icon="props.icon"
      @error="failed = true"
    />
    <template v-else>{{ fallbackChar }}</template>
  </span>
</template>

<style>
.provider-mark {
  display: grid;
  flex: 0 0 auto;
  place-items: center;
  font-weight: 700;
}

.provider-mark--md {
  width: 34px;
  height: 34px;
  border-radius: var(--radius-md);
  color: var(--text-primary);
  font-size: 18px;
}

.provider-mark--sm {
  width: 20px;
  height: 20px;
  border-radius: var(--radius-xs);
  color: inherit;
  font-size: 11px;
}

.provider-mark--plate-theme {
  background: var(--surface-subtle);
  box-shadow: inset 0 0 0 1px var(--border);
}

:root[data-color-scheme="light"] .provider-mark--plate-theme {
  background: var(--surface);
}

.provider-mark--plate-none {
  background: transparent;
  box-shadow: none;
}

.provider-mark--plate-high-contrast {
  background: var(--surface-icon-plate);
  box-shadow: inset 0 0 0 1px var(--border);
}

.provider-mark.is-fallback {
  color: var(--text-primary);
  background: var(--surface-soft);
  box-shadow: inset 0 0 0 1px var(--border);
}

.provider-mark--md .provider-mark__glyph {
  width: 22px;
  height: 22px;
}

.provider-mark--md.provider-mark--plate-none .provider-mark__glyph {
  width: 32px;
  height: 32px;
  border-radius: 7px;
}

.provider-mark--sm .provider-mark__glyph {
  width: 16px;
  height: 16px;
}

.provider-mark--sm[data-icon-kind="self-backed"] .provider-mark__glyph {
  border-radius: 4px;
}

.provider-mark--sm.provider-mark--plate-high-contrast .provider-mark__glyph {
  width: 14px;
  height: 14px;
}
</style>
