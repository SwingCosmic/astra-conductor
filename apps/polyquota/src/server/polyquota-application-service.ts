import type { PublicAuthSession } from "@astra-conductor/contract/polyquota";
import { randomUUID } from "node:crypto";
import {
  POLYQUOTA_SCHEMA_VERSION,
  type AuthStartResult,
  type CredentialRefreshOutcomeDto,
  type PolyQuotaChangedEvent,
  type PolyQuotaChangeReason,
  type PolyQuotaSnapshot,
  type PublicAccount,
  type PublicCompositeRemaining,
  type PublicOperationKind,
  type PublicOperationState,
  type PublicSystemStatus,
  type PublicUsage,
  type PublicUsagePlanDetail,
  type RedeemResetCreditOutcomeDto,
  type RefreshBatchOutcomeDto,
  type RefreshOutcomeDto,
  type ResetCreditRedemption,
  type Settings,
  type StartAuthRequest,
} from "@astra-conductor/contract/polyquota";
import {
  AppError,
  ResetCreditRedemptionError,
  type CredentialService,
  type CredentialMutationGate,
  computeCompositeRemaining,
  matchOfferingPlan,
  planMultiplier,
  supportsSubscriptionUsage,
  toPublicAccount,
  toPublicProviderDescriptor,
  toPublicUsage,
  type Account,
  type AuthCoordinator,
  type CredentialRefreshOutcome,
  type ProviderRegistry,
  type RefreshOutcome,
  type StoragePort,
  type UsageSnapshot,
} from "@astra-conductor/core/internal";
import type { PollingService } from "./polling-service.js";
import type { RefreshScheduler, RefreshSource } from "./refresh-scheduler.js";

export interface PolyQuotaApplicationServiceOptions {
  publishChanged: (event: PolyQuotaChangedEvent) => void;
  detectProxyStatus: () => Promise<PublicSystemStatus>;
  /** 唯一的供应商注册表：目录投影、认证与重置机会分派全部经它解析。 */
  registry: ProviderRegistry;
  mutations?: CredentialMutationGate;
  isShared?(): boolean;
  visibleAccountIds?(): ReadonlySet<string> | null;
  now?: () => Date;
  instanceId?: string;
}

/**
 * 分体形态的对账：已消耗的 itemId 在上游仍报告时从下一快照本地移除；
 * 聚合计数以服务端刷新为准，不做本地扣减（§9.3）。
 */
function reconcileRedeemedResetItems(
  snapshot: UsageSnapshot,
  redeemedIds: ReadonlySet<string>,
): { snapshot: UsageSnapshot; remainingResetCredits: number | null } {
  const credits = snapshot.resetCredits;
  if (!credits || credits.kind !== "itemized") {
    return { snapshot, remainingResetCredits: null };
  }
  const items = credits.items.filter(item => !redeemedIds.has(item.id));
  return {
    snapshot:
      items.length === credits.items.length
        ? snapshot
        : { ...snapshot, resetCredits: { kind: "itemized", items } },
    remainingResetCredits: items.length,
  };
}

export class PolyQuotaApplicationService {
  readonly instanceId: string;
  private disposed = false;
  private revision = 0;
  private readonly operations = new Map<string, PublicOperationState>();
  private readonly pendingCreditsByRepository = new WeakMap<
    StoragePort["snapshots"],
    Map<string, Set<string>>
  >();
  private readonly pendingReasons = new Set<PolyQuotaChangeReason>();
  private publishQueued = false;
  private scheduler: RefreshScheduler | null = null;
  private readonly now: () => Date;

  constructor(
    private readonly storage: StoragePort,
    private readonly vault: CredentialService,
    private readonly polling: PollingService,
    private readonly auth: AuthCoordinator,
    private readonly options: PolyQuotaApplicationServiceOptions,
  ) {
    this.instanceId = options.instanceId ?? randomUUID();
    this.now = options.now ?? (() => new Date());
  }

