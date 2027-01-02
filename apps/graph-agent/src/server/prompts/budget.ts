import {
  resolveEffectiveContextWindow,
  type ContextWindowResolution,
  type PairedLocalToolResult,
  type StoredContinuationState,
} from "@astra-conductor/core/internal";
import type { LocalToolCandidate } from "../models/server-tool-filter.js";
import type { PromptBlock, PromptComposition } from "./composer.js";
import {
  hashPromptText,
  type PromptOmittedBlock,
  type PromptSnapshotBlock,
} from "./snapshot.js";

export interface StepLocalToolCandidate extends LocalToolCandidate {
  readonly description?: string;
  readonly parameters?: Record<string, unknown>;
}

export interface StepHistoryPart {
  readonly kind: string;
  readonly text?: string;
  readonly callId?: string;
  readonly name?: string;
  readonly summaryText?: string;
  readonly inputPreview?: string;
  readonly outputPreview?: string;
  readonly sizeBytes?: number;
  readonly mediaType?: string;
}

export interface StepHistoryMessage {
  readonly messageId?: string;
  readonly turnId?: string;
  readonly role: "user" | "assistant" | "system" | "tool";
  readonly parts: readonly StepHistoryPart[];
}

export interface ContextBudgetInput<TMessage extends StepHistoryMessage> {
  readonly composition: PromptComposition;
  readonly contextWindow: number | null;
  readonly referenceContextWindow?: number | null;
  readonly observedInputTokens?: number | null;
  readonly maxOutputTokens: number | null;
  readonly safetyMarginTokens?: number;
  readonly historyMessages: readonly TMessage[];
  readonly localTools: readonly StepLocalToolCandidate[];
  readonly priorContinuation?: StoredContinuationState | null;
  readonly pairedToolResults?: readonly PairedLocalToolResult[];
}

export interface ContextBudgetApplied<TMessage extends StepHistoryMessage> {
  readonly ok: true;
  readonly composition: PromptComposition;
  readonly historyMessages: readonly TMessage[];
  readonly trimmedHistoryCount: number;
  readonly snapshotBlocks: readonly PromptSnapshotBlock[];
  readonly omitted: readonly PromptOmittedBlock[];
  readonly estimatedTotalTokens: number;
  readonly availableTokens: number | null;
  readonly windowResolution: ContextWindowResolution;
}

export interface ContextInsufficientResult {
  readonly ok: false;
  readonly code: "context-insufficient";
  readonly estimatedTokens: number;
  readonly availableTokens: number;
  readonly reason: string;
}

export type ContextBudgetResult<TMessage extends StepHistoryMessage> =
  | ContextBudgetApplied<TMessage>
  | ContextInsufficientResult;

const MESSAGE_FRAMING_TOKENS = 4;
const TOOL_PART_FRAMING_TOKENS = 4;
const FILE_PART_FRAMING_TOKENS = 16;
const TOOL_SCHEMA_FRAMING_TOKENS = 8;
const MIN_SAFETY_MARGIN_TOKENS = 16;
const MAX_SAFETY_MARGIN_TOKENS = 1024;
const SAFETY_MARGIN_RATIO = 0.05;
const NON_PORTABLE_PART_KINDS = new Set(["reasoning", "notice", "step-boundary"]);

/**
 * Deterministic token estimator requiring no native tokenizer:
 * counts ceil(asciiChars / 4) + nonAsciiChars so estimates are stable across platforms
 * and conservatively account for CJK/emoji multibyte sequences.
 */
export function estimateTextTokens(text: string): number {
  if (!text) return 0;
  let asciiChars = 0;
  let nonAsciiChars = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0);
    if (code !== undefined && code <= 0x7f) asciiChars += 1;
    else nonAsciiChars += 1;
  }
  return Math.ceil(asciiChars / 4) + nonAsciiChars;
}

export function estimateJsonTokens(value: unknown): number {
  if (value === undefined || value === null) return 0;
  const serialized = JSON.stringify(value);
  return serialized ? estimateTextTokens(serialized) : 0;
}

function estimateToolPartTokens(part: StepHistoryPart): number {
  const fields = [
    part.name,
    part.callId,
    part.inputPreview,
    part.outputPreview,
    part.summaryText,
    part.text,
  ];
  let total = TOOL_PART_FRAMING_TOKENS;
  for (const value of fields) {
    if (value) total += estimateTextTokens(value);
  }
  return total;
}

function estimateFilePartTokens(part: StepHistoryPart): number {
  const sizeAllowance =
    typeof part.sizeBytes === "number" && part.sizeBytes > 0
      ? Math.min(1024, Math.ceil(part.sizeBytes / 1024))
      : 0;
  return (
    FILE_PART_FRAMING_TOKENS +
    estimateTextTokens(part.name ?? "") +
    estimateTextTokens(part.mediaType ?? "") +
    sizeAllowance
  );
}

