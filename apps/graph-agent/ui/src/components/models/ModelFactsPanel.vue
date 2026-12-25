<script setup lang="ts">
import { modelFamily } from "../../../../src/model-family";
import {
  callLevelParameters,
  factEnabled,
  factRole,
  formatParameterLabel,
  modelEndpointDescriptor,
  modelTypeDescriptor,
  parameterApplies,
  type EndpointProtocol,
  type ModelType,
} from "@astra-conductor/contract/common";
import { computed, inject, nextTick, onBeforeUnmount, ref, watch } from "vue";
import {
  ActionButton,
  CollapsiblePanel,
  ConfigField,
  FormDialog,
  ModalityIcons,
  ProviderMark,
  RichSelect,
  TagToggleGroup,
  getIconAssetMeta,
  resolveModelIconMeta,
  type IconAssetMeta,
  type RichSelectOption,
} from "@astra-conductor/shared-ui";
import {
  isNativeChatProtocol,
  type AccountCatalogSummary,
  type GraphModelSnapshot,
  type ModelDetailView,
  type ModelDraftTarget,
  type ModelEntryView,
  type ModelFacts,
  type ModelFieldChange,
  type ModelParameterChange,
  type ModelParameters,
  type ModelPriceChange,
  type ModelPriceKey,
  type ModelRequestPreview,
  type NativeChatProtocol,
  type OpenRouterCandidate,
  type OpenRouterSkippedField,
  type PublicError,
  type RateCard,
  type SaveModelDraftRequest,
  type ServerToolCallingInput,
} from "@astra-conductor/contract/graph-agent";
import { graphServiceKey } from "../../services/graph-agent-service";
import {
  basicPriceKinds,
  catalogSourceLabel,
  defaultMeterForOperation,
  endpointLabel,
  factLabels,
  factSourceLabels,
  formatEffortLabel,
  modalityLabels,
  paramKeys,
  parameterLabels,
  parameterSourceLabels,
  priceFieldLabels,
  priceKindLabels,
  priceSourceLabels,
  protocolFamilyLabel,
  type BasicPriceKind,
  typeLabels,
  valueLabels,
} from "./catalog-labels";
import CatalogEvidence from "./CatalogEvidence.vue";
import RateCardEditor from "./RateCardEditor.vue";
import ServerToolCallingEditor from "./ServerToolCallingEditor.vue";

const props = defineProps<{
  snapshot: GraphModelSnapshot;
  accountCatalog: AccountCatalogSummary;
  detail: ModelDetailView;
  scope: "account" | "offering";
  breadcrumb?: string;
  providerIcon?: IconAssetMeta;
  providerName?: string;
  typeOptions?: RichSelectOption[];
  typeDraft?: boolean;
  candidateEntry?: ModelEntryView;
  switching?: boolean;
  readonly: boolean;
  removable?: boolean;
  removeBusy?: boolean;
}>();

const emit = defineEmits<{
  selectType: [type: ModelType];
  saved: [];
  cancelType: [];
  reload: [];
  removeManual: [];
}>();

const service = inject(graphServiceKey)!;

// ── 编辑目标（全部已选端点公共配置 / 单个已选端点覆写） ──────────────────────
const editTarget = ref<"shared" | EndpointProtocol>("shared");

const entry = computed<ModelEntryView>(() => {
  if (props.candidateEntry) return props.candidateEntry;
  if (editTarget.value === "shared") return props.detail.sharedEntry!;
  return props.detail.endpointEntries[editTarget.value] ?? props.detail.sharedEntry!;
});

const activeProtocol = computed<EndpointProtocol>(() =>
  editTarget.value === "shared" ? entry.value.selection.protocol : editTarget.value,
);

const modelType = computed(() => entry.value.modelType);
const unverified = computed(
  () =>
    (entry.value.typeSource === "unverified" || Boolean(props.detail.catalogAnomaly)) &&
    !props.typeDraft,
);
const primary = computed(() => modelTypeDescriptor(modelType.value));

// ── 支持的协议端点勾选（跨协议族兼容端点全集） ───────────────────────────────
/** undefined=未改动；null=恢复目录默认；EndpointProtocol[]=自定义勾选集合 */
const selection = ref<EndpointProtocol[] | null | undefined>(undefined);
const support = computed(() => props.detail.endpointSupport);

const compatibleEndpoints = computed(() => {
  if (props.typeDraft && props.candidateEntry) {
    return props.accountCatalog.endpoints
      .filter(ep => ep.modelType === modelType.value && !ep.hidden)
      .map(ep => ({
        protocol: ep.protocol,
        protocolFamily: ep.protocolFamily,
        bindingRevision: ep.bindingRevision,
      }));
  }
  return support.value.compatibleEndpoints;
});

const endpointGroups = computed(() => [
  ...new Set(compatibleEndpoints.value.map(e => e.protocolFamily)),
]);

const chosen = computed<EndpointProtocol[]>(() => {
  if (Array.isArray(selection.value)) return selection.value;
  if (selection.value === null) {
    return (support.value.inheritedEndpoints ?? support.value.autoAvailableEndpoints).map(
      e => e.protocol,
    );
  }
  if (props.typeDraft) {
    const compat = compatibleEndpoints.value.map(e => e.protocol);
    return compat.length ? compat : [activeProtocol.value];
  }
  return support.value.effectiveEndpoints.map(e => e.protocol);
});

const selectionMode = computed(() => {
  if (selection.value === null)
    return support.value.inheritedEndpoints ? "继承全部账号" : "目录默认";
  if (Array.isArray(selection.value)) return "自定义";
  return support.value.mode === "custom" ? "自定义" : "目录默认";
});

const staleEndpoints = computed(() => {
  if (selection.value !== undefined || support.value.mode !== "custom") return false;
  return support.value.selectedEndpoints.length > support.value.effectiveEndpoints.length;
});

function toggleEndpoint(protocol: EndpointProtocol) {
  const next = new Set(chosen.value);
  if (next.has(protocol)) next.delete(protocol);
  else next.add(protocol);
  selection.value = [...next];
}

const targetBarEndpoints = computed(() => {
  const ordered: EndpointProtocol[] = [];
  const seen = new Set<EndpointProtocol>();
  for (const ep of compatibleEndpoints.value) {
    if (
      chosen.value.includes(ep.protocol) ||
      props.detail.overriddenProtocols.includes(ep.protocol)
    ) {
      if (!seen.has(ep.protocol)) {
        seen.add(ep.protocol);
        ordered.push(ep.protocol);
      }
    }
  }
  for (const p of [...chosen.value, ...props.detail.overriddenProtocols]) {
    if (!seen.has(p)) {
      seen.add(p);
      ordered.push(p);
    }
  }
  return ordered.map(protocol => ({
    protocol,
    label: endpointLabel(protocol),
    overridden: props.detail.overriddenProtocols.includes(protocol),
    selected: chosen.value.includes(protocol),
  }));
});

watch(
  targetBarEndpoints,
  list => {
    if (
      editTarget.value !== "shared" &&
      !dirty.value &&
      !list.some(ep => ep.protocol === editTarget.value)
    ) {
      editTarget.value = "shared";
    }
  },
  { immediate: true },
);

async function switchEditTarget(next: "shared" | EndpointProtocol) {
  if (next === editTarget.value || busy.value) return;
  if (!(await mayLeave())) return;
  editTarget.value = next;
}

const editorBreadcrumb = computed(() => {
  const targetText =
    editTarget.value === "shared" ? "公共配置" : endpointLabel(editTarget.value);
  return [props.breadcrumb, targetText].filter(Boolean).join(" / ");
});

// ── 页签与草稿状态 ───────────────────────────────────────────────────────────
const tab = ref<"facts" | "parameters" | "prices">("facts");
const tabs = [
  { id: "facts", label: "能力与限制" },
  { id: "parameters", label: "调用参数" },
  { id: "prices", label: "价格" },
] as const;

const edits = ref<Partial<Record<keyof ModelFacts, ModelFieldChange>>>({}),
  params = ref<Partial<Record<keyof ModelParameters, ModelParameterChange>>>({}),
  prices = ref<Record<string, ModelPriceChange>>({});
const serverToolDraft = ref<ServerToolCallingInput | null | undefined>();
const card = ref<RateCard | null | undefined>(),
  familyDraft = ref<string | null | undefined>(),
  preset = ref<string | null | undefined>(),
  overRemote = ref<string[]>(),
  overRemoteOpen = ref(false);
const planKey = ref<string>();
const baseline = ref(props.snapshot.settingsRevision),
  packRevision = ref(props.snapshot.pack.active);
const currency = ref("USD"),
  pendingAction = ref<"save" | "preview" | "inherit" | null>(null),
  message = ref(""),
  error = ref<PublicError | null>(null),
  preview = ref<ModelRequestPreview | null>(null);
const busy = computed(() => pendingAction.value !== null || !!props.switching);
const form = ref<HTMLElement>(),
  leaveOpen = ref(false);
let decide: ((ok: boolean) => void) | undefined;
let alive = true;

const presetPreview = ref<ModelEntryView>();
const defaults = computed(() => presetPreview.value ?? entry.value);
const inherited = ref<ModelEntryView>();

const factsDirtyCount = computed(
  () =>
    Number(!!props.typeDraft) +
    Object.keys(edits.value).length +
    (serverToolDraft.value !== undefined ? 1 : 0) +
    (familyDraft.value !== undefined ? 1 : 0) +
    (preset.value !== undefined ? 1 : 0) +
    (overRemote.value !== undefined
      ? defaults.value.presetOverRemote.filter(k => !overRemote.value?.includes(k)).length
      : 0),
);
const paramsDirtyCount = computed(() => Object.keys(params.value).length);
const pricesDirtyCount = computed(
  () =>
    Object.keys(prices.value).length +
    (card.value !== undefined ? 1 : 0) +
    (planKey.value !== undefined ? 1 : 0),
);
const dirtyCount = computed(
  () =>
    Number(selection.value !== undefined) +
    factsDirtyCount.value +
    paramsDirtyCount.value +
    pricesDirtyCount.value,
);
const dirty = computed(() => dirtyCount.value > 0);

