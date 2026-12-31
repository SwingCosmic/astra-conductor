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
import { anthropicMessagesEndpoint } from "./anthropic/messages/index.js";
import { geminiCatalog } from "./gemini/catalog.js";
import { geminiFamily } from "./gemini/family.js";
import { geminiGenerateContentEndpoint } from "./gemini/generate-content/index.js";
import { newApiCatalog } from "./new-api/catalog.js";
import { openAiCatalog } from "./openai/catalog.js";
import { openAiChatEndpoint } from "./openai/chat/index.js";
import { openAiFamily } from "./openai/family.js";
import { openAiResponsesEndpoint } from "./openai/responses/index.js";
import { openRouterKeyCatalog } from "./openrouter/key-catalog.js";
import { openRouterCatalog } from "./openrouter/catalog.js";
import { qianwenCatalog } from "./qianwen/catalog.js";
import { createTranslators } from "./translation/translator.js";
import type { ChatProtocolTranslator } from "./translation/types.js";
import type {
  CatalogProtocol,
  CatalogProtocolId,
  CatalogProtocolMeta,
  ChatEndpointModule,
  ChatProtocol,
  EndpointFilter,
  FamilyCatalogProtocol,
  NativeChatEntry,
  NativeFamily,
  OperationImplementation,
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
  /** The registered bidirectional chat translator, or undefined when absent. */
  findChatTranslator(protocol: EndpointProtocol): ChatProtocolTranslator | undefined;
  /** Resolves a registered bidirectional chat translator or throws `capability-unavailable`. */
  resolveChatTranslator(protocol: EndpointProtocol): ChatProtocolTranslator;
  findNativeFamily(family: ProtocolFamily): NativeFamily | undefined;
  /** Every registered family, in composition order. */
  nativeFamilies(): readonly NativeFamily[];
  /** Native protocol-level catalog for a family, when registered. */
  findFamilyCatalog(family: ProtocolFamily): FamilyCatalogProtocol | undefined;
  catalogMetadata(source: string): CatalogProtocolMeta | undefined;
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
    value.split(".").every(key => key && !protoKeys.has(key))
  );
}

/**
 * Validate catalog metadata and executable features against their public descriptors at startup.
 */
