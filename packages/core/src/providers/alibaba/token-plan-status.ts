import { AppError } from "../../errors.js";
import {
  QIANWEN_CS_DATA_API,
  type QianwenBusinessEnvelope,
  type QianwenCsDataApi,
  type QianwenFlatApiRequest,
} from "./qianwen-management-api.js";

/**
 * 个人版 Token Plan 订阅状态。官方 CLI 的 `subscription tokenplan status` 由十余个私有调用拼装，
 * 这里只复刻个人版额度卡需要的四个控制台网关调用，解析规则与
 * `@qianwenai/qianwen-cli@1.15.0` 构建产物中的对应函数一致：
 * - `subscription`：订阅是否生效、档位 `specCode`、有效期与自动续费标志；
 * - `quota-config`：各档位在月 / 周窗口内的 Credits 总量；
 * - `usage`：当前窗口的已用比例（0–1）与重置时间；
 * - `addon/list`：生效中的个人版加油包剩余与总额度。
 * 任一调用失败或形态未识别都让本次查询失败，由调用方保留上次快照；不复刻 CLI 的部分容错。
 */
export const ALIYUN_TOKEN_PLAN_PERSONAL_COMMODITY_CODE = "sfm_tokenplansolo_public_cn";

/** 上游已知的个人版档位标识；未列出的档位原样保留，由目录解析为未识别。 */
export const ALIYUN_TOKEN_PLAN_PERSONAL_TIERS = [
  "lite",
  "essential",
  "standard",
  "pro",
] as const;

const ADDON_COMMODITY_CODE = "sfm_tokenplansoloaddon_public_cn";
const ADDON_PAGE_SIZE = 50;
const MAX_EPOCH_MS = 86_400_000_000_000;
const USAGE_WINDOWS = [
  { cycle: "weekly", percentage: "per1WeekPercentage", resetTime: "per1WeekResetTime" },
  {
    cycle: "monthly",
    percentage: "per1MonthPercentage",
    resetTime: "per1MonthResetTime",
  },
] as const;

export interface QianwenManagementClient {
  callFlatApi(request: QianwenFlatApiRequest, signal?: AbortSignal): Promise<unknown>;
  callCsDataApi(
    request: {
      api: QianwenCsDataApi;
      data?: Readonly<Record<string, unknown>>;
    },
    signal?: AbortSignal,
  ): Promise<QianwenBusinessEnvelope>;
}

export type AliyunTokenPlanCycle = (typeof USAGE_WINDOWS)[number]["cycle"];

export interface AliyunPersonalSubscription {
  instanceCode: string;
  tier: string;
  startTimeMs: number;
  endTimeMs: number;
  remainingDays: number;
  autoRenew: boolean;
}

export interface AliyunPersonalUsage {
  cycle: AliyunTokenPlanCycle;
  usedRatio: number;
  resetTimeMs: number | null;
}

export type AliyunPersonalTokenPlanStatus =
  | {
      status: "not_subscribed";
      tier: null;
      subscription: null;
      usage: null;
      totalCredits: null;
    }
  | {
      status: "active";
      subscription: AliyunPersonalSubscription;
      addonCredits: { remaining: number; total: number } | null;
      usage: AliyunPersonalUsage | null;
      /** 当前档位在计费窗口内的 Credits 总量；额度配置缺失时为 null。 */
      totalCredits: number | null;
      tier: string;
    };

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function isNonNegativeNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isEpochMs(value: unknown): value is number {
  return (
    isNonNegativeNumber(value) && Number.isSafeInteger(value) && value <= MAX_EPOCH_MS
  );
}

function unconfirmed(detail: string): AppError {
  return new AppError("upstream", `千问 Token Plan 订阅状态未确认：${detail}`, true);
}

function unrecognized(detail: string): AppError {
  return new AppError("upstream", `千问 Token Plan ${detail}形态未识别`, true);
}

