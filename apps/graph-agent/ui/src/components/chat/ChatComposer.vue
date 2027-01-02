<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type {
  ChatCandidateAccount,
  ChatCandidateEndpoint,
  ChatCandidateModel,
  ChatThinkingOverride,
  ConversationUsageSummary,
  ModelSelection,
  NativeChatProtocol,
} from "@astra-conductor/contract/graph-agent";
import { AppIcon, BrandGlyph, getIconAssetMeta } from "@astra-conductor/shared-ui";
import ChatModelPicker from "./ChatModelPicker.vue";
import ChatThinkingControl from "./ChatThinkingControl.vue";
import ChatUsagePopover from "./ChatUsagePopover.vue";
import ChatUsageRing from "./ChatUsageRing.vue";
import { buildEmptyDraftUsageSummary } from "./chat-usage.js";

type SelectedModelRef = Omit<ModelSelection, "protocol">;

const props = defineProps<{
  draft: string;
  accounts: readonly ChatCandidateAccount[];
  selected: SelectedModelRef | null;
  activeAccount: ChatCandidateAccount | null;
  activeModel: ChatCandidateModel | null;
  activeEndpoint: ChatCandidateEndpoint | null;
  thinkingOverride: ChatThinkingOverride | null;
  streaming: boolean;
  blocked: boolean;
  refreshingAccounts: Readonly<Record<string, boolean>>;
  usageSummary?: ConversationUsageSummary | null;
  usageLoading?: boolean;
}>();

const emit = defineEmits<{
  "update:draft": [value: string];
  selectModel: [account: ChatCandidateAccount, model: ChatCandidateModel];
  selectProtocol: [protocol: NativeChatProtocol];
  "update:thinkingOverride": [value: ChatThinkingOverride | null];
  refreshAccount: [account: ChatCandidateAccount];
  openUsage: [];
  submit: [];
  stop: [];
}>();

type PopoverKind = "model" | "protocol" | "thinking" | "usage";

const openPopover = ref<PopoverKind | null>(null);
const textarea = ref<HTMLTextAreaElement>();
const usageAnchorEl = ref<HTMLElement | null>(null);

const resolvedUsageSummary = computed<ConversationUsageSummary>(
  () => props.usageSummary ?? buildEmptyDraftUsageSummary(props.activeEndpoint),
);

const activeProtocolIcon = computed(() =>
  getIconAssetMeta(props.activeEndpoint?.protocolFamily),
);
const protocolOptions = computed(() =>
  (props.activeModel?.endpoints ?? []).map(ep => ({
    ep,
    icon: getIconAssetMeta(ep.protocolFamily),
  })),
);

watch(
  () => props.streaming,
  isStreaming => {
    if (isStreaming && openPopover.value !== "usage") {
      openPopover.value = null;
    }
  },
);

watch(
  () => props.draft,
  val => {
    if (!val && textarea.value) {
      textarea.value.style.height = "auto";
    }
  },
);

function togglePopover(kind: PopoverKind) {
  if (kind !== "usage" && props.streaming) return;
  const next = openPopover.value === kind ? null : kind;
  openPopover.value = next;
  if (next === "usage") emit("openUsage");
}

function closePopovers() {
  openPopover.value = null;
}

function handleDocumentClick() {
  if (openPopover.value) closePopovers();
}

function handleDocumentKeydown(event: KeyboardEvent) {
  if (event.key === "Escape" && openPopover.value) {
    closePopovers();
  }
}

function onSelectModel(account: ChatCandidateAccount, model: ChatCandidateModel) {
  emit("selectModel", account, model);
  openPopover.value = null;
}

function onSelectProtocol(protocol: NativeChatProtocol) {
  emit("selectProtocol", protocol);
  openPopover.value = null;
}

