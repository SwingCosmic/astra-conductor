import {
  modelEndpointDescriptor,
  type EndpointProtocol,
  type ModelFacts,
  type OfferingRouteConfig,
} from "@astra-conductor/contract/common";
import { AppError } from "../../errors.js";
import type {
  DiscoveredModel,
  ProviderOfferingModelPolicy,
  RequestPlan,
  ProtocolRequestDraft,
} from "../model-policy.js";
import {
  alibabaRegionsConfig,
  buildAlibabaRouteConfig,
  resolveAlibabaRouteMatch,
  type AlibabaRegionsConfig,
} from "./regions.js";
import {
  ALIYUN_CODING_PLAN_MODELS,
  aliyunCodingPlanStaticModels,
  lookupAlibabaOfficialModel,
  lookupAlibabaStaticModelFacts,
} from "./static-catalog.js";

const CODING_PLAN_MODEL_IDS = new Set(ALIYUN_CODING_PLAN_MODELS.map(m => m.modelId));

function enrichAlibabaCatalogCandidates(
  candidates: DiscoveredModel[],
  scope: "route" | "family",
  protocol: EndpointProtocol,
): DiscoveredModel[] {
  const enriched = candidates.map(candidate => {
    const official = lookupAlibabaOfficialModel(candidate.modelId);
    if (!official) return candidate;
    return {
      ...candidate,
      displayName: official.displayName,
      facts: {
        ...official.facts,
        ...candidate.facts,
        operations: candidate.facts.operations?.length
          ? candidate.facts.operations
          : official.facts.operations,
        reasoningMode:
          candidate.facts.reasoningMode && candidate.facts.reasoningMode !== "unknown"
            ? candidate.facts.reasoningMode
            : official.facts.reasoningMode,
        reasoningOutputMode:
          candidate.facts.reasoningOutputMode ?? official.facts.reasoningOutputMode,
        effortLevels: candidate.facts.effortLevels ?? official.facts.effortLevels,
        defaultEffort: candidate.facts.defaultEffort ?? official.facts.defaultEffort,
        unsupportedParameters:
          candidate.facts.unsupportedParameters ?? official.facts.unsupportedParameters,
      },
    };
  });
  if (scope === "family") return enriched;
  const operation = modelEndpointDescriptor(protocol).operation;
  return enriched.filter(entry => {
    const ops = entry.facts.operations;
    return !ops?.length || ops.includes(operation);
  });
}

function isAutoRoutingModel(modelId: string, facts: Partial<ModelFacts>): boolean {
  if (modelId === "auto" || modelId.endsWith("/auto")) return true;
  return Boolean(
    facts.unsupportedParameters?.includes("thinking_budget") ||
      facts.unsupportedParameters?.includes("thinking.budget_tokens"),
  );
}

function mergeKnownModelFacts(
  modelId: string,
  facts: Partial<ModelFacts>,
): Partial<ModelFacts> {
  const known = lookupAlibabaStaticModelFacts(modelId);
  if (!known) return facts;
  return {
    ...known,
    ...facts,
    reasoningMode:
      facts.reasoningMode && facts.reasoningMode !== "unknown"
        ? facts.reasoningMode
        : known.reasoningMode,
    effortLevels: facts.effortLevels ?? known.effortLevels,
    defaultEffort: facts.defaultEffort ?? known.defaultEffort,
    unsupportedParameters: facts.unsupportedParameters ?? known.unsupportedParameters,
  };
}

function transformAlibabaAuthHeaders(
  headers: Record<string, string>,
  {
    route,
    envelope,
    secret,
  }: {
    route: {
      protocol: string;
      protocolVersion?: string | null;
      familyPolicy?: { authentication?: string };
    };
    envelope: unknown;
    secret: string;
  },
): Record<string, string> {
  if (route.protocol !== "anthropic-messages" || route.familyPolicy?.authentication) {
    return headers;
  }
  const { "x-api-key": _apiKey, ...rest } = headers;
  return {
    ...rest,
    "anthropic-version":
      rest["anthropic-version"] ?? route.protocolVersion ?? "2023-06-01",
    Authorization: envelope ? `Bearer ${secret}` : "<redacted>",
  };
}

