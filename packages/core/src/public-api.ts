import type { PublicAccount, PublicUsage } from "@astra-conductor/contract/common";
import { computeAccountOverallRemaining } from "./composite-remaining.js";
import type { Account, UsageSnapshot } from "./models.js";
import { matchOfferingPlan, resolveAuthMethodLabel } from "./providers/catalog.js";
import { isCustomProviderId } from "./providers/model-policy.js";

export function toPublicAccount(
  account: Account,
  tokenExpiresAt: string | null = null,
  options?: { isCustom?: boolean; authMethodLabel?: string },
): PublicAccount {
  return {
    id: account.id,
    provider: account.provider,
    offeringId: account.offeringId,
    authMethod: account.authMethod,
    isCustom: options?.isCustom ?? isCustomProviderId(account.provider),
    authMethodLabel: options?.authMethodLabel ?? resolveAuthMethodLabel(account),
    displayName: account.displayName,
    maskedIdentifier: account.maskedIdentifier,
    enabled: account.enabled,
    credentialState: account.credentialState,
    tokenExpiresAt,
    publicMetadata: { ...account.publicMetadata },
    createdAt: account.createdAt,
    updatedAt: account.updatedAt,
  };
}

/**
 * 套餐解析点上移后的唯一投影：档位匹配只在这里发生（core 目录为唯一实现），
 * 解析结果固化进公开快照。回退顺序：目录 `displayName` → 上游原始展示名
 * （叶子附带时，随数据侧批次提供）→ 原始标识串；未识别档位 `planKey: null`，
 * 倍率仍走默认档（既有行为），由 UI 给出可见提示。
 */
export function toPublicUsage(snapshot: UsageSnapshot, offeringId: string): PublicUsage {
  const value = structuredClone(snapshot) as UsageSnapshot & {
    quotas?: UsageSnapshot["groups"][number]["quotas"];
    resetCredits?: number;
    overallRemainingPercentage?: number | null;
  };
  // Older snapshots gain this field on the next normal usage refresh.
  const resetCredits = snapshot.resetCredits ?? null;
  const plan = typeof value.plan === "string" ? value.plan : "";
  const matched = matchOfferingPlan(offeringId, plan);
  const rawPlanLabel =
    typeof value.rawPlanLabel === "string" && value.rawPlanLabel.trim()
      ? value.rawPlanLabel.trim()
      : null;
  if (!Array.isArray(value.groups)) {
    value.groups = [{ key: "default", displayName: null, quotas: value.quotas ?? [] }];
  }
  value.groups = value.groups.map(group => {
    const legacyGroup = group as typeof group & { title?: string | null };
    return {
      key: group.key,
      displayName: group.displayName ?? legacyGroup.title ?? null,
      quotas: group.quotas.map(quota => {
        const legacyQuota = quota as typeof quota & { title?: string };
        const detail = typeof quota.detail === "string" ? quota.detail.trim() : "";
        return {
          key: quota.key,
          displayName: quota.displayName ?? legacyQuota.title ?? null,
          windowSeconds: quota.windowSeconds ?? null,
          used:
            typeof quota.used === "number" && Number.isFinite(quota.used)
              ? quota.used
              : 0,
          total:
            typeof quota.total === "number" && Number.isFinite(quota.total)
              ? quota.total
              : 0,
          remaining:
            typeof quota.remaining === "number" && Number.isFinite(quota.remaining)
              ? quota.remaining
              : null,
          remainingPercentage:
            typeof quota.remainingPercentage === "number" &&
            Number.isFinite(quota.remainingPercentage)
              ? quota.remainingPercentage
              : null,
          resetAt: quota.resetAt ?? null,
          unlimited: quota.unlimited === true,
          rawAmounts: quota.rawAmounts === true,
          // 上游原始标识（模型桶 id 等）随行透传；空串不落字段。
          ...(detail ? { detail } : {}),
        };
      }),
    };
  });
  if (!Array.isArray(value.extras)) {
    value.extras =
      typeof value.resetCredits === "number"
        ? [{ key: "reset-credits", value: String(value.resetCredits) }]
        : [];
  }
  value.extras = value.extras.map(({ key, value: extraValue, items }) => ({
    key,
    value: String(extraValue),
    ...(Array.isArray(items)
      ? {
          items: items.map(item => ({
            key: item.key,
            kind: item.kind,
            expiresAt: item.expiresAt ?? null,
          })),
        }
      : {}),
  }));
  const overallRemainingPercentage = value.groups.length
    ? computeAccountOverallRemaining({ plan, groups: value.groups }, offeringId)
    : (value.overallRemainingPercentage ?? null);
  delete value.quotas;
  return {
    accountId: value.accountId,
    plan,
    planKey: matched?.key ?? null,
    planLabel: matched?.displayName ?? rawPlanLabel ?? (plan.trim() || null),
    planLegacy: matched?.legacy === true,
    overallRemainingPercentage,
    groups: value.groups,
    extras: value.extras,
    resetCredits,
    fetchedAt: value.fetchedAt,
  };
}
