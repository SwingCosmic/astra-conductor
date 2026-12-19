import { flushPromises, mount } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";
import type {
  EndpointProtocol,
  FieldSource,
  ModelCatalogSourceKind,
  ProviderManagementSnapshot,
  PublicAccount,
  ServiceResult,
} from "@astra-conductor/contract/common";
import type {
  AccountCatalogSummary,
  ChangeModelPackRequest,
  GraphModelSnapshot,
  IGraphAgentService,
  ListModelsRequest,
  ModelDetailView,
  ModelEndpointSupport,
  ModelEntryView,
  ModelFieldValues,
  ModelListItem,
  ModelListPage,
  OpenRouterCandidate,
  SaveModelDraftRequest,
} from "@astra-conductor/contract/graph-agent";
import { modelEndpointDescriptor } from "@astra-conductor/contract/common";
import { ICON_ASSET_META } from "@astra-conductor/shared-ui";
import ModelsPage from "../src/pages/ModelsPage.vue";
import CatalogPanel from "../src/components/models/CatalogPanel.vue";
import ModelFactsPanel from "../src/components/models/ModelFactsPanel.vue";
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
      : {
          maxOutputTokens: null,
          contextWindow: null,
          effort: null,
          size: null,
          quality: null,
        },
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
      preview: isChat
        ? { state: "enabled" }
        : { state: "disabled", reason: "媒体端点不支持预览" },
    },
  };
}

function createAccountCatalog(params: {
  providerId: string;
  offeringId: string;
  accountId: string;
  accountDisplayName: string;
  protocols: EndpointProtocol[];
  bindingRevisions?: Partial<Record<EndpointProtocol, string>>;
  state: AccountCatalogSummary["catalog"];
  discoveryMode?: AccountCatalogSummary["discoveryMode"];
  sources?: AccountCatalogSummary["sources"];
  refresh?: AccountCatalogSummary["refresh"];
  register?: AccountCatalogSummary["register"];
  configuredModels?: AccountCatalogSummary["configuredModels"];
}): AccountCatalogSummary {
  const endpoints = params.protocols.map(protocol => {
    const ep = modelEndpointDescriptor(protocol);
    return {
      protocol,
      protocolFamily: ep.protocolFamily,
      label: ep.label,
      modelType: ep.modelType,
      operation: ep.operation,
      bindingRevision: params.bindingRevisions?.[protocol] ?? `brev-${protocol}`,
      register: params.register ?? { state: "enabled" as const },
    };
  });
  const families = [...new Set(endpoints.map(ep => ep.protocolFamily))];
  const sources: AccountCatalogSummary["sources"] =
    params.sources ??
    families.map(family => ({
      source: family as ModelCatalogSourceKind,
      state: params.state.state === "ready" ? "ready" : "not-loaded",
      fetchedAt: params.state.state === "ready" ? params.state.fetchedAt : null,
      catalogRevision:
        params.state.state === "ready" ? params.state.catalogRevision : null,
      modelCount: 0,
      error: null,
    }));
  return {
    providerId: params.providerId,
    offeringId: params.offeringId,
    accountId: params.accountId,
    accountDisplayName: params.accountDisplayName,
    discoveryMode: params.discoveryMode ?? "protocol-native",
    catalog: params.state,
    refreshing: false,
    incomplete: false,
    sources,
    families,
    endpoints,
    refresh: params.refresh ?? { state: "enabled" },
    register: params.register ?? { state: "enabled" },
    configuredModels: params.configuredModels ?? [],
  };
}

function createEndpointSupport(
  protocols: EndpointProtocol[],
  overrides: Partial<ModelEndpointSupport> = {},
): ModelEndpointSupport {
  const items = protocols.map(protocol => ({
    protocol,
    protocolFamily: modelEndpointDescriptor(protocol).protocolFamily,
    bindingRevision: `brev-${protocol}`,
  }));
  return {
    mode: "auto",
    compatibleEndpoints: items,
    autoAvailableEndpoints: items,
    selectedEndpoints: [],
    effectiveEndpoints: items,
    executableEndpoints: items,
    ...overrides,
  };
}

function createModelDetail(
  entry: ModelEntryView,
  overrides: Partial<ModelDetailView> & {
    offeringId?: string;
    scope?: "account" | "offering";
  } = {},
): ModelDetailView {
  const protocol = entry.selection.protocol;
  return {
    providerId: entry.selection.providerId,
    offeringId: overrides.offeringId ?? "openai-api-key",
    accountId: entry.selection.accountId,
    scope: overrides.scope ?? "account",
    modelId: entry.selection.modelId,
    displayName: entry.displayName,
    presence: entry.presence,
    modelType: entry.typeSource === "unverified" ? null : entry.modelType,
    typeSource: entry.typeSource,
    typeSourceLabel: entry.typeSourceLabel,
    settingsRevision: entry.settingsRevision,
    endpointSupport: overrides.endpointSupport ?? createEndpointSupport([protocol]),
    sharedEntry: "sharedEntry" in overrides ? (overrides.sharedEntry ?? null) : entry,
    endpointEntries: overrides.endpointEntries ?? { [protocol]: entry },
    overriddenProtocols: overrides.overriddenProtocols ?? [],
    sources: overrides.sources ?? [],
    summaryFields: overrides.summaryFields ?? {},
    fieldConflicts: overrides.fieldConflicts ?? [],
    familyVariants: overrides.familyVariants ?? [],
    endpointDeclarations: overrides.endpointDeclarations ?? [],
    endpointDeclarationState: overrides.endpointDeclarationState ?? "not-returned",
    catalogPrices: overrides.catalogPrices ?? [],
    catalogRateCard: overrides.catalogRateCard ?? null,
    ...(overrides.catalogAnomaly ? { catalogAnomaly: overrides.catalogAnomaly } : {}),
  };
}

