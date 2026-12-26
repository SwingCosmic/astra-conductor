import { isDeepStrictEqual } from "node:util";
import {
  assertFamilyRoots,
  endpointProtocols,
  parseHttpBaseUrl,
  type ActionAvailability,
  type ProtocolFamily,
  type EndpointDeclarationState,
  type EndpointProtocol,
  type JsonValue,
  type ModelCatalogSourceKind,
  type ModelFacts,
  type ModelParameters,
  type ModelPrice,
  type ModelRequestRule,
  type ModelRoute,
  type ModelRouteInput,
  type OfferingRouteConfig,
  type ProviderOperation,
  type RateCard,
  type UpstreamEndpointDeclaration,
} from "@astra-conductor/contract/common";
import { AppError } from "../errors.js";
import type { Account, CredentialEnvelope } from "../models.js";
import type { HttpPort } from "../ports.js";
import { protocolRegistry, type ProtocolRegistry } from "../protocols/registry.js";
import { readPath } from "../protocols/shared.js";
import type { CatalogProtocolId, CatalogPage } from "../protocols/types.js";
import type { CatalogReader } from "./model-discovery.js";

export type { CatalogPage };

/** Synchronous transform callback: receives current value and read-only context, returns next value. */
export type PolicyTransform<TValue, TContext> = (
  current: TValue,
  context: TContext,
) => TValue;

/** Asynchronous transform callback: receives current value and read-only context, returns next value. */
export type AsyncPolicyTransform<TValue, TContext> = (
  current: TValue,
  context: TContext,
) => TValue | Promise<TValue>;

/** Explicit sequential policy chain: undefined transforms are skipped. */
export function applyPolicyChain<TValue, TContext>(
  initial: TValue,
  context: TContext,
  transforms: readonly (PolicyTransform<TValue, TContext> | undefined)[],
): TValue {
  let current = initial;
  for (const transform of transforms) {
    if (transform) current = transform(current, context);
  }
  return current;
}

/** Explicit sequential async policy chain: undefined transforms are skipped. */
export async function applyAsyncPolicyChain<TValue, TContext>(
  initial: TValue,
  context: TContext,
  transforms: readonly (AsyncPolicyTransform<TValue, TContext> | undefined)[],
): Promise<TValue> {
  let current = initial;
  for (const transform of transforms) {
    if (transform) current = await transform(current, context);
  }
  return current;
}

export const isCustomProviderId = (providerId: string): boolean =>
  /^custom-[a-z0-9][a-z0-9-]{0,55}$/.test(providerId);

export interface DiscoveredModel {
  /** 产生该条目的目录源（如 openrouter-catalog、site-catalog 或原生协议族）。 */
  source?: ModelCatalogSourceKind;
  catalogParameters?: Partial<ModelParameters>;
  catalogRateCard?: RateCard;
  rawModelId?: string;
  metadataUnavailable?: boolean;
  /** 合并站点公开目录前的协议族原始事实（供多源聚合保留各协议族独立观测）。 */
  keyFacts?: Partial<ModelFacts>;
  /** 站点公开目录等补充元信息（供 vendor-filtered 合并记录来源修订与独立事实）。 */
  publicMetadata?: {
    kind: "site-catalog" | "openrouter-catalog";
    facts: Partial<ModelFacts>;
    revision: string;
    observedAt: string;
    displayName: string;
  };
  /** 各目录接口专属扩展 JSON（按目录来源命名空间存放，与共用模型结构解耦）。 */
  sourceExtras?: Partial<Record<ModelCatalogSourceKind, Record<string, JsonValue>>>;
  modelId: string;
  displayName: string;
  facts: Partial<ModelFacts>;
  prices: ModelPrice[];
  /** Relay evidence for the projected endpoint: declared for it, visible without endpoint evidence, or not attached to it. */
  routeSupport?: "confirmed" | "unconfirmed" | "unsupported";
  /** Family-scoped endpoint evidence; an empty array denotes missing endpoint evidence. */
  endpointTypes?: string[];
  /** 完整的上游端点声明，含未适配协议；由供应商策略附加，不随端点投影丢弃。 */
  endpointDeclarations?: UpstreamEndpointDeclaration[];
  /** 上游是否返回端点声明；未返回时全部模型记为 "not-returned"。 */
  endpointDeclarationState?: EndpointDeclarationState;
}

