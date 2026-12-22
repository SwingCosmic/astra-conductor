<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import {
  ActionButton,
  AppShell,
  CredentialsPage,
  ProvidersPage,
  StartupGate,
  hydrateTheme,
  provideProviderService,
  provideCredentialService,
  useStartupUpgradeService,
  type NavigationItem,
} from "@astra-conductor/shared-ui";
import polyquotaIcon from "./assets/icon/polyquota.svg";
const appVersion = import.meta.env.VITE_APP_VERSION;
type PageId = "usage" | "providers" | "credentials" | "settings";
const credentialAttention = ref<{ requiresAttention: boolean; summary?: string }>({
  requiresAttention: false,
});
const navigation = computed<NavigationItem[]>(() => [
  { id: "usage", label: "用量", icon: "usage" },
  { id: "providers", label: "供应商", icon: "providers" },
  {
    id: "credentials",
    label: "凭据管理",
    icon: "credentials",
    ...(credentialAttention.value.requiresAttention
      ? {
          badge: "attention" as const,
          badgeTitle: credentialAttention.value.summary ?? "有待继续的凭据设置",
        }
      : {}),
  },
  { id: "settings", label: "设置", icon: "settings" },
]);
function navigate(id: string): void {
  if (navigation.value.some(item => item.id === id)) page.value = id as PageId;
}
import type {
  IpcResult,
  PolyQuotaSnapshot,
  PublicAccount,
  ResetCreditRedemption,
} from "./models";
import { usePolyQuotaService } from "./services/polyquota-service-vue";
import { useHostService } from "./services/host-service-vue";
import { startBrowserNotifications } from "./services/browser-notifications";
import SettingsView from "./pages/SettingsView.vue";
import UsageView from "./pages/UsageView.vue";
import { defaultUsageFilter } from "./usage-filters";

const page = ref<PageId>("usage");
// 用量页筛选只影响展示；放在根组件，切换到其他页面再回来时保留。
const usageFilter = ref(defaultUsageFilter());
const snapshot = ref<PolyQuotaSnapshot | null>(null);
const accounts = computed(() => snapshot.value?.accounts ?? []);
const usage = computed(() => snapshot.value?.usageByAccountId ?? {});
const busy = ref<string | null>(null);
const message = ref("");
const messageTone = ref<"info" | "success" | "error">("info");
const GLOBAL_MESSAGE_DURATION_MS = 8_000;
let messageTimer: ReturnType<typeof setTimeout> | null = null;
const service = usePolyQuotaService();
provideProviderService(service.providers);
provideCredentialService(service.credentials);
const host = useHostService();
const startupUpgrade = useStartupUpgradeService();
const isDesktop = ref(
  typeof window !== "undefined" &&
    (window.location.protocol === "file:" ||
      window.location.protocol === "polyquota-app:"),
);
let stopNotifications: (() => void) | undefined;
let stopCredentialSub: (() => void) | undefined;
let unsubscribe: (() => void) | null = null;
let snapshotRequest: Promise<void> | null = null;
let highestObservedRevision = 0;
let observedInstance: string | null = null;
let generation = 0;
let disposed = false;

watch(message, value => {
  if (messageTimer) clearTimeout(messageTimer);
  messageTimer = value
    ? setTimeout(() => {
        message.value = "";
      }, GLOBAL_MESSAGE_DURATION_MS)
    : null;
});

