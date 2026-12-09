<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import {
  ActionButton,
  AppIcon,
  authMethodLabel,
  catalogPresentations,
  CollapsiblePanel,
  resolveAccountDisplay,
  resolveCustomProviderIcon,
  resolveOfferingIcon,
  resolveProviderIcon,
  RichSelect,
  type RichSelectOption,
} from "@astra-conductor/shared-ui";
import {
  modelEndpointDescriptors,
  type EndpointProtocol,
  type ProtocolFamily,
  type PublicProviderDescriptor,
} from "@astra-conductor/contract/common";
import type {
  ChangeModelPackRequest,
  CustomProvider,
  FamilyCatalogView,
  ModelCatalogView,
  ProviderManagementSnapshot,
  PublicAccount,
} from "@astra-conductor/contract/graph-agent";
import { useModelView } from "./model-view";
import { authTagTone, protocolFamilyLabel } from "./catalog-labels";
import CatalogPanel from "./CatalogPanel.vue";

const props = defineProps<{ initialAccount?: PublicAccount }>();
const emit = defineEmits<{ providers: []; chat: [] }>();
const { service, snapshot, loadError, reload } = useModelView();
const management = ref<ProviderManagementSnapshot | null>(null),
  custom = ref<CustomProvider[]>([]);
const owner = ref(props.initialAccount?.provider ?? ""),
  offering = ref(props.initialAccount?.offeringId ?? "");
const account = ref(props.initialAccount?.id ?? ""),
  family = ref<ProtocolFamily | "">(""),
  source = ref(""),
  initialModel = ref(""),
  initialProtocol = ref<EndpointProtocol | "">("");
const panel = ref<InstanceType<typeof CatalogPanel>>();
const controlsError = ref(""),
  packAction = ref<ChangeModelPackRequest["action"] | null>(null),
  packFile = ref<HTMLInputElement>();
const sources = new Map<string, string>();
let disposed = false,
  iteration = 0;

function isLegacyCompatibleTemplate(provider: PublicProviderDescriptor) {
  return (
    provider.offerings.length > 0 &&
    provider.offerings.every((o) => o.connectionKind === "editable-routes" && !o.routeConfig)
  );
}

async function directories() {
  const seq = ++iteration;
  try {
    const [p, c] = await Promise.all([
      service.providers.getSnapshot(),
      service.customProviders.list(),
    ]);
    if (disposed || seq !== iteration) return;
    if (p.ok) management.value = p.value;
    else throw Error(p.error.message);
    if (c.ok) custom.value = c.value;
    else throw Error(c.error.message);
  } catch (e) {
    if (!disposed) controlsError.value = e instanceof Error ? e.message : "读取供应商失败";
  }
}

let stop: undefined | (() => void);
onMounted(() => {
  void directories();
  stop = service.providers.subscribe((event) => {
    const previous = management.value;
    if (
      previous &&
      (event.instanceId !== previous.instanceId ||
        (event.contextId && event.contextId !== previous.backend.contextId))
    ) {
      management.value = null;
      controlsError.value = "";
    }
    void directories();
  });
});
onBeforeUnmount(() => {
  disposed = true;
  stop?.();
});

const familyCatalogs = computed(() => snapshot.value?.familyCatalogs ?? []);
const catalogs = computed(() => snapshot.value?.catalogs ?? []);
const builtinRows = computed(() => catalogPresentations(management.value?.providers));

const providers = computed(() => {
  const map = new Map<
    string,
    { id: string; name: string; icon?: string | null; isCustom: boolean }
  >();
  const accounts = management.value?.accounts ?? [];
  for (const p of management.value?.providers ?? []) {
    if (p.isCustom) continue;
    if (isLegacyCompatibleTemplate(p) && !accounts.some((a) => a.provider === p.provider)) {
      continue;
    }
    map.set(p.provider, {
      id: p.provider,
      name: p.displayName,
      icon: resolveProviderIcon(p),
      isCustom: Boolean(p.isCustom),
    });
  }
  for (const p of custom.value) {
    map.set(p.providerId, {
      id: p.providerId,
      name: p.name,
      icon: resolveCustomProviderIcon(p),
      isCustom: true,
    });
  }
  return [...map.values()];
});

