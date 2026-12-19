import { describe, expect, it } from "vitest";
import type { ChatCandidateEndpoint } from "@astra-conductor/contract/graph-agent";
import {
  describeThinking,
  formatEffortLabel,
  resolveEffectiveThinking,
} from "../src/components/test-chat/chat-thinking";

type ThinkingEndpoint = Pick<
  ChatCandidateEndpoint,
  "reasoningMode" | "defaultThinkingEnabled" | "defaultEffort" | "effortLevels"
>;

const endpoint = (overrides: Partial<ThinkingEndpoint> = {}): ThinkingEndpoint => ({
  reasoningMode: "effort",
  defaultThinkingEnabled: true,
  defaultEffort: "medium",
  effortLevels: ["low", "medium", "high"],
  ...overrides,
});

describe("resolveEffectiveThinking", () => {
  it("follows the endpoint defaults when there is no override", () => {
    expect(resolveEffectiveThinking(endpoint(), null)).toEqual({
      thinkingEnabled: true,
      effort: "medium",
    });
    expect(resolveEffectiveThinking(endpoint({ defaultEffort: null }), null)).toEqual({
      thinkingEnabled: true,
      effort: null,
    });
  });

  it("lets the user override win, including an explicitly empty effort", () => {
    expect(
      resolveEffectiveThinking(endpoint(), { thinkingEnabled: false, effort: null }),
    ).toEqual({
      thinkingEnabled: false,
      effort: null,
    });
    expect(resolveEffectiveThinking(endpoint(), { effort: "high" })).toEqual({
      thinkingEnabled: true,
      effort: "high",
    });
    expect(
      resolveEffectiveThinking(endpoint(), { thinkingEnabled: true, effort: null }),
    ).toEqual({
      thinkingEnabled: true,
      effort: null,
    });
  });

  it("never reports an effort for endpoints that are not adjusted by effort levels", () => {
    const off = endpoint({
      reasoningMode: "none",
      defaultThinkingEnabled: false,
      defaultEffort: null,
      effortLevels: [],
    });
    expect(resolveEffectiveThinking(off, { effort: "high" })).toEqual({
      thinkingEnabled: false,
      effort: null,
    });
    expect(
      resolveEffectiveThinking(endpoint({ reasoningMode: "native-state" }), {
        effort: "high",
      }),
    ).toEqual({
      thinkingEnabled: true,
      effort: null,
    });
    expect(resolveEffectiveThinking(null, { effort: "high" })).toEqual({
      thinkingEnabled: false,
      effort: null,
    });
  });
});

describe("thinking labels", () => {
  it("formats an effort and summarizes the effective thinking of a sent message", () => {
    expect(formatEffortLabel(null)).toBe("默认");
    expect(formatEffortLabel("high")).toBe("High");
    expect(describeThinking(endpoint(), { thinkingEnabled: true, effort: "high" })).toBe(
      "思考：High",
    );
    expect(describeThinking(endpoint(), { thinkingEnabled: false, effort: null })).toBe(
      "思考：关闭",
    );
    expect(
      describeThinking(endpoint({ reasoningMode: "none" }), {
        thinkingEnabled: false,
        effort: null,
      }),
    ).toBeNull();
  });
});
