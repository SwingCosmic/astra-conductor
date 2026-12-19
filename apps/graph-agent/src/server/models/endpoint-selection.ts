import {
  ContractValidationError,
  type EndpointProtocol,
  type ModelType,
  type ReadEndpointSelectionRequest,
  type SaveEndpointSelectionRequest,
} from "@astra-conductor/contract/graph-agent";
import { type Account } from "@astra-conductor/core/internal";
import { computeModelEndpointSupport } from "./aggregation.js";
import { type ModelConfigDocument } from "./repository.js";
import { isPublicOffering } from "./resolution.js";

import { identity } from "./support.js";
import type { ModelBindings, ModelServiceOptions } from "./bindings.js";
import type { ModelCatalog } from "./catalog.js";
import type { ModelViews } from "./views.js";
export class ModelEndpointSelection {
  constructor(
    private readonly options: Pick<ModelServiceOptions, "repository">,
    private readonly bindings: ModelBindings,
    private readonly catalog: ModelCatalog,
    private readonly views: ModelViews,
  ) {}
  private get repo() {
    return this.options.repository;
  }

  readEndpointSelection(input: ReadEndpointSelectionRequest) {
    const account = this.bindings.visibleAccount(input);
    if (
      account.provider !== input.providerId ||
      (input.scope === "offering" && !isPublicOffering(account.provider))
    )
      throw new ContractValidationError("接入点与账号不匹配", "endpoints");
    const detail = this.views.readModelDetail({
      providerId: account.provider,
      offeringId: account.offeringId,
      accountId: account.id,
      scope: input.scope,
      modelId: input.modelId,
    });
    return detail.endpointSupport;
  }

  validateEndpointSelection(
    account: Account,
    scope: "account" | "offering",
    modelId: string,
    choice: SaveEndpointSelectionRequest["choice"],
    forcedModelType?: ModelType | null,
  ): EndpointProtocol[] | null {
    if (choice === null) return null;
    const routes = this.bindings.catalogRoutes(account);
    const real = new Set(this.bindings.realRoutes(account).map(r => r.protocol));
    const availableEndpoints = this.bindings.availableEndpointsFor(account, routes, real);
    const detail = this.views.readModelDetail({
      providerId: account.provider,
      offeringId: account.offeringId,
      accountId: account.id,
      scope,
      modelId,
    });
    const activeType = forcedModelType ?? detail.modelType;
    const batchSupported =
      detail.sharedEntry?.fields.batchSupported.value === "supported";
    const support = computeModelEndpointSupport({
      modelType: activeType,
      batchSupported,
      availableEndpoints,
      manual: detail.presence.includes("manual"),
      scope,
    });
    if (!choice.endpoints.length) {
      throw new ContractValidationError("至少选择一个协议端点", "endpoints");
    }
    for (const protocol of choice.endpoints) {
      if (!support.compatibleEndpoints.some(ep => ep.protocol === protocol)) {
        throw new ContractValidationError(
          "所选协议端点与模型类型或接入点不兼容",
          "endpoints",
        );
      }
    }
    return [...choice.endpoints];
  }

  saveEndpointSelection(input: SaveEndpointSelectionRequest) {
    this.bindings.settings(input);
    const account = this.bindings.visibleAccount(input);
    const pub = input.scope === "offering";
    if (
      account.provider !== input.providerId ||
      (pub && !isPublicOffering(account.provider))
    )
      throw new ContractValidationError("接入点与账号不匹配", "endpoints");
    this.repo.edit(input.expectedSettingsRevision, () => {
      const selected = this.validateEndpointSelection(
        account,
        input.scope,
        input.modelId,
        input.choice,
      );
      const key = this.bindings.configKey(input, account.offeringId, pub);
      const existing = this.repo.get(key);
      const doc: ModelConfigDocument = existing ? structuredClone(existing.document) : {};
      if (selected === null) {
        delete doc.endpoints;
      } else {
        doc.endpoints = { mode: "custom", selected };
      }
      this.repo.save(
        key,
        pub ? null : identity(account),
        existing?.modelType ?? null,
        doc,
      );
    });
    this.catalog.changed("model-settings");
    return this.catalog.getSnapshot();
  }
}