function tabDirtyCount(id: "facts" | "parameters" | "prices") {
  if (id === "facts") return factsDirtyCount.value;
  if (id === "parameters") return paramsDirtyCount.value;
  return pricesDirtyCount.value;
}

const ownFamilyOverride = computed<string | null>(() =>
  props.detail.familySource === props.scope
    ? (props.detail.familyOverride ?? null)
    : null,
);

const effectiveSharedFamilyPayload = computed<string | null>(() =>
  familyDraft.value !== undefined ? familyDraft.value : ownFamilyOverride.value,
);

const previewAutoFamily = computed<string | null>(() => {
  if (preset.value === undefined) return props.detail.autoFamily ?? null;
  if (preset.value) {
    const matched = props.snapshot.presets.find(item => item.key === preset.value);
    if (matched) return matched.family ?? null;
    return props.detail.autoFamily ?? null;
  }
  return modelFamily(props.detail.modelId, props.snapshot.presets) ?? null;
});

const effectiveFamilyName = computed<string | null>(() => {
  if (familyDraft.value !== undefined) {
    return familyDraft.value || previewAutoFamily.value;
  }
  return props.detail.family ?? previewAutoFamily.value;
});

const effectiveFamilyIconKey = computed<string | null>(() => {
  const name = effectiveFamilyName.value;
  if (!name) return null;
  const found = (props.snapshot.families ?? []).find(
    item => item.name.toLowerCase() === name.toLowerCase(),
  );
  if (found) return found.iconKey;
  return name === props.detail.family ? (props.detail.familyIconKey ?? null) : null;
});

const familySelectValue = computed(() => {
  if (familyDraft.value !== undefined) return familyDraft.value ?? "";
  return props.detail.familyOverride ?? "";
});

const familySelectOptions = computed<RichSelectOption[]>(() => {
  const autoLabel = previewAutoFamily.value
    ? `自动匹配（当前：${previewAutoFamily.value}）`
    : "自动匹配（未匹配）";
  const families = props.snapshot.families ?? [];
  const options: RichSelectOption[] = [{ value: "", label: autoLabel }];
  for (const item of families) {
    options.push({
      value: item.name,
      label: item.name,
      icon: getIconAssetMeta(item.iconKey),
      showMark: true,
    });
  }
  const current = familySelectValue.value;
  if (
    current &&
    !families.some(item => item.name.toLowerCase() === current.toLowerCase())
  ) {
    options.push({ value: current, label: current, showMark: true });
  }
  return options;
});

const familyFieldSource = computed(() => {
  if (familyDraft.value !== undefined) {
    return familyDraft.value
      ? "用户覆盖"
      : previewAutoFamily.value
        ? "自动匹配"
        : "未匹配";
  }
  if (props.detail.familySource === "account") {
    return props.scope === "account" ? "用户覆盖" : "账号覆盖";
  }
  if (props.detail.familySource === "offering") {
    return props.scope === "offering" ? "用户覆盖" : "供应商默认";
  }
  if (props.detail.familySource === "preset") return "自动匹配";
  return "未匹配";
});

const familyResettable = computed(
  () =>
    editTarget.value === "shared" &&
    !locked.value &&
    !busy.value &&
    (familyDraft.value !== undefined || ownFamilyOverride.value !== null),
);

function selectFamily(value: string) {
  const next = value.trim() || null;
  familyDraft.value = next === ownFamilyOverride.value ? undefined : next;
}

function resetFamily() {
  if (familyDraft.value !== undefined) familyDraft.value = undefined;
  else if (ownFamilyOverride.value !== null) familyDraft.value = null;
}

const presetOptions = computed<RichSelectOption[]>(() => {
  const {
    snapshot: { presets },
  } = props;
  const cur = entry.value;
  const family =
    modelFamily(cur.selection.modelId, presets) ??
    (cur.presetPrefixMatch
      ? presets.find(item => item.key === cur.presetKey)?.family
      : undefined);
  const candidates = presets.filter(item => item.operations.includes(cur.operation));
  if (family)
    candidates.sort((a, b) => Number(b.family === family) - Number(a.family === family));
  const options: RichSelectOption[] = [{ value: "", label: "自动匹配" }];
  if (
    cur.presetKey &&
    cur.presetDisplayName &&
    !presets.some(item => item.key === cur.presetKey)
  ) {
    options.push({ value: cur.presetKey, label: cur.presetDisplayName });
  }
  return options.concat(
    candidates.map(item => ({
      value: item.key,
      label: item.displayName,
      searchText: item.modelId,
      subtitle: item.family ? `${item.family} / ${item.series}` : item.series,
    })),
  );
});

function factChoiceOptions(field: keyof ModelFacts): RichSelectOption[] {
  return choices(field).map(v => ({ value: v, label: valueLabels[v] ?? v }));
}
const defaultEffortOptions = computed<RichSelectOption[]>(() => [
  { value: "", label: "未知" },
  ...choices("defaultEffort").map(v => ({ value: v, label: formatEffortLabel(v) })),
]);

const effortChoiceOptions = computed<RichSelectOption[]>(() => [
  { value: "", label: "协议默认" },
  ...effortChoices.value.map(choice => ({
    value: choice,
    label: formatEffortLabel(choice),
  })),
]);

function paramChoiceOptions(k: keyof ModelParameters): RichSelectOption[] {
  return [
    { value: "", label: "协议默认" },
    ...paramChoices(k).map(choice => ({
      value: choice,
      label: valueLabels[choice] ?? choice,
    })),
  ];
}

const stale = computed(
  () =>
    baseline.value !== props.snapshot.settingsRevision ||
    packRevision.value !== props.snapshot.pack.active,
);
const own = computed(() =>
  props.scope === "account"
    ? entry.value.accountOverrides
    : entry.value.offeringOverrides,
);
const locked = computed(
  () => props.readonly || entry.value.actions.edit.state !== "enabled",
);

watch(
  () => (!locked.value && entry.value.presetPrefixMatch ? entry.value.presetKey : null),
  key => {
    if (key && preset.value === undefined) preset.value = key;
  },
  { immediate: true },
);

const context = computed(() => ({
  instanceId: props.snapshot.stamp.instanceId,
  contextId: props.snapshot.backend.contextId,
}));

const activeTarget = computed<ModelDraftTarget>(() =>
  editTarget.value === "shared" ? "shared" : { protocol: editTarget.value },
);

function command() {
  return {
    ...context.value,
    expectedSettingsRevision: baseline.value,
    selection: {
      providerId: props.detail.providerId,
      accountId: props.detail.accountId,
      modelId: props.detail.modelId,
      protocol: activeProtocol.value,
    },
  };
}

const currentCard = computed(() =>
  card.value !== undefined
    ? card.value
    : planKey.value !== undefined
      ? (defaults.value.rateCards[planKey.value] ?? null)
      : defaults.value.rateCard,
);

async function switchPlan(event: Event) {
  const el = event.target as HTMLInputElement;
  const value = el.value.trim();
  el.value = planKey.value ?? entry.value.ratePlanKey;
  if (card.value !== undefined && !(await mayLeave())) return;
  planKey.value = value;
  card.value = undefined;
}

function overrideSource(scope: "account" | "offering") {
  return scope === props.scope
    ? editTarget.value === "shared"
      ? "用户覆盖"
      : "端点覆盖"
    : "供应商默认";
}

function parameterSource(k: keyof ModelParameters) {
  const change = params.value[k];
  if (change?.operation === "set")
    return editTarget.value === "shared" ? "用户覆盖" : "端点覆盖";
  const src = (change ? inherited.value : defaults.value)?.parameterSources[k];
  if (src === "account" || src === "offering") return overrideSource(src);
  if (isCall(k) && !src) return "未设置";
  return src ? (parameterSourceLabels[src] ?? src) : parameterSourceLabels.default;
}

function choices(k: keyof ModelFacts): string[] {
  switch (k) {
    case "effortLevels":
      return effortChoices.value;
    case "asyncMode":
      return ["sync", "poll", "notify"];
    case "unsupportedParameters":
      return parameterKeys.value;
    case "structuredOutput":
      return ["unknown", "unsupported", "json", "schema"];
    case "reasoningOutputMode":
      return ["full", "summary", "activity-only", "none", "unknown"];
    case "reasoningMode":
      return ["unknown", "none", "effort", "native-state"];
    case "defaultEffort":
      return [
        ...new Set(
          [
            ...(Array.isArray(fact("effortLevels"))
              ? (fact("effortLevels") as string[])
              : []),
            String(fact(k) ?? ""),
          ].filter(Boolean),
        ),
      ];
    default:
      return ["unknown", "supported", "unsupported"];
  }
}

type Fact = keyof ModelFacts;
type Param = keyof ModelParameters;

const inputs = computed(
  () => listValue("inputModalities") ?? [primary.value.primaryInput],
);
const outputs = computed(() => [
  primary.value.primaryOutput,
  ...(listValue("outputModalities") ?? []).filter(x => x !== primary.value.primaryOutput),
]);

function fact(k: Fact): ModelFacts[Fact] {
  if (
    k === "vision" &&
    edits.value.inputModalities?.operation === "clear" &&
    inherited.value
  )
    return inherited.value.fields.vision.value;
  if (k === "vision" && pending("inputModalities")) {
    return !inputs.value.length
      ? "unknown"
      : inputs.value.some(v => v === "image" || v === "video")
        ? "supported"
        : "unsupported";
  }
  const v = edits.value[k];
  if (v)
    return v.operation === "set" ? v.value : (inherited.value?.fields[k].value ?? null);
  if (pending(k)) return entry.value.routeFacts[k] ?? null;
  return defaults.value.fields[k].value;
}

