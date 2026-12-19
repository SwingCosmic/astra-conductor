import { describe, it, expect, vi } from "vitest";
import {
  type Account,
  type CredentialEnvelope,
  type ConnectionProviderSource,
  type ProviderOfferingModelPolicy,
  CatalogReaderPool,
  createProtocolRegistry,
  discoverAccountCatalog,
  protocolRegistry,
  resolveExpectedCatalogSources,
  resolveModelRoutes,
  openRouterCatalog,
  openAiCatalog,
} from "../../src/internal.js";

const account: Account = {
  id: "local",
  provider: "custom-site",
  offeringId: "main",
  authMethod: "api-key",
  stableIdentity: "local",
  displayName: "Site",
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
  secrets: { apiKey: "fixture-secret" },
  credentialBindingRevision: "rev",
};
const root = "https://site.invalid/v1";
const source: ConnectionProviderSource = {
  routes: () => [
    {
      protocol: "openai-chat",
      baseUrl: root,
      protocolVersion: null,
      bindingRevision: "b1",
    },
  ],
  templateKind: () => "generic",
};
const routes = resolveModelRoutes(account, envelope, source);
const family = protocolRegistry.findNativeFamily("openai")!;
const readers = new CatalogReaderPool(
  createProtocolRegistry(
    [],
    [family],
    [
      openAiCatalog,
      {
        ...openRouterCatalog,
        protocol: "fictional",
        root,
        page: () => ({ relativePath: "public", query: {} }),
      },
      {
        ...protocolRegistry.resolve("catalog", "openrouter-key"),
        protocol: "fictional-key",
        root,
      },
    ],
  ),
);
const fetch = vi.fn<typeof globalThis.fetch>();
function refresh(siteKeyCatalog?: string) {
  const policy: ProviderOfferingModelPolicy = {
    offeringId: "main",
    discovery: { kind: "relay", publicCatalog: "fictional", siteKeyCatalog },
  };
  return discoverAccountCatalog(
    { fetch },
    account,
    routes,
    policy,
    readers,
    fn => fn(envelope),
    undefined,
    source,
  );
}
describe("account discovery", () => {
  it("skips unbound and excluded families", () => {
    expect(
      resolveExpectedCatalogSources(
        account,
        [
          ...routes,
          { ...routes[0], protocol: "anthropic-messages", protocolFamily: "anthropic" },
          {
            ...routes[0],
            protocol: "gemini-generate-content",
            protocolFamily: "gemini",
            familyCatalog: "none",
          },
        ],
        {
          offeringId: "main",
          discovery: { kind: "publisher", skipCatalogFamilies: ["anthropic"] },
        },
      ),
    ).toEqual(["openai"]);
  });
  it("uses injected public metadata with either key strategy, never caches membership", async () => {
    let ids = ["visible", "key-only"];
    let status = 200;
    fetch.mockImplementation(async (url, init) => {
      const isPublic = String(url).endsWith("/public");
      expect(new Headers(init?.headers).has("authorization")).toBe(!isPublic);
      if (isPublic)
        return Response.json(
          { data: [{ id: "visible" }, { id: "private" }] },
          { status },
        );
      return Response.json({ data: ids.map(id => ({ id })) });
    });
    for (const key of [undefined, "fictional-key"]) {
      const { batches } = await refresh(key);
      expect(batches.map(b => b.entries.map(m => m.modelId))).toEqual([ids, ["visible"]]);
    }
    ids = ["key-only"];
    status = 503;
    const stale = await refresh("fictional-key");
    expect(stale.batches[0].entries).toMatchObject([
      { modelId: "key-only", metadataUnavailable: true },
    ]);
    expect(stale.batches[1].entries).toEqual([]);
    ids = ["fixture-secret"];
    expect((await refresh("fictional-key")).batches).toEqual([]);
  });
});
