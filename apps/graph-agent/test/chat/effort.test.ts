import { resolveEffectiveThinking } from "../../src/server/models/parameters.js";
import { mergeChatThinking } from "@astra-conductor/contract/graph-agent";
import { describe, it, expect } from "vitest";
import { buildBaseRequestPlan } from "@astra-conductor/core/internal";
import { resolveNativeChatBody } from "../../src/server/chat/service.js";
for (const [protocol, fields] of [
  ["openai-chat", { reasoning_effort: "high" }],
  ["openai-responses", { reasoning: { effort: "high" } }],
  ["anthropic-messages", { output_config: { effort: "high" } }],
  // Gemini 在路径里命名模型，且 thinkingLevel 是大写枚举。
  ["gemini-generate-content", { generationConfig: { thinkingConfig: { thinkingLevel: "HIGH" } } }],
] as const) {
  describe(protocol, () => {
    const base = protocol === "gemini-generate-content" ? {} : { model: "m" };
    const body = { ...base, ...fields };
    const plan = buildBaseRequestPlan(
      "m",
      { reasoningMode: "effort" },
      { thinkingEnabled: true, effort: "high", contextWindow: null, maxOutputTokens: 100 },
    );
    it("fills omitted effort", () =>
      expect(resolveNativeChatBody(base, plan, "m", protocol)).toEqual({
        body,
        changed: true,
      }));
    it("preserves matching effort", () =>
      expect(resolveNativeChatBody(body, plan, "m", protocol)).toEqual({ body, changed: false }));
    it("rejects a different effort", () =>
      expect(() =>
        resolveNativeChatBody(
          body,
          { ...plan, parameters: { ...plan.parameters, effort: "low" } },
          "m",
          protocol,
        ),
      ).toThrow("请求体中的思考强度与准备上下文不符"));
    it("rejects effort when disabled", () =>
      expect(() =>
        resolveNativeChatBody(body, { ...plan, thinkingActive: false }, "m", protocol),
      ).toThrow("当前调用已关闭思考或不允许传递思考强度"));
  });
}

describe("effective thinking", () => {
  const defaults = { thinkingEnabled: true, effort: null };
  const levels = ["low", "high"];
  it("matches the UI merge for defaults, disabled thinking and explicit overrides", () => {
    for (const override of [
      undefined,
      { thinkingEnabled: false },
      { effort: "high" },
      { effort: null },
    ]) {
      expect(resolveEffectiveThinking("effort", levels, defaults, override)).toEqual(
        mergeChatThinking("effort", defaults, override),
      );
    }
  });
  it("rejects unsupported overrides with validation errors", () => {
    for (const [mode, override] of [
      ["none", { thinkingEnabled: true }],
      ["effort", { thinkingEnabled: false, effort: "low" }],
      ["effort", { effort: "max" }],
      ["native-state", { effort: "low" }],
    ] as const) {
      expect(() => resolveEffectiveThinking(mode, levels, defaults, override)).toThrow(
        expect.objectContaining({ code: "validation" }),
      );
    }
  });
});
