<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { AppIcon, useTheme } from "@astra-conductor/shared-ui";
import { OmniChat, OmniChatApp, type OmniChatOptionsInit } from "@lovekicher/omnichat";
import "@lovekicher/omnichat/style.css";
import ActivityGroupPanel from "../components/chat/ActivityGroupPanel.vue";
import ActivityPanel from "../components/chat/ActivityPanel.vue";
import ChatComposer from "../components/chat/ChatComposer.vue";
import ChatPreviewDrawer from "../components/chat/ChatPreviewDrawer.vue";
import ChatReplayBar from "../components/chat/ChatReplayBar.vue";
import { handleChatLinkActivation } from "../components/chat/chat-links";
import {
  ensureChatMarkdownTheme,
  getChatMarkdownConfigurator,
  hasStartedChatMarkdownRuntime,
  isChatMarkdownThemeReady,
  resolveChatShikiThemeId,
  type ChatShikiThemeId,
} from "../components/chat/chat-markdown";
import { isChatReplayEnabled } from "../components/chat/chat-replay";
import {
  chatWorkspaceKey,
  createChatWorkspace,
} from "../components/chat/use-chat-workspace.js";
import { useGraphService } from "../services/graph-agent-service";

const props = withDefaults(
  defineProps<{
    sidebarCollapsed?: boolean;
  }>(),
  {
    sidebarCollapsed: false,
  },
);

const emit = defineEmits<{
  configure: [];
  expandSidebar: [];
  newConversation: [];
}>();

const injectedWorkspace = inject(chatWorkspaceKey, null);
const ownsWorkspace = !injectedWorkspace;
const workspace = injectedWorkspace ?? createChatWorkspace(useGraphService());

const { activePreset } = useTheme();
const desiredShikiThemeId = computed(() =>
  resolveChatShikiThemeId(activePreset.value.shikiThemeId, activePreset.value.scheme),
);
const activeShikiThemeId = ref<ChatShikiThemeId>(desiredShikiThemeId.value);

watch(desiredShikiThemeId, (nextThemeId, _prev, onCleanup) => {
  if (!hasStartedChatMarkdownRuntime() || isChatMarkdownThemeReady(nextThemeId)) {
    activeShikiThemeId.value = nextThemeId;
    return;
  }
  let cancelled = false;
  onCleanup(() => {
    cancelled = true;
  });
  void ensureChatMarkdownTheme(nextThemeId)
    .then(() => {
      if (!cancelled) activeShikiThemeId.value = nextThemeId;
    })
    .catch(() => {
      if (!cancelled) activeShikiThemeId.value = nextThemeId;
    });
});

const chatAppOptions = computed<OmniChatOptionsInit>(() => ({
  allowEditMessage: false,
  allowRecallMessage: false,
  managedSending: false,
  stream: {
    allowHtml: false,
    configureMarkdownIt: getChatMarkdownConfigurator(activeShikiThemeId.value),
    linkPolicy: "safe-external-blank",
  },
  scroll: {
    autoScroll: true,
  },
}));

const previewOpen = ref(false);
const replayEnabled = isChatReplayEnabled();
const replayOpen = ref(false);

const {
  activeConversationTitle,
  blocked,
  candidates,
  conversationUsage,
  ensureUsageFresh,
  loadCandidates,
  loadError,
  loading,
  refreshAccountCatalog,
  refreshingAccounts,
  selection,
  session,
  usageLoading,
} = workspace;

const { active, pickModel, pickProtocol, selected, setThinking, thinkingOverride } =
  selection;
const {
  activeConversationId,
  applyReplayStep,
  currentUser,
  draft,
  error,
  isActivityExpanded,
  isGroupExpanded,
  isReplaySession,
  lastSentMeta,
  messages,
  nowTick,
  operations,
  replayPresetInstant,
  resetReplay,
  startReplay,
  statusText,
  stop,
  streaming,
  submit,
  toggleActivity,
  toggleGroup,
  users,
} = session;

const chatSurfaceKey = computed(() => {
  const ctx = candidates.value
    ? `${candidates.value.instanceId}:${candidates.value.contextId}`
    : "loading";
  return `${ctx}:${activeConversationId.value ?? "empty"}`;
});

const unloadedRefreshableAccounts = computed(() =>
  (candidates.value?.accounts ?? []).filter(
    a =>
      a.discoveryMode !== "manual-only" &&
      a.catalog.state === "not-loaded" &&
      a.refresh.state === "enabled",
  ),
);
const firstRefreshableAccount = computed(() => unloadedRefreshableAccounts.value[0]);

const emptyStateReason = computed(() => {
  if (loading.value) return "正在读取可用模型…";
  if (loadError.value) return loadError.value;
  const accs = candidates.value?.accounts ?? [];
  if (!accs.length) return "当前没有可用的模型账号，请先在供应商或模型配置中完成配置。";
  if (unloadedRefreshableAccounts.value.length > 0) {
    return "部分账号尚未读取远端模型目录，可点击下方按钮按需读取，或在模型选择器中刷新对应账号。";
  }
  if (accs.every(a => a.access.state !== "enabled")) {
    return "当前账号授权不可用或凭据存储未就绪，请检查账号授权状态。";
  }
  return "当前没有可用于对话的文本模型（可能未确认文本类型、存在目录异常或端点尚未适配）。";
});

