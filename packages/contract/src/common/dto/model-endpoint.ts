import type { ProviderOperation } from "./model.js";
import { fail } from "../validation/request.js";

export type ModelType =
  | "text-llm"
  | "image"
  | "video"
  | "tts"
  | "asr"
  | "image-recognition"
  | "embedding"
  | "rerank"
  | "music"
  | "decision";

export type ModelModality =
  | "text"
  | "image"
  | "audio"
  | "video"
  | "file"
  | "choice"
  | "vector"
  | "scores";

/** 每种模型类型一行。界面分类、筛选和登记都读这张表。 */
export interface ModelTypeDescriptor {
  modelType: ModelType;
  label: string;
  operation: ProviderOperation;
  operationLabel: string;
  primaryInput: ModelModality;
  primaryOutput: ModelModality;
}

export const modelTypeDescriptors: readonly ModelTypeDescriptor[] = [
  {
    modelType: "text-llm",
    label: "文本生成模型",
    operation: "chat",
    operationLabel: "对话与文本生成",
    primaryInput: "text",
    primaryOutput: "text",
  },
  {
    modelType: "image",
    label: "图像生成模型",
    operation: "image-generation",
    operationLabel: "图像生成与编辑",
    primaryInput: "text",
    primaryOutput: "image",
  },
  {
    modelType: "video",
    label: "视频生成模型",
    operation: "video-generation",
    operationLabel: "视频生成",
    primaryInput: "text",
    primaryOutput: "video",
  },
  {
    modelType: "music",
    label: "音乐生成模型",
    operation: "music-generation",
    operationLabel: "音乐生成",
    primaryInput: "text",
    primaryOutput: "audio",
  },
  {
    modelType: "tts",
    label: "语音合成模型",
    operation: "audio-speech",
    operationLabel: "语音合成",
    primaryInput: "text",
    primaryOutput: "audio",
  },
  {
    modelType: "asr",
    label: "语音转写模型",
    operation: "audio-transcription",
    operationLabel: "语音转写",
    primaryInput: "audio",
    primaryOutput: "text",
  },
  {
    modelType: "image-recognition",
    label: "图像识别模型",
    operation: "image-recognition",
    operationLabel: "图像识别",
    primaryInput: "image",
    primaryOutput: "text",
  },
  {
    modelType: "embedding",
    label: "嵌入模型",
    operation: "embeddings",
    operationLabel: "向量嵌入",
    primaryInput: "text",
    primaryOutput: "vector",
  },
  {
    modelType: "rerank",
    label: "重排模型",
    operation: "rerank",
    operationLabel: "重排序",
    primaryInput: "text",
    primaryOutput: "scores",
  },
  {
    modelType: "decision",
    label: "决策模型",
    operation: "decision",
    operationLabel: "决策",
    primaryInput: "text",
    primaryOutput: "choice",
  },
];

const typeByOperation = new Map(modelTypeDescriptors.map(item => [item.operation, item]));

export function modelTypeDescriptor(modelType: ModelType): ModelTypeDescriptor {
  const found = modelTypeDescriptors.find(item => item.modelType === modelType);
  if (!found) throw Error("Unknown model type");
  return found;
}

export function modelTypeForOperation(operation: ProviderOperation): ModelType {
  const found = typeByOperation.get(operation);
  if (!found) throw Error("Unknown model operation");
  return found.modelType;
}

