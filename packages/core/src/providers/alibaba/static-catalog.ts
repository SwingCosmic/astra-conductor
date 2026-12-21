import type {
  EndpointProtocol,
  ModelFacts,
  ModelModality,
  ProviderOperation,
  UpstreamEndpointDeclaration,
} from "@astra-conductor/contract/common";
import type { DiscoveredModel } from "../model-policy.js";
import rawTokenPlanModels from "./models.json" with { type: "json" };

export type AlibabaTokenPlanEdition = "personal" | "team" | "all";

export interface AlibabaStaticModelEntry {
  readonly modelId: string;
  readonly displayName: string;
  readonly checkedAt: string;
  readonly sourceUrl: string;
  readonly protocols: readonly EndpointProtocol[];
  readonly edition?: AlibabaTokenPlanEdition;
  readonly facts: Partial<ModelFacts>;
}

interface RawAlibabaTokenPlanModel {
  readonly modelId?: unknown;
  readonly name?: unknown;
  readonly capabilities?: unknown;
  readonly editions?: unknown;
  readonly provider?: unknown;
}

const CODING_PLAN_SOURCE = "https://help.aliyun.com/zh/model-studio/coding-plan";
const TOKEN_PLAN_SOURCE = "https://help.aliyun.com/zh/model-studio/token-plan-overview";
const CHECKED_AT = "2026-12-21";

const CODING_PROTOCOLS: readonly EndpointProtocol[] = [
  "openai-chat",
  "anthropic-messages",
];
const TOKEN_PROTOCOLS: readonly EndpointProtocol[] = [
  "openai-chat",
  "openai-responses",
  "anthropic-messages",
];

/**
 * 百炼 Coding Plan（旧版）官方支持的 6 个模型。
 * 协议限定 Chat Completions 与 Anthropic Messages，不开放 Responses。
 */
export const ALIYUN_CODING_PLAN_MODELS: readonly AlibabaStaticModelEntry[] = [
  {
    modelId: "qwen3.7-plus",
    displayName: "qwen3.7-plus",
    checkedAt: CHECKED_AT,
    sourceUrl: CODING_PLAN_SOURCE,
    protocols: CODING_PROTOCOLS,
    facts: {
      operations: ["chat"],
      contextWindow: 1_000_000,
      maxOutputTokens: 65_536,
      inputModalities: ["text", "image"],
      outputModalities: ["text"],
      vision: "supported",
      toolCalling: "supported",
      parallelToolCalling: "supported",
      structuredOutput: "schema",
      promptCacheRead: "supported",
      promptCacheWrite: "supported",
      reasoningMode: "native-state",
      reasoningOutputMode: "full",
    },
  },
  {
    modelId: "qwen3.6-plus",
    displayName: "qwen3.6-plus",
    checkedAt: CHECKED_AT,
    sourceUrl: CODING_PLAN_SOURCE,
    protocols: CODING_PROTOCOLS,
    facts: {
      operations: ["chat"],
      contextWindow: 1_000_000,
      maxOutputTokens: 65_536,
      inputModalities: ["text", "image"],
      outputModalities: ["text"],
      vision: "supported",
      toolCalling: "supported",
      parallelToolCalling: "supported",
      structuredOutput: "schema",
      promptCacheRead: "supported",
      reasoningMode: "native-state",
      reasoningOutputMode: "full",
    },
  },
  {
    modelId: "qwen3.5-plus",
    displayName: "qwen3.5-plus",
    checkedAt: CHECKED_AT,
    sourceUrl: CODING_PLAN_SOURCE,
    protocols: CODING_PROTOCOLS,
    facts: {
      operations: ["chat"],
      contextWindow: 1_000_000,
      maxOutputTokens: 65_536,
      inputModalities: ["text", "image"],
      outputModalities: ["text"],
      vision: "supported",
      toolCalling: "supported",
      parallelToolCalling: "supported",
      structuredOutput: "schema",
      promptCacheRead: "supported",
      reasoningMode: "native-state",
      reasoningOutputMode: "full",
    },
  },
  {
    modelId: "kimi-k2.5",
    displayName: "kimi-k2.5",
    checkedAt: CHECKED_AT,
    sourceUrl: CODING_PLAN_SOURCE,
    protocols: CODING_PROTOCOLS,
    facts: {
      operations: ["chat"],
      contextWindow: 262_144,
      maxOutputTokens: 65_536,
      inputModalities: ["text", "image"],
      outputModalities: ["text"],
      vision: "supported",
      toolCalling: "supported",
      parallelToolCalling: "supported",
      structuredOutput: "json",
      promptCacheRead: "supported",
      reasoningMode: "native-state",
      reasoningOutputMode: "full",
    },
  },
  {
    modelId: "glm-5",
    displayName: "glm-5",
    checkedAt: CHECKED_AT,
    sourceUrl: CODING_PLAN_SOURCE,
    protocols: CODING_PROTOCOLS,
    facts: {
      operations: ["chat"],
      contextWindow: 200_000,
      maxOutputTokens: 16_384,
      inputModalities: ["text"],
      outputModalities: ["text"],
      vision: "unsupported",
      toolCalling: "supported",
      parallelToolCalling: "supported",
      structuredOutput: "json",
      promptCacheRead: "supported",
      reasoningMode: "native-state",
      reasoningOutputMode: "full",
    },
  },
  {
    modelId: "MiniMax-M2.5",
    displayName: "MiniMax-M2.5",
    checkedAt: CHECKED_AT,
    sourceUrl: CODING_PLAN_SOURCE,
    protocols: CODING_PROTOCOLS,
    facts: {
      operations: ["chat"],
      contextWindow: 204_800,
      maxOutputTokens: 65_536,
      inputModalities: ["text"],
      outputModalities: ["text"],
      vision: "unsupported",
      toolCalling: "supported",
      parallelToolCalling: "supported",
      structuredOutput: "json",
      promptCacheRead: "supported",
      reasoningMode: "native-state",
      reasoningOutputMode: "full",
    },
  },
];

