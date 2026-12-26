<script setup lang="ts">
import {
  computed,
  nextTick,
  onMounted,
  onBeforeUnmount,
  ref,
  useSlots,
  watch,
} from "vue";
import AuthDialog, { type ReauthorizeTarget } from "./AuthDialog.vue";
import ConnectionDialog from "./ConnectionDialog.vue";
import ActionButton from "../components/ActionButton.vue";
import ConfigField from "../components/ConfigField.vue";
import FormDialog from "../components/FormDialog.vue";
import ProviderMark from "../components/ProviderMark.vue";
import ChevronIcon from "../components/ChevronIcon.vue";
import AppIcon from "../components/AppIcon.vue";
import CollapsiblePanel from "../components/CollapsiblePanel.vue";
import DropdownMenu, { type DropdownMenuItem } from "../components/DropdownMenu.vue";
import type { PublicAccount } from "@astra-conductor/contract/common";
import {
  authMethodLabel,
  resolveAccountDisplay,
  type ProviderPresentation,
} from "../presentation";

import type {
  ActionAvailability,
  CommandContext,
  OfferingRouteConfig,
  ProviderManagementSnapshot,
  ServiceResult,
} from "@astra-conductor/contract/common";
import { useProviderService } from "../ports/services";
import { catalogPresentations } from "../presentation";
import "../styles/patterns/provider-list.scss";

type AccountPendingAction = "refresh" | "toggle" | "delete";

const props = defineProps<{
  hideCompatibleTemplate?: boolean;
  focusAccount?: PublicAccount;
}>();
const emit = defineEmits<{ connected: [account: PublicAccount] }>();
const slots = useSlots();
const service = useProviderService();
const snapshot = ref<ProviderManagementSnapshot | null>(null);
const accounts = computed(() => snapshot.value?.accounts ?? []);
const presentations = computed(() =>
  catalogPresentations(snapshot.value?.providers).filter(
    row =>
      !(
        props.hideCompatibleTemplate &&
        row.id === "compatible-api-key" &&
        !accounts.value.some(
          account => account.provider === row.provider && account.offeringId === row.id,
        )
      ),
  ),
);
const reconnecting = ref(false);
const pendingAccountActions = ref<Record<string, AccountPendingAction>>({});
const message = ref("");

