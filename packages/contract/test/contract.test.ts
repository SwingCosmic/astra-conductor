import { describe, expect, it } from "vitest";
import {
  ContractValidationError,
  POLYQUOTA_SCHEMA_VERSION,
  parseAppearancePreference,
  parseRedeemResetCreditRequest,
  parseResetCreditRedemption,
  parseSettings,
  parseAdoptVaultRequest,
  parseCredentialExportRequest,
  parseStartAuthRequest,
  parseCommandContext,
  endpointProtocols,
  protocolFamilies,
  protocolFamilyDescriptors,
  resolveEndpointProtocol,
  modelEndpointDescriptor,
  modelEndpointDescriptors,
  parseFamilyPolicy,
  parseModelRouteInput,
  endpointRelativePath,
  isEndpointRelativePath,
  parseConnectionRequest,
  resolveProviderRouteSelection,
} from "../src/polyquota/index";
import {
  parseModelExtensionBody,
  parseModelRequestRule,
} from "../src/common/dto/model-request-rule";
import {
  COMMON_SCHEMA_VERSION,
  parseIconKey,
  parsePublicProviderDescriptor,
  parseStartupUpgradeStatus,
  providerOperations,
  startupUpgradeEventChannel,
  startupUpgradeOperations,
  type EndpointProtocol,
  type ModelType,
} from "../src/common/index";
import {
  graphModelOperations,
  nativeChatOperation,
  nativeChatPaths,
  geminiChatPath,
  isNativeChatPath,
} from "../src/graph-agent/index";

/**
 * 请求侧（renderer → main）校验用例。响应方向零运行期解析（2026-10 校验
 * 归属定稿）：原 parseSnapshot / parseProviderDescriptor / parsePublicUsage
 * 等收包解析与 matchPublicPlan / publicPlanDisplayName 匹配助手已随解析点
 * 上移退役，快照断言移至 apps 的应用服务测试。
 */

