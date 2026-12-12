<script setup lang="ts">
import { computed, inject, ref, watch } from "vue";
import {
  ActionButton,
  AppIcon,
  CollapsiblePanel,
  ModalityIcons,
  ModelTypeIcon,
  getModalityMeta,
  getModelTypeMeta,
  ConfigField,
  RichSelect,
  type RichSelectOption,
} from "@astra-conductor/shared-ui";
import {
  modelEndpointDescriptors,
  modelTypeDescriptor,
  type EndpointProtocol,
  type ModelType,
} from "@astra-conductor/contract/common";
import type {
  CatalogQuote,
  FamilyCatalogView,
  FamilyModelItem,
  GraphModelSnapshot,
  ModelCatalogView,
  ModelEntryView,
} from "@astra-conductor/contract/graph-agent";
import { graphServiceKey } from "../services/graph-agent-service";
import {
  accessFilterLabels,
  capabilityFilterLabels,
  endpointLabel,
  evidenceFilterLabels,
  modalityLabels,
  presenceLabels,
  protocolFamilyLabel,
  typeLabels,
} from "./catalog-labels";
import { compareAmount } from "./amounts";
import ModelFactsPanel, { type ModelEndpointTab } from "./ModelFactsPanel.vue";

const props = defineProps<{
  snapshot: GraphModelSnapshot;
  familyCatalog: FamilyCatalogView;
  endpointCatalogs: ModelCatalogView[];
  scope: "account" | "offering";
  breadcrumb?: string;
  initialModel?: string;
  initialProtocol?: EndpointProtocol | "";
}>();
const emit = defineEmits<{
  reload: [];
  chat: [];
  pickAccount: [id: string, modelId: string, protocol: EndpointProtocol];
}>();
const service = inject(graphServiceKey)!;

const search = ref(""),
  protocolFilter = ref<EndpointProtocol | "">(""),
  typeFilter = ref(""),
  input = ref(""),
  output = ref("");
const currency = ref("USD"),
  meter = ref(""),
  maxPrice = ref(""),
  sort = ref(false);
const capability = ref(""),
  evidence = ref(""),
  requiredInput = ref(false);
const plan = ref(""),
  access = ref(""),
  tier = ref("");

const models = computed<FamilyModelItem[]>(() =>
  props.scope === "account" ? props.familyCatalog.models : props.familyCatalog.publicModels,
);

const catalogByProtocol = computed(
  () => new Map(props.endpointCatalogs.map((c) => [c.protocol, c])),
);

const entriesByModel = computed(() => {
  const map = new Map<string, Map<EndpointProtocol, ModelEntryView>>();
  for (const cat of props.endpointCatalogs) {
    const list = props.scope === "account" ? cat.entries : cat.publicEntries;
    for (const e of list) {
      let byProto = map.get(e.selection.modelId);
      if (!byProto) {
        byProto = new Map();
        map.set(e.selection.modelId, byProto);
      }
      byProto.set(cat.protocol, e);
    }
  }
  return map;
});

const allEntries = computed(() =>
  props.endpointCatalogs.flatMap((cat) =>
    props.scope === "account" ? cat.entries : cat.publicEntries,
  ),
);

const model = ref(props.initialModel ?? "");
const activeProtocol = ref<EndpointProtocol | "">(props.initialProtocol ?? "");
const candidate = ref<ModelEntryView>();
const editor = ref<InstanceType<typeof ModelFactsPanel>>();

const selectedModel = computed(() => models.value.find((m) => m.modelId === model.value));

function resolveDefaultProtocol(
  item: FamilyModelItem,
  preferred?: EndpointProtocol | "",
): EndpointProtocol | "" {
  if (preferred && item.availableProtocols.includes(preferred)) return preferred;
  if (protocolFilter.value && item.availableProtocols.includes(protocolFilter.value))
    return protocolFilter.value;
  const saved = props.snapshot.savedSelection?.selection;
  if (
    saved &&
    saved.accountId === props.familyCatalog.accountId &&
    saved.providerId === props.familyCatalog.providerId &&
    saved.modelId === item.modelId &&
    item.availableProtocols.includes(saved.protocol)
  ) {
    return saved.protocol;
  }
  if (activeProtocol.value && item.availableProtocols.includes(activeProtocol.value)) {
    return activeProtocol.value;
  }
  return item.availableProtocols[0] ?? "";
}

