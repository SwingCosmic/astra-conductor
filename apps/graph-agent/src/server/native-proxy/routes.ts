import { Hono } from "hono";
import {
  nativeChatPaths,
  protocolFamilyDescriptors,
  type NativeChatProtocol,
} from "@astra-conductor/contract/graph-agent";
import { AppError } from "@astra-conductor/core/internal";
import { errorStatus, publicError } from "@astra-conductor/core/http";
import { UpstreamStatus, type NativeInput } from "./transfer.js";
import type { GraphServices } from "../services.js";

const base = "/api/v1/graph-agent/proxy";
const maxNativeChatBytes = 4 * 1024 * 1024;
const invalid = (message: string) => new AppError("validation", message);
const chatFamilies: Record<NativeChatProtocol, "openai" | "anthropic" | "gemini"> = {
  "openai-chat": "openai",
  "openai-responses": "openai",
  "anthropic-messages": "anthropic",
  "gemini-generate-content": "gemini",
};
function header(headers: Headers, name: string) {
  const value = headers.get("X-GraphAgent-" + name);
  if (!value || !/^[!-~]{1,256}$/.test(value)) throw invalid("缺少有效的绑定上下文");
  return value;
}
/**
 * Gemini path segment `{model}:generateContent` or `{model}:streamGenerateContent`.
 * Only the SSE form of streaming is proxied; any other query stays client-side.
 */
function readGeminiAction(request: Request, modelAction: string | undefined) {
  const match = modelAction && /^(.+):(generateContent|streamGenerateContent)$/.exec(modelAction);
  if (!match)
    throw invalid("Gemini 原生路径需要 {model}:generateContent 或 :streamGenerateContent");
  const url = new URL(request.url);
  const stream = match[2] === "streamGenerateContent";
  const sse = url.searchParams.size === 1 && url.searchParams.get("alt") === "sse";
  if (stream ? !sse : url.searchParams.size !== 0)
    throw invalid(
      stream ? "Gemini 流式对话需要且只接受 alt=sse" : "非流式 Gemini 对话不接受查询参数",
    );
  return { model: match[1]!, stream };
}
async function readChat(request: Request, protocol: NativeChatProtocol, gemini = false) {
  if (
    // Gemini 的 alt=sse 已由 readGeminiAction 校验。
    (!gemini && new URL(request.url).search !== "") ||
    request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json"
  )
    throw invalid("原生聊天接口需要 JSON 请求");
  if (Number(request.headers.get("content-length")) > maxNativeChatBytes)
    throw invalid("请求体超过大小限制");
  const reader = request.body?.getReader();
  if (!reader) throw invalid("缺少原生请求体");
  let count = 0;
  const pieces: Uint8Array[] = [];
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      count += next.value.byteLength;
      if (count > maxNativeChatBytes) {
        await reader.cancel();
        throw invalid("请求体超过大小限制");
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
  let body: Record<string, unknown>;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    body = JSON.parse(text);
  } catch {
    throw invalid("原生 JSON 请求无效");
  }
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    // Gemini names the model and the action in the path instead of the body.
    (!gemini &&
      (typeof body.model !== "string" ||
        !body.model ||
        (body.stream !== undefined && typeof body.stream !== "boolean"))) ||
    (protocol === "openai-responses"
      ? !(typeof body.input === "string" || Array.isArray(body.input))
      : !Array.isArray(gemini ? body.contents : body.messages))
  )
    throw invalid("缺少所选协议要求的型号或输入");
  if (gemini && body.stream !== undefined)
    throw invalid("Gemini 流式由路径动作表达，请求体不接受 stream 字段");
  return { body, bytes: bytes.buffer };
}

const faultTypes: Partial<Record<number, string>> = {
  401: "authentication_error",
  403: "permission_error",
  404: "not_found_error",
  429: "rate_limit_error",
};
function fault(family: string, error: unknown) {
  const safe = publicError(error);
  const status = error instanceof UpstreamStatus ? error.status : errorStatus(safe);
  const type = faultTypes[status] ?? (status < 500 ? "invalid_request_error" : "api_error");
  const detail = {
    type: (error instanceof UpstreamStatus && error.nativeType) || type,
    message: safe.message,
  };
  const headers = new Headers({ "cache-control": "no-store" });
  if (error instanceof UpstreamStatus && error.retryAfter)
    headers.set("retry-after", error.retryAfter);
  if (status === 304) return new Response(null, { status, headers });
  return Response.json(
    family === "anthropic" ? { type: "error", error: detail } : { error: detail },
    { status, headers },
  );
}
export function createNativeProxyRoutes(services: GraphServices) {
  const app = new Hono();
  const respond = async (
    request: Request,
    family: "openai" | "anthropic" | "gemini",
    protocol?: NativeChatProtocol,
    modelAction?: string,
  ) => {
    try {
      const h = request.headers;
      const gemini = protocol === "gemini-generate-content";
      const action = gemini ? readGeminiAction(request, modelAction) : undefined;
      const input: NativeInput = protocol
        ? {
            prepareId: header(h, "Prepare-Id"),
            protocol,
            ...(await readChat(request, protocol, gemini)),
            ...(action ?? {}),
          }
        : {
            instanceId: header(h, "Instance-Id"),
            contextId: header(h, "Context-Id"),
            family,
            accountId: header(h, "Account-Id"),
            revision: header(h, "Family-Binding-Revision"),
            query: new URL(request.url).searchParams,
          };
      return await services.chat.proxy(input, h, request.signal, services.track);
    } catch (error) {
      return fault(family, error);
    }
  };
  for (const protocol of Object.keys(nativeChatPaths) as NativeChatProtocol[])
    app.post(nativeChatPaths[protocol], (c) =>
      respond(c.req.raw, chatFamilies[protocol], protocol, c.req.param("modelAction")),
    );
  for (const family of ["openai", "anthropic", "gemini"] as const) {
    const versionPath = protocolFamilyDescriptors[family].nativeVersionPath;
    app.get(base + "/" + family + versionPath + "/models", (c) => respond(c.req.raw, family));
    app.all(base + "/" + family + "/*", () =>
      fault(family, new AppError("not-found", "未知协议端点")),
    );
  }
  app.all(base + "/*", () => fault("openai", new AppError("not-found", "未知协议族")));
  return app;
}
