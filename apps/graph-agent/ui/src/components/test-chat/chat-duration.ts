/**
 * 自适应格式化工作/思考耗时（中文）：
 * - < 60 秒：`${seconds} 秒`（如 `8 秒`）
 * - < 60 分钟：`${minutes}分钟${seconds}秒`（整分省略秒，如 `7分钟28秒`、`2分钟`）
 * - < 24 小时：`${hours}小时${minutes}分钟`（整时省略分，如 `3小时54分钟`、`2小时`）
 * - ≥ 24 小时：`${days}天${hours}小时`（整天省略小时，如 `1天4小时`）
 */
export function formatWorkDuration(durationMs: number): string {
  const safeMs = Number.isFinite(durationMs) ? Math.max(0, durationMs) : 0;
  const totalSeconds = Math.max(1, Math.round(safeMs / 1000));
  const days = Math.floor(totalSeconds / 86_400);
  const hours = Math.floor((totalSeconds % 86_400) / 3_600);
  const minutes = Math.floor((totalSeconds % 3_600) / 60);
  const seconds = totalSeconds % 60;

  if (days > 0) {
    return hours > 0 ? `${days}天${hours}小时` : `${days}天`;
  }
  if (hours > 0) {
    return minutes > 0 ? `${hours}小时${minutes}分钟` : `${hours}小时`;
  }
  if (minutes > 0) {
    return seconds > 0 ? `${minutes}分钟${seconds}秒` : `${minutes}分钟`;
  }
  return `${seconds} 秒`;
}
