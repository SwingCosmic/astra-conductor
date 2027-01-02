import type {
  MessageDisplayMeta,
  MessageSegment,
} from "@astra-conductor/contract/graph-agent";
import {
  REPLAY_BASE_TS,
  makeReplayAssistantMessage,
  makeReplayMeta,
  makeReplayUserMessage,
  replayIso,
  type ChatReplayPreset,
  type ChatReplayStep,
} from "./chat-replay-helpers.js";

export function buildMultiStagePreset(): ChatReplayPreset {
  const convId = "replay-multi-stage";
  const runId = "run-multi-stage";
  const msgId = `${convId}-assistant-1`;
  const prompt =
    "帮我调研 Node.js 24 内置 TypeScript 支持变化，并汇总面向本仓库的升级清单。";
  const baseMeta = makeReplayMeta("openai-responses", {
    modelDisplayName: "回放示例 · GPT-5",
    providerDisplayName: "OpenAI",
    accountDisplayName: "Replay Fixture",
    endpointLabel: "OpenAI Responses",
    thinkingSummary: "思考 High",
  });
  const finalMeta: MessageDisplayMeta = {
    ...baseMeta,
    responseDurationMs: 22_000,
    workSpanDurationsMs: { "0-m1": 14_000, "0-m2": 6_000 },
  };
  const userMsg = makeReplayUserMessage(convId, runId, prompt);
  const pendingAssistant = makeReplayAssistantMessage(
    convId,
    runId,
    "pending",
    [],
    baseMeta,
    1,
  );

  const r1Done: MessageSegment = {
    id: "0-r1",
    seq: 1,
    kind: "reasoning",
    mode: "full",
    text: "先联网搜索 Node.js 24 官方 Release Notes，核对内置 TypeScript 行为。\n重点确认 --experimental-strip-types 是否默认开启。",
    state: "completed",
    startedAt: REPLAY_BASE_TS,
    endedAt: REPLAY_BASE_TS + 4000,
    durationMs: 4000,
  };
  const t1Done: MessageSegment = {
    id: "0-t1",
    seq: 2,
    kind: "tool",
    origin: "server",
    callId: "call-t1",
    name: "web_search",
    state: "completed",
    summaryText: "检索到 Node.js 24 官方发布说明与 TypeScript API 文档。",
    sources: [
      {
        title: "Node.js v24.0.0 Release Notes",
        url: "https://nodejs.org/en/blog/release/v24.0.0",
      },
      {
        title: "Running TypeScript Natively in Node.js",
        url: "https://nodejs.org/api/typescript.html",
      },
    ],
    startedAt: REPLAY_BASE_TS + 5000,
    endedAt: REPLAY_BASE_TS + 8000,
    durationMs: 3000,
  };
  const r2Done: MessageSegment = {
    id: "0-r2",
    seq: 3,
    kind: "reasoning",
    mode: "full",
    text: "需要读取官方文档页核对非擦除语法与 erasableSyntaxOnly 细节。",
    state: "completed",
    startedAt: REPLAY_BASE_TS + 9000,
    endedAt: REPLAY_BASE_TS + 11_000,
    durationMs: 2000,
  };
  const t2Done: MessageSegment = {
    id: "0-t2",
    seq: 4,
    kind: "tool",
    origin: "server",
    callId: "call-t2",
    name: "web_fetch",
    state: "completed",
    summaryText:
      "确认 Type Stripping 默认启用，非擦除语法仍需 --experimental-transform-types。",
    sources: [
      {
        title: "Node.js API · Modules: TypeScript",
        url: "https://nodejs.org/api/typescript.html",
      },
    ],
    startedAt: REPLAY_BASE_TS + 11_000,
    endedAt: REPLAY_BASE_TS + 13_000,
    durationMs: 2000,
  };
  const m1Done: MessageSegment = {
    id: "0-m1",
    seq: 5,
    kind: "text",
    text: "已核对官方文档，Node.js 24 默认启用 Type Stripping（详见 [Node.js 文档](https://nodejs.org/api/typescript.html)）。\n\n接下来运行代码解释器整理仓库升级清单。",
    state: "completed",
    startedAt: REPLAY_BASE_TS + 14_000,
    endedAt: REPLAY_BASE_TS + 16_000,
  };
  const r3Done: MessageSegment = {
    id: "0-r3",
    seq: 6,
    kind: "reasoning",
    mode: "full",
    text: "结合 workspace 配置整理升级必查项。",
    state: "completed",
    startedAt: REPLAY_BASE_TS + 17_000,
    endedAt: REPLAY_BASE_TS + 19_000,
    durationMs: 2000,
  };
  const t3Done: MessageSegment = {
    id: "0-t3",
    seq: 7,
    kind: "tool",
    origin: "server",
    callId: "call-t3",
    name: "code_interpreter",
    state: "completed",
    summaryText: "items=3 | verbatimModuleSyntax, native ABI rebuild, .ts imports",
    sources: [],
    startedAt: REPLAY_BASE_TS + 19_000,
    endedAt: REPLAY_BASE_TS + 21_000,
    durationMs: 2000,
  };
  const m2Done: MessageSegment = {
    id: "0-m2",
    seq: 8,
    kind: "text",
    text: "升级检查清单已整理完成：\n- 校验 `verbatimModuleSyntax` 与纯类型导入\n- 确认 `better-sqlite3` 自动按目标 ABI 重建\n- 附带测试无效相对链接：[不存在页面](/missing/page)",
    state: "completed",
    startedAt: REPLAY_BASE_TS + 21_000,
    endedAt: REPLAY_BASE_TS + 22_000,
  };

  let seq = 0;
  const next = () => ({ fromSeq: seq, toSeq: ++seq });

  const steps: ChatReplayStep[] = [
    {
      delayMs: 0,
      statusText: "回放中…",
      event: {
        type: "snapshot",
        conversationId: convId,
        streamSeq: 0,
        messages: [userMsg, pendingAssistant],
        activeRun: { runId, messageId: msgId, status: "pending" },
        rawRetentionState: "active",
      },
    },
    {
      delayMs: 500,
      statusText: "回放中…",
      event: {
        type: "segment-delta",
        conversationId: convId,
        messageId: msgId,
        runId,
        ...next(),
        segmentId: "0-r1",
        kind: "reasoning",
        delta: "先联网搜索 Node.js 24 官方 Release Notes，核对内置 TypeScript 行为。",
        segmentPatch: {
          seq: 1,
          mode: "full",
          state: "running",
          startedAt: REPLAY_BASE_TS,
        },
      },
    },
    {
      delayMs: 900,
      statusText: "回放中…",
      event: {
        type: "segment-committed",
        conversationId: convId,
        messageId: msgId,
        runId,
        ...next(),
        segment: r1Done,
        messageRevision: 2,
      },
    },
    {
      delayMs: 600,
      statusText: "正在使用服务端工具…",
      event: {
        type: "segment-delta",
        conversationId: convId,
        messageId: msgId,
        runId,
        ...next(),
        segmentId: "0-t1",
        kind: "tool",
        segmentPatch: {
          seq: 2,
          origin: "server",
          callId: "call-t1",
          name: "web_search",
          state: "running",
          summaryText: "Node.js 24 TypeScript type stripping release notes",
          sources: [],
          startedAt: REPLAY_BASE_TS + 5000,
        },
      },
    },
    {
      delayMs: 800,
      statusText: "回放中…",
      event: {
        type: "segment-committed",
        conversationId: convId,
        messageId: msgId,
        runId,
        ...next(),
        segment: t1Done,
        messageRevision: 3,
      },
    },
    {
      delayMs: 500,
      statusText: "回放中…",
      event: {
        type: "segment-committed",
        conversationId: convId,
        messageId: msgId,
        runId,
        ...next(),
        segment: r2Done,
        messageRevision: 4,
      },
    },
    {
      delayMs: 700,
      statusText: "正在使用服务端工具…",
      event: {
        type: "segment-committed",
        conversationId: convId,
        messageId: msgId,
        runId,
        ...next(),
        segment: t2Done,
        messageRevision: 5,
      },
    },
    {
      delayMs: 600,
      statusText: "回放中…",
      event: {
        type: "segment-committed",
        conversationId: convId,
        messageId: msgId,
        runId,
        ...next(),
        segment: m1Done,
        displayMeta: { ...baseMeta, workSpanDurationsMs: { "0-m1": 14_000 } },
        messageRevision: 6,
      },
    },
    {
      delayMs: 600,
      statusText: "回放中…",
      event: {
        type: "segment-committed",
        conversationId: convId,
        messageId: msgId,
        runId,
        ...next(),
        segment: r3Done,
        messageRevision: 7,
      },
    },
    {
      delayMs: 700,
      statusText: "正在使用服务端工具…",
      event: {
        type: "segment-committed",
        conversationId: convId,
        messageId: msgId,
        runId,
        ...next(),
        segment: t3Done,
        messageRevision: 8,
      },
    },
    {
      delayMs: 600,
      statusText: "搜索 1 次 · 网页读取 1 次 · 代码执行 1 次",
      event: {
        type: "message-finalized",
        conversationId: convId,
        messageId: msgId,
        runId,
        ...next(),
        message: makeReplayAssistantMessage(
          convId,
          runId,
          "completed",
          [r1Done, t1Done, r2Done, t2Done, m1Done, r3Done, t3Done, m2Done],
          finalMeta,
          9,
          replayIso(REPLAY_BASE_TS + 22_000),
        ),
      },
    },
  ];

  return {
    id: "multi-stage",
    label: "多步检索 + 分段正文",
    prompt,
    displayMeta: finalMeta,
    steps,
  };
}
