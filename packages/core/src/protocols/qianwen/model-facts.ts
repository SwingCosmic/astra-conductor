import type {
  ModelFacts,
  ModelModality,
  ProviderOperation,
} from "@astra-conductor/contract/common";

// 接口缺少的参数细节。该表不参与模型枚举或授权判断。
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
    reasoningMode: "native-state",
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

export function tokenPlanOverrides(modelId: string): Partial<ModelFacts> | undefined {
  return Object.hasOwn(TOKEN_PLAN_MODEL_FACT_OVERRIDES, modelId)
    ? TOKEN_PLAN_MODEL_FACT_OVERRIDES[modelId]
    : undefined;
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

export function tokenPlanFacts(
  modelId: string,
  capabilities: readonly string[],
): Partial<ModelFacts> {
  const override = tokenPlanOverrides(modelId);
  if (!capabilities.includes("TG")) {
    const nonChat = deriveNonChatCapabilities(capabilities);
    return nonChat
      ? { ...nonChat, reasoningMode: "none", reasoningOutputMode: "none", ...override }
      : { ...override };
  }
  const vision = capabilities.includes("VU");
  const reasoning = capabilities.includes("Reasoning");
  return {
    operations: ["chat"],
    inputModalities: vision ? ["text", "image"] : ["text"],
    outputModalities: ["text"],
    vision: vision ? "supported" : "unsupported",
    toolCalling: "supported",
    parallelToolCalling: "supported",
    promptCacheRead: "supported",
    reasoningMode: reasoning ? "native-state" : "none",
    reasoningOutputMode: reasoning ? "full" : "none",
    ...override,
  };
}
