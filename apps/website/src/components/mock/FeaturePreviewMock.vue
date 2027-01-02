<script setup lang="ts">
import { ref } from "vue";

export type FeaturePreviewKind =
  | "codex-pair"
  | "priority-alerts"
  | "reset-cards"
  | "token-breakdown"
  | "tool-calls"
  | "tier-inspector";

defineProps<{
  kind: FeaturePreviewKind;
}>();

const confirmStep = ref<"idle" | "confirming" | "done">("idle");
const selectedDayIndex = ref(5);

const tokenDays = [
  {
    day: "12/19",
    total: "210k",
    uncached: 26,
    cached: 60,
    output: 14,
    hit: "70%",
    h: 38,
  },
  {
    day: "12/20",
    total: "310k",
    uncached: 24,
    cached: 64,
    output: 12,
    hit: "73%",
    h: 52,
  },
  {
    day: "12/21",
    total: "185k",
    uncached: 30,
    cached: 56,
    output: 14,
    hit: "65%",
    h: 32,
  },
  {
    day: "12/22",
    total: "420k",
    uncached: 22,
    cached: 66,
    output: 12,
    hit: "75%",
    h: 70,
  },
  {
    day: "12/23",
    total: "375k",
    uncached: 25,
    cached: 63,
    output: 12,
    hit: "72%",
    h: 62,
  },
  {
    day: "12/24",
    total: "600k",
    uncached: 18,
    cached: 72,
    output: 10,
    hit: "80%",
    h: 100,
  },
  {
    day: "12/25",
    total: "290k",
    uncached: 28,
    cached: 58,
    output: 14,
    hit: "67%",
    h: 48,
  },
];

const toolRows = [
  { name: "网页搜索", count: 40, share: 50, tone: "brand" },
  { name: "网页抓取", count: 20, share: 25, tone: "cyan" },
  { name: "代码解释器", count: 14, share: 17.5, tone: "ok" },
  { name: "文搜图", count: 4, share: 5, tone: "warn" },
  { name: "图搜图", count: 2, share: 2.5, tone: "muted" },
];

function cycleResetConfirm(): void {
  if (confirmStep.value === "idle") {
    confirmStep.value = "confirming";
  } else if (confirmStep.value === "confirming") {
    confirmStep.value = "done";
  } else {
    confirmStep.value = "idle";
  }
}
</script>

