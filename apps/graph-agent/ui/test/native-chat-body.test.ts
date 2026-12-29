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

  it("encodes multi-turn history natively for Responses API using input_text and output_text", () => {
    const body = buildNativeChatBody(
      "openai-responses",
      { model: "qwen4-max", store: false },
      "那 Rust 呢？",
      [
        { role: "user", text: "主流语言对 SM9 的支持如何？" },
        { role: "assistant", text: "Go 和 Java 已有成熟库。" },
      ],
    );
    expect(body).toEqual({
      model: "qwen4-max",
      store: false,
      stream: true,
      input: [
        {
          role: "user",
          content: [{ type: "input_text", text: "主流语言对 SM9 的支持如何？" }],
        },
        {
          role: "assistant",
          content: [{ type: "output_text", text: "Go 和 Java 已有成熟库。" }],
        },
        {
          role: "user",
          content: [{ type: "input_text", text: "那 Rust 呢？" }],
        },
      ],
    });
  });

  it("encodes multi-turn history for OpenAI Chat, Anthropic and Gemini while coalescing adjacent same-role turns", () => {
    const history = [
      { role: "user" as const, text: "第一句" },
      { role: "user" as const, text: "补充一句" },
      { role: "assistant" as const, text: "第一轮回复" },
    ];

    expect(
      buildNativeChatBody(
        "openai-chat",
        { model: "m", messages: [{ role: "system", content: "policy" }] },
        "追问",
        history,
      ),
    ).toEqual({
      model: "m",
      stream: true,
      messages: [
        { role: "system", content: "policy" },
        { role: "user", content: "第一句\n\n补充一句" },
        { role: "assistant", content: "第一轮回复" },
        { role: "user", content: "追问" },
      ],
    });

    expect(buildNativeChatBody("anthropic-messages", {}, "追问", history)).toEqual({
      stream: true,
      messages: [
        { role: "user", content: "第一句\n\n补充一句" },
        { role: "assistant", content: "第一轮回复" },
        { role: "user", content: "追问" },
      ],
    });

    expect(buildNativeChatBody("gemini-generate-content", {}, "追问", history)).toEqual({
      contents: [
        { role: "user", parts: [{ text: "第一句\n\n补充一句" }] },
        { role: "model", parts: [{ text: "第一轮回复" }] },
        { role: "user", parts: [{ text: "追问" }] },
      ],
    });
  });
});
