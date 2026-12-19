import {
  modelEndpointDescriptor,
  protocolFamilyDescriptors,
  type EndpointProtocol,
  type ProtocolFamily,
} from "@astra-conductor/contract/common";
import { describe, expect, it } from "vitest";
import {
  assertDistinctNativeRoutes,
  createProtocolRegistry,
  type ProtocolRegistry,
} from "../../src/protocols/registry.js";
import type {
  CatalogProtocol,
  CatalogProtocolId,
  ChatProtocol,
  NativeFamily,
  NativeTarget,
} from "../../src/protocols/types.js";
import { chatModel, chatSamples, proxyPrefix, sampleProtocols } from "./samples.js";

const target: NativeTarget = Object.freeze({ relativePath: "fictional", query: {} });

function endpoint(protocol: EndpointProtocol): ChatProtocol {
  return {
    protocol,
    encode: () => ({
      relativePath: target.relativePath,
      body: {},
      headers: {},
      query: {},
    }),
    parse: () => ({ model: "fictional", stream: false }),
    restore: body => body,
    validate() {},
    target: () => target,
  };
}

function family(name: ProtocolFamily): NativeFamily {
  return {
    family: name,
    versionHeaders: () => ({}),
    readErrorType: () => undefined,
    formatError: detail => ({ error: detail }),
  };
}

function familyCatalog(name: ProtocolFamily, path = "models"): CatalogProtocol {
  return {
    protocol: name,
    auth: "account-key",
    scope: "protocol-family",
    authoritativeMembership: true,
    source: name as CatalogProtocol["source"],
    family: name,
    maxBytes: 1024 * 1024,
    page: cursor => {
      const query: Record<string, string> = cursor ? { cursor } : {};
      return { relativePath: path, query };
    },
    parsePage: () => ({ entries: [], hasMore: false, data: undefined }),
    parseModel: entry => entry,
  };
}

function anonymousCatalog(
  protocol: CatalogProtocolId,
  overrides: Partial<CatalogProtocol> = {},
): CatalogProtocol {
  return {
    protocol,
    auth: "anonymous",
    scope: "provider-site",
    authoritativeMembership: false,
    source: protocol === "new-api" ? "site-catalog" : "openrouter-catalog",
    maxBytes: 1024 * 1024,
    page: () => ({ relativePath: "catalog", query: {} }),
    parsePage: () => ({ entries: [], hasMore: false, data: undefined }),
    parseModel: entry => entry,
    ...overrides,
  };
}

const endpoints = sampleProtocols.map(endpoint);
const families = (["openai", "anthropic", "gemini"] as const).map(name => family(name));
const catalogs = [
  ...(["openai", "anthropic", "gemini"] as const).map(name => familyCatalog(name)),
  anonymousCatalog("new-api"),
  anonymousCatalog("openrouter", { root: "https://openrouter.example/api/v1" }),
];
const compose = (
  nextEndpoints = endpoints,
  nextFamilies = families,
  nextCatalogs = catalogs,
): ProtocolRegistry => createProtocolRegistry(nextEndpoints, nextFamilies, nextCatalogs);

