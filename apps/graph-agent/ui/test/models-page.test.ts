import { flushPromises, mount } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";
import type {
  EndpointProtocol,
  ProtocolFamily,
  ProviderManagementSnapshot,
  PublicAccount,
  ServiceResult,
} from "@astra-conductor/contract/common";
import type {
  CustomProvider,
  FamilyCatalogView,
  GraphModelSnapshot,
  IGraphAgentService,
  ModelCatalogView,
  ModelEntryView,
  ModelFieldValues,
  RefreshCatalogRequest,
} from "@astra-conductor/contract/graph-agent";
import { modelEndpointDescriptor } from "@astra-conductor/contract/common";
import ModelsPage from "../src/pages/ModelsPage.vue";
import { graphServiceKey } from "../src/services/graph-agent-service";

const fail = <T>(): Promise<ServiceResult<T>> =>
  Promise.resolve({
    ok: false,
    error: { code: "unavailable", message: "未实现", retryable: false },
  });

function createFieldValues(overrides: Partial<ModelFieldValues> = {}): ModelFieldValues {
  const unknown = <T>(value: T) => ({ value, source: null });
  return {
    contextWindow: unknown(128000),
    maxInputTokens: unknown(null),
    maxOutputTokens: unknown(16384),
    operations: unknown(["chat"]),
    inputModalities: unknown(["text"]),
    outputModalities: unknown(["text"]),
    vision: unknown("unknown"),
    toolCalling: unknown("supported"),
    parallelToolCalling: unknown("unknown"),
    structuredOutput: unknown("schema"),
    promptCacheRead: unknown("unknown"),
    promptCacheWrite: unknown("unknown"),
    reasoningOutputMode: unknown("summary"),
    reasoningMode: unknown("effort"),
    effortLevels: unknown(null),
    defaultEffort: unknown(null),
    unsupportedParameters: unknown(null),
    ...overrides,
  };
}

function createEntry(params: {
  providerId: string;
  accountId: string;
  protocol: EndpointProtocol;
  modelId: string;
  displayName?: string;
  presence?: ModelEntryView["presence"];
  effortChoices?: string[];
  configured?: boolean;
}): ModelEntryView {
  const ep = modelEndpointDescriptor(params.protocol);
  const isChat = ep.operation === "chat";
  return {
    parameterTemplate: isChat
      ? {
          id: "chat",
          operation: "chat",
          fields: {
            thinkingEnabled: { type: "boolean" },
            effort: {
              type: "string",
              choices: params.effortChoices ?? ["low", "medium", "high"],
            },
            maxOutputTokens: { type: "integer", minimum: 1 },
            temperature: { type: "number", minimum: 0, maximum: 2 },
          },
        }
      : {
          id: ep.operation,
          operation: ep.operation,
          fields: {
            size: { type: "string", choices: ["1024x1024", "1536x1024"] },
            quality: { type: "string", choices: ["standard", "hd"] },
          },
        },
    modelType: ep.modelType,
    operation: ep.operation,
    ioProfile: ep.ioProfile,
    ioProfiles: [
      {
        kind: ep.ioProfile,
        requiredInputs: [...ep.requiredInputs],
        optionalInputs: [...ep.optionalInputs],
        outputs: [...ep.outputs],
      },
    ],
    parameters: isChat
      ? { maxOutputTokens: null, contextWindow: null, effort: null, temperature: null }
      : { maxOutputTokens: null, contextWindow: null, effort: null, size: null, quality: null },
    accountOverrides: {
      facts: params.configured ? { maxOutputTokens: 8192 } : {},
      prices: [],
      parameters: {},
    },
    offeringOverrides: { facts: {}, prices: [], parameters: {} },
    parameterSources: {},
    rateCard: null,
    ratePlanKey: "default",
    rateCards: {},
    quotes: [],
    routeFacts: {},
    selection: {
      providerId: params.providerId,
      accountId: params.accountId,
      protocol: params.protocol,
      modelId: params.modelId,
    },
    displayName: params.displayName ?? params.modelId,
    presence: params.presence ?? "remote",
    presetKey: null,
    fields: createFieldValues({
      operations: { value: [ep.operation], source: null },
      inputModalities: { value: [...ep.requiredInputs], source: null },
      outputModalities: { value: [...ep.outputs], source: null },
    }),
    prices: [],
    referencePrices: [],
    settingsRevision: "rev-1",
    actions: {
      select: isChat
        ? { state: "enabled" }
        : { state: "disabled", reason: "仅对话端点支持测试对话" },
      edit: { state: "enabled" },
      preview: isChat ? { state: "enabled" } : { state: "disabled", reason: "媒体端点不支持预览" },
    },
  };
}

function createEndpointCatalog(params: {
  providerId: string;
  offeringId: string;
  accountId: string;
  accountDisplayName: string;
  protocol: EndpointProtocol;
  familyBindingRevision?: string;
  bindingRevision: string;
  state: ModelCatalogView["catalog"];
  entries: ModelEntryView[];
}): ModelCatalogView {
  const ep = modelEndpointDescriptor(params.protocol);
  return {
    providerId: params.providerId,
    offeringId: params.offeringId,
    accountId: params.accountId,
    accountDisplayName: params.accountDisplayName,
    protocol: params.protocol,
    protocolFamily: ep.protocolFamily,
    familyBindingRevision: params.familyBindingRevision,
    bindingRevision: params.bindingRevision,
    catalog: params.state,
    refreshing: false,
    lastRefreshError: null,
    entries: params.entries,
    publicEntries: [],
    register: { state: "enabled" },
    refresh: { state: "enabled" },
  };
}