function accountPending(accountId: string): AccountPendingAction | undefined {
  return pendingAccountActions.value[accountId];
}
function isAccountBusy(accountId: string): boolean {
  return accountId in pendingAccountActions.value;
}
function context(): CommandContext | undefined {
  const current = snapshot.value;
  return current
    ? { instanceId: current.instanceId, contextId: current.backend.contextId }
    : undefined;
}
function connectionOf(account: PublicAccount) {
  return snapshot.value?.connections.find(
    connection => connection.accountId === account.id,
  );
}
function action(name: string, account?: PublicAccount): ActionAvailability {
  return (
    (account ? connectionOf(account)?.actions[name] : undefined) ??
    snapshot.value?.actions[name] ?? {
      state: "disabled",
      reason: "服务尚未声明此操作能力",
    }
  );
}
function actionReason(name: string, account?: PublicAccount): string | undefined {
  const value = action(name, account);
  return value.state === "disabled" ? value.reason : undefined;
}
let unsubscribe: (() => void) | undefined;
let disposed = false;
let generation = 0;
let observedInstance: string | null = null;
let desiredRevision = 0;
let focusRestored = false;
let loading: Promise<void> | null = null;
function unwrap<T>(result: ServiceResult<T>): T {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}
function reload(): Promise<void> {
  if (loading) return loading;
  loading = (async () => {
    for (;;) {
      const started = generation;
      const next = unwrap(await service.getSnapshot());
      if (disposed) return;
      if (started !== generation) continue;
      if (observedInstance && next.instanceId !== observedInstance) return;
      observedInstance ??= next.instanceId;
      if (!snapshot.value || next.revision >= snapshot.value.revision) {
        if (
          snapshot.value &&
          snapshot.value.backend.contextId !== next.backend.contextId
        ) {
          modalProvider.value = null;
          reauthorizeDialog.value = null;
          connectionDialog.value = null;
          renameDialog.value = null;
        }
        snapshot.value = next;
        if (props.focusAccount && !focusRestored) {
          focusRestored = true;
          expanded.value = new Set([...expanded.value, props.focusAccount.offeringId]);
          await nextTick();
          document.getElementById("model-for-" + props.focusAccount.id)?.focus();
        }
      }
      if (next.revision >= desiredRevision) return;
    }
  })().finally(() => {
    loading = null;
  });
  return loading;
}
async function refreshSnapshot(): Promise<void> {
  if (reconnecting.value || disposed) return;
  reconnecting.value = true;
  message.value = "";
  try {
    await reload();
  } catch (error) {
    if (!disposed) message.value = error instanceof Error ? error.message : "操作失败";
  } finally {
    if (!disposed) reconnecting.value = false;
  }
}
async function runAccountAction(
  accountId: string,
  kind: AccountPendingAction,
  operation: () => Promise<void>,
): Promise<void> {
  if (disposed || pendingAccountActions.value[accountId]) return;
  pendingAccountActions.value = { ...pendingAccountActions.value, [accountId]: kind };
  message.value = "";
  try {
    await operation();
    if (!disposed) await reload();
  } catch (error) {
    if (!disposed) message.value = error instanceof Error ? error.message : "操作失败";
  } finally {
    if (!disposed) {
      const next = { ...pendingAccountActions.value };
      delete next[accountId];
      pendingAccountActions.value = next;
    }
  }
}
function toggle(account: PublicAccount): void {
  void runAccountAction(account.id, "toggle", async () => {
    unwrap(await service.setAccountEnabled(account.id, !account.enabled, context()));
  });
}
function remove(provider: ProviderPresentation, account: PublicAccount): void {
  const baseline = context();
  const expectedRecordRevision = connectionOf(account)?.recordRevision;
  if (!baseline || !expectedRecordRevision) return;
  const label = accountDisplay(provider, account).primary;
  // eslint-disable-next-line no-alert -- 保留同步确认，待迁移到应用内确认框。
  if (!window.confirm(`删除 ${label}？本端账号与关联凭据将一并删除。`)) return;
  void runAccountAction(account.id, "delete", async () => {
    unwrap(
      await service.deleteAccount(account.id, { ...baseline, expectedRecordRevision }),
    );
  });
}
function refreshCredentials(account: PublicAccount): void {
  void runAccountAction(account.id, "refresh", async () => {
    const result = unwrap(await service.refreshCredentials(account.id, context()));
    if (result.status === "failed")
      throw new Error(result.error?.message ?? "令牌刷新失败");
    message.value = result.status === "unchanged" ? "令牌仍然有效" : "令牌已刷新";
  });
}
function connected(account: PublicAccount): void {
  modalProvider.value = null;
  reauthorizeDialog.value = null;
  emit("connected", account);
  void refreshSnapshot();
}

// 定时校准登录到期与提前提醒边界，窗口唤醒或切回前台时立即重算。
const nowMs = ref(Date.now());
let expiryBoundaryTimer: ReturnType<typeof setTimeout> | null = null;

function recalibrateExpiryClock(): void {
  nowMs.value = Date.now();
  scheduleNextExpiryBoundary();
}

function scheduleNextExpiryBoundary(): void {
  if (expiryBoundaryTimer) {
    clearTimeout(expiryBoundaryTimer);
    expiryBoundaryTimer = null;
  }
  const current = nowMs.value;
  let nextBoundary = Infinity;
  for (const account of accounts.value) {
    for (const raw of [account.tokenExpiryWarningAt, account.tokenExpiresAt]) {
      if (!raw) continue;
      const ts = Date.parse(raw);
      if (Number.isFinite(ts) && ts > current && ts < nextBoundary) {
        nextBoundary = ts;
      }
    }
  }
  if (!Number.isFinite(nextBoundary)) return;
  const delay = Math.min(2_147_483_647, Math.max(50, nextBoundary - current + 50));
  expiryBoundaryTimer = setTimeout(() => {
    if (!disposed) recalibrateExpiryClock();
  }, delay);
}

