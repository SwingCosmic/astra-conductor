<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type {
  CredentialDirectoryTarget,
  CredentialManagementStatus,
} from "@astra-conductor/contract/common";
import ActionButton from "../components/ActionButton.vue";
import FormDialog from "../components/FormDialog.vue";
import RichSelect, { type RichSelectOption } from "../components/RichSelect.vue";
import { authMethodLabel, resolveAccountDisplay } from "../presentation";
import {
  DOWNLOAD_STATE_LABELS,
  INSTALLED_STATE_LABELS,
  LOCAL_PACKAGE_LABELS,
  serviceStateLabel,
} from "./types";

const props = defineProps<{
  status: CredentialManagementStatus;
  desktop: boolean;
  componentBusy: boolean;
  componentAction: string | null;
  releaseAuthBusy: boolean;
  releaseAuthError: string;
  componentMessage: string;
  componentFailed: boolean;
}>();

const emit = defineEmits<{
  checkRelease: [];
  installRelease: [cachedOnly: boolean];
  installLocal: [];
  uninstall: [];
  openDirectory: [target: CredentialDirectoryTarget];
  setReleaseAuth: [enabled: boolean, accountId: string | null];
}>();

const uninstallDialogOpen = ref(false);
const releaseReuse = ref(false);
const releaseAccountId = ref("");

const releaseAccounts = computed(() => props.status.releaseAuth?.accounts ?? []);

watch(
  () => props.status.releaseAuth,
  next => {
    if (!next) return;
    releaseReuse.value = next.enabled;
    releaseAccountId.value =
      next.accountId && next.accounts.some(account => account.id === next.accountId)
        ? next.accountId
        : (next.accounts[0]?.id ?? "");
  },
  { immediate: true },
);

function compareVersions(left: string, right: string): number {
  const parse = (raw: string) => {
    const cleaned = raw.trim().replace(/^v/i, "");
    const [core, pre = ""] = cleaned.split("-", 2);
    const parts = core.split(".").map(part => Number.parseInt(part, 10) || 0);
    return { parts, pre };
  };
  const a = parse(left);
  const b = parse(right);
  const maxLen = Math.max(a.parts.length, b.parts.length);
  for (let i = 0; i < maxLen; i++) {
    const diff = (a.parts[i] ?? 0) - (b.parts[i] ?? 0);
    if (diff !== 0) return diff;
  }
  if (!a.pre && b.pre) return 1;
  if (a.pre && !b.pre) return -1;
  return a.pre.localeCompare(b.pre);
}

const installPillClass = computed(() => {
  switch (props.status.installState) {
    case "installed":
      return "is-enabled";
    case "incompatible":
    case "damaged":
      return "is-warning";
    default:
      return "is-disabled";
  }
});

const downloadPillClass = computed(() => {
  switch (props.status.downloadState) {
    case "cached":
      return "is-enabled";
    case "available":
    case "downloading":
    case "verifying":
    case "installing":
      return "is-info";
    default:
      return "is-disabled";
  }
});

const localPackagePillClass = computed(() => {
  switch (props.status.localPackageState) {
    case "ready":
      return "is-enabled";
    case "invalid":
      return "is-warning";
    default:
      return "is-disabled";
  }
});

const servicePillClass = computed(() => {
  const state = (props.status.serviceState || "").toUpperCase();
  if (state === "READY" || state === "RUNNING") return "is-enabled";
  if (state === "STARTING" || state === "STOPPING") return "is-warning";
  return "is-disabled";
});

const hasRemoteUpdate = computed(() => {
  if (!props.desktop || props.status.downloadState === "not-configured") return false;
  if (props.status.installState !== "installed") return true;
  if (!props.status.downloadVersion) return false;
  if (!props.status.installedVersion) return true;
  return compareVersions(props.status.downloadVersion, props.status.installedVersion) > 0;
});

const hasLocalCache = computed(() => {
  if (!props.desktop) return false;
  const hasCachedRelease =
    props.status.downloadState !== "not-configured" &&
    Boolean(props.status.cachedVersion);
  return hasCachedRelease || props.status.localPackageState === "ready";
});