watch(
  [selectedModel, () => props.initialProtocol],
  ([item, preferred]) => {
    if (!item || candidate.value) return;
    if (!activeProtocol.value || !item.availableProtocols.includes(activeProtocol.value)) {
      activeProtocol.value = resolveDefaultProtocol(item, preferred);
    }
  },
  { immediate: true },
);

watch(
  () => [props.initialModel, props.initialProtocol] as const,
  ([nextModel, nextProtocol]) => {
    if (nextModel) {
      candidate.value = undefined;
      model.value = nextModel;
      const item = models.value.find((m) => m.modelId === nextModel);
      if (item) {
        activeProtocol.value = resolveDefaultProtocol(item, nextProtocol);
      } else if (nextProtocol) {
        activeProtocol.value = nextProtocol;
      }
    }
  },
);

const switching = ref(false);
const activeCatalog = computed(() =>
  activeProtocol.value ? catalogByProtocol.value.get(activeProtocol.value) : undefined,
);

const entry = computed(
  () =>
    candidate.value ??
    (model.value && activeProtocol.value
      ? entriesByModel.value.get(model.value)?.get(activeProtocol.value)
      : undefined),
);

const endpointTabs = computed<ModelEndpointTab[]>(() => {
  const item = selectedModel.value;
  if (!item) return [];
  const saved = props.snapshot.savedSelection?.selection;
  const orderedProtocols = props.familyCatalog.endpoints
    .filter(
      (ep) =>
        ep.modelType === entry.value?.modelType &&
        (!ep.hidden ||
          item.availableProtocols.includes(ep.protocol) ||
          entry.value?.fields.batchSupported.value === "supported"),
    )
    .map((ep) => ep.protocol);
  return orderedProtocols.map((protocol) => {
    const summary = props.familyCatalog.endpoints.find((e) => e.protocol === protocol);
    return {
      protocol,
      label: summary?.label ?? endpointLabel(protocol),
      configured: item.configuredProtocols.includes(protocol),
      isSavedTest: Boolean(
        saved &&
          saved.accountId === props.familyCatalog.accountId &&
          saved.providerId === props.familyCatalog.providerId &&
          saved.protocol === protocol &&
          saved.modelId === item.modelId,
      ),
    };
  });
});

const editorBreadcrumb = computed(() => {
  const activeLabel = activeCatalog.value ? endpointLabel(activeCatalog.value.protocol) : null;
  return [props.breadcrumb, activeLabel].filter(Boolean).join(" / ");
});

async function mayLeave() {
  return (await editor.value?.mayLeave()) ?? true;
}
defineExpose({ mayLeave });

const mediaType = ref<ModelType>(
  props.familyCatalog.endpoints.find((ep) => !ep.hidden)?.modelType ?? "text-llm",
);
const registerProtocol = ref<EndpointProtocol | "">("");
const registerEndpoint = computed(() =>
  modelEndpointDescriptors.find((d) => d.protocol === registerProtocol.value),
);
const registerCatalog = computed(() =>
  registerProtocol.value ? catalogByProtocol.value.get(registerProtocol.value) : undefined,
);

const manualId = ref(""),
  manualName = ref(""),
  error = ref(""),
  refreshBusy = ref(false),
  manualBusy = ref(false);

const compatible = computed(() => mediaType.value === registerEndpoint.value?.modelType);

const plans = computed(() => [
  ...new Set(allEntries.value.flatMap((e) => Object.keys(e.rateCards))),
]);

const listedEndpoints = computed(() => props.familyCatalog.endpoints.filter((ep) => !ep.hidden));

const endpointFilterOptions = computed<RichSelectOption[]>(() => [
  { value: "", label: "全部端点" },
  ...listedEndpoints.value.map((ep) => ({
    value: ep.protocol,
    label: ep.label,
  })),
]);

const registerEndpointOptions = computed<RichSelectOption[]>(() =>
  listedEndpoints.value
    .filter((ep) => ep.modelType === mediaType.value)
    .map((ep) => ({
      value: ep.protocol,
      label: ep.label,
    })),
);

