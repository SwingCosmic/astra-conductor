import { createHash, randomUUID } from "node:crypto";
import {
  modelEndpointDescriptor,
  modelEndpointDescriptors,
  parseAccountDisplayName,
  parseConnectionRequest,
  protocolFamilies,
  type ActionAvailability,
  type BackendContext,
  type CommandContext,
  type CreateConnectionRequest,
  type EditConnectionRequest,
  type ModelRoute,
  type ModelRouteInput,
  type OfferingRouteConfig,
  type ProviderManagementSnapshot,
  type PublicAccount,
  type PublicAuthSession,
  type PublicConnection,
  type StartAuthRequest,
} from "@astra-conductor/contract/common";
import type { AuthCoordinator } from "./auth/coordinator.js";
import type { AuthTargetContext } from "./auth/types.js";
import type { CredentialMutationGate } from "./credential-mutation-gate.js";
import type { CredentialService } from "./credential-service.js";
import { BrokerError } from "@astra-conductor/credentials";
import { AppError } from "./errors.js";
import { maskApiKey } from "./masking.js";
import type { Account, CredentialEnvelope } from "./models.js";
import type { StoragePort } from "./ports.js";
import {
  isLocalKeyAccount,
  resolveAuthMethodLabel,
  toPublicProviderDescriptor,
} from "./providers/catalog.js";
import { compatibleKeyId } from "./providers/compatible-api-key/descriptor.js";
import { isCustomProviderId } from "./providers/model-policy.js";
import {
  accountRoutesSettingKey,
  bindModelRoutes,
  defaultRoutesFromConfig,
  familyRevisionKey,
  resolveModelRoutes,
  routeRevisionKey,
  type ConnectionProviderSource,
} from "./providers/model-routes.js";
import type { ProviderRegistry } from "./providers/registry.js";
import type {
  ProviderDescriptor,
  ProviderOfferingDescriptor,
} from "./providers/types.js";
import { computeTokenExpiryWarningAt, toPublicAccount } from "./public-api.js";
import { RefreshCoordinator } from "./refresh-coordinator.js";

export interface CommonProviderApplicationOptions {
  storage: StoragePort;
  credentials: CredentialService;
  auth: AuthCoordinator;
  registry: ProviderRegistry;
  offeringFilter?: (
    offering: ProviderOfferingDescriptor,
    provider: ProviderDescriptor,
  ) => boolean;
  connectionProviders?: ConnectionProviderSource;
  allowLegacyConnections?: boolean;
  accountDeleted?(accountId: string): void;
  refresh?: RefreshCoordinator;
  mutations?: CredentialMutationGate;
  instanceId?: string;
  now?: () => Date;
  assertWritable?(): void;
  visibleAccountIds?(): ReadonlySet<string> | null;
  backend?(): BackendContext;
  changed?(): void;
}

export function connectionAccountId(operationId: string): string {
  return "connection-" + createHash("sha256").update(operationId).digest("hex");
}

function defaultProtocolVersion(
  protocol: OfferingRouteConfig["defaults"][number]["protocol"],
  protocolVersion?: string | null,
): string | null {
  if (protocolVersion !== undefined) return protocolVersion;
  return protocol === "anthropic-messages" ? "2023-06-01" : null;
}

function routesMatchConfigDefaults(
  submitted: readonly ModelRouteInput[],
  routeConfig: OfferingRouteConfig,
): boolean {
  if (submitted.length === 0) return true;
  if (submitted.length !== routeConfig.defaults.length) return false;
  return routeConfig.defaults.every(d => {
    const expectedVersion = defaultProtocolVersion(d.protocol, d.protocolVersion);
    return submitted.some(
      r =>
        r.protocol === d.protocol &&
        r.baseUrl === d.baseUrl &&
        (r.protocolVersion ?? null) === expectedVersion &&
        r.chatOutputLimitField === undefined &&
        r.requestRule === undefined,
    );
  });
}

/** Common account management, independent of HTTP and either product's business projections. */
export class CommonProviderApplicationService {
  readonly instanceId: string;
  private revision = 0;
  private readonly contextId = randomUUID();
  private readonly sessions = new Map<string, string>();
  readonly routeSource: ConnectionProviderSource;
  private readonly refresh: RefreshCoordinator;