export function createProtocolRegistry(
  endpoints: readonly ChatProtocol[],
  families: readonly NativeFamily[],
  catalogs: readonly CatalogProtocol[] = [],
  operations: readonly OperationImplementation[] = [],
  chatTranslators: readonly ChatProtocolTranslator[] = [],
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
      throw new Error(
        `Protocol family ${family.family} declares an invalid version header`,
      );
    }
    familyImplementations.set(family.family, family);
  }

  const catalogById = new Map<CatalogProtocolId, CatalogProtocol>();
  const catalogSources = new Map<string, CatalogProtocol>();
  const catalogByFamily = new Map<ProtocolFamily, FamilyCatalogProtocol>();
  for (const catalog of catalogs) {
    if (catalogById.has(catalog.protocol)) {
      throw new Error(
        `Duplicate catalog protocol implementation: ${String(catalog.protocol)}`,
      );
    }
    if (!Number.isSafeInteger(catalog.maxBytes) || catalog.maxBytes <= 0) {
      throw new Error(
        `Catalog protocol ${catalog.protocol} declares an invalid maxBytes`,
      );
    }
    if (
      catalog.defaultTimeoutMs !== undefined &&
      (!Number.isFinite(catalog.defaultTimeoutMs) || catalog.defaultTimeoutMs <= 0)
    ) {
      throw new Error(
        `Catalog protocol ${catalog.protocol} declares an invalid defaultTimeoutMs`,
      );
    }
    if (catalog.root !== undefined) {
      parseHttpBaseUrl(catalog.root, `catalog.${catalog.protocol}.root`);
    }
    if (catalog.family && catalog.auth === "anonymous")
      throw new Error(
        "Anonymous catalog protocol " + catalog.protocol + " must not declare a family",
      );
    if (
      (catalog.scope === "protocol-family") !== (catalog.family !== undefined) ||
      (catalog.auth === "account-key") !== catalog.authoritativeMembership ||
      (catalog.family !== undefined && catalog.auth !== "account-key")
    )
      throw new Error("Invalid catalog metadata: " + catalog.protocol);
    const prior = catalogSources.get(catalog.source);
    if (
      prior &&
      (prior.auth !== catalog.auth ||
        prior.scope !== catalog.scope ||
        prior.family !== catalog.family)
    )
      throw new Error("Conflicting catalog source metadata: " + catalog.source);
    catalogSources.set(catalog.source, catalog);
    if (catalog.family !== undefined) {
      if (catalog.root !== undefined) {
        throw new Error(
          `Anonymous catalog protocol ${catalog.protocol} must not declare a family`,
        );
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
        throw new Error(
          `Protocol family ${catalog.family} does not declare a native catalog`,
        );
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
      throw new Error(
        `Chat endpoint ${String(protocol)} has no public endpoint descriptor`,
      );
    }
    if (
      descriptor.operation !== "chat" ||
      !descriptor.chatExecutable ||
      descriptor.method !== "POST" ||
      !descriptor.bodyEncodings.includes("json")
    ) {
      throw new Error(
        `Chat endpoint ${protocol} must be an executable chat POST with JSON input`,
      );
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

  const implementations = new Map<EndpointProtocol, OperationImplementation>();
  for (const endpoint of operations) {
    const { protocol, feature } = endpoint;
    if (entries.has(protocol) || implementations.has(protocol))
      throw new Error("Duplicate endpoint implementation: " + protocol);
    const descriptor = modelEndpointDescriptor(protocol);
    if (!familyImplementations.has(descriptor.protocolFamily))
      throw new Error("Missing protocol family for " + protocol);
    const valid =
      feature === "async-task"
        ? descriptor.result === "task"
        : feature === "media"
          ? ["image-generation", "audio-speech", "audio-transcription"].includes(
              descriptor.operation,
            ) &&
            endpoint.encodings.length > 0 &&
            endpoint.encodings.every(e => descriptor.bodyEncodings.includes(e)) &&
            endpoint.responseTypes.length > 0 &&
            endpoint.responseTypes.every(
              type =>
                type === "application/json" ||
                /^(audio|image|video|application)\/[a-z0-9.+-]+$/.test(type),
            )
          : ["embeddings", "rerank", "decision"].includes(descriptor.operation) &&
            descriptor.bodyEncodings.includes("json");
    if (!valid) throw new Error("Incompatible protocol feature: " + protocol);
    implementations.set(protocol, endpoint);
  }
  const supported = [...entries.keys(), ...implementations.keys()].map(protocol => ({
    protocol,
    feature: implementations.get(protocol)?.feature ?? "chat",
    descriptor: modelEndpointDescriptor(protocol),
  }));
  const registeredFamilies = Object.freeze([...familyImplementations.values()]);
  const registeredChats = Object.freeze([...entries.values()]);
  const registeredCatalogs = Object.freeze([...catalogById.values()]);

  const translatorByProtocol = new Map<EndpointProtocol, ChatProtocolTranslator>();
  for (const translator of chatTranslators) {
    if (translatorByProtocol.has(translator.protocol)) {
      throw new Error(
        `Duplicate chat translator implementation: ${String(translator.protocol)}`,
      );
    }
    if (!entries.has(translator.protocol)) {
      throw new Error(
        `Chat translator ${translator.protocol} has no registered chat endpoint`,
      );
    }
    translatorByProtocol.set(translator.protocol, translator);
  }

  const resolveNativeChat = (protocol: EndpointProtocol): NativeChatEntry => {
    const entry = entries.get(protocol);
    if (!entry) {
      throw new AppError("capability-unavailable", "所选路由没有已登记的聊天端点实现");
    }
    return entry;
  };
  const resolveChatTranslator = (protocol: EndpointProtocol): ChatProtocolTranslator => {
    const translator = translatorByProtocol.get(protocol);
    if (!translator) {
      throw new AppError("capability-unavailable", "所选协议没有已登记的双向聊天翻译器");
    }
    return translator;
  };
  const resolveCatalog = (protocol: CatalogProtocolId): CatalogProtocol => {
    const entry = catalogById.get(protocol);
    if (!entry) {
      throw new AppError(
        "capability-unavailable",
        `未登记的目录协议实现：${String(protocol)}`,
      );
    }
    return entry;
  };

  const features = {
    chat: registeredChats,
    catalog: registeredCatalogs,
    "json-sync": Object.freeze(operations.filter(e => e.feature === "json-sync")),
    media: Object.freeze(operations.filter(e => e.feature === "media")),
    "async-task": Object.freeze(operations.filter(e => e.feature === "async-task")),
  };
  function list<K extends ProtocolFeatureKind>(
    kind: K,
  ): readonly ProtocolFeatureMap[K]["entry"][] {
    return features[kind] as readonly ProtocolFeatureMap[K]["entry"][];
  }

  function find<K extends ProtocolFeatureKind>(
    kind: K,
    key: ProtocolFeatureMap[K]["key"],
  ): ProtocolFeatureMap[K]["entry"] | undefined {
    if (kind === "catalog") return catalogById.get(key);
    const protocol = key as EndpointProtocol;
    if (kind === "chat") return entries.get(protocol);
    const impl = implementations.get(protocol);
    return impl?.feature === kind ? impl : undefined;
  }
  function resolve<K extends ProtocolFeatureKind>(
    kind: K,
    key: ProtocolFeatureMap[K]["key"],
  ): ProtocolFeatureMap[K]["entry"] {
    if (kind === "catalog") return resolveCatalog(key);
    if (kind === "chat") return resolveNativeChat(key as EndpointProtocol);
    const found = find(kind, key);
    if (!found) throw new AppError("capability-unavailable", "未登记的协议实现：" + key);
    return found;
  }

  const registry: ProtocolRegistry = {
    list,
    find,
    resolve,
    supportedEndpoints(filter) {
      return supported
        .filter(
          entry =>
            (!filter?.feature || entry.feature === filter.feature) &&
            (!filter?.operation || entry.descriptor.operation === filter.operation) &&
            (!filter?.family || entry.descriptor.protocolFamily === filter.family),
        )
        .map(entry => entry.protocol);
    },
    findNativeChat: protocol => entries.get(protocol),
    resolveNativeChat,
    findChatTranslator: protocol => translatorByProtocol.get(protocol),
    resolveChatTranslator,
    findNativeFamily: family => familyImplementations.get(family),
    nativeFamilies: () => registeredFamilies,
    findFamilyCatalog: family => catalogByFamily.get(family),
    catalogMetadata: source => catalogSources.get(source),
    findCatalog: protocol => catalogById.get(protocol),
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

const chatEndpoints: readonly ChatEndpointModule[] = [
  openAiChatEndpoint,
  openAiResponsesEndpoint,
  anthropicMessagesEndpoint,
  geminiGenerateContentEndpoint,
];
const chatTranslators = createTranslators(
  chatEndpoints.flatMap(({ protocol, translator }) => {
    if (!translator) return [];
    if (translator.protocol !== protocol.protocol)
      throw new Error("Mismatched translator for " + protocol.protocol);
    return [translator];
  }),
);

/** The production composition: every standard chat endpoint, family, and catalog protocol. */
export const protocolRegistry: ProtocolRegistry = createProtocolRegistry(
  chatEndpoints.map(endpoint => endpoint.protocol),
  [openAiFamily, anthropicFamily, geminiFamily],
  [
    openAiCatalog,
    anthropicCatalog,
    geminiCatalog,
    newApiCatalog,
    openRouterCatalog,
    openRouterKeyCatalog,
    qianwenCatalog,
  ],
  [],
  chatTranslators,
);