watch(
  registerEndpointOptions,
  (options) => {
    if (!options.some((o) => o.value === registerProtocol.value))
      registerProtocol.value = (options[0]?.value as EndpointProtocol) ?? "";
  },
  { immediate: true },
);
const manualDescriptor = computed(() => modelTypeDescriptor(mediaType.value));
const capabilityOptions: RichSelectOption[] = [
  { value: "", label: "全部" },
  ...Object.entries(capabilityFilterLabels).map(([value, label]) => ({ value, label })),
];
const modalityOptions: RichSelectOption[] = [
  { value: "", label: "全部" },
  ...Object.entries(modalityLabels).map(([value, label]) => ({
    value,
    label,
    iconName: getModalityMeta(value)?.icon,
  })),
];
const evidenceOptions: RichSelectOption[] = [
  { value: "", label: "全部" },
  ...Object.entries(evidenceFilterLabels).map(([value, label]) => ({ value, label })),
];
const accessOptions: RichSelectOption[] = [
  { value: "", label: "全部" },
  ...Object.entries(accessFilterLabels).map(([value, label]) => ({ value, label })),
];
const mediaTypeOptions: RichSelectOption[] = Object.entries(typeLabels).map(([value, label]) => ({
  value,
  label,
  iconName: getModelTypeMeta(value)?.icon,
}));
const typeOptions = computed(() =>
  mediaTypeOptions.map((o) => ({
    ...o,
    disabled: !listedEndpoints.value.some((ep) => ep.modelType === o.value),
  })),
);
const planOptions = computed<RichSelectOption[]>(() => [
  { value: "", label: "当前方案" },
  ...plans.value.map((p) => ({ value: p, label: p })),
]);
const meterOptions = computed<RichSelectOption[]>(() => [
  { value: "", label: "全部" },
  ...priceOptions.value.map(([value, label]) => ({ value, label })),
]);
const tierOptions = computed<RichSelectOption[]>(() => [
  { value: "", label: "选择条件" },
  ...conditions.value.map((key) => ({ value: key, label: key })),
]);

const activeFilterCount = computed(
  () =>
    [
      protocolFilter.value,
      typeFilter.value,
      input.value,
      output.value,
      capability.value,
      evidence.value,
      plan.value,
      access.value,
      meter.value,
    ].filter(Boolean).length,
);

function clearFilters() {
  protocolFilter.value = "";
  typeFilter.value = "";
  input.value = "";
  output.value = "";
  capability.value = "";
  evidence.value = "";
  requiredInput.value = false;
  plan.value = "";
  access.value = "";
  meter.value = "";
  maxPrice.value = "";
  sort.value = false;
}

function modelEntries(item: FamilyModelItem): ModelEntryView[] {
  const byProto = entriesByModel.value.get(item.modelId);
  if (!byProto) return [];
  const protocols = protocolFilter.value
    ? item.availableProtocols.filter((p) => p === protocolFilter.value)
    : item.availableProtocols;
  return protocols.map((p) => byProto.get(p)).filter((e): e is ModelEntryView => Boolean(e));
}

function planVisible(e: ModelEntryView, q: CatalogQuote) {
  if (plan.value) return q.planKey === plan.value;
  return e.rateCard ? q.planKey === e.ratePlanKey : q.planKey === null;
}

const entryQuoteMap = computed(
  () =>
    new Map(
      allEntries.value.map((e) => [
        `${e.selection.protocol}\0${e.selection.modelId}`,
        e.quotes.filter((q) => planVisible(e, q) && (!access.value || q.access === access.value)),
      ]),
    ),
);

function entryQuotes(e: ModelEntryView) {
  return entryQuoteMap.value.get(`${e.selection.protocol}\0${e.selection.modelId}`) ?? [];
}

const quotations = computed(() =>
  models.value.flatMap((item) => modelEntries(item).flatMap((e) => entryQuotes(e))),
);
const priceOptions = computed(() => [
  ...new Map(quotations.value.map((q) => [q.meter, q.meterLabel])),
]);
const conditions = computed(() => [
  ...new Set(
    quotations.value
      .filter((q) => q.meter === meter.value && q.currency === currency.value)
      .map((q) => q.condition),
  ),
]);
watch([conditions, meter, currency], () => {
  if (!conditions.value.some((k) => k === tier.value))
    tier.value = conditions.value.length === 1 ? conditions.value[0]! : "";
});

