import { modelDisplayName } from "../../model-family.js";
import { checkParameterValues } from "./parameters.js";
import { entryQuotes } from "./quotes.js";
import { resolveModelTypeEvidence, type ModelTypeEvidence } from "./type-evidence.js";
import { effectiveFactsForFamily } from "./aggregation.js";
import { createHash } from "node:crypto";
import {
  ContractValidationError,
  modelEndpointDescriptor,
  factRole,
  operationForModelType,
  primaryModalities,
  type EndpointProtocol,
  type FieldSource,
  type ModelType,
} from "@astra-conductor/contract/common";
import {
  isNativeChatProtocol,
  type ActionAvailability,
  type ModelEntryView,
  type ModelEndpointDescriptor,
  type ModelFacts,
  type ModelOverrides,
  type ModelParameters,
  type ModelSelection,
  type NativeChatProtocol,
  type ProviderOperation,
  type RateCard,
  type ResolvedServerToolEntry,
  type ServerToolCallingConfig,
  type ServerToolCallingView,
  type ServerToolEffectiveLayer,
  type ServerToolSource,
  type ModelPriceField,
  type ModelPriceKey,
} from "@astra-conductor/contract/graph-agent";
import {
  matchPreset,
  type PackPreset,
  type PresetSnapshot,
  type ValidatedPack,
} from "./pack.js";
import {
  bundledProviderPresets,
  evaluatePresetToolForContext,
  findPendingVerificationTool,
  intersectChatProtocols,
  offeringPresetKey,
  resolveServerToolCandidates,
  type ProviderPresetsRegistry,
} from "./provider-presets.js";
import {
  applyPolicyChain,
  getBuiltInModelPolicy,
  isCustomProviderId,
  providerCatalog,
  protocolRegistry,
  resolveModelFacts,
  type ChatAvailabilityContext,
  type ModelFactLayer,
  type ProviderOfferingModelPolicy,
  type ProviderRegistry,
} from "@astra-conductor/core/internal";
import type {
  ModelState,
  ConfigRow,
  GraphModelRepository,
  StoredAccountCatalog,
  StoredCatalogModel,
  StoredOverrideLayer,
} from "./repository.js";

export interface ProjectEntryPolicyContext {
  readonly policy?: ProviderOfferingModelPolicy | null;
  readonly registry?: ProviderRegistry;
  readonly templateKind?: "generic" | "new-api";
}

export function extractEntryFacts(entry: ModelEntryView): Partial<ModelFacts> {
  const facts: Partial<ModelFacts> = {};
  for (const [key, field] of Object.entries(entry.fields) as [
    keyof ModelFacts,
    ModelEntryView["fields"][keyof ModelFacts],
  ][]) {
    if (field.value !== null && field.value !== undefined) {
      Object.assign(facts, { [key]: field.value });
    }
  }
  return facts;
}

const none: ModelParameters = {
  maxOutputTokens: null,
  contextWindow: null,
  effort: null,
};
export const enabled = { state: "enabled" } as const;
export const disabled = (reason: string) => ({ state: "disabled", reason }) as const;
export const scopeKey = (op: string, profile: string) => JSON.stringify([op, profile]);
export function isPublicOffering(provider: string) {
  return !isCustomProviderId(provider) && provider !== "compatible-api-key";
}
export function priceUnit(unit: string) {
  return /^(million[- ]tokens|1m\s*tokens|1,?000,?000\s*tokens)$/i.test(unit.trim())
    ? "1M tokens"
    : unit;
}
export function priceKey(key: ModelPriceKey) {
  return JSON.stringify([
    key.kind,
    key.currency,
    priceUnit(key.unit),
    key.tier,
    key.durationSeconds,
  ]);
}
function quoteDigest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
/** Pick the unique base line for each token meter. Additional lines and conditional rules retain their own prices. */
export function basicCardRows(card: RateCard) {
  const meters: Record<string, ModelPriceKey["kind"]> = {
    uncachedInputTokens: "input",
    outputTokens: "output",
    cachedInputTokens: "cache-read",
    cacheWriteTokens: "cache-write",
  };
  const eligible = card.chargeLines.flatMap((line, index) => {
    const kind = Object.hasOwn(meters, line.meter) ? meters[line.meter] : undefined;
    if (!kind || line.per.quantity !== 1_000_000 || line.per.unit !== "tokens") return [];
    return [
      {
        index,
        line,
        key: {
          kind,
          currency: card.currency,
          unit: "1M tokens",
          tier: null,
          durationSeconds: null,
        } satisfies ModelPriceKey,
      },
    ];
  });
  return eligible.filter(row => {
    const same = eligible.filter(other => other.key.kind === row.key.kind);
    return same.length === 1 || row.line.lineId === row.key.kind;
  });
}
function applyBasicPrices(card: RateCard, prices: ModelPriceField[]): RateCard {
  const chargeLines = card.chargeLines.slice();
  for (const { index, key, line } of basicCardRows(card)) {
    const price = prices.find(p => priceKey(p.key) === priceKey(key));
    if (price && line.amount !== price.amount.value)
      chargeLines[index] = { ...line, amount: price.amount.value };
  }
  if (chargeLines.every((l, i) => l === card.chargeLines[i])) return card;
  return { ...card, chargeLines, revision: quoteDigest([card.revision, chargeLines]) };
}
function baseCard(prices: ModelPriceField[], id: string): RateCard | null {
  const lines = prices.filter(
    p =>
      priceUnit(p.key.unit) === "1M tokens" &&
      p.key.tier === null &&
      (p.key.durationSeconds === null ||
        p.key.kind === "cache-read" ||
        p.key.kind === "cache-write"),
  );
  if (
    !lines.length ||
    !/^[A-Z]{3}$/.test(lines[0].key.currency) ||
    new Set(lines.map(l => l.key.currency)).size !== 1
  )
    return null;
  for (const kind of ["input", "output"] as const) {
    if (!lines.some(p => p.key.kind === kind))
      lines.push({
        key: {
          kind,
          currency: lines[0].key.currency,
          unit: "1M tokens",
          tier: null,
          durationSeconds: null,
        },
        amount: { value: null, source: null },
      });
  }
  const meters = {
    input: "uncachedInputTokens",
    output: "outputTokens",
    "cache-read": "cachedInputTokens",
    "cache-write": "cacheWriteTokens",
  };
  return {
    rateCardId: id,
    revision: quoteDigest(lines),
    currency: lines[0].key.currency,
    chargeLines: lines.map(p => ({
      lineId:
        p.key.durationSeconds === null
          ? p.key.kind
          : p.key.kind + "-" + p.key.durationSeconds + "s",
      meter:
        p.key.durationSeconds === null
          ? meters[p.key.kind]
          : meters[p.key.kind] + "." + p.key.durationSeconds + "s",
      amount: p.amount.value,
      per: { quantity: 1_000_000, unit: "tokens" },
    })),
    entitlements: [],
    overrides: [],
  };
}
/** 预置经系列参考继承到某项操作上的事实及其来源型号；没有继承规则时返回 undefined。 */
function seriesFacts(
  preset: PackPreset | undefined,
  operation: ProviderOperation,
  pack: ValidatedPack,
) {
  if (!preset?.inherit) return undefined;
  const parent = pack.byKey.get(preset.inherit.presetKey);
  const inherited = parent?.capabilities.find(c => c.operation === operation);
  if (!parent || !inherited) return undefined;
  const facts = Object.fromEntries(
    preset.inherit.fields
      .filter(k => Object.hasOwn(inherited.facts, k))
      .map(k => [k, inherited.facts[k]]),
  ) as Partial<ModelFacts>;
  return { revision: parent.revision, checkedAt: parent.checkedAt, facts };
}
export function snapshotPreset(
  preset: PackPreset,
  operation: ProviderOperation,
  pack: ValidatedPack,
): PresetSnapshot | undefined {
  const cap = preset.capabilities.find(c => c.operation === operation);
  if (!cap) return undefined;
  const series = seriesFacts(preset, operation, pack);
  return {
    preset,
    series,
    template: pack.templates.get(cap.parameterTemplateRef)!,
    cards: cap.rateCardRefs.map(
      ref => pack.rates.get(JSON.stringify([ref.rateCardId, ref.revision]))!,
    ),
    applied: { facts: [], parameters: [], prices: [], ratePlans: [] },
  };
}

