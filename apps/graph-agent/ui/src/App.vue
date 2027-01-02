<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, provide, ref } from "vue";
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
import ChatPage from "./pages/ChatPage.vue";
import GraphAgentSidebar from "./components/chat/GraphAgentSidebar.vue";
import {
  chatWorkspaceKey,
  createChatWorkspace,
} from "./components/chat/use-chat-workspace.js";
import ModelsPage from "./pages/ModelsPage.vue";
import CustomProvidersPanel from "./components/custom-providers/CustomProvidersPanel.vue";
import SettingsPage from "./pages/SettingsPage.vue";
import "./styles/index.scss";

const active = ref("chat"),
  account = ref<PublicAccount>(),
  editor = ref<InstanceType<typeof ModelsPage>>(),
  focusAccount = ref<PublicAccount>(),
  sidebarCollapsed = ref(false),
  shellRef = ref<InstanceType<typeof AppShell>>();

const version = String(import.meta.env.VITE_APP_VERSION);
const graphService = inject(graphServiceKey);
const credentialService = inject(credentialServiceKey, graphService?.credentials);
const startupUpgrade = useStartupUpgradeService();
const isDesktop =
  typeof window !== "undefined" && window.location.protocol === "graph-agent-app:";

const chatWorkspace = graphService ? createChatWorkspace(graphService) : null;
if (chatWorkspace) {
  provide(chatWorkspaceKey, chatWorkspace);
}

const credentialAttention = ref<{ requiresAttention: boolean; summary?: string }>({
  requiresAttention: false,
});
let stopCredentialSub: (() => void) | undefined;
let runtimeStarted = false;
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

function startRuntimeServices(): void {
  if (runtimeStarted || unmounted) return;
  runtimeStarted = true;
  chatWorkspace?.mount();
  if (!credentialService) return;
  stopCredentialSub = credentialService.subscribe(() => {
    void syncCredentialAttention();
  });
  void syncCredentialAttention();
}

onMounted(() => {
  if (!startupUpgrade) startRuntimeServices();
});

onBeforeUnmount(() => {
  unmounted = true;
  stopCredentialSub?.();
  chatWorkspace?.dispose();
});

const prepareStartup =
  startupUpgrade && graphService
    ? async () => {
        await hydrateTheme(graphService.appearance);
        const events = await graphService.waitForEvents();
        if (!events.ok) throw new Error(events.error.message);
        const snapshot = await graphService.getSnapshot();
        if (!snapshot.ok) throw new Error(snapshot.error.message);
        startRuntimeServices();
      }
    : undefined;

const navigation = computed<NavigationItem[]>(() => [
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
]);

const mobileTitle = computed(() => {
  if (active.value === "chat") {
    return chatWorkspace?.activeConversationTitle.value ?? "新对话";
  }
  if (active.value === "models") return "模型配置";
  if (active.value === "providers") return "供应商";
  if (active.value === "credentials") return "凭据管理";
  if (active.value === "settings") return "设置";
  return "GraphAgent";
});

const isNewChatActive = computed(
  () => active.value === "chat" && !chatWorkspace?.session.activeConversationId.value,
);

async function canLeaveCurrentPage(): Promise<boolean> {
  if (active.value === "models" && editor.value && !(await editor.value.mayLeave())) {
    return false;
  }
  return true;
}

async function navigate(id: string, fromAccount?: PublicAccount) {
  if (id === active.value) {
    shellRef.value?.closeMobileDrawer();
    return;
  }
  if (!(await canLeaveCurrentPage())) return;
  focusAccount.value =
    active.value === "models" && id === "providers" ? account.value : undefined;
  account.value = fromAccount;
  active.value = id;
  shellRef.value?.closeMobileDrawer();
}

async function openConversation(conversationId: string) {
  if (
    active.value === "chat" &&
    chatWorkspace?.session.activeConversationId.value === conversationId
  ) {
    shellRef.value?.closeMobileDrawer();
    return;
  }
  if (!(await canLeaveCurrentPage())) return;
  active.value = "chat";
  shellRef.value?.closeMobileDrawer();
  await chatWorkspace?.session.selectConversation(conversationId);
}

