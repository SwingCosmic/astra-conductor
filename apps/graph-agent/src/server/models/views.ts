import {
  ContractValidationError,
  primaryModalities,
  type EndpointProtocol,
  type ListModelsRequest,
  type ModelDetailView,
  type ModelEntryView,
  type ModelListItem,
  type ModelListPage,
  type ModelRefSelection,
  type ModelRouteSummary,
  type ModelType,
  type ReadModelDetailRequest,
} from "@astra-conductor/contract/graph-agent";
import { type Account } from "@astra-conductor/core/internal";
import { modelDisplayName } from "../../model-family.js";
import { buildCatalogEvidenceView } from "./aggregation.js";
import { resolveModelFamilyInfo } from "./pack.js";
import {
  isLayerEmpty,
  type StoredAccountCatalog,
  type StoredCatalogModel,
  type StoredOverrideLayer,
} from "./repository.js";
import { disabled, isPublicOffering, projectEntry } from "./resolution.js";

import {
  endpoint,
  describeCatalogState,
  hasAnyUserConfig,
  readModelRows,
  resolveEndpointSupport,
  identity,
} from "./support.js";
import type { ModelBindings, ModelServiceOptions } from "./bindings.js";
import type { ModelCatalog } from "./catalog.js";
export class ModelViews {
  constructor(
    private readonly options: Pick<ModelServiceOptions, "repository" | "visibilityRef">,
    private readonly bindings: ModelBindings,
    private readonly catalog: ModelCatalog,
  ) {}
  private get repo() {
    return this.options.repository;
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
    const availableEndpoints = this.bindings.availableEndpointsFor(account, routes, real);

    const { accountRows, offeringRows } = readModelRows(this.repo, account);

    const catalogMap = new Map((catalog?.models ?? []).map(m => [m.modelId, m]));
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

      const { support, evidence } = resolveEndpointSupport({
        modelId,
        pack,
        localRow,
        commonRow,
        catModel,
        manual,
        availableEndpoints,
        scope,
      });

      const unadaptedProtocolCount = new Set(
        (catModel?.endpointDeclarations ?? [])
          .filter(d => d.adaptation === "unadapted")
          .map(d => d.key),
      ).size;

      const activeRow = scope === "account" ? localRow : commonRow;
      const configuredProtocols = Object.keys(
        activeRow?.document.endpointOverrides ?? {},
      ) as EndpointProtocol[];
      const configured = hasAnyUserConfig(activeRow);

      const matches = pack.byExactId.get(modelId) ?? [];
      const displayName =
        localRow?.document.displayName ??
        [
          catModel?.displayName,
          matches.length === 1 ? matches[0]?.displayName : undefined,
        ].find(n => n?.trim() && n !== modelId) ??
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

      const familyInfo = resolveModelFamilyInfo({
        modelId,
        providerId: account.provider,
        localRow,
        commonRow,
        pack,
      });

      items.push({
        modelId,
        displayName,
        family: familyInfo.family,
        familyIconKey: familyInfo.familyIconKey,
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
        effectiveProtocols: support.effectiveEndpoints.map(e => e.protocol),
        configuredProtocols,
        unadaptedProtocolCount,
      });
    }

