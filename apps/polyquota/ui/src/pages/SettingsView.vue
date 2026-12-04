<script setup lang="ts">
import { ActionButton, CredentialsPage, ThemeSettingsPanel } from "@astra-conductor/shared-ui";
import "@astra-conductor/shared-ui/styles/patterns/settings-card";
import HostStatus from "../components/HostStatus.vue";
import { onMounted, ref, watch } from "vue";
import type { IpcResult, PublicRefreshSchedulerState, Settings } from "../models";
import { systemProxyLabel } from "../presentation";
import { usePolyQuotaService } from "../services/polyquota-service-vue";

const props = defineProps<{ settings: Settings; scheduler: PublicRefreshSchedulerState }>();
const draft = ref<Settings>({ ...props.settings });
const proxy = ref("正在读取…");
const busy = ref(false);
const message = ref("");
const service = usePolyQuotaService();
const managingCredentials = ref(false);

function unwrap<T>(result: IpcResult<T>): T {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}
async function load(): Promise<void> {
  proxy.value = systemProxyLabel(unwrap(await service.getSystemStatus()));
}
async function save(): Promise<void> {
  busy.value = true;
  message.value = "";
  try {
    unwrap(await service.saveSettings(draft.value));
    message.value = "设置已保存";
  } catch (error) {
    message.value = error instanceof Error ? error.message : "保存失败";
  } finally {
    busy.value = false;
  }
}
watch(
  () => props.settings,
  (value) => {
    draft.value = { ...value };
  },
);
onMounted(() => void load());
</script>

<template>
  <CredentialsPage v-if="managingCredentials" @close="managingCredentials = false" />
  <section v-else class="content-page settings-page">
    <header class="content-header">
      <div>
        <h1>应用设置</h1>
        <p>管理外观主题、自动刷新、通知与网络参数</p>
      </div>
    </header>
    <section class="settings-card">
      <h2>外观与主题</h2>
      <ThemeSettingsPanel
        product="polyquota"
        hint="外观偏好即时生效并自动保存，与下方“保存设置”独立"
      />
    </section>
    <section class="settings-card">
      <h2>自动刷新</h2>
      <label class="setting-row"
        ><span><strong>自动刷新用量数据</strong><small>仅刷新已启用账号</small></span
        ><input v-model="draft.pollingEnabled" type="checkbox" /></label
      ><label class="setting-row"
        ><span><strong>刷新间隔</strong><small>允许 5 到 1440 分钟</small></span
        ><input
          v-model.number="draft.pollingIntervalMinutes"
          type="number"
          min="5"
          max="1440" /></label
      ><label class="setting-row"
        ><span
          ><strong>任务栏显示额度进度</strong
          ><small>关闭后仍保留托盘换色与用量概览双环</small></span
        ><input v-model="draft.taskbarProgressEnabled" type="checkbox"
      /></label>
      <ActionButton variant="primary" :loading="busy" @click="save">保存设置</ActionButton>
      <span v-if="message" class="save-message">{{ message }}</span>
      <p class="setting-hint">
        当前状态：{{ scheduler.status
        }}{{
          scheduler.nextRunAt ? ` · 下次 ${new Date(scheduler.nextRunAt).toLocaleString()}` : ""
        }}
      </p>
    </section>
    <section class="settings-card">
      <h2>凭据存储</h2>
      <p class="setting-hint">管理凭据服务组件、导出凭据与存储切换。</p>
      <ActionButton variant="outline" @click="managingCredentials = true">
        管理凭据存储
      </ActionButton>
    </section>
    <HostStatus />
    <section class="settings-card">
      <h2>网络与代理</h2>
      <div class="setting-row">
        <span><strong>当前代理</strong><small>由应用服务读取环境变量与系统代理配置得出</small></span
        ><code>{{ proxy }}</code>
      </div>
    </section>
  </section>
</template>
