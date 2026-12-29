import type {
  JsonValue,
  NativeChatProtocol,
} from "@astra-conductor/contract/graph-agent";

/** 跨协议可迁移的文本对话历史（仅保留公开用户输入与助手正文，不含思考签名或加密续写载荷）。 */
export interface ChatHistoryTurn {
  role: "user" | "assistant";
  text: string;
}

function normalizeConversationTurns(
  history: readonly ChatHistoryTurn[],
  promptText: string,
): ChatHistoryTurn[] {
  const combined: ChatHistoryTurn[] = [];
  for (const turn of [...history, { role: "user" as const, text: promptText }]) {
    const text = turn.text.trim();
    if (!text) continue;
    const prev = combined.at(-1);
    if (prev && prev.role === turn.role) {
      prev.text = `${prev.text}\n\n${text}`;
    } else {
      combined.push({ role: turn.role, text });
    }
  }
  return combined;
}

/** 在服务端准备好的原生请求体上写入历史轮次与本轮用户输入，并默认要求流式返回。 */
export function buildNativeChatBody(
  protocol: NativeChatProtocol,
  preparedBody: Record<string, JsonValue>,
  promptText: string,
  history: readonly ChatHistoryTurn[] = [],
): Record<string, JsonValue> {
  const turns = normalizeConversationTurns(history, promptText);
  // Gemini 的请求体没有 stream 字段：流式由 URL 动作 :streamGenerateContent 表达。
  if (protocol === "gemini-generate-content")
    return {
      ...preparedBody,
      contents: turns.map(turn => ({
        role: turn.role === "assistant" ? "model" : "user",
        parts: [{ text: turn.text }],
      })),
    };
  const body: Record<string, JsonValue> = { ...preparedBody };
  body.stream ??= true;
  if (protocol === "openai-responses") {
    return {
      ...body,
      input: turns.map(turn => ({
        role: turn.role,
        content: [
          {
            type: turn.role === "assistant" ? "output_text" : "input_text",
            text: turn.text,
          },
        ],
      })),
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
      messages: [
        ...systemMsgs,
        ...turns.map(turn => ({ role: turn.role, content: turn.text })),
      ],
    };
  }
  return {
    ...body,
    messages: turns.map(turn => ({ role: turn.role, content: turn.text })),
  };
}
