import { AppError, toPublicError, type PublicErrorDto } from "./errors.js";
import type {
  Account,
  CredentialEnvelope,
  NotificationCandidate,
  ResetCreditRedemption,
  UsageSnapshot,
} from "./models.js";
import type {
  ClockPort,
  CredentialRefreshResult,
  LoggerPort,
  StoragePort,
} from "./ports.js";
import type { ProviderRegistry } from "./providers/registry.js";
import { supportsSubscriptionUsage } from "./providers/usage-eligibility.js";
import type { CredentialService } from "./credential-service.js";
import type { CredentialMutationGate } from "./credential-mutation-gate.js";
import { silentLogger } from "./logger.js";

export type RefreshOutcome =
  | {
      status: "updated";
      accountId: string;
      snapshot: UsageSnapshot;
      notifications: NotificationCandidate[];
    }
  | { status: "skipped"; accountId: string }
  | { status: "failed"; accountId: string; error: PublicErrorDto };

export type CredentialRefreshOutcome =
  | {
      status: "updated" | "unchanged";
      accountId: string;
      tokenExpiresAt: string | null;
    }
  | { status: "failed"; accountId: string; error: PublicErrorDto };

function notificationCandidates(snapshot: UsageSnapshot): NotificationCandidate[] {
  return snapshot.groups.flatMap(group =>
    group.quotas.flatMap(quota => {
      const remaining = quota.remainingPercentage;
      // unlimited 表按 100% 计（对齐 OmniRoute 展示口径），不参与低额告警。
      if (quota.unlimited || remaining === null || remaining > 20) return [];
      return [
        {
          accountId: snapshot.accountId,
          quotaKey: `${group.key}:${quota.key}`,
          displayName: quota.displayName,
          windowSeconds: quota.windowSeconds,
          level: remaining <= 5 ? "critical" : "warning",
          remainingPercentage: remaining,
          resetAt: quota.resetAt,
        } satisfies NotificationCandidate,
      ];
    }),
  );
}

// 旧数字计数及只读列表不能用于兑换。适配器仍需在真正消耗前复核。
function matchesResetSelection(
  credits: UsageSnapshot["resetCredits"] | undefined,
  request: ResetCreditRedemption,
): boolean {
  if (request.kind === "item") {
    return (
      credits?.kind === "itemized" &&
      credits.items.some(item => item.id === request.itemId)
    );
  }
  if (credits?.kind !== "aggregate") return false;
  return credits.totals.some(
    bucket =>
      bucket.total > 0 &&
      (request.type === undefined
        ? credits.totals.length === 1
        : request.type === bucket.type),
  );
}

export class RefreshCoordinator {
  private readonly inFlight = new Map<string, Promise<RefreshOutcome>>();
  private readonly credentialRefreshes = new Map<
    string,
    Promise<CredentialRefreshOutcome>
  >();
  private readonly operationTails = new Map<string, Promise<void>>();

  constructor(
    private readonly storage: StoragePort,
    private readonly vault: CredentialService,
    private readonly registry: ProviderRegistry,
    private readonly clock: ClockPort = { now: () => new Date() },
    private readonly logger: LoggerPort = silentLogger,
    private readonly mutations?: CredentialMutationGate,
  ) {}

  refresh(accountId: string): Promise<RefreshOutcome> {
    const running = this.inFlight.get(accountId);
    if (running) return running;
    const operation = this.serialize(accountId, () => this.run(accountId)).finally(() =>
      this.inFlight.delete(accountId),
    );
    this.inFlight.set(accountId, operation);
    return operation;
  }

  refreshCredentials(accountId: string): Promise<CredentialRefreshOutcome> {
    const running = this.credentialRefreshes.get(accountId);
    if (running) return running;
    const operation = this.serialize(accountId, () =>
      this.runCredentialRefresh(accountId),
    ).finally(() => this.credentialRefreshes.delete(accountId));
    this.credentialRefreshes.set(accountId, operation);
    return operation;
  }

  /** Account edits share the provider queue so a late refresh cannot restore a deleted account. */
  runAccountOperation<T>(accountId: string, operation: () => T | Promise<T>): Promise<T> {
    return this.serialize(accountId, async () => operation());
  }

