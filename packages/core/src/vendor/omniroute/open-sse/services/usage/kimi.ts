/**
 * usage/kimi.ts — Kimi Coding (kimi-coding / kimi-coding-apikey) usage fetcher + helpers.
 *
 * Extracted from services/usage.ts (god-file decomposition): the Kimi family — the coding
 * API config, membership-level → display-name mapping, and the getKimiUsage fetcher that
 * probes the official /v1/usages endpoint. Depends only on the sibling scalar/quota leaves
 * plus safePercentage — no host coupling — so it lives as a co-located provider leaf.
 * usage.ts imports getKimiUsage (dispatcher). Behavior-preserving move.
 *
 * [astra] deviations from upstream commit 3ee283bb944d6d62cc219f74317d5186942e1780:
 * - HTTP transport is injected (`fetchImpl`) so the desktop host owns the network path.
 * - The API root is a parameter (`apiBaseUrl`): mainland-cn and global subscriptions
 *   live on different hosts.
 * - The Kimi Code CLI fingerprint (X-Msh-* identity headers + `kimi-code-cli/<version>`
 *   User-Agent) is sent only when the caller persisted `clientIdentity = "kimi-code-cli"`
 *   (explicit user opt-in). The default OAuth request carries a truthful User-Agent
 *   instead; `userAgent` is supplied by the caller so the leaf stays product-neutral.
 * - The ratio-pool shape is parsed alongside the legacy count shape: `usages.limit_5h` /
 *   `limit_7d` / `limit_month_total` / `limit_month_code` carry `used_ratio` (used
 *   fraction) and `reset_time`. When a count reading and a ratio pool describe one
 *   window and the same reset instant (±2 s), the more exhausted reading wins; otherwise
 *   a valid ratio pool is authoritative for its window and never borrows unmatched
 *   counts. `limit_month_code` is Kimi Code's share of the monthly pool, not a limit, so
 *   it is reported separately. Sources: steipete/CodexBar issues #3694 / #3754 / #4306 and
 *   PR #4311 (commit a26ca57b518667a659d69524c473af2735069612).
 * - `plan` is the tier name only. Upstream's "Kimi Coding" service-name fallback is
 *   dropped so an unknown tier reads as "no plan" instead of an unrecognized one;
 *   `LEVEL_UNSPECIFIED` (the protobuf zero value) counts as unknown too.
 * - A successful response without quota windows is a plain success (upstream flagged it
 *   with a `message`); `unrecognizedKeys` lists the keys of bodies this leaf knows none
 *   of, which is a suspected format change rather than "connected, no windows".
 * - Every quota carries `rawAmounts` so the host can tell raw counts from the
 *   percentage-synthesis scales (ratio pools, utilization fallbacks).
 * - Strict-TypeScript narrowings only; legacy count parsing is otherwise unchanged.
 */

import { safePercentage } from "@omniroute/src/shared/utils/formatting.ts";
import {
  KIMI_CODE_ADDITIONAL_CREDITS_URL,
  type KimiBillingStatus,
} from "@omniroute/src/shared/utils/kimiBilling.ts";
import {
  buildKimiCodeIdentityHeaders,
  getKimiCodeCliUserAgent,
} from "../../config/providers/registry/kimi/coding/runtime.ts";
import { KIMI_CODE_CLI_IDENTITY } from "@omniroute/src/lib/oauth/providers/kimi-coding.ts";
import { toRecord, toNumber } from "./scalars.ts";
import { createQuotaFromUsage, type UsageQuota, parseResetTime } from "./quota.ts";

type JsonRecord = Record<string, unknown>;

// Kimi Coding API config
const KIMI_CONFIG = {
  baseUrl: "https://api.kimi.com/coding/v1",
  apiVersion: "2023-06-01",
};

const KIMI_BOOSTER_FIXED_POINT_PER_CENT = 1_000_000;

function toInteger(value: unknown): number | null {
  const parsed = toNumber(value, Number.NaN);
  return Number.isFinite(parsed) ? Math.trunc(parsed) : null;
}

function fixedPointToCents(value: number): number {
  const cents = value / KIMI_BOOSTER_FIXED_POINT_PER_CENT;
  if (cents > 0 && cents < 1) return 1;
  return Math.round(cents);
}

function parseKimiMoney(value: unknown): { cents: number; currency: string } | null {
  const money = toRecord(value);
  const cents = toInteger(money.priceInCents);
  const currency = money.currency;
  if (
    cents === null ||
    cents < 0 ||
    typeof currency !== "string" ||
    !/^[A-Za-z]{3}$/.test(currency)
  ) {
    return null;
  }
  return { cents, currency: currency.toUpperCase() };
}

