import { hasAsciiControl } from "@astra-conductor/contract/common";
import { isDeepStrictEqual } from "node:util";
import type {
  JsonValue,
  ModelCatalogSourceKind,
  ModelFacts,
  ModelPrice,
  ModelRoute,
} from "@astra-conductor/contract/common";
import { AppError } from "../errors.js";
import type {
  DiscoveredModel,
  ProtocolRequestDraft,
  RequestPlan,
} from "../providers/model-policy.js";
import type {
  CatalogPage,
  NativeDisable,
  NativeRequestParts,
  NativeTarget,
  SafeErrorDetail,
} from "./types.js";

export const invalidNative = (message: string) => new AppError("validation", message);

/** Rejects a native body that disagrees with the compiled plan. */
export const rejectNative = (message = "请求参数与当前供应商或模型配置不符"): never => {
  throw new AppError("validation", message);
};

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Reads a dot path. A value that is present but undefined counts as absent. */
export function readPath(
  source: Readonly<Record<string, unknown>>,
  path: string,
): { exists: boolean; value: unknown } {
  const segments = path.split(".");
  let current: unknown = source;
  for (const segment of segments) {
    if (!isPlainObject(current) || !Object.hasOwn(current, segment)) {
      return { exists: false, value: undefined };
    }
    current = current[segment];
  }
  return { exists: current !== undefined, value: current };
}

/**
 * Writes a value along a dot path. Only objects on the path are copied; a missing parent is
 * created and a parent of another type is rejected instead of being replaced.
 */
export function writePath(
  body: Readonly<Record<string, unknown>>,
  path: string,
  value: unknown,
): Record<string, unknown> {
  const segments = path.split(".");
  const root: Record<string, unknown> = { ...body };
  let current = root;
  for (const [index, segment] of segments.entries()) {
    if (index === segments.length - 1) {
      current[segment] = value;
      break;
    }
    const existing = current[segment];
    if (existing === undefined) {
      const created: Record<string, unknown> = {};
      current[segment] = created;
      current = created;
    } else if (isPlainObject(existing)) {
      const copy = { ...existing };
      current[segment] = copy;
      current = copy;
    } else {
      rejectNative(
        `请求体字段所在位置不是对象：${segments.slice(0, index + 1).join(".")}`,
      );
    }
  }
  return root;
}

/** The effort a plan still expresses through the standard field; null when it must stay absent. */
export function plannedEffort(plan: RequestPlan): string | null {
  return plan.chat?.thinkingActive &&
    !plan.chat?.suppressEffortField &&
    !plan.consumedParameters.includes("effort")
    ? plan.parameters.effort
    : null;
}

/** A model read from a native request must be the local or the upstream ID the plan fixed. */
export function assertPlannedModel(
  model: unknown,
  plan: RequestPlan,
  location: "请求体" | "请求路径",
): void {
  if (model !== plan.upstreamModelId && model !== plan.localModelId) {
    throw new AppError("validation", `${location}中的模型标识与准备上下文不符`);
  }
}

export interface EffortField {
  /** Dot path of the standard effort field. */
  readonly path: string;
  /** Value the protocol writes for a planned effort. */
  encode(effort: string): unknown;
}

/** Wraps an encoded body with the headers and bound query every chat draft shares. */
export function nativeDraft(
  target: NativeTarget,
  body: Record<string, JsonValue>,
  route: ModelRoute,
): ProtocolRequestDraft {
  return {
    relativePath: target.relativePath,
    body,
    headers: { "content-type": "application/json", accept: "application/json" },
    query: { ...(route.familyPolicy?.query ?? {}) },
  };
}

/** Writes the sampling items shared by Chat, Responses and Messages. */
export function writeSampling(body: Record<string, JsonValue>, plan: RequestPlan): void {
  const { temperature, topP } = plan.parameters;
  if (temperature != null) body.temperature = temperature;
  if (topP != null) body.top_p = topP;
}

/** Shared by Chat, Responses and Messages: a body model, a boolean stream flag and no client query. */
export function parseBodyModel(
  input: NativeRequestParts,
  inputField: "messages" | "input",
): { model: string; stream: boolean } {
  if (input.query.size !== 0) throw invalidNative("原生聊天接口不接受查询参数");
  const { body } = input;
  const shape =
    inputField === "input"
      ? typeof body.input === "string" || Array.isArray(body.input)
      : Array.isArray(body.messages);
  const stream = body.stream === undefined ? false : body.stream;
  if (
    typeof body.model !== "string" ||
    !body.model ||
    !shape ||
    typeof stream !== "boolean"
  ) {
    throw invalidNative("缺少所选协议要求的型号或输入");
  }
  return { model: body.model, stream };
}

/**
 * Restores the model and effort the plan fixed along one effort field. The same object is
 * returned when nothing has to change, so the caller can keep the bytes it received.
 */
