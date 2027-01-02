import { isDeepStrictEqual } from "node:util";
import { resolveEffectiveThinking, resolveEffortLevels } from "./parameters.js";
import {
  isNativeChatProtocol,
  resolveEndpointProtocol,
  type ChangeModelPackRequest,
  type ChatCandidatesSnapshot,
  type ChatThinkingOverride,
  type CommandContext,
  type EditManualModelRequest,
  type EditModelOverrideRequest,
  type EstimateModelCostRequest,
  type GraphModelChangeReason,
  type GraphModelSnapshot,
  type ListModelsRequest,
  type MatchOpenRouterRequest,
  type ModelDetailView,
  type ModelListPage,
  type ModelParameters,
  type ModelRequestPreview,
  type ModelSelection,
  type PreviewModelRequest,
  type RateCard,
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
  estimateCharge,
  parseBillingWorkload,
  parseRateCard,
  type CredentialEnvelope,
} from "@astra-conductor/core/internal";
import { settingsConflict } from "./repository.js";
import { extractEntryFacts, isPublicOffering, validateParameters } from "./resolution.js";
import { matchPreset, type ValidatedPack } from "./pack.js";

import { endpoint, resolveEndpointSupport, available, identity } from "./support.js";
import { ModelBindings, type ModelServiceOptions } from "./bindings.js";
import { ModelCatalog } from "./catalog.js";
import { ModelViews } from "./views.js";
import { ChatCandidates } from "../chat/candidates.js";
import { ModelEndpointSelection } from "./endpoint-selection.js";
import { OpenRouterMatches } from "./openrouter-matches.js";
import { ModelDrafts } from "./drafts.js";
import { ModelRequestPreviewService } from "./request-preview.js";
export interface UsageModelResolution {
  readonly configuredWindowTokens: number | null;
  readonly referenceWindowTokens: number | null;
  readonly maxOutputTokens: number | null;
  readonly rateCard: RateCard | null;
}

function hasUsableRateCardPricing(card: RateCard): boolean {
  if (card.entitlements.length > 0) return true;
  if (card.chargeLines.some(line => line.amount !== null)) return true;
  return card.overrides.some(rule =>
    rule.mode === "replace"
      ? Object.values(rule.setAmounts).some(value => value !== null)
      : rule.bands.some(band => band.amount !== null),
  );
}

function resolvePresetReferenceWindow(
  pack: ValidatedPack,
  presetKey: string | null,
  modelId: string,
): number | null {
  const preset = presetKey
    ? pack.byKey.get(presetKey)
    : matchPreset(pack.byExactId, modelId);
  if (!preset) return null;
  const cap = preset.capabilities.find(c => c.operation === "chat");
  if (typeof cap?.facts.contextWindow === "number" && cap.facts.contextWindow > 0) {
    return cap.facts.contextWindow;
  }
  if (preset.inherit?.fields.includes("contextWindow")) {
    const parent = pack.byKey.get(preset.inherit.presetKey);
    const parentCap = parent?.capabilities.find(c => c.operation === "chat");
    if (
      typeof parentCap?.facts.contextWindow === "number" &&
      parentCap.facts.contextWindow > 0
    ) {
      return parentCap.facts.contextWindow;
    }
  }
  return null;
}

export class GraphModelService {
  private readonly bindings: ModelBindings;
  private readonly catalog: ModelCatalog;
  private readonly views: ModelViews;
  private readonly candidates: ChatCandidates;
  private readonly endpoints: ModelEndpointSelection;
  private readonly matches: OpenRouterMatches;
  private readonly drafts: ModelDrafts;
  private readonly preview: ModelRequestPreviewService;
  constructor(private readonly options: ModelServiceOptions) {
    this.bindings = new ModelBindings(options);
    this.catalog = new ModelCatalog(options, this.bindings);
    this.views = new ModelViews(options, this.bindings, this.catalog);
    this.candidates = new ChatCandidates(options, this.bindings, this.catalog);
    this.endpoints = new ModelEndpointSelection(
      options,
      this.bindings,
      this.catalog,
      this.views,
    );
    this.matches = new OpenRouterMatches(
      options,
      this.bindings,
      this.catalog,
      this.views,
    );
    this.drafts = new ModelDrafts(
      options,
      this.bindings,
      this.catalog,
      this.views,
      this.endpoints,
      this.matches,
    );
    this.preview = new ModelRequestPreviewService(
      options,
      this.bindings,
      this.catalog,
      this.views,
      this.drafts,
    );
  }

  private get repo() {
    return this.options.repository;
  }

