<script setup lang="ts">
import { computed } from "vue";
import {
  AppIcon,
  ChevronIcon,
  CollapsiblePanel,
  type BuiltinIconName,
} from "@astra-conductor/shared-ui";
import type { Activity } from "./chat-content";
import { formatWorkDuration } from "./chat-duration";
import { resolveToolMeta } from "./chat-tool-meta";

const props = defineProps<{
  activity: Activity;
  expanded: boolean;
  nowMs?: number;
}>();
defineEmits<{ toggle: [] }>();

const stateLabels: Record<string, string> = {
  pending: "等待中",
  running: "进行中",
  completed: "已完成",
  failed: "失败",
  cancelled: "已中止",
  incomplete: "未收到结果",
};

const toolMeta = computed(() =>
  props.activity.kind === "tool" ? resolveToolMeta(props.activity.name) : null,
);

const leadingIcon = computed<BuiltinIconName>(() => {
  if (props.activity.state === "running" || props.activity.state === "pending") {
    return "loader";
  }
  if (props.activity.state === "failed") return "alert-circle";
  if (props.activity.kind === "reasoning") return "sparkles";
  return toolMeta.value?.icon ?? "wrench";
});

const reasoningDurationMs = computed(() => {
  if (props.activity.kind !== "reasoning") return 1000;
  if (props.activity.state === "running") {
    const start = props.activity.startedAt ?? props.nowMs ?? Date.now();
    const current = props.nowMs ?? Date.now();
    return Math.max(1000, current - start);
  }
  if (typeof props.activity.durationMs === "number") {
    return Math.max(1000, props.activity.durationMs);
  }
  if (
    typeof props.activity.startedAt === "number" &&
    typeof props.activity.endedAt === "number"
  ) {
    return Math.max(1000, props.activity.endedAt - props.activity.startedAt);
  }
  return 1000;
});

const formattedReasoningDuration = computed(() =>
  formatWorkDuration(reasoningDurationMs.value),
);

const showStateSuffix = computed(
  () => props.activity.state !== "completed" && props.activity.state !== "running",
);
</script>

<template>
  <CollapsiblePanel
    variant="plain"
    :open="expanded"
    class="ai-activity"
    :class="'ai-activity--' + activity.state"
    :data-kind="activity.kind"
    :data-tool-origin="activity.kind === 'tool' ? activity.origin : undefined"
    :data-tool-name="activity.kind === 'tool' ? activity.name : undefined">
    <template #header="{ panelId }">
      <button
        type="button"
        class="ai-activity__summary"
        :aria-expanded="expanded"
        :aria-controls="panelId"
        @click="$emit('toggle')">
        <AppIcon
          :name="leadingIcon"
          :size="14"
          class="ai-activity__icon"
          :class="{
            'is-spinning': activity.state === 'running' || activity.state === 'pending',
            'is-error': activity.state === 'failed',
          }" />

        <template v-if="activity.kind === 'reasoning'">
          <span
            class="ai-activity__title"
            :class="{ 'is-running': activity.state === 'running' }">
            {{ activity.state === "running" ? "思考中" : "思考" }}
          </span>
          <span class="ai-activity__meta tabular-nums">
            <template v-if="activity.state === 'running'">
              已持续
              <span :key="formattedReasoningDuration" class="duration-roll">{{
                formattedReasoningDuration
              }}</span>
            </template>
            <template v-else>持续了 {{ formattedReasoningDuration }}</template>
          </span>
        </template>

        <template v-else>
          <span
            class="ai-activity__title"
            :class="{ 'is-running': activity.state === 'running' }">
            {{ toolMeta?.label ?? activity.name }}
          </span>
          <span v-if="activity.sources.length" class="ai-activity__meta tabular-nums">
            {{ activity.sources.length }} 个来源
          </span>
          <span v-else-if="activity.state === 'running'" class="ai-activity__meta">
            进行中…
          </span>
        </template>

        <span v-if="showStateSuffix" class="ai-activity__state">
          {{ stateLabels[activity.state] }}
        </span>
        <ChevronIcon :collapsed="!expanded" class="ai-activity__chevron" />
      </button>
    </template>

    <div class="ai-activity__rail">
      <div v-if="activity.kind === 'reasoning'" class="ai-activity__thought">
        {{ activity.text || "接口报告了思考活动，但未提供可展示的文字。" }}
      </div>
      <div v-else class="ai-activity__result">
        <div v-if="activity.text" class="ai-activity__detail">{{ activity.text }}</div>
        <div v-else-if="!activity.sources.length" class="ai-activity__detail">
          {{
            activity.state === "running" || activity.state === "pending"
              ? "正在等待工具结果…"
              : "未返回可展示的工具摘要。"
          }}
        </div>
        <div v-if="activity.purged" class="ai-activity__purged">
          原始详情已归档清理，仅保留公开摘要。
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
    </div>
  </CollapsiblePanel>