/** 机器可读的状态码可以进入公开错误；其余文本一律不回显。 */
function safeCode(value: string): string {
  return /^[A-Za-z0-9_.:-]{1,64}$/u.test(value) ? value : "未知状态";
}

/** 返回 null 表示未订阅；生效中的订阅要求各字段自洽且与当前时间一致。 */
export function parsePersonalSubscription(
  envelope: QianwenBusinessEnvelope,
  nowMs: number,
): AliyunPersonalSubscription | null {
  // 成功响应没有 data 键表示未订阅；data 为 null 或空对象属于未确认形态，同官方 CLI。
  if (!Object.hasOwn(envelope, "data")) return null;
  const data = record(envelope.data);
  if (!data || Object.keys(data).length === 0) throw unconfirmed("订阅数据为空");
  if (typeof data.status !== "string") throw unrecognized("订阅状态");
  if (data.status === "EXPIRED") return null;
  if (data.status !== "VALID") throw unconfirmed(`状态为 ${safeCode(data.status)}`);
  const { instanceCode, specCode, remainingDays, startTime, endTime, autoRenewFlag } =
    data;
  const valid =
    typeof instanceCode === "string" &&
    instanceCode.trim() &&
    typeof specCode === "string" &&
    specCode.trim() &&
    isNonNegativeNumber(remainingDays) &&
    isEpochMs(startTime) &&
    isEpochMs(endTime) &&
    endTime > startTime &&
    typeof autoRenewFlag === "boolean" &&
    (data.commodityCode === undefined ||
      data.commodityCode === ALIYUN_TOKEN_PLAN_PERSONAL_COMMODITY_CODE);
  if (!valid) throw unrecognized("订阅状态");
  if (nowMs < startTime || nowMs >= endTime) throw unconfirmed("有效期与当前状态不一致");
  return {
    instanceCode: instanceCode.trim(),
    tier: specCode.trim(),
    startTimeMs: startTime,
    endTimeMs: endTime,
    remainingDays,
    autoRenew: autoRenewFlag,
  };
}

export function parsePersonalQuotaConfig(
  envelope: QianwenBusinessEnvelope,
): Readonly<Record<string, Readonly<Partial<Record<AliyunTokenPlanCycle, number>>>>> {
  const data = record(envelope.data);
  if (!data) throw unrecognized("档位额度配置");
  const config: Record<
    string,
    Readonly<Partial<Record<AliyunTokenPlanCycle, number>>>
  > = {};
  for (const tier of ALIYUN_TOKEN_PLAN_PERSONAL_TIERS) {
    if (!Object.hasOwn(data, tier)) continue;
    const entry = record(data[tier]);
    const weekly = isNonNegativeNumber(entry?.weekly) ? entry.weekly : null;
    const monthly = isNonNegativeNumber(entry?.monthly) ? entry.monthly : null;
    if (!entry || (weekly === null && monthly === null)) {
      throw unrecognized(`档位额度配置（${tier}）`);
    }
    config[tier] = {
      ...(weekly === null ? {} : { weekly }),
      ...(monthly === null ? {} : { monthly }),
    };
  }
  return config;
}

/** 返回 null 表示上游还没有可读的窗口；百分比不是 0–1 比例时视为量纲漂移。 */
export function parsePersonalUsage(
  envelope: QianwenBusinessEnvelope,
): AliyunPersonalUsage | null {
  if (envelope.data === null || envelope.data === undefined) return null;
  const container = record(envelope.data);
  if (!container) throw unrecognized("额度用量");
  // 网关解包后用量字段直接位于业务 data，兼容额外包一层 data 的响应。
  const usage = Object.hasOwn(container, "data") ? record(container.data) : container;
  if (!usage) throw unrecognized("额度用量");
  for (const { cycle, percentage, resetTime } of USAGE_WINDOWS) {
    if (!Object.hasOwn(usage, percentage)) continue;
    const ratio = usage[percentage];
    if (!isNonNegativeNumber(ratio) || ratio > 1)
      throw unrecognized("额度用量百分比量纲");
    const reset = usage[resetTime];
    if (reset !== undefined && reset !== null && !isEpochMs(reset)) {
      throw unrecognized("额度用量重置时间");
    }
    return {
      cycle,
      usedRatio: ratio,
      resetTimeMs: isEpochMs(reset) ? reset : null,
    };
  }
  // 有字段却一个都不认识：疑似形态漂移，带上键名让漂移保持可见，而不是伪装成“暂无用量”。
  if (Object.keys(usage).length) {
    throw new AppError(
      "upstream",
      `千问 Token Plan 额度用量形态未识别：${Object.keys(usage).slice(0, 5).join("、")}`,
      true,
    );
  }
  return null;
}

