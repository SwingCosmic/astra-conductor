import { AppError } from "../errors.js";
import type { NativeFamily } from "../protocols/types.js";
import { readModelJson } from "../providers/model-response.js";

/** An upstream refusal reduced to its status, a safe native type and a safe retry hint. */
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

const maxErrorBytes = 16 * 1024;
const retryAfterPattern = /^\d{1,9}$|^\w{3}, \d{2} \w{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/;

/**
 * Reads a failed upstream response without letting its content through: at most 16 KiB of
 * JSON, a native type the family knows and a `retry-after` in one of two safe shapes. A value
 * that carries a credential is dropped, as is the whole body when it is not bounded JSON.
 */
export async function readUpstreamStatus(
  response: Response,
  secrets: readonly string[],
  family?: NativeFamily,
): Promise<UpstreamStatus> {
  let reported: string | undefined;
  if (response.headers.get("content-type")?.split(";")[0].trim() === "application/json") {
    try {
      const data = await readModelJson(response, maxErrorBytes, () => {
        throw new Error();
      });
      const type = family?.readErrorType(data);
      if (type && !secrets.some(secret => type.includes(secret))) reported = type;
    } catch {
      /* Use the HTTP status when an upstream has no bounded native error. */
    }
  } else await response.body?.cancel().catch(() => {});
  const retry = response.headers.get("retry-after");
  return new UpstreamStatus(
    response.status,
    retry &&
    retryAfterPattern.test(retry) &&
    !secrets.some(secret => retry.includes(secret))
      ? retry
      : null,
    reported,
  );
}

/**
 * Decides whether the credential coordinator may rotate and retry a native call once: only
 * an upstream HTTP 401 before the response was published and while the call is still active.
 */
export function nativeAuthRecovery(
  error: unknown,
  state: { readonly published: boolean; readonly aborted: boolean },
): boolean {
  return (
    !state.published &&
    !state.aborted &&
    error instanceof UpstreamStatus &&
    error.status === 401
  );
}
