<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import type { ArchitectureDiagramContent } from "../../content/types";

const props = defineProps<{
  diagram: ArchitectureDiagramContent;
}>();

const activeIndex = ref(0);
const isPlaying = ref(true);
let timerId: number | null = null;

const currentStep = computed(
  () => props.diagram.steps[activeIndex.value] ?? props.diagram.steps[0],
);

const activeNodes = computed(() => new Set(currentStep.value?.highlightNodes ?? []));
const activeEdges = computed(() => new Set(currentStep.value?.highlightEdges ?? []));

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function stopTimer(): void {
  if (timerId !== null && typeof window !== "undefined") {
    window.clearInterval(timerId);
    timerId = null;
  }
}

function startTimer(): void {
  stopTimer();
  if (typeof window === "undefined" || props.diagram.steps.length <= 1) {
    return;
  }
  timerId = window.setInterval(() => {
    activeIndex.value = (activeIndex.value + 1) % props.diagram.steps.length;
  }, 4400);
}

function selectStep(index: number): void {
  activeIndex.value = index;
  if (isPlaying.value) {
    startTimer();
  }
}

function togglePlayback(): void {
  isPlaying.value = !isPlaying.value;
  if (isPlaying.value) {
    startTimer();
  } else {
    stopTimer();
  }
}

function resetSteps(): void {
  activeIndex.value = 0;
  if (isPlaying.value) {
    startTimer();
  }
}

function nodeActive(id: string): boolean {
  return activeNodes.value.has(id);
}

function edgeActive(id: string): boolean {
  return activeEdges.value.has(id);
}

onMounted(() => {
  if (prefersReducedMotion()) {
    isPlaying.value = false;
    return;
  }
  startTimer();
});

onUnmounted(stopTimer);
</script>

