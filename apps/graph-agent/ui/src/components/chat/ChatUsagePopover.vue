<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type {
  ConversationUsageSummary,
  TokenBreakdownRow,
} from "@astra-conductor/contract/graph-agent";
import {
  CONTEXT_COMPOSITION_SHADE,
  describeWindowAnomaly,
  formatCompactTokens,
  formatCurrencyAmount,
  formatExactTokens,
  formatSharePercent,
  resolveUsageTone,
  TOKEN_CATEGORY_COLOR_VAR,
} from "./chat-usage.js";

const props = defineProps<{
  open: boolean;
  summary: ConversationUsageSummary;
  streaming: boolean;
  loading?: boolean;
  anchorEl: HTMLElement | null;
}>();

const emit = defineEmits<{
  close: [];
}>();

const popoverEl = ref<HTMLElement | null>(null);
const positionStyle = ref<Record<string, string>>({});

const assessment = computed(() => resolveUsageTone(props.summary.context));
const ctx = computed(() => props.summary.context);
const tokens = computed(() => props.summary.tokens);
const cost = computed(() => props.summary.cost);

const hasCost = computed(() => cost.value !== null);
const isIncludedOnly = computed(() => cost.value?.pricingCoverage === "included");
const isApproximateCost = computed(
  () =>
    cost.value?.pricingCoverage === "partial" ||
    tokens.value.provenance === "estimated" ||
    tokens.value.provenance === "partial",
);

const contextHeadline = computed(() => {
  const used = ctx.value.usedTokens;
  const limit = ctx.value.windowTokens;
  if (ctx.value.windowStatus === "ignored") {
    return used !== null ? `已用 ${formatCompactTokens(used)}` : "—";
  }
  if (ctx.value.windowStatus === "unconfigured" || limit === null) {
    if (ctx.value.usedSource === "empty") return "0";
    return used !== null ? `已用 ${formatCompactTokens(used)}` : "—";
  }
  const limitText = formatCompactTokens(limit, { trimTrailingZero: true });
  if (ctx.value.usedSource === "empty" && (used ?? 0) === 0) {
    return `0 / ${limitText}`;
  }
  const usedText = formatCompactTokens(used);
  const pctText =
    assessment.value.usedPct !== null ? ` (${assessment.value.usedPct.toFixed(1)}%)` : "";
  return `${usedText} / ${limitText}${pctText}`;
});

const showContextBar = computed(
  () =>
    ctx.value.windowStatus === "valid" ||
    ctx.value.windowStatus === "exceeded" ||
    (ctx.value.windowStatus === "ignored" && (ctx.value.usedTokens ?? 0) > 0),
);

const contextBarSegments = computed(() => {
  const used = ctx.value.usedTokens ?? 0;
  if (used <= 0 || ctx.value.composition.length === 0) return [];
  const limit = ctx.value.windowTokens;
  const denominator =
    ctx.value.windowStatus === "valid" && limit && limit > 0 ? limit : used;
  return ctx.value.composition.map(item => ({
    key: item.key,
    label: item.label,
    tokens: item.tokens,
    widthPct: Math.max(0, Math.min(100, (item.tokens / denominator) * 100)),
    opacity: CONTEXT_COMPOSITION_SHADE[item.key],
  }));
});

const exceededLimitTickPct = computed(() => {
  if (ctx.value.windowStatus !== "exceeded") return null;
  const ratio = assessment.value.ratio;
  if (!ratio || ratio <= 1) return null;
  return Math.max(8, Math.min(96, (1 / ratio) * 100));
});

const provenanceLabel = computed(() => {
  if (props.summary.callCount === 0) return null;
  if (tokens.value.provenance === "estimated") return "估算";
  if (tokens.value.provenance === "partial") return "部分估算";
  return null;
});

function formatRowCost(row: TokenBreakdownRow): string {
  if (isIncludedOnly.value) return "含在套餐";
  if (!row.costs || row.costs.length === 0) return "—";
  return row.costs
    .map(item => formatCurrencyAmount(item.currency, item.amount))
    .join(" + ");
}

