import { flushPromises, mount } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";
import type {
  ProviderManagementSnapshot,
  PublicAccount,
  ServiceResult,
} from "@astra-conductor/contract/common";
import type { CustomProvider, IGraphAgentService } from "@astra-conductor/contract/graph-agent";
import CustomProviderEditor from "../src/pages/CustomProviderEditor.vue";
import CustomProvidersPanel from "../src/pages/CustomProvidersPanel.vue";
import NewApiAccountDialog from "../src/pages/NewApiAccountDialog.vue";
import { graphServiceKey } from "../src/services/graph-agent-service";

/** 端点芯片上的路径文本。读取未修剪的 textContent，模板换行不会混入空白。 */
const chip = (card: { get(selector: string): { element: Element } }) =>
  card.get(".endpoint-chip-path").element.textContent;

const fail = <T>(): Promise<ServiceResult<T>> =>
  Promise.resolve({
    ok: false,
    error: { code: "unavailable", message: "未实现", retryable: false },
  });

function createAccount(overrides: Partial<PublicAccount> = {}): PublicAccount {
  return {
    id: "acc-1",
    provider: "custom-newapi",
    offeringId: "off-main",
    authMethod: "api-key",
    authMethodLabel: "API Key",
    isCustom: true,
    displayName: "主站账号 A",
    maskedIdentifier: "sk-***1",
    enabled: true,
    credentialState: "available",
    tokenExpiresAt: null,
    publicMetadata: {},
    createdAt: "2026-11-01T00:00:00Z",
    updatedAt: "2026-11-01T00:00:00Z",
    ...overrides,
  };
}

function createSnapshot(accounts: PublicAccount[]): ProviderManagementSnapshot {
  return {
    schemaVersion: 1,
    instanceId: "inst-ga",
    revision: 1,
    generatedAt: "2026-11-29T00:00:00Z",
    stamp: { instanceId: "inst-ga", revision: 1, scope: "providers" },
    backend: { contextId: "ctx-ga", selected: "private", active: "private" },
    providers: [],
    accounts,
    connections: accounts.map((a) => ({
      accountId: a.id,
      providerId: a.provider,
      offeringId: a.offeringId,
      displayName: a.displayName,
      recordRevision: "rev-" + a.id,
      routes: [{ protocol: "openai-chat", bindingRevision: "b-" + a.id }],
      actions: {
        editConnection: { state: "enabled" },
        setAccountEnabled: { state: "enabled" },
        deleteAccount: { state: "enabled" },
      },
    })),
    actions: {
      createConnection: { state: "enabled" },
      editConnection: { state: "enabled" },
      setAccountEnabled: { state: "enabled" },
      deleteAccount: { state: "enabled" },
    },
  };
}

function createMockService(
  customList: CustomProvider[],
  overrides: {
    setAccountEnabled?: IGraphAgentService["providers"]["setAccountEnabled"];
    references?: IGraphAgentService["customProviders"]["references"];
    create?: IGraphAgentService["customProviders"]["create"];
    edit?: IGraphAgentService["customProviders"]["edit"];
  } = {},
): IGraphAgentService {
  return {
    getSnapshot: vi.fn(fail),
    subscribe: () => () => {},
    customProviders: {
      list: vi.fn(async () => ({ ok: true as const, value: customList })),
      create: overrides.create ?? vi.fn(fail),
      edit: overrides.edit ?? vi.fn(fail),
      configureForAccount: vi.fn(fail),
      references: overrides.references ?? vi.fn(async () => ({ ok: true as const, value: [] })),
      remove: vi.fn(fail),
      bindAccount: vi.fn(fail),
    },
    providers: {
      getSnapshot: vi.fn(fail),
      getConnection: vi.fn(fail),
      createConnection: vi.fn(fail),
      editConnection: vi.fn(fail),
      subscribe: () => () => {},
      startAuth: vi.fn(fail),
      getAuthSession: vi.fn(fail),
      finishAuth: vi.fn(fail),
      cancelAuth: vi.fn(fail),
      setAccountEnabled:
        overrides.setAccountEnabled ?? vi.fn(async () => ({ ok: true as const, value: undefined })),
      renameAccount: vi.fn(async () => ({ ok: true as const, value: undefined })),
      deleteAccount: vi.fn(fail),
      refreshCredentials: vi.fn(fail),
    },
  } as unknown as IGraphAgentService;
}