export function restoreNative(
  body: Readonly<Record<string, unknown>>,
  plan: RequestPlan,
  effort: EffortField,
  options: { readonly model: boolean; readonly disable?: NativeDisable },
): Readonly<Record<string, unknown>> {
  let next = body;
  if (options.model) {
    assertPlannedModel(body.model, plan, "请求体");
    if (body.model !== plan.upstreamModelId)
      next = { ...body, model: plan.upstreamModelId };
  }
  const current = readPath(body, effort.path);
  const absent = "当前调用已关闭思考或不允许传递思考强度";
  if (plan.consumedParameters.includes("effort")) {
    // The model template already carries the effort; expressing it again is a duplicate.
    if (current.exists) rejectNative(absent);
  } else {
    const required = plan.constraints.requiredFields[effort.path];
    const requiredOff =
      options.disable?.field === effort.path &&
      isDeepStrictEqual(required, options.disable.value)
        ? required
        : undefined;
    const expected = plannedEffort(plan);
    if (requiredOff !== undefined) {
      // The policy turns thinking off through this field: only its exact value is accepted and
      // nothing is filled in on the client's behalf.
      if (!isDeepStrictEqual(current.value, requiredOff)) {
        rejectNative(`请求体缺少或偏离必需字段：${effort.path}`);
      }
    } else if (expected !== null) {
      if (!current.exists) next = writePath(next, effort.path, effort.encode(expected));
      else if (current.value !== effort.encode(expected)) {
        rejectNative("请求体中的思考强度与准备上下文不符");
      }
    } else if (current.exists) {
      rejectNative(absent);
    }
  }
  return next;
}

/** Checks shared by every chat endpoint, followed by the endpoint's own thinking-off rules. */
export function validateNative(
  body: Readonly<Record<string, unknown>>,
  plan: RequestPlan,
  effort: EffortField,
  options: { readonly model: boolean; readonly thinkingOff: () => void },
): void {
  if (options.model && body.model !== plan.upstreamModelId) {
    throw new AppError("conflict", "请求模型标识与当前绑定映射结果不符");
  }
  if (!plan.chat?.thinkingActive) options.thinkingOff();
  if (plan.consumedParameters.includes("effort") && readPath(body, effort.path).exists)
    rejectNative();
}

export const nativeErrorTypes: readonly string[] = Object.freeze([
  "invalid_request_error",
  "authentication_error",
  "permission_error",
  "not_found_error",
  "request_too_large",
  "rate_limit_error",
  "insufficient_quota",
  "api_error",
  "server_error",
  "overloaded_error",
]);
const statusErrorTypes: Readonly<Record<number, string>> = {
  401: "authentication_error",
  403: "permission_error",
  404: "not_found_error",
  429: "rate_limit_error",
};

/** The type reported when an upstream refusal carried no safe native type. */
export function defaultErrorType(status: number): string {
  return (
    statusErrorTypes[status] ?? (status < 500 ? "invalid_request_error" : "api_error")
  );
}

/** Reads `error.type` from an upstream body when it names a known type. */
export function readErrorType(value: unknown): string | undefined {
  const error = isPlainObject(value) ? value.error : undefined;
  const type = isPlainObject(error) ? error.type : undefined;
  return typeof type === "string" && nativeErrorTypes.includes(type) ? type : undefined;
}

/** The `{ error: detail }` shell; families without a shell of their own use it as well. */
export const plainErrorShell = (detail: SafeErrorDetail): JsonValue => ({
  error: detail,
});

/** Quoted prices are nonnegative decimal strings, possibly longer than double precision. */
export function decimalAmount(value: unknown): string | undefined {
  let amount =
    typeof value === "string"
      ? value
      : typeof value === "number" &&
          Number.isFinite(value) &&
          value >= 0 &&
          value <= Number.MAX_SAFE_INTEGER
        ? String(value)
        : "";
  // JSON numbers below 1e-6 are emitted in exponential notation by JS.
  if (typeof value === "number" && amount.includes("e-")) {
    const [digits, exponent] = amount.split("e-");
    if (Number(exponent) > 32) return;
    amount = "0." + "0".repeat(Number(exponent) - 1) + digits.replace(".", "");
  }
  return /^\d{1,32}(?:\.\d{1,32})?$/.test(amount) ? amount : undefined;
}

const maxModelPrices = 64;

export function invalidCatalog(message = "模型列表格式无效，原目录已保留"): never {
  throw new AppError("upstream", message);
}

export function catalogRecord(value: unknown): Record<string, unknown> {
  return isPlainObject(value) ? value : {};
}

export function catalogLabel(value: unknown): string | undefined {
  return typeof value === "string" &&
    value.trim() &&
    value.length <= 512 &&
    !hasAsciiControl(value)
    ? value
    : undefined;
}

export function catalogLabels(value: unknown, max = 64): string[] | undefined {
  return Array.isArray(value) &&
    value.length <= max &&
    value.every(v => catalogLabel(v) !== undefined)
    ? (value as string[])
    : undefined;
}