function updatePosition() {
  if (!props.open) return;
  const anchor = props.anchorEl;
  const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
  const vh = typeof window !== "undefined" ? window.innerHeight : 800;
  const width = Math.min(356, vw - 24);
  const gap = 10;
  const margin = 12;

  if (!anchor) {
    positionStyle.value = {
      width: `${width}px`,
      right: `${margin}px`,
      bottom: `${margin + 44}px`,
    };
    return;
  }

  const rect = anchor.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) {
    positionStyle.value = {
      width: `${width}px`,
      right: `${margin}px`,
      bottom: `${margin + 44}px`,
    };
    return;
  }

  const popHeight = popoverEl.value?.offsetHeight ?? 360;
  const left = Math.max(margin, Math.min(rect.right - width, vw - width - margin));
  const spaceAbove = rect.top - margin - gap;
  const top =
    spaceAbove >= Math.min(popHeight, 260)
      ? Math.max(margin, rect.top - gap - popHeight)
      : Math.min(vh - margin - Math.min(popHeight, vh - margin * 2), rect.bottom + gap);

  positionStyle.value = {
    width: `${width}px`,
    left: `${Math.round(left)}px`,
    top: `${Math.round(top)}px`,
  };
}

watch(
  () => [props.open, props.summary],
  async ([isOpen]) => {
    if (!isOpen) return;
    await nextTick();
    updatePosition();
  },
  { immediate: true },
);

onMounted(() => {
  if (typeof window !== "undefined") {
    window.addEventListener("resize", updatePosition);
  }
});

onBeforeUnmount(() => {
  if (typeof window !== "undefined") {
    window.removeEventListener("resize", updatePosition);
  }
});
</script>

