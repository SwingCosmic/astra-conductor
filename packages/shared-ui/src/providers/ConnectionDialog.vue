<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import FormDialog from "../components/FormDialog.vue";
import ConfigField from "../components/ConfigField.vue";
import ProviderMark from "../components/ProviderMark.vue";
import { ICON_ASSET_META } from "../presentation";
import {
  modelEndpointDescriptor,
  type CommandContext,
  type EndpointProtocol,
  type ModelRouteInput,
  type OfferingRouteConfig,
  type OfferingRoutePreset,
  type ProtocolFamily,
} from "@astra-conductor/contract/common";
import { useProviderService } from "../ports/services";
import "../styles/patterns/dialog.scss";

const props = defineProps<{
  context: CommandContext;
  accountId?: string;
  providerId?: string;
  offeringId?: string;
  offeringLabel?: string;
  routeConfig?: OfferingRouteConfig;
}>();

const defaultLegacyProtocols: readonly EndpointProtocol[] = [
  "openai-chat",
  "openai-responses",
  "anthropic-messages",
];
const familyLabels: Record<ProtocolFamily, string> = {
  openai: "OpenAI 协议族",
  anthropic: "Anthropic 协议族",
  gemini: "Gemini 协议族",
  "grok-video": "Grok Video 协议族",
  cohere: "Cohere 协议族",
  jev: "Jev Decision 协议族",
};
const familyExamples: Record<ProtocolFamily, string> = {
  openai: "https://api.openai.com/v1",
  anthropic: "https://api.anthropic.com/v1",
  gemini: "https://generativelanguage.googleapis.com/v1beta",
  "grok-video": "https://api.x.ai/v1",
  cohere: "https://api.cohere.com/v2",
  jev: "https://api.typesafe.ai/v1",
};
const dnsLabelPattern = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

const configuredOffering = computed(
  () => !!props.offeringId && props.offeringId !== "compatible-api-key",
);
const providerIdentity = () =>
  configuredOffering.value
    ? { providerId: props.providerId, offeringId: props.offeringId }
    : {};

const routePresets = computed<readonly OfferingRoutePreset[]>(
  () => props.routeConfig?.routePresets ?? [],
);
const hasRoutePresets = computed(() => routePresets.value.length > 0);
const isPresetOnly = computed(() => props.routeConfig?.mode === "preset-only");
const editableRoutes = computed(() =>
  props.routeConfig ? props.routeConfig.mode === "editable" : !configuredOffering.value,
);
const submitsRoutes = computed(() => editableRoutes.value || isPresetOnly.value);
const groupByFamily = computed(() => Boolean(props.routeConfig?.groupByFamily));
const allowKeyReuseAcrossPresets = computed(() =>
  Boolean(props.routeConfig?.allowKeyReuseAcrossPresets),
);

interface AddressGroupOption {
  group: string;
  label: string;
  iconKey?: string;
  hint?: string;
  disabled: boolean;
}

interface RegionOption {
  region: string;
  label: string;
  hint?: string;
  disabled: boolean;
  preset: OfferingRoutePreset;
}

const addressGroups = computed<AddressGroupOption[]>(() => {
  const byGroup = new Map<string, OfferingRoutePreset[]>();
  for (const preset of routePresets.value) {
    const list = byGroup.get(preset.group) ?? [];
    list.push(preset);
    byGroup.set(preset.group, list);
  }
  return [...byGroup.entries()].map(([group, presets]) => {
    const first = presets[0]!;
    const allDisabled = presets.every(p => Boolean(p.disabled || p.groupDisabled));
    return {
      group,
      label: first.groupLabel,
      iconKey: first.groupIconKey,
      hint: first.groupHint ?? first.hint,
      disabled: Boolean(first.groupDisabled || allDisabled),
    };
  });
});

const selectedGroup = ref("");
const selectedRegion = ref("");
const workspaceHost = ref("");
const manualEdited = ref(false);
const pendingSwitch = ref<{ group: string; region: string } | null>(null);
const presetNotice = ref("");
const unmatchedSavedNotice = ref("");
const savedPresetKey = ref<string | null>(null);
const savedHost = ref<string | null>(null);

const regionOptions = computed<RegionOption[]>(() => {
  if (!hasRoutePresets.value) return [];
  return routePresets.value
    .filter(preset => preset.group === selectedGroup.value)
    .map(preset => ({
      region: preset.region,
      label: preset.regionLabel,
      hint: preset.regionHint,
      disabled: Boolean(preset.disabled || preset.regionDisabled),
      preset,
    }));
});

const showRegionSelector = computed(() => regionOptions.value.length > 1);

const selectedAddressOption = computed(
  () => addressGroups.value.find(item => item.group === selectedGroup.value) ?? null,
);

