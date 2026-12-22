import { describe, expect, it, vi, type Mock } from "vitest";
import {
  CredentialVault,
  CredentialMutationGate,
  DEFAULT_PLAN_MULTIPLIER,
  MemoryStorage,
  ProviderRegistry,
  RefreshCoordinator,
  ResetCreditRedemptionError,
  computeCompositeRemaining,
  providerCatalog,
  type Account,
  type CredentialCipherPort,
  type ProviderContribution,
  type RefreshOutcome,
  type UsageSnapshot,
} from "@astra-conductor/core/internal";
import {
  type PolyQuotaChangedEvent,
  type PolyQuotaSnapshot,
} from "@astra-conductor/contract/polyquota";
import type { AuthCoordinator } from "@astra-conductor/core/internal";
import { PolyQuotaApplicationService } from "../src/server/polyquota-application-service.js";
import type { PollingService } from "../src/server/polling-service.js";
import { RefreshScheduler } from "../src/server/refresh-scheduler.js";

const account: Account = {
  id: "account-1",
  provider: "openai",
  offeringId: "codex",
  authMethod: "cli-import",
  stableIdentity: "codex:test",
  displayName: "Test account",
  maskedIdentifier: "te***@example.test",
  enabled: true,
  credentialState: "available",
  publicMetadata: {},
  createdAt: "2026-09-27T00:00:00.000Z",
  updatedAt: "2026-09-27T00:00:00.000Z",
};

const refreshOutcome: Extract<RefreshOutcome, { status: "updated" }> = {
  status: "updated",
  accountId: account.id,
  snapshot: {
    accountId: account.id,
    plan: "plus",
    overallRemainingPercentage: 80,
    groups: [],
    extras: [],
    extraCredits: null,
    resetCredits: null,
    fetchedAt: "2026-09-27T00:01:00.000Z",
  },
  notifications: [],
};

/** 从真实目录派生的测试注册表：用量/账号 facet 为桩，glm 可注入兑换桩。 */
function testRegistry(redeemResetCredit?: Mock): ProviderRegistry {
  const contributions = providerCatalog
    .filter(item => item.capabilities.includes("usage"))
    .map(
      (descriptor): ProviderContribution => ({
        descriptor: { ...descriptor, capabilities: ["account", "usage"] },
        account: {
          providerId: descriptor.provider,
          supportedMethods: [
            ...new Set(
              descriptor.offerings.flatMap(offering =>
                offering.authMethods.map(method => method.method),
              ),
            ),
          ],
          startAuth: async () => {
            throw new Error("not used in this test");
          },
        },
        usage: {
          providerId: descriptor.provider,
          fetchUsage: async () => {
            throw new Error("not used in this test");
          },
          ...(["zai", "xai"].includes(descriptor.provider) && redeemResetCredit
            ? { redeemResetCard: redeemResetCredit }
            : {}),
        },
      }),
    );
  return new ProviderRegistry(contributions);
}

