<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  watch,
} from "vue";
import {
  ActionButton,
  AppIcon,
  ChevronIcon,
  CollapsiblePanel,
  ProviderMark,
  resolveAccountDisplay,
} from "@astra-conductor/shared-ui";
import type {
  AnalyticsEntry,
  PublicAccount,
  PublicProviderDescriptor,
  PublicUsage,
  ResetCreditRedemption,
  UsageQuotaGroup,
} from "../models";
import {
  accountPresentation,
  groupLabel,
  isLegacyPlan,
  isMissingPlan,
  isUnrecognizedPlan,
  planTagLabel,
  remainingTone,
  shortTimeLabel,
} from "../presentation";
import PlanDetailPopover from "./PlanDetailPopover.vue";
import QuotaMeter from "./QuotaMeter.vue";
import {
  balanceDetail,
  ordinaryDetail,
  resetDetail,
  resetConfirmation,
  type DetailRow,
  type UsageDetail,
} from "../usage-credits";

const props = defineProps<{
  account: PublicAccount;
  usage: PublicUsage | null;
  analyticsEntry?: AnalyticsEntry | null;
  busy: boolean;
  providers?: readonly PublicProviderDescriptor[];
}>();
const emit = defineEmits<{
  refresh: [];
  toggle: [];
  redeem: [redemption: ResetCreditRedemption];
  reauthorize: [];
  "open-analytics": [trigger: HTMLButtonElement | null];
}>();

const collapsed = reactive(new Set<string>());
const autoCollapseSettled = ref(false);
const card = ref<HTMLElement>();
const dialog = ref<HTMLDialogElement>();
const selected = ref<string | null>(null);
let trigger: HTMLButtonElement | null = null;

// 管理登录到期状态与边界校准定时器（第 6.1 节）
const nowMs = ref(Date.now());
let expiryTimer: ReturnType<typeof setTimeout> | null = null;

function recalibrateExpiry(): void {
  nowMs.value = Date.now();
  if (expiryTimer) {
    clearTimeout(expiryTimer);
    expiryTimer = null;
  }
  const boundaries = [props.account.tokenExpiryWarningAt, props.account.tokenExpiresAt]
    .map(raw => (raw ? Date.parse(raw) : NaN))
    .filter(ts => Number.isFinite(ts) && ts > nowMs.value);
  if (boundaries.length === 0) return;
  const nextTs = Math.min(...boundaries);
  const delay = Math.min(2_147_483_647, Math.max(50, nextTs - nowMs.value + 50));
  expiryTimer = setTimeout(recalibrateExpiry, delay);
}

const loginExpiryStatus = computed<"none" | "warning" | "expired">(() => {
  const expiresRaw = props.account.tokenExpiresAt;
  if (!expiresRaw) return "none";
  const expiresAt = Date.parse(expiresRaw);
  if (!Number.isFinite(expiresAt)) return "none";
  if (nowMs.value >= expiresAt) return "expired";
  const warningRaw = props.account.tokenExpiryWarningAt;
  if (warningRaw) {
    const warningAt = Date.parse(warningRaw);
    if (Number.isFinite(warningAt) && nowMs.value >= warningAt) return "warning";
  }
  return "none";
});

const loginExpiresLabel = computed(() =>
  props.account.tokenExpiresAt ? shortTimeLabel(props.account.tokenExpiresAt) : null,
);

const analyticsDisabledReason = computed(() =>
  props.analyticsEntry?.availability.state === "disabled"
    ? props.analyticsEntry.availability.reason
    : undefined,
);

watch(
  () => [props.account.tokenExpiresAt, props.account.tokenExpiryWarningAt],
  () => recalibrateExpiry(),
  { immediate: true },
);

onMounted(() => {
  if (typeof window !== "undefined") {
    window.addEventListener("focus", recalibrateExpiry);
  }
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", recalibrateExpiry);
  }
});

