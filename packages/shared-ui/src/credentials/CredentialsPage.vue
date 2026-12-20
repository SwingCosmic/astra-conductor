<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref } from "vue";
import type {
  CredentialDirectoryTarget,
  CredentialImportPreview,
  CredentialManagementStatus,
  ServiceResult,
} from "@astra-conductor/contract/common";
import ActionButton from "../components/ActionButton.vue";
import FormDialog from "../components/FormDialog.vue";
import { useCredentialService } from "../ports/services";
import "../styles/patterns/settings-card.scss";
import CredentialsOverview from "./CredentialsOverview.vue";
import ExportWizardFlow from "./ExportWizardFlow.vue";
import ImportWizardFlow from "./ImportWizardFlow.vue";
import ReturnPrivateWizardFlow from "./ReturnPrivateWizardFlow.vue";
import {
  formatUserError,
  resolveWizardProjection,
  type ActiveWizardKind,
  type CredentialScope,
} from "./types";

const emit = defineEmits<{ recovered: [] }>();
const service = useCredentialService();

const status = ref<CredentialManagementStatus | null>(null);
const activeWizard = ref<ActiveWizardKind>(null);
const wizardStep = ref(1);
const directory = ref("");
const clientId = ref("");
const inputKey = ref("");
const delivery = ref("");
const preview = ref<CredentialImportPreview | null>(null);
const exportConflictActive = ref(false);
const leaveConfirmOpen = ref(false);

const pendingScopes = reactive(new Set<CredentialScope>());
const pendingActions = reactive<Record<CredentialScope, string | null>>({
  refresh: null,
  component: null,
  "release-auth": null,
  migration: null,
});

const overviewMessage = ref("");
const overviewFailed = ref(false);
const componentMessage = ref("");
const componentFailed = ref(false);
const releaseAuthError = ref("");
const wizardError = ref("");
const wizardFailed = ref(false);
const loadError = ref("");

const desktop = computed(() => status.value?.migrationState != null);
const wizard = computed(() =>
  status.value ? resolveWizardProjection(status.value) : null,
);
const refreshBusy = computed(() => pendingScopes.has("refresh"));
const componentBusy = computed(() => pendingScopes.has("component"));
const releaseAuthBusy = computed(() => pendingScopes.has("release-auth"));
const migrationBusy = computed(() => pendingScopes.has("migration"));

const canCancelOperation = computed(() => {
  if (!status.value || status.value.migrationState !== "private") return false;
  if (wizard.value) return wizard.value.canCancelOperation;
  return (
    status.value.operation?.kind === "export" || status.value.operation?.kind === "import"
  );
});

let disposed = false;
let request = 0;
let generation = 0;
let unsubscribe: (() => void) | undefined;

function unwrap<T>(result: ServiceResult<T>): T {
  if (!result.ok) throw result.error;
  return result.value;
}

function errorCodeOf(error: unknown): string {
  if (
    error &&
    typeof error === "object" &&
    "code" in error &&
    typeof (error as { code?: unknown }).code === "string"
  ) {
    return (error as { code: string }).code;
  }
  return "";
}

function errorMessageOf(error: unknown, fallback = "操作未能完成，请重试。"): string {
  if (error instanceof Error) return formatUserError(error.message) || fallback;
  if (
    error &&
    typeof error === "object" &&
    "message" in error &&
    typeof (error as { message?: unknown }).message === "string"
  ) {
    return formatUserError((error as { message: string }).message) || fallback;
  }
  if (
    error &&
    typeof error === "object" &&
    "code" in error &&
    typeof (error as { code?: unknown }).code === "string"
  ) {
    return formatUserError((error as { code: string }).code) || fallback;
  }
  return fallback;
}

function clearSecrets(): void {
  inputKey.value = "";
  delivery.value = "";
}

function clearDraft(): void {
  clearSecrets();
  preview.value = null;
  directory.value = "";
  clientId.value = "";
  exportConflictActive.value = false;
  wizardError.value = "";
  wizardFailed.value = false;
}