  constructor(private readonly options: CommonProviderApplicationOptions) {
    this.routeSource = {
      newApiSite: (provider, offering) =>
        options.connectionProviders?.newApiSite?.(provider, offering),
      templateKind: provider => options.connectionProviders?.templateKind?.(provider),
      routes: (provider: string, offering: string) =>
        options.connectionProviders?.routes(provider, offering),
      accountRoutes: (
        accountId: string,
        providerId?: string,
        credentialRevision?: string,
      ): ModelRoute[] | undefined => {
        const readStoredRoutes = (key: string): ModelRoute[] | undefined => {
          const raw = options.storage.settings.get(key);
          if (typeof raw !== "string") return undefined;
          try {
            const parsed = JSON.parse(raw);
            if (!Array.isArray(parsed)) return undefined;
            return parsed.map((item: Record<string, unknown>) => {
              if (!item || typeof item !== "object") return item as unknown as ModelRoute;
              const { protocolRouteId, protocolFamilyId, ...rest } = item;
              return {
                ...rest,
                ...(!("protocol" in rest) && protocolRouteId !== undefined
                  ? { protocol: protocolRouteId }
                  : {}),
                ...(!("protocolFamily" in rest) && protocolFamilyId !== undefined
                  ? { protocolFamily: protocolFamilyId }
                  : {}),
              } as ModelRoute;
            });
          } catch {
            return undefined;
          }
        };
        return (
          readStoredRoutes(accountRoutesSettingKey(accountId)) ??
          (providerId && credentialRevision
            ? readStoredRoutes(`${providerId}.routes.${credentialRevision}`)
            : undefined)
        );
      },
    };
    this.instanceId = options.instanceId ?? randomUUID();
    this.refresh =
      options.refresh ??
      new RefreshCoordinator(
        options.storage,
        options.credentials,
        options.registry,
        undefined,
        undefined,
        options.mutations,
      );
  }

  private get legacyConnections() {
    return this.options.allowLegacyConnections ?? !this.options.connectionProviders;
  }

  private isManagedLocalKeyAccount(
    account: Pick<Account, "provider" | "offeringId" | "authMethod">,
  ) {
    return isLocalKeyAccount(account, id => this.options.registry.findOffering(id));
  }

  private isOfferingAllowed(providerId: string, offeringId: string): boolean {
    const filter = this.options.offeringFilter;
    if (!filter) return true;
    if (isCustomProviderId(providerId)) return false;
    const descriptor = this.options.registry.descriptors.find(
      d => d.provider === providerId,
    );
    const offering = descriptor?.offerings.find(o => o.id === offeringId);
    return Boolean(descriptor && offering && filter(offering, descriptor));
  }

  private projectAccount(account: Account): PublicAccount {
    const tokenExpiresAt = this.options.credentials.knownExpiry?.(account.id) ?? null;
    const accountCapability = this.options.registry.getAccount(account.provider);
    const tokenExpiryWarningAt = computeTokenExpiryWarningAt(
      tokenExpiresAt,
      accountCapability?.expiryWarningLeadMs,
    );
    return toPublicAccount(account, tokenExpiresAt, {
      isCustom: isCustomProviderId(account.provider),
      authMethodLabel: resolveAuthMethodLabel(account, id =>
        this.options.registry.findOffering(id),
      ),
      tokenExpiryWarningAt,
    });
  }

  private supportsTargetedReauthorize(
    account: Pick<Account, "provider" | "offeringId" | "authMethod">,
  ): boolean {
    if (isCustomProviderId(account.provider)) return false;
    const entry = this.options.registry.findOffering(account.offeringId);
    if (
      !entry ||
      entry.provider !== account.provider ||
      entry.offering.connectionKind ||
      !entry.offering.authMethods.some(method => method.method === account.authMethod)
    ) {
      return false;
    }
    const capability = this.options.registry.getAccount(account.provider);
    return Boolean(
      capability?.supportsTargetedReauthorize &&
        capability.supportedMethods.includes(account.authMethod),
    );
  }

  private reauthorizeAction(
    account: Account,
    available: ActionAvailability,
  ): ActionAvailability {
    if (!this.supportsTargetedReauthorize(account)) return { state: "hidden" };
    if (available.state !== "enabled") return available;
    const reason = this.options.registry
      .getAccount(account.provider)
      ?.reauthorizeDisabledReason?.(account);
    return reason ? { state: "disabled", reason } : available;
  }

  /** Cancels any pending/finishing auth sessions bound to a stale backend context. */
  cancelStaleSessions(): void {
    const activeContextId = this.getBackend().contextId;
    for (const [sessionId, boundContextId] of this.sessions.entries()) {
      if (boundContextId !== activeContextId) {
        this.options.auth.cancel(sessionId);
        this.sessions.delete(sessionId);
      }
    }
    this.options.auth.cancelSessionsNotMatchingContext(activeContextId);
  }

  private resolveAccountPolicy(account: Pick<Account, "provider" | "offeringId">) {
    return (
      this.options.registry.getModelPolicy({
        providerId: account.provider,
        offeringId: account.offeringId,
        templateKind: this.routeSource.templateKind?.(account.provider),
      }) ?? undefined
    );
  }

  private clearAccountRoutes(accountId: string, updatedAt: string): void {
    const key = accountRoutesSettingKey(accountId);
    if (this.options.storage.settings.delete) {
      this.options.storage.settings.delete(key);
    } else if (this.options.storage.settings.get(key) !== null) {
      this.options.storage.settings.save(key, null, updatedAt);
    }
  }

