<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import type { ConversationListItem } from "@astra-conductor/contract/graph-agent";
import {
  ActionButton,
  AppIcon,
  DropdownMenu,
  FormDialog,
  type DropdownMenuItem,
} from "@astra-conductor/shared-ui";

const props = defineProps<{
  conversations: readonly ConversationListItem[];
  activeConversationId: string | null;
  isChatActive: boolean;
  loading: boolean;
  saving: boolean;
  contextKey?: string;
}>();

const emit = defineEmits<{
  select: [conversationId: string];
  rename: [conversationId: string, title: string];
  delete: [conversationId: string];
}>();

const groupOpen = ref(true);
const renamingId = ref<string | null>(null);
const renameInput = ref("");
const renameField = ref<HTMLInputElement[] | HTMLInputElement | null>(null);
const pendingDelete = ref<ConversationListItem | null>(null);

watch(
  () => props.contextKey,
  () => {
    renamingId.value = null;
    pendingDelete.value = null;
  },
);

const countLabel = computed(() =>
  props.loading && !props.conversations.length
    ? "加载中…"
    : String(props.conversations.length),
);

function buildMenuItems(item: ConversationListItem): DropdownMenuItem[] {
  return [
    { id: "rename", label: "重命名", icon: "edit" },
    { id: "archive", label: "归档", disabled: true, title: "后续版本开放" },
    {
      id: "delete",
      label: "删除",
      icon: "trash",
      danger: true,
      disabled: item.activityStatus === "running",
      title: item.activityStatus === "running" ? "运行中的会话不可删除" : undefined,
    },
  ];
}

async function handleMenuSelect(item: ConversationListItem, actionId: string) {
  if (actionId === "rename") {
    renamingId.value = item.conversationId;
    renameInput.value = item.title;
    await nextTick();
    const target = Array.isArray(renameField.value)
      ? renameField.value[0]
      : renameField.value;
    target?.focus();
    target?.select();
    return;
  }
  if (actionId === "delete" && item.activityStatus !== "running") {
    pendingDelete.value = item;
  }
}

function cancelRename() {
  renamingId.value = null;
}

function submitRename(conversationId: string) {
  const trimmed = renameInput.value.trim();
  if (!trimmed || props.saving) return;
  renamingId.value = null;
  emit("rename", conversationId, trimmed);
}

function confirmDelete() {
  const item = pendingDelete.value;
  if (!item || props.saving) return;
  pendingDelete.value = null;
  emit("delete", item.conversationId);
}
</script>

<template>
  <section
    class="sb-section"
    aria-label="会话列表"
    data-testid="chat-conversation-sidebar">
    <button
      type="button"
      class="sb-section-head"
      :aria-expanded="groupOpen"
      @click="groupOpen = !groupOpen">
      <AppIcon
        name="chevron-down"
        :size="12"
        class="sb-section-chevron"
        :class="{ 'is-collapsed': !groupOpen }" />
      <span>对话</span>
      <span class="sb-section-meta">{{ countLabel }}</span>
    </button>

    <template v-if="groupOpen">
      <p v-if="!conversations.length && !loading" class="sb-empty">
        发送第一条消息后，会话将保存在这里。
      </p>
      <ul v-else class="sb-conv-list">
        <li v-for="item in conversations" :key="item.conversationId">
          <div
            class="sb-conv-row"
            :class="{
              'is-active':
                (isChatActive && item.conversationId === activeConversationId) ||
                renamingId === item.conversationId,
            }">
            <form
              v-if="renamingId === item.conversationId"
              class="sb-rename-form"
              @submit.prevent="submitRename(item.conversationId)"
              @keydown.esc.stop.prevent="cancelRename">
              <span class="sb-status-slot" aria-hidden="true">
                <AppIcon
                  v-if="item.activityStatus === 'running'"
                  name="loader"
                  :size="12"
                  class="is-spinning sb-status-running" />
                <span
                  v-else-if="item.activityStatus === 'failed'"
                  class="sb-status-dot sb-status-dot--failed" />
              </span>
              <input
                ref="renameField"
                v-model="renameInput"
                class="sb-rename-input"
                aria-label="会话标题"
                maxlength="256"
                required
                @blur="cancelRename" />
            </form>

            <template v-else>
              <button
                type="button"
                class="sb-conv-item"
                :data-conversation-id="item.conversationId"
                :title="item.title || '新对话'"
                data-testid="chat-conversation-item"
                @click="emit('select', item.conversationId)">
                <span class="sb-status-slot" aria-hidden="true">
                  <AppIcon
                    v-if="item.activityStatus === 'running'"
                    name="loader"
                    :size="12"
                    class="is-spinning sb-status-running" />
                  <span
                    v-else-if="item.activityStatus === 'failed'"
                    class="sb-status-dot sb-status-dot--failed" />
                </span>
                <span class="sb-conv-title">{{ item.title || "新对话" }}</span>
              </button>

              <DropdownMenu
                class="sb-conv-more"
                align="right"
                aria-label="会话操作"
                :items="buildMenuItems(item)"
                :disabled="saving"
                @select="void handleMenuSelect(item, $event)" />
            </template>
          </div>
        </li>
      </ul>
    </template>

    <FormDialog
      v-if="pendingDelete"
      title="永久删除此会话？"
      @close="pendingDelete = null">
      <p class="sb-delete-copy">
        永久删除「{{ pendingDelete.title || "新对话" }}」和所有消息？此操作不可恢复。
      </p>
      <div class="sb-delete-actions">
        <ActionButton variant="outline" @click="pendingDelete = null">取消</ActionButton>
        <ActionButton variant="danger" :disabled="saving" @click="confirmDelete">
          确认删除
        </ActionButton>
      </div>
    </FormDialog>
  </section>
