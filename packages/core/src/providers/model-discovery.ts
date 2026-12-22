import {
  modelEndpointDescriptor,
  parseHttpBaseUrl,
  protocolFamilyDescriptors,
  type CatalogDiscoveryMode,
  type EndpointProtocol,
  type ModelRoute,
  type ModelRouteSummary,
  type ModelCatalogSourceKind,
  type ProtocolFamily,
} from "@astra-conductor/contract/common";
import { toPublicError, AppError } from "../errors.js";
import type { Account, CredentialEnvelope } from "../models.js";
import type { HttpPort } from "../ports.js";
import { type RouterModel } from "../protocols/openrouter/catalog.js";
import { protocolRegistry, type ProtocolRegistry } from "../protocols/registry.js";
import { invalidCatalog, isPlainObject } from "../protocols/shared.js";
import type {
  CatalogModelReadContext,
  CatalogProtocol,
  CatalogProtocolId,
} from "../protocols/types.js";
import { getBuiltInModelPolicy } from "./catalog.js";
import {
  applyAsyncPolicyChain,
  applyPolicyChain,
  type DiscoveredModel,
  type ProviderOfferingModelPolicy,
} from "./model-policy.js";
import { readModelJson } from "./model-response.js";
import {
  resolveModelRoutes,
  modelAuthorization,
  type ConnectionProviderSource,
} from "./model-routes.js";

export type { DiscoveredModel };

export interface CatalogReadOptions {
  readonly maxAgeMs?: number;
  readonly allowStale?: boolean;
  readonly timeoutMs?: number;
}

export interface CatalogSnapshot<TRow = unknown, TData = undefined> {
  readonly revision: string;
  readonly observedAt: string;
  /** True when this snapshot is the last complete snapshot returned after a failed read. */
  readonly stale: boolean;
  readonly models: readonly TRow[];
  /** Page-level metadata (such as New API endpointDeclaration and endpointPaths). */
  readonly data: TData;
}

export interface CatalogReader<TRow = unknown, TData = undefined> {
  /** Reads a complete catalog. Pass null for a protocol with a fixed root. */
  read(
    http: HttpPort,
    root: string | null,
    signal?: AbortSignal,
    options?: CatalogReadOptions,
  ): Promise<CatalogSnapshot<TRow, TData>>;
  /** Keeps in-flight reads shared across a refresh window; invoke the returned function when done. */
  beginRefresh(): () => void;
}

function rowModelId(row: unknown): string | undefined {
  if (!isPlainObject(row)) return undefined;
  if (typeof row.modelId === "string" && row.modelId) return row.modelId;
  if (
    isPlainObject(row.model) &&
    typeof row.model.modelId === "string" &&
    row.model.modelId
  ) {
    return row.model.modelId;
  }
  return undefined;
}

function normalizeCatalogRoot(
  protocol: CatalogProtocol<unknown, unknown>,
  root: string | null,
): string {
  const candidate = protocol.root ?? root;
  if (!candidate) {
    throw new AppError("validation", `目录协议 ${protocol.protocol} 需要提供站点根地址`);
  }
  try {
    return parseHttpBaseUrl(candidate, "root");
  } catch {
    throw new AppError("validation", "目录站点地址无效");
  }
}

function waitWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(
      signal.reason instanceof Error
        ? signal.reason
        : new AppError("network", "读取目录已中止", true),
    );
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(
        signal.reason instanceof Error
          ? signal.reason
          : new AppError("network", "读取目录已中止", true),
      );
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      value => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      error => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

function buildTargetUrl(
  root: string,
  relativePath: string,
  query: Readonly<Record<string, string>>,
): URL {
  const url = new URL(root.replace(/\/+$/, "") + "/" + relativePath.replace(/^\/+/, ""));
  for (const [name, value] of Object.entries(query)) {
    url.searchParams.set(name, value);
  }
  return url;
}

