import { createHash, randomUUID } from "node:crypto";
import type { PromptBundleRevision } from "./loader.js";

export type PromptUnitKind = PromptBundleRevision["units"][number]["kind"];
export type PromptUnitSegment = PromptBundleRevision["units"][number]["segment"];

export type PromptSnapshotBlockKind =
  | PromptUnitKind
  | "tool-schemas"
  | "history"
  | "current-input"
  | "continuation"
  | "tool-results";

export type PromptSnapshotSegment = PromptUnitSegment | "conversation";

export type PromptOmissionReason =
  | "condition"
  | "missing-local-tool"
  | "empty"
  | "budget-trimmed";

export interface PromptOmittedBlock {
  readonly blockId: string;
  readonly reason: PromptOmissionReason;
}

export interface PromptSnapshotBlock {
  readonly blockId: string;
  readonly sourceRef: string;
  readonly revisionId: string;
  readonly kind: PromptSnapshotBlockKind;
  readonly segment: PromptSnapshotSegment;
  readonly required: boolean;
  readonly estimatedTokens: number;
}

export interface PromptSnapshot {
  readonly snapshotId: string;
  readonly recipeId: string;
  readonly bundleRevision: string;
  readonly blocks: readonly PromptSnapshotBlock[];
  readonly omitted: readonly PromptOmittedBlock[];
  readonly trimmedHistoryCount: number;
  readonly stablePrefixHash: string;
  readonly systemPromptHash: string;
  readonly estimatedTotalTokens: number;
  readonly availableTokens: number | null;
}

export interface BuildPromptSnapshotInput {
  readonly snapshotId?: string;
  readonly recipeId: string;
  readonly bundleRevision: string;
  readonly blocks: readonly PromptSnapshotBlock[];
  readonly omitted: readonly PromptOmittedBlock[];
  readonly trimmedHistoryCount: number;
  readonly stablePrefix: string;
  readonly systemPrompt: string;
  readonly estimatedTotalTokens: number;
  readonly availableTokens: number | null;
}

export function hashPromptText(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function buildPromptSnapshot(input: BuildPromptSnapshotInput): PromptSnapshot {
  const blocks = Object.freeze(input.blocks.map(block => Object.freeze({ ...block })));
  const omitted = Object.freeze(input.omitted.map(entry => Object.freeze({ ...entry })));
  return Object.freeze({
    snapshotId: input.snapshotId ?? randomUUID(),
    recipeId: input.recipeId,
    bundleRevision: input.bundleRevision,
    blocks,
    omitted,
    trimmedHistoryCount: input.trimmedHistoryCount,
    stablePrefixHash: hashPromptText(input.stablePrefix),
    systemPromptHash: hashPromptText(input.systemPrompt),
    estimatedTotalTokens: input.estimatedTotalTokens,
    availableTokens: input.availableTokens,
  });
}
