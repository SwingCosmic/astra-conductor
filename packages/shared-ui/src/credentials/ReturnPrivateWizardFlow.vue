<script setup lang="ts">
import { computed, ref } from "vue";
import type { CredentialManagementStatus } from "@astra-conductor/contract/common";
import ActionButton from "../components/ActionButton.vue";
import AppIcon from "../components/AppIcon.vue";
import CredentialWizardShell from "./CredentialWizardShell.vue";
import {
  RETURN_PRIVATE_STEPS,
  actionEnabled,
  activeBackendLabel,
  activeBackendTone,
  formatTimestamp,
} from "./types";

const props = defineProps<{
  status: CredentialManagementStatus;
  step: number;
  migrationBusy: boolean;
  migrationAction: string | null;
  error: string;
  failed: boolean;
}>();

const emit = defineEmits<{
  leave: [];
  prepare: [offlineSnapshotAt?: string];
  switchToPrivate: [];
  retryCleanup: [];
  done: [];
}>();

const riskAccepted = ref(false);

const isOnline = computed(() => props.status.activeBackend === "shared");
const hasOfflineSnapshot = computed(() => Boolean(props.status.snapshotAt));
const canPrepare = computed(
  () =>
    (isOnline.value || hasOfflineSnapshot.value) &&
    actionEnabled(props.status, "returnToPrivate"),
);
const isReconciling = computed(
  () =>
    props.status.migrationState === "private-ready" &&
    props.status.operation?.kind === "switch-private",
);
const isPrivateActive = computed(() => props.status.migrationState === "private");
const hasCleanupPending = computed(
  () => props.status.keyCleanupPending || props.status.sessionCleanupPending,
);
const sourceTitle = computed(() =>
  isOnline.value
    ? "在线共享文件夹中的当前账号"
    : hasOfflineSnapshot.value
      ? `上次已校验的本地备份（${formatTimestamp(props.status.snapshotAt)}）`
      : "暂无可用备份来源",
);

function startPrepare(): void {
  const offlineAt = isOnline.value ? undefined : (props.status.snapshotAt ?? undefined);
  emit("prepare", offlineAt);
}
</script>