/**
 * 已知型号的补充事实（上下文窗口、最大输出、思考模式、受限参数等），
 * 与官方导出的 models.json 合并使用。
 */
const TOKEN_PLAN_MODEL_FACT_OVERRIDES: Readonly<Record<string, Partial<ModelFacts>>> = {
  auto: {
    contextWindow: 1_000_000,
    maxOutputTokens: 131_072,
    inputModalities: ["text", "image"],
    vision: "supported",
    structuredOutput: "schema",
    reasoningMode: "native-state",
    reasoningOutputMode: "full",
    unsupportedParameters: ["thinking_budget", "thinking.budget_tokens", "tool_choice"],
  },
  "qwen4-max": {
    contextWindow: 1_000_000,
    maxOutputTokens: 131_072,
    inputModalities: ["text", "image", "video"],
    structuredOutput: "schema",
    promptCacheWrite: "supported",
    reasoningMode: "effort",
    effortLevels: ["xhigh", "high", "low", "none"],
    defaultEffort: "high",
  },
  "qwen3.8-max": {
    contextWindow: 1_000_000,
    maxOutputTokens: 131_072,
    inputModalities: ["text", "image", "video"],
    structuredOutput: "schema",
    reasoningMode: "effort",
    effortLevels: ["xhigh", "high", "medium", "low", "minimal"],
    defaultEffort: "xhigh",
  },
  "qwen3.8-flash": {
    contextWindow: 1_000_000,
    maxOutputTokens: 131_072,
    inputModalities: ["text", "image", "video"],
    structuredOutput: "schema",
  },
  "qwen3.7-plus": {
    contextWindow: 1_000_000,
    maxOutputTokens: 131_072,
    structuredOutput: "schema",
  },
  "qwen3.7-max": {
    contextWindow: 1_000_000,
    maxOutputTokens: 131_072,
    structuredOutput: "schema",
  },
  "qwen3.6-flash": {
    contextWindow: 1_000_000,
    maxOutputTokens: 65_536,
    structuredOutput: "schema",
  },
  "qwen4-35b-a3b": {
    contextWindow: 1_000_000,
    maxOutputTokens: 131_072,
    structuredOutput: "schema",
  },
  "decision-model": {
    structuredOutput: "schema",
    reasoningMode: "none",
    reasoningOutputMode: "none",
  },
  "deepseek-v4.1-flash-1214": {
    contextWindow: 1_000_000,
    maxOutputTokens: 393_216,
    structuredOutput: "json",
  },
  "deepseek-v4.1-flash-1017": {
    contextWindow: 1_000_000,
    maxOutputTokens: 393_216,
    structuredOutput: "json",
  },
  "deepseek-v4.1-flash": {
    contextWindow: 1_000_000,
    maxOutputTokens: 393_216,
    structuredOutput: "json",
  },
  "deepseek-v4-pro-0813": {
    contextWindow: 1_000_000,
    maxOutputTokens: 65_536,
    structuredOutput: "json",
  },
  "deepseek-v4-pro": {
    contextWindow: 1_000_000,
    maxOutputTokens: 65_536,
    structuredOutput: "json",
  },
  "deepseek-v4-flash-0731": {
    contextWindow: 1_000_000,
    maxOutputTokens: 65_536,
    structuredOutput: "json",
  },
  "glm-5.4": {
    contextWindow: 1_000_000,
    maxOutputTokens: 131_072,
    structuredOutput: "json",
  },
  "glm-5.3": {
    contextWindow: 1_000_000,
    maxOutputTokens: 131_072,
    structuredOutput: "json",
  },
  "glm-5.2": {
    contextWindow: 1_000_000,
    maxOutputTokens: 131_072,
    structuredOutput: "json",
  },
};

