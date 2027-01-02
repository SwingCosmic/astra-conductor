import { cp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type {
  PairedLocalToolResult,
  StoredContinuationState,
} from "@astra-conductor/core/internal";
import {
  composeChatContext,
  composeStepChatContext,
  type ComposeStepChatContextInput,
  type StepHistoryMessage,
} from "../../src/server/chat/context.js";
import { temporaryDirectory } from "../helpers/graph-server.js";
import {
  computeAvailableInputTokens,
  estimateTextTokens,
  groupHistoryForTrimming,
} from "../../src/server/prompts/budget.js";
import {
  inspectPromptBundle,
  promptDirectory,
  PromptLoader,
} from "../../src/server/prompts/loader.js";
import { hashPromptText } from "../../src/server/prompts/snapshot.js";

const bundle = new PromptLoader().load();

const coreFileTools = [
  {
    name: "files_list",
    description: "List files in chat-temp",
    parameters: { type: "object", properties: { path: { type: "string" } } },
  },
  {
    name: "files_read",
    description: "Read a UTF-8 text file with line ranges",
    parameters: { type: "object", properties: { path: { type: "string" } } },
  },
  {
    name: "files_write",
    description: "Create or replace a UTF-8 text file",
    parameters: { type: "object", properties: { path: { type: "string" } } },
  },
  {
    name: "files_edit",
    description: "Apply exact text replacements to a file",
    parameters: { type: "object", properties: { path: { type: "string" } } },
  },
];

function baseStepInput(
  overrides: Partial<ComposeStepChatContextInput<StepHistoryMessage>> = {},
): ComposeStepChatContextInput<StepHistoryMessage> {
  return {
    now: new Date("2026-04-01T10:00:00Z"),
    hostRuntime: "web",
    providerId: "openai",
    offeringId: "openai-direct",
    modelId: "gpt-5.4",
    protocol: "openai-responses",
    contextWindow: 128000,
    maxOutputTokens: 8000,
    serverTools: [],
    localTools: coreFileTools,
    historyMessages: [
      {
        messageId: "msg-user-1",
        role: "user",
        parts: [{ kind: "text", text: "Please inspect notes.md in chat-temp." }],
      },
    ],
    ...overrides,
  };
}

function userMsg(id: string, text: string): StepHistoryMessage {
  return { messageId: id, role: "user", parts: [{ kind: "text", text }] };
}

function assistantMsg(id: string, text: string): StepHistoryMessage {
  return { messageId: id, role: "assistant", parts: [{ kind: "text", text }] };
}

function assistantToolCallMsg(
  id: string,
  calls: Array<{ callId: string; name: string; inputPreview: string }>,
): StepHistoryMessage {
  return {
    messageId: id,
    role: "assistant",
    parts: calls.map(call => ({
      kind: "tool",
      callId: call.callId,
      name: call.name,
      inputPreview: call.inputPreview,
      summaryText: `Called ${call.name}`,
    })),
  };
}

function toolResultMsg(id: string, callId: string, output: string): StepHistoryMessage {
  return {
    messageId: id,
    role: "tool",
    parts: [
      {
        kind: "tool",
        callId,
        name: "files_read",
        outputPreview: output,
        summaryText: output,
      },
    ],
  };
}

const sampleContinuation: StoredContinuationState = {
  protocol: "openai-responses",
  bindingFingerprint: {
    providerId: "openai",
    offeringId: "openai-direct",
    accountId: "acc-1",
    protocol: "openai-responses",
    upstreamModelId: "gpt-5.4",
    bindingRevision: "rev-1",
  },
  nativeItems: [
    {
      type: "function_call",
      call_id: "call-1",
      name: "files_read",
      arguments: '{"path":"notes.md"}',
    },
  ],
};

const sampleToolResults: PairedLocalToolResult[] = [
  {
    callId: "call-1",
    name: "files_read",
    output: JSON.stringify({
      status: "completed",
      data: { relativePath: "notes.md", content: "Hello from notes" },
    }),
  },
];

describe("PROMPT-1.3 step-level composition, budget trimming, and PromptSnapshot", () => {
  it("passes manifest integrity check for built-in prompt bundle", () => {
    const result = inspectPromptBundle(promptDirectory, "check");
    expect(result.bundle.recipeId).toBe("chat");
    expect(result.manifest.files.length).toBeGreaterThanOrEqual(8);
  });

  it("estimates tokens deterministically for ASCII and CJK content", () => {
    expect(estimateTextTokens("")).toBe(0);
    expect(estimateTextTokens("abcd")).toBe(1);
    expect(estimateTextTokens("abcde")).toBe(2);
    expect(estimateTextTokens("你好世界")).toBe(4);
    expect(estimateTextTokens("hello你好")).toBe(4);
    expect(computeAvailableInputTokens(null, 4096)).toBeNull();
    expect(computeAvailableInputTokens(128000, 8000)).toBe(128000 - 8000 - 1024);
    expect(computeAvailableInputTokens(1000, 1200)).toBe(0);
  });

  it("builds a complete frozen PromptSnapshot with accurate token accounting", () => {
    const result = composeStepChatContext(baseStepInput(), bundle);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const { snapshot } = result;
    expect(snapshot.snapshotId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(snapshot.recipeId).toBe("chat");
    expect(snapshot.bundleRevision).toBe(bundle.revision);
    expect(snapshot.trimmedHistoryCount).toBe(0);
    expect(snapshot.stablePrefixHash).toBe(hashPromptText(result.stablePrefix));
    expect(snapshot.systemPromptHash).toBe(hashPromptText(result.systemPrompt));
    expect(snapshot.availableTokens).toBe(128000 - 8000 - 1024);
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot.blocks)).toBe(true);
    expect(Object.isFrozen(snapshot.omitted)).toBe(true);

    expect(snapshot.blocks.map(block => block.blockId)).toEqual([
      "host-safety",
      "chat",
      "core-file-tools",
      "env-core",
      "local-tool-schemas",
      "current-user-turn",
    ]);
    for (const block of snapshot.blocks) {
      expect(block.sourceRef.length).toBeGreaterThan(0);
      expect(block.revisionId.length).toBeGreaterThan(0);
      expect(block.estimatedTokens).toBeGreaterThan(0);
    }
    const blockTokenSum = snapshot.blocks.reduce(
      (sum, block) => sum + block.estimatedTokens,
      0,
    );
    expect(snapshot.estimatedTotalTokens).toBe(blockTokenSum);
    expect(snapshot.omitted).toEqual([
      { blockId: "server-tools", reason: "condition" },
      { blockId: "web-search", reason: "condition" },
    ]);
  });

  it("keeps stablePrefix byte-identical across steps when only localTime, priorContinuation, and pairedToolResults change", () => {
    const step0 = composeStepChatContext(
      baseStepInput({
        now: new Date("2026-04-01T10:00:00Z"),
        priorContinuation: null,
        pairedToolResults: [],
      }),
      bundle,
    );
    const step1 = composeStepChatContext(
      baseStepInput({
        now: new Date("2026-04-01T10:05:30Z"),
        priorContinuation: sampleContinuation,
        pairedToolResults: sampleToolResults,
      }),
      bundle,
    );
    expect(step0.ok).toBe(true);
    expect(step1.ok).toBe(true);
    if (!step0.ok || !step1.ok) return;

    expect(step1.stablePrefix).toBe(step0.stablePrefix);
    expect(step1.snapshot.stablePrefixHash).toBe(step0.snapshot.stablePrefixHash);
    expect(step1.systemPrompt).not.toBe(step0.systemPrompt);
    expect(step1.snapshot.systemPromptHash).not.toBe(step0.snapshot.systemPromptHash);
    expect(step1.snapshot.snapshotId).not.toBe(step0.snapshot.snapshotId);

    expect(step1.snapshot.blocks.map(block => block.blockId)).toContain(
      "prior-continuation",
    );
    expect(step1.snapshot.blocks.map(block => block.blockId)).toContain(
      "paired-tool-results",
    );
    expect(step0.snapshot.blocks.map(block => block.blockId)).not.toContain(
      "prior-continuation",
    );
  });

  it("re-evaluates stablePrefix on binding/tool change without mutating prior snapshots", () => {
    const first = composeStepChatContext(
      baseStepInput({
        serverTools: [{ name: "web_search" }],
        localTools: coreFileTools,
      }),
      bundle,
    );
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    const firstSnapshotBefore = structuredClone(first.snapshot);
    const second = composeStepChatContext(
      baseStepInput({
        providerId: "anthropic",
        offeringId: "anthropic-direct",
        modelId: "claude-sonnet-4-6",
        protocol: "anthropic-messages",
        serverTools: [],
        localTools: [],
      }),
      bundle,
    );
    expect(second.ok).toBe(true);
    if (!second.ok) return;

    expect(second.stablePrefix).not.toBe(first.stablePrefix);
    expect(second.snapshot.stablePrefixHash).not.toBe(first.snapshot.stablePrefixHash);
    expect(second.systemPrompt).not.toContain("Cite only real source URLs");
    expect(second.systemPrompt).not.toContain("files_edit");
    expect(first.snapshot).toEqual(firstSnapshotBefore);
  });

  it("groups assistant tool-call messages with paired tool results atomically", () => {
    const history: StepHistoryMessage[] = [
      userMsg("u1", "first"),
      assistantToolCallMsg("a1", [
        { callId: "c1", name: "files_read", inputPreview: "a.txt" },
        { callId: "c2", name: "files_read", inputPreview: "b.txt" },
      ]),
      toolResultMsg("t1", "c1", "content-a"),
      toolResultMsg("t2", "c2", "content-b"),
      assistantMsg("a2", "summary"),
    ];
    const groups = groupHistoryForTrimming(history);
    expect(groups.map(group => group.map(msg => msg.messageId))).toEqual([
      ["u1"],
      ["a1", "t1", "t2"],
      ["a2"],
    ]);
  });

  it("trims oldest optional history while keeping tool-call/result pairs intact and preserving stablePrefix", () => {
    const oldUser = userMsg("u1", "A".repeat(400));
    const pairAssistant = assistantToolCallMsg("a1", [
      { callId: "c1", name: "files_read", inputPreview: "B".repeat(320) },
    ]);
    const pairTool = toolResultMsg("t1", "c1", "C".repeat(320));
    const recentUser = userMsg("u2", "D".repeat(160));
    const recentAssistant = assistantMsg("a2", "E".repeat(160));
    const currentUser = userMsg("u3", "Current question");

    const fullHistory = [
      oldUser,
      pairAssistant,
      pairTool,
      recentUser,
      recentAssistant,
      currentUser,
    ];

    const baseline = composeStepChatContext(
      baseStepInput({
        contextWindow: null,
        maxOutputTokens: null,
        historyMessages: fullHistory,
      }),
      bundle,
    );
    expect(baseline.ok).toBe(true);
    if (!baseline.ok) return;

    // Budget that fits everything EXCEPT oldUser: drops only oldUser, keeps tool pair intact.
    // Use a plausible contextWindow (>= 4096) with maxOutputTokens reserving the rest.
    const validWindow = 8192;
    const dropOldUserOnlyAvailable = baseline.snapshot.estimatedTotalTokens - 40;
    const partialTrim = composeStepChatContext(
      baseStepInput({
        contextWindow: validWindow,
        maxOutputTokens: validWindow - dropOldUserOnlyAvailable,
        safetyMarginTokens: 0,
        historyMessages: fullHistory,
      }),
      bundle,
    );
    expect(partialTrim.ok).toBe(true);
    if (!partialTrim.ok) return;
    expect(partialTrim.historyMessages.map(msg => msg.messageId)).toEqual([
      "a1",
      "t1",
      "u2",
      "a2",
      "u3",
    ]);
    expect(partialTrim.snapshot.trimmedHistoryCount).toBe(1);
    expect(partialTrim.stablePrefix).toBe(baseline.stablePrefix);

    // Tighter budget that forces trimming into the tool pair: drops BOTH a1 and t1 together!
    const dropToolPairAvailable = partialTrim.snapshot.estimatedTotalTokens - 20;
    const pairTrim = composeStepChatContext(
      baseStepInput({
        contextWindow: validWindow,
        maxOutputTokens: validWindow - dropToolPairAvailable,
        safetyMarginTokens: 0,
        historyMessages: fullHistory,
      }),
      bundle,
    );
    expect(pairTrim.ok).toBe(true);
    if (!pairTrim.ok) return;
    expect(pairTrim.historyMessages.map(msg => msg.messageId)).toEqual([
      "u2",
      "a2",
      "u3",
    ]);
    expect(pairTrim.snapshot.trimmedHistoryCount).toBe(3);
    expect(pairTrim.stablePrefix).toBe(baseline.stablePrefix);
  });

  it("drops optional prompt blocks only after optional history is exhausted", () => {
    const withOptional = composeStepChatContext(
      baseStepInput({
        contextWindow: null,
        maxOutputTokens: null,
        serverTools: [{ name: "web_search" }],
        localTools: coreFileTools,
        historyMessages: [userMsg("u-current", "Hello")],
      }),
      bundle,
    );
    expect(withOptional.ok).toBe(true);
    if (!withOptional.ok) return;

    const webSearchBlock = withOptional.snapshot.blocks.find(
      b => b.blockId === "web-search",
    );
    expect(webSearchBlock).toBeDefined();

    // Window just small enough to drop lowest-priority optional unit (web-search, priority 60).
    const validWindow = 8192;
    const tightAvailable = withOptional.snapshot.estimatedTotalTokens - 1;
    const trimmed = composeStepChatContext(
      baseStepInput({
        contextWindow: validWindow,
        maxOutputTokens: validWindow - tightAvailable,
        safetyMarginTokens: 0,
        serverTools: [{ name: "web_search" }],
        localTools: coreFileTools,
        historyMessages: [userMsg("u-current", "Hello")],
      }),
      bundle,
    );
    expect(trimmed.ok).toBe(true);
    if (!trimmed.ok) return;

    expect(trimmed.composition.blocks.map(b => b.blockId)).toContain("host-safety");
    expect(trimmed.composition.blocks.map(b => b.blockId)).toContain("chat");
    expect(trimmed.composition.blocks.map(b => b.blockId)).toContain("env-core");
    expect(trimmed.composition.blocks.map(b => b.blockId)).not.toContain("web-search");
    expect(trimmed.snapshot.omitted).toContainEqual({
      blockId: "web-search",
      reason: "budget-trimmed",
    });
  });

  it("returns structured context-insufficient when required blocks or active continuation exceed valid window", () => {
    const tight = composeStepChatContext(
      baseStepInput({
        contextWindow: 4096,
        maxOutputTokens: 3800,
        historyMessages: [userMsg("u1", "Hello")],
      }),
      bundle,
    );
    expect(tight.ok).toBe(false);
    if (tight.ok) return;
    expect(tight.code).toBe("context-insufficient");
    expect(tight.availableTokens).toBeGreaterThan(0);
    expect(tight.estimatedTokens).toBeGreaterThan(tight.availableTokens);
    expect(tight.reason).toContain("exceed available context window budget");

    // Active continuation + pairedToolResults cannot be silently dropped.
    const hugeToolResult: PairedLocalToolResult[] = [
      { callId: "call-1", name: "files_read", output: "X".repeat(20000) },
    ];
    const continuationOverflow = composeStepChatContext(
      baseStepInput({
        contextWindow: 4096,
        maxOutputTokens: 200,
        historyMessages: [userMsg("old", "earlier"), userMsg("cur", "current")],
        priorContinuation: sampleContinuation,
        pairedToolResults: hugeToolResult,
      }),
      bundle,
    );
    expect(continuationOverflow.ok).toBe(false);
    if (continuationOverflow.ok) return;
    expect(continuationOverflow.code).toBe("context-insufficient");
    expect(continuationOverflow.estimatedTokens).toBeGreaterThan(
      continuationOverflow.availableTokens,
    );

    // Output reservation + safety margin >= contextWindow produces availableTokens === 0.
    const zeroBudget = composeStepChatContext(
      baseStepInput({
        contextWindow: 4096,
        maxOutputTokens: 4000,
      }),
      bundle,
    );
    expect(zeroBudget.ok).toBe(false);
    if (zeroBudget.ok) return;
    expect(zeroBudget.code).toBe("context-insufficient");
    expect(zeroBudget.availableTokens).toBe(0);
  });

  it("applies 1M fallback compaction cap instead of false trimming when contextWindow is misconfigured", () => {
    // Typo: 100K configured against 1M catalog reference -> fallback to 1M instead of trimming
    const typoResult = composeStepChatContext(
      baseStepInput({
        contextWindow: 100_000,
        referenceContextWindow: 1_000_000,
        maxOutputTokens: 8192,
        historyMessages: [
          userMsg("u1", "A".repeat(400_000)), // ~100K tokens
          userMsg("u2", "Current"),
        ],
      }),
      bundle,
    );
    expect(typoResult.ok).toBe(true);
    if (!typoResult.ok) return;
    expect(typoResult.snapshot.trimmedHistoryCount).toBe(0);
    expect(typoResult.snapshot.availableTokens).toBe(1_000_000 - 8192 - 1024);

    // Too small (< 4096, e.g. forgot K unit) -> fallback to 1M instead of false context-insufficient
    const tooSmallResult = composeStepChatContext(
      baseStepInput({
        contextWindow: 200,
        maxOutputTokens: 50,
        historyMessages: [userMsg("u1", "Hello")],
      }),
      bundle,
    );
    expect(tooSmallResult.ok).toBe(true);
    if (!tooSmallResult.ok) return;
    expect(tooSmallResult.snapshot.availableTokens).toBe(1_000_000 - 50 - 1024);
  });

  it("handles unknown contextWindow (null) without trimming", () => {
    const result = composeStepChatContext(
      baseStepInput({
        contextWindow: null,
        maxOutputTokens: null,
        historyMessages: [
          userMsg("u1", "A".repeat(2000)),
          assistantMsg("a1", "B".repeat(2000)),
          userMsg("u2", "Current"),
        ],
      }),
      bundle,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.snapshot.availableTokens).toBeNull();
    expect(result.snapshot.trimmedHistoryCount).toBe(0);
    expect(result.historyMessages).toHaveLength(3);
  });

  it("defaults isSingleTurnSlice to false in composeStepChatContext while preserving composeChatContext as true", async () => {
    const root = await temporaryDirectory();
    await cp(promptDirectory, root, { recursive: true });
    const registryPath = join(root, "registry.json");
    const registry = JSON.parse(await readFile(registryPath, "utf8"));
    registry.units.push({
      id: "multi-step-probe",
      revision: "1",
      kind: "tool-guidance",
      segment: "stable",
      priority: 50,
      required: false,
      templatePath: "templates/commands/multi-step-probe.md",
      injectWhen: {
        field: "conversation.isSingleTurnSlice",
        op: "eq",
        value: false,
      },
      requiredVars: [],
      maxTokens: 64,
      overridePolicy: "locked",
    });
    await writeFile(registryPath, JSON.stringify(registry));
    await writeFile(
      join(root, "templates/commands/multi-step-probe.md"),
      "Multi-step loop active.",
    );
    const recipePath = join(root, "recipes/chat.json");
    await writeFile(
      recipePath,
      (await readFile(recipePath, "utf8")).replace(
        '"core-file-tools"',
        '"core-file-tools", "multi-step-probe"',
      ),
    );
    const probeBundle = inspectPromptBundle(root, "refresh").bundle;

    const legacy = composeChatContext(baseStepInput(), probeBundle);
    expect(legacy.systemPrompt).not.toContain("Multi-step loop active.");

    const stepDefault = composeStepChatContext(baseStepInput(), probeBundle);
    expect(stepDefault.ok).toBe(true);
    if (!stepDefault.ok) return;
    expect(stepDefault.systemPrompt).toContain("Multi-step loop active.");

    const stepExplicitSingle = composeStepChatContext(
      baseStepInput({ isSingleTurnSlice: true }),
      probeBundle,
    );
    expect(stepExplicitSingle.ok).toBe(true);
    if (!stepExplicitSingle.ok) return;
    expect(stepExplicitSingle.systemPrompt).not.toContain("Multi-step loop active.");
  });
});
