<script setup lang="ts">
import { computed, inject, ref, shallowRef, watch } from "vue";
import {
  ActionButton,
  AppIcon,
  CollapsiblePanel,
  ConfigField,
  ModalityIcons,
  ModelTypeIcon,
  ProviderMark,
  RichSelect,
  getModelTypeMeta,
  resolveModelIconMeta,
  type IconAssetMeta,
  type RichSelectOption,
} from "@astra-conductor/shared-ui";
import {
  modelEndpointDescriptors,
  modelTypeDescriptor,
  type EndpointProtocol,
  type ModelCatalogSourceKind,
  type ModelType,
  type ProtocolFamily,
} from "@astra-conductor/contract/common";
import type {
  AccountCatalogSummary,
  GraphModelSnapshot,
  ModelDetailView,
  ModelEntryView,
  ModelListItem,
  ModelListPage,
  ModelListStatusFilter,
} from "@astra-conductor/contract/graph-agent";
import { graphServiceKey } from "../../services/graph-agent-service";
import {
  catalogSourceLabel,
  modalityLabels,
  presenceLabels,
  stripErrorPrefix,
  typeLabels,
} from "./catalog-labels";
import CatalogEvidence from "./CatalogEvidence.vue";
import ModelFactsPanel from "./ModelFactsPanel.vue";

const props = defineProps<{
  snapshot: GraphModelSnapshot;
  accountCatalog: AccountCatalogSummary;
  family: ProtocolFamily | "all";
  scope: "account" | "offering";
  breadcrumb?: string;
  providerIcon?: IconAssetMeta;
  providerName?: string;
}>();

const emit = defineEmits<{ reload: [] }>();

const service = inject(graphServiceKey)!;

const status = ref<ModelListStatusFilter>("all");
const search = ref("");
const protocolFilter = ref<EndpointProtocol | "">("");
const typeFilter = ref<ModelType | "">("");
const page = ref(1);
const pageSize = ref(200);

const listPage = shallowRef<ModelListPage | null>(null);
const listLoading = ref(false);
const listError = ref("");

const selectedModelId = ref("");
const detail = shallowRef<ModelDetailView | null>(null);
const detailLoading = ref(false);
const detailError = ref("");

const candidateEntry = shallowRef<ModelEntryView>();
const candidateType = ref<ModelType>();
const switching = ref(false);

const sourceDetailsOpen = ref(false);
const refreshBusy = ref(false);
const retryingSource = ref<ModelCatalogSourceKind | null>(null);
const manualBusy = ref(false);
const error = ref("");
const editor = ref<InstanceType<typeof ModelFactsPanel>>();

const listedEndpoints = computed(() =>
  props.accountCatalog.endpoints.filter(ep => !ep.hidden),
);
const frozen = computed(
  () => props.scope === "offering" && props.accountCatalog.refresh.state !== "enabled",
);

const sources = computed(() => listPage.value?.sources ?? props.accountCatalog.sources);
const failedSources = computed(() => sources.value.filter(s => s.state === "error"));
const readySources = computed(() => sources.value.filter(s => s.state === "ready"));

const sourcePillText = computed(() => {
  if (refreshBusy.value || props.accountCatalog.refreshing) return "刷新中…";
  if (failedSources.value.length > 0) return `部分失败 (${failedSources.value.length})`;
  if (props.accountCatalog.discoveryMode === "manual-only") return "手工模式";
  if (props.accountCatalog.discoveryMode === "static") {
    return readySources.value.length > 0 ? "内置清单已就绪" : "内置清单未加载";
  }
  if (sources.value.length > 0 && readySources.value.length === sources.value.length) {
    return `${readySources.value.length}/${sources.value.length} 目录源`;
  }
  if (readySources.value.length > 0) {
    return `${readySources.value.length}/${sources.value.length} 已就绪`;
  }
  return "未加载";
});

const sourcePillTone = computed(() => {
  if (failedSources.value.length > 0) return "is-warning";
  if (sources.value.length > 0 && readySources.value.length === sources.value.length) {
    return "is-ready";
  }
  return "is-neutral";
});