describe("PolyQuota contract request validation", () => {
  it("bounds opaque write contexts without accepting filesystem paths or control characters", () => {
    expect(
      parseCommandContext({ instanceId: "instance-1", contextId: "private:epoch-2" }),
    ).toEqual({ instanceId: "instance-1", contextId: "private:epoch-2" });
    for (const context of [
      {},
      { instanceId: "host", contextId: "C:/vault" },
      { instanceId: "host", contextId: "x".repeat(129) },
      { instanceId: "host\n", contextId: "private" },
    ]) {
      expect(() => parseCommandContext(context)).toThrow(ContractValidationError);
    }
  });
  it("keeps the schema version explicit so clients can compare it", () => {
    expect(POLYQUOTA_SCHEMA_VERSION).toBe(6);
  });

  it("accepts only explicit absolute shared directories and rejects extra export fields", () => {
    expect(parseCredentialExportRequest({ vaultDirectory: "C:/test/shared" })).toEqual({
      vaultDirectory: "C:/test/shared",
    });
    for (const request of [
      { vaultDirectory: "../relative" },
      { vaultDirectory: "C:/shared", accessToken: "forbidden" },
      { vaultDirectory: "" },
    ])
      expect(() => parseCredentialExportRequest(request)).toThrow(
        ContractValidationError,
      );
  });

  it("accepts an optional client id when adopting an existing shared directory", () => {
    expect(parseAdoptVaultRequest({ vaultDirectory: "C:/test/shared" })).toEqual({
      vaultDirectory: "C:/test/shared",
    });
    expect(
      parseAdoptVaultRequest({
        vaultDirectory: "C:/test/shared",
        clientId: "graph-agent-demo",
      }),
    ).toEqual({ vaultDirectory: "C:/test/shared", clientId: "graph-agent-demo" });
    for (const request of [
      { vaultDirectory: "C:/test/shared", clientId: "../other" },
      { vaultDirectory: "C:/test/shared", clientId: "" },
      { vaultDirectory: "C:/test/shared", extra: true },
      { vaultDirectory: "../relative", clientId: "graph-agent-demo" },
    ])
      expect(() => parseAdoptVaultRequest(request)).toThrow(ContractValidationError);
  });

  it("accepts shape-valid auth requests keyed by offering id", () => {
    expect(
      parseStartAuthRequest({ offeringId: "codex", method: "browser-oauth" }),
    ).toEqual({
      offeringId: "codex",
      method: "browser-oauth",
    });
    expect(
      parseStartAuthRequest({
        offeringId: "bigmodel-coding-plan",
        method: "api-key",
        apiKey: "secret",
      }),
    ).toEqual({
      offeringId: "bigmodel-coding-plan",
      method: "api-key",
      apiKey: "secret",
    });
    expect(
      parseStartAuthRequest({ offeringId: "grok-build", method: "device-code" }),
    ).toEqual({
      offeringId: "grok-build",
      method: "device-code",
    });
    expect(() =>
      parseStartAuthRequest({ offeringId: "Codex", method: "browser-oauth" }),
    ).toThrow(ContractValidationError);
    expect(() =>
      parseStartAuthRequest({ offeringId: "c".repeat(65), method: "browser-oauth" }),
    ).toThrow(ContractValidationError);
  });

  it("checks auth method ids structurally and leaves availability to the catalog", () => {
    // 认证方式是动态集合：契约只约束 slug 结构，是否可用由主进程交叉查目录。
    expect(parseStartAuthRequest({ offeringId: "codex", method: "magic-link" })).toEqual({
      offeringId: "codex",
      method: "magic-link",
    });
    expect(() =>
      parseStartAuthRequest({ offeringId: "codex", method: "Magic Link" }),
    ).toThrow(ContractValidationError);
    expect(() => parseStartAuthRequest({ offeringId: "codex", method: "" })).toThrow(
      ContractValidationError,
    );
  });

  it("rejects unknown request fields, blank keys, and invalid polling intervals", () => {
    expect(
      parseSettings({
        pollingEnabled: true,
        pollingIntervalMinutes: 15,
        taskbarProgressEnabled: false,
      }),
    ).toEqual({
      pollingEnabled: true,
      pollingIntervalMinutes: 15,
      taskbarProgressEnabled: false,
    });
    expect(parseSettings({ pollingEnabled: true, pollingIntervalMinutes: 15 })).toEqual({
      pollingEnabled: true,
      pollingIntervalMinutes: 15,
      taskbarProgressEnabled: true,
    });
    expect(() =>
      parseSettings({ pollingEnabled: true, pollingIntervalMinutes: 4 }),
    ).toThrow(ContractValidationError);
    expect(() =>
      parseStartAuthRequest({
        offeringId: "codex",
        method: "cli-import",
        token: "secret",
      }),
    ).toThrow(ContractValidationError);
    expect(() =>
      parseStartAuthRequest({ offeringId: "codex", method: "api-key", apiKey: "   " }),
    ).toThrow(ContractValidationError);
    expect(() =>
      parseStartAuthRequest({
        offeringId: "codex",
        method: "api-key",
        apiKey: "k".repeat(4097),
      }),
    ).toThrow(ContractValidationError);
    expect(
      parseStartAuthRequest({
        offeringId: "codex",
        method: "api-key",
        apiKey: "k".repeat(4096),
      }),
    ).toEqual({ offeringId: "codex", method: "api-key", apiKey: "k".repeat(4096) });
  });

  it("accepts shape-valid auth options and leaves key availability to the catalog", () => {
    // 授权选项是目录声明的动态字段：契约只约束 slug 键与布尔取值。
    expect(
      parseStartAuthRequest({
        offeringId: "kimi-code-cn",
        method: "device-code",
        options: { "cli-identity": true, nested: false },
      }),
    ).toEqual({
      offeringId: "kimi-code-cn",
      method: "device-code",
      options: { "cli-identity": true, nested: false },
    });
    expect(
      parseStartAuthRequest({
        offeringId: "kimi-code-cn",
        method: "device-code",
        options: {},
      }),
    ).toEqual({ offeringId: "kimi-code-cn", method: "device-code", options: {} });
    for (const options of [
      { "cli-identity": "yes" },
      { "cli-identity": 1 },
      { "Cli-Identity": true },
      { cli_identity: true },
      { "": true },
      ["cli-identity"],
      Object.fromEntries(
        Array.from({ length: 9 }, (_, index) => [`option-${index}`, true]),
      ),
    ])
      expect(() =>
        parseStartAuthRequest({
          offeringId: "kimi-code-cn",
          method: "device-code",
          options,
        }),
      ).toThrow(ContractValidationError);
  });

  it("accepts only bounded reset-credit redemptions", () => {
    expect(parseResetCreditRedemption({ kind: "aggregate" })).toEqual({
      kind: "aggregate",
    });
    expect(parseResetCreditRedemption({ kind: "aggregate", type: "five-hour" })).toEqual({
      kind: "aggregate",
      type: "five-hour",
    });
    expect(
      parseResetCreditRedemption({ kind: "aggregate", type: "t".repeat(64) }),
    ).toEqual({
      kind: "aggregate",
      type: "t".repeat(64),
    });
    expect(() => parseResetCreditRedemption({ kind: "aggregate", type: "   " })).toThrow(
      ContractValidationError,
    );
    expect(() =>
      parseResetCreditRedemption({ kind: "aggregate", type: "t".repeat(65) }),
    ).toThrow(ContractValidationError);
    expect(parseResetCreditRedemption({ kind: "item", itemId: "record-42" })).toEqual({
      kind: "item",
      itemId: "record-42",
    });
    expect(parseResetCreditRedemption({ kind: "item", itemId: "i".repeat(256) })).toEqual(
      {
        kind: "item",
        itemId: "i".repeat(256),
      },
    );
    expect(() => parseResetCreditRedemption({ kind: "item", itemId: "" })).toThrow(
      ContractValidationError,
    );
    expect(() =>
      parseResetCreditRedemption({ kind: "item", itemId: "i".repeat(257) }),
    ).toThrow(ContractValidationError);
    expect(() => parseResetCreditRedemption({ kind: "voucher" })).toThrow(
      ContractValidationError,
    );
    expect(() =>
      parseResetCreditRedemption({ kind: "item", itemId: "record-42", token: "secret" }),
    ).toThrow(ContractValidationError);
  });

  it("wraps reset-credit redemptions with a bounded account id", () => {
    expect(
      parseRedeemResetCreditRequest({
        accountId: "glm-1",
        redemption: { kind: "item", itemId: "record-42" },
      }),
    ).toEqual({ accountId: "glm-1", redemption: { kind: "item", itemId: "record-42" } });
    expect(
      parseRedeemResetCreditRequest({
        accountId: "glm-1",
        redemption: { kind: "aggregate" },
      }),
    ).toEqual({ accountId: "glm-1", redemption: { kind: "aggregate" } });
    expect(() =>
      parseRedeemResetCreditRequest({
        accountId: "../glm-1",
        redemption: { kind: "aggregate" },
      }),
    ).toThrow(ContractValidationError);
    expect(() =>
      parseRedeemResetCreditRequest({
        accountId: "glm-1",
        redemption: { kind: "voucher" },
      }),
    ).toThrow(ContractValidationError);
    expect(() =>
      parseRedeemResetCreditRequest({ accountId: "glm-1", selectionToken: "record-42" }),
    ).toThrow(ContractValidationError);
  });

  it("validates appearance preferences structurally without hardcoding built-in theme enums", () => {
    expect(
      parseAppearancePreference({
        mode: "system",
        lightTheme: "default-light",
        darkTheme: "default-dark",
      }),
    ).toEqual({
      mode: "system",
      lightTheme: "default-light",
      darkTheme: "default-dark",
    });
    // Future built-in theme IDs pass format validation without contract changes
    expect(
      parseAppearancePreference({
        mode: "dark",
        lightTheme: "catppuccin-latte",
        darkTheme: "one-dark-pro",
      }),
    ).toEqual({
      mode: "dark",
      lightTheme: "catppuccin-latte",
      darkTheme: "one-dark-pro",
    });
    for (const invalid of [
      null,
      {},
      { mode: "auto", lightTheme: "default-light", darkTheme: "default-dark" },
      { mode: "light", lightTheme: "DefaultLight", darkTheme: "default-dark" },
      { mode: "dark", lightTheme: "default-light", darkTheme: "dark_theme" },
      { mode: "light", lightTheme: "a".repeat(65), darkTheme: "default-dark" },
      {
        mode: "light",
        lightTheme: "default-light",
        darkTheme: "default-dark",
        token: "nope",
      },
    ]) {
      expect(() => parseAppearancePreference(invalid)).toThrow(ContractValidationError);
    }
  });
});

