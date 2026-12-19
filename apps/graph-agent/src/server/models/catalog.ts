import { randomUUID } from "node:crypto";
import {
  protocolFamilyDescriptors,
  type AccountCatalogSummary,
  type CatalogSourceSummary,
  type FamilyEndpointSummary,
  type GraphModelChangeReason,
  type GraphModelSnapshot,
  type ModelCatalogSourceKind,
  type ModelRoute,
  type ModelRouteSummary,
  type ProtocolFamily,
  type PublicError,
  type RefreshCatalogRequest,
} from "@astra-conductor/contract/graph-agent";
import {
  AppError,
  createCatalogReader,
  discoverRouteModels,
  discoverVendorFullCatalog,
  isLocalKeyAccount,
  newApiCatalog,
  openRouterCatalog,
  resolveAccountDisplay,
  resolveCatalogDiscoveryMode,
  resolveModelRoutes,
  toPublicError,
  type Account,
  type CatalogModelHint,
  type CatalogReader,
} from "@astra-conductor/core/internal";
import {
  filterCatalogByActiveBindings,
  mergeAccountCatalog,
  type SourceRefreshBatch,
} from "./aggregation.js";
import { type AccountCatalogKey, type StoredAccountCatalog } from "./repository.js";
import { disabled } from "./resolution.js";

import {
  endpoint,
  describeCatalogState,
  hasAnyUserConfig,
  available,
  identity,
} from "./support.js";
import { ModelBindings, type ModelServiceOptions } from "./bindings.js";
export class ModelCatalog {
  constructor(
    private readonly options: Pick<
      ModelServiceOptions,
      | "connectionProviders"
      | "http"
      | "mutations"
      | "providers"
      | "publish"
      | "refresh"
      | "registry"
      | "repository"
      | "storage"
      | "visibilityRef"
      | "visible"
    >,
    private readonly bindings: ModelBindings,
  ) {}
  private get repo() {
    return this.options.repository;
  }

  readonly publicCatalog = createCatalogReader(openRouterCatalog);
  private readonly siteReader = createCatalogReader(newApiCatalog);
  private revision = 0;
  private readonly observers = new Set<(stopping?: boolean) => void>();
  private readonly tasks = new Map<
    string,
    { check: () => void; stop: AbortController; done: Promise<void> }
  >();
  private readonly failures = new Map<string, PublicError>();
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
      this.bindings.resolveLocalRoutes(
        account,
        this.bindings.getPolicy(account.provider, account.offeringId),
      ) ?? [];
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

  readAccountCatalog(
    account: Account,
    routes = this.bindings.catalogRoutes(account),
  ): StoredAccountCatalog | undefined {
    if (this.bindings.access(account).state !== "enabled") return undefined;
    const raw = this.repo.getAccountCatalog(this.accountCatalogKey(account));
    const filtered = filterCatalogByActiveBindings(raw, this.activeFamilyBindings(routes));
    return this.hydrateDeclarationAddresses(account, filtered);
  }

  discoveryMode(
    account: Account,
    routes: readonly ModelRouteSummary[] = this.bindings.realRoutes(account),
  ) {
    const policy = this.bindings.getPolicy(account.provider, account.offeringId) ?? undefined;
    return resolveCatalogDiscoveryMode(
      account,
      routes as unknown as ModelRoute[],
      this.options.connectionProviders,
      policy,
    );
  }

  private expectedCatalogSources(
    account: Account,
    routes: readonly ModelRouteSummary[] = this.bindings.realRoutes(account),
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

  buildSourceSummaries(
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

  isAccountRefreshing(account: Account): boolean {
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
      const policy = this.bindings.getPolicy(account.provider, account.offeringId);
      const real = this.bindings.realRoutes(account);
      const routes = this.bindings.catalogRoutes(account);
      if (!routes.length && !policy?.discoveryMode) continue;
      const mode = this.discoveryMode(account, real);
      const catalog = this.readAccountCatalog(account, routes);
      const sources = this.buildSourceSummaries(account, catalog, real);
      const refreshing = this.isAccountRefreshing(account);
      const { catalogState, incomplete } = describeCatalogState(mode, catalog, sources);

      const families = [
        ...new Set(routes.map((r) => r.protocolFamily ?? endpoint(r.protocol).protocolFamily)),
      ];
      const access = this.bindings.access(account);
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
      families: [...pack.familyNames.entries()]
        .map(([key, name]) => ({
          name,
          iconKey: pack.familyIcons.get(key) ?? null,
        }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      presets: pack.presets.map((p) => ({
        key: p.key,
        vendor: p.vendor,
        modelId: p.modelId,
        displayName: p.displayName,
        revision: p.revision,
        referenceUrl: p.referenceUrl,
        checkedAt: p.checkedAt,
        family: p.family ?? null,
        series: p.series,
        operations: p.capabilities.map((c) => c.operation),
      })),
      accountCatalogs,
    };
  }

  async refreshCatalog(request: RefreshCatalogRequest): Promise<GraphModelSnapshot> {
    const account = this.bindings.visibleAccount(request);
    const policy = this.bindings.getPolicy(account.provider, account.offeringId) ?? undefined;
    const routes = this.bindings.realRoutes(account);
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
      const matched = this.bindings
        .catalogRoutes(account)
        .find(
          (r) =>
            r.protocol === request.protocol &&
            r.bindingRevision === request.expectedBindingRevision,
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
        available(this.bindings.access(current));
        if ("protocol" in request) {
          const matched = this.bindings
            .catalogRoutes(current)
            .some(
              (r) =>
                r.protocol === request.protocol &&
                r.bindingRevision === request.expectedBindingRevision,
            );
          if (!matched) throw new AppError("stale-binding", "模型连接已变更，请重新选择");
        } else if ("expectedFamilyBindingRevision" in request) {
          const matched = this.bindings
            .realRoutes(current)
            .some(
              (r) =>
                r.protocolFamily === request.protocolFamily &&
                r.familyBindingRevision === request.expectedFamilyBindingRevision,
            );
          if (!matched) throw new AppError("stale-binding", "目录所属协议族或绑定已更新");
        }
        if (mode !== "vendor-full") {
          const liveReal = this.bindings.realRoutes(current);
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

      const endRefresh = this.siteReader.beginRefresh();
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
              const liveAccount = this.bindings.visibleAccount(request);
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
                    this.siteReader as CatalogReader<unknown, unknown>,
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

  catalogModelHints(account: Account): CatalogModelHint[] {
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
}
