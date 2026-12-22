import { describe, expect, it } from "vitest";
import { balanceDetail, resetDetail } from "../src/usage-credits";
import {
  consumeDemoResetCredit,
  createDemoSnapshot,
} from "../src/fixtures/demo-snapshot";
import type { ExtraBalance, ExtraCredits } from "../src/models";

function balances(...balances: ExtraBalance[]): ExtraCredits {
  return {
    kind: "itemized",
    labelKey: "addon-pack",
    entries: balances.map((balance, i) => ({
      key: String(i),
      displayName: null,
      expiresAt: null,
      balance,
    })),
  };
}

describe("credit summaries and redemption boundaries", () => {
  it("uses the provider wording for reset and balance rows", () => {
    const usage = createDemoSnapshot().usageByAccountId;
    for (const id of ["demo-codex-plus", "demo-grok-legacy"]) {
      expect(resetDetail(usage[id]!.resetCredits!).label).toBe("重置次数");
      expect(balanceDetail(usage[id]!.extraCredits!).label).toBe("额外额度");
    }
    expect(usage["demo-antigravity-edge"]!.resetCredits).toBeNull();
    expect(resetDetail(usage["demo-bigmodel-pro"]!.resetCredits!).label).toBe("重置额度");
    expect(usage["demo-bigmodel-pro"]!.extraCredits).toBeNull();
    expect(balanceDetail(usage["demo-qwen"]!.extraCredits!).label).toBe("加油包");
    expect(
      balanceDetail({ kind: "aggregate", labelKey: "addon-pack", entries: [] }).label,
    ).toBe("加油包");
  });

  it("sums only compatible amounts and never invents a total", () => {
    const usd = {
      kind: "money",
      currency: "USD",
      remainingCents: 250,
      totalCents: 500,
    } as const;
    const cny = { ...usd, currency: "CNY" };
    const credits = { kind: "credits", remaining: 1000.125, total: null } as const;
    expect(balanceDetail(balances(usd, usd)).summary).toBe("2 个 · 剩余 $5.00 / $10.00");
    expect(balanceDetail(balances(usd, cny)).summary).toBe("2 项");
    expect(balanceDetail(balances(usd, credits)).summary).toBe("2 项");
    expect(balanceDetail(balances(credits, { ...credits, total: 2000 })).summary).toBe(
      "2 个 · 2,000.25 Credits",
    );
    expect(
      balanceDetail(balances({ ...usd, remainingCents: 0, totalCents: null })).summary,
    ).toBe("$0.00");
  });

  it("prioritizes limits over balances, with the exact amount in details", () => {
    const data = balances({
      kind: "credit-status",
      status: "limit-reached",
      remaining: 12.5,
    });
    const detail = balanceDetail({
      ...data,
      labelKey: "paid-credits",
      kind: "aggregate",
    });
    expect(detail.summary).toBe("已达消费上限");
    expect(detail.rows[0]?.value).toContain("12.5 Credits");
    expect(
      balanceDetail({ kind: "legacy", labelKey: "addon-pack", text: "原始余额" }),
    ).toMatchObject({
      summary: "原始余额",
      note: "刷新后查看明细",
      rows: [],
    });
  });

  it("keeps each Google One AI entry and consumes only the chosen Grok and GLM items", () => {
    const snapshot = createDemoSnapshot();
    const usage = snapshot.usageByAccountId;
    const detail = balanceDetail(usage["demo-antigravity-edge"]!.extraCredits!);
    expect(detail.label).toBe("AI点数");
    expect(detail.rows.map(row => row.name)).toEqual(["AI点数 1", "AI点数 2"]);
    expect(detail.summary).toBe("150");
    expect(detail.rows.map(row => row.value)).toEqual(["100", "50"]);
    expect(
      consumeDemoResetCredit(snapshot, "demo-grok-legacy", { kind: "aggregate" }),
    ).toBeNull();
    expect(
      consumeDemoResetCredit(snapshot, "demo-grok-legacy", {
        kind: "item",
        itemId: "demo-grok-second",
      }),
    ).toEqual({ remainingResetCredits: 1 });
    expect(usage["demo-grok-legacy"]?.resetCredits).toMatchObject({
      items: [{ id: "demo-grok-first" }],
    });
    expect(usage["demo-grok-legacy"]?.extraCredits).toMatchObject({
      entries: [{ balance: { remainingCents: 1234 } }],
    });
    for (const itemId of ["demo-reset-weekly", "demo-reset-hourly"]) {
      expect(
        consumeDemoResetCredit(snapshot, "demo-bigmodel-pro", { kind: "item", itemId }),
      ).not.toBeNull();
    }
    expect(resetDetail(usage["demo-bigmodel-pro"]!.resetCredits!)).toMatchObject({
      summary: "0 次",
      rows: [],
      note: "暂无可用的重置额度",
    });
  });
});
