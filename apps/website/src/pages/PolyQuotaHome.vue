<script setup lang="ts">
import type { ActionLink, PolyQuotaPageContent, ProductId } from "../content/types";
import HeroPreviewMock from "../components/mock/HeroPreviewMock.vue";
import FeatureShowcase from "../components/FeatureShowcase.vue";
import ProviderMatrix from "../components/ProviderMatrix.vue";
import ZeroProxyDiagram from "../components/diagrams/ZeroProxyDiagram.vue";
import AlertResetFlowDiagram from "../components/diagrams/AlertResetFlowDiagram.vue";
import GitHubIcon from "../components/GitHubIcon.vue";
import { getProductIconSrc } from "../utils/icons";

defineProps<{
  content: PolyQuotaPageContent;
}>();

defineEmits<{
  selectProduct: [product: ProductId];
}>();

function isGitHubAction(action: ActionLink): boolean {
  return action.label.includes("源代码") || action.label.toLowerCase().includes("github");
}
</script>

<template>
  <div class="polyquota-page" data-page="polyquota">
    <!-- Hero -->
    <section class="section section--first hero-section">
      <div class="container">
        <div class="hero-grid">
          <div class="hero-copy">
            <div class="hero-badges">
              <span class="chip chip--brand">
                <img
                  :src="getProductIconSrc('polyquota')"
                  alt="PolyQuota"
                  width="14"
                  height="14" />
                <span>{{ content.hero.title }}</span>
                <span class="mono tabular-nums">v{{ content.hero.version }}</span>
              </span>
              <span class="chip">{{ content.hero.badge }}</span>
            </div>

            <h1 class="hero-headline">{{ content.hero.headline }}</h1>

            <div class="hero-summary">
              <p v-for="(paragraph, idx) in content.hero.summary" :key="idx">
                {{ paragraph }}
              </p>
            </div>

            <div class="hero-actions">
              <a
                v-for="action in content.hero.actions"
                :key="action.label"
                :href="action.href"
                target="_blank"
                rel="noopener noreferrer"
                class="btn"
                :class="action.variant === 'primary' ? 'btn--primary' : 'btn--secondary'">
                <GitHubIcon v-if="isGitHubAction(action)" :size="15" />
                <span>{{ action.label }}</span>
              </a>
            </div>
          </div>

          <HeroPreviewMock />
        </div>

        <!-- 4-metric factual strip -->
        <div v-reveal class="metrics-strip">
          <div
            v-for="metric in content.hero.metrics"
            :key="metric.value"
            class="metric-card card">
            <div class="metric-value tabular-nums">{{ metric.value }}</div>
            <div class="metric-label">{{ metric.label }}</div>
          </div>
        </div>
      </div>
    </section>

    <!-- Value / Problem-Solution -->
    <section :id="content.values.id" class="section">
      <div class="container">
        <div v-reveal class="section-header">
          <span class="section-eyebrow">{{ content.values.kicker }}</span>
          <h2 class="section-title">{{ content.values.title }}</h2>
          <p class="section-desc">{{ content.values.summary }}</p>
        </div>

        <div class="values-grid">
          <article
            v-for="(item, idx) in content.values.items"
            :key="item.id"
            v-reveal="idx * 55"
            class="value-card card card--interactive">
            <div class="value-top">
              <span class="value-index mono tabular-nums">{{ item.index }}</span>
              <h3 class="value-title">{{ item.title }}</h3>
            </div>
            <div class="value-block">
              <span class="value-tag">现实痛点</span>
              <p class="value-text">{{ item.problem }}</p>
            </div>
            <div class="value-block">
              <span class="value-tag value-tag--solution">PolyQuota 做法</span>
              <p class="value-text">{{ item.solution }}</p>
            </div>
          </article>
        </div>
      </div>
    </section>

    <!-- Interactive Feature Showcase -->
    <FeatureShowcase :section="content.features" />

    <!-- Animated Architecture & Flow Diagrams -->
    <section :id="content.diagrams.id" class="section">
      <div class="container">
        <div v-reveal class="section-header">
          <span class="section-eyebrow">{{ content.diagrams.kicker }}</span>
          <h2 class="section-title">{{ content.diagrams.title }}</h2>
          <p class="section-desc">{{ content.diagrams.summary }}</p>
        </div>

        <div class="diagrams-stack">
          <div v-reveal>
            <ZeroProxyDiagram :diagram="content.diagrams.dualPath" />
          </div>
          <div v-reveal="70">
            <AlertResetFlowDiagram :diagram="content.diagrams.alertFlow" />
          </div>
        </div>
      </div>
    </section>

    <!-- Providers Visual Capability Board -->
    <ProviderMatrix :section="content.providers" />

    <!-- Consolidated Security & Usage Boundaries -->
    <section :id="content.boundaries.id" class="section" data-testid="boundaries-section">
      <div class="container">
        <div v-reveal class="section-header">
          <span class="section-eyebrow">{{ content.boundaries.kicker }}</span>
          <h2 class="section-title">{{ content.boundaries.title }}</h2>
          <p class="section-desc">{{ content.boundaries.summary }}</p>
        </div>

        <div v-reveal="50" class="boundaries-panel card">
          <article
            v-for="(item, idx) in content.boundaries.items"
            :key="item.id"
            class="boundary-cell">
            <div class="boundary-head">
              <span class="boundary-index mono tabular-nums">0{{ idx + 1 }}</span>
              <h3 class="boundary-title">{{ item.title }}</h3>
            </div>
            <p class="boundary-detail">{{ item.detail }}</p>
          </article>
        </div>
      </div>
    </section>

    <!-- Roadmap & Community -->
    <section :id="content.roadmap.id" class="section">
      <div class="container">
        <div v-reveal class="section-header">
          <span class="section-eyebrow">{{ content.roadmap.kicker }}</span>
          <h2 class="section-title">{{ content.roadmap.title }}</h2>
          <p class="section-desc">{{ content.roadmap.summary }}</p>
        </div>

        <div class="roadmap-grid">
          <article
            v-for="(track, idx) in content.roadmap.tracks"
            :key="track.id"
            v-reveal="idx * 45"
            class="roadmap-card card">
            <div class="roadmap-top">
              <span class="chip chip--brand">{{ track.statusLabel }}</span>
              <h3 class="roadmap-title">{{ track.title }}</h3>
            </div>
            <p class="roadmap-summary">{{ track.summary }}</p>
          </article>
        </div>

        <div v-reveal class="community-wrap">
          <div class="community-header">
            <h3 class="community-title">{{ content.roadmap.communityTitle }}</h3>
            <p class="community-summary">{{ content.roadmap.communitySummary }}</p>
          </div>

          <div class="safety-banner">
            <span class="chip chip--danger">公开脱敏红线</span>
            <div class="safety-copy">
              <strong>{{ content.roadmap.safetyRule.title }}</strong>
              <p>{{ content.roadmap.safetyRule.detail }}</p>
            </div>
          </div>

          <div class="community-grid">
            <article
              v-for="col in content.roadmap.communityColumns"
              :key="col.id"
              class="community-card card">
              <h4 class="community-col-title">{{ col.title }}</h4>
              <p class="community-col-summary">{{ col.summary }}</p>
              <ul class="community-list">
                <li v-for="(line, lIdx) in col.items" :key="lIdx">
                  <span class="list-dot" />
                  <span>{{ line }}</span>
                </li>
              </ul>
              <div class="community-links">
                <a
                  v-for="link in col.links"
                  :key="link.label"
                  :href="link.href"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="btn"
                  :class="
                    link.variant === 'primary'
                      ? 'btn--primary'
                      : link.variant === 'secondary'
                        ? 'btn--secondary'
                        : 'btn--ghost'
                  ">
                  <GitHubIcon v-if="isGitHubAction(link)" :size="15" />
                  <span>{{ link.label }}</span>
                </a>
              </div>
            </article>
          </div>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