const releaseAccountOptions = computed<RichSelectOption[]>(() =>
  releaseAccounts.value.map(account => {
    const display = resolveAccountDisplay(account, false);
    return {
      value: account.id,
      label: display.primary,
      subtitle: display.secondary,
      iconName: "user",
      tag: account.authMethodLabel ?? authMethodLabel(account.authMethod),
      tagTone: authMethodTone(account.authMethod),
    };
  }),
);

function authMethodTone(method: string): RichSelectOption["tagTone"] {
  switch (method) {
    case "browser-oauth":
      return "brand";
    case "cli-import":
      return "blue";
    case "device-code":
      return "amber";
    case "api-key":
      return "green";
    default:
      return "neutral";
  }
}

function onInstallOffline(): void {
  if (props.status.downloadState !== "not-configured" && props.status.cachedVersion) {
    emit("installRelease", true);
    return;
  }
  if (props.status.localPackageState === "ready") {
    emit("installLocal");
  }
}

function onReleaseReuseChange(event: Event): void {
  const enabled = (event.target as HTMLInputElement).checked;
  releaseReuse.value = enabled;
  if (enabled && !releaseAccountId.value) return;
  emit("setReleaseAuth", enabled, releaseAccountId.value || null);
}

function onReleaseAccountSelect(accountId: string): void {
  releaseAccountId.value = accountId;
  emit("setReleaseAuth", releaseReuse.value, accountId || null);
}

function confirmUninstall(): void {
  uninstallDialogOpen.value = false;
  emit("uninstall");
}
</script>