function parseKimiExtraUsageStatus(value: unknown): KimiBillingStatus["extraUsageStatus"] {
  switch (value) {
    case "STATUS_ACTIVE":
      return "enabled";
    case "STATUS_DISABLED":
      return "disabled";
    case "STATUS_FROZEN":
      return "frozen";
    default:
      return "unavailable";
  }
}

function parseKimiBoosterWallet(value: unknown): KimiBillingStatus | null {
  const wallet = toRecord(value);
  const balance = toRecord(wallet.balance);
  if (balance.type !== "BOOSTER") return null;

  const amount = toInteger(balance.amount);
  const amountLeft = toInteger(balance.amountLeft);
  const monthlyLimit = parseKimiMoney(wallet.monthlyChargeLimit);
  const monthlyUsed = parseKimiMoney(wallet.monthlyUsed);
  const autoRefillCharge = parseKimiMoney(wallet.autoRefillCharge);
  const autoRefillThreshold = parseKimiMoney(wallet.autoRefillThreshold);
  const extraUsageStatus = parseKimiExtraUsageStatus(wallet.status);
  const hasWalletEvidence =
    (amount !== null && amount > 0) ||
    amountLeft !== null ||
    monthlyLimit !== null ||
    monthlyUsed !== null ||
    extraUsageStatus !== "unavailable";
  if (!hasWalletEvidence) return null;

  const currency =
    monthlyLimit?.currency ??
    monthlyUsed?.currency ??
    autoRefillCharge?.currency ??
    autoRefillThreshold?.currency ??
    "USD";

  return {
    currency,
    // Proto JSON omits numeric zero values. Production therefore returns a
    // BOOSTER balance record without amount/amountLeft when the preserved
    // balance is exactly zero; treat that as an explicit zero, not unknown.
    extraCreditsMinorUnits:
      amountLeft === null || amountLeft < 0 ? 0 : fixedPointToCents(amountLeft),
    monthlyUsedMinorUnits: monthlyUsed?.cents ?? 0,
    monthlyLimitEnabled: wallet.monthlyChargeLimitEnabled === true,
    monthlyLimitMinorUnits: monthlyLimit?.cents ?? 0,
    extraUsageStatus,
    additionalCreditsUrl: KIMI_CODE_ADDITIONAL_CREDITS_URL,
  };
}

function buildKimiBillingStatus(value: unknown): KimiBillingStatus {
  return (
    parseKimiBoosterWallet(value) ?? {
      currency: "USD",
      extraUsageStatus: "unavailable",
      additionalCreditsUrl: KIMI_CODE_ADDITIONAL_CREDITS_URL,
    }
  );
}

function optionalNumber(value: unknown): number | null {
  if (typeof value !== "number" && typeof value !== "string") return null;
  const parsed = toNumber(value, Number.NaN);
  return Number.isFinite(parsed) ? parsed : null;
}

/** A reported counter: absent, negative or above `max` all read as "not reported". */
function reportedCount(value: unknown, max = Number.POSITIVE_INFINITY): number | null {
  const parsed = optionalNumber(value);
  return parsed !== null && parsed >= 0 && parsed <= max ? parsed : null;
}

/** [astra] A count window plus whether upstream actually reported a reading for it. */
interface KimiCountQuota {
  quota: UsageQuota;
  reliable: boolean;
}

function createKimiCountQuota(value: unknown): KimiCountQuota | null {
  const detail = toRecord(value);
  const limit = optionalNumber(detail.limit ?? detail.Limit);
  if (limit === null || limit <= 0) return null;

  // `used` is authoritative (it may exceed the limit during overage); otherwise a
  // remaining balance inside [0, limit] derives it. Neither field is a silent zero —
  // a sentinel, not a confirmed reading — so the window is marked unreliable.
  const used = reportedCount(detail.used ?? detail.Used);
  const remaining = reportedCount(detail.remaining ?? detail.Remaining, limit);
  return {
    quota: {
      ...createQuotaFromUsage(
        used ?? (remaining === null ? 0 : limit - remaining),
        limit,
        detail.resetTime ?? detail.reset_at ?? detail.resetAt
      ),
      rawAmounts: true,
    },
    reliable: used !== null || remaining !== null,
  };
}

