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

describe("anthropic-messages translation", () => {
  it("encodes anthropic-messages merging adjacent roles, replaying thinking+signature/pause_turn continuation, and setting max_tokens", () => {
    const translator = protocolRegistry.resolveChatTranslator("anthropic-messages");
    const continuation: StoredContinuationState = {
      protocol: "anthropic-messages",
      bindingFingerprint: makeFingerprint("anthropic-messages"),
      nativeItems: [
        { type: "thinking", thinking: "hmm", signature: "sig-opaque-123" },
        {
          type: "server_tool_use",
          id: "stu_1",
          name: "web_search",
          input: { query: "q" },
        },
      ],
    };
    const encoded = translator.encodeRequest({
      preparedBody: { model: "claude-sonnet-4-5" },
      systemPrompt: "Anthropic sys",
      historyMessages: historyWithNoise,
      localTools: [{ name: "calc", description: "Math" }],
      priorContinuation: continuation,
      pairedToolResults: [{ callId: "tu_1", name: "calc", output: "42", isError: false }],
      reasoningEffort: "high",
    });

    expect(encoded.nativeBody.system).toBe("Anthropic sys");
    expect(translator.extractSystemPrompt(encoded.nativeBody)).toBe("Anthropic sys");
    expect(encoded.nativeBody.max_tokens).toBe(65536);
    expect(encoded.nativeBody.output_config).toEqual({ effort: "high" });
    expect(encoded.nativeBody.messages).toEqual([
      { role: "user", content: "Hello\n\nFollow-up" },
      { role: "assistant", content: "Answer" },
      { role: "user", content: "Next Q" },
      { role: "assistant", content: continuation.nativeItems },
      {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "tu_1", content: "42" }],
      },
    ]);
    expect(encoded.nativeBody.tools).toEqual([
      {
        name: "calc",
        description: "Math",
        input_schema: { type: "object", properties: {} },
      },
    ]);
  });

  it("decodes Anthropic Messages multi-message streams, pause_turn, signature isolation, multi-event tool detail preservation, input_tokens=0, and partial usage", () => {
    const translator = protocolRegistry.resolveChatTranslator("anthropic-messages");

    const d1 = translator.createStreamDecoder(makeDecodeContext("anthropic-messages"));
    const ev1: DecodedNativeEvent[] = [];
    for (const frame of [
      {
        type: "message_start",
        message: {
          id: "msg_a1",
          usage: {
            input_tokens: 0,
            cache_read_input_tokens: 500,
            cache_creation_input_tokens: 50,
            output_tokens: 1,
          },
        },
      },
      {
        type: "content_block_start",
        index: 0,
        content_block: { type: "thinking", thinking: "" },
      },
      {
        type: "content_block_delta",
        index: 0,
        delta: { type: "thinking_delta", thinking: "deep thought" },
      },
      {
        type: "content_block_delta",
        index: 0,
        delta: { type: "signature_delta", signature: "sig-secret-abc" },
      },
      { type: "content_block_stop", index: 0 },
      {
        type: "content_block_start",
        index: 1,
        content_block: {
          type: "server_tool_use",
          id: "srv_1",
          name: "web_search",
          input: { query: "claude" },
        },
      },
      {
        type: "content_block_start",
        index: 2,
        content_block: {
          type: "web_search_tool_result",
          tool_use_id: "srv_1",
          content: [
            {
              type: "web_search_result",
              url: "https://anthropic.com/docs",
              title: "Docs",
              encrypted_content: "enc-result",
            },
          ],
        },
      },
      {
        type: "message_delta",
        delta: { stop_reason: "pause_turn" },
        usage: { output_tokens: 45, server_tool_use: { web_search_requests: 1 } },
      },
      { type: "message_stop" },
    ]) {
      ev1.push(...d1.pushSseEvent(frame.type, JSON.stringify(frame)));
    }
    const res1 = d1.finish(false);
    expect(res1.summary.endedCleanly).toBe(true);
    expect(res1.summary.stopReason).toBe("pause-turn");
    expect(res1.summary.requiresPauseTurnContinuation).toBe(true);
    expect(res1.summary.usage).toMatchObject({
      tokensIn: 550,
      tokensOut: 45,
      tokensCacheRead: 500,
      tokensCacheWrite: 50,
      tokensReasoning: null,
      provenance: "provider",
      toolUsage: { searches: 1 },
    });
    expect(JSON.stringify([...ev1, ...res1.events])).not.toContain("sig-secret-abc");
    expect(JSON.stringify([...ev1, ...res1.events])).not.toContain("enc-result");
    expect(JSON.stringify(res1.summary.continuationState)).toContain("sig-secret-abc");
    expect(JSON.stringify(res1.summary.continuationState)).toContain("enc-result");

    const srvDetail = res1.summary.toolDetails.get("srv_1");
    expect(srvDetail).toBeDefined();
    expect(srvDetail?.input).toEqual({ query: "claude" });
    expect(srvDetail?.output).toEqual([
      {
        type: "web_search_result",
        url: "https://anthropic.com/docs",
        title: "Docs",
      },
    ]);
    expect(JSON.stringify(srvDetail)).not.toContain("enc-result");

    const d2 = translator.createStreamDecoder(makeDecodeContext("anthropic-messages"));
    d2.pushSseEvent(
      "message_start",
      JSON.stringify({
        type: "message_start",
        message: {
          id: "msg_a2",
          usage: {
            input_tokens: 120,
            cache_read_input_tokens: 30,
            cache_creation_input_tokens: 0,
            output_tokens: 1,
          },
        },
      }),
    );
    d2.pushSseEvent(
      "content_block_start",
      JSON.stringify({
        type: "content_block_start",
        index: 0,
        content_block: { type: "text", text: "started" },
      }),
    );
    const res2 = d2.finish(true);
    expect(res2.summary.endedCleanly).toBe(false);
    expect(res2.summary.stopReason).toBe("interrupted");
    expect(res2.summary.usage).toEqual({
      tokensIn: 150,
      tokensOut: null,
      tokensCacheRead: 30,
      tokensCacheWrite: 0,
      tokensReasoning: null,
      provenance: "partial",
    });

    const res3 = translator.decodeJsonResponse(makeDecodeContext("anthropic-messages"), [
      {
        id: "m1",
        content: [{ type: "text", text: "甲" }],
        stop_reason: "pause_turn",
        usage: { input_tokens: 10, output_tokens: 5 },
      },
      {
        id: "m2",
        content: [{ type: "text", text: "乙" }],
        stop_reason: "end_turn",
        usage: { input_tokens: 20, output_tokens: 8 },
      },
    ]);
    expect(res3.summary.stopReason).toBe("stop");
    expect(res3.summary.usage).toMatchObject({
      tokensIn: 30,
      tokensOut: 13,
      provenance: "provider",
    });
  });
});