  getRevision() {
    return this.catalog.getRevision();
  }

  changed(reason: GraphModelChangeReason) {
    return this.catalog.changed(reason);
  }

  bindingsChanged() {
    return this.catalog.bindingsChanged();
  }

  watchCall(check: () => void, onStale: (err: AppError) => void) {
    return this.catalog.watchCall(check, onStale);
  }

  async stop() {
    return this.catalog.stop();
  }

  getSnapshot(): GraphModelSnapshot {
    return this.catalog.getSnapshot();
  }

  async listChatCandidates(): Promise<ChatCandidatesSnapshot> {
    return this.candidates.listChatCandidates();
  }

  listModels(input: ListModelsRequest): ModelListPage {
    return this.views.listModels(input);
  }

  readModelDetail(input: ReadModelDetailRequest): ModelDetailView {
    return this.views.readModelDetail(input);
  }

  async refreshCatalog(request: RefreshCatalogRequest): Promise<GraphModelSnapshot> {
    return this.catalog.refreshCatalog(request);
  }

  async matchOpenRouter(input: MatchOpenRouterRequest) {
    return this.matches.matchOpenRouter(input);
  }

  readEndpointSelection(input: ReadEndpointSelectionRequest) {
    return this.endpoints.readEndpointSelection(input);
  }

  saveEndpointSelection(input: SaveEndpointSelectionRequest) {
    return this.endpoints.saveEndpointSelection(input);
  }

  previewModelDraft(input: SaveModelDraftRequest) {
    return this.drafts.previewModelDraft(input);
  }

  saveModelDraft(input: SaveModelDraftRequest) {
    return this.drafts.saveModelDraft(input);
  }

  editManualModel(input: EditManualModelRequest) {
    return this.drafts.editManualModel(input);
  }

  editModelOverrides(input: EditModelOverrideRequest) {
    return this.drafts.editModelOverrides(input);
  }

  selectPreset(input: SelectPresetRequest) {
    return this.drafts.selectPreset(input);
  }

  async changeModelPack(input: ChangeModelPackRequest) {
    return this.drafts.changeModelPack(input);
  }

  async previewRequest(input: PreviewModelRequest): Promise<ModelRequestPreview> {
    return this.preview.previewRequest(input);
  }

  estimateModelCost(input: EstimateModelCostRequest) {
    this.options.providers.assertContext(input);
    return estimateCharge(
      parseRateCard(input.rateCard),
      parseBillingWorkload(input.workload),
    );
  }

  assertContext(context: CommandContext) {
    this.options.providers.assertContext(context);
  }

  /**
   * Read-only lookup for conversation usage aggregation & context-window validation.
   * Never throws on deleted/unlinked historical accounts; falls back to pack reference facts.
   */
  resolveUsageModelInfo(input: {
    providerId: string;
    offeringId?: string;
    accountId?: string;
    modelId: string;
    protocol?: string;
  }): UsageModelResolution {
    const state = this.repo.state();
    const pack = this.repo.activePack(state.active);
    const visible = this.options.visible();
    const account =
      input.accountId && (!visible || visible.has(input.accountId))
        ? this.options.storage.accounts.get(input.accountId)
        : undefined;

    if (!account || account.provider !== input.providerId) {
      return {
        configuredWindowTokens: null,
        referenceWindowTokens: resolvePresetReferenceWindow(pack, null, input.modelId),
        maxOutputTokens: null,
        rateCard: null,
      };
    }

    const protocol = input.protocol ? resolveEndpointProtocol(input.protocol) : null;
    try {
      const entry = this.views.resolveEntryForView(
        account,
        {
          providerId: account.provider,
          accountId: account.id,
          ...(protocol ? { protocol } : {}),
          modelId: input.modelId,
        },
        "account",
        protocol ?? "shared",
      );
      const configuredWindowTokens =
        entry.parameters.contextWindow ?? entry.fields.contextWindow.value ?? null;
      const maxOutputTokens =
        entry.parameters.maxOutputTokens ?? entry.fields.maxOutputTokens.value ?? null;
      const referenceWindowTokens =
        entry.routeFacts.contextWindow ??
        resolvePresetReferenceWindow(pack, entry.presetKey, input.modelId) ??
        null;
      const candidateCard =
        entry.rateCard ??
        (Object.keys(entry.rateCards).length === 1
          ? Object.values(entry.rateCards)[0]!
          : null);
      const rateCard =
        candidateCard && hasUsableRateCardPricing(candidateCard) ? candidateCard : null;
      return {
        configuredWindowTokens,
        referenceWindowTokens,
        maxOutputTokens,
        rateCard,
      };
    } catch {
      return {
        configuredWindowTokens: null,
        referenceWindowTokens: resolvePresetReferenceWindow(pack, null, input.modelId),
        maxOutputTokens: null,
        rateCard: null,
      };
    }
  }

