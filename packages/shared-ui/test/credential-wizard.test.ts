import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { h } from "vue";
import { flushPromises, mount } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";
import type {
  CredentialManagementStatus,
  ICredentialManagementService,
  ServiceResult,
} from "@astra-conductor/contract/common";
import {
  AppShell,
  CredentialsPage,
  StartupGate,
  THEME_PRESETS,
  credentialServiceKey,
} from "../src/index";

const credentialsDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../src/credentials",
);

const unavailable = <T>(): Promise<ServiceResult<T>> =>
  Promise.resolve({
    ok: false,
    error: { code: "unavailable", message: "功能不可用", retryable: false },
  });

const baseStatus: CredentialManagementStatus = {
  available: true,
  installState: "installed",
  installedVersion: "0.3.2",
  installedApiLevel: "3.1",
  requiredApiLevel: "3",
  installationDirectory: "C:/ProgramData/AstraCredentialBroker",
  localPackageDirectory: "C:/offline-package",
  localPackageState: "ready",
  downloadState: "available",
  downloadVersion: "0.3.2",
  directorySelectionAvailable: true,
  serviceState: "READY",
  migrationState: "private",
  vaultDirectory: null,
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
  role: "both",
  privateAvailable: true,
  wizard: null,
  capabilities: {
    exportCredentials: { state: "enabled" },
    verifyImport: { state: "enabled" },
    confirmImport: { state: "enabled" },
    enableShared: { state: "enabled" },
    returnToPrivate: { state: "enabled" },
    retry: { state: "enabled" },
  },
};

