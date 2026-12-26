import type {
  AnalyticsGrain,
  Bucket,
  SummaryMetricDelta,
  SummaryScope,
  Unit,
} from "./types";

export interface FormattedDelta {
  text: string;
  direction: "up" | "down" | "flat";
  tone: "good" | "bad" | "neutral";
}

export interface CalendarDayParts {
  year: number;
  month: number;
  day: number;
  /** 0 = 周一, ..., 6 = 周日 */
  weekday: number;
  /** YYYY-MM-DD */
  key: string;
  /** 连续格里高利历自然日序号（基于 UTC 零点，不受夏令时影响） */
  dayIndex: number;
}

const WEEKDAY_INDEX: Record<string, number> = {
  Mon: 0,
  Tue: 1,
  Wed: 2,
  Thu: 3,
  Fri: 4,
  Sat: 5,
  Sun: 6,
};

const WEEKDAY_ZH = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"] as const;
const WEEKDAY_EN = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

type LocaleWithWeekInfo = Intl.Locale & {
  getWeekInfo?: () => { firstDay?: number };
  weekInfo?: { firstDay?: number };
};

/**
 * 检测浏览器默认 locale 的一周起始日（0=Sun, 1=Mon, ..., 6=Sat）。
 * `Intl.Locale` 的 `weekInfo.firstDay` 遵循 ISO 8601（1=Mon..7=Sun），取 `% 7` 映射到 0..6。
 */
export function detectFirstDayOfWeek(locale?: string): number {
  const tag =
    locale ??
    (typeof navigator !== "undefined" && navigator.language
      ? navigator.language
      : undefined) ??
    (() => {
      try {
        return new Intl.DateTimeFormat().resolvedOptions().locale;
      } catch {
        return undefined;
      }
    })();

  if (tag && typeof Intl !== "undefined" && typeof Intl.Locale === "function") {
    try {
      const loc = new Intl.Locale(tag) as LocaleWithWeekInfo;
      const info =
        typeof loc.getWeekInfo === "function" ? loc.getWeekInfo() : loc.weekInfo;
      const isoFirstDay = info?.firstDay;
      if (
        typeof isoFirstDay === "number" &&
        Number.isInteger(isoFirstDay) &&
        isoFirstDay >= 1 &&
        isoFirstDay <= 7
      ) {
        return isoFirstDay % 7;
      }
    } catch {
      /* fallback below */
    }
  }
  return 1;
}

/** 按指定一周起始日（0=Sun..6=Sat）返回全部 7 天 3 字母英文星期缩写。 */
export function getRotatedWeekdayLabels(firstDayOfWeek: number): string[] {
  const start = ((Math.trunc(firstDayOfWeek) % 7) + 7) % 7;
  return Array.from({ length: 7 }, (_, row) => WEEKDAY_EN[(start + row) % 7]!);
}

function clampDigits(digits: number): number {
  if (!Number.isFinite(digits)) return 0;
  return Math.max(0, Math.min(6, Math.trunc(digits)));
}

function formatNumber(value: number, fractionDigits: number, fixed = false): string {
  const digits = clampDigits(fractionDigits);
  return new Intl.NumberFormat("zh-CN", {
    minimumFractionDigits: fixed ? digits : 0,
    maximumFractionDigits: digits,
  }).format(value);
}

function formatCompactNumber(value: number, fractionDigits: number): string {
  const abs = Math.abs(value);
  const sign = value < 0 ? "-" : "";
  if (abs >= 1_000_000_000) {
    return `${sign}${formatNumber(abs / 1_000_000_000, Math.max(fractionDigits, 2))}B`;
  }
  if (abs >= 1_000_000) {
    return `${sign}${formatNumber(abs / 1_000_000, Math.max(fractionDigits, 2))}M`;
  }
  if (abs >= 10_000) {
    return `${sign}${formatNumber(abs / 1_000, Math.max(fractionDigits, 1))}K`;
  }
  return formatNumber(value, fractionDigits);
}

function formatDurationSeconds(seconds: number, fractionDigits: number): string {
  const negative = seconds < 0;
  const abs = Math.abs(seconds);
  const prefix = negative ? "-" : "";
  if (abs >= 3600) {
    const totalMinutes = Math.round(abs / 60);
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    return minutes > 0
      ? `${prefix}${hours} 小时 ${minutes} 分钟`
      : `${prefix}${hours} 小时`;
  }
  if (abs >= 60) {
    const wholeSeconds = Math.round(abs);
    const minutes = Math.floor(wholeSeconds / 60);
    const remainSeconds = wholeSeconds % 60;
    return remainSeconds > 0
      ? `${prefix}${minutes} 分钟 ${remainSeconds} 秒`
      : `${prefix}${minutes} 分钟`;
  }
  return `${prefix}${formatNumber(abs, fractionDigits)} 秒`;
}

