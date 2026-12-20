import { mkdtemp, lstat, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { extractRelease } from "../src/host/desktop/release.js";
import { brokerRoot, linux } from "../src/platform.js";
import { createCipheriv } from "node:crypto";
import { gzipSync } from "node:zlib";
import { expect, it, vi } from "vitest";
import { brokerRid, linuxSocketPath } from "../src/platform.js";
import { openLinuxGrant, readLinuxArchive } from "../src/host/desktop/linux.js";

it("matches the native RID and .NET socket paths", () => {
  expect(brokerRid("linux", "x64")).toBe("linux-x64");
  expect(brokerRid("linux", "arm64")).toBe("linux-arm64");
  expect(brokerRid("linux", "ia32")).toBeUndefined();
  expect(linuxSocketPath("hash", { XDG_RUNTIME_DIR: "/run/user/1000" })).toBe(
    "/run/user/1000/astra-credential-broker/v1-hash",
  );
  expect(linuxSocketPath("hash", { TMPDIR: "/tmp" })).toBe(
    "/tmp/CoreFxPipe_astra-credentials-v1-hash",
  );
  expect(() => linuxSocketPath("hash", { XDG_RUNTIME_DIR: "relative" })).toThrow(
    "insecure-runtime-directory",
  );
  expect(() =>
    linuxSocketPath("hash", { XDG_RUNTIME_DIR: "/" + "长".repeat(40) }),
  ).toThrow("pipe-path-too-long");
});

function entry(name: string, type = "0", data = "x") {
  const header = Buffer.alloc(512);
  header.write(name);
  header.write(data.length.toString(8).padStart(11, "0"), 124);
  header.fill(32, 148, 156);
  header.write(type, 156);
  header.write(
    header
      .reduce((sum, n) => sum + n, 0)
      .toString(8)
      .padStart(6, "0") + "\0 ",
    148,
  );
  return Buffer.concat([header, Buffer.from(data), Buffer.alloc(512 - data.length)]);
}
it("accepts regular files and rejects tar links, traversal, duplicates and truncation", () => {
  const ctl = entry("brokerctl");
  const archive = (data: Buffer) => gzipSync(Buffer.concat([data, Buffer.alloc(1024)]));
  expect(readLinuxArchive(archive(ctl)).brokerctl.toString()).toBe("x");
  for (const bad of [
    entry("../brokerctl"),
    entry("link", "2"),
    entry("link", "1"),
    Buffer.concat([ctl, ctl]),
    ctl.subarray(0, 512),
  ]) {
    expect(() => readLinuxArchive(archive(bad))).toThrow("unsafe-component-path");
  }
});

it("binds a Secret Service grant to its vault and wipes the keyring response", async () => {
  const key = Buffer.alloc(32, 7);
  const nonce = Buffer.alloc(12, 3);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(
    Buffer.from(
      '["astra-credential-broker.v1","secret-service","item","cli-secret:vault"]',
    ),
  );
  const ciphertext = Buffer.concat([cipher.update("fixture"), cipher.final()]);
  const envelope = Buffer.from(
    JSON.stringify({
      format: "astra-credential-broker.secret-service.v1",
      keyId: "item",
      box: {
        nonce: nonce.toString("base64url"),
        ciphertext: ciphertext.toString("base64url"),
        tag: cipher.getAuthTag().toString("base64url"),
      },
    }),
  );
  const material = () =>
    Buffer.from(JSON.stringify({ keyId: "item", key: key.toString("base64url") }));
  const response = material();
  const lookup = vi.fn(async () => response);
  expect((await openLinuxGrant(envelope, "vault", lookup)).toString()).toBe("fixture");
  expect(response.every(b => b === 0)).toBe(true);
  await expect(openLinuxGrant(envelope, "other", async () => material())).rejects.toThrow(
    "access-denied",
  );
  await expect(
    openLinuxGrant(envelope, "vault", async () => {
      throw Error("private");
    }),
  ).rejects.toThrow("secret-service-lookup-failed");
});

it.runIf(linux)(
  "resolves XDG data paths and grants only brokerctl user execute permission",
  async () => {
    expect(brokerRoot({ XDG_DATA_HOME: "relative" }, "/home/user")).toBe(
      "/home/user/.local/share/AstraCredentialBroker",
    );
    expect(brokerRoot({ XDG_DATA_HOME: "/data" }, "/home/user")).toBe(
      "/data/AstraCredentialBroker",
    );
    const dir = await mkdtemp(path.join(tmpdir(), "broker-unpack-"));
    try {
      const tar = Buffer.concat([
        entry("component.json", "0", '{"version":"0.3.2"}'),
        entry("brokerctl"),
        Buffer.alloc(1024),
      ]);
      await extractRelease(gzipSync(tar), dir, "0.3.2");
      expect((await lstat(path.join(dir, "brokerctl"))).mode & 0o777).toBe(0o700);
      expect((await lstat(path.join(dir, "component.json"))).mode & 0o777).toBe(0o600);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);
