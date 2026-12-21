import {
  modelEndpointDescriptor,
  type AggregatedFieldConflict,
  type AggregatedModelFamilyVariant,
  type AggregatedModelFields,
  type AggregatedModelSource,
  type EndpointDeclarationState,
  type EndpointProtocol,
  type EndpointSupportItem,
  type JsonValue,
  type ModelCatalogSourceKind,
  type ModelEndpointSupport,
  type ModelFacts,
  type ModelParameters,
  type ModelPrice,
  type ModelType,
  type ProtocolFamily,
  type RateCard,
  type UpstreamEndpointDeclaration,
} from "@astra-conductor/contract/graph-agent";
import {
  protocolRegistry,
  type SourceRefreshBatch,
} from "@astra-conductor/core/internal";
import type {
  StoredAccountCatalog,
  StoredCatalogModel,
  StoredCatalogSource,
  StoredModelObservation,
} from "./repository.js";
import { resolveCatalogModelType } from "./type-evidence.js";
import { priceKey } from "./resolution.js";

const priority: Partial<Record<ModelCatalogSourceKind, number>> = {
  static: 0,
  gemini: 1,
  anthropic: 2,
  openai: 3,
};

const unique = <T>(values: T[]) => [...new Set(values)];
type Facts = Partial<ModelFacts>;

export function provided<T>(value: T | null | undefined): value is T {
  return value !== null && value !== undefined;
}

export function sourcePriority(source: ModelCatalogSourceKind): number {
  if (protocolRegistry.catalogMetadata(source)?.auth === "anonymous") return 0;
  return priority[source] ?? 4;
}

export function mergeFields(rows: { source: ModelCatalogSourceKind; facts: Facts }[]) {
  const summaryFields: AggregatedModelFields = {};
  const fieldConflicts: AggregatedFieldConflict[] = [];
  const facts: Facts = {};
  const fieldSources: Partial<Record<keyof ModelFacts, ModelCatalogSourceKind>> = {};
  const fieldDiffs: NonNullable<StoredCatalogModel["fieldDiffs"]> = {};

  const ordered = [...rows].sort(
    (a, b) =>
      sourcePriority(a.source) - sourcePriority(b.source) ||
      a.source.localeCompare(b.source),
  );
  for (const field of unique(
    rows.flatMap(row => Object.keys(row.facts)),
  ) as (keyof ModelFacts)[]) {
    const values = ordered.flatMap(({ source, facts: sourceFacts }) => {
      const value = sourceFacts[field];
      return provided(value) ? [{ source, value }] : [];
    });
    if (!values.length) continue;
    const winner = values[0]!;
    Object.assign(summaryFields, { [field]: winner });
    Object.assign(facts, { [field]: winner.value });
    fieldSources[field] = winner.source;

    if (unique(values.map(v => JSON.stringify(v.value))).length > 1) {
      fieldConflicts.push({ field, values } as AggregatedFieldConflict);
      const diffs: Partial<Record<ModelCatalogSourceKind, ModelFacts[typeof field]>> = {};
      for (const entry of values.slice(1)) {
        if (JSON.stringify(entry.value) !== JSON.stringify(winner.value)) {
          diffs[entry.source] = entry.value;
        }
      }
      if (Object.keys(diffs).length > 0) {
        Object.assign(fieldDiffs, { [field]: diffs });
      }
    }
  }
  return {
    facts,
    fieldSources,
    fieldDiffs: Object.keys(fieldDiffs).length ? fieldDiffs : undefined,
    summaryFields,
    fieldConflicts,
  };
}

export type { SourceRefreshBatch };
function dedupeDeclarations(
  list: UpstreamEndpointDeclaration[],
): UpstreamEndpointDeclaration[] {
  return [...new Map(list.map(d => [JSON.stringify(d), d])).values()];
}