export function operationForModelType(modelType: ModelType): ProviderOperation {
  return modelTypeDescriptor(modelType).operation;
}
export const endpointProtocols = [
  "openai-chat",
  "openai-responses",
  "anthropic-messages",
  "gemini-generate-content",
  "openai-images-generations",
  "openai-images-edits",
  "gemini-tts",
  "gemini-interactions-tts",
  "grok-video-generations",
  "openai-audio-speech",
  "openai-audio-transcriptions",
  "openai-embeddings",
  "openai-batch",
  "cohere-rerank",
  "jev-decision",
] as const;
export type EndpointProtocol = (typeof endpointProtocols)[number];
export const protocolFamilies = [
  "openai",
  "anthropic",
  "gemini",
  "grok-video",
  "cohere",
  "jev",
] as const;
export type ProtocolFamily = (typeof protocolFamilies)[number];
const routeFamilies: Record<EndpointProtocol, ProtocolFamily> = {
  "openai-chat": "openai",
  "openai-responses": "openai",
  "anthropic-messages": "anthropic",
  "gemini-generate-content": "gemini",
  "openai-images-generations": "openai",
  "openai-images-edits": "openai",
  "gemini-tts": "gemini",
  "gemini-interactions-tts": "gemini",
  "grok-video-generations": "grok-video",
  "openai-audio-speech": "openai",
  "openai-audio-transcriptions": "openai",
  "openai-embeddings": "openai",
  "openai-batch": "openai",
  "cohere-rerank": "cohere",
  "jev-decision": "jev",
};
export interface ProtocolFamilyDescriptor {
  family: ProtocolFamily;
  label: string;
  nativeVersionPath: string;
  catalogPath?: string;
  supportsCatalog: boolean;
  defaultProtocol?: EndpointProtocol;
}
export const protocolFamilyDescriptors: Record<ProtocolFamily, ProtocolFamilyDescriptor> =
  {
    openai: {
      family: "openai",
      label: "OpenAI 协议族",
      nativeVersionPath: "/v1",
      catalogPath: "models",
      supportsCatalog: true,
    },
    anthropic: {
      family: "anthropic",
      label: "Anthropic 协议族",
      nativeVersionPath: "/v1",
      catalogPath: "models",
      supportsCatalog: true,
    },
    gemini: {
      family: "gemini",
      label: "Gemini 协议族",
      nativeVersionPath: "/v1beta",
      catalogPath: "models",
      supportsCatalog: true,
    },
    "grok-video": {
      family: "grok-video",
      label: "Grok 视频协议族",
      nativeVersionPath: "/v1",
      supportsCatalog: false,
      defaultProtocol: "grok-video-generations",
    },
    cohere: {
      family: "cohere",
      label: "Cohere 协议族",
      nativeVersionPath: "/v2",
      supportsCatalog: false,
    },
    jev: {
      family: "jev",
      label: "Jev 决策协议族",
      nativeVersionPath: "/v1",
      supportsCatalog: false,
      defaultProtocol: "jev-decision",
    },
  };
