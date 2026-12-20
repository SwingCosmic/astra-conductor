<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { CredentialManagementStatus } from "@astra-conductor/contract/common";
import ActionButton from "../components/ActionButton.vue";
import AppIcon from "../components/AppIcon.vue";
import CredentialWizardShell from "./CredentialWizardShell.vue";
import MigrateToSharedStep from "./MigrateToSharedStep.vue";
import {
  EXPORT_WIZARD_STEPS,
  actionEnabled,
  activeBackendLabel,
  activeBackendTone,
} from "./types";

const props = defineProps<{
  status: CredentialManagementStatus;
  step: number;
  directory: string;
  delivery: string;
  conflictActive: boolean;
  migrationBusy: boolean;
  migrationAction: string | null;
  error: string;
  failed: boolean;
  canCancel: boolean;
}>();

const emit = defineEmits<{
  "update:directory": [value: string];
  "update:step": [step: number];
  leave: [];
  cancel: [];
  selectDirectory: [];
  publish: [recover: boolean];
  clearAndRetry: [];
  acknowledgeDelivery: [];
  enableShared: [confirmationId?: string];
  done: [];
  changeDirectoryFromConflict: [];
}>();

const confirmClearChecked = ref(false);
const copied = ref(false);
let copyTimer: ReturnType<typeof setTimeout> | null = null;

const installed = computed(() => props.status.installState === "installed");
const directoryLocked = computed(() => Boolean(props.status.operation?.vaultDirectory));
const isConflict = computed(
  () =>
    props.conflictActive ||
    (props.status.migrationState === "private" &&
      Boolean(props.status.operation?.failedVaultId)),
);
const isReconciling = computed(
  () =>
    props.status.migrationState === "export-ready" &&
    props.status.operation?.kind === "enable-shared",
);
const isCompleted = computed(() => props.status.migrationState === "shared");
const conflictDirectory = computed(
  () => props.status.operation?.vaultDirectory || props.directory,
);
const enableSharedDisabled = computed(
  () =>
    props.migrationBusy ||
    !installed.value ||
    !actionEnabled(props.status, "enableShared") ||
    props.status.frozen,
);

watch(isConflict, value => {
  if (!value) confirmClearChecked.value = false;
});

function startPublish(): void {
  emit("update:step", 2);
  emit("publish", false);
}

async function copyKey(): Promise<void> {
  if (!props.delivery) return;
  try {
    await navigator.clipboard?.writeText(props.delivery);
    copied.value = true;
    if (copyTimer) clearTimeout(copyTimer);
    copyTimer = setTimeout(() => {
      copied.value = false;
    }, 2200);
  } catch {
    copied.value = false;
  }
}
</script>

