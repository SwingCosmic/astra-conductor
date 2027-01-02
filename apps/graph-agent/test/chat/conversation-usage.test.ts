import { describe, expect, it } from "vitest";
import type {
  ConversationUsageSummary,
  RateCard,
} from "@astra-conductor/contract/graph-agent";
import { sumDecimalAmounts } from "@astra-conductor/core/internal";
import {
  aggregateConversationUsage,
  type UsageModelInfoResolver,
} from "../../src/server/chat/usage.js";
import { SqliteConversationStore } from "../../src/server/chat/store/index.js";
import type { UsageModelResolution } from "../../src/server/models/service.js";
import { cipher, fixture, temporaryDirectory } from "../helpers/graph-server.js";

function makeRateCard(
  currency: string,
  prices: {
    input: string;
    output: string;
    cacheRead?: string;
    cacheWrite?: string;
    reasoning?: string;
  },
): RateCard {
  return {
    rateCardId: `card-${currency}`,
    revision: "1",
    currency,
    chargeLines: [
      {
        lineId: "input",
        meter: "uncachedInputTokens",
        per: { quantity: 1_000_000, unit: "tokens" },
        amount: prices.input,
      },
      ...(prices.cacheRead !== undefined
        ? [
            {
              lineId: "cache-read",
              meter: "cachedInputTokens",
              per: { quantity: 1_000_000, unit: "tokens" },
              amount: prices.cacheRead,
            },
          ]
        : []),
      ...(prices.cacheWrite !== undefined
        ? [
            {
              lineId: "cache-write",
              meter: "cacheWriteTokens",
              per: { quantity: 1_000_000, unit: "tokens" },
              amount: prices.cacheWrite,
            },
          ]
        : []),
      ...(prices.reasoning !== undefined
        ? [
            {
              lineId: "output-regular",
              meter: "nonReasoningOutputTokens",
              per: { quantity: 1_000_000, unit: "tokens" },
              amount: prices.output,
            },
            {
              lineId: "output-reasoning",
              meter: "reasoningTokens",
              per: { quantity: 1_000_000, unit: "tokens" },
              amount: prices.reasoning,
            },
          ]
        : [
            {
              lineId: "output",
              meter: "outputTokens",
              per: { quantity: 1_000_000, unit: "tokens" },
              amount: prices.output,
            },
          ]),
    ],
    overrides: [],
    entitlements: [],
  };
}

function makeStubResolver(
  map: Record<string, UsageModelResolution>,
): UsageModelInfoResolver {
  return {
    resolveUsageModelInfo(input) {
      return (
        map[input.modelId] ?? {
          configuredWindowTokens: null,
          referenceWindowTokens: null,
          maxOutputTokens: null,
          rateCard: null,
        }
      );
    },
  };
}

function seedCall(
  store: SqliteConversationStore,
  params: {
    conversationId: string;
    messageId: string;
    callId: string;
    modelId: string;
    providerId?: string;
    protocol?:
      | "openai-chat"
      | "openai-responses"
      | "anthropic-messages"
      | "gemini-generate-content";
    startedAt: string;
    completedAt: string;
    tokensIn: number | null;
    tokensOut: number | null;
    tokensCacheRead: number | null;
    tokensCacheWrite: number | null;
    tokensReasoning: number | null;
    provenance?: "provider" | "partial" | "estimated" | "unavailable";
    contextBudget?: {
      windowTokens: number | null;
      maxOutputTokens: number | null;
      estimatedTotalTokens: number;
      trimmedHistoryCount: number;
      composition: {
        messages?: number;
        "system-tools"?: number;
        "system-prompt"?: number;
      };
    };
  },
) {
  store.createCallBaseline({
    callId: params.callId,
    conversationId: params.conversationId,
    workspaceId: "chat-default",
    messageId: params.messageId,
    attemptIndex: 1,
    providerId: params.providerId ?? "anthropic",
    offeringId: params.providerId ?? "anthropic",
    accountId: "acc-1",
    modelId: params.modelId,
    upstreamModelId: params.modelId,
    protocol: params.protocol ?? "anthropic-messages",
    bindingRevision: "bind-1",
    requestMeta: {
      toolNames: [],
      historyCount: 2,
      stream: true,
      ...(params.contextBudget ? { contextBudget: params.contextBudget } : {}),
    },
    startedAt: params.startedAt,
  });
  store.finalizeCall({
    callId: params.callId,
    transportAttemptCount: 1,
    authRefreshCount: 0,
    objectCaptureState: "complete",
    usage: {
      tokensIn: params.tokensIn,
      tokensOut: params.tokensOut,
      tokensCacheRead: params.tokensCacheRead,
      tokensCacheWrite: params.tokensCacheWrite,
      tokensReasoning: params.tokensReasoning,
      provenance: params.provenance ?? "provider",
    },
    stopReasonNormalized: "stop",
    httpStatus: 200,
    completedAt: params.completedAt,
  });
}

