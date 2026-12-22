import {
  modelEndpointDescriptors,
  modelTypeDescriptors,
  protocolFamilyDescriptors,
} from "@astra-conductor/contract/common";
import type { ModelFacts, ModelParameters } from "@astra-conductor/contract/graph-agent";

export function endpointLabel(protocol: string): string {
  return modelEndpointDescriptors.find(d => d.protocol === protocol)?.label ?? protocol;
}

export function protocolFamilyLabel(family: string): string {
  return (
    protocolFamilyDescriptors[family as keyof typeof protocolFamilyDescriptors]?.label ??
    family
  );
}

export const operationLabels: Record<string, string> = Object.fromEntries(
  modelTypeDescriptors.map(item => [item.operation, item.operationLabel]),
);

export const typeLabels: Record<string, string> = Object.fromEntries(
  modelTypeDescriptors.map(item => [item.modelType, item.label]),
);

export const modalityLabels: Record<string, string> = {
  text: "文本",
  image: "图像",
  audio: "音频",
  video: "视频",
  file: "文件",
  vector: "向量",
  scores: "分数",
  choice: "选择",
};

export const factLabels: Record<keyof ModelFacts, string> = {
  contextWindow: "上下文窗口",
  maxInputTokens: "最大输入 Token",
  maxOutputTokens: "模型最大输出 Token",
  operations: "支持的操作",
  inputModalities: "输入模态",
  outputModalities: "输出模态",
  vision: "视觉输入",
  toolCalling: "工具调用",
  parallelToolCalling: "并行工具调用",
  structuredOutput: "结构化输出",
  promptCacheRead: "缓存读取",
  promptCacheWrite: "缓存写入",
  reasoningOutputMode: "公开思考内容",
  reasoningMode: "推理模式",
  effortLevels: "可选推理强度",
  defaultEffort: "默认推理强度",
  unsupportedParameters: "不支持的参数",
  asyncMode: "结果返回方式",
  batchSupported: "批处理支持",
  maxOutputDurationSeconds: "最长输出时长",
  maxInputCharacters: "最大输入字符",
  maxInputDurationSeconds: "最长输入时长",
  maxBatchSize: "批量上限",
  maxDimensions: "最大维度",
  maxCandidates: "候选数上限",
};

export const valueLabels: Record<string, string> = {
  sync: "同步返回",
  poll: "进度查询",
  notify: "完成通知",
  full: "全文",
  summary: "摘要",
  "activity-only": "仅阶段",
  unknown: "未知",
  unsupported: "不支持",
  supported: "支持",
  none: "无",
  effort: "可调强度",
  "native-state": "原生推理状态",
  json: "JSON",
  schema: "JSON Schema",
  ...modalityLabels,
  ...operationLabels,
};

export function formatEffortLabel(value: string): string {
  if (!value) return value;
  return value.charAt(0).toUpperCase() + value.slice(1);
}

export const parameterLabels: Partial<Record<keyof ModelParameters, string>> = {
  maxOutputTokens: "请求输出预算（tokens）",
  contextWindow: "上下文预算（tokens）",
  temperature: "温度（temperature）",
  topP: "Top P",
  thinkingEnabled: "启用思考",
  effort: "推理强度",
  maxConcurrency: "并发上限",
  rpm: "每分钟请求数（RPM）",
  tpm: "每分钟 Token（TPM）",
  stopSequences: "停止序列",
  speed: "语速",
  language: "语种",
  timestampGranularities: "时间戳粒度",
  size: "尺寸",
  quality: "质量",
  count: "生成数量",
  voice: "音色",
  format: "格式",
  durationSeconds: "时长（秒）",
  dimensions: "向量维度",
  topK: "返回数量",
};

export const paramKeys: Record<string, (keyof ModelParameters)[]> = {
  chat: [
    "thinkingEnabled",
    "maxOutputTokens",
    "contextWindow",
    "effort",
    "temperature",
    "topP",
  ],
  "image-generation": ["size", "quality", "count", "format"],
  "video-generation": ["size", "quality", "durationSeconds", "format"],
  "audio-speech": ["voice", "format"],
  "audio-transcription": ["format"],
  "music-generation": ["durationSeconds", "format"],
  embeddings: ["dimensions"],
  rerank: ["topK"],
  decision: [],
};

export const factSourceLabels: Record<string, string> = {
  default: "默认",
  remote: "远端目录",
  preset: "型号预置",
  policy: "供应商策略",
  type: "类型固定",
  user: "用户覆盖",
  series: "系列参考",
  clear: "恢复继承",
  unknown: "未知",
};

