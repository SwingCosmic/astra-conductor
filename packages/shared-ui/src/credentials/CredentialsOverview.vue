<script setup lang="ts">
import { computed } from "vue";
import type {
  CredentialDirectoryTarget,
  CredentialManagementStatus,
  CredentialWizardProjection,
} from "@astra-conductor/contract/common";
import ActionButton from "../components/ActionButton.vue";
import CollapsiblePanel from "../components/CollapsiblePanel.vue";
import BrokerComponentCard from "./BrokerComponentCard.vue";
import WebAdoptVaultFlow from "./WebAdoptVaultFlow.vue";
import {
  actionDisabledReason,
  actionEnabled,
  activeBackendLabel,
  activeBackendTone,
  formatPlainWizardSummary,
  formatRevisionCount,
  formatTimestamp,
  serviceStateLabel,
  storageStatusTitle,
  wizardResumeButtonLabel,
} from "./types";

const props = defineProps<{
  status: CredentialManagementStatus;
  desktop: boolean;
  wizard: CredentialWizardProjection | null;
  directory: string;
  clientId: string;
  refreshBusy: boolean;
  componentBusy: boolean;
  componentAction: string | null;
  releaseAuthBusy: boolean;
  releaseAuthError: string;
  componentMessage: string;
  componentFailed: boolean;
  migrationBusy: boolean;
  migrationAction: string | null;
  message: string;
  failed: boolean;
}>();

const emit = defineEmits<{
  "update:directory": [value: string];
  "update:clientId": [value: string];
  refresh: [];
  resumeWizard: [];
  startExport: [];
  startImport: [];
  startReturnPrivate: [];
  startRevalidate: [];
  retryConnection: [];
  retryCleanup: [];
  relocate: [];
  selectDirectory: [];
  adoptWeb: [];
  checkRelease: [];
  installRelease: [cachedOnly: boolean];
  installLocal: [];
  uninstall: [];
  openDirectory: [target: CredentialDirectoryTarget];
  setReleaseAuth: [enabled: boolean, accountId: string | null];
}>();

const state = computed(() => props.status.migrationState);
const installed = computed(() => props.status.installState === "installed");
const uninstalling = computed(
  () => props.componentBusy && props.componentAction === "uninstall",
);
const canExport = computed(
  () =>
    installed.value &&
    !uninstalling.value &&
    !props.migrationBusy &&
    actionEnabled(props.status, "exportCredentials"),
);
const canImport = computed(
  () =>
    installed.value &&
    !uninstalling.value &&
    !props.migrationBusy &&
    actionEnabled(props.status, "verifyImport"),
);
const canReturnPrivate = computed(
  () =>
    !uninstalling.value &&
    !props.migrationBusy &&
    (state.value === "private-ready" ||
      (actionEnabled(props.status, "returnToPrivate") &&
        (props.status.activeBackend === "shared" || Boolean(props.status.snapshotAt)))),
);
const canEnableShared = computed(
  () =>
    installed.value &&
    !uninstalling.value &&
    !props.migrationBusy &&
    actionEnabled(props.status, "enableShared"),
);
const hasCleanupPending = computed(
  () => props.status.keyCleanupPending || props.status.sessionCleanupPending,
);
const activeStatusPillClass = computed(() => {
  const tone = activeBackendTone(props.status.activeBackend);
  return tone === "success" ? "is-enabled" : tone === "info" ? "is-brand" : "is-warning";
});
const exportBlockedHint = computed(() => {
  if (uninstalling.value) return "正在卸载组件，请稍候";
  if (!installed.value) return "请先安装兼容的凭据共享服务组件";
  if (props.status.operation?.kind === "import") return "请先完成或取消当前导入";
  return actionDisabledReason(props.status, "exportCredentials");
});
const importBlockedHint = computed(() => {
  if (uninstalling.value) return "正在卸载组件，请稍候";
  if (!installed.value) return "请先安装兼容的凭据共享服务组件";
  if (props.status.operation?.kind === "export") return "请先完成或取消当前导出";
  return actionDisabledReason(props.status, "verifyImport");
});
const migrateBlockedHint = computed(() => {
  if (uninstalling.value) return "正在卸载组件，请稍候";
  if (!installed.value) return "当前组件不兼容或未安装，请先在下方更新组件";
  return actionDisabledReason(props.status, "enableShared");
});
const returnBlockedHint = computed(() => {
  if (uninstalling.value) return "正在卸载组件，请稍候";
  if (props.status.activeBackend === "unavailable" && !props.status.snapshotAt) {
    return "共享存储暂不可用，且本机尚无历史备份";
  }
  return actionDisabledReason(props.status, "returnToPrivate");
});
const keyDeliveryLabel = computed(() => {
  if (state.value === "private-ready" || props.status.snapshotAt) {
    return formatTimestamp(props.status.snapshotAt);
  }
  if (
    state.value === "export-ready" ||
    props.status.capabilities?.recoverDelivery?.state === "enabled"
  ) {
    return props.status.deliveryAcknowledged ? "已确认保存" : "等待确认保存";
  }
  return "无需操作";
});
const keyDeliveryTitle = computed(() => {
  if (state.value === "private-ready" || props.status.snapshotAt) {
    return "最近本地备份";
  }
  return "迁移密钥状态";
});
const showResumeBanner = computed(
  () => props.desktop && Boolean(props.wizard?.requiresAttention),
);
const accountsSummary = computed(
  () => `共 ${props.status.accounts?.length ?? 0} 个脱敏账号`,
);
</script>

