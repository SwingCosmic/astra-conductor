<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import type {
  ChatCandidatesSnapshot,
  ChangeConversationRequest,
} from "@astra-conductor/contract/graph-agent";
import { useTheme } from "@astra-conductor/shared-ui";
import { OmniChat, OmniChatApp, type OmniChatOptionsInit } from "@lovekicher/omnichat";
import "@lovekicher/omnichat/style.css";
import ActivityGroupPanel from "../components/test-chat/ActivityGroupPanel.vue";
import ActivityPanel from "../components/test-chat/ActivityPanel.vue";
import ChatComposer from "../components/test-chat/ChatComposer.vue";
import ChatReplayBar from "../components/test-chat/ChatReplayBar.vue";
import { handleChatLinkActivation } from "../components/test-chat/chat-links";
import {
  ensureChatMarkdownTheme,
  getChatMarkdownConfigurator,
  hasStartedChatMarkdownRuntime,
  isChatMarkdownThemeReady,
  resolveChatShikiThemeId,
  type ChatShikiThemeId,
} from "../components/test-chat/chat-markdown";
import { isChatReplayEnabled } from "../components/test-chat/chat-replay";
import { useChatSelection } from "../components/test-chat/use-chat-selection";
import { useChatSession } from "../components/test-chat/use-chat-session";
import { useGraphService } from "../services/graph-agent-service";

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

const emit = defineEmits<{ configure: [] }>();
const service = useGraphService();

const candidates = shallowRef<ChatCandidatesSnapshot | null>(null);
const loadError = ref("");
const loading = ref(true);
const refreshingAccounts = ref<Record<string, boolean>>({});
const replayEnabled = isChatReplayEnabled();
const replayOpen = ref(false);

const selection = useChatSelection(candidates, () => session.streaming.value);
const blocked = computed(
  () => Boolean(loadError.value) || !candidates.value || !selection.active.value,
);
const session = useChatSession({
  service,
  candidates,
  active: selection.active,
  thinkingOverride: selection.thinkingOverride,
  isBlocked: () => blocked.value,
  onStale: () => void loadCandidates(),
  onSelectDefaultModel: target => selection.applySelection(target),
});

const { active, pickModel, pickProtocol, selected, setThinking, thinkingOverride } =
  selection;
