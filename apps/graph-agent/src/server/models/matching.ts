import { randomUUID } from "node:crypto";
import {
  factRole,
  parameterApplies,
  primaryModalities,
  modelEndpointDescriptor,
  type MatchOpenRouterRequest,
  type OpenRouterCandidate,
  type ModelEntryView,
  type ModelFacts,
  type ModelParameters,
  type SaveModelDraftRequest,
  type ModelOverrides,
} from "@astra-conductor/contract/graph-agent";
import {
  openRouterCatalogUrl,
  type OpenRouterSkipReason,
  type OpenRouterSkippedItem,
  type RouterModel,
} from "@astra-conductor/core/internal";
import { priceKey } from "./resolution.js";

const openRouterFieldLabels: Record<string, string> = {
  inputModalities: "输入模态",
  outputModalities: "输出模态",
  temperature: "默认温度",
  top_p: "核采样 (top_p)",
  top_k: "候选采样 (top_k)",
  frequency_penalty: "频率惩罚",
  presence_penalty: "存在惩罚",
  repetition_penalty: "重复惩罚",
  min_p: "最小概率阈值",
  top_a: "自适应采样 (top_a)",
  seed: "随机种子",
  max_tokens: "最大输出",
  prompt: "输入单价",
  completion: "输出单价",
  input_cache_read: "缓存读取单价",
  input_cache_write: "缓存写入单价",
  image: "输入图像单价",
  image_output: "图像输出单价",
  image_token: "图像输入 token 单价",
  request: "单次请求费",
  web_search: "联网搜索单价",
  internal_reasoning: "推理 token 单价",
  audio: "音频输入单价",
  audio_output: "音频输出单价",
  input_audio_cache: "音频缓存单价",
  input_cache_write_1h: "1 小时缓存写入单价",
};

const openRouterSkipReasons: Record<OpenRouterSkipReason, string> = {
  "unknown-modality": "包含未识别模态",
  "default-out-of-range": "默认值超出有效范围",
  "unsupported-default": "默认参数暂不支持",
  "unknown-price-field": "未识别计费项",
  "invalid-price-amount": "非固定或超出精度的报价",
  "unsupported-override": "条件规则无法无损转换",
};

function formatOpenRouterSkipped(item: OpenRouterSkippedItem) {
  const label =
    item.reason === "unsupported-override" && item.index !== undefined
      ? `条件费率 #${item.index + 1}`
      : (openRouterFieldLabels[item.field] ?? item.field);
  return {
    field: item.field,
    label,
    reason: openRouterSkipReasons[item.reason],
  };
}

const factLabels: Partial<Record<keyof ModelFacts, string>> = {
  contextWindow: "上下文窗口",
  maxInputTokens: "最大输入",
  maxOutputTokens: "最大输出",
  inputModalities: "输入模态",
  outputModalities: "输出模态",
  toolCalling: "工具调用",
  parallelToolCalling: "并行工具调用",
  structuredOutput: "结构化输出",
  promptCacheRead: "缓存读取",
  promptCacheWrite: "缓存写入",
  reasoningOutputMode: "推理输出方式",
  reasoningMode: "推理模式",
  effortLevels: "思考强度选项",
  defaultEffort: "默认思考强度",
  unsupportedParameters: "不支持的参数",
  asyncMode: "异步交付模式",
  batchSupported: "批处理支持",
  maxOutputDurationSeconds: "最大输出时长",
  maxInputCharacters: "最大输入字符数",
  maxInputDurationSeconds: "最大输入时长",
  maxBatchSize: "最大批量大小",
  maxDimensions: "最大向量维度",
  maxCandidates: "最大候选数",
};

const parameterLabels: Partial<Record<keyof ModelParameters, string>> = {
  thinkingEnabled: "启用思考",
  effort: "思考强度",
  contextWindow: "上下文窗口",
  maxOutputTokens: "最大输出",
  temperature: "温度",
  topP: "核采样 (top_p)",
  topK: "候选采样 (top_k)",
  maxConcurrency: "最大并发",
  rpm: "每分钟请求数",
  tpm: "每分钟 token 数",
  stopSequences: "停止序列",
  speed: "语速",
  language: "语言",
  timestampGranularities: "时间戳粒度",
  size: "尺寸",
  quality: "质量",
  count: "生成数量",
  voice: "音色",
  format: "输出格式",
  durationSeconds: "时长",
  dimensions: "向量维度",
};

