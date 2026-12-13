import {
  modelEndpointDescriptor,
  protocolFamilyDescriptors,
  type EndpointDeclarationState,
  type EndpointProtocol,
} from "@astra-conductor/contract/common";
import { AppError } from "../../errors.js";
import type { DiscoveredModel, ProviderOfferingModelPolicy } from "../model-policy.js";
import {
  newApiContractKey,
  newApiDiscoverableProtocols,
  newApiEndpointDeclarations,
  newApiModelEndpointTypes,
  newApiSiteRoot,
  readNewApiCatalog,
  type NewApiCatalogModel,
  type NewApiEndpointPath,
  type SiteSnapshot,
} from "./model-catalog.js";

const maxModelPrices = 64;
const noEndpointPaths: ReadonlyMap<string, NewApiEndpointPath> = new Map();

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * 把族目录模型投影到一个本地端点。模型不因投影失败被丢弃：声明没有关联本端点的条目
 * 以 routeSupport "unsupported" 标出，是否作为该端点的条目由调用方决定。
 */
export function projectNewApiFamilyModels(
  models: DiscoveredModel[],
  protocol: EndpointProtocol,
): DiscoveredModel[] {
  const descriptor = modelEndpointDescriptor(protocol);
  return models.flatMap((model) => {
    const { endpointTypes, endpointDeclarations, ...entry } = model;
    if (endpointTypes === undefined && endpointDeclarations === undefined)
      return descriptor.canDiscover ? [entry] : [{ ...entry, routeSupport: "unsupported" }];
    // 写入声明字段之前缓存的目录只有协议键：按键补出声明，地址未知。
    const declarations =
      endpointDeclarations ??
      newApiEndpointDeclarations(endpointTypes ?? [], noEndpointPaths, {
        source: "key-catalog",
        protocolFamily: null,
        familyBindingRevision: null,
      });
    const declared = declarations.length > 0;
    const supported = declared
      ? declarations.some((item) => item.protocols.includes(protocol))
      : descriptor.chatExecutable;
    return [
      {
        ...entry,
        endpointDeclarations: declarations,
        routeSupport: !supported
          ? ("unsupported" as const)
          : declared
            ? ("confirmed" as const)
            : ("unconfirmed" as const),
        ...(declared &&
          supported && { facts: { operations: [descriptor.operation], ...entry.facts } }),
      },
    ];
  });
}