function onTextareaInput(event: Event) {
  const el = event.target as HTMLTextAreaElement;
  emit("update:draft", el.value);
  // 高度随内容增长，上限由样式的 max-height 约束。
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight}px`;
}

/** Enter 发送、Shift+Enter 换行；输入法组合期间的 Enter 不发送。 */
function onComposerKeydown(event: KeyboardEvent) {
  if (
    event.key !== "Enter" ||
    event.shiftKey ||
    event.isComposing ||
    event.keyCode === 229
  )
    return;
  event.preventDefault();
  emit("submit");
}

onMounted(() => {
  document.addEventListener("click", handleDocumentClick);
  document.addEventListener("keydown", handleDocumentKeydown);
});

onBeforeUnmount(() => {
  document.removeEventListener("click", handleDocumentClick);
  document.removeEventListener("keydown", handleDocumentKeydown);
});
</script>

<template>
  <form class="ai-composer-wrap" @submit.prevent="emit('submit')">
    <div class="ai-composer">
      <textarea
        ref="textarea"
        :value="draft"
        aria-label="消息草稿"
        placeholder="输入问题…"
        rows="2"
        maxlength="16384"
        @input="onTextareaInput"
        @keydown="onComposerKeydown" />
      <div class="ai-composer-toolbar">
        <div class="composer-controls">
          <ChatModelPicker
            :accounts="accounts"
            :selected="selected"
            :active-account="activeAccount"
            :active-model="activeModel"
            :open="openPopover === 'model'"
            :disabled="streaming"
            :refreshing-accounts="refreshingAccounts"
            @toggle="togglePopover('model')"
            @select="onSelectModel"
            @refresh="emit('refreshAccount', $event)" />

          <!-- Protocol endpoint selector (collapsed to protocol-family icon dropdown) -->
          <div v-if="activeModel && activeEndpoint" class="composer-popover-anchor">
            <button
              type="button"
              class="composer-pill protocol-icon-trigger"
              :disabled="streaming"
              :aria-expanded="openPopover === 'protocol'"
              :title="`${activeEndpoint.label} (${activeEndpoint.relativePath})`"
              aria-label="选择协议端点"
              @click.stop="togglePopover('protocol')">
              <BrandGlyph
                v-if="activeProtocolIcon"
                :icon="activeProtocolIcon"
                class="pill-brand-icon" />
              <AppIcon name="chevron-down" :size="12" />
            </button>

            <div
              v-if="openPopover === 'protocol'"
              class="composer-popover protocol-popover"
              role="menu"
              aria-label="协议端点列表"
              @click.stop>
              <button
                v-for="{ ep, icon } in protocolOptions"
                :key="ep.protocol"
                type="button"
                class="protocol-option"
                :class="{ 'is-selected': ep.protocol === activeEndpoint.protocol }"
                @click="onSelectProtocol(ep.protocol)">
                <BrandGlyph v-if="icon" :icon="icon" class="row-brand-icon" />
                <span class="protocol-option-copy">
                  <strong>{{ ep.label }}</strong>
                  <small>{{ ep.relativePath }}</small>
                </span>
                <AppIcon
                  v-if="ep.protocol === activeEndpoint.protocol"
                  name="check"
                  :size="14"
                  class="row-check" />
              </button>
            </div>
          </div>

          <!-- Thinking effort control; hidden for none / native-state / unknown reasoning modes -->
          <ChatThinkingControl
            v-if="activeEndpoint?.reasoningMode === 'effort'"
            :endpoint="activeEndpoint"
            :override="thinkingOverride"
            :open="openPopover === 'thinking'"
            :streaming="streaming"
            @toggle="togglePopover('thinking')"
            @update:override="emit('update:thinkingOverride', $event)" />
        </div>

        <div class="composer-right">
          <small class="composer-shortcut">Enter 发送 · Shift + Enter 换行</small>
          <div ref="usageAnchorEl" class="composer-popover-anchor">
            <ChatUsageRing
              :summary="resolvedUsageSummary"
              :open="openPopover === 'usage'"
              @toggle="togglePopover('usage')" />
            <ChatUsagePopover
              :open="openPopover === 'usage'"
              :summary="resolvedUsageSummary"
              :streaming="streaming"
              :loading="usageLoading"
              :anchor-el="usageAnchorEl"
              @close="closePopovers" />
          </div>
          <button
            v-if="streaming"
            class="ai-send-button"
            type="button"
            aria-label="停止回复"
            title="停止回复"
            @click="emit('stop')">
            <AppIcon name="stop" :size="15" />
          </button>
          <button
            v-else
            class="ai-send-button"
            :disabled="blocked || !draft.trim()"
            aria-label="发送消息"
            title="发送消息">
            <AppIcon name="arrow-up" :size="18" :stroke-width="2.1" />
          </button>
        </div>
      </div>
    </div>
  </form>
</template>

<style scoped>
.ai-composer-wrap {
  padding: 10px 20px 16px;
}
.ai-composer {
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  background: var(--surface);
  box-shadow: var(--shadow-card);
}
.ai-composer:focus-within {
  border-color: var(--brand-accent);
}
.ai-composer textarea {
  width: 100%;
  display: block;
  min-height: 64px;
  max-height: 200px;
  resize: none;
  padding: 4px;
  border: 0;
  outline: 0;
  background: transparent;
  color: var(--text-primary);
  font: inherit;
  line-height: 1.6;
}
.ai-composer-toolbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  padding-top: 6px;
  color: var(--text-muted);
}
.composer-controls {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.composer-right {
  display: flex;
  align-items: center;
  gap: 10px;
}
.protocol-icon-trigger {
  padding: 0 8px;
}
.pill-brand-icon,
.row-brand-icon {
  width: 15px;
  height: 15px;
}
.protocol-popover {
  min-width: 240px;
  padding: 6px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.protocol-option {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 9px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--text-primary);
  text-align: left;
  cursor: pointer;
}
.protocol-option:hover,
.protocol-option.is-selected {
  background: var(--surface-subtle);
}
.protocol-option-copy {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.protocol-option-copy strong {
  font-size: 13px;
  font-weight: 500;
}
.protocol-option-copy small {
  font-size: 11px;
  color: var(--text-muted);
}
.ai-send-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  width: 34px;
  height: 34px;
  border-radius: 50%;
  background: var(--brand-accent);
  color: var(--text-on-brand);
  cursor: pointer;
}
.ai-send-button:hover:not(:disabled) {
  background: var(--brand-hover);
}
.ai-send-button:disabled {
  background: var(--control-disabled-bg);
}
</style>

<!--
  输入区胶囊按钮与弹层的共用样式。ChatModelPicker、ChatThinkingControl 通过相同的类名使用，
  因此这里不加 scoped。
-->
<style>
.composer-popover-anchor {
  position: relative;
}
.composer-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 10px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-subtle);
  color: var(--text-primary);
  font-size: 13px;
  cursor: pointer;
}
.composer-pill:hover:not(:disabled) {
  background: var(--surface-soft);
  border-color: var(--border);
}
.composer-pill:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.pill-label {
  max-width: 200px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.composer-popover {
  position: absolute;
  bottom: calc(100% + 8px);
  left: 0;
  z-index: 40;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--surface);
  box-shadow: var(--shadow-popover);
  color: var(--text-primary);
}
.row-check {
  color: var(--brand-accent);
}
</style>