export const parameterSourceLabels: Record<string, string> = {
  remote: "远端默认",
  preset: "型号建议",
  default: "协议默认",
};

export const priceSourceLabels: Record<string, string> = {
  preset: "预置报价",
  remote: "远端报价",
  unknown: "未知",
};

export const presenceLabels: Record<string, string> = {
  remote: "目录",
  manual: "手工",
  "remote-and-manual": "目录 / 手工",
  missing: "已缺失",
};

export const chargeStatusLabels = {
  estimated: "估算",
  actual: "实际扣款",
  partial: "部分估算",
  unknown: "费用未知",
  included: "套餐内",
  blocked: "额度不足",
} as const;

export const estimateStatusLabels = {
  estimated: "估算",
  partial: "部分估算",
  unknown: "未知",
  included: "套餐内",
  blocked: "超出权益",
} as const;

export const priceKindLabels: Record<string, string> = {
  input: "输入",
  output: "输出",
  "cache-read": "缓存读取",
  "cache-write": "缓存写入",
};

export const basicPriceKinds = ["input", "output", "cache-read", "cache-write"] as const;
export type BasicPriceKind = (typeof basicPriceKinds)[number];

export function catalogSourceLabel(source: string | null): string {
  if (source === "static") return "内置套餐清单";
  if (source === "site-catalog") return "New API 站点目录";
  if (source === "qianwen-catalog") return "千问 Token Plan 站点目录";
  if (source === "openrouter-key") return "OpenRouter Key 权限目录";
  if (source === "openrouter-catalog") return "OpenRouter 公开目录";
  if (!source) return "未知";
  const familyName = protocolFamilyLabel(source).replace(/\s*协议族$/, "");
  return `${familyName} 协议目录`;
}

export function stripErrorPrefix(message: string): string {
  return message.replace(/^(?:Error|TypeError):\s*/i, "").trim();
}

export const rateUnitLabels: Record<string, string> = {
  token: "tokens",
  tokens: "tokens",
  "million-tokens": "百万 tokens",
  "1M tokens": "百万 tokens",
  image: "张",
  second: "秒",
  request: "次",
  pixel: "像素",
  byte: "字节",
};

export const priceFieldLabels: Record<BasicPriceKind, string> = {
  input: "输入单价 / 百万 tokens",
  output: "输出单价 / 百万 tokens",
  "cache-read": "缓存读取单价 / 百万 tokens",
  "cache-write": "缓存写入单价 / 百万 tokens",
};

export const capabilityFilterLabels: Record<string, string> = {
  call: "可试聊",
  tool: "工具调用",
  structured: "结构化输出",
};

export const evidenceFilterLabels: Record<string, string> = {
  manual: "手工登记",
  remote: "远端目录",
  missing: "已缺失",
};

export const accessFilterLabels: Record<string, string> = {
  api: "API 按量",
  subscription: "订阅",
};

export function authTagTone(
  method?: string,
): "brand" | "blue" | "green" | "amber" | "neutral" {
  switch (method) {
    case "browser-oauth":
      return "brand";
    case "cli-import":
      return "blue";
    case "device-code":
      return "amber";
    case "api-key":
      return "green";
    default:
      return "neutral";
  }
}

export function defaultMeterForOperation(operation: string): {
  meter: string;
  quantity: number;
  unit: string;
} {
  switch (operation) {
    case "image-generation":
      return { meter: "images", quantity: 1, unit: "image" };
    case "video-generation":
      return { meter: "videoSeconds", quantity: 1, unit: "second" };
    case "audio-speech":
    case "audio-transcription":
    case "music-generation":
      return { meter: "outputAudioSeconds", quantity: 1, unit: "second" };
    case "embeddings":
    case "chat":
      return { meter: "uncachedInputTokens", quantity: 1_000_000, unit: "token" };
    default:
      return { meter: "requests", quantity: 1, unit: "request" };
  }
}

export function defaultUnitForMeter(meter: string): { quantity: number; unit: string } {
  if (meter.toLowerCase().includes("token"))
    return { quantity: 1_000_000, unit: "token" };
  switch (meter) {
    case "images":
      return { quantity: 1, unit: "image" };
    case "outputPixels":
      return { quantity: 1_000_000, unit: "pixel" };
    case "videoSeconds":
    case "outputAudioSeconds":
      return { quantity: 1, unit: "second" };
    case "bytes":
      return { quantity: 1_048_576, unit: "byte" };
    default:
      return { quantity: 1, unit: "request" };
  }
}
