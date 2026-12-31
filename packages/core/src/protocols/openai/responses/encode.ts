import type { JsonValue } from "@astra-conductor/contract/common";
import type {
  ChatEncodeInput,
  ChatEncodeResult,
  ChatJsonObject,
} from "../../translation/types.js";
import {
  row,
  str,
  cloneJsonObject,
  readOptionalNumber,
  readOptionalString,
} from "../../translation/json.js";
import { extractPortableTurns } from "../../translation/history.js";
import { buildRequestMeta, collectToolNames } from "../../translation/request-meta.js";

/** Extracts top-level `instructions` system prompt from an OpenAI Responses request body. */
export function extractOpenAiResponsesSystemPrompt(body: ChatJsonObject): string {
  return typeof body.instructions === "string" ? body.instructions : "";
}

/**
 * Inbound encoder for `openai-responses` (§4.2):
 * - Top-level `instructions` system prompt slot
 * - Portable public text history as `input[]` items (`input_text` / `output_text`)
 * - Same-turn `priorContinuation` native `output[]` items + paired `function_call_output`
 * - Local function tool declarations merged alongside existing server tools
 * - `stream`, `store: false`, `max_output_tokens`, `reasoning.effort`
 */
export function encodeOpenAiResponsesRequest(input: ChatEncodeInput): ChatEncodeResult {
  const body = cloneJsonObject(input.preparedBody);
  const stream = input.stream ?? (typeof body.stream === "boolean" ? body.stream : true);
  body.stream = stream;
  if (body.store === undefined) {
    body.store = false;
  }

  if (input.systemPrompt?.trim()) {
    body.instructions = input.systemPrompt.trim();
  }

  const turns = extractPortableTurns(input.historyMessages);
  const items: JsonValue[] = turns.map(turn => ({
    role: turn.role,
    content: [
      {
        type: turn.role === "assistant" ? "output_text" : "input_text",
        text: turn.text,
      },
    ],
  }));

  if (
    input.priorContinuation &&
    input.priorContinuation.protocol === "openai-responses" &&
    input.priorContinuation.nativeItems.length > 0
  ) {
    for (const item of input.priorContinuation.nativeItems) {
      items.push(structuredClone(item));
    }
  }

  for (const result of input.pairedToolResults ?? []) {
    items.push({
      type: "function_call_output",
      call_id: result.callId,
      output: result.output,
    });
  }

  body.input = items;

  if (input.localTools.length > 0) {
    const existingTools = Array.isArray(body.tools) ? [...body.tools] : [];
    const encodedLocal: JsonValue[] = input.localTools.map(tool => ({
      type: "function",
      name: tool.name,
      ...(tool.description !== undefined ? { description: tool.description } : {}),
      ...(tool.parameters !== undefined ? { parameters: tool.parameters } : {}),
    }));
    body.tools = [...existingTools, ...encodedLocal];
  }

  if (input.maxOutputTokens !== undefined && input.maxOutputTokens !== null) {
    body.max_output_tokens = input.maxOutputTokens;
  }
  if (input.reasoningEffort !== undefined && input.reasoningEffort !== null) {
    const currentReasoning = row(body.reasoning);
    body.reasoning = {
      ...(currentReasoning as ChatJsonObject),
      effort: input.reasoningEffort,
    };
  }
  if (input.temperature !== undefined && input.temperature !== null) {
    body.temperature = input.temperature;
  }

  const reasoningObj = row(body.reasoning);
  const requestMeta = buildRequestMeta({
    input,
    temperature: readOptionalNumber(body.temperature),
    maxTokens: readOptionalNumber(body.max_output_tokens),
    reasoningEffort: readOptionalString(reasoningObj.effort),
    toolNames: collectToolNames(input.localTools, body.tools, tool =>
      [str(tool.name)].filter(Boolean),
    ),
    historyCount: turns.length,
    stream,
  });

  return { nativeBody: body, requestMeta, stream };
}