function entryMatchesFilters(e: ModelEntryView) {
  return (
    (!typeFilter.value || e.modelType === typeFilter.value) &&
    (!access.value || entryQuotes(e).length > 0) &&
    (!plan.value || !!e.rateCards[plan.value]) &&
    (!capability.value ||
      (capability.value === "call"
        ? e.actions.select.state === "enabled"
        : capability.value === "tool"
          ? e.fields.toolCalling.value === "supported"
          : e.fields.structuredOutput.value === "schema" ||
            e.fields.structuredOutput.value === "json")) &&
    ((!input.value && !output.value) ||
      (e.modelTypes.length > 0 &&
        e.ioProfiles.some(
          (p) =>
            (!input.value ||
              (requiredInput.value
                ? p.requiredInputs
                : [...p.requiredInputs, ...p.optionalInputs]
              ).includes(input.value)) &&
            (!output.value || p.outputs.includes(output.value)),
        )))
  );
}

function entryPrice(e: ModelEntryView) {
  const rows = entryQuotes(e).filter(
    (q) => q.meter === meter.value && q.currency === currency.value && q.condition === tier.value,
  );
  return rows.length === 1 ? rows[0]!.amount : null;
}

function modelPrice(item: FamilyModelItem) {
  const prices = modelEntries(item)
    .filter(entryMatchesFilters)
    .map(entryPrice)
    .filter((v): v is string => v !== null);
  if (!prices.length) return null;
  return prices.reduce((best, current) => (compareAmount(current, best) < 0 ? current : best));
}

const filtered = computed(() => {
  const hasEntryFilter = Boolean(
    typeFilter.value ||
      capability.value ||
      input.value ||
      output.value ||
      plan.value ||
      access.value,
  );
  let rows = models.value.filter((item) => {
    if (
      search.value &&
      !(item.displayName + " " + item.modelId).toLowerCase().includes(search.value.toLowerCase())
    ) {
      return false;
    }
    if (protocolFilter.value && !item.availableProtocols.includes(protocolFilter.value)) {
      return false;
    }
    if (evidence.value && !item.presence.includes(evidence.value)) {
      return false;
    }
    if (typeFilter.value && !item.modelTypes.includes(typeFilter.value as ModelType)) return false;
    if (!hasEntryFilter) return true;
    const scopedEntries = modelEntries(item);
    if (scopedEntries.length > 0) {
      return scopedEntries.some(entryMatchesFilters);
    }
    return !capability.value && !input.value && !output.value && !plan.value && !access.value;
  });
  if (meter.value) {
    rows = rows.filter((item) => {
      const v = modelPrice(item);
      return (
        v !== null &&
        (!maxPrice.value ||
          (/^\d+(?:\.\d+)?$/.test(String(maxPrice.value)) &&
            compareAmount(v, String(maxPrice.value)) <= 0))
      );
    });
    if (sort.value) rows = [...rows].sort((a, b) => compareAmount(modelPrice(a)!, modelPrice(b)!));
  }
  return rows;
});

async function choose(id: string) {
  if (id === model.value) return;
  if (!(await mayLeave())) return;
  candidate.value = undefined;
  model.value = id;
  const item = models.value.find((m) => m.modelId === id);
  if (item) {
    activeProtocol.value = resolveDefaultProtocol(item);
  }
}

