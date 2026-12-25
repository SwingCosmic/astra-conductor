import { hasAsciiControl } from "@astra-conductor/contract/common";
import { randomUUID } from "node:crypto";
import {
  ContractValidationError,
  factRole,
  modelModalities,
  operationForModelType,
  parameterApplies,
  primaryModalities,
  type ChangeModelPackRequest,
  type EditManualModelRequest,
  type EditModelOverrideRequest,
  type EndpointProtocol,
  type ModelEntryView,
  type ModelType,
  type SaveModelDraftRequest,
  type SelectPresetRequest,
  type ServerToolConfig,
  type ServerToolSource,
} from "@astra-conductor/contract/graph-agent";
import { AppError, parseRateCard, type Account } from "@astra-conductor/core/internal";
import { recordImport } from "./matching.js";
import { fetchPack, validateModelPack, type ValidatedPack } from "./pack.js";
import {
  findPendingVerificationTool,
  intersectChatProtocols,
  offeringPresetKey,
} from "./provider-presets.js";
import {
  isLayerEmpty,
  settingsConflict,
  type ModelConfigDocument,
  type StoredOverrideLayer,
} from "./repository.js";
import {
  appliedPresetFields,
  basicCardRows,
  isPublicOffering,
  priceKey,
  priceUnit,
  snapshotPreset,
  validateParameters,
} from "./resolution.js";

import { endpoint, identity } from "./support.js";
import type { ModelBindings, ModelServiceOptions } from "./bindings.js";
import type { ModelCatalog } from "./catalog.js";
import type { ModelViews } from "./views.js";
import type { ModelEndpointSelection } from "./endpoint-selection.js";
import type { OpenRouterMatches } from "./openrouter-matches.js";
function defaultLayer(): StoredOverrideLayer {
  return {
    facts: {},
    prices: [],
    parameters: {},
    revision: "",
    updatedAt: "",
  };
}

function validateDraftChanges(
  input: SaveModelDraftRequest,
  activeType: ModelType,
  targetProtocol: "shared" | EndpointProtocol,
) {
  const activeOperation = operationForModelType(activeType);
  if (input.operation !== undefined && input.operation !== activeOperation) {
    throw new ContractValidationError("操作与模型类型不一致", "operation");
  }

  if (targetProtocol !== "shared") {
    const targetEp = endpoint(targetProtocol);
    if (!targetEp.supportedModelTypes.includes(activeType)) {
      throw new ContractValidationError("模型类型与所选端点不匹配", "modelType");
    }
  }

  for (const change of input.changes) {
    if (
      change.operation === "set" &&
      (change.field === "inputModalities" || change.field === "outputModalities")
    ) {
      const values = change.value;
      if (
        !values?.length ||
        new Set(values).size !== values.length ||
        values.some(value => !modelModalities.some(item => item === value))
      )
        throw new ContractValidationError(
          "请至少选择一种有效模态，且不能重复",
          change.field,
        );
      if (
        change.field === "outputModalities" &&
        values[0] !== primaryModalities(activeType).output
      )
        throw new ContractValidationError("主输出由模型类型决定", change.field);
    }
    if (change.field === "operations" && change.operation === "set")
      throw new ContractValidationError("支持的操作由模型类型决定", "operations");
    if (change.field === "vision")
      throw new ContractValidationError("视觉输入由输入模态派生", "vision");
    if (factRole(activeType, change.field) === "hidden")
      throw new ContractValidationError("当前模型类型不适用该字段", change.field);
    if (
      change.operation === "set" &&
      change.field === "asyncMode" &&
      targetProtocol !== "shared" &&
      endpoint(targetProtocol).result === "task" &&
      change.value !== "poll"
    )
      throw new ContractValidationError(
        "任务端点的结果返回方式固定为进度查询",
        "asyncMode",
      );
  }

  for (const change of input.parameterChanges) {
    if (!parameterApplies(activeType, change.field))
      throw new ContractValidationError("当前模型类型不适用该参数", change.field);
  }

  for (const change of input.priceChanges)
    if (activeType !== "text-llm" && change.key.kind.startsWith("cache-"))
      throw new ContractValidationError("当前模型类型不适用缓存报价", "priceChanges");
  if (
    input.serverToolCalling !== undefined &&
    input.serverToolCalling !== null &&
    activeType !== "text-llm"
  ) {
    throw new ContractValidationError(
      "仅文本生成模型支持配置服务端工具调用",
      "serverToolCalling",
    );
  }
  return activeOperation;
}
export class ModelDrafts {
  constructor(
    private readonly options: Pick<
      ModelServiceOptions,
      "http" | "repository" | "visibilityRef"
    >,
    private readonly bindings: ModelBindings,
    private readonly catalog: ModelCatalog,
    private readonly views: ModelViews,
    private readonly endpoints: ModelEndpointSelection,
    private readonly matches: OpenRouterMatches,
  ) {}
  private get repo() {
    return this.options.repository;
  }

