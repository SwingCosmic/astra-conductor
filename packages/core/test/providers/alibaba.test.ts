import { describe, expect, it, vi } from "vitest";
import {
  alibabaDescriptor,
  aliyunRegionsConfig,
  aliyunApiKeyModelPolicy,
  aliyunApiKeyRouteConfig,
  aliyunCodingPlanModelPolicy,
  aliyunCodingPlanRouteConfig,
  aliyunTokenPlanModelPolicy,
  aliyunTokenPlanRouteConfig,
  buildAliyunRouteConfig,
  compileModelRequestPlan,
  createAliyunModelPolicies,
  decodeSharedCredential,
  discoverAccountCatalog,
  discoverRouteModels,
  encodeSharedCredential,
  findOffering,
  modelAuthorization,
  parseAliyunRegionsConfig,
  createAlibabaProvider,
  ProviderRegistry,
  recordFormat,
  resolveAliyunRouteMatch,
  resolveCatalogDiscoveryMode,
  resolveModelRoutes,
  subscriptionClaims,
  toPublicProviderDescriptor,
  validateNativeBody,
  validateOfferingRouteConfig,
  CatalogReaderPool,
  CoreServices,
  CredentialVault,
  MemoryStorage,
  type Account,
  type CredentialEnvelope,
  type HttpPort,
} from "../../src/internal.js";
import type { ModelRoute, OfferingRouteConfig } from "@astra-conductor/contract/common";
import { protocolRegistry } from "../../src/protocols/registry.js";
import { httpServices } from "../service-helpers.js";

function cloneRegions(): Record<string, unknown> {
  return JSON.parse(JSON.stringify(aliyunRegionsConfig)) as Record<string, unknown>;
}

function makeAccount(
  offeringId: "aliyun-api-key" | "aliyun-token-plan" | "aliyun-coding-plan",
  id = `acc-${offeringId}`,
): Account {
  const now = "2026-12-21T00:00:00.000Z";
  return {
    id,
    provider: "alibaba",
    offeringId,
    authMethod: "api-key",
    stableIdentity: id,
    displayName: offeringId,
    maskedIdentifier: "sk-***test",
    enabled: true,
    credentialState: "available",
    publicMetadata: {
      credentialBindingRevision: "default-rev-1",
      supportsUsage: false,
      supportsInference: true,
    },
    createdAt: now,
    updatedAt: now,
  };
}

function makeEnvelope(
  account: Account,
  apiKey = "sk-test-secret-value-12345",
): CredentialEnvelope {
  return {
    version: 1,
    accountId: account.id,
    provider: account.provider,
    authMethod: "api-key",
    expiresAt: null,
    secrets: { apiKey },
    credentialBindingRevision: "default-rev-1",
  };
}

function qianwenPage(list: unknown[], pageNo = 1, total = list.length) {
  return Response.json({
    code: "200",
    successResponse: true,
    data: {
      success: true,
      DataV2: {
        ret: ["SUCCESS::"],
        data: {
          code: "200",
          success: true,
          data: { list, pageNo, pageSize: 100, total },
        },
      },
    },
  });
}