async function startNewConversation() {
  if (!(await canLeaveCurrentPage())) return;
  active.value = "chat";
  chatWorkspace?.session.createNewConversation();
  shellRef.value?.closeMobileDrawer();
}
</script>
<template>
  <StartupGate
    :brand="{ name: 'GraphAgent', icon, product: 'graph-agent' }"
    :show-exit="isDesktop"
    :prepare="prepareStartup"
    @ready="startRuntimeServices">
    <template #recovery="{ refresh }">
      <CredentialsPage @recovered="refresh()" />
    </template>
    <AppShell
      ref="shellRef"
      :brand="{
        name: 'GraphAgent',
        icon,
        version,
        theme: 'purple',
        product: 'graph-agent',
      }"
      :navigation="navigation"
      :active-id="active"
      sidebar-layout="harness"
      sidebar-collapsible
      v-model:sidebar-collapsed="sidebarCollapsed"
      :mobile-title="mobileTitle"
      @navigate="void navigate($event)"
      @open-theme-settings="void navigate('settings')">
      <template #sidebar-top>
        <button
          type="button"
          class="sidebar-new-chat-btn"
          :class="{ 'is-active': isNewChatActive }"
          data-testid="chat-new-conversation"
          @click="void startNewConversation()">
          <AppIcon name="plus" :size="15" />
          <span>新建对话</span>
        </button>
      </template>

      <template #sidebar-body>
        <GraphAgentSidebar
          v-if="chatWorkspace"
          :is-chat-active="active === 'chat'"
          @select-conversation="void openConversation($event)" />
      </template>

      <template #sidebar-footer-actions>
        <button
          type="button"
          class="sidebar-footer-settings-btn"
          :class="{ active: active === 'settings' }"
          :aria-current="active === 'settings' ? 'page' : undefined"
          data-testid="sidebar-settings-btn"
          @click="void navigate('settings')">
          <AppIcon name="settings" :size="15" />
          <span>设置</span>
        </button>
      </template>

      <template #mobile-bar-actions>
        <button
          type="button"
          class="shell-icon-btn"
          title="新建对话"
          aria-label="新建对话"
          @click="void startNewConversation()">
          <AppIcon name="plus" :size="17" />
        </button>
      </template>

      <button
        v-if="sidebarCollapsed && active !== 'chat'"
        type="button"
        class="mgmt-expand-sidebar-btn"
        title="展开侧栏"
        aria-label="展开侧栏"
        data-testid="mgmt-expand-sidebar"
        @click="sidebarCollapsed = false">
        <AppIcon name="panel-left" :size="17" />
      </button>

      <ProvidersPage
        v-if="active === 'providers'"
        hide-compatible-template
        :focus-account="focusAccount">
        <template #custom-providers="{ snapshot, reload }"
          ><CustomProvidersPanel
            :snapshot="snapshot"
            :focus-account="focusAccount?.id"
            @reload="reload"
            @models="void navigate('models', $event)"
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
            @click="void navigate('models', a)">
            模型配置 <AppIcon name="arrow-right" :size="14" /></button></template
      ></ProvidersPage>
      <CredentialsPage v-else-if="active === 'credentials'" />
      <SettingsPage v-else-if="active === 'settings'" />
      <ModelsPage
        v-else-if="active === 'models'"
        ref="editor"
        :initial-account="account"
        @providers="void navigate('providers')" />
      <ChatPage
        v-else
        :sidebar-collapsed="sidebarCollapsed"
        @configure="void navigate('models')"
        @expand-sidebar="sidebarCollapsed = false"
        @new-conversation="void startNewConversation()" />
    </AppShell>
  </StartupGate>
</template>

<style scoped>
.sidebar-new-chat-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  width: 100%;
  height: 34px;
  padding: 0 12px;
  border: 1px solid var(--brand-border);
  border-radius: var(--radius-md);
  background: var(--brand-soft);
  color: var(--brand-text);
  font: inherit;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition:
    background-color 0.14s ease,
    border-color 0.14s ease;
}

.sidebar-new-chat-btn:hover,
.sidebar-new-chat-btn.is-active {
  background: var(--brand-selected);
  border-color: var(--brand-accent);
}

.sidebar-footer-settings-btn {
  flex: 1 1 auto;
  min-width: 0;
  height: 32px;
  padding: 0 12px;
  border: 1px solid var(--border-control);
  border-radius: var(--radius-sm);
  background: var(--surface);
  color: var(--text-primary);
  font: inherit;
  font-size: 12.5px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  cursor: pointer;
  transition:
    background-color 0.14s ease,
    border-color 0.14s ease,
    color 0.14s ease;
}

.sidebar-footer-settings-btn:hover:not(.active) {
  background: var(--surface-hover);
  border-color: var(--border-control-hover);
}

.sidebar-footer-settings-btn.active {
  background: var(--brand-selected);
  border-color: var(--brand-border);
  color: var(--brand-text);
}

.mgmt-expand-sidebar-btn {
  position: absolute;
  top: 14px;
  left: 14px;
  z-index: 15;
  display: inline-grid;
  place-items: center;
  width: 30px;
  height: 30px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--surface);
  color: var(--text-muted);
  cursor: pointer;
}

.mgmt-expand-sidebar-btn:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}
</style>