function fieldSource(k: Fact): string {
  if (k === "vision") return fieldSource("inputModalities");
  if (k === "asyncMode" && fixedTask.value) return factSourceLabels.type;
  if (edits.value[k]?.operation === "set" || (k === "operations" && props.typeDraft)) {
    return editTarget.value === "shared" ? "用户覆盖" : "端点覆盖";
  }
  if (!edits.value[k] && pending(k)) return factSourceLabels.remote;
  const src = factOrigin(k);
  if (src?.scope === "offering" || src?.scope === "account")
    return overrideSource(src.scope);
  if (src?.kind === "type" && (k === "inputModalities" || k === "outputModalities"))
    return "类型默认";
  if (k === "asyncMode" && !src) return "协议默认";
  if (src?.kind === "remote") {
    const summarySrc = props.detail.summaryFields[k]?.source;
    if (summarySrc) return catalogSourceLabel(summarySrc);
  }
  if (src?.scope) return factSourceLabels[src.scope];
  return src ? (factSourceLabels[src.kind] ?? src.kind) : factSourceLabels.unknown;
}

const typeSource = computed(() => {
  if (props.typeDraft) return "用户覆盖";
  if (entry.value.typeSourceLabel === "手工确认") return "手工确认";
  const scope = entry.value.fields.operations.source?.scope;
  return scope === "account" || scope === "offering"
    ? overrideSource(scope)
    : entry.value.typeSourceLabel;
});

function tone(source: string) {
  if (source === "用户覆盖" || source === "端点覆盖" || source === "手工确认")
    return "local";
  if (["型号预置", "供应商预置", "系列参考", "型号建议", "预置报价"].includes(source))
    return "preset";
  return "neutral";
}

const fixedTask = computed(
  () => modelEndpointDescriptor(activeProtocol.value).result === "task",
);

function disabled(k: Fact) {
  return locked.value || busy.value || readonlyFact(k);
}

function readonlyFact(k: Fact) {
  return (
    (k === "asyncMode" && fixedTask.value) ||
    !factEnabled(modelType.value, k, {
      reasoningMode: fact("reasoningMode") as ModelFacts["reasoningMode"],
      toolCalling: fact("toolCalling") as ModelFacts["toolCalling"],
    })
  );
}

const supportFields: Fact[] = [
  "vision",
  "toolCalling",
  "parallelToolCalling",
  "promptCacheRead",
  "promptCacheWrite",
  "batchSupported",
];
const modalityFields: Fact[] = ["inputModalities", "outputModalities"];
const capacity: Fact[] = [
  "contextWindow",
  "maxInputTokens",
  "maxOutputTokens",
  "maxBatchSize",
  "maxOutputDurationSeconds",
  "maxInputDurationSeconds",
  "maxInputCharacters",
  "maxDimensions",
  "maxCandidates",
];

const groups = computed(() => {
  const all: { title: string; keys: Fact[]; fold?: boolean }[] = [
    { title: "容量限制", keys: capacity },
    {
      title: "模态与核心能力",
      keys: [
        "inputModalities",
        "outputModalities",
        "vision",
        "toolCalling",
        "structuredOutput",
        "promptCacheRead",
        "promptCacheWrite",
        "batchSupported",
      ],
    },
    {
      title: "推理能力配置",
      keys: ["reasoningMode", "reasoningOutputMode", "effortLevels", "defaultEffort"],
      fold: true,
    },
    {
      title: "高级限制与参数约束",
      keys: ["asyncMode", "operations", "parallelToolCalling", "unsupportedParameters"],
      fold: true,
    },
  ];
  return all
    .map(g => ({
      ...g,
      keys: g.keys.filter(k => factRole(modelType.value, k) !== "hidden"),
    }))
    .filter(g => g.keys.length);
});

function unknownValue(k: Fact) {
  return capacity.includes(k) ||
    ["unsupportedParameters", "effortLevels", "defaultEffort"].includes(k)
    ? null
    : "unknown";
}
function canUnknown(k: Fact) {
  return (
    !disabled(k) &&
    !["asyncMode", "inputModalities", "outputModalities"].includes(k) &&
    fact(k) != null &&
    fact(k) !== "unknown"
  );
}
function toggleModality(side: "input" | "output", v: string) {
  const k = side === "input" ? "inputModalities" : "outputModalities";
  if (disabled(k) || (side === "output" && v === primary.value.primaryOutput)) return;
  const a = side === "input" ? inputs.value : outputs.value;
  setFact(k, a.includes(v) ? a.filter(x => x !== v) : [...a, v]);
}
function factOrigin(k: keyof ModelFacts) {
  if (edits.value[k]?.operation === "clear") return inherited.value?.fields[k].source;
  if (pending(k) || (k === "operations" && props.typeDraft)) return null;
  return defaults.value.fields[k].source;
}
function factDetails(k: keyof ModelFacts) {
  const s = factOrigin(k === "vision" ? "inputModalities" : k);
  return s
    ? [s.revision, s.checkedAt, s.referenceUrl].filter(Boolean).join(" · ")
    : undefined;
}

const overRemoteActive = computed(
  () => overRemote.value ?? defaults.value.presetOverRemote,
);

function overRemoteResettable(k: keyof ModelFacts) {
  return (
    defaults.value.fields[k].source?.kind === "preset" &&
    overRemoteActive.value.includes(k) &&
    Object.hasOwn(entry.value.routeFacts, k)
  );
}

function pending(k: keyof ModelFacts) {
  return (
    !!edits.value[k] ||
    (overRemote.value !== undefined &&
      overRemote.value.includes(k) !== defaults.value.presetOverRemote.includes(k))
  );
}

function resettable(k: keyof ModelFacts) {
  return (
    !locked.value &&
    !busy.value &&
    (Object.hasOwn(own.value.facts, k) || pending(k) || overRemoteResettable(k))
  );
}

function reset(k: keyof ModelFacts) {
  if (edits.value[k]) {
    delete edits.value[k];
    return;
  }
  if (pending(k)) {
    const next = [...overRemoteActive.value, k];
    overRemote.value =
      next.length === defaults.value.presetOverRemote.length ? undefined : next;
  } else if (Object.hasOwn(own.value.facts, k)) {
    edits.value[k] = { field: k, operation: "clear" };
    void previewInheritance();
  } else if (overRemoteResettable(k)) {
    overRemote.value = overRemoteActive.value.filter(x => x !== k);
  }
}

const serverToolView = computed(() =>
  serverToolDraft.value === null
    ? (inherited.value?.serverToolCalling ?? defaults.value.serverToolCalling)
    : defaults.value.serverToolCalling,
);

const availableChatProtocols = computed<NativeChatProtocol[]>(() => {
  const fromView = serverToolView.value?.availableProtocols;
  if (fromView && fromView.length > 0) return [...fromView];
  const fromCompat = compatibleEndpoints.value
    .map(ep => ep.protocol)
    .filter((p): p is NativeChatProtocol => isNativeChatProtocol(p));
  if (fromCompat.length > 0) return [...new Set(fromCompat)];
  const fromCatalog = props.accountCatalog.endpoints
    .map(ep => ep.protocol)
    .filter((p): p is NativeChatProtocol => isNativeChatProtocol(p));
  return [...new Set(fromCatalog)];
});

const serverToolSource = computed(() => {
  if (serverToolDraft.value !== undefined && serverToolDraft.value !== null) {
    return editTarget.value === "shared" ? "用户覆盖" : "端点覆盖";
  }
  const src = serverToolView.value?.source;
  if (src?.scope === "account" || src?.scope === "offering") {
    return overrideSource(src.scope);
  }
  if (src?.kind === "preset") {
    return "供应商预置";
  }
  return factSourceLabels.default;
});

const serverToolResettable = computed(
  () =>
    !locked.value &&
    !busy.value &&
    (serverToolDraft.value !== undefined ||
      Boolean(defaults.value.serverToolCalling?.hasOwnOverride)),
);

function resetServerToolCalling() {
  if (serverToolDraft.value !== undefined) {
    serverToolDraft.value = undefined;
  } else if (defaults.value.serverToolCalling?.hasOwnOverride) {
    serverToolDraft.value = null;
    void previewInheritance();
  }
}

async function previewInheritance(nextPreset?: string | null) {
  if (busy.value || locked.value) return;
  const switchingPreset = nextPreset !== undefined;
  pendingAction.value = "inherit";
  error.value = null;
  try {
    const request = draft();
    const base: SaveModelDraftRequest = {
      ...request,
      ...(switchingPreset ? { presetKey: nextPreset, presetOverRemote: undefined } : {}),
      changes: [],
      parameterChanges: [],
      priceChanges: [],
      serverToolCalling: undefined,
      rateCard: undefined,
    };
    const clears = {
      changes: request.changes.filter(c => c.operation === "clear"),
      parameterChanges: request.parameterChanges.filter(c => c.operation === "clear"),
      priceChanges: request.priceChanges.filter(c => c.operation === "clear"),
      ...(serverToolDraft.value === null ? { serverToolCalling: null } : {}),
    };
    const hasClears =
      clears.changes.length +
        clears.parameterChanges.length +
        clears.priceChanges.length +
        Number(serverToolDraft.value === null) >
      0;
    const matched = switchingPreset ? await service.previewModelDraft(base) : undefined;
    if (!alive || locked.value) return;
    if (matched && !matched.ok) {
      report(matched.error);
      return;
    }
    const cleared = hasClears
      ? await service.previewModelDraft({ ...base, ...clears })
      : undefined;
    if (!alive || locked.value) return;
    if (cleared && !cleared.ok) {
      report(cleared.error);
      return;
    }
    if (matched) {
      presetPreview.value = matched.value;
      preset.value = nextPreset;
      overRemote.value = undefined;
    }
    inherited.value = cleared?.value;
  } catch (e) {
    if (alive)
      report({
        code: "error",
        message: e instanceof Error ? e.message : "无法预览继承值",
        retryable: true,
      });
  } finally {
    pendingAction.value = null;
  }
}

const overRemoteOptions = computed(() =>
  (Object.keys(defaults.value.presetOverRemoteOptions) as (keyof ModelFacts)[]).filter(
    k =>
      factRole(modelType.value, k) === "editable" &&
      !defaults.value.presetOverRemote.includes(k) &&
      !Object.hasOwn(entry.value.accountOverrides.facts, k) &&
      !Object.hasOwn(entry.value.offeringOverrides.facts, k),
  ),
);

