import {
  modelEndpointDescriptor,
  parseHttpBaseUrl,
  protocolFamilyDescriptors,
  type CatalogDiscoveryMode,
  type EndpointProtocol,
  type ModelRoute,
} from "@astra-conductor/contract/common";
import { AppError } from "../errors.js";
import type { Account, CredentialEnvelope } from "../models.js";
import type { HttpPort } from "../ports.js";
import { openRouterCatalog, type RouterModel } from "../protocols/openrouter/catalog.js";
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
import { modelAuthorization, type ConnectionProviderSource } from "./model-routes.js";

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
  if (isPlainObject(row.model) && typeof row.model.modelId === "string" && row.model.modelId) {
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
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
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
export function createCatalogReader<TRow, TData>(
  protocol: CatalogProtocol<TRow, TData>,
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
    const home = protocol.page(null);
    const url = buildTargetUrl(effectiveRoot, home.relativePath, home.query);
    const deadline = AbortSignal.timeout(timeoutMs);
    const boundSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
    let response: Response;
    try {
      boundSignal.throwIfAborted();
      response = await http.fetch(url.href, {
        method: "GET",
        headers: { accept: "application/json" },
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
          ? "permission"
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
    const page = protocol.parsePage(raw);
    if (!page.entries || page.hasMore || page.entries.length > 10000) {
      return invalidCatalog();
    }
    const revision = crypto.randomUUID();
    const observedAt = new Date().toISOString();
    const readContext = (
      isPlainObject(page.data)
        ? { root: effectiveRoot, revision, observedAt, ...page.data }
        : { root: effectiveRoot, revision, observedAt }
    ) as CatalogModelReadContext<TData>;
    const seenIds = new Set<string>();
    const models: TRow[] = [];
    for (const entry of page.entries) {
      const parsed = protocol.parseModel(entry, readContext);
      const id = rowModelId(parsed);
      if (id !== undefined) {
        if (seenIds.has(id)) return invalidCatalog();
        seenIds.add(id);
      }
      models.push(parsed);
    }
    if (boundSignal.aborted) {
      throw new AppError("network", `读取目录已中止（${protocol.protocol}）`, true);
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
        const created = fetchSnapshot(http, effectiveRoot, timeoutMs, fetchSignal).finally(() => {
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

function containsCredential(value: unknown, secrets: CredentialEnvelope["secrets"]): boolean {
  const serialized = JSON.stringify(value);
  return Object.values(secrets).some(
    (secret) =>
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
    .filter((entry) => {
      const ops = entry.facts.operations;
      if (ops?.length && !ops.includes(descriptor.operation)) return false;
      return true;
    })
    .map(({ endpointTypes: _, ...entry }) => entry);
}

export function resolveCatalogDiscoveryMode(
  account: Account,
  routes: readonly ModelRoute[],
  source?: ConnectionProviderSource,
  policy?: ProviderOfferingModelPolicy,
): CatalogDiscoveryMode {
  const activePolicy = resolveDiscoveryPolicy(account, source, policy);
  if (activePolicy?.discoveryMode) return activePolicy.discoveryMode;
  if (activePolicy?.catalogMode === "none") return "manual-only";
  const hasCatalogRoute = routes.some((route) => {
    if (route.familyCatalog === "none") return false;
    const family = modelEndpointDescriptor(route.protocol).protocolFamily;
    return (
      protocolFamilyDescriptors[family].supportsCatalog ||
      Boolean(activePolicy?.discoverableProtocols?.includes(route.protocol))
    );
  });
  return hasCatalogRoute ? "protocol-native" : "manual-only";
}

export async function discoverVendorFullCatalog(
  http: HttpPort,
  envelope: CredentialEnvelope | null,
  signal?: AbortSignal,
  publicReader: CatalogReader<RouterModel, undefined> = createCatalogReader(openRouterCatalog),
): Promise<{
  revision: string;
  observedAt: string;
  stale: boolean;
  models: DiscoveredModel[];
}> {
  const snapshot = await publicReader.read(http, null, signal);
  const secrets = envelope?.secrets ?? {};
  const models = snapshot.models
    .map((row) => (snapshot.stale ? { ...row.model, metadataUnavailable: true } : row.model))
    .filter((m) => !containsCredential(m, secrets));
  return {
    revision: snapshot.revision,
    observedAt: snapshot.observedAt,
    stale: snapshot.stale || models.some((m) => m.metadataUnavailable),
    models,
  };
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
  publicReader?: CatalogReader<RouterModel, undefined>,
  registry: ProtocolRegistry = protocolRegistry,
): Promise<DiscoveredModel[]> {
  const activePolicy = resolveDiscoveryPolicy(account, source, policy);
  const descriptor = modelEndpointDescriptor(route.protocol);
  const family = descriptor.protocolFamily;
  const familyDescriptor = protocolFamilyDescriptors[family];
  if (
    route.familyCatalog === "none" ||
    (route.protocolFamily && !route.familyBindingRevision) ||
    activePolicy?.catalogMode === "none"
  ) {
    throw new AppError("capability-unavailable", "该协议族没有可用目录，请检查族配置或手工登记");
  }
  const canDiscover =
    familyDescriptor.supportsCatalog ||
    Boolean(activePolicy?.discoverableProtocols?.includes(route.protocol));
  if (!canDiscover) {
    throw new AppError("capability-unavailable", "该协议族使用手工模型登记");
  }

  if (activePolicy?.publicCatalogProvider) {
    const publicProtocol = registry.findCatalog(
      activePolicy.publicCatalogProvider as CatalogProtocolId,
    );
    if (publicProtocol && publicProtocol.protocol === "openrouter") {
      const reader = publicReader ?? createCatalogReader(openRouterCatalog);
      const snapshot = await reader.read(http, null, signal);
      const models = snapshot.models
        .map((row) => (snapshot.stale ? { ...row.model, metadataUnavailable: true } : row.model))
        .filter((m) => !containsCredential(m, envelope.secrets));
      return scope === "family"
        ? models
        : models.filter((m) =>
            m.endpointDeclarations?.some((d) => d.protocols.includes(route.protocol)),
          );
    }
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
            containsCredential: (value) => containsCredential(value, envelope.secrets),
          },
          [activePolicy.transformCatalogCandidates],
        );
      }
      if (scope === "family") return initialCandidates;
      return projectDiscoveredModels(initialCandidates, route.protocol);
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
