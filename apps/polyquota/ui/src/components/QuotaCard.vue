<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import {
  ActionButton,
  AppIcon,
  ChevronIcon,
  CollapsiblePanel,
  ProviderMark,
  resolveAccountDisplay,
} from "@astra-conductor/shared-ui";
import type {
  PublicAccount,
  PublicProviderDescriptor,
  PublicUsage,
  ResetCreditRedemption,
  UsageExtra,
  UsageQuotaGroup,
} from "../models";
import {
  accountPresentation,
  extraItemLabel,
  extraLabel,
  groupLabel,
  isLegacyPlan,
  isMissingPlan,
  isUnrecognizedPlan,
  planTagLabel,
  remainingTone,
  resetCreditTypeLabel,
  shortTimeLabel,
} from "../presentation";
import PlanDetailPopover from "./PlanDetailPopover.vue";
import QuotaMeter from "./QuotaMeter.vue";
import "@astra-conductor/shared-ui/styles/patterns/dialog";

const props = defineProps<{
  account: PublicAccount;
  usage: PublicUsage | null;
  busy: boolean;
  providers?: readonly PublicProviderDescriptor[];
}>();
const emit = defineEmits<{
  refresh: [];
  toggle: [];
  redeem: [redemption: ResetCreditRedemption];
}>();

