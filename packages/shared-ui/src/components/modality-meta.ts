import type { ModelModality, ModelType } from "@astra-conductor/contract/common";
import type { BuiltinIconName } from "./icons";

export interface ModalityVisualMeta {
  key: ModelModality;
  label: string;
  icon: BuiltinIconName;
  tone: ModelModality;
}

export interface ModelTypeVisualMeta {
  key: ModelType;
  label: string;
  icon: BuiltinIconName;
  tone: ModelModality;
}

export const MODALITY_ORDER: readonly ModelModality[] = [
  "text",
  "image",
  "audio",
  "video",
  "file",
  "choice",
  "vector",
  "scores",
];

export const MODALITY_META: Readonly<Record<ModelModality, ModalityVisualMeta>> = {
  text: { key: "text", label: "文本", icon: "modality-text", tone: "text" },
  image: { key: "image", label: "图像", icon: "modality-image", tone: "image" },
  audio: { key: "audio", label: "音频", icon: "modality-audio", tone: "audio" },
  video: { key: "video", label: "视频", icon: "modality-video", tone: "video" },
  file: { key: "file", label: "文件", icon: "modality-file", tone: "file" },
  choice: { key: "choice", label: "选择", icon: "modality-choice", tone: "choice" },
  vector: { key: "vector", label: "向量", icon: "modality-vector", tone: "vector" },
  scores: { key: "scores", label: "分数", icon: "modality-scores", tone: "scores" },
};

export const MODEL_TYPE_ORDER: readonly ModelType[] = [
  "text-llm",
  "image",
  "video",
  "music",
  "tts",
  "asr",
  "image-recognition",
  "embedding",
  "rerank",
  "decision",
];

/**
 * 目录行与标题区的模型类型视觉映射。
 * 多数类型复用主输出模态图标；主输出无法区分的类型使用专用线性图标。
 */
export const MODEL_TYPE_META: Readonly<Record<ModelType, ModelTypeVisualMeta>> = {
  "text-llm": {
    key: "text-llm",
    label: "文本生成模型",
    icon: "modality-text",
    tone: "text",
  },
  image: {
    key: "image",
    label: "图像生成模型",
    icon: "modality-image",
    tone: "image",
  },
  video: {
    key: "video",
    label: "视频生成模型",
    icon: "modality-video",
    tone: "video",
  },
  music: {
    key: "music",
    label: "音乐生成模型",
    icon: "music",
    tone: "audio",
  },
  tts: {
    key: "tts",
    label: "语音合成模型",
    icon: "modality-audio",
    tone: "audio",
  },
  asr: {
    key: "asr",
    label: "语音转写模型",
    icon: "mic",
    tone: "audio",
  },
  "image-recognition": {
    key: "image-recognition",
    label: "图像识别模型",
    icon: "image-search",
    tone: "image",
  },
  embedding: {
    key: "embedding",
    label: "嵌入模型",
    icon: "modality-vector",
    tone: "vector",
  },
  rerank: {
    key: "rerank",
    label: "重排模型",
    icon: "arrow-up-down",
    tone: "scores",
  },
  decision: {
    key: "decision",
    label: "决策模型",
    icon: "modality-choice",
    tone: "choice",
  },
};

export function getModalityMeta(modality: string): ModalityVisualMeta | undefined {
  return Object.hasOwn(MODALITY_META, modality)
    ? MODALITY_META[modality as ModelModality]
    : undefined;
}

export function getModelTypeMeta(modelType: string): ModelTypeVisualMeta | undefined {
  return Object.hasOwn(MODEL_TYPE_META, modelType)
    ? MODEL_TYPE_META[modelType as ModelType]
    : undefined;
}
