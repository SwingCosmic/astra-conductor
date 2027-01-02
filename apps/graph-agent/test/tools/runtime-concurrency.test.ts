import type { PendingLocalToolCall } from "@astra-conductor/core/internal";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { filterLocalToolsByServerTools } from "../../src/server/models/server-tool-filter.js";
import {
  ChatRestrictedFilePolicy,
  computeFileRevision,
  createCoreFileToolDispatcher,
  createCoreFileToolRegistry,
  DEFAULT_MAX_CONCURRENT_TOOL_CALLS,
  FileResourceLockManager,
  LocalToolDispatcher,
  LocalToolRegistry,
  type LocalToolDefinition,
} from "../../src/server/tools/index.js";

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

describe("LocalToolRegistry, FileResourceLockManager & LocalToolDispatcher concurrency (CFILE-1/2)", () => {
  let tempRoot: string;
  let agentTempDir: string;
  let policy: ChatRestrictedFilePolicy;

  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(tmpdir(), "graph-agent-tools-rt-"));
    agentTempDir = path.join(tempRoot, "chat-temp", "conv-rt");
    mkdirSync(agentTempDir, { recursive: true });
    policy = new ChatRestrictedFilePolicy({ agentTempDir });
  });

  afterEach(() => {
    rmSync(tempRoot, { recursive: true, force: true });
  });

  it("exports LocalToolCandidate[] compatible with filterLocalToolsByServerTools", () => {
    const registry = createCoreFileToolRegistry();
    const candidates = registry.exportCandidates("chat");
    expect(candidates.map(c => c.name)).toEqual([
      "files_list",
      "files_read",
      "files_write",
      "files_edit",
    ]);
    for (const c of candidates) {
      expect(typeof c.description).toBe("string");
      expect(c.parameters).toBeDefined();
    }

    // Verify server-tool collision filtering interoperates cleanly.
    const filtered = filterLocalToolsByServerTools(
      [{ name: "files_read", standardName: "files_read" }],
      candidates,
    );
    expect(filtered.kept.map(c => c.name)).toEqual([
      "files_list",
      "files_write",
      "files_edit",
    ]);
    expect(filtered.excluded.map(e => e.localName)).toEqual(["files_read"]);
  });

  it("enforces bounded concurrency <= 4 when dispatching 8 parallel calls and preserves original call order", async () => {
    expect(DEFAULT_MAX_CONCURRENT_TOOL_CALLS).toBe(4);

    let inFlight = 0;
    let maxInFlight = 0;
    const completionOrder: string[] = [];

    const slowReadTool: LocalToolDefinition<{
      readonly idx: number;
      readonly waitMs: number;
    }> = {
      name: "slow_probe",
      description: "Test tool measuring concurrency",
      category: "file-read",
      concurrencyMode: "parallel-read",
      allowedModes: ["chat", "work"],
      parameters: { type: "object", properties: {} },
      validateInput(raw) {
        return {
          ok: true,
          value: { idx: Number(raw.idx), waitMs: Number(raw.waitMs) },
        };
      },
      async execute(input) {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        try {
          await delay(input.waitMs);
          return {
            status: "completed",
            data: { idx: input.idx },
            summaryText: `done ${input.idx}`,
          };
        } finally {
          inFlight -= 1;
        }
      },
    };

    const registry = new LocalToolRegistry().register(slowReadTool);
    const dispatcher = new LocalToolDispatcher({ registry });

    // 8 calls with reversed durations so later calls complete sooner than earlier ones.
    const calls: PendingLocalToolCall[] = Array.from({ length: 8 }, (_, idx) => ({
      callId: `call-${idx}`,
      name: "slow_probe",
      rawArguments: JSON.stringify({ idx, waitMs: (8 - idx) * 10 }),
    }));

    const batch = await dispatcher.dispatchBatch(calls, {
      mode: "chat",
      filePolicy: policy,
      onCallComplete(res) {
        completionOrder.push(res.callId);
      },
    });

    expect(maxInFlight).toBeLessThanOrEqual(4);
    expect(maxInFlight).toBe(4);
    expect(completionOrder).toHaveLength(8);
    // Final results & pairedResults MUST stay in exact original call order!
    expect(batch.results.map(r => r.callId)).toEqual(calls.map(c => c.callId));
    expect(batch.pairedResults.map(r => r.callId)).toEqual(calls.map(c => c.callId));
    expect(batch.hasUnknownEffect).toBe(false);
  });

  it("caps 8 real parallel files_read calls at <= 4 active simultaneously and returns results in order", async () => {
    for (let i = 0; i < 8; i++) {
      writeFileSync(path.join(agentTempDir, `f-${i}.txt`), `content-${i}\n`, "utf-8");
    }

    const dispatcher = createCoreFileToolDispatcher();
    let active = 0;
    let peak = 0;

    const calls: PendingLocalToolCall[] = Array.from({ length: 8 }, (_, i) => ({
      callId: `read-${i}`,
      name: "files_read",
      rawArguments: JSON.stringify({ path: `f-${i}.txt` }),
    }));

    const batch = await dispatcher.dispatchBatch(calls, {
      mode: "chat",
      filePolicy: policy,
      onCallStart() {
        active += 1;
        peak = Math.max(peak, active);
      },
      onCallComplete() {
        active -= 1;
      },
    });

    expect(peak).toBeLessThanOrEqual(4);
    expect(batch.results.every(r => r.status === "completed")).toBe(true);
    expect(batch.results.map(r => r.callId)).toEqual(calls.map(c => c.callId));
    expect(batch.results.map(r => r.data?.content)).toEqual(
      Array.from({ length: 8 }, (_, i) => `content-${i}\n`),
    );
  });

  it("allows parallel reads and serializes concurrent writes on the same canonical path via FileResourceLockManager", async () => {
    const locks = new FileResourceLockManager();
    const targetPath = path.join(agentTempDir, "shared.txt");

    // 1. Parallel reads on the same path overlap.
    let activeReaders = 0;
    let peakReaders = 0;
    await Promise.all([
      locks.withLock(targetPath, "read", async () => {
        activeReaders += 1;
        peakReaders = Math.max(peakReaders, activeReaders);
        await delay(25);
        activeReaders -= 1;
      }),
      locks.withLock(targetPath, "read", async () => {
        activeReaders += 1;
        peakReaders = Math.max(peakReaders, activeReaders);
        await delay(25);
        activeReaders -= 1;
      }),
    ]);
    expect(peakReaders).toBe(2);

    // 2. Concurrent files_write(replace) with the SAME baseRevision serialize:
    //    one succeeds and the second safely fails with CONFLICT instead of silently overwriting.
    writeFileSync(targetPath, "initial\n", "utf-8");
    const rev1 = computeFileRevision(Buffer.from("initial\n", "utf-8"));
    const dispatcher = createCoreFileToolDispatcher({ resourceLocks: locks });

    const batch = await dispatcher.dispatchBatch(
      [
        {
          callId: "w-1",
          name: "files_write",
          rawArguments: JSON.stringify({
            path: "shared.txt",
            mode: "replace",
            content: "winner-1\n",
            baseRevision: rev1,
          }),
        },
        {
          callId: "w-2",
          name: "files_write",
          rawArguments: JSON.stringify({
            path: "shared.txt",
            mode: "replace",
            content: "winner-2\n",
            baseRevision: rev1,
          }),
        },
      ],
      { mode: "chat", filePolicy: policy },
    );

    const statuses = batch.results.map(r => r.status).sort();
    expect(statuses).toEqual(["completed", "failed"]);
    const failed = batch.results.find(r => r.status === "failed")!;
    expect(failed.error?.code).toBe("CONFLICT");
    expect(locks.getActiveCount()).toBe(0);
  });

  it("handles allowlist filtering, malformed JSON, and independent batch errors cleanly", async () => {
    writeFileSync(path.join(agentTempDir, "ok.txt"), "good\n", "utf-8");
    const dispatcher = createCoreFileToolDispatcher();

    const batch = await dispatcher.dispatchBatch(
      [
        { callId: "c-unknown", name: "no_such_tool", rawArguments: "{}" },
        { callId: "c-filtered", name: "files_write", rawArguments: "{}" },
        { callId: "c-bad-json", name: "files_read", rawArguments: "{invalid" },
        {
          callId: "c-ok",
          name: "files_read",
          rawArguments: JSON.stringify({ path: "ok.txt" }),
        },
      ],
      {
        mode: "chat",
        filePolicy: policy,
        effectiveToolNames: ["files_read", "files_list"],
      },
    );

    expect(batch.results[0]?.error?.code).toBe("UNSUPPORTED_CAPABILITY");
    expect(batch.results[1]?.error?.code).toBe("PERMISSION_REQUIRED");
    expect(batch.results[2]?.error?.code).toBe("INVALID_ARGUMENT");
    expect(batch.results[3]?.status).toBe("completed");
    expect(batch.results[3]?.data?.content).toBe("good\n");
    expect(batch.pairedResults[3]?.isError).toBeUndefined();
    expect(batch.pairedResults[0]?.isError).toBe(true);
  });

  it("cancels pre-aborted and queued calls with zero side effects", async () => {
    const targetPath = path.join(agentTempDir, "cancel-target.txt");
    writeFileSync(targetPath, "original\n", "utf-8");
    const rev = computeFileRevision(Buffer.from("original\n", "utf-8"));

    const controller = new AbortController();
    controller.abort();

    const dispatcher = createCoreFileToolDispatcher();
    const res = await dispatcher.dispatchOne(
      {
        callId: "c-cancel",
        name: "files_write",
        rawArguments: JSON.stringify({
          path: "cancel-target.txt",
          mode: "replace",
          content: "should-not-write\n",
          baseRevision: rev,
        }),
      },
      { mode: "chat", filePolicy: policy, signal: controller.signal },
    );

    expect(res.status).toBe("cancelled");
    expect(res.error?.code).toBe("CANCELLED");
    expect(res.error?.effect).toBe("none");
    expect(readFileSync(targetPath, "utf-8")).toBe("original\n");
  });
});
