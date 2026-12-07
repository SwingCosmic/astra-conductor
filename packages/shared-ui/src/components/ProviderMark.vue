<script setup lang="ts">
import { computed, ref, watch } from "vue";
const props = defineProps<{ name: string; icon?: string | null }>();
const failed = ref(false);
const hasIcon = computed(() => Boolean(props.icon && !failed.value));
const fallbackChar = computed(() => props.name.trim().charAt(0).toUpperCase() || "?");
watch(
  () => props.icon,
  () => {
    failed.value = false;
  },
);
</script>
<template>
  <span class="provider-mark" :class="{ 'is-fallback': !hasIcon }" aria-hidden="true"
    ><img v-if="hasIcon" :src="icon!" alt="" @error="failed = true" /><template v-else>{{
      fallbackChar
    }}</template></span
  >
</template>

<style>
.provider-mark {
  display: grid;
  flex: 0 0 auto;
  width: 34px;
  height: 34px;
  place-items: center;
  border-radius: var(--radius-md);
  color: var(--text-primary);
  background: var(--surface-icon-plate);
  font-size: 18px;
  font-weight: 700;
  box-shadow: inset 0 0 0 1px var(--border);
}

.provider-mark.is-fallback {
  color: var(--text-primary);
  background: var(--surface-soft);
  box-shadow: inset 0 0 0 1px var(--border);
}

.provider-mark img {
  width: 22px;
  height: 22px;
  object-fit: contain;
}
</style>