function makeService(
  initial: CredentialManagementStatus = baseStatus,
): ICredentialManagementService {
  return {
    getStatus: async () => ({ ok: true, value: initial }),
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

const BANNED_UI_TERMS = [
  "水位",
  "接线",
  "写屏障",
  "代次钥槽",
  "A → B1",
  "export-target-conflict",
  "keyCleanupPending",
  "sessionCleanupPending",
  "reconcile-switch",
  "FormDialog",
  "window.confirm",
  "component.json",
  "SQLite",
];

function assertPlainCopy(text: string): void {
  for (const term of BANNED_UI_TERMS) {
    expect(text, `UI text should not expose "${term}"`).not.toContain(term);
  }
  expect(text).not.toMatch(/\b(B1|B2|B3|TTL|RUNNING|READY)\b/);
}

function mountPage(service: ICredentialManagementService) {
  return mount(CredentialsPage, {
    attachTo: document.body,
    global: { provide: { [credentialServiceKey as symbol]: service } },
  });
}

describe("credential management wizard & multi-theme compliance", () => {
  it("contains zero window.confirm calls and zero hardcoded color literals in credentials/", () => {
    const files = readdirSync(credentialsDir).filter(
      name => name.endsWith(".vue") || name.endsWith(".ts"),
    );
    expect(files.length).toBeGreaterThanOrEqual(8);
    for (const file of files) {
      const content = readFileSync(path.join(credentialsDir, file), "utf8");
      expect(content, `${file} must not call window.confirm`).not.toContain(
        "window.confirm",
      );
      const styleMatch = /<style[^>]*>([\s\S]*?)<\/style>/gi;
      let match: RegExpExecArray | null;
      while ((match = styleMatch.exec(content)) !== null) {
        const css = match[1]!;
        expect(css, `${file} must not hardcode hex colors`).not.toMatch(
          /#[0-9a-fA-F]{3,8}\b/,
        );
        expect(css, `${file} must not hardcode rgb/rgba/hsl colors`).not.toMatch(
          /\b(?:rgba?|hsla?)\s*\(/i,
        );
      }
    }
  });

  it("isolates checkRelease and releaseAuth loading without locking migration entries or refresh", async () => {
    let resolveCheck!: () => void;
    let resolveAuth!: () => void;
    const service = makeService({
      ...baseStatus,
      releaseAuth: {
        enabled: false,
        accountId: "gh-1",
        accounts: [
          {
            id: "gh-1",
            displayName: "octocat",
            maskedIdentifier: "oc***at",
            authMethod: "device-code",
            authMethodLabel: "设备码",
            publicMetadata: {},
          },
        ],
      },
    });
    service.checkRelease = () =>
      new Promise(resolve => {
        resolveCheck = () => resolve({ ok: true, value: undefined });
      });
    service.setReleaseAuth = () =>
      new Promise(resolve => {
        resolveAuth = () => resolve({ ok: true, value: undefined });
      });
    const wrapper = mountPage(service);
    await flushPromises();

    const btn = (label: string) =>
      wrapper.findAll("button").find(item => item.text().trim() === label)!;

    await btn("检查更新").trigger("click");
    await flushPromises();
    expect(btn("重新检查").attributes("disabled")).toBeUndefined();
    expect(btn("导出凭据").attributes("disabled")).toBeUndefined();
    expect(btn("导入凭据").attributes("disabled")).toBeUndefined();

    await wrapper.get('input[data-action="release-auth-reuse"]').setValue(true);
    await flushPromises();
    expect(btn("重新检查").attributes("disabled")).toBeUndefined();
    expect(btn("导出凭据").attributes("disabled")).toBeUndefined();

    resolveCheck();
    resolveAuth();
    await flushPromises();
    assertPlainCopy(wrapper.text());
    wrapper.unmount();
  });

  it("opens an in-app confirmation dialog for uninstall without calling window.confirm", async () => {
    const confirmSpy = vi.spyOn(window, "confirm");
    const service = makeService();
    const uninstall = vi
      .spyOn(service, "uninstall")
      .mockResolvedValue({ ok: true, value: undefined });
    const wrapper = mountPage(service);
    await flushPromises();

    await wrapper
      .findAll("button")
      .find(item => item.text().trim() === "卸载")!
      .trigger("click");
    await flushPromises();
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(wrapper.find("dialog").exists()).toBe(true);
    await wrapper
      .findAll("dialog button")
      .find(item => item.text().trim() === "确认卸载")!
      .trigger("click");
    await flushPromises();
    expect(uninstall).toHaveBeenCalledOnce();
    confirmSpy.mockRestore();
    wrapper.unmount();
  });

  it("displays API version info, inline open-directory actions, uniform status pills, and state-driven component buttons", async () => {
    const openDirectory = vi.fn().mockResolvedValue({ ok: true, value: undefined });
    const installRelease = vi.fn().mockResolvedValue({ ok: true, value: undefined });
    const installLocal = vi.fn().mockResolvedValue({ ok: true, value: undefined });
    const service = makeService({
      ...baseStatus,
      installState: "installed",
      installedVersion: "0.3.2",
      installedApiLevel: "3.1",
      requiredApiLevel: "3",
      downloadState: "cached",
      downloadVersion: "0.3.2",
      cachedVersion: "0.3.2",
      localPackageState: "ready",
    });
    service.openDirectory = openDirectory;
    service.installRelease = installRelease;
    service.install = installLocal;

    const wrapper = mountPage(service);
    await flushPromises();

    // API version info is visible in 组件安装状态
    const card = wrapper.get(".component-card");
    expect(card.text()).toContain("API 3.1");
    expect(card.text()).toContain("所需 API 3");
    // All 4 rows + header use uniform .status-pill
    expect(card.findAll(".component-row .status-pill").length).toBe(4);

    // No newer update (0.3.2 === 0.3.2) -> 下载并安装 is disabled
    const downloadBtn = card.get('button[data-action="download-install-release"]');
    expect(downloadBtn.attributes("disabled")).toBeDefined();

    // Local cache present -> merged 安装 button is enabled and invokes cached release install
    const offlineInstallBtn = card.get('button[data-action="install-offline"]');
    expect(offlineInstallBtn.text().trim()).toBe("安装");
    expect(offlineInstallBtn.attributes("disabled")).toBeUndefined();
    await offlineInstallBtn.trigger("click");
    await flushPromises();
    expect(installRelease).toHaveBeenCalledWith(true);

    // Inline open-directory buttons work for both paths
    await card.get('button[data-action="open-local-package-dir"]').trigger("click");
    await card.get('button[data-action="open-installation-dir"]').trigger("click");
    expect(openDirectory).toHaveBeenNthCalledWith(1, "local-package");
    expect(openDirectory).toHaveBeenNthCalledWith(2, "installation");
    wrapper.unmount();

    // When not installed and no local cache: 下载并安装 enabled, 安装 disabled, 卸载 disabled
    const uninstalledService = makeService({
      ...baseStatus,
      installState: "not-installed",
      installedVersion: null,
      installedApiLevel: null,
      installationDirectory: null,
      downloadState: "available",
      downloadVersion: "0.3.3",
      cachedVersion: undefined,
      localPackageState: "missing",
    });
    const wrapper2 = mountPage(uninstalledService);
    await flushPromises();
    const card2 = wrapper2.get(".component-card");
    expect(
      card2.get('button[data-action="download-install-release"]').attributes("disabled"),
    ).toBeUndefined();
    expect(
      card2.get('button[data-action="install-offline"]').attributes("disabled"),
    ).toBeDefined();
    expect(
      card2.get('button[data-action="uninstall-component"]').attributes("disabled"),
    ).toBeDefined();
    expect(
      card2.get('button[data-action="open-installation-dir"]').attributes("disabled"),
    ).toBeDefined();
    wrapper2.unmount();

    // When installed 0.3.2 and newer downloadVersion 0.3.3 exists -> 下载并安装 enabled
    const updateService = makeService({
      ...baseStatus,
      installState: "installed",
      installedVersion: "0.3.2",
      downloadState: "available",
      downloadVersion: "0.3.3",
      cachedVersion: undefined,
      localPackageState: "missing",
    });
    const wrapper3 = mountPage(updateService);
    await flushPromises();
    expect(
      wrapper3
        .get('button[data-action="download-install-release"]')
        .attributes("disabled"),
    ).toBeUndefined();
    wrapper3.unmount();
  });

  it("walks export wizard through delivery confirmation, leave dialog, review and reconcile", async () => {
    let current: CredentialManagementStatus = { ...baseStatus };
    const service = makeService(current);
    service.getStatus = async () => ({ ok: true, value: current });
    service.exportCredentials = async () => {
      current = {
        ...current,
        migrationState: "export-ready",
        vaultDirectory: "D:\\Shared\\Vault",
        storageVersion: "v1",
        recordCount: 2,
        rememberedKey: true,
        deliveryAcknowledged: false,
        wizard: {
          flow: "export",
          stepCode: "deliver-key",
          stepIndex: 3,
          totalSteps: 4,
          resumable: true,
          requiresAttention: true,
          canCancelOperation: false,
          summary: "导出已完成，请保存并确认迁移密钥",
        },
      };
      return { ok: true, value: { migrationKey: "fake-key-123", storageVersion: "v1" } };
    };
    service.acknowledgeDelivery = async () => {
      current = {
        ...current,
        deliveryAcknowledged: true,
        migrationReview: {
          id: "rev-confirm",
          accounts: [
            {
              id: "a1",
              provider: "openai",
              maskedIdentifier: "sk-***ab",
              canRefresh: false,
              revision: "rev-3",
            },
          ],
        },
        wizard: {
          flow: "export",
          stepCode: "review-migrate",
          stepIndex: 4,
          totalSteps: 4,
          resumable: true,
          requiresAttention: true,
          canCancelOperation: false,
          summary: "导出已完成，等待切换到共享存储",
        },
      };
      return { ok: true, value: undefined };
    };
    const enableShared = vi
      .spyOn(service, "enableShared")
      .mockImplementation(async () => {
        current = {
          ...current,
          migrationState: "shared",
          selectedBackend: "shared",
          activeBackend: "shared",
          migrationReview: null,
          wizard: null,
        };
        return { ok: true, value: undefined };
      });

    const confirmSpy = vi.spyOn(window, "confirm");
    const wrapper = mountPage(service);
    await flushPromises();
    await wrapper
      .findAll("button")
      .find(item => item.text().trim() === "导出凭据")!
      .trigger("click");
    await flushPromises();
    await wrapper
      .get('#cred-desktop-directory[data-form-mode="export"]')
      .setValue("D:\\Shared\\Vault");
    await wrapper
      .findAll("button")
      .find(item => item.text().trim() === "开始导出 →")!
      .trigger("click");
    await flushPromises();
    expect((wrapper.get("#cred-delivery-key").element as HTMLTextAreaElement).value).toBe(
      "fake-key-123",
    );
    assertPlainCopy(wrapper.text());

    // Leave while unacknowledged -> opens FormDialog instead of window.confirm
    await wrapper
      .findAll("button")
      .find(item => item.text().trim() === "← 暂离返回概览")!
      .trigger("click");
    await flushPromises();
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(wrapper.find("dialog").exists()).toBe(true);
    await wrapper
      .findAll("dialog button")
      .find(item => item.text().trim() === "留在当前步骤")!
      .trigger("click");
    await flushPromises();

    await wrapper
      .findAll("button")
      .find(item => item.text().trim() === "我已安全保存，进入下一步 →")!
      .trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("以下账号在导出后发生了更新");
    await wrapper
      .findAll("button")
      .find(item => item.text().trim() === "使用共享库最新内容并切换")!
      .trigger("click");
    await flushPromises();
    expect(enableShared).toHaveBeenCalledWith("rev-confirm");
    expect(wrapper.text()).toContain("已成功切换到共享存储");
    assertPlainCopy(wrapper.text());
    confirmSpy.mockRestore();
    wrapper.unmount();
  });

  it("returns to import Step 2 preserving directory on wrong key and expired preview", async () => {
    const service = makeService();
    vi.spyOn(service, "verifyImport")
      .mockResolvedValueOnce({
        ok: false,
        error: {
          code: "invalid-migration-key",
          message: "迁移密钥无效（invalid-migration-key）",
          retryable: true,
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        value: {
          previewId: "p-expired",
          storageVersion: "v1",
          recordCount: 1,
          accounts: [
            {
              id: "acc-1",
              provider: "deepseek",
              maskedIdentifier: "sk-***99",
              canRefresh: false,
              revision: "2",
            },
          ],
          conflicts: [
            {
              id: "acc-1",
              provider: "deepseek",
              maskedIdentifier: "sk-***99",
              canRefresh: false,
              revision: "1",
            },
          ],
        },
      });
    vi.spyOn(service, "confirmImport").mockResolvedValue({
      ok: false,
      error: {
        code: "import-preview-expired",
        message: "导入验证已过期（import-preview-expired）",
        retryable: true,
      },
    });

    const wrapper = mountPage(service);
    await flushPromises();
    await wrapper
      .findAll("button")
      .find(item => item.text().trim() === "导入凭据")!
      .trigger("click");
    await wrapper
      .get('#cred-desktop-directory[data-form-mode="import"]')
      .setValue("D:\\Vault");
    await wrapper
      .findAll("button")
      .find(item => item.text().trim() === "下一步：验证迁移密钥 →")!
      .trigger("click");
    await flushPromises();
    await wrapper.get("#cred-import-key").setValue("bad-key");
    await wrapper
      .findAll("button")
      .find(item => item.text().trim() === "验证迁移密钥 →")!
      .trigger("click");
    await flushPromises();
    expect((wrapper.get("#cred-import-key").element as HTMLInputElement).value).toBe("");
    expect(wrapper.text()).toContain("D:\\Vault");
    expect(wrapper.text()).not.toContain("invalid-migration-key");

    await wrapper.get("#cred-import-key").setValue("good-key");
    await wrapper
      .findAll("button")
      .find(item => item.text().trim() === "重试验证")!
      .trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("本机已有相同账号");
    assertPlainCopy(wrapper.text());

    await wrapper
      .findAll("button")
      .find(item => item.text().trim() === "确认导入并保存本机密钥 →")!
      .trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-section="import-preview"]').exists()).toBe(false);
    expect(wrapper.text()).toContain("D:\\Vault");
    expect(wrapper.text()).toContain("过期");
    expect(wrapper.text()).not.toContain("import-preview-expired");
    wrapper.unmount();
  });

  it("shows return-private cleanup pending state and allows retrying cleanup", async () => {
    let current: CredentialManagementStatus = {
      ...baseStatus,
      migrationState: "private-ready",
      selectedBackend: "shared",
      activeBackend: "shared",
      storageVersion: "v1",
      rememberedKey: true,
      snapshotAt: "2026-12-20T08:00:00.000Z",
      recordCount: 2,
      wizard: {
        flow: "return-private",
        stepCode: "switch-private",
        stepIndex: 3,
        totalSteps: 3,
        resumable: true,
        requiresAttention: true,
        canCancelOperation: false,
        summary: "内置快照已校验，等待切换到内置存储",
      },
    };
    const service = makeService(current);
    service.getStatus = async () => ({ ok: true, value: current });
    vi.spyOn(service, "switchToPrivate").mockImplementation(async () => {
      current = {
        ...current,
        migrationState: "private",
        selectedBackend: "private",
        activeBackend: "private",
        storageVersion: null,
        keyCleanupPending: true,
        wizard: {
          flow: "return-private",
          stepCode: "cleanup-old-key",
          stepIndex: 3,
          totalSteps: 3,
          resumable: true,
          requiresAttention: true,
          canCancelOperation: false,
          summary: "已切回内置存储，旧共享密钥待清理",
        },
      };
      return { ok: true, value: undefined };
    });
    const retry = vi.spyOn(service, "retry").mockImplementation(async () => {
      current = { ...current, keyCleanupPending: false, wizard: null };
      return { ok: true, value: undefined };
    });

    const wrapper = mountPage(service);
    await flushPromises();
    expect(wrapper.find('[data-section="resume-banner"]').exists()).toBe(true);
    await wrapper
      .findAll("button")
      .find(item => item.text().trim() === "继续切回内置 →")!
      .trigger("click");
    await flushPromises();
    await wrapper
      .findAll("button")
      .find(item => item.text().trim() === "切换到本机内置存储")!
      .trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("已切回本机内置存储，当前可正常使用");
    expect(wrapper.text()).toContain("本机保存的旧共享密钥尚未完全移除");
    assertPlainCopy(wrapper.text());
    await wrapper
      .findAll("button")
      .find(item => item.text().trim() === "重试清理旧密钥")!
      .trigger("click");
    await flushPromises();
    expect(retry).toHaveBeenCalledOnce();
    expect(wrapper.text()).not.toContain("尚未完全移除");
    wrapper.unmount();
  });

  it("renders reconnect-only banner when unavailable with rememberedKey", async () => {
    const service = makeService({
      ...baseStatus,
      migrationState: "shared",
      selectedBackend: "shared",
      activeBackend: "unavailable",
      rememberedKey: true,
      wizard: {
        flow: null,
        stepCode: null,
        stepIndex: 0,
        totalSteps: 0,
        resumable: false,
        requiresAttention: true,
        canCancelOperation: false,
        summary: "共享存储当前不可用，可重试连接",
      },
    });
    const retry = vi
      .spyOn(service, "retry")
      .mockResolvedValue({ ok: true, value: undefined });
    const wrapper = mountPage(service);
    await flushPromises();
    const banner = wrapper.get('[data-section="resume-banner"]');
    await banner.get("button").trigger("click");
    await flushPromises();
    expect(retry).toHaveBeenCalledOnce();
    assertPlainCopy(wrapper.text());
    wrapper.unmount();
  });

  it("supports StartupGate recovery slot and AppShell attention badge", async () => {
    const startupService = {
      getStatus: vi.fn(async () => ({
        ok: true as const,
        value: {
          phase: "blocked" as const,
          targetBusinessVersion: 2,
          targetCredentialVersion: 2,
          total: 1,
          completed: 0,
          percent: 0,
          currentLabel: "阻塞",
          error: {
            code: "broker-unavailable",
            message: "共享暂不可用",
            retryable: true,
            canSwitchToPrivate: true,
          },
        },
      })),
      retry: vi.fn(),
      subscribe: vi.fn(() => () => {}),
    };
    const credService = makeService({
      ...baseStatus,
      migrationState: "private-ready",
      selectedBackend: "shared",
      activeBackend: "shared",
      rememberedKey: true,
      snapshotAt: "2026-12-20T08:00:00.000Z",
    });
    vi.spyOn(credService, "switchToPrivate").mockResolvedValue({
      ok: true,
      value: undefined,
    });
    const gate = mount(StartupGate, {
      props: { brand: { name: "GraphAgent" }, service: startupService },
      global: { provide: { [credentialServiceKey as symbol]: credService } },
      slots: {
        default: "<main>OK</main>",
        recovery: ({ refresh }) =>
          h(CredentialsPage, {
            onRecovered: () => {
              void refresh();
            },
          }),
      },
    });
    await flushPromises();
    expect(gate.find(".startup-upgrade-overlay").exists()).toBe(true);

    const shell = mount(AppShell, {
      props: {
        brand: { name: "PolyQuota", icon: "icon.svg", product: "polyquota" },
        activeId: "usage",
        navigation: [
          { id: "usage", label: "用量", icon: "usage" },
          {
            id: "credentials",
            label: "凭据管理",
            icon: "credentials",
            badge: "attention",
            badgeTitle: "导出尚未完成",
          },
        ],
      },
    });
    const badge = shell.get(".nav-badge");
    expect(badge.attributes("title")).toBe("导出尚未完成");
    expect(shell.findAll("nav button")[1]!.text().trim()).toBe("凭据管理");
    shell.unmount();
    gate.unmount();
  });

  it("mounts cleanly across all 12 enabled themes and both products", async () => {
    expect(THEME_PRESETS).toHaveLength(12);
    const service = makeService({
      ...baseStatus,
      migrationState: "export-ready",
      vaultDirectory: "D:\\Shared\\Vault",
      recordCount: 3,
      rememberedKey: true,
      wizard: {
        flow: "export",
        stepCode: "deliver-key",
        stepIndex: 3,
        totalSteps: 4,
        resumable: true,
        requiresAttention: true,
        canCancelOperation: false,
        summary: "导出已完成，请保存并确认迁移密钥",
      },
    });
    for (const product of ["polyquota", "graph-agent"] as const) {
      for (const preset of THEME_PRESETS) {
        document.documentElement.setAttribute("data-product", product);
        document.documentElement.setAttribute("data-color-scheme", preset.scheme);
        document.documentElement.setAttribute("data-theme", preset.id);
        const wrapper = mountPage(service);
        await flushPromises();
        expect(wrapper.find('[data-section="resume-banner"]').exists()).toBe(true);
        assertPlainCopy(wrapper.text());
        wrapper.unmount();
      }
    }
    document.documentElement.removeAttribute("data-product");
    document.documentElement.removeAttribute("data-color-scheme");
    document.documentElement.removeAttribute("data-theme");
  });
});