  getRevision(): number {
    return this.revision;
  }

  changed(): void {
    this.revision += 1;
    this.options.changed?.();
  }

  getBackend(): BackendContext {
    return (
      this.options.backend?.() ?? {
        contextId: this.contextId,
        selected: "private",
        active: "private",
      }
    );
  }

  assertContext(context: CommandContext): void {
    if (
      context.instanceId !== this.instanceId ||
      context.contextId !== this.getBackend().contextId
    ) {
      throw new AppError("stale-context", "账号存储上下文已变更，请重新读取当前页面");
    }
  }

  async getSnapshot(): Promise<ProviderManagementSnapshot> {
    this.cancelStaleSessions();
    const backend = this.getBackend();
    let mutationAvailable = true;
    try {
      this.options.mutations?.assertAvailable();
    } catch {
      mutationAvailable = false;
    }
    const mutable =
      mutationAvailable && (backend.active === "private" || backend.active === "shared");
    let writable =
      mutable &&
      (backend.active === "private" || !!this.options.credentials.removeShared);
    try {
      this.options.assertWritable?.();
    } catch {
      writable = false;
    }
    const disabled = { state: "disabled" as const, reason: "当前凭据后端不支持此操作" };
    const enabled = { state: "enabled" as const };
    const visibleAccountIds = this.options.visibleAccountIds?.();
    const accounts = this.options.storage.accounts
      .list()
      .filter(
        account =>
          (visibleAccountIds?.has(account.id) ?? true) &&
          (this.options.connectionProviders || !isCustomProviderId(account.provider)) &&
          this.isOfferingAllowed(account.provider, account.offeringId),
      )
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
      // Management listings never decrypt credential payloads just to fill display fields.
      .map(account => this.projectAccount(account));
    const providers = this.options.registry.descriptors
      .filter(d => d.provider !== compatibleKeyId || this.legacyConnections)
      .map(descriptor => {
        const offerings = this.options.offeringFilter
          ? descriptor.offerings.filter(offering =>
              this.options.offeringFilter!(offering, descriptor),
            )
          : descriptor.offerings;
        return offerings.length
          ? toPublicProviderDescriptor({ ...descriptor, offerings })
          : null;
      })
      .filter(
        (descriptor): descriptor is NonNullable<typeof descriptor> => descriptor !== null,
      );
    return {
      schemaVersion: 1,
      instanceId: this.instanceId,
      revision: this.revision,
      generatedAt: (this.options.now?.() ?? new Date()).toISOString(),
      stamp: { instanceId: this.instanceId, scope: "providers", revision: this.revision },
      backend,
      modelEndpoints: modelEndpointDescriptors,
      providers,
      accounts,
      connections: accounts.map(account => {
        const stored = this.account(account.id);
        return {
          accountId: account.id,
          providerId: account.provider,
          offeringId: account.offeringId,
          isCustom: account.isCustom,
          authMethodLabel: account.authMethodLabel,
          displayName: account.displayName,
          recordRevision: this.connectionRevision(account),
          routes: resolveModelRoutes(
            stored,
            undefined,
            this.routeSource,
            this.resolveAccountPolicy(stored),
          ),
          actions: {
            editConnection:
              account.provider === compatibleKeyId ||
              this.isManagedLocalKeyAccount(account)
                ? writable
                  ? enabled
                  : disabled
                : { state: "hidden" },
            renameAccount: mutable ? enabled : disabled,
            delete: writable ? enabled : disabled,
            refreshCredentials: this.options.registry.getRefreshAccount(account)
              ?.refreshCredentials
              ? mutable
                ? enabled
                : disabled
              : { state: "hidden" },
            reauthorize: this.reauthorizeAction(stored, writable ? enabled : disabled),
          },
        };
      }),
      actions: {
        createConnection: writable ? enabled : disabled,
        startAuth: writable ? enabled : disabled,
        deleteAccount: writable ? enabled : disabled,
        setAccountEnabled: mutable ? enabled : disabled,
        renameAccount: mutable ? enabled : disabled,
        refreshCredentials: mutable ? enabled : disabled,
      },
    };
  }

  private account(accountId: string) {
    const account = this.options.storage.accounts.get(accountId);
    if (
      !account ||
      (isCustomProviderId(account.provider) && !this.options.connectionProviders) ||
      !this.isOfferingAllowed(account.provider, account.offeringId) ||
      this.options.visibleAccountIds?.()?.has(accountId) === false
    ) {
      throw new AppError("not-found", "账号不存在或不可访问");
    }
    return account;
  }

