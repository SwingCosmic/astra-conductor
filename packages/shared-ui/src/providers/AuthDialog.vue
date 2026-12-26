<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import AppIcon from "../components/AppIcon.vue";
import type {
  AuthStartResult,
  CommandContext,
  ServiceResult,
  PublicAccount,
  StartAuthRequest,
} from "@astra-conductor/contract/common";
import { resolveAccountDisplay, type ProviderPresentation } from "../presentation";
import { useProviderService, useProviderUiOptions } from "../ports/services";
import "../styles/patterns/dialog.scss";

export interface ReauthorizeTarget {
  account: PublicAccount;
  expectedRecordRevision: string;
}

const props = defineProps<{
  provider: ProviderPresentation;
  context?: CommandContext;
  reauthorizeTarget?: ReauthorizeTarget;
}>();
const emit = defineEmits<{
  close: [];
  connected: [account: PublicAccount];
  "stale-binding": [];
}>();
const isReauthorize = computed(() => Boolean(props.reauthorizeTarget));
const targetAccountDisplay = computed(() =>
  props.reauthorizeTarget
    ? resolveAccountDisplay(props.reauthorizeTarget.account, false)
    : null,
);
const availableMethods = computed(() => {
  if (!props.reauthorizeTarget) return props.provider.authMethods;
  const matched = props.provider.authMethods.filter(
    method => method.id === props.reauthorizeTarget!.account.authMethod,
  );
  return matched.length > 0 ? matched : props.provider.authMethods;
});
const selected = ref<string>(
  props.reauthorizeTarget?.account.authMethod ?? props.provider.authMethods[0]!.id,
);
const pending = ref<Extract<AuthStartResult, { status: "pending" }> | null>(null);
const deviceExpiresAt = ref<string | null>(null);
const busy = ref(false);
const message = ref("");
const apiKey = ref("");
const selectedMethod = computed(
  () =>
    availableMethods.value.find(method => method.id === selected.value) ??
    props.provider.authMethods.find(method => method.id === selected.value),
);
// 目录声明的授权选项：这里只按 type 准备控件与初值，不解释任何选项语义。
// 定向重新授权时从目标账号公开元数据回填已保存的布尔选项，供用户确认。
const methodOptions = computed(() => selectedMethod.value?.options ?? []);
const booleanOptions = computed(() =>
  methodOptions.value.filter(option => option.type === "boolean"),
);
const optionValues = ref<Record<string, boolean>>({});
const touchedOptions = ref(new Set<string>());
const secretForm = computed(() => selectedMethod.value?.interaction === "secret-form");
const cliImportSourceLabel = computed(
  () =>
    props.provider.authMethods.find(method => method.id === "cli-import")?.label ?? "CLI",
);
function markOptionTouched(key: string): void {
  touchedOptions.value.add(key);
}
function resetOptions(): void {
  const savedMeta = props.reauthorizeTarget?.account.publicMetadata;
  touchedOptions.value = new Set();
  optionValues.value = Object.fromEntries(
    methodOptions.value.map(option => {
      const saved = savedMeta?.[option.key];
      return [option.key, typeof saved === "boolean" ? saved : option.default === true];
    }),
  );
}
resetOptions();
const service = useProviderService();
const commandContext = props.context;
const sessionKey = props.reauthorizeTarget
  ? `${useProviderUiOptions().sessionPrefix}.reauth.${props.provider.id}.${props.reauthorizeTarget.account.id}`
  : `${useProviderUiOptions().sessionPrefix}.auth.${props.provider.id}`;