<template>
  <div class="preview-stage" :data-preview-kind="kind">
    <!-- 1. Codex multi-account comparison -->
    <div v-if="kind === 'codex-pair'" class="mock-panel">
      <div class="panel-bar">
        <span class="panel-title">同供应商多账号对比 · OpenAI Codex</span>
        <span class="chip chip--brand mono">2 个账号独立管理</span>
      </div>
      <div class="pair-grid">
        <div class="sub-card sub-card--ok">
          <div class="sub-head">
            <strong>个人号 · Codex</strong>
            <span class="chip chip--ok mono">Plus</span>
          </div>
          <div class="bar-row">
            <span>5 小时窗口</span>
            <strong class="mono tabular-nums tone-ok">94%</strong>
          </div>
          <div class="mini-track">
            <div class="mini-fill fill-ok" style="width: 94%" />
          </div>
          <div class="bar-row">
            <span>周配额窗口</span>
            <strong class="mono tabular-nums tone-ok">81%</strong>
          </div>
          <div class="mini-track">
            <div class="mini-fill fill-ok" style="width: 81%" />
          </div>
          <div class="sub-tags mono tabular-nums">
            <span>2 次重置</span>
            <span>12.5 Credits</span>
            <span>周一重置</span>
          </div>
        </div>

        <div class="sub-card sub-card--danger">
          <div class="sub-head">
            <strong>工作号 · Codex</strong>
            <span class="chip chip--danger mono">Pro 100</span>
          </div>
          <div class="bar-row">
            <span>周配额窗口</span>
            <strong class="mono tabular-nums tone-danger">8%</strong>
          </div>
          <div class="mini-track">
            <div class="mini-fill fill-danger" style="width: 8%" />
          </div>
          <div class="sub-note">上游仅返回 Weekly 窗口时自动隐藏短窗，避免空白占位</div>
          <div class="sub-tags mono tabular-nums">
            <span>低额预警</span>
            <span>周四 08:00 重置</span>
          </div>
        </div>
      </div>
    </div>

    <!-- 2. Priority alerts & ascending sort -->
    <div v-else-if="kind === 'priority-alerts'" class="mock-panel">
      <div class="panel-bar">
        <span class="panel-title">排序：↑ 剩余从低到高</span>
        <span class="chip chip--danger">≤20% 提醒 · ≤5% 高危</span>
      </div>
      <div class="alert-list">
        <div class="alert-row alert-row--danger">
          <div class="alert-left">
            <span class="dot dot--danger" />
            <div>
              <strong>BigModel Coding Plan</strong>
              <span class="alert-sub mono tabular-nums">5h 窗口 · 11,520 / 12,000</span>
            </div>
          </div>
          <div class="alert-right">
            <strong class="mono tabular-nums tone-danger">4%</strong>
            <span class="chip chip--danger">≤5% 高危</span>
          </div>
        </div>

        <div class="alert-row alert-row--danger">
          <div class="alert-left">
            <span class="dot dot--danger" />
            <div>
              <strong>OpenAI Codex · 工作号</strong>
              <span class="alert-sub mono tabular-nums">周窗口 · 周四 08:00 重置</span>
            </div>
          </div>
          <div class="alert-right">
            <strong class="mono tabular-nums tone-danger">8%</strong>
            <span class="chip chip--danger">≤20% 告警</span>
          </div>
        </div>

        <div class="alert-row alert-row--warn">
          <div class="alert-left">
            <span class="dot dot--warn" />
            <div>
              <strong>Antigravity · 模型分组</strong>
              <span class="alert-sub">Claude and GPT models 分组</span>
            </div>
          </div>
          <div class="alert-right">
            <strong class="mono tabular-nums tone-warn">34%</strong>
            <span class="chip chip--warn">关注</span>
          </div>
        </div>
      </div>
      <div class="toast-preview">
        <span class="chip chip--brand">系统通知</span>
        <span>同重置周期同级别仅提醒一次，同步切换托盘状态色</span>
      </div>
    </div>

    <!-- 3. Reset card interactive confirmation modal -->
    <div v-else-if="kind === 'reset-cards'" class="mock-panel">
      <div class="panel-bar">
        <span class="panel-title">重置卡确认弹窗 · BigModel</span>
        <span class="chip chip--ok mono tabular-nums">可用 2 次</span>
      </div>
      <div class="reset-list">
        <div class="reset-item">
          <div class="reset-info">
            <strong>5 小时周期重置卡</strong>
            <span class="mono tabular-nums">有效期至 2026/12/30</span>
          </div>
          <button
            type="button"
            class="reset-action"
            :class="`reset-action--${confirmStep}`"
            @click="cycleResetConfirm">
            <template v-if="confirmStep === 'idle'">使用 1 次</template>
            <template v-else-if="confirmStep === 'confirming'">再次点击确认</template>
            <template v-else>已演示确认 · 重置</template>
          </button>
        </div>

        <div class="reset-item">
          <div class="reset-info">
            <strong>每周周期重置卡</strong>
            <span class="mono tabular-nums">有效期至 2027/01/05</span>
          </div>
          <span class="chip">按有效期排序</span>
        </div>
      </div>
      <div class="pack-strip">
        <span class="chip chip--brand">千问加油包</span>
        <span class="mono tabular-nums">2 个未动用 · 合计 40,000 / 40,000 Credits</span>
      </div>
    </div>

    <!-- 4. Qwen 30d Token breakdown & cache hit rate -->
    <div v-else-if="kind === 'token-breakdown'" class="mock-panel">
      <div class="panel-bar">
        <span class="panel-title">千问 Token Plan · 近 30 天构成</span>
        <span class="chip chip--brand mono tabular-nums">命中率 56.2%</span>
      </div>

      <div class="kpi-row mono tabular-nums">
        <div class="kpi-box">
          <span class="kpi-label">近 30 天合计</span>
          <strong>5,771,000</strong>
        </div>
        <div class="kpi-box">
          <span class="kpi-label">选中日 {{ tokenDays[selectedDayIndex]?.day }}</span>
          <strong class="tone-brand">{{ tokenDays[selectedDayIndex]?.total }}</strong>
        </div>
        <div class="kpi-box">
          <span class="kpi-label">当日缓存命中</span>
          <strong class="tone-ok">{{ tokenDays[selectedDayIndex]?.hit }}</strong>
        </div>
      </div>

      <div class="chart-bars" role="group" aria-label="每日 Token 构成柱状图">
        <button
          v-for="(d, idx) in tokenDays"
          :key="d.day"
          type="button"
          class="bar-col"
          :class="{ 'bar-col--active': idx === selectedDayIndex }"
          @click="selectedDayIndex = idx">
          <div class="bar-stack-wrap">
            <div class="bar-stack" :style="{ height: `${d.h}%` }">
              <span class="seg seg--output" :style="{ height: `${d.output}%` }" />
              <span class="seg seg--cached" :style="{ height: `${d.cached}%` }" />
              <span class="seg seg--uncached" :style="{ height: `${d.uncached}%` }" />
            </div>
          </div>
          <span class="bar-day mono tabular-nums">{{ d.day }}</span>
        </button>
      </div>

      <div class="legend-row">
        <span class="legend-item">
          <i class="swatch seg--uncached" />
          未缓存输入 {{ tokenDays[selectedDayIndex]?.uncached }}%
        </span>
        <span class="legend-item">
          <i class="swatch seg--cached" />
          缓存输入 {{ tokenDays[selectedDayIndex]?.cached }}%
        </span>
        <span class="legend-item">
          <i class="swatch seg--output" />
          输出 {{ tokenDays[selectedDayIndex]?.output }}%
        </span>
      </div>
    </div>

    <!-- 5. Tool call breakdown -->
    <div v-else-if="kind === 'tool-calls'" class="mock-panel">
      <div class="panel-bar">
        <span class="panel-title">服务端工具调用统计 · 近 7 天</span>
        <span class="chip chip--brand mono tabular-nums"
          >合计 298 次 · 12/24 占 80 次</span
        >
      </div>

      <div class="tool-list">
        <div v-for="tool in toolRows" :key="tool.name" class="tool-row">
          <div class="tool-meta">
            <span class="tool-name">{{ tool.name }}</span>
            <span class="tool-val mono tabular-nums">
              {{ tool.count }} 次 · {{ tool.share }}%
            </span>
          </div>
          <div class="mini-track">
            <div
              class="mini-fill"
              :class="`fill-${tool.tone}`"
              :style="{ width: `${tool.share}%` }" />
          </div>
        </div>
      </div>
    </div>

    <!-- 6. Tier recognition inspector popover -->
    <div v-else class="mock-panel">
      <div class="panel-bar">
        <span class="panel-title">套餐档位解析浮层 · Antigravity</span>
        <span class="chip chip--brand">透明对照</span>
      </div>

      <div class="inspector-layout">
        <div class="inspector-card">
          <div class="inspector-kv">
            <span class="kv-k">上游原始标识</span>
            <code class="kv-v mono">Google AI Pro</code>
          </div>
          <div class="inspector-kv">
            <span class="kv-k">本地匹配档位</span>
            <span class="chip chip--ok mono">Pro</span>
          </div>
          <div class="inspector-kv">
            <span class="kv-k">页头估测倍率</span>
            <code class="kv-v mono tabular-nums">1x</code>
          </div>
        </div>

        <div class="inspector-fallback">
          <span class="chip chip--warn mono">Unknown ?</span>
          <p>
            遇到上游新套餐名时仍正常展示有数据的配额窗口，并标出原始标识便于核对校准。
          </p>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.preview-stage {
  border-radius: var(--radius-md);
  border: 1px solid var(--border);
  background-color: var(--bg-canvas);
  padding: 14px;
  min-width: 0;
}

