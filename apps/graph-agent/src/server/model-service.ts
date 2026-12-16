import { createHash, randomUUID } from "node:crypto";
import {
  ContractValidationError,
  familyVersion,
  factRole,
  isNativeChatProtocol,
  modelEndpointDescriptor,
  modelEndpointDescriptors,
  modelModalities,
  operationForModelType,
  parameterApplies,
  primaryModalities,
  protocolFamilyDescriptors,
  type ActionAvailability,
  type AccountCatalogSummary,
  type CatalogSourceSummary,
  type ChangeModelPackRequest,
  type ChatCandidateAccount,
  type ChatCandidateEndpoint,
  type ChatCandidateModel,
  type ChatCandidatesSnapshot,
  type ChatThinkingOverride,
  type CommandContext,
  type EditManualModelRequest,
  type EditModelOverrideRequest,
  type EndpointProtocol,
  type EstimateModelCostRequest,
  type FamilyEndpointSummary,
  type GraphModelChangeReason,
  type GraphModelSnapshot,
  type ListModelsRequest,
  type MatchOpenRouterRequest,
  type ModelCatalogSourceKind,
  type ModelDetailView,
  type ModelEndpointDescriptor,
  type ModelEntryView,
  type ModelListItem,
  type ModelListPage,
  type ModelParameters,
  type ModelRefSelection,
  type ModelRequestPreview,
  type ModelRoute,
  type ModelRouteSummary,
  type ModelSelection,
  type ModelType,
  type OpenRouterCandidate,
  type PreviewModelRequest,
  type ProtocolFamily,
  type PublicError,
  type ReadEndpointSelectionRequest,
  type ReadModelDetailRequest,
  type RefreshCatalogRequest,
  type RouteBindingRequest,
  type SaveEndpointSelectionRequest,
  type SaveModelDraftRequest,
  type SelectPresetRequest,
} from "@astra-conductor/contract/graph-agent";
import {
  AppError,
  OpenRouterCatalog,
  SiteCatalogCache,
  compileModelRequestPlan,
  computeFamilyBindingRevision,
  computeRouteBindingRevision,
  defaultRoutesFromConfig,
  discoverRouteModels,
  discoverVendorFullCatalog,
  estimateCharge,
  isCustomProviderId,
  isLocalKeyAccount,
  matchOpenRouterModels,
  parseBillingWorkload,
  parseRateCard,
  previewModelChat,
  resolveAccountDisplay,
  resolveCatalogDiscoveryMode,
  resolveModelRoutes,
  toPublicError,
  type Account,
  type CatalogModelHint,
  type CommonProviderApplicationService,
  type ConnectionProviderSource,
  type CredentialEnvelope,
  type CredentialMutationGate,
  type CredentialService,
  type HttpPort,
  type ProviderOfferingModelPolicy,
  type ProviderRegistry,
  type RefreshCoordinator,
  type RequestPlan,
  type SelectedBusinessStorage,
} from "@astra-conductor/core/internal";
import { modelDisplayName } from "../model-family.js";
import {
  buildCatalogEvidenceView,
  computeModelEndpointSupport,
  filterCatalogByActiveBindings,
  mergeAccountCatalog,
  type AvailableEndpointInfo,
  type SourceRefreshBatch,
} from "./model-aggregation.js";
import { projectMatch, recordImport } from "./model-matching.js";
import { fetchPack, matchPreset, validateModelPack, type ValidatedPack } from "./model-pack.js";
import {
  GraphModelRepository,
  isLayerEmpty,
  settingsConflict,
  type AccountCatalogKey,
  type ConfigKey,
  type ConfigRow,
  type ModelConfigDocument,
  type StoredAccountCatalog,
  type StoredCatalogModel,
  type StoredOverrideLayer,
} from "./model-repository.js";
import {
  appliedPresetFields,
  basicCardRows,
  disabled,
  enabled,
  extractEntryFacts,
  isPublicOffering,
  priceKey,
  priceUnit,
  projectEntry,
  snapshotPreset,
  validateParameters,
} from "./model-resolution.js";
import { resolveModelTypeEvidence } from "./model-type-evidence.js";

interface Options {
  repository: GraphModelRepository;
  storage: SelectedBusinessStorage;
  providers: CommonProviderApplicationService;
  credentials: CredentialService;
  refresh: RefreshCoordinator;
  http: HttpPort;
  registry: ProviderRegistry;
  mutations: CredentialMutationGate;
  connectionProviders?: ConnectionProviderSource;
  customProviders?: {
    list(): ReadonlyArray<{
      providerId: string;
      name: string;
      icon: string | null;
      templateKind?: string;
      offerings: ReadonlyArray<{ offeringId: string; name: string }>;
    }>;
  };
  visibilityRef(): string;
  visible(): ReadonlySet<string> | null;
  publish(reason: GraphModelChangeReason): void;
}

function endpoint(protocol: EndpointProtocol): ModelEndpointDescriptor {
  const item = modelEndpointDescriptors.find((ep) => ep.protocol === protocol);
  if (!item) throw new AppError("validation", "未注册的模型端点");
  return item;
}

const EFFORT_ORDER: readonly string[] = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

function sortEffortLevels(levels: readonly string[]): string[] {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const level of levels) {
    if (!level || seen.has(level)) continue;
    seen.add(level);
    unique.push(level);
  }
  return unique
    .map((level, index) => ({
      level,
      rank: EFFORT_ORDER.indexOf(level.toLowerCase()),
      index,
    }))
    .sort((a, b) => {
      const ra = a.rank === -1 ? EFFORT_ORDER.length : a.rank;
      const rb = b.rank === -1 ? EFFORT_ORDER.length : b.rank;
      return ra - rb || a.index - b.index;
    })
    .map((item) => item.level);
}

function resolveEffortLevels(entry: ModelEntryView): string[] {
  const mode = entry.fields.reasoningMode.value;
  if (mode !== "effort") return [];
  const templateChoices = entry.parameterTemplate.fields.effort?.choices;
  if (Array.isArray(templateChoices) && templateChoices.length > 0) {
    return sortEffortLevels(
      templateChoices.filter((c): c is string => typeof c === "string" && c.length > 0),
    );
  }
  const modelLevels = entry.fields.effortLevels.value;
  if (Array.isArray(modelLevels) && modelLevels.length > 0) {
    return sortEffortLevels(modelLevels.filter((c) => typeof c === "string" && c.length > 0));
  }
  return ["low", "medium", "high"];
}

function available(action: ActionAvailability) {
  if (action.state !== "enabled")
    throw new AppError(
      "capability-unavailable",
      action.state === "disabled" ? action.reason : "当前操作不可用",
    );
}

function identity(account: Account) {
  return createHash("sha256")
    .update(JSON.stringify([account.provider, account.stableIdentity, account.id]))
    .digest("hex");
}

function defaultLayer(): StoredOverrideLayer {
  return {
    facts: {},
    prices: [],
    parameters: {},
    revision: "",
    updatedAt: "",
  };
}

function hasAnyUserConfig(row?: ConfigRow): boolean {
  if (!row) return false;
  if (row.modelType) return true;
  if (row.document.displayName || row.document.manual || row.document.endpoints) return true;
  if (!isLayerEmpty(row.document.shared)) return true;
  if (
    row.document.endpointOverrides &&
    Object.values(row.document.endpointOverrides).some((layer) => !isLayerEmpty(layer))
  )
    return true;
  return false;
}

export class GraphModelService {
  private readonly publicCatalog = new OpenRouterCatalog();
  private readonly siteCache = new SiteCatalogCache();
  private revision = 0;
  private readonly observers = new Set<(stopping?: boolean) => void>();
  private readonly tasks = new Map<
    string,
    { check: () => void; stop: AbortController; done: Promise<void> }
  >();
  private readonly failures = new Map<string, PublicError>();
  private readonly matched = new Map<string, { target: string; candidate: OpenRouterCandidate }>();

  constructor(private readonly options: Options) {}

  private get repo() {
    return this.options.repository;
  }

  getRevision() {
    return this.revision;
  }

  changed(reason: GraphModelChangeReason) {
    this.revision++;
    for (const fn of this.observers) fn();
    this.options.publish(reason);
  }

  bindingsChanged() {
    for (const task of this.tasks.values()) {
      try {
        task.check();
      } catch {
        task.stop.abort();
      }
    }
    this.changed("bindings");
  }

  watchCall(check: () => void, onStale: (err: AppError) => void) {
    const observer = (stopping = false) => {
      try {
        if (stopping) throw new AppError("service-unavailable", "服务正在停止");
        check();
      } catch (e) {
        onStale(e instanceof AppError ? e : new AppError("conflict", "模型绑定已失效"));
      }
    };
    this.observers.add(observer);
    return () => {
      this.observers.delete(observer);
    };
  }

  async stop() {
    for (const observer of this.observers) observer(true);
    for (const task of this.tasks.values()) task.stop.abort();
    await Promise.allSettled([...this.tasks.values()].map((t) => t.done));
  }

  private access(account: Account): ActionAvailability {
    const backend = this.options.providers.getBackend();
    if (backend.active !== "private" && backend.active !== "shared")
      return disabled("请连接凭据存储");
    if (!account.enabled) return disabled("账号已停用");
    if (account.credentialState !== "available") return disabled("账号凭据暂不可用");
    if (this.options.mutations.isFrozen) return disabled("凭据存储正在切换");
    return enabled;
  }

  private visibleAccount(input: CommandContext & { accountId: string }) {
    this.options.providers.assertContext(input);
    const account = this.options.storage.accounts.get(input.accountId);
    if (!account || this.options.visible()?.has(account.id) === false)
      throw new AppError("not-found", "账号不存在或不可访问");
    available(this.access(account));
    return account;
  }

  private getReadableAccount(accountId: string, providerId?: string, offeringId?: string): Account {
    const account = this.options.storage.accounts.get(accountId);
    if (!account || this.options.visible()?.has(account.id) === false)
      throw new AppError("not-found", "账号不存在或不可访问");
    if (providerId && account.provider !== providerId)
      throw new ContractValidationError("供应商与账号不匹配", "providerId");
    if (offeringId && account.offeringId !== offeringId)
      throw new ContractValidationError("接入点与账号不匹配", "offeringId");
    return account;
  }

  private resolvePolicy(providerId: string, offeringId: string): ProviderOfferingModelPolicy {
    return this.options.registry.resolveModelPolicy({
      providerId,
      offeringId,
      templateKind: this.options.connectionProviders?.templateKind?.(providerId),
    });
  }

  private getPolicy(providerId: string, offeringId: string): ProviderOfferingModelPolicy | null {
    return this.options.registry.getModelPolicy({
      providerId,
      offeringId,
      templateKind: this.options.connectionProviders?.templateKind?.(providerId),
    });
  }

  private policyContext(providerId: string, offeringId: string) {
    return {
      registry: this.options.registry,
      templateKind: this.options.connectionProviders?.templateKind?.(providerId),
      policy: this.getPolicy(providerId, offeringId),
    };
  }

  private receiptPoliciesFor(
    policy: ProviderOfferingModelPolicy,
  ): readonly ProviderOfferingModelPolicy[] {
    const shared = this.options.registry.listReceiptPolicies();
    return policy.transformReceipt && !shared.includes(policy) ? [...shared, policy] : shared;
  }

  private enrichFamilyRoutes(
    routes: ModelRoute[],
    account: Account,
    credentialRevision: string,
    policy: ProviderOfferingModelPolicy | null,
  ): ModelRoute[] {
    return routes.map((route) => {
      const protocolFamily = modelEndpointDescriptor(route.protocol).protocolFamily;
      const peers = routes.filter(
        (r) => modelEndpointDescriptor(r.protocol).protocolFamily === protocolFamily,
      );
      const consistent = peers.every(
        (r) => r.baseUrl === route.baseUrl && familyVersion(r) === familyVersion(route),
      );
      const familyBindingRevision = consistent
        ? computeFamilyBindingRevision({
            accountId: account.id,
            providerId: account.provider,
            offeringId: account.offeringId,
            protocolFamily,
            baseUrl: route.baseUrl,
            protocolVersion: familyVersion(route),
            endpointRevisions: route.familyBindingRevision ?? peers.map((r) => r.bindingRevision),
            credentialRevision,
          })
        : undefined;
      let familyCatalog: ModelRoute["familyCatalog"] = "native";
      if (policy?.catalogMode === "vendor") familyCatalog = "vendor";
      if (!consistent || !protocolFamilyDescriptors[protocolFamily].catalogPath)
        familyCatalog = "none";
      if (route.familyPolicy?.catalog === "none" || policy?.catalogMode === "none")
        familyCatalog = "none";
      return { ...route, protocolFamily, familyBindingRevision, familyCatalog };
    });
  }