  readChatCall(
    input: CommandContext & {
      selection: ModelSelection;
      expectedSettingsRevision: string;
      expectedBindingRevision: string;
      thinking?: ChatThinkingOverride;
    },
  ) {
    this.bindings.settings(input);
    const state = this.repo.state();
    const sel = input.selection;
    if (!isNativeChatProtocol(sel.protocol)) {
      throw new AppError("capability-unavailable", "所选端点暂不支持原生对话代理");
    }
    const protocol = sel.protocol;
    const account = this.bindings.validateBoundSelection(
      input,
      sel,
      input.expectedBindingRevision,
    );
    const ep = endpoint(sel.protocol);
    if (ep.modelType !== "text-llm" || ep.operation !== "chat") {
      throw new AppError("capability-unavailable", "所选端点不支持文本对话");
    }

    const pack = this.repo.activePack(state.active);
    const vis = this.options.visibilityRef();
    const real = this.bindings.realRoutes(account);
    const routes = this.bindings.catalogRoutes(account);
    const catalog = this.catalog.readAccountCatalog(account, routes);
    const catModel = catalog?.models.find(m => m.modelId === sel.modelId);
    const localRow = this.repo.get(
      this.bindings.configKey(sel, account.offeringId, false),
    );
    const commonRow = isPublicOffering(account.provider)
      ? this.repo.get(this.bindings.configKey(sel, account.offeringId, true))
      : undefined;
    const manual =
      localRow?.accountIdentity === identity(account) &&
      localRow?.document.manual?.visibilityRef === vis;
    const availableEndpoints = this.bindings.availableEndpointsFor(
      account,
      routes,
      new Set(real.map(r => r.protocol)),
    );
    const { support, evidence } = resolveEndpointSupport({
      modelId: sel.modelId,
      pack,
      localRow: localRow?.accountIdentity === identity(account) ? localRow : undefined,
      commonRow,
      catModel,
      manual,
      availableEndpoints,
      scope: "account",
    });
    if (evidence.modelType !== "text-llm" || evidence.catalogAnomaly) {
      throw new AppError("capability-unavailable", "所选模型当前不可用于文本对话");
    }

    if (!support.executableEndpoints.some(e => e.protocol === sel.protocol)) {
      throw new AppError("capability-unavailable", "当前端点未启用或缺少可执行连接");
    }

    const entry = this.views.resolveEntryForView(account, sel, "account", sel.protocol);
    available(entry.actions.select);

    const reasoningMode = entry.fields.reasoningMode.value;
    const effortLevels = resolveEffortLevels(entry);
    const { thinkingEnabled, effort } = resolveEffectiveThinking(
      reasoningMode,
      effortLevels,
      entry.parameters,
      input.thinking,
    );

    const parameters: ModelParameters = {
      ...entry.parameters,
      thinkingEnabled,
      effort,
    };
    validateParameters(entry, parameters);

    const policy = this.bindings.resolvePolicy(account.provider, account.offeringId);
    const facts = extractEntryFacts(entry);
    const catalogModels = this.catalog.catalogModelHints(account);
    const localRoute = this.bindings.resolveLocalRoute(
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
    let checkedRevision = state.revision;
    const source = this.options.connectionProviders;
    const check = () => {
      const current = this.bindings.boundAccount(routeInput);
      if (
        current.offeringId !== account.offeringId ||
        identity(current) !== accountIdentity
      )
        settingsConflict();
      const revision = this.repo.state().revision;
      if (revision !== checkedRevision) {
        const latest = this.views.resolveEntryForView(current, sel, "account", protocol);
        if (!isDeepStrictEqual(latest.serverToolCalling, entry.serverToolCalling)) {
          settingsConflict();
        }
        checkedRevision = revision;
      }
    };
    const referenceContextWindow =
      entry.routeFacts.contextWindow ??
      resolvePresetReferenceWindow(pack, entry.presetKey, sel.modelId) ??
      null;
    return {
      account,
      entry,
      referenceContextWindow,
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
      validateParameters: (next: ModelParameters) => validateParameters(entry, next),
      check,
      source,
      route: (envelope: CredentialEnvelope) => {
        check();
        return this.bindings.decryptedRoute(routeInput, envelope, policy).route;
      },
    };
  }
}