const endpointFilterOptions = computed<RichSelectOption[]>(() => [
  { value: "", label: "全部端点" },
  ...listedEndpoints.value
    .filter(ep => props.family === "all" || ep.protocolFamily === props.family)
    .map(ep => ({
      value: ep.protocol,
      label: ep.label,
    })),
]);

const mediaTypeOptions: RichSelectOption[] = Object.entries(typeLabels).map(
  ([value, label]) => ({
    value,
    label,
    iconName: getModelTypeMeta(value)?.icon,
  }),
);

const typeOptions = computed<RichSelectOption[]>(() =>
  mediaTypeOptions.map(o => ({
    ...o,
    disabled: !listedEndpoints.value.some(ep => ep.modelType === o.value),
  })),
);

const activeFilterCount = computed(
  () => [protocolFilter.value, typeFilter.value].filter(Boolean).length,
);

function clearFilters() {
  status.value = "all";
  protocolFilter.value = "";
  typeFilter.value = "";
}

const statusOptions = computed<
  Array<{ id: ModelListStatusFilter; label: string; count?: number }>
>(() => {
  const counts = listPage.value?.counts;
  return [
    { id: "all", label: "全部", count: counts?.all },
    { id: "executable", label: "可调用", count: counts?.executable },
    { id: "configured", label: "已配置", count: counts?.configured },
    { id: "anomaly", label: "异常", count: counts?.anomaly },
    { id: "unadapted", label: "未适配", count: counts?.unadapted },
  ];
});

const pageSizeOptions: RichSelectOption[] = [
  { value: "50", label: "50 条/页" },
  { value: "100", label: "100 条/页" },
  { value: "200", label: "200 条/页" },
  { value: "500", label: "500 条/页" },
];

const items = computed<ModelListItem[]>(() => listPage.value?.items ?? []);
const totalCount = computed(() => listPage.value?.total ?? 0);
const totalPages = computed(() =>
  Math.max(1, Math.ceil(totalCount.value / pageSize.value)),
);
const rangeStart = computed(() =>
  totalCount.value === 0 ? 0 : (page.value - 1) * pageSize.value + 1,
);
const rangeEnd = computed(() => Math.min(totalCount.value, page.value * pageSize.value));

let listSeq = 0;
async function fetchList() {
  const acc = props.accountCatalog;
  if (!acc.accountId && props.scope === "account") {
    listPage.value = null;
    return;
  }
  const seq = ++listSeq;
  listLoading.value = true;
  listError.value = "";
  try {
    const res = await service.listModels({
      providerId: acc.providerId,
      offeringId: acc.offeringId,
      accountId: acc.accountId,
      scope: props.scope,
      ...(props.family !== "all" ? { protocolFamily: props.family } : {}),
      ...(protocolFilter.value ? { protocol: protocolFilter.value } : {}),
      ...(status.value !== "all" ? { status: status.value } : {}),
      ...(typeFilter.value ? { modelType: typeFilter.value } : {}),
      ...(search.value ? { search: search.value } : {}),
      page: page.value,
      pageSize: pageSize.value,
    });
    if (seq !== listSeq) return;
    if (!res.ok) {
      listError.value = stripErrorPrefix(res.error.message);
      return;
    }
    listPage.value = res.value;
    if (page.value > 1 && res.value.items.length === 0 && res.value.total > 0) {
      page.value = Math.max(1, Math.ceil(res.value.total / res.value.pageSize));
    }
  } catch (e) {
    if (seq === listSeq) {
      listError.value = stripErrorPrefix(
        e instanceof Error ? e.message : "读取模型列表失败",
      );
    }
  } finally {
    if (seq === listSeq) listLoading.value = false;
  }
}

let detailSeq = 0;
async function fetchDetail(modelId: string) {
  if (!modelId) {
    detail.value = null;
    detailError.value = "";
    return;
  }
  const acc = props.accountCatalog;
  const seq = ++detailSeq;
  detailLoading.value = true;
  detailError.value = "";
  try {
    const res = await service.readModelDetail({
      providerId: acc.providerId,
      offeringId: acc.offeringId,
      accountId: acc.accountId,
      scope: props.scope,
      modelId,
    });
    if (seq !== detailSeq) return;
    if (!res.ok) {
      detailError.value = stripErrorPrefix(res.error.message);
      return;
    }
    detail.value = res.value;
  } catch (e) {
    if (seq === detailSeq) {
      detailError.value = stripErrorPrefix(
        e instanceof Error ? e.message : "读取模型详情失败",
      );
    }
  } finally {
    if (seq === detailSeq) detailLoading.value = false;
  }
}

