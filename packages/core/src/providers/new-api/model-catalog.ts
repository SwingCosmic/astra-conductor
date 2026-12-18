import { Decimal } from "decimal.js";
import {
  endpointProtocols,
  parseHttpBaseUrl,
  modelEndpointDescriptor,
  protocolFamilyDescriptors,
  type EndpointDeclarationState,
  type EndpointProtocol,
  type ModelFacts,
  type ModelPrice,
  type ProtocolFamily,
  type UpstreamEndpointDeclaration,
} from "@astra-conductor/contract/common";
import { AppError } from "../../errors.js";
import type { HttpPort } from "../../ports.js";
import { readModelJson } from "../model-response.js";

export interface NewApiCatalogModel {
  modelId: string;
  displayName: string;
  endpointTypes: string[];
  /** 逐模型协议声明与端点路径表合并后的完整声明，含未适配协议。 */
  endpointDeclarations: UpstreamEndpointDeclaration[];
  facts: Partial<ModelFacts>;
  prices: ModelPrice[];
  billing: {
    kind: "token-ratio" | "per-request" | "dynamic" | "unknown";
    modelRatio: number | null;
    completionRatio: number | null;
    /** New API's base USD price per request, before group multipliers. */
    modelPrice: number | null;
  };
}

/** 站点端点路径表中的一项；上游未给出有效路径时两项均为 null。 */
export interface NewApiEndpointPath {
  path: string | null;
  method: string | null;
}

export interface NewApiSiteCatalog {
  /** 响应是否返回端点声明，即顶层 supported_endpoint。 */
  endpointDeclaration: EndpointDeclarationState;
  /** 顶层端点路径表，协议键按原样保留。 */
  endpointPaths: ReadonlyMap<string, NewApiEndpointPath>;
  models: NewApiCatalogModel[];
}

// Only map New API downstream endpoints with the same request contract. For example,
// its "openai-video" endpoint is not the Grok videos/generations protocol. One upstream
// key can serve several local endpoints: image edits keep their own request path and
// attach only when a declared path covers it; gemini maps to generateContent or TTS
// depending on the model hint.
export const newApiEndpointTypes: Readonly<
  Record<string, readonly { protocol: EndpointProtocol; pathGated?: true; ttsOnly?: true }[]>