<template>
  <Teleport to="body">
    <div
      v-if="open"
      ref="popoverEl"
      class="usage-popover"
      :style="positionStyle"
      role="dialog"
      aria-label="上下文与会话用量详情"
      data-testid="chat-usage-popover"
      @click.stop>
      <!-- Upper section: Current Context Window -->
      <section class="usage-section" data-testid="usage-context-section">
        <header class="usage-section-header">
          <div class="usage-title-group">
            <h4 class="usage-section-title">上下文容量</h4>
            <span
              class="usage-status-pill"
              :class="`is-${assessment.tone}`"
              data-testid="usage-status-pill">
              {{ assessment.statusLabel }}
            </span>
          </div>
          <span
            class="usage-metric-text"
            :title="
              ctx.usedTokens !== null
                ? `当前已用 ${formatExactTokens(ctx.usedTokens)} tokens`
                : undefined
            "
            data-testid="usage-context-headline">
            {{ contextHeadline }}
            <span
              v-if="ctx.usedSource === 'estimated' && ctx.usedTokens !== null"
              class="usage-inline-tag">
              估算
            </span>
          </span>
        </header>

        <div
          v-if="showContextBar"
          class="usage-context-bar"
          :class="`is-${assessment.tone}`"
          data-testid="usage-context-bar">
          <div class="usage-context-segments">
            <span
              v-for="seg in contextBarSegments"
              :key="seg.key"
              class="usage-context-segment"
              :style="{ width: `${seg.widthPct}%`, opacity: seg.opacity }"
              :title="`${seg.label}：${formatExactTokens(seg.tokens)} tokens`" />
          </div>
          <span
            v-if="exceededLimitTickPct !== null"
            class="usage-limit-tick"
            :style="{ left: `${exceededLimitTickPct}%` }"
            data-testid="usage-limit-tick"
            :title="`模型配置上限 ${formatCompactTokens(ctx.windowTokens, { trimTrailingZero: true })}`" />
        </div>

        <p
          v-if="ctx.windowStatus === 'exceeded'"
          class="usage-callout is-warning"
          data-testid="usage-exceeded-notice">
          当前输入已超过模型配置上限（{{
            formatCompactTokens(ctx.windowTokens, { trimTrailingZero: true })
          }}），模型可能已自动扩容或配置值偏小。
        </p>

        <p
          v-else-if="ctx.windowStatus === 'ignored'"
          class="usage-callout is-neutral"
          data-testid="usage-ignored-notice">
          {{ describeWindowAnomaly(ctx) }}
        </p>

        <p
          v-else-if="ctx.windowStatus === 'unconfigured'"
          class="usage-callout is-neutral"
          data-testid="usage-unconfigured-notice">
          当前模型未配置上下文窗口上限，暂不展示占用百分比。
        </p>

        <ul
          v-if="ctx.composition.length > 0"
          class="usage-composition-list"
          data-testid="usage-composition-list">
          <li
            v-for="item in ctx.composition"
            :key="item.key"
            class="usage-composition-row">
            <span class="usage-row-name">
              <span
                class="usage-dot is-context"
                :class="`is-${assessment.tone}`"
                :style="{ opacity: CONTEXT_COMPOSITION_SHADE[item.key] }" />
              <span>{{ item.label }}</span>
            </span>
            <span
              class="usage-row-value"
              :title="`${formatExactTokens(item.tokens)} tokens`">
              {{ formatCompactTokens(item.tokens) }}
              <small>{{ formatSharePercent(item.shareOfUsed) }}</small>
            </span>
          </li>
        </ul>

        <div class="usage-meta-strip">
          <span
            class="usage-compaction-pill"
            :class="{ 'is-active': summary.compactionCount > 0 }"
            data-testid="usage-compaction-count">
            已压缩 {{ summary.compactionCount }} 次
          </span>
          <span v-if="summary.compactionCount > 0" class="usage-meta-note">
            上方为压缩后当前窗口，下方含压缩前全部消耗
          </span>
        </div>

        <p
          v-if="ctx.trimmedHistoryCount > 0"
          class="usage-callout is-warning"
          data-testid="usage-trimmed-notice">
          本次请求因窗口预算自动裁剪了 {{ ctx.trimmedHistoryCount }} 条历史消息。
        </p>
      </section>

      <hr class="usage-divider" />

      <!-- Lower section: Cumulative Session Consumption -->
      <section class="usage-section" data-testid="usage-cumulative-section">
        <header class="usage-section-header">
          <div class="usage-title-group">
            <h4 class="usage-section-title">本会话累计消耗</h4>
            <span
              v-if="provenanceLabel"
              class="usage-inline-tag"
              title="部分或全部调用由本地启发式估算或上游未完整上报">
              {{ provenanceLabel }}
            </span>
          </div>
          <span
            v-if="tokens.cacheHitRate !== null"
            class="usage-cache-pill"
            data-testid="usage-cache-hit-rate">
            缓存命中 {{ formatSharePercent(tokens.cacheHitRate) }}
          </span>
        </header>

        <p
          v-if="summary.callCount === 0"
          class="usage-empty-hint"
          data-testid="usage-empty-hint">
          发送第一条消息后展示会话消耗与预估花费
        </p>

        <p
          v-else-if="tokens.totalTokens === null"
          class="usage-empty-hint"
          data-testid="usage-unavailable-hint">
          上游未回报 Token 用量
        </p>

        <template v-else>
          <div class="usage-totals-hero">
            <div class="usage-total-tokens">
              <strong
                :title="`${formatExactTokens(tokens.totalTokens)} tokens`"
                data-testid="usage-total-tokens">
                {{ formatCompactTokens(tokens.totalTokens) }}
              </strong>
              <span>tokens</span>
            </div>

            <div v-if="hasCost" class="usage-total-cost" data-testid="usage-total-cost">
              <span v-if="isIncludedOnly" class="usage-included-pill">套餐内含</span>
              <template v-else>
                <span
                  v-for="total in cost!.totals"
                  :key="total.currency"
                  class="usage-cost-line">
                  <template v-if="total.status === 'included'">套餐内含</template>
                  <template v-else>
                    {{ isApproximateCost ? "约 " : ""
                    }}{{ formatCurrencyAmount(total.currency, total.amount) }}
                  </template>
                </span>
              </template>
            </div>
          </div>

          <div
            v-if="tokens.rows.length > 0"
            class="usage-token-bar"
            data-testid="usage-token-bar">
            <span
              v-for="row in tokens.rows"
              :key="row.key"
              class="usage-token-segment"
              :style="{
                width: `${Math.max(1.5, row.shareOfTotal * 100)}%`,
                backgroundColor: TOKEN_CATEGORY_COLOR_VAR[row.key],
              }"
              :title="`${row.label}：${formatExactTokens(row.tokens)} tokens (${formatSharePercent(row.shareOfTotal)})`" />
          </div>

          <table
            v-if="tokens.rows.length > 0"
            class="usage-breakdown-table"
            data-testid="usage-breakdown-table">
            <thead>
              <tr>
                <th>类型</th>
                <th class="is-num">Token</th>
                <th class="is-num">占比</th>
                <th v-if="hasCost" class="is-num" data-testid="usage-cost-col-header">
                  预估花费
                </th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in tokens.rows" :key="row.key" :data-token-row="row.key">
                <td>
                  <span class="usage-row-name">
                    <span
                      class="usage-dot"
                      :style="{ backgroundColor: TOKEN_CATEGORY_COLOR_VAR[row.key] }" />
                    <span>{{ row.label }}</span>
                  </span>
                </td>
                <td class="is-num" :title="`${formatExactTokens(row.tokens)} tokens`">
                  {{ formatCompactTokens(row.tokens) }}
                </td>
                <td class="is-num">{{ formatSharePercent(row.shareOfTotal) }}</td>
                <td v-if="hasCost" class="is-num usage-cost-cell">
                  {{ formatRowCost(row) }}
                </td>
              </tr>
            </tbody>
          </table>
        </template>
      </section>

      <footer class="usage-footer" data-testid="usage-footer">
        <span>
          共 {{ summary.callCount }} 次调用
          <template v-if="summary.distinctModelCount > 1">
            · {{ summary.distinctModelCount }} 个模型
          </template>
        </span>
        <span v-if="streaming" class="usage-footer-note"> 回复进行中，随步骤更新 </span>
        <span v-else-if="loading" class="usage-footer-note">同步中…</span>
        <span
          v-else-if="summary.callCount > 0 && !hasCost"
          class="usage-footer-note"
          data-testid="usage-unpriced-note">
          当前模型未配置报价
        </span>
        <span v-else-if="cost && cost.unpricedCallCount > 0" class="usage-footer-note">
          含 {{ cost.unpricedCallCount }} 次未定价调用
        </span>
        <button type="button" class="sr-only" @click="emit('close')">关闭用量浮层</button>
      </footer>
    </div>
  </Teleport>
