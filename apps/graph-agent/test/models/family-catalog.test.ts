import { describe, expect, it, vi } from "vitest";
import { endpointRelativePath } from "@astra-conductor/contract/common";
import type { GraphServicesOptions } from "../../src/server/services.js";
import {
  type EndpointProtocol,
  type GraphModelSnapshot,
  type PublicConnection,
} from "@astra-conductor/contract/graph-agent";

import {
  fictionalSecret,
  temporaryDirectory,
  cipher,
  fixture,
} from "../helpers/graph-server.js";

describe("family catalog bindings", () => {
  it("shares a New API discovery across Chat and Responses and projects endpoint-specific evidence", async () => {
    const base = "https://family.example/tenant";
    let release!: () => void;
    const pending = new Promise<void>(resolve => {
      release = resolve;
    });
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      if (String(url) === base + "/api/pricing")
        return Response.json({ success: true, data: [] });
      expect(String(url)).toBe(base + "/v1/models?region=test");
      expect(new Headers(init?.headers).get("x-tenant")).toBe("one");
      expect(new Headers(init?.headers).get("x-api-key")).toBe(fictionalSecret);
      await pending;
      return Response.json({
        data: [
          { id: "a", supported_endpoint_types: ["openai"] },
          { id: "b", supported_endpoint_types: ["openai-response"] },
        ],
      });
    });
    const graph = await fixture(await temporaryDirectory(), cipher(), {
      http: { fetch: fetcher },
    });
    const draft = {
      name: "Relay",
      icon: null,
      templateKind: "new-api",
      familyPolicies: {
        openai: {
          authentication: "x-api-key",
          headers: { "X-Tenant": "one" },
          query: { region: "test" },
        },
      },
      offerings: [
        {
          name: "One",
          offeringId: "one",
          siteBaseUrl: base,
          routes: ["openai-chat", "openai-responses", "anthropic-messages"].map(
            protocol => ({
              protocol,
              baseUrl: base + "/v1",
            }),
          ),
        },
      ],
    };
    const root = "/api/v1/graph-agent/custom-providers/";
    const provider = (
      await (
        await graph.command(root + "create", { ...draft, operationId: "family-test" })
      ).json()
    ).value;
    const connection: PublicConnection = (
      await (
        await graph.command("/api/v1/accounts/connections/create", {
          operationId: "family-key",
          displayName: "Family",
          apiKey: fictionalSecret,
          offeringId: "one",
          providerId: provider.providerId,
        })
      ).json()
    ).value;
    const [chat, responses, anthropic] = connection.routes;
    expect(chat.familyBindingRevision).toBeTruthy();
    expect(responses.familyBindingRevision).toBe(chat.familyBindingRevision);
    expect(anthropic.familyBindingRevision).not.toBe(chat.familyBindingRevision);
    const refresh = (route: typeof chat) =>
      graph.command("/api/v1/graph-agent/models/catalogs/refresh", {
        accountId: connection.accountId,
        protocol: route.protocol,
        expectedBindingRevision: route.bindingRevision,
      });
    const first = refresh(chat);
    let second!: Promise<GraphModelSnapshot>;
    try {
      await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
      second = graph.services.models.refreshCatalog({
        accountId: connection.accountId,
        protocolFamily: "openai",
        expectedFamilyBindingRevision: responses.familyBindingRevision!,
        contextId: connection.contextId,
        instanceId: connection.instanceId,
      });
      expect(
        graph.services.models
          .getSnapshot()
          .accountCatalogs.find(c => c.accountId === connection.accountId)?.refreshing,
      ).toBe(true);
    } finally {
      release();
    }
    const [one] = await Promise.all([first, second]);
    expect(one.status).toBe(200);
    const listProtocol = (protocol: EndpointProtocol) =>
      graph.listModels({
        providerId: provider.providerId,
        offeringId: "one",
        accountId: connection.accountId,
        scope: "account",
        protocol,
      });
    expect((await listProtocol("openai-chat")).items.map(e => e.modelId)).toEqual(["a"]);
    expect((await listProtocol("openai-responses")).items.map(e => e.modelId)).toEqual([
      "b",
    ]);
    expect(fetcher).toHaveBeenCalledTimes(2);
    const foreign = await graph.command("/api/v1/graph-agent/models/catalogs/refresh", {
      accountId: connection.accountId,
      protocolFamily: "anthropic",
      expectedFamilyBindingRevision: responses.familyBindingRevision,
    });
    expect(foreign.status).not.toBe(200);
    expect(fetcher).toHaveBeenCalledTimes(2);
    const edit = await graph.command(root + "edit", {
      ...draft,
      familyPolicies: { openai: { catalog: "none" } },
      providerId: provider.providerId,
      expectedRevision: provider.revision,
    });
    expect(edit.status).toBe(200);
    expect((await refresh(chat)).status).not.toBe(200);
    const updatedSummary = graph.services.models
      .getSnapshot()
      .accountCatalogs.find(c => c.accountId === connection.accountId)!;
    expect(updatedSummary.sources.some(s => s.source === "openai")).toBe(false);
    expect((await listProtocol("openai-responses")).items).toEqual([]);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it("resolves a sole specialist route before persisting a manual model; a language model requires a route", async () => {
    const dir = await temporaryDirectory(),
      key = cipher(),
      graph = await fixture(dir, key);
    const root = "/api/v1/graph-agent/models/";
    const provider = (
      await (
        await graph.command("/api/v1/graph-agent/custom-providers/create", {
          name: "Video",
          icon: null,
          offerings: [
            {
              offeringId: "one",
              name: "Video",
              routes: [
                { protocolFamily: "grok-video", baseUrl: "https://video.example/v1" },
              ],
            },
          ],
          operationId: "video-family",
        })
      ).json()
    ).value;
    const c: PublicConnection = (
      await (
        await graph.command("/api/v1/accounts/connections/create", {
          providerId: provider.providerId,
          offeringId: "one",
          apiKey: fictionalSecret,
          operationId: "video-key",
          displayName: "Example",
        })
      ).json()
    ).value;
    const edit = (family: string, explicitNull: boolean) =>
      graph.command(root + "entries/edit", {
        selection: {
          providerId: provider.providerId,
          accountId: c.accountId,
          modelId: "movie",
          protocolFamily: family,
          ...(explicitNull && { protocol: null }),
        },
        expectedBindingRevision: c.routes[0].bindingRevision,
        expectedSettingsRevision: graph.services.models.getSnapshot().settingsRevision,
        change: { operation: "upsert", displayName: "Movie" },
      });
    expect((await edit("anthropic", false)).status).not.toBe(200);
    for (const explicitNull of [false, true])
      expect((await edit("grok-video", explicitNull)).status).toBe(200);
    await graph.services.stop();
    const reopened = await fixture(dir, key);
    const movieDetail = await reopened.readModelDetail({
      providerId: provider.providerId,
      offeringId: "one",
      accountId: c.accountId,
      scope: "account",
      modelId: "movie",
    });
    expect(
      movieDetail.endpointEntries["grok-video-generations"]?.selection.protocol,
    ).toBe("grok-video-generations");
    expect(graph.upstream).not.toHaveBeenCalled();
  });
  it("binds decision models to the built-in Jev Decision endpoint through a specialist route", async () => {
    const graph = await fixture(await temporaryDirectory(), cipher());
    const root = "/api/v1/graph-agent/models/";
    const provider = (
      await (
        await graph.command("/api/v1/graph-agent/custom-providers/create", {
          name: "Decision",
          icon: null,
          offerings: [
            {
              offeringId: "one",
              name: "Decision",
              routes: [{ protocolFamily: "jev", baseUrl: "https://decision.example/v1" }],
            },
          ],
          operationId: "decision-family",
        })
      ).json()
    ).value;
    const c: PublicConnection = (
      await (
        await graph.command("/api/v1/accounts/connections/create", {
          providerId: provider.providerId,
          offeringId: "one",
          apiKey: fictionalSecret,
          operationId: "decision-key",
          displayName: "Example",
        })
      ).json()
    ).value;
    const [route] = c.routes;
    expect(route).toMatchObject({
      protocol: "jev-decision",
      protocolFamily: "jev",
      baseUrl: "https://decision.example/v1",
    });
    const snapshot = () => graph.services.models.getSnapshot();
    const decisionAccount = () =>
      snapshot().accountCatalogs.find(acc => acc.accountId === c.accountId)!;
    const decisionList = () =>
      graph.listModels({
        providerId: provider.providerId,
        offeringId: "one",
        accountId: c.accountId,
        scope: "account",
      });
    const decisionDetail = () =>
      graph.readModelDetail({
        providerId: provider.providerId,
        offeringId: "one",
        accountId: c.accountId,
        scope: "account",
        modelId: "ticket-router",
      });
    // 专用族没有模型列表：只给出协议族即可连接，模型靠手工登记。
    expect(decisionAccount()).toMatchObject({
      discoveryMode: "manual-only",
      families: ["jev"],
      catalog: { state: "unavailable" },
      refresh: { state: "disabled" },
    });
    expect((await decisionList()).items).toEqual([]);

    const register = (change: Record<string, unknown>) =>
      graph.command(root + "entries/edit", {
        selection: {
          providerId: provider.providerId,
          accountId: c.accountId,
          modelId: "ticket-router",
          protocolFamily: "jev",
        },
        expectedBindingRevision: route.bindingRevision,
        expectedSettingsRevision: snapshot().settingsRevision,
        change: { operation: "upsert", displayName: "Ticket Router", ...change },
      });
    // 端点决定类型：登记时不填类型，也按决策模型保存。
    expect((await register({})).status).toBe(200);
    expect((await decisionDetail()).endpointEntries["jev-decision"]).toMatchObject({
      selection: { protocol: "jev-decision", modelId: "ticket-router" },
      presence: "manual",
      modelTypes: ["decision"],
      typeSource: "user",
      ioProfile: "decision",
      ioProfiles: [
        {
          kind: "decision",
          requiredInputs: ["text", "choice"],
          optionalInputs: [],
          outputs: ["choice"],
        },
      ],
      // 决策执行器尚未就绪：该端点目前只能编辑资料。
      actions: {
        select: { state: "disabled", reason: "该协议当前仅支持编辑参数，不能试聊" },
      },
    });
    expect(decisionAccount().endpoints).toMatchObject([
      { protocol: "jev-decision", modelType: "decision", operation: "decision" },
    ]);
    expect((await decisionList()).items).toMatchObject([
      {
        modelId: "ticket-router",
        presence: "manual",
        modelType: "decision",
        effectiveProtocols: ["jev-decision"],
      },
    ]);
    // 类型与端点不符时不落盘。
    const rejected = await register({
      modelType: "text-llm",
      modelOperation: "chat",
      ioProfile: "text",
    });
    expect(rejected.status).not.toBe(200);
    expect((await decisionDetail()).endpointEntries["jev-decision"]?.modelTypes).toEqual([
      "decision",
    ]);
    // 多模态按型号声明：协议请求体允许附带图片，型号登记图片输入后列为可选输入。
    const multimodal = await graph.command(root + "overrides/edit", {
      selection: {
        providerId: provider.providerId,
        accountId: c.accountId,
        modelId: "ticket-router",
        protocolFamily: "jev",
      },
      expectedBindingRevision: route.bindingRevision,
      expectedSettingsRevision: snapshot().settingsRevision,
      changes: [
        {
          field: "inputModalities",
          operation: "set",
          value: ["text", "choice", "image"],
        },
      ],
      priceChanges: [],
    });
    expect(multimodal.status, await multimodal.clone().text()).toBe(200);
    expect((await decisionDetail()).endpointEntries["jev-decision"]?.ioProfiles).toEqual([
      {
        kind: "decision",
        requiredInputs: ["text", "choice"],
        optionalInputs: ["image"],
        outputs: ["choice"],
      },
    ]);
    expect(graph.upstream).not.toHaveBeenCalled();
  });
  it("serves Jev-compatible decision sites from one protocol through a per-connection path suffix and credential header", async () => {
    const graph = await fixture(await temporaryDirectory(), cipher());
    const root = "/api/v1/graph-agent/custom-providers/";
    const baseUrl = "https://decision.example/api/alpha";
    const draft = (
      relativePath: string,
      authentication: "bearer" | "x-goog-api-key",
    ) => ({
      name: "Decision",
      icon: null,
      familyPolicies: { jev: { authentication } },
      offerings: [
        {
          offeringId: "one",
          name: "Decision",
          // 请求体与响应在各站点一致；根地址带各自的版本前缀，资源名由路径后缀给出。
          routes: [{ protocolFamily: "jev", baseUrl, relativePath }],
        },
      ],
    });
    const provider = (
      await (
        await graph.command(root + "create", {
          ...draft("decisions", "x-goog-api-key"),
          operationId: "jev-variants",
        })
      ).json()
    ).value;
    const created = await graph.command("/api/v1/accounts/connections/create", {
      providerId: provider.providerId,
      offeringId: "one",
      apiKey: fictionalSecret,
      operationId: "jev-variant-key",
      displayName: "Example",
    });
    expect(created.status).toBe(200);
    const createdBody = await created.json();
    expect(JSON.stringify(createdBody)).not.toContain(fictionalSecret);
    const connection = createdBody.value as PublicConnection;
    const [route] = connection.routes;
    expect(route).toMatchObject({
      protocol: "jev-decision",
      baseUrl,
      relativePath: "decisions",
      familyPolicy: { authentication: "x-goog-api-key" },
    });
    expect(endpointRelativePath(route)).toBe("decisions");

    const edit = async (value: ReturnType<typeof draft>) => {
      const current = (await graph.services.customProviders.list()).find(
        item => item.providerId === provider.providerId,
      )!;
      const response = await graph.command(root + "edit", {
        ...value,
        providerId: provider.providerId,
        expectedRevision: current.revision,
      });
      expect(response.status, await response.clone().text()).toBe(200);
      const updated = await graph.services.providers.getConnection(connection.accountId);
      expect(JSON.stringify(updated)).not.toContain(fictionalSecret);
      return updated.routes[0]!;
    };
    // 只改路径后缀：明细端点换修订；族地址未变，族修订保留。
    const relocated = await edit(draft("answers", "x-goog-api-key"));
    expect(relocated).toMatchObject({
      relativePath: "answers",
      familyBindingRevision: route.familyBindingRevision,
    });
    expect(relocated.bindingRevision).not.toBe(route.bindingRevision);
    // 只改认证：认证绑定属于族级，族修订与明细修订一起失效。
    const reauthenticated = await edit(draft("answers", "bearer"));
    expect(reauthenticated.familyBindingRevision).not.toBe(route.familyBindingRevision);
    expect(reauthenticated.bindingRevision).not.toBe(relocated.bindingRevision);

    const register = (expectedBindingRevision: string) =>
      graph.command("/api/v1/graph-agent/models/entries/edit", {
        selection: {
          providerId: provider.providerId,
          accountId: connection.accountId,
          modelId: "ticket-router",
          protocolFamily: "jev",
        },
        expectedBindingRevision,
        expectedSettingsRevision: graph.services.models.getSnapshot().settingsRevision,
        change: { operation: "upsert", displayName: "Ticket Router" },
      });
    expect((await register(reauthenticated.bindingRevision)).status).toBe(200);
    const restored = await edit(draft("decisions", "bearer"));
    expect(restored.bindingRevision).not.toBe(reauthenticated.bindingRevision);
    // 换过路径后缀的端点是新绑定：按旧修订写入被拒绝，按新修订写入照常。
    expect((await register(reauthenticated.bindingRevision)).status).not.toBe(200);
    expect((await register(restored.bindingRevision)).status).toBe(200);

    // 路径后缀进入公开配置：与根地址一样不能夹带 API Key，核验发生在带凭据绑定时。
    const current = (await graph.services.customProviders.list()).find(
      item => item.providerId === provider.providerId,
    )!;
    expect(
      (
        await graph.command(root + "edit", {
          ...draft(fictionalSecret, "bearer"),
          providerId: provider.providerId,
          expectedRevision: current.revision,
        })
      ).status,
    ).toBe(200);
    const leaked = await graph.command("/api/v1/accounts/connections/create", {
      providerId: provider.providerId,
      offeringId: "one",
      apiKey: fictionalSecret,
      operationId: "jev-leaking-key",
      displayName: "Leaking",
    });
    expect(leaked.status).not.toBe(200);
    expect(JSON.stringify(await leaked.json())).not.toContain(fictionalSecret);
    expect(graph.upstream).not.toHaveBeenCalled();
  });
});