function cancelType() {
  candidate.value = undefined;
  if (selectedModel.value) activeProtocol.value = resolveDefaultProtocol(selectedModel.value);
}
async function chooseType(type: ModelType, protocol?: EndpointProtocol) {
  const item = selectedModel.value;
  if (!protocol && entry.value?.modelType === type && entry.value.typeSource !== "unverified")
    return;
  const target = props.familyCatalog.endpoints.find(
    (ep) => ep.modelType === type && (protocol ? ep.protocol === protocol : !ep.hidden),
  );
  if (!target || !item || switching.value || !((await editor.value?.maySwitchType()) ?? true))
    return;
  const existing = entriesByModel.value.get(item.modelId)?.get(target.protocol);
  if (existing && item.modelTypes.includes(type)) {
    candidate.value = undefined;
    activeProtocol.value = target.protocol;
    return;
  }
  const cat = catalogByProtocol.value.get(target.protocol);
  if (!cat) return;
  switching.value = true;
  error.value = "";
  const snapshot = props.snapshot;
  try {
    const result = await service.previewModelDraft({
      instanceId: snapshot.stamp.instanceId,
      contextId: snapshot.backend.contextId,
      scope: props.scope,
      expectedBindingRevision: cat.bindingRevision,
      expectedSettingsRevision: snapshot.settingsRevision,
      selection: {
        accountId: cat.accountId,
        providerId: cat.providerId,
        protocol: target.protocol,
        modelId: item.modelId,
      },
      modelType: type,
      changes: [],
      parameterChanges: [],
      priceChanges: [],
    });
    if (
      model.value !== item.modelId ||
      snapshot.settingsRevision !== props.snapshot.settingsRevision
    )
      return;
    if (!result.ok) {
      error.value = result.error.message;
      return;
    }
    const savedOperations = entry.value?.fields.operations;
    candidate.value = {
      ...result.value,
      fields: {
        ...result.value.fields,
        operations: { ...result.value.fields.operations, source: savedOperations?.source ?? null },
      },
      displayName: item.displayName,
      typeSource: item.typeSource,
      typeSourceLabel: item.typeSourceLabel,
    };
    activeProtocol.value = target.protocol;
  } catch (e) {
    error.value = e instanceof Error ? e.message : "无法加载目标端点";
  } finally {
    switching.value = false;
  }
}
async function chooseProtocol(protocol: EndpointProtocol) {
  if (protocol === activeProtocol.value || !entry.value) return;
  await chooseType(entry.value.modelType, protocol);
}

const frozen = computed(
  () => props.scope === "offering" && props.familyCatalog.refresh.state !== "enabled",
);

function itemTypeLabel(item: FamilyModelItem) {
  if (!item.modelTypes.length) return "待核实";
  return item.modelTypes.map((type) => typeLabels[type] ?? type).join(" / ");
}

function itemModalities(item: FamilyModelItem) {
  // 待核实的型号没有模态证据，端点类型给出的默认值不代表型号的输入输出。
  if (!item.modelTypes.length) return { inputs: [], outputs: [], unknown: true };
  const entry = modelEntries(item)[0];
  if (entry?.fields.inputModalities.value || entry?.fields.outputModalities.value) {
    return {
      inputs: entry.fields.inputModalities.value ?? [],
      outputs: entry.fields.outputModalities.value ?? [],
      primaryInput: entry.fields.inputModalities.value?.[0],
      primaryOutput: entry.fields.outputModalities.value?.[0],
      unknown: false,
    };
  }
  const inputs = [
    ...new Set(item.modelTypes.map((type) => modelTypeDescriptor(type).primaryInput)),
  ];
  const outputs = [
    ...new Set(item.modelTypes.map((type) => modelTypeDescriptor(type).primaryOutput)),
  ];
  return { inputs, outputs, primaryInput: inputs[0], primaryOutput: outputs[0], unknown: false };
}

async function refreshDirectory() {
  if (
    refreshBusy.value ||
    props.familyCatalog.refreshing ||
    !props.familyCatalog.accountId ||
    props.familyCatalog.refresh.state !== "enabled"
  ) {
    return;
  }
  if (!props.familyCatalog.familyBindingRevision) {
    error.value = "请先统一协议族配置再刷新目录";
    return;
  }
  refreshBusy.value = true;
  error.value = "";
  const s = props.snapshot,
    fc = props.familyCatalog;
  try {
    const r = await service.refreshCatalog({
      instanceId: s.stamp.instanceId,
      contextId: s.backend.contextId,
      accountId: fc.accountId,
      protocolFamily: fc.protocolFamily,
      expectedFamilyBindingRevision: fc.familyBindingRevision!,
    });
    if (!r.ok) throw Error(r.error.message);
    emit("reload");
  } catch (e) {
    error.value = e instanceof Error ? e.message : "刷新目录失败";
  } finally {
    refreshBusy.value = false;
  }
}

