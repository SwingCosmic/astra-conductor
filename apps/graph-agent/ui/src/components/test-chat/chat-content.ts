import type { ChatMessage, MessageSegment } from "@lovekicher/omnichat";
import type { ReplyDelta } from "../../services/native-chat-reply.js";
import type { ServerToolActivity } from "../../services/native-chat-tools.js";

export type ActivityState = "running" | "completed" | "failed" | "cancelled";
export type Activity = ServerToolActivity | ReasoningActivity;
export interface ReasoningActivity {
  kind: "reasoning";
  state: ActivityState;
  text: string;
  startedAt?: number;
  endedAt?: number;
  durationMs?: number;
}

export interface ActivityGroupItem {
  id: string;
  activity: Activity;
}

export interface ActivityGroupData {
  groupId: string;
  durationMs: number;
  items: ActivityGroupItem[];
}

declare module "@lovekicher/omnichat" {
  interface MessageDataTypeMap {
    "ai-activity": Activity;
    "ai-activity-group": ActivityGroupData;
  }
}

export interface ActivityTimelineState {
  /** 响应总时长起点时间戳（用户请求成功发出时记录，整轮正常结束、中止或出错时冻结）。 */
  responseStartedAt: number | null;
  /** 响应总时长（从请求发出到响应完全停止，含全部正文与工作区间；未结束时为 null）。 */
  responseDurationMs: number | null;
  /**
   * 当前或下一段工作区间的计时起点时间戳：
   * - 用户请求成功发出 / 新 Turn 启动完成 / 打断续行请求发出时初始化；
   * - 正文段输出过程中随最新正文增量刷新，正文结束且无整轮 done 时停留在正文结束时刻；
   * - 后续非内容步骤到达时保持该起点不变，直到新正文开始输出、用户终止或响应错误时冻结。
   */
  activeSpanStartedAt: number | null;
  /** 当前正在输出或刚完成的正文段 key，用于定位正文完成时刻并忽略旧正文的终态快照。 */
  activeTextKey: string | null;
  /** 当前正文段是否已结束（收到 done 或已进入后续非内容步骤）。 */
  activeTextDone: boolean;
  /** 已折叠工作区间的总耗时（groupId -> durationMs）。 */
  groupDurationsMs: Record<string, number>;
  /** 当前尚未被正文折叠的活跃区中最新一步的 key。 */
  activeStepKey: string | null;
}

export function createActivityTimelineState(
  initialSpanStartedAt: number | null = null,
): ActivityTimelineState {
  return {
    responseStartedAt: initialSpanStartedAt,
    responseDurationMs: null,
    activeSpanStartedAt: initialSpanStartedAt,
    activeTextKey: null,
    activeTextDone: false,
    groupDurationsMs: {},
    activeStepKey: null,
  };
}

/** 响应正常完成、用户终止或发生错误时冻结整轮总时长并结束当前工作区间计时。 */
export function finishActivityTimeline(
  timeline: ActivityTimelineState,
  nowMs = Date.now(),
): ActivityTimelineState {
  const responseDurationMs =
    timeline.responseStartedAt !== null
      ? Math.max(1000, nowMs - timeline.responseStartedAt)
      : timeline.responseDurationMs;
  return {
    ...timeline,
    responseDurationMs,
    activeSpanStartedAt: null,
    activeTextDone: true,
    activeStepKey: null,
  };
}

function freezeReasoningSegment(
  segment: MessageSegment,
  state: ActivityState,
  nowMs: number,
): MessageSegment {
  if (
    segment.type !== "ai-activity" ||
    segment.data.kind !== "reasoning" ||
    segment.data.state !== "running"
  ) {
    return segment;
  }
  const startedAt = segment.data.startedAt ?? nowMs;
  return {
    ...segment,
    data: {
      ...segment.data,
      state,
      startedAt,
      endedAt: nowMs,
      durationMs: Math.max(1000, nowMs - startedAt),
    },
  };
}