/** [astra] New-plan windows are ratio pools: a used fraction plus the reset instant. */
interface KimiRatioPool {
  usedRatio: number;
  resetAt: string | null;
}

function parseKimiRatioPool(value: unknown): KimiRatioPool | null {
  const pool = toRecord(value);
  const usedRatio = optionalNumber(pool.used_ratio ?? pool.usedRatio);
  if (usedRatio === null || usedRatio < 0) return null;
  return { usedRatio, resetAt: parseResetTime(pool.reset_time ?? pool.resetTime) };
}

function roundHundredths(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Ratio pools are a percentage scale (total 100), never raw request counts. */
function createKimiRatioQuota(pool: KimiRatioPool, displayName: string): UsageQuota {
  const used = roundHundredths(Math.min(100, pool.usedRatio * 100));
  const remaining = roundHundredths(100 - used);
  return {
    used,
    total: 100,
    remaining,
    remainingPercentage: remaining,
    resetAt: pool.resetAt,
    unlimited: false,
    rawAmounts: false,
    displayName,
  };
}

/** Legacy and ratio clocks for one window can skew by about 1.5 seconds. */
const KIMI_RATIO_RESET_TOLERANCE_MS = 2_000;

function sharesResetInstant(a: string | null, b: string | null): boolean {
  if (!a || !b) return false;
  return Math.abs(new Date(a).getTime() - new Date(b).getTime()) <= KIMI_RATIO_RESET_TOLERANCE_MS;
}

/**
 * [astra] Fold a ratio pool into a window that may already carry a count reading.
 * An invalid pool leaves the counts alone. Without counts the pool becomes the window.
 * With counts, the counts survive only when they are a real reading of the same period
 * (reset instants within the tolerance) and are the more exhausted of the two; equal
 * readings keep the ratio pool's precision.
 */
function applyKimiRatioWindow(
  quotas: Record<string, UsageQuota>,
  count: KimiCountQuota | null,
  countKey: string,
  ratio: KimiRatioPool | null,
  displayName: string
): void {
  if (!ratio) return;
  if (
    count &&
    count.reliable &&
    sharesResetInstant(count.quota.resetAt, ratio.resetAt) &&
    (count.quota.used / count.quota.total) * 100 > Math.min(100, ratio.usedRatio * 100)
  ) {
    return;
  }
  quotas[countKey] = createKimiRatioQuota(ratio, count?.quota.displayName ?? displayName);
}

type KimiWindowLabel = { key: string; displayName: string };

function normalizeKimiWindow(value: unknown, fallbackIndex: number): KimiWindowLabel {
  const window = toRecord(value);
  const duration = optionalNumber(window.duration);
  const timeUnit = window.timeUnit;

  if (duration !== null && duration > 0) {
    if (timeUnit === "TIME_UNIT_MINUTE" && duration % 60 === 0) {
      const hours = duration / 60;
      return { key: `${hours}h`, displayName: `Code · ${hours}h` };
    }
    if (timeUnit === "TIME_UNIT_HOUR") {
      return { key: `${duration}h`, displayName: `Code · ${duration}h` };
    }
    if (timeUnit === "TIME_UNIT_DAY") {
      return { key: `${duration}d`, displayName: `Code · ${duration}d` };
    }
    if (timeUnit === "TIME_UNIT_WEEK") {
      return { key: `${duration}w`, displayName: `Code · ${duration}w` };
    }
    if (timeUnit === "TIME_UNIT_MINUTE") {
      return { key: `${duration}m`, displayName: `Code · ${duration}m` };
    }
  }

  return { key: `limit_${fallbackIndex}`, displayName: `Code · Limit ${fallbackIndex}` };
}

const KIMI_MEMBERSHIP_LEVEL_NAMES: Record<string, string> = {
  LEVEL_BASIC: "Moderato",
  LEVEL_INTERMEDIATE: "Allegretto",
  LEVEL_ADVANCED: "Allegro",
  LEVEL_STANDARD: "Vivace",
};

/**
 * Map Kimi membership level to display name
 * LEVEL_BASIC = Moderato, LEVEL_INTERMEDIATE = Allegretto,
 * LEVEL_ADVANCED = Allegro, LEVEL_STANDARD = Vivace
 */
function getKimiPlanName(level: unknown): string {
  if (!level) return "";
  const normalizedLevel = String(level);
  // [astra] The protobuf zero value: the account carries no tier.
  if (normalizedLevel === "LEVEL_UNSPECIFIED") return "";

  return KIMI_MEMBERSHIP_LEVEL_NAMES[normalizedLevel] ?? normalizedLevel.replace("LEVEL_", "").toLowerCase();
}

/** [astra] success shape: quota windows (possibly empty) plus the booster wallet contract. */
export interface KimiUsageSuccess {
  /** Tier name; an empty string when upstream reports no membership level. */
  plan: string;
  quotas: Record<string, UsageQuota>;
  billing: KimiBillingStatus;
  /** [astra] Kimi Code's share of the monthly membership pool (used fraction, may exceed 1). */
  monthlyCodeShare?: number;
  /** [astra] Every top-level key, when the body carries none this leaf knows (format change). */
  unrecognizedKeys?: string[];
}

/** [astra] failure shape: `message` is for the caller's logs only, never shown verbatim. */
export interface KimiUsageFailure {
  plan?: string;
  message: string;
  billing?: KimiBillingStatus;
}

export type KimiUsageResult = KimiUsageSuccess | KimiUsageFailure;

/** [astra] Top-level keys of `/usages` this leaf can interpret. */
const KIMI_KNOWN_RESPONSE_KEYS: ReadonlySet<string> = new Set([
  "usage",
  "limits",
  "usages",
  "boosterWallet",
  "user",
  "version",
  "authentication",
]);

function isKimiKnownResponseKey(key: string): boolean {
  return (
    KIMI_KNOWN_RESPONSE_KEYS.has(key) || key === "five_hour" || key.startsWith("seven_day")
  );
}

/** [astra] An empty object is an all-default proto message; an unknown-only body is drift. */
function kimiUnrecognizedKeys(data: unknown): string[] | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return ["<non-object>"];
  const keys = Object.keys(data);
  const unknown = keys.filter((key) => !isKimiKnownResponseKey(key));
  return keys.length > 0 && unknown.length === keys.length ? unknown : null;
}

