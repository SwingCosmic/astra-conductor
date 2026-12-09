<script setup lang="ts">
import { computed, onBeforeUnmount, ref, useId, watch } from "vue";
import type { StartupUpgradeStatus } from "@astra-conductor/contract/common";
import ActionButton from "../components/ActionButton.vue";

export interface StartupBrand {
  name: string;
  icon?: string | null;
}

const HOLD_COMPLETED_MS = 350;
const FADE_OUT_MS = 400;

const props = withDefaults(
  defineProps<{
    status: StartupUpgradeStatus;
    brand?: StartupBrand;
    retrying?: boolean;
    showExit?: boolean;
  }>(),
  {
    retrying: false,
    showExit: true,
  },
);

const emit = defineEmits<{
  retry: [];
  switchToPrivate: [];
  exit: [];
  reveal: [];
  dismissed: [];
}>();

const titleId = useId();
const mounted = ref(props.status.phase !== "idle");
const isFadingOut = ref(false);
const iconFailed = ref(false);

let holdTimer: ReturnType<typeof setTimeout> | null = null;
let fadeTimer: ReturnType<typeof setTimeout> | null = null;

function clearTimers(): void {
  if (holdTimer !== null) {
    clearTimeout(holdTimer);
    holdTimer = null;
  }
  if (fadeTimer !== null) {
    clearTimeout(fadeTimer);
    fadeTimer = null;
  }
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

watch(
  () => props.brand?.icon,
  () => {
    iconFailed.value = false;
  },
);

watch(
  () => props.status.phase,
  (phase, prevPhase) => {
    if (phase === "idle") {
      clearTimers();
      isFadingOut.value = false;
      mounted.value = false;
      return;
    }

    if (phase === "completed") {
      if (
        prevPhase === "completed" &&
        (holdTimer !== null || fadeTimer !== null || !mounted.value)
      ) {
        return;
      }
      clearTimers();
      mounted.value = true;
      isFadingOut.value = false;
      holdTimer = setTimeout(() => {
        holdTimer = null;
        emit("reveal");
        if (prefersReducedMotion()) {
          mounted.value = false;
          emit("dismissed");
          return;
        }
        isFadingOut.value = true;
        fadeTimer = setTimeout(() => {
          fadeTimer = null;
          mounted.value = false;
          emit("dismissed");
        }, FADE_OUT_MS);
      }, HOLD_COMPLETED_MS);
      return;
    }

    clearTimers();
    isFadingOut.value = false;
    mounted.value = true;
  },
  { immediate: true },
);

onBeforeUnmount(clearTimers);

const isBlocked = computed(() => props.status.phase === "blocked");
const isFailed = computed(() => props.status.phase === "failed");
const isDone = computed(() => props.status.phase === "completed");

const totalCount = computed(() => Math.max(0, Math.floor(props.status.total)));
const completedCount = computed(() => {
  if (isBlocked.value) return 0;
  if (isDone.value && totalCount.value > 0) return totalCount.value;
  const raw = Math.max(0, Math.floor(props.status.completed));
  return totalCount.value > 0 ? Math.min(raw, totalCount.value) : raw;
});

const displayPercent = computed(() => {
  if (isBlocked.value) return 0;
  if (isDone.value) return 100;
  if (totalCount.value > 0) {
    if (completedCount.value >= totalCount.value) return 100;
    return Math.min(100, Math.max(0, Math.floor((completedCount.value * 100) / totalCount.value)));
  }
  return Math.min(100, Math.max(0, Math.round(props.status.percent)));
});

const progressMax = computed(() => (totalCount.value > 0 ? totalCount.value : 100));
const progressNow = computed(() => {
  if (isBlocked.value) return 0;
  return totalCount.value > 0 ? completedCount.value : displayPercent.value;
});

const progressCountText = computed(() => {
  if (isBlocked.value) return "未开始 · 已拦截";
  if (totalCount.value > 0) {
    return `已更新 ${completedCount.value} / ${totalCount.value} 条 · ${displayPercent.value}%`;
  }
  return `${displayPercent.value}%`;
});

const titleText = computed(() => {
  if (isBlocked.value) return "无法开始数据升级";
  if (isFailed.value) return "数据升级未能完成";
  if (isDone.value) return "供应商数据升级完成";
  return "正在升级供应商数据";
});

const descriptionText = computed(() => {
  if (isBlocked.value) {
    if (props.status.error?.code === "business-version-too-new") {
      return "检测到本地数据版本高于当前应用支持的版本，已暂停启动以保护现有数据。";
    }
    return "检测到共享凭据存储当前不可写入，为保护数据一致性已暂停升级。";
  }
  if (isFailed.value) {
    return "升级过程中发生异常，已自动回滚本地更改并保留升级前备份。";
  }
  if (isDone.value) {
    return "全部本地数据与凭据标识已升级完成，正在进入首页。";
  }
  return "检测到旧版供应商标识，正在自动迁移本地账号、凭据与模型配置。";
});

const currentLabelText = computed(() => {
  if (props.status.currentLabel.trim()) return props.status.currentLabel;
  if (isBlocked.value) return "前置检查未通过，已暂停升级";
  if (isFailed.value) return "数据升级中断，已回滚事务";
  if (isDone.value) return "升级完成，正在进入首页…";
  if (props.status.phase === "preparing") return "正在准备升级前备份…";
  if (props.status.phase === "activating") return "正在校验完整性并启动服务…";
  return "正在升级供应商数据…";
});

const errorSummary = computed(() => {
  const err = props.status.error;
  if (isBlocked.value) {
    if (err?.message) return err.message;
    if (err?.code === "business-version-too-new") {
      return "本地数据版本高于当前应用版本，请升级应用后再打开。";
    }
    return err?.canSwitchToPrivate
      ? "当前使用共享凭据存储，但 Broker 不可写（离线或缺少写入权限）。本地数据未作任何改动；请先为 Broker 授予可写入权限后重试，或切换回内置私有存储。"
      : "当前使用共享凭据存储，但 Broker 不可写（离线或缺少写入权限）。本地数据未作任何改动；请先为 Broker 授予可写入权限后重试。";
  }
  if (isFailed.value) {
    return err?.message || "升级过程中发生异常，请检查数据目录或共享存储状态后重试。";
  }
  return "";
});

const canSwitchToPrivate = computed(
  () =>
    isBlocked.value &&
    props.status.error?.code === "broker-not-writable" &&
    Boolean(props.status.error?.canSwitchToPrivate),
);

const canRetry = computed(
  () => (isBlocked.value || isFailed.value) && props.status.error?.retryable !== false,
);

const footerHint = computed(() => {
  if (isBlocked.value) return "本次检查未对本地数据作任何改动";
  if (isFailed.value) return "本地事务已回滚，原数据未受影响";
  return "升级期间请勿关闭应用，升级前已自动创建数据备份";
});

const versionBadge = computed(() => {
  const target = Math.max(2, props.status.targetBusinessVersion || 2);
  return `v${target - 1} → v${target}`;
});

const brandFallbackChar = computed(() => props.brand?.name?.trim().charAt(0).toUpperCase() || "A");
</script>

<template>
  <div
    v-if="mounted"
    class="startup-upgrade-overlay"
    :class="{ 'is-fading': isFadingOut }"
    role="dialog"
    aria-modal="true"
    :aria-labelledby="titleId"
  >
    <section class="startup-upgrade-card">
      <header class="startup-upgrade-head">
        <span class="startup-upgrade-icon" aria-hidden="true">
          <img
            v-if="brand?.icon && !iconFailed"
            :src="brand.icon"
            alt=""
            @error="iconFailed = true"
          />
          <template v-else>{{ brandFallbackChar }}</template>
        </span>
        <div class="startup-upgrade-heading">
          <h2 :id="titleId" class="startup-upgrade-title">{{ titleText }}</h2>
          <p class="startup-upgrade-desc">{{ descriptionText }}</p>
        </div>
      </header>

      <div class="startup-upgrade-progress-block">
        <div class="startup-upgrade-progress-meta">
          <span class="startup-upgrade-progress-label">{{ currentLabelText }}</span>
          <span class="startup-upgrade-progress-count tabular-nums">{{ progressCountText }}</span>
        </div>
        <div
          class="startup-upgrade-progress-track"
          role="progressbar"
          :aria-valuemin="0"
          :aria-valuemax="progressMax"
          :aria-valuenow="progressNow"
          :aria-valuetext="progressCountText"
        >
          <div
            class="startup-upgrade-progress-fill"
            :class="{ 'is-done': isDone, 'is-error': isFailed || isBlocked }"
            :style="{ width: `${displayPercent}%` }"
          />
        </div>
      </div>

      <div v-if="isBlocked || isFailed" class="startup-upgrade-error-box" role="alert">
        <p class="startup-upgrade-error-main">
          <strong v-if="isBlocked">拒绝升级</strong>
          <strong v-else>升级未完成</strong>
          <span v-if="status.error?.code" class="startup-upgrade-code mono">{{
            status.error.code
          }}</span>
          <span>{{ errorSummary }}</span>
        </p>
        <p v-if="isFailed" class="startup-upgrade-rollback-note">
          已自动回滚本地事务，原数据未受影响<template v-if="status.backupDir"
            >，并保留升级前备份（<span class="mono">{{ status.backupDir }}</span
            >）</template
          >。
        </p>
      </div>

      <div v-if="isBlocked || isFailed" class="startup-upgrade-actions">
        <button
          v-if="showExit"
          type="button"
          class="outline-action"
          :disabled="retrying"
          @click="emit('exit')"
        >
          退出应用
        </button>
        <button
          v-if="canSwitchToPrivate"
          type="button"
          class="outline-action"
          :disabled="retrying"
          @click="emit('switchToPrivate')"
        >
          切换到内置存储
        </button>
        <ActionButton
          v-if="canRetry"
          variant="primary"
          :loading="retrying"
          loading-label="正在重试…"
          @click="emit('retry')"
        >
          重试升级
        </ActionButton>
      </div>

      <footer class="startup-upgrade-foot">
        <span>{{ footerHint }}</span>
        <span class="mono">{{ versionBadge }}</span>
      </footer>
    </section>
  </div>
</template>

<style scoped>
.startup-upgrade-overlay {
  position: fixed;
  inset: 0;
  z-index: 1000;
  background: var(--bg-canvas);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  opacity: 1;
  transform: scale(1);
  transition:
    opacity 400ms cubic-bezier(0.22, 1, 0.36, 1),
    transform 400ms cubic-bezier(0.22, 1, 0.36, 1);
}

.startup-upgrade-overlay.is-fading {
  opacity: 0;
  transform: scale(1.015);
  pointer-events: none;
}

.startup-upgrade-card {
  width: min(460px, 100%);
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-card);
  padding: 28px 26px 24px;
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.startup-upgrade-head {
  display: flex;
  align-items: center;
  gap: 12px;
}

.startup-upgrade-icon {
  width: 40px;
  height: 40px;
  border-radius: var(--radius-lg);
  background: var(--brand-selected);
  color: var(--brand-accent);
  display: grid;
  place-items: center;
  font-size: 18px;
  font-weight: 700;
  flex-shrink: 0;
}

.startup-upgrade-icon img {
  width: 24px;
  height: 24px;
  object-fit: contain;
}

.startup-upgrade-heading {
  min-width: 0;
}

.startup-upgrade-title {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  color: var(--text-primary);
}

.startup-upgrade-desc {
  margin: 3px 0 0;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--text-muted);
}

