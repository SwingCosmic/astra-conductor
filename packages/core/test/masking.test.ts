import { describe, expect, it } from "vitest";
import {
  maskApiKey,
  preserveCustomDisplayName,
  resolveAccountDisplay,
} from "../src/masking.js";

describe("maskApiKey", () => {
  it("preserves single and multi-segment prefixes (<=4 alnum chars between separators) and keeps 2 start/end chars of body", () => {
    expect(maskApiKey("sk-1234567890abcdef")).toBe("sk-12***ef");
    expect(maskApiKey("oc_sk_abcdef123456")).toBe("oc_sk_ab***56");
    expect(maskApiKey("sk-or-v1-abcdef123456")).toBe("sk-or-v1-ab***56");
    expect(maskApiKey("sk-proj-abcdef123456")).toBe("sk-proj-ab***56");
    // "api03-" has 5 chars before '-', so prefix stops at "sk-ant-"
    expect(maskApiKey("sk-ant-api03-abcdef123456")).toBe("sk-ant-ap***56");
    // No prefix segment -> raw body masked to 2 start + 2 end
    expect(maskApiKey("AIzaSyAbCdEf1234567890")).toBe("AI***90");
    expect(maskApiKey("  sk-1234567890  ")).toBe("sk-12***90");
  });

  it("never leaks short bodies (length <= 4)", () => {
    expect(maskApiKey("sk-1234")).toBe("sk-***");
    expect(maskApiKey("sk-cn-key")).toBe("sk-cn-***");
    expect(maskApiKey("abcd")).toBe("***");
    expect(maskApiKey("")).toBe("***");
  });
});

describe("resolveAccountDisplay", () => {
  it("falls back to masked identifier for unrenamed subscription accounts and shows name + masked once renamed", () => {
    expect(
      resolveAccountDisplay(
        {
          displayName: "swingcosmic@gmail.com",
          maskedIdentifier: "sw***@gmail.com",
          publicMetadata: {},
        },
        false,
      ),
    ).toEqual({
      primary: "sw***@gmail.com",
      hasCustomName: false,
    });

    expect(
      resolveAccountDisplay(
        {
          displayName: "主力 Codex",
          maskedIdentifier: "sw***@gmail.com",
          publicMetadata: { customDisplayName: true },
        },
        false,
      ),
    ).toEqual({
      primary: "主力 Codex",
      secondary: "sw***@gmail.com",
      hasCustomName: true,
    });
  });

  it("shows name + masked key for API key accounts and falls back when name is missing or equals masked", () => {
    expect(
      resolveAccountDisplay(
        {
          displayName: "生产 DeepSeek",
          maskedIdentifier: "sk-12***ef",
          publicMetadata: {},
        },
        true,
      ),
    ).toEqual({
      primary: "生产 DeepSeek",
      secondary: "sk-12***ef",
      hasCustomName: true,
    });

    expect(
      resolveAccountDisplay(
        {
          displayName: "sk-12***ef",
          maskedIdentifier: "sk-12***ef",
          publicMetadata: {},
        },
        true,
      ),
    ).toEqual({
      primary: "sk-12***ef",
      hasCustomName: false,
    });
  });

  it("preserves customized display names across sync and re-auth", () => {
    expect(
      preserveCustomDisplayName(
        { displayName: "主力号", publicMetadata: { customDisplayName: true } },
        "raw@example.test",
        { plan: "plus" },
      ),
    ).toEqual({
      displayName: "主力号",
      publicMetadata: { plan: "plus", customDisplayName: true },
    });

    expect(
      preserveCustomDisplayName(
        { displayName: "raw@example.test", publicMetadata: {} },
        "next@example.test",
        { plan: "pro" },
      ),
    ).toEqual({
      displayName: "next@example.test",
      publicMetadata: { plan: "pro" },
    });
  });
});
