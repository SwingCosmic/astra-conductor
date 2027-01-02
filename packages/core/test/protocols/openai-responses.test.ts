import { describe, expect, it } from "vitest";
import { protocolRegistry } from "../../src/protocols/registry.js";
import type {
  DecodedNativeEvent,
  StoredContinuationState,
} from "../../src/protocols/translation/types.js";
import {
  makeFingerprint,
  makeDecodeContext,
  historyWithNoise,
} from "./translation-fixtures.js";

describe("openai-responses translation", () => {
  it("encodes openai-responses preserving encrypted_content continuation items and paired function_call_output", () => {
    const translator = protocolRegistry.resolveChatTranslator("openai-responses");
    const continuation: StoredContinuationState = {
      protocol: "openai-responses",
      bindingFingerprint: makeFingerprint("openai-responses"),
      nativeItems: [
        { type: "reasoning", id: "rs_1", encrypted_content: "enc-xyz", summary: [] },
        {
          type: "function_call",
          call_id: "fc_1",
          name: "lookup",
          arguments: '{"q":"a"}',
        },
      ],
    };
    const encoded = translator.encodeRequest({
      preparedBody: { model: "o3", tools: [{ type: "web_search" }] },
      systemPrompt: "Sys",
      historyMessages: historyWithNoise,
      localTools: [{ name: "lookup", description: "Lookup" }],
      priorContinuation: continuation,
      pairedToolResults: [{ callId: "fc_1", name: "lookup", output: "ok" }],
      maxOutputTokens: 1024,
      reasoningEffort: "high",
    });

    expect(encoded.nativeBody.instructions).toBe("Sys");
    expect(translator.extractSystemPrompt(encoded.nativeBody)).toBe("Sys");
    expect(encoded.nativeBody.store).toBe(false);
    expect(encoded.nativeBody.max_output_tokens).toBe(1024);
    expect(encoded.nativeBody.reasoning).toEqual({ effort: "high" });
    expect(encoded.nativeBody.tools).toEqual([
      { type: "web_search" },
      { type: "function", name: "lookup", description: "Lookup" },
    ]);
    expect(encoded.nativeBody.input).toEqual([
      { role: "user", content: [{ type: "input_text", text: "Hello\n\nFollow-up" }] },
      { role: "assistant", content: [{ type: "output_text", text: "Answer" }] },
      { role: "user", content: [{ type: "input_text", text: "Next Q" }] },
      ...continuation.nativeItems,
      { type: "function_call_output", call_id: "fc_1", output: "ok" },
    ]);
    expect(encoded.requestMeta.toolNames).toEqual(["web_search", "lookup"]);
  });

  it("decodes OpenAI Responses multi-response streams, ignores duplicate terminal events, isolates encrypted_content, and sanitizes tool URLs", () => {
    const translator = protocolRegistry.resolveChatTranslator("openai-responses");
    const decoder = translator.createStreamDecoder(
      makeDecodeContext("openai-responses", { thinkingEnabled: true, mode: "summary" }),
    );
    const searchItem = {
      id: "ws_1",
      type: "web_search_call",
      status: "completed",
      encrypted_content: "opaque-tool-secret",
      action: {
        type: "search",
        query: "weather",
        sources: [
          { url: "https://example.org/ok", title: "OK" },
          { url: "javascript:alert(1)", title: "Bad" },
          { url: "https://example.org/?api_key=leak", title: "Leak" },
        ],
      },
    };
    const reasoningItem = {
      id: "rs_1",
      type: "reasoning",
      encrypted_content: "opaque-cot-secret",
      summary: [{ type: "summary_text", text: "公开摘要" }],
      content: [{ type: "reasoning_text", text: "hiddenFullText" }],
    };
    const msg1 = {
      id: "m_1",
      type: "message",
      role: "assistant",
      content: [{ type: "output_text", text: "第一段" }],
    };
    const terminal1 = {
      type: "response.completed",
      response: {
        id: "resp_1",
        output: [reasoningItem, searchItem, msg1],
        usage: {
          input_tokens: 80,
          output_tokens: 30,
          input_tokens_details: { cached_tokens: 20 },
          output_tokens_details: { reasoning_tokens: 10 },
          server_tool_use: { tool_search: 1, tool_fetch: 0 },
        },
      },
    };
    const terminal2 = {
      type: "response.completed",
      response: {
        id: "resp_2",
        output: [
          {
            id: "ci_1",
            type: "code_interpreter_call",
            status: "completed",
            code: "private_source_code()",
            outputs: [{ type: "logs", logs: "42" }],
          },
          {
            id: "m_2",
            type: "message",
            role: "assistant",
            content: [{ type: "output_text", text: "第二段" }],
          },
        ],
        usage: {
          input_tokens: 50,
          output_tokens: 10,
          input_tokens_details: { cached_tokens: 0 },
        },
        tool_usage: { code_interpreter: { num_requests: 1 } },
      },
    };

    const events: DecodedNativeEvent[] = [];
    for (const ev of [
      {
        type: "response.output_item.added",
        output_index: 2,
        item: { ...msg1, content: [] },
      },
      {
        type: "response.output_text.delta",
        item_id: "m_1",
        output_index: 2,
        delta: "第一",
      },
      terminal1,
      terminal1,
      { type: "response.created", response: { id: "resp_2" } },
      terminal2,
      terminal1,
    ]) {
      events.push(...decoder.pushSseEvent(ev.type, JSON.stringify(ev)));
    }
    const final = decoder.finish(false);
    const allEvents = [...events, ...final.events];

    const publicJson = JSON.stringify(
      allEvents.map(e => (e.kind === "tool" ? { ...e, detailPayload: undefined } : e)),
    );
    expect(publicJson).toContain("公开摘要");
    expect(publicJson).toContain("第一");
    expect(publicJson).toContain("段");
    expect(publicJson).toContain("第二段");
    expect(publicJson).toContain("https://example.org/ok");
    expect(publicJson).not.toContain("opaque-cot-secret");
    expect(publicJson).not.toContain("opaque-tool-secret");
    expect(publicJson).not.toContain("hiddenFullText");
    expect(publicJson).not.toContain("private_source_code");
    expect(publicJson).not.toContain("javascript:");
    expect(publicJson).not.toContain("api_key=leak");

    expect(JSON.stringify(final.summary.continuationState)).toContain(
      "opaque-cot-secret",
    );
    expect(JSON.stringify(final.summary.continuationState)).toContain(
      "opaque-tool-secret",
    );
    expect(final.summary.usage).toMatchObject({
      tokensIn: 130,
      tokensOut: 40,
      tokensCacheRead: 20,
      tokensCacheWrite: null,
      tokensReasoning: 10,
      provenance: "provider",
      toolUsage: { searches: 1, fetches: 0, codeExecutions: 1 },
    });
  });

  it("keeps server tool running on payload-less *.completed sub-event until output_item.done delivers action/sources", () => {
    const translator = protocolRegistry.resolveChatTranslator("openai-responses");
    const decoder = translator.createStreamDecoder(
      makeDecodeContext("openai-responses", { thinkingEnabled: false, mode: "none" }),
    );

    const addedSearch = decoder.pushSseEvent(
      "response.output_item.added",
      JSON.stringify({
        type: "response.output_item.added",
        output_index: 0,
        item: { id: "ws_live", type: "web_search_call", status: "in_progress" },
      }),
    );
    expect(addedSearch[0]).toMatchObject({
      kind: "tool",
      callId: "ws_live",
      name: "web_search",
      state: "running",
      sources: [],
    });

    const searching = decoder.pushSseEvent(
      "response.web_search_call.searching",
      JSON.stringify({
        type: "response.web_search_call.searching",
        item_id: "ws_live",
        output_index: 0,
      }),
    );
    expect(searching).toEqual([]);

    const prematureCompleted = decoder.pushSseEvent(
      "response.web_search_call.completed",
      JSON.stringify({
        type: "response.web_search_call.completed",
        item_id: "ws_live",
        output_index: 0,
      }),
    );
    expect(prematureCompleted).toEqual([]);

    const doneSearch = decoder.pushSseEvent(
      "response.output_item.done",
      JSON.stringify({
        type: "response.output_item.done",
        output_index: 0,
        item: {
          id: "ws_live",
          type: "web_search_call",
          status: "completed",
          action: {
            type: "search",
            query: "Anthropic PDF support",
            sources: [{ url: "https://docs.anthropic.com/pdf", title: "PDF Support" }],
          },
        },
      }),
    );
    expect(doneSearch[0]).toMatchObject({
      kind: "tool",
      callId: "ws_live",
      name: "web_search",
      state: "completed",
      summaryText: "Anthropic PDF support",
      sources: [{ url: "https://docs.anthropic.com/pdf", title: "PDF Support" }],
    });

    // open_page sub-event without payload must not prematurely commit as web_search.
    const addedFetch = decoder.pushSseEvent(
      "response.output_item.added",
      JSON.stringify({
        type: "response.output_item.added",
        output_index: 1,
        item: { id: "wf_live", type: "web_search_call", status: "in_progress" },
      }),
    );
    expect(addedFetch[0]).toMatchObject({
      kind: "tool",
      callId: "wf_live",
      state: "running",
    });

    expect(
      decoder.pushSseEvent(
        "response.web_search_call.completed",
        JSON.stringify({
          type: "response.web_search_call.completed",
          item_id: "wf_live",
          output_index: 1,
        }),
      ),
    ).toEqual([]);

    const doneFetch = decoder.pushSseEvent(
      "response.output_item.done",
      JSON.stringify({
        type: "response.output_item.done",
        output_index: 1,
        item: {
          id: "wf_live",
          type: "web_search_call",
          status: "completed",
          action: {
            type: "open_page",
            url: "https://docs.anthropic.com/pdf",
          },
        },
      }),
    );
    expect(doneFetch[0]).toMatchObject({
      kind: "tool",
      callId: "wf_live",
      name: "web_fetch",
      state: "completed",
      inputPreview: "https://docs.anthropic.com/pdf",
      sources: [{ url: "https://docs.anthropic.com/pdf", title: "" }],
    });

    decoder.pushSseEvent(
      "response.completed",
      JSON.stringify({ type: "response.completed", response: { id: "resp_live" } }),
    );
    const fin = decoder.finish(false);
    expect(fin.summary.endedCleanly).toBe(true);
  });
});