function parseLocalizedModelName(rawName: unknown, fallback: string): string {
  if (typeof rawName !== "string" || !rawName.trim()) return fallback;
  try {
    const parsed = JSON.parse(rawName) as Record<string, unknown>;
    const zh = typeof parsed["zh-CN"] === "string" ? parsed["zh-CN"].trim() : "";
    const en = typeof parsed["en-US"] === "string" ? parsed["en-US"].trim() : "";
    return zh || en || fallback;
  } catch {
    return rawName.trim();
  }
}

function parseEdition(rawEditions: unknown): AlibabaTokenPlanEdition {
  if (!Array.isArray(rawEditions)) return "all";
  const set = new Set(
    rawEditions.filter((item): item is string => typeof item === "string"),
  );
  const hasPersonal = set.has("PERSONAL");
  const hasTeam = set.has("TEAM");
  if (hasPersonal && !hasTeam) return "personal";
  if (hasTeam && !hasPersonal) return "team";
  return "all";
}

function formatEditionDisplayName(
  baseName: string,
  edition: AlibabaTokenPlanEdition,
): string {
  if (edition === "personal") return `${baseName}（仅个人版）`;
  if (edition === "team") return `${baseName}（仅团队版）`;
  return baseName;
}

function deriveNonChatCapabilities(capabilities: readonly string[]): {
  operations: ProviderOperation[];
  inputModalities: ModelModality[];
  outputModalities: ModelModality[];
} | null {
  if (capabilities.includes("IG")) {
    return {
      operations: ["image-generation"],
      inputModalities: ["text", "image"],
      outputModalities: ["image"],
    };
  }
  if (capabilities.includes("VG")) {
    return {
      operations: ["video-generation"],
      inputModalities: ["text", "image"],
      outputModalities: ["video"],
    };
  }
  if (capabilities.includes("TTS")) {
    return {
      operations: ["audio-speech"],
      inputModalities: ["text"],
      outputModalities: ["audio"],
    };
  }
  if (capabilities.includes("ASR")) {
    return {
      operations: ["audio-transcription"],
      inputModalities: ["audio"],
      outputModalities: ["text"],
    };
  }
  if (capabilities.includes("Realtime-Chatting")) {
    return {
      operations: ["audio-speech"],
      inputModalities: ["audio", "text"],
      outputModalities: ["audio", "text"],
    };
  }
  return null;
}

export interface AlibabaOfficialModelMetadata {
  readonly modelId: string;
  readonly displayName: string;
  readonly edition: AlibabaTokenPlanEdition;
  readonly isChat: boolean;
  readonly facts: Partial<ModelFacts>;
}

export function parseAlibabaOfficialModels(
  raw: unknown,
): readonly AlibabaOfficialModelMetadata[] {
  if (!Array.isArray(raw)) {
    throw new Error("Alibaba models.json must be an array");
  }
  const entries: AlibabaOfficialModelMetadata[] = [];
  const seen = new Set<string>();
  for (const item of raw as readonly RawAlibabaTokenPlanModel[]) {
    if (!item || typeof item !== "object") continue;
    const modelId = typeof item.modelId === "string" ? item.modelId.trim() : "";
    if (!modelId || seen.has(modelId)) continue;
    const capabilities = Array.isArray(item.capabilities)
      ? item.capabilities.filter((c): c is string => typeof c === "string")
      : [];
    seen.add(modelId);

    const edition = parseEdition(item.editions);
    const baseName = parseLocalizedModelName(item.name, modelId);
    const override = TOKEN_PLAN_MODEL_FACT_OVERRIDES[modelId];

    if (capabilities.includes("TG")) {
      const supportsVision = capabilities.includes("VU");
      const supportsReasoning = capabilities.includes("Reasoning");
      const derivedFacts: Partial<ModelFacts> = {
        operations: ["chat"],
        inputModalities: supportsVision ? ["text", "image"] : ["text"],
        outputModalities: ["text"],
        vision: supportsVision ? "supported" : "unsupported",
        toolCalling: "supported",
        parallelToolCalling: "supported",
        promptCacheRead: "supported",
        reasoningMode: supportsReasoning ? "native-state" : "none",
        reasoningOutputMode: supportsReasoning ? "full" : "none",
      };
      entries.push({
        modelId,
        displayName: formatEditionDisplayName(baseName, edition),
        edition,
        isChat: true,
        facts: {
          ...derivedFacts,
          ...override,
        },
      });
      continue;
    }

    const nonChat = deriveNonChatCapabilities(capabilities);
    if (nonChat) {
      entries.push({
        modelId,
        displayName: formatEditionDisplayName(baseName, edition),
        edition,
        isChat: false,
        facts: {
          ...nonChat,
          reasoningMode: "none",
          reasoningOutputMode: "none",
          ...override,
        },
      });
    }
  }
  return entries;
}

