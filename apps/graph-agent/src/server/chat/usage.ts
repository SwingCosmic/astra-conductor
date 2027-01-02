import type {
  BillingWorkload,
  ContextCompositionItem,
  ContextCompositionKey,
  ConversationUsageSummary,
  CurrencyCostTotal,
  ModelSelection,
  TokenBreakdownRow,
  TokenCategoryKey,
  UsageProvenance,
} from "@astra-conductor/contract/graph-agent";
import {
  estimateCharge,
  resolveEffectiveContextWindow,
  splitDecimalAmount,
  sumDecimalAmounts,
  type RequestMetaContextBudget,
  type RequestMetaSummary,
} from "@astra-conductor/core/internal";
import type { UsageModelResolution } from "../models/service.js";
import type { IConversationStore } from "./ports.js";
import { ChatStoreError } from "./store/ChatStoreError.js";
import type { ModelCallDetailRecord } from "./store/row-types.js";

export interface UsageModelInfoResolver {
  resolveUsageModelInfo(input: {
    providerId: string;
    offeringId?: string;
    accountId?: string;
    modelId: string;
    protocol?: string;
  }): UsageModelResolution;
}

const CONTEXT_COMPOSITION_META: ReadonlyArray<{
  key: ContextCompositionKey;
  label: string;
}> = [
  { key: "messages", label: "消息" },
  { key: "system-tools", label: "系统工具" },
  { key: "system-prompt", label: "系统提示词" },
  { key: "mcp-tools", label: "MCP 工具" },
  { key: "skills", label: "技能" },
  { key: "other", label: "其他" },
];

const CONTEXT_COMPOSITION_ORDER = new Map<ContextCompositionKey, number>(
  CONTEXT_COMPOSITION_META.map((item, idx) => [item.key, idx]),
);

const CONTEXT_COMPOSITION_LABEL = new Map<ContextCompositionKey, string>(
  CONTEXT_COMPOSITION_META.map(item => [item.key, item.label]),
);

const TOKEN_CATEGORY_META: ReadonlyArray<{
  key: TokenCategoryKey;
  label: string;
}> = [
  { key: "uncached-input", label: "未缓存输入" },
  { key: "cache-read", label: "缓存读取" },
  { key: "cache-write", label: "缓存写入" },
  { key: "regular-output", label: "常规输出" },
  { key: "reasoning", label: "推理思考" },
];

interface ParsedRequestMeta extends RequestMetaSummary {
  callRole?: string;
}

function parseRequestMeta(raw: string | null): ParsedRequestMeta | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as ParsedRequestMeta;
  } catch {
    return null;
  }
}

function parseContextBudget(
  meta: ParsedRequestMeta | null,
): RequestMetaContextBudget | null {
  const raw = meta?.contextBudget;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const estimated =
    typeof raw.estimatedTotalTokens === "number" &&
    Number.isFinite(raw.estimatedTotalTokens) &&
    raw.estimatedTotalTokens >= 0
      ? Math.floor(raw.estimatedTotalTokens)
      : 0;
  const trimmed =
    typeof raw.trimmedHistoryCount === "number" &&
    Number.isFinite(raw.trimmedHistoryCount) &&
    raw.trimmedHistoryCount >= 0
      ? Math.floor(raw.trimmedHistoryCount)
      : 0;
  const windowTokens =
    typeof raw.windowTokens === "number" && Number.isFinite(raw.windowTokens)
      ? Math.floor(raw.windowTokens)
      : null;
  const maxOutputTokens =
    typeof raw.maxOutputTokens === "number" && Number.isFinite(raw.maxOutputTokens)
      ? Math.floor(raw.maxOutputTokens)
      : null;
  const composition: RequestMetaContextBudget["composition"] = {};
  if (raw.composition && typeof raw.composition === "object") {
    for (const { key } of CONTEXT_COMPOSITION_META) {
      const value = raw.composition[key];
      if (typeof value === "number" && Number.isFinite(value) && value > 0) {
        composition[key] = Math.floor(value);
      }
    }
  }
  return {
    windowTokens,
    maxOutputTokens,
    estimatedTotalTokens: estimated,
    trimmedHistoryCount: trimmed,
    composition,
  };
}

function sumNullable(values: ReadonlyArray<number | null>): number | null {
  let hasNumber = false;
  let total = 0;
  for (const val of values) {
    if (val !== null && Number.isFinite(val)) {
      hasNumber = true;
      total += val;
    }
  }
  return hasNumber ? total : null;
}

