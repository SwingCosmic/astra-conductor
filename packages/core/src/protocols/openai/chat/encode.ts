import type { JsonValue } from "@astra-conductor/contract/common";
import type {
  ChatEncodeInput,
  ChatEncodeResult,
  ChatJsonObject,
} from "../../translation/types.js";
import {
  list,
  row,
  str,
  cloneJsonObject,
  readOptionalNumber,
  readOptionalString,
} from "../../translation/json.js";
import { extractPortableTurns } from "../../translation/history.js";
import { buildRequestMeta, collectToolNames } from "../../translation/request-meta.js";

/** Extracts leading system prompt text from an OpenAI Chat request body. */
export function extractOpenAiChatSystemPrompt(body: ChatJsonObject): string {
  if (!Array.isArray(body.messages)) return "";
  return body.messages
    .filter(item => row(item).role === "system")
    .map(item => {
      const content = row(item).content;
      if (typeof content === "string") return content;
      return list(content)
        .map(part => str(part.text))
        .filter(Boolean)
        .join("\n");
    })
    .filter(Boolean)
    .join("\n");
}

/**
 * Inbound encoder for `openai-chat` (§4.2):
 * - Leading system message slot (`messages[0]`)
 * - Portable public text history (`user` / `assistant`)
 * - Same-turn `priorContinuation` items + paired `tool` messages
 * - Local function tool declarations merged alongside existing server tools
 * - `stream` + `stream_options: { include_usage: true }` when streaming
 */
export function encodeOpenAiChatRequest(input: ChatEncodeInput): ChatEncodeResult {
  const body = cloneJsonObject(input.preparedBody);
  const stream = input.stream ?? (typeof body.stream === "boolean" ? body.stream : true);
  body.stream = stream;
  if (stream && body.stream_options === undefined) {
    body.stream_options = { include_usage: true };
  }

  const existingMessages = Array.isArray(body.messages) ? body.messages : [];
  const systemMessages: JsonValue[] = input.systemPrompt?.trim()
    ? [{ role: "system", content: input.systemPrompt.trim() }]
    : existingMessages.filter((item: JsonValue) => row(item).role === "system");

  const turns = extractPortableTurns(input.historyMessages);
  const messages: JsonValue[] = [
    ...systemMessages,
    ...turns.map(turn => ({ role: turn.role, content: turn.text })),
  ];

  if (
    input.priorContinuation &&
    input.priorContinuation.protocol === "openai-chat" &&
    input.priorContinuation.nativeItems.length > 0
  ) {
    for (const item of input.priorContinuation.nativeItems) {
      messages.push(structuredClone(item));
    }
  }

  for (const result of input.pairedToolResults ?? []) {
    messages.push({
      role: "tool",
      tool_call_id: result.callId,
      content: result.output,
    });
  }

  body.messages = messages;

  if (input.localTools.length > 0) {
    const existingTools = Array.isArray(body.tools) ? [...body.tools] : [];
    const encodedLocal: JsonValue[] = input.localTools.map(tool => ({
      type: "function",
      function: {
        name: tool.name,
        ...(tool.description !== undefined ? { description: tool.description } : {}),
        ...(tool.parameters !== undefined ? { parameters: tool.parameters } : {}),
      },
    }));
    body.tools = [...existingTools, ...encodedLocal];
  }

  if (input.maxOutputTokens !== undefined && input.maxOutputTokens !== null) {
    if (
      Object.hasOwn(body, "max_tokens") &&
      !Object.hasOwn(body, "max_completion_tokens")
    ) {
      body.max_tokens = input.maxOutputTokens;
    } else {
      body.max_completion_tokens = input.maxOutputTokens;
    }
  }
  if (input.reasoningEffort !== undefined && input.reasoningEffort !== null) {
    body.reasoning_effort = input.reasoningEffort;
  }
  if (input.temperature !== undefined && input.temperature !== null) {
    body.temperature = input.temperature;
  }

  const requestMeta = buildRequestMeta({
    input,
    temperature: readOptionalNumber(body.temperature),
    maxTokens: readOptionalNumber(body.max_completion_tokens ?? body.max_tokens),
    reasoningEffort: readOptionalString(body.reasoning_effort),
    toolNames: collectToolNames(input.localTools, body.tools, tool =>
      [str(row(tool.function).name) || str(tool.name)].filter(Boolean),
    ),
    historyCount: turns.length,
    stream,
  });

  return { nativeBody: body, requestMeta, stream };
}
