import {
  DEFAULT_APPEARANCE_PREFERENCE,
  type AppearancePreference,
  type IAppearanceService,
  type IProviderService,
  type ICredentialManagementService,
  type ProviderManagementSnapshot,
  type StartAuthRequest,
} from "@astra-conductor/contract/common";
import {
  POLYQUOTA_SCHEMA_VERSION,
  type IPolyQuotaService,
  type PolyQuotaChangeReason,
  type PolyQuotaChangedEvent,
  type PolyQuotaSnapshot,
  type ServiceResult,
  type UsageAnalyticsRequest,
  type UsageAnalyticsResult,
} from "@astra-conductor/contract/polyquota";
import { consumeDemoResetCredit, createDemoSnapshot } from "../fixtures/demo-snapshot";
import {
  buildQwenDemoAnalytics,
  buildZCodeDemoAnalytics,
} from "../fixtures/demo-analytics";

export type { IPolyQuotaService } from "@astra-conductor/contract/polyquota";

const unavailableError = {
  code: "service-unavailable",
  message: "桌面功能仅在 PolyQuota Electron 应用中可用",
  retryable: false,
} as const;

function unavailable<T>(): Promise<ServiceResult<T>> {
  return Promise.resolve({ ok: false, error: unavailableError });
}

/** 快照是纯 JSON DTO，深拷贝走 JSON 往返即可，内部状态不被调用方篡改。 */
function cloneSnapshot(snapshot: PolyQuotaSnapshot): PolyQuotaSnapshot {
  return JSON.parse(JSON.stringify(snapshot)) as PolyQuotaSnapshot;
}

/**
 * 显式演示入口服务：返回覆盖每个供应商与多种展示场景的
 * 综合演示数据（见 fixtures/demo-snapshot.ts），便于在纯浏览器里排查
 * UI 交互。用量卡片的交互全部可用且不报"仅桌面可用"：
 * - 启停账号直接修改演示数据并广播变更；
 * - 使用重置卡模拟兑换成功：移除对应的演示重置机会并把用量回满；
 * - 刷新（单账号 / 全部）不接上游，返回无效果的成功（skipped），数据保持原样。
 * 其余写操作（删除账号、刷新令牌、认证、保存设置）仍报告不可用。
 */
export class EmptyPolyQuotaService implements IPolyQuotaService {
  private appearancePreference: AppearancePreference = {
    ...DEFAULT_APPEARANCE_PREFERENCE,
  };
  readonly appearance: IAppearanceService = {
    getPreference: () =>
      Promise.resolve({ ok: true, value: { ...this.appearancePreference } }),
    savePreference: preference => {
      this.appearancePreference = { ...preference };
      return Promise.resolve({ ok: true, value: { ...this.appearancePreference } });
    },
  };
  readonly providers: IProviderService = {
    getConnection: unavailable,
    createConnection: unavailable,
    editConnection: unavailable,
    getSnapshot: async () => {
      const result = await this.getSnapshot();
      if (!result.ok) return result;
      const { instanceId, revision, generatedAt, providers, accounts } = result.value;
      const value: ProviderManagementSnapshot = {
        schemaVersion: 1,
        instanceId,
        revision,
        generatedAt,
        providers,
        accounts,
        stamp: { instanceId, revision, scope: "providers" },
        backend: { contextId: "demo", selected: "private", active: "private" },
        connections: accounts.map(account => ({
          accountId: account.id,
          providerId: account.provider,
          offeringId: account.offeringId,
          displayName: account.displayName,
          recordRevision: account.updatedAt,
          routes: null,
          actions: {
            refreshCredentials: {
              state:
                account.authMethod === "api-key" || account.authMethod === "cli-import"
                  ? "hidden"
                  : "enabled",
            },
          },
        })),
        actions: {
          startAuth: { state: "enabled" },
          setAccountEnabled: { state: "enabled" },
          renameAccount: { state: "enabled" },
          deleteAccount: { state: "enabled" },
          refreshCredentials: { state: "enabled" },
        },
      };
      return { ok: true, value };
    },
    subscribe: listener => this.subscribe(listener),
    setAccountEnabled: (id, enabled) => this.setAccountEnabled(id, enabled),
    renameAccount: (id, displayName) => this.renameAccount(id, displayName),
    deleteAccount: id => this.deleteAccount(id),
    refreshCredentials: id => this.refreshCredentials(id),
    startAuth: request => this.startAuth(request),
    getAuthSession: id => this.getAuthSession(id),
    finishAuth: id => this.finishAuth(id),
    cancelAuth: id => this.cancelAuth(id),
  };
  readonly credentials: ICredentialManagementService = {
    getStatus: unavailable,
    selectDirectory: unavailable,
    adoptVault: unavailable,
    checkRelease: unavailable,
    setReleaseAuth: unavailable,
    installRelease: unavailable,
    install: unavailable,
    uninstall: unavailable,
    exportCredentials: unavailable,
    acknowledgeDelivery: unavailable,
    cancel: unavailable,
    cancelExport: unavailable,
    clearExportTarget: unavailable,
    resumeExport: unavailable,
    restartExport: unavailable,
    enableShared: unavailable,
    switchToPrivate: unavailable,
    relocate: unavailable,
    returnToPrivate: unavailable,
    rejoinShared: unavailable,
    verifyImport: unavailable,
    confirmImport: unavailable,
    cancelPreview: unavailable,
    retry: unavailable,
    subscribe: () => () => {},
  };
  waitForEvents(): Promise<ServiceResult<void>> {
    return Promise.resolve({ ok: true, value: undefined });
  }
  dispose(): void {
    this.listeners.clear();
  }

