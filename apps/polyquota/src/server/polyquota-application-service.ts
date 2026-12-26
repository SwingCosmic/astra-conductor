import { createHash, randomUUID } from "node:crypto";
import {
  POLYQUOTA_SCHEMA_VERSION,
  type AnalyticsEntry,
  type AnalyticsFilterSelection,
  type AnalyticsSelection,
  type AnalyticsWindow,
  type AuthStartResult,
  type Choice,
  type CredentialRefreshOutcomeDto,
  type Dimension,
  type PolyQuotaChangedEvent,
  type PolyQuotaChangeReason,
  type PolyQuotaSnapshot,
  type PublicAccount,
  type PublicAuthSession,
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
  type UsageAnalyticsRequest,
  type UsageAnalyticsResult,
} from "@astra-conductor/contract/polyquota";
import {
  AppError,
  ResetCreditRedemptionError,
  computeCompositeRemaining,
  computeTokenExpiryWarningAt,
  matchOfferingPlan,
  planMultiplier,
  supportsSubscriptionUsage,
  toPublicAccount,
  toPublicProviderDescriptor,
  toPublicUsage,
  validateAnalyticsDefinition,
  validateAnalyticsQueryRange,
  validateResolvedAnalyticsDimensionOptions,
  type Account,
  type AnalyticsDefinition,
  type AuthCoordinator,
  type CredentialMutationGate,
  type CredentialRefreshOutcome,
  type CredentialService,
  type ProviderRegistry,
  type RefreshCoordinator,
  type RefreshOutcome,
  type ResolvedAnalyticsQuery,
  type ResolvedAnalyticsWindow,
  type StoragePort,
  type UsageAnalyticsQueryOptions,
  type UsageSnapshot,
} from "@astra-conductor/core/internal";
import type { PollingService } from "./polling-service.js";
import type { RefreshScheduler, RefreshSource } from "./refresh-scheduler.js";