function unwrap<T>(result: IpcResult<T>): T {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

function reloadSnapshot(targetRevision = snapshot.value?.revision ?? 0): Promise<void> {
  highestObservedRevision = Math.max(highestObservedRevision, targetRevision);
  if (snapshotRequest) return snapshotRequest;
  let succeeded = false;
  snapshotRequest = (async () => {
    for (;;) {
      const requestedGeneration = generation;
      const next = unwrap(await service.getSnapshot());
      if (disposed) return;
      if (requestedGeneration !== generation) continue;
      if (observedInstance && next.instanceId !== observedInstance) return;
      observedInstance ??= next.instanceId;
      if (
        !snapshot.value ||
        next.instanceId !== snapshot.value.instanceId ||
        next.revision >= snapshot.value.revision
      )
        snapshot.value = next;
      if ((snapshot.value?.revision ?? 0) >= highestObservedRevision) break;
    }
    succeeded = true;
  })().finally(() => {
    snapshotRequest = null;
    if (
      succeeded &&
      !disposed &&
      (snapshot.value?.revision ?? 0) < highestObservedRevision
    ) {
      void reloadSnapshot(highestObservedRevision).catch((error: unknown) => {
        message.value = error instanceof Error ? error.message : "状态更新失败";
      });
    }
  });
  return snapshotRequest;
}

async function run(label: string, operation: () => Promise<void>): Promise<void> {
  busy.value = label;
  message.value = "";
  messageTone.value = "info";
  try {
    await operation();
  } catch (error) {
    messageTone.value = "error";
    message.value = error instanceof Error ? error.message : "操作失败";
  } finally {
    busy.value = null;
  }
}

function connected(account: PublicAccount): void {
  void run("connected", async () => {
    const outcome = unwrap(await service.refreshAccount(account.id)) as {
      status?: string;
      error?: { message: string };
    };
    await reloadSnapshot();
    message.value =
      outcome.status === "failed"
        ? `账号已接入，但首次刷新失败：${outcome.error?.message ?? "未知错误"}`
        : "账号已接入并刷新用量";
  });
}

function refresh(account: PublicAccount): void {
  void run(`refresh:${account.id}`, async () => {
    const outcome = unwrap(await service.refreshAccount(account.id)) as {
      status?: string;
      error?: { message: string };
    };
    if (outcome.status === "failed")
      throw new Error(outcome.error?.message ?? "刷新失败");
    await reloadSnapshot();
    message.value = "用量已刷新";
  });
}

function refreshAll(): void {
  void run("refresh-all", async () => {
    const batch = unwrap(await service.refreshAll());
    await reloadSnapshot();
    const failures = batch.outcomes.filter(outcome => outcome.status === "failed").length;
    message.value = failures ? `刷新完成，${failures} 个账号失败` : "全部用量已刷新";
  });
}

function useResetCredit(account: PublicAccount, redemption: ResetCreditRedemption): void {
  void run(`redeem:${account.id}`, async () => {
    const success =
      usage.value[account.id]?.resetCredits?.labelKey === "reset-card"
        ? "重置额度使用成功"
        : "重置成功";
    const outcome = unwrap(await service.redeemResetCredit(account.id, redemption));
    // 兑换已完成。快照读取失败时仍需明确告知成功，避免重复提交。
    const reloaded = await reloadSnapshot().then(
      () => true,
      () => false,
    );
    messageTone.value = "success";
    const remaining =
      outcome.remainingResetCredits === null
        ? ""
        : `，剩余 ${outcome.remainingResetCredits} 次`;
    message.value =
      reloaded && outcome.refreshStatus === "updated"
        ? `${success}${remaining}`
        : `${success}${remaining}，最新用量暂未刷新`;
  });
}

function toggle(account: PublicAccount): void {
  void run(`toggle:${account.id}`, async () => {
    const management = unwrap(await service.providers.getSnapshot());
    unwrap(
      await service.providers.setAccountEnabled(account.id, !account.enabled, {
        instanceId: management.instanceId,
        contextId: management.backend.contextId,
      }),
    );
    await reloadSnapshot();
  });
}

async function initializeRuntime(withThemeHydration: boolean): Promise<void> {
  if (withThemeHydration && host) {
    await hydrateTheme(service.appearance);
    if (disposed) return;
  }
  if (!unsubscribe) {
    if (host) {
      const capabilities = unwrap(await host.getCapabilities());
      if (disposed) return;
      isDesktop.value = capabilities.desktop;
      if (capabilities.notifications === "browser")
        stopNotifications = startBrowserNotifications(host);
    }
    unsubscribe = service.subscribe(event => {
      if (observedInstance !== event.instanceId) {
        observedInstance = event.instanceId;
        highestObservedRevision = 0;
        generation += 1;
        snapshot.value = null;
      }
      if (!event.resync && event.revision <= (snapshot.value?.revision ?? -1)) return;
      void reloadSnapshot(event.revision).catch((error: unknown) => {
        message.value = error instanceof Error ? error.message : "状态更新失败";
      });
    });
  }
  const ready = await service.waitForEvents();
  if (!ready.ok) throw new Error(ready.error.message);
  if (!disposed) await reloadSnapshot();
}

function connect(): void {
  void run("load", () => initializeRuntime(false));
}

const prepareStartup = startupUpgrade ? () => initializeRuntime(true) : undefined;

async function syncCredentialAttention(): Promise<void> {
  try {
    const result = await service.credentials.getStatus();
    if (disposed || !result.ok) return;
    const wizard = result.value.wizard;
    credentialAttention.value = {
      requiresAttention: Boolean(wizard?.requiresAttention),
      summary: wizard?.summary?.replace(/回读校验|回读验签/g, "检查数据完整性"),
    };
  } catch {
    /* Badge sync should never surface errors on unrelated views. */
  }
}

onMounted(() => {
  stopCredentialSub = service.credentials.subscribe(() => {
    void syncCredentialAttention();
  });
  void syncCredentialAttention();
  if (!startupUpgrade) connect();
});
onBeforeUnmount(() => {
  disposed = true;
  unsubscribe?.();
  stopCredentialSub?.();
  stopNotifications?.();
  if (messageTimer) clearTimeout(messageTimer);
});
</script>

<template>
  <StartupGate
    :brand="{ name: 'PolyQuota', icon: polyquotaIcon, product: 'polyquota' }"
    :show-exit="isDesktop"
    :prepare="prepareStartup">
    <template #recovery="{ refresh }">
      <CredentialsPage @recovered="refresh()" />
    </template>
    <AppShell
      :brand="{
        name: 'PolyQuota',
        icon: polyquotaIcon,
        version: appVersion,
        theme: 'blue',
        product: 'polyquota',
      }"
      :navigation="navigation"
      :active-id="page"
      :width="page === 'usage' ? 'wide' : 'normal'"
      @navigate="navigate"
      @open-theme-settings="navigate('settings')">
      <p
        v-if="message"
        class="global-message"
        :class="`message-${messageTone}`"
        :role="messageTone === 'error' ? 'alert' : 'status'"
        aria-live="assertive">
        {{ message }}
      </p>
      <ActionButton
        v-if="!snapshot && busy === null"
        variant="outline"
        class="reconnect-action"
        @click="connect">
        重新连接服务
      </ActionButton>
      <UsageView
        v-if="page === 'usage'"
        v-model:filter="usageFilter"
        :accounts="accounts"
        :usage="usage"
        :busy="busy !== null"
        :providers="snapshot?.providers ?? []"
        :remaining="snapshot?.compositeRemaining"
        @refresh="refresh"
        @refresh-all="refreshAll"
        @redeem="useResetCredit"
        @toggle="toggle" />
      <ProvidersPage v-else-if="page === 'providers'" @connected="connected" />
      <CredentialsPage v-else-if="page === 'credentials'" />
      <SettingsView
        v-else-if="snapshot"
        :settings="snapshot.settings"
        :scheduler="snapshot.scheduler" />
    </AppShell>
  </StartupGate>
</template>
