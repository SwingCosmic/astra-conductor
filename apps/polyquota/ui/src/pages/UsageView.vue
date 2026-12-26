<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import {
  ActionButton,
  RichSelect,
  SegmentedControl,
  TagToggleGroup,
  resolveAccountDisplay,
  type RichSelectOption,
  type SegmentOption,
  type TagOption,
} from "@astra-conductor/shared-ui";
import QuotaCard from "../components/QuotaCard.vue";
import UsageAnalyticsView from "../components/UsageAnalyticsView.vue";
import UsageScoreRings from "../components/UsageScoreRings.vue";
import type {
  AnalyticsEntry,
  PublicAccount,
  PublicCompositeRemaining,
  PublicProviderDescriptor,
  PublicUsage,
  ResetCreditRedemption,
} from "../models";
import {
  activeOfferings,
  alertCount,
  attentionCount,
  defaultUsageFilter,
  isFilterActive,
  providerFilterOptions,
  statusCounts,
  visibleAccounts,
  type UsageFilterState,
  type UsageSortOrder,
  type UsageStatusFilter,
} from "../usage-filters";

const props = defineProps<{
  accounts: PublicAccount[];
  usage: Record<string, PublicUsage | null>;
  analyticsByAccountId?: Record<string, AnalyticsEntry>;
  busy: boolean;
  providers?: readonly PublicProviderDescriptor[];
  remaining?: PublicCompositeRemaining | null;
}>();
defineEmits<{
  refresh: [account: PublicAccount];
  toggle: [account: PublicAccount];
  redeem: [account: PublicAccount, redemption: ResetCreditRedemption];
  reauthorize: [account: PublicAccount];
  "sync-snapshot": [];
  refreshAll: [];
}>();
/** 筛选状态由页面外层持有时可跨页面切换保留；未绑定时退化为本地状态。 */
const filter = defineModel<UsageFilterState>("filter", { default: defaultUsageFilter });

const ALL_PROVIDERS = "__all__";
const listSectionRef = ref<HTMLElement | null>(null);
const activeAnalyticsAccountId = ref<string | null>(null);
let savedScrollY = 0;
let analyticsTrigger: HTMLButtonElement | null = null;

const activeAnalytics = computed(() => {
  const id = activeAnalyticsAccountId.value;
  if (!id) return null;
  const account = props.accounts.find(item => item.id === id);
  const entry = props.analyticsByAccountId?.[id];
  if (!account || !entry) return null;
  const display = resolveAccountDisplay(account, false);
  const accountLabel = display.secondary
    ? `${display.primary} · ${display.secondary}`
    : display.primary;
  return { account, entry, accountLabel };
});

function openAnalytics(account: PublicAccount, trigger: HTMLButtonElement | null): void {
  const entry = props.analyticsByAccountId?.[account.id];
  if (!entry || entry.availability.state === "disabled") return;
  savedScrollY = typeof window !== "undefined" ? window.scrollY : 0;
  analyticsTrigger = trigger;
  activeAnalyticsAccountId.value = account.id;
  if (typeof window !== "undefined" && typeof window.scrollTo === "function") {
    window.scrollTo({ top: 0 });
  }
}

function closeAnalytics(): void {
  activeAnalyticsAccountId.value = null;
  const target = analyticsTrigger;
  analyticsTrigger = null;
  void nextTick(() => {
    if (typeof window !== "undefined" && typeof window.scrollTo === "function") {
      window.scrollTo({ top: savedScrollY });
    }
    const focusTarget = target?.isConnected ? target : listSectionRef.value;
    focusTarget?.focus({ preventScroll: true });
  });
}

// 账号移除、断连或失去分析权限时自动退出详情并返回列表
watch(activeAnalytics, current => {
  if (activeAnalyticsAccountId.value && !current) {
    closeAnalytics();
  }
});

const counts = computed(() => statusCounts(props.accounts));
const attention = computed(() => attentionCount(props.accounts, props.usage));
const alert = computed(() => alertCount(props.accounts, props.usage));

const statusOptions = computed<SegmentOption[]>(() => [
  { value: "all", label: `全部 ${counts.value.all}` },
  { value: "enabled", label: `已启用 ${counts.value.enabled}` },
  { value: "disabled", label: `已停用 ${counts.value.disabled}` },
]);
const sortOptions: RichSelectOption[] = [
  { value: "default", label: "默认顺序", iconName: "usage" },
  { value: "remaining", label: "剩余从低到高", iconName: "arrow-up" },
  { value: "provider", label: "按供应商名称", iconName: "providers" },
];

const providerOptions = computed(() =>
  providerFilterOptions(props.accounts, props.providers, filter.value.status),
);
const selectedOfferings = computed(() => activeOfferings(filter.value, props.accounts));
const providerTags = computed<TagOption[]>(() => [
  { value: ALL_PROVIDERS, label: "全部供应商" },
  ...providerOptions.value,
]);
const providerTagValues = computed(() =>
  selectedOfferings.value.length ? selectedOfferings.value : [ALL_PROVIDERS],
);