  private connectionRevision(account: Account | PublicAccount): string {
    const credentialRevision = this.options.credentials.recordRevision?.(account.id);
    if (!credentialRevision || !this.isManagedLocalKeyAccount(account)) {
      return credentialRevision ?? account.updatedAt;
    }
    return (
      credentialRevision +
      "." +
      createHash("sha256")
        .update(
          JSON.stringify([account.displayName, account.offeringId, account.updatedAt]),
        )
        .digest("hex")
    );
  }

  private connection(account: Account, envelope: CredentialEnvelope): PublicConnection {
    return {
      instanceId: this.instanceId,
      contextId: this.getBackend().contextId,
      accountId: account.id,
      providerId: account.provider,
      offeringId: account.offeringId,
      displayName: account.displayName,
      recordRevision: this.connectionRevision(account),
      routes: resolveModelRoutes(
        account,
        envelope,
        this.routeSource,
        this.resolveAccountPolicy(account),
      ),
    };
  }

  async getConnection(accountId: string): Promise<PublicConnection> {
    this.assertActiveBackend();
    const context = {
      instanceId: this.instanceId,
      contextId: this.getBackend().contextId,
    };
    this.account(accountId);
    const envelope = await this.options.credentials.load(accountId);
    this.assertContext(context);
    return this.connection(this.account(accountId), envelope);
  }

  createConnection(input: CreateConnectionRequest): Promise<PublicConnection> {
    const request = parseConnectionRequest(input, "create");
    const baseline = {
      instanceId: this.instanceId,
      contextId: this.getBackend().contextId,
    };
    const id = connectionAccountId(request.operationId);
    return this.refresh.runAccountOperation(id, async () => {
      this.assertContext(baseline);
      const provider = request.providerId ?? compatibleKeyId;
      const offeringId = request.offeringId ?? compatibleKeyId;
      if (this.options.offeringFilter && !this.isOfferingAllowed(provider, offeringId)) {
        throw new AppError("capability-unavailable", "当前产品不支持创建此类型连接");
      }
      this.writable();
      // The operation's id is committed with the account, including in the shared broker.
      if (!this.legacyConnections && !request.providerId) {
        throw new AppError(
          "validation",
          "请创建自定义供应商并选择接入点，或选择官方 API",
        );
      }
      if (request.providerId) {
        const knownCustom =
          isCustomProviderId(provider) &&
          Boolean(this.options.connectionProviders?.routes(provider, offeringId));
        const knownOffering = this.options.registry.findOffering(offeringId);
        const knownScopedApiKey = Boolean(
          knownOffering &&
            knownOffering.provider === provider &&
            knownOffering.offering.supportsSubscriptionUsage === false &&
            knownOffering.offering.routeConfig !== undefined &&
            knownOffering.offering.authMethods.some(m => m.method === "api-key"),
        );
        if (!knownCustom && !knownScopedApiKey) {
          throw new AppError("validation", "所选供应商接入点不存在");
        }
        const routeConfig = knownOffering?.offering.routeConfig;
        if (routeConfig?.mode === "editable" || routeConfig?.mode === "preset-only") {
          for (const route of request.routes) {
            if (!routeConfig.allowedProtocols.includes(route.protocol)) {
              throw new AppError(
                "validation",
                `所选协议不受当前接入点支持：${route.protocol}`,
              );
            }
          }
        } else if (request.routes.length) {
          throw new AppError("validation", "账号不能覆盖供应商的目的地");
        }
      }
      const existing = this.options.storage.accounts.get(id);
      if (existing) {
        if (existing.provider !== provider || existing.offeringId !== offeringId) {
          throw new AppError("conflict", "创建操作已用于另一接入点");
        }
        return this.getConnection(id);
      }
      const now = (this.options.now?.() ?? new Date()).toISOString();
      const account: Account = {
        id,
        provider,
        offeringId,
        authMethod: "api-key",
        displayName: request.displayName,
        stableIdentity: id,
        maskedIdentifier: request.accountIdentifier ?? maskApiKey(request.apiKey),
        publicMetadata: {},
        enabled: true,
        credentialState: "available",
        createdAt: now,
        updatedAt: now,
      };
      return this.saveConnection(account, request);
    });
  }

  editConnection(
    accountId: string,
    input: EditConnectionRequest,
  ): Promise<PublicConnection> {
    const request = parseConnectionRequest(input, "edit");
    const baseline = {
      instanceId: this.instanceId,
      contextId: this.getBackend().contextId,
    };
    return this.refresh.runAccountOperation(accountId, async () => {
      this.assertContext(baseline);
      this.writable();
      const account = this.account(accountId);
      if (!this.legacyConnections && account.provider === compatibleKeyId) {
        throw new AppError("validation", "请配置本地供应商并重新绑定账号");
      }
      if (
        request.providerId &&
        (account.provider !== request.providerId ||
          account.offeringId !== request.offeringId)
      ) {
        throw new AppError("conflict", "账号接入点已变更");
      }
      if (
        account.provider !== compatibleKeyId &&
        !this.isManagedLocalKeyAccount(account)
      ) {
        throw new AppError("capability-unavailable", "订阅账号使用供应商固定的协议绑定");
      }
      if (this.connectionRevision(account) !== request.expectedRecordRevision) {
        throw new AppError("conflict", "连接已变更，请重新读取后编辑");
      }
      const expectedCredentialRevision =
        this.options.credentials.recordRevision?.(accountId) ??
        request.expectedRecordRevision;
      const previous = await (this.options.credentials.loadCurrent?.(accountId) ??
        this.options.credentials.load(accountId));
      this.assertContext(baseline);
      if (
        this.connectionRevision(this.account(accountId)) !==
        request.expectedRecordRevision
      ) {
        throw new AppError("conflict", "读取期间连接已变更");
      }
      return this.saveConnection(account, request, previous, expectedCredentialRevision);
    });
  }

