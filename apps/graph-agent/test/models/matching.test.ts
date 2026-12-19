import { describe, expect, it } from "vitest";
import {
  type GraphModelSnapshot,
  type PublicConnection,
} from "@astra-conductor/contract/graph-agent";

import {
  fictionalSecret,
  temporaryDirectory,
  cipher,
  fixture,
} from "../helpers/graph-server.js";

describe("OpenRouter public discovery and user import", () => {
  it("keeps only declared executable paths, saves traceable overrides and supports reset", async () => {
    let capacity = 12345;
    const graph = await fixture(await temporaryDirectory(), cipher(), {
      http: {
        async fetch(url, init) {
          expect(new URL(String(url)).searchParams.get("output_modalities")).toBe("all");
          expect(new Headers(init?.headers).has("authorization")).toBe(
            new URL(String(url)).pathname.endsWith("/user"),
          );
          return Response.json({
            data: [
              {
                id: "fixture/echo",
                name: "Test Echo",
                context_length: capacity,
                architecture: { input_modalities: ["text"], output_modalities: ["text"] },
                endpoints: ["/api/v1/chat/completions", "/api/v1/messages"],
                pricing: {
                  prompt: "0.000001",
                  completion: "0.000002",
                  overrides: [{ min_prompt_tokens: 4096, prompt: "0.000003" }],
                },
              },
              {
                id: "fixture/video",
                architecture: { output_modalities: ["video"] },
                endpoints: ["/api/v1/videos"],
              },
            ],
          });
        },
      },
    });
    const providerId = "openrouter",
      offeringId = "openrouter-api-key";
    const connection = await (
      await graph.command("/api/v1/accounts/connections/create", {
        providerId,
        offeringId,
        operationId: "router-test",
        apiKey: fictionalSecret,
        displayName: "Fixture",
      })
    ).json();
    expect(connection.ok, JSON.stringify(connection.error)).toBe(true);
    const { accountId, routes } = connection.value as PublicConnection;
    const prefix = "/api/v1/graph-agent/models/";
    const command = async (path: string, body: object) => {
      const r = await (await graph.command(prefix + path, { ...body })).json();
      expect(r.ok, JSON.stringify(r.error)).toBe(true);
      return r.value;
    };
    const refresh = () => command("catalogs/refresh", { accountId });
    let snap: GraphModelSnapshot = await refresh();
    const list = () =>
      graph.listModels({ providerId, offeringId, accountId, scope: "account" });
    const detail = (modelId: string) =>
      graph.readModelDetail({
        providerId,
        offeringId,
        accountId,
        scope: "account",
        modelId,
      });
    const listPage = await list();
    expect(listPage.discoveryMode).toBe("vendor-full");
    expect(listPage.items).toHaveLength(2);
    const echoDetail = await detail("fixture/echo");
    const videoDetail = await detail("fixture/video");
    expect(videoDetail.endpointSupport.effectiveEndpoints).toEqual([]);
    expect(echoDetail.endpointSupport.executableEndpoints.map(e => e.protocol)).toEqual([
      "openai-chat",
    ]);
    expect(echoDetail.summaryFields.contextWindow?.source).toBe("openrouter-catalog");
    const target = () => ({
      selection: {
        providerId,
        accountId,
        protocol: "openai-chat" as const,
        modelId: "fixture/echo",
      },
      expectedSettingsRevision: snap.settingsRevision,
      expectedBindingRevision: routes.find(r => r.protocol === "openai-chat")!
        .bindingRevision,
      scope: "account",
    });
    const result = await command("catalogs/match-openrouter", {
      ...target(),
      modelType: "text-llm",
      operation: "chat",
      draftRevision: "one",
    });
    expect(result.draftRevision).toBe("one");
    const { matchId, changes, priceChanges, parameterChanges, rateCard } =
      result.candidates[0];
    expect(rateCard.overrides[0].when.above).toBe(4096);
    snap = await command("draft/save", {
      ...target(),
      matchId,
      changes,
      priceChanges,
      parameterChanges,
      rateCard,
    });
    let afterSave = await detail("fixture/echo");
    expect(
      afterSave.endpointEntries["openai-chat"]!.fields.contextWindow.source?.kind,
    ).toBe("user");
    expect(
      afterSave.sharedEntry!.accountOverrides.importSources?.["fact:contextWindow"],
    ).toMatchObject({ modelId: "fixture/echo" });
    capacity = 54321;
    snap = await refresh();
    expect(
      (await detail("fixture/echo")).endpointEntries["openai-chat"]!.fields.contextWindow
        .value,
    ).toBe(12345);
    snap = await command("draft/save", {
      ...target(),
      changes: [{ field: "contextWindow", operation: "clear" }],
      priceChanges: [],
      parameterChanges: [],
    });
    afterSave = await detail("fixture/echo");
    expect(afterSave.endpointEntries["openai-chat"]!.fields.contextWindow.value).toBe(
      54321,
    );
    expect(
      afterSave.sharedEntry!.accountOverrides.importSources?.["fact:contextWindow"],
    ).toBeUndefined();
  });
});