<template>
  <section class="content-page credential-storage-manager" aria-label="凭据管理">
    <header class="content-header">
      <div>
        <h1>凭据管理</h1>
        <p class="page-subtitle">管理本机内置存储与多应用共享凭据文件夹。</p>
      </div>
      <div class="header-actions">
        <ActionButton
          variant="outline"
          icon="refresh"
          :loading="refreshBusy"
          loading-label="正在检查…"
          @click="emit('refresh')">
          重新检查
        </ActionButton>
      </div>
    </header>

    <!-- 置顶待续办流程横幅 -->
    <div
      v-if="showResumeBanner && wizard"
      class="resume-banner"
      data-section="resume-banner"
      role="region"
      aria-label="待继续的设置流程">
      <div class="resume-banner-body">
        <div class="resume-banner-head">
          <span v-if="wizard.totalSteps > 0" class="step-badge tabular-nums">
            第 {{ wizard.stepIndex }} / {{ wizard.totalSteps }} 步
          </span>
          <strong>{{ formatPlainWizardSummary(status, wizard) }}</strong>
        </div>
        <p class="resume-banner-note">
          当前仍在使用：{{
            activeBackendLabel(status.activeBackend)
          }}。点击右侧按钮可从上次中断的位置继续。
        </p>
      </div>
      <ActionButton
        variant="primary"
        :loading="!wizard.resumable && migrationBusy && migrationAction === 'retry'"
        loading-label="正在重连…"
        :disabled="
          wizard.resumable
            ? uninstalling ||
              (wizard.stepCode === 'review-migrate' && !installed) ||
              (wizard.stepCode === 'deliver-key' &&
                !installed &&
                state !== 'export-ready')
            : migrationBusy || !actionEnabled(status, 'retry')
        "
        @click="wizard.resumable ? emit('resumeWizard') : emit('retryConnection')">
        {{ wizardResumeButtonLabel(wizard) }}
      </ActionButton>
    </div>

    <!-- 当前存储状态摘要卡 -->
    <section class="settings-card summary-card" aria-label="当前凭据存储状态">
      <div class="summary-card-header">
        <h2>{{ storageStatusTitle(status) }}</h2>
        <span class="status-pill" :class="activeStatusPillClass">
          <i></i>{{ activeBackendLabel(status.activeBackend) }}
        </span>
      </div>

      <div class="metric-grid">
        <div class="metric-item">
          <span class="metric-label">当前存储模式</span>
          <strong class="metric-value">
            {{ status.selectedBackend === "shared" ? "共享存储" : "本机内置存储" }}
          </strong>
        </div>
        <div class="metric-item">
          <span class="metric-label">共享凭据数量</span>
          <strong class="metric-value tabular-nums"> {{ status.recordCount }} 条 </strong>
        </div>
        <div v-if="desktop" class="metric-item">
          <span class="metric-label">本机共享密钥</span>
          <strong class="metric-value">
            {{ status.rememberedKey ? "已记住" : "未记住" }}
          </strong>
        </div>
        <div v-if="desktop" class="metric-item">
          <span class="metric-label">{{ keyDeliveryTitle }}</span>
          <strong class="metric-value tabular-nums">{{ keyDeliveryLabel }}</strong>
        </div>
      </div>

      <div v-if="status.vaultDirectory" class="vault-dir-row">
        <span class="vault-dir-label">共享文件夹</span>
        <div class="input-with-action">
          <code class="path-field" :title="status.vaultDirectory">{{
            status.vaultDirectory
          }}</code>
          <ActionButton
            v-if="desktop && state !== 'private' && status.directorySelectionAvailable"
            variant="outline"
            :loading="migrationBusy && migrationAction === 'relocate'"
            loading-label="正在变更…"
            :disabled="migrationBusy || uninstalling"
            @click="emit('relocate')">
            变更共享目录
          </ActionButton>
        </div>
      </div>

      <div v-if="hasCleanupPending" class="cleanup-strip" role="status">
        <span>本机保存的旧共享密钥尚未完全移除，这不影响当前正常使用。</span>
        <ActionButton
          variant="outline"
          size="sm"
          :loading="migrationBusy && migrationAction === 'retry'"
          loading-label="正在清理…"
          :disabled="migrationBusy"
          @click="emit('retryCleanup')">
          重试清理旧密钥
        </ActionButton>
      </div>

      <p
        v-if="message"
        class="overview-feedback"
        :class="{ 'is-error': failed }"
        :role="failed ? 'alert' : 'status'">
        {{ message }}
      </p>
    </section>

    <!-- Web 宿主轻量接入流 -->
    <WebAdoptVaultFlow
      v-if="status.migrationState === null && status.role === 'receiver'"
      :status="status"
      :directory="directory"
      :client-id="clientId"
      :migration-busy="migrationBusy"
      :migration-action="migrationAction"
      :error="failed ? message : ''"
      @update:directory="emit('update:directory', $event)"
      @update:client-id="emit('update:clientId', $event)"
      @select-directory="emit('selectDirectory')"
      @adopt="emit('adoptWeb')"
      @retry="emit('retryConnection')" />

    <!-- 桌面端向导入口区 -->
    <section v-else-if="desktop" class="cred-entry-section" aria-label="存储迁移与恢复">
      <!-- 状态：本机内置存储 -->
      <div v-if="state === 'private'" class="cred-entry-grid">
        <article class="entry-card">
          <h3>导出到共享存储</h3>
          <p>将当前内置账号加密导出到共享文件夹，方便本机其他应用共同使用。</p>
          <p v-if="exportBlockedHint" class="entry-hint">{{ exportBlockedHint }}</p>
          <div class="entry-actions">
            <ActionButton
              variant="accent"
              :disabled="!canExport"
              @click="emit('startExport')">
              {{ status.operation?.kind === "export" ? "继续导出向导" : "导出凭据" }}
            </ActionButton>
          </div>
        </article>

        <article class="entry-card">
          <h3>从共享库导入</h3>
          <p>使用迁移密钥接入其他应用已经导出的共享凭据文件夹。</p>
          <p v-if="importBlockedHint" class="entry-hint">{{ importBlockedHint }}</p>
          <div class="entry-actions">
            <ActionButton
              variant="outline"
              :disabled="!canImport"
              @click="emit('startImport')">
              {{ status.operation?.kind === "import" ? "继续导入向导" : "导入凭据" }}
            </ActionButton>
          </div>
        </article>
      </div>

      <!-- 状态：等待切换到共享存储 -->
      <div
        v-else-if="state === 'export-ready' || state === 'import-ready'"
        class="cred-entry-grid">
        <article class="entry-card is-highlight">
          <h3>
            {{ state === "export-ready" ? "继续完成导出与切换" : "继续完成导入与切换" }}
          </h3>
          <p>
            {{
              state === "export-ready" && !status.deliveryAcknowledged
                ? "迁移密钥尚未确认保存。请进入向导复制保存密钥后，再切换到共享存储。"
                : state === "import-ready" && !status.rememberedKey
                  ? "本机尚未保存共享密钥，请重新验证迁移密钥后再切换。"
                  : "准备工作已就绪，点击下方按钮进入最后一步并切换到共享存储。"
            }}
          </p>
          <p v-if="migrateBlockedHint" class="entry-hint">{{ migrateBlockedHint }}</p>
          <div class="entry-actions">
            <ActionButton
              v-if="state === 'import-ready' && !status.rememberedKey"
              variant="accent"
              :disabled="!installed || uninstalling || migrationBusy"
              @click="emit('startRevalidate')">
              重新验证迁移密钥
            </ActionButton>
            <ActionButton
              v-else
              variant="accent"
              :disabled="!canEnableShared"
              @click="emit('resumeWizard')">
              {{
                state === "export-ready" && !status.deliveryAcknowledged
                  ? "继续保存迁移密钥"
                  : "继续切换到共享存储"
              }}
            </ActionButton>
          </div>
        </article>
      </div>

      <!-- 状态：共享存储或本地备份待切换 -->
      <div
        v-else-if="state === 'shared' || state === 'private-ready'"
        class="cred-entry-grid">
        <article
          class="entry-card"
          :class="{ 'is-highlight': state === 'private-ready' }">
          <h3>
            {{ state === "private-ready" ? "继续切回本机内置存储" : "切回本机内置存储" }}
          </h3>
          <p>
            {{
              state === "private-ready"
                ? "本地备份已检查通过，可以随时完成切回。本机其他应用不受影响。"
                : "将共享凭据备份回本机内置存储，之后可独立使用而不依赖共享文件夹。"
            }}
          </p>
          <p v-if="returnBlockedHint" class="entry-hint">{{ returnBlockedHint }}</p>
          <div class="entry-actions">
            <ActionButton
              variant="outline"
              :disabled="!canReturnPrivate"
              @click="emit('startReturnPrivate')">
              {{ state === "private-ready" ? "继续切回内置存储" : "准备返回内置存储" }}
            </ActionButton>
          </div>
        </article>

        <article v-if="status.activeBackend === 'unavailable'" class="entry-card">
          <h3>恢复连接共享存储</h3>
          <p>
            {{
              status.rememberedKey
                ? "当前无法连接到共享文件夹或共享服务，可尝试重新连接。"
                : "本机共享密钥需要重新验证，验证后即可恢复共享连接。"
            }}
          </p>
          <div class="entry-actions">
            <ActionButton
              v-if="status.rememberedKey"
              variant="outline"
              :loading="migrationBusy && migrationAction === 'retry'"
              loading-label="正在重连…"
              :disabled="migrationBusy || !actionEnabled(status, 'retry')"
              @click="emit('retryConnection')">
              重试连接
            </ActionButton>
            <ActionButton
              v-else
              variant="outline"
              :disabled="!installed || uninstalling || migrationBusy"
              @click="emit('startRevalidate')">
              重新验证迁移密钥
            </ActionButton>
          </div>
        </article>
      </div>
    </section>

    <!-- 共享库脱敏账号清单（默认折叠） -->
    <CollapsiblePanel
      v-if="status.accounts?.length"
      variant="card"
      :default-open="false"
      title="共享库账号清单"
      :summary="accountsSummary"
      class="accounts-panel">
      <div class="accounts-table-wrap">
        <table class="accounts-table">
          <thead>
            <tr>
              <th>供应商</th>
              <th>账号标识</th>
              <th>更新进度</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="item in status.accounts" :key="item.id">
              <td>
                <strong>{{ item.provider }}</strong>
              </td>
              <td class="mono-cell">{{ item.maskedIdentifier }}</td>
              <td class="tabular-nums">{{ formatRevisionCount(item.revision) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </CollapsiblePanel>

    <!-- 凭据共享服务组件卡 -->
    <BrokerComponentCard
      :status="status"
      :desktop="desktop"
      :component-busy="componentBusy"
      :component-action="componentAction"
      :release-auth-busy="releaseAuthBusy"
      :release-auth-error="releaseAuthError"
      :component-message="componentMessage"
      :component-failed="componentFailed"
      @check-release="emit('checkRelease')"
      @install-release="emit('installRelease', $event)"
      @install-local="emit('installLocal')"
      @uninstall="emit('uninstall')"
      @open-directory="emit('openDirectory', $event)"
      @set-release-auth="
        (enabled, accountId) => emit('setReleaseAuth', enabled, accountId)
      " />

    <p class="service-footnote">
      服务运行状态：{{ serviceStateLabel(status.serviceState) }}
    </p>
  </section>
</template>

<style scoped>
.page-subtitle {
  margin: 4px 0 0;
  color: var(--text-muted);
  font-size: 13px;
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.resume-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
  margin-bottom: 14px;
  padding: 13px 16px;
  border: 1px solid var(--status-warning-border);
  border-left: 3px solid var(--status-warning);
  border-radius: var(--radius-md);
  background: var(--status-warning-bg);
}

.resume-banner-body {
  display: grid;
  gap: 4px;
  min-width: 0;
  flex: 1 1 280px;
}

.resume-banner-head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  color: var(--status-warning-fg);
  font-size: 13.5px;
}

.step-badge {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 7px;
  border-radius: var(--radius-xs);
  background: var(--surface);
  border: 1px solid var(--status-warning-border);
  color: var(--status-warning-fg);
  font-size: 11.5px;
  font-weight: 650;
}

.resume-banner-note {
  margin: 0;
  font-size: 12.5px;
  color: var(--text-secondary);
}

.summary-card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin: 0 -18px 12px;
  padding: 11px 18px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--surface-subtle);
}

