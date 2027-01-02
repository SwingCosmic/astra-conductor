<script setup lang="ts">
import { computed, ref } from "vue";
import type { PolyQuotaPageContent } from "../content/types";
import FeaturePreviewMock from "./mock/FeaturePreviewMock.vue";

const props = defineProps<{
  section: PolyQuotaPageContent["features"];
}>();

const activeTabId = ref(props.section.items[0]?.id ?? "");

const activeItem = computed(
  () =>
    props.section.items.find(item => item.id === activeTabId.value) ??
    props.section.items[0],
);

function selectTab(id: string): void {
  activeTabId.value = id;
}

function handleTabKeydown(event: KeyboardEvent, index: number): void {
  const count = props.section.items.length;
  if (count === 0) {
    return;
  }
  let nextIndex: number | null = null;
  if (event.key === "ArrowRight" || event.key === "ArrowDown") {
    nextIndex = (index + 1) % count;
  } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
    nextIndex = (index - 1 + count) % count;
  }
  if (nextIndex !== null) {
    event.preventDefault();
    const nextItem = props.section.items[nextIndex];
    if (nextItem) {
      activeTabId.value = nextItem.id;
    }
  }
}
</script>

<template>
  <section :id="section.id" class="section">
    <div class="container">
      <div v-reveal class="section-header">
        <span class="section-eyebrow">{{ section.kicker }}</span>
        <h2 class="section-title">{{ section.title }}</h2>
        <p class="section-desc">{{ section.summary }}</p>
      </div>

      <div v-reveal="60" class="showcase-shell card">
        <div class="showcase-tabs" role="tablist" aria-label="PolyQuota 核心功能切换">
          <button
            v-for="(item, idx) in section.items"
            :key="item.id"
            type="button"
            role="tab"
            class="showcase-tab"
            :data-feature-tab="item.id"
            :class="{ 'showcase-tab--active': item.id === activeItem?.id }"
            :aria-selected="item.id === activeItem?.id"
            @click="selectTab(item.id)"
            @keydown="handleTabKeydown($event, idx)">
            <span class="showcase-tab-index mono tabular-nums">0{{ idx + 1 }}</span>
            <span class="showcase-tab-label">{{ item.tabLabel }}</span>
            <span v-if="item.badge" class="showcase-tab-badge">{{ item.badge }}</span>
          </button>
        </div>

        <Transition name="showcase-swap" mode="out-in">
          <div v-if="activeItem" :key="activeItem.id" class="showcase-body">
            <div class="showcase-info">
              <div class="showcase-title-row">
                <h3 class="showcase-title">{{ activeItem.title }}</h3>
                <span v-if="activeItem.badge" class="chip chip--brand">
                  {{ activeItem.badge }}
                </span>
              </div>
              <p class="showcase-summary">{{ activeItem.summary }}</p>

              <ul class="showcase-points">
                <li
                  v-for="(point, pIdx) in activeItem.points"
                  :key="pIdx"
                  class="showcase-point">
                  <span class="point-bullet" />
                  <span>{{ point }}</span>
                </li>
              </ul>
            </div>

            <FeaturePreviewMock :kind="activeItem.previewKind" />
          </div>
        </Transition>
      </div>
    </div>
  </section>
</template>

<style scoped>
.showcase-shell {
  overflow: hidden;
  border-radius: var(--radius-lg);
}

.showcase-tabs {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  border-bottom: 1px solid var(--border);
  background-color: var(--bg-subtle);
}

.showcase-tab {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 3px;
  padding: 12px 14px;
  border: none;
  border-right: 1px solid var(--border-subtle);
  border-bottom: 2px solid transparent;
  background-color: transparent;
  color: var(--text-muted);
  text-align: left;
  cursor: pointer;
  transition:
    background-color var(--dur-fast) var(--ease-standard),
    color var(--dur-fast) var(--ease-standard),
    border-color var(--dur-fast) var(--ease-standard);
}

.showcase-tab:last-child {
  border-right: none;
}

.showcase-tab:hover {
  background-color: var(--bg-soft);
  color: var(--text-primary);
}

.showcase-tab--active {
  background-color: var(--bg-elevated);
  border-bottom-color: var(--brand-accent);
  color: var(--text-primary);
}

.showcase-tab-index {
  font-size: 11px;
  color: var(--text-subtle);
}

.showcase-tab--active .showcase-tab-index {
  color: var(--brand-text);
}

.showcase-tab-label {
  font-size: 13.5px;
  font-weight: 600;
  line-height: 1.3;
}

.showcase-tab-badge {
  font-size: 10.5px;
  color: var(--brand-text);
}

.showcase-body {
  display: grid;
  grid-template-columns: minmax(0, 0.88fr) minmax(0, 1.12fr);
  gap: 24px;
  padding: 22px;
  align-items: center;
}

.showcase-info {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}

.showcase-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.showcase-title {
  font-size: 19px;
  font-weight: 650;
  line-height: 1.32;
  color: var(--text-primary);
}

.showcase-summary {
  font-size: 14px;
  line-height: 1.65;
  color: var(--text-secondary);
}

.showcase-points {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.showcase-point {
  display: grid;
  grid-template-columns: 12px 1fr;
  gap: 8px;
  font-size: 13.5px;
  line-height: 1.6;
  color: var(--text-secondary);
}

.point-bullet {
  width: 6px;
  height: 6px;
  margin-top: 8px;
  border-radius: 2px;
  background-color: var(--brand-accent);
}

@media (max-width: 980px) {
  .showcase-tabs {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }

  .showcase-tab {
    border-bottom: 1px solid var(--border-subtle);
  }

  .showcase-body {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (max-width: 560px) {
  .showcase-tabs {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .showcase-body {
    padding: 16px;
  }
}
</style>