const providerSelectOptions = computed<RichSelectOption[]>(() =>
  providers.value.map((p) => ({
    value: p.id,
    label: p.name,
    icon: p.icon,
    showMark: true,
  })),
);

const picked = computed(() => providers.value.find((p) => p.id === owner.value));
const builtinOwner = computed(() =>
  management.value?.providers.find((p) => p.provider === owner.value && !p.isCustom),
);
const customOwner = computed(() => custom.value.find((p) => p.providerId === owner.value));
const isCustomProvider = computed(() => Boolean(picked.value?.isCustom || customOwner.value));

const offerings = computed(() => {
  if (customOwner.value) {
    const ownerIcon = resolveCustomProviderIcon(customOwner.value);
    return customOwner.value.offerings.map((o) => ({
      id: o.offeringId,
      name: o.name,
      icon: ownerIcon,
      hasModelRouting: true,
      isCustom: true,
    }));
  }
  const provider = builtinOwner.value;
  if (!provider) return [];
  const items = provider.offerings.map((o) => ({
    id: o.id,
    name: o.displayName || provider.displayName,
    icon: resolveOfferingIcon(o, provider),
    hasModelRouting: Boolean(o.routeConfig || o.connectionKind === "editable-routes"),
    isCustom: false,
  }));
  return items.sort((a, b) => Number(b.hasModelRouting) - Number(a.hasModelRouting));
});

const pickedOffering = computed(() => offerings.value.find((o) => o.id === offering.value));

const offeringSelectOptions = computed<RichSelectOption[]>(() =>
  offerings.value.map((o) => ({
    value: o.id,
    label: o.name,
    ...(o.isCustom
      ? o.icon
        ? { icon: o.icon, showMark: true }
        : { iconName: "server" as const }
      : { icon: o.icon, showMark: true }),
    ...(!o.hasModelRouting ? { tag: "仅订阅用量", tagTone: "neutral" as const } : {}),
  })),
);

const familyRows = computed(() =>
  familyCatalogs.value.filter(
    (c) => c.providerId === owner.value && c.offeringId === offering.value,
  ),
);

const accountOptions = computed(() => [
  ...new Map(familyRows.value.filter((c) => c.accountId).map((c) => [c.accountId, c])).values(),
]);

function resolveAccountMethodLabel(info?: PublicAccount) {
  if (!info) return undefined;
  return info.authMethodLabel || authMethodLabel(info.authMethod);
}

function isConnectionRow(row: FamilyCatalogView, info?: PublicAccount): boolean {
  if (info?.isCustom || isCustomProvider.value || row.offeringId === "compatible-api-key") {
    return true;
  }
  const offeringMeta = builtinRows.value.find((r) => r.id === row.offeringId);
  return Boolean(offeringMeta?.connectionKind);
}

function resolveRowDisplay(row: FamilyCatalogView, info?: PublicAccount) {
  if (info) return resolveAccountDisplay(info, isConnectionRow(row, info));
  return { primary: row.accountDisplayName, secondary: undefined, hasCustomName: false };
}

const accountSelectOptions = computed<RichSelectOption[]>(() => {
  const list: RichSelectOption[] = [];
  if (picked.value && offering.value && !isCustomProvider.value) {
    list.push({
      value: "*",
      label: "全部账号",
      iconName: "users",
      tag: "供应商默认",
      tagTone: "neutral",
    });
  }
  for (const row of accountOptions.value) {
    const info = management.value?.accounts.find((v) => v.id === row.accountId);
    const display = resolveRowDisplay(row, info);
    list.push({
      value: row.accountId,
      label: display.primary,
      subtitle: display.secondary,
      iconName: "user",
      tag: resolveAccountMethodLabel(info),
      tagTone: authTagTone(info?.authMethod),
    });
  }
  return list;
});

const publicScope = computed(() => account.value === "*");
const scopeFamilyRows = computed(() =>
  familyRows.value.filter((c) => publicScope.value || c.accountId === account.value),
);
const families = computed<ProtocolFamily[]>(() => [
  ...new Set(scopeFamilyRows.value.map((c) => c.protocolFamily)),
]);

const familySelectOptions = computed<RichSelectOption[]>(() =>
  families.value.map((f) => ({
    value: f,
    label: protocolFamilyLabel(f),
  })),
);

