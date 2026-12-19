import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { BrokerError } from "@astra-conductor/credentials";
import type { BrokerHost } from "@astra-conductor/credentials/host/windows";
import {
  StartupUpgradeRunner,
  readDataVersionFile,
  writeDataVersionFile,
  type CredentialCipherPort,
  type CredentialEnvelope,
} from "@astra-conductor/core/internal";
import { SqliteStorage } from "../src/platform/common/sqlite-storage.js";
import { createPolyQuotaUpgradePlan } from "../src/server/startup/polyquota-upgrader.js";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createMemoryCipher(available = true): CredentialCipherPort {
  const key = randomBytes(32);
  return {
    isAvailable: async () => available,
    encrypt: async plaintext => {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      return Buffer.concat([
        iv,
        cipher.update(plaintext, "utf8"),
        cipher.final(),
        cipher.getAuthTag(),
      ]);
    },
    decrypt: async ciphertext => {
      const buf = Buffer.from(ciphertext);
      const decipher = createDecipheriv("aes-256-gcm", key, buf.subarray(0, 12));
      decipher.setAuthTag(buf.subarray(-16));
      return {
        plaintext: Buffer.concat([
          decipher.update(buf.subarray(12, -16)),
          decipher.final(),
        ]).toString("utf8"),
        shouldReEncrypt: false,
      };
    },
  };
}

async function seedLegacyPolyQuotaProfile(
  dir: string,
  cipher: CredentialCipherPort,
): Promise<void> {
  const mainStorage = new SqliteStorage(path.join(dir, "polyquota.db"));
  mainStorage.accounts.save({
    id: "acc-codex",
    provider: "codex",
    offeringId: "codex",
    authMethod: "browser-oauth",
    stableIdentity: "codex-user-1",
    displayName: "codex@example.com",
    maskedIdentifier: "co***@example.com",
    enabled: true,
    credentialState: "available",
    publicMetadata: {},
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  });
  mainStorage.accounts.save({
    id: "acc-claude",
    provider: "claude",
    offeringId: "claude",
    authMethod: "browser-oauth",
    stableIdentity: "claude-user-1",
    displayName: "claude@example.com",
    maskedIdentifier: "cl***@example.com",
    enabled: true,
    credentialState: "available",
    publicMetadata: {},
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  });
  mainStorage.accounts.save({
    id: "acc-kimi",
    provider: "kimi",
    offeringId: "kimi-code-cn",
    authMethod: "device-code",
    stableIdentity: "kimi-user-1",
    displayName: "kimi@example.com",
    maskedIdentifier: "ki***@example.com",
    enabled: true,
    credentialState: "available",
    publicMetadata: {},
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  });

  const legacyEnvelope: CredentialEnvelope = {
    version: 1,
    accountId: "acc-codex",
    provider: "codex",
    authMethod: "browser-oauth",
    expiresAt: null,
    secrets: { accessToken: "secret-codex-token" },
  };
  mainStorage.credentials.save({
    accountId: "acc-codex",
    encryptionVersion: 1,
    ciphertext: await cipher.encrypt(JSON.stringify(legacyEnvelope)),
    updatedAt: "2026-01-01T00:00:00.000Z",
  });

  mainStorage.settings.save(
    "provider.kimi.deviceId",
    "kimi-device-keep-me",
    "2026-01-01T00:00:00.000Z",
  );
  mainStorage.settings.save(
    "codex.routes.1",
    { custom: true },
    "2026-01-01T00:00:00.000Z",
  );
  mainStorage.settings.save(
    "credentialSharing.accountProjections.v1",
    { "acc-codex": "stale" },
    "2026-01-01T00:00:00.000Z",
  );
  mainStorage.settings.save(
    "credentialSharing.privateSnapshot.vault-1",
    { at: "2026-01-01" },
    "2026-01-01T00:00:00.000Z",
  );
  mainStorage.close();

  const sharedDb = new SqliteStorage(path.join(dir, "shared-business.vault1.db"));
  sharedDb.accounts.save({
    id: "acc-glm-shared",
    provider: "glm",
    offeringId: "bigmodel-coding-plan",
    authMethod: "api-key",
    stableIdentity: "glm-shared-1",
    displayName: "glm",
    maskedIdentifier: "sk-***",
    enabled: true,
    credentialState: "available",
    publicMetadata: {},
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  });
  sharedDb.close();

  const sharingDir = path.join(dir, "credential-sharing");
  mkdirSync(sharingDir, { recursive: true });
  writeFileSync(
    path.join(sharingDir, "migration-state.json"),
    JSON.stringify(
      {
        formatVersion: 1,
        product: "polyquota",
        migrationState: "private",
        selectedBackend: "private",
        binding: {
          vaultDirectory: "C:/fake/vault",
          clientId: "polyquota-1",
          version: { vaultId: "v1", storageVersion: "s1", attemptId: "a1", keyId: "k1" },
          sourceWatermark: "w1",
          keyRef: "k1.key",
          recordCount: 1,
          accounts: [
            {
              id: "acc-codex",
              provider: "codex",
              maskedIdentifier: "co***@example.com",
              canRefresh: true,
              revision: "1",
            },
          ],
        },
      },
      null,
      2,
    ),
    "utf8",
  );
}

