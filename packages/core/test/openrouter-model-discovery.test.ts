import { describe, it, expect, vi } from "vitest";
import {
  createCatalogReader,
  discoverRouteModels,
  matchOpenRouterModels,
  openRouterCatalog,
  openRouterCatalogUrl,
  resolveModelRoutes,
  type Account,
  type ConnectionProviderSource,
  type CredentialEnvelope,
  type HttpPort,
} from "../src/internal.js";

const readOpenRouterCatalog = (http: HttpPort, signal?: AbortSignal) =>
  createCatalogReader(openRouterCatalog).read(http, null, signal, { allowStale: false });
const base = {
  id: "example/writer",
  canonical_slug: "example/writer-2026",
  name: "Writer",
  context_length: 128000,
  top_provider: { context_length: 96000, max_completion_tokens: 500 },
  architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
  supported_parameters: ["tools", "reasoning"],
  default_parameters: { temperature: 0, top_p: 0.9 },
  endpoints: ["/api/v1/chat/completions", "/api/v1/responses", "/api/v1/messages"],
  pricing: {
    prompt: "0.0000025",
    completion: "0",
    image: "0.01",
    image_output: "0.00003",
    overrides: [
      { min_prompt_tokens: 1234, prompt: "0.000004" },
      { utc_start: 2300, utc_end: 100, utc_days: ["sunday"], completion: "0.000003" },
    ],
  },
};
const data = [
  base,
  {
    id: "example/art",
    endpoints: ["/api/v1/images"],
    architecture: { output_modalities: ["image"] },
  },
  { id: "example/writer:free", canonical_slug: base.canonical_slug },
  { id: "anthropic/claude-sonnet-4.6" },
];
describe("OpenRouter complete public catalog", () => {
  it("reads anonymously, keeps media and conditional channel rates without inferring missing capabilities", async () => {
    const fetch = vi.fn(
      async (_url: Parameters<typeof globalThis.fetch>[0], _init?: RequestInit) =>
        Response.json({ data }),
    );
    const { models } = await readOpenRouterCatalog({ fetch });
    expect(fetch.mock.calls[0][0]).toBe(openRouterCatalogUrl);
    expect(new URL(openRouterCatalogUrl).searchParams.get("output_modalities")).toBe(
      "all",
    );
    expect(fetch.mock.calls[0][1]).toMatchObject({
      credentials: "omit",
      redirect: "error",
      method: "GET",
    });
    expect([...new Headers(fetch.mock.calls[0][1]?.headers)]).toEqual([
      ["accept", "application/json"],
    ]);
    const row = models[0];
    expect(row.topContext).toBe(96000);
    expect(row.model.facts).toMatchObject({
      contextWindow: 128000,
      maxOutputTokens: 500,
      toolCalling: "supported",
    });
    expect(row.model.facts.effortLevels).toBeUndefined();
    expect(row.model.facts.structuredOutput).toBeUndefined();
    expect(row.model.catalogParameters).toMatchObject({ temperature: 0, topP: 0.9 });
    expect(row.model.prices.map(p => p.amount)).toEqual(["2.5", "0"]);
    expect(row.originals.find(p => p.field === "image")?.operation).toBe("chat");
    expect(row.originals.find(p => p.field === "image_output")?.operation).toBe(
      "image-generation",
    );
    expect(row.model.catalogRateCard).toMatchObject({
      rateCardId: "openrouter/example/writer",
      source: { kind: "openrouter-catalog" },
      overrides: [
        { when: { meter: "inputTokens", above: 1234 }, setAmounts: { prompt: "4" } },
        { when: { timeZone: "UTC", weekdays: [7], windows: [["23:00", "01:00"]] } },
      ],
    });
    expect(row.model.source).toBe("openrouter-catalog");
    expect(row.model.sourceExtras?.["openrouter-catalog"]).toMatchObject({
      canonicalSlug: "example/writer-2026",
      topProviderContextLength: 96000,
      supportedParameters: ["tools", "reasoning"],
    });
    expect(models[1].model.endpointDeclarations?.[0]).toMatchObject({
      adaptation: "unadapted",
      protocols: [],
    });
    expect(models[1].types).toEqual(["image"]);
    expect(matchOpenRouterModels(models, base.id)).toHaveLength(1);
    expect(matchOpenRouterModels(models, base.canonical_slug)).toHaveLength(2);
    expect(matchOpenRouterModels(models, "writer")).toHaveLength(0);
    expect(matchOpenRouterModels(models, base.id + "-preview")).toHaveLength(0);
    expect(matchOpenRouterModels(models, "claude-sonnet-4-6", "anthropic")).toHaveLength(
      1,
    );
    expect(
      matchOpenRouterModels(models, "claude-sonnet-4-6:free", "anthropic"),
    ).toHaveLength(0);
  });
  it("preserves the last complete revision on failure and rejects partial listings", async () => {
    const cache = createCatalogReader(openRouterCatalog);
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ data }))
      .mockResolvedValueOnce(Response.json({ data: [base], has_more: true }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    const first = await cache.read({ fetch }, null);
    const second = await cache.read({ fetch }, null);
    expect(second.revision).toBe(first.revision);
    expect(second.models).toHaveLength(data.length);
    expect(second.stale).toBe(true);
    await expect(readOpenRouterCatalog({ fetch })).rejects.toThrow("503");
  });
  it("does not supplement a generic relay from OpenRouter", async () => {
    const account: Account = {
      id: "a",
      provider: "custom-relay",
      offeringId: "main",
      authMethod: "api-key",
      stableIdentity: "one",
      displayName: "Relay",
      maskedIdentifier: "mask",
      enabled: true,
      credentialState: "available",
      publicMetadata: { credentialBindingRevision: "rev" },
      createdAt: "2026-01-01",
      updatedAt: "2026-01-01",
    };
    const envelope: CredentialEnvelope = {
      version: 1,
      accountId: "a",
      provider: account.provider,
      authMethod: "api-key",
      expiresAt: null,
      secrets: { apiKey: "fixture-secret" },
      credentialBindingRevision: "rev",
    };
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ data: [{ id: base.id }] }))
      .mockResolvedValueOnce(Response.json({ data }));
    const source: ConnectionProviderSource = {
      routes: () => [
        {
          protocol: "openai-chat",
          baseUrl: "https://relay.example/v1",
          bindingRevision: "binding",
          protocolVersion: null,
        },
      ],
      templateKind: () => "generic",
    };
    const [route] = resolveModelRoutes(account, envelope, source);
    const entries = await discoverRouteModels(
      { fetch },
      account,
      envelope,
      route,
      undefined,
      source,
      "family",
    );
    expect(entries).toHaveLength(1);
    expect(entries[0].sourceExtras?.["openrouter-catalog"]).toBeUndefined();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("prefers the non-text operation for OpenRouter multimodal output models containing text while preserving outputModalities", async () => {
    const multimodal = [
      {
        id: "openai/gpt-5.4-image-2",
        name: "OpenAI: GPT-5.4 Image 2",
        architecture: {
          input_modalities: ["image", "text", "file"],
          output_modalities: ["image", "text"],
        },
        endpoints: ["/api/v1/chat/completions", "/api/v1/responses", "/api/v1/images"],
      },
      {
        id: "google/lyria-3-clip-preview",
        name: "Google: Lyria 3 Clip Preview",
        architecture: {
          input_modalities: ["text", "image"],
          output_modalities: ["text", "audio"],
        },
        endpoints: ["/api/v1/chat/completions", "/api/v1/responses"],
      },
      {
        id: "black-forest-labs/flux-2",
        name: "FLUX 2",
        architecture: {
          input_modalities: ["text"],
          output_modalities: ["image"],
        },
        endpoints: ["/api/v1/images"],
      },
      {
        id: "example/omni-image-audio",
        name: "Omni Image Audio",
        architecture: {
          input_modalities: ["text"],
          output_modalities: ["text", "image", "audio"],
        },
      },
    ];
    const fetch = vi.fn(async () => Response.json({ data: multimodal }));
    const { models } = await readOpenRouterCatalog({ fetch });

    expect(models[0]!.model.facts.operations).toEqual(["image-generation"]);
    expect(models[0]!.model.facts.outputModalities).toEqual(["image", "text"]);
    expect(models[0]!.types).toEqual(["image"]);

    expect(models[1]!.model.facts.operations).toEqual(["audio-speech"]);
    expect(models[1]!.model.facts.outputModalities).toEqual(["text", "audio"]);
    expect(models[1]!.types).toEqual(["tts"]);

    expect(models[2]!.model.facts.operations).toEqual(["image-generation"]);
    expect(models[2]!.types).toEqual(["image"]);

    expect(models[3]!.model.facts.operations).toEqual([
      "image-generation",
      "audio-speech",
    ]);
    expect(models[3]!.types).toEqual(["image", "tts"]);
  });
});
