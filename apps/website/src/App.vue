<script setup lang="ts">
import { computed } from "vue";
import { siteConfig } from "./content/site";
import { polyquotaContent } from "./content/polyquota";
import { graphAgentContent } from "./content/graph-agent";
import { useTheme } from "./composables/useTheme";
import { useProductRoute } from "./composables/useProductRoute";
import { useActiveSection } from "./composables/useActiveSection";
import TopNav from "./components/TopNav.vue";
import SiteFooter from "./components/SiteFooter.vue";
import PolyQuotaHome from "./pages/PolyQuotaHome.vue";
import GraphAgentHome from "./pages/GraphAgentHome.vue";

const { theme, toggleTheme } = useTheme();
const { activeProduct, selectProduct } = useProductRoute();

const sectionIds = computed(() =>
  activeProduct.value === "polyquota"
    ? siteConfig.polyquotaNav.map(item => item.id)
    : siteConfig.graphAgentNav.map(item => item.id),
);

const { activeSection, refreshSections } = useActiveSection(sectionIds);

function handleNavigateSection(sectionId: string): void {
  if (typeof document === "undefined") {
    return;
  }
  const target = document.getElementById(sectionId);
  if (target) {
    target.scrollIntoView({ behavior: "smooth", block: "start" });
  }
}
</script>

<template>
  <div class="site-shell">
    <TopNav
      :config="siteConfig"
      :active-product="activeProduct"
      :active-section="activeSection"
      :theme="theme"
      @select-product="selectProduct"
      @toggle-theme="toggleTheme"
      @navigate-section="handleNavigateSection" />

    <main class="site-main">
      <Transition name="product-view" mode="out-in" @after-enter="refreshSections">
        <PolyQuotaHome
          v-if="activeProduct === 'polyquota'"
          key="polyquota"
          :content="polyquotaContent"
          @select-product="selectProduct" />
        <GraphAgentHome
          v-else
          key="graph-agent"
          :content="graphAgentContent"
          @select-product="selectProduct" />
      </Transition>
    </main>

    <SiteFooter
      :config="siteConfig"
      :active-product="activeProduct"
      @select-product="selectProduct" />
  </div>
</template>

<style scoped>
.site-shell {
  min-height: 100vh;
  display: flex;
  flex-direction: column;
}

.site-main {
  flex: 1;
}
</style>
