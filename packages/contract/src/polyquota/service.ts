import type {
  ICommonProductService,
  ServiceResult,
  ResetCreditRedemption,
} from "../common/index.js";
import type { UsageAnalyticsRequest, UsageAnalyticsResult } from "./dto/analytics.js";
import type { Settings } from "./dto/settings.js";
import type {
  PublicSystemStatus,
  PublicUsagePlanDetail,
  RedeemResetCreditOutcomeDto,
  RefreshBatchOutcomeDto,
  RefreshOutcomeDto,
} from "./dto/operations.js";
import type { PolyQuotaChangedEvent, PolyQuotaSnapshot } from "./dto/snapshot.js";

export interface IPolyQuotaProductService {
  getSnapshot(): Promise<ServiceResult<PolyQuotaSnapshot>>;
  subscribe(listener: (event: PolyQuotaChangedEvent) => void): () => void;
  refreshAccount(accountId: string): Promise<ServiceResult<RefreshOutcomeDto>>;
  refreshAll(): Promise<ServiceResult<RefreshBatchOutcomeDto>>;
  /** 档位标签点击时按需拉取的解析明细；账号不存在或无快照返回 `null`。 */
  getUsagePlanDetail(
    accountId: string,
  ): Promise<ServiceResult<PublicUsagePlanDetail | null>>;
  /** 按需查询账号的历史用量分析数据（只读，不修改额度快照）。 */
  queryUsageAnalytics(
    request: UsageAnalyticsRequest,
    signal?: AbortSignal,
  ): Promise<ServiceResult<UsageAnalyticsResult>>;
  redeemResetCredit(
    accountId: string,
    redemption: ResetCreditRedemption,
  ): Promise<ServiceResult<RedeemResetCreditOutcomeDto>>;
  saveSettings(settings: Settings): Promise<ServiceResult<void>>;
  getSystemStatus(): Promise<ServiceResult<PublicSystemStatus>>;
}

export interface IPolyQuotaService
  extends ICommonProductService,
    IPolyQuotaProductService {}