  private resolveLocalRoutes(
    account: Account,
    policy: ProviderOfferingModelPolicy | null,
  ): ModelRoute[] | null {
    const source = this.options.connectionProviders;
    const isLocalKey =
      isLocalKeyAccount(account, (id) => this.options.registry.findOffering(id)) ||
      (account.authMethod === "api-key" &&
        typeof account.publicMetadata.credentialBindingRevision === "string" &&
        Boolean(policy?.routeConfig));

    if (isLocalKey) {
      const revision = account.publicMetadata.credentialBindingRevision;
      if (!revision || typeof revision !== "string") return [];
      let endpoints: ModelRoute[];
      if (isCustomProviderId(account.provider)) {
        endpoints = source?.routes(account.provider, account.offeringId) ?? [];
      } else if (policy?.routeConfig) {
        if (policy.routeConfig.mode === "fixed") {
          endpoints = defaultRoutesFromConfig(
            policy.routeConfig,
            account.offeringId,
            "official-v1",
          );
        } else if (revision.startsWith("default-") || revision.startsWith("official-")) {
          endpoints = defaultRoutesFromConfig(policy.routeConfig, account.offeringId, "default-v1");
        } else {
          endpoints = source?.accountRoutes?.(account.id) ?? [];
        }
      } else {
        endpoints = [];
      }
      return this.enrichFamilyRoutes(endpoints, account, revision, policy).map((item) => ({
        ...item,
        bindingRevision: computeRouteBindingRevision({
          accountId: account.id,
          providerId: account.provider,
          offeringId: account.offeringId,
          protocol: item.protocol,
          endpointRevision: item.bindingRevision,
          credentialRevision: revision,
        }),
      }));
    }

    const owner = this.options.registry.findOffering(account.offeringId);
    const routeConfig = policy?.routeConfig ?? owner?.offering.routeConfig;
    if (routeConfig) {
      if (
        !policy &&
        (owner?.provider !== account.provider ||
          !owner.offering.authMethods.some((method) => method.method === account.authMethod))
      ) {
        return [];
      }
      const fixed = defaultRoutesFromConfig(routeConfig, account.offeringId);
      return this.enrichFamilyRoutes(fixed, account, account.stableIdentity, policy);
    }

    return null;
  }

  private resolveLocalRoute(
    account: Account,
    protocol: EndpointProtocol,
    expectedBindingRevision: string,
    policy: ProviderOfferingModelPolicy | null,
  ): ModelRoute | null {
    const routes = this.resolveLocalRoutes(account, policy);
    if (routes === null) return null;
    const found = routes.find((r) => r.protocol === protocol);
    if (!found || found.bindingRevision !== expectedBindingRevision)
      throw new AppError("stale-binding", "模型连接已变更");
    return found;
  }

  /** Configured routes plus sibling endpoints sharing the same protocol family root. */
  private catalogRoutes(account: Account): ModelRouteSummary[] {
    const policy = this.getPolicy(account.provider, account.offeringId) ?? undefined;
    const routes = resolveModelRoutes(account, undefined, this.options.connectionProviders, policy);
    const present = new Set(routes.map((route) => route.protocol));
    const peers = new Map<ProtocolFamily, ModelRouteSummary>();
    for (const route of routes) {
      const family = route.protocolFamily ?? endpoint(route.protocol).protocolFamily;
      if (route.familyBindingRevision && !peers.has(family)) peers.set(family, route);
    }
    const siblings = modelEndpointDescriptors.flatMap((descriptor) => {
      if (present.has(descriptor.protocol) || policy?.requiresEndpointDeclaration) return [];
      const peer = peers.get(descriptor.protocolFamily);
      if (!peer?.familyBindingRevision) return [];
      return [
        {
          protocol: descriptor.protocol,
          protocolFamily: descriptor.protocolFamily,
          familyBindingRevision: peer.familyBindingRevision,
          familyCatalog: peer.familyCatalog,
          bindingRevision: createHash("sha256")
            .update(
              JSON.stringify(["family-endpoint", descriptor.protocol, peer.familyBindingRevision]),
            )
            .digest("hex"),
        },
      ];
    });
    return [...routes, ...siblings];
  }

  private realRoutes(account: Account): ModelRouteSummary[] {
    const policy = this.getPolicy(account.provider, account.offeringId) ?? undefined;
    return resolveModelRoutes(account, undefined, this.options.connectionProviders, policy);
  }

  private accountCatalogKey(account: Account): AccountCatalogKey {
    return {
      visibilityRef: this.options.visibilityRef(),
      providerId: account.provider,
      offeringId: account.offeringId,
      accountId: account.id,
    };
  }

  private accountTaskKey(
    contextId: string,
    key: AccountCatalogKey,
    source?: ModelCatalogSourceKind,
  ) {
    return JSON.stringify([
      contextId,
      key.visibilityRef,
      key.providerId,
      key.offeringId,
      key.accountId,
      source ?? "*",
    ]);
  }

  private configKey(
    ref: { providerId: string; accountId: string; modelId: string },
    offeringId: string,
    pub = false,
  ): ConfigKey {
    return {
      providerId: ref.providerId,
      offeringId,
      modelId: ref.modelId,
      accountId: pub ? null : ref.accountId,
    };
  }

  private activeFamilyBindings(routes: readonly ModelRouteSummary[]): Map<ProtocolFamily, string> {
    const map = new Map<ProtocolFamily, string>();
    for (const r of routes) {
      if (r.familyCatalog === "none") continue;
      const family = r.protocolFamily ?? endpoint(r.protocol).protocolFamily;
      if (r.familyBindingRevision && !map.has(family)) map.set(family, r.familyBindingRevision);
    }
    return map;
  }

  private hydrateDeclarationAddresses(
    account: Account,
    catalog: StoredAccountCatalog | undefined,
  ): StoredAccountCatalog | undefined {
    if (!catalog) return undefined;
    const local =
      this.resolveLocalRoutes(account, this.getPolicy(account.provider, account.offeringId)) ?? [];
    for (const model of catalog.models) {
      for (const declaration of model.endpointDeclarations ?? []) {
        if (declaration.addressSource !== "adapter" || declaration.address) continue;
        const protocol = declaration.protocols[0];
        if (!protocol) continue;
        const descriptor = endpoint(protocol);
        const configured =
          local.find((r) => r.protocol === protocol) ??
          local.find((r) => endpoint(r.protocol).protocolFamily === descriptor.protocolFamily);
        const relPath =
          configured?.protocol === protocol
            ? (configured.relativePath ?? descriptor.relativePath)
            : descriptor.relativePath;
        declaration.address = configured
          ? configured.baseUrl.replace(/\/+$/, "") + "/" + relPath
          : relPath;
      }
    }
    return catalog;
  }

  private readAccountCatalog(
    account: Account,
    routes = this.catalogRoutes(account),
  ): StoredAccountCatalog | undefined {
    if (this.access(account).state !== "enabled") return undefined;
    const raw = this.repo.getAccountCatalog(this.accountCatalogKey(account));
    const filtered = filterCatalogByActiveBindings(raw, this.activeFamilyBindings(routes));
    return this.hydrateDeclarationAddresses(account, filtered);
  }

  private discoveryMode(
    account: Account,
    routes: readonly ModelRouteSummary[] = this.realRoutes(account),
  ) {
    const policy = this.getPolicy(account.provider, account.offeringId) ?? undefined;
    return resolveCatalogDiscoveryMode(
      account,
      routes as unknown as ModelRoute[],
      this.options.connectionProviders,
      policy,
    );
  }

  private expectedCatalogSources(
    account: Account,
    routes: readonly ModelRouteSummary[] = this.realRoutes(account),
  ): ModelCatalogSourceKind[] {
    const mode = this.discoveryMode(account, routes);
    if (mode === "manual-only") return [];
    if (mode === "vendor-full") return ["openrouter-catalog"];
    const families = new Set<ModelCatalogSourceKind>();
    if (mode === "vendor-filtered") families.add("site-catalog");
    for (const r of routes) {
      if (r.familyCatalog === "none" || !r.familyBindingRevision) continue;
      const family = r.protocolFamily ?? endpoint(r.protocol).protocolFamily;
      if (protocolFamilyDescriptors[family].supportsCatalog) {
        families.add(family);
      }
    }
    return [...families];
  }

  private buildSourceSummaries(
    account: Account,
    catalog: StoredAccountCatalog | undefined,
    routes: readonly ModelRouteSummary[],
  ): CatalogSourceSummary[] {
    const expected = this.expectedCatalogSources(account, routes);
    const allSources = new Set<ModelCatalogSourceKind>(expected);
    for (const src of Object.keys(catalog?.sources ?? {}) as ModelCatalogSourceKind[]) {
      allSources.add(src);
    }
    const key = this.accountCatalogKey(account);
    const ctxId = this.options.providers.getBackend().contextId;

    return [...allSources].map((source) => {
      const stored = catalog?.sources[source];
      const liveFailure =
        this.failures.get(this.accountTaskKey(ctxId, key, source)) ??
        (stored?.lastError
          ? { code: stored.lastError.code, message: stored.lastError.message, retryable: true }
          : null);
      const count = (catalog?.models ?? []).filter((m) =>
        Object.hasOwn(m.observedBy, source),
      ).length;
      if (liveFailure && !stored?.catalogRevision) {
        return {
          source,
          state: "error",
          fetchedAt: stored?.fetchedAt ?? null,
          catalogRevision: null,
          modelCount: count,
          error: liveFailure,
        };
      }
      if (stored?.catalogRevision) {
        return {
          source,
          state: liveFailure ? "error" : "ready",
          fetchedAt: stored.fetchedAt,
          catalogRevision: stored.catalogRevision,
          modelCount: count,
          error: liveFailure,
        };
      }
      return {
        source,
        state: "not-loaded",
        fetchedAt: null,
        catalogRevision: null,
        modelCount: 0,
        error: liveFailure,
      };
    });
  }

  private isAccountRefreshing(account: Account): boolean {
    const key = this.accountCatalogKey(account);
    const prefix = JSON.stringify([
      this.options.providers.getBackend().contextId,
      key.visibilityRef,
      key.providerId,
      key.offeringId,
      key.accountId,
    ]).slice(0, -1);
    for (const taskKey of this.tasks.keys()) {
      if (taskKey.startsWith(prefix)) return true;
    }
    return false;
  }

  private availableEndpointsFor(
    account: Account,
    routes: readonly ModelRouteSummary[] = this.catalogRoutes(account),
    real = new Set(this.realRoutes(account).map((r) => r.protocol)),
  ): AvailableEndpointInfo[] {
    const access = this.access(account);
    const seen = new Set<EndpointProtocol>();
    const list: AvailableEndpointInfo[] = [];
    for (const r of routes) {
      if (seen.has(r.protocol)) continue;
      seen.add(r.protocol);
      const desc = endpoint(r.protocol);
      list.push({
        protocol: r.protocol,
        protocolFamily: desc.protocolFamily,
        bindingRevision: r.bindingRevision ?? null,
        hidden: desc.hidden,
        executable: access.state === "enabled" && real.has(r.protocol) && desc.chatExecutable,
      });
    }
    return list;
  }

  private representativeEndpoint(
    modelType: ModelType | null,
    supportEndpoints: readonly { protocol: EndpointProtocol }[],
    routes: readonly ModelRouteSummary[],
  ): ModelEndpointDescriptor {
    if (supportEndpoints.length) return endpoint(supportEndpoints[0]!.protocol);
    if (modelType) {
      const matching = modelEndpointDescriptors.find((d) =>
        d.supportedModelTypes.includes(modelType),
      );
      if (matching) return matching;
    }
    if (routes.length) return endpoint(routes[0]!.protocol);
    return endpoint("openai-chat");
  }