<template>
  <CredentialWizardShell
    title="切回本机内置存储"
    :steps="RETURN_PRIVATE_STEPS"
    :current-step="step"
    :active-backend-label="activeBackendLabel(status.activeBackend)"
    :active-backend-tone="activeBackendTone(status.activeBackend)"
    :leave-disabled="migrationBusy && migrationAction === 'switch-private'"
    @leave="emit('leave')">
    <div :key="'return-body-' + step" class="wizard-step-body">
      <!-- Step 1: 确认备份来源与风险 -->
      <div v-if="step === 1" class="wizard-section">
        <div class="step-heading">
          <h2>确认本地备份来源</h2>
          <p>切回前会先把凭据写入本机内置存储并完成完整性检查，确认无误后再真正切换。</p>
        </div>

        <div
          class="source-card"
          :class="
            isOnline ? 'is-online' : hasOfflineSnapshot ? 'is-offline' : 'is-empty'
          ">
          <span class="source-label">将使用的备份来源</span>
          <strong>{{ sourceTitle }}</strong>
          <p v-if="isOnline">
            当前已连接共享存储，将拉取当前获准使用的账号记录并写入本机内置存储。
          </p>
          <p v-else-if="hasOfflineSnapshot">
            当前无法连接共享存储，将使用本机最近一次校验通过的备份恢复内置存储。
          </p>
          <p v-else>
            当前共享存储暂不可用，且本机尚无可用的历史备份，请先重试连接后再切回。
          </p>
        </div>

        <label class="risk-check">
          <input
            v-model="riskAccepted"
            type="checkbox"
            data-action="confirm-return-risk"
            :disabled="migrationBusy || !canPrepare" />
          <span>
            我已了解：切回后本机内置存储与共享文件夹会各自独立更新，自动续期的登录账号可能需要重新登录。
          </span>
        </label>

        <p v-if="error" class="inline-error" role="alert">{{ error }}</p>
      </div>

      <!-- Step 2: 写入本地备份与检查 -->
      <div v-else-if="step === 2" class="wizard-section">
        <div class="step-heading">
          <h2>{{ migrationBusy ? "正在写入本地备份并检查完整性" : "准备本地备份" }}</h2>
          <p>在校验完全通过前，本应用仍继续使用共享存储，不会删除共享密钥。</p>
        </div>

        <ul class="progress-list">
          <li :class="{ 'is-active': migrationBusy }">
            <AppIcon
              :name="migrationBusy ? 'loader' : 'check'"
              :size="15"
              :class="{ 'is-spinning': migrationBusy }" />
            <span>读取已确认的账号记录</span>
          </li>
          <li :class="{ 'is-active': migrationBusy }">
            <AppIcon
              :name="migrationBusy ? 'loader' : 'info'"
              :size="15"
              :class="{ 'is-spinning': migrationBusy }" />
            <span>加密写入本机内置存储并检查数据完整性</span>
          </li>
        </ul>

        <p v-if="error" class="inline-error" role="alert">{{ error }}</p>
      </div>

      <!-- Step 3: 切换与旧密钥清理收尾 -->
      <div v-else class="wizard-section">
        <template v-if="isPrivateActive">
          <div class="callout is-success" role="status">
            <AppIcon name="check" :size="18" />
            <div>
              <h3>已切回本机内置存储，当前可正常使用</h3>
              <p>所有账号读写已恢复到本机内置存储，不再依赖共享文件夹。</p>
            </div>
          </div>

          <div v-if="hasCleanupPending" class="callout is-warning is-column">
            <h3>本机保存的旧共享密钥尚未完全移除</h3>
            <p>
              这不会影响你当前正常使用内置存储。你可以稍后或现在点击下方按钮重试清理旧密钥。
            </p>
            <div class="callout-action">
              <ActionButton
                variant="outline"
                :loading="migrationBusy && migrationAction === 'retry'"
                loading-label="正在清理…"
                :disabled="migrationBusy"
                @click="emit('retryCleanup')">
                重试清理旧密钥
              </ActionButton>
            </div>
          </div>
        </template>

        <template v-else-if="isReconciling">
          <div class="callout is-info" role="status">
            <AppIcon name="loader" :size="18" class="is-spinning" />
            <div>
              <h3>正在确认上次切回是否生效</h3>
              <p>为避免数据冲突，确认期间已暂停修改账号，请点击下方按钮重新核对状态。</p>
            </div>
          </div>
        </template>

        <template v-else>
          <div class="step-heading">
            <h2>本地备份已校验通过</h2>
            <p>请确认以下备份信息无误，再执行最终切换。</p>
          </div>

          <div class="meta-strip">
            <div class="meta-item">
              <span>备份时间</span>
              <strong class="tabular-nums">{{
                formatTimestamp(status.snapshotAt)
              }}</strong>
            </div>
            <div class="meta-item">
              <span>备份账号数量</span>
              <strong class="tabular-nums">{{ status.recordCount }} 条</strong>
            </div>
          </div>

          <ul class="safety-list">
            <li>切换过程只更改本应用的存储方式，不会删除共享文件夹里的任何账号。</li>
            <li>本机其他仍在共享模式的应用不受影响。</li>
            <li>切换完成后会自动尝试清理本机保存的旧共享密钥。</li>
            <li>若以后想再次加入共享，仍可使用原迁移密钥重新导入。</li>
          </ul>
        </template>

        <p v-if="error" class="inline-error" role="alert">{{ error }}</p>
      </div>
    </div>

    <template #footer-left>
      <div :key="'return-fl-' + step + '-' + isPrivateActive" class="footer-group">
        <ActionButton
          v-if="step === 1"
          variant="outline"
          :disabled="migrationBusy"
          @click="emit('leave')">
          取消
        </ActionButton>
        <ActionButton
          v-else-if="step === 2"
          variant="outline"
          :disabled="migrationBusy"
          @click="emit('leave')">
          暂离返回概览
        </ActionButton>
        <ActionButton
          v-else-if="!isPrivateActive"
          variant="outline"
          :loading="migrationBusy && migrationAction === 'prepare'"
          loading-label="正在更新备份…"
          :disabled="migrationBusy || !canPrepare"
          @click="startPrepare">
          重新同步本地备份
        </ActionButton>
      </div>
    </template>

    <template #footer-right>
      <div :key="'return-fr-' + step + '-' + isPrivateActive" class="footer-group">
        <ActionButton
          v-if="step === 1"
          variant="primary"
          size="lg"
          :loading="migrationBusy && migrationAction === 'prepare'"
          loading-label="正在准备备份…"
          :disabled="migrationBusy || !canPrepare || !riskAccepted"
          @click="startPrepare">
          {{ failed ? "重试准备备份 →" : "准备本地备份 →" }}
        </ActionButton>

        <ActionButton
          v-else-if="step === 2"
          variant="primary"
          size="lg"
          :loading="migrationBusy && migrationAction === 'prepare'"
          loading-label="正在准备备份…"
          :disabled="migrationBusy || !canPrepare"
          @click="startPrepare">
          {{ failed ? "重试准备本地备份" : "继续检查备份" }}
        </ActionButton>

        <ActionButton
          v-else-if="isPrivateActive"
          variant="primary"
          size="lg"
          @click="emit('done')">
          完成并返回概览
        </ActionButton>

        <ActionButton
          v-else
          variant="primary"
          size="lg"
          :loading="migrationBusy && migrationAction === 'switch-private'"
          loading-label="正在切换…"
          :disabled="migrationBusy"
          @click="emit('switchToPrivate')">
          {{
            isReconciling
              ? "重新核对并完成切换"
              : failed
                ? "重试切回内置存储"
                : "切换到本机内置存储"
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

.source-card {
  display: grid;
  gap: 6px;
  padding: 14px 16px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border-subtle);
  background: var(--surface-subtle);
}

.source-card.is-online {
  background: var(--status-success-bg);
  border-color: var(--status-success-border);
}

.source-card.is-offline {
  background: var(--status-warning-bg);
  border-color: var(--status-warning-border);
}

.source-card.is-empty {
  background: var(--status-danger-bg);
  border-color: var(--status-danger-border);
}

.source-label {
  font-size: 12px;
  color: var(--text-muted);
}

.source-card strong {
  font-size: 14px;
  color: var(--text-primary);
}

.source-card p {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--text-secondary);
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
  line-height: 1.55;
  cursor: pointer;
}

