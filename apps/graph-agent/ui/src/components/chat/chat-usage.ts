import type {
  ChatCandidateEndpoint,
  ContextCompositionKey,
  ContextUsageSnapshot,
  ContextWindowAnomalyReason,
  ContextWindowStatus,
  ConversationUsageSummary,
  TokenCategoryKey,
} from "@astra-conductor/contract/graph-agent";

export type UsageRingTone =
  | "ok"
  | "warning"
  | "danger"
  | "critical"
  | "exceeded"
  | "unknown";

export interface UsageToneAssessment {
  readonly tone: UsageRingTone;
  readonly statusLabel: string;
  /** Used / window ratio (0..∞), or null when no valid denominator or no used sample. */
  readonly ratio: number | null;
  /** Percentage (0..∞), or null when ratio is null. */
  readonly usedPct: number | null;
  /** Ring fill fraction clamped to [0, 1] for SVG stroke-dashoffset. */
  readonly ringFill: number;
}

export const TOKEN_CATEGORY_COLOR_VAR: Record<TokenCategoryKey, string> = {
  "uncached-input": "var(--chart-series-1)",
  "cache-read": "var(--chart-series-2)",
  "cache-write": "var(--chart-series-3)",
  "regular-output": "var(--chart-series-4)",
  reasoning: "var(--chart-series-6)",
};

export const CONTEXT_COMPOSITION_SHADE: Record<ContextCompositionKey, number> = {
  messages: 1,
  "system-tools": 0.78,
  "system-prompt": 0.6,
  "mcp-tools": 0.48,
  skills: 0.36,
  other: 0.25,
};

const MIN_PLAUSIBLE_CONTEXT_WINDOW_TOKENS = 4096;

/**
 * Maps current context usage to the exact PolyQuota remaining-quota color & threshold scale:
 * - remaining > 50%  (used < 50%)       -> ok (green)
 * - 20% < rem <= 50% (50% <= used < 80%) -> warning (amber)
 * - 5% < rem <= 20%  (80% <= used < 95%) -> danger (red)
 * - rem <= 5%        (95% <= used <= 100%) -> critical (deep red)
 * - used > window    (windowStatus === "exceeded" or ratio > 1) -> exceeded (full amber + dot)
 * - ignored / unconfigured / empty / unavailable -> unknown (neutral)
 */
export function resolveUsageTone(context: ContextUsageSnapshot): UsageToneAssessment {
  if (context.windowStatus === "ignored") {
    return {
      tone: "unknown",
      statusLabel: "已忽略异常上限",
      ratio: null,
      usedPct: null,
      ringFill: 0,
    };
  }
  if (
    context.windowStatus === "unconfigured" ||
    context.windowTokens === null ||
    context.windowTokens <= 0
  ) {
    return {
      tone: "unknown",
      statusLabel: "未配置上限",
      ratio: null,
      usedPct: null,
      ringFill: 0,
    };
  }
  if (context.usedSource === "empty" && (context.usedTokens ?? 0) === 0) {
    return {
      tone: "unknown",
      statusLabel: "空会话",
      ratio: 0,
      usedPct: 0,
      ringFill: 0,
    };
  }
  if (context.usedTokens === null) {
    return {
      tone: "unknown",
      statusLabel: "暂无用量",
      ratio: null,
      usedPct: null,
      ringFill: 0,
    };
  }

  const ratio = Math.max(0, context.usedTokens / context.windowTokens);
  const usedPct = ratio * 100;
  const remainingPct = 100 - usedPct;

  if (context.windowStatus === "exceeded" || ratio > 1) {
    return {
      tone: "exceeded",
      statusLabel: "超出配置上限",
      ratio,
      usedPct,
      ringFill: 1,
    };
  }
  if (remainingPct <= 5) {
    return {
      tone: "critical",
      statusLabel: "接近上限",
      ratio,
      usedPct,
      ringFill: Math.min(1, ratio),
    };
  }
  if (remainingPct <= 20) {
    return {
      tone: "danger",
      statusLabel: "紧张",
      ratio,
      usedPct,
      ringFill: Math.min(1, ratio),
    };
  }
  if (remainingPct <= 50) {
    return {
      tone: "warning",
      statusLabel: "偏高",
      ratio,
      usedPct,
      ringFill: Math.min(1, ratio),
    };
  }
  return {
    tone: "ok",
    statusLabel: "充裕",
    ratio,
    usedPct,
    ringFill: Math.min(1, ratio),
  };
}

