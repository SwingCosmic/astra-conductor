<script setup lang="ts">
import SidebarConversationList from "./SidebarConversationList.vue";
import SidebarProjectsPlaceholder from "./SidebarProjectsPlaceholder.vue";
import { useChatWorkspace } from "./use-chat-workspace.js";

defineProps<{
  isChatActive: boolean;
}>();

const emit = defineEmits<{
  selectConversation: [conversationId: string];
}>();

const workspace = useChatWorkspace();
</script>

<template>
  <SidebarConversationList
    :conversations="workspace.session.conversations.value"
    :active-conversation-id="workspace.session.activeConversationId.value"
    :is-chat-active="isChatActive"
    :loading="workspace.session.conversationsLoading.value"
    :saving="workspace.savingConversation.value"
    :context-key="workspace.candidates.value?.contextId"
    @select="emit('selectConversation', $event)"
    @rename="(id, title) => void workspace.renameConversation(id, title)"
    @delete="id => void workspace.deleteConversation(id)" />
  <SidebarProjectsPlaceholder />
</template>
