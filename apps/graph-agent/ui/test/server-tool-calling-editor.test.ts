import { flushPromises, mount } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";
import type { EndpointProtocol, ServiceResult } from "@astra-conductor/contract/common";
import type {
  AccountCatalogSummary,
  GraphModelSnapshot,
  IGraphAgentService,
  ModelDetailView,
  ModelEntryView,
  ModelFieldValues,
  ModelRequestPreview,
  NativeChatProtocol,
  SaveModelDraftRequest,
  ServerToolCallingView,
} from "@astra-conductor/contract/graph-agent";
import { modelEndpointDescriptor } from "@astra-conductor/contract/common";
import ModelFactsPanel from "../src/components/models/ModelFactsPanel.vue";
import { graphServiceKey } from "../src/services/graph-agent-service";

const fail = <T>(): Promise<ServiceResult<T>> =>
  Promise.resolve({
    ok: false,
    error: { code: "unavailable", message: "未实现", retryable: false },
  });

const defaultOfferingProtocols: NativeChatProtocol[] = [
  "openai-chat",
  "openai-responses",
  "anthropic-messages",
];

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
    toolCalling: unknown("unknown"),
    parallelToolCalling: unknown("unknown"),
    structuredOutput: unknown("unknown"),
    promptCacheRead: unknown("unknown"),
    promptCacheWrite: unknown("unknown"),
    reasoningOutputMode: unknown("full"),
    reasoningMode: unknown("effort"),
    effortLevels: unknown(["low", "medium", "high"]),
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
  protocol: EndpointProtocol;
  toolCalling?: "supported" | "unsupported" | "unknown";
  serverToolCalling?: ServerToolCallingView;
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
            effort: { type: "string", choices: ["low", "medium", "high"] },
            maxOutputTokens: { type: "integer", minimum: 1 },
            temperature: { type: "number", minimum: 0, maximum: 2 },
          },
        }
      : {
          id: ep.operation,
          operation: ep.operation,
          fields: {
            size: { type: "string", choices: ["1024x1024"] },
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
    parameters: {
      maxOutputTokens: null,
      contextWindow: null,
      effort: null,
      temperature: null,
    },
    accountOverrides: { facts: {}, prices: [], parameters: {} },
    offeringOverrides: { facts: {}, prices: [], parameters: {} },
    parameterSources: {},
    rateCard: null,
    ratePlanKey: "default",
    rateCards: {},
    quotes: [],
    routeFacts: {},
    selection: {
      providerId: "alibaba",
      accountId: "acc_1",
      protocol: params.protocol,
      modelId: "qwen3.7-max",
    },
    displayName: "Qwen 3.7 Max",
    presence: "remote",
    presetKey: null,
    fields: createFieldValues({
      operations: { value: [ep.operation], source: null },
      toolCalling: { value: params.toolCalling ?? "unknown", source: null },
    }),
    ...(params.serverToolCalling ? { serverToolCalling: params.serverToolCalling } : {}),
    prices: [],
    referencePrices: [],
    settingsRevision: "rev-1",
    actions: {
      select: { state: "enabled" },
      edit: { state: "enabled" },
      preview: { state: "enabled" },
    },
  };
}