export function appliedPresetFields(
  entry: ModelEntryView,
  snapshot: PresetSnapshot,
): PresetSnapshot["applied"] {
  return {
    facts: Object.entries(entry.fields)
      .filter(([, field]) => field.source?.kind === "preset")
      .map(([key]) => key),
    parameters: Object.entries(entry.parameterSources)
      .filter(([, source]) => source === "preset")
      .map(([key]) => key),
    prices: entry.prices
      .filter(row => row.amount.source?.kind === "preset")
      .map(row => priceKey(row.key)),
    ratePlans: Object.entries(entry.rateCards)
      .filter(
        ([key, card]) =>
          !entry.accountOverrides.rateCards?.[key] &&
          !entry.offeringOverrides.rateCards?.[key] &&
          snapshot.cards.some(
            c => c.rateCardId === card.rateCardId && c.revision === card.revision,
          ),
      )
      .map(([key]) => key),
  };
}

const factKeys = Object.keys(resolveModelFacts([]).fields) as (keyof ModelFacts)[];

function mergeOverrideLayers(
  repo: GraphModelRepository,
  ratePlanKey: string,
  base?: StoredOverrideLayer,
  override?: StoredOverrideLayer,
): ModelOverrides {
  const rateCards: Record<string, RateCard> = {};
  for (const layer of [base, override]) {
    for (const [k, ref] of Object.entries(layer?.cardRefs ?? {})) {
      const card = repo.card(ref);
      if (card) rateCards[k] = card;
    }
  }
  const layerPrices = (layer?: StoredOverrideLayer) =>
    ratePlanKey === "default"
      ? (layer?.prices ?? [])
      : (layer?.planPrices?.[ratePlanKey] ?? []);
  const priceMap = new Map<string, ModelOverrides["prices"][number]>();
  for (const p of [...layerPrices(base), ...layerPrices(override)]) {
    priceMap.set(priceKey(p), p);
  }
  const importSources =
    base?.importSources || override?.importSources
      ? { ...(base?.importSources ?? {}), ...(override?.importSources ?? {}) }
      : undefined;
  const presetOverRemote = override?.presetOverRemote ?? base?.presetOverRemote;
  const chosenPlan = override?.ratePlanKey ?? base?.ratePlanKey;
  const serverToolCalling = override?.serverToolCalling ?? base?.serverToolCalling;
  return {
    ...(importSources && Object.keys(importSources).length ? { importSources } : {}),
    facts: { ...(base?.facts ?? {}), ...(override?.facts ?? {}) },
    prices: [...priceMap.values()],
    parameters: { ...(base?.parameters ?? {}), ...(override?.parameters ?? {}) },
    ...(serverToolCalling !== undefined ? { serverToolCalling } : {}),
    presetKey: override?.presetKey ?? base?.presetKey,
    ...(presetOverRemote !== undefined ? { presetOverRemote } : {}),
    ratePlanKey: chosenPlan,
    rateCards,
    rateCard: Object.hasOwn(rateCards, chosenPlan ?? "default")
      ? rateCards[chosenPlan ?? "default"]
      : undefined,
  };
}