function estimatePartTokens(part: StepHistoryPart): number {
  if (part.kind === "text") return estimateTextTokens(part.text ?? "");
  if (part.kind === "tool") return estimateToolPartTokens(part);
  if (part.kind === "file") return estimateFilePartTokens(part);
  if (!NON_PORTABLE_PART_KINDS.has(part.kind) && typeof part.text === "string") {
    return estimateTextTokens(part.text);
  }
  return 0;
}

export function estimateMessageTokens(message: StepHistoryMessage): number {
  let total = MESSAGE_FRAMING_TOKENS;
  for (const part of message.parts) {
    total += estimatePartTokens(part);
  }
  return total;
}

export function estimateLocalToolsTokens(
  localTools: readonly StepLocalToolCandidate[],
): number {
  if (localTools.length === 0) return 0;
  let total = 0;
  for (const tool of localTools) {
    total +=
      TOOL_SCHEMA_FRAMING_TOKENS +
      estimateJsonTokens({
        name: tool.name,
        ...(tool.description !== undefined ? { description: tool.description } : {}),
        ...(tool.parameters !== undefined ? { parameters: tool.parameters } : {}),
      });
  }
  return total;
}

export function computeSafetyMargin(contextWindow: number, override?: number): number {
  if (override !== undefined) {
    return Math.max(0, Math.floor(override));
  }
  const proportional = Math.ceil(contextWindow * SAFETY_MARGIN_RATIO);
  return Math.min(
    MAX_SAFETY_MARGIN_TOKENS,
    Math.max(MIN_SAFETY_MARGIN_TOKENS, proportional),
  );
}

export function computeAvailableInputTokens(
  contextWindow: number | null,
  maxOutputTokens: number | null,
  safetyMarginTokens?: number,
): number | null {
  if (contextWindow === null) return null;
  if (!Number.isFinite(contextWindow) || contextWindow <= 0) return 0;
  const reservedOutput =
    maxOutputTokens !== null && Number.isFinite(maxOutputTokens) && maxOutputTokens > 0
      ? Math.ceil(maxOutputTokens)
      : 0;
  const margin = computeSafetyMargin(contextWindow, safetyMarginTokens);
  return Math.max(0, Math.floor(contextWindow) - reservedOutput - margin);
}

function extractToolCallIds(message: StepHistoryMessage): string[] {
  const ids: string[] = [];
  for (const part of message.parts) {
    if (
      part.kind === "tool" &&
      typeof part.callId === "string" &&
      part.callId.length > 0
    ) {
      ids.push(part.callId);
    }
  }
  return ids;
}

function expandAssistantToolGroup<TMessage extends StepHistoryMessage>(
  messages: readonly TMessage[],
  start: number,
): number {
  let end = start;
  const pendingCallIds = new Set(extractToolCallIds(messages[start]!));
  let expanded = true;
  while (expanded) {
    expanded = false;
    if (pendingCallIds.size > 0) {
      for (let j = end + 1; j < messages.length; j += 1) {
        const candidate = messages[j]!;
        if (
          candidate.role === "tool" &&
          extractToolCallIds(candidate).some(id => pendingCallIds.has(id))
        ) {
          for (let k = end + 1; k <= j; k += 1) {
            if (messages[k]!.role === "assistant") {
              for (const id of extractToolCallIds(messages[k]!)) {
                pendingCallIds.add(id);
              }
            }
          }
          end = j;
          expanded = true;
        }
      }
    }
    while (end + 1 < messages.length && messages[end + 1]!.role === "tool") {
      end += 1;
      expanded = true;
    }
  }
  return end;
}

/**
 * Partitions optional history into atomic trim groups so trimming from the oldest end
 * never splits an assistant tool-call message from its paired tool result message(s).
 */
export function groupHistoryForTrimming<TMessage extends StepHistoryMessage>(
  messages: readonly TMessage[],
): readonly (readonly TMessage[])[] {
  const groups: TMessage[][] = [];
  let i = 0;
  while (i < messages.length) {
    const end =
      messages[i]!.role === "assistant" ? expandAssistantToolGroup(messages, i) : i;
    groups.push(messages.slice(i, end + 1));
    i = end + 1;
  }
  return groups;
}

function partitionHistoryMessages<TMessage extends StepHistoryMessage>(
  historyMessages: readonly TMessage[],
): {
  optionalHistory: readonly TMessage[];
  requiredCurrentTurn: readonly TMessage[];
} {
  for (let i = historyMessages.length - 1; i >= 0; i -= 1) {
    if (historyMessages[i]!.role === "user") {
      return {
        optionalHistory: historyMessages.slice(0, i),
        requiredCurrentTurn: historyMessages.slice(i),
      };
    }
  }
  return {
    optionalHistory: historyMessages,
    requiredCurrentTurn: [],
  };
}

