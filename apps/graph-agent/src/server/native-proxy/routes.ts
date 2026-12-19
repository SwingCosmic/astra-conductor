import { Hono } from "hono";
import {
  nativeChatPaths,
  type NativeChatProtocol,
} from "@astra-conductor/contract/graph-agent";
import {
  AppError,
  assertDistinctNativeRoutes,
  protocolRegistry,
  readNativeChat,
  type NativeChatEntry,
  type NativeFamily,
} from "@astra-conductor/core/internal";
import { formatNativeError } from "@astra-conductor/core/http";
import type { GraphServices } from "../services.js";

const base = "/api/v1/graph-agent/proxy";
const invalid = (message: string) => new AppError("validation", message);

function header(headers: Headers, name: string) {
  const value = headers.get("X-GraphAgent-" + name);
  if (!value || !/^[!-~]{1,256}$/.test(value)) throw invalid("缺少有效的绑定上下文");
  return value;
}

export function createNativeProxyRoutes(services: GraphServices) {
  const app = new Hono();
  const respond = async (
    request: Request,
    family: NativeFamily,
    chat: NativeChatEntry,
    params: Record<string, string>,
  ) => {
    try {
      const prepareId = header(request.headers, "Prepare-Id");
      const parsed = await readNativeChat(chat, request, params);
      return await services.chat.proxy(prepareId, parsed, request.signal, services.track);
    } catch (error) {
      return formatNativeError(family, error);
    }
  };
  const chats = (Object.keys(nativeChatPaths) as NativeChatProtocol[]).map(protocol => ({
    method: "POST",
    path: nativeChatPaths[protocol],
    entry: protocolRegistry.resolveNativeChat(protocol),
  }));
  // Overlapping mounts would let the first registration win without any notice.
  assertDistinctNativeRoutes(chats.map(({ method, path }) => ({ method, path })));
  for (const { path, entry } of chats)
    app.post(path, c => respond(c.req.raw, entry.family, entry, c.req.param()));
  for (const family of protocolRegistry.nativeFamilies()) {
    app.all(base + "/" + family.family + "/*", () =>
      formatNativeError(family, new AppError("not-found", "未知协议端点")),
    );
  }
  app.all(base + "/*", () =>
    formatNativeError(undefined, new AppError("not-found", "未知协议族")),
  );
  return app;
}