onMounted(() => {
  if (ownsWorkspace) workspace.mount();
});

onBeforeUnmount(() => {
  // 卸载仅分离客户端 SSE 订阅，绝不中止服务端上游任务。
  if (ownsWorkspace) workspace.dispose();
  else session.detachStream();
});
</script>

<template>
  <section class="graph-chat-page">
    <header class="chat-topbar">
      <div class="chat-topbar-left">
        <template v-if="props.sidebarCollapsed">
          <button
            type="button"
            class="chat-topbar-icon-btn"
            title="展开侧栏"
            aria-label="展开侧栏"
            data-testid="chat-expand-sidebar"
            @click="emit('expandSidebar')">
            <AppIcon name="panel-left" :size="17" />
          </button>
          <button
            type="button"
            class="chat-topbar-icon-btn"
            title="新建对话"
            aria-label="新建对话"
            data-testid="chat-collapsed-new-conversation"
            @click="emit('newConversation')">
            <AppIcon name="plus" :size="16" />
          </button>
        </template>
        <h1 class="chat-topbar-title" :title="activeConversationTitle">
          {{ activeConversationTitle }}
        </h1>
        <span class="chat-mode-badge">Chat 模式</span>
      </div>
      <div class="header-actions">
        <button
          v-if="replayEnabled"
          type="button"
          class="outline-action"
          :aria-expanded="replayOpen"
          data-testid="chat-replay-toggle"
          @click="replayOpen = !replayOpen">
          数据回放
        </button>
        <button
          type="button"
          class="outline-action"
          :aria-expanded="previewOpen"
          :disabled="!active"
          data-testid="chat-preview-toggle"
          @click="previewOpen = !previewOpen">
          环境与请求预览
        </button>
      </div>
    </header>

    <div class="graph-chat-body">
      <p v-if="loadError" class="form-message chat-inline-message" role="alert">
        {{ loadError }}
        <button type="button" class="outline-action" @click="loadCandidates">
          重新读取
        </button>
      </p>

      <ChatReplayBar
        v-if="replayEnabled"
        :open="replayOpen"
        :disabled="streaming && !isReplaySession"
        @close="replayOpen = false"
        @start="startReplay($event)"
        @step="(preset, index) => applyReplayStep(preset, index)"
        @instant="replayPresetInstant($event)"
        @reset="resetReplay" />

      <ChatPreviewDrawer
        :open="previewOpen"
        :snapshot="candidates"
        :active="active"
        :thinking="thinkingOverride"
        @close="previewOpen = false" />

      <div
        class="graph-chat-panel"
        @click="handleChatLinkActivation"
        @auxclick="handleChatLinkActivation">
        <header
          v-if="lastSentMeta || statusText"
          class="graph-card-header chat-meta-header">
          <div v-if="lastSentMeta" class="sent-meta-strip">
            <strong>{{ lastSentMeta.modelDisplayName }}</strong>
            <span class="setting-hint">
              {{ lastSentMeta.providerDisplayName }} ·
              {{ lastSentMeta.accountDisplayName }} ·
              {{ lastSentMeta.endpointLabel }}
              <template v-if="lastSentMeta.thinkingSummary">
                · {{ lastSentMeta.thinkingSummary }}
              </template>
            </span>
          </div>
          <div v-else />
          <span v-if="statusText" class="setting-hint" role="status">{{
            statusText
          }}</span>
        </header>

        <p v-if="error" class="form-message" role="alert">{{ error }}</p>

        <div v-if="!messages.length" class="chat-empty">
          <h3>{{ active ? "开始对话" : "暂无可用模型" }}</h3>
          <p v-if="active" class="setting-hint">
            当前已选 {{ active.model.displayName }}（{{
              active.account.accountDisplayName
            }}
            · {{ active.endpoint.label }}）
          </p>
          <template v-else>
            <p class="setting-hint empty-reason">{{ emptyStateReason }}</p>
            <div class="empty-actions">
              <button
                v-if="firstRefreshableAccount"
                type="button"
                class="outline-action"
                :disabled="Boolean(refreshingAccounts[firstRefreshableAccount.accountId])"
                @click="refreshAccountCatalog(firstRefreshableAccount.accountId)">
                读取 {{ firstRefreshableAccount.accountDisplayName }} 目录
              </button>
              <button type="button" class="outline-action" @click="emit('configure')">
                前往模型配置
              </button>
            </div>
          </template>
        </div>

        <OmniChatApp theme="graph-agent" :override-options="chatAppOptions">
          <OmniChat
            :key="chatSurfaceKey"
            :model-value="messages"
            :current-user="currentUser"
            :users="users"
            :operations="operations"
            :send-disabled="blocked || streaming">
            <template #message-text="{ segment }">
              <span class="chat-text">{{ segment.data.text }}</span>
            </template>
            <template #message-ai-activity="{ segment }">
              <ActivityPanel
                :activity="segment.data"
                :expanded="isActivityExpanded(segment.id, false)"
                :now-ms="nowTick"
                @toggle="toggleActivity(segment.id, false)" />
            </template>
            <template #message-ai-activity-group="{ segment }">
              <ActivityGroupPanel
                :group="segment.data"
                :expanded="isGroupExpanded(segment.data.groupId)"
                :is-step-expanded="id => isActivityExpanded(id, true)"
                :now-ms="nowTick"
                @toggle="toggleGroup(segment.data.groupId)"
                @toggle-step="id => toggleActivity(id, true)" />
            </template>
            <template #message-chat-notice="{ segment }">
              <div
                class="chat-notice"
                :class="'chat-notice--' + segment.data.level"
                :data-notice-code="segment.data.code"
                role="status">
                {{ segment.data.text }}
              </div>
            </template>
            <template #message-chat-file="{ segment }">
              <div class="chat-file-card" :class="{ 'is-purged': segment.data.purged }">
                <strong>{{ segment.data.name }}</strong>
                <span class="setting-hint">
                  {{ segment.data.mediaType }}
                  <template v-if="segment.data.purged"> · 已归档清理</template>
                </span>
              </div>
            </template>
            <template #input="{ context }">
              <ChatComposer
                v-model:draft="draft"
                :accounts="candidates?.accounts ?? []"
                :selected="selected"
                :active-account="active?.account ?? null"
                :active-model="active?.model ?? null"
                :active-endpoint="active?.endpoint ?? null"
                :thinking-override="thinkingOverride"
                :streaming="streaming"
                :blocked="blocked"
                :refreshing-accounts="refreshingAccounts"
                :usage-summary="conversationUsage"
                :usage-loading="usageLoading"
                @select-model="pickModel"
                @select-protocol="pickProtocol"
                @update:thinking-override="setThinking"
                @refresh-account="refreshAccountCatalog($event.accountId)"
                @open-usage="void ensureUsageFresh()"
                @submit="submit(context)"
                @stop="void stop()" />
            </template>
          </OmniChat>
        </OmniChatApp>
      </div>
    </div>
  </section>