> = {
  openai: [{ protocol: "openai-chat" }],
  "openai-response": [{ protocol: "openai-responses" }],
  anthropic: [{ protocol: "anthropic-messages" }],
  gemini: [{ protocol: "gemini-generate-content" }, { protocol: "gemini-tts", ttsOnly: true }],
  "image-generation": [
    { protocol: "openai-images-generations" },
    { protocol: "openai-images-edits", pathGated: true },
  ],
  embeddings: [{ protocol: "openai-embeddings" }],
};
const endpointLinks = Object.values(newApiEndpointTypes).flat();
/** 可以经 New API 协议声明发现的本地端点。 */
export const newApiDiscoverableProtocols: readonly EndpointProtocol[] = endpointProtocols.filter(
  (protocol) => endpointLinks.some((link) => link.protocol === protocol),
);
export function canDiscoverNewApiRoute(protocol: EndpointProtocol): boolean {
  return endpointLinks.some((link) => link.protocol === protocol);
}
/** 与本地端点按协议定义直接对应的上游键；只在路径覆盖时关联的端点没有对应键。 */
export function newApiContractKey(protocol: EndpointProtocol): string | undefined {
  return Object.entries(newApiEndpointTypes).find(([, links]) =>
    links.some((link) => link.protocol === protocol && !link.pathGated),
  )?.[0];
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
function label(value: unknown): value is string {
  return (
    typeof value === "string" &&
    !!value.trim() &&
    value.length <= 512 &&
    !/[\x00-\x1f\x7f]/.test(value)
  );
}
/** 单模型端点声明的容量上限，独立于本地支持的协议数量。 */
const maxEndpointDeclarations = 256;
const maxLabels = maxEndpointDeclarations;
const maxEndpointPaths = 1024;
const maxSiteDeclarations = 100_000;
function labels(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.length <= maxLabels && value.every(label)
    ? [...new Set<string>(value)]
    : undefined;
}
export function newApiModelEndpointTypes(entry: unknown): string[] | undefined {
  const value = record(entry).supported_endpoint_types;
  // 超限的声明无法完整保留：让本次读取带诊断失败，由调用方保留上次成功的目录。
  if (Array.isArray(value) && value.length > maxEndpointDeclarations)
    throw new AppError(
      "upstream",
      `New API 模型的端点声明超过 ${maxEndpointDeclarations} 项（${value.length} 项），本次读取已取消`,
    );
  return labels(value);
}
function ratio(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}
function invalid(): never {
  throw new AppError("upstream", "New API 站点模型目录格式无效");
}
function modelBilling(row: Record<string, unknown>): NewApiCatalogModel["billing"] {
  const kind =
    row.billing_mode ||
    row.billing_expr ||
    (Array.isArray(row.billing_plugin_variants) && row.billing_plugin_variants.length)
      ? "dynamic"
      : row.quota_type === 0
        ? "token-ratio"
        : row.quota_type === 1
          ? "per-request"
          : "unknown";
  return {
    kind,
    modelRatio: kind === "token-ratio" ? ratio(row.model_ratio) : null,
    completionRatio: kind === "token-ratio" ? ratio(row.completion_ratio) : null,
    modelPrice: kind === "per-request" ? ratio(row.model_price) : null,
  };
}
function isGeminiImageModelId(modelId: string): boolean {
  return (
    /nano[-_.]?banana/i.test(modelId) ||
    (/(?:^|[-_./])gemini(?:$|[-_.])/i.test(modelId) && /(?:^|[-_.])image(?:$|[-_.])/i.test(modelId))
  );
}
function modelFacts(row: Record<string, unknown>, modelId?: string): Partial<ModelFacts> {
  const facts: Partial<ModelFacts> = {};
  for (const [field, value] of [
    ["contextWindow", row.context_length],
    ["maxOutputTokens", row.max_output_tokens],
  ] as const)
    if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) facts[field] = value;
  const inputs = labels(row.input_modalities),
    outputs = labels(row.output_modalities);
  if (inputs) facts.inputModalities = inputs;
  if (outputs) facts.outputModalities = outputs;
  const caps = labels(row.capabilities) ?? [];
  if (caps.includes("function_calling") || caps.includes("tools")) facts.toolCalling = "supported";
  if (caps.includes("json_mode")) facts.structuredOutput = "json";
  if (outputs?.includes("image") || (modelId && isGeminiImageModelId(modelId))) {
    facts.operations = ["image-generation"];
  }
  return facts;
}
function groupPrices(
  row: Record<string, unknown>,
  billing: NewApiCatalogModel["billing"],
  groupRatios: Record<string, unknown>,
): ModelPrice[] {
  if (billing.modelRatio === null) return [];
  const enabled = labels(row.enable_groups);
  if (!enabled?.length) return [];
  const groups = enabled.includes("all") ? Object.keys(groupRatios) : enabled;
  const prices: ModelPrice[] = [];
  for (const group of groups) {
    const groupRatio = Object.hasOwn(groupRatios, group) ? ratio(groupRatios[group]) : null;
    if (groupRatio === null || !label(group)) continue;
    // Upstream web/src/features/pricing/lib/price.ts publishes base USD per million
    // tokens as 2 * model_ratio. Keep every quote scoped to its advertised group.
    const base = new Decimal(billing.modelRatio).mul(2).mul(groupRatio);
    for (const [kind, multiplier] of [
      ["input", 1],
      ["output", billing.completionRatio],
      ["cache-read", ratio(row.cache_ratio)],
      ["cache-write", ratio(row.create_cache_ratio)],
    ] as const) {
      if (multiplier === null) continue;
      const amount = base.mul(multiplier).toFixed();
      if (/^\d{1,32}(?:\.\d{1,32})?$/.test(amount))
        prices.push({
          kind,
          amount,
          currency: "USD",
          unit: "million-tokens",
          tier: group,
          durationSeconds: null,
        });
    }
  }
  return prices;
}
export function newApiSiteRoot(siteBaseUrl: string): string {
  try {
    return parseHttpBaseUrl(siteBaseUrl, "siteBaseUrl");
  } catch {
    throw new AppError("validation", "New API 站点地址无效");
  }
}

