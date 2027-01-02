import { randomUUID } from "node:crypto";
import type {
  ActiveLoopProfileId,
  LoopCheckpoint,
  LoopPosition,
  LoopStopReason,
} from "./types.js";

export interface ILoopCheckpointSink {
  record(checkpoint: LoopCheckpoint): void;
}

export interface CreateLoopCheckpointInput {
  readonly checkpointId?: string;
  readonly position: LoopPosition;
  readonly profileId: ActiveLoopProfileId;
  readonly maxStepsPerTurn: number;
  readonly consumedInputIds: readonly string[];
  readonly pendingToolCallIds: readonly string[];
  readonly lastPromptSnapshotId?: string;
  readonly lastPromptSnapshotHash?: string;
  readonly stopReason?: LoopStopReason;
  readonly createdAt: string;
}

function cloneCheckpoint(checkpoint: LoopCheckpoint): LoopCheckpoint {
  return {
    checkpointId: checkpoint.checkpointId,
    position: { ...checkpoint.position },
    profileId: checkpoint.profileId,
    maxStepsPerTurn: checkpoint.maxStepsPerTurn,
    consumedInputIds: [...checkpoint.consumedInputIds],
    pendingToolCallIds: [...checkpoint.pendingToolCallIds],
    ...(checkpoint.lastPromptSnapshotId !== undefined
      ? { lastPromptSnapshotId: checkpoint.lastPromptSnapshotId }
      : {}),
    ...(checkpoint.lastPromptSnapshotHash !== undefined
      ? { lastPromptSnapshotHash: checkpoint.lastPromptSnapshotHash }
      : {}),
    ...(checkpoint.stopReason !== undefined ? { stopReason: checkpoint.stopReason } : {}),
    createdAt: checkpoint.createdAt,
  };
}

export function createLoopCheckpoint(input: CreateLoopCheckpointInput): LoopCheckpoint {
  return cloneCheckpoint({
    checkpointId: input.checkpointId ?? randomUUID(),
    position: input.position,
    profileId: input.profileId,
    maxStepsPerTurn: input.maxStepsPerTurn,
    consumedInputIds: input.consumedInputIds,
    pendingToolCallIds: input.pendingToolCallIds,
    ...(input.lastPromptSnapshotId !== undefined
      ? { lastPromptSnapshotId: input.lastPromptSnapshotId }
      : {}),
    ...(input.lastPromptSnapshotHash !== undefined
      ? { lastPromptSnapshotHash: input.lastPromptSnapshotHash }
      : {}),
    ...(input.stopReason !== undefined ? { stopReason: input.stopReason } : {}),
    createdAt: input.createdAt,
  });
}

/**
 * Batch 1 in-memory `ILoopCheckpointSink` recording structured step and tool-batch checkpoints.
 */
export class InMemoryLoopCheckpointSink implements ILoopCheckpointSink {
  private readonly checkpoints: LoopCheckpoint[] = [];

  record(checkpoint: LoopCheckpoint): void {
    this.checkpoints.push(cloneCheckpoint(checkpoint));
  }

  list(): readonly LoopCheckpoint[] {
    return this.checkpoints.map(cloneCheckpoint);
  }

  listByTurn(turnId: string): readonly LoopCheckpoint[] {
    return this.checkpoints
      .filter(cp => cp.position.turnId === turnId)
      .map(cloneCheckpoint);
  }

  listByConversation(conversationId: string): readonly LoopCheckpoint[] {
    return this.checkpoints
      .filter(cp => cp.position.conversationId === conversationId)
      .map(cloneCheckpoint);
  }

  getLatest(turnId: string): LoopCheckpoint | null {
    for (let i = this.checkpoints.length - 1; i >= 0; i--) {
      const cp = this.checkpoints[i]!;
      if (cp.position.turnId === turnId) {
        return cloneCheckpoint(cp);
      }
    }
    return null;
  }

  clear(): void {
    this.checkpoints.length = 0;
  }
}