describe("ConversationUsageAggregator", () => {
  it("returns empty snapshot with compactionCount 0 and cost null when conversation has no calls", async () => {
    const dir = await temporaryDirectory();
    const store = SqliteConversationStore.openDefault(dir);
    try {
      const conv = store.createConversation({
        title: "Empty",
        defaultSelection: {
          providerId: "anthropic",
          accountId: "acc-1",
          protocol: "anthropic-messages",
          modelId: "claude-sonnet-4-5",
        },
      });
      const summary = aggregateConversationUsage({
        store,
        models: makeStubResolver({
          "claude-sonnet-4-5": {
            configuredWindowTokens: 200_000,
            referenceWindowTokens: 200_000,
            maxOutputTokens: 16_384,
            rateCard: null,
          },
        }),
        conversationId: conv.conversationId,
      });

      expect(summary.callCount).toBe(0);
      expect(summary.compactionCount).toBe(0);
      expect(summary.context.windowTokens).toBe(200_000);
      expect(summary.context.windowStatus).toBe("valid");
      expect(summary.context.usedTokens).toBe(0);
      expect(summary.context.usedSource).toBe("empty");
      expect(summary.context.composition).toEqual([]);
      expect(summary.tokens.totalTokens).toBeNull();
      expect(summary.tokens.rows).toEqual([]);
      expect(summary.cost).toBeNull();
    } finally {
      await store.close();
    }
  });

  it("aggregates multi-step usage without double counting, scales context composition to authoritative tokens_in, and splits uniform output costs", async () => {
    const dir = await temporaryDirectory();
    const store = SqliteConversationStore.openDefault(dir);
    try {
      const conv = store.createConversation({ title: "Multi-step" });
      const turn = store.acceptTurn({
        conversationId: conv.conversationId,
        clientMessageId: "cm-1",
        sender: { kind: "user", userId: "u1" },
        parts: [
          {
            id: "p1",
            seq: 1,
            kind: "text",
            text: "hi",
            state: "completed",
            startedAt: 1,
            endedAt: 1,
          },
        ],
      });

      // Step 0: 100K input (60K cache read, 10K cache write -> 30K uncached), 10K output (4K reasoning -> 6K regular)
      seedCall(store, {
        conversationId: conv.conversationId,
        messageId: turn.assistantMessage.messageId,
        callId: "call-1",
        modelId: "claude-sonnet-4-5",
        startedAt: "2026-04-01T00:00:01.000Z",
        completedAt: "2026-04-01T00:00:02.000Z",
        tokensIn: 100_000,
        tokensOut: 10_000,
        tokensCacheRead: 60_000,
        tokensCacheWrite: 10_000,
        tokensReasoning: 4_000,
        contextBudget: {
          windowTokens: 200_000,
          maxOutputTokens: 16_384,
          estimatedTotalTokens: 90_000,
          trimmedHistoryCount: 0,
          composition: {
            messages: 60_000,
            "system-tools": 20_000,
            "system-prompt": 10_000,
          },
        },
      });

      // Step 1 (latest): 120K input (80K cache read, 0 write -> 40K uncached), 20K output (5K reasoning -> 15K regular)
      seedCall(store, {
        conversationId: conv.conversationId,
        messageId: turn.assistantMessage.messageId,
        callId: "call-2",
        modelId: "claude-sonnet-4-5",
        startedAt: "2026-04-01T00:00:03.000Z",
        completedAt: "2026-04-01T00:00:05.000Z",
        tokensIn: 120_000,
        tokensOut: 20_000,
        tokensCacheRead: 80_000,
        tokensCacheWrite: 0,
        tokensReasoning: 5_000,
        contextBudget: {
          windowTokens: 200_000,
          maxOutputTokens: 16_384,
          estimatedTotalTokens: 100_000,
          trimmedHistoryCount: 2,
          composition: {
            messages: 70_000,
            "system-tools": 20_000,
            "system-prompt": 10_000,
          },
        },
      });

      const rateCard = makeRateCard("USD", {
        input: "3",
        cacheRead: "0.3",
        cacheWrite: "3.75",
        output: "15", // uniform outputTokens rate -> proportionally split across regular-output & reasoning
      });

      const summary = aggregateConversationUsage({
        store,
        models: makeStubResolver({
          "claude-sonnet-4-5": {
            configuredWindowTokens: 200_000,
            referenceWindowTokens: 200_000,
            maxOutputTokens: 16_384,
            rateCard,
          },
        }),
        conversationId: conv.conversationId,
      });

      // Current context reflects ONLY latest call (120K), NOT sum (220K)
      expect(summary.context.usedTokens).toBe(120_000);
      expect(summary.context.usedSource).toBe("provider");
      expect(summary.context.windowTokens).toBe(200_000);
      expect(summary.context.windowStatus).toBe("valid");
      expect(summary.context.trimmedHistoryCount).toBe(2);
      // Composition scaled proportionally from 100K heuristic to 120K authoritative
      expect(summary.context.composition.map(c => [c.key, c.tokens])).toEqual([
        ["messages", 84_000],
        ["system-tools", 24_000],
        ["system-prompt", 12_000],
      ]);
      expect(summary.context.composition.reduce((s, c) => s + c.tokens, 0)).toBe(120_000);

      // Cumulative totals without double counting:
      // in = 220K (70K uncached + 140K cache read + 10K cache write)
      // out = 30K (21K regular + 9K reasoning)
      // total = 250K
      expect(summary.callCount).toBe(2);
      expect(summary.compactionCount).toBe(0);
      expect(summary.tokens.totalTokens).toBe(250_000);
      expect(summary.tokens.tokensIn).toBe(220_000);
      expect(summary.tokens.tokensOut).toBe(30_000);
      expect(summary.tokens.tokensCacheRead).toBe(140_000);
      expect(summary.tokens.tokensCacheWrite).toBe(10_000);
      expect(summary.tokens.tokensReasoning).toBe(9_000);
      expect(summary.tokens.cacheHitRate).toBeCloseTo(140_000 / 220_000, 6);

      const rowSum = summary.tokens.rows.reduce((sum, row) => sum + row.tokens, 0);
      expect(rowSum).toBe(250_000);
      expect(summary.tokens.rows.map(r => [r.key, r.tokens])).toEqual([
        ["uncached-input", 70_000],
        ["cache-read", 140_000],
        ["cache-write", 10_000],
        ["regular-output", 21_000],
        ["reasoning", 9_000],
      ]);

      // Expected USD cost:
      // uncached: 70K * $3/1M = $0.21
      // cache-read: 140K * $0.3/1M = $0.042
      // cache-write: 10K * $3.75/1M = $0.0375
      // output: 30K * $15/1M = $0.45 (regular 21K -> $0.315, reasoning 9K -> $0.135)
      // total = $0.7395
      expect(summary.cost).not.toBeNull();
      expect(summary.cost!.pricingCoverage).toBe("full");
      expect(summary.cost!.totals).toEqual([
        { currency: "USD", amount: "0.7395", status: "estimated" },
      ]);
      const rowCostTotal = sumDecimalAmounts(
        summary.tokens.rows.flatMap(r => r.costs?.map(c => c.amount) ?? []),
      );
      expect(rowCostTotal).toBe("0.7395");
    } finally {
      await store.close();
    }
  });

  it("groups multi-currency calls separately without mixing currencies, and returns cost null when unpriced", async () => {
    const dir = await temporaryDirectory();
    const store = SqliteConversationStore.openDefault(dir);
    try {
      const conv = store.createConversation({ title: "Multi-currency" });
      const turn = store.acceptTurn({
        conversationId: conv.conversationId,
        clientMessageId: "cm-mc",
        sender: { kind: "user", userId: "u1" },
        parts: [
          {
            id: "p1",
            seq: 1,
            kind: "text",
            text: "hi",
            state: "completed",
            startedAt: 1,
            endedAt: 1,
          },
        ],
      });

      seedCall(store, {
        conversationId: conv.conversationId,
        messageId: turn.assistantMessage.messageId,
        callId: "call-usd",
        modelId: "model-usd",
        startedAt: "2026-04-01T00:00:01.000Z",
        completedAt: "2026-04-01T00:00:02.000Z",
        tokensIn: 1_000_000,
        tokensOut: 0,
        tokensCacheRead: null,
        tokensCacheWrite: null,
        tokensReasoning: null,
      });
      seedCall(store, {
        conversationId: conv.conversationId,
        messageId: turn.assistantMessage.messageId,
        callId: "call-cny",
        modelId: "model-cny",
        startedAt: "2026-04-01T00:00:03.000Z",
        completedAt: "2026-04-01T00:00:04.000Z",
        tokensIn: 1_000_000,
        tokensOut: 0,
        tokensCacheRead: null,
        tokensCacheWrite: null,
        tokensReasoning: null,
      });

      const priced = aggregateConversationUsage({
        store,
        models: makeStubResolver({
          "model-usd": {
            configuredWindowTokens: 128_000,
            referenceWindowTokens: 128_000,
            maxOutputTokens: 8192,
            rateCard: makeRateCard("USD", { input: "2", output: "8" }),
          },
          "model-cny": {
            configuredWindowTokens: 128_000,
            referenceWindowTokens: 128_000,
            maxOutputTokens: 8192,
            rateCard: makeRateCard("CNY", { input: "10", output: "20" }),
          },
        }),
        conversationId: conv.conversationId,
      });

      expect(priced.distinctModelCount).toBe(2);
      expect(priced.cost?.totals).toEqual([
        { currency: "USD", amount: "2", status: "estimated" },
        { currency: "CNY", amount: "10", status: "estimated" },
      ]);
      // Strict null vs 0: tokensCacheRead was null on both calls, tokensOut was 0
      expect(priced.tokens.tokensCacheRead).toBeNull();
      expect(priced.tokens.tokensOut).toBe(0);

      // Completely unpriced -> cost === null
      const unpriced = aggregateConversationUsage({
        store,
        models: makeStubResolver({}),
        conversationId: conv.conversationId,
      });
      expect(unpriced.cost).toBeNull();
    } finally {
      await store.close();
    }
  });

  it("handles ignored misconfigured window (100K vs 1M), exceeded window (109%), and unconfigured window without leaking 1M fallback", async () => {
    const dir = await temporaryDirectory();
    const store = SqliteConversationStore.openDefault(dir);
    try {
      const conv = store.createConversation({ title: "Anomaly" });
      const turn = store.acceptTurn({
        conversationId: conv.conversationId,
        clientMessageId: "cm-anom",
        sender: { kind: "user", userId: "u1" },
        parts: [
          {
            id: "p1",
            seq: 1,
            kind: "text",
            text: "hi",
            state: "completed",
            startedAt: 1,
            endedAt: 1,
          },
        ],
      });

      seedCall(store, {
        conversationId: conv.conversationId,
        messageId: turn.assistantMessage.messageId,
        callId: "call-anom",
        modelId: "gemini-typo",
        startedAt: "2026-04-01T00:00:01.000Z",
        completedAt: "2026-04-01T00:00:02.000Z",
        tokensIn: 218_000,
        tokensOut: 1_000,
        tokensCacheRead: null,
        tokensCacheWrite: null,
        tokensReasoning: null,
      });

      // Ignored: 100K typo against 1M reference -> UI windowTokens must be null (NEVER 1_000_000)
      const ignored = aggregateConversationUsage({
        store,
        models: makeStubResolver({
          "gemini-typo": {
            configuredWindowTokens: 100_000,
            referenceWindowTokens: 1_000_000,
            maxOutputTokens: 32_768,
            rateCard: null,
          },
        }),
        conversationId: conv.conversationId,
      });
      expect(ignored.context.windowStatus).toBe("ignored");
      expect(ignored.context.windowAnomalyReason).toBe("far-below-reference");
      expect(ignored.context.windowTokens).toBeNull();
      expect(ignored.context.configuredWindowTokens).toBe(100_000);
      expect(ignored.context.referenceWindowTokens).toBe(1_000_000);

      // Exceeded: 218K / 200K (109.0%)
      const exceeded = aggregateConversationUsage({
        store,
        models: makeStubResolver({
          "gemini-typo": {
            configuredWindowTokens: 200_000,
            referenceWindowTokens: 200_000,
            maxOutputTokens: 16_384,
            rateCard: null,
          },
        }),
        conversationId: conv.conversationId,
      });
      expect(exceeded.context.windowStatus).toBe("exceeded");
      expect(exceeded.context.windowTokens).toBe(200_000);

      // Unconfigured
      const unconfigured = aggregateConversationUsage({
        store,
        models: makeStubResolver({
          "gemini-typo": {
            configuredWindowTokens: null,
            referenceWindowTokens: null,
            maxOutputTokens: null,
            rateCard: null,
          },
        }),
        conversationId: conv.conversationId,
      });
      expect(unconfigured.context.windowStatus).toBe("unconfigured");
      expect(unconfigured.context.windowTokens).toBeNull();
    } finally {
      await store.close();
    }
  });

  it("serves GET /api/v1/graph-agent/conversations/:conversationId/usage over Hono and returns 404/error for unknown id", async () => {
    const dir = await temporaryDirectory();
    const graph = await fixture(dir, cipher());
    const runtime = graph.services.requireChatRuntime();
    const created = runtime.store.createConversation({ title: "Route test" });

    const okRes = await graph.app.request(
      `/api/v1/graph-agent/conversations/${created.conversationId}/usage`,
    );
    expect(okRes.status).toBe(200);
    const body = (await okRes.json()) as { ok: true; value: ConversationUsageSummary };
    expect(body.ok).toBe(true);
    expect(body.value.conversationId).toBe(created.conversationId);
    expect(body.value.compactionCount).toBe(0);
    expect(body.value.callCount).toBe(0);

    const missingRes = await graph.app.request(
      "/api/v1/graph-agent/conversations/nonexistent-conv/usage",
    );
    expect(missingRes.status).toBeGreaterThanOrEqual(400);
  });
});
