import { afterEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import type {
  AnalyticsData,
  AnalyticsTimeAxis,
  Unit,
} from "@astra-conductor/contract/common";
import {
  AppError,
  AuthCoordinator,
  CommonProviderApplicationService,
  CredentialVault,
  MemoryStorage,
  ProviderRegistry,
  RefreshCoordinator,
  SwitchingCredentialService,
  computeTokenExpiryWarningAt,
  guardAnalyticsData,
  providerCatalog,
  toPublicAccount,
  validateAnalyticsDefinition,
  validateAnalyticsQueryRange,
  validateResolvedAnalyticsDimensionOptions,
  type Account,
  type AnalyticsDefinition,
  type AuthTargetContext,
  type CredentialCipherPort,
  type CredentialEnvelope,
  type CredentialService,
  type ProviderAccountCapability,
  type ProviderContribution,
  type ResolvedAnalyticsQuery,
  type UsageAnalyticsCapability,
  type UsageSnapshot,
} from "../src/internal.js";
import { createProviderRoutes, installCommonMiddleware } from "../src/http/index.js";

const tokensUnit: Unit = {
  id: "tokens",
  kind: "tokens",
  label: "Tokens",
  fractionDigits: 0,
};

const dayAxis: AnalyticsTimeAxis = {
  id: "daily",
  grain: "day",
  startMs: 1_700_000_000_000,
  endMs: 1_700_000_000_000 + 2 * 86_400_000,
  buckets: [
    {
      startMs: 1_700_000_000_000,
      endMs: 1_700_000_000_000 + 86_400_000,
      state: "closed",
    },
    {
      startMs: 1_700_000_000_000 + 86_400_000,
      endMs: 1_700_000_000_000 + 2 * 86_400_000,
      state: "partial",
    },
  ],
};

function makeFakeCipher(options?: { shouldReEncrypt?: boolean }): CredentialCipherPort {
  return {
    isAvailable: async () => true,
    encrypt: async plaintext => new TextEncoder().encode(plaintext),
    decrypt: async ciphertext => ({
      plaintext: new TextDecoder().decode(ciphertext),
      shouldReEncrypt: options?.shouldReEncrypt ?? false,
    }),
  };
}

function makeAlibabaSubscriptionAccount(overrides?: Partial<Account>): Account {
  return {
    id: "qwen-acc-1",
    provider: "alibaba",
    offeringId: "aliyun-token-plan-subscription",
    authMethod: "device-code",
    stableIdentity: "aliyun-uid-12345",
    displayName: "My Qwen Plan",
    maskedIdentifier: "138****0000",
    publicMetadata: { clientIdentity: "cli" },
    enabled: true,
    credentialState: "available",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeEnvelope(
  account: Account,
  overrides?: Partial<CredentialEnvelope>,
): CredentialEnvelope {
  return {
    version: 1,
    accountId: account.id,
    provider: account.provider,
    authMethod: account.authMethod,
    expiresAt: "2026-12-27T12:00:00.000Z",
    secrets: { accessToken: "secret-access-token-value" },
    ...overrides,
  };
}

const activeAuthCoordinators: AuthCoordinator[] = [];
afterEach(async () => {
  await Promise.all(
    activeAuthCoordinators.splice(0).map(async auth => {
      auth.cancelAll();
      await auth.drain();
    }),
  );
});

describe("Phase 2: ProviderRegistry capability validation", () => {
  const alibabaDescriptor = providerCatalog.find(d => d.provider === "alibaba")!;

  function baseContribution(): ProviderContribution {
    return {
      descriptor: {
        ...alibabaDescriptor,
        capabilities: ["account", "usage"],
      },
      account: {
        providerId: "alibaba",
        supportedMethods: ["device-code"],
        expiryWarningLeadMs: 14_400_000,
        supportsTargetedReauthorize: true,
        async startAuth() {
          throw new Error("not used");
        },
      },
      usage: {
        providerId: "alibaba",
        async fetchUsage() {
          throw new Error("not used");
        },
        analytics: {
          describe: () => null,
          query: async () => ({ axes: [], sections: [] }),
        },
      },
    };
  }

  it("accepts valid analytics, expiryWarningLeadMs, and supportsTargetedReauthorize", () => {
    const registry = new ProviderRegistry([baseContribution()]);
    expect(registry.getAccount("alibaba")?.expiryWarningLeadMs).toBe(14_400_000);
    expect(registry.getAccount("alibaba")?.supportsTargetedReauthorize).toBe(true);
    expect(registry.getUsage("alibaba")?.analytics).toBeDefined();
  });

  it("rejects invalid expiryWarningLeadMs or malformed analytics capability", () => {
    const badLead = baseContribution();
    (badLead.account as { expiryWarningLeadMs?: number }).expiryWarningLeadMs = 0;
    expect(() => new ProviderRegistry([badLead])).toThrow(/expiryWarningLeadMs/);

    const badAnalytics = baseContribution();
    (badAnalytics.usage as { analytics?: unknown }).analytics = { describe: () => null };
    expect(() => new ProviderRegistry([badAnalytics])).toThrow(/analytics/);
  });
});

describe("Phase 2: Core analytics validation guard", () => {
  const validDefinition: AnalyticsDefinition = {
    version: "v1",
    timeZone: "Asia/Shanghai",
    defaultWindowId: "last-7-days",
    windows: [
      {
        id: "last-7-days",
        label: "Last 7 days",
        grain: "day",
        dimensionIds: ["model"],
      },
    ],
    resolveRange: (_windowId, nowMs) => ({
      startMs: nowMs - 7 * 86_400_000,
      endMs: nowMs,
    }),
    dimensions: [
      {
        id: "model",
        label: "Model",
        allowAll: true,
        options: [{ id: "qwen3-coder-plus", label: "Qwen3 Coder Plus" }],
      },
    ],
  };

  it("validates AnalyticsDefinition invariants and rejects misconfigured definitions", () => {
    expect(() => validateAnalyticsDefinition(validDefinition)).not.toThrow();
    expect(() =>
      validateAnalyticsQueryRange({ startMs: 1000, endMs: 2000 }, "day"),
    ).not.toThrow();
    expect(() =>
      validateResolvedAnalyticsDimensionOptions([{ id: "m1", label: "Model 1" }]),
    ).not.toThrow();

    expect(() =>
      validateAnalyticsDefinition({ ...validDefinition, timeZone: "Invalid/Zone" }),
    ).toThrow(AppError);
    expect(() =>
      validateAnalyticsDefinition({ ...validDefinition, defaultWindowId: "missing" }),
    ).toThrow(AppError);
    expect(() =>
      validateAnalyticsDefinition({
        ...validDefinition,
        views: [{ id: "app", label: "App" }],
      }),
    ).toThrow(AppError);
    expect(() =>
      validateAnalyticsDefinition({
        ...validDefinition,
        dimensions: [
          {
            id: "metric",
            label: "Metric",
            allowAll: false,
            options: [{ id: "credits", label: "Credits" }],
          },
        ],
      }),
    ).toThrow(AppError);
  });

  it("isolates a single corrupted panel to unavailable while preserving valid sibling panels", () => {
    const data: AnalyticsData = {
      axes: [dayAxis],
      sections: [
        {
          id: "qwen-usage",
          layout: "tabs",
          panels: [
            {
              id: "tokens",
              label: "Tokens",
              kind: "time-breakdown",
              axisId: "daily",
              unit: tokensUnit,
              defaultChart: "bar",
              // Invalid: negative breakdown value
              series: [{ id: "in", label: "Input", values: [-5, 10] }],
            },
            {
              id: "tools",
              label: "Tools",
              kind: "time-breakdown",
              axisId: "daily",
              unit: { id: "cnt", kind: "count", label: "Calls", fractionDigits: 0 },
              defaultChart: "bar",
              series: [{ id: "search", label: "Web Search", values: [2, 3] }],
            },
          ],
        },
      ],
    };

    const guarded = guardAnalyticsData(data);
    expect(guarded.axes).toHaveLength(1);
    const [tokensPanel, toolsPanel] = guarded.sections[0]!.panels;
    expect(tokensPanel).toMatchObject({
      id: "tokens",
      label: "Tokens",
      kind: "unavailable",
    });
    expect(toolsPanel?.kind).toBe("time-breakdown");
  });

  it("throws upstream when time axis is corrupted or all panels fail validation", () => {
    const brokenAxis: AnalyticsData = {
      axes: [
        {
          ...dayAxis,
          buckets: [
            {
              startMs: dayAxis.startMs,
              endMs: dayAxis.startMs + 50_000,
              state: "closed",
            },
            {
              startMs: dayAxis.startMs + 10_000,
              endMs: dayAxis.startMs + 80_000,
              state: "closed",
            },
          ],
        },
      ],
      sections: [
        {
          id: "s1",
          layout: "tabs",
          panels: [{ id: "p1", label: "P1", kind: "empty", reason: "no-data" }],
        },
      ],
    };
    expect(() => guardAnalyticsData(brokenAxis)).toThrow(AppError);

    const allCorrupted: AnalyticsData = {
      axes: [dayAxis],
      sections: [
        {
          id: "s1",
          layout: "tabs",
          panels: [
            {
              id: "only-panel",
              label: "Only",
              kind: "time-breakdown",
              axisId: "daily",
              unit: tokensUnit,
              defaultChart: "bar",
              allowedCharts: ["bar"], // illegal: missing paired "line"
              series: [{ id: "a", label: "A", values: [1, 2] }],
            },
          ],
        },
      ],
    };
    expect(() => guardAnalyticsData(allCorrupted)).toThrow(AppError);
  });
});

describe("Phase 2: CredentialVault private revision & knownExpiry + SwitchingCredentialService", () => {
  it("keeps private recordRevision stable across usage refreshes, loads, and restarts while advancing monotonically on mutations", async () => {
    const storage = new MemoryStorage();
    const frozenNow = () => new Date("2026-12-26T10:00:00.000Z");
    const cipher = makeFakeCipher({ shouldReEncrypt: true });
    const vault = new CredentialVault(storage, cipher, frozenNow);
    const account = makeAlibabaSubscriptionAccount();
    const envelope = makeEnvelope(account);

    expect(vault.recordRevision(account.id)).toBeUndefined();
    expect(vault.knownExpiry(account.id)).toBeNull();

    await vault.saveAccount(account, envelope);
    const rev1 = vault.recordRevision(account.id);
    expect(rev1).toBe("private:2026-12-26T10:00:00.000Z");
    expect(vault.knownExpiry(account.id)).toBe("2026-12-27T12:00:00.000Z");

    // A fresh CredentialVault instance after process restart preserves the exact same recordRevision
    const restartedVault = new CredentialVault(storage, cipher, frozenNow);
    expect(restartedVault.recordRevision(account.id)).toBe(rev1);

    // Repeated usage refreshes update account.updatedAt & snapshot, NEVER recordRevision
    storage.snapshots.save({
      accountId: account.id,
      plan: "personal",
      overallRemainingPercentage: 90,
      groups: [],
      extras: [],
      resetCredits: null,
      extraCredits: null,
      fetchedAt: "2026-12-26T10:00:00.000Z",
    });
    storage.accounts.setCredentialState(
      account.id,
      "available",
      "2026-12-26T10:00:00.000Z",
    );
    expect(vault.recordRevision(account.id)).toBe(rev1);
    expect(restartedVault.recordRevision(account.id)).toBe(rev1);

    // Loading (even with re-encryption) does NOT change recordRevision
    await vault.load(account.id);
    expect(vault.recordRevision(account.id)).toBe(rev1);
    expect(restartedVault.recordRevision(account.id)).toBe(rev1);

    // Stale expectedRevision is rejected with stale-binding
    await expect(
      vault.saveAccount(account, makeEnvelope(account), "private:999"),
    ).rejects.toMatchObject({ code: "stale-binding" });

    // Replacing credential with matching expectedRevision (even on restarted vault & frozen clock) bumps revision monotonically
    await restartedVault.saveAccount(
      account,
      makeEnvelope(account, { expiresAt: "2026-12-28T12:00:00.000Z" }),
      rev1,
    );
    const rev2 = restartedVault.recordRevision(account.id);
    expect(rev2).toBe("private:2026-12-26T10:00:00.001Z");
    expect(rev2).not.toBe(rev1);
    expect(restartedVault.knownExpiry(account.id)).toBe("2026-12-28T12:00:00.000Z");

    // Locking account clears knownExpiry
    storage.accounts.setCredentialState(account.id, "locked", "2026-12-26T11:00:00.000Z");
    expect(restartedVault.knownExpiry(account.id)).toBeNull();

    // SwitchingCredentialService passes private & shared through cleanly
    storage.accounts.setCredentialState(
      account.id,
      "available",
      "2026-12-26T11:01:00.000Z",
    );
    await restartedVault.load(account.id);
    const switching = new SwitchingCredentialService(restartedVault);
    expect(switching.recordRevision(account.id)).toBe(rev2);
    expect(switching.knownExpiry(account.id)).toBe("2026-12-28T12:00:00.000Z");

    const sharedMock: CredentialService = {
      load: async () => envelope,
      save: async () => undefined,
      saveAccount: async () => undefined,
      recordRevision: () => "42",
      knownExpiry: () => "2026-12-30T00:00:00.000Z",
    };
    switching.useShared(sharedMock);
    expect(switching.recordRevision(account.id)).toBe("42");
    expect(switching.knownExpiry(account.id)).toBe("2026-12-30T00:00:00.000Z");

    switching.useUnavailable();
    expect(switching.recordRevision(account.id)).toBeUndefined();
    expect(switching.knownExpiry(account.id)).toBeNull();

    switching.usePrivate();
    expect(switching.recordRevision(account.id)).toBe(rev2);
  });
});

describe("Phase 2: RefreshCoordinator.queryUsageAnalytics coalescing, abort & read-only isolation", () => {
  const alibabaDescriptor = providerCatalog.find(d => d.provider === "alibaba")!;
  const sampleQuery: ResolvedAnalyticsQuery = {
    window: {
      windowId: "last-7-days",
      grain: "day",
      startMs: dayAxis.startMs,
      endMs: dayAxis.endMs,
    },
    timeZone: "Asia/Shanghai",
    filters: [],
  };
  const validData: AnalyticsData = {
    axes: [dayAxis],
    sections: [
      {
        id: "qwen-usage",
        layout: "tabs",
        panels: [
          {
            id: "tokens",
            label: "Tokens",
            kind: "time-breakdown",
            axisId: "daily",
            unit: tokensUnit,
            defaultChart: "bar",
            series: [{ id: "in", label: "Input", values: [10, 20] }],
          },
        ],
      },
    ],
  };

  function setupCoordinator(analyticsImpl: UsageAnalyticsCapability["query"]) {
    const storage = new MemoryStorage();
    const vault = new CredentialVault(storage, makeFakeCipher());
    const account = makeAlibabaSubscriptionAccount();
    const fetchUsage = vi.fn(async (): Promise<UsageSnapshot> => {
      throw new Error("queryUsageAnalytics must never call fetchUsage");
    });
    const registry = new ProviderRegistry([
      {
        descriptor: { ...alibabaDescriptor, capabilities: ["account", "usage"] },
        account: {
          providerId: "alibaba",
          supportedMethods: ["device-code"],
          async startAuth() {
            throw new Error("not used");
          },
        },
        usage: {
          providerId: "alibaba",
          fetchUsage,
          analytics: {
            describe: () => null,
            query: analyticsImpl,
          },
        },
      },
    ]);
    const coordinator = new RefreshCoordinator(storage, vault, registry);
    return { storage, vault, account, fetchUsage, coordinator };
  }

  it("coalesces concurrent identical queries, survives single-waiter cancel, and aborts upstream when all waiters cancel", async () => {
    let upstreamSignal: AbortSignal | undefined;
    let resolveUpstream!: (data: AnalyticsData) => void;
    const querySpy = vi.fn(
      (
        _account: Account,
        _cred: CredentialEnvelope,
        _q: ResolvedAnalyticsQuery,
        signal: AbortSignal,
      ) => {
        upstreamSignal = signal;
        return new Promise<AnalyticsData>((resolve, reject) => {
          resolveUpstream = resolve;
          signal.addEventListener("abort", () => reject(new Error("upstream aborted")), {
            once: true,
          });
        });
      },
    );

    const { storage, vault, account, fetchUsage, coordinator } =
      setupCoordinator(querySpy);
    await vault.saveAccount(account, makeEnvelope(account));

    // Scenario 1: 2 waiters share 1 adapter call; waiter 1 aborts, waiter 2 succeeds
    const c1 = new AbortController();
    const c2 = new AbortController();
    const p1 = coordinator.queryUsageAnalytics({
      accountId: account.id,
      queryKey: "ctx1:qwen-acc-1:b1:last-7-days",
      query: sampleQuery,
      signal: c1.signal,
    });
    const p2 = coordinator.queryUsageAnalytics({
      accountId: account.id,
      queryKey: "ctx1:qwen-acc-1:b1:last-7-days",
      query: sampleQuery,
      signal: c2.signal,
    });

    await vi.waitFor(() => expect(querySpy).toHaveBeenCalledTimes(1));
    c1.abort();
    await expect(p1).rejects.toMatchObject({ name: "AbortError" });
    expect(upstreamSignal?.aborted).toBe(false);

    resolveUpstream(validData);
    const result = await p2;
    expect(result).toEqual(validData);
    expect(fetchUsage).not.toHaveBeenCalled();
    expect(storage.snapshots.get(account.id)).toBeNull();

    // Scenario 2: 2 waiters share 1 adapter call; BOTH abort -> upstream signal aborts
    const c3 = new AbortController();
    const c4 = new AbortController();
    const p3 = coordinator.queryUsageAnalytics({
      accountId: account.id,
      queryKey: "ctx1:qwen-acc-1:b1:last-7-days:2",
      query: sampleQuery,
      signal: c3.signal,
    });
    const p4 = coordinator.queryUsageAnalytics({
      accountId: account.id,
      queryKey: "ctx1:qwen-acc-1:b1:last-7-days:2",
      query: sampleQuery,
      signal: c4.signal,
    });

    await vi.waitFor(() => expect(querySpy).toHaveBeenCalledTimes(2));
    c3.abort();
    await expect(p3).rejects.toMatchObject({ name: "AbortError" });
    expect(upstreamSignal?.aborted).toBe(false);
    c4.abort();
    await expect(p4).rejects.toMatchObject({ name: "AbortError" });
    expect(upstreamSignal?.aborted).toBe(true);
  });
});

describe("Phase 2: tokenExpiryWarningAt projection & targeted reauthorize lifecycle", () => {
  it("computes tokenExpiryWarningAt and projects actions.reauthorize without decrypting credentials", async () => {
    const storage = new MemoryStorage();
    const alibabaDescriptor = providerCatalog.find(d => d.provider === "alibaba")!;
    const zaiDescriptor = providerCatalog.find(d => d.provider === "zai")!;
    const qwenAccount = makeAlibabaSubscriptionAccount();
    const zaiAccount: Account = {
      id: "zai-acc-1",
      provider: "zai",
      offeringId: "zai-coding-plan",
      authMethod: "api-key",
      stableIdentity: "zai-stable",
      displayName: "ZAI",
      maskedIdentifier: "za***ai",
      publicMetadata: {},
      enabled: true,
      credentialState: "available",
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    };
    storage.accounts.save(qwenAccount);
    storage.accounts.save(zaiAccount);

    const loadSpy = vi.fn(async () => {
      throw new Error("getSnapshot must never decrypt credentials");
    });
    let currentRevision = "private:1";
    const vault: CredentialService = {
      load: loadSpy,
      save: vi.fn(),
      saveAccount: vi.fn(async () => {
        currentRevision = "private:2";
      }),
      recordRevision: id => (id === qwenAccount.id ? currentRevision : undefined),
      knownExpiry: id => (id === qwenAccount.id ? "2026-12-27T12:00:00.000Z" : null),
    };

    const capturedTargets: (AuthTargetContext | undefined)[] = [];
    const cancelledFlags: boolean[] = [];
    let pendingCommit!: () => Promise<Account>;

    const alibabaAccountCap: ProviderAccountCapability = {
      providerId: "alibaba",
      supportedMethods: ["device-code"],
      expiryWarningLeadMs: 14_400_000, // 4 hours
      supportsTargetedReauthorize: true,
      async startAuth(_offeringId, _method, options) {
        capturedTargets.push(options.target);
        const idx = cancelledFlags.length;
        cancelledFlags.push(false);
        return {
          status: "pending",
          interaction: "device-code",
          verificationUri: "https://example.test/verify",
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          finish: () => {
            pendingCommit = async () => {
              if (options.target?.commitInQueue) {
                return options.target.commitInQueue(async (current, expectedRev) => {
                  await vault.saveAccount(current, makeEnvelope(current), expectedRev);
                  return current;
                });
              }
              return qwenAccount;
            };
            return pendingCommit();
          },
          cancel: () => {
            cancelledFlags[idx] = true;
          },
        };
      },
    };

    const registry = new ProviderRegistry([
      {
        descriptor: { ...alibabaDescriptor, capabilities: ["account"] },
        account: alibabaAccountCap,
      },
      {
        descriptor: { ...zaiDescriptor, capabilities: ["account"] },
        account: {
          providerId: "zai",
          supportedMethods: ["cli-import", "api-key"],
          async startAuth() {
            return { status: "completed", account: zaiAccount };
          },
        },
      },
    ]);

    const auth = new AuthCoordinator(registry, undefined, {
      authorization: { present: async () => "awaiting-user" as const },
    });
    activeAuthCoordinators.push(auth);

    let contextId = "ctx-1";
    let writable = true;
    const service = new CommonProviderApplicationService({
      storage,
      credentials: vault,
      registry,
      auth,
      backend: () => ({
        contextId,
        selected: "private",
        active: writable ? "private" : "unavailable",
      }),
      assertWritable() {
        if (!writable) throw new AppError("permission", "Readonly");
      },
    });

    // Helper check
    expect(computeTokenExpiryWarningAt("2026-12-27T12:00:00.000Z", 14_400_000)).toBe(
      "2026-12-27T08:00:00.000Z",
    );
    expect(
      toPublicAccount(qwenAccount, "2026-12-27T12:00:00.000Z", {
        tokenExpiryWarningAt: "2026-12-27T08:00:00.000Z",
      }).tokenExpiryWarningAt,
    ).toBe("2026-12-27T08:00:00.000Z");

    // Snapshot projects tokenExpiresAt, tokenExpiryWarningAt, and actions.reauthorize without decrypting
    const snapshot = await service.getSnapshot();
    expect(loadSpy).not.toHaveBeenCalled();

    const projectedQwen = snapshot.accounts.find(a => a.id === qwenAccount.id)!;
    expect(projectedQwen.tokenExpiresAt).toBe("2026-12-27T12:00:00.000Z");
    expect(projectedQwen.tokenExpiryWarningAt).toBe("2026-12-27T08:00:00.000Z");

    const qwenConn = snapshot.connections.find(c => c.accountId === qwenAccount.id)!;
    const zaiConn = snapshot.connections.find(c => c.accountId === zaiAccount.id)!;
    expect(qwenConn.actions.reauthorize).toEqual({ state: "enabled" });
    expect(zaiConn.actions.reauthorize).toEqual({ state: "hidden" });

    // Readonly backend projects reauthorize as disabled
    writable = false;
    const readonlySnap = await service.getSnapshot();
    expect(
      readonlySnap.connections.find(c => c.accountId === qwenAccount.id)?.actions
        .reauthorize?.state,
    ).toBe("disabled");
    writable = true;

    // Targeted startAuth rejected on unsupported provider without creating a session
    await expect(
      service.startAuth({
        offeringId: "zai-coding-plan",
        method: "api-key",
        target: {
          accountId: zaiAccount.id,
          expectedRecordRevision: zaiConn.recordRevision,
        },
      }),
    ).rejects.toMatchObject({ code: "capability-unavailable" });
    expect(auth.hasActiveSessions()).toBe(false);

    // Targeted startAuth rejected on stale recordRevision
    await expect(
      service.startAuth({
        offeringId: "aliyun-token-plan-subscription",
        method: "device-code",
        target: { accountId: qwenAccount.id, expectedRecordRevision: "private:999" },
      }),
    ).rejects.toMatchObject({ code: "stale-binding" });
    expect(auth.hasActiveSessions()).toBe(false);

    // HTTP route accepts StartAuthRequest.target and creates a bound session
    const app = new Hono();
    installCommonMiddleware(app);
    app.route(
      "/",
      createProviderRoutes(service, {
        assertContext: ctx => service.assertContext(ctx),
      }),
    );

    const startRes = await app.request("/api/v1/auth/sessions/start", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        instanceId: snapshot.instanceId,
        contextId,
        offeringId: "aliyun-token-plan-subscription",
        method: "device-code",
        target: {
          accountId: qwenAccount.id,
          expectedRecordRevision: qwenConn.recordRevision,
        },
      }),
    });
    expect(startRes.status).toBe(200);
    const startJson = (await startRes.json()) as {
      ok: true;
      value: { status: "pending"; sessionId: string };
    };
    const sessionId = startJson.value.sessionId;
    expect(capturedTargets[0]?.accountId).toBe(qwenAccount.id);
    expect(capturedTargets[0]?.stableIdentity).toBe(qwenAccount.stableIdentity);

    // Public session does NOT leak internal target/stableIdentity
    const publicSession = await service.getAuthSession(sessionId);
    expect("target" in publicSession).toBe(false);

    // Backend switch automatically cancels pending targeted session
    contextId = "ctx-2";
    await service.getSnapshot();
    expect(cancelledFlags[0]).toBe(true);
    expect((await service.getAuthSession(sessionId)).status).toBe("cancelled");

    // Start a fresh targeted session on ctx-2 and verify commitInQueue catches stale revision
    const freshSnap = await service.getSnapshot();
    const freshRev = freshSnap.connections.find(
      c => c.accountId === qwenAccount.id,
    )!.recordRevision;
    const second = await service.startAuth({
      offeringId: "aliyun-token-plan-subscription",
      method: "device-code",
      target: { accountId: qwenAccount.id, expectedRecordRevision: freshRev },
    });
    expect(second.status).toBe("pending");
    // Simulate concurrent revision change before finish
    currentRevision = "private:99";
    if (second.status === "pending") {
      await expect(service.finishAuth(second.sessionId)).rejects.toMatchObject({
        code: "stale-binding",
      });
    }
  });
});
