<script setup lang="ts">
import { ref } from "vue";
import { AppIcon } from "@astra-conductor/shared-ui";

const groupOpen = ref(true);
</script>

<template>
  <section
    class="sb-section"
    aria-label="项目列表"
    data-testid="sidebar-projects-placeholder">
    <button
      type="button"
      class="sb-section-head"
      :aria-expanded="groupOpen"
      @click="groupOpen = !groupOpen">
      <AppIcon
        name="chevron-down"
        :size="12"
        class="sb-section-chevron"
        :class="{ 'is-collapsed': !groupOpen }" />
      <span>项目</span>
      <span class="sb-section-tag">即将支持</span>
    </button>

    <div v-if="groupOpen" class="sb-project-placeholder">
      <strong class="sb-project-title">
        <AppIcon name="folder-open" :size="13" />
        项目任务列表尚未开放
      </strong>
      <p class="sb-project-desc">
        Work 模式上线后，这里将按项目展示多目录工作区及 Goal / Task 执行图任务。
      </p>
    </div>
  </section>
</template>

<style scoped>
.sb-section {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.sb-section-head {
  display: flex;
  align-items: center;
  gap: 4px;
  width: 100%;
  padding: 4px 6px;
  border: 0;
  border-radius: var(--radius-xs);
  background: transparent;
  color: var(--text-subtle);
  font: inherit;
  font-size: 11.5px;
  font-weight: 600;
  letter-spacing: 0.02em;
  text-align: left;
  cursor: pointer;
}

.sb-section-head:hover {
  color: var(--text-secondary);
  background: var(--surface-hover);
}

.sb-section-chevron {
  transition: transform 0.14s ease;
}

.sb-section-chevron.is-collapsed {
  transform: rotate(-90deg);
}

.sb-section-tag {
  margin-left: auto;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--surface-soft);
  color: var(--text-muted);
  font-size: 10.5px;
  font-weight: 500;
  letter-spacing: 0;
}

.sb-project-placeholder {
  margin: 2px 4px 0;
  padding: 10px 11px;
  border: 1px dashed var(--border-control);
  border-radius: var(--radius-md);
  background: color-mix(in srgb, var(--surface) 55%, transparent);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.sb-project-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
}

.sb-project-desc {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.48;
  color: var(--text-muted);
}
</style>
