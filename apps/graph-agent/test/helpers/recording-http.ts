import type { HttpPort } from "@astra-conductor/core/internal";

export interface RecordedAttempt {
  readonly url: string;
  readonly method: string;
  /** Request headers whose value carries no credential. */
  readonly headers: Record<string, string>;
  /** Names of request headers that carried a credential value. */
  readonly secretHeaders: readonly string[];
  readonly bytes: ArrayBuffer | null;
  readonly signal: AbortSignal | undefined;
}

const credentialHeaders = new Set(["authorization", "x-api-key", "x-goog-api-key"]);

/** An HttpPort double that records each attempt without keeping credential values. */
export function recordingHttp(
  respond: (
    attempt: RecordedAttempt,
    init: RequestInit | undefined,
  ) => Response | Promise<Response>,
  secrets: readonly string[] = [],
) {
  const attempts: RecordedAttempt[] = [];
  const http: HttpPort = {
    async fetch(input, init) {
      const target = new URL(input instanceof Request ? input.url : String(input));
      const headers = new Headers(init?.headers);
      const recorded: Record<string, string> = {};
      const hidden: string[] = [];
      headers.forEach((value, name) => {
        if (
          credentialHeaders.has(name) ||
          secrets.some(secret => value.includes(secret))
        ) {
          hidden.push(name);
        } else recorded[name] = value;
      });
      const bytes =
        typeof init?.body === "string"
          ? (new TextEncoder().encode(init.body).buffer as ArrayBuffer)
          : init?.body instanceof ArrayBuffer
            ? init.body
            : null;
      const attempt: RecordedAttempt = {
        url: target.href,
        method: init?.method ?? "GET",
        headers: recorded,
        secretHeaders: hidden,
        bytes,
        signal: init?.signal ?? undefined,
      };
      attempts.push(attempt);
      return respond(attempt, init);
    },
  };
  return { http, attempts };
}