function resolveServerToolCallingView(input: {
  providerId: string;
  offeringId: string;
  modelId: string;
  regionId?: string;
  effectiveModelType: ModelType;
  targetProtocol?: EndpointProtocol;
  scope: "account" | "offering";
  localShared?: StoredOverrideLayer;
  localEp?: StoredOverrideLayer;
  commonShared?: StoredOverrideLayer;
  commonEp?: StoredOverrideLayer;
  providerPresets: ProviderPresetsRegistry;
  offeringAllowedProtocols?: readonly EndpointProtocol[];
  compatibleProtocols?: readonly EndpointProtocol[];
  enabledProtocols?: ReadonlySet<EndpointProtocol>;
}): ServerToolCallingView {
  const {
    providerId,
    offeringId,
    modelId,
    regionId,
    effectiveModelType,
    targetProtocol,
    scope,
    localShared,
    localEp,
    commonShared,
    commonEp,
    providerPresets,
    offeringAllowedProtocols,
    compatibleProtocols,
    enabledProtocols,
  } = input;

  const offeringChatProtocols = offeringAllowedProtocols
    ? offeringAllowedProtocols.filter((p): p is NativeChatProtocol =>
        isNativeChatProtocol(p),
      )
    : undefined;
  const compatibleChatProtocols = compatibleProtocols
    ? compatibleProtocols.filter((p): p is NativeChatProtocol => isNativeChatProtocol(p))
    : undefined;
  const rawAvailableProtocols = offeringChatProtocols?.length
    ? compatibleChatProtocols?.length
      ? offeringChatProtocols.filter(p => compatibleChatProtocols.includes(p))
      : offeringChatProtocols
    : (compatibleChatProtocols ?? []);
  const availableProtocols: NativeChatProtocol[] = [
    ...new Set(
      rawAvailableProtocols.length
        ? rawAvailableProtocols
        : (offeringChatProtocols ?? []),
    ),
  ];

  const searchOrder: Array<{
    layer: StoredOverrideLayer | undefined;
    effectiveLayer: Exclude<ServerToolEffectiveLayer, "default" | "preset">;
    scope: "account" | "offering";
  }> = targetProtocol
    ? [
        { layer: localEp, effectiveLayer: "account-endpoint", scope: "account" },
        { layer: localShared, effectiveLayer: "account-shared", scope: "account" },
        { layer: commonEp, effectiveLayer: "offering-endpoint", scope: "offering" },
        { layer: commonShared, effectiveLayer: "offering-shared", scope: "offering" },
      ]
    : [
        { layer: localShared, effectiveLayer: "account-shared", scope: "account" },
        { layer: commonShared, effectiveLayer: "offering-shared", scope: "offering" },
      ];

  let chosen:
    | {
        config: ServerToolCallingConfig;
        layer: StoredOverrideLayer;
        effectiveLayer: Exclude<ServerToolEffectiveLayer, "default" | "preset">;
        scope: "account" | "offering";
      }
    | undefined;
  for (const item of searchOrder) {
    if (item.layer?.serverToolCalling !== undefined) {
      chosen = {
        config: item.layer.serverToolCalling,
        layer: item.layer,
        effectiveLayer: item.effectiveLayer,
        scope: item.scope,
      };
      break;
    }
  }

  const candidates =
    effectiveModelType === "text-llm"
      ? resolveServerToolCandidates({
          registry: providerPresets,
          providerId,
          offeringId,
          modelId,
          regionId,
          protocol: targetProtocol,
          offeringAllowedProtocols,
        })
      : {
          status: providerPresets.status,
          ...(providerPresets.status === "unavailable"
            ? { unavailableReason: providerPresets.reason }
            : { revision: providerPresets.revision }),
          verified: [],
          pendingVerification: [],
        };

  const usePresetDefault =
    !chosen && effectiveModelType === "text-llm" && candidates.verified.length > 0;

  const effectiveConfig: ServerToolCallingConfig = chosen
    ? chosen.config
    : usePresetDefault
      ? {
          enabled: true,
          tools: candidates.verified.map(item => ({
            name: item.name,
            description: item.label,
            ...(item.standardName !== undefined
              ? { standardName: item.standardName }
              : {}),
            protocols: [...item.protocols],
            source: "preset" as const,
          })),
        }
      : {
          enabled: false,
          tools: [],
        };

  const source: FieldSource | null = chosen
    ? (() => {
        const stamp = chosen.layer.stamps?.["serverToolCalling"] ?? chosen.layer;
        return {
          kind: "user",
          scope: chosen.scope,
          revision: stamp.revision,
          checkedAt: stamp.updatedAt,
          referenceUrl: null,
        };
      })()
    : usePresetDefault
      ? {
          kind: "preset",
          revision: candidates.revision ?? "1",
          checkedAt: null,
          referenceUrl: candidates.verified[0]?.referenceUrls[0] ?? null,
        }
      : null;

  const effectiveLayer: ServerToolEffectiveLayer = chosen
    ? chosen.effectiveLayer
    : usePresetDefault
      ? "preset"
      : "default";

  const hasOwnOverride =
    scope === "offering"
      ? Boolean(
          targetProtocol
            ? commonEp?.serverToolCalling !== undefined
            : commonShared?.serverToolCalling !== undefined,
        )
      : Boolean(
          targetProtocol
            ? localEp?.serverToolCalling !== undefined
            : localShared?.serverToolCalling !== undefined,
        );

  const shard =
    providerPresets.status === "ready"
      ? providerPresets.shardsByOffering.get(offeringPresetKey(providerId, offeringId))
      : undefined;

  const tools: ResolvedServerToolEntry[] = effectiveConfig.tools.map(tool => {
    const presetTool = shard?.toolsByName.get(tool.name);
    const pendingTool = findPendingVerificationTool(providerId, offeringId, tool.name);
    const resolvedSource: ServerToolSource =
      presetTool || pendingTool ? "preset" : (tool.source ?? "manual");
    const label = presetTool?.label ?? pendingTool?.label;
    const description = tool.description ?? label;
    const activation: ResolvedServerToolEntry["activation"] = presetTool
      ? presetTool.activation
      : pendingTool
        ? pendingTool.activation
        : resolvedSource === "preset"
          ? "unknown"
          : "automatic";

    const base = {
      name: tool.name,
      ...(description !== undefined ? { description } : {}),
      ...(tool.standardName !== undefined ? { standardName: tool.standardName } : {}),
      ...(label !== undefined ? { label } : {}),
      protocols: [...tool.protocols],
      source: resolvedSource,
      activation,
    };

    if (effectiveModelType !== "text-llm") {
      return {
        ...base,
        matched: false,
        activeProtocols: [],
        exclusionCode: "non-chat-model",
        exclusionReason: "当前模型类型不支持服务端工具调用",
      };
    }
    if (!effectiveConfig.enabled) {
      return {
        ...base,
        matched: false,
        activeProtocols: [],
        exclusionCode: "disabled",
        exclusionReason: "服务端工具调用开关已关闭",
      };
    }
    if (resolvedSource === "preset" && providerPresets.status === "unavailable") {
      return {
        ...base,
        matched: false,
        activeProtocols: [],
        exclusionCode: "preset-unavailable",
        exclusionReason: "供应商预置清单暂不可用，依赖该预置的工具暂停生效",
      };
    }
    if (pendingTool) {
      return {
        ...base,
        matched: false,
        activeProtocols: [],
        exclusionCode: "pending-verification",
        exclusionReason: pendingTool.unverifiedReason,
      };
    }
    if (resolvedSource === "preset" && !presetTool) {
      return {
        ...base,
        matched: false,
        activeProtocols: [],
        exclusionCode: "preset-removed",
        exclusionReason: "原供应商预置已下架，待核实",
      };
    }
    let presetAllowed: readonly NativeChatProtocol[];
    if (presetTool) {
      const evaluated = evaluatePresetToolForContext(presetTool, {
        modelId,
        regionId,
        offeringAllowedProtocols,
      });
      if (evaluated.status === "model-mismatch") {
        return {
          ...base,
          matched: false,
          activeProtocols: [],
          exclusionCode: "model-mismatch",
          exclusionReason: evaluated.reason,
        };
      }
      if (evaluated.status === "region-mismatch") {
        return {
          ...base,
          matched: false,
          activeProtocols: [],
          exclusionCode: "region-mismatch",
          exclusionReason: evaluated.reason,
        };
      }
      presetAllowed = evaluated.protocols;
    } else {
      presetAllowed = offeringAllowedProtocols
        ? tool.protocols.filter(p => offeringAllowedProtocols.includes(p))
        : [...tool.protocols];
    }

    if (targetProtocol) {
      if (!isNativeChatProtocol(targetProtocol)) {
        return {
          ...base,
          matched: false,
          activeProtocols: [],
          exclusionCode: "protocol-mismatch",
          exclusionReason: "当前端点不支持服务端工具调用",
        };
      }
      if (!tool.protocols.includes(targetProtocol)) {
        const labels = tool.protocols
          .map(p => modelEndpointDescriptor(p).label)
          .join("、");
        return {
          ...base,
          matched: false,
          activeProtocols: [],
          exclusionCode: "protocol-mismatch",
          exclusionReason: `仅适用于 ${labels}，不适用于当前协议`,
        };
      }
      if (!presetAllowed.includes(targetProtocol)) {
        return {
          ...base,
          matched: false,
          activeProtocols: [],
          exclusionCode: "protocol-mismatch",
          exclusionReason: "当前协议不在预置或接入点允许范围内",
        };
      }
      if (enabledProtocols && !enabledProtocols.has(targetProtocol)) {
        return {
          ...base,
          matched: false,
          activeProtocols: [],
          exclusionCode: "protocol-disabled",
          exclusionReason: "当前协议端点已停用",
        };
      }
      return {
        ...base,
        matched: true,
        activeProtocols: [targetProtocol],
      };
    }

    const allowedSelected = tool.protocols.filter(p => presetAllowed.includes(p));
    const active = enabledProtocols
      ? allowedSelected.filter(p => enabledProtocols.has(p))
      : allowedSelected;
    if (active.length === 0) {
      if (allowedSelected.length > 0 && enabledProtocols) {
        return {
          ...base,
          matched: false,
          activeProtocols: [],
          exclusionCode: "protocol-disabled",
          exclusionReason: "所选适用协议端点当前均已停用",
        };
      }
      return {
        ...base,
        matched: false,
        activeProtocols: [],
        exclusionCode: "protocol-mismatch",
        exclusionReason: "所选适用协议不在当前接入点允许范围内",
      };
    }
    return {
      ...base,
      matched: true,
      activeProtocols: active,
    };
  });

  return {
    enabled: effectiveConfig.enabled,
    tools,
    source,
    effectiveLayer,
    hasOwnOverride,
    availableProtocols,
    presetsStatus: candidates.status,
    ...(candidates.unavailableReason !== undefined
      ? { presetsUnavailableReason: candidates.unavailableReason }
      : {}),
    ...(candidates.revision !== undefined
      ? { presetsRevision: candidates.revision }
      : {}),
    presets: [...candidates.verified, ...candidates.pendingVerification],
  };
}