  private async saveConnection(
    account: Account,
    request: CreateConnectionRequest | EditConnectionRequest,
    previous?: CredentialEnvelope,
    expectedCredentialRevision = "new",
  ) {
    const apiKey = request.apiKey ?? previous?.secrets.apiKey;
    const nextMaskedIdentifier =
      apiKey && previous ? maskApiKey(apiKey) : account.maskedIdentifier;
    if (
      !apiKey ||
      request.displayName.includes(apiKey) ||
      nextMaskedIdentifier.includes(apiKey) ||
      (previous?.secrets.apiKey && request.displayName.includes(previous.secrets.apiKey))
    ) {
      throw new AppError("validation", "请检查名称及 API Key，名称不能包含密钥");
    }

    const local = this.isManagedLocalKeyAccount(account);
    const policy = this.resolveAccountPolicy(account);
    const offeringEntry = this.options.registry.findOffering(account.offeringId);
    const routeConfig = policy?.routeConfig ?? offeringEntry?.offering.routeConfig;
    const editableScoped =
      local && (routeConfig?.mode === "editable" || routeConfig?.mode === "preset-only");

    if (local && !editableScoped && request.routes.length) {
      throw new AppError("validation", "账号不能覆盖供应商的目的地");
    }
    if (editableScoped && routeConfig) {
      for (const route of request.routes) {
        if (!routeConfig.allowedProtocols.includes(route.protocol)) {
          throw new AppError(
            "validation",
            `所选协议不受当前接入点支持：${route.protocol}`,
          );
        }
      }
      const priorRevisionForValidation = previous?.credentialBindingRevision;
      const hadDefaultForValidation = Boolean(
        priorRevisionForValidation &&
          (priorRevisionForValidation.startsWith("default-") ||
            priorRevisionForValidation.startsWith("official-")),
      );
      const effectivePreviousRoutes = previous
        ? (this.routeSource.accountRoutes?.(account.id) ??
          (hadDefaultForValidation
            ? defaultRoutesFromConfig(routeConfig, account.offeringId, "default-v1")
            : undefined))
        : undefined;
      policy?.validateConnectionRoutes?.({
        routes: request.routes,
        previousRoutes: effectivePreviousRoutes,
        apiKeyChanged: Boolean(
          previous && request.apiKey && request.apiKey !== previous.secrets.apiKey,
        ),
        mode: previous ? "edit" : "create",
      });
    }

    const modelRoutes = local ? [] : bindModelRoutes(request.routes, apiKey, previous);
    const priorRevision = previous?.credentialBindingRevision;
    const previousRoutes = editableScoped
      ? this.routeSource.accountRoutes?.(account.id)
      : undefined;
    const matchesDefaults =
      editableScoped && routeConfig
        ? routesMatchConfigDefaults(request.routes, routeConfig)
        : true;
    const localRoutes =
      editableScoped && !matchesDefaults && request.routes.length
        ? bindModelRoutes(
            request.routes,
            apiKey,
            previous ? { ...previous, modelRoutes: previousRoutes } : undefined,
          )
        : undefined;
    const hadDefault = Boolean(
      priorRevision &&
        (priorRevision.startsWith("default-") || priorRevision.startsWith("official-")),
    );
    const sameRoutes = editableScoped
      ? localRoutes
        ? JSON.stringify(previousRoutes) === JSON.stringify(localRoutes)
        : hadDefault && previousRoutes === undefined
      : true;
    const keyRevision = local
      ? previous?.secrets.apiKey === apiKey && sameRoutes
        ? previous.credentialBindingRevision
        : (editableScoped && !localRoutes ? "default-" : "") + randomUUID()
      : undefined;
    if (local && !keyRevision) throw new AppError("stale-binding", "凭据绑定修订缺失");

    const envelope: CredentialEnvelope = {
      version: 1,
      accountId: account.id,
      provider: account.provider,
      authMethod: "api-key",
      expiresAt: null,
      secrets: { apiKey },
      ...(local ? { credentialBindingRevision: keyRevision } : { modelRoutes }),
    };

    const metadata: Account["publicMetadata"] = {
      ...account.publicMetadata,
      supportsUsage: false,
      supportsInference: true,
    };
    if (request.displayName !== nextMaskedIdentifier) {
      metadata.customDisplayName = true;
    } else {
      delete metadata.customDisplayName;
    }
    if (!local) {
      const prior =
        previous &&
        resolveModelRoutes(account, previous, this.options.connectionProviders, policy);
      for (const family of protocolFamilies) {
        const field = familyRevisionKey(family);
        const route = modelRoutes.find(
          r => modelEndpointDescriptor(r.protocol).protocolFamily === family,
        );
        if (!route) {
          delete (metadata as Account["publicMetadata"])[field];
          continue;
        }
        const same =
          previous?.secrets.apiKey === apiKey &&
          prior?.find(
            r =>
              r.protocolFamily === family &&
              r.baseUrl === route.baseUrl &&
              r.protocolVersion === route.protocolVersion,
          );
        (metadata as Account["publicMetadata"])[field] =
          (same && same.familyBindingRevision) || randomUUID();
      }
    }
    for (const route of previous?.modelRoutes ?? []) {
      delete (metadata as Account["publicMetadata"])[routeRevisionKey(route.protocol)];
    }

    const stamp = Math.max(
      (this.options.now?.() ?? new Date()).getTime(),
      Date.parse(account.updatedAt) + 1,
    );
    const updatedAt = new Date(stamp).toISOString();
    const { credentialProjection: _observation, ...localAccount } = account;
    const updated = {
      ...localAccount,
      displayName: request.displayName,
      maskedIdentifier: nextMaskedIdentifier,
      updatedAt,
      publicMetadata: {
        ...metadata,
        ...(keyRevision ? { credentialBindingRevision: keyRevision } : {}),
        ...Object.fromEntries(
          modelRoutes.map(route => [
            routeRevisionKey(route.protocol),
            route.bindingRevision,
          ]),
        ),
      },
    };

    if (local) {
      const previewSource: ConnectionProviderSource = {
        ...this.routeSource,
        accountRoutes: id =>
          id === account.id ? localRoutes : this.routeSource.accountRoutes?.(id),
      };
      resolveModelRoutes(updated, envelope, previewSource, policy);
    }

    if (editableScoped) {
      if (localRoutes) {
        this.options.storage.settings.save(
          accountRoutesSettingKey(account.id),
          JSON.stringify(localRoutes),
          updatedAt,
        );
      } else {
        this.clearAccountRoutes(account.id, updatedAt);
      }
    }

    if (
      local &&
      previous &&
      previous.credentialBindingRevision === keyRevision &&
      nextMaskedIdentifier === account.maskedIdentifier
    ) {
      if (
        this.getBackend().active === "shared" &&
        this.options.credentials.setSharedDisplayName
      ) {
        await this.trySyncSharedDisplayName(updated.id, updated.displayName);
      }
      this.options.storage.accounts.save(updated);
      this.changed();
      return this.connection(updated, envelope);
    }
    await this.options.credentials.saveAccount(
      updated,
      envelope,
      expectedCredentialRevision,
    );
    this.changed();
    return this.connection(updated, envelope);
  }

