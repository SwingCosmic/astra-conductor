import { createHash } from "node:crypto";
import {
  ContractValidationError,
  familyVersion,
  modelEndpointDescriptor,
  modelEndpointDescriptors,
  protocolFamilyDescriptors,
  type ActionAvailability,
  type CommandContext,
  type EndpointProtocol,
  type GraphModelChangeReason,
  type ModelEndpointDescriptor,
  type ModelRefSelection,
  type ModelRoute,
  type ModelRouteSummary,
  type ModelSelection,
  type ModelType,
  type ProtocolFamily,
  type RouteBindingRequest,
} from "@astra-conductor/contract/graph-agent";
import {
  AppError,
  computeFamilyBindingRevision,
  computeRouteBindingRevision,
  defaultRoutesFromConfig,
  isCustomProviderId,
  isLocalKeyAccount,
  resolveModelRoutes,
  type Account,
  type CommonProviderApplicationService,
  type ConnectionProviderSource,
  type CredentialEnvelope,
  type CredentialMutationGate,
  type CredentialService,
  type HttpPort,
  type ProviderOfferingModelPolicy,
  type ProviderRegistry,
  type RefreshCoordinator,
  type SelectedBusinessStorage,
} from "@astra-conductor/core/internal";
import { type AvailableEndpointInfo } from "./aggregation.js";
import { GraphModelRepository, settingsConflict, type ConfigKey } from "./repository.js";
import { disabled, enabled } from "./resolution.js";

import { endpoint, available } from "./support.js";
export interface ModelServiceOptions {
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

export class ModelBindings {
  constructor(
    private readonly options: Pick<
      ModelServiceOptions,
      | "connectionProviders"
      | "mutations"
      | "providers"
      | "registry"
      | "repository"
      | "storage"
      | "visible"
    >,
  ) {}
  private get repo() {
    return this.options.repository;
  }

  access(account: Account): ActionAvailability {
    const backend = this.options.providers.getBackend();
    if (backend.active !== "private" && backend.active !== "shared")
      return disabled("请连接凭据存储");
    if (!account.enabled) return disabled("账号已停用");
    if (account.credentialState !== "available") return disabled("账号凭据暂不可用");
    if (this.options.mutations.isFrozen) return disabled("凭据存储正在切换");
    return enabled;
  }

  visibleAccount(input: CommandContext & { accountId: string }) {
    this.options.providers.assertContext(input);
    const account = this.options.storage.accounts.get(input.accountId);
    if (!account || this.options.visible()?.has(account.id) === false)
      throw new AppError("not-found", "账号不存在或不可访问");
    available(this.access(account));
    return account;
  }

  getReadableAccount(accountId: string, providerId?: string, offeringId?: string): Account {
    const account = this.options.storage.accounts.get(accountId);
    if (!account || this.options.visible()?.has(account.id) === false)
      throw new AppError("not-found", "账号不存在或不可访问");
    if (providerId && account.provider !== providerId)
      throw new ContractValidationError("供应商与账号不匹配", "providerId");
    if (offeringId && account.offeringId !== offeringId)
      throw new ContractValidationError("接入点与账号不匹配", "offeringId");
    return account;
  }

  resolvePolicy(providerId: string, offeringId: string): ProviderOfferingModelPolicy {
    return this.options.registry.resolveModelPolicy({
      providerId,
      offeringId,
      templateKind: this.options.connectionProviders?.templateKind?.(providerId),
    });
  }

  getPolicy(providerId: string, offeringId: string): ProviderOfferingModelPolicy | null {
    return this.options.registry.getModelPolicy({
      providerId,
      offeringId,
      templateKind: this.options.connectionProviders?.templateKind?.(providerId),
    });
  }

  policyContext(providerId: string, offeringId: string) {
    return {
      registry: this.options.registry,
      templateKind: this.options.connectionProviders?.templateKind?.(providerId),
      policy: this.getPolicy(providerId, offeringId),
    };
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

  resolveLocalRoutes(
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

  resolveLocalRoute(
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
  catalogRoutes(account: Account): ModelRouteSummary[] {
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

  realRoutes(account: Account): ModelRouteSummary[] {
    const policy = this.getPolicy(account.provider, account.offeringId) ?? undefined;
    return resolveModelRoutes(account, undefined, this.options.connectionProviders, policy);
  }

  configKey(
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

  availableEndpointsFor(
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

  representativeEndpoint(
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

  boundAccount(input: RouteBindingRequest) {
    const account = this.visibleAccount(input);
    const route = this.catalogRoutes(account).find((item) => item.protocol === input.protocol);
    if (!route || route.bindingRevision !== input.expectedBindingRevision)
      throw new AppError("stale-binding", "模型连接已变更，请重新选择");
    return account;
  }

  decryptedRoute(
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

  validateBoundSelection(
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

  validateRefSelection(context: CommandContext, sel: ModelRefSelection) {
    const account = this.visibleAccount({ ...context, accountId: sel.accountId });
    if (account.provider !== sel.providerId)
      throw new AppError("conflict", "所选模型与账号所属供应商不一致");
    return account;
  }

  settings(context: CommandContext & { expectedSettingsRevision: string }) {
    this.options.providers.assertContext(context);
    this.options.mutations.assertAvailable();
    if (this.repo.state().revision !== context.expectedSettingsRevision) settingsConflict();
  }
}
