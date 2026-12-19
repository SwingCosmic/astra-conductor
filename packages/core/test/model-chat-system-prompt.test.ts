import { describe, expect, it } from "vitest";
import type { ModelParameters, ModelRoute } from "@astra-conductor/contract/common";
import { previewModelChat, type Account } from "../src/internal.js";

const account: Account = {
  id: "acc-sys",
  provider: "openai",
  offeringId: "openai-api-key",
  stableIdentity: "id-sys",
  authMethod: "api-key",
  displayName: "Demo",
  maskedIdentifier: "sk-***",
  enabled: true,
  credentialState: "available",
  publicMetadata: {},
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
};

const baseParams: ModelParameters = {
  effort: null,
  contextWindow: null,
  maxOutputTokens: null,
};

function makeRoute(protocol: ModelRoute["protocol"]): ModelRoute {
  return {
    protocol,
    protocolFamily: protocol === "anthropic-messages" ? "anthropic" : "openai",
    protocolVersion: protocol === "anthropic-messages" ? "2023-06-01" : null,
    baseUrl: "https://api.example.invalid/v1",
    bindingRevision: "rev-1",
    familyBindingRevision: "frev-1",
  };
}

describe("formal Chat system prompt native slot encoding", () => {
  const prompt =
    "[Host Policy & Identity]\nYou are the assistant in GraphAgent Chat mode.";

  it("encodes systemPrompt into messages[0] for openai-chat", () => {
    const preview = previewModelChat(
      account,
      makeRoute("openai-chat"),
      "demo-model",
      baseParams,
      undefined,
      { systemPrompt: prompt },
    );
    expect(preview.body.messages).toEqual([
      { role: "system", content: prompt },
      { role: "user", content: "Hello from GraphAgent." },
    ]);
  });

  it("encodes systemPrompt into top-level instructions for openai-responses and merges with Codex policy", () => {
    const codexAccount: Account = {
      ...account,
      offeringId: "codex",
      authMethod: "oauth",
    };
    const preview = previewModelChat(
      codexAccount,
      makeRoute("openai-responses"),
      "demo-codex",
      baseParams,
      undefined,
      { systemPrompt: prompt },
    );
    expect(preview.body.instructions).toBe(prompt);
    expect(preview.body.stream).toBe(true);
    expect(preview.body.store).toBe(false);
  });

  it("encodes systemPrompt into top-level system for anthropic-messages", () => {
    const preview = previewModelChat(
      { ...account, provider: "anthropic", offeringId: "anthropic-api-key" },
      makeRoute("anthropic-messages"),
      "demo-claude",
      baseParams,
      undefined,
      { systemPrompt: prompt },
    );
    expect(preview.body.system).toBe(prompt);
    expect(preview.body.messages).toEqual([
      { role: "user", content: "Hello from GraphAgent." },
    ]);
  });
});