function syncWizardStepFromStatus(next: CredentialManagementStatus): void {
  const proj = resolveWizardProjection(next);
  if (next.operation?.kind === "import" && next.importPreview !== undefined) {
    preview.value = next.importPreview;
  }
  if (activeWizard.value === "export") {
    if (next.migrationState === "private") {
      if (next.operation?.kind === "export") {
        if (next.operation.vaultDirectory)
          directory.value = next.operation.vaultDirectory;
        if (next.operation.failedVaultId || proj?.stepCode === "resolve-conflict") {
          exportConflictActive.value = true;
          wizardStep.value = 2;
        }
      }
    } else if (next.migrationState === "export-ready") {
      exportConflictActive.value = false;
      wizardStep.value = next.deliveryAcknowledged ? 4 : 3;
    } else if (next.migrationState === "shared") {
      exportConflictActive.value = false;
      wizardStep.value =
        !next.deliveryAcknowledged &&
        (delivery.value || next.capabilities?.recoverDelivery?.state === "enabled")
          ? 3
          : 4;
    }
  } else if (activeWizard.value === "import" || activeWizard.value === "revalidate") {
    if (next.migrationState === "private") {
      if (next.importPreview === null && wizardStep.value === 3) {
        preview.value = null;
        wizardStep.value = 2;
      } else if (next.importPreview) {
        preview.value = next.importPreview;
        wizardStep.value = 3;
      }
    } else if (next.migrationState === "import-ready") {
      preview.value = null;
      if (!next.rememberedKey) {
        activeWizard.value = "revalidate";
        directory.value = next.vaultDirectory ?? directory.value;
        wizardStep.value = 2;
      } else {
        activeWizard.value = "import";
        wizardStep.value = 4;
      }
    } else if (next.migrationState === "shared") {
      preview.value = null;
      wizardStep.value = 4;
    }
  } else if (activeWizard.value === "return-private") {
    if (next.migrationState === "private-ready") {
      wizardStep.value = 3;
    } else if (next.migrationState === "private") {
      wizardStep.value = 3;
    } else if (
      next.migrationState === "shared" &&
      next.operation?.kind === "prepare-private"
    ) {
      wizardStep.value = 2;
    }
  }
}

async function load(): Promise<void> {
  const n = ++request;
  const next = unwrap(await service.getStatus());
  if (disposed || n !== request) return;
  const prior = status.value;
  if (
    prior &&
    (prior.instanceId !== next.instanceId ||
      (prior.vaultDirectory &&
        next.vaultDirectory &&
        prior.vaultDirectory !== next.vaultDirectory) ||
      (prior.storageVersion &&
        next.storageVersion &&
        prior.storageVersion !== next.storageVersion))
  ) {
    generation++;
    clearDraft();
    activeWizard.value = null;
  }
  status.value = next;
  if (
    next.deliveryAcknowledged ||
    (next.migrationState !== "export-ready" && next.migrationState !== "shared")
  ) {
    delivery.value = "";
  }
  if (next.migrationState === null) {
    activeWizard.value = null;
    clearSecrets();
    preview.value = null;
    return;
  }
  if (next.operation?.kind === "import" && next.importPreview !== undefined) {
    preview.value = next.importPreview;
  }
  if (activeWizard.value) {
    syncWizardStepFromStatus(next);
  }
}

async function runScope(
  scope: CredentialScope,
  actionName: string,
  operation: () => Promise<void>,
  options?: { reloadAfter?: boolean; onError?: (error: unknown) => void },
): Promise<void> {
  if (pendingScopes.has(scope) || disposed) return;
  pendingScopes.add(scope);
  pendingActions[scope] = actionName;
  const current = generation;
  try {
    await operation();
  } catch (error) {
    if (!disposed && current === generation) {
      if (options?.onError) {
        options.onError(error);
      } else if (scope === "component") {
        componentFailed.value = true;
        componentMessage.value = errorMessageOf(error);
      } else if (scope === "release-auth") {
        releaseAuthError.value = errorMessageOf(error, "保存 GitHub 账号设置失败。");
      } else if (activeWizard.value) {
        wizardFailed.value = true;
        wizardError.value = errorMessageOf(error);
      } else {
        overviewFailed.value = true;
        overviewMessage.value = errorMessageOf(error);
      }
    }
  } finally {
    if (options?.reloadAfter !== false) {
      try {
        await load();
      } catch (error) {
        if (!disposed) {
          const msg = errorMessageOf(error, "状态检查失败，请稍后重试。");
          if (activeWizard.value) {
            wizardError.value ||= msg;
          } else {
            overviewMessage.value ||= msg;
          }
        }
      }
    }
    if (!disposed) {
      pendingScopes.delete(scope);
      pendingActions[scope] = null;
    }
  }
}

