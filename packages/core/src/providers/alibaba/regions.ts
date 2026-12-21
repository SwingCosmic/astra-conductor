import type {
  DefaultProtocolRoute,
  EndpointProtocol,
  ModelRouteInput,
  OfferingRouteConfig,
  OfferingRoutePreset,
  PresetProtocolRoute,
} from "@astra-conductor/contract/common";
import { AppError } from "../../errors.js";
import rawAliyunRegions from "./regions.json" with { type: "json" };

export type AliyunDiscoveryKind = "openai-models" | "static";

export interface AliyunRegionEntry {
  readonly id: string;
  readonly label: string;
  readonly hint?: string;
  readonly disabled?: boolean;
}

export interface AliyunProfileEntry {
  readonly protocols: readonly EndpointProtocol[];
  readonly discovery: AliyunDiscoveryKind;
}

export interface AliyunOfferingRouteEntry {
  readonly region: string;
  readonly address: string;
  readonly profile: string;
  readonly defaultHost?: string;
  readonly workspaceHostSuffix?: string;
  readonly hint?: string;
  readonly disabled?: boolean;
}

export interface AliyunOfferingRegionsEntry {
  readonly defaultRegion: string;
  readonly defaultAddress: string;
  readonly routes: readonly AliyunOfferingRouteEntry[];
}

export interface AliyunRegionsConfig {
  readonly schemaVersion: 1;
  readonly addresses: Readonly<Record<string, string>>;
  readonly profiles: Readonly<Record<string, AliyunProfileEntry>>;
  readonly regions: readonly AliyunRegionEntry[];
  readonly offerings: Readonly<Record<string, AliyunOfferingRegionsEntry>>;
}

export interface AliyunResolvedRoute {
  readonly offeringId: string;
  readonly presetKey: string;
  readonly route: AliyunOfferingRouteEntry;
  readonly region: AliyunRegionEntry;
  readonly profile: AliyunProfileEntry;
  readonly host: string;
  readonly isWorkspaceHost: boolean;
}

const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
const OFFERING_ID_PATTERN = /^aliyun-[a-z0-9][a-z0-9-]{0,56}$/;
const DNS_LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const SUPPORTED_PROTOCOLS: readonly EndpointProtocol[] = [
  "openai-chat",
  "openai-responses",
  "anthropic-messages",
];
const SUPPORTED_PROTOCOL_SET = new Set<EndpointProtocol>(SUPPORTED_PROTOCOLS);
const OFFICIAL_DOMAIN_SUFFIXES = [".aliyuncs.com", ".qianwenaiapi.com"] as const;
const INVALID_REGIONS_CONFIG_PREFIX = "Invalid Aliyun regions config";

function invalidRegionsConfig(path: string, detail: string): Error {
  return new Error(`${INVALID_REGIONS_CONFIG_PREFIX} at ${path}: ${detail}`);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertNonEmptyString(value: unknown, path: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw invalidRegionsConfig(path, "expected non-empty string");
  }
  return value.trim();
}

function assertOptionalHint(value: unknown, path: string): string | undefined {
  if (value === undefined) return undefined;
  return assertNonEmptyString(value, path);
}

function assertOptionalBoolean(value: unknown, path: string): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") {
    throw invalidRegionsConfig(path, "expected boolean");
  }
  return value;
}

/**
 * Validates a bare official hostname (or workspace host suffix): lowercase ASCII
 * DNS labels only, no scheme/path/port/credentials/placeholders, and strictly
 * under official Alibaba / Qianwen domains.
 */