    items.sort((a, b) => a.modelId.localeCompare(b.modelId));
    return { items, catalogMap };
  }

  listModels(input: ListModelsRequest): ModelListPage {
    const account = this.bindings.getReadableAccount(
      input.accountId,
      input.providerId,
      input.offeringId,
    );
    if (input.scope === "offering" && !isPublicOffering(account.provider)) {
      throw new ContractValidationError("自定义接入仅支持账号配置", "scope");
    }
    const realRoutes = this.bindings.realRoutes(account);
    const routes = this.bindings.catalogRoutes(account);
    const realSet = new Set(realRoutes.map(r => r.protocol));
    const catalog = this.catalog.readAccountCatalog(account, routes);
    const mode = this.catalog.discoveryMode(account, realRoutes);
    const sources = this.catalog.buildSourceSummaries(account, catalog, realRoutes);
    const refreshing = this.catalog.isAccountRefreshing(account);
    const { catalogState, incomplete } = describeCatalogState(mode, catalog, sources);

    const { items: allItems, catalogMap } = this.buildModelListItems(
      account,
      input.scope,
      catalog,
      routes,
      realSet,
    );

    // Filter by protocolFamily / protocol / modelType / search first (before status counts)
    const searchLower = input.search?.trim().toLowerCase() ?? "";
    const baseFiltered = allItems.filter(item => {
      if (input.protocolFamily) {
        const cat = catalogMap.get(item.modelId);
        const inObserved = cat
          ? Object.hasOwn(cat.observedBy, input.protocolFamily)
          : false;
        const inEffective = item.effectiveProtocols.some(
          p => endpoint(p).protocolFamily === input.protocolFamily,
        );
        if (!inObserved && !inEffective) return false;
      }
      if (input.protocol && !item.effectiveProtocols.includes(input.protocol))
        return false;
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

    const isAnomaly = (item: ModelListItem) =>
      Boolean(item.catalogAnomaly || !item.modelType);
    const isUnadapted = (item: ModelListItem) =>
      item.effectiveEndpointCount === 0 && item.unadaptedProtocolCount > 0;

    const counts = {
      all: baseFiltered.length,
      configured: baseFiltered.filter(i => i.configured).length,
      executable: baseFiltered.filter(i => i.executable).length,
      anomaly: baseFiltered.filter(isAnomaly).length,
      unadapted: baseFiltered.filter(isUnadapted).length,
    };

    const statusFiltered = baseFiltered.filter(item => {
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
    const account = this.bindings.getReadableAccount(
      input.accountId,
      input.providerId,
      input.offeringId,
    );
    if (input.scope === "offering" && !isPublicOffering(account.provider)) {
      throw new ContractValidationError("自定义接入仅支持账号配置", "scope");
    }
    const state = this.repo.state();
    const pack = this.repo.activePack(state.active);
    const realRoutes = this.bindings.realRoutes(account);
    const routes = this.bindings.catalogRoutes(account);
    const realSet = new Set(realRoutes.map(r => r.protocol));
    const catalog = this.catalog.readAccountCatalog(account, routes);
    const catModel = catalog?.models.find(m => m.modelId === input.modelId);
    const vis = this.options.visibilityRef();
    const accId = identity(account);

    const rawLocal = this.repo.get(
      this.bindings.configKey(
        { providerId: account.provider, accountId: account.id, modelId: input.modelId },
        account.offeringId,
        false,
      ),
    );
    const localRow =
      input.scope === "account" && rawLocal?.accountIdentity === accId
        ? rawLocal
        : undefined;
    const commonRow = isPublicOffering(account.provider)
      ? this.repo.get(
          this.bindings.configKey(
            {
              providerId: account.provider,
              accountId: account.id,
              modelId: input.modelId,
            },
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

    const availableEndpoints = this.bindings.availableEndpointsFor(
      account,
      routes,
      realSet,
    );
    const { support: endpointSupport, evidence } = resolveEndpointSupport({
      modelId: input.modelId,
      pack,
      localRow,
      commonRow,
      catModel,
      manual,
      availableEndpoints,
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

    const policyCtx = this.bindings.policyContext(account.provider, account.offeringId);
    const access = this.bindings.access(account);
    const providerPresets = this.bindings.getProviderPresets();
    const regionId =
      input.scope === "account"
        ? this.bindings.resolveAccountRegionId(account)
        : undefined;
    const compatibleProtocols = availableEndpoints.map(e => e.protocol);
    const enabledProtocols = new Set(
      endpointSupport.effectiveEndpoints.map(e => e.protocol),
    );

    const repEp = this.bindings.representativeEndpoint(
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
            {
              target: "shared",
              scope: input.scope,
              regionId,
              providerPresets,
              compatibleProtocols,
              enabledProtocols,
            },
          )
        : null;

    const endpointEntries: Partial<Record<EndpointProtocol, ModelEntryView>> = {};
    const detailProtocols = new Set<EndpointProtocol>([
      ...endpointSupport.effectiveEndpoints.map(e => e.protocol),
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
        {
          target: protocol,
          scope: input.scope,
          regionId,
          providerPresets,
          compatibleProtocols,
          enabledProtocols,
        },
      );
      if (
        entry.actions.select.state === "enabled" &&
        !endpointSupport.executableEndpoints.some(e => e.protocol === protocol)
      ) {
        entry.actions.select = entry.actions.preview =
          disabled("当前端点未启用或缺少可执行连接");
      }
      endpointEntries[protocol] = entry;
    }

    const evidenceView = buildCatalogEvidenceView(catalog, catModel);

    const matches = pack.byExactId.get(input.modelId) ?? [];
    const displayName =
      localRow?.document.displayName ??
      [
        catModel?.displayName,
        matches.length === 1 ? matches[0]?.displayName : undefined,
      ].find(n => n?.trim() && n !== input.modelId) ??
      modelDisplayName(input.modelId, pack.familyNames);

    const familyInfo = resolveModelFamilyInfo({
      modelId: input.modelId,
      providerId: account.provider,
      localRow,
      commonRow,
      pack,
    });

    return {
      providerId: account.provider,
      offeringId: account.offeringId,
      accountId: account.id,
      scope: input.scope,
      modelId: input.modelId,
      displayName,
      family: familyInfo.family,
      familyIconKey: familyInfo.familyIconKey,
      familyOverride: familyInfo.familyOverride,
      familySource: familyInfo.familySource,
      autoFamily: familyInfo.autoFamily,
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

  resolveEntryForView(
    account: Account,
    sel: ModelRefSelection,
    scope: "account" | "offering",
    target: "shared" | EndpointProtocol,
    forcedModelType?: ModelType,
  ): ModelEntryView {
    const state = this.repo.state();
    const routes = this.bindings.catalogRoutes(account);
    const real = new Set(this.bindings.realRoutes(account).map(r => r.protocol));
    const catalog = this.catalog.readAccountCatalog(account, routes);
    const catModel = catalog?.models.find(m => m.modelId === sel.modelId);
    const accId = identity(account);
    const rawLocal = this.repo.get(
      this.bindings.configKey(sel, account.offeringId, false),
    );
    const localRow =
      scope === "account" && rawLocal?.accountIdentity === accId ? rawLocal : undefined;
    const commonRow = isPublicOffering(account.provider)
      ? this.repo.get(this.bindings.configKey(sel, account.offeringId, true))
      : undefined;

    const pack = this.repo.activePack(state.active);
    const vis = this.options.visibilityRef();
    const manual = localRow?.document.manual?.visibilityRef === vis;
    const availableEndpoints = this.bindings.availableEndpointsFor(account, routes, real);
    const { support } = resolveEndpointSupport({
      modelId: sel.modelId,
      pack,
      localRow,
      commonRow,
      catModel,
      manual,
      availableEndpoints,
      scope,
    });
    const regionId =
      scope === "account" ? this.bindings.resolveAccountRegionId(account) : undefined;
    const compatibleProtocols = availableEndpoints.map(e => e.protocol);
    const enabledProtocols = new Set(support.effectiveEndpoints.map(e => e.protocol));

    const ep =
      target !== "shared"
        ? endpoint(target)
        : sel.protocol
          ? endpoint(sel.protocol)
          : this.bindings.representativeEndpoint(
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
      vis,
      this.bindings.access(account),
      localRow,
      commonRow,
      catModel,
      catalog,
      state,
      this.bindings.policyContext(account.provider, account.offeringId),
      {
        target,
        forcedModelType,
        scope,
        regionId,
        providerPresets: this.bindings.getProviderPresets(),
        compatibleProtocols,
        enabledProtocols,
      },
    );

    if (
      target !== "shared" &&
      !real.has(target) &&
      entry.actions.select.state === "enabled"
    ) {
      entry.actions.select = entry.actions.preview =
        disabled("当前端点未启用或缺少可执行连接");
    }
    return entry;
  }
}