describe("Contract naming refactor and simplified request validation", () => {
  it("exports renamed protocol enums, family descriptors, and resolver helpers", () => {
    expect(endpointProtocols).toContain("openai-chat");
    expect(protocolFamilies).toEqual([
      "openai",
      "anthropic",
      "gemini",
      "grok-video",
      "cohere",
      "jev",
    ]);
    expect(protocolFamilyDescriptors.openai.family).toBe("openai");
    expect(protocolFamilyDescriptors["grok-video"].defaultProtocol).toBe(
      "grok-video-generations",
    );
    expect(resolveEndpointProtocol(null, "grok-video")).toBe("grok-video-generations");
    expect(resolveEndpointProtocol("openai-chat", "openai")).toBe("openai-chat");
    expect(() => resolveEndpointProtocol(null, "openai")).toThrow(
      ContractValidationError,
    );

    const chatDesc = modelEndpointDescriptor("openai-chat");
    expect(chatDesc.protocol).toBe("openai-chat");
    expect(chatDesc.protocolFamily).toBe("openai");
    expect(chatDesc.operation).toBe("chat");
    expect(chatDesc.ioProfile).toBe("text");

    expect(
      resolveProviderRouteSelection({
        providerId: "openai",
        accountId: "acc-1",
        modelId: "grok-video-1",
        protocolFamily: "grok-video",
      }),
    ).toEqual({
      providerId: "openai",
      accountId: "acc-1",
      modelId: "grok-video-1",
      protocol: "grok-video-generations",
    });
  });

  it("rejects top-level protocol reserved keys in requestRule.body while allowing nested extension keys", () => {
    expect(
      parseModelExtensionBody({
        metadata: {
          store_id: "store-42",
          include_meta: true,
          cache_key: "k-1",
          target_url: "https://example.test",
          thinking: { mode: "custom" },
        },
        extra_option: "ok",
      }),
    ).toEqual({
      metadata: {
        store_id: "store-42",
        include_meta: true,
        cache_key: "k-1",
        target_url: "https://example.test",
        thinking: { mode: "custom" },
      },
      extra_option: "ok",
    });

    for (const key of [
      "model",
      "thinking",
      "messages",
      "store",
      "reasoning_effort",
      "output_config",
    ]) {
      expect(() => parseModelExtensionBody({ [key]: "x" })).toThrow(
        ContractValidationError,
      );
    }

    // Prototype pollution keys are rejected at every depth
    expect(() =>
      parseModelExtensionBody(JSON.parse('{"nested":{"__proto__":{}}}')),
    ).toThrow(ContractValidationError);
    expect(() => parseModelExtensionBody({ nested: { constructor: "x" } })).toThrow(
      ContractValidationError,
    );
    expect(() => parseModelExtensionBody({ nested: { prototype: "x" } })).toThrow(
      ContractValidationError,
    );

    // Secret-like values remain rejected
    expect(() => parseModelExtensionBody({ note: "sk-abcdefgh1234" })).toThrow(
      ContractValidationError,
    );
  });

  it("allows pure static aliases without targets while requiring targets for modelTemplate and rejecting cycles", () => {
    const parseHeaders = (headers: unknown) =>
      parseFamilyPolicy({ headers }).headers ?? {};

    expect(
      parseModelRequestRule(
        {
          operation: "chat",
          aliases: { "fast-chat": "deepseek-chat" },
        },
        parseHeaders,
      ),
    ).toEqual({
      operation: "chat",
      aliases: { "fast-chat": "deepseek-chat" },
    });

    // Cycle in aliases without targets is still rejected
    expect(() =>
      parseModelRequestRule(
        {
          operation: "chat",
          aliases: { a: "b", b: "a" },
        },
        parseHeaders,
      ),
    ).toThrow(ContractValidationError);

    // Explicit targets list is still enforced against alias final targets when present
    expect(() =>
      parseModelRequestRule(
        {
          operation: "chat",
          aliases: { a: "b" },
          targets: ["c"],
        },
        parseHeaders,
      ),
    ).toThrow(ContractValidationError);

    // modelTemplate without targets is still rejected
    expect(() =>
      parseModelRequestRule(
        {
          operation: "chat",
          modelTemplate: "{model}-{effort}",
        },
        parseHeaders,
      ),
    ).toThrow(ContractValidationError);

    expect(
      parseModelRequestRule(
        {
          operation: "chat",
          modelTemplate: "{model}-{effort}",
          targets: ["gpt-5-high"],
        },
        parseHeaders,
      ),
    ).toEqual({
      operation: "chat",
      modelTemplate: "{model}-{effort}",
      targets: ["gpt-5-high"],
    });
  });

  it("validates familyPolicy headers via explicit blacklist and preserves query restrictions", () => {
    expect(
      parseFamilyPolicy({
        headers: {
          "X-Idempotency-Key": "idem-123",
          "X-Cache-Key": "cache-abc",
          "HTTP-Referer": "https://app.example",
          "Anthropic-Beta": "prompt-caching-2024-07-31",
          "X-Title": "GraphAgent",
          "Accept-Language": "en-US",
        },
        query: {
          region: "us",
          api_version: "2026-01",
        },
      }),
    ).toEqual({
      headers: {
        "accept-language": "en-US",
        "anthropic-beta": "prompt-caching-2024-07-31",
        "http-referer": "https://app.example",
        "x-cache-key": "cache-abc",
        "x-idempotency-key": "idem-123",
        "x-title": "GraphAgent",
      },
      query: {
        api_version: "2026-01",
        region: "us",
      },
    });

    for (const forbidden of [
      "authorization",
      "Authorization",
      "x-api-key",
      "x-goog-api-key",
      "proxy-authorization",
      "host",
      "cookie",
      "set-cookie",
      "content-length",
      "transfer-encoding",
      "connection",
      "keep-alive",
      "upgrade",
      "te",
      "trailer",
      "proxy-connection",
      "x-graphagent-call-id",
      "X-GraphAgent-Context-Id",
      "constructor",
      "prototype",
    ]) {
      expect(() => parseFamilyPolicy({ headers: { [forbidden]: "value" } })).toThrow(
        ContractValidationError,
      );
    }

    expect(() =>
      parseFamilyPolicy({ headers: { "x-custom": "Bearer sk-1234567890" } }),
    ).toThrow(ContractValidationError);
    expect(() => parseFamilyPolicy({ headers: { "x-custom": "bad\nvalue" } })).toThrow(
      ContractValidationError,
    );

    for (const reservedParam of [
      "limit",
      "after",
      "before",
      "before_id",
      "after_id",
      "client_version",
      "constructor",
    ]) {
      expect(() => parseFamilyPolicy({ query: { [reservedParam]: "1" } })).toThrow(
        ContractValidationError,
      );
    }
  });

  it("parses scoped and unscoped connection requests without provider-specific hardcoding", () => {
    // Scoped request with omitted or empty routes
    expect(
      parseConnectionRequest(
        {
          providerId: "acme",
          offeringId: "acme-api-key",
          displayName: "Acme",
          apiKey: "secret-key",
          operationId: "op-1",
        },
        "create",
      ),
    ).toEqual({
      providerId: "acme",
      offeringId: "acme-api-key",
      displayName: "Acme",
      apiKey: "secret-key",
      operationId: "op-1",
      routes: [],
    });

    // Scoped request with arbitrary valid routes (no DeepSeek-only exception needed)
    expect(
      parseConnectionRequest(
        {
          providerId: "acme",
          offeringId: "acme-api-key",
          displayName: "Acme Custom",
          apiKey: "secret-key",
          operationId: "op-2",
          routes: [
            { protocol: "openai-chat", baseUrl: "https://relay.acme.test/v1/" },
            { protocol: "openai-responses", baseUrl: "https://relay.acme.test/v1" },
            {
              protocol: "anthropic-messages",
              baseUrl: "https://relay.acme.test/anthropic/v1",
            },
          ],
        },
        "create",
      ),
    ).toEqual({
      providerId: "acme",
      offeringId: "acme-api-key",
      displayName: "Acme Custom",
      apiKey: "secret-key",
      operationId: "op-2",
      routes: [
        {
          protocol: "openai-chat",
          baseUrl: "https://relay.acme.test/v1",
          protocolVersion: null,
        },
        {
          protocol: "openai-responses",
          baseUrl: "https://relay.acme.test/v1",
          protocolVersion: null,
        },
        {
          protocol: "anthropic-messages",
          baseUrl: "https://relay.acme.test/anthropic/v1",
          protocolVersion: "2023-06-01",
        },
      ],
    });

    // Scoped request still enforces family root consistency
    expect(() =>
      parseConnectionRequest(
        {
          providerId: "acme",
          offeringId: "acme-api-key",
          displayName: "Acme Bad",
          apiKey: "secret-key",
          operationId: "op-3",
          routes: [
            { protocol: "openai-chat", baseUrl: "https://a.example/v1" },
            { protocol: "openai-responses", baseUrl: "https://b.example/v1" },
          ],
        },
        "create",
      ),
    ).toThrow(ContractValidationError);

    // Unscoped legacy compatible-api-key request still requires >= 1 route
    expect(() =>
      parseConnectionRequest(
        {
          displayName: "Legacy",
          apiKey: "secret-key",
          operationId: "op-4",
          routes: [],
        },
        "create",
      ),
    ).toThrow(ContractValidationError);

    expect(
      parseModelRouteInput({
        protocolFamily: "grok-video",
        baseUrl: "https://video.example/v1",
      }),
    ).toEqual({
      protocol: "grok-video-generations",
      baseUrl: "https://video.example/v1",
      protocolVersion: null,
    });
  });

  it("validates GraphAgent model and native chat operations with renamed fields", () => {
    const manual = graphModelOperations.editManualModel.parseInput({
      instanceId: "inst-1",
      contextId: "ctx-1",
      selection: {
        providerId: "deepseek",
        accountId: "acc-1",
        protocol: "openai-chat",
        modelId: "deepseek-chat",
      },
      expectedBindingRevision: "rev-1",
      expectedSettingsRevision: "set-1",
      change: {
        operation: "upsert",
        displayName: "DeepSeek Chat",
        modelType: "text-llm",
        modelOperation: "chat",
        ioProfile: "text",
      },
    });
    expect(manual.change).toEqual({
      operation: "upsert",
      displayName: "DeepSeek Chat",
      modelType: "text-llm",
      modelOperation: "chat",
      ioProfile: "text",
    });

    const draft = graphModelOperations.saveModelDraft.parseInput({
      instanceId: "inst-1",
      contextId: "ctx-1",
      selection: {
        providerId: "deepseek",
        accountId: "acc-1",
        protocol: "openai-chat",
        modelId: "deepseek-chat",
      },
      expectedBindingRevision: "rev-1",
      expectedSettingsRevision: "set-1",
      scope: "account",
      operation: "chat",
      ioProfile: "text",
      changes: [],
      priceChanges: [],
      parameterChanges: [],
    });
    expect(draft.operation).toBe("chat");
    expect(draft.ioProfile).toBe("text");

    const familyRefresh = graphModelOperations.refreshCatalog.parseInput({
      instanceId: "inst-1",
      contextId: "ctx-1",
      accountId: "acc-1",
      protocolFamily: "openai",
      expectedFamilyBindingRevision: "frev-1",
    });
    expect(familyRefresh).toEqual({
      instanceId: "inst-1",
      contextId: "ctx-1",
      accountId: "acc-1",
      protocolFamily: "openai",
      expectedFamilyBindingRevision: "frev-1",
    });

    for (const pathname of Object.values(nativeChatPaths)) {
      expect(
        isNativeChatPath(
          pathname.replace(":modelAction", "gemini-2.5-flash:generateContent"),
        ),
      ).toBe(true);
    }
    expect(isNativeChatPath("/custom/gateway/chat/completions")).toBe(true);
    expect(isNativeChatPath("/custom/v1/models")).toBe(false);
    expect(isNativeChatPath("/custom/v1/responses/metadata")).toBe(false);
    // Gemini 上游路径同样豁免普通请求超时：流式与非流式动作都要识别。
    expect(
      isNativeChatPath("/v1beta/models/gemini-2.5-flash:streamGenerateContent"),
    ).toBe(true);
    expect(isNativeChatPath("/v1beta/models/gemini-2.5-flash")).toBe(false);

    expect(
      nativeChatOperation.path({
        prepareId: "00000000-0000-4000-8000-000000000001",
        protocol: "anthropic-messages",
        body: { model: "claude-3" },
      }),
    ).toBe("/api/v1/graph-agent/proxy/anthropic/v1/messages");
    expect(nativeChatPaths["gemini-generate-content"]).toBe(
      "/api/v1/graph-agent/proxy/gemini/v1beta/models/:modelAction",
    );
    expect(geminiChatPath("gemini-2.5-flash", true)).toBe(
      "/api/v1/graph-agent/proxy/gemini/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse",
    );
    expect(geminiChatPath("tunedModels/x y", false)).toBe(
      "/api/v1/graph-agent/proxy/gemini/v1beta/models/tunedModels%2Fx%20y:generateContent",
    );
    const gemini = {
      prepareId: "00000000-0000-4000-8000-000000000001",
      protocol: "gemini-generate-content" as const,
      model: "gemini-2.5-flash",
      // Gemini 的请求体没有 stream 字段，流式只由路径动作表达。
      body: { contents: [{ role: "user", parts: [{ text: "hi" }] }] },
    };
    expect(nativeChatOperation.path({ ...gemini, stream: true })).toBe(
      geminiChatPath("gemini-2.5-flash", true),
    );
    expect(nativeChatOperation.headers({ ...gemini, stream: true })).toEqual({
      "X-GraphAgent-Prepare-Id": "00000000-0000-4000-8000-000000000001",
      "Content-Type": "application/json",
      Accept: "text/event-stream, application/json",
    });
    expect(nativeChatOperation.headers(gemini)["Accept"]).toBe("application/json");
    expect(() => nativeChatOperation.path({ ...gemini, model: undefined })).toThrow(
      "模型名",
    );
    expect(
      nativeChatOperation.headers({
        prepareId: "00000000-0000-4000-8000-000000000001",
        protocol: "anthropic-messages",
        body: { model: "claude-3", stream: true },
      }),
    ).toEqual({
      "X-GraphAgent-Prepare-Id": "00000000-0000-4000-8000-000000000001",
      "Content-Type": "application/json",
      Accept: "text/event-stream, application/json",
    });
  });

  it("declares the baseline model types supported by all 15 endpoints", () => {
    const baseline = [
      ["openai-chat", "text-llm"],
      ["openai-responses", "text-llm"],
      ["anthropic-messages", "text-llm"],
      ["gemini-generate-content", "text-llm"],
      ["openai-images-generations", "image"],
      ["openai-images-edits", "image"],
      ["gemini-tts", "tts"],
      ["gemini-interactions-tts", "tts"],
      ["openai-audio-speech", "tts"],
      ["openai-audio-transcriptions", "asr"],
      ["openai-embeddings", "embedding"],
      ["grok-video-generations", "video"],
      ["cohere-rerank", "rerank"],
      ["jev-decision", "decision"],
      // 批处理沿用已实现操作的支持范围；批处理条件仍由 hidden 等既有字段约束。
      ["openai-batch", "text-llm"],
    ] as const satisfies readonly (readonly [EndpointProtocol, ModelType])[];

    expect(modelEndpointDescriptors).toHaveLength(15);
    expect(modelEndpointDescriptors.map(item => item.protocol)).toEqual(
      endpointProtocols,
    );
    for (const [protocol, modelType] of baseline) {
      expect(modelEndpointDescriptor(protocol).supportedModelTypes, protocol).toEqual([
        modelType,
      ]);
    }
    // 旧单值 modelType 保留为兼容字段，与基线保持一致。
    for (const item of modelEndpointDescriptors) {
      expect(item.modelType, item.protocol).toBe(item.supportedModelTypes[0]);
    }
  });

  it("registers Jev Decision as the built-in endpoint for decision models", () => {
    expect(modelEndpointDescriptor("jev-decision")).toEqual({
      protocol: "jev-decision",
      protocolFamily: "jev",
      label: "Jev Decision",
      modelType: "decision",
      supportedModelTypes: ["decision"],
      operation: "decision",
      ioProfile: "decision",
      // 输入的 choice 表示调用方提供候选，输出的 choice 表示同一集合中的选择结果。
      requiredInputs: ["text", "choice"],
      // 请求体可以附带图片；具体模型是否支持由模型自己的输入模态决定。
      optionalInputs: ["image"],
      outputs: ["choice"],
      method: "POST",
      modelIdLocation: "body",
      bodyEncodings: ["json"],
      relativePath: "systemone",
      // 请求体与响应在各供应商处一致，只有资源名、鉴权和多模态支持不同。
      pathOverridable: true,
      authentication: "bearer",
      result: "choice",
      canDiscover: false,
      chatExecutable: false,
    });
    expect(
      modelEndpointDescriptors.filter(item => item.operation === "decision"),
    ).toEqual([expect.objectContaining({ protocol: "jev-decision" })]);
    expect(modelEndpointDescriptors.filter(item => item.pathOverridable)).toEqual([
      expect.objectContaining({ protocol: "jev-decision" }),
    ]);

    expect(protocolFamilyDescriptors.jev).toEqual({
      family: "jev",
      label: "Jev 决策协议族",
      nativeVersionPath: "/v1",
      supportsCatalog: false,
      defaultProtocol: "jev-decision",
    });
    // 专用单端点族：只给出协议族即可解析出唯一端点。
    expect(resolveEndpointProtocol(null, "jev")).toBe("jev-decision");
    expect(resolveEndpointProtocol("jev-decision", "jev")).toBe("jev-decision");
    expect(() => resolveEndpointProtocol("openai-chat", "jev")).toThrow(
      ContractValidationError,
    );
    expect(
      resolveProviderRouteSelection({
        providerId: "relay",
        accountId: "acc-1",
        modelId: "decision-1",
        protocolFamily: "jev",
      }),
    ).toEqual({
      providerId: "relay",
      accountId: "acc-1",
      modelId: "decision-1",
      protocol: "jev-decision",
    });
    expect(
      parseModelRouteInput({
        protocolFamily: "jev",
        baseUrl: "https://api.typesafe.ai/v1",
      }),
    ).toEqual({
      protocol: "jev-decision",
      baseUrl: "https://api.typesafe.ai/v1",
      protocolVersion: null,
    });
    // 与其他非聊天端点一致：不接受聊天请求规则。
    expect(() =>
      parseModelRouteInput({
        protocol: "jev-decision",
        baseUrl: "https://api.typesafe.ai/v1",
        requestRule: { operation: "chat" },
      }),
    ).toThrow(ContractValidationError);

    // 同一协议挂在别的资源名下：根地址含各自的版本前缀，路径后缀按连接覆盖。
    const relocated = parseModelRouteInput({
      protocolFamily: "jev",
      baseUrl: "https://decision.example/api/alpha",
      relativePath: "decisions",
    });
    expect(relocated).toEqual({
      protocol: "jev-decision",
      baseUrl: "https://decision.example/api/alpha",
      protocolVersion: null,
      relativePath: "decisions",
    });
    expect(endpointRelativePath(relocated)).toBe("decisions");
    expect(endpointRelativePath({ protocol: "jev-decision" })).toBe("systemone");
    // 与协议默认路径相同的覆盖值按省略处理，同一生效路径只有一种写法。
    expect(
      parseModelRouteInput({
        protocol: "jev-decision",
        baseUrl: "https://decision.example/v1",
        relativePath: "systemone",
      }),
    ).toEqual({
      protocol: "jev-decision",
      baseUrl: "https://decision.example/v1",
      protocolVersion: null,
    });
    expect(isEndpointRelativePath("a".repeat(128))).toBe(true);
    for (const relativePath of [
      "/decisions",
      "decisions/",
      "decisions//answer",
      "../decisions",
      "decisions/./answer",
      "decisions?debug=1",
      "decisions#answer",
      "decisions answer",
      "决策",
      "",
      "a".repeat(129),
      "sk-fixture00000000",
      "decisions/nap_fixture00000000",
    ]) {
      expect(isEndpointRelativePath(relativePath)).toBe(false);
      expect(() =>
        parseModelRouteInput({
          protocol: "jev-decision",
          baseUrl: "https://decision.example/v1",
          relativePath,
        }),
      ).toThrow(ContractValidationError);
    }
    // 其余端点的路径固定：不接受覆盖。
    expect(() =>
      parseModelRouteInput({
        protocol: "openai-chat",
        baseUrl: "https://relay.example/v1",
        relativePath: "responses",
      }),
    ).toThrow(ContractValidationError);
  });

  it("validates endpoint selection reads, cross-family saves and restoring the automatic set", () => {
    const target = {
      instanceId: "inst-1",
      contextId: "ctx-1",
      accountId: "acc-1",
      providerId: "relay",
      modelId: "vendor/model",
    };
    const choice = {
      endpoints: ["openai-chat", "anthropic-messages"] as EndpointProtocol[],
    };

    expect(
      graphModelOperations.readEndpointSelection.parseInput({
        ...target,
        scope: "account",
      }),
    ).toEqual({ ...target, scope: "account" });
    expect(
      graphModelOperations.saveEndpointSelection.parseInput({
        ...target,
        scope: "account",
        expectedSettingsRevision: "set-1",
        choice,
      }),
    ).toEqual({ ...target, scope: "account", expectedSettingsRevision: "set-1", choice });
    expect(
      graphModelOperations.saveEndpointSelection.parseInput({
        ...target,
        scope: "offering",
        expectedSettingsRevision: "set-1",
        choice: null,
      }),
    ).toEqual({
      ...target,
      scope: "offering",
      expectedSettingsRevision: "set-1",
      choice: null,
    });

    const save = (input: Record<string, unknown>) =>
      graphModelOperations.saveEndpointSelection.parseInput({
        ...target,
        scope: "account",
        expectedSettingsRevision: "set-1",
        ...input,
      });
    for (const input of [
      { choice: { endpoints: [] } },
      { choice: { endpoints: ["openai-chat", "openai-chat"] } },
      { choice: { endpoints: ["not-a-protocol"] } },
      { choice: { endpoints: ["openai-chat"], protocol: "openai-chat" } },
    ]) {
      expect(() => save(input)).toThrow(ContractValidationError);
    }

    // Also validates paginated listModels, readModelDetail, account refresh, and target on saveModelDraft
    expect(
      graphModelOperations.listModels.parseInput({
        providerId: "relay",
        offeringId: "main",
        accountId: "acc-1",
        scope: "account",
        status: "anomaly",
        page: 2,
        pageSize: 200,
      }),
    ).toEqual({
      providerId: "relay",
      offeringId: "main",
      accountId: "acc-1",
      scope: "account",
      status: "anomaly",
      page: 2,
      pageSize: 200,
    });
    expect(
      graphModelOperations.readModelDetail.parseInput({
        providerId: "relay",
        offeringId: "main",
        accountId: "acc-1",
        scope: "account",
        modelId: "vendor/model",
      }),
    ).toEqual({
      providerId: "relay",
      offeringId: "main",
      accountId: "acc-1",
      scope: "account",
      modelId: "vendor/model",
    });
    expect(
      graphModelOperations.refreshCatalog.parseInput({
        instanceId: "inst-1",
        contextId: "ctx-1",
        accountId: "acc-1",
        source: "site-catalog",
      }),
    ).toEqual({
      instanceId: "inst-1",
      contextId: "ctx-1",
      accountId: "acc-1",
      source: "site-catalog",
    });
  });

  it("validates PublicProviderDescriptor iconKey slugs and rejects illegal or overlong keys", () => {
    expect(parseIconKey("openai")).toBe("openai");
    expect(parseIconKey("api-key")).toBe("api-key");
    expect(parseIconKey("a".repeat(64))).toBe("a".repeat(64));

    const validProvider = {
      provider: "google",
      displayName: "Google",
      iconKey: "google",
      offerings: [
        {
          id: "gemini-api-key",
          provider: "google",
          displayName: "Gemini API",
          iconKey: "gemini",
          authMethods: [],
          plans: [],
        },
      ],
    };
    expect(parsePublicProviderDescriptor(validProvider)).toEqual(validProvider);
    expect(
      providerOperations.getSnapshot.parseOutput!({
        schemaVersion: COMMON_SCHEMA_VERSION,
        providers: [validProvider],
      }),
    ).toMatchObject({ providers: [validProvider] });

    for (const badKey of [
      "Google",
      "bad_key",
      "-leading",
      "has space",
      "",
      "a".repeat(65),
    ]) {
      expect(() => parseIconKey(badKey)).toThrow(ContractValidationError);
      expect(() =>
        parsePublicProviderDescriptor({ ...validProvider, iconKey: badKey }),
      ).toThrow(ContractValidationError);
      expect(() =>
        providerOperations.getSnapshot.parseOutput!({
          schemaVersion: COMMON_SCHEMA_VERSION,
          providers: [{ ...validProvider, iconKey: badKey }],
        }),
      ).toThrow(ContractValidationError);
    }
  });

  it("defines and validates startup upgrade routes, status DTOs, and SSE channel", () => {
    expect(startupUpgradeOperations.getStatus.method).toBe("GET");
    expect(startupUpgradeOperations.getStatus.path(undefined)).toBe(
      "/api/v1/startup/upgrade",
    );
    expect(startupUpgradeOperations.retry.method).toBe("POST");
    expect(startupUpgradeOperations.retry.path(undefined)).toBe(
      "/api/v1/startup/upgrade/retry",
    );
    expect(startupUpgradeOperations.exit.method).toBe("POST");
    expect(startupUpgradeOperations.exit.path(undefined)).toBe("/api/v1/startup/exit");

    const initializingStatus = {
      phase: "initializing" as const,
      targetBusinessVersion: 2,
      targetCredentialVersion: 2,
      total: 0,
      completed: 0,
      percent: 0,
      currentLabel: "",
    };
    expect(parseStartupUpgradeStatus(initializingStatus)).toEqual(initializingStatus);
    expect(startupUpgradeEventChannel.accepts(initializingStatus)).toBe(true);

    const initFailedStatus = {
      phase: "failed" as const,
      targetBusinessVersion: 2,
      targetCredentialVersion: 2,
      total: 0,
      completed: 0,
      percent: 0,
      currentLabel: "初始化失败",
      error: {
        code: "startup-init-failed" as const,
        message: "后台初始化异常",
        retryable: true,
      },
    };
    expect(parseStartupUpgradeStatus(initFailedStatus)).toEqual(initFailedStatus);

    const blockedStatus = {
      phase: "blocked" as const,
      targetBusinessVersion: 2,
      targetCredentialVersion: 2,
      total: 5,
      completed: 0,
      percent: 0,
      currentLabel: "共享凭据库不可写",
      error: {
        code: "broker-not-writable",
        message: "共享 Broker 未就绪或缺少写权限",
        retryable: true,
        canSwitchToPrivate: true,
      },
    };
    expect(parseStartupUpgradeStatus(blockedStatus)).toEqual(blockedStatus);
    expect(startupUpgradeOperations.getStatus.parseOutput!(blockedStatus)).toEqual(
      blockedStatus,
    );
    expect(startupUpgradeEventChannel.type).toBe("startup-upgrade");
    expect(startupUpgradeEventChannel.accepts(blockedStatus)).toBe(true);
    expect(startupUpgradeEventChannel.accepts({ phase: "unknown" })).toBe(false);
    expect(startupUpgradeEventChannel.parse(blockedStatus, false)).toEqual(blockedStatus);

    expect(() =>
      parseStartupUpgradeStatus({ ...blockedStatus, completed: 6, total: 5 }),
    ).toThrow(ContractValidationError);
    expect(() => parseStartupUpgradeStatus({ ...blockedStatus, percent: 101 })).toThrow(
      ContractValidationError,
    );
  });
});