export interface ModelChatUsage {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  reasoningTokens?: number;
}

export interface EncodedServerTools {
  names: string[];
  /** A provider can wrap the final system slot after tool-aware prompt composition. */
  fields:
    | Record<string, JsonValue>
    | ((draft: ProtocolRequestDraft) => Record<string, JsonValue>);
}

export interface ChatPlanExtension {
  readonly thinkingActive: boolean;
  readonly suppressEffortField?: boolean;
  readonly suppressSummaryRequest?: boolean;
  /** Present only for host-managed requests. Automatic tools require no native fields. */
  readonly serverTools?: readonly string[];
}

export interface RequestPlanConstraints {
  readonly requiredFields: Record<string, JsonValue>;
  readonly forbiddenFields: readonly string[];
  readonly requiredNonEmptyStrings?: readonly string[];
  readonly requiredArrayItems?: Record<string, readonly JsonValue[]>;
}

/** Pre-encoding request intent plan shared by generation and native read-only validation. */
export interface RequestPlan {
  readonly localModelId: string;
  readonly upstreamModelId: string;
  readonly parameters: ModelParameters;
  readonly chat?: ChatPlanExtension;
  readonly consumedParameters: readonly ("effort" | "window")[];
  readonly outputLimitField?: "max_tokens" | "max_completion_tokens";
  readonly constraints: RequestPlanConstraints;
  readonly warnings: readonly { code: string; message: string }[];
}

/** Encoded protocol request draft for vendor body fields, extension headers, and query parameters. */
export interface ProtocolRequestDraft {
  readonly relativePath: string;
  readonly body: Record<string, JsonValue>;
  readonly headers: Record<string, string>;
  readonly query: Record<string, string>;
}

export interface ModelFactsContext {
  readonly providerId: string;
  readonly offeringId: string;
  readonly protocol: EndpointProtocol;
  readonly operation: ProviderOperation;
  readonly modelId: string;
}

export interface ChatAvailabilityContext {
  readonly providerId: string;
  readonly offeringId: string;
  readonly protocol: EndpointProtocol;
  readonly modelId: string;
  readonly manual: boolean;
  readonly remoteOperations?: readonly ProviderOperation[] | null;
  readonly exactVendorPreset?: {
    readonly operations: readonly ProviderOperation[];
  } | null;
}

export interface CatalogQueryContext {
  readonly account: Account;
  readonly route: ModelRoute;
}

export interface CatalogPageContext {
  readonly account: Account;
  readonly route: ModelRoute;
  readonly raw: unknown;
}

export interface CatalogCandidatesContext {
  readonly http: HttpPort;
  readonly account: Account;
  readonly route: ModelRoute;
  readonly scope: "route" | "family";
  readonly siteReader?: CatalogReader<unknown, unknown>;
  readonly siteBaseUrl?: string;
  readonly signal: AbortSignal;
  readonly rawEntriesByModelId: ReadonlyMap<string, readonly unknown[]>;
  readonly containsCredential: (value: unknown) => boolean;
}

export interface CatalogModelHint {
  readonly modelId: string;
  readonly upstreamModelId?: string;
  readonly endpointTypes?: readonly string[];
}

export interface RequestPlanContext {
  readonly providerId: string;
  readonly offeringId: string;
  readonly protocol: EndpointProtocol;
  readonly route: ModelRoute;
  readonly facts: Partial<ModelFacts>;
  readonly requestRule?: ModelRequestRule;
  readonly catalogModels?: readonly CatalogModelHint[];
}

export interface ProtocolRequestContext {
  readonly providerId: string;
  readonly offeringId: string;
  readonly protocol: EndpointProtocol;
  readonly route: ModelRoute;
  readonly plan: RequestPlan;
  readonly facts: Partial<ModelFacts>;
  readonly requestRule?: ModelRequestRule;
  readonly prompt: string;
}

export interface AuthHeadersContext {
  readonly account: Account;
  readonly envelope: CredentialEnvelope | null;
  readonly route: ModelRoute;
  readonly operation: ProviderOperation | "models";
  readonly modelId?: string;
  readonly secret: string;
}

export interface UsageTransformContext {
  readonly providerId: string;
  readonly offeringId: string;
  readonly protocol: EndpointProtocol;
  readonly route: ModelRoute;
  readonly rawResponse: unknown;
}