.startup-upgrade-progress-block {
  display: flex;
  flex-direction: column;
  gap: 9px;
}

.startup-upgrade-progress-meta {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  font-size: 12.5px;
}

.startup-upgrade-progress-label {
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.startup-upgrade-progress-count {
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  color: var(--text-primary);
  flex-shrink: 0;
}

.startup-upgrade-progress-track {
  height: 8px;
  border-radius: 999px;
  background: var(--surface-soft);
  overflow: hidden;
}

.startup-upgrade-progress-fill {
  height: 100%;
  border-radius: 999px;
  background: var(--brand-accent);
  transition: width 160ms ease-out;
}

.startup-upgrade-progress-fill.is-done {
  background: var(--status-success);
}

.startup-upgrade-progress-fill.is-error {
  background: var(--status-danger);
}

.startup-upgrade-error-box {
  background: var(--status-danger-bg);
  border: 1px solid var(--status-danger-border);
  color: var(--status-danger-fg);
  border-radius: var(--radius-sm);
  padding: 10px 12px;
  font-size: 12.5px;
  line-height: 1.5;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.startup-upgrade-error-main,
.startup-upgrade-rollback-note {
  margin: 0;
}

.startup-upgrade-error-main {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px;
}

.startup-upgrade-code {
  padding: 1px 6px;
  border-radius: var(--radius-xs);
  background: color-mix(in srgb, var(--status-danger) 12%, transparent);
  font-size: 11.5px;
}

.startup-upgrade-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
}

.startup-upgrade-foot {
  font-size: 12px;
  color: var(--text-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.mono {
  font-family: "Cascadia Code", "Consolas", monospace;
  font-size: 12px;
}

@media (prefers-reduced-motion: reduce) {
  .startup-upgrade-overlay {
    transition: none;
  }

  .startup-upgrade-overlay.is-fading {
    transform: none;
  }

  .startup-upgrade-progress-fill {
    transition: none;
  }
}
</style>
