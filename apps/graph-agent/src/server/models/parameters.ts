import { AppError } from "@astra-conductor/core/internal";
import {
  mergeChatThinking,
  type ChatThinkingOverride,
  type ModelFacts,
  ContractValidationError,
  type ModelEntryView,
  type ModelParameterRule,
  type ModelParameterTemplate,
  type ModelParameters,
  type ProviderOperation,
} from "@astra-conductor/contract/graph-agent";
const parameterTypes: Record<keyof ModelParameters, ModelParameterRule["type"]> = {
  thinkingEnabled: "boolean",
  contextWindow: "integer",
  maxOutputTokens: "integer",
  effort: "string",
  temperature: "number",
  topP: "number",
  size: "string",
  quality: "string",
  count: "integer",
  voice: "string",
  format: "string",
  durationSeconds: "integer",
  dimensions: "integer",
  topK: "integer",
  stopSequences: "string",
  speed: "number",
  language: "string",
  timestampGranularities: "string",
  maxConcurrency: "integer",
  rpm: "integer",
  tpm: "integer",
};
function invalid(field: string): never {
  throw new ContractValidationError("参数模板或取值无效：" + field, field);
}
export function checkParameterValues(
  template: ModelParameterTemplate,
  values: Partial<ModelParameters>,
) {
  for (const [field, value] of Object.entries(values)) {
    if (value == null) continue;
    const rule = template.fields[field as keyof ModelParameters];
    if (
      !rule ||
      !validType(value, rule.type) ||
      (rule.choices && !rule.choices.includes(value)) ||
      (typeof value === "number" &&
        ((rule.minimum !== undefined && value < rule.minimum) ||
          (rule.maximum !== undefined && value > rule.maximum)))
    )
      invalid(field);
  }
}
function validType(
  v: unknown,
  type: ModelParameterRule["type"],
): v is number | string | boolean {
  if (type === "boolean") return typeof v === "boolean";
  return type === "string"
    ? typeof v === "string" && v.length > 0 && v.length <= 128
    : type === "integer"
      ? Number.isSafeInteger(v)
      : typeof v === "number" && Number.isFinite(v);
}
export function readTemplate(
  raw: unknown,
  operations: ProviderOperation[],
): ModelParameterTemplate {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return invalid("template");
  const d = raw as Record<string, unknown>;
  if (Object.keys(d).some(k => !["id", "operation", "fields"].includes(k)))
    return invalid("template");
  if (
    typeof d.id !== "string" ||
    !/^[-a-z0-9_.]+$/.test(d.id) ||
    d.id.length > 128 ||
    !operations.includes(d.operation as ProviderOperation) ||
    !d.fields ||
    typeof d.fields !== "object" ||
    Array.isArray(d.fields)
  )
    return invalid("template");
  const fields: ModelParameterTemplate["fields"] = {};
  for (const [key, raw] of Object.entries(d.fields)) {
    if (
      !Object.hasOwn(parameterTypes, key) ||
      !raw ||
      typeof raw !== "object" ||
      Array.isArray(raw)
    )
      return invalid("template.fields");
    const field = key as keyof ModelParameters;
    const v = raw as Record<string, unknown>,
      type = parameterTypes[field];
    if (
      Object.keys(v).some(
        k => !["type", "minimum", "maximum", "choices", "unit"].includes(k),
      ) ||
      v.type !== type
    )
      return invalid(key);
    const rule: ModelParameterRule = { type };
    for (const k of ["minimum", "maximum"] as const)
      if (v[k] !== undefined) {
        if (type === "string" || typeof v[k] !== "number" || !Number.isFinite(v[k]))
          return invalid(key);
        rule[k] = v[k] as number;
      }
    if (
      rule.minimum !== undefined &&
      rule.maximum !== undefined &&
      rule.minimum > rule.maximum
    )
      return invalid(key);
    if (v.choices !== undefined) {
      if (
        !Array.isArray(v.choices) ||
        !v.choices.length ||
        v.choices.length > 128 ||
        !v.choices.every(c => validType(c, type))
      )
        return invalid(key);
      rule.choices = v.choices;
    }
    if (v.unit !== undefined) {
      if (typeof v.unit !== "string" || v.unit.length > 64) return invalid(key);
      rule.unit = v.unit;
    }
    fields[field] = rule;
  }
  fields.maxConcurrency ??= { type: "integer", minimum: 1 };
  fields.rpm ??= { type: "integer", minimum: 1 };
  if (
    d.operation === "chat" ||
    d.operation === "embeddings" ||
    d.operation === "rerank" ||
    d.operation === "decision"
  )
    fields.tpm ??= { type: "integer", minimum: 1 };
  if (d.operation === "chat") {
    fields.thinkingEnabled ??= { type: "boolean" };
    fields.topK ??= { type: "integer", minimum: 1 };
    fields.stopSequences ??= { type: "string" };
  }
  if (d.operation === "audio-speech") {
    fields.speed ??= { type: "number", minimum: 0.25, maximum: 4 };
    fields.language ??= { type: "string" };
  }
  if (d.operation === "audio-transcription") {
    fields.language ??= { type: "string" };
    fields.timestampGranularities ??= { type: "string" };
  }
  return { id: d.id, operation: d.operation as ProviderOperation, fields };
}

const EFFORT_ORDER: readonly string[] = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

function sortEffortLevels(levels: readonly string[]): string[] {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const level of levels) {
    if (!level || seen.has(level)) continue;
    seen.add(level);
    unique.push(level);
  }
  return unique
    .map((level, index) => ({
      level,
      rank: EFFORT_ORDER.indexOf(level.toLowerCase()),
      index,
    }))
    .sort((a, b) => {
      const ra = a.rank === -1 ? EFFORT_ORDER.length : a.rank;
      const rb = b.rank === -1 ? EFFORT_ORDER.length : b.rank;
      return ra - rb || a.index - b.index;
    })
    .map(item => item.level);
}

export function resolveEffortLevels(entry: ModelEntryView): string[] {
  const mode = entry.fields.reasoningMode.value;
  if (mode !== "effort") return [];
  const templateChoices = entry.parameterTemplate.fields.effort?.choices;
  if (Array.isArray(templateChoices) && templateChoices.length > 0) {
    return sortEffortLevels(
      templateChoices.filter((c): c is string => typeof c === "string" && c.length > 0),
    );
  }
  const modelLevels = entry.fields.effortLevels.value;
  if (Array.isArray(modelLevels) && modelLevels.length > 0) {
    return sortEffortLevels(
      modelLevels.filter(c => typeof c === "string" && c.length > 0),
    );
  }
  return ["low", "medium", "high"];
}

export function resolveEffectiveThinking(
  reasoningMode: ModelFacts["reasoningMode"],
  effortLevels: readonly string[],
  parameters: Pick<ModelParameters, "thinkingEnabled" | "effort">,
  override?: ChatThinkingOverride,
) {
  const effective = mergeChatThinking(reasoningMode, parameters, override);
  if (
    reasoningMode === "none" &&
    (override?.thinkingEnabled === true || override?.effort != null)
  )
    throw new AppError("validation", "该模型不支持思考控制");
  if (override?.effort != null) {
    if (!effective.thinkingEnabled)
      throw new AppError("validation", "关闭思考时不能同时指定思考强度");
    if (reasoningMode !== "effort")
      throw new AppError("validation", "该模型不支持思考强度档位");
    if (effortLevels.length && !effortLevels.includes(override.effort))
      throw new AppError("validation", "所选思考强度超出模型支持范围");
  }
  return effective;
}