  private async trySyncSharedDisplayName(
    accountId: string,
    displayName: string | null,
  ): Promise<Account | undefined> {
    if (!this.options.credentials.setSharedDisplayName) return undefined;
    try {
      const synced = await this.options.credentials.setSharedDisplayName(
        accountId,
        displayName,
      );
      return synced ?? undefined;
    } catch (error) {
      if (error instanceof BrokerError && error.code === "secret-in-account-metadata") {
        throw new AppError("validation", "账号名称不能包含密钥");
      }
      if (
        (error instanceof BrokerError &&
          (error.code === "access-denied" ||
            error.code === "forbidden" ||
            error.code === "permission-denied" ||
            error.code === "credential-not-available")) ||
        (error instanceof AppError && error.code === "capability-unavailable")
      ) {
        return undefined;
      }
      throw error;
    }
  }

  private writable(): void {
    this.options.assertWritable?.();
    this.assertActiveBackend();
    if (this.getBackend().active === "shared" && !this.options.credentials.removeShared) {
      throw new AppError("capability-unavailable", "当前凭据后端不提供账号写入能力");
    }
    this.options.mutations?.assertAvailable();
  }

  async getAuthSession(sessionId: string): Promise<PublicAuthSession> {
    const {
      account,
      target: _internalTarget,
      ...state
    } = this.options.auth.getSession(sessionId);
    return { ...state, ...(account ? { account: this.projectAccount(account) } : {}) };
  }