  /** Serialize the check and write with account edits. Never replay a consumption on auth failure. */
  redeemResetCredit(
    accountId: string,
    request: ResetCreditRedemption,
    isVisible: () => boolean,
  ): Promise<void> {
    return this.runAccountOperation(accountId, async () => {
      const account = this.storage.accounts.get(accountId);
      if (!account) throw new AppError("validation", "Account does not exist");
      if (!isVisible() || !supportsSubscriptionUsage(account, this.registry)) {
        throw new AppError("permission", "此账号没有可用的订阅用量能力");
      }
      if (!account.enabled) throw new AppError("permission", "请先启用该账号再执行重置");
      const usage = this.registry.requireUsage(account.provider);
      const redeem = usage.redeemResetCard;
      if (!redeem) throw new AppError("validation", "该供应商暂不支持重置");
      if (
        !matchesResetSelection(
          this.storage.snapshots.get(accountId)?.resetCredits,
          request,
        )
      ) {
        throw new AppError("validation", "所选重置项已不可用，请刷新后确认");
      }
      await this.withCurrentCredential(
        account,
        envelope => redeem.call(usage, account, envelope, request),
        false,
        undefined,
        { retryOn: () => false },
      );
    });
  }

  async refreshAll(): Promise<RefreshOutcome[]> {
    return Promise.all(
      this.storage.accounts
        .list()
        .filter(account => supportsSubscriptionUsage(account, this.registry))
        .map(account => this.refresh(account.id)),
    );
  }

  private serialize<T>(accountId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.operationTails.get(accountId) ?? Promise.resolve();
    const guarded = () => (this.mutations ? this.mutations.run(operation) : operation());
    const result = previous.then(guarded, guarded);
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    this.operationTails.set(accountId, tail);
    void tail.finally(() => {
      if (this.operationTails.get(accountId) === tail)
        this.operationTails.delete(accountId);
    });
    return result;
  }

  private async runCredentialRefresh(
    accountId: string,
  ): Promise<CredentialRefreshOutcome> {
    const account = this.storage.accounts.get(accountId);
    if (!account) {
      return {
        status: "failed",
        accountId,
        error: toPublicError(new AppError("validation", "Account does not exist")),
      };
    }
    try {
      const refresh = this.registry.getRefreshAccount(account)?.refreshCredentials;
      if (!refresh) {
        throw new AppError(
          "validation",
          `该账号类型没有主动刷新协议：${account.provider}`,
        );
      }
      const refreshed = await this.refreshCredential(account, refresh, "manual");
      return {
        status: refreshed.changed ? "updated" : "unchanged",
        accountId,
        tokenExpiresAt: refreshed.envelope.expiresAt,
      };
    } catch (error) {
      if (error instanceof AppError && error.code === "secure-storage") {
        this.storage.accounts.setCredentialState(
          account.id,
          "locked",
          this.clock.now().toISOString(),
        );
      }
      return { status: "failed", accountId, error: toPublicError(error) };
    }
  }

  private async run(accountId: string): Promise<RefreshOutcome> {
    const started = this.clock.now().getTime();
    const account = this.storage.accounts.get(accountId);
    if (!account) {
      return {
        status: "failed",
        accountId,
        error: toPublicError(new AppError("validation", "Account does not exist")),
      };
    }
    if (!account.enabled || !supportsSubscriptionUsage(account, this.registry))
      return { status: "skipped", accountId };
    try {
      const usage = this.registry.requireUsage(account.provider);
      const snapshot = await this.withCurrentCredential(account, envelope =>
        usage.fetchUsage(account, envelope),
      );
      this.storage.transaction(() => {
        this.storage.snapshots.save(snapshot);
        this.storage.accounts.setCredentialState(
          account.id,
          "available",
          snapshot.fetchedAt,
        );
      });
      this.logger.info("Account usage refreshed", {
        provider: account.provider,
        account: account.maskedIdentifier,
        stage: "usage",
        durationMs: this.clock.now().getTime() - started,
      });
      return {
        status: "updated",
        accountId,
        snapshot,
        notifications: notificationCandidates(snapshot),
      };
    } catch (error) {
      if (error instanceof AppError && error.code === "secure-storage") {
        this.storage.accounts.setCredentialState(
          account.id,
          "locked",
          this.clock.now().toISOString(),
        );
      }
      const publicError = toPublicError(error);
      this.logger.error("Account refresh failed", {
        provider: account.provider,
        account: account.maskedIdentifier,
        stage: "usage",
        durationMs: this.clock.now().getTime() - started,
        code: publicError.code,
      });
      return { status: "failed", accountId, error: publicError };
    }
  }

