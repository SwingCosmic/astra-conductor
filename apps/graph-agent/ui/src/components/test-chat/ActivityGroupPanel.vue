<script setup lang="ts">
import { computed } from "vue";
import { ChevronIcon, CollapsiblePanel } from "@astra-conductor/shared-ui";
import type { ActivityGroupData } from "./chat-content";
import { formatWorkDuration } from "./chat-duration";
import ActivityPanel from "./ActivityPanel.vue";

const props = defineProps<{
  group: ActivityGroupData;
  expanded: boolean;
  isStepExpanded: (id: string) => boolean;
  nowMs?: number;
}>();

defineEmits<{
  toggle: [];
  toggleStep: [id: string];
}>();

const headerText = computed(() => `已工作 ${formatWorkDuration(props.group.durationMs)}`);
</script>

<template>
  <CollapsiblePanel
    variant="plain"
    :open="expanded"
    class="ai-activity-group"
    :data-group-id="group.groupId">
    <template #header="{ panelId }">
      <button
        type="button"
        class="ai-activity-group__summary"
        :aria-expanded="expanded"
        :aria-controls="panelId"
        @click="$emit('toggle')">
        <span class="ai-activity-group__label tabular-nums">{{ headerText }}</span>
        <ChevronIcon :collapsed="!expanded" class="ai-activity-group__chevron" />
      </button>
    </template>

    <div class="ai-activity-group__rail">
      <ActivityPanel
        v-for="item in group.items"
        :key="item.id"
        :activity="item.activity"
        :expanded="isStepExpanded(item.id)"
        :now-ms="nowMs"
        @toggle="$emit('toggleStep', item.id)" />
    </div>
  </CollapsiblePanel>
</template>

<style scoped>
.ai-activity-group {
  min-width: 0;
  max-width: 100%;
  border: 0;
  border-radius: 0;
  background: transparent;
}
.ai-activity-group__summary {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  min-height: 26px;
  padding: 2px 0;
  border: 0;
  background: transparent;
  font: inherit;
  font-size: 13px;
  line-height: 22px;
  text-align: left;
  cursor: pointer;
  color: var(--text-muted);
  transition: color 120ms ease;
}
.ai-activity-group__summary:hover {
  color: var(--text-primary);
}
.ai-activity-group__summary:focus-visible {
  outline: 2px solid var(--brand-accent);
  outline-offset: 2px;
  border-radius: var(--radius-xs);
}
.ai-activity-group__label {
  white-space: nowrap;
}
.ai-activity-group__chevron {
  flex: 0 0 auto;
  color: var(--text-subtle);
  opacity: 0.72;
  transition:
    opacity 140ms ease,
    transform 160ms ease;
}
.ai-activity-group__summary:hover .ai-activity-group__chevron,
.ai-activity-group__summary[aria-expanded="true"] .ai-activity-group__chevron {
  opacity: 1;
}
.ai-activity-group__rail {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 0;
  margin-left: 7px;
  padding: 2px 0 4px 15px;
}
.ai-activity-group__rail::before {
  content: "";
  position: absolute;
  top: 2px;
  bottom: 4px;
  left: 0;
  width: 1px;
  background: var(--border);
}
</style>
