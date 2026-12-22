import type { PublicAccount, PublicProviderDescriptor, PublicUsage } from "./models";
import { accountPresentation } from "./presentation";

/** 用量页筛选与排序：纯展示逻辑，不改变快照、评分或刷新范围。 */
export type UsageStatusFilter = "all" | "enabled" | "disabled";
export type UsageSortOrder = "default" | "remaining" | "provider";

export interface UsageFilterState {
  status: UsageStatusFilter;
  /** 选中的 offering id；空数组表示不过滤供应商。 */
  offerings: readonly string[];
  sort: UsageSortOrder;
}

export interface ProviderFilterOption {
  value: string;
  label: string;
  icon: string | null;
  count: number;
}

/** 与单卡三档配色一致：剩余不高于 20% 视为告警（红色），20%–50% 视为需关注（黄色）。 */
export const ALERT_THRESHOLD = 20;
export const ATTENTION_THRESHOLD = 50;

export function defaultUsageFilter(): UsageFilterState {
  return { status: "enabled", offerings: [], sort: "default" };
}

export function accountsByStatus(
  accounts: readonly PublicAccount[],
  status: UsageStatusFilter,
): PublicAccount[] {
  if (status === "all") return [...accounts];
  const expected = status === "enabled";
  return accounts.filter(account => account.enabled === expected);
}

export function statusCounts(accounts: readonly PublicAccount[]) {
  const enabled = accounts.filter(account => account.enabled).length;
  return { all: accounts.length, enabled, disabled: accounts.length - enabled };
}

/** 按 offering 聚合当前启用状态范围内的供应商，顺序跟随账号首次出现的顺序。 */
export function providerFilterOptions(
  accounts: readonly PublicAccount[],
  providers?: readonly PublicProviderDescriptor[],
  status: UsageStatusFilter = "all",
): ProviderFilterOption[] {
  const options = new Map<string, ProviderFilterOption>();
  for (const account of accountsByStatus(accounts, status)) {
    const existing = options.get(account.offeringId);
    if (existing) {
      existing.count += 1;
      continue;
    }
    const presentation = accountPresentation(account, providers);
    options.set(account.offeringId, {
      value: account.offeringId,
      label: presentation.name,
      icon: presentation.icon ?? null,
      count: 1,
    });
  }
  return [...options.values()];
}

/** 丢弃当前启用状态范围内不存在的供应商选择，避免残留无法取消的隐形条件。 */
export function activeOfferings(
  filter: UsageFilterState,
  accounts: readonly PublicAccount[],
): string[] {
  const known = new Set(
    accountsByStatus(accounts, filter.status).map(account => account.offeringId),
  );
  return filter.offerings.filter(offering => known.has(offering));
}

export function isFilterActive(
  filter: UsageFilterState,
  accounts: readonly PublicAccount[],
) {
  return filter.status !== "all" || activeOfferings(filter, accounts).length > 0;
}

function remainingOf(usage: PublicUsage | null | undefined): number {
  return usage?.overallRemainingPercentage ?? Number.POSITIVE_INFINITY;
}

export function visibleAccounts(
  accounts: readonly PublicAccount[],
  usage: Readonly<Record<string, PublicUsage | null>>,
  filter: UsageFilterState,
  providers?: readonly PublicProviderDescriptor[],
): PublicAccount[] {
  const statusScoped = accountsByStatus(accounts, filter.status);
  const offerings = new Set(activeOfferings(filter, accounts));
  const list =
    offerings.size === 0
      ? statusScoped
      : statusScoped.filter(account => offerings.has(account.offeringId));
  if (filter.sort === "remaining") {
    // 停用账号的读数不再更新，排在启用账号之后；无读数的排在各自分段末尾。
    return list.sort(
      (left, right) =>
        Number(!left.enabled) - Number(!right.enabled) ||
        remainingOf(usage[left.id]) - remainingOf(usage[right.id]),
    );
  }
  if (filter.sort === "provider") {
    const names = new Map(
      list.map(account => [account.id, accountPresentation(account, providers).name]),
    );
    return list.sort((left, right) =>
      (names.get(left.id) ?? "").localeCompare(names.get(right.id) ?? "", "zh-CN"),
    );
  }
  return list;
}

/** 需关注（黄色）：已启用且单卡加权剩余在 (20%, 50%] 区间内的账号数。 */
export function attentionCount(
  accounts: readonly PublicAccount[],
  usage: Readonly<Record<string, PublicUsage | null>>,
): number {
  return accounts.filter(account => {
    const remaining = usage[account.id]?.overallRemainingPercentage;
    return (
      account.enabled &&
      remaining != null &&
      remaining > ALERT_THRESHOLD &&
      remaining <= ATTENTION_THRESHOLD
    );
  }).length;
}

/** 告警（红色）：已启用且单卡加权剩余不高于 20% 的账号数。 */
export function alertCount(
  accounts: readonly PublicAccount[],
  usage: Readonly<Record<string, PublicUsage | null>>,
): number {
  return accounts.filter(account => {
    const remaining = usage[account.id]?.overallRemainingPercentage;
    return account.enabled && remaining != null && remaining <= ALERT_THRESHOLD;
  }).length;
}
