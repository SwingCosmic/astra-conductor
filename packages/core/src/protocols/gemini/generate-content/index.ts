import type { ChatEndpointModule } from "../../types.js";
import { geminiGenerateContent } from "./protocol.js";
import { translator } from "./translator.js";

export const geminiGenerateContentEndpoint = {
  protocol: geminiGenerateContent,
  translator,
} satisfies ChatEndpointModule;