  getSnapshot(): GraphModelSnapshot {
    const backend = this.options.providers.getBackend();
    const state = this.repo.state();
    const pack = this.repo.activePack(state.active);
    const visible = this.options.visible();
    const accounts = this.options.storage.accounts
      .list()
      .filter((a) => !visible || visible.has(a.id));

    const accountCatalogs: AccountCatalogSummary[] = [];
    for (const account of accounts) {
      const policy = this.getPolicy(account.provider, account.offeringId);
      const real = this.realRoutes(account);
      const routes = this.catalogRoutes(account);
      if (!routes.length && !policy?.discoveryMode) continue;
      const mode = this.discoveryMode(account, real);
      const catalog = this.readAccountCatalog(account, routes);
      const sources = this.buildSourceSummaries(account, catalog, real);
      const refreshing = this.isAccountRefreshing(account);
      const incomplete =
        sources.some((s) => s.state === "error") ||
        Object.values(catalog?.sources ?? {}).some((s) => s?.incomplete);
      const anyReady = sources.some((s) => Boolean(s.catalogRevision));
      const catalogState: AccountCatalogSummary["catalog"] =
        mode === "manual-only"
          ? { state: "unavailable", reason: "该接入点使用手工模型登记" }
          : anyReady && catalog
            ? {
                state: "ready",
                catalogRevision:
                  Object.values(catalog.sources)
                    .map((s) => s?.catalogRevision ?? "")
                    .filter(Boolean)
                    .join(":") || catalog.updatedAt,
                fetchedAt: catalog.updatedAt,
                stale: incomplete,
              }
            : { state: "not-loaded" };

      const families = [
        ...new Set(routes.map((r) => r.protocolFamily ?? endpoint(r.protocol).protocolFamily)),
      ];
      const access = this.access(account);
      const endpoints: FamilyEndpointSummary[] = routes.map((r) => {
        const desc = endpoint(r.protocol);
        return {
          protocol: r.protocol,
          protocolFamily: desc.protocolFamily,
          label: desc.label,
          modelType: desc.modelType,
          operation: desc.operation,
          bindingRevision: r.bindingRevision,
          register: policy?.requiresEndpointDeclaration
            ? disabled("此接入点仅支持目录已声明的端点")
            : access,
          ...(desc.hidden ? { hidden: true } : {}),
        };
      });
      const configuredRows = this.repo
        .listForOffering(account.provider, account.offeringId, account.id)
        .filter((row) => row.accountIdentity === identity(account) && hasAnyUserConfig(row));

      const display = resolveAccountDisplay(
        account,
        isLocalKeyAccount(account, (id) => this.options.registry.findOffering(id)),
      );
      accountCatalogs.push({
        providerId: account.provider,
        offeringId: account.offeringId,
        accountId: account.id,
        accountDisplayName: display.primary,
        discoveryMode: mode,
        catalog: catalogState,
        refreshing,
        incomplete,
        sources,
        families,
        endpoints,
        refresh:
          mode === "manual-only" ? disabled("该接入点无远程目录接口，请手工登记模型") : access,
        register: policy?.requiresEndpointDeclaration
          ? disabled("此接入点仅支持目录已声明的端点")
          : access,
        configuredModels: configuredRows.map((row) => ({
          modelId: row.modelId,
          displayName: row.document.displayName ?? row.modelId,
        })),
      });
    }

    return {
      stamp: {
        instanceId: this.options.providers.instanceId,
        scope: "graph-agent.models",
        revision: this.revision,
      },
      backend: {
        contextId: backend.contextId,
        selected: backend.selected,
        active: backend.active,
      },
      generatedAt: new Date().toISOString(),
      settingsRevision: state.revision,
      pack: {
        active: state.active,
        previous: state.previous,
        updateConfigured: Boolean(process.env.GRAPH_AGENT_MODEL_PACK_URL),
      },
      presets: pack.presets.map((p) => ({
        key: p.key,
        vendor: p.vendor,
        modelId: p.modelId,
        displayName: p.displayName,
        revision: p.revision,
        referenceUrl: p.referenceUrl,
        checkedAt: p.checkedAt,
        family: p.family,
        series: p.series,
        operations: p.capabilities.map((c) => c.operation),
      })),
      accountCatalogs,
    };
  }

  async listChatCandidates(): Promise<ChatCandidatesSnapshot> {
    const backend = this.options.providers.getBackend();
    const state = this.repo.state();
    const pack = this.repo.activePack(state.active);
    const vis = this.options.visibilityRef();
    const visible = this.options.visible();
    const providerSnap = await this.options.providers.getSnapshot();
    const providerNameById = new Map<string, string>();
    const providerIconKeyById = new Map<string, string | null>();
    const providerCustomIconById = new Map<
      string,
      { icon: string | null; templateKind?: string }
    >();
    const offeringNameByKey = new Map<string, string>();
    for (const p of providerSnap.providers) {
      providerNameById.set(p.provider, p.displayName);
      providerIconKeyById.set(p.provider, p.iconKey ?? null);
      for (const o of p.offerings) {
        offeringNameByKey.set(`${p.provider}:${o.id}`, o.displayName);
      }
    }
    for (const cp of this.options.customProviders?.list() ?? []) {
      providerNameById.set(cp.providerId, cp.name);
      providerCustomIconById.set(cp.providerId, {
        icon: cp.icon ?? null,
        templateKind: cp.templateKind,
      });
      for (const o of cp.offerings) {
        offeringNameByKey.set(`${cp.providerId}:${o.offeringId}`, o.name);
      }
    }

    const accounts = this.options.storage.accounts
      .list()
      .filter((a) => !visible || visible.has(a.id));

    const result: ChatCandidateAccount[] = [];
    for (const account of accounts) {
      const policy = this.getPolicy(account.provider, account.offeringId);
      const real = this.realRoutes(account);
      const routes = this.catalogRoutes(account);
      if (!routes.length && !policy?.discoveryMode) continue;
      const mode = this.discoveryMode(account, real);
      const catalog = this.readAccountCatalog(account, routes);
      const sources = this.buildSourceSummaries(account, catalog, real);
      const refreshing = this.isAccountRefreshing(account);
      const incomplete =
        sources.some((s) => s.state === "error") ||
        Object.values(catalog?.sources ?? {}).some((s) => s?.incomplete);
      const anyReady = sources.some((s) => Boolean(s.catalogRevision));
      const catalogState: ChatCandidateAccount["catalog"] =
        mode === "manual-only"
          ? { state: "unavailable", reason: "该接入点使用手工模型登记" }
          : anyReady && catalog
            ? {
                state: "ready",
                catalogRevision:
                  Object.values(catalog.sources)
                    .map((s) => s?.catalogRevision ?? "")
                    .filter(Boolean)
                    .join(":") || catalog.updatedAt,
                fetchedAt: catalog.updatedAt,
                stale: incomplete,
              }
            : { state: "not-loaded" };

      const access = this.access(account);
      const refresh =
        mode === "manual-only" ? disabled("该接入点无远程目录接口，请手工登记模型") : access;
      const display = resolveAccountDisplay(
        account,
        isLocalKeyAccount(account, (id) => this.options.registry.findOffering(id)),
      );

      const candidateModels: ChatCandidateModel[] = [];
      if (access.state === "enabled") {
        const realSet = new Set(real.map((r) => r.protocol));
        const availableEndpoints = this.availableEndpointsFor(account, routes, realSet);
        const accId = identity(account);
        const accountRows = new Map(
          this.repo
            .listForOffering(account.provider, account.offeringId, account.id)
            .filter((r) => r.accountIdentity === accId)
            .map((r) => [r.modelId, r]),
        );
        const offeringRows = isPublicOffering(account.provider)
          ? new Map(
              this.repo
                .listForOffering(account.provider, account.offeringId, null)
                .map((r) => [r.modelId, r]),
            )
          : new Map<string, ConfigRow>();

        const catalogMap = new Map((catalog?.models ?? []).map((m) => [m.modelId, m]));
        const allIds = new Set<string>(catalogMap.keys());
        for (const [id, row] of accountRows.entries()) {
          if (row.document.manual?.visibilityRef === vis) allIds.add(id);
        }

        const sortedIds = [...allIds].sort((a, b) => a.localeCompare(b));
        for (const modelId of sortedIds) {
          const catModel = catalogMap.get(modelId);
          const localRow = accountRows.get(modelId);
          const commonRow = offeringRows.get(modelId);
          const manual = localRow?.document.manual?.visibilityRef === vis;
          if (!catModel && !manual) continue;
          const presence: ChatCandidateModel["presence"] = catModel
            ? manual
              ? "remote-and-manual"
              : "remote"
            : "manual";

          const chosenPresetKey =
            localRow?.document.shared?.presetKey ?? commonRow?.document.shared?.presetKey;
          const preset = chosenPresetKey
            ? pack.byKey.get(chosenPresetKey)
            : matchPreset(pack.byExactId, modelId);
          const evidence = resolveModelTypeEvidence({
            accountRow: localRow,
            offeringRow: commonRow,
            catalogModel: catModel,
            preset,
            pack,
            manual,
          });
          if (evidence.modelType !== "text-llm" || evidence.catalogAnomaly) continue;

          const batchSupported =
            (localRow?.document.shared?.facts?.batchSupported ??
              commonRow?.document.shared?.facts?.batchSupported ??
              catModel?.facts.batchSupported) === "supported";

          const support = computeModelEndpointSupport({
            modelType: evidence.modelType,
            batchSupported,
            availableEndpoints,
            catalogModel: catModel,
            manual,
            savedSelection: localRow?.document.endpoints?.selected,
            inheritedSelection: commonRow?.document.endpoints?.selected,
            scope: "account",
          });

          const endpoints: ChatCandidateEndpoint[] = [];
          for (const exe of support.executableEndpoints) {
            if (!exe.bindingRevision || !isNativeChatProtocol(exe.protocol)) continue;
            const epDesc = endpoint(exe.protocol);
            if (epDesc.modelType !== "text-llm" || epDesc.operation !== "chat") continue;
            const sel: ModelSelection = {
              providerId: account.provider,
              accountId: account.id,
              protocol: exe.protocol,
              modelId,
            };
            const entry = projectEntry(
              this.repo,
              sel,
              account.offeringId,
              epDesc,
              vis,
              access,
              localRow,
              commonRow,
              catModel,
              catalog,
              state,
              this.policyContext(account.provider, account.offeringId),
              { target: exe.protocol },
            );
            if (entry.actions.select.state !== "enabled") continue;
            const reasoningMode = entry.fields.reasoningMode.value;
            const effortLevels = resolveEffortLevels(entry);
            const defaultThinkingEnabled =
              reasoningMode === "none" ? false : (entry.parameters.thinkingEnabled ?? true);
            const defaultEffort = defaultThinkingEnabled
              ? (entry.parameters.effort ?? entry.fields.defaultEffort.value ?? null)
              : null;
            endpoints.push({
              protocol: exe.protocol,
              protocolFamily: epDesc.protocolFamily,
              label: epDesc.label,
              relativePath: epDesc.relativePath,
              bindingRevision: exe.bindingRevision,
              reasoningMode,
              reasoningOutputMode: entry.fields.reasoningOutputMode.value,
              effortLevels,
              defaultEffort,
              defaultThinkingEnabled,
              contextWindow: entry.parameters.contextWindow ?? entry.fields.contextWindow.value,
              maxOutputTokens:
                entry.parameters.maxOutputTokens ?? entry.fields.maxOutputTokens.value,
              parameters: entry.parameters,
            });
          }

          if (!endpoints.length) continue;

          const matches = pack.byExactId.get(modelId) ?? [];
          const displayName =
            localRow?.document.displayName ??
            [
              catModel?.displayName,
              matches.length === 1 ? matches[0]?.displayName : undefined,
            ].find((n) => n?.trim() && n !== modelId) ??
            modelDisplayName(modelId, pack.familyNames);

          candidateModels.push({
            modelId,
            displayName,
            presence,
            endpoints,
          });
        }
      }

      const customIconMeta = providerCustomIconById.get(account.provider);
      result.push({
        providerId: account.provider,
        providerDisplayName: providerNameById.get(account.provider) ?? account.provider,
        providerIconKey: providerIconKeyById.get(account.provider) ?? null,
        providerIcon: customIconMeta?.icon ?? null,
        providerTemplateKind: customIconMeta?.templateKind ?? null,
        offeringId: account.offeringId,
        offeringDisplayName:
          offeringNameByKey.get(`${account.provider}:${account.offeringId}`) ?? account.offeringId,
        accountId: account.id,
        accountDisplayName: display.primary,
        discoveryMode: mode,
        catalog: catalogState,
        refreshing,
        incomplete,
        access,
        refresh,
        models: candidateModels,
      });
    }

    return {
      instanceId: this.options.providers.instanceId,
      contextId: backend.contextId,
      settingsRevision: state.revision,
      generatedAt: new Date().toISOString(),
      accounts: result,
    };
  }

