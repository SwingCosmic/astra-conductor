import { describe, expect, it, vi } from "vitest";
import type {
  ConversationStreamEvent,
  MessageSegment,
  UnifiedChatMessage,
} from "@astra-conductor/contract/graph-agent";
import {
  applyConversationStreamEvent,
  createConversationStreamState,
  findLatestActiveStepId,
  hasRunningReasoningSegment,
  projectToOmniChatMessages,
} from "../../ui/src/components/chat/chat-content.js";
import { CHAT_REPLAY_PRESETS } from "../../ui/src/components/chat/chat-replay.js";
import { subscribeConversationStream } from "../../ui/src/services/graph-chat.js";

function makeMessage(
  overrides: Partial<UnifiedChatMessage> & {
    messageId: string;
    messageSeq: number;
    role: UnifiedChatMessage["role"];
    parts: MessageSegment[];
  },
): UnifiedChatMessage {
  return {
    conversationId: "conv-1",
    workspaceId: "chat-default",
    sender:
      overrides.role === "user"
        ? { kind: "user", userId: "u-1" }
        : { kind: "agent", instanceId: "inst-1" },
    mentions: { mentionInstanceIds: [], mentionAll: false },
    status: "completed",
    revision: 1,
    createdAt: "2026-12-30T08:00:00.000Z",
    updatedAt: "2026-12-30T08:00:00.000Z",
    ...overrides,
  };
}