export interface CatalogDiscoverySpec {
  readonly kind: "publisher" | "relay" | "static" | "manual-only";
  readonly publicCatalog?: CatalogProtocolId;
  readonly siteKeyCatalog?: CatalogProtocolId;
  readonly skipCatalogFamilies?: readonly ProtocolFamily[];
  /** Static bundled candidate models when kind === "static". */
  readonly staticModels?: readonly DiscoveredModel[];
}

export interface ConnectionRoutesValidationContext {
  readonly routes: readonly ModelRouteInput[];
  readonly previousRoutes?: readonly ModelRoute[];
  readonly apiKeyChanged: boolean;
  readonly mode: "create" | "edit";
}

/**
 * Core internal model policy: flat isomorphic (current, context) => next callbacks
 * supporting single-policy execution and explicit multi-policy chaining.
 */
export interface ProviderOfferingModelPolicy {
  readonly offeringId: string;
  /** Static route configuration projected to connection dialogs and server validation. */
  readonly routeConfig?: OfferingRouteConfig;
  /** Explicit catalog discovery mode decoupled from inference protocol families. */
  readonly discovery?: CatalogDiscoverySpec;
  readonly requiresEndpointDeclaration?: boolean;
  readonly catalogMode?: "native" | "vendor" | "none";
  /** Additional endpoint protocols discoverable beyond standard chat endpoints. */
  readonly discoverableProtocols?: readonly EndpointProtocol[];
  /** Explicit credential secret key when non-api-key auth stores an API key (e.g. CLI import). */
  readonly credentialSecretKey?: "apiKey" | "accessToken";

  /** 1. Model baseline facts and chat availability */
  transformModelFacts?: PolicyTransform<Partial<ModelFacts>, ModelFactsContext>;
  transformChatAvailability?: PolicyTransform<
    ActionAvailability,
    ChatAvailabilityContext
  >;

  /** 2. Catalog query, page parsing, and candidate enrichment/filtering */
  transformCatalogQuery?: PolicyTransform<Record<string, string>, CatalogQueryContext>;
  transformCatalogPage?: PolicyTransform<CatalogPage, CatalogPageContext>;
  transformCatalogCandidates?: AsyncPolicyTransform<
    DiscoveredModel[],
    CatalogCandidatesContext
  >;

  /** 3. Request plan and encoded protocol draft */
  /** Encode supported declarations only. Automatic tools never enter this hook. */
  encodeServerTools?: (
    names: ReadonlySet<string>,
    context: ProtocolRequestContext,
  ) => EncodedServerTools | undefined;
  transformRequestPlan?: PolicyTransform<RequestPlan, RequestPlanContext>;
  transformProtocolRequest?: PolicyTransform<
    ProtocolRequestDraft,
    ProtocolRequestContext
  >;

  /** 4. Outbound auth headers (invoked only inside credential callback scope) */
  transformAuthHeaders?: PolicyTransform<Record<string, string>, AuthHeadersContext>;

  /** 5. Response usage enrichment */
  transformUsage?: PolicyTransform<ModelChatUsage, UsageTransformContext>;

  /** 6. Optional connection route validation (presets, region/host consistency, key rotation). */
  validateConnectionRoutes?: (context: ConnectionRoutesValidationContext) => void;
  /** Optional active-route capability guard before discovery, plan compile, or outbound execution. */
  validateActiveRoute?: (route: ModelRoute) => void;
}

export const PROVIDER_CONTRIBUTION_EXTRAS = Symbol("ProviderContributionExtras");

export interface ProviderContributionExtras {
  readonly templatePolicies?: Readonly<Record<string, ProviderOfferingModelPolicy>>;
}

