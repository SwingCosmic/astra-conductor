import { it, expect } from "vitest";
import { describeCatalogState } from "../../src/server/models/support.js";
it("reports no loaded catalog when there are no sources", () => {
  expect(describeCatalogState("protocol-native", undefined, [])).toEqual({
    catalogState: { state: "not-loaded" },
    incomplete: false,
  });
});
it("retains the loaded revision and marks a partial catalog stale", () => {
  const loaded = {
    catalogRevision: "r1",
    fetchedAt: "2026-12-17",
    bindingRevision: null,
  };
  expect(
    describeCatalogState(
      "protocol-native",
      { updatedAt: loaded.fetchedAt, sources: { openai: loaded }, models: [] },
      [
        { source: "openai", state: "ready", ...loaded, modelCount: 0, error: null },
        {
          source: "anthropic",
          state: "error",
          catalogRevision: null,
          fetchedAt: null,
          modelCount: 0,
          error: null,
        },
      ],
    ),
  ).toEqual({
    catalogState: {
      state: "ready",
      catalogRevision: "r1",
      fetchedAt: loaded.fetchedAt,
      stale: true,
    },
    incomplete: true,
  });
});