/** 完整的 HTTP(S) 地址按原样语义保留，解析时即清除其中可能包含的凭据；无效时为 null。 */
function fullAddress(value: string): string | null {
  if (!/^https?:\/\//i.test(value)) return null;
  try {
    new URL(value);
  } catch {
    return null;
  }
  return value.replace(/^(https?:\/\/)[^/]*@/i, "$1");
}
/** 上游给出的路径文本：站点根下的路径，或完整的 HTTP(S) 地址；无效时为 null。 */
function endpointPath(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 512 || !/^[^\s\x00-\x1f\x7f]+$/.test(value))
    return null;
  return /^https?:\/\//i.test(value) ? fullAddress(value) : value;
}
/** 用于比较的路径部分：完整地址取其 pathname，其余补齐开头的斜杠并去掉结尾斜杠。 */
function pathname(path: string): string | null {
  if (/^https?:\/\//i.test(path)) {
    try {
      return new URL(path).pathname.replace(/\/+$/, "") || "/";
    } catch {
      return null;
    }
  }
  return "/" + path.replace(/^\/+/, "").replace(/\/+$/, "");
}
function requestPath(protocol: EndpointProtocol): string {
  const descriptor = modelEndpointDescriptor(protocol);
  return (
    protocolFamilyDescriptors[descriptor.protocolFamily].nativeVersionPath +
    "/" +
    descriptor.relativePath
  );
}
function normalizeTemplatePath(value: string): string {
  return value.replace(/\{[^/}]+\}|:[a-zA-Z_][a-zA-Z0-9_]*/g, "{param}");
}
function isTtsModelHint(hint?: {
  modelId?: string;
  outputModalities?: readonly string[];
}): boolean {
  if (!hint) return false;
  if (hint.modelId && /(?:^|[-_.])tts(?:$|[-_.])/i.test(hint.modelId)) return true;
  if (hint.outputModalities?.length === 1 && hint.outputModalities[0] === "audio") return true;
  return false;
}
/** 一项上游声明关联的本地端点。缺少路径时只按协议键对应。 */
export function newApiLocalEndpoints(
  key: string,
  path: string | null,
  modelHint?: { modelId?: string; outputModalities?: readonly string[] },
): EndpointProtocol[] {
  const tts = isTtsModelHint(modelHint);
  const direct = newApiEndpointTypes[key] ?? [];
  const attached = new Set<EndpointProtocol>();
  for (const link of direct) {
    if (link.pathGated) continue;
    if (link.ttsOnly) {
      if (tts) attached.add(link.protocol);
      continue;
    }
    if (key === "gemini" && tts && link.protocol === "gemini-generate-content") continue;
    attached.add(link.protocol);
  }
  if (path !== null) {
    const declared = pathname(path);
    const normalizedDeclared = declared !== null ? normalizeTemplatePath(declared) : null;
    for (const link of endpointLinks)
      if (
        link.pathGated &&
        normalizedDeclared !== null &&
        normalizeTemplatePath(requestPath(link.protocol)) === normalizedDeclared
      )
        attached.add(link.protocol);
  }
  return newApiDiscoverableProtocols.filter((protocol) => attached.has(protocol));
}

/**
 * 展示地址：以站点部署根路径为基准解析上游路径，保留租户前缀，不重复版本段。
 * 完整的 HTTP(S) 地址已在解析时清除凭据，此处按原样展示。
 */
function newApiEndpointAddress(siteRoot: string, path: string): string | null {
  const text = endpointPath(path);
  if (text === null) return null;
  if (/^https?:\/\//i.test(text)) return text;
  return newApiSiteRoot(siteRoot) + "/" + text.replace(/^\/+/, "");
}

/** 顶层 supported_endpoint：协议键对应 path 与 method；响应未返回该字段时为 null。 */
function endpointPathTable(value: unknown): Map<string, NewApiEndpointPath> | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const table = new Map<string, NewApiEndpointPath>();
  for (const [key, raw] of Object.entries(value).slice(0, maxEndpointPaths)) {
    if (!label(key)) continue;
    const info = record(raw);
    const path = endpointPath(typeof raw === "string" ? raw : info.path);
    const method =
      typeof raw !== "string" && typeof info.method === "string" && info.method.trim()
        ? info.method.trim().toUpperCase()
        : "POST";
    table.set(key, { path, method: path === null ? null : method });
  }
  return table;
}

export interface NewApiDeclarationContext {
  source: "key-catalog" | "site-catalog";
  protocolFamily: ProtocolFamily | null;
  familyBindingRevision: string | null;
  /** 解析展示地址所用的站点根路径；省略时只保留原始路径。 */
  siteRoot?: string;
  /** 可选型号提示，用于区分共享同一上游键的普通模型与 TTS 模型（如 gemini）。 */
  modelHint?: { modelId?: string; outputModalities?: readonly string[] };
}
/**
 * 把逐模型声明的协议键与端点路径表合并为完整声明。键按原样保留；
 * 缺少路径或路径无效的声明同样保留，但不计入地址来源。
 */
