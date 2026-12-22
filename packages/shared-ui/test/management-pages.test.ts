import { mount, flushPromises } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";
import type {
  CredentialManagementStatus,
  ICredentialManagementService,
  IProviderService,
  OfferingRouteConfig,
  ProviderManagementSnapshot,
  PublicConnection,
  ServiceResult,
} from "@astra-conductor/contract/common";
import {
  AppShell,
  AuthDialog,
  ConnectionDialog,
  CredentialsPage,
  ProvidersPage,
  catalogPresentations,
  credentialServiceKey,
  providerServiceKey,
  providerUiOptionsKey,
} from "../src/index";

const unavailable = <T>(): Promise<ServiceResult<T>> =>
  Promise.resolve({
    ok: false,
    error: { code: "unavailable", message: "功能不可用", retryable: false },
  });
const snapshot = (
  instanceId = "instance-1",
  revision = 0,
): ProviderManagementSnapshot => ({
  schemaVersion: 1,
  instanceId,
  revision,
  generatedAt: "2026-11-08T00:00:00Z",
  stamp: { instanceId, revision, scope: "providers" },
  backend: { contextId: instanceId, selected: "shared", active: "unavailable" },
  accounts: [],
  connections: [],
  providers: [
    {
      provider: "test",
      displayName: "Test",
      offerings: [
        {
          id: "test",
          provider: "test",
          displayName: "Test",
          authMethods: [{ method: "api-key", interaction: "secret-form" }],
          plans: [],
        },
      ],
    },
  ],
  actions: { startAuth: { state: "disabled", reason: "共享服务尚未连接" } },
});
function providers(): IProviderService {
  return {
    getSnapshot: async () => ({ ok: true, value: snapshot() }),
    getConnection: unavailable,
    createConnection: unavailable,
    editConnection: unavailable,
    subscribe: () => () => {},
    startAuth: unavailable,
    getAuthSession: unavailable,
    finishAuth: unavailable,
    cancelAuth: unavailable,
    setAccountEnabled: unavailable,
    renameAccount: unavailable,
    deleteAccount: unavailable,
    refreshCredentials: unavailable,
  };
}
const status: CredentialManagementStatus = {
  available: true,
  installState: "installed",
  installedVersion: "1.0.0",
  requiredApiLevel: "2",
  installationDirectory: null,
  localPackageDirectory: "C:/package",
  localPackageState: "ready",
  downloadState: "not-configured",
  directorySelectionAvailable: false,
  serviceState: "READY",
  migrationState: "private",
  vaultDirectory: "C:/vault",
  storageVersion: null,
  recordCount: 0,
  frozen: false,
  deliveryAcknowledged: false,
  rememberedKey: false,
  selectedBackend: "private",
  activeBackend: "private",
  snapshotAt: null,
  keyCleanupPending: false,
  sessionCleanupPending: false,
  brokerOwnership: "broker",
  lastError: null,
  role: "receiver",
  privateAvailable: true,
  capabilities: {
    verifyImport: { state: "enabled" },
    confirmImport: { state: "enabled" },
  },
};
function credentials(): ICredentialManagementService {
  return {
    getStatus: async () => ({ ok: true, value: status }),
    subscribe: () => () => {},
    selectDirectory: unavailable,
    adoptVault: unavailable,
    checkRelease: unavailable,
    setReleaseAuth: unavailable,
    installRelease: unavailable,
    install: unavailable,
    uninstall: unavailable,
    exportCredentials: unavailable,
    resumeExport: unavailable,
    clearExportTarget: unavailable,
    restartExport: unavailable,
    acknowledgeDelivery: unavailable,
    cancel: unavailable,
    cancelExport: unavailable,
    enableShared: unavailable,
    switchToPrivate: unavailable,
    relocate: unavailable,
    returnToPrivate: unavailable,
    rejoinShared: unavailable,
    verifyImport: unavailable,
    confirmImport: unavailable,
    cancelPreview: unavailable,
    retry: unavailable,
  };
}

