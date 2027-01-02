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
    data-diagram="dual-path"
    :class="{ 'svg-flow-paused': !isPlaying }">
    <div class="diagram-header">
      <div class="diagram-heading">
        <span class="diagram-kicker mono">{{ diagram.kicker }}</span>
        <h3 class="diagram-title">{{ diagram.title }}</h3>
        <p class="diagram-subtitle">{{ diagram.summary }}</p>
      </div>
      <div class="diagram-controls">
        <div class="step-tabs" role="tablist" aria-label="双路径架构步骤">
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
        viewBox="0 0 880 344"
        role="img"
        aria-label="PolyQuota 零推理代理双路径架构示意图">
        <defs>
          <pattern id="pq-grid-a" width="24" height="24" patternUnits="userSpaceOnUse">
            <path
              d="M 24 0 L 0 0 0 24"
              fill="none"
              stroke="var(--diagram-grid)"
              stroke-width="1" />
          </pattern>
          <marker
            id="arrow-cyan"
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse">
            <path d="M 1 2 L 8 5 L 1 8 z" fill="var(--diagram-cyan)" />
          </marker>
          <marker
            id="arrow-brand"
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse">
            <path d="M 1 2 L 8 5 L 1 8 z" fill="var(--brand-text)" />
          </marker>
          <marker
            id="arrow-ok"
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse">
            <path d="M 1 2 L 8 5 L 1 8 z" fill="var(--status-ok-fg)" />
          </marker>
        </defs>

        <rect x="0" y="0" width="880" height="344" fill="url(#pq-grid-a)" />

        <!-- Lane 1: Inference Path -->
        <g
          class="diagram-group"
          :class="{
            'is-dimmed': !nodeActive('editor') && !nodeActive('inference-upstream'),
          }"
          @click="selectStep(0)">
          <rect
            x="20"
            y="18"
            width="840"
            height="96"
            rx="8"
            fill="var(--bg-subtle)"
            stroke="var(--border)"
            stroke-width="1" />
          <text x="34" y="38" class="svg-lane-tag" fill="var(--diagram-cyan)">
            INFERENCE PATH · 模型推理链路（不经过 PolyQuota）
          </text>

          <rect
            x="36"
            y="48"
            width="216"
            height="54"
            rx="6"
            class="svg-node"
            :class="{ 'svg-node--cyan': nodeActive('editor') }" />
          <text x="50" y="70" class="svg-node-title">IDE / CLI / Coding Agent</text>
          <text x="50" y="89" class="svg-node-sub">
            VS Code · Codex CLI · Claude Code
          </text>

          <line
            x1="252"
            y1="75"
            x2="334"
            y2="75"
            stroke="var(--diagram-cyan)"
            :stroke-width="edgeActive('edge-inference') ? 2.4 : 1.5"
            class="svg-flow-line"
            marker-end="url(#arrow-cyan)" />

          <rect
            x="342"
            y="48"
            width="224"
            height="54"
            rx="6"
            class="svg-node"
            :class="{ 'svg-node--cyan': edgeActive('edge-inference') }" />
          <text x="356" y="70" class="svg-node-title">直连上游或既有代理</text>
          <text x="356" y="89" class="svg-node-sub">可与现有反代网关并行共存</text>

          <line
            x1="566"
            y1="75"
            x2="646"
            y2="75"
            stroke="var(--diagram-cyan)"
            :stroke-width="edgeActive('edge-inference') ? 2.4 : 1.5"
            class="svg-flow-line"
            marker-end="url(#arrow-cyan)" />

          <rect
            x="654"
            y="48"
            width="190"
            height="54"
            rx="6"
            class="svg-node"
            :class="{ 'svg-node--cyan': nodeActive('inference-upstream') }" />
          <text x="668" y="70" class="svg-node-title">厂商模型推理服务</text>
          <text x="668" y="89" class="svg-node-sub">提示词与响应全程直达</text>
        </g>

        <!-- Zero-Proxy Isolation Barrier -->
        <g class="diagram-group" @click="selectStep(0)">
          <line
            x1="20"
            y1="142"
            x2="860"
            y2="142"
            stroke="var(--status-ok-border)"
            stroke-width="1.5"
            stroke-dasharray="6 5" />
          <rect
            x="220"
            y="128"
            width="440"
            height="28"
            rx="6"
            fill="var(--status-ok-bg)"
            stroke="var(--status-ok-border)"
            stroke-width="1" />
          <circle cx="238" cy="142" r="4" fill="var(--status-ok)" class="svg-pulse-dot" />
          <text x="250" y="146" class="svg-barrier-text" fill="var(--status-ok-fg)">
            零推理代理隔离边界 · 不转发、不改写、不试发测试对话
          </text>
        </g>

        <!-- Lane 2: Quota Lookup & Credential Storage -->
        <rect
          x="20"
          y="170"
          width="840"
          height="156"
          rx="8"
          fill="var(--bg-subtle)"
          stroke="var(--border)"
          stroke-width="1" />
        <text x="34" y="190" class="svg-lane-tag" fill="var(--brand-text)">
          QUOTA &amp; VAULT PATH · PolyQuota 独立查量与本机凭据保护链路
        </text>

        <!-- PolyQuota Node -->
        <g
          class="diagram-group"
          :class="{ 'is-dimmed': !nodeActive('polyquota') }"
          @click="selectStep(1)">
          <rect
            x="36"
            y="200"
            width="216"
            height="54"
            rx="6"
            class="svg-node"
            :class="{ 'svg-node--brand': nodeActive('polyquota') }" />
          <text x="50" y="222" class="svg-node-title">PolyQuota 本地服务</text>
          <text x="50" y="241" class="svg-node-sub">Hono + Core 适配器 · 定时轮询</text>
        </g>

        <!-- Quota Lookup Edge & Upstream -->
        <g
          class="diagram-group"
          :class="{ 'is-dimmed': !edgeActive('edge-quota') }"
          @click="selectStep(1)">
          <line
            x1="252"
            y1="227"
            x2="334"
            y2="227"
            stroke="var(--brand-text)"
            :stroke-width="edgeActive('edge-quota') ? 2.4 : 1.5"
            class="svg-flow-line"
            marker-end="url(#arrow-brand)" />

          <rect
            x="342"
            y="200"
            width="224"
            height="54"
            rx="6"
            class="svg-node"
            :class="{ 'svg-node--brand': edgeActive('edge-quota') }" />
          <text x="356" y="222" class="svg-node-title">动态网络代理决策</text>
          <text x="356" y="241" class="svg-node-sub">回环直连 → ENV → Windows 代理</text>

          <line
            x1="566"
            y1="227"
            x2="646"
            y2="227"
            stroke="var(--brand-text)"
            :stroke-width="edgeActive('edge-quota') ? 2.4 : 1.5"
            class="svg-flow-line"
            marker-end="url(#arrow-brand)" />

          <rect
            x="654"
            y="200"
            width="190"
            height="54"
            rx="6"
            class="svg-node"
            :class="{ 'svg-node--brand': nodeActive('quota-upstream') }" />
          <text x="668" y="222" class="svg-node-title">供应商配额与监控接口</text>
          <text x="668" y="241" class="svg-node-sub">9 家供应商 · 11 个订阅入口</text>
        </g>

        <!-- Local Vault -->
        <g
          class="diagram-group"
          :class="{ 'is-dimmed': !nodeActive('local-vault') }"
          @click="selectStep(2)">
          <path
            d="M 144 254 L 144 289 L 210 289"
            fill="none"
            stroke="var(--status-ok-fg)"
            :stroke-width="edgeActive('edge-vault') ? 2.2 : 1.5"
            class="svg-flow-line--slow"
            marker-end="url(#arrow-ok)" />

          <rect
            x="218"
            y="266"
            width="284"
            height="46"
            rx="6"
            class="svg-node"
            :class="{ 'svg-node--ok': nodeActive('local-vault') }" />
          <text x="232" y="286" class="svg-node-title">本机加密 SQLite（默认私有）</text>
          <text x="232" y="303" class="svg-node-sub">
            safeStorage 逐号加密 · 拒绝明文回退
          </text>
        </g>

        <!-- Optional Broker -->
        <g
          class="diagram-group"
          :class="{ 'is-dimmed': !nodeActive('broker') }"
          @click="selectStep(3)">
          <path
            d="M 144 254 L 144 316 L 542 316 L 542 289 L 560 289"
            fill="none"
            stroke="var(--brand-text)"
            :stroke-width="edgeActive('edge-broker') ? 2.2 : 1.4"
            class="svg-flow-line--slow"
            marker-end="url(#arrow-brand)" />

          <rect
            x="568"
            y="266"
            width="276"
            height="46"
            rx="6"
            class="svg-node"
            :class="{ 'svg-node--brand': nodeActive('broker') }" />
          <text x="582" y="286" class="svg-node-title">
            Astra Credential Broker（可选）
          </text>
          <text x="582" y="303" class="svg-node-sub">
            受限命名管道 + 双向 HMAC · 无跨库读取
          </text>
        </g>
      </svg>
    </div>

    <div class="diagram-footer">
      <Transition name="showcase-swap" mode="out-in">
        <div v-if="currentStep" :key="currentStep.id" class="diagram-caption">
          <span class="chip chip--brand mono tabular-nums">
            STEP {{ currentStep.stepNumber }}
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
  opacity: 0.48;
}

.svg-lane-tag {
  font-family: var(--font-mono);
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.04em;
}

.svg-node {
  fill: var(--bg-elevated);
  stroke: var(--border-strong);
  stroke-width: 1.25;
  transition:
    stroke 200ms var(--ease-standard),
    fill 200ms var(--ease-standard);
}

.svg-node--cyan {
  stroke: var(--diagram-cyan);
  stroke-width: 1.85;
}

.svg-node--brand {
  fill: var(--brand-soft);
  stroke: var(--brand-accent);
  stroke-width: 1.85;
}

.svg-node--ok {
  fill: var(--status-ok-bg);
  stroke: var(--status-ok);
  stroke-width: 1.85;
}

.svg-node-title {
  fill: var(--text-primary);
  font-size: 13px;
  font-weight: 600;
}

.svg-node-sub {
  fill: var(--text-muted);
  font-size: 11px;
}

.svg-barrier-text {
  font-size: 12px;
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
