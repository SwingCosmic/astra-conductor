import type {
  ExtraBalance,
  ExtraCredits,
  LegacyExtraCredits,
  PublicResetCredits,
  ResetCreditRedemption,
  UsageExtra,
} from "./models";
import {
  extraLabel,
  extraItemLabel,
  resetCreditTypeLabel,
  shortTimeLabel,
} from "./presentation";

export interface DetailRow {
  key: string;
  name: string;
  value?: string;
  expiry?: string;
  redemption?: ResetCreditRedemption;
  disabled?: boolean;
}

export interface UsageDetail {
  key: string;
  label: string;
  icon: "rotate-ccw" | "sparkles" | "info";
  summary: string;
  caption: string;
  rows: DetailRow[];
  note?: string;
}

const balanceLabels = {
  "extra-credits": "额外额度",
  "addon-pack": "加油包",
  "paid-credits": "额外额度",
  "google-one-ai": "AI点数",
};
const statusLabels = {
  available: "可用",
  unlimited: "不限",
  unavailable: "不可用",
  "limit-reached": "已达消费上限",
};
const numbers = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 6 });

export function resetLabel(credits: PublicResetCredits) {
  return credits.labelKey === "reset-card" ? "重置额度" : "重置次数";
}

function expiry(value: string | null) {
  return value ? "有效期至 " + shortTimeLabel(value) : undefined;
}

export function resetConfirmation(
  credit: PublicResetCredits,
  row: DetailRow,
  request: ResetCreditRedemption,
): string {
  if (request.kind === "item" && credit.kind === "itemized") {
    const selected = credit.items.find(item => item.id === request.itemId);
    if (selected?.type === "grok-reset") {
      const expires = row.expiry ? "（" + row.expiry + "）" : "";
      return `确定使用 Grok 的「${row.name}」${expires}吗？重置次数将减少 1 次。`;
    }
  }
  if (credit.labelKey === "reset-card")
    return `确定使用${row.name}的重置额度吗？将扣除 1 次。`;
  const type = request.kind === "aggregate" && request.type === undefined ? "" : row.name;
  return `确定重置${type || "当前配额"}吗？重置次数将减少 1 次。`;
}

export function resetDetail(credits: PublicResetCredits): UsageDetail {
  const label = resetLabel(credits);
  const count =
    credits.kind === "aggregate"
      ? credits.totals.reduce((sum, t) => sum + t.total, 0)
      : credits.items.length;
  const canUse = credits.canRedeem && credits.kind !== "inventory" && count > 0;
  let rows: DetailRow[];
  switch (credits.kind) {
    case "aggregate": {
      const single = credits.totals.length === 1;
      rows = credits.totals.map(({ type, total }) => ({
        key: type,
        name: single ? "可用次数" : resetCreditTypeLabel(type),
        value: total + " 次",
        disabled: total <= 0,
        redemption: canUse
          ? { kind: "aggregate", ...(single ? {} : { type }) }
          : undefined,
      }));
      break;
    }
    case "itemized":
      rows = credits.items.map(({ id, type, expiresAt }, index) => ({
        key: id,
        name:
          type === "grok-reset" ? `第 ${index + 1} 次重置` : resetCreditTypeLabel(type),
        expiry: expiry(expiresAt),
        redemption: canUse ? { kind: "item", itemId: id } : undefined,
      }));
      break;
    case "inventory":
      rows = credits.items.map(({ expiresAt }, i) => ({
        key: String(i),
        name: `第 ${i + 1} 次重置`,
        expiry: expiry(expiresAt),
      }));
  }
  let note: string | undefined;
  if (!count) note = "暂无可用的" + label;
  else if (credits.kind === "inventory")
    note = "旧版重置次数仅供查看，请刷新用量后选择使用。";
  else if (canUse) note = "使用后会重新读取供应商用量，剩余数量以刷新结果为准。";
  return {
    key: "reset",
    label,
    icon: "rotate-ccw",
    summary: count + " 次",
    caption: "当前可用",
    rows: count ? rows : [],
    note,
  };
}

