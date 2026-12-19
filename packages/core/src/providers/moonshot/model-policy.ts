import type { OfferingRouteConfig } from "@astra-conductor/contract/common";
import { AppError } from "../../errors.js";
import type { ProviderOfferingModelPolicy } from "../model-policy.js";

// Moonshot 开放平台根地址（国内站 api.moonshot.cn，国际站 api.moonshot.ai 可编辑）。
// Messages 端点为 `https://api.moonshot.cn/anthropic/v1/messages`，根地址含版本前缀；
// 同族协议（Chat / Responses）共用 OpenAI 族的根地址与版本。
export const kimiApiKeyRouteConfig: OfferingRouteConfig = {
  mode: "editable",
  groupByFamily: true,
  allowedProtocols: ["openai-chat", "openai-responses", "anthropic-messages"],
  defaults: [
    { protocol: "openai-chat", baseUrl: "https://api.moonshot.cn/v1" },
    { protocol: "openai-responses", baseUrl: "https://api.moonshot.cn/v1" },
    {
      protocol: "anthropic-messages",
      baseUrl: "https://api.moonshot.cn/anthropic/v1",
      protocolVersion: "2023-06-01",
    },
  ],
};

// K3 系列（kimi-k3 / kimi-k3.1-pro / kimi-k3.1-pro-highspeed）的官方请求约束：
// 思考始终开启，`thinking` 开关不适用；思考强度 low / high / max（默认 max）；
// 采样固定 temperature 1.0、top_p 0.95、n 1、presence/frequency penalty 0，
// 其它取值直接报错。
const KIMI_SUPPORTED_EFFORTS = ["low", "high", "max"];
const KIMI_FIXED_SAMPLING_FIELDS = [
  "temperature",
  "top_p",
  "n",
  "presence_penalty",
  "frequency_penalty",
];

export const kimiApiKeyModelPolicy: ProviderOfferingModelPolicy = {
  offeringId: "kimi-api-key",
  routeConfig: kimiApiKeyRouteConfig,

  transformModelFacts(facts, { operation }) {
    if (operation !== "chat" || facts.reasoningOutputMode) return facts;
    // K3 直接返回完整思考内容，不提供摘要形态。
    return {
      ...facts,
      reasoningOutputMode: facts.reasoningMode === "none" ? "none" : "full",
    };
  },

  transformChatAvailability(availability, ctx) {
    if (availability.state !== "enabled") return availability;
    if (ctx.exactVendorPreset && !ctx.exactVendorPreset.operations.includes("chat")) {
      return { state: "disabled", reason: "该官方型号属于其他操作" };
    }
    if (
      !ctx.manual &&
      !ctx.exactVendorPreset &&
      !ctx.remoteOperations?.includes("chat")
    ) {
      return {
        state: "disabled",
        reason: "目录仅返回型号 ID，请在此账号和端点手工确认聊天用途",
      };
    }
    return availability;
  },

  transformRequestPlan(plan, { protocol }) {
    if (!plan.chat?.thinkingActive) {
      throw new AppError("validation", "Kimi K3 系列模型的思考始终开启，不支持关闭");
    }
    const effort = plan.parameters.effort;
    if (effort && !KIMI_SUPPORTED_EFFORTS.includes(effort)) {
      throw new AppError("validation", "Kimi K3 系列仅支持 low / high / max 思考强度");
    }
    const warnings = [...plan.warnings];
    let parameters = plan.parameters;
    if (parameters.temperature != null || parameters.topP != null) {
      // 采样由服务端固定：显式取值会被上游拒绝，改为丢弃并告警，而不是让请求失败。
      parameters = { ...parameters, temperature: null, topP: null };
      warnings.push({
        code: "fixed-sampling",
        message:
          "该型号的采样参数由服务端固定（temperature 1.0、top_p 0.95），已忽略所设温度与 top P。",
      });
    }
    const forbiddenFields = [
      ...new Set([
        ...plan.constraints.forbiddenFields,
        ...KIMI_FIXED_SAMPLING_FIELDS,
        // Chat Completions 对 K3 不支持 thinking 开关；思考强度走 reasoning_effort。
        ...(protocol === "openai-chat" ? ["thinking"] : []),
      ]),
    ];
    return {
      ...plan,
      parameters,
      constraints: { ...plan.constraints, forbiddenFields },
      warnings,
    };
  },

  transformProtocolRequest(draft) {
    // 编译请求不携带固定采样字段（所设参数已在 transformRequestPlan 丢弃并告警）。
    // 原生代理的原始请求体不走这里，由上面的 forbiddenFields 显式拒绝。
    const body = { ...draft.body };
    for (const field of KIMI_FIXED_SAMPLING_FIELDS) delete body[field];
    return { ...draft, body };
  },

  transformAuthHeaders(headers, { route, envelope, secret }) {
    // Moonshot 的 Messages 端点同样使用 Bearer，而不是 Anthropic 的 x-api-key；
    // 自定义供应商显式选择鉴权头时尊重其选择。
    if (route.protocol !== "anthropic-messages" || route.familyPolicy?.authentication) {
      return headers;
    }
    const { "x-api-key": _apiKey, ...rest } = headers;
    return { ...rest, Authorization: envelope ? `Bearer ${secret}` : "<redacted>" };
  },
};

/** Kimi Code 订阅接入点本轮只提供账号与用量能力：没有路由，不参与推理与目录。 */
export function createKimiCodeModelPolicy(
  offeringId: string,
): ProviderOfferingModelPolicy {
  return { offeringId };
}

export const kimiCodeCnModelPolicy: ProviderOfferingModelPolicy =
  createKimiCodeModelPolicy("kimi-code-cn");
export const kimiCodeGlobalModelPolicy: ProviderOfferingModelPolicy =
  createKimiCodeModelPolicy("kimi-code-global");
