<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useSlots } from "vue";
import type {
  IStartupUpgradeService,
  StartupUpgradeStatus,
} from "@astra-conductor/contract/common";
import { useStartupUpgradeService } from "../ports/services";
import StartupUpgradeOverlay, { type StartupBrand } from "./StartupUpgradeOverlay.vue";

const FALLBACK_POLL_MS = 350;

const props = withDefaults(
  defineProps<{
    brand?: StartupBrand;
    service?: IStartupUpgradeService;
    showExit?: boolean;
    prepare?: () => Promise<void>;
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

function makeInitializingStatus(): StartupUpgradeStatus {
  return {
    phase: "initializing",
    targetBusinessVersion: 2,
    targetCredentialVersion: 2,
    total: 0,
    completed: 0,
    percent: 0,
    currentLabel: "",
  };
}

function makeInitErrorStatus(
  code: "startup-check-failed" | "startup-init-failed",
  message: string,
): StartupUpgradeStatus {
  return {
    phase: "failed",
    targetBusinessVersion: status.value?.targetBusinessVersion ?? 2,
    targetCredentialVersion: status.value?.targetCredentialVersion ?? 2,
    total: 0,
    completed: 0,
    percent: 0,
    currentLabel: code === "startup-check-failed" ? "无法读取启动状态" : "应用初始化失败",
    error: {
      code,
      message,
      retryable: true,
    },
  };
}

const hasStartupWork = computed(() => Boolean(activeService.value || props.prepare));

const status = ref<StartupUpgradeStatus>(makeInitializingStatus());
const homeMounted = ref(false);
const overlayMounted = ref(hasStartupWork.value);
const readyToFade = ref(false);
const showRecovery = ref(false);
const retrying = ref(false);
const checkFailed = ref(false);
const prepareFailed = ref(false);

let readyEmitted = false;
let disposed = false;
let unsubscribe: (() => void) | null = null;
let pollTimer: ReturnType<typeof setTimeout> | null = null;
let pollInFlight = false;
let prepareState: "idle" | "running" | "done" | "failed" = "idle";
let lastReadyStatus: StartupUpgradeStatus | null = null;

function stopPolling(): void {
  if (pollTimer !== null) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
}

function isActivePhase(phase: StartupUpgradeStatus["phase"]): boolean {
  return (
    phase === "initializing" ||
    phase === "preparing" ||
    phase === "upgrading" ||
    phase === "activating"
  );
}

function schedulePoll(): void {
  if (disposed || !activeService.value || pollTimer !== null) return;
  pollTimer = setTimeout(() => {
    pollTimer = null;
    if (disposed || !isActivePhase(status.value.phase)) return;
    void fetchStatus();
  }, FALLBACK_POLL_MS);
}

function markHomeReady(): void {
  homeMounted.value = true;
  if (!readyEmitted) {
    readyEmitted = true;
    emit("ready");
  }
}

async function runPrepare(readyStatus: StartupUpgradeStatus): Promise<void> {
  if (disposed || prepareState === "running" || prepareState === "done") return;
  lastReadyStatus = readyStatus;
  prepareState = "running";
  prepareFailed.value = false;
  readyToFade.value = false;
  status.value = readyStatus;
  overlayMounted.value = true;

  try {
    if (props.prepare) {
      await props.prepare();
    }
    if (disposed) return;
    prepareState = "done";
    readyToFade.value = true;
  } catch (error) {
    if (disposed) return;
    prepareState = "failed";
    prepareFailed.value = true;
    readyToFade.value = false;
    const message =
      error instanceof Error && error.message.trim() ? error.message : "首屏初始化失败";
    status.value = makeInitErrorStatus("startup-init-failed", message);
    overlayMounted.value = true;
  }
}

function applyStatus(next: StartupUpgradeStatus): void {
  if (disposed) return;
  if (prepareState === "done") return;
  if (prepareState === "running" || prepareState === "failed") {
    if (next.phase === "idle" || next.phase === "completed") {
      lastReadyStatus = next;
      return;
    }
  }

  checkFailed.value = false;

  if (next.phase === "idle" || next.phase === "completed") {
    stopPolling();
    showRecovery.value = false;
    void runPrepare(next);
    return;
  }

  status.value = next;
  readyToFade.value = false;
  if (next.phase !== "blocked") {
    showRecovery.value = false;
  }
  overlayMounted.value = true;

  if (isActivePhase(next.phase)) {
    schedulePoll();
  } else {
    stopPolling();
  }
}

async function fetchStatus(): Promise<void> {
  const service = activeService.value;
  if (!service) {
    if (props.prepare) {
      void runPrepare({
        phase: "idle",
        targetBusinessVersion: 2,
        targetCredentialVersion: 2,
        total: 0,
        completed: 0,
        percent: 100,
        currentLabel: "",
      });
    } else {
      overlayMounted.value = false;
      markHomeReady();
    }
    return;
  }
  if (pollInFlight) return;
  pollInFlight = true;
  try {
    const result = await service.getStatus();
    if (disposed) return;
    if (result.ok) {
      applyStatus(result.value);
    } else {
      stopPolling();
      checkFailed.value = true;
      readyToFade.value = false;
      status.value = makeInitErrorStatus(
        "startup-check-failed",
        result.error.message || "无法连接启动服务",
      );
      overlayMounted.value = true;
    }
  } finally {
    pollInFlight = false;
  }
}

async function handleRetry(): Promise<void> {
  if (retrying.value) return;

  if (prepareFailed.value) {
    retrying.value = true;
    try {
      prepareState = "idle";
      await runPrepare(
        lastReadyStatus ?? {
          phase: "idle",
          targetBusinessVersion: 2,
          targetCredentialVersion: 2,
          total: 0,
          completed: 0,
          percent: 100,
          currentLabel: "",
        },
      );
    } finally {
      if (!disposed) retrying.value = false;
    }
    return;
  }

  const service = activeService.value;
  if (!service) return;
  retrying.value = true;
  try {
    const result = checkFailed.value ? await service.getStatus() : await service.retry();
    if (disposed) return;
    if (result.ok) {
      applyStatus(result.value);
    } else {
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

function handleExit(): void {
  emit("exit");
  if (activeService.value?.exit) {
    void activeService.value.exit();
  }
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
    if (props.prepare) {
      void runPrepare({
        phase: "idle",
        targetBusinessVersion: 2,
        targetCredentialVersion: 2,
        total: 0,
        completed: 0,
        percent: 100,
        currentLabel: "",
      });
    } else {
      overlayMounted.value = false;
      markHomeReady();
    }
    return;
  }
  unsubscribe = service.subscribe(next => {
    applyStatus(next);
  });
  void fetchStatus();
});

onBeforeUnmount(() => {
  disposed = true;
  stopPolling();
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
    aria-label="凭据存储恢复">
    <div class="startup-recovery-shell">
      <div class="startup-recovery-bar">
        <button type="button" class="outline-action" @click="closeRecovery">
          返回升级提示
        </button>
      </div>
      <div class="startup-recovery-body">
        <slot name="recovery" :back="closeRecovery" :refresh="refreshAfterRecovery" />
      </div>
    </div>
  </div>

  <StartupUpgradeOverlay
    v-else-if="overlayMounted"
    :status="status"
    :brand="brand"
    :retrying="retrying"
    :show-exit="showExit"
    :ready-to-fade="readyToFade"
    @retry="handleRetry"
    @switch-to-private="handleSwitchToPrivate"
    @exit="handleExit"
    @reveal="handleReveal"
    @dismissed="handleDismissed" />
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