describe("projectToOmniChatMessages (pure §3.2 projection)", () => {
  it("groups pre-text reasoning/tool segments using server workSpanDurationsMs, skips step-boundary, and keeps trailing steps separate", () => {
    const user = makeMessage({
      messageId: "m-user-1",
      messageSeq: 1,
      role: "user",
      parts: [
        {
          id: "u-t1",
          seq: 1,
          kind: "text",
          text: "帮我查一下",
          state: "completed",
          startedAt: 1000,
          endedAt: 1000,
        },
      ],
    });
    const assistant = makeMessage({
      messageId: "m-asst-1",
      messageSeq: 2,
      role: "assistant",
      status: "streaming",
      displayMeta: {
        providerId: "openai",
        providerDisplayName: "OpenAI",
        offeringId: "openai-api",
        accountId: "acc-1",
        accountDisplayName: "Work",
        modelId: "gpt-5",
        modelDisplayName: "GPT-5",
        protocol: "openai-responses",
        endpointLabel: "OpenAI Responses",
        thinkingSummary: "思考 High",
        responseStartedAt: 2000,
        workSpanDurationsMs: {
          "seg-text-1": 12_500,
        },
      },
      parts: [
        {
          id: "seg-step-start",
          seq: 1,
          kind: "step-boundary",
          phase: "start",
          callId: "call-1",
          stepIndex: 0,
          attemptIndex: 1,
        },
        {
          id: "seg-r1",
          seq: 2,
          kind: "reasoning",
          mode: "full",
          text: "思考中",
          state: "completed",
          startedAt: 2000,
          endedAt: 5000,
          durationMs: 3000,
        },
        {
          id: "seg-t1",
          seq: 3,
          kind: "tool",
          origin: "server",
          callId: "call-t1",
          name: "web_search",
          state: "completed",
          summaryText: "找到 2 条结果",
          sources: [{ url: "https://example.com", title: "Example" }],
          startedAt: 5000,
          endedAt: 9000,
          durationMs: 4000,
        },
        {
          id: "seg-text-1",
          seq: 4,
          kind: "text",
          text: "第一段结论",
          state: "completed",
          startedAt: 14_500,
          endedAt: 15_000,
        },
        {
          id: "seg-step-finish",
          seq: 5,
          kind: "step-boundary",
          phase: "finish",
          callId: "call-1",
          stepIndex: 0,
          attemptIndex: 1,
          finishReason: "tool_calls",
        },
        {
          id: "seg-notice-1",
          seq: 6,
          kind: "notice",
          level: "warning",
          code: "tool-calls",
          text: "模型请求本地工具",
        },
        {
          id: "seg-r2",
          seq: 7,
          kind: "reasoning",
          mode: "full",
          text: "继续推理",
          state: "running",
          startedAt: 16_000,
        },
      ],
    });

    const projected = projectToOmniChatMessages([assistant, user]);
    expect(projected.map(m => m.content[0]?.type)).toEqual([
      "text",
      "ai-activity-group",
      "stream",
      "chat-notice",
      "ai-activity",
    ]);

    const groupSeg = projected[1]!.content[0]!;
    expect(groupSeg.type).toBe("ai-activity-group");
    if (groupSeg.type === "ai-activity-group") {
      expect(groupSeg.data.durationMs).toBe(12_500);
      expect(groupSeg.data.items.map(i => i.id)).toEqual(["seg-r1", "seg-t1"]);
    }

    const textSeg = projected[2]!.content[0]!;
    expect(textSeg.type).toBe("stream");
    if (textSeg.type === "stream") {
      expect(textSeg.data).toEqual({ markdown: "第一段结论", isFinished: true });
    }

    const trailingSeg = projected[4]!.content[0]!;
    expect(trailingSeg.type).toBe("ai-activity");
    expect(trailingSeg.id).toBe("seg-r2");

    expect(findLatestActiveStepId([user, assistant])).toBe("seg-r2");
    expect(hasRunningReasoningSegment([user, assistant])).toBe(true);
  });

  it("strips any unexpected internal pointers, signatures, or encrypted fields and marks purged files/tools read-only", () => {
    const rogueTool = {
      id: "seg-tool-1",
      seq: 1,
      kind: "tool",
      origin: "server",
      callId: "call-1",
      name: "web_search",
      state: "completed",
      summaryText: "公开摘要",
      sources: [{ url: "https://example.com", title: "Docs" }],
      startedAt: 1000,
      endedAt: 2000,
      durationMs: 1000,
      detailObjectId: "internal-obj-secret",
      signature: "cot-sig-secret",
      thoughtSignature: "gem-sig-secret",
      encrypted_content: "enc-secret",
    } as unknown as MessageSegment;

    const fileSeg: MessageSegment = {
      id: "seg-file-1",
      seq: 2,
      kind: "file",
      name: "report.pdf",
      mediaType: "application/pdf",
      sizeBytes: 2048,
      objectId: "att-1",
      previewUrl: "/api/v1/graph-agent/files/att-1",
    };

    const msg = makeMessage({
      messageId: "m-1",
      messageSeq: 1,
      role: "assistant",
      parts: [rogueTool, fileSeg],
    });

    const projected = projectToOmniChatMessages([msg], { rawRetentionState: "purged" });
    const serialized = JSON.stringify(projected);
    expect(serialized).not.toContain("detailObjectId");
    expect(serialized).not.toContain("internal-obj-secret");
    expect(serialized).not.toContain("cot-sig-secret");
    expect(serialized).not.toContain("gem-sig-secret");
    expect(serialized).not.toContain("enc-secret");

    const toolSeg = projected[1]!.content[0]!;
    expect(toolSeg.type).toBe("ai-activity");
    if (toolSeg.type === "ai-activity" && toolSeg.data.kind === "tool") {
      expect(toolSeg.data.purged).toBe(true);
    }

    const projectedFile = projected[0]!.content[0]!;
    expect(projectedFile.type).toBe("chat-file");
    if (projectedFile.type === "chat-file") {
      expect(projectedFile.data.purged).toBe(true);
      expect(projectedFile.data.previewUrl).toBeUndefined();
    }
  });
});

