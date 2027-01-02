<script setup lang="ts">
import { computed, ref } from "vue";
import type { PolyQuotaPageContent, ProviderCapabilityTag } from "../content/types";

const props = defineProps<{
  section: PolyQuotaPageContent["providers"];
}>();

const selectedCapability = ref<ProviderCapabilityTag | null>(null);

const matchedCount = computed(() => {
  if (!selectedCapability.value) {
    return props.section.entries.length;
  }
  const tag = selectedCapability.value;
  return props.section.entries.filter(entry => entry.capabilities.includes(tag)).length;
});

function selectCapability(tag: ProviderCapabilityTag | null): void {
  if (tag !== null && selectedCapability.value === tag) {
    selectedCapability.value = null;
    return;
  }
  selectedCapability.value = tag;
}

function isMatched(capabilities: readonly ProviderCapabilityTag[]): boolean {
  if (!selectedCapability.value) {
    return true;
  }
  return capabilities.includes(selectedCapability.value);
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

      <div v-reveal="60" class="provider-board card" data-testid="provider-board">
        <div class="board-toolbar">
          <div class="cap-filters" role="tablist" aria-label="按能力标签高亮供应商入口">
            <button
              type="button"
              role="tab"
              class="filter-pill"
              data-cap-filter="all"
              :class="{ 'filter-pill--active': selectedCapability === null }"
              :aria-selected="selectedCapability === null"
              @click="selectCapability(null)">
              {{ section.filterAllLabel }}
            </button>
            <button
              v-for="tag in section.capabilityFilters"
              :key="tag"
              type="button"
              role="tab"
              class="filter-pill"
              :data-cap-filter="tag"
              :class="{ 'filter-pill--active': selectedCapability === tag }"
              :aria-selected="selectedCapability === tag"
              @click="selectCapability(tag)">
              {{ tag }}
            </button>
          </div>

          <div class="board-status">
            <span v-if="selectedCapability" class="chip chip--brand mono tabular-nums">
              匹配 {{ matchedCount }}/{{ section.entries.length }}
            </span>
            <span v-else class="chip chip--brand mono">{{ section.countBadge }}</span>
          </div>
        </div>

        <div class="provider-grid">
          <div
            v-for="entry in section.entries"
            :key="entry.id"
            class="provider-tile"
            data-provider-tile="true"
            :data-matched="String(isMatched(entry.capabilities))"
            :class="{
              'provider-tile--highlighted':
                selectedCapability !== null && isMatched(entry.capabilities),
              'provider-tile--dimmed':
                selectedCapability !== null && !isMatched(entry.capabilities),
            }">
            <div class="tile-head">
              <span class="tile-code mono">{{ entry.code }}</span>
              <strong class="tile-name">{{ entry.name }}</strong>
            </div>
            <div class="tile-tags">
              <button
                v-for="cap in entry.capabilities"
                :key="cap"
                type="button"
                class="cap-tag"
                :class="{ 'cap-tag--active': selectedCapability === cap }"
                @click="selectCapability(cap)">
                {{ cap }}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.provider-board {
  overflow: hidden;
  border-radius: var(--radius-lg);
}

.board-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 14px 18px;
  border-bottom: 1px solid var(--border);
  background-color: var(--bg-subtle);
}

.cap-filters {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.filter-pill {
  height: 29px;
  padding: 0 10px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background-color: var(--bg-elevated);
  color: var(--text-secondary);
  font-size: 12.5px;
  cursor: pointer;
  white-space: nowrap;
  transition:
    background-color var(--dur-fast) var(--ease-standard),
    border-color var(--dur-fast) var(--ease-standard),
    color var(--dur-fast) var(--ease-standard);
}

.filter-pill:hover {
  border-color: var(--border-strong);
  color: var(--text-primary);
}

.filter-pill--active {
  background-color: var(--brand-selected);
  border-color: var(--brand-border);
  color: var(--brand-text);
  font-weight: 600;
}

.board-status {
  display: flex;
  align-items: center;
  flex-shrink: 0;
}

.provider-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
  padding: 16px 18px;
  background-color: var(--bg-canvas);
}

.provider-tile {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 14px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border);
  background-color: var(--bg-elevated);
  min-width: 0;
  transition:
    opacity var(--dur-fast) var(--ease-standard),
    border-color var(--dur-fast) var(--ease-standard),
    background-color var(--dur-fast) var(--ease-standard);
}

.provider-tile--highlighted {
  border-color: var(--brand-accent);
  background-color: var(--brand-soft);
}

.provider-tile--dimmed {
  opacity: 0.36;
}

.tile-head {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
}

.tile-code {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 24px;
  border-radius: var(--radius-xs);
  border: 1px solid var(--border-strong);
  background-color: var(--bg-subtle);
  font-size: 11px;
  font-weight: 700;
  color: var(--brand-text);
  flex-shrink: 0;
}

.tile-name {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.tile-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.cap-tag {
  padding: 2px 7px;
  border-radius: var(--radius-xs);
  border: 1px solid var(--border);
  background-color: var(--bg-subtle);
  color: var(--text-secondary);
  font-size: 11.5px;
  line-height: 1.45;
  cursor: pointer;
  white-space: nowrap;
  transition:
    border-color var(--dur-fast) var(--ease-standard),
    background-color var(--dur-fast) var(--ease-standard),
    color var(--dur-fast) var(--ease-standard);
}

.cap-tag:hover {
  border-color: var(--border-strong);
  color: var(--text-primary);
}

.cap-tag--active {
  border-color: var(--brand-border);
  background-color: var(--brand-selected);
  color: var(--brand-text);
  font-weight: 600;
}

@media (max-width: 960px) {
  .provider-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 600px) {
  .board-toolbar,
  .provider-grid {
    padding: 12px 14px;
  }

  .provider-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
