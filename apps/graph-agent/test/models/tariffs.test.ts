import { describe, expect, it } from "vitest";
import { type ModelEntryView } from "@astra-conductor/contract/graph-agent";

import { temporaryDirectory, cipher, fixture, relay } from "../helpers/graph-server.js";

describe("model tariff overrides", () => {
  it("uses the active tariff's base token price for display and estimation and keeps other tariffs and conditions intact", async () => {
    const graph = await fixture(await temporaryDirectory(), cipher());
    const { connection } = await relay(
      graph.command,
      "relay",
      "https://rates.example/v1",
      "tariffAccount",
    );
    const root = "/api/v1/graph-agent/models/";
    const selection = {
      providerId: connection.providerId,
      accountId: connection.accountId,
      protocol: "openai-chat",
      modelId: "m",
    };
    const binding = {
      selection,
      expectedBindingRevision: connection.routes[0].bindingRevision,
    };
    const revision = async () =>
      (await (await graph.app.request(root + "snapshot")).json()).value.settingsRevision;
    await graph.command(root + "entries/edit", {
      ...binding,
      expectedSettingsRevision: await revision(),
      change: { operation: "upsert", displayName: "demo" },
    });
    const save = async (patch: Record<string, unknown>) => {
      const response = await graph.command(root + "draft/save", {
        ...binding,
        expectedSettingsRevision: await revision(),
        scope: "account",
        changes: [],
        parameterChanges: [],
        priceChanges: [],
        ...patch,
      });
      const data = await response.json();
      expect(response.status, JSON.stringify(data.error)).toBe(200);
      const detail = await graph.readModelDetail({
        providerId: connection.providerId,
        offeringId: connection.offeringId,
        accountId: connection.accountId,
        scope: "account",
        modelId: "m",
      });
      return detail.endpointEntries["openai-chat"]!;
    };
    const key = {
      kind: "input",
      unit: "1M tokens",
      currency: "USD",
      tier: null,
      durationSeconds: null,
    };
    const card = (id: string, amount: string) => ({
      rateCardId: id,
      revision: "r1",
      currency: "USD",
      chargeLines: [
        {
          lineId: "vendor-input",
          meter: "uncachedInputTokens",
          amount,
          per: { quantity: 1_000_000, unit: "tokens" },
        },
      ],
      overrides: [
        {
          ruleId: "bulk",
          mode: "replace",
          when: { meter: "inputTokens", above: 2_000_000 },
          setAmounts: { "vendor-input": "1" },
        },
      ],
      entitlements: [],
    });
    const estimate = async (entry: ModelEntryView, inputTokens: number) => {
      const r = await graph.command(root + "pricing/estimate", {
        rateCard: entry.rateCard,
        workload: { meters: { inputTokens } },
      });
      expect(r.status).toBe(200);
      return (await r.json()).value.subtotal;
    };
    let entry = await save({ rateCard: card("quote", "2") });
    expect(entry.prices[0].amount.value).toBe("2");
    entry = await save({ priceChanges: [{ operation: "set", key, amount: "5" }] });
    expect(entry.prices[0].amount.value).toBe("5");
    expect(await estimate(entry, 1_000_000)).toBe("5");
    expect(await estimate(entry, 3_000_000)).toBe("3");
    expect(entry.rateCard?.revision).not.toBe("r1");
    entry = await save({ ratePlanKey: "other", rateCard: card("other", "7") });
    expect(await estimate(entry, 1_000_000)).toBe("7");
    entry = await save({
      ratePlanKey: "default",
      priceChanges: [{ key, operation: "clear" }],
    });
    expect(await estimate(entry, 1_000_000)).toBe("2");
    expect(entry.rateCard?.revision).toBe("r1");
    entry = await save({ priceChanges: [{ operation: "set", key, amount: null }] });
    expect(entry.rateCard?.chargeLines[0].amount).toBeNull();
    entry = await save({ rateCard: card("quote", "4") });
    expect(entry.prices[0].amount.value).toBe("4");
    expect(await estimate(entry, 1_000_000)).toBe("4");
  });
});
