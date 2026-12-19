import type { ModelFacts, ProviderOperation } from "@astra-conductor/contract/common";
import type { DiscoveredModel } from "../../providers/model-policy.js";
import {
  catalogLabel,
  catalogLabels,
  catalogRecord,
  invalidCatalog,
  parseStandardModelEntry,
} from "../shared.js";
import type { FamilyCatalogProtocol } from "../types.js";

function parseGeminiModel(value: unknown): DiscoveredModel {
  const m = catalogRecord(value);
  const rawName = catalogLabel(m.name ?? m.id) ?? invalidCatalog();
  const normalizedId = rawName.startsWith("models/")
    ? rawName.slice("models/".length)
    : rawName;
  const modelId = catalogLabel(normalizedId) ?? invalidCatalog();
  const facts: Partial<ModelFacts> = {};
  if (
    typeof m.inputTokenLimit === "number" &&
    Number.isSafeInteger(m.inputTokenLimit) &&
    m.inputTokenLimit > 0
  ) {
    facts.maxInputTokens = m.inputTokenLimit;
    facts.contextWindow = m.inputTokenLimit;
  }
  if (
    typeof m.outputTokenLimit === "number" &&
    Number.isSafeInteger(m.outputTokenLimit) &&
    m.outputTokenLimit > 0
  ) {
    facts.maxOutputTokens = m.outputTokenLimit;
  }
  if (typeof m.thinking === "boolean") {
    facts.reasoningMode = m.thinking ? "effort" : "none";
  }
  const methods = catalogLabels(m.supportedGenerationMethods);
  if (methods?.length) {
    const ops: ProviderOperation[] = [];
    if (methods.includes("generateContent")) {
      if (/(?:^|[-_.])tts(?:$|[-_.])/i.test(modelId)) ops.push("audio-speech");
      else if (/(?:^|[-_.])image(?:$|[-_.])|nano[-_.]?banana/i.test(modelId))
        ops.push("image-generation");
      else ops.push("chat");
    }
    if (methods.includes("embedContent") || methods.includes("batchEmbedContents")) {
      ops.push("embeddings");
    }
    if (methods.includes("predict") && /imagen/i.test(modelId)) {
      ops.push("image-generation");
    }
    if (ops.length) facts.operations = [...new Set(ops)];
  }
  return {
    source: "gemini",
    modelId,
    ...(rawName !== modelId && { rawModelId: rawName }),
    displayName: catalogLabel(m.displayName ?? m.display_name) ?? modelId,
    facts,
    prices: [],
  };
}

/** Gemini protocol-level key catalog: GET {root}/models paginated with `pageToken`, supporting compatible `data` lists. */
export const geminiCatalog: FamilyCatalogProtocol = {
  protocol: "gemini",
  auth: "account-key",
  scope: "protocol-family",
  authoritativeMembership: true,
  source: "gemini",
  family: "gemini",
  maxBytes: 4 * 1024 * 1024,
  page: cursor => {
    const query: Record<string, string> = cursor ? { pageToken: cursor } : {};
    return { relativePath: "models", query };
  },
  parsePage(raw) {
    const data = catalogRecord(raw);
    if (data.has_more !== undefined && typeof data.has_more !== "boolean") {
      return invalidCatalog();
    }
    if (data.nextPageToken !== undefined && typeof data.nextPageToken !== "string") {
      return invalidCatalog();
    }
    const nextPageToken = catalogLabel(data.nextPageToken);
    if (Array.isArray(data.models)) {
      return {
        entries: data.models,
        hasMore: Boolean(nextPageToken),
        ...(nextPageToken ? { cursor: nextPageToken } : {}),
        data: undefined,
      };
    }
    const cursor = nextPageToken ?? catalogLabel(data.last_id);
    return {
      entries: Array.isArray(data.data) ? data.data : null,
      hasMore: data.has_more === true,
      ...(cursor ? { cursor } : {}),
      data: undefined,
    };
  },
  parseModel(entry): DiscoveredModel {
    const m = catalogRecord(entry);
    if (m.name !== undefined || m.supportedGenerationMethods !== undefined) {
      return parseGeminiModel(entry);
    }
    return parseStandardModelEntry(entry, { source: "gemini" });
  },
};