.summary-card-header h2 {
  margin: 0;
  padding: 0;
  border: 0;
  background: transparent;
  font-size: 14.5px;
  font-weight: 650;
}

.status-pill.is-warning {
  color: var(--status-warning-fg);
  background: var(--status-warning-bg);
}

.metric-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.metric-item {
  display: grid;
  gap: 3px;
  padding: 10px 12px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  background: var(--surface-subtle);
}

.metric-label {
  font-size: 12px;
  color: var(--text-muted);
}

.metric-value {
  font-size: 13.5px;
  color: var(--text-primary);
}

.vault-dir-row {
  display: grid;
  gap: 5px;
  margin-top: 12px;
}

.vault-dir-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-muted);
}

.cleanup-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  margin-top: 12px;
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  background: var(--status-warning-bg);
  border: 1px solid var(--status-warning-border);
  color: var(--status-warning-fg);
  font-size: 12.5px;
}

.overview-feedback {
  margin: 10px 0 0;
  font-size: 12.5px;
  color: var(--text-secondary);
}

.overview-feedback.is-error {
  color: var(--status-danger-fg);
}

.cred-entry-section {
  margin-bottom: 14px;
}

.cred-entry-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: 12px;
}

.entry-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 16px 18px;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--surface);
  box-shadow: var(--shadow-card);
}

