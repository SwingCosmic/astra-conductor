import {
  modelEndpointDescriptor,
  type ChatEnvironmentSnapshot,
  type NativeChatProtocol,
  type UnifiedChatMessage,
} from "@astra-conductor/contract/graph-agent";
import type {
  PairedLocalToolResult,
  RequestMetaContextBudget,
  RequestMetaContextBudgetComposition,
  StoredContinuationState,
} from "@astra-conductor/core/internal";
import {
  applyContextWindowBudget,
  type ContextInsufficientResult,
  type StepHistoryMessage,
  type StepHistoryPart,
  type StepLocalToolCandidate,
} from "../prompts/budget.js";
import {
  PromptCompiler,
  PromptComposer,
  type PromptBlock,
  type PromptComposition,
} from "../prompts/composer.js";
import type { PromptBundleRevision } from "../prompts/loader.js";
import {
  buildPromptSnapshot,
  type PromptOmissionReason,
  type PromptOmittedBlock,
  type PromptSnapshot,
  type PromptSnapshotBlock,
  type PromptSnapshotBlockKind,
  type PromptSnapshotSegment,
} from "../prompts/snapshot.js";
import type {
  EffectiveServerTool,
  LocalToolCandidate,
} from "../models/server-tool-filter.js";

export type {
  ContextInsufficientResult,
  PromptBlock,
  PromptComposition,
  PromptOmissionReason,
  PromptOmittedBlock,
  PromptSnapshot,
  PromptSnapshotBlock,
  PromptSnapshotBlockKind,
  PromptSnapshotSegment,
  StepHistoryMessage,
  StepHistoryPart,
  StepLocalToolCandidate,
};

const CORE_FILE_TOOL_NAMES = new Set([
  "files_list",
  "files_read",
  "files_write",
  "files_edit",
]);

export interface ComposeChatContextInput {
  providerId: string;
  offeringId: string;
  modelId: string;
  protocol: NativeChatProtocol;
  contextWindow: number | null;
  maxOutputTokens: number | null;
  hostRuntime?: "desktop" | "web";
  now?: Date;
  serverTools: readonly EffectiveServerTool[];
  localTools: readonly LocalToolCandidate[];
  tempDirectoryAlias?: string;
}

export interface ComposeStepChatContextInput<
  TMessage extends StepHistoryMessage = UnifiedChatMessage,
> extends Omit<ComposeChatContextInput, "localTools"> {
  localTools: readonly StepLocalToolCandidate[];
  referenceContextWindow?: number | null;
  observedInputTokens?: number | null;
  isSingleTurnSlice?: boolean;
  historyMessages?: readonly TMessage[];
  priorContinuation?: StoredContinuationState | null;
  pairedToolResults?: readonly PairedLocalToolResult[];
  safetyMarginTokens?: number;
  snapshotId?: string;
}

export interface ComposeStepChatContextSuccess<
  TMessage extends StepHistoryMessage = UnifiedChatMessage,
> {
  readonly ok: true;
  readonly systemPrompt: string;
  readonly stablePrefix: string;
  readonly composition: PromptComposition;
  readonly environment: ChatEnvironmentSnapshot;
  readonly snapshot: PromptSnapshot;
  readonly historyMessages: readonly TMessage[];
}

export type ComposeStepChatContextInsufficient = ContextInsufficientResult;

export type ComposeStepChatContextResult<
  TMessage extends StepHistoryMessage = UnifiedChatMessage,
> = ComposeStepChatContextSuccess<TMessage> | ComposeStepChatContextInsufficient;