  private buildModelListItems(
    account: Account,
    scope: "account" | "offering",
    catalog: StoredAccountCatalog | undefined,
    routes: readonly ModelRouteSummary[],
    real: Set<EndpointProtocol>,
  ): { items: ModelListItem[]; catalogMap: Map<string, StoredCatalogModel> } {
    const state = this.repo.state();
    const pack = this.repo.activePack(state.active);
    const vis = this.options.visibilityRef();
    const accId = identity(account);
    const availableEndpoints = this.availableEndpointsFor(account, routes, real);

    const accountRows = new Map(
      this.repo
        .listForOffering(account.provider, account.offeringId, account.id)
        .filter((r) => r.accountIdentity === accId)
        .map((r) => [r.modelId, r]),
    );
    const offeringRows = isPublicOffering(account.provider)
      ? new Map(
          this.repo
            .listForOffering(account.provider, account.offeringId, null)
            .map((r) => [r.modelId, r]),
        )
      : new Map<string, ConfigRow>();

    const catalogMap = new Map((catalog?.models ?? []).map((m) => [m.modelId, m]));
    const allIds = new Set<string>(catalogMap.keys());
    if (scope === "account") {
      for (const id of accountRows.keys()) allIds.add(id);
    }
    for (const id of offeringRows.keys()) allIds.add(id);

    const items: ModelListItem[] = [];
    for (const modelId of allIds) {
      const catModel = catalogMap.get(modelId);
      const localRow = scope === "account" ? accountRows.get(modelId) : undefined;
      const commonRow = offeringRows.get(modelId);
      const manual = localRow?.document.manual?.visibilityRef === vis;
      const presence: ModelListItem["presence"] = catModel
        ? manual
          ? "remote-and-manual"
          : "remote"
        : manual
          ? "manual"
          : "missing";

      const chosenPresetKey =
        localRow?.document.shared?.presetKey ?? commonRow?.document.shared?.presetKey;
      const preset = chosenPresetKey
        ? pack.byKey.get(chosenPresetKey)
        : matchPreset(pack.byExactId, modelId);
      const evidence = resolveModelTypeEvidence({
        accountRow: localRow,
        offeringRow: commonRow,
        catalogModel: catModel,
        preset,
        pack,
        manual,
      });

      const batchSupported =
        (localRow?.document.shared?.facts?.batchSupported ??
          commonRow?.document.shared?.facts?.batchSupported ??
          catModel?.facts.batchSupported) === "supported";

      const support = computeModelEndpointSupport({
        modelType: evidence.modelType,
        batchSupported,
        availableEndpoints,
        catalogModel: catModel,
        manual,
        savedSelection:
          scope === "account"
            ? localRow?.document.endpoints?.selected
            : commonRow?.document.endpoints?.selected,
        inheritedSelection:
          scope === "account" ? commonRow?.document.endpoints?.selected : undefined,
        scope,
      });

      const unadaptedProtocolCount = new Set(
        (catModel?.endpointDeclarations ?? [])
          .filter((d) => d.adaptation === "unadapted")
          .map((d) => d.key),
      ).size;

      const activeRow = scope === "account" ? localRow : commonRow;
      const configuredProtocols = Object.keys(
        activeRow?.document.endpointOverrides ?? {},
      ) as EndpointProtocol[];
      const configured = hasAnyUserConfig(activeRow);

      const matches = pack.byExactId.get(modelId) ?? [];
      const displayName =
        localRow?.document.displayName ??
        [catModel?.displayName, matches.length === 1 ? matches[0]?.displayName : undefined].find(
          (n) => n?.trim() && n !== modelId,
        ) ??
        modelDisplayName(modelId, pack.familyNames);

      const primary = evidence.modelType ? primaryModalities(evidence.modelType) : null;
      const inputModalities =
        localRow?.document.shared?.facts?.inputModalities ??
        commonRow?.document.shared?.facts?.inputModalities ??
        catModel?.facts.inputModalities ??
        (primary ? [primary.input] : []);
      const outputModalities =
        localRow?.document.shared?.facts?.outputModalities ??
        commonRow?.document.shared?.facts?.outputModalities ??
        catModel?.facts.outputModalities ??
        (primary ? [primary.output] : []);

      items.push({
        modelId,
        displayName,
        presence,
        configured,
        executable: support.executableEndpoints.length > 0 && !evidence.catalogAnomaly,
        modelType: evidence.modelType,
        typeSource: evidence.typeSource,
        typeSourceLabel: evidence.typeSourceLabel,
        ...(evidence.catalogAnomaly ? { catalogAnomaly: evidence.catalogAnomaly } : {}),
        inputModalities: [...inputModalities],
        outputModalities: [...outputModalities],
        effectiveEndpointCount: support.effectiveEndpoints.length,
        effectiveProtocols: support.effectiveEndpoints.map((e) => e.protocol),
        configuredProtocols,
        unadaptedProtocolCount,
      });
    }

    items.sort((a, b) => a.modelId.localeCompare(b.modelId));
    return { items, catalogMap };
  }

  listModels(input: ListModelsRequest): ModelListPage {
    const account = this.getReadableAccount(input.accountId, input.providerId, input.offeringId);
    if (input.scope === "offering" && !isPublicOffering(account.provider)) {
      throw new ContractValidationError("自定义接入仅支持账号配置", "scope");
    }
    const realRoutes = this.realRoutes(account);
    const routes = this.catalogRoutes(account);
    const realSet = new Set(realRoutes.map((r) => r.protocol));
    const catalog = this.readAccountCatalog(account, routes);
    const mode = this.discoveryMode(account, realRoutes);
    const sources = this.buildSourceSummaries(account, catalog, realRoutes);
    const refreshing = this.isAccountRefreshing(account);
    const incomplete =
      sources.some((s) => s.state === "error") ||
      Object.values(catalog?.sources ?? {}).some((s) => s?.incomplete);
    const anyReady = sources.some((s) => Boolean(s.catalogRevision));
    const catalogState: ModelListPage["catalog"] =
      mode === "manual-only"
        ? { state: "unavailable", reason: "该接入点使用手工模型登记" }
        : anyReady && catalog
          ? {
              state: "ready",
              catalogRevision:
                Object.values(catalog.sources)
                  .map((s) => s?.catalogRevision ?? "")
                  .filter(Boolean)
                  .join(":") || catalog.updatedAt,
              fetchedAt: catalog.updatedAt,
              stale: incomplete,
            }
          : { state: "not-loaded" };

    const { items: allItems, catalogMap } = this.buildModelListItems(
      account,
      input.scope,
      catalog,
      routes,
      realSet,
    );

    // Filter by protocolFamily / protocol / modelType / search first (before status counts)
    const searchLower = input.search?.trim().toLowerCase() ?? "";
    const baseFiltered = allItems.filter((item) => {
      if (input.protocolFamily) {
        const cat = catalogMap.get(item.modelId);
        const inObserved = cat ? Object.hasOwn(cat.observedBy, input.protocolFamily) : false;
        const inEffective = item.effectiveProtocols.some(
          (p) => endpoint(p).protocolFamily === input.protocolFamily,
        );
        if (!inObserved && !inEffective) return false;
      }
      if (input.protocol && !item.effectiveProtocols.includes(input.protocol)) return false;
      if (input.modelType && item.modelType !== input.modelType) return false;
      if (
        searchLower &&
        !item.modelId.toLowerCase().includes(searchLower) &&
        !item.displayName.toLowerCase().includes(searchLower)
      ) {
        return false;
      }
      return true;
    });

    const isAnomaly = (item: ModelListItem) => Boolean(item.catalogAnomaly || !item.modelType);
    const isUnadapted = (item: ModelListItem) =>
      item.effectiveEndpointCount === 0 && item.unadaptedProtocolCount > 0;

    const counts = {
      all: baseFiltered.length,
      configured: baseFiltered.filter((i) => i.configured).length,
      executable: baseFiltered.filter((i) => i.executable).length,
      anomaly: baseFiltered.filter(isAnomaly).length,
      unadapted: baseFiltered.filter(isUnadapted).length,
    };

    const statusFiltered = baseFiltered.filter((item) => {
      switch (input.status ?? "all") {
        case "configured":
          return item.configured;
        case "executable":
          return item.executable;
        case "anomaly":
          return isAnomaly(item);
        case "unadapted":
          return isUnadapted(item);
        default:
          return true;
      }
    });

    const pageSize = input.pageSize ?? 200;
    const total = statusFiltered.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(Math.max(1, input.page ?? 1), totalPages);
    const start = (page - 1) * pageSize;
    const items = statusFiltered.slice(start, start + pageSize);

    return {
      providerId: account.provider,
      offeringId: account.offeringId,
      accountId: account.id,
      scope: input.scope,
      discoveryMode: mode,
      catalog: catalogState,
      refreshing,
      incomplete,
      sources,
      total,
      page,
      pageSize,
      counts,
      items,
    };
  }

