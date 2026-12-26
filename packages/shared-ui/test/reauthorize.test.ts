import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  IProviderService,
  ProviderManagementSnapshot,
  PublicAccount,
  ServiceResult,
  StartAuthRequest,
} from "@astra-conductor/contract/common";
import {
  AuthDialog,
  ProvidersPage,
  catalogPresentations,
  providerServiceKey,
  providerUiOptionsKey,
} from "../src/index";

afterEach(() => {
  vi.useRealTimers();
  sessionStorage.clear();
});

const unavailable = <T>(): Promise<ServiceResult<T>> =>
  Promise.resolve({
    ok: false,
    error: { code: "unavailable", message: "功能不可用", retryable: false },
  });

function buildSnapshot(options: {
  account: PublicAccount;
  reauthorizeAction:
    | { state: "enabled" }
    | { state: "disabled"; reason: string }
    | { state: "hidden" };
  recordRevision?: string;
}): ProviderManagementSnapshot {
  return {
    schemaVersion: 1,
    instanceId: "inst-1",
    revision: 3,
    generatedAt: "2026-12-26T00:00:00.000Z",
    stamp: { instanceId: "inst-1", revision: 3, scope: "providers" },
    backend: { contextId: "ctx-1", selected: "private", active: "private" },
    accounts: [options.account],
    connections: [
      {
        accountId: options.account.id,
        providerId: options.account.provider,
        offeringId: options.account.offeringId,
        displayName: options.account.displayName,
        recordRevision: options.recordRevision ?? "rev-7",
        routes: null,
        actions: {
          reauthorize: options.reauthorizeAction,
          refreshCredentials: { state: "hidden" },
          setAccountEnabled: { state: "enabled" },
          deleteAccount: { state: "enabled" },
        },
      },
    ],
    providers: [
      {
        provider: "demo-provider",
        displayName: "Demo Provider",
        offerings: [
          {
            id: "demo-sub",
            provider: "demo-provider",
            displayName: "Demo Subscription",
            authMethods: [
              {
                method: "device-code",
                interaction: "device-code",
                options: [
                  {
                    key: "preserveClientId",
                    type: "boolean",
                    label: "沿用客户端身份",
                    default: false,
                  },
                ],
              },
            ],
            plans: [],
          },
        ],
      },
    ],
    actions: {
      startAuth: { state: "enabled" },
      setAccountEnabled: { state: "enabled" },
      renameAccount: { state: "enabled" },
      deleteAccount: { state: "enabled" },
      refreshCredentials: { state: "enabled" },
    },
  };
}

function makeAccount(overrides: Partial<PublicAccount> = {}): PublicAccount {
  return {
    id: "acc-1",
    provider: "demo-provider",
    offeringId: "demo-sub",
    authMethod: "device-code",
    displayName: "主力账号",
    maskedIdentifier: "12***90",
    enabled: true,
    credentialState: "available",
    tokenExpiresAt: null,
    tokenExpiryWarningAt: null,
    publicMetadata: { preserveClientId: true },
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-20T00:00:00.000Z",
    ...overrides,
  };
}

function makeService(
  snap: ProviderManagementSnapshot,
  overrides: Partial<IProviderService> = {},
): IProviderService {
  return {
    getSnapshot: vi.fn<IProviderService["getSnapshot"]>(async () => ({
      ok: true as const,
      value: snap,
    })),
    getConnection: unavailable,
    createConnection: unavailable,
    editConnection: unavailable,
    subscribe: () => () => {},
    startAuth: vi.fn<IProviderService["startAuth"]>(unavailable),
    getAuthSession: vi.fn<IProviderService["getAuthSession"]>(unavailable),
    finishAuth: vi.fn<IProviderService["finishAuth"]>(unavailable),
    cancelAuth: vi.fn<IProviderService["cancelAuth"]>(async () => ({
      ok: true as const,
      value: undefined,
    })),
    setAccountEnabled: unavailable,
    renameAccount: unavailable,
    deleteAccount: unavailable,
    refreshCredentials: unavailable,
    ...overrides,
  };
}

