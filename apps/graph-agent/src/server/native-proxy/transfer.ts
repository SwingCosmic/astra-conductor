import {
  AppError,
  applyModelRouteQuery,
  modelAuthorization,
  modelDirectoryUrl,
  readModelJson,
  type Account,
  type ConnectionProviderSource,
  type CredentialEnvelope,
  type HttpPort,
  type ProviderOfferingModelPolicy,
} from "@astra-conductor/core/internal";
import {
  modelEndpointDescriptor,
  type CommandContext,
  type ModelRoute,
} from "@astra-conductor/contract/common";
import type { NativeChatProtocol } from "@astra-conductor/contract/graph-agent";
import { approvedProxyBytes } from "./body.js";

export interface NativeDirectory extends CommandContext {
  family: "openai" | "anthropic" | "gemini";
  accountId: string;
  revision: string;
  query: URLSearchParams;
}
export interface NativeChat {
  prepareId: string;
  protocol: NativeChatProtocol;
  bytes: ArrayBuffer;
  body: Record<string, unknown>;
  /** 仅 Gemini：模型名位于 URL 路径，流式由 `:streamGenerateContent` 动作表达而非请求体字段。 */
  model?: string;
  stream?: boolean;
}
export type NativeInput = NativeDirectory | NativeChat;

/** Gemini 以路径动作表达流式；其余协议读取原生请求体的 `stream`。 */
export function nativeChatStreams(input: NativeChat): boolean {
  return input.protocol === "gemini-generate-content"
    ? input.stream === true
    : input.body.stream === true;
}

export class UpstreamStatus extends AppError {
  constructor(
    readonly status: number,
    readonly retryAfter: string | null,
    readonly nativeType?: string,
  ) {
    super(
      status === 401 ? "authentication" : "upstream",
      "上游接口请求失败（HTTP " + status + "）",
    );
  }
}

const DEFAULT_CHAT_IDLE_TIMEOUT_MS = 180_000;
const DEFAULT_DIRECTORY_TIMEOUT_MS = 45_000;

interface Transfer {
  http: HttpPort;
  account: Account;
  envelope: CredentialEnvelope;
  route: ModelRoute;
  policy?: ProviderOfferingModelPolicy;
  source?: ConnectionProviderSource;
  url: URL;
  modelId?: string;
  ruleHeaders?: Record<string, string>;
  bodyBytes?: ArrayBuffer;
  signal: AbortSignal;
  requestSignal: AbortSignal;
  idleTimeoutMs?: number;
  check(): void;
  open(response: Response): void;
  abort(): void;
}