function refreshStatus(): void {
  overviewMessage.value = "";
  overviewFailed.value = false;
  void runScope(
    "refresh",
    "refresh",
    async () => {
      await load();
      loadError.value = "";
    },
    {
      reloadAfter: false,
      onError: error => {
        const msg = errorMessageOf(error, "状态检查失败，请稍后重试。");
        if (!status.value) loadError.value = msg;
        else {
          overviewFailed.value = true;
          overviewMessage.value = msg;
        }
      },
    },
  );
}

function enterExportWizard(): void {
  const s = status.value;
  if (!s) return;
  clearDraft();
  activeWizard.value = "export";
  directory.value =
    (s.operation?.kind === "export" ? s.operation.vaultDirectory : null) ??
    (s.migrationState !== "private" ? s.vaultDirectory : null) ??
    "";
  if (s.migrationState === "private") {
    if (s.operation?.kind === "export" && s.operation.failedVaultId) {
      exportConflictActive.value = true;
      wizardStep.value = 2;
    } else if (
      s.operation?.kind === "export" &&
      s.operation.stepCode === "publish-verify"
    ) {
      wizardStep.value = 2;
    } else {
      wizardStep.value = 1;
    }
  } else if (s.migrationState === "export-ready") {
    wizardStep.value = s.deliveryAcknowledged ? 4 : 3;
  } else if (s.migrationState === "shared" && !s.deliveryAcknowledged) {
    wizardStep.value = 3;
  } else {
    wizardStep.value = 4;
  }
}

function enterImportWizard(revalidateMode = false): void {
  const s = status.value;
  if (!s) return;
  clearDraft();
  const isRevalidate =
    revalidateMode || (s.migrationState !== "private" && !s.rememberedKey);
  activeWizard.value = isRevalidate ? "revalidate" : "import";
  directory.value =
    (s.operation?.kind === "import" ? s.operation.vaultDirectory : null) ??
    (isRevalidate ? s.vaultDirectory : null) ??
    "";
  if (isRevalidate) {
    wizardStep.value = 2;
  } else if (s.migrationState === "import-ready") {
    wizardStep.value = s.rememberedKey ? 4 : 2;
  } else if (s.operation?.kind === "import" && s.importPreview) {
    preview.value = s.importPreview;
    wizardStep.value = 3;
  } else if (s.operation?.kind === "import" && s.operation.vaultDirectory) {
    wizardStep.value = 2;
  } else {
    wizardStep.value = 1;
  }
}

function enterReturnPrivateWizard(): void {
  const s = status.value;
  if (!s) return;
  clearDraft();
  activeWizard.value = "return-private";
  if (s.migrationState === "private-ready" || s.migrationState === "private") {
    wizardStep.value = 3;
  } else if (s.operation?.kind === "prepare-private") {
    wizardStep.value = 2;
  } else {
    wizardStep.value = 1;
  }
}

function resumeFromBanner(): void {
  const w = wizard.value;
  if (!w) return;
  if (w.flow === "export") enterExportWizard();
  else if (w.flow === "import") enterImportWizard(false);
  else if (w.flow === "revalidate") enterImportWizard(true);
  else if (w.flow === "return-private") enterReturnPrivateWizard();
}

function finishWizard(): void {
  clearDraft();
  activeWizard.value = null;
  overviewMessage.value = "";
  overviewFailed.value = false;
}

function requestLeaveWizard(): void {
  if (delivery.value && !status.value?.deliveryAcknowledged) {
    leaveConfirmOpen.value = true;
    return;
  }
  finishWizard();
}

function confirmLeaveWizard(): void {
  leaveConfirmOpen.value = false;
  finishWizard();
}

function selectDirectory(): void {
  const current = generation;
  wizardError.value = "";
  wizardFailed.value = false;
  overviewMessage.value = "";
  overviewFailed.value = false;
  void runScope("migration", "select-dir", async () => {
    const chosen = unwrap(await service.selectDirectory());
    if (chosen && !disposed && current === generation) {
      directory.value = chosen;
      preview.value = null;
      exportConflictActive.value = false;
    }
  });
}

function cancelOperation(): void {
  wizardError.value = "";
  wizardFailed.value = false;
  void runScope("migration", "cancel", async () => {
    if (activeWizard.value === "import" || status.value?.operation?.kind === "import") {
      unwrap(await service.cancelPreview());
    } else if (status.value?.operation?.kind === "export") {
      unwrap(await service.cancelExport());
    }
    finishWizard();
  });
}

