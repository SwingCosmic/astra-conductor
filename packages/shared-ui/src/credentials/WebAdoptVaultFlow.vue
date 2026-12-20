<script setup lang="ts">
import type { CredentialManagementStatus } from "@astra-conductor/contract/common";
import ActionButton from "../components/ActionButton.vue";
import { activeBackendLabel, activeBackendTone, actionEnabled } from "./types";

defineProps<{
  status: CredentialManagementStatus;
  directory: string;
  clientId: string;
  migrationBusy: boolean;
  migrationAction: string | null;
  error: string;
}>();

const emit = defineEmits<{
  "update:directory": [value: string];
  "update:clientId": [value: string];
  selectDirectory: [];
  adopt: [];
  retry: [];
}>();
</script>

<template>
  <section class="settings-card web-adopt-card" aria-label="网页版共享目录接入">
    <h2>{{ status.vaultDirectory ? "更换共享目录" : "接入共享目录" }}</h2>

    <div class="web-step">
      <div class="web-step-head">
        <span class="web-step-index tabular-nums">1</span>
        <div>
          <h3>选择已授权的共享文件夹</h3>
          <p>选择已授权的共享目录，或填写完整绝对路径。</p>
        </div>
      </div>

      <form class="web-adopt-form" @submit.prevent="emit('adopt')">
        <div class="field-group">
          <label for="cred-web-directory">共享目录</label>
          <div class="input-with-action">
            <input
              id="cred-web-directory"
              :value="directory"
              placeholder="例如：D:\Shared\AstraVault"
              :disabled="migrationBusy"
              @input="
                emit('update:directory', ($event.target as HTMLInputElement).value.trim())
              " />
            <ActionButton
              v-if="status.directorySelectionAvailable"
              variant="outline"
              :disabled="migrationBusy"
              @click="emit('selectDirectory')">
              选择目录
            </ActionButton>
          </div>
        </div>

        <div class="field-group">
          <label for="cred-web-client-id">客户端身份（可选）</label>
          <input
            id="cred-web-client-id"
            class="text-input"
            :value="clientId"
            placeholder="留空使用默认身份"
            :disabled="migrationBusy"
            @input="emit('update:clientId', ($event.target as HTMLInputElement).value)" />
        </div>

        <div class="web-actions">
          <ActionButton
            variant="primary"
            type="submit"
            :loading="migrationBusy && migrationAction === 'adopt'"
            loading-label="正在接入…"
            :disabled="migrationBusy || !directory">
            {{ status.vaultDirectory ? "更换共享目录" : "接入此共享库" }}
          </ActionButton>
        </div>
      </form>
    </div>

    <div class="web-step">
      <div class="web-step-head">
        <span class="web-step-index tabular-nums">2</span>
        <div>
          <h3>检查共享连接状态</h3>
          <p>接入后可在下方确认是否已连接共享凭据服务及可读账号数量。</p>
        </div>
      </div>

      <div class="web-status-row">
        <span
          class="status-pill"
          :class="`is-${activeBackendTone(status.activeBackend)}`">
          <i></i>{{ activeBackendLabel(status.activeBackend) }}
        </span>
        <span class="tabular-nums web-count">
          已连接账号 {{ status.recordCount }} 条
        </span>
        <ActionButton
          v-if="
            status.activeBackend === 'unavailable' && status.selectedBackend === 'shared'
          "
          variant="outline"
          size="sm"
          :loading="migrationBusy && migrationAction === 'retry'"
          loading-label="正在重连…"
          :disabled="migrationBusy || !actionEnabled(status, 'retry')"
          @click="emit('retry')">
          重试连接
        </ActionButton>
      </div>

      <code
        v-if="status.vaultDirectory"
        class="path-field"
        :title="status.vaultDirectory">
        {{ status.vaultDirectory }}
      </code>
    </div>

    <p v-if="error" class="inline-error" role="alert">{{ error }}</p>
  </section>
</template>

<style scoped>
.web-adopt-card {
  display: grid;
  gap: 14px;
}

.web-step {
  display: grid;
  gap: 10px;
  padding: 12px 14px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--surface-subtle);
}

.web-step-head {
  display: flex;
  align-items: flex-start;
  gap: 10px;
}

.web-step-head h3 {
  margin: 0 0 2px;
  font-size: 13.5px;
  font-weight: 650;
  color: var(--text-primary);
}

.web-step-head p {
  margin: 0;
  font-size: 12.5px;
  color: var(--text-muted);
}

.web-step-index {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  width: 22px;
  height: 22px;
  border-radius: 50%;
  background: var(--brand-selected);
  color: var(--brand-text);
  font-size: 12px;
  font-weight: 700;
}

.web-adopt-form {
  display: grid;
  gap: 10px;
}

.field-group {
  display: grid;
  gap: 5px;
}

.field-group label {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.text-input {
  width: 100%;
  box-sizing: border-box;
  height: var(--control-h-md);
  padding: 0 10px;
  border: 1px solid var(--border-control);
  border-radius: var(--radius-sm);
  background: var(--surface);
  color: var(--text-primary);
  font: inherit;
  font-size: 13px;
}

.text-input:disabled {
  background: var(--surface-disabled);
  color: var(--text-muted);
}

.web-actions {
  display: flex;
  gap: 8px;
}

.web-status-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.web-count {
  font-size: 12.5px;
  color: var(--text-secondary);
}

.status-pill.is-success {
  color: var(--status-success-fg);
  background: var(--status-success-bg);
}

.status-pill.is-info {
  color: var(--status-info-fg);
  background: var(--status-info-bg);
}

.status-pill.is-warning {
  color: var(--status-warning-fg);
  background: var(--status-warning-bg);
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
