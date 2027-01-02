<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import type {
  ChatCandidateAccount,
  ChatCandidateModel,
  ModelSelection,
} from "@astra-conductor/contract/graph-agent";
import {
  AppIcon,
  ProviderMark,
  getIconAssetMeta,
  resolveCustomProviderIconMeta,
  resolveModelIconMeta,
  type IconAssetMeta,
} from "@astra-conductor/shared-ui";

type SelectedModelRef = Omit<ModelSelection, "protocol">;

interface ProviderOptionItem {
  providerId: string;
  displayName: string;
  icon: IconAssetMeta | undefined;
  modelCount: number;
}

const props = defineProps<{
  accounts: readonly ChatCandidateAccount[];
  selected: SelectedModelRef | null;
  activeAccount: ChatCandidateAccount | null;
  activeModel: ChatCandidateModel | null;
  open: boolean;
  disabled: boolean;
  refreshingAccounts: Readonly<Record<string, boolean>>;
}>();

const emit = defineEmits<{
  toggle: [];
  select: [account: ChatCandidateAccount, model: ChatCandidateModel];
  refresh: [account: ChatCandidateAccount];
}>();

const providerFilter = ref<string>("all");
const providerMenuOpen = ref(false);
const modelSearch = ref("");
const scrollContainer = ref<HTMLElement | null>(null);

function resolveSelectedProviderId(): string {
  const currentProviderId = props.activeAccount?.providerId ?? props.selected?.providerId;
  if (
    currentProviderId &&
    props.accounts.some(acc => acc.providerId === currentProviderId)
  ) {
    return currentProviderId;
  }
  return "all";
}

function scrollSelectedIntoView(resetWhenMissing = false) {
  const container = scrollContainer.value;
  if (!container) return;
  const selectedRow = container.querySelector<HTMLElement>(".model-row-btn.is-selected");
  if (!selectedRow) {
    if (resetWhenMissing) container.scrollTop = 0;
    return;
  }
  if (container.clientHeight > 0 && container.scrollHeight > container.clientHeight) {
    const containerRect = container.getBoundingClientRect();
    const rowRect = selectedRow.getBoundingClientRect();
    const targetTop =
      container.scrollTop +
      (rowRect.top - containerRect.top) -
      (container.clientHeight - rowRect.height) / 2;
    container.scrollTop = Math.max(0, targetTop);
  } else if (
    container.clientHeight === 0 &&
    typeof selectedRow.scrollIntoView === "function"
  ) {
    selectedRow.scrollIntoView({ block: "center", inline: "nearest" });
  }
}

watch(
  () => props.open,
  async isOpen => {
    if (!isOpen) {
      providerMenuOpen.value = false;
      modelSearch.value = "";
      return;
    }
    providerFilter.value = resolveSelectedProviderId();
    await nextTick();
    scrollSelectedIntoView();
  },
  { immediate: true },
);

watch(
  () => props.accounts,
  () => {
    if (!props.open) return;
    // 被筛选的供应商在刷新后可能消失，此时不保留一个看不到的筛选条件。
    if (
      providerFilter.value !== "all" &&
      !props.accounts.some(acc => acc.providerId === providerFilter.value)
    ) {
      providerFilter.value = "all";
    }
  },
);

function refreshLabel(account: ChatCandidateAccount) {
  if (props.refreshingAccounts[account.accountId] || account.refreshing) return "读取中…";
  return account.catalog.state === "not-loaded" ? "读取目录" : "刷新";
}

function groupEmptyReason(account: ChatCandidateAccount) {
  if (account.access.state !== "enabled") {
    return account.access.state === "disabled"
      ? account.access.reason
      : "当前账号不可调用";
  }
  return account.catalog.state === "not-loaded"
    ? "尚未读取此账号的模型目录"
    : "此账号暂无可用文本模型";
}

function resolveAccountProviderIcon(
  account: Pick<
    ChatCandidateAccount,
    "providerIconKey" | "providerIcon" | "providerTemplateKind"
  >,
): IconAssetMeta | undefined {
  return (
    getIconAssetMeta(account.providerIconKey) ??
    resolveCustomProviderIconMeta({
      icon: account.providerIcon,
      templateKind: account.providerTemplateKind,
    })
  );
}

