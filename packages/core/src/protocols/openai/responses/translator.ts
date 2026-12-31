import type { TranslatorDefinition } from "../../translation/translator.js";
import { createOpenAiResponsesDecoder } from "./decode.js";
import {
  encodeOpenAiResponsesRequest,
  extractOpenAiResponsesSystemPrompt,
} from "./encode.js";

export const translator = {
  protocol: "openai-responses",
  encodeRequest: encodeOpenAiResponsesRequest,
  createStreamDecoder: createOpenAiResponsesDecoder,
  extractSystemPrompt: extractOpenAiResponsesSystemPrompt,
  stopReasons: {
    completed: "stop",
    max_output_tokens: "length",
    content_filter: "content-filter",
    tool_calls: "tool-calls",
    function_call: "tool-calls",
  },
} satisfies TranslatorDefinition;