watch(accounts, () => {
  recalibrateExpiryClock();
});

onMounted(() => {
  if (typeof window !== "undefined") {
    window.addEventListener("focus", recalibrateExpiryClock);
  }
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", recalibrateExpiryClock);
  }
  unsubscribe = service.subscribe(event => {
    if (observedInstance !== event.instanceId) {
      observedInstance = event.instanceId;
      generation += 1;
      desiredRevision = 0;
      snapshot.value = null;
      modalProvider.value = null;
      reauthorizeDialog.value = null;
      connectionDialog.value = null;
      renameDialog.value = null;
    }
    if (!event.resync && event.revision <= (snapshot.value?.revision ?? -1)) return;
    desiredRevision = Math.max(desiredRevision, event.revision);
    void reload().catch((error: unknown) => {
      if (!disposed)
        message.value = error instanceof Error ? error.message : "状态更新失败";
    });
  });
  void refreshSnapshot();
});
onBeforeUnmount(() => {
  disposed = true;
  generation += 1;
  unsubscribe?.();
  if (expiryBoundaryTimer) clearTimeout(expiryBoundaryTimer);
  if (typeof window !== "undefined") {
    window.removeEventListener("focus", recalibrateExpiryClock);
  }
  if (typeof document !== "undefined") {
    document.removeEventListener("visibilitychange", recalibrateExpiryClock);
  }
});
const modalProvider = ref<ProviderPresentation | null>(null);
const reauthorizeDialog = ref<{
  provider: ProviderPresentation;
  target: ReauthorizeTarget;
} | null>(null);
const connectionDialog = ref<{
  context: CommandContext;
  accountId?: string;
  offeringId?: string;
  providerId?: string;
  offeringLabel?: string;
  routeConfig?: OfferingRouteConfig;
} | null>(null);
const renameDialog = ref<{
  context: CommandContext;
  provider: ProviderPresentation;
  account: PublicAccount;
} | null>(null);
const renameDraft = ref("");
const renameBusy = ref(false);
const renameError = ref("");
const expanded = ref(new Set<string>(["codex"]));

function addAction(provider: ProviderPresentation) {
  return provider.connectionKind || provider.id === "compatible-api-key"
    ? "createConnection"
    : "startAuth";
}
function openConnection(provider: ProviderPresentation, accountId?: string) {
  const baseline = context();
  if (baseline)
    connectionDialog.value = {
      context: baseline,
      accountId,
      offeringId: provider.id,
      providerId: provider.provider,
      offeringLabel: provider.name,
      routeConfig: provider.routeConfig,
    };
}
function addAccount(provider: ProviderPresentation) {
  if (addAction(provider) === "createConnection") openConnection(provider);
  else modalProvider.value = provider;
}
function connectionSaved() {
  connectionDialog.value = null;
  void refreshSnapshot();
}

function providerAccounts(provider: ProviderPresentation): PublicAccount[] {
  return accounts.value.filter(
    account =>
      account.provider === provider.provider && account.offeringId === provider.id,
  );
}

function accountMethodLabel(
  provider: ProviderPresentation,
  account: PublicAccount,
): string {
  return (
    account.authMethodLabel ??
    provider.authMethods.find(method => method.id === account.authMethod)?.label ??
    authMethodLabel(account.authMethod)
  );
}

function isConnectionAccount(
  provider: ProviderPresentation,
  account: PublicAccount,
): boolean {
  return (
    Boolean(account.isCustom) ||
    Boolean(provider.connectionKind) ||
    provider.id === "compatible-api-key"
  );
}