export function nativeDestination(
  input: NativeInput,
  account: Account,
  route: ModelRoute,
  path?: string,
  policy?: ProviderOfferingModelPolicy,
  source?: ConnectionProviderSource,
) {
  const chat = "bytes" in input;
  const relativePath = path ?? modelEndpointDescriptor(route.protocol).relativePath;
  const url = chat
    ? applyModelRouteQuery(new URL(route.baseUrl.replace(/\/+$/, "") + "/" + relativePath), route)
    : modelDirectoryUrl(account, route, policy, source);
  if (!chat) {
    const allowed =
      input.family === "anthropic"
        ? ["before_id", "after_id", "limit"]
        : input.family === "gemini"
          ? ["pageToken", "pageSize"]
          : ["after", "limit"];
    const fixed = new Set(url.searchParams.keys());
    for (const [key, value] of input.query) {
      if (
        !allowed.includes(key) ||
        fixed.has(key) ||
        url.searchParams.has(key) ||
        value.length > 512
      )
        throw new AppError("validation", "目录分页参数无效或已由供应商绑定");
      url.searchParams.append(key, value);
    }
  }
  // Only Gemini needs the query: its action streams as server-sent events with alt=sse.
  if (chat && input.protocol === "gemini-generate-content" && nativeChatStreams(input))
    url.searchParams.set("alt", "sse");
  return url;
}
export function createIdleTimer(idleTimeoutMs: number) {
  const idleAbort = new AbortController();
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  const clearIdleTimer = () => {
    if (idleTimer !== undefined) {
      clearTimeout(idleTimer);
      idleTimer = undefined;
    }
  };
  const armIdleTimer = () => {
    clearIdleTimer();
    if (idleTimeoutMs > 0 && Number.isFinite(idleTimeoutMs)) {
      idleTimer = setTimeout(() => {
        idleAbort.abort(new AppError("network", "上游模型响应超时（长时间未收到数据）", true));
      }, idleTimeoutMs);
    }
  };
  return { idleAbort, armIdleTimer, clearIdleTimer };
}
export async function mapUpstreamStatus(response: Response, secrets: readonly string[]) {
  const types = [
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
  ];
  let reported: string | undefined;
  if (response.headers.get("content-type")?.split(";")[0].trim() === "application/json") {
    try {
      const data = (await readModelJson(response, 16 * 1024, () => {
        throw new Error();
      })) as { error?: { type?: unknown } };
      const type = data?.error?.type;
      if (
        typeof type === "string" &&
        types.includes(type) &&
        !secrets.some((s) => type.includes(s))
      )
        reported = type;
    } catch {
      /* Use the HTTP status when an upstream has no bounded native error. */
    }
  } else await response.body?.cancel().catch(() => {});
  const retry = response.headers.get("retry-after");
  return new UpstreamStatus(
    response.status,
    retry &&
    (/^\d{1,9}$/.test(retry) || /^\w{3}, \d{2} \w{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(retry)) &&
    !secrets.some((s) => retry.includes(s))
      ? retry
      : null,
    reported,
  );
}
export async function transferNative(input: NativeInput, options: Transfer) {
  const { account, envelope, route, source, signal, url, policy } = options;
  const chat = "bytes" in input;
  const outgoing = new Headers(options.ruleHeaders);
  for (const [key, value] of Object.entries(
    modelAuthorization(
      account,
      envelope,
      route,
      options.modelId,
      chat ? "chat" : "models",
      source,
      policy,
    ),
  ))
    outgoing.set(key, value);
  if (chat) outgoing.set("Content-Type", "application/json");
  outgoing.set(
    "Accept",
    chat && nativeChatStreams(input) ? "text/event-stream, application/json" : "application/json",
  );
  const idleTimeoutMs =
    options.idleTimeoutMs ?? (chat ? DEFAULT_CHAT_IDLE_TIMEOUT_MS : DEFAULT_DIRECTORY_TIMEOUT_MS);
  const { idleAbort, armIdleTimer, clearIdleTimer } = createIdleTimer(idleTimeoutMs);
  const effectiveSignal = AbortSignal.any([signal, idleAbort.signal]);
  effectiveSignal.throwIfAborted();
  armIdleTimer();
  let response: Response;
  try {
    response = await options.http.fetch(url, {
      method: chat ? "POST" : "GET",
      ...(chat && { body: options.bodyBytes ?? input.bytes }),
      headers: outgoing,
      credentials: "omit",
      redirect: "manual",
      signal: effectiveSignal,
    });
  } catch {
    clearIdleTimer();
    if (idleAbort.signal.aborted && idleAbort.signal.reason instanceof AppError) {
      throw idleAbort.signal.reason;
    }
    throw new AppError("network", "无法连接上游接口", true);
  }
  armIdleTimer();
  const secrets = Object.values(envelope.secrets).filter(
    (s): s is string => typeof s === "string" && !!s,
  );
  if (!response.ok) {
    clearIdleTimer();
    throw await mapUpstreamStatus(response, secrets);
  }
  const media = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  const stream = media === "text/event-stream";
  if (!response.body || !(media === "application/json" || (chat && stream))) {
    clearIdleTimer();
    await response.body?.cancel().catch(() => {});
    throw new AppError("upstream", "上游返回的媒体类型与协议不符");
  }
  const reader = response.body.getReader();
  const bytes = approvedProxyBytes(
    reader,
    stream,
    secrets,
    effectiveSignal,
    chat
      ? undefined
      : (value) => {
          const list = value as {
            data?: unknown;
            models?: unknown;
            object?: unknown;
            has_more?: unknown;
          } | null;
          const valid =
            input.family === "gemini"
              ? Array.isArray(list?.models) || Array.isArray(list?.data)
              : Array.isArray(list?.data) &&
                (input.family === "openai"
                  ? list.object === undefined || list.object === "list"
                  : typeof list.has_more === "boolean");
          if (!valid) throw new AppError("upstream", "上游响应不符合该协议族的模型目录格式");
        },
  );
  const headers = new Headers({
    "content-type": media!,
    "cache-control": "no-store, no-transform",
  });
  let resolve!: () => void, reject!: (error: unknown) => void;
  const done = new Promise<void>((ok, bad) => {
    resolve = ok;
    reject = bad;
  });
  void done.catch(() => {});
  let downstream: ReadableStreamDefaultController<Uint8Array> | undefined;
  const cancel = () => {
    clearIdleTimer();
    if (
      options.requestSignal.aborted ||
      (effectiveSignal.reason instanceof Error && effectiveSignal.reason.name === "AbortError")
    ) {
      try {
        downstream?.close();
      } catch {
        /* The client already closed its reader. */
      }
    } else downstream?.error(new Error("模型响应已中止"));
    void reader.cancel().catch(() => {});
    if (idleAbort.signal.aborted && idleAbort.signal.reason instanceof AppError) {
      reject(idleAbort.signal.reason);
    } else {
      reject(new AppError("network", "模型请求已取消或超时", true));
    }
  };
  effectiveSignal.addEventListener("abort", cancel, { once: true });
  try {
    if (!stream) {
      const chunks: Uint8Array[] = [];
      for await (const chunk of bytes) {
        armIdleTimer();
        chunks.push(chunk);
      }
      clearIdleTimer();
      effectiveSignal.throwIfAborted();
      options.check();
      options.open(new Response(Buffer.concat(chunks), { status: response.status, headers }));
      resolve();
    } else {
      options.check();
      options.open(
        new Response(
          new ReadableStream<Uint8Array>(
            {
              start(controller) {
                downstream = controller;
              },
              async pull(controller) {
                try {
                  const part = await bytes.next();
                  effectiveSignal.throwIfAborted();
                  options.check();
                  if (part.done) {
                    clearIdleTimer();
                    controller.close();
                    resolve();
                  } else {
                    armIdleTimer();
                    controller.enqueue(part.value);
                  }
                } catch (err) {
                  clearIdleTimer();
                  controller.error(new Error("无法继续读取模型响应"));
                  reject(err);
                }
              },
              cancel() {
                clearIdleTimer();
                options.abort();
              },
            },
            { highWaterMark: 0 },
          ),
          { status: response.status, headers },
        ),
      );
    }
    if (effectiveSignal.aborted) cancel();
    await done;
  } finally {
    clearIdleTimer();
    effectiveSignal.removeEventListener("abort", cancel);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