const providersList = computed<ProviderOptionItem[]>(() => {
  const map = new Map<string, ProviderOptionItem>();
  for (const acc of props.accounts) {
    const existing = map.get(acc.providerId);
    if (existing) {
      existing.modelCount += acc.models.length;
    } else {
      map.set(acc.providerId, {
        providerId: acc.providerId,
        displayName: acc.providerDisplayName,
        icon: resolveAccountProviderIcon(acc),
        modelCount: acc.models.length,
      });
    }
  }
  return [...map.values()];
});

const totalModelCount = computed(() =>
  providersList.value.reduce((sum, p) => sum + p.modelCount, 0),
);

const activeProviderFilterOption = computed(() =>
  providerFilter.value === "all"
    ? null
    : (providersList.value.find(p => p.providerId === providerFilter.value) ?? null),
);

const filteredAccounts = computed(() => {
  const q = modelSearch.value.trim().toLowerCase();
  return props.accounts
    .filter(
      acc => providerFilter.value === "all" || acc.providerId === providerFilter.value,
    )
    .map(acc => ({
      account: acc,
      icon: resolveAccountProviderIcon(acc),
      models: q
        ? acc.models.filter(
            m =>
              m.displayName.toLowerCase().includes(q) ||
              m.modelId.toLowerCase().includes(q),
          )
        : acc.models,
    }))
    .filter(group => !q || group.models.length > 0);
});

async function selectProvider(providerId: string) {
  providerFilter.value = providerId;
  providerMenuOpen.value = false;
  await nextTick();
  scrollSelectedIntoView(true);
}
</script>

<template>
  <div class="composer-popover-anchor">
    <button
      type="button"
      class="composer-pill model-picker-trigger"
      :disabled="disabled"
      :aria-expanded="open"
      @click.stop="emit('toggle')">
      <ProviderMark
        v-if="activeAccount"
        :name="activeModel?.family || activeAccount.providerDisplayName"
        :icon="
          resolveModelIconMeta(activeModel, resolveAccountProviderIcon(activeAccount))
        "
        size="sm" />
      <span class="pill-label">
        {{ activeModel?.displayName ?? "选择模型" }}
      </span>
      <AppIcon name="chevron-down" :size="13" />
    </button>

    <div
      v-if="open"
      class="composer-popover model-popover"
      role="dialog"
      aria-label="模型选择器"
      @click.stop>
      <!-- Top provider switcher (ZCode style) -->
      <div class="provider-top-bar">
        <button
          type="button"
          class="provider-switch-btn"
          :aria-expanded="providerMenuOpen"
          @click="providerMenuOpen = !providerMenuOpen">
          <span class="provider-switch-copy">
            <ProviderMark
              v-if="activeProviderFilterOption"
              :name="activeProviderFilterOption.displayName"
              :icon="activeProviderFilterOption.icon"
              size="sm" />
            <span class="provider-switch-label">
              {{ activeProviderFilterOption?.displayName ?? "全部供应商" }}
            </span>
          </span>
          <AppIcon name="chevron-right" :size="14" />
        </button>

        <div
          v-if="providerMenuOpen"
          class="provider-submenu"
          role="menu"
          aria-label="筛选供应商">
          <button
            type="button"
            class="provider-option"
            :class="{ 'is-active': providerFilter === 'all' }"
            @click="selectProvider('all')">
            <span class="provider-option-copy">
              <span class="provider-option-name">全部供应商</span>
            </span>
            <span class="provider-count">{{ totalModelCount }}</span>
          </button>
          <button
            v-for="p in providersList"
            :key="p.providerId"
            type="button"
            class="provider-option"
            :class="{ 'is-active': providerFilter === p.providerId }"
            @click="selectProvider(p.providerId)">
            <span class="provider-option-copy">
              <ProviderMark :name="p.displayName" :icon="p.icon" size="sm" />
              <span class="provider-option-name">{{ p.displayName }}</span>
            </span>
            <span class="provider-count">{{ p.modelCount }}</span>
          </button>
        </div>
      </div>

      <!-- Search input -->
      <div class="model-search-row">
        <input
          v-model="modelSearch"
          type="search"
          class="model-search-input"
          placeholder="搜索模型名称或 ID…"
          aria-label="搜索模型" />
      </div>

      <!-- Account-grouped clean single-line model list (AGY style, no thinking bundling) -->
      <div ref="scrollContainer" class="model-groups-scroll">
        <div
          v-for="group in filteredAccounts"
          :key="group.account.accountId"
          class="model-account-group">
          <div class="model-account-header">
            <span class="account-group-title">
              {{ group.account.accountDisplayName }}
              <small
                >{{ group.account.providerDisplayName }} ·
                {{ group.account.offeringDisplayName }}</small
              >
            </span>
            <span class="account-group-actions">
              <template v-if="group.account.access.state !== 'enabled'">
                <span class="group-status is-error">不可用</span>
              </template>
              <template
                v-else-if="
                  group.account.discoveryMode !== 'manual-only' &&
                  (group.account.catalog.state === 'not-loaded' ||
                    group.account.incomplete)
                ">
                <span class="group-status is-warning">
                  {{
                    group.account.catalog.state === "not-loaded" ? "未读取" : "目录不完整"
                  }}
                </span>
                <button
                  type="button"
                  class="inline-refresh-btn"
                  :disabled="
                    Boolean(refreshingAccounts[group.account.accountId]) ||
                    group.account.refreshing ||
                    group.account.refresh.state !== 'enabled'
                  "
                  @click="emit('refresh', group.account)">
                  {{ refreshLabel(group.account) }}
                </button>
              </template>
            </span>
          </div>

          <ul v-if="group.models.length" class="model-row-list">
            <li v-for="m in group.models" :key="m.modelId">
              <button
                type="button"
                class="model-row-btn"
                :class="{
                  'is-selected':
                    selected?.accountId === group.account.accountId &&
                    selected?.modelId === m.modelId,
                }"
                @click="emit('select', group.account, m)">
                <ProviderMark
                  :name="m.family || group.account.providerDisplayName"
                  :icon="resolveModelIconMeta(m, group.icon)"
                  size="sm" />
                <span class="model-row-name">{{ m.displayName }}</span>
                <AppIcon
                  v-if="
                    selected?.accountId === group.account.accountId &&
                    selected?.modelId === m.modelId
                  "
                  name="check"
                  :size="14"
                  class="row-check" />
              </button>
            </li>
          </ul>
          <p v-else class="group-empty-hint">{{ groupEmptyReason(group.account) }}</p>
        </div>

        <p v-if="!filteredAccounts.length" class="group-empty-hint">没有匹配的模型</p>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* 胶囊按钮与弹层的共用样式（.composer-pill / .composer-popover 等）定义在 ChatComposer.vue 的非 scoped 样式里。 */