watch(
  [
    () => props.accountCatalog.accountId,
    () => props.accountCatalog.providerId,
    () => props.accountCatalog.offeringId,
    () => props.scope,
    () => props.family,
    status,
    protocolFilter,
    typeFilter,
    search,
    pageSize,
  ],
  () => {
    page.value = 1;
    void fetchList();
  },
  { immediate: true },
);

watch(page, () => {
  void fetchList();
});

watch(
  () => [props.snapshot.stamp.revision, props.snapshot.settingsRevision],
  () => {
    void fetchList();
    if (selectedModelId.value && !editor.value?.dirty) {
      void fetchDetail(selectedModelId.value);
    }
  },
);

async function mayLeave() {
  return (await editor.value?.mayLeave()) ?? true;
}
defineExpose({ mayLeave });

async function choose(modelId: string) {
  if (modelId === selectedModelId.value) return;
  if (!(await mayLeave())) return;
  candidateEntry.value = undefined;
  candidateType.value = undefined;
  selectedModelId.value = modelId;
  await fetchDetail(modelId);
}

function cancelType() {
  candidateEntry.value = undefined;
  candidateType.value = undefined;
}

async function chooseType(type: ModelType) {
  const current = detail.value;
  if (!current || switching.value || !((await editor.value?.maySwitchType()) ?? true))
    return;
  if (
    current.modelType === type &&
    current.typeSource !== "unverified" &&
    !current.catalogAnomaly &&
    current.sharedEntry
  ) {
    candidateEntry.value = undefined;
    candidateType.value = undefined;
    return;
  }
  const targetEp = listedEndpoints.value.find(ep => ep.modelType === type);
  switching.value = true;
  error.value = "";
  const snap = props.snapshot;
  try {
    const result = await service.previewModelDraft({
      instanceId: snap.stamp.instanceId,
      contextId: snap.backend.contextId,
      scope: props.scope,
      expectedSettingsRevision: snap.settingsRevision,
      selection: {
        accountId: props.accountCatalog.accountId,
        providerId: props.accountCatalog.providerId,
        ...(targetEp ? { protocol: targetEp.protocol } : {}),
        modelId: current.modelId,
      },
      modelType: type,
      changes: [],
      parameterChanges: [],
      priceChanges: [],
    });
    if (
      selectedModelId.value !== current.modelId ||
      snap.settingsRevision !== props.snapshot.settingsRevision
    ) {
      return;
    }
    if (!result.ok) {
      error.value = stripErrorPrefix(result.error.message);
      return;
    }
    candidateEntry.value = {
      ...result.value,
      displayName: current.displayName,
      typeSource: current.typeSource,
      typeSourceLabel: current.typeSourceLabel,
    };
    candidateType.value = type;
  } catch (e) {
    error.value = stripErrorPrefix(e instanceof Error ? e.message : "无法切换模型类型");
  } finally {
    switching.value = false;
  }
}

async function refreshDirectory(source?: ModelCatalogSourceKind) {
  if (
    refreshBusy.value ||
    retryingSource.value !== null ||
    props.accountCatalog.refreshing ||
    !props.accountCatalog.accountId ||
    props.accountCatalog.refresh.state !== "enabled"
  ) {
    return;
  }
  if (source) retryingSource.value = source;
  else refreshBusy.value = true;
  error.value = "";
  const s = props.snapshot;
  try {
    const result = await service.refreshCatalog({
      instanceId: s.stamp.instanceId,
      contextId: s.backend.contextId,
      accountId: props.accountCatalog.accountId,
      ...(source ? { source } : {}),
    });
    if (!result.ok) {
      error.value = stripErrorPrefix(result.error.message);
    }
    emit("reload");
    await fetchList();
    if (selectedModelId.value && !editor.value?.dirty) {
      await fetchDetail(selectedModelId.value);
    }
  } catch (e) {
    error.value = stripErrorPrefix(e instanceof Error ? e.message : "刷新目录失败");
  } finally {
    refreshBusy.value = false;
    retryingSource.value = null;
  }
}

