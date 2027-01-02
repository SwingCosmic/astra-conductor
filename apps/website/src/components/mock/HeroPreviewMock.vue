<script setup lang="ts">
import { ref } from "vue";

interface MiniAccountCard {
  id: string;
  code: string;
  name: string;
  plan: string;
  windowLabel: string;
  percent: number;
  status: "ok" | "warn" | "danger";
  meta: string;
  extra: string;
}

const accounts: readonly MiniAccountCard[] = [
  {
    id: "bigmodel",
    code: "BM",
    name: "BigModel Coding Plan",
    plan: "Pro",
    windowLabel: "5 小时余量",
    percent: 4,
    status: "danger",
    meta: "11,520 / 12,000 · 1h 12m 后重置",
    extra: "2 张重置卡可用",
  },
  {
    id: "codex-work",
    code: "OA",
    name: "OpenAI Codex · 工作号",
    plan: "Pro 100",
    windowLabel: "周配额余量",
    percent: 8,
    status: "danger",
    meta: "周四 08:00 重置",
    extra: "独立命名对照",
  },
  {
    id: "codex-personal",
    code: "OA",
    name: "OpenAI Codex · 个人号",
    plan: "Plus",
    windowLabel: "周配额余量",
    percent: 81,
    status: "ok",
    meta: "5h 剩 94% · 周一重置",
    extra: "2 次重置 · 12.5 Credits",
  },
  {
    id: "qwen",
    code: "QW",
    name: "百炼 / 千问 Token Plan",
    plan: "Lite",
    windowLabel: "月度 Credits",
    percent: 79,
    status: "ok",
    meta: "近 30 天 5.77M Tokens",
    extra: "2 个加油包 · 40,000 Credits",
  },
];

const selectedId = ref<string>("bigmodel");

// SVG circle circumference for r = 24 -> 2 * pi * 24 ≈ 150.796
const RING_C = 150.8;

function ringOffset(percent: number): number {
  return RING_C * (1 - percent / 100);
}
</script>

<template>
  <div
    class="hero-mock card"
    data-testid="hero-preview-mock"
    aria-label="PolyQuota 0.9.0 核心桌面界面示意">
    <div class="mock-chrome">
      <div class="chrome-left">
        <span class="chrome-dot" />
        <span class="chrome-dot" />
        <span class="chrome-dot" />
        <span class="chrome-title mono">PolyQuota 0.9.0</span>
      </div>
      <div class="chrome-stats mono tabular-nums">
        <span class="stat-pill">12 接入</span>
        <span class="stat-pill">11 启用</span>
        <span class="stat-pill stat-pill--warn">2 关注</span>
        <span class="stat-pill stat-pill--danger">2 告警</span>
      </div>
    </div>

    <div class="mock-summary">
      <div class="ring-group">
        <div class="ring-card">
          <svg class="ring-svg" viewBox="0 0 60 60" aria-hidden="true">
            <circle cx="30" cy="30" r="24" class="ring-track" />
            <circle
              cx="30"
              cy="30"
              r="24"
              class="ring-fill ring-fill--brand"
              :stroke-dasharray="RING_C"
              :stroke-dashoffset="ringOffset(57)" />
          </svg>
          <div class="ring-info">
            <span class="ring-val mono tabular-nums">57%</span>
            <span class="ring-label">5 小时综合剩余</span>
          </div>
        </div>

        <div class="ring-card">
          <svg class="ring-svg" viewBox="0 0 60 60" aria-hidden="true">
            <circle cx="30" cy="30" r="24" class="ring-track" />
            <circle
              cx="30"
              cy="30"
              r="24"
              class="ring-fill ring-fill--warn"
              :stroke-dasharray="RING_C"
              :stroke-dashoffset="ringOffset(48)" />
          </svg>
          <div class="ring-info">
            <span class="ring-val mono tabular-nums">48%</span>
            <span class="ring-label">本周综合剩余</span>
          </div>
        </div>
      </div>

      <div class="tray-pill">
        <span class="tray-dot" />
        <span class="tray-text">托盘红灯 · 按剩余升序</span>
      </div>
    </div>

    <div class="mock-cards">
      <button
        v-for="item in accounts"
        :key="item.id"
        type="button"
        class="acct-card"
        :class="[
          `acct-card--${item.status}`,
          { 'acct-card--selected': selectedId === item.id },
        ]"
        @click="selectedId = item.id">
        <div class="acct-head">
          <div class="acct-id">
            <span class="acct-code mono">{{ item.code }}</span>
            <span class="acct-name">{{ item.name }}</span>
          </div>
          <span class="acct-plan mono">{{ item.plan }}</span>
        </div>

        <div class="acct-metric">
          <span class="acct-window">{{ item.windowLabel }}</span>
          <strong class="acct-pct mono tabular-nums" :class="`text--${item.status}`">
            {{ item.percent }}%
          </strong>
        </div>

        <div class="acct-bar" aria-hidden="true">
          <div
            class="acct-bar-fill"
            :class="`fill--${item.status}`"
            :style="{ width: `${item.percent}%` }" />
        </div>

        <div class="acct-foot">
          <span class="acct-meta tabular-nums">{{ item.meta }}</span>
          <span class="acct-extra">{{ item.extra }}</span>
        </div>
      </button>
    </div>
  </div>