function accountDisplay(provider: ProviderPresentation, account: PublicAccount) {
  return resolveAccountDisplay(account, isConnectionAccount(provider, account));
}

function canEditConnection(
  provider: ProviderPresentation,
  account: PublicAccount,
): boolean {
  return (
    Boolean(provider.connectionKind || provider.id === "compatible-api-key") &&
    action("editConnection", account).state !== "hidden"
  );
}

function canRenameAccount(
  provider: ProviderPresentation,
  account: PublicAccount,
): boolean {
  if (canEditConnection(provider, account)) return false;
  const availability =
    connectionOf(account)?.actions.renameAccount ?? snapshot.value?.actions.renameAccount;
  return Boolean(availability && availability.state !== "hidden");
}

function openRename(provider: ProviderPresentation, account: PublicAccount): void {
  const baseline = context();
  if (!baseline) return;
  const display = accountDisplay(provider, account);
  renameDraft.value = display.hasCustomName ? display.primary : "";
  renameError.value = "";
  renameDialog.value = { context: baseline, provider, account };
}

async function submitRename(): Promise<void> {
  const target = renameDialog.value;
  if (!target || renameBusy.value) return;
  renameBusy.value = true;
  renameError.value = "";
  try {
    unwrap(
      await service.renameAccount(
        target.account.id,
        renameDraft.value.trim(),
        target.context,
      ),
    );
    if (disposed) return;
    renameDialog.value = null;
    await reload();
  } catch (error) {
    if (!disposed)
      renameError.value = error instanceof Error ? error.message : "重命名失败";
  } finally {
    if (!disposed) renameBusy.value = false;
  }
}

function usesOverflowMenu(
  provider: ProviderPresentation,
  account: PublicAccount,
): boolean {
  let count = 0;
  if (slots["account-actions"] && connectionOf(account)?.routes?.length) count += 1;
  if (canEditConnection(provider, account) || canRenameAccount(provider, account))
    count += 1;
  if (hasRefreshableToken(account)) count += 1;
  if (hasReauthorizeAction(account)) count += 1;
  if (action("setAccountEnabled", account).state !== "hidden") count += 1;
  if (action("deleteAccount", account).state !== "hidden") count += 1;
  return count > 4;
}

function overflowMenuItems(account: PublicAccount): DropdownMenuItem[] {
  const busy = isAccountBusy(account.id);
  const items: DropdownMenuItem[] = [];
  if (action("setAccountEnabled", account).state !== "hidden") {
    items.push({
      id: "toggle",
      label: account.enabled ? "停用" : "启用",
      disabled: busy || action("setAccountEnabled", account).state !== "enabled",
      title: actionReason("setAccountEnabled", account),
    });
  }
  if (action("deleteAccount", account).state !== "hidden") {
    items.push({
      id: "delete",
      label: "删除",
      icon: "trash",
      danger: true,
      disabled: busy || action("deleteAccount", account).state !== "enabled",
      title: actionReason("deleteAccount", account) ?? "删除",
    });
  }
  return items;
}

function handleOverflowAction(
  provider: ProviderPresentation,
  account: PublicAccount,
  id: string,
): void {
  if (id === "toggle") toggle(account);
  else if (id === "delete") remove(provider, account);
}

function toggleExpanded(provider: ProviderPresentation): void {
  const next = new Set(expanded.value);
  if (next.has(provider.id)) next.delete(provider.id);
  else next.add(provider.id);
  expanded.value = next;
}

function hasRefreshableToken(account: PublicAccount): boolean {
  return action("refreshCredentials", account).state !== "hidden";
}

function hasReauthorizeAction(account: PublicAccount): boolean {
  const availability = connectionOf(account)?.actions.reauthorize;
  return Boolean(availability && availability.state !== "hidden");
}

function reauthorizeAction(account: PublicAccount): ActionAvailability {
  return (
    connectionOf(account)?.actions.reauthorize ?? {
      state: "hidden",
    }
  );
}