// OmniChat's AI example uses stable segment IDs to retain expansion state during updates.
export function appendDelta(
  content: MessageSegment[],
  event: ReplyDelta,
  nowMs = Date.now(),
): MessageSegment[] {
  const next = [...content];
  const i = next.findIndex(s => s.id === event.key);
  const old = next[i];
  let segment: MessageSegment;
  if (event.kind === "server-tool") {
    segment = { id: event.key, type: "ai-activity", data: event.activity };
  } else if (event.kind === "text") {
    segment = {
      id: event.key,
      type: "stream",
      data: {
        markdown: (old?.type === "stream" ? old.data.markdown : "") + event.delta,
        isFinished: !!event.done,
      },
    };
  } else {
    const prevReasoning =
      old?.type === "ai-activity" && old.data.kind === "reasoning" ? old.data : null;
    const startedAt = prevReasoning?.startedAt ?? nowMs;
    const done = Boolean(event.done);
    const alreadyEnded = prevReasoning !== null && prevReasoning.state !== "running";
    const followedByText = i >= 0 && next.slice(i + 1).some(s => s.type === "stream");

    let state: ActivityState;
    let endedAt: number | undefined;
    let durationMs: number | undefined;

    if (alreadyEnded && (done || !event.delta || followedByText)) {
      // 已结束的思考段再次收到终态快照（如 response.completed）或空增量时，
      // 保留首次结束时的耗时，避免把后续正文流式时间计入思考耗时。
      state = prevReasoning.state;
      endedAt = prevReasoning.endedAt;
      durationMs = prevReasoning.durationMs;
    } else if (done || followedByText) {
      state = "completed";
      endedAt = nowMs;
      durationMs = Math.max(1000, nowMs - startedAt);
    } else {
      state = "running";
    }

    segment = {
      id: event.key,
      type: "ai-activity",
      data: {
        kind: "reasoning",
        state,
        text: (prevReasoning?.text ?? "") + event.delta,
        startedAt,
        ...(endedAt !== undefined ? { endedAt } : {}),
        ...(durationMs !== undefined ? { durationMs } : {}),
      },
    };
  }
  if (i >= 0) next[i] = segment;
  else {
    for (let j = 0; j < next.length; j++) {
      const existing = next[j]!;
      if (
        existing.type === "ai-activity" &&
        existing.data.kind === "reasoning" &&
        existing.data.state === "running"
      ) {
        next[j] = freezeReasoningSegment(existing, "completed", nowMs);
      }
    }
    next.push(segment);
  }
  return next;
}

export function finishContent(
  content: MessageSegment[],
  state: ActivityState,
  nowMs = Date.now(),
): MessageSegment[] {
  return content.map(segment => {
    if (segment.type === "stream") {
      return { ...segment, data: { ...segment.data, isFinished: true } };
    }
    if (segment.type === "ai-activity-group") {
      return {
        ...segment,
        data: {
          ...segment.data,
          items: segment.data.items.map(item => {
            const finalized = finishContent(
              [{ id: item.id, type: "ai-activity", data: item.activity }],
              state,
              nowMs,
            )[0];
            return finalized?.type === "ai-activity"
              ? { id: item.id, activity: finalized.data }
              : item;
          }),
        },
      };
    }
    if (segment.type === "ai-activity" && segment.data.state === "running") {
      if (segment.data.kind === "reasoning") {
        return freezeReasoningSegment(segment, state, nowMs);
      }
      if (segment.data.kind === "server-tool" && state === "completed") {
        return { ...segment, data: { ...segment.data, state: "incomplete" } };
      }
      return { ...segment, data: { ...segment.data, state } };
    }
    return segment;
  });
}

/**
 * 推进区间全局计时与活跃步骤指针：
 * - 首段工作区间从用户消息发送成功开始计时；
 * - 正文段流式输出期间持续更新完成时刻，正文输出完成即成为下一段工作区间的起点（忽略重复终态空快照）；
 * - 非内容步骤进入时沿用当前区间起点（若缺失则回退为当前时刻）并更新 `activeStepKey`；
 * - 一条新的正常文本回复开始时，冻结其前面整个工作区间的总耗时（供「已工作 N 秒」展示）并清零活跃指针。
 */
