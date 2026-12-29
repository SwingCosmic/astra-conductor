import { describe, expect, it } from "vitest";
import { createDemoSnapshot } from "../src/fixtures/demo-snapshot";
import { quotaLabel } from "../src/presentation";

describe("demo subscription cards", () => {
  const { usageByAccountId } = createDemoSnapshot();

  function quotas(id: string) {
    return usageByAccountId[id]!.groups.flatMap(group => group.quotas);
  }

  it("shows a single weekly window for Codex Pro 100", () => {
    const windows = quotas("demo-codex-pro-100");
    expect(windows.map(quotaLabel)).toEqual(["Weekly"]);
    expect(windows[0]?.windowSeconds).toBe(604_800);
  });

  it.each(["demo-grok-legacy", "demo-grok-ultra"])(
    "shares the weekly reset across the reported products on %s",
    id => {
      const windows = quotas(id);
      expect(windows.map(quotaLabel)).toEqual([
        "Weekly",
        "GrokChat",
        "GrokBuild",
        "GrokBot",
      ]);
      expect(windows[0]?.resetAt).toBeTruthy();
      expect(windows.every(row => row.resetAt === windows[0]?.resetAt)).toBe(true);
    },
  );

  it("shows BigModel Pro quotas and lists reset cards in expiry order", () => {
    expect(quotas("demo-bigmodel-pro").map(row => row.total)).toEqual([12_000, 60_000]);
    const cards = usageByAccountId["demo-bigmodel-pro"]!.resetCredits;
    if (cards?.kind !== "itemized") throw new Error("Expected individual reset cards");
    const dates = cards.items.map(item => item.expiresAt);
    expect(dates).toEqual([...dates].sort());
  });

  it("separates Copilot Free chat and code completions with the same monthly reset", () => {
    expect(quotas("demo-copilot-free").map(row => [quotaLabel(row), row.total])).toEqual([
      ["对话补全 · Monthly", 200],
      ["代码补全 · Monthly", 2_000],
    ]);
    const [chat, completions] = quotas("demo-copilot-free");
    expect(chat!.resetAt).toEqual(completions!.resetAt);
    expect(new Date(chat!.resetAt!).getUTCDate()).toBe(1);
  });

  it("uses finite OpenCode Go windows with a Monday weekly reset", () => {
    const windows = quotas("demo-opencode-go");
    expect(windows.map(row => row.unlimited)).toEqual([false, false, false]);
    const weekly = windows.find(row => row.key === "weekly");
    expect(new Date(weekly!.resetAt!).getUTCDay()).toBe(1);
  });

  it("keeps unused Qwen packs separate from the active subscription", () => {
    const usage = usageByAccountId["demo-qwen"]!;
    expect(usage.extras.map(row => row.key)).toEqual(["subscription-end", "auto-renew"]);
    expect(usage.extraCredits).toMatchObject({
      kind: "itemized",
      entries: [
        { balance: { total: 20_000, remaining: 20_000 } },
        { balance: { total: 20_000, remaining: 20_000 } },
      ],
    });
  });
});
