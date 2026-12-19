/** Fictional native inputs shared by endpoint, family and proxy cases. No real keys or hosts. */
export type SampleChatProtocol =
  | "openai-chat"
  | "openai-responses"
  | "anthropic-messages"
  | "gemini-generate-content";

export const proxyPrefix = "/api/v1/graph-agent/proxy";

/** The alias proves a path or body may carry the local ID while the upstream gets the mapped one. */
export const chatModel = Object.freeze({ local: "demo", upstream: "team/flash" });
export const chatEffort = Object.freeze({ plan: "high", gemini: "HIGH" });

const message = { role: "user", content: "你好" };
const extensions = { trace: "fictional-trace", nested: { keep: true } };
const functionTool = {
  type: "function",
  function: {
    name: "lookup",
    description: "fictional tool",
    parameters: { type: "object", properties: { q: { type: "string" } } },
  },
};

export interface ChatSample {
  /** Local non-streaming path, including the proxy prefix. */
  readonly path: string;
  /** Local streaming path. */
  readonly streamPath: string;
  /** Relative path sent upstream for the non-streaming action. */
  readonly upstreamPath: string;
  /** Relative path sent upstream for the streaming action. */
  readonly upstreamStreamPath: string;
  /** Unmodified request: it already carries the upstream model and the planned effort. */
  readonly request: Readonly<Record<string, unknown>>;
  /** The same request naming the local model and omitting the effort. */
  readonly alias: Readonly<Record<string, unknown>>;
  /** The unmodified request with an effort the plan did not choose. */
  readonly tampered: Readonly<Record<string, unknown>>;
}

const local = (operation: string) => proxyPrefix + operation;
const geminiAction = (model: string, action: string) =>
  "models/" + encodeURIComponent(model) + ":" + action;

export const chatSamples: Readonly<Record<SampleChatProtocol, ChatSample>> =
  Object.freeze({
    "openai-chat": {
      path: local("/openai/v1/chat/completions"),
      streamPath: local("/openai/v1/chat/completions"),
      upstreamPath: "chat/completions",
      upstreamStreamPath: "chat/completions",
      request: {
        model: chatModel.upstream,
        messages: [message],
        reasoning_effort: chatEffort.plan,
        stream: false,
        tools: [functionTool],
        metadata: extensions,
      },
      alias: {
        model: chatModel.local,
        messages: [message],
        stream: false,
        tools: [functionTool],
        metadata: extensions,
      },
      tampered: {
        model: chatModel.upstream,
        messages: [message],
        reasoning_effort: "low",
        stream: false,
        tools: [functionTool],
        metadata: extensions,
      },
    },
    "openai-responses": {
      path: local("/openai/v1/responses"),
      streamPath: local("/openai/v1/responses"),
      upstreamPath: "responses",
      upstreamStreamPath: "responses",
      request: {
        model: chatModel.upstream,
        input: [{ role: "user", content: [{ type: "input_text", text: "你好" }] }],
        reasoning: { effort: chatEffort.plan, summary: "auto" },
        include: ["reasoning.encrypted_content"],
        store: false,
        stream: false,
        metadata: extensions,
      },
      alias: {
        model: chatModel.local,
        input: [{ role: "user", content: [{ type: "input_text", text: "你好" }] }],
        reasoning: { summary: "auto" },
        store: false,
        stream: false,
        metadata: extensions,
      },
      tampered: {
        model: chatModel.upstream,
        input: [{ role: "user", content: [{ type: "input_text", text: "你好" }] }],
        reasoning: { effort: "low", summary: "auto" },
        store: false,
        stream: false,
        metadata: extensions,
      },
    },
    "anthropic-messages": {
      path: local("/anthropic/v1/messages"),
      streamPath: local("/anthropic/v1/messages"),
      upstreamPath: "messages",
      upstreamStreamPath: "messages",
      request: {
        model: chatModel.upstream,
        max_tokens: 1024,
        system: "fictional policy",
        messages: [message],
        output_config: { effort: chatEffort.plan },
        stream: false,
        tools: [
          {
            name: "lookup",
            description: "fictional tool",
            input_schema: { type: "object" },
          },
        ],
        metadata: extensions,
      },
      alias: {
        model: chatModel.local,
        max_tokens: 1024,
        system: "fictional policy",
        messages: [message],
        stream: false,
        tools: [
          {
            name: "lookup",
            description: "fictional tool",
            input_schema: { type: "object" },
          },
        ],
        metadata: extensions,
      },
      tampered: {
        model: chatModel.upstream,
        max_tokens: 1024,
        system: "fictional policy",
        messages: [message],
        output_config: { effort: "low" },
        stream: false,
        tools: [
          {
            name: "lookup",
            description: "fictional tool",
            input_schema: { type: "object" },
          },
        ],
        metadata: extensions,
      },
    },
    "gemini-generate-content": {
      path:
        proxyPrefix +
        "/gemini/v1beta/" +
        geminiAction(chatModel.upstream, "generateContent"),
      streamPath:
        proxyPrefix +
        "/gemini/v1beta/" +
        geminiAction(chatModel.local, "streamGenerateContent") +
        "?alt=sse",
      upstreamPath: geminiAction(chatModel.upstream, "generateContent"),
      upstreamStreamPath:
        geminiAction(chatModel.upstream, "streamGenerateContent") + "?alt=sse",
      request: {
        contents: [message],
        generationConfig: {
          temperature: 0.5,
          thinkingConfig: { thinkingLevel: chatEffort.gemini, includeThoughts: true },
        },
        tools: [
          { functionDeclarations: [{ name: "lookup", description: "fictional tool" }] },
        ],
        labels: extensions,
      },
      alias: {
        contents: [message],
        generationConfig: { temperature: 0.5 },
        labels: extensions,
      },
      tampered: {
        contents: [message],
        generationConfig: { temperature: 0.5, thinkingConfig: { thinkingLevel: "LOW" } },
        labels: extensions,
      },
    },
  });

