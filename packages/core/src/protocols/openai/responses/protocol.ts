import type { JsonValue } from "@astra-conductor/contract/common";
import { modelEndpointDescriptor } from "@astra-conductor/contract/common";
import type {
  ProtocolRequestDraft,
  RequestPlan,
} from "../../../providers/model-policy.js";
import {
  isPlainObject,
  nativeDraft,
  parseBodyModel,
  plannedEffort,
  rejectNative,
  restoreNative,
  validateNative,
  writeSampling,
  type EffortField,
} from "../../shared.js";
import type {
  ChatProtocol,
  EncodeInput,
  NativeDisable,
  NativeRequestParts,
  NativeTarget,
  ParsedNativeChat,
} from "../../types.js";

const effort: EffortField = { path: "reasoning.effort", encode: value => value };
const nativeDisable: NativeDisable = { field: "reasoning.effort", value: "none" };
const relativePath = modelEndpointDescriptor("openai-responses").relativePath;
const target = (): NativeTarget => ({ relativePath, query: {} });

/** OpenAI Responses: instructions and input are separate slots, with a body model. */
export const openAiResponses: ChatProtocol = {
  protocol: "openai-responses",
  nativeDisable,
  encode(
    plan: RequestPlan,
    { route, facts, prompt, systemPrompt }: EncodeInput,
  ): ProtocolRequestDraft {
    const system = systemPrompt?.trim() ? systemPrompt : undefined;
    const level = plannedEffort(plan);
    const body: Record<string, JsonValue> = {
      model: plan.upstreamModelId,
      ...(system && { instructions: system }),
      input: [{ role: "user", content: [{ type: "input_text", text: prompt }] }],
      store: false,
    };
    if (level !== null) body.reasoning = { effort: level };
    if (
      plan.chat?.thinkingActive &&
      !plan.chat?.suppressSummaryRequest &&
      level !== "none" &&
      facts.reasoningOutputMode === "summary"
    ) {
      body.reasoning = { ...(level ? { effort: level } : {}), summary: "auto" };
    }
    const budget = plan.parameters.maxOutputTokens;
    if (budget !== null) body.max_output_tokens = budget;
    writeSampling(body, plan);
    return nativeDraft(target(), body, route);
  },
  parse(input: NativeRequestParts) {
    return parseBodyModel(input, "input");
  },
  restore(body: ParsedNativeChat["body"], plan: RequestPlan) {
    return restoreNative(body, plan, effort, { model: true, disable: nativeDisable });
  },
  validate(body: ParsedNativeChat["body"], plan: RequestPlan) {
    validateNative(body, plan, effort, {
      model: true,
      thinkingOff() {
        if (isPlainObject(body.reasoning)) {
          const level = body.reasoning.effort;
          if (level !== undefined && level !== "none") rejectNative();
          if (body.reasoning.summary !== undefined) rejectNative();
        }
        if (
          Array.isArray(body.include) &&
          body.include.some(
            v => typeof v === "string" && /^(reasoning|thinking)[._]/.test(v),
          )
        ) {
          rejectNative();
        }
      },
    });
  },
  target,
};