</template>

<style scoped>
.ai-activity {
  min-width: 0;
  max-width: 100%;
  border: 0;
  border-radius: 0;
  background: transparent;
}
.ai-activity__summary {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  max-width: 100%;
  min-height: 26px;
  padding: 2px 0;
  border: 0;
  background: transparent;
  font: inherit;
  font-size: 13px;
  line-height: 22px;
  text-align: left;
  cursor: pointer;
  color: var(--text-muted);
  transition: color 120ms ease;
}
.ai-activity__summary:hover {
  color: var(--text-primary);
}
.ai-activity__summary:focus-visible {
  outline: 2px solid var(--brand-accent);
  outline-offset: 2px;
  border-radius: var(--radius-xs);
}
.ai-activity__icon {
  color: inherit;
}
.ai-activity__icon.is-spinning {
  color: var(--brand-accent);
  animation: ai-activity-spin 0.9s linear infinite;
}
.ai-activity__icon.is-error {
  color: var(--status-danger-fg);
}
.ai-activity__title {
  flex: 0 0 auto;
  white-space: nowrap;
}
.ai-activity__title.is-running {
  color: var(--text-primary);
  animation: ai-activity-pulse 1.6s ease-in-out infinite;
}
.ai-activity__meta {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  color: var(--text-subtle);
}
.ai-activity__state {
  flex: 0 0 auto;
  font-size: 12px;
  color: var(--text-subtle);
}
.ai-activity--failed .ai-activity__state,
.ai-activity--failed .ai-activity__title {
  color: var(--status-danger-fg);
}
.ai-activity__chevron {
  flex: 0 0 auto;
  color: var(--text-subtle);
  opacity: 0;
  transition:
    opacity 140ms ease,
    transform 160ms ease;
}
.ai-activity__summary:hover .ai-activity__chevron,
.ai-activity__summary:focus-visible .ai-activity__chevron,
.ai-activity__summary[aria-expanded="true"] .ai-activity__chevron {
  opacity: 0.85;
}
.ai-activity__rail {
  position: relative;
  margin-left: 7px;
  padding: 2px 0 4px 15px;
}
.ai-activity__rail::before {
  content: "";
  position: absolute;
  top: 2px;
  bottom: 4px;
  left: 0;
  width: 1px;
  background: var(--border);
}
.ai-activity__thought,
.ai-activity__result {
  max-height: 220px;
  overflow-y: auto;
  font-size: 12.5px;
  line-height: 1.65;
  color: var(--text-muted);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.ai-activity__purged {
  margin-top: 4px;
  font-size: 11.5px;
  color: var(--text-subtle);
}
.ai-activity__result a {
  display: grid;
  color: var(--brand-text);
  margin-top: 3px;
  font-size: 12px;
  text-decoration: none;
}
.ai-activity__result a:hover {
  text-decoration: underline;
}
.duration-roll {
  display: inline-block;
  animation: ai-duration-roll 180ms ease-out;
}

@keyframes ai-activity-spin {
  to {
    transform: rotate(360deg);
  }
}
@keyframes ai-activity-pulse {
  0%,
  100% {
    opacity: 0.65;
  }
  50% {
    opacity: 1;
  }
}
@keyframes ai-duration-roll {
  from {
    transform: translateY(40%);
    opacity: 0;
  }
  to {
    transform: translateY(0);
    opacity: 1;
  }
}
@media (prefers-reduced-motion: reduce) {
  .ai-activity__icon.is-spinning,
  .ai-activity__title.is-running,
  .duration-roll {
    animation: none;
  }
}
</style>