describe("protocol registry composition", () => {
  it("resolves chat endpoints, families, and catalogs through named and feature-indexed APIs", () => {
    const registry = compose();
    const chat = registry.resolveNativeChat("openai-chat");
    const responses = registry.resolveNativeChat("openai-responses");
    expect(chat.family).toBe(responses.family);
    expect(chat.descriptor).toBe(modelEndpointDescriptor("openai-chat"));
    expect(chat.endpoint).toBe(endpoints[0]);
    expect(registry.resolveNativeChat("gemini-generate-content").family.family).toBe(
      "gemini",
    );
    expect(registry.findNativeFamily("anthropic")).toBe(families[1]);

    expect(registry.list("chat")).toHaveLength(4);
    expect(registry.list("catalog").map(c => c.protocol)).toEqual([
      "openai",
      "anthropic",
      "gemini",
      "new-api",
      "openrouter",
    ]);
    expect(registry.find("chat", "openai-chat")).toBe(chat);
    expect(registry.resolve("chat", "anthropic-messages").protocol).toBe(
      "anthropic-messages",
    );
    expect(registry.find("catalog", "new-api")?.source).toBe("site-catalog");
    expect(registry.resolve("catalog", "openrouter").root).toBe(
      "https://openrouter.example/api/v1",
    );
    expect(registry.findFamilyCatalog("gemini")?.protocol).toBe("gemini");
    expect(registry.findCatalog("new-api")?.source).toBe("site-catalog");
    expect(registry.resolveCatalog("openrouter").protocol).toBe("openrouter");

    expect(registry.supportedEndpoints()).toEqual([...sampleProtocols]);
    expect(registry.supportedEndpoints({ operation: "chat", family: "openai" })).toEqual([
      "openai-chat",
      "openai-responses",
    ]);
    expect(registry.supportedEndpoints({ family: "gemini" })).toEqual([
      "gemini-generate-content",
    ]);
    expect(registry.supportedEndpoints({ operation: "embeddings" })).toEqual([]);
  });

  it("never falls back from an unregistered protocol or catalog to another implementation", () => {
    const registry = compose();
    for (const protocol of [
      "openai-batch",
      "openai-embeddings",
      "jev-decision",
    ] as const) {
      expect(registry.findNativeChat(protocol)).toBeUndefined();
      expect(() => registry.resolveNativeChat(protocol)).toThrow(
        expect.objectContaining({ code: "capability-unavailable" }),
      );
      expect(() => registry.resolve("chat", protocol)).toThrow(
        expect.objectContaining({ code: "capability-unavailable" }),
      );
    }
    expect(registry.findCatalog("missing" as CatalogProtocolId)).toBeUndefined();
    expect(() => registry.resolveCatalog("missing" as CatalogProtocolId)).toThrow(
      expect.objectContaining({ code: "capability-unavailable" }),
    );
    expect(() => registry.resolve("catalog", "missing" as CatalogProtocolId)).toThrow(
      expect.objectContaining({ code: "capability-unavailable" }),
    );
  });

  it("fails before serving on duplicate, missing or mismatched implementations", () => {
    expect(() => compose([...endpoints, endpoint("openai-chat")])).toThrow(
      /Duplicate chat endpoint implementation: openai-chat/,
    );
    expect(() => compose(endpoints, families.slice(1), catalogs.slice(1))).toThrow(
      /no implementation for family openai/,
    );
    // Batch shares the chat operation but is hidden; embeddings belong to an open family.
    expect(() => compose([...endpoints, endpoint("openai-batch")])).toThrow(
      /must be an executable chat POST with JSON input/,
    );
    expect(() => compose([...endpoints, endpoint("openai-embeddings")])).toThrow(
      /must be an executable chat POST with JSON input/,
    );
    expect(() =>
      compose([...endpoints, endpoint("fictional-chat" as EndpointProtocol)]),
    ).toThrow(/has no public endpoint descriptor/);
    expect(() => compose(endpoints, [...families, family("openai")])).toThrow(
      /Duplicate protocol family implementation: openai/,
    );
    expect(() =>
      compose(endpoints, [...families, family("fictional" as ProtocolFamily)]),
    ).toThrow(/Unknown protocol family implementation/);
  });

  it("enforces catalog consistency with public family descriptors", () => {
    expect(() => compose(endpoints, families, catalogs.slice(1))).toThrow(
      /Protocol family openai requires a catalog protocol/,
    );
    expect(() =>
      compose(
        endpoints,
        [...families, family("grok-video")],
        [...catalogs, familyCatalog("grok-video")],
      ),
    ).toThrow(/Protocol family grok-video does not declare a native catalog/);
    expect(() =>
      compose(endpoints, families, [
        familyCatalog("openai", "wrong-path"),
        ...catalogs.slice(1),
      ]),
    ).toThrow(/home path does not match family catalogPath models/);
    expect(() =>
      compose(endpoints, families, [
        ...catalogs.slice(0, 4),
        anonymousCatalog("openrouter", {
          family: "openai",
          root: "https://openrouter.example/api/v1",
        }),
      ]),
    ).toThrow(/Anonymous catalog protocol openrouter must not declare a family/);
    expect(() =>
      compose(endpoints, families, [...catalogs, anonymousCatalog("new-api")]),
    ).toThrow(/Duplicate catalog protocol implementation: new-api/);
    expect(() =>
      compose(endpoints, families, [
        { ...familyCatalog("openai"), maxBytes: 0 },
        ...catalogs.slice(1),
      ]),
    ).toThrow(/invalid maxBytes/);
    expect(() =>
      compose(endpoints, families, [
        ...catalogs.slice(0, 4),
        anonymousCatalog("openrouter", { defaultTimeoutMs: 0 }),
      ]),
    ).toThrow(/invalid defaultTimeoutMs/);
    expect(() => compose(endpoints, [...families.slice(1)], [...catalogs])).toThrow(
      /Catalog protocol openai has no implementation for family openai/,
    );
    expect(() =>
      compose(endpoints, [
        ...families.slice(1),
        { ...family("openai"), versionHeader: "invalid header" },
      ]),
    ).toThrow(/invalid version header/);
  });

  it("rejects a nativeDisable that is not a safe dot path", () => {
    for (const field of [
      "",
      ".effort",
      "reasoning..effort",
      "constructor.prototype",
      "a".repeat(129),
    ]) {
      expect(() =>
        compose([
          { ...endpoint("openai-chat"), nativeDisable: { field, value: "none" } },
        ]),
      ).toThrow(/invalid nativeDisable path/);
    }
    expect(() =>
      compose([
        {
          ...endpoint("openai-chat"),
          nativeDisable: { field: "reasoning.effort", value: "none" },
        },
      ]),
    ).not.toThrow();
  });
});

