<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import type {
  CredentialImportPreview,
  CredentialManagementStatus,
  ServiceResult,
} from "@astra-conductor/contract/common";
import { authMethodLabel, resolveAccountDisplay } from "../presentation";
import RichSelect, { type RichSelectOption } from "../components/RichSelect.vue";
import { useCredentialService } from "../ports/services";
import "../styles/patterns/settings-card.scss";

withDefaults(defineProps<{ showBack?: boolean }>(), { showBack: true });
const service = useCredentialService();
const emit = defineEmits<{ close: [] }>();
const status = ref<CredentialManagementStatus | null>(null);
const form = ref<"export" | "import" | null>(null);
const directory = ref("");
const clientId = ref("");
const inputKey = ref("");
const delivery = ref("");
const preview = ref<CredentialImportPreview | null>(null);
const busy = ref(false);
const message = ref("");
const failed = ref(false);
const state = computed(() => status.value?.migrationState);
const desktop = computed(() => state.value != null);
const revalidating = ref(false);
const lastFailure = ref("");
const installed = computed(() => status.value?.installState === "installed");
const ready = computed(
  () => state.value === "export-ready" || state.value === "import-ready",
);
const activeLabel = computed(
  () =>
    ({ private: "内置存储", shared: "共享存储", unavailable: "暂不可用" })[
      status.value?.activeBackend ?? "unavailable"
    ],
);
const title = computed(() => {
  switch (state.value) {
    case "private":
      return status.value?.keyCleanupPending
        ? "当前使用内置 · 旧共享密钥待清理"
        : "初始 · 内置存储";
    case "export-ready":
      return "导出完成，等待迁移";
    case "import-ready":
      return "导入成功，等待迁移";
    case "shared":
      return status.value?.activeBackend === "shared"
        ? "迁移完成 · 当前使用共享存储"
        : "迁移完成 · 已选共享，当前不可用";
    case "private-ready":
      return "内置写入成功，等待切换";
    default:
      return status.value?.activeBackend === "shared"
        ? "共享凭据已连接"
        : "尚未接入共享 · 凭据不可用";
  }
});
const packageLabels = {
  missing: "未放置本地包",
  ready: "本地包已就绪",
  invalid: "本地包不完整或不兼容",
  unknown: "尚未检查",
};
const installedLabels = {
  "not-installed": "未安装",
  installed: "已安装",
  damaged: "安装损坏",
  incompatible: "不兼容",
  unknown: "无法确认",
};
const releaseReuse = ref(false);
const releaseAccountId = ref("");
const releaseAccounts = computed(() => status.value?.releaseAuth?.accounts ?? []);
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
let disposed = false;
let request = 0;
let generation = 0;
let unsubscribe: (() => void) | undefined;
function enabled(name: string) {
  const action = status.value?.capabilities?.[name];
  return !action || action.state === "enabled";
}
function value<T>(result: ServiceResult<T>): T {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}
function clearDraft() {
  revalidating.value = false;
  form.value = null;
  preview.value = null;
  inputKey.value = "";
  directory.value = "";
  clientId.value = "";
  message.value = "";
  failed.value = false;
}
async function load() {
  const n = ++request;
  const next = value(await service.getStatus());
  if (disposed || n !== request) return;
  const prior = status.value;
  if (
    prior &&
    (prior.instanceId !== next.instanceId ||
      (prior.vaultDirectory &&
        next.vaultDirectory &&
        prior.vaultDirectory !== next.vaultDirectory) ||
      (prior.storageVersion && prior.storageVersion !== next.storageVersion))
  ) {
    generation++;
    clearDraft();
    delivery.value = "";
  }
  status.value = next;
  if (next.releaseAuth) {
    releaseReuse.value = next.releaseAuth.enabled;
    releaseAccountId.value =
      next.releaseAuth.accountId &&
      next.releaseAuth.accounts.some(
        account => account.id === next.releaseAuth?.accountId,
      )
        ? next.releaseAuth.accountId
        : (next.releaseAuth.accounts[0]?.id ?? "");
  }
  if (
    next.deliveryAcknowledged ||
    (next.migrationState !== "export-ready" && next.migrationState !== "shared")
  )
    delivery.value = "";
  if (next.operation?.kind === "import") {
    revalidating.value = next.migrationState !== "private";
    if (next.importPreview !== undefined) preview.value = next.importPreview;
  }
  if (next.migrationState !== "private" && !revalidating.value) {
    form.value = null;
    inputKey.value = "";
    preview.value = null;
  } else if (next.operation?.kind === "export" || next.operation?.kind === "import") {
    form.value = next.operation.kind;
    if (next.operation.vaultDirectory) directory.value = next.operation.vaultDirectory;
  }
}
async function run(operation?: () => Promise<void>, name = "") {
  if (busy.value || disposed) return;
  busy.value = true;
  failed.value = false;
  message.value = "";
  const current = generation;
  try {
    await operation?.();
  } catch (error) {
    if (!disposed && current === generation) {
      failed.value = true;
      lastFailure.value = name;
      message.value = error instanceof Error ? error.message : "操作未完成";
    }
  } finally {
    try {
      await load();
    } catch (error) {
      if (!disposed)
        message.value ||= error instanceof Error ? error.message : "状态检查失败";
    }
    if (!disposed) busy.value = false;
  }
}
function start(kind: "export" | "import") {
  clearDraft();
  form.value = kind;
  directory.value = status.value?.operation?.vaultDirectory ?? "";
}
function adopt() {
  const target = directory.value;
  const identity = clientId.value.trim();
  const current = generation;
  void run(async () => {
    value(await service.adoptVault(target, identity || undefined));
    if (!disposed && current === generation) clientId.value = "";
  });
}
function selectDirectory() {
  const current = generation;
  void run(async () => {
    const chosen = value(await service.selectDirectory());
    if (chosen && !disposed && current === generation) {
      directory.value = chosen;
      preview.value = null;
    }
  });
}
function cancel() {
  void run(async () => {
    if (form.value === "import") value(await service.cancelPreview());
    else if (status.value?.operation?.kind === "export")
      value(await service.cancelExport());
    clearDraft();
  });
}
function publish(recover = false) {
  const current = generation;
  const target = directory.value;
  const instanceId = status.value?.instanceId;
  const contextId = status.value?.contextId;
  void run(async () => {
    let response = recover
      ? await service.resumeExport()
      : await service.exportCredentials(target);
    if (!recover && !response.ok && response.error.code === "export-target-conflict") {
      await load();
      const op = status.value?.operation;
      if (
        !disposed &&
        status.value?.instanceId === instanceId &&
        status.value?.contextId === contextId &&
        op?.kind === "export" &&
        op.vaultDirectory &&
        op.failedVaultId &&
        // eslint-disable-next-line no-alert -- 保留同步确认，待迁移到应用内确认框。
        window.confirm(
          `已有共享库无法继续导出。清空 ${op.vaultDirectory} 将删除库内的凭据和旧授权。是否清空并重新导出？`,
        )
      ) {
        value(await service.clearExportTarget(op.id, op.failedVaultId));
        response = await service.exportCredentials(op.vaultDirectory);
      }
    }
    const result = value(response);
    await load();
    if (
      !disposed &&
      generation === current &&
      result &&
      !status.value?.deliveryAcknowledged &&
      (state.value === "export-ready" || state.value === "shared") &&
      status.value?.storageVersion === result.storageVersion
    )
      delivery.value = result.migrationKey;
  });
}
function verify() {
  const secret = inputKey.value;
  const target = directory.value;
  const current = generation;
  inputKey.value = "";
  preview.value = null;
  void run(async () => {
    const next = value(
      await service.verifyImport({ vaultDirectory: target, migrationKey: secret }),
    );
    if (!disposed && current === generation && directory.value === target)
      preview.value = next;
  });
}
function confirmImport() {
  const selected = preview.value;
  if (!selected) return;
  void run(async () => {
    const result = await service.confirmImport(selected.previewId);
    if (
      !result.ok &&
      ["preview-expired", "import-preview-expired"].includes(result.error.code)
    )
      preview.value = null;
    value(result);
    clearDraft();
  });
}
function action(fn: () => Promise<ServiceResult<void>>, name = "") {
  void run(async () => {
    value(await fn());
  }, name);
}
function preparePrivate() {
  const localCopy =
    status.value?.activeBackend === "unavailable" ? status.value.snapshotAt : null;
  const source =
    status.value?.activeBackend === "shared"
      ? "当前获准的共享记录"
      : "上次已验证的快照（" + (status.value?.snapshotAt ?? "暂无") + "）";
  if (
    // eslint-disable-next-line no-alert -- 保留同步确认，待迁移到应用内确认框。
    window.confirm(
      "将从" +
        source +
        "写入本端内置库。切回后两份凭据各自刷新，轮换令牌可能需要重新授权。继续准备？",
    )
  )
    action(
      () =>
        localCopy
          ? service.returnToPrivate(true, localCopy)
          : service.returnToPrivate(true),
      "prepare",
    );
}
function relocate() {
  void run(async () => {
    const selected = value(await service.selectDirectory());
    if (selected) value(await service.relocate(selected));
  });
}
function install() {
  action(() => service.install());
}
const releaseLabels = {
  available: "可下载",
  cached: "已缓存",
  downloading: "正在下载",
  verifying: "正在校验发行包",
  installing: "正在安装组件",
  "not-configured": "当前宿主不可下载",
};
function installRelease(cachedOnly = false) {
  void run(async () => {
    let polling = false;
    const timer = setInterval(async () => {
      if (disposed || polling) return;
      polling = true;
      try {
        await load();
      } catch {
        /* The install request reports the final result. */
      } finally {
        polling = false;
      }
    }, 1500);
    try {
      value(await service.installRelease(cachedOnly));
      message.value = "凭据服务组件已安装";
    } finally {
      clearInterval(timer);
    }
  });
}
function saveReleaseAuth(enabled: boolean, accountId: string | null) {
  void run(async () => {
    value(await service.setReleaseAuth(enabled, accountId));
  }, "release-auth");
}
function onReleaseReuseChange(event: Event) {
  const enabled = (event.target as HTMLInputElement).checked;
  releaseReuse.value = enabled;
  if (enabled && !releaseAccountId.value) return;
  saveReleaseAuth(enabled, releaseAccountId.value || null);
}
function onReleaseAccountSelect(accountId: string) {
  releaseAccountId.value = accountId;
  saveReleaseAuth(releaseReuse.value, accountId || null);
}
function uninstall() {
  // eslint-disable-next-line no-alert -- 保留同步确认，待迁移到应用内确认框。
  if (window.confirm("卸载会暂停本机使用该组件的客户端。确认卸载？"))
    action(() => service.uninstall());
}
function close() {
  if (
    delivery.value &&
    // eslint-disable-next-line no-alert -- 保留同步确认，待迁移到应用内确认框。
    !window.confirm("迁移密钥尚未确认保存。离开后可恢复交付，是否继续？")
  )
    return;
  emit("close");
}
onMounted(() => {
  unsubscribe = service.subscribe(() => {
    if (!busy.value) void load().catch(() => undefined);
  });
  void run();
});
onUnmounted(() => {
  disposed = true;
  generation++;
  unsubscribe?.();
  inputKey.value = "";
  delivery.value = "";
  preview.value = null;
});
</script>

