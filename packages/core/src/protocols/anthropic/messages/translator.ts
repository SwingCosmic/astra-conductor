import type { TranslatorDefinition } from "../../translation/translator.js";
import { createAnthropicMessagesDecoder } from "./decode.js";
import {
  encodeAnthropicMessagesRequest,
  extractAnthropicMessagesSystemPrompt,
} from "./encode.js";

export const translator = {
  protocol: "anthropic-messages",
  encodeRequest: encodeAnthropicMessagesRequest,
  createStreamDecoder: createAnthropicMessagesDecoder,
  extractSystemPrompt: extractAnthropicMessagesSystemPrompt,
  stopReasons: {
    end_turn: "stop",
    stop_sequence: "stop",
    max_tokens: "length",
    refusal: "content-filter",
    tool_use: "tool-calls",
    pause_turn: "pause-turn",
  },
} satisfies TranslatorDefinition;