const familySamples = computed(() =>
  scopeFamilyRows.value.filter((c) => c.protocolFamily === family.value),
);

const sampleSelectOptions = computed<RichSelectOption[]>(() =>
  familySamples.value
    .filter((r) => r.accountId && r.refresh.state === "enabled")
    .map((r) => {
      const info = management.value?.accounts.find((v) => v.id === r.accountId);
      const display = resolveRowDisplay(r, info);
      return {
        value: r.accountId,
        label: display.primary,
        subtitle: display.secondary,
        iconName: "user",
        tag: resolveAccountMethodLabel(info),
        tagTone: authTagTone(info?.authMethod),
      };
    }),
);

const familyCatalog = computed<FamilyCatalogView | undefined>(
  () =>
    familySamples.value.find(
      (c) => c.accountId === source.value && c.refresh.state === "enabled",
    ) ??
    familySamples.value.find((c) => c.refresh.state === "enabled") ??
    familySamples.value[0],
);

const endpointCatalogs = computed<ModelCatalogView[]>(() => {
  const fc = familyCatalog.value;
  if (!fc) return [];
  const matches = catalogs.value.filter((c) => {
    const cFamily =
      c.protocolFamily ??
      modelEndpointDescriptors.find((d) => d.protocol === c.protocol)?.protocolFamily;
    return (
      c.providerId === fc.providerId &&
      c.offeringId === fc.offeringId &&
      c.accountId === fc.accountId &&
      cFamily === fc.protocolFamily
    );
  });
  const byProtocol = new Map(matches.map((c) => [c.protocol, c]));
  const ordered: ModelCatalogView[] = [];
  for (const ep of fc.endpoints) {
    const found = byProtocol.get(ep.protocol);
    if (found) ordered.push(found);
  }
  for (const c of matches) {
    if (!ordered.includes(c)) ordered.push(c);
  }
  return ordered;
});

const sampleKey = () => JSON.stringify([owner.value, offering.value, family.value]);

const breadcrumb = computed(() => {
  const offeringName = offerings.value.find((o) => o.id === offering.value)?.name;
  const parts = [
    picked.value?.name,
    offerings.value.length > 1 || (offeringName && offeringName !== picked.value?.name)
      ? offeringName
      : null,
    publicScope.value ? "全部账号（供应商默认）" : familyCatalog.value?.accountDisplayName,
    families.value.length > 1 && familyCatalog.value
      ? protocolFamilyLabel(familyCatalog.value.protocolFamily)
      : null,
  ].filter(Boolean);
  return parts.join(" / ");
});

function applyDefaults() {
  if (owner.value && !offering.value && offerings.value.length > 0) {
    offering.value = offerings.value[0]!.id;
  }
  if (owner.value && offering.value && !account.value) {
    if (!isCustomProvider.value) {
      account.value = "*";
    } else if (accountOptions.value.length > 0) {
      account.value = accountOptions.value[0]!.accountId;
    }
  }
  if (account.value && families.value.length > 0) {
    if (!family.value || !families.value.includes(family.value)) {
      family.value = families.value[0]!;
    }
  } else if (!account.value || families.value.length === 0) {
    family.value = "";
  }
  source.value = sources.get(sampleKey()) ?? "";
}
watch([offerings, accountOptions, families], applyDefaults, { immediate: true });

async function mayLeave() {
  return (await panel.value?.mayLeave()) ?? true;
}
defineExpose({ mayLeave });

async function change(kind: "owner" | "offering" | "account" | "family" | "source", value: string) {
  if (!(await mayLeave())) return;
  controlsError.value = "";
  initialModel.value = "";
  initialProtocol.value = "";
  if (kind === "owner") {
    owner.value = value;
    offering.value = "";
    account.value = "";
    family.value = "";
  }
  if (kind === "offering") {
    offering.value = value;
    account.value = "";
    family.value = "";
  }
  if (kind === "account") {
    account.value = value;
    family.value = "";
  }
  if (kind === "family") {
    family.value = value as ProtocolFamily | "";
  }
  if (kind === "source") {
    source.value = value;
    sources.set(sampleKey(), value);
  }
  applyDefaults();
}