describe("GraphAgent custom providers panel & protocol-family editor", () => {
  const newApiProvider: CustomProvider = {
    providerId: "custom-newapi",
    templateKind: "new-api",
    name: "New API 中转站",
    icon: null,
    revision: 1,
    offerings: [
      {
        offeringId: "off-main",
        name: "主线路",
        siteBaseUrl: "https://relay.example",
        routes: [
          { protocol: "openai-chat", baseUrl: "https://relay.example/v1" },
          { protocol: "openai-responses", baseUrl: "https://relay.example/v1" },
        ],
      },
    ],
  };

  const secondProvider: CustomProvider = {
    providerId: "custom-other",
    templateKind: "generic",
    name: "备用兼容站",
    icon: null,
    revision: 2,
    offerings: [
      {
        offeringId: "off-other",
        name: "默认接入点",
        routes: [{ protocol: "openai-chat", baseUrl: "https://other.example/v1" }],
      },
    ],
  };

  it("collapses low-frequency actions into DropdownMenu for 6-action New API rows and isolates per-account & per-provider loading", async () => {
    let resolveToggle!: (value: ServiceResult<void>) => void;
    const togglePromise = new Promise<ServiceResult<void>>((resolve) => {
      resolveToggle = resolve;
    });
    let resolveRefs!: (value: ServiceResult<[]>) => void;
    const refsPromise = new Promise<ServiceResult<[]>>((resolve) => {
      resolveRefs = resolve;
    });

    const accA = createAccount({ id: "acc-a", displayName: "账号 A" });
    const accB = createAccount({ id: "acc-b", displayName: "账号 B" });
    const service = createMockService([newApiProvider, secondProvider], {
      setAccountEnabled: vi.fn(() => togglePromise),
      references: vi.fn(() => refsPromise),
    });

    const wrapper = mount(CustomProvidersPanel, {
      props: { snapshot: createSnapshot([accA, accB]) },
      global: { provide: { [graphServiceKey as symbol]: service } },
    });
    await flushPromises();

    // 展开第一个自定义供应商，并验证 New API 模板默认图标与通用模板首字母回退
    const providerCards = wrapper.findAll(".provider-row");
    expect(providerCards).toHaveLength(2);
    expect(providerCards[0]!.get(".provider-mark img").attributes("src")).toMatch(/newapi\.png$/);
    expect(providerCards[1]!.get(".provider-mark").classes()).toContain("is-fallback");
    expect(providerCards[1]!.find(".provider-mark img").exists()).toBe(false);
    await providerCards[0]!.get('button[aria-label="展开接入点"]').trigger("click");

    const rows = providerCards[0]!.findAll(".provider-account-row");
    expect(rows).toHaveLength(2);

    // 验证 6 动作账号行采用三段 Flex 布局：行内直显 3 个高频动作 + 「⋯」更多菜单
    const rowA = rows[0]!;
    const rowB = rows[1]!;
    expect(rowA.find(".account-row-main").exists()).toBe(true);
    expect(rowA.find(".account-row-meta .status-pill.is-enabled").text()).toContain("已启用");
    const actionsA = rowA.get(".account-row-actions");
    expect(actionsA.find("#model-for-acc-a").exists()).toBe(true);
    expect(actionsA.text()).toContain("Key 与用量");
    expect(actionsA.find('button[aria-label="编辑账号"]').exists()).toBe(true);
    // 低频操作（变更绑定/停用/删除）不在行内平铺，收纳在「⋯」菜单中
    expect(actionsA.text()).not.toContain("变更绑定");

    const moreTriggerA = actionsA.get('button[aria-label="更多账号操作"]');
    await moreTriggerA.trigger("keydown", { key: "ArrowDown" });
    const menuItemsA = actionsA.findAll('[role="menuitem"]');
    expect(menuItemsA.map((item) => item.text().trim())).toEqual(["变更绑定", "停用", "删除账号"]);

    // 触发账号 A 的「停用」——进入局部 Loading
    await menuItemsA[1]!.trigger("click");
    expect(moreTriggerA.attributes("aria-busy")).toBe("true");
    expect(moreTriggerA.find(".is-spinning").exists()).toBe(true);
    expect(actionsA.get('button[aria-label="编辑账号"]').attributes("disabled")).toBeDefined();
    // 非删除中时「模型配置」仍可点击；账号 B 与供应商 2 不受影响
    expect(actionsA.get("#model-for-acc-a").attributes("disabled")).toBeUndefined();
    expect(rowB.get('button[aria-label="编辑账号"]').attributes("disabled")).toBeUndefined();
    expect(rowB.get('button[aria-label="更多账号操作"]').attributes("disabled")).toBeUndefined();

    // 同一时刻对供应商 2 触发删除引用检查：仅锁定供应商 2 卡片的编辑/删除
    const deleteProvider2 = providerCards[1]!.get('button[aria-label="删除供应商"]');
    const editProvider2 = providerCards[1]!.get('button[aria-label="编辑供应商"]');
    const editProvider1 = providerCards[0]!.get('button[aria-label="编辑供应商"]');
    await deleteProvider2.trigger("click");
    expect(deleteProvider2.attributes("aria-busy")).toBe("true");
    expect(deleteProvider2.find(".is-spinning").exists()).toBe(true);
    expect(editProvider2.attributes("disabled")).toBeDefined();
    expect(editProvider1.attributes("disabled")).toBeUndefined();

    resolveToggle({ ok: true, value: undefined });
    resolveRefs({ ok: true, value: [] });
    await flushPromises();
    expect(moreTriggerA.attributes("aria-busy")).toBeUndefined();
    expect(deleteProvider2.attributes("aria-busy")).toBeUndefined();
    wrapper.unmount();
  });

  it("groups CustomProviderEditor endpoints by protocol family with one API root URL per family and persists all enabled routes", async () => {
    const createSpy = vi.fn(
      async (_input: Parameters<IGraphAgentService["customProviders"]["create"]>[0]) => ({
        ok: true as const,
        value: newApiProvider,
      }),
    );
    const service = createMockService([], { create: createSpy });
    const wrapper = mount(CustomProviderEditor, {
      global: { provide: { [graphServiceKey as symbol]: service } },
    });

    // 默认新接入点仅包含 OpenAI 协议族（启用 openai-chat），且只有 1 个 API 根地址输入框
    const openaiCard = wrapper.get('[data-family="openai"]');
    expect(openaiCard.findAll('input[type="url"]')).toHaveLength(1);

    // 勾选同一族下的 OpenAI Responses 与 OpenAI 图片生成，仍然只有 1 个 OpenAI 根地址输入框
    const chips = openaiCard.findAll(".endpoint-toggle-chip");
    const responsesChip = chips.find((c) => c.text().includes("OpenAI Responses"))!;
    const imagesChip = chips.find((c) => c.text().includes("OpenAI 图片生成"))!;
    await responsesChip.get('input[type="checkbox"]').setValue(true);
    await imagesChip.get('input[type="checkbox"]').setValue(true);
    expect(openaiCard.findAll('input[type="url"]')).toHaveLength(1);

    // 填写供应商名称和该协议族唯一的 API 根地址
    await wrapper.get('input[placeholder="例如：公司中转站"]').setValue("聚合中转");
    await openaiCard.get('input[type="url"]').setValue("https://relay.example/v1");

    // 添加 Anthropic 协议族并填写独立根地址
    const addAnthropicBtn = wrapper
      .findAll("button")
      .find((b) => b.text().includes("Anthropic 协议族"))!;
    await addAnthropicBtn.trigger("click");
    const anthropicCard = wrapper.get('[data-family="anthropic"]');
    expect(anthropicCard.findAll('input[type="url"]')).toHaveLength(1);
    await anthropicCard.get('input[type="url"]').setValue("https://anthropic-relay.example/v1");

    await wrapper.get("form").trigger("submit");
    await flushPromises();

    expect(createSpy).toHaveBeenCalledOnce();
    const payload = createSpy.mock.calls[0]![0];
    expect(payload.name).toBe("聚合中转");
    expect(payload.offerings).toHaveLength(1);
    expect(payload.offerings[0]!.routes).toEqual([
      {
        protocol: "openai-chat",
        baseUrl: "https://relay.example/v1",
        protocolVersion: null,
        chatOutputLimitField: "max_completion_tokens",
      },
      {
        protocol: "openai-responses",
        baseUrl: "https://relay.example/v1",
        protocolVersion: null,
      },
      {
        protocol: "openai-images-generations",
        baseUrl: "https://relay.example/v1",
        protocolVersion: null,
      },
      {
        protocol: "anthropic-messages",
        baseUrl: "https://anthropic-relay.example/v1",
        protocolVersion: "2023-06-01",
      },
    ]);
    wrapper.unmount();
  });

  it("configures a Jev-compatible decision site with a path suffix and credential header from its family card", async () => {
    const createSpy = vi.fn(
      async (_input: Parameters<IGraphAgentService["customProviders"]["create"]>[0]) => ({
        ok: true as const,
        value: newApiProvider,
      }),
    );
    const service = createMockService([], { create: createSpy });
    const wrapper = mount(CustomProviderEditor, {
      global: { provide: { [graphServiceKey as symbol]: service } },
    });

    await wrapper.get('input[placeholder="例如：公司中转站"]').setValue("决策中转");
    await wrapper
      .get('[data-family="openai"] input[type="url"]')
      .setValue("https://relay.example/v1");
    const addFamily = wrapper.findAll("button").find((b) => b.text().includes("Jev 决策协议族"))!;
    await addFamily.trigger("click");
    const jevCard = wrapper.get('[data-family="jev"]');
    // 未覆盖时芯片显示协议默认的资源名。
    expect(chip(jevCard)).toBe("systemone");
    await jevCard.get('input[type="url"]').setValue("https://decision.example/api/alpha");
    // 以斜杠开头的写法不合法：字段下给出格式提示，保存被拦下。
    await jevCard.get('input[placeholder="systemone"]').setValue("/decisions");
    expect(jevCard.get('input[placeholder="systemone"]').attributes("aria-invalid")).toBe("true");
    expect(jevCard.text()).toContain("路径后缀由斜杠分隔的路径段组成");
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    expect(createSpy).not.toHaveBeenCalled();
    expect(wrapper.get('[role="alert"]').text()).toContain("路径后缀由斜杠分隔的路径段组成");
    await jevCard.get('input[placeholder="systemone"]').setValue("decisions");
    expect(jevCard.get('input[placeholder="systemone"]').attributes("aria-invalid")).toBe("false");
    expect(jevCard.text()).toContain("留空使用协议默认的 systemone");
    expect(chip(jevCard)).toBe("decisions");
    expect(jevCard.text()).toContain("路径 decisions");
    // 协议默认走 Bearer；使用专用鉴权头的站点在族策略里改。
    await jevCard.get(".rich-select-trigger").trigger("click");
    await jevCard.get('[role="option"][data-value="x-goog-api-key"]').trigger("click");

    await wrapper.get("form").trigger("submit");
    await flushPromises();

    expect(createSpy).toHaveBeenCalledOnce();
    const payload = createSpy.mock.calls[0]![0];
    expect(payload.familyPolicies).toEqual({ jev: { authentication: "x-goog-api-key" } });
    expect(payload.offerings[0]!.routes.find((route) => route.protocol === "jev-decision")).toEqual(
      {
        protocol: "jev-decision",
        baseUrl: "https://decision.example/api/alpha",
        protocolVersion: null,
        relativePath: "decisions",
      },
    );
    wrapper.unmount();
  });

  it("shows a stored decision path override in the editor and drops it when it returns to the protocol default", async () => {
    const decisionProvider: CustomProvider = {
      providerId: "custom-decision",
      templateKind: "generic",
      name: "决策中转",
      icon: null,
      revision: 3,
      familyPolicies: { jev: { authentication: "x-goog-api-key" } },
      offerings: [
        {
          offeringId: "off-decision",
          name: "决策",
          routes: [
            {
              protocol: "jev-decision",
              baseUrl: "https://decision.example/api/alpha",
              protocolVersion: null,
              relativePath: "decisions",
            },
          ],
        },
      ],
    };
    const editSpy = vi.fn(
      async (
        _id: string,
        _input: Parameters<IGraphAgentService["customProviders"]["edit"]>[1],
      ) => ({ ok: true as const, value: decisionProvider }),
    );
    const service = createMockService([decisionProvider], { edit: editSpy });
    const wrapper = mount(CustomProviderEditor, {
      props: { provider: decisionProvider },
      global: { provide: { [graphServiceKey as symbol]: service } },
    });
    const jevCard = wrapper.get('[data-family="jev"]');
    expect(chip(jevCard)).toBe("decisions");
    expect(jevCard.get('input[placeholder="systemone"]').element).toHaveProperty(
      "value",
      "decisions",
    );

    // 改回协议默认的资源名：不再保留覆盖值，芯片随之显示默认路径。
    await jevCard.get('input[placeholder="systemone"]').setValue("systemone");
    expect(chip(jevCard)).toBe("systemone");
    await wrapper.get("form").trigger("submit");
    await flushPromises();

    expect(editSpy).toHaveBeenCalledOnce();
    const [, payload] = editSpy.mock.calls[0]!;
    expect(payload.expectedRevision).toBe(3);
    expect(payload.familyPolicies).toEqual({ jev: { authentication: "x-goog-api-key" } });
    expect(payload.offerings[0]!.routes).toEqual([
      {
        protocol: "jev-decision",
        baseUrl: "https://decision.example/api/alpha",
        protocolVersion: null,
      },
    ]);
    wrapper.unmount();
  });

  it("auto-fills the NewAPI key name on PAT import and allows optional custom override", async () => {
    const listOfferingKeys = vi.fn(async () => ({
      ok: true as const,
      value: {
        page: 1,
        pageSize: 20,
        total: 2,
        items: [
          { id: 11, name: "开发用 Key", group: "default", status: 1, expiresAt: -1 },
          { id: 12, name: "", group: "default", status: 1, expiresAt: -1 },
        ],
      },
    }));
    const createAccountWithKey = vi.fn(async () => ({ ok: true as const, value: {} }));
    const service = {
      newApi: {
        listOfferingKeys,
        createAccountWithKey,
      },
    } as unknown as IGraphAgentService;

    const wrapper = mount(NewApiAccountDialog, {
      props: {
        target: {
          instanceId: "inst-1",
          contextId: "ctx-1",
          providerId: "custom-newapi",
          offeringId: "off-main",
          expectedProviderRevision: 1,
        },
        label: "中转站 / 主线路",
        site: "https://relay.example",
        editable: true,
      },
      global: { provide: { [graphServiceKey as symbol]: service } },
    });

    await wrapper.get('input[type="password"]').setValue("nap_pat_secret");
    await wrapper.get("form").trigger("submit");
    await flushPromises();

    // 不填写自定义名称时按钮直接可用，点击后自动带入查询到的 Key 名称
    const addButtons = wrapper.findAll(".site-keys button");
    expect(addButtons).toHaveLength(2);
    expect(addButtons[0]!.attributes("disabled")).toBeUndefined();
    await addButtons[0]!.trigger("click");
    await flushPromises();
    expect(createAccountWithKey).toHaveBeenCalledWith(
      expect.objectContaining({ tokenId: 11, displayName: "开发用 Key" }),
      expect.any(AbortSignal),
    );

    // 填写自定义名称时优先使用自定义名称
    await wrapper.get('input[type="password"]').setValue("nap_pat_secret");
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    await wrapper.get('input[maxlength="128"]').setValue("手动覆盖名");
    await wrapper.findAll(".site-keys button")[1]!.trigger("click");
    await flushPromises();
    expect(createAccountWithKey).toHaveBeenLastCalledWith(
      expect.objectContaining({ tokenId: 12, displayName: "手动覆盖名" }),
      expect.any(AbortSignal),
    );
    wrapper.unmount();
  });
});
