import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { acquireProfileLock, ProfileInUseError } from "../src/host/profile-lock.js";

describe("profile kernel lock", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "astra-profile-test-"));
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("excludes aliases and allows independent profiles and idempotent release", () => {
    const profile = path.join(root, "profile");
    const alias = path.join(root, "alias");
    const first = acquireProfileLock(profile);
    try {
      symlinkSync(profile, alias, "junction");
      expect(() => acquireProfileLock(alias)).toThrow(ProfileInUseError);
      const other = acquireProfileLock(path.join(root, "other"));
      other();
    } finally {
      first();
    }
    const second = acquireProfileLock(alias);
    try {
      first();
      expect(() => acquireProfileLock(profile)).toThrow(ProfileInUseError);
    } finally {
      second();
    }
  });

  it("propagates filesystem errors instead of allowing unlocked access", () => {
    mkdirSync(path.join(root, ".astra-profile.lock"));
    expect(() => acquireProfileLock(root)).toThrow();
  });

  it("admits exactly one competing process and recovers after forced termination", async () => {
    const contenders = [1, 2].map(() => {
      const child = fork(new URL("./profile-lock-child.ts", import.meta.url), [root], {
        execArgv: [],
        windowsHide: true,
      });
      const exited = once(child, "exit");
      const status = Promise.race([
        once(child, "message").then(([message]) => message),
        exited.then(() => "exited"),
      ]);
      return { child, exited, status };
    });
    try {
      const results = await Promise.all(contenders.map(item => item.status));
      expect([...results].sort()).toEqual(["busy", "locked"]);
      expect(() => acquireProfileLock(root)).toThrow(ProfileInUseError);
      const winner = contenders[results.indexOf("locked")];
      winner.child.kill("SIGKILL");
      await winner.exited;
      const release = acquireProfileLock(root);
      release();
    } finally {
      for (const { child } of contenders) if (!child.killed) child.kill();
      await Promise.all(contenders.map(item => item.exited));
    }
  }, 15_000);
});