const selectedRegionOption = computed(
  () => regionOptions.value.find(item => item.region === selectedRegion.value) ?? null,
);

const selectedPreset = computed<OfferingRoutePreset | null>(() => {
  if (!hasRoutePresets.value) return null;
  return (
    routePresets.value.find(
      preset =>
        preset.group === selectedGroup.value && preset.region === selectedRegion.value,
    ) ?? null
  );
});

const allowedProtocols = computed<readonly EndpointProtocol[]>(() => {
  if (selectedPreset.value) {
    return selectedPreset.value.routes.map(route => route.protocol);
  }
  return props.routeConfig?.allowedProtocols.length
    ? props.routeConfig.allowedProtocols
    : defaultLegacyProtocols;
});

interface ProtocolItem {
  protocol: EndpointProtocol;
  label: string;
  example: string;
}
interface ProtocolFamilyGroup {
  family: ProtocolFamily;
  label: string;
  example: string;
  protocols: { protocol: EndpointProtocol; label: string }[];
}

function isValidWorkspaceHostForSuffix(host: string, suffix: string): boolean {
  const normalized = host.trim().toLowerCase();
  if (!normalized || /[\s/:@?#{}]/.test(normalized)) return false;
  const suffixWithDot = `.${suffix.toLowerCase()}`;
  if (!normalized.endsWith(suffixWithDot)) return false;
  const workspaceId = normalized.slice(0, -suffixWithDot.length);
  return dnsLabelPattern.test(workspaceId);
}

const workspaceHostTrimmed = computed(() => workspaceHost.value.trim().toLowerCase());

const workspaceHostRequired = computed(() =>
  Boolean(
    editableRoutes.value &&
      selectedPreset.value?.workspaceHostSuffix &&
      !selectedPreset.value.defaultHost,
  ),
);

const workspaceHostError = computed(() => {
  const suffix = selectedPreset.value?.workspaceHostSuffix;
  if (!editableRoutes.value || !suffix) return "";
  if (!workspaceHostTrimmed.value) {
    return workspaceHostRequired.value
      ? `该地域必须填写业务空间专属主机（格式：{WorkspaceId}.${suffix}）`
      : "";
  }
  if (!isValidWorkspaceHostForSuffix(workspaceHostTrimmed.value, suffix)) {
    return `专属主机格式无效，需为单级业务空间标识加 .${suffix}（不含协议头、路径或端口）`;
  }
  return "";
});

const effectivePresetHost = computed(() => {
  const preset = selectedPreset.value;
  if (!preset) return "";
  if (
    editableRoutes.value &&
    preset.workspaceHostSuffix &&
    workspaceHostTrimmed.value &&
    isValidWorkspaceHostForSuffix(workspaceHostTrimmed.value, preset.workspaceHostSuffix)
  ) {
    return workspaceHostTrimmed.value;
  }
  return preset.defaultHost ?? "";
});

const protocolItems = computed<ProtocolItem[]>(() =>
  allowedProtocols.value.map(protocol => {
    const descriptor = modelEndpointDescriptor(protocol);
    const presetRoute = selectedPreset.value?.routes.find(
      item => item.protocol === protocol,
    );
    const defaultRoute = props.routeConfig?.defaults.find(
      item => item.protocol === protocol,
    );
    const presetExample =
      presetRoute && effectivePresetHost.value
        ? `https://${effectivePresetHost.value}${presetRoute.basePath}`
        : presetRoute?.baseUrl;
    return {
      protocol,
      label: descriptor.label,
      example:
        presetExample ??
        defaultRoute?.baseUrl ??
        familyExamples[descriptor.protocolFamily],
    };
  }),
);

const familyGroups = computed<ProtocolFamilyGroup[]>(() => {
  const groups = new Map<
    ProtocolFamily,
    { protocol: EndpointProtocol; label: string }[]
  >();
  for (const protocol of allowedProtocols.value) {
    const descriptor = modelEndpointDescriptor(protocol);
    const list = groups.get(descriptor.protocolFamily) ?? [];
    list.push({ protocol, label: descriptor.label });
    groups.set(descriptor.protocolFamily, list);
  }
  return [...groups.entries()].map(([family, protocols]) => {
    const presetRoute = selectedPreset.value?.routes.find(item =>
      protocols.some(entry => entry.protocol === item.protocol),
    );
    const defaultRoute = props.routeConfig?.defaults.find(item =>
      protocols.some(entry => entry.protocol === item.protocol),
    );
    const presetExample =
      presetRoute && effectivePresetHost.value
        ? `https://${effectivePresetHost.value}${presetRoute.basePath}`
        : presetRoute?.baseUrl;
    return {
      family,
      label: protocols.length > 1 ? familyLabels[family] : protocols[0]!.label,
      example: presetExample ?? defaultRoute?.baseUrl ?? familyExamples[family],
      protocols,
    };
  });
});

const emit = defineEmits<{ close: []; saved: [] }>();
const service = useProviderService();
const context = { ...props.context };
const name = ref("");
const apiKey = ref("");
const urls = ref<Partial<Record<EndpointProtocol, string>>>({});
const familyUrls = ref<Partial<Record<ProtocolFamily, string>>>({});
const enabledProtocols = ref<Partial<Record<EndpointProtocol, boolean>>>({});
const versions = ref<Partial<Record<EndpointProtocol, string>>>({});
const preservedRoutes = ref<
  Partial<
    Record<
      EndpointProtocol,
      Pick<ModelRouteInput, "requestRule" | "chatOutputLimitField" | "relativePath">
    >
  >
>({});
const revision = ref("");
const reloadNeeded = ref(false);
// Non-localhost HTTP Web hosts also support getRandomValues.
const operationId = Array.from(crypto.getRandomValues(new Uint8Array(16)), n =>
  n.toString(16).padStart(2, "0"),
).join("");
const busy = ref(false);
const error = ref("");
let disposed = false;

function resetRouteInputs(): void {
  const nextUrls: Partial<Record<EndpointProtocol, string>> = {};
  const nextEnabled: Partial<Record<EndpointProtocol, boolean>> = {};
  for (const protocol of allowedProtocols.value) {
    nextUrls[protocol] = "";
    nextEnabled[protocol] = false;
  }
  const nextFamilyUrls: Partial<Record<ProtocolFamily, string>> = {};
  for (const group of familyGroups.value) nextFamilyUrls[group.family] = "";
  urls.value = nextUrls;
  familyUrls.value = nextFamilyUrls;
  enabledProtocols.value = nextEnabled;
  versions.value = {};
  preservedRoutes.value = {};
}

function findDefaultPreset(): OfferingRoutePreset | null {
  if (!hasRoutePresets.value) return null;
  const defaultUrl = props.routeConfig?.defaults[0]?.baseUrl;
  if (defaultUrl) {
    try {
      const defaultHost = new URL(defaultUrl).hostname.toLowerCase();
      const matched = routePresets.value.find(
        preset =>
          !preset.disabled &&
          !preset.groupDisabled &&
          !preset.regionDisabled &&
          preset.defaultHost?.toLowerCase() === defaultHost,
      );
      if (matched) return matched;
    } catch {
      // fall through
    }
  }
  return (
    routePresets.value.find(
      preset => !preset.disabled && !preset.groupDisabled && !preset.regionDisabled,
    ) ??
    routePresets.value[0] ??
    null
  );
}

function syncUrlsFromPreset(
  preset: OfferingRoutePreset,
  options?: { preserveEnabled?: boolean },
): void {
  const prevEnabled = options?.preserveEnabled ? { ...enabledProtocols.value } : null;
  const host =
    editableRoutes.value &&
    preset.workspaceHostSuffix &&
    workspaceHostTrimmed.value &&
    isValidWorkspaceHostForSuffix(workspaceHostTrimmed.value, preset.workspaceHostSuffix)
      ? workspaceHostTrimmed.value
      : (preset.defaultHost ?? "");

  const nextUrls: Partial<Record<EndpointProtocol, string>> = {};
  const nextFamilyUrls: Partial<Record<ProtocolFamily, string>> = {};
  const nextEnabled: Partial<Record<EndpointProtocol, boolean>> = {};
  const nextVersions: Partial<Record<EndpointProtocol, string>> = { ...versions.value };
  const supportedSet = new Set(preset.routes.map(r => r.protocol));

  if (prevEnabled) {
    const dropped = Object.entries(prevEnabled)
      .filter(([proto, active]) => active && !supportedSet.has(proto as EndpointProtocol))
      .map(([proto]) => modelEndpointDescriptor(proto as EndpointProtocol).label);
    if (dropped.length) {
      presetNotice.value = `所选服务地址或地域不支持 ${dropped.join("、")}，已自动取消勾选。`;
    } else {
      presetNotice.value = "";
    }
  } else {
    presetNotice.value = "";
  }

  for (const route of preset.routes) {
    const family = modelEndpointDescriptor(route.protocol).protocolFamily;
    const url = host ? `https://${host}${route.basePath}` : "";
    nextUrls[route.protocol] = url;
    nextFamilyUrls[family] = url;
    nextEnabled[route.protocol] = prevEnabled
      ? prevEnabled[route.protocol] !== false
      : true;
    if (route.protocolVersion && !nextVersions[route.protocol]) {
      nextVersions[route.protocol] = route.protocolVersion;
    }
  }

  urls.value = nextUrls;
  familyUrls.value = nextFamilyUrls;
  enabledProtocols.value = nextEnabled;
  versions.value = nextVersions;
}

function applyDefaults(): void {
  resetRouteInputs();
  if (hasRoutePresets.value) {
    const preset = findDefaultPreset();
    if (preset) {
      selectedGroup.value = preset.group;
      selectedRegion.value = preset.region;
      workspaceHost.value = "";
      manualEdited.value = false;
      syncUrlsFromPreset(preset);
    }
    return;
  }
  if (!editableRoutes.value) return;
  const defaults = props.routeConfig?.defaults ?? [];
  const allowedSet = new Set(allowedProtocols.value);
  for (const group of familyGroups.value) {
    const familyDefaults = defaults.filter(
      item =>
        allowedSet.has(item.protocol) &&
        modelEndpointDescriptor(item.protocol).protocolFamily === group.family,
    );
    if (familyDefaults.length) {
      familyUrls.value[group.family] = familyDefaults[0]!.baseUrl;
      for (const entry of group.protocols) {
        const match = familyDefaults.find(item => item.protocol === entry.protocol);
        enabledProtocols.value[entry.protocol] = Boolean(match);
        if (match) {
          urls.value[entry.protocol] = match.baseUrl;
          if (match.protocolVersion)
            versions.value[entry.protocol] = match.protocolVersion;
        }
      }
    } else {
      for (const entry of group.protocols) {
        enabledProtocols.value[entry.protocol] = true;
      }
    }
  }
}

if (!props.accountId) applyDefaults();

function commitPresetSwitch(nextGroup: string, nextRegion: string): void {
  const nextPreset = routePresets.value.find(
    p => p.group === nextGroup && p.region === nextRegion,
  );
  if (
    !nextPreset ||
    nextPreset.disabled ||
    nextPreset.groupDisabled ||
    nextPreset.regionDisabled
  ) {
    return;
  }
  selectedGroup.value = nextGroup;
  selectedRegion.value = nextRegion;
  workspaceHost.value = "";
  manualEdited.value = false;
  pendingSwitch.value = null;
  unmatchedSavedNotice.value = "";
  if (!allowKeyReuseAcrossPresets.value) {
    apiKey.value = "";
  }
  syncUrlsFromPreset(nextPreset, { preserveEnabled: true });
}

function requestAddressChange(group: string): void {
  const option = addressGroups.value.find(item => item.group === group);
  if (!option || option.disabled || group === selectedGroup.value) return;
  const candidates = routePresets.value.filter(p => p.group === group);
  const sameRegion = candidates.find(
    p => p.region === selectedRegion.value && !p.disabled && !p.regionDisabled,
  );
  const firstActive = candidates.find(p => !p.disabled && !p.regionDisabled);
  const target = sameRegion ?? firstActive;
  if (!target) return;
  if (editableRoutes.value && (manualEdited.value || workspaceHostTrimmed.value)) {
    pendingSwitch.value = { group: target.group, region: target.region };
    return;
  }
  commitPresetSwitch(target.group, target.region);
}

function requestRegionChange(region: string): void {
  const option = regionOptions.value.find(item => item.region === region);
  if (!option || option.disabled || region === selectedRegion.value) return;
  if (editableRoutes.value && (manualEdited.value || workspaceHostTrimmed.value)) {
    pendingSwitch.value = { group: selectedGroup.value, region };
    return;
  }
  commitPresetSwitch(selectedGroup.value, region);
}

function cancelPendingSwitch(): void {
  pendingSwitch.value = null;
}

function confirmPendingSwitch(): void {
  if (!pendingSwitch.value) return;
  commitPresetSwitch(pendingSwitch.value.group, pendingSwitch.value.region);
}

function onWorkspaceHostInput(): void {
  manualEdited.value = Boolean(workspaceHostTrimmed.value);
  if (!selectedPreset.value) return;
  syncUrlsFromPreset(selectedPreset.value, { preserveEnabled: true });
}

function onManualUrlInput(): void {
  manualEdited.value = true;
}

const requiresKeyRotation = computed(() => {
  if (!props.accountId || !hasRoutePresets.value || allowKeyReuseAcrossPresets.value) {
    return false;
  }
  const currentPresetKey = selectedPreset.value?.key ?? null;
  const currentHost = effectivePresetHost.value || null;
  if (savedPresetKey.value && currentPresetKey !== savedPresetKey.value) return true;
  if (savedHost.value && currentHost && currentHost !== savedHost.value) return true;
  return false;
});

const anthropicDefaultVersion = computed(
  () =>
    selectedPreset.value?.routes.find(item => item.protocol === "anthropic-messages")
      ?.protocolVersion ??
    props.routeConfig?.defaults.find(item => item.protocol === "anthropic-messages")
      ?.protocolVersion ??
    "2023-06-01",
);

const showAnthropicVersion = computed(() => {
  if (!editableRoutes.value || !allowedProtocols.value.includes("anthropic-messages"))
    return false;
  if (groupByFamily.value) {
    const group = familyGroups.value.find(item => item.family === "anthropic");
    if (!group || !(familyUrls.value.anthropic ?? "").trim()) return false;
    return (
      group.protocols.length === 1 ||
      Boolean(enabledProtocols.value["anthropic-messages"])
    );
  }
  return Boolean((urls.value["anthropic-messages"] ?? "").trim());
});

function buildRoutes(): ModelRouteInput[] {
  if (!submitsRoutes.value) return [];
  if (isPresetOnly.value) {
    const preset = selectedPreset.value;
    if (!preset || preset.disabled || !preset.defaultHost) return [];
    const routes: ModelRouteInput[] = [];
    for (const route of preset.routes) {
      if (enabledProtocols.value[route.protocol] === false) continue;
      const preserved = preservedRoutes.value[route.protocol];
      routes.push({
        protocol: route.protocol,
        baseUrl: route.baseUrl ?? `https://${preset.defaultHost}${route.basePath}`,
        protocolVersion:
          versions.value[route.protocol]?.trim() || route.protocolVersion || null,
        ...(preserved?.requestRule !== undefined
          ? { requestRule: preserved.requestRule }
          : {}),
        ...(preserved?.chatOutputLimitField !== undefined
          ? { chatOutputLimitField: preserved.chatOutputLimitField }
          : {}),
        ...(preserved?.relativePath !== undefined
          ? { relativePath: preserved.relativePath }
          : {}),
      });
    }
    return routes;
  }

  const routes: ModelRouteInput[] = [];
  if (groupByFamily.value) {
    for (const group of familyGroups.value) {
      const baseUrl = (familyUrls.value[group.family] ?? "").trim();
      if (!baseUrl) continue;
      const multi = group.protocols.length > 1;
      for (const entry of group.protocols) {
        if (multi && !enabledProtocols.value[entry.protocol]) continue;
        const preserved = preservedRoutes.value[entry.protocol];
        routes.push({
          protocol: entry.protocol,
          baseUrl,
          protocolVersion: versions.value[entry.protocol]?.trim() || null,
          ...(preserved?.requestRule !== undefined
            ? { requestRule: preserved.requestRule }
            : {}),
          ...(preserved?.chatOutputLimitField !== undefined
            ? { chatOutputLimitField: preserved.chatOutputLimitField }
            : {}),
          ...(preserved?.relativePath !== undefined
            ? { relativePath: preserved.relativePath }
            : {}),
        });
      }
    }
    return routes;
  }
  for (const protocol of allowedProtocols.value) {
    const baseUrl = (urls.value[protocol] ?? "").trim();
    if (!baseUrl) continue;
    const preserved = preservedRoutes.value[protocol];
    routes.push({
      protocol,
      baseUrl,
      protocolVersion: versions.value[protocol]?.trim() || null,
      ...(preserved?.requestRule !== undefined
        ? { requestRule: preserved.requestRule }
        : {}),
      ...(preserved?.chatOutputLimitField !== undefined
        ? { chatOutputLimitField: preserved.chatOutputLimitField }
        : {}),
      ...(preserved?.relativePath !== undefined
        ? { relativePath: preserved.relativePath }
        : {}),
    });
  }
  return routes;
}

const valid = computed(() => {
  if (!name.value.trim()) return false;
  if (props.accountId) {
    if (!revision.value) return false;
    if (requiresKeyRotation.value && !apiKey.value.trim()) return false;
  } else if (!apiKey.value.trim()) {
    return false;
  }
  if (hasRoutePresets.value) {
    if (unmatchedSavedNotice.value) return false;
    if (!selectedPreset.value || selectedPreset.value.disabled) return false;
    if (workspaceHostError.value) return false;
  }
  return !submitsRoutes.value || buildRoutes().length > 0;
});

function matchSavedPreset(
  savedRoutes: readonly ModelRouteInput[],
): { preset: OfferingRoutePreset; host: string; isWorkspaceHost: boolean } | null {
  if (!hasRoutePresets.value || !savedRoutes.length) return null;
  let host: string;
  try {
    host = new URL(savedRoutes[0]!.baseUrl).hostname.toLowerCase();
  } catch {
    return null;
  }
  for (const preset of routePresets.value) {
    if (preset.defaultHost && preset.defaultHost.toLowerCase() === host) {
      return { preset, host, isWorkspaceHost: false };
    }
    if (
      preset.workspaceHostSuffix &&
      isValidWorkspaceHostForSuffix(host, preset.workspaceHostSuffix)
    ) {
      return { preset, host, isWorkspaceHost: true };
    }
  }
  return null;
}

async function load() {
  if (!props.accountId) return;
  busy.value = true;
  error.value = "";
  try {
    const result = await service.getConnection(props.accountId);
    if (disposed) return;
    if (!result.ok) throw new Error(result.error.message);
    const connection = result.value;
    if (
      connection.contextId !== context.contextId ||
      connection.instanceId !== context.instanceId
    )
      throw new Error("凭据后端已切换，请重新打开连接。");
    revision.value = connection.recordRevision;
    name.value = connection.displayName;
    resetRouteInputs();

    if (hasRoutePresets.value) {
      const matched = matchSavedPreset(connection.routes);
      if (
        matched &&
        !matched.preset.disabled &&
        !matched.preset.groupDisabled &&
        !matched.preset.regionDisabled
      ) {
        selectedGroup.value = matched.preset.group;
        selectedRegion.value = matched.preset.region;
        workspaceHost.value = matched.isWorkspaceHost ? matched.host : "";
        savedPresetKey.value = matched.preset.key;
        savedHost.value = matched.host;
        unmatchedSavedNotice.value = "";
      } else {
        selectedGroup.value = "";
        selectedRegion.value = "";
        workspaceHost.value = "";
        savedPresetKey.value = null;
        try {
          savedHost.value = connection.routes[0]
            ? new URL(connection.routes[0].baseUrl).hostname.toLowerCase()
            : null;
        } catch {
          savedHost.value = null;
        }
        unmatchedSavedNotice.value =
          "当前保存的地址不在可用地域预设中或已停用，保留原地址显示，请重新选择服务地址与地域后保存。";
      }
    }

    const allowedSet = new Set(
      props.routeConfig?.allowedProtocols.length
        ? props.routeConfig.allowedProtocols
        : defaultLegacyProtocols,
    );
    const populatedFamilies = new Set<ProtocolFamily>();
    for (const route of connection.routes) {
      if (!allowedSet.has(route.protocol)) continue;
      const family = modelEndpointDescriptor(route.protocol).protocolFamily;
      urls.value[route.protocol] = route.baseUrl;
      familyUrls.value[family] = route.baseUrl;
      enabledProtocols.value[route.protocol] = true;
      versions.value[route.protocol] = route.protocolVersion ?? "";
      populatedFamilies.add(family);
      if (
        route.requestRule !== undefined ||
        route.chatOutputLimitField !== undefined ||
        route.relativePath !== undefined
      ) {
        preservedRoutes.value[route.protocol] = {
          ...(route.requestRule !== undefined ? { requestRule: route.requestRule } : {}),
          ...(route.chatOutputLimitField !== undefined
            ? { chatOutputLimitField: route.chatOutputLimitField }
            : {}),
          ...(route.relativePath !== undefined
            ? { relativePath: route.relativePath }
            : {}),
        };
      }
    }
    if (isPresetOnly.value && selectedPreset.value) {
      const savedProtoSet = new Set(connection.routes.map(r => r.protocol));
      for (const presetRoute of selectedPreset.value.routes) {
        enabledProtocols.value[presetRoute.protocol] = savedProtoSet.has(
          presetRoute.protocol,
        );
      }
    } else {
      for (const group of familyGroups.value) {
        if (populatedFamilies.has(group.family)) continue;
        for (const entry of group.protocols) {
          enabledProtocols.value[entry.protocol] = true;
        }
      }
    }
    manualEdited.value = false;
    reloadNeeded.value = false;
  } catch (cause) {
    if (!disposed) error.value = cause instanceof Error ? cause.message : "读取连接失败";
  } finally {
    if (!disposed) busy.value = false;
  }
}

async function save() {
  if (!valid.value || busy.value || reloadNeeded.value) return;
  busy.value = true;
  error.value = "";
  const routes = buildRoutes();
  const key = apiKey.value.trim();
  apiKey.value = "";
  const displayName = name.value.trim();
  try {
    const result = props.accountId
      ? await service.editConnection(
          props.accountId,
          {
            ...providerIdentity(),
            displayName,
            routes,
            expectedRecordRevision: revision.value,
            ...(key ? { apiKey: key } : {}),
          },
          context,
        )
      : await service.createConnection(
          {
            ...providerIdentity(),
            displayName,
            routes,
            apiKey: key,
            operationId,
          },
          context,
        );
    if (disposed) return;
    if (!result.ok) {
      reloadNeeded.value =
        result.error.code === "conflict" || result.error.code === "stale-binding";
      throw new Error(result.error.message);
    }
    emit("saved");
  } catch (cause) {
    if (!disposed) error.value = cause instanceof Error ? cause.message : "保存连接失败";
  } finally {
    if (!disposed) busy.value = false;
  }
}
onMounted(() => {
  void load();
});
onBeforeUnmount(() => {
  disposed = true;
  apiKey.value = "";
});
</script>

<template>
  <FormDialog
    :title="accountId ? '编辑 API 连接' : '添加 API 连接'"
    @close="emit('close')">
    <p v-if="offeringLabel" class="setting-hint">{{ offeringLabel }}</p>
    <form @submit.prevent="save">
      <fieldset class="dialog-form-panel" :disabled="busy">
        <ConfigField label="账号名称"
          ><input id="connection-name" v-model="name" required autocomplete="off"
        /></ConfigField>
        <label for="connection-key">{{ accountId ? "更换 API Key" : "API Key" }}</label>
        <input
          id="connection-key"
          v-model="apiKey"
          type="password"
          :required="!accountId || requiresKeyRotation"
          autocomplete="new-password"
          spellcheck="false"
          :placeholder="
            accountId
              ? requiresKeyRotation
                ? '切换平台、地域或主机须重新填写对应的 API Key'
                : '留空以保留已保存的密钥'
              : ''
          " />
        <p v-if="requiresKeyRotation" class="preset-hint-text" role="status">
          已切换服务地址、地域或业务空间主机，保存前须填写目标地域对应的 API Key。
        </p>
      </fieldset>

      <fieldset v-if="hasRoutePresets" class="dialog-form-panel" :disabled="busy">
        <legend>服务地址</legend>
        <p v-if="unmatchedSavedNotice" class="preset-warning" role="alert">
          {{ unmatchedSavedNotice }}
        </p>

        <div class="preset-option-group" role="radiogroup" aria-label="服务地址">
          <button
            v-for="option in addressGroups"
            :key="option.group"
            type="button"
            class="preset-option-btn"
            :class="{
              'is-selected': selectedGroup === option.group,
              'is-disabled': option.disabled,
            }"
            :disabled="option.disabled"
            :aria-pressed="selectedGroup === option.group"
            :data-preset-group="option.group"
            @click="requestAddressChange(option.group)">
            <ProviderMark
              v-if="option.iconKey"
              :icon="ICON_ASSET_META[option.iconKey] ?? null"
              :name="option.label"
              size="sm" />
            <span>{{ option.label }}</span>
            <span
              v-if="option.hint"
              class="option-hint-icon"
              :title="option.hint"
              :aria-label="option.hint"
              data-hint-icon="true">
              i
            </span>
          </button>
        </div>
        <p
          v-if="selectedAddressOption?.hint"
          class="preset-hint-text"
          data-selected-address-hint="true">
          {{ selectedAddressOption.hint }}
        </p>

        <template v-if="showRegionSelector">
          <label class="preset-sub-label">地域</label>
          <div class="preset-option-group" role="radiogroup" aria-label="地域">
            <button
              v-for="option in regionOptions"
              :key="option.region"
              type="button"
              class="preset-option-btn"
              :class="{
                'is-selected': selectedRegion === option.region,
                'is-disabled': option.disabled,
              }"
              :disabled="option.disabled"
              :aria-pressed="selectedRegion === option.region"
              :data-preset-region="option.region"
              @click="requestRegionChange(option.region)">
              <span>{{ option.label }}</span>
              <span
                v-if="option.hint"
                class="option-hint-icon"
                :title="option.hint"
                :aria-label="option.hint"
                data-hint-icon="true">
                i
              </span>
            </button>
          </div>
          <p
            v-if="selectedRegionOption?.hint"
            class="preset-hint-text"
            data-selected-region-hint="true">
            {{ selectedRegionOption.hint }}
          </p>
        </template>

        <div v-if="pendingSwitch" class="preset-confirm-bar" role="alert">
          <span>切换服务地址或地域将覆盖已填写的主机并清空草稿密钥，确认切换？</span>
          <div class="preset-confirm-actions">
            <button type="button" class="outline-action" @click="cancelPendingSwitch">
              取消切换
            </button>
            <button type="button" class="primary-action" @click="confirmPendingSwitch">
              确认切换
            </button>
          </div>
        </div>

        <template v-if="editableRoutes && selectedPreset?.workspaceHostSuffix">
          <label for="connection-workspace-host">
            业务空间专属主机{{ workspaceHostRequired ? "（必填）" : "（可选）" }}
          </label>
          <input
            id="connection-workspace-host"
            v-model="workspaceHost"
            type="text"
            :required="workspaceHostRequired"
            :placeholder="`{WorkspaceId}.${selectedPreset.workspaceHostSuffix}`"
            spellcheck="false"
            @input="onWorkspaceHostInput" />
          <p v-if="workspaceHostError" class="preset-warning" role="alert">
            {{ workspaceHostError }}
          </p>
          <p v-else-if="selectedPreset.defaultHost" class="preset-hint-text">
            留空将使用兼容主机
            {{ selectedPreset.defaultHost }}；也可填入控制台复制的业务空间主机。
          </p>
        </template>

        <p v-if="presetNotice" class="preset-hint-text" role="status">
          {{ presetNotice }}
        </p>

        <template v-if="isPresetOnly && selectedPreset">
          <p class="preset-hint-text" data-preset-only-host="true">
            官方固定主机：{{ selectedPreset.defaultHost }}
          </p>
          <div class="protocol-check-list">
            <label
              v-for="route in selectedPreset.routes"
              :key="route.protocol"
              class="protocol-check-item">
              <input v-model="enabledProtocols[route.protocol]" type="checkbox" />
              <span>{{ modelEndpointDescriptor(route.protocol).label }}</span>
            </label>
          </div>
        </template>
      </fieldset>

      <fieldset v-if="editableRoutes" class="dialog-form-panel" :disabled="busy">
        <legend>协议基础地址</legend>
        <p>至少填写一种协议的 API 根地址。密钥将发送到填写的地址。</p>
        <template v-if="groupByFamily">
          <template v-for="group in familyGroups" :key="group.family">
            <label :for="`route-family-${group.family}`">{{ group.label }}</label>
            <input
              :id="`route-family-${group.family}`"
              v-model="familyUrls[group.family]"
              type="url"
              :placeholder="group.example"
              spellcheck="false"
              @input="onManualUrlInput" />
            <div
              v-if="group.protocols.length > 1 && familyUrls[group.family]?.trim()"
              class="protocol-check-list">
              <label
                v-for="entry in group.protocols"
                :key="entry.protocol"
                class="protocol-check-item">
                <input v-model="enabledProtocols[entry.protocol]" type="checkbox" />
                <span>{{ entry.label }}</span>
              </label>
            </div>
          </template>
        </template>
        <template v-else>
          <template v-for="item in protocolItems" :key="item.protocol">
            <label :for="`route-${item.protocol}`">{{ item.label }}</label>
            <input
              :id="`route-${item.protocol}`"
              v-model="urls[item.protocol]"
              type="url"
              :placeholder="item.example"
              spellcheck="false"
              @input="onManualUrlInput" />
          </template>
        </template>
        <template v-if="showAnthropicVersion">
          <label for="anthropic-version">Anthropic 协议版本</label>
          <input
            id="anthropic-version"
            v-model="versions['anthropic-messages']"
            :placeholder="anthropicDefaultVersion" />
        </template>
      </fieldset>
      <p v-if="error" class="form-message" role="alert">{{ error }}</p>
      <button
        v-if="accountId && (reloadNeeded || !revision) && !busy"
        class="outline-action"
        type="button"
        @click="load">
        重新载入连接
      </button>
      <footer>
        <button type="button" @click="emit('close')">取消</button>
        <button
          class="primary-action"
          type="submit"
          :disabled="busy || reloadNeeded || !valid">
          保存连接
        </button>
      </footer>
    </form>
  </FormDialog>