function mergeProvenance(
  provenances: ReadonlyArray<UsageProvenance | null>,
): UsageProvenance {
  const present = provenances.filter((p): p is UsageProvenance => p !== null);
  if (present.length === 0) return "unavailable";
  if (present.every(p => p === "provider")) return "provider";
  if (present.every(p => p === "unavailable")) return "unavailable";
  if (present.every(p => p === "provider" || p === "estimated")) return "estimated";
  return "partial";
}

function calibrateComposition(
  budget: RequestMetaContextBudget | null,
  usedTokens: number | null,
): ContextCompositionItem[] {
  if (usedTokens === null || usedTokens <= 0) return [];

  const rawEntries: Array<{ key: ContextCompositionKey; tokens: number }> = [];
  if (budget) {
    for (const { key } of CONTEXT_COMPOSITION_META) {
      const value = budget.composition[key];
      if (typeof value === "number" && value > 0) {
        rawEntries.push({ key, tokens: value });
      }
    }
  }

  const rawSum = rawEntries.reduce((sum, item) => sum + item.tokens, 0);
  if (rawEntries.length === 0 || rawSum <= 0) {
    return [
      {
        key: "other",
        label: CONTEXT_COMPOSITION_LABEL.get("other") ?? "其他",
        tokens: usedTokens,
        shareOfUsed: 1,
      },
    ];
  }

  let scaled: Array<{ key: ContextCompositionKey; tokens: number }>;
  if (rawSum === usedTokens) {
    scaled = rawEntries;
  } else {
    const exacts = rawEntries.map(item => {
      const exact = (item.tokens * usedTokens) / rawSum;
      const floored = Math.floor(exact);
      return {
        key: item.key,
        raw: item.tokens,
        tokens: floored,
        remainder: exact - floored,
      };
    });
    let remaining = usedTokens - exacts.reduce((sum, item) => sum + item.tokens, 0);
    const byRemainder = [...exacts].sort(
      (a, b) =>
        b.remainder - a.remainder ||
        b.raw - a.raw ||
        (CONTEXT_COMPOSITION_ORDER.get(a.key) ?? 0) -
          (CONTEXT_COMPOSITION_ORDER.get(b.key) ?? 0),
    );
    for (const item of byRemainder) {
      if (remaining <= 0) break;
      item.tokens += 1;
      remaining -= 1;
    }
    scaled = exacts
      .filter(item => item.tokens > 0)
      .map(item => ({ key: item.key, tokens: item.tokens }));
  }

  if (scaled.length === 0) {
    return [
      {
        key: "other",
        label: CONTEXT_COMPOSITION_LABEL.get("other") ?? "其他",
        tokens: usedTokens,
        shareOfUsed: 1,
      },
    ];
  }

  scaled.sort(
    (a, b) =>
      b.tokens - a.tokens ||
      (CONTEXT_COMPOSITION_ORDER.get(a.key) ?? 0) -
        (CONTEXT_COMPOSITION_ORDER.get(b.key) ?? 0),
  );

  return scaled.map(item => ({
    key: item.key,
    label: CONTEXT_COMPOSITION_LABEL.get(item.key) ?? item.key,
    tokens: item.tokens,
    shareOfUsed: item.tokens / usedTokens,
  }));
}

function splitCallTokens(call: ModelCallDetailRecord): {
  uncachedInput: number;
  cacheRead: number;
  cacheWrite: number;
  regularOutput: number;
  reasoning: number;
} {
  const tokensIn = call.tokensIn;
  const tokensOut = call.tokensOut;
  const rawCacheRead = Math.max(0, call.tokensCacheRead ?? 0);
  const rawCacheWrite = Math.max(0, call.tokensCacheWrite ?? 0);
  const rawReasoning = Math.max(0, call.tokensReasoning ?? 0);

  let cacheRead = rawCacheRead;
  let cacheWrite = rawCacheWrite;
  let uncachedInput = 0;
  if (tokensIn !== null) {
    cacheRead = Math.min(tokensIn, rawCacheRead);
    cacheWrite = Math.min(tokensIn - cacheRead, rawCacheWrite);
    uncachedInput = Math.max(0, tokensIn - cacheRead - cacheWrite);
  }

  let reasoning = rawReasoning;
  let regularOutput = 0;
  if (tokensOut !== null) {
    reasoning = Math.min(tokensOut, rawReasoning);
    regularOutput = Math.max(0, tokensOut - reasoning);
  }

  return { uncachedInput, cacheRead, cacheWrite, regularOutput, reasoning };
}

