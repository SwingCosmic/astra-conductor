import {
  apiOperation,
  resolveEndpointProtocol,
  protocolFamilies,
  modelTypeDescriptors,
  operationForModelType,
  parseAccountId,
  parseCommandContext,
  type CommandContext,
  type EventChannel,
  type ModelFacts,
  type ModelParameters,
  type ModelType,
  type RateCard,
  type BillingEstimate,
  type BillingWorkload,
  type ModelPriceKey,
  type ModelSelection,
} from "../common/index.js";
import { exact, fail, object } from "../common/validation/request.js";
import type {
  BoundModelCommand,
  ModelCommandInput,
  ChangeModelPackRequest,
  ModelPack,
  SaveModelDraftRequest,
  EstimateModelCostRequest,
  ModelParameterChange,
  EditManualModelRequest,
  EditModelOverrideRequest,
  GraphModelChangedEvent,
  GraphModelSnapshot,
  ModelFieldChange,
  ModelPriceChange,
  ModelEntryView,
  ModelRequestPreview,
  PreviewModelRequest,
  RefreshCatalogRequest,
  SaveModelSelectionRequest,
  SelectPresetRequest,
} from "./models.js";

const root = "/api/v1/graph-agent/models/";
function label(value: unknown, path: string, max = 256): string {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.length > max ||
    /[\x00-\x1f\x7f]/.test(value)
  )
    return fail(path);
  return value;
}
function count(value: unknown, path: string) {
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) return fail(path);
  return value;
}
function enumValue<T extends string>(value: unknown, values: readonly T[], path: string): T {
  if (typeof value !== "string" || !values.includes(value as T)) return fail(path);
  return value as T;
}
const operations = modelTypeDescriptors.map((item) => item.operation);
const modelTypes = modelTypeDescriptors.map((item) => item.modelType);
export function parseModelParameters(input: unknown): ModelParameters {
  const row = object(input, "parameters");
  delete row.returnFullReasoning;
  exact(
    row,
    [
      "thinkingEnabled",
      "effort",
      "contextWindow",
      "maxOutputTokens",
      "temperature",
      "topP",
      "maxConcurrency",
      "rpm",
      "tpm",
      "stopSequences",
      "speed",
      "language",
      "timestampGranularities",
      "size",
      "quality",
      "count",
      "voice",
      "format",
      "durationSeconds",
      "dimensions",
      "topK",
    ],
    "parameters",
  );
  for (const [key, max] of [
    ["temperature", 2],
    ["topP", 1],
  ] as const) {
    const value = row[key];
    if (
      value != null &&
      (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > max)
    )
      fail(key);
  }
  if (row.thinkingEnabled !== undefined && typeof row.thinkingEnabled !== "boolean")
    fail("thinkingEnabled");
  if (
    row.speed != null &&
    (typeof row.speed !== "number" || !Number.isFinite(row.speed) || row.speed <= 0)
  )
    fail("speed");
  return {
    ...(typeof row.thinkingEnabled === "boolean" && { thinkingEnabled: row.thinkingEnabled }),
    effort: row.effort === null ? null : label(row.effort, "effort", 64),
    contextWindow: count(row.contextWindow, "contextWindow"),
    maxOutputTokens: count(row.maxOutputTokens, "maxOutputTokens"),
    ...(row.temperature != null ? { temperature: Number(row.temperature) } : {}),
    ...(row.topP != null ? { topP: Number(row.topP) } : {}),
    ...(row.speed != null ? { speed: Number(row.speed) } : {}),
    ...(row.maxConcurrency != null
      ? { maxConcurrency: count(row.maxConcurrency, "maxConcurrency") }
      : {}),
    ...(row.rpm != null ? { rpm: count(row.rpm, "rpm") } : {}),
    ...(row.tpm != null ? { tpm: count(row.tpm, "tpm") } : {}),
    ...(row.stopSequences != null
      ? { stopSequences: label(row.stopSequences, "stopSequences", 512) }
      : {}),
    ...(row.language != null ? { language: label(row.language, "language", 64) } : {}),
    ...(row.timestampGranularities != null
      ? { timestampGranularities: label(row.timestampGranularities, "timestampGranularities", 64) }
      : {}),
    ...(row.size != null ? { size: label(row.size, "size", 128) } : {}),
    ...(row.quality != null ? { quality: label(row.quality, "quality", 128) } : {}),
    ...(row.voice != null ? { voice: label(row.voice, "voice", 128) } : {}),
    ...(row.format != null ? { format: label(row.format, "format", 128) } : {}),
    ...(row.count != null ? { count: count(row.count, "count") } : {}),
    ...(row.durationSeconds != null
      ? { durationSeconds: count(row.durationSeconds, "durationSeconds") }
      : {}),
    ...(row.dimensions != null ? { dimensions: count(row.dimensions, "dimensions") } : {}),
    ...(row.topK != null ? { topK: count(row.topK, "topK") } : {}),
  };
}
function selection(input: unknown): ModelSelection {
  const row = object(input, "selection");
  exact(row, ["accountId", "providerId", "protocol", "protocolFamily", "modelId"], "selection");
  return {
    accountId: parseAccountId(row.accountId),
    providerId: label(row.providerId, "providerId"),
    protocol: resolveEndpointProtocol(row.protocol, row.protocolFamily),
    modelId: label(row.modelId, "modelId", 512),
  };
}
function bound(row: Record<string, unknown>): BoundModelCommand {
  return {
    ...parseCommandContext(row),
    selection: selection(row.selection),
    expectedBindingRevision: label(row.expectedBindingRevision, "expectedBindingRevision"),
  };
}
const contextKeys = ["instanceId", "contextId"];
const boundKeys = [
  ...contextKeys,
  "selection",
  "expectedBindingRevision",
  "expectedSettingsRevision",
];
function baseline(row: Record<string, unknown>) {
  return label(row.expectedSettingsRevision, "expectedSettingsRevision");
}
export function modelFactValue(
  field: keyof ModelFacts,
  value: unknown,
): ModelFacts[keyof ModelFacts] {
  switch (field) {
    case "contextWindow":
    case "maxInputTokens":
    case "maxOutputTokens":
    case "maxOutputDurationSeconds":
    case "maxInputCharacters":
    case "maxInputDurationSeconds":
    case "maxBatchSize":
    case "maxDimensions":
    case "maxCandidates":
      return count(value, field);
    case "asyncMode":
      return enumValue(value, ["sync", "poll", "notify"], field);
    case "batchSupported":
      return enumValue(value, ["supported", "unsupported", "unknown"], field);
    case "operations":
    case "effortLevels":
    case "inputModalities":
    case "outputModalities":
    case "unsupportedParameters":
      if (value === null) return null;
      if (!Array.isArray(value) || value.length > 64) return fail(field);
      return value.map((item) =>
        field === "operations" ? enumValue(item, operations, field) : label(item, field, 64),
      );
    case "defaultEffort":
      return value === null ? null : label(value, field, 64);
    case "structuredOutput":
      return enumValue(value, ["unsupported", "json", "schema", "unknown"], field);
    case "reasoningOutputMode":
      return enumValue(value, ["full", "summary", "activity-only", "none", "unknown"], field);
    case "reasoningMode":
      return enumValue(value, ["none", "effort", "native-state", "unknown"], field);
    case "vision":
    case "toolCalling":
    case "parallelToolCalling":
    case "promptCacheRead":
    case "promptCacheWrite":
      return enumValue(value, ["supported", "unsupported", "unknown"], field);
    default:
      return fail("field");
  }
}
// Field names derive from the ModelFacts contract. `satisfies` fails the build when
// the contract and this table drift apart; the switch in modelFactValue stays the
// single authority for per-field value validation.
const modelFactFields = {
  operations: 1,
  contextWindow: 1,
  maxInputTokens: 1,
  maxOutputTokens: 1,
  inputModalities: 1,
  outputModalities: 1,
  vision: 1,
  toolCalling: 1,
  parallelToolCalling: 1,
  structuredOutput: 1,
  promptCacheRead: 1,
  promptCacheWrite: 1,
  reasoningOutputMode: 1,
  reasoningMode: 1,
  effortLevels: 1,
  defaultEffort: 1,
  unsupportedParameters: 1,
  asyncMode: 1,
  batchSupported: 1,
  maxOutputDurationSeconds: 1,
  maxInputCharacters: 1,
  maxInputDurationSeconds: 1,
  maxBatchSize: 1,
  maxDimensions: 1,
  maxCandidates: 1,
} as const satisfies Record<keyof ModelFacts, 1>;