async function mutateManual(action: "upsert" | "remove") {
  if (manualBusy.value || !props.familyCatalog.accountId || !(await mayLeave())) return;
  const targetCatalog = action === "upsert" ? registerCatalog.value : activeCatalog.value;
  const selected = action === "upsert" ? manualId.value.trim() : model.value;
  if (!targetCatalog || !selected) return;
  manualBusy.value = true;
  error.value = "";
  const s = props.snapshot;
  const targetEndpoint = modelEndpointDescriptors.find(
    (d) => d.protocol === targetCatalog.protocol,
  );
  try {
    const r = await service.editManualModel({
      instanceId: s.stamp.instanceId,
      contextId: s.backend.contextId,
      expectedBindingRevision: targetCatalog.bindingRevision,
      selection: {
        providerId: targetCatalog.providerId,
        accountId: targetCatalog.accountId,
        protocol: targetCatalog.protocol,
        modelId: selected,
      },
      expectedSettingsRevision: s.settingsRevision,
      change:
        action === "upsert"
          ? {
              operation: "upsert",
              displayName: manualName.value.trim() || selected,
              modelType: mediaType.value ?? registerEndpoint.value?.modelType ?? "text-llm",
              modelOperation: targetEndpoint?.operation,
              ioProfile: targetEndpoint?.ioProfile,
            }
          : { operation: "remove" },
    });
    if (!r.ok) throw Error(r.error.message);
    if (action === "upsert") {
      candidate.value = undefined;
      model.value = selected;
      activeProtocol.value = targetCatalog.protocol;
      manualId.value = "";
      manualName.value = "";
    }
    emit("reload");
  } catch (e) {
    error.value = e instanceof Error ? e.message : "操作失败";
  } finally {
    manualBusy.value = false;
  }
}
</script>