// ── 手工登记模型 ────────────────────────────────────────────────────────────
const mediaType = ref<ModelType>(
  props.accountCatalog.endpoints.find(ep => !ep.hidden)?.modelType ?? "text-llm",
);
const manualProtocols = ref<EndpointProtocol[]>([]);
const manualId = ref("");
const manualName = ref("");

const registerEndpointOptions = computed<RichSelectOption[]>(() =>
  listedEndpoints.value
    .filter(ep => ep.modelType === mediaType.value)
    .map(ep => ({
      value: ep.protocol,
      label: ep.label,
    })),
);

watch(
  registerEndpointOptions,
  options => {
    const valid = options.map(o => o.value as EndpointProtocol);
    if (
      !manualProtocols.value.length ||
      manualProtocols.value.some(p => !valid.includes(p))
    ) {
      manualProtocols.value = valid.slice(0, 1);
    }
  },
  { immediate: true },
);

const manualDescriptor = computed(() => modelTypeDescriptor(mediaType.value));
const canRegister = computed(
  () =>
    props.scope === "account" &&
    props.accountCatalog.register.state === "enabled" &&
    listedEndpoints.value.length > 0,
);

async function mutateManual(action: "upsert" | "remove") {
  if (manualBusy.value || !props.accountCatalog.accountId || !(await mayLeave())) return;
  const targetModelId =
    action === "upsert" ? manualId.value.trim() : selectedModelId.value;
  if (!targetModelId) return;
  if (action === "upsert" && !manualProtocols.value.length) return;
  manualBusy.value = true;
  error.value = "";
  const s = props.snapshot;
  const firstProtocol = manualProtocols.value[0];
  const firstDesc = firstProtocol
    ? modelEndpointDescriptors.find(d => d.protocol === firstProtocol)
    : undefined;
  try {
    const r = await service.editManualModel({
      instanceId: s.stamp.instanceId,
      contextId: s.backend.contextId,
      expectedSettingsRevision: s.settingsRevision,
      ...(action === "upsert"
        ? {
            endpointSelection: {
              endpoints: manualProtocols.value,
            },
          }
        : {}),
      selection: {
        providerId: props.accountCatalog.providerId,
        accountId: props.accountCatalog.accountId,
        modelId: targetModelId,
        ...(action === "upsert" && firstProtocol ? { protocol: firstProtocol } : {}),
      },
      change:
        action === "upsert"
          ? {
              operation: "upsert",
              displayName: manualName.value.trim() || targetModelId,
              modelType: mediaType.value,
              modelOperation: firstDesc?.operation ?? manualDescriptor.value.operation,
              ioProfile: firstDesc?.ioProfile,
            }
          : { operation: "remove" },
    });
    if (!r.ok) throw Error(r.error.message);
    if (action === "upsert") {
      candidateEntry.value = undefined;
      candidateType.value = undefined;
      selectedModelId.value = targetModelId;
      manualId.value = "";
      manualName.value = "";
      emit("reload");
      await fetchList();
      await fetchDetail(targetModelId);
    } else {
      candidateEntry.value = undefined;
      candidateType.value = undefined;
      emit("reload");
      await fetchList();
      await fetchDetail(targetModelId);
    }
  } catch (e) {
    error.value = stripErrorPrefix(e instanceof Error ? e.message : "操作失败");
  } finally {
    manualBusy.value = false;
  }
}

function itemTypeLabel(item: Pick<ModelListItem, "modelType">) {
  return item.modelType ? (typeLabels[item.modelType] ?? item.modelType) : "待核实";
}

function itemEndpointMeta(item: ModelListItem): string {
  if (item.effectiveEndpointCount === 0 && item.unadaptedProtocolCount > 0) {
    return `协议尚未适配（${item.unadaptedProtocolCount} 种）`;
  }
  const parts: string[] = [];
  if (item.effectiveEndpointCount > 0) {
    parts.push(`${item.effectiveEndpointCount} 个端点`);
  } else if (item.modelType) {
    parts.push("无可用端点");
  }
  if (item.unadaptedProtocolCount > 0) {
    parts.push(`${item.unadaptedProtocolCount} 种协议未适配`);
  }
  return parts.join(" · ");
}