// 首次收到用量时只展开第一组，后续刷新保留用户选择。
watch(
  () => props.usage,
  usage => {
    if (autoCollapseSettled.value || !usage) return;
    autoCollapseSettled.value = true;
    for (const group of usage.groups.slice(1)) collapsed.add(group.key);
  },
  { immediate: true },
);
const presentation = computed(() => accountPresentation(props.account, props.providers));
const accountSubtitle = computed(() => {
  const display = resolveAccountDisplay(props.account, false);
  return display.secondary
    ? `${display.primary} · ${display.secondary}`
    : display.primary;
});
const cardTone = computed(() =>
  remainingTone(props.usage?.overallRemainingPercentage ?? null),
);
// 档位缺失（有窗口但上游停报等级）时以"无档位"占位展示，避免标签无声消失。
const planMissing = computed(() => isMissingPlan(props.usage));
const planName = computed(
  () => planTagLabel(props.usage) ?? (planMissing.value ? "无档位" : null),
);
const planUnrecognized = computed(() => isUnrecognizedPlan(props.usage));
// 未识别与缺失同属"目录未命中、倍率按默认档估算"，共用虚线问号提示。
const planUnmatched = computed(() => planUnrecognized.value || planMissing.value);
const planLegacy = computed(() => isLegacyPlan(props.usage));
const sections = computed(() => {
  const { resetCredits, extraCredits, extras } = props.usage ?? {};
  const credits: UsageDetail[] = [];
  if (resetCredits) credits.push(resetDetail(resetCredits));
  if (extraCredits) credits.push(balanceDetail(extraCredits));
  return [
    { key: "credits", rows: credits },
    { key: "information", rows: (extras ?? []).map(ordinaryDetail) },
  ].filter(section => section.rows.length);
});
const detail = computed(() =>
  sections.value
    .flatMap(section => section.rows)
    .find(item => item.key === selected.value),
);
// 已连接但订阅不含任何可展示的额度窗口（如 Kimi Code 的 Free / Go）。
const hasQuotas = computed(() =>
  Boolean(props.usage?.groups.some(group => group.quotas.length > 0)),
);
const fetchedAt = computed(() =>
  props.usage ? shortTimeLabel(props.usage.fetchedAt) : null,
);

function groupRemainingPercentage(group: UsageQuotaGroup): number | null {
  const percentages = group.quotas.flatMap(quota => {
    if (quota.unlimited) return [100];
    return quota.remainingPercentage === null ? [] : [quota.remainingPercentage];
  });
  return percentages.length ? Math.min(...percentages) : null;
}

function groupRemainingLabel(group: UsageQuotaGroup): string {
  const percentage = groupRemainingPercentage(group);
  return percentage === null ? "未提供" : `${percentage.toFixed(0)}%`;
}

function toggleGroup(key: string): void {
  if (collapsed.has(key)) collapsed.delete(key);
  else collapsed.add(key);
}

/*
 * 档位标签 popover：明细内容与请求在 PlanDetailPopover 内闭环（加载遮罩 +
 * 单 v-if 切换），卡片只持开合状态。卡片 overflow: hidden 会剪裁浮层，
 * 故经 Teleport 渲染到 body。
 */
const planPopoverOpen = ref(false);
const planTagButton = ref<HTMLButtonElement | null>(null);

function togglePlanPopover(): void {
  planPopoverOpen.value = !planPopoverOpen.value;
}

function openDetail(key: string, event: MouseEvent) {
  trigger = event.currentTarget as HTMLButtonElement;
  selected.value = key;
  void nextTick(() => dialog.value?.showModal?.());
}

function closeDetail() {
  dialog.value?.close?.();
  selected.value = null;
  const target = trigger;
  trigger = null;
  void nextTick(() =>
    (target?.isConnected ? target : card.value)?.focus({ preventScroll: true }),
  );
}

function openAnalytics(event: MouseEvent): void {
  if (!props.analyticsEntry || props.analyticsEntry.availability.state === "disabled") {
    return;
  }
  emit("open-analytics", event.currentTarget as HTMLButtonElement | null);
}

watch(detail, current => {
  if (selected.value && !current) closeDetail();
});
watch(
  () => props.account.id,
  () => {
    if (selected.value) closeDetail();
  },
);
onBeforeUnmount(() => {
  if (expiryTimer) clearTimeout(expiryTimer);
  if (typeof window !== "undefined") {
    window.removeEventListener("focus", recalibrateExpiry);
  }
  if (typeof document !== "undefined") {
    document.removeEventListener("visibilitychange", recalibrateExpiry);
  }
  if (!selected.value) return;
  const list = card.value?.closest<HTMLElement>(".usage-page");
  void nextTick(() => list?.focus({ preventScroll: true }));
});

function redeem(row: DetailRow) {
  const request = row.redemption;
  if (
    !request ||
    row.disabled ||
    props.busy ||
    !props.account.enabled ||
    !props.usage?.resetCredits?.canRedeem
  )
    return;
  const prompt = resetConfirmation(props.usage.resetCredits, row, request);
  // eslint-disable-next-line no-alert -- 兑换会消耗一次机会，沿用原有同步确认。
  if (!window.confirm(prompt)) return;
  closeDetail();
  emit("redeem", request);
}
</script>

