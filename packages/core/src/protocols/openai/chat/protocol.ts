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

const effort: EffortField = { path: "reasoning_effort", encode: value => value };
const nativeDisable: NativeDisable = { field: "thinking.type", value: "disabled" };
const relativePath = modelEndpointDescriptor("openai-chat").relativePath;
const target = (): NativeTarget => ({ relativePath, query: {} });

/** OpenAI Chat Completions: messages with an optional leading system turn and a body model. */
export const openAiChat: ChatProtocol = {
  protocol: "openai-chat",
  nativeDisable,
  encode(
    plan: RequestPlan,
    { route, prompt, systemPrompt }: EncodeInput,
  ): ProtocolRequestDraft {
    const system = systemPrompt?.trim() ? systemPrompt : undefined;
    const body: Record<string, JsonValue> = {
      model: plan.upstreamModelId,
      messages: [
        ...(system ? [{ role: "system", content: system }] : []),
        { role: "user", content: prompt },
      ],
    };
    const level = plannedEffort(plan);
    if (level !== null) body.reasoning_effort = level;
    const budget = plan.parameters.maxOutputTokens;
    if (budget !== null) body[plan.outputLimitField ?? "max_completion_tokens"] = budget;
    writeSampling(body, plan);
    return nativeDraft(target(), body, route);
  },
  parse(input: NativeRequestParts) {
    return parseBodyModel(input, "messages");
  },
  restore(body: ParsedNativeChat["body"], plan: RequestPlan) {
    return restoreNative(body, plan, effort, { model: true, disable: nativeDisable });
  },
  validate(body: ParsedNativeChat["body"], plan: RequestPlan) {
    validateNative(body, plan, effort, {
      model: true,
      thinkingOff() {
        const level = body.reasoning_effort;
        if (level !== undefined && level !== "none") rejectNative();
        if (isPlainObject(body.thinking) && body.thinking.type !== "disabled")
          rejectNative();
      },
    });
  },
  target,
};
