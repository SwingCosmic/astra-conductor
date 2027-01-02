<script setup lang="ts">
import { computed } from "vue";
import type { ProductId, SiteConfig } from "../content/types";
import type { ThemeMode } from "../composables/useTheme";
import { getProductIconSrc } from "../utils/icons";
import GitHubIcon from "./GitHubIcon.vue";

const props = defineProps<{
  config: SiteConfig;
  activeProduct: ProductId;
  activeSection: string;
  theme: ThemeMode;
}>();

const emit = defineEmits<{
  selectProduct: [product: ProductId];
  toggleTheme: [];
  navigateSection: [sectionId: string];
}>();

const navAnchors = computed(() =>
  props.activeProduct === "polyquota"
    ? props.config.polyquotaNav
    : props.config.graphAgentNav,
);

function isGitHubLink(label: string): boolean {
  return label.toLowerCase().includes("github");
}
</script>

<template>
  <header class="topbar">
    <div class="container topbar-inner">
      <div class="topbar-left">
        <a
          href="#/polyquota"
          class="brand-mark"
          @click.prevent="emit('selectProduct', 'polyquota')">
          <img
            :src="getProductIconSrc(activeProduct)"
            :alt="config.brandName"
            class="brand-logo"
            width="22"
            height="22" />
          <span class="brand-name">{{ config.brandName }}</span>
        </a>

        <div
          class="product-switcher"
          role="tablist"
          aria-label="切换 AstraConductor 产品主页">
          <button
            v-for="product in config.products"
            :key="product.id"
            type="button"
            role="tab"
            class="switcher-btn"
            :data-product-switch="product.id"
            :class="{ 'switcher-btn--active': activeProduct === product.id }"
            :aria-selected="activeProduct === product.id"
            @click="emit('selectProduct', product.id)">
            <img
              :src="getProductIconSrc(product.iconKey)"
              :alt="product.name"
              class="switcher-icon"
              width="16"
              height="16" />
            <span>{{ product.name }}</span>
            <span class="switcher-badge mono tabular-nums">{{ product.badge }}</span>
          </button>
        </div>
      </div>

      <nav v-if="navAnchors.length > 0" class="section-nav" aria-label="页内导航">
        <a
          v-for="item in navAnchors"
          :key="item.id"
          :href="`#${item.id}`"
          class="nav-link"
          :class="{ 'nav-link--active': activeSection === item.id }"
          @click.prevent="emit('navigateSection', item.id)">
          {{ item.label }}
        </a>
      </nav>

      <div class="topbar-right">
        <button
          type="button"
          class="theme-btn"
          data-testid="theme-toggle"
          :aria-label="config.themeToggle.ariaLabel"
          :aria-pressed="theme === 'light'"
          @click="emit('toggleTheme')">
          <span class="theme-dot" :class="`theme-dot--${theme}`" />
          <span>{{
            theme === "dark"
              ? config.themeToggle.lightLabel
              : config.themeToggle.darkLabel
          }}</span>
        </button>

        <a
          v-for="link in config.headerLinks"
          :key="link.label"
          :href="link.href"
          target="_blank"
          rel="noopener noreferrer"
          class="btn topbar-link"
          :class="[
            link.variant === 'secondary' ? 'btn--secondary' : 'btn--ghost',
            isGitHubLink(link.label) ? 'topbar-link--github' : 'topbar-link--secondary',
          ]"
          :aria-label="isGitHubLink(link.label) ? 'GitHub 仓库' : link.label">
          <GitHubIcon v-if="isGitHubLink(link.label)" :size="15" />
          <span :class="{ 'github-label': isGitHubLink(link.label) }">
            {{ link.label }}
          </span>
        </a>
      </div>
    </div>
  </header>
</template>

<style scoped>
.topbar {
  position: sticky;
  top: 0;
  z-index: 100;
  height: var(--topbar-height);
  border-bottom: 1px solid var(--border);
  background-color: var(--bg-topbar);
  backdrop-filter: blur(8px);
}

.topbar-inner {
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.topbar-left {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  flex-shrink: 0;
}

.brand-mark {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-weight: 650;
  font-size: 14px;
  letter-spacing: -0.01em;
  color: var(--text-primary);
  white-space: nowrap;
}

.brand-logo {
  width: 22px;
  height: 22px;
  flex-shrink: 0;
}

.product-switcher {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 3px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border);
  background-color: var(--bg-subtle);
}

.switcher-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 30px;
  padding: 0 8px;
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  background-color: transparent;
  color: var(--text-muted);
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition:
    background-color var(--dur-fast) var(--ease-standard),
    border-color var(--dur-fast) var(--ease-standard),
    color var(--dur-fast) var(--ease-standard);
}

.switcher-btn:hover {
  color: var(--text-primary);
}

.switcher-btn--active {
  background-color: var(--bg-elevated);
  border-color: var(--brand-border);
  color: var(--text-primary);
  font-weight: 600;
}

.switcher-icon {
  width: 15px;
  height: 15px;
  flex-shrink: 0;
}

.switcher-badge {
  padding: 1px 5px;
  border-radius: var(--radius-xs);
  background-color: var(--bg-soft);
  color: var(--text-muted);
  font-size: 10.5px;
  line-height: 1.4;
}

.switcher-btn--active .switcher-badge {
  background-color: var(--brand-soft);
  color: var(--brand-text);
}

.section-nav {
  display: flex;
  align-items: center;
  gap: 1px;
  min-width: 0;
}

.nav-link {
  padding: 5px 7px;
  border-radius: var(--radius-xs);
  font-size: 12.5px;
  color: var(--text-muted);
  white-space: nowrap;
  transition:
    background-color var(--dur-fast) var(--ease-standard),
    color var(--dur-fast) var(--ease-standard);
}

.nav-link:hover {
  color: var(--text-primary);
  background-color: var(--bg-subtle);
}

.nav-link--active {
  color: var(--brand-text);
  background-color: var(--brand-soft);
  font-weight: 500;
}

.topbar-right {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.theme-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 32px;
  padding: 0 9px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background-color: var(--bg-elevated);
  color: var(--text-secondary);
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
  transition: border-color var(--dur-fast) var(--ease-standard);
}

.theme-btn:hover {
  border-color: var(--border-strong);
  color: var(--text-primary);
}

.theme-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  border: 1px solid var(--border-strong);
}

.theme-dot--dark {
  background-color: #e4e6e8;
}

.theme-dot--light {
  background-color: #1f1f1f;
}

.topbar-link {
  height: 32px;
  padding: 0 9px;
  font-size: 12px;
  gap: 6px;
}

@media (max-width: 1180px) {
  .section-nav {
    display: none;
  }
}

@media (max-width: 680px) {
  .brand-name {
    display: none;
  }

  .topbar-link--secondary {
    display: none;
  }

  .topbar-link--github {
    width: 32px;
    padding: 0;
  }

  .github-label {
    display: none;
  }

  .switcher-badge {
    display: none;
  }

  .switcher-btn {
    padding: 0 7px;
    font-size: 12px;
  }
}
</style>