function publishExport(recover = false): void {
  const current = generation;
  const target = directory.value;
  wizardError.value = "";
  wizardFailed.value = false;
  void runScope("migration", recover ? "recover" : "publish", async () => {
    const response = recover
      ? await service.resumeExport()
      : await service.exportCredentials(target);
    if (!recover && !response.ok && response.error.code === "export-target-conflict") {
      exportConflictActive.value = true;
      wizardStep.value = 2;
      wizardFailed.value = true;
      wizardError.value = formatUserError("export-target-conflict");
      return;
    }
    const result = unwrap(response);
    await load();
    if (
      !disposed &&
      generation === current &&
      result &&
      !status.value?.deliveryAcknowledged &&
      (status.value?.migrationState === "export-ready" ||
        status.value?.migrationState === "shared") &&
      status.value?.storageVersion === result.storageVersion
    ) {
      delivery.value = result.migrationKey;
      exportConflictActive.value = false;
      wizardStep.value = 3;
    }
  });
}

function clearTargetAndRetryExport(): void {
  const current = generation;
  const op = status.value?.operation;
  if (!op || op.kind !== "export" || !op.vaultDirectory || !op.failedVaultId) {
    wizardFailed.value = true;
    wizardError.value = "目标文件夹信息已变化，请重新检查后重试。";
    return;
  }
  const opId = op.id;
  const failedVaultId = op.failedVaultId;
  const targetDir = op.vaultDirectory;
  wizardError.value = "";
  wizardFailed.value = false;
  void runScope("migration", "clear-export", async () => {
    unwrap(await service.clearExportTarget(opId, failedVaultId));
    exportConflictActive.value = false;
    const result = unwrap(await service.exportCredentials(targetDir));
    await load();
    if (
      !disposed &&
      generation === current &&
      result &&
      !status.value?.deliveryAcknowledged &&
      (status.value?.migrationState === "export-ready" ||
        status.value?.migrationState === "shared") &&
      status.value?.storageVersion === result.storageVersion
    ) {
      delivery.value = result.migrationKey;
      wizardStep.value = 3;
    }
  });
}

function changeDirectoryFromConflict(): void {
  exportConflictActive.value = false;
  void runScope("migration", "cancel", async () => {
    if (status.value?.operation?.kind === "export") {
      unwrap(await service.cancelExport());
    }
    directory.value = "";
    wizardError.value = "";
    wizardFailed.value = false;
    wizardStep.value = 1;
  });
}

function acknowledgeDelivery(): void {
  wizardError.value = "";
  wizardFailed.value = false;
  void runScope("migration", "ack", async () => {
    unwrap(await service.acknowledgeDelivery());
    delivery.value = "";
    wizardStep.value = 4;
  });
}

function verifyImportKey(): void {
  const secret = inputKey.value;
  const target = directory.value;
  const current = generation;
  inputKey.value = "";
  preview.value = null;
  wizardError.value = "";
  wizardFailed.value = false;
  void runScope("migration", "verify", async () => {
    const next = unwrap(
      await service.verifyImport({ vaultDirectory: target, migrationKey: secret }),
    );
    if (!disposed && current === generation && directory.value === target) {
      preview.value = next;
      wizardStep.value = 3;
    }
  });
}

function confirmImport(): void {
  const selected = preview.value;
  if (!selected) return;
  wizardError.value = "";
  wizardFailed.value = false;
  void runScope("migration", "confirm-import", async () => {
    const result = await service.confirmImport(selected.previewId);
    if (!result.ok) {
      const code = errorCodeOf(result.error);
      if (code === "preview-expired" || code === "import-preview-expired") {
        preview.value = null;
        wizardStep.value = 2;
        wizardFailed.value = true;
        wizardError.value = formatUserError(code);
        return;
      }
      throw result.error;
    }
    preview.value = null;
    inputKey.value = "";
    wizardStep.value = 4;
  });
}

function enableShared(confirmationId?: string): void {
  wizardError.value = "";
  wizardFailed.value = false;
  void runScope("migration", "enable-shared", async () => {
    unwrap(await service.enableShared(confirmationId));
    emit("recovered");
  });
}

function preparePrivate(offlineSnapshotAt?: string): void {
  wizardError.value = "";
  wizardFailed.value = false;
  wizardStep.value = 2;
  void runScope("migration", "prepare", async () => {
    unwrap(
      offlineSnapshotAt
        ? await service.returnToPrivate(true, offlineSnapshotAt)
        : await service.returnToPrivate(true),
    );
    wizardStep.value = 3;
  });
}

