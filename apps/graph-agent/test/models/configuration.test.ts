import { describe, expect, it, vi } from "vitest";
import type { GraphServicesOptions } from "../../src/server/services.js";
import { GraphBusinessDatabase } from "../../src/platform/business-database.js";
import {
  chatPath,
  type GraphModelSnapshot,
  type PublicConnection,
} from "@astra-conductor/contract/graph-agent";

import {
  fictionalSecret,
  temporaryDirectory,
  cipher,
  fixture,
  relay,
} from "../helpers/graph-server.js";

describe("GraphAgent model configuration", () => {
  const prefix = "/api/v1/graph-agent/models/";
  it("persists DeepSeek thinking settings and disables both dependent parameters on the same account", async () => {
    const graph = await fixture(await temporaryDirectory(), cipher(), {
      http: { fetch: async () => Response.json({ data: [{ id: "deepseek-flash" }] }) },
    });
    const conn: PublicConnection = (
      await (
        await graph.command("/api/v1/accounts/connections/create", {
          providerId: "deepseek",
          offeringId: "deepseek-api-key",
          operationId: "reasoning-switch",
          displayName: "DeepSeek sandbox",
          apiKey: fictionalSecret,
          routes: [{ protocol: "openai-chat", baseUrl: "https://ds.invalid/v1" }],
        })
      ).json()
    ).value;
    const binding = {
      accountId: conn.accountId,
      protocol: "openai-chat",
      expectedBindingRevision: conn.routes[0].bindingRevision,
    };
    const command = async (action: string, fields: Record<string, unknown>) => {
      const result = await (await graph.command(prefix + action, fields)).json();
      expect(result.ok, JSON.stringify(result.error)).toBe(true);
      return result.value;
    };
    let snapshot: GraphModelSnapshot = await command("catalogs/refresh", binding);
    const target = {
      selection: {
        accountId: conn.accountId,
        providerId: "deepseek",
        protocol: "openai-chat" as const,
        modelId: "deepseek-flash",
      },
      expectedBindingRevision: binding.expectedBindingRevision,
    };
    const readEntry = async () =>
      (
        await graph.readModelDetail({
          providerId: "deepseek",
          offeringId: "deepseek-api-key",
          accountId: conn.accountId,
          scope: "account",
          modelId: "deepseek-flash",
        })
      ).endpointEntries["openai-chat"]!;
    expect((await readEntry()).parameters).toMatchObject({
      thinkingEnabled: true,
    });
    expect((await readEntry()).parameters).not.toHaveProperty("returnFullReasoning");
    for (const thinkingEnabled of [true, false]) {
      snapshot = await command("draft/save", {
        ...target,
        expectedSettingsRevision: snapshot.settingsRevision,
        scope: "account",
        changes: [],
        priceChanges: [],
        modelType: "text-llm",
        parameterChanges: [
          { field: "thinkingEnabled", operation: "set", value: thinkingEnabled },
          { field: "effort", operation: "set", value: "high" },
        ],
      });
      const entry = await readEntry();
      expect(entry.parameters).not.toHaveProperty("returnFullReasoning");
      expect(entry.parameters).toMatchObject({
        thinkingEnabled,
        effort: thinkingEnabled ? "high" : null,
      });
      const preview = await command("request-preview", {
        ...target,
        operation: "chat",
        expectedSettingsRevision: snapshot.settingsRevision,
        parameters: entry.parameters,
      });
      expect(preview.body.thinking.type).toBe(thinkingEnabled ? "enabled" : "disabled");
      expect(preview.body.reasoning_effort).toBe(thinkingEnabled ? "high" : undefined);
    }
  });
  it("returns field diagnostics for invalid settings before looking up a credential", async () => {
    const graph = await fixture(await temporaryDirectory(), cipher());
    const response = await graph.command(chatPath + "/prepare", {
      expectedSettingsRevision: "0",
      expectedBindingRevision: "1",
      selection: {
        accountId: "account",
        providerId: "provider",
        modelId: "model",
        protocol: "openai-chat",
      },
      thinking: { thinkingEnabled: "yes" },
    });
    expect(response.status).toBe(400);
    expect((await response.json()).error.fields).toMatchObject([
      { path: "thinking.thinkingEnabled", code: "invalid-value" },
    ]);
    expect(graph.upstream).not.toHaveBeenCalled();
  });
  it("keeps binding-specific catalogs, field sources and settings across failure, restart and rebind", async () => {
    const directory = await temporaryDirectory(),
      protection = cipher();
    let scenario = "available";
    const upstream = vi.fn(async () => {
      if (scenario === "failed") return new Response(null, { status: 503 });
      return Response.json({
        data:
          scenario === "empty"
            ? []
            : [{ id: "gpt-4.1-mini", context_window: 1200, input_modalities: ["text"] }],
      });
    });
    const first = await fixture(directory, protection, { http: { fetch: upstream } });
    const { connection } = await relay(
      first.command,
      "Gateway",
      "https://gateway.invalid/v1",
      "gateway1",
      "openai-api-key",
    );
    expect(upstream).not.toHaveBeenCalled();
    const scope = {
      accountId: connection.accountId,
      protocol: "openai-chat",
      expectedBindingRevision: connection.routes[0].bindingRevision,
    };
    const selection = {
      providerId: connection.providerId,
      accountId: scope.accountId,
      protocol: scope.protocol,
      modelId: "gpt-4.1-mini",
    };
    const get = async () =>
      (await (await first.app.request(prefix + "snapshot")).json())
        .value as GraphModelSnapshot;
    const command = async (action: string, data: Record<string, unknown>) =>
      (await first.command(prefix + action, data)).json();
    const readDetail = (instance = first) =>
      instance.readModelDetail({
        providerId: connection.providerId,
        offeringId: connection.offeringId,
        accountId: scope.accountId,
        scope: "account",
        modelId: "gpt-4.1-mini",
      });
    let snap = (await command("catalogs/refresh", scope)).value as GraphModelSnapshot;
    const fields = (await readDetail()).endpointEntries["openai-chat"]!.fields;
    expect(fields).toMatchObject({
      contextWindow: { value: 1200, source: { kind: "remote" } },
      maxOutputTokens: { value: 32768, source: { kind: "preset" } },
      vision: { value: "unsupported" },
    });
    const bound = { selection, expectedBindingRevision: scope.expectedBindingRevision };
    const edit = (action: string, data: Record<string, unknown>) =>
      command(action, {
        ...bound,
        expectedSettingsRevision: snap.settingsRevision,
        ...data,
      });
    const key = {
      kind: "input",
      currency: "USD",
      unit: "1M tokens",
      tier: null,
      durationSeconds: null,
    };
    snap = (
      await edit("overrides/edit", {
        changes: [{ field: "contextWindow", operation: "set", value: 850 }],
        priceChanges: [{ key, operation: "set", amount: "0" }],
      })
    ).value;
    let chatEntry = (await readDetail()).endpointEntries["openai-chat"]!;
    expect(chatEntry.fields.contextWindow).toMatchObject({
      value: 850,
      source: { kind: "user" },
    });
    expect(chatEntry.prices).toContainEqual(
      expect.objectContaining({ key, amount: expect.objectContaining({ value: "0" }) }),
    );
    snap = (
      await edit("overrides/edit", {
        changes: [{ field: "contextWindow", operation: "clear" }],
        priceChanges: [{ key, operation: "clear" }],
      })
    ).value;
    chatEntry = (await readDetail()).endpointEntries["openai-chat"]!;
    expect(chatEntry.fields.contextWindow.value).toBe(1200);
    expect(chatEntry.prices).toEqual([]); // A gateway has no verified first-party prices.
    snap = (
      await edit("draft/save", {
        scope: "account",
        modelType: "text-llm",
        changes: [],
        priceChanges: [],
        parameterChanges: [{ field: "maxOutputTokens", operation: "set", value: 64 }],
      })
    ).value;
    const stale = await edit("entries/edit", {
      expectedSettingsRevision: "stale-rev",
      change: { operation: "remove" },
    });
    expect(stale.error.code).toBe("conflict");
    scenario = "failed";
    expect((await command("catalogs/refresh", scope)).ok).toBe(false);
    expect((await get()).accountCatalogs[0]).toMatchObject({
      catalog: { stale: true, state: "ready" },
    });
    expect((await readDetail()).presence).toBe("remote");
    scenario = "empty";
    snap = (await command("catalogs/refresh", scope)).value;
    expect((await readDetail()).presence).toBe("missing");
    expect(
      (await readDetail()).endpointEntries["openai-chat"]?.actions.select.state,
    ).toBe("disabled");
    snap = (
      await edit("entries/edit", {
        change: { operation: "upsert", displayName: "Manual deployment" },
      })
    ).value;
    expect(
      (await readDetail()).endpointEntries["openai-chat"]?.actions.select.state,
    ).toBe("enabled");
    await first.services.stop();
    const restored = await fixture(directory, protection, { http: { fetch: upstream } });
    const next = await (await restored.app.request(prefix + "snapshot")).json();
    expect(next.value).toMatchObject({
      settingsRevision: snap.settingsRevision,
    });
    const changed = await restored.command(
      "/api/v1/accounts/" + scope.accountId + "/connection/edit",
      {
        displayName: "Gateway",
        expectedRecordRevision: connection.recordRevision,
        apiKey: "fictional-new-key",
        providerId: connection.providerId,
        offeringId: connection.offeringId,
      },
    );
    expect(changed.status).toBe(200);
    const rebound = (await (await restored.app.request(prefix + "snapshot")).json())
      .value as GraphModelSnapshot;
    expect(rebound.accountCatalogs[0]).toMatchObject({
      catalog: { state: "not-loaded" },
    });
    // Manual registration is decoupled from route bindingRevision and survives API key rotation.
    expect((await readDetail(restored)).presence).toBe("manual");
  });
  it("coalesces concurrent refreshes and discards a response arriving after the endpoint changes", async () => {
    let release!: () => void;
    const waiting = new Promise<void>(resolve => {
      release = resolve;
    });
    const upstream = vi.fn(async () => {
      await waiting;
      return Response.json({ data: [{ id: "old-model" }] });
    });
    const graph = await fixture(await temporaryDirectory(), cipher(), {
      http: { fetch: upstream },
    });
    const { connection, editUrl } = await relay(
      graph.command,
      "Edge",
      "https://one.invalid/v1",
      "edge",
    );
    const accountId = connection.accountId,
      protocol = "openai-chat";
    const input = {
      accountId,
      protocol,
      expectedBindingRevision: connection.routes[0].bindingRevision,
    };
    const requests = [
      graph.command(prefix + "catalogs/refresh", input),
      graph.command(prefix + "catalogs/refresh", input),
    ];
    try {
      await vi.waitFor(() => expect(upstream).toHaveBeenCalledTimes(1));
      const edit = await editUrl("https://two.invalid/v1");
      expect(edit.ok).toBe(true);
    } finally {
      release();
    }
    for (const r of await Promise.all(requests)) expect(r.status).toBe(409);
    const snap = await (await graph.app.request(prefix + "snapshot")).json();
    expect(snap.value.accountCatalogs[0]).toMatchObject({
      refreshing: false,
      catalog: { state: "not-loaded" },
    });
    expect(
      (
        await graph.listModels({
          providerId: connection.providerId,
          offeringId: connection.offeringId,
          accountId,
          scope: "account",
        })
      ).items,
    ).toEqual([]);
  });
});