  readModelDetail(input: ReadModelDetailRequest): ModelDetailView {
    const account = this.getReadableAccount(input.accountId, input.providerId, input.offeringId);
    if (input.scope === "offering" && !isPublicOffering(account.provider)) {
      throw new ContractValidationError("自定义接入仅支持账号配置", "scope");
    }
    const state = this.repo.state();
    const pack = this.repo.activePack(state.active);
    const realRoutes = this.realRoutes(account);
    const routes = this.catalogRoutes(account);
    const realSet = new Set(realRoutes.map((r) => r.protocol));
    const catalog = this.readAccountCatalog(account, routes);
    const catModel = catalog?.models.find((m) => m.modelId === input.modelId);
    const vis = this.options.visibilityRef();
    const accId = identity(account);

    const rawLocal = this.repo.get(
      this.configKey(
        { providerId: account.provider, accountId: account.id, modelId: input.modelId },
        account.offeringId,
        false,
      ),
    );
    const localRow =
      input.scope === "account" && rawLocal?.accountIdentity === accId ? rawLocal : undefined;
    const commonRow = isPublicOffering(account.provider)
      ? this.repo.get(
          this.configKey(
            { providerId: account.provider, accountId: account.id, modelId: input.modelId },
            account.offeringId,
            true,
          ),
        )
      : undefined;

    const manual = localRow?.document.manual?.visibilityRef === vis;
    const presence: ModelDetailView["presence"] = catModel
      ? manual
        ? "remote-and-manual"
        : "remote"
      : manual
        ? "manual"
        : "missing";

    const chosenPresetKey =
      localRow?.document.shared?.presetKey ?? commonRow?.document.shared?.presetKey;
    const preset = chosenPresetKey
      ? pack.byKey.get(chosenPresetKey)
      : matchPreset(pack.byExactId, input.modelId);
    const evidence = resolveModelTypeEvidence({
      accountRow: localRow,
      offeringRow: commonRow,
      catalogModel: catModel,
      preset,
      pack,
      manual,
    });

    const batchSupported =
      (localRow?.document.shared?.facts?.batchSupported ??
        commonRow?.document.shared?.facts?.batchSupported ??
        catModel?.facts.batchSupported) === "supported";

    const availableEndpoints = this.availableEndpointsFor(account, routes, realSet);
    const endpointSupport = computeModelEndpointSupport({
      modelType: evidence.modelType,
      batchSupported,
      availableEndpoints,
      catalogModel: catModel,
      manual,
      savedSelection:
        input.scope === "account"
          ? localRow?.document.endpoints?.selected
          : commonRow?.document.endpoints?.selected,
      inheritedSelection:
        input.scope === "account" ? commonRow?.document.endpoints?.selected : undefined,
      scope: input.scope,
    });

    const activeRow = input.scope === "account" ? localRow : commonRow;
    const overriddenProtocols = (
      Object.entries(activeRow?.document.endpointOverrides ?? {}) as [
        EndpointProtocol,
        StoredOverrideLayer | undefined,
      ][]
    )
      .filter(([, layer]) => !isLayerEmpty(layer))
      .map(([proto]) => proto);

    const policyCtx = this.policyContext(account.provider, account.offeringId);
    const access = this.access(account);

    const repEp = this.representativeEndpoint(
      evidence.modelType,
      endpointSupport.effectiveEndpoints.length
        ? endpointSupport.effectiveEndpoints
        : endpointSupport.compatibleEndpoints,
      routes,
    );

    const sharedEntry =
      evidence.modelType || endpointSupport.compatibleEndpoints.length || routes.length
        ? projectEntry(
            this.repo,
            {
              providerId: account.provider,
              accountId: account.id,
              protocol: repEp.protocol,
              modelId: input.modelId,
            },
            account.offeringId,
            repEp,
            vis,
            access,
            localRow,
            commonRow,
            catModel,
            catalog,
            state,
            policyCtx,
            { target: "shared" },
          )
        : null;

    const endpointEntries: Partial<Record<EndpointProtocol, ModelEntryView>> = {};
    const detailProtocols = new Set<EndpointProtocol>([
      ...endpointSupport.effectiveEndpoints.map((e) => e.protocol),
      ...overriddenProtocols,
    ]);
    for (const protocol of detailProtocols) {
      const ep = endpoint(protocol);
      const entry = projectEntry(
        this.repo,
        {
          providerId: account.provider,
          accountId: account.id,
          protocol,
          modelId: input.modelId,
        },
        account.offeringId,
        ep,
        vis,
        access,
        localRow,
        commonRow,
        catModel,
        catalog,
        state,
        policyCtx,
        { target: protocol },
      );
      if (
        entry.actions.select.state === "enabled" &&
        !endpointSupport.executableEndpoints.some((e) => e.protocol === protocol)
      ) {
        entry.actions.select = entry.actions.preview = disabled("当前端点未启用或缺少可执行连接");
      }
      endpointEntries[protocol] = entry;
    }

    const evidenceView = buildCatalogEvidenceView(catalog, catModel);

    const matches = pack.byExactId.get(input.modelId) ?? [];
    const displayName =
      localRow?.document.displayName ??
      [catModel?.displayName, matches.length === 1 ? matches[0]?.displayName : undefined].find(
        (n) => n?.trim() && n !== input.modelId,
      ) ??
      modelDisplayName(input.modelId, pack.familyNames);

    return {
      providerId: account.provider,
      offeringId: account.offeringId,
      accountId: account.id,
      scope: input.scope,
      modelId: input.modelId,
      displayName,
      presence,
      modelType: evidence.modelType,
      typeSource: evidence.typeSource,
      typeSourceLabel: evidence.typeSourceLabel,
      ...(evidence.catalogAnomaly ? { catalogAnomaly: evidence.catalogAnomaly } : {}),
      settingsRevision: state.revision,
      endpointSupport,
      sharedEntry,
      endpointEntries,
      overriddenProtocols,
      ...evidenceView,
      endpointDeclarations: catModel?.endpointDeclarations ?? [],
      endpointDeclarationState: catModel?.endpointDeclarationState ?? "not-returned",
      catalogPrices: catModel?.prices ?? [],
      catalogRateCard: catModel?.catalogRateCard ?? null,
      ...(catModel?.sourceExtras ? { sourceExtras: catModel.sourceExtras } : {}),
    };
  }

  async refreshCatalog(request: RefreshCatalogRequest): Promise<GraphModelSnapshot> {
    const account = this.visibleAccount(request);
    const policy = this.getPolicy(account.provider, account.offeringId) ?? undefined;
    const routes = this.realRoutes(account);
    const mode = this.discoveryMode(account, routes);
    if (mode === "manual-only") {
      throw new AppError("capability-unavailable", "该接入点无远程目录接口，请手工登记模型");
    }

    // Determine which source(s) to refresh
    let targetSource: ModelCatalogSourceKind | undefined;
    if ("source" in request && request.source) {
      targetSource = request.source;
    } else if ("expectedFamilyBindingRevision" in request) {
      const matched = routes.find(
        (r) =>
          r.protocolFamily === request.protocolFamily &&
          r.familyBindingRevision === request.expectedFamilyBindingRevision,
      );
      if (!matched) throw new AppError("stale-binding", "目录所属协议族或绑定已更新");
      targetSource = request.protocolFamily;
    } else if ("protocol" in request) {
      const matched = this.catalogRoutes(account).find(
        (r) =>
          r.protocol === request.protocol && r.bindingRevision === request.expectedBindingRevision,
      );
      if (!matched) throw new AppError("stale-binding", "模型连接已变更，请重新选择");
      targetSource = endpoint(request.protocol).protocolFamily;
    }

    const familyRoutes = new Map<ProtocolFamily, ModelRouteSummary>();
    if (mode !== "vendor-full") {
      for (const r of routes) {
        if (r.familyCatalog === "none" || !r.familyBindingRevision) continue;
        const fam = r.protocolFamily ?? endpoint(r.protocol).protocolFamily;
        if (!protocolFamilyDescriptors[fam].supportsCatalog) continue;
        if (targetSource && targetSource !== "site-catalog" && targetSource !== fam) continue;
        if (!familyRoutes.has(fam)) familyRoutes.set(fam, r);
      }
      if (!familyRoutes.size) {
        throw new AppError("capability-unavailable", "该接入点未配置支持目录拉取的协议族");
      }
    }

    const storeKey = this.accountCatalogKey(account);
    const taskKey = this.accountTaskKey(request.contextId, storeKey, targetSource);
    let task = this.tasks.get(taskKey);
    if (!task) {
      const stop = new AbortController();
      const check = () => {
        this.options.providers.assertContext(request);
        const current = this.options.storage.accounts.get(account.id);
        if (
          !current ||
          this.options.visible()?.has(account.id) === false ||
          current.offeringId !== account.offeringId ||
          identity(current) !== identity(account) ||
          this.options.visibilityRef() !== storeKey.visibilityRef
        )
          throw new AppError("stale-binding", "目录绑定已变化");
        available(this.access(current));
        if ("protocol" in request) {
          const matched = this.catalogRoutes(current).some(
            (r) =>
              r.protocol === request.protocol &&
              r.bindingRevision === request.expectedBindingRevision,
          );
          if (!matched) throw new AppError("stale-binding", "模型连接已变更，请重新选择");
        } else if ("expectedFamilyBindingRevision" in request) {
          const matched = this.realRoutes(current).some(
            (r) =>
              r.protocolFamily === request.protocolFamily &&
              r.familyBindingRevision === request.expectedFamilyBindingRevision,
          );
          if (!matched) throw new AppError("stale-binding", "目录所属协议族或绑定已更新");
        }
        if (mode !== "vendor-full") {
          const liveReal = this.realRoutes(current);
          for (const [fam, summary] of familyRoutes) {
            const stillBound = liveReal.some(
              (r) =>
                r.familyCatalog !== "none" &&
                (r.protocolFamily ?? endpoint(r.protocol).protocolFamily) === fam &&
                r.familyBindingRevision === summary.familyBindingRevision,
            );
            if (!stillBound) throw new AppError("stale-binding", "目录所属协议族或绑定已更新");
          }
        }
      };

      const endRefresh = this.siteCache.beginRefresh();
      const endPublicRefresh = this.publicCatalog.beginRefresh();
      const done = this.options.mutations
        .run(async () => {
          const batches: SourceRefreshBatch[] = [];
          const sourceErrors: Partial<
            Record<ModelCatalogSourceKind, { code: string; message: string }>
          > = {};

          if (mode === "vendor-full") {
            const result = await discoverVendorFullCatalog(
              this.options.http,
              null,
              stop.signal,
              this.publicCatalog,
            );
            batches.push({
              source: "openrouter-catalog",
              bindingRevision: null,
              fetchedAt: result.observedAt,
              catalogRevision: result.revision,
              incomplete: result.stale,
              entries: result.models,
            });
            this.failures.delete(
              this.accountTaskKey(request.contextId, storeKey, "openrouter-catalog"),
            );
          } else {
            // protocol-native or vendor-filtered: fetch all catalog-capable protocol families concurrently
            await this.options.refresh.withModelCredential(account, async (envelope) => {
              const liveAccount = this.visibleAccount(request);
              const decryptedRoutes = resolveModelRoutes(
                liveAccount,
                envelope,
                this.options.connectionProviders,
                policy,
              );
              const results = await Promise.allSettled(
                [...familyRoutes.entries()].map(async ([family, summary]) => {
                  const fullRoute = decryptedRoutes.find(
                    (r) =>
                      r.protocol === summary.protocol &&
                      r.familyBindingRevision === summary.familyBindingRevision,
                  );
                  if (!fullRoute) throw new AppError("stale-binding", "协议族连接已变化");
                  const entries = await discoverRouteModels(
                    this.options.http,
                    liveAccount,
                    envelope,
                    fullRoute,
                    stop.signal,
                    this.options.connectionProviders,
                    "family",
                    policy,
                    this.siteCache,
                    this.publicCatalog,
                  );
                  return {
                    source: family as ModelCatalogSourceKind,
                    bindingRevision: summary.familyBindingRevision ?? null,
                    fetchedAt: new Date().toISOString(),
                    catalogRevision: randomUUID(),
                    incomplete: entries.some((e) => e.metadataUnavailable),
                    entries,
                  } satisfies SourceRefreshBatch;
                }),
              );
              const familiesList = [...familyRoutes.keys()];
              for (let i = 0; i < results.length; i++) {
                const fam = familiesList[i]!;
                const r = results[i]!;
                const failKey = this.accountTaskKey(request.contextId, storeKey, fam);
                if (r.status === "fulfilled") {
                  batches.push(r.value);
                  this.failures.delete(failKey);
                } else if (!stop.signal.aborted) {
                  const pubErr = toPublicError(r.reason);
                  this.failures.set(failKey, pubErr);
                  sourceErrors[fam] = { code: pubErr.code, message: pubErr.message };
                }
              }
            });
            if (stop.signal.aborted) check();
            if (!batches.length) {
              const firstErr = Object.values(sourceErrors)[0];
              throw new AppError("upstream", firstErr?.message ?? "供应商模型列表请求失败", true);
            }
          }

          check();
          stop.signal.throwIfAborted();
          const prev = this.repo.getAccountCatalog(storeKey);
          const merged = mergeAccountCatalog(prev, batches, sourceErrors);
          this.repo.saveAccountCatalog(storeKey, merged);
          this.failures.delete(taskKey);
        })
        .catch((err) => {
          check();
          this.failures.set(taskKey, toPublicError(err));
          throw err;
        })
        .finally(() => {
          endRefresh();
          endPublicRefresh();
          this.tasks.delete(taskKey);
          this.changed("catalogs");
        });
      task = { check, done, stop };
      this.tasks.set(taskKey, task);
      this.changed("catalogs");
    }
    await task.done;
    return this.getSnapshot();
  }

  private boundAccount(input: RouteBindingRequest) {
    const account = this.visibleAccount(input);
    const route = this.catalogRoutes(account).find((item) => item.protocol === input.protocol);
    if (!route || route.bindingRevision !== input.expectedBindingRevision)
      throw new AppError("stale-binding", "模型连接已变更，请重新选择");
    return account;
  }

  private decryptedRoute(
    input: RouteBindingRequest,
    envelope: CredentialEnvelope,
    policy?: ProviderOfferingModelPolicy,
  ) {
    const account = this.boundAccount(input);
    const activePolicy =
      policy ?? this.getPolicy(account.provider, account.offeringId) ?? undefined;
    const route = resolveModelRoutes(
      account,
      envelope,
      this.options.connectionProviders,
      activePolicy,
    ).find((r) => r.protocol === input.protocol);
    if (!route || route.bindingRevision !== input.expectedBindingRevision)
      throw new AppError("stale-binding", "模型连接已变更");
    return { account, route };
  }