/**
 * Kimi Coding Usage - Fetch quota from Kimi API
 * Uses the official /v1/usages endpoint with custom X-Msh-* headers
 */
export async function getKimiUsage(
  accessToken?: string,
  apiKey?: string,
  providerSpecificData: JsonRecord = {},
  fetchImpl: typeof fetch = fetch,
  apiBaseUrl: string = KIMI_CONFIG.baseUrl,
  userAgent?: string
): Promise<KimiUsageResult> {
  // API key auth takes precedence — Kimi's /usages endpoint accepts the same
  // API key used for /messages (verified live: responds with
  // authentication.method = METHOD_API_KEY). OAuth flow falls through to the
  // Bearer + device-headers shape used by Kimi Coding OAuth.
  const useApiKey = typeof apiKey === "string" && apiKey.length > 0;
  // [astra] The CLI fingerprint is an explicit compatibility opt-in recorded at
  // login time; it is never implied for OAuth accounts.
  const useCliIdentity =
    !useApiKey && providerSpecificData.clientIdentity === KIMI_CODE_CLI_IDENTITY;

  const cliUserAgent = getKimiCodeCliUserAgent();
  const authHeaders: Record<string, string> = useApiKey
    ? { "x-api-key": apiKey }
    : {
        Authorization: `Bearer ${accessToken}`,
        ...(useCliIdentity ? buildKimiCodeIdentityHeaders(providerSpecificData) : {}),
        ...(useCliIdentity
          ? { "User-Agent": cliUserAgent }
          : userAgent
            ? { "User-Agent": userAgent }
            : {}),
      };

  try {
    const response = await fetchImpl(`${apiBaseUrl.replace(/\/+$/, "")}/usages`, {
      method: "GET",
      headers: {
        ...authHeaders,
        "Content-Type": "application/json",
      },
    });

    const responseText = await response.text();

    if (!response.ok) {
      return {
        plan: "Kimi Coding",
        message: `Kimi Coding connected. API Error ${response.status}: ${responseText.slice(0, 100)}`,
      };
    }

    let data: unknown;
    try {
      data = JSON.parse(responseText);
    } catch {
      return {
        plan: "Kimi Coding",
        message: "Kimi Coding connected. Invalid JSON response from API.",
      };
    }

    const quotas: Record<string, UsageQuota> = {};
    const dataObj = toRecord(data);
    const billing = buildKimiBillingStatus(dataObj.boosterWallet);
    const ratioPools = toRecord(dataObj.usages);

    // The managed Kimi Code API reports the Code 7-day quota in `usage`.
    // The website's separate shared-membership total/Kimi split comes from a
    // Web-session-only endpoint and cannot be read with a Coding OAuth token.
    const weeklyCount = createKimiCountQuota(dataObj.usage);
    if (weeklyCount) {
      quotas.code_7d = { ...weeklyCount.quota, displayName: "Code · 7d" };
    }

    // Each limits[] item is an independent rolling window. Preserve all of
    // them with deterministic window-derived keys instead of overwriting one
    // generic `Ratelimit` row.
    let sessionCount: KimiCountQuota | null = null;
    const limitsArray = Array.isArray(dataObj.limits) ? dataObj.limits : [];
    for (let i = 0; i < limitsArray.length; i++) {
      const limitItem = toRecord(limitsArray[i]);
      const count = createKimiCountQuota(limitItem.detail);
      if (!count) continue;

      const normalized = normalizeKimiWindow(limitItem.window, i + 1);
      const baseKey = `code_${normalized.key}`;
      let key = baseKey;
      let suffix = 2;
      while (key in quotas) key = `${baseKey}_${suffix++}`;
      const reportedName =
        typeof limitItem.name === "string" && limitItem.name.trim() ? limitItem.name.trim() : null;
      const displayName = reportedName
        ? /^code\b/i.test(reportedName)
          ? reportedName
          : `Code · ${reportedName}`
        : normalized.displayName;
      quotas[key] = { ...count.quota, displayName };
      if (key === "code_5h") sessionCount = { quota: quotas[key], reliable: count.reliable };
    }

    // [astra] Ratio pools refine the two windows they share with the count shape and
    // add the monthly membership pool, which Kimi Code shares with the rest of Kimi.
    applyKimiRatioWindow(
      quotas,
      sessionCount,
      "code_5h",
      parseKimiRatioPool(ratioPools.limit_5h),
      "Code · 5h"
    );
    applyKimiRatioWindow(
      quotas,
      weeklyCount,
      "code_7d",
      parseKimiRatioPool(ratioPools.limit_7d),
      "Code · 7d"
    );
    const monthlyTotal = parseKimiRatioPool(ratioPools.limit_month_total);
    if (monthlyTotal) {
      quotas.month_total = createKimiRatioQuota(monthlyTotal, "Kimi · Monthly total");
    }
    const monthlyCodeShare = parseKimiRatioPool(ratioPools.limit_month_code)?.usedRatio ?? null;

    // Check for quota windows (Claude-like format with utilization) as fallback
    const hasUtilization = (window: JsonRecord) =>
      window && typeof window === "object" && safePercentage(window.utilization) !== undefined;

    const createQuotaObject = (window: JsonRecord): UsageQuota => {
      const remaining = safePercentage(window.utilization) as number;
      const used = 100 - remaining;
      return {
        used,
        total: 100,
        remaining,
        resetAt: parseResetTime(window.resets_at),
        remainingPercentage: remaining,
        unlimited: false,
        rawAmounts: false,
      };
    };

    if (hasUtilization(toRecord(dataObj.five_hour))) {
      quotas["session (5h)"] = createQuotaObject(toRecord(dataObj.five_hour));
    }

    if (hasUtilization(toRecord(dataObj.seven_day))) {
      quotas["weekly (7d)"] = createQuotaObject(toRecord(dataObj.seven_day));
    }

    // Check for model-specific quotas
    for (const [key, value] of Object.entries(dataObj)) {
      const valueRecord = toRecord(value);
      if (key.startsWith("seven_day_") && key !== "seven_day" && hasUtilization(valueRecord)) {
        const modelName = key.replace("seven_day_", "");
        quotas[`weekly ${modelName} (7d)`] = createQuotaObject(valueRecord);
      }
    }

    const userRecord = toRecord(dataObj.user);
    const membershipLevel = toRecord(userRecord.membership).level;
    const result: KimiUsageSuccess = {
      plan: getKimiPlanName(membershipLevel),
      quotas,
      billing,
    };
    if (monthlyCodeShare !== null) result.monthlyCodeShare = monthlyCodeShare;
    // [astra] "Connected with no quota window" is a legitimate state (Free / Go carry no
    // Kimi Code quota); a body made only of unknown keys is not, and must stay visible.
    const unrecognizedKeys = kimiUnrecognizedKeys(data);
    if (unrecognizedKeys) result.unrecognizedKeys = unrecognizedKeys;
    return result;
  } catch (error) {
    return {
      message: `Kimi Coding connected. Unable to fetch usage: ${
        error instanceof Error ? error.message : String(error)
      }`,
    };
  }
}
