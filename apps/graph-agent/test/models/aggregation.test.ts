import { describe, it, expect } from "vitest";
import {
  compileStoredModel,
  filterCatalogByActiveBindings,
  mergeAccountCatalog,
  effectiveFactsForFamily,
  mergeFields,
  provided,
} from "../../src/server/models/aggregation.js";
import { resolveCatalogModelType } from "../../src/server/models/type-evidence.js";

describe("catalog field precedence", () => {
  it("keeps zero, false and empty sets and skips missing observations", () => {
    expect([null, undefined, false, 0, []].filter(provided)).toEqual([false, 0, []]);
    const rows = [
      { source: "openai", facts: { effortLevels: ["low"], contextWindow: 42 } },
      { source: "gemini", facts: { effortLevels: [], contextWindow: 0 } },
      { source: "site-catalog", facts: { contextWindow: null } },
    ] as const;
    const input = rows.map(row => ({
      source: row.source,
      facts: {
        contextWindow: row.facts.contextWindow,
        ...("effortLevels" in row.facts && { effortLevels: [...row.facts.effortLevels] }),
      },
    }));
    const first = mergeFields(input);
    expect(first.summaryFields).toEqual({
      effortLevels: { source: "gemini", value: [] },
      contextWindow: { source: "gemini", value: 0 },
    });
    expect(first.fieldConflicts).toHaveLength(2);
    expect(mergeFields(input.reverse()).summaryFields).toEqual(first.summaryFields);
  });

  it("stores only sparse differing fields in compileStoredModel fieldDiffs and projects per-family facts", () => {
    const model = compileStoredModel("demo-model", {
      "site-catalog": {
        rawModelId: "demo-model",
        bindingRevision: null,
        displayName: "Demo Model",
        facts: { contextWindow: 128000, maxOutputTokens: 8192 },
      },
      anthropic: {
        rawModelId: "demo-model",
        bindingRevision: "rev-a",
        facts: { contextWindow: 200000, maxOutputTokens: 8192 },
      },
      openai: {
        rawModelId: "demo-model",
        bindingRevision: "rev-o",
        facts: { contextWindow: 128000, maxOutputTokens: 8192 },
      },
    });
    expect(model.facts).toEqual({ contextWindow: 128000, maxOutputTokens: 8192 });
    expect(model.fieldSources).toEqual({
      contextWindow: "site-catalog",
      maxOutputTokens: "site-catalog",
    });
    // Only contextWindow differs (and only anthropic differs from winner site-catalog)
    expect(model.fieldDiffs).toEqual({
      contextWindow: { anthropic: 200000 },
    });
    expect(effectiveFactsForFamily(model, "anthropic")).toEqual({
      contextWindow: 200000,
      maxOutputTokens: 8192,
    });
    expect(effectiveFactsForFamily(model, "openai")).toEqual({
      contextWindow: 128000,
      maxOutputTokens: 8192,
    });

    // Identical facts across sources omit fieldDiffs altogether
    const agreed = compileStoredModel("same-model", {
      gemini: {
        rawModelId: "models/same-model",
        bindingRevision: "g",
        facts: { contextWindow: 64000 },
      },
      openai: {
        rawModelId: "same-model",
        bindingRevision: "o",
        facts: { contextWindow: 64000 },
      },
    });
    expect(agreed.fieldDiffs).toBeUndefined();
  });

  it("flags catalogAnomaly in resolveCatalogModelType when sources disagree on modelType", () => {
    const conflict = resolveCatalogModelType({
      openai: {
        rawModelId: "ambiguous-model",
        bindingRevision: "rev-o",
        facts: { operations: ["chat"] },
      },
      gemini: {
        rawModelId: "models/ambiguous-model",
        bindingRevision: "rev-g",
        facts: { operations: ["audio-speech"] },
      },
    });
    expect(conflict).toEqual({
      modelType: null,
      catalogAnomaly: {
        kind: "model-type-conflict",
        conflicts: [
          { source: "openai", modelType: "text-llm" },
          { source: "gemini", modelType: "tts" },
        ],
      },
    });

    // Unanimous single modelType across sources produces no anomaly
    const clean = resolveCatalogModelType({
      openai: {
        rawModelId: "ok-model",
        bindingRevision: "rev-o",
        facts: { operations: ["chat"] },
      },
      anthropic: {
        rawModelId: "ok-model",
        bindingRevision: "rev-a",
        facts: { operations: ["chat"] },
      },
    });
    expect(clean).toEqual({ modelType: "text-llm" });
  });
});

describe("account membership", () => {
  it("drops legacy public snapshots and invalidates site permissions on credential rotation", () => {
    const entries = [
      { modelId: "visible", displayName: "Visible", facts: {}, prices: [] },
    ];
    const common = { entries, fetchedAt: "2026-01-01", catalogRevision: "revision" };
    const legacy = mergeAccountCatalog(undefined, [
      { ...common, source: "openrouter-catalog", bindingRevision: null },
    ]);
    expect(legacy.models).toEqual([]);
    const active = new Map([["openai", "current"]] as const);
    expect(filterCatalogByActiveBindings(legacy, active)).toBeUndefined();
    const current = mergeAccountCatalog(legacy, [
      { ...common, source: "openrouter-key", bindingRevision: "current" },
    ]);
    expect(filterCatalogByActiveBindings(current, active)?.models).toHaveLength(1);
    expect(
      filterCatalogByActiveBindings(current, new Map([["openai", "rotated"]])),
    ).toBeUndefined();
  });
});
