import type { AvailableEndpointInfo } from "../models/aggregation.js";
import { resolveModelFamilyInfo, type ValidatedPack } from "../models/pack.js";
import { resolveEffortLevels, resolveEffectiveThinking } from "../models/parameters.js";
import {
  isNativeChatProtocol,
  type ActionAvailability,
  type ChatCandidateAccount,
  type ChatCandidateEndpoint,
  type ChatCandidateModel,
  type ChatCandidatesSnapshot,
  type ModelSelection,
} from "@astra-conductor/contract/graph-agent";
import {
  type Account,
  isLocalKeyAccount,
  resolveAccountDisplay,
} from "@astra-conductor/core/internal";
import { modelDisplayName } from "../../model-family.js";
import { type StoredAccountCatalog } from "../models/repository.js";
import { disabled, projectEntry } from "../models/resolution.js";

import {
  endpoint,
  describeCatalogState,
  resolveEndpointSupport,
  readModelRows,
} from "../models/support.js";
import type { ModelBindings, ModelServiceOptions } from "../models/bindings.js";
import type { ModelCatalog } from "../models/catalog.js";
export class ChatCandidates {
  constructor(
    private readonly options: Pick<
      ModelServiceOptions,
      | "customProviders"
      | "providers"
      | "registry"
      | "repository"
      | "storage"
      | "visibilityRef"
      | "visible"
    >,
    private readonly bindings: ModelBindings,
    private readonly catalog: ModelCatalog,
  ) {}
  private get repo() {
    return this.options.repository;
  }

  private async providerLabels() {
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

    return {
      providerNameById,
      providerIconKeyById,
      providerCustomIconById,
      offeringNameByKey,
    };
  }
  private projectModels(
    account: Account,
    catalog: StoredAccountCatalog | undefined,
    access: ActionAvailability,
    availableEndpoints: AvailableEndpointInfo[],
    vis: string,
    state: ReturnType<ModelServiceOptions["repository"]["state"]>,
    pack: ValidatedPack,
  ) {
    const candidateModels: ChatCandidateModel[] = [];
    const { accountRows, offeringRows } = readModelRows(this.repo, account);
    const catalogMap = new Map((catalog?.models ?? []).map(m => [m.modelId, m]));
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

      const { support, evidence } = resolveEndpointSupport({
        modelId,
        pack,
        localRow,
        commonRow,
        catModel,
        manual,
        availableEndpoints,
        scope: "account",
      });
      if (evidence.modelType !== "text-llm" || evidence.catalogAnomaly) continue;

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
          this.bindings.policyContext(account.provider, account.offeringId),
          { target: exe.protocol },
        );
        if (entry.actions.select.state !== "enabled") continue;
        const reasoningMode = entry.fields.reasoningMode.value;
        const effortLevels = resolveEffortLevels(entry);
        const { thinkingEnabled: defaultThinkingEnabled, effort: defaultEffort } =
          resolveEffectiveThinking(reasoningMode, effortLevels, entry.parameters);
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
          contextWindow:
            entry.parameters.contextWindow ?? entry.fields.contextWindow.value,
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
        ].find(n => n?.trim() && n !== modelId) ??
        modelDisplayName(modelId, pack.familyNames);

      const familyInfo = resolveModelFamilyInfo({
        modelId,
        providerId: account.provider,
        localRow,
        commonRow,
        pack,
      });

      candidateModels.push({
        modelId,
        displayName,
        family: familyInfo.family,
        familyIconKey: familyInfo.familyIconKey,
        presence,
        endpoints,
      });
    }
    return candidateModels;
  }
  async listChatCandidates(): Promise<ChatCandidatesSnapshot> {
    const backend = this.options.providers.getBackend();
    const state = this.repo.state();
    const pack = this.repo.activePack(state.active);
    const vis = this.options.visibilityRef();
    const visible = this.options.visible();
    const {
      providerNameById,
      providerIconKeyById,
      providerCustomIconById,
      offeringNameByKey,
    } = await this.providerLabels();
    const accounts = this.options.storage.accounts
      .list()
      .filter(a => !visible || visible.has(a.id));

    const result: ChatCandidateAccount[] = [];
    for (const account of accounts) {
      const policy = this.bindings.getPolicy(account.provider, account.offeringId);
      const real = this.bindings.realRoutes(account);
      const routes = this.bindings.catalogRoutes(account);
      if (!routes.length && !policy?.discovery) continue;
      const mode = this.catalog.discoveryMode(account, real);
      const catalog = this.catalog.readAccountCatalog(account, routes);
      const sources = this.catalog.buildSourceSummaries(account, catalog, real);
      const refreshing = this.catalog.isAccountRefreshing(account);
      const { catalogState, incomplete } = describeCatalogState(mode, catalog, sources);

      const access = this.bindings.access(account);
      const refresh =
        mode === "manual-only"
          ? disabled("该接入点无远程目录接口，请手工登记模型")
          : access;
      const display = resolveAccountDisplay(
        account,
        isLocalKeyAccount(account, id => this.options.registry.findOffering(id)),
      );

      const candidateModels =
        access.state === "enabled"
          ? this.projectModels(
              account,
              catalog,
              access,
              this.bindings.availableEndpointsFor(
                account,
                routes,
                new Set(real.map(r => r.protocol)),
              ),
              vis,
              state,
              pack,
            )
          : [];

      const customIconMeta = providerCustomIconById.get(account.provider);
      result.push({
        providerId: account.provider,
        providerDisplayName: providerNameById.get(account.provider) ?? account.provider,
        providerIconKey: providerIconKeyById.get(account.provider) ?? null,
        providerIcon: customIconMeta?.icon ?? null,
        providerTemplateKind: customIconMeta?.templateKind ?? null,
        offeringId: account.offeringId,
        offeringDisplayName:
          offeringNameByKey.get(`${account.provider}:${account.offeringId}`) ??
          account.offeringId,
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
}