  previewModelDraft(input: SaveModelDraftRequest) {
    this.bindings.settings(input);
    const account = this.bindings.validateRefSelection(input, input.selection);
    const targetProtocol =
      input.target && input.target !== "shared" ? input.target.protocol : "shared";
    return this.repo.simulate(() => {
      this.applyDraft(input, false);
      return this.views.resolveEntryForView(
        account,
        input.selection,
        input.scope,
        targetProtocol,
        input.modelType,
      );
    });
  }

  saveModelDraft(input: SaveModelDraftRequest) {
    this.applyDraft(input, true);
    return this.catalog.getSnapshot();
  }

  applyDraft(input: SaveModelDraftRequest, notify: boolean) {
    this.bindings.settings(input);
    const account = this.bindings.validateRefSelection(input, input.selection);
    const pub = input.scope === "offering";
    if (pub && !isPublicOffering(account.provider))
      throw new AppError("validation", "自定义接入仅支持账号配置");

    const draftTarget = input.target ?? "shared";
    const targetProtocol = draftTarget === "shared" ? "shared" : draftTarget.protocol;

    this.repo.edit(input.expectedSettingsRevision, () => {
      const key = this.bindings.configKey(input.selection, account.offeringId, pub);
      const record = this.repo.get(key);
      const before = this.views.resolveEntryForView(
        account,
        input.selection,
        input.scope,
        targetProtocol,
      );

      if (before.presence === "missing" && !record) {
        const catalog = this.catalog.readAccountCatalog(account);
        const inCatalog = catalog?.models.some(
          m => m.modelId === input.selection.modelId,
        );
        if (!inCatalog) {
          throw new AppError(
            "not-found",
            pub ? "请在取样账号的当前目录中选择模型" : "请先登记或发现模型",
          );
        }
      }

      const activeType = input.modelType ?? before.modelType;
      const activeOperation = validateDraftChanges(input, activeType, targetProtocol);

      if (
        input.expectedPackRevision &&
        input.expectedPackRevision !== this.repo.state().active
      )
        settingsConflict();

      const doc: ModelConfigDocument = record ? structuredClone(record.document) : {};
      let nextModelType: ModelType | null = record?.modelType ?? null;
      if (
        input.modelType &&
        (before.modelTypes.length !== 1 || before.modelTypes[0] !== input.modelType)
      ) {
        nextModelType = input.modelType;
      }

      const layer: StoredOverrideLayer =
        targetProtocol === "shared"
          ? (doc.shared ??= defaultLayer())
          : ((doc.endpointOverrides ??= {})[targetProtocol] ??= defaultLayer());

      const plan = input.ratePlanKey ?? layer.ratePlanKey ?? before.ratePlanKey;
      if (["__proto__", "constructor", "prototype"].includes(plan))
        throw new AppError("validation", "无效的套餐编号");
      let prices = plan === "default" ? layer.prices : (layer.planPrices?.[plan] ?? []);
      const stamp = { revision: randomUUID(), updatedAt: new Date().toISOString() };
      const stamps = (layer.stamps ??= {});
      const mark = (k: string, op: string) => {
        if (op === "clear") delete stamps[k];
        else stamps[k] = stamp;
      };
      for (const c of input.changes) mark("fact:" + c.field, c.operation);
      for (const c of input.priceChanges)
        mark("price:" + plan + ":" + priceKey(c.key), c.operation);
      for (const c of input.parameterChanges) mark("parameter:" + c.field, c.operation);

      const pack = this.repo.activePack();
      if (targetProtocol !== "shared") {
        if (input.family !== undefined) {
          throw new ContractValidationError("模型家族仅可在公共配置中修改", "family");
        }
      } else if (
        input.family === undefined ||
        input.family === null ||
        !input.family.trim()
      ) {
        delete doc.family;
      } else {
        const trimmed = input.family.trim();
        if (trimmed.length > 64 || hasAsciiControl(trimmed)) {
          throw new ContractValidationError("模型家族名称无效", "family");
        }
        doc.family = pack.familyNames.get(trimmed.toLowerCase()) ?? trimmed;
      }
      const offeringDoc =
        input.scope === "account"
          ? this.repo.get(
              this.bindings.configKey(input.selection, account.offeringId, true),
            )?.document
          : undefined;
      const inheritedLayer =
        targetProtocol === "shared"
          ? offeringDoc?.shared
          : (offeringDoc?.endpointOverrides?.[targetProtocol] ?? offeringDoc?.shared);
      const targetPreset =
        input.presetKey === undefined ? before.presetKey : input.presetKey;
      if (targetPreset === null) {
        delete layer.presetKey;
        delete layer.presetSnapshot;
        if (input.presetKey === null) delete layer.presetOverRemote;
      } else if (targetPreset && (notify || input.presetKey !== undefined)) {
        const previous = layer.presetSnapshot ?? inheritedLayer?.presetSnapshot;
        const preset = pack.byKey.get(targetPreset);
        const snapshot =
          previous?.preset.key === targetPreset
            ? previous
            : preset && snapshotPreset(preset, activeOperation, pack);
        if (snapshot) {
          layer.presetKey = targetPreset;
          layer.presetSnapshot = snapshot;
          if (targetPreset === before.presetKey)
            layer.presetOverRemote ??= before.presetOverRemote;
        } else if (input.presetKey) {
          throw new AppError("validation", "该预置不支持所选模型操作");
        }
      }

      for (const c of input.changes) {
        if (c.field === "operations" && c.operation === "clear") {
          for (const g of [doc.shared, ...Object.values(doc.endpointOverrides ?? {})]) {
            if (!g) continue;
            delete g.facts.operations;
            if (g.stamps) delete g.stamps["fact:operations"];
          }
          if (!input.modelType) nextModelType = null;
          continue;
        }
        if (c.operation === "clear") delete layer.facts[c.field];
        else Object.assign(layer.facts, { [c.field]: c.value });
      }
      for (const c of input.priceChanges) {
        prices = prices.filter(p => priceKey(p) !== priceKey(c.key));
        if (c.operation === "set")
          prices.push({ ...c.key, unit: priceUnit(c.key.unit), amount: c.amount });
      }
      for (const c of input.parameterChanges) {
        if (c.operation === "clear") delete layer.parameters[c.field];
        else Object.assign(layer.parameters, { [c.field]: c.value });
      }
      if (layer.parameters.thinkingEnabled === false) layer.parameters.effort = null;
      delete (layer.parameters as { returnFullReasoning?: boolean }).returnFullReasoning;

      if (input.serverToolCalling !== undefined) {
        if (input.serverToolCalling === null) {
          delete layer.serverToolCalling;
          mark("serverToolCalling", "clear");
        } else {
          const providerPresets = this.bindings.getProviderPresets();
          const offeringAllowed = this.bindings.getPolicy(
            account.provider,
            account.offeringId,
          )?.routeConfig?.allowedProtocols;
          const shard =
            providerPresets.status === "ready"
              ? providerPresets.shardsByOffering.get(
                  offeringPresetKey(account.provider, account.offeringId),
                )
              : undefined;
          const prevByName = new Map(
            (layer.serverToolCalling?.tools ?? []).map(item => [item.name, item]),
          );
          const normalizedTools: ServerToolConfig[] = input.serverToolCalling.tools.map(
            (tool, index) => {
              const presetTool = shard?.toolsByName.get(tool.name);
              const pendingTool = findPendingVerificationTool(
                account.provider,
                account.offeringId,
                tool.name,
              );
              let source: ServerToolSource;
              if (presetTool) {
                const allowed = intersectChatProtocols(
                  presetTool.protocols,
                  offeringAllowed,
                );
                for (const p of tool.protocols) {
                  if (!allowed.includes(p)) {
                    throw new ContractValidationError(
                      `已知工具 ${tool.name} 的适用协议超出预置范围：${p}`,
                      `serverToolCalling.tools[${index}].protocols`,
                    );
                  }
                }
                source = "preset";
              } else if (pendingTool) {
                const allowed = intersectChatProtocols(
                  pendingTool.protocols,
                  offeringAllowed,
                );
                for (const p of tool.protocols) {
                  if (!allowed.includes(p)) {
                    throw new ContractValidationError(
                      `待核实工具 ${tool.name} 的适用协议超出候选范围：${p}`,
                      `serverToolCalling.tools[${index}].protocols`,
                    );
                  }
                }
                source = "preset";
              } else if (prevByName.get(tool.name)?.source === "preset") {
                source = "preset";
              } else {
                source = "manual";
              }
              return {
                name: tool.name,
                ...(tool.description !== undefined
                  ? { description: tool.description }
                  : {}),
                ...(tool.standardName !== undefined
                  ? { standardName: tool.standardName }
                  : {}),
                protocols: [...tool.protocols],
                source,
              };
            },
          );
          layer.serverToolCalling = {
            enabled: input.serverToolCalling.enabled,
            tools: normalizedTools,
          };
          mark("serverToolCalling", "set");
        }
      }

      this.updatePresetOverrides(input, account, before, targetProtocol, layer);
      this.updateDraftPrices(
        input,
        account,
        targetProtocol,
        activeOperation,
        layer,
        plan,
        prices,
        mark,
      );
      recordImport(layer, input, plan, this.matches.resolveMatch(input));
      layer.revision = stamp.revision;
      layer.updatedAt = stamp.updatedAt;

      // Apply endpoint selection if included in draft
      if (input.endpointSelection !== undefined) {
        const selected = this.endpoints.validateEndpointSelection(
          account,
          input.scope,
          input.selection.modelId,
          input.endpointSelection,
          nextModelType ?? activeType,
        );
        if (selected === null) delete doc.endpoints;
        else doc.endpoints = { mode: "custom", selected };
      } else if (nextModelType && nextModelType !== record?.modelType && doc.endpoints) {
        const compatible = doc.endpoints.selected.filter(p =>
          endpoint(p).supportedModelTypes.includes(nextModelType),
        );
        if (compatible.length) doc.endpoints = { mode: "custom", selected: compatible };
        else delete doc.endpoints;
      }

      this.repo.save(key, pub ? null : identity(account), nextModelType, doc);

      const after = this.views.resolveEntryForView(
        account,
        input.selection,
        input.scope,
        targetProtocol,
        input.modelType,
      );
      validateParameters(after, after.parameters);

      const activeLayer =
        targetProtocol === "shared"
          ? doc.shared
          : doc.endpointOverrides?.[targetProtocol];
      if (activeLayer?.presetSnapshot && notify) {
        activeLayer.presetSnapshot.applied = appliedPresetFields(
          after,
          activeLayer.presetSnapshot,
        );
        this.repo.save(key, pub ? null : identity(account), nextModelType, doc);
      }
    });
    if (notify) this.catalog.changed("model-settings");
  }