.mock-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.panel-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--border-subtle);
}

.panel-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

/* Codex pair */
.pair-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.sub-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  border-top: 2px solid var(--border-strong);
  background-color: var(--bg-elevated);
}

.sub-card--ok {
  border-top-color: var(--status-ok);
}

.sub-card--danger {
  border-top-color: var(--status-danger);
}

.sub-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 13px;
  color: var(--text-primary);
}

.bar-row {
  display: flex;
  justify-content: space-between;
  font-size: 12px;
  color: var(--text-secondary);
}

.mini-track {
  width: 100%;
  height: 7px;
  border-radius: 3px;
  background-color: var(--bg-soft);
  overflow: hidden;
}

.mini-fill {
  height: 100%;
  border-radius: 3px;
}

.fill-ok {
  background-color: var(--status-ok);
}

.fill-danger {
  background-color: var(--status-danger);
}

.fill-brand {
  background-color: var(--brand-logo);
}

.fill-cyan {
  background-color: var(--diagram-cyan);
}

.fill-warn {
  background-color: var(--status-warn);
}

.fill-muted {
  background-color: var(--status-unknown);
}

.tone-ok {
  color: var(--status-ok-fg);
}

.tone-warn {
  color: var(--status-warn-fg);
}

.tone-danger {
  color: var(--status-danger-fg);
}