function formatDurationMilliseconds(ms: number, fractionDigits: number): string {
  const abs = Math.abs(ms);
  if (abs >= 60_000) {
    return formatDurationSeconds(ms / 1000, 0);
  }
  if (abs >= 1_000) {
    return `${formatNumber(ms / 1000, Math.max(clampDigits(fractionDigits), 1))} s`;
  }
  return `${formatNumber(ms, fractionDigits)} ms`;
}

/**
 * 按契约 `Unit.kind` 格式化数值；`null` 或非有限数输出 `"—"`。
 * 绝不推算汇率、价格或 Credits 折算率。
 */
export function formatUnitValue(
  value: number | null,
  unit: Unit,
  options: { compact?: boolean; includeUnit?: boolean } = {},
): string {
  if (value === null || !Number.isFinite(value)) return "—";
  const compact = options.compact === true;
  const includeUnit = options.includeUnit !== false;
  const digits = clampDigits(unit.fractionDigits);

  switch (unit.kind) {
    case "currency": {
      const code =
        unit.currencyCode && /^[A-Z]{3}$/.test(unit.currencyCode)
          ? unit.currencyCode
          : "USD";
      try {
        return new Intl.NumberFormat("zh-CN", {
          style: "currency",
          currency: code,
          minimumFractionDigits: digits,
          maximumFractionDigits: digits,
        }).format(value);
      } catch {
        return `${formatNumber(value, digits, true)} ${code}`;
      }
    }
    case "duration-ms":
      return formatDurationMilliseconds(value, digits);
    case "duration-sec":
      return formatDurationSeconds(value, digits);
    case "percent":
      return `${formatNumber(value, digits, digits > 0)}%`;
    case "rate": {
      const formatted = compact
        ? formatCompactNumber(value, digits)
        : formatNumber(value, digits, digits > 0);
      return includeUnit && unit.label ? `${formatted} ${unit.label}` : formatted;
    }
    case "days": {
      const formatted = formatNumber(value, digits);
      if (!includeUnit) return formatted;
      return `${formatted} ${unit.label || "天"}`;
    }
    case "tokens":
    case "count":
    case "credits":
    case "custom":
    default: {
      const formatted = compact
        ? formatCompactNumber(value, digits)
        : formatNumber(value, digits);
      if (!includeUnit || !unit.label) return formatted;
      return `${formatted} ${unit.label}`;
    }
  }
}

/** 坐标轴短刻度标签：省略冗长单位，大数采用 K/M/B 缩写。 */
export function formatAxisTickValue(value: number, unit: Unit): string {
  if (!Number.isFinite(value)) return "";
  switch (unit.kind) {
    case "percent":
      return `${formatNumber(value, clampDigits(unit.fractionDigits))}%`;
    case "duration-ms":
      if (Math.abs(value) >= 60_000) return `${formatNumber(value / 60_000, 1)}m`;
      if (Math.abs(value) >= 1_000) return `${formatNumber(value / 1_000, 1)}s`;
      return `${formatNumber(value, 0)}ms`;
    case "duration-sec":
      if (Math.abs(value) >= 3600) return `${formatNumber(value / 3600, 1)}h`;
      if (Math.abs(value) >= 60) return `${formatNumber(value / 60, 1)}m`;
      return `${formatNumber(value, 0)}s`;
    case "currency":
      return formatUnitValue(value, unit, { compact: true });
    default:
      return formatCompactNumber(value, clampDigits(unit.fractionDigits));
  }
}

/** 未舍入原值计算占比，展示时保留 1 位小数；分母为 0 或任一值缺失时返回 null。 */
export function formatSharePercent(
  part: number | null,
  total: number | null,
): string | null {
  if (
    part === null ||
    total === null ||
    !Number.isFinite(part) ||
    !Number.isFinite(total) ||
    total <= 0
  ) {
    return null;
  }
  const pct = (part / total) * 100;
  return `${pct.toFixed(1)}%`;
}

/** 格式化分区摘要涨跌幅及语义色。 */
export function formatSummaryDelta(delta: SummaryMetricDelta): FormattedDelta {
  if (!Number.isFinite(delta.value) || delta.value === 0) {
    return {
      text: formatUnitValue(0, delta.unit),
      direction: "flat",
      tone: "neutral",
    };
  }
  const direction = delta.value > 0 ? "up" : "down";
  const sign = delta.value > 0 ? "+" : "-";
  const text = `${sign}${formatUnitValue(Math.abs(delta.value), delta.unit)}`;
  const polarity = delta.polarity ?? "neutral";
  let tone: FormattedDelta["tone"] = "neutral";
  if (polarity === "up-good") tone = direction === "up" ? "good" : "bad";
  else if (polarity === "down-good") tone = direction === "down" ? "good" : "bad";
  return { text, direction, tone };
}

export function formatSummaryScopeLabel(scope: SummaryScope): string {
  return scope === "lifetime" ? "全量累计" : "本周期累计";
}