</template>

<style scoped>
.graph-chat-page {
  display: flex;
  flex-direction: column;
  height: 100dvh;
  min-height: 0;
  min-width: 0;
  background: var(--surface);
}

.chat-topbar {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 52px;
  padding: 0 18px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--surface);
}

.chat-topbar-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.chat-topbar-icon-btn {
  display: inline-grid;
  place-items: center;
  flex: 0 0 auto;
  width: 28px;
  height: 28px;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
}

.chat-topbar-icon-btn:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}

.chat-topbar-title {
  margin: 0;
  font-size: 14.5px;
  font-weight: 650;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chat-mode-badge {
  display: inline-flex;
  align-items: center;
  flex: 0 0 auto;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 600;
  background: var(--brand-selected);
  color: var(--brand-text);
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 0 0 auto;
}

.graph-chat-body {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  padding: 0;
  overflow: hidden;
}

.chat-inline-message {
  margin: 10px 18px 0;
}

.graph-chat-panel {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--surface);
  overflow: visible;
}

.chat-meta-header {
  padding: 8px 18px;
  margin: 0;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--surface-subtle);
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
}

.sent-meta-strip {
  display: flex;
  align-items: baseline;
  gap: 10px;
  flex-wrap: wrap;
}

.graph-chat-panel > .form-message {
  margin: 10px 18px 0;
}

.chat-empty {
  flex: 1;
  display: grid;
  place-content: center;
  justify-items: center;
  gap: 8px;
  padding: 24px;
  text-align: center;
}

.chat-empty h3 {
  margin: 0;
  font-size: 18px;
}

.empty-reason {
  max-width: 520px;
  margin: 0;
}

.empty-actions {
  display: flex;
  gap: 8px;
  margin-top: 6px;
}

.graph-chat-page :deep(.omnichat) {
  flex: 1;
  min-height: 0;
  height: auto;
  overflow: visible;
}

.chat-empty + :deep(.omnichat) {
  flex: none;
}

.chat-text {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  line-height: 1.7;
}

.chat-notice {
  font-size: 12.5px;
  padding: 6px 10px;
  border-radius: var(--radius-sm);
  background: var(--surface-subtle);
  color: var(--text-muted);
}

.chat-notice--error {
  color: var(--status-danger-fg);
}

.chat-file-card {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px 10px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  font-size: 12.5px;
}

.chat-file-card.is-purged {
  opacity: 0.72;
}

@media (max-width: 768px) {
  .graph-chat-page {
    height: 100%;
  }

  .chat-topbar {
    min-height: 44px;
    padding: 0 12px;
  }
}
</style>