describe("ProvidersPage expiry boundaries & targeted reauthorize", () => {
  it("transitions across tokenExpiryWarningAt and tokenExpiresAt boundaries on timer", async () => {
    vi.useFakeTimers();
    const base = new Date("2026-12-26T10:00:00.000Z");
    vi.setSystemTime(base);

    const account = makeAccount({
      tokenExpiryWarningAt: new Date(base.getTime() + 60_000).toISOString(),
      tokenExpiresAt: new Date(base.getTime() + 120_000).toISOString(),
    });
    const service = makeService(
      buildSnapshot({ account, reauthorizeAction: { state: "enabled" } }),
    );

    const wrapper = mount(ProvidersPage, {
      global: {
        provide: {
          [providerServiceKey as symbol]: service,
          [providerUiOptionsKey as symbol]: { sessionPrefix: "test" },
        },
      },
    });
    await flushPromises();

    // Expand provider row
    await wrapper.get('.icon-button[aria-label="展开账号"]').trigger("click");
    expect(wrapper.find(".token-expiry").classes()).not.toContain("warning");
    expect(wrapper.find(".token-expiry").classes()).not.toContain("expired");

    // Advance past warning boundary
    vi.advanceTimersByTime(61_000);
    await flushPromises();
    expect(wrapper.find(".token-expiry").classes()).toContain("warning");
    expect(wrapper.find(".token-expiry").text()).toContain("临近到期");

    // Advance past expiry boundary
    vi.advanceTimersByTime(61_000);
    await flushPromises();
    expect(wrapper.find(".token-expiry").classes()).toContain("expired");
    expect(wrapper.find(".token-expiry").text()).toContain("已过期");

    wrapper.unmount();
  });

  it("shows disabled reauthorize button with reason when backend is read-only", async () => {
    const account = makeAccount();
    const service = makeService(
      buildSnapshot({
        account,
        reauthorizeAction: { state: "disabled", reason: "共享只读模式不支持修改凭据" },
      }),
    );

    const wrapper = mount(ProvidersPage, {
      global: {
        provide: {
          [providerServiceKey as symbol]: service,
          [providerUiOptionsKey as symbol]: { sessionPrefix: "test" },
        },
      },
    });
    await flushPromises();
    await wrapper.get('.icon-button[aria-label="展开账号"]').trigger("click");

    const btn = wrapper.get('[data-action="reauthorize"]');
    expect(btn.attributes("disabled")).toBeDefined();
    expect(btn.attributes("title")).toBe("共享只读模式不支持修改凭据");
    wrapper.unmount();
  });

  it("passes target { accountId, expectedRecordRevision }, preserves saved options, and handles stale-binding", async () => {
    const account = makeAccount({ publicMetadata: { preserveClientId: true } });
    const snap = buildSnapshot({
      account,
      reauthorizeAction: { state: "enabled" },
      recordRevision: "rev-42",
    });
    const receivedRequests: StartAuthRequest[] = [];
    const startAuth = vi.fn(async (req: StartAuthRequest) => {
      receivedRequests.push(req);
      return {
        ok: false as const,
        error: {
          code: "stale-binding",
          message: "账号记录修订已变化，请刷新后重试",
          retryable: true,
        },
      };
    });

    const service = makeService(snap, { startAuth });
    const presentation = catalogPresentations(snap.providers)[0]!;

    const wrapper = mount(AuthDialog, {
      props: {
        provider: presentation,
        context: { instanceId: "inst-1", contextId: "ctx-1" },
        reauthorizeTarget: { account, expectedRecordRevision: "rev-42" },
      },
      global: {
        provide: {
          [providerServiceKey as symbol]: service,
          [providerUiOptionsKey as symbol]: { sessionPrefix: "test" },
        },
      },
    });

    expect(wrapper.text()).toContain("重新授权 Demo Subscription");
    // Saved boolean option from publicMetadata is preserved as checked
    const checkbox = wrapper.get('input[type="checkbox"]').element as HTMLInputElement;
    expect(checkbox.checked).toBe(true);

    // Click primary action to start device-code reauthorize
    await wrapper.get(".primary-action").trigger("click");
    await flushPromises();

    expect(receivedRequests).toHaveLength(1);
    expect(receivedRequests[0]).toEqual({
      offeringId: "demo-sub",
      method: "device-code",
      options: { preserveClientId: true },
      target: {
        accountId: "acc-1",
        expectedRecordRevision: "rev-42",
      },
    });
    expect(wrapper.emitted("stale-binding")).toHaveLength(1);
    expect(wrapper.text()).toContain("账号记录修订已变化");

    wrapper.unmount();
  });

  it("omits untouched options without boolean metadata on reauthorize so backend inherits saved identity, and sends option when explicitly toggled", async () => {
    const account = makeAccount({ publicMetadata: { clientIdentity: "saved-cli" } });
    const snap = buildSnapshot({
      account,
      reauthorizeAction: { state: "enabled" },
      recordRevision: "rev-99",
    });
    const receivedRequests: StartAuthRequest[] = [];
    const startAuth = vi.fn<IProviderService["startAuth"]>(async req => {
      receivedRequests.push(req);
      return {
        ok: true as const,
        value: { status: "completed", account },
      };
    });

    const service = makeService(snap, { startAuth });
    const presentation = catalogPresentations(snap.providers)[0]!;

    // Untouched checkbox: options must be omitted completely
    const wrapper1 = mount(AuthDialog, {
      props: {
        provider: presentation,
        context: { instanceId: "inst-1", contextId: "ctx-1" },
        reauthorizeTarget: { account, expectedRecordRevision: "rev-99" },
      },
      global: {
        provide: {
          [providerServiceKey as symbol]: service,
          [providerUiOptionsKey as symbol]: { sessionPrefix: "test" },
        },
      },
    });
    await wrapper1.get(".primary-action").trigger("click");
    await flushPromises();
    expect(receivedRequests[0]).toEqual({
      offeringId: "demo-sub",
      method: "device-code",
      target: {
        accountId: "acc-1",
        expectedRecordRevision: "rev-99",
      },
    });
    expect("options" in receivedRequests[0]!).toBe(false);
    wrapper1.unmount();

    // Explicitly toggled checkbox: options includes toggled key
    const wrapper2 = mount(AuthDialog, {
      props: {
        provider: presentation,
        context: { instanceId: "inst-1", contextId: "ctx-1" },
        reauthorizeTarget: { account, expectedRecordRevision: "rev-99" },
      },
      global: {
        provide: {
          [providerServiceKey as symbol]: service,
          [providerUiOptionsKey as symbol]: { sessionPrefix: "test" },
        },
      },
    });
    await wrapper2.get('input[type="checkbox"]').setValue(true);
    await wrapper2.get(".primary-action").trigger("click");
    await flushPromises();
    expect(receivedRequests[1]).toEqual({
      offeringId: "demo-sub",
      method: "device-code",
      options: { preserveClientId: true },
      target: {
        accountId: "acc-1",
        expectedRecordRevision: "rev-99",
      },
    });
    wrapper2.unmount();
  });
});
