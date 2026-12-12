import type { ModelFacts, ModelParameters } from "./model.js";
import { modelTypeDescriptor, type ModelType } from "./model-endpoint.js";

export type FactRole = "editable" | "readonly" | "derived" | "hidden";

const capacity: Record<ModelType, readonly (keyof ModelFacts)[]> = {
  "text-llm": ["contextWindow", "maxInputTokens", "maxOutputTokens"],
  image: [],
  video: ["maxOutputDurationSeconds"],
  music: ["maxOutputDurationSeconds"],
  tts: ["maxInputCharacters"],
  asr: ["maxInputDurationSeconds"],
  "image-recognition": ["maxBatchSize"],
  embedding: ["maxInputTokens", "maxBatchSize", "maxDimensions"],
  rerank: ["maxInputTokens", "maxBatchSize"],
  decision: ["contextWindow", "maxInputTokens", "maxOutputTokens", "maxCandidates"],
};

const textFacts: readonly (keyof ModelFacts)[] = [
  "toolCalling",
  "structuredOutput",
  "promptCacheRead",
  "promptCacheWrite",
  "reasoningMode",
  "parallelToolCalling",
  "reasoningOutputMode",
  "effortLevels",
  "defaultEffort",
];

const sharedFacts: readonly (keyof ModelFacts)[] = [
  "inputModalities",
  "outputModalities",
  "unsupportedParameters",
  "asyncMode",
  "batchSupported",
];

/** 类型决定字段是可编辑、只读、派生还是隐藏。启用条件未满足时仍显示，只是禁用。 */
export function factRole(type: ModelType, field: keyof ModelFacts): FactRole {
  if (field === "vision") return "derived";
  if (field === "operations") return "readonly";
  if (sharedFacts.includes(field)) return "editable";
  if (capacity[type].includes(field)) return "editable";
  if (type === "text-llm" && textFacts.includes(field)) return "editable";
  return "hidden";
}

export function factEnabled(
  type: ModelType,
  field: keyof ModelFacts,
  facts: Pick<ModelFacts, "toolCalling" | "reasoningMode">,
): boolean {
  if (factRole(type, field) !== "editable") return false;
  if (field === "parallelToolCalling") return facts.toolCalling === "supported";
  if (field === "reasoningOutputMode")
    return facts.reasoningMode === "effort" || facts.reasoningMode === "native-state";
  if (field === "effortLevels" || field === "defaultEffort")
    return facts.reasoningMode === "effort";
  return true;
}

const tokenTypes = new Set<ModelType>(["text-llm", "embedding", "rerank", "decision"]);

const parametersByType: Record<ModelType, readonly (keyof ModelParameters)[]> = {
  "text-llm": [
    "thinkingEnabled",
    "effort",
    "maxOutputTokens",
    "contextWindow",
    "temperature",
    "topP",
    "topK",
    "stopSequences",
  ],
  image: ["size", "quality", "count", "format"],
  video: ["size", "quality", "durationSeconds", "format"],
  music: ["durationSeconds", "format"],
  tts: ["voice", "format", "speed", "language"],
  asr: ["format", "language", "timestampGranularities"],
  "image-recognition": [],
  embedding: ["dimensions", "format"],
  rerank: ["topK"],
  decision: [],
};

export const callLevelParameters = ["maxConcurrency", "rpm", "tpm"] as const;

export function parameterApplies(type: ModelType, field: keyof ModelParameters): boolean {
  if (field === "maxConcurrency" || field === "rpm") return true;
  if (field === "tpm") return tokenTypes.has(type);
  return parametersByType[type].includes(field);
}

export function formatParameterLabel(type: ModelType): string {
  switch (type) {
    case "image":
      return "输出格式";
    case "tts":
      return "音频格式";
    case "asr":
      return "响应格式";
    case "embedding":
      return "编码格式";
    default:
      return "格式";
  }
}

export function primaryModalities(type: ModelType): { input: string; output: string } {
  const descriptor = modelTypeDescriptor(type);
  return { input: descriptor.primaryInput, output: descriptor.primaryOutput };
}

export const modelModalities = [
  "text",
  "image",
  "audio",
  "video",
  "file",
  "choice",
  "vector",
  "scores",
] as const;