export interface DirectorySample {
  readonly path: string;
  readonly pageKeys: readonly string[];
  readonly cursorKey: string;
  readonly page: Readonly<Record<string, unknown>>;
  readonly malformed: Readonly<Record<string, unknown>>;
}

export const directorySamples: Readonly<
  Record<"openai" | "anthropic" | "gemini", DirectorySample>
> = Object.freeze({
  openai: {
    path: proxyPrefix + "/openai/v1/models",
    pageKeys: ["after", "limit"],
    cursorKey: "after",
    page: { object: "list", data: [{ id: "fictional-a" }] },
    malformed: { object: "list", data: {} },
  },
  anthropic: {
    path: proxyPrefix + "/anthropic/v1/models",
    pageKeys: ["before_id", "after_id", "limit"],
    cursorKey: "after_id",
    page: { data: [], first_id: null, last_id: null, has_more: false },
    malformed: { data: [] },
  },
  gemini: {
    path: proxyPrefix + "/gemini/v1beta/models",
    pageKeys: ["pageToken", "pageSize"],
    cursorKey: "pageToken",
    page: { models: [{ name: "models/fictional" }] },
    malformed: { models: {} },
  },
});

/** Error bodies an upstream may return; the outer shell is the family's own. */
export const upstreamErrorSamples: Readonly<
  Record<"openai" | "anthropic" | "gemini", Readonly<Record<string, unknown>>>
> = Object.freeze({
  openai: {
    error: { type: "invalid_request_error", message: "fictional upstream message" },
  },
  anthropic: {
    type: "error",
    error: { type: "overloaded_error", message: "fictional upstream message" },
  },
  gemini: { error: { type: "api_error", message: "fictional upstream message" } },
});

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

export const sampleProtocols = Object.keys(chatSamples) as SampleChatProtocol[];

/** The three families that declare a native model directory. */
export const directoryFamilyNames = ["openai", "anthropic", "gemini"] as const;
