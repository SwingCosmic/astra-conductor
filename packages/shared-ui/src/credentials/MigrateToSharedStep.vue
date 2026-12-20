<script setup lang="ts">
import { computed } from "vue";
import type { CredentialManagementStatus } from "@astra-conductor/contract/common";
import AppIcon from "../components/AppIcon.vue";
import { actionDisabledReason, actionEnabled } from "./types";

const props = defineProps<{
  status: CredentialManagementStatus;
  reconciling: boolean;
  error: string;
  failed: boolean;
  sourceLabel: "导出" | "导入";
}>();

const installed = computed(() => props.status.installState === "installed");
const completed = computed(() => props.status.migrationState === "shared");
const disabledReason = computed(() => {
  if (!installed.value) {
    return "请先返回概览更新或安装兼容的凭据共享服务组件。";
  }
  if (!actionEnabled(props.status, "enableShared")) {
    return actionDisabledReason(props.status, "enableShared");
  }
  return "";
});
</script>

<template>
  <div class="step-section">
    <template v-if="completed">
      <div class="status-panel is-success" role="status">
        <AppIcon name="check" :size="18" />
        <div>
          <h3>已成功切换到共享存储</h3>
          <p>当前应用已改为使用共享文件夹中的凭据记录，本机其他应用也可以同步接入。</p>
        </div>
      </div>
      <div v-if="status.vaultDirectory" class="summary-grid">
        <div class="summary-item is-wide">
          <span>共享文件夹</span>
          <code class="path-field" :title="status.vaultDirectory">{{
            status.vaultDirectory
          }}</code>
        </div>
        <div class="summary-item">
          <span>共享凭据数量</span>
          <strong class="tabular-nums">{{ status.recordCount }} 条</strong>
        </div>
        <div class="summary-item">
          <span>本机共享密钥</span>
          <strong>{{ status.rememberedKey ? "已安全记住" : "需要重新验证" }}</strong>
        </div>
      </div>
    </template>

    <template v-else-if="reconciling">
      <div class="status-panel is-info" role="status">
        <AppIcon name="loader" :size="18" class="is-spinning" />
        <div>
          <h3>正在确认上次切换是否生效</h3>
          <p>
            上一次切换结果尚未收到完整回执。为避免数据冲突，确认期间已暂停修改账号，请点击下方按钮重新核对状态并完成切换。
          </p>
        </div>
      </div>
    </template>

    <template v-else>
      <div class="step-heading">
        <h2>切换到共享存储</h2>
        <p>{{ sourceLabel }}已完成。确认无误后，将本应用切换为从共享文件夹读写凭据。</p>
      </div>

      <div
        v-if="status.migrationReview"
        class="status-panel is-warning is-column"
        aria-label="待核对的更新账号">
        <div class="panel-head">
          <h3>以下账号在{{ sourceLabel }}后发生了更新</h3>
          <p>继续切换将使用共享文件夹里的最新内容，同时保留本机内置存储中的原有副本。</p>
        </div>
        <ul class="review-list">
          <li v-for="item in status.migrationReview.accounts" :key="item.id">
            <strong>{{ item.provider }}</strong>
            <span class="muted">{{ item.maskedIdentifier }}</span>
          </li>
        </ul>
      </div>

      <div class="summary-grid">
        <div v-if="status.vaultDirectory" class="summary-item is-wide">
          <span>目标共享文件夹</span>
          <code class="path-field" :title="status.vaultDirectory">{{
            status.vaultDirectory
          }}</code>
        </div>
        <div class="summary-item">
          <span>共享凭据数量</span>
          <strong class="tabular-nums">{{ status.recordCount }} 条</strong>
        </div>
        <div class="summary-item">
          <span>本机共享密钥</span>
          <strong>{{ status.rememberedKey ? "已安全记住" : "尚未保存" }}</strong>
        </div>
      </div>

      <div v-if="disabledReason" class="status-panel is-warning" role="status">
        <p>{{ disabledReason }}</p>
      </div>
    </template>

    <p v-if="error" class="inline-error" role="alert">{{ error }}</p>
  </div>
</template>

<style scoped>
.step-section {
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

.status-panel {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 13px 15px;
  border-radius: var(--radius-md);
  font-size: 13px;
  line-height: 1.55;
}

.status-panel.is-column {
  flex-direction: column;
}

.status-panel h3 {
  margin: 0 0 4px;
  font-size: 13.5px;
  font-weight: 650;
}

.status-panel p {
  margin: 0;
  color: var(--text-secondary);
}

.status-panel.is-success {
  background: var(--status-success-bg);
  border: 1px solid var(--status-success-border);
  color: var(--status-success-fg);
}

.status-panel.is-info {
  background: var(--status-info-bg);
  border: 1px solid var(--status-info-border);
  color: var(--status-info-fg);
}

.status-panel.is-warning {
  background: var(--status-warning-bg);
  border: 1px solid var(--status-warning-border);
  color: var(--status-warning-fg);
}

.review-list {
  margin: 0;
  padding-left: 18px;
  display: grid;
  gap: 5px;
  color: var(--text-primary);
}

.review-list .muted {
  margin-left: 8px;
  color: var(--text-muted);
  font-family: "Cascadia Mono", "JetBrains Mono", Consolas, monospace;
  font-size: 12px;
}

.summary-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.summary-item {
  display: grid;
  gap: 4px;
  padding: 10px 12px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  background: var(--surface-subtle);
}

.summary-item.is-wide {
  grid-column: 1 / -1;
}

.summary-item span {
  font-size: 12px;
  color: var(--text-muted);
}

.summary-item strong {
  font-size: 13.5px;
  color: var(--text-primary);
}

.summary-item .path-field {
  margin: 2px 0 0;
  background: var(--surface);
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
  .summary-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