function applyAlibabaThinkingPlan(
  plan: RequestPlan,
  protocol: string,
  rawFacts: Partial<ModelFacts>,
): RequestPlan {
  if (!plan.chat) return plan;
  const facts = mergeKnownModelFacts(plan.localModelId, rawFacts);
  const mode = facts.reasoningMode ?? "unknown";
  const requiredFields = { ...plan.constraints.requiredFields };
  const forbiddenFields = [...plan.constraints.forbiddenFields];
  const warnings = [...plan.warnings];

  if (isAutoRoutingModel(plan.localModelId, facts)) {
    if (protocol === "anthropic-messages") {
      forbiddenFields.push("thinking.budget_tokens", "tool_choice");
    } else {
      forbiddenFields.push("thinking_budget", "tool_choice");
    }
  }

  if (mode === "none") {
    if (protocol === "openai-chat") {
      forbiddenFields.push("enable_thinking", "reasoning_effort", "thinking");
    } else if (protocol === "openai-responses") {
      forbiddenFields.push("enable_thinking", "reasoning");
    } else if (protocol === "anthropic-messages") {
      forbiddenFields.push("thinking", "output_config.effort");
    }
    return {
      ...plan,
      chat: {
        ...plan.chat,
        suppressEffortField: true,
        suppressSummaryRequest: true,
      },
      constraints: {
        ...plan.constraints,
        requiredFields,
        forbiddenFields: [...new Set(forbiddenFields)],
      },
      warnings,
    };
  }

  if (mode === "native-state") {
    if (protocol === "openai-chat") {
      requiredFields["enable_thinking"] = plan.chat.thinkingActive;
      forbiddenFields.push("reasoning_effort");
    } else if (protocol === "openai-responses") {
      requiredFields["enable_thinking"] = plan.chat.thinkingActive;
      forbiddenFields.push("reasoning.effort", "reasoning_effort");
    } else if (protocol === "anthropic-messages") {
      requiredFields["thinking.type"] = plan.chat.thinkingActive ? "enabled" : "disabled";
      forbiddenFields.push("output_config.effort");
    }
    return {
      ...plan,
      parameters: { ...plan.parameters, effort: null },
      chat: {
        ...plan.chat,
        suppressEffortField: true,
        suppressSummaryRequest: true,
      },
      constraints: {
        ...plan.constraints,
        requiredFields,
        forbiddenFields: [...new Set(forbiddenFields)],
      },
      warnings,
    };
  }

  // mode === "effort" or "unknown"
  if (mode === "effort" && plan.chat.thinkingActive && plan.parameters.effort) {
    if (
      facts.effortLevels?.length &&
      !facts.effortLevels.includes(plan.parameters.effort)
    ) {
      throw new AppError(
        "validation",
        `型号 ${plan.localModelId} 仅支持思考强度：${facts.effortLevels.join(" / ")}`,
      );
    }
  }

  if (protocol === "openai-chat") {
    requiredFields["enable_thinking"] = plan.chat.thinkingActive;
    if (!plan.chat.thinkingActive) forbiddenFields.push("reasoning_effort");
  } else if (protocol === "openai-responses") {
    if (!plan.chat.thinkingActive) requiredFields["reasoning.effort"] = "none";
  } else if (protocol === "anthropic-messages") {
    requiredFields["thinking.type"] = plan.chat.thinkingActive ? "enabled" : "disabled";
    if (!plan.chat.thinkingActive) forbiddenFields.push("output_config.effort");
  }

  return {
    ...plan,
    chat: {
      ...plan.chat,
      suppressEffortField: !plan.chat.thinkingActive,
      suppressSummaryRequest: true,
    },
    constraints: {
      ...plan.constraints,
      requiredFields,
      forbiddenFields: [...new Set(forbiddenFields)],
    },
    warnings,
  };
}

function applyAlibabaThinkingDraft(
  draft: ProtocolRequestDraft,
  protocol: string,
  plan: RequestPlan,
  rawFacts: Partial<ModelFacts>,
): ProtocolRequestDraft {
  const facts = mergeKnownModelFacts(plan.localModelId, rawFacts);
  const mode = facts.reasoningMode ?? "unknown";
  const body = { ...draft.body };

  if (isAutoRoutingModel(plan.localModelId, facts)) {
    delete body.tool_choice;
    delete body.thinking_budget;
  }

  if (mode === "none") {
    delete body.enable_thinking;
    delete body.reasoning_effort;
    return { ...draft, body };
  }

  if (protocol === "openai-chat") {
    body.enable_thinking = Boolean(plan.chat?.thinkingActive);
    if (mode === "native-state" || !plan.chat?.thinkingActive) {
      delete body.reasoning_effort;
    }
    return { ...draft, body };
  }

  if (protocol === "openai-responses") {
    if (mode === "native-state") {
      body.enable_thinking = Boolean(plan.chat?.thinkingActive);
      delete body.reasoning;
      return { ...draft, body };
    }
    if (!plan.chat?.thinkingActive) {
      body.reasoning = { effort: "none" };
    }
    return { ...draft, body };
  }

  // anthropic-messages
  body.thinking = { type: plan.chat?.thinkingActive ? "enabled" : "disabled" };
  if (mode === "native-state" || !plan.chat?.thinkingActive) {
    delete body.output_config;
  }
  return { ...draft, body };
}