function pickDisplayName(
  modelId: string,
  observedBy: StoredCatalogModel["observedBy"],
): string {
  const ordered = (
    Object.entries(observedBy) as [ModelCatalogSourceKind, StoredModelObservation][]
  ).sort(([a], [b]) => sourcePriority(a) - sourcePriority(b));
  for (const [, obs] of ordered) {
    if (obs.displayName && obs.displayName.trim() && obs.displayName !== modelId) {
      return obs.displayName;
    }
  }
  return modelId;
}

/** Recompute protocol-agnostic common StoredCatalogModel fields from its observedBy map. */
export function compileStoredModel(
  modelId: string,
  observedBy: StoredCatalogModel["observedBy"],
  sourceExtras?: StoredCatalogModel["sourceExtras"],
): StoredCatalogModel {
  const obsEntries = (
    Object.entries(observedBy) as [ModelCatalogSourceKind, StoredModelObservation][]
  ).sort(([a], [b]) => sourcePriority(a) - sourcePriority(b));

  const fieldInput = obsEntries
    .filter(([, obs]) => obs.facts && Object.keys(obs.facts).length > 0)
    .map(([source, obs]) => ({ source, facts: obs.facts! }));
  const merged = mergeFields(fieldInput);
  const { modelType, catalogAnomaly } = resolveCatalogModelType(observedBy);

  const declarations = dedupeDeclarations(
    obsEntries.flatMap(([, obs]) => obs.endpointDeclarations ?? []),
  );
  const declarationState: EndpointDeclarationState = obsEntries.some(
    ([, obs]) => obs.endpointDeclarationState === "returned",
  )
    ? "returned"
    : "not-returned";

  const priceMap = new Map<string, ModelPrice>();
  for (const [, obs] of obsEntries) {
    for (const p of obs.prices ?? []) {
      const k = priceKey(p);
      if (!priceMap.has(k)) priceMap.set(k, p);
    }
  }
  const rateCard = obsEntries.find(([, obs]) => obs.catalogRateCard)?.[1].catalogRateCard;
  const parameters: Partial<ModelParameters> = {};
  for (const [, obs] of [...obsEntries].reverse()) {
    if (obs.catalogParameters) Object.assign(parameters, obs.catalogParameters);
  }

  return {
    modelId,
    displayName: pickDisplayName(modelId, observedBy),
    observedBy,
    modelType,
    ...(catalogAnomaly ? { catalogAnomaly } : {}),
    facts: merged.facts,
    ...(Object.keys(merged.fieldSources).length
      ? { fieldSources: merged.fieldSources }
      : {}),
    ...(merged.fieldDiffs ? { fieldDiffs: merged.fieldDiffs } : {}),
    ...(declarations.length ? { endpointDeclarations: declarations } : {}),
    endpointDeclarationState: declarationState,
    ...(priceMap.size ? { prices: [...priceMap.values()] } : {}),
    ...(rateCard ? { catalogRateCard: rateCard } : {}),
    ...(Object.keys(parameters).length ? { catalogParameters: parameters } : {}),
    ...(sourceExtras && Object.keys(sourceExtras).length ? { sourceExtras } : {}),
  };
}

/**
 * Incrementally merge one or more refreshed source batches into an account's single StoredAccountCatalog.
 * Preserves untouched sources and removes models with zero remaining member sources.
 */