.risk-check input {
  margin-top: 2px;
  flex: 0 0 auto;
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

.meta-item span {
  font-size: 12px;
  color: var(--text-muted);
}

.meta-item strong {
  font-size: 13.5px;
  color: var(--text-primary);
}

.safety-list {
  margin: 0;
  padding-left: 18px;
  display: grid;
  gap: 6px;
  font-size: 13px;
  line-height: 1.55;
  color: var(--text-secondary);
}

.callout {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 13px 15px;
  border-radius: var(--radius-md);
  font-size: 13px;
  line-height: 1.55;
}

.callout.is-column {
  flex-direction: column;
}

.callout h3 {
  margin: 0 0 4px;
  font-size: 13.5px;
  font-weight: 650;
}

.callout p {
  margin: 0;
  color: var(--text-secondary);
}

.callout.is-success {
  background: var(--status-success-bg);
  border: 1px solid var(--status-success-border);
  color: var(--status-success-fg);
}

.callout.is-info {
  background: var(--status-info-bg);
  border: 1px solid var(--status-info-border);
  color: var(--status-info-fg);
}

.callout.is-warning {
  background: var(--status-warning-bg);
  border: 1px solid var(--status-warning-border);
  color: var(--status-warning-fg);
}

.callout-action {
  margin-top: 6px;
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