describe("Alibaba / Qwen regions.json validator and dynamic projection", () => {
  it("validates bundled regions.json and matches descriptor offeringIds", () => {
    const offeringIds = Object.keys(aliyunRegionsConfig.offerings);
    expect(offeringIds).toEqual([
      "aliyun-api-key",
      "aliyun-token-plan",
      "aliyun-coding-plan",
    ]);
    for (const id of offeringIds) {
      expect(id.startsWith("aliyun-")).toBe(true);
      expect(findOffering(id)?.provider).toBe("alibaba");
    }
    expect(aliyunRegionsConfig.offerings["aliyun-api-key"]?.defaultAddress).toBe(
      "qianwen",
    );
    expect(aliyunRegionsConfig.offerings["aliyun-token-plan"]?.defaultAddress).toBe(
      "qianwen",
    );
    expect(aliyunRegionsConfig.offerings["aliyun-coding-plan"]?.defaultAddress).toBe(
      "bailian",
    );
  });

  it("rejects duplicate combinations, invalid defaults, unknown capabilities, illegal hosts, missing refs, and conflicting address declarations", () => {
    // 1. Duplicate (address, region) combination
    const dup = cloneRegions();
    const apiRoutes = (dup.offerings as Record<string, { routes: unknown[] }>)[
      "aliyun-api-key"
    ]!.routes;
    apiRoutes.push({ ...(apiRoutes[0] as Record<string, unknown>) });
    expect(() => parseAliyunRegionsConfig(dup)).toThrow(/duplicate/i);

    // 2. Invalid default region
    const badDefault = cloneRegions();
    (badDefault.offerings as Record<string, { defaultRegion: string }>)[
      "aliyun-api-key"
    ]!.defaultRegion = "mars-1";
    expect(() => parseAliyunRegionsConfig(badDefault)).toThrow(/defaultRegion/);

    // 3. Unknown protocol
    const badProto = cloneRegions();
    (badProto.profiles as Record<string, { protocols: string[] }>).api!.protocols = [
      "unknown-proto",
    ];
    expect(() => parseAliyunRegionsConfig(badProto)).toThrow(/protocol/);

    // 4. Unknown discovery
    const badDiscovery = cloneRegions();
    (badDiscovery.profiles as Record<string, { discovery: string }>).api!.discovery =
      "magic";
    expect(() => parseAliyunRegionsConfig(badDiscovery)).toThrow(/discovery/);

    // 5. Incompatible openai-models discovery without OpenAI protocol
    const incompat = cloneRegions();
    (incompat.profiles as Record<string, { protocols: string[] }>).api!.protocols = [
      "anthropic-messages",
    ];
    expect(() => parseAliyunRegionsConfig(incompat)).toThrow(/requires an OpenAI/);

    // 6. Illegal hosts (non-official domain, scheme, port, path, placeholder)
    for (const illegalHost of [
      "evil.example.com",
      "https://dashscope.aliyuncs.com",
      "dashscope.aliyuncs.com:443",
      "dashscope.aliyuncs.com/v1",
      "{workspace}.cn-beijing.maas.aliyuncs.com",
      "aliyuncs.com",
    ]) {
      const badHost = cloneRegions();
      (badHost.offerings as Record<string, { routes: Record<string, unknown>[] }>)[
        "aliyun-coding-plan"
      ]!.routes[0]!.defaultHost = illegalHost;
      expect(() => parseAliyunRegionsConfig(badHost), illegalHost).toThrow(/host/i);
    }

    // 7. Missing reference (profile)
    const missingRef = cloneRegions();
    (missingRef.offerings as Record<string, { routes: Record<string, unknown>[] }>)[
      "aliyun-coding-plan"
    ]!.routes[0]!.profile = "nonexistent";
    expect(() => parseAliyunRegionsConfig(missingRef)).toThrow(/unknown profile/);

    // 8. Conflicting hint/disabled declarations for the same address in an offering
    const conflictHint = cloneRegions();
    const routes = (
      conflictHint.offerings as Record<string, { routes: Record<string, unknown>[] }>
    )["aliyun-api-key"]!.routes;
    const firstQianwen = routes.find(r => r.address === "qianwen")!;
    firstQianwen.hint = "仅此行声明冲突";
    expect(() => parseAliyunRegionsConfig(conflictHint)).toThrow(/conflicting/i);

    // 9. Disabled default region rejected
    const disabledDefault = cloneRegions();
    (disabledDefault.regions as Record<string, unknown>[])[0]!.disabled = true;
    expect(() => parseAliyunRegionsConfig(disabledDefault)).toThrow(/cannot be disabled/);
  });

  it("propagates dynamic JSON mutations (add region, disable Responses on one address, remove region, disable option) without changing production code", () => {
    const mutated = cloneRegions() as unknown as {
      schemaVersion: 1;
      addresses: Record<string, string>;
      profiles: Record<string, { protocols: string[]; discovery: string }>;
      regions: Array<{ id: string; label: string; hint?: string; disabled?: boolean }>;
      offerings: Record<
        string,
        {
          defaultRegion: string;
          defaultAddress: string;
          routes: Array<Record<string, unknown>>;
        }
      >;
    };

    // Add a new region ap-south-1
    mutated.regions.push({
      id: "ap-south-1",
      label: "印度（孟买）",
      hint: "测试新增地域",
    });
    // Add a profile without Responses
    mutated.profiles["api-no-responses"] = {
      protocols: ["openai-chat", "anthropic-messages"],
      discovery: "openai-models",
    };
    // Statically disable eu-central-1
    mutated.regions.find(r => r.id === "eu-central-1")!.disabled = true;
    // Remove us-east-1 completely
    mutated.regions = mutated.regions.filter(r => r.id !== "us-east-1");
    mutated.offerings["aliyun-api-key"]!.routes = mutated.offerings[
      "aliyun-api-key"
    ]!.routes.filter(r => r.region !== "us-east-1");
    // Disable Responses only on qianwen:cn-beijing
    const qianwenBeijing = mutated.offerings["aliyun-api-key"]!.routes.find(
      r => r.address === "qianwen" && r.region === "cn-beijing",
    )!;
    qianwenBeijing.profile = "api-no-responses";
    // Add route for new region ap-south-1
    mutated.offerings["aliyun-api-key"]!.routes.push({
      region: "ap-south-1",
      address: "qianwen",
      profile: "api",
      hint: qianwenBeijing.hint,
      defaultHost: "ap-south-1.maas.qianwenaiapi.com",
    });

    const parsed = parseAliyunRegionsConfig(mutated);
    const routeConfig = buildAliyunRouteConfig(parsed, "aliyun-api-key", "editable");
    const policies = createAliyunModelPolicies(parsed);

    // New region projected with hint
    const mumbai = routeConfig.routePresets?.find(p => p.key === "qianwen:ap-south-1");
    expect(mumbai).toBeDefined();
    expect(mumbai?.regionHint).toBe("测试新增地域");
    expect(mumbai?.routes.map(r => r.protocol)).toEqual([
      "openai-chat",
      "openai-responses",
      "anthropic-messages",
    ]);

    // qianwen:cn-beijing no longer includes openai-responses, while bailian:cn-beijing still does
    const qb = routeConfig.routePresets?.find(p => p.key === "qianwen:cn-beijing");
    const bb = routeConfig.routePresets?.find(p => p.key === "bailian:cn-beijing");
    expect(qb?.routes.map(r => r.protocol)).toEqual([
      "openai-chat",
      "anthropic-messages",
    ]);
    expect(bb?.routes.map(r => r.protocol)).toEqual([
      "openai-chat",
      "openai-responses",
      "anthropic-messages",
    ]);

    // Disabled region is projected as disabled and rejected on save/execution
    const disabledFrankfurt = routeConfig.routePresets?.find(
      p => p.key === "qianwen:eu-central-1",
    );
    expect(disabledFrankfurt?.disabled).toBe(true);
    expect(() =>
      policies.aliyunApiKeyModelPolicy.validateConnectionRoutes?.({
        mode: "create",
        apiKeyChanged: true,
        routes: [
          {
            protocol: "openai-chat",
            baseUrl: "https://eu-central-1.maas.qianwenaiapi.com/compatible-mode/v1",
          },
        ],
      }),
    ).toThrow(/停用/);

    // Removed region (us-east-1) is rejected on execution and NOT silently redirected to Beijing
    expect(() =>
      policies.aliyunApiKeyModelPolicy.validateActiveRoute?.({
        protocol: "openai-chat",
        baseUrl: "https://us-east-1.maas.qianwenaiapi.com/compatible-mode/v1",
        protocolVersion: null,
        bindingRevision: "old-rev",
      }),
    ).toThrow(/不匹配/);

    // Responses rejected on qianwen:cn-beijing, still allowed on bailian:cn-beijing
    expect(() =>
      policies.aliyunApiKeyModelPolicy.validateActiveRoute?.({
        protocol: "openai-responses",
        baseUrl: "https://cn-beijing.maas.qianwenaiapi.com/compatible-mode/v1",
        protocolVersion: null,
        bindingRevision: "rev",
      }),
    ).toThrow(/不支持协议 openai-responses/);
    expect(() =>
      policies.aliyunApiKeyModelPolicy.validateActiveRoute?.({
        protocol: "openai-responses",
        baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
        protocolVersion: null,
        bindingRevision: "rev",
      }),
    ).not.toThrow();
  });

  it("projects the region hint only for Qianwen pay-as-you-go addresses", () => {
    const pub = toPublicProviderDescriptor(alibabaDescriptor);
    const serialized = JSON.stringify(pub);
    expect(serialized).not.toContain("ws-");
    const tokenOffering = pub.offerings.find(o => o.id === "aliyun-token-plan");
    expect(tokenOffering?.routeConfig?.mode).toBe("preset-only");
    expect(tokenOffering?.routeConfig?.allowKeyReuseAcrossPresets).toBe(true);
    for (const offering of pub.offerings) {
      for (const preset of offering.routeConfig?.routePresets ?? []) {
        const hint =
          offering.id === "aliyun-api-key" && preset.group === "qianwen"
            ? "可用的地域更广"
            : undefined;
        expect(preset.hint).toBe(hint);
        expect(preset.groupHint).toBe(hint);
      }
    }
  });

  it("validates OfferingRouteConfig preset-only and allowKeyReuseAcrossPresets constraints", () => {
    expect(() =>
      validateOfferingRouteConfig("test-offering", {
        ...aliyunApiKeyRouteConfig,
        allowKeyReuseAcrossPresets: true,
      }),
    ).toThrow(/preset-only/);

    const badPreset: OfferingRouteConfig = {
      mode: "preset-only",
      allowedProtocols: ["openai-chat"],
      defaults: [{ protocol: "openai-chat", baseUrl: "https://example.com/v1" }],
      routePresets: [
        {
          key: "dup",
          label: "A",
          group: "a",
          groupLabel: "A",
          region: "r1",
          regionLabel: "R1",
          defaultHost: "a.example.com",
          routes: [{ protocol: "openai-chat", basePath: "/v1" }],
        },
        {
          key: "dup",
          label: "B",
          group: "b",
          groupLabel: "B",
          region: "r1",
          regionLabel: "R1",
          defaultHost: "b.example.com",
          routes: [{ protocol: "openai-chat", basePath: "/v1" }],
        },
      ],
    };
    expect(() => validateOfferingRouteConfig("test-dup", badPreset)).toThrow(
      /duplicate/i,
    );
  });
});

