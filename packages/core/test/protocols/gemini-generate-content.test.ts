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

describe("gemini-generate-content translation", () => {
  it("encodes gemini-generate-content without stream/model in body, uppercase thinkingLevel, and drops mismatched cross-protocol continuation", () => {
    const translator = protocolRegistry.resolveChatTranslator("gemini-generate-content");
    const wrongProtocolContinuation: StoredContinuationState = {
      protocol: "anthropic-messages",
      bindingFingerprint: makeFingerprint("anthropic-messages"),
      nativeItems: [{ type: "thinking", thinking: "x", signature: "sig" }],
    };
    const encoded = translator.encodeRequest({
      preparedBody: {
        model: "should-strip",
        stream: true,
        tools: [{ googleSearch: {} }],
      },
      systemPrompt: "Gemini sys",
      historyMessages: historyWithNoise,
      localTools: [{ name: "fetch_item", description: "Fetch" }],
      priorContinuation: wrongProtocolContinuation,
      pairedToolResults: [{ callId: "g1", name: "fetch_item", output: '{"ok":true}' }],
      stream: true,
      maxOutputTokens: 4096,
      reasoningEffort: "medium",
    });

    expect(encoded.stream).toBe(true);
    expect(encoded.nativeBody.stream).toBeUndefined();
    expect(encoded.nativeBody.model).toBeUndefined();
    expect(encoded.nativeBody.systemInstruction).toEqual({
      parts: [{ text: "Gemini sys" }],
    });
    expect(translator.extractSystemPrompt(encoded.nativeBody)).toBe("Gemini sys");
    expect(encoded.nativeBody.generationConfig).toEqual({
      maxOutputTokens: 4096,
      thinkingConfig: { thinkingLevel: "MEDIUM" },
    });
    expect(encoded.nativeBody.contents).toEqual([
      { role: "user", parts: [{ text: "Hello\n\nFollow-up" }] },
      { role: "model", parts: [{ text: "Answer" }] },
      { role: "user", parts: [{ text: "Next Q" }] },
      {
        role: "user",
        parts: [{ functionResponse: { name: "fetch_item", response: { ok: true } } }],
      },
    ]);
    expect(JSON.stringify(encoded.nativeBody)).not.toContain("sig");
    expect(encoded.requestMeta.toolNames).toEqual(["googleSearch", "fetch_item"]);
  });
  it("decodes Gemini SSE and JSON, isolates thoughtSignature, handles grounding, functionCall, thoughtsTokenCount formula, and partial usage", () => {
    const translator = protocolRegistry.resolveChatTranslator("gemini-generate-content");

    const d1 = translator.createStreamDecoder(
      makeDecodeContext("gemini-generate-content", {
        thinkingEnabled: true,
        mode: "summary",
      }),
    );
    const ev1: DecodedNativeEvent[] = [];
    for (const chunk of [
      {
        candidates: [
          {
            index: 0,
            content: {
              role: "model",
              parts: [{ text: "思考", thought: true, thoughtSignature: "gem-sig-999" }],
            },
          },
        ],
        usageMetadata: {
          promptTokenCount: 100,
          cachedContentTokenCount: 40,
          candidatesTokenCount: 5,
          thoughtsTokenCount: 10,
        },
      },
      {
        candidates: [
          {
            index: 0,
            content: {
              role: "model",
              parts: [
                { text: "答案" },
                {
                  functionCall: {
                    id: "g_fc_1",
                    name: "get_time",
                    args: { tz: "UTC" },
                  },
                },
              ],
            },
            groundingMetadata: {
              groundingChunks: [
                { web: { uri: "https://example.org/gem", title: "Gem Source" } },
              ],
            },
            finishReason: "STOP",
          },
        ],
        usageMetadata: {
          promptTokenCount: 100,
          cachedContentTokenCount: 40,
          candidatesTokenCount: 25,
          thoughtsTokenCount: 15,
        },
      },
    ]) {
      ev1.push(...d1.pushSseEvent("", JSON.stringify(chunk)));
    }
    const res1 = d1.finish(false);
    expect(res1.summary.endedCleanly).toBe(true);
    expect(res1.summary.stopReason).toBe("tool-calls");
    expect(res1.summary.usage).toMatchObject({
      tokensIn: 100,
      tokensOut: 40,
      tokensCacheRead: 40,
      tokensCacheWrite: null,
      tokensReasoning: 15,
      provenance: "provider",
    });
    expect(res1.summary.pendingLocalToolCalls).toEqual([
      {
        callId: "g_fc_1",
        name: "get_time",
        rawArguments: '{"tz":"UTC"}',
        parsedArguments: { tz: "UTC" },
      },
    ]);
    expect(JSON.stringify([...ev1, ...res1.events])).not.toContain("gem-sig-999");
    expect(JSON.stringify(res1.summary.continuationState)).toContain("gem-sig-999");

    const d2 = translator.createStreamDecoder(
      makeDecodeContext("gemini-generate-content"),
    );
    d2.pushSseEvent(
      "",
      JSON.stringify({
        candidates: [{ index: 0, content: { parts: [{ text: "截断前" }] } }],
        usageMetadata: {
          promptTokenCount: 50,
          candidatesTokenCount: 10,
          thoughtsTokenCount: 0,
        },
      }),
    );
    const res2 = d2.finish(false);
    expect(res2.summary.endedCleanly).toBe(false);
    expect(res2.summary.stopReason).toBe("interrupted");
    expect(res2.summary.usage).toEqual({
      tokensIn: 50,
      tokensOut: 10,
      tokensCacheRead: null,
      tokensCacheWrite: null,
      tokensReasoning: 0,
      provenance: "partial",
    });

    const res3 = translator.decodeJsonResponse(
      makeDecodeContext("gemini-generate-content"),
      { promptFeedback: { blockReason: "SAFETY" } },
    );
    expect(res3.summary.endedCleanly).toBe(true);
    expect(res3.summary.stopReason).toBe("content-filter");
  });
});