describe("applyConversationStreamEvent (client §5.3 invariants)", () => {
  it("applies snapshot atomically, updates same bubble by messageId/segmentId, enforces revision & contiguous seq, and flags gap resync", () => {
    const initial = createConversationStreamState("conv-1");
    const userMsg = makeMessage({
      messageId: "m-u1",
      messageSeq: 1,
      role: "user",
      parts: [
        {
          id: "u-1",
          seq: 1,
          kind: "text",
          text: "你好",
          state: "completed",
          startedAt: 1000,
        },
      ],
    });
    const pendingAssistant = makeMessage({
      messageId: "m-a1",
      messageSeq: 2,
      role: "assistant",
      status: "pending",
      parts: [],
      revision: 1,
    });

    let state = applyConversationStreamEvent(initial, {
      type: "snapshot",
      conversationId: "conv-1",
      streamSeq: 5,
      messages: [userMsg, pendingAssistant],
      activeRun: { runId: "run-1", messageId: "m-a1", status: "pending" },
      rawRetentionState: "active",
    });
    expect(state.localSeq).toBe(5);
    expect(state.messages).toHaveLength(2);

    // Contiguous delta updates the same assistant bubble & segment ID.
    state = applyConversationStreamEvent(state, {
      type: "segment-delta",
      conversationId: "conv-1",
      messageId: "m-a1",
      runId: "run-1",
      fromSeq: 5,
      toSeq: 6,
      segmentId: "t-1",
      kind: "text",
      delta: "Hello ",
      segmentPatch: { seq: 1, state: "streaming", startedAt: 2000 },
    });
    state = applyConversationStreamEvent(state, {
      type: "segment-delta",
      conversationId: "conv-1",
      messageId: "m-a1",
      runId: "run-1",
      fromSeq: 6,
      toSeq: 7,
      segmentId: "t-1",
      kind: "text",
      delta: "world",
    });
    expect(state.messages[1]!.parts).toHaveLength(1);
    expect(state.messages[1]!.parts[0]).toMatchObject({
      id: "t-1",
      kind: "text",
      text: "Hello world",
    });

    // Committed segment advances revision and preserves server timestamps.
    state = applyConversationStreamEvent(state, {
      type: "segment-committed",
      conversationId: "conv-1",
      messageId: "m-a1",
      runId: "run-1",
      fromSeq: 7,
      toSeq: 8,
      segment: {
        id: "t-1",
        seq: 1,
        kind: "text",
        text: "Hello world!",
        state: "completed",
        startedAt: 2000,
        endedAt: 4500,
      },
      messageRevision: 3,
    });
    expect(state.messages[1]!.revision).toBe(3);

    // Stale lower-revision commit cannot overwrite newer state.
    state = applyConversationStreamEvent(state, {
      type: "segment-committed",
      conversationId: "conv-1",
      messageId: "m-a1",
      runId: "run-1",
      fromSeq: 8,
      toSeq: 9,
      segment: {
        id: "t-1",
        seq: 1,
        kind: "text",
        text: "stale text",
        state: "streaming",
        startedAt: 2000,
      },
      messageRevision: 2,
    });
    expect(state.messages[1]!.parts[0]).toMatchObject({
      text: "Hello world!",
      endedAt: 4500,
    });

    // Gap in sequence sets needsResync without corrupting messages.
    const gapped = applyConversationStreamEvent(state, {
      type: "segment-delta",
      conversationId: "conv-1",
      messageId: "m-a1",
      runId: "run-1",
      fromSeq: 12,
      toSeq: 13,
      segmentId: "t-1",
      kind: "text",
      delta: "skipped",
    });
    expect(gapped.needsResync).toBe(true);
    expect(gapped.localSeq).toBe(9);

    // Finalization seals message and clears activeRun.
    const finalized = applyConversationStreamEvent(state, {
      type: "message-finalized",
      conversationId: "conv-1",
      messageId: "m-a1",
      runId: "run-1",
      fromSeq: 9,
      toSeq: 10,
      message: {
        ...state.messages[1]!,
        status: "completed",
        revision: 4,
        completedAt: "2026-12-30T08:00:05.000Z",
      },
    });
    expect(finalized.activeRun).toBeNull();
    expect(finalized.messages[1]!.status).toBe("completed");
  });

  it("drives all CHAT_REPLAY_PRESETS through the unified ConversationStreamEvent reducer & projection cleanly", () => {
    for (const preset of CHAT_REPLAY_PRESETS) {
      let state = createConversationStreamState(
        preset.steps[0]?.event.conversationId ?? "",
      );
      for (const step of preset.steps) {
        state = applyConversationStreamEvent(state, step.event);
        expect(state.needsResync, `preset ${preset.id} had seq gap`).toBe(false);
      }
      expect(state.activeRun).toBeNull();
      const projected = projectToOmniChatMessages(state.messages, {
        rawRetentionState: state.rawRetentionState,
      });
      expect(projected.length, `preset ${preset.id} projected empty`).toBeGreaterThan(1);
    }
  });
});

