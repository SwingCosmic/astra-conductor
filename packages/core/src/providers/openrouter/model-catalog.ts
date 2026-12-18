import {
  modelModalities,
  modelTypeForOperation,
  type EndpointProtocol,
  type ModelFacts,
  type ModelParameters,
  type ProviderOperation,
  type UpstreamEndpointDeclaration,
} from "@astra-conductor/contract/common";
import { AppError } from "../../errors.js";
import type { HttpPort } from "../../ports.js";
import { readModelJson } from "../model-response.js";
import type { DiscoveredModel } from "../model-policy.js";
import { openRouterBase } from "./base.js";
import { routerPrices, type OpenRouterSkippedItem } from "./pricing.js";

const openRouterFieldLabels: Record<string, string> = {
  inputModalities: "输入模态",
  outputModalities: "输出模态",
  temperature: "默认温度",
  top_p: "核采样 (top_p)",
  top_k: "候选采样 (top_k)",
  frequency_penalty: "频率惩罚",
  presence_penalty: "存在惩罚",
  repetition_penalty: "重复惩罚",
  min_p: "最小概率阈值",
  top_a: "自适应采样 (top_a)",
  seed: "随机种子",
  max_tokens: "最大输出",
};

export const openRouterCatalogUrl = openRouterBase + "/models?output_modalities=all";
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
  throw new AppError("upstream", "OpenRouter 公开目录格式无效，已保留上次完整目录");
}
function record(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}
function label(v: unknown) {
  return typeof v === "string" && v.trim() && v.length <= 512 && !/[\x00-\x1f\x7f]/.test(v)
    ? v
    : undefined;
}
function labels(v: unknown) {
  return Array.isArray(v) && v.length <= 256 && v.every(label)
    ? [...new Set(v as string[])]
    : undefined;
}
function capacity(v: unknown) {
  return typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : undefined;
}
function declaration(path: string): UpstreamEndpointDeclaration {
  const protocol = paths.get(path);
  const address =
    /^\/[a-zA-Z0-9_./{}:-]+$/.test(path) && !path.startsWith("//") && !path.includes("..")
      ? new URL(openRouterBase).origin + path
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
function parseModel(value: unknown, revision: string, observedAt: string) {
  const m = record(value),
    modelId = label(m.id) ?? invalid(),
    displayName = label(m.name) ?? modelId;
  const architecture = record(m.architecture),
    top = record(m.top_provider),
    defaults = record(m.default_parameters);
  const parameters: Partial<ModelParameters> = {};
  const supported = labels(m.supported_parameters) ?? [];
  const endpoints = m.endpoints == null ? undefined : (labels(m.endpoints) ?? invalid());
  const endpointDeclarations = (endpoints ?? []).map((path) => declaration(path.split(/[?#]/)[0]));
  const input = labels(architecture.input_modalities),
    output = labels(architecture.output_modalities);
  const rawOperations = [...new Set(output?.flatMap((k) => outputs.get(k) ?? []) ?? [])];
  // OpenRouter 多输出模态且同时含 text 与非文本模态时，默认选用非文本操作
  // （如图像生成、语音合成），完整输出模态仍保留在 outputModalities 中。
  const nonTextOperations = rawOperations.filter((op) => op !== "chat");
  const operations: ProviderOperation[] =
    rawOperations.length > 1 && nonTextOperations.length > 0 ? nonTextOperations : rawOperations;
  if (!operations.length && endpointDeclarations.some((d) => d.protocols.length))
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
    const mapped = list.map((k) => modalities.get(k) ?? k);
    if (mapped.every((v) => modelModalities.some((m) => m === v)))
      facts[field] = [...new Set(mapped)];
    else
      skipped.push({
        field,
        label: openRouterFieldLabels[field] ?? field,
        reason: "包含未识别模态",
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
    if (typeof n === "number" && n >= 0 && n <= limit && (field !== "topK" || capacity(n)))
      parameters[field] = n;
    else
      skipped.push({
        field: key,
        label: openRouterFieldLabels[key] ?? key,
        reason: "默认值超出有效范围",
      });
  }
  for (const key of Object.keys(defaults))
    if (!["temperature", "top_p", "top_k"].includes(key) && defaults[key] != null)
      skipped.push({
        field: key,
        label: openRouterFieldLabels[key] ?? key,
        reason: "默认参数暂不支持",
      });
  const pricing = routerPrices(
    modelId,
    record(m.pricing),
    { kind: "openrouter-catalog", referenceUrl: openRouterCatalogUrl, checkedAt: observedAt },
    revision,
    operations,
  );
  const canonicalSlug = label(m.canonical_slug);
  const extras: Record<string, import("@astra-conductor/contract/common").JsonValue> = {};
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
    types: operations.map((op) => modelTypeForOperation(op)),
    supported,
    originals: pricing.originals,
    skipped: [...skipped, ...pricing.skipped],
  };
}
export type RouterModel = ReturnType<typeof parseModel>;
export async function readOpenRouterCatalog(http: HttpPort, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(15000);
  const bound = signal ? AbortSignal.any([timeout, signal]) : timeout;
  let response: Response;
  try {
    response = await http.fetch(openRouterCatalogUrl, {
      method: "GET",
      headers: { accept: "application/json" },
      credentials: "omit",
      redirect: "error",
      signal: bound,
    });
  } catch {
    throw new AppError("network", "无法读取 OpenRouter 公开目录，请重试", true);
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new AppError(
      "upstream",
      "OpenRouter 公开目录读取失败（HTTP " + response.status + "）",
      true,
    );
  }
  const body = record(await readModelJson(response, 16 * 1024 * 1024, invalid));
  if (
    !Array.isArray(body.data) ||
    !body.data.length ||
    body.data.length > 10000 ||
    body.error ||
    body.has_more ||
    body.nextPageToken
  )
    invalid();
  const revision = crypto.randomUUID(),
    observedAt = new Date().toISOString();
  const models = body.data.map((v) => parseModel(v, revision, observedAt));
  if (new Set(models.map((m) => m.model.modelId)).size !== models.length || bound.aborted)
    invalid();
  return { revision, observedAt, models };
}
type Snapshot = Awaited<ReturnType<typeof readOpenRouterCatalog>>;
export class OpenRouterCatalog {
  readonly providerId = "openrouter";
  private last?: Snapshot;
  private pending?: Promise<Snapshot>;
  private refreshing = 0;
  beginRefresh() {
    this.refreshing++;
    return () => {
      if (--this.refreshing === 0) this.pending = undefined;
    };
  }
  async read(http: HttpPort, signal?: AbortSignal, match = false) {
    if (match && this.last && Date.now() - Date.parse(this.last.observedAt) < 60000)
      return this.last;
    this.pending ??= readOpenRouterCatalog(http)
      .then((snapshot) => (this.last = snapshot))
      .finally(() => {
        if (!this.refreshing) this.pending = undefined;
      });
    try {
      const result = await this.pending;
      signal?.throwIfAborted();
      return result;
    } catch (error) {
      if (!this.last || match || signal?.aborted) throw error;
      return {
        ...this.last,
        models: this.last.models.map((row) => ({
          ...row,
          model: { ...row.model, metadataUnavailable: true },
        })),
      };
    }
  }
}
const aliases = new Map([
  ["anthropic/claude-sonnet-4-5", "anthropic/claude-sonnet-4.5"],
  ["anthropic/claude-sonnet-4-6", "anthropic/claude-sonnet-4.6"],
  ["anthropic/claude-opus-4-6", "anthropic/claude-opus-4.6"],
]);
const namespaces = new Map([
  ["openai", "openai"],
  ["anthropic", "anthropic"],
  ["google", "google"],
  ["deepseek", "deepseek"],
  ["moonshot", "moonshotai"],
  ["moonshotai", "moonshotai"],
  ["xai", "x-ai"],
  ["x-ai", "x-ai"],
  ["zai", "z-ai"],
  ["z-ai", "z-ai"],
  ["qwen", "qwen"],
  ["mistralai", "mistralai"],
  ["meta-llama", "meta-llama"],
]);
export function matchOpenRouterModels(models: RouterModel[], id: string, vendor?: string) {
  const exact = models.filter((r) => r.model.modelId === id);
  if (exact.length) return exact;
  const canonical = models.filter((r) => r.canonicalSlug === id);
  if (canonical.length) return canonical;
  const namespace = namespaces.get(vendor?.toLowerCase() ?? "");
  const qualified = id.includes("/") ? id : namespace ? namespace + "/" + id : undefined;
  if (!qualified) return [];
  const target = aliases.get(qualified) ?? qualified;
  return models.filter((r) => r.model.modelId === target || r.canonicalSlug === target);
}