export function validateOfferingRouteConfig(
  offeringId: string,
  routeConfig: OfferingRouteConfig,
): void {
  if (
    routeConfig.mode !== "fixed" &&
    routeConfig.mode !== "editable" &&
    routeConfig.mode !== "preset-only"
  ) {
    throw new Error(`Offering ${offeringId} declares invalid routeConfig mode`);
  }
  if (!routeConfig.allowedProtocols.length) {
    throw new Error(`Offering ${offeringId} declares empty routeConfig allowedProtocols`);
  }
  const allowed = new Set<EndpointProtocol>();
  for (const protocol of routeConfig.allowedProtocols) {
    if (!endpointProtocols.includes(protocol)) {
      throw new Error(
        `Offering ${offeringId} declares unknown protocol: ${String(protocol)}`,
      );
    }
    if (allowed.has(protocol)) {
      throw new Error(
        `Offering ${offeringId} declares duplicate allowed protocol: ${protocol}`,
      );
    }
    allowed.add(protocol);
  }
  const seenDefaults = new Set<EndpointProtocol>();
  for (const route of routeConfig.defaults) {
    if (!allowed.has(route.protocol)) {
      throw new Error(
        `Offering ${offeringId} default route protocol ${route.protocol} is not in allowedProtocols`,
      );
    }
    if (seenDefaults.has(route.protocol)) {
      throw new Error(
        `Offering ${offeringId} declares duplicate default route: ${route.protocol}`,
      );
    }
    seenDefaults.add(route.protocol);
    parseHttpBaseUrl(route.baseUrl, `routeConfig.defaults.${route.protocol}.baseUrl`);
  }
  assertFamilyRoots(
    routeConfig.defaults.map(route => ({
      protocol: route.protocol,
      baseUrl: route.baseUrl,
      ...(route.protocolVersion !== undefined
        ? { protocolVersion: route.protocolVersion }
        : {}),
    })),
  );

  if (routeConfig.allowKeyReuseAcrossPresets && routeConfig.mode !== "preset-only") {
    throw new Error(
      `Offering ${offeringId} may only declare allowKeyReuseAcrossPresets on preset-only mode`,
    );
  }

  if (routeConfig.mode === "preset-only" && !routeConfig.routePresets?.length) {
    throw new Error(
      `Offering ${offeringId} declares preset-only mode without routePresets`,
    );
  }

  if (routeConfig.routePresets !== undefined) {
    const seenPresetKeys = new Set<string>();
    const bareHostPattern =
      /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
    for (const preset of routeConfig.routePresets) {
      if (!preset.key.trim()) {
        throw new Error(`Offering ${offeringId} declares routePreset with empty key`);
      }
      if (seenPresetKeys.has(preset.key)) {
        throw new Error(
          `Offering ${offeringId} declares duplicate routePreset key: ${preset.key}`,
        );
      }
      seenPresetKeys.add(preset.key);
      if (
        !preset.label.trim() ||
        !preset.group.trim() ||
        !preset.groupLabel.trim() ||
        !preset.region.trim() ||
        !preset.regionLabel.trim()
      ) {
        throw new Error(
          `Offering ${offeringId} routePreset ${preset.key} has empty label, group, or region`,
        );
      }
      if (!preset.defaultHost && !preset.workspaceHostSuffix) {
        throw new Error(
          `Offering ${offeringId} routePreset ${preset.key} must declare defaultHost or workspaceHostSuffix`,
        );
      }
      if (preset.defaultHost && !bareHostPattern.test(preset.defaultHost.toLowerCase())) {
        throw new Error(
          `Offering ${offeringId} routePreset ${preset.key} has invalid defaultHost: ${preset.defaultHost}`,
        );
      }
      if (
        preset.workspaceHostSuffix &&
        !bareHostPattern.test(preset.workspaceHostSuffix.toLowerCase())
      ) {
        throw new Error(
          `Offering ${offeringId} routePreset ${preset.key} has invalid workspaceHostSuffix: ${preset.workspaceHostSuffix}`,
        );
      }
      if (routeConfig.mode === "preset-only" && !preset.defaultHost) {
        throw new Error(
          `Offering ${offeringId} preset-only routePreset ${preset.key} must declare defaultHost`,
        );
      }
      if (!preset.routes.length) {
        throw new Error(
          `Offering ${offeringId} routePreset ${preset.key} declares empty routes`,
        );
      }
      const seenPresetProtocols = new Set<EndpointProtocol>();
      const syntheticHost =
        preset.defaultHost ?? `workspace.${preset.workspaceHostSuffix}`;
      const familyCheckRoutes: ModelRouteInput[] = [];
      for (const route of preset.routes) {
        if (!allowed.has(route.protocol)) {
          throw new Error(
            `Offering ${offeringId} routePreset ${preset.key} protocol ${route.protocol} is not in allowedProtocols`,
          );
        }
        if (seenPresetProtocols.has(route.protocol)) {
          throw new Error(
            `Offering ${offeringId} routePreset ${preset.key} declares duplicate protocol: ${route.protocol}`,
          );
        }
        seenPresetProtocols.add(route.protocol);
        if (!route.basePath.startsWith("/")) {
          throw new Error(
            `Offering ${offeringId} routePreset ${preset.key} protocol ${route.protocol} has invalid basePath: ${route.basePath}`,
          );
        }
        const resolvedUrl = route.baseUrl ?? `https://${syntheticHost}${route.basePath}`;
        parseHttpBaseUrl(
          resolvedUrl,
          `routeConfig.routePresets.${preset.key}.${route.protocol}.baseUrl`,
        );
        familyCheckRoutes.push({
          protocol: route.protocol,
          baseUrl: resolvedUrl,
          ...(route.protocolVersion !== undefined
            ? { protocolVersion: route.protocolVersion }
            : {}),
        });
      }
      assertFamilyRoots(familyCheckRoutes);
    }
  }
}