  private get pendingCredits() {
    const repository = this.storage.snapshots;
    let cache = this.pendingCreditsByRepository.get(repository);
    if (!cache) {
      cache = new Map();
      this.pendingCreditsByRepository.set(repository, cache);
    }
    return cache;
  }

  attachScheduler(scheduler: RefreshScheduler): void {
    if (this.scheduler) throw new Error("Refresh scheduler is already attached");
    this.scheduler = scheduler;
  }

  dispose(): void {
    this.disposed = true;
    this.pendingReasons.clear();
  }

  getRevision(): number {
    return this.revision;
  }
  sharedAccountsChanged(): void {
    this.commit(["accounts"]);
  }
  private assertPrivate(): void {
    if (this.options.isShared?.())
      throw new AppError(
        "conflict",
        "共享模式暂不支持新增、删除或重新授权，请先返回内置存储",
      );
  }

  authSessionChanged(sessionId: string): void {
    const state = this.auth.getSession(sessionId);
    if (["completed", "failed", "cancelled", "expired"].includes(state.status))
      this.operations.delete(sessionId);
    this.commit(["accounts", "operations"]);
  }

  async getAuthSession(sessionId: string): Promise<PublicAuthSession> {
    const { account, ...state } = this.auth.getSession(sessionId);
    return {
      ...state,
      ...(account ? { account: await this.toPublicAccount(account) } : {}),
    };
  }

  getSettings(): Settings {
    const interval = this.storage.settings.get("pollingIntervalMinutes");
    return {
      pollingEnabled: this.storage.settings.get("pollingEnabled") !== false,
      pollingIntervalMinutes: typeof interval === "number" ? interval : 15,
      taskbarProgressEnabled:
        this.storage.settings.get("taskbarProgressEnabled") !== false,
    };
  }

  async getSnapshot(): Promise<PolyQuotaSnapshot> {
    for (;;) {
      const revision = this.revision;
      const visible = this.options.visibleAccountIds?.();
      const accounts = this.storage.accounts
        .list()
        .filter(
          account =>
            (visible?.has(account.id) ?? true) &&
            supportsSubscriptionUsage(account, this.options.registry),
        )
        .sort(
          (left, right) =>
            left.createdAt.localeCompare(right.createdAt) ||
            left.id.localeCompare(right.id),
        );
      const usageByAccountId = Object.fromEntries(
        accounts.map(account => {
          const snapshot = this.storage.snapshots.get(account.id);
          return [account.id, snapshot ? this.publicUsage(snapshot, account) : null];
        }),
      );
      const settings = this.getSettings();
      const operations = [...this.operations.values()].sort(
        (left, right) =>
          left.startedAt.localeCompare(right.startedAt) ||
          left.id.localeCompare(right.id),
      );
      const scheduler = this.requireScheduler().getState();
      const publicAccounts = await Promise.all(
        accounts.map(account => this.toPublicAccount(account)),
      );
      if (revision !== this.revision) continue;
      // 套餐解析点上移：目录匹配只在这里经 core 的唯一实现完成，解析结果
      // （planKey / planLabel）随快照固化下发；match 键是 core 内部数据层
      // 标识，不再进公开目录。正确性由 TS 类型与契约测试保证，不做运行期自检。
      const snapshot: PolyQuotaSnapshot = {
        schemaVersion: POLYQUOTA_SCHEMA_VERSION,
        instanceId: this.instanceId,
        revision,
        generatedAt: this.now().toISOString(),
        providers: this.options.registry.descriptors
          .filter(descriptor => descriptor.capabilities.includes("usage"))
          .map(descriptor => {
            const offerings = descriptor.offerings.filter(
              offering => offering.supportsSubscriptionUsage !== false,
            );
            return offerings.length
              ? toPublicProviderDescriptor({ ...descriptor, offerings })
              : null;
          })
          .filter(
            (descriptor): descriptor is NonNullable<typeof descriptor> =>
              descriptor !== null,
          ),
        accounts: publicAccounts,
        usageByAccountId,
        compositeRemaining: this.compositeRemaining(publicAccounts, usageByAccountId),
        operations,
        settings,
        scheduler,
      };
      return snapshot;
    }
  }