export function isOfficialAliyunHost(host: string): boolean {
  if (
    !host ||
    host.length > 253 ||
    host !== host.toLowerCase() ||
    /[\s/:@?#{}]/.test(host)
  ) {
    return false;
  }
  const labels = host.split(".");
  if (labels.length < 3 || labels.some(label => !DNS_LABEL_PATTERN.test(label))) {
    return false;
  }
  return OFFICIAL_DOMAIN_SUFFIXES.some(suffix => host.endsWith(suffix));
}

function assertOfficialHost(value: unknown, path: string): string {
  if (typeof value !== "string" || !isOfficialAliyunHost(value)) {
    throw invalidRegionsConfig(path, `illegal or non-official host "${String(value)}"`);
  }
  return value;
}

export function aliyunProtocolBasePath(
  offeringId: string,
  protocol: EndpointProtocol,
): string {
  if (protocol === "anthropic-messages") return "/apps/anthropic/v1";
  if (offeringId === "aliyun-coding-plan" && protocol === "openai-chat") return "/v1";
  return "/compatible-mode/v1";
}

export function aliyunProtocolVersion(protocol: EndpointProtocol): string | null {
  return protocol === "anthropic-messages" ? "2023-06-01" : null;
}

export function aliyunAddressIconKey(address: string): string {
  return address === "qianwen" ? "qwen" : "alibaba";
}

/**
 * Shared validator for `regions.json` used at module load, registration, and tests.
 * Reports exact field paths on schema, reference, host, default, capability, or
 * per-address declaration conflicts.
 */
export function parseAliyunRegionsConfig(raw: unknown): AliyunRegionsConfig {
  if (!isPlainRecord(raw)) {
    throw invalidRegionsConfig("root", "expected object");
  }
  if (raw.schemaVersion !== 1) {
    throw invalidRegionsConfig(
      "schemaVersion",
      `unsupported version "${String(raw.schemaVersion)}"`,
    );
  }

  // 1. addresses
  if (!isPlainRecord(raw.addresses)) {
    throw invalidRegionsConfig("addresses", "expected object");
  }
  const addresses: Record<string, string> = {};
  const addressKeys = Object.keys(raw.addresses);
  if (!addressKeys.length) {
    throw invalidRegionsConfig("addresses", "must not be empty");
  }
  for (const key of addressKeys) {
    if (!SLUG_PATTERN.test(key)) {
      throw invalidRegionsConfig(`addresses.${key}`, "invalid key");
    }
    addresses[key] = assertNonEmptyString(raw.addresses[key], `addresses.${key}`);
  }

  // 2. profiles
  if (!isPlainRecord(raw.profiles)) {
    throw invalidRegionsConfig("profiles", "expected object");
  }
  const profiles: Record<string, AliyunProfileEntry> = {};
  const profileKeys = Object.keys(raw.profiles);
  if (!profileKeys.length) {
    throw invalidRegionsConfig("profiles", "must not be empty");
  }
  for (const key of profileKeys) {
    if (!SLUG_PATTERN.test(key)) {
      throw invalidRegionsConfig(`profiles.${key}`, "invalid key");
    }
    const entry = raw.profiles[key];
    if (!isPlainRecord(entry)) {
      throw invalidRegionsConfig(`profiles.${key}`, "expected object");
    }
    if (!Array.isArray(entry.protocols) || !entry.protocols.length) {
      throw invalidRegionsConfig(`profiles.${key}.protocols`, "expected non-empty array");
    }
    const seenProtocols = new Set<EndpointProtocol>();
    const protocols: EndpointProtocol[] = [];
    for (let i = 0; i < entry.protocols.length; i++) {
      const protocol = entry.protocols[i] as EndpointProtocol;
      if (!SUPPORTED_PROTOCOL_SET.has(protocol)) {
        throw invalidRegionsConfig(
          `profiles.${key}.protocols[${i}]`,
          `unknown or unsupported protocol "${String(protocol)}"`,
        );
      }
      if (seenProtocols.has(protocol)) {
        throw invalidRegionsConfig(
          `profiles.${key}.protocols[${i}]`,
          `duplicate protocol "${protocol}"`,
        );
      }
      seenProtocols.add(protocol);
      protocols.push(protocol);
    }
    if (entry.discovery !== "openai-models" && entry.discovery !== "static") {
      throw invalidRegionsConfig(
        `profiles.${key}.discovery`,
        `unknown discovery "${String(entry.discovery)}"`,
      );
    }
    if (
      entry.discovery === "openai-models" &&
      !protocols.includes("openai-chat") &&
      !protocols.includes("openai-responses")
    ) {
      throw invalidRegionsConfig(
        `profiles.${key}`,
        `discovery "openai-models" requires an OpenAI protocol`,
      );
    }
    profiles[key] = { protocols, discovery: entry.discovery };
  }

  // 3. regions
  if (!Array.isArray(raw.regions) || !raw.regions.length) {
    throw invalidRegionsConfig("regions", "expected non-empty array");
  }
  const regionMap = new Map<string, AliyunRegionEntry>();
  const regions: AliyunRegionEntry[] = [];
  for (let i = 0; i < raw.regions.length; i++) {
    const item = raw.regions[i];
    const path = `regions[${i}]`;
    if (!isPlainRecord(item)) {
      throw invalidRegionsConfig(path, "expected object");
    }
    const id = assertNonEmptyString(item.id, `${path}.id`);
    if (!SLUG_PATTERN.test(id)) {
      throw invalidRegionsConfig(`${path}.id`, "invalid region id");
    }
    if (regionMap.has(id)) {
      throw invalidRegionsConfig(`${path}.id`, `duplicate region "${id}"`);
    }
    const label = assertNonEmptyString(item.label, `${path}.label`);
    const hint = assertOptionalHint(item.hint, `${path}.hint`);
    const disabled = assertOptionalBoolean(item.disabled, `${path}.disabled`);
    const parsed: AliyunRegionEntry = {
      id,
      label,
      ...(hint !== undefined ? { hint } : {}),
      ...(disabled !== undefined ? { disabled } : {}),
    };
    regionMap.set(id, parsed);
    regions.push(parsed);
  }

  // 4. offerings
  if (!isPlainRecord(raw.offerings)) {
    throw invalidRegionsConfig("offerings", "expected object");
  }
  const offeringKeys = Object.keys(raw.offerings);
  if (!offeringKeys.length) {
    throw invalidRegionsConfig("offerings", "must not be empty");
  }
  const offerings: Record<string, AliyunOfferingRegionsEntry> = {};
  for (const offeringId of offeringKeys) {
    const path = `offerings.${offeringId}`;
    if (!OFFERING_ID_PATTERN.test(offeringId)) {
      throw invalidRegionsConfig(path, `offeringId must start with "aliyun-"`);
    }
    const entry = raw.offerings[offeringId];
    if (!isPlainRecord(entry)) {
      throw invalidRegionsConfig(path, "expected object");
    }
    const defaultRegion = assertNonEmptyString(
      entry.defaultRegion,
      `${path}.defaultRegion`,
    );
    const defaultAddress = assertNonEmptyString(
      entry.defaultAddress,
      `${path}.defaultAddress`,
    );
    if (!regionMap.has(defaultRegion)) {
      throw invalidRegionsConfig(
        `${path}.defaultRegion`,
        `unknown region "${defaultRegion}"`,
      );
    }
    if (!Object.hasOwn(addresses, defaultAddress)) {
      throw invalidRegionsConfig(
        `${path}.defaultAddress`,
        `unknown address "${defaultAddress}"`,
      );
    }
    if (!Array.isArray(entry.routes) || !entry.routes.length) {
      throw invalidRegionsConfig(`${path}.routes`, "expected non-empty array");
    }

    const seenPairs = new Set<string>();
    const addressDeclarations = new Map<
      string,
      { hint: string | undefined; disabled: boolean | undefined; firstIndex: number }
    >();
    const routes: AliyunOfferingRouteEntry[] = [];

    for (let i = 0; i < entry.routes.length; i++) {
      const row = entry.routes[i];
      const rowPath = `${path}.routes[${i}]`;
      if (!isPlainRecord(row)) {
        throw invalidRegionsConfig(rowPath, "expected object");
      }
      const region = assertNonEmptyString(row.region, `${rowPath}.region`);
      const address = assertNonEmptyString(row.address, `${rowPath}.address`);
      const profile = assertNonEmptyString(row.profile, `${rowPath}.profile`);
      if (!regionMap.has(region)) {
        throw invalidRegionsConfig(`${rowPath}.region`, `unknown region "${region}"`);
      }
      if (!Object.hasOwn(addresses, address)) {
        throw invalidRegionsConfig(`${rowPath}.address`, `unknown address "${address}"`);
      }
      if (!Object.hasOwn(profiles, profile)) {
        throw invalidRegionsConfig(`${rowPath}.profile`, `unknown profile "${profile}"`);
      }
      const pairKey = `${address}:${region}`;
      if (seenPairs.has(pairKey)) {
        throw invalidRegionsConfig(
          rowPath,
          `duplicate (address, region) combination "${pairKey}"`,
        );
      }
      seenPairs.add(pairKey);

      const defaultHost =
        row.defaultHost !== undefined
          ? assertOfficialHost(row.defaultHost, `${rowPath}.defaultHost`)
          : undefined;
      const workspaceHostSuffix =
        row.workspaceHostSuffix !== undefined
          ? assertOfficialHost(row.workspaceHostSuffix, `${rowPath}.workspaceHostSuffix`)
          : undefined;
      if (!defaultHost && !workspaceHostSuffix) {
        throw invalidRegionsConfig(
          rowPath,
          "must declare defaultHost or workspaceHostSuffix",
        );
      }

      const hint = assertOptionalHint(row.hint, `${rowPath}.hint`);
      const disabled = assertOptionalBoolean(row.disabled, `${rowPath}.disabled`);

      // Routes sharing the same address within an offering must have identical hint/disabled declarations.
      const prevDecl = addressDeclarations.get(address);
      if (prevDecl) {
        if (prevDecl.hint !== hint || prevDecl.disabled !== disabled) {
          throw invalidRegionsConfig(
            rowPath,
            `conflicting hint/disabled declaration for address "${address}" (differs from routes[${prevDecl.firstIndex}])`,
          );
        }
      } else {
        addressDeclarations.set(address, { hint, disabled, firstIndex: i });
      }

      routes.push({
        region,
        address,
        profile,
        ...(defaultHost !== undefined ? { defaultHost } : {}),
        ...(workspaceHostSuffix !== undefined ? { workspaceHostSuffix } : {}),
        ...(hint !== undefined ? { hint } : {}),
        ...(disabled !== undefined ? { disabled } : {}),
      });
    }

    const defaultRoute = routes.find(
      r => r.region === defaultRegion && r.address === defaultAddress,
    );
    if (!defaultRoute) {
      throw invalidRegionsConfig(
        path,
        `default combination "${defaultAddress}:${defaultRegion}" is not in routes`,
      );
    }
    if (defaultRoute.disabled || regionMap.get(defaultRegion)?.disabled) {
      throw invalidRegionsConfig(
        path,
        `default combination "${defaultAddress}:${defaultRegion}" cannot be disabled`,
      );
    }
    if (!defaultRoute.defaultHost) {
      throw invalidRegionsConfig(
        path,
        `default combination "${defaultAddress}:${defaultRegion}" must declare defaultHost`,
      );
    }

    offerings[offeringId] = { defaultRegion, defaultAddress, routes };
  }

  return {
    schemaVersion: 1,
    addresses,
    profiles,
    regions,
    offerings,
  };
}

export const aliyunRegionsConfig: AliyunRegionsConfig =
  parseAliyunRegionsConfig(rawAliyunRegions);

function buildPresetRoutes(
  offeringId: string,
  protocols: readonly EndpointProtocol[],
  defaultHost?: string,
): PresetProtocolRoute[] {
  return protocols.map(protocol => {
    const basePath = aliyunProtocolBasePath(offeringId, protocol);
    const protocolVersion = aliyunProtocolVersion(protocol);
    return {
      protocol,
      basePath,
      ...(defaultHost ? { baseUrl: `https://${defaultHost}${basePath}` } : {}),
      ...(protocolVersion !== null ? { protocolVersion } : {}),
    };
  });
}

function buildDefaultRoutes(
  offeringId: string,
  protocols: readonly EndpointProtocol[],
  host: string,
): DefaultProtocolRoute[] {
  return protocols.map(protocol => {
    const basePath = aliyunProtocolBasePath(offeringId, protocol);
    const protocolVersion = aliyunProtocolVersion(protocol);
    return {
      protocol,
      baseUrl: `https://${host}${basePath}`,
      ...(protocolVersion !== null ? { protocolVersion } : {}),
    };
  });
}

export function buildAliyunRouteConfig(
  config: AliyunRegionsConfig,
  offeringId: string,
  mode: OfferingRouteConfig["mode"],
  options?: { allowKeyReuseAcrossPresets?: boolean },
): OfferingRouteConfig {
  const offering = config.offerings[offeringId];
  if (!offering) {
    throw new Error(`Unknown Aliyun offering in regions config: ${offeringId}`);
  }
  const regionMap = new Map(
    config.regions.map((r, index) => [r.id, { region: r, index }]),
  );
  const protocolSet = new Set<EndpointProtocol>();
  for (const route of offering.routes) {
    const profile = config.profiles[route.profile];
    if (!profile) continue;
    for (const protocol of profile.protocols) {
      protocolSet.add(protocol);
    }
  }
  const allowedProtocols = SUPPORTED_PROTOCOLS.filter(p => protocolSet.has(p));

  const defaultRoute = offering.routes.find(
    r => r.region === offering.defaultRegion && r.address === offering.defaultAddress,
  );
  if (!defaultRoute?.defaultHost) {
    throw new Error(`Missing default route host for ${offeringId}`);
  }
  const defaultProfile = config.profiles[defaultRoute.profile]!;
  const defaults = buildDefaultRoutes(
    offeringId,
    defaultProfile.protocols,
    defaultRoute.defaultHost,
  );

  // Order presets by region dictionary order, placing defaultAddress first within each region
  const addressOrder = Object.keys(config.addresses);
  const sortedRoutes = [...offering.routes].sort((a, b) => {
    const regionDiff =
      (regionMap.get(a.region)?.index ?? 0) - (regionMap.get(b.region)?.index ?? 0);
    if (regionDiff !== 0) return regionDiff;
    if (a.address === offering.defaultAddress && b.address !== offering.defaultAddress)
      return -1;
    if (b.address === offering.defaultAddress && a.address !== offering.defaultAddress)
      return 1;
    return addressOrder.indexOf(a.address) - addressOrder.indexOf(b.address);
  });

  const routePresets: OfferingRoutePreset[] = sortedRoutes.map(route => {
    const region = regionMap.get(route.region)!.region;
    const profile = config.profiles[route.profile]!;
    const groupLabel = config.addresses[route.address]!;
    const effectiveDisabled = Boolean(route.disabled || region.disabled);
    return {
      key: `${route.address}:${route.region}`,
      label: `${groupLabel} · ${region.label}`,
      group: route.address,
      groupLabel,
      groupIconKey: aliyunAddressIconKey(route.address),
      ...(route.hint !== undefined ? { groupHint: route.hint } : {}),
      ...(route.disabled !== undefined ? { groupDisabled: route.disabled } : {}),
      region: route.region,
      regionLabel: region.label,
      ...(region.hint !== undefined ? { regionHint: region.hint } : {}),
      ...(region.disabled !== undefined ? { regionDisabled: region.disabled } : {}),
      ...(route.defaultHost !== undefined ? { defaultHost: route.defaultHost } : {}),
      ...(route.workspaceHostSuffix !== undefined
        ? { workspaceHostSuffix: route.workspaceHostSuffix }
        : {}),
      ...(route.hint !== undefined ? { hint: route.hint } : {}),
      ...(effectiveDisabled ? { disabled: true } : {}),
      routes: buildPresetRoutes(offeringId, profile.protocols, route.defaultHost),
    };
  });

  const includePresets = mode !== "fixed" && routePresets.length > 0;
  return {
    mode,
    ...(mode === "editable" ? { groupByFamily: true } : {}),
    allowedProtocols,
    defaults,
    ...(includePresets ? { routePresets } : {}),
    ...(options?.allowKeyReuseAcrossPresets ? { allowKeyReuseAcrossPresets: true } : {}),
  };
}

/**
 * Checks whether a bare hostname is a valid single-label workspace host for a given suffix.
 * Rejects multi-label prefixes, placeholders, ports, paths, and fake suffixes.
 */
export function isValidWorkspaceHost(host: string, workspaceHostSuffix: string): boolean {
  const normalized = host.toLowerCase();
  const suffixWithDot = `.${workspaceHostSuffix.toLowerCase()}`;
  if (!normalized.endsWith(suffixWithDot)) return false;
  const workspaceId = normalized.slice(0, -suffixWithDot.length);
  return DNS_LABEL_PATTERN.test(workspaceId);
}

function parseRouteUrl(baseUrl: string): { host: string; pathname: string } {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new AppError("validation", "服务地址格式无效");
  }
  if (url.protocol !== "https:") {
    throw new AppError("validation", "阿里云与千问接入地址必须使用 HTTPS");
  }
  if (url.port || url.username || url.password || url.search || url.hash) {
    throw new AppError("validation", "服务地址不能包含端口、凭据、查询参数或片段");
  }
  const pathname = url.pathname.replace(/\/+$/, "");
  return { host: url.hostname.toLowerCase(), pathname };
}

