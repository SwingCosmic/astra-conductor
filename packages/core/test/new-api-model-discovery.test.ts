import { describe, expect, it, vi } from "vitest";
import type { EndpointProtocol } from "@astra-conductor/contract/common";
import {
  createCatalogReader,
  discoverRouteModels,
  newApiCatalog,
  projectNewApiFamilyModels,
  resolveModelRoutes,
  type Account,
  type ConnectionProviderSource,
  type CredentialEnvelope,
  type HttpPort,
} from "../src/internal.js";

const readNewApiCatalog = async (http: HttpPort, root: string) => {
  const snapshot = await createCatalogReader(newApiCatalog).read(http, root, undefined, {
    allowStale: false,
  });
  return {
    models: snapshot.models,
    endpointDeclaration: snapshot.data.endpointDeclaration,
    endpointPaths: snapshot.data.endpointPaths,
  };
};

const site = "https://relay.example/tenant";
const key = "fixture-private-relay-key";
const account: Account = {
  id: "account-1",
  provider: "custom-relay",
  offeringId: "tenant",
  authMethod: "api-key",
  stableIdentity: "local",
  displayName: "Relay",
  maskedIdentifier: "masked",
  enabled: true,
  credentialState: "available",
  publicMetadata: { credentialBindingRevision: "revision" },
  createdAt: "2026-01-01",
  updatedAt: "2026-01-01",
};
const envelope: CredentialEnvelope = {
  version: 1,
  accountId: account.id,
  provider: account.provider,
  authMethod: "api-key",
  expiresAt: null,
  secrets: { apiKey: key },
  credentialBindingRevision: "revision",
};
function fixture(protocol: EndpointProtocol, newApi: boolean = true, root = site) {
  const source: ConnectionProviderSource = {
    routes: () => [
      {
        protocol,
        baseUrl: root + "/v1",
        bindingRevision: "binding",
        protocolVersion: protocol === "anthropic-messages" ? "2023-06-01" : null,
      },
    ],
    templateKind: () => (newApi ? "new-api" : "generic"),
    ...(newApi && { newApiSite: () => site }),
  };
  const [route] = resolveModelRoutes(account, envelope, source);
  const fetch = vi.fn<typeof globalThis.fetch>();
  return {
    fetch,
    route,
    run: (signal?: AbortSignal, scope: "route" | "family" = "route") =>
      discoverRouteModels({ fetch }, account, envelope, route, signal, source, scope),
  };
}
const priceResponse = () =>
  Response.json({
    success: true,
    group_ratio: { standard: 0.8, vip: 0.2 },
    data: [
      {
        model_name: "both",
        supported_endpoint_types: ["anthropic", "openai"],
        quota_type: 0,
        model_ratio: 0.1,
        completion_ratio: 3,
        cache_ratio: 0,
        enable_groups: ["standard"],
        context_length: 123,
        capabilities: ["tools"],
      },
      {
        model_name: "chat-only",
        supported_endpoint_types: ["openai"],
        model_price: 0.05,
        quota_type: 1,
      },
      { model_name: "site-only", supported_endpoint_types: ["anthropic"] },
    ],
  });
/** 一份带顶层端点路径表的公开目录响应。 */
const pricing = (supported_endpoint: unknown, data: unknown[] = []) =>
  Response.json({ success: true, supported_endpoint, data });

