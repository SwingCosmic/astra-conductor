import type { NativeChatProtocol } from "@astra-conductor/contract/graph-agent";
import { readEventStream } from "@astra-conductor/shared-ui/services";
import {
  createToolActivities,
  itemIndex,
  row,
  list,
  str,
  type NativeRow as Row,
  type ServerToolDelta,
  type ToolUsage,
} from "./native-chat-tools.js";

export interface ReasoningDisplay {
  thinkingEnabled: boolean;
  mode: "none" | "full" | "summary" | "activity-only" | "unknown";
}
export type ReplyDelta = TextDelta | ServerToolDelta;
interface TextDelta {
  key: string;
  kind: "text" | "reasoning";
  delta: string;
  done?: boolean;
}
const index = (v: unknown) => (Number.isSafeInteger(v) && Number(v) >= 0 ? Number(v) : 0);

// Gemini reports UPPER_SNAKE reasons; the other protocols use lowercase names.
function stopNotice(reason: unknown) {
  switch (typeof reason === "string" ? reason.toLowerCase() : reason) {
    case "length":
    case "max_tokens":
    case "max_output_tokens":
      return "已达到输出长度上限";
    case "refusal":
    case "content_filter":
    case "safety":
    case "recitation":
    case "language":
    case "blocklist":
    case "prohibited_content":
    case "spii":
    case "escalation":
      return "模型服务过滤或拒绝了本次回答";
    case "pause_turn":
      return "模型暂停了本轮回复，单轮对话不会自动续写";
    case "tool_calls":
    case "tool_use":
    case "function_call":
    case "malformed_function_call":
    case "unexpected_tool_call":
    case "too_many_tool_calls":
      return "模型请求本地工具，单轮对话未执行该调用";
    default:
      return "";
  }
}

