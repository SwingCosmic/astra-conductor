<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, ref } from "vue";
import type { PublicAccount } from "@astra-conductor/contract/common";
import {
  AppIcon,
  AppShell,
  CredentialsPage,
  ProvidersPage,
  StartupGate,
  credentialServiceKey,
  hydrateTheme,
  resolveAccountDisplay,
  useStartupUpgradeService,
  type NavigationItem,
} from "@astra-conductor/shared-ui";
import icon from "../../assets/icons/graphagent.svg";
import { graphServiceKey } from "./services/graph-agent-service.js";
import TestChatPage from "./pages/TestChatPage.vue";
import ModelsPage from "./pages/ModelsPage.vue";
import CustomProvidersPanel from "./components/custom-providers/CustomProvidersPanel.vue";
import SettingsPage from "./pages/SettingsPage.vue";
import "./styles/index.scss";

const active = ref("home"),
  account = ref<PublicAccount>(),
  editor = ref<InstanceType<typeof ModelsPage>>(),
  focusAccount = ref<PublicAccount>();
const version = String(import.meta.env.VITE_APP_VERSION);
const graphService = inject(graphServiceKey);
const credentialService = inject(credentialServiceKey, graphService?.credentials);
const startupUpgrade = useStartupUpgradeService();
const isDesktop =
  typeof window !== "undefined" && window.location.protocol === "graph-agent-app:";

const credentialAttention = ref<{ requiresAttention: boolean; summary?: string }>({
  requiresAttention: false,
});
let stopCredentialSub: (() => void) | undefined;
let unmounted = false;

async function syncCredentialAttention(): Promise<void> {
  if (!credentialService) return;
  try {
    const result = await credentialService.getStatus();
    if (unmounted || !result.ok) return;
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
  if (!credentialService) return;
  stopCredentialSub = credentialService.subscribe(() => {
    void syncCredentialAttention();
  });
  void syncCredentialAttention();
});

onBeforeUnmount(() => {
  unmounted = true;
  stopCredentialSub?.();
});

const prepareStartup =
  startupUpgrade && graphService
    ? async () => {
        await hydrateTheme(graphService.appearance);
        const events = await graphService.waitForEvents();
        if (!events.ok) throw new Error(events.error.message);
        const snapshot = await graphService.getSnapshot();
        if (!snapshot.ok) throw new Error(snapshot.error.message);
      }
    : undefined;

const navigation = computed<NavigationItem[]>(() => [
  { id: "home", label: "对话", icon: "chat" },
  { id: "models", label: "模型配置", icon: "models" },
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
async function navigate(id: string, fromAccount?: PublicAccount) {
  if (id === active.value) return;
  if (active.value === "models" && editor.value && !(await editor.value.mayLeave()))
    return;
  focusAccount.value =
    active.value === "models" && id === "providers" ? account.value : undefined;
  account.value = fromAccount;
  active.value = id;
}
</script>
<template>
  <StartupGate
    :brand="{ name: 'GraphAgent', icon, product: 'graph-agent' }"
    :show-exit="isDesktop"
    :prepare="prepareStartup">
    <template #recovery="{ refresh }">
      <CredentialsPage @recovered="refresh()" />
    </template>
    <AppShell
      :brand="{
        name: 'GraphAgent',
        icon,
        version,
        theme: 'purple',
        product: 'graph-agent',
      }"
      :navigation="navigation"
      :active-id="active"
      @navigate="navigate($event)"
      @open-theme-settings="navigate('settings')">
      <ProvidersPage
        v-if="active === 'providers'"
        hide-compatible-template
        :focus-account="focusAccount">
        <template #custom-providers="{ snapshot, reload }"
          ><CustomProvidersPanel
            :snapshot="snapshot"
            :focus-account="focusAccount?.id"
            @reload="reload"
            @models="navigate('models', $event)"
        /></template>
        <template #account-actions="{ account: a, provider, connection, deleting }"
          ><button
            v-if="connection?.routes?.length"
            :id="'model-for-' + a.id"
            class="accent-action model-entry-action"
            :disabled="deleting"
            :aria-label="
              '配置 ' +
              resolveAccountDisplay(
                a,
                Boolean(
                  a.isCustom ||
                    provider?.connectionKind ||
                    provider?.id === 'compatible-api-key',
                ),
              ).primary +
              ' 的模型'
            "
            @click="navigate('models', a)">
            模型配置 <AppIcon name="arrow-right" :size="14" /></button></template
      ></ProvidersPage>
      <CredentialsPage v-else-if="active === 'credentials'" />
      <SettingsPage v-else-if="active === 'settings'" />
      <ModelsPage
        v-else-if="active === 'models'"
        ref="editor"
        :initial-account="account"
        @providers="navigate('providers')" />
      <TestChatPage v-else @configure="navigate('models')" />
    </AppShell>
  </StartupGate>
</template>
