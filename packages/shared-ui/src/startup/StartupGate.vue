<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useSlots } from "vue";
import type {
  IStartupUpgradeService,
  StartupUpgradeStatus,
} from "@astra-conductor/contract/common";
import { useStartupUpgradeService } from "../ports/services";
import StartupUpgradeOverlay, { type StartupBrand } from "./StartupUpgradeOverlay.vue";

const props = withDefaults(
  defineProps<{
    brand?: StartupBrand;
    service?: IStartupUpgradeService;
    showExit?: boolean;
  }>(),
  {
    showExit: true,
  },
);

const emit = defineEmits<{
  ready: [];
  switchToPrivate: [];
  exit: [];
}>();

const slots = useSlots();
const injectedService = useStartupUpgradeService();
const activeService = computed(() => props.service ?? injectedService);

const status = ref<StartupUpgradeStatus | null>(null);
const homeMounted = ref(false);
const overlayMounted = ref(false);
const showRecovery = ref(false);
const retrying = ref(false);
const checkFailed = ref(false);

let readyEmitted = false;
let disposed = false;
let unsubscribe: (() => void) | null = null;

function markHomeReady(): void {
  homeMounted.value = true;
  if (!readyEmitted) {
    readyEmitted = true;
    emit("ready");
  }
}

function applyStatus(next: StartupUpgradeStatus): void {
  if (disposed) return;
  status.value = next;
  checkFailed.value = false;

  if (next.phase === "idle") {
    showRecovery.value = false;
    overlayMounted.value = false;
    markHomeReady();
    return;
  }

  if (next.phase === "completed") {
    showRecovery.value = false;
    if (!overlayMounted.value) {
      markHomeReady();
    }
    return;
  }

  if (next.phase !== "blocked") {
    showRecovery.value = false;
  }
  overlayMounted.value = true;
}

function makeCheckErrorStatus(message: string): StartupUpgradeStatus {
  return {
    phase: "failed",
    targetBusinessVersion: status.value?.targetBusinessVersion ?? 2,
    targetCredentialVersion: status.value?.targetCredentialVersion ?? 2,
    total: 0,
    completed: 0,
    percent: 0,
    currentLabel: "无法读取启动升级状态",
    error: {
      code: "startup-check-failed",
      message,
      retryable: true,
    },
  };
}

async function fetchStatus(): Promise<void> {
  const service = activeService.value;
  if (!service) {
    markHomeReady();
    return;
  }
  const result = await service.getStatus();
  if (disposed) return;
  if (result.ok) {
    applyStatus(result.value);
  } else {
    checkFailed.value = true;
    status.value = makeCheckErrorStatus(result.error.message || "无法连接启动升级服务");
    overlayMounted.value = true;
  }
}

async function handleRetry(): Promise<void> {
  const service = activeService.value;
  if (!service || retrying.value) return;
  retrying.value = true;
  try {
    const result = checkFailed.value ? await service.getStatus() : await service.retry();
    if (disposed) return;
    if (result.ok) {
      applyStatus(result.value);
    } else if (status.value) {
      status.value = {
        ...status.value,
        error: {
          code: status.value.error?.code ?? "migration-failed",
          message: result.error.message || status.value.error?.message || "重试升级失败",
          retryable: true,
          ...(status.value.error?.canSwitchToPrivate !== undefined
            ? { canSwitchToPrivate: status.value.error.canSwitchToPrivate }
            : {}),
        },
      };
    } else {
      checkFailed.value = true;
      status.value = makeCheckErrorStatus(result.error.message || "重试升级失败");
      overlayMounted.value = true;
    }
  } finally {
    if (!disposed) retrying.value = false;
  }
}

function handleSwitchToPrivate(): void {
  emit("switchToPrivate");
  if (slots.recovery) {
    showRecovery.value = true;
  }
}

function closeRecovery(): void {
  showRecovery.value = false;
}

async function refreshAfterRecovery(): Promise<void> {
  showRecovery.value = false;
  await fetchStatus();
}

function handleReveal(): void {
  markHomeReady();
}

function handleDismissed(): void {
  overlayMounted.value = false;
}

onMounted(() => {
  const service = activeService.value;
  if (!service) {
    markHomeReady();
    return;
  }
  unsubscribe = service.subscribe((next) => {
    applyStatus(next);
  });
  void fetchStatus();
});

onBeforeUnmount(() => {
  disposed = true;
  unsubscribe?.();
});
</script>

<template>
  <slot v-if="homeMounted" />

  <div
    v-if="showRecovery && slots.recovery"
    class="startup-recovery-overlay"
    role="dialog"
    aria-modal="true"
    aria-label="凭据存储恢复"
  >
    <div class="startup-recovery-shell">
      <div class="startup-recovery-bar">
        <button type="button" class="outline-action" @click="closeRecovery">返回升级提示</button>
      </div>
      <div class="startup-recovery-body">
        <slot name="recovery" :back="closeRecovery" :refresh="refreshAfterRecovery" />
      </div>
    </div>
  </div>

  <StartupUpgradeOverlay
    v-else-if="overlayMounted && status"
    :status="status"
    :brand="brand"
    :retrying="retrying"
    :show-exit="showExit"
    @retry="handleRetry"
    @switch-to-private="handleSwitchToPrivate"
    @exit="emit('exit')"
    @reveal="handleReveal"
    @dismissed="handleDismissed"
  />
</template>

<style scoped>
.startup-recovery-overlay {
  position: fixed;
  inset: 0;
  z-index: 1000;
  background: var(--bg-canvas);
  overflow: auto;
  padding: 24px;
}

.startup-recovery-shell {
  width: min(860px, 100%);
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.startup-recovery-bar {
  display: flex;
  align-items: center;
  justify-content: flex-start;
}

.startup-recovery-body {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  padding: 20px;
  box-shadow: var(--shadow-card);
}
</style>