function trimOptionalPromptBlocks(
  blocks: readonly PromptBlock[],
  totalTokens: number,
  availableTokens: number,
): {
  keptBlocks: PromptBlock[];
  remainingTokens: number;
  omitted: PromptOmittedBlock[];
} {
  const droppable = blocks
    .map((block, index) => ({ block, index }))
    .filter(entry => !entry.block.required)
    .sort((a, b) => a.block.priority - b.block.priority || b.index - a.index);

  const droppedIds = new Set<string>();
  const omitted: PromptOmittedBlock[] = [];
  let remainingTokens = totalTokens;

  for (const entry of droppable) {
    if (remainingTokens <= availableTokens) break;
    droppedIds.add(entry.block.blockId);
    remainingTokens -= entry.block.estimatedTokens;
    omitted.push({ blockId: entry.block.blockId, reason: "budget-trimmed" });
  }

  const keptBlocks =
    droppedIds.size > 0
      ? blocks.filter(block => !droppedIds.has(block.blockId))
      : [...blocks];

  return { keptBlocks, remainingTokens, omitted };
}

function toSnapshotBlock(block: PromptBlock): PromptSnapshotBlock {
  return {
    blockId: block.blockId,
    sourceRef: block.sourceRef,
    revisionId: block.revisionId,
    kind: block.kind,
    segment: block.segment,
    required: block.required,
    estimatedTokens: block.estimatedTokens,
  };
}

function shortRevisionDigest(value: unknown): string {
  return hashPromptText(JSON.stringify(value) ?? "").slice(0, 12);
}

function buildRuntimeSnapshotBlocks<TMessage extends StepHistoryMessage>(params: {
  promptBlocks: readonly PromptBlock[];
  localTools: readonly StepLocalToolCandidate[];
  localToolsTokens: number;
  keptOptionalHistory: readonly TMessage[];
  optionalHistoryTokens: number;
  requiredCurrentTurn: readonly TMessage[];
  currentTurnTokens: number;
  priorContinuation: StoredContinuationState | null;
  continuationTokens: number;
  pairedToolResults: readonly PairedLocalToolResult[];
  pairedToolResultsTokens: number;
}): PromptSnapshotBlock[] {
  const snapshotBlocks: PromptSnapshotBlock[] = params.promptBlocks.map(toSnapshotBlock);
  if (params.localTools.length > 0) {
    snapshotBlocks.push({
      blockId: "local-tool-schemas",
      sourceRef: "runtime:local-tools",
      revisionId: shortRevisionDigest(params.localTools),
      kind: "tool-schemas",
      segment: "stable",
      required: true,
      estimatedTokens: params.localToolsTokens,
    });
  }
  if (params.keptOptionalHistory.length > 0) {
    snapshotBlocks.push({
      blockId: "conversation-history",
      sourceRef: "runtime:history",
      revisionId: String(params.keptOptionalHistory.length),
      kind: "history",
      segment: "conversation",
      required: false,
      estimatedTokens: params.optionalHistoryTokens,
    });
  }
  if (params.requiredCurrentTurn.length > 0) {
    snapshotBlocks.push({
      blockId: "current-user-turn",
      sourceRef: "runtime:current-turn",
      revisionId:
        params.requiredCurrentTurn.at(-1)?.messageId ??
        String(params.requiredCurrentTurn.length),
      kind: "current-input",
      segment: "conversation",
      required: true,
      estimatedTokens: params.currentTurnTokens,
    });
  }
  if (params.priorContinuation && params.priorContinuation.nativeItems.length > 0) {
    snapshotBlocks.push({
      blockId: "prior-continuation",
      sourceRef: "runtime:prior-continuation",
      revisionId: shortRevisionDigest(params.priorContinuation.nativeItems),
      kind: "continuation",
      segment: "conversation",
      required: true,
      estimatedTokens: params.continuationTokens,
    });
  }
  if (params.pairedToolResults.length > 0) {
    snapshotBlocks.push({
      blockId: "paired-tool-results",
      sourceRef: "runtime:paired-tool-results",
      revisionId: shortRevisionDigest(params.pairedToolResults),
      kind: "tool-results",
      segment: "conversation",
      required: true,
      estimatedTokens: params.pairedToolResultsTokens,
    });
  }
  return snapshotBlocks;
}

/**
 * Evaluates context-window budget against prompt blocks, tool schemas, history,
 * active continuation state, and paired tool results:
 * 1. Trims oldest optional history groups first (keeping tool call/result pairs intact)
 *    so the stable system prefix remains untouched whenever history trimming suffices.
 * 2. If still over budget after all optional history is trimmed, trims lowest-priority
 *    optional prompt blocks (never dropping required host-policy/mode-guidance/environment).
 * 3. If required blocks alone still exceed available tokens, returns `context-insufficient`.
 */
