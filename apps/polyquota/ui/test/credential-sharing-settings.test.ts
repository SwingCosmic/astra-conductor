import { FetchServiceTransport } from "@astra-conductor/shared-ui/services";
import { flushPromises, mount } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";
import {
  CredentialsPage as CredentialStorageManager,
  credentialServiceKey,
  providerServiceKey,
} from "@astra-conductor/shared-ui";
import App from "../src/App.vue";
import SettingsView from "../src/pages/SettingsView.vue";
import { HttpPolyQuotaService } from "../src/services/http-polyquota-service";
import { EmptyPolyQuotaService } from "../src/services/polyquota-service";
import { polyQuotaServiceKey } from "../src/services/polyquota-service-vue";
import type { CredentialSharingStatus } from "@astra-conductor/contract/polyquota";

describe("credential sharing settings", () => {
  it("blocks migration to an incompatible broker while preserving the private return path", async () => {
    const status: CredentialSharingStatus = {
      available: true,
      installState: "incompatible",
      installedVersion: "9.9.9",
      installedApiLevel: "2",
      requiredApiLevel: "3",
      installationDirectory: null,
      localPackageDirectory: "package",
      downloadState: "not-configured",
      localPackageState: "ready",
      directorySelectionAvailable: false,
      serviceState: "UNAVAILABLE",
      migrationState: "export-ready",
      vaultDirectory: "C:/vault",
      storageVersion: "version",
      recordCount: 1,
      frozen: false,
      deliveryAcknowledged: true,
      rememberedKey: true,
      selectedBackend: "private",
      activeBackend: "private",
      snapshotAt: null,
      keyCleanupPending: false,
      sessionCleanupPending: false,
      brokerOwnership: "broker",
      lastError: null,
    };
    const service = new EmptyPolyQuotaService();
    const sharing = {
      ...service.credentials,
      getStatus: async () => ({ ok: true as const, value: { ...status } }),
    };
    const wrapper = mount(CredentialStorageManager, {
      global: { provide: { [credentialServiceKey as symbol]: sharing } },
    });
    const button = (label: string) =>
      wrapper.findAll("button").find(item => item.text().trim() === label)!;
    await flushPromises();
    expect(button("继续切换到共享存储").attributes("disabled")).toBeDefined();
    expect(button("安装").attributes("disabled")).toBeUndefined();
    Object.assign(status, {
      migrationState: "shared",
      selectedBackend: "shared",
      activeBackend: "unavailable",
      snapshotAt: "2026-12-20T00:00:00.000Z",
    });
    await button("重新检查").trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("已选共享存储 · 当前暂不可用");
    expect(button("准备返回内置存储").attributes("disabled")).toBeUndefined();
    wrapper.unmount();
  });
  it("shows the sidebar attention badge when credential wizard requires attention", async () => {
    const service = new EmptyPolyQuotaService();
    const sharing = {
      ...service.credentials,
      getStatus: async () => ({
        ok: true as const,
        value: {
          available: true,
          installState: "installed" as const,
          installedVersion: "1.0.0",
          requiredApiLevel: "3",
          installationDirectory: null,
          localPackageDirectory: "package",
          downloadState: "not-configured" as const,
          localPackageState: "ready" as const,
          directorySelectionAvailable: false,
          serviceState: "READY",
          migrationState: "export-ready" as const,
          vaultDirectory: "C:/vault",
          storageVersion: "v1",
          recordCount: 1,
          frozen: false,
          deliveryAcknowledged: false,
          rememberedKey: true,
          selectedBackend: "private" as const,
          activeBackend: "private" as const,
          snapshotAt: null,
          keyCleanupPending: false,
          sessionCleanupPending: false,
          brokerOwnership: "broker",
          lastError: null,
          wizard: {
            flow: "export" as const,
            stepCode: "deliver-key" as const,
            stepIndex: 3,
            totalSteps: 4,
            resumable: true,
            requiresAttention: true,
            canCancelOperation: false,
            summary: "导出已完成，请保存并确认迁移密钥",
          },
        },
      }),
    };
    const appWrapper = mount(App, {
      global: {
        provide: {
          [polyQuotaServiceKey as symbol]: Object.assign(service, {
            credentials: sharing,
          }),
          [providerServiceKey as symbol]: service.providers,
          [credentialServiceKey as symbol]: sharing,
        },
      },
    });
    await flushPromises();
    const credBtn = appWrapper
      .findAll("nav button")
      .find(btn => btn.text().trim() === "凭据管理");
    expect(credBtn).toBeDefined();
    expect(credBtn!.find(".nav-badge").exists()).toBe(true);
    expect(credBtn!.find(".nav-badge").attributes("title")).toBe(
      "导出已完成，请保存并确认迁移密钥",
    );
    appWrapper.unmount();
  });
  it("exposes credential management as a top-level navigation entry without duplicating it in settings", async () => {
    const service = new EmptyPolyQuotaService();
    const snapshot = await service.getSnapshot();
    if (!snapshot.ok) throw new Error("missing fixture");

    const settingsWrapper = mount(SettingsView, {
      props: { settings: snapshot.value.settings, scheduler: snapshot.value.scheduler },
      global: {
        provide: {
          [polyQuotaServiceKey as symbol]: service,
          [credentialServiceKey as symbol]: service.credentials,
        },
        stubs: { HostStatus: true },
      },
    });
    await flushPromises();
    expect(settingsWrapper.text()).not.toContain("管理凭据存储");
    settingsWrapper.unmount();

    const appWrapper = mount(App, {
      global: {
        provide: {
          [polyQuotaServiceKey as symbol]: service,
          [providerServiceKey as symbol]: service.providers,
          [credentialServiceKey as symbol]: service.credentials,
        },
      },
    });
    await flushPromises();
    const navLabels = appWrapper
      .findAll("nav button")
      .map(button => button.text().trim());
    expect(navLabels).toEqual(["用量", "供应商", "凭据管理"]);
    expect(appWrapper.find(".brand .version--inline").exists()).toBe(true);
    expect(
      appWrapper.find(".sidebar-footer .theme-quick-switch.is-compact").exists(),
    ).toBe(true);
    expect(appWrapper.find('[data-testid="sidebar-settings-btn"]').text().trim()).toBe(
      "设置",
    );

    await appWrapper
      .findAll("nav button")
      .find(button => button.text().includes("凭据管理"))!
      .trigger("click");
    await flushPromises();
    expect(appWrapper.find(".credential-storage-manager").exists()).toBe(true);
    expect(
      appWrapper.findAll("button").find(button => button.text().trim() === "返回设置"),
    ).toBeUndefined();
    appWrapper.unmount();
  });
  it("keeps cancellation from the native directory picker as a nullable result", async () => {
    const fetcher = vi.fn(
      async (_input: RequestInfo | URL) =>
        new Response(JSON.stringify({ ok: true, value: null })),
    );
    const service = new HttpPolyQuotaService(
      new FetchServiceTransport({ baseUrl: "http://localhost", fetchImpl: fetcher }),
    );
    expect(await service.credentials.selectDirectory()).toEqual({
      ok: true,
      value: null,
    });
    expect(fetcher.mock.calls[0][0]).toBe(
      "http://localhost/api/v1/credential-sharing/select-directory",
    );
  });
});