  editManualModel(input: EditManualModelRequest) {
    this.bindings.settings(input);
    const account =
      input.expectedBindingRevision && input.selection.protocol
        ? this.bindings.validateBoundSelection(
            input,
            { ...input.selection, protocol: input.selection.protocol },
            input.expectedBindingRevision,
          )
        : this.bindings.validateRefSelection(input, input.selection);
    if (
      input.change.operation === "upsert" &&
      this.bindings.getPolicy(account.provider, account.offeringId)
        ?.requiresEndpointDeclaration
    )
      throw new ContractValidationError("此接入点仅支持目录已声明的端点", "endpoints");

    this.repo.edit(input.expectedSettingsRevision, () => {
      const key = this.bindings.configKey(input.selection, account.offeringId, false);
      const record = this.repo.get(key);
      const doc: ModelConfigDocument = record ? structuredClone(record.document) : {};
      let nextModelType: ModelType | null = record?.modelType ?? null;

      if (input.change.operation === "remove") {
        delete doc.displayName;
        delete doc.manual;
        // Clear type confirmation that was created purely for manual registration
        nextModelType = null;
        if (isLayerEmpty(doc.shared) && !doc.endpointOverrides) {
          delete doc.endpoints;
        }
      } else {
        const ep = input.selection.protocol
          ? endpoint(input.selection.protocol)
          : undefined;
        const confirmedType = input.change.modelType ?? ep?.modelType ?? nextModelType;
        if (ep && confirmedType && !ep.supportedModelTypes.includes(confirmedType)) {
          throw new ContractValidationError("模型类型与所选端点不匹配", "modelType");
        }
        if (confirmedType && input.change.modelOperation) {
          if (input.change.modelOperation !== operationForModelType(confirmedType)) {
            throw new ContractValidationError("操作与模型类型不一致", "modelOperation");
          }
        }
        doc.displayName = input.change.displayName;
        doc.manual = {
          visibilityRef: this.options.visibilityRef(),
          registeredAt: record?.document.manual?.registeredAt ?? new Date().toISOString(),
        };
        nextModelType = confirmedType ?? null;

        if (input.endpointSelection !== undefined) {
          const selected = this.endpoints.validateEndpointSelection(
            account,
            "account",
            input.selection.modelId,
            input.endpointSelection,
            nextModelType,
          );
          if (selected === null) delete doc.endpoints;
          else doc.endpoints = { mode: "custom", selected };
        } else if (ep) {
          const catalog = this.catalog.readAccountCatalog(account);
          const inCatalog = catalog?.models.some(
            m =>
              m.modelId === input.selection.modelId &&
              Object.hasOwn(m.observedBy, ep.protocolFamily),
          );
          if (!inCatalog) {
            const existingSelected = doc.endpoints?.selected ?? [];
            if (!existingSelected.includes(ep.protocol)) {
              doc.endpoints = {
                mode: "custom",
                selected: [...existingSelected, ep.protocol],
              };
            }
          }
        }
      }

      this.repo.save(key, identity(account), nextModelType, doc);
    });
    this.catalog.changed("model-settings");
    return this.catalog.getSnapshot();
  }