function matchesSelection(
  call: ModelCallDetailRecord,
  selection: ModelSelection,
): boolean {
  return (
    call.providerId === selection.providerId &&
    call.accountId === selection.accountId &&
    call.modelId === selection.modelId &&
    call.protocol === selection.protocol
  );
}

function compareCurrency(a: string, b: string): number {
  const rank = (code: string) => (code === "USD" ? 0 : code === "CNY" ? 1 : 2);
  return rank(a) - rank(b) || a.localeCompare(b);
}

function addRowCost(
  rowCosts: Map<TokenCategoryKey, Map<string, string[]>>,
  category: TokenCategoryKey,
  currency: string,
  amount: string,
) {
  let byCurrency = rowCosts.get(category);
  if (!byCurrency) {
    byCurrency = new Map();
    rowCosts.set(category, byCurrency);
  }
  const list = byCurrency.get(currency);
  if (list) list.push(amount);
  else byCurrency.set(currency, [amount]);
}

function isMainChatCall(meta: ParsedRequestMeta | null): boolean {
  return meta?.callRole !== "compaction";
}

function isCompactionCall(meta: ParsedRequestMeta | null): boolean {
  return meta?.callRole === "compaction";
}

export function aggregateConversationUsage(params: {
  store: IConversationStore;
  models: UsageModelInfoResolver;
  conversationId: string;
  selection?: ModelSelection;
  now?: () => Date;
}): ConversationUsageSummary {
  const { store, models, conversationId, selection } = params;
  const now = params.now ?? (() => new Date());

  const conversation = store.getConversation(conversationId);
  if (!conversation) {
    throw new ChatStoreError("CONVERSATION_NOT_FOUND", `会话不存在：${conversationId}`);
  }

  const allCalls = store.listConversationCallDetails
    ? store.listConversationCallDetails(conversationId)
    : [];
  const callEntries = allCalls.map(call => {
    const meta = parseRequestMeta(call.requestMetaJson);
    return {
      call,
      meta,
      budget: parseContextBudget(meta),
    };
  });

  const finalizedEntries = callEntries.filter(entry => entry.call.completedAt !== null);
  const compactionCount = finalizedEntries.filter(entry =>
    isCompactionCall(entry.meta),
  ).length;

  // Latest effective main-chat call for the current context window section.
  const finalizedMainEntries = finalizedEntries.filter(entry =>
    isMainChatCall(entry.meta),
  );
  let latestProviderEntry: (typeof callEntries)[number] | undefined;
  let latestEffectiveEntry: (typeof callEntries)[number] | undefined;
  for (let i = finalizedMainEntries.length - 1; i >= 0; i -= 1) {
    const entry = finalizedMainEntries[i]!;
    if (!latestProviderEntry && entry.call.tokensIn !== null) {
      latestProviderEntry = entry;
    }
    if (!latestEffectiveEntry) {
      const is2xx =
        entry.call.httpStatus === null ||
        (entry.call.httpStatus >= 200 && entry.call.httpStatus < 300);
      if (entry.call.tokensIn !== null || (is2xx && entry.budget !== null)) {
        latestEffectiveEntry = entry;
      }
    }
    if (latestProviderEntry && latestEffectiveEntry) break;
  }

  if (!latestEffectiveEntry && finalizedMainEntries.length > 0) {
    for (let i = finalizedMainEntries.length - 1; i >= 0; i -= 1) {
      const entry = finalizedMainEntries[i]!;
      if (entry.budget !== null) {
        latestEffectiveEntry = entry;
        break;
      }
    }
  }

  // Resolve target model for context-window evaluation.
  const latestCall = latestEffectiveEntry?.call ?? finalizedMainEntries.at(-1)?.call;
  const targetModelLookup = selection
    ? {
        providerId: selection.providerId,
        accountId: selection.accountId,
        modelId: selection.modelId,
        protocol: selection.protocol,
      }
    : conversation.defaultSelection
      ? {
          providerId: conversation.defaultSelection.providerId,
          accountId: conversation.defaultSelection.accountId,
          modelId: conversation.defaultSelection.modelId,
          protocol: conversation.defaultSelection.protocol,
        }
      : latestCall
        ? {
            providerId: latestCall.providerId,
            offeringId: latestCall.offeringId,
            accountId: latestCall.accountId,
            modelId: latestCall.modelId,
            protocol: latestCall.protocol,
          }
        : null;

  const targetModelInfo = targetModelLookup
    ? models.resolveUsageModelInfo(targetModelLookup)
    : null;

  const configuredWindowTokens =
    targetModelInfo?.configuredWindowTokens ??
    latestEffectiveEntry?.budget?.windowTokens ??
    null;
  const maxOutputTokens =
    targetModelInfo?.maxOutputTokens ??
    latestEffectiveEntry?.budget?.maxOutputTokens ??
    null;
  const referenceWindowTokens = targetModelInfo?.referenceWindowTokens ?? null;

  // Only pass upstream authoritative tokensIn when it was accepted by the same model
  // being evaluated (prevents falsely marking a smaller newly selected model as ignored).
  const observedInputTokens =
    latestProviderEntry &&
    (!selection || matchesSelection(latestProviderEntry.call, selection))
      ? latestProviderEntry.call.tokensIn
      : null;

  const windowResolution = resolveEffectiveContextWindow({
    configuredWindowTokens,
    referenceWindowTokens,
    maxOutputTokens,
    observedInputTokens,
  });

  let usedTokens: number | null;
  let usedSource: ConversationUsageSummary["context"]["usedSource"];
  if (finalizedMainEntries.length === 0) {
    usedTokens = 0;
    usedSource = "empty";
  } else if (latestProviderEntry && latestProviderEntry.call.tokensIn !== null) {
    usedTokens = latestProviderEntry.call.tokensIn;
    usedSource = "provider";
  } else if (latestEffectiveEntry?.budget) {
    usedTokens = latestEffectiveEntry.budget.estimatedTotalTokens;
    usedSource = "estimated";
  } else {
    usedTokens = null;
    usedSource = "estimated";
  }

  const composition = calibrateComposition(
    latestProviderEntry?.budget ?? latestEffectiveEntry?.budget ?? null,
    usedTokens,
  );
  const trimmedHistoryCount =
    latestProviderEntry?.budget?.trimmedHistoryCount ??
    latestEffectiveEntry?.budget?.trimmedHistoryCount ??
    0;

  // Cumulative token & cost aggregation across ALL finalized calls (including pre-compaction).
  const finalizedCalls = finalizedEntries.map(entry => entry.call);
  const distinctModels = new Set(
    finalizedCalls.map(c => `${c.providerId}:${c.offeringId}:${c.modelId}`),
  );

  const tokensIn = sumNullable(finalizedCalls.map(c => c.tokensIn));
  const tokensOut = sumNullable(finalizedCalls.map(c => c.tokensOut));
  const tokensCacheRead = sumNullable(finalizedCalls.map(c => c.tokensCacheRead));
  const tokensCacheWrite = sumNullable(finalizedCalls.map(c => c.tokensCacheWrite));
  const tokensReasoning = sumNullable(finalizedCalls.map(c => c.tokensReasoning));
  const totalTokens =
    tokensIn === null && tokensOut === null ? null : (tokensIn ?? 0) + (tokensOut ?? 0);
  const cacheHitRate =
    tokensIn !== null && tokensIn > 0 && tokensCacheRead !== null
      ? Math.min(1, tokensCacheRead / tokensIn)
      : null;
  const provenance = mergeProvenance(finalizedCalls.map(c => c.usageProvenance));

  const categoryTotals: Record<TokenCategoryKey, number> = {
    "uncached-input": 0,
    "cache-read": 0,
    "cache-write": 0,
    "regular-output": 0,
    reasoning: 0,
  };

  const currencyAccum = new Map<
    string,
    {
      amounts: string[];
      hasEstimated: boolean;
      hasPartial: boolean;
      hasIncluded: boolean;
    }
  >();
  const rowCosts = new Map<TokenCategoryKey, Map<string, string[]>>();

  const modelInfoCache = new Map<string, UsageModelResolution>();
  const resolveCallModelInfo = (call: ModelCallDetailRecord): UsageModelResolution => {
    const key = `${call.providerId}\0${call.offeringId}\0${call.accountId}\0${call.modelId}\0${call.protocol}`;
    let info = modelInfoCache.get(key);
    if (!info) {
      info = models.resolveUsageModelInfo({
        providerId: call.providerId,
        offeringId: call.offeringId,
        accountId: call.accountId,
        modelId: call.modelId,
        protocol: call.protocol,
      });
      modelInfoCache.set(key, info);
    }
    return info;
  };

  let pricedCallCount = 0;
  let unpricedCallCount = 0;
  let hasPartialEstimate = false;

  for (const call of finalizedCalls) {
    const split = splitCallTokens(call);
    categoryTotals["uncached-input"] += split.uncachedInput;
    categoryTotals["cache-read"] += split.cacheRead;
    categoryTotals["cache-write"] += split.cacheWrite;
    categoryTotals["regular-output"] += split.regularOutput;
    categoryTotals.reasoning += split.reasoning;

    const modelInfo = resolveCallModelInfo(call);
    const rateCard = modelInfo.rateCard;
    if (!rateCard) {
      unpricedCallCount += 1;
      continue;
    }
    if (call.tokensIn === null && call.tokensOut === null) {
      unpricedCallCount += 1;
      continue;
    }

    const meters: Record<string, number> = {};
    if (call.tokensIn !== null) {
      meters.inputTokens = call.tokensIn;
      meters.promptTotalTokens = call.tokensIn;
      meters.uncachedInputTokens = split.uncachedInput;
      meters.cachedInputTokens = split.cacheRead;
      meters.cacheWriteTokens = split.cacheWrite;
      const cacheReadLines = rateCard.chargeLines.filter(line =>
        line.meter.startsWith("cachedInputTokens."),
      );
      if (cacheReadLines.length === 1) {
        meters[cacheReadLines[0]!.meter] = split.cacheRead;
      }
      const cacheWriteLines = rateCard.chargeLines.filter(line =>
        line.meter.startsWith("cacheWriteTokens."),
      );
      if (cacheWriteLines.length === 1) {
        meters[cacheWriteLines[0]!.meter] = split.cacheWrite;
      }
    }
    if (call.tokensOut !== null) {
      meters.outputTokens = call.tokensOut;
      meters.nonReasoningOutputTokens = split.regularOutput;
      meters.reasoningTokens = split.reasoning;
    }

    const workload: BillingWorkload = {
      meters,
      ...(call.startedAt ? { time: call.startedAt } : {}),
    };

    let estimate;
    try {
      estimate = estimateCharge(rateCard, workload);
    } catch {
      unpricedCallCount += 1;
      continue;
    }

    if (estimate.status === "unknown" || estimate.status === "blocked") {
      unpricedCallCount += 1;
      continue;
    }

    pricedCallCount += 1;
    if (estimate.status === "partial") {
      hasPartialEstimate = true;
      unpricedCallCount += 1;
    }

    const currency = estimate.currency;
    let bucket = currencyAccum.get(currency);
    if (!bucket) {
      bucket = {
        amounts: [],
        hasEstimated: false,
        hasPartial: false,
        hasIncluded: false,
      };
      currencyAccum.set(currency, bucket);
    }
    bucket.amounts.push(estimate.subtotal);
    if (estimate.status === "partial") bucket.hasPartial = true;
    else if (estimate.status === "included") bucket.hasIncluded = true;
    else bucket.hasEstimated = true;

    const hasSeparateCacheReadLine = estimate.lines.some(
      line =>
        line.amount !== null &&
        (line.meter === "cachedInputTokens" ||
          line.meter.startsWith("cachedInputTokens.")),
    );
    const hasSeparateCacheWriteLine = estimate.lines.some(
      line =>
        line.amount !== null &&
        (line.meter === "cacheWriteTokens" || line.meter.startsWith("cacheWriteTokens.")),
    );
    const hasSeparateReasoningLine = estimate.lines.some(
      line => line.amount !== null && line.meter === "reasoningTokens",
    );

    for (const line of estimate.lines) {
      if (line.amount === null) continue;
      if (line.meter === "uncachedInputTokens") {
        addRowCost(rowCosts, "uncached-input", currency, line.amount);
      } else if (line.meter === "inputTokens") {
        if (
          !hasSeparateCacheReadLine &&
          !hasSeparateCacheWriteLine &&
          (split.cacheRead > 0 || split.cacheWrite > 0)
        ) {
          const [uncachedAmt, readAmt, writeAmt] = splitDecimalAmount(line.amount, [
            split.uncachedInput,
            split.cacheRead,
            split.cacheWrite,
          ]);
          if (split.uncachedInput > 0) {
            addRowCost(rowCosts, "uncached-input", currency, uncachedAmt!);
          }
          if (split.cacheRead > 0) {
            addRowCost(rowCosts, "cache-read", currency, readAmt!);
          }
          if (split.cacheWrite > 0) {
            addRowCost(rowCosts, "cache-write", currency, writeAmt!);
          }
        } else {
          addRowCost(rowCosts, "uncached-input", currency, line.amount);
        }
      } else if (
        line.meter === "cachedInputTokens" ||
        line.meter.startsWith("cachedInputTokens.")
      ) {
        addRowCost(rowCosts, "cache-read", currency, line.amount);
      } else if (
        line.meter === "cacheWriteTokens" ||
        line.meter.startsWith("cacheWriteTokens.")
      ) {
        addRowCost(rowCosts, "cache-write", currency, line.amount);
      } else if (line.meter === "nonReasoningOutputTokens") {
        addRowCost(rowCosts, "regular-output", currency, line.amount);
      } else if (line.meter === "reasoningTokens") {
        addRowCost(rowCosts, "reasoning", currency, line.amount);
      } else if (line.meter === "outputTokens") {
        if (!hasSeparateReasoningLine && split.reasoning > 0) {
          const [regAmt, reasonAmt] = splitDecimalAmount(line.amount, [
            split.regularOutput,
            split.reasoning,
          ]);
          if (split.regularOutput > 0) {
            addRowCost(rowCosts, "regular-output", currency, regAmt!);
          }
          addRowCost(rowCosts, "reasoning", currency, reasonAmt!);
        } else {
          addRowCost(rowCosts, "regular-output", currency, line.amount);
        }
      }
    }
  }

  const rows: TokenBreakdownRow[] = [];
  if (totalTokens !== null && totalTokens > 0) {
    for (const { key, label } of TOKEN_CATEGORY_META) {
      const tokens = categoryTotals[key];
      if (tokens <= 0) continue;
      const byCurrency = rowCosts.get(key);
      const costs =
        byCurrency && byCurrency.size > 0
          ? [...byCurrency.entries()]
              .sort(([a], [b]) => compareCurrency(a, b))
              .map(([currency, amounts]) => ({
                currency,
                amount: sumDecimalAmounts(amounts),
              }))
          : undefined;
      rows.push({
        key,
        label,
        tokens,
        shareOfTotal: tokens / totalTokens,
        ...(costs ? { costs } : {}),
      });
    }
  }

  let cost: ConversationUsageSummary["cost"] = null;
  if (pricedCallCount > 0) {
    const totals: CurrencyCostTotal[] = [...currencyAccum.entries()]
      .sort(([a], [b]) => compareCurrency(a, b))
      .map(([currency, bucket]) => {
        const status: CurrencyCostTotal["status"] = bucket.hasPartial
          ? "partial"
          : bucket.hasIncluded && !bucket.hasEstimated
            ? "included"
            : "estimated";
        return {
          currency,
          amount: sumDecimalAmounts(bucket.amounts),
          status,
        };
      });
    const pricingCoverage: NonNullable<
      ConversationUsageSummary["cost"]
    >["pricingCoverage"] =
      unpricedCallCount === 0 &&
      !hasPartialEstimate &&
      totals.every(t => t.status === "included")
        ? "included"
        : unpricedCallCount === 0 && !hasPartialEstimate
          ? "full"
          : "partial";
    cost = {
      totals,
      pricingCoverage,
      unpricedCallCount,
    };
  }

  const updatedAt =
    finalizedCalls.at(-1)?.completedAt ?? conversation.updatedAt ?? now().toISOString();

  return {
    conversationId,
    callCount: finalizedCalls.length,
    distinctModelCount: distinctModels.size,
    compactionCount,
    context: {
      windowTokens: windowResolution.effectiveWindowTokens,
      configuredWindowTokens: windowResolution.configuredWindowTokens,
      referenceWindowTokens: windowResolution.referenceWindowTokens,
      windowStatus: windowResolution.status,
      ...(windowResolution.anomalyReason !== undefined
        ? { windowAnomalyReason: windowResolution.anomalyReason }
        : {}),
      maxOutputTokens,
      usedTokens,
      usedSource,
      trimmedHistoryCount,
      composition,
    },
    tokens: {
      totalTokens,
      tokensIn,
      tokensOut,
      tokensCacheRead,
      tokensCacheWrite,
      tokensReasoning,
      cacheHitRate,
      provenance,
      rows,
    },
    cost,
    updatedAt,
  };
}
