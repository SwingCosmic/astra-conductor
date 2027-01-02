import type { JsonValue, NormalizedUsage } from "@astra-conductor/contract/graph-agent";
import type { ChatDecodeSummary } from "@astra-conductor/core/internal";
import {
  serializeBindingFingerprint,
  toPublicSegment,
  type ICommitQueue,
  type IConversationObjectStore,
  type IConversationStore,
  type IRunStreamHub,
  type ObjectCaptureState,
  type PersistedMessageSegment,
  type PersistedToolMessageSegment,
  type PreparedNativeDispatchEvent,
} from "../ports.js";
import type { CompletedSegmentBoundary } from "./segment-reducers.js";
import { buildStepFingerprint, type StepRuntimeContext } from "./step-metrics.js";
import { aggregateNormalizedUsage } from "./usage-aggregation.js";

export interface StepPersistenceDeps {
  store: IConversationStore;
  objectStore: IConversationObjectStore;
  commitQueue: ICommitQueue;
  streamHub: IRunStreamHub;
  now: () => number;
}

export function applyResolvedDetailObjectIds(
  segments: readonly PersistedMessageSegment[],
  resolved: ReadonlyMap<string, string>,
): PersistedMessageSegment[] {
  if (resolved.size === 0) return segments.map(seg => ({ ...seg }));
  return segments.map(seg => {
    if (seg.kind !== "tool") return { ...seg };
    const detailObjectId = resolved.get(seg.id) ?? seg.detailObjectId;
    return detailObjectId
      ? ({ ...seg, detailObjectId } as PersistedToolMessageSegment)
      : { ...seg };
  });
}

export function ensureCallBaseline(
  deps: StepPersistenceDeps,
  ctx: StepRuntimeContext,
  promptSnapshotHash?: string,
  captureState?: ObjectCaptureState,
): void {
  if (ctx.baselineCreated) return;
  ctx.baselineCreated = true;
  const state = captureState ?? (ctx.requestWriteFailed ? "write-failed" : "pending");
  deps.store.createCallBaseline({
    callId: ctx.callId,
    conversationId: ctx.input.conversationId,
    workspaceId: ctx.input.workspaceId,
    messageId: ctx.input.messageId,
    turnId: ctx.input.turnId,
    stepId: ctx.input.stepId,
    attemptIndex: ctx.input.attemptIndex,
    providerId: ctx.input.selection.providerId,
    offeringId: ctx.offeringId,
    accountId: ctx.input.selection.accountId,
    modelId: ctx.input.selection.modelId,
    upstreamModelId: ctx.upstreamModelId,
    protocol: ctx.protocol,
    bindingRevision: ctx.bindingRevision,
    ...(promptSnapshotHash ? { promptSnapshotHash } : {}),
    requestMeta: ctx.requestMeta,
    ...(ctx.requestObjectId ? { requestObjectId: ctx.requestObjectId } : {}),
    continuationBindingFingerprint: serializeBindingFingerprint(
      buildStepFingerprint(ctx),
    ),
    objectCaptureState: state,
    startedAt: ctx.startedAtIso,
  });
}

export async function archivePreparedRequest(
  deps: StepPersistenceDeps,
  ctx: StepRuntimeContext,
  dispatch: PreparedNativeDispatchEvent,
): Promise<void> {
  ctx.upstreamModelId = dispatch.upstreamModelId;
  ctx.bindingRevision = dispatch.bindingRevision;
  if (dispatch.offeringId) ctx.offeringId = dispatch.offeringId;

  try {
    const meta = await deps.objectStore.writeJsonObject({
      conversationId: ctx.input.conversationId,
      objectType: "native-request",
      value: dispatch.credentialFreeBody,
    });
    ctx.requestObjectId = meta.objectId;
    ctx.requestArchived = true;
  } catch {
    ctx.requestWriteFailed = true;
  }

  ensureCallBaseline(
    deps,
    ctx,
    dispatch.promptSnapshotHash,
    ctx.requestWriteFailed ? "write-failed" : "pending",
  );
  ctx.stepAbortController.signal.throwIfAborted();
}

