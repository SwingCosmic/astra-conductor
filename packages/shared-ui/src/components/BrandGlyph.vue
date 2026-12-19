<script setup lang="ts">
import { computed } from "vue";
import { resolveIconDisplay, type IconAssetMeta } from "../presentation";
import type { ResolvedColorScheme } from "../theme/registry";
import { useTheme } from "../theme/runtime";

const props = defineProps<{
  icon: string | IconAssetMeta;
  scheme?: ResolvedColorScheme;
}>();

const emit = defineEmits<{ error: [] }>();

const { resolvedScheme } = useTheme();
const effectiveScheme = computed<ResolvedColorScheme>(
  () => props.scheme ?? resolvedScheme.value,
);
const resolved = computed(() => resolveIconDisplay(props.icon, effectiveScheme.value));

const maskStyle = computed(() => {
  const src = resolved.value?.src;
  if (!src) return undefined;
  const url = `url("${src.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}")`;
  return {
    WebkitMaskImage: url,
    maskImage: url,
  };
});
</script>

<template>
  <span
    v-if="resolved && resolved.kind === 'monochrome'"
    class="brand-glyph brand-glyph--mask"
    :style="maskStyle"
    aria-hidden="true" />
  <img
    v-else-if="resolved"
    class="brand-glyph brand-glyph--img"
    :src="resolved.src"
    alt=""
    @error="emit('error')" />
</template>

<style>
.brand-glyph {
  flex: 0 0 auto;
}

.brand-glyph--mask {
  display: inline-block;
  background-color: currentColor;
  -webkit-mask-position: center;
  -webkit-mask-repeat: no-repeat;
  -webkit-mask-size: contain;
  mask-position: center;
  mask-repeat: no-repeat;
  mask-size: contain;
}

.brand-glyph--img {
  display: block;
  object-fit: contain;
}
</style>
