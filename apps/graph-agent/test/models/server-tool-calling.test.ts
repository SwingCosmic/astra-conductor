import { describe, expect, it } from "vitest";
import type {
  GraphModelSnapshot,
  ModelDetailView,
  ModelRequestPreview,
  PublicConnection,
} from "@astra-conductor/contract/graph-agent";
import { readModelPackDirectory } from "../../src/server/models/pack.js";
import { bundledProviderPresets } from "../../src/server/models/provider-presets.js";
import { filterLocalToolsByServerTools } from "../../src/server/models/server-tool-filter.js";
import {
  cipher,
  fictionalSecret,
  fixture,
  relay,
  temporaryDirectory,
} from "../helpers/graph-server.js";

const prefix = "/api/v1/graph-agent/models/";

async function createAliyunTokenPlanAccount(
  graph: Awaited<ReturnType<typeof fixture>>,
  displayName: string,
  operationId: string,
): Promise<PublicConnection> {
  const response = await graph.command("/api/v1/accounts/connections/create", {
    providerId: "alibaba",
    offeringId: "aliyun-token-plan",
    operationId,
    displayName,
    apiKey: fictionalSecret,
    routes: [
      {
        protocol: "openai-chat",
        baseUrl: "https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1",
      },
      {
        protocol: "openai-responses",
        baseUrl: "https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1",
      },
      {
        protocol: "anthropic-messages",
        baseUrl: "https://token-plan.maas.qianwenaiapi.com/apps/anthropic/v1",
        protocolVersion: "2023-06-01",
      },
    ],
  });
  const body = await response.json();
  expect(body.ok, JSON.stringify(body.error)).toBe(true);
  return body.value;
}

async function createDeepSeekAccount(
  graph: Awaited<ReturnType<typeof fixture>>,
  displayName: string,
  operationId: string,
): Promise<PublicConnection> {
  const response = await graph.command("/api/v1/accounts/connections/create", {
    providerId: "deepseek",
    offeringId: "deepseek-api-key",
    operationId,
    displayName,
    apiKey: fictionalSecret,
    routes: [
      { protocol: "openai-chat", baseUrl: "https://api.deepseek.com" },
      { protocol: "openai-responses", baseUrl: "https://api.deepseek.com" },
      {
        protocol: "anthropic-messages",
        baseUrl: "https://api.deepseek.com/anthropic/v1",
        protocolVersion: "2023-06-01",
      },
    ],
  });
  const body = await response.json();
  expect(body.ok, JSON.stringify(body.error)).toBe(true);
  return body.value;
}

async function createGlmAccount(
  graph: Awaited<ReturnType<typeof fixture>>,
): Promise<string> {
  const response = await graph.command("/api/v1/auth/sessions/start", {
    offeringId: "bigmodel-coding-plan",
    method: "api-key",
    apiKey: fictionalSecret,
  });
  const body = await response.json();
  expect(body.ok, JSON.stringify(body.error)).toBe(true);
  const snap = await graph.snapshot();
  const account = snap.accounts.find(
    (a: { offeringId: string; id: string }) => a.offeringId === "bigmodel-coding-plan",
  );
  expect(account).toBeDefined();
  return account!.id;
}

async function runModelCmd<T>(
  graph: Awaited<ReturnType<typeof fixture>>,
  action: string,
  payload: Record<string, unknown>,
): Promise<T> {
  const res = await graph.command(prefix + action, payload);
  const body = await res.json();
  expect(body.ok, JSON.stringify(body.error)).toBe(true);
  return body.value as T;
}

