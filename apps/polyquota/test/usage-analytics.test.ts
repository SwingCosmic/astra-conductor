import { describe, expect, it, vi } from "vitest";
import type {
  AnalyticsData,
  AnalyticsTimeAxis,
  Choice,
  Unit,
} from "@astra-conductor/contract/common";
import {
  POLYQUOTA_SCHEMA_VERSION,
  type PolyQuotaChangedEvent,
  type UsageAnalyticsResult,
} from "@astra-conductor/contract/polyquota";
import {
  AppError,
  AuthCoordinator,
  CommonProviderApplicationService,
  CredentialVault,
  MemoryStorage,
  ProviderRegistry,
  RefreshCoordinator,
  providerCatalog,
  type Account,
  type AnalyticsDefinition,
  type CredentialCipherPort,
  type CredentialEnvelope,
  type ProviderContribution,
  type ResolvedAnalyticsQuery,
  type UsageSnapshot,
} from "@astra-conductor/core/internal";
import { createHonoApp } from "../src/server/http/create-hono-app.js";
import { PollingService } from "../src/server/polling-service.js";
import { PolyQuotaApplicationService } from "../src/server/polyquota-application-service.js";
import { RefreshScheduler } from "../src/server/refresh-scheduler.js";
import type { PolyQuotaRuntime } from "../src/server/runtime/start-runtime.js";

const tokensUnit: Unit = {
  id: "tokens",
  kind: "tokens",
  label: "Tokens",
  fractionDigits: 0,
};

const dayAxis: AnalyticsTimeAxis = {
  id: "primary",
  grain: "day",
  startMs: 1_766_620_800_000,
  endMs: 1_766_793_600_000,
  buckets: [
    {
      startMs: 1_766_620_800_000,
      endMs: 1_766_707_200_000,
      state: "closed",
    },
    {
      startMs: 1_766_707_200_000,
      endMs: 1_766_793_600_000,
      state: "partial",
    },
  ],
};

const sampleData: AnalyticsData = {
  axes: [dayAxis],
  sections: [
    {
      id: "qwen-usage",
      layout: "tabs",
      panels: [
        {
          id: "tokens",
          label: "模型用量",
          kind: "time-breakdown",
          axisId: "primary",
          unit: tokensUnit,
          defaultChart: "bar",
          series: [
            { id: "uncached-input", label: "未缓存输入", values: [120, 80] },
            { id: "cached-input", label: "缓存输入", values: [30, 20] },
            { id: "output", label: "输出", values: [50, 40] },
          ],
        },
      ],
    },
  ],
};

function makeFakeCipher(): CredentialCipherPort {
  return {
    isAvailable: async () => true,
    encrypt: async plaintext => new TextEncoder().encode(plaintext),
    decrypt: async ciphertext => ({
      plaintext: new TextDecoder().decode(ciphertext),
      shouldReEncrypt: false,
    }),
  };
}

function makeUsageSnapshot(accountId: string, fetchedAt: string): UsageSnapshot {
  return {
    accountId,
    plan: "personal",
    overallRemainingPercentage: 90,
    groups: [],
    extras: [],
    resetCredits: null,
    extraCredits: null,
    fetchedAt,
  };
}

