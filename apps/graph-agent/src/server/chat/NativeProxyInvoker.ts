import type {
  INativeProxyInvoker,
  NativeProxyInvocationInput,
  NativeProxyInvocationResult,
} from "./ports.js";
import type { GraphChatService } from "./service.js";

export type TrackOperation = <T>(operation: () => Promise<T>) => Promise<T>;

/**
 * In-process adapter implementing `INativeProxyInvoker` over `GraphChatService`.
 * Reuses the exact native proxy compilation, live binding check, `models.watchCall`,
 * `withModelCredential` 401 single-refresh retry, and `SecretGuard` pipeline while
 * isolating upstream cancellation to the caller's server-owned `AbortSignal`.
 */
export class NativeProxyInvoker implements INativeProxyInvoker {
  constructor(
    private readonly chat: Pick<GraphChatService, "invokeNative">,
    private readonly track: TrackOperation = operation => operation(),
  ) {}

  async invoke(input: NativeProxyInvocationInput): Promise<NativeProxyInvocationResult> {
    const response = await this.chat.invokeNative(input, this.track);
    const contentType =
      response.headers.get("content-type") ?? "application/octet-stream";
    const body =
      response.body ??
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.close();
        },
      });
    return {
      httpStatus: response.status,
      contentType,
      body,
    };
  }
}
