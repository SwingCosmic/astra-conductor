import { describe, expect, it } from "vitest";
import type { JsonValue } from "@astra-conductor/contract/common";
import { protocolRegistry } from "../../src/protocols/registry.js";
import type { ChatProtocolId } from "../../src/protocols/translation/types.js";
import { sanitizePublicUrl } from "../../src/protocols/translation/json.js";
import { stopReasonNotice } from "../../src/protocols/translation/stop-reason.js";
import { makeDecodeContext } from "./translation-fixtures.js";

describe("ProtocolRegistry chat translator registration", () => {
  it("resolves all four standard chat protocol translators and rejects unregistered protocols", () => {
    const protocols: ChatProtocolId[] = [
      "openai-chat",
      "openai-responses",
      "anthropic-messages",
      "gemini-generate-content",
    ];
    for (const protocol of protocols) {
      const found = protocolRegistry.findChatTranslator(protocol);
      const resolved = protocolRegistry.resolveChatTranslator(protocol);
      expect(found).toBe(resolved);
      expect(resolved.protocol).toBe(protocol);
    }
    expect(protocolRegistry.findChatTranslator("openai-embeddings")).toBeUndefined();
    expect(() => protocolRegistry.resolveChatTranslator("openai-embeddings")).toThrow(
      "双向聊天翻译器",
    );
  });
});

describe("Common translation behavior", () => {
  it("accepts compatible gateway aliases during JSON and stream decoding", () => {
    const translator = protocolRegistry.resolveChatTranslator("openai-chat");
    const context = makeDecodeContext("openai-chat");
    const payload = {
      choices: [{ index: 0, message: { content: "ok" }, finish_reason: "END_TURN" }],
    };
    expect(translator.decodeJsonResponse(context, payload).summary.stopReason).toBe(
      "stop",
    );
    const decoder = translator.createStreamDecoder(context);
    decoder.pushSseEvent(
      "message",
      JSON.stringify({
        choices: [
          { index: 0, delta: { content: "ok" }, finish_reason: "MAX_OUTPUT_TOKENS" },
        ],
      }),
    );
    decoder.pushSseEvent("message", "[DONE]");
    expect(decoder.finish(false).summary.stopReason).toBe("length");
    expect(translator.normalizeStopReason("unrecognized")).toBe("unknown");
  });

  it("maps endpoint stop reasons to shared notices", () => {
    expect(
      protocolRegistry
        .resolveChatTranslator("gemini-generate-content")
        .normalizeStopReason("STOP"),
    ).toBe("stop");
    expect(
      protocolRegistry
        .resolveChatTranslator("anthropic-messages")
        .normalizeStopReason("end_turn"),
    ).toBe("stop");
    expect(
      protocolRegistry
        .resolveChatTranslator("openai-responses")
        .normalizeStopReason("MAX_OUTPUT_TOKENS"),
    ).toBe("length");
    expect(
      protocolRegistry
        .resolveChatTranslator("gemini-generate-content")
        .normalizeStopReason("SAFETY"),
    ).toBe("content-filter");
    expect(
      protocolRegistry
        .resolveChatTranslator("anthropic-messages")
        .normalizeStopReason("tool_use"),
    ).toBe("tool-calls");
    expect(
      protocolRegistry
        .resolveChatTranslator("anthropic-messages")
        .normalizeStopReason("pause_turn"),
    ).toBe("pause-turn");
    expect(stopReasonNotice("length")).toContain("上限");
    expect(stopReasonNotice("content-filter")).toContain("过滤");
    expect(stopReasonNotice("pause-turn")).toContain("暂停");
    expect(stopReasonNotice("interrupted")).toContain("中断");
  });
  it("rejects unsafe source URLs", () => {
    expect(sanitizePublicUrl("https://example.org/path")).toBe(
      "https://example.org/path",
    );
    expect(sanitizePublicUrl("javascript:alert(1)")).toBeUndefined();
    expect(sanitizePublicUrl("https://user:pass@example.org/")).toBeUndefined();
    expect(sanitizePublicUrl("https://example.org/?access_token=abc")).toBeUndefined();
    expect(sanitizePublicUrl("https://example.org/?x-amz-signature=abc")).toBeUndefined();
  });

  it("handles decodeJsonResponse across all 4 protocols consistently", () => {
    const cases: Array<[ChatProtocolId, JsonValue, string]> = [
      [
        "openai-chat",
        {
          id: "chat_1",
          choices: [{ index: 0, message: { content: "hi chat" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 12, completion_tokens: 6 },
        },
        "hi chat",
      ],
      [
        "openai-responses",
        {
          id: "resp_1",
          status: "completed",
          output: [
            {
              id: "m1",
              type: "message",
              role: "assistant",
              content: [{ type: "output_text", text: "hi responses" }],
            },
          ],
          usage: { input_tokens: 14, output_tokens: 7 },
        },
        "hi responses",
      ],
      [
        "anthropic-messages",
        {
          id: "ant_1",
          content: [{ type: "text", text: "hi anthropic" }],
          stop_reason: "end_turn",
          usage: { input_tokens: 16, output_tokens: 8 },
        },
        "hi anthropic",
      ],
      [
        "gemini-generate-content",
        {
          candidates: [
            {
              index: 0,
              content: { role: "model", parts: [{ text: "hi gemini" }] },
              finishReason: "STOP",
            },
          ],
          usageMetadata: { promptTokenCount: 18, candidatesTokenCount: 9 },
        },
        "hi gemini",
      ],
    ];

    for (const [protocol, payload, expectedText] of cases) {
      const translator = protocolRegistry.resolveChatTranslator(protocol);
      const { events, summary } = translator.decodeJsonResponse(
        makeDecodeContext(protocol),
        payload,
      );
      expect(summary.endedCleanly, protocol).toBe(true);
      expect(summary.stopReason, protocol).toBe("stop");
      expect(summary.usage.provenance, protocol).toBe("provider");
      expect(
        events.some(e => e.kind === "text" && e.delta === expectedText),
        protocol,
      ).toBe(true);
    }
  });
});
