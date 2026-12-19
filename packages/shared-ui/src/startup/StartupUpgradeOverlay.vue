<script setup lang="ts">
import { computed, onBeforeUnmount, ref, useId, watch } from "vue";
import type { StartupUpgradeStatus } from "@astra-conductor/contract/common";
import ActionButton from "../components/ActionButton.vue";
import { useTheme } from "../theme/runtime";

export interface StartupBrand {
  name: string;
  icon?: string | null;
  product?: "polyquota" | "graph-agent";
}

const HOLD_COMPLETED_MS = 350;
const FADE_OUT_NORMAL_MS = 240;
const FADE_OUT_UPGRADE_MS = 400;

const props = withDefaults(
  defineProps<{
    status: StartupUpgradeStatus;
    brand?: StartupBrand;
    retrying?: boolean;
    showExit?: boolean;
    readyToFade?: boolean;
  }>(),
  {
    retrying: false,
    showExit: true,
    readyToFade: true,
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
const mounted = ref(props.status.phase !== "idle" || !props.readyToFade);
const isFadingOut = ref(false);
const isFastFade = ref(false);
const iconFailed = ref(false);

let holdTimer: ReturnType<typeof setTimeout> | null = null;
let fadeTimer: ReturnType<typeof setTimeout> | null = null;
let completedEnteredAt: number | null = null;
let fadeScheduledForPhase: "idle" | "completed" | null = null;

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

function beginFade(fast: boolean): void {
  emit("reveal");
  if (prefersReducedMotion()) {
    mounted.value = false;
    isFadingOut.value = false;
    emit("dismissed");
    return;
  }
  isFastFade.value = fast;
  isFadingOut.value = true;
  const duration = fast ? FADE_OUT_NORMAL_MS : FADE_OUT_UPGRADE_MS;
  fadeTimer = setTimeout(() => {
    fadeTimer = null;
    mounted.value = false;
    isFadingOut.value = false;
    emit("dismissed");
  }, duration);
}

watch(
  () => props.brand?.icon,
  () => {
    iconFailed.value = false;
  },
);

watch(
  [() => props.status.phase, () => props.readyToFade],
  ([phase, readyToFade], oldValues) => {
    const prevPhase = oldValues?.[0];
    if (phase === "completed" && prevPhase !== "completed") {
      completedEnteredAt = Date.now();
    } else if (phase !== "completed") {
      completedEnteredAt = null;
    }

    if (phase === "idle") {
      if (!readyToFade) {
        clearTimers();
        fadeScheduledForPhase = null;
        isFadingOut.value = false;
        isFastFade.value = false;
        mounted.value = true;
        return;
      }
      if (!mounted.value) {
        clearTimers();
        fadeScheduledForPhase = "idle";
        return;
      }
      if (fadeScheduledForPhase === "idle" && (fadeTimer !== null || isFadingOut.value)) {
        return;
      }
      clearTimers();
      fadeScheduledForPhase = "idle";
      beginFade(true);
      return;
    }

    if (phase === "completed") {
      mounted.value = true;
      if (!readyToFade) {
        clearTimers();
        fadeScheduledForPhase = null;
        isFadingOut.value = false;
        return;
      }
      if (
        fadeScheduledForPhase === "completed" &&
        (holdTimer !== null || fadeTimer !== null || !mounted.value)
      ) {
        return;
      }
      clearTimers();
      fadeScheduledForPhase = "completed";
      isFadingOut.value = false;
      const elapsed = completedEnteredAt !== null ? Date.now() - completedEnteredAt : 0;
      const remainingHold = Math.max(0, HOLD_COMPLETED_MS - elapsed);
      if (remainingHold === 0) {
        beginFade(false);
        return;
      }
      holdTimer = setTimeout(() => {
        holdTimer = null;
        beginFade(false);
      }, remainingHold);
      return;
    }

    clearTimers();
    fadeScheduledForPhase = null;
    isFadingOut.value = false;
    isFastFade.value = false;
    mounted.value = true;
  },
  { immediate: true },
);

onBeforeUnmount(clearTimers);

const isMinimalSplash = computed(
  () => props.status.phase === "initializing" || props.status.phase === "idle",
);
const isBlocked = computed(() => props.status.phase === "blocked");
const isFailed = computed(() => props.status.phase === "failed");
const isDone = computed(() => props.status.phase === "completed");
const isUpgradeMode = computed(
  () =>
    props.status.phase === "preparing" ||
    props.status.phase === "upgrading" ||
    props.status.phase === "activating" ||
    props.status.phase === "completed",
);
const isInitError = computed(
  () =>
    isFailed.value &&
    (props.status.error?.code === "startup-init-failed" ||
      props.status.error?.code === "startup-check-failed"),
);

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
    return Math.min(
      100,
      Math.max(0, Math.floor((completedCount.value * 100) / totalCount.value)),
    );
  }
  return Math.min(100, Math.max(0, Math.round(props.status.percent)));
});

