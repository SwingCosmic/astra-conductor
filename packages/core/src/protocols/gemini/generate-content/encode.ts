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

/** Extracts `systemInstruction.parts[].text` from a Gemini GenerateContent request body. */
export function extractGeminiSystemPrompt(body: ChatJsonObject): string {
  const instruction = row(body.systemInstruction);
  return list(instruction.parts)
    .map(part => str(part.text))
    .filter(Boolean)
    .join("\n");
}

/**
 * Inbound encoder for `gemini-generate-content` (§4.2):
 * - Top-level `systemInstruction: { parts: [{ text }] }`
 * - Portable public text history (`user` / `model`, adjacent same-role merged with `\n\n`)
 * - Same-turn `priorContinuation` native `parts[]` + paired `functionResponse` user turn
 * - Local `functionDeclarations` merged alongside existing server tools
 * - Body MUST NOT contain `model` or `stream`
 * - `generationConfig.maxOutputTokens` & uppercase `thinkingConfig.thinkingLevel`
 */
export function encodeGeminiGenerateContentRequest(
  input: ChatEncodeInput,
): ChatEncodeResult {
  const body = cloneJsonObject(input.preparedBody);
  const stream = input.stream ?? true;
  // Gemini expresses model and streaming in the URL path/action, never in the JSON body.
  delete body.stream;
  delete body.model;

  if (input.systemPrompt?.trim()) {
    body.systemInstruction = { parts: [{ text: input.systemPrompt.trim() }] };
  }

  const turns = extractPortableTurns(input.historyMessages);
  const contents: JsonValue[] = turns.map(turn => ({
    role: turn.role === "assistant" ? "model" : "user",
    parts: [{ text: turn.text }],
  }));

  if (
    input.priorContinuation &&
    input.priorContinuation.protocol === "gemini-generate-content" &&
    input.priorContinuation.nativeItems.length > 0
  ) {
    const first = row(input.priorContinuation.nativeItems[0]);
    const areContents = typeof first.role === "string" && Array.isArray(first.parts);
    if (areContents) {
      for (const item of input.priorContinuation.nativeItems) {
        contents.push(structuredClone(item));
      }
    } else {
      contents.push({
        role: "model",
        parts: input.priorContinuation.nativeItems.map(part => structuredClone(part)),
      });
    }
  }

  if (input.pairedToolResults && input.pairedToolResults.length > 0) {
    contents.push({
      role: "user",
      parts: input.pairedToolResults.map(result => ({
        functionResponse: {
          name: result.name,
          response: parseFunctionResponsePayload(result.output, result.isError),
        },
      })),
    });
  }

  body.contents = contents;

  if (input.localTools.length > 0) {
    const existingTools = Array.isArray(body.tools) ? [...body.tools] : [];
    const functionDeclarations: JsonValue[] = input.localTools.map(tool => ({
      name: tool.name,
      ...(tool.description !== undefined ? { description: tool.description } : {}),
      ...(tool.parameters !== undefined ? { parameters: tool.parameters } : {}),
    }));
    body.tools = [...existingTools, { functionDeclarations }];
  }

  const generationConfig: ChatJsonObject = {
    ...(row(body.generationConfig) as ChatJsonObject),
  };
  if (input.maxOutputTokens !== undefined && input.maxOutputTokens !== null) {
    generationConfig.maxOutputTokens = input.maxOutputTokens;
  }
  if (input.temperature !== undefined && input.temperature !== null) {
    generationConfig.temperature = input.temperature;
  }
  if (input.reasoningEffort !== undefined && input.reasoningEffort !== null) {
    generationConfig.thinkingConfig = {
      ...(row(generationConfig.thinkingConfig) as ChatJsonObject),
      thinkingLevel: input.reasoningEffort.toUpperCase(),
    };
  }
  if (Object.keys(generationConfig).length > 0) {
    body.generationConfig = generationConfig;
  }

  const thinkingConfig = row(generationConfig.thinkingConfig);
  const requestMeta = buildRequestMeta({
    input,
    temperature: readOptionalNumber(generationConfig.temperature),
    maxTokens: readOptionalNumber(generationConfig.maxOutputTokens),
    reasoningEffort: readOptionalString(thinkingConfig.thinkingLevel),
    toolNames: collectToolNames(input.localTools, body.tools, tool =>
      list(tool.functionDeclarations)
        .map(fn => str(fn.name))
        .filter(Boolean),
    ),
    historyCount: turns.length,
    stream,
  });

  return { nativeBody: body, requestMeta, stream };
}

function parseFunctionResponsePayload(output: string, isError?: boolean): ChatJsonObject {
  if (!isError) {
    try {
      const parsed: unknown = JSON.parse(output);
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as ChatJsonObject;
      }
      if (parsed !== undefined) {
        return { result: parsed as JsonValue };
      }
    } catch {
      /* Plain text tool output falls through to wrapper object. */
    }
  }
  return isError ? { error: output } : { result: output };
}
