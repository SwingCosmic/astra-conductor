import { Hono } from "hono";
import {
  parsePrepareChatRequest,
  prepareChatPath,
} from "@astra-conductor/contract/graph-agent";
import { readJsonBody } from "@astra-conductor/core/http";
import type { GraphServices } from "../services.js";

export function createGraphChatRoutes(
  services: Pick<GraphServices, "chat" | "track">,
): Hono {
  const app = new Hono();
  app.post(prepareChatPath, async c => {
    const value = await services.track(async () => {
      const input = parsePrepareChatRequest(await readJsonBody(c));
      return services.chat.prepareChat(input);
    });
    return c.json({ ok: true, value });
  });
  return app;
}
