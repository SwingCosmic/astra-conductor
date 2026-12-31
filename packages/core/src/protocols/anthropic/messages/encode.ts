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

const DEFAULT_ANTHROPIC_MAX_TOKENS = 65536;

/** Extracts top-level `system` text from an Anthropic Messages request body. */
export function extractAnthropicMessagesSystemPrompt(body: ChatJsonObject): string {
  if (typeof body.system === "string") return body.system;
  return list(body.system)
    .map(item => str(item.text))
    .filter(Boolean)
    .join("\n");
}

/**
 * Inbound encoder for `anthropic-messages` (§4.2):
 * - Top-level `system` slot
 * - Portable public text history (adjacent same-role merged with `\n\n`)
 * - Same-turn `priorContinuation` native `content[]` blocks + paired `tool_result` user turn
 * - Local tool declarations (`input_schema`) merged alongside existing server tools
 * - Required `max_tokens`, `stream`, `output_config.effort`
 */
export function encodeAnthropicMessagesRequest(input: ChatEncodeInput): ChatEncodeResult {
  const body = cloneJsonObject(input.preparedBody);
  const stream = input.stream ?? (typeof body.stream === "boolean" ? body.stream : true);
  body.stream = stream;

  if (input.systemPrompt?.trim()) {
    body.system = input.systemPrompt.trim();
  }

  const turns = extractPortableTurns(input.historyMessages);
  const messages: JsonValue[] = turns.map(turn => ({
    role: turn.role,
    content: turn.text,
  }));

  if (
    input.priorContinuation &&
    input.priorContinuation.protocol === "anthropic-messages" &&
    input.priorContinuation.nativeItems.length > 0
  ) {
    const first = row(input.priorContinuation.nativeItems[0]);
    const areMessages = typeof first.role === "string" && first.content !== undefined;
    if (areMessages) {
      for (const item of input.priorContinuation.nativeItems) {
        messages.push(structuredClone(item));
      }
    } else {
      messages.push({
        role: "assistant",
        content: input.priorContinuation.nativeItems.map(block => structuredClone(block)),
      });
    }
  }

  if (input.pairedToolResults && input.pairedToolResults.length > 0) {
    messages.push({
      role: "user",
      content: input.pairedToolResults.map(result => ({
        type: "tool_result",
        tool_use_id: result.callId,
        content: result.output,
        ...(result.isError ? { is_error: true } : {}),
      })),
    });
  }

  body.messages = messages;

  if (input.localTools.length > 0) {
    const existingTools = Array.isArray(body.tools) ? [...body.tools] : [];
    const encodedLocal: JsonValue[] = input.localTools.map(tool => ({
      name: tool.name,
      ...(tool.description !== undefined ? { description: tool.description } : {}),
      input_schema: tool.parameters ?? { type: "object", properties: {} },
    }));
    body.tools = [...existingTools, ...encodedLocal];
  }

  if (input.maxOutputTokens !== undefined && input.maxOutputTokens !== null) {
    body.max_tokens = input.maxOutputTokens;
  } else if (typeof body.max_tokens !== "number") {
    body.max_tokens = DEFAULT_ANTHROPIC_MAX_TOKENS;
  }

  if (input.reasoningEffort !== undefined && input.reasoningEffort !== null) {
    const currentOutputConfig = row(body.output_config);
    body.output_config = {
      ...(currentOutputConfig as ChatJsonObject),
      effort: input.reasoningEffort,
    };
  }
  if (input.temperature !== undefined && input.temperature !== null) {
    body.temperature = input.temperature;
  }

  const outputConfig = row(body.output_config);
  const requestMeta = buildRequestMeta({
    input,
    temperature: readOptionalNumber(body.temperature),
    maxTokens: readOptionalNumber(body.max_tokens),
    reasoningEffort: readOptionalString(outputConfig.effort),
    toolNames: collectToolNames(input.localTools, body.tools, tool =>
      [str(tool.name)].filter(Boolean),
    ),
    historyCount: turns.length,
    stream,
  });

  return { nativeBody: body, requestMeta, stream };
}