const {
  activeConversationId,
  applyReplayStep,
  conversations,
  conversationsLoading,
  createNewConversation,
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
  selectConversation,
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

const menuId = ref<string | null>(null);
const action = ref<"rename" | "delete" | null>(null);
const titleInput = ref("");
const saving = ref(false);
function toggleMenu(id: string | null) {
  menuId.value = menuId.value === id ? null : id;
  action.value = null;
}
watch(chatSurfaceKey, () => toggleMenu(null));
async function saveConversation(conversationId: string) {
  const snap = candidates.value;
  if (!snap || !action.value || saving.value) return;
  const request: ChangeConversationRequest = {
    conversationId,
    instanceId: snap.instanceId,
    contextId: snap.contextId,
    ...(action.value === "rename"
      ? { action: "rename", title: titleInput.value.trim() }
      : { action: "delete" }),
  };
  saving.value = true;
  try {
    const res = await service.changeConversation(request);
    if (candidates.value?.contextId !== snap.contextId) return;
    if (!res.ok) {
      error.value = res.error.message;
      return;
    }
    if (request.action === "delete" && activeConversationId.value === conversationId)
      createNewConversation();
    toggleMenu(null);
    await session.refreshConversations();
  } catch (err) {
    error.value = err instanceof Error ? err.message : "更新会话失败";
  } finally {
    saving.value = false;
  }
}

let loadSeq = 0;
async function loadCandidates() {
  const seq = ++loadSeq;
  loading.value = !candidates.value;
  try {
    const res = await service.listChatCandidates();
    if (seq !== loadSeq) return;
    if (!res.ok) {
      loadError.value = res.error.message;
      return;
    }
    loadError.value = "";
    const previous = candidates.value;
    candidates.value = res.value;
    if (previous && previous.contextId !== res.value.contextId) {
      session.clear();
      selection.reset();
      void session.loadConversations();
    }
    selection.reconcile(res.value);
  } catch (err) {
    if (seq === loadSeq) {
      loadError.value = err instanceof Error ? err.message : "读取可用模型失败";
    }
  } finally {
    if (seq === loadSeq) loading.value = false;
  }
}

async function refreshAccountCatalog(accountId: string) {
  const snap = candidates.value;
  if (!snap || refreshingAccounts.value[accountId]) return;
  refreshingAccounts.value = { ...refreshingAccounts.value, [accountId]: true };
  try {
    const res = await service.refreshCatalog({
      instanceId: snap.instanceId,
      contextId: snap.contextId,
      accountId,
    });
    if (!res.ok) {
      error.value = res.error.message;
    } else {
      await loadCandidates();
    }
  } catch (err) {
    error.value = err instanceof Error ? err.message : "读取模型目录失败";
  } finally {
    const next = { ...refreshingAccounts.value };
    delete next[accountId];
    refreshingAccounts.value = next;
  }
}

let stopModelEvents: undefined | (() => void);
let stopChatEvents: undefined | (() => void);

function handlePageHide() {
  // 页面卸载或隐藏仅分离客户端 SSE 订阅，绝不中止服务端上游任务。
  session.detachStream();
}

onMounted(() => {
  window.addEventListener("pagehide", handlePageHide);
  void loadCandidates();
  void session.loadConversations();
  stopModelEvents = service.subscribe(event => {
    if (
      event.resync ||
      event.reasons.includes("bindings") ||
      event.reasons.includes("catalogs") ||
      event.reasons.includes("model-settings")
    ) {
      void loadCandidates();
    }
  });
  stopChatEvents = service.subscribeChat(event => {
    if (
      event.resync ||
      event.reasons.includes("conversations") ||
      event.reasons.includes("messages") ||
      event.reasons.includes("run-state")
    ) {
      void session.refreshConversations();
    }
  });
});

onBeforeUnmount(() => {
  session.detachStream();
  window.removeEventListener("pagehide", handlePageHide);
  stopModelEvents?.();
  stopChatEvents?.();
});
</script>

<template>
  <section class="content-page graph-chat">
    <header class="content-header">
      <div class="chat-title-block">
        <div class="chat-title-row">
          <h1>对话</h1>
          <span class="chat-mode-badge">Chat 模式</span>
        </div>
        <p>支持持久化多会话与连续追问，服务端统一执行模型调用与协议翻译。</p>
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
          data-testid="chat-new-conversation"
          @click="
            toggleMenu(null);
            createNewConversation();
          ">
          新对话
        </button>
        <button type="button" class="outline-action" @click="emit('configure')">
          模型配置
        </button>
      </div>
    </header>

    <p v-if="loadError" class="form-message" role="alert">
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

    <div class="graph-chat-workspace">
      <aside
        class="chat-sidebar"
        aria-label="会话列表"
        data-testid="chat-conversation-sidebar">
        <div class="chat-sidebar-header">
          <strong>会话</strong>
          <span v-if="conversationsLoading" class="setting-hint">加载中…</span>
        </div>
        <p
          v-if="!conversations.length && !conversationsLoading"
          class="chat-sidebar-empty">
          发送第一条消息后，会话将保存在这里。
        </p>
        <ul v-else class="chat-conversation-list">
          <li v-for="item in conversations" :key="item.conversationId">
            <div class="chat-conversation-row">
              <button
                type="button"
                class="chat-conversation-item"
                :class="{ 'is-active': item.conversationId === activeConversationId }"
                :data-conversation-id="item.conversationId"
                :title="item.title"
                data-testid="chat-conversation-item"
                @click="void selectConversation(item.conversationId)">
                <span class="chat-conversation-title">{{ item.title || "新对话" }}</span>
              </button>
              <button
                type="button"
                class="conversation-more"
                aria-label="会话操作"
                :aria-expanded="menuId === item.conversationId"
                @click="toggleMenu(item.conversationId)">
                ···
              </button>
            </div>
            <div
              v-if="menuId === item.conversationId"
              class="conversation-actions"
              @keydown.esc="toggleMenu(null)">
              <template v-if="!action">
                <button
                  @click="
                    titleInput = item.title;
                    action = 'rename';
                  ">
                  重命名
                </button>
                <button disabled title="后续版本开放">归档</button>
                <button
                  class="danger"
                  :disabled="item.activityStatus === 'running'"
                  @click="action = 'delete'">
                  删除
                </button>
              </template>
              <form v-else @submit.prevent="saveConversation(item.conversationId)">
                <input
                  v-if="action === 'rename'"
                  v-model="titleInput"
                  aria-label="会话标题"
                  maxlength="256"
                  required />
                <span v-else>永久删除此会话和所有消息？</span>
                <button type="button" @click="toggleMenu(null)">取消</button>
                <button
                  type="submit"
                  :class="{ danger: action === 'delete' }"
                  :disabled="saving || (action === 'rename' && !titleInput.trim())">
                  {{ action === "rename" ? "保存" : "确认删除" }}
                </button>
              </form>
            </div>
          </li>
        </ul>
      </aside>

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
                @select-model="pickModel"
                @select-protocol="pickProtocol"
                @update:thinking-override="setThinking"
                @refresh-account="refreshAccountCatalog($event.accountId)"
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
.graph-chat {
  max-width: 1220px;
}
.chat-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.chat-mode-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 500;
  background: var(--brand-selected);
  color: var(--brand-accent);
}
.header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.graph-chat-workspace {
  display: grid;
  grid-template-columns: 240px minmax(0, 1fr);
  gap: 14px;
  align-items: stretch;
}
.chat-sidebar {
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  background: var(--surface);
  box-shadow: var(--shadow-card);
  display: flex;
  flex-direction: column;
  min-height: 450px;
  height: calc(100dvh - 150px);
  overflow: hidden;
}
.chat-sidebar-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--surface-subtle);
  font-size: 13px;
}
.chat-sidebar-empty {
  padding: 14px;
  margin: 0;
  font-size: 12.5px;
  color: var(--text-muted);
  line-height: 1.5;
}
.chat-conversation-list {
  list-style: none;
  margin: 0;
  padding: 8px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.chat-conversation-item {
  flex: 1;
  min-width: 0;
  border: 1px solid transparent;
  border-radius: var(--radius-md);
  background: transparent;
  padding: 8px 10px;
  text-align: left;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 3px;
  color: var(--text-primary);
  font: inherit;
}
.chat-conversation-item:hover {
  background: var(--surface-subtle);
}
.chat-conversation-item.is-active {
  background: var(--brand-selected);
  border-color: var(--border-control);
}
.chat-conversation-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.chat-conversation-title {
  font-size: 13px;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.conversation-more,
.conversation-actions button {
  border: 0;
  background: transparent;
  color: var(--text-muted);
  font: inherit;
  cursor: pointer;
  padding: 5px 7px;
  border-radius: var(--radius-md);
}
.conversation-more:hover,
.conversation-actions button:enabled:hover {
  background: var(--surface-subtle);
  color: var(--text-primary);
}
.conversation-actions {
  font-size: 13px;
  padding: 4px;
}
.conversation-actions input,
.conversation-actions span {
  display: block;
  width: 100%;
  box-sizing: border-box;
  margin-bottom: 5px;
}
.conversation-actions input {
  background: var(--surface);
  color: inherit;
  border: 1px solid var(--border-control);
  border-radius: var(--radius-md);
  padding: 6px;
}
.conversation-actions button:disabled {
  opacity: 0.5;
  cursor: default;
}
.conversation-actions button.danger {
  color: var(--status-danger-fg);
}
.graph-chat-panel {
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  background: var(--surface);
  box-shadow: var(--shadow-card);
  overflow: visible;
  display: flex;
  flex-direction: column;
  min-height: 450px;
  height: calc(100dvh - 150px);
}
.chat-meta-header {
  padding: 10px 18px;
  margin: 0;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--surface-subtle);
  border-radius: var(--radius-lg) var(--radius-lg) 0 0;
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
  margin: 12px 20px 0;
}
.chat-empty {
  flex: 1;
  display: grid;
  place-content: center;
  justify-items: center;
  gap: 8px;
  padding: 20px;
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
.graph-chat :deep(.omnichat) {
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
@media (max-width: 820px) {
  .graph-chat-workspace {
    grid-template-columns: 1fr;
  }
  .chat-sidebar {
    height: auto;
    min-height: 0;
    max-height: 180px;
  }
}
</style>