describe("Stage 2: serverToolCalling persistence, inheritance, preview, and filtering", () => {
  it("defaults to disabled on legacy DB, preserves an explicit disabled shield across reopen, and restores inheritance on reset", async () => {
    const dir = await temporaryDirectory();
    const protection = cipher();
    const fetchCatalog = async () => Response.json({ data: [{ id: "qwen3.7-max" }] });

    const first = await fixture(dir, protection, { http: { fetch: fetchCatalog } });
    const conn = await createAliyunTokenPlanAccount(first, "Qwen A", "qwen-a-1");
    let snap: GraphModelSnapshot = await runModelCmd(first, "catalogs/refresh", {
      accountId: conn.accountId,
    });

    const readDetail = (
      g: Awaited<ReturnType<typeof fixture>>,
      scope: "account" | "offering" = "account",
    ): Promise<ModelDetailView> =>
      g.readModelDetail({
        providerId: "alibaba",
        offeringId: "aliyun-token-plan",
        accountId: conn.accountId,
        scope,
        modelId: "qwen3.7-max",
      });

    const bundledPresets = bundledProviderPresets();
    expect(bundledPresets.status).toBe("ready");
    const expectedPresetRev =
      bundledPresets.status === "ready" ? bundledPresets.revision : "";

    // Qwen Token Plan enables the verified presets for this model on shared and openai-responses,
    // exposes only its 3 offering-supported chat protocols (no Gemini), and keeps openai-chat default-disabled.
    const initial = await readDetail(first);
    expect(initial.sharedEntry?.serverToolCalling).toMatchObject({
      enabled: true,
      effectiveLayer: "preset",
      hasOwnOverride: false,
      source: { kind: "preset", revision: expectedPresetRev },
      availableProtocols: ["openai-chat", "openai-responses", "anthropic-messages"],
    });
    expect(initial.sharedEntry?.serverToolCalling?.tools.map(t => t.name)).toEqual([
      "web_search",
      "web_extractor",
      "code_interpreter",
    ]);
    expect(
      initial.endpointEntries["openai-responses"]?.serverToolCalling?.tools.every(
        t => t.matched,
      ),
    ).toBe(true);
    expect(initial.endpointEntries["openai-chat"]?.serverToolCalling).toMatchObject({
      enabled: false,
      tools: [],
      source: null,
      effectiveLayer: "default",
      hasOwnOverride: false,
    });

    // Save an offering-level default narrowing to web_search only.
    snap = await runModelCmd(first, "draft/save", {
      selection: {
        accountId: conn.accountId,
        providerId: "alibaba",
        modelId: "qwen3.7-max",
      },
      expectedSettingsRevision: snap.settingsRevision,
      target: "shared",
      scope: "offering",
      modelType: "text-llm",
      changes: [],
      priceChanges: [],
      parameterChanges: [],
      serverToolCalling: {
        enabled: true,
        tools: [{ name: "web_search", protocols: ["openai-responses"] }],
      },
    });

    // Account inherits offering default.
    const inherited = await readDetail(first);
    expect(inherited.sharedEntry?.serverToolCalling).toMatchObject({
      enabled: true,
      effectiveLayer: "offering-shared",
      hasOwnOverride: false,
      source: { kind: "user", scope: "offering" },
    });
    expect(inherited.sharedEntry?.serverToolCalling?.tools.map(t => t.name)).toEqual([
      "web_search",
    ]);

    // Save ONLY an explicit disabled override on account shared (plus a separate fact to verify reset leaves other config intact).
    await runModelCmd(first, "draft/save", {
      selection: {
        accountId: conn.accountId,
        providerId: "alibaba",
        modelId: "qwen3.7-max",
      },
      expectedSettingsRevision: snap.settingsRevision,
      target: "shared",
      scope: "account",
      changes: [{ field: "maxOutputTokens", operation: "set", value: 4096 }],
      priceChanges: [],
      parameterChanges: [],
      serverToolCalling: { enabled: false, tools: [] },
    });

    // Reopen database from disk to verify explicit disabled override was NOT compacted away!
    const reopened = await fixture(dir, protection, { http: { fetch: fetchCatalog } });
    const afterReopen = await readDetail(reopened);
    expect(afterReopen.sharedEntry?.serverToolCalling).toMatchObject({
      enabled: false,
      tools: [],
      effectiveLayer: "account-shared",
      hasOwnOverride: true,
      source: { kind: "user", scope: "account" },
    });
    expect(afterReopen.sharedEntry?.fields.maxOutputTokens.value).toBe(4096);

    // Reset account serverToolCalling override -> restores offering inheritance while preserving maxOutputTokens.
    await runModelCmd<GraphModelSnapshot>(reopened, "draft/save", {
      selection: {
        accountId: conn.accountId,
        providerId: "alibaba",
        modelId: "qwen3.7-max",
      },
      expectedSettingsRevision: afterReopen.settingsRevision,
      target: "shared",
      scope: "account",
      changes: [],
      priceChanges: [],
      parameterChanges: [],
      serverToolCalling: null,
    });
    const afterReset = await readDetail(reopened);
    expect(afterReset.sharedEntry?.serverToolCalling).toMatchObject({
      enabled: true,
      effectiveLayer: "offering-shared",
      hasOwnOverride: false,
    });
    expect(afterReset.sharedEntry?.fields.maxOutputTokens.value).toBe(4096);
  });

  it("resolves 4-layer precedence without array concatenation, isolates account A from account B, and blocks offering writes on custom providers", async () => {
    const dir = await temporaryDirectory();
    const protection = cipher();
    const graph = await fixture(dir, protection, {
      http: { fetch: async () => Response.json({ data: [{ id: "qwen4-max" }] }) },
    });

    const accA = await createAliyunTokenPlanAccount(graph, "Account A", "acc-a");
    const accB = await createAliyunTokenPlanAccount(graph, "Account B", "acc-b");
    let snap: GraphModelSnapshot = await runModelCmd(graph, "catalogs/refresh", {
      accountId: accA.accountId,
    });
    snap = await runModelCmd(graph, "catalogs/refresh", {
      accountId: accB.accountId,
    });

    const saveLayer = async (
      accountId: string,
      scope: "account" | "offering",
      target: "shared" | { protocol: "openai-responses" },
      serverToolCalling: {
        enabled: boolean;
        tools: { name: string; protocols: ["openai-responses"] }[];
      } | null,
    ) => {
      snap = await runModelCmd(graph, "draft/save", {
        selection: { accountId, providerId: "alibaba", modelId: "qwen4-max" },
        expectedSettingsRevision: snap.settingsRevision,
        target,
        scope,
        modelType: "text-llm",
        changes: [],
        priceChanges: [],
        parameterChanges: [],
        serverToolCalling,
      });
    };

    // Set 4 distinct lists across all 4 layers (no cross-layer concatenation!).
    await saveLayer(accA.accountId, "offering", "shared", {
      enabled: true,
      tools: [{ name: "web_search", protocols: ["openai-responses"] }],
    });
    await saveLayer(
      accA.accountId,
      "offering",
      { protocol: "openai-responses" },
      {
        enabled: true,
        tools: [{ name: "web_search_image", protocols: ["openai-responses"] }],
      },
    );
    await saveLayer(accA.accountId, "account", "shared", {
      enabled: true,
      tools: [{ name: "image_search", protocols: ["openai-responses"] }],
    });
    await saveLayer(
      accA.accountId,
      "account",
      { protocol: "openai-responses" },
      {
        enabled: true,
        tools: [{ name: "code_interpreter", protocols: ["openai-responses"] }],
      },
    );

    const readResponses = async (accountId: string) =>
      (
        await graph.readModelDetail({
          providerId: "alibaba",
          offeringId: "aliyun-token-plan",
          accountId,
          scope: "account",
          modelId: "qwen4-max",
        })
      ).endpointEntries["openai-responses"]!.serverToolCalling!;

    // Layer 1: account-endpoint wins for A; B still sees offering-endpoint!
    expect((await readResponses(accA.accountId)).tools.map(t => t.name)).toEqual([
      "code_interpreter",
    ]);
    expect((await readResponses(accA.accountId)).effectiveLayer).toBe("account-endpoint");
    expect((await readResponses(accB.accountId)).tools.map(t => t.name)).toEqual([
      "web_search_image",
    ]);
    expect((await readResponses(accB.accountId)).effectiveLayer).toBe(
      "offering-endpoint",
    );

    // Reset account-endpoint -> falls back to account-shared ONLY.
    await saveLayer(accA.accountId, "account", { protocol: "openai-responses" }, null);
    expect((await readResponses(accA.accountId)).tools.map(t => t.name)).toEqual([
      "image_search",
    ]);
    expect((await readResponses(accA.accountId)).effectiveLayer).toBe("account-shared");

    // Reset account-shared -> falls back to offering-endpoint ONLY.
    await saveLayer(accA.accountId, "account", "shared", null);
    expect((await readResponses(accA.accountId)).tools.map(t => t.name)).toEqual([
      "web_search_image",
    ]);
    expect((await readResponses(accA.accountId)).effectiveLayer).toBe(
      "offering-endpoint",
    );

    // Reset offering-endpoint -> falls back to offering-shared ONLY.
    await saveLayer(accA.accountId, "offering", { protocol: "openai-responses" }, null);
    expect((await readResponses(accA.accountId)).tools.map(t => t.name)).toEqual([
      "web_search",
    ]);
    expect((await readResponses(accA.accountId)).effectiveLayer).toBe("offering-shared");

    // Reset offering-shared -> falls back to Qwen Token Plan preset default (5 tools) on openai-responses.
    await saveLayer(accA.accountId, "offering", "shared", null);
    expect(await readResponses(accA.accountId)).toMatchObject({
      enabled: true,
      effectiveLayer: "preset",
      source: { kind: "preset" },
    });
    expect((await readResponses(accA.accountId)).tools.map(t => t.name)).toEqual([
      "web_search",
      "web_search_image",
      "image_search",
      "web_extractor",
      "code_interpreter",
    ]);

    // Custom provider rejects offering scope writes and defaults to disabled (no presets).
    const { connection: customConn } = await relay(
      graph.command,
      "Custom Relay",
      "https://relay.invalid/v1",
      "custom-relay-op",
    );
    const rejected = await graph.command(prefix + "draft/save", {
      selection: {
        accountId: customConn.accountId,
        providerId: customConn.providerId,
        modelId: "qwen4-max",
      },
      expectedSettingsRevision: snap.settingsRevision,
      target: "shared",
      scope: "offering",
      changes: [],
      priceChanges: [],
      parameterChanges: [],
      serverToolCalling: {
        enabled: true,
        tools: [{ name: "my_tool", protocols: ["openai-responses"] }],
      },
    });
    expect(rejected.status).toBe(400);
  });

  it("previews per-protocol matching from shared config and unsaved drafts without calling upstream providers", async () => {
    const graph = await fixture(await temporaryDirectory(), cipher(), {
      http: { fetch: async () => Response.json({ data: [{ id: "qwen3.7-max" }] }) },
    });
    const conn = await createAliyunTokenPlanAccount(graph, "Qwen Preview", "qwen-prev");
    let snap: GraphModelSnapshot = await runModelCmd(graph, "catalogs/refresh", {
      accountId: conn.accountId,
    });
    graph.upstream.mockClear();

    // Save shared config with one Responses-only preset tool and one Messages-only manual tool.
    snap = await runModelCmd(graph, "draft/save", {
      selection: {
        accountId: conn.accountId,
        providerId: "alibaba",
        modelId: "qwen3.7-max",
      },
      expectedSettingsRevision: snap.settingsRevision,
      target: "shared",
      scope: "account",
      modelType: "text-llm",
      endpointSelection: {
        endpoints: ["openai-chat", "openai-responses", "anthropic-messages"],
      },
      changes: [],
      priceChanges: [],
      parameterChanges: [],
      serverToolCalling: {
        enabled: true,
        tools: [
          {
            name: "web_extractor",
            standardName: "web_extract",
            protocols: ["openai-responses"],
          },
          {
            name: "anthropic_search",
            protocols: ["anthropic-messages"],
          },
        ],
      },
    });

    const routeRev = (protocol: string) =>
      conn.routes.find(r => r.protocol === protocol)!.bindingRevision;

    const previewFor = (
      protocol: "openai-responses" | "anthropic-messages" | "openai-chat",
      draft?: Record<string, unknown>,
    ) =>
      runModelCmd<ModelRequestPreview>(graph, "request-preview", {
        selection: {
          accountId: conn.accountId,
          providerId: "alibaba",
          protocol,
          modelId: "qwen3.7-max",
        },
        expectedBindingRevision: routeRev(protocol),
        expectedSettingsRevision: snap.settingsRevision,
        operation: "chat",
        parameters: { effort: null, contextWindow: null, maxOutputTokens: null },
        ...(draft ? { draft } : {}),
      });

    const responsesPreview = await previewFor("openai-responses");
    expect(responsesPreview.serverTools).toMatchObject({
      enabled: true,
      protocol: "openai-responses",
      matched: [
        {
          name: "web_extractor",
          standardName: "web_extract",
          label: "网页抓取",
          source: "preset",
          activation: "declaration",
        },
      ],
      excluded: [
        expect.objectContaining({
          name: "anthropic_search",
          code: "protocol-mismatch",
        }),
      ],
    });
    // Upstream request body remains strictly separate from serverTools preview info.
    expect(responsesPreview.body).not.toHaveProperty("tools");

    const messagesPreview = await previewFor("anthropic-messages");
    expect(messagesPreview.serverTools?.matched.map(t => t.name)).toEqual([
      "anthropic_search",
    ]);
    expect(messagesPreview.serverTools?.excluded.map(t => t.name)).toEqual([
      "web_extractor",
    ]);

    const chatPreview = await previewFor("openai-chat");
    expect(chatPreview.serverTools?.matched).toEqual([]);
    expect(chatPreview.serverTools?.excluded.map(t => t.name)).toEqual([
      "web_extractor",
      "anthropic_search",
    ]);

    // Unsaved draft affects preview only and does NOT persist.
    const draftPreview = await previewFor("openai-responses", {
      instanceId: snap.stamp.instanceId,
      contextId: snap.backend.contextId,
      selection: {
        accountId: conn.accountId,
        providerId: "alibaba",
        modelId: "qwen3.7-max",
      },
      expectedSettingsRevision: snap.settingsRevision,
      target: "shared",
      scope: "account",
      changes: [],
      priceChanges: [],
      parameterChanges: [],
      serverToolCalling: {
        enabled: true,
        tools: [{ name: "code_interpreter", protocols: ["openai-responses"] }],
      },
    });
    expect(draftPreview.serverTools?.matched.map(t => t.name)).toEqual([
      "code_interpreter",
    ]);

    // Re-read confirms draft did not write to DB and zero upstream network calls occurred.
    const saved = await graph.readModelDetail({
      providerId: "alibaba",
      offeringId: "aliyun-token-plan",
      accountId: conn.accountId,
      scope: "account",
      modelId: "qwen3.7-max",
    });
    expect(saved.sharedEntry?.serverToolCalling?.tools.map(t => t.name)).toEqual([
      "web_extractor",
      "anthropic_search",
    ]);
    expect(graph.upstream).not.toHaveBeenCalled();
  });

  it("rejects forged protocol ranges and stale revisions atomically, keeps disabled endpoint rows visible, and stops matching on non-chat model types", async () => {
    const graph = await fixture(await temporaryDirectory(), cipher(), {
      http: { fetch: async () => Response.json({ data: [{ id: "qwen3.7-max" }] }) },
    });
    const conn = await createAliyunTokenPlanAccount(graph, "Qwen Guard", "qwen-guard");
    let snap: GraphModelSnapshot = await runModelCmd(graph, "catalogs/refresh", {
      accountId: conn.accountId,
    });

    // 1. Forged protocol range for known preset (web_search only allows openai-responses on aliyun-token-plan) -> entire save fails atomically.
    const forged = await graph.command(prefix + "draft/save", {
      selection: {
        accountId: conn.accountId,
        providerId: "alibaba",
        modelId: "qwen3.7-max",
      },
      expectedSettingsRevision: snap.settingsRevision,
      target: "shared",
      scope: "account",
      modelType: "text-llm",
      changes: [{ field: "maxOutputTokens", operation: "set", value: 2048 }],
      priceChanges: [],
      parameterChanges: [],
      serverToolCalling: {
        enabled: true,
        tools: [{ name: "web_search", protocols: ["openai-chat"] }],
      },
    });
    expect(forged.status).toBe(400);
    const forgedBody = await forged.json();
    expect(forgedBody.error.fields).toMatchObject([
      { path: "serverToolCalling.tools[0].protocols" },
    ]);

    // Verify maxOutputTokens was NOT saved either (atomic failure).
    let detail = await graph.readModelDetail({
      providerId: "alibaba",
      offeringId: "aliyun-token-plan",
      accountId: conn.accountId,
      scope: "account",
      modelId: "qwen3.7-max",
    });
    expect(detail.sharedEntry?.accountOverrides.facts.maxOutputTokens).toBeUndefined();

    // 2. Valid save, then stale revision fails atomically.
    const staleRevision = snap.settingsRevision;
    snap = await runModelCmd(graph, "draft/save", {
      selection: {
        accountId: conn.accountId,
        providerId: "alibaba",
        modelId: "qwen3.7-max",
      },
      expectedSettingsRevision: snap.settingsRevision,
      target: "shared",
      scope: "account",
      modelType: "text-llm",
      changes: [],
      priceChanges: [],
      parameterChanges: [],
      serverToolCalling: {
        enabled: true,
        tools: [{ name: "web_search", protocols: ["openai-responses"] }],
      },
    });

    const staleRes = await graph.command(prefix + "draft/save", {
      selection: {
        accountId: conn.accountId,
        providerId: "alibaba",
        modelId: "qwen3.7-max",
      },
      expectedSettingsRevision: staleRevision,
      target: "shared",
      scope: "account",
      changes: [],
      priceChanges: [],
      parameterChanges: [],
      serverToolCalling: {
        enabled: true,
        tools: [{ name: "code_interpreter", protocols: ["openai-responses"] }],
      },
    });
    expect(staleRes.status).toBe(409);

    // 3. Disabling openai-responses keeps the saved row visible with protocol-disabled reason.
    snap = await runModelCmd(graph, "endpoint-selection/save", {
      accountId: conn.accountId,
      providerId: "alibaba",
      modelId: "qwen3.7-max",
      scope: "account",
      expectedSettingsRevision: snap.settingsRevision,
      choice: { endpoints: ["openai-chat"] },
    });
    detail = await graph.readModelDetail({
      providerId: "alibaba",
      offeringId: "aliyun-token-plan",
      accountId: conn.accountId,
      scope: "account",
      modelId: "qwen3.7-max",
    });
    expect(detail.sharedEntry?.serverToolCalling?.tools).toContainEqual(
      expect.objectContaining({
        name: "web_search",
        matched: false,
        exclusionCode: "protocol-disabled",
      }),
    );

    // 4. Switching modelType away from text-llm preserves stored config but stops matching and rejects edits.
    snap = await runModelCmd(graph, "draft/save", {
      selection: {
        accountId: conn.accountId,
        providerId: "alibaba",
        modelId: "qwen3.7-max",
      },
      expectedSettingsRevision: snap.settingsRevision,
      target: "shared",
      scope: "account",
      modelType: "image",
      changes: [],
      priceChanges: [],
      parameterChanges: [],
    });
    detail = await graph.readModelDetail({
      providerId: "alibaba",
      offeringId: "aliyun-token-plan",
      accountId: conn.accountId,
      scope: "account",
      modelId: "qwen3.7-max",
    });
    expect(detail.modelType).toBe("image");
    expect(detail.sharedEntry?.serverToolCalling?.tools).toContainEqual(
      expect.objectContaining({
        name: "web_search",
        matched: false,
        exclusionCode: "non-chat-model",
      }),
    );

    const editOnImage = await graph.command(prefix + "draft/save", {
      selection: {
        accountId: conn.accountId,
        providerId: "alibaba",
        modelId: "qwen3.7-max",
      },
      expectedSettingsRevision: snap.settingsRevision,
      target: "shared",
      scope: "account",
      changes: [],
      priceChanges: [],
      parameterChanges: [],
      serverToolCalling: {
        enabled: true,
        tools: [{ name: "web_search", protocols: ["openai-responses"] }],
      },
    });
    expect(editOnImage.status).toBe(400);
  });

  it("handles DeepSeek model differences, GLM unverified vision tool without changing inputModalities/vision, and delisted/unavailable presets", async () => {
    let presetsMode: "ready" | "unavailable" | "delisted" = "ready";
    const bundled = bundledProviderPresets();
    const graph = await fixture(await temporaryDirectory(), cipher(), {
      http: {
        fetch: async () =>
          Response.json({
            data: [
              { id: "deepseek-v4-pro" },
              { id: "deepseek-flash" },
              { id: "glm-4.7" },
              { id: "qwen3.7-max" },
            ],
          }),
      },
      providerPresets: () => {
        if (presetsMode === "unavailable") {
          return {
            status: "unavailable",
            reason: "模拟供应商预置损坏",
            shardsByOffering: new Map(),
          };
        }
        if (presetsMode === "delisted" && bundled.status === "ready") {
          const reduced = new Map(bundled.shardsByOffering);
          reduced.delete("alibaba/aliyun-token-plan");
          return {
            status: "ready",
            revision: "2",
            shardsByOffering: reduced,
          };
        }
        return bundled;
      },
    });

    // DeepSeek: v4-pro matches, flash does not.
    const dsConn = await createDeepSeekAccount(graph, "DS", "ds-op");
    let snap: GraphModelSnapshot = await runModelCmd(graph, "catalogs/refresh", {
      accountId: dsConn.accountId,
    });
    for (const modelId of ["deepseek-v4-pro", "deepseek-flash"]) {
      snap = await runModelCmd(graph, "draft/save", {
        selection: { accountId: dsConn.accountId, providerId: "deepseek", modelId },
        expectedSettingsRevision: snap.settingsRevision,
        target: "shared",
        scope: "account",
        modelType: "text-llm",
        changes: [],
        priceChanges: [],
        parameterChanges: [],
        serverToolCalling: {
          enabled: true,
          tools: [{ name: "web_search", protocols: ["openai-responses"] }],
        },
      });
    }
    const dsProDetail = await graph.readModelDetail({
      providerId: "deepseek",
      offeringId: "deepseek-api-key",
      accountId: dsConn.accountId,
      scope: "account",
      modelId: "deepseek-v4-pro",
    });
    const dsFlashDetail = await graph.readModelDetail({
      providerId: "deepseek",
      offeringId: "deepseek-api-key",
      accountId: dsConn.accountId,
      scope: "account",
      modelId: "deepseek-flash",
    });
    expect(
      dsProDetail.endpointEntries["openai-responses"]?.serverToolCalling?.tools[0],
    ).toMatchObject({
      name: "web_search",
      matched: true,
      activation: "declaration",
    });
    expect(
      dsFlashDetail.endpointEntries["openai-responses"]?.serverToolCalling?.tools[0],
    ).toMatchObject({
      name: "web_search",
      matched: false,
      exclusionCode: "model-mismatch",
    });

    // GLM: image_analysis is pending-verification (never satisfied) and does NOT alter inputModalities or vision.
    const glmAccountId = await createGlmAccount(graph);
    snap = await runModelCmd(graph, "catalogs/refresh", {
      accountId: glmAccountId,
    });
    await runModelCmd(graph, "draft/save", {
      selection: {
        accountId: glmAccountId,
        providerId: "zai",
        modelId: "glm-4.7",
      },
      expectedSettingsRevision: snap.settingsRevision,
      target: "shared",
      scope: "account",
      modelType: "text-llm",
      changes: [{ field: "inputModalities", operation: "set", value: ["text"] }],
      priceChanges: [],
      parameterChanges: [],
      serverToolCalling: {
        enabled: true,
        tools: [{ name: "image_analysis", protocols: ["anthropic-messages"] }],
      },
    });
    const glmDetail = await graph.readModelDetail({
      providerId: "zai",
      offeringId: "bigmodel-coding-plan",
      accountId: glmAccountId,
      scope: "account",
      modelId: "glm-4.7",
    });
    expect(glmDetail.sharedEntry?.fields.inputModalities.value).toEqual(["text"]);
    expect(glmDetail.sharedEntry?.fields.vision.value).toBe("unsupported");
    expect(
      glmDetail.endpointEntries["anthropic-messages"]?.serverToolCalling?.tools[0],
    ).toMatchObject({
      name: "image_analysis",
      matched: false,
      exclusionCode: "pending-verification",
    });

    // Preset unavailable / delisted suspends preset rows without treating them as manual automatic tools.
    const qwenConn = await createAliyunTokenPlanAccount(graph, "Qwen", "qwen-op-delist");
    snap = await runModelCmd(graph, "catalogs/refresh", {
      accountId: qwenConn.accountId,
    });
    await runModelCmd(graph, "draft/save", {
      selection: {
        accountId: qwenConn.accountId,
        providerId: "alibaba",
        modelId: "qwen3.7-max",
      },
      expectedSettingsRevision: snap.settingsRevision,
      target: "shared",
      scope: "account",
      modelType: "text-llm",
      changes: [],
      priceChanges: [],
      parameterChanges: [],
      serverToolCalling: {
        enabled: true,
        tools: [
          { name: "web_search", protocols: ["openai-responses"] },
          { name: "custom_manual_tool", protocols: ["openai-responses"] },
        ],
      },
    });

    presetsMode = "unavailable";
    const unavailableDetail = await graph.readModelDetail({
      providerId: "alibaba",
      offeringId: "aliyun-token-plan",
      accountId: qwenConn.accountId,
      scope: "account",
      modelId: "qwen3.7-max",
    });
    expect(unavailableDetail.sharedEntry?.serverToolCalling?.presetsStatus).toBe(
      "unavailable",
    );
    expect(unavailableDetail.sharedEntry?.serverToolCalling?.tools).toMatchObject([
      {
        name: "web_search",
        source: "preset",
        matched: false,
        exclusionCode: "preset-unavailable",
      },
      {
        name: "custom_manual_tool",
        source: "manual",
        matched: true,
      },
    ]);

    presetsMode = "delisted";
    const delistedDetail = await graph.readModelDetail({
      providerId: "alibaba",
      offeringId: "aliyun-token-plan",
      accountId: qwenConn.accountId,
      scope: "account",
      modelId: "qwen3.7-max",
    });
    expect(delistedDetail.sharedEntry?.serverToolCalling?.tools).toMatchObject([
      {
        name: "web_search",
        source: "preset",
        matched: false,
        exclusionCode: "preset-removed",
      },
      {
        name: "custom_manual_tool",
        source: "manual",
        matched: true,
      },
    ]);
  });

  it("persists Qwen web_extractor -> web_extract mapping and clears it across reopen, matching local tool filtering rules", async () => {
    const dir = await temporaryDirectory();
    const protection = cipher();
    const fetchCatalog = async () => Response.json({ data: [{ id: "qwen3.7-max" }] });
    const first = await fixture(dir, protection, { http: { fetch: fetchCatalog } });
    const conn = await createAliyunTokenPlanAccount(first, "Qwen Map", "qwen-map");
    let snap: GraphModelSnapshot = await runModelCmd(first, "catalogs/refresh", {
      accountId: conn.accountId,
    });

    // Save web_extractor mapped to web_extract.
    snap = await runModelCmd(first, "draft/save", {
      selection: {
        accountId: conn.accountId,
        providerId: "alibaba",
        modelId: "qwen3.7-max",
      },
      expectedSettingsRevision: snap.settingsRevision,
      target: "shared",
      scope: "account",
      modelType: "text-llm",
      changes: [],
      priceChanges: [],
      parameterChanges: [],
      serverToolCalling: {
        enabled: true,
        tools: [
          {
            name: "web_extractor",
            standardName: "web_extract",
            protocols: ["openai-responses"],
          },
        ],
      },
    });

    const localTools = [
      { name: "web_extractor", id: "local-1" },
      { name: "web_extract", id: "local-2" },
      { name: "web_crawl", id: "local-3" },
    ];

    const detail1 = await first.readModelDetail({
      providerId: "alibaba",
      offeringId: "aliyun-token-plan",
      accountId: conn.accountId,
      scope: "account",
      modelId: "qwen3.7-max",
    });
    const active1 = detail1.endpointEntries[
      "openai-responses"
    ]!.serverToolCalling!.tools.filter(t => t.matched);
    const filtered1 = filterLocalToolsByServerTools(active1, localTools);
    // Both native-name match and standardName match are excluded; native declaration keeps web_extractor.
    expect(filtered1.kept.map(t => t.name)).toEqual(["web_crawl"]);
    expect(
      filtered1.excluded.map(e => ({ localName: e.localName, matchedBy: e.matchedBy })),
    ).toEqual([
      { localName: "web_extractor", matchedBy: "native-name" },
      { localName: "web_extract", matchedBy: "standard-name" },
    ]);
    expect(filtered1.effectiveServerTools).toEqual([
      { name: "web_extractor", standardName: "web_extract" },
    ]);

    // Clear standardName mapping and reopen DB: preset MUST NOT backfill cleared mapping; only native name is filtered.
    await runModelCmd<GraphModelSnapshot>(first, "draft/save", {
      selection: {
        accountId: conn.accountId,
        providerId: "alibaba",
        modelId: "qwen3.7-max",
      },
      expectedSettingsRevision: snap.settingsRevision,
      target: "shared",
      scope: "account",
      changes: [],
      priceChanges: [],
      parameterChanges: [],
      serverToolCalling: {
        enabled: true,
        tools: [{ name: "web_extractor", protocols: ["openai-responses"] }],
      },
    });

    const reopened = await fixture(dir, protection, { http: { fetch: fetchCatalog } });
    const detail2 = await reopened.readModelDetail({
      providerId: "alibaba",
      offeringId: "aliyun-token-plan",
      accountId: conn.accountId,
      scope: "account",
      modelId: "qwen3.7-max",
    });
    const active2 = detail2.endpointEntries[
      "openai-responses"
    ]!.serverToolCalling!.tools.filter(t => t.matched);
    expect(active2[0]?.standardName).toBeUndefined();
    const filtered2 = filterLocalToolsByServerTools(active2, localTools);
    expect(filtered2.kept.map(t => t.name)).toEqual(["web_extract", "web_crawl"]);
    expect(filtered2.excluded).toHaveLength(1);
    expect(filtered2.excluded[0]).toMatchObject({
      localName: "web_extractor",
      matchedBy: "native-name",
    });
  });

  it("removes a local tool only once when multiple server tools map to the same standardName, and preserves order on empty/case-mismatch/no-hit", () => {
    const localTools = [
      { name: "web_search", standardName: "web_search" },
      { name: "web_extract", standardName: "web_extract" },
      { name: "Web_Extract" },
      { name: "web_crawl", standardName: "web_crawl" },
    ];

    // Multiple server tools mapping to web_extract -> local web_extract removed once, both native names preserved.
    const multi = filterLocalToolsByServerTools(
      [
        { name: "web_extractor", standardName: "web_extract" },
        { name: "page_reader", standardName: "web_extract" },
      ],
      localTools,
    );
    expect(multi.kept.map(t => t.name)).toEqual([
      "web_search",
      "Web_Extract",
      "web_crawl",
    ]);
    expect(multi.excluded).toHaveLength(1);
    expect(multi.excluded[0]).toMatchObject({
      localName: "web_extract",
      matchedBy: "standard-name",
      matchedStandardName: "web_extract",
      serverToolNames: ["web_extractor", "page_reader"],
    });
    expect(multi.effectiveServerTools.map(t => t.name)).toEqual([
      "web_extractor",
      "page_reader",
    ]);

    // Empty server tool set keeps list and order untouched.
    const empty = filterLocalToolsByServerTools([], localTools);
    expect(empty.kept).toEqual(localTools);
    expect(empty.excluded).toEqual([]);

    // Case mismatch keeps list and order untouched.
    const wrongCase = filterLocalToolsByServerTools(
      [{ name: "WEB_SEARCH" }, { name: "WEB_EXTRACT" }],
      localTools,
    );
    expect(wrongCase.kept).toEqual(localTools);
    expect(wrongCase.excluded).toEqual([]);
  });

  it("keeps existing Chat prepare prompt/body untouched and preserves serverToolCalling across catalog refresh, preset change, and model pack import/rollback", async () => {
    const graph = await fixture(await temporaryDirectory(), cipher(), {
      http: {
        fetch: async () =>
          Response.json({ data: [{ id: "qwen3.7-max", context_window: 1000000 }] }),
      },
    });
    const conn = await createAliyunTokenPlanAccount(graph, "Qwen Stable", "qwen-stable");
    let snap: GraphModelSnapshot = await runModelCmd(graph, "catalogs/refresh", {
      accountId: conn.accountId,
    });
    await runModelCmd(graph, "draft/save", {
      selection: {
        accountId: conn.accountId,
        providerId: "alibaba",
        modelId: "qwen3.7-max",
      },
      expectedSettingsRevision: snap.settingsRevision,
      target: "shared",
      scope: "account",
      modelType: "text-llm",
      changes: [],
      priceChanges: [],
      parameterChanges: [],
      serverToolCalling: {
        enabled: true,
        tools: [
          {
            name: "web_extractor",
            standardName: "web_extract",
            protocols: ["openai-responses"],
          },
        ],
      },
    });

    // 1. Refresh catalog -> selection untouched.
    snap = await runModelCmd(graph, "catalogs/refresh", {
      accountId: conn.accountId,
    });
    // 2. Change reference model preset -> selection untouched.
    snap = await runModelCmd(graph, "draft/save", {
      selection: {
        accountId: conn.accountId,
        providerId: "alibaba",
        modelId: "qwen3.7-max",
      },
      expectedSettingsRevision: snap.settingsRevision,
      target: "shared",
      scope: "account",
      presetKey: null,
      changes: [],
      priceChanges: [],
      parameterChanges: [],
    });

    const after = await graph.readModelDetail({
      providerId: "alibaba",
      offeringId: "aliyun-token-plan",
      accountId: conn.accountId,
      scope: "account",
      modelId: "qwen3.7-max",
    });
    expect(after.sharedEntry?.serverToolCalling?.enabled).toBe(true);
    expect(after.sharedEntry?.serverToolCalling?.tools[0]).toMatchObject({
      name: "web_extractor",
      standardName: "web_extract",
    });

    // 3. Model pack import & rollback keep provider presets and serverToolCalling completely untouched.
    const modelPack = readModelPackDirectory(
      new URL("../../resources/presets/model/", import.meta.url),
    );
    const importedSnap = await runModelCmd<GraphModelSnapshot>(graph, "packs/change", {
      expectedSettingsRevision: snap.settingsRevision,
      action: "import",
      pack: { ...modelPack, revision: "stage1-pack-import-test" },
    });
    expect(importedSnap.pack.active).toBe("stage1-pack-import-test");
    snap = importedSnap;

    const expectedPresetRev =
      bundledProviderPresets().status === "ready"
        ? (bundledProviderPresets() as { status: "ready"; revision: string }).revision
        : "";
    const afterImport = await graph.readModelDetail({
      providerId: "alibaba",
      offeringId: "aliyun-token-plan",
      accountId: conn.accountId,
      scope: "account",
      modelId: "qwen3.7-max",
    });
    expect(afterImport.sharedEntry?.serverToolCalling?.presetsRevision).toBe(
      expectedPresetRev,
    );
    expect(afterImport.sharedEntry?.serverToolCalling?.tools[0]).toMatchObject({
      name: "web_extractor",
      standardName: "web_extract",
    });

    const rolledBackSnap = await runModelCmd<GraphModelSnapshot>(graph, "packs/change", {
      expectedSettingsRevision: snap.settingsRevision,
      action: "rollback",
    });
    expect(rolledBackSnap.pack.active).toBe(modelPack.revision);
    snap = rolledBackSnap;

    const afterRollback = await graph.readModelDetail({
      providerId: "alibaba",
      offeringId: "aliyun-token-plan",
      accountId: conn.accountId,
      scope: "account",
      modelId: "qwen3.7-max",
    });
    expect(afterRollback.sharedEntry?.serverToolCalling?.presetsRevision).toBe(
      expectedPresetRev,
    );
    expect(
      afterRollback.sharedEntry?.serverToolCalling?.presets
        .filter(p => p.verificationStatus === "verified")
        .map(p => p.name),
    ).toEqual(["web_search", "web_extractor", "code_interpreter"]);

    // 4. Only the extractor was saved, so Chat cannot declare it without search.
    const responsesRoute = conn.routes.find(r => r.protocol === "openai-responses")!;
    const chatRes = await graph.command("/api/v1/graph-agent/chat/prepare", {
      selection: {
        accountId: conn.accountId,
        providerId: "alibaba",
        protocol: "openai-responses",
        modelId: "qwen3.7-max",
      },
      expectedBindingRevision: responsesRoute.bindingRevision,
      expectedSettingsRevision: snap.settingsRevision,
      previewOnly: true,
    });
    const chatBody = await chatRes.json();
    expect(chatBody.ok, JSON.stringify(chatBody.error)).toBe(true);
    expect(chatBody.value.body).not.toHaveProperty("tools");
    expect(chatBody.value.serverTools.matched).toEqual([]);
    expect(chatBody.value.serverTools.excluded).toMatchObject([
      { name: "web_extractor", code: "adapter-unavailable" },
    ]);
    expect(chatBody.value.systemPrompt).not.toContain("web_extractor");
  });

  it("resolves Alibaba API account region from route host to apply region-specific matrix rules", async () => {
    const graph = await fixture(await temporaryDirectory(), cipher(), {
      http: {
        fetch: async () =>
          Response.json({
            data: [{ id: "qwen4-max" }, { id: "glm-5.2" }],
          }),
      },
    });

    const createApiAccount = async (regionHost: string, opId: string) => {
      const res = await graph.command("/api/v1/accounts/connections/create", {
        providerId: "alibaba",
        offeringId: "aliyun-api-key",
        operationId: opId,
        displayName: `Qwen ${regionHost}`,
        apiKey: fictionalSecret,
        routes: [
          {
            protocol: "openai-chat",
            baseUrl: `https://${regionHost}/compatible-mode/v1`,
          },
          {
            protocol: "openai-responses",
            baseUrl: `https://${regionHost}/compatible-mode/v1`,
          },
          {
            protocol: "anthropic-messages",
            baseUrl: `https://${regionHost}/apps/anthropic/v1`,
            protocolVersion: "2023-06-01",
          },
        ],
      });
      const body = await res.json();
      expect(body.ok, JSON.stringify(body.error)).toBe(true);
      return body.value as PublicConnection;
    };

    const bj = await createApiAccount("cn-beijing.maas.qianwenaiapi.com", "api-bj");
    const sg = await createApiAccount("ap-southeast-1.maas.qianwenaiapi.com", "api-sg");
    const us = await createApiAccount("us-east-1.maas.qianwenaiapi.com", "api-us");

    for (const acc of [bj, sg, us]) {
      const refreshed = await runModelCmd<GraphModelSnapshot>(graph, "catalogs/refresh", {
        accountId: acc.accountId,
      });
      await runModelCmd<GraphModelSnapshot>(graph, "draft/save", {
        selection: {
          accountId: acc.accountId,
          providerId: "alibaba",
          modelId: "glm-5.2",
        },
        expectedSettingsRevision: refreshed.settingsRevision,
        target: "shared",
        scope: "account",
        modelType: "text-llm",
        changes: [],
        priceChanges: [],
        parameterChanges: [],
      });
    }

    // qwen4-max on Chat Completions: enabled in Beijing, disabled in Singapore!
    const bjQwenChat = (
      await graph.readModelDetail({
        providerId: "alibaba",
        offeringId: "aliyun-api-key",
        accountId: bj.accountId,
        scope: "account",
        modelId: "qwen4-max",
      })
    ).endpointEntries["openai-chat"]!.serverToolCalling!;
    expect(bjQwenChat.enabled).toBe(true);
    expect(bjQwenChat.tools.map(t => t.name)).toEqual(["web_search"]);

    const sgQwenChat = (
      await graph.readModelDetail({
        providerId: "alibaba",
        offeringId: "aliyun-api-key",
        accountId: sg.accountId,
        scope: "account",
        modelId: "qwen4-max",
      })
    ).endpointEntries["openai-chat"]!.serverToolCalling!;
    expect(sgQwenChat.enabled).toBe(false);
    expect(sgQwenChat.tools).toEqual([]);

    // glm-5.2 on Responses: enabled in Beijing (web_search + web_extractor), disabled in US (us-east-1)!
    const bjGlmResp = (
      await graph.readModelDetail({
        providerId: "alibaba",
        offeringId: "aliyun-api-key",
        accountId: bj.accountId,
        scope: "account",
        modelId: "glm-5.2",
      })
    ).endpointEntries["openai-responses"]!.serverToolCalling!;
    expect(bjGlmResp.enabled).toBe(true);
    expect(bjGlmResp.tools.map(t => t.name)).toEqual(["web_search", "web_extractor"]);

    const usGlmResp = (
      await graph.readModelDetail({
        providerId: "alibaba",
        offeringId: "aliyun-api-key",
        accountId: us.accountId,
        scope: "account",
        modelId: "glm-5.2",
      })
    ).endpointEntries["openai-responses"]!.serverToolCalling!;
    expect(usGlmResp.enabled).toBe(false);
    expect(usGlmResp.tools).toEqual([]);
  });
});