  private validateBoundSelection(
    context: CommandContext,
    sel: ModelSelection,
    expectedBindingRevision: string,
  ) {
    const account = this.boundAccount({
      ...context,
      accountId: sel.accountId,
      protocol: sel.protocol,
      expectedBindingRevision,
    });
    if (account.provider !== sel.providerId)
      throw new AppError("conflict", "所选模型与账号所属供应商不一致");
    return account;
  }

  private validateRefSelection(context: CommandContext, sel: ModelRefSelection) {
    const account = this.visibleAccount({ ...context, accountId: sel.accountId });
    if (account.provider !== sel.providerId)
      throw new AppError("conflict", "所选模型与账号所属供应商不一致");
    return account;
  }

  private settings(context: CommandContext & { expectedSettingsRevision: string }) {
    this.options.providers.assertContext(context);
    this.options.mutations.assertAvailable();
    if (this.repo.state().revision !== context.expectedSettingsRevision) settingsConflict();
  }

  private matchTarget(input: MatchOpenRouterRequest | SaveModelDraftRequest) {
    return JSON.stringify([
      input.instanceId,
      input.contextId,
      input.selection.providerId,
      input.selection.accountId,
      input.selection.modelId,
      input.scope,
      input.expectedSettingsRevision,
    ]);
  }

  async matchOpenRouter(input: MatchOpenRouterRequest) {
    this.settings(input);
    const account = this.validateRefSelection(input, input.selection);
    if (input.scope === "offering" && !isPublicOffering(account.provider))
      throw new ContractValidationError("自定义接入仅支持账号配置", "scope");
    if (input.operation !== operationForModelType(input.modelType))
      throw new ContractValidationError("操作与模型类型不一致", "operation");
    const snapshot = await this.publicCatalog.read(this.options.http, undefined, true);
    this.settings(input);
    this.validateRefSelection(input, input.selection);
    const detail = this.readModelDetail({
      providerId: account.provider,
      offeringId: account.offeringId,
      accountId: account.id,
      scope: input.scope,
      modelId: input.selection.modelId,
    });
    const entry =
      (input.selection.protocol && detail.endpointEntries[input.selection.protocol]) ||
      detail.sharedEntry;
    if (!entry) throw new AppError("not-found", "当前目录中没有该模型");
    const vendor =
      input.vendor ??
      this.repo
        .activePack()
        .byExactId.get(input.selection.modelId)
        ?.find((p) => p.key === entry.presetKey)?.vendor ??
      account.provider;
    const matches = matchOpenRouterModels(snapshot.models, input.selection.modelId, vendor);
    const candidates = matches.map((row) => projectMatch(row, entry, input));
    for (const candidate of candidates) {
      this.matched.set(candidate.matchId, { candidate, target: this.matchTarget(input) });
      if (this.matched.size > 512) this.matched.delete(this.matched.keys().next().value!);
    }
    return { draftRevision: input.draftRevision, candidates };
  }

  readEndpointSelection(input: ReadEndpointSelectionRequest) {
    const account = this.visibleAccount(input);
    if (
      account.provider !== input.providerId ||
      (input.scope === "offering" && !isPublicOffering(account.provider))
    )
      throw new ContractValidationError("接入点与账号不匹配", "endpoints");
    const detail = this.readModelDetail({
      providerId: account.provider,
      offeringId: account.offeringId,
      accountId: account.id,
      scope: input.scope,
      modelId: input.modelId,
    });
    return detail.endpointSupport;
  }

  private validateEndpointSelection(
    account: Account,
    scope: "account" | "offering",
    modelId: string,
    choice: SaveEndpointSelectionRequest["choice"],
    forcedModelType?: ModelType | null,
  ): EndpointProtocol[] | null {
    if (choice === null) return null;
    const routes = this.catalogRoutes(account);
    const real = new Set(this.realRoutes(account).map((r) => r.protocol));
    const availableEndpoints = this.availableEndpointsFor(account, routes, real);
    const detail = this.readModelDetail({
      providerId: account.provider,
      offeringId: account.offeringId,
      accountId: account.id,
      scope,
      modelId,
    });
    const activeType = forcedModelType ?? detail.modelType;
    const batchSupported = detail.sharedEntry?.fields.batchSupported.value === "supported";
    const support = computeModelEndpointSupport({
      modelType: activeType,
      batchSupported,
      availableEndpoints,
      manual: detail.presence.includes("manual"),
      scope,
    });
    if (!choice.endpoints.length) {
      throw new ContractValidationError("至少选择一个协议端点", "endpoints");
    }
    for (const protocol of choice.endpoints) {
      if (!support.compatibleEndpoints.some((ep) => ep.protocol === protocol)) {
        throw new ContractValidationError("所选协议端点与模型类型或接入点不兼容", "endpoints");
      }
    }
    return [...choice.endpoints];
  }

  saveEndpointSelection(input: SaveEndpointSelectionRequest) {
    this.settings(input);
    const account = this.visibleAccount(input);
    const pub = input.scope === "offering";
    if (account.provider !== input.providerId || (pub && !isPublicOffering(account.provider)))
      throw new ContractValidationError("接入点与账号不匹配", "endpoints");
    this.repo.edit(input.expectedSettingsRevision, () => {
      const selected = this.validateEndpointSelection(
        account,
        input.scope,
        input.modelId,
        input.choice,
      );
      const key = this.configKey(input, account.offeringId, pub);
      const existing = this.repo.get(key);
      const doc: ModelConfigDocument = existing ? structuredClone(existing.document) : {};
      if (selected === null) {
        delete doc.endpoints;
      } else {
        doc.endpoints = { mode: "custom", selected };
      }
      this.repo.save(key, pub ? null : identity(account), existing?.modelType ?? null, doc);
    });
    this.changed("model-settings");
    return this.getSnapshot();
  }

  private resolveEntryForView(
    account: Account,
    sel: ModelRefSelection,
    scope: "account" | "offering",
    target: "shared" | EndpointProtocol,
    forcedModelType?: ModelType,
  ): ModelEntryView {
    const state = this.repo.state();
    const routes = this.catalogRoutes(account);
    const real = new Set(this.realRoutes(account).map((r) => r.protocol));
    const catalog = this.readAccountCatalog(account, routes);
    const catModel = catalog?.models.find((m) => m.modelId === sel.modelId);
    const accId = identity(account);
    const rawLocal = this.repo.get(this.configKey(sel, account.offeringId, false));
    const localRow =
      scope === "account" && rawLocal?.accountIdentity === accId ? rawLocal : undefined;
    const commonRow = isPublicOffering(account.provider)
      ? this.repo.get(this.configKey(sel, account.offeringId, true))
      : undefined;

    const ep =
      target !== "shared"
        ? endpoint(target)
        : sel.protocol
          ? endpoint(sel.protocol)
          : this.representativeEndpoint(
              forcedModelType ??
                localRow?.modelType ??
                commonRow?.modelType ??
                catModel?.modelType ??
                null,
              [],
              routes,
            );

    const entry = projectEntry(
      this.repo,
      {
        providerId: account.provider,
        accountId: account.id,
        protocol: ep.protocol,
        modelId: sel.modelId,
      },
      account.offeringId,
      ep,
      this.options.visibilityRef(),
      this.access(account),
      localRow,
      commonRow,
      catModel,
      catalog,
      state,
      this.policyContext(account.provider, account.offeringId),
      { target, forcedModelType },
    );

    if (target !== "shared" && !real.has(target) && entry.actions.select.state === "enabled") {
      entry.actions.select = entry.actions.preview = disabled("当前端点未启用或缺少可执行连接");
    }
    return entry;
  }

  previewModelDraft(input: SaveModelDraftRequest) {
    this.settings(input);
    const account = this.validateRefSelection(input, input.selection);
    const targetProtocol =
      input.target && input.target !== "shared" ? input.target.protocol : "shared";
    return this.repo.simulate(() => {
      this.applyDraft(input, false);
      return this.resolveEntryForView(
        account,
        input.selection,
        input.scope,
        targetProtocol,
        input.modelType,
      );
    });
  }

  saveModelDraft(input: SaveModelDraftRequest) {
    this.applyDraft(input, true);
    return this.getSnapshot();
  }

