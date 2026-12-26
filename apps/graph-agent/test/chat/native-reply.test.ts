import { describe, expect, it } from "vitest";
import {
  readNativeReply,
  type ReasoningDisplay,
  type ReplyDelta,
} from "../../ui/src/services/native-chat-reply.js";
import {
  appendDelta,
  finishContent,
} from "../../ui/src/components/test-chat/chat-content.js";
import type { MessageSegment } from "@lovekicher/omnichat/types/types/message.js";

const full: ReasoningDisplay = { thinkingEnabled: true, mode: "full" };
const signal = new AbortController().signal;
const frame = (data: unknown) =>
  "data: " + (typeof data === "string" ? data : JSON.stringify(data)) + "\r\n\r\n";
function stream(...events: unknown[]) {
  return new Response(events.map(frame).join(""), {
    headers: { "content-type": "text/event-stream" },
  });
}
function bubble() {
  let segments: MessageSegment[] = [];
  return {
    receive: (d: ReplyDelta) => {
      segments = appendDelta(segments, d);
    },
    get segments() {
      return segments;
    },
  };
}

describe("native test chat replies", () => {
  it("does not duplicate a streamed Qwen reasoning item repeated in its terminal summary", async () => {
    const item = {
      type: "reasoning",
      id: "r",
      summary: [{ type: "summary_text", text: "公开内容" }],
    };
    for (const mode of ["full", "summary"] as const) {
      const b = bubble();
      await readNativeReply(
        "openai-responses",
        stream(
          {
            type: "response.output_item.added",
            output_index: 0,
            item: { ...item, summary: [] },
          },
          {
            type: "response.reasoning_text.delta",
            output_index: 0,
            item_id: "r",
            delta: "公开内容",
          },
          { type: "response.output_item.done", output_index: 0, item },
          { type: "response.completed", response: { output: [item] } },
        ),
        { ...full, mode },
        b.receive,
        signal,
      );
      expect(b.segments).toMatchObject([
        { data: { kind: "reasoning", text: "公开内容" } },
      ]);
    }
  });

  it("keeps every server call and answer in one request when item indices restart and snapshots repeat", async () => {
    const b = bubble();
    const chunks = (id: string, text: string) => {
      const tool = {
        id: "tool-" + id,
        type: "web_search_call",
        status: "completed",
        action: { query: text },
      };
      const message = { id, type: "message", content: [{ type: "output_text", text }] };
      return {
        tool,
        message,
        events: [
          { type: "response.output_item.done", output_index: 0, item: tool },
          {
            type: "response.output_item.added",
            output_index: 1,
            item: { ...message, content: [] },
          },
          {
            type: "response.output_text.delta",
            item_id: id,
            output_index: 1,
            delta: text.slice(0, 1),
          },
          { type: "response.content_part.done", item_id: id, part: message.content[0] },
          { type: "response.output_item.done", output_index: 1, item: message },
        ],
      };
    };
    const first = chunks("a", "第一段");
    const second = chunks("b", "第二段");
    const terminal = {
      type: "response.completed",
      response: {
        id: "r1",
        output: [first.tool, first.message, second.tool, second.message],
        tool_usage: { web_search: { num_requests: 2 } },
      },
    };
    const result = await readNativeReply(
      "openai-responses",
      stream(
        ...first.events,
        ...second.events,
        terminal,
        terminal,
        { type: "response.created", response: { id: "r2" } },
        {
          type: "response.completed",
          response: {
            id: "r2",
            output: [
              { type: "code_interpreter_call", id: "tool-a", output: "42" },
              {
                type: "message",
                id: "a",
                content: [{ type: "output_text", text: "第三段" }],
              },
            ],
            tool_usage: { code_interpreter: { num_requests: 1 } },
          },
        },
        terminal,
      ),
      full,
      b.receive,
      signal,
    );
    expect(result).toEqual({ notice: "", toolUsage: { searches: 2, codeExecutions: 1 } });
    expect(b.segments).toMatchObject([
      { data: { name: "web_search", text: "第一段" } },
      { data: { markdown: "第一段" } },
      { data: { name: "web_search", text: "第二段" } },
      { data: { markdown: "第二段" } },
      { data: { name: "code_interpreter", text: "42" } },
      { data: { markdown: "第三段" } },
    ]);
  });

  it("reads multiple Messages replies in JSON and SSE without stopping at the first message_stop", async () => {
    const messages = ["甲", "乙"].map((text, i) => ({
      id: String(i),
      content: [
        { type: "server_tool_use", id: "tool", name: "web_search" },
        { type: "web_search_tool_result", tool_use_id: "tool", content: [] },
        { type: "text", text },
      ],
      stop_reason: i ? "end_turn" : "pause_turn",
      usage: { server_tool_use: { web_search_requests: 1 } },
    }));
    for (const response of [
      Response.json(messages),
      stream(
        ...messages.flatMap(m => [
          { type: "message_start", message: { id: m.id } },
          ...m.content.map((content_block, index) => ({
            type: "content_block_start",
            index,
            content_block,
          })),
          {
            type: "message_delta",
            delta: { stop_reason: m.stop_reason },
            usage: m.usage,
          },
          { type: "message_stop" },
        ]),
      ),
    ]) {
      const b = bubble();
      const result = await readNativeReply(
        "anthropic-messages",
        response,
        full,
        b.receive,
        signal,
      );
      expect(result).toEqual({ notice: "", toolUsage: { searches: 2 } });
      expect(b.segments).toMatchObject([
        { data: { state: "completed" } },
        { data: { markdown: "甲" } },
        { data: { state: "completed" } },
        { data: { markdown: "乙" } },
      ]);
    }
  });

  it("projects image and interpreter receipts independently of local tool availability", async () => {
    const b = bubble();
    const image = {
      type: "web_search_image_call",
      id: "image",
      status: "completed",
      output: JSON.stringify([
        { index: 0, title: "Sample", url: "https://example.org/image.png" },
      ]),
    };
    const code = {
      type: "code_interpreter_call",
      id: "run",
      status: "completed",
      code: "private source",
      outputs: [{ type: "logs", logs: "42" }],
    };
    const result = await readNativeReply(
      "openai-responses",
      stream(
        {
          type: "response.output_item.added",
          output_index: 0,
          item: { id: image.id, type: image.type, status: "in_progress" },
        },
        { type: "response.output_item.done", output_index: 0, item: image },
        {
          type: "response.code_interpreter_call.interpreting",
          output_index: 1,
          item_id: "run",
        },
        {
          type: "response.completed",
          response: {
            output: [image, code],
            tool_usage: { code_interpreter: { num_requests: 1 } },
          },
        },
      ),
      full,
      b.receive,
      signal,
    );
    expect(result).toEqual({ notice: "", toolUsage: { codeExecutions: 1 } });
    expect(b.segments).toMatchObject([
      {
        data: {
          name: "web_search_image",
          state: "completed",
          sources: [{ title: "Sample", url: "https://example.org/image.png" }],
        },
      },
      { data: { name: "code_interpreter", text: "42", state: "completed" } },
    ]);
    expect(JSON.stringify(b.segments)).not.toContain("private source");
    const vendor = bubble();
    await readNativeReply(
      "anthropic-messages",
      Response.json({
        content: [
          {
            type: "server_tool_use",
            id: "v",
            name: "vendor_analysis",
            input: { opaque: "private" },
          },
          {
            type: "vendor_analysis_tool_result",
            tool_use_id: "v",
            content: { type: "vendor_analysis_result" },
          },
        ],
      }),
      full,
      vendor.receive,
      signal,
    );
    expect(vendor.segments).toMatchObject([
      { data: { name: "vendor_analysis", state: "completed" } },
    ]);
    expect(JSON.stringify(vendor.segments)).not.toContain("private");
  });

  it("merges Responses progress, snapshots, annotations and terminal usage without an extra message", async () => {
    const b = bubble();
    const search = {
      id: "ws",
      type: "web_search_call",
      status: "completed",
      action: {
        type: "search",
        query: "weather",
        sources: [
          { url: "https://example.org/report" },
          { url: "javascript:alert(1)" },
          { url: "https://private@hidden.invalid/a" },
          { url: "https://example.org/?token=hidden" },
        ],
      },
      encrypted_content: "private-state",
    };
    const terminal = {
      type: "response.completed",
      response: {
        id: "r1",
        output: [search],
        usage: { server_tool_use: { tool_search: 2, tool_fetch: 0 } },
      },
    };
    const result = await readNativeReply(
      "openai-responses",
      stream(
        {
          type: "response.output_item.added",
          output_index: 2,
          item: { ...search, action: {}, status: "in_progress" },
        },
        { type: "response.web_search_call.searching", item_id: "ws", output_index: 2 },
        { type: "response.web_search_call.completed", item_id: "ws", output_index: 2 },
        { type: "response.output_item.done", output_index: 2, item: search },
        {
          type: "response.output_text.annotation.added",
          annotation: {
            type: "url_citation",
            url: "https://example.org/report",
            title: "Report",
          },
        },
        terminal,
        terminal,
      ),
      full,
      b.receive,
      signal,
    );
    expect(result).toEqual({ notice: "", toolUsage: { searches: 2, fetches: 0 } });
    expect(b.segments).toMatchObject([
      {
        type: "ai-activity",
        data: {
          kind: "server-tool",
          state: "completed",
          name: "web_search",
          text: "weather",
          sources: [{ url: "https://example.org/report", title: "Report" }],
        },
      },
    ]);
    expect(JSON.stringify(b.segments)).not.toMatch(/private-state|hidden|javascript/);
  });

  it("keeps search, extractor, failures and ordinary answers distinct in JSON", async () => {
    const b = bubble();
    const result = await readNativeReply(
      "openai-responses",
      Response.json({
        output: [
          {
            id: "1",
            type: "web_search_call",
            status: "failed",
            error: { message: "private" },
          },
          {
            id: "2",
            type: "web_extractor_call",
            status: "completed",
            urls: ["https://example.org/page"],
            output: "公开摘要",
          },
          { type: "message", content: [{ type: "output_text", text: "答案" }] },
        ],
        tool_usage: {
          web_search: { num_requests: 0 },
          web_extractor: { num_requests: 1 },
        },
      }),
      full,
      b.receive,
      signal,
    );
    expect(result.toolUsage).toEqual({ searches: 0, fetches: 1 });
    expect(b.segments).toMatchObject([
      { data: { state: "failed", name: "web_search" } },
      {
        data: {
          state: "completed",
          text: "公开摘要",
          sources: [{ url: "https://example.org/page" }],
        },
      },
      { data: { markdown: "答案" } },
    ]);
    expect(JSON.stringify(b.segments)).not.toContain("private");
  });

  it("pairs Messages results by tool_use_id across interleaved blocks and treats pause_turn as a notice", async () => {
    const b = bubble();
    const blocks = [
      {
        type: "server_tool_use",
        id: "s1",
        name: "web_search",
        input: { query: "query" },
      },
      { type: "server_tool_use", id: "s2", name: "web_fetch" },
      {
        type: "web_fetch_tool_result",
        tool_use_id: "s2",
        content: { type: "web_fetch_tool_result_error", error_code: "unsupported" },
      },
      {
        type: "web_search_tool_result",
        tool_use_id: "s1",
        content: [
          {
            type: "web_search_result",
            url: "https://example.org/",
            title: "Source",
            encrypted_content: "private",
          },
        ],
      },
    ];
    for (const response of [
      Response.json({
        content: blocks,
        stop_reason: "pause_turn",
        usage: { server_tool_use: { web_search_requests: 1 } },
      }),
      stream(
        ...blocks.flatMap((content_block, index) => [
          { type: "content_block_start", index, content_block },
          { type: "content_block_stop", index },
        ]),
        {
          type: "message_delta",
          delta: { stop_reason: "pause_turn" },
          usage: { server_tool_use: { web_search_requests: 1 } },
        },
        { type: "message_stop" },
      ),
    ]) {
      const result = await readNativeReply(
        "anthropic-messages",
        response,
        full,
        b.receive,
        signal,
      );
      expect(result.notice).toContain("不会自动续写");
      expect(result.toolUsage?.searches).toBe(1);
      expect(b.segments).toMatchObject([
        {
          data: {
            kind: "server-tool",
            state: "completed",
            sources: [{ title: "Source" }],
          },
        },
        { data: { kind: "server-tool", state: "failed", name: "web_fetch" } },
      ]);
      expect(JSON.stringify(b.segments)).not.toContain("private");
    }
  });

  it("keeps open calls incomplete, separates local calls and shows search-only replies", async () => {
    const b = bubble();
    await readNativeReply(
      "anthropic-messages",
      Response.json({
        content: [
          { type: "server_tool_use", id: "a", name: "web_search" },
          { type: "text", text: "内容" },
        ],
      }),
      full,
      b.receive,
      signal,
    );
    expect(finishContent(b.segments, "completed")[0]).toMatchObject({
      data: { state: "incomplete" },
    });
    expect(finishContent(b.segments, "cancelled")[0]).toMatchObject({
      data: { state: "cancelled" },
    });
    const local = bubble();
    const ended = await readNativeReply(
      "openai-responses",
      Response.json({
        output: [{ type: "function_call", name: "web_search", arguments: "{}" }],
      }),
      full,
      local.receive,
      signal,
    );
    expect(ended.notice).toContain("未执行");
    expect(local.segments).toHaveLength(0);
    for (const protocol of ["openai-chat", "gemini-generate-content"] as const) {
      const view = bubble();
      const data =
        protocol === "openai-chat"
          ? {
              choices: [{ message: {} }],
              search_info: { search_results: [{ url: "https://example.org/" }] },
            }
          : {
              candidates: [
                {
                  groundingMetadata: {
                    groundingChunks: [{ web: { uri: "https://example.org/" } }],
                  },
                },
              ],
            };
      const reply = await readNativeReply(
        protocol,
        Response.json(data),
        full,
        view.receive,
        signal,
      );
      expect(reply.notice).toBe("");
      expect(view.segments).toMatchObject([
        { data: { sources: [{ url: "https://example.org/" }] } },
      ]);
    }
  });

  it("renders chat chunks before terminal, including UTF-8 split across chunks", async () => {
    let source!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        source = c;
      },
    });
    const response = new Response(body, {
      headers: { "content-type": "text/event-stream" },
    });
    const b = bubble();
    const reading = readNativeReply("openai-chat", response, full, b.receive, signal);
    const initial = new TextEncoder().encode(
      [
        frame({ choices: [{ delta: { reasoning_content: "已公开" } }] }),
        frame({ choices: [{ delta: { content: "**答案**" } }] }),
      ].join(""),
    );
    for (const byte of initial) source.enqueue(Uint8Array.of(byte));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(b.segments).toMatchObject([
      { type: "ai-activity", data: { text: "已公开", state: "completed" } },
      { type: "stream", data: { markdown: "**答案**", isFinished: false } },
    ]);
    source.enqueue(
      new TextEncoder().encode(
        frame({ choices: [{ delta: {}, finish_reason: "length" }] }) +
          frame({ choices: [], usage: { prompt_tokens: 8, completion_tokens: 4 } }) +
          frame("[DONE]"),
      ),
    );
    source.close();
    expect(await reading).toEqual({
      notice: "已达到输出长度上限",
    });
  });
  it("merges Responses deltas, item snapshots and terminal output without repeating either kind of text", async () => {
    const thought = {
      id: "rs",
      type: "reasoning",
      content: [{ type: "reasoning_text", text: "abc" }],
    };
    const answer = {
      id: "msg",
      type: "message",
      role: "assistant",
      content: [{ type: "output_text", text: "answer" }],
    };
    const b = bubble();
    await readNativeReply(
      "openai-responses",
      stream(
        {
          type: "response.output_item.added",
          output_index: 0,
          item: { id: "rs", type: "reasoning", summary: [] },
        },
        { type: "response.reasoning_text.delta", item_id: "rs", delta: "ab" },
        { type: "response.reasoning_text.done", item_id: "rs", text: "abc" },
        {
          type: "response.output_item.added",
          output_index: 1,
          item: { id: "msg", type: "message", content: [] },
        },
        { type: "response.output_text.delta", item_id: "msg", delta: "ans" },
        { type: "response.output_item.done", output_index: 1, item: answer },
        { type: "response.completed", response: { output: [thought, answer] } },
      ),
      full,
      b.receive,
      signal,
    );
    expect(b.segments).toMatchObject([
      { type: "ai-activity", data: { text: "abc", state: "completed" } },
      { type: "stream", data: { markdown: "answer", isFinished: true } },
    ]);
  });
  it("displays explicitly public summaries and omits signatures, opaque material and gated full text", async () => {
    const b = bubble();
    await readNativeReply(
      "openai-responses",
      Response.json({
        status: "completed",
        output: [
          {
            type: "reasoning",
            encrypted_content: "opaque",
            summary: [{ type: "summary_text", text: "公开摘要" }],
            content: [{ type: "reasoning_text", text: "hiddenFull" }],
          },
          { type: "message", content: [{ type: "output_text", text: "正文" }] },
        ],
      }),
      { ...full, mode: "summary" },
      b.receive,
      signal,
    );
    expect(JSON.stringify(b.segments)).toContain("公开摘要");
    expect(JSON.stringify(b.segments)).not.toMatch(/hiddenFull|opaque/);
    for (const thinkingEnabled of [true, false]) {
      const b = bubble();
      await readNativeReply(
        "anthropic-messages",
        stream(
          {
            type: "content_block_start",
            index: 0,
            content_block: { type: "thinking", thinking: "" },
          },
          {
            type: "content_block_delta",
            index: 0,
            delta: { type: "thinking_delta", thinking: "hiddenFull" },
          },
          {
            type: "content_block_delta",
            index: 0,
            delta: { type: "signature_delta", signature: "opaque" },
          },
          { type: "content_block_stop", index: 0 },
          {
            type: "content_block_start",
            index: 1,
            content_block: { type: "text", text: "正文" },
          },
          { type: "message_stop" },
        ),
        { thinkingEnabled, mode: thinkingEnabled ? "full" : "none" },
        b.receive,
        signal,
      );
      expect(b.segments.length).toBe(thinkingEnabled ? 2 : 1);
      if (thinkingEnabled) expect(JSON.stringify(b.segments)).toContain("hiddenFull");
      expect(JSON.stringify(b.segments)).not.toMatch(/opaque/);
    }
  });
  it("keeps partial content across early EOF, cancellation and JSON-only endpoints", async () => {
    const b = bubble();
    await expect(
      readNativeReply(
        "openai-chat",
        stream({ choices: [{ delta: { content: "可见" } }] }),
        full,
        b.receive,
        signal,
      ),
    ).rejects.toThrow("意外中断");
    expect(finishContent(b.segments, "failed")).toMatchObject([
      { data: { markdown: "可见", isFinished: true } },
    ]);
    const a = bubble();
    await readNativeReply(
      "anthropic-messages",
      Response.json({
        content: [
          { type: "thinking", thinking: "摘要", signature: "private" },
          { type: "text", text: "结果" },
        ],
        stop_reason: "end_turn",
      }),
      { ...full, mode: "summary" },
      a.receive,
      signal,
    );
    expect(a.segments).toMatchObject([
      { data: { text: "摘要", state: "completed" } },
      { data: { markdown: "结果", isFinished: true } },
    ]);
    const ctrl = new AbortController();
    const cancel = readNativeReply(
      "openai-chat",
      new Response(new ReadableStream(), {
        headers: { "content-type": "text/event-stream" },
      }),
      full,
      b.receive,
      ctrl.signal,
    );
    ctrl.abort();
    await expect(cancel).rejects.toThrow();
  });
  it("reads Gemini thought summaries and answer parts from SSE chunks and whole JSON", async () => {
    const chunk = (parts: unknown[], finishReason?: string) => ({
      candidates: [
        {
          content: { parts, role: "model" },
          index: 0,
          ...(finishReason ? { finishReason } : {}),
        },
      ],
    });
    // Each data event carries only the new parts; signatures never reach the segments.
    const b = bubble();
    expect(
      await readNativeReply(
        "gemini-generate-content",
        stream(
          {
            candidates: [
              {
                content: {
                  parts: [{ text: "先想", thought: true, thoughtSignature: "opaque" }],
                },
                index: 0,
              },
            ],
          },
          chunk([{ text: "一下", thought: true }]),
          chunk([{ text: "**答案**" }]),
          chunk([{ text: "！" }], "STOP"),
        ),
        { thinkingEnabled: true, mode: "summary" },
        b.receive,
        signal,
      ),
    ).toEqual({ notice: "" });
    expect(b.segments).toMatchObject([
      { type: "ai-activity", data: { text: "先想一下", state: "completed" } },
      { type: "stream", data: { markdown: "**答案**！", isFinished: true } },
    ]);
    expect(JSON.stringify(b.segments)).not.toContain("opaque");

    // Gemini reports UPPER_SNAKE finish reasons and prompt blocks.
    for (const [event, display, notice] of [
      [chunk([{ text: "截断" }], "MAX_TOKENS"), full, "已达到输出长度上限"],
      [
        { promptFeedback: { blockReason: "SAFETY" } },
        full,
        "模型服务过滤或拒绝了本次回答",
      ],
    ] as const) {
      const target = bubble();
      expect(
        await readNativeReply(
          "gemini-generate-content",
          stream(event),
          display,
          target.receive,
          signal,
        ),
      ).toEqual({ notice });
    }
    // A stream that ends before a finish reason is an interruption.
    await expect(
      readNativeReply(
        "gemini-generate-content",
        stream(chunk([{ text: "未完" }])),
        full,
        bubble().receive,
        signal,
      ),
    ).rejects.toThrow("意外中断");

    const json = bubble();
    expect(
      await readNativeReply(
        "gemini-generate-content",
        Response.json(chunk([{ text: "摘要", thought: true }, { text: "结果" }], "STOP")),
        { ...full, mode: "summary" },
        json.receive,
        signal,
      ),
    ).toEqual({ notice: "" });
    expect(json.segments).toMatchObject([
      { data: { text: "摘要", state: "completed" } },
      { data: { markdown: "结果", isFinished: true } },
    ]);
    // Thinking turned off updates only the answer.
    const off = bubble();
    await readNativeReply(
      "gemini-generate-content",
      Response.json(chunk([{ text: "隐藏", thought: true }, { text: "可见" }], "STOP")),
      { thinkingEnabled: false, mode: "none" },
      off.receive,
      signal,
    );
    expect(off.segments).toMatchObject([
      { data: { markdown: "可见", isFinished: true } },
    ]);
  });
});
