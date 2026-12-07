<script setup lang="ts">
import { ref } from "vue";
import type { PublicAccount } from "@astra-conductor/contract/common";
import {
  AppIcon,
  AppShell,
  CredentialsPage,
  ProvidersPage,
  resolveAccountDisplay,
} from "@astra-conductor/shared-ui";
import icon from "../../assets/icons/graphagent.svg";
import TestChatPage from "./pages/TestChatPage.vue";
import ModelsPage from "./pages/ModelsPage.vue";
import CustomProvidersPanel from "./pages/CustomProvidersPanel.vue";
import SettingsPage from "./pages/SettingsPage.vue";
import "./styles/index.scss";
const active = ref("home"),
  account = ref<PublicAccount>(),
  editor = ref<InstanceType<typeof ModelsPage>>(),
  focusAccount = ref<PublicAccount>();
const version = String(import.meta.env.VITE_APP_VERSION);
const navigation = [
  { id: "home", label: "测试对话", icon: "chat" },
  { id: "models", label: "模型配置", icon: "models" },
  { id: "providers", label: "供应商", icon: "providers" },
  { id: "credentials", label: "凭据管理", icon: "credentials" },
  { id: "settings", label: "设置", icon: "settings" },
] as const;
async function navigate(id: string, fromAccount?: PublicAccount) {
  if (id === active.value) return;
  if (active.value === "models" && editor.value && !(await editor.value.mayLeave())) return;
  focusAccount.value = active.value === "models" && id === "providers" ? account.value : undefined;
  account.value = fromAccount;
  active.value = id;
}
</script>
<template>
  <AppShell
    :brand="{ name: 'GraphAgent', icon, version, theme: 'purple' }"
    :navigation="navigation"
    :active-id="active"
    @navigate="navigate($event)"
    @open-theme-settings="navigate('settings')"
  >
    <ProvidersPage
      v-if="active === 'providers'"
      hide-compatible-template
      :focus-account="focusAccount"
    >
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
                a.isCustom || provider?.connectionKind || provider?.id === 'compatible-api-key',
              ),
            ).primary +
            ' 的模型'
          "
          @click="navigate('models', a)"
        >
          模型配置 <AppIcon name="arrow-right" :size="14" /></button></template
    ></ProvidersPage>
    <CredentialsPage v-else-if="active === 'credentials'" :show-back="false" />
    <SettingsPage v-else-if="active === 'settings'" />
    <ModelsPage
      v-else-if="active === 'models'"
      ref="editor"
      :initial-account="account"
      @providers="navigate('providers')"
      @chat="navigate('home')"
    />
    <TestChatPage v-else @configure="navigate('models')" />
  </AppShell>
</template>