export function mergeAccountCatalog(
  previous: StoredAccountCatalog | undefined,
  batches: readonly SourceRefreshBatch[],
  sourceErrors: Partial<
    Record<ModelCatalogSourceKind, { code: string; message: string }>
  > = {},
  now = new Date().toISOString(),
  registry = protocolRegistry,
): StoredAccountCatalog {
  const sources: Partial<Record<ModelCatalogSourceKind, StoredCatalogSource>> = {
    ...(previous?.sources ?? {}),
  };
  const refreshedSources = new Set<ModelCatalogSourceKind>();

  for (const batch of batches) {
    refreshedSources.add(batch.source);
    sources[batch.source] = {
      fetchedAt: batch.fetchedAt,
      catalogRevision: batch.catalogRevision,
      bindingRevision: batch.bindingRevision,
      ...(batch.incomplete ? { incomplete: true } : {}),
    };
  }
  for (const [src, err] of Object.entries(sourceErrors) as [
    ModelCatalogSourceKind,
    { code: string; message: string } | undefined,
  ][]) {
    if (!err) continue;
    const prev = sources[src];
    sources[src] = {
      fetchedAt: prev?.fetchedAt ?? now,
      catalogRevision: prev?.catalogRevision ?? "",
      bindingRevision: prev?.bindingRevision ?? null,
      incomplete: true,
      lastError: err,
    };
  }

  // Carry over observations from non-refreshed sources
  const obsByModel = new Map<string, StoredCatalogModel["observedBy"]>();
  const extrasByModel = new Map<
    string,
    Partial<Record<ModelCatalogSourceKind, Record<string, JsonValue>>>
  >();

  for (const model of previous?.models ?? []) {
    const keptObs: StoredCatalogModel["observedBy"] = {};
    for (const [src, obs] of Object.entries(model.observedBy) as [
      ModelCatalogSourceKind,
      StoredModelObservation,
    ][]) {
      if (!refreshedSources.has(src)) keptObs[src] = obs;
    }
    if (Object.keys(keptObs).length > 0) {
      obsByModel.set(model.modelId, keptObs);
    }
    if (model.sourceExtras) {
      const keptExtras: Partial<
        Record<ModelCatalogSourceKind, Record<string, JsonValue>>
      > = {};
      for (const [src, extra] of Object.entries(model.sourceExtras) as [
        ModelCatalogSourceKind,
        Record<string, JsonValue>,
      ][]) {
        if (!refreshedSources.has(src)) keptExtras[src] = extra;
      }
      if (Object.keys(keptExtras).length > 0)
        extrasByModel.set(model.modelId, keptExtras);
    }
  }

  // Apply refreshed batches (including NewAPI site-catalog overlay carried on publicMetadata)
  const seenSiteSource = new Set<string>();
  for (const batch of batches) {
    for (const entry of batch.entries) {
      const obs = obsByModel.get(entry.modelId) ?? {};
      const entrySource = entry.source ?? batch.source;
      // If NewAPI enriched this key entry with site-catalog publicMetadata, record both sources distinctly!
      if (entry.publicMetadata) {
        if (!seenSiteSource.has(entry.publicMetadata.revision)) {
          seenSiteSource.add(entry.publicMetadata.revision);
          sources[entry.publicMetadata.kind] = {
            fetchedAt: entry.publicMetadata.observedAt,
            catalogRevision: entry.publicMetadata.revision,
            bindingRevision: null,
            ...(entry.metadataUnavailable ? { incomplete: true } : {}),
          };
        }
        const siteDecl = entry.endpointDeclarations?.filter(
          d => d.source === entry.publicMetadata!.kind,
        );
        const keyDecl = entry.endpointDeclarations?.filter(
          d => d.source !== entry.publicMetadata!.kind,
        );
        obs[entry.publicMetadata.kind] = {
          rawModelId: entry.modelId,
          bindingRevision: null,
          facts: entry.publicMetadata.facts,
          displayName: entry.publicMetadata.displayName,
          prices: entry.prices,
          ...(siteDecl?.length ? { endpointDeclarations: siteDecl } : {}),
          endpointDeclarationState: entry.endpointDeclarationState,
        };
        obs[entrySource] = {
          rawModelId: entry.rawModelId ?? entry.modelId,
          bindingRevision: batch.bindingRevision,
          facts:
            entry.keyFacts ??
            (Object.fromEntries(
              Object.entries(entry.facts).filter(
                ([k, v]) =>
                  JSON.stringify(v) !==
                  JSON.stringify(entry.publicMetadata!.facts[k as keyof ModelFacts]),
              ),
            ) as Partial<ModelFacts>),
          displayName: entry.displayName,
          ...(keyDecl?.length ? { endpointDeclarations: keyDecl } : {}),
          endpointDeclarationState: entry.endpointDeclarationState,
          ...(entry.catalogRateCard ? { catalogRateCard: entry.catalogRateCard } : {}),
          ...(entry.catalogParameters
            ? { catalogParameters: entry.catalogParameters }
            : {}),
        };
      } else {
        obs[entrySource] = {
          rawModelId: entry.rawModelId ?? entry.modelId,
          bindingRevision: batch.bindingRevision,
          facts: entry.facts,
          displayName: entry.displayName,
          ...(entry.prices.length ? { prices: entry.prices } : {}),
          ...(entry.endpointDeclarations?.length
            ? { endpointDeclarations: entry.endpointDeclarations }
            : {}),
          ...(entry.endpointDeclarationState
            ? { endpointDeclarationState: entry.endpointDeclarationState }
            : {}),
          ...(entry.catalogRateCard ? { catalogRateCard: entry.catalogRateCard } : {}),
          ...(entry.catalogParameters
            ? { catalogParameters: entry.catalogParameters }
            : {}),
        };
      }
      obsByModel.set(entry.modelId, obs);
      if (entry.sourceExtras) {
        const prevExtras = extrasByModel.get(entry.modelId) ?? {};
        extrasByModel.set(entry.modelId, { ...prevExtras, ...entry.sourceExtras });
      }
    }
  }

  // Public observations alone cannot keep a model in the account.
  const models: StoredCatalogModel[] = [];
  for (const [modelId, obs] of obsByModel) {
    const hasMember = Object.keys(obs).some(
      k => k === "static" || registry.catalogMetadata(k)?.authoritativeMembership,
    );
    if (!hasMember) continue;
    models.push(compileStoredModel(modelId, obs, extrasByModel.get(modelId)));
  }
  models.sort((a, b) => a.modelId.localeCompare(b.modelId));

  return { updatedAt: now, sources, models };
}