  editModelOverrides(input: EditModelOverrideRequest) {
    return this.saveModelDraft({
      ...input,
      target: { protocol: input.selection.protocol },
      scope: "account",
      parameterChanges: [],
    });
  }

  selectPreset(input: SelectPresetRequest) {
    return this.saveModelDraft({
      ...input,
      target: { protocol: input.selection.protocol },
      scope: "account",
      changes: [],
      priceChanges: [],
      parameterChanges: [],
    });
  }

  async changeModelPack(input: ChangeModelPackRequest) {
    this.bindings.settings(input);
    let pack: ValidatedPack | undefined;
    if (input.action === "import") pack = validateModelPack(input.pack);
    else if (input.action === "update") {
      const url = process.env.GRAPH_AGENT_MODEL_PACK_URL;
      if (!url) throw new AppError("capability-unavailable", "管理员尚未配置预置更新源");
      pack = await fetchPack(url, this.options.http.fetch.bind(this.options.http));
    }
    this.bindings.settings(input);
    this.repo.edit(input.expectedSettingsRevision, () => this.repo.activate(pack));
    this.catalog.changed("model-settings");
    return this.catalog.getSnapshot();
  }

  private updatePresetOverrides(
    input: SaveModelDraftRequest,
    account: Account,
    before: ModelEntryView,
    targetProtocol: "shared" | EndpointProtocol,
    layer: StoredOverrideLayer,
  ) {
    const presetChanged =
      input.presetKey !== undefined && before.presetKey !== input.presetKey;
    if (presetChanged && (input.applyPresetOverRemote || input.presetOverRemote))
      throw new AppError("validation", "更换参考型号的保存不能同时提交覆盖远端目录");
    if (presetChanged) {
      delete layer.presetOverRemote;
      if (input.scope === "offering") {
        for (const row of this.repo.listAccountConfigs(
          account.provider,
          account.offeringId,
          input.selection.modelId,
        )) {
          const targetLayer =
            targetProtocol === "shared"
              ? row.document.shared
              : row.document.endpointOverrides?.[targetProtocol];
          if (!targetLayer || targetLayer.presetKey || !targetLayer.presetOverRemote)
            continue;
          delete targetLayer.presetOverRemote;
          this.repo.save(
            {
              providerId: row.providerId,
              offeringId: row.offeringId,
              modelId: row.modelId,
              accountId: row.accountId,
            },
            row.accountIdentity,
            row.modelType,
            row.document,
          );
        }
      }
    } else if (input.presetOverRemote) {
      layer.presetOverRemote = [
        ...new Set(input.presetOverRemote.filter(field => field !== "operations")),
      ];
    } else if (input.applyPresetOverRemote && before.presetKey) {
      const chosen = new Set(before.presetOverRemote);
      for (const field of Object.keys(before.presetOverRemoteOptions)) {
        if (
          !Object.hasOwn(before.accountOverrides.facts, field) &&
          !Object.hasOwn(before.offeringOverrides.facts, field)
        )
          chosen.add(field);
      }
      layer.presetOverRemote = [...chosen];
    }
  }

