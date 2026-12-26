<script setup lang="ts">
import { AppIcon, ChevronIcon, CollapsiblePanel } from "@astra-conductor/shared-ui";
import type { Activity } from "./chat-content";
defineProps<{ activity: Activity; expanded: boolean }>();
defineEmits<{ toggle: [] }>();
const labels = {
  running: "进行中",
  completed: "已完成",
  failed: "失败",
  cancelled: "已中止",
  incomplete: "未收到结果",
};
const toolNames: Record<string, string> = {
  web_search: "联网搜索",
  web_fetch: "网页读取",
  web_extractor: "网页读取",
  web_search_image: "以文搜图",
  image_search: "以图搜图",
  code_execution: "服务端代码执行",
  code_interpreter: "代码解释器",
  file_search: "服务端文件搜索",
  image_generation: "图片生成",
  server_tool: "服务端工具",
  citations: "引用来源",
};
</script>
<template>
  <CollapsiblePanel
    variant="plain"
    :open="expanded"
    class="ai-activity"
    :class="'ai-activity--' + activity.state"
    :data-kind="activity.kind">
    <template #header="{ panelId }">
      <button
        type="button"
        class="ai-activity__summary"
        :aria-expanded="expanded"
        :aria-controls="panelId"
        @click="$emit('toggle')">
        <AppIcon
          :name="
            activity.kind === 'server-tool' &&
            (activity.name.includes('search') || activity.name.startsWith('web_'))
              ? 'search'
              : 'sparkles'
          "
          :size="15" />
        <span v-if="activity.kind === 'reasoning'">思考过程</span>
        <template v-else>
          <span>{{
            Object.hasOwn(toolNames, activity.name)
              ? toolNames[activity.name]
              : activity.name
          }}</span>
          <span v-if="activity.sources.length" class="ai-activity__count"
            >{{ activity.sources.length }} 个来源</span
          >
        </template>
        <small>{{ labels[activity.state] }}</small>
        <ChevronIcon :collapsed="!expanded" />
      </button>
    </template>
    <div v-if="activity.kind === 'reasoning'" class="ai-activity__thought">
      {{ activity.text || "接口报告了思考活动，但未提供可展示的文字。" }}
    </div>
    <div v-else class="ai-activity__result">
      <div v-if="activity.text">{{ activity.text }}</div>
      <div v-else-if="!activity.sources.length">
        {{
          activity.state === "running"
            ? "正在等待服务端结果…"
            : "服务端未返回可展示的详情。"
        }}
      </div>
      <a
        v-for="source in activity.sources"
        :key="source.url"
        :href="source.url"
        target="_blank"
        rel="noopener noreferrer">
        <strong v-if="source.title">{{ source.title }}</strong>
        <span>{{ source.url }}</span>
      </a>
    </div>
  </CollapsiblePanel>
</template>
<style scoped>
.ai-activity {
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--surface);
  overflow: hidden;
}
.ai-activity__summary {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  width: 100%;
  padding: 0.55rem 0.8rem;
  border: 0;
  font: inherit;
  font-size: 13px;
  cursor: pointer;
  color: var(--text-primary);
  background: var(--brand-selected);
}
.ai-activity__summary small {
  margin-left: auto;
  color: var(--text-muted);
}
.ai-activity__count {
  color: var(--text-muted);
  font-size: 12px;
}
.ai-activity--failed small {
  color: var(--status-danger-fg);
}
.ai-activity__result a {
  display: grid;
  color: var(--brand-text);
  margin-top: 4px;
  font-size: 12px;
  text-decoration: none;
}
.ai-activity__result a:hover {
  text-decoration: underline;
}
.ai-activity__thought,
.ai-activity__result {
  padding: 0.7rem 0.9rem;
  color: var(--text-secondary);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  line-height: 1.7;
}
</style>