/** Creates a typed, deduplicating, stale-capable anonymous reader for any CatalogProtocol. */
export function createCatalogReader<TRow, TData>(protocol: CatalogProtocol<TRow, TData>) {
  if (protocol.auth !== "anonymous")
    throw new AppError("validation", "账号目录不能使用公共缓存");
  return makeReader(protocol);
}

function makeReader<TRow, TData>(
  protocol: CatalogProtocol<TRow, TData>,
  headers: Record<string, string> = {},
): CatalogReader<TRow, TData> {
  const latest = new Map<string, CatalogSnapshot<TRow, TData>>();
  const pending = new Map<string, Promise<CatalogSnapshot<TRow, TData>>>();
  let readers = 0;

  async function fetchSnapshot(
    http: HttpPort,
    effectiveRoot: string,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<CatalogSnapshot<TRow, TData>> {
    const deadline = AbortSignal.timeout(timeoutMs);
    const boundSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
    const revision = crypto.randomUUID(),
      observedAt = new Date().toISOString();
    const seenIds = new Map<string, number>(),
      cursors = new Set<string>();
    const models: TRow[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 100; i++) {
      const home = protocol.page(cursor);
      const url = buildTargetUrl(effectiveRoot, home.relativePath, home.query);
      let response: Response;
      try {
        boundSignal.throwIfAborted();
        response = await http.fetch(url.href, {
          method: home.form ? "POST" : "GET",
          ...(home.form && { body: home.form.toString() }),
          headers: {
            accept: "application/json",
            ...(home.form && { "content-type": "application/x-www-form-urlencoded" }),
            ...headers,
          },
          credentials: "omit",
          redirect: "error",
          signal: boundSignal,
        });
      } catch {
        throw new AppError("network", `无法读取目录（${protocol.protocol}）`, true);
      }
      if (!response.ok) {
        await response.body?.cancel();
        const status = response.status;
        throw new AppError(
          status === 401 || status === 403
            ? protocol.auth === "account-key"
              ? "authentication"
              : "permission"
            : status === 429
              ? "rate-limit"
              : "upstream",
          `目录请求失败（HTTP ${status}）`,
          status === 429 || status >= 500,
        );
      }
      const raw = await readModelJson(response, protocol.maxBytes, invalidCatalog);
      if (boundSignal.aborted) {
        throw new AppError("network", `读取目录已中止（${protocol.protocol}）`, true);
      }
      const page = protocol.parsePage(raw, cursor);
      if (!page.entries || models.length + page.entries.length > 10000) {
        return invalidCatalog();
      }

      const readContext = (
        isPlainObject(page.data)
          ? { root: effectiveRoot, revision, observedAt, ...page.data }
          : { root: effectiveRoot, revision, observedAt }
      ) as CatalogModelReadContext<TData>;

      for (const entry of page.entries) {
        const parsed = protocol.parseModel(entry, readContext);
        const id = rowModelId(parsed);
        if (id !== undefined) {
          const index = seenIds.get(id);
          if (index !== undefined) {
            if (!protocol.mergeDuplicate) return invalidCatalog();
            models[index] = protocol.mergeDuplicate(models[index]!, parsed);
            continue;
          }
          seenIds.set(id, models.length);
        }
        models.push(parsed);
      }
      if (boundSignal.aborted) {
        throw new AppError("network", `读取目录已中止（${protocol.protocol}）`, true);
      }
      if (page.hasMore) {
        if (!page.cursor || !page.entries.length || cursors.has(page.cursor))
          return invalidCatalog();
        cursor = page.cursor;
        cursors.add(cursor);
        continue;
      }
      const snapshot: CatalogSnapshot<TRow, TData> = {
        revision,
        observedAt,
        stale: false,
        models,
        data: page.data,
      };
      latest.set(effectiveRoot, snapshot);
      return snapshot;
    }
    return invalidCatalog();
  }

  return {
    beginRefresh() {
      readers++;
      return () => {
        if (--readers === 0) pending.clear();
      };
    },
    async read(http, root, signal, options) {
      const effectiveRoot = normalizeCatalogRoot(
        protocol as CatalogProtocol<unknown, unknown>,
        root,
      );
      const previous = latest.get(effectiveRoot);
      if (
        options?.maxAgeMs !== undefined &&
        previous &&
        Date.now() - Date.parse(previous.observedAt) < options.maxAgeMs
      ) {
        signal?.throwIfAborted();
        return previous;
      }
      const timeoutMs = options?.timeoutMs ?? protocol.defaultTimeoutMs ?? 15_000;
      let task = pending.get(effectiveRoot);
      if (!task) {
        // When inside a refresh window, keep the shared read isolated from one caller's abort.
        const fetchSignal = readers > 0 ? undefined : signal;
        const created = fetchSnapshot(
          http,
          effectiveRoot,
          timeoutMs,
          fetchSignal,
        ).finally(() => {
          if (!readers && pending.get(effectiveRoot) === created) {
            pending.delete(effectiveRoot);
          }
        });
        // Prevent unhandled rejections if a waiter aborts before the shared fetch settles.
        void created.catch(() => {});
        pending.set(effectiveRoot, created);
        task = created;
      }
      try {
        const result = await waitWithSignal(task, signal);
        signal?.throwIfAborted();
        return result;
      } catch (error) {
        if (options?.allowStale === false || signal?.aborted || !previous) {
          throw error;
        }
        return { ...previous, stale: true };
      }
    },
  };
}

function containsCredential(
  value: unknown,
  secrets: CredentialEnvelope["secrets"],
): boolean {
  const serialized = JSON.stringify(value);
  return Object.values(secrets).some(
    secret =>
      typeof secret === "string" &&
      !!secret &&
      serialized.includes(JSON.stringify(secret).slice(1, -1)),
  );
}

function resolveDiscoveryPolicy(
  account: Account,
  source?: ConnectionProviderSource,
  policy?: ProviderOfferingModelPolicy,
): ProviderOfferingModelPolicy | undefined {
  if (policy) return policy;
  return (
    getBuiltInModelPolicy({
      providerId: account.provider,
      offeringId: account.offeringId,
      templateKind: source?.templateKind?.(account.provider),
    }) ?? undefined
  );
}

export function modelDirectoryUrl(
  account: Account,
  route: ModelRoute,
  policy?: ProviderOfferingModelPolicy,
  source?: ConnectionProviderSource,
  registry: ProtocolRegistry = protocolRegistry,
): URL {
  const activePolicy = resolveDiscoveryPolicy(account, source, policy);
  const family = modelEndpointDescriptor(route.protocol).protocolFamily;
  const home = registry.findFamilyCatalog(family)?.page(null);
  const catalogPath =
    home?.relativePath ?? protocolFamilyDescriptors[family].catalogPath ?? "models";
  const query = applyPolicyChain(
    { ...(home?.query ?? {}), ...(route.familyPolicy?.query ?? {}) },
    { account, route },
    [activePolicy?.transformCatalogQuery],
  );
  return buildTargetUrl(route.baseUrl, catalogPath, query);
}

export function projectDiscoveredModels(
  models: DiscoveredModel[],
  protocol: EndpointProtocol,
): DiscoveredModel[] {
  const descriptor = modelEndpointDescriptor(protocol);
  if (!protocolFamilyDescriptors[descriptor.protocolFamily].supportsCatalog) return [];
  return models
    .filter(entry => {
      const ops = entry.facts.operations;
      if (ops?.length && !ops.includes(descriptor.operation)) return false;
      return true;
    })
    .map(({ endpointTypes: _, ...entry }) => entry);
}

export function resolveCatalogDiscoveryMode(
  account: Account,
  routes: readonly ModelRouteSummary[],
  source?: ConnectionProviderSource,
  policy?: ProviderOfferingModelPolicy,
): CatalogDiscoveryMode {
  const activePolicy = resolveDiscoveryPolicy(account, source, policy);
  const spec = activePolicy?.discovery;
  if (spec?.kind === "static") return "static";
  if (spec?.kind === "manual-only") return "manual-only";
  if (spec?.kind === "relay")
    return spec.siteKeyCatalog ? "vendor-full" : "vendor-filtered";
  if (activePolicy?.catalogMode === "none") return "manual-only";
  const hasCatalogRoute = routes.some(route => {
    if (route.familyCatalog === "none") return false;
    const family = modelEndpointDescriptor(route.protocol).protocolFamily;
    if (spec?.skipCatalogFamilies?.includes(family)) return false;
    return (
      protocolFamilyDescriptors[family].supportsCatalog ||
      Boolean(activePolicy?.discoverableProtocols?.includes(route.protocol))
    );
  });
  return hasCatalogRoute ? "protocol-native" : "manual-only";
}

export class CatalogReaderPool {
  private readonly readers = new Map<
    CatalogProtocolId,
    CatalogReader<unknown, unknown>
  >();
  constructor(readonly registry: ProtocolRegistry = protocolRegistry) {}
  get(id: "openrouter"): CatalogReader<RouterModel>;
  get(
    id: "new-api",
  ): CatalogReader<
    import("../protocols/new-api/catalog.js").NewApiCatalogModel,
    import("../protocols/new-api/catalog.js").NewApiSiteCatalogData
  >;
  get(id: string): CatalogReader<unknown, unknown>;
  get(id: string) {
    let reader = this.readers.get(id);
    if (!reader) {
      reader = createCatalogReader(this.registry.resolve("catalog", id));
      this.readers.set(id, reader);
    }
    return reader;
  }
}

export interface SourceRefreshBatch {
  source: ModelCatalogSourceKind;
  bindingRevision: string | null;
  fetchedAt: string;
  catalogRevision: string;
  incomplete?: boolean;
  entries: DiscoveredModel[];
}

export function catalogRoutesForRefresh(
  routes: readonly ModelRouteSummary[],
  policy?: ProviderOfferingModelPolicy,
  target?: ModelCatalogSourceKind,
  registry = protocolRegistry,
) {
  const selected = new Map<ProtocolFamily, ModelRouteSummary>();
  const spec = policy?.discovery;
  if (spec?.kind === "manual-only" || policy?.catalogMode === "none") return selected;
  for (const route of routes) {
    const family =
      route.protocolFamily ?? modelEndpointDescriptor(route.protocol).protocolFamily;
    if (!route.familyBindingRevision || spec?.skipCatalogFamilies?.includes(family))
      continue;
    if (!spec?.siteKeyCatalog) {
      if (route.familyCatalog === "none" || !registry.findFamilyCatalog(family)) continue;
      if (
        target &&
        target !== family &&
        (!spec?.publicCatalog ||
          registry.resolve("catalog", spec.publicCatalog).source !== target)
      )
        continue;
    }
    if (!selected.has(family)) selected.set(family, route);
    if (spec?.siteKeyCatalog) break;
  }
  return selected;
}

export function resolveExpectedCatalogSources(
  account: Account,
  routes: readonly ModelRouteSummary[],
  policy?: ProviderOfferingModelPolicy,
  registry = protocolRegistry,
): ModelCatalogSourceKind[] {
  const active = resolveDiscoveryPolicy(account, undefined, policy);
  const spec = active?.discovery;
  const sources: ModelCatalogSourceKind[] = [];
  if (spec?.kind === "static") return ["static"];
  if (spec?.kind === "manual-only" || active?.catalogMode === "none") return sources;
  if (spec?.publicCatalog)
    sources.push(registry.resolve("catalog", spec.publicCatalog).source);
  if (spec?.siteKeyCatalog)
    sources.push(registry.resolve("catalog", spec.siteKeyCatalog).source);
  else
    sources.push(...catalogRoutesForRefresh(routes, active, undefined, registry).keys());
  return sources;
}

/** Public data can enrich a member, never create one. */
function publicBatch(
  pub: CatalogProtocol,
  metadata: CatalogSnapshot<unknown, unknown>,
  ids: ReadonlySet<string>,
  envelope: CredentialEnvelope,
): SourceRefreshBatch {
  if (!pub.toModel) throw new AppError("validation", "公共目录缺少模型映射");
  const entries: DiscoveredModel[] = [];
  for (const row of metadata.models) {
    const model = pub.toModel(row);
    if (ids.has(model.modelId) && !containsCredential(model, envelope.secrets))
      entries.push({ ...model, source: pub.source });
  }
  return {
    source: pub.source,
    bindingRevision: null,
    fetchedAt: metadata.observedAt,
    catalogRevision: metadata.revision,
    incomplete: metadata.stale,
    entries,
  };
}

async function readSiteMetadata(
  http: HttpPort,
  pub: CatalogProtocol,
  reader: CatalogReader<unknown, unknown>,
  root: string | undefined,
  ids: ReadonlySet<string>,
  envelope: CredentialEnvelope,
  signal?: AbortSignal,
) {
  const metadata = await reader
    .read(http, pub.root ?? root ?? null, signal, { allowStale: true })
    .catch(() => undefined);
  signal?.throwIfAborted();
  return metadata && publicBatch(pub, metadata, ids, envelope);
}

async function siteBatches(
  http: HttpPort,
  account: Account,
  envelope: CredentialEnvelope,
  route: ModelRoute,
  policy: ProviderOfferingModelPolicy,
  readers: CatalogReaderPool,
  signal?: AbortSignal,
  source?: ConnectionProviderSource,
) {
  const spec = policy.discovery;
  if (!spec?.siteKeyCatalog || !spec.publicCatalog)
    throw new AppError("validation", "站点目录策略不完整");
  const key = readers.registry.resolve("catalog", spec.siteKeyCatalog) as CatalogProtocol<
    DiscoveredModel,
    undefined
  >;
  if (
    key.auth !== "account-key" ||
    key.scope !== "provider-site" ||
    (key.root !== undefined && key.root !== route.baseUrl)
  )
    throw new AppError("stale-binding", "站点目录与授权地址不匹配");
  const headers = modelAuthorization(
    account,
    envelope,
    route,
    undefined,
    "models",
    source,
    policy,
  );
  const pub = readers.registry.resolve("catalog", spec.publicCatalog);
  const [members, metadata] = await Promise.all([
    makeReader(key, headers).read(http, route.baseUrl, signal, { allowStale: false }),
    readers
      .get(pub.protocol)
      .read(http, route.baseUrl, signal, { allowStale: true })
      .catch(() => undefined),
  ]);
  signal?.throwIfAborted();
  const ids = new Set(members.models.map(m => m.modelId));
  if (members.models.some(m => containsCredential(m, envelope.secrets)))
    return invalidCatalog();
  const incomplete = !metadata || metadata.stale;
  const batches: SourceRefreshBatch[] = [
    {
      source: key.source,
      bindingRevision: route.familyBindingRevision ?? null,
      fetchedAt: members.observedAt,
      catalogRevision: members.revision,
      incomplete,
      entries: members.models.map(m => ({
        ...m,
        source: key.source,
        metadataUnavailable: incomplete,
      })),
    },
  ];
  if (metadata) batches.push(publicBatch(pub, metadata, ids, envelope));
  return batches;
}

export async function discoverAccountCatalog(
  http: HttpPort,
  account: Account,
  routes: readonly ModelRouteSummary[],
  policy: ProviderOfferingModelPolicy | undefined,
  readers: CatalogReaderPool,
  withCredential: <T>(fn: (envelope: CredentialEnvelope) => Promise<T>) => Promise<T>,
  signal?: AbortSignal,
  source?: ConnectionProviderSource,
  target?: ModelCatalogSourceKind,
) {
  const active = resolveDiscoveryPolicy(account, source, policy);
  const spec = active?.discovery;
  if (spec?.kind === "static") {
    return await withCredential(async envelope => {
      const full = resolveModelRoutes(account, envelope, source, active);
      if (!full.length) {
        throw new AppError("capability-unavailable", "该接入点未配置有效协议路由");
      }
      for (const route of full) {
        active?.validateActiveRoute?.(route);
      }
      const staticModels = spec.staticModels;
      if (!staticModels || !staticModels.length) {
        throw new AppError("validation", "套餐静态模型清单缺失或为空");
      }
      const allowedProtocols = new Set(full.map(r => r.protocol));
      const entries = staticModels
        .filter(model => {
          if (containsCredential(model, envelope.secrets)) return false;
          if (!model.endpointDeclarations?.length) return true;
          return model.endpointDeclarations.some(decl =>
            decl.protocols.some(p => allowedProtocols.has(p)),
          );
        })
        .map(model => ({
          ...model,
          source: "static" as const,
          ...(model.endpointDeclarations?.length
            ? {
                endpointDeclarations: model.endpointDeclarations
                  .map(decl => ({
                    ...decl,
                    protocols: decl.protocols.filter(p => allowedProtocols.has(p)),
                  }))
                  .filter(decl => decl.protocols.length > 0),
              }
            : {}),
        }));
      const bindingRevision =
        [
          ...new Set(
            full.map(r => r.familyBindingRevision).filter((v): v is string => Boolean(v)),
          ),
        ]
          .sort()
          .join(":") || null;
      return {
        batches: [
          {
            source: "static" as const,
            bindingRevision,
            fetchedAt: new Date().toISOString(),
            catalogRevision: crypto.randomUUID(),
            incomplete: false,
            entries,
          },
        ],
        sourceErrors: {},
      };
    });
  }
  const selected = catalogRoutesForRefresh(routes, active, target, readers.registry);
  if (!selected.size)
    throw new AppError("capability-unavailable", "该接入点未配置支持目录拉取的协议族");
  const publicReader = spec?.publicCatalog ? readers.get(spec.publicCatalog) : undefined;
  const pub = spec?.publicCatalog
    ? readers.registry.resolve("catalog", spec.publicCatalog)
    : undefined;
  const end = publicReader?.beginRefresh();
  try {
    return await withCredential(async envelope => {
      const full = resolveModelRoutes(account, envelope, source, active);
      const batches: SourceRefreshBatch[] = [];
      const sourceErrors: Partial<
        Record<ModelCatalogSourceKind, ReturnType<typeof toPublicError>>
      > = {};
      const results = await Promise.all(
        [...selected].map(async ([family, summary]) => {
          const origin = spec?.siteKeyCatalog
            ? readers.registry.resolve("catalog", spec.siteKeyCatalog).source
            : family;
          try {
            const route = full.find(
              r =>
                r.protocol === summary.protocol &&
                r.familyBindingRevision === summary.familyBindingRevision,
            );
            if (!route) throw new AppError("stale-binding", "协议族连接已变化");
            if (spec?.siteKeyCatalog && active)
              return await siteBatches(
                http,
                account,
                envelope,
                route,
                active,
                readers,
                signal,
                source,
              );
            const entries = await discoverRouteModels(
              http,
              account,
              envelope,
              route,
              signal,
              source,
              "family",
              active,
              publicReader,
              readers,
              readers.registry,
            );
            return [
              {
                source: family,
                bindingRevision: summary.familyBindingRevision ?? null,
                fetchedAt: new Date().toISOString(),
                catalogRevision: crypto.randomUUID(),
                incomplete: entries.some(e => e.metadataUnavailable),
                entries,
              },
            ];
          } catch (error) {
            sourceErrors[origin] = toPublicError(error);
            return [];
          }
        }),
      );
      signal?.throwIfAborted();
      for (const result of results) batches.push(...result);
      // Protocols with vendor-specific overlays enrich each family in transformCatalogCandidates.
      if (
        batches.length &&
        pub?.toModel &&
        publicReader &&
        !spec?.siteKeyCatalog &&
        !active?.transformCatalogCandidates
      ) {
        const ids = new Set(batches.flatMap(b => b.entries.map(e => e.modelId)));
        const metadata = await readSiteMetadata(
          http,
          pub,
          publicReader,
          source?.newApiSite?.(account.provider, account.offeringId),
          ids,
          envelope,
          signal,
        );
        if (!metadata || metadata.incomplete)
          for (const batch of batches) {
            batch.incomplete = true;
            for (const model of batch.entries) model.metadataUnavailable = true;
          }
        if (metadata) batches.push(metadata);
      }
      return { batches, sourceErrors };
    });
  } finally {
    end?.();
  }
}

/** A partial page sequence never becomes a successful catalog. */
export async function discoverRouteModels(
  http: HttpPort,
  account: Account,
  envelope: CredentialEnvelope,
  route: ModelRoute,
  signal?: AbortSignal,
  source?: ConnectionProviderSource,
  scope: "route" | "family" = "route",
  policy?: ProviderOfferingModelPolicy,
  siteReader?: CatalogReader<unknown, unknown>,
  readers?: CatalogReaderPool,
  registry: ProtocolRegistry = protocolRegistry,
): Promise<DiscoveredModel[]> {
  const activePolicy = resolveDiscoveryPolicy(account, source, policy);
  activePolicy?.validateActiveRoute?.(route);
  if (activePolicy?.discovery?.kind === "static") {
    const staticModels = activePolicy.discovery.staticModels;
    if (!staticModels || !staticModels.length) {
      throw new AppError("validation", "套餐静态模型清单缺失或为空");
    }
    return staticModels
      .filter(model => {
        if (containsCredential(model, envelope.secrets)) return false;
        if (!model.endpointDeclarations?.length) return true;
        return model.endpointDeclarations.some(decl =>
          decl.protocols.includes(route.protocol),
        );
      })
      .map(model => ({
        ...model,
        source: "static" as const,
      }));
  }
  const descriptor = modelEndpointDescriptor(route.protocol);
  const family = descriptor.protocolFamily;
  const familyDescriptor = protocolFamilyDescriptors[family];
  if (activePolicy?.discovery?.skipCatalogFamilies?.includes(family)) return [];
  if (
    route.familyCatalog === "none" ||
    (route.protocolFamily && !route.familyBindingRevision) ||
    activePolicy?.catalogMode === "none"
  ) {
    throw new AppError(
      "capability-unavailable",
      "该协议族没有可用目录，请检查族配置或手工登记",
    );
  }
  const canDiscover =
    familyDescriptor.supportsCatalog ||
    Boolean(activePolicy?.discoverableProtocols?.includes(route.protocol));
  if (!canDiscover) {
    throw new AppError("capability-unavailable", "该协议族使用手工模型登记");
  }

  if (activePolicy?.discovery?.siteKeyCatalog) {
    const pool = readers ?? new CatalogReaderPool(registry);
    const [keys, metadata] = await siteBatches(
      http,
      account,
      envelope,
      route,
      activePolicy,
      pool,
      signal,
      source,
    );
    const rows = new Map(metadata?.entries.map(m => [m.modelId, m]));
    const models = keys.entries.map(k => ({
      ...(rows.get(k.modelId) ?? k),
      metadataUnavailable: k.metadataUnavailable,
    }));
    return scope === "family"
      ? models
      : models.filter(m =>
          m.endpointDeclarations?.some(d => d.protocols.includes(route.protocol)),
        );
  }

  const catalog = registry.findFamilyCatalog(family);
  if (!catalog) {
    throw new AppError("capability-unavailable", "该协议族没有已登记的目录协议");
  }

  const headers = modelAuthorization(
    account,
    envelope,
    route,
    undefined,
    "models",
    source,
    activePolicy,
  );
  const baseUrl = modelDirectoryUrl(account, route, activePolicy, source, registry);
  const deadline = AbortSignal.timeout(45_000);
  const boundSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const cursors = new Set<string>();
  const models = new Map<string, DiscoveredModel>();
  const rawEntriesByModelId = new Map<string, unknown[]>();
  const siteBaseUrl = source?.newApiSite?.(account.provider, account.offeringId);
  const revision = crypto.randomUUID();
  let cursor: string | null = null;

  for (let page = 0; page < 100; page++) {
    const url = new URL(baseUrl.href);
    if (cursor !== null) {
      for (const [name, value] of Object.entries(catalog.page(cursor).query)) {
        url.searchParams.set(name, value);
      }
    }
    let response: Response;
    try {
      boundSignal.throwIfAborted();
      response = await http.fetch(url, {
        headers,
        credentials: "omit",
        redirect: "error",
        signal: boundSignal,
      });
    } catch {
      throw new AppError("network", "无法读取供应商模型列表", true);
    }
    if (!response.ok) {
      await response.body?.cancel();
      const status = response.status;
      throw new AppError(
        status === 401 || status === 403
          ? "authentication"
          : status === 429
            ? "rate-limit"
            : "upstream",
        `供应商模型列表请求失败（HTTP ${status}）`,
        status === 429 || status >= 500,
      );
    }

    const raw = await readModelJson(response, catalog.maxBytes, invalidCatalog);
    const initialPage = catalog.parsePage(raw);
    const parsedPage = applyPolicyChain(initialPage, { account, route, raw }, [
      activePolicy?.transformCatalogPage,
    ]);
    if (!parsedPage.entries || parsedPage.entries.length > 10000) {
      return invalidCatalog();
    }

    const readContext = {
      root: route.baseUrl,
      revision,
      observedAt: new Date().toISOString(),
    };
    for (const entry of parsedPage.entries) {
      const model = catalog.parseModel(entry, readContext);
      // Do not let a misbehaving upstream reflect credential material into model metadata.
      if (containsCredential(model, envelope.secrets)) return invalidCatalog();
      const existing = models.get(model.modelId);
      if (existing && JSON.stringify(existing) !== JSON.stringify(model)) {
        return invalidCatalog();
      }
      models.set(model.modelId, model);
      const rawList = rawEntriesByModelId.get(model.modelId) ?? [];
      rawList.push(entry);
      rawEntriesByModelId.set(model.modelId, rawList);
      if (models.size > 10000) return invalidCatalog();
    }

    if (!parsedPage.hasMore) {
      const initialCandidates = [...models.values()];
      if (activePolicy?.transformCatalogCandidates) {
        return applyAsyncPolicyChain(
          initialCandidates,
          {
            http,
            account,
            route,
            scope,
            siteBaseUrl,
            siteReader,
            signal: boundSignal,
            rawEntriesByModelId,
            containsCredential: value => containsCredential(value, envelope.secrets),
          },
          [activePolicy.transformCatalogCandidates],
        );
      }
      // Account refresh merges site observations as an independent batch. A direct
      // route read needs the same operation facts before it can filter by endpoint.
      if (scope === "family") return initialCandidates;
      const publicId = activePolicy?.discovery?.publicCatalog;
      if (!publicId) return projectDiscoveredModels(initialCandidates, route.protocol);
      const pub = registry.resolve("catalog", publicId);
      const reader =
        siteReader ?? (readers ?? new CatalogReaderPool(registry)).get(publicId);
      const metadata = await readSiteMetadata(
        http,
        pub,
        reader,
        siteBaseUrl,
        new Set(models.keys()),
        envelope,
        boundSignal,
      );
      const rows = new Map(metadata?.entries.map(row => [row.modelId, row]));
      return projectDiscoveredModels(
        initialCandidates.map(candidate => {
          const row = rows.get(candidate.modelId);
          return {
            ...candidate,
            ...(row && {
              displayName: row.displayName,
              facts: { ...candidate.facts, ...row.facts },
            }),
            metadataUnavailable: !metadata || !!metadata.incomplete,
          };
        }),
        route.protocol,
      );
    }

    const nextCursor = parsedPage.cursor;
    if (!nextCursor || !parsedPage.entries.length || cursors.has(nextCursor)) {
      return invalidCatalog();
    }
    cursors.add(nextCursor);
    cursor = nextCursor;
  }
  return invalidCatalog();
}