  private updateDraftPrices(
    input: SaveModelDraftRequest,
    account: Account,
    targetProtocol: "shared" | EndpointProtocol,
    activeOperation: ReturnType<typeof operationForModelType>,
    layer: StoredOverrideLayer,
    plan: string,
    prices: StoredOverrideLayer["prices"],
    mark: (key: string, operation: string) => void,
  ) {
    if (input.ratePlanKey !== undefined) {
      if (["__proto__", "constructor", "prototype"].includes(input.ratePlanKey))
        throw new AppError("validation", "无效的套餐编号");
      layer.ratePlanKey = input.ratePlanKey;
    }
    if (input.rateCard !== undefined) {
      mark("card:" + plan, "set");
      const refs = (layer.cardRefs ??= {});
      if (input.rateCard === null) {
        delete refs[plan];
        if (!Object.keys(refs).length) delete layer.cardRefs;
      } else {
        const card = parseRateCard(input.rateCard);
        const cardScope = card.scope;
        if (
          cardScope &&
          (cardScope.providerId !== account.provider ||
            cardScope.offeringId !== account.offeringId ||
            cardScope.operation !== activeOperation ||
            (targetProtocol !== "shared" &&
              cardScope.protocol &&
              cardScope.protocol !== targetProtocol) ||
            (cardScope.upstreamModelId &&
              cardScope.upstreamModelId !== input.selection.modelId) ||
            (cardScope.planKey && cardScope.planKey !== plan))
        )
          throw new AppError("validation", "价卡声明的渠道或操作与当前绑定不符");
        const previous = this.repo.card(refs[plan]);
        for (const { key: priceKeyValue, line, index } of basicCardRows(card)) {
          const id = priceKey(priceKeyValue);
          const own = prices.find(p => priceKey(p) === id);
          if (!own || input.priceChanges.some(c => priceKey(c.key) === id)) continue;
          if (own.amount !== line.amount) {
            prices = prices.filter(p => priceKey(p) !== id);
            mark("price:" + plan + ":" + id, "clear");
          } else if (previous) {
            const original = basicCardRows(previous).find(r => priceKey(r.key) === id);
            if (original)
              card.chargeLines[index] = { ...line, amount: original.line.amount };
          }
        }
        refs[plan] = this.repo.saveCard(card);
      }
    }

    if (plan === "default") layer.prices = prices;
    else if (prices.length) (layer.planPrices ??= {})[plan] = prices;
    else if (layer.planPrices) {
      delete layer.planPrices[plan];
      if (!Object.keys(layer.planPrices).length) delete layer.planPrices;
    }
  }
}
