import type {
  ModelPrice,
  RateCard,
  RateCondition,
  ProviderOperation,
} from "@astra-conductor/contract/common";
import { decimalAmount } from "../model-response.js";
import { parseRateCard } from "../../model-catalog/pricing.js";

export interface OpenRouterSkippedItem {
  field: string;
  label: string;
  reason: string;
}

const priceFieldLabels: Record<string, string> = {
  prompt: "输入单价",
  completion: "输出单价",
  input_cache_read: "缓存读取单价",
  input_cache_write: "缓存写入单价",
  image: "输入图像单价",
  image_output: "图像输出单价",
  image_token: "图像输入 token 单价",
  request: "单次请求费",
  web_search: "联网搜索单价",
  internal_reasoning: "推理 token 单价",
  audio: "音频输入单价",
  audio_output: "音频输出单价",
  input_audio_cache: "音频缓存单价",
  input_cache_write_1h: "1 小时缓存写入单价",
};

const meters: Record<string, [string, string, ModelPrice["kind"]?]> = {
  prompt: ["uncachedInputTokens", "tokens", "input"],
  completion: ["outputTokens", "tokens", "output"],
  input_cache_read: ["cachedInputTokens", "tokens", "cache-read"],
  input_cache_write: ["cacheWriteTokens", "tokens", "cache-write"],
  image: ["inputImages", "image"],
  image_output: ["outputImageTokens", "tokens"],
  image_token: ["inputImageTokens", "tokens"],
  request: ["requests", "request"],
  web_search: ["webSearches", "search"],
  internal_reasoning: ["reasoningTokens", "tokens"],
  audio: ["inputAudioTokens", "tokens"],
  audio_output: ["outputAudioTokens", "tokens"],
  input_audio_cache: ["cachedAudioTokens", "tokens"],
  input_cache_write_1h: ["cacheWrite1hTokens", "tokens"],
};
function normalized(raw: unknown, unit: string) {
  const value = decimalAmount(raw);
  if (value === undefined) return;
  const [whole, fraction = ""] = value.split(".");
  const shifted =
    unit === "tokens"
      ? (whole + fraction.padEnd(6, "0").slice(0, 6)).replace(/^0+(?=\d)/, "") +
        (fraction.length > 6 ? "." + fraction.slice(6) : "")
      : value;
  return /^\d{1,28}(?:\.\d{1,24})?$/.test(shifted) ? shifted : undefined;
}
const week = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
function clock(value: unknown) {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > 2359 ||
    value % 100 >= 60
  )
    return;
  const digits = String(value).padStart(4, "0");
  return digits.slice(0, 2) + ":" + digits.slice(2);
}
function condition(row: Record<string, unknown>) {
  const when: RateCondition = {};
  for (const key of Object.keys(row))
    if (
      !Object.hasOwn(meters, key) &&
      !["utc_start", "utc_end", "utc_days", "min_prompt_tokens"].includes(key)
    )
      return;
  if ("min_prompt_tokens" in row) {
    const n = row.min_prompt_tokens;
    if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0) return;
    when.meter = "inputTokens";
    when.above = n;
  }
  if ("utc_start" in row || "utc_end" in row) {
    const a = clock(row.utc_start),
      b = clock(row.utc_end);
    if (!a || !b || a === b) return;
    when.timeZone = "UTC";
    when.windows = [[a, b]];
  }
  if ("utc_days" in row) {
    if (!Array.isArray(row.utc_days) || !row.utc_days.length || row.utc_days.length > 7) return;
    when.weekdays = row.utc_days.map((day) => week.indexOf(day) + 1);
    if (when.weekdays.includes(0)) return;
    when.timeZone = "UTC";
  }
  return Object.keys(when).length ? when : undefined;
}
export function routerPrices(
  modelId: string,
  raw: Record<string, unknown>,
  source: RateCard["source"],
  revision: string,
  operations: ProviderOperation[],
) {
  const prices: ModelPrice[] = [],
    skipped: OpenRouterSkippedItem[] = [];
  const card: RateCard = {
    rateCardId: "openrouter/" + modelId,
    revision,
    currency: "USD",
    chargeLines: [],
    overrides: [],
    entitlements: [],
    source,
  };
  const originals: {
    field: string;
    value: string;
    unit: string;
    operation: ProviderOperation | undefined;
  }[] = [];
  for (const [field, value] of Object.entries(raw)) {
    if (field === "overrides") continue;
    const fieldLabel = priceFieldLabels[field] ?? field;
    if (!Object.hasOwn(meters, field)) {
      skipped.push({ field, label: fieldLabel, reason: "未识别计费项" });
      continue;
    }
    const [meter, unit, kind] = meters[field];
    const amount = normalized(value, unit);
    if (amount === undefined) {
      skipped.push({ field, label: fieldLabel, reason: "非固定或超出精度的报价" });
      continue;
    }
    originals.push({
      field,
      value: String(value),
      unit,
      operation:
        field === "image_output" ? "image-generation" : field === "image" ? "chat" : operations[0],
    });
    card.chargeLines.push({
      lineId: field,
      meter,
      amount,
      per: { quantity: unit === "tokens" ? 1000000 : 1, unit },
    });
    if (kind)
      prices.push({
        kind,
        currency: "USD",
        unit: "1M tokens",
        tier: null,
        durationSeconds: null,
        amount,
      });
  }
  if (Array.isArray(raw.overrides)) {
    for (const [i, entry] of raw.overrides.entries()) {
      const row: Record<string, unknown> = entry && typeof entry === "object" ? entry : {};
      const when = condition(row);
      const setAmounts: Record<string, string> = {};
      for (const line of card.chargeLines) {
        const amount = normalized(row[line.lineId], line.per.unit);
        if (amount !== undefined) setAmounts[line.lineId] = amount;
      }
      if (!when || !Object.keys(setAmounts).length || i >= 500) {
        skipped.push({
          field: `pricing.overrides[${i}]`,
          label: `条件费率 #${i + 1}`,
          reason: "条件规则无法无损转换",
        });
        continue;
      }
      card.overrides.push({ ruleId: "override-" + i, mode: "replace", when, setAmounts });
    }
  }
  return {
    prices,
    originals,
    skipped,
    catalogRateCard: card.chargeLines.length ? parseRateCard(card) : undefined,
  };
}
