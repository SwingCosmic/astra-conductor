import type { PublicError } from "../../common/dto/errors.js";
import type { PublicUsage, ResetCreditRedemption } from "../../common/dto/usage.js";
import type { PolyQuotaProxyMode } from "../vocabularies.js";

export type RefreshOutcomeDto =
  | { status: "updated"; accountId: string; snapshot: PublicUsage }
  | { status: "skipped"; accountId: string }
  | { status: "failed"; accountId: string; error: PublicError };

export interface RefreshBatchOutcomeDto {
  source: "manual" | "tray" | "automatic";
  outcomes: RefreshOutcomeDto[];
}

export interface RedeemResetCreditRequest {
  accountId: string;
  redemption: ResetCreditRedemption;
}

export interface RedeemResetCreditOutcomeDto {
  status: "redeemed";
  accountId: string;
  refreshStatus: RefreshOutcomeDto["status"];
  remainingResetCredits: number | null;
}

/**
 * 订阅档位解析明细：点击档位标签时按需拉取（不随快照下发，避免撑大常驻
 * DTO）。展示原始标识与原始名称，供档位漂移排查与样本收集。
 */
export interface PublicUsagePlanDetail {
  accountId: string;
  provider: string;
  offeringId: string;
  /** 上游原始 plan 标识（目录匹配输入）。 */
  plan: string;
  /** 上游原始展示名（叶子附带时），与原始标识可能不同。 */
  rawPlanLabel: string | null;
  /** 目录解析结果；`null` 即未识别档位。 */
  planKey: string | null;
  /** 目录条目展示名；未识别档位为 `null`。 */
  planDisplayName: string | null;
  planLegacy: boolean;
  /** 目录倍率；未识别档位按默认档（与聚合口径一致）。 */
  multiplier: number | null;
  /** 快照生成时间；无快照时为 `null`。 */
  fetchedAt: string | null;
}

export type PublicOperationKind =
  | "refresh-account"
  | "refresh-all"
  | "refresh-credentials"
  | "use-reset-credit"
  | "auth";

export interface PublicOperationState {
  id: string;
  kind: PublicOperationKind;
  status: "running" | "waiting-for-user";
  accountId: string | null;
  source: "manual" | "tray" | "automatic" | null;
  startedAt: string;
}

export interface PublicRefreshBatchSummary {
  source: "manual" | "tray" | "automatic";
  succeeded: number;
  skipped: number;
  failed: number;
  error: PublicError | null;
}

export interface PublicRefreshSchedulerState {
  status: "disabled" | "waiting" | "running" | "stopped";
  intervalMinutes: number;
  nextRunAt: string | null;
  lastRunStartedAt: string | null;
  lastRunFinishedAt: string | null;
  lastResult: PublicRefreshBatchSummary | null;
}

export interface PublicSystemStatus {
  proxyMode: PolyQuotaProxyMode;
  proxyAddress: string | null;
}