function createReply(
  protocol: NativeChatProtocol,
  display: ReasoningDisplay,
  receive: (change: ReplyDelta) => void,
) {
  const showText =
    display.thinkingEnabled && (display.mode === "full" || display.mode === "unknown");
  const thinking = display.thinkingEnabled && display.mode !== "none";
  const parts = new Map<string, string>();
  let chatKind: TextDelta["kind"] | undefined;
  const tools = createToolActivities(change => {
    chatKind = undefined;
    receive(change);
  });
  let ended = false,
    notice = "";
  function part(
    key: string,
    kind: TextDelta["kind"],
    value: unknown,
    snapshot = false,
    done = false,
  ) {
    if (kind === "reasoning" && !thinking) return;
    const text = str(value),
      old = parts.get(key);
    const delta = snapshot
      ? text.startsWith(old ?? "")
        ? text.slice(old?.length ?? 0)
        : ""
      : text;
    if (!old && !delta && kind === "text") return;
    if (delta || old === undefined || done) {
      parts.set(key, (old ?? "") + delta);
      receive({ key, kind, delta, done });
    }
  }
  let chatSequence = 0;
  function chatPart(kind: TextDelta["kind"], value: unknown, done = false) {
    if (kind === "reasoning" && !thinking) return;
    if (kind !== chatKind) {
      chatKind = kind;
      chatSequence++;
    }
    part("choice-" + chatSequence, kind, value, false, done);
  }
  function chat(data: Row, snapshot: boolean) {
    tools.recordUsage(data);
    tools.searchResults(row(data.search_info).search_results);
    const choice = list(data.choices).find(c => index(c.index) === 0);
    if (!choice) return;
    const m = row(snapshot ? choice.message : choice.delta);
    tools.searchResults(row(m.search_info).search_results);
    tools.citations(m.annotations);
    if (typeof m.reasoning_content === "string" && m.reasoning_content.length)
      chatPart("reasoning", showText ? m.reasoning_content : "");
    const content =
      typeof m.content === "string"
        ? m.content
        : list(m.content)
            .filter(c => c.type === "text")
            .map(c => str(c.text))
            .join("");
    if (content || m.refusal) {
      chatPart("text", content || m.refusal);
      notice = "";
    }
    notice = stopNotice(choice.finish_reason) || notice;
    if (snapshot) ended = true;
  }
  const blockTypes = new Map<number, unknown>();
  function anthropicBlock(i: number, block: Row, snapshot: boolean, done = false) {
    const type = blockTypes.get(i);
    if (type === "thinking")
      part(
        "block-" + i,
        "reasoning",
        display.mode === "summary" || showText ? block.thinking : "",
        snapshot,
        done,
      );
    if (type === "text") part("block-" + i, "text", block.text, snapshot, done);
  }
  function anthropic(type: string, data: Row) {
    const i = index(data.index);
    if (type === "content_block_start") {
      const block = row(data.content_block);
      blockTypes.set(i, block.type);
      tools.messagesBlock(block, i);
      anthropicBlock(i, block, true);
    }
    if (type === "content_block_delta") {
      const delta = row(data.delta);
      if (delta.type === "citations_delta") tools.citations([delta.citation]);
      if (delta.type === "thinking_delta" || delta.type === "text_delta")
        anthropicBlock(i, delta, false);
    }
    if (type === "content_block_stop") anthropicBlock(i, {}, false, true);
    if (type === "message_delta") {
      tools.recordUsage(data);
      notice = stopNotice(row(data.delta).stop_reason);
    }
    if (type === "message_stop") ended = true;
  }
  // Every streamed chunk is a GenerateContentResponse carrying only the new parts.
  function gemini(data: Row) {
    const candidate = list(data.candidates).find(c => index(c.index) === 0);
    tools.searchResults(
      list(row(candidate?.groundingMetadata).groundingChunks).map(chunk => chunk.web),
    );
    // An empty finishReason means the candidate is still generating; a set blockReason
    // means the prompt was blocked and no candidates are returned.
    const reasons = [
      candidate?.finishReason,
      row(data.promptFeedback).blockReason,
    ].filter(reason => str(reason));
    for (const reason of reasons) notice = stopNotice(reason) || notice;
    const finished = reasons.length > 0;
    if (finished) ended = true;
    list(row(candidate?.content).parts).forEach(item => {
      const text = str(item.text);
      if (!text) return;
      // Thought parts are the summaries Gemini exposes, shown under the same rule as Anthropic.
      if (item.thought === true)
        chatPart(
          "reasoning",
          display.mode === "summary" || showText ? text : "",
          finished,
        );
      else chatPart("text", text, finished);
    });
  }
  // Match each terminal snapshot to its own streamed output item and content block.
  const itemIndices = itemIndex();
  const firstReasoningPart = new Map<number, string>();
  function thought(
    i: number,
    field: string,
    text: unknown,
    snapshot: boolean,
    done: boolean,
  ) {
    if (field && text && !firstReasoningPart.has(i)) firstReasoningPart.set(i, field);
    const first = i + "-reasoning";
    const primary = firstReasoningPart.get(i);
    // Some providers repeat the streamed reasoning verbatim as summary_text.
    // Keep a genuinely different public summary, and never merge across items.
    const key =
      !field || !primary || primary === field || (snapshot && parts.get(first) === text)
        ? first
        : i + "-" + field;
    part(key, "reasoning", text, snapshot, done);
  }
  function responseItem(item: Row, slot: number, done: boolean) {
    const i = itemIndices(item.id, slot);
    tools.responseItem(item, slot, done);
    if (item.type === "function_call" || item.type === "custom_tool_call")
      notice = stopNotice("function_call");
    if (item.type === "reasoning") {
      const summary = list(item.summary),
        content = list(item.content);
      if (!summary.length && !content.length) thought(i, "", "", true, done);
      summary.forEach((b, j) => {
        if (b.type === "summary_text") thought(i, "summary-" + j, b.text, true, done);
      });
      content.forEach((b, j) => {
        if (b.type === "reasoning_text")
          thought(i, "thought-" + j, showText ? b.text : "", true, done);
      });
    }
    if (item.type === "message" && (!item.role || item.role === "assistant")) {
      list(item.content).forEach((b, j) => {
        tools.citations(b.annotations);
        if (b.type === "output_text" || b.type === "refusal")
          part(i + "-text-" + j, "text", b.text ?? b.refusal, true, done);
      });
    }
  }
  function responses(type: string, data: Row) {
    tools.responseEvent(type, data);
    const slot =
      typeof data.output_index === "number" ? index(data.output_index) : undefined;
    if (type === "response.output_item.added" || type === "response.output_item.done")
      responseItem(row(data.item), slot ?? 0, type.endsWith(".done"));
    const textEvent =
      /^response\.(output_text|refusal|reasoning_summary_text|reasoning_text|content_part)\.(added|delta|done)$/.exec(
        type,
      );
    if (textEvent) {
      const i = itemIndices(data.item_id, slot ?? (data.item_id ? undefined : 0));
      const j = index(data.content_index);
      const done = type.endsWith(".done");
      const value = done ? (data.text ?? data.refusal) : data.delta;
      if (textEvent[1] === "reasoning_summary_text")
        thought(i, "summary-" + index(data.summary_index), value, done, done);
      else if (textEvent[1] === "reasoning_text")
        thought(i, "thought-" + j, showText ? value : "", done, done);
      else if (textEvent[1] === "content_part") {
        const block = row(data.part);
        if (block.type === "output_text" || block.type === "refusal")
          part(i + "-text-" + j, "text", block.text ?? block.refusal, true, done);
      } else part(i + "-text-" + j, "text", value, done, done);
    }
    if (
      type === "response.completed" ||
      type === "response.incomplete" ||
      type === "response.failed"
    ) {
      const terminal = row(data.response);
      tools.recordUsage(terminal);
      list(terminal.output).forEach((item, n) => responseItem(item, n, true));
      if (type === "response.failed") throw new Error("模型生成失败");
      if (type === "response.incomplete")
        notice = stopNotice(row(terminal.incomplete_details).reason) || "模型回复未完成";
      ended = true;
    }
  }
  return {
    get ended() {
      return ended;
    },
    get notice() {
      return notice;
    },
    get hasContent() {
      return parts.size > 0 || tools.hasContent;
    },
    get usage() {
      return tools.usage;
    },
    read(data: Row, type?: string) {
      if (protocol === "openai-chat") {
        if (type === "[DONE]") ended = true;
        else chat(data, type === undefined);
      } else if (protocol === "openai-responses") {
        if (type === undefined)
          responses("response." + str(data.status || "completed"), { response: data });
        else responses(type, data);
      } else if (protocol === "gemini-generate-content") {
        gemini(data);
        if (type === undefined) ended = true;
      } else if (type !== undefined) anthropic(type, data);
      else if (Array.isArray(data.content)) {
        tools.recordUsage(data);
        list(data.content).forEach((block, i) => {
          blockTypes.set(i, block.type);
          tools.messagesBlock(block, i);
          anthropicBlock(i, block, true, true);
        });
        notice = stopNotice(data.stop_reason);
        ended = true;
      }
    },
  };
}

