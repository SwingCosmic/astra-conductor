import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createUserDataDirectoryLayout } from "../../src/server/chat/store/layout.js";
import {
  ChatRestrictedFilePolicy,
  ChatTempDirectoryManager,
  createCoreFileToolDispatcher,
  isValidConversationId,
  validateAndNormalizeFilePath,
  type IFileAccessPolicy,
  type NormalizedPathTarget,
} from "../../src/server/tools/index.js";

function createFullAccessStubPolicy(defaultBaseDir: string): IFileAccessPolicy {
  return {
    policyId: "full-access",
    resolveBaseDirectory: () => defaultBaseDir,
    authorize(target: NormalizedPathTarget) {
      return {
        decision: "allow",
        displayLocation: {
          directoryId: target.directoryId ?? "fs",
          relativePath: target.resolvedPath,
        },
      };
    },
  };
}

describe("path-guard syntax validation & IFileAccessPolicy separation (CFILE-1)", () => {
  let tempRoot: string;

  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(tmpdir(), "graph-agent-tools-policy-"));
  });

  afterEach(() => {
    rmSync(tempRoot, { recursive: true, force: true });
  });

  describe("validateAndNormalizeFilePath (syntax & feature annotation only)", () => {
    it("allows legal high-risk paths and accurately annotates features", () => {
      const rootRes = validateAndNormalizeFilePath({
        rawPath: "/",
        platform: "linux",
        resolveRealPath: false,
      });
      expect(rootRes.ok).toBe(true);
      if (rootRes.ok) {
        expect(rootRes.target.features.isAbsolute).toBe(true);
        expect(rootRes.target.features.isRootPath).toBe(true);
      }

      const winRootRes = validateAndNormalizeFilePath({
        rawPath: "C:\\",
        platform: "win32",
        resolveRealPath: false,
      });
      expect(winRootRes.ok).toBe(true);
      if (winRootRes.ok) {
        expect(winRootRes.target.features.isAbsolute).toBe(true);
        expect(winRootRes.target.features.isDriveAbsolute).toBe(true);
        expect(winRootRes.target.features.isRootPath).toBe(true);
      }

      const winDriveRes = validateAndNormalizeFilePath({
        rawPath: "C:\\Users\\alice\\notes.txt",
        platform: "win32",
        resolveRealPath: false,
      });
      expect(winDriveRes.ok).toBe(true);
      if (winDriveRes.ok) {
        expect(winDriveRes.target.features.isAbsolute).toBe(true);
        expect(winDriveRes.target.features.isDriveAbsolute).toBe(true);
        expect(winDriveRes.target.features.isRootPath).toBe(false);
      }

      const uncRes = validateAndNormalizeFilePath({
        rawPath: "\\\\fileserver\\shared\\docs\\spec.md",
        platform: "win32",
        resolveRealPath: false,
      });
      expect(uncRes.ok).toBe(true);
      if (uncRes.ok) {
        expect(uncRes.target.features.isAbsolute).toBe(true);
        expect(uncRes.target.features.isUncPath).toBe(true);
        expect(uncRes.target.features.isRootPath).toBe(false);
      }

      const uncRootRes = validateAndNormalizeFilePath({
        rawPath: "\\\\fileserver\\shared",
        platform: "win32",
        resolveRealPath: false,
      });
      expect(uncRootRes.ok).toBe(true);
      if (uncRootRes.ok) {
        expect(uncRootRes.target.features.isUncPath).toBe(true);
        expect(uncRootRes.target.features.isRootPath).toBe(true);
      }

      const linuxMntRes = validateAndNormalizeFilePath({
        rawPath: "/mnt/usb/archive.txt",
        platform: "linux",
        resolveRealPath: false,
      });
      expect(linuxMntRes.ok).toBe(true);
      if (linuxMntRes.ok) {
        expect(linuxMntRes.target.features.isAbsolute).toBe(true);
        expect(linuxMntRes.target.features.isLinuxMountedOrDevicePath).toBe(true);
      }

      const linuxDevRes = validateAndNormalizeFilePath({
        rawPath: "/dev/null",
        platform: "linux",
        resolveRealPath: false,
      });
      expect(linuxDevRes.ok).toBe(true);
      if (linuxDevRes.ok) {
        expect(linuxDevRes.target.features.isLinuxMountedOrDevicePath).toBe(true);
      }

      const parentTraversalRes = validateAndNormalizeFilePath({
        rawPath: "../outside/secret.txt",
        baseDir: tempRoot,
      });
      expect(parentTraversalRes.ok).toBe(true);
      if (parentTraversalRes.ok) {
        expect(parentTraversalRes.target.features.isAbsolute).toBe(false);
        expect(parentTraversalRes.target.features.hasParentTraversal).toBe(true);
      }
    });

    it("detects symlinks / Windows junctions in features and resolves realPath", () => {
      const outsideDir = path.join(tempRoot, "outside");
      const insideDir = path.join(tempRoot, "inside");
      mkdirSync(outsideDir, { recursive: true });
      mkdirSync(insideDir, { recursive: true });
      writeFileSync(path.join(outsideDir, "secret.txt"), "top-secret", "utf-8");

      const linkPath = path.join(insideDir, "escape-link");
      symlinkSync(
        outsideDir,
        linkPath,
        process.platform === "win32" ? "junction" : "dir",
      );

      const res = validateAndNormalizeFilePath({
        rawPath: "escape-link/secret.txt",
        baseDir: insideDir,
      });
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.target.features.hasSymlinkOrReparsePoint).toBe(true);
        expect(path.basename(res.target.realPath)).toBe("secret.txt");
        expect(res.target.realPath.toLowerCase()).toContain("outside");
      }
    });

    it("rejects genuinely illegal path syntax with INVALID_ARGUMENT", () => {
      const cases = [
        validateAndNormalizeFilePath({ rawPath: "" }),
        validateAndNormalizeFilePath({ rawPath: "   " }),
        validateAndNormalizeFilePath({ rawPath: "   ", allowEmpty: true }),
        validateAndNormalizeFilePath({ rawPath: "a".repeat(4097) }),
        validateAndNormalizeFilePath({ rawPath: "good\0evil.txt" }),
        validateAndNormalizeFilePath({ rawPath: "line1\nline2.txt" }),
        validateAndNormalizeFilePath({ rawPath: "bad<name>.txt", platform: "win32" }),
        validateAndNormalizeFilePath({ rawPath: "ads.txt:stream", platform: "win32" }),
        validateAndNormalizeFilePath({ rawPath: "C:relative.txt", platform: "win32" }),
        validateAndNormalizeFilePath({ rawPath: "\\\\onlyserver", platform: "win32" }),
      ];

      for (const res of cases) {
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error.code).toBe("INVALID_ARGUMENT");
        }
      }

      // allowEmpty: true accepts undefined, "", and "." (for files_list).
      expect(
        validateAndNormalizeFilePath({
          rawPath: undefined,
          baseDir: tempRoot,
          allowEmpty: true,
        }).ok,
      ).toBe(true);
      expect(
        validateAndNormalizeFilePath({ rawPath: "", baseDir: tempRoot, allowEmpty: true })
          .ok,
      ).toBe(true);
      expect(
        validateAndNormalizeFilePath({
          rawPath: ".",
          baseDir: tempRoot,
          allowEmpty: true,
        }).ok,
      ).toBe(true);
    });
  });

  describe("UserDataDirectoryLayout.chatTempDir & ChatTempDirectoryManager", () => {
    it("exposes chatTempDir in layout, supports lazy creation, and cleans up only target conversation", async () => {
      const userDataDir = path.join(tempRoot, "user-data");
      const layout = createUserDataDirectoryLayout(userDataDir);
      expect(layout.chatTempDir).toBe(path.join(path.resolve(userDataDir), "chat-temp"));

      expect(isValidConversationId("conv_123-abc")).toBe(true);
      expect(isValidConversationId("../evil")).toBe(false);
      expect(isValidConversationId("a/b")).toBe(false);
      expect(isValidConversationId("")).toBe(false);

      const manager = new ChatTempDirectoryManager(layout.chatTempDir);
      const convADir = manager.getSessionDir("conv-A");
      const convBDir = manager.getSessionDir("conv-B");
      expect(existsSync(convADir)).toBe(false);
      expect(manager.sessionDirExists("conv-A")).toBe(false);

      // Listing uninitialized chat-temp does NOT create an empty directory.
      const dispatcher = createCoreFileToolDispatcher();
      const policyA = new ChatRestrictedFilePolicy({ agentTempDir: convADir });
      const listRes = await dispatcher.dispatchOne(
        { callId: "c1", name: "files_list", rawArguments: "{}" },
        { mode: "chat", conversationId: "conv-A", filePolicy: policyA },
      );
      expect(listRes.status).toBe("completed");
      expect(listRes.data?.entries).toEqual([]);
      expect(existsSync(convADir)).toBe(false);

      // First write lazily creates conv-A directory.
      const writeRes = await dispatcher.dispatchOne(
        {
          callId: "c2",
          name: "files_write",
          rawArguments: JSON.stringify({
            path: "hello.txt",
            mode: "create",
            content: "hi",
          }),
        },
        { mode: "chat", conversationId: "conv-A", filePolicy: policyA },
      );
      expect(writeRes.status).toBe("completed");
      expect(existsSync(convADir)).toBe(true);

      // Create conv-B as well, then delete conv-A and verify conv-B survives.
      manager.ensureSessionDir("conv-B");
      writeFileSync(path.join(convBDir, "keep.txt"), "stay", "utf-8");

      const cleaned = await manager.cleanupSessionDir("conv-A");
      expect(cleaned.removed).toBe(true);
      expect(existsSync(convADir)).toBe(false);
      expect(existsSync(path.join(convBDir, "keep.txt"))).toBe(true);
    });
  });

  describe("ChatRestrictedFilePolicy enforcement & redaction", () => {
    it("denies escapes (absolute, .., symlink, UNC, sibling session) without leaking host root paths", async () => {
      const userDataDir = path.join(tempRoot, "secret-host-userdata");
      const layout = createUserDataDirectoryLayout(userDataDir);
      const manager = new ChatTempDirectoryManager(layout.chatTempDir);
      const convADir = manager.ensureSessionDir("conv-a");
      const convBDir = manager.ensureSessionDir("conv-b");
      const outsideDir = path.join(tempRoot, "outside-host-dir");
      mkdirSync(outsideDir, { recursive: true });
      writeFileSync(path.join(outsideDir, "secret.txt"), "classified", "utf-8");
      writeFileSync(path.join(convBDir, "other.txt"), "other-conv", "utf-8");

      const linkPath = path.join(convADir, "jump-out");
      symlinkSync(
        outsideDir,
        linkPath,
        process.platform === "win32" ? "junction" : "dir",
      );

      const policy = new ChatRestrictedFilePolicy({
        agentTempDir: convADir,
        redactedRoots: [tempRoot, userDataDir],
      });
      const dispatcher = createCoreFileToolDispatcher();

      const forbiddenPaths = [
        "../conv-b/other.txt",
        "../../outside-host-dir/secret.txt",
        path.join(outsideDir, "secret.txt"),
        "jump-out/secret.txt",
        "/",
        "\\\\fileserver\\share\\doc.txt",
        "/mnt/disk/file.txt",
      ];

      for (let i = 0; i < forbiddenPaths.length; i++) {
        const res = await dispatcher.dispatchOne(
          {
            callId: `deny-${i}`,
            name: "files_read",
            rawArguments: JSON.stringify({ path: forbiddenPaths[i] }),
          },
          { mode: "chat", conversationId: "conv-a", filePolicy: policy },
        );
        expect(res.status).toBe("failed");
        expect(res.error?.code).toBe("PERMISSION_REQUIRED");
        // Verify host absolute root paths are never leaked to the model or UI.
        expect(res.modelOutput).not.toContain(tempRoot);
        expect(res.modelOutput).not.toContain(userDataDir);
        expect(res.modelOutput).not.toContain(convADir);
        expect(res.summaryText).not.toContain(tempRoot);
      }
    });

    it("allows read-only access to registered attachedFileRefs and denies writing to them", async () => {
      const convDir = path.join(tempRoot, "chat-temp", "conv-att");
      const uploadsDir = path.join(tempRoot, "uploads-private");
      mkdirSync(uploadsDir, { recursive: true });
      const attachmentPath = path.join(uploadsDir, "report.txt");
      writeFileSync(attachmentPath, "Quarterly report line 1\nline 2\n", "utf-8");

      const policy = new ChatRestrictedFilePolicy({
        agentTempDir: convDir,
        attachedFileRefs: [
          {
            refId: "att-1",
            displayName: "report.txt",
            absolutePath: attachmentPath,
            mediaType: "text/plain",
          },
        ],
      });
      const dispatcher = createCoreFileToolDispatcher();

      // Read via directoryId="attachments" and refId.
      const readRes = await dispatcher.dispatchOne(
        {
          callId: "read-att-1",
          name: "files_read",
          rawArguments: JSON.stringify({ directoryId: "attachments", path: "att-1" }),
        },
        { mode: "chat", filePolicy: policy },
      );
      expect(readRes.status).toBe("completed");
      expect(readRes.data?.directoryId).toBe("attachments");
      expect(readRes.data?.relativePath).toBe("att-1");
      expect(readRes.data?.content).toBe("Quarterly report line 1\nline 2\n");
      expect(readRes.modelOutput).not.toContain(uploadsDir);

      // List registered attachments.
      const listAtt = await dispatcher.dispatchOne(
        {
          callId: "list-att",
          name: "files_list",
          rawArguments: JSON.stringify({ directoryId: "attachments" }),
        },
        { mode: "chat", filePolicy: policy },
      );
      expect(listAtt.status).toBe("completed");
      expect(listAtt.data?.entries).toEqual([
        expect.objectContaining({
          directoryId: "attachments",
          relativePath: "att-1",
          kind: "file",
        }),
      ]);

      const rev = String(readRes.data?.fileRevision);

      // Writing to the attachment via directoryId or direct path is denied with PERMISSION_REQUIRED.
      const writeAtt = await dispatcher.dispatchOne(
        {
          callId: "write-att",
          name: "files_write",
          rawArguments: JSON.stringify({
            directoryId: "attachments",
            path: "att-1",
            mode: "replace",
            content: "tampered",
            baseRevision: rev,
          }),
        },
        { mode: "chat", filePolicy: policy },
      );
      expect(writeAtt.status).toBe("failed");
      expect(writeAtt.error?.code).toBe("PERMISSION_REQUIRED");

      const editAtt = await dispatcher.dispatchOne(
        {
          callId: "edit-att",
          name: "files_edit",
          rawArguments: JSON.stringify({
            path: attachmentPath,
            baseRevision: rev,
            replacements: [{ oldText: "line 1", newText: "hacked" }],
          }),
        },
        { mode: "chat", filePolicy: policy },
      );
      expect(editAtt.status).toBe("failed");
      expect(editAtt.error?.code).toBe("PERMISSION_REQUIRED");
    });
  });

  describe("Work full-access IFileAccessPolicy compatibility", () => {
    it("allows reading files outside workspace via absolute and .. paths under a full-access policy", async () => {
      const workspaceDir = path.join(tempRoot, "workspace");
      const externalDir = path.join(tempRoot, "external-root");
      mkdirSync(workspaceDir, { recursive: true });
      mkdirSync(externalDir, { recursive: true });
      const externalFile = path.join(externalDir, "outside.txt");
      writeFileSync(externalFile, "accessible under full-access\n", "utf-8");

      const policy = createFullAccessStubPolicy(workspaceDir);
      const dispatcher = createCoreFileToolDispatcher();

      const byAbsolute = await dispatcher.dispatchOne(
        {
          callId: "fa-abs",
          name: "files_read",
          rawArguments: JSON.stringify({ path: externalFile }),
        },
        { mode: "work", filePolicy: policy },
      );
      expect(byAbsolute.status).toBe("completed");
      expect(byAbsolute.data?.content).toBe("accessible under full-access\n");

      const byParentTraversal = await dispatcher.dispatchOne(
        {
          callId: "fa-rel",
          name: "files_read",
          rawArguments: JSON.stringify({ path: "../external-root/outside.txt" }),
        },
        { mode: "work", filePolicy: policy },
      );
      expect(byParentTraversal.status).toBe("completed");
      expect(byParentTraversal.data?.content).toBe("accessible under full-access\n");
    });
  });
});
