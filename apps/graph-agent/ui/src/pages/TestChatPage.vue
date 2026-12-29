<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import type { ChatCandidatesSnapshot } from "@astra-conductor/contract/graph-agent";
import { useTheme } from "@astra-conductor/shared-ui";
import { OmniChat, OmniChatApp, type OmniChatOptionsInit } from "@lovekicher/omnichat";
import "@lovekicher/omnichat/style.css";
import ActivityGroupPanel from "../components/test-chat/ActivityGroupPanel.vue";
import ActivityPanel from "../components/test-chat/ActivityPanel.vue";
import ChatComposer from "../components/test-chat/ChatComposer.vue";
import ChatPreviewDrawer from "../components/test-chat/ChatPreviewDrawer.vue";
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
const previewOpen = ref(false);
const replayEnabled = isChatReplayEnabled();
const replayOpen = ref(false);

const selection = useChatSelection(candidates, () => session.controller.value !== null);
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
});

const { active, pickModel, pickProtocol, selected, setThinking, thinkingOverride } =
  selection;
const {
  applyReplayEvent,
  controller,
  currentUser,
  draft,
  error,
  isActivityExpanded,
  isGroupExpanded,
  lastSentMeta,
  messages,
  nowTick,
  operations,
  replayPresetInstant,
  resetConversation,
  startReplay,
  statusText,
  stop,
  submit,
  toggleActivity,
  toggleGroup,
  users,
} = session;

const backendKey = computed(() =>
  candidates.value
    ? `${candidates.value.instanceId}:${candidates.value.contextId}`
    : "loading",
);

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

let stopEvents: undefined | (() => void);
onMounted(() => {
  window.addEventListener("pagehide", session.cancel);
  void loadCandidates();
  stopEvents = service.subscribe(event => {
    if (
      event.resync ||
      event.reasons.includes("bindings") ||
      event.reasons.includes("catalogs") ||
      event.reasons.includes("model-settings")
    ) {
      void loadCandidates();
    }
  });
});

onBeforeUnmount(() => {
  session.cancel();
  window.removeEventListener("pagehide", session.cancel);
  stopEvents?.();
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
        <p>支持连续追问，每轮由模型服务直接回复并可使用其内置工具。</p>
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
          v-if="messages.length"
          type="button"
          class="outline-action"
          @click="resetConversation">
          新对话
        </button>
        <button
          type="button"
          class="outline-action"
          :aria-expanded="previewOpen"
          :disabled="!active"
          @click="previewOpen = !previewOpen">
          环境与请求预览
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
      :disabled="Boolean(controller)"
      @close="replayOpen = false"
      @start="startReplay($event)"
      @event="(preset, index, ts) => applyReplayEvent(preset, index, ts)"
      @instant="replayPresetInstant($event)"
      @reset="resetConversation" />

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
        <span v-if="statusText" class="setting-hint" role="status">{{ statusText }}</span>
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
          :key="backendKey"
          :model-value="messages"
          :current-user="currentUser"
          :users="users"
          :operations="operations"
          :send-disabled="blocked || Boolean(controller)">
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
          <template #input="{ context }">
            <ChatComposer
              v-model:draft="draft"
              :accounts="candidates?.accounts ?? []"
              :selected="selected"
              :active-account="active?.account ?? null"
              :active-model="active?.model ?? null"
              :active-endpoint="active?.endpoint ?? null"
              :thinking-override="thinkingOverride"
              :streaming="Boolean(controller)"
              :blocked="blocked"
              :refreshing-accounts="refreshingAccounts"
              @select-model="pickModel"
              @select-protocol="pickProtocol"
              @update:thinking-override="setThinking"
              @refresh-account="refreshAccountCatalog($event.accountId)"
              @submit="submit(context)"
              @stop="stop" />
          </template>
        </OmniChat>
      </OmniChatApp>
    </div>
  </section>
</template>

<style scoped>
.graph-chat {
  max-width: 1050px;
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
</style>