  setAccountEnabled(accountId: string, enabled: boolean): void {
    this.options.mutations?.assertAvailable();
    const account = this.storage.accounts.get(accountId);
    if (!account) throw new AppError("validation", "Account does not exist");
    if (account.enabled === enabled) return;
    this.storage.accounts.setEnabled(accountId, enabled, this.now().toISOString());
    this.commit(["accounts"]);
  }

  deleteAccount(accountId: string): void {
    this.assertPrivate();
    this.options.mutations?.assertAvailable();
    if (!this.storage.accounts.get(accountId)) {
      throw new AppError("validation", "Account does not exist");
    }
    this.storage.transaction(() => this.storage.accounts.delete(accountId));
    this.pendingCredits.delete(accountId);
    for (const [id, operation] of this.operations) {
      if (operation.accountId === accountId) this.operations.delete(id);
    }
    this.commit(["accounts", "usage", "operations"]);
  }

  refreshAccount(accountId: string): Promise<RefreshOutcomeDto> {
    if (this.options.visibleAccountIds?.()?.has(accountId) === false)
      return Promise.resolve({ status: "skipped", accountId });
    return this.runOperation(
      "refresh-account",
      accountId,
      "manual",
      () =>
        this.polling
          .refresh(accountId)
          .then(outcome => this.reconcilePendingResetCreditUses(outcome))
          .then(outcome => {
            this.logPlanResolution(outcome);
            return this.toRefreshOutcome(outcome);
          }),
      ["accounts", "usage"],
    );
  }

  /** 档位标签点击时按需拉取的解析明细；不随快照下发以保持常驻 DTO 精简。 */
  async getUsagePlanDetail(accountId: string): Promise<PublicUsagePlanDetail | null> {
    if (this.options.visibleAccountIds?.()?.has(accountId) === false) return null;
    const account = this.storage.accounts.get(accountId);
    if (!account || !supportsSubscriptionUsage(account, this.options.registry))
      return null;
    const snapshot = this.storage.snapshots.get(accountId);
    if (!snapshot) return null;
    return resolvePlanDetail(account, snapshot);
  }

  refreshAll(source: RefreshSource = "manual"): Promise<RefreshBatchOutcomeDto> {
    return this.requireScheduler().run(source);
  }

  executeRefreshBatch(source: RefreshSource): Promise<RefreshBatchOutcomeDto> {
    return this.runOperation(
      "refresh-all",
      null,
      source,
      async () => ({
        source,
        outcomes: (
          await (this.options.visibleAccountIds?.()
            ? Promise.all(
                [...this.options.visibleAccountIds()!].map(id =>
                  this.polling.refresh(id),
                ),
              )
            : this.polling.refreshAll())
        )
          .map(outcome => this.reconcilePendingResetCreditUses(outcome))
          .map(outcome => {
            this.logPlanResolution(outcome);
            return this.toRefreshOutcome(outcome);
          }),
      }),
      ["accounts", "usage"],
    );
  }

  refreshCredentials(accountId: string): Promise<CredentialRefreshOutcomeDto> {
    return this.runOperation(
      "refresh-credentials",
      accountId,
      "manual",
      () => this.polling.refreshCredentials(accountId).then(toCredentialRefreshOutcome),
      ["accounts"],
    );
  }

