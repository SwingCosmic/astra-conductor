import { isDeepStrictEqual } from "node:util";
import {
  modelEndpointDescriptor,
  type EndpointProtocol,
  type ModelRoute,
  type ProtocolFamily,
  type ProtocolFamilyPolicy,
} from "@astra-conductor/contract/common";
import { AppError } from "../errors.js";
import { protocolRegistry, type ProtocolRegistry } from "../protocols/registry.js";
import { assertPlannedModel, invalidNative, isPlainObject } from "../protocols/shared.js";
import type { NativeChatEntry, ParsedNativeChat } from "../protocols/types.js";
import { validateNativeBody, type RequestPlan } from "../providers/model-policy.js";

export const MAX_NATIVE_CHAT_BYTES = 4 * 1024 * 1024;

export interface NativeBinding {
  readonly protocol: EndpointProtocol;
  readonly family: ProtocolFamily;
  readonly bindingRevision: string;
  readonly familyBindingRevision: string;
  readonly baseUrl: string;
  readonly protocolVersion: string | null;
  readonly familyPolicy?: Readonly<ProtocolFamilyPolicy>;
}

export interface PreparedNativePlan {
  readonly binding: NativeBinding;
  readonly plan: RequestPlan;
  readonly ruleHeaders: Readonly<Record<string, string>>;
  readonly fixedQuery: Readonly<Record<string, string>>;
}

export interface NativeDestination {
  readonly binding: NativeBinding;
  readonly relativePath: string;
  readonly query: Readonly<Record<string, string>>;
  readonly headers: Readonly<Record<string, string>>;
}

interface DispatchTarget extends NativeDestination {
  readonly upstreamModelId: string;
  readonly responseTypes: readonly string[];
}
export type NativePayload =
  | { readonly method: "POST"; readonly contentType: string; readonly bytes: ArrayBuffer }
  | { readonly method: "GET"; readonly contentType?: never; readonly bytes?: never };
export type NativeDispatch = DispatchTarget & NativePayload;
export type NativePost = DispatchTarget & Extract<NativePayload, { method: "POST" }>;

/** Snapshots the verified route identity required to bind a prepared plan to later attempts. */
export function createNativeBinding(route: ModelRoute): NativeBinding {
  if (!route.familyBindingRevision) {
    throw new AppError("conflict", "该协议族的接入配置有冲突，请先核实族根地址");
  }
  const family = modelEndpointDescriptor(route.protocol).protocolFamily;
  const binding: NativeBinding = {
    protocol: route.protocol,
    family,
    bindingRevision: route.bindingRevision,
    familyBindingRevision: route.familyBindingRevision,
    baseUrl: route.baseUrl,
    protocolVersion: route.protocolVersion ?? null,
    ...(route.familyPolicy !== undefined
      ? { familyPolicy: Object.freeze(structuredClone(route.familyPolicy)) }
      : {}),
  };
  return Object.freeze(binding);
}

/** Verifies that a route resolved at call or attempt time still matches the prepared binding. */
export function assertMatchingNativeBinding(
  expected: NativeBinding,
  actualRoute: ModelRoute,
): void {
  const actualFamily = modelEndpointDescriptor(actualRoute.protocol).protocolFamily;
  if (
    expected.protocol !== actualRoute.protocol ||
    expected.family !== actualFamily ||
    expected.bindingRevision !== actualRoute.bindingRevision ||
    expected.familyBindingRevision !== actualRoute.familyBindingRevision ||
    expected.baseUrl !== actualRoute.baseUrl ||
    expected.protocolVersion !== (actualRoute.protocolVersion ?? null) ||
    !isDeepStrictEqual(expected.familyPolicy, actualRoute.familyPolicy)
  ) {
    throw new AppError("stale-binding", "目标协议绑定已变更");
  }
}