let timer: ReturnType<typeof setTimeout> | undefined;
let disposed = false;
let dismissed = false;
const dialog = ref<HTMLElement | null>(null);
let previousFocus: Element | null = null;
function trapFocus(event: KeyboardEvent): void {
  if (event.key === "Escape") {
    event.preventDefault();
    close();
    return;
  }
  if (event.key !== "Tab" || !dialog.value) return;
  const items = [
    ...dialog.value.querySelectorAll<HTMLElement>(
      "button:not(:disabled), input:not(:disabled), a[href], textarea:not(:disabled)",
    ),
  ];
  if (!items.length) return;
  const first = items[0]!;
  const last = items[items.length - 1]!;
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

async function restoreSession(): Promise<void> {
  const sessionId = sessionStorage.getItem(sessionKey);
  if (!sessionId || disposed) return;
  try {
    const result = await service.getAuthSession(sessionId);
    if (disposed || sessionStorage.getItem(sessionKey) !== sessionId) return;
    if (!result.ok && result.error.code === "not-found") {
      sessionStorage.removeItem(sessionKey);
      pending.value = null;
      busy.value = false;
      message.value = result.error.message;
      return;
    }
    const state = unwrap(result);
    selected.value = state.method;
    resetOptions();
    if (state.status === "completed" && state.account) {
      pending.value = null;
      sessionStorage.removeItem(sessionKey);
      busy.value = false;
      emit("connected", state.account);
      return;
    }
    if (["failed", "cancelled", "expired"].includes(state.status)) {
      message.value = state.error?.message ?? "授权已结束";
      if (state.error?.code === "stale-binding") emit("stale-binding");
      pending.value = null;
      deviceExpiresAt.value = null;
      sessionStorage.removeItem(sessionKey);
      busy.value = false;
      return;
    }
    deviceExpiresAt.value = state.expiresAt ?? null;
    pending.value =
      state.interaction === "device-code"
        ? {
            status: "pending",
            sessionId,
            interaction: "device-code",
            userCode: state.userCode ?? "",
            verificationUri: state.verificationUri ?? "",
          }
        : {
            status: "pending",
            sessionId,
            interaction: "browser-callback",
            authorizationUrl: state.authorizationUrl,
          };
  } catch (error) {
    message.value = error instanceof Error ? error.message : "无法查询授权状态";
  }
  if (!disposed) timer = setTimeout(() => void restoreSession(), 1500);
}

onMounted(() => {
  previousFocus = document.activeElement;
  dialog.value?.querySelector<HTMLElement>("button")?.focus();
  if (sessionStorage.getItem(sessionKey)) void restoreSession();
});

function unwrap<T>(result: ServiceResult<T>): T {
  if (!result.ok) {
    if (result.error.code === "stale-binding") {
      emit("stale-binding");
      throw new Error(
        result.error.message || "账号状态已变更，请刷新账号信息后重新尝试授权",
      );
    }
    throw new Error(result.error.message);
  }
  return result.value;
}

const deviceExpiryLabel = computed(() => {
  if (!deviceExpiresAt.value) return null;
  const ts = Date.parse(deviceExpiresAt.value);
  if (!Number.isFinite(ts)) return null;
  return new Intl.DateTimeFormat("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(ts);
});

async function finish(sessionId: string): Promise<void> {
  try {
    const account = unwrap(await service.finishAuth(sessionId, commandContext));
    if (disposed || sessionStorage.getItem(sessionKey) !== sessionId) return;
    pending.value = null;
    sessionStorage.removeItem(sessionKey);
    clearTimeout(timer);
    emit("connected", account);
  } catch (error) {
    if (disposed || sessionStorage.getItem(sessionKey) !== sessionId) return;
    message.value = error instanceof Error ? error.message : "授权失败";
    if (!sessionStorage.getItem(sessionKey)) pending.value = null;
  } finally {
    busy.value = false;
  }
}

async function begin(): Promise<void> {
  busy.value = true;
  message.value = "";
  try {
    // 接入点与认证方式由目录声明；主进程对 offeringId 交叉验证，secret-form
    // 输入由供应商实现再次校验，UI 不维护按供应商的白名单分支。授权选项
    // 同样只回传目录声明字段的绑定值，未声明的键由主进程拒绝。
    const optionEntries = methodOptions.value
      .filter(option => {
        if (!props.reauthorizeTarget) return true;
        const saved = props.reauthorizeTarget.account.publicMetadata[option.key];
        return typeof saved === "boolean" || touchedOptions.value.has(option.key);
      })
      .map(option => [option.key, optionValues.value[option.key] === true] as const);

    const request: StartAuthRequest = {
      offeringId: props.provider.id,
      method: selected.value,
      ...(secretForm.value ? { apiKey: apiKey.value } : {}),
      ...(optionEntries.length ? { options: Object.fromEntries(optionEntries) } : {}),
      ...(props.reauthorizeTarget
        ? {
            target: {
              accountId: props.reauthorizeTarget.account.id,
              expectedRecordRevision: props.reauthorizeTarget.expectedRecordRevision,
            },
          }
        : {}),
    };
    apiKey.value = "";
    const result = unwrap(await service.startAuth(request, commandContext));
    if (dismissed) {
      if (result.status === "pending")
        await service.cancelAuth(result.sessionId, commandContext);
      return;
    }
    if (disposed) {
      if (result.status === "pending")
        sessionStorage.setItem(sessionKey, result.sessionId);
      return;
    }
    if (result.status === "completed") {
      emit("connected", result.account);
      busy.value = false;
      return;
    }
    pending.value = result;
    sessionStorage.setItem(sessionKey, result.sessionId);
    clearTimeout(timer);
    timer = setTimeout(() => void restoreSession(), 1500);
    if (result.interaction === "browser-callback") void finish(result.sessionId);
    else busy.value = false;
  } catch (error) {
    message.value = error instanceof Error ? error.message : "无法启动授权";
    busy.value = false;
  }
}

function completeDevice(): void {
  if (!pending.value || pending.value.interaction !== "device-code") return;
  busy.value = true;
  void finish(pending.value.sessionId);
}

function cancelPending(): void {
  clearTimeout(timer);
  sessionStorage.removeItem(sessionKey);
  if (pending.value) void service.cancelAuth(pending.value.sessionId, commandContext);
  pending.value = null;
}

function close(): void {
  apiKey.value = "";
  dismissed = true;
  cancelPending();
  emit("close");
}

function select(method: string): void {
  if (method === selected.value) return;
  cancelPending();
  selected.value = method;
  resetOptions();
  message.value = "";
}

onBeforeUnmount(() => {
  apiKey.value = "";
  disposed = true;
  clearTimeout(timer);
  if (previousFocus instanceof HTMLElement) previousFocus.focus();
});
</script>

<template>
  <div class="modal-backdrop" @click.self="close">
    <section
      ref="dialog"
      class="dialog-surface"
      @keydown="trapFocus"
      role="dialog"
      aria-modal="true"
      :aria-label="isReauthorize ? `重新授权 ${provider.name}` : `添加 ${provider.name}`">
      <header>
        <div>
          <h2>
            {{ isReauthorize ? `重新授权 ${provider.name}` : `添加 ${provider.name}` }}
          </h2>
          <p v-if="isReauthorize && targetAccountDisplay">
            更新已有账号凭据：{{ targetAccountDisplay.primary
            }}{{
              targetAccountDisplay.secondary ? ` · ${targetAccountDisplay.secondary}` : ""
            }}
          </p>
          <p v-else>选择接入方式并按步骤完成验证</p>
        </div>
        <button
          class="icon-button"
          data-action="close-dialog"
          aria-label="关闭"
          @click="close">
          <AppIcon name="close" :size="16" />
        </button>
      </header>
      <div
        v-if="!isReauthorize || availableMethods.length > 1"
        class="auth-tabs"
        role="tablist">
        <button
          v-for="method in availableMethods"
          :key="method.id"
          :class="{ active: selected === method.id }"
          :disabled="busy || isReauthorize"
          @click="select(method.id)">
          {{ method.label }}
        </button>
      </div>
      <div v-if="selected === 'browser-oauth'" class="auth-steps">
        <div class="auth-step active">
          <span>1</span>
          <div>
            <strong>启动临时回调服务</strong>
            <p>仅在本次授权期间监听本机回调。</p>
          </div>
        </div>
        <div
          class="auth-step"
          :class="{ active: pending?.interaction === 'browser-callback' }">
          <span>2</span>
          <div>
            <strong>在浏览器完成授权</strong>
            <p>
              {{ pending ? "正在等待浏览器回调…" : "启动后使用授权链接前往供应商页面。" }}
            </p>
            <a
              v-if="
                pending?.interaction === 'browser-callback' && pending.authorizationUrl
              "
              :href="pending.authorizationUrl"
              target="_blank"
              rel="noreferrer"
              >打开授权页面</a
            >
          </div>
        </div>
        <div class="auth-step">
          <span>3</span>
          <div>
            <strong>验证并保存账号</strong>
            <p>回调通过后保存加密凭据和账号信息。</p>
          </div>
        </div>
      </div>

      <div v-else-if="selected === 'device-code'" class="auth-steps">
        <div class="auth-step active">
          <span>1</span>
          <div>
            <strong>获取设备码</strong>
            <p>获取设备码后，使用验证链接完成授权。</p>
          </div>
        </div>
        <template v-if="pending?.interaction === 'device-code'">
          <!-- 验证链接自带授权信息的流程（如千问 Device Flow）没有需要手工输入的设备码。 -->
          <div v-if="pending.userCode" class="device-code">{{ pending.userCode }}</div>
          <a
            class="verification-uri"
            :href="pending.verificationUri"
            target="_blank"
            rel="noreferrer"
            >打开设备验证页面</a
          >
          <p v-if="deviceExpiryLabel" class="verification-uri">
            验证链接有效至 {{ deviceExpiryLabel }}
          </p>
        </template>
        <div class="auth-step">
          <span>2</span>
          <div>
            <strong>验证并保存账号</strong>
            <p>在浏览器确认后，回到这里继续。</p>
          </div>
        </div>
      </div>

      <div v-else-if="selected === 'cli-import'" class="cli-import-panel">
        <strong>检测本地 {{ cliImportSourceLabel }} 凭据文件</strong>
        <code v-if="provider.cliImportPath">{{ provider.cliImportPath }}</code>
        <p>只读取现有凭据并保存应用自己的加密副本，不修改 CLI 文件。</p>
      </div>

      <div v-else-if="secretForm" class="dialog-form-panel">
        <label for="provider-api-key">{{ provider.name }} API Key</label>
        <input
          id="provider-api-key"
          v-model="apiKey"
          type="password"
          autocomplete="off"
          spellcheck="false"
          :placeholder="`输入 ${provider.name} API Key`"
          :disabled="busy" />
        <p>应用会先验证配额接口，再通过系统安全存储保存加密副本。</p>
        <a
          v-if="provider.websiteUrl"
          :href="provider.websiteUrl"
          target="_blank"
          rel="noreferrer"
          >前往供应商管理页面</a
        >
      </div>

      <div v-if="booleanOptions.length" class="auth-options">
        <label v-for="option in booleanOptions" :key="option.key" class="auth-option">
          <input
            v-model="optionValues[option.key]"
            type="checkbox"
            :disabled="busy || Boolean(pending)"
            @change="markOptionTouched(option.key)" />
          <span>
            <strong>{{ option.label }}</strong>
            <small v-if="option.description">{{ option.description }}</small>
          </span>
        </label>
      </div>

      <p v-if="message" class="form-message" role="alert">{{ message }}</p>
      <footer>
        <button @click="close">取消</button>
        <button
          v-if="selected === 'device-code' && pending?.interaction === 'device-code'"
          class="primary-action"
          :disabled="busy"
          @click="completeDevice">
          我已完成授权
        </button>
        <button
          v-else
          class="primary-action"
          :disabled="busy || Boolean(pending) || (secretForm && !apiKey.trim())"
          @click="begin">
          {{
            secretForm
              ? "验证并添加"
              : selected === "cli-import"
                ? "检测并导入"
                : selected === "device-code"
                  ? "获取设备码"
                  : "打开浏览器授权"
          }}
        </button>
      </footer>
    </section>
  </div>
</template>

<style scoped>
.auth-tabs {
  display: flex;
  margin-top: 18px;
  overflow: hidden;
  border: 1px solid var(--border-control);
  border-radius: var(--radius-md);
}

.auth-tabs button {
  flex: 1;
  padding: 8px;
  border: 0;
  background: var(--surface-subtle);
  color: var(--text-primary);
  cursor: pointer;
  font-size: 12px;
}

.auth-tabs button.active {
  color: var(--brand-text);
  background: var(--brand-selected);
  box-shadow: inset 0 0 0 1px var(--brand-border);
}

.auth-steps {
  display: grid;
  gap: 12px;
  padding: 8px 0;
}

.auth-step {
  display: flex;
  gap: 11px;
  color: var(--text-subtle);
}

.auth-step > span {
  display: grid;
  flex: 0 0 auto;
  width: 24px;
  height: 24px;
  place-items: center;
  border-radius: 50%;
  background: var(--border);
  font-size: 11px;
}

.auth-step.active {
  color: var(--text-primary);
}

.auth-step.active > span {
  color: var(--text-on-brand);
  background: var(--brand-accent);
}

.auth-step strong {
  font-size: 13px;
}

.auth-step p {
  margin: 3px 0 0;
  font-size: 11px;
}

.device-code {
  padding: 14px;
  border-radius: var(--radius-md);
  background: var(--brand-soft);
  font-size: 25px;
  font-weight: 750;
  letter-spacing: 3px;
  text-align: center;
}

.verification-uri {
  margin: 0;
  color: var(--text-muted);
  font-size: 11px;
  text-align: center;
}

.cli-import-panel {
  display: grid;
  gap: 10px;
  padding: 14px;
  border-radius: var(--radius-md);
  background: var(--surface-subtle);
  font-size: 12px;
}

.cli-import-panel code {
  padding: 10px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--surface);
}

.cli-import-panel p {
  margin: 0;
  color: var(--text-muted);
}

.auth-options {
  display: grid;
  gap: 8px;
  margin-top: 10px;
}

.auth-option {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  padding: 10px 12px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--surface-subtle);
  font-size: 12px;
  cursor: pointer;
}

.auth-option input {
  flex: 0 0 auto;
  margin: 2px 0 0;
}

.auth-option > span {
  display: grid;
  gap: 3px;
}

.auth-option strong {
  font-size: 13px;
}

.auth-option small {
  color: var(--text-muted);
  font-size: 11px;
  line-height: 1.5;
}
</style>