export function scheduleSegmentBoundaryCommit(
  deps: StepPersistenceDeps,
  ctx: StepRuntimeContext,
  boundary: CompletedSegmentBoundary,
): void {
  const segmentsSnapshot = ctx.accumulator.getPersistedSegments();
  const displayMetaSnapshot = ctx.accumulator.buildDisplayMeta(
    ctx.input.displayMetaBase,
    false,
  );
  const usageSnapshot = aggregateNormalizedUsage(ctx.priorUsageSummary, ctx.latestUsage);
  const toolDetail = boundary.toolDetail;
  const segmentId = boundary.segment.id;
  const toolKey = toolDetail ? toolDetail.callId || segmentId : null;
  const toolDetailDigest = toolDetail ? JSON.stringify(toolDetail) : null;
  const shouldWriteToolDetail =
    toolDetail !== undefined &&
    toolKey !== null &&
    toolDetailDigest !== null &&
    ctx.writtenToolDetailDigests.get(toolKey) !== toolDetailDigest;
  if (shouldWriteToolDetail && toolKey && toolDetailDigest !== null) {
    ctx.writtenToolDetailDigests.set(toolKey, toolDetailDigest);
  }

  const enqueued = deps.commitQueue.enqueue(
    ctx.scopeKey,
    async () => {
      let detailObjectId: string | undefined;
      if (shouldWriteToolDetail && toolDetail) {
        try {
          const meta = await deps.objectStore.writeJsonObject({
            conversationId: ctx.input.conversationId,
            objectType: "tool-call-detail",
            value: toolDetail as unknown as JsonValue,
          });
          detailObjectId = meta.objectId;
        } catch {
          ctx.auxiliaryWriteFailed = true;
        }
      }
      return {
        segmentsSnapshot,
        displayMetaSnapshot,
        usageSnapshot,
        committedSegment: boundary.segment,
        detailObjectId,
      };
    },
    prepared => {
      if (prepared.detailObjectId) {
        ctx.resolvedDetailObjectIds.set(segmentId, prepared.detailObjectId);
        ctx.toolDetailObjectIds.push(prepared.detailObjectId);
        ctx.accumulator.attachToolDetailObjectId(segmentId, prepared.detailObjectId);
      }
      // Refresh tool segments from the live accumulator so a slower earlier CommitQueue write
      // never regresses newer sources/summaryText/name added after the initial snapshot.
      const refreshedSnapshot = prepared.segmentsSnapshot.map(seg => {
        if (seg.kind !== "tool") return seg;
        const latest = ctx.accumulator.getPersistedSegment(seg.id);
        return latest && latest.kind === "tool" ? latest : seg;
      });
      const mergedSegments = applyResolvedDetailObjectIds(
        refreshedSnapshot,
        ctx.resolvedDetailObjectIds,
      );
      let latestCommittedSegment = prepared.committedSegment;
      if (latestCommittedSegment.kind === "tool") {
        const latest = ctx.accumulator.getPersistedSegment(latestCommittedSegment.id);
        if (latest && latest.kind === "tool") latestCommittedSegment = latest;
      }
      try {
        const committed = deps.store.commitSegmentSnapshot({
          conversationId: ctx.input.conversationId,
          messageId: ctx.input.messageId,
          expectedRevision: ctx.currentRevision,
          parts: mergedSegments,
          status: "streaming",
          displayMeta: prepared.displayMetaSnapshot,
          usageSummary: prepared.usageSnapshot,
          nowIso: new Date(deps.now()).toISOString(),
        });
        ctx.currentRevision = committed.revision;
        deps.streamHub.publish(ctx.input.conversationId, {
          type: "segment-committed",
          conversationId: ctx.input.conversationId,
          messageId: ctx.input.messageId,
          runId: ctx.runId,
          segment: toPublicSegment(latestCommittedSegment),
          ...(prepared.displayMetaSnapshot
            ? { displayMeta: prepared.displayMetaSnapshot }
            : {}),
          messageRevision: ctx.currentRevision,
        });
      } catch {
        // Stale revision or finalized message: rollback & skip publishing stale event.
      }
    },
  );
  ctx.pendingCommitPromises.push(enqueued.done.catch(() => undefined));
}

