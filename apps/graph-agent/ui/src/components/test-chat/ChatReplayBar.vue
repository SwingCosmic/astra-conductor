<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from "vue";
import {
  CHAT_REPLAY_PRESETS,
  findChatReplayPreset,
  type ChatReplayPreset,
} from "./chat-replay";

const props = defineProps<{
  open: boolean;
  disabled: boolean;
}>();

const emit = defineEmits<{
  close: [];
  start: [preset: ChatReplayPreset];
  event: [preset: ChatReplayPreset, index: number, nowMs: number];
  instant: [preset: ChatReplayPreset];
  reset: [];
}>();

const presetId = ref(CHAT_REPLAY_PRESETS[0]!.id);
const speed = ref(2);
const cursor = ref(0);
const playing = ref(false);
let timerId: ReturnType<typeof setTimeout> | null = null;

const preset = computed(() => findChatReplayPreset(presetId.value));

function clearTimer() {
  if (timerId !== null) {
    clearTimeout(timerId);
    timerId = null;
  }
}

function stopPlayback() {
  playing.value = false;
  clearTimer();
}

function resetReplay() {
  stopPlayback();
  cursor.value = 0;
  emit("reset");
}

function stepOnce() {
  if (props.disabled) return false;
  const active = preset.value;
  if (cursor.value === 0) {
    emit("start", active);
  }
  if (cursor.value >= active.events.length) {
    stopPlayback();
    return false;
  }
  const index = cursor.value++;
  emit("event", active, index, Date.now());
  if (cursor.value >= active.events.length) {
    stopPlayback();
    return false;
  }
  return true;
}

function scheduleNext() {
  if (!playing.value) return;
  const active = preset.value;
  if (cursor.value >= active.events.length) {
    stopPlayback();
    return;
  }
  const nextEvent = active.events[cursor.value]!;
  const wait = Math.max(80, Math.round(nextEvent.delayMs / speed.value));
  timerId = setTimeout(() => {
    timerId = null;
    if (!playing.value) return;
    if (stepOnce() && playing.value) {
      scheduleNext();
    }
  }, wait);
}

function togglePlay() {
  if (props.disabled) return;
  if (playing.value) {
    stopPlayback();
    return;
  }
  if (cursor.value >= preset.value.events.length) {
    cursor.value = 0;
  }
  playing.value = true;
  if (cursor.value === 0) {
    if (!stepOnce()) return;
  }
  scheduleNext();
}

function runInstant() {
  if (props.disabled) return;
  stopPlayback();
  cursor.value = preset.value.events.length;
  emit("instant", preset.value);
}

function onPresetChange() {
  stopPlayback();
  cursor.value = 0;
}

onBeforeUnmount(clearTimer);
</script>

<template>
  <section
    v-if="open"
    class="chat-replay-bar"
    aria-label="开发测试数据回放"
    data-testid="chat-replay-bar">
    <div class="replay-group">
      <span class="replay-badge">DEV / TEST</span>
      <select
        v-model="presetId"
        class="replay-select"
        aria-label="选择回放剧本"
        :disabled="disabled"
        @change="onPresetChange">
        <option v-for="item in CHAT_REPLAY_PRESETS" :key="item.id" :value="item.id">
          {{ item.label }}
        </option>
      </select>
      <select
        v-model.number="speed"
        class="replay-select replay-speed"
        aria-label="回放倍速"
        :disabled="disabled">
        <option :value="1">1x</option>
        <option :value="2">2x</option>
        <option :value="4">4x</option>
      </select>
    </div>

    <div class="replay-actions">
      <button
        type="button"
        class="outline-action"
        :disabled="disabled"
        @click="togglePlay">
        {{ playing ? "暂停回放" : "流式回放" }}
      </button>
      <button
        type="button"
        class="outline-action"
        :disabled="disabled"
        @click="
          stopPlayback();
          stepOnce();
        ">
        单步推进
      </button>
      <button
        type="button"
        class="outline-action"
        :disabled="disabled"
        @click="runInstant">
        一键渲染历史
      </button>
      <button
        type="button"
        class="outline-action"
        :disabled="disabled"
        @click="resetReplay">
        重置
      </button>
      <span class="replay-progress tabular-nums">
        {{ cursor }} / {{ preset.events.length }}
      </span>
      <button
        type="button"
        class="ghost-action"
        aria-label="关闭回放面板"
        @click="emit('close')">
        收起
      </button>
    </div>
  </section>
</template>

<style scoped>
.chat-replay-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  padding: 8px 14px;
  margin-bottom: 10px;
  border: 1px dashed var(--border-control);
  border-radius: var(--radius-md);
  background: var(--surface-subtle);
  font-size: 12.5px;
}
.replay-group,
.replay-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.replay-badge {
  padding: 2px 6px;
  border-radius: var(--radius-xs);
  background: var(--brand-soft);
  color: var(--brand-text);
  font-size: 11px;
  font-weight: 600;
}
.replay-select {
  height: var(--control-h-sm);
  padding: 0 8px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-control);
  background: var(--surface);
  color: var(--text-primary);
  font-size: 12.5px;
}
.replay-speed {
  width: 60px;
}
.replay-progress {
  font-size: 12px;
  color: var(--text-muted);
  padding: 0 4px;
}
</style>