/**
 * Filter out observations from protocol sources whose bindingRevision no longer matches active routes.
 */
export function filterCatalogByActiveBindings(
  catalog: StoredAccountCatalog | undefined,
  activeFamilyBindings: ReadonlyMap<ProtocolFamily, string>,
  registry = protocolRegistry,
): StoredAccountCatalog | undefined {
  if (!catalog) return undefined;
  const validSources: Partial<Record<ModelCatalogSourceKind, StoredCatalogSource>> = {};
  const droppedSources = new Set<ModelCatalogSourceKind>();

  const staticBindingRevision = [...new Set(activeFamilyBindings.values())]
    .sort()
    .join(":");

  for (const [src, info] of Object.entries(catalog.sources) as [
    ModelCatalogSourceKind,
    StoredCatalogSource,
  ][]) {
    if (src === "static") {
      if (
        !staticBindingRevision ||
        (info.bindingRevision && info.bindingRevision !== staticBindingRevision)
      ) {
        droppedSources.add(src);
      } else {
        validSources[src] = info;
      }
      continue;
    }
    const meta = registry.catalogMetadata(src);
    if (meta?.scope === "provider-site") {
      if (
        meta.authoritativeMembership &&
        (!info.bindingRevision ||
          ![...activeFamilyBindings.values()].includes(info.bindingRevision))
      )
        droppedSources.add(src);
      else validSources[src] = info;
      continue;
    }
    const active = activeFamilyBindings.get(src as ProtocolFamily);
    if (!active || (info.bindingRevision && info.bindingRevision !== active)) {
      droppedSources.add(src);
    } else {
      validSources[src] = info;
    }
  }

  // Legacy public-only snapshots predate account-level permission checks.
  if (
    !Object.keys(validSources).some(
      src => src === "static" || registry.catalogMetadata(src)?.authoritativeMembership,
    )
  )
    return undefined;
  if (
    !droppedSources.size &&
    catalog.models.every(model =>
      Object.keys(model.observedBy).some(
        k => k === "static" || registry.catalogMetadata(k)?.authoritativeMembership,
      ),
    )
  )
    return catalog;
  const models: StoredCatalogModel[] = [];
  for (const model of catalog.models) {
    const keptObs: StoredCatalogModel["observedBy"] = {};
    for (const [src, obs] of Object.entries(model.observedBy) as [
      ModelCatalogSourceKind,
      StoredModelObservation,
    ][]) {
      if (validSources[src]) keptObs[src] = obs;
    }
    const hasMember = Object.keys(keptObs).some(
      k => k === "static" || registry.catalogMetadata(k)?.authoritativeMembership,
    );
    if (!hasMember) continue;
    models.push(compileStoredModel(model.modelId, keptObs, model.sourceExtras));
  }
  return { updatedAt: catalog.updatedAt, sources: validSources, models };
}

