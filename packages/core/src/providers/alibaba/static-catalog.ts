import type {
  EndpointProtocol,
  ModelFacts,
  UpstreamEndpointDeclaration,
} from "@astra-conductor/contract/common";
import type { DiscoveredModel } from "../model-policy.js";

export interface AliyunStaticModelEntry {
  readonly modelId: string;
  readonly displayName: string;
  readonly checkedAt: string;
  readonly sourceUrl: string;
  readonly protocols: readonly EndpointProtocol[];
  readonly facts: Partial<ModelFacts>;
}

const CODING_PLAN_SOURCE = "https://help.aliyun.com/zh/model-studio/coding-plan";
const CHECKED_AT = "2026-12-21";

const CODING_PROTOCOLS: readonly EndpointProtocol[] = [
  "openai-chat",
  "anthropic-messages",
];

/**
 * 百炼 Coding Plan（旧版）官方支持的 6 个模型。
 * 协议限定 Chat Completions 与 Anthropic Messages，不开放 Responses。
 */
export const ALIYUN_CODING_PLAN_MODELS: readonly AliyunStaticModelEntry[] = [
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
  entries: readonly AliyunStaticModelEntry[],
): DiscoveredModel[] {
  const seen = new Set<string>();
  return entries.map(entry => {
    if (!entry.modelId.trim()) {
      throw new Error("Aliyun static catalog contains empty modelId");
    }
    if (seen.has(entry.modelId)) {
      throw new Error(
        `Aliyun static catalog contains duplicate modelId: ${entry.modelId}`,
      );
    }
    if (!entry.protocols.length) {
      throw new Error(`Aliyun static catalog model ${entry.modelId} has empty protocols`);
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
        },
      },
    };
  });
}

export const aliyunCodingPlanStaticModels: readonly DiscoveredModel[] =
  toDiscoveredStaticModels(ALIYUN_CODING_PLAN_MODELS);

const CODING_PLAN_FACTS = new Map(
  ALIYUN_CODING_PLAN_MODELS.map(m => [m.modelId, m.facts] as const),
);

export function lookupAliyunStaticModelFacts(
  modelId: string,
): Partial<ModelFacts> | undefined {
  return CODING_PLAN_FACTS.get(modelId);
}