function detailModalities(d: ModelDetailView) {
  if (!d.modelType)
    return { inputs: [] as string[], outputs: [] as string[], unknown: true };
  const desc = modelTypeDescriptor(d.modelType);
  const summaryInputs = d.summaryFields.inputModalities?.value;
  const summaryOutputs = d.summaryFields.outputModalities?.value;
  const inputs =
    Array.isArray(summaryInputs) && summaryInputs.length
      ? summaryInputs
      : [desc.primaryInput];
  const outputs =
    Array.isArray(summaryOutputs) && summaryOutputs.length
      ? summaryOutputs
      : [desc.primaryOutput];
  return {
    inputs,
    outputs,
    primaryInput: inputs[0],
    primaryOutput: outputs[0],
    unknown: false,
  };
}

const unadaptedCountInDetail = computed(
  () =>
    new Set(
      (detail.value?.endpointDeclarations ?? [])
        .filter(d => d.adaptation === "unadapted")
        .map(d => d.key),
    ).size,
);

const activeEntryForEditor = computed(
  () => candidateEntry.value ?? detail.value?.sharedEntry,
);

async function handleSaved() {
  candidateEntry.value = undefined;
  candidateType.value = undefined;
  emit("reload");
  await fetchList();
  if (selectedModelId.value) {
    await fetchDetail(selectedModelId.value);
  }
}
</script>