<template>
  <article
    class="diagram-card card"
    data-diagram="alert-flow"
    :class="{ 'svg-flow-paused': !isPlaying }">
    <div class="diagram-header">
      <div class="diagram-heading">
        <span class="diagram-kicker mono">{{ diagram.kicker }}</span>
        <h3 class="diagram-title">{{ diagram.title }}</h3>
        <p class="diagram-subtitle">{{ diagram.summary }}</p>
      </div>
      <div class="diagram-controls">
        <div class="step-tabs" role="tablist" aria-label="轮询与告警流程步骤">
          <button
            v-for="(step, idx) in diagram.steps"
            :key="step.id"
            type="button"
            role="tab"
            class="step-pill"
            :class="{ 'step-pill--active': idx === activeIndex }"
            :aria-selected="idx === activeIndex"
            @click="selectStep(idx)">
            <span class="step-num mono tabular-nums">{{ step.stepNumber }}</span>
            <span>{{ step.label }}</span>
          </button>
        </div>
        <div class="playback-group">
          <button
            type="button"
            class="play-btn"
            :aria-pressed="isPlaying"
            @click="togglePlayback">
            <span
              class="play-indicator"
              :class="{ 'play-indicator--active': isPlaying }" />
            <span>{{
              isPlaying ? diagram.controls.pauseLabel : diagram.controls.playLabel
            }}</span>
          </button>
          <button type="button" class="play-btn" @click="resetSteps">
            {{ diagram.controls.resetLabel }}
          </button>
        </div>
      </div>
    </div>

    <div class="diagram-stage">
      <svg
        class="diagram-svg"
        viewBox="0 0 880 264"
        role="img"
        aria-label="PolyQuota 定时轮询、多窗口分级预警与重置卡确认流程">
        <defs>
          <pattern id="pq-grid-b" width="24" height="24" patternUnits="userSpaceOnUse">
            <path
              d="M 24 0 L 0 0 0 24"
              fill="none"
              stroke="var(--diagram-grid)"
              stroke-width="1" />
          </pattern>
          <marker
            id="arrow-b-brand"
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse">
            <path d="M 1 2 L 8 5 L 1 8 z" fill="var(--brand-text)" />
          </marker>
          <marker
            id="arrow-b-warn"
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse">
            <path d="M 1 2 L 8 5 L 1 8 z" fill="var(--status-warn)" />
          </marker>
          <marker
            id="arrow-b-danger"
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse">
            <path d="M 1 2 L 8 5 L 1 8 z" fill="var(--status-danger)" />
          </marker>
        </defs>

        <rect x="0" y="0" width="880" height="264" fill="url(#pq-grid-b)" />

        <!-- Stage 1: Scheduler & Adapter -->
        <g
          class="diagram-group"
          :class="{ 'is-dimmed': !nodeActive('scheduler') && !nodeActive('adapter') }"
          @click="selectStep(0)">
          <rect
            x="24"
            y="40"
            width="176"
            height="116"
            rx="8"
            class="svg-node"
            :class="{ 'svg-node--brand': nodeActive('scheduler') }" />
          <text x="38" y="64" class="svg-stage-code">01 · POLL</text>
          <text x="38" y="88" class="svg-node-title">定时轮询与代理</text>
          <text x="38" y="110" class="svg-node-sub">默认 15m（5–1440m）</text>
          <text x="38" y="128" class="svg-node-sub">单号失败保留最近快照</text>
        </g>

        <!-- Edge: poll -->
        <line
          x1="200"
          y1="98"
          x2="236"
          y2="98"
          stroke="var(--brand-text)"
          :stroke-width="edgeActive('edge-poll') ? 2.4 : 1.5"
          class="svg-flow-line"
          marker-end="url(#arrow-b-brand)" />

        <!-- Stage 2: Evaluator -->
        <g
          class="diagram-group"
          :class="{ 'is-dimmed': !nodeActive('evaluator') }"
          @click="selectStep(1)">
          <rect
            x="244"
            y="40"
            width="180"
            height="116"
            rx="8"
            class="svg-node"
            :class="{ 'svg-node--brand': nodeActive('evaluator') }" />
          <text x="258" y="64" class="svg-stage-code">02 · EVALUATE</text>
          <text x="258" y="88" class="svg-node-title">多窗口阈值判定</text>
          <text x="258" y="110" class="svg-node-sub">5 小时 / 周 / 月逐窗判定</text>
          <text x="258" y="128" class="svg-node-sub">页头双环加权估算同步</text>
        </g>

        <!-- Edges: eval & dedup -->
        <path
          d="M 424 82 L 460 82"
          fill="none"
          stroke="var(--status-warn)"
          :stroke-width="edgeActive('edge-eval') || edgeActive('edge-dedup') ? 2.4 : 1.5"
          class="svg-flow-line"
          marker-end="url(#arrow-b-warn)" />
        <path
          d="M 424 114 L 460 114"
          fill="none"
          stroke="var(--status-danger)"
          :stroke-width="edgeActive('edge-eval') || edgeActive('edge-dedup') ? 2.4 : 1.5"
          class="svg-flow-line"
          marker-end="url(#arrow-b-danger)" />

        <!-- Stage 3: Dedup & Desktop Alert -->
        <g
          class="diagram-group"
          :class="{ 'is-dimmed': !nodeActive('dedup') && !nodeActive('desktop-alert') }"
          @click="selectStep(2)">
          <rect
            x="468"
            y="40"
            width="184"
            height="116"
            rx="8"
            class="svg-node"
            :class="{ 'svg-node--warn': nodeActive('dedup') }" />
          <text x="482" y="64" class="svg-stage-code">03 · DEDUP &amp; TRAY</text>
          <text x="482" y="88" class="svg-node-title">分级去重与提醒</text>
          <rect
            x="482"
            y="99"
            width="72"
            height="20"
            rx="4"
            fill="var(--status-warn-bg)"
            stroke="var(--status-warn-border)" />
          <text x="490" y="113" class="svg-badge-text" fill="var(--status-warn-fg)">
            ≤20% 提醒
          </text>
          <rect
            x="560"
            y="99"
            width="78"
            height="20"
            rx="4"
            fill="var(--status-danger-bg)"
            stroke="var(--status-danger-border)" />
          <text x="568" y="113" class="svg-badge-text" fill="var(--status-danger-fg)">
            ≤5% 高危
          </text>
          <text x="482" y="140" class="svg-node-sub">同周期同级去重 · 托盘换色</text>
        </g>

        <!-- Edge: reset -->
        <line
          x1="652"
          y1="98"
          x2="684"
          y2="98"
          stroke="var(--brand-text)"
          :stroke-width="
            edgeActive('edge-reset') || edgeActive('edge-notify') ? 2.4 : 1.5
          "
          class="svg-flow-line"
          marker-end="url(#arrow-b-brand)" />

        <!-- Stage 4: Confirmed Reset Action -->
        <g
          class="diagram-group"
          :class="{ 'is-dimmed': !nodeActive('reset-confirm') }"
          @click="selectStep(3)">
          <rect
            x="692"
            y="40"
            width="164"
            height="116"
            rx="8"
            class="svg-node"
            :class="{ 'svg-node--brand': nodeActive('reset-confirm') }" />
          <text x="706" y="64" class="svg-stage-code">04 · CONFIRM</text>
          <text x="706" y="88" class="svg-node-title">权益与重置卡</text>
          <text x="706" y="110" class="svg-node-sub">核对加油包与重置次数</text>
          <text x="706" y="128" class="svg-node-sub">人工逐次确认后提交</text>
        </g>

        <!-- Tray status mapping bar -->
        <g transform="translate(24, 184)">
          <rect
            x="0"
            y="0"
            width="832"
            height="56"
            rx="6"
            fill="var(--bg-subtle)"
            stroke="var(--border)" />
          <text x="16" y="23" class="svg-stage-code">
            TRAY &amp; TASKBAR · 托盘图标四态换色规则
          </text>

          <circle cx="24" cy="40" r="4.5" fill="var(--status-ok)" class="svg-pulse-dot" />
          <text x="36" y="44" class="svg-node-sub">&gt;50% 绿色正常</text>

          <circle
            cx="204"
            cy="40"
            r="4.5"
            fill="var(--status-warn)"
            class="svg-pulse-dot" />
          <text x="216" y="44" class="svg-node-sub">20%–50% 橙色关注</text>

          <circle
            cx="408"
            cy="40"
            r="4.5"
            fill="var(--status-danger)"
            class="svg-pulse-dot" />
          <text x="420" y="44" class="svg-node-sub">≤20% 红色告警（≤5% 高危升级）</text>

          <circle cx="678" cy="40" r="4.5" fill="var(--status-unknown)" />
          <text x="690" y="44" class="svg-node-sub">无有效数据 · 灰色未知</text>
        </g>
      </svg>
    </div>

    <div class="diagram-footer">
      <Transition name="showcase-swap" mode="out-in">
        <div v-if="currentStep" :key="currentStep.id" class="diagram-caption">
          <span class="chip chip--brand mono tabular-nums">
            STAGE {{ currentStep.stepNumber }}
          </span>
          <span v-if="currentStep.badge" class="chip">{{ currentStep.badge }}</span>
          <strong class="diagram-caption-title">{{ currentStep.title }}</strong>
          <p class="diagram-caption-desc">{{ currentStep.description }}</p>
        </div>
      </Transition>
    </div>
  </article>
