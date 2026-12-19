import {
  modelEndpointDescriptor,
  operationForModelType,
  modelTypeForOperation,
  type ModelType,
  type ProviderOperation,
  type UpstreamEndpointDeclaration,
} from "@astra-conductor/contract/common";
import type {
  CatalogAnomaly,
  ModelCatalogSourceKind,
  ModelTypeConflictEntry,
  ModelTypeSource,
} from "@astra-conductor/contract/graph-agent";
import type { ConfigRow, StoredCatalogModel } from "./repository.js";
import type { PackPreset, ValidatedPack } from "./pack.js";

export interface ModelTypeEvidence {
  /** Single effective model type; null when unverified or conflicting. */
  modelType: ModelType | null;
  /** Compatibility projection: empty array when unverified/conflicting, else [modelType]. */
  modelTypes: ModelType[];
  /** Auto-derived single operation for modelType (or empty when unresolved). */
  operations: ProviderOperation[];
  typeSource: ModelTypeSource;
  typeSourceLabel: string;
  catalogAnomaly?: CatalogAnomaly;
  userScope?: "account" | "offering";
  /** User explicitly marked legacy operations as unknown. */
  userUnknown: boolean;
}

const empty: ModelTypeEvidence = {
  modelType: null,
  modelTypes: [],
  operations: [],
  typeSource: "unverified",
  typeSourceLabel: "待核实",
  userUnknown: false,
};

function readLegacyOperations(
  row?: ConfigRow,
): { modelType: ModelType | null; unknown: boolean } | null {
  if (!row) return null;
  if (row.modelType) return { modelType: row.modelType, unknown: false };
  const layers = [
    row.document.shared,
    ...Object.values(row.document.endpointOverrides ?? {}),
  ];
  let seen = false;
  let unknown = false;
  const types = new Set<ModelType>();
  for (const layer of layers) {
    if (!layer?.facts || !Object.hasOwn(layer.facts, "operations")) continue;
    seen = true;
    const ops = layer.facts.operations;
    if (ops == null) unknown = true;
    else for (const op of ops) types.add(modelTypeForOperation(op));
  }
  if (!seen) return null;
  if (types.size === 1) return { modelType: [...types][0]!, unknown: false };
  return { modelType: null, unknown: types.size === 0 && unknown };
}

function singleType(
  modelType: ModelType,
  typeSource: ModelTypeSource,
  typeSourceLabel: string,
  userScope?: "account" | "offering",
): ModelTypeEvidence {
  return {
    modelType,
    modelTypes: [modelType],
    operations: [operationForModelType(modelType)],
    typeSource,
    typeSourceLabel,
    ...(userScope ? { userScope } : {}),
    userUnknown: false,
  };
}

export function seriesOperations(
  preset: PackPreset | undefined,
  pack: ValidatedPack,
): ProviderOperation[] | null {
  if (!preset?.inherit?.fields.includes("operations")) return null;
  const parent = pack.byKey.get(preset.inherit.presetKey);
  if (!parent) return null;
  const operations = [
    ...new Set(
      parent.capabilities.flatMap(capability => capability.facts.operations ?? []),
    ),
  ];
  return operations.length ? operations : null;
}

export function declaredOperations(
  declarations: UpstreamEndpointDeclaration[] | undefined,
  operations: ProviderOperation[] | null | undefined,
): ProviderOperation[] | null | undefined {
  if (operations?.length) return operations;
  const mapped = declarations?.flatMap(d =>
    d.protocols.map(protocol => modelEndpointDescriptor(protocol).operation),
  );
  return mapped?.length ? [...new Set(mapped)] : operations;
}

/**
 * Derive single modelType or conflict anomaly from per-source observations.
 * Multiple outputModalities are allowed; conflicting modelTypes produce catalogAnomaly.
 */
export function resolveCatalogModelType(observedBy: StoredCatalogModel["observedBy"]): {
  modelType: ModelType | null;
  catalogAnomaly?: CatalogAnomaly;
} {
  const bySource: ModelTypeConflictEntry[] = [];
  for (const [source, obs] of Object.entries(observedBy) as [
    ModelCatalogSourceKind,
    NonNullable<StoredCatalogModel["observedBy"][ModelCatalogSourceKind]>,
  ][]) {
    const ops = declaredOperations(obs.endpointDeclarations, obs.facts?.operations) ?? [];
    const types = [...new Set(ops.map(op => modelTypeForOperation(op)))];
    for (const modelType of types) {
      if (
        !bySource.some(entry => entry.source === source && entry.modelType === modelType)
      ) {
        bySource.push({ source, modelType });
      }
    }
  }
  const uniqueTypes = [...new Set(bySource.map(entry => entry.modelType))];
  if (uniqueTypes.length === 0) return { modelType: null };
  if (uniqueTypes.length === 1) return { modelType: uniqueTypes[0]! };
  return {
    modelType: null,
    catalogAnomaly: {
      kind: "model-type-conflict",
      conflicts: bySource,
    },
  };
}

export function resolveModelTypeEvidence(input: {
  accountRow?: ConfigRow;
  offeringRow?: ConfigRow;
  catalogModel?: StoredCatalogModel;
  remoteOperations?: ProviderOperation[] | null;
  preset: PackPreset | undefined;
  pack: ValidatedPack;
  manual: boolean;
}): ModelTypeEvidence {
  const account = readLegacyOperations(input.accountRow);
  const offering = account ? null : readLegacyOperations(input.offeringRow);
  const user = account ?? offering;
  if (user) {
    if (!user.modelType) {
      return {
        ...empty,
        userScope: account ? "account" : "offering",
        userUnknown: user.unknown,
      };
    }
    return singleType(
      user.modelType,
      "user",
      input.manual && account ? "手工确认" : "用户覆盖",
      account ? "account" : "offering",
    );
  }
  if (input.catalogModel?.catalogAnomaly) {
    return {
      ...empty,
      typeSource: "unverified",
      typeSourceLabel: "异常 · 类型冲突",
      catalogAnomaly: input.catalogModel.catalogAnomaly,
    };
  }
  if (input.catalogModel?.modelType) {
    return singleType(input.catalogModel.modelType, "remote", "远端目录");
  }
  if (input.remoteOperations?.length) {
    const uniqueTypes = [
      ...new Set(input.remoteOperations.map(op => modelTypeForOperation(op))),
    ];
    if (uniqueTypes.length === 1) {
      return singleType(uniqueTypes[0]!, "remote", "远端目录");
    }
  }
  const presetOps = input.preset?.capabilities.map(capability => capability.operation);
  if (presetOps?.length) {
    return singleType(modelTypeForOperation(presetOps[0]!), "preset", "型号预置");
  }
  const inherited = seriesOperations(input.preset, input.pack);
  if (inherited?.length) {
    return singleType(modelTypeForOperation(inherited[0]!), "series", "系列参考");
  }
  return empty;
}