export function advanceActivityTimeline(
  timeline: ActivityTimelineState,
  previous: readonly MessageSegment[],
  event: ReplyDelta,
  nowMs = Date.now(),
): ActivityTimelineState {
  const isNew = !previous.some(segment => segment.id === event.key);
  if (!isNew) {
    if (
      event.kind === "text" &&
      event.key === timeline.activeTextKey &&
      (!timeline.activeTextDone || event.delta.length > 0)
    ) {
      return {
        ...timeline,
        activeSpanStartedAt: nowMs,
        activeTextDone: Boolean(event.done),
      };
    }
    return timeline;
  }

  if (event.kind === "reasoning" || event.kind === "server-tool") {
    return {
      ...timeline,
      responseStartedAt: timeline.responseStartedAt ?? nowMs,
      activeSpanStartedAt: timeline.activeSpanStartedAt ?? nowMs,
      activeTextKey: timeline.activeTextKey,
      activeTextDone: true,
      groupDurationsMs: timeline.groupDurationsMs,
      activeStepKey: event.key,
    };
  }

  const groupId = `group-before-${event.key}`;
  const groupDurationsMs =
    timeline.activeSpanStartedAt !== null
      ? {
          ...timeline.groupDurationsMs,
          [groupId]: Math.max(1000, nowMs - timeline.activeSpanStartedAt),
        }
      : timeline.groupDurationsMs;
  return {
    ...timeline,
    responseStartedAt: timeline.responseStartedAt ?? nowMs,
    activeSpanStartedAt: nowMs,
    activeTextKey: event.key,
    activeTextDone: Boolean(event.done),
    groupDurationsMs,
    activeStepKey: null,
  };
}

function estimateFallbackDurationMs(items: readonly ActivityGroupItem[]): number {
  let sum = 0;
  for (const item of items) {
    if (item.activity.kind === "reasoning" && item.activity.durationMs) {
      sum += item.activity.durationMs;
    }
  }
  return Math.max(1000, sum);
}

/**
 * 将助手单轮的线性消息段投影为 OmniChat 消息列表：
 * - 任意一条正常文本回复之前紧邻的连续非内容步骤，收拢为一个无边距 `ai-activity-group` 折叠卡片；
 * - 尚未遇到后续正文的尾部非内容步骤，逐条以独立 `ai-activity` 紧贴展示（支持推进时默认只展最新一步）；
 * - 每条正常文本回复作为独立的正常消息气泡展示。
 */
export function toAssistantMessages(
  runId: number,
  segments: readonly MessageSegment[],
  timestamp: number,
  groupDurationsMs: Readonly<Record<string, number>> = {},
): ChatMessage[] {
  const result: ChatMessage[] = [];
  let pending: ActivityGroupItem[] = [];
  let order = 0;

  for (const segment of segments) {
    if (segment.type === "ai-activity") {
      pending.push({
        id: segment.id ?? `activity-${order}`,
        activity: segment.data,
      });
      continue;
    }

    if (segment.type === "stream") {
      const textKey = segment.id ?? `text-${order}`;
      if (pending.length > 0) {
        const groupId = `group-before-${textKey}`;
        const maxStepDurationMs = pending.reduce(
          (max, item) =>
            item.activity.kind === "reasoning" &&
            typeof item.activity.durationMs === "number"
              ? Math.max(max, item.activity.durationMs)
              : max,
          0,
        );
        const durationMs = Math.max(
          groupDurationsMs[groupId] ?? estimateFallbackDurationMs(pending),
          maxStepDurationMs,
        );
        result.push({
          id: `assistant-${runId}-${groupId}`,
          createUser: "assistant",
          role: "assistant",
          timestamp: timestamp + order++,
          presentation: {
            chrome: "plain",
            density: "compact",
          },
          content: [
            {
              id: groupId,
              type: "ai-activity-group",
              data: {
                groupId,
                durationMs,
                items: pending,
              },
            },
          ],
        });
        pending = [];
      }
      result.push({
        id: `assistant-${runId}-${textKey}`,
        createUser: "assistant",
        role: "assistant",
        timestamp: timestamp + order++,
        content: [segment],
      });
      continue;
    }

    result.push({
      id: `assistant-${runId}-${segment.id ?? order}`,
      createUser: "assistant",
      role: "assistant",
      timestamp: timestamp + order++,
      content: [segment],
    });
  }

  for (const item of pending) {
    result.push({
      id: `assistant-${runId}-${item.id}`,
      createUser: "assistant",
      role: "assistant",
      timestamp: timestamp + order++,
      presentation: {
        chrome: "plain",
        density: "compact",
      },
      content: [
        {
          id: item.id,
          type: "ai-activity",
          data: item.activity,
        },
      ],
    });
  }

  return result;
}