function formatBalance(balance: ExtraBalance, google: boolean, detail = false): string {
  if (balance.kind === "credit-status") {
    const text = statusLabels[balance.status];
    if (!detail) return text;
    return balance.remaining === null
      ? text + " · 供应商未提供具体余额"
      : text + " · 余额 " + numbers.format(balance.remaining) + " Credits";
  }
  if (balance.kind === "money") {
    const money = new Intl.NumberFormat(balance.currency === "USD" ? "en-US" : "zh-CN", {
      style: "currency",
      currency: balance.currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
      currencyDisplay: detail ? "code" : "symbol",
    });
    const remaining = money.format(balance.remainingCents / 100);
    return balance.totalCents === null
      ? remaining
      : "剩余 " + remaining + " / " + money.format(balance.totalCents / 100);
  }
  const remaining = numbers.format(balance.remaining);
  if (google) return remaining;
  return (
    (balance.total === null
      ? remaining
      : "剩余 " + remaining + " / " + numbers.format(balance.total)) + " Credits"
  );
}

function addTotals(a: number | null, b: number | null): number | null {
  return a === null || b === null ? null : a + b;
}

function addBalances(a: ExtraBalance, b: ExtraBalance): ExtraBalance | null {
  if (a.kind === "credits" && b.kind === "credits") {
    const remaining = a.remaining + b.remaining;
    const total = addTotals(a.total, b.total);
    if (!Number.isFinite(remaining) || !Number.isFinite(total ?? 0)) return null;
    return { kind: "credits", remaining, total };
  }
  if (a.kind === "money" && b.kind === "money" && a.currency === b.currency) {
    const remainingCents = a.remainingCents + b.remainingCents;
    const totalCents = addTotals(a.totalCents, b.totalCents);
    if (!Number.isSafeInteger(remainingCents) || !Number.isSafeInteger(totalCents ?? 0))
      return null;
    return { kind: "money", currency: a.currency, remainingCents, totalCents };
  }
  return null;
}

// 单个余额直接展示。多包及 Google 同类积分可合计，其他独立余额池只计项数。
function combinedBalance(credits: ExtraCredits): ExtraBalance | null {
  if (
    credits.entries.length > 1 &&
    credits.kind === "aggregate" &&
    credits.labelKey !== "google-one-ai"
  )
    return null;
  let sum: ExtraBalance | null = credits.entries[0]?.balance ?? null;
  for (const { balance } of credits.entries.slice(1)) {
    if (!sum) return null;
    sum = addBalances(sum, balance);
  }
  return sum;
}

export function balanceDetail(credits: ExtraCredits | LegacyExtraCredits): UsageDetail {
  const label = balanceLabels[credits.labelKey];
  const base = { key: "balance", icon: "sparkles" as const, label, caption: "当前余额" };
  if (credits.kind === "legacy")
    return { ...base, summary: credits.text, rows: [], note: "刷新后查看明细" };
  const count = credits.entries.length;
  if (!count)
    return {
      ...base,
      summary: "暂无",
      rows: [],
      note: label === "加油包" ? "暂无生效的加油包" : "暂无" + label,
    };
  const google = credits.labelKey === "google-one-ai";
  const total = combinedBalance(credits);
  const prefix = credits.kind === "itemized" && count > 1 ? count + " 个 · " : "";
  const entries = [...credits.entries];
  if (credits.kind === "itemized")
    entries.sort(
      (a, b) =>
        (a.expiresAt ? Date.parse(a.expiresAt) : Infinity) -
        (b.expiresAt ? Date.parse(b.expiresAt) : Infinity),
    );
  const rows = entries.map(({ key, displayName, balance, expiresAt }, index) => {
    const name = displayName || label;
    const numbered =
      count > 1 &&
      (!displayName ||
        entries.some(other => other.key !== key && other.displayName === displayName));
    return {
      key,
      name: numbered ? name + " " + (index + 1) : name,
      value: formatBalance(balance, google, true),
      expiry: expiry(expiresAt),
    };
  });
  return {
    ...base,
    caption: total?.kind === "credit-status" ? "当前状态" : "当前余额",
    summary: total ? prefix + formatBalance(total, google) : count + " 项",
    rows,
  };
}

export function ordinaryDetail(extra: UsageExtra): UsageDetail {
  return {
    key: "extra:" + extra.key,
    label: extraLabel(extra),
    icon: "info",
    caption: "当前值",
    summary: extra.value,
    rows: (extra.items ?? []).map(item => ({
      key: item.key,
      name: extraItemLabel(item.kind),
      expiry: expiry(item.expiresAt),
    })),
  };
}