export async function readBoundedNativeBody(
  body: ReadableStream<Uint8Array> | null,
  limit: number,
) {
  const reader = body?.getReader();
  if (!reader) throw invalidNative("缺少原生请求体");
  let count = 0;
  const pieces: Uint8Array[] = [];
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      count += next.value.byteLength;
      if (count > limit) {
        await reader.cancel();
        throw invalidNative("请求体超过大小限制");
      }
      pieces.push(next.value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(count);
  let offset = 0;
  for (const piece of pieces) {
    bytes.set(piece, offset);
    offset += piece.length;
  }
  return bytes;
}

/** Reads one bounded JSON chat request, parses endpoint intent, and checks family version headers. */
export async function readNativeChat(
  entry: NativeChatEntry,
  request: Request,
  params: Readonly<Record<string, string>>,
  registry: ProtocolRegistry = protocolRegistry,
): Promise<ParsedNativeChat> {
  if (
    request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !==
    "application/json"
  ) {
    throw invalidNative("原生聊天接口需要 JSON 请求");
  }
  if (Number(request.headers.get("content-length")) > MAX_NATIVE_CHAT_BYTES) {
    throw invalidNative("请求体超过大小限制");
  }
  const bytes = await readBoundedNativeBody(request.body, MAX_NATIVE_CHAT_BYTES);
  let raw: unknown;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    raw = JSON.parse(text);
  } catch {
    throw invalidNative("原生 JSON 请求无效");
  }
  if (!isPlainObject(raw)) {
    throw invalidNative("缺少所选协议要求的型号或输入");
  }
  const parsed = entry.endpoint.parse({
    params,
    query: new URL(request.url).searchParams,
    body: raw,
  });
  // A version header belongs to one family; another family's header cannot describe this entry.
  for (const other of registry.nativeFamilies()) {
    if (
      other !== entry.family &&
      other.versionHeader &&
      request.headers.has(other.versionHeader)
    ) {
      throw invalidNative("协议版本与当前绑定不符");
    }
  }
  const version = entry.family.versionHeader
    ? (request.headers.get(entry.family.versionHeader) ?? null)
    : null;
  return Object.freeze({
    protocol: entry.protocol,
    model: parsed.model,
    stream: parsed.stream,
    body: raw,
    bytes: bytes.buffer,
    version,
  });
}

/** Validates a parsed chat request against the prepared plan and produces one dispatch descriptor. */
export function prepareNativeChat(
  parsed: ParsedNativeChat,
  prepared: PreparedNativePlan,
  route: ModelRoute,
  registry: ProtocolRegistry = protocolRegistry,
): NativePost {
  if (parsed.protocol !== prepared.binding.protocol) {
    throw new AppError("conflict", "请求入口与准备上下文的协议不符");
  }
  assertMatchingNativeBinding(prepared.binding, route);
  const entry = registry.resolveNativeChat(route.protocol);
  if (entry.family.versionHeader && parsed.version !== null) {
    const expected = entry.family.versionHeaders(route)[entry.family.versionHeader];
    if (parsed.version !== expected) {
      throw invalidNative("协议版本与当前绑定不符");
    }
  }
  if (entry.descriptor.modelIdLocation === "path") {
    assertPlannedModel(parsed.model, prepared.plan, "请求路径");
  }
  const restored = entry.endpoint.restore(parsed.body, prepared.plan);
  validateNativeBody(restored, prepared.plan, route.protocol, registry);
  let bytes = parsed.bytes;
  if (restored !== parsed.body) {
    const encoded = new TextEncoder().encode(JSON.stringify(restored));
    if (encoded.byteLength > MAX_NATIVE_CHAT_BYTES) {
      throw invalidNative("请求体超过大小限制");
    }
    bytes = encoded.buffer as ArrayBuffer;
  }
  const target = entry.endpoint.target(prepared.plan.upstreamModelId, parsed.stream);
  return Object.freeze({
    binding: prepared.binding,
    relativePath: target.relativePath,
    query: Object.freeze({ ...prepared.fixedQuery, ...target.query }),
    headers: prepared.ruleHeaders,
    upstreamModelId: prepared.plan.upstreamModelId,
    method: "POST" as const,
    contentType: "application/json",
    responseTypes: parsed.stream
      ? ["text/event-stream", "application/json"]
      : ["application/json"],
    bytes,
  });
}