<template>
  <article
    ref="card"
    tabindex="-1"
    class="quota-card"
    :class="[`card-tone-${cardTone}`, { 'is-disabled': !account.enabled }]">
    <header class="quota-card-head">
      <ProviderMark :name="presentation.name" :icon="presentation.icon" />
      <div class="provider-identity">
        <div class="provider-title">
          <h2 :title="presentation.name">{{ presentation.name }}</h2>
          <button
            v-if="planName"
            ref="planTagButton"
            type="button"
            class="plan-tag"
            :class="{ 'is-unrecognized': planUnmatched }"
            :aria-expanded="planPopoverOpen"
            aria-haspopup="dialog"
            :title="
              planUnrecognized
                ? '未识别的订阅档位：展示为上游原文，聚合评分按默认倍率估算'
                : planMissing
                  ? '上游未返回会员等级：聚合评分按默认倍率估算'
                  : '查看订阅档位解析明细'
            "
            @click="togglePlanPopover">
            {{ planName }}<span v-if="planUnmatched" class="plan-tag-mark">?</span>
          </button>
          <span
            v-if="planLegacy"
            class="plan-tag plan-tag-legacy"
            title="旧版套餐：供应商改版后仍可使用的存量档位">
            旧版
          </span>
        </div>
        <p :title="accountSubtitle">{{ accountSubtitle }}</p>
      </div>
      <label class="switch-field" :title="account.enabled ? '停用此账号' : '启用此账号'">
        <input
          type="checkbox"
          :checked="account.enabled"
          :disabled="busy"
          @change="$emit('toggle')" />
        <span class="switch" aria-hidden="true" />
        <span class="switch-label">{{ account.enabled ? "已启用" : "已停用" }}</span>
      </label>
    </header>

    <Teleport to="body">
      <PlanDetailPopover
        v-if="planPopoverOpen"
        :account="account"
        :usage="usage"
        :anchor-el="planTagButton"
        @close="planPopoverOpen = false" />
    </Teleport>

    <div v-if="usage" class="quota-card-body">
      <p v-if="!hasQuotas" class="empty-quota">当前订阅暂无套餐配额</p>
      <section v-for="group in usage.groups" :key="group.key" class="quota-group">
        <CollapsiblePanel
          v-if="groupLabel(group)"
          variant="plain"
          :open="!collapsed.has(group.key)">
          <template #header="{ open, panelId }">
            <button
              class="group-toggle"
              type="button"
              :aria-expanded="open"
              :aria-controls="panelId"
              @click="toggleGroup(group.key)">
              <ChevronIcon :collapsed="!open" />
              <span class="group-title">{{ groupLabel(group) }}</span>
              <span
                v-if="!open"
                class="group-summary"
                :class="`text-${remainingTone(groupRemainingPercentage(group))}`">
                {{ groupRemainingLabel(group) }}
              </span>
            </button>
          </template>
          <div class="quota-list">
            <QuotaMeter v-for="quota in group.quotas" :key="quota.key" :quota="quota" />
          </div>
        </CollapsiblePanel>
        <div v-else class="quota-list">
          <QuotaMeter v-for="quota in group.quotas" :key="quota.key" :quota="quota" />
        </div>
      </section>

      <div
        v-for="section in sections"
        :key="section.key"
        class="extra-list"
        :class="'extra-list--' + section.key">
        <button
          v-for="item in section.rows"
          :key="item.key"
          class="extra-button"
          type="button"
          aria-haspopup="dialog"
          @click="openDetail(item.key, $event)">
          <AppIcon :name="item.icon" :size="14" />
          <span class="extra-label"
            >{{ item.label }} <span class="extra-value">{{ item.summary }}</span></span
          >
          <span class="extra-detail inline-icon-label">
            查看详情 <AppIcon name="chevron-right" :size="13" />
          </span>
        </button>
      </div>

      <div v-if="analyticsEntry" class="extra-list extra-list--analytics">
        <button
          class="extra-button"
          type="button"
          data-action="open-analytics"
          aria-haspopup="dialog"
          :disabled="analyticsEntry.availability.state === 'disabled'"
          :title="analyticsDisabledReason ?? '查看历史用量图表'"
          @click="openAnalytics($event)">
          <AppIcon name="usage" :size="14" />
          <span class="extra-label">
            用量详情
            <span v-if="analyticsDisabledReason" class="extra-value">
              · {{ analyticsDisabledReason }}
            </span>
          </span>
          <span class="extra-detail inline-icon-label">
            查看图表 <AppIcon name="chevron-right" :size="13" />
          </span>
        </button>
      </div>
    </div>
    <template v-else>
      <p class="empty-usage">尚无用量数据</p>
      <div
        v-if="analyticsEntry"
        class="extra-list extra-list--analytics"
        style="margin: 0 16px 4px">
        <button
          class="extra-button"
          type="button"
          data-action="open-analytics"
          aria-haspopup="dialog"
          :disabled="analyticsEntry.availability.state === 'disabled'"
          :title="analyticsDisabledReason ?? '查看历史用量图表'"
          @click="openAnalytics($event)">
          <AppIcon name="usage" :size="14" />
          <span class="extra-label">
            用量详情
            <span v-if="analyticsDisabledReason" class="extra-value">
              · {{ analyticsDisabledReason }}
            </span>
          </span>
          <span class="extra-detail inline-icon-label">
            查看图表 <AppIcon name="chevron-right" :size="13" />
          </span>
        </button>
      </div>
    </template>

    <div
      v-if="loginExpiryStatus !== 'none'"
      class="auth-expiry-banner"
      :class="`is-${loginExpiryStatus}`"
      role="status"
      data-role="login-expiry-banner">
      <span class="auth-expiry-copy">
        <AppIcon name="info" :size="14" />
        <span v-if="loginExpiryStatus === 'expired'">
          登录已过期，需重新授权{{ loginExpiresLabel ? `（${loginExpiresLabel}）` : "" }}
        </span>
        <span v-else>
          登录临近到期{{ loginExpiresLabel ? `（${loginExpiresLabel}）` : "" }}
        </span>
      </span>
      <ActionButton
        variant="outline"
        size="sm"
        data-action="card-reauthorize"
        :disabled="busy"
        @click="$emit('reauthorize')">
        重新授权
      </ActionButton>
    </div>

    <p v-if="!account.enabled" class="disabled-note">
      <AppIcon name="info" :size="14" /> 停用后不再自动刷新和通知
    </p>
    <footer class="quota-card-foot">
      <span v-if="fetchedAt">更新于 {{ fetchedAt }}</span>
      <span v-else>刷新后展示套餐与额度</span>
      <ActionButton
        variant="ghost"
        size="sm"
        icon="refresh"
        :icon-size="13"
        :disabled="busy || !account.enabled || loginExpiryStatus === 'expired'"
        :title="loginExpiryStatus === 'expired' ? '登录已过期，请先重新授权' : undefined"
        @click="$emit('refresh')">
        刷新
      </ActionButton>
    </footer>

    <dialog
      v-if="detail"
      ref="dialog"
      class="usage-dialog"
      :aria-label="detail.label + '详情'"
      @cancel.prevent="closeDetail"
      @click.self="closeDetail">
      <section class="detail-modal">
        <header>
          <div>
            <h2 class="inline-icon-label">
              <AppIcon :name="detail.icon" :size="18" />{{ detail.label }}
            </h2>
            <p>{{ presentation.name }}</p>
          </div>
          <button
            class="icon-button"
            type="button"
            aria-label="关闭"
            @click="closeDetail">
            <AppIcon name="close" :size="16" />
          </button>
        </header>
        <div class="credit-summary">
          <span>{{ detail.caption }}</span
          ><strong>{{ detail.summary }}</strong>
        </div>
        <ul v-if="detail.rows.length" class="credit-items">
          <li v-for="row in detail.rows" :key="row.key">
            <div class="credit-item-details">
              <span>{{ row.name }}</span>
              <strong v-if="row.value">{{ row.value }}</strong>
              <strong v-if="row.expiry">{{ row.expiry }}</strong>
            </div>
            <ActionButton
              v-if="row.redemption"
              class="credit-redeem-action"
              variant="accent"
              size="sm"
              :disabled="busy || !account.enabled || row.disabled"
              @click="redeem(row)">
              使用
            </ActionButton>
          </li>
        </ul>
        <p v-if="detail.note" class="detail-note">{{ detail.note }}</p>
        <footer>
          <ActionButton variant="outline" @click="closeDetail">关闭</ActionButton>
          <a
            v-if="presentation.websiteUrl"
            class="primary-action"
            :href="presentation.websiteUrl"
            target="_blank"
            rel="noreferrer"
            >前往官网</a
          >
        </footer>
      </section>
    </dialog>
  </article>
</template>