const visible = computed(() =>
  visibleAccounts(props.accounts, props.usage, filter.value, props.providers),
);
const filtered = computed(() => isFilterActive(filter.value, props.accounts));

function setStatus(status: string): void {
  const nextFilter = { ...filter.value, status: status as UsageStatusFilter };
  filter.value = {
    ...nextFilter,
    offerings: activeOfferings(nextFilter, props.accounts),
  };
}

function setSort(sort: string): void {
  filter.value = { ...filter.value, sort: sort as UsageSortOrder };
}

function toggleProvider(offering: string): void {
  if (offering === ALL_PROVIDERS) {
    filter.value = { ...filter.value, offerings: [] };
    return;
  }
  const current = selectedOfferings.value;
  const offerings = current.includes(offering)
    ? current.filter(item => item !== offering)
    : [...current, offering];
  filter.value = { ...filter.value, offerings };
}

function clearFilters(): void {
  filter.value = { ...filter.value, status: "all", offerings: [] };
}
</script>

<template>
  <UsageAnalyticsView
    v-if="activeAnalytics"
    :account="activeAnalytics.account"
    :entry="activeAnalytics.entry"
    :account-label="activeAnalytics.accountLabel"
    @close="closeAnalytics"
    @reauthorize="$emit('reauthorize', $event)"
    @sync-snapshot="$emit('sync-snapshot')" />

  <section
    v-show="!activeAnalytics"
    ref="listSectionRef"
    :hidden="Boolean(activeAnalytics)"
    class="content-page content-page--wide usage-page"
    tabindex="-1">
    <header class="content-header">
      <div class="content-header-copy">
        <h1>用量概览</h1>
        <p>查看各账号最新的订阅用量</p>
      </div>
      <ActionButton
        icon="refresh"
        :disabled="busy || !accounts.length"
        @click="$emit('refreshAll')">
        刷新全部
      </ActionButton>
    </header>

    <section class="usage-overview" aria-label="用量总览">
      <UsageScoreRings :remaining="remaining" />
      <dl class="usage-stats">
        <div class="usage-stat">
          <dt>已接入账号</dt>
          <dd>{{ counts.all }}</dd>
        </div>
        <div class="usage-stat">
          <dt>已启用</dt>
          <dd>{{ counts.enabled }}</dd>
        </div>
        <div class="usage-stat" :class="{ 'is-warning': attention > 0 }">
          <dt>需关注</dt>
          <dd>{{ attention }}</dd>
        </div>
        <div class="usage-stat" :class="{ 'is-alert': alert > 0 }">
          <dt>告警</dt>
          <dd>{{ alert }}</dd>
        </div>
      </dl>
    </section>

    <template v-if="accounts.length">
      <div class="usage-toolbar">
        <div class="usage-toolbar-row">
          <div class="usage-status-filter">
            <SegmentedControl
              :model-value="filter.status"
              :options="statusOptions"
              aria-label="按启用状态筛选"
              @update:model-value="setStatus" />
          </div>
          <p v-if="filtered" class="usage-result-count" role="status">
            显示 {{ visible.length }} / {{ accounts.length }} 个账号
            <ActionButton
              variant="ghost"
              size="sm"
              icon="rotate-ccw"
              @click="clearFilters">
              清除筛选
            </ActionButton>
          </p>
          <div class="usage-sort">
            <RichSelect
              :model-value="filter.sort"
              :options="sortOptions"
              aria-label="排序方式"
              size="sm"
              @update:model-value="setSort" />
          </div>
        </div>
        <TagToggleGroup
          v-if="providerOptions.length"
          class="usage-provider-filter"
          :values="providerTagValues"
          :options="providerTags"
          aria-label="按供应商筛选"
          hide-state-note
          @toggle="toggleProvider" />
      </div>

      <div v-if="visible.length" class="quota-grid">
        <QuotaCard
          v-for="account in visible"
          :key="account.id"
          :account="account"
          :usage="usage[account.id] ?? null"
          :analytics-entry="analyticsByAccountId?.[account.id] ?? null"
          :busy="busy"
          :providers="providers"
          @refresh="$emit('refresh', account)"
          @toggle="$emit('toggle', account)"
          @redeem="$emit('redeem', account, $event)"
          @reauthorize="$emit('reauthorize', account)"
          @open-analytics="openAnalytics(account, $event)" />
      </div>
      <div v-else class="empty-state usage-filter-empty">
        <h2>没有符合条件的账号</h2>
        <p>调整启用状态或供应商标签后再查看。</p>
        <ActionButton variant="accent" icon="rotate-ccw" @click="clearFilters">
          清除筛选
        </ActionButton>
      </div>
    </template>
    <div v-else class="empty-state">
      <h2>还没有接入账号</h2>
      <p>请前往“供应商”页面添加账号。</p>
    </div>
  </section>
</template>
