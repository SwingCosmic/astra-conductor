import type { NormalizedStopReason } from "./types.js";

export function createStopReasonNormalizer(
  aliases: readonly Readonly<Record<string, NormalizedStopReason>>[],
) {
  const reasons = new Map(
    Object.entries<NormalizedStopReason>({
      stop: "stop",
      length: "length",
      interrupted: "interrupted",
      cancelled: "cancelled",
      canceled: "cancelled",
      error: "error",
      failed: "error",
    }),
  );
  for (const entries of aliases) {
    for (const [key, reason] of Object.entries(entries)) {
      const normalized = key.trim().toLowerCase();
      if (reasons.has(normalized) && reasons.get(normalized) !== reason)
        throw new Error("Conflicting stop reason alias: " + key);
      reasons.set(normalized, reason);
    }
  }
  return (raw: string | null | undefined): NormalizedStopReason =>
    typeof raw === "string"
      ? (reasons.get(raw.trim().toLowerCase()) ?? "unknown")
      : "unknown";
}

/** Public user-facing notice corresponding to a normalized stop reason in single-turn Chat (§4.4). */
export function stopReasonNotice(reason: NormalizedStopReason): string {
  switch (reason) {
    case "length":
      return "已达到输出长度上限";
    case "content-filter":
      return "模型服务过滤或拒绝了本次回答";
    case "tool-calls":
      return "模型请求本地工具，单轮对话未执行该调用";
    case "pause-turn":
      return "模型暂停了本轮回复，单轮对话不会自动续写";
    case "interrupted":
      return "模型回复意外中断，已保留已收到的内容";
    case "cancelled":
      return "已停止等待回复";
    case "error":
      return "模型在生成过程中发生错误";
    case "stop":
    case "unknown":
      return "";
  }
}
