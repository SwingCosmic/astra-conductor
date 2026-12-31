import type { ChatEndpointModule } from "../../types.js";
import { anthropicMessages } from "./protocol.js";
import { translator } from "./translator.js";

export const anthropicMessagesEndpoint = {
  protocol: anthropicMessages,
  translator,
} satisfies ChatEndpointModule;