export function buildEmptyDraftUsageSummary(
  endpoint: Pick<ChatCandidateEndpoint, "contextWindow" | "maxOutputTokens"> | null,
): ConversationUsageSummary {
  const configured =
    typeof endpoint?.contextWindow === "number" &&
    Number.isFinite(endpoint.contextWindow) &&
    endpoint.contextWindow > 0
      ? Math.floor(endpoint.contextWindow)
      : null;
  const maxOutput =
    typeof endpoint?.maxOutputTokens === "number" &&
    Number.isFinite(endpoint.maxOutputTokens) &&
    endpoint.maxOutputTokens > 0
      ? Math.floor(endpoint.maxOutputTokens)
      : null;

  let windowStatus: ContextWindowStatus = "valid";
  let windowAnomalyReason: ContextWindowAnomalyReason | undefined;
  let windowTokens: number | null = configured;

  if (configured === null) {
    windowStatus = "unconfigured";
    windowTokens = null;
  } else if (configured < MIN_PLAUSIBLE_CONTEXT_WINDOW_TOKENS) {
    windowStatus = "ignored";
    windowAnomalyReason = "too-small";
    windowTokens = null;
  } else if (maxOutput !== null && configured <= maxOutput) {
    windowStatus = "ignored";
    windowAnomalyReason = "lte-max-output";
    windowTokens = null;
  }

  return {
    conversationId: "",
    callCount: 0,
    distinctModelCount: 0,
    compactionCount: 0,
    context: {
      windowTokens,
      configuredWindowTokens: configured,
      referenceWindowTokens: null,
      windowStatus,
      ...(windowAnomalyReason ? { windowAnomalyReason } : {}),
      maxOutputTokens: maxOutput,
      usedTokens: 0,
      usedSource: "empty",
      trimmedHistoryCount: 0,
      composition: [],
    },
    tokens: {
      totalTokens: null,
      tokensIn: null,
      tokensOut: null,
      tokensCacheRead: null,
      tokensCacheWrite: null,
      tokensReasoning: null,
      cacheHitRate: null,
      provenance: "unavailable",
      rows: [],
    },
    cost: null,
    updatedAt: "",
  };
}

export function formatCompactTokens(
  tokens: number | null,
  options?: { trimTrailingZero?: boolean },
): string {
  if (tokens === null || !Number.isFinite(tokens)) return "—";
  const abs = Math.abs(tokens);
  const trim = (text: string) =>
    options?.trimTrailingZero ? text.replace(/\.0+$/, "") : text;
  if (abs >= 1_000_000) {
    const val = tokens / 1_000_000;
    const digits = abs >= 10_000_000 ? 1 : 2;
    return `${trim(val.toFixed(digits))}M`;
  }
  if (abs >= 1_000) {
    const val = tokens / 1_000;
    return `${trim(val.toFixed(1))}K`;
  }
  return Math.round(tokens).toLocaleString("en-US");
}

export function formatExactTokens(tokens: number | null): string {
  if (tokens === null || !Number.isFinite(tokens)) return "未上报";
  return Math.round(tokens).toLocaleString("en-US");
}

export function formatSharePercent(ratio: number | null): string {
  if (ratio === null || !Number.isFinite(ratio)) return "—";
  const pct = ratio * 100;
  if (pct > 0 && pct < 0.1) return "<0.1%";
  return `${pct.toFixed(1)}%`;
}