.entry-card.is-highlight {
  border-color: var(--brand-border);
  background: var(--brand-soft);
}

.entry-card h3 {
  margin: 0;
  font-size: 14px;
  font-weight: 650;
  color: var(--text-primary);
}

.entry-card p {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--text-secondary);
}

.entry-hint {
  color: var(--status-warning-fg) !important;
  font-size: 12px !important;
}

.entry-actions {
  margin-top: auto;
  padding-top: 6px;
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.accounts-panel {
  margin-bottom: 14px;
}

.accounts-table-wrap {
  overflow-x: auto;
}

.accounts-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
}

.accounts-table th {
  padding: 8px 12px;
  text-align: left;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-muted);
  border-bottom: 1px solid var(--border-subtle);
}

.accounts-table td {
  padding: 9px 12px;
  border-bottom: 1px solid var(--border-faint);
  color: var(--text-primary);
}

.accounts-table tr:last-child td {
  border-bottom: 0;
}

.mono-cell {
  font-family: "Cascadia Mono", "JetBrains Mono", Consolas, monospace;
  font-size: 12px;
  color: var(--text-secondary);
}

.service-footnote {
  margin: 6px 0 0;
  color: var(--text-muted);
  font-size: 12.5px;
}

@media (max-width: 560px) {
  .metric-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
