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

const effort: EffortField = { path: "output_config.effort", encode: value => value };
const nativeDisable: NativeDisable = { field: "thinking.type", value: "disabled" };
const relativePath = modelEndpointDescriptor("anthropic-messages").relativePath;
const target = (): NativeTarget => ({ relativePath, query: {} });

/** Anthropic Messages: the system prompt is its own field and `max_tokens` is always present. */
export const anthropicMessages: ChatProtocol = {
  protocol: "anthropic-messages",
  nativeDisable,
  encode(
    plan: RequestPlan,
    { route, facts, prompt, systemPrompt }: EncodeInput,
  ): ProtocolRequestDraft {
    const system = systemPrompt?.trim() ? systemPrompt : undefined;
    const level = plannedEffort(plan);
    const body: Record<string, JsonValue> = { model: plan.upstreamModelId };
    if (system) body.system = system;
    body.messages = [{ role: "user", content: prompt }];
    // Anthropic requires max_tokens: an unset request budget falls back to the model's
    // declared output limit, then to a floor large enough for a full answer.
    body.max_tokens = plan.parameters.maxOutputTokens ?? facts.maxOutputTokens ?? 65536;
    if (level !== null) body.output_config = { effort: level };
    if (
      plan.chat?.thinkingActive &&
      !plan.chat?.suppressSummaryRequest &&
      facts.reasoningOutputMode === "summary"
    ) {
      body.thinking = { type: "adaptive", display: "summarized" };
    }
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
        if (isPlainObject(body.thinking) && body.thinking.type !== "disabled")
          rejectNative();
        if (
          isPlainObject(body.output_config) &&
          body.output_config.effort !== undefined
        ) {
          rejectNative();
        }
      },
    });
  },
  target,
};