export function projectEntry(
  repo: GraphModelRepository,
  selection: ModelSelection,
  offeringId: string,
  ep: ModelEndpointDescriptor,
  visibilityRef: string,
  access: ActionAvailability,
  local?: ConfigRow,
  common?: ConfigRow,
  catalogModel?: StoredCatalogModel,
  catalog?: StoredAccountCatalog,
  state: ModelState = repo.state(),
  policyContext?: ProjectEntryPolicyContext,
  options?: {
    target?: "shared" | EndpointProtocol;
    forcedModelType?: ModelType;
    scope?: "account" | "offering";
    regionId?: string;
    providerPresets?: ProviderPresetsRegistry;
    compatibleProtocols?: readonly EndpointProtocol[];
    enabledProtocols?: ReadonlySet<EndpointProtocol>;
  },
): ModelEntryView {
  const target = options?.target ?? ep.protocol;
  const targetProtocol = target === "shared" ? undefined : target;
  const pack = repo.activePack(state.active);
  const policy =
    policyContext?.policy !== undefined
      ? policyContext.policy
      : policyContext?.registry
        ? policyContext.registry.getModelPolicy({
            providerId: selection.providerId,
            offeringId,
            templateKind: policyContext.templateKind,
          })
        : getBuiltInModelPolicy({
            providerId: selection.providerId,
            offeringId,
            templateKind: policyContext?.templateKind,
          });
  const providerDescriptor =
    policyContext?.registry?.getDescriptor(selection.providerId) ??
    providerCatalog.find(item => item.provider === selection.providerId);
  const offeringDescriptor = providerDescriptor?.offerings.find(
    item => item.id === offeringId,
  );
  const matchesVendor = (vendor: string) =>
    vendor.toLowerCase() === selection.providerId.toLowerCase();

  const localShared = local?.document.shared;
  const localEp = targetProtocol
    ? local?.document.endpointOverrides?.[targetProtocol]
    : undefined;
  const commonShared = common?.document.shared;
  const commonEp = targetProtocol
    ? common?.document.endpointOverrides?.[targetProtocol]
    : undefined;

  const ratePlanKey =
    localEp?.ratePlanKey ??
    localShared?.ratePlanKey ??
    commonEp?.ratePlanKey ??
    commonShared?.ratePlanKey ??
    "default";

  // Effective overrides visible to the editor for the active edit target:
  // when editing a specific endpoint, accountOverrides/offeringOverrides reflect that endpoint's
  // own sparse override layer so "reset" cleanly resets back to shared!
  const aFull = mergeOverrideLayers(repo, ratePlanKey, localShared, localEp);
  const oFull = mergeOverrideLayers(repo, ratePlanKey, commonShared, commonEp);
  const aView = targetProtocol
    ? mergeOverrideLayers(repo, ratePlanKey, undefined, localEp)
    : mergeOverrideLayers(repo, ratePlanKey, localShared, undefined);
  const oView = targetProtocol
    ? mergeOverrideLayers(repo, ratePlanKey, undefined, commonEp)
    : mergeOverrideLayers(repo, ratePlanKey, commonShared, undefined);

  const manual = local?.document.manual?.visibilityRef === visibilityRef;
  const presence = catalogModel
    ? manual
      ? "remote-and-manual"
      : "remote"
    : manual
      ? "manual"
      : "missing";

  const remoteFacts = catalogModel
    ? effectiveFactsForFamily(
        catalogModel,
        targetProtocol ? ep.protocolFamily : undefined,
      )
    : {};
  const chosen = aFull.presetKey ?? oFull.presetKey;
  const matches = pack.byExactId.get(selection.modelId) ?? [];
  const snapshot = chosen
    ? localEp?.presetKey
      ? localEp.presetSnapshot
      : localShared?.presetKey
        ? localShared.presetSnapshot
        : commonEp?.presetKey
          ? commonEp.presetSnapshot
          : commonShared?.presetSnapshot
    : undefined;
  const preset =
    snapshot?.preset ??
    (chosen ? pack.byKey.get(chosen) : matchPreset(pack.byExactId, selection.modelId));

  const evidence = resolveModelTypeEvidence({
    accountRow: local,
    offeringRow: common,
    catalogModel,
    remoteOperations: remoteFacts.operations,
    preset,
    pack,
    manual,
  });
  const effectiveModelType =
    options?.forcedModelType ?? evidence.modelType ?? ep.modelType;
  const effectiveOperation = operationForModelType(effectiveModelType);
  const cap = preset?.capabilities.find(c => c.operation === effectiveOperation);

  const layers: ModelFactLayer[] = [];
  let inheritedFacts: Partial<ModelFacts> | undefined;
  if (preset?.inherit && cap) {
    const series = snapshot
      ? snapshot.series
      : seriesFacts(preset, effectiveOperation, pack);
    if (series) {
      inheritedFacts = series.facts;
      layers.push({
        facts: inheritedFacts,
        prices: [],
        source: {
          kind: "preset",
          scope: "series",
          revision: series.revision,
          checkedAt: series.checkedAt,
          referenceUrl: preset.inherit.referenceUrl,
        },
      });
    }
  }
  if (policy?.transformModelFacts) {
    const baselineFacts: Partial<ModelFacts> = {
      ...(inheritedFacts ?? {}),
      ...(cap?.facts ?? {}),
      ...remoteFacts,
      ...(oFull.facts ?? {}),
      ...(aFull.facts ?? {}),
    };
    const transformed = applyPolicyChain(
      baselineFacts,
      {
        providerId: selection.providerId,
        offeringId,
        protocol: ep.protocol,
        operation: effectiveOperation,
        modelId: selection.modelId,
      },
      [policy.transformModelFacts],
    );
    const policyFacts: Partial<ModelFacts> = {};
    for (const [k, v] of Object.entries(transformed) as [
      keyof ModelFacts,
      ModelFacts[keyof ModelFacts],
    ][]) {
      if (v !== undefined && baselineFacts[k] !== v) {
        Object.assign(policyFacts, { [k]: v });
      }
    }
    if (Object.keys(policyFacts).length) {
      layers.push({
        facts: policyFacts,
        prices: [],
        source: {
          kind: "policy",
          revision: "provider-profile-v1",
          referenceUrl: null,
          checkedAt: null,
        },
      });
    }
  }
  if (preset && cap)
    layers.push({
      facts: cap.facts,
      prices:
        isPublicOffering(selection.providerId) &&
        offeringDescriptor?.supportsSubscriptionUsage === false &&
        matchesVendor(preset.vendor)
          ? preset.prices
          : [],
      source: {
        kind: "preset",
        revision: preset.revision,
        checkedAt: preset.checkedAt,
        referenceUrl: preset.referenceUrl,
      },
    });
  if (catalogModel && catalog) {
    const sourceMeta = Object.values(catalog.sources)[0];
    layers.push({
      facts: remoteFacts,
      prices: catalogModel.prices ?? [],
      source: {
        kind: "remote",
        revision: sourceMeta?.catalogRevision ?? "catalog",
        checkedAt: catalog.updatedAt,
        referenceUrl: null,
      },
    });
  }
  const accountOverRemote = localEp?.presetOverRemote ?? localShared?.presetOverRemote;
  const overRemote =
    accountOverRemote ??
    (aFull.presetKey
      ? undefined
      : (commonEp?.presetOverRemote ?? commonShared?.presetOverRemote)) ??
    [];
  const presetFacts = { ...inheritedFacts, ...cap?.facts };
  const overRemoteOptions: Partial<ModelFacts> = {};
  if (preset && cap && catalogModel)
    for (const field of factKeys)
      if (
        factRole(effectiveModelType, field) === "editable" &&
        presetFacts[field] != null &&
        Object.hasOwn(remoteFacts, field)
      )
        Object.assign(overRemoteOptions, { [field]: presetFacts[field] });
  if (preset && cap && overRemote.length) {
    const facts: Partial<ModelFacts> = {};
    for (const field of overRemote) {
      if (field === "operations" || !Object.hasOwn(presetFacts, field)) continue;
      Object.assign(facts, { [field]: presetFacts[field as keyof ModelFacts] });
    }
    if (Object.keys(facts).length)
      layers.push({
        facts,
        prices: [],
        source: {
          kind: "preset",
          revision: preset.revision,
          checkedAt: preset.checkedAt,
          referenceUrl: preset.referenceUrl,
        },
      });
  }

  // Apply user layers in exact precedence order:
  // offering.shared -> offering.endpointOverrides[P] -> account.shared -> account.endpointOverrides[P]
  const orderedUserLayers: Array<{
    layer?: StoredOverrideLayer;
    scope: "offering" | "account";
  }> = [
    { layer: commonShared, scope: "offering" },
    ...(targetProtocol ? [{ layer: commonEp, scope: "offering" as const }] : []),
    { layer: localShared, scope: "account" },
    ...(targetProtocol ? [{ layer: localEp, scope: "account" as const }] : []),
  ];
  for (const { layer: v, scope } of orderedUserLayers) {
    if (!v) continue;
    const source = (key: string) => {
      const stamp = v.stamps?.[key] ?? v;
      return {
        kind: "user" as const,
        scope,
        revision: stamp.revision,
        checkedAt: stamp.updatedAt,
        referenceUrl: null,
      };
    };
    for (const [field, value] of Object.entries(v.facts ?? {}))
      layers.push({
        facts: { [field]: value },
        prices: [],
        source: source("fact:" + field),
      });
    const layerCards: Record<string, RateCard> = {};
    for (const [k, ref] of Object.entries(v.cardRefs ?? {})) {
      const card = repo.card(ref);
      if (card) layerCards[k] = card;
    }
    if (Object.hasOwn(layerCards, ratePlanKey)) {
      const prices = basicCardRows(layerCards[ratePlanKey]!).map(({ key, line }) => ({
        ...key,
        amount: line.amount,
      }));
      layers.push({ facts: {}, prices, source: source("card:" + ratePlanKey) });
    }
    const prices =
      ratePlanKey === "default" ? (v.prices ?? []) : (v.planPrices?.[ratePlanKey] ?? []);
    for (const price of prices)
      layers.push({
        facts: {},
        prices: [price],
        source: source("price:" + ratePlanKey + ":" + priceKey(price)),
      });
  }

  const effective = resolveModelFacts(
    layers.map(layer => ({
      ...layer,
      prices: layer.prices.map(p => ({ ...p, unit: priceUnit(p.unit) })),
    })),
  );
  applyTypeFacts(effective.fields, effectiveModelType, ep, evidence);
  const baseTemplate =
    snapshot?.template ??
    pack.templates.get(cap?.parameterTemplateRef ?? effectiveOperation)!;
  const remoteDefaults: Partial<ModelParameters> = {};
  for (const [key, value] of Object.entries(catalogModel?.catalogParameters ?? {})) {
    const k = key as keyof ModelParameters;
    if (
      !baseTemplate.fields[k] ||
      effective.fields.unsupportedParameters.value?.includes(key)
    )
      continue;
    try {
      checkParameterValues(baseTemplate, { [key]: value });
    } catch {
      continue;
    }
    Object.assign(remoteDefaults, { [key]: value });
  }
  const params = {
    ...none,
    ...cap?.parameters,
    ...remoteDefaults,
    ...oFull.parameters,
    ...aFull.parameters,
  };
  delete (params as { returnFullReasoning?: boolean }).returnFullReasoning;
  if (effectiveOperation === "chat") {
    params.thinkingEnabled =
      params.thinkingEnabled !== false && effective.fields.reasoningMode.value !== "none";
    if (!params.thinkingEnabled) params.effort = null;
  }
  const sources: ModelEntryView["parameterSources"] = {};
  for (const [items, scope] of [
    [cap?.parameters ?? {}, "preset"],
    [remoteDefaults, "remote"],
    [oFull.parameters, "offering"],
    [aFull.parameters, "account"],
  ] as const)
    for (const field of Object.keys(items) as (keyof ModelParameters)[])
      sources[field] = scope;
  const knownOperations = effective.fields.operations.value;
  const exactVendorMatch = matches.find(p => matchesVendor(p.vendor));
  const exactVendorPreset = exactVendorMatch
    ? { operations: exactVendorMatch.capabilities.map(c => c.operation) }
    : null;
  function chatAction(): ActionAvailability {
    if (evidence.catalogAnomaly)
      return disabled("目录模型类型存在冲突，请先确认唯一模型类型");
    if (
      policy?.requiresEndpointDeclaration &&
      !catalogModel?.endpointDeclarations?.some(d => d.protocols.includes(ep.protocol)) &&
      !local?.document.endpoints?.selected.includes(ep.protocol)
    )
      return disabled("当前目录未声明此端点");
    if (!evidence.modelType) return disabled("请先选择模型类型");
    if (presence === "missing") return disabled("此型号尚未在当前账号的绑定上发现或登记");
    if (!ep.chatExecutable) return disabled("该协议当前仅支持编辑参数，不能试聊");
    if (
      (knownOperations && !knownOperations.includes("chat")) ||
      (remoteFacts.operations && !remoteFacts.operations.includes("chat"))
    )
      return disabled("此模型不支持聊天");
    const availability = applyPolicyChain<ActionAvailability, ChatAvailabilityContext>(
      access,
      {
        providerId: selection.providerId,
        offeringId,
        protocol: ep.protocol,
        modelId: selection.modelId,
        manual,
        remoteOperations: remoteFacts.operations ?? null,
        exactVendorPreset,
      },
      [policy?.transformChatAvailability],
    );
    if (availability.state !== "enabled") return availability;
    if (
      preset &&
      !cap &&
      !remoteFacts.operations?.includes("chat") &&
      !aFull.facts.operations?.includes("chat") &&
      !oFull.facts.operations?.includes("chat")
    )
      return disabled("该型号的预置未声明聊天能力");
    return availability;
  }
  const use = chatAction();
  const declaredInputs = effective.fields.inputModalities.value ?? [];
  const ioProfiles = [
    {
      kind: ep.ioProfile,
      requiredInputs: [...ep.requiredInputs],
      optionalInputs: declaredInputs.filter(item => !ep.requiredInputs.includes(item)),
      outputs: [...(effective.fields.outputModalities.value ?? ep.outputs)],
    },
  ];
  const revision = state.revision;
  const defaultEffortChoices = [
    "none",
    "minimal",
    "low",
    "medium",
    "high",
    "xhigh",
    "max",
  ];
  const usesSiteMembership = protocolRegistry
    .list("catalog")
    .some(
      c =>
        c.scope === "provider-site" &&
        c.authoritativeMembership &&
        catalogModel?.observedBy[c.source],
    );
  const effortChoices =
    effective.fields.effortLevels.value ??
    (usesSiteMembership ? [] : defaultEffortChoices);
  const parameterTemplate = baseTemplate.fields.effort
    ? {
        ...baseTemplate,
        fields: {
          ...baseTemplate.fields,
          effort: {
            ...baseTemplate.fields.effort,
            choices: baseTemplate.fields.effort.choices ?? effortChoices,
          },
        },
      }
    : baseTemplate;
  const presetCards: Record<string, RateCard> = {};
  for (const ref of cap?.rateCardRefs ?? []) {
    const card = snapshot
      ? snapshot.cards.find(
          c => c.rateCardId === ref.rateCardId && c.revision === ref.revision,
        )
      : pack.rates.get(JSON.stringify([ref.rateCardId, ref.revision]));
    const scope = card?.scope;
    if (
      !card ||
      !scope ||
      scope.providerId !== selection.providerId ||
      scope.offeringId !== offeringId ||
      scope.operation !== effectiveOperation ||
      (scope.protocol && scope.protocol !== ep.protocol) ||
      (scope.upstreamModelId && scope.upstreamModelId !== selection.modelId) ||
      (scope.planKey && scope.planKey !== ref.planKey)
    )
      continue;
    presetCards[ref.planKey] = card;
  }
  const rateCards: Record<string, RateCard> = {
    ...presetCards,
    ...(catalogModel?.catalogRateCard && { default: catalogModel.catalogRateCard }),
    ...oFull.rateCards,
    ...aFull.rateCards,
  };
  if (Object.hasOwn(rateCards, ratePlanKey)) {
    rateCards[ratePlanKey] = applyBasicPrices(rateCards[ratePlanKey]!, effective.prices);
  }
  const cardId =
    "base-" +
    createHash("sha256")
      .update(
        JSON.stringify([
          selection.providerId,
          offeringId,
          selection.protocol,
          selection.modelId,
        ]),
      )
      .digest("hex");
  const currencies = new Set(effective.prices.map(p => p.key.currency));
  for (const currency of currencies) {
    const basic = baseCard(
      effective.prices.filter(p => p.key.currency === currency),
      cardId + "-" + currency,
    );
    const key = currencies.size === 1 ? "default" : currency;
    if (basic && !Object.hasOwn(rateCards, key)) rateCards[key] = basic;
  }
  const rateCard = Object.hasOwn(rateCards, ratePlanKey) ? rateCards[ratePlanKey]! : null;
  const serverToolCalling = resolveServerToolCallingView({
    providerId: selection.providerId,
    offeringId,
    modelId: selection.modelId,
    regionId: options?.regionId,
    effectiveModelType,
    targetProtocol,
    scope: options?.scope ?? (local !== undefined ? "account" : "offering"),
    localShared,
    localEp,
    commonShared,
    commonEp,
    providerPresets: options?.providerPresets ?? bundledProviderPresets(),
    offeringAllowedProtocols:
      policy?.routeConfig?.allowedProtocols ??
      offeringDescriptor?.routeConfig?.allowedProtocols,
    compatibleProtocols: options?.compatibleProtocols,
    enabledProtocols: options?.enabledProtocols,
  });
  return {
    selection,
    displayName:
      local?.document.displayName ??
      [
        catalogModel?.displayName,
        matches.length === 1 ? matches[0]?.displayName : undefined,
      ].find(name => name?.trim() && name !== selection.modelId) ??
      modelDisplayName(selection.modelId, pack.familyNames),
    presence,
    presetKey: preset?.key ?? null,
    ...(preset && cap && !chosen && preset.modelId !== selection.modelId
      ? { presetPrefixMatch: true }
      : {}),
    ...(snapshot ? { presetDisplayName: snapshot.preset.displayName } : {}),
    ...effective,
    serverToolCalling,
    modelType: effectiveModelType,
    modelTypes: evidence.modelTypes,
    typeSource: evidence.typeSource,
    typeSourceLabel: evidence.typeSourceLabel,
    presetOverRemote: overRemote,
    presetOverRemoteOptions: overRemoteOptions,
    operation: effectiveOperation,
    ioProfile: ep.ioProfile,
    ioProfiles,
    parameters: params,
    accountOverrides: aView,
    offeringOverrides: oView,
    parameterSources: sources,
    parameterTemplate,
    referencePrices: cap ? (preset?.prices ?? []) : [],
    ratePlanKey,
    rateCards,
    quotes: entryQuotes({ prices: effective.prices, rateCard, rateCards }),
    routeFacts: remoteFacts,
    rateCard,
    settingsRevision: revision,
    actions: { select: use, edit: access, preview: use },
  };
}
function typeFixed(revision: string): FieldSource {
  return { kind: "type", revision, checkedAt: null, referenceUrl: null };
}

