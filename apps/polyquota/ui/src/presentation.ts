import type {
  PublicSystemStatus,
  PublicUsage,
  UsageExtra,
  UsageQuota,
  UsageQuotaGroup,
} from "./models";
export {
  authMethodLabel,
  accountPresentation,
  catalogPresentations,
} from "@astra-conductor/shared-ui";
export type { ProviderPresentation } from "@astra-conductor/shared-ui";

const resetCreditTypeTexts: Record<string, string> = {
  "five-hour": "5 小时周期",
  weekly: "每周周期",
  banked: "结转额度",
};
export function resetCreditTypeLabel(type: string): string {
  return resetCreditTypeTexts[type] ?? type.replaceAll("-", " ");
}

/**
 * 套餐标签：直接消费主进程固化进快照的 `planLabel`（回退顺序已在主进程
 * 决定：目录 displayName → 原始标识串）。空 plan 的展示方式归 UI——无窗口
 * 的空 plan（Free / Go 形态）维持不渲染标签，有窗口的空 plan 走"无档位"
 * 可见提示（isMissingPlan），不虚构"未提供"占位。
 */
export function planTagLabel(usage: PublicUsage | null): string | null {
  const label = usage?.planLabel?.trim();
  return label ? label : null;
}

/**
 * 未识别档位：上游有 plan 标识但目录未命中。倍率按默认档估算（主进程既有
 * 行为），这里给出可见提示的判据——供应商改版导致 match 键失配时用户与
 * 开发者能立刻看到，而不是无声错权重。
 */
export function isUnrecognizedPlan(usage: PublicUsage | null): boolean {
  return Boolean(usage && usage.planKey === null && usage.plan.trim());
}

/**
 * 档位缺失：快照无 plan 标识但存在用量窗口。上游停报会员等级而订阅仍有
 * 额度（2026-12-17 观测的 Kimi 旧档账号：官方文档确认旧档不受新会员体系
 * 影响、仍在服务端存在，但 /usages 不再携带等级）。倍率同样按默认档估算，
 * 标签必须可见——无声消失会让漂移样本无从收集。无窗口的空 plan（Free /
 * Go 形态）是"无档位也无额度"的正常状态，不属于此类。
 */
export function isMissingPlan(usage: PublicUsage | null): boolean {
  return Boolean(
    usage && !usage.plan.trim() && usage.groups.some(group => group.quotas.length > 0),
  );
}

/**
 * 旧版套餐：目录标记 legacy 的存量档位（新旧并存策略，数据侧 §7 规则 1）。
 * 随解析结果（planLegacy）随快照下发，前端只消费标记不做匹配；未识别档位
 * 无从判断新旧，不展示旧版标记。
 */
export function isLegacyPlan(usage: PublicUsage | null): boolean {
  return usage?.planLegacy === true && usage.planKey !== null;
}

function windowLabel(seconds: number | null): string | null {
  if (seconds === 18_000) return "5 Hours";
  if (seconds === 604_800) return "Weekly";
  if (seconds !== null && seconds >= 20 * 86_400) return "Monthly";
  if (seconds !== null && seconds > 0 && seconds % 3_600 === 0) {
    return `${seconds / 3_600} Hours`;
  }
  return null;
}

/** 比较前折叠分隔符与大小写："5 Hours Quota" 与 "5-hour" 视为同一信息。 */
function labelCarriesDuration(name: string, duration: string): boolean {
  const fold = (value: string) => value.toLowerCase().replace(/[\s_-]+/g, "");
  if (duration === "5 Hours" && /\b(?:five|5)[\s_-]*hours?\b/i.test(name)) return true;
  return fold(name).includes(fold(duration));
}

/** 回退顺序：上游原生 displayName → 窗口时长等纯展示计算 → key 原样。 */
export function quotaLabel(quota: UsageQuota): string {
  const duration = windowLabel(quota.windowSeconds);
  const nativeName = quota.displayName?.trim();
  if (nativeName && duration && /^(session|weekly|monthly)$/i.test(nativeName)) {
    return duration;
  }
  if (nativeName && duration && !labelCarriesDuration(nativeName, duration)) {
    return `${nativeName} · ${duration}`;
  }
  return nativeName || duration || quota.key.replaceAll("_", " ");
}

export function groupLabel(group: UsageQuotaGroup): string | null {
  return group.displayName ?? null;
}

export type RemainingTone = "unknown" | "ok" | "warning" | "danger" | "critical";

/** 三档颜色（设计说明 §配额颜色）：>50 绿、20–50 橙、≤20 红，≤5 进入更危险状态。 */
export function remainingTone(percent: number | null | undefined): RemainingTone {
  if (percent === null || percent === undefined) return "unknown";
  if (percent <= 5) return "critical";
  if (percent <= 20) return "danger";
  if (percent <= 50) return "warning";
  return "ok";
}

/** 卡片内时间统一为 zh-CN 24 小时制 `YYYY/MM/DD HH:mm`；无法解析时原样返回。 */
export function shortTimeLabel(value: string | null): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

/**
 * 附加信息键的固定文案：跨供应商的小封闭集合（目前有 grok 与 kimi 的计费信息、
 * 阿里 Token Plan 的订阅信息）。重置相关文案统一叫"重置额度"，与一等 resetCredits 结构的展示一致；
 * 未知键回退为连字符转空格的原文。
 */
const extraTexts: Record<string, string> = {
  "reset-credits": "重置额度",
  "extra-credits": "额外额度",
  "auto-top-up": "自动充值",
  "extra-usage": "加油包状态",
  "monthly-used": "本月加油包已用",
  "monthly-limit": "月度消费上限",
  "month-code-share": "本月 Code 占用",
  "addon-credits": "加油包额度",
  "subscription-end": "订阅到期",
  "auto-renew": "自动续费",
};

export function extraLabel(extra: UsageExtra): string {
  return extraTexts[extra.key] ?? extra.key.replaceAll("-", " ");
}

export function extraItemLabel(kind: string): string {
  return kind.replaceAll("-", " ");
}

export function systemProxyLabel(status: PublicSystemStatus): string {
  if (status.proxyMode === "environment") {
    return `环境变量：${status.proxyAddress ?? "未提供地址"}`;
  }
  if (status.proxyMode === "system") {
    return `系统代理：${status.proxyAddress ?? "未提供地址"}`;
  }
  if (status.proxyMode === "unknown") {
    return "无法检测，遵循系统";
  }
  return "直连";
}