export function createAlibabaRouteConfigs(
  config: AlibabaRegionsConfig = alibabaRegionsConfig,
): {
  readonly aliyunApiKeyRouteConfig: OfferingRouteConfig;
  readonly aliyunTokenPlanRouteConfig: OfferingRouteConfig;
  readonly aliyunCodingPlanRouteConfig: OfferingRouteConfig;
} {
  return {
    aliyunApiKeyRouteConfig: buildAlibabaRouteConfig(
      config,
      "aliyun-api-key",
      "editable",
    ),
    aliyunTokenPlanRouteConfig: buildAlibabaRouteConfig(
      config,
      "aliyun-token-plan",
      "preset-only",
      { allowKeyReuseAcrossPresets: true },
    ),
    aliyunCodingPlanRouteConfig: buildAlibabaRouteConfig(
      config,
      "aliyun-coding-plan",
      "fixed",
    ),
  };
}

export const {
  aliyunApiKeyRouteConfig,
  aliyunTokenPlanRouteConfig,
  aliyunCodingPlanRouteConfig,
} = createAlibabaRouteConfigs(alibabaRegionsConfig);

export function createAlibabaModelPolicies(
  config: AlibabaRegionsConfig = alibabaRegionsConfig,
): {
  readonly aliyunApiKeyModelPolicy: ProviderOfferingModelPolicy;
  readonly aliyunTokenPlanModelPolicy: ProviderOfferingModelPolicy;
  readonly aliyunCodingPlanModelPolicy: ProviderOfferingModelPolicy;
} {
  const routeConfigs = createAlibabaRouteConfigs(config);

  const aliyunApiKeyModelPolicy: ProviderOfferingModelPolicy = {
    offeringId: "aliyun-api-key",
    routeConfig: routeConfigs.aliyunApiKeyRouteConfig,
    discovery: { kind: "publisher", skipCatalogFamilies: ["anthropic"] },

    validateConnectionRoutes({ routes, previousRoutes, apiKeyChanged, mode }) {
      const next = resolveAlibabaRouteMatch(config, "aliyun-api-key", routes);
      if (mode === "edit" && previousRoutes?.length) {
        let prevHost: string | null = null;
        let prevPresetKey: string | null = null;
        try {
          const prev = resolveAlibabaRouteMatch(
            config,
            "aliyun-api-key",
            previousRoutes,
            {
              allowDisabled: true,
            },
          );
          prevHost = prev.host;
          prevPresetKey = prev.presetKey;
        } catch {
          // Previously saved route was from a removed region or stale host; changing to a valid one requires a new key.
          prevHost = null;
          prevPresetKey = null;
        }
        const destinationChanged =
          prevPresetKey !== next.presetKey || prevHost !== next.host;
        if (destinationChanged && !apiKeyChanged) {
          throw new AppError(
            "validation",
            "切换服务地址、地域或业务空间主机时，请重新填写目标地域的 API Key",
          );
        }
      }
    },

    validateActiveRoute(route) {
      resolveAlibabaRouteMatch(config, "aliyun-api-key", [route]);
    },

    transformCatalogCandidates(candidates, { scope, route }) {
      return enrichAlibabaCatalogCandidates(candidates, scope, route.protocol);
    },

    transformModelFacts(facts, { operation, modelId }) {
      if (operation !== "chat") return facts;
      const merged = mergeKnownModelFacts(modelId, facts);
      if (merged.reasoningOutputMode) return merged;
      return {
        ...merged,
        reasoningOutputMode: merged.reasoningMode === "none" ? "none" : "full",
      };
    },

    transformRequestPlan(plan, { protocol, route, facts }) {
      resolveAlibabaRouteMatch(config, "aliyun-api-key", [route]);
      return applyAlibabaThinkingPlan(plan, protocol, facts);
    },

    transformProtocolRequest(draft, { protocol, plan, facts }) {
      return applyAlibabaThinkingDraft(draft, protocol, plan, facts);
    },

    transformAuthHeaders(headers, ctx) {
      return transformAlibabaAuthHeaders(headers, ctx);
    },
  };

  const aliyunTokenPlanModelPolicy: ProviderOfferingModelPolicy = {
    offeringId: "aliyun-token-plan",
    routeConfig: routeConfigs.aliyunTokenPlanRouteConfig,
    discovery: { kind: "publisher", skipCatalogFamilies: ["anthropic"] },

    validateConnectionRoutes({ routes }) {
      const matched = resolveAlibabaRouteMatch(config, "aliyun-token-plan", routes);
      if (matched.isWorkspaceHost) {
        throw new AppError("validation", "Token Plan 仅允许使用官方预设地址");
      }
    },

    validateActiveRoute(route) {
      const matched = resolveAlibabaRouteMatch(config, "aliyun-token-plan", [route]);
      if (matched.isWorkspaceHost) {
        throw new AppError("validation", "Token Plan 仅允许使用官方预设地址");
      }
    },

    transformCatalogCandidates(candidates, { scope, route }) {
      return enrichAlibabaCatalogCandidates(candidates, scope, route.protocol);
    },

    transformModelFacts(facts, { operation, modelId }) {
      if (operation !== "chat") return facts;
      const merged = mergeKnownModelFacts(modelId, facts);
      if (merged.reasoningOutputMode) return merged;
      return {
        ...merged,
        reasoningOutputMode: merged.reasoningMode === "none" ? "none" : "full",
      };
    },

    transformRequestPlan(plan, { protocol, route, facts }) {
      const matched = resolveAlibabaRouteMatch(config, "aliyun-token-plan", [route]);
      if (matched.isWorkspaceHost) {
        throw new AppError("validation", "Token Plan 仅允许使用官方预设地址");
      }
      return applyAlibabaThinkingPlan(plan, protocol, facts);
    },

    transformProtocolRequest(draft, { protocol, plan, facts }) {
      return applyAlibabaThinkingDraft(draft, protocol, plan, facts);
    },

    transformAuthHeaders(headers, ctx) {
      return transformAlibabaAuthHeaders(headers, ctx);
    },
  };

  const aliyunCodingPlanModelPolicy: ProviderOfferingModelPolicy = {
    offeringId: "aliyun-coding-plan",
    routeConfig: routeConfigs.aliyunCodingPlanRouteConfig,
    discovery: {
      kind: "static",
      staticModels: aliyunCodingPlanStaticModels,
    },

    validateConnectionRoutes({ routes }) {
      if (routes.length) {
        throw new AppError(
          "validation",
          "Coding Plan 使用固定官方地址，不支持自定义路由",
        );
      }
    },

    validateActiveRoute(route) {
      if (route.protocol === "openai-responses") {
        throw new AppError(
          "capability-unavailable",
          "百炼 Coding Plan 不支持 Responses 协议",
        );
      }
      resolveAlibabaRouteMatch(config, "aliyun-coding-plan", [route]);
    },

    transformModelFacts(facts, { operation, modelId }) {
      if (operation !== "chat") return facts;
      const merged = mergeKnownModelFacts(modelId, facts);
      if (merged.reasoningOutputMode) return merged;
      return {
        ...merged,
        reasoningOutputMode: merged.reasoningMode === "none" ? "none" : "full",
      };
    },

    transformChatAvailability(availability, { protocol, modelId }) {
      if (availability.state !== "enabled") return availability;
      if (protocol === "openai-responses") {
        return {
          state: "disabled",
          reason: "百炼 Coding Plan 不支持 Responses 协议",
        };
      }
      if (!CODING_PLAN_MODEL_IDS.has(modelId)) {
        return {
          state: "disabled",
          reason: "该型号不在百炼 Coding Plan 支持的模型清单内",
        };
      }
      return availability;
    },

    transformRequestPlan(plan, { protocol, route, facts }) {
      if (protocol === "openai-responses") {
        throw new AppError(
          "capability-unavailable",
          "百炼 Coding Plan 不支持 Responses 协议",
        );
      }
      resolveAlibabaRouteMatch(config, "aliyun-coding-plan", [route]);
      if (!CODING_PLAN_MODEL_IDS.has(plan.localModelId)) {
        throw new AppError(
          "validation",
          `型号 ${plan.localModelId} 不在百炼 Coding Plan 支持的模型清单内`,
        );
      }
      return applyAlibabaThinkingPlan(plan, protocol, facts);
    },

    transformProtocolRequest(draft, { protocol, plan, facts }) {
      return applyAlibabaThinkingDraft(draft, protocol, plan, facts);
    },

    transformAuthHeaders(headers, ctx) {
      return transformAlibabaAuthHeaders(headers, ctx);
    },
  };

  return {
    aliyunApiKeyModelPolicy,
    aliyunTokenPlanModelPolicy,
    aliyunCodingPlanModelPolicy,
  };
}

export const {
  aliyunApiKeyModelPolicy,
  aliyunTokenPlanModelPolicy,
  aliyunCodingPlanModelPolicy,
} = createAlibabaModelPolicies(alibabaRegionsConfig);