  redeemResetCredit(
    accountId: string,
    redemption: ResetCreditRedemption,
  ): Promise<RedeemResetCreditOutcomeDto> {
    if (
      [...this.operations.values()].some(
        op => op.kind === "use-reset-credit" && op.accountId === accountId,
      )
    ) {
      return Promise.reject(new AppError("conflict", "该账号正在重置，请勿重复提交。"));
    }
    return this.runOperation(
      "use-reset-credit",
      accountId,
      "manual",
      async () => {
        let failure: ResetCreditRedemptionError | undefined;
        try {
          await this.polling.redeemResetCredit(
            accountId,
            redemption,
            () => this.options.visibleAccountIds?.()?.has(accountId) !== false,
          );
        } catch (error) {
          if (!(error instanceof ResetCreditRedemptionError)) throw error;
          failure = error;
        }
        // 失效或已使用的条目也要过滤。结果未知时只重新读取，不推断已经消耗。
        if (redemption.kind === "item" && failure?.outcome !== "unknown") {
          const pending = this.pendingCredits.get(accountId) ?? new Set<string>();
          pending.add(redemption.itemId);
          this.pendingCredits.set(accountId, pending);
        }
        const refreshed = await this.refreshAfterRedemption(accountId);
        this.logPlanResolution(refreshed);
        const remainingResetCredits =
          redemption.kind === "item" ? this.remainingAfterRedemption(refreshed) : null;
        if (failure) throw failure;
        return {
          status: "redeemed",
          accountId,
          refreshStatus: refreshed.status,
          remainingResetCredits,
        };
      },
      ["accounts", "usage"],
    );
  }

  private remainingAfterRedemption(refreshed: RefreshOutcome): number | null {
    // 成功刷新的逐卡列表已在 reconcilePendingResetCreditUses 中处理。
    if (refreshed.status === "updated") {
      const credits = refreshed.snapshot.resetCredits;
      return credits?.kind === "itemized" ? credits.items.length : null;
    }
    const snapshot = this.storage.snapshots.get(refreshed.accountId);
    const pending = this.pendingCredits.get(refreshed.accountId);
    if (!snapshot || !pending?.size) return null;
    const result = reconcileRedeemedResetItems(snapshot, pending);
    if (result.snapshot !== snapshot) this.storage.snapshots.save(result.snapshot);
    return result.remainingResetCredits;
  }

  private async refreshAfterRedemption(accountId: string): Promise<RefreshOutcome> {
    try {
      return this.reconcilePendingResetCreditUses(await this.polling.refresh(accountId));
    } catch {
      // 兑换已结束，刷新不可用时仍按独立的刷新失败返回。
      return {
        accountId,
        status: "failed",
        error: { code: "upstream", message: "重置后用量暂未刷新", retryable: true },
      };
    }
  }

  async startAuth(request: StartAuthRequest): Promise<AuthStartResult> {
    this.assertPrivate();
    this.options.mutations?.assertAvailable();
    const found = this.options.registry.findOffering(request.offeringId);
    const descriptor = found
      ? this.options.registry.getDescriptor(found.provider)
      : undefined;
    if (
      !found ||
      !descriptor ||
      !descriptor.capabilities.includes("usage") ||
      found.offering.supportsSubscriptionUsage === false
    ) {
      throw new AppError("capability-unavailable", "当前产品不支持此供应商接入点");
    }
    const operationId = this.startOperation("auth", null, null);
    try {
      const options = request.apiKey === undefined ? {} : { apiKey: request.apiKey };
      const result = await this.auth.start(request.offeringId, request.method, options);
      this.operations.delete(operationId);
      if (result.status === "completed") {
        const account = await this.toPublicAccount(result.account);
        this.commit(["accounts", "operations"]);
        return { status: "completed", account };
      }
      const session = this.auth.getSession(result.sessionId);
      if (["pending", "finishing"].includes(session.status))
        this.operations.set(result.sessionId, {
          id: result.sessionId,
          kind: "auth",
          status: "waiting-for-user",
          accountId: null,
          source: null,
          startedAt: this.now().toISOString(),
        });
      this.commit(["operations"]);
      return result;
    } catch (error) {
      this.operations.delete(operationId);
      this.commit(["operations"]);
      throw error;
    }
  }

  async finishAuth(sessionId: string): Promise<PublicAccount> {
    this.assertPrivate();
    this.options.mutations?.assertAvailable();
    const pending = this.operations.get(sessionId);
    if (pending) {
      this.operations.set(sessionId, { ...pending, status: "running" });
      this.commit(["operations"]);
    }
    try {
      const account = await this.auth.finish(sessionId);
      return await this.toPublicAccount(account);
    } finally {
      this.operations.delete(sessionId);
      this.commit(["accounts", "operations"]);
    }
  }

