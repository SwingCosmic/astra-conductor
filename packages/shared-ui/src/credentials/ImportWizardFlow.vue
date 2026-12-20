<script setup lang="ts">
import { computed } from "vue";
import type {
  CredentialImportPreview,
  CredentialManagementStatus,
} from "@astra-conductor/contract/common";
import ActionButton from "../components/ActionButton.vue";
import CredentialWizardShell from "./CredentialWizardShell.vue";
import MigrateToSharedStep from "./MigrateToSharedStep.vue";
import {
  IMPORT_WIZARD_STEPS,
  actionEnabled,
  activeBackendLabel,
  activeBackendTone,
} from "./types";

const props = defineProps<{
  status: CredentialManagementStatus;
  step: number;
  revalidate: boolean;
  directory: string;
  inputKey: string;
  preview: CredentialImportPreview | null;
  migrationBusy: boolean;
  migrationAction: string | null;
  error: string;
  failed: boolean;
  canCancel: boolean;
}>();

const emit = defineEmits<{
  "update:directory": [value: string];
  "update:inputKey": [value: string];
  "update:step": [step: number];
  leave: [];
  cancel: [];
  selectDirectory: [];
  verify: [];
  confirmImport: [];
  enableShared: [confirmationId?: string];
  done: [];
}>();

const installed = computed(() => props.status.installState === "installed");
const directoryLocked = computed(
  () => props.revalidate || Boolean(props.status.operation?.vaultDirectory),
);
const isReconciling = computed(
  () =>
    props.status.migrationState === "import-ready" &&
    props.status.operation?.kind === "enable-shared",
);
const isCompleted = computed(() => props.status.migrationState === "shared");
const conflictIds = computed(
  () => new Set((props.preview?.conflicts ?? []).map(item => item.id)),
);
const confirmImportDisabled = computed(
  () =>
    props.migrationBusy ||
    !props.preview ||
    !actionEnabled(props.status, "confirmImport"),
);
const enableSharedDisabled = computed(
  () =>
    props.migrationBusy ||
    !installed.value ||
    !actionEnabled(props.status, "enableShared") ||
    props.status.frozen,
);
const wizardTitle = computed(() =>
  props.revalidate ? "重新验证迁移密钥" : "从共享库导入",
);
</script>