/** Extract protocol-family-specific facts from StoredCatalogModel using sparse fieldDiffs. */
export function effectiveFactsForFamily(
  model: StoredCatalogModel,
  family?: ProtocolFamily,
): Partial<ModelFacts> {
  if (!family || !model.fieldDiffs) return { ...model.facts };
  const result: Partial<ModelFacts> = { ...model.facts };
  for (const [field, diffs] of Object.entries(model.fieldDiffs) as [
    keyof ModelFacts,
    Partial<Record<ModelCatalogSourceKind, ModelFacts[keyof ModelFacts]>>,
  ][]) {
    if (Object.hasOwn(diffs, family)) {
      Object.assign(result, { [field]: diffs[family] });
    }
  }
  return result;
}

/** Reconstruct detail provenance (sources, summaryFields, fieldConflicts, familyVariants) from StoredCatalogModel. */
export function buildCatalogEvidenceView(
  catalog: StoredAccountCatalog | undefined,
  model: StoredCatalogModel | undefined,
): {
  sources: AggregatedModelSource[];
  summaryFields: AggregatedModelFields;
  fieldConflicts: AggregatedFieldConflict[];
  familyVariants: AggregatedModelFamilyVariant[];
} {
  if (!model) {
    return { sources: [], summaryFields: {}, fieldConflicts: [], familyVariants: [] };
  }
  const obsEntries = (
    Object.entries(model.observedBy) as [ModelCatalogSourceKind, StoredModelObservation][]
  ).sort(([a], [b]) => sourcePriority(a) - sourcePriority(b));

  const sources: AggregatedModelSource[] = obsEntries.map(([kind, obs]) => {
    const meta = catalog?.sources[kind];
    return {
      kind,
      modelId: model.modelId,
      rawModelId: obs.rawModelId,
      observedAt: meta?.fetchedAt ?? catalog?.updatedAt ?? "",
      catalogRevision: meta?.catalogRevision ?? "",
      bindingRevision: obs.bindingRevision,
    };
  });

  const merged = mergeFields(
    obsEntries
      .filter(([, obs]) => obs.facts && Object.keys(obs.facts).length > 0)
      .map(([source, obs]) => ({ source, facts: obs.facts! })),
  );

  const familyVariants: AggregatedModelFamilyVariant[] = obsEntries
    .filter(
      ([kind]) => protocolRegistry.catalogMetadata(kind)?.scope === "protocol-family",
    )
    .map(([kind, obs]) => {
      const family = kind as ProtocolFamily;
      const fields = obs.facts ?? {};
      const effectiveFields: AggregatedModelFields = { ...merged.summaryFields };
      for (const [k, v] of Object.entries(fields)) {
        if (provided(v)) {
          Object.assign(effectiveFields, { [k]: { value: v, source: family } });
        }
      }
      return { protocolFamily: family, fields, effectiveFields };
    });

  return {
    sources,
    summaryFields: merged.summaryFields,
    fieldConflicts: merged.fieldConflicts,
    familyVariants,
  };
}

