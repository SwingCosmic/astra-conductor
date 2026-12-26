import { describe, expect, it, vi } from "vitest";
import type { ModelParameters, ModelRoute } from "@astra-conductor/contract/common";
import {
  AppError,
  MAX_NATIVE_CHAT_BYTES,
  ProviderRegistry,
  RefreshCoordinator,
  UpstreamStatus,
  nativeAuthRecovery,
  prepareModelChat,
  prepareNativeChat,
  protocolRegistry,
  readNativeChat,
  type Account,
  type CredentialEnvelope,
  type StoragePort,
} from "../../src/internal.js";

const baseRoute: ModelRoute = {
  protocol: "openai-chat",
  baseUrl: "https://relay.invalid/v1",
  protocolVersion: null,
  bindingRevision: "route-rev-1",
  familyBindingRevision: "family-rev-1",
  requestRule: {
    operation: "chat",
    headers: { "x-custom-rule": "keep" },
    aliases: { demo: "upstream/demo" },
  },
};

const baseAccount: Account = {
  id: "acc-1",
  provider: "custom-relay",
  offeringId: "relay",
  authMethod: "api-key",
  displayName: "Relay",
  stableIdentity: "acc-1",
  maskedIdentifier: "***",
  enabled: true,
  credentialState: "available",
  publicMetadata: { credentialBindingRevision: "rev-1" },
  createdAt: "2026-01-01",
  updatedAt: "2026-01-01",
};

const baseParams: ModelParameters = {
  thinkingEnabled: true,
  effort: "high",
  contextWindow: null,
  maxOutputTokens: null,
  temperature: null,
  topP: null,
  topK: null,
  maxConcurrency: null,
  rpm: null,
  tpm: null,
  stopSequences: null,
  speed: null,
  language: null,
  timestampGranularities: null,
  size: null,
  quality: null,
  count: null,
  voice: null,
  format: null,
  durationSeconds: null,
  dimensions: null,
};