<template>
  <CredentialWizardShell
    title="导出到共享存储"
    :steps="EXPORT_WIZARD_STEPS"
    :current-step="step"
    :active-backend-label="activeBackendLabel(status.activeBackend)"
    :active-backend-tone="activeBackendTone(status.activeBackend)"
    :can-cancel="canCancel"
    cancel-label="取消本次导出"
    :canceling="migrationBusy && migrationAction === 'cancel'"
    :leave-disabled="migrationBusy && migrationAction === 'enable-shared'"
    @leave="emit('leave')"
    @cancel="emit('cancel')">
    <div :key="'export-body-' + step" class="wizard-step-body">
      <!-- Step 1: 选择文件夹 -->
      <form v-if="step === 1" class="wizard-form" @submit.prevent="startPublish">
        <div class="step-heading">
          <h2>选择要导出的共享文件夹</h2>
          <p>
            请选择一个空文件夹（或本机准备共用的共享凭据文件夹），导出后可将其接入其他应用。
          </p>
        </div>

        <div class="field-group">
          <label for="cred-desktop-directory">共享文件夹</label>
          <div class="input-with-action">
            <input
              id="cred-desktop-directory"
              :value="directory"
              data-form-mode="export"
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

        <div v-if="directoryLocked" class="callout is-info" role="status">
          当前正在继续上次未完成的导出操作，目标文件夹已锁定。如需更换位置，请先点击右上角「取消本次导出」。
        </div>

        <div class="callout is-warning">
          导出后，共享副本与本机内置存储将各自独立更新。对于需要自动续期的登录账号，如果两边同时使用并刷新，旧登录状态可能会失效，需要重新登录。
        </div>

        <p v-if="!installed" class="inline-error" role="status">
          请先安装兼容的凭据共享服务组件后再执行导出。
        </p>
        <p v-if="error" class="inline-error" role="alert">{{ error }}</p>
      </form>

      <!-- Step 2: 发布并检查 / 冲突处理 -->
      <div v-else-if="step === 2" class="wizard-section">
        <template v-if="isConflict">
          <div class="callout is-danger" role="alert">
            <h3>目标文件夹中已有其他共享凭据库</h3>
            <p>
              无法直接覆盖导出到以下位置。如果你确认其中不再需要保留旧数据，可以勾选风险确认后清空该文件夹并重新导出；否则请取消本次导出或更换其他空文件夹。
            </p>
          </div>

          <div class="field-group">
            <span class="field-label">冲突文件夹</span>
            <code class="path-field" :title="conflictDirectory">{{
              conflictDirectory
            }}</code>
          </div>

          <label class="risk-check">
            <input
              v-model="confirmClearChecked"
              type="checkbox"
              data-action="confirm-clear-target"
              :disabled="migrationBusy" />
            <span
              >我已了解清空操作会删除该文件夹内的已有凭据和授权记录，且无法恢复。</span
            >
          </label>

          <div class="conflict-actions">
            <ActionButton
              variant="outline"
              :disabled="migrationBusy"
              @click="emit('changeDirectoryFromConflict')">
              更换其他目录
            </ActionButton>
            <ActionButton
              variant="outline"
              :loading="migrationBusy && migrationAction === 'publish'"
              loading-label="正在重试…"
              :disabled="migrationBusy || !installed"
              @click="emit('publish', false)">
              重试检查
            </ActionButton>
          </div>

          <p v-if="error" class="inline-error" role="alert">{{ error }}</p>
        </template>

        <template v-else>
          <div class="step-heading">
            <h2>{{ migrationBusy ? "正在导出并检查数据完整性" : "导出准备与检查" }}</h2>
            <p>应用会把当前内置账号加密写入共享文件夹，并核对文件完整可用。</p>
          </div>

          <ul class="progress-list">
            <li :class="{ 'is-active': migrationBusy }">
              <AppIcon
                :name="migrationBusy ? 'loader' : 'check'"
                :size="15"
                :class="{ 'is-spinning': migrationBusy }" />
              <span>等待当前账号操作完成</span>
            </li>
            <li :class="{ 'is-active': migrationBusy }">
              <AppIcon
                :name="migrationBusy ? 'loader' : 'info'"
                :size="15"
                :class="{ 'is-spinning': migrationBusy }" />
              <span>加密写入共享文件夹并检查文件完整</span>
            </li>
            <li>
              <AppIcon name="info" :size="15" />
              <span>保存本机共享密钥并生成迁移密钥</span>
            </li>
          </ul>

          <code v-if="directory" class="path-field" :title="directory">{{
            directory
          }}</code>
          <p v-if="error" class="inline-error" role="alert">{{ error }}</p>
        </template>
      </div>

      <!-- Step 3: 交付迁移密钥 -->
      <div v-else-if="step === 3" class="wizard-section">
        <div class="step-heading">
          <h2>保存迁移密钥</h2>
          <p>
            数据已成功导出到共享文件夹。请复制并妥善保存下方迁移密钥，其他应用导入此共享库时需要使用它。
          </p>
        </div>

        <div class="meta-strip">
          <div class="meta-item is-wide">
            <span>共享文件夹</span>
            <code class="path-field" :title="status.vaultDirectory ?? directory">{{
              status.vaultDirectory ?? directory
            }}</code>
          </div>
          <div class="meta-item">
            <span>已导出数量</span>
            <strong class="tabular-nums">{{ status.recordCount }} 条</strong>
          </div>
          <div class="meta-item">
            <span>本机共享密钥</span>
            <strong>{{ status.rememberedKey ? "已安全记住" : "等待保存" }}</strong>
          </div>
        </div>

        <template v-if="delivery">
          <div class="field-group">
            <div class="label-row">
              <label for="cred-delivery-key">一次性迁移密钥</label>
              <ActionButton variant="accent" size="sm" @click="copyKey">
                {{ copied ? "✓ 已复制到剪贴板" : "复制迁移密钥" }}
              </ActionButton>
            </div>
            <textarea
              id="cred-delivery-key"
              class="migration-key-box"
              readonly
              rows="3"
              :value="delivery" />
          </div>
          <div class="callout is-warning">
            确认保存后，本页面将不再显示这段迁移密钥。若现在不方便记录，可点击「暂离，稍后再切换」，之后仍可在概览页恢复查看。
          </div>
        </template>

        <div v-else class="callout is-info">
          <p>当前窗口未缓存迁移密钥明文。你可以点击下方按钮重新恢复显示。</p>
          <div class="callout-action">
            <ActionButton
              variant="accent"
              :loading="migrationBusy && migrationAction === 'recover'"
              loading-label="正在恢复…"
              :disabled="migrationBusy || !installed"
              @click="emit('publish', true)">
              恢复获取迁移密钥
            </ActionButton>
          </div>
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
        source-label="导出" />
    </div>

    <template #footer-left>
      <div :key="'export-fl-' + step + '-' + isConflict" class="footer-group">
        <ActionButton
          v-if="step === 1"
          variant="outline"
          :disabled="migrationBusy"
          @click="emit('leave')">
          取消
        </ActionButton>
        <ActionButton
          v-else-if="step === 2 && !isConflict"
          variant="outline"
          :disabled="migrationBusy"
          @click="emit('update:step', 1)">
          ← 返回修改目录
        </ActionButton>
        <ActionButton
          v-else-if="step === 2 && isConflict && canCancel"
          variant="outline"
          :disabled="migrationBusy"
          @click="emit('cancel')">
          取消本次导出
        </ActionButton>
        <ActionButton
          v-else-if="step === 3"
          variant="outline"
          :disabled="migrationBusy"
          @click="emit('leave')">
          暂离，稍后再切换
        </ActionButton>
      </div>
    </template>

    <template #footer-right>
      <div
        :key="'export-fr-' + step + '-' + isConflict + '-' + isCompleted"
        class="footer-group">
        <ActionButton
          v-if="step === 1"
          variant="primary"
          size="lg"
          :loading="migrationBusy && migrationAction === 'publish'"
          loading-label="正在导出…"
          :disabled="migrationBusy || !installed || !directory"
          @click="startPublish">
          {{ failed || status.operation ? "重试导出 →" : "开始导出 →" }}
        </ActionButton>

        <ActionButton
          v-else-if="step === 2 && isConflict"
          variant="danger"
          size="lg"
          :loading="migrationBusy && migrationAction === 'clear-export'"
          loading-label="正在清空并导出…"
          :disabled="migrationBusy || !installed || !confirmClearChecked"
          @click="emit('clearAndRetry')">
          清空目标并重新导出
        </ActionButton>

        <ActionButton
          v-else-if="step === 2"
          variant="primary"
          size="lg"
          :loading="migrationBusy && migrationAction === 'publish'"
          loading-label="正在导出…"
          :disabled="migrationBusy || !installed || !directory"
          @click="
            emit(
              'publish',
              Boolean(
                status.operation?.kind === 'export' &&
                  status.deliveryAcknowledged === false,
              ),
            )
          ">
          {{ failed ? "重试导出" : "继续检查" }}
        </ActionButton>

        <ActionButton
          v-else-if="step === 3"
          variant="primary"
          size="lg"
          :loading="migrationBusy && migrationAction === 'ack'"
          loading-label="正在确认…"
          :disabled="migrationBusy || !delivery"
          @click="emit('acknowledgeDelivery')">
          我已安全保存，进入下一步 →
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