export interface AvailableEndpointInfo {
  protocol: EndpointProtocol;
  protocolFamily: ProtocolFamily;
  bindingRevision: string | null;
  hidden?: boolean;
  executable: boolean;
}

/**
 * Compute the 5 endpoint support sets using pure EndpointProtocol[] selection.
 * Any endpoint whose supportedModelTypes includes modelType AND that the provider supplies
 * is in compatibleEndpoints (even if remote data doesn't declare it).
 */
export function computeModelEndpointSupport(input: {
  modelType: ModelType | null;
  batchSupported: boolean;
  availableEndpoints: readonly AvailableEndpointInfo[];
  catalogModel?: StoredCatalogModel;
  manual: boolean;
  savedSelection?: readonly EndpointProtocol[];
  inheritedSelection?: readonly EndpointProtocol[];
  scope: "account" | "offering";
}): ModelEndpointSupport {
  const compatible: EndpointSupportItem[] = [];
  const automatic: EndpointSupportItem[] = [];
  const declarations = input.catalogModel?.endpointDeclarations ?? [];
  const hasExplicitDeclarations = declarations.length > 0;
  const observedSources = new Set(Object.keys(input.catalogModel?.observedBy ?? {}));

  for (const ep of input.availableEndpoints) {
    if (ep.hidden && !input.batchSupported) continue;
    const desc = modelEndpointDescriptor(ep.protocol);
    if (!input.modelType || !desc.supportedModelTypes.includes(input.modelType)) continue;
    const item: EndpointSupportItem = {
      protocol: ep.protocol,
      protocolFamily: ep.protocolFamily,
      bindingRevision: ep.bindingRevision,
    };
    compatible.push(item);

    const declared = declarations.some(d => d.protocols.includes(ep.protocol));
    if (declared) {
      automatic.push(item);
      continue;
    }
    // When upstream returned explicit endpoint declarations, only declared endpoints default-check.
    if (hasExplicitDeclarations) continue;
    // For native protocol catalogs without explicit endpoint declarations, default-check endpoints
    // belonging to a protocol family that observed this model (or manual registration when only 1).
    if (observedSources.has(ep.protocolFamily)) {
      automatic.push(item);
    }
  }
  if (!automatic.length && input.manual && compatible.length === 1) {
    automatic.push(compatible[0]!);
  }

  const activeSelection = input.savedSelection ?? input.inheritedSelection;
  const selectedItems: EndpointSupportItem[] = activeSelection
    ? activeSelection.map(protocol => {
        const desc = modelEndpointDescriptor(protocol);
        const match = input.availableEndpoints.find(ep => ep.protocol === protocol);
        return {
          protocol,
          protocolFamily: desc.protocolFamily,
          bindingRevision: match?.bindingRevision ?? null,
        };
      })
    : [];

  const effective = activeSelection
    ? compatible.filter(ep => activeSelection.includes(ep.protocol))
    : automatic;

  const executableSet = new Set(
    input.availableEndpoints.filter(ep => ep.executable).map(ep => ep.protocol),
  );
  const executableEndpoints = effective.filter(ep => executableSet.has(ep.protocol));

  const support: ModelEndpointSupport = {
    mode: activeSelection ? "custom" : "auto",
    compatibleEndpoints: compatible,
    autoAvailableEndpoints: automatic,
    selectedEndpoints: selectedItems,
    effectiveEndpoints: effective,
    executableEndpoints,
  };
  if (input.scope === "account" && input.inheritedSelection) {
    support.inheritedEndpoints = compatible.filter(ep =>
      input.inheritedSelection!.includes(ep.protocol),
    );
  }
  return support;
}