describe("prepareModelChat and native request preparation", () => {
  it("pins automatic names without declaring them, leaving independent native proxy requests transparent", async () => {
    const automatic = { name: "web_search", activation: "automatic" } as const;
    const managed = prepareModelChat(
      baseAccount,
      baseRoute,
      "demo",
      baseParams,
      undefined,
      {
        serverTools: [
          automatic,
          automatic,
          { name: "unknown", activation: "declaration" },
        ],
      },
    );
    expect(managed.plan.plan.chat?.serverTools).toEqual(["web_search"]);
    expect(managed.preview.body).not.toHaveProperty("tools");
    const independent = prepareModelChat(baseAccount, baseRoute, "demo", baseParams);
    const body = JSON.stringify({
      ...independent.preview.body,
      tools: [{ type: "function", function: { name: "lookup" } }],
    });
    const parsed = await readNativeChat(
      protocolRegistry.resolveNativeChat("openai-chat"),
      new Request("http://local/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      }),
      {},
    );
    expect(
      new TextDecoder().decode(
        prepareNativeChat(parsed, independent.plan, baseRoute).bytes,
      ),
    ).toBe(body);
    expect(() => prepareNativeChat(parsed, managed.plan, baseRoute)).toThrow("tools");
  });

  it("compiles once into an isolated preview and internal plan without placeholder auth headers", () => {
    const compiled = prepareModelChat(
      baseAccount,
      baseRoute,
      "demo",
      baseParams,
      undefined,
      {
        facts: { reasoningMode: "effort", effortLevels: ["low", "high"] },
      },
    );
    expect(compiled.preview.headers.authorization).toBe("<redacted>");
    expect(compiled.plan.ruleHeaders).toEqual({ "x-custom-rule": "keep" });
    expect(compiled.plan.ruleHeaders).not.toHaveProperty("Authorization");
    expect(compiled.plan.ruleHeaders).not.toHaveProperty("content-type");
    expect(compiled.plan.ruleHeaders).not.toHaveProperty("accept");

    // Mutating preview DTO does not affect the prepared internal plan.
    compiled.preview.consumedParameters.push("effort");
    compiled.preview.headers["x-custom-rule"] = "mutated";
    expect(compiled.plan.plan.consumedParameters).toEqual([]);
    expect(compiled.plan.ruleHeaders["x-custom-rule"]).toBe("keep");
  });

  it("reads bounded JSON, extracts family version header, and rejects foreign version headers", async () => {
    const chat = protocolRegistry.resolveNativeChat("anthropic-messages");
    const req = new Request(
      "http://local/api/v1/graph-agent/proxy/anthropic/v1/messages",
      {
        method: "POST",
        headers: {
          "content-type": "application/json; charset=utf-8",
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model: "demo",
          messages: [{ role: "user", content: "hi" }],
        }),
      },
    );
    const parsed = await readNativeChat(chat, req, {});
    expect(parsed.protocol).toBe("anthropic-messages");
    expect(parsed.version).toBe("2023-06-01");
    expect(parsed.model).toBe("demo");
    expect(parsed.stream).toBe(false);

    const openAi = protocolRegistry.resolveNativeChat("openai-chat");
    const foreign = new Request(
      "http://local/api/v1/graph-agent/proxy/openai/v1/chat/completions",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model: "demo",
          messages: [{ role: "user", content: "hi" }],
        }),
      },
    );
    await expect(readNativeChat(openAi, foreign, {})).rejects.toMatchObject({
      code: "validation",
      message: "协议版本与当前绑定不符",
    });

    const oversized = new Request(
      "http://local/api/v1/graph-agent/proxy/openai/v1/chat/completions",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "content-length": String(MAX_NATIVE_CHAT_BYTES + 1),
        },
        body: "{}",
      },
    );
    await expect(readNativeChat(openAi, oversized, {})).rejects.toMatchObject({
      code: "validation",
      message: "请求体超过大小限制",
    });
  });

  it("reuses exact bytes when unchanged, re-encodes once when restored, and rejects stale bindings", async () => {
    const compiled = prepareModelChat(
      baseAccount,
      baseRoute,
      "demo",
      baseParams,
      undefined,
      {
        facts: { reasoningMode: "effort", effortLevels: ["low", "high"] },
      },
    );
    const entry = protocolRegistry.resolveNativeChat("openai-chat");

    const rawUnchanged =
      '{ "model": "upstream/demo", "messages": [{"role":"user","content":"hi"}], "reasoning_effort": "high" }';
    const unchanged = await readNativeChat(
      entry,
      new Request("http://local/openai/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: rawUnchanged,
      }),
      {},
    );
    const dispatchUnchanged = prepareNativeChat(unchanged, compiled.plan, baseRoute);
    expect(dispatchUnchanged.bytes).toBe(unchanged.bytes);

    const aliasReq = await readNativeChat(
      entry,
      new Request("http://local/openai/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: "demo",
          messages: [{ role: "user", content: "hi" }],
        }),
      }),
      {},
    );
    const dispatchAlias = prepareNativeChat(aliasReq, compiled.plan, baseRoute);
    expect(dispatchAlias.bytes).not.toBe(aliasReq.bytes);
    expect(JSON.parse(new TextDecoder().decode(dispatchAlias.bytes))).toMatchObject({
      model: "upstream/demo",
      reasoning_effort: "high",
    });

    expect(() =>
      prepareNativeChat(unchanged, compiled.plan, {
        ...baseRoute,
        bindingRevision: "route-rev-2",
      }),
    ).toThrow(expect.objectContaining({ code: "stale-binding" }));
  });
});