</template>

<style scoped>
.usage-popover {
  position: fixed;
  z-index: 80;
  max-height: min(520px, calc(100vh - 32px));
  overflow-y: auto;
  padding: 13px 14px 11px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--surface);
  box-shadow: var(--shadow-popover);
  color: var(--text-primary);
  font-size: 12.5px;
  font-variant-numeric: tabular-nums;
}

.usage-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.usage-section-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.usage-title-group {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.usage-section-title {
  margin: 0;
  font-size: 12.5px;
  font-weight: 650;
  color: var(--text-primary);
}

.usage-status-pill {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
}

.usage-status-pill.is-ok {
  color: var(--status-success-fg);
  background: var(--status-success-bg);
}

.usage-status-pill.is-warning,
.usage-status-pill.is-exceeded {
  color: var(--status-warning-fg);
  background: var(--status-warning-bg);
}

.usage-status-pill.is-danger,
.usage-status-pill.is-critical {
  color: var(--status-danger-fg);
  background: var(--status-danger-bg);
}

.usage-status-pill.is-unknown {
  color: var(--status-neutral-fg);
  background: var(--status-neutral-bg);
}

.usage-metric-text {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
  white-space: nowrap;
}

.usage-inline-tag {
  display: inline-flex;
  align-items: center;
  padding: 0 5px;
  border-radius: 4px;
  font-size: 10.5px;
  font-weight: 600;
  color: var(--status-neutral-fg);
  background: var(--status-neutral-bg);
}

.usage-context-bar {
  position: relative;
  height: 7px;
  border-radius: 999px;
  background: var(--track-bg);
  overflow: visible;
}

.usage-context-segments {
  display: flex;
  width: 100%;
  height: 100%;
  border-radius: 999px;
  overflow: hidden;
  gap: 1px;
}

.usage-context-segment {
  height: 100%;
  background: var(--brand-accent);
  transition: width 0.2s ease;
}

.usage-context-bar.is-ok .usage-context-segment {
  background: var(--status-success);
}

.usage-context-bar.is-warning .usage-context-segment,
.usage-context-bar.is-exceeded .usage-context-segment {
  background: var(--status-warning);
}

.usage-context-bar.is-danger .usage-context-segment,
.usage-context-bar.is-critical .usage-context-segment {
  background: var(--status-danger);
}

.usage-context-bar.is-unknown .usage-context-segment {
  background: var(--status-neutral);
}

.usage-limit-tick {
  position: absolute;
  top: -3px;
  bottom: -3px;
  width: 2px;
  transform: translateX(-50%);
  border-radius: 1px;
  background: var(--text-primary);
  box-shadow: 0 0 0 1px var(--surface);
}

.usage-callout {
  margin: 0;
  padding: 6px 8px;
  border-radius: var(--radius-sm);
  font-size: 11.5px;
  line-height: 1.45;
}

.usage-callout.is-warning {
  color: var(--status-warning-fg);
  background: var(--status-warning-bg);
  border: 1px solid var(--status-warning-border);
}

.usage-callout.is-neutral {
  color: var(--status-neutral-fg);
  background: var(--status-neutral-bg);
  border: 1px solid var(--status-neutral-border);
}

.usage-composition-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.usage-composition-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  color: var(--text-secondary);
}

