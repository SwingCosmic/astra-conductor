<script setup lang="ts">
import { ref, shallowRef, watch } from "vue";
import type {
  ChatCandidatesSnapshot,
  ChatThinkingOverride,
  PrepareChatResult,
} from "@astra-conductor/contract/graph-agent";
import { useGraphService } from "../../services/graph-agent-service";
import type { ResolvedChatTarget } from "./use-chat-selection";

const props = defineProps<{
  open: boolean;
  snapshot: ChatCandidatesSnapshot | null;
  active: ResolvedChatTarget | null;
  thinking: ChatThinkingOverride | null;
}>();

const emit = defineEmits<{ close: [] }>();

const service = useGraphService();
const previewData = shallowRef<PrepareChatResult | null>(null);
const previewLoading = ref(false);
const previewError = ref("");
let previewSeq = 0;

/** 只读脱敏预览，零上游调用；展开期间选择或思考覆盖变化时自动重新编译。 */
async function loadPreview() {
  const snap = props.snapshot;
  const target = props.active;
  if (!snap || !target) {
    previewData.value = null;
    previewError.value = "";
    return;
  }
  const seq = ++previewSeq;
  previewLoading.value = true;
  previewError.value = "";
  try {
    const res = await service.prepareChat({
      instanceId: snap.instanceId,
      contextId: snap.contextId,
      expectedSettingsRevision: snap.settingsRevision,
      expectedBindingRevision: target.endpoint.bindingRevision,
      selection: {
        providerId: target.account.providerId,
        accountId: target.account.accountId,
        modelId: target.model.modelId,
        protocol: target.endpoint.protocol,
      },
      ...(props.thinking ? { thinking: props.thinking } : {}),
      previewOnly: true,
    });
    if (seq !== previewSeq) return;
    if (!res.ok) {
      previewError.value = res.error.message;
      previewData.value = null;
    } else {
      previewData.value = res.value;
    }
  } catch (err) {
    if (seq === previewSeq) {
      previewError.value = err instanceof Error ? err.message : "生成请求预览失败";
      previewData.value = null;
    }
  } finally {
    if (seq === previewSeq) previewLoading.value = false;
  }
}

watch(
  [() => props.open, () => props.active, () => props.thinking],
  ([isOpen]) => {
    if (isOpen) void loadPreview();
  },
  { immediate: true },
);
</script>

<template>
  <aside v-if="open" class="preview-drawer" aria-label="环境与请求预览">
    <header class="preview-drawer-header">
      <div>
        <strong>环境与请求预览</strong>
        <span class="setting-hint"
          >只读脱敏预览 · 零上游调用 · 单状态头 X-GraphAgent-Prepare-Id</span
        >
      </div>
      <div class="preview-drawer-actions">
        <button
          type="button"
          class="outline-action"
          :disabled="previewLoading || !active"
          @click="loadPreview">
          刷新预览
        </button>
        <button type="button" class="outline-action" @click="emit('close')">收起</button>
      </div>
    </header>
    <p v-if="previewLoading" class="setting-hint preview-status">正在编译预览…</p>
    <p v-else-if="previewError" class="form-message" role="alert">{{ previewError }}</p>
    <div v-else-if="previewData" class="preview-grid">
      <section class="preview-section">
        <h3>Chat 系统提示词</h3>
        <pre>{{ previewData.systemPrompt }}</pre>
      </section>
      <section class="preview-section">
        <h3>宿主环境快照</h3>
        <pre>{{ JSON.stringify(previewData.environment, null, 2) }}</pre>
      </section>
      <section
        v-if="previewData.serverTools"
        class="preview-section preview-section-wide">
        <h3>本轮服务端工具</h3>
        <div class="setting-hint">
          这里列出本轮已知工具。模型服务也可能通过自身提示词提供其他工具。
        </div>
        <p v-if="!previewData.serverTools.matched.length" class="setting-hint">
          当前配置没有匹配的工具
        </p>
        <div
          v-for="tool in previewData.serverTools.matched"
          :key="tool.name"
          class="tool-row">
          <strong>{{ tool.label || tool.name }}</strong>
          <code v-if="tool.label">{{ tool.name }}</code>
          <span>{{
            tool.activation === "automatic" ? "上游自动提供" : "随请求声明"
          }}</span>
        </div>
        <details v-if="previewData.serverTools.excluded.length" class="setting-hint">
          <summary>
            本轮未采用的配置（{{ previewData.serverTools.excluded.length }}）
          </summary>
          <div v-for="tool in previewData.serverTools.excluded" :key="tool.name">
            {{ tool.name }} · {{ tool.reason }}
          </div>
        </details>
      </section>
      <section class="preview-section preview-section-wide">
        <h3>
          原生请求体模板（{{ previewData.method }} {{ previewData.relativePath }} · 模型
          {{ previewData.upstreamModelId }}）
        </h3>
        <pre>{{ JSON.stringify(previewData.body, null, 2) }}</pre>
      </section>
    </div>
  </aside>
</template>

<style scoped>
.preview-drawer {
  margin-bottom: 14px;
  padding: 14px 16px;
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  background: var(--surface-subtle);
}
.preview-drawer-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  margin-bottom: 10px;
}
.preview-drawer-header > div {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.preview-drawer-actions {
  display: flex;
  gap: 8px;
}
.preview-status {
  margin: 4px 0;
}
.preview-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
.preview-section {
  background: var(--surface);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  padding: 10px 12px;
  min-width: 0;
}
.preview-section-wide {
  grid-column: 1 / -1;
}
.tool-row,
.preview-section details {
  font-size: 12px;
  line-height: 1.8;
  overflow-wrap: anywhere;
  color: var(--text-secondary);
}
.tool-row {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.preview-section summary {
  cursor: pointer;
}
.preview-section h3 {
  margin: 0 0 6px;
  font-size: 12px;
  color: var(--text-secondary);
}
.preview-section pre {
  margin: 0;
  max-height: 220px;
  overflow: auto;
  font-size: 12px;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-word;
}
</style>