describe("Alibaba route matching, workspace hosts, and key rotation rules", () => {
  it("validates all 12 pay-as-you-go platform/region routes dynamically from regions.json", () => {
    const offering = aliyunRegionsConfig.offerings["aliyun-api-key"]!;
    expect(offering.routes).toHaveLength(12);

    for (const row of offering.routes) {
      const profile = aliyunRegionsConfig.profiles[row.profile]!;
      const hostsToCheck: string[] = [];
      if (row.defaultHost) hostsToCheck.push(row.defaultHost);
      if (row.workspaceHostSuffix) hostsToCheck.push(`ws01.${row.workspaceHostSuffix}`);

      for (const host of hostsToCheck) {
        const routes = profile.protocols.map(protocol => ({
          protocol,
          baseUrl: `https://${host}${protocol === "anthropic-messages" ? "/apps/anthropic/v1" : "/compatible-mode/v1"}`,
          protocolVersion: protocol === "anthropic-messages" ? "2023-06-01" : null,
        }));
        const resolved = resolveAliyunRouteMatch(
          aliyunRegionsConfig,
          "aliyun-api-key",
          routes,
        );
        expect(resolved.route.region).toBe(row.region);
        expect(resolved.route.address).toBe(row.address);
        expect(resolved.host).toBe(host);
      }
    }
  });

  it("rejects fake suffixes, mixed platforms/regions/workspaces, and pay-as-you-go switch without key rotation", () => {
    // Fake suffix for Frankfurt/Tokyo
    expect(() =>
      resolveAliyunRouteMatch(aliyunRegionsConfig, "aliyun-api-key", [
        {
          protocol: "openai-chat",
          baseUrl:
            "https://ws01.eu-central-1.maas.aliyuncs.com.evil.com/compatible-mode/v1",
        },
      ]),
    ).toThrow(/不匹配/);

    // Multi-label workspace prefix rejected
    expect(() =>
      resolveAliyunRouteMatch(aliyunRegionsConfig, "aliyun-api-key", [
        {
          protocol: "openai-chat",
          baseUrl: "https://a.b.ap-northeast-1.maas.aliyuncs.com/compatible-mode/v1",
        },
      ]),
    ).toThrow(/不匹配/);

    // Cross-platform mixing across OpenAI and Anthropic rejected
    expect(() =>
      resolveAliyunRouteMatch(aliyunRegionsConfig, "aliyun-api-key", [
        {
          protocol: "openai-chat",
          baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
        },
        {
          protocol: "anthropic-messages",
          baseUrl: "https://cn-beijing.maas.qianwenaiapi.com/apps/anthropic/v1",
          protocolVersion: "2023-06-01",
        },
      ]),
    ).toThrow(/同一平台、地域与业务空间主机/);

    // Switching region on pay-as-you-go without rotating API Key rejected
    const prevBeijing: ModelRoute[] = [
      {
        protocol: "openai-chat",
        baseUrl: "https://cn-beijing.maas.qianwenaiapi.com/compatible-mode/v1",
        protocolVersion: null,
        bindingRevision: "rev-1",
      },
    ];
    expect(() =>
      aliyunApiKeyModelPolicy.validateConnectionRoutes?.({
        mode: "edit",
        apiKeyChanged: false,
        previousRoutes: prevBeijing,
        routes: [
          {
            protocol: "openai-chat",
            baseUrl: "https://ap-northeast-1.maas.qianwenaiapi.com/compatible-mode/v1",
          },
        ],
      }),
    ).toThrow(/重新填写目标地域的 API Key/);

    // Providing new API Key succeeds
    expect(() =>
      aliyunApiKeyModelPolicy.validateConnectionRoutes?.({
        mode: "edit",
        apiKeyChanged: true,
        previousRoutes: prevBeijing,
        routes: [
          {
            protocol: "openai-chat",
            baseUrl: "https://ap-northeast-1.maas.qianwenaiapi.com/compatible-mode/v1",
          },
        ],
      }),
    ).not.toThrow();
  });

  it("allows Token Plan bidirectional switch without key rotation while rejecting custom hosts", () => {
    const qianwenRoutes: ModelRoute[] = [
      {
        protocol: "openai-chat",
        baseUrl: "https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1",
        protocolVersion: null,
        bindingRevision: "rev-q",
      },
      {
        protocol: "anthropic-messages",
        baseUrl: "https://token-plan.maas.qianwenaiapi.com/apps/anthropic/v1",
        protocolVersion: "2023-06-01",
        bindingRevision: "rev-qa",
      },
    ];
    const bailianRoutes = [
      {
        protocol: "openai-chat" as const,
        baseUrl: "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1",
      },
      {
        protocol: "anthropic-messages" as const,
        baseUrl: "https://token-plan.cn-beijing.maas.aliyuncs.com/apps/anthropic/v1",
        protocolVersion: "2023-06-01",
      },
    ];

    // Qianwen -> Bailian without changing key
    expect(() =>
      aliyunTokenPlanModelPolicy.validateConnectionRoutes?.({
        mode: "edit",
        apiKeyChanged: false,
        previousRoutes: qianwenRoutes,
        routes: bailianRoutes,
      }),
    ).not.toThrow();

    // Forged / pay-as-you-go host rejected
    expect(() =>
      aliyunTokenPlanModelPolicy.validateConnectionRoutes?.({
        mode: "create",
        apiKeyChanged: true,
        routes: [
          {
            protocol: "openai-chat",
            baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
          },
        ],
      }),
    ).toThrow(/不匹配/);
  });
});