.usage-row-name {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.usage-dot {
  flex: 0 0 auto;
  width: 7px;
  height: 7px;
  border-radius: 50%;
}

.usage-dot.is-context {
  background: var(--brand-accent);
}

.usage-dot.is-context.is-ok {
  background: var(--status-success);
}

.usage-dot.is-context.is-warning,
.usage-dot.is-context.is-exceeded {
  background: var(--status-warning);
}

.usage-dot.is-context.is-danger,
.usage-dot.is-context.is-critical {
  background: var(--status-danger);
}

.usage-dot.is-context.is-unknown {
  background: var(--status-neutral);
}

.usage-row-value {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
  color: var(--text-primary);
  font-weight: 500;
}

.usage-row-value small {
  min-width: 38px;
  text-align: right;
  font-size: 11.5px;
  color: var(--text-muted);
}

.usage-meta-strip {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.usage-compaction-pill {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  color: var(--status-neutral-fg);
  background: var(--status-neutral-bg);
}

.usage-compaction-pill.is-active {
  color: var(--aux-indigo-fg);
  background: var(--aux-indigo-bg);
}

.usage-meta-note {
  font-size: 11px;
  color: var(--text-muted);
}

.usage-divider {
  border: 0;
  border-top: 1px solid var(--border-subtle);
  margin: 10px 0;
}

.usage-cache-pill {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  color: var(--aux-green-fg);
  background: var(--aux-green-bg);
}

.usage-empty-hint {
  margin: 2px 0;
  font-size: 12px;
  color: var(--text-muted);
}

.usage-totals-hero {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
}

.usage-total-tokens {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
}

.usage-total-tokens strong {
  font-size: 18px;
  font-weight: 700;
  color: var(--text-primary);
  line-height: 1.2;
}

.usage-total-tokens span {
  font-size: 11.5px;
  color: var(--text-muted);
}

.usage-total-cost {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 1px;
}

.usage-cost-line {
  font-size: 13.5px;
  font-weight: 650;
  color: var(--text-primary);
}

.usage-included-pill {
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  color: var(--status-info-fg);
  background: var(--status-info-bg);
}

.usage-token-bar {
  display: flex;
  height: 7px;
  border-radius: 999px;
  background: var(--track-bg);
  overflow: hidden;
  gap: 1px;
}

.usage-token-segment {
  height: 100%;
  transition: width 0.2s ease;
}

.usage-breakdown-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}

.usage-breakdown-table th {
  padding: 3px 0 4px;
  font-size: 11px;
  font-weight: 500;
  color: var(--text-muted);
  text-align: left;
  border-bottom: 1px solid var(--border-faint);
}

.usage-breakdown-table td {
  padding: 4px 0;
  color: var(--text-secondary);
}

.usage-breakdown-table .is-num {
  text-align: right;
  white-space: nowrap;
  padding-left: 8px;
}

.usage-cost-cell {
  color: var(--text-primary);
  font-weight: 500;
}

.usage-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 10px;
  padding-top: 8px;
  border-top: 1px solid var(--border-faint);
  font-size: 11px;
  color: var(--text-muted);
}

.usage-footer-note {
  text-align: right;
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}
</style>
