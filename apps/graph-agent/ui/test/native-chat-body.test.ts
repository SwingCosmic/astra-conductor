import { describe, expect, it } from "vitest";
import { buildNativeChatBody } from "../src/services/native-chat-body";

describe("buildNativeChatBody", () => {
  it("defaults to streaming and writes the prompt into a Responses input", () => {
    expect(
      buildNativeChatBody("openai-responses", { model: "m", store: false }, "你好"),
    ).toEqual({
      model: "m",
      store: false,
      stream: true,
      input: [{ role: "user", content: [{ type: "input_text", text: "你好" }] }],
    });
  });

  it("keeps system messages of a chat-completions body and drops earlier turns", () => {
    const body = buildNativeChatBody(
      "openai-chat",
      {
        model: "m",
        stream: false,
        messages: [
          { role: "system", content: "policy" },
          { role: "user", content: "旧的一轮" },
        ],
      },
      "新问题",
    );
    expect(body).toEqual({
      model: "m",
      stream: false,
      messages: [
        { role: "system", content: "policy" },
        { role: "user", content: "新问题" },
      ],
    });
  });

  it("sends a single user turn to Anthropic Messages", () => {
    expect(buildNativeChatBody("anthropic-messages", {}, "hi")).toEqual({
      stream: true,
      messages: [{ role: "user", content: "hi" }],
    });
  });

  it("sends a single user turn to Gemini without a stream field", () => {
    expect(
      buildNativeChatBody(
        "gemini-generate-content",
        {
          systemInstruction: { parts: [{ text: "policy" }] },
          contents: [{ role: "user", parts: [{ text: "Hello from GraphAgent." }] }],
        },
        "新问题",
      ),
    ).toEqual({
      systemInstruction: { parts: [{ text: "policy" }] },
      contents: [{ role: "user", parts: [{ text: "新问题" }] }],
    });
  });
});