/* Hero */
.hero-grid {
  display: grid;
  grid-template-columns: minmax(0, 0.88fr) minmax(0, 1.12fr);
  gap: 28px;
  align-items: center;
}

.hero-copy {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}

.hero-badges {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.hero-headline {
  font-size: clamp(26px, 3vw, 34px);
  font-weight: 700;
  line-height: 1.24;
  letter-spacing: -0.02em;
  color: var(--text-primary);
}

.hero-summary {
  display: flex;
  flex-direction: column;
  gap: 10px;
  font-size: 14.5px;
  line-height: 1.7;
  color: var(--text-secondary);
}

.hero-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 4px;
}

/* Metrics strip */
.metrics-strip {
  margin-top: 24px;
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
}

.metric-card {
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.metric-value {
  font-size: 18px;
  font-weight: 700;
  color: var(--brand-text);
  line-height: 1.3;
}

.metric-label {
  font-size: 13px;
  color: var(--text-secondary);
}

/* Values grid */
.values-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
}

.value-card {
  padding: 18px 20px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.value-top {
  display: flex;
  align-items: baseline;
  gap: 10px;
}

.value-index {
  font-size: 12px;
  font-weight: 600;
  color: var(--brand-text);
}

.value-title {
  font-size: 16px;
  font-weight: 650;
  color: var(--text-primary);
}

.value-block {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.value-tag {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-muted);
}

.value-tag--solution {
  color: var(--brand-text);
}

.value-text {
  font-size: 13.5px;
  line-height: 1.6;
  color: var(--text-secondary);
}

/* Diagrams stack */
.diagrams-stack {
  display: flex;
  flex-direction: column;
  gap: 20px;
}

/* Consolidated Boundaries Panel */
.boundaries-panel {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  overflow: hidden;
  border-radius: var(--radius-lg);
}

.boundary-cell {
  padding: 18px 20px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  border-right: 1px solid var(--border-subtle);
  border-bottom: 1px solid var(--border-subtle);
}

.boundary-cell:nth-child(2n) {
  border-right: none;
}

.boundary-cell:nth-last-child(-n + 2) {
  border-bottom: none;
}

.boundary-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.boundary-index {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--brand-text);
}

