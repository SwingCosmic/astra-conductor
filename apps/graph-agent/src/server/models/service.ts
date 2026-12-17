import { resolveEffectiveThinking, resolveEffortLevels } from "./parameters.js";
import {
  isNativeChatProtocol,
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
  type ModelRoute,
  type ModelSelection,
  type PreviewModelRequest,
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
  compileModelRequestPlan,
  estimateCharge,
  parseBillingWorkload,
  parseRateCard,
  resolveModelRoutes,
  type CredentialEnvelope,
  type RequestPlan,
} from "@astra-conductor/core/internal";
import { settingsConflict } from "./repository.js";
import { extractEntryFacts, isPublicOffering, validateParameters } from "./resolution.js";

import { endpoint, resolveEndpointSupport, available, identity } from "./support.js";
import { ModelBindings, type ModelServiceOptions } from "./bindings.js";
import { ModelCatalog } from "./catalog.js";
import { ModelViews } from "./views.js";
import { ChatCandidates } from "../chat/candidates.js";
import { ModelEndpointSelection } from "./endpoint-selection.js";
import { OpenRouterMatches } from "./openrouter-matches.js";
import { ModelDrafts } from "./drafts.js";
import { ModelRequestPreviewService } from "./request-preview.js";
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
    this.endpoints = new ModelEndpointSelection(options, this.bindings, this.catalog, this.views);
    this.matches = new OpenRouterMatches(options, this.bindings, this.catalog, this.views);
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
    return estimateCharge(parseRateCard(input.rateCard), parseBillingWorkload(input.workload));
  }

  assertContext(context: CommandContext) {
    this.options.providers.assertContext(context);
  }

  readFamilyDirectory(
    input: CommandContext & {
      accountId: string;
      family: "openai" | "anthropic" | "gemini";
      revision: string;
    },
  ) {
    const source = this.options.connectionProviders;
    const current = () => {
      this.options.providers.assertContext(input);
      const account = this.options.storage.accounts.get(input.accountId);
      if (!account || this.options.visible()?.has(account.id) === false)
        throw new AppError("not-found", "账号不存在或不可访问");
      available(this.bindings.access(account));
      const policy = this.bindings.getPolicy(account.provider, account.offeringId);
      const routes = resolveModelRoutes(account, undefined, source, policy ?? undefined);
      const route = routes.find(
        (r) => r.protocolFamily === input.family && r.familyBindingRevision === input.revision,
      );
      if (!route || !policy) throw new AppError("stale-binding", "该协议族目录不可用或绑定已更新");
      if (route.familyCatalog !== "native")
        throw new AppError("capability-unavailable", "该供应商未开放此族的原生目录");
      return { account, route, policy };
    };
    const { account, route, policy } = current();
    const check = () => {
      const active = current();
      if (
        identity(active.account) !== identity(account) ||
        active.account.offeringId !== account.offeringId
      )
        settingsConflict();
    };
    return {
      account,
      policy,
      source,
      check,
      route: (envelope: CredentialEnvelope) => {
        check();
        const target = resolveModelRoutes(account, envelope, source, policy).find(
          (r) =>
            r.protocol === route.protocol &&
            r.familyBindingRevision === input.revision &&
            r.familyCatalog === "native",
        );
        if (!target) throw new AppError("stale-binding", "协议族目录绑定已更新");
        return target;
      },
    };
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
    const account = this.bindings.validateBoundSelection(input, sel, input.expectedBindingRevision);
    const ep = endpoint(sel.protocol);
    if (ep.modelType !== "text-llm" || ep.operation !== "chat") {
      throw new AppError("capability-unavailable", "所选端点不支持文本对话");
    }

    const pack = this.repo.activePack(state.active);
    const vis = this.options.visibilityRef();
    const real = this.bindings.realRoutes(account);
    const routes = this.bindings.catalogRoutes(account);
    const catalog = this.catalog.readAccountCatalog(account, routes);
    const catModel = catalog?.models.find((m) => m.modelId === sel.modelId);
    const localRow = this.repo.get(this.bindings.configKey(sel, account.offeringId, false));
    const commonRow = isPublicOffering(account.provider)
      ? this.repo.get(this.bindings.configKey(sel, account.offeringId, true))
      : undefined;
    const manual =
      localRow?.accountIdentity === identity(account) &&
      localRow?.document.manual?.visibilityRef === vis;
    const availableEndpoints = this.bindings.availableEndpointsFor(
      account,
      routes,
      new Set(real.map((r) => r.protocol)),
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

    if (!support.executableEndpoints.some((e) => e.protocol === sel.protocol)) {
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
    const source = this.options.connectionProviders;
    const check = () => {
      const current = this.bindings.boundAccount(routeInput);
      if (current.offeringId !== account.offeringId || identity(current) !== accountIdentity)
        settingsConflict();
    };
    const compilePlan = (route: ModelRoute): RequestPlan => {
      const plan = compileModelRequestPlan({
        providerId: account.provider,
        offeringId: account.offeringId,
        route,
        localModelId: sel.modelId,
        facts,
        parameters,
        policy,
        catalogModels,
      });
      if (route.requestRule) validateParameters(entry, plan.parameters);
      return plan;
    };
    return {
      account,
      entry,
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
      compilePlan,
      check,
      source,
      route: (envelope: CredentialEnvelope) => {
        check();
        return this.bindings.decryptedRoute(routeInput, envelope, policy).route;
      },
    };
  }
}
