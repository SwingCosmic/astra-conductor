import type {
  PairedLocalToolResult,
  PendingLocalToolCall,
} from "@astra-conductor/core/internal";
import { randomUUID } from "node:crypto";
import type { LocalToolRegistry } from "./registry.js";
import {
  FileResourceLockManager,
  ResourceLockAbortedError,
  type ResourceLockHandle,
} from "./resource-lock.js";
import {
  createToolError,
  DEFAULT_LOCAL_TOOL_RUNTIME_LIMITS,
  DEFAULT_MAX_CONCURRENT_TOOL_CALLS,
  MAX_OUTPUT_PREVIEW_CHARS,
  type IFileAccessPolicy,
  type LocalToolDefinition,
  type LocalToolError,
  type LocalToolExecutionContext,
  type LocalToolExecutionResult,
  type LocalToolHandlerOutcome,
  type LocalToolRuntimeLimits,
  type ToolCategory,
  type ToolMode,
  type ToolResourceLockRequest,
} from "./types.js";

class SemaphoreAbortedError extends Error {
  constructor() {
    super("Concurrency slot wait cancelled.");
    this.name = "SemaphoreAbortedError";
  }
}

interface SemaphoreWaiter {
  readonly grant: () => void;
  readonly cancel: (error: Error) => void;
  cancelled: boolean;
}

class BoundedSemaphore {
  private active = 0;
  private readonly queue: SemaphoreWaiter[] = [];

  constructor(private readonly maxConcurrency: number) {
    if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1) {
      throw new Error("maxConcurrency must be a positive integer.");
    }
  }

  acquire(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) {
      return Promise.reject(new SemaphoreAbortedError());
    }
    if (this.active < this.maxConcurrency && this.queue.length === 0) {
      this.active += 1;
      return Promise.resolve(this.createReleaser());
    }
    return new Promise<() => void>((resolve, reject) => {
      const waiter: SemaphoreWaiter = {
        cancelled: false,
        grant: () => {
          cleanup();
          resolve(this.createReleaser());
        },
        cancel: error => {
          cleanup();
          reject(error);
        },
      };
      const onAbort = () => {
        if (waiter.cancelled) return;
        waiter.cancelled = true;
        const idx = this.queue.indexOf(waiter);
        if (idx !== -1) this.queue.splice(idx, 1);
        waiter.cancel(new SemaphoreAbortedError());
        this.drain();
      };
      const cleanup = () => {
        signal?.removeEventListener("abort", onAbort);
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      this.queue.push(waiter);
    });
  }

  private createReleaser(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active = Math.max(0, this.active - 1);
      this.drain();
    };
  }

  private drain(): void {
    while (this.active < this.maxConcurrency && this.queue.length > 0) {
      const next = this.queue.shift();
      if (!next || next.cancelled) continue;
      this.active += 1;
      next.grant();
    }
  }
}

export interface LocalToolDispatcherConfig {
  readonly registry: LocalToolRegistry;
  readonly resourceLocks?: FileResourceLockManager;
  /** Default bounded concurrency limit per batch (fixed to 4 in Batch 1). */
  readonly maxConcurrentToolCalls?: number;
  /** Optional per-category concurrency caps for future tool categories. */
  readonly categoryConcurrencyLimits?: Partial<Record<ToolCategory, number>>;
  readonly limits?: Partial<LocalToolRuntimeLimits>;
}

export interface LocalToolDispatchOptions {
  readonly mode: ToolMode;
  readonly conversationId?: string;
  readonly filePolicy: IFileAccessPolicy;
  readonly defaultBaseDir?: string;
  /** Effective allowed local tool names for this step (after server-tool collision filtering). */
  readonly effectiveToolNames?: ReadonlySet<string> | readonly string[];
  /** Optional override for this batch's concurrency cap (defaults to dispatcher config, i.e. 4). */
  readonly maxConcurrentToolCalls?: number;
  readonly limits?: Partial<LocalToolRuntimeLimits>;
  readonly signal?: AbortSignal;
  /** Invoked when a validated call enters active execution. */
  readonly onCallStart?: (
    call: PendingLocalToolCall,
    operationId: string,
  ) => void | Promise<void>;
  /** Invoked immediately as each call settles (in completion order). */
  readonly onCallComplete?: (
    result: LocalToolExecutionResult,
    call: PendingLocalToolCall,
  ) => void | Promise<void>;
}