  cancelAuth(sessionId: string): void {
    this.auth.cancel(sessionId);
    if (this.operations.delete(sessionId)) this.commit(["operations"]);
  }

  saveSettings(settings: Settings): void {
    const current = this.getSettings();
    if (
      current.pollingEnabled === settings.pollingEnabled &&
      current.pollingIntervalMinutes === settings.pollingIntervalMinutes &&
      current.taskbarProgressEnabled === settings.taskbarProgressEnabled
    ) {
      return;
    }
    const timestamp = this.now().toISOString();
    this.storage.transaction(() => {
      this.storage.settings.save("pollingEnabled", settings.pollingEnabled, timestamp);
      this.storage.settings.save(
        "pollingIntervalMinutes",
        settings.pollingIntervalMinutes,
        timestamp,
      );
      this.storage.settings.save(
        "taskbarProgressEnabled",
        settings.taskbarProgressEnabled,
        timestamp,
      );
    });
    this.requireScheduler().configure(settings);
    this.commit(["settings"]);
  }

  async getSystemStatus(): Promise<PublicSystemStatus> {
    return this.options.detectProxyStatus();
  }

  schedulerChanged(): void {
    this.commit(["scheduler"]);
  }

  private startOperation(
    kind: PublicOperationKind,
    accountId: string | null,
    source: RefreshSource | null,
  ): string {
    const id = randomUUID();
    this.operations.set(id, {
      id,
      kind,
      status: "running",
      accountId,
      source,
      startedAt: this.now().toISOString(),
    });
    this.commit(["operations"]);
    return id;
  }

  private async runOperation<T>(
    kind: PublicOperationKind,
    accountId: string | null,
    source: RefreshSource | null,
    operation: () => Promise<T>,
    completedReasons: PolyQuotaChangeReason[],
  ): Promise<T> {
    const id = this.startOperation(kind, accountId, source);
    const started = this.now().getTime();
    try {
      const value = await (this.options.mutations
        ? this.options.mutations.run(operation)
        : operation());
      console.info("PolyQuota operation completed", {
        operation: kind,
        operationId: id,
        revision: this.revision + 1,
        durationMs: this.now().getTime() - started,
      });
      return value;
    } catch (error) {
      console.warn("PolyQuota operation failed", {
        operation: kind,
        operationId: id,
        revision: this.revision + 1,
        durationMs: this.now().getTime() - started,
        code: error instanceof AppError ? error.code : "internal",
      });
      throw error;
    } finally {
      this.operations.delete(id);
      this.commit([...completedReasons, "operations"]);
    }
  }

  private async toPublicAccount(account: Account): Promise<PublicAccount> {
    const expiry = this.vault.knownExpiry?.(account.id);
    if (expiry !== undefined || this.options.isShared?.())
      return toPublicAccount(account, expiry);
    try {
      const credentials = await this.vault.load(account.id);
      return toPublicAccount(account, credentials.expiresAt);
    } catch {
      return toPublicAccount(account);
    }
  }

  private publicUsage(snapshot: UsageSnapshot, account: Account | null): PublicUsage {
    const registry = this.options.registry;
    const canRedeem =
      !!account &&
      supportsSubscriptionUsage(account, registry) &&
      !!registry.getUsage(account.provider)?.redeemResetCard;
    return toPublicUsage(snapshot, account?.offeringId ?? "", canRedeem);
  }

  private toRefreshOutcome(outcome: RefreshOutcome): RefreshOutcomeDto {
    if (outcome.status !== "updated") return outcome;
    return {
      status: "updated",
      accountId: outcome.accountId,
      snapshot: this.publicUsage(
        outcome.snapshot,
        this.storage.accounts.get(outcome.accountId) ?? null,
      ),
    };
  }

