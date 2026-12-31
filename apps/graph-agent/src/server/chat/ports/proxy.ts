import type {
  CommandContext,
  ModelSelection,
  NativeChatProtocol,
  ChatThinkingOverride,
} from "@astra-conductor/contract/graph-agent";
import type {
  ChatBindingFingerprint,
  ChatJsonObject,
} from "@astra-conductor/core/internal";

export type JsonObject = ChatJsonObject;
export type BindingFingerprint = ChatBindingFingerprint;

export function serializeBindingFingerprint(fingerprint: BindingFingerprint): string {
  return JSON.stringify([
    fingerprint.providerId,
    fingerprint.offeringId,
    fingerprint.accountId,
    fingerprint.protocol,
    fingerprint.upstreamModelId,
    fingerprint.bindingRevision,
  ]);
}

export interface PreparedNativeDispatchEvent {
  credentialFreeBody: JsonObject;
  promptSnapshotHash?: string;
  upstreamModelId: string;
  bindingRevision: string;
  offeringId?: string;
}

export interface NativeProxyInvocationInput {
  protocol: NativeChatProtocol;
  selection: ModelSelection;
  expectedSettingsRevision: string;
  expectedBindingRevision: string;
  thinking?: ChatThinkingOverride;
  nativeBody: JsonObject;
  commandContext?: CommandContext;
  prepareId?: string;
  /** Gemini-only action selector: true -> :streamGenerateContent?alt=sse, false -> :generateContent. */
  stream?: boolean;
  /** Gemini-only optional model path override. */
  model?: string;
  /** Invoked for each actual upstream send and 401 refresh attempt, including failure paths. */
  onTransportAttempt: (event: "send" | "auth-refresh") => void;
  /** Invoked once per logical call after final route compilation and before credential injection. */
  onPreparedDispatch: (dispatch: PreparedNativeDispatchEvent) => Promise<void> | void;
  /** Server-owned cancellation signal decoupled from frontend HTTP connections. */
  signal: AbortSignal;
}

export interface NativeProxyInvocationResult {
  httpStatus: number;
  contentType: string;
  /** Native response stream already scanned by SecretGuard. */
  body: ReadableStream<Uint8Array>;
}

/** In-process invocation port from chat translation layer into the native transparent proxy. */
export interface INativeProxyInvoker {
  invoke(input: NativeProxyInvocationInput): Promise<NativeProxyInvocationResult>;
}
