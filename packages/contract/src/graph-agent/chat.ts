import {
  protocolFamilyDescriptors,
  resolveEndpointProtocol,
  parseAccountId,
  type JsonValue,
  type ModelFacts,
  type ModelSelection,
} from "../common/index.js";
import { apiOperation } from "../common/api.js";
import type { ServiceResult } from "../common/dto/errors.js";
import type { CommandContext } from "../common/service.js";
import { exact, fail, object, parseCommandContext } from "../common/validation/request.js";

const proxy = "/api/v1/graph-agent/proxy";
const chatOperations = {
  "openai-chat": "/chat/completions",
  "openai-responses": "/responses",
  "anthropic-messages": "/messages",
} as const;
/** Gemini 在路径里命名模型，并用动作而非请求体字段选择流式。 */
const geminiActions = { single: "generateContent", stream: "streamGenerateContent" } as const;

// Provider base URLs may include custom prefixes or omit the API version.
export function isNativeChatPath(pathname: string): boolean {
  return (
    Object.values(chatOperations).some((operation) => pathname.endsWith(operation)) ||
    Object.values(geminiActions).some((action) => pathname.endsWith(":" + action))
  );
}

export const nativeChatPaths = {
  "openai-chat": proxy + "/openai/v1" + chatOperations["openai-chat"],
  "openai-responses": proxy + "/openai/v1" + chatOperations["openai-responses"],
  "anthropic-messages": proxy + "/anthropic/v1" + chatOperations["anthropic-messages"],
  "gemini-generate-content":
    proxy + "/gemini" + protocolFamilyDescriptors.gemini.nativeVersionPath + "/models/:modelAction",
} as const;
export type NativeChatProtocol = keyof typeof nativeChatPaths;

export function isNativeChatProtocol(value: string): value is NativeChatProtocol {
  return Object.hasOwn(nativeChatPaths, value);
}

/** Gemini 本地路径段：`{model}:generateContent`；流式改为 `{model}:streamGenerateContent?alt=sse`。 */
export function geminiChatPath(model: string, stream: boolean): string {
  const action = stream ? geminiActions.stream : geminiActions.single;
  return (
    nativeChatPaths["gemini-generate-content"].replace(
      ":modelAction",
      encodeURIComponent(model) + ":" + action,
    ) + (stream ? "?alt=sse" : "")
  );
}

export interface ChatThinkingOverride {
  thinkingEnabled?: boolean;
  effort?: string | null;
}

export function mergeChatThinking(
  reasoningMode: ModelFacts["reasoningMode"],
  defaults: { thinkingEnabled?: boolean; effort: string | null },
  override?: ChatThinkingOverride | null,
) {
  const thinkingEnabled =
    reasoningMode !== "none" && (override?.thinkingEnabled ?? defaults.thinkingEnabled ?? true);
  const effort = override?.effort === undefined ? defaults.effort : override.effort;
  return { thinkingEnabled, effort: thinkingEnabled && reasoningMode === "effort" ? effort : null };
}

export interface PrepareChatRequest extends CommandContext {
  selection: ModelSelection;
  expectedSettingsRevision: string;
  expectedBindingRevision: string;
  thinking?: ChatThinkingOverride;
  previewOnly?: boolean;
}

export interface ChatEnvironmentSnapshot {
  localTime: string;
  timeZone: string;
  platform: string;
  arch: string;
  hostRuntime: "desktop" | "web";
  mode: "chat";
  securityPolicy: "chat-restricted";
  providerId: string;
  offeringId: string;
  modelId: string;
  protocol: NativeChatProtocol;
  contextWindow: number | null;
  maxOutputTokens: number | null;
}

export interface PrepareChatResult {
  prepareId?: string;
  expiresAt?: string;
  instanceId: string;
  contextId: string;
  selection: ModelSelection;
  bindingRevision: string;
  settingsRevision: string;
  protocol: NativeChatProtocol;
  method: "POST";
  baseUrl: string;
  relativePath: string;
  upstreamModelId: string;
  consumedParameters: ("effort" | "window")[];
  effectiveThinking: {
    reasoningMode: ModelFacts["reasoningMode"];
    thinkingEnabled: boolean;
    effort: string | null;
  };
  systemPrompt: string;
  environment: ChatEnvironmentSnapshot;
  headers: Record<string, string>;
  body: Record<string, JsonValue>;
  warnings: { code: string; message: string }[];
}

export interface NativeChatRequest {
  prepareId: string;
  protocol: NativeChatProtocol;
  body: Record<string, JsonValue>;
  /** 仅 Gemini：模型名位于 URL 路径，流式由 `:streamGenerateContent` 动作表达，而非请求体字段。 */
  model?: string;
  stream?: boolean;
}

export interface NativeModelsRequest extends CommandContext {
  family: "openai" | "anthropic" | "gemini";
  accountId: string;
  familyBindingRevision: string;
  query?: Record<string, string>;
}

