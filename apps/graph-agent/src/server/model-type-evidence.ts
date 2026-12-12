import {
  operationForModelType,
  modelTypeForOperation,
  type ModelType,
  type ProviderOperation,
} from "@astra-conductor/contract/common";
import type { ModelTypeSource } from "@astra-conductor/contract/graph-agent";
import type { ConfigRow, ModelConfigDocument } from "./model-repository.js";
import type { PackPreset, ValidatedPack } from "./model-pack.js";

export interface ModelTypeEvidence {
  modelTypes: ModelType[];
  operations: ProviderOperation[];
  typeSource: ModelTypeSource;
  typeSourceLabel: string;
  userScope?: "account" | "offering";
  /** 用户把「支持的操作」明确写成未知。 */
  userUnknown: boolean;
}

const empty: ModelTypeEvidence = {
  modelTypes: [],
  operations: [],
  typeSource: "unverified",
  typeSourceLabel: "待核实",
  userUnknown: false,
};

function typesOf(operations: ProviderOperation[]): ModelType[] {
  return [...new Set(operations.map((operation) => modelTypeForOperation(operation)))];
}

function readConfirmation(
  document: ModelConfigDocument,
): { operations: ProviderOperation[]; unknown: boolean } | null {
  if (document.modelType) {
    return { operations: [operationForModelType(document.modelType)], unknown: false };
  }
  let seen = false;
  const operations = new Set<ProviderOperation>();
  let unknown = false;
  for (const group of Object.values(document.operations)) {
    if (!group.facts || !Object.hasOwn(group.facts, "operations")) continue;
    seen = true;
    const value = group.facts.operations;
    if (value == null) unknown = true;
    else for (const operation of value) operations.add(operation);
  }
  if (!seen) return null;
  return { operations: [...operations], unknown: operations.size === 0 && unknown };
}

function mergeRows(
  rows: ConfigRow[],
): { operations: ProviderOperation[]; unknown: boolean } | null {
  let seen = false;
  const operations = new Set<ProviderOperation>();
  let unknown = false;
  const confirmed = rows.filter((row) => row.document.modelType);
  for (const row of confirmed.length ? confirmed : rows) {
    const item = readConfirmation(row.document);
    if (!item) continue;
    seen = true;
    if (item.unknown && !item.operations.length) unknown = true;
    for (const operation of item.operations) operations.add(operation);
  }
  if (!seen) return null;
  return { operations: [...operations], unknown: operations.size === 0 && unknown };
}

function fromOperations(
  operations: ProviderOperation[],
  typeSource: ModelTypeSource,
  typeSourceLabel: string,
): ModelTypeEvidence {
  return {
    modelTypes: typesOf(operations),
    operations,
    typeSource,
    typeSourceLabel,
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
    ...new Set(parent.capabilities.flatMap((capability) => capability.facts.operations ?? [])),
  ];
  return operations.length ? operations : null;
}

export function resolveModelTypeEvidence(input: {
  accountRows: ConfigRow[];
  offeringRows: ConfigRow[];
  remoteOperations: ProviderOperation[] | null | undefined;
  preset: PackPreset | undefined;
  pack: ValidatedPack;
  manual: boolean;
}): ModelTypeEvidence {
  const account = mergeRows(input.accountRows);
  const offering = account ? null : mergeRows(input.offeringRows);
  const user = account ?? offering;
  if (user) {
    if (!user.operations.length) {
      return { ...empty, userScope: account ? "account" : "offering", userUnknown: user.unknown };
    }
    return {
      ...fromOperations(user.operations, "user", input.manual && account ? "手工确认" : "用户覆盖"),
      userScope: account ? "account" : "offering",
    };
  }
  if (input.remoteOperations?.length) {
    return fromOperations(input.remoteOperations, "remote", "远端目录");
  }
  const presetOperations = input.preset?.capabilities.map((capability) => capability.operation);
  if (presetOperations?.length) return fromOperations(presetOperations, "preset", "型号预置");
  const inherited = seriesOperations(input.preset, input.pack);
  if (inherited?.length) return fromOperations(inherited, "series", "系列参考");
  return empty;
}