function createService(
  savedAccount: Account = account,
  redeemResetCredit?: Mock,
  shared = false,
  visibleAccountIds?: ReadonlySet<string>,
  mutations?: CredentialMutationGate,
) {
  const storage = new MemoryStorage();
  storage.accounts.save(savedAccount);
  storage.snapshots.save(refreshOutcome.snapshot);
  const cipher: CredentialCipherPort = {
    isAvailable: vi.fn().mockResolvedValue(true),
    encrypt: vi.fn(),
    decrypt: vi.fn().mockResolvedValue({
      plaintext: JSON.stringify({
        version: 1,
        accountId: savedAccount.id,
        provider: savedAccount.provider,
        authMethod: savedAccount.authMethod,
        expiresAt: null,
        secrets: { apiKey: "private-key" },
      }),
      shouldReEncrypt: false,
    }),
  };
  storage.credentials.save({
    accountId: savedAccount.id,
    encryptionVersion: 1,
    ciphertext: Buffer.from("encrypted"),
    updatedAt: savedAccount.updatedAt,
  });
  const events: PolyQuotaChangedEvent[] = [];
  const polling = {
    refresh: vi.fn().mockResolvedValue(refreshOutcome),
    refreshAll: vi.fn().mockResolvedValue([refreshOutcome]),
    refreshCredentials: vi.fn(),
  } as unknown as PollingService;
  const auth = {
    cancel: vi.fn(),
    start: vi.fn(),
    finish: vi.fn(),
  } as unknown as AuthCoordinator;
  const detectProxyStatus = vi
    .fn()
    .mockResolvedValue({ proxyMode: "system", proxyAddress: null });
  const vault = Object.assign(new CredentialVault(storage, cipher), {
    knownExpiry: vi.fn((_id: string): string | undefined => undefined),
  });
  const registry = testRegistry(redeemResetCredit);
  const coordinator = new RefreshCoordinator(storage, vault, registry);
  polling.redeemResetCredit = coordinator.redeemResetCredit.bind(coordinator);
  const service = new PolyQuotaApplicationService(storage, vault, polling, auth, {
    publishChanged: event => events.push(event),
    registry,
    mutations,
    isShared: () => shared,
    visibleAccountIds: () => visibleAccountIds ?? null,
    detectProxyStatus,
    now: () => new Date("2026-09-27T00:02:00.000Z"),
  });
  const scheduler = new RefreshScheduler(
    source => service.executeRefreshBatch(source),
    () => service.schedulerChanged(),
    () => new Date("2026-09-27T00:02:00.000Z"),
    { set: () => 1, clear: () => undefined },
  );
  service.attachScheduler(scheduler);
  scheduler.start(service.getSettings());
  return {
    service,
    vault,
    storage,
    polling,
    scheduler,
    events,
    redeemResetCredit,
    detectProxyStatus,
    auth,
  };
}

function remainingFromVisibleUsage(snapshot: PolyQuotaSnapshot) {
  return computeCompositeRemaining(
    snapshot.accounts.map(item => ({
      enabled: item.enabled,
      provider: item.provider,
      offeringId: item.offeringId,
      snapshot: snapshot.usageByAccountId[item.id] ?? null,
    })),
  );
}