export interface IGraphAgentChatService {
  prepareChat(input: PrepareChatRequest): Promise<ServiceResult<PrepareChatResult>>;
  nativeChat(input: NativeChatRequest, signal?: AbortSignal): Promise<Response>;
  nativeModels(input: NativeModelsRequest, signal?: AbortSignal): Promise<Response>;
}

const localHeaders = (input: CommandContext) => ({
  "X-GraphAgent-Instance-Id": input.instanceId,
  "X-GraphAgent-Context-Id": input.contextId,
});

/** Gemini 用本请求的 `stream` 决定路径动作；其余协议读取原生请求体的 `stream`。 */
const streaming = (input: NativeChatRequest) =>
  input.protocol === "gemini-generate-content" ? input.stream === true : input.body.stream === true;

export const nativeChatOperation = {
  method: "POST" as const,
  path: (input: NativeChatRequest) => {
    if (input.protocol !== "gemini-generate-content") return nativeChatPaths[input.protocol];
    if (!input.model) throw new Error("Gemini 对话缺少路径中的模型名");
    return geminiChatPath(input.model, input.stream === true);
  },
  headers: (input: NativeChatRequest) => ({
    "X-GraphAgent-Prepare-Id": input.prepareId,
    "Content-Type": "application/json",
    Accept: streaming(input) ? "text/event-stream, application/json" : "application/json",
  }),
  body: (input: NativeChatRequest) => input.body,
};

export const nativeModelsOperation = {
  method: "GET" as const,
  path: (input: NativeModelsRequest) => {
    const query = new URLSearchParams(input.query).toString();
    if (input.family !== "openai" && input.family !== "anthropic" && input.family !== "gemini")
      throw new Error("未知的协议族");
    const versionPath = protocolFamilyDescriptors[input.family].nativeVersionPath;
    return proxy + "/" + input.family + versionPath + "/models" + (query ? "?" + query : "");
  },
  headers: (input: NativeModelsRequest) => ({
    ...localHeaders(input),
    "X-GraphAgent-Account-Id": input.accountId,
    "X-GraphAgent-Family-Binding-Revision": input.familyBindingRevision,
    Accept: "application/json",
  }),
};

function label(value: unknown, path: string, max = 256): string {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.length > max ||
    /[\x00-\x1f\x7f]/.test(value)
  )
    return fail(path);
  return value;
}

function revision(
  request: Record<string, unknown>,
  key: "expectedSettingsRevision" | "expectedBindingRevision",
) {
  const field = request[key];
  if (typeof field !== "string" || !field || field.length > 256 || /[\s\x00-\x1f]/.test(field))
    return fail(key);
  return field;
}

function parseChatSelection(value: unknown): ModelSelection {
  const row = object(value, "selection");
  exact(row, ["accountId", "providerId", "protocol", "protocolFamily", "modelId"], "selection");
  const protocol = resolveEndpointProtocol(row.protocol, row.protocolFamily);
  if (!isNativeChatProtocol(protocol)) return fail("selection.protocol");
  return {
    accountId: parseAccountId(row.accountId),
    providerId: label(row.providerId, "selection.providerId"),
    protocol,
    modelId: label(row.modelId, "selection.modelId", 512),
  };
}

function parseThinkingOverride(value: unknown): ChatThinkingOverride {
  const row = object(value, "thinking");
  exact(row, ["thinkingEnabled", "effort"], "thinking");
  if (row.thinkingEnabled !== undefined && typeof row.thinkingEnabled !== "boolean")
    return fail("thinking.thinkingEnabled");
  if (row.effort !== undefined && row.effort !== null) {
    label(row.effort, "thinking.effort", 64);
  }
  return {
    ...(typeof row.thinkingEnabled === "boolean" && { thinkingEnabled: row.thinkingEnabled }),
    ...(row.effort !== undefined && { effort: row.effort as string | null }),
  };
}

export function parsePrepareChatRequest(value: unknown): PrepareChatRequest {
  const request = object(value, "prepareChat");
  exact(
    request,
    [
      "instanceId",
      "contextId",
      "selection",
      "expectedSettingsRevision",
      "expectedBindingRevision",
      "thinking",
      "previewOnly",
    ],
    "prepareChat",
  );
  if (request.previewOnly !== undefined && typeof request.previewOnly !== "boolean")
    return fail("previewOnly");
  return {
    ...parseCommandContext(request),
    selection: parseChatSelection(request.selection),
    expectedSettingsRevision: revision(request, "expectedSettingsRevision"),
    expectedBindingRevision: revision(request, "expectedBindingRevision"),
    ...(request.thinking !== undefined && { thinking: parseThinkingOverride(request.thinking) }),
    ...(request.previewOnly !== undefined && { previewOnly: request.previewOnly }),
  };
}

export const chatPath = "/api/v1/graph-agent/chat";
export const prepareChatPath = chatPath + "/prepare";

export const prepareChatOperation = apiOperation<PrepareChatRequest, PrepareChatResult>(
  "POST",
  prepareChatPath,
  { body: (input) => input, parseInput: parsePrepareChatRequest },
);
