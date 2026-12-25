import {
  type ModelRequestPreview,
  type ModelRequestPreviewServerTools,
  type PreviewModelRequest,
} from "@astra-conductor/contract/graph-agent";
import {
  AppError,
  compileModelRequestPlan,
  previewModelChat,
} from "@astra-conductor/core/internal";
import { settingsConflict } from "./repository.js";
import { extractEntryFacts, validateParameters } from "./resolution.js";

import { available } from "./support.js";
import type { ModelBindings, ModelServiceOptions } from "./bindings.js";
import type { ModelCatalog } from "./catalog.js";
import type { ModelViews } from "./views.js";
import type { ModelDrafts } from "./drafts.js";
export class ModelRequestPreviewService {
  constructor(
    private readonly options: Pick<
      ModelServiceOptions,
      "connectionProviders" | "credentials" | "repository"
    >,
    private readonly bindings: ModelBindings,
    private readonly catalog: ModelCatalog,
    private readonly views: ModelViews,
    private readonly drafts: ModelDrafts,
  ) {}
  private get repo() {
    return this.options.repository;
  }

  async previewRequest(input: PreviewModelRequest): Promise<ModelRequestPreview> {
    this.bindings.settings(input);
    const account = this.bindings.validateBoundSelection(
      input,
      input.selection,
      input.expectedBindingRevision,
    );
    const entry = input.draft
      ? this.repo.simulate(() => {
          const draft = input.draft!;
          if (
            draft.instanceId !== input.instanceId ||
            draft.contextId !== input.contextId ||
            draft.expectedSettingsRevision !== input.expectedSettingsRevision ||
            draft.selection.providerId !== input.selection.providerId ||
            draft.selection.accountId !== input.selection.accountId ||
            draft.selection.modelId !== input.selection.modelId
          )
            settingsConflict();
          this.drafts.applyDraft(draft, false);
          return this.views.resolveEntryForView(
            account,
            input.selection,
            draft.scope,
            input.selection.protocol,
            draft.modelType,
          );
        })
      : this.views.resolveEntryForView(
          account,
          input.selection,
          "account",
          input.selection.protocol,
        );
    available(entry.actions.preview);
    const parameters = input.draft
      ? entry.parameters
      : {
          ...input.parameters,
          thinkingEnabled:
            entry.fields.reasoningMode.value !== "none" &&
            (input.parameters.thinkingEnabled ??
              entry.parameters.thinkingEnabled ??
              true),
        };
    if (!parameters.thinkingEnabled) parameters.effort = null;
    if (input.operation !== "chat")
      throw new AppError("capability-unavailable", "媒体端点仅支持配置");
    validateParameters(entry, parameters);
    const policy = this.bindings.resolvePolicy(account.provider, account.offeringId);
    const facts = extractEntryFacts(entry);
    const catalogModels = this.catalog.catalogModelHints(account);

    let routeAccount = account;
    let route = this.bindings.resolveLocalRoute(
      account,
      input.selection.protocol,
      input.expectedBindingRevision,
      policy,
    );
    if (!route) {
      const envelope = await (this.options.credentials.loadCurrent?.(account.id) ??
        this.options.credentials.load(account.id));
      this.bindings.settings(input);
      const current = this.bindings.decryptedRoute(
        { ...input, ...input.selection },
        envelope,
        policy,
      );
      routeAccount = current.account;
      route = current.route;
    }

    if (route.requestRule) {
      const plan = compileModelRequestPlan({
        providerId: routeAccount.provider,
        offeringId: routeAccount.offeringId,
        route,
        localModelId: input.selection.modelId,
        facts,
        parameters,
        policy,
        catalogModels,
      });
      validateParameters(entry, plan.parameters);
    }

    const compiled = previewModelChat(
      routeAccount,
      route,
      input.selection.modelId,
      parameters,
      this.options.connectionProviders,
      { facts, policy, catalogModels },
    );

    const resolvedServerTools = entry.serverToolCalling;
    const serverTools: ModelRequestPreviewServerTools | undefined = resolvedServerTools
      ? {
          enabled: resolvedServerTools.enabled,
          protocol: input.selection.protocol,
          matched: resolvedServerTools.tools
            .filter(
              (
                tool,
              ): tool is typeof tool & {
                matched: true;
                activation: "automatic" | "declaration";
              } => tool.matched && tool.activation !== "unknown",
            )
            .map(tool => ({
              name: tool.name,
              ...(tool.description !== undefined
                ? { description: tool.description }
                : {}),
              ...(tool.standardName !== undefined
                ? { standardName: tool.standardName }
                : {}),
              ...(tool.label !== undefined ? { label: tool.label } : {}),
              source: tool.source,
              activation: tool.activation,
            })),
          excluded: resolvedServerTools.tools
            .filter(tool => !tool.matched)
            .map(tool => ({
              name: tool.name,
              ...(tool.description !== undefined
                ? { description: tool.description }
                : {}),
              ...(tool.standardName !== undefined
                ? { standardName: tool.standardName }
                : {}),
              ...(tool.label !== undefined ? { label: tool.label } : {}),
              source: tool.source,
              code: tool.exclusionCode ?? "disabled",
              reason: tool.exclusionReason ?? "当前协议下未生效",
            })),
        }
      : undefined;

    return {
      instanceId: input.instanceId,
      contextId: input.contextId,
      selection: input.selection,
      bindingRevision: input.expectedBindingRevision,
      settingsRevision: input.expectedSettingsRevision,
      operation: input.operation,
      method: compiled.method,
      baseUrl: compiled.baseUrl,
      relativePath: compiled.relativePath,
      upstreamModelId: compiled.upstreamModelId,
      consumedParameters: compiled.consumedParameters,
      ruleSources: compiled.ruleSources,
      headers: compiled.headers,
      body: compiled.body,
      warnings: compiled.warnings,
      ...(serverTools ? { serverTools } : {}),
    };
  }
}