describe("subscribeConversationStream (SSE transport isolation)", () => {
  it("parses ConversationStreamEvent frames and detaches cleanly without stopping server runs", async () => {
    const events: ConversationStreamEvent[] = [];
    const payload: ConversationStreamEvent[] = [
      {
        type: "snapshot",
        conversationId: "conv-1",
        streamSeq: 0,
        messages: [],
        activeRun: null,
        rawRetentionState: "active",
      },
      {
        type: "heartbeat",
        conversationId: "conv-1",
        streamSeq: 1,
      },
    ];
    const sseText = payload.map(ev => `data: ${JSON.stringify(ev)}\n\n`).join("");
    const openConversationStream = vi.fn(
      async () =>
        new Response(sseText, {
          headers: { "content-type": "text/event-stream" },
        }),
    );
    const onClose = vi.fn();

    const sub = subscribeConversationStream(
      { openConversationStream },
      { conversationId: "conv-1", afterSeq: 0 },
      {
        onEvent: ev => events.push(ev),
        onClose,
      },
    );
    await sub.done;

    expect(openConversationStream).toHaveBeenCalledTimes(1);
    expect(events).toEqual(payload);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("does not regress terminal tool sources or summaryText when a sparser segment-committed arrives late", () => {
    let state = applyConversationStreamEvent(createConversationStreamState("conv-1"), {
      type: "snapshot",
      conversationId: "conv-1",
      streamSeq: 0,
      messages: [
        makeMessage({
          messageId: "m-a1",
          messageSeq: 1,
          role: "assistant",
          status: "streaming",
          revision: 1,
          parts: [],
        }),
      ],
      activeRun: { runId: "run-1", messageId: "m-a1", status: "streaming" },
      rawRetentionState: "active",
    });

    state = applyConversationStreamEvent(state, {
      type: "segment-delta",
      conversationId: "conv-1",
      messageId: "m-a1",
      runId: "run-1",
      fromSeq: 0,
      toSeq: 1,
      segmentId: "tool-0",
      kind: "tool",
      segmentPatch: {
        id: "tool-0",
        seq: 1,
        kind: "tool",
        origin: "server",
        callId: "ws_1",
        name: "web_search",
        state: "completed",
        summaryText: "Anthropic PDF support",
        sources: [{ url: "https://platform.claude.com/docs", title: "PDF" }],
        startedAt: 1000,
        endedAt: 2000,
        durationMs: 1000,
      },
    });

    state = applyConversationStreamEvent(state, {
      type: "segment-committed",
      conversationId: "conv-1",
      messageId: "m-a1",
      runId: "run-1",
      fromSeq: 1,
      toSeq: 2,
      messageRevision: 2,
      segment: {
        id: "tool-0",
        seq: 1,
        kind: "tool",
        origin: "server",
        callId: "ws_1",
        name: "web_search",
        state: "completed",
        summaryText: "",
        sources: [],
        startedAt: 1000,
        endedAt: 1500,
        durationMs: 1000,
      },
    });

    const tool = state.messages[0]!.parts[0]!;
    expect(tool).toMatchObject({
      kind: "tool",
      summaryText: "Anthropic PDF support",
      sources: [{ url: "https://platform.claude.com/docs", title: "PDF" }],
    });
  });
});