export function resolveEndpointProtocol(
  protocol: unknown,
  family?: unknown,
): EndpointProtocol {
  if (family !== undefined && !protocolFamilies.includes(family as ProtocolFamily))
    return fail("protocolFamily");
  if (protocol == null && family) {
    const fallback = protocolFamilyDescriptors[family as ProtocolFamily].defaultProtocol;
    if (
      fallback &&
      endpointProtocols.filter(id => routeFamilies[id] === family).length === 1 &&
      !modelEndpointDescriptor(fallback).chatExecutable
    )
      return fallback;
  }
  const value = protocol as EndpointProtocol;
  if (
    !endpointProtocols.includes(value) ||
    (family !== undefined && routeFamilies[value] !== family)
  )
    return fail("protocol");
  return value;
}
export interface ModelEndpointDescriptor {
  protocol: EndpointProtocol;
  protocolFamily: ProtocolFamily;
  label: string;
  /** 兼容字段：由 operation 推导的单值类型。筛选与保存校验读 supportedModelTypes。 */
  modelType: ModelType;
  /** 端点显式声明支持的模型类型；增加类型须同时具备对应的操作、参数模板和输入输出组合映射。 */
  supportedModelTypes: readonly ModelType[];
  operation: ProviderOperation;
  ioProfile: string;
  requiredInputs: readonly string[];
  optionalInputs: readonly string[];
  outputs: readonly string[];
  method: "POST";
  modelIdLocation: "path" | "body";
  bodyEncodings: readonly ("json" | "multipart")[];
  optionalMask?: boolean;
  statusPath?: string;
  relativePath: string;
  /**
   * 同一协议被不同供应商挂在不同的资源名下时，允许路由用 relativePath 覆盖这里给出的默认路径。
   * 只有带此标记的端点接受覆盖。
   */
  pathOverridable?: true;
  authentication: "bearer" | "x-api-key" | "x-goog-api-key";
  result: "text" | "image" | "audio" | "task" | "vector" | "scores" | "choice";
  canDiscover: boolean;
  chatExecutable: boolean;
  /** 不出现在连接配置和默认端点清单中。仅批处理标记为支持的型号可选用。 */
  hidden?: boolean;
}
function endpoint(
  protocol: EndpointProtocol,
  label: string,
  supportedModelTypes: readonly ModelType[],
  operation: ProviderOperation,
  ioProfile: string,
  relativePath: string,
  requiredInputs: string[],
  optionalInputs: string[],
  outputs: string[],
  result: ModelEndpointDescriptor["result"],
  authentication: ModelEndpointDescriptor["authentication"] = "bearer",
  hidden = false,
  pathOverridable = false,
): ModelEndpointDescriptor {
  return {
    protocol,
    protocolFamily: routeFamilies[protocol],
    label,
    modelType: modelTypeForOperation(operation),
    supportedModelTypes,
    operation,
    ioProfile,
    requiredInputs,
    optionalInputs,
    outputs,
    relativePath,
    ...(pathOverridable && { pathOverridable: true as const }),
    method: "POST",
    modelIdLocation:
      protocol === "gemini-tts" || protocol === "gemini-generate-content"
        ? "path"
        : "body",
    bodyEncodings:
      protocol === "openai-images-edits"
        ? ["multipart", "json"]
        : protocol === "openai-audio-transcriptions"
          ? ["multipart"]
          : ["json"],
    ...(protocol === "openai-images-edits" && { optionalMask: true }),
    ...(protocol === "grok-video-generations" && { statusPath: "videos/{request_id}" }),
    authentication,
    result,
    canDiscover: protocolFamilyDescriptors[routeFamilies[protocol]].supportsCatalog,
    chatExecutable: operation === "chat" && !hidden,
    ...(hidden ? { hidden: true } : {}),
  };
}
// Each path is relative to an API root including its version prefix.
export const modelEndpointDescriptors: readonly ModelEndpointDescriptor[] = [
  endpoint(
    "openai-chat",
    "OpenAI Chat Completions",
    ["text-llm"],
    "chat",
    "text",
    "chat/completions",
    ["text"],
    ["image"],
    ["text"],
    "text",
  ),
  endpoint(
    "openai-responses",
    "OpenAI Responses",
    ["text-llm"],
    "chat",
    "text",
    "responses",
    ["text"],
    ["image"],
    ["text"],
    "text",
  ),
  endpoint(
    "anthropic-messages",
    "Anthropic Messages",
    ["text-llm"],
    "chat",
    "text",
    "messages",
    ["text"],
    ["image"],
    ["text"],
    "text",
    "x-api-key",
  ),
  endpoint(
    "gemini-generate-content",
    "Gemini GenerateContent",
    ["text-llm"],
    "chat",
    "text",
    "models/{model}:generateContent",
    ["text"],
    ["image", "audio", "video"],
    ["text"],
    "text",
    "x-goog-api-key",
  ),
  endpoint(
    "openai-images-generations",
    "OpenAI 图片生成",
    ["image"],
    "image-generation",
    "generate",
    "images/generations",
    ["text"],
    [],
    ["image"],
    "image",
  ),
  endpoint(
    "openai-images-edits",
    "OpenAI 图片编辑",
    ["image"],
    "image-generation",
    "edit",
    "images/edits",
    ["text", "image"],
    [],
    ["image"],
    "image",
  ),
  endpoint(
    "gemini-tts",
    "Gemini TTS · GenerateContent",
    ["tts"],
    "audio-speech",
    "tts",
    "models/{model}:generateContent",
    ["text"],
    [],
    ["audio"],
    "audio",
    "x-goog-api-key",
  ),
  endpoint(
    "gemini-interactions-tts",
    "Gemini TTS · Interactions",
    ["tts"],
    "audio-speech",
    "tts",
    "interactions",
    ["text"],
    [],
    ["audio"],
    "audio",
    "x-goog-api-key",
  ),
  endpoint(
    "grok-video-generations",
    "Grok 视频生成",
    ["video"],
    "video-generation",
    "video",
    "videos/generations",
    ["text"],
    ["image"],
    ["video"],
    "task",
  ),
  endpoint(
    "openai-audio-speech",
    "OpenAI 语音合成",
    ["tts"],
    "audio-speech",
    "tts",
    "audio/speech",
    ["text"],
    [],
    ["audio"],
    "audio",
  ),
  endpoint(
    "openai-audio-transcriptions",
    "OpenAI 语音转写",
    ["asr"],
    "audio-transcription",
    "transcribe",
    "audio/transcriptions",
    ["audio"],
    [],
    ["text"],
    "text",
  ),
  endpoint(
    "openai-embeddings",
    "OpenAI Embeddings",
    ["embedding"],
    "embeddings",
    "embed",
    "embeddings",
    ["text"],
    [],
    ["vector"],
    "vector",
  ),
  endpoint(
    "openai-batch",
    "OpenAI Batch",
    ["text-llm"],
    "chat",
    "batch",
    "batches",
    ["text"],
    [],
    ["text"],
    "task",
    "bearer",
    true,
  ),
  endpoint(
    "cohere-rerank",
    "Cohere Rerank",
    ["rerank"],
    "rerank",
    "rerank",
    "rerank",
    ["text"],
    [],
    ["scores"],
    "scores",
  ),
  endpoint(
    "jev-decision",
    "Jev Decision",
    ["decision"],
    "decision",
    "decision",
    "systemone",
    ["text", "choice"],
    ["image"],
    ["choice"],
    "choice",
    "bearer",
    false,
    true,
  ),
];
export function modelEndpointDescriptor(
  protocol: EndpointProtocol,
): ModelEndpointDescriptor {
  const descriptor = modelEndpointDescriptors.find(x => x.protocol === protocol);
  if (!descriptor) throw Error("Unknown model endpoint type");
  return descriptor;
}