  /** Only rotations take the per-account queue. Directory reads and model calls may overlap an edit. */
  withModelCredential<T>(
    account: Account,
    operation: (envelope: CredentialEnvelope) => Promise<T>,
    beforeRefresh?: (envelope: CredentialEnvelope) => void,
    options?: { readonly retryOn?: (error: unknown) => boolean },
  ): Promise<T> {
    return this.withCurrentCredential(account, operation, true, beforeRefresh, options);
  }

  private async withCurrentCredential<T>(
    account: Account,
    operation: (envelope: CredentialEnvelope) => Promise<T>,
    queueRefresh = false,
    beforeRefresh?: (envelope: CredentialEnvelope) => void,
    options?: { readonly retryOn?: (error: unknown) => boolean },
  ): Promise<T> {
    const capability = this.registry.getRefreshAccount(account);
    const refresh = capability?.refreshCredentials;
    const currentEnvelope = () =>
      this.vault.loadCurrent?.(account.id) ?? this.vault.load(account.id);
    if (!refresh)
      return operation(
        await (queueRefresh ? currentEnvelope() : this.vault.load(account.id)),
      );
    // A rejected native selection must not initiate an upstream credential refresh.
    if (beforeRefresh) beforeRefresh(await currentEnvelope());
    const rotate = (
      reason: "usage" | "authentication",
      canUseCurrent?: (a: Account, e: CredentialEnvelope) => boolean,
    ) => {
      const run = () => this.refreshCredential(account, refresh, reason, canUseCurrent);
      return queueRefresh ? this.serialize(account.id, run) : run();
    };
    const current = await rotate("usage", capability.canUseCurrentCredentials);
    try {
      return await operation(queueRefresh ? await currentEnvelope() : current.envelope);
    } catch (error) {
      if (
        !(error instanceof AppError) ||
        error.code !== "authentication" ||
        (options?.retryOn && !options.retryOn(error))
      ) {
        throw error;
      }
      const rejected = current.envelope.secrets.accessToken;
      const recovered = await rotate(
        "authentication",
        rejected
          ? (_account, envelope) =>
              !!envelope.secrets.accessToken && envelope.secrets.accessToken !== rejected
          : undefined,
      );
      return operation(queueRefresh ? await currentEnvelope() : recovered.envelope);
    }
  }

  private async refreshCredential(
    account: Account,
    refresh: (
      account: Account,
      envelope: CredentialEnvelope,
      options: { force: boolean },
    ) => Promise<CredentialRefreshResult>,
    reason: "manual" | "usage" | "authentication",
    canUseCurrent?: (account: Account, envelope: CredentialEnvelope) => boolean,
  ): Promise<CredentialRefreshResult> {
    const force = reason !== "usage";
    if (this.vault.refresh) {
      return this.vault.refresh(
        account,
        (envelope, currentAccount) => refresh(currentAccount, envelope, { force }),
        { canUseCurrent, requestedByUser: reason === "manual" },
      );
    }
    const current = await this.vault.load(account.id);
    const result = await refresh(account, current, { force });
    if (result.changed) await this.persistCredentials(account, result.envelope);
    return result;
  }

  private async persistCredentials(
    account: Account,
    envelope: CredentialEnvelope,
  ): Promise<void> {
    const timestamp = this.clock.now().toISOString();
    await this.vault.saveAccount(
      { ...account, credentialState: "available", updatedAt: timestamp },
      envelope,
    );
  }
}