.callout.is-info {
  color: var(--status-info-fg);
  background: var(--status-info-bg);
  border: 1px solid var(--status-info-border);
}

.callout.is-warning {
  color: var(--status-warning-fg);
  background: var(--status-warning-bg);
  border: 1px solid var(--status-warning-border);
}

.callout.is-danger {
  color: var(--status-danger-fg);
  background: var(--status-danger-bg);
  border: 1px solid var(--status-danger-border);
}

.callout-action {
  margin-top: 10px;
}

.risk-check {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  background: var(--status-warning-bg);
  border: 1px solid var(--status-warning-border);
  color: var(--text-primary);
  font-size: 12.5px;
  line-height: 1.5;
  cursor: pointer;
}

.risk-check input {
  margin-top: 2px;
  flex: 0 0 auto;
}

.conflict-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.progress-list {
  list-style: none;
  margin: 0;
  padding: 12px 14px;
  display: grid;
  gap: 10px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--surface-subtle);
  color: var(--text-secondary);
  font-size: 13px;
}

.progress-list li {
  display: flex;
  align-items: center;
  gap: 8px;
}

.progress-list li.is-active {
  color: var(--text-primary);
  font-weight: 550;
}

.meta-strip {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.meta-item {
  display: grid;
  gap: 4px;
  padding: 10px 12px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  background: var(--surface-subtle);
}

.meta-item.is-wide {
  grid-column: 1 / -1;
}

.meta-item span {
  font-size: 12px;
  color: var(--text-muted);
}

.meta-item strong {
  font-size: 13.5px;
  color: var(--text-primary);
}

.meta-item .path-field {
  margin: 2px 0 0;
  background: var(--surface);
}

.migration-key-box {
  width: 100%;
  box-sizing: border-box;
  padding: 10px 12px;
  border: 1px solid var(--border-control);
  border-radius: var(--radius-sm);
  background: var(--surface-subtle);
  color: var(--text-primary);
  font-family: "Cascadia Mono", "JetBrains Mono", Consolas, monospace;
  font-size: 12.5px;
  line-height: 1.5;
  resize: none;
  word-break: break-all;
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

@media (max-width: 520px) {
  .meta-strip {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