<template>
  <section class="settings-card component-card" aria-label="凭据共享服务组件">
    <div class="component-card-header">
      <h2>凭据共享服务组件</h2>
      <span class="status-pill" :class="installPillClass">
        <i></i>{{ INSTALLED_STATE_LABELS[status.installState] }}
      </span>
    </div>

    <div
      v-if="status.installState === 'incompatible'"
      class="inline-callout is-warning"
      role="status">
      当前凭据共享服务版本过旧（当前 API {{ status.installedApiLevel ?? "未声明" }}，所需
      API {{ status.requiredApiLevel }}），请更新到兼容的新版本后再继续使用共享功能。
    </div>

    <!-- 官方发行包 -->
    <div class="component-row">
      <div class="component-row-meta">
        <strong>官方发行包</strong>
        <small v-if="desktop" class="tabular-nums">
          GitHub · Windows x64<template v-if="status.downloadVersion">
            · 最新兼容版 v{{ status.downloadVersion }}</template
          ><template v-if="status.cachedVersion">
            · 已缓存 v{{ status.cachedVersion }}</template
          >
        </small>
      </div>
      <div class="component-row-controls">
        <span class="status-pill tabular-nums" :class="downloadPillClass" role="status">
          <i></i>{{ DOWNLOAD_STATE_LABELS[status.downloadState]
          }}<template v-if="status.downloadPercent !== undefined">
            {{ status.downloadPercent }}%</template
          >
        </span>
        <template v-if="desktop && status.downloadState !== 'not-configured'">
          <ActionButton
            variant="outline"
            size="sm"
            icon="refresh"
            data-action="check-release"
            :loading="componentBusy && componentAction === 'check-release'"
            loading-label="正在检查…"
            :disabled="componentBusy"
            @click="emit('checkRelease')">
            检查更新
          </ActionButton>
          <ActionButton
            variant="outline"
            size="sm"
            icon="download"
            data-action="download-install-release"
            :loading="componentBusy && componentAction === 'install-release'"
            loading-label="正在下载安装…"
            :disabled="componentBusy || !hasRemoteUpdate"
            @click="emit('installRelease', false)">
            下载并安装
          </ActionButton>
        </template>
      </div>
    </div>

    <!-- 离线安装包 -->
    <div class="component-row">
      <div class="component-row-meta">
        <strong>离线安装包</strong>
        <small>可手动放置完整的离线安装文件夹</small>
      </div>
      <code
        v-if="status.localPackageDirectory"
        class="path-field inline-path"
        :title="status.localPackageDirectory"
        >{{ status.localPackageDirectory }}</code
      >
      <div class="component-row-controls">
        <span class="status-pill" :class="localPackagePillClass">
          <i></i>{{ LOCAL_PACKAGE_LABELS[status.localPackageState] }}
        </span>
        <ActionButton
          variant="outline"
          size="sm"
          icon="folder-open"
          data-action="open-local-package-dir"
          :disabled="!desktop || !status.localPackageDirectory"
          @click="emit('openDirectory', 'local-package')">
          打开所在目录
        </ActionButton>
        <ActionButton
          variant="outline"
          size="sm"
          icon="download"
          data-action="install-offline"
          :loading="
            componentBusy &&
            (componentAction === 'install-cached' || componentAction === 'install-local')
          "
          loading-label="正在安装…"
          :disabled="componentBusy || !hasLocalCache"
          @click="onInstallOffline">
          安装
        </ActionButton>
      </div>
    </div>

    <!-- 组件安装状态 -->
    <div class="component-row">
      <div class="component-row-meta">
        <strong>组件安装状态</strong>
        <small class="tabular-nums">
          <template v-if="status.installedVersion">
            当前版本 {{ status.installedVersion }} · API
            {{ status.installedApiLevel ?? "未声明" }}（所需 API
            {{ status.requiredApiLevel }}）
          </template>
          <template v-else> 所需 API {{ status.requiredApiLevel }} </template>
        </small>
      </div>
      <code
        v-if="status.installationDirectory"
        class="path-field inline-path"
        :title="status.installationDirectory"
        >{{ status.installationDirectory }}</code
      >
      <div class="component-row-controls">
        <span class="status-pill" :class="installPillClass">
          <i></i>{{ INSTALLED_STATE_LABELS[status.installState] }}
        </span>
        <ActionButton
          variant="outline"
          size="sm"
          icon="folder-open"
          data-action="open-installation-dir"
          :disabled="!desktop || !status.installationDirectory"
          @click="emit('openDirectory', 'installation')">
          打开所在目录
        </ActionButton>
        <ActionButton
          variant="outline"
          size="sm"
          danger
          icon="trash"
          data-action="uninstall-component"
          :loading="componentBusy && componentAction === 'uninstall'"
          loading-label="正在卸载…"
          :disabled="componentBusy || !desktop || status.installState !== 'installed'"
          @click="uninstallDialogOpen = true">
          卸载
        </ActionButton>
      </div>
    </div>

    <!-- 兼容性与运行状态 -->
    <div class="component-row is-last">
      <div class="component-row-meta">
        <strong>兼容性与运行状态</strong>
        <small>
          {{
            status.installState === "installed"
              ? "与当前应用版本兼容"
              : status.installState === "incompatible"
                ? "需要更新到兼容的新版本"
                : "安装后即可启用共享存储功能"
          }}
        </small>
      </div>
      <div class="component-row-controls">
        <span class="status-pill" :class="servicePillClass">
          <i></i>{{ serviceStateLabel(status.serviceState) }}
        </span>
      </div>
    </div>

    <p
      v-if="componentMessage"
      class="component-feedback"
      :class="{ 'is-error': componentFailed }"
      :role="componentFailed ? 'alert' : 'status'">
      {{ componentMessage }}
    </p>

    <div
      v-if="desktop && status.downloadState !== 'not-configured' && status.releaseAuth"
      class="release-auth-row">
      <label class="release-auth-toggle">
        <input
          type="checkbox"
          data-action="release-auth-reuse"
          :checked="releaseReuse"
          :disabled="releaseAuthBusy || !releaseAccounts.length"
          @change="onReleaseReuseChange" />
        <span>复用 GitHub 账号授权检查更新</span>
      </label>
      <RichSelect
        class="release-auth-account"
        aria-label="GitHub 授权账号"
        :model-value="releaseAccountId"
        :options="releaseAccountOptions"
        :disabled="releaseAuthBusy || !releaseAccounts.length"
        placeholder="选择 GitHub 账号"
        disabled-placeholder="暂无可用的 GitHub 账号"
        empty-text="暂无可用的 GitHub 账号"
        @select="onReleaseAccountSelect" />
      <span v-if="releaseAuthBusy" class="release-auth-status" role="status">
        正在保存…
      </span>
      <span
        v-else-if="releaseAuthError"
        class="release-auth-status is-error"
        role="alert">
        {{ releaseAuthError }}
      </span>
    </div>

    <FormDialog
      v-if="uninstallDialogOpen"
      title="确认卸载凭据共享服务"
      @close="uninstallDialogOpen = false">
      <div class="dialog-body">
        <p class="dialog-text">
          卸载后会暂停本机所有应用对该共享服务的连接。已导出的共享文件夹和本机内置凭据不会被删除，重新安装后可恢复连接。
        </p>
        <div class="dialog-actions">
          <ActionButton variant="outline" @click="uninstallDialogOpen = false">
            取消
          </ActionButton>
          <ActionButton variant="danger" @click="confirmUninstall">
            确认卸载
          </ActionButton>
        </div>
      </div>
    </FormDialog>
  </section>