async function enterSample(accountId: string, modelId: string, protocol?: EndpointProtocol) {
  if (!(await mayLeave())) return;
  account.value = accountId;
  initialModel.value = modelId;
  initialProtocol.value = protocol ?? "";
}

async function openSaved() {
  const sel = snapshot.value?.savedSelection?.selection;
  if (!sel) return;
  const fc = familyCatalogs.value.find(
    (c) =>
      c.accountId === sel.accountId &&
      c.providerId === sel.providerId &&
      c.endpoints.some((e) => e.protocol === sel.protocol),
  );
  if (!fc || !(await mayLeave())) return;
  owner.value = fc.providerId;
  offering.value = fc.offeringId;
  account.value = fc.accountId;
  family.value = fc.protocolFamily;
  initialModel.value = sel.modelId;
  initialProtocol.value = sel.protocol;
}

const panelKey = computed(() =>
  familyCatalog.value && snapshot.value
    ? JSON.stringify([
        snapshot.value.stamp.instanceId,
        snapshot.value.backend.contextId,
        publicScope.value ? "offering" : "account",
        familyCatalog.value.accountId,
        familyCatalog.value.protocolFamily,
      ])
    : "",
);

const refreshKey = computed(() =>
  familyCatalog.value && snapshot.value
    ? JSON.stringify([
        snapshot.value.stamp.instanceId,
        snapshot.value.backend.contextId,
        account.value,
        familyCatalog.value.accountId,
        familyCatalog.value.protocolFamily,
        familyCatalog.value.familyBindingRevision ?? "",
        familyCatalog.value.refresh.state,
      ])
    : "",
);

watch(
  refreshKey,
  async (key) => {
    const r = familyCatalog.value,
      s = snapshot.value;
    if (!key || !r?.familyBindingRevision || !s || r.refresh.state !== "enabled" || r.refreshing)
      return;
    if (r.catalog.state === "not-loaded" || (r.catalog.state === "ready" && r.catalog.stale)) {
      const result = await service.refreshCatalog({
        instanceId: s.stamp.instanceId,
        contextId: s.backend.contextId,
        accountId: r.accountId,
        protocolFamily: r.protocolFamily,
        expectedFamilyBindingRevision: r.familyBindingRevision,
      });
      if (!disposed && key === refreshKey.value) {
        if (!result.ok) controlsError.value = result.error.message;
        void reload();
      }
    }
  },
  { immediate: true },
);

async function pack(action: ChangeModelPackRequest["action"], file?: File) {
  const s = snapshot.value;
  if (!s || packAction.value !== null || !(await mayLeave())) return;
  packAction.value = action;
  controlsError.value = "";
  try {
    const r = await service.changeModelPack({
      instanceId: s.stamp.instanceId,
      contextId: s.backend.contextId,
      expectedSettingsRevision: s.settingsRevision,
      action,
      ...(file ? { pack: JSON.parse(await file.text()) } : {}),
    });
    if (!r.ok) throw Error(r.error.message);
    await reload();
  } catch (e) {
    controlsError.value = e instanceof Error ? e.message : "预置操作失败";
  } finally {
    packAction.value = null;
    if (packFile.value) packFile.value.value = "";
  }
}
</script>