function createFixture(options?: {
  protocol?: EndpointProtocol;
  toolCalling?: "supported" | "unsupported" | "unknown";
  serverToolCalling?: ServerToolCallingView;
  saveModelDraft?: IGraphAgentService["saveModelDraft"];
  previewRequest?: IGraphAgentService["previewRequest"];
}) {
  const protocol = options?.protocol ?? "openai-responses";
  const ep = modelEndpointDescriptor(protocol);
  const sharedEntry = createEntry({
    protocol,
    toolCalling: options?.toolCalling,
    serverToolCalling: options?.serverToolCalling,
  });
  const accountCatalog: AccountCatalogSummary = {
    providerId: "alibaba",
    offeringId: "aliyun-token-plan",
    accountId: "acc_1",
    accountDisplayName: "Qwen Token Plan",
    discoveryMode: "protocol-native",
    catalog: {
      state: "ready",
      catalogRevision: "cat-1",
      fetchedAt: "2026-12-24T00:00:00Z",
      stale: false,
    },
    refreshing: false,
    incomplete: false,
    sources: [],
    families: [ep.protocolFamily],
    endpoints: [
      {
        protocol,
        protocolFamily: ep.protocolFamily,
        label: ep.label,
        modelType: ep.modelType,
        operation: ep.operation,
        bindingRevision: "bind-1",
        register: { state: "enabled" },
      },
    ],
    refresh: { state: "enabled" },
    register: { state: "enabled" },
    configuredModels: [],
  };
  const snapshot: GraphModelSnapshot = {
    stamp: { instanceId: "inst-1", scope: "graph-agent.models", revision: 1 },
    backend: { selected: "private", active: "private", contextId: "ctx-1" },
    generatedAt: "2026-12-24T00:00:00Z",
    settingsRevision: "rev-1",
    pack: { active: "pack-1", previous: null, updateConfigured: false },
    families: [],
    presets: [],
    accountCatalogs: [accountCatalog],
  };
  const detail: ModelDetailView = {
    providerId: "alibaba",
    offeringId: "aliyun-token-plan",
    accountId: "acc_1",
    scope: "account",
    modelId: "qwen3.7-max",
    displayName: "Qwen 3.7 Max",
    presence: "remote",
    modelType: ep.modelType,
    typeSource: "remote",
    typeSourceLabel: "远端目录",
    settingsRevision: "rev-1",
    endpointSupport: {
      mode: "auto",
      compatibleEndpoints: [
        { protocol, protocolFamily: ep.protocolFamily, bindingRevision: "bind-1" },
      ],
      autoAvailableEndpoints: [
        { protocol, protocolFamily: ep.protocolFamily, bindingRevision: "bind-1" },
      ],
      selectedEndpoints: [],
      effectiveEndpoints: [
        { protocol, protocolFamily: ep.protocolFamily, bindingRevision: "bind-1" },
      ],
      executableEndpoints: [
        { protocol, protocolFamily: ep.protocolFamily, bindingRevision: "bind-1" },
      ],
    },
    sharedEntry,
    endpointEntries: { [protocol]: sharedEntry },
    overriddenProtocols: [],
    sources: [],
    summaryFields: {},
    fieldConflicts: [],
    familyVariants: [],
    endpointDeclarations: [],
    endpointDeclarationState: "not-returned",
    catalogPrices: [],
    catalogRateCard: null,
  };
  const service = {
    saveModelDraft:
      options?.saveModelDraft ??
      vi.fn(async () => ({
        ok: true as const,
        value: { ...snapshot, settingsRevision: "rev-2" },
      })),
    previewModelDraft: vi.fn(async () => ({
      ok: true as const,
      value: sharedEntry,
    })),
    previewRequest: options?.previewRequest ?? vi.fn(fail),
    matchOpenRouter: vi.fn(fail),
    estimateModelCost: vi.fn(fail),
  } as unknown as IGraphAgentService;

  return { snapshot, accountCatalog, detail, service };
}