  /**
   * 刷新样本日志：每次成功刷新把上游原始档位标识与目录解析结果落一行，
   * 供档位漂移（供应商改版换串）的样本收集；不含凭据与个人标识。
   */
  private logPlanResolution(outcome: RefreshOutcome): void {
    if (outcome.status !== "updated") return;
    const account = this.storage.accounts.get(outcome.accountId);
    if (!account) return;
    const { plan, rawPlanLabel, fetchedAt } = outcome.snapshot;
    const matched = matchOfferingPlan(account.offeringId, plan);
    console.info("PolyQuota plan sample", {
      accountId: outcome.accountId,
      provider: account.provider,
      offeringId: account.offeringId,
      plan,
      rawPlanLabel: rawPlanLabel?.trim() || null,
      planKey: matched?.key ?? null,
      planDisplayName: matched?.displayName ?? null,
      planLegacy: matched?.legacy === true,
      multiplier: planMultiplier(account.offeringId, plan),
      fetchedAt,
    });
  }

  private commit(reasons: PolyQuotaChangeReason[]): void {
    if (this.disposed) return;
    this.revision += 1;
    for (const reason of reasons) this.pendingReasons.add(reason);
    if (this.publishQueued) return;
    this.publishQueued = true;
    queueMicrotask(() => {
      this.publishQueued = false;
      if (this.disposed || !this.pendingReasons.size) return;
      const event: PolyQuotaChangedEvent = {
        schemaVersion: POLYQUOTA_SCHEMA_VERSION,
        instanceId: this.instanceId,
        revision: this.revision,
        reasons: [...this.pendingReasons],
        occurredAt: this.now().toISOString(),
      };
      this.pendingReasons.clear();
      console.info("PolyQuota state changed", {
        revision: event.revision,
        reasons: event.reasons.join(","),
      });
      this.options.publishChanged(event);
    });
  }

  private compositeRemaining(
    accounts: readonly PublicAccount[],
    usageByAccountId: Record<string, PublicUsage | null>,
  ): PublicCompositeRemaining {
    return computeCompositeRemaining(
      accounts.map(account => ({
        enabled: account.enabled,
        provider: account.provider,
        offeringId: account.offeringId,
        snapshot: usageByAccountId[account.id] ?? null,
      })),
    );
  }

  private requireScheduler(): RefreshScheduler {
    if (!this.scheduler) throw new Error("Refresh scheduler is not attached");
    return this.scheduler;
  }

  private reconcilePendingResetCreditUses(outcome: RefreshOutcome): RefreshOutcome {
    if (outcome.status !== "updated") return outcome;
    const pending = this.pendingCredits.get(outcome.accountId);
    if (!pending?.size) return outcome;
    const credits = outcome.snapshot.resetCredits;
    if (!credits || credits.kind !== "itemized") return outcome;

    for (const itemId of [...pending]) {
      if (!credits.items.some(item => item.id === itemId)) {
        pending.delete(itemId);
      }
    }
    if (!pending.size) {
      this.pendingCredits.delete(outcome.accountId);
      return outcome;
    }
    const reconciled = reconcileRedeemedResetItems(outcome.snapshot, pending);
    if (reconciled.snapshot === outcome.snapshot) return outcome;
    this.storage.snapshots.save(reconciled.snapshot);
    return { ...outcome, snapshot: reconciled.snapshot };
  }
}

/** 档位解析明细投影：目录匹配是 core 唯一实现，原始字段原样透出。 */
function resolvePlanDetail(
  account: Account,
  snapshot: UsageSnapshot,
): PublicUsagePlanDetail {
  const matched = matchOfferingPlan(account.offeringId, snapshot.plan);
  return {
    accountId: account.id,
    provider: account.provider,
    offeringId: account.offeringId,
    plan: snapshot.plan,
    rawPlanLabel: snapshot.rawPlanLabel?.trim() || null,
    planKey: matched?.key ?? null,
    planDisplayName: matched?.displayName ?? null,
    planLegacy: matched?.legacy === true,
    multiplier: planMultiplier(account.offeringId, snapshot.plan),
    fetchedAt: snapshot.fetchedAt,
  };
}

function toCredentialRefreshOutcome(
  outcome: CredentialRefreshOutcome,
): CredentialRefreshOutcomeDto {
  return outcome;
}