function change(input: unknown): ModelFieldChange {
  const row = object(input, "changes");
  const operation = enumValue(row.operation, ["set", "clear"] as const, "operation");
  exact(
    row,
    operation === "set" ? ["operation", "field", "value"] : ["operation", "field"],
    "changes",
  );
  const field = label(row.field, "field");
  if (!(field in modelFactFields)) fail("field");
  const name = field as keyof ModelFacts;
  return operation === "clear"
    ? { field: name, operation }
    : ({ field: name, operation, value: modelFactValue(name, row.value) } as ModelFieldChange);
}
function price(input: unknown): ModelPriceChange {
  const row = object(input, "priceChanges");
  const operation = enumValue(row.operation, ["set", "clear"] as const, "operation");
  exact(
    row,
    operation === "set" ? ["operation", "key", "amount"] : ["operation", "key"],
    "priceChanges",
  );
  const item = object(row.key, "priceKey");
  exact(item, ["kind", "currency", "unit", "tier", "durationSeconds"], "priceKey");
  const key: ModelPriceKey = {
    kind: enumValue(item.kind, ["input", "output", "cache-read", "cache-write"] as const, "kind"),
    currency: label(item.currency, "currency", 16),
    unit: label(item.unit, "unit", 64),
    tier: item.tier === null ? null : label(item.tier, "tier", 64),
    durationSeconds: count(item.durationSeconds, "durationSeconds"),
  };
  if (!/^[A-Z]{3}$/.test(key.currency) && operation === "set") return fail("priceKey.currency");
  if (operation === "clear") return { operation, key };
  const amount = row.amount === null ? null : label(row.amount, "amount", 48);
  if (amount !== null && !/^\d{1,28}(?:\.\d{1,24})?$/.test(amount)) return fail("amount");
  return { operation, key, amount };
}