/** 将 IANA 时区名转为可读展示标签，例如 `Asia/Shanghai (GMT+8)`。 */
export function formatTimeZoneLabel(timeZone: string, referenceMs = Date.now()): string {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      timeZoneName: "shortOffset",
    }).formatToParts(referenceMs);
    const offset = parts.find(part => part.type === "timeZoneName")?.value;
    if (offset && offset !== timeZone) return `${timeZone} (${offset})`;
    return timeZone;
  } catch {
    return timeZone;
  }
}

export function formatFetchedAt(iso: string, timeZone: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  try {
    return new Intl.DateTimeFormat("zh-CN", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).format(ms);
  } catch {
    return iso;
  }
}

export function calendarDayIndexFromYmd(
  year: number,
  month: number,
  day: number,
): number {
  return Math.floor(Date.UTC(year, month - 1, day) / 86_400_000);
}

export function ymdFromCalendarDayIndex(dayIndex: number): {
  year: number;
  month: number;
  day: number;
  /** 0 = 周一 .. 6 = 周日 */
  weekday: number;
  /** 0 = Sun, 1 = Mon, ..., 6 = Sat */
  jsWeekday: number;
  key: string;
} {
  const date = new Date(dayIndex * 86_400_000);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + 1;
  const day = date.getUTCDate();
  const weekday = (((dayIndex + 3) % 7) + 7) % 7;
  const jsWeekday = (((dayIndex + 4) % 7) + 7) % 7;
  const key = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  return { year, month, day, weekday, jsWeekday, key };
}

/**
 * 通过 `Intl.DateTimeFormat(..., { timeZone })` 精确提取自然日与星期，
 * 绝不使用固定 86,400,000 ms 步长推算自然日。
 */
export function getCalendarDayParts(ms: number, timeZone: string): CalendarDayParts {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
  });
  const parts = formatter.formatToParts(ms);
  const year = Number(parts.find(p => p.type === "year")?.value ?? "1970");
  const month = Number(parts.find(p => p.type === "month")?.value ?? "1");
  const day = Number(parts.find(p => p.type === "day")?.value ?? "1");
  const weekdayShort = parts.find(p => p.type === "weekday")?.value ?? "Mon";
  const weekday = WEEKDAY_INDEX[weekdayShort] ?? 0;
  const key = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  const dayIndex = calendarDayIndexFromYmd(year, month, day);
  return { year, month, day, weekday, key, dayIndex };
}

function formatParts(
  ms: number,
  timeZone: string,
  options: Intl.DateTimeFormatOptions,
): string {
  try {
    return new Intl.DateTimeFormat("zh-CN", {
      timeZone,
      hour12: false,
      ...options,
    }).format(ms);
  } catch {
    return new Date(ms).toISOString();
  }
}

export function formatBucketLabel(
  bucket: Bucket,
  grain: AnalyticsGrain,
  timeZone: string,
  style: "tick" | "detail" = "detail",
): string {
  if (grain === "minute") {
    if (style === "tick") {
      return formatParts(bucket.startMs, timeZone, {
        hour: "2-digit",
        minute: "2-digit",
      });
    }
    const start = formatParts(bucket.startMs, timeZone, {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
    const end = formatParts(bucket.endMs, timeZone, {
      hour: "2-digit",
      minute: "2-digit",
    });
    return `${start} – ${end}`;
  }

  if (grain === "hour") {
    if (style === "tick") {
      return formatParts(bucket.startMs, timeZone, {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      });
    }
    const start = formatParts(bucket.startMs, timeZone, {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
    const end = formatParts(bucket.endMs, timeZone, {
      hour: "2-digit",
      minute: "2-digit",
    });
    return `${start} – ${end}`;
  }

  if (grain === "day") {
    const parts = getCalendarDayParts(bucket.startMs, timeZone);
    if (style === "tick") {
      return `${String(parts.month).padStart(2, "0")}/${String(parts.day).padStart(2, "0")}`;
    }
    return `${parts.key} (${WEEKDAY_ZH[parts.weekday]})`;
  }

  if (grain === "week") {
    const start = getCalendarDayParts(bucket.startMs, timeZone);
    if (style === "tick") {
      return `${String(start.month).padStart(2, "0")}/${String(start.day).padStart(2, "0")}`;
    }
    const endMs = Math.max(bucket.startMs, bucket.endMs - 1);
    const end = getCalendarDayParts(endMs, timeZone);
    return `${start.key} – ${end.key}`;
  }

  // month
  const parts = getCalendarDayParts(bucket.startMs, timeZone);
  if (style === "tick") {
    return `${parts.year}/${String(parts.month).padStart(2, "0")}`;
  }
  return `${parts.year}年${String(parts.month).padStart(2, "0")}月`;
}

export function formatBucketStateBadge(state: Bucket["state"]): string | null {
  if (state === "partial") return "进行中";
  if (state === "missing") return "缺测";
  return null;
}