function addonAmount(value: unknown): number {
  const amount =
    typeof value === "string" && /^\d+(?:\.\d+)?$/u.test(value) ? Number(value) : value;
  if (!isNonNegativeNumber(amount)) throw unrecognized("加油包额度");
  return amount;
}

/** 个人版最多同时生效 5 个包。按 CLI 请求 50 条，不将不完整的分页当成总额度。 */
function parseAddonCredits(envelope: QianwenBusinessEnvelope) {
  const page = record(envelope.data);
  if (
    !page ||
    page.pageNum !== 1 ||
    !Array.isArray(page.items) ||
    page.total !== page.items.length ||
    page.items.length > ADDON_PAGE_SIZE ||
    (page.commodityCode !== undefined && page.commodityCode !== ADDON_COMMODITY_CODE)
  ) {
    throw unrecognized("加油包列表");
  }
  if (!page.items.length) return null;
  let remaining = 0;
  let total = 0;
  for (const item of page.items) {
    const pack = record(item);
    if (
      !pack ||
      pack.status !== "ACTIVE" ||
      (pack.commodityCode !== undefined && pack.commodityCode !== ADDON_COMMODITY_CODE)
    ) {
      throw unrecognized("加油包");
    }
    const limit = addonAmount(pack.totalCredits);
    const left = addonAmount(pack.remainingCredits);
    if (left > limit) throw unrecognized("加油包额度");
    total += limit;
    remaining += left;
  }
  return { remaining, total };
}

export async function fetchAliyunPersonalTokenPlanStatus(
  client: QianwenManagementClient,
  options: { nowMs: number; signal?: AbortSignal },
): Promise<AliyunPersonalTokenPlanStatus> {
  const subscription = parsePersonalSubscription(
    await client.callCsDataApi(
      {
        api: QIANWEN_CS_DATA_API.subscription,
        data: { commodityCode: ALIYUN_TOKEN_PLAN_PERSONAL_COMMODITY_CODE },
      },
      options.signal,
    ),
    options.nowMs,
  );
  if (!subscription) {
    return {
      status: "not_subscribed",
      tier: null,
      subscription: null,
      usage: null,
      totalCredits: null,
    };
  }
  const [quotaConfig, usage, addonCredits] = await Promise.all([
    client
      .callCsDataApi({ api: QIANWEN_CS_DATA_API.quotaConfig }, options.signal)
      .then(parsePersonalQuotaConfig),
    client
      .callCsDataApi({ api: QIANWEN_CS_DATA_API.usage }, options.signal)
      .then(parsePersonalUsage),
    client
      .callCsDataApi(
        {
          api: QIANWEN_CS_DATA_API.addons,
          data: {
            commodityCode: ADDON_COMMODITY_CODE,
            status: ["ACTIVE"],
            pageNum: 1,
            pageSize: ADDON_PAGE_SIZE,
          },
        },
        options.signal,
      )
      .then(parseAddonCredits),
  ]);
  const tierCredits = quotaConfig[subscription.tier];
  return {
    status: "active",
    subscription,
    tier: subscription.tier,
    addonCredits,
    usage,
    totalCredits:
      usage && tierCredits
        ? (tierCredits[usage.cycle] ?? tierCredits.monthly ?? tierCredits.weekly ?? null)
        : null,
  };
}