  private snapshot: PolyQuotaSnapshot = createDemoSnapshot();
  private readonly listeners = new Set<Parameters<IPolyQuotaService["subscribe"]>[0]>();

  getSnapshot(): Promise<ServiceResult<PolyQuotaSnapshot>> {
    return Promise.resolve({ ok: true, value: cloneSnapshot(this.snapshot) });
  }

  subscribe(listener: Parameters<IPolyQuotaService["subscribe"]>[0]): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** 演示数据变更的统一收口：递增 revision、刷新生成时间并广播事件。 */
  private commit(reasons: readonly PolyQuotaChangeReason[]): void {
    this.snapshot.revision += 1;
    this.snapshot.generatedAt = new Date().toISOString();
    const event: PolyQuotaChangedEvent = {
      schemaVersion: POLYQUOTA_SCHEMA_VERSION,
      instanceId: "test-instance",
      revision: this.snapshot.revision,
      reasons: [...reasons],
      occurredAt: new Date().toISOString(),
    };
    for (const listener of this.listeners) listener(event);
  }

  setAccountEnabled(accountId: string, enabled: boolean): Promise<ServiceResult<void>> {
    const account = this.snapshot.accounts.find(item => item.id === accountId);
    if (!account) {
      return Promise.resolve({
        ok: false,
        error: {
          code: "validation",
          message: "演示数据中不存在该账号",
          retryable: false,
        },
      });
    }
    if (account.enabled !== enabled) {
      account.enabled = enabled;
      account.updatedAt = new Date().toISOString();
      this.commit(["accounts"]);
    }
    return Promise.resolve({ ok: true, value: undefined });
  }

  renameAccount(accountId: string, displayName: string): Promise<ServiceResult<void>> {
    const account = this.snapshot.accounts.find(item => item.id === accountId);
    if (!account) {
      return Promise.resolve({
        ok: false,
        error: {
          code: "validation",
          message: "演示数据中不存在该账号",
          retryable: false,
        },
      });
    }
    const trimmed = displayName.trim();
    const custom = trimmed.length > 0;
    const nextName = custom ? trimmed : account.maskedIdentifier;
    const nextMetadata = { ...account.publicMetadata };
    if (custom) nextMetadata.customDisplayName = true;
    else delete nextMetadata.customDisplayName;
    account.displayName = nextName;
    account.publicMetadata = nextMetadata;
    account.updatedAt = new Date().toISOString();
    this.commit(["accounts"]);
    return Promise.resolve({ ok: true, value: undefined });
  }

  /** 演示数据不接上游：刷新返回 skipped 的成功结果，数据保持原样。 */
  refreshAccount(accountId: string): ReturnType<IPolyQuotaService["refreshAccount"]> {
    return Promise.resolve({ ok: true, value: { status: "skipped", accountId } });
  }

  refreshAll(): ReturnType<IPolyQuotaService["refreshAll"]> {
    return Promise.resolve({ ok: true, value: { source: "manual", outcomes: [] } });
  }