<template>
  <div class="catalog-layout">
    <section class="graph-card catalog-browser">
      <div class="graph-card-header">
        <div class="catalog-title-row">
          <h2>模型</h2>
          <span class="count-pill">{{ filtered.length }}</span>
        </div>
        <button
          class="icon-action-btn"
          aria-label="刷新目录"
          :aria-busy="refreshBusy || familyCatalog.refreshing ? 'true' : undefined"
          :title="refreshBusy || familyCatalog.refreshing ? '读取中…' : '刷新目录'"
          :disabled="
            refreshBusy || familyCatalog.refreshing || familyCatalog.refresh.state !== 'enabled'
          "
          @click="refreshDirectory"
        >
          <AppIcon
            name="refresh"
            :size="14"
            :class="{ 'is-spinning': refreshBusy || familyCatalog.refreshing }"
          />
        </button>
      </div>

      <p class="setting-hint catalog-status-line">
        {{ protocolFamilyLabel(familyCatalog.protocolFamily) }} ·
        {{ familyCatalog.accountDisplayName || "无可用取样账号"
        }}<template v-if="listedEndpoints.length > 1">
          · {{ listedEndpoints.length }} 个端点</template
        ><template v-if="familyCatalog.catalog.state === 'ready'">
          · {{ familyCatalog.catalog.stale ? "上次成功" : "更新于" }}
          {{ new Date(familyCatalog.catalog.fetchedAt).toLocaleString() }}</template
        >
      </p>

      <p
        v-if="
          familyCatalog.lastRefreshError || familyCatalog.catalog.state === 'unavailable' || frozen
        "
        class="catalog-warning"
      >
        {{
          familyCatalog.lastRefreshError?.message ||
          (familyCatalog.catalog.state === "unavailable"
            ? familyCatalog.catalog.reason
            : "暂无取样账号，供应商默认只读。")
        }}
      </p>

      <div class="catalog-search-box">
        <AppIcon name="search" :size="15" class="catalog-search-icon" />
        <input
          v-model.trim="search"
          type="search"
          aria-label="搜索模型"
          placeholder="搜索模型或上游 ID"
        />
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
          <button type="button" class="link-action" @click.stop="clearFilters">清除</button>
        </template>
        <div class="catalog-filter-body">
          <div class="filter-grid">
            <RichSelect
              v-if="familyCatalog.endpoints.length > 1"
              :model-value="protocolFilter"
              size="sm"
              label="适用端点"
              :options="endpointFilterOptions"
              @select="protocolFilter = $event as EndpointProtocol | ''"
            />
            <RichSelect
              v-model="typeFilter"
              size="sm"
              label="模型类型"
              :options="[{ value: '', label: '全部' }, ...mediaTypeOptions]"
            />
            <RichSelect v-model="capability" size="sm" label="能力" :options="capabilityOptions" />
            <RichSelect v-model="input" size="sm" label="输入" :options="modalityOptions" />
            <RichSelect v-model="output" size="sm" label="输出" :options="modalityOptions" />
            <RichSelect v-model="evidence" size="sm" label="模型来源" :options="evidenceOptions" />
          </div>
          <label v-if="input" class="inline-check">
            <input v-model="requiredInput" type="checkbox" />
            <span>仅限必需输入</span>
          </label>

          <CollapsiblePanel class="nested-filter" variant="inline" title="价格与套餐筛选">
            <div class="filter-grid nested-filter-body">
              <RichSelect v-model="plan" size="sm" label="接入方案 / 套餐" :options="planOptions" />
              <RichSelect v-model="access" size="sm" label="接入方式" :options="accessOptions" />
              <RichSelect v-model="meter" size="sm" label="可比较单价" :options="meterOptions" />
              <template v-if="meter">
                <label class="graph-field">币种<input v-model.trim="currency" /></label>
                <RichSelect v-model="tier" size="sm" label="适用档位" :options="tierOptions" />
                <label class="graph-field">
                  价格上限
                  <input v-model="maxPrice" type="number" min="0" step="any" placeholder="不限" />
                </label>
                <label class="inline-check">
                  <input v-model="sort" type="checkbox" />
                  <span>按价格升序</span>
                </label>
              </template>
            </div>
          </CollapsiblePanel>
        </div>
      </CollapsiblePanel>

      <ul v-if="filtered.length" class="catalog-list">
        <li v-for="item in filtered" :key="item.modelId">
          <button :aria-pressed="item.modelId === model" @click="choose(item.modelId)">
            <span class="catalog-item-head">
              <strong>{{ item.displayName }}</strong>
              <ModelTypeIcon :model-types="item.modelTypes" />
              <span class="catalog-item-badges">
                <span v-if="item.configuredProtocols.length" class="mini-badge">已配置</span>
                <span v-if="item.isSavedTestModel" class="mini-badge is-brand">测试中</span>
              </span>
            </span>
            <small v-if="item.displayName !== item.modelId">{{ item.modelId }}</small>
            <span class="catalog-item-meta">
              {{ itemTypeLabel(item) }} · {{ presenceLabels[item.presence] ?? item.presence
              }}<template v-if="!item.availableProtocols.length && item.modelTypes.length">
                · 无可用端点</template
              ><template v-else-if="familyCatalog.endpoints.length > 1">
                · {{ item.availableProtocols.length }} 个端点</template
              >
            </span>
          </button>
        </li>
      </ul>
      <div v-else class="catalog-empty">
        <p>{{ models.length ? "没有匹配的模型。" : "此协议族尚无模型。" }}</p>
        <button
          v-if="activeFilterCount || search"
          class="link-action"
          @click="
            search = '';
            clearFilters();
          "
        >
          清除筛选条件
        </button>
      </div>

      <CollapsiblePanel v-if="scope === 'account'" class="manual-register" variant="subtle">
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
            @select="mediaType = $event as ModelType"
          />
          <ModalityIcons
            :inputs="[manualDescriptor.primaryInput]"
            :outputs="[manualDescriptor.primaryOutput]"
            size="sm"
          />
          <label class="graph-field">
            <span>上游模型 ID<span class="required-mark" aria-hidden="true"> *</span></span>
            <input v-model.trim="manualId" required placeholder="例如：gpt-4.1-mini" />
          </label>
          <label class="graph-field">
            显示名称
            <input v-model.trim="manualName" placeholder="留空默认使用模型 ID" />
          </label>
          <RichSelect
            required
            :model-value="registerProtocol"
            size="sm"
            label="目标端点"
            :options="registerEndpointOptions"
            @select="registerProtocol = $event as EndpointProtocol"
          />
          <span v-if="!compatible" class="setting-hint">所选类型与目标端点不匹配。</span>
          <ActionButton
            type="submit"
            variant="primary"
            size="sm"
            :loading="manualBusy"
            loading-label="登记中…"
            :disabled="
              manualBusy ||
              !compatible ||
              !manualId ||
              !registerCatalog ||
              registerCatalog.register.state !== 'enabled'
            "
          >
            登记模型
          </ActionButton>
        </form>
      </CollapsiblePanel>

      <p v-if="error" class="form-message" role="alert">{{ error }}</p>
    </section>

    <ModelFactsPanel
      v-if="entry && activeCatalog"
      ref="editor"
      :key="`${entry.selection.modelId}:${activeCatalog.protocol}`"
      :entry="entry"
      :snapshot="snapshot"
      :catalog="activeCatalog"
      :scope="scope"
      :breadcrumb="editorBreadcrumb"
      :endpoint-options="endpointTabs"
      :type-options="typeOptions"
      :type-draft="!!candidate && !selectedModel?.modelTypes.includes(entry.modelType)"
      :projected="!!candidate"
      :switching="switching"
      @select-type="chooseType"
      @cancel-type="cancelType"
      @saved="candidate = undefined"
      :readonly="frozen"
      :removable="!candidate && entry.presence.includes('manual') && scope === 'account'"
      :remove-busy="manualBusy"
      @reload="emit('reload')"
      @chat="emit('chat')"
      @select-protocol="chooseProtocol"
      @pick-account="emit('pickAccount', activeCatalog.accountId, model, activeCatalog.protocol)"
      @remove-manual="mutateManual('remove')"
    />
    <section v-else-if="selectedModel" class="graph-card graph-editor">
      <header class="editor-header">
        <div class="editor-header-copy">
          <p v-if="breadcrumb" class="editor-breadcrumb">{{ breadcrumb }}</p>
          <div class="editor-title-row">
            <h2>{{ selectedModel.displayName }}</h2>
          </div>
          <div class="editor-subtitle-row">
            <code
              v-if="selectedModel.displayName !== selectedModel.modelId"
              class="model-id-code"
              >{{ selectedModel.modelId }}</code
            >
            <span class="subtle-tag">{{ itemTypeLabel(selectedModel) }}</span>
            <span class="subtle-tag">{{ selectedModel.typeSourceLabel }}</span>
            <ModalityIcons
              :inputs="itemModalities(selectedModel).inputs"
              :outputs="itemModalities(selectedModel).outputs"
              :primary-input="itemModalities(selectedModel).primaryInput"
              :primary-output="itemModalities(selectedModel).primaryOutput"
              :unknown="itemModalities(selectedModel).unknown"
            />
          </div>
        </div>
      </header>
      <ConfigField
        class="editor-type"
        required
        label="模型类型"
        :source="selectedModel.typeSourceLabel"
        :tone="
          selectedModel.typeSource === 'preset' || selectedModel.typeSource === 'series'
            ? 'preset'
            : 'neutral'
        "
      >
        <RichSelect
          required
          :model-value="selectedModel.modelTypes[0] ?? ''"
          :options="typeOptions"
          :disabled="frozen || switching"
          @select="chooseType($event as ModelType)"
        />
      </ConfigField>
      <div v-if="selectedModel.modelTypes.length" class="editor-two-col">
        <ConfigField label="主输入" source="类型默认" tone="neutral" disabled
          ><input
            disabled
            :value="
              itemModalities(selectedModel)
                .inputs.map((v) => modalityLabels[v])
                .join('、')
            "
        /></ConfigField>
        <ConfigField label="主输出" source="类型固定" tone="neutral" disabled
          ><input
            disabled
            :value="
              itemModalities(selectedModel)
                .outputs.map((v) => modalityLabels[v])
                .join('、')
            "
        /></ConfigField>
      </div>
      <p class="editor-unmatched-note">
        该接入点未配置对应端点。此型号保留在目录中，当前不能调用。
      </p>
    </section>
    <div v-else class="graph-card editor-empty-state">
      <AppIcon name="models" :size="28" class="empty-icon" />
      <p>从左侧选择一个模型查看和编辑配置</p>
      <small v-if="scope === 'account'">找不到想要的模型？可在左侧底部「手工登记模型」。</small>
    </div>
  </div>
</template>