export function parseAlibabaTokenPlanModels(
  raw: unknown,
): readonly AlibabaStaticModelEntry[] {
  return parseAlibabaOfficialModels(raw)
    .filter(entry => entry.isChat)
    .map(entry => ({
      modelId: entry.modelId,
      displayName: entry.displayName,
      checkedAt: CHECKED_AT,
      sourceUrl: TOKEN_PLAN_SOURCE,
      protocols: TOKEN_PROTOCOLS,
      edition: entry.edition,
      facts: entry.facts,
    }));
}

export const ALIYUN_OFFICIAL_MODELS: readonly AlibabaOfficialModelMetadata[] =
  parseAlibabaOfficialModels(rawTokenPlanModels);

const OFFICIAL_MODEL_BY_ID = new Map<string, AlibabaOfficialModelMetadata>(
  ALIYUN_OFFICIAL_MODELS.map(m => [m.modelId, m] as const),
);

export function lookupAlibabaOfficialModel(
  modelId: string,
): AlibabaOfficialModelMetadata | undefined {
  return OFFICIAL_MODEL_BY_ID.get(modelId);
}

/**
 * 百炼 / 千问 Token Plan 候选清单，直接由官网拉取的 models.json 解析生成。
 * 实际调用权限由服务端按 Key 识别套餐并校验。
 */
export const ALIYUN_TOKEN_PLAN_MODELS: readonly AlibabaStaticModelEntry[] =
  parseAlibabaTokenPlanModels(rawTokenPlanModels);

function buildEndpointDeclarations(
  protocols: readonly EndpointProtocol[],
): UpstreamEndpointDeclaration[] {
  return protocols.map(protocol => ({
    key: protocol,
    displayName: protocol,
    path: null,
    method: "POST",
    source: "site-catalog",
    protocolFamily: protocol === "anthropic-messages" ? "anthropic" : "openai",
    familyBindingRevision: null,
    addressSource: "adapter",
    adaptation: "adapted",
    protocols: [protocol],
    address: null,
  }));
}

export function toDiscoveredStaticModels(
  entries: readonly AlibabaStaticModelEntry[],
): DiscoveredModel[] {
  const seen = new Set<string>();
  return entries.map(entry => {
    if (!entry.modelId.trim()) {
      throw new Error("Alibaba static catalog contains empty modelId");
    }
    if (seen.has(entry.modelId)) {
      throw new Error(
        `Alibaba static catalog contains duplicate modelId: ${entry.modelId}`,
      );
    }
    if (!entry.protocols.length) {
      throw new Error(
        `Alibaba static catalog model ${entry.modelId} has empty protocols`,
      );
    }
    seen.add(entry.modelId);
    return {
      source: "static",
      modelId: entry.modelId,
      displayName: entry.displayName,
      facts: { ...entry.facts },
      prices: [],
      routeSupport: "confirmed",
      endpointDeclarations: buildEndpointDeclarations(entry.protocols),
      endpointDeclarationState: "returned",
      sourceExtras: {
        static: {
          checkedAt: entry.checkedAt,
          sourceUrl: entry.sourceUrl,
          ...(entry.edition ? { edition: entry.edition } : {}),
        },
      },
    };
  });
}

export const aliyunCodingPlanStaticModels: readonly DiscoveredModel[] =
  toDiscoveredStaticModels(ALIYUN_CODING_PLAN_MODELS);

export const aliyunTokenPlanStaticModels: readonly DiscoveredModel[] =
  toDiscoveredStaticModels(ALIYUN_TOKEN_PLAN_MODELS);

const ALL_STATIC_MODEL_FACTS = new Map<string, Partial<ModelFacts>>([
  ...ALIYUN_CODING_PLAN_MODELS.map(m => [m.modelId, m.facts] as const),
  ...ALIYUN_TOKEN_PLAN_MODELS.map(m => [m.modelId, m.facts] as const),
]);

export function lookupAlibabaStaticModelFacts(
  modelId: string,
): Partial<ModelFacts> | undefined {
  return ALL_STATIC_MODEL_FACTS.get(modelId);
}
