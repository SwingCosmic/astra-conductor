import type { ExtraCredits } from "../models.js";

/** 供应商只报告钱包余额，月度消费上限不能当作钱包总额。 */
export function walletCredits(
  labelKey: "extra-credits" | "addon-pack",
  currency: string,
  remainingCents: number | null | undefined,
): ExtraCredits | null {
  if (
    remainingCents == null ||
    !Number.isSafeInteger(remainingCents) ||
    remainingCents < 0 ||
    !/^[A-Z]{3}$/u.test(currency)
  )
    return null;
  return {
    labelKey,
    kind: "aggregate",
    entries: [
      {
        key: "prepaid",
        displayName: null,
        expiresAt: null,
        balance: { kind: "money", currency, remainingCents, totalCents: null },
      },
    ],
  };
}