export interface LocalToolBatchDispatchResult {
  /** Structured results in exact original `PendingLocalToolCall` order. */
  readonly results: readonly LocalToolExecutionResult[];
  /** Model continuation results in exact original `PendingLocalToolCall` order. */
  readonly pairedResults: readonly PairedLocalToolResult[];
  /** True if any call settled with `status: "unknown-effect"`. */
  readonly hasUnknownEffect: boolean;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sanitizeUnknown(
  value: unknown,
  sanitize: ((text: string) => string) | undefined,
): unknown {
  if (!sanitize) return value;
  if (typeof value === "string") return sanitize(value);
  if (Array.isArray(value)) return value.map(item => sanitizeUnknown(item, sanitize));
  if (isPlainRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = sanitizeUnknown(v, sanitize);
    }
    return out;
  }
  return value;
}

function sanitizeError(error: LocalToolError, policy: IFileAccessPolicy): LocalToolError {
  const sanitize = policy.sanitizeText?.bind(policy);
  if (!sanitize) return error;
  return {
    ...error,
    message: sanitize(error.message),
    ...(error.details !== undefined
      ? { details: sanitizeUnknown(error.details, sanitize) as Record<string, unknown> }
      : {}),
  };
}

function formatBoundedPreview(
  preview: string | undefined,
  policy: IFileAccessPolicy,
): string | undefined {
  if (preview === undefined) return undefined;
  const sanitized = policy.sanitizeText ? policy.sanitizeText(preview) : preview;
  if (sanitized.length <= MAX_OUTPUT_PREVIEW_CHARS) return sanitized;
  return `${sanitized.slice(0, MAX_OUTPUT_PREVIEW_CHARS - 3)}...`;
}

function buildExecutionResult(
  operationId: string,
  call: PendingLocalToolCall,
  outcome: LocalToolHandlerOutcome,
  policy: IFileAccessPolicy,
): LocalToolExecutionResult {
  const sanitizedError = outcome.error ? sanitizeError(outcome.error, policy) : undefined;
  const summaryText = policy.sanitizeText
    ? policy.sanitizeText(outcome.summaryText)
    : outcome.summaryText;
  const outputPreview = formatBoundedPreview(outcome.outputPreview, policy);

  const envelope: Record<string, unknown> = {
    operationId,
    status: outcome.status,
    ...(outcome.truncated !== undefined ? { truncated: outcome.truncated } : {}),
    ...(outcome.data !== undefined ? { data: outcome.data } : {}),
    ...(sanitizedError !== undefined ? { error: sanitizedError } : {}),
  };

  return {
    operationId,
    callId: call.callId,
    toolName: call.name,
    status: outcome.status,
    ...(outcome.data !== undefined ? { data: outcome.data } : {}),
    ...(sanitizedError !== undefined ? { error: sanitizedError } : {}),
    ...(outcome.truncated !== undefined ? { truncated: outcome.truncated } : {}),
    summaryText,
    ...(outputPreview !== undefined ? { outputPreview } : {}),
    modelOutput: JSON.stringify(envelope),
  };
}

export function toPairedLocalToolResult(
  result: LocalToolExecutionResult,
): PairedLocalToolResult {
  return {
    callId: result.callId,
    name: result.toolName,
    output: result.modelOutput,
    ...(result.status !== "completed" ? { isError: true } : {}),
  };
}