const CURRENCY_SYMBOLS: Record<string, string> = {
  USD: "$",
  CNY: "¥",
  EUR: "€",
  GBP: "£",
  JPY: "¥",
};

export function formatCurrencyAmount(currency: string, amount: string): string {
  const symbol = CURRENCY_SYMBOLS[currency] ?? `${currency} `;
  const numeric = Number(amount);
  if (!Number.isFinite(numeric)) return `${symbol}${amount}`;
  if (numeric === 0) return `${symbol}0.00`;
  const abs = Math.abs(numeric);
  const sign = numeric < 0 ? "-" : "";
  if (abs < 0.0001) return `<${sign}${symbol}0.0001`;
  if (abs < 0.01) return `${sign}${symbol}${abs.toFixed(4)}`;
  if (abs < 1) {
    const fixed = abs.toFixed(4).replace(/0+$/, "");
    const decimals = fixed.split(".")[1]?.length ?? 0;
    return `${sign}${symbol}${decimals < 2 ? abs.toFixed(2) : fixed}`;
  }
  return `${sign}${symbol}${abs.toFixed(2)}`;
}

export function describeWindowAnomaly(context: ContextUsageSnapshot): string {
  const configuredText = formatCompactTokens(context.configuredWindowTokens, {
    trimTrailingZero: true,
  });
  const referenceText = context.referenceWindowTokens
    ? formatCompactTokens(context.referenceWindowTokens, { trimTrailingZero: true })
    : null;
  switch (context.windowAnomalyReason) {
    case "too-small":
      return `已忽略异常上下文上限（${configuredText} 过小，疑似漏填单位），请在模型配置中核对。`;
    case "lte-max-output":
      return `已忽略异常上下文上限（${configuredText} 不大于最大输出上限），请在模型配置中核对。`;
    case "far-below-reference":
      return referenceText
        ? `已忽略异常上下文上限（配置值 ${configuredText} 远低于目录参考 ${referenceText}，疑似漏填位数），请在模型配置中核对。`
        : `已忽略异常上下文上限（配置值 ${configuredText} 远低于模型目录参考值），请在模型配置中核对。`;
    case "greatly-exceeded":
      return `已忽略异常上下文上限（实测输入已大幅超过配置值 ${configuredText}），请在模型配置中核对。`;
    default:
      return `已忽略异常上下文上限（${configuredText}），请在模型配置中核对。`;
  }
}

export function formatUsageRingTooltip(summary: ConversationUsageSummary): string {
  const assessment = resolveUsageTone(summary.context);
  const { context } = summary;
  if (context.windowStatus === "ignored") {
    const usedText = formatCompactTokens(context.usedTokens);
    return `上下文容量：已用 ${usedText}（已忽略异常上限 ${formatCompactTokens(context.configuredWindowTokens, { trimTrailingZero: true })}），点击查看会话用量`;
  }
  if (context.windowStatus === "unconfigured" || context.windowTokens === null) {
    const usedText =
      context.usedTokens !== null
        ? `已用 ${formatCompactTokens(context.usedTokens)}`
        : "暂无用量";
    return `上下文容量：${usedText}（未配置上限），点击查看会话用量`;
  }
  if (context.usedSource === "empty" && (context.usedTokens ?? 0) === 0) {
    return `上下文容量：0 / ${formatCompactTokens(context.windowTokens, { trimTrailingZero: true })}（空会话），点击查看会话用量`;
  }
  const usedText = formatCompactTokens(context.usedTokens);
  const limitText = formatCompactTokens(context.windowTokens, { trimTrailingZero: true });
  const pctText = assessment.usedPct !== null ? `${assessment.usedPct.toFixed(1)}%` : "—";
  return `上下文容量：${pctText}（${usedText} / ${limitText} · ${assessment.statusLabel}），点击查看会话用量`;
}