<template>
  <section class="content-page credential-storage-manager" aria-label="凭据存储管理">
    <header class="content-header">
      <h1>凭据存储管理</h1>
      <div class="sharing-actions">
        <button class="outline-action" :disabled="busy" @click="run()">重新检查</button>
        <button v-if="showBack" class="outline-action" :disabled="busy" @click="close">
          返回设置
        </button>
      </div>
    </header>
    <template v-if="status">
      <section class="settings-card" aria-label="本端迁移状态">
        <h2>{{ title }}</h2>
        <div class="setting-row">
          <strong>实际凭据后端</strong><span>{{ activeLabel }}</span>
        </div>
        <div class="setting-row">
          <strong>所选凭据存储</strong
          ><span>{{
            status.selectedBackend === "shared" ? "共享存储" : "内置存储"
          }}</span>
        </div>
        <div v-if="status.vaultDirectory" class="setting-row">
          <strong>共享目录</strong
          ><code class="path-field" :title="status.vaultDirectory">{{
            status.vaultDirectory
          }}</code>
        </div>
        <div v-if="status.storageVersion" class="setting-row">
          <strong>共享版本</strong
          ><span>{{ status.storageVersion }} · {{ status.recordCount }} 条记录</span>
        </div>
        <div v-if="desktop" class="setting-row">
          <strong>共享主密钥</strong
          ><span>{{ status.rememberedKey ? "已记住" : "未记住" }}</span>
        </div>
        <div v-if="status.snapshotAt" class="setting-row">
          <strong>已验证快照</strong><span>{{ status.snapshotAt }}</span>
        </div>
        <p v-if="status.sessionCleanupPending">旧会话待清理</p>
        <form
          v-if="status.migrationState === null && status.role === 'receiver'"
          class="key-delivery"
          @submit.prevent="adopt">
          <h3>{{ status.vaultDirectory ? "更换共享目录" : "接入共享目录" }}</h3>
          <p class="setting-hint">选择已授权的共享目录，或填写绝对路径。</p>
          <div class="field-group">
            <label for="cred-web-directory">共享目录</label>
            <div class="input-with-action">
              <input id="cred-web-directory" v-model.trim="directory" :disabled="busy" />
              <button
                v-if="status.directorySelectionAvailable"
                type="button"
                class="outline-action"
                :disabled="busy"
                @click="selectDirectory">
                选择目录
              </button>
            </div>
          </div>
          <label
            >客户端身份<input id="cred-web-client-id" v-model="clientId" :disabled="busy"
          /></label>
          <div class="sharing-actions">
            <button class="primary-action" :disabled="busy || !directory">
              {{ status.vaultDirectory ? "更换共享目录" : "接入此共享库" }}
            </button>
          </div>
        </form>
        <p v-if="status.operation?.step" role="status">{{ status.operation.step }}</p>
        <div v-if="desktop && state === 'private' && !form" class="sharing-actions">
          <button
            class="primary-action"
            :disabled="busy || !installed || !enabled('exportCredentials')"
            @click="start('export')">
            导出凭据
          </button>
          <button
            class="outline-action"
            :disabled="busy || !installed || !enabled('verifyImport')"
            @click="start('import')">
            导入凭据
          </button>
        </div>
        <form
          v-if="(state === 'private' || revalidating) && form"
          class="key-delivery"
          @submit.prevent="form === 'export' ? publish() : verify()">
          <h3>{{ form === "export" ? "导出凭据" : "导入凭据" }}</h3>
          <div class="field-group">
            <label for="cred-desktop-directory">共享目录</label>
            <div class="input-with-action">
              <input
                id="cred-desktop-directory"
                v-model.trim="directory"
                :data-form-mode="form"
                :disabled="busy || !!status.operation?.vaultDirectory"
                @input="preview = null" />
              <button
                v-if="status.directorySelectionAvailable"
                type="button"
                class="outline-action"
                :disabled="busy || !!status.operation?.vaultDirectory"
                @click="selectDirectory">
                选择目录
              </button>
            </div>
          </div>
          <p v-if="form === 'export'" class="setting-hint">
            导出的凭据与内置副本分别更新。两边刷新同一轮换令牌可能需要重新授权。
          </p>
          <label v-else
            >迁移密钥<input
              id="cred-import-key"
              v-model="inputKey"
              type="password"
              autocomplete="off"
              :disabled="busy"
          /></label>
          <div class="sharing-actions">
            <button
              class="primary-action"
              :disabled="
                busy || !installed || !directory || (form === 'import' && !inputKey)
              ">
              {{
                form === "export"
                  ? failed || status.operation
                    ? "重试导出"
                    : "确认导出"
                  : failed
                    ? "重试导入"
                    : "验证导入"
              }}
            </button>
            <button type="button" class="outline-action" :disabled="busy" @click="cancel">
              取消
            </button>
          </div>
        </form>
        <section
          v-if="preview"
          class="key-delivery"
          data-section="import-preview"
          aria-label="导入预览">
          <h3>导入预览</h3>
          <p>{{ preview.storageVersion }} · {{ preview.recordCount }} 条记录</p>
          <ul>
            <li v-for="item in preview.accounts" :key="item.id">
              {{ item.provider }} · {{ item.maskedIdentifier }}
            </li>
          </ul>
          <template v-if="preview.conflicts?.length"
            ><p>以下账号在本端有独立副本。确认后保留内置副本，迁移时使用共享当前值。</p>
            <ul>
              <li v-for="item in preview.conflicts" :key="item.id">
                {{ item.maskedIdentifier }}
              </li>
            </ul></template
          >
          <button
            class="primary-action"
            :disabled="busy || !enabled('confirmImport')"
            @click="confirmImport">
            确认导入
          </button>
        </section>
        <section
          v-if="status.migrationReview && ready"
          class="key-delivery"
          aria-label="迁移变更">
          <h3>核对迁移变更</h3>
          <p>凭据已发生变化。迁移将使用共享库当前值，保留本端私有副本。</p>
          <ul>
            <li v-for="item in status.migrationReview.accounts" :key="item.id">
              {{ item.provider }} · {{ item.maskedIdentifier }}
            </li>
          </ul>
        </section>
        <div class="sharing-actions">
          <button
            v-if="ready"
            class="primary-action"
            :disabled="busy || !installed || !enabled('enableShared')"
            @click="
              action(() => service.enableShared(status?.migrationReview?.id), 'migrate')
            ">
            {{
              status.migrationReview
                ? "使用共享当前值并迁移"
                : status.operation?.kind === "enable-shared" ||
                    (failed && lastFailure === "migrate")
                  ? "重试迁移"
                  : "迁移到共享存储"
            }}
          </button>
          <button
            v-if="desktop && (state === 'shared' || state === 'private-ready')"
            class="outline-action"
            :disabled="busy || !enabled('returnToPrivate')"
            @click="preparePrivate">
            {{
              failed && lastFailure === "prepare"
                ? "重试准备"
                : state === "private-ready"
                  ? "更新内置快照"
                  : "准备返回内置存储"
            }}
          </button>
          <button
            v-if="state === 'private-ready'"
            class="primary-action"
            :disabled="busy"
            @click="action(() => service.switchToPrivate(), 'switch')">
            {{ failed && lastFailure === "switch" ? "重试切换" : "切换到内置存储" }}
          </button>
          <button
            v-if="
              status.activeBackend === 'unavailable' &&
              status.selectedBackend === 'shared'
            "
            class="outline-action"
            :disabled="busy || !enabled('retry')"
            @click="action(() => service.retry())">
            重试连接
          </button>
          <button
            v-if="
              desktop && state !== 'private' && !status.rememberedKey && !revalidating
            "
            class="outline-action"
            :disabled="busy || !installed"
            @click="
              start('import');
              revalidating = true;
              directory = status.vaultDirectory ?? '';
            ">
            重新验证密钥
          </button>
          <button
            v-if="status.keyCleanupPending || status.sessionCleanupPending"
            class="outline-action"
            :disabled="busy"
            @click="action(() => service.retry())">
            重试清理
          </button>
          <button
            v-if="
              desktop &&
              status.vaultDirectory &&
              state !== 'private' &&
              status.directorySelectionAvailable
            "
            class="outline-action"
            :disabled="busy"
            @click="relocate">
            变更共享目录
          </button>
        </div>
        <section
          v-if="
            delivery ||
            ((state === 'export-ready' || state === 'shared') &&
              !status.deliveryAcknowledged &&
              status.capabilities?.recoverDelivery?.state === 'enabled')
          "
          aria-label="迁移密钥交付"
          class="key-delivery">
          <h3>迁移密钥交付</h3>
          <template v-if="delivery"
            ><label>迁移密钥<textarea readonly :value="delivery" /></label>
            <button
              class="outline-action"
              :disabled="busy"
              @click="
                action(async () => {
                  const r = await service.acknowledgeDelivery();
                  if (r.ok) delivery = '';
                  return r;
                })
              ">
              我已保存
            </button></template
          >
          <button
            v-else
            class="outline-action"
            :disabled="busy || !installed"
            @click="publish(true)">
            恢复密钥交付
          </button>
        </section>
        <section v-if="status.accounts?.length">
          <h3>共享库账号</h3>
          <ul>
            <li v-for="item in status.accounts" :key="item.id">
              {{ item.provider }} · {{ item.maskedIdentifier }} · 修订 {{ item.revision }}
            </li>
          </ul>
        </section>
        <p v-if="busy || message || status.lastError" role="status">
          {{ busy ? "正在处理…" : message || status.lastError }}
        </p>
      </section>
      <section class="settings-card" aria-label="凭据服务组件">
        <h2>凭据服务组件</h2>
        <p
          v-if="status.installState === 'incompatible'"
          class="setting-hint"
          role="status">
          当前组件需要升级。请安装支持 API
          {{ status.requiredApiLevel }}
          及以上的兼容组件。
        </p>
        <div class="setting-row">
          <span
            ><strong>官方发行包</strong>
            <small v-if="desktop"
              >GitHub · Windows x64<span v-if="status.downloadVersion">
                · 最新兼容版 v{{ status.downloadVersion }}</span
              ><span v-if="status.cachedVersion">
                · 已缓存 v{{ status.cachedVersion }}</span
              ></small
            ></span
          >
          <span role="status"
            >{{ releaseLabels[status.downloadState]
            }}<template v-if="status.downloadPercent !== undefined">
              {{ status.downloadPercent }}%</template
            ></span
          >
        </div>
        <div class="setting-row">
          <span
            ><strong>本地安装包</strong
            ><small>完整自包含包，包含 component.json</small></span
          ><span>{{ packageLabels[status.localPackageState] }}</span>
        </div>
        <code class="path-field" :title="status.localPackageDirectory">{{
          status.localPackageDirectory
        }}</code>
        <div class="setting-row">
          <span
            ><strong>组件安装</strong
            ><small v-if="status.installedVersion"
              >版本 {{ status.installedVersion }}</small
            ></span
          ><span>{{ installedLabels[status.installState] }}</span>
        </div>
        <p
          v-if="status.installationDirectory"
          class="path-field"
          :title="status.installationDirectory">
          {{ status.installationDirectory }}
        </p>
        <div class="setting-row">
          <span
            ><strong>API 能力</strong
            ><small>当前组件 API {{ status.installedApiLevel ?? "未声明" }}</small></span
          >
          <span>所需 API {{ status.requiredApiLevel }}</span>
        </div>
        <div class="sharing-actions">
          <template v-if="desktop && status.downloadState !== 'not-configured'">
            <button
              class="outline-action"
              :disabled="busy"
              @click="action(() => service.checkRelease())">
              检查最新版本
            </button>
            <button class="outline-action" :disabled="busy" @click="installRelease()">
              下载并安装发行包
            </button>
            <button
              v-if="status.cachedVersion"
              class="outline-action"
              :disabled="busy"
              @click="installRelease(true)">
              安装已缓存的发行包
            </button>
          </template>
          <button
            class="outline-action"
            :disabled="busy || !desktop || status.localPackageState !== 'ready'"
            @click="install">
            {{
              status.installState === "installed"
                ? "从本地包重新安装"
                : status.installState === "incompatible"
                  ? "安装兼容本地包"
                  : "安装本地包"
            }}
          </button>
          <button
            v-if="status.installState === 'installed' && desktop"
            class="outline-action"
            :disabled="busy"
            @click="uninstall">
            卸载组件
          </button>
        </div>
        <div
          v-if="
            desktop && status.downloadState !== 'not-configured' && status.releaseAuth
          "
          class="release-auth-row">
          <label class="release-auth-toggle">
            <input
              type="checkbox"
              data-action="release-auth-reuse"
              :checked="releaseReuse"
              :disabled="busy || !releaseAccounts.length"
              @change="onReleaseReuseChange" />
            <span>复用 GitHub 账号授权检查更新</span>
          </label>
          <RichSelect
            class="release-auth-account"
            aria-label="GitHub 授权账号"
            :model-value="releaseAccountId"
            :options="releaseAccountOptions"
            :disabled="busy || !releaseAccounts.length"
            placeholder="选择 GitHub 账号"
            disabled-placeholder="暂无可用的 GitHub 账号"
            empty-text="暂无可用的 GitHub 账号"
            @select="onReleaseAccountSelect" />
        </div>
      </section>
      <p class="setting-hint">服务运行状态 · {{ status.serviceState }}</p>
    </template>
    <p v-else role="status">{{ message || "正在读取凭据状态…" }}</p>
  </section>