describe("shared management pages", () => {
  const page = (service: ICredentialManagementService) =>
    mount(CredentialsPage, {
      global: { provide: { [credentialServiceKey as symbol]: service } },
    });
  it.each([
    { confirmClear: false, busy: false, calls: ["export"] },
    { confirmClear: true, busy: true, calls: ["export", "clear"] },
    { confirmClear: true, busy: false, calls: ["export", "clear", "export"] },
  ])(
    "separates inline confirmation, clearing and one retry ($confirmClear, $busy)",
    async scenario => {
      const service = credentials();
      const calls: string[] = [];
      const target = "C:/chosen";
      const operation = {
        id: "export-op",
        kind: "export",
        vaultDirectory: target,
        failedVaultId: "old-vault",
      };
      let current: CredentialManagementStatus = { ...status, operation };
      service.getStatus = async () => ({ ok: true, value: current });
      service.exportCredentials = async () => {
        calls.push("export");
        return {
          ok: false,
          error: {
            code: "export-target-conflict",
            message: "不可导出",
            retryable: false,
          },
        };
      };
      service.clearExportTarget = async (op, id) => {
        calls.push("clear");
        expect([op, id]).toEqual([operation.id, operation.failedVaultId]);
        return scenario.busy
          ? {
              ok: false,
              error: { code: "vault-in-use", message: "共享库正在使用", retryable: true },
            }
          : { ok: true, value: undefined };
      };
      const confirm = vi.spyOn(window, "confirm");
      const wrapper = page(service);
      try {
        await flushPromises();
        await wrapper
          .findAll("button")
          .find(item => item.text().includes("继续导出向导"))!
          .trigger("click");
        await flushPromises();
        expect(wrapper.text()).toContain(target);
        const dangerBtn = () =>
          wrapper
            .findAll("button")
            .find(item => item.text().trim() === "清空目标并重新导出")!;
        expect(dangerBtn().attributes("disabled")).toBeDefined();
        await wrapper
          .findAll("button")
          .find(item => item.text().trim() === "重试检查")!
          .trigger("click");
        await flushPromises();
        if (scenario.confirmClear) {
          await wrapper.get('input[data-action="confirm-clear-target"]').setValue(true);
          expect(dangerBtn().attributes("disabled")).toBeUndefined();
          await dangerBtn().trigger("click");
          await flushPromises();
        }
        expect(calls).toEqual(scenario.calls);
        expect(confirm).not.toHaveBeenCalled();
      } finally {
        wrapper.unmount();
        confirm.mockRestore();
      }
    },
  );

  it("keeps the verified import and private backend across status refresh and a retryable failure", async () => {
    const service = credentials();
    const wrapper = page(service);
    const button = (label: string) =>
      wrapper.findAll("button").find(item => item.text().trim() === label)!;
    vi.spyOn(service, "verifyImport").mockResolvedValue({
      ok: true,
      value: { previewId: "preview", storageVersion: "v1", recordCount: 0, accounts: [] },
    });
    const confirm = vi
      .spyOn(service, "confirmImport")
      .mockResolvedValueOnce({
        ok: false,
        error: { code: "secure-storage", message: "保存失败", retryable: true },
      })
      .mockImplementation(async () => {
        service.getStatus = async () => ({
          ok: true,
          value: { ...status, migrationState: "import-ready", rememberedKey: true },
        });
        return { ok: true, value: undefined };
      });
    await flushPromises();
    await button("导入凭据").trigger("click");
    expect(
      wrapper.find('#cred-desktop-directory[data-form-mode="export"]').exists(),
    ).toBe(false);
    await wrapper
      .get('#cred-desktop-directory[data-form-mode="import"]')
      .setValue("C:/new");
    await button("下一步：验证迁移密钥 →").trigger("click");
    await flushPromises();
    await wrapper.get("#cred-import-key").setValue("fictional");
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    expect(wrapper.find('[data-section="import-preview"]').exists()).toBe(true);
    await button("确认导入并保存本机密钥 →").trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("保存失败");
    expect(wrapper.find('[data-section="import-preview"]').exists()).toBe(true);
    await button("确认导入并保存本机密钥 →").trigger("click");
    await flushPromises();
    expect(confirm.mock.calls).toEqual([["preview"], ["preview"]]);
    expect(wrapper.text()).toContain("切换到共享存储");
    wrapper.unmount();
  });

  it("restores a live host preview after reopening, and expires only the preview", async () => {
    const service = credentials();
    const operation = { id: "import-op", kind: "import", vaultDirectory: "C:/chosen" };
    let current: CredentialManagementStatus = {
      ...status,
      operation,
      importPreview: {
        previewId: "p",
        storageVersion: "v",
        recordCount: 0,
        accounts: [],
      },
    };
    service.getStatus = async () => ({ ok: true, value: current });
    const wrapper = page(service);
    await flushPromises();
    await wrapper
      .findAll("button")
      .find(item => item.text().includes("继续导入向导"))!
      .trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-section="import-preview"]').exists()).toBe(true);
    current = { ...current, importPreview: null };
    await wrapper
      .findAll("button")
      .find(item => item.text().trim() === "← 暂离返回概览")!
      .trigger("click");
    await flushPromises();
    await wrapper
      .findAll("button")
      .find(item => item.text().trim() === "重新检查")!
      .trigger("click");
    await flushPromises();
    await wrapper
      .findAll("button")
      .find(item => item.text().includes("继续导入向导"))!
      .trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-section="import-preview"]').exists()).toBe(false);
    expect(wrapper.text()).toContain("C:/chosen");
    wrapper.unmount();
  });

  it("recovers an outstanding delivery in shared mode and clears it on acknowledgement", async () => {
    const service = credentials();
    let current: CredentialManagementStatus = {
      ...status,
      migrationState: "shared",
      selectedBackend: "shared",
      activeBackend: "shared",
      storageVersion: "v1",
      rememberedKey: true,
      capabilities: { recoverDelivery: { state: "enabled" } },
    };
    service.getStatus = async () => ({ ok: true, value: current });
    service.resumeExport = async () => ({
      ok: true,
      value: { storageVersion: "v1", migrationKey: "fictional-delivery" },
    });
    service.acknowledgeDelivery = async () => {
      current = { ...current, deliveryAcknowledged: true };
      return { ok: true, value: undefined };
    };
    const wrapper = page(service);
    const button = (label: string) =>
      wrapper.findAll("button").find(item => item.text().trim() === label)!;
    await flushPromises();
    await button("继续导出向导 →").trigger("click");
    await flushPromises();
    await button("恢复获取迁移密钥").trigger("click");
    await flushPromises();
    expect((wrapper.get("textarea").element as HTMLTextAreaElement).value).toBe(
      "fictional-delivery",
    );
    await button("我已安全保存，进入下一步 →").trigger("click");
    await flushPromises();
    expect(wrapper.find("textarea").exists()).toBe(false);
    expect(wrapper.text()).toContain("已成功切换到共享存储");
    wrapper.unmount();
  });
  it("keeps the two return steps separate and never offers a private form to a Web host", async () => {
    const service = credentials();
    let current: CredentialManagementStatus = {
      ...status,
      migrationState: "shared",
      selectedBackend: "shared",
      activeBackend: "shared",
      rememberedKey: true,
    };
    service.getStatus = async () => ({ ok: true, value: current });
    const prepare = vi.spyOn(service, "returnToPrivate").mockImplementation(async () => {
      current = { ...current, migrationState: "private-ready" };
      return { ok: true, value: undefined };
    });
    const switchBackend = vi.spyOn(service, "switchToPrivate");
    const confirm = vi.spyOn(window, "confirm");
    const wrapper = page(service);
    const button = (label: string) =>
      wrapper.findAll("button").find(item => item.text().trim() === label)!;
    await flushPromises();
    await button("准备返回内置存储").trigger("click");
    await flushPromises();
    await wrapper.get('input[data-action="confirm-return-risk"]').setValue(true);
    await button("准备本地备份 →").trigger("click");
    await flushPromises();
    expect(prepare).toHaveBeenCalledWith(true);
    expect(switchBackend).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
    expect(button("切换到本机内置存储")).toBeDefined();
    await button("← 暂离返回概览").trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("已记住");
    current = {
      ...current,
      migrationState: null,
      privateAvailable: false,
      activeBackend: "unavailable",
    };
    await button("重新检查").trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("尚未接入共享存储");
    expect(button("导入凭据")).toBeUndefined();
    expect(button("准备返回内置存储")).toBeUndefined();
    confirm.mockRestore();
    wrapper.unmount();
  });

  it("lets a web receiver pick and adopt a directory, and keeps that form off the desktop page", async () => {
    const service = credentials();
    let current: CredentialManagementStatus = {
      ...status,
      migrationState: null,
      role: "receiver",
      privateAvailable: false,
      selectedBackend: "shared",
      activeBackend: "unavailable",
      vaultDirectory: null,
      directorySelectionAvailable: true,
      capabilities: { adoptVault: { state: "enabled" } },
    };
    service.getStatus = async () => ({ ok: true, value: current });
    service.selectDirectory = async () => ({
      ok: false,
      error: {
        code: "desktop-unavailable",
        message: "当前宿主不能打开目录选择器",
        retryable: false,
      },
    });
    const adopt = vi.spyOn(service, "adoptVault").mockImplementation(async () => {
      current = { ...current, vaultDirectory: "D:/shared/acme-vault" };
      return { ok: true, value: undefined };
    });
    const wrapper = page(service);
    const button = (label: string) =>
      wrapper.findAll("button").find(item => item.text() === label)!;
    await flushPromises();
    expect(wrapper.text()).toContain("选择已授权的共享目录，或填写完整绝对路径。");
    expect(button("接入此共享库")).toBeDefined();
    expect(button("导出凭据")).toBeUndefined();
    expect(button("导入凭据")).toBeUndefined();
    await button("选择目录").trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("当前宿主不能打开目录选择器");
    service.selectDirectory = async () => ({ ok: true, value: "D:/shared/acme-vault" });
    await button("选择目录").trigger("click");
    await flushPromises();
    const directory = wrapper.get("#cred-web-directory").element as HTMLInputElement;
    expect(directory.value).toBe("D:/shared/acme-vault");
    await wrapper.get("#cred-web-client-id").setValue("   ");
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    expect(adopt).toHaveBeenLastCalledWith("D:/shared/acme-vault", undefined);
    await wrapper.get("#cred-web-client-id").setValue("  graph-agent-demo  ");
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    expect(adopt).toHaveBeenLastCalledWith("D:/shared/acme-vault", "graph-agent-demo");
    expect((wrapper.get("#cred-web-client-id").element as HTMLInputElement).value).toBe(
      "",
    );
    expect(button("更换共享目录")).toBeTruthy();
    wrapper.unmount();

    const desktop = credentials();
    const desktopPage = page(desktop);
    await flushPromises();
    const desktopButton = (label: string) =>
      desktopPage.findAll("button").find(item => item.text() === label);
    expect(desktopButton("导出凭据")).toBeDefined();
    expect(desktopButton("导入凭据")).toBeDefined();
    expect(desktopPage.text()).not.toContain("接入共享目录");
    expect(desktopButton("接入此共享库")).toBeUndefined();
    desktopPage.unmount();
  });
  it("reuses a fixed enabled GitHub account for release queries and saves checkbox changes", async () => {
    const service = credentials();
    let current: CredentialManagementStatus = {
      ...status,
      downloadState: "available",
      releaseAuth: {
        enabled: false,
        accountId: null,
        accounts: [
          {
            id: "github-a",
            displayName: "octocat",
            maskedIdentifier: "oc***at",
            authMethod: "device-code",
            authMethodLabel: "设备码",
            publicMetadata: {},
          },
          {
            id: "github-b",
            displayName: "hubot",
            maskedIdentifier: "hu***ot",
            authMethod: "device-code",
            authMethodLabel: "设备码",
            publicMetadata: {},
          },
        ],
      },
    };
    service.getStatus = async () => ({ ok: true, value: current });
    const save = vi
      .spyOn(service, "setReleaseAuth")
      .mockImplementation(async (enabled, accountId) => {
        current = {
          ...current,
          releaseAuth: { ...current.releaseAuth!, enabled, accountId },
        };
        return { ok: true, value: undefined };
      });
    const wrapper = page(service);
    await flushPromises();
    const checkbox = () => wrapper.get('input[data-action="release-auth-reuse"]');
    expect((checkbox().element as HTMLInputElement).checked).toBe(false);
    expect(wrapper.get('[role="combobox"]').text()).toContain("oc***at");
    await checkbox().setValue(true);
    await flushPromises();
    expect(save).toHaveBeenLastCalledWith(true, "github-a");
    expect((checkbox().element as HTMLInputElement).checked).toBe(true);
    await wrapper.get('[role="combobox"]').trigger("click");
    await wrapper.get('[role="option"][data-value="github-b"]').trigger("click");
    await flushPromises();
    expect(save).toHaveBeenLastCalledWith(true, "github-b");
    expect(wrapper.get('[role="combobox"]').text()).toContain("hu***ot");
    wrapper.unmount();
  });
  it("renders product-injected navigation and the purple theme", async () => {
    const wrapper = mount(AppShell, {
      props: {
        brand: { name: "GraphAgent", icon: "brand.svg", theme: "purple" },
        activeId: "home",
        navigation: [
          { id: "home", label: "主页" },
          { id: "providers", label: "供应商" },
        ],
      },
      slots: { default: "Product page" },
    });
    expect(wrapper.classes()).toContain("theme-purple");
    expect(document.documentElement.getAttribute("data-product")).toBe("graph-agent");
    await wrapper.findAll("nav button")[1]!.trigger("click");
    expect(wrapper.emitted("navigate")).toEqual([["providers"]]);
    expect(wrapper.text()).toContain("Product page");
    wrapper.unmount();
    expect(document.documentElement.getAttribute("data-product")).toBeNull();
  });
  it("shows host restrictions and never calls authentication when a broker is unavailable", async () => {
    const service = providers();
    const start = vi.spyOn(service, "startAuth");
    const stop = vi.fn();
    service.subscribe = () => stop;
    const wrapper = mount(ProvidersPage, {
      global: { provide: { [providerServiceKey as symbol]: service } },
    });
    await flushPromises();
    expect(wrapper.text()).toContain("共享服务尚未连接");
    const add = wrapper.findAll("button").find(button => button.text() === "添加账号")!;
    expect(add.attributes("disabled")).toBeDefined();
    await add.trigger("click");
    expect(start).not.toHaveBeenCalled();
    wrapper.unmount();
    expect(stop).toHaveBeenCalledOnce();
  });
  it("clears a submitted secret and uses the injected product session namespace", async () => {
    const service = providers();
    const start = vi.spyOn(service, "startAuth").mockImplementation(unavailable);
    const wrapper = mount(AuthDialog, {
      props: {
        provider: {
          id: "test",
          provider: "test",
          name: "Test",
          mark: "T",
          description: "",
          authMethods: [{ id: "api-key", label: "API Key", interaction: "secret-form" }],
        },
      },
      global: {
        provide: {
          [providerServiceKey as symbol]: service,
          [providerUiOptionsKey as symbol]: { sessionPrefix: "graphagent" },
        },
      },
    });
    await wrapper.get('input[type="password"]').setValue("fictional-secret");
    await wrapper.get("footer .primary-action").trigger("click");
    await flushPromises();
    expect(start).toHaveBeenCalledWith(
      { offeringId: "test", method: "api-key", apiKey: "fictional-secret" },
      undefined,
    );
    expect(
      (wrapper.get('input[type="password"]').element as HTMLInputElement).value,
    ).toBe("");
    expect(sessionStorage.getItem("graphagent.auth.test")).toBeNull();
    wrapper.unmount();
  });

  it("renders declared auth options generically and binds their values into the auth request", async () => {
    const service = providers();
    const start = vi.spyOn(service, "startAuth").mockImplementation(unavailable);
    const wrapper = mount(AuthDialog, {
      props: {
        provider: {
          id: "kimi-code-cn",
          provider: "kimi",
          name: "Kimi Code 国内版",
          mark: "K",
          description: "",
          authMethods: [
            { id: "api-key", label: "API Key", interaction: "secret-form" },
            {
              id: "device-code",
              label: "设备码",
              interaction: "device-code",
              options: [
                {
                  key: "cli-identity",
                  type: "boolean",
                  label: "兼容模式",
                  description: "以官方 CLI 身份请求",
                  default: false,
                },
                { key: "verbose", type: "boolean", label: "详细输出", default: true },
              ],
            },
          ],
        },
      },
      global: {
        provide: {
          [providerServiceKey as symbol]: service,
          [providerUiOptionsKey as symbol]: { sessionPrefix: "graphagent" },
        },
      },
    });
    // 默认标签页没有声明选项：不渲染任何选项控件，请求也不带 options。
    expect(wrapper.findAll(".auth-option")).toHaveLength(0);
    await wrapper.get('input[type="password"]').setValue("fictional-key");
    await wrapper.get("footer .primary-action").trigger("click");
    await flushPromises();
    expect(start).toHaveBeenLastCalledWith(
      { offeringId: "kimi-code-cn", method: "api-key", apiKey: "fictional-key" },
      undefined,
    );

    await wrapper.findAll('[role="tablist"] button')[1]!.trigger("click");
    const options = wrapper.findAll(".auth-option");
    expect(options.map(option => option.get("strong").text())).toEqual([
      "兼容模式",
      "详细输出",
    ]);
    expect(options[0]!.get("small").text()).toBe("以官方 CLI 身份请求");
    const checkboxes = wrapper.findAll('.auth-option input[type="checkbox"]');
    expect(
      checkboxes.map(checkbox => (checkbox.element as HTMLInputElement).checked),
    ).toEqual([false, true]);
    await checkboxes[0]!.setValue(true);
    await checkboxes[1]!.setValue(false);
    await wrapper.get("footer .primary-action").trigger("click");
    await flushPromises();
    // 展示层不解释选项：目录声明的键与绑定值原样进入认证请求。
    expect(start).toHaveBeenLastCalledWith(
      {
        offeringId: "kimi-code-cn",
        method: "device-code",
        options: { "cli-identity": true, verbose: false },
      },
      undefined,
    );

    // 切回没有选项的认证方式后，控件与绑定值一起消失。
    await wrapper.findAll('[role="tablist"] button')[0]!.trigger("click");
    expect(wrapper.findAll(".auth-option")).toHaveLength(0);
    wrapper.unmount();
  });

  it("shows a link-only device flow without an empty code box", async () => {
    const service = providers();
    const start = vi.spyOn(service, "startAuth").mockImplementation(async () => ({
      ok: true,
      value: {
        status: "pending" as const,
        sessionId: "session-1",
        interaction: "device-code" as const,
        verificationUri: "https://www.qianwenai.com/cli/device?code=QW-1234",
      },
    }));
    const dialog = () =>
      mount(AuthDialog, {
        props: {
          provider: {
            id: "aliyun-token-plan-subscription",
            provider: "alibaba",
            name: "百炼 / 千问 Token Plan 订阅",
            mark: "Q",
            description: "",
            authMethods: [
              { id: "device-code", label: "设备码", interaction: "device-code" },
            ],
          },
        },
        global: {
          provide: {
            [providerServiceKey as symbol]: service,
            [providerUiOptionsKey as symbol]: { sessionPrefix: "polyquota" },
          },
        },
      });
    // 千问 Device Flow 的验证链接自带授权信息：没有用户码时不渲染空的验证码框。
    const linkOnly = dialog();
    await linkOnly.get("footer .primary-action").trigger("click");
    await flushPromises();
    expect(start).toHaveBeenLastCalledWith(
      { offeringId: "aliyun-token-plan-subscription", method: "device-code" },
      undefined,
    );
    expect(linkOnly.find(".device-code").exists()).toBe(false);
    expect(linkOnly.get("a.verification-uri").attributes("href")).toBe(
      "https://www.qianwenai.com/cli/device?code=QW-1234",
    );
    expect(sessionStorage.getItem("polyquota.auth.aliyun-token-plan-subscription")).toBe(
      "session-1",
    );
    linkOnly.unmount();

    // 需要手工输入用户码的流程照常显示验证码框。
    sessionStorage.clear();
    start.mockImplementation(async () => ({
      ok: true,
      value: {
        status: "pending" as const,
        sessionId: "session-2",
        interaction: "device-code" as const,
        userCode: "WDJB-MJHT",
        verificationUri: "https://provider.test",
      },
    }));
    const coded = dialog();
    await coded.get("footer .primary-action").trigger("click");
    await flushPromises();
    expect(coded.get(".device-code").text()).toBe("WDJB-MJHT");
    coded.unmount();
  });

  it("projects declared auth options from the catalog without interpreting them", () => {
    const rows = catalogPresentations([
      {
        provider: "kimi",
        displayName: "Moonshot Kimi",
        offerings: [
          {
            id: "kimi-code-cn",
            provider: "kimi",
            displayName: "Kimi Code 国内版",
            authMethods: [
              { method: "api-key", interaction: "secret-form" },
              {
                method: "device-code",
                interaction: "device-code",
                options: [
                  {
                    key: "cli-identity",
                    type: "boolean",
                    label: "兼容模式",
                    default: false,
                  },
                ],
              },
            ],
            plans: [],
          },
        ],
      },
    ]);
    expect(rows[0]?.name).toBe("Kimi Code 国内版");
    expect(rows[0]?.authMethods.map(method => method.options)).toEqual([
      undefined,
      [{ key: "cli-identity", type: "boolean", label: "兼容模式", default: false }],
    ]);
  });

  const connectionResult = (
    overrides: Partial<PublicConnection> = {},
  ): PublicConnection => ({
    instanceId: "inst-1",
    contextId: "ctx-1",
    accountId: "acc-1",
    providerId: "vendor-fixed",
    offeringId: "vendor-fixed-api-key",
    displayName: "Main Key",
    recordRevision: "rev-1",
    routes: [],
    ...overrides,
  });

  it("renders fixed-route offerings from routeConfig without route inputs and submits empty routes", async () => {
    const service = providers();
    const createConnection = vi.spyOn(service, "createConnection").mockResolvedValue({
      ok: true,
      value: connectionResult(),
    });
    const routeConfig: OfferingRouteConfig = {
      mode: "fixed",
      allowedProtocols: ["openai-chat", "openai-responses"],
      defaults: [
        { protocol: "openai-chat", baseUrl: "https://api.vendor.example/v1" },
        { protocol: "openai-responses", baseUrl: "https://api.vendor.example/v1" },
      ],
    };
    const wrapper = mount(ConnectionDialog, {
      props: {
        context: { instanceId: "inst-1", contextId: "ctx-1" },
        providerId: "vendor-fixed",
        offeringId: "vendor-fixed-api-key",
        offeringLabel: "Vendor Fixed",
        routeConfig,
      },
      global: { provide: { [providerServiceKey as symbol]: service } },
    });
    expect(wrapper.findAll('input[type="url"]')).toHaveLength(0);
    await wrapper.get("#connection-name").setValue("Main Key");
    await wrapper.get("#connection-key").setValue("fictional-key");
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    expect(createConnection).toHaveBeenCalledWith(
      expect.objectContaining({
        providerId: "vendor-fixed",
        offeringId: "vendor-fixed-api-key",
        displayName: "Main Key",
        apiKey: "fictional-key",
        routes: [],
      }),
      { instanceId: "inst-1", contextId: "ctx-1" },
    );
    wrapper.unmount();
  });

  it("renders groupByFamily editable routeConfig and preserves requestRule and chatOutputLimitField on edit", async () => {
    const service = providers();
    const createConnection = vi.spyOn(service, "createConnection").mockResolvedValue({
      ok: true,
      value: connectionResult({
        accountId: "acc-2",
        providerId: "vendor-grouped",
        offeringId: "vendor-grouped-api-key",
        displayName: "Grouped Key",
      }),
    });
    const routeConfig: OfferingRouteConfig = {
      mode: "editable",
      groupByFamily: true,
      allowedProtocols: ["openai-chat", "openai-responses", "anthropic-messages"],
      defaults: [
        { protocol: "openai-chat", baseUrl: "https://api.vendor.example" },
        { protocol: "openai-responses", baseUrl: "https://api.vendor.example" },
        {
          protocol: "anthropic-messages",
          baseUrl: "https://api.vendor.example/anthropic/v1",
          protocolVersion: "2023-06-01",
        },
      ],
    };
    const wrapper = mount(ConnectionDialog, {
      props: {
        context: { instanceId: "inst-1", contextId: "ctx-1" },
        providerId: "vendor-grouped",
        offeringId: "vendor-grouped-api-key",
        routeConfig,
      },
      global: { provide: { [providerServiceKey as symbol]: service } },
    });
    expect((wrapper.get("#route-family-openai").element as HTMLInputElement).value).toBe(
      "https://api.vendor.example",
    );
    expect(
      (wrapper.get("#route-family-anthropic").element as HTMLInputElement).value,
    ).toBe("https://api.vendor.example/anthropic/v1");
    expect((wrapper.get("#anthropic-version").element as HTMLInputElement).value).toBe(
      "2023-06-01",
    );
    const checkboxes = wrapper.findAll('input[type="checkbox"]');
    expect(checkboxes).toHaveLength(2);
    await checkboxes[1]!.setValue(false);
    await wrapper.get("#connection-name").setValue("Grouped Key");
    await wrapper.get("#connection-key").setValue("fictional-grouped-key");
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    expect(createConnection).toHaveBeenCalledWith(
      expect.objectContaining({
        routes: [
          {
            protocol: "openai-chat",
            baseUrl: "https://api.vendor.example",
            protocolVersion: null,
          },
          {
            protocol: "anthropic-messages",
            baseUrl: "https://api.vendor.example/anthropic/v1",
            protocolVersion: "2023-06-01",
          },
        ],
      }),
      { instanceId: "inst-1", contextId: "ctx-1" },
    );
    wrapper.unmount();

    const requestRule = { operation: "chat" as const, body: { custom_flag: true } };
    vi.spyOn(service, "getConnection").mockResolvedValue({
      ok: true,
      value: connectionResult({
        accountId: "acc-2",
        providerId: "vendor-grouped",
        offeringId: "vendor-grouped-api-key",
        displayName: "Grouped Key",
        routes: [
          {
            protocol: "openai-chat",
            baseUrl: "https://gateway.example",
            protocolVersion: null,
            bindingRevision: "bind-1",
            chatOutputLimitField: "max_tokens",
            requestRule,
          },
        ],
      }),
    });
    const editConnection = vi.spyOn(service, "editConnection").mockResolvedValue({
      ok: true,
      value: connectionResult({
        accountId: "acc-2",
        providerId: "vendor-grouped",
        offeringId: "vendor-grouped-api-key",
        displayName: "Grouped Key Renamed",
        recordRevision: "rev-2",
      }),
    });
    const editWrapper = mount(ConnectionDialog, {
      props: {
        context: { instanceId: "inst-1", contextId: "ctx-1" },
        accountId: "acc-2",
        providerId: "vendor-grouped",
        offeringId: "vendor-grouped-api-key",
        routeConfig,
      },
      global: { provide: { [providerServiceKey as symbol]: service } },
    });
    await flushPromises();
    await editWrapper.get("#connection-name").setValue("Grouped Key Renamed");
    await editWrapper.get("form").trigger("submit");
    await flushPromises();
    expect(editConnection).toHaveBeenCalledWith(
      "acc-2",
      expect.objectContaining({
        displayName: "Grouped Key Renamed",
        expectedRecordRevision: "rev-1",
        routes: [
          {
            protocol: "openai-chat",
            baseUrl: "https://gateway.example",
            protocolVersion: null,
            chatOutputLimitField: "max_tokens",
            requestRule,
          },
        ],
      }),
      { instanceId: "inst-1", contextId: "ctx-1" },
    );
    editWrapper.unmount();
  });

  it("renders per-protocol URL inputs for legacy compatible-api-key without routeConfig", async () => {
    const service = providers();
    const createConnection = vi.spyOn(service, "createConnection").mockResolvedValue({
      ok: true,
      value: connectionResult({
        accountId: "acc-3",
        providerId: "compatible-api-key",
        offeringId: "compatible-api-key",
        displayName: "Legacy Relay",
      }),
    });
    const wrapper = mount(ConnectionDialog, {
      props: {
        context: { instanceId: "inst-1", contextId: "ctx-1" },
        providerId: "compatible-api-key",
        offeringId: "compatible-api-key",
      },
      global: { provide: { [providerServiceKey as symbol]: service } },
    });
    expect(wrapper.findAll('input[type="url"]')).toHaveLength(3);
    await wrapper.get("#connection-name").setValue("Legacy Relay");
    await wrapper.get("#connection-key").setValue("fictional-legacy-key");
    await wrapper.get("#route-openai-chat").setValue("https://relay.example/v1");
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    expect(createConnection).toHaveBeenCalledWith(
      expect.objectContaining({
        displayName: "Legacy Relay",
        routes: [
          {
            protocol: "openai-chat",
            baseUrl: "https://relay.example/v1",
            protocolVersion: null,
          },
        ],
      }),
      { instanceId: "inst-1", contextId: "ctx-1" },
    );
    wrapper.unmount();
  });
});
