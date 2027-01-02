import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ChatRestrictedFilePolicy,
  createCoreFileToolDispatcher,
  DEFAULT_MAX_READ_FILE_BYTES,
  UTF8_BOM,
} from "../../src/server/tools/index.js";

describe("files_list & files_read (CFILE-1)", () => {
  let tempRoot: string;
  let agentTempDir: string;
  let policy: ChatRestrictedFilePolicy;

  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(tmpdir(), "graph-agent-tools-read-"));
    agentTempDir = path.join(tempRoot, "chat-temp", "conv-1");
    mkdirSync(agentTempDir, { recursive: true });
    policy = new ChatRestrictedFilePolicy({ agentTempDir });
  });

  afterEach(() => {
    rmSync(tempRoot, { recursive: true, force: true });
  });

  describe("files_list", () => {
    it("returns ASCII-sorted entries with directoryId/relativePath, supports recursive, glob, and limit", async () => {
      mkdirSync(path.join(agentTempDir, "b-dir", "nested"), { recursive: true });
      writeFileSync(path.join(agentTempDir, "z.txt"), "z", "utf-8");
      writeFileSync(path.join(agentTempDir, "A.txt"), "A", "utf-8");
      writeFileSync(path.join(agentTempDir, "a.md"), "# md", "utf-8");
      writeFileSync(path.join(agentTempDir, "b-dir", "sub.md"), "sub", "utf-8");
      writeFileSync(
        path.join(agentTempDir, "b-dir", "nested", "deep.md"),
        "deep",
        "utf-8",
      );

      const dispatcher = createCoreFileToolDispatcher();

      const nonRec = await dispatcher.dispatchOne(
        { callId: "l1", name: "files_list", rawArguments: "{}" },
        { mode: "chat", filePolicy: policy },
      );
      expect(nonRec.status).toBe("completed");
      const entries = nonRec.data?.entries as Array<{
        relativePath: string;
        kind: string;
        directoryId: string;
      }>;
      // ASCII order: "A.txt" < "a.md" < "b-dir" < "z.txt"
      expect(entries.map(e => e.relativePath)).toEqual([
        "A.txt",
        "a.md",
        "b-dir",
        "z.txt",
      ]);
      expect(entries.every(e => e.directoryId === "chat-temp")).toBe(true);

      const recGlob = await dispatcher.dispatchOne(
        {
          callId: "l2",
          name: "files_list",
          rawArguments: JSON.stringify({ recursive: true, maxDepth: 3, glob: "**/*.md" }),
        },
        { mode: "chat", filePolicy: policy },
      );
      expect(recGlob.status).toBe("completed");
      const mdEntries = recGlob.data?.entries as Array<{ relativePath: string }>;
      expect(mdEntries.map(e => e.relativePath)).toEqual([
        "a.md",
        "b-dir/nested/deep.md",
        "b-dir/sub.md",
      ]);

      const limited = await dispatcher.dispatchOne(
        {
          callId: "l3",
          name: "files_list",
          rawArguments: JSON.stringify({ limit: 2 }),
        },
        { mode: "chat", filePolicy: policy },
      );
      expect(limited.status).toBe("completed");
      expect(limited.truncated).toBe(true);
      expect(limited.data?.totalReturned).toBe(2);
    });

    it("skips symlinks pointing outside policy and reports skippedSymlinks", async () => {
      const outside = path.join(tempRoot, "outside");
      mkdirSync(outside, { recursive: true });
      writeFileSync(path.join(outside, "leak.txt"), "nope", "utf-8");
      writeFileSync(path.join(agentTempDir, "safe.txt"), "ok", "utf-8");
      symlinkSync(
        outside,
        path.join(agentTempDir, "ext-link"),
        process.platform === "win32" ? "junction" : "dir",
      );

      const dispatcher = createCoreFileToolDispatcher();
      const res = await dispatcher.dispatchOne(
        {
          callId: "l-sym",
          name: "files_list",
          rawArguments: JSON.stringify({ recursive: true }),
        },
        { mode: "chat", filePolicy: policy },
      );
      expect(res.status).toBe("completed");
      const entries = res.data?.entries as Array<{ relativePath: string }>;
      expect(entries.map(e => e.relativePath)).toEqual(["safe.txt"]);
      expect(res.data?.skippedSymlinks).toBe(1);
    });

    it("returns NOT_FOUND for missing subdirectory and INVALID_ARGUMENT for a regular file", async () => {
      writeFileSync(path.join(agentTempDir, "plain.txt"), "hi", "utf-8");
      const dispatcher = createCoreFileToolDispatcher();

      const missing = await dispatcher.dispatchOne(
        {
          callId: "l-miss",
          name: "files_list",
          rawArguments: JSON.stringify({ path: "nope" }),
        },
        { mode: "chat", filePolicy: policy },
      );
      expect(missing.status).toBe("failed");
      expect(missing.error?.code).toBe("NOT_FOUND");

      const onFile = await dispatcher.dispatchOne(
        {
          callId: "l-file",
          name: "files_list",
          rawArguments: JSON.stringify({ path: "plain.txt" }),
        },
        { mode: "chat", filePolicy: policy },
      );
      expect(onFile.status).toBe("failed");
      expect(onFile.error?.code).toBe("INVALID_ARGUMENT");
    });
  });

  describe("files_read", () => {
    it("reads exact UTF-8 text without line-number prefixes, preserves BOM & lineEnding metadata", async () => {
      const content = "first line\r\nsecond line\r\nthird line";
      const raw = Buffer.concat([UTF8_BOM, Buffer.from(content, "utf-8")]);
      writeFileSync(path.join(agentTempDir, "bom-crlf.txt"), raw);

      const dispatcher = createCoreFileToolDispatcher();
      const res = await dispatcher.dispatchOne(
        {
          callId: "r-bom",
          name: "files_read",
          rawArguments: JSON.stringify({ path: "bom-crlf.txt" }),
        },
        { mode: "chat", filePolicy: policy },
      );
      expect(res.status).toBe("completed");
      expect(res.truncated).toBe(false);
      expect(res.data?.encoding).toBe("utf-8");
      expect(res.data?.hasBom).toBe(true);
      expect(res.data?.lineEnding).toBe("crlf");
      expect(res.data?.byteLength).toBe(raw.byteLength);
      expect(res.data?.totalLines).toBe(3);
      expect(res.data?.content).toBe(content);
      expect(String(res.data?.fileRevision)).toMatch(/^sha256:[0-9a-f]{64}$/);
      expect(res.data?.returnedRange).toEqual({
        startLine: 1,
        endLine: 3,
        hasMoreLines: false,
      });
    });

    it("truncates text > 1000 lines at 1000 lines with explicit truncationNotice and supports continuation", async () => {
      const lines = Array.from({ length: 1450 }, (_, idx) => `row-${idx + 1}\n`);
      const fullText = lines.join("");
      writeFileSync(path.join(agentTempDir, "large.txt"), fullText, "utf-8");

      const dispatcher = createCoreFileToolDispatcher();

      const part1 = await dispatcher.dispatchOne(
        {
          callId: "r-big-1",
          name: "files_read",
          rawArguments: JSON.stringify({ path: "large.txt" }),
        },
        { mode: "chat", filePolicy: policy },
      );
      expect(part1.status).toBe("completed");
      expect(part1.truncated).toBe(true);
      expect(part1.data?.totalLines).toBe(1450);
      expect(part1.data?.returnedRange).toEqual({
        startLine: 1,
        endLine: 1000,
        hasMoreLines: true,
      });
      expect(typeof part1.data?.truncationNotice).toBe("string");
      expect(String(part1.data?.truncationNotice)).toContain("startLine=1001");
      expect(String(part1.data?.truncationNotice)).toContain("1450");

      const part2 = await dispatcher.dispatchOne(
        {
          callId: "r-big-2",
          name: "files_read",
          rawArguments: JSON.stringify({ path: "large.txt", startLine: 1001 }),
        },
        { mode: "chat", filePolicy: policy },
      );
      expect(part2.status).toBe("completed");
      expect(part2.truncated).toBe(false);
      expect(part2.data?.returnedRange).toEqual({
        startLine: 1001,
        endLine: 1450,
        hasMoreLines: false,
      });
      expect(part2.data?.truncationNotice).toBeUndefined();
      // Concatenating both chunks reproduces the exact original file byte-for-byte.
      expect(String(part1.data?.content) + String(part2.data?.content)).toBe(fullText);
    });

    it("truncates by maxBytes on line boundaries and preserves UTF-8 multi-byte characters", async () => {
      const text = "你好世界🎉\n第二行🚀\n第三行✨\n";
      writeFileSync(path.join(agentTempDir, "utf8.txt"), text, "utf-8");

      const dispatcher = createCoreFileToolDispatcher();
      const res = await dispatcher.dispatchOne(
        {
          callId: "r-bytes",
          name: "files_read",
          rawArguments: JSON.stringify({ path: "utf8.txt", maxBytes: 20 }),
        },
        { mode: "chat", filePolicy: policy },
      );
      expect(res.status).toBe("completed");
      expect(res.truncated).toBe(true);
      expect(res.data?.content).toBe("你好世界🎉\n");
      expect(res.data?.returnedRange).toEqual({
        startLine: 1,
        endLine: 1,
        hasMoreLines: true,
      });
      expect(String(res.data?.truncationNotice)).toContain("startLine=2");

      // Single line exceeding maxBytes slices cleanly without U+FFFD replacement chars.
      const singleLineRes = await dispatcher.dispatchOne(
        {
          callId: "r-bytes-single",
          name: "files_read",
          rawArguments: JSON.stringify({ path: "utf8.txt", maxBytes: 8 }),
        },
        { mode: "chat", filePolicy: policy },
      );
      expect(singleLineRes.status).toBe("completed");
      expect(singleLineRes.truncated).toBe(true);
      const returned = String(singleLineRes.data?.content);
      expect(returned).not.toContain("\uFFFD");
      expect(Buffer.byteLength(returned, "utf-8")).toBeLessThanOrEqual(8);
    });

    it("handles startLine > totalLines without error", async () => {
      writeFileSync(path.join(agentTempDir, "short.txt"), "only-one\n", "utf-8");
      const dispatcher = createCoreFileToolDispatcher();

      const res = await dispatcher.dispatchOne(
        {
          callId: "r-eof",
          name: "files_read",
          rawArguments: JSON.stringify({ path: "short.txt", startLine: 50 }),
        },
        { mode: "chat", filePolicy: policy },
      );
      expect(res.status).toBe("completed");
      expect(res.data?.content).toBe("");
      expect(res.data?.totalLines).toBe(1);
    });

    it("enforces the 16 MiB max read limit with OUTPUT_LIMIT", async () => {
      expect(DEFAULT_MAX_READ_FILE_BYTES).toBe(16 * 1024 * 1024);

      const bigPath = path.join(agentTempDir, "over-16m.txt");
      // Write 16 MiB + 1 byte to verify the real default 16 MiB ceiling.
      writeFileSync(bigPath, Buffer.alloc(16 * 1024 * 1024 + 1, 0x61));

      const dispatcher = createCoreFileToolDispatcher();
      const res = await dispatcher.dispatchOne(
        {
          callId: "r-16m",
          name: "files_read",
          rawArguments: JSON.stringify({ path: "over-16m.txt" }),
        },
        { mode: "chat", filePolicy: policy },
      );
      expect(res.status).toBe("failed");
      expect(res.error?.code).toBe("OUTPUT_LIMIT");
    });

    it("rejects binary files (NUL byte) and invalid UTF-8 with UNSUPPORTED_CAPABILITY", async () => {
      writeFileSync(
        path.join(agentTempDir, "img.bin"),
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]),
      );
      writeFileSync(
        path.join(agentTempDir, "bad-utf8.txt"),
        Buffer.from([0xff, 0xfe, 0xfd]),
      );

      const dispatcher = createCoreFileToolDispatcher();

      const binRes = await dispatcher.dispatchOne(
        {
          callId: "r-bin",
          name: "files_read",
          rawArguments: JSON.stringify({ path: "img.bin" }),
        },
        { mode: "chat", filePolicy: policy },
      );
      expect(binRes.status).toBe("failed");
      expect(binRes.error?.code).toBe("UNSUPPORTED_CAPABILITY");

      const badUtf8Res = await dispatcher.dispatchOne(
        {
          callId: "r-utf8",
          name: "files_read",
          rawArguments: JSON.stringify({ path: "bad-utf8.txt" }),
        },
        { mode: "chat", filePolicy: policy },
      );
      expect(badUtf8Res.status).toBe("failed");
      expect(badUtf8Res.error?.code).toBe("UNSUPPORTED_CAPABILITY");
    });
  });
});
