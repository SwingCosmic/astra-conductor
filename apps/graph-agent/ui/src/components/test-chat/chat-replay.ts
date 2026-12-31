import type { MessageSegment } from "@astra-conductor/contract/graph-agent";
import {
  REPLAY_BASE_TS,
  makeReplayAssistantMessage,
  makeReplayMeta,
  makeReplayUserMessage,
  replayIso,
  type ChatReplayPreset,
} from "./chat-replay-helpers.js";
import { buildMultiStagePreset } from "./chat-replay-multi-stage.js";

export type { ChatReplayPreset, ChatReplayStep } from "./chat-replay-helpers.js";

const metaEnv = (import.meta as { env?: Record<string, string | boolean | undefined> })
  .env;

/**
 * 数据回放仅在开发模式、Vitest 测试模式或显式开启开发环境变量时可用；
 * 正式构建与安装包不会暴露回放入口。
 */
export function isChatReplayEnabled(): boolean {
  return (
    Boolean(metaEnv?.DEV) ||
    metaEnv?.MODE === "test" ||
    metaEnv?.VITE_ENABLE_CHAT_REPLAY === "1"
  );
}

function buildLongDurationPreset(): ChatReplayPreset {
  const convId = "replay-long-duration";
  const runId = "run-long-duration";
  const msgId = `${convId}-assistant-1`;
  const prompt = "演示跨分钟、跨小时工作区间的「已工作」自适应单位展示。";
  const finalMeta = makeReplayMeta("anthropic-messages", {
    modelDisplayName: "回放示例 · 长耗时",
    providerDisplayName: "Anthropic",
    accountDisplayName: "Replay Fixture",
    endpointLabel: "Anthropic Messages",
    thinkingSummary: "思考 Max",
    responseDurationMs: 14_488_000,
    workSpanDurationsMs: { "0-lm1": 448_000, "0-lm2": 14_040_000 },
  });
  const parts: MessageSegment[] = [
    {
      id: "0-lr1",
      seq: 1,
      kind: "reasoning",
      mode: "full",
      text: "第一阶段执行跨包依赖分析与静态检查。",
      state: "completed",
      startedAt: REPLAY_BASE_TS,
      endedAt: REPLAY_BASE_TS + 42_000,
      durationMs: 42_000,
    },
    {
      id: "0-lt1",
      seq: 2,
      kind: "tool",
      origin: "server",
      callId: "call-lt1",
      name: "code_execution",
      state: "completed",
      summaryText: "扫描完成 6 个 workspace 包。",
      sources: [],
      startedAt: REPLAY_BASE_TS + 42_000,
      endedAt: REPLAY_BASE_TS + 448_000,
      durationMs: 406_000,
    },
    {
      id: "0-lm1",
      seq: 3,
      kind: "text",
      text: "第一阶段分析完成（上方折叠区间总耗时 **7分钟28秒**）。",
      state: "completed",
      startedAt: REPLAY_BASE_TS + 448_000,
      endedAt: REPLAY_BASE_TS + 448_000,
    },
    {
      id: "0-lr2",
      seq: 4,
      kind: "reasoning",
      mode: "full",
      text: "第二阶段执行全量端到端验证与跨平台产物比对。",
      state: "completed",
      startedAt: REPLAY_BASE_TS + 448_000,
      endedAt: REPLAY_BASE_TS + 543_000,
      durationMs: 95_000,
    },
    {
      id: "0-lt2",
      seq: 5,
      kind: "tool",
      origin: "local",
      callId: "call-lt2",
      name: "terminal",
      state: "completed",
      summaryText: "全部回归测试与打包产物校验通过。",
      sources: [],
      startedAt: REPLAY_BASE_TS + 543_000,
      endedAt: REPLAY_BASE_TS + 14_488_000,
      durationMs: 13_945_000,
    },
    {
      id: "0-lm2",
      seq: 6,
      kind: "text",
      text: "全量验证完成（上方第二段区间自动格式化为 **3小时54分钟**）。",
      state: "completed",
      startedAt: REPLAY_BASE_TS + 14_488_000,
      endedAt: REPLAY_BASE_TS + 14_488_000,
    },
  ];

  return {
    id: "long-duration",
    label: "长耗时自适应单位（分钟 / 小时）",
    prompt,
    displayMeta: finalMeta,
    steps: [
      {
        delayMs: 0,
        statusText: "回放中…",
        event: {
          type: "snapshot",
          conversationId: convId,
          streamSeq: 0,
          messages: [
            makeReplayUserMessage(convId, runId, prompt),
            makeReplayAssistantMessage(convId, runId, "streaming", [], finalMeta, 1),
          ],
          activeRun: { runId, messageId: msgId, status: "streaming" },
          rawRetentionState: "active",
        },
      },
      {
        delayMs: 400,
        statusText: "回放完成",
        event: {
          type: "message-finalized",
          conversationId: convId,
          messageId: msgId,
          runId,
          fromSeq: 0,
          toSeq: 1,
          message: makeReplayAssistantMessage(
            convId,
            runId,
            "completed",
            parts,
            finalMeta,
            2,
            replayIso(REPLAY_BASE_TS + 14_488_000),
          ),
        },
      },
    ],
  };
}