function parseModelType(value: unknown, path: string): ModelType {
  return enumValue(value, modelTypes, path);
}
function optionalDraftBindingFields(row: Record<string, unknown>) {
  const modelType =
    row.modelType === undefined ? undefined : parseModelType(row.modelType, "modelType");
  const operation =
    row.operation === undefined ? undefined : enumValue(row.operation, operations, "operation");
  if (modelType && operation && operation !== operationForModelType(modelType)) fail("operation");
  return {
    ...(operation !== undefined && { operation }),
    ...(row.ioProfile !== undefined && { ioProfile: label(row.ioProfile, "ioProfile") }),
    ...(modelType !== undefined && { modelType }),
  };
}
function optionalManualBindingFields(row: Record<string, unknown>) {
  const modelType =
    row.modelType === undefined ? undefined : parseModelType(row.modelType, "modelType");
  const modelOperation =
    row.modelOperation === undefined
      ? undefined
      : enumValue(row.modelOperation, operations, "modelOperation");
  if (modelType && modelOperation && modelOperation !== operationForModelType(modelType))
    fail("modelOperation");
  return {
    ...(modelOperation !== undefined && { modelOperation }),
    ...(row.ioProfile !== undefined && { ioProfile: label(row.ioProfile, "ioProfile") }),
    ...(modelType !== undefined && { modelType }),
  };
}
function parameterChange(input: unknown): ModelParameterChange {
  const row = object(input, "parameterChanges");
  const field = enumValue(
    row.field,
    [
      "contextWindow",
      "maxOutputTokens",
      "thinkingEnabled",
      "effort",
      "temperature",
      "topP",
      "size",
      "quality",
      "count",
      "voice",
      "format",
      "durationSeconds",
      "dimensions",
      "topK",
      "stopSequences",
      "speed",
      "language",
      "timestampGranularities",
      "maxConcurrency",
      "rpm",
      "tpm",
    ] as const,
    "parameters.field",
  );
  const operation = enumValue(row.operation, ["clear", "set"] as const, "operation");
  exact(
    row,
    operation === "clear" ? ["field", "operation"] : ["field", "operation", "value"],
    "parameterChanges",
  );
  if (operation === "clear") return { field, operation };
  if (field === "thinkingEnabled") {
    if (typeof row.value !== "boolean") return fail(field);
    return { field, operation, value: row.value };
  }
  if (row.value === null) return { field, operation, value: null };
  if (
    field === "size" ||
    field === "quality" ||
    field === "voice" ||
    field === "format" ||
    field === "language" ||
    field === "timestampGranularities"
  )
    return { field, operation, value: label(row.value, field, 128) };
  if (field === "stopSequences") return { field, operation, value: label(row.value, field, 512) };
  if (field === "speed") {
    if (typeof row.value !== "number" || !Number.isFinite(row.value) || row.value <= 0)
      return fail(field);
    return { field, operation, value: row.value };
  }
  if (
    field === "count" ||
    field === "dimensions" ||
    field === "topK" ||
    field === "durationSeconds" ||
    field === "maxConcurrency" ||
    field === "rpm" ||
    field === "tpm"
  )
    return { field, operation, value: count(row.value, field) };
  const params = parseModelParameters({
    effort: null,
    contextWindow: null,
    maxOutputTokens: null,
    [field]: row.value,
  });
  if (params[field] == null) return fail("parameters." + field);
  return { field, operation, value: params[field] };
}
function boundedArray<T>(
  value: unknown,
  parse: (v: unknown) => T,
  identity: (v: T) => string,
  field: string,
) {
  if (!Array.isArray(value) || value.length > 128) return fail(field);
  const items = value.map(parse);
  if (new Set(items.map(identity)).size !== items.length) return fail(field);
  return items;
}
function command<I extends CommandContext, O>(
  path: string,
  keys: string[],
  parse: (row: Record<string, unknown>) => I,
) {
  return {
    ...apiOperation<ModelCommandInput<I>, O>("POST", root + path, { body: (input) => input }),
    routePath: root + path,
    parseInput(input: unknown) {
      const row = object(input, "modelCommand");
      exact(row, keys, "modelCommand");
      return parse(row);
    },
  };
}
const draftOperation = command<SaveModelDraftRequest, GraphModelSnapshot>(
  "draft/save",
  [
    ...boundKeys,
    "scope",
    "changes",
    "priceChanges",
    "parameterChanges",
    "operation",
    "modelType",
    "ioProfile",
    "presetKey",
    "rateCard",
    "ratePlanKey",
    "expectedPackRevision",
    "applyPresetOverRemote",
    "presetOverRemote",
  ],
  (row) => ({
    ...bound(row),
    expectedSettingsRevision: baseline(row),
    scope: enumValue(row.scope, ["offering", "account"] as const, "scope"),
    ...optionalDraftBindingFields(row),
    changes: boundedArray(row.changes, change, (c) => c.field, "changes"),
    priceChanges: boundedArray(
      row.priceChanges,
      price,
      (c) => JSON.stringify(c.key),
      "priceChanges",
    ),
    parameterChanges: boundedArray(
      row.parameterChanges,
      parameterChange,
      (c) => c.field,
      "parameterChanges",
    ),
    ...(row.expectedPackRevision !== undefined && {
      expectedPackRevision: label(row.expectedPackRevision, "expectedPackRevision"),
    }),
    ...(row.presetKey !== undefined && {
      presetKey: row.presetKey === null ? null : label(row.presetKey, "presetKey"),
    }),
    ...(row.ratePlanKey !== undefined && {
      ratePlanKey: label(row.ratePlanKey, "ratePlanKey", 128),
    }),
    ...(row.rateCard !== undefined && {
      rateCard:
        row.rateCard === null ? null : (object(row.rateCard, "rateCard") as unknown as RateCard),
    }),
    ...(row.applyPresetOverRemote !== undefined && {
      applyPresetOverRemote: row.applyPresetOverRemote === true,
    }),
    ...(row.presetOverRemote !== undefined && {
      presetOverRemote: boundedArray(
        row.presetOverRemote,
        (item) => label(item, "presetOverRemote", 64),
        (item) => item,
        "presetOverRemote",
      ),
    }),
  }),
);
export const graphModelOperations = {
  getSnapshot: apiOperation<void, GraphModelSnapshot>("GET", root + "snapshot"),
  estimateModelCost: command<EstimateModelCostRequest, BillingEstimate>(
    "pricing/estimate",
    [...contextKeys, "rateCard", "workload"],
    (row) => ({
      ...parseCommandContext(row),
      rateCard: object(row.rateCard, "rateCard") as unknown as RateCard,
      workload: object(row.workload, "workload") as unknown as BillingWorkload,
    }),
  ),
  previewModelDraft: {
    ...apiOperation<ModelCommandInput<SaveModelDraftRequest>, ModelEntryView>(
      "POST",
      root + "draft/preview",
      { body: (input) => input },
    ),
    routePath: root + "draft/preview",
    parseInput: draftOperation.parseInput,
  },
  saveModelDraft: draftOperation,
  changeModelPack: command<ChangeModelPackRequest, GraphModelSnapshot>(
    "packs/change",
    [...contextKeys, "expectedSettingsRevision", "action", "pack"],
    (row) => {
      const action = enumValue(row.action, ["import", "update", "rollback"] as const, "action");
      if ((action === "import") !== (row.pack !== undefined)) return fail("pack");
      return {
        ...parseCommandContext(row),
        expectedSettingsRevision: baseline(row),
        action,
        ...(action === "import" && { pack: object(row.pack, "pack") as unknown as ModelPack }),
      };
    },
  ),
  refreshCatalog: command<RefreshCatalogRequest, GraphModelSnapshot>(
    "catalogs/refresh",
    [
      ...contextKeys,
      "accountId",
      "protocol",
      "protocolFamily",
      "expectedBindingRevision",
      "expectedFamilyBindingRevision",
    ],
    (row) => {
      const scope = { ...parseCommandContext(row), accountId: parseAccountId(row.accountId) };
      if (row.expectedFamilyBindingRevision !== undefined) {
        if (row.protocol !== undefined || row.expectedBindingRevision !== undefined)
          return fail("expectedFamilyBindingRevision");
        return {
          ...scope,
          protocolFamily: enumValue(row.protocolFamily, protocolFamilies, "protocolFamily"),
          expectedFamilyBindingRevision: label(
            row.expectedFamilyBindingRevision,
            "expectedFamilyBindingRevision",
          ),
        };
      }
      return {
        ...scope,
        protocol: resolveEndpointProtocol(row.protocol, row.protocolFamily),
        expectedBindingRevision: label(row.expectedBindingRevision, "expectedBindingRevision"),
      };
    },
  ),
  editManualModel: command<EditManualModelRequest, GraphModelSnapshot>(
    "entries/edit",
    [...boundKeys, "change"],
    (row) => {
      const item = object(row.change, "change");
      const operation = enumValue(item.operation, ["upsert", "remove"] as const, "operation");
      exact(
        item,
        operation === "upsert"
          ? ["displayName", "operation", "modelType", "modelOperation", "ioProfile"]
          : ["operation"],
        "change",
      );
      return {
        ...bound(row),
        expectedSettingsRevision: baseline(row),
        change:
          operation === "upsert"
            ? {
                operation,
                displayName: label(item.displayName, "displayName"),
                ...optionalManualBindingFields(item),
              }
            : { operation },
      };
    },
  ),
  selectPreset: command<SelectPresetRequest, GraphModelSnapshot>(
    "presets/select",
    [...boundKeys, "presetKey"],
    (row) => ({
      ...bound(row),
      expectedSettingsRevision: baseline(row),
      presetKey: row.presetKey === null ? null : label(row.presetKey, "presetKey"),
    }),
  ),
  editModelOverrides: command<EditModelOverrideRequest, GraphModelSnapshot>(
    "overrides/edit",
    [...boundKeys, "changes", "priceChanges"],
    (row) => {
      if (
        !Array.isArray(row.changes) ||
        !Array.isArray(row.priceChanges) ||
        row.changes.length + row.priceChanges.length === 0 ||
        row.changes.length + row.priceChanges.length > 128
      )
        return fail("changes");
      const changes = row.changes.map(change),
        priceChanges = row.priceChanges.map(price);
      if (
        new Set(changes.map((c) => c.field)).size !== changes.length ||
        new Set(priceChanges.map((c) => JSON.stringify(c.key))).size !== priceChanges.length
      )
        return fail("duplicate changes");
      return { ...bound(row), expectedSettingsRevision: baseline(row), changes, priceChanges };
    },
  ),
  saveModelSelection: command<SaveModelSelectionRequest, GraphModelSnapshot>(
    "selection/save",
    [...contextKeys, "expectedSettingsRevision", "choice"],
    (row) => {
      const common = { ...parseCommandContext(row), expectedSettingsRevision: baseline(row) };
      if (row.choice === null) return { ...common, choice: null };
      const item = object(row.choice, "choice");
      exact(item, ["selection", "expectedBindingRevision", "parameters"], "choice");
      return {
        ...common,
        choice: {
          selection: selection(item.selection),
          expectedBindingRevision: label(item.expectedBindingRevision, "expectedBindingRevision"),
          ...(item.parameters !== undefined && {
            parameters: parseModelParameters(item.parameters),
          }),
        },
      };
    },
  ),
  previewRequest: command<PreviewModelRequest, ModelRequestPreview>(
    "request-preview",
    [...boundKeys, "operation", "parameters", "draft"],
    (row) => ({
      ...bound(row),
      expectedSettingsRevision: baseline(row),
      operation: enumValue(row.operation, operations, "operation"),
      parameters: parseModelParameters(row.parameters),
      ...(row.draft !== undefined && { draft: draftOperation.parseInput(row.draft) }),
    }),
  ),
};
function eventStamp(value: unknown) {
  if (!value || typeof value !== "object") return undefined;
  const row = value as { stamp?: unknown; stamps?: unknown };
  const stamps = Array.isArray(row.stamps) ? row.stamps : [row.stamp];
  return stamps.find(
    (item): item is GraphModelChangedEvent["stamp"] =>
      !!item &&
      typeof item === "object" &&
      item.scope === "graph-agent.models" &&
      typeof item.instanceId === "string" &&
      Number.isSafeInteger(item.revision),
  );
}
export const graphModelEventChannel: EventChannel<GraphModelChangedEvent> = {
  type: "changed",
  accepts: (value) => !!eventStamp(value),
  parse(value, resync) {
    const row = value as Partial<GraphModelChangedEvent>;
    return {
      stamp: eventStamp(value)!,
      contextId: row.contextId ?? "",
      reasons: row.reasons ?? [],
      resync,
    };
  },
};