export function parseStandardListPage(
  raw: unknown,
  options?: { readonly entryKindField?: "object" | "type" },
): CatalogPage<undefined> {
  const data = catalogRecord(raw);
  if (data.has_more !== undefined && typeof data.has_more !== "boolean") {
    return invalidCatalog();
  }
  const cursor = catalogLabel(data.last_id);
  if (!Array.isArray(data.data)) {
    return {
      entries: null,
      hasMore: data.has_more === true,
      ...(cursor ? { cursor } : {}),
      data: undefined,
    };
  }
  if (options?.entryKindField) {
    const kindField = options.entryKindField;
    for (const entry of data.data) {
      const kind = catalogRecord(entry)[kindField];
      if (kind !== undefined && kind !== "model") return invalidCatalog();
    }
  }
  return {
    entries: data.data,
    hasMore: data.has_more === true,
    ...(cursor ? { cursor } : {}),
    data: undefined,
  };
}

export function parseStandardModelEntry(
  value: unknown,
  options: {
    readonly source: ModelCatalogSourceKind;
    readonly acceptMaxTokens?: boolean;
    readonly entryKindField?: "object" | "type";
  },
): DiscoveredModel {
  const m = catalogRecord(value);
  if (options.entryKindField) {
    const kind = m[options.entryKindField];
    if (kind !== undefined && kind !== "model") return invalidCatalog();
  }
  const modelId = catalogLabel(m.id) ?? invalidCatalog();
  const facts: Partial<ModelFacts> = {};
  for (const [key, val] of [
    ["contextWindow", m.context_window ?? m.context_length],
    ["maxInputTokens", m.max_input_tokens],
    [
      "maxOutputTokens",
      m.max_output_tokens ?? (options.acceptMaxTokens ? m.max_tokens : undefined),
    ],
  ] as const) {
    if (typeof val === "number" && Number.isSafeInteger(val) && val > 0) facts[key] = val;
  }
  const input = catalogLabels(m.input_modalities);
  const output = catalogLabels(m.output_modalities);
  if (input) facts.inputModalities = input;
  if (output) facts.outputModalities = output;
  const caps = catalogRecord(m.capabilities);
  const structured = catalogRecord(caps.structured_outputs).supported;
  if (typeof structured === "boolean") {
    facts.structuredOutput = structured ? "schema" : "unsupported";
  }
  const effort = catalogRecord(m.effort);
  const levels =
    catalogLabels(effort.supported_levels) ??
    catalogLabels(
      Array.isArray(m.supported_reasoning_levels)
        ? m.supported_reasoning_levels.map(v =>
            typeof v === "string" ? v : catalogRecord(v).effort,
          )
        : undefined,
    );
  if (levels) {
    facts.effortLevels = levels;
    facts.reasoningMode = levels.length ? "effort" : "none";
  }
  const effortCaps = catalogRecord(caps.effort);
  if (typeof effortCaps.supported === "boolean") {
    facts.reasoningMode = effortCaps.supported
      ? "effort"
      : catalogRecord(caps.thinking).supported === true
        ? "native-state"
        : "none";
    const defined = Object.entries(effortCaps).filter(
      ([key, val]) =>
        key !== "supported" && typeof catalogRecord(val).supported === "boolean",
    );
    if (defined.length) {
      facts.effortLevels = defined
        .filter(([, val]) => catalogRecord(val).supported === true)
        .map(([key]) => key);
    }
  }
  const defaultEffort = catalogLabel(effort.default_level ?? m.default_reasoning_level);
  if (
    defaultEffort &&
    (!facts.effortLevels || facts.effortLevels.includes(defaultEffort))
  ) {
    facts.defaultEffort = defaultEffort;
  }
  // Only accept quotes carrying explicit billing dimensions. A bare number has no currency or unit.
  const prices: ModelPrice[] = [];
  if (Array.isArray(m.prices) && m.prices.length <= maxModelPrices) {
    for (const item of m.prices) {
      const p = catalogRecord(item);
      if (
        !["input", "output", "cache-read", "cache-write"].includes(String(p.kind)) ||
        typeof p.amount !== "string" ||
        !/^\d{1,32}(?:\.\d{1,32})?$/.test(p.amount) ||
        typeof p.currency !== "string" ||
        !/^[A-Z]{3}$/.test(p.currency) ||
        typeof p.unit !== "string" ||
        !/^[a-zA-Z0-9/_-]{1,64}$/.test(p.unit) ||
        (p.tier != null && !catalogLabel(p.tier)) ||
        (p.durationSeconds != null &&
          (typeof p.durationSeconds !== "number" ||
            !Number.isSafeInteger(p.durationSeconds) ||
            p.durationSeconds <= 0))
      ) {
        continue;
      }
      prices.push({
        kind: p.kind as ModelPrice["kind"],
        amount: p.amount,
        currency: p.currency,
        unit: p.unit,
        tier: catalogLabel(p.tier) ?? null,
        durationSeconds: typeof p.durationSeconds === "number" ? p.durationSeconds : null,
      });
    }
  }
  return {
    source: options.source,
    modelId,
    displayName: catalogLabel(m.display_name ?? m.name) ?? modelId,
    facts,
    prices,
  };
}