/** One host request may carry several upstream replies. Consume the entire stream,
 * keeping native indices, cumulative usage and terminal snapshots scoped to each reply. */
export async function readNativeReply(
  protocol: NativeChatProtocol,
  response: Response,
  display: ReasoningDisplay,
  receive: (change: ReplyDelta) => void,
  signal: AbortSignal,
) {
  if (!response.ok) {
    const problem = row(await response.json().catch(() => null));
    throw new Error(
      str(row(problem.error).message) || "模型服务返回 HTTP " + response.status,
    );
  }
  let sequence = 0;
  const start = () => {
    const prefix = sequence++ + "-";
    return createReply(protocol, display, change =>
      receive({ ...change, key: prefix + change.key }),
    );
  };
  let reply = start();
  const usage: ToolUsage = {};
  let hasContent = false;
  function collect() {
    hasContent ||= reply.hasContent;
    const counts = reply.usage;
    if (counts)
      for (const key of Object.keys(counts) as (keyof ToolUsage)[])
        usage[key] = (usage[key] ?? 0) + counts[key]!;
  }
  let currentId = "";
  const previousIds = new Set<string>();
  function read(data: Row, type?: string) {
    if (data.error || type === "error") throw new Error("模型在生成过程中发生错误");
    const id = str(
      row(data.response).id ??
        row(data.message).id ??
        data.response_id ??
        data.responseId ??
        data.id,
    );
    if (id && previousIds.has(id)) return;
    const newStart =
      type === "message_start" ||
      type === "response.created" ||
      type === "response.output_item.added" ||
      type === "content_block_start";
    if (reply.ended && (newStart || type === undefined || (id && id !== currentId))) {
      collect();
      if (currentId && id !== currentId) previousIds.add(currentId);
      currentId = "";
      reply = start();
    }
    currentId ||= id;
    reply.read(data, type);
  }
  if (response.headers.get("content-type")?.startsWith("text/event-stream")) {
    await readEventStream(
      response,
      event => {
        if (signal.aborted) return;
        if (event.data === "[DONE]") {
          if (protocol === "openai-chat") reply.read({}, "[DONE]");
          return;
        }
        let data: Row;
        try {
          data = row(JSON.parse(event.data));
        } catch {
          throw new Error("模型返回了无效的事件数据");
        }
        read(data, str(data.type) || event.type || "");
      },
      signal,
    );
  } else {
    const data: unknown = await response.json();
    signal.throwIfAborted();
    if (Array.isArray(data)) data.forEach(item => read(row(item)));
    else read(row(data));
  }
  signal.throwIfAborted();
  if (!reply.ended) throw new Error("模型回复意外中断，已保留收到的内容");
  collect();
  const notice = reply.notice || (hasContent ? "" : "模型未返回可展示的内容");
  return { notice, ...(Object.keys(usage).length && { toolUsage: usage }) };
}
