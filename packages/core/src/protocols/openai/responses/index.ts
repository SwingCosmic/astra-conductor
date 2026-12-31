import type { ChatEndpointModule } from "../../types.js";
import { openAiResponses } from "./protocol.js";
import { translator } from "./translator.js";

export const openAiResponsesEndpoint = {
  protocol: openAiResponses,
  translator,
} satisfies ChatEndpointModule;