.boundary-title {
  font-size: 15px;
  font-weight: 650;
  color: var(--text-primary);
}

.boundary-detail {
  font-size: 13.5px;
  line-height: 1.65;
  color: var(--text-secondary);
}

/* Roadmap & Community */
.roadmap-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
}

.roadmap-card {
  padding: 18px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.roadmap-top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.roadmap-title {
  font-size: 15.5px;
  font-weight: 650;
  color: var(--text-primary);
}

.roadmap-summary {
  font-size: 13.5px;
  line-height: 1.6;
  color: var(--text-secondary);
}

.community-wrap {
  margin-top: 26px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.community-header {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.community-title {
  font-size: 19px;
  font-weight: 650;
  color: var(--text-primary);
}

.community-summary {
  font-size: 14px;
  color: var(--text-secondary);
}

.safety-banner {
  padding: 14px 16px;
  border-radius: var(--radius-md);
  border: 1px solid var(--status-danger-border);
  background-color: var(--status-danger-bg);
  display: flex;
  align-items: flex-start;
  gap: 12px;
}

.safety-copy {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 13px;
  line-height: 1.55;
  color: var(--text-secondary);
}

.safety-copy strong {
  color: var(--status-danger-fg);
}

.community-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
}

.community-card {
  padding: 20px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.community-col-title {
  font-size: 16px;
  font-weight: 650;
  color: var(--text-primary);
}

.community-col-summary {
  font-size: 13.5px;
  line-height: 1.6;
  color: var(--text-secondary);
}

.community-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.community-list li {
  display: grid;
  grid-template-columns: 10px 1fr;
  gap: 8px;
  font-size: 13px;
  line-height: 1.6;
  color: var(--text-secondary);
}

.list-dot {
  width: 5px;
  height: 5px;
  margin-top: 8px;
  border-radius: 2px;
  background-color: var(--brand-accent);
}

.community-links {
  margin-top: auto;
  padding-top: 4px;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

@media (max-width: 980px) {
  .hero-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .metrics-strip {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 720px) {
  .boundaries-panel {
    grid-template-columns: minmax(0, 1fr);
  }

  .boundary-cell {
    border-right: none;
    border-bottom: 1px solid var(--border-subtle);
  }

  .boundary-cell:last-child {
    border-bottom: none;
  }
}

@media (max-width: 680px) {
  .values-grid,
  .roadmap-grid,
  .community-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .metrics-strip {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .safety-banner {
    flex-direction: column;
  }
}

@media (max-width: 420px) {
  .metrics-strip {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
