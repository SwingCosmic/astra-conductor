import {
  type ModelFacts,
  type OfferingRouteConfig,
} from "@astra-conductor/contract/common";
import { AppError } from "../../errors.js";
import { tokenPlanOverrides } from "../../protocols/qianwen/model-facts.js";
import type {
  EncodedServerTools,
  ProviderOfferingModelPolicy,
  RequestPlan,
  ProtocolRequestDraft,
} from "../model-policy.js";
import {
  aliyunRegionsConfig,
  buildAliyunRouteConfig,
  resolveAliyunRouteMatch,
  type AliyunRegionsConfig,
} from "./regions.js";
import { ALIYUN_TOKEN_PLAN_SUBSCRIPTION_OFFERING_ID } from "./subscription.js";
import {
  ALIYUN_CODING_PLAN_MODELS,
  aliyunCodingPlanStaticModels,
  lookupAliyunStaticModelFacts,
} from "./static-catalog.js";

const CODING_PLAN_MODEL_IDS = new Set(ALIYUN_CODING_PLAN_MODELS.map(m => m.modelId));

function encodeResponsesTools(
  requested: ReadonlySet<string>,
  plan: RequestPlan,
  offering: "aliyun-api-key" | "aliyun-token-plan",
): EncodedServerTools | undefined {
  if (plan.localModelId !== plan.upstreamModelId) return;
  const normalPlan = offering === "aliyun-token-plan" && !plan.chat?.thinkingActive;
  const needsThinking = /^qwen(4|3\.8)-max/.test(plan.upstreamModelId);
  const names = [...requested].filter(name => {
    if (normalPlan && (name === "code_interpreter" || name === "web_extractor"))
      return false;
    if (name === "web_extractor")
      return requested.has("web_search") && (!needsThinking || plan.chat?.thinkingActive);
    return [
      "web_search",
      "web_search_image",
      "image_search",
      "code_interpreter",
    ].includes(name);
  });
  if (names.length) return { names, fields: { tools: names.map(type => ({ type })) } };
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
  const known = tokenPlanOverrides(modelId) ?? lookupAliyunStaticModelFacts(modelId);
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

function transformAliyunAuthHeaders(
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

function applyAliyunThinkingPlan(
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

function applyAliyunThinkingDraft(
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

export function createAliyunRouteConfigs(
  config: AliyunRegionsConfig = aliyunRegionsConfig,
): {
  readonly aliyunApiKeyRouteConfig: OfferingRouteConfig;
  readonly aliyunTokenPlanRouteConfig: OfferingRouteConfig;
  readonly aliyunCodingPlanRouteConfig: OfferingRouteConfig;
} {
  return {
    aliyunApiKeyRouteConfig: buildAliyunRouteConfig(config, "aliyun-api-key", "editable"),
    aliyunTokenPlanRouteConfig: buildAliyunRouteConfig(
      config,
      "aliyun-token-plan",
      "preset-only",
      { allowKeyReuseAcrossPresets: true },
    ),
    aliyunCodingPlanRouteConfig: buildAliyunRouteConfig(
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
} = createAliyunRouteConfigs(aliyunRegionsConfig);

export function createAliyunModelPolicies(
  config: AliyunRegionsConfig = aliyunRegionsConfig,
): {
  readonly aliyunApiKeyModelPolicy: ProviderOfferingModelPolicy;
  readonly aliyunTokenPlanModelPolicy: ProviderOfferingModelPolicy;
  readonly aliyunCodingPlanModelPolicy: ProviderOfferingModelPolicy;
} {
  const routeConfigs = createAliyunRouteConfigs(config);

  const aliyunApiKeyModelPolicy: ProviderOfferingModelPolicy = {
    offeringId: "aliyun-api-key",
    routeConfig: routeConfigs.aliyunApiKeyRouteConfig,
    discovery: { kind: "publisher", skipCatalogFamilies: ["anthropic"] },

    encodeServerTools(
      requested,
      { route, protocol, plan },
    ): EncodedServerTools | undefined {
      if (plan.localModelId !== plan.upstreamModelId) return;
      const search = requested.has("web_search");
      if (protocol === "openai-chat") {
        const names: string[] = [];
        const fields: EncodedServerTools["fields"] = {};
        if (search) {
          const { region } = resolveAliyunRouteMatch(config, "aliyun-api-key", [route]);
          names.push("web_search");
          fields.enable_search = true;
          if (
            region.id !== "cn-beijing" ||
            /^qwen3\.(5|8)-omni-/.test(plan.upstreamModelId)
          ) {
            fields.search_options = { search_strategy: "agent" };
          }
        }
        if (
          requested.has("code_interpreter") &&
          plan.chat?.thinkingActive &&
          ["qwen3.5-plus", "qwen3-max"].includes(plan.upstreamModelId)
        ) {
          names.push("code_interpreter");
          fields.enable_code_interpreter = true;
          fields.stream = true;
        }
        return { names, fields };
      }
      if (protocol === "openai-responses")
        return encodeResponsesTools(requested, plan, "aliyun-api-key");
      if (protocol === "anthropic-messages" && search) {
        const names = ["web_search"];
        if (requested.has("web_fetch")) names.push("web_fetch");
        const tools = names.map(name => ({
          name,
          type: name === "web_search" ? "web_search_20250305" : "web_fetch_20250910",
        }));
        return {
          names,
          fields(draft) {
            // DashScope requires the entrypoint marker before the composed prompt.
            const system = [
              { type: "text", text: "x-anthropic-billing-header: cc_entrypoint=cli;" },
            ];
            if (typeof draft.body.system === "string")
              system.push({ type: "text", text: draft.body.system });
            return { tools, system };
          },
        };
      }
    },

    validateConnectionRoutes({ routes, previousRoutes, apiKeyChanged, mode }) {
      const next = resolveAliyunRouteMatch(config, "aliyun-api-key", routes);
      if (mode === "edit" && previousRoutes?.length) {
        let prevHost: string | null;
        let prevPresetKey: string | null;
        try {
          const prev = resolveAliyunRouteMatch(config, "aliyun-api-key", previousRoutes, {
            allowDisabled: true,
          });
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
      resolveAliyunRouteMatch(config, "aliyun-api-key", [route]);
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
      resolveAliyunRouteMatch(config, "aliyun-api-key", [route]);
      return applyAliyunThinkingPlan(plan, protocol, facts);
    },

    transformProtocolRequest(draft, { protocol, plan, facts }) {
      return applyAliyunThinkingDraft(draft, protocol, plan, facts);
    },

    transformAuthHeaders(headers, ctx) {
      return transformAliyunAuthHeaders(headers, ctx);
    },
  };

  const aliyunTokenPlanModelPolicy: ProviderOfferingModelPolicy = {
    offeringId: "aliyun-token-plan",
    routeConfig: routeConfigs.aliyunTokenPlanRouteConfig,
    discovery: {
      kind: "relay",
      publicCatalog: "qianwen-token-plan",
      skipCatalogFamilies: ["anthropic"],
    },

    encodeServerTools(requested, { protocol, plan }) {
      if (protocol === "openai-responses")
        return encodeResponsesTools(requested, plan, "aliyun-token-plan");
    },

    validateConnectionRoutes({ routes }) {
      const matched = resolveAliyunRouteMatch(config, "aliyun-token-plan", routes);
      if (matched.isWorkspaceHost) {
        throw new AppError("validation", "Token Plan 仅允许使用官方预设地址");
      }
    },

    validateActiveRoute(route) {
      const matched = resolveAliyunRouteMatch(config, "aliyun-token-plan", [route]);
      if (matched.isWorkspaceHost) {
        throw new AppError("validation", "Token Plan 仅允许使用官方预设地址");
      }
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
      const matched = resolveAliyunRouteMatch(config, "aliyun-token-plan", [route]);
      if (matched.isWorkspaceHost) {
        throw new AppError("validation", "Token Plan 仅允许使用官方预设地址");
      }
      return applyAliyunThinkingPlan(plan, protocol, facts);
    },

    transformProtocolRequest(draft, { protocol, plan, facts }) {
      return applyAliyunThinkingDraft(draft, protocol, plan, facts);
    },

    transformAuthHeaders(headers, ctx) {
      return transformAliyunAuthHeaders(headers, ctx);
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
      resolveAliyunRouteMatch(config, "aliyun-coding-plan", [route]);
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
      resolveAliyunRouteMatch(config, "aliyun-coding-plan", [route]);
      if (!CODING_PLAN_MODEL_IDS.has(plan.localModelId)) {
        throw new AppError(
          "validation",
          `型号 ${plan.localModelId} 不在百炼 Coding Plan 支持的模型清单内`,
        );
      }
      return applyAliyunThinkingPlan(plan, protocol, facts);
    },

    transformProtocolRequest(draft, { protocol, plan, facts }) {
      return applyAliyunThinkingDraft(draft, protocol, plan, facts);
    },

    transformAuthHeaders(headers, ctx) {
      return transformAliyunAuthHeaders(headers, ctx);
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
} = createAliyunModelPolicies(aliyunRegionsConfig);

/** Token Plan 订阅接入点只提供账号与用量能力：没有路由，不参与目录与推理。 */
export const aliyunTokenPlanSubscriptionModelPolicy: ProviderOfferingModelPolicy = {
  offeringId: ALIYUN_TOKEN_PLAN_SUBSCRIPTION_OFFERING_ID,
};
