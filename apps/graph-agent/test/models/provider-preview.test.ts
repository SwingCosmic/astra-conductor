import { describe, expect, it, vi } from "vitest";
import {
  type GraphModelSnapshot,
  type PublicConnection,
} from "@astra-conductor/contract/graph-agent";

import {
  fictionalSecret,
  temporaryDirectory,
  cipher,
  fixture,
  relay,
} from "../helpers/graph-server.js";

describe("provider request policy, preview and proxy boundaries", () => {
  const modelRoot = "/api/v1/graph-agent/models/";

  it("omits ruleHeaders from preview, decrypts zero credentials on local/built-in preview, and allows simplified rule/policy extensions", async () => {
    const protection = cipher();
    const decrypt = vi.spyOn(protection, "decrypt");
    const graph = await fixture(await temporaryDirectory(), protection);

    const created = await graph.command("/api/v1/graph-agent/custom-providers/create", {
      name: "Policy Relay",
      icon: null,
      operationId: "policy-relay",
      familyPolicies: {
        openai: {
          headers: {
            "x-cache-key": "cache-1",
            "http-referer": "https://app.example",
          },
        },
      },
      offerings: [
        {
          offeringId: "main",
          name: "Main",
          routes: [
            {
              protocol: "openai-chat",
              baseUrl: "https://policy-relay.invalid/v1",
              requestRule: {
                operation: "chat",
                aliases: { work: "upstream/work-v1" },
                headers: { "x-idempotency-key": "idem-route" },
                body: { metadata: { store_id: "store-42", include_meta: true } },
              },
            },
          ],
        },
      ],
    });
    const createdBody = await created.json();
    expect(created.status, JSON.stringify(createdBody.error)).toBe(200);
    const provider = createdBody.value;

    const conn: PublicConnection = (
      await (
        await graph.command("/api/v1/accounts/connections/create", {
          providerId: provider.providerId,
          offeringId: "main",
          operationId: "policy-account",
          displayName: "Policy Account",
          apiKey: fictionalSecret,
        })
      ).json()
    ).value;

    const initial = (await (await graph.app.request(modelRoot + "snapshot")).json())
      .value as GraphModelSnapshot;
    const selection = {
      providerId: provider.providerId,
      accountId: conn.accountId,
      protocol: "openai-chat" as const,
      modelId: "work",
    };
    const bindingRevision = conn.routes[0].bindingRevision;
    const registered = (
      await (
        await graph.command(modelRoot + "entries/edit", {
          selection,
          expectedBindingRevision: bindingRevision,
          expectedSettingsRevision: initial.settingsRevision,
          change: { operation: "upsert", displayName: "Work Model" },
        })
      ).json()
    ).value as GraphModelSnapshot;

    decrypt.mockClear();
    const previewRes = await graph.command(modelRoot + "request-preview", {
      selection,
      expectedBindingRevision: bindingRevision,
      expectedSettingsRevision: registered.settingsRevision,
      operation: "chat",
      parameters: { effort: null, contextWindow: null, maxOutputTokens: 256 },
    });
    const previewBody = await previewRes.json();
    expect(previewRes.status, JSON.stringify(previewBody.error)).toBe(200);
    expect(previewBody.value).not.toHaveProperty("ruleHeaders");
    expect(previewBody.value.upstreamModelId).toBe("upstream/work-v1");
    expect(previewBody.value.body.metadata).toEqual({
      store_id: "store-42",
      include_meta: true,
    });
    expect(previewBody.value.headers["x-idempotency-key"]).toBe("idem-route");
    expect(previewBody.value.headers["x-cache-key"]).toBe("cache-1");
    expect(previewBody.value.headers["http-referer"]).toBe("https://app.example");
    expect(decrypt).not.toHaveBeenCalled();

    const builtin: PublicConnection = (
      await (
        await graph.command("/api/v1/accounts/connections/create", {
          providerId: "deepseek",
          offeringId: "deepseek-api-key",
          operationId: "ds-preview-zero-decrypt",
          displayName: "DeepSeek Builtin",
          apiKey: fictionalSecret,
          routes: [],
        })
      ).json()
    ).value;
    const dsChat = builtin.routes.find(r => r.protocol === "openai-chat")!;
    const dsSelection = {
      providerId: "deepseek",
      accountId: builtin.accountId,
      protocol: "openai-chat" as const,
      modelId: "deepseek-chat",
    };
    const dsRegistered = (
      await (
        await graph.command(modelRoot + "entries/edit", {
          selection: dsSelection,
          expectedBindingRevision: dsChat.bindingRevision,
          expectedSettingsRevision: registered.settingsRevision,
          change: {
            operation: "upsert",
            displayName: "DeepSeek Chat",
            modelType: "text-llm",
          },
        })
      ).json()
    ).value as GraphModelSnapshot;

    decrypt.mockClear();
    const dsPreviewRes = await graph.command(modelRoot + "request-preview", {
      selection: dsSelection,
      expectedBindingRevision: dsChat.bindingRevision,
      expectedSettingsRevision: dsRegistered.settingsRevision,
      operation: "chat",
      parameters: {
        thinkingEnabled: true,
        effort: "high",
        contextWindow: null,
        maxOutputTokens: 512,
      },
    });
    const dsPreview = await dsPreviewRes.json();
    expect(dsPreviewRes.status, JSON.stringify(dsPreview.error)).toBe(200);
    expect(dsPreview.value).not.toHaveProperty("ruleHeaders");
    expect(decrypt).not.toHaveBeenCalled();
  });

  it("applies DeepSeek 3-protocol policy on official and custom URLs while isolating same-URL custom-* providers", async () => {
    const graph = await fixture(await temporaryDirectory(), cipher());
    const cmd = async (action: string, fields: Record<string, unknown>) => {
      const response = await graph.command(modelRoot + action, fields);
      const parsed = await response.json();
      expect(response.status, JSON.stringify(parsed.error)).toBe(200);
      return parsed.value;
    };

    const official: PublicConnection = (
      await (
        await graph.command("/api/v1/accounts/connections/create", {
          providerId: "deepseek",
          offeringId: "deepseek-api-key",
          operationId: "ds-official-3p",
          displayName: "DeepSeek Official",
          apiKey: fictionalSecret,
          routes: [],
        })
      ).json()
    ).value;
    expect(official.routes.map(r => r.protocol).sort()).toEqual([
      "anthropic-messages",
      "openai-chat",
      "openai-responses",
    ]);

    let snap = (await (await graph.app.request(modelRoot + "snapshot")).json())
      .value as GraphModelSnapshot;
    const registerAndPreview = async (
      conn: PublicConnection,
      protocol: "openai-chat" | "openai-responses" | "anthropic-messages",
      modelId: string,
      parameters: Record<string, unknown>,
      factsChanges: Record<string, unknown>[] = [],
    ) => {
      const route = conn.routes.find(r => r.protocol === protocol)!;
      const selection = {
        providerId: conn.providerId,
        accountId: conn.accountId,
        protocol,
        modelId,
      };
      snap = await cmd("entries/edit", {
        selection,
        expectedBindingRevision: route.bindingRevision,
        expectedSettingsRevision: snap.settingsRevision,
        change: { operation: "upsert", displayName: modelId, modelType: "text-llm" },
      });
      if (factsChanges.length) {
        snap = await cmd("draft/save", {
          selection,
          expectedBindingRevision: route.bindingRevision,
          expectedSettingsRevision: snap.settingsRevision,
          modelType: "text-llm",
          scope: "account",
          changes: factsChanges,
          priceChanges: [],
          parameterChanges: [],
        });
      }
      return cmd("request-preview", {
        selection,
        expectedBindingRevision: route.bindingRevision,
        expectedSettingsRevision: snap.settingsRevision,
        operation: "chat",
        parameters,
      });
    };

    const enabledParams = {
      thinkingEnabled: true,
      effort: "high",
      contextWindow: null,
      maxOutputTokens: 512,
    };
    const disabledParams = {
      thinkingEnabled: false,
      effort: "high",
      contextWindow: null,
      maxOutputTokens: 512,
    };

    // 1. openai-chat
    const chatOn = await registerAndPreview(
      official,
      "openai-chat",
      "deepseek-flash",
      enabledParams,
    );
    expect(chatOn.body).toMatchObject({
      model: "deepseek-flash",
      max_tokens: 512,
      reasoning_effort: "high",
      thinking: { type: "enabled" },
    });
    expect(chatOn.body).not.toHaveProperty("max_completion_tokens");
    const chatOff = await registerAndPreview(
      official,
      "openai-chat",
      "deepseek-flash",
      disabledParams,
    );
    expect(chatOff.body).toMatchObject({
      max_tokens: 512,
      thinking: { type: "disabled" },
    });
    expect(chatOff.body).not.toHaveProperty("reasoning_effort");
    const chatNone = await registerAndPreview(
      official,
      "openai-chat",
      "deepseek-plain",
      enabledParams,
      [{ field: "reasoningMode", operation: "set", value: "none" }],
    );
    expect(chatNone.body).not.toHaveProperty("thinking");
    expect(chatNone.body).not.toHaveProperty("reasoning_effort");

    // 2. openai-responses
    const respOn = await registerAndPreview(
      official,
      "openai-responses",
      "deepseek-flash",
      enabledParams,
    );
    expect(respOn.body).toMatchObject({
      model: "deepseek-flash",
      max_output_tokens: 512,
      reasoning: { effort: "high" },
    });
    expect(respOn.body.reasoning).not.toHaveProperty("summary");
    const respOff = await registerAndPreview(
      official,
      "openai-responses",
      "deepseek-flash",
      disabledParams,
    );
    expect(respOff.body).toMatchObject({
      max_output_tokens: 512,
      reasoning: { effort: "none" },
    });
    const respNone = await registerAndPreview(
      official,
      "openai-responses",
      "deepseek-plain",
      enabledParams,
      [{ field: "reasoningMode", operation: "set", value: "none" }],
    );
    expect(respNone.body).not.toHaveProperty("reasoning");

    // 3. anthropic-messages
    const anthOn = await registerAndPreview(
      official,
      "anthropic-messages",
      "deepseek-flash",
      enabledParams,
    );
    expect(anthOn.body).toMatchObject({
      model: "deepseek-flash",
      max_tokens: 512,
      output_config: { effort: "high" },
      thinking: { type: "enabled" },
    });
    expect(anthOn.body.thinking).not.toHaveProperty("display");
    const anthOff = await registerAndPreview(
      official,
      "anthropic-messages",
      "deepseek-flash",
      disabledParams,
    );
    expect(anthOff.body).toMatchObject({
      max_tokens: 512,
      thinking: { type: "disabled" },
    });
    expect(anthOff.body).not.toHaveProperty("output_config");
    const anthNone = await registerAndPreview(
      official,
      "anthropic-messages",
      "deepseek-plain",
      enabledParams,
      [{ field: "reasoningMode", operation: "set", value: "none" }],
    );
    expect(anthNone.body).not.toHaveProperty("thinking");
    expect(anthNone.body).not.toHaveProperty("output_config");

    // 4. Built-in deepseek with custom gateway URL still uses DeepSeek policy
    const customUrlDs: PublicConnection = (
      await (
        await graph.command("/api/v1/accounts/connections/create", {
          providerId: "deepseek",
          offeringId: "deepseek-api-key",
          operationId: "ds-custom-url",
          displayName: "DeepSeek Gateway",
          apiKey: fictionalSecret,
          routes: [{ protocol: "openai-chat", baseUrl: "https://ds-gateway.invalid/v1" }],
        })
      ).json()
    ).value;
    const customUrlPreview = await registerAndPreview(
      customUrlDs,
      "openai-chat",
      "deepseek-flash",
      enabledParams,
    );
    expect(customUrlPreview.baseUrl).toBe("https://ds-gateway.invalid/v1");
    expect(customUrlPreview.body).toMatchObject({
      max_tokens: 512,
      thinking: { type: "enabled" },
    });

    // 5. Same-URL custom-* generic provider pointing to https://api.deepseek.com is isolated
    const { connection: genericDs } = await relay(
      graph.command,
      "Generic Same URL",
      "https://api.deepseek.com",
      "generic-same-url-ds",
    );
    const genericPreview = await registerAndPreview(
      genericDs,
      "openai-chat",
      "deepseek-flash",
      enabledParams,
    );
    expect(genericPreview.body).not.toHaveProperty("thinking");
    expect(genericPreview.body.max_completion_tokens).toBe(512);
    const genericOff = await registerAndPreview(
      genericDs,
      "openai-chat",
      "deepseek-flash",
      disabledParams,
    );
    expect(genericOff.body).not.toHaveProperty("thinking");
  });
});
