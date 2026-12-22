import { describe, expect, it, vi } from "vitest";
import type {
  Account,
  CatalogProtocol,
  CredentialEnvelope,
  DiscoveredModel,
  NativeFamily,
} from "../../src/internal.js";
import {
  anthropicCatalog,
  createCatalogReader,
  createProtocolRegistry,
  discoverRouteModels,
  geminiCatalog,
  matchOpenRouterModels,
  newApiCatalog,
  openAiCatalog,
  openRouterCatalog,
  protocolRegistry,
  resolveModelRoutes,
  type ConnectionProviderSource,
} from "../../src/internal.js";

describe("catalog protocol feature", () => {
  it("exposes all built-in catalogs through protocolRegistry and rejects unknown IDs", () => {
    expect(protocolRegistry.findFamilyCatalog("openai")).toBe(openAiCatalog);
    expect(protocolRegistry.findFamilyCatalog("anthropic")).toBe(anthropicCatalog);
    expect(protocolRegistry.findFamilyCatalog("gemini")).toBe(geminiCatalog);
    expect(protocolRegistry.findCatalog("new-api")).toBe(newApiCatalog);
    expect(protocolRegistry.findCatalog("openrouter")).toBe(openRouterCatalog);
    expect(protocolRegistry.findCatalog("qianwen-token-plan")).toMatchObject({
      auth: "anonymous",
      scope: "provider-site",
      authoritativeMembership: false,
      source: "qianwen-catalog",
    });
    expect(protocolRegistry.list("catalog")).toHaveLength(7);
    expect(
      protocolRegistry.supportedEndpoints({ operation: "chat", family: "openai" }),
    ).toEqual(["openai-chat", "openai-responses"]);
    expect(() => protocolRegistry.resolveCatalog("grok-video")).toThrow(
      expect.objectContaining({ code: "capability-unavailable" }),
    );
  });

  it("enforces entry kind checks inside OpenAI and Anthropic catalog protocols", () => {
    expect(() =>
      openAiCatalog.parsePage({
        data: [{ id: "bad", object: "assistant" }],
        has_more: false,
      }),
    ).toThrow(expect.objectContaining({ code: "upstream" }));
    expect(() =>
      anthropicCatalog.parsePage({
        data: [{ id: "bad", type: "tool" }],
        has_more: false,
      }),
    ).toThrow(expect.objectContaining({ code: "upstream" }));
    expect(() =>
      openAiCatalog.parsePage({ data: [{ id: "ok", object: "model" }], has_more: false }),
    ).not.toThrow();
    expect(() =>
      anthropicCatalog.parsePage({
        data: [{ id: "ok", type: "model" }],
        has_more: false,
      }),
    ).not.toThrow();
  });

  it("deduplicates concurrent reads, respects maxAgeMs and allowStale, and rejects duplicates", async () => {
    const reader = createCatalogReader(openRouterCatalog);
    const payload = (ids: string[]) => Response.json({ data: ids.map(id => ({ id })) });
    let resolveFirst!: (response: Response) => void;
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockImplementationOnce(
        () =>
          new Promise<Response>(resolve => {
            resolveFirst = resolve;
          }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(payload(["dup", "dup"]));

    const p1 = reader.read({ fetch }, null);
    const p2 = reader.read({ fetch }, null);
    expect(fetch).toHaveBeenCalledTimes(1);
    resolveFirst(payload(["model-a"]));
    const [s1, s2] = await Promise.all([p1, p2]);
    expect(s1.revision).toBe(s2.revision);
    expect(s1.stale).toBe(false);

    // Within maxAgeMs, cached snapshot is returned without hitting fetch.
    const cached = await reader.read({ fetch }, null, undefined, { maxAgeMs: 60_000 });
    expect(cached.revision).toBe(s1.revision);
    expect(fetch).toHaveBeenCalledTimes(1);

    // On failure, allowStale returns the previous complete snapshot flagged stale.
    const stale = await reader.read({ fetch }, null);
    expect(stale.stale).toBe(true);
    expect(stale.revision).toBe(s1.revision);

    // allowStale: false surfaces the upstream failure.
    await expect(
      reader.read({ fetch }, null, undefined, { allowStale: false }),
    ).rejects.toThrow("503");

    // Duplicate model IDs fail the read without corrupting the last complete snapshot.
    await expect(
      reader.read({ fetch }, null, undefined, { allowStale: false }),
    ).rejects.toMatchObject({ code: "upstream" });
  });

  it("matches OpenRouter models by exact ID, canonical_slug, namespace, and alias", async () => {
    const reader = createCatalogReader(openRouterCatalog);
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(
      Response.json({
        data: [
          {
            id: "anthropic/claude-sonnet-4.5",
            canonical_slug: "anthropic/claude-sonnet-4.5-rev",
          },
          {
            id: "anthropic/claude-sonnet-4.5:free",
            canonical_slug: "anthropic/claude-sonnet-4.5-rev",
          },
          { id: "deepseek/deepseek-chat" },
        ],
      }),
    );
    const snapshot = await reader.read({ fetch }, null);
    expect(
      matchOpenRouterModels(snapshot.models, "anthropic/claude-sonnet-4.5"),
    ).toHaveLength(1);
    expect(
      matchOpenRouterModels(snapshot.models, "anthropic/claude-sonnet-4.5-rev"),
    ).toHaveLength(2);
    expect(
      matchOpenRouterModels(snapshot.models, "claude-sonnet-4-5", "anthropic"),
    ).toHaveLength(1);
    expect(
      matchOpenRouterModels(snapshot.models, "deepseek-chat", "deepseek"),
    ).toHaveLength(1);
    expect(
      matchOpenRouterModels(snapshot.models, "unknown-model", "deepseek"),
    ).toHaveLength(0);
  });

  it("runs a custom family CatalogProtocol with its own page shape and cursor key without changing discovery", async () => {
    const fictionalFamily: NativeFamily = {
      family: "openai",
      versionHeaders: () => ({}),
      readErrorType: () => undefined,
      formatError: detail => ({ error: detail }),
    };
    const fictionalCatalog: CatalogProtocol<DiscoveredModel, undefined> = {
      auth: "account-key",
      scope: "protocol-family",
      authoritativeMembership: true,
      protocol: "openai",
      source: "openai",
      family: "openai",
      maxBytes: 1024 * 1024,
      page: cursor => {
        const query: Record<string, string> = cursor ? { page_token: cursor } : {};
        return { relativePath: "models", query };
      },
      parsePage(raw) {
        const body = raw as { items: unknown[]; next?: string };
        return {
          entries: body.items,
          hasMore: Boolean(body.next),
          ...(body.next ? { cursor: body.next } : {}),
          data: undefined,
        };
      },
      parseModel(entry) {
        const row = entry as { code: string };
        return {
          source: "openai",
          modelId: row.code,
          displayName: "Custom " + row.code,
          facts: {},
          prices: [],
        };
      },
    };
    const customRegistry = createProtocolRegistry(
      [],
      [
        fictionalFamily,
        {
          family: "anthropic",
          versionHeaders: () => ({}),
          readErrorType: () => undefined,
          formatError: d => ({ error: d }),
        },
        {
          family: "gemini",
          versionHeaders: () => ({}),
          readErrorType: () => undefined,
          formatError: d => ({ error: d }),
        },
      ],
      [fictionalCatalog, anthropicCatalog, geminiCatalog],
    );
    const account: Account = {
      id: "acc-1",
      provider: "custom-fictional",
      offeringId: "main",
      authMethod: "api-key",
      stableIdentity: "local",
      displayName: "Fictional",
      maskedIdentifier: "***",
      enabled: true,
      credentialState: "available",
      publicMetadata: { credentialBindingRevision: "rev" },
      createdAt: "2026-01-01",
      updatedAt: "2026-01-01",
    };
    const envelope: CredentialEnvelope = {
      version: 1,
      accountId: account.id,
      provider: account.provider,
      authMethod: "api-key",
      expiresAt: null,
      secrets: { apiKey: "fictional-key" },
      credentialBindingRevision: "rev",
    };
    const source: ConnectionProviderSource = {
      routes: () => [
        {
          protocol: "openai-chat",
          baseUrl: "https://fictional.invalid/v1",
          protocolVersion: null,
          bindingRevision: "b1",
        },
      ],
      templateKind: () => "generic",
    };
    const [route] = resolveModelRoutes(account, envelope, source);
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ items: [{ code: "m1" }], next: "tok-2" }))
      .mockResolvedValueOnce(Response.json({ items: [{ code: "m2" }] }));

    const result = await discoverRouteModels(
      { fetch },
      account,
      envelope,
      route,
      undefined,
      source,
      "family",
      undefined,
      undefined,
      undefined,
      customRegistry,
    );
    expect(result.map(m => m.modelId)).toEqual(["m1", "m2"]);
    expect(String(fetch.mock.calls[1]![0])).toBe(
      "https://fictional.invalid/v1/models?page_token=tok-2",
    );
  });
});