function applyTypeFacts(
  fields: ModelEntryView["fields"],
  modelType: ModelType,
  ep: ModelEndpointDescriptor,
  evidence: ModelTypeEvidence,
) {
  const primary = primaryModalities(modelType);
  const evidenceInputs = fields.inputModalities.value;
  if (evidenceInputs == null) {
    fields.inputModalities = {
      value: [primary.input],
      source: typeFixed("primary-input"),
    };
    fields.vision = { value: "unknown", source: null };
  } else {
    fields.vision = {
      value:
        evidenceInputs.includes("image") || evidenceInputs.includes("video")
          ? "supported"
          : "unsupported",
      source: typeFixed("derived-vision"),
    };
  }
  const evidenceOutputs = fields.outputModalities.value;
  const outputSource = fields.outputModalities.source;
  const rest = (evidenceOutputs ?? []).filter(item => item !== primary.output);
  fields.outputModalities = {
    value: [primary.output, ...rest],
    source: evidenceOutputs == null ? typeFixed("primary-output") : outputSource,
  };
  if (ep.result === "task") {
    fields.asyncMode = { value: "poll", source: typeFixed("endpoint-task") };
  }
  const userSource: FieldSource | null = evidence.userScope
    ? {
        kind: "user",
        scope: evidence.userScope,
        revision: "model-type",
        checkedAt: null,
        referenceUrl: null,
      }
    : null;
  const operationSource: FieldSource | null =
    evidence.typeSource === "user" || evidence.userUnknown
      ? userSource
      : evidence.typeSource === "remote"
        ? {
            kind: "remote",
            revision: fields.operations.source?.revision ?? "remote",
            checkedAt: fields.operations.source?.checkedAt ?? null,
            referenceUrl: null,
          }
        : evidence.typeSource === "preset"
          ? {
              kind: "preset",
              revision: fields.operations.source?.revision ?? "preset",
              checkedAt: fields.operations.source?.checkedAt ?? null,
              referenceUrl: fields.operations.source?.referenceUrl ?? null,
            }
          : evidence.typeSource === "series"
            ? {
                kind: "preset",
                scope: "series",
                revision: fields.operations.source?.revision ?? "series",
                checkedAt: fields.operations.source?.checkedAt ?? null,
                referenceUrl: fields.operations.source?.referenceUrl ?? null,
              }
            : null;
  fields.operations = {
    value: evidence.operations.length ? evidence.operations : null,
    source: operationSource,
  };
}