export interface PolyQuotaApplicationServiceOptions {
  publishChanged: (event: PolyQuotaChangedEvent) => void;
  detectProxyStatus: () => Promise<PublicSystemStatus>;
  /** 唯一的供应商注册表：目录投影、认证与重置机会分派全部经它解析。 */
  registry: ProviderRegistry;
  refresh?: RefreshCoordinator;
  mutations?: CredentialMutationGate;
  isShared?(): boolean;
  backendContextId?(): string;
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
  private lastBackendContextId: string | null = null;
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
    this.lastBackendContextId = this.getBackendContextId();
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
    this.abortUsageAnalytics();
    this.pendingReasons.clear();
  }

  getRevision(): number {
    return this.revision;
  }
  sharedAccountsChanged(): void {
    const nextContextId = this.getBackendContextId();
    if (this.lastBackendContextId !== nextContextId) {
      this.lastBackendContextId = nextContextId;
      this.abortUsageAnalytics();
    }
    this.commit(["accounts"]);
  }
  private getBackendContextId(): string {
    return (
      this.options.backendContextId?.() ??
      (this.options.isShared?.() ? "shared" : "private")
    );
  }
  private abortUsageAnalytics(accountId?: string): void {
    if (this.options.refresh) {
      this.options.refresh.abortUsageAnalytics(accountId);
    } else if (typeof this.polling.abortUsageAnalytics === "function") {
      this.polling.abortUsageAnalytics(accountId);
    }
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
    if (state.status === "completed" && state.target) {
      this.abortUsageAnalytics(state.target.accountId);
    }
    this.commit(["accounts", "operations"]);
    if (
      state.status === "completed" &&
      state.target &&
      state.account &&
      state.account.enabled &&
      !this.disposed &&
      this.options.visibleAccountIds?.()?.has(state.account.id) !== false &&
      supportsSubscriptionUsage(state.account, this.options.registry)
    ) {
      // 定向重新授权成功后触发一次去重额度刷新；刷新失败不回滚已提交的授权。
      void this.refreshAccount(state.account.id).catch(() => undefined);
    }
  }

  async getAuthSession(sessionId: string): Promise<PublicAuthSession> {
    const {
      account,
      target: _internalTarget,
      ...state
    } = this.auth.getSession(sessionId);
    return {
      ...state,
      ...(account ? { account: this.projectPublicAccount(account) } : {}),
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
      const contextId = this.getBackendContextId();
      const nowMs = this.now().getTime();
      const snapshotsByAccountId = new Map<string, UsageSnapshot | null>(
        accounts.map(account => [account.id, this.storage.snapshots.get(account.id)]),
      );
      const usageByAccountId = Object.fromEntries(
        accounts.map(account => {
          const snapshot = snapshotsByAccountId.get(account.id) ?? null;
          return [account.id, snapshot ? this.publicUsage(snapshot, account) : null];
        }),
      );
      const publicAccounts = accounts.map(account => this.projectPublicAccount(account));
      const analyticsByAccountId: Record<string, AnalyticsEntry> = {};
      for (let index = 0; index < accounts.length; index++) {
        const account = accounts[index]!;
        const publicAccount = publicAccounts[index]!;
        const entry = this.projectAnalyticsEntry(
          account,
          snapshotsByAccountId.get(account.id) ?? null,
          publicAccount.tokenExpiresAt,
          contextId,
          nowMs,
        );
        if (entry) analyticsByAccountId[account.id] = entry;
      }
      const settings = this.getSettings();
      const operations = [...this.operations.values()].sort(
        (left, right) =>
          left.startedAt.localeCompare(right.startedAt) ||
          left.id.localeCompare(right.id),
      );
      const scheduler = this.requireScheduler().getState();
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
        analyticsByAccountId,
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
    this.vault.invalidate?.(accountId);
    this.abortUsageAnalytics(accountId);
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

  /** 按需查询账号的历史用量分析数据（只读，不写入 UsageSnapshot，不触发额度刷新）。 */
  async queryUsageAnalytics(
    request: UsageAnalyticsRequest,
    signal?: AbortSignal,
  ): Promise<UsageAnalyticsResult> {
    return this.executeAnalyticsAttempt(request, signal, 0);
  }

  private async executeAnalyticsAttempt(
    request: UsageAnalyticsRequest,
    signal: AbortSignal | undefined,
    attempt: number,
  ): Promise<UsageAnalyticsResult> {
    if (signal?.aborted) {
      throw createAbortError(signal.reason);
    }
    const { account, definition, contextId } = this.requireAnalyticsTarget(
      request.accountId,
    );
    const expectedBinding = this.computeAnalyticsBinding(
      account,
      definition.version,
      contextId,
    );
    if (request.binding !== expectedBinding) {
      throw new AppError("stale-binding", "用量分析上下文已变更，请重新打开");
    }

    const nowMs = this.now().getTime();
    const resolved = await this.resolveAnalyticsSelection(
      definition,
      request.selection,
      nowMs,
      signal,
    );

    const queryKey = JSON.stringify([
      contextId,
      account.id,
      expectedBinding,
      resolved.query.viewId ?? null,
      resolved.query.window.windowId,
      resolved.query.window.grain,
      resolved.query.window.startMs,
      resolved.query.window.endMs,
      resolved.query.sectionWindows
        ? Object.entries(resolved.query.sectionWindows)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([sid, w]) => [sid, w.windowId, w.grain, w.startMs, w.endMs])
        : null,
      resolved.query.filters.map(f => [f.dimensionId, f.optionId]),
    ]);

    const queryOptions: UsageAnalyticsQueryOptions = {
      accountId: account.id,
      queryKey,
      query: resolved.query,
      signal,
      isAuthorized: () =>
        !this.disposed &&
        this.getBackendContextId() === contextId &&
        this.options.visibleAccountIds?.()?.has(account.id) !== false,
    };

    const data = this.options.refresh
      ? await this.options.refresh.queryUsageAnalytics(queryOptions)
      : await this.polling.queryUsageAnalytics(queryOptions);

    if (signal?.aborted) {
      throw createAbortError(signal.reason);
    }

    // 返回前复核上下文、可见性、能力与绑定；若仅因凭据轮换引起 binding 变化，最多自动重查一次。
    const postContextId = this.getBackendContextId();
    if (postContextId !== contextId) {
      throw new AppError("stale-context", "账号存储上下文已变更，请重新打开");
    }
    if (this.options.visibleAccountIds?.()?.has(account.id) === false) {
      throw new AppError("access-denied", "当前账号已失去访问权限");
    }
    const postAccount = this.storage.accounts.get(account.id);
    if (
      !postAccount ||
      !postAccount.enabled ||
      !supportsSubscriptionUsage(postAccount, this.options.registry)
    ) {
      throw new AppError("stale-binding", "账号状态已变更，请重新打开");
    }
    const postAnalytics = this.options.registry.getUsage(postAccount.provider)?.analytics;
    const postDefinition = postAnalytics?.describe(
      postAccount,
      this.storage.snapshots.get(postAccount.id),
    );
    if (!postDefinition) {
      throw new AppError("capability-unavailable", "当前账号已不再支持用量分析");
    }
    validateAnalyticsDefinition(postDefinition);
    const postBinding = this.computeAnalyticsBinding(
      postAccount,
      postDefinition.version,
      postContextId,
    );
    if (postBinding !== expectedBinding) {
      if (attempt === 0 && postDefinition.version === definition.version) {
        return this.executeAnalyticsAttempt(
          { ...request, binding: postBinding },
          signal,
          1,
        );
      }
      throw new AppError("stale-binding", "凭据或分析上下文已变更，请重新打开");
    }

    return {
      ...data,
      accountId: postAccount.id,
      binding: postBinding,
      fetchedAt: this.now().toISOString(),
      timeZone: definition.timeZone,
      selection: resolved.selection,
      ...(definition.views?.length
        ? { views: definition.views.map(({ id, label }) => ({ id, label })) }
        : {}),
      windows: resolved.windows,
      dimensions: resolved.dimensions,
    };
  }

  private computeAnalyticsBinding(
    account: Account,
    definitionVersion: string,
    contextId: string,
  ): string {
    const recordRevision = this.vault.recordRevision?.(account.id) ?? account.updatedAt;
    const digest = createHash("sha256")
      .update(
        JSON.stringify([
          this.instanceId,
          contextId,
          account.id,
          recordRevision,
          definitionVersion,
        ]),
      )
      .digest("base64url")
      .slice(0, 32);
    return `ua1:${digest}`;
  }

  private projectAnalyticsEntry(
    account: Account,
    snapshot: UsageSnapshot | null,
    tokenExpiresAt: string | null,
    contextId: string,
    nowMs: number,
  ): AnalyticsEntry | null {
    const analytics = this.options.registry.getUsage(account.provider)?.analytics;
    if (!analytics) return null;
    const definition = analytics.describe(account, snapshot);
    if (!definition) return null;
    try {
      validateAnalyticsDefinition(definition);
    } catch {
      return null;
    }
    const binding = this.computeAnalyticsBinding(account, definition.version, contextId);
    if (!account.enabled) {
      return {
        binding,
        availability: {
          state: "disabled",
          reason: "账号已停用，请先启用后再查看用量详情",
        },
      };
    }
    if (account.credentialState === "locked") {
      return {
        binding,
        availability: {
          state: "disabled",
          reason: "账号凭据已锁定，请先恢复凭据访问",
        },
      };
    }
    if (account.credentialState === "missing") {
      return {
        binding,
        availability: {
          state: "disabled",
          reason: "账号凭据缺失，请重新授权",
        },
      };
    }
    if (tokenExpiresAt !== null) {
      const expiresMs = Date.parse(tokenExpiresAt);
      if (Number.isFinite(expiresMs) && expiresMs <= nowMs) {
        return {
          binding,
          availability: {
            state: "disabled",
            reason: "管理登录已过期，请先重新授权",
          },
        };
      }
    }
    return { binding, availability: { state: "enabled" } };
  }

  private requireAnalyticsTarget(accountId: string): {
    account: Account;
    definition: AnalyticsDefinition;
    contextId: string;
  } {
    const contextId = this.getBackendContextId();
    if (this.options.visibleAccountIds?.()?.has(accountId) === false) {
      throw new AppError("access-denied", "当前账号不可访问");
    }
    const account = this.storage.accounts.get(accountId);
    if (!account) {
      throw new AppError("not-found", "账号不存在");
    }
    if (!supportsSubscriptionUsage(account, this.options.registry)) {
      throw new AppError("capability-unavailable", "此账号没有可用的订阅用量分析能力");
    }
    const analytics = this.options.registry.getUsage(account.provider)?.analytics;
    if (!analytics) {
      throw new AppError("capability-unavailable", "该供应商暂不支持用量分析");
    }
    const definition = analytics.describe(account, this.storage.snapshots.get(accountId));
    if (!definition) {
      throw new AppError("capability-unavailable", "当前账号暂无可用的用量分析能力");
    }
    validateAnalyticsDefinition(definition);
    if (!account.enabled) {
      throw new AppError("permission", "账号已停用，请先启用后再查看用量详情");
    }
    if (account.credentialState === "locked") {
      throw new AppError("secure-storage", "账号凭据已锁定，请先恢复凭据访问");
    }
    if (account.credentialState === "missing") {
      throw new AppError("authentication", "账号凭据缺失，请重新授权");
    }
    const tokenExpiresAt = this.vault.knownExpiry?.(account.id) ?? null;
    if (tokenExpiresAt !== null) {
      const expiresMs = Date.parse(tokenExpiresAt);
      if (Number.isFinite(expiresMs) && expiresMs <= this.now().getTime()) {
        throw new AppError("authentication", "管理登录已过期，请先重新授权");
      }
    }
    return { account, definition, contextId };
  }

  private async resolveAnalyticsSelection(
    definition: AnalyticsDefinition,
    submitted: AnalyticsSelection | null,
    nowMs: number,
    signal?: AbortSignal,
  ): Promise<{
    query: ResolvedAnalyticsQuery;
    selection: AnalyticsSelection;
    windows: AnalyticsWindow[];
    dimensions: Dimension[];
  }> {
    let viewId: string | undefined;
    if (definition.views?.length) {
      if (submitted === null) {
        viewId = definition.defaultViewId;
      } else {
        if (!submitted.viewId || !definition.views.some(v => v.id === submitted.viewId)) {
          throw new AppError("validation", "所选分析视角已失效或不存在");
        }
        viewId = submitted.viewId;
      }
    } else if (submitted?.viewId !== undefined) {
      throw new AppError("validation", "当前分析不支持视角切换");
    }

    const inView = (item: { viewIds?: string[] }) =>
      !item.viewIds || (viewId !== undefined && item.viewIds.includes(viewId));
    const activeWindows = definition.windows.filter(inView);
    const activeDimensions = definition.dimensions.filter(inView);
    const activeWindowById = new Map(activeWindows.map(win => [win.id, win] as const));

    let mainWindow: AnalyticsWindow | undefined;
    if (submitted === null) {
      const preferred = activeWindowById.get(definition.defaultWindowId);
      mainWindow =
        preferred && preferred.sectionId === undefined
          ? preferred
          : activeWindows.find(win => win.sectionId === undefined);
    } else {
      const candidate = activeWindowById.get(submitted.windowId);
      if (!candidate || candidate.sectionId !== undefined) {
        throw new AppError("validation", "所选时间窗口不可用或已失效");
      }
      mainWindow = candidate;
    }
    if (!mainWindow) {
      throw new AppError("upstream", "分析定义缺少可用的主时间窗口");
    }

    const sectionWindowsBySection = new Map<string, AnalyticsWindow[]>();
    for (const win of activeWindows) {
      if (win.sectionId === undefined) continue;
      const list = sectionWindowsBySection.get(win.sectionId) ?? [];
      list.push(win);
      sectionWindowsBySection.set(win.sectionId, list);
    }

    const selectedSectionWindowIds: Record<string, string> = {};
    if (submitted !== null && submitted.sectionWindowIds) {
      for (const [secId, secWinId] of Object.entries(submitted.sectionWindowIds)) {
        const candidate = activeWindowById.get(secWinId);
        if (!candidate || candidate.sectionId !== secId) {
          throw new AppError("validation", "所选分区时间窗口不可用或已失效");
        }
        selectedSectionWindowIds[secId] = secWinId;
      }
    }
    for (const [secId, secWindows] of sectionWindowsBySection.entries()) {
      if (selectedSectionWindowIds[secId] !== undefined) continue;
      const defaultId = definition.defaultSectionWindowIds?.[secId];
      const matched = defaultId
        ? secWindows.find(win => win.id === defaultId)
        : undefined;
      selectedSectionWindowIds[secId] = matched?.id ?? secWindows[0]!.id;
    }

    const allowedDimensionIds = new Set<string>(mainWindow.dimensionIds);
    for (const secWinId of Object.values(selectedSectionWindowIds)) {
      const secWin = activeWindowById.get(secWinId);
      if (secWin) {
        for (const dimId of secWin.dimensionIds) allowedDimensionIds.add(dimId);
      }
    }

    const submittedFilterByDim = new Map<string, string>();
    if (submitted !== null) {
      for (const filter of submitted.filters) {
        if (!allowedDimensionIds.has(filter.dimensionId)) {
          throw new AppError("validation", "当前时间窗口不支持所选筛选维度");
        }
        submittedFilterByDim.set(filter.dimensionId, filter.optionId);
      }
    }

    const resolvedDimensions: Dimension[] = [];
    const optionsByDimensionId = new Map<string, Choice[]>();
    const loadSignal = signal ?? new AbortController().signal;
    for (const dim of activeDimensions) {
      const hasSubmittedFilter = submittedFilterByDim.has(dim.id);
      const isRequired = dim.allowAll === false && allowedDimensionIds.has(dim.id);
      let options: Choice[];
      if (Array.isArray(dim.options)) {
        options = dim.options.map(({ id, label }) => ({ id, label }));
      } else {
        try {
          const loaded = await dim.options(
            { ...(viewId !== undefined ? { viewId } : {}) },
            loadSignal,
          );
          options = validateResolvedAnalyticsDimensionOptions(loaded);
        } catch (error) {
          if (signal?.aborted) throw createAbortError(signal.reason);
          if (hasSubmittedFilter || isRequired) {
            throw new AppError(
              "validation",
              "筛选选项目录暂不可用，请重新选择或清空筛选",
            );
          }
          options = [];
        }
      }
      optionsByDimensionId.set(dim.id, options);
      resolvedDimensions.push({
        id: dim.id,
        label: dim.label,
        options,
        ...(dim.allowAll !== undefined ? { allowAll: dim.allowAll } : {}),
        ...(dim.defaultOptionId !== undefined
          ? { defaultOptionId: dim.defaultOptionId }
          : {}),
        ...(dim.sectionId !== undefined ? { sectionId: dim.sectionId } : {}),
        ...(dim.viewIds !== undefined ? { viewIds: [...dim.viewIds] } : {}),
      });
    }

    const resolvedFilters: AnalyticsFilterSelection[] = [];
    for (const dim of activeDimensions) {
      if (!allowedDimensionIds.has(dim.id)) continue;
      const options = optionsByDimensionId.get(dim.id) ?? [];
      if (submitted === null) {
        if (dim.allowAll === false) {
          if (
            !dim.defaultOptionId ||
            !options.some(opt => opt.id === dim.defaultOptionId)
          ) {
            throw new AppError("upstream", "必选分析维度的默认选项不可用");
          }
          resolvedFilters.push({
            dimensionId: dim.id,
            optionId: dim.defaultOptionId,
          });
        }
      } else {
        const optionId = submittedFilterByDim.get(dim.id);
        if (optionId === undefined) {
          if (dim.allowAll === false) {
            throw new AppError("validation", `缺少必选筛选维度：${dim.label}`);
          }
        } else {
          if (!options.some(opt => opt.id === optionId)) {
            throw new AppError("validation", "所选筛选项已失效，请重新选择");
          }
          resolvedFilters.push({ dimensionId: dim.id, optionId });
        }
      }
    }
    resolvedFilters.sort((a, b) => a.dimensionId.localeCompare(b.dimensionId));

    const mainRange = definition.resolveRange(mainWindow.id, nowMs, viewId);
    validateAnalyticsQueryRange(mainRange, mainWindow.grain);
    const resolvedMainWindow: ResolvedAnalyticsWindow = {
      windowId: mainWindow.id,
      grain: mainWindow.grain,
      startMs: mainRange.startMs,
      endMs: mainRange.endMs,
    };

    const resolvedSectionWindows: Record<string, ResolvedAnalyticsWindow> = {};
    for (const [secId, secWinId] of Object.entries(selectedSectionWindowIds)) {
      const secWin = activeWindowById.get(secWinId)!;
      const range = definition.resolveRange(secWin.id, nowMs, viewId);
      validateAnalyticsQueryRange(range, secWin.grain);
      resolvedSectionWindows[secId] = {
        windowId: secWin.id,
        grain: secWin.grain,
        startMs: range.startMs,
        endMs: range.endMs,
      };
    }

    const hasSectionWindows = Object.keys(selectedSectionWindowIds).length > 0;
    const selection: AnalyticsSelection = {
      ...(viewId !== undefined ? { viewId } : {}),
      windowId: mainWindow.id,
      ...(hasSectionWindows ? { sectionWindowIds: selectedSectionWindowIds } : {}),
      filters: resolvedFilters,
    };
    const query: ResolvedAnalyticsQuery = {
      ...(viewId !== undefined ? { viewId } : {}),
      window: resolvedMainWindow,
      ...(hasSectionWindows ? { sectionWindows: resolvedSectionWindows } : {}),
      timeZone: definition.timeZone,
      filters: resolvedFilters,
    };

    return {
      query,
      selection,
      windows: activeWindows.map(win => ({
        id: win.id,
        label: win.label,
        grain: win.grain,
        dimensionIds: [...win.dimensionIds],
        ...(win.sectionId !== undefined ? { sectionId: win.sectionId } : {}),
        ...(win.viewIds !== undefined ? { viewIds: [...win.viewIds] } : {}),
      })),
      dimensions: resolvedDimensions,
    };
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
        const account = this.projectPublicAccount(result.account);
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
      return this.projectPublicAccount(account);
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

  private projectPublicAccount(account: Account): PublicAccount {
    const tokenExpiresAt = this.vault.knownExpiry?.(account.id) ?? null;
    const accountCapability = this.options.registry.getAccount(account.provider);
    const tokenExpiryWarningAt = computeTokenExpiryWarningAt(
      tokenExpiresAt,
      accountCapability?.expiryWarningLeadMs,
    );
    return toPublicAccount(account, tokenExpiresAt, {
      tokenExpiryWarningAt,
    });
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

function createAbortError(reason?: unknown): Error {
  if (reason instanceof Error) return reason;
  const error = new Error(
    typeof reason === "string" ? reason : "The operation was aborted",
  );
  error.name = "AbortError";
  return error;
}