</template>

<style scoped>
.diagram-card {
  overflow: hidden;
}

.diagram-header {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 14px;
  padding: 18px 20px;
  border-bottom: 1px solid var(--border-subtle);
}

.diagram-heading {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-width: 560px;
}

.diagram-kicker {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--brand-text);
}

.diagram-title {
  font-size: 17px;
  font-weight: 650;
  color: var(--text-primary);
}

.diagram-subtitle {
  font-size: 13px;
  color: var(--text-muted);
}

.diagram-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.step-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.step-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 10px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background-color: var(--bg-subtle);
  color: var(--text-secondary);
  font-size: 12.5px;
  cursor: pointer;
  transition:
    background-color var(--dur-fast) var(--ease-standard),
    border-color var(--dur-fast) var(--ease-standard),
    color var(--dur-fast) var(--ease-standard);
}

.step-pill:hover {
  border-color: var(--border-strong);
  color: var(--text-primary);
}

.step-pill--active {
  background-color: var(--brand-selected);
  border-color: var(--brand-border);
  color: var(--brand-text);
  font-weight: 600;
}

.step-num {
  font-size: 11px;
  opacity: 0.85;
}

.playback-group {
  display: inline-flex;
  gap: 6px;
}

.play-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 10px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background-color: var(--bg-elevated);
  color: var(--text-secondary);
  font-size: 12px;
  cursor: pointer;
}

.play-btn:hover {
  border-color: var(--border-strong);
  color: var(--text-primary);
}

.play-indicator {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background-color: var(--status-unknown);
}

.play-indicator--active {
  background-color: var(--status-ok);
}

.diagram-stage {
  padding: 16px 20px;
  background-color: var(--bg-canvas);
  overflow-x: auto;
}

.diagram-svg {
  width: 100%;
  min-width: 680px;
  height: auto;
  border-radius: var(--radius-md);
  border: 1px solid var(--border-subtle);
  background-color: var(--bg-elevated);
}

.diagram-group {
  cursor: pointer;
  transition: opacity 220ms var(--ease-standard);
}

.diagram-group.is-dimmed {
  opacity: 0.5;
}

.svg-stage-code {
  fill: var(--text-muted);
  font-family: var(--font-mono);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.05em;
}

.svg-node {
  fill: var(--bg-elevated);
  stroke: var(--border-strong);
  stroke-width: 1.25;
  transition:
    stroke 200ms var(--ease-standard),
    fill 200ms var(--ease-standard);
}

.svg-node--brand {
  fill: var(--brand-soft);
  stroke: var(--brand-accent);
  stroke-width: 1.85;
}

.svg-node--warn {
  fill: var(--status-warn-bg);
  stroke: var(--status-warn);
  stroke-width: 1.85;
}

.svg-node-title {
  fill: var(--text-primary);
  font-size: 13.5px;
  font-weight: 600;
}

.svg-node-sub {
  fill: var(--text-secondary);
  font-size: 11px;
}

.svg-badge-text {
  font-size: 10.5px;
  font-weight: 600;
}

.diagram-footer {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px 20px;
  border-top: 1px solid var(--border-subtle);
  background-color: var(--bg-subtle);
}

.diagram-caption {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 10px;
  font-size: 13.5px;
}

.diagram-caption-title {
  color: var(--text-primary);
  font-weight: 600;
}

.diagram-caption-desc {
  color: var(--text-secondary);
  width: 100%;
  font-size: 13.5px;
  line-height: 1.6;
}
</style>
