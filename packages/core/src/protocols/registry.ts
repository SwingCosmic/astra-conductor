import {
  modelEndpointDescriptor,
  parseHttpBaseUrl,
  protocolFamilyDescriptors,
  protocolFamilies,
  type EndpointProtocol,
  type ProtocolFamily,
} from "@astra-conductor/contract/common";
import { AppError } from "../errors.js";
import { anthropicCatalog } from "./anthropic/catalog.js";
import { anthropicFamily } from "./anthropic/family.js";
import { anthropicMessages } from "./anthropic/messages.js";
import { geminiCatalog } from "./gemini/catalog.js";
import { geminiFamily } from "./gemini/family.js";
import { geminiGenerateContent } from "./gemini/generate-content.js";
import { newApiCatalog } from "./new-api/catalog.js";
import { openAiCatalog } from "./openai/catalog.js";
import { openAiChat } from "./openai/chat.js";
import { openAiFamily } from "./openai/family.js";
import { openAiResponses } from "./openai/responses.js";
import { openRouterCatalog } from "./openrouter/catalog.js";
import type {
  CatalogProtocol,
  CatalogProtocolId,
  ChatProtocol,
  EndpointFilter,
  FamilyCatalogProtocol,
  NativeChatEntry,
  NativeFamily,
  ProtocolFeatureKind,
  ProtocolFeatureMap,
} from "./types.js";

export interface ProtocolRegistry {
  list<K extends ProtocolFeatureKind>(kind: K): readonly ProtocolFeatureMap[K]["entry"][];
  find<K extends ProtocolFeatureKind>(
    kind: K,
    key: ProtocolFeatureMap[K]["key"],
  ): ProtocolFeatureMap[K]["entry"] | undefined;
  resolve<K extends ProtocolFeatureKind>(
    kind: K,
    key: ProtocolFeatureMap[K]["key"],
  ): ProtocolFeatureMap[K]["entry"];
  supportedEndpoints(filter?: EndpointFilter): readonly EndpointProtocol[];
  /** The registered chat endpoint, or undefined when the protocol has no implementation. */
  findNativeChat(protocol: EndpointProtocol): NativeChatEntry | undefined;
  /** Resolves an entry the product opened explicitly. Never falls back to another endpoint. */
  resolveNativeChat(protocol: EndpointProtocol): NativeChatEntry;
  findNativeFamily(family: ProtocolFamily): NativeFamily | undefined;
  /** Every registered family, in composition order. */
  nativeFamilies(): readonly NativeFamily[];
  /** Native protocol-level catalog for a family, when registered. */
  findFamilyCatalog(family: ProtocolFamily): FamilyCatalogProtocol | undefined;
  /** Any registered catalog protocol by identifier. */
  findCatalog(protocol: CatalogProtocolId): CatalogProtocol | undefined;
  /** Resolves a registered catalog protocol or throws `capability-unavailable`. */
  resolveCatalog(protocol: CatalogProtocolId): CatalogProtocol;
}

const protoKeys = new Set(["__proto__", "prototype", "constructor"]);

function isDotPath(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= 128 &&
    value.split(".").every((key) => key && !protoKeys.has(key))
  );
}

/**
 * Composes chat endpoint, family, and catalog implementations before any request is served.
 * Duplicate keys, unknown descriptors, handlers that are not executable chat POST endpoints
 * with JSON input, missing families, and catalog rules that disagree with public descriptors
 * all fail here.
 */
