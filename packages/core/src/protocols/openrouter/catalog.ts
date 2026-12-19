import {
  modelModalities,
  modelTypeForOperation,
  type EndpointProtocol,
  type JsonValue,
  type ModelFacts,
  type ModelParameters,
  type ProviderOperation,
  type UpstreamEndpointDeclaration,
} from "@astra-conductor/contract/common";
import type { DiscoveredModel } from "../../providers/model-policy.js";
import { catalogLabel, catalogLabels, catalogRecord, invalidCatalog } from "../shared.js";
import type { CatalogProtocol } from "../types.js";
import { routerPrices, type OpenRouterSkippedItem } from "./pricing.js";

export const openRouterApiBase = "https://openrouter.ai/api/v1";
export const openRouterCatalogUrl = openRouterApiBase + "/models?output_modalities=all";

const paths = new Map<string, EndpointProtocol>([
  ["/api/v1/chat/completions", "openai-chat"],
  ["/api/v1/responses", "openai-responses"],
]);
const outputs = new Map<string, ProviderOperation>([
  ["text", "chat"],
  ["image", "image-generation"],
  ["video", "video-generation"],
  ["speech", "audio-speech"],
  ["audio", "audio-speech"],
  ["transcription", "audio-transcription"],
  ["embeddings", "embeddings"],
  ["rerank", "rerank"],
  ["decisions", "decision"],
]);
const modalities = new Map([
  ["speech", "audio"],
  ["transcription", "text"],
  ["embeddings", "vector"],
  ["rerank", "scores"],
  ["decisions", "choice"],
]);
function invalid(): never {
  return invalidCatalog("OpenRouter 公开目录格式无效，已保留上次完整目录");
}
function uniqueLabels(v: unknown) {
  const list = catalogLabels(v, 256);
  return list ? [...new Set(list)] : undefined;
}
function capacity(v: unknown) {
  return typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : undefined;
}
function declaration(path: string): UpstreamEndpointDeclaration {
  const protocol = paths.get(path);
  const address =
    /^\/[a-zA-Z0-9_./{}:-]+$/.test(path) && !path.startsWith("//") && !path.includes("..")
      ? new URL(openRouterApiBase).origin + path
      : null;
  return {
    key: path,
    displayName: path,
    path: address ? path : null,
    address,
    method: protocol ? "POST" : null,
    protocols: protocol ? [protocol] : [],
    adaptation: protocol ? "adapted" : "unadapted",
    protocolFamily: null,
    familyBindingRevision: null,
    source: "openrouter-catalog",
    addressSource: address ? "remote" : "unknown",
  };
}
function parseRouterModel(value: unknown, revision: string, observedAt: string) {
  const m = catalogRecord(value),
    modelId = catalogLabel(m.id) ?? invalid(),
    displayName = catalogLabel(m.name) ?? modelId;
  const architecture = catalogRecord(m.architecture),
    top = catalogRecord(m.top_provider),
    defaults = catalogRecord(m.default_parameters);
  const parameters: Partial<ModelParameters> = {};
  const supported = uniqueLabels(m.supported_parameters) ?? [];
  const endpoints =
    m.endpoints == null ? undefined : (uniqueLabels(m.endpoints) ?? invalid());
  const endpointDeclarations = (endpoints ?? []).map(path =>
    declaration(path.split(/[?#]/)[0]),
  );
  const input = uniqueLabels(architecture.input_modalities),
    output = uniqueLabels(architecture.output_modalities);
  const rawOperations = [...new Set(output?.flatMap(k => outputs.get(k) ?? []) ?? [])];
  // OpenRouter 多输出模态且同时含 text 与非文本模态时，默认选用非文本操作
  // （如图像生成、语音合成），完整输出模态仍保留在 outputModalities 中。
  const nonTextOperations = rawOperations.filter(op => op !== "chat");
  const operations: ProviderOperation[] =
    rawOperations.length > 1 && nonTextOperations.length > 0
      ? nonTextOperations
      : rawOperations;
  if (!operations.length && endpointDeclarations.some(d => d.protocols.length))
    operations.push("chat");
  const facts: Partial<ModelFacts> = {};
  if (operations.length) facts.operations = operations;
  const topContext = capacity(top.context_length),
    context = capacity(m.context_length) ?? topContext,
    max = capacity(top.max_completion_tokens);
  if (context) facts.contextWindow = context;
  if (max) facts.maxOutputTokens = max;
  const skipped: OpenRouterSkippedItem[] = [];
  for (const [field, list] of [
    ["inputModalities", input],
    ["outputModalities", output],
  ] as const) {
    if (!list) continue;
    const mapped = list.map(k => modalities.get(k) ?? k);
    if (mapped.every(v => modelModalities.some(mod => mod === v)))
      facts[field] = [...new Set(mapped)];
    else
      skipped.push({
        field,
        reason: "unknown-modality",
      });
  }
  if (supported.includes("tools")) facts.toolCalling = "supported";
  if (supported.includes("parallel_tool_calls")) facts.parallelToolCalling = "supported";
  if (supported.includes("structured_outputs")) facts.structuredOutput = "schema";
  else if (supported.includes("response_format")) facts.structuredOutput = "json";
  if (supported.includes("reasoning") || supported.includes("include_reasoning"))
    facts.reasoningMode = "native-state";
  for (const [key, field, limit] of [
    ["temperature", "temperature", 2],
    ["top_p", "topP", 1],
    ["top_k", "topK", Number.MAX_SAFE_INTEGER],
  ] as const) {
    const n = defaults[key];
    if (n == null) continue;
    if (
      typeof n === "number" &&
      n >= 0 &&
      n <= limit &&
      (field !== "topK" || capacity(n))
    )
      parameters[field] = n;
    else
      skipped.push({
        field: key,
        reason: "default-out-of-range",
      });
  }
  for (const key of Object.keys(defaults))
    if (!["temperature", "top_p", "top_k"].includes(key) && defaults[key] != null)
      skipped.push({
        field: key,
        reason: "unsupported-default",
      });
  const pricing = routerPrices(
    modelId,
    catalogRecord(m.pricing),
    {
      kind: "openrouter-catalog",
      referenceUrl: openRouterCatalogUrl,
      checkedAt: observedAt,
    },
    revision,
    operations,
  );
  const canonicalSlug = catalogLabel(m.canonical_slug);
  const extras: Record<string, JsonValue> = {};
  if (canonicalSlug) extras.canonicalSlug = canonicalSlug;
  if (topContext !== undefined) extras.topProviderContextLength = topContext;
  if (supported.length) extras.supportedParameters = supported;
  const model: DiscoveredModel = {
    source: "openrouter-catalog",
    modelId,
    displayName,
    facts,
    prices: pricing.prices,
    catalogParameters: parameters,
    catalogRateCard: pricing.catalogRateCard,
    endpointDeclarations,
    endpointDeclarationState: endpoints ? "returned" : "not-returned",
    ...(Object.keys(extras).length && {
      sourceExtras: { "openrouter-catalog": extras },
    }),
  };
  return {
    model,
    revision,
    observedAt,
    canonicalSlug,
    topContext,
    types: operations.map(op => modelTypeForOperation(op)),
    supported,
    originals: pricing.originals,
    skipped: [...skipped, ...pricing.skipped],
  };
}

export type RouterModel = ReturnType<typeof parseRouterModel>;

/** OpenRouter site-level public catalog: anonymous GET https://openrouter.ai/api/v1/models?output_modalities=all. */
export const openRouterCatalog: CatalogProtocol<RouterModel, undefined> = {
  protocol: "openrouter",
  auth: "anonymous",
  scope: "provider-site",
  authoritativeMembership: false,
  source: "openrouter-catalog",
  maxBytes: 16 * 1024 * 1024,
  defaultTimeoutMs: 15_000,
  root: openRouterApiBase,
  page: () => ({ relativePath: "models", query: { output_modalities: "all" } }),
  parsePage(raw) {
    const body = catalogRecord(raw);
    if (
      !Array.isArray(body.data) ||
      !body.data.length ||
      body.data.length > 10000 ||
      body.error ||
      body.has_more ||
      body.nextPageToken
    ) {
      return invalid();
    }
    const seen = new Set<string>();
    for (const entry of body.data) {
      const id = catalogLabel(catalogRecord(entry).id) ?? invalid();
      if (seen.has(id)) return invalid();
      seen.add(id);
    }
    return { entries: body.data, hasMore: false, data: undefined };
  },
  toModel(row) {
    return row.model;
  },
  parseModel(entry, read) {
    return parseRouterModel(entry, read.revision, read.observedAt);
  },
};
