import {
  modelEndpointDescriptor,
  type ModelRoute,
} from "@astra-conductor/contract/common";
import { AppError } from "../errors.js";
import type { Account, CredentialEnvelope } from "../models.js";
import type { HttpPort } from "../ports.js";
import { protocolRegistry, type ProtocolRegistry } from "../protocols/registry.js";
import type { ProviderOfferingModelPolicy } from "../providers/model-policy.js";
import {
  modelAuthorization,
  type ConnectionProviderSource,
} from "../providers/model-routes.js";
import { approvedBinaryBytes, approvedProxyBytes } from "./body.js";
import { readUpstreamStatus } from "./errors.js";
import { assertMatchingNativeBinding, type NativeDispatch } from "./request.js";

export const MAX_NATIVE_UPLOAD_BYTES = 32 * 1024 * 1024;
const DEFAULT_IDLE_TIMEOUT_MS = 180_000;

export interface TransferOptions {
  http: HttpPort;
  account: Account;
  envelope: CredentialEnvelope;
  /** The real route resolved for this attempt. */
  route: ModelRoute;
  policy?: ProviderOfferingModelPolicy;
  source?: ConnectionProviderSource;
  /** Combined client cancel and internal abort signal; idle timeout merges inside transfer. */
  signal: AbortSignal;
  /** Original client request signal, deciding whether abort closes or errors downstream. */
  requestSignal: AbortSignal;
  idleTimeoutMs?: number;
  registry?: ProtocolRegistry;
  check(): void;
  open(response: Response): void;
  abort(): void;
  /** Optional hook notified immediately before each upstream HTTP send attempt. */
  onSend?: () => void;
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
        idleAbort.abort(
          new AppError("network", "上游模型响应超时（长时间未收到数据）", true),
        );
      }, idleTimeoutMs);
    }
  };
  return { idleAbort, armIdleTimer, clearIdleTimer };
}

/**
 * Executes one authorized native attempt. Resolves only after the response has finished
 * or terminated, and guarantees each reader and listener is cleaned up exactly once.
 */
export async function transferNative(
  dispatch: NativeDispatch,
  options: TransferOptions,
): Promise<void> {
  const { account, envelope, route, source, signal, policy } = options;
  assertMatchingNativeBinding(dispatch.binding, route);
  const registry = options.registry ?? protocolRegistry;
  const family = registry.findNativeFamily(dispatch.binding.family);
  const descriptor = modelEndpointDescriptor(dispatch.binding.protocol);
  if (
    !family ||
    !registry.supportedEndpoints({ family: family.family }).includes(descriptor.protocol)
  )
    throw new AppError("capability-unavailable", "未登记的端点或协议族");
  if (dispatch.bytes && dispatch.bytes.byteLength > MAX_NATIVE_UPLOAD_BYTES)
    throw new AppError("validation", "请求体超过大小限制");
  if (
    !dispatch.relativePath ||
    /[?#\\]/.test(dispatch.relativePath) ||
    /(^|\/)(\.|%2e){1,2}(\/|$)/i.test(dispatch.relativePath)
  )
    throw new AppError("validation", "无效的协议路径");
  const url = new URL(route.baseUrl.replace(/\/+$/, "") + "/" + dispatch.relativePath);
  for (const [name, value] of Object.entries(dispatch.query)) {
    url.searchParams.set(name, value);
  }

  const outgoing = new Headers(dispatch.headers);
  for (const [key, value] of Object.entries(
    modelAuthorization(
      account,
      envelope,
      route,
      dispatch.upstreamModelId,
      descriptor.operation,
      source,
      policy,
    ),
  )) {
    outgoing.set(key, value);
  }
  if (dispatch.contentType) outgoing.set("Content-Type", dispatch.contentType);
  else outgoing.delete("Content-Type");
  outgoing.set("Accept", dispatch.responseTypes.join(", "));
  const idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
  const { idleAbort, armIdleTimer, clearIdleTimer } = createIdleTimer(idleTimeoutMs);
  const effectiveSignal = AbortSignal.any([signal, idleAbort.signal]);
  effectiveSignal.throwIfAborted();
  armIdleTimer();
  options.onSend?.();

  let response: Response;
  try {
    response = await options.http.fetch(url, {
      method: dispatch.method,
      body: dispatch.bytes,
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
    try {
      throw await readUpstreamStatus(response, secrets, family);
    } finally {
      clearIdleTimer();
    }
  }

  const media = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  const stream = media !== "application/json";
  if (!response.body || !media || !dispatch.responseTypes.includes(media)) {
    clearIdleTimer();
    await response.body?.cancel().catch(() => {});
    throw new AppError("upstream", "上游返回的媒体类型与协议不符");
  }

  const reader = response.body.getReader();
  const bytes =
    stream && media !== "text/event-stream"
      ? approvedBinaryBytes(reader, secrets, effectiveSignal)
      : approvedProxyBytes(reader, stream, secrets, effectiveSignal);
  const headers = new Headers({
    "content-type": media,
    "cache-control": "no-store, no-transform",
  });

  let resolveDone!: () => void;
  let rejectDone!: (error: unknown) => void;
  const done = new Promise<void>((ok, bad) => {
    resolveDone = ok;
    rejectDone = bad;
  });
  void done.catch(() => {});

  let settled = false;
  let cleaned = false;
  let downstream: ReadableStreamDefaultController<Uint8Array> | undefined;

  const finishOk = () => {
    if (settled) return;
    settled = true;
    clearIdleTimer();
    resolveDone();
  };
  const finishErr = (error: unknown) => {
    if (settled) return;
    settled = true;
    clearIdleTimer();
    rejectDone(error);
  };
  const cleanup = async () => {
    if (cleaned) return;
    cleaned = true;
    clearIdleTimer();
    effectiveSignal.removeEventListener("abort", onAbort);
    await reader.cancel().catch(() => {});
    try {
      reader.releaseLock();
    } catch {
      /* Reader lock may already be released after terminal error. */
    }
  };
  const onAbort = () => {
    clearIdleTimer();
    if (
      options.requestSignal.aborted ||
      (effectiveSignal.reason instanceof Error &&
        effectiveSignal.reason.name === "AbortError")
    ) {
      try {
        downstream?.close();
      } catch {
        /* The client already closed its reader. */
      }
    } else {
      try {
        downstream?.error(new Error("模型响应已中止"));
      } catch {
        /* Downstream already closed or errored. */
      }
    }
    void reader.cancel().catch(() => {});
    if (idleAbort.signal.aborted && idleAbort.signal.reason instanceof AppError) {
      finishErr(idleAbort.signal.reason);
    } else {
      finishErr(new AppError("network", "模型请求已取消或超时", true));
    }
  };

  effectiveSignal.addEventListener("abort", onAbort, { once: true });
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
      options.open(
        new Response(Buffer.concat(chunks), { status: response.status, headers }),
      );
      finishOk();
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
                    try {
                      controller.close();
                    } catch {
                      /* Already closed by abort. */
                    }
                    finishOk();
                  } else {
                    armIdleTimer();
                    controller.enqueue(part.value);
                  }
                } catch (err) {
                  clearIdleTimer();
                  const streamError =
                    err instanceof AppError &&
                    err.code === "upstream" &&
                    err.message === "无法安全转发模型响应"
                      ? err
                      : new Error("无法继续读取模型响应");
                  try {
                    controller.error(streamError);
                  } catch {
                    /* Already closed or errored. */
                  }
                  finishErr(err);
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
    if (effectiveSignal.aborted) onAbort();
    await done;
  } finally {
    await cleanup();
  }
}