export const newApiModelPolicy: ProviderOfferingModelPolicy = {
  offeringId: "new-api",
  discoveryMode: "vendor-filtered",
  discoverableProtocols: newApiDiscoverableProtocols,

  transformCatalogPage(page, { route, raw }) {
    const data = record(raw);
    if (data.success === false || data.error != null) {
      return { ...page, entries: null };
    }
    if (!page.entries) return page;
    const kindField = route.protocol === "anthropic-messages" ? "type" : "object";
    for (const entry of page.entries) {
      const kind = record(entry)[kindField];
      if (kind !== undefined && kind !== "model") {
        return { ...page, entries: null };
      }
    }
    return page;
  },

  async transformCatalogCandidates(candidates, ctx) {
    const keyEndpoints = new Map<string, string[]>();
    for (const [modelId, rawEntries] of ctx.rawEntriesByModelId) {
      for (const rawEntry of rawEntries) {
        const endpoints = newApiModelEndpointTypes(rawEntry);
        if (!endpoints?.length) continue;
        const previous = keyEndpoints.get(modelId);
        if (previous && JSON.stringify(previous) !== JSON.stringify(endpoints)) {
          throw new AppError("upstream", "模型列表格式无效，原目录已保留");
        }
        keyEndpoints.set(modelId, endpoints);
      }
    }

    const advertised = new Map<string, NewApiCatalogModel>();
    const modelIds = new Set(candidates.map((item) => item.modelId));
    // A different origin or tenant prefix may have different group prices and capabilities.
    // Its site catalog remains browseable independently, without enriching this relay.
    const siteRoot =
      ctx.siteBaseUrl && candidates.length > 0 ? newApiSiteRoot(ctx.siteBaseUrl) : undefined;
    let stamp: { revision: string; observedAt: string } | undefined;
    let metadataUnavailable = false;
    let paths: ReadonlyMap<string, NewApiEndpointPath> = noEndpointPaths;
    let declarationState: EndpointDeclarationState = "not-returned";
    const protocolFamily = modelEndpointDescriptor(ctx.route.protocol).protocolFamily;
    const expectedFamilyRoot = siteRoot
      ? siteRoot + protocolFamilyDescriptors[protocolFamily].nativeVersionPath
      : undefined;
    if (
      ctx.siteBaseUrl &&
      siteRoot &&
      (ctx.route.baseUrl === expectedFamilyRoot || ctx.route.baseUrl === siteRoot + "/v1")
    ) {
      try {
        const snapshot = (await ctx.siteCache?.read(ctx.http, siteRoot)) as
          | SiteSnapshot
          | undefined;
        if (snapshot) {
          stamp = { revision: snapshot.revision, observedAt: snapshot.observedAt };
          metadataUnavailable = snapshot.stale;
        }
        const site =
          snapshot?.catalog ??
          (await readNewApiCatalog(
            ctx.http,
            ctx.siteBaseUrl,
            AbortSignal.any([ctx.signal, AbortSignal.timeout(4_000)]),
          ));
        for (const row of site.models) {
          if (modelIds.has(row.modelId) && !ctx.containsCredential(row)) {
            advertised.set(row.modelId, row);
          }
        }
        // The path table is shared by every model, so it passes the same reflection check.
        if (!ctx.containsCredential([...site.endpointPaths])) {
          paths = site.endpointPaths;
          declarationState = site.endpointDeclaration;
        }
      } catch {
        metadataUnavailable = true;
        // Private/disabled pricing is common. The key's successful listing is authoritative.
      }
    }

    if (ctx.signal.aborted) {
      throw new AppError("network", "读取供应商模型列表已中止", true);
    }

    const familyBindingRevision = ctx.route.familyBindingRevision ?? null;
    const enriched: DiscoveredModel[] = candidates.map((model) => {
      const row = advertised.get(model.modelId);
      // Key evidence decides membership; the site row only fills in what the key did not declare.
      const declared = keyEndpoints.get(model.modelId);
      const endpoints = declared ?? row?.endpointTypes;
      const groupQuotes = row?.prices ?? [];
      const mergedFacts = {
        ...model.facts,
        ...row?.facts,
      };
      return {
        ...model,
        ...(ctx.scope === "family" && metadataUnavailable && { metadataUnavailable }),
        ...(row &&
          stamp && {
            keyFacts: model.facts,
            publicMetadata: {
              ...stamp,
              kind: "site-catalog" as const,
              facts: row.facts,
              displayName: row.displayName,
            },
          }),
        ...(row && {
          sourceExtras: {
            ...model.sourceExtras,
            "site-catalog": {
              endpointTypes: row.endpointTypes,
              billing: row.billing,
            },
          },
        }),
        endpointTypes: endpoints ?? [],
        endpointDeclarations: declared
          ? newApiEndpointDeclarations(declared, paths, {
              source: "key-catalog",
              protocolFamily,
              familyBindingRevision,
              siteRoot,
              modelHint: {
                modelId: model.modelId,
                outputModalities: mergedFacts.outputModalities ?? undefined,
              },
            })
          : (row?.endpointDeclarations ?? []),
        endpointDeclarationState: declarationState,
        displayName:
          model.displayName === model.modelId && row ? row.displayName : model.displayName,
        // Site catalog has higher priority than protocol key catalog for overlapping facts.
        facts: mergedFacts,
        // A large public price table remains available in the site catalog. Never truncate
        // it to a misleading subset of groups or discard prices supplied by the active key.
        prices:
          groupQuotes.length + model.prices.length <= maxModelPrices
            ? [...groupQuotes, ...model.prices]
            : model.prices,
      };
    });

    return ctx.scope === "family"
      ? enriched
      : projectNewApiFamilyModels(enriched, ctx.route.protocol);
  },

  transformRequestPlan(plan, { protocol, route, catalogModels }) {
    let next =
      protocol === "openai-chat"
        ? { ...plan, outputLimitField: route.chatOutputLimitField ?? "max_completion_tokens" }
        : plan;

    if (!catalogModels?.length) return next;

    const requiredEndpoint = newApiContractKey(protocol);
    const eligible = catalogModels.filter(
      (entry) =>
        !entry.endpointTypes?.length ||
        !requiredEndpoint ||
        entry.endpointTypes.includes(requiredEndpoint),
    );
    if (!eligible.length) return next;

    const exact = eligible.find((entry) => entry.modelId === next.upstreamModelId);
    if (exact) {
      const mapped = exact.upstreamModelId ?? exact.modelId;
      return mapped !== next.upstreamModelId ? { ...next, upstreamModelId: mapped } : next;
    }

    const suffix = "/" + next.upstreamModelId;
    const suffixMatches = eligible.filter((entry) => entry.modelId.endsWith(suffix));
    if (suffixMatches.length === 1) {
      const matched = suffixMatches[0]!;
      return { ...next, upstreamModelId: matched.upstreamModelId ?? matched.modelId };
    }

    return next;
  },
};
