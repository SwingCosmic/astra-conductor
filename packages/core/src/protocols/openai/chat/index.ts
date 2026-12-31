import type { ChatEndpointModule } from "../../types.js";
import { openAiChat } from "./protocol.js";
import { translator } from "./translator.js";

export const openAiChatEndpoint = {
  protocol: openAiChat,
  translator,
} satisfies ChatEndpointModule;
