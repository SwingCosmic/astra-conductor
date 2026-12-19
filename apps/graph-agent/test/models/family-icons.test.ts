import { describe, expect, it } from "vitest";
import type {
  ChatCandidatesSnapshot,
  GraphModelSnapshot,
  PublicConnection,
} from "@astra-conductor/contract/graph-agent";
import {
  bundledModelPack,
  resolveModelFamilyInfo,
} from "../../src/server/models/pack.js";
import {
  temporaryDirectory,
  cipher,
  fixture,
  fictionalSecret,
} from "../helpers/graph-server.js";

describe("model family resolution and manual family override", () => {
  it("resolves direct IDs, slash-prefixed IDs, unseen family variants, and stealth models", () => {
    const pack = bundledModelPack();

    expect(
      resolveModelFamilyInfo({ modelId: "gpt-6-sol", providerId: "openai", pack }),
    ).toMatchObject({
      family: "GPT",
      familyIconKey: "openai",
      familyOverride: null,
      familySource: "preset",
      autoFamily: "GPT",
    });

    expect(
      resolveModelFamilyInfo({
        modelId: "anthropic/claude-opus-5-5",
        providerId: "openrouter",
        pack,
      }),
    ).toMatchObject({
      family: "Claude",
      familyIconKey: "claude",
      familyOverride: null,
      familySource: "preset",
      autoFamily: "Claude",
    });

    expect(
      resolveModelFamilyInfo({ modelId: "qwen7-max", providerId: "openrouter", pack }),
    ).toMatchObject({
      family: "Qwen",
      familyIconKey: "qwen",
      familyOverride: null,
      familySource: "preset",
      autoFamily: "Qwen",
    });

    expect(
      resolveModelFamilyInfo({
        modelId: "horizon-alpha",
        providerId: "openrouter",
        pack,
      }),
    ).toEqual({
      family: null,
      familyIconKey: null,
      familyOverride: null,
      familySource: null,
      autoFamily: null,
    });

    // Standalone models and unrelated vendor rerank/decision models must not inherit fake families
    for (const id of [
      "amazon/rerank-v1",
      "cohere/rerank-v3.5",
      "acme/decision-1",
      "openai/whisper-1",
      "openai/text-embedding-3-small",
    ]) {
      expect(
        resolveModelFamilyInfo({ modelId: id, providerId: "openrouter", pack }),
        `model '${id}' should not resolve to a polluted family`,
      ).toEqual({
        family: null,
        familyIconKey: null,
        familyOverride: null,
        familySource: null,
        autoFamily: null,
      });
    }

    // Multi-series vendor: GPT Image is distinct from text GPT
    for (const id of [
      "gpt-image-1",
      "openai/gpt-image-2.6-sunburst",
      "openai/gpt-5.4-image-2",
    ]) {
      expect(
        resolveModelFamilyInfo({ modelId: id, providerId: "openrouter", pack }),
        `model '${id}' should resolve to GPT Image`,
      ).toMatchObject({
        family: "GPT Image",
        familyIconKey: "openai",
        familyOverride: null,
        familySource: "preset",
        autoFamily: "GPT Image",
      });
    }
    expect(
      resolveModelFamilyInfo({
        modelId: "openai/gpt-5.4-mini",
        providerId: "openrouter",
        pack,
      }),
    ).toMatchObject({
      family: "GPT",
      familyIconKey: "openai",
      autoFamily: "GPT",
    });

    // Stage 4 new families: MiniMax, Xiaomi MiMo, Meta Muse (direct IDs, slash-prefixed IDs, and variants)
    for (const [modelId, family, familyIconKey] of [
      ["minimax-m4", "MiniMax", "minimax"],
      ["minimax/minimax-m3.1-flash", "MiniMax", "minimax"],
      ["minimax/minimax-m5-preview", "MiniMax", "minimax"],
      ["mimo-v2.6-pro", "MiMo", "mimo"],
      ["xiaomi/mimo-v2.6-flash", "MiMo", "mimo"],
      ["xiaomi/mimo-v3-preview", "MiMo", "mimo"],
      ["muse-wonder", "Muse", "meta"],
      ["meta/muse-spark-1.3", "Muse", "meta"],
      ["meta/muse-image-2", "Muse", "meta"],
    ] as const) {
      expect(
        resolveModelFamilyInfo({ modelId, providerId: "openrouter", pack }),
        `model '${modelId}' should resolve to ${family} (${familyIconKey})`,
      ).toMatchObject({
        family,
        familyIconKey,
        familyOverride: null,
        familySource: "preset",
        autoFamily: family,
      });
    }

    // Manual override wins over presetKey and auto-derivation
    expect(
      resolveModelFamilyInfo({
        modelId: "horizon-alpha",
        providerId: "openrouter",
        localRow: {
          document: {
            family: "Claude",
            shared: { presetKey: "openai/gpt-6-sol" },
          },
        },
        pack,
      }),
    ).toEqual({
      family: "Claude",
      familyIconKey: "claude",
      familyOverride: "Claude",
      familySource: "account",
      autoFamily: "GPT",
    });
  });

  it("never writes family during catalog sync, supports account/offering manual overrides, preserves family across presetKey switch, and clears on null/undefined/blank", async () => {
    const graph = await fixture(await temporaryDirectory(), cipher(), {
      http: {
        fetch: async () =>
          Response.json({
            data: [
              { id: "horizon-alpha" },
              { id: "anthropic/claude-opus-5-5" },
              { id: "glm-5" },
            ],
          }),
      },
    });
    const prefix = "/api/v1/graph-agent/models/";
    const conn: PublicConnection = (
      await (
        await graph.command("/api/v1/accounts/connections/create", {
          providerId: "deepseek",
          offeringId: "deepseek-api-key",
          operationId: "family-override-test",
          displayName: "DeepSeek Gateway Test",
          apiKey: fictionalSecret,
          routes: [{ protocol: "openai-chat", baseUrl: "https://ds.invalid/v1" }],
        })
      ).json()
    ).value;

    const command = async (action: string, fields: Record<string, unknown>) => {
      const res = await graph.command(prefix + action, fields);
      const body = await res.json();
      expect(body.ok, JSON.stringify(body.error)).toBe(true);
      return body.value;
    };

    let snapshot: GraphModelSnapshot = await command("catalogs/refresh", {
      accountId: conn.accountId,
      protocol: "openai-chat",
      expectedBindingRevision: conn.routes[0]!.bindingRevision,
    });

    // Snapshot exposes active pack families with iconKey
    expect(snapshot.families.length).toBeGreaterThanOrEqual(14);
    expect(snapshot.families).toEqual(
      expect.arrayContaining([
        { name: "MiniMax", iconKey: "minimax" },
        { name: "MiMo", iconKey: "mimo" },
        { name: "Muse", iconKey: "meta" },
      ]),
    );
    expect(snapshot.families).toEqual(
      expect.arrayContaining([
        { name: "Claude", iconKey: "claude" },
        { name: "GLM", iconKey: "zai" },
        { name: "Qwen", iconKey: "qwen" },
      ]),
    );

    // Sync does not write any model_configs row or family
    const listAfterSync = await graph.listModels({
      providerId: "deepseek",
      offeringId: "deepseek-api-key",
      accountId: conn.accountId,
      scope: "account",
    });
    const stealthAfterSync = listAfterSync.items.find(
      i => i.modelId === "horizon-alpha",
    )!;
    expect(stealthAfterSync.configured).toBe(false);
    expect(stealthAfterSync.family).toBeNull();
    expect(stealthAfterSync.familyIconKey).toBeNull();

    const claudeAfterSync = listAfterSync.items.find(
      i => i.modelId === "anthropic/claude-opus-5-5",
    )!;
    expect(claudeAfterSync.family).toBe("Claude");
    expect(claudeAfterSync.familyIconKey).toBe("claude");

    const glmAfterSync = listAfterSync.items.find(i => i.modelId === "glm-5")!;
    expect(glmAfterSync.family).toBe("GLM");
    expect(glmAfterSync.familyIconKey).toBe("zai");

    // 1. Set offering-level manual family override (normalized casing)
    const selection = {
      accountId: conn.accountId,
      providerId: "deepseek",
      protocol: "openai-chat" as const,
      modelId: "horizon-alpha",
    };
    snapshot = await command("draft/save", {
      selection,
      expectedSettingsRevision: snapshot.settingsRevision,
      target: "shared",
      scope: "offering",
      family: "claude",
      changes: [],
      priceChanges: [],
      parameterChanges: [],
    });

    let detail = await graph.readModelDetail({
      providerId: "deepseek",
      offeringId: "deepseek-api-key",
      accountId: conn.accountId,
      scope: "account",
      modelId: "horizon-alpha",
    });
    expect(detail.family).toBe("Claude");
    expect(detail.familyIconKey).toBe("claude");
    expect(detail.familyOverride).toBe("Claude");
    expect(detail.familySource).toBe("offering");
    expect(detail.autoFamily).toBeNull();

    // 2. Set account-level manual family override (overrides offering) and verify list/detail/chat-candidates
    snapshot = await command("draft/save", {
      selection,
      expectedSettingsRevision: snapshot.settingsRevision,
      target: "shared",
      scope: "account",
      modelType: "text-llm",
      family: "Qwen",
      changes: [],
      priceChanges: [],
      parameterChanges: [],
    });

    detail = await graph.readModelDetail({
      providerId: "deepseek",
      offeringId: "deepseek-api-key",
      accountId: conn.accountId,
      scope: "account",
      modelId: "horizon-alpha",
    });
    expect(detail.family).toBe("Qwen");
    expect(detail.familyIconKey).toBe("qwen");
    expect(detail.familyOverride).toBe("Qwen");
    expect(detail.familySource).toBe("account");

    const listAfterOverride = await graph.listModels({
      providerId: "deepseek",
      offeringId: "deepseek-api-key",
      accountId: conn.accountId,
      scope: "account",
    });
    const stealthConfigured = listAfterOverride.items.find(
      i => i.modelId === "horizon-alpha",
    )!;
    expect(stealthConfigured.configured).toBe(true);
    expect(stealthConfigured.family).toBe("Qwen");
    expect(stealthConfigured.familyIconKey).toBe("qwen");

    // Chat candidates expose family & familyIconKey
    const candidatesRes = await (
      await graph.app.request(prefix + "chat-candidates")
    ).json();
    expect(candidatesRes.ok).toBe(true);
    const candidates = candidatesRes.value as ChatCandidatesSnapshot;
    const chatModel = candidates.accounts[0]!.models.find(
      m => m.modelId === "horizon-alpha",
    )!;
    expect(chatModel.family).toBe("Qwen");
    expect(chatModel.familyIconKey).toBe("qwen");

    // 3. Switch presetKey while passing current family: only autoFamily changes, manual override stays
    snapshot = await command("draft/save", {
      selection,
      expectedSettingsRevision: snapshot.settingsRevision,
      target: "shared",
      scope: "account",
      family: "Qwen",
      presetKey: "openai/gpt-6-sol",
      changes: [],
      priceChanges: [],
      parameterChanges: [],
    });
    detail = await graph.readModelDetail({
      providerId: "deepseek",
      offeringId: "deepseek-api-key",
      accountId: conn.accountId,
      scope: "account",
      modelId: "horizon-alpha",
    });
    expect(detail.family).toBe("Qwen");
    expect(detail.familyOverride).toBe("Qwen");
    expect(detail.familySource).toBe("account");
    expect(detail.autoFamily).toBe("GPT");

    // 4. Endpoint override save does not touch doc.family; explicit family on endpoint target fails with 400
    const badEndpointSave = await graph.command(prefix + "draft/save", {
      selection,
      expectedSettingsRevision: snapshot.settingsRevision,
      target: { protocol: "openai-chat" },
      scope: "account",
      family: "Gemini",
      changes: [],
      priceChanges: [],
      parameterChanges: [],
    });
    expect(badEndpointSave.status).toBe(400);

    snapshot = await command("draft/save", {
      selection,
      expectedSettingsRevision: snapshot.settingsRevision,
      target: { protocol: "openai-chat" },
      scope: "account",
      changes: [],
      priceChanges: [],
      parameterChanges: [{ field: "temperature", operation: "set", value: 0.3 }],
    });
    detail = await graph.readModelDetail({
      providerId: "deepseek",
      offeringId: "deepseek-api-key",
      accountId: conn.accountId,
      scope: "account",
      modelId: "horizon-alpha",
    });
    expect(detail.family).toBe("Qwen");
    expect(detail.familySource).toBe("account");

    // 5. Clear offering override via blank string, and clear account override via null / undefined -> falls back to autoFamily ("GPT")
    snapshot = await command("draft/save", {
      selection,
      expectedSettingsRevision: snapshot.settingsRevision,
      target: "shared",
      scope: "offering",
      family: "   ",
      changes: [],
      priceChanges: [],
      parameterChanges: [],
    });
    snapshot = await command("draft/save", {
      selection,
      expectedSettingsRevision: snapshot.settingsRevision,
      target: "shared",
      scope: "account",
      family: null,
      changes: [],
      priceChanges: [],
      parameterChanges: [],
    });
    detail = await graph.readModelDetail({
      providerId: "deepseek",
      offeringId: "deepseek-api-key",
      accountId: conn.accountId,
      scope: "account",
      modelId: "horizon-alpha",
    });
    expect(detail.family).toBe("GPT");
    expect(detail.familyIconKey).toBe("openai");
    expect(detail.familyOverride).toBeNull();
    expect(detail.familySource).toBe("preset");
    expect(detail.autoFamily).toBe("GPT");

    // Re-set then clear via undefined (omitted family on shared target)
    snapshot = await command("draft/save", {
      selection,
      expectedSettingsRevision: snapshot.settingsRevision,
      target: "shared",
      scope: "account",
      family: "DeepSeek",
      changes: [],
      priceChanges: [],
      parameterChanges: [],
    });
    snapshot = await command("draft/save", {
      selection,
      expectedSettingsRevision: snapshot.settingsRevision,
      target: "shared",
      scope: "account",
      changes: [],
      priceChanges: [],
      parameterChanges: [],
    });
    detail = await graph.readModelDetail({
      providerId: "deepseek",
      offeringId: "deepseek-api-key",
      accountId: conn.accountId,
      scope: "account",
      modelId: "horizon-alpha",
    });
    expect(detail.family).toBe("GPT");
    expect(detail.familyOverride).toBeNull();
    expect(detail.familySource).toBe("preset");
  });
});