export function validateParameters(entry: ModelEntryView, params: ModelParameters) {
  const f = entry.fields;
  const route = entry.routeFacts;
  if (
    (params.contextWindow &&
      route.contextWindow &&
      params.contextWindow > route.contextWindow) ||
    (params.maxOutputTokens &&
      route.maxOutputTokens &&
      params.maxOutputTokens > route.maxOutputTokens)
  )
    throw new ContractValidationError(
      "参数超过上游路由声明的限制",
      params.contextWindow &&
      route.contextWindow &&
      params.contextWindow > route.contextWindow
        ? "contextWindow"
        : "maxOutputTokens",
    );
  if (
    (params.contextWindow &&
      f.contextWindow.value &&
      params.contextWindow > f.contextWindow.value) ||
    (params.maxOutputTokens &&
      f.maxOutputTokens.value &&
      params.maxOutputTokens > f.maxOutputTokens.value) ||
    (params.maxOutputTokens &&
      params.contextWindow &&
      params.maxOutputTokens > params.contextWindow)
  )
    throw new ContractValidationError(
      "参数超出此模型的上下文或最大输出上限",
      params.contextWindow &&
      f.contextWindow.value &&
      params.contextWindow > f.contextWindow.value
        ? "contextWindow"
        : "maxOutputTokens",
    );
  if (
    params.effort &&
    (f.reasoningMode.value === "none" ||
      (f.effortLevels.value && !f.effortLevels.value.includes(params.effort)))
  )
    throw new ContractValidationError("模型不支持所选思考强度", "effort");
  if (
    f.defaultEffort.value &&
    (f.reasoningMode.value === "none" ||
      (f.effortLevels.value && !f.effortLevels.value.includes(f.defaultEffort.value)))
  )
    throw new ContractValidationError(
      "默认思考强度与当前推理模式或强度列表不匹配",
      "defaultEffort",
    );
  checkParameterValues(entry.parameterTemplate, params);
  for (const [field, value] of Object.entries(params)) {
    if (
      value !== undefined &&
      value !== null &&
      (f.unsupportedParameters.value?.includes(field) ||
        route.unsupportedParameters?.includes(field))
    )
      throw new ContractValidationError("此操作不支持参数 " + field, field);
  }
}
