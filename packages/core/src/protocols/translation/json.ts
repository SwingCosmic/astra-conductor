import type { JsonValue } from "@astra-conductor/contract/common";
import type { ChatJsonObject } from "./types.js";

export type NativeRow = Record<string, unknown>;

export const row = (v: unknown): NativeRow =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as NativeRow) : {};

export const list = (v: unknown): NativeRow[] => (Array.isArray(v) ? v.map(row) : []);

export const str = (v: unknown): string => (typeof v === "string" ? v : "");

export const nonNegativeInt = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined;

export const safeIndex = (value: unknown): number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;

export function parseJsonSafe(raw: string): JsonValue | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    return JSON.parse(trimmed) as JsonValue;
  } catch {
    return undefined;
  }
}

const SENSITIVE_QUERY_KEY_PATTERN =
  /^(?:access[_-]?token|api[_-]?key|token|signature|x-amz-signature)$/i;

/** Sanitizes an external URL for public display, dropping unsafe schemes, credentials, and signed query params. */
export function sanitizePublicUrl(value: unknown): string | undefined {
  const raw = str(value);
  if (!raw || raw.length > 4096) return undefined;
  try {
    const url = new URL(raw);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) {
      return undefined;
    }
    if ([...url.searchParams.keys()].some(key => SENSITIVE_QUERY_KEY_PATTERN.test(key))) {
      return undefined;
    }
    return url.href;
  } catch {
    return undefined;
  }
}

const OPAQUE_DETAIL_KEYS = new Set([
  "encrypted_content",
  "signature",
  "thoughtSignature",
  "thought_signature",
]);

function convertJson(
  value: unknown,
  stripOpaque: boolean,
  depth: number,
  maxDepth: number,
): JsonValue | undefined {
  if (depth > maxDepth || value === undefined) return undefined;
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (Array.isArray(value)) {
    const out: JsonValue[] = [];
    for (const item of value) {
      const converted = convertJson(item, stripOpaque, depth + 1, maxDepth);
      if (converted !== undefined) out.push(converted);
    }
    return out;
  }
  if (typeof value === "object") {
    const out: Record<string, JsonValue> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (stripOpaque && OPAQUE_DETAIL_KEYS.has(k)) continue;
      const converted = convertJson(v, stripOpaque, depth + 1, maxDepth);
      if (converted !== undefined) out[k] = converted;
    }
    return out;
  }
  return undefined;
}

/** Strips opaque/signature fields recursively before persisting tool detail payloads. */
export function toSafeJsonValue(value: unknown): JsonValue | undefined {
  return convertJson(value, true, 0, 12);
}

/** Converts JSON-like native values preserving ALL fields (including signatures & encrypted blocks) for continuation-state. */
export function toVerbatimJsonValue(value: unknown): JsonValue | undefined {
  return convertJson(value, false, 0, 20);
}

export function truncatePreview(text: string, maxLength: number): string | undefined {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  return trimmed.length <= maxLength ? trimmed : trimmed.slice(0, maxLength);
}

/** Output indices are hints. Different native IDs may reuse an index across snapshots. */
export function createItemIndex() {
  const ids = new Map<string, number>();
  const slots = new Map<number, { key: number; id: string }>();
  let nextKey = 0;
  return (id: unknown, slot?: number): number => {
    const nativeId = str(id);
    let key = nativeId ? ids.get(nativeId) : undefined;
    const previous = slot === undefined ? undefined : slots.get(slot);
    if (previous && (!nativeId || !previous.id)) key ??= previous.key;
    key ??= nextKey++;
    if (nativeId) ids.set(nativeId, key);
    if (slot !== undefined) slots.set(slot, { key, id: nativeId || previous?.id || "" });
    return key;
  };
}

export function cloneJsonObject(source: ChatJsonObject): ChatJsonObject {
  return structuredClone(source);
}

export function readOptionalNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function readOptionalString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}