</template>

<style scoped>
.component-card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin: 0 -18px 4px;
  padding: 11px 18px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--surface-subtle);
}

.component-card-header h2 {
  margin: 0;
  padding: 0;
  border: 0;
  background: transparent;
  font-size: 14.5px;
  font-weight: 650;
}

.inline-callout {
  margin: 10px 0 4px;
  padding: 9px 12px;
  border-radius: var(--radius-sm);
  font-size: 12.5px;
  line-height: 1.55;
}

.inline-callout.is-warning {
  color: var(--status-warning-fg);
  background: var(--status-warning-bg);
  border: 1px solid var(--status-warning-border);
}

.component-row {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
  padding: 11px 0;
  border-bottom: 1px solid var(--border-subtle);
  font-size: 13px;
}

.component-row.is-last {
  border-bottom: 0;
}

.component-row-meta {
  display: grid;
  gap: 3px;
  flex: 0 0 auto;
  min-width: 0;
}

.component-row-meta strong {
  font-size: 13px;
  color: var(--text-primary);
}

.component-row-meta small {
  color: var(--text-subtle);
  font-size: 12px;
}

.inline-path {
  display: block;
  flex: 1 1 0;
  min-width: 0;
  height: var(--control-h-sm);
  line-height: calc(var(--control-h-sm) - 2px);
  margin: 0;
  padding: 0 9px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.component-row-controls {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex: 0 0 auto;
  margin-left: auto;
}

.component-feedback {
  margin: 8px 0 4px;
  font-size: 12.5px;
  color: var(--text-secondary);
}

.component-feedback.is-error {
  color: var(--status-danger-fg);
}

.release-auth-row {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  margin: 4px 0 0;
  padding-top: 10px;
  border-top: 1px solid var(--border-subtle);
}

.release-auth-toggle {
  display: flex;
  align-items: center;
  gap: 7px;
  color: var(--text-primary);
  font-size: 12.5px;
  cursor: pointer;
}

.release-auth-toggle:has(input:disabled) {
  color: var(--text-muted);
  cursor: not-allowed;
}

.release-auth-account {
  flex: 0 1 320px;
  min-width: 200px;
  margin-left: auto;
}

.release-auth-status {
  width: 100%;
  font-size: 12px;
  color: var(--text-muted);
}

.release-auth-status.is-error {
  color: var(--status-danger-fg);
}

@media (max-width: 720px) {
  .component-row {
    flex-wrap: wrap;
  }

  .inline-path {
    flex: 1 1 100%;
    order: 3;
  }
}

@media (max-width: 520px) {
  .release-auth-account {
    flex-basis: 100%;
    margin-left: 0;
  }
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
