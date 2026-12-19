import {
  ContractValidationError,
  operationForModelType,
  type MatchOpenRouterRequest,
  type OpenRouterCandidate,
  type SaveModelDraftRequest,
} from "@astra-conductor/contract/graph-agent";
import { AppError, matchOpenRouterModels } from "@astra-conductor/core/internal";
import { projectMatch } from "./matching.js";
import { isPublicOffering } from "./resolution.js";

import type { ModelBindings, ModelServiceOptions } from "./bindings.js";
import type { ModelCatalog } from "./catalog.js";
import type { ModelViews } from "./views.js";
export class OpenRouterMatches {
  constructor(
    private readonly options: Pick<ModelServiceOptions, "http" | "repository">,
    private readonly bindings: ModelBindings,
    private readonly catalog: ModelCatalog,
    private readonly views: ModelViews,
  ) {}
  private get repo() {
    return this.options.repository;
  }

  private readonly matched = new Map<
    string,
    { target: string; candidate: OpenRouterCandidate }
  >();
  private matchTarget(input: MatchOpenRouterRequest | SaveModelDraftRequest) {
    return JSON.stringify([
      input.instanceId,
      input.contextId,
      input.selection.providerId,
      input.selection.accountId,
      input.selection.modelId,
      input.scope,
      input.expectedSettingsRevision,
    ]);
  }

  async matchOpenRouter(input: MatchOpenRouterRequest) {
    this.bindings.settings(input);
    const account = this.bindings.validateRefSelection(input, input.selection);
    if (input.scope === "offering" && !isPublicOffering(account.provider))
      throw new ContractValidationError("自定义接入仅支持账号配置", "scope");
    if (input.operation !== operationForModelType(input.modelType))
      throw new ContractValidationError("操作与模型类型不一致", "operation");
    const snapshot = await this.catalog.readers
      .get("openrouter")
      .read(this.options.http, null, undefined, {
        maxAgeMs: 60_000,
        allowStale: false,
      });
    this.bindings.settings(input);
    this.bindings.validateRefSelection(input, input.selection);
    const detail = this.views.readModelDetail({
      providerId: account.provider,
      offeringId: account.offeringId,
      accountId: account.id,
      scope: input.scope,
      modelId: input.selection.modelId,
    });
    const entry =
      (input.selection.protocol && detail.endpointEntries[input.selection.protocol]) ||
      detail.sharedEntry;
    if (!entry) throw new AppError("not-found", "当前目录中没有该模型");
    const vendor =
      input.vendor ??
      this.repo
        .activePack()
        .byExactId.get(input.selection.modelId)
        ?.find(p => p.key === entry.presetKey)?.vendor ??
      account.provider;
    const matches = matchOpenRouterModels(
      snapshot.models,
      input.selection.modelId,
      vendor,
    );
    const candidates = matches.map(row => projectMatch(row, entry, input));
    for (const candidate of candidates) {
      this.matched.set(candidate.matchId, { candidate, target: this.matchTarget(input) });
      if (this.matched.size > 512) this.matched.delete(this.matched.keys().next().value!);
    }
    return { draftRevision: input.draftRevision, candidates };
  }

  resolveMatch(input: SaveModelDraftRequest) {
    const match = input.matchId ? this.matched.get(input.matchId) : undefined;
    if (input.matchId && (!match || match.target !== this.matchTarget(input)))
      throw new ContractValidationError("匹配上下文已变化，请重新匹配", "matchId");
    return match?.candidate;
  }
}