function makeQwenAccount(overrides?: Partial<Account>): Account {
  return {
    id: "qwen-1",
    provider: "alibaba",
    offeringId: "aliyun-token-plan-subscription",
    authMethod: "device-code",
    stableIdentity: "aliyun-uid-1",
    displayName: "Qwen Personal",
    maskedIdentifier: "138****0001",
    publicMetadata: { clientIdentity: "cli" },
    enabled: true,
    credentialState: "available",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeQwenEnvelope(
  account: Account,
  expiresAt: string | null = "2026-12-27T12:00:00.000Z",
): CredentialEnvelope {
  return {
    version: 1,
    accountId: account.id,
    provider: account.provider,
    authMethod: account.authMethod,
    expiresAt,
    secrets: { accessToken: "top-secret-qwen-token-12345" },
  };
}

function makeCodexAccount(overrides?: Partial<Account>): Account {
  return {
    id: "codex-1",
    provider: "openai",
    offeringId: "codex",
    authMethod: "cli-import",
    stableIdentity: "codex-uid-1",
    displayName: "Codex Account",
    maskedIdentifier: "co***@example.test",
    publicMetadata: {},
    enabled: true,
    credentialState: "available",
    createdAt: "2026-12-02T00:00:00.000Z",
    updatedAt: "2026-12-02T00:00:00.000Z",
    ...overrides,
  };
}

function makeKeyAccount(): Account {
  return {
    id: "aliyun-key-1",
    provider: "alibaba",
    offeringId: "aliyun-api-key",
    authMethod: "api-key",
    stableIdentity: "aliyun-key-1",
    displayName: "Aliyun Key",
    maskedIdentifier: "sk-****key",
    publicMetadata: {},
    enabled: true,
    credentialState: "available",
    createdAt: "2026-12-03T00:00:00.000Z",
    updatedAt: "2026-12-03T00:00:00.000Z",
  };
}

interface HarnessOptions {
  now?: Date;
  dynamicModels?: () => Promise<Choice[]>;
  queryImpl?: (
    account: Account,
    cred: CredentialEnvelope,
    query: ResolvedAnalyticsQuery,
    signal: AbortSignal,
  ) => Promise<AnalyticsData>;
  refreshCredentialsImpl?: (
    account: Account,
    envelope: CredentialEnvelope,
    options: { force: boolean },
  ) => Promise<{ envelope: CredentialEnvelope; changed: boolean }>;
  visibleIds?: () => ReadonlySet<string> | null;
  contextId?: () => string;
}

function createHarness(options: HarnessOptions = {}) {
  const storage = new MemoryStorage();
  const cipher = makeFakeCipher();
  const vault = new CredentialVault(storage, cipher);
  const nowDate = options.now ?? new Date("2026-12-26T10:00:00.000Z");

  const fetchUsageSpy = vi.fn(
    async (account: Account): Promise<UsageSnapshot> =>
      makeUsageSnapshot(account.id, nowDate.toISOString()),
  );

  const querySpy = vi.fn(
    options.queryImpl ??
      (async (
        _account: Account,
        _cred: CredentialEnvelope,
        _query: ResolvedAnalyticsQuery,
        _signal: AbortSignal,
      ) => sampleData),
  );

  const dynamicModels =
    options.dynamicModels ??
    (async (): Promise<Choice[]> => [
      { id: "qwen3-coder-plus", label: "Qwen3 Coder Plus" },
      { id: "qwen3.5-plus", label: "Qwen3.5 Plus" },
    ]);

  const definition: AnalyticsDefinition = {
    version: "qwen-v1",
    timeZone: "Asia/Shanghai",
    defaultWindowId: "last-7-days",
    windows: [
      {
        id: "last-7-days",
        label: "近 7 天 · 按天",
        grain: "day",
        dimensionIds: ["model"],
      },
      {
        id: "today-hourly",
        label: "今天 · 按小时",
        grain: "hour",
        dimensionIds: [],
      },
    ],
    resolveRange: windowId =>
      windowId === "last-7-days"
        ? { startMs: dayAxis.startMs, endMs: dayAxis.endMs }
        : { startMs: dayAxis.startMs, endMs: dayAxis.startMs + 86_400_000 },
    dimensions: [
      {
        id: "model",
        label: "模型",
        allowAll: true,
        options: (_ctx, signal) => {
          if (signal.aborted) return Promise.reject(new Error("aborted"));
          return dynamicModels();
        },
      },
    ],
  };

  const alibabaDescriptor = providerCatalog.find(d => d.provider === "alibaba")!;
  const openaiDescriptor = providerCatalog.find(d => d.provider === "openai")!;

  const contributions: ProviderContribution[] = [
    {
      descriptor: { ...alibabaDescriptor, capabilities: ["account", "usage"] },
      account: {
        providerId: "alibaba",
        supportedMethods: ["device-code"],
        expiryWarningLeadMs: 14_400_000, // 4 hours
        supportsTargetedReauthorize: true,
        startAuth: async () => {
          throw new Error("not used");
        },
        ...(options.refreshCredentialsImpl
          ? { refreshCredentials: options.refreshCredentialsImpl }
          : {}),
      },
      usage: {
        providerId: "alibaba",
        fetchUsage: fetchUsageSpy,
        analytics: {
          describe: (account, snapshot) =>
            account.offeringId === "aliyun-token-plan-subscription" && snapshot?.plan
              ? definition
              : null,
          query: querySpy,
        },
      },
    },
    {
      descriptor: { ...openaiDescriptor, capabilities: ["account", "usage"] },
      account: {
        providerId: "openai",
        supportedMethods: ["cli-import", "browser-oauth", "device-code"],
        startAuth: async () => {
          throw new Error("not used");
        },
      },
      usage: {
        providerId: "openai",
        fetchUsage: fetchUsageSpy,
      },
    },
  ];

  const registry = new ProviderRegistry(contributions);
  const refresh = new RefreshCoordinator(storage, vault, registry, {
    now: () => nowDate,
  });
  const polling = new PollingService(
    storage,
    refresh,
    { deliver: async () => false },
    () => nowDate,
  );
  const auth = new AuthCoordinator(registry, undefined, {
    authorization: { present: async () => "awaiting-user" as const },
    now: () => nowDate,
  });
  const events: PolyQuotaChangedEvent[] = [];
  const contextIdFn = options.contextId ?? (() => "private:ctx-1");
  const application = new PolyQuotaApplicationService(storage, vault, polling, auth, {
    registry,
    refresh,
    publishChanged: event => events.push(event),
    detectProxyStatus: async () => ({ proxyMode: "direct", proxyAddress: null }),
    backendContextId: contextIdFn,
    visibleAccountIds: options.visibleIds,
    now: () => nowDate,
    instanceId: "inst-test-1",
  });
  const scheduler = new RefreshScheduler(
    source => application.executeRefreshBatch(source),
    () => application.schedulerChanged(),
  );
  application.attachScheduler(scheduler);

  const providers = new CommonProviderApplicationService({
    storage,
    credentials: vault,
    auth,
    registry,
    refresh,
    instanceId: application.instanceId,
    backend: () => ({
      contextId: contextIdFn(),
      selected: "private",
      active: "private",
    }),
    now: () => nowDate,
  });

  const runtime = {
    state: "ready" as const,
    application,
    providers,
    appearance: {
      getPreference: () => ({
        mode: "system" as const,
        lightTheme: "default-light",
        darkTheme: "default-dark",
      }),
      savePreference: (p: unknown) => p,
    },
    credentialSharing: {
      getStatus: async () => ({}),
      currentOperationId: () => null,
    },
    host: {
      capabilities: { desktop: false, notifications: false, credentials: true },
      showWindow: () => undefined,
    },
    browserNotifications: { acknowledge: () => undefined },
    track: async <T>(op: () => T | Promise<T>) => op(),
  } as unknown as PolyQuotaRuntime;

  const app = createHonoApp(runtime);
  return {
    storage,
    vault,
    refresh,
    polling,
    auth,
    application,
    providers,
    app,
    querySpy,
    fetchUsageSpy,
    events,
  };
}

describe("Phase 4: PolyQuota server analytics projection and HTTP route", () => {
  it("projects schemaVersion 8, analyticsByAccountId, and expiry warnings without outbound requests or bulk decryption", async () => {
    const h = createHarness({ now: new Date("2026-12-27T09:00:00.000Z") });
    const qwen = makeQwenAccount();
    const qwenNoSnapshot = makeQwenAccount({
      id: "qwen-no-snap",
      stableIdentity: "aliyun-uid-2",
    });
    const qwenDisabled = makeQwenAccount({
      id: "qwen-disabled",
      stableIdentity: "aliyun-uid-3",
      enabled: false,
    });
    const qwenExpired = makeQwenAccount({
      id: "qwen-expired",
      stableIdentity: "aliyun-uid-4",
    });
    const codex = makeCodexAccount();
    const apiKey = makeKeyAccount();

    await h.vault.saveAccount(qwen, makeQwenEnvelope(qwen, "2026-12-27T12:00:00.000Z"));
    await h.vault.saveAccount(
      qwenNoSnapshot,
      makeQwenEnvelope(qwenNoSnapshot, "2026-12-27T12:00:00.000Z"),
    );
    await h.vault.saveAccount(
      qwenDisabled,
      makeQwenEnvelope(qwenDisabled, "2026-12-27T12:00:00.000Z"),
    );
    await h.vault.saveAccount(
      qwenExpired,
      makeQwenEnvelope(qwenExpired, "2026-12-27T08:00:00.000Z"),
    );
    h.storage.accounts.save(codex);
    h.storage.accounts.save(apiKey);

    for (const id of [qwen.id, qwenDisabled.id, qwenExpired.id]) {
      h.storage.snapshots.save(makeUsageSnapshot(id, "2026-12-27T08:30:00.000Z"));
    }

    const loadSpy = vi.spyOn(h.vault, "load");
    const snap = await h.application.getSnapshot();

    expect(snap.schemaVersion).toBe(8);
    expect(POLYQUOTA_SCHEMA_VERSION).toBe(8);
    expect(loadSpy).not.toHaveBeenCalled();
    expect(h.querySpy).not.toHaveBeenCalled();

    // Non-analytics (Codex), API Key, and describe()===null accounts omitted
    expect(snap.analyticsByAccountId[codex.id]).toBeUndefined();
    expect(snap.analyticsByAccountId[apiKey.id]).toBeUndefined();
    expect(snap.analyticsByAccountId[qwenNoSnapshot.id]).toBeUndefined();

    // Enabled account with snapshot gets secret-free binding and enabled availability
    const qwenEntry = snap.analyticsByAccountId[qwen.id];
    expect(qwenEntry?.availability).toEqual({ state: "enabled" });
    expect(qwenEntry?.binding).toMatch(/^ua1:[A-Za-z0-9_-]{32}$/);
    expect(qwenEntry?.binding).not.toContain("top-secret");

    // Disabled & expired accounts get disabled availability with reason
    expect(snap.analyticsByAccountId[qwenDisabled.id]?.availability.state).toBe(
      "disabled",
    );
    const expiredEntry = snap.analyticsByAccountId[qwenExpired.id];
    expect(expiredEntry?.availability.state).toBe("disabled");

    // tokenExpiresAt and tokenExpiryWarningAt aligned with Core projection
    const projectedQwen = snap.accounts.find(a => a.id === qwen.id)!;
    expect(projectedQwen.tokenExpiresAt).toBe("2026-12-27T12:00:00.000Z");
    expect(projectedQwen.tokenExpiryWarningAt).toBe("2026-12-27T08:00:00.000Z");

    // Querying an expired account via HTTP rejects immediately without calling adapter
    const expiredRes = await h.app.request(
      `/api/v1/polyquota/accounts/${qwenExpired.id}/usage-analytics/query`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ binding: expiredEntry!.binding, selection: null }),
      },
    );
    expect(expiredRes.status).toBe(401);
    expect(expiredRes.headers.get("cache-control")).toBe("no-store");
    expect(h.querySpy).not.toHaveBeenCalled();
  });

  it("serves default and filtered analytics queries over Hono without mutating UsageSnapshot or leaking secrets", async () => {
    const h = createHarness();
    const qwen = makeQwenAccount();
    await h.vault.saveAccount(qwen, makeQwenEnvelope(qwen));
    const initialSnapshot = makeUsageSnapshot(qwen.id, "2026-12-26T09:00:00.000Z");
    h.storage.snapshots.save(initialSnapshot);

    const snap = await h.application.getSnapshot();
    const binding = snap.analyticsByAccountId[qwen.id]!.binding;

    // 1. Default query (selection: null)
    const res = await h.app.request(
      `/api/v1/polyquota/accounts/${qwen.id}/usage-analytics/query`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ binding, selection: null }),
      },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const rawText = await res.text();
    expect(rawText).not.toContain("top-secret-qwen-token-12345");
    const body = JSON.parse(rawText) as { ok: true; value: UsageAnalyticsResult };
    expect(body.ok).toBe(true);
    expect(body.value.accountId).toBe(qwen.id);
    expect(body.value.binding).toBe(binding);
    expect(body.value.selection).toEqual({ windowId: "last-7-days", filters: [] });
    expect(body.value.dimensions[0]?.options).toHaveLength(2);
    expect(body.value.sections[0]?.panels[0]?.id).toBe("tokens");

    // Read-only guarantee: UsageSnapshot & fetchUsage untouched
    expect(h.storage.snapshots.get(qwen.id)).toEqual(initialSnapshot);
    expect(h.fetchUsageSpy).not.toHaveBeenCalled();

    // 2. Filtered query with valid model option
    const filteredRes = await h.app.request(
      `/api/v1/polyquota/accounts/${qwen.id}/usage-analytics/query`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          binding,
          selection: {
            windowId: "last-7-days",
            filters: [{ dimensionId: "model", optionId: "qwen3-coder-plus" }],
          },
        }),
      },
    );
    expect(filteredRes.status).toBe(200);
    expect(h.querySpy).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({
        filters: [{ dimensionId: "model", optionId: "qwen3-coder-plus" }],
      }),
      expect.anything(),
    );

    // 3. Stale filter option rejected (no silent widening)
    const staleOptionRes = await h.app.request(
      `/api/v1/polyquota/accounts/${qwen.id}/usage-analytics/query`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          binding,
          selection: {
            windowId: "last-7-days",
            filters: [{ dimensionId: "model", optionId: "removed-model" }],
          },
        }),
      },
    );
    expect(staleOptionRes.status).toBe(400);

    // 4. Stale binding rejected with 409 stale-binding
    const staleBindingRes = await h.app.request(
      `/api/v1/polyquota/accounts/${qwen.id}/usage-analytics/query`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          binding: "ua1:outdated-binding-value",
          selection: null,
        }),
      },
    );
    expect(staleBindingRes.status).toBe(409);
    expect(await staleBindingRes.json()).toMatchObject({
      ok: false,
      error: { code: "stale-binding" },
    });
  });

  it("allows default all-models query when dynamic catalog fails, while rejecting explicit model filter without widening", async () => {
    const h = createHarness({
      dynamicModels: async () => {
        throw new Error("catalog offline");
      },
    });
    const qwen = makeQwenAccount();
    await h.vault.saveAccount(qwen, makeQwenEnvelope(qwen));
    h.storage.snapshots.save(makeUsageSnapshot(qwen.id, "2026-12-26T09:00:00.000Z"));

    const snap = await h.application.getSnapshot();
    const binding = snap.analyticsByAccountId[qwen.id]!.binding;

    // Default query succeeds with empty options list
    const defaultResult = await h.application.queryUsageAnalytics({
      accountId: qwen.id,
      binding,
      selection: null,
    });
    expect(defaultResult.dimensions[0]?.options).toEqual([]);
    expect(h.querySpy).toHaveBeenCalledTimes(1);

    // Explicit filter fails instead of silently widening to all
    await expect(
      h.application.queryUsageAnalytics({
        accountId: qwen.id,
        binding,
        selection: {
          windowId: "last-7-days",
          filters: [{ dimensionId: "model", optionId: "qwen3-coder-plus" }],
        },
      }),
    ).rejects.toMatchObject({ code: "validation" });
    expect(h.querySpy).toHaveBeenCalledTimes(1);
  });

  it("retries at most once when credential rotation changes binding during the query, and propagates AbortSignal", async () => {
    let rotations = 0;
    let observedSignal: AbortSignal | undefined;
    const h = createHarness({
      refreshCredentialsImpl: async (account, envelope) => {
        if (rotations === 0) {
          rotations += 1;
          return {
            changed: true,
            envelope: {
              ...envelope,
              expiresAt: "2026-12-28T12:00:00.000Z",
              secrets: { accessToken: "rotated-token-value" },
            },
          };
        }
        return { changed: false, envelope };
      },
      queryImpl: async (_acc, _cred, _query, signal) => {
        observedSignal = signal;
        return sampleData;
      },
    });
    const qwen = makeQwenAccount();
    await h.vault.saveAccount(qwen, makeQwenEnvelope(qwen));
    h.storage.snapshots.save(makeUsageSnapshot(qwen.id, "2026-12-26T09:00:00.000Z"));

    const snapBefore = await h.application.getSnapshot();
    const initialBinding = snapBefore.analyticsByAccountId[qwen.id]!.binding;

    // First attempt rotates credentials -> binding changes -> automatic single retry succeeds with new binding
    const result = await h.application.queryUsageAnalytics({
      accountId: qwen.id,
      binding: initialBinding,
      selection: null,
    });
    expect(result.binding).not.toBe(initialBinding);
    expect(h.querySpy).toHaveBeenCalledTimes(2);
    expect(observedSignal?.aborted).toBe(false);

    // AbortSignal propagation
    const abortController = new AbortController();
    abortController.abort();
    await expect(
      h.application.queryUsageAnalytics(
        { accountId: qwen.id, binding: result.binding, selection: null },
        abortController.signal,
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
  });

  it("aborts in-flight analytics and triggers deduplicated usage refresh on completed targeted reauthorize", async () => {
    let upstreamSignal: AbortSignal | undefined;
    const h = createHarness({
      queryImpl: async (_acc, _cred, _query, signal) => {
        upstreamSignal = signal;
        return new Promise<AnalyticsData>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new Error("aborted")), {
            once: true,
          });
        });
      },
    });
    const qwen = makeQwenAccount();
    await h.vault.saveAccount(qwen, makeQwenEnvelope(qwen));
    h.storage.snapshots.save(makeUsageSnapshot(qwen.id, "2026-12-26T09:00:00.000Z"));

    const snap = await h.application.getSnapshot();
    const binding = snap.analyticsByAccountId[qwen.id]!.binding;

    // Start an in-flight analytics query
    const inFlight = h.application.queryUsageAnalytics({
      accountId: qwen.id,
      binding,
      selection: null,
    });
    await vi.waitFor(() => expect(upstreamSignal).toBeDefined());

    // Simulate completed targeted reauthorize session event
    vi.spyOn(h.auth, "getSession").mockReturnValue({
      sessionId: "sess-reauth-1",
      offeringId: qwen.offeringId,
      method: qwen.authMethod,
      interaction: "device-code",
      status: "completed",
      createdAt: "2026-12-26T10:00:00.000Z",
      expiresAt: null,
      target: {
        accountId: qwen.id,
        expectedRecordRevision: "private:1",
        contextId: "private:ctx-1",
        stableIdentity: qwen.stableIdentity,
      },
      account: qwen,
    });

    h.application.authSessionChanged("sess-reauth-1");

    expect(upstreamSignal?.aborted).toBe(true);
    await expect(inFlight).rejects.toBeDefined();
    await vi.waitFor(() => expect(h.fetchUsageSpy).toHaveBeenCalledTimes(1));
  });
});