describe("Batch 2 protocol-family catalog decoupling and Gemini provider", () => {
  it("discovers models for a non-chat-only OpenAI family and shares one FamilyCatalogView across multiple endpoints", async () => {
    const directory = await temporaryDirectory(),
      protection = cipher();
    let modelCalls = 0;
    const http: GraphServicesOptions["http"] = {
      async fetch(url) {
        modelCalls++;
        expect(String(url)).toMatch(/\/v1\/models$/);
        return Response.json({
          object: "list",
          data: [{ id: "gpt-4o" }, { id: "gpt-image-1" }],
        });
      },
    };
    const graph = await fixture(directory, protection, { http });

    // 1. Non-chat-only custom provider (openai-images-generations only)
    const imageOnly = (
      await (
        await graph.command("/api/v1/graph-agent/custom-providers/create", {
          operationId: "image-only-provider",
          name: "Image Relay",
          icon: null,
          templateKind: "generic",
          offerings: [
            {
              name: "Images",
              offeringId: "images",
              routes: [
                {
                  protocol: "openai-images-generations",
                  baseUrl: "https://img.example/v1",
                },
              ],
            },
          ],
        })
      ).json()
    ).value;
    const imageConn: PublicConnection = (
      await (
        await graph.command("/api/v1/accounts/connections/create", {
          providerId: imageOnly.providerId,
          offeringId: "images",
          displayName: "Img Key",
          operationId: "img-key-1",
          apiKey: fictionalSecret,
        })
      ).json()
    ).value;

    const imgRefresh = await graph.command(
      "/api/v1/graph-agent/models/catalogs/refresh",
      {
        accountId: imageConn.accountId,
        protocolFamily: "openai",
        expectedFamilyBindingRevision: imageConn.routes[0].familyBindingRevision,
      },
    );
    expect(imgRefresh.status).toBe(200);
    const imgSnap = (await imgRefresh.json()).value as GraphModelSnapshot;
    const imgAccount = imgSnap.accountCatalogs.find(
      f => f.accountId === imageConn.accountId,
    );
    expect(imgAccount).toBeDefined();
    expect(imgAccount!.families).toEqual(["openai"]);
    expect(imgAccount!.refresh.state).toBe("enabled");
    const imgList = await graph.listModels({
      providerId: imageOnly.providerId,
      offeringId: "images",
      accountId: imageConn.accountId,
      scope: "account",
    });
    expect(imgList.items.map(m => m.modelId)).toEqual(["gpt-4o", "gpt-image-1"]);

    // 2. Multi-endpoint OpenAI family shares 1 AccountCatalogSummary across chat + responses + images
    const multi = (
      await (
        await graph.command("/api/v1/graph-agent/custom-providers/create", {
          operationId: "multi-openai-provider",
          name: "Multi OpenAI",
          icon: null,
          templateKind: "generic",
          offerings: [
            {
              name: "Unified",
              offeringId: "unified",
              routes: [
                { protocol: "openai-chat", baseUrl: "https://multi.example/v1" },
                { protocol: "openai-responses", baseUrl: "https://multi.example/v1" },
                {
                  protocol: "openai-images-generations",
                  baseUrl: "https://multi.example/v1",
                },
              ],
            },
          ],
        })
      ).json()
    ).value;
    const multiConn: PublicConnection = (
      await (
        await graph.command("/api/v1/accounts/connections/create", {
          providerId: multi.providerId,
          offeringId: "unified",
          displayName: "Multi Key",
          operationId: "multi-key-1",
          apiKey: fictionalSecret,
        })
      ).json()
    ).value;

    modelCalls = 0;
    const multiRefresh = await graph.command(
      "/api/v1/graph-agent/models/catalogs/refresh",
      {
        accountId: multiConn.accountId,
        protocolFamily: "openai",
        expectedFamilyBindingRevision: multiConn.routes[0].familyBindingRevision,
      },
    );
    expect(multiRefresh.status).toBe(200);
    expect(modelCalls).toBe(1);
    const multiSnap = (await multiRefresh.json()).value as GraphModelSnapshot;
    const multiAccounts = multiSnap.accountCatalogs.filter(
      f => f.accountId === multiConn.accountId,
    );
    expect(multiAccounts).toHaveLength(1);
    expect(
      multiAccounts[0].endpoints.filter(e => !e.hidden).map(e => e.protocol),
    ).toEqual([
      "openai-chat",
      "openai-responses",
      "openai-images-generations",
      "openai-images-edits",
      "openai-audio-speech",
      "openai-audio-transcriptions",
      "openai-embeddings",
    ]);
    const multiList = await graph.listModels({
      providerId: multi.providerId,
      offeringId: "unified",
      accountId: multiConn.accountId,
      scope: "account",
    });
    expect(multiList.items).toMatchObject([
      {
        modelId: "gpt-4o",
        modelType: null,
        effectiveProtocols: [],
      },
      {
        modelId: "gpt-image-1",
        modelType: "image",
        effectiveProtocols: ["openai-images-generations", "openai-images-edits"],
      },
    ]);
    const gpt4oDetail = await graph.readModelDetail({
      providerId: multi.providerId,
      offeringId: "unified",
      accountId: multiConn.accountId,
      scope: "account",
      modelId: "gpt-4o",
    });
    // 预置与远端目录都没有给出推理强度列表时，参数模板补入通用档位。
    expect(gpt4oDetail.sharedEntry?.parameterTemplate.fields.effort?.choices).toEqual([
      "none",
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
  });

  it("discovers Gemini /v1beta/models across pages and previews gemini-generate-content requests", async () => {
    const directory = await temporaryDirectory(),
      protection = cipher();
    const http: GraphServicesOptions["http"] = {
      async fetch(url, init) {
        const parsed = new URL(String(url));
        expect(new Headers(init?.headers).get("x-goog-api-key")).toBe(fictionalSecret);
        if (!parsed.searchParams.get("pageToken")) {
          return Response.json({
            models: [
              {
                name: "models/gemini-2.5-pro",
                displayName: "Gemini 2.5 Pro",
                inputTokenLimit: 1048576,
                outputTokenLimit: 65536,
                thinking: true,
                supportedGenerationMethods: ["generateContent"],
              },
            ],
            nextPageToken: "next-p2",
          });
        }
        expect(parsed.searchParams.get("pageToken")).toBe("next-p2");
        return Response.json({
          models: [
            {
              name: "models/gemini-2.5-flash-preview-tts",
              displayName: "Gemini 2.5 Flash TTS",
              supportedGenerationMethods: ["generateContent"],
            },
            {
              name: "models/text-embedding-004",
              displayName: "Text Embedding 004",
              supportedGenerationMethods: ["embedContent"],
            },
          ],
        });
      },
    };
    const graph = await fixture(directory, protection, { http });
    const created: PublicConnection = (
      await (
        await graph.command("/api/v1/accounts/connections/create", {
          providerId: "google",
          offeringId: "gemini-api-key",
          displayName: "Google Gemini",
          operationId: "gemini-e2e-1",
          apiKey: fictionalSecret,
          routes: [],
        })
      ).json()
    ).value;
    expect(created.routes.map(r => r.protocol)).toEqual([
      "gemini-generate-content",
      "gemini-tts",
    ]);

    const refreshed = await graph.command("/api/v1/graph-agent/models/catalogs/refresh", {
      accountId: created.accountId,
      protocolFamily: "gemini",
      expectedFamilyBindingRevision: created.routes[0].familyBindingRevision,
    });
    expect(refreshed.status).toBe(200);
    const snap = (await refreshed.json()).value as GraphModelSnapshot;
    const gemAccount = snap.accountCatalogs.find(f => f.accountId === created.accountId);
    expect(gemAccount).toBeDefined();
    expect(gemAccount!.families).toEqual(["gemini"]);
    expect(gemAccount!.endpoints.filter(e => !e.hidden).map(e => e.protocol)).toEqual([
      "gemini-generate-content",
      "gemini-tts",
      "gemini-interactions-tts",
    ]);
    const gemList = await graph.listModels({
      providerId: "google",
      offeringId: "gemini-api-key",
      accountId: created.accountId,
      scope: "account",
    });
    expect(gemList.items).toMatchObject([
      {
        modelId: "gemini-2.5-flash-preview-tts",
        effectiveProtocols: ["gemini-tts", "gemini-interactions-tts"],
      },
      { modelId: "gemini-2.5-pro", effectiveProtocols: ["gemini-generate-content"] },
      { modelId: "text-embedding-004", effectiveProtocols: [], modelType: "embedding" },
    ]);

    const chatRoute = created.routes.find(r => r.protocol === "gemini-generate-content")!;
    const previewRes = await graph.command("/api/v1/graph-agent/models/request-preview", {
      selection: {
        accountId: created.accountId,
        providerId: "google",
        protocol: "gemini-generate-content",
        modelId: "gemini-2.5-pro",
      },
      expectedBindingRevision: chatRoute.bindingRevision,
      expectedSettingsRevision: snap.settingsRevision,
      operation: "chat",
      parameters: {
        contextWindow: null,
        maxOutputTokens: 2048,
        effort: "medium",
        thinkingEnabled: true,
      },
    });
    expect(previewRes.status).toBe(200);
    const preview = (await previewRes.json()).value;
    expect(preview.relativePath).toBe("models/gemini-2.5-pro:generateContent");
    expect(preview.headers["x-goog-api-key"]).toBe("<redacted>");
    expect(preview.body).toMatchObject({
      contents: [{ role: "user", parts: [{ text: "Hello from GraphAgent." }] }],
      generationConfig: { maxOutputTokens: 2048 },
    });
  });
});
