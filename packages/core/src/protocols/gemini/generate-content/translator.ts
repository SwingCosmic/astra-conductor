import type { TranslatorDefinition } from "../../translation/translator.js";
import { createGeminiGenerateContentDecoder } from "./decode.js";
import {
  encodeGeminiGenerateContentRequest,
  extractGeminiSystemPrompt,
} from "./encode.js";

export const translator = {
  protocol: "gemini-generate-content",
  encodeRequest: encodeGeminiGenerateContentRequest,
  createStreamDecoder: createGeminiGenerateContentDecoder,
  extractSystemPrompt: extractGeminiSystemPrompt,
  stopReasons: {
    max_tokens: "length",
    safety: "content-filter",
    recitation: "content-filter",
    language: "content-filter",
    blocklist: "content-filter",
    prohibited_content: "content-filter",
    spii: "content-filter",
    escalation: "content-filter",
    image_safety: "content-filter",
    malformed_function_call: "tool-calls",
    unexpected_tool_call: "tool-calls",
    too_many_tool_calls: "tool-calls",
  },
} satisfies TranslatorDefinition;
