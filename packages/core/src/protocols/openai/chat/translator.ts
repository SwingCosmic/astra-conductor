import type { TranslatorDefinition } from "../../translation/translator.js";
import { createOpenAiChatDecoder } from "./decode.js";
import { encodeOpenAiChatRequest, extractOpenAiChatSystemPrompt } from "./encode.js";

export const translator = {
  protocol: "openai-chat",
  encodeRequest: encodeOpenAiChatRequest,
  createStreamDecoder: createOpenAiChatDecoder,
  extractSystemPrompt: extractOpenAiChatSystemPrompt,
  stopReasons: {
    content_filter: "content-filter",
    tool_calls: "tool-calls",
    function_call: "tool-calls",
  },
} satisfies TranslatorDefinition;
