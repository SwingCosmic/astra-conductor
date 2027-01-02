<script setup lang="ts">
import type { ProductId, SiteConfig } from "../content/types";
import { getProductIconSrc } from "../utils/icons";
import GitHubIcon from "./GitHubIcon.vue";

defineProps<{
  config: SiteConfig;
  activeProduct: ProductId;
}>();

const emit = defineEmits<{
  selectProduct: [product: ProductId];
}>();

function isGitHubRepoLink(label: string): boolean {
  return label.toLowerCase().includes("github");
}
</script>

<template>
  <footer class="site-footer">
    <div class="container">
      <div class="footer-grid">
        <div class="footer-brand">
          <div class="footer-brand-row">
            <img
              :src="getProductIconSrc(activeProduct)"
              :alt="config.brandName"
              width="20"
              height="20" />
            <strong class="footer-brand-name">{{ config.brandName }}</strong>
          </div>
          <p class="footer-summary">{{ config.footer.summary }}</p>
        </div>

        <div v-for="group in config.footer.groups" :key="group.title" class="footer-col">
          <h3 class="footer-col-title">{{ group.title }}</h3>
          <ul class="footer-links">
            <li v-for="link in group.links" :key="link.label">
              <a
                v-if="link.targetProduct"
                :href="link.href"
                class="footer-link"
                @click.prevent="emit('selectProduct', link.targetProduct)">
                {{ link.label }}
              </a>
              <a
                v-else
                :href="link.href"
                target="_blank"
                rel="noopener noreferrer"
                class="footer-link">
                <GitHubIcon v-if="isGitHubRepoLink(link.label)" :size="14" />
                <span>{{ link.label }}</span>
              </a>
            </li>
          </ul>
        </div>
      </div>

      <div class="footer-bottom">
        <span>{{ config.footer.licenseNote }}</span>
        <a
          :href="config.repoUrl"
          target="_blank"
          rel="noopener noreferrer"
          class="footer-github-badge mono">
          <GitHubIcon :size="14" />
          <span>{{ config.brandName }}</span>
        </a>
      </div>
    </div>
  </footer>
</template>

<style scoped>
.site-footer {
  border-top: 1px solid var(--border);
  background-color: var(--bg-elevated);
  padding: 36px 0 24px;
}

.footer-grid {
  display: grid;
  grid-template-columns: 1.5fr repeat(3, 1fr);
  gap: 28px;
}

.footer-brand {
  display: flex;
  flex-direction: column;
  gap: 10px;
  max-width: 380px;
}

.footer-brand-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.footer-brand-name {
  font-size: 15px;
  font-weight: 650;
  color: var(--text-primary);
}

.footer-summary {
  font-size: 13px;
  line-height: 1.65;
  color: var(--text-secondary);
}

.footer-col-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
  margin-bottom: 10px;
}

.footer-links {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.footer-link {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  color: var(--text-muted);
  transition: color var(--dur-fast) var(--ease-standard);
}

.footer-link:hover {
  color: var(--brand-text);
}

.footer-bottom {
  margin-top: 24px;
  padding-top: 16px;
  border-top: 1px solid var(--border-subtle);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  font-size: 12px;
  color: var(--text-subtle);
}

.footer-github-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--text-muted);
  transition: color var(--dur-fast) var(--ease-standard);
}

.footer-github-badge:hover {
  color: var(--text-primary);
}

@media (max-width: 860px) {
  .footer-grid {
    grid-template-columns: 1fr 1fr;
  }

  .footer-brand {
    grid-column: 1 / -1;
    max-width: none;
  }
}

@media (max-width: 520px) {
  .footer-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