</template>
<style scoped>
.setting-hint {
  color: var(--text-muted);
  font-size: 12.5px;
  line-height: 1.6;
}
.path-field {
  display: flex;
  align-items: center;
  min-width: 0;
  height: var(--control-h-md);
  margin: 8px 0;
  max-width: 100%;
  padding: 0 10px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  background: var(--surface-subtle);
  color: var(--text-secondary);
  font-family: "Cascadia Mono", "JetBrains Mono", Consolas, monospace;
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.setting-row > .path-field {
  margin: 0;
  max-width: 65%;
}
.input-with-action {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 8px;
  align-items: center;
}
.input-with-action > input,
.input-with-action > .path-field {
  min-width: 0;
  width: 100%;
  height: var(--control-h-md);
  border-radius: var(--radius-sm);
}
.input-with-action > button {
  flex: 0 0 auto;
  height: var(--control-h-md);
  white-space: nowrap;
}
@media (max-width: 520px) {
  .input-with-action {
    grid-template-columns: minmax(0, 1fr);
  }
  .input-with-action > button {
    justify-self: start;
  }
}
.field-group {
  display: grid;
  gap: 5px;
  margin-bottom: 10px;
}
.field-group > label,
.key-delivery > label {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
}
.sharing-directory {
  font-size: 12.5px;
  font-weight: 600;
}
.sharing-directory input,
.key-delivery input {
  height: var(--control-h-md);
  padding: 0 10px;
  border: 1px solid var(--border-control);
  border-radius: var(--radius-sm);
  background: var(--surface);
  color: var(--text-primary);
  font: inherit;
  font-size: 13px;
  font-weight: 400;
}
.key-delivery textarea {
  padding: 6px 10px;
  border: 1px solid var(--border-control);
  border-radius: var(--radius-sm);
  background: var(--surface);
  color: var(--text-primary);
  font: inherit;
  font-size: 13px;
  font-weight: 400;
  line-height: 1.5;
}
.sharing-directory input:disabled,
.key-delivery input:disabled {
  background: var(--surface-disabled);
  color: var(--text-muted);
}
.key-delivery {
  margin-top: 14px;
  padding: 12px 14px;
  background: var(--surface-subtle);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  display: grid;
  gap: 8px;
}
.key-delivery h3 {
  margin: 0;
  font-size: 13.5px;
}
.sharing-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  margin: 12px 0 4px;
}
.release-auth-row {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  margin: 8px 0 4px;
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
@media (max-width: 520px) {
  .release-auth-account {
    flex-basis: 100%;
    margin-left: 0;
  }
}
.sharing-directory {
  display: grid;
  gap: 6px;
  margin: 12px 0;
}
.sharing-directory input {
  width: 100%;
  box-sizing: border-box;
}
.key-delivery label {
  display: grid;
  gap: 5px;
}
.key-delivery input,
.key-delivery textarea {
  width: 100%;
  box-sizing: border-box;
  font-family: "Cascadia Mono", "JetBrains Mono", Consolas, monospace;
  resize: none;
}
h3 {
  font-size: 13.5px;
  margin-top: 18px;
}
</style>