function createFamilyCatalog(params: {
  providerId: string;
  offeringId: string;
  accountId: string;
  accountDisplayName: string;
  protocolFamily: ProtocolFamily;
  familyBindingRevision?: string;
  state: FamilyCatalogView["catalog"];
  endpointCatalogs: ModelCatalogView[];
  models: FamilyCatalogView["models"];
}): FamilyCatalogView {
  return {
    providerId: params.providerId,
    offeringId: params.offeringId,
    accountId: params.accountId,
    accountDisplayName: params.accountDisplayName,
    protocolFamily: params.protocolFamily,
    familyBindingRevision: params.familyBindingRevision,
    catalog: params.state,
    refreshing: false,
    lastRefreshError: null,
    refresh: { state: "enabled" },
    endpoints: params.endpointCatalogs.map((cat) => {
      const ep = modelEndpointDescriptor(cat.protocol);
      return {
        protocol: cat.protocol,
        label: ep.label,
        modelType: ep.modelType,
        operation: ep.operation,
        bindingRevision: cat.bindingRevision,
        register: cat.register,
      };
    }),
    models: params.models,
    publicModels: [],
  };
}

function createAccount(overrides: Partial<PublicAccount> = {}): PublicAccount {
  return {
    id: "acc-relay",
    provider: "custom-relay",
    offeringId: "off-main",
    authMethod: "api-key",
    authMethodLabel: "API Key",
    isCustom: true,
    displayName: "聚合中转账号",
    maskedIdentifier: "sk-***9",
    enabled: true,
    credentialState: "available",
    tokenExpiresAt: null,
    publicMetadata: {},
    createdAt: "2026-11-01T00:00:00Z",
    updatedAt: "2026-11-01T00:00:00Z",
    ...overrides,
  };
}

function createProviderSnapshot(accounts: PublicAccount[]): ProviderManagementSnapshot {
  return {
    schemaVersion: 1,
    instanceId: "inst-ga",
    revision: 1,
    generatedAt: "2026-11-30T00:00:00Z",
    stamp: { instanceId: "inst-ga", revision: 1, scope: "providers" },
    backend: { contextId: "ctx-ga", selected: "private", active: "private" },
    providers: [],
    accounts,
    connections: [],
    actions: {
      createConnection: { state: "enabled" },
      editConnection: { state: "enabled" },
      setAccountEnabled: { state: "enabled" },
      deleteAccount: { state: "enabled" },
    },
  };
}

function createModelSnapshot(
  catalogs: ModelCatalogView[],
  familyCatalogs: FamilyCatalogView[],
  revision = 1,
): GraphModelSnapshot {
  return {
    stamp: { instanceId: "inst-ga", scope: "graph-agent.models", revision },
    backend: { contextId: "ctx-ga", selected: "private", active: "private" },
    generatedAt: "2026-11-30T00:00:00Z",
    settingsRevision: "settings-" + revision,
    pack: { active: "pack-1", previous: null, updateConfigured: false },
    presets: [],
    catalogs,
    familyCatalogs,
    savedSelection: null,
  };
}

