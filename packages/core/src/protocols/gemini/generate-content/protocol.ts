import type { JsonValue } from "@astra-conductor/contract/common";
import { modelEndpointDescriptor } from "@astra-conductor/contract/common";
import type {
  ProtocolRequestDraft,
  RequestPlan,
} from "../../../providers/model-policy.js";
import {
  invalidNative,
  isPlainObject,
  nativeDraft,
  plannedEffort,
  rejectNative,
  restoreNative,
  validateNative,
  type EffortField,
} from "../../shared.js";
import type {
  ChatProtocol,
  EncodeInput,
  NativeRequestParts,
  NativeTarget,
  ParsedNativeChat,
} from "../../types.js";

// Gemini's thinkingLevel is an uppercase enum, not the local effort name.
const effort: EffortField = {
  path: "generationConfig.thinkingConfig.thinkingLevel",
  encode: value => value.toUpperCase(),
};
const template = modelEndpointDescriptor("gemini-generate-content").relativePath;

/** The model is a single encoded path segment and the action selects streaming. */
const target = (upstreamModelId: string, stream: boolean): NativeTarget => ({
  relativePath: stream
    ? template
        .replace("{model}", encodeURIComponent(upstreamModelId))
        .replace(/:generateContent$/, ":streamGenerateContent")
    : template.replace("{model}", encodeURIComponent(upstreamModelId)),
  query: stream ? { alt: "sse" } : {},
});

/** Gemini GenerateContent: the path names the model and the action; the body has neither. */
export const geminiGenerateContent: ChatProtocol = {
  protocol: "gemini-generate-content",
  encode(
    plan: RequestPlan,
    { route, facts, prompt, systemPrompt }: EncodeInput,
  ): ProtocolRequestDraft {
    const system = systemPrompt?.trim() ? systemPrompt : undefined;
    const level = plannedEffort(plan);
    const { maxOutputTokens, temperature, topP } = plan.parameters;
    const generationConfig: Record<string, JsonValue> = {};
    if (maxOutputTokens !== null) generationConfig.maxOutputTokens = maxOutputTokens;
    if (temperature != null) generationConfig.temperature = temperature;
    if (topP != null) generationConfig.topP = topP;
    if (level !== null && level !== "none") {
      generationConfig.thinkingConfig = {
        thinkingLevel: level.toUpperCase(),
        ...(plan.chat?.thinkingActive &&
        !plan.chat?.suppressSummaryRequest &&
        facts.reasoningOutputMode === "summary"
          ? { includeThoughts: true }
          : {}),
      };
    } else if (!plan.chat?.thinkingActive && facts.reasoningMode !== "none") {
      generationConfig.thinkingConfig = { thinkingBudget: 0 };
    }
    return nativeDraft(
      target(plan.upstreamModelId, false),
      {
        // systemInstruction is a Content whose parts carry the text-only developer instruction.
        ...(system && { systemInstruction: { parts: [{ text: system }] } }),
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        ...(Object.keys(generationConfig).length && { generationConfig }),
      },
      route,
    );
  },
  parse({ params, query, body }: NativeRequestParts) {
    const match = /^(.+):(generateContent|streamGenerateContent)$/.exec(
      params.modelAction ?? "",
    );
    if (!match) {
      throw invalidNative(
        "Gemini 原生路径需要 {model}:generateContent 或 :streamGenerateContent",
      );
    }
    const stream = match[2] === "streamGenerateContent";
    // Only the SSE form of streaming is proxied; any other query stays client-side.
    const sse = query.size === 1 && query.get("alt") === "sse";
    if (stream ? !sse : query.size !== 0) {
      throw invalidNative(
        stream
          ? "Gemini 流式对话需要且只接受 alt=sse"
          : "非流式 Gemini 对话不接受查询参数",
      );
    }
    if (!Array.isArray(body.contents))
      throw invalidNative("缺少所选协议要求的型号或输入");
    if (body.stream !== undefined) {
      throw invalidNative("Gemini 流式由路径动作表达，请求体不接受 stream 字段");
    }
    return { model: match[1]!, stream };
  },
  restore(body: ParsedNativeChat["body"], plan: RequestPlan) {
    // Gemini names the model in the URL path, which the caller checks instead.
    return restoreNative(body, plan, effort, { model: false });
  },
  validate(body: ParsedNativeChat["body"], plan: RequestPlan) {
    validateNative(body, plan, effort, {
      model: false,
      thinkingOff() {
        const config = isPlainObject(body.generationConfig)
          ? body.generationConfig
          : undefined;
        const thinking =
          config && isPlainObject(config.thinkingConfig)
            ? config.thinkingConfig
            : undefined;
        if (!thinking) return;
        if (thinking.includeThoughts === true) rejectNative();
        if (typeof thinking.thinkingBudget === "number" && thinking.thinkingBudget > 0)
          rejectNative();
        if (
          typeof thinking.thinkingLevel === "string" &&
          thinking.thinkingLevel.toUpperCase() !== "NONE"
        ) {
          rejectNative();
        }
      },
    });
  },
  target,
};
