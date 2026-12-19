import { createHash } from "node:crypto";
import {
  modelEndpointDescriptors,
  type ActionAvailability,
  type AccountCatalogSummary,
  type CatalogSourceSummary,
  type EndpointProtocol,
  type ModelEndpointDescriptor,
} from "@astra-conductor/contract/graph-agent";
import {
  AppError,
  type resolveCatalogDiscoveryMode,
  type Account,
} from "@astra-conductor/core/internal";
import {
  computeModelEndpointSupport,
  type AvailableEndpointInfo,
} from "./aggregation.js";
import { matchPreset } from "./pack.js";
import {
  isLayerEmpty,
  type GraphModelRepository,
  type ConfigRow,
  type StoredAccountCatalog,
  type StoredCatalogModel,
} from "./repository.js";
import { isPublicOffering } from "./resolution.js";
import { resolveModelTypeEvidence } from "./type-evidence.js";

export function endpoint(protocol: EndpointProtocol): ModelEndpointDescriptor {
  const item = modelEndpointDescriptors.find(ep => ep.protocol === protocol);
  if (!item) throw new AppError("validation", "未注册的模型端点");
  return item;
}

export function describeCatalogState(
  mode: ReturnType<typeof resolveCatalogDiscoveryMode>,
  catalog: StoredAccountCatalog | undefined,
  sources: readonly CatalogSourceSummary[],
) {
  const incomplete =
    sources.some(s => s.state === "error") ||
    Object.values(catalog?.sources ?? {}).some(s => s?.incomplete);
  const anyReady = sources.some(s => Boolean(s.catalogRevision));
  const catalogState: AccountCatalogSummary["catalog"] =
    mode === "manual-only"
      ? { state: "unavailable", reason: "该接入点使用手工模型登记" }
      : anyReady && catalog
        ? {
            state: "ready",
            catalogRevision:
              Object.values(catalog.sources)
                .map(s => s?.catalogRevision ?? "")
                .filter(Boolean)
                .join(":") || catalog.updatedAt,
            fetchedAt: catalog.updatedAt,
            stale: incomplete,
          }
        : { state: "not-loaded" };

  return { catalogState, incomplete };
}

export function resolveEndpointSupport({
  modelId,
  pack,
  localRow,
  commonRow,
  catModel,
  manual,
  availableEndpoints,
  scope,
}: {
  modelId: string;
  pack: ReturnType<GraphModelRepository["activePack"]>;
  localRow: ConfigRow | undefined;
  commonRow: ConfigRow | undefined;
  catModel: StoredCatalogModel | undefined;
  manual: boolean;
  availableEndpoints: AvailableEndpointInfo[];
  scope: "account" | "offering";
}) {
  const chosenPresetKey =
    localRow?.document.shared?.presetKey ?? commonRow?.document.shared?.presetKey;
  const preset = chosenPresetKey
    ? pack.byKey.get(chosenPresetKey)
    : matchPreset(pack.byExactId, modelId);
  const evidence = resolveModelTypeEvidence({
    accountRow: localRow,
    offeringRow: commonRow,
    catalogModel: catModel,
    preset,
    pack,
    manual,
  });

  const batchSupported =
    (localRow?.document.shared?.facts?.batchSupported ??
      commonRow?.document.shared?.facts?.batchSupported ??
      catModel?.facts.batchSupported) === "supported";

  const support = computeModelEndpointSupport({
    modelType: evidence.modelType,
    batchSupported,
    availableEndpoints,
    catalogModel: catModel,
    manual,
    savedSelection:
      scope === "account"
        ? localRow?.document.endpoints?.selected
        : commonRow?.document.endpoints?.selected,
    inheritedSelection:
      scope === "account" ? commonRow?.document.endpoints?.selected : undefined,
    scope,
  });

  return { evidence, support };
}

export function available(action: ActionAvailability) {
  if (action.state !== "enabled")
    throw new AppError(
      "capability-unavailable",
      action.state === "disabled" ? action.reason : "当前操作不可用",
    );
}

export function identity(account: Account) {
  return createHash("sha256")
    .update(JSON.stringify([account.provider, account.stableIdentity, account.id]))
    .digest("hex");
}

export function hasAnyUserConfig(row?: ConfigRow): boolean {
  if (!row) return false;
  if (row.modelType) return true;
  if (
    row.document.displayName ||
    row.document.family ||
    row.document.manual ||
    row.document.endpoints
  )
    return true;
  if (!isLayerEmpty(row.document.shared)) return true;
  if (
    row.document.endpointOverrides &&
    Object.values(row.document.endpointOverrides).some(layer => !isLayerEmpty(layer))
  )
    return true;
  return false;
}

export function readModelRows(repo: GraphModelRepository, account: Account) {
  const accId = identity(account);
  const accountRows = new Map(
    repo
      .listForOffering(account.provider, account.offeringId, account.id)
      .filter(r => r.accountIdentity === accId)
      .map(r => [r.modelId, r]),
  );
  const offeringRows = isPublicOffering(account.provider)
    ? new Map(
        repo
          .listForOffering(account.provider, account.offeringId, null)
          .map(r => [r.modelId, r]),
      )
    : new Map<string, ConfigRow>();
  return { accountRows, offeringRows };
}