describe("ModelsPage protocol-family catalog and endpoint switcher (Phase 3B)", () => {
  const customProvider: CustomProvider = {
    providerId: "custom-relay",
    templateKind: "generic",
    name: "聚合中转",
    icon: null,
    revision: 1,
    offerings: [
      {
        offeringId: "off-main",
        name: "主线路",
        routes: [
          { protocol: "openai-chat", baseUrl: "https://relay.example/v1" },
          { protocol: "openai-responses", baseUrl: "https://relay.example/v1" },
          { protocol: "openai-images-generations", baseUrl: "https://relay.example/v1" },
        ],
      },
    ],
  };

  it("auto-loads OpenAI family models immediately without picking an endpoint and switches endpoints in ModelFactsPanel with mayLeave guard", async () => {
    const acc = createAccount();
    const emptyChat = createEndpointCatalog({
      providerId: acc.provider,
      offeringId: acc.offeringId,
      accountId: acc.id,
      accountDisplayName: acc.displayName,
      protocol: "openai-chat",
      familyBindingRevision: "frev-openai",
      bindingRevision: "brev-chat",
      state: { state: "not-loaded" },
      entries: [],
    });
    const emptyResponses = createEndpointCatalog({
      providerId: acc.provider,
      offeringId: acc.offeringId,
      accountId: acc.id,
      accountDisplayName: acc.displayName,
      protocol: "openai-responses",
      familyBindingRevision: "frev-openai",
      bindingRevision: "brev-resp",
      state: { state: "not-loaded" },
      entries: [],
    });
    const emptyImages = createEndpointCatalog({
      providerId: acc.provider,
      offeringId: acc.offeringId,
      accountId: acc.id,
      accountDisplayName: acc.displayName,
      protocol: "openai-images-generations",
      familyBindingRevision: "frev-openai",
      bindingRevision: "brev-img",
      state: { state: "not-loaded" },
      entries: [],
    });

    const readyState = {
      state: "ready" as const,
      catalogRevision: "cat-1",
      fetchedAt: "2026-11-30T10:00:00Z",
      stale: false,
    };
    const readyChat = createEndpointCatalog({
      ...emptyChat,
      state: readyState,
      entries: [
        createEntry({
          providerId: acc.provider,
          accountId: acc.id,
          protocol: "openai-chat",
          modelId: "gpt-4.1",
          displayName: "GPT-4.1",
          effortChoices: ["low", "high"],
          configured: true,
        }),
        createEntry({
          providerId: acc.provider,
          accountId: acc.id,
          protocol: "openai-chat",
          modelId: "gpt-image-1",
          displayName: "GPT Image 1",
        }),
      ],
    });
    const readyResponses = createEndpointCatalog({
      ...emptyResponses,
      state: readyState,
      entries: [
        createEntry({
          providerId: acc.provider,
          accountId: acc.id,
          protocol: "openai-responses",
          modelId: "gpt-4.1",
          displayName: "GPT-4.1",
          effortChoices: ["low", "medium", "high"],
        }),
        createEntry({
          providerId: acc.provider,
          accountId: acc.id,
          protocol: "openai-responses",
          modelId: "gpt-image-1",
          displayName: "GPT Image 1",
        }),
      ],
    });
    const readyImages = createEndpointCatalog({
      ...emptyImages,
      state: readyState,
      entries: [
        createEntry({
          providerId: acc.provider,
          accountId: acc.id,
          protocol: "openai-images-generations",
          modelId: "gpt-4.1",
          displayName: "GPT-4.1",
        }),
        createEntry({
          providerId: acc.provider,
          accountId: acc.id,
          protocol: "openai-images-generations",
          modelId: "gpt-image-1",
          displayName: "GPT Image 1",
        }),
      ],
    });

    const initialSnap = createModelSnapshot(
      [emptyChat, emptyResponses, emptyImages],
      [
        createFamilyCatalog({
          providerId: acc.provider,
          offeringId: acc.offeringId,
          accountId: acc.id,
          accountDisplayName: acc.displayName,
          protocolFamily: "openai",
          familyBindingRevision: "frev-openai",
          state: { state: "not-loaded" },
          endpointCatalogs: [emptyChat, emptyResponses, emptyImages],
          models: [],
        }),
      ],
      1,
    );

    const readySnap = createModelSnapshot(
      [readyChat, readyResponses, readyImages],
      [
        createFamilyCatalog({
          providerId: acc.provider,
          offeringId: acc.offeringId,
          accountId: acc.id,
          accountDisplayName: acc.displayName,
          protocolFamily: "openai",
          familyBindingRevision: "frev-openai",
          state: readyState,
          endpointCatalogs: [readyChat, readyResponses, readyImages],
          models: [
            {
              modelId: "gpt-4.1",
              displayName: "GPT-4.1",
              presence: "remote",
              availableProtocols: ["openai-chat", "openai-responses", "openai-images-generations"],
              configuredProtocols: ["openai-chat"],
              inferredOperations: ["chat"],
              isSavedTestModel: false,
            },
            {
              modelId: "gpt-image-1",
              displayName: "GPT Image 1",
              presence: "remote",
              availableProtocols: ["openai-images-generations"],
              configuredProtocols: [],
              inferredOperations: ["image-generation"],
              isSavedTestModel: false,
            },
          ],
        }),
      ],
      2,
    );

    let currentSnap = initialSnap;
    const refreshSpy = vi.fn(async (_req: RefreshCatalogRequest) => {
      currentSnap = readySnap;
      return { ok: true as const, value: readySnap };
    });
    const manualSpy = vi.fn(async (_req: unknown) => ({ ok: true as const, value: readySnap }));

    const service = {
      getSnapshot: vi.fn(async () => ({ ok: true as const, value: currentSnap })),
      subscribe: () => () => {},
      refreshCatalog: refreshSpy,
      editManualModel: manualSpy,
      saveModelDraft: vi.fn(fail),
      saveModelSelection: vi.fn(fail),
      previewRequest: vi.fn(fail),
      changeModelPack: vi.fn(fail),
      estimateModelCost: vi.fn(fail),
      customProviders: {
        list: vi.fn(async () => ({ ok: true as const, value: [customProvider] })),
      },
      providers: {
        getSnapshot: vi.fn(async () => ({
          ok: true as const,
          value: createProviderSnapshot([acc]),
        })),
        subscribe: () => () => {},
      },
    } as unknown as IGraphAgentService;

    const wrapper = mount(ModelsPage, {
      props: { initialAccount: acc },
      global: { provide: { [graphServiceKey as symbol]: service } },
    });
    await flushPromises();

    // 1. 选完供应商与账号后立即自动触发 OpenAI 协议族刷新，不阻塞在协议端点下拉框
    expect(refreshSpy).toHaveBeenCalledOnce();
    expect(refreshSpy).toHaveBeenCalledWith({
      instanceId: "inst-ga",
      contextId: "ctx-ga",
      accountId: "acc-relay",
      protocolFamily: "openai",
      expectedFamilyBindingRevision: "frev-openai",
    });

    // 顶部作用域栏不含「协议端点」和「协议族」（单协议族自动选中不占位）
    const scopeText = wrapper.get(".scope-card").text();
    expect(scopeText).not.toContain("协议端点");
    expect(scopeText).not.toContain("协议族");

    // 2. 左侧展示去重后的协议族全部模型
    const modelButtons = wrapper.findAll(".catalog-list li button");
    expect(modelButtons).toHaveLength(2);
    expect(modelButtons[0]!.text()).toContain("GPT-4.1");
    expect(modelButtons[1]!.text()).toContain("GPT Image 1");

    // 3. 点击 GPT-4.1 后右侧编辑器顶部显示 3 个调用端点切换按钮
    await modelButtons[0]!.trigger("click");
    const endpointChips = wrapper.findAll(".endpoint-chip");
    expect(endpointChips.map((b) => b.text().trim())).toEqual([
      "OpenAI Chat Completions",
      "OpenAI Responses",
      "OpenAI 图片生成",
    ]);
    expect(endpointChips[0]!.attributes("aria-pressed")).toBe("true");
    // OpenAI Chat 上存在配置覆盖圆点
    expect(endpointChips[0]!.find(".endpoint-dot.is-configured").exists()).toBe(true);

    // 验证服务端下发的 effort 候选不包含硬编码兜底项（只应有 low / high）
    const reasoningPanel = wrapper
      .findAll(".collapsible-panel")
      .find((p) => p.text().includes("推理能力配置"))!;
    await reasoningPanel.get(".collapsible-trigger").trigger("click");
    const effortTags = wrapper
      .get('[data-field="effortLevels"]')
      .findAll("button.tag-toggle-chip")
      .map((b) => b.text().trim());
    expect(effortTags).toEqual(["Low", "High"]);

    // 3b. 验证左侧「适用端点」筛选（仅展示支持 OpenAI Chat 的模型）
    const filterToggle = wrapper.get(".catalog-filters .collapsible-trigger");
    await filterToggle.trigger("click");
    const endpointFilterSelect = wrapper
      .findAll(".catalog-filter-body .rich-select")
      .find((s) => s.text().includes("适用端点"))!;
    await endpointFilterSelect.get(".rich-select-trigger").trigger("click");
    const chatFilterOpt = wrapper
      .findAll('[role="option"]')
      .find((o) => o.text().trim() === "OpenAI Chat Completions")!;
    await chatFilterOpt.trigger("click");
    expect(wrapper.findAll(".catalog-list li button")).toHaveLength(1);
    expect(wrapper.get(".catalog-list").text()).toContain("GPT-4.1");
    expect(wrapper.get(".catalog-list").text()).not.toContain("GPT Image 1");
    // 清除筛选恢复完整列表
    await wrapper.get(".catalog-filters .link-action").trigger("click");
    expect(wrapper.findAll(".catalog-list li button")).toHaveLength(2);

    // 4. 修改一个字段，尝试切到 OpenAI 图片生成 -> 触发 mayLeave 保护对话框
    const maxOutInput = wrapper.get('[data-field="maxOutputTokens"] input');
    await maxOutInput.setValue("4096");
    await endpointChips[2]!.trigger("click");
    expect(wrapper.text()).toContain("离开前保存模型配置？");

    // 点击「继续编辑」保留在 openai-chat
    const continueBtn = wrapper.findAll("button").find((b) => b.text().trim() === "继续编辑")!;
    await continueBtn.trigger("click");
    expect(wrapper.findAll(".endpoint-chip")[0]!.attributes("aria-pressed")).toBe("true");

    // 再次切换并选择「放弃修改」-> 切换到 OpenAI 图片生成，渲染图片参数与价卡页签
    await wrapper.findAll(".endpoint-chip")[2]!.trigger("click");
    const discardBtn = wrapper.findAll("button").find((b) => b.text().trim() === "放弃修改")!;
    await discardBtn.trigger("click");
    await flushPromises();

    expect(wrapper.findAll(".endpoint-chip")[2]!.attributes("aria-pressed")).toBe("true");
    const paramTab = wrapper
      .findAll(".editor-tabs button")
      .find((b) => b.text().includes("调用参数"))!;
    await paramTab.trigger("click");
    expect(wrapper.text()).toContain("尺寸");
    expect(wrapper.text()).toContain("质量");

    // 5. 手工登记支持选择目标端点并写入对应绑定修订号
    const manualToggle = wrapper
      .findAll(".manual-register .collapsible-trigger")
      .find((b) => b.text().includes("手工登记模型"))!;
    await manualToggle.trigger("click");
    const registerForm = wrapper.get(".manual-register-form");
    expect(registerForm.text()).toContain("目标端点");
    await registerForm.get('input[placeholder*="gpt-4.1-mini"]').setValue("custom-vision-1");
    await registerForm.trigger("submit");
    await flushPromises();
    expect(manualSpy).toHaveBeenCalledOnce();
    expect(manualSpy.mock.calls[0]![0]).toMatchObject({
      expectedBindingRevision: "brev-chat",
      selection: {
        providerId: "custom-relay",
        accountId: "acc-relay",
        protocol: "openai-chat",
        modelId: "custom-vision-1",
      },
    });

    wrapper.unmount();
  });

  it("shows protocol family switcher for multi-family accounts, loads Anthropic independently, and reuses cached OpenAI snapshot on switch back", async () => {
    const acc = createAccount();
    const readyOpenAiState = {
      state: "ready" as const,
      catalogRevision: "cat-openai",
      fetchedAt: "2026-11-30T10:00:00Z",
      stale: false,
    };
    const readyAnthropicState = {
      state: "ready" as const,
      catalogRevision: "cat-anthropic",
      fetchedAt: "2026-11-30T10:05:00Z",
      stale: false,
    };

    const openaiChat = createEndpointCatalog({
      providerId: acc.provider,
      offeringId: acc.offeringId,
      accountId: acc.id,
      accountDisplayName: acc.displayName,
      protocol: "openai-chat",
      familyBindingRevision: "frev-openai",
      bindingRevision: "brev-openai",
      state: readyOpenAiState,
      entries: [
        createEntry({
          providerId: acc.provider,
          accountId: acc.id,
          protocol: "openai-chat",
          modelId: "gpt-4.1",
          displayName: "GPT-4.1",
        }),
      ],
    });
    const anthropicNotLoaded = createEndpointCatalog({
      providerId: acc.provider,
      offeringId: acc.offeringId,
      accountId: acc.id,
      accountDisplayName: acc.displayName,
      protocol: "anthropic-messages",
      familyBindingRevision: "frev-anthropic",
      bindingRevision: "brev-anthropic",
      state: { state: "not-loaded" },
      entries: [],
    });
    const anthropicReady = createEndpointCatalog({
      ...anthropicNotLoaded,
      state: readyAnthropicState,
      entries: [
        createEntry({
          providerId: acc.provider,
          accountId: acc.id,
          protocol: "anthropic-messages",
          modelId: "claude-sonnet-4",
          displayName: "Claude Sonnet 4",
        }),
      ],
    });

    const openaiFamily = createFamilyCatalog({
      providerId: acc.provider,
      offeringId: acc.offeringId,
      accountId: acc.id,
      accountDisplayName: acc.displayName,
      protocolFamily: "openai",
      familyBindingRevision: "frev-openai",
      state: readyOpenAiState,
      endpointCatalogs: [openaiChat],
      models: [
        {
          modelId: "gpt-4.1",
          displayName: "GPT-4.1",
          presence: "remote",
          availableProtocols: ["openai-chat"],
          configuredProtocols: [],
          inferredOperations: ["chat"],
          isSavedTestModel: false,
        },
      ],
    });
    const anthropicFamilyEmpty = createFamilyCatalog({
      providerId: acc.provider,
      offeringId: acc.offeringId,
      accountId: acc.id,
      accountDisplayName: acc.displayName,
      protocolFamily: "anthropic",
      familyBindingRevision: "frev-anthropic",
      state: { state: "not-loaded" },
      endpointCatalogs: [anthropicNotLoaded],
      models: [],
    });
    const anthropicFamilyReady = createFamilyCatalog({
      ...anthropicFamilyEmpty,
      state: readyAnthropicState,
      endpointCatalogs: [anthropicReady],
      models: [
        {
          modelId: "claude-sonnet-4",
          displayName: "Claude Sonnet 4",
          presence: "remote",
          availableProtocols: ["anthropic-messages"],
          configuredProtocols: [],
          inferredOperations: ["chat"],
          isSavedTestModel: false,
        },
      ],
    });

    const snap1 = createModelSnapshot(
      [openaiChat, anthropicNotLoaded],
      [openaiFamily, anthropicFamilyEmpty],
      1,
    );
    const snap2 = createModelSnapshot(
      [openaiChat, anthropicReady],
      [openaiFamily, anthropicFamilyReady],
      2,
    );

    let currentSnap = snap1;
    const refreshSpy = vi.fn(async (_req: RefreshCatalogRequest) => {
      currentSnap = snap2;
      return { ok: true as const, value: snap2 };
    });

    const multiFamilyProvider: CustomProvider = {
      ...customProvider,
      offerings: [
        {
          offeringId: "off-main",
          name: "主线路",
          routes: [
            { protocol: "openai-chat", baseUrl: "https://relay.example/v1" },
            { protocol: "anthropic-messages", baseUrl: "https://relay.example/anthropic/v1" },
          ],
        },
      ],
    };

    const service = {
      getSnapshot: vi.fn(async () => ({ ok: true as const, value: currentSnap })),
      subscribe: () => () => {},
      refreshCatalog: refreshSpy,
      customProviders: {
        list: vi.fn(async () => ({ ok: true as const, value: [multiFamilyProvider] })),
      },
      providers: {
        getSnapshot: vi.fn(async () => ({
          ok: true as const,
          value: createProviderSnapshot([acc]),
        })),
        subscribe: () => () => {},
      },
    } as unknown as IGraphAgentService;

    const wrapper = mount(ModelsPage, {
      props: { initialAccount: acc },
      global: { provide: { [graphServiceKey as symbol]: service } },
    });
    await flushPromises();

    // 顶部显示「协议族」切换器，默认选中 OpenAI 且复用已就绪快照不触发刷新
    expect(wrapper.get(".scope-card").text()).toContain("协议族");
    expect(refreshSpy).not.toHaveBeenCalled();
    expect(wrapper.get(".catalog-list").text()).toContain("GPT-4.1");

    // 切换到 Anthropic 协议族 -> 独立拉取 Anthropic 目录
    const familySelect = wrapper
      .findAll(".scope-picker .rich-select")
      .find((s) => s.text().includes("协议族"))!;
    await familySelect.get(".rich-select-trigger").trigger("click");
    const anthropicOpt = wrapper
      .findAll('[role="option"]')
      .find((o) => o.text().includes("Anthropic 协议族"))!;
    await anthropicOpt.trigger("click");
    await flushPromises();

    expect(refreshSpy).toHaveBeenCalledOnce();
    expect(refreshSpy).toHaveBeenCalledWith({
      instanceId: "inst-ga",
      contextId: "ctx-ga",
      accountId: "acc-relay",
      protocolFamily: "anthropic",
      expectedFamilyBindingRevision: "frev-anthropic",
    });
    expect(wrapper.get(".catalog-list").text()).toContain("Claude Sonnet 4");

    // 切回 OpenAI 协议族 -> 复用缓存快照，不再调用 refreshCatalog
    await familySelect.get(".rich-select-trigger").trigger("click");
    const openaiOpt = wrapper
      .findAll('[role="option"]')
      .find((o) => o.text().includes("OpenAI 协议族"))!;
    await openaiOpt.trigger("click");
    await flushPromises();

    expect(refreshSpy).toHaveBeenCalledOnce();
    expect(wrapper.get(".catalog-list").text()).toContain("GPT-4.1");

    wrapper.unmount();
  });

  it("displays name + masked identifier in account dropdown and falls back without duplicating masked email when unnamed", async () => {
    const unnamedSub: PublicAccount = {
      id: "acc-sub-unnamed",
      provider: "openai",
      offeringId: "codex",
      authMethod: "cli-import",
      authMethodLabel: "Codex CLI",
      displayName: "swingcosmic@gmail.com",
      maskedIdentifier: "sw***@gmail.com",
      enabled: true,
      credentialState: "available",
      tokenExpiresAt: null,
      publicMetadata: {},
      createdAt: "2026-12-07T00:00:00Z",
      updatedAt: "2026-12-07T00:00:00Z",
    };
    const namedSub: PublicAccount = {
      ...unnamedSub,
      id: "acc-sub-named",
      displayName: "主力 Codex",
      maskedIdentifier: "ma***@gmail.com",
      publicMetadata: { customDisplayName: true },
    };
    const providerSnap: ProviderManagementSnapshot = {
      schemaVersion: 1,
      instanceId: "inst-ga",
      revision: 1,
      generatedAt: "2026-12-07T00:00:00Z",
      stamp: { instanceId: "inst-ga", scope: "providers", revision: 1 },
      backend: { contextId: "ctx-ga", selected: "private", active: "private" },
      providers: [
        {
          provider: "openai",
          displayName: "OpenAI",
          iconKey: "openai",
          capabilities: ["account", "usage", "model-catalog", "inference"],
          offerings: [
            {
              id: "codex",
              provider: "openai",
              displayName: "OpenAI Codex",
              iconKey: "codex",
              authMethods: [{ method: "cli-import", interaction: "local-import" }],
              plans: [],
            },
          ],
        },
      ],
      accounts: [unnamedSub, namedSub],
      connections: [],
      actions: {},
    };
    const snap: GraphModelSnapshot = createModelSnapshot(
      [],
      [
        {
          accountDisplayName: "sw***@gmail.com",
          providerId: "openai",
          offeringId: "codex",
          accountId: unnamedSub.id,
          protocolFamily: "openai",
          familyBindingRevision: "frev-1",
          catalog: {
            state: "ready",
            catalogRevision: "crev-1",
            fetchedAt: "2026-12-07T00:00:00Z",
            stale: false,
          },
          refreshing: false,
          lastRefreshError: null,
          refresh: { state: "enabled" },
          endpoints: [],
          models: [],
          publicModels: [],
        },
        {
          accountDisplayName: "主力 Codex",
          providerId: "openai",
          offeringId: "codex",
          accountId: namedSub.id,
          protocolFamily: "openai",
          familyBindingRevision: "frev-2",
          catalog: {
            state: "ready",
            catalogRevision: "crev-2",
            fetchedAt: "2026-12-07T00:00:00Z",
            stale: false,
          },
          refreshing: false,
          lastRefreshError: null,
          refresh: { state: "enabled" },
          endpoints: [],
          models: [],
          publicModels: [],
        },
      ],
      1,
    );
    const service = {
      getSnapshot: vi.fn(async () => ({ ok: true as const, value: snap })),
      subscribe: () => () => {},
      customProviders: { list: vi.fn(async () => ({ ok: true as const, value: [] })) },
      providers: {
        getSnapshot: vi.fn(async () => ({ ok: true as const, value: providerSnap })),
        subscribe: () => () => {},
      },
    } as unknown as IGraphAgentService;

    const wrapper = mount(ModelsPage, {
      props: { initialAccount: unnamedSub },
      global: { provide: { [graphServiceKey as symbol]: service } },
    });
    await flushPromises();

    const accountSelect = wrapper
      .findAll(".scope-picker .rich-select")
      .find((s) => s.text().includes("账号"))!;
    await accountSelect.get(".rich-select-trigger").trigger("click");
    const unnamedOpt = wrapper.get(`[role="option"][data-value="${unnamedSub.id}"]`);
    expect(unnamedOpt.get(".rich-select-option-label").text()).toBe("sw***@gmail.com");
    expect(unnamedOpt.find(".rich-select-option-sub").exists()).toBe(false);
    expect(unnamedOpt.text()).not.toContain("swingcosmic@gmail.com");

    const namedOpt = wrapper.get(`[role="option"][data-value="${namedSub.id}"]`);
    expect(namedOpt.get(".rich-select-option-label").text()).toBe("主力 Codex");
    expect(namedOpt.get(".rich-select-option-sub").text()).toBe("ma***@gmail.com");
    wrapper.unmount();
  });

  it("renders provider and offering icons, prioritizes model-routing offerings, tags subscription-only offerings, and falls back safely", async () => {
    const providerSnap: ProviderManagementSnapshot = {
      schemaVersion: 1,
      instanceId: "inst-ga",
      revision: 1,
      generatedAt: "2026-12-08T00:00:00Z",
      stamp: { instanceId: "inst-ga", scope: "providers", revision: 1 },
      backend: { contextId: "ctx-ga", selected: "private", active: "private" },
      providers: [
        {
          provider: "google",
          displayName: "Google",
          iconKey: "google",
          capabilities: ["account", "usage", "model-catalog", "inference"],
          offerings: [
            {
              id: "antigravity",
              provider: "google",
              displayName: "Antigravity",
              iconKey: "antigravity",
              authMethods: [{ method: "browser-oauth", interaction: "browser-callback" }],
              plans: [],
            },
            {
              id: "gemini-api-key",
              provider: "google",
              displayName: "Gemini API",
              iconKey: "gemini",
              connectionKind: "editable-routes",
              routeConfig: {
                mode: "editable",
                allowedProtocols: ["gemini-generate-content"],
                defaults: [
                  {
                    protocol: "gemini-generate-content",
                    baseUrl: "https://generativelanguage.googleapis.com",
                  },
                ],
              },
              authMethods: [{ method: "api-key", interaction: "secret-form" }],
              plans: [],
            },
          ],
        },
        {
          provider: "zai",
          displayName: "智谱 / Z.ai",
          iconKey: "zai",
          capabilities: ["account", "usage", "model-catalog", "inference"],
          offerings: [
            {
              id: "bigmodel-coding-plan",
              provider: "zai",
              displayName: "BigModel Coding Plan",
              iconKey: "bigmodel",
              routeConfig: {
                mode: "fixed",
                allowedProtocols: ["openai-chat"],
                defaults: [
                  { protocol: "openai-chat", baseUrl: "https://open.bigmodel.cn/api/paas/v4" },
                ],
              },
              authMethods: [{ method: "api-key", interaction: "secret-form" }],
              plans: [],
            },
            {
              id: "zai-coding-plan",
              provider: "zai",
              displayName: "Z.ai Coding Plan",
              iconKey: "zai",
              routeConfig: {
                mode: "fixed",
                allowedProtocols: ["openai-chat"],
                defaults: [{ protocol: "openai-chat", baseUrl: "https://api.z.ai/api/paas/v4" }],
              },
              authMethods: [{ method: "api-key", interaction: "secret-form" }],
              plans: [],
            },
          ],
        },
        {
          provider: "unmapped-vendor",
          displayName: "Nova AI",
          iconKey: "nova-missing",
          capabilities: ["account", "usage"],
          offerings: [
            {
              id: "nova-sub",
              provider: "unmapped-vendor",
              displayName: "Nova Sub",
              iconKey: "claude",
              authMethods: [{ method: "api-key", interaction: "secret-form" }],
              plans: [],
            },
          ],
        },
      ],
      accounts: [],
      connections: [],
      actions: {},
    };

    const customWithIcon: CustomProvider = {
      providerId: "custom-branded",
      templateKind: "generic",
      name: "品牌中转",
      icon: "data:image/svg+xml,<svg/>",
      revision: 1,
      offerings: [
        { offeringId: "off-a", name: "线路 A", routes: [] },
        { offeringId: "off-b", name: "线路 B", routes: [] },
      ],
    };
    const customNewApi: CustomProvider = {
      providerId: "custom-newapi",
      templateKind: "new-api",
      name: "自建 New API",
      icon: null,
      revision: 1,
      offerings: [
        { offeringId: "newapi-a", name: "线路 1", routes: [] },
        { offeringId: "newapi-b", name: "线路 2", routes: [] },
      ],
    };
    const customWithoutIcon: CustomProvider = {
      providerId: "custom-plain",
      templateKind: "generic",
      name: "无图自建",
      icon: null,
      revision: 1,
      offerings: [
        { offeringId: "plain-a", name: "通道 1", routes: [] },
        { offeringId: "plain-b", name: "通道 2", routes: [] },
      ],
    };

    const service = {
      getSnapshot: vi.fn(async () => ({
        ok: true as const,
        value: createModelSnapshot([], [], 1),
      })),
      subscribe: () => () => {},
      customProviders: {
        list: vi.fn(async () => ({
          ok: true as const,
          value: [customWithIcon, customNewApi, customWithoutIcon],
        })),
      },
      providers: {
        getSnapshot: vi.fn(async () => ({ ok: true as const, value: providerSnap })),
        subscribe: () => () => {},
      },
    } as unknown as IGraphAgentService;

    const wrapper = mount(ModelsPage, {
      global: { provide: { [graphServiceKey as symbol]: service } },
    });
    await flushPromises();

    const getSelect = (label: string) =>
      wrapper.findAll(".scope-picker .rich-select").find((s) => s.text().includes(label))!;

    // 1. Provider dropdown shows Google icon and Nova AI fallback (never borrowing child claude icon)
    const providerSelect = getSelect("供应商");
    await providerSelect.get(".rich-select-trigger").trigger("click");
    const googleOpt = providerSelect.get('[role="option"][data-value="google"]');
    expect(googleOpt.get(".provider-mark img").attributes("src")).toMatch(/google\.svg$/);
    const unmappedOpt = providerSelect.get('[role="option"][data-value="unmapped-vendor"]');
    expect(unmappedOpt.get(".provider-mark").classes()).toContain("is-fallback");
    expect(unmappedOpt.get(".provider-mark").text()).toBe("N");
    expect(unmappedOpt.find(".provider-mark img").exists()).toBe(false);

    // 2. Select Google -> defaults to Gemini API (model routing first), shows Gemini & Antigravity icons + 仅订阅用量 tag
    await googleOpt.trigger("click");
    await flushPromises();
    expect(providerSelect.get(".rich-select-trigger .provider-mark img").attributes("src")).toMatch(
      /google\.svg$/,
    );

    const offeringSelect = getSelect("接入点");
    expect(offeringSelect.get(".rich-select-trigger").text()).toContain("Gemini API");
    expect(offeringSelect.get(".rich-select-trigger .provider-mark img").attributes("src")).toMatch(
      /gemini\.svg$/,
    );
    await offeringSelect.get(".rich-select-trigger").trigger("click");
    const googleOfferingOpts = offeringSelect.findAll('[role="option"]');
    expect(googleOfferingOpts.map((o) => o.attributes("data-value"))).toEqual([
      "gemini-api-key",
      "antigravity",
    ]);
    expect(googleOfferingOpts[0]!.get(".provider-mark img").attributes("src")).toMatch(
      /gemini\.svg$/,
    );
    expect(googleOfferingOpts[1]!.get(".provider-mark img").attributes("src")).toMatch(
      /antigravity\.png$/,
    );
    expect(googleOfferingOpts[1]!.text()).toContain("仅订阅用量");

    // Select Antigravity -> shows subscription-only empty state
    await googleOfferingOpts[1]!.trigger("click");
    await flushPromises();
    expect(wrapper.get(".scope-empty-state").text()).toContain(
      "该接入点当前仅支持订阅用量监控，暂未开放模型目录与推理。",
    );

    // 3. Select 智谱 / Z.ai -> BigModel & Z.ai have distinct offering icons
    await providerSelect.get(".rich-select-trigger").trigger("click");
    await providerSelect.get('[role="option"][data-value="zai"]').trigger("click");
    await flushPromises();
    const zaiOfferingSelect = getSelect("接入点");
    await zaiOfferingSelect.get(".rich-select-trigger").trigger("click");
    const bigmodelOpt = zaiOfferingSelect.get('[role="option"][data-value="bigmodel-coding-plan"]');
    const zaiOpt = zaiOfferingSelect.get('[role="option"][data-value="zai-coding-plan"]');
    expect(bigmodelOpt.get(".provider-mark img").attributes("src")).toMatch(/bigmodel\.svg$/);
    expect(zaiOpt.get(".provider-mark img").attributes("src")).toMatch(/zai\.svg$/);
    expect(bigmodelOpt.find(".rich-select-icon").exists()).toBe(false);

    // 4. Custom provider with icon uses ProviderMark; new-api template defaults to newapi.png; generic without icon falls back to server icon
    await providerSelect.get(".rich-select-trigger").trigger("click");
    await providerSelect.get('[role="option"][data-value="custom-branded"]').trigger("click");
    await flushPromises();
    expect(
      getSelect("接入点").get(".rich-select-trigger .provider-mark img").attributes("src"),
    ).toBe("data:image/svg+xml,<svg/>");

    await providerSelect.get(".rich-select-trigger").trigger("click");
    await providerSelect.get('[role="option"][data-value="custom-newapi"]').trigger("click");
    await flushPromises();
    expect(providerSelect.get(".rich-select-trigger .provider-mark img").attributes("src")).toMatch(
      /newapi\.png$/,
    );
    expect(
      getSelect("接入点").get(".rich-select-trigger .provider-mark img").attributes("src"),
    ).toMatch(/newapi\.png$/);

    await providerSelect.get(".rich-select-trigger").trigger("click");
    await providerSelect.get('[role="option"][data-value="custom-plain"]').trigger("click");
    await flushPromises();
    expect(getSelect("接入点").find(".rich-select-trigger .rich-select-icon").exists()).toBe(true);

    wrapper.unmount();
  });
});
