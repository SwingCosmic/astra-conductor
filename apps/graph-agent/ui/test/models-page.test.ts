import { flushPromises, mount } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";
import type {
  EndpointProtocol,
  FieldSource,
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
  SaveModelDraftRequest,
} from "@astra-conductor/contract/graph-agent";
import { modelEndpointDescriptor } from "@astra-conductor/contract/common";
import ModelsPage from "../src/pages/ModelsPage.vue";
import CatalogPanel from "../src/pages/CatalogPanel.vue";
import ModelFactsPanel from "../src/pages/ModelFactsPanel.vue";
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
    asyncMode: unknown("sync"),
    batchSupported: unknown("unknown"),
    maxOutputDurationSeconds: unknown(null),
    maxInputCharacters: unknown(null),
    maxInputDurationSeconds: unknown(null),
    maxBatchSize: unknown(null),
    maxDimensions: unknown(null),
    maxCandidates: unknown(null),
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
    modelTypes: [ep.modelType],
    typeSource: "remote",
    typeSourceLabel: "远端目录",
    presetOverRemote: [],
    presetOverRemoteOptions: {},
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
              modelTypes: ["text-llm"],
              typeSource: "preset",
              typeSourceLabel: "型号预置",
              isSavedTestModel: false,
            },
            {
              modelId: "gpt-image-1",
              displayName: "GPT Image 1",
              presence: "remote",
              availableProtocols: ["openai-images-generations"],
              configuredProtocols: [],
              inferredOperations: ["image-generation"],
              modelTypes: ["image"],
              typeSource: "preset",
              typeSourceLabel: "型号预置",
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

    // 3. 点击 GPT-4.1 后右侧编辑器顶部只显示文本生成的两个端点
    await modelButtons[0]!.trigger("click");
    const endpointChips = wrapper.findAll(".endpoint-chip");
    expect(endpointChips.map((b) => b.text().trim())).toEqual([
      "OpenAI Chat Completions",
      "OpenAI Responses",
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

    // 4. 修改一个字段，尝试切到 Responses -> 触发 mayLeave 保护对话框
    const maxOutInput = wrapper.get('[data-field="maxOutputTokens"] input');
    await maxOutInput.setValue("4096");
    await endpointChips[1]!.trigger("click");
    expect(wrapper.text()).toContain("离开前保存模型配置？");

    // 点击「继续编辑」保留在 openai-chat
    const continueBtn = wrapper.findAll("button").find((b) => b.text().trim() === "继续编辑")!;
    await continueBtn.trigger("click");
    expect(wrapper.findAll(".endpoint-chip")[0]!.attributes("aria-pressed")).toBe("true");

    // 再次切换并选择「放弃修改」-> 切换到 Responses，然后选择图片生成型号
    await wrapper.findAll(".endpoint-chip")[1]!.trigger("click");
    const discardBtn = wrapper.findAll("button").find((b) => b.text().trim() === "放弃修改")!;
    await discardBtn.trigger("click");
    await flushPromises();

    expect(wrapper.findAll(".endpoint-chip")[1]!.attributes("aria-pressed")).toBe("true");
    await modelButtons[1]!.trigger("click");
    expect(wrapper.get(".catalog-list .model-type-badge").attributes("aria-label")).toBe(
      "文本生成模型",
    );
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
          modelTypes: ["text-llm"],
          typeSource: "preset",
          typeSourceLabel: "型号预置",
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
          modelTypes: ["text-llm"],
          typeSource: "preset",
          typeSourceLabel: "型号预置",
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

  it("shows the selected image model when the account has no matching endpoint", async () => {
    const acc = createAccount();
    const chat = createEndpointCatalog({
      providerId: acc.provider,
      offeringId: acc.offeringId,
      accountId: acc.id,
      accountDisplayName: acc.displayName,
      protocol: "openai-chat",
      bindingRevision: "bind-chat",
      state: {
        state: "ready",
        catalogRevision: "cat",
        fetchedAt: "2026-12-11T00:00:00Z",
        stale: false,
      },
      entries: [],
    });
    const family = createFamilyCatalog({
      providerId: acc.provider,
      offeringId: acc.offeringId,
      accountId: acc.id,
      accountDisplayName: acc.displayName,
      protocolFamily: "openai",
      state: chat.catalog,
      endpointCatalogs: [chat],
      models: [
        {
          modelId: "gpt-image-2.5-sunburst",
          displayName: "gpt-image-2.5-sunburst",
          presence: "remote",
          availableProtocols: [],
          configuredProtocols: [],
          inferredOperations: ["image-generation"],
          modelTypes: ["image"],
          typeSource: "preset",
          typeSourceLabel: "型号预置",
          isSavedTestModel: false,
        },
      ],
    });
    const snapshot = createModelSnapshot([chat], [family]);
    const wrapper = mount(CatalogPanel, {
      props: {
        snapshot,
        familyCatalog: family,
        endpointCatalogs: [chat],
        scope: "account",
      },
      global: {
        provide: {
          [graphServiceKey as symbol]: {
            refreshCatalog: vi.fn(fail),
            editManualModel: vi.fn(fail),
          },
        },
      },
    });
    expect(wrapper.text()).toContain("从左侧选择一个模型查看和编辑配置");
    // 目录行不展示模态图标，图标组只在编辑器标题区。
    expect(wrapper.find(".catalog-list .modality-icons").exists()).toBe(false);
    await wrapper.get(".catalog-list li button").trigger("click");
    expect(wrapper.text()).not.toContain("从左侧选择一个模型查看和编辑配置");
    expect(wrapper.text()).toContain("gpt-image-2.5-sunburst");
    expect(wrapper.text()).toContain("图像生成模型");
    expect(wrapper.get(".editor-unmatched-note").text()).toContain("该接入点未配置对应端点");
    expect(wrapper.get(".editor-subtitle-row .modality-icons").attributes("aria-label")).toBe(
      "输入：文本（主输入）；输出：图像（主输出）",
    );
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

describe("ModelFactsPanel read-only operations and remote catalog override (Phase 1)", () => {
  const source = {
    remote: (revision: string): FieldSource => ({
      kind: "remote",
      revision,
      checkedAt: null,
      referenceUrl: null,
    }),
    preset: (): FieldSource => ({
      kind: "preset",
      revision: "pack-1",
      checkedAt: "2026-11-15",
      referenceUrl: null,
    }),
    policy: (): FieldSource => ({
      kind: "policy",
      revision: "provider-profile-v1",
      checkedAt: null,
      referenceUrl: null,
    }),
    user: (scope: "account" | "offering"): FieldSource => ({
      kind: "user",
      scope,
      revision: "model-type",
      checkedAt: null,
      referenceUrl: null,
    }),
  };
  const chatEntry = (modelId = "gpt-4.1-mini") =>
    createEntry({ providerId: "openai", accountId: "acc-1", protocol: "openai-chat", modelId });
  const clickButton = async (wrapper: ReturnType<typeof mount>, text: string) => {
    const button = wrapper.findAll("button").find((b) => b.text().trim() === text);
    expect(button, `button "${text}"`).toBeDefined();
    await button!.trigger("click");
    await flushPromises();
  };
  const openPanel = async (wrapper: ReturnType<typeof mount>, title: string) => {
    const trigger = wrapper.findAll(".collapsible-trigger").find((b) => b.text().includes(title));
    expect(trigger, `panel "${title}"`).toBeDefined();
    await trigger!.trigger("click");
  };
  const digits = (text: string) => text.replace(/\D/g, "");

  function mountEditor(
    entry: ModelEntryView,
    options: { presets?: GraphModelSnapshot["presets"]; scope?: "account" | "offering" } = {},
  ) {
    const catalog = createEndpointCatalog({
      providerId: entry.selection.providerId,
      offeringId: "openai-api-key",
      accountId: entry.selection.accountId,
      accountDisplayName: "Self",
      protocol: entry.selection.protocol,
      familyBindingRevision: "frev-openai",
      bindingRevision: "brev-chat",
      state: {
        state: "ready",
        catalogRevision: "cat-1",
        fetchedAt: "2026-12-11T00:00:00Z",
        stale: false,
      },
      entries: [entry],
    });
    const snapshot: GraphModelSnapshot = {
      ...createModelSnapshot([catalog], []),
      presets: options.presets ?? [],
    };
    const saveModelDraft = vi.fn(async (_draft: SaveModelDraftRequest) => ({
      ok: true as const,
      value: snapshot,
    }));
    const previewModelDraft = vi.fn(
      async (_draft: SaveModelDraftRequest): Promise<ServiceResult<ModelEntryView>> => ({
        ok: true,
        value: {
          ...entry,
          fields: createFieldValues({ operations: { value: null, source: null } }),
        },
      }),
    );
    const service = {
      saveModelDraft,
      previewModelDraft,
      saveModelSelection: vi.fn(fail),
      previewRequest: vi.fn(fail),
    } as unknown as IGraphAgentService;
    const wrapper = mount(ModelFactsPanel, {
      props: { snapshot, entry, catalog, scope: options.scope ?? "account", readonly: false },
      global: { provide: { [graphServiceKey as symbol]: service } },
    });
    return { wrapper, saveModelDraft, previewModelDraft };
  }

  const reference = [
    {
      key: "openai/gpt-4.1-mini",
      vendor: "openai",
      modelId: "gpt-4.1-mini",
      displayName: "gpt-4.1-mini",
      revision: "pack-1",
      referenceUrl: null,
      checkedAt: "2026-11-15",
      family: "GPT-4.1",
      series: "gpt-4.1",
      operations: ["chat" as const],
    },
  ];

  async function chooseReference(wrapper: ReturnType<typeof mount>, key: string) {
    await wrapper.get(".preset-bar .rich-select-trigger").trigger("click");
    await wrapper.get(`.preset-bar [data-value="${key}"]`).trigger("click");
    await flushPromises();
  }

  it("puts the upstream family first without changing the order within groups or the catalog", async () => {
    const presets = ["GPT", "GLM", "Claude", "GLM"].map((family, i) => ({
      ...reference[0]!,
      family,
      modelId: family.toLowerCase() + "-" + i,
      key: "preset-" + i,
    }));
    const { wrapper } = mountEditor(chatEntry("glm-5.3-flashx-legal"), { presets });
    await wrapper.get(".preset-bar .rich-select-trigger").trigger("click");
    expect(
      wrapper.findAll(".preset-bar [data-value]").map((row) => row.attributes("data-value")),
    ).toEqual(["", "preset-1", "preset-3", "preset-0", "preset-2"]);
    expect(presets.map((item) => item.key)).toEqual([
      "preset-0",
      "preset-1",
      "preset-2",
      "preset-3",
    ]);
    await wrapper.get('.preset-bar input[type="search"]').setValue("glm-3");
    expect(
      wrapper.findAll(".preset-bar [data-value]").map((row) => row.attributes("data-value")),
    ).toEqual(["preset-3"]);
    wrapper.unmount();
  });

  it("requires confirmation only for a provisional prefix match", async () => {
    const entry = chatEntry("gpt-4.1-mini-legal");
    entry.presetKey = reference[0]!.key;
    entry.presetPrefixMatch = true;
    const { wrapper, saveModelDraft } = mountEditor(entry, { presets: reference });
    expect(wrapper.find(".preset-bar .config-dirty").exists()).toBe(true);
    expect(wrapper.get(".footer-status").text()).toContain("已更改 1 项");
    await clickButton(wrapper, "保存配置");
    expect(saveModelDraft.mock.calls[0]![0].presetKey).toBe(entry.presetKey);
    wrapper.unmount();
    const saved = mountEditor({ ...entry, presetPrefixMatch: false }, { presets: reference });
    expect(saved.wrapper.find(".preset-bar .config-dirty").exists()).toBe(false);
    saved.wrapper.unmount();
  });

  it("shows the new preset before saving while preserving local edits across tabs", async () => {
    const entry = chatEntry("custom");
    const { wrapper, saveModelDraft, previewModelDraft } = mountEditor(entry, {
      presets: reference,
    });
    const key = reference[0]!.key;
    const projected: ModelEntryView = {
      ...entry,
      presetKey: key,
      fields: createFieldValues({
        contextWindow: { value: 1047576, source: source.preset() },
        maxInputTokens: { value: 1000000, source: source.preset() },
        inputModalities: { value: ["text", "image"], source: source.preset() },
      }),
      parameters: { ...entry.parameters, temperature: 0.4 },
      parameterSources: { temperature: "preset" },
      prices: [
        {
          key: {
            kind: "input",
            unit: "1M tokens",
            currency: "USD",
            durationSeconds: null,
            tier: null,
          },
          amount: { value: "2", source: source.preset() },
        },
      ],
    };
    previewModelDraft.mockResolvedValueOnce({ ok: true, value: projected });
    const input = (field: string) => wrapper.get<HTMLInputElement>(`[data-field="${field}"] input`);
    const checkEdit = (key: string) => {
      const row = wrapper.get(`[data-field="${key}"]`);
      expect(row.get(".config-source-badge.is-local").text()).toBe("用户覆盖");
      expect(row.find(".config-dirty").exists()).toBe(true);
    };
    await input("maxInputTokens").setValue("4096");
    checkEdit("maxInputTokens");
    await clickButton(wrapper, "调用参数");
    await input("maxOutputTokens").setValue("1024");
    await clickButton(wrapper, "能力与限制");
    await chooseReference(wrapper, key);
    expect(input("contextWindow").element.value).toBe("1047576");
    expect(input("maxInputTokens").element.value).toBe("4096");
    expect(wrapper.get(".editor-subtitle-row .modality-icons").attributes("aria-label")).toContain(
      "图像（可选）",
    );
    expect(wrapper.get('[data-field="contextWindow"] .config-source-badge').text()).toBe(
      "型号预置",
    );
    expect(saveModelDraft).not.toHaveBeenCalled();
    await clickButton(wrapper, "调用参数");
    expect(input("temperature").element.value).toBe("0.4");
    expect(input("maxOutputTokens").element.value).toBe("1024");
    checkEdit("maxOutputTokens");
    await clickButton(wrapper, "价格");
    expect(input("input").element.value).toBe("2");
    await input("input").setValue("3");
    checkEdit("input");
    await clickButton(wrapper, "保存配置");
    expect(saveModelDraft.mock.calls[0]![0]).toMatchObject({
      presetKey: key,
      changes: [{ field: "maxInputTokens", operation: "set", value: 4096 }],
      parameterChanges: [{ field: "maxOutputTokens", operation: "set", value: 1024 }],
      priceChanges: [expect.objectContaining({ operation: "set", amount: "3" })],
    });
    wrapper.unmount();
  });

  it("recalculates pending resets for the new preset and automatic matching", async () => {
    const entry = chatEntry("custom");
    entry.accountOverrides.facts.contextWindow = 2048;
    entry.fields.contextWindow = { value: 2048, source: source.user("account") };
    const { wrapper, previewModelDraft } = mountEditor(entry, { presets: reference });
    previewModelDraft.mockImplementation(async (request) => {
      const cleared = request.changes.some(
        (c) => c.field === "contextWindow" && c.operation === "clear",
      );
      return {
        ok: true,
        value: {
          ...entry,
          presetKey: request.presetKey ?? null,
          fields: {
            ...entry.fields,
            contextWindow: cleared
              ? { value: request.presetKey ? 1047576 : 8192, source: source.preset() }
              : entry.fields.contextWindow,
          },
        },
      };
    });
    const field = wrapper.get('[data-field="contextWindow"]');
    const reset = async () => {
      await field.get(".dropdown-text-trigger").trigger("click");
      await clickButton(wrapper, "重置");
    };
    await reset();
    expect(field.get(".config-source-badge.is-preset").text()).toBe("型号预置");
    expect(field.find(".config-dirty").exists()).toBe(true);
    expect(field.get<HTMLInputElement>("input").element.value).toBe("8192");
    await chooseReference(wrapper, reference[0]!.key);
    expect(field.get<HTMLInputElement>("input").element.value).toBe("1047576");
    await chooseReference(wrapper, "");
    expect(field.get<HTMLInputElement>("input").element.value).toBe("8192");
    await reset();
    expect(field.get<HTMLInputElement>("input").element.value).toBe("2048");
    wrapper.unmount();
  });

  it("keeps the current draft if matching fails and restores the original defaults on discard", async () => {
    const entry = chatEntry("custom");
    const { wrapper, previewModelDraft } = mountEditor(entry, { presets: reference });
    const key = reference[0]!.key;
    const context = () =>
      wrapper.get<HTMLInputElement>('[data-field="contextWindow"] input').element.value;
    previewModelDraft
      .mockResolvedValueOnce({
        ok: true,
        value: {
          ...entry,
          presetKey: key,
          fields: createFieldValues({ contextWindow: { value: 999, source: source.preset() } }),
        },
      })
      .mockResolvedValueOnce({
        ok: false,
        error: { code: "validation", message: "预览失败", retryable: false },
      });
    await chooseReference(wrapper, key);
    expect(context()).toBe("999");
    await chooseReference(wrapper, "");
    expect(wrapper.get('[role="alert"]').text()).toContain("预览失败");
    expect(context()).toBe("999");
    expect(wrapper.get(".preset-bar .rich-select-trigger").text()).toContain("gpt-4.1-mini");
    await clickButton(wrapper, "放弃草稿");
    expect(context()).toBe("128000");
    wrapper.unmount();
  });

  it("ignores modality whitespace and distinguishes required fields from pending changes", async () => {
    const { wrapper } = mountEditor(chatEntry());
    for (const key of ["inputModalities", "outputModalities"]) {
      const field = wrapper.get(`[data-field="${key}"]`);
      expect(field.find("label").exists()).toBe(false);
      expect(field.get(".config-required").text()).toBe("*");
      await field.get(".modality-icons").trigger("click");
      await field.get(".modality-side").trigger("click");
      expect(field.find(".config-dirty").exists()).toBe(false);
    }
    await wrapper
      .get('[data-field="inputModalities"] [aria-label="输入：音频（未选）"]')
      .trigger("click");
    expect(wrapper.get('[data-field="inputModalities"] .config-dirty').text()).toBe("");
    expect(wrapper.get('[data-field="inputModalities"] .config-required').text()).toBe("*");
    expect(wrapper.find('[data-field="contextWindow"] .config-required').exists()).toBe(false);
    wrapper.unmount();
  });
  it("edits support using a checkbox and restores the mixed state through the source menu", async () => {
    const { wrapper, saveModelDraft } = mountEditor(chatEntry());
    const field = wrapper.get('[data-field="batchSupported"]');
    const control = field.get<HTMLInputElement>('input[type="checkbox"]');
    expect(control.element.indeterminate).toBe(true);
    expect(field.find(".rich-select").exists()).toBe(false);
    await control.setValue(true);
    expect(control.element.indeterminate).toBe(false);
    expect(field.text()).toContain("支持");
    await control.setValue(false);
    expect(field.text()).toContain("不支持");
    expect(field.find(".dropdown-text-trigger svg").exists()).toBe(true);
    await field.get(".dropdown-text-trigger").trigger("click");
    await clickButton(wrapper, "设为未知");
    expect(control.element.indeterminate).toBe(true);
    await clickButton(wrapper, "保存配置");
    expect(saveModelDraft.mock.calls[0]![0].changes).toEqual([
      { field: "batchSupported", operation: "set", value: "unknown" },
    ]);
    wrapper.unmount();
  });

  it("locks speech output, supports optional audio and enforces a nonempty input", async () => {
    const entry = createEntry({
      providerId: "openai",
      accountId: "acc-1",
      protocol: "openai-audio-speech",
      modelId: "speech",
    });
    entry.fields.outputModalities.value = ["audio"];
    const { wrapper, saveModelDraft } = mountEditor(entry);
    for (const key of ["toolCalling", "structuredOutput", "reasoningMode", "promptCacheRead"])
      expect(wrapper.find(`[data-field="${key}"]`).exists()).toBe(false);
    expect(wrapper.get('[data-field="primaryOutput"] input').attributes("disabled")).toBeDefined();
    expect(wrapper.get('[aria-label="输出：音频（主输出）"]').element.tagName).toBe("SPAN");
    const group = wrapper.get('[data-field="inputModalities"]');
    await group.get('[aria-label="输入：文本（主输入）"]').trigger("click");
    await clickButton(wrapper, "保存配置");
    expect(saveModelDraft).not.toHaveBeenCalled();
    expect(wrapper.get('[role="alert"]').text()).toContain("至少保留一项");
    await group.get('[aria-label="输入：文本（未选）"]').trigger("click");
    await group.get('[aria-label="输入：音频（未选）"]').trigger("click");
    expect(wrapper.get(".editor-subtitle-row .modality-icons").attributes("aria-label")).toContain(
      "音频（可选）",
    );
    await clickButton(wrapper, "保存配置");
    expect(saveModelDraft.mock.calls[0]![0].changes).toEqual([
      { field: "inputModalities", operation: "set", value: ["text", "audio"] },
    ]);
    wrapper.unmount();
  });
  it("applies image meters and template and edits asynchronous delivery separately", async () => {
    const entry = createEntry({
      providerId: "openai",
      accountId: "acc-1",
      protocol: "openai-images-generations",
      modelId: "image",
    });
    entry.fields.inputModalities.value = ["text", "image"];
    entry.fields.outputModalities.value = ["image", "text"];
    entry.parameterTemplate.fields.format = { type: "string" };
    const { wrapper } = mountEditor(entry);
    expect(wrapper.get(".editor-subtitle-row .modality-icons").attributes("aria-label")).toBe(
      "输入：文本（主输入）、图像（可选）；输出：图像（主输出）、文本（可选）",
    );
    await wrapper
      .get('[data-field="inputModalities"] [aria-label="输入：文本（主输入）"]')
      .trigger("click");
    expect(wrapper.get(".editor-subtitle-row .modality-icons").attributes("aria-label")).toContain(
      "输入：图像（主输入）",
    );
    await openPanel(wrapper, "高级限制与参数约束");
    await wrapper.get('[data-field="asyncMode"] .rich-select-trigger').trigger("click");
    await wrapper.get('[data-value="poll"]').trigger("click");
    expect(wrapper.get(".editor-subtitle-row").text()).toContain("异步 · 进度查询");
    await clickButton(wrapper, "调用参数");
    expect(wrapper.text()).toContain("输出格式");
    expect(wrapper.find('[data-field="tpm"]').exists()).toBe(false);
    expect(wrapper.find('[data-field="rpm"]').exists()).toBe(true);
    expect(wrapper.find('[data-field="asyncMode"]').exists()).toBe(false);
    await clickButton(wrapper, "价格");
    expect(wrapper.text()).toContain("输出单价 / 张");
    expect(wrapper.text()).not.toContain("缓存读取单价");
    wrapper.unmount();
  });
  it("colors offering values relative to the scope and keeps disabled fields resettable", async () => {
    const entry = chatEntry();
    entry.offeringOverrides.facts = {
      toolCalling: "unsupported",
      parallelToolCalling: "supported",
    };
    entry.fields.toolCalling = { value: "unsupported", source: source.user("offering") };
    for (const scope of ["account", "offering"] as const) {
      const { wrapper } = mountEditor(entry, { scope });
      const badge = wrapper.get('[data-field="toolCalling"] .config-source-badge');
      expect(badge.text()).toBe(scope === "offering" ? "用户覆盖" : "供应商默认");
      expect(badge.classes()).toContain(scope === "offering" ? "is-local" : "is-neutral");
      await openPanel(wrapper, "高级限制与参数约束");
      const field = wrapper.get('[data-field="parallelToolCalling"]');
      expect(field.get("input").attributes("disabled")).toBeDefined();
      await field.get(".dropdown-text-trigger").trigger("click");
      const options = field.findAll('[role="menuitem"]');
      expect(options[0]!.attributes("disabled")).toBeDefined();
      expect(options[1]!.attributes("disabled") !== undefined).toBe(scope === "account");
      wrapper.unmount();
    }
  });

  it("shows supported operations as read-only values that follow the model type", async () => {
    const entry: ModelEntryView = {
      ...chatEntry(),
      fields: createFieldValues({
        operations: { value: ["chat"], source: source.remote("cat-1") },
      }),
    };
    const { wrapper } = mountEditor(entry);
    await openPanel(wrapper, "高级限制与参数约束");
    const row = wrapper.get('[data-field="operations"]');
    expect(row.findAll(".tag-toggle-chip")).toHaveLength(0);
    expect(row.text()).not.toContain("设为未知");
    expect(row.text()).not.toContain("恢复继承");
    expect((row.get(".readonly-value").element as HTMLInputElement).value).toBe("对话与文本生成");
    expect(row.get(".config-source-badge").text()).toBe("远端目录");
    expect(row.text()).toContain("支持的操作跟随模型类型，不能直接修改");
    wrapper.unmount();
  });

  it("clears a legacy operations override through reset so the type returns to evidence", async () => {
    const base = chatEntry("gpt-image-1");
    const entry: ModelEntryView = {
      ...base,
      accountOverrides: { ...base.accountOverrides, facts: { operations: ["image-generation"] } },
      fields: createFieldValues({
        operations: { value: ["image-generation"], source: source.user("account") },
      }),
    };
    const { wrapper, saveModelDraft } = mountEditor(entry);
    await openPanel(wrapper, "高级限制与参数约束");
    const row = wrapper.get('[data-field="operations"]');
    expect((row.get(".readonly-value").element as HTMLInputElement).value).toBe("图像生成与编辑");
    expect(row.get(".config-source-badge").text()).toBe("用户覆盖");
    expect(row.text()).toContain("旧版本在此保存过「支持的操作」");
    await row.get(".dropdown-text-trigger").trigger("click");
    await clickButton(wrapper, "重置");
    expect(row.get(".config-dirty").attributes("aria-label")).toBe("未保存");
    expect((row.get(".readonly-value").element as HTMLInputElement).value).toBe("未知");
    await clickButton(wrapper, "保存配置");
    expect(saveModelDraft).toHaveBeenCalledOnce();
    expect(saveModelDraft.mock.calls[0]![0]).toMatchObject({
      scope: "account",
      changes: [{ field: "operations", operation: "clear" }],
      parameterChanges: [],
      priceChanges: [],
    });
    wrapper.unmount();
  });

  it("labels provider-policy values as inherited and leaves the control border untouched", async () => {
    const entry: ModelEntryView = {
      ...chatEntry(),
      fields: createFieldValues({
        reasoningOutputMode: { value: "summary", source: source.policy() },
      }),
    };
    const { wrapper } = mountEditor(entry);
    await openPanel(wrapper, "推理能力配置");
    const field = wrapper.get('[data-field="reasoningOutputMode"]');
    const badge = field.get(".config-source-badge");
    expect(badge.text()).toBe("供应商策略");
    expect(badge.classes()).toContain("is-neutral");
    expect(field.find(".config-reset-link").exists()).toBe(false);
    expect(field.get(".rich-select-trigger").classes()).toEqual(["rich-select-trigger"]);
    wrapper.unmount();
  });

  it("overrides the remote catalog with preset values only after confirmation", async () => {
    const entry: ModelEntryView = {
      ...chatEntry(),
      presetKey: "openai/gpt-4.1-mini",
      routeFacts: { contextWindow: 1200, inputModalities: ["text"] },
      presetOverRemoteOptions: { contextWindow: 1047576, inputModalities: ["text", "image"] },
      fields: createFieldValues({
        contextWindow: { value: 1200, source: source.remote("cat-1") },
        inputModalities: { value: ["text"], source: source.remote("cat-1") },
      }),
    };
    const { wrapper, saveModelDraft } = mountEditor(entry, { presets: reference });
    const trigger = wrapper.get(".preset-over-remote");
    expect(trigger.attributes("disabled")).toBeUndefined();
    await trigger.trigger("click");
    const dialog = wrapper.get("dialog");
    expect(dialog.text()).toContain("参考型号 gpt-4.1-mini");
    const rows = dialog
      .findAll("tbody tr")
      .map((row) => row.findAll("td").map((cell) => cell.text()));
    expect(rows.map((row) => row[0])).toEqual(["上下文窗口", "输入模态"]);
    expect(digits(rows[0]![1]!)).toBe("1200");
    expect(digits(rows[0]![2]!)).toBe("1047576");
    expect(rows[1]!.slice(1)).toEqual(["文本", "文本、图像"]);
    expect(dialog.text()).toContain("本操作没有整体回退");
    await clickButton(wrapper, "确认覆盖");
    expect(saveModelDraft).toHaveBeenCalledOnce();
    const draft = saveModelDraft.mock.calls[0]![0];
    expect(draft).toMatchObject({
      scope: "account",
      changes: [],
      parameterChanges: [],
      priceChanges: [],
      expectedPackRevision: "pack-1",
      applyPresetOverRemote: true,
    });
    expect(draft).not.toHaveProperty("presetKey");
    expect(draft).not.toHaveProperty("presetOverRemote");
    expect(wrapper.find("dialog").exists()).toBe(false);
    expect(wrapper.get(".footer-status").text()).toContain("已改用型号预置的取值");
    wrapper.unmount();
  });

  it("keeps the override action unavailable without candidates or with unsaved edits", async () => {
    const entry: ModelEntryView = {
      ...chatEntry(),
      presetKey: "openai/gpt-4.1-mini",
      routeFacts: { contextWindow: 1200 },
      presetOverRemoteOptions: { contextWindow: 1047576, inputModalities: ["text", "image"] },
      // contextWindow 已取预置值，inputModalities 已被本层覆盖，没有可改用的字段。
      presetOverRemote: ["contextWindow"],
      accountOverrides: {
        facts: { inputModalities: ["text", "audio"] },
        prices: [],
        parameters: {},
      },
      fields: createFieldValues({
        contextWindow: { value: 1047576, source: source.preset() },
        inputModalities: { value: ["text", "audio"], source: source.user("account") },
      }),
    };
    const { wrapper } = mountEditor(entry, { presets: reference });
    const trigger = wrapper.get(".preset-over-remote");
    expect(trigger.attributes("disabled")).toBeDefined();
    expect(trigger.attributes("title")).toBe("没有预置与远端目录同时提供取值的字段");
    wrapper.unmount();

    const fresh: ModelEntryView = {
      ...chatEntry(),
      presetKey: "openai/gpt-4.1-mini",
      routeFacts: { contextWindow: 1200 },
      presetOverRemoteOptions: { contextWindow: 1047576 },
      fields: createFieldValues({ contextWindow: { value: 1200, source: source.remote("cat-1") } }),
    };
    const editable = mountEditor(fresh, { presets: reference });
    await editable.wrapper.get('[data-field="maxOutputTokens"] input').setValue("4096");
    expect(editable.wrapper.get(".preset-over-remote").attributes("disabled")).toBeDefined();
    expect(editable.wrapper.get(".preset-over-remote").attributes("title")).toBe(
      "请先保存或放弃未保存的修改",
    );
    editable.wrapper.unmount();
  });

  it("resets one overridden field back to the remote value and leaves the others recorded", async () => {
    const entry: ModelEntryView = {
      ...chatEntry(),
      presetKey: "openai/gpt-4.1-mini",
      presetOverRemote: ["contextWindow", "maxOutputTokens", "toolCalling"],
      presetOverRemoteOptions: { contextWindow: 1047576, maxOutputTokens: 32768 },
      // toolCalling 取预置值，但远端目录没有它的取值，不能重置。
      routeFacts: { contextWindow: 1200, maxOutputTokens: 8192 },
      fields: createFieldValues({
        contextWindow: { value: 1047576, source: source.preset() },
        maxOutputTokens: { value: 32768, source: source.preset() },
        toolCalling: { value: "supported", source: source.preset() },
      }),
    };
    const { wrapper, saveModelDraft } = mountEditor(entry, { presets: reference });
    const contextWindow = wrapper.get('[data-field="contextWindow"]');
    expect(contextWindow.get(".config-source-badge").text()).toBe("型号预置");
    expect(wrapper.find('[data-field="maxOutputTokens"] .dropdown-text-trigger').exists()).toBe(
      true,
    );
    expect(wrapper.find('[data-field="toolCalling"] .link-action').exists()).toBe(false);
    await contextWindow.get(".dropdown-text-trigger").trigger("click");
    await clickButton(wrapper, "重置");
    expect(wrapper.get(".footer-status").text()).toContain("已更改 1 项");
    expect(contextWindow.get(".config-source-badge").text()).toBe("远端目录");
    expect((contextWindow.get("input").element as HTMLInputElement).value).toBe("1200");
    await clickButton(wrapper, "保存配置");
    expect(saveModelDraft).toHaveBeenCalledOnce();
    expect(saveModelDraft.mock.calls[0]![0]).toMatchObject({
      presetOverRemote: ["maxOutputTokens", "toolCalling"],
      changes: [],
    });
    wrapper.unmount();
  });

  it("drops an unsaved edit on reset and leaves a saved override until the reset is saved", async () => {
    const entry: ModelEntryView = {
      ...chatEntry(),
      accountOverrides: {
        facts: { toolCalling: "unsupported" },
        prices: [],
        parameters: {},
      },
      fields: createFieldValues({
        toolCalling: { value: "unsupported", source: source.user("account") },
      }),
    };
    const { wrapper, saveModelDraft } = mountEditor(entry);
    // 没有已保存的覆盖：重置直接放弃本次修改，回到保存前的取值。
    await wrapper.get('[data-field="maxOutputTokens"] input').setValue("4096");
    expect(wrapper.get(".footer-status").text()).toContain("已更改 1 项");
    await wrapper.get('[data-field="maxOutputTokens"] .dropdown-text-trigger').trigger("click");
    await clickButton(wrapper, "重置");
    expect(wrapper.get(".footer-status").text()).toContain("当前无未保存更改");
    expect(
      (wrapper.get('[data-field="maxOutputTokens"] input').element as HTMLInputElement).value,
    ).toBe("16384");
    expect(saveModelDraft).not.toHaveBeenCalled();
    // 有已保存的覆盖：重置生成待保存的清除，保存后覆盖消失。
    const toolCalling = wrapper.get('[data-field="toolCalling"]');
    expect(toolCalling.get(".config-source-badge").text()).toBe("用户覆盖");
    await toolCalling.get(".dropdown-text-trigger").trigger("click");
    await clickButton(wrapper, "重置");
    expect(toolCalling.get(".config-source-badge").text()).toBe("未知");
    expect(toolCalling.find(".config-dirty").exists()).toBe(true);
    await clickButton(wrapper, "保存配置");
    expect(saveModelDraft.mock.calls[0]![0]).toMatchObject({
      changes: [{ field: "toolCalling", operation: "clear" }],
    });
    wrapper.unmount();
  });

  it("keeps catalog rows free of modality icons and marks unverified models in the editor header", async () => {
    const acc = createAccount();
    const base = createEntry({
      providerId: acc.provider,
      accountId: acc.id,
      protocol: "openai-chat",
      modelId: "unverified-model",
    });
    const entry: ModelEntryView = {
      ...base,
      modelTypes: [],
      typeSource: "unverified",
      typeSourceLabel: "待核实",
    };
    const chat = createEndpointCatalog({
      providerId: acc.provider,
      offeringId: acc.offeringId,
      accountId: acc.id,
      accountDisplayName: acc.displayName,
      protocol: "openai-chat",
      bindingRevision: "brev-chat",
      state: {
        state: "ready",
        catalogRevision: "cat",
        fetchedAt: "2026-12-11T00:00:00Z",
        stale: false,
      },
      entries: [entry],
    });
    const family = createFamilyCatalog({
      providerId: acc.provider,
      offeringId: acc.offeringId,
      accountId: acc.id,
      accountDisplayName: acc.displayName,
      protocolFamily: "openai",
      state: chat.catalog,
      endpointCatalogs: [chat],
      models: [
        {
          modelId: "unverified-model",
          displayName: "unverified-model",
          presence: "remote",
          availableProtocols: ["openai-chat"],
          configuredProtocols: [],
          inferredOperations: [],
          modelTypes: [],
          typeSource: "unverified",
          typeSourceLabel: "待核实",
          isSavedTestModel: false,
        },
      ],
    });
    const previewModelDraft = vi.fn(async () => ({ ok: true, value: base }));
    const saveModelDraft = vi.fn(async () => ({
      ok: false,
      error: {
        code: "validation",
        message: "不适用",
        fields: [{ path: "toolCalling", message: "类型不适用" }],
      },
    }));
    const wrapper = mount(CatalogPanel, {
      props: {
        snapshot: createModelSnapshot([chat], [family]),
        familyCatalog: family,
        endpointCatalogs: [chat],
        scope: "account",
      },
      global: {
        provide: {
          [graphServiceKey as symbol]: {
            previewModelDraft,
            saveModelDraft,
            refreshCatalog: vi.fn(fail),
            editManualModel: vi.fn(fail),
          },
        },
      },
    });
    const item = wrapper.get(".catalog-list li button");
    expect(item.text()).toContain("待核实");
    expect(item.find(".modality-icons").exists()).toBe(false);
    await item.trigger("click");
    const subtitle = wrapper.get(".editor-subtitle-row");
    expect(subtitle.text()).toContain("待核实");
    // 待核实的型号显示问号，不显示端点类型给出的默认模态。
    expect(subtitle.get(".modality-icons").attributes("aria-label")).toBe("模态待核实");
    expect(subtitle.get(".modality-badge.is-unknown").attributes("aria-label")).toBe("模态待核实");
    expect(subtitle.findAll('[aria-label^="输入："]')).toHaveLength(0);
    expect(subtitle.findAll('[aria-label^="输出："]')).toHaveLength(0);
    expect(item.get(".model-type-badge").attributes("aria-label")).toBe("待核实");
    expect(wrapper.find(".editor-tabs").exists()).toBe(false);
    await wrapper.get(".editor-type .rich-select-trigger").trigger("click");
    await wrapper.get('[data-value="text-llm"]').trigger("click");
    await flushPromises();
    expect(previewModelDraft).toHaveBeenCalledWith(
      expect.objectContaining({ modelType: "text-llm" }),
    );
    expect(wrapper.get(".editor-type .config-source-badge").text()).toBe("用户覆盖");
    await wrapper.get('[data-field="toolCalling"] .dropdown-text-trigger').trigger("click");
    await clickButton(wrapper, "设为未知");
    expect(wrapper.get('[data-field="toolCalling"] .config-source-badge.is-local').text()).toBe(
      "用户覆盖",
    );
    await clickButton(wrapper, "保存配置");
    expect(saveModelDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        modelType: "text-llm",
        changes: [{ field: "toolCalling", operation: "set", value: "unknown" }],
      }),
    );
    expect(wrapper.get('[role="alert"]').text()).toContain("类型不适用");
    expect(wrapper.find('[data-field="toolCalling"] .config-dirty').exists()).toBe(true);
    await clickButton(wrapper, "放弃草稿");
    expect(wrapper.find(".editor-tabs").exists()).toBe(false);
    wrapper.unmount();
  });
});