describe("Stage 3: ModelFactsPanel serverToolCalling UI", () => {
  it("keeps serverToolCalling editable when toolCalling is unknown/unsupported on text-llm, shows preset defaults, and hides it on non-chat models", () => {
    for (const toolCalling of ["unknown", "unsupported"] as const) {
      const f = createFixture({
        protocol: "openai-responses",
        toolCalling,
        serverToolCalling: {
          enabled: true,
          tools: [
            {
              name: "web_search",
              description: "联网搜索",
              label: "联网搜索",
              protocols: ["openai-responses"],
              source: "preset",
              activation: "automatic",
              matched: true,
              activeProtocols: ["openai-responses"],
            },
          ],
          source: {
            kind: "preset",
            revision: "1",
            checkedAt: null,
            referenceUrl: "https://platform.qianwenai.com/docs/token-plan",
          },
          effectiveLayer: "preset",
          hasOwnOverride: false,
          availableProtocols: defaultOfferingProtocols,
          presetsStatus: "ready",
          presets: [],
        },
      });
      const wrapper = mount(ModelFactsPanel, {
        props: {
          snapshot: f.snapshot,
          accountCatalog: f.accountCatalog,
          detail: f.detail,
          scope: "account",
          readonly: false,
        },
        global: { provide: { [graphServiceKey as symbol]: f.service } },
      });
      const toggle = wrapper.find('input[aria-label="启用服务端工具调用"]');
      expect(toggle.exists()).toBe(true);
      expect((toggle.element as HTMLInputElement).disabled).toBe(false);
      expect((toggle.element as HTMLInputElement).checked).toBe(true);
      expect(wrapper.find('[data-field="serverToolCalling"]').text()).toContain(
        "供应商预置",
      );
      expect(wrapper.findAll(".server-tool-table thead th")).toHaveLength(4);
    }

    // Non-chat (image) model hides serverToolCalling completely.
    const img = createFixture({ protocol: "openai-images-generations" });
    const imgWrapper = mount(ModelFactsPanel, {
      props: {
        snapshot: img.snapshot,
        accountCatalog: img.accountCatalog,
        detail: img.detail,
        scope: "account",
        readonly: false,
      },
      global: { provide: { [graphServiceKey as symbol]: img.service } },
    });
    expect(imgWrapper.find('[data-field="serverToolCalling"]').exists()).toBe(false);
  });

  it("uses unified search box, 4-column table, offering-scoped protocol dialog, preserves list across toggle, and shows empty state", async () => {
    const f = createFixture({
      protocol: "openai-responses",
      serverToolCalling: {
        enabled: false,
        tools: [],
        source: null,
        effectiveLayer: "default",
        hasOwnOverride: false,
        availableProtocols: defaultOfferingProtocols,
        presetsStatus: "ready",
        presetsRevision: "1",
        presets: [
          {
            name: "web_search",
            label: "联网搜索",
            protocols: ["openai-responses"],
            activation: "automatic",
            referenceUrls: ["https://platform.qianwenai.com/docs/token-plan"],
            verificationStatus: "verified",
          },
          {
            name: "web_extractor",
            standardName: "web_extract",
            label: "网页抓取",
            protocols: ["openai-responses"],
            activation: "automatic",
            referenceUrls: ["https://platform.qianwenai.com/docs/token-plan"],
            verificationStatus: "verified",
          },
        ],
      },
    });
    const wrapper = mount(ModelFactsPanel, {
      props: {
        snapshot: f.snapshot,
        accountCatalog: f.accountCatalog,
        detail: f.detail,
        scope: "account",
        readonly: false,
      },
      global: { provide: { [graphServiceKey as symbol]: f.service } },
    });

    // Enable switch -> shows empty state.
    const toggle = wrapper.find('input[aria-label="启用服务端工具调用"]');
    await toggle.setValue(true);
    expect(wrapper.text()).toContain("尚未添加服务端工具");

    // Open preset picker -> unified .catalog-search-box & search "web_extract".
    await wrapper
      .findAll("button")
      .find(b => b.text().includes("从供应商预置添加"))!
      .trigger("click");
    expect(wrapper.find(".server-tool-picker .catalog-search-box").exists()).toBe(true);
    const searchInput = wrapper.find('input[aria-label="搜索供应商预置"]');
    await searchInput.setValue("web_extract");
    const pickerItems = wrapper.findAll(".server-tool-picker-item");
    expect(pickerItems).toHaveLength(1);
    expect(pickerItems[0]!.text()).toContain("网页抓取");
    expect(pickerItems[0]!.text()).toContain("web_extractor");

    // Select and confirm -> 4-column table populates name, description, standardName, protocol link.
    await pickerItems[0]!.find('input[type="checkbox"]').setValue(true);
    await wrapper
      .findAll("button")
      .find(b => b.text().includes("添加已选"))!
      .trigger("click");

    const row0 = wrapper.find('[data-server-tool-row="0"]');
    expect(
      (row0.find('input[aria-label="供应商工具名"]').element as HTMLInputElement).value,
    ).toBe("web_extractor");
    expect(
      (row0.find('input[aria-label="工具描述"]').element as HTMLInputElement).value,
    ).toBe("网页抓取");
    expect(row0.find('button[aria-label="标准工具名（选填）"]').text()).toContain(
      "web_extract",
    );
    expect(row0.find(".server-tool-protocol-btn").text()).toContain("已选择 1 个协议");

    // Modify standardName to custom snake_case via RichSelect search, then clear to empty via RichSelect.
    await row0.find('button[aria-label="标准工具名（选填）"]').trigger("click");
    const stdSearch = row0.find('.rich-select-search input[type="search"]');
    await stdSearch.setValue("custom_extract");
    await row0.find('.rich-select-option[data-value="custom_extract"]').trigger("click");
    expect(row0.find('button[aria-label="标准工具名（选填）"]').text()).toContain(
      "custom_extract",
    );

    await row0.find('button[aria-label="标准工具名（选填）"]').trigger("click");
    await row0.find('.rich-select-option[data-value=""]').trigger("click");
    expect(row0.find('button[aria-label="标准工具名（选填）"]').text()).toContain(
      "不映射",
    );

    // Add manual row, set description, and open protocol picker dialog -> ONLY 3 offering protocols (no Gemini!).
    await wrapper
      .findAll("button")
      .find(b => b.text().includes("手动添加"))!
      .trigger("click");
    const row1 = wrapper.find('[data-server-tool-row="1"]');
    await row1.find('input[aria-label="供应商工具名"]').setValue("claude_search");
    await row1.find('input[aria-label="工具描述"]').setValue("Anthropic 搜索");
    await row1.find(".server-tool-protocol-btn").trigger("click");

    const dialogCheckboxes = wrapper.findAll(
      '.server-tool-protocol-dialog input[type="checkbox"]',
    );
    expect(dialogCheckboxes.map(el => (el.element as HTMLInputElement).value)).toEqual([
      "openai-chat",
      "openai-responses",
      "anthropic-messages",
    ]);

    // Switch protocol selection to Anthropic Messages only and confirm.
    await wrapper
      .find('.server-tool-protocol-dialog input[value="openai-chat"]')
      .setValue(false);
    await wrapper
      .find('.server-tool-protocol-dialog input[value="openai-responses"]')
      .setValue(false);
    await wrapper
      .find('.server-tool-protocol-dialog input[value="anthropic-messages"]')
      .setValue(true);
    await wrapper
      .findAll("footer button")
      .find(b => b.text().trim() === "确定")!
      .trigger("click");
    expect(row1.find(".server-tool-protocol-btn").text()).toContain("已选择 1 个协议");

    // Toggle OFF then ON -> preserves both rows.
    await toggle.setValue(false);
    expect(wrapper.find(".server-tool-panel").exists()).toBe(false);
    await toggle.setValue(true);
    expect(wrapper.findAll("[data-server-tool-row]")).toHaveLength(2);

    // Source dropdown exposes "重置" and hides "设为未知".
    await wrapper
      .find('[data-field="serverToolCalling"] .config-source-badge button')
      .trigger("click");
    const menuItems = wrapper
      .findAll('[data-field="serverToolCalling"] .config-source-badge [role="menuitem"]')
      .map(el => el.text().trim());
    expect(menuItems).toContain("重置");
    expect(menuItems).not.toContain("设为未知");

    // Remove both rows -> empty state returns.
    await wrapper
      .find('[data-server-tool-row="1"] button[aria-label="移除服务端工具"]')
      .trigger("click");
    await wrapper
      .find('[data-server-tool-row="0"] button[aria-label="移除服务端工具"]')
      .trigger("click");
    expect(wrapper.text()).toContain("尚未添加服务端工具");
  });

  it("preserves full draft across tabs on validation error, saves cleanly after fixing, and renders support-info request preview", async () => {
    const savedDrafts: SaveModelDraftRequest[] = [];
    let failFirst = true;
    const f = createFixture({
      protocol: "openai-responses",
      serverToolCalling: {
        enabled: false,
        tools: [],
        source: null,
        effectiveLayer: "default",
        hasOwnOverride: false,
        availableProtocols: defaultOfferingProtocols,
        presetsStatus: "ready",
        presets: [],
      },
      saveModelDraft: vi.fn(async input => {
        savedDrafts.push(input as SaveModelDraftRequest);
        if (failFirst) {
          failFirst = false;
          return {
            ok: false as const,
            error: {
              code: "validation",
              message: "服务端工具原名不能为空，且不能包含空白或控制字符",
              retryable: false,
              fields: [
                {
                  path: "serverToolCalling.tools[0].name",
                  code: "invalid-value",
                  message: "服务端工具原名无效",
                },
              ],
            },
          };
        }
        return {
          ok: true as const,
          value: { ...f.snapshot, settingsRevision: "rev-2" },
        };
      }),
      previewRequest: vi.fn(async () => ({
        ok: true as const,
        value: {
          instanceId: "inst-1",
          contextId: "ctx-1",
          selection: {
            providerId: "alibaba",
            accountId: "acc_1",
            protocol: "openai-responses",
            modelId: "qwen3.7-max",
          },
          bindingRevision: "bind-1",
          settingsRevision: "rev-2",
          operation: "chat",
          method: "POST",
          baseUrl: "https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1",
          relativePath: "responses",
          upstreamModelId: "qwen3.7-max",
          consumedParameters: [],
          headers: {},
          body: { model: "qwen3.7-max", input: [] },
          warnings: [],
          serverTools: {
            enabled: true,
            protocol: "openai-responses",
            matched: [
              {
                name: "web_extractor",
                description: "网页抓取",
                standardName: "web_extract",
                label: "网页抓取",
                source: "preset",
                activation: "automatic",
              },
            ],
            excluded: [
              {
                name: "claude_search",
                source: "manual",
                code: "protocol-mismatch",
                reason: "仅适用于 Anthropic Messages，不适用于当前协议",
              },
            ],
          },
        } satisfies ModelRequestPreview,
      })),
    });

    const wrapper = mount(ModelFactsPanel, {
      props: {
        snapshot: f.snapshot,
        accountCatalog: f.accountCatalog,
        detail: f.detail,
        scope: "account",
        readonly: false,
      },
      global: { provide: { [graphServiceKey as symbol]: f.service } },
    });

    // 1. Edit server tool with an invalid name containing whitespace + description.
    await wrapper.find('input[aria-label="启用服务端工具调用"]').setValue(true);
    await wrapper
      .findAll("button")
      .find(b => b.text().includes("手动添加"))!
      .trigger("click");
    await wrapper
      .find('[data-server-tool-row="0"] input[aria-label="供应商工具名"]')
      .setValue("bad name");
    await wrapper
      .find('[data-server-tool-row="0"] input[aria-label="工具描述"]')
      .setValue("网页抓取");

    // 2. Switch to parameters tab and edit temperature.
    await wrapper
      .findAll(".editor-tabs button")
      .find(b => b.text().includes("调用参数"))!
      .trigger("click");
    await wrapper.find('[data-field="temperature"] input').setValue("0.5");

    // 3. Switch to prices tab and edit input price.
    await wrapper
      .findAll(".editor-tabs button")
      .find(b => b.text().includes("价格"))!
      .trigger("click");
    await wrapper.find('[data-field="input"] input').setValue("1.25");

    // 4. Save -> fails with error pointing to serverToolCalling.tools[0].name, switches back to facts tab, and preserves ALL drafts!
    await wrapper
      .findAll("button")
      .find(b => b.text().includes("保存配置"))!
      .trigger("click");
    await flushPromises();

    expect(wrapper.text()).toContain("serverToolCalling.tools[0].name");
    expect(wrapper.find('[data-server-tool-row="0"]').exists()).toBe(true);
    expect(wrapper.text()).toContain("已更改 3 项");

    // 5. Fix tool name and save again -> succeeds with all 3 edits in one atomic draft!
    await wrapper
      .find('[data-server-tool-row="0"] input[aria-label="供应商工具名"]')
      .setValue("web_extractor");
    await wrapper
      .findAll("button")
      .find(b => b.text().includes("保存配置"))!
      .trigger("click");
    await flushPromises();

    expect(savedDrafts).toHaveLength(2);
    expect(savedDrafts[1]).toMatchObject({
      serverToolCalling: {
        enabled: true,
        tools: [
          {
            name: "web_extractor",
            description: "网页抓取",
            protocols: ["openai-chat"],
          },
        ],
      },
      parameterChanges: [{ field: "temperature", operation: "set", value: 0.5 }],
      priceChanges: [expect.objectContaining({ operation: "set", amount: "1.25" })],
    });

    // 6. Simulate parent reload after save, then trigger request preview.
    await wrapper.setProps({
      snapshot: { ...f.snapshot, settingsRevision: "rev-2" },
    });
    await wrapper
      .findAll("button")
      .find(b => b.text().includes("预览请求"))!
      .trigger("click");
    await flushPromises();

    const previewCard = wrapper.find(".server-tool-preview-card");
    expect(previewCard.exists()).toBe(true);
    expect(previewCard.text()).toContain("配置支持信息（非已执行调用）");
    expect(previewCard.text()).toContain("网页抓取 web_extractor 对应本地 web_extract");
    expect(previewCard.text()).toContain("claude_search");
    expect(previewCard.text()).toContain("仅适用于 Anthropic Messages");
  });
});