const overRemoteDisabled = computed(() => {
  if (locked.value || busy.value) return "当前范围只读";
  if (stale.value) return "配置已在别处更新";
  if (dirty.value) return "请先保存或放弃未保存的修改";
  if (!entry.value.presetKey) return "没有可用的参考型号";
  if (!overRemoteOptions.value.length) return "没有预置与远端目录同时提供取值的字段";
  return "";
});

const presetLabel = computed(
  () =>
    entry.value.presetDisplayName ??
    props.snapshot.presets.find(item => item.key === entry.value.presetKey)
      ?.displayName ??
    entry.value.presetKey,
);

function formatFact(
  k: keyof ModelFacts,
  value: ModelFacts[keyof ModelFacts] | undefined,
) {
  if (value === undefined || value === null) return "未知";
  if (Array.isArray(value))
    return (
      value
        .map(item =>
          k === "effortLevels"
            ? formatEffortLabel(String(item))
            : (valueLabels[item] ?? String(item)),
        )
        .join("、") || "无"
    );
  return typeof value === "number"
    ? value.toLocaleString()
    : (valueLabels[value] ?? String(value));
}

function setFact(k: keyof ModelFacts, value: ModelFacts[keyof ModelFacts]) {
  edits.value[k] = { field: k, operation: "set", value } as ModelFieldChange;
}

function pickList(k: keyof ModelFacts, v: string) {
  const a = fact(k);
  const xs = Array.isArray(a) ? (a as string[]) : [];
  setFact(k, xs.includes(v) ? xs.filter(i => i !== v) : [...xs, v]);
}

function listOptions(k: keyof ModelFacts) {
  const a = fact(k);
  const all =
    k === "unsupportedParameters"
      ? choices(k)
      : [...new Set([...choices(k), ...(Array.isArray(a) ? (a as string[]) : [])])];
  return all.map(v => ({
    value: v,
    label:
      k === "effortLevels"
        ? formatEffortLabel(v)
        : v === "format"
          ? formatParameterLabel(modelType.value)
          : (parameterLabels[v as keyof ModelParameters] ?? valueLabels[v] ?? v),
  }));
}

function listValue(k: keyof ModelFacts): string[] | null {
  const v = fact(k);
  return Array.isArray(v) ? (v as string[]) : null;
}

function parameter(k: keyof ModelParameters): ModelParameters[keyof ModelParameters] {
  if (k === "effort" && parameter("thinkingEnabled") === false) return null;
  const v = params.value[k];
  return v
    ? v.operation === "set"
      ? v.value
      : inherited.value?.parameters[k]
    : defaults.value.parameters[k];
}

const numericParams = [
  "maxOutputTokens",
  "contextWindow",
  "topP",
  "temperature",
  "count",
  "durationSeconds",
  "dimensions",
  "topK",
  "speed",
  ...callLevelParameters,
];

const parameterKeys = computed(() => {
  const keys = defaults.value.parameterTemplate
    ? (Object.keys(defaults.value.parameterTemplate.fields) as (keyof ModelParameters)[])
    : (paramKeys[entry.value.operation] ?? []);
  return keys.filter(k => parameterApplies(modelType.value, k) && !isCall(k));
});

const parameterSpec = (k: keyof ModelParameters) =>
  defaults.value.parameterTemplate?.fields[k];

function numeric(k: keyof ModelParameters) {
  const spec = parameterSpec(k);
  return spec ? spec.type !== "string" : numericParams.includes(k);
}

const effortChoices = computed<string[]>(() => {
  const spec = parameterSpec("effort")?.choices;
  if (spec?.length) return spec.map(String);
  const levels = defaults.value.fields.effortLevels.value;
  return levels?.length
    ? levels
    : ["none", "minimal", "low", "medium", "high", "xhigh", "max"];
});
function paramChoices(k: keyof ModelParameters): string[] {
  if (k === "effort") return effortChoices.value;
  return (parameterSpec(k)?.choices ?? []).map(String);
}

function isCall(k: Param) {
  return callLevelParameters.some(v => v === k);
}
const parameterGroups = computed(() =>
  [
    { title: "调用参数", keys: parameterKeys.value },
    {
      title: "调用级参数",
      keys: callLevelParameters.filter(k => parameterApplies(modelType.value, k)),
    },
  ].filter(g => g.keys.length),
);
function paramDisabled(k: Param) {
  return (
    locked.value ||
    busy.value ||
    entryUnsupported(k) ||
    (k === "thinkingEnabled" && fact("reasoningMode") === "none") ||
    (k === "effort" && (!thinkingChecked.value || fact("reasoningMode") !== "effort"))
  );
}
function resetParam(k: Param) {
  if (params.value[k]) delete params.value[k];
  else {
    params.value[k] = { field: k, operation: "clear" };
    void previewInheritance();
  }
}
const thinkingChecked = computed(() => {
  const v = parameter("thinkingEnabled");
  return fact("reasoningMode") !== "none" && (v === true || v == null);
});

function setParam(k: keyof ModelParameters, s: string) {
  params.value[k] = {
    field: k,
    operation: "set",
    value: s === "" ? null : numeric(k) ? Number(s) : s,
  };
}

function paramPlaceholder(k: keyof ModelParameters) {
  if (k === "maxOutputTokens") {
    const cap = fact("maxOutputTokens");
    return cap ? `协议默认（模型上限 ${Number(cap).toLocaleString()}）` : "协议默认";
  }
  if (k === "contextWindow") {
    const cap = fact("contextWindow");
    return cap ? `协议默认（窗口 ${Number(cap).toLocaleString()}）` : "协议默认";
  }
  if (k === "temperature") return "协议默认（通常 1.0）";
  if (k === "topP") return "协议默认（通常 1.0）";
  return "协议默认";
}

function paramHint(k: keyof ModelParameters) {
  if (entryUnsupported(k)) return "当前模型或协议标记不支持此参数";
  if (k === "contextWindow") return "仅用于本地上下文预算";
  return undefined;
}

function entryUnsupported(k: keyof ModelParameters) {
  return !isCall(k) && !!listValue("unsupportedParameters")?.includes(k);
}

// ── 价格编辑 ─────────────────────────────────────────────────────────────────
const meter = computed(() => defaultMeterForOperation(entry.value.operation));
const priceKinds = computed<readonly BasicPriceKind[]>(() =>
  modelType.value === "text-llm"
    ? basicPriceKinds
    : ["asr", "embedding", "image-recognition"].includes(modelType.value)
      ? ["input"]
      : ["output"],
);
function priceLabel(k: BasicPriceKind) {
  const unit = meter.value.unit;
  return unit === "token"
    ? priceFieldLabels[k]
    : priceKindLabels[k] +
        "单价 / " +
        (unit === "second" ? "秒" : unit === "image" ? "张" : "次");
}
function priceKey(kind: BasicPriceKind): ModelPriceKey {
  return (
    defaults.value.prices.find(
      x =>
        x.key.kind === kind &&
        x.key.currency === currency.value &&
        x.key.tier === null &&
        x.key.durationSeconds === null &&
        (meter.value.unit === "token"
          ? ["million-tokens", "1M tokens"].includes(x.key.unit)
          : x.key.unit === meter.value.unit),
    )?.key ?? {
      kind,
      currency: currency.value,
      unit: meter.value.unit === "token" ? "1M tokens" : meter.value.unit,
      tier: null,
      durationSeconds: null,
    }
  );
}
function priceId(key: ModelPriceKey) {
  return JSON.stringify([
    key.kind,
    key.currency,
    key.unit === "million-tokens" ? "1M tokens" : key.unit,
    key.tier,
    key.durationSeconds,
  ]);
}
function priceRow(kind: BasicPriceKind) {
  const key = priceKey(kind),
    id = priceId(key),
    change = prices.value[id],
    view = change?.operation === "clear" ? inherited.value : defaults.value,
    amount = view?.prices.find(x => priceId(x.key) === id)?.amount;
  const isResettable = own.value.prices.some(p => priceId(p) === id);
  const scope = amount?.source?.scope;
  return {
    key,
    id,
    change,
    value: change?.operation === "set" ? change.amount : amount?.value,
    source:
      change?.operation === "set"
        ? editTarget.value === "shared"
          ? "用户覆盖"
          : "端点覆盖"
        : scope === "account" || scope === "offering"
          ? overrideSource(scope)
          : amount?.source?.kind === "preset"
            ? priceSourceLabels.preset
            : amount?.source?.kind === "remote"
              ? priceSourceLabels.remote
              : priceSourceLabels.unknown,
    resettable: isResettable,
  };
}
function setPrice(kind: BasicPriceKind, s: string) {
  const r = priceRow(kind);
  prices.value[r.id] = { operation: "set", key: r.key, amount: s.trim() || null };
}
function resetPrice(kind: BasicPriceKind) {
  const r = priceRow(kind);
  if (r.change) delete prices.value[r.id];
  else {
    prices.value[r.id] = { operation: "clear", key: r.key };
    void previewInheritance();
  }
}
const referencePrices = computed(() =>
  defaults.value.referencePrices.filter(
    p => modelType.value === "text-llm" || !p.kind.startsWith("cache-"),
  ),
);
const remainingPrices = computed(() =>
  defaults.value.prices.filter(
    p =>
      (modelType.value === "text-llm" || !p.key.kind.startsWith("cache-")) &&
      !(p.amount.source?.kind === "remote" && p.key.tier !== null) &&
      !priceKinds.value.some(k => priceId(priceKey(k)) === priceId(p.key)),
  ),
);

const val = (e: Event) => (e.target as HTMLInputElement).value;

// ── OpenRouter 结构化匹配 ────────────────────────────────────────────────────
const matching = ref(false),
  matchNote = ref(""),
  matchFeedback = ref<{
    modelId: string;
    filled: boolean;
    skipped: OpenRouterSkippedField[];
  } | null>(null),
  candidates = ref<OpenRouterCandidate[]>([]),
  imported = ref<OpenRouterCandidate>();

const savedMatches = computed(() => [
  ...new Set(Object.values(own.value.importSources ?? {}).map(s => s.modelId)),
]);