export function projectMatch(
  row: RouterModel,
  entry: ModelEntryView,
  input: MatchOpenRouterRequest,
): OpenRouterCandidate {
  const { model, types } = row;
  const { modelType: type } = input;
  const candidate: OpenRouterCandidate = {
    matchId: randomUUID(),
    modelId: model.modelId,
    displayName: model.displayName,
    observedAt: row.observedAt,
    referenceUrl: openRouterCatalogUrl,
    modelTypes: types,
    changes: [],
    parameterChanges: [],
    priceChanges: [],
    skipped: row.skipped.map(formatOpenRouterSkipped),
  };
  if (!types.includes(type)) return candidate;
  const ep = input.selection.protocol
    ? modelEndpointDescriptor(input.selection.protocol)
    : null;
  const primary = primaryModalities(type);
  for (const field of Object.keys(model.facts) as (keyof ModelFacts)[]) {
    const value = model.facts[field];
    if (value == null || field === "operations" || field === "vision") continue;
    const fieldLabel = factLabels[field] ?? field;
    if (factRole(type, field) !== "editable") {
      candidate.skipped.push({
        field,
        label: fieldLabel,
        reason: "不适用于当前模型类型",
      });
      continue;
    }
    if (field === "outputModalities" || field === "inputModalities") {
      const list = model.facts[field]!;
      const required =
        field === "outputModalities"
          ? [primary.output]
          : ep
            ? [...ep.requiredInputs]
            : [primary.input];
      if (!list.length || required.some(v => !list.includes(v))) {
        candidate.skipped.push({
          field,
          label: fieldLabel,
          reason: "与当前输入输出组合不符",
        });
        continue;
      }
      if (field === "outputModalities") {
        if (list.length === 1) continue;
        candidate.changes.push({
          field,
          operation: "set",
          value: [required[0], ...list.filter(v => v !== required[0])],
        });
        continue;
      }
    }
    candidate.changes.push({
      field,
      operation: "set",
      value,
    } as OpenRouterCandidate["changes"][number]);
  }
  for (const field of Object.keys(
    model.catalogParameters ?? {},
  ) as (keyof ModelParameters)[]) {
    const value = model.catalogParameters![field];
    const rule = entry.parameterTemplate.fields[field];
    if (
      value == null ||
      !rule ||
      !parameterApplies(type, field) ||
      entry.routeFacts.unsupportedParameters?.includes(field) ||
      (typeof value === "number" &&
        (value < (rule.minimum ?? -Infinity) || value > (rule.maximum ?? Infinity))) ||
      (rule.choices && !rule.choices.includes(value))
    ) {
      candidate.skipped.push({
        field,
        label: parameterLabels[field] ?? field,
        reason: "与当前参数模板不符",
      });
      continue;
    }
    candidate.parameterChanges.push({ field, operation: "set", value });
  }
  for (const { amount, ...key } of model.prices) {
    if (type === "text-llm" || (type === "embedding" && key.kind === "input"))
      candidate.priceChanges.push({ operation: "set", key, amount });
  }
  const card = model.catalogRateCard;
  if (card) {
    const lines = card.chargeLines.filter(line => {
      if (line.meter === "outputImageTokens")
        return input.operation === "image-generation";
      if (line.meter === "inputImages")
        return (
          input.operation === "chat" && model.facts.inputModalities?.includes("image")
        );
      return true;
    });
    const ids = new Set(lines.map(l => l.lineId));
    const overrides = card.overrides.flatMap(rule => {
      if (rule.mode !== "replace") return [];
      const setAmounts = Object.fromEntries(
        Object.entries(rule.setAmounts).filter(([key]) => ids.has(key)),
      );
      return Object.keys(setAmounts).length ? [{ ...rule, setAmounts }] : [];
    });
    if (lines.length !== card.chargeLines.length)
      candidate.skipped.push({
        field: "image_pricing",
        label: "图像计费项",
        reason: "不适用于当前操作",
      });
    if (
      lines.length &&
      (overrides.length || lines.length > candidate.priceChanges.length)
    )
      candidate.rateCard = { ...card, chargeLines: lines, overrides };
  }
  return candidate;
}

export function recordImport(
  layer: ModelOverrides,
  input: SaveModelDraftRequest,
  plan: string,
  candidate?: OpenRouterCandidate,
) {
  const source = candidate
    ? {
        modelId: candidate.modelId,
        observedAt: candidate.observedAt,
        referenceUrl: candidate.referenceUrl,
      }
    : undefined;
  const update = (key: string, matches: boolean) => {
    if (matches && source) (layer.importSources ??= {})[key] = source;
    else if (layer.importSources) delete layer.importSources[key];
  };
  for (const c of input.changes)
    update(
      "fact:" + c.field,
      !!candidate?.changes.some(
        x =>
          x.field === c.field &&
          c.operation === "set" &&
          x.operation === "set" &&
          JSON.stringify(x.value) === JSON.stringify(c.value),
      ),
    );
  for (const c of input.parameterChanges)
    update(
      "parameter:" + c.field,
      !!candidate?.parameterChanges.some(
        x =>
          x.field === c.field &&
          c.operation === "set" &&
          x.operation === "set" &&
          x.value === c.value,
      ),
    );
  for (const c of input.priceChanges)
    update(
      "price:" + plan + ":" + priceKey(c.key),
      !!candidate?.priceChanges.some(
        x =>
          priceKey(x.key) === priceKey(c.key) &&
          x.operation === "set" &&
          c.operation === "set" &&
          x.amount === c.amount,
      ),
    );
  if (input.rateCard !== undefined)
    update(
      "card:" + plan,
      !!candidate?.rateCard &&
        candidate.rateCard.rateCardId === input.rateCard?.rateCardId,
    );
  if (layer.importSources && !Object.keys(layer.importSources).length)
    delete layer.importSources;
}