const barWidthPercent = computed(() => {
  if (isInitError.value) return 100;
  if (isBlocked.value) return 100;
  return displayPercent.value;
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
  if (isInitError.value) return "应用初始化未能完成";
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
  if (isInitError.value) {
    return "启动初始化未能完成，原数据未受影响，请重试或稍后再试。";
  }
  if (isFailed.value) {
    return "升级过程中发生异常，已自动回滚本地更改并保留升级前备份。";
  }
  if (isDone.value) {
    return "全部本地数据与凭据标识已升级完成，正在进入首页。";
  }
  return "检测到旧版供应商标识，升级前已自动备份，请勿关闭应用。";
});

const currentLabelText = computed(() => {
  if (props.status.currentLabel.trim()) return props.status.currentLabel;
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
  if (isInitError.value) {
    return err?.message || "启动初始化请求失败，请重试。";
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

const { product: themeProduct } = useTheme();
const resolvedProduct = computed<"polyquota" | "graph-agent">(() => {
  if (props.brand?.product) return props.brand.product;
  if (props.brand?.name?.toLowerCase().includes("graph")) return "graph-agent";
  return themeProduct.value;
});
const retryLabel = computed(() => (isInitError.value ? "重试" : "重试升级"));
const brandFallbackChar = computed(
  () => props.brand?.name?.trim().charAt(0).toUpperCase() || "A",
);
</script>

<template>
  <div
    v-if="mounted"
    class="startup-upgrade-overlay"
    :class="{
      'is-fading': isFadingOut,
      'is-fast-fade': isFastFade,
      'is-splash': isMinimalSplash,
    }"
    role="dialog"
    aria-modal="true"
    :aria-labelledby="isMinimalSplash ? undefined : titleId"
    :aria-label="isMinimalSplash ? `${brand?.name || '应用'}正在启动` : undefined">
    <div class="startup-splash-stack" :class="{ 'is-expanded': !isMinimalSplash }">
      <span
        class="startup-splash-icon"
        :data-product="resolvedProduct"
        aria-hidden="true">
        <img
          v-if="brand?.icon && !iconFailed"
          :src="brand.icon"
          alt=""
          @error="iconFailed = true" />
        <template v-else>{{ brandFallbackChar }}</template>
      </span>

      <header v-if="!isMinimalSplash" class="startup-heading-slot">
        <h2 :id="titleId" class="startup-upgrade-title">{{ titleText }}</h2>
        <p class="startup-upgrade-desc">{{ descriptionText }}</p>
      </header>

      <div
        class="startup-upgrade-progress-block"
        :class="{ 'is-splash': isMinimalSplash }">
        <div
          v-if="isMinimalSplash"
          class="startup-upgrade-progress-track"
          role="progressbar"
          aria-busy="true"
          aria-label="正在初始化应用">
          <div class="startup-upgrade-progress-fill is-indeterminate" />
        </div>
        <div
          v-else
          class="startup-upgrade-progress-track"
          role="progressbar"
          :aria-valuemin="0"
          :aria-valuemax="progressMax"
          :aria-valuenow="progressNow"
          :aria-valuetext="progressCountText">
          <div
            class="startup-upgrade-progress-fill"
            :class="{ 'is-done': isDone, 'is-error': isFailed || isBlocked }"
            :style="{ width: `${barWidthPercent}%` }" />
        </div>

        <div v-if="isUpgradeMode" class="startup-upgrade-progress-meta">
          <span class="startup-upgrade-progress-label">{{ currentLabelText }}</span>
          <span class="startup-upgrade-progress-count tabular-nums">{{
            progressCountText
          }}</span>
        </div>
      </div>

      <div v-if="isBlocked || isFailed" class="startup-details-slot">
        <div class="startup-upgrade-error-box" role="alert">
          <p class="startup-upgrade-error-main">
            <strong v-if="isBlocked">拒绝升级</strong>
            <strong v-else-if="isInitError">初始化失败</strong>
            <strong v-else>升级未完成</strong>
            <span v-if="status.error?.code" class="startup-upgrade-code mono">{{
              status.error.code
            }}</span>
            <span>{{ errorSummary }}</span>
          </p>
          <p v-if="isFailed && !isInitError" class="startup-upgrade-rollback-note">
            已自动回滚本地事务，原数据未受影响<template v-if="status.backupDir"
              >，并保留升级前备份（<span class="mono">{{ status.backupDir }}</span
              >）</template
            >。
          </p>
        </div>

        <div class="startup-upgrade-actions">
          <button
            v-if="showExit"
            type="button"
            class="outline-action"
            :disabled="retrying"
            @click="emit('exit')">
            退出应用
          </button>
          <button
            v-if="canSwitchToPrivate"
            type="button"
            class="outline-action"
            :disabled="retrying"
            @click="emit('switchToPrivate')">
            切换到内置存储
          </button>
          <ActionButton
            v-if="canRetry"
            variant="primary"
            :loading="retrying"
            loading-label="正在重试…"
            @click="emit('retry')">
            {{ retryLabel }}
          </ActionButton>
        </div>
      </div>
    </div>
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

.startup-upgrade-overlay.is-fast-fade {
  transition-duration: 240ms;
}

.startup-upgrade-overlay.is-fading {
  opacity: 0;
  transform: scale(1.015);
  pointer-events: none;
}

.startup-splash-stack {
  width: min(260px, 100%);
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 16px;
}

.startup-splash-stack.is-expanded {
  width: min(420px, 100%);
}

.startup-splash-icon {
  --product-icon-primary: #2f7cf6;
  --brand-plate-tint: color-mix(
    in srgb,
    var(--product-icon-primary) 85%,
    var(--text-primary) 15%
  );
  --splash-shadow-tint: color-mix(in srgb, #0f172a 82%, var(--product-icon-primary) 18%);
  width: 84px;
  height: 84px;
  border-radius: 21px;
  border: 1px solid color-mix(in srgb, var(--brand-plate-tint) 30%, transparent);
  background: color-mix(in srgb, var(--brand-plate-tint) 10%, transparent);
  box-shadow:
    0 8px 24px color-mix(in srgb, var(--splash-shadow-tint) 20%, transparent),
    0 2px 6px color-mix(in srgb, var(--splash-shadow-tint) 11%, transparent);
  color: var(--product-icon-primary);
  display: grid;
  place-items: center;
  font-size: 32px;
  font-weight: 700;
  letter-spacing: -0.02em;
  flex-shrink: 0;
}

.startup-splash-icon[data-product="graph-agent"] {
  --product-icon-primary: #9366ff;
}

:global(:root[data-color-scheme="dark"]) .startup-splash-icon {
  --splash-glow-tint: color-mix(in srgb, var(--product-icon-primary) 65%, #ffffff 35%);
  box-shadow:
    0 8px 24px color-mix(in srgb, var(--splash-glow-tint) 18%, transparent),
    0 2px 6px rgba(0, 0, 0, 0.29);
}

.startup-splash-icon img {
  width: 56px;
  height: 56px;
  object-fit: contain;
}

.startup-heading-slot {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  max-width: 380px;
}

.startup-upgrade-title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--text-primary);
}

.startup-upgrade-desc {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--text-muted);
}

.startup-upgrade-progress-block {
  width: min(320px, 100%);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.startup-upgrade-progress-block.is-splash {
  width: 240px;
}

.startup-upgrade-progress-track {
  position: relative;
  height: 5px;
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

@keyframes startup-indeterminate-slide {
  0% {
    transform: translateX(-110%);
  }
  100% {
    transform: translateX(260%);
  }
}

.startup-upgrade-progress-fill.is-indeterminate {
  width: 40%;
  transition: none;
  animation: startup-indeterminate-slide 1.25s cubic-bezier(0.4, 0, 0.2, 1) infinite;
}

.startup-upgrade-progress-fill.is-done {
  background: var(--status-success);
}

.startup-upgrade-progress-fill.is-error {
  background: var(--status-danger);
}

.startup-upgrade-progress-meta {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  font-size: 12px;
}

.startup-upgrade-progress-label {
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  text-align: left;
}

.startup-upgrade-progress-count {
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  color: var(--text-secondary);
  flex-shrink: 0;
}

.startup-details-slot {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 12px;
  text-align: left;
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
  justify-content: center;
  gap: 8px;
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

  .startup-upgrade-progress-fill.is-indeterminate {
    animation: none;
    width: 45%;
    transform: translateX(60%);
  }
}
</style>