describe("PolyQuotaApplicationService", () => {
  it("drains a pending polling completion before switching its business storage", async () => {
    const mutations = new CredentialMutationGate();
    const { service, polling } = createService(
      account,
      undefined,
      false,
      undefined,
      mutations,
    );
    let finish!: () => void;
    const pending = new Promise<void>(resolve => {
      finish = resolve;
    });
    vi.mocked(polling.refresh).mockImplementation(async () => {
      await pending;
      return refreshOutcome;
    });
    const refresh = service.refreshAccount(account.id);
    await vi.waitFor(() => expect(polling.refresh).toHaveBeenCalledWith(account.id));
    const draining = mutations.freeze();
    await Promise.resolve();
    expect(mutations.isFrozen).toBe(false);
    finish();
    await Promise.all([refresh, draining]);
    expect(mutations.isFrozen).toBe(true);
  });
  it("rejects authorization and deletion in shared mode before executing providers or changing local records", async () => {
    const { service, storage, auth } = createService(account, undefined, true);
    await expect(
      service.startAuth({ offeringId: "codex", method: "cli-import" }),
    ).rejects.toThrow("共享模式");
    await expect(service.finishAuth("session")).rejects.toThrow("共享模式");
    expect(() => service.deleteAccount(account.id)).toThrow("共享模式");
    expect(auth.start).not.toHaveBeenCalled();
    expect(auth.finish).not.toHaveBeenCalled();
    expect(storage.accounts.get(account.id)).toEqual(account);
    expect(storage.credentials.get(account.id)).not.toBeNull();
  });

  it("limits shared snapshots and scheduled refreshes to records selected by the shared backend", async () => {
    const { service, storage, polling } = createService(
      account,
      undefined,
      true,
      new Set([account.id]),
    );
    storage.accounts.save({
      ...account,
      id: "private-account",
      stableIdentity: "private-only",
    });
    const snapshot = await service.getSnapshot();
    expect(snapshot.accounts.map(item => item.id)).toEqual([account.id]);
    await service.executeRefreshBatch("manual");
    expect(polling.refreshAll).not.toHaveBeenCalled();
    expect(polling.refresh).toHaveBeenCalledOnce();
    expect(polling.refresh).toHaveBeenCalledWith(account.id);
    expect(storage.accounts.get("private-account")).not.toBeNull();
  });

  it("builds repeated shared usage snapshots without requesting account credentials", async () => {
    const { service, storage, vault } = createService(account, undefined, true);
    const other = { ...account, id: "also-visible", stableIdentity: "other-identity" };
    storage.accounts.save(other);
    const load = vi.spyOn(vault, "load");
    const expiry = "2026-09-28T00:00:00.000Z";
    vault.knownExpiry.mockImplementation(id => (id === account.id ? expiry : undefined));
    for (let index = 0; index < 2; index++) {
      const snapshot = await service.getSnapshot();
      expect(snapshot.accounts.map(item => [item.id, item.tokenExpiresAt])).toEqual([
        [account.id, expiry],
        [other.id, null],
      ]);
    }
    expect(load).not.toHaveBeenCalled();
  });

  it("returns one revisioned snapshot with matching account and usage keys", async () => {
    const { service } = createService();
    const snapshot = await service.getSnapshot();

    expect(snapshot.accounts.map(item => item.id)).toEqual([account.id]);
    expect(Object.keys(snapshot.usageByAccountId)).toEqual([account.id]);
    expect(snapshot.usageByAccountId[account.id]?.plan).toBe("plus");
    expect(snapshot.settings).toEqual({
      pollingEnabled: true,
      pollingIntervalMinutes: 15,
      taskbarProgressEnabled: true,
    });
    expect(snapshot.compositeRemaining).toMatchObject({
      status: "incomplete",
      enabledAccountCount: 1,
      scoredAccountCount: 0,
    });
  });

  it("reads legacy usage snapshots without starting a refresh or emitting a change", async () => {
    const legacySnapshot = {
      accountId: account.id,
      plan: "plus",
      overallRemainingPercentage: 80,
      groups: [],
      extras: [
        {
          key: "reset-credits",
          value: "2",
          items: [
            { key: "weekly:0", kind: "weekly", expiresAt: null, actionToken: "c-1" },
          ],
        },
      ],
      fetchedAt: "2026-09-26T00:00:00.000Z",
    } as unknown as UsageSnapshot;
    const { service, storage, polling, events } = createService();
    storage.snapshots.save(legacySnapshot);
    const baselineEvents = events.length;

    const first = await service.getSnapshot();
    expect(first.usageByAccountId[account.id]?.resetCredits).toMatchObject({
      kind: "aggregate",
      canRedeem: false,
      totals: [{ type: "legacy", total: 2 }],
    });
    expect(first.usageByAccountId[account.id]?.extras).toEqual([]);
    await service.getSnapshot();
    expect(polling.refresh).not.toHaveBeenCalled();
    expect(storage.snapshots.get(account.id)).toEqual(legacySnapshot);
    expect(
      events.slice(baselineEvents).filter(event => event.reasons.includes("usage")),
    ).toEqual([]);
  });

  it("emits a typed snapshot with the live provider catalog and resolved plan labels", async () => {
    const { service, storage } = createService(account);
    storage.snapshots.save({
      ...refreshOutcome.snapshot,
      groups: [
        {
          key: "default",
          displayName: null,
          quotas: [
            {
              key: "session",
              displayName: null,
              windowSeconds: 18_000,
              used: 0,
              total: 100,
              remaining: 100,
              remainingPercentage: 100,
              resetAt: null,
              unlimited: false,
            },
            {
              key: "weekly",
              displayName: null,
              windowSeconds: 604_800,
              used: 0,
              total: 100,
              remaining: 100,
              remainingPercentage: 100,
              resetAt: null,
              unlimited: false,
            },
          ],
        },
      ],
    });
    const snapshot = await service.getSnapshot();
    // 解析点上移：套餐匹配在主进程完成，快照携带固化结果且目录不再下发 match。
    expect(snapshot.compositeRemaining.status).toBe("complete");
    expect(snapshot.providers.length).toBeGreaterThan(0);
    expect(snapshot.usageByAccountId[account.id]).toMatchObject({
      plan: "plus",
      planKey: "plus",
      planLabel: "Plus",
    });
    for (const descriptor of snapshot.providers) {
      for (const offering of descriptor.offerings) {
        for (const plan of offering.plans) {
          expect(Object.keys(plan).sort()).toEqual(["displayName", "key"]);
        }
      }
    }
  });

  it("marks unrecognized plan strings with planKey null and falls back to the raw label", async () => {
    const { service, storage } = createService(account);
    storage.snapshots.save({
      ...refreshOutcome.snapshot,
      plan: "ChatGPT Super Ultra",
    });
    const snapshot = await service.getSnapshot();
    expect(snapshot.usageByAccountId[account.id]).toMatchObject({
      plan: "ChatGPT Super Ultra",
      planKey: null,
      planLabel: "ChatGPT Super Ultra",
    });
  });

  it("returns plan resolution detail on demand for the plan tag popover", async () => {
    // 2026-12-16 真实样本：改版后 Plus 档上报内部串 SuperGrokLite，目录解析 plus（1x）。
    const grokAccount = {
      ...account,
      provider: "xai",
      offeringId: "grok-build",
      stableIdentity: "xai:test",
    };
    const { service, storage } = createService(grokAccount);
    storage.snapshots.save({
      ...refreshOutcome.snapshot,
      plan: "SuperGrokLite",
      rawPlanLabel: "SuperGrok Lite",
    });
    expect(await service.getUsagePlanDetail(grokAccount.id)).toEqual({
      accountId: grokAccount.id,
      provider: "xai",
      offeringId: "grok-build",
      plan: "SuperGrokLite",
      rawPlanLabel: "SuperGrok Lite",
      planKey: "plus",
      planDisplayName: "Plus",
      planLegacy: false,
      multiplier: 1,
      fetchedAt: refreshOutcome.snapshot.fetchedAt,
    });
  });

  it("falls back to the default multiplier for unrecognized plans and hides out-of-scope detail", async () => {
    const { service, storage } = createService(account);
    storage.snapshots.save({
      ...refreshOutcome.snapshot,
      plan: "ChatGPT Super Ultra",
    });
    expect(await service.getUsagePlanDetail(account.id)).toMatchObject({
      plan: "ChatGPT Super Ultra",
      planKey: null,
      planDisplayName: null,
      planLegacy: false,
      multiplier: DEFAULT_PLAN_MULTIPLIER,
    });
    expect(await service.getUsagePlanDetail("missing-account")).toBeNull();
    const hidden = createService(account, undefined, false, new Set(["other-account"]));
    expect(await hidden.service.getUsagePlanDetail(account.id)).toBeNull();
  });

  it("logs the plan sample with resolved keys on every successful refresh", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const { service } = createService(account);
    await service.refreshAccount(account.id);
    const sample = info.mock.calls.find(
      ([message]) => message === "PolyQuota plan sample",
    );
    expect(sample?.[1]).toMatchObject({
      accountId: account.id,
      provider: "openai",
      offeringId: "codex",
      plan: "plus",
      planKey: "plus",
      planDisplayName: "Plus",
      planLegacy: false,
      multiplier: 1,
      fetchedAt: refreshOutcome.snapshot.fetchedAt,
    });
  });

  it("computes composite remaining from enabled account snapshots", async () => {
    const { service, storage } = createService();
    storage.snapshots.save({
      ...refreshOutcome.snapshot,
      groups: [
        {
          key: "default",
          displayName: null,
          quotas: [
            {
              key: "session",
              displayName: null,
              windowSeconds: 18_000,
              used: 20,
              total: 100,
              remaining: 80,
              remainingPercentage: 80,
              resetAt: null,
              unlimited: false,
            },
            {
              key: "weekly",
              displayName: null,
              windowSeconds: 604_800,
              used: 50,
              total: 100,
              remaining: 50,
              remainingPercentage: 50,
              resetAt: null,
              unlimited: false,
            },
          ],
        },
      ],
    });

    await expect(service.getSnapshot()).resolves.toMatchObject({
      compositeRemaining: {
        status: "complete",
        sessionScore: 80,
        weeklyScore: 50,
        remaining: 50,
        band: "attention",
        sessionBand: "healthy",
        weeklyBand: "attention",
        enabledAccountCount: 1,
        scoredAccountCount: 1,
      },
    });
  });

  it("recomputes R from all stored snapshots on startup and after one account refresh", async () => {
    const second: Account = {
      ...account,
      id: "account-2",
      stableIdentity: "codex:second",
      displayName: "Second account",
    };
    const { service, storage } = createService();
    storage.accounts.save(second);
    const quotas = (
      session: number,
      weekly: number,
      fetchedAt: string,
      accountId: string,
    ): (typeof refreshOutcome)["snapshot"] => ({
      accountId,
      plan: "plus",
      overallRemainingPercentage: Math.min(session, weekly),
      fetchedAt,
      extras: [],
      extraCredits: null,
      resetCredits: null,
      groups: [
        {
          key: "default",
          displayName: null,
          quotas: [
            {
              key: "session",
              displayName: null,
              windowSeconds: 18_000,
              used: 100 - session,
              total: 100,
              remaining: session,
              remainingPercentage: session,
              resetAt: null,
              unlimited: false,
            },
            {
              key: "weekly",
              displayName: null,
              windowSeconds: 604_800,
              used: 100 - weekly,
              total: 100,
              remaining: weekly,
              remainingPercentage: weekly,
              resetAt: null,
              unlimited: false,
            },
          ],
        },
      ],
    });
    storage.snapshots.save(quotas(80, 40, "2026-09-26T00:00:00.000Z", account.id));
    storage.snapshots.save(quotas(20, 90, "2026-09-26T00:00:00.000Z", second.id));

    await expect(service.getSnapshot()).resolves.toMatchObject({
      compositeRemaining: {
        status: "complete",
        sessionScore: 50,
        weeklyScore: 65,
        remaining: 50,
        scoredAccountCount: 2,
      },
    });

    storage.snapshots.save(quotas(100, 100, "2026-09-27T00:02:00.000Z", account.id));
    await expect(service.getSnapshot()).resolves.toMatchObject({
      compositeRemaining: {
        status: "complete",
        sessionScore: 60,
        weeklyScore: 95,
        remaining: 60,
        scoredAccountCount: 2,
      },
    });
  });

  it("derives R from visible enabled-account usage and stays stable across repeated reads", async () => {
    const second: Account = {
      ...account,
      id: "account-2",
      stableIdentity: "codex:second",
      displayName: "Second account",
    };
    const { service, storage } = createService();
    storage.accounts.save(second);
    storage.snapshots.save({
      ...refreshOutcome.snapshot,
      groups: [
        {
          key: "default",
          displayName: null,
          quotas: [
            {
              key: "session",
              displayName: null,
              windowSeconds: 18_000,
              used: 20,
              total: 100,
              remaining: 80,
              remainingPercentage: 80,
              resetAt: null,
              unlimited: false,
            },
            {
              key: "weekly",
              displayName: null,
              windowSeconds: 604_800,
              used: 60,
              total: 100,
              remaining: 40,
              remainingPercentage: 40,
              resetAt: null,
              unlimited: false,
            },
          ],
        },
      ],
    });
    storage.snapshots.save({
      accountId: second.id,
      plan: "plus",
      overallRemainingPercentage: 20,
      extras: [],
      extraCredits: null,
      resetCredits: null,
      fetchedAt: "2026-09-26T00:00:00.000Z",
      groups: [
        {
          key: "default",
          displayName: null,
          quotas: [
            {
              key: "session",
              displayName: null,
              windowSeconds: 18_000,
              used: 80,
              total: 100,
              remaining: 20,
              remainingPercentage: 20,
              resetAt: null,
              unlimited: false,
            },
            {
              key: "weekly",
              displayName: null,
              windowSeconds: 604_800,
              used: 10,
              total: 100,
              remaining: 90,
              remainingPercentage: 90,
              resetAt: null,
              unlimited: false,
            },
          ],
        },
      ],
    });

    const first = await service.getSnapshot();
    const secondRead = await service.getSnapshot();
    expect(first.compositeRemaining).toEqual(remainingFromVisibleUsage(first));
    expect(secondRead.compositeRemaining).toEqual(first.compositeRemaining);
    expect(first.compositeRemaining).toMatchObject({
      remaining: 50,
      sessionScore: 50,
      weeklyScore: 65,
      scoredAccountCount: 2,
    });

    service.setAccountEnabled(second.id, false);
    const afterDisable = await service.getSnapshot();
    expect(afterDisable.compositeRemaining).toEqual(
      remainingFromVisibleUsage(afterDisable),
    );
    expect(afterDisable.compositeRemaining).toMatchObject({
      remaining: 40,
      sessionScore: 80,
      weeklyScore: 40,
      enabledAccountCount: 1,
      scoredAccountCount: 1,
    });

    service.deleteAccount(account.id);
    const afterDelete = await service.getSnapshot();
    expect(afterDelete.compositeRemaining).toEqual(
      remainingFromVisibleUsage(afterDelete),
    );
    expect(afterDelete.compositeRemaining.status).toBe("empty");
    expect(afterDelete.compositeRemaining.remaining).toBeNull();
  });

  it("answers system status by invoking the injected on-demand proxy detector", async () => {
    const { service, detectProxyStatus } = createService();

    await expect(service.getSystemStatus()).resolves.toEqual({
      proxyMode: "system",
      proxyAddress: null,
    });
    expect(detectProxyStatus).toHaveBeenCalledOnce();
  });

  it("publishes one coalesced invalidation after committed account changes", async () => {
    const { service, events } = createService();
    service.setAccountEnabled(account.id, false);
    service.deleteAccount(account.id);
    await Promise.resolve();

    expect(events).toHaveLength(1);
    expect(events[0]!.reasons).toEqual(
      expect.arrayContaining(["accounts", "usage", "operations"]),
    );
    const snapshot = await service.getSnapshot();
    expect(snapshot.accounts).toEqual([]);
    expect(snapshot.usageByAccountId).toEqual({});
  });

  it("routes manual refresh-all through one scheduler batch and publishes the result", async () => {
    const { service, polling, events } = createService();
    const first = service.refreshAll("manual");
    const second = service.refreshAll("tray");
    const [left, right] = await Promise.all([first, second]);
    await Promise.resolve();

    expect(polling.refreshAll).toHaveBeenCalledOnce();
    expect(left).toEqual(right);
    expect(left.source).toBe("manual");
    expect(new Set(events.flatMap(event => event.reasons))).toEqual(
      new Set(["accounts", "usage", "operations", "scheduler"]),
    );
  });

  it("uses an itemized reset credit and reconciles a stale provider refresh", async () => {
    const glmAccount: Account = {
      ...account,
      provider: "zai",
      offeringId: "bigmodel-coding-plan",
      authMethod: "api-key",
      stableIdentity: "coding-plan:china:test",
    };
    const redeemResetCredit = vi.fn().mockResolvedValue(undefined);
    const { service, storage, polling } = createService(glmAccount, redeemResetCredit);
    const staleSnapshot: Extract<RefreshOutcome, { status: "updated" }> = {
      ...refreshOutcome,
      accountId: glmAccount.id,
      snapshot: {
        ...refreshOutcome.snapshot,
        accountId: glmAccount.id,
        extraCredits: null,
        resetCredits: {
          kind: "itemized",
          items: [
            { id: "record-1", type: "five-hour", expiresAt: null },
            { id: "record-2", type: "weekly", expiresAt: null },
          ],
        },
      },
    };
    storage.snapshots.save(staleSnapshot.snapshot);
    vi.mocked(polling.refresh).mockResolvedValueOnce(staleSnapshot);

    await expect(
      service.redeemResetCredit(glmAccount.id, { kind: "item", itemId: "record-1" }),
    ).resolves.toEqual({
      status: "redeemed",
      accountId: glmAccount.id,
      refreshStatus: "updated",
      remainingResetCredits: 1,
    });
    expect(redeemResetCredit).toHaveBeenCalledWith(
      glmAccount,
      expect.objectContaining({ secrets: { apiKey: "private-key" } }),
      { kind: "item", itemId: "record-1" },
    );
    expect(polling.refresh).toHaveBeenCalledWith(glmAccount.id);
    expect(storage.snapshots.get(glmAccount.id)?.resetCredits).toEqual({
      kind: "itemized",
      items: [{ id: "record-2", type: "weekly", expiresAt: null }],
    });

    vi.mocked(polling.refresh).mockResolvedValueOnce(staleSnapshot);
    const laterRefresh = await service.refreshAccount(glmAccount.id);
    expect(laterRefresh.status).toBe("updated");
    if (laterRefresh.status !== "updated") throw new Error("Expected updated refresh");
    expect(laterRefresh.snapshot.resetCredits).toEqual({
      canRedeem: true,
      labelKey: "reset-card",
      kind: "itemized",
      items: [{ id: "record-2", type: "weekly", expiresAt: null }],
    });
  });

  it("treats aggregate redemption as server-authoritative without local deduction", async () => {
    const glmAccount: Account = {
      ...account,
      provider: "zai",
      offeringId: "bigmodel-coding-plan",
      authMethod: "api-key",
      stableIdentity: "coding-plan:china:aggregate",
    };
    const redeemResetCredit = vi.fn().mockResolvedValue(undefined);
    const { service, storage, polling } = createService(glmAccount, redeemResetCredit);
    const aggregateSnapshot: Extract<RefreshOutcome, { status: "updated" }> = {
      ...refreshOutcome,
      accountId: glmAccount.id,
      snapshot: {
        ...refreshOutcome.snapshot,
        accountId: glmAccount.id,
        extraCredits: null,
        resetCredits: { kind: "aggregate", totals: [{ type: "banked", total: 3 }] },
      },
    };
    storage.snapshots.save(aggregateSnapshot.snapshot);
    vi.mocked(polling.refresh).mockImplementationOnce(async () => {
      // 模拟真实 PollingService：服务端刷新结果落库后再返回。
      storage.snapshots.save(aggregateSnapshot.snapshot);
      return aggregateSnapshot;
    });

    await expect(
      service.redeemResetCredit(glmAccount.id, { kind: "aggregate" }),
    ).resolves.toEqual({
      status: "redeemed",
      accountId: glmAccount.id,
      refreshStatus: "updated",
      remainingResetCredits: null,
    });
    expect(redeemResetCredit).toHaveBeenCalledWith(
      glmAccount,
      expect.objectContaining({ secrets: { apiKey: "private-key" } }),
      { kind: "aggregate" },
    );
    // 聚合计数以服务端刷新为准：不本地扣减、不过滤。
    expect(storage.snapshots.get(glmAccount.id)?.resetCredits).toEqual({
      kind: "aggregate",
      totals: [{ type: "banked", total: 3 }],
    });
  });

  it("uses the same projection for all reads and checks the saved selection", async () => {
    const redeem = vi.fn();
    const { service, polling, storage } = createService(
      {
        ...account,
        provider: "zai",
        offeringId: "bigmodel-coding-plan",
        authMethod: "api-key",
      },
      redeem,
    );
    const snapshot: UsageSnapshot = {
      ...refreshOutcome.snapshot,
      resetCredits: { kind: "inventory", items: [{ expiresAt: null }] },
    };
    storage.snapshots.save(snapshot);
    vi.mocked(polling.refresh).mockResolvedValueOnce({ ...refreshOutcome, snapshot });
    vi.mocked(polling.refreshAll).mockResolvedValueOnce([
      { ...refreshOutcome, snapshot },
    ]);
    const expected = (await service.getSnapshot()).usageByAccountId[account.id];
    expect(expected?.resetCredits).toMatchObject({ canRedeem: false, kind: "inventory" });
    expect(await service.refreshAccount(account.id)).toMatchObject({
      snapshot: expected,
    });
    expect(await service.refreshAll("manual")).toMatchObject({
      outcomes: [{ snapshot: expected }],
    });
    for (const credits of [
      snapshot.resetCredits,
      2,
      {
        kind: "aggregate",
        totals: [
          { type: "a", total: 0 },
          { type: "b", total: 1 },
        ],
      },
      { kind: "itemized", items: [] },
    ]) {
      storage.snapshots.save({ ...snapshot, resetCredits: credits } as UsageSnapshot);
      await expect(
        service.redeemResetCredit(account.id, { kind: "aggregate" }),
      ).rejects.toMatchObject({ code: "validation" });
      await expect(
        service.redeemResetCredit(account.id, { kind: "item", itemId: "unknown" }),
      ).rejects.toMatchObject({ code: "validation" });
    }
    expect(redeem).not.toHaveBeenCalled();
  });

  it.each(["success", "unknown", "unavailable", "refresh-failed"] as const)(
    "protects a Grok selection from concurrent writes and reconciles %s",
    async outcome => {
      const grok: Account = {
        ...account,
        provider: "xai",
        offeringId: "grok-build",
        authMethod: "browser-oauth",
      };
      const redeem = vi.fn().mockImplementation(async () => {
        if (outcome === "unknown" || outcome === "unavailable")
          throw new ResetCreditRedemptionError(outcome, "未完成");
      });
      const { service, storage, polling } = createService(grok, redeem);
      const current: UsageSnapshot = {
        ...refreshOutcome.snapshot,
        resetCredits: {
          kind: "itemized",
          items: [
            { id: "first", type: "grok-reset", expiresAt: null },
            { id: "second", type: "grok-reset", expiresAt: null },
          ],
        },
      };
      storage.snapshots.save(current);
      expect(
        (await service.getSnapshot()).usageByAccountId[account.id]?.resetCredits,
      ).toMatchObject({ labelKey: "reset-opportunity", canRedeem: true });
      if (outcome === "refresh-failed")
        vi.mocked(polling.refresh).mockRejectedValueOnce(new Error("unavailable"));
      else
        vi.mocked(polling.refresh).mockResolvedValueOnce({
          ...refreshOutcome,
          snapshot: current,
        });
      const request = { kind: "item", itemId: "second" } as const;
      const first = service.redeemResetCredit(account.id, request);
      await expect(service.redeemResetCredit(account.id, request)).rejects.toMatchObject({
        code: "conflict",
      });
      if (outcome === "unknown" || outcome === "unavailable")
        await expect(first).rejects.toMatchObject({ outcome });
      else
        await expect(first).resolves.toMatchObject({
          status: "redeemed",
          remainingResetCredits: 1,
          refreshStatus: outcome === "success" ? "updated" : "failed",
        });
      expect(polling.refresh).toHaveBeenCalledOnce();
      expect(redeem).toHaveBeenCalledOnce();
      const saved = storage.snapshots.get(account.id)?.resetCredits;
      expect(saved).toMatchObject({
        items:
          outcome === "unknown" ? [{ id: "first" }, { id: "second" }] : [{ id: "first" }],
      });
    },
  );

  it("rejects redemption for providers without a redemption protocol", async () => {
    const { service } = createService(account);

    await expect(
      service.redeemResetCredit(account.id, { kind: "aggregate" }),
    ).rejects.toMatchObject({ code: "validation" });
  });
});