</template>

<style scoped>
.hero-mock {
  overflow: hidden;
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-frame);
  min-width: 0;
  max-width: 100%;
}

.mock-chrome {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border);
  background-color: var(--bg-subtle);
}

.chrome-left {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.chrome-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background-color: var(--border-strong);
}

.chrome-title {
  margin-left: 4px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
}

.chrome-stats {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.stat-pill {
  padding: 1px 6px;
  border-radius: var(--radius-xs);
  border: 1px solid var(--border);
  background-color: var(--bg-elevated);
  font-size: 11px;
  color: var(--text-secondary);
  white-space: nowrap;
}

.stat-pill--warn {
  border-color: var(--status-warn-border);
  background-color: var(--status-warn-bg);
  color: var(--status-warn-fg);
}

.stat-pill--danger {
  border-color: var(--status-danger-border);
  background-color: var(--status-danger-bg);
  color: var(--status-danger-fg);
}

.mock-summary {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px;
  border-bottom: 1px solid var(--border-subtle);
  background-color: var(--bg-elevated);
}

.ring-group {
  display: flex;
  flex-wrap: wrap;
  gap: 14px;
}

.ring-card {
  display: flex;
  align-items: center;
  gap: 10px;
}

.ring-svg {
  width: 44px;
  height: 44px;
  transform: rotate(-90deg);
  flex-shrink: 0;
}

.ring-track {
  fill: none;
  stroke: var(--bg-soft);
  stroke-width: 5.5;
}

.ring-fill {
  fill: none;
  stroke-width: 5.5;
  stroke-linecap: round;
  transition: stroke-dashoffset 420ms var(--ease-standard);
}

.ring-fill--brand {
  stroke: var(--brand-logo);
}

.ring-fill--warn {
  stroke: var(--status-warn);
}

.ring-info {
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.ring-val {
  font-size: 16px;
  font-weight: 700;
  line-height: 1.2;
  color: var(--text-primary);
}

.ring-label {
  font-size: 11.5px;
  color: var(--text-muted);
  white-space: nowrap;
}

.tray-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 9px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--status-danger-border);
  background-color: var(--status-danger-bg);
  font-size: 11.5px;
  font-weight: 500;
  color: var(--status-danger-fg);
  white-space: nowrap;
}

.tray-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background-color: var(--status-danger);
}

.mock-cards {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  padding: 14px;
  background-color: var(--bg-canvas);
}

.acct-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 11px 12px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border);
  border-top: 2px solid var(--border-strong);
  background-color: var(--bg-elevated);
  text-align: left;
  cursor: pointer;
  min-width: 0;
  transition:
    border-color var(--dur-fast) var(--ease-standard),
    background-color var(--dur-fast) var(--ease-standard);
}

.acct-card--danger {
  border-top-color: var(--status-danger);
}

.acct-card--warn {
  border-top-color: var(--status-warn);
}

.acct-card--ok {
  border-top-color: var(--status-ok);
}

.acct-card--selected {
  border-color: var(--brand-border);
  background-color: var(--bg-subtle);
}

.acct-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
}

.acct-id {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.acct-code {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 20px;
  border-radius: var(--radius-xs);
  border: 1px solid var(--border);
  background-color: var(--bg-subtle);
  font-size: 10px;
  font-weight: 700;
  color: var(--brand-text);
  flex-shrink: 0;
}

.acct-name {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.acct-plan {
  font-size: 10.5px;
  padding: 1px 5px;
  border-radius: var(--radius-xs);
  background-color: var(--bg-soft);
  color: var(--text-muted);
  white-space: nowrap;
  flex-shrink: 0;
}

.acct-metric {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 6px;
}

.acct-window {
  font-size: 11.5px;
  color: var(--text-muted);
}

.acct-pct {
  font-size: 15px;
  font-weight: 700;
}

.text--ok {
  color: var(--status-ok-fg);
}

.text--warn {
  color: var(--status-warn-fg);
}

.text--danger {
  color: var(--status-danger-fg);
}

.acct-bar {
  width: 100%;
  height: 6px;
  border-radius: 3px;
  background-color: var(--bg-soft);
  overflow: hidden;
}

.acct-bar-fill {
  height: 100%;
  border-radius: 3px;
  transition: width 320ms var(--ease-standard);
}

.fill--ok {
  background-color: var(--status-ok);
}

.fill--warn {
  background-color: var(--status-warn);
}

.fill--danger {
  background-color: var(--status-danger);
}

.acct-foot {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 11px;
  line-height: 1.4;
}

.acct-meta {
  color: var(--text-muted);
}

.acct-extra {
  color: var(--brand-text);
  font-weight: 500;
}

@media (max-width: 560px) {
  .mock-cards {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
