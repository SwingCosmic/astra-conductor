import type {
  ExtraBalance,
  PublicAccount,
  PublicUsage,
  UsageExtra,
} from "@astra-conductor/contract/common";
import { computeAccountOverallRemaining } from "./composite-remaining.js";
import type { Account, UsageSnapshot } from "./models.js";
import { matchOfferingPlan, resolveAuthMethodLabel } from "./providers/catalog.js";
import { isCustomProviderId } from "./providers/model-policy.js";

export function computeTokenExpiryWarningAt(
  tokenExpiresAt: string | null,
  expiryWarningLeadMs?: number,
): string | null {
  if (
    !tokenExpiresAt ||
    typeof expiryWarningLeadMs !== "number" ||
    !Number.isFinite(expiryWarningLeadMs) ||
    expiryWarningLeadMs <= 0
  ) {
    return null;
  }
  const expiresMs = Date.parse(tokenExpiresAt);
  if (!Number.isFinite(expiresMs)) return null;
  return new Date(expiresMs - expiryWarningLeadMs).toISOString();
}

export function toPublicAccount(
  account: Account,
  tokenExpiresAt: string | null = null,
  options?: {
    isCustom?: boolean;
    authMethodLabel?: string;
    tokenExpiryWarningAt?: string | null;
  },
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
    ...(options?.tokenExpiryWarningAt !== undefined
      ? { tokenExpiryWarningAt: options.tokenExpiryWarningAt }
      : {}),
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
export function toPublicUsage(
  snapshot: UsageSnapshot,
  offeringId: string,
  canRedeem = false,
): PublicUsage {
  const value = structuredClone(snapshot) as UsageSnapshot & {
    quotas?: UsageSnapshot["groups"][number]["quotas"];
  };
  const extras = Array.isArray(value.extras) ? value.extras : [];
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
  const ordinaryExtras = extras
    .filter(({ key }) => !creditKeys.has(key))
    .map(({ key, value: extraValue, items }) => ({
      key,
      value: String(extraValue),
      ...(Array.isArray(items)
        ? {
            items: items.map(({ key, kind, expiresAt }) => ({
              key,
              kind,
              expiresAt: expiresAt ?? null,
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
    extras: ordinaryExtras,
    resetCredits: projectResetCredits(value.resetCredits, extras, offeringId, canRedeem),
    extraCredits: projectExtraCredits(value.extraCredits, extras, offeringId),
    fetchedAt: value.fetchedAt,
  };
}

const creditKeys = new Set(["reset-credits", "extra-credits", "addon-credits"]);

function projectResetCredits(
  credits: UsageSnapshot["resetCredits"] | number | undefined,
  extras: UsageExtra[],
  offeringId: string,
  canRedeem: boolean,
): PublicUsage["resetCredits"] {
  const labelKey =
    offeringId === "bigmodel-coding-plan" || offeringId === "zai-coding-plan"
      ? "reset-card"
      : "reset-opportunity";
  if (credits != null && typeof credits === "object") {
    switch (credits.kind) {
      case "aggregate":
        return {
          kind: credits.kind,
          labelKey,
          canRedeem,
          totals: credits.totals.map(({ type, total }) => ({ type, total })),
        };
      case "itemized":
        return {
          kind: credits.kind,
          labelKey,
          canRedeem,
          items: credits.items.map(({ id, type, expiresAt }) => ({
            id,
            type,
            expiresAt: expiresAt ?? null,
          })),
        };
      case "inventory":
        return {
          kind: credits.kind,
          labelKey,
          canRedeem: false,
          items: credits.items.map(({ expiresAt }) => ({ expiresAt: expiresAt ?? null })),
        };
    }
  }
  // 旧计数没有可靠的选择标识，历史附加项中的操作字段也不能下发。
  const raw = credits ?? extras.find(item => item.key === "reset-credits")?.value;
  const total = typeof raw === "string" && /^\d+$/u.test(raw) ? Number(raw) : raw;
  if (typeof total !== "number" || !Number.isSafeInteger(total) || total < 0) return null;
  return {
    kind: "aggregate",
    labelKey,
    canRedeem: false,
    totals: [{ type: "legacy", total }],
  };
}

function projectBalance(balance: ExtraBalance): ExtraBalance {
  switch (balance.kind) {
    case "money": {
      const { kind, currency, remainingCents, totalCents } = balance;
      return { kind, currency, remainingCents, totalCents };
    }
    case "credits":
      return { kind: balance.kind, remaining: balance.remaining, total: balance.total };
    case "credit-status":
      return { kind: balance.kind, status: balance.status, remaining: balance.remaining };
  }
}

function projectExtraCredits(
  credits: UsageSnapshot["extraCredits"] | undefined,
  extras: UsageExtra[],
  offeringId: string,
): PublicUsage["extraCredits"] {
  if (credits) {
    return {
      kind: credits.kind,
      labelKey: credits.labelKey,
      entries: credits.entries.map(({ key, displayName, balance, expiresAt }) => ({
        key,
        displayName,
        balance: projectBalance(balance),
        expiresAt,
      })),
    };
  }
  const old = extras.find(
    item => item.key === "extra-credits" || item.key === "addon-credits",
  );
  if (!old?.value) return null;
  const labelKey =
    old.key === "addon-credits" || offeringId.startsWith("kimi-code-")
      ? "addon-pack"
      : "extra-credits";
  return { kind: "legacy", labelKey, text: old.value };
}
