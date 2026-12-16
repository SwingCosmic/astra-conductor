import type { JsonValue, NativeChatProtocol } from "@astra-conductor/contract/graph-agent";

/** 在服务端准备好的原生请求体上写入本轮用户输入，并默认要求流式返回。 */
export function buildNativeChatBody(
  protocol: NativeChatProtocol,
  preparedBody: Record<string, JsonValue>,
  promptText: string,
): Record<string, JsonValue> {
  const body: Record<string, JsonValue> = { ...preparedBody };
  body.stream ??= true;
  if (protocol === "openai-responses") {
    return {
      ...body,
      input: [{ role: "user", content: [{ type: "input_text", text: promptText }] }],
    };
  }
  if (protocol === "openai-chat") {
    const existing = Array.isArray(body.messages) ? body.messages : [];
    const systemMsgs = existing.filter(
      (m) =>
        m &&
        typeof m === "object" &&
        !Array.isArray(m) &&
        (m as { role?: unknown }).role === "system",
    );
    return {
      ...body,
      messages: [...systemMsgs, { role: "user", content: promptText }],
    };
  }
  return {
    ...body,
    messages: [{ role: "user", content: promptText }],
  };
}