<template>
  <CredentialWizardShell
    :title="wizardTitle"
    :steps="IMPORT_WIZARD_STEPS"
    :current-step="step"
    :active-backend-label="activeBackendLabel(status.activeBackend)"
    :active-backend-tone="activeBackendTone(status.activeBackend)"
    :can-cancel="canCancel"
    cancel-label="取消本次导入"
    :canceling="migrationBusy && migrationAction === 'cancel'"
    :leave-disabled="migrationBusy && migrationAction === 'enable-shared'"
    @leave="emit('leave')"
    @cancel="emit('cancel')">
    <div :key="'import-body-' + step" class="wizard-step-body">
      <!-- Step 1: 选择共享文件夹 -->
      <form
        v-if="step === 1"
        class="wizard-form"
        @submit.prevent="emit('update:step', 2)">
        <div class="step-heading">
          <h2>选择已有的共享文件夹</h2>
          <p>请选择由其他应用导出的共享凭据文件夹，随后输入对应的迁移密钥进行验证。</p>
        </div>

        <div class="field-group">
          <label for="cred-desktop-directory">共享文件夹</label>
          <div class="input-with-action">
            <input
              id="cred-desktop-directory"
              :value="directory"
              data-form-mode="import"
              placeholder="例如：D:\Shared\AstraVault"
              :disabled="migrationBusy || directoryLocked"
              @input="
                emit('update:directory', ($event.target as HTMLInputElement).value.trim())
              " />
            <ActionButton
              v-if="status.directorySelectionAvailable"
              variant="outline"
              :disabled="migrationBusy || directoryLocked"
              @click="emit('selectDirectory')">
              选择目录
            </ActionButton>
          </div>
        </div>

        <p v-if="!installed" class="inline-error" role="status">
          请先安装兼容的凭据共享服务组件后再执行导入。
        </p>
        <p v-if="error" class="inline-error" role="alert">{{ error }}</p>
      </form>

      <!-- Step 2: 输入并验证迁移密钥 -->
      <form v-else-if="step === 2" class="wizard-form" @submit.prevent="emit('verify')">
        <div class="step-heading">
          <h2>{{ revalidate ? "重新验证迁移密钥" : "输入迁移密钥" }}</h2>
          <p>
            {{
              revalidate
                ? "本机保存的共享密钥需要重新验证。请输入此前导出时保存的迁移密钥。"
                : "请输入导出该共享库时生成的迁移密钥。密钥仅用于本次验证，提交后立即清空输入框。"
            }}
          </p>
        </div>

        <div class="field-group">
          <div class="label-row">
            <span class="field-label">共享文件夹</span>
            <button
              v-if="!directoryLocked"
              type="button"
              class="ghost-action"
              :disabled="migrationBusy"
              @click="emit('update:step', 1)">
              更换目录
            </button>
          </div>
          <code class="path-field" :title="directory">{{ directory || "尚未选择" }}</code>
        </div>

        <div class="field-group">
          <label for="cred-import-key">迁移密钥</label>
          <input
            id="cred-import-key"
            class="mono-input"
            :value="inputKey"
            type="password"
            autocomplete="off"
            placeholder="粘贴迁移密钥"
            :disabled="migrationBusy"
            @input="emit('update:inputKey', ($event.target as HTMLInputElement).value)" />
        </div>

        <p v-if="error" class="inline-error" role="alert">{{ error }}</p>
      </form>

      <!-- Step 3: 预览与冲突核对 -->
      <div
        v-else-if="step === 3 && preview"
        class="wizard-section"
        data-section="import-preview"
        aria-label="导入账号预览">
        <div class="step-heading">
          <h2>核对即将导入的账号</h2>
          <p>
            验证通过，共发现
            <strong class="tabular-nums">{{ preview.recordCount }}</strong>
            条共享凭据。此预览仅在短时间内有效，请尽快确认导入。
          </p>
        </div>

        <div class="preview-table-wrap">
          <table class="preview-table">
            <thead>
              <tr>
                <th>供应商</th>
                <th>账号标识</th>
                <th>状态</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="item in preview.accounts"
                :key="item.id"
                :class="{ 'is-conflict': conflictIds.has(item.id) }">
                <td>
                  <strong>{{ item.provider }}</strong>
                </td>
                <td class="mono-cell">{{ item.maskedIdentifier }}</td>
                <td>
                  <span v-if="conflictIds.has(item.id)" class="row-badge is-warning">
                    本机已有相同账号
                  </span>
                  <span v-else class="row-badge is-ok">可直接接入</span>
                </td>
              </tr>
              <tr v-if="!preview.accounts.length">
                <td colspan="3" class="empty-cell">共享文件夹中暂未包含账号记录。</td>
              </tr>
            </tbody>
          </table>
        </div>

        <div v-if="preview.conflicts?.length" class="callout is-warning">
          <h3>发现 {{ preview.conflicts.length }} 个重复账号</h3>
          <p>
            确认导入后会保留本机内置存储中的原有副本；切换到共享存储后，将优先使用共享文件夹中的最新凭据。
          </p>
        </div>

        <p v-if="error" class="inline-error" role="alert">{{ error }}</p>
      </div>

      <!-- Step 4: 切换到共享存储 -->
      <MigrateToSharedStep
        v-else
        :status="status"
        :reconciling="isReconciling"
        :error="error"
        :failed="failed"
        source-label="导入" />
    </div>

    <template #footer-left>
      <div :key="'import-fl-' + step" class="footer-group">
        <ActionButton
          v-if="step === 1 || (step === 2 && directoryLocked)"
          variant="outline"
          :disabled="migrationBusy"
          @click="emit('leave')">
          {{ step === 1 ? "取消" : "暂离返回概览" }}
        </ActionButton>
        <ActionButton
          v-else-if="step === 2"
          variant="outline"
          :disabled="migrationBusy"
          @click="emit('update:step', 1)">
          ← 返回选择目录
        </ActionButton>
        <ActionButton
          v-else-if="step === 3"
          variant="outline"
          :disabled="migrationBusy"
          @click="emit('update:step', 2)">
          ← 重新输入密钥
        </ActionButton>
      </div>
    </template>

    <template #footer-right>
      <div :key="'import-fr-' + step" class="footer-group">
        <ActionButton
          v-if="step === 1"
          variant="primary"
          size="lg"
          :disabled="migrationBusy || !installed || !directory"
          @click="emit('update:step', 2)">
          下一步：验证迁移密钥 →
        </ActionButton>

        <ActionButton
          v-else-if="step === 2"
          variant="primary"
          size="lg"
          :loading="migrationBusy && migrationAction === 'verify'"
          loading-label="正在验证…"
          :disabled="migrationBusy || !installed || !directory || !inputKey"
          @click="emit('verify')">
          {{ failed ? "重试验证" : "验证迁移密钥 →" }}
        </ActionButton>

        <ActionButton
          v-else-if="step === 3"
          variant="primary"
          size="lg"
          :loading="migrationBusy && migrationAction === 'confirm-import'"
          loading-label="正在确认导入…"
          :disabled="confirmImportDisabled"
          @click="emit('confirmImport')">
          确认导入并保存本机密钥 →
        </ActionButton>

        <ActionButton
          v-else-if="isCompleted"
          variant="primary"
          size="lg"
          @click="emit('done')">
          完成并返回概览
        </ActionButton>

        <ActionButton
          v-else
          variant="primary"
          size="lg"
          :loading="migrationBusy && migrationAction === 'enable-shared'"
          loading-label="正在切换…"
          :disabled="enableSharedDisabled"
          @click="emit('enableShared', status.migrationReview?.id)">
          {{
            status.migrationReview
              ? "使用共享库最新内容并切换"
              : isReconciling
                ? "重新核对并继续切换"
                : failed
                  ? "重试切换"
                  : "切换到共享存储"
          }}
        </ActionButton>
      </div>
    </template>
  </CredentialWizardShell>