export function createProtocolRegistry(
  endpoints: readonly ChatProtocol[],
  families: readonly NativeFamily[],
  catalogs: readonly CatalogProtocol[] = [],
): ProtocolRegistry {
  const familyImplementations = new Map<ProtocolFamily, NativeFamily>();
  for (const family of families) {
    if (!protocolFamilies.includes(family.family)) {
      throw new Error(`Unknown protocol family implementation: ${String(family.family)}`);
    }
    if (familyImplementations.has(family.family)) {
      throw new Error(`Duplicate protocol family implementation: ${family.family}`);
    }
    if (family.versionHeader && !/^[!-~]{1,64}$/.test(family.versionHeader)) {
      throw new Error(`Protocol family ${family.family} declares an invalid version header`);
    }
    familyImplementations.set(family.family, family);
  }

  const catalogById = new Map<CatalogProtocolId, CatalogProtocol>();
  const catalogByFamily = new Map<ProtocolFamily, FamilyCatalogProtocol>();
  for (const catalog of catalogs) {
    if (catalogById.has(catalog.protocol)) {
      throw new Error(`Duplicate catalog protocol implementation: ${String(catalog.protocol)}`);
    }
    if (!Number.isSafeInteger(catalog.maxBytes) || catalog.maxBytes <= 0) {
      throw new Error(`Catalog protocol ${catalog.protocol} declares an invalid maxBytes`);
    }
    if (
      catalog.defaultTimeoutMs !== undefined &&
      (!Number.isFinite(catalog.defaultTimeoutMs) || catalog.defaultTimeoutMs <= 0)
    ) {
      throw new Error(`Catalog protocol ${catalog.protocol} declares an invalid defaultTimeoutMs`);
    }
    if (catalog.root !== undefined) {
      parseHttpBaseUrl(catalog.root, `catalog.${catalog.protocol}.root`);
    }
    if (catalog.family !== undefined) {
      if (catalog.root !== undefined) {
        throw new Error(`Anonymous catalog protocol ${catalog.protocol} must not declare a family`);
      }
      if (!familyImplementations.has(catalog.family)) {
        throw new Error(
          `Catalog protocol ${catalog.protocol} has no implementation for family ${catalog.family}`,
        );
      }
      if (catalogByFamily.has(catalog.family)) {
        throw new Error(`Duplicate catalog protocol for family ${catalog.family}`);
      }
      const descriptor = protocolFamilyDescriptors[catalog.family];
      if (!descriptor.catalogPath) {
        throw new Error(`Protocol family ${catalog.family} does not declare a native catalog`);
      }
      if (catalog.page(null).relativePath !== descriptor.catalogPath) {
        throw new Error(
          `Catalog protocol ${catalog.protocol} home path does not match family catalogPath ${descriptor.catalogPath}`,
        );
      }
      catalogByFamily.set(catalog.family, catalog as FamilyCatalogProtocol);
    }
    catalogById.set(catalog.protocol, catalog);
  }

  for (const family of familyImplementations.values()) {
    const descriptor = protocolFamilyDescriptors[family.family];
    if (descriptor.catalogPath && !catalogByFamily.has(family.family)) {
      throw new Error(`Protocol family ${family.family} requires a catalog protocol`);
    }
  }

  const entries = new Map<EndpointProtocol, NativeChatEntry>();
  for (const endpoint of endpoints) {
    const protocol = endpoint.protocol;
    if (entries.has(protocol)) {
      throw new Error(`Duplicate chat endpoint implementation: ${String(protocol)}`);
    }
    let descriptor;
    try {
      descriptor = modelEndpointDescriptor(protocol);
    } catch {
      throw new Error(`Chat endpoint ${String(protocol)} has no public endpoint descriptor`);
    }
    if (
      descriptor.operation !== "chat" ||
      !descriptor.chatExecutable ||
      descriptor.method !== "POST" ||
      !descriptor.bodyEncodings.includes("json")
    ) {
      throw new Error(`Chat endpoint ${protocol} must be an executable chat POST with JSON input`);
    }
    const family = familyImplementations.get(descriptor.protocolFamily);
    if (!family) {
      throw new Error(
        `Chat endpoint ${protocol} has no implementation for family ${descriptor.protocolFamily}`,
      );
    }
    if (endpoint.nativeDisable && !isDotPath(endpoint.nativeDisable.field)) {
      throw new Error(`Chat endpoint ${protocol} declares an invalid nativeDisable path`);
    }
    entries.set(protocol, Object.freeze({ protocol, endpoint, descriptor, family }));
  }

  const registeredFamilies = Object.freeze([...familyImplementations.values()]);
  const registeredChats = Object.freeze([...entries.values()]);
  const registeredCatalogs = Object.freeze([...catalogById.values()]);

  const resolveNativeChat = (protocol: EndpointProtocol): NativeChatEntry => {
    const entry = entries.get(protocol);
    if (!entry) {
      throw new AppError("capability-unavailable", "所选路由没有已登记的聊天端点实现");
    }
    return entry;
  };
  const resolveCatalog = (protocol: CatalogProtocolId): CatalogProtocol => {
    const entry = catalogById.get(protocol);
    if (!entry) {
      throw new AppError("capability-unavailable", `未登记的目录协议实现：${String(protocol)}`);
    }
    return entry;
  };

  function list<K extends ProtocolFeatureKind>(kind: K): readonly ProtocolFeatureMap[K]["entry"][] {
    if (kind === "chat") return registeredChats as readonly ProtocolFeatureMap[K]["entry"][];
    return registeredCatalogs as readonly ProtocolFeatureMap[K]["entry"][];
  }

  function find<K extends ProtocolFeatureKind>(
    kind: K,
    key: ProtocolFeatureMap[K]["key"],
  ): ProtocolFeatureMap[K]["entry"] | undefined {
    if (kind === "chat") {
      return entries.get(key as EndpointProtocol) as ProtocolFeatureMap[K]["entry"] | undefined;
    }
    return catalogById.get(key as CatalogProtocolId) as ProtocolFeatureMap[K]["entry"] | undefined;
  }

  function resolve<K extends ProtocolFeatureKind>(
    kind: K,
    key: ProtocolFeatureMap[K]["key"],
  ): ProtocolFeatureMap[K]["entry"] {
    if (kind === "chat") {
      return resolveNativeChat(key as EndpointProtocol) as ProtocolFeatureMap[K]["entry"];
    }
    return resolveCatalog(key as CatalogProtocolId) as ProtocolFeatureMap[K]["entry"];
  }

  const registry: ProtocolRegistry = {
    list,
    find,
    resolve,
    supportedEndpoints(filter) {
      return registeredChats
        .filter(
          (entry) =>
            (!filter?.operation || entry.descriptor.operation === filter.operation) &&
            (!filter?.family || entry.descriptor.protocolFamily === filter.family),
        )
        .map((entry) => entry.protocol);
    },
    findNativeChat: (protocol) => entries.get(protocol),
    resolveNativeChat,
    findNativeFamily: (family) => familyImplementations.get(family),
    nativeFamilies: () => registeredFamilies,
    findFamilyCatalog: (family) => catalogByFamily.get(family),
    findCatalog: (protocol) => catalogById.get(protocol),
    resolveCatalog,
  };
  return Object.freeze(registry);
}

export interface NativeRoute {
  readonly method: string;
  readonly path: string;
}

/** Mounts that differ only in the names of dynamic segments would match the same request. */
export function assertDistinctNativeRoutes(routes: readonly NativeRoute[]): void {
  const seen = new Map<string, string>();
  for (const { method, path } of routes) {
    const key = method.toUpperCase() + " " + path.replace(/:[^/{}]+/g, ":param");
    const previous = seen.get(key);
    if (previous) throw new Error(`Native routes overlap: ${previous} and ${path}`);
    seen.set(key, path);
  }
}

/** The production composition: every standard chat endpoint, family, and catalog protocol. */
export const protocolRegistry: ProtocolRegistry = createProtocolRegistry(
  [openAiChat, openAiResponses, anthropicMessages, geminiGenerateContent],
  [openAiFamily, anthropicFamily, geminiFamily],
  [openAiCatalog, anthropicCatalog, geminiCatalog, newApiCatalog, openRouterCatalog],
);