describe("PolyQuota startup upgrader", () => {
  it("upgrades polyquota.db, shared-business.*.db, private ciphertexts, settings, and migration-state while preserving provider.kimi.deviceId", async () => {
    const dir = createTempDir("pq-upgrade-full-");
    const cipher = createMemoryCipher(true);
    await seedLegacyPolyQuotaProfile(dir, cipher);

    const runner = new StartupUpgradeRunner(
      createPolyQuotaUpgradePlan({
        dataDir: dir,
        cipher,
        activate: async () => "ok",
      }),
    );

    const outcome = await runner.run({ emit: () => undefined });
    expect(outcome).toEqual({ kind: "ready", upgraded: true, activated: "ok" });

    // Verify data-version.json written
    const dv = readDataVersionFile(dir);
    expect(dv?.businessDataVersion).toBe(2);
    expect(dv?.pendingPrivateCredentialUpgrade).toBeUndefined();

    // Verify main DB upgraded & provider.kimi.deviceId preserved
    const mainDb = new SqliteStorage(path.join(dir, "polyquota.db"));
    expect(mainDb.accounts.get("acc-codex")).toMatchObject({
      provider: "openai",
      offeringId: "codex",
    });
    expect(mainDb.accounts.get("acc-claude")).toMatchObject({
      provider: "anthropic",
      offeringId: "claude-code",
    });
    expect(mainDb.accounts.get("acc-kimi")).toMatchObject({
      provider: "moonshot",
      offeringId: "kimi-code-cn",
    });
    expect(mainDb.settings.get("provider.kimi.deviceId")).toBe("kimi-device-keep-me");
    expect(mainDb.settings.get("codex.routes.1")).toBeNull();
    expect(mainDb.settings.get("openai.routes.1")).toEqual({ custom: true });
    expect(mainDb.settings.get("credentialSharing.accountProjections.v1")).toBeNull();
    expect(mainDb.settings.get("credentialSharing.privateSnapshot.vault-1")).toBeNull();

    // Verify private credential ciphertext re-encrypted to v2
    const enc = mainDb.credentials.get("acc-codex")!;
    const dec = JSON.parse(
      (await cipher.decrypt(enc.ciphertext)).plaintext,
    ) as CredentialEnvelope;
    expect(dec.provider).toBe("openai");
    expect(dec.dataVersion).toBe(2);
    mainDb.close();

    // Verify shared-business DB upgraded
    const sharedDb = new SqliteStorage(path.join(dir, "shared-business.vault1.db"));
    expect(sharedDb.accounts.get("acc-glm-shared")).toMatchObject({
      provider: "zai",
      offeringId: "bigmodel-coding-plan",
    });
    sharedDb.close();

    // Verify migration-state.json upgraded
    const mig = JSON.parse(
      readFileSync(path.join(dir, "credential-sharing", "migration-state.json"), "utf8"),
    ) as { binding: { accounts: Array<{ provider: string }> } };
    expect(mig.binding.accounts[0]!.provider).toBe("openai");

    // Second run is fast-path idle (upgraded: false)
    const runner2 = new StartupUpgradeRunner(
      createPolyQuotaUpgradePlan({
        dataDir: dir,
        cipher,
        activate: async () => "fast",
      }),
    );
    const outcome2 = await runner2.run({ emit: () => undefined });
    expect(outcome2).toEqual({ kind: "ready", upgraded: false, activated: "fast" });
  });

  it("defers private ciphertext upgrade when cipher is unavailable and completes it once desktop cipher is available", async () => {
    const dir = createTempDir("pq-upgrade-deferred-cipher-");
    const realCipher = createMemoryCipher(true);
    await seedLegacyPolyQuotaProfile(dir, realCipher);

    const unavailableCipher = createMemoryCipher(false);
    const run1 = await new StartupUpgradeRunner(
      createPolyQuotaUpgradePlan({
        dataDir: dir,
        cipher: unavailableCipher,
        activate: async () => "node-ok",
      }),
    ).run({ emit: () => undefined });
    expect(run1).toEqual({ kind: "ready", upgraded: true, activated: "node-ok" });
    expect(readDataVersionFile(dir)?.pendingPrivateCredentialUpgrade).toBe(true);

    // Desktop run with real cipher upgrades the pending private ciphertext and clears flag
    const run2 = await new StartupUpgradeRunner(
      createPolyQuotaUpgradePlan({
        dataDir: dir,
        cipher: realCipher,
        activate: async () => "desktop-ok",
      }),
    ).run({ emit: () => undefined });
    expect(run2).toEqual({ kind: "ready", upgraded: true, activated: "desktop-ok" });
    expect(readDataVersionFile(dir)?.pendingPrivateCredentialUpgrade).toBeUndefined();

    const db = new SqliteStorage(path.join(dir, "polyquota.db"));
    const dec = JSON.parse(
      (await realCipher.decrypt(db.credentials.get("acc-codex")!.ciphertext)).plaintext,
    ) as CredentialEnvelope;
    expect(dec.provider).toBe("openai");
    expect(dec.dataVersion).toBe(2);
    db.close();
  });

  it("rolls back DB and leaves data-version.json unwritten on UNIQUE(provider, stable_identity) collision", async () => {
    const dir = createTempDir("pq-upgrade-conflict-");
    const db = new SqliteStorage(path.join(dir, "polyquota.db"));
    db.accounts.save({
      id: "acc-ag",
      provider: "antigravity",
      offeringId: "antigravity",
      authMethod: "browser-oauth",
      stableIdentity: "same-google-sub",
      displayName: "a",
      maskedIdentifier: "a",
      enabled: true,
      credentialState: "available",
      publicMetadata: {},
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    db.accounts.save({
      id: "acc-gem",
      provider: "gemini",
      offeringId: "gemini-api-key",
      authMethod: "api-key",
      stableIdentity: "same-google-sub",
      displayName: "b",
      maskedIdentifier: "b",
      enabled: true,
      credentialState: "available",
      publicMetadata: {},
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    db.close();

    const outcome = await new StartupUpgradeRunner(
      createPolyQuotaUpgradePlan({
        dataDir: dir,
        activate: async () => "nope",
      }),
    ).run({ emit: () => undefined });

    expect(outcome.kind).toBe("failed");
    expect(existsSync(path.join(dir, "data-version.json"))).toBe(false);
    // Original rows preserved intact
    const raw = new Database(path.join(dir, "polyquota.db"), { readonly: true });
    const rows = raw
      .prepare("SELECT id, provider FROM accounts ORDER BY id")
      .all() as Array<{
      id: string;
      provider: string;
    }>;
    raw.close();
    expect(rows).toEqual([
      { id: "acc-ag", provider: "antigravity" },
      { id: "acc-gem", provider: "gemini" },
    ]);
  });

  it("blocks when businessDataVersion > 2 and blocks with zero local changes when shared Broker is offline/not-writable", async () => {
    const futureDir = createTempDir("pq-future-");
    writeDataVersionFile(futureDir, { businessDataVersion: 99 });
    const futureOutcome = await new StartupUpgradeRunner(
      createPolyQuotaUpgradePlan({ dataDir: futureDir, activate: async () => "nope" }),
    ).run({ emit: () => undefined });
    expect(futureOutcome.kind).toBe("blocked");
    if (futureOutcome.kind === "blocked") {
      expect(futureOutcome.status.error?.code).toBe("business-version-too-new");
    }

    const sharedDir = createTempDir("pq-shared-blocked-");
    const cipher = createMemoryCipher(true);
    await seedLegacyPolyQuotaProfile(sharedDir, cipher);
    const migPath = path.join(sharedDir, "credential-sharing", "migration-state.json");
    const mig = JSON.parse(readFileSync(migPath, "utf8")) as Record<string, unknown>;
    mig.selectedBackend = "shared";
    mig.migrationState = "shared";
    writeFileSync(migPath, JSON.stringify(mig, null, 2), "utf8");

    const offlineHost: BrokerHost = {
      localPackageDirectory: sharedDir,
      inspect: async () => ({
        installState: "installed",
        installedVersion: "0.3.0",
        installedApiLevel: "3",
        installationDirectory: sharedDir,
      }),
      install: async () => undefined,
      uninstall: async () => undefined,
      connect: async () => {
        throw new BrokerError("broker-disconnected");
      },
    };

    const blockedOutcome = await new StartupUpgradeRunner(
      createPolyQuotaUpgradePlan({
        dataDir: sharedDir,
        cipher,
        host: offlineHost,
        canSwitchToPrivate: true,
        activate: async () => "nope",
      }),
    ).run({ emit: () => undefined });
    expect(blockedOutcome.kind).toBe("blocked");
    if (blockedOutcome.kind === "blocked") {
      expect(blockedOutcome.status.error?.code).toBe("broker-not-writable");
      expect(blockedOutcome.status.error?.canSwitchToPrivate).toBe(true);
    }
    // Zero local changes!
    expect(existsSync(path.join(sharedDir, "data-version.json"))).toBe(false);
    const db = new SqliteStorage(path.join(sharedDir, "polyquota.db"));
    expect(db.accounts.get("acc-codex")?.provider).toBe("codex");
    db.close();
  });

  it("keeps PolyQuota Electron main.ts window-first without blocking setProxy(system) before createWindow", () => {
    const mainSource = readFileSync(
      path.resolve(import.meta.dirname, "../src/platform/electron/main.ts"),
      "utf8",
    );
    expect(mainSource).not.toMatch(/\.setProxy\(\{\s*mode:\s*"system"/);
    expect(mainSource).toContain("new StartupGateController");
    expect(mainSource).toContain("void startupGate.start();");
    const startGateIdx = mainSource.indexOf("void startupGate.start();");
    const createWinIdx = mainSource.indexOf("await createWindow();");
    expect(startGateIdx).toBeGreaterThan(-1);
    expect(createWinIdx).toBeGreaterThan(startGateIdx);
  });
});