.tone-brand {
  color: var(--brand-text);
}

.sub-note {
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--text-muted);
}

.sub-tags {
  margin-top: auto;
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 11px;
  color: var(--brand-text);
}

/* Priority alerts */
.alert-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.alert-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  border-left: 3px solid var(--border-strong);
  background-color: var(--bg-elevated);
}

.alert-row--danger {
  border-left-color: var(--status-danger);
}

.alert-row--warn {
  border-left-color: var(--status-warn);
}

.alert-left {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.alert-left strong {
  display: block;
  font-size: 13px;
  color: var(--text-primary);
}

.alert-sub {
  display: block;
  font-size: 11.5px;
  color: var(--text-muted);
}

.dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex-shrink: 0;
}

.dot--danger {
  background-color: var(--status-danger);
}

.dot--warn {
  background-color: var(--status-warn);
}

.alert-right {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.toast-preview {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 9px 11px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--brand-border);
  background-color: var(--brand-soft);
  font-size: 12px;
  color: var(--text-secondary);
}

/* Reset cards */
.reset-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.reset-item {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 11px 12px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background-color: var(--bg-elevated);
}

.reset-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.reset-info strong {
  font-size: 13px;
  color: var(--text-primary);
}

.reset-info span {
  font-size: 11.5px;
  color: var(--text-muted);
}

.reset-action {
  height: 30px;
  padding: 0 11px;
  border-radius: var(--radius-xs);
  border: 1px solid var(--brand-border);
  background-color: var(--brand-soft);
  color: var(--brand-text);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
}

.reset-action--confirming {
  border-color: var(--status-warn-border);
  background-color: var(--status-warn-bg);
  color: var(--status-warn-fg);
}

.reset-action--done {
  border-color: var(--status-ok-border);
  background-color: var(--status-ok-bg);
  color: var(--status-ok-fg);
}

.pack-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 9px 11px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-subtle);
  background-color: var(--bg-subtle);
  font-size: 12px;
  color: var(--text-secondary);
}

/* Token breakdown chart */
.kpi-row {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}

.kpi-box {
  padding: 9px 10px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-subtle);
  background-color: var(--bg-elevated);
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.kpi-label {
  font-size: 11px;
  color: var(--text-muted);
}

.kpi-box strong {
  font-size: 14px;
  color: var(--text-primary);
}

.chart-bars {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 8px;
  padding: 12px 10px 8px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-subtle);
  background-color: var(--bg-elevated);
}

.bar-col {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 4px 2px;
  border: 1px solid transparent;
  border-radius: var(--radius-xs);
  background: transparent;
  cursor: pointer;
}

.bar-col--active {
  border-color: var(--brand-border);
  background-color: var(--brand-soft);
}

.bar-stack-wrap {
  width: 24px;
  height: 92px;
  display: flex;
  align-items: flex-end;
}

.bar-stack {
  width: 100%;
  display: flex;
  flex-direction: column;
  border-radius: 3px;
  overflow: hidden;
}

.seg {
  display: block;
  width: 100%;
}

.seg--uncached {
  background-color: var(--brand-logo);
}

.seg--cached {
  background-color: var(--diagram-cyan);
}

.seg--output {
  background-color: var(--status-ok);
}

.bar-day {
  font-size: 10.5px;
  color: var(--text-muted);
}

.legend-row {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  font-size: 11.5px;
  color: var(--text-secondary);
}

.legend-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.swatch {
  display: inline-block;
  width: 8px;
  height: 8px;
  border-radius: 2px;
}

/* Tool calls */
.tool-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-subtle);
  background-color: var(--bg-elevated);
}

.tool-row {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.tool-meta {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  font-size: 12.5px;
}

.tool-name {
  font-weight: 500;
  color: var(--text-primary);
}

.tool-val {
  color: var(--text-muted);
}

/* Tier inspector */
.inspector-layout {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.inspector-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--brand-border);
  background-color: var(--bg-elevated);
}

.inspector-kv {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-size: 12.5px;
}

.kv-k {
  color: var(--text-muted);
}

.kv-v {
  color: var(--text-primary);
  font-weight: 600;
}

.inspector-fallback {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background-color: var(--bg-subtle);
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-secondary);
}

@media (max-width: 560px) {
  .pair-grid,
  .kpi-row {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
