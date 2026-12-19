import { resolveEffectiveThinking } from "../../src/server/models/parameters.js";
import { mergeChatThinking } from "@astra-conductor/contract/graph-agent";
import { describe, it, expect } from "vitest";

// Restoring a planned effort into a native body is covered by the Core endpoint tests.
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