export function newApiEndpointDeclarations(
  endpointTypes: readonly string[],
  paths: ReadonlyMap<string, NewApiEndpointPath>,
  context: NewApiDeclarationContext,
): UpstreamEndpointDeclaration[] {
  return endpointTypes.map((key) => {
    const { path, method } = paths.get(key) ?? { path: null, method: null };
    const protocols = newApiLocalEndpoints(key, path, context.modelHint);
    const address =
      path !== null && context.siteRoot ? newApiEndpointAddress(context.siteRoot, path) : null;
    return {
      key,
      displayName: key,
      path,
      method,
      source: context.source,
      protocolFamily: context.protocolFamily,
      familyBindingRevision: context.familyBindingRevision,
      addressSource: address !== null ? "remote" : protocols.length ? "adapter" : "unknown",
      adaptation: protocols.length ? "adapted" : "unadapted",
      protocols,
      address,
    };
  });
}

/** Public listing only. Relay API keys and management credentials are never sent. */
export async function readNewApiCatalog(
  http: HttpPort,
  siteBaseUrl: string,
  signal?: AbortSignal,
): Promise<NewApiSiteCatalog> {
  const siteRoot = newApiSiteRoot(siteBaseUrl);
  const url = siteRoot + "/api/pricing";
  const deadline = AbortSignal.timeout(10_000);
  const boundSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
  let response: Response;
  try {
    boundSignal.throwIfAborted();
    response = await http.fetch(url, {
      headers: { accept: "application/json" },
      credentials: "omit",
      redirect: "error",
      signal: boundSignal,
    });
  } catch {
    throw new AppError("network", "无法读取 New API 站点模型目录", true);
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new AppError(
      response.status === 401 || response.status === 403
        ? "permission"
        : response.status === 429
          ? "rate-limit"
          : "upstream",
      "New API 站点模型目录请求失败（HTTP " + response.status + "）",
      response.status === 429 || response.status >= 500,
    );
  }
  const body = record(await readModelJson(response, 4 * 1024 * 1024, invalid));
  if (boundSignal.aborted) throw new AppError("network", "读取 New API 模型目录已中止", true);
  if (body.success !== true || !Array.isArray(body.data) || body.data.length > 10000)
    return invalid();
  const groups = record(body.group_ratio);
  if (Object.keys(groups).length > 256) return invalid();
  const table = endpointPathTable(body.supported_endpoint);
  const endpointPaths: ReadonlyMap<string, NewApiEndpointPath> = table ?? new Map();
  const models = new Map<string, NewApiCatalogModel>();
  let priceCount = 0;
  let declarationCount = 0;
  for (const value of body.data) {
    const row = record(value);
    if (!label(row.model_name) || models.has(row.model_name)) return invalid();
    const endpointTypes = newApiModelEndpointTypes(row) ?? [];
    declarationCount += endpointTypes.length;
    if (declarationCount > maxSiteDeclarations) return invalid();
    const billing = modelBilling(row);
    const prices = groupPrices(row, billing, groups);
    priceCount += prices.length;
    if (priceCount > 100_000) return invalid();
    const facts = modelFacts(row, row.model_name);
    models.set(row.model_name, {
      modelId: row.model_name,
      displayName: label(row.display_name) ? row.display_name : row.model_name,
      endpointTypes,
      endpointDeclarations: newApiEndpointDeclarations(endpointTypes, endpointPaths, {
        source: "site-catalog",
        protocolFamily: null,
        familyBindingRevision: null,
        siteRoot,
        modelHint: {
          modelId: row.model_name,
          outputModalities: facts.outputModalities ?? undefined,
        },
      }),
      facts,
      prices,
      billing,
    });
  }
  return {
    endpointDeclaration: table ? "returned" : "not-returned",
    endpointPaths,
    models: [...models.values()],
  };
}

export type SiteSnapshot = {
  catalog: NewApiSiteCatalog;
  observedAt: string;
  revision: string;
  stale: boolean;
};
/** Share anonymous reads across families. Only a fully parsed response replaces the last snapshot. */
export class SiteCatalogCache {
  private readonly latest = new Map<string, SiteSnapshot>();
  private readonly pending = new Map<string, Promise<SiteSnapshot>>();
  private readers = 0;
  beginRefresh() {
    this.readers++;
    return () => {
      if (--this.readers === 0) this.pending.clear();
    };
  }
  read(http: HttpPort, root: string) {
    const running = this.pending.get(root);
    if (running) return running;
    const task = readNewApiCatalog(http, root, AbortSignal.timeout(4000))
      .then((catalog) => {
        const snapshot = {
          catalog,
          observedAt: new Date().toISOString(),
          revision: crypto.randomUUID(),
          stale: false,
        };
        this.latest.set(root, snapshot);
        return snapshot;
      })
      .catch((error: unknown) => {
        const previous = this.latest.get(root);
        if (!previous) throw error;
        return { ...previous, stale: true };
      })
      .finally(() => {
        if (!this.readers && this.pending.get(root) === task) this.pending.delete(root);
      });
    this.pending.set(root, task);
    return task;
  }
}