function buildAllToolIconsPreset(): ChatReplayPreset {
  const convId = "replay-all-tool-icons";
  const runId = "run-all-tool-icons";
  const msgId = `${convId}-assistant-1`;
  const prompt = "展示当前及规划中的各类工具调用图标效果。";
  const finalMeta = makeReplayMeta("openai-responses", {
    modelDisplayName: "回放示例 · 工具图标集",
    providerDisplayName: "OpenAI",
    accountDisplayName: "Replay Fixture",
    endpointLabel: "OpenAI Responses",
    thinkingSummary: null,
    responseDurationMs: 6000,
    workSpanDurationsMs: { "0-i-msg": 6000 },
  });
  const toolSpecs = [
    { name: "file_read", summaryText: "apps/graph-agent/ui/src/pages/TestChatPage.vue" },
    { name: "file_edit", summaryText: "已修改 2 处样式定义" },
    { name: "file_search", summaryText: "命中 4 处引用" },
    { name: "git_diff", summaryText: "3 files changed, +42 -12" },
    { name: "terminal", summaryText: "pnpm test -> 48 passed" },
    { name: "subagent", summaryText: "子代理已完成 UI 核对" },
  ];
  const toolSegments: MessageSegment[] = toolSpecs.map((item, idx) => ({
    id: `0-i-${item.name}`,
    seq: idx + 1,
    kind: "tool",
    origin: "local",
    callId: `call-${item.name}`,
    name: item.name,
    state: "completed",
    summaryText: item.summaryText,
    sources: [],
    startedAt: REPLAY_BASE_TS + idx * 1000,
    endedAt: REPLAY_BASE_TS + (idx + 1) * 1000,
    durationMs: 1000,
  }));
  const textSegment: MessageSegment = {
    id: "0-i-msg",
    seq: toolSegments.length + 1,
    kind: "text",
    text: "已依次演示读取文件、编辑文件、文件搜索、Git 差异、终端命令与子代理任务的图标与折叠展示。",
    state: "completed",
    startedAt: REPLAY_BASE_TS + 6000,
    endedAt: REPLAY_BASE_TS + 6000,
  };

  return {
    id: "all-tool-icons",
    label: "全量工具图标预览（含文件编辑 / Git / 终端）",
    prompt,
    displayMeta: finalMeta,
    steps: [
      {
        delayMs: 0,
        statusText: "回放中…",
        event: {
          type: "snapshot",
          conversationId: convId,
          streamSeq: 0,
          messages: [
            makeReplayUserMessage(convId, runId, prompt),
            makeReplayAssistantMessage(convId, runId, "streaming", [], finalMeta, 1),
          ],
          activeRun: { runId, messageId: msgId, status: "streaming" },
          rawRetentionState: "active",
        },
      },
      {
        delayMs: 300,
        statusText: "回放完成",
        event: {
          type: "message-finalized",
          conversationId: convId,
          messageId: msgId,
          runId,
          fromSeq: 0,
          toSeq: 1,
          message: makeReplayAssistantMessage(
            convId,
            runId,
            "completed",
            [...toolSegments, textSegment],
            finalMeta,
            2,
            replayIso(REPLAY_BASE_TS + 6000),
          ),
        },
      },
    ],
  };
}