function reauthorizeReason(account: PublicAccount): string | undefined {
  const availability = reauthorizeAction(account);
  return availability.state === "disabled" ? availability.reason : undefined;
}

function openReauthorize(provider: ProviderPresentation, account: PublicAccount): void {
  const expectedRecordRevision = connectionOf(account)?.recordRevision;
  if (!expectedRecordRevision) return;
  message.value = "";
  reauthorizeDialog.value = {
    provider,
    target: { account, expectedRecordRevision },
  };
}

function handleReauthorizeStaleBinding(): void {
  message.value = "账号状态已变更，正在同步最新状态，请确认后重试重新授权";
  void refreshSnapshot();
}

function tokenExpiryLabel(value: string | null): string {
  if (!value) return "未提供";
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return "未知";
  return new Intl.DateTimeFormat("zh-CN", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(timestamp);
}

function isTokenExpired(value: string | null): boolean {
  if (!value) return false;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && timestamp <= nowMs.value;
}

function isTokenExpiringSoon(account: PublicAccount): boolean {
  if (!account.tokenExpiresAt || !account.tokenExpiryWarningAt) return false;
  const expiresAt = Date.parse(account.tokenExpiresAt);
  const warningAt = Date.parse(account.tokenExpiryWarningAt);
  if (!Number.isFinite(expiresAt) || !Number.isFinite(warningAt)) return false;
  return nowMs.value >= warningAt && nowMs.value < expiresAt;
}

const connectedCount = computed(
  () =>
    new Set(
      accounts.value.map(account =>
        JSON.stringify([account.provider, account.offeringId]),
      ),
    ).size,
);
</script>

<template>
  <section class="content-page providers-page">
    <header class="content-header">
      <div>
        <h1>供应商接入</h1>
        <p>管理供应商与账号接入方式 · 已接入 {{ connectedCount }} 个服务</p>
      </div>
    </header>
    <p v-if="message" class="form-message" role="status">{{ message }}</p>
    <ActionButton
      v-if="!snapshot"
      variant="outline"
      :loading="reconnecting"
      loading-label="连接中…"
      @click="refreshSnapshot">
      重新连接服务
    </ActionButton>
    <p v-if="actionReason('startAuth')" class="setting-hint" role="status">
      {{ actionReason("startAuth") }}
    </p>
    <slot name="custom-providers" :snapshot="snapshot" :reload="reload" />
    <div class="provider-list">
      <article v-for="provider in presentations" :key="provider.id" class="provider-row">
        <CollapsiblePanel
          variant="plain"
          :open="expanded.has(provider.id) && providerAccounts(provider).length > 0">
          <template #header="{ panelId }">
            <div class="provider-summary">
              <div class="provider-summary-main">
                <ProviderMark :name="provider.name" :icon="provider.icon" />
                <div class="provider-heading">
                  <div class="provider-name-row">
                    <h2>{{ provider.name }}</h2>
                    <p class="provider-status">
                      <span
                        class="status-dot"
                        :class="{ connected: providerAccounts(provider).length }" />{{
                        providerAccounts(provider).length
                          ? `已接入 · ${providerAccounts(provider).length} 个账号`
                          : "尚未接入"
                      }}
                    </p>
                  </div>
                  <div
                    v-if="provider.description || provider.authMethods.length"
                    class="provider-meta-line">
                    <p v-if="provider.description" class="provider-description">
                      {{ provider.description }}
                    </p>
                    <div v-if="provider.authMethods.length" class="method-chips">
                      <span v-for="method in provider.authMethods" :key="method.id">{{
                        method.label
                      }}</span>
                    </div>
                  </div>
                </div>
              </div>
              <div class="provider-summary-actions">
                <button
                  v-if="action(addAction(provider)).state !== 'hidden'"
                  class="accent-action"
                  :disabled="action(addAction(provider)).state !== 'enabled'"
                  :title="actionReason(addAction(provider))"
                  @click="addAccount(provider)">
                  <AppIcon name="plus" :size="14" /> 添加账号
                </button>
                <button
                  class="icon-button"
                  :disabled="!providerAccounts(provider).length"
                  :aria-label="expanded.has(provider.id) ? '收起账号' : '展开账号'"
                  :aria-expanded="expanded.has(provider.id)"
                  :aria-controls="panelId"
                  @click="toggleExpanded(provider)">
                  <ChevronIcon :collapsed="!expanded.has(provider.id)" />
                </button>
              </div>
            </div>
          </template>
          <div v-if="providerAccounts(provider).length" class="provider-accounts">
            <div
              v-for="account in providerAccounts(provider)"
              :key="account.id"
              class="provider-account-row account-row">
              <div class="account-row-main">
                <span class="account-avatar" aria-hidden="true">
                  <AppIcon name="user" :size="15" />
                </span>
                <div class="account-identity">
                  <strong>{{ accountDisplay(provider, account).primary }}</strong>
                  <div
                    v-if="
                      accountDisplay(provider, account).secondary ||
                      account.tokenExpiresAt
                    "
                    class="account-sub-meta">
                    <span
                      v-if="accountDisplay(provider, account).secondary"
                      class="account-masked-id">
                      {{ accountDisplay(provider, account).secondary }}
                    </span>
                    <span
                      v-if="account.tokenExpiresAt"
                      class="token-expiry"
                      :class="{
                        expired: isTokenExpired(account.tokenExpiresAt),
                        warning: isTokenExpiringSoon(account),
                      }">
                      令牌到期：{{ tokenExpiryLabel(account.tokenExpiresAt)
                      }}{{
                        isTokenExpired(account.tokenExpiresAt)
                          ? "（已过期）"
                          : isTokenExpiringSoon(account)
                            ? "（临近到期）"
                            : ""
                      }}
                    </span>
                  </div>
                </div>
              </div>
              <div class="account-row-meta">
                <span class="method-chip">{{
                  accountMethodLabel(provider, account)
                }}</span>
                <span
                  class="status-pill"
                  :class="account.enabled ? 'is-enabled' : 'is-disabled'">
                  <i aria-hidden="true" />{{ account.enabled ? "已启用" : "已停用" }}
                </span>
              </div>
              <div class="account-row-actions">
                <slot
                  name="account-actions"
                  :account="account"
                  :provider="provider"
                  :connection="connectionOf(account)"
                  :deleting="accountPending(account.id) === 'delete'" />
                <ActionButton
                  v-if="hasReauthorizeAction(account)"
                  variant="outline"
                  size="sm"
                  data-action="reauthorize"
                  :disabled="
                    isAccountBusy(account.id) ||
                    reauthorizeAction(account).state !== 'enabled'
                  "
                  :title="reauthorizeReason(account) ?? '重新授权此账号'"
                  @click="openReauthorize(provider, account)">
                  重新授权
                </ActionButton>
                <ActionButton
                  v-if="hasRefreshableToken(account)"
                  variant="icon"
                  icon="refresh"
                  data-action="refresh-credentials"
                  aria-label="刷新令牌"
                  :loading="accountPending(account.id) === 'refresh'"
                  :disabled="
                    isAccountBusy(account.id) ||
                    action('refreshCredentials', account).state !== 'enabled'
                  "
                  :title="actionReason('refreshCredentials', account) ?? '刷新令牌'"
                  @click="refreshCredentials(account)" />
                <ActionButton
                  v-if="canEditConnection(provider, account)"
                  variant="icon"
                  icon="edit"
                  aria-label="编辑连接"
                  :disabled="
                    isAccountBusy(account.id) ||
                    action('editConnection', account).state !== 'enabled'
                  "
                  :title="actionReason('editConnection', account) ?? '编辑连接'"
                  @click="openConnection(provider, account.id)" />
                <ActionButton
                  v-else-if="canRenameAccount(provider, account)"
                  variant="icon"
                  icon="edit"
                  aria-label="重命名账号"
                  :disabled="
                    isAccountBusy(account.id) ||
                    action('renameAccount', account).state !== 'enabled'
                  "
                  :title="actionReason('renameAccount', account) ?? '重命名账号'"
                  @click="openRename(provider, account)" />
                <DropdownMenu
                  v-if="usesOverflowMenu(provider, account)"
                  aria-label="更多账号操作"
                  :items="overflowMenuItems(account)"
                  :disabled="isAccountBusy(account.id)"
                  :loading="
                    accountPending(account.id) === 'toggle' ||
                    accountPending(account.id) === 'delete'
                  "
                  @select="handleOverflowAction(provider, account, $event)" />
                <template v-else>
                  <ActionButton
                    v-if="action('setAccountEnabled', account).state !== 'hidden'"
                    variant="outline"
                    size="sm"
                    :loading="accountPending(account.id) === 'toggle'"
                    :loading-label="account.enabled ? '停用中…' : '启用中…'"
                    :disabled="
                      isAccountBusy(account.id) ||
                      action('setAccountEnabled', account).state !== 'enabled'
                    "
                    :title="actionReason('setAccountEnabled', account)"
                    @click="toggle(account)">
                    {{ account.enabled ? "停用" : "启用" }}
                  </ActionButton>
                  <ActionButton
                    v-if="action('deleteAccount', account).state !== 'hidden'"
                    variant="icon"
                    icon="trash"
                    danger
                    aria-label="删除"
                    :loading="accountPending(account.id) === 'delete'"
                    :disabled="
                      isAccountBusy(account.id) ||
                      action('deleteAccount', account).state !== 'enabled'
                    "
                    :title="actionReason('deleteAccount', account) ?? '删除'"
                    @click="remove(provider, account)" />
                </template>
              </div>
            </div>
          </div>
        </CollapsiblePanel>
      </article>
    </div>
    <AuthDialog
      v-if="modalProvider"
      :provider="modalProvider"
      :context="context()"
      @close="modalProvider = null"
      @connected="connected" />
    <AuthDialog
      v-if="reauthorizeDialog"
      :provider="reauthorizeDialog.provider"
      :context="context()"
      :reauthorize-target="reauthorizeDialog.target"
      @close="reauthorizeDialog = null"
      @stale-binding="handleReauthorizeStaleBinding"
      @connected="connected" />
    <ConnectionDialog
      v-if="connectionDialog"
      v-bind="connectionDialog"
      @close="connectionDialog = null"
      @saved="connectionSaved" />
    <FormDialog
      v-if="renameDialog"
      title="重命名账号"
      @close="!renameBusy && (renameDialog = null)">
      <p class="setting-hint">
        {{ renameDialog.provider.name }} · {{ renameDialog.account.maskedIdentifier }}
      </p>
      <form @submit.prevent="submitRename">
        <fieldset class="dialog-form-panel rename-fieldset" :disabled="renameBusy">
          <ConfigField label="账号名称（留空则仅显示脱敏标识）">
            <input
              id="rename-account-name"
              v-model="renameDraft"
              maxlength="128"
              autocomplete="off"
              placeholder="例如：主力账号" />
          </ConfigField>
        </fieldset>
        <p v-if="renameError" class="form-message" role="alert">{{ renameError }}</p>
        <footer>
          <button type="button" :disabled="renameBusy" @click="renameDialog = null">
            取消
          </button>
          <ActionButton
            variant="primary"
            type="submit"
            :loading="renameBusy"
            loading-label="保存中…">
            保存名称
          </ActionButton>
        </footer>
      </form>
    </FormDialog>
  </section>
</template>

<style scoped>
.rename-fieldset {
  border: 0;
  margin: 12px 0 0;
  min-width: 0;
}
</style>