describe("native route mounts", () => {
  const post = (path: string) => ({ method: "POST", path });
  it("treats dynamic segments that differ only by name as the same mount", () => {
    expect(() =>
      assertDistinctNativeRoutes([
        post("/gemini/v1beta/models/:modelAction"),
        post("/gemini/v1beta/models/:action"),
      ]),
    ).toThrow(/Native routes overlap/);
    expect(() =>
      assertDistinctNativeRoutes([
        post("/openai/v1/chat/completions"),
        { method: "post", path: "/openai/v1/chat/completions" },
      ]),
    ).toThrow(/Native routes overlap/);
    expect(() =>
      assertDistinctNativeRoutes([
        post("/openai/v1/chat/completions"),
        { method: "GET", path: "/openai/v1/chat/completions" },
        post("/gemini/v1beta/models/:modelAction"),
        post("/gemini/v1beta/models/:model/other"),
      ]),
    ).not.toThrow();
  });
});

describe("protocol samples", () => {
  it("derive their paths from the public descriptors", () => {
    for (const protocol of sampleProtocols) {
      const descriptor = modelEndpointDescriptor(protocol);
      const sample = chatSamples[protocol];
      const root =
        proxyPrefix +
        "/" +
        descriptor.protocolFamily +
        protocolFamilyDescriptors[descriptor.protocolFamily].nativeVersionPath;
      const relative = descriptor.relativePath.replace(
        "{model}",
        encodeURIComponent(chatModel.upstream),
      );
      expect(sample.upstreamPath, protocol).toBe(relative);
      expect(sample.path, protocol).toBe(root + "/" + relative);
    }
    expect(chatSamples["gemini-generate-content"].streamPath).toBe(
      proxyPrefix +
        "/gemini/v1beta/models/" +
        chatModel.local +
        ":streamGenerateContent?alt=sse",
    );
    expect(chatSamples["gemini-generate-content"].upstreamStreamPath).toBe(
      "models/team%2Fflash:streamGenerateContent?alt=sse",
    );
  });
});