/**
 * Reverse-looks up the unique Alibaba config row from concrete submitted or saved routes.
 * Rejects cross-platform, cross-region, cross-workspace mixing, fake host suffixes,
 * unsupported protocols for that row's profile, and disabled routes/regions.
 */
export function resolveAliyunRouteMatch(
  config: AliyunRegionsConfig,
  offeringId: string,
  routes: readonly ModelRouteInput[],
  options?: { allowDisabled?: boolean },
): AliyunResolvedRoute {
  const offering = config.offerings[offeringId];
  if (!offering) {
    throw new AppError("validation", `未知的阿里云接入点：${offeringId}`);
  }
  if (!routes.length) {
    throw new AppError("validation", "至少需要启用一种协议");
  }

  let sharedHost: string | null = null;
  for (const route of routes) {
    const { host, pathname } = parseRouteUrl(route.baseUrl);
    const expectedPath = aliyunProtocolBasePath(offeringId, route.protocol);
    if (pathname !== expectedPath) {
      throw new AppError(
        "validation",
        `协议 ${route.protocol} 的根路径必须为 ${expectedPath}`,
      );
    }
    if (sharedHost === null) {
      sharedHost = host;
    } else if (sharedHost !== host) {
      throw new AppError(
        "validation",
        "同一连接下的所有协议必须指向同一平台、地域与业务空间主机",
      );
    }
  }

  const host = sharedHost!;
  const regionMap = new Map(config.regions.map(r => [r.id, r]));

  let matched: {
    route: AliyunOfferingRouteEntry;
    isWorkspaceHost: boolean;
  } | null = null;

  for (const candidate of offering.routes) {
    if (candidate.defaultHost && candidate.defaultHost.toLowerCase() === host) {
      matched = { route: candidate, isWorkspaceHost: false };
      break;
    }
    if (
      candidate.workspaceHostSuffix &&
      isValidWorkspaceHost(host, candidate.workspaceHostSuffix)
    ) {
      matched = { route: candidate, isWorkspaceHost: true };
      break;
    }
  }

  if (!matched) {
    throw new AppError(
      "validation",
      `服务主机与当前接入点（${offeringId}）允许的官方地址或业务空间后缀不匹配`,
    );
  }

  const region = regionMap.get(matched.route.region)!;
  const profile = config.profiles[matched.route.profile]!;
  if (!options?.allowDisabled && (matched.route.disabled || region.disabled)) {
    throw new AppError(
      "validation",
      `所选地域或服务地址（${config.addresses[matched.route.address]} · ${region.label}）当前已停用，请重新选择`,
    );
  }

  for (const route of routes) {
    if (!profile.protocols.includes(route.protocol)) {
      throw new AppError("validation", `所选地域与服务地址不支持协议 ${route.protocol}`);
    }
  }

  return {
    offeringId,
    presetKey: `${matched.route.address}:${matched.route.region}`,
    route: matched.route,
    region,
    profile,
    host,
    isWorkspaceHost: matched.isWorkspaceHost,
  };
}