  private matchesTargetRevision(
    account: Account,
    expectedRecordRevision: string,
  ): boolean {
    const connRevision = this.connectionRevision(account);
    if (expectedRecordRevision === connRevision) return true;
    const credRevision = this.options.credentials.recordRevision?.(account.id);
    return credRevision !== undefined && expectedRecordRevision === credRevision;
  }

  async startAuth(request: StartAuthRequest) {
    this.cancelStaleSessions();
    if (this.options.offeringFilter) {
      const found = this.options.registry.findOffering(request.offeringId);
      if (!found || !this.isOfferingAllowed(found.provider, found.offering.id)) {
        throw new AppError("capability-unavailable", "当前产品不支持此供应商接入点");
      }
    }
    this.writable();
    const contextId = this.getBackend().contextId;
    let targetContext: AuthTargetContext | undefined;
    if (request.target) {
      const targetAccount = this.account(request.target.accountId);
      if (
        targetAccount.offeringId !== request.offeringId ||
        targetAccount.authMethod !== request.method
      ) {
        throw new AppError(
          "validation",
          "定向重新授权的接入点或认证方式与目标账号不一致",
        );
      }
      if (!this.supportsTargetedReauthorize(targetAccount)) {
        throw new AppError("capability-unavailable", "该账号不支持定向重新授权");
      }
      if (
        !this.matchesTargetRevision(targetAccount, request.target.expectedRecordRevision)
      ) {
        throw new AppError("stale-binding", "账号记录已变更，请重新读取后再试");
      }
      const expectedRecordRevision = request.target.expectedRecordRevision;
      const baseline = { instanceId: this.instanceId, contextId };
      targetContext = {
        accountId: targetAccount.id,
        expectedRecordRevision,
        contextId,
        stableIdentity: targetAccount.stableIdentity,
        offeringId: targetAccount.offeringId,
        method: targetAccount.authMethod,
        commitInQueue: commit =>
          this.refresh.runAccountOperation(targetAccount.id, async () => {
            this.assertContext(baseline);
            this.writable();
            const current = this.account(targetAccount.id);
            if (
              current.offeringId !== targetAccount.offeringId ||
              current.authMethod !== targetAccount.authMethod
            ) {
              throw new AppError("stale-binding", "目标账号接入点已变更");
            }
            if (!this.supportsTargetedReauthorize(current)) {
              throw new AppError("capability-unavailable", "该账号不支持定向重新授权");
            }
            if (!this.matchesTargetRevision(current, expectedRecordRevision)) {
              throw new AppError("stale-binding", "账号记录已变更，请重新读取后再试");
            }
            const expectedCredentialRevision =
              this.options.credentials.recordRevision?.(current.id) ??
              expectedRecordRevision;
            try {
              const committed = await commit(current, expectedCredentialRevision);
              this.refresh.abortUsageAnalytics(current.id);
              return committed;
            } catch (error) {
              if (error instanceof BrokerError && error.code === "stale-revision") {
                throw new AppError("stale-binding", "账号记录已变更，请重新读取后再试");
              }
              throw error;
            }
          }),
      };
    }
    const result = await this.options.auth.start(request.offeringId, request.method, {
      ...(request.apiKey === undefined ? {} : { apiKey: request.apiKey }),
      ...(request.options ? { options: request.options } : {}),
      ...(targetContext ? { target: targetContext } : {}),
    });
    if (result.status === "pending") this.sessions.set(result.sessionId, contextId);
    this.changed();
    return result.status === "completed"
      ? { ...result, account: this.projectAccount(result.account) }
      : result;
  }

  async finishAuth(sessionId: string): Promise<PublicAccount> {
    this.writable();
    this.assertSession(sessionId);
    try {
      return this.projectAccount(await this.options.auth.finish(sessionId));
    } finally {
      this.changed();
    }
  }

  cancelAuth(sessionId: string): void {
    this.assertSession(sessionId);
    this.options.auth.cancel(sessionId);
    this.sessions.delete(sessionId);
    this.changed();
  }

  private assertSession(sessionId: string): void {
    if (this.sessions.get(sessionId) !== this.getBackend().contextId) {
      this.options.auth.cancel(sessionId);
      this.sessions.delete(sessionId);
      throw new AppError("stale-context", "授权会话属于旧的凭据存储上下文");
    }
  }

  setAccountEnabled(accountId: string, enabled: boolean): Promise<void> {
    const baseline = {
      instanceId: this.instanceId,
      contextId: this.getBackend().contextId,
    };
    return this.refresh.runAccountOperation(accountId, () => {
      this.assertContext(baseline);
      this.assertActiveBackend();
      this.options.mutations?.assertAvailable();
      const account = this.account(accountId);
      if (account.enabled === enabled) return;
      this.options.storage.accounts.setEnabled(
        account.id,
        enabled,
        (this.options.now?.() ?? new Date()).toISOString(),
      );
      this.changed();
    });
  }