  private applyDraft(input: SaveModelDraftRequest, notify: boolean) {
    this.settings(input);
    const account = this.validateRefSelection(input, input.selection);
    const pub = input.scope === "offering";
    if (pub && !isPublicOffering(account.provider))
      throw new AppError("validation", "自定义接入仅支持账号配置");

    const draftTarget = input.target ?? "shared";
    const targetProtocol = draftTarget === "shared" ? "shared" : draftTarget.protocol;

    this.repo.edit(input.expectedSettingsRevision, () => {
      const key = this.configKey(input.selection, account.offeringId, pub);
      const record = this.repo.get(key);
      const before = this.resolveEntryForView(
        account,
        input.selection,
        input.scope,
        targetProtocol,
      );

      if (before.presence === "missing" && !record) {
        const catalog = this.readAccountCatalog(account);
        const inCatalog = catalog?.models.some((m) => m.modelId === input.selection.modelId);
        if (!inCatalog) {
          throw new AppError(
            "not-found",
            pub ? "请在取样账号的当前目录中选择模型" : "请先登记或发现模型",
          );
        }
      }

      const activeType = input.modelType ?? before.modelType;
      const activeOperation = operationForModelType(activeType);
      if (input.operation !== undefined && input.operation !== activeOperation) {
        throw new ContractValidationError("操作与模型类型不一致", "operation");
      }
      if (targetProtocol !== "shared") {
        const targetEp = endpoint(targetProtocol);
        if (!targetEp.supportedModelTypes.includes(activeType)) {
          throw new ContractValidationError("模型类型与所选端点不匹配", "modelType");
        }
      }

      for (const change of input.changes) {
        if (
          change.operation === "set" &&
          (change.field === "inputModalities" || change.field === "outputModalities")
        ) {
          const values = change.value;
          if (
            !values?.length ||
            new Set(values).size !== values.length ||
            values.some((value) => !modelModalities.some((item) => item === value))
          )
            throw new ContractValidationError("请至少选择一种有效模态，且不能重复", change.field);
          if (
            change.field === "outputModalities" &&
            values[0] !== primaryModalities(activeType).output
          )
            throw new ContractValidationError("主输出由模型类型决定", change.field);
        }
        if (change.field === "operations" && change.operation === "set")
          throw new ContractValidationError("支持的操作由模型类型决定", "operations");
        if (change.field === "vision")
          throw new ContractValidationError("视觉输入由输入模态派生", "vision");
        if (factRole(activeType, change.field) === "hidden")
          throw new ContractValidationError("当前模型类型不适用该字段", change.field);
        if (
          change.operation === "set" &&
          change.field === "asyncMode" &&
          targetProtocol !== "shared" &&
          endpoint(targetProtocol).result === "task" &&
          change.value !== "poll"
        )
          throw new ContractValidationError("任务端点的结果返回方式固定为进度查询", "asyncMode");
      }
      for (const change of input.parameterChanges) {
        if (!parameterApplies(activeType, change.field))
          throw new ContractValidationError("当前模型类型不适用该参数", change.field);
      }
      for (const change of input.priceChanges)
        if (activeType !== "text-llm" && change.key.kind.startsWith("cache-"))
          throw new ContractValidationError("当前模型类型不适用缓存报价", "priceChanges");

      if (input.expectedPackRevision && input.expectedPackRevision !== this.repo.state().active)
        settingsConflict();

      const doc: ModelConfigDocument = record ? structuredClone(record.document) : {};
      let nextModelType: ModelType | null = record?.modelType ?? null;
      if (
        input.modelType &&
        (before.modelTypes.length !== 1 || before.modelTypes[0] !== input.modelType)
      ) {
        nextModelType = input.modelType;
      }

      const layer: StoredOverrideLayer =
        targetProtocol === "shared"
          ? (doc.shared ??= defaultLayer())
          : ((doc.endpointOverrides ??= {})[targetProtocol] ??= defaultLayer());

      const plan = input.ratePlanKey ?? layer.ratePlanKey ?? before.ratePlanKey;
      if (["__proto__", "constructor", "prototype"].includes(plan))
        throw new AppError("validation", "无效的套餐编号");
      let prices = plan === "default" ? layer.prices : (layer.planPrices?.[plan] ?? []);
      const stamp = { revision: randomUUID(), updatedAt: new Date().toISOString() };
      const stamps = (layer.stamps ??= {});
      const mark = (k: string, op: string) => {
        if (op === "clear") delete stamps[k];
        else stamps[k] = stamp;
      };
      for (const c of input.changes) mark("fact:" + c.field, c.operation);
      for (const c of input.priceChanges)
        mark("price:" + plan + ":" + priceKey(c.key), c.operation);
      for (const c of input.parameterChanges) mark("parameter:" + c.field, c.operation);

      const pack = this.repo.activePack();
      const offeringDoc =
        input.scope === "account"
          ? this.repo.get(this.configKey(input.selection, account.offeringId, true))?.document
          : undefined;
      const inheritedLayer =
        targetProtocol === "shared"
          ? offeringDoc?.shared
          : (offeringDoc?.endpointOverrides?.[targetProtocol] ?? offeringDoc?.shared);
      const targetPreset = input.presetKey === undefined ? before.presetKey : input.presetKey;
      if (targetPreset === null) {
        delete layer.presetKey;
        delete layer.presetSnapshot;
        if (input.presetKey === null) delete layer.presetOverRemote;
      } else if (targetPreset && (notify || input.presetKey !== undefined)) {
        const previous = layer.presetSnapshot ?? inheritedLayer?.presetSnapshot;
        const preset = pack.byKey.get(targetPreset);
        const snapshot =
          previous?.preset.key === targetPreset
            ? previous
            : preset && snapshotPreset(preset, activeOperation, pack);
        if (snapshot) {
          layer.presetKey = targetPreset;
          layer.presetSnapshot = snapshot;
          if (targetPreset === before.presetKey) layer.presetOverRemote ??= before.presetOverRemote;
        } else if (input.presetKey) {
          throw new AppError("validation", "该预置不支持所选模型操作");
        }
      }

      for (const c of input.changes) {
        if (c.field === "operations" && c.operation === "clear") {
          for (const g of [doc.shared, ...Object.values(doc.endpointOverrides ?? {})]) {
            if (!g) continue;
            delete g.facts.operations;
            if (g.stamps) delete g.stamps["fact:operations"];
          }
          if (!input.modelType) nextModelType = null;
          continue;
        }
        if (c.operation === "clear") delete layer.facts[c.field];
        else Object.assign(layer.facts, { [c.field]: c.value });
      }
      for (const c of input.priceChanges) {
        prices = prices.filter((p) => priceKey(p) !== priceKey(c.key));
        if (c.operation === "set")
          prices.push({ ...c.key, unit: priceUnit(c.key.unit), amount: c.amount });
      }
      for (const c of input.parameterChanges) {
        if (c.operation === "clear") delete layer.parameters[c.field];
        else Object.assign(layer.parameters, { [c.field]: c.value });
      }
      if (layer.parameters.thinkingEnabled === false) layer.parameters.effort = null;
      delete (layer.parameters as { returnFullReasoning?: boolean }).returnFullReasoning;

      const presetChanged = input.presetKey !== undefined && before.presetKey !== input.presetKey;
      if (presetChanged && (input.applyPresetOverRemote || input.presetOverRemote))
        throw new AppError("validation", "更换参考型号的保存不能同时提交覆盖远端目录");
      if (presetChanged) {
        delete layer.presetOverRemote;
        if (input.scope === "offering") {
          for (const row of this.repo.listAccountConfigs(
            account.provider,
            account.offeringId,
            input.selection.modelId,
          )) {
            const targetLayer =
              targetProtocol === "shared"
                ? row.document.shared
                : row.document.endpointOverrides?.[targetProtocol];
            if (!targetLayer || targetLayer.presetKey || !targetLayer.presetOverRemote) continue;
            delete targetLayer.presetOverRemote;
            this.repo.save(
              {
                providerId: row.providerId,
                offeringId: row.offeringId,
                modelId: row.modelId,
                accountId: row.accountId,
              },
              row.accountIdentity,
              row.modelType,
              row.document,
            );
          }
        }
      } else if (input.presetOverRemote) {
        layer.presetOverRemote = [
          ...new Set(input.presetOverRemote.filter((field) => field !== "operations")),
        ];
      } else if (input.applyPresetOverRemote && before.presetKey) {
        const chosen = new Set(before.presetOverRemote);
        for (const field of Object.keys(before.presetOverRemoteOptions)) {
          if (
            !Object.hasOwn(before.accountOverrides.facts, field) &&
            !Object.hasOwn(before.offeringOverrides.facts, field)
          )
            chosen.add(field);
        }
        layer.presetOverRemote = [...chosen];
      }

      if (input.ratePlanKey !== undefined) {
        if (["__proto__", "constructor", "prototype"].includes(input.ratePlanKey))
          throw new AppError("validation", "无效的套餐编号");
        layer.ratePlanKey = input.ratePlanKey;
      }
      if (input.rateCard !== undefined) {
        mark("card:" + plan, "set");
        const refs = (layer.cardRefs ??= {});
        if (input.rateCard === null) {
          delete refs[plan];
          if (!Object.keys(refs).length) delete layer.cardRefs;
        } else {
          const card = parseRateCard(input.rateCard);
          const cardScope = card.scope;
          if (
            cardScope &&
            (cardScope.providerId !== account.provider ||
              cardScope.offeringId !== account.offeringId ||
              cardScope.operation !== activeOperation ||
              (targetProtocol !== "shared" &&
                cardScope.protocol &&
                cardScope.protocol !== targetProtocol) ||
              (cardScope.upstreamModelId &&
                cardScope.upstreamModelId !== input.selection.modelId) ||
              (cardScope.planKey && cardScope.planKey !== plan))
          )
            throw new AppError("validation", "价卡声明的渠道或操作与当前绑定不符");
          const previous = this.repo.card(refs[plan]);
          for (const { key: priceKeyValue, line, index } of basicCardRows(card)) {
            const id = priceKey(priceKeyValue);
            const own = prices.find((p) => priceKey(p) === id);
            if (!own || input.priceChanges.some((c) => priceKey(c.key) === id)) continue;
            if (own.amount !== line.amount) {
              prices = prices.filter((p) => priceKey(p) !== id);
              mark("price:" + plan + ":" + id, "clear");
            } else if (previous) {
              const original = basicCardRows(previous).find((r) => priceKey(r.key) === id);
              if (original) card.chargeLines[index] = { ...line, amount: original.line.amount };
            }
          }
          refs[plan] = this.repo.saveCard(card);
        }
      }

      if (plan === "default") layer.prices = prices;
      else if (prices.length) (layer.planPrices ??= {})[plan] = prices;
      else if (layer.planPrices) {
        delete layer.planPrices[plan];
        if (!Object.keys(layer.planPrices).length) delete layer.planPrices;
      }

      const match = input.matchId ? this.matched.get(input.matchId) : undefined;
      if (input.matchId && (!match || match.target !== this.matchTarget(input)))
        throw new ContractValidationError("匹配上下文已变化，请重新匹配", "matchId");
      recordImport(layer, input, plan, match?.candidate);
      layer.revision = stamp.revision;
      layer.updatedAt = stamp.updatedAt;

      // Apply endpoint selection if included in draft
      if (input.endpointSelection !== undefined) {
        const selected = this.validateEndpointSelection(
          account,
          input.scope,
          input.selection.modelId,
          input.endpointSelection,
          nextModelType ?? activeType,
        );
        if (selected === null) delete doc.endpoints;
        else doc.endpoints = { mode: "custom", selected };
      } else if (nextModelType && nextModelType !== record?.modelType && doc.endpoints) {
        const compatible = doc.endpoints.selected.filter((p) =>
          endpoint(p).supportedModelTypes.includes(nextModelType),
        );
        if (compatible.length) doc.endpoints = { mode: "custom", selected: compatible };
        else delete doc.endpoints;
      }

      this.repo.save(key, pub ? null : identity(account), nextModelType, doc);

      const after = this.resolveEntryForView(
        account,
        input.selection,
        input.scope,
        targetProtocol,
        input.modelType,
      );
      validateParameters(after, after.parameters);

      const activeLayer =
        targetProtocol === "shared" ? doc.shared : doc.endpointOverrides?.[targetProtocol];
      if (activeLayer?.presetSnapshot && notify) {
        activeLayer.presetSnapshot.applied = appliedPresetFields(after, activeLayer.presetSnapshot);
        this.repo.save(key, pub ? null : identity(account), nextModelType, doc);
      }
    });
    if (notify) this.changed("model-settings");
  }

  editManualModel(input: EditManualModelRequest) {
    this.settings(input);
    const account =
      input.expectedBindingRevision && input.selection.protocol
        ? this.validateBoundSelection(
            input,
            { ...input.selection, protocol: input.selection.protocol },
            input.expectedBindingRevision,
          )
        : this.validateRefSelection(input, input.selection);
    if (
      input.change.operation === "upsert" &&
      this.getPolicy(account.provider, account.offeringId)?.requiresEndpointDeclaration
    )
      throw new ContractValidationError("此接入点仅支持目录已声明的端点", "endpoints");

    this.repo.edit(input.expectedSettingsRevision, () => {
      const key = this.configKey(input.selection, account.offeringId, false);
      const record = this.repo.get(key);
      const doc: ModelConfigDocument = record ? structuredClone(record.document) : {};
      let nextModelType: ModelType | null = record?.modelType ?? null;

      if (input.change.operation === "remove") {
        delete doc.displayName;
        delete doc.manual;
        // Clear type confirmation that was created purely for manual registration
        nextModelType = null;
        if (isLayerEmpty(doc.shared) && !doc.endpointOverrides) {
          delete doc.endpoints;
        }
      } else {
        const ep = input.selection.protocol ? endpoint(input.selection.protocol) : undefined;
        const confirmedType = input.change.modelType ?? ep?.modelType ?? nextModelType;
        if (ep && confirmedType && !ep.supportedModelTypes.includes(confirmedType)) {
          throw new ContractValidationError("模型类型与所选端点不匹配", "modelType");
        }
        if (confirmedType && input.change.modelOperation) {
          if (input.change.modelOperation !== operationForModelType(confirmedType)) {
            throw new ContractValidationError("操作与模型类型不一致", "modelOperation");
          }
        }
        doc.displayName = input.change.displayName;
        doc.manual = {
          visibilityRef: this.options.visibilityRef(),
          registeredAt: record?.document.manual?.registeredAt ?? new Date().toISOString(),
        };
        nextModelType = confirmedType ?? null;

        if (input.endpointSelection !== undefined) {
          const selected = this.validateEndpointSelection(
            account,
            "account",
            input.selection.modelId,
            input.endpointSelection,
            nextModelType,
          );
          if (selected === null) delete doc.endpoints;
          else doc.endpoints = { mode: "custom", selected };
        } else if (ep) {
          const catalog = this.readAccountCatalog(account);
          const inCatalog = catalog?.models.some(
            (m) =>
              m.modelId === input.selection.modelId &&
              Object.hasOwn(m.observedBy, ep.protocolFamily),
          );
          if (!inCatalog) {
            const existingSelected = doc.endpoints?.selected ?? [];
            if (!existingSelected.includes(ep.protocol)) {
              doc.endpoints = { mode: "custom", selected: [...existingSelected, ep.protocol] };
            }
          }
        }
      }

      this.repo.save(key, identity(account), nextModelType, doc);
    });
    this.changed("model-settings");
    return this.getSnapshot();
  }

  editModelOverrides(input: EditModelOverrideRequest) {
    return this.saveModelDraft({
      ...input,
      target: { protocol: input.selection.protocol },
      scope: "account",
      parameterChanges: [],
    });
  }

  selectPreset(input: SelectPresetRequest) {
    return this.saveModelDraft({
      ...input,
      target: { protocol: input.selection.protocol },
      scope: "account",
      changes: [],
      priceChanges: [],
      parameterChanges: [],
    });
  }

  async changeModelPack(input: ChangeModelPackRequest) {
    this.settings(input);
    let pack: ValidatedPack | undefined;
    if (input.action === "import") pack = validateModelPack(input.pack);
    else if (input.action === "update") {
      const url = process.env.GRAPH_AGENT_MODEL_PACK_URL;
      if (!url) throw new AppError("capability-unavailable", "管理员尚未配置预置更新源");
      pack = await fetchPack(url, this.options.http.fetch.bind(this.options.http));
    }
    this.settings(input);
    this.repo.edit(input.expectedSettingsRevision, () => this.repo.activate(pack));
    this.changed("model-settings");
    return this.getSnapshot();
  }