function formatLocalTime(now: Date): { localTime: string; timeZone: string } {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const parts = new Intl.DateTimeFormat("sv-SE", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(now);
  const pick = (type: string) => parts.find(p => p.type === type)?.value ?? "00";
  return {
    localTime: `${pick("year")}-${pick("month")}-${pick("day")} ${pick("hour")}:${pick("minute")}:${pick("second")}`,
    timeZone,
  };
}

function resolveTempDirectoryAlias(
  localTools: ReadonlySet<string>,
  explicit?: string,
): string | undefined {
  if (explicit !== undefined) return explicit || undefined;
  for (const name of CORE_FILE_TOOL_NAMES) {
    if (localTools.has(name)) return "chat-temp";
  }
  return undefined;
}

function buildCompositionInput(
  input: ComposeChatContextInput,
  isSingleTurnSlice: boolean,
) {
  const now = input.now ?? new Date();
  const { localTime, timeZone } = formatLocalTime(now);
  const hostRuntime: "desktop" | "web" =
    input.hostRuntime ?? (process.versions.electron ? "desktop" : "web");

  const environment: ChatEnvironmentSnapshot = {
    localTime,
    timeZone,
    platform: process.platform,
    arch: process.arch,
    hostRuntime,
    mode: "chat",
    securityPolicy: "chat-restricted",
    providerId: input.providerId,
    offeringId: input.offeringId,
    modelId: input.modelId,
    protocol: input.protocol,
    contextWindow: input.contextWindow,
    maxOutputTokens: input.maxOutputTokens,
  };

  const localTools = new Set(input.localTools.map(t => t.name));
  const serverToolNames = [...new Set(input.serverTools.map(t => t.name))];
  const hasServerManagedSearch = serverToolNames.some(name =>
    ["web_search", "googleSearch", "google_search"].includes(name),
  );
  // This controls proactive message splitting only. The upstream may return any number of items.
  const supportsMultiMessage = false;
  const tempDirectoryAlias = resolveTempDirectoryAlias(
    localTools,
    input.tempDirectoryAlias,
  );

  return {
    environment,
    compositionInput: {
      localTools,
      facts: {
        baseMode: environment.mode,
        safetyPolicy: environment.securityPolicy,
        loopProfile: "chat",
        submodes: [] as readonly string[],
        "conversation.supportsMultiMessage": supportsMultiMessage,
        "conversation.isSingleTurnSlice": isSingleTurnSlice,
        "conversation.isGroup": false,
        "capabilities.hasAnyTools": localTools.size + serverToolNames.length > 0,
        "capabilities.hasServerTools": serverToolNames.length > 0,
        "capabilities.hasServerManagedSearch": hasServerManagedSearch,
        "capabilities.hasWebSearch": localTools.has("web_search"),
        "model.providerId": environment.providerId,
        "model.offeringId": environment.offeringId,
        "model.modelId": environment.modelId,
        "model.protocol": environment.protocol,
        "model.contextWindow": environment.contextWindow,
        "model.maxOutputTokens": environment.maxOutputTokens,
      },
      variables: {
        ...environment,
        endpointLabel: modelEndpointDescriptor(environment.protocol).label,
        supportsMultiMessage,
        noLocalTools: !localTools.size,
        serverToolNames,
        hasServerManagedSearch,
        webReader: [...serverToolNames, ...localTools].find(name =>
          ["web_fetch", "web_extract", "web_extractor"].includes(name),
        ),
        ...(tempDirectoryAlias !== undefined ? { tempDirectoryAlias } : {}),
      },
    },
  };
}

function mapBlockKindToCompositionKey(
  kind: PromptSnapshotBlockKind,
): keyof RequestMetaContextBudgetComposition {
  switch (kind) {
    case "history":
    case "current-input":
    case "continuation":
    case "tool-results":
      return "messages";
    case "tool-schemas":
    case "tool-guidance":
      return "system-tools";
    case "host-policy":
    case "mode-guidance":
    case "capability-index":
    case "environment":
      return "system-prompt";
    default: {
      const dynamicKind = String(kind);
      if (dynamicKind === "mcp-tools") return "mcp-tools";
      if (dynamicKind === "skills") return "skills";
      return "other";
    }
  }
}

export function buildContextBudgetSummary(
  snapshot: PromptSnapshot,
  contextWindow: number | null,
  maxOutputTokens: number | null,
): RequestMetaContextBudget {
  const totals: Record<keyof RequestMetaContextBudgetComposition, number> = {
    messages: 0,
    "system-tools": 0,
    "system-prompt": 0,
    "mcp-tools": 0,
    skills: 0,
    other: 0,
  };
  for (const block of snapshot.blocks) {
    if (block.estimatedTokens <= 0) continue;
    const key = mapBlockKindToCompositionKey(block.kind);
    totals[key] += block.estimatedTokens;
  }
  const composition: RequestMetaContextBudgetComposition = {};
  for (const [key, tokens] of Object.entries(totals) as Array<
    [keyof RequestMetaContextBudgetComposition, number]
  >) {
    if (tokens > 0) composition[key] = tokens;
  }
  return {
    windowTokens: contextWindow,
    maxOutputTokens,
    estimatedTotalTokens: snapshot.estimatedTotalTokens,
    trimmedHistoryCount: snapshot.trimmedHistoryCount,
    composition,
  };
}

export function composeChatContext(
  input: ComposeChatContextInput,
  bundle: PromptBundleRevision,
) {
  const { environment, compositionInput } = buildCompositionInput(input, true);
  const composition = new PromptComposer(bundle).compose(compositionInput);
  return { ...new PromptCompiler().compile(composition), environment };
}

export function composeStepChatContext<
  TMessage extends StepHistoryMessage = UnifiedChatMessage,
>(
  input: ComposeStepChatContextInput<TMessage>,
  bundle: PromptBundleRevision,
): ComposeStepChatContextResult<TMessage> {
  const { environment, compositionInput } = buildCompositionInput(
    input,
    input.isSingleTurnSlice ?? false,
  );
  const initialComposition = new PromptComposer(bundle).compose(compositionInput);
  const budget = applyContextWindowBudget({
    composition: initialComposition,
    contextWindow: environment.contextWindow,
    ...(input.referenceContextWindow !== undefined
      ? { referenceContextWindow: input.referenceContextWindow }
      : {}),
    ...(input.observedInputTokens !== undefined
      ? { observedInputTokens: input.observedInputTokens }
      : {}),
    maxOutputTokens: environment.maxOutputTokens,
    ...(input.safetyMarginTokens !== undefined
      ? { safetyMarginTokens: input.safetyMarginTokens }
      : {}),
    historyMessages: input.historyMessages ?? [],
    localTools: input.localTools,
    priorContinuation: input.priorContinuation ?? null,
    pairedToolResults: input.pairedToolResults ?? [],
  });

  if (!budget.ok) {
    return budget;
  }

  const compiled = new PromptCompiler().compile(budget.composition);
  const snapshot = buildPromptSnapshot({
    ...(input.snapshotId !== undefined ? { snapshotId: input.snapshotId } : {}),
    recipeId: compiled.composition.recipeId,
    bundleRevision: bundle.revision,
    blocks: budget.snapshotBlocks,
    omitted: budget.omitted,
    trimmedHistoryCount: budget.trimmedHistoryCount,
    stablePrefix: compiled.stablePrefix,
    systemPrompt: compiled.systemPrompt,
    estimatedTotalTokens: budget.estimatedTotalTokens,
    availableTokens: budget.availableTokens,
  });

  return {
    ok: true,
    systemPrompt: compiled.systemPrompt,
    stablePrefix: compiled.stablePrefix,
    composition: compiled.composition,
    environment,
    snapshot,
    historyMessages: budget.historyMessages,
  };
}