function createListPage(
  accountCatalog: AccountCatalogSummary,
  items: ModelListItem[],
  req: Partial<ListModelsRequest> = {},
): ModelListPage {
  const filtered = items.filter(item => {
    if (
      req.protocolFamily &&
      !item.effectiveProtocols.some(
        protocol =>
          modelEndpointDescriptor(protocol).protocolFamily === req.protocolFamily,
      )
    ) {
      return false;
    }
    if (req.protocol && !item.effectiveProtocols.includes(req.protocol)) return false;
    if (req.modelType && item.modelType !== req.modelType) return false;
    if (req.status === "configured" && !item.configured) return false;
    if (req.status === "executable" && !item.executable) return false;
    if (req.status === "anomaly" && !item.catalogAnomaly) return false;
    if (req.status === "unadapted" && item.unadaptedProtocolCount === 0) return false;
    if (req.search) {
      const q = req.search.toLowerCase();
      if (
        !item.modelId.toLowerCase().includes(q) &&
        !item.displayName.toLowerCase().includes(q)
      ) {
        return false;
      }
    }
    return true;
  });
  return {
    providerId: accountCatalog.providerId,
    offeringId: accountCatalog.offeringId,
    accountId: accountCatalog.accountId,
    scope: req.scope ?? "account",
    discoveryMode: accountCatalog.discoveryMode,
    catalog: accountCatalog.catalog,
    refreshing: accountCatalog.refreshing,
    incomplete: accountCatalog.incomplete,
    sources: accountCatalog.sources,
    total: filtered.length,
    page: req.page ?? 1,
    pageSize: req.pageSize ?? 200,
    counts: {
      all: items.length,
      configured: items.filter(i => i.configured).length,
      executable: items.filter(i => i.executable).length,
      anomaly: items.filter(i => Boolean(i.catalogAnomaly)).length,
      unadapted: items.filter(i => i.unadaptedProtocolCount > 0).length,
    },
    items: filtered,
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
  accountCatalogs: AccountCatalogSummary[],
  revision = 1,
  overrides: Partial<GraphModelSnapshot> = {},
): GraphModelSnapshot {
  return {
    stamp: { instanceId: "inst-ga", scope: "graph-agent.models", revision },
    backend: { contextId: "ctx-ga", selected: "private", active: "private" },
    generatedAt: "2026-11-30T00:00:00Z",
    settingsRevision: "settings-" + revision,
    pack: { active: "pack-1", previous: null, updateConfigured: false },
    families: [],
    presets: [],
    accountCatalogs,
    ...overrides,
  };
}

describe("ModelsPage preset model pack modal (Phase 6)", () => {
  it("opens the preset model pack modal from the top bar, runs import/update/rollback actions, and closes cleanly", async () => {
    let snap = createModelSnapshot([], 1, {
      pack: { active: "pack-2026.12", previous: "pack-2026.11", updateConfigured: true },
    });
    const changeModelPack = vi.fn(async (req: ChangeModelPackRequest) => {
      if (req.action === "rollback") {
        snap = createModelSnapshot([], 2, {
          pack: { active: "pack-2026.11", previous: null, updateConfigured: false },
        });
      }
      return { ok: true as const, value: snap };
    });
    const service = {
      getSnapshot: vi.fn(async () => ({ ok: true as const, value: snap })),
      subscribe: () => () => {},
      changeModelPack,
      customProviders: { list: vi.fn(async () => ({ ok: true as const, value: [] })) },
      providers: {
        getSnapshot: vi.fn(async () => ({
          ok: true as const,
          value: createProviderSnapshot([]),
        })),
        subscribe: () => () => {},
      },
    } as unknown as IGraphAgentService;

    const wrapper = mount(ModelsPage, {
      global: { provide: { [graphServiceKey as symbol]: service } },
    });
    await flushPromises();

    // 打开顶栏「预置模型数据」模态框
    const trigger = wrapper
      .findAll("button")
      .find(b => b.text().trim() === "预置模型数据")!;
    await trigger.trigger("click");
    const dialog = wrapper.get("dialog");
    expect(dialog.text()).toContain("预置模型数据");
    expect(dialog.text()).toContain("pack-2026.12");
    expect(dialog.text()).toContain("pack-2026.11");
    expect(dialog.text()).toContain("已配置");

    // 1. 导入本地 JSON 包
    const packPayload = {
      schemaVersion: 2 as const,
      revision: "pack-local",
      manifest: [],
      files: [],
    };
    const fileInput = dialog.get<HTMLInputElement>("input.file-picker");
    const mockFile = {
      name: "pack.json",
      text: async () => JSON.stringify(packPayload),
    } as unknown as File;
    Object.defineProperty(fileInput.element, "files", {
      value: [mockFile],
      configurable: true,
    });
    await fileInput.trigger("change");
    await flushPromises();
    expect(changeModelPack).toHaveBeenCalledWith({
      instanceId: "inst-ga",
      contextId: "ctx-ga",
      expectedSettingsRevision: "settings-1",
      action: "import",
      pack: packPayload,
    });

    // 2. 在线检查并启用更新
    const updateBtn = dialog
      .findAll("button")
      .find(b => b.text().trim() === "检查并启用更新")!;
    await updateBtn.trigger("click");
    await flushPromises();
    expect(changeModelPack).toHaveBeenCalledWith({
      instanceId: "inst-ga",
      contextId: "ctx-ga",
      expectedSettingsRevision: "settings-1",
      action: "update",
    });

    // 3. 回滚至历史修订并刷新弹窗状态
    const rollbackBtn = dialog
      .findAll("button")
      .find(b => b.text().includes("回滚至 pack-2026.11"))!;
    await rollbackBtn.trigger("click");
    await flushPromises();
    expect(changeModelPack).toHaveBeenCalledWith({
      instanceId: "inst-ga",
      contextId: "ctx-ga",
      expectedSettingsRevision: "settings-1",
      action: "rollback",
    });
    expect(dialog.text()).toContain("pack-2026.11");
    expect(dialog.text()).toContain("暂无历史修订");
    expect(dialog.text()).toContain("尚未配置更新源");
    expect(
      dialog
        .findAll("button")
        .find(b => b.text().trim() === "检查并启用更新")!
        .attributes("disabled"),
    ).toBeDefined();
    expect(
      dialog
        .findAll("button")
        .find(b => b.text().trim() === "回滚")!
        .attributes("disabled"),
    ).toBeDefined();

    // 4. 关闭弹窗
    await dialog
      .findAll("button")
      .find(b => b.text().trim() === "关闭")!
      .trigger("click");
    expect(wrapper.find("dialog").exists()).toBe(false);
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
    user: (scope: "account" | "offering"): FieldSource => ({
      kind: "user",
      scope,
      revision: "model-type",
      checkedAt: null,
      referenceUrl: null,
    }),
  };
  const chatEntry = (modelId = "gpt-4.1-mini") =>
    createEntry({
      providerId: "openai",
      accountId: "acc-1",
      protocol: "openai-chat",
      modelId,
    });
  const clickButton = async (wrapper: ReturnType<typeof mount>, text: string) => {
    const button = wrapper.findAll("button").find(b => b.text().trim() === text);
    expect(button, `button "${text}"`).toBeDefined();
    await button!.trigger("click");
    await flushPromises();
  };
  const openPanel = async (wrapper: ReturnType<typeof mount>, title: string) => {
    const trigger = wrapper
      .findAll(".collapsible-trigger")
      .find(b => b.text().includes(title));
    expect(trigger, `panel "${title}"`).toBeDefined();
    await trigger!.trigger("click");
  };
  const digits = (text: string) => text.replace(/\D/g, "");

  function mountEditor(
    entry: ModelEntryView,
    options: {
      presets?: GraphModelSnapshot["presets"];
      scope?: "account" | "offering";
      protocols?: EndpointProtocol[];
      detail?: Partial<ModelDetailView>;
    } = {},
  ) {
    const scope = options.scope ?? "account";
    const protocols = options.protocols ?? [entry.selection.protocol];
    const accountCatalog = createAccountCatalog({
      providerId: entry.selection.providerId,
      offeringId: "openai-api-key",
      accountId: entry.selection.accountId,
      accountDisplayName: "Self",
      protocols,
      state: {
        state: "ready",
        catalogRevision: "cat-1",
        fetchedAt: "2026-12-11T00:00:00Z",
        stale: false,
      },
    });
    const detail = createModelDetail(entry, {
      offeringId: accountCatalog.offeringId,
      scope,
      endpointSupport: createEndpointSupport(protocols),
      ...options.detail,
    });
    const snapshot: GraphModelSnapshot = createModelSnapshot([accountCatalog], 1, {
      presets: options.presets ?? [],
    });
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
    const matchOpenRouter = vi.fn<IGraphAgentService["matchOpenRouter"]>();
    const service = {
      matchOpenRouter,
      saveModelDraft,
      previewModelDraft,
      previewRequest: vi.fn(fail),
    } as unknown as IGraphAgentService;
    const wrapper = mount(ModelFactsPanel, {
      props: { snapshot, accountCatalog, detail, scope, readonly: false },
      global: { provide: { [graphServiceKey as symbol]: service } },
    });
    return { wrapper, saveModelDraft, previewModelDraft, matchOpenRouter };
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

  const candidate: OpenRouterCandidate = {
    matchId: "import-a",
    displayName: "Example",
    modelId: "fixture/example",
    modelTypes: ["text-llm"],
    observedAt: "2026-12-01T00:00:00.000Z",
    referenceUrl: "https://fixture.invalid/catalog",
    changes: [{ field: "contextWindow", operation: "set", value: 128000 }],
    parameterChanges: [{ field: "temperature", operation: "set", value: 0 }],
    priceChanges: [],
    skipped: [
      { field: "batchSupported", label: "批处理支持", reason: "来源未提供此字段" },
    ],
  };
  it("imports equal values as explicit changes without changing the selection or other edits", async () => {
    const { wrapper, saveModelDraft, matchOpenRouter } = mountEditor(chatEntry());
    matchOpenRouter.mockImplementation(async req => ({
      ok: true,
      value: { draftRevision: req.draftRevision, candidates: [candidate] },
    }));
    await wrapper.get('[data-field="maxOutputTokens"] input').setValue("1024");
    await clickButton(wrapper, "从 OpenRouter 匹配");
    expect(wrapper.get('[data-field="contextWindow"]').text()).toContain("用户覆盖");
    const feedback = wrapper.get(".match-feedback-card");
    expect(feedback.text()).toContain("已从 OpenRouter 填入草稿");
    expect(feedback.text()).toContain("fixture/example");
    expect(feedback.get(".match-skipped-list").text()).toContain("批处理支持");
    expect(feedback.get(".match-skipped-list").text()).toContain("来源未提供此字段");
    await clickButton(wrapper, "保存配置");
    const draft = saveModelDraft.mock.calls[0]![0];
    expect(draft.matchId).toBe("import-a");
    expect(draft.changes).toEqual(
      expect.arrayContaining([
        { field: "contextWindow", operation: "set", value: 128000 },
        { field: "maxOutputTokens", operation: "set", value: 1024 },
      ]),
    );
    expect(draft.parameterChanges).toEqual(candidate.parameterChanges);
    expect(draft.selection.modelId).toBe("gpt-4.1-mini");
    expect(draft.endpointSelection).toBeUndefined();
    wrapper.unmount();
  });
  it("requires a choice, rejects incompatible types and leaves the draft intact on errors and misses", async () => {
    const { wrapper, matchOpenRouter } = mountEditor(chatEntry());
    matchOpenRouter
      .mockImplementationOnce(async req => ({
        ok: true,
        value: { draftRevision: req.draftRevision, candidates: [] },
      }))
      .mockImplementationOnce(fail)
      .mockImplementationOnce(async req => ({
        ok: true,
        value: {
          draftRevision: req.draftRevision,
          candidates: [
            candidate,
            {
              ...candidate,
              modelId: "fixture/video",
              matchId: "other",
              modelTypes: ["video"],
            },
          ],
        },
      }));
    await clickButton(wrapper, "从 OpenRouter 匹配");
    expect(wrapper.text()).toContain("未找到对应模型");
    await clickButton(wrapper, "从 OpenRouter 匹配");
    expect(wrapper.text()).toContain("未实现");
    await clickButton(wrapper, "从 OpenRouter 匹配");
    expect(wrapper.findAll(".match-choice")).toHaveLength(2);
    expect(wrapper.find(".dirty-counter").exists()).toBe(false);
    await wrapper.findAll(".match-choice")[1]!.trigger("click");
    expect(wrapper.text()).toContain("类型不一致");
    expect(wrapper.find(".dirty-counter").exists()).toBe(false);
    wrapper.unmount();
  });
  it("ignores late responses after an edit and discards imported changes", async () => {
    const { wrapper, matchOpenRouter } = mountEditor(chatEntry());
    let release!: () => void;
    const wait = new Promise<void>(resolve => {
      release = resolve;
    });
    matchOpenRouter.mockImplementation(async req => {
      await wait;
      return {
        ok: true,
        value: { draftRevision: req.draftRevision, candidates: [candidate] },
      };
    });
    await wrapper.get(".match-router").trigger("click");
    expect(wrapper.get(".match-router").attributes("disabled")).toBeDefined();
    await wrapper.get('[data-field="contextWindow"] input').setValue("512");
    release();
    await flushPromises();
    expect(
      (wrapper.get('[data-field="contextWindow"] input').element as HTMLInputElement)
        .value,
    ).toBe("512");
    await clickButton(wrapper, "从 OpenRouter 匹配");
    await clickButton(wrapper, "放弃草稿");
    expect(wrapper.find(".dirty-counter").exists()).toBe(false);
    wrapper.unmount();
  });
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
      wrapper
        .findAll(".preset-bar [data-value]")
        .map(row => row.attributes("data-value")),
    ).toEqual(["", "preset-1", "preset-3", "preset-0", "preset-2"]);
    expect(presets.map(item => item.key)).toEqual([
      "preset-0",
      "preset-1",
      "preset-2",
      "preset-3",
    ]);
    await wrapper.get('.preset-bar input[type="search"]').setValue("glm-3");
    expect(
      wrapper
        .findAll(".preset-bar [data-value]")
        .map(row => row.attributes("data-value")),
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
    const saved = mountEditor(
      { ...entry, presetPrefixMatch: false },
      { presets: reference },
    );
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
    const input = (field: string) =>
      wrapper.get<HTMLInputElement>(`[data-field="${field}"] input`);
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
    expect(
      wrapper.get(".editor-subtitle-row .modality-icons").attributes("aria-label"),
    ).toContain("图像（可选）");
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
    previewModelDraft.mockImplementation(async request => {
      const cleared = request.changes.some(
        c => c.field === "contextWindow" && c.operation === "clear",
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
          fields: createFieldValues({
            contextWindow: { value: 999, source: source.preset() },
          }),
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
    expect(wrapper.get(".preset-bar .rich-select-trigger").text()).toContain(
      "gpt-4.1-mini",
    );
    await clickButton(wrapper, "放弃草稿");
    expect(context()).toBe("128000");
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
    for (const key of [
      "toolCalling",
      "structuredOutput",
      "reasoningMode",
      "promptCacheRead",
    ])
      expect(wrapper.find(`[data-field="${key}"]`).exists()).toBe(false);
    expect(
      wrapper.get('[data-field="primaryOutput"] input').attributes("disabled"),
    ).toBeDefined();
    expect(
      wrapper.get('.modality-badge[data-direction="output"][data-modality="audio"]')
        .element.tagName,
    ).toBe("SPAN");
    const group = wrapper.get('[data-field="inputModalities"]');
    await group
      .get('.modality-badge[data-direction="input"][data-modality="text"]')
      .trigger("click");
    await clickButton(wrapper, "保存配置");
    expect(saveModelDraft).not.toHaveBeenCalled();
    expect(wrapper.get('[role="alert"]').text()).toContain("至少保留一项");
    await group
      .get('.modality-badge[data-direction="input"][data-modality="text"]')
      .trigger("click");
    await group
      .get('.modality-badge[data-direction="input"][data-modality="audio"]')
      .trigger("click");
    expect(
      wrapper.get(".editor-subtitle-row .modality-icons").attributes("aria-label"),
    ).toContain("音频（可选）");
    await clickButton(wrapper, "保存配置");
    expect(saveModelDraft.mock.calls[0]![0].changes).toEqual([
      { field: "inputModalities", operation: "set", value: ["text", "audio"] },
    ]);
    wrapper.unmount();
  });
  it("clears a legacy operations override through reset so the type returns to evidence", async () => {
    const base = chatEntry("gpt-image-1");
    const entry: ModelEntryView = {
      ...base,
      accountOverrides: {
        ...base.accountOverrides,
        facts: { operations: ["image-generation"] },
      },
      fields: createFieldValues({
        operations: { value: ["image-generation"], source: source.user("account") },
      }),
    };
    const { wrapper, saveModelDraft } = mountEditor(entry);
    await openPanel(wrapper, "高级限制与参数约束");
    const row = wrapper.get('[data-field="operations"]');
    expect((row.get(".readonly-value").element as HTMLInputElement).value).toBe(
      "图像生成与编辑",
    );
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

  it("overrides the remote catalog with preset values only after confirmation", async () => {
    const entry: ModelEntryView = {
      ...chatEntry(),
      presetKey: "openai/gpt-4.1-mini",
      routeFacts: { contextWindow: 1200, inputModalities: ["text"] },
      presetOverRemoteOptions: {
        contextWindow: 1047576,
        inputModalities: ["text", "image"],
      },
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
      .map(row => row.findAll("td").map(cell => cell.text()));
    expect(rows.map(row => row[0])).toEqual(["上下文窗口", "输入模态"]);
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
      presetOverRemoteOptions: {
        contextWindow: 1047576,
        inputModalities: ["text", "image"],
      },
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
      fields: createFieldValues({
        contextWindow: { value: 1200, source: source.remote("cat-1") },
      }),
    };
    const editable = mountEditor(fresh, { presets: reference });
    await editable.wrapper.get('[data-field="maxOutputTokens"] input').setValue("4096");
    expect(
      editable.wrapper.get(".preset-over-remote").attributes("disabled"),
    ).toBeDefined();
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
    expect(
      wrapper.find('[data-field="maxOutputTokens"] .dropdown-text-trigger').exists(),
    ).toBe(true);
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
    await wrapper
      .get('[data-field="maxOutputTokens"] .dropdown-text-trigger')
      .trigger("click");
    await clickButton(wrapper, "重置");
    expect(wrapper.get(".footer-status").text()).toContain("当前无未保存更改");
    expect(
      (wrapper.get('[data-field="maxOutputTokens"] input').element as HTMLInputElement)
        .value,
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

  it("lets an unverified model be edited only after its type is chosen and keeps the draft when a field is rejected", async () => {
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
    const accountCatalog = createAccountCatalog({
      providerId: acc.provider,
      offeringId: acc.offeringId,
      accountId: acc.id,
      accountDisplayName: acc.displayName,
      protocols: ["openai-chat"],
      bindingRevisions: { "openai-chat": "brev-chat" },
      state: {
        state: "ready",
        catalogRevision: "cat",
        fetchedAt: "2026-12-11T00:00:00Z",
        stale: false,
      },
    });
    const listItem: ModelListItem = {
      modelId: "unverified-model",
      displayName: "unverified-model",
      presence: "remote",
      configured: false,
      executable: false,
      modelType: null,
      typeSource: "unverified",
      typeSourceLabel: "待核实",
      inputModalities: [],
      outputModalities: [],
      effectiveEndpointCount: 1,
      effectiveProtocols: ["openai-chat"],
      configuredProtocols: [],
      unadaptedProtocolCount: 0,
    };
    const detail = createModelDetail(entry, {
      offeringId: acc.offeringId,
      modelType: null,
      typeSource: "unverified",
      typeSourceLabel: "待核实",
    });
    const previewModelDraft = vi.fn(async () => ({ ok: true as const, value: base }));
    const saveModelDraft = vi.fn(async () => ({
      ok: false as const,
      error: {
        code: "validation",
        message: "不适用",
        retryable: false,
        fields: [{ path: "toolCalling", message: "类型不适用" }],
      },
    }));
    const wrapper = mount(CatalogPanel, {
      props: {
        snapshot: createModelSnapshot([accountCatalog]),
        accountCatalog,
        family: "all",
        scope: "account",
      },
      global: {
        provide: {
          [graphServiceKey as symbol]: {
            listModels: vi.fn(async (req: ListModelsRequest) => ({
              ok: true as const,
              value: createListPage(accountCatalog, [listItem], req),
            })),
            readModelDetail: vi.fn(async () => ({ ok: true as const, value: detail })),
            previewModelDraft,
            saveModelDraft,
            refreshCatalog: vi.fn(fail),
            editManualModel: vi.fn(fail),
          },
        },
      },
    });
    await flushPromises();
    await wrapper.get(".catalog-list li button").trigger("click");
    await flushPromises();
    // 型号待核实时没有可编辑的页签。
    expect(wrapper.find(".editor-tabs").exists()).toBe(false);
    await wrapper.get(".editor-type .rich-select-trigger").trigger("click");
    await wrapper.get('[data-value="text-llm"]').trigger("click");
    await flushPromises();
    expect(previewModelDraft).toHaveBeenCalledWith(
      expect.objectContaining({ modelType: "text-llm" }),
    );
    await wrapper
      .get('[data-field="toolCalling"] .dropdown-text-trigger')
      .trigger("click");
    await clickButton(wrapper, "设为未知");
    await clickButton(wrapper, "保存配置");
    expect(saveModelDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        modelType: "text-llm",
        changes: [{ field: "toolCalling", operation: "set", value: "unknown" }],
      }),
    );
    // 字段级校验拒绝保存：给出错误提示并保留草稿。
    expect(wrapper.get('[role="alert"]').text()).toContain("类型不适用");
    expect(wrapper.find('[data-field="toolCalling"] .config-dirty').exists()).toBe(true);
    await clickButton(wrapper, "放弃草稿");
    expect(wrapper.find(".editor-tabs").exists()).toBe(false);
    wrapper.unmount();
  });

  it("blocks switching the edit target while the draft is dirty until the edit is continued or discarded", async () => {
    const { wrapper } = mountEditor(chatEntry(), {
      protocols: ["openai-chat", "openai-responses"],
    });
    const chips = () => wrapper.get(".editor-endpoint-bar").findAll(".endpoint-chip");
    const responses = () =>
      chips().find(chip => chip.text().includes("OpenAI Responses"))!;
    const maxOutputTokens = () =>
      wrapper.get<HTMLInputElement>('[data-field="maxOutputTokens"] input').element.value;

    await wrapper.get('[data-field="maxOutputTokens"] input').setValue("4096");
    await responses().trigger("click");
    expect(wrapper.get("dialog").text()).toContain("离开前保存模型配置？");

    // 继续编辑：留在公共配置，草稿保留。
    await clickButton(wrapper, "继续编辑");
    expect(wrapper.find("dialog").exists()).toBe(false);
    expect(chips().map(chip => chip.attributes("aria-pressed"))).toEqual([
      "true",
      "false",
      "false",
    ]);
    expect(maxOutputTokens()).toBe("4096");

    // 放弃修改：切到该端点，草稿回到保存前的取值。
    await responses().trigger("click");
    await clickButton(wrapper, "放弃修改");
    expect(responses().attributes("aria-pressed")).toBe("true");
    expect(maxOutputTokens()).toBe("16384");
    wrapper.unmount();
  });

  it("places CatalogEvidence in Basic Info and Price tabs, routes shared vs endpoint target saves, and resets endpoint selection", async () => {
    const shared = chatEntry("gpt-4.1");
    const responses = createEntry({
      providerId: "openai",
      accountId: "acc-1",
      protocol: "openai-responses",
      modelId: "gpt-4.1",
    });
    const { wrapper, saveModelDraft } = mountEditor(shared, {
      protocols: ["openai-chat", "openai-responses"],
      detail: {
        endpointEntries: { "openai-chat": shared, "openai-responses": responses },
        overriddenProtocols: ["openai-chat"],
        endpointDeclarationState: "returned",
        endpointDeclarations: [
          {
            key: "openai-chat",
            displayName: "Chat Completions",
            method: "POST",
            path: "/v1/chat/completions",
            source: "site-catalog",
            protocolFamily: "openai",
            familyBindingRevision: "frev-openai",
            addressSource: "remote",
            adaptation: "adapted",
            protocols: ["openai-chat"],
            address: "https://relay.example/v1/chat/completions",
          },
          {
            key: "custom-fx",
            displayName: "Fancy FX",
            method: "POST",
            path: "/v1/fx",
            source: "site-catalog",
            protocolFamily: "openai",
            familyBindingRevision: "frev-openai",
            addressSource: "remote",
            adaptation: "unadapted",
            protocols: [],
            address: "https://relay.example/v1/fx",
          },
        ],
        summaryFields: {
          contextWindow: { value: 128000, source: "openai" },
        },
        fieldConflicts: [
          {
            field: "contextWindow",
            values: [
              { value: 128000, source: "openai" },
              { value: 64000, source: "site-catalog" },
            ],
          },
        ],
        catalogPrices: [
          {
            kind: "input",
            currency: "USD",
            unit: "million-tokens",
            tier: null,
            amount: "2.5",
            durationSeconds: null,
          },
          {
            kind: "output",
            currency: "USD",
            unit: "million-tokens",
            tier: null,
            amount: "10",
            durationSeconds: null,
          },
        ],
      },
    });

    // 1. 基础信息页签仅展示「上游协议端点声明」和「目录字段来源与跨源差异」，不展示「上游渠道报价」
    const factsEvidence = wrapper.get(".catalog-evidence");
    expect(factsEvidence.text()).toContain("上游协议端点声明");
    expect(factsEvidence.text()).toContain("目录字段来源与跨源差异");
    expect(factsEvidence.text()).not.toContain("上游渠道报价");
    await openPanel(wrapper, "上游协议端点声明");
    expect(factsEvidence.text()).toContain("协议尚未适配");
    expect(factsEvidence.text()).toContain("https://relay.example/v1/fx");
    await openPanel(wrapper, "目录字段来源与跨源差异");
    expect(factsEvidence.text()).toContain("1 项差异");
    expect(factsEvidence.text()).toContain("New API 站点目录");

    // 2. 价格页签仅展示「上游渠道报价」，同时基础单价使用新版标签
    await clickButton(wrapper, "价格");
    expect(wrapper.text()).toContain("输入单价 / 百万 tokens");
    const priceEvidence = wrapper.get(".catalog-evidence");
    expect(priceEvidence.text()).toContain("上游渠道报价");
    expect(priceEvidence.text()).not.toContain("上游协议端点声明");
    await openPanel(wrapper, "上游渠道报价");
    expect(priceEvidence.text()).toContain("USD / 百万 tokens");
    expect(priceEvidence.text()).toContain("2.5");
    expect(priceEvidence.text()).toContain("10");

    // 3. 统一「当前编辑范围」切换器：公共配置保存 target="shared"，切到单端点保存 target={ protocol }
    await clickButton(wrapper, "能力与限制");
    const scopeBar = wrapper.get(".editor-endpoint-bar");
    expect(scopeBar.findAll(".endpoint-chip").map(b => b.text().trim())).toEqual([
      "全部已选端点（公共配置）",
      "OpenAI Chat Completions",
      "OpenAI Responses",
    ]);
    await wrapper.get('[data-field="maxOutputTokens"] input').setValue("4096");
    await clickButton(wrapper, "保存配置");
    expect(saveModelDraft.mock.calls[0]![0]).toMatchObject({
      target: "shared",
      changes: [{ field: "maxOutputTokens", operation: "set", value: 4096 }],
    });

    await scopeBar.findAll(".endpoint-chip")[1]!.trigger("click");
    expect(wrapper.get(".target-scope-hint").text()).toContain("OpenAI Chat Completions");
    await wrapper.get('[data-field="maxOutputTokens"] input').setValue("2048");
    expect(
      wrapper.get('[data-field="maxOutputTokens"] .config-source-badge').text(),
    ).toBe("端点覆盖");
    await clickButton(wrapper, "保存配置");
    expect(saveModelDraft.mock.calls[1]![0]).toMatchObject({
      target: { protocol: "openai-chat" },
      changes: [{ field: "maxOutputTokens", operation: "set", value: 2048 }],
    });

    // 4. 协议端点勾选修改与「恢复目录默认」
    await openPanel(wrapper, "支持的协议端点");
    const boxes = wrapper.findAll(".endpoint-choices input[type='checkbox']");
    await boxes[1]!.setValue(false);
    expect(wrapper.get(".endpoint-choices").text()).toContain("自定义");
    await clickButton(wrapper, "恢复目录默认");
    expect(wrapper.get(".endpoint-choices").text()).toContain("目录默认");
    await clickButton(wrapper, "保存配置");
    expect(saveModelDraft.mock.calls[2]![0]).toMatchObject({
      endpointSelection: null,
    });
    wrapper.unmount();
  });

  it("displays the catalogAnomaly conflict banner and blocks editing until a single model type is chosen", async () => {
    const entry = chatEntry("ambiguous-model");
    const { wrapper } = mountEditor(entry, {
      detail: {
        catalogAnomaly: {
          kind: "model-type-conflict",
          conflicts: [
            { source: "openai", modelType: "text-llm" },
            { source: "site-catalog", modelType: "image" },
          ],
        },
        summaryFields: {
          contextWindow: { value: 32768, source: "openai" },
        },
      },
    });

    const banner = wrapper.get(".anomaly-banner[role='alert']");
    expect(banner.text()).toContain("目录模型类型冲突");
    expect(banner.text()).toContain("OpenAI 协议目录：文本生成模型");
    expect(banner.text()).toContain("New API 站点目录：图像生成模型");
    expect(wrapper.get(".editor-subtitle-row").text()).toContain("待核实");
    expect(wrapper.find(".editor-tabs").exists()).toBe(false);
    expect(wrapper.get(".catalog-evidence").text()).toContain("目录字段来源与跨源差异");

    await wrapper.get(".editor-type .rich-select-trigger").trigger("click");
    await wrapper.get('[data-value="text-llm"]').trigger("click");
    expect(wrapper.emitted("selectType")).toEqual([["text-llm"]]);
    wrapper.unmount();
  });

  it("renders family icons with provider fallback in ModelFactsPanel and supports manual family override without being overwritten by presetKey switches", async () => {
    const entry = chatEntry("horizon-alpha");
    const families = [
      { name: "Claude", iconKey: "claude" },
      { name: "GPT", iconKey: "openai" },
      { name: "Hunyuan", iconKey: "hunyuan" },
    ];
    const presets: GraphModelSnapshot["presets"] = [
      {
        key: "openai/gpt-6-sol",
        vendor: "openai",
        modelId: "gpt-6-sol",
        displayName: "GPT-6 Sol",
        revision: "pack-1",
        referenceUrl: "https://example.test/gpt-6-sol",
        checkedAt: "2026-11-23",
        family: "GPT",
        series: "gpt-6",
        operations: ["chat"],
      },
    ];
    const accountCatalog = createAccountCatalog({
      providerId: entry.selection.providerId,
      offeringId: "openai-api-key",
      accountId: entry.selection.accountId,
      accountDisplayName: "OpenRouter Main",
      protocols: ["openai-chat"],
      state: {
        state: "ready",
        catalogRevision: "cat-1",
        fetchedAt: "2026-12-11T00:00:00Z",
        stale: false,
      },
    });
    const snap = createModelSnapshot([accountCatalog], 1, { families, presets });
    const detail = createModelDetail(entry, {
      offeringId: "openai-api-key",
      family: "Hunyuan",
      familyIconKey: "hunyuan",
      familyOverride: null,
      familySource: "preset",
      autoFamily: "Hunyuan",
    });
    const saveModelDraft = vi.fn(async (_req: SaveModelDraftRequest) => ({
      ok: true as const,
      value: createModelSnapshot([accountCatalog], 2, { families, presets }),
    }));
    const previewModelDraft = vi.fn(async () => ({
      ok: true as const,
      value: {
        ...entry,
        presetKey: "openai/gpt-6-sol",
        presetDisplayName: "GPT-6 Sol",
      },
    }));

    const wrapper = mount(ModelFactsPanel, {
      props: {
        snapshot: snap,
        accountCatalog,
        detail,
        scope: "account",
        readonly: false,
        providerIcon: ICON_ASSET_META.openrouter,
        providerName: "OpenRouter",
      },
      global: {
        provide: {
          [graphServiceKey as symbol]: {
            saveModelDraft,
            previewModelDraft,
            matchOpenRouter: vi.fn(fail),
            estimateModelCost: vi.fn(fail),
            previewRequest: vi.fn(fail),
          },
        },
      },
    });

    // Unsupplemented 'hunyuan' iconKey falls back to provider icon (openrouter monochrome mask)
    expect(wrapper.find(".editor-title-row .brand-glyph--mask").exists()).toBe(true);

    // Manually select Claude -> updates header icon to claude color img & marks dirty
    await wrapper.get('[data-field="family"] .rich-select-trigger').trigger("click");
    await wrapper.get('[data-value="Claude"]').trigger("click");
    expect(wrapper.get(".editor-title-row img").attributes("src")).toBe(
      ICON_ASSET_META.claude?.light,
    );

    // Switch reference presetKey -> does NOT alter selected manual family override
    await wrapper.get('[data-field="presetKey"] .rich-select-trigger').trigger("click");
    await wrapper
      .get('[data-field="presetKey"] [data-value="openai/gpt-6-sol"]')
      .trigger("click");
    await flushPromises();
    expect(wrapper.get(".editor-title-row img").attributes("src")).toBe(
      ICON_ASSET_META.claude?.light,
    );

    // Save shared draft -> includes both manual family="Claude" and presetKey="openai/gpt-6-sol"
    await clickButton(wrapper, "保存配置");
    await flushPromises();
    expect(saveModelDraft).toHaveBeenCalledTimes(1);
    expect(saveModelDraft.mock.calls[0]![0]).toMatchObject({
      target: "shared",
      family: "Claude",
      presetKey: "openai/gpt-6-sol",
    });
    wrapper.unmount();
  });

  it("allows selecting any model type in CatalogPanel detail even when the offering only has text-llm endpoints", async () => {
    const entry = chatEntry("google/lyria-3-clip-preview");
    const accountCatalog = createAccountCatalog({
      providerId: "openrouter",
      offeringId: "openrouter-api-key",
      accountId: "acc-or",
      accountDisplayName: "OpenRouter",
      protocols: ["openai-chat"],
      state: {
        state: "ready",
        catalogRevision: "cat-or",
        fetchedAt: "2026-12-18T00:00:00Z",
        stale: false,
      },
    });
    const listItem: ModelListItem = {
      modelId: "google/lyria-3-clip-preview",
      displayName: "Google: Lyria 3 Clip Preview",
      presence: "remote",
      configured: false,
      executable: false,
      modelType: null,
      typeSource: "unverified",
      typeSourceLabel: "异常 · 类型冲突",
      catalogAnomaly: {
        kind: "model-type-conflict",
        conflicts: [
          { source: "openrouter-catalog", modelType: "text-llm" },
          { source: "openrouter-catalog", modelType: "tts" },
        ],
      },
      inputModalities: ["text"],
      outputModalities: ["text", "audio"],
      effectiveEndpointCount: 0,
      effectiveProtocols: [],
      configuredProtocols: [],
      unadaptedProtocolCount: 2,
    };
    const detail = createModelDetail(entry, {
      providerId: "openrouter",
      offeringId: "openrouter-api-key",
      accountId: "acc-or",
      modelId: "google/lyria-3-clip-preview",
      displayName: "Google: Lyria 3 Clip Preview",
      modelType: null,
      typeSource: "unverified",
      typeSourceLabel: "异常 · 类型冲突",
      catalogAnomaly: listItem.catalogAnomaly,
    });
    const previewModelDraft = vi.fn(async (req: SaveModelDraftRequest) => ({
      ok: true as const,
      value: {
        ...entry,
        modelType: req.modelType ?? "image",
        operation: "image-generation" as const,
        selection: {
          providerId: "openrouter",
          accountId: "acc-or",
          protocol: "openai-images-generations" as const,
          modelId: "google/lyria-3-clip-preview",
        },
      },
    }));
    const wrapper = mount(CatalogPanel, {
      props: {
        snapshot: createModelSnapshot([accountCatalog]),
        accountCatalog,
        family: "all",
        scope: "offering",
      },
      global: {
        provide: {
          [graphServiceKey as symbol]: {
            listModels: vi.fn(async (req: ListModelsRequest) => ({
              ok: true as const,
              value: createListPage(accountCatalog, [listItem], req),
            })),
            readModelDetail: vi.fn(async () => ({ ok: true as const, value: detail })),
            previewModelDraft,
            saveModelDraft: vi.fn(fail),
            refreshCatalog: vi.fn(fail),
            editManualModel: vi.fn(fail),
          },
        },
      },
    });
    await flushPromises();
    await wrapper.get(".catalog-list li button").trigger("click");
    await flushPromises();

    // Open model type dropdown -> non-text types such as "image" and "tts" are NOT disabled
    await wrapper.get(".editor-type .rich-select-trigger").trigger("click");
    const imageOption = wrapper.get('[data-value="image"]');
    expect(imageOption.attributes("aria-disabled")).toBeUndefined();
    await imageOption.trigger("click");
    await flushPromises();

    // previewModelDraft called without protocol when offering has no image endpoint
    expect(previewModelDraft).toHaveBeenCalledTimes(1);
    expect(previewModelDraft.mock.calls[0]![0]).toMatchObject({
      modelType: "image",
      selection: {
        providerId: "openrouter",
        accountId: "acc-or",
        modelId: "google/lyria-3-clip-preview",
      },
    });
    expect(previewModelDraft.mock.calls[0]![0].selection.protocol).toBeUndefined();
    wrapper.unmount();
  });
});