</template>

<style scoped>
.sb-section {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.sb-section-head {
  display: flex;
  align-items: center;
  gap: 4px;
  width: 100%;
  padding: 4px 6px;
  border: 0;
  border-radius: var(--radius-xs);
  background: transparent;
  color: var(--text-subtle);
  font: inherit;
  font-size: 11.5px;
  font-weight: 600;
  letter-spacing: 0.02em;
  text-align: left;
  cursor: pointer;
}

.sb-section-head:hover {
  color: var(--text-secondary);
  background: var(--surface-hover);
}

.sb-section-chevron {
  transition: transform 0.14s ease;
}

.sb-section-chevron.is-collapsed {
  transform: rotate(-90deg);
}

.sb-section-meta {
  margin-left: auto;
  font-size: 11px;
  font-weight: 500;
  color: var(--text-subtle);
}

.sb-empty {
  margin: 4px 8px 6px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-muted);
}

.sb-conv-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.sb-conv-row {
  display: flex;
  align-items: center;
  gap: 2px;
  height: 33px;
  padding-right: 3px;
  border-radius: var(--radius-sm);
  transition: background-color 0.12s ease;
}

.sb-conv-row:hover {
  background: var(--surface-hover);
}

.sb-conv-row.is-active {
  background: var(--brand-selected);
}

.sb-conv-item {
  flex: 1 1 auto;
  min-width: 0;
  height: 100%;
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 0 6px 0 8px;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-secondary);
  font: inherit;
  font-size: 12.8px;
  font-weight: 450;
  text-align: left;
  cursor: pointer;
}

.sb-conv-row:hover .sb-conv-item {
  color: var(--text-primary);
}

.sb-conv-row.is-active .sb-conv-item,
.sb-conv-row.is-active:hover .sb-conv-item {
  color: var(--brand-text);
  font-weight: 600;
}

.sb-conv-title {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sb-status-slot {
  display: inline-grid;
  place-items: center;
  flex: 0 0 auto;
  width: 14px;
  height: 14px;
}

.sb-status-running {
  color: var(--brand-accent);
}

.sb-status-dot {
  display: block;
  width: 7px;
  height: 7px;
  border-radius: 50%;
}

.sb-status-dot--failed {
  background: var(--status-danger);
}

.sb-conv-more {
  opacity: 0;
  flex: 0 0 auto;
  transition: opacity 0.12s ease;
}

.sb-conv-row:hover .sb-conv-more,
.sb-conv-row:focus-within .sb-conv-more,
.sb-conv-row.is-active .sb-conv-more,
.sb-conv-more.is-open {
  opacity: 1;
}

.sb-conv-more :deep(.dropdown-trigger) {
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: var(--radius-xs);
  background: transparent;
  color: var(--text-muted);
  display: inline-grid;
  place-items: center;
  cursor: pointer;
}

.sb-conv-more :deep(.dropdown-trigger:hover) {
  background: var(--surface-soft);
  color: var(--text-primary);
}

.sb-rename-form {
  flex: 1 1 auto;
  min-width: 0;
  height: 100%;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 6px 0 8px;
}

.sb-rename-input {
  flex: 1 1 auto;
  min-width: 0;
  height: 24px;
  padding: 0 6px;
  border: 1px solid var(--brand-accent);
  border-radius: var(--radius-xs);
  background: var(--surface);
  color: var(--text-primary);
  font: inherit;
  font-size: 12.5px;
}

.sb-delete-copy {
  margin: 0 0 16px;
  font-size: 13px;
  line-height: 1.6;
  color: var(--text-secondary);
}

.sb-delete-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
</style>