function switchToPrivate(): void {
  wizardError.value = "";
  wizardFailed.value = false;
  void runScope("migration", "switch-private", async () => {
    unwrap(await service.switchToPrivate());
    wizardStep.value = 3;
    emit("recovered");
  });
}

function retryConnection(): void {
  overviewMessage.value = "";
  overviewFailed.value = false;
  wizardError.value = "";
  wizardFailed.value = false;
  void runScope("migration", "retry", async () => {
    unwrap(await service.retry());
    emit("recovered");
  });
}

function relocate(): void {
  overviewMessage.value = "";
  overviewFailed.value = false;
  void runScope("migration", "relocate", async () => {
    const selected = unwrap(await service.selectDirectory());
    if (selected) unwrap(await service.relocate(selected));
  });
}

function adoptWebVault(): void {
  const target = directory.value;
  const identity = clientId.value.trim();
  const current = generation;
  overviewMessage.value = "";
  overviewFailed.value = false;
  void runScope("migration", "adopt", async () => {
    unwrap(await service.adoptVault(target, identity || undefined));
    if (!disposed && current === generation) clientId.value = "";
  });
}

function checkRelease(): void {
  componentMessage.value = "";
  componentFailed.value = false;
  void runScope("component", "check-release", async () => {
    unwrap(await service.checkRelease());
  });
}

function installRelease(cachedOnly = false): void {
  componentMessage.value = "";
  componentFailed.value = false;
  void runScope(
    "component",
    cachedOnly ? "install-cached" : "install-release",
    async () => {
      let polling = false;
      const timer = setInterval(async () => {
        if (disposed || polling) return;
        polling = true;
        try {
          await load();
        } catch {
          /* Final result is reported by installRelease. */
        } finally {
          polling = false;
        }
      }, 1500);
      try {
        unwrap(await service.installRelease(cachedOnly));
        componentMessage.value = "凭据共享服务组件已安装完成。";
      } finally {
        clearInterval(timer);
      }
    },
  );
}

function installLocal(): void {
  componentMessage.value = "";
  componentFailed.value = false;
  void runScope("component", "install-local", async () => {
    unwrap(await service.install());
    componentMessage.value = "离线安装包已安装完成。";
  });
}

function uninstallComponent(): void {
  componentMessage.value = "";
  componentFailed.value = false;
  void runScope("component", "uninstall", async () => {
    unwrap(await service.uninstall());
    componentMessage.value = "凭据共享服务组件已卸载。";
  });
}

function openComponentDirectory(target: CredentialDirectoryTarget): void {
  if (!service.openDirectory) return;
  componentMessage.value = "";
  componentFailed.value = false;
  void service.openDirectory(target).then(
    result => {
      if (!disposed && !result.ok) {
        componentFailed.value = true;
        componentMessage.value = errorMessageOf(result.error, "无法打开目标文件夹。");
      }
    },
    error => {
      if (!disposed) {
        componentFailed.value = true;
        componentMessage.value = errorMessageOf(error, "无法打开目标文件夹。");
      }
    },
  );
}

function saveReleaseAuth(enabled: boolean, accountId: string | null): void {
  releaseAuthError.value = "";
  void runScope("release-auth", "save", async () => {
    unwrap(await service.setReleaseAuth(enabled, accountId));
  });
}

onMounted(() => {
  unsubscribe = service.subscribe(() => {
    if (!pendingScopes.has("migration")) {
      void load().catch(() => undefined);
    }
  });
  refreshStatus();
});

onUnmounted(() => {
  disposed = true;
  generation++;
  unsubscribe?.();
  clearSecrets();
  preview.value = null;
});
</script>

