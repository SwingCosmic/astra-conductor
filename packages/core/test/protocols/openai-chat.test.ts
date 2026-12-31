import { describe, expect, it } from "vitest";
import { protocolRegistry } from "../../src/protocols/registry.js";
import type {
  DecodedNativeEvent,
  StoredContinuationState,
} from "../../src/protocols/translation/types.js";
import { SseByteParser } from "../../src/protocols/translation/SseByteParser.js";
import { readUsage } from "../../src/protocols/openai/chat/usage.js";
import {
  makeFingerprint,
  makeDecodeContext,
  historyWithNoise,
} from "./translation-fixtures.js";

describe("openai-chat translation", () => {
  it("encodes openai-chat with system slot, merged portable history, continuation, paired tool results, local tools, and lightweight requestMeta", () => {
    const translator = protocolRegistry.resolveChatTranslator("openai-chat");
    const continuation: StoredContinuationState = {
      protocol: "openai-chat",
      bindingFingerprint: makeFingerprint("openai-chat"),
      nativeItems: [
        {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: "call_w",
              type: "function",
              function: { name: "get_weather", arguments: '{"city":"Tokyo"}' },
            },
          ],
        },
      ],
    };
    const encoded = translator.encodeRequest({
      preparedBody: { model: "gpt-4o" },
      systemPrompt: "You are helpful.",
      historyMessages: historyWithNoise,
      localTools: [
        {
          name: "get_weather",
          description: "Read weather",
          parameters: { type: "object", properties: { city: { type: "string" } } },
        },
      ],
      priorContinuation: continuation,
      pairedToolResults: [
        { callId: "call_w", name: "get_weather", output: '{"temp":22}' },
      ],
      stream: true,
      maxOutputTokens: 2048,
      reasoningEffort: "medium",
      temperature: 0.2,
    });

    expect(encoded.stream).toBe(true);
    expect(encoded.nativeBody.stream).toBe(true);
    expect(encoded.nativeBody.stream_options).toEqual({ include_usage: true });
    expect(encoded.nativeBody.max_completion_tokens).toBe(2048);
    expect(encoded.nativeBody.reasoning_effort).toBe("medium");
    expect(encoded.nativeBody.temperature).toBe(0.2);
    expect(translator.extractSystemPrompt(encoded.nativeBody)).toBe("You are helpful.");
    expect(encoded.nativeBody.messages).toEqual([
      { role: "system", content: "You are helpful." },
      { role: "user", content: "Hello\n\nFollow-up" },
      { role: "assistant", content: "Answer" },
      { role: "user", content: "Next Q" },
      continuation.nativeItems[0],
      { role: "tool", tool_call_id: "call_w", content: '{"temp":22}' },
    ]);
    expect(encoded.nativeBody.tools).toEqual([
      {
        type: "function",
        function: {
          name: "get_weather",
          description: "Read weather",
          parameters: { type: "object", properties: { city: { type: "string" } } },
        },
      },
    ]);
    expect(encoded.requestMeta).toEqual({
      temperature: 0.2,
      maxTokens: 2048,
      reasoningEffort: "medium",
      toolNames: ["get_weather"],
      historyCount: 3,
      stream: true,
    });
    expect(JSON.stringify(encoded.requestMeta)).not.toContain("You are helpful.");
    expect(JSON.stringify(encoded.requestMeta)).not.toContain("private thought");
  });

  it("decodes OpenAI Chat streaming reasoning, text, UTF-8 split chunks, final-frame usage, and malformed tool_calls", () => {
    const translator = protocolRegistry.resolveChatTranslator("openai-chat");
    const decoder = translator.createStreamDecoder(makeDecodeContext("openai-chat"));
    const sse = new SseByteParser();
    const rawFrames = [
      { choices: [{ index: 0, delta: { reasoning_content: "先想" } }] },
      { choices: [{ index: 0, delta: { content: "中文回答" } }] },
      {
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "call_a",
                  type: "function",
                  function: { name: "search", arguments: '{"q":' },
                },
              ],
            },
          },
        ],
      },
      {
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [{ id: "call_a", function: { arguments: '"alpha"}' } }],
            },
          },
        ],
      },
      {
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "call_b",
                  type: "function",
                  function: { name: "lookup", arguments: '{"id":1}{"id":2}' },
                },
              ],
            },
          },
        ],
      },
      { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
      {
        choices: [],
        usage: {
          prompt_tokens: 100,
          completion_tokens: 40,
          prompt_tokens_details: { cached_tokens: 25 },
          completion_tokens_details: { reasoning_tokens: 15 },
        },
      },
    ];
    const wire =
      rawFrames.map(f => `data: ${JSON.stringify(f)}\r\n\r\n`).join("") +
      "data: [DONE]\r\n\r\n";
    const bytes = new TextEncoder().encode(wire);

    const emitted: DecodedNativeEvent[] = [];
    for (const byte of bytes) {
      for (const frame of sse.push(Uint8Array.of(byte))) {
        emitted.push(...decoder.pushSseEvent(frame.eventType, frame.data));
      }
    }
    for (const frame of sse.flush()) {
      emitted.push(...decoder.pushSseEvent(frame.eventType, frame.data));
    }

    const { events, summary } = decoder.finish(false);
    const allEvents = [...emitted, ...events];

    expect(allEvents.some(e => e.kind === "reasoning" && e.delta === "先想")).toBe(true);
    expect(allEvents.some(e => e.kind === "text" && e.delta === "中文回答")).toBe(true);
    expect(summary.endedCleanly).toBe(true);
    expect(summary.stopReason).toBe("tool-calls");
    expect(summary.usage).toEqual({
      tokensIn: 100,
      tokensOut: 40,
      tokensCacheRead: 25,
      tokensCacheWrite: null,
      tokensReasoning: 15,
      provenance: "provider",
    });
    expect(summary.pendingLocalToolCalls).toEqual([
      {
        callId: "call_a",
        name: "search",
        rawArguments: '{"q":"alpha"}',
        parsedArguments: { q: "alpha" },
      },
      {
        callId: "call_b",
        name: "lookup",
        rawArguments: '{"id":1}',
        parsedArguments: { id: 1 },
      },
      {
        callId: "call_b__1",
        name: "lookup",
        rawArguments: '{"id":2}',
        parsedArguments: { id: 2 },
      },
    ]);
    expect(summary.continuationState?.protocol).toBe("openai-chat");
    expect(summary.continuationState?.nativeItems).toHaveLength(1);
    expect(summary.toolDetails.get("call_a")).toMatchObject({
      callId: "call_a",
      name: "search",
      origin: "local",
      input: { q: "alpha" },
    });
  });

  it("marks OpenAI Chat interrupted early EOF with unavailable usage and preserves received text", () => {
    const translator = protocolRegistry.resolveChatTranslator("openai-chat");
    const decoder = translator.createStreamDecoder(makeDecodeContext("openai-chat"));
    const chunkEvents = decoder.pushSseEvent(
      "",
      JSON.stringify({ choices: [{ index: 0, delta: { content: "partial" } }] }),
    );
    expect(chunkEvents).toContainEqual({
      kind: "text",
      key: "0-choice-1",
      delta: "partial",
    });
    const { summary } = decoder.finish(false);
    expect(summary.endedCleanly).toBe(false);
    expect(summary.stopReason).toBe("interrupted");
    expect(summary.usage.provenance).toBe("unavailable");
    expect(summary.usage.tokensIn).toBeNull();
    expect(summary.usage.tokensOut).toBeNull();
  });

  it("enforces token usage invariants (tokensCacheRead <= tokensIn, tokensReasoning <= tokensOut) and strict null vs 0", () => {
    const zeroUsage = readUsage({
      prompt_tokens: 0,
      completion_tokens: 0,
      prompt_tokens_details: { cached_tokens: 0 },
      completion_tokens_details: { reasoning_tokens: 0 },
    });
    expect(zeroUsage).toEqual({
      tokensIn: 0,
      tokensOut: 0,
      tokensCacheRead: 0,
      tokensCacheWrite: null,
      tokensReasoning: 0,
      provenance: "provider",
    });

    const clamped = readUsage({
      prompt_tokens: 10,
      completion_tokens: 5,
      prompt_cache_hit_tokens: 99,
      completion_tokens_details: { reasoning_tokens: 88 },
    });
    expect(clamped.tokensCacheRead).toBeLessThanOrEqual(clamped.tokensIn!);
    expect(clamped.tokensReasoning).toBeLessThanOrEqual(clamped.tokensOut!);
    expect(clamped.tokensCacheRead).toBe(10);
    expect(clamped.tokensReasoning).toBe(5);
  });
});
