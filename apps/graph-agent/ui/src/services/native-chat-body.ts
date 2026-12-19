import type {
  JsonValue,
  NativeChatProtocol,
} from "@astra-conductor/contract/graph-agent";

/** 在服务端准备好的原生请求体上写入本轮用户输入，并默认要求流式返回。 */
export function buildNativeChatBody(
  protocol: NativeChatProtocol,
  preparedBody: Record<string, JsonValue>,
  promptText: string,
): Record<string, JsonValue> {
  // Gemini 的请求体没有 stream 字段：流式由 URL 动作 :streamGenerateContent 表达。
  if (protocol === "gemini-generate-content")
    return {
      ...preparedBody,
      contents: [{ role: "user", parts: [{ text: promptText }] }],
    };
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
      m =>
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