<template>
  <div class="catalog-layout">
    <section class="graph-card catalog-browser">
      <div class="graph-card-header">
        <div class="catalog-title-row">
          <h2>模型</h2>
          <span class="count-pill">{{ totalCount }}</span>
        </div>
        <div class="catalog-header-actions">
          <button
            type="button"
            class="source-health-pill"
            :class="sourcePillTone"
            :aria-expanded="sourceDetailsOpen"
            @click="sourceDetailsOpen = !sourceDetailsOpen">
            <i aria-hidden="true" />
            <span>{{ sourcePillText }}</span>
          </button>
          <button
            class="icon-action-btn"
            aria-label="刷新目录"
            :aria-busy="refreshBusy || accountCatalog.refreshing ? 'true' : undefined"
            :title="refreshBusy || accountCatalog.refreshing ? '读取中…' : '刷新目录'"
            :disabled="
              refreshBusy ||
              retryingSource !== null ||
              accountCatalog.refreshing ||
              accountCatalog.refresh.state !== 'enabled'
            "
            @click="refreshDirectory()">
            <AppIcon
              name="refresh"
              :size="14"
              :class="{ 'is-spinning': refreshBusy || accountCatalog.refreshing }" />
          </button>
        </div>
      </div>

      <div
        v-if="sourceDetailsOpen"
        class="source-status-popover"
        role="region"
        aria-label="目录源明细">
        <div class="source-status-meta">
          <span>{{ accountCatalog.accountDisplayName || "无可用取样账号" }}</span>
          <span v-if="accountCatalog.catalog.state === 'ready'">
            {{ accountCatalog.catalog.stale ? "上次成功" : "更新于" }}
            {{ new Date(accountCatalog.catalog.fetchedAt).toLocaleString() }}
          </span>
        </div>
        <ul v-if="sources.length" class="source-detail-list">
          <li v-for="s in sources" :key="s.source" class="source-detail-row">
            <div class="source-detail-info">
              <strong>{{ catalogSourceLabel(s.source) }}</strong>
              <small v-if="s.state === 'ready'">已就绪 · {{ s.modelCount }} 个模型</small>
              <small v-else-if="s.state === 'error'" class="is-error">
                失败 · {{ stripErrorPrefix(s.error?.message ?? "无法读取") }}
              </small>
              <small v-else>未加载</small>
            </div>
            <button
              v-if="accountCatalog.refresh.state === 'enabled'"
              type="button"
              class="link-action"
              :disabled="
                refreshBusy || retryingSource !== null || accountCatalog.refreshing
              "
              @click="refreshDirectory(s.source)">
              {{ retryingSource === s.source ? "刷新中…" : "刷新" }}
            </button>
          </li>
        </ul>
        <p v-else class="setting-hint">当前模式不使用远端模型目录接口。</p>
      </div>

      <div
        v-if="failedSources.length"
        class="catalog-warning source-error-bar"
        role="alert">
        <div v-for="s in failedSources" :key="s.source" class="source-error-row">
          <span>
            <strong>{{ catalogSourceLabel(s.source) }}</strong
            >：{{ stripErrorPrefix(s.error?.message ?? "目录拉取失败") }}
          </span>
          <button
            v-if="accountCatalog.refresh.state === 'enabled'"
            type="button"
            class="link-action"
            :disabled="
              refreshBusy || retryingSource !== null || accountCatalog.refreshing
            "
            @click="refreshDirectory(s.source)">
            {{ retryingSource === s.source ? "重试中…" : "重试" }}
          </button>
        </div>
      </div>

      <p
        v-else-if="accountCatalog.catalog.state === 'unavailable' || frozen"
        class="catalog-warning">
        {{
          accountCatalog.catalog.state === "unavailable"
            ? stripErrorPrefix(accountCatalog.catalog.reason)
            : "暂无取样账号，供应商默认只读。"
        }}
      </p>

      <div class="catalog-search-box">
        <AppIcon name="search" :size="15" class="catalog-search-icon" />
        <input
          v-model.trim="search"
          type="search"
          aria-label="搜索模型"
          placeholder="搜索模型或上游 ID" />
      </div>

      <div class="endpoint-switcher status-pill-bar" role="group" aria-label="模型状态">
        <button
          v-for="opt in statusOptions"
          :key="opt.id"
          type="button"
          class="status-filter"
          :aria-pressed="status === opt.id"
          @click="status = opt.id">
          {{ opt.label }}
          <span v-if="opt.count !== undefined && opt.id !== 'all'" class="status-count">
            {{ opt.count }}
          </span>
        </button>
      </div>

      <CollapsiblePanel class="catalog-filters" variant="subtle">
        <template #title>
          <span class="inline-icon">
            <AppIcon name="filter" :size="14" />
            筛选目录
            <span v-if="activeFilterCount" class="count-pill is-brand">{{
              activeFilterCount
            }}</span>
          </span>
        </template>
        <template v-if="activeFilterCount" #actions>
          <button type="button" class="link-action" @click.stop="clearFilters">
            清除
          </button>
        </template>
        <div class="catalog-filter-body">
          <div class="filter-grid">
            <RichSelect
              v-if="endpointFilterOptions.length > 2"
              :model-value="protocolFilter"
              size="sm"
              label="适用端点"
              :options="endpointFilterOptions"
              @select="protocolFilter = $event as EndpointProtocol | ''" />
            <RichSelect
              :model-value="typeFilter"
              size="sm"
              label="模型类型"
              :options="[{ value: '', label: '全部' }, ...mediaTypeOptions]"
              @select="typeFilter = $event as ModelType | ''" />
          </div>
        </div>
      </CollapsiblePanel>

      <p v-if="listError" class="form-message" role="alert">{{ listError }}</p>

      <ul v-if="items.length" class="catalog-list">
        <li v-for="item in items" :key="item.modelId">
          <button
            :aria-pressed="item.modelId === selectedModelId"
            @click="choose(item.modelId)">
            <span class="catalog-item-head">
              <ProviderMark
                :name="item.family || providerName || accountCatalog.providerId"
                :icon="resolveModelIconMeta(item, providerIcon)"
                size="sm" />
              <strong>{{ item.displayName }}</strong>
              <ModelTypeIcon :model-types="item.modelType ? [item.modelType] : []" />
              <span class="catalog-item-badges">
                <span v-if="item.catalogAnomaly" class="mini-badge is-warning">异常</span>
                <span v-if="item.configured" class="mini-badge">已配置</span>
              </span>
            </span>
            <small v-if="item.displayName !== item.modelId">{{ item.modelId }}</small>
            <span class="catalog-item-meta">
              {{ itemTypeLabel(item) }} ·
              {{ presenceLabels[item.presence] ?? item.presence }}
              <template v-if="itemEndpointMeta(item)">
                · {{ itemEndpointMeta(item) }}</template
              >
            </span>
          </button>
        </li>
      </ul>
      <div v-else class="catalog-empty">
        <p>
          {{
            listLoading || accountCatalog.refreshing
              ? "正在读取目录…"
              : (listPage?.counts.all ?? 0) > 0
                ? "没有匹配的模型。"
                : "当前账号尚无模型。"
          }}
        </p>
        <button
          v-if="activeFilterCount || search || status !== 'all'"
          type="button"
          class="link-action"
          @click="
            search = '';
            clearFilters();
          ">
          清除筛选条件
        </button>
      </div>

      <div v-if="totalCount > 0" class="catalog-pagination">
        <span class="pagination-range">
          第 {{ rangeStart }}–{{ rangeEnd }} / 共 {{ totalCount }} 条
        </span>
        <div class="pagination-controls">
          <RichSelect
            size="sm"
            aria-label="每页条数"
            :model-value="String(pageSize)"
            :options="pageSizeOptions"
            @select="pageSize = Number($event) || 200" />
          <template v-if="totalPages > 1">
            <button
              type="button"
              class="outline-action compact-btn"
              :disabled="page <= 1 || listLoading"
              @click="page--">
              上一页
            </button>
            <span class="pagination-page">{{ page }} / {{ totalPages }}</span>
            <button
              type="button"
              class="outline-action compact-btn"
              :disabled="page >= totalPages || listLoading"
              @click="page++">
              下一页
            </button>
          </template>
        </div>
      </div>

      <CollapsiblePanel v-if="canRegister" class="manual-register" variant="subtle">
        <template #title>
          <span class="inline-icon"><AppIcon name="plus" :size="14" /> 手工登记模型</span>
        </template>
        <form class="manual-register-form" @submit.prevent="mutateManual('upsert')">
          <RichSelect
            required
            :model-value="mediaType"
            size="sm"
            label="模型类型"
            :options="typeOptions"
            @select="mediaType = $event as ModelType" />
          <ModalityIcons
            :inputs="[manualDescriptor.primaryInput]"
            :outputs="[manualDescriptor.primaryOutput]"
            size="sm" />
          <label class="graph-field">
            <span
              >上游模型 ID<span class="required-mark" aria-hidden="true"> *</span></span
            >
            <input v-model.trim="manualId" required placeholder="例如：gpt-4.1-mini" />
          </label>
          <label class="graph-field">
            显示名称
            <input v-model.trim="manualName" placeholder="留空默认使用模型 ID" />
          </label>
          <CollapsiblePanel
            title="支持的协议端点"
            variant="subtle"
            :summary="`已选 ${manualProtocols.length} 项`"
            default-open>
            <fieldset class="endpoint-choices" aria-label="支持的协议端点">
              <label v-for="ep in registerEndpointOptions" :key="ep.value">
                <input v-model="manualProtocols" type="checkbox" :value="ep.value" />
                {{ ep.label }}
              </label>
              <span v-if="!manualProtocols.length" role="alert"
                >至少选择一个协议端点</span
              >
            </fieldset>
          </CollapsiblePanel>
          <ActionButton
            type="submit"
            variant="primary"
            size="sm"
            :loading="manualBusy"
            loading-label="登记中…"
            :disabled="manualBusy || !manualId || !manualProtocols.length">
            登记模型
          </ActionButton>
        </form>
      </CollapsiblePanel>

      <p v-if="error" class="form-message" role="alert">{{ error }}</p>
    </section>

    <ModelFactsPanel
      v-if="detail && activeEntryForEditor"
      ref="editor"
      :key="detail.modelId"
      :snapshot="snapshot"
      :account-catalog="accountCatalog"
      :detail="detail"
      :scope="scope"
      :breadcrumb="breadcrumb"
      :provider-icon="providerIcon"
      :provider-name="providerName"
      :type-options="mediaTypeOptions"
      :type-draft="Boolean(candidateEntry)"
      :candidate-entry="candidateEntry"
      :switching="switching"
      :readonly="frozen"
      :removable="
        !candidateEntry && detail.presence.includes('manual') && scope === 'account'
      "
      :remove-busy="manualBusy"
      @select-type="chooseType"
      @cancel-type="cancelType"
      @saved="handleSaved"
      @reload="emit('reload')"
      @remove-manual="mutateManual('remove')" />

    <section v-else-if="detail" class="graph-card graph-editor">
      <header class="editor-header">
        <div class="editor-header-copy">
          <p v-if="breadcrumb" class="editor-breadcrumb">{{ breadcrumb }}</p>
          <div class="editor-title-row">
            <ProviderMark
              :name="detail.family || providerName || accountCatalog.providerId"
              :icon="resolveModelIconMeta(detail, providerIcon)"
              size="sm" />
            <h2>{{ detail.displayName }}</h2>
          </div>
          <div class="editor-subtitle-row">
            <code v-if="detail.displayName !== detail.modelId" class="model-id-code">{{
              detail.modelId
            }}</code>
            <span class="subtle-tag">{{ itemTypeLabel(detail) }}</span>
            <span class="subtle-tag">{{ detail.typeSourceLabel }}</span>
            <ModalityIcons
              :inputs="detailModalities(detail).inputs"
              :outputs="detailModalities(detail).outputs"
              :primary-input="detailModalities(detail).primaryInput"
              :primary-output="detailModalities(detail).primaryOutput"
              :unknown="detailModalities(detail).unknown" />
          </div>
        </div>
      </header>

      <div
        v-if="detail.catalogAnomaly"
        class="catalog-warning anomaly-banner"
        role="alert">
        <strong>目录模型类型冲突：</strong>
        多个目录源对当前模型返回了不同的类型（{{
          detail.catalogAnomaly.conflicts
            .map(
              c =>
                `${catalogSourceLabel(c.source)}：${typeLabels[c.modelType] ?? c.modelType}`,
            )
            .join("；")
        }}）。请手动确认唯一的模型类型并重新选择支持的协议端点。
      </div>

      <ConfigField
        v-if="!unadaptedCountInDetail || detail.modelType || listedEndpoints.length"
        class="editor-type"
        required
        label="模型类型"
        :source="detail.typeSourceLabel"
        :tone="
          detail.typeSource === 'preset' || detail.typeSource === 'series'
            ? 'preset'
            : 'neutral'
        ">
        <RichSelect
          required
          :model-value="detail.modelType ?? ''"
          :options="mediaTypeOptions"
          placeholder="选择模型类型"
          :disabled="frozen || switching"
          @select="chooseType($event as ModelType)" />
      </ConfigField>

      <div v-if="detail.modelType" class="editor-two-col">
        <ConfigField label="主输入" source="类型默认" tone="neutral" disabled>
          <input
            disabled
            :value="
              detailModalities(detail)
                .inputs.map(v => modalityLabels[v] ?? v)
                .join('、')
            " />
        </ConfigField>
        <ConfigField label="主输出" source="类型固定" tone="neutral" disabled>
          <input
            disabled
            :value="
              detailModalities(detail)
                .outputs.map(v => modalityLabels[v] ?? v)
                .join('、')
            " />
        </ConfigField>
      </div>

      <p class="editor-unmatched-note">
        <template v-if="unadaptedCountInDetail">协议尚未适配。</template
        >该接入点未配置对应端点。此型号保留在目录中，当前不能调用。
      </p>

      <CatalogEvidence :detail="detail" mode="all" />
    </section>

    <div v-else-if="detailLoading" class="graph-card editor-empty-state">
      <p>正在读取模型详情…</p>
    </div>

    <div v-else-if="detailError" class="graph-card editor-empty-state">
      <p role="alert">{{ detailError }}</p>
      <button type="button" class="outline-action" @click="fetchDetail(selectedModelId)">
        重试
      </button>
    </div>

    <div v-else class="graph-card editor-empty-state">
      <AppIcon name="models" :size="28" class="empty-icon" />
      <p>从左侧选择一个模型查看和编辑配置</p>
      <small v-if="scope === 'account'"
        >找不到想要的模型？可在左侧底部「手工登记模型」。</small
      >
    </div>
  </div>
</template>