let version = 0;
function invalidateMatch() {
  version++;
  candidates.value = [];
  matchNote.value = "";
  matchFeedback.value = null;
}

watch(
  [
    edits,
    params,
    prices,
    serverToolDraft,
    card,
    familyDraft,
    preset,
    planKey,
    overRemote,
    selection,
    currency,
    editTarget,
    () => props.scope,
    () => props.detail.modelId,
    () => props.detail.accountId,
    () => props.detail.providerId,
    () => entry.value.operation,
    modelType,
    () => props.snapshot.settingsRevision,
    () => props.snapshot.backend.contextId,
    () => props.snapshot.stamp.instanceId,
    () => props.typeDraft,
  ],
  invalidateMatch,
  { deep: true, flush: "sync" },
);

function applyMatch(candidate: OpenRouterCandidate) {
  candidates.value = [];
  if (!candidate.modelTypes.includes(modelType.value)) {
    matchFeedback.value = null;
    matchNote.value =
      "类型不一致，当前为" +
      typeLabels[modelType.value] +
      "，来源为" +
      (candidate.modelTypes.map(t => typeLabels[t]).join("、") || "待核实") +
      "。请先确认模型类型。";
    return;
  }
  if (unverified.value) {
    pendingTypeMatch.value = candidate;
    emit("selectType", modelType.value);
    return;
  }
  const skipped: OpenRouterSkippedField[] = [...candidate.skipped];
  let filledCount = 0;
  for (const change of candidate.changes) {
    edits.value[change.field] = change;
    filledCount++;
  }
  for (const change of candidate.parameterChanges) {
    if (entryUnsupported(change.field)) {
      skipped.push({
        field: change.field,
        label: parameterLabels[change.field] ?? change.field,
        reason: "当前模型标记为不支持此参数",
      });
      continue;
    }
    params.value[change.field] = change;
    filledCount++;
  }
  if (candidate.priceChanges.length || candidate.rateCard) currency.value = "USD";
  for (const change of candidate.priceChanges) {
    prices.value[priceId(change.key)] = change;
    filledCount++;
  }
  if (candidate.rateCard) {
    if (card.value !== undefined || own.value.rateCard) {
      skipped.push({
        field: "rateCard",
        label: "条件报价价卡",
        reason: "已保留当前自定义价卡，未替换",
      });
    } else {
      card.value = candidate.rateCard;
      filledCount++;
    }
  }
  imported.value = candidate;
  matchNote.value = "";
  matchFeedback.value = {
    modelId: candidate.modelId,
    filled: filledCount > 0,
    skipped,
  };
}

const pendingTypeMatch = ref<OpenRouterCandidate>();
watch(
  () => props.typeDraft,
  isDraft => {
    if (isDraft && pendingTypeMatch.value) {
      const candidate = pendingTypeMatch.value;
      pendingTypeMatch.value = undefined;
      applyMatch(candidate);
    }
  },
);

async function matchCatalog() {
  if (matching.value || locked.value || busy.value || stale.value) return;
  invalidateMatch();
  const started = version;
  const draftRevision = String(started);
  matching.value = true;
  const vendor = props.snapshot.presets.find(
    p =>
      p.modelId === entry.value.selection.modelId && p.key === defaults.value.presetKey,
  )?.vendor;
  try {
    const result = await service.matchOpenRouter({
      ...command(),
      modelType: modelType.value,
      operation: entry.value.operation,
      scope: props.scope,
      draftRevision,
      ...(vendor && { vendor }),
    });
    if (!alive || started !== version || busy.value || locked.value) return;
    if (!result.ok) {
      matchNote.value = result.error.message;
      return;
    }
    if (result.value.draftRevision !== draftRevision) return;
    const rows = result.value.candidates;
    if (!rows.length) matchNote.value = "未找到对应模型";
    else if (rows.length === 1 && !unverified.value) applyMatch(rows[0]!);
    else candidates.value = rows;
  } catch {
    if (alive && started === version) matchNote.value = "匹配失败，请重试";
  } finally {
    matching.value = false;
  }
}

function discard() {
  invalidateMatch();
  imported.value = undefined;
  pendingTypeMatch.value = undefined;
  selection.value = undefined;
  presetPreview.value = undefined;
  inherited.value = undefined;
  edits.value = {};
  params.value = {};
  prices.value = {};
  serverToolDraft.value = undefined;
  card.value = undefined;
  familyDraft.value = undefined;
  planKey.value = undefined;
  preset.value = undefined;
  overRemote.value = undefined;
  overRemoteOpen.value = false;
  baseline.value = props.snapshot.settingsRevision;
  packRevision.value = props.snapshot.pack.active;
  preview.value = null;
  error.value = null;
}

watch(
  () => [props.snapshot.settingsRevision, props.snapshot.pack.active],
  () => {
    if (!dirty.value) discard();
  },
);
watch(locked, v => {
  if (v) discard();
});
watch(
  [
    edits,
    params,
    prices,
    serverToolDraft,
    card,
    familyDraft,
    preset,
    planKey,
    overRemote,
  ],
  () => {
    preview.value = null;
    message.value = "";
  },
  { deep: true },
);

function boundRateCard() {
  const edited = card.value;
  if (!edited) return edited;
  return {
    ...edited,
    scope: {
      ...edited.scope,
      providerId: props.detail.providerId,
      offeringId: props.detail.offeringId,
      operation: entry.value.operation,
      protocol: activeProtocol.value,
      upstreamModelId: props.detail.modelId,
      planKey: planKey.value ?? entry.value.ratePlanKey,
    },
  };
}

function draft(): SaveModelDraftRequest {
  const endpointSelection =
    selection.value !== undefined
      ? selection.value === null
        ? null
        : { endpoints: selection.value }
      : props.typeDraft && support.value.mode === "custom"
        ? { endpoints: chosen.value }
        : undefined;

  return {
    ...command(),
    target: activeTarget.value,
    ...(imported.value && { matchId: imported.value.matchId }),
    scope: props.scope,
    ...(endpointSelection !== undefined ? { endpointSelection } : {}),
    ...(props.typeDraft ? { modelType: modelType.value } : {}),
    operation: entry.value.operation,
    ioProfile: entry.value.ioProfile,
    expectedPackRevision: packRevision.value,
    changes: Object.values(edits.value),
    parameterChanges: Object.values(params.value),
    priceChanges: Object.values(prices.value),
    ...(serverToolDraft.value !== undefined
      ? { serverToolCalling: serverToolDraft.value }
      : {}),
    ...(planKey.value !== undefined ? { ratePlanKey: planKey.value } : {}),
    ...(card.value !== undefined ? { rateCard: boundRateCard() } : {}),
    ...(activeTarget.value === "shared"
      ? { family: effectiveSharedFamilyPayload.value }
      : {}),
    ...(preset.value !== undefined ? { presetKey: preset.value } : {}),
    ...(overRemote.value !== undefined ? { presetOverRemote: overRemote.value } : {}),
  };
}