  renameAccount(accountId: string, displayName: string): Promise<void> {
    const trimmed = parseAccountDisplayName(displayName);
    const baseline = {
      instanceId: this.instanceId,
      contextId: this.getBackend().contextId,
    };
    return this.refresh.runAccountOperation(accountId, async () => {
      this.assertContext(baseline);
      this.assertActiveBackend();
      this.options.mutations?.assertAvailable();
      const account = this.account(accountId);
      const customDisplayName = trimmed.length > 0;
      const isShared = this.getBackend().active === "shared";
      let nextMaskedIdentifier = account.maskedIdentifier;
      let privateEnvelope: CredentialEnvelope | undefined;

      if (isShared && this.options.credentials.setSharedDisplayName) {
        const synced = await this.trySyncSharedDisplayName(
          account.id,
          customDisplayName ? trimmed : null,
        );
        this.assertContext(baseline);
        if (synced?.maskedIdentifier) {
          nextMaskedIdentifier = synced.maskedIdentifier;
        }
      } else if (account.authMethod === "api-key") {
        try {
          const loaded = await this.options.credentials.load(account.id);
          this.assertContext(baseline);
          if (loaded.secrets.apiKey) {
            if (trimmed && trimmed.includes(loaded.secrets.apiKey)) {
              throw new AppError("validation", "账号名称不能包含密钥");
            }
            nextMaskedIdentifier = maskApiKey(loaded.secrets.apiKey);
            privateEnvelope = loaded;
          }
        } catch (error) {
          if (error instanceof AppError && error.code === "validation") throw error;
        }
      }

      const nextDisplayName = customDisplayName ? trimmed : nextMaskedIdentifier;
      const wasCustom = account.publicMetadata.customDisplayName === true;
      const maskChanged = nextMaskedIdentifier !== account.maskedIdentifier;
      const localUnchanged =
        account.displayName === nextDisplayName &&
        wasCustom === customDisplayName &&
        !maskChanged;

      if (!localUnchanged) {
        const updatedAt = (this.options.now?.() ?? new Date()).toISOString();
        const nextMetadata = { ...account.publicMetadata };
        if (customDisplayName) nextMetadata.customDisplayName = true;
        else delete nextMetadata.customDisplayName;
        const updatedAccount: Account = {
          ...account,
          displayName: nextDisplayName,
          maskedIdentifier: nextMaskedIdentifier,
          publicMetadata: nextMetadata,
          updatedAt,
        };
        if (maskChanged) {
          if (!isShared && privateEnvelope) {
            await this.options.credentials.saveAccount(updatedAccount, privateEnvelope);
          } else {
            this.options.storage.accounts.save(updatedAccount);
          }
        } else if (this.options.storage.accounts.setDisplayName) {
          this.options.storage.accounts.setDisplayName(
            account.id,
            nextDisplayName,
            customDisplayName,
            updatedAt,
          );
        } else {
          this.options.storage.accounts.save(updatedAccount);
        }
      } else if (!isShared) {
        return;
      }
      this.changed();
    });
  }

  deleteAccount(accountId: string, expectedRecordRevision?: string): Promise<void> {
    const baseline = {
      instanceId: this.instanceId,
      contextId: this.getBackend().contextId,
    };
    return this.refresh.runAccountOperation(accountId, async () => {
      this.assertContext(baseline);
      this.writable();
      const account = this.account(accountId);
      if (this.getBackend().active === "shared") {
        if (
          expectedRecordRevision !== undefined &&
          this.connectionRevision(account) !== expectedRecordRevision
        ) {
          throw new AppError("conflict", "账号记录已变更，请重新读取后确认删除");
        }
        await this.options.credentials.removeShared!(
          accountId,
          this.options.credentials.recordRevision?.(accountId) ?? expectedRecordRevision,
        );
      } else if (
        expectedRecordRevision !== undefined &&
        this.connectionRevision(account) !== expectedRecordRevision
      ) {
        throw new AppError("conflict", "账号记录已变更，请重新读取后确认删除");
      }
      const deletedAt = (this.options.now?.() ?? new Date()).toISOString();
      this.options.storage.transaction(() => {
        this.options.storage.accounts.delete(accountId);
        this.clearAccountRoutes(accountId, deletedAt);
        this.options.accountDeleted?.(accountId);
      });
      if (this.getBackend().active !== "shared") {
        this.options.credentials.invalidate?.(accountId);
      }
      this.refresh.abortUsageAnalytics(accountId);
      this.changed();
    });
  }

  async refreshCredentials(accountId: string) {
    this.assertActiveBackend();
    this.account(accountId);
    try {
      return await this.refresh.refreshCredentials(accountId);
    } finally {
      this.changed();
    }
  }

  private assertActiveBackend(): void {
    const active = this.getBackend().active;
    if (active !== "private" && active !== "shared") {
      throw new AppError("service-unavailable", "当前凭据后端不可用，请先恢复连接", true);
    }
  }
}
