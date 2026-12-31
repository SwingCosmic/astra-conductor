import { createHash } from "node:crypto";
import type { NativeChatProtocol } from "@astra-conductor/contract/graph-agent";
import {
  AppError,
  MAX_NATIVE_CHAT_BYTES,
  protocolRegistry,
  type ParsedNativeChat,
  type PreparedNativePlan,
} from "@astra-conductor/core/internal";
import type { JsonObject } from "./ports.js";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Parses an in-process native body through the registered Core endpoint parser. */
export function buildParsedNativeChat(
  protocol: NativeChatProtocol,
  nativeBody: JsonObject,
  plan: PreparedNativePlan,
  options: { readonly stream?: boolean; readonly model?: string } = {},
): ParsedNativeChat {
  if (!isPlainObject(nativeBody)) {
    throw new AppError("validation", "缺少所选协议要求的型号或输入");
  }
  const encoded = new TextEncoder().encode(JSON.stringify(nativeBody));
  if (encoded.byteLength > MAX_NATIVE_CHAT_BYTES) {
    throw new AppError("validation", "请求体超过大小限制");
  }
  const entry = protocolRegistry.resolveNativeChat(protocol);
  let params: Record<string, string> = {};
  let query = new URLSearchParams();
  if (entry.descriptor.modelIdLocation === "path") {
    const stream = options.stream ?? false;
    const model = options.model ?? plan.plan.upstreamModelId;
    const target = entry.endpoint.target(model, stream);
    const segment = target.relativePath.split("/").at(-1) ?? "";
    params = { modelAction: decodeURIComponent(segment) };
    query = new URLSearchParams(target.query);
  }
  const parsed = entry.endpoint.parse({
    params,
    query,
    body: nativeBody,
  });
  return Object.freeze({
    protocol,
    model: parsed.model,
    stream: parsed.stream,
    body: nativeBody,
    bytes: encoded.buffer as ArrayBuffer,
    version: null,
  });
}

export function hashPromptSnapshot(text: string): string | undefined {
  if (!text) return undefined;
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function computeEffectivePromptSnapshotHash(
  protocol: NativeChatProtocol,
  credentialFreeBody: JsonObject,
  fallbackHash?: string,
): string | undefined {
  const translator = protocolRegistry.resolveChatTranslator(protocol);
  const extracted = translator.extractSystemPrompt(credentialFreeBody);
  return hashPromptSnapshot(extracted) ?? fallbackHash;
}