describe("Alibaba auth headers, protocol matrix, thinking params, and catalog discovery", () => {
  it("converts Anthropic Messages auth to Bearer and preserves anthropic-version", () => {
    const account = makeAccount("aliyun-api-key");
    const envelope = makeEnvelope(account, "sk-secret-key-999");
    const routes = resolveModelRoutes(
      account,
      envelope,
      undefined,
      aliyunApiKeyModelPolicy,
    );
    const route = routes.find(r => r.protocol === "anthropic-messages")!;
    const headers = modelAuthorization(
      account,
      envelope,
      route,
      "qwen4-max",
      "chat",
      undefined,
      aliyunApiKeyModelPolicy,
    );
    expect(headers.Authorization).toBe("Bearer sk-secret-key-999");
    expect(headers["x-api-key"]).toBeUndefined();
    expect(headers["anthropic-version"]).toBe("2023-06-01");
  });

  it("enforces the 8 product-level protocol combinations and blocks Coding Plan Responses before outbound", () => {
    const offerings = [
      {
        id: "aliyun-api-key" as const,
        policy: aliyunApiKeyModelPolicy,
        routeConfig: aliyunApiKeyRouteConfig,
        modelId: "qwen4-max",
      },
      {
        id: "aliyun-token-plan" as const,
        policy: aliyunTokenPlanModelPolicy,
        routeConfig: aliyunTokenPlanRouteConfig,
        modelId: "qwen4-max",
      },
      {
        id: "aliyun-coding-plan" as const,
        policy: aliyunCodingPlanModelPolicy,
        routeConfig: aliyunCodingPlanRouteConfig,
        modelId: "qwen3.7-plus",
      },
    ];

    let supportedCount = 0;
    for (const item of offerings) {
      for (const route of item.routeConfig.defaults) {
        supportedCount++;
        const plan = compileModelRequestPlan({
          providerId: "alibaba",
          offeringId: item.id,
          localModelId: item.modelId,
          route: {
            protocol: route.protocol,
            baseUrl: route.baseUrl,
            protocolVersion: route.protocolVersion ?? null,
            bindingRevision: "rev",
          },
          parameters: {
            thinkingEnabled: true,
            effort: null,
            contextWindow: null,
            maxOutputTokens: null,
            temperature: null,
            topP: null,
          },
          policy: item.policy,
        });
        expect(plan.upstreamModelId).toBe(item.modelId);
      }
    }
    // 3 Chat + 3 Messages + 2 Responses = 8
    expect(supportedCount).toBe(8);

    // Coding Plan blocks openai-responses before outbound
    expect(() =>
      compileModelRequestPlan({
        providerId: "alibaba",
        offeringId: "aliyun-coding-plan",
        localModelId: "qwen3.7-plus",
        route: {
          protocol: "openai-responses",
          baseUrl: "https://coding.dashscope.aliyuncs.com/v1",
          protocolVersion: null,
          bindingRevision: "rev",
        },
        parameters: {
          thinkingEnabled: true,
          effort: null,
          contextWindow: null,
          maxOutputTokens: null,
          temperature: null,
          topP: null,
        },
        policy: aliyunCodingPlanModelPolicy,
      }),
    ).toThrow(/不支持 Responses/);

    // Coding Plan rejects unlisted models (cannot bypass via manual registration or native proxy)
    expect(() =>
      compileModelRequestPlan({
        providerId: "alibaba",
        offeringId: "aliyun-coding-plan",
        localModelId: "qwen4-max",
        route: {
          protocol: "openai-chat",
          baseUrl: "https://coding.dashscope.aliyuncs.com/v1",
          protocolVersion: null,
          bindingRevision: "rev",
        },
        parameters: {
          thinkingEnabled: true,
          effort: null,
          contextWindow: null,
          maxOutputTokens: null,
          temperature: null,
          topP: null,
        },
        policy: aliyunCodingPlanModelPolicy,
      }),
    ).toThrow(/不在百炼 Coding Plan 支持的模型清单内/);

    // Token Plan does NOT hard-block unlisted models on the client; authorization is enforced by server per Key
    const unlistedTokenPlan = compileModelRequestPlan({
      providerId: "alibaba",
      offeringId: "aliyun-token-plan",
      localModelId: "qwen-future-preview",
      route: {
        protocol: "openai-chat",
        baseUrl: "https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1",
        protocolVersion: null,
        bindingRevision: "rev",
      },
      parameters: {
        thinkingEnabled: true,
        effort: null,
        contextWindow: null,
        maxOutputTokens: null,
        temperature: null,
        topP: null,
      },
      policy: aliyunTokenPlanModelPolicy,
    });
    expect(unlistedTokenPlan.upstreamModelId).toBe("qwen-future-preview");
  });

  it("enforces native-state vs effort reasoning modes and auto model parameter restrictions", () => {
    const chatRoute: ModelRoute = {
      protocol: "openai-chat",
      baseUrl: "https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1",
      protocolVersion: null,
      bindingRevision: "rev",
    };

    // native-state model: enable_thinking only, reasoning_effort omitted & forbidden on native proxy
    const nativePlan = compileModelRequestPlan({
      providerId: "alibaba",
      offeringId: "aliyun-token-plan",
      localModelId: "qwen3.8-flash",
      route: chatRoute,
      parameters: {
        thinkingEnabled: true,
        effort: "high",
        contextWindow: null,
        maxOutputTokens: null,
        temperature: null,
        topP: null,
      },
      policy: aliyunTokenPlanModelPolicy,
    });
    expect(nativePlan.chat?.suppressEffortField).toBe(true);
    expect(nativePlan.constraints.requiredFields["enable_thinking"]).toBe(true);
    expect(nativePlan.constraints.forbiddenFields).toContain("reasoning_effort");
    expect(() =>
      validateNativeBody(
        {
          model: "qwen3.8-flash",
          messages: [{ role: "user", content: "hi" }],
          enable_thinking: true,
          reasoning_effort: "high",
        },
        nativePlan,
        "openai-chat",
        protocolRegistry,
      ),
    ).toThrow(/reasoning_effort/);

    // effort model: allows declared effortLevels, rejects undeclared effort
    const effortPlan = compileModelRequestPlan({
      providerId: "alibaba",
      offeringId: "aliyun-token-plan",
      localModelId: "qwen4-max",
      route: chatRoute,
      parameters: {
        thinkingEnabled: true,
        effort: "high",
        contextWindow: null,
        maxOutputTokens: null,
        temperature: null,
        topP: null,
      },
      policy: aliyunTokenPlanModelPolicy,
    });
    expect(effortPlan.chat?.suppressEffortField).toBe(false);
    expect(effortPlan.constraints.requiredFields["enable_thinking"]).toBe(true);

    // auto model: forbids thinking_budget and tool_choice
    const autoPlan = compileModelRequestPlan({
      providerId: "alibaba",
      offeringId: "aliyun-token-plan",
      localModelId: "auto",
      route: chatRoute,
      parameters: {
        thinkingEnabled: true,
        effort: null,
        contextWindow: null,
        maxOutputTokens: null,
        temperature: null,
        topP: null,
      },
      policy: aliyunTokenPlanModelPolicy,
    });
    expect(autoPlan.constraints.forbiddenFields).toContain("thinking_budget");
    expect(autoPlan.constraints.forbiddenFields).toContain("tool_choice");
    expect(() =>
      validateNativeBody(
        {
          model: "auto",
          messages: [{ role: "user", content: "hi" }],
          enable_thinking: true,
          tool_choice: "auto",
        },
        autoPlan,
        "openai-chat",
        protocolRegistry,
      ),
    ).toThrow(/tool_choice/);
  });

  it("shares anonymous pages across keys without sharing membership, even on stale fallback", async () => {
    const readers = new CatalogReaderPool();
    const site = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(qianwenPage([{ modelId: "personal", capabilities: ["TG"] }]))
      .mockResolvedValueOnce(qianwenPage([{ modelId: "team", capabilities: ["IG"] }]))
      .mockResolvedValueOnce(qianwenPage([{ modelId: "wrong-incomplete" }]))
      .mockResolvedValue(new Response(null, { status: 503 }));
    const http: HttpPort = {
      async fetch(url, init) {
        if (new URL(String(url)).hostname === "cs-data.qianwenai.com")
          return site(url, init);
        const key = new Headers(init?.headers).get("authorization");
        if (key === "Bearer rejected-secret") return new Response(null, { status: 401 });
        return Response.json({
          data: [{ id: key === "Bearer first-secret" ? "personal" : "team" }],
        });
      },
    };
    const refresh = (key: string, pool = readers) => {
      const owner = makeAccount("aliyun-token-plan", "account-" + key);
      const envelope = makeEnvelope(owner, key);
      const routes = resolveModelRoutes(
        owner,
        envelope,
        undefined,
        aliyunTokenPlanModelPolicy,
      );
      return discoverAccountCatalog(
        http,
        owner,
        routes,
        aliyunTokenPlanModelPolicy,
        pool,
        fn => fn(envelope),
      );
    };
    const [first, second] = await Promise.all([
      refresh("first-secret"),
      refresh("second-secret"),
    ]);
    expect(site).toHaveBeenCalledTimes(2);
    expect(first.batches[1]?.catalogRevision).toBe(second.batches[1]?.catalogRevision);
    expect(first.batches.map(b => b.entries.map(e => e.modelId))).toEqual([
      ["personal"],
      ["personal"],
    ]);
    expect(second.batches.map(b => b.entries.map(e => e.modelId))).toEqual([
      ["team"],
      ["team"],
    ]);
    expect(second.batches[1]?.entries[0]?.displayName).toBe("team（仅团队版）");

    const stale = await refresh("first-secret");
    expect(stale.batches[1]).toMatchObject({
      incomplete: true,
      catalogRevision: first.batches[1]?.catalogRevision,
      entries: [{ modelId: "personal" }],
    });
    const noCache = await refresh("second-secret", new CatalogReaderPool());
    expect(noCache.batches).toMatchObject([
      {
        source: "openai",
        incomplete: true,
        entries: [{ modelId: "team", metadataUnavailable: true }],
      },
    ]);
    const rejected = await refresh("rejected-secret");
    expect(rejected.batches).toEqual([]);
    expect(rejected.sourceErrors).toMatchObject({ openai: { code: "authentication" } });
    expect(site).toHaveBeenCalledTimes(5);
  });

  it("loads all pages of both editions, rejects duplicate IDs within one edition and preserves complete data", async () => {
    const reader = new CatalogReaderPool().get("qianwen-token-plan");
    const firstPage = Array.from({ length: 100 }, (_, i) => ({ modelId: "model-" + i }));
    const fetch = vi
      .fn<HttpPort["fetch"]>()
      .mockResolvedValueOnce(qianwenPage(firstPage, 1, 101))
      .mockResolvedValueOnce(qianwenPage([{ modelId: "last" }], 2, 101))
      .mockResolvedValueOnce(qianwenPage([{ modelId: "last" }]))
      .mockResolvedValueOnce(
        qianwenPage([{ modelId: "duplicate" }, { modelId: "duplicate" }]),
      )
      .mockResolvedValueOnce(qianwenPage(firstPage, 1, 101))
      .mockResolvedValueOnce(qianwenPage([{ modelId: "changed" }], 2, 102));
    const result = await reader.read({ fetch }, null);
    expect(result.models).toHaveLength(101);
    expect(result.models.at(-1)).toMatchObject({ modelId: "last", edition: "BOTH" });
    expect(
      fetch.mock.calls.map(
        ([, init]) =>
          JSON.parse(new URLSearchParams(String(init?.body)).get("params")!).Data.input,
      ),
    ).toEqual([
      { edition: "PERSONAL", pageNo: 1, pageSize: 100 },
      { edition: "PERSONAL", pageNo: 2, pageSize: 100 },
      { edition: "TEAM", pageNo: 1, pageSize: 100 },
    ]);
    await expect(
      reader.read({ fetch }, null, undefined, { allowStale: false }),
    ).rejects.toMatchObject({ code: "upstream" });
    await expect(
      reader.read({ fetch }, null, undefined, { allowStale: true }),
    ).resolves.toMatchObject({ stale: true, revision: result.revision });
  });

  it("filters non-chat site models when discovering a single chat route", async () => {
    const owner = makeAccount("aliyun-token-plan");
    const envelope = makeEnvelope(owner);
    const route = resolveModelRoutes(
      owner,
      envelope,
      undefined,
      aliyunTokenPlanModelPolicy,
    ).find(r => r.protocol === "openai-chat")!;
    const fetch = vi
      .fn<HttpPort["fetch"]>()
      .mockResolvedValueOnce(
        Response.json({ data: [{ id: "chat" }, { id: "image" }, { id: "unlisted" }] }),
      )
      .mockResolvedValueOnce(
        qianwenPage([
          { modelId: "chat", capabilities: ["TG"] },
          { modelId: "image", capabilities: ["IG"] },
        ]),
      )
      .mockResolvedValueOnce(qianwenPage([{ modelId: "other", capabilities: ["TG"] }]));
    const entries = await discoverRouteModels(
      { fetch },
      owner,
      envelope,
      route,
      undefined,
      undefined,
      "route",
      aliyunTokenPlanModelPolicy,
    );
    expect(entries.map(m => m.modelId)).toEqual(["chat", "unlisted"]);
  });

  it("filters the anonymous Token Plan catalog by Key and keeps Coding Plan and pay-as-you-go independent", async () => {
    const fetchSpy = vi.fn<HttpPort["fetch"]>();
    const http: HttpPort = { fetch: fetchSpy };
    const readers = new CatalogReaderPool();

    // The OpenAI family supplies membership, the anonymous site supplies model facts.
    const tokenAccount = makeAccount("aliyun-token-plan");
    const tokenEnvelope = makeEnvelope(tokenAccount);
    const tokenRoutes = resolveModelRoutes(
      tokenAccount,
      tokenEnvelope,
      undefined,
      aliyunTokenPlanModelPolicy,
    );
    expect(
      resolveCatalogDiscoveryMode(
        tokenAccount,
        tokenRoutes.map(r => ({
          protocol: r.protocol,
          baseUrl: r.baseUrl,
          protocolVersion: r.protocolVersion,
          bindingRevision: r.bindingRevision,
          protocolFamily: r.protocolFamily,
          familyBindingRevision: r.familyBindingRevision,
          familyCatalog: r.familyCatalog,
        })),
        undefined,
        aliyunTokenPlanModelPolicy,
      ),
    ).toBe("vendor-filtered");

    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          object: "list",
          data: [
            { id: "qwen4-max", object: "model" },
            { id: "qwen3.8-max", object: "model" },
            { id: "wan2.7-image", object: "model" },
            { id: "qwen-future-preview", object: "model" },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    const common = {
      modelId: "qwen4-max",
      name: JSON.stringify({ "zh-CN": "千问旗舰" }),
      capabilities: ["TG", "Reasoning"],
    };
    fetchSpy
      .mockResolvedValueOnce(
        qianwenPage([
          common,
          { modelId: "qwen3.8-max", capabilities: ["TG"] },
          { modelId: "wan2.7-image", capabilities: ["IG"] },
        ]),
      )
      .mockResolvedValueOnce(
        qianwenPage([common, { modelId: "site-only", capabilities: ["TG"] }]),
      );
    const tokenResult = await discoverAccountCatalog(
      http,
      tokenAccount,
      tokenRoutes.map(r => ({
        protocol: r.protocol,
        baseUrl: r.baseUrl,
        protocolVersion: r.protocolVersion,
        bindingRevision: r.bindingRevision,
        protocolFamily: r.protocolFamily,
        familyBindingRevision: r.familyBindingRevision,
        familyCatalog: r.familyCatalog,
      })),
      aliyunTokenPlanModelPolicy,
      readers,
      fn => fn(tokenEnvelope),
    );
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    const [[keyUrl, keyInit], ...siteCalls] = fetchSpy.mock.calls as [
      Parameters<typeof fetch>,
      ...Parameters<typeof fetch>[],
    ];
    expect(String(keyUrl)).toBe(
      "https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1/models",
    );
    expect(new Headers(keyInit?.headers).get("authorization")).toBe(
      "Bearer " + tokenEnvelope.secrets.apiKey,
    );
    for (const [index, [url, init]] of siteCalls.entries()) {
      expect(new URL(String(url)).origin).toBe("https://cs-data.qianwenai.com");
      expect(new URL(String(url)).searchParams.get("api")).toBe(
        "zeldaHttp.dashscopeModel./zelda/api/v1/modelCenter/listTokenPlanModels",
      );
      expect(init).toMatchObject({
        method: "POST",
        credentials: "omit",
        redirect: "error",
      });
      expect(new Headers(init?.headers).has("authorization")).toBe(false);
      expect(JSON.stringify([url, init])).not.toContain(tokenEnvelope.secrets.apiKey);
      const form = new URLSearchParams(String(init?.body));
      expect(JSON.parse(form.get("params")!)).toMatchObject({
        Data: {
          input: {
            edition: index === 0 ? "PERSONAL" : "TEAM",
            pageNo: 1,
            pageSize: 100,
          },
        },
      });
    }
    expect(tokenResult.batches.map(b => b.source)).toEqual(["openai", "qianwen-catalog"]);
    expect(tokenResult.batches[0]!.entries.map(m => m.modelId)).toContain(
      "qwen-future-preview",
    );
    const entries = tokenResult.batches[1]!.entries;
    expect(entries.map(m => m.modelId)).toEqual([
      "qwen4-max",
      "qwen3.8-max",
      "wan2.7-image",
    ]);
    expect(entries[0]?.displayName).toBe("千问旗舰");
    expect(entries.find(m => m.modelId === "qwen4-max")?.facts.reasoningMode).toBe(
      "effort",
    );
    expect(entries.find(m => m.modelId === "qwen3.8-max")?.displayName).toContain(
      "仅个人版",
    );
    expect(entries.find(m => m.modelId === "wan2.7-image")?.facts.operations).toEqual([
      "image-generation",
    ]);
    expect(JSON.stringify(tokenResult)).not.toContain("site-only");
    fetchSpy.mockClear();

    // Coding Plan static catalog: 6 models, no openai-responses, zero HTTP calls
    const codingAccount = makeAccount("aliyun-coding-plan");
    const codingEnvelope = makeEnvelope(codingAccount);
    const codingResult = await discoverAccountCatalog(
      http,
      codingAccount,
      [],
      aliyunCodingPlanModelPolicy,
      readers,
      fn => fn(codingEnvelope),
    );
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(codingResult.batches[0]?.entries).toHaveLength(6);
    for (const model of codingResult.batches[0]!.entries) {
      const protos = model.endpointDeclarations?.flatMap(d => d.protocols) ?? [];
      expect(protos).not.toContain("openai-responses");
    }

    // Pay-as-you-go uses OpenAI /models and skips Anthropic
    const apiAccount = makeAccount("aliyun-api-key");
    const apiEnvelope = makeEnvelope(apiAccount);
    const apiRoutes = resolveModelRoutes(
      apiAccount,
      apiEnvelope,
      undefined,
      aliyunApiKeyModelPolicy,
    );
    const openaiRoute = apiRoutes.find(r => r.protocol === "openai-chat")!;
    const anthropicRoute = apiRoutes.find(r => r.protocol === "anthropic-messages")!;
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          object: "list",
          data: [{ id: "qwen4-max", object: "model" }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    const apiModels = await discoverRouteModels(
      http,
      apiAccount,
      apiEnvelope,
      openaiRoute,
      undefined,
      undefined,
      "family",
      aliyunApiKeyModelPolicy,
    );
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(String(fetchSpy.mock.calls[0]?.[0])).toBe(
      "https://cn-beijing.maas.qianwenaiapi.com/compatible-mode/v1/models",
    );
    expect(apiModels.map(m => m.modelId)).toEqual(["qwen4-max"]);

    // Anthropic family skipped on pay-as-you-go
    const anthropicModels = await discoverRouteModels(
      http,
      apiAccount,
      apiEnvelope,
      anthropicRoute,
      undefined,
      undefined,
      "family",
      aliyunApiKeyModelPolicy,
    );
    expect(anthropicModels).toEqual([]);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("keeps subscriptionClaims empty for the Key connection offerings and registers the subscription offering", () => {
    expect(subscriptionClaims["aliyun-api-key"]).toBeUndefined();
    expect(subscriptionClaims["aliyun-token-plan"]).toBeUndefined();
    expect(subscriptionClaims["aliyun-coding-plan"]).toBeUndefined();

    const storage = new MemoryStorage();
    const vault = new CredentialVault(storage, {
      isAvailable: async () => true,
      encrypt: async plaintext => Buffer.from(plaintext),
      decrypt: async bytes => ({
        plaintext: Buffer.from(bytes).toString(),
        shouldReEncrypt: false,
      }),
    });
    const registry = new ProviderRegistry([
      createAlibabaProvider(
        httpServices(async () => new Response())
          .value(CoreServices.storage, storage)
          .value(CoreServices.vault, vault),
      ),
    ]);
    expect(registry.getDescriptor("alibaba")?.offerings.map(o => o.id)).toEqual([
      "aliyun-api-key",
      "aliyun-token-plan",
      "aliyun-coding-plan",
      "aliyun-token-plan-subscription",
    ]);
    // 订阅接入点是唯一能发起认证的接入点；管理令牌没有刷新协议，账号能力不提供刷新。
    expect(registry.getAccount("alibaba")?.supportedMethods).toEqual(["device-code"]);
    expect(registry.getAccount("alibaba")?.refreshCredentials).toBeUndefined();
    expect(registry.getUsage("alibaba")?.providerId).toBe("alibaba");
  });

  it("round-trips offeringId in localKeyContentType shared credentials for multi-offering Alibaba accounts", () => {
    for (const offeringId of [
      "aliyun-api-key",
      "aliyun-token-plan",
      "aliyun-coding-plan",
    ] as const) {
      const account = makeAccount(offeringId);
      const envelope = makeEnvelope(account, "sk-sp-test-roundtrip");
      const format = recordFormat(account);
      const payload = encodeSharedCredential(account, envelope);
      const decoded = decodeSharedCredential({
        description: {
          ...format,
          credentialId: account.id,
          metadata: { provider: "alibaba", dataVersion: "2" },
        },
        payload,
      });
      expect(decoded.account.provider).toBe("alibaba");
      expect(decoded.account.offeringId).toBe(offeringId);
    }
  });
});
