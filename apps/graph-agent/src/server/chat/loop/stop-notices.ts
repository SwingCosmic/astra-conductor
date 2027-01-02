import type { NoticeMessageSegment } from "@astra-conductor/contract/graph-agent";
import {
  stopReasonNotice,
  type NormalizedStopReason,
} from "@astra-conductor/core/internal";
import type { LoopProfilePolicy, LoopStopReason } from "./types.js";

export type LoopStopNotice = Pick<NoticeMessageSegment, "level" | "code" | "text">;

export interface BuildLoopStopNoticeInput {
  readonly reason: LoopStopReason;
  readonly policy: LoopProfilePolicy;
  readonly lastNormalizedStopReason?: NormalizedStopReason;
  readonly customNoticeText?: string;
}

type NoticeBuilder = (input: BuildLoopStopNoticeInput) => LoopStopNotice | null;

const NOTICE_BUILDERS: Readonly<Record<LoopStopReason, NoticeBuilder>> = {
  completed: () => null,
  "step-failed": () => null,
  "max-steps-reached": ({ policy, customNoticeText }) => ({
    level: "warning",
    code: "max-steps",
    text:
      customNoticeText ??
      `已达到当前模式单轮最大迭代次数上限（${policy.limits.maxStepsPerTurn} 步），已停止继续执行`,
  }),
  "max-tool-calls-reached": ({ policy, customNoticeText }) => ({
    level: "warning",
    code: "max-tool-calls",
    text:
      customNoticeText ??
      `已达到单轮工具调用防异常保底上限（${policy.limits.maxToolCallsPerTurn} 次），已停止继续执行`,
  }),
  "context-insufficient": ({ customNoticeText }) => ({
    level: "warning",
    code: "context-insufficient",
    text: customNoticeText ?? "当前对话上下文超出模型窗口限制，无法继续下一步",
  }),
  "binding-mismatch": ({ customNoticeText }) => ({
    level: "warning",
    code: "binding-mismatch",
    text: customNoticeText ?? "当前模型绑定已变化或缺少续写上下文，已停止自动继续",
  }),
  "missing-continuation": ({ customNoticeText }) => ({
    level: "warning",
    code: "binding-mismatch",
    text: customNoticeText ?? "当前模型绑定已变化或缺少续写上下文，已停止自动继续",
  }),
  "unknown-tool-effect": ({ customNoticeText }) => ({
    level: "warning",
    code: "unknown-tool-effect",
    text: customNoticeText ?? "存在效果未知的本地工具操作，已暂停自动继续，请先核对结果",
  }),
  "permission-revoked": ({ customNoticeText }) => ({
    level: "warning",
    code: "permission-revoked",
    text: customNoticeText ?? "当前运行权限已被撤销，已停止继续执行",
  }),
  "guard-stopped": ({ customNoticeText }) => ({
    level: "warning",
    code: "guard-stopped",
    text: customNoticeText ?? "执行守卫已停止继续推进本轮对话",
  }),
  "model-length": ({ customNoticeText }) => ({
    level: "warning",
    code: "length",
    text: customNoticeText ?? stopReasonNotice("length"),
  }),
  "content-filter": ({ customNoticeText }) => ({
    level: "warning",
    code: "content-filter",
    text: customNoticeText ?? stopReasonNotice("content-filter"),
  }),
  cancelled: ({ customNoticeText }) => ({
    level: "info",
    code: "cancelled",
    text: customNoticeText ?? stopReasonNotice("cancelled"),
  }),
  "step-interrupted": ({ customNoticeText }) => ({
    level: "warning",
    code: "interrupted",
    text: customNoticeText ?? stopReasonNotice("interrupted"),
  }),
  "max-attempts-reached": ({ lastNormalizedStopReason, customNoticeText }) =>
    lastNormalizedStopReason === "interrupted"
      ? {
          level: "warning",
          code: "interrupted",
          text: customNoticeText ?? stopReasonNotice("interrupted"),
        }
      : null,
};

/**
 * Maps whole-turn terminal loop stop reasons to user-visible notices (§5.5).
 * Never emits single-turn "tool-calls" or "pause-turn" notices on continuing intermediate steps.
 */
export function buildLoopStopNotice(
  input: BuildLoopStopNoticeInput,
): LoopStopNotice | null {
  return NOTICE_BUILDERS[input.reason](input);
}