function buildCodeMathPreset(): ChatReplayPreset {
  const convId = "replay-code-math";
  const runId = "run-code-math";
  const msgId = `${convId}-assistant-1`;
  const prompt = "用 TypeScript 计算直角三角形的斜边，并说明公式。";
  const finalMeta = makeReplayMeta("openai-responses", {
    modelDisplayName: "回放示例 · GPT-5",
    providerDisplayName: "OpenAI",
    accountDisplayName: "Replay Fixture",
    endpointLabel: "OpenAI Responses",
    thinkingSummary: null,
    responseDurationMs: 2800,
  });
  const chunk1 = [
    "设两条直角边长度为 $a$ 和 \\(b\\)，由勾股定理可得",
    "",
    "\\[c = \\sqrt{a^2 + b^2}\\]",
    "",
    "```ts",
    "function hypotenuse(a: number, b: number): number {",
  ].join("\n");
  const chunk2 = "\n  return Math.hypot(a, b);\n}\n```";
  const chunk3 = "\n\n例如，`hypotenuse(3, 4)` 返回 5。";

  return {
    id: "code-math",
    label: "流式代码与数学公式",
    prompt,
    displayMeta: finalMeta,
    steps: [
      {
        delayMs: 0,
        statusText: "回放中…",
        event: {
          type: "snapshot",
          conversationId: convId,
          streamSeq: 1,
          messages: [
            makeReplayUserMessage(convId, runId, prompt),
            makeReplayAssistantMessage(
              convId,
              runId,
              "streaming",
              [
                {
                  id: "hypotenuse",
                  seq: 1,
                  kind: "text",
                  text: chunk1,
                  state: "streaming",
                  startedAt: REPLAY_BASE_TS,
                },
              ],
              finalMeta,
              1,
            ),
          ],
          activeRun: { runId, messageId: msgId, status: "streaming" },
          rawRetentionState: "active",
        },
      },
      {
        delayMs: 1200,
        statusText: "回放中…",
        event: {
          type: "segment-delta",
          conversationId: convId,
          messageId: msgId,
          runId,
          fromSeq: 1,
          toSeq: 2,
          segmentId: "hypotenuse",
          kind: "text",
          delta: chunk2,
        },
      },
      {
        delayMs: 1000,
        statusText: "回放完成",
        event: {
          type: "message-finalized",
          conversationId: convId,
          messageId: msgId,
          runId,
          fromSeq: 2,
          toSeq: 3,
          message: makeReplayAssistantMessage(
            convId,
            runId,
            "completed",
            [
              {
                id: "hypotenuse",
                seq: 1,
                kind: "text",
                text: chunk1 + chunk2 + chunk3,
                state: "completed",
                startedAt: REPLAY_BASE_TS,
                endedAt: REPLAY_BASE_TS + 2800,
              },
            ],
            finalMeta,
            2,
            replayIso(REPLAY_BASE_TS + 2800),
          ),
        },
      },
    ],
  };
}

export const CHAT_REPLAY_PRESETS: readonly ChatReplayPreset[] = [
  buildMultiStagePreset(),
  buildLongDurationPreset(),
  buildAllToolIconsPreset(),
  buildCodeMathPreset(),
];

export function findChatReplayPreset(id: string): ChatReplayPreset {
  return CHAT_REPLAY_PRESETS.find(p => p.id === id) ?? CHAT_REPLAY_PRESETS[0]!;
}