function report(e: PublicError) {
  error.value = e;
  const path = e.fields?.[0]?.path ?? "";
  if (path.includes("price") || path.includes("rateCard")) tab.value = "prices";
  else if (path.includes("parameter") || Object.hasOwn(params.value, path))
    tab.value = "parameters";
  else if (
    path.startsWith("serverToolCalling") ||
    Object.hasOwn(edits.value, path) ||
    path.includes("changes") ||
    path.includes("preset") ||
    path.includes("family")
  )
    tab.value = "facts";
  void nextTick(() => {
    const allFields = Array.from(
      form.value?.querySelectorAll<HTMLElement>("[data-field]") ?? [],
    );
    const exactMatch = path ? allFields.find(el => el.dataset.field === path) : undefined;
    const index = Number(path.match(/(?:changes|Changes)\[?\.?([0-9]+)/)?.[1]);
    const key = path.startsWith("serverToolCalling")
      ? "serverToolCalling"
      : path.includes("parameter")
        ? (Object.values(params.value)[index]?.field ?? path.split(".").at(-1))
        : path.includes("price")
          ? Object.values(prices.value)[index]?.key.kind
          : (Object.values(edits.value)[index]?.field ?? path.split(".").at(-1));
    const targetEl =
      exactMatch ?? (key ? allFields.find(el => el.dataset.field === key) : undefined);
    if (targetEl) {
      let ancestor = targetEl.parentElement?.closest<HTMLElement>("[data-collapsible]");
      while (ancestor) {
        if (ancestor.dataset.open === "false") {
          ancestor
            .querySelector<HTMLButtonElement>(
              ":scope > .collapsible-header-row > .collapsible-trigger",
            )
            ?.click();
        }
        ancestor = ancestor.parentElement?.closest<HTMLElement>("[data-collapsible]");
      }
      targetEl.querySelector<HTMLElement>("input,select,button")?.focus();
    } else form.value?.querySelector<HTMLElement>("[role=alert]")?.focus();
  });
}

async function save() {
  if (busy.value || stale.value || locked.value) return false;
  if (Array.isArray(selection.value) && !chosen.value.length) return false;
  if (!inputs.value.length || !outputs.value.length) {
    tab.value = "facts";
    report({
      code: "validation",
      message: "输入与输出模态各至少保留一项",
      retryable: false,
    });
    return false;
  }
  pendingAction.value = "save";
  error.value = null;
  try {
    const r = await service.saveModelDraft(draft());
    if (!alive) return false;
    if (!r.ok) {
      report(r.error);
      emit("reload");
      return false;
    }
    discard();
    baseline.value = r.value.settingsRevision;
    message.value = "配置已保存";
    emit("saved");
    return true;
  } catch (e) {
    if (alive)
      report({
        message: e instanceof Error ? e.message : "保存失败",
        code: "error",
        retryable: true,
      });
    return false;
  } finally {
    pendingAction.value = null;
  }
}

function closeDecision(ok: boolean) {
  leaveOpen.value = false;
  decide?.(ok);
  decide = undefined;
}

async function applyOverRemote() {
  if (busy.value || stale.value || locked.value || dirty.value) return;
  pendingAction.value = "save";
  error.value = null;
  try {
    const r = await service.saveModelDraft({
      ...command(),
      target: activeTarget.value,
      scope: props.scope,
      operation: entry.value.operation,
      ioProfile: entry.value.ioProfile,
      expectedPackRevision: packRevision.value,
      changes: [],
      priceChanges: [],
      parameterChanges: [],
      ...(activeTarget.value === "shared"
        ? { family: effectiveSharedFamilyPayload.value }
        : {}),
      applyPresetOverRemote: true,
    });
    if (!alive) return;
    overRemoteOpen.value = false;
    if (!r.ok) {
      report(r.error);
      emit("reload");
      return;
    }
    baseline.value = r.value.settingsRevision;
    message.value = "已改用型号预置的取值";
    emit("saved");
  } catch (e) {
    if (alive) {
      overRemoteOpen.value = false;
      report({
        message: e instanceof Error ? e.message : "保存失败",
        code: "error",
        retryable: true,
      });
    }
  } finally {
    pendingAction.value = null;
  }
}

function mayLeave(): Promise<boolean> {
  if (!dirty.value) return Promise.resolve(true);
  if (leaveOpen.value || busy.value) return Promise.resolve(false);
  leaveOpen.value = true;
  return new Promise(resolve => (decide = resolve));
}
async function cancelTypeDraft() {
  if (await maySwitchType()) emit("cancelType");
}
function maySwitchType() {
  return dirtyCount.value ===
    Number(!!props.typeDraft) + Number(selection.value !== undefined)
    ? Promise.resolve(!busy.value)
    : mayLeave();
}
defineExpose({ mayLeave, maySwitchType, dirty });
onBeforeUnmount(() => {
  alive = false;
  closeDecision(false);
});

async function previewDraft() {
  if (busy.value) return;
  const rev =
    support.value.compatibleEndpoints.find(e => e.protocol === activeProtocol.value)
      ?.bindingRevision ??
    props.accountCatalog.endpoints.find(e => e.protocol === activeProtocol.value)
      ?.bindingRevision;
  if (!rev) return;
  pendingAction.value = "preview";
  error.value = null;
  const p = { ...defaults.value.parameters };
  for (const v of Object.values(params.value))
    Object.assign(p, { [v.field]: v.operation === "set" ? v.value : null });
  try {
    const r = await service.previewRequest({
      ...context.value,
      expectedBindingRevision: rev,
      expectedSettingsRevision: baseline.value,
      selection: {
        providerId: props.detail.providerId,
        accountId: props.detail.accountId,
        protocol: activeProtocol.value,
        modelId: props.detail.modelId,
      },
      operation: entry.value.operation,
      parameters: p,
      draft: draft(),
    });
    if (!alive) return;
    if (!r.ok) report(r.error);
    else preview.value = r.value;
  } finally {
    pendingAction.value = null;
  }
}
</script>

<template>
  <section ref="form" class="graph-card graph-editor">
    <header class="editor-header">
      <div class="editor-header-copy">
        <p v-if="editorBreadcrumb" class="editor-breadcrumb">{{ editorBreadcrumb }}</p>
        <div class="editor-title-row">
          <ProviderMark
            :name="effectiveFamilyName || providerName || detail.providerId"
            :icon="
              resolveModelIconMeta(
                { familyIconKey: effectiveFamilyIconKey },
                providerIcon,
              )
            "
            size="sm" />
          <h2>{{ detail.displayName }}</h2>
        </div>
        <div class="editor-subtitle-row">
          <code v-if="detail.displayName !== detail.modelId" class="model-id-code">{{
            detail.modelId
          }}</code>
          <span class="subtle-tag">{{
            unverified ? "待核实" : typeLabels[modelType]
          }}</span>
          <ModalityIcons :inputs="inputs" :outputs="outputs" :unknown="unverified" />
          <span v-if="!unverified && fact('asyncMode') !== 'sync'" class="subtle-tag"
            >异步 · {{ valueLabels[String(fact("asyncMode"))] }}</span
          >
        </div>
      </div>
      <div v-if="removable" class="editor-header-actions">
        <ActionButton
          variant="outline"
          size="sm"
          icon="trash"
          danger
          :loading="removeBusy"
          loading-label="移除中…"
          :disabled="busy"
          @click="emit('removeManual')">
          移除手工登记
        </ActionButton>
      </div>
    </header>

    <div
      v-if="detail.catalogAnomaly && !typeDraft"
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
      class="editor-type"
      required
      label="模型类型"
      :dirty="typeDraft"
      :source="typeSource"
      :tone="tone(typeSource)"
      :resettable="typeDraft && !busy && !locked"
      @reset="cancelTypeDraft">
      <RichSelect
        required
        :model-value="unverified ? '' : modelType"
        :options="typeOptions ?? [{ value: modelType, label: typeLabels[modelType] }]"
        placeholder="请先选择模型类型"
        :disabled="locked || busy"
        @select="emit('selectType', $event as ModelType)" />
    </ConfigField>

    <div v-if="unverified" class="match-prompt">
      <ActionButton
        variant="outline"
        size="sm"
        :loading="matching"
        loading-label="匹配中…"
        :disabled="locked || busy || stale || matching"
        @click="matchCatalog"
        >从 OpenRouter 匹配</ActionButton
      >
      <span v-if="matchNote" role="status">{{ matchNote }}</span>
    </div>

    <FormDialog
      v-if="candidates.length"
      title="选择 OpenRouter 型号"
      @close="candidates = []">
      <p>
        {{
          unverified
            ? "确认来源类型后预览模型配置。"
            : "请选择完整 ID 与当前模型一致的记录。"
        }}
      </p>
      <button
        v-for="candidate in candidates"
        :key="candidate.matchId"
        class="match-choice"
        type="button"
        @click="applyMatch(candidate)">
        <strong>{{ candidate.displayName }}</strong>
        <code>{{ candidate.modelId }}</code>
        <span>{{
          candidate.modelTypes.map(t => typeLabels[t]).join("、") || "待核实"
        }}</span>
      </button>
      <footer>
        <button class="outline-action" @click="candidates = []">取消</button>
      </footer>
    </FormDialog>

    <template v-if="!unverified">
      <CollapsiblePanel
        v-if="compatibleEndpoints.length"
        class="endpoint-choices"
        variant="subtle"
        title="支持的协议端点">
        <template #summary>
          {{ selectionMode }} · 已选 {{ chosen.length }} 项
          <span v-if="!chosen.length" role="alert">至少选择一个协议端点</span>
          <span v-else-if="staleEndpoints" role="status">
            部分已保存端点的绑定已失效，请重新选择。
          </span>
        </template>
        <fieldset aria-label="支持的协议端点" :disabled="locked || busy || stale">
          <button
            v-if="
              selection !== null && (selection !== undefined || support.mode === 'custom')
            "
            type="button"
            class="link-action"
            @click="selection = null">
            恢复目录默认
          </button>
          <div v-for="group in endpointGroups" :key="group" class="choice-row">
            <strong>{{ protocolFamilyLabel(group) }}</strong>
            <label
              v-for="ep in compatibleEndpoints.filter(e => e.protocolFamily === group)"
              :key="ep.protocol">
              <input
                type="checkbox"
                :checked="chosen.includes(ep.protocol)"
                @change="toggleEndpoint(ep.protocol)" />
              {{ endpointLabel(ep.protocol) }}
              <small
                v-if="
                  support.autoAvailableEndpoints.some(e => e.protocol === ep.protocol)
                ">
                目录默认
              </small>
              <small v-else>手动可选</small>
            </label>
          </div>
        </fieldset>
      </CollapsiblePanel>

      <div
        v-if="targetBarEndpoints.length"
        class="editor-endpoint-bar"
        role="group"
        aria-label="当前编辑范围">
        <span class="endpoint-bar-label">当前编辑范围</span>
        <div class="endpoint-switcher">
          <button
            type="button"
            class="endpoint-chip"
            :aria-pressed="editTarget === 'shared'"
            :disabled="busy"
            @click="switchEditTarget('shared')">
            <span>全部已选端点（公共配置）</span>
          </button>
          <button
            v-for="ep in targetBarEndpoints"
            :key="ep.protocol"
            type="button"
            class="endpoint-chip"
            :aria-pressed="editTarget === ep.protocol"
            :disabled="busy"
            @click="switchEditTarget(ep.protocol)">
            <span>{{ ep.label }}</span>
            <span
              v-if="ep.overridden"
              class="endpoint-dot is-configured"
              title="存在端点专属覆盖" />
          </button>
        </div>
        <p v-if="editTarget !== 'shared'" class="setting-hint target-scope-hint">
          当前仅修改「{{
            endpointLabel(editTarget)
          }}」的端点专属覆盖；未覆盖字段自动继承公共配置。
        </p>
      </div>

      <nav class="editor-tabs" aria-label="模型配置页签">
        <button
          v-for="t in tabs"
          :key="t.id"
          type="button"
          :aria-pressed="tab === t.id"
          @click="tab = t.id">
          <span>{{ t.label }}</span>
          <span
            v-if="tabDirtyCount(t.id)"
            class="tab-dirty-dot"
            :title="`已改 ${tabDirtyCount(t.id)} 项`" />
        </button>
      </nav>

      <fieldset class="plain-fields editor-body">
        <!-- ── 页签 1：能力与限制 ──────────────────────────────────────────── -->
        <template v-if="tab === 'facts'">
          <section class="editor-section preset-bar">
            <ConfigField
              label="参考型号"
              data-field="presetKey"
              :dirty="preset !== undefined"
              :hint="
                pendingAction === 'inherit'
                  ? '正在读取继承值…'
                  : entry.presetPrefixMatch && preset === entry.presetKey
                    ? '按模型 ID 前缀匹配，请确认参考型号并保存。'
                    : '未手工覆盖的字段将继承所选参考型号的预置能力。'
              ">
              <RichSelect
                :model-value="
                  preset === undefined ? (entry.presetKey ?? '') : (preset ?? '')
                "
                :options="presetOptions"
                placeholder="自动匹配"
                search-placeholder="搜索参考型号"
                searchable
                :disabled="locked || busy"
                @select="previewInheritance($event || null)" />
              <ActionButton
                class="match-router"
                variant="outline"
                size="sm"
                :loading="matching"
                loading-label="匹配中…"
                :disabled="locked || busy || stale || matching"
                @click="matchCatalog"
                >从 OpenRouter 匹配</ActionButton
              >
              <ActionButton
                class="preset-over-remote"
                variant="outline"
                size="sm"
                :disabled="!!overRemoteDisabled"
                :title="overRemoteDisabled"
                @click="overRemoteOpen = true">
                覆盖远端目录
              </ActionButton>
            </ConfigField>

            <ConfigField
              label="模型家族"
              data-field="family"
              :dirty="familyDraft !== undefined"
              :source="familyFieldSource"
              :tone="tone(familyFieldSource)"
              :disabled="editTarget !== 'shared' || locked || busy"
              :resettable="familyResettable"
              :hint="
                editTarget !== 'shared'
                  ? '模型家族为模型级属性，请切换至公共配置修改。'
                  : '仅用于手动覆盖模型家族与图标展示；切换参考型号不会修改已指定的家族。'
              "
              @reset="resetFamily">
              <RichSelect
                :model-value="familySelectValue"
                :options="familySelectOptions"
                placeholder="自动匹配"
                search-placeholder="搜索模型家族"
                searchable
                :disabled="editTarget !== 'shared' || locked || busy"
                @select="selectFamily" />
            </ConfigField>

            <div v-if="matchFeedback" class="match-feedback-card" role="status">
              <div class="match-feedback-head">
                <strong>
                  {{
                    matchFeedback.filled
                      ? "已从 OpenRouter 填入草稿"
                      : "OpenRouter 未发现新的可填充字段"
                  }}
                </strong>
                <code>{{ matchFeedback.modelId }}</code>
              </div>
              <ul v-if="matchFeedback.skipped.length" class="match-skipped-list">
                <li v-for="(item, idx) in matchFeedback.skipped" :key="idx">
                  <span class="skipped-field-label">{{ item.label }}</span>
                  <span class="skipped-field-reason">{{ item.reason }}</span>
                </li>
              </ul>
            </div>
            <p v-else-if="matchNote" class="setting-hint match-note" role="status">
              {{ matchNote }}
            </p>
            <p v-else-if="savedMatches.length" class="setting-hint match-note">
              已同步 OpenRouter 参考 · {{ savedMatches.join("、") }}
            </p>
          </section>

          <component
            :is="group.fold ? CollapsiblePanel : 'section'"
            v-for="group in groups"
            :key="group.title"
            :class="{ 'editor-section': !group.fold }"
            :title="group.fold ? group.title : undefined">
            <h3 v-if="!group.fold">{{ group.title }}</h3>
            <div
              class="editor-two-col"
              :class="{
                'editor-collapsible-body': group.fold,
                'editor-modalities': group.keys.includes('inputModalities'),
              }">
              <ConfigField
                v-if="group.keys.includes('outputModalities')"
                label="主输出"
                source="类型固定"
                tone="neutral"
                disabled
                data-field="primaryOutput">
                <input disabled :value="modalityLabels[primary.primaryOutput]" />
              </ConfigField>
              <template v-for="k in group.keys" :key="k">
                <div
                  :data-field="k"
                  :class="{
                    'editor-wide': [
                      'effortLevels',
                      'unsupportedParameters',
                      'operations',
                    ].includes(k),
                  }">
                  <ConfigField
                    :label="factLabels[k]"
                    :required="modalityFields.includes(k)"
                    :group="
                      modalityFields.includes(k) ||
                      k === 'effortLevels' ||
                      k === 'unsupportedParameters'
                    "
                    :source="fieldSource(k)"
                    :tone="tone(fieldSource(k))"
                    :details="factDetails(k)"
                    :dirty="
                      pending(k) ||
                      (k === 'vision' && pending('inputModalities')) ||
                      (k === 'operations' && typeDraft)
                    "
                    :disabled="disabled(k)"
                    :unknownable="canUnknown(k)"
                    :resettable="resettable(k)"
                    :hint="
                      k === 'operations'
                        ? Object.hasOwn(own.facts, k)
                          ? '旧版本在此保存过「支持的操作」，可重置。'
                          : '支持的操作跟随模型类型，不能直接修改。'
                        : undefined
                    "
                    @unknown="setFact(k, unknownValue(k))"
                    @reset="reset(k)">
                    <ModalityIcons
                      v-if="k === 'inputModalities' || k === 'outputModalities'"
                      :inputs="inputs"
                      :outputs="outputs"
                      :side="k === 'inputModalities' ? 'input' : 'output'"
                      editable
                      :disabled="disabled(k)"
                      @toggle="toggleModality" />
                    <template v-else-if="supportFields.includes(k)">
                      <input
                        type="checkbox"
                        :checked="fact(k) === 'supported'"
                        :indeterminate="fact(k) == null || fact(k) === 'unknown'"
                        :disabled="disabled(k)"
                        @change="
                          setFact(
                            k,
                            ($event.target as HTMLInputElement).checked
                              ? 'supported'
                              : 'unsupported',
                          )
                        " />
                      <span>{{ formatFact(k, fact(k)) }}</span>
                    </template>
                    <input
                      v-else-if="readonlyFact(k)"
                      class="readonly-value"
                      disabled
                      :value="formatFact(k, fact(k))" />
                    <input
                      v-else-if="capacity.includes(k)"
                      type="number"
                      min="1"
                      step="1"
                      :disabled="disabled(k)"
                      :value="fact(k) ?? ''"
                      placeholder="未知"
                      @input="setFact(k, val($event) ? Number(val($event)) : null)" />
                    <TagToggleGroup
                      v-else-if="k === 'effortLevels' || k === 'unsupportedParameters'"
                      :values="listValue(k)"
                      :options="listOptions(k)"
                      :disabled="disabled(k)"
                      @toggle="pickList(k, $event)" />
                    <RichSelect
                      v-else
                      :model-value="String(fact(k) ?? '')"
                      :options="
                        k === 'defaultEffort'
                          ? defaultEffortOptions
                          : factChoiceOptions(k)
                      "
                      :disabled="disabled(k)"
                      @select="setFact(k, $event || null)" />
                  </ConfigField>
                </div>
                <ServerToolCallingEditor
                  v-if="k === 'toolCalling' && modelType === 'text-llm'"
                  :view="serverToolView"
                  :draft="serverToolDraft"
                  :edit-target="editTarget"
                  :available-protocols="availableChatProtocols"
                  :disabled="locked || busy"
                  :source="serverToolSource"
                  :tone="tone(serverToolSource)"
                  :dirty="serverToolDraft !== undefined"
                  :resettable="serverToolResettable"
                  @update:draft="serverToolDraft = $event"
                  @reset="resetServerToolCalling" />
              </template>
            </div>
          </component>

          <CatalogEvidence :detail="detail" mode="facts" />
        </template>

        <!-- ── 页签 2：调用参数 ────────────────────────────────────────────── -->
        <template v-if="tab === 'parameters'">
          <section
            v-for="group in parameterGroups"
            :key="group.title"
            class="editor-section">
            <h3>{{ group.title }}</h3>
            <div class="editor-two-col">
              <div v-for="k in group.keys" :key="k" :data-field="k">
                <ConfigField
                  :label="
                    k === 'format'
                      ? formatParameterLabel(modelType)
                      : (parameterLabels[k] ?? k)
                  "
                  :source="parameterSource(k)"
                  :tone="tone(parameterSource(k))"
                  :dirty="!!params[k]"
                  :disabled="paramDisabled(k)"
                  :resettable="
                    !locked && !busy && (Object.hasOwn(own.parameters, k) || !!params[k])
                  "
                  :unknownable="k !== 'thinkingEnabled' && parameter(k) != null"
                  :hint="paramHint(k)"
                  @reset="resetParam(k)"
                  @unknown="setParam(k, '')">
                  <input
                    v-if="paramDisabled(k) && !locked && !busy"
                    disabled
                    :value="
                      k === 'thinkingEnabled'
                        ? thinkingChecked
                          ? '开启'
                          : '关闭'
                        : (parameter(k) ?? '协议默认')
                    " />
                  <RichSelect
                    v-else-if="k === 'thinkingEnabled'"
                    :model-value="String(thinkingChecked)"
                    :options="[
                      { value: 'true', label: '开启' },
                      { value: 'false', label: '关闭' },
                    ]"
                    :disabled="paramDisabled(k)"
                    @select="
                      params.thinkingEnabled = {
                        field: k,
                        operation: 'set',
                        value: $event === 'true',
                      }
                    " />
                  <RichSelect
                    v-else-if="paramChoices(k).length"
                    :model-value="String(parameter(k) ?? '')"
                    :options="
                      k === 'effort' ? effortChoiceOptions : paramChoiceOptions(k)
                    "
                    :disabled="paramDisabled(k)"
                    @select="setParam(k, $event)" />
                  <input
                    v-else
                    :type="numeric(k) ? 'number' : 'text'"
                    :min="isCall(k) ? 1 : parameterSpec(k)?.minimum"
                    :max="parameterSpec(k)?.maximum"
                    :step="isCall(k) || parameterSpec(k)?.type === 'integer' ? 1 : 'any'"
                    :value="parameter(k) ?? ''"
                    :disabled="paramDisabled(k)"
                    :placeholder="isCall(k) ? '未设置' : paramPlaceholder(k)"
                    @input="setParam(k, val($event))" />
                </ConfigField>
              </div>
            </div>
          </section>
        </template>

        <!-- ── 页签 3：价格 ────────────────────────────────────────────────── -->
        <template v-if="tab === 'prices'">
          <section class="editor-section">
            <div class="section-head-row">
              <h3>生效基础单价</h3>
              <span class="setting-hint">留空表示未知，允许填写 0 表示免费</span>
            </div>
            <div class="editor-two-col price-meta-grid">
              <ConfigField label="接入方案 / 套餐">
                <input
                  :disabled="locked || busy"
                  list="model-rate-plans"
                  :value="planKey ?? entry.ratePlanKey ?? 'default'"
                  placeholder="default"
                  @change="switchPlan($event)" />
              </ConfigField>
              <ConfigField label="基础报价币种">
                <input
                  v-model.trim="currency"
                  maxlength="3"
                  :disabled="locked || busy"
                  list="price-currencies"
                  placeholder="USD" />
              </ConfigField>
            </div>
            <datalist id="model-rate-plans">
              <option value="default" />
              <option
                v-for="id in Object.keys(defaults.rateCards ?? {})"
                :key="id"
                :value="id" />
            </datalist>
            <datalist id="price-currencies">
              <option>USD</option>
              <option>CNY</option>
              <option>EUR</option>
            </datalist>

            <div class="editor-two-col">
              <div v-for="k in priceKinds" :key="k" :data-field="k">
                <ConfigField
                  :label="priceLabel(k)"
                  :tone="tone(priceRow(k).source)"
                  :unknownable="!locked && !busy && priceRow(k).value != null"
                  :unit="currency || 'USD'"
                  :source="priceRow(k).source"
                  :dirty="!!priceRow(k).change"
                  :resettable="
                    !locked && !busy && (priceRow(k).resettable || !!priceRow(k).change)
                  "
                  @unknown="setPrice(k, '')"
                  @reset="resetPrice(k)">
                  <input
                    :disabled="locked || busy"
                    inputmode="decimal"
                    :value="priceRow(k).value ?? ''"
                    placeholder="未知"
                    @input="setPrice(k, val($event))" />
                </ConfigField>
              </div>
            </div>

            <CollapsiblePanel
              v-if="referencePrices.length"
              variant="subtle"
              title="型号原厂参考价"
              :summary="referencePrices.length + ' 项'">
              <table class="mini-price-table">
                <thead>
                  <tr>
                    <th>类型</th>
                    <th>金额</th>
                    <th>单位</th>
                    <th>档位</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="p in referencePrices" :key="priceId(p)">
                    <td>{{ priceKindLabels[p.kind] ?? p.kind }}</td>
                    <td>{{ p.amount }} {{ p.currency }}</td>
                    <td>{{ p.unit }}</td>
                    <td>{{ p.tier ?? "默认" }}</td>
                  </tr>
                </tbody>
              </table>
            </CollapsiblePanel>

            <CollapsiblePanel
              v-if="remainingPrices.length"
              variant="subtle"
              title="其他已保存报价"
              :summary="
                remainingPrices.length + ' 项（带时长缓存 / 分档 / 其他币种按原样保留）'
              ">
              <table class="mini-price-table">
                <thead>
                  <tr>
                    <th>类型</th>
                    <th>金额</th>
                    <th>单位</th>
                    <th>条件</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="p in remainingPrices" :key="priceId(p.key)">
                    <td>{{ priceKindLabels[p.key.kind] ?? p.key.kind }}</td>
                    <td>{{ p.amount.value ?? "未知" }} {{ p.key.currency }}</td>
                    <td>{{ p.key.unit }}</td>
                    <td>
                      {{
                        [
                          p.key.tier,
                          p.key.durationSeconds ? p.key.durationSeconds + " 秒" : null,
                        ]
                          .filter(Boolean)
                          .join(" · ") || "默认"
                      }}
                    </td>
                  </tr>
                </tbody>
              </table>
            </CollapsiblePanel>
          </section>
        </template>
      </fieldset>

      <RateCardEditor
        v-if="tab === 'prices'"
        :value="currentCard"
        :currency="currency"
        :context="context"
        :scope="{
          providerId: detail.providerId,
          offeringId: detail.offeringId,
          protocol: activeProtocol,
          operation: entry.operation,
          upstreamModelId: detail.modelId,
          planKey: planKey ?? entry.ratePlanKey,
        }"
        :readonly="locked || busy"
        :resettable="!!own.rateCard || card !== undefined"
        @change="card = $event" />

      <CatalogEvidence v-if="tab === 'prices'" :detail="detail" mode="prices" />
    </template>

    <CatalogEvidence v-else :detail="detail" mode="all" />

    <p v-if="error" role="alert" tabindex="-1" class="form-message">
      {{ error.message }}
      <span v-for="(f, fi) in error.fields" :key="fi">
        {{ f.path }} · {{ f.message }}</span
      >
    </p>

    <p v-if="stale && dirty" role="status" class="stale-banner">
      <span>配置已在别处更新。</span>
      <button
        type="button"
        class="outline-action compact-btn"
        @click="
          baseline = snapshot.settingsRevision;
          packRevision = snapshot.pack.active;
        ">
        核对最新值并保留草稿
      </button>
    </p>

    <p v-if="locked" class="setting-hint">
      {{
        entry.actions.edit.state === "disabled"
          ? entry.actions.edit.reason
          : "当前范围只读"
      }}
    </p>

    <section
      v-if="preview?.serverTools"
      class="server-tool-preview-card"
      aria-label="服务端工具支持预览">
      <div class="server-tool-preview-head">
        <strong>
          服务端工具支持信息 · {{ endpointLabel(preview.serverTools.protocol) }}
        </strong>
        <span class="subtle-tag">配置支持信息（非已执行调用）</span>
      </div>
      <p class="setting-hint">
        以下说明仅反映当前协议下服务端工具的支持配置，与上游请求体分开展示，不代表已执行工具调用。
      </p>
      <p v-if="!preview.serverTools.enabled" class="setting-hint">
        服务端工具调用已关闭，当前协议无匹配工具。
      </p>
      <template v-else>
        <div class="server-tool-preview-group">
          <span class="server-tool-preview-label">当前协议匹配</span>
          <ul v-if="preview.serverTools.matched.length" class="server-tool-preview-list">
            <li v-for="item in preview.serverTools.matched" :key="item.name">
              <span>
                {{
                  item.description || item.label
                    ? `${item.description || item.label} `
                    : ""
                }}<code>{{ item.name }}</code
                >{{ item.standardName ? ` 对应本地 ${item.standardName}` : "" }}
              </span>
              <span class="subtle-tag">
                {{ item.activation === "automatic" ? "自动提供" : "需原生声明" }}
              </span>
            </li>
          </ul>
          <p v-else class="setting-hint">当前协议无匹配的服务端工具。</p>
        </div>
        <div v-if="preview.serverTools.excluded.length" class="server-tool-preview-group">
          <span class="server-tool-preview-label">已排除项</span>
          <ul class="server-tool-preview-list is-excluded">
            <li v-for="item in preview.serverTools.excluded" :key="item.name">
              <span>
                {{
                  item.description || item.label
                    ? `${item.description || item.label} `
                    : ""
                }}<code>{{ item.name }}</code>
              </span>
              <span class="setting-hint">{{ item.reason }}</span>
            </li>
          </ul>
        </div>
      </template>
    </section>

    <pre v-if="preview" class="request-preview-box">{{
      JSON.stringify(preview, null, 2)
    }}</pre>

    <footer class="editor-sticky-footer">
      <div class="footer-status">
        <span v-if="dirtyCount" class="dirty-counter">已更改 {{ dirtyCount }} 项</span>
        <span v-else-if="message" role="status" class="saved-notice">{{ message }}</span>
        <span v-else class="clean-notice">当前无未保存更改</span>
      </div>
      <div class="footer-actions">
        <ActionButton
          v-if="!unverified && entry.operation === 'chat'"
          variant="outline"
          :loading="pendingAction === 'preview'"
          loading-label="预览中…"
          :disabled="busy || stale || entry.actions.preview.state !== 'enabled'"
          @click="previewDraft">
          预览请求
        </ActionButton>
        <button
          type="button"
          class="outline-action"
          :disabled="!dirty || busy"
          @click="
            discard();
            if (typeDraft) emit('cancelType');
          ">
          放弃草稿
        </button>
        <ActionButton
          variant="primary"
          :loading="pendingAction === 'save'"
          loading-label="保存中…"
          :disabled="!dirty || busy || stale || locked"
          @click="save">
          保存配置
        </ActionButton>
      </div>
    </footer>

    <FormDialog
      v-if="leaveOpen"
      title="离开前保存模型配置？"
      @close="closeDecision(false)">
      <p>{{ detail.displayName }} 有 {{ dirtyCount }} 项未保存的修改。</p>
      <footer>
        <button @click="closeDecision(false)">继续编辑</button>
        <button
          @click="
            discard();
            closeDecision(true);
          ">
          放弃修改
        </button>
        <button
          class="primary-action"
          :disabled="busy || locked || stale"
          @click="
            async () => {
              const ok = await save();
              closeDecision(ok);
            }
          ">
          保存并离开
        </button>
      </footer>
    </FormDialog>

    <FormDialog
      v-if="overRemoteOpen"
      title="覆盖远端目录"
      @close="overRemoteOpen = false">
      <p>
        参考型号 {{ presetLabel }} 的以下字段将改用型号预置的取值，替换远端目录的取值。
      </p>
      <table class="mini-price-table over-remote-table">
        <thead>
          <tr>
            <th>字段</th>
            <th>远端目录</th>
            <th>型号预置</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="k in overRemoteOptions" :key="k">
            <td>{{ factLabels[k] }}</td>
            <td>{{ formatFact(k, entry.fields[k].value) }}</td>
            <td class="is-target">
              {{ formatFact(k, entry.presetOverRemoteOptions[k]) }}
            </td>
          </tr>
        </tbody>
      </table>
      <ul class="dialog-notes">
        <li>仅替换以上字段，使用本次保存的参考型号快照。后续预置更新不会改写这些值。</li>
        <li>
          之后可以点击字段来源标签，选择「重置」，逐个改回远端目录的取值；本操作没有整体回退。
        </li>
      </ul>
      <footer>
        <button @click="overRemoteOpen = false">取消</button>
        <button
          class="primary-action"
          :disabled="busy || locked || stale || dirty || !overRemoteOptions.length"
          @click="applyOverRemote">
          确认覆盖
        </button>
      </footer>
    </FormDialog>
  </section>
</template>