</template>

<style scoped>
.wizard-step-body {
  display: contents;
}

.footer-group {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.wizard-form,
.wizard-section {
  display: grid;
  gap: 14px;
}

.step-heading h2 {
  margin: 0 0 6px;
  font-size: 16px;
  font-weight: 650;
  color: var(--text-primary);
}

.step-heading p {
  margin: 0;
  font-size: 13px;
  line-height: 1.6;
  color: var(--text-secondary);
}

.field-group {
  display: grid;
  gap: 6px;
}

.field-group label,
.field-label {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.label-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.mono-input {
  width: 100%;
  box-sizing: border-box;
  height: var(--control-h-md);
  padding: 0 10px;
  border: 1px solid var(--border-control);
  border-radius: var(--radius-sm);
  background: var(--surface);
  color: var(--text-primary);
  font-family: "Cascadia Mono", "JetBrains Mono", Consolas, monospace;
  font-size: 13px;
}

.mono-input:disabled {
  background: var(--surface-disabled);
  color: var(--text-muted);
}

.preview-table-wrap {
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  overflow: auto;
  max-height: 280px;
}

.preview-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
}

.preview-table th {
  padding: 9px 12px;
  text-align: left;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-muted);
  background: var(--surface-subtle);
  border-bottom: 1px solid var(--border-subtle);
}

.preview-table td {
  padding: 9px 12px;
  border-bottom: 1px solid var(--border-faint);
  color: var(--text-primary);
}

.preview-table tr:last-child td {
  border-bottom: 0;
}

.preview-table tr.is-conflict td {
  background: var(--status-warning-bg);
}

.mono-cell {
  font-family: "Cascadia Mono", "JetBrains Mono", Consolas, monospace;
  font-size: 12px;
  color: var(--text-secondary);
}

.empty-cell {
  text-align: center;
  color: var(--text-muted);
  padding: 20px 12px;
}

.row-badge {
  display: inline-flex;
  align-items: center;
  height: 22px;
  padding: 0 8px;
  border-radius: var(--radius-xs);
  font-size: 11.5px;
  font-weight: 600;
  white-space: nowrap;
}

.row-badge.is-ok {
  color: var(--status-success-fg);
  background: var(--status-success-bg);
}

.row-badge.is-warning {
  color: var(--status-warning-fg);
  background: var(--status-warning-bg);
  border: 1px solid var(--status-warning-border);
}

.callout {
  padding: 11px 14px;
  border-radius: var(--radius-md);
  font-size: 12.5px;
  line-height: 1.6;
}

.callout h3 {
  margin: 0 0 4px;
  font-size: 13.5px;
  font-weight: 650;
}

.callout p {
  margin: 0;
}

.callout.is-warning {
  color: var(--status-warning-fg);
  background: var(--status-warning-bg);
  border: 1px solid var(--status-warning-border);
}

.inline-error {
  margin: 0;
  padding: 9px 12px;
  border-radius: var(--radius-sm);
  background: var(--status-danger-bg);
  border: 1px solid var(--status-danger-border);
  color: var(--status-danger-fg);
  font-size: 12.5px;
  line-height: 1.5;
}
</style>