describe("v6 unified model storage and split list/detail APIs", () => {
  const prefix = "/api/v1/graph-agent/models/";

  it("paginates listModels with default pageSize=200, custom slicing, status filters and readModelDetail", async () => {
    const base = "https://paged.example/tenant";
    const generated = Array.from({ length: 203 }, (_, i) => ({
      id: `chat-${String(i).padStart(3, "0")}`,
      supported_endpoint_types: ["openai"],
    }));
    const http: GraphServicesOptions["http"] = {
      async fetch(url) {
        const u = new URL(String(url));
        if (u.pathname.endsWith("/api/pricing")) {
          return Response.json({
            success: true,
            supported_endpoint: { custom_fx: { method: "POST", path: "/v1/custom-fx" } },
            data: [],
          });
        }
        if (u.pathname.includes("/v1beta/")) {
          return Response.json({
            models: [
              {
                name: "models/conflict-model",
                supportedGenerationMethods: ["embedContent"],
              },
            ],
          });
        }
        return Response.json({
          data: [
            ...generated,
            { id: "conflict-model", supported_endpoint_types: ["openai"] },
            { id: "unadapted-only", supported_endpoint_types: ["custom_fx"] },
          ],
        });
      },
    };
    const graph = await fixture(await temporaryDirectory(), cipher(), { http });
    const provider = (
      await (
        await graph.command("/api/v1/graph-agent/custom-providers/create", {
          operationId: "v6-paged",
          name: "Paged Relay",
          icon: null,
          templateKind: "new-api",
          offerings: [
            {
              offeringId: "main",
              name: "Main",
              siteBaseUrl: base,
              routes: [
                { protocol: "openai-chat", baseUrl: base + "/v1" },
                { protocol: "gemini-generate-content", baseUrl: base + "/v1beta" },
              ],
            },
          ],
        })
      ).json()
    ).value;
    const conn = (
      await (
        await graph.command("/api/v1/accounts/connections/create", {
          operationId: "v6-paged-key",
          providerId: provider.providerId,
          offeringId: "main",
          displayName: "Paged Key",
          apiKey: fictionalSecret,
        })
      ).json()
    ).value as PublicConnection;

    const refresh = await graph.command(prefix + "catalogs/refresh", {
      accountId: conn.accountId,
    });
    expect(refresh.status).toBe(200);
    const snap = (await refresh.json()).value as GraphModelSnapshot;

    // Configure one model so status="configured" has a known item
    const saveDraft = await graph.command(prefix + "draft/save", {
      selection: {
        providerId: provider.providerId,
        accountId: conn.accountId,
        modelId: "chat-000",
      },
      expectedSettingsRevision: snap.settingsRevision,
      scope: "account",
      changes: [{ field: "contextWindow", operation: "set", value: 32000 }],
      priceChanges: [],
      parameterChanges: [],
    });
    expect(saveDraft.status).toBe(200);

    const baseReq = {
      providerId: provider.providerId,
      offeringId: "main",
      accountId: conn.accountId,
      scope: "account" as const,
    };

    const page1 = await graph.listModels(baseReq);
    expect(page1.page).toBe(1);
    expect(page1.pageSize).toBe(200);
    expect(page1.total).toBe(205);
    expect(page1.items).toHaveLength(200);
    expect(page1.counts).toMatchObject({
      all: 205,
      configured: 1,
      anomaly: 2, // conflict-model + unadapted-only (unverified modelType)
      unadapted: 1,
    });

    const page2 = await graph.listModels({ ...baseReq, page: 2 });
    expect(page2.page).toBe(2);
    expect(page2.items).toHaveLength(5);

    const sliced = await graph.listModels({ ...baseReq, page: 3, pageSize: 10 });
    expect(sliced.page).toBe(3);
    expect(sliced.pageSize).toBe(10);
    expect(sliced.items).toHaveLength(10);
    expect(sliced.items[0].modelId).toBe("chat-020");

    const configured = await graph.listModels({ ...baseReq, status: "configured" });
    expect(configured.items.map(i => i.modelId)).toEqual(["chat-000"]);

    const anomalies = await graph.listModels({ ...baseReq, status: "anomaly" });
    expect(anomalies.items.map(i => i.modelId)).toContain("conflict-model");

    const unadapted = await graph.listModels({ ...baseReq, status: "unadapted" });
    expect(unadapted.items.map(i => i.modelId)).toEqual(["unadapted-only"]);

    const conflictDetail = await graph.readModelDetail({
      ...baseReq,
      modelId: "conflict-model",
    });
    expect(conflictDetail.modelType).toBeNull();
    expect(conflictDetail.catalogAnomaly).toMatchObject({
      kind: "model-type-conflict",
      conflicts: expect.arrayContaining([
        { source: "openai", modelType: "text-llm" },
        { source: "gemini", modelType: "embedding" },
      ]),
    });
  });

  it("applies unified shared overrides to all endpoints, isolates per-protocol overrides, and deletes empty model_configs rows on clear", async () => {
    const directory = await temporaryDirectory();
    const graph = await fixture(directory, cipher(), {
      http: { fetch: async () => Response.json({ data: [{ id: "custom-unified-1" }] }) },
    });
    const provider = (
      await (
        await graph.command("/api/v1/graph-agent/custom-providers/create", {
          operationId: "v6-shared-layers",
          name: "Unified Relay",
          icon: null,
          offerings: [
            {
              offeringId: "main",
              name: "Main",
              routes: [
                { protocol: "openai-chat", baseUrl: "https://unified.example/v1" },
                { protocol: "openai-responses", baseUrl: "https://unified.example/v1" },
              ],
            },
          ],
        })
      ).json()
    ).value;
    const conn = (
      await (
        await graph.command("/api/v1/accounts/connections/create", {
          operationId: "v6-shared-key",
          providerId: provider.providerId,
          offeringId: "main",
          displayName: "Unified Key",
          apiKey: fictionalSecret,
        })
      ).json()
    ).value as PublicConnection;

    let snap = (
      await (
        await graph.command(prefix + "catalogs/refresh", { accountId: conn.accountId })
      ).json()
    ).value as GraphModelSnapshot;

    const sel = {
      providerId: provider.providerId,
      accountId: conn.accountId,
      modelId: "custom-unified-1",
    };
    const readDetail = () =>
      graph.readModelDetail({
        providerId: provider.providerId,
        offeringId: "main",
        accountId: conn.accountId,
        scope: "account",
        modelId: "custom-unified-1",
      });

    // 1. Edit shared layer: applies to both openai-chat and openai-responses
    snap = (
      await (
        await graph.command(prefix + "draft/save", {
          selection: sel,
          expectedSettingsRevision: snap.settingsRevision,
          scope: "account",
          target: "shared",
          modelType: "text-llm",
          changes: [{ field: "contextWindow", operation: "set", value: 64000 }],
          priceChanges: [],
          parameterChanges: [{ field: "maxOutputTokens", operation: "set", value: 4096 }],
        })
      ).json()
    ).value;
    let detail = await readDetail();
    expect(detail.overriddenProtocols).toEqual([]);
    expect(detail.endpointEntries["openai-chat"]!.fields.contextWindow.value).toBe(64000);
    expect(detail.endpointEntries["openai-responses"]!.fields.contextWindow.value).toBe(
      64000,
    );
    expect(detail.endpointEntries["openai-chat"]!.parameters.maxOutputTokens).toBe(4096);
    expect(detail.endpointEntries["openai-responses"]!.parameters.maxOutputTokens).toBe(
      4096,
    );

    // 2. Edit sparse per-protocol override on openai-responses only
    snap = (
      await (
        await graph.command(prefix + "draft/save", {
          selection: sel,
          expectedSettingsRevision: snap.settingsRevision,
          scope: "account",
          target: { protocol: "openai-responses" },
          changes: [{ field: "contextWindow", operation: "set", value: 128000 }],
          priceChanges: [],
          parameterChanges: [],
        })
      ).json()
    ).value;
    detail = await readDetail();
    expect(detail.overriddenProtocols).toEqual(["openai-responses"]);
    expect(detail.endpointEntries["openai-chat"]!.fields.contextWindow.value).toBe(64000);
    expect(detail.endpointEntries["openai-responses"]!.fields.contextWindow.value).toBe(
      128000,
    );

    // 3. Clear per-protocol override, then clear shared overrides + modelType -> deletes empty model_configs row
    snap = (
      await (
        await graph.command(prefix + "draft/save", {
          selection: sel,
          expectedSettingsRevision: snap.settingsRevision,
          scope: "account",
          target: { protocol: "openai-responses" },
          changes: [{ field: "contextWindow", operation: "clear" }],
          priceChanges: [],
          parameterChanges: [],
        })
      ).json()
    ).value;
    expect((await readDetail()).overriddenProtocols).toEqual([]);

    expect(
      await (
        await graph.command(prefix + "draft/save", {
          selection: sel,
          expectedSettingsRevision: snap.settingsRevision,
          scope: "account",
          target: "shared",
          changes: [
            { field: "contextWindow", operation: "clear" },
            { field: "operations", operation: "clear" },
          ],
          priceChanges: [],
          parameterChanges: [{ field: "maxOutputTokens", operation: "clear" }],
        })
      ).json(),
    ).toMatchObject({ ok: true });

    const probe = new GraphBusinessDatabase(directory);
    try {
      expect(
        probe.models.get({
          providerId: provider.providerId,
          offeringId: "main",
          modelId: "custom-unified-1",
          accountId: conn.accountId,
        }),
      ).toBeUndefined();
    } finally {
      probe.db.close();
    }
  });

  it("preserves custom endpoints.selected and manual registration across API key rotation", async () => {
    const graph = await fixture(await temporaryDirectory(), cipher());
    const provider = (
      await (
        await graph.command("/api/v1/graph-agent/custom-providers/create", {
          operationId: "v6-rotate",
          name: "Rotate Relay",
          icon: null,
          offerings: [
            {
              offeringId: "main",
              name: "Main",
              routes: [
                { protocol: "openai-chat", baseUrl: "https://rotate.example/v1" },
                { protocol: "openai-responses", baseUrl: "https://rotate.example/v1" },
              ],
            },
          ],
        })
      ).json()
    ).value;
    const conn = (
      await (
        await graph.command("/api/v1/accounts/connections/create", {
          operationId: "v6-rotate-key",
          providerId: provider.providerId,
          offeringId: "main",
          displayName: "Rotate Key",
          apiKey: fictionalSecret,
        })
      ).json()
    ).value as PublicConnection;
    const oldBinding = conn.routes[0].bindingRevision;

    const snap = (await (await graph.app.request(prefix + "snapshot")).json())
      .value as GraphModelSnapshot;
    // Register manual model without expectedBindingRevision and with custom endpointSelection
    expect(
      await (
        await graph.command(prefix + "entries/edit", {
          selection: {
            providerId: provider.providerId,
            accountId: conn.accountId,
            modelId: "pinned-manual",
          },
          expectedSettingsRevision: snap.settingsRevision,
          endpointSelection: { endpoints: ["openai-responses"] },
          change: {
            operation: "upsert",
            displayName: "Pinned Manual",
            modelType: "text-llm",
          },
        })
      ).json(),
    ).toMatchObject({ ok: true });

    // Rotate API key -> bindingRevision changes
    const rotatedRes = await graph.command(
      "/api/v1/accounts/" + conn.accountId + "/connection/edit",
      {
        displayName: "Rotate Key",
        expectedRecordRevision: conn.recordRevision,
        apiKey: "fictional-rotated-key-987654",
        providerId: provider.providerId,
        offeringId: "main",
      },
    );
    expect(rotatedRes.status).toBe(200);
    const updatedConn = await graph.services.providers.getConnection(conn.accountId);
    expect(updatedConn.routes[0].bindingRevision).not.toBe(oldBinding);

    // Manual registration & endpoints.selected remain intact and executable under new binding
    const detail = await graph.readModelDetail({
      providerId: provider.providerId,
      offeringId: "main",
      accountId: conn.accountId,
      scope: "account",
      modelId: "pinned-manual",
    });
    expect(detail.presence).toBe("manual");
    expect(detail.displayName).toBe("Pinned Manual");
    expect(detail.endpointSupport.mode).toBe("custom");
    expect(detail.endpointSupport.selectedEndpoints.map(e => e.protocol)).toEqual([
      "openai-responses",
    ]);
    expect(detail.endpointSupport.effectiveEndpoints.map(e => e.protocol)).toEqual([
      "openai-responses",
    ]);
  });

  it("filters OpenRouter public discovery by authenticated site membership", async () => {
    let keyStatus = 200;
    let authorized = ["openai/gpt-4.1-mini"];
    const requestedUrls: string[] = [];
    const graph = await fixture(await temporaryDirectory(), cipher(), {
      http: {
        async fetch(url) {
          const href = String(url);
          requestedUrls.push(href);
          if (href === "https://openrouter.ai/api/v1/models/user?output_modalities=all")
            return Response.json(
              { data: authorized.map(id => ({ id })) },
              { status: keyStatus },
            );
          expect(href).toBe("https://openrouter.ai/api/v1/models?output_modalities=all");
          return Response.json({
            data: [
              { id: "hidden/model" },
              {
                id: "openai/gpt-4.1-mini",
                name: "GPT-4.1 Mini",
                context_length: 1000000,
                architecture: { input_modalities: ["text"], output_modalities: ["text"] },
                endpoints: ["/api/v1/chat/completions"],
              },
            ],
          });
        },
      },
    });
    const conn = (
      await (
        await graph.command("/api/v1/accounts/connections/create", {
          providerId: "openrouter",
          offeringId: "openrouter-api-key",
          operationId: "or-vendor-full",
          apiKey: fictionalSecret,
          displayName: "OpenRouter",
        })
      ).json()
    ).value as PublicConnection;

    const refresh = await graph.command(prefix + "catalogs/refresh", {
      accountId: conn.accountId,
    });
    expect(refresh.status).toBe(200);
    expect(requestedUrls.sort()).toEqual([
      "https://openrouter.ai/api/v1/models/user?output_modalities=all",
      "https://openrouter.ai/api/v1/models?output_modalities=all",
    ]);
    expect(requestedUrls.some(u => /\/v1\/models$/.test(u))).toBe(false);
    const list = await graph.listModels({
      providerId: "openrouter",
      offeringId: "openrouter-api-key",
      accountId: conn.accountId,
      scope: "account",
    });
    expect(list.discoveryMode).toBe("vendor-full");
    expect(list.items.map(i => i.modelId)).toEqual(["openai/gpt-4.1-mini"]);
    const reload = () =>
      graph.command(prefix + "catalogs/refresh", { accountId: conn.accountId });
    const ids = async () =>
      (
        await graph.listModels({
          providerId: "openrouter",
          offeringId: "openrouter-api-key",
          accountId: conn.accountId,
          scope: "account",
        })
      ).items.map(i => i.modelId);
    keyStatus = 403;
    expect((await reload()).ok).toBe(false);
    expect(await ids()).toEqual(["openai/gpt-4.1-mini"]);
    keyStatus = 200;
    authorized = [];
    expect((await reload()).ok).toBe(true);
    expect(await ids()).toEqual([]);
  });
});