.model-popover {
  width: 340px;
  padding: 8px;
}
.provider-top-bar {
  position: relative;
  margin-bottom: 6px;
}
.provider-switch-btn {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 10px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-subtle);
  color: var(--text-primary);
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
}
.provider-switch-btn:hover {
  border-color: var(--border);
}
.provider-switch-copy {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}
.provider-switch-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.provider-submenu {
  position: absolute;
  top: 0;
  left: calc(100% + 8px);
  width: 224px;
  padding: 6px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--surface);
  box-shadow: var(--shadow-popover);
  z-index: 50;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.provider-option {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  padding: 6px 9px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--text-primary);
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}
.provider-option:hover,
.provider-option.is-active {
  background: var(--surface-subtle);
}
.provider-option-copy {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  flex: 1;
}
.provider-option-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.provider-count {
  flex: 0 0 auto;
  font-size: 11px;
  color: var(--text-muted);
}
.model-search-row {
  margin-bottom: 6px;
}
.model-search-input {
  width: 100%;
  box-sizing: border-box;
  padding: 6px 10px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-subtle);
  color: var(--text-primary);
  font-size: 13px;
}
.model-groups-scroll {
  max-height: 300px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.model-account-group {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.model-account-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 6px;
  padding: 2px 6px;
  font-size: 11px;
  color: var(--text-muted);
}
.account-group-title {
  display: flex;
  align-items: baseline;
  gap: 6px;
  font-weight: 600;
  color: var(--text-secondary);
}
.account-group-title small {
  font-weight: 400;
  color: var(--text-muted);
}
.account-group-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.group-status {
  font-size: 11px;
}
.group-status.is-warning {
  color: var(--status-warning);
}
.group-status.is-error {
  color: var(--status-danger);
}
.inline-refresh-btn {
  padding: 2px 6px;
  border-radius: 5px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text-primary);
  font-size: 11px;
  cursor: pointer;
}
.model-row-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.model-row-btn {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--text-primary);
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}
.model-row-btn:hover,
.model-row-btn.is-selected {
  background: var(--surface-subtle);
}
.model-row-name {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.group-empty-hint {
  margin: 2px 6px 4px;
  font-size: 12px;
  color: var(--text-muted);
}
</style>