</template>

<style scoped>
fieldset {
  border: 0;
  margin: 15px 0 0;
  min-width: 0;
}
legend {
  padding: 0 0 6px;
  font-weight: 650;
}
.preset-sub-label {
  display: block;
  margin-top: 10px;
}
.preset-option-group {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 6px;
}
.preset-option-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  background: var(--surface);
  color: var(--text-primary);
  font-size: 12.5px;
  cursor: pointer;
}
.preset-option-btn.is-selected {
  border-color: var(--brand-accent);
  background: color-mix(in srgb, var(--brand-accent) 12%, var(--surface));
  font-weight: 600;
}
.preset-option-btn.is-disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.option-hint-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 15px;
  height: 15px;
  border-radius: 999px;
  border: 1px solid currentColor;
  font-size: 10px;
  font-style: normal;
  line-height: 1;
  opacity: 0.8;
}
.preset-hint-text {
  margin: 6px 0 0;
  font-size: 12px;
  color: var(--text-secondary);
}
.preset-warning {
  margin: 6px 0 0;
  font-size: 12px;
  color: var(--danger, #c62828);
}
.preset-confirm-bar {
  margin-top: 10px;
  padding: 8px 10px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  background: var(--surface);
  display: grid;
  gap: 8px;
  font-size: 12.5px;
}
.preset-confirm-actions {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
}
.protocol-check-list {
  display: grid;
  gap: 6px;
  padding: 8px 10px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  background: var(--surface);
  margin-top: 8px;
}
.protocol-check-item {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  font-size: 12.5px;
  font-weight: 500;
  color: var(--text-primary);
  line-height: 1.4;
  cursor: pointer;
  user-select: none;
}
.protocol-check-item input[type="checkbox"] {
  width: 15px;
  height: 15px;
  margin: 0;
  flex: 0 0 auto;
  accent-color: var(--brand-accent);
  cursor: pointer;
}
</style>