<template>
  <template v-if="status">
    <ExportWizardFlow
      v-if="activeWizard === 'export'"
      :status="status"
      :step="wizardStep"
      :directory="directory"
      :delivery="delivery"
      :conflict-active="exportConflictActive"
      :migration-busy="migrationBusy"
      :migration-action="pendingActions.migration"
      :error="wizardError"
      :failed="wizardFailed"
      :can-cancel="canCancelOperation"
      @update:directory="directory = $event"
      @update:step="wizardStep = $event"
      @leave="requestLeaveWizard"
      @cancel="cancelOperation"
      @select-directory="selectDirectory"
      @publish="publishExport"
      @clear-and-retry="clearTargetAndRetryExport"
      @change-directory-from-conflict="changeDirectoryFromConflict"
      @acknowledge-delivery="acknowledgeDelivery"
      @enable-shared="enableShared"
      @done="finishWizard" />

    <ImportWizardFlow
      v-else-if="activeWizard === 'import' || activeWizard === 'revalidate'"
      :status="status"
      :step="wizardStep"
      :revalidate="activeWizard === 'revalidate'"
      :directory="directory"
      :input-key="inputKey"
      :preview="preview"
      :migration-busy="migrationBusy"
      :migration-action="pendingActions.migration"
      :error="wizardError"
      :failed="wizardFailed"
      :can-cancel="canCancelOperation"
      @update:directory="directory = $event"
      @update:input-key="inputKey = $event"
      @update:step="wizardStep = $event"
      @leave="requestLeaveWizard"
      @cancel="cancelOperation"
      @select-directory="selectDirectory"
      @verify="verifyImportKey"
      @confirm-import="confirmImport"
      @enable-shared="enableShared"
      @done="finishWizard" />

    <ReturnPrivateWizardFlow
      v-else-if="activeWizard === 'return-private'"
      :status="status"
      :step="wizardStep"
      :migration-busy="migrationBusy"
      :migration-action="pendingActions.migration"
      :error="wizardError"
      :failed="wizardFailed"
      @leave="requestLeaveWizard"
      @prepare="preparePrivate"
      @switch-to-private="switchToPrivate"
      @retry-cleanup="retryConnection"
      @done="finishWizard" />

    <CredentialsOverview
      v-else
      :status="status"
      :desktop="desktop"
      :wizard="wizard"
      :directory="directory"
      :client-id="clientId"
      :refresh-busy="refreshBusy"
      :component-busy="componentBusy"
      :component-action="pendingActions.component"
      :release-auth-busy="releaseAuthBusy"
      :release-auth-error="releaseAuthError"
      :component-message="componentMessage"
      :component-failed="componentFailed"
      :migration-busy="migrationBusy"
      :migration-action="pendingActions.migration"
      :message="overviewMessage"
      :failed="overviewFailed"
      @update:directory="directory = $event"
      @update:client-id="clientId = $event"
      @refresh="refreshStatus"
      @resume-wizard="resumeFromBanner"
      @start-export="enterExportWizard"
      @start-import="enterImportWizard(false)"
      @start-return-private="enterReturnPrivateWizard"
      @start-revalidate="enterImportWizard(true)"
      @retry-connection="retryConnection"
      @retry-cleanup="retryConnection"
      @relocate="relocate"
      @select-directory="selectDirectory"
      @adopt-web="adoptWebVault"
      @check-release="checkRelease"
      @install-release="installRelease"
      @install-local="installLocal"
      @uninstall="uninstallComponent"
      @open-directory="openComponentDirectory"
      @set-release-auth="saveReleaseAuth" />

    <FormDialog
      v-if="leaveConfirmOpen"
      title="暂离将隐藏迁移密钥"
      @close="leaveConfirmOpen = false">
      <div class="dialog-body">
        <p class="dialog-text">
          你尚未确认保存当前显示的迁移密钥。暂离后页面会先隐藏这段密钥，但导出结果不会丢失，稍后可在概览页继续恢复查看。
        </p>
        <div class="dialog-actions">
          <ActionButton variant="outline" @click="leaveConfirmOpen = false">
            留在当前步骤
          </ActionButton>
          <ActionButton variant="primary" @click="confirmLeaveWizard">
            确认暂离
          </ActionButton>
        </div>
      </div>
    </FormDialog>
  </template>

  <section v-else class="content-page credential-storage-manager" aria-label="凭据管理">
    <header class="content-header">
      <h1>凭据管理</h1>
      <ActionButton
        variant="outline"
        icon="refresh"
        :loading="refreshBusy"
        loading-label="正在检查…"
        @click="refreshStatus">
        重新检查
      </ActionButton>
    </header>
    <p class="loading-state" role="status">
      {{ loadError || "正在读取凭据存储状态…" }}
    </p>
  </section>
</template>

<style scoped>
.loading-state {
  color: var(--text-muted);
  font-size: 13px;
}

.dialog-body {
  display: grid;
  gap: 16px;
}

.dialog-text {
  margin: 0;
  font-size: 13px;
  line-height: 1.6;
  color: var(--text-secondary);
}

.dialog-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
</style>
