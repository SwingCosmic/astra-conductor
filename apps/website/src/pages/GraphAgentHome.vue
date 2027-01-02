<script setup lang="ts">
import type { ActionLink, GraphAgentPageContent, ProductId } from "../content/types";
import GitHubIcon from "../components/GitHubIcon.vue";
import { getProductIconSrc } from "../utils/icons";

defineProps<{
  content: GraphAgentPageContent;
}>();

const emit = defineEmits<{
  selectProduct: [product: ProductId];
}>();

function isRepoAction(action: ActionLink): boolean {
  return action.label.includes("源码") || action.label.toLowerCase().includes("github");
}
</script>

<template>
  <div class="graph-agent-page" data-page="graph-agent">
    <section class="section section--first">
      <div class="container ga-container">
        <div class="ga-shell card">
          <div class="ga-header">
            <div class="ga-badges">
              <span class="chip chip--brand">
                <img
                  :src="getProductIconSrc('graph-agent')"
                  alt="GraphAgent"
                  width="15"
                  height="15" />
                <span>{{ content.statusBadge }}</span>
              </span>
              <span class="chip mono tabular-nums">{{ content.versionBadge }}</span>
            </div>

            <div class="ga-title-row">
              <img
                :src="getProductIconSrc('graph-agent')"
                alt="GraphAgent 图标"
                class="ga-logo"
                width="36"
                height="36" />
              <div>
                <h1 class="ga-title">{{ content.title }}</h1>
                <p class="ga-headline">{{ content.headline }}</p>
              </div>
            </div>

            <div class="ga-summary">
              <p v-for="(paragraph, idx) in content.summary" :key="idx">
                {{ paragraph }}
              </p>
            </div>
          </div>

          <div class="ga-highlights">
            <article
              v-for="item in content.highlights"
              :key="item.label"
              class="ga-highlight-card">
              <span class="ga-highlight-label mono">{{ item.label }}</span>
              <h2 class="ga-highlight-title">{{ item.title }}</h2>
              <p class="ga-highlight-detail">{{ item.detail }}</p>
            </article>
          </div>

          <div class="ga-footer">
            <div class="ga-actions">
              <template v-for="action in content.actions" :key="action.label">
                <button
                  v-if="action.targetProduct"
                  type="button"
                  class="btn"
                  :class="
                    action.variant === 'primary'
                      ? 'btn--primary'
                      : action.variant === 'secondary'
                        ? 'btn--secondary'
                        : 'btn--ghost'
                  "
                  @click="emit('selectProduct', action.targetProduct)">
                  {{ action.label }}
                </button>
                <a
                  v-else
                  :href="action.href"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="btn"
                  :class="
                    action.variant === 'primary'
                      ? 'btn--primary'
                      : action.variant === 'secondary'
                        ? 'btn--secondary'
                        : 'btn--ghost'
                  ">
                  <GitHubIcon v-if="isRepoAction(action)" :size="15" />
                  <span>{{ action.label }}</span>
                </a>
              </template>
            </div>
          </div>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.ga-container {
  max-width: 960px;
}

.ga-shell {
  overflow: hidden;
  border-radius: var(--radius-lg);
}

.ga-header {
  padding: 28px;
  display: flex;
  flex-direction: column;
  gap: 16px;
  border-bottom: 1px solid var(--border-subtle);
}

.ga-badges {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.ga-title-row {
  display: flex;
  align-items: center;
  gap: 14px;
}

.ga-logo {
  width: 36px;
  height: 36px;
  flex-shrink: 0;
}

.ga-title {
  font-size: clamp(24px, 2.8vw, 30px);
  font-weight: 700;
  line-height: 1.25;
  color: var(--text-primary);
}

.ga-headline {
  font-size: 15px;
  color: var(--brand-text);
  font-weight: 500;
  margin-top: 2px;
}

.ga-summary {
  display: flex;
  flex-direction: column;
  gap: 10px;
  font-size: 14px;
  line-height: 1.7;
  color: var(--text-secondary);
}

.ga-highlights {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  border-bottom: 1px solid var(--border-subtle);
  background-color: var(--bg-subtle);
}

.ga-highlight-card {
  padding: 20px;
  border-right: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ga-highlight-card:last-child {
  border-right: none;
}

.ga-highlight-label {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--brand-text);
}

.ga-highlight-title {
  font-size: 15px;
  font-weight: 650;
  color: var(--text-primary);
}

.ga-highlight-detail {
  font-size: 13px;
  line-height: 1.6;
  color: var(--text-secondary);
}

.ga-footer {
  padding: 20px 28px;
}

.ga-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

@media (max-width: 780px) {
  .ga-header,
  .ga-footer {
    padding: 20px;
  }

  .ga-highlights {
    grid-template-columns: minmax(0, 1fr);
  }

  .ga-highlight-card {
    border-right: none;
    border-bottom: 1px solid var(--border-subtle);
  }

  .ga-highlight-card:last-child {
    border-bottom: none;
  }
}
</style>
