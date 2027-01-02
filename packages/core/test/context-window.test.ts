import { describe, expect, it } from "vitest";
import {
  FALLBACK_COMPACTION_WINDOW_TOKENS,
  resolveEffectiveContextWindow,
} from "../src/index.js";
import { splitDecimalAmount, sumDecimalAmounts } from "../src/internal.js";

describe("resolveEffectiveContextWindow", () => {
  it("returns unconfigured with no compaction cap when configuredWindowTokens is missing or invalid", () => {
    for (const value of [null, 0, -100, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(
        resolveEffectiveContextWindow({
          configuredWindowTokens: value,
          referenceWindowTokens: 200_000,
          maxOutputTokens: 8192,
          observedInputTokens: 10_000,
        }),
      ).toEqual({
        effectiveWindowTokens: null,
        compactionWindowTokens: null,
        compactionCapSource: "none",
        configuredWindowTokens: null,
        referenceWindowTokens: 200_000,
        status: "unconfigured",
      });
    }
  });

  it("ignores too-small configured windows (< 4096) for UI while falling back to 1M for compaction", () => {
    expect(
      resolveEffectiveContextWindow({
        configuredWindowTokens: 200,
        maxOutputTokens: 4096,
      }),
    ).toEqual({
      effectiveWindowTokens: null,
      compactionWindowTokens: FALLBACK_COMPACTION_WINDOW_TOKENS,
      compactionCapSource: "fallback-1m",
      configuredWindowTokens: 200,
      referenceWindowTokens: null,
      status: "ignored",
      anomalyReason: "too-small",
    });

    expect(
      resolveEffectiveContextWindow({
        configuredWindowTokens: 4095,
      }).status,
    ).toBe("ignored");
    expect(
      resolveEffectiveContextWindow({
        configuredWindowTokens: 4096,
      }).status,
    ).toBe("valid");
  });

  it("ignores configured windows <= maxOutputTokens and falls back to 1M for compaction", () => {
    expect(
      resolveEffectiveContextWindow({
        configuredWindowTokens: 8192,
        maxOutputTokens: 8192,
      }),
    ).toEqual({
      effectiveWindowTokens: null,
      compactionWindowTokens: FALLBACK_COMPACTION_WINDOW_TOKENS,
      compactionCapSource: "fallback-1m",
      configuredWindowTokens: 8192,
      referenceWindowTokens: null,
      status: "ignored",
      anomalyReason: "lte-max-output",
    });
  });

  it("ignores configured windows far below catalog reference (e.g. 100K typo for 1M) and falls back to 1M", () => {
    expect(
      resolveEffectiveContextWindow({
        configuredWindowTokens: 100_000,
        referenceWindowTokens: 1_000_000,
        maxOutputTokens: 32_768,
        observedInputTokens: 162_400,
      }),
    ).toEqual({
      effectiveWindowTokens: null,
      compactionWindowTokens: FALLBACK_COMPACTION_WINDOW_TOKENS,
      compactionCapSource: "fallback-1m",
      configuredWindowTokens: 100_000,
      referenceWindowTokens: 1_000_000,
      status: "ignored",
      anomalyReason: "far-below-reference",
    });

    // Does not trigger when reference itself is small (< 32768)
    expect(
      resolveEffectiveContextWindow({
        configuredWindowTokens: 4096,
        referenceWindowTokens: 24_000,
      }).status,
    ).toBe("valid");
  });

  it("ignores configured windows when observed upstream input exceeds 1.25x", () => {
    expect(
      resolveEffectiveContextWindow({
        configuredWindowTokens: 200_000,
        observedInputTokens: 250_001,
      }),
    ).toEqual({
      effectiveWindowTokens: null,
      compactionWindowTokens: FALLBACK_COMPACTION_WINDOW_TOKENS,
      compactionCapSource: "fallback-1m",
      configuredWindowTokens: 200_000,
      referenceWindowTokens: null,
      status: "ignored",
      anomalyReason: "greatly-exceeded",
    });
  });

  it("classifies mild overrun (100% < ratio <= 125%) as exceeded, keeping UI denominator and using 1M cap when < 1M", () => {
    expect(
      resolveEffectiveContextWindow({
        configuredWindowTokens: 200_000,
        observedInputTokens: 218_000,
      }),
    ).toEqual({
      effectiveWindowTokens: 200_000,
      compactionWindowTokens: FALLBACK_COMPACTION_WINDOW_TOKENS,
      compactionCapSource: "fallback-1m",
      configuredWindowTokens: 200_000,
      referenceWindowTokens: null,
      status: "exceeded",
    });

    // Exact 1.25x boundary stays exceeded (not ignored)
    expect(
      resolveEffectiveContextWindow({
        configuredWindowTokens: 200_000,
        observedInputTokens: 250_000,
      }).status,
    ).toBe("exceeded");

    // When configured >= 1M and exceeded, compactionWindowTokens is null (not lowered below configured)
    expect(
      resolveEffectiveContextWindow({
        configuredWindowTokens: 1_000_000,
        observedInputTokens: 1_100_000,
      }),
    ).toEqual({
      effectiveWindowTokens: 1_000_000,
      compactionWindowTokens: null,
      compactionCapSource: "none",
      configuredWindowTokens: 1_000_000,
      referenceWindowTokens: null,
      status: "exceeded",
    });
  });

  it("returns valid when configured window is plausible and not exceeded", () => {
    expect(
      resolveEffectiveContextWindow({
        configuredWindowTokens: 200_000,
        referenceWindowTokens: 200_000,
        maxOutputTokens: 16_384,
        observedInputTokens: 47_600,
      }),
    ).toEqual({
      effectiveWindowTokens: 200_000,
      compactionWindowTokens: 200_000,
      compactionCapSource: "configured",
      configuredWindowTokens: 200_000,
      referenceWindowTokens: 200_000,
      status: "valid",
    });
  });
});

describe("decimal pricing helpers", () => {
  it("sums and splits decimal monetary amounts without losing precision", () => {
    expect(sumDecimalAmounts(["0.1", "0.2", "0.0005"])).toBe("0.3005");
    const parts = splitDecimalAmount("1", [1, 2]);
    expect(parts).toHaveLength(2);
    expect(sumDecimalAmounts(parts)).toBe("1");
  });
});