describe("nativeAuthRecovery and RefreshCoordinator retryOn", () => {
  function setupCoordinator(
    refreshImpl: () => Promise<{ changed: boolean; envelope: CredentialEnvelope }>,
  ) {
    let currentToken = "token-1";
    const account: Account = {
      ...baseAccount,
      provider: "openai",
      offeringId: "codex",
      authMethod: "cli-import",
    };
    const envelope = (token: string): CredentialEnvelope => ({
      version: 1,
      accountId: account.id,
      provider: account.provider,
      authMethod: account.authMethod,
      expiresAt: null,
      secrets: { accessToken: token },
    });
    const registry = new ProviderRegistry([
      {
        descriptor: {
          provider: "openai",
          displayName: "OpenAI",
          capabilities: ["account"],
          offerings: [
            {
              id: "codex",
              provider: "openai",
              displayName: "Codex",
              authMethods: [{ method: "cli-import", interaction: "secret-form" }],
              plans: [],
            },
          ],
        },
        account: {
          providerId: "openai",
          supportedMethods: ["cli-import"],
          startAuth: async () => {
            throw new Error("unused");
          },
          canUseCurrentCredentials: () => true,
          refreshCredentials: async () => {
            const res = await refreshImpl();
            currentToken = res.envelope.secrets.accessToken!;
            return res;
          },
        },
      },
    ]);
    const storage = {
      accounts: { get: () => account, setCredentialState() {} },
    } as unknown as StoragePort;
    const vault = {
      load: async () => envelope(currentToken),
      loadCurrent: async () => envelope(currentToken),
      save: async () => {},
      saveAccount: async () => {},
      refresh: async (
        a: Account,
        fn: (
          env: CredentialEnvelope,
          current: Account,
        ) => Promise<{ changed: boolean; envelope: CredentialEnvelope }>,
        opts: { canUseCurrent?: (a: Account, e: CredentialEnvelope) => boolean },
      ) => {
        const cur = envelope(currentToken);
        if (opts.canUseCurrent?.(a, cur)) return { changed: false, envelope: cur };
        return fn(cur, a);
      },
    };
    return {
      account,
      coordinator: new RefreshCoordinator(storage, vault, registry),
    };
  }

  it("allows recovery only on unpublished, unaborted upstream 401", () => {
    expect(
      nativeAuthRecovery(new UpstreamStatus(401, null), {
        published: false,
        aborted: false,
      }),
    ).toBe(true);
    expect(
      nativeAuthRecovery(new UpstreamStatus(401, null), {
        published: true,
        aborted: false,
      }),
    ).toBe(false);
    expect(
      nativeAuthRecovery(new UpstreamStatus(401, null), {
        published: false,
        aborted: true,
      }),
    ).toBe(false);
    expect(
      nativeAuthRecovery(new UpstreamStatus(403, null), {
        published: false,
        aborted: false,
      }),
    ).toBe(false);
    expect(
      nativeAuthRecovery(new AppError("authentication", "local mismatch"), {
        published: false,
        aborted: false,
      }),
    ).toBe(false);
  });

  it("rotates once on upstream 401 and skips rotation on local auth error or invalid beforeRefresh", async () => {
    const refresh = vi.fn(async () => ({
      changed: true,
      envelope: {
        version: 1 as const,
        accountId: baseAccount.id,
        provider: "openai",
        authMethod: "cli-import" as const,
        expiresAt: null,
        secrets: { accessToken: "token-2" },
      },
    }));
    const { account, coordinator } = setupCoordinator(refresh);

    // 1. Upstream 401 -> rotates once, retries with new token.
    const seen: string[] = [];
    const result = await coordinator.withModelCredential(
      account,
      async env => {
        seen.push(env.secrets.accessToken!);
        if (seen.length === 1) throw new UpstreamStatus(401, null);
        return "ok";
      },
      undefined,
      {
        retryOn: error => nativeAuthRecovery(error, { published: false, aborted: false }),
      },
    );
    expect(result).toBe("ok");
    expect(seen).toEqual(["token-1", "token-2"]);
    expect(refresh).toHaveBeenCalledTimes(1);

    // 2. Local authentication error -> zero refresh, zero retry.
    refresh.mockClear();
    await expect(
      coordinator.withModelCredential(
        account,
        async () => {
          throw new AppError("authentication", "凭据与所选账号不匹配");
        },
        undefined,
        {
          retryOn: error =>
            nativeAuthRecovery(error, { published: false, aborted: false }),
        },
      ),
    ).rejects.toMatchObject({ code: "authentication" });
    expect(refresh).not.toHaveBeenCalled();

    // 3. Invalid beforeRefresh -> zero refresh, zero operation call.
    const op = vi.fn();
    await expect(
      coordinator.withModelCredential(
        account,
        op,
        () => {
          throw new AppError("validation", "bad body");
        },
        {
          retryOn: error =>
            nativeAuthRecovery(error, { published: false, aborted: false }),
        },
      ),
    ).rejects.toMatchObject({ code: "validation" });
    expect(refresh).not.toHaveBeenCalled();
    expect(op).not.toHaveBeenCalled();
  });
});