const collapsed = reactive(new Set<string>());
const autoCollapseSettled = ref(false);
const selectedExtra = ref<UsageExtra | null>(null);
const showResetCredits = ref(false);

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
const resetCredits = computed(() => props.usage?.resetCredits ?? null);
const resetCreditsCount = computed(() => {
  const credits = resetCredits.value;
  if (!credits) return null;
  return credits.kind === "itemized"
    ? credits.items.length
    : credits.totals.reduce((sum, total) => sum + total.total, 0);
});
const hasExtras = computed(() =>
  Boolean(resetCredits.value || props.usage?.extras.length),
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

/** 分体消耗：带对应重置卡 id；兑换协议会重新校验列表。 */
function useResetCreditItem(item: { id: string; type: string }): void {
  const label = resetCreditTypeLabel(item.type);
  // eslint-disable-next-line no-alert -- 保留同步确认，待迁移到应用内确认框。
  if (!window.confirm(`确定使用这张${label}吗？该操作会立即消耗一次重置机会。`)) return;
  showResetCredits.value = false;
  emit("redeem", { kind: "item", itemId: item.id });
}

/** 聚合消耗：按类型消耗，由服务端在该类型的计数中挑选；单桶不标注类型。 */
function useAggregateResetCredit(type: string | null): void {
  const label = type ? resetCreditTypeLabel(type) : "重置额度";
  // eslint-disable-next-line no-alert -- 保留同步确认，待迁移到应用内确认框。
  if (!window.confirm(`确定使用一次${label}吗？该操作会立即消耗一次重置机会。`)) return;
  showResetCredits.value = false;
  emit("redeem", type ? { kind: "aggregate", type } : { kind: "aggregate" });
}
</script>

<template>
  <article
    class="quota-card"
    :class="[`card-tone-${cardTone}`, { 'is-disabled': !account.enabled }]">
    <header class="quota-card-head">
      <ProviderMark :name="presentation.name" :icon="presentation.icon" />
      <div class="provider-identity">
        <div class="provider-title">
          <h2 :title="presentation.name">{{ presentation.name }}</h2>
          <button
            v-if="planName"
            type="button"
            ref="planTagButton"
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
      <p v-if="!hasQuotas" class="empty-quota">当前订阅暂无额度信息</p>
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

      <div v-if="hasExtras" class="extra-list">
        <button
          v-if="resetCredits"
          class="extra-button"
          type="button"
          @click="showResetCredits = true">
          <span class="inline-icon-label">
            <AppIcon name="rotate-ccw" :size="13" /> 重置额度
            <strong class="extra-value">{{ resetCreditsCount }}</strong>
          </span>
          <span class="extra-detail inline-icon-label">
            查看详情 <AppIcon name="chevron-right" :size="13" />
          </span>
        </button>
        <button
          v-for="extra in usage.extras"
          :key="extra.key"
          class="extra-button"
          type="button"
          @click="selectedExtra = extra">
          <span class="inline-icon-label">
            <AppIcon name="sparkles" :size="13" /> {{ extraLabel(extra) }}
            <strong class="extra-value">{{ extra.value }}</strong>
          </span>
          <span class="extra-detail inline-icon-label">
            查看详情 <AppIcon name="chevron-right" :size="13" />
          </span>
        </button>
      </div>
    </div>
    <p v-else class="empty-usage">尚无用量数据</p>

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
        :disabled="busy || !account.enabled"
        @click="$emit('refresh')">
        刷新
      </ActionButton>
    </footer>

    <div v-if="selectedExtra" class="modal-backdrop" @click.self="selectedExtra = null">
      <section
        class="detail-modal"
        role="dialog"
        aria-modal="true"
        aria-label="附加信息详情">
        <header>
          <div>
            <h2>{{ extraLabel(selectedExtra) }}</h2>
            <p>{{ presentation.name }}</p>
          </div>
          <button
            class="icon-button"
            type="button"
            aria-label="关闭"
            @click="selectedExtra = null">
            <AppIcon name="close" :size="16" />
          </button>
        </header>
        <div class="credit-summary">
          <span>当前值</span><strong>{{ selectedExtra.value }}</strong>
        </div>
        <ul v-if="selectedExtra.items?.length" class="credit-items">
          <li v-for="item in selectedExtra.items" :key="item.key">
            <div class="credit-item-details">
              <span>{{ extraItemLabel(item.kind) }}</span>
              <strong>{{
                item.expiresAt ? `有效期至 ${shortTimeLabel(item.expiresAt)}` : ""
              }}</strong>
            </div>
          </li>
        </ul>
        <footer>
          <ActionButton variant="outline" @click="selectedExtra = null"
            >关闭</ActionButton
          >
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
    </div>

    <div
      v-if="showResetCredits && resetCredits"
      class="modal-backdrop"
      @click.self="showResetCredits = false">
      <section
        class="detail-modal"
        role="dialog"
        aria-modal="true"
        aria-label="重置额度详情">
        <header>
          <div>
            <h2>重置额度</h2>
            <p>{{ presentation.name }}</p>
          </div>
          <button
            class="icon-button"
            type="button"
            aria-label="关闭"
            @click="showResetCredits = false">
            <AppIcon name="close" :size="16" />
          </button>
        </header>
        <div class="credit-summary">
          <span>当前可用次数</span><strong>{{ resetCreditsCount }}</strong>
        </div>
        <ul
          v-if="resetCredits.kind === 'itemized' && resetCredits.items.length"
          class="credit-items">
          <li v-for="item in resetCredits.items" :key="item.id">
            <div class="credit-item-details">
              <span>{{ resetCreditTypeLabel(item.type) }}</span>
              <strong>{{
                item.expiresAt ? `有效期至 ${shortTimeLabel(item.expiresAt)}` : ""
              }}</strong>
            </div>
            <ActionButton
              class="credit-redeem-action"
              variant="accent"
              size="sm"
              :disabled="busy || !account.enabled"
              @click="useResetCreditItem(item)">
              使用
            </ActionButton>
          </li>
        </ul>
        <ul
          v-else-if="resetCredits.kind === 'aggregate' && resetCredits.totals.length"
          class="credit-items">
          <li v-for="total in resetCredits.totals" :key="total.type">
            <div class="credit-item-details">
              <span>{{
                resetCredits.totals.length === 1
                  ? "可用次数"
                  : resetCreditTypeLabel(total.type)
              }}</span>
              <strong>{{ total.total }} 次</strong>
            </div>
            <ActionButton
              class="credit-redeem-action"
              variant="accent"
              size="sm"
              :disabled="busy || !account.enabled || total.total <= 0"
              @click="
                useAggregateResetCredit(
                  resetCredits.totals.length === 1 ? null : total.type,
                )
              ">
              使用
            </ActionButton>
          </li>
        </ul>
        <p v-else class="detail-note">当前没有可用的重置额度。</p>
        <p class="detail-note">使用后会重新读取供应商用量，剩余次数以上游为准。</p>
        <footer>
          <ActionButton variant="outline" @click="showResetCredits = false"
            >关闭</ActionButton
          >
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
    </div>
  </article>
</template>