function parseCallArguments(
  call: PendingLocalToolCall,
):
  | { readonly ok: true; readonly args: Record<string, unknown> }
  | { readonly ok: false; readonly error: LocalToolError } {
  if (call.parsedArguments !== undefined) {
    if (!isPlainRecord(call.parsedArguments)) {
      return {
        ok: false,
        error: createToolError(
          "INVALID_ARGUMENT",
          "Tool call arguments must be a JSON object.",
        ),
      };
    }
    return { ok: true, args: call.parsedArguments as Record<string, unknown> };
  }

  if (typeof call.rawArguments !== "string" || call.rawArguments.trim().length === 0) {
    return {
      ok: false,
      error: createToolError(
        "INVALID_ARGUMENT",
        "Tool call arguments JSON is empty or incomplete.",
      ),
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(call.rawArguments);
  } catch {
    return {
      ok: false,
      error: createToolError(
        "INVALID_ARGUMENT",
        "Tool call arguments could not be parsed as valid JSON.",
      ),
    };
  }

  if (!isPlainRecord(parsed)) {
    return {
      ok: false,
      error: createToolError(
        "INVALID_ARGUMENT",
        "Tool call arguments must decode to a JSON object.",
      ),
    };
  }

  return { ok: true, args: parsed };
}

function normalizeEffectiveSet(
  effectiveToolNames?: ReadonlySet<string> | readonly string[],
): ReadonlySet<string> | undefined {
  if (!effectiveToolNames) return undefined;
  return effectiveToolNames instanceof Set
    ? effectiveToolNames
    : new Set(effectiveToolNames);
}

interface PreparedCallPlan {
  readonly ok: true;
  readonly tool: LocalToolDefinition<unknown>;
  readonly input: unknown;
  readonly ctx: LocalToolExecutionContext;
  readonly lockRequest?: ToolResourceLockRequest;
}

interface RejectedCallPlan {
  readonly ok: false;
  readonly outcome: LocalToolHandlerOutcome;
}

function prepareCallForDispatch(params: {
  readonly call: PendingLocalToolCall;
  readonly operationId: string;
  readonly registry: LocalToolRegistry;
  readonly resourceLocks: FileResourceLockManager;
  readonly effectiveSet: ReadonlySet<string> | undefined;
  readonly limits: LocalToolRuntimeLimits;
  readonly signal: AbortSignal;
  readonly options: LocalToolDispatchOptions;
}): PreparedCallPlan | RejectedCallPlan {
  const {
    call,
    operationId,
    registry,
    resourceLocks,
    effectiveSet,
    limits,
    signal,
    options,
  } = params;

  if (signal.aborted) {
    return {
      ok: false,
      outcome: {
        status: "cancelled",
        error: createToolError("CANCELLED", "Tool call cancelled before dispatch."),
        summaryText: `${call.name} cancelled`,
      },
    };
  }

  const tool = registry.get(call.name);
  if (!tool) {
    return {
      ok: false,
      outcome: {
        status: "failed",
        error: createToolError(
          "UNSUPPORTED_CAPABILITY",
          `Local tool '${call.name}' is not registered.`,
        ),
        summaryText: `Unsupported local tool: ${call.name}`,
      },
    };
  }

  if (effectiveSet && !effectiveSet.has(call.name)) {
    return {
      ok: false,
      outcome: {
        status: "failed",
        error: createToolError(
          "PERMISSION_REQUIRED",
          `Local tool '${call.name}' is not permitted in the active tool list for this step.`,
        ),
        summaryText: `Tool not enabled in this step: ${call.name}`,
      },
    };
  }

  if (!tool.allowedModes.includes(options.mode)) {
    return {
      ok: false,
      outcome: {
        status: "failed",
        error: createToolError(
          "PERMISSION_REQUIRED",
          `Local tool '${call.name}' is not allowed in '${options.mode}' mode.`,
        ),
        summaryText: `Tool not permitted in ${options.mode} mode: ${call.name}`,
      },
    };
  }

  const parsedArgs = parseCallArguments(call);
  if (!parsedArgs.ok) {
    return {
      ok: false,
      outcome: {
        status: "failed",
        error: parsedArgs.error,
        summaryText: `Invalid arguments for ${call.name}`,
      },
    };
  }

  const validated = tool.validateInput(parsedArgs.args);
  if (!validated.ok) {
    return {
      ok: false,
      outcome: {
        status: "failed",
        error: validated.error,
        summaryText: `Invalid arguments for ${call.name}`,
      },
    };
  }

  const ctx: LocalToolExecutionContext = {
    operationId,
    callId: call.callId,
    mode: options.mode,
    ...(options.conversationId !== undefined
      ? { conversationId: options.conversationId }
      : {}),
    filePolicy: options.filePolicy,
    resourceLocks,
    ...(options.defaultBaseDir !== undefined
      ? { defaultBaseDir: options.defaultBaseDir }
      : {}),
    signal,
    limits,
  };

  if (tool.prepareDispatch) {
    const prep = tool.prepareDispatch(validated.value, ctx);
    if (!prep.ok) {
      return {
        ok: false,
        outcome: {
          status: "failed",
          error: prep.error,
          summaryText: `${call.name} rejected: ${prep.error.code}`,
        },
      };
    }
    return {
      ok: true,
      tool,
      input: validated.value,
      ctx,
      ...(prep.lock !== undefined ? { lockRequest: prep.lock } : {}),
    };
  }

  return { ok: true, tool, input: validated.value, ctx };
}

async function executePreparedCallInPool(params: {
  readonly call: PendingLocalToolCall;
  readonly plan: PreparedCallPlan;
  readonly globalSemaphore: BoundedSemaphore;
  readonly categorySemaphores: ReadonlyMap<ToolCategory, BoundedSemaphore>;
  readonly resourceLocks: FileResourceLockManager;
  readonly signal: AbortSignal;
  readonly onCallStart: LocalToolDispatchOptions["onCallStart"];
}): Promise<LocalToolHandlerOutcome> {
  const {
    call,
    plan,
    globalSemaphore,
    categorySemaphores,
    resourceLocks,
    signal,
    onCallStart,
  } = params;

  let releaseGlobal: (() => void) | undefined;
  let releaseCategory: (() => void) | undefined;
  let lockHandle: ResourceLockHandle | undefined;

  try {
    releaseGlobal = await globalSemaphore.acquire(signal);
    const catSem = categorySemaphores.get(plan.tool.category);
    if (catSem) {
      releaseCategory = await catSem.acquire(signal);
    }

    if (signal.aborted) {
      return {
        status: "cancelled",
        error: createToolError("CANCELLED", "Tool call cancelled while queued."),
        summaryText: `${call.name} cancelled`,
      };
    }

    if (plan.lockRequest) {
      lockHandle = await resourceLocks.acquire(
        plan.lockRequest.canonicalPath,
        plan.lockRequest.mode,
        signal,
      );
    }

    if (signal.aborted) {
      return {
        status: "cancelled",
        error: createToolError(
          "CANCELLED",
          "Tool call cancelled before execution started.",
        ),
        summaryText: `${call.name} cancelled`,
      };
    }

    await onCallStart?.(call, plan.ctx.operationId);
    return await plan.tool.execute(plan.input, plan.ctx);
  } catch (error) {
    if (
      error instanceof SemaphoreAbortedError ||
      error instanceof ResourceLockAbortedError
    ) {
      return {
        status: "cancelled",
        error: createToolError("CANCELLED", "Tool call cancelled while waiting to run."),
        summaryText: `${call.name} cancelled`,
      };
    }
    const isWrite = plan.tool.concurrencyMode === "serial-write";
    const message = error instanceof Error ? error.message : String(error);
    return {
      status: isWrite ? "unknown-effect" : "failed",
      error: createToolError(
        "INTERNAL_ERROR",
        `Unexpected error while executing ${call.name}: ${message}`,
        { effect: isWrite ? "possible" : "none" },
      ),
      summaryText: `${call.name} internal error`,
    };
  } finally {
    lockHandle?.release();
    releaseCategory?.();
    releaseGlobal?.();
  }
}

/**
 * Unified local tool dispatcher:
 * - Validates effective tool membership, JSON argument syntax, and schema rules
 * - Runs path-guard and IFileAccessPolicy authorization before execution
 * - Enforces bounded parallel concurrency (default fixed 4) with per-category extensibility
 * - Coordinates per-path read/write locks via FileResourceLockManager
 * - Preserves original PendingLocalToolCall ordering in results and handles cancellation & unknown-effect safely
 */
export class LocalToolDispatcher {
  readonly registry: LocalToolRegistry;
  readonly resourceLocks: FileResourceLockManager;
  readonly defaultMaxConcurrentToolCalls: number;
  private readonly categoryConcurrencyLimits: Partial<Record<ToolCategory, number>>;
  private readonly defaultLimits: LocalToolRuntimeLimits;

  constructor(config: LocalToolDispatcherConfig) {
    this.registry = config.registry;
    this.resourceLocks = config.resourceLocks ?? new FileResourceLockManager();
    const maxConc = config.maxConcurrentToolCalls ?? DEFAULT_MAX_CONCURRENT_TOOL_CALLS;
    if (!Number.isInteger(maxConc) || maxConc < 1) {
      throw new Error("maxConcurrentToolCalls must be a positive integer.");
    }
    this.defaultMaxConcurrentToolCalls = maxConc;
    this.categoryConcurrencyLimits = { ...config.categoryConcurrencyLimits };
    this.defaultLimits = {
      ...DEFAULT_LOCAL_TOOL_RUNTIME_LIMITS,
      ...config.limits,
    };
  }

  async dispatchOne(
    call: PendingLocalToolCall,
    options: LocalToolDispatchOptions,
  ): Promise<LocalToolExecutionResult> {
    const batch = await this.dispatchBatch([call], options);
    return batch.results[0]!;
  }

  async dispatchBatch(
    calls: readonly PendingLocalToolCall[],
    options: LocalToolDispatchOptions,
  ): Promise<LocalToolBatchDispatchResult> {
    if (calls.length === 0) {
      return { results: [], pairedResults: [], hasUnknownEffect: false };
    }

    const maxConcurrent =
      options.maxConcurrentToolCalls ?? this.defaultMaxConcurrentToolCalls;
    const globalSemaphore = new BoundedSemaphore(maxConcurrent);
    const categorySemaphores = new Map<ToolCategory, BoundedSemaphore>();
    for (const [cat, limit] of Object.entries(this.categoryConcurrencyLimits)) {
      if (typeof limit === "number" && Number.isInteger(limit) && limit >= 1) {
        categorySemaphores.set(cat as ToolCategory, new BoundedSemaphore(limit));
      }
    }

    const effectiveSet = normalizeEffectiveSet(options.effectiveToolNames);
    const signal = options.signal ?? new AbortController().signal;
    const limits: LocalToolRuntimeLimits = { ...this.defaultLimits, ...options.limits };
    const results: LocalToolExecutionResult[] = new Array(calls.length);

    await Promise.all(
      calls.map(async (call, index) => {
        const operationId = `op_${randomUUID()}`;
        const plan = prepareCallForDispatch({
          call,
          operationId,
          registry: this.registry,
          resourceLocks: this.resourceLocks,
          effectiveSet,
          limits,
          signal,
          options,
        });

        const outcome = plan.ok
          ? await executePreparedCallInPool({
              call,
              plan,
              globalSemaphore,
              categorySemaphores,
              resourceLocks: this.resourceLocks,
              signal,
              onCallStart: options.onCallStart,
            })
          : plan.outcome;

        const result = buildExecutionResult(
          operationId,
          call,
          outcome,
          options.filePolicy,
        );
        results[index] = result;
        await options.onCallComplete?.(result, call);
      }),
    );

    return {
      results,
      pairedResults: results.map(toPairedLocalToolResult),
      hasUnknownEffect: results.some(r => r.status === "unknown-effect"),
    };
  }
}