describe("New API site listings and selected-key model discovery", () => {
  it("browses the anonymous site catalog with group-scoped quotes and native billing semantics", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(priceResponse());
    const { models: rows } = await readNewApiCatalog({ fetch }, site + "/");
    expect(String(fetch.mock.calls[0][0])).toBe(site + "/api/pricing");
    expect(fetch.mock.calls[0][1]).toMatchObject({
      credentials: "omit",
      redirect: "error",
    });
    expect([...new Headers(fetch.mock.calls[0][1]?.headers).keys()]).toEqual(["accept"]);
    expect(rows.map(r => r.modelId)).toEqual(["both", "chat-only", "site-only"]);
    expect(rows[0].prices).toMatchObject([
      {
        kind: "input",
        amount: "0.16",
        tier: "standard",
        currency: "USD",
        unit: "million-tokens",
      },
      { kind: "output", amount: "0.48", tier: "standard" },
      { kind: "cache-read", amount: "0", tier: "standard" },
    ]);
    expect(rows[1]).toMatchObject({
      prices: [],
      billing: { kind: "per-request", modelPrice: 0.05 },
    });
  });
  it("keeps the Anthropic key scope, uses the native headers and omits all credentials from pricing", async () => {
    const { run, fetch } = fixture("anthropic-messages");
    fetch
      .mockResolvedValueOnce(
        Response.json({
          data: [
            { id: "both", display_name: "Key name", max_tokens: 32 },
            { id: "chat-only" },
            { id: "key-only" },
          ],
          has_more: false,
        }),
      )
      .mockResolvedValueOnce(priceResponse());
    const rows = await run();
    expect(rows.map(r => [r.modelId, r.routeSupport])).toEqual([
      ["both", "confirmed"],
      // The key only declared OpenAI Chat: kept with its declarations, not attached here.
      ["chat-only", "unsupported"],
      ["key-only", "unconfirmed"],
    ]);
    expect(rows[0]).toMatchObject({
      displayName: "Key name",
      facts: {
        contextWindow: 123,
        maxOutputTokens: 32,
        operations: ["chat"],
        toolCalling: "supported",
      },
    });
    expect(rows[1].facts).not.toHaveProperty("operations");
    expect(rows[0].prices).toHaveLength(3);
    expect(String(fetch.mock.calls[0][0])).toBe(site + "/v1/models");
    const headers = new Headers(fetch.mock.calls[0][1]?.headers);
    expect(headers.get("x-api-key")).toBe(key);
    expect(headers.get("anthropic-version")).toBe("2023-06-01");
    expect(headers.get("authorization")).toBeNull();
    expect([...new Headers(fetch.mock.calls[1][1]?.headers).keys()]).toEqual(["accept"]);
  });
  it("key-specific endpoints win over public pricing and the current API key controls candidates", async () => {
    const { run, fetch } = fixture("openai-responses");
    fetch
      .mockResolvedValueOnce(
        Response.json({
          data: [
            { id: "both", supported_endpoint_types: ["openai-response"] },
            { id: "key-chat", supported_endpoint_types: ["openai"] },
          ],
        }),
      )
      .mockResolvedValueOnce(priceResponse());
    expect((await run()).map(r => [r.modelId, r.routeSupport])).toEqual([
      ["both", "confirmed"],
      ["key-chat", "unsupported"],
    ]);
    expect(new Headers(fetch.mock.calls[0][1]?.headers).get("authorization")).toBe(
      "Bearer " + key,
    );
  });
  it.each([401, 403, 429, 503])(
    "preserves the selected key list on pricing HTTP %s",
    async status => {
      const { run, fetch } = fixture("openai-chat");
      fetch
        .mockResolvedValueOnce(Response.json({ data: [{ id: "allowed" }] }))
        .mockResolvedValueOnce(new Response("private", { status }));
      expect((await run()).map(r => r.modelId)).toEqual(["allowed"]);
    },
  );
  it.each([
    Response.json({ success: false, data: [{ id: "unknown" }] }),
    new Response("error", { status: 403 }),
  ])("does not fall back to pricing when authorization fails", async response => {
    const { run, fetch } = fixture("openai-chat");
    fetch.mockResolvedValueOnce(response);
    await expect(run()).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("attaches confirmed media endpoints only and preserves manual registration for generic media routes", async () => {
    const media = fixture("openai-images-generations");
    media.fetch
      .mockResolvedValueOnce(
        Response.json({
          data: [
            { id: "confirmed", supported_endpoint_types: ["image-generation"] },
            { id: "unknown" },
            { id: "embeddings", supported_endpoint_types: ["embeddings"] },
          ],
        }),
      )
      .mockResolvedValueOnce(new Response("invalid JSON"));
    expect(
      (await media.run()).map(r => [r.modelId, r.routeSupport, r.facts.operations]),
    ).toEqual([
      ["confirmed", "confirmed", ["image-generation"]],
      // Without endpoint evidence a non-chat endpoint stays unattached.
      ["unknown", "unsupported", undefined],
      ["embeddings", "unsupported", undefined],
    ]);
    // Generic OpenAI family media endpoints now discover via the shared family /models endpoint.
    const generic = fixture("openai-images-generations", false);
    generic.fetch.mockResolvedValueOnce(
      Response.json({ object: "list", data: [{ id: "gpt-image-1" }] }),
    );
    expect(await generic.run()).toMatchObject([{ modelId: "gpt-image-1" }]);
    // Families without catalog discovery (such as Cohere) preserve manual registration.
    const cohere = fixture("cohere-rerank", false);
    await expect(cohere.run()).rejects.toMatchObject({ code: "capability-unavailable" });
    expect(cohere.fetch).not.toHaveBeenCalled();
  });
  it.each(["https://other.example", "https://relay.example/another-tenant"])(
    "keeps a separately configured relay isolated from site metadata (%s)",
    async root => {
      const { run, fetch } = fixture("openai-chat", true, root);
      fetch.mockResolvedValueOnce(Response.json({ data: [{ id: "key-only" }] }));
      expect((await run())[0].modelId).toBe("key-only");
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );
  it("aborts with no partial result even if the optional pricing transport swallows cancellation", async () => {
    const controller = new AbortController();
    const { run, fetch } = fixture("openai-chat");
    fetch
      .mockResolvedValueOnce(Response.json({ data: [{ id: "key-only" }] }))
      .mockImplementationOnce(async () => {
        controller.abort();
        return priceResponse();
      });
    await expect(run(controller.signal)).rejects.toMatchObject({ code: "network" });
  });
  it("retains key facts on an invalid pricing envelope or a reflected credential in public metadata", async () => {
    for (const body of [
      { data: [{ model_name: "allowed" }] },
      { success: true, data: [{ model_name: "allowed", display_name: key }] },
    ]) {
      const { run, fetch } = fixture("openai-chat");
      fetch
        .mockResolvedValueOnce(Response.json({ data: [{ id: "allowed" }] }))
        .mockResolvedValueOnce(Response.json(body));
      expect(await run()).toEqual([
        {
          modelId: "allowed",
          displayName: "allowed",
          source: "openai",
          facts: {},
          prices: [],
          routeSupport: "unconfirmed",
          endpointDeclarations: [],
          endpointDeclarationState: "not-returned",
        },
      ]);
    }
  });
  it.each([null, [], [7], [""]])(
    "keeps models visible but unconfirmed when key endpoint evidence is invalid (%j)",
    async supported_endpoint_types => {
      const { run, fetch } = fixture("openai-chat");
      fetch
        .mockResolvedValueOnce(
          Response.json({
            data: [{ id: "key-id", object: "model", supported_endpoint_types }],
          }),
        )
        .mockResolvedValueOnce(new Response("", { status: 403 }));
      expect(await run()).toMatchObject([
        { modelId: "key-id", routeSupport: "unconfirmed", facts: {} },
      ]);
    },
  );
  it("rejects a non-model object on the native Anthropic listing without querying a site catalog", async () => {
    const { run, fetch } = fixture("anthropic-messages");
    fetch.mockResolvedValueOnce(Response.json({ data: [{ id: "wrong", type: "tool" }] }));
    await expect(run()).rejects.toMatchObject({ code: "upstream" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("keeps large group tables browsable without exceeding the remote entry price limit", async () => {
    const quote = {
      kind: "input",
      amount: "0.19",
      currency: "USD",
      unit: "million-tokens",
    };
    const groups = Object.fromEntries(
      Array.from({ length: 33 }, (_, i) => ["group-" + i, 0.5]),
    );
    const listing = {
      success: true,
      group_ratio: groups,
      data: [
        {
          model_name: "many-groups",
          supported_endpoint_types: ["openai"],
          quota_type: 0,
          model_ratio: 1,
          completion_ratio: 2,
          enable_groups: ["all"],
        },
      ],
    };
    const { run, fetch } = fixture("openai-chat");
    fetch
      .mockResolvedValueOnce(
        Response.json({ data: [{ id: "many-groups", prices: [quote] }] }),
      )
      .mockResolvedValueOnce(Response.json(listing))
      .mockResolvedValueOnce(Response.json(listing));
    expect((await run())[0].prices).toMatchObject([quote]);
    expect((await readNewApiCatalog({ fetch }, site)).models[0].prices).toHaveLength(66);
  });
  it("leaves missing pricing dimensions and plugin billing unquoted", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(
      Response.json({
        success: true,
        data: [
          { model_name: "no-group", quota_type: 0, model_ratio: 5, completion_ratio: 3 },
          { model_name: "unknown-unit", model_price: 30 },
          {
            model_name: "dynamic",
            quota_type: 1,
            model_price: 1,
            billing_mode: "tiered_expr",
            billing_expr: "expression",
          },
        ],
      }),
    );
    const { models: rows } = await readNewApiCatalog({ fetch }, site);
    expect(rows.map(r => r.prices)).toEqual([[], [], []]);
    expect(rows.map(r => r.billing.kind)).toEqual(["token-ratio", "unknown", "dynamic"]);
    expect(rows[2].billing.modelPrice).toBeNull();
  });
});

describe("New API endpoint declarations", () => {
  const keysOf = (count: number) =>
    Array.from({ length: count }, (_, i) => "protocol-" + i);

  it("resolves the top-level endpoint path table against the site root and keeps raw protocol keys", async () => {
    const supported_endpoint = {
      openai: { path: "/v1/chat/completions", method: "POST" },
      "openai-response": { path: "/v1/responses", method: "post" },
      "image-generation": "/v1/images/generations",
      "example-video": { path: "/v1/example/videos/generations", method: "POST" },
      "example-async-speech": { path: "", method: "POST" },
      "unused-key": { path: "/v1/unused", method: "POST" },
    };
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(
      pricing(supported_endpoint, [
        {
          model_name: "example-model",
          supported_endpoint_types: [
            "openai",
            "openai-response",
            "image-generation",
            "example-video",
            "example-async-speech",
            "missing-from-table",
          ],
        },
      ]),
    );
    const catalog = await readNewApiCatalog({ fetch }, site + "/");
    expect(catalog.endpointDeclaration).toBe("returned");
    expect([...catalog.endpointPaths.keys()]).toEqual(Object.keys(supported_endpoint));
    expect(catalog.endpointPaths.get("image-generation")).toEqual({
      path: "/v1/images/generations",
      method: "POST",
    });
    expect(catalog.endpointPaths.get("example-async-speech")).toEqual({
      path: null,
      method: null,
    });

    const [model] = catalog.models;
    expect(model.endpointDeclarations[0]).toEqual({
      key: "openai",
      displayName: "openai",
      path: "/v1/chat/completions",
      method: "POST",
      source: "site-catalog",
      protocolFamily: null,
      familyBindingRevision: null,
      addressSource: "remote",
      adaptation: "adapted",
      protocols: ["openai-chat"],
      address: "https://relay.example/tenant/v1/chat/completions",
    });
    expect(model.endpointDeclarations.slice(1)).toMatchObject([
      {
        key: "openai-response",
        path: "/v1/responses",
        method: "POST",
        source: "site-catalog",
        protocols: ["openai-responses"],
        addressSource: "remote",
        adaptation: "adapted",
        address: "https://relay.example/tenant/v1/responses",
      },
      {
        key: "image-generation",
        path: "/v1/images/generations",
        method: "POST",
        protocols: ["openai-images-generations"],
        addressSource: "remote",
        adaptation: "adapted",
        address: "https://relay.example/tenant/v1/images/generations",
      },
      {
        // An unknown protocol keeps its key and upstream address and is marked unadapted.
        key: "example-video",
        path: "/v1/example/videos/generations",
        method: "POST",
        protocols: [],
        addressSource: "remote",
        adaptation: "unadapted",
        address: "https://relay.example/tenant/v1/example/videos/generations",
      },
      {
        // An invalid address leaves the declaration in place without an address.
        key: "example-async-speech",
        path: null,
        method: null,
        protocols: [],
        addressSource: "unknown",
        adaptation: "unadapted",
        address: null,
      },
      {
        key: "missing-from-table",
        path: null,
        method: null,
        protocols: [],
        addressSource: "unknown",
        adaptation: "unadapted",
        address: null,
      },
    ]);
  });
  it.each([
    "https://root-install.example",
    "https://root-install.example/tenant",
    "https://root-install.example/tenant/",
  ])("resolves versioned endpoint paths from the deployment root %s", async root => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(
      pricing(
        {
          openai: { path: "/v1/chat/completions", method: "POST" },
          anthropic: { path: "messages", method: "POST" },
        },
        [
          {
            model_name: "example-model",
            supported_endpoint_types: ["openai", "anthropic"],
          },
        ],
      ),
    );
    const { models, endpointDeclaration } = await readNewApiCatalog({ fetch }, root);
    const base = root.replace(/\/+$/, "");
    expect(String(fetch.mock.calls[0][0])).toBe(base + "/api/pricing");
    expect(endpointDeclaration).toBe("returned");
    expect(models[0].endpointDeclarations.map(item => item.address)).toEqual([
      // The tenant prefix is kept and the version segment is not repeated.
      base + "/v1/chat/completions",
      // A path without a version segment is resolved as declared.
      base + "/messages",
    ]);
  });
  it("keeps a full upstream address as declared without the credentials it carries", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(
      pricing(
        {
          openai: {
            path: "https://user:fixture-password@cdn.example/v1/chat/completions",
          },
        },
        [{ model_name: "example-model", supported_endpoint_types: ["openai"] }],
      ),
    );
    const catalog = await readNewApiCatalog({ fetch }, site);
    expect(catalog.models[0].endpointDeclarations[0]).toMatchObject({
      path: "https://cdn.example/v1/chat/completions",
      method: "POST",
      addressSource: "remote",
      protocols: ["openai-chat"],
      address: "https://cdn.example/v1/chat/completions",
    });
    expect(JSON.stringify(catalog.models)).not.toContain("fixture-password");
    expect([...catalog.endpointPaths.values()]).not.toContain("fixture-password");
  });
  it.each([undefined, null, []])(
    "marks declarations as not returned when the response has no endpoint path table (%j)",
    async supported_endpoint => {
      const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(
        Response.json({
          success: true,
          ...(supported_endpoint !== undefined && { supported_endpoint }),
          data: [
            {
              model_name: "example-model",
              supported_endpoint_types: ["openai", "example-video"],
            },
          ],
        }),
      );
      const catalog = await readNewApiCatalog({ fetch }, site);
      expect(catalog.endpointDeclaration).toBe("not-returned");
      expect(catalog.endpointPaths.size).toBe(0);
      expect(catalog.models[0].endpointDeclarations).toMatchObject([
        // Adapted without an upstream address: the address comes from the local protocol definition.
        {
          key: "openai",
          path: null,
          method: null,
          addressSource: "adapter",
          adaptation: "adapted",
          protocols: ["openai-chat"],
          address: null,
        },
        {
          key: "example-video",
          path: null,
          method: null,
          addressSource: "unknown",
          adaptation: "unadapted",
          protocols: [],
          address: null,
        },
      ]);
    },
  );
  it("keeps every declaration within the capacity and reports an over-limit declaration", async () => {
    for (const count of [100, 256]) {
      const fetch = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(
          pricing({ "protocol-0": { path: "/v1/protocol-0", method: "POST" } }, [
            { model_name: "wide-model", supported_endpoint_types: keysOf(count) },
          ]),
        );
      const { models } = await readNewApiCatalog({ fetch }, site);
      expect(models[0].endpointTypes).toHaveLength(count);
      expect(models[0].endpointDeclarations).toHaveLength(count);
      expect(models[0].endpointDeclarations[count - 1]).toMatchObject({
        key: "protocol-" + (count - 1),
        adaptation: "unadapted",
      });
    }
    const overLimit = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(
        pricing({}, [
          { model_name: "wide-model", supported_endpoint_types: keysOf(257) },
        ]),
      );
    await expect(readNewApiCatalog({ fetch: overLimit }, site)).rejects.toMatchObject({
      code: "upstream",
      message: expect.stringContaining("257"),
    });
  });
  it("fails a key discovery with a diagnostic instead of truncating an over-limit declaration", async () => {
    const { run, fetch } = fixture("openai-chat");
    fetch.mockResolvedValueOnce(
      Response.json({
        data: [{ id: "wide-model", supported_endpoint_types: keysOf(257) }],
      }),
    );
    await expect(run()).rejects.toMatchObject({
      code: "upstream",
      message: expect.stringContaining("端点声明"),
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("keeps a model that only declares unadapted protocols, with its declarations and state", async () => {
    const { run, fetch, route } = fixture("openai-chat");
    const keyList = () =>
      Response.json({
        data: [
          { id: "chat-model", supported_endpoint_types: ["openai"] },
          {
            id: "media-only",
            supported_endpoint_types: [
              "example-video",
              "example-async-speech",
              "example-video",
            ],
          },
        ],
      });
    const privatePricing = () => new Response("private", { status: 403 });
    fetch.mockResolvedValueOnce(keyList()).mockResolvedValueOnce(privatePricing());
    const family = await run(undefined, "family");
    expect(family.map(model => model.modelId)).toEqual(["chat-model", "media-only"]);
    expect(family.map(model => model.endpointDeclarationState)).toEqual([
      "not-returned",
      "not-returned",
    ]);
    // Key declarations resolve against the local protocol definition when the site gives no path.
    expect(family[0].endpointDeclarations).toMatchObject([
      {
        key: "openai",
        source: "key-catalog",
        protocolFamily: "openai",
        familyBindingRevision: route.familyBindingRevision,
        path: null,
        addressSource: "adapter",
        adaptation: "adapted",
        protocols: ["openai-chat"],
        address: null,
      },
    ]);
    expect(family[1].endpointTypes).toEqual(["example-video", "example-async-speech"]);
    expect(family[1].endpointDeclarations).toMatchObject([
      {
        key: "example-video",
        displayName: "example-video",
        source: "key-catalog",
        protocolFamily: "openai",
        familyBindingRevision: route.familyBindingRevision,
        path: null,
        method: null,
        addressSource: "unknown",
        adaptation: "unadapted",
        protocols: [],
        address: null,
      },
      {
        key: "example-async-speech",
        source: "key-catalog",
        protocolFamily: "openai",
        familyBindingRevision: route.familyBindingRevision,
        adaptation: "unadapted",
        protocols: [],
      },
    ]);

    fetch.mockResolvedValueOnce(keyList()).mockResolvedValueOnce(privatePricing());
    const projected = await run();
    expect(projected.map(model => [model.modelId, model.routeSupport])).toEqual([
      ["chat-model", "confirmed"],
      ["media-only", "unsupported"],
    ]);
    expect(projected[1].facts).not.toHaveProperty("operations");
    expect(projected[1].endpointDeclarations).toEqual(family[1].endpointDeclarations);
  });
  it("links image generation by its key and image edits only when a declared path covers the edit path", async () => {
    const keyList = {
      data: [
        { id: "generate-only", supported_endpoint_types: ["image-generation"] },
        {
          id: "generate-and-edit",
          supported_endpoint_types: ["image-generation", "example-edit"],
        },
        { id: "edit-path-only", supported_endpoint_types: ["example-edit"] },
      ],
    };
    const table = {
      "image-generation": { path: "/v1/images/generations", method: "POST" },
      "example-edit": { path: "/v1/images/edits", method: "POST" },
    };
    const { run, fetch } = fixture("openai-images-generations");
    fetch
      .mockResolvedValueOnce(Response.json(keyList))
      .mockResolvedValueOnce(pricing(table))
      .mockResolvedValueOnce(Response.json(keyList))
      .mockResolvedValueOnce(new Response("private", { status: 403 }));
    const support = (models: ReturnType<typeof projectNewApiFamilyModels>) => ({
      generate: projectNewApiFamilyModels(models, "openai-images-generations").map(
        model => [model.modelId, model.routeSupport],
      ),
      edit: projectNewApiFamilyModels(models, "openai-images-edits").map(model => [
        model.modelId,
        model.routeSupport,
      ]),
    });

    const withPaths = await run(undefined, "family");
    const declarations = (models: typeof withPaths, modelId: string) =>
      models.find(model => model.modelId === modelId)!.endpointDeclarations;
    expect(declarations(withPaths, "generate-only")).toMatchObject([
      {
        key: "image-generation",
        path: "/v1/images/generations",
        protocols: ["openai-images-generations"],
        addressSource: "remote",
        adaptation: "adapted",
        address: site + "/v1/images/generations",
      },
    ]);
    expect(declarations(withPaths, "generate-and-edit")).toMatchObject([
      { key: "image-generation", protocols: ["openai-images-generations"] },
      {
        key: "example-edit",
        path: "/v1/images/edits",
        protocols: ["openai-images-edits"],
        addressSource: "remote",
        adaptation: "adapted",
        address: site + "/v1/images/edits",
      },
    ]);
    expect(support(withPaths)).toEqual({
      generate: [
        ["generate-only", "confirmed"],
        ["generate-and-edit", "confirmed"],
        ["edit-path-only", "unsupported"],
      ],
      edit: [
        ["generate-only", "unsupported"],
        ["generate-and-edit", "confirmed"],
        ["edit-path-only", "confirmed"],
      ],
    });

    // Without the path table only generation is linked, even though the model declares an edit key.
    const withoutPaths = await run(undefined, "family");
    expect(declarations(withoutPaths, "generate-and-edit")).toMatchObject([
      {
        key: "image-generation",
        protocols: ["openai-images-generations"],
        addressSource: "adapter",
      },
      {
        key: "example-edit",
        protocols: [],
        adaptation: "unadapted",
        addressSource: "unknown",
      },
    ]);
    expect(support(withoutPaths).edit).toEqual([
      ["generate-only", "unsupported"],
      ["generate-and-edit", "unsupported"],
      ["edit-path-only", "unsupported"],
    ]);
  });
  it("links both image endpoints from one declaration when the site defines its key on the edit path", async () => {
    const { run, fetch } = fixture("openai-images-generations");
    fetch
      .mockResolvedValueOnce(
        Response.json({
          data: [{ id: "site-defined", supported_endpoint_types: ["image-generation"] }],
        }),
      )
      .mockResolvedValueOnce(
        pricing({ "image-generation": { path: "/v1/images/edits", method: "POST" } }),
      );
    const models = await run(undefined, "family");
    expect(models[0].endpointDeclarations).toMatchObject([
      {
        key: "image-generation",
        path: "/v1/images/edits",
        protocols: ["openai-images-generations", "openai-images-edits"],
        addressSource: "remote",
        address: site + "/v1/images/edits",
      },
    ]);
  });
  it("takes membership from key declarations and only falls back to the public catalog of the same id", async () => {
    const { run, fetch, route } = fixture("openai-chat");
    fetch
      .mockResolvedValueOnce(
        Response.json({ data: [{ id: "key-visible" }, { id: "shared" }] }),
      )
      .mockResolvedValueOnce(
        pricing({ openai: { path: "/v1/chat/completions", method: "POST" } }, [
          { model_name: "shared", supported_endpoint_types: ["openai"] },
        ]),
      );
    const [keyVisible, shared] = await run(undefined, "family");
    // Nothing declared for this key: no declaration is borrowed and none is invented.
    expect(keyVisible).toMatchObject({
      modelId: "key-visible",
      endpointTypes: [],
      endpointDeclarations: [],
      endpointDeclarationState: "returned",
    });
    // A public declaration keeps its public source; it is not upgraded to a key confirmation.
    expect(shared.endpointDeclarations).toMatchObject([
      {
        key: "openai",
        source: "site-catalog",
        protocolFamily: null,
        familyBindingRevision: null,
        path: "/v1/chat/completions",
        protocols: ["openai-chat"],
        address: site + "/v1/chat/completions",
      },
    ]);
    expect(shared.endpointTypes).toEqual(["openai"]);
    expect(route.familyBindingRevision).toBeTruthy();
  });
  it("derives declarations by protocol key for catalogs cached before declarations were stored", () => {
    const legacy = [
      {
        modelId: "legacy-chat",
        displayName: "legacy-chat",
        facts: {},
        prices: [],
        endpointTypes: ["openai"],
      },
      {
        modelId: "legacy-none",
        displayName: "legacy-none",
        facts: {},
        prices: [],
        endpointTypes: [],
      },
      { modelId: "ancient", displayName: "ancient", facts: {}, prices: [] },
    ];
    const projected = projectNewApiFamilyModels(legacy, "openai-responses");
    expect(projected.map(model => [model.modelId, model.routeSupport])).toEqual([
      ["legacy-chat", "unsupported"],
      ["legacy-none", "unconfirmed"],
      ["ancient", undefined],
    ]);
    expect(projected[0].endpointDeclarations).toMatchObject([
      {
        key: "openai",
        source: "key-catalog",
        protocolFamily: null,
        familyBindingRevision: null,
        path: null,
        addressSource: "adapter",
        protocols: ["openai-chat"],
        address: null,
      },
    ]);
    expect(projected.every(model => !("endpointTypes" in model))).toBe(true);
  });

  it("maps New API gemini endpoint declarations including {model} templates, TTS hints, and /v1beta roots", async () => {
    const table = {
      gemini: { path: "/v1beta/models/{model}:generateContent", method: "POST" },
    };
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(
      pricing(table, [
        {
          model_name: "gemini-2.5-pro",
          supported_endpoint_types: ["gemini"],
          context_length: 1000000,
        },
        {
          model_name: "gemini-2.5-flash-preview-tts",
          supported_endpoint_types: ["gemini"],
        },
      ]),
    );
    const catalog = await readNewApiCatalog({ fetch }, site);
    expect(catalog.models[0].endpointDeclarations[0]).toMatchObject({
      key: "gemini",
      path: "/v1beta/models/{model}:generateContent",
      method: "POST",
      adaptation: "adapted",
      protocols: ["gemini-generate-content"],
    });
    expect(catalog.models[1].endpointDeclarations[0]).toMatchObject({
      key: "gemini",
      adaptation: "adapted",
      protocols: ["gemini-tts"],
    });

    // Also verifies /v1beta route root matches the site root and site-catalog facts win over key-catalog facts
    const source: ConnectionProviderSource = {
      routes: () => [
        {
          protocol: "gemini-generate-content",
          baseUrl: site + "/v1beta",
          bindingRevision: "binding-gemini",
          protocolVersion: null,
        },
      ],
      templateKind: () => "new-api",
      newApiSite: () => site,
    };
    const [route] = resolveModelRoutes(account, envelope, source);
    const geminiFetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(
        Response.json({
          models: [
            {
              name: "models/gemini-2.5-pro",
              displayName: "Gemini 2.5 Pro",
              inputTokenLimit: 64000,
              supportedGenerationMethods: ["generateContent"],
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        pricing(table, [
          {
            model_name: "gemini-2.5-pro",
            supported_endpoint_types: ["gemini"],
            context_length: 1000000,
          },
        ]),
      );
    const discovered = await discoverRouteModels(
      { fetch: geminiFetch },
      account,
      envelope,
      route,
      undefined,
      source,
      "family",
    );
    expect(discovered[0]).toMatchObject({
      modelId: "gemini-2.5-pro",
      facts: { contextWindow: 1000000 },
      sourceExtras: {
        "site-catalog": expect.objectContaining({
          endpointTypes: ["gemini"],
        }),
      },
    });
    expect(discovered[0].endpointDeclarations?.[0]).toMatchObject({
      key: "gemini",
      adaptation: "adapted",
      protocols: ["gemini-generate-content"],
    });
  });
});