  estimateModelCost(input: EstimateModelCostRequest) {
    this.options.providers.assertContext(input);
    return estimateCharge(parseRateCard(input.rateCard), parseBillingWorkload(input.workload));
  }

  assertContext(context: CommandContext) {
    this.options.providers.assertContext(context);
  }

  readFamilyDirectory(
    input: CommandContext & {
      accountId: string;
      family: "openai" | "anthropic" | "gemini";
      revision: string;
    },
  ) {
    const source = this.options.connectionProviders;
    const current = () => {
      this.options.providers.assertContext(input);
      const account = this.options.storage.accounts.get(input.accountId);
      if (!account || this.options.visible()?.has(account.id) === false)
        throw new AppError("not-found", "账号不存在或不可访问");
      available(this.access(account));
      const policy = this.getPolicy(account.provider, account.offeringId);
      const routes = resolveModelRoutes(account, undefined, source, policy ?? undefined);
      const route = routes.find(
        (r) => r.protocolFamily === input.family && r.familyBindingRevision === input.revision,
      );
      if (!route || !policy) throw new AppError("stale-binding", "该协议族目录不可用或绑定已更新");
      if (route.familyCatalog !== "native")
        throw new AppError("capability-unavailable", "该供应商未开放此族的原生目录");
      return { account, route, policy };
    };
    const { account, route, policy } = current();
    const check = () => {
      const active = current();
      if (
        identity(active.account) !== identity(account) ||
        active.account.offeringId !== account.offeringId
      )
        settingsConflict();
    };
    return {
      account,
      policy,
      source,
      check,
      route: (envelope: CredentialEnvelope) => {
        check();
        const target = resolveModelRoutes(account, envelope, source, policy).find(
          (r) =>
            r.protocol === route.protocol &&
            r.familyBindingRevision === input.revision &&
            r.familyCatalog === "native",
        );
        if (!target) throw new AppError("stale-binding", "协议族目录绑定已更新");
        return target;
      },
    };
  }

  private catalogModelHints(account: Account): CatalogModelHint[] {
    const catalog = this.readAccountCatalog(account);
    if (!catalog) return [];
    return catalog.models.map((m) => {
      const siteExtras = m.sourceExtras?.["site-catalog"] as
        | { endpointTypes?: string[] }
        | undefined;
      const endpointTypes = siteExtras?.endpointTypes ?? m.endpointDeclarations?.map((d) => d.key);
      return {
        modelId: m.modelId,
        ...(endpointTypes?.length ? { endpointTypes } : {}),
      };
    });
  }

  readChatCall(
    input: CommandContext & {
      selection: ModelSelection;
      expectedSettingsRevision: string;
      expectedBindingRevision: string;
      thinking?: ChatThinkingOverride;
    },
  ) {
    this.settings(input);
    const state = this.repo.state();
    const sel = input.selection;
    if (!isNativeChatProtocol(sel.protocol)) {
      throw new AppError("capability-unavailable", "所选端点暂不支持原生对话代理");
    }
    const protocol = sel.protocol;
    const account = this.validateBoundSelection(input, sel, input.expectedBindingRevision);
    const ep = endpoint(sel.protocol);
    if (ep.modelType !== "text-llm" || ep.operation !== "chat") {
      throw new AppError("capability-unavailable", "所选端点不支持文本对话");
    }

    const pack = this.repo.activePack(state.active);
    const vis = this.options.visibilityRef();
    const real = this.realRoutes(account);
    const routes = this.catalogRoutes(account);
    const catalog = this.readAccountCatalog(account, routes);
    const catModel = catalog?.models.find((m) => m.modelId === sel.modelId);
    const localRow = this.repo.get(this.configKey(sel, account.offeringId, false));
    const commonRow = isPublicOffering(account.provider)
      ? this.repo.get(this.configKey(sel, account.offeringId, true))
      : undefined;
    const manual =
      localRow?.accountIdentity === identity(account) &&
      localRow?.document.manual?.visibilityRef === vis;
    const chosenPresetKey =
      localRow?.document.shared?.presetKey ?? commonRow?.document.shared?.presetKey;
    const preset = chosenPresetKey
      ? pack.byKey.get(chosenPresetKey)
      : matchPreset(pack.byExactId, sel.modelId);
    const evidence = resolveModelTypeEvidence({
      accountRow: localRow?.accountIdentity === identity(account) ? localRow : undefined,
      offeringRow: commonRow,
      catalogModel: catModel,
      preset,
      pack,
      manual,
    });
    if (evidence.modelType !== "text-llm" || evidence.catalogAnomaly) {
      throw new AppError("capability-unavailable", "所选模型当前不可用于文本对话");
    }
    const batchSupported =
      (localRow?.document.shared?.facts?.batchSupported ??
        commonRow?.document.shared?.facts?.batchSupported ??
        catModel?.facts.batchSupported) === "supported";
    const availableEndpoints = this.availableEndpointsFor(
      account,
      routes,
      new Set(real.map((r) => r.protocol)),
    );
    const support = computeModelEndpointSupport({
      modelType: evidence.modelType,
      batchSupported,
      availableEndpoints,
      catalogModel: catModel,
      manual,
      savedSelection:
        localRow?.accountIdentity === identity(account)
          ? localRow?.document.endpoints?.selected
          : undefined,
      inheritedSelection: commonRow?.document.endpoints?.selected,
      scope: "account",
    });
    if (!support.executableEndpoints.some((e) => e.protocol === sel.protocol)) {
      throw new AppError("capability-unavailable", "当前端点未启用或缺少可执行连接");
    }

    const entry = this.resolveEntryForView(account, sel, "account", sel.protocol);
    available(entry.actions.select);

    const reasoningMode = entry.fields.reasoningMode.value;
    const effortLevels = resolveEffortLevels(entry);
    let thinkingEnabled =
      reasoningMode === "none" ? false : (entry.parameters.thinkingEnabled ?? true);
    let effort: string | null = thinkingEnabled ? entry.parameters.effort : null;

    if (input.thinking) {
      if (reasoningMode === "none") {
        if (
          input.thinking.thinkingEnabled === true ||
          (input.thinking.effort !== undefined && input.thinking.effort !== null)
        ) {
          throw new AppError("validation", "该模型不支持思考控制");
        }
        thinkingEnabled = false;
        effort = null;
      } else {
        if (input.thinking.thinkingEnabled !== undefined) {
          thinkingEnabled = input.thinking.thinkingEnabled;
        }
        if (!thinkingEnabled) {
          if (input.thinking.effort !== undefined && input.thinking.effort !== null) {
            throw new AppError("validation", "关闭思考时不能同时指定思考强度");
          }
          effort = null;
        } else if (input.thinking.effort !== undefined) {
          if (input.thinking.effort === null) {
            effort = null;
          } else {
            if (reasoningMode !== "effort") {
              throw new AppError("validation", "该模型不支持思考强度档位");
            }
            if (effortLevels.length > 0 && !effortLevels.includes(input.thinking.effort)) {
              throw new AppError("validation", "所选思考强度超出模型支持范围");
            }
            effort = input.thinking.effort;
          }
        }
      }
    }
    if (!thinkingEnabled) effort = null;

    const parameters: ModelParameters = {
      ...entry.parameters,
      thinkingEnabled,
      effort,
    };
    validateParameters(entry, parameters);

    const policy = this.resolvePolicy(account.provider, account.offeringId);
    const facts = extractEntryFacts(entry);
    const catalogModels = this.catalogModelHints(account);
    const localRoute = this.resolveLocalRoute(
      account,
      sel.protocol,
      input.expectedBindingRevision,
      policy,
    );
    const routeInput: RouteBindingRequest = {
      instanceId: input.instanceId,
      contextId: input.contextId,
      accountId: sel.accountId,
      protocol: sel.protocol,
      expectedBindingRevision: input.expectedBindingRevision,
    };
    const accountIdentity = identity(account);
    const source = this.options.connectionProviders;
    const check = () => {
      const current = this.boundAccount(routeInput);
      if (current.offeringId !== account.offeringId || identity(current) !== accountIdentity)
        settingsConflict();
    };
    const compilePlan = (route: ModelRoute): RequestPlan => {
      const plan = compileModelRequestPlan({
        providerId: account.provider,
        offeringId: account.offeringId,
        route,
        localModelId: sel.modelId,
        facts,
        parameters,
        policy,
        catalogModels,
      });
      if (route.requestRule) validateParameters(entry, plan.parameters);
      return plan;
    };
    return {
      account,
      entry,
      policy,
      facts,
      catalogModels,
      localRoute,
      selection: sel,
      protocol,
      bindingRevision: input.expectedBindingRevision,
      settingsRevision: state.revision,
      modelId: sel.modelId,
      parameters,
      reasoningMode,
      compilePlan,
      check,
      source,
      route: (envelope: CredentialEnvelope) => {
        check();
        return this.decryptedRoute(routeInput, envelope, policy).route;
      },
    };
  }

  async previewRequest(input: PreviewModelRequest): Promise<ModelRequestPreview> {
    this.settings(input);
    const account = this.validateBoundSelection(
      input,
      input.selection,
      input.expectedBindingRevision,
    );
    const entry = input.draft
      ? this.repo.simulate(() => {
          const draft = input.draft!;
          if (
            draft.instanceId !== input.instanceId ||
            draft.contextId !== input.contextId ||
            draft.expectedSettingsRevision !== input.expectedSettingsRevision ||
            draft.selection.providerId !== input.selection.providerId ||
            draft.selection.accountId !== input.selection.accountId ||
            draft.selection.modelId !== input.selection.modelId
          )
            settingsConflict();
          this.applyDraft(draft, false);
          return this.resolveEntryForView(
            account,
            input.selection,
            draft.scope,
            input.selection.protocol,
            draft.modelType,
          );
        })
      : this.resolveEntryForView(account, input.selection, "account", input.selection.protocol);
    available(entry.actions.preview);
    const parameters = input.draft
      ? entry.parameters
      : {
          ...input.parameters,
          thinkingEnabled:
            entry.fields.reasoningMode.value !== "none" &&
            (input.parameters.thinkingEnabled ?? entry.parameters.thinkingEnabled ?? true),
        };
    if (!parameters.thinkingEnabled) parameters.effort = null;
    if (input.operation !== "chat")
      throw new AppError("capability-unavailable", "媒体端点仅支持配置");
    validateParameters(entry, parameters);
    const policy = this.resolvePolicy(account.provider, account.offeringId);
    const facts = extractEntryFacts(entry);
    const catalogModels = this.catalogModelHints(account);

    let routeAccount = account;
    let route = this.resolveLocalRoute(
      account,
      input.selection.protocol,
      input.expectedBindingRevision,
      policy,
    );
    if (!route) {
      const envelope = await (this.options.credentials.loadCurrent?.(account.id) ??
        this.options.credentials.load(account.id));
      this.settings(input);
      const current = this.decryptedRoute({ ...input, ...input.selection }, envelope, policy);
      routeAccount = current.account;
      route = current.route;
    }

    if (route.requestRule) {
      const plan = compileModelRequestPlan({
        providerId: routeAccount.provider,
        offeringId: routeAccount.offeringId,
        route,
        localModelId: input.selection.modelId,
        facts,
        parameters,
        policy,
        catalogModels,
      });
      validateParameters(entry, plan.parameters);
    }

    const compiled = previewModelChat(
      routeAccount,
      route,
      input.selection.modelId,
      parameters,
      this.options.connectionProviders,
      { facts, policy, catalogModels },
    );

    return {
      instanceId: input.instanceId,
      contextId: input.contextId,
      selection: input.selection,
      bindingRevision: input.expectedBindingRevision,
      settingsRevision: input.expectedSettingsRevision,
      operation: input.operation,
      method: compiled.method,
      baseUrl: compiled.baseUrl,
      relativePath: compiled.relativePath,
      upstreamModelId: compiled.upstreamModelId,
      consumedParameters: compiled.consumedParameters,
      ruleSources: compiled.ruleSources,
      headers: compiled.headers,
      body: compiled.body,
      warnings: compiled.warnings,
    };
  }
}
