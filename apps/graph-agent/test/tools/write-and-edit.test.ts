import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ChatRestrictedFilePolicy,
  computeFileRevision,
  createCoreFileToolDispatcher,
  DEFAULT_CHAT_TEMP_QUOTA_BYTES,
  DEFAULT_MAX_WRITE_FILE_BYTES,
  UTF8_BOM,
} from "../../src/server/tools/index.js";

describe("files_write & files_edit (CFILE-2)", () => {
  let tempRoot: string;
  let agentTempDir: string;
  let policy: ChatRestrictedFilePolicy;

  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(tmpdir(), "graph-agent-tools-write-"));
    agentTempDir = path.join(tempRoot, "chat-temp", "conv-w");
    mkdirSync(agentTempDir, { recursive: true });
    policy = new ChatRestrictedFilePolicy({ agentTempDir });
  });

  afterEach(() => {
    rmSync(tempRoot, { recursive: true, force: true });
  });

  describe("files_write", () => {
    it("exclusively creates new files, verifies readback, and rejects duplicate create with CONFLICT", async () => {
      const dispatcher = createCoreFileToolDispatcher();

      const created = await dispatcher.dispatchOne(
        {
          callId: "w-create-1",
          name: "files_write",
          rawArguments: JSON.stringify({
            path: "notes/draft.md",
            mode: "create",
            content: "# Hello\nWorld\n",
          }),
        },
        { mode: "chat", filePolicy: policy },
      );
      expect(created.status).toBe("completed");
      expect(created.data?.outcome).toBe("applied");
      expect(created.data?.verification).toMatchObject({
        readBackMatchesProposed: true,
      });
      const files = created.data?.files as Array<Record<string, unknown>>;
      expect(files[0]).toMatchObject({
        directoryId: "chat-temp",
        relativePath: "notes/draft.md",
        action: "create",
        beforeRevision: null,
        lineDelta: 2,
      });

      // Second create on same path must fail with CONFLICT and leave content untouched.
      const dup = await dispatcher.dispatchOne(
        {
          callId: "w-create-2",
          name: "files_write",
          rawArguments: JSON.stringify({
            path: "notes/draft.md",
            mode: "create",
            content: "overwritten?",
          }),
        },
        { mode: "chat", filePolicy: policy },
      );
      expect(dup.status).toBe("failed");
      expect(dup.error?.code).toBe("CONFLICT");
      expect(readFileSync(path.join(agentTempDir, "notes/draft.md"), "utf-8")).toBe(
        "# Hello\nWorld\n",
      );
    });

    it("enforces baseRevision on replace, preserves BOM, and reports no-change when identical", async () => {
      const targetPath = path.join(agentTempDir, "doc.txt");
      const initialBytes = Buffer.concat([
        UTF8_BOM,
        Buffer.from("v1\r\nline2\r\n", "utf-8"),
      ]);
      writeFileSync(targetPath, initialBytes);
      const rev1 = computeFileRevision(initialBytes);

      const dispatcher = createCoreFileToolDispatcher();

      // Missing baseRevision on replace -> INVALID_ARGUMENT.
      const missingRev = await dispatcher.dispatchOne(
        {
          callId: "w-rep-no-rev",
          name: "files_write",
          rawArguments: JSON.stringify({
            path: "doc.txt",
            mode: "replace",
            content: "v2",
          }),
        },
        { mode: "chat", filePolicy: policy },
      );
      expect(missingRev.status).toBe("failed");
      expect(missingRev.error?.code).toBe("INVALID_ARGUMENT");

      // Stale baseRevision -> CONFLICT with currentRevision, zero changes.
      const stale = await dispatcher.dispatchOne(
        {
          callId: "w-rep-stale",
          name: "files_write",
          rawArguments: JSON.stringify({
            path: "doc.txt",
            mode: "replace",
            content: "v2",
            baseRevision:
              "sha256:0000000000000000000000000000000000000000000000000000000000000000",
          }),
        },
        { mode: "chat", filePolicy: policy },
      );
      expect(stale.status).toBe("failed");
      expect(stale.error?.code).toBe("CONFLICT");
      expect(stale.error?.details?.currentRevision).toBe(rev1);
      expect(readFileSync(targetPath)).toEqual(initialBytes);

      // Identical content -> outcome: "no-change", changedFiles: 0.
      const noChange = await dispatcher.dispatchOne(
        {
          callId: "w-rep-same",
          name: "files_write",
          rawArguments: JSON.stringify({
            path: "doc.txt",
            mode: "replace",
            content: "v1\r\nline2\r\n",
            baseRevision: rev1,
          }),
        },
        { mode: "chat", filePolicy: policy },
      );
      expect(noChange.status).toBe("completed");
      expect(noChange.data?.outcome).toBe("no-change");
      expect(noChange.data?.summary).toMatchObject({
        changedFiles: 0,
        unchangedFiles: 1,
      });

      // Valid replace updates file and preserves original UTF-8 BOM.
      const replaced = await dispatcher.dispatchOne(
        {
          callId: "w-rep-ok",
          name: "files_write",
          rawArguments: JSON.stringify({
            path: "doc.txt",
            mode: "replace",
            content: "v2\r\nline2\r\nline3\r\n",
            baseRevision: rev1,
          }),
        },
        { mode: "chat", filePolicy: policy },
      );
      expect(replaced.status).toBe("completed");
      expect(replaced.data?.outcome).toBe("applied");
      const onDisk = readFileSync(targetPath);
      expect(onDisk.subarray(0, 3)).toEqual(Buffer.from(UTF8_BOM));
      expect(onDisk.subarray(3).toString("utf-8")).toBe("v2\r\nline2\r\nline3\r\n");
    });

    it("enforces 4 MiB single-file write limit and 32 MiB Chat temp quota with zero writes", async () => {
      expect(DEFAULT_MAX_WRITE_FILE_BYTES).toBe(4 * 1024 * 1024);
      expect(DEFAULT_CHAT_TEMP_QUOTA_BYTES).toBe(32 * 1024 * 1024);

      const dispatcher = createCoreFileToolDispatcher();

      // Exceeding 4 MiB single-file write limit -> OUTPUT_LIMIT.
      const over4M = await dispatcher.dispatchOne(
        {
          callId: "w-over-4m",
          name: "files_write",
          rawArguments: JSON.stringify({
            path: "too-big.txt",
            mode: "create",
            content: "x".repeat(4 * 1024 * 1024 + 1),
          }),
        },
        { mode: "chat", filePolicy: policy },
      );
      expect(over4M.status).toBe("failed");
      expect(over4M.error?.code).toBe("OUTPUT_LIMIT");

      // Quota enforcement (custom 1024-byte quota on ChatRestrictedFilePolicy for fast deterministic test).
      const smallQuotaPolicy = new ChatRestrictedFilePolicy({
        agentTempDir,
        quotaBytes: 1024,
      });
      const okFirst = await dispatcher.dispatchOne(
        {
          callId: "w-q1",
          name: "files_write",
          rawArguments: JSON.stringify({
            path: "fill.txt",
            mode: "create",
            content: "a".repeat(800),
          }),
        },
        { mode: "chat", filePolicy: smallQuotaPolicy },
      );
      expect(okFirst.status).toBe("completed");

      const overQuota = await dispatcher.dispatchOne(
        {
          callId: "w-q2",
          name: "files_write",
          rawArguments: JSON.stringify({
            path: "overflow.txt",
            mode: "create",
            content: "b".repeat(300),
          }),
        },
        { mode: "chat", filePolicy: smallQuotaPolicy },
      );
      expect(overQuota.status).toBe("failed");
      expect(overQuota.error?.code).toBe("STORAGE_QUOTA_EXCEEDED");
    });
  });

  describe("files_edit", () => {
    it("applies multiple non-overlapping same-revision replacements literally (no $1 expansion, BOM/CRLF/emoji safe)", async () => {
      const targetPath = path.join(agentTempDir, "code.ts");
      const originalText =
        'const greeting = "你好 🎉";\r\nconst pair = foo + foo;\r\nconst tag = "ALPHA";\r\n';
      const originalBytes = Buffer.concat([UTF8_BOM, Buffer.from(originalText, "utf-8")]);
      writeFileSync(targetPath, originalBytes);
      const rev1 = computeFileRevision(originalBytes);

      const dispatcher = createCoreFileToolDispatcher();

      // Notice: edit #0 turns "ALPHA" into "foo", and edit #1 replaces "foo" (expectedMatches: 2)
      // on the SAME original revision — so edit #1 MUST NOT match edit #0's newText!
      // Also edit #0 inserts literal "$1 $0 $& $$ \\n" which must NOT be macro-expanded.
      const res = await dispatcher.dispatchOne(
        {
          callId: "e-multi",
          name: "files_edit",
          rawArguments: JSON.stringify({
            path: "code.ts",
            baseRevision: rev1,
            replacements: [
              { oldText: "ALPHA", newText: "foo $1 $0 $& $$ \\n" },
              { oldText: "foo", newText: "bar🚀", expectedMatches: 2 },
            ],
          }),
        },
        { mode: "chat", filePolicy: policy },
      );

      expect(res.status).toBe("completed");
      expect(res.data?.outcome).toBe("applied");
      expect(res.data?.summary).toMatchObject({
        requestedFiles: 1,
        changedFiles: 1,
        expectedMatches: 3,
        actualMatches: 3,
        changedMatches: 3,
      });
      expect(res.data?.verification).toMatchObject({ readBackMatchesProposed: true });

      const updatedRaw = readFileSync(targetPath);
      expect(updatedRaw.subarray(0, 3)).toEqual(Buffer.from(UTF8_BOM));
      expect(updatedRaw.subarray(3).toString("utf-8")).toBe(
        'const greeting = "你好 🎉";\r\nconst pair = bar🚀 + bar🚀;\r\nconst tag = "foo $1 $0 $& $$ \\n";\r\n',
      );
    });

    it("guarantees zero writes on NO_MATCH, AMBIGUOUS_MATCH, OVERLAPPING_EDITS, stale baseRevision, and empty oldText", async () => {
      const targetPath = path.join(agentTempDir, "guard.txt");
      const original = "alpha beta alpha\ngamma delta\n";
      writeFileSync(targetPath, original, "utf-8");
      const rev = computeFileRevision(Buffer.from(original, "utf-8"));

      const dispatcher = createCoreFileToolDispatcher();

      // 1. NO_MATCH (even though newText "beta" already exists in the file!)
      const noMatch = await dispatcher.dispatchOne(
        {
          callId: "e-nomatch",
          name: "files_edit",
          rawArguments: JSON.stringify({
            path: "guard.txt",
            baseRevision: rev,
            replacements: [
              { oldText: "gamma", newText: "GAMMA" },
              { oldText: "not-present", newText: "beta" },
            ],
          }),
        },
        { mode: "chat", filePolicy: policy },
      );
      expect(noMatch.status).toBe("failed");
      expect(noMatch.error?.code).toBe("NO_MATCH");
      expect(noMatch.error?.details?.actualMatches).toBe(0);
      expect(readFileSync(targetPath, "utf-8")).toBe(original);

      // 2. AMBIGUOUS_MATCH ("alpha" occurs twice, expectedMatches defaults to 1)
      const ambiguous = await dispatcher.dispatchOne(
        {
          callId: "e-ambig",
          name: "files_edit",
          rawArguments: JSON.stringify({
            path: "guard.txt",
            baseRevision: rev,
            replacements: [{ oldText: "alpha", newText: "ALPHA" }],
          }),
        },
        { mode: "chat", filePolicy: policy },
      );
      expect(ambiguous.status).toBe("failed");
      expect(ambiguous.error?.code).toBe("AMBIGUOUS_MATCH");
      expect(ambiguous.error?.details?.actualMatches).toBe(2);
      expect(readFileSync(targetPath, "utf-8")).toBe(original);

      // 3. OVERLAPPING_EDITS ("alpha beta" and "beta alpha" overlap on "beta")
      const overlap = await dispatcher.dispatchOne(
        {
          callId: "e-overlap",
          name: "files_edit",
          rawArguments: JSON.stringify({
            path: "guard.txt",
            baseRevision: rev,
            replacements: [
              { oldText: "alpha beta", newText: "X" },
              { oldText: "beta alpha", newText: "Y" },
            ],
          }),
        },
        { mode: "chat", filePolicy: policy },
      );
      expect(overlap.status).toBe("failed");
      expect(overlap.error?.code).toBe("CONFLICT");
      expect(overlap.error?.details?.code).toBe("OVERLAPPING_EDITS");
      expect(readFileSync(targetPath, "utf-8")).toBe(original);

      // 4. Empty oldText -> INVALID_ARGUMENT
      const emptyOld = await dispatcher.dispatchOne(
        {
          callId: "e-empty",
          name: "files_edit",
          rawArguments: JSON.stringify({
            path: "guard.txt",
            baseRevision: rev,
            replacements: [{ oldText: "", newText: "X" }],
          }),
        },
        { mode: "chat", filePolicy: policy },
      );
      expect(emptyOld.status).toBe("failed");
      expect(emptyOld.error?.code).toBe("INVALID_ARGUMENT");

      // 5. Stale baseRevision -> CONFLICT
      const stale = await dispatcher.dispatchOne(
        {
          callId: "e-stale",
          name: "files_edit",
          rawArguments: JSON.stringify({
            path: "guard.txt",
            baseRevision: "sha256:deadbeef",
            replacements: [{ oldText: "gamma", newText: "GAMMA" }],
          }),
        },
        { mode: "chat", filePolicy: policy },
      );
      expect(stale.status).toBe("failed");
      expect(stale.error?.code).toBe("CONFLICT");
      expect(stale.error?.details?.currentRevision).toBe(rev);
      expect(readFileSync(targetPath, "utf-8")).toBe(original);
    });

    it("returns outcome='no-change' when oldText equals newText without touching disk", async () => {
      const targetPath = path.join(agentTempDir, "noop.txt");
      const content = "unchanged line\n";
      writeFileSync(targetPath, content, "utf-8");
      const rev = computeFileRevision(Buffer.from(content, "utf-8"));

      const dispatcher = createCoreFileToolDispatcher();
      const res = await dispatcher.dispatchOne(
        {
          callId: "e-noop",
          name: "files_edit",
          rawArguments: JSON.stringify({
            path: "noop.txt",
            baseRevision: rev,
            replacements: [{ oldText: "unchanged", newText: "unchanged" }],
          }),
        },
        { mode: "chat", filePolicy: policy },
      );
      expect(res.status).toBe("completed");
      expect(res.data?.outcome).toBe("no-change");
      expect(res.data?.summary).toMatchObject({
        changedFiles: 0,
        unchangedFiles: 1,
        changedMatches: 0,
      });
    });
  });
});