export async function persistSummaryToolDetails(
  deps: StepPersistenceDeps,
  ctx: StepRuntimeContext,
  summary: ChatDecodeSummary,
): Promise<void> {
  for (const [toolKeyOrCallId, detail] of summary.toolDetails) {
    const scopedSegId = `${ctx.keyPrefix}${toolKeyOrCallId}`;
    const dedupeKey = detail.callId || scopedSegId;
    const digest = JSON.stringify(detail);
    if (ctx.writtenToolDetailDigests.get(dedupeKey) === digest) continue;
    ctx.writtenToolDetailDigests.set(dedupeKey, digest);
    try {
      const meta = await deps.objectStore.writeJsonObject({
        conversationId: ctx.input.conversationId,
        objectType: "tool-call-detail",
        value: detail as unknown as JsonValue,
      });
      const attachedSegId = ctx.accumulator.attachToolDetailObjectId(
        scopedSegId,
        meta.objectId,
        detail.callId,
      );
      ctx.resolvedDetailObjectIds.set(attachedSegId ?? scopedSegId, meta.objectId);
      ctx.toolDetailObjectIds.push(meta.objectId);
    } catch {
      ctx.auxiliaryWriteFailed = true;
    }
  }
}

export function enqueueCallEndCommit(
  deps: StepPersistenceDeps,
  ctx: StepRuntimeContext,
  callEndBoundaries: readonly CompletedSegmentBoundary[],
  finalUsage: NormalizedUsage,
): void {
  if (callEndBoundaries.length > 0) {
    for (const boundary of callEndBoundaries) {
      scheduleSegmentBoundaryCommit(deps, ctx, boundary);
    }
    return;
  }
  if (ctx.accumulator.getPersistedSegments().length === 0) return;

  const snapshotSegments = ctx.accumulator.getPersistedSegments();
  const snapshotDisplayMeta = ctx.accumulator.buildDisplayMeta(
    ctx.input.displayMetaBase,
    false,
  );
  const snapshotUsage = aggregateNormalizedUsage(ctx.priorUsageSummary, finalUsage);
  const finalCommit = deps.commitQueue.enqueue(
    ctx.scopeKey,
    async () => ({ snapshotSegments, snapshotDisplayMeta, snapshotUsage }),
    prepared => {
      const mergedSegments = applyResolvedDetailObjectIds(
        prepared.snapshotSegments,
        ctx.resolvedDetailObjectIds,
      );
      try {
        const committed = deps.store.commitSegmentSnapshot({
          conversationId: ctx.input.conversationId,
          messageId: ctx.input.messageId,
          expectedRevision: ctx.currentRevision,
          parts: mergedSegments,
          status: "streaming",
          displayMeta: prepared.snapshotDisplayMeta,
          usageSummary: prepared.snapshotUsage,
          nowIso: new Date(deps.now()).toISOString(),
        });
        ctx.currentRevision = committed.revision;
      } catch {
        // Stale revision or finalized message.
      }
    },
  );
  ctx.pendingCommitPromises.push(finalCommit.done.catch(() => undefined));
}

export async function writeContinuationObject(
  deps: StepPersistenceDeps,
  ctx: StepRuntimeContext,
  summary: ChatDecodeSummary,
): Promise<string | null> {
  if (!summary.continuationState) return null;
  try {
    const meta = await deps.objectStore.writeJsonObject({
      conversationId: ctx.input.conversationId,
      objectType: "continuation-state",
      value: summary.continuationState as unknown as JsonValue,
    });
    return meta.objectId;
  } catch {
    ctx.auxiliaryWriteFailed = true;
    return null;
  }
}