export function applyContextWindowBudget<TMessage extends StepHistoryMessage>(
  input: ContextBudgetInput<TMessage>,
): ContextBudgetResult<TMessage> {
  const windowResolution = resolveEffectiveContextWindow({
    configuredWindowTokens: input.contextWindow,
    referenceWindowTokens: input.referenceContextWindow ?? null,
    maxOutputTokens: input.maxOutputTokens,
    observedInputTokens: input.observedInputTokens ?? null,
  });
  const availableTokens = computeAvailableInputTokens(
    windowResolution.compactionWindowTokens,
    input.maxOutputTokens,
    input.safetyMarginTokens,
  );
  const { optionalHistory, requiredCurrentTurn } = partitionHistoryMessages(
    input.historyMessages,
  );
  const historyGroups = groupHistoryForTrimming(optionalHistory);
  const groupTokenCosts = historyGroups.map(group =>
    group.reduce((sum, message) => sum + estimateMessageTokens(message), 0),
  );

  let optionalHistoryTokens = groupTokenCosts.reduce((sum, cost) => sum + cost, 0);
  const currentTurnTokens = requiredCurrentTurn.reduce(
    (sum, message) => sum + estimateMessageTokens(message),
    0,
  );
  const localToolsTokens = estimateLocalToolsTokens(input.localTools);
  const priorContinuation = input.priorContinuation ?? null;
  const continuationTokens =
    priorContinuation && priorContinuation.nativeItems.length > 0
      ? estimateJsonTokens(priorContinuation.nativeItems)
      : 0;
  const pairedToolResults = input.pairedToolResults ?? [];
  const pairedToolResultsTokens =
    pairedToolResults.length > 0 ? estimateJsonTokens(pairedToolResults) : 0;

  let keptPromptBlocks = [...input.composition.blocks];
  const promptTokens = keptPromptBlocks.reduce(
    (sum, block) => sum + block.estimatedTokens,
    0,
  );
  let totalTokens =
    promptTokens +
    localToolsTokens +
    optionalHistoryTokens +
    currentTurnTokens +
    continuationTokens +
    pairedToolResultsTokens;

  let startGroupIndex = 0;
  let trimmedHistoryCount = 0;
  let budgetOmitted: PromptOmittedBlock[] = [];

  if (availableTokens !== null) {
    while (totalTokens > availableTokens && startGroupIndex < historyGroups.length) {
      const droppedCost = groupTokenCosts[startGroupIndex]!;
      optionalHistoryTokens -= droppedCost;
      totalTokens -= droppedCost;
      trimmedHistoryCount += historyGroups[startGroupIndex]!.length;
      startGroupIndex += 1;
    }

    if (totalTokens > availableTokens) {
      const trimmedPrompt = trimOptionalPromptBlocks(
        keptPromptBlocks,
        totalTokens,
        availableTokens,
      );
      keptPromptBlocks = trimmedPrompt.keptBlocks;
      totalTokens = trimmedPrompt.remainingTokens;
      budgetOmitted = trimmedPrompt.omitted;
    }

    if (totalTokens > availableTokens) {
      return {
        ok: false,
        code: "context-insufficient",
        estimatedTokens: totalTokens,
        availableTokens,
        reason: `Required prompt and active turn blocks (${totalTokens} estimated tokens) exceed available context window budget (${availableTokens} tokens)`,
      };
    }
  }

  const keptOptionalHistory = historyGroups.slice(startGroupIndex).flat();
  const keptHistoryMessages = [...keptOptionalHistory, ...requiredCurrentTurn];
  const snapshotBlocks = buildRuntimeSnapshotBlocks({
    promptBlocks: keptPromptBlocks,
    localTools: input.localTools,
    localToolsTokens,
    keptOptionalHistory,
    optionalHistoryTokens,
    requiredCurrentTurn,
    currentTurnTokens,
    priorContinuation,
    continuationTokens,
    pairedToolResults,
    pairedToolResultsTokens,
  });

  const compositionOmitted: PromptOmittedBlock[] = [
    ...input.composition.omitted,
    ...budgetOmitted,
  ];
  const snapshotOmitted: PromptOmittedBlock[] = [...compositionOmitted];
  if (optionalHistory.length > 0 && keptOptionalHistory.length === 0) {
    snapshotOmitted.push({ blockId: "conversation-history", reason: "budget-trimmed" });
  }

  return {
    ok: true,
    composition: {
      recipeId: input.composition.recipeId,
      revision: input.composition.revision,
      blocks: keptPromptBlocks,
      omitted: compositionOmitted,
    },
    historyMessages: keptHistoryMessages,
    trimmedHistoryCount,
    snapshotBlocks,
    omitted: snapshotOmitted,
    estimatedTotalTokens: totalTokens,
    availableTokens,
    windowResolution,
  };
}