/** Step 1: Build base RequestPlan and apply thinking gate. */
export function buildBaseRequestPlan(
  localModelId: string,
  modelFacts: Partial<ModelFacts> = {},
  modelParameters: ModelParameters,
  chat = true,
): RequestPlan {
  const thinkingDisabled =
    chat &&
    (modelParameters.thinkingEnabled === false || modelFacts.reasoningMode === "none");
  const parameters: ModelParameters = thinkingDisabled
    ? {
        ...modelParameters,
        thinkingEnabled: false,
        effort: null,
      }
    : { ...modelParameters };
  return {
    localModelId,
    upstreamModelId: localModelId,
    parameters,
    ...(chat && { chat: { thinkingActive: !thinkingDisabled } }),
    consumedParameters: [],
    constraints: {
      requiredFields: {},
      forbiddenFields: [],
    },
    warnings: [],
  };
}

/**
 * Step 4c: Read-only native proxy body validator against RequestPlan constraints.
 * Asserts forbidden fields, required fields and the endpoint's own model, thinking-off and
 * consumed-effort rules, while passing all other native messages, tools, sampling, and
 * extension fields through intact.
 */
export function validateNativeBody(
  parsedBody: Record<string, unknown>,
  plan: RequestPlan,
  protocol: EndpointProtocol,
  registry: ProtocolRegistry = protocolRegistry,
): void {
  const reject = (message = "请求参数与当前供应商或模型配置不符"): never => {
    throw new AppError("validation", message);
  };

  // 1. Forbidden fields (top-level keys or dot-paths) must be absent
  for (const field of plan.constraints.forbiddenFields) {
    if (readPath(parsedBody, field).exists) {
      reject(`请求体包含当前配置禁止的字段：${field}`);
    }
  }

  // 2. Required fields must match exact values at their dot-paths
  for (const [fieldPath, expected] of Object.entries(plan.constraints.requiredFields)) {
    const actual = readPath(parsedBody, fieldPath);
    if (!actual.exists || !isDeepStrictEqual(actual.value, expected)) {
      reject(`请求体缺少或偏离必需字段：${fieldPath}`);
    }
  }

  // 2b. Required non-empty strings (e.g. instructions)
  for (const fieldPath of plan.constraints.requiredNonEmptyStrings ?? []) {
    const actual = readPath(parsedBody, fieldPath);
    if (!actual.exists || typeof actual.value !== "string" || !actual.value.trim()) {
      reject(`请求体缺少必需的非空文本字段：${fieldPath}`);
    }
  }

  // 2c. Required array entries (e.g. include entries)
  for (const [fieldPath, requiredItems] of Object.entries(
    plan.constraints.requiredArrayItems ?? {},
  )) {
    const actual = readPath(parsedBody, fieldPath);
    if (!actual.exists || !Array.isArray(actual.value)) {
      reject(`请求体缺少必需数组项：${fieldPath}`);
    }
    const items = actual.value as unknown[];
    if (requiredItems.some(item => !items.some(v => isDeepStrictEqual(v, item)))) {
      reject(`请求体缺少必需数组项：${fieldPath}`);
    }
  }

  // 3. The endpoint owns the body model, its thinking-off rules and the consumed effort
  registry.findNativeChat(protocol)?.endpoint.validate(parsedBody, plan);
}