<template>
  <section class="content-page model-page">
    <header class="content-header">
      <div>
        <h1>模型配置</h1>
      </div>
      <div class="header-actions">
        <button v-if="snapshot?.savedSelection" class="outline-action" @click="openSaved">
          打开当前测试模型
        </button>
        <button class="outline-action" @click="emit('providers')">管理供应商</button>
      </div>
    </header>

    <p v-if="loadError || controlsError" role="alert" class="form-message">
      {{ loadError || controlsError }}
      <button
        class="outline-action"
        @click="
          controlsError = '';
          reload();
          directories();
        "
      >
        重新读取
      </button>
    </p>

    <section class="graph-card scope-card">
      <div class="scope-picker">
        <RichSelect
          label="供应商"
          :model-value="owner"
          :options="providerSelectOptions"
          placeholder="选择供应商"
          search-placeholder="搜索供应商"
          empty-text="没有匹配的供应商"
          searchable
          @select="change('owner', $event)"
        />

        <RichSelect
          v-if="picked && offerings.length > 1"
          label="接入点"
          :model-value="offering"
          :options="offeringSelectOptions"
          placeholder="选择接入点"
          @select="change('offering', $event)"
        />

        <RichSelect
          label="账号"
          :model-value="account"
          :options="accountSelectOptions"
          :disabled="!picked || !offering"
          :disabled-placeholder="!picked ? '请先选择供应商' : '请先选择接入点'"
          placeholder="选择账号"
          empty-text="当前接入点暂无可用账号"
          @select="change('account', $event)"
        />

        <RichSelect
          v-if="account && families.length > 1"
          label="协议族"
          :model-value="family"
          :options="familySelectOptions"
          placeholder="选择协议族"
          empty-text="暂无可用协议族"
          @select="change('family', $event)"
        />
      </div>

      <div v-if="publicScope && pickedOffering?.hasModelRouting !== false" class="scope-notice">
        <span class="scope-notice-copy">
          <AppIcon name="info" :size="15" />
          此配置应用于本接入点的所有账号，账号覆盖优先。
        </span>
        <div v-if="family" class="scope-sample-picker">
          <span>目录取样账号</span>
          <RichSelect
            size="sm"
            aria-label="目录取样账号"
            :model-value="familyCatalog?.accountId ?? ''"
            :options="sampleSelectOptions"
            :disabled="!sampleSelectOptions.length"
            disabled-placeholder="暂无可用账号"
            placeholder="选择取样账号"
            @select="change('source', $event)"
          />
        </div>
      </div>
    </section>

    <CatalogPanel
      v-if="snapshot && familyCatalog"
      ref="panel"
      :key="panelKey"
      :snapshot="snapshot"
      :family-catalog="familyCatalog"
      :endpoint-catalogs="endpointCatalogs"
      :scope="publicScope ? 'offering' : 'account'"
      :breadcrumb="breadcrumb"
      :initial-model="initialModel"
      :initial-protocol="initialProtocol"
      @reload="reload"
      @chat="emit('chat')"
      @pick-account="enterSample"
    />

    <div v-else class="scope-empty-state">
      <p v-if="!picked">选择供应商和账号后查看模型</p>
      <p v-else-if="!offering">选择接入点后查看模型</p>
      <p v-else-if="pickedOffering && !pickedOffering.hasModelRouting">
        该接入点当前仅支持订阅用量监控，暂未开放模型目录与推理。
      </p>
      <p v-else-if="snapshot && !familyRows.length && isCustomProvider">
        当前接入点尚未绑定账号，请前往供应商页添加账号。
      </p>
      <p v-else-if="!account">选择账号后查看模型</p>
      <p v-else>暂无可用模型连接。</p>
    </div>

    <CollapsiblePanel
      v-if="snapshot"
      class="pack-bar"
      variant="subtle"
      title="预置模型数据"
      :summary="'当前修订 ' + snapshot.pack.active"
    >
      <div class="graph-actions pack-bar-body">
        <input
          ref="packFile"
          type="file"
          accept=".json,application/json"
          class="file-picker"
          aria-label="本地预置包"
          @change="
            ($event.target as HTMLInputElement).files?.[0] &&
            pack('import', ($event.target as HTMLInputElement).files![0])
          "
        />
        <ActionButton
          variant="outline"
          :loading="packAction === 'import'"
          loading-label="导入中…"
          :disabled="packAction !== null"
          @click="packFile?.click()"
        >
          导入本地包
        </ActionButton>
        <ActionButton
          variant="outline"
          :loading="packAction === 'update'"
          loading-label="检查更新中…"
          :disabled="packAction !== null || !snapshot.pack.updateConfigured"
          :title="snapshot.pack.updateConfigured ? '' : '尚未配置更新源'"
          @click="pack('update')"
        >
          检查并启用更新
        </ActionButton>
        <ActionButton
          variant="outline"
          :loading="packAction === 'rollback'"
          loading-label="回滚中…"
          :disabled="packAction !== null || !snapshot.pack.previous"
          @click="pack('rollback')"
        >
          回滚{{ snapshot.pack.previous ? "至 " + snapshot.pack.previous : "" }}
        </ActionButton>
      </div>
    </CollapsiblePanel>
  </section>
</template>