  /** 演示数据按账号夹具返回千问与 ZCode 两种形态的分析结果。 */
  queryUsageAnalytics(
    request: UsageAnalyticsRequest,
    signal?: AbortSignal,
  ): Promise<ServiceResult<UsageAnalyticsResult>> {
    if (signal?.aborted) {
      return Promise.resolve({
        ok: false,
        error: { code: "aborted", message: "请求已取消", retryable: false },
      });
    }
    const entry = this.snapshot.analyticsByAccountId[request.accountId];
    if (!entry) {
      return Promise.resolve({
        ok: false,
        error: {
          code: "capability-unavailable",
          message: "该账号不支持用量分析",
          retryable: false,
        },
      });
    }
    if (entry.availability.state === "disabled") {
      return Promise.resolve({
        ok: false,
        error: {
          code: "validation",
          message: entry.availability.reason,
          retryable: false,
        },
      });
    }
    if (entry.binding !== request.binding) {
      return Promise.resolve({
        ok: false,
        error: {
          code: "stale-binding",
          message: "分析入口已更新，请重新拉取",
          retryable: true,
        },
      });
    }
    if (request.accountId === "demo-qwen") {
      return Promise.resolve({ ok: true, value: buildQwenDemoAnalytics(request) });
    }
    if (request.accountId === "demo-bigmodel-pro") {
      return Promise.resolve({ ok: true, value: buildZCodeDemoAnalytics(request) });
    }
    return Promise.resolve({
      ok: false,
      error: {
        code: "capability-unavailable",
        message: "该账号暂无演示分析数据",
        retryable: false,
      },
    });
  }

  /** 演示数据没有目录：倍率无法计算落 `null`，其余字段从演示快照直接投影。 */
  getUsagePlanDetail(
    accountId: string,
  ): ReturnType<IPolyQuotaService["getUsagePlanDetail"]> {
    const account = this.snapshot.accounts.find(item => item.id === accountId);
    const usage = this.snapshot.usageByAccountId[accountId];
    if (!account || !usage) return Promise.resolve({ ok: true, value: null });
    return Promise.resolve({
      ok: true,
      value: {
        accountId,
        provider: account.provider,
        offeringId: account.offeringId,
        plan: usage.plan,
        rawPlanLabel: null,
        planKey: usage.planKey,
        planDisplayName: usage.planKey ? usage.planLabel : null,
        planLegacy: usage.planLegacy === true,
        multiplier: null,
        fetchedAt: usage.fetchedAt,
      },
    });
  }

  redeemResetCredit(
    accountId: string,
    redemption: Parameters<IPolyQuotaService["redeemResetCredit"]>[1],
  ): ReturnType<IPolyQuotaService["redeemResetCredit"]> {
    const outcome = consumeDemoResetCredit(this.snapshot, accountId, redemption);
    if (!outcome) {
      return Promise.resolve({
        ok: false,
        error: {
          code: "validation",
          message: "演示数据中没有匹配的重置项",
          retryable: false,
        },
      });
    }
    this.commit(["usage"]);
    return Promise.resolve({
      ok: true,
      value: {
        status: "redeemed",
        accountId,
        refreshStatus: "updated",
        remainingResetCredits: outcome.remainingResetCredits,
      },
    });
  }

  deleteAccount(_id: string): Promise<ServiceResult<void>> {
    return unavailable();
  }

  refreshCredentials(_id: string): ReturnType<IProviderService["refreshCredentials"]> {
    return unavailable();
  }

  startAuth(_request: StartAuthRequest): ReturnType<IProviderService["startAuth"]> {
    return unavailable();
  }

  getAuthSession(_id: string): ReturnType<IProviderService["getAuthSession"]> {
    return unavailable();
  }

  finishAuth(_id: string): ReturnType<IProviderService["finishAuth"]> {
    return unavailable();
  }

  cancelAuth(_id: string): Promise<ServiceResult<void>> {
    return unavailable();
  }

  saveSettings(): Promise<ServiceResult<void>> {
    return unavailable();
  }

  getSystemStatus(): ReturnType<IPolyQuotaService["getSystemStatus"]> {
    return Promise.resolve({
      ok: true,
      value: { proxyMode: "direct", proxyAddress: null },
    });
  }
}