/** 目录发现模式：与推理协议族解耦。 */
export type CatalogDiscoveryMode =
  | "vendor-full"
  | "vendor-filtered"
  | "protocol-native"
  | "static"
  | "manual-only";

/** 目录数据来源：协议族目录、站点公共目录、站点 Key 目录或随包静态清单。 */
export type ModelCatalogSourceKind =
  | ProtocolFamily
  | "site-catalog"
  | "openrouter-catalog"
  | "qianwen-catalog"
  | "openrouter-key"
  | "static";

export const modelCatalogSources = [
  ...protocolFamilies,
  "site-catalog",
  "openrouter-catalog",
  "qianwen-catalog",
  "openrouter-key",
  "static",
] as const;

/** 上游响应是否返回端点声明；未返回时全部模型记为「未返回端点声明」。 */
export type EndpointDeclarationState = "returned" | "not-returned";

/**
 * 上游对单个协议端点的声明，按原样保留，包括本地尚未适配的协议键和缺少路径的声明。
 * 一项声明可以关联多个本地端点。
 */
export interface UpstreamEndpointDeclaration {
  /** 上游原始协议键，按原样保留。 */
  key: string;
  /** 展示名称；上游未提供名称时即原始键。 */
  displayName: string;
  /** 上游给出的请求路径；未给出时为 null。 */
  path: string | null;
  method: string | null;
  /** 声明取自 Key 列表、NewAPI 站点公开目录或 OpenRouter 公开目录。 */
  source: "key-catalog" | "site-catalog" | "openrouter-catalog";
  /** 确认该声明的协议族及其族绑定修订；站点公共元数据时为 null。 */
  protocolFamily: ProtocolFamily | null;
  familyBindingRevision: string | null;
  /** 展示地址来自上游声明、本地协议定义，或两者都没有。 */
  addressSource: "remote" | "adapter" | "unknown";
  /** 上游声明的协议在本地有对应适配时记为已适配，否则记为未知协议。 */
  adaptation: "adapted" | "unadapted";
  /** 该声明关联的本地端点；未适配时为空数组。 */
  protocols: EndpointProtocol[];
  /**
   * 展示地址，只用于展示。来自上游声明时已按站点根解析；
   * 来自本地协议定义时由宿主按已配置连接解析；没有地址时为 null。
   */
  address: string | null;
}
