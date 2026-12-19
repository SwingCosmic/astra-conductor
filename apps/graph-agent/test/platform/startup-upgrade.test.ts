import { legacyModelState } from "../helpers/legacy-model-state.js";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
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
import { GraphBusinessDatabase } from "../../src/platform/business-database.js";
import { GraphStorage } from "../../src/platform/storage.js";
import { bundledModelPack, validateModelPack } from "../../src/server/models/pack.js";
import { createGraphAgentUpgradePlan } from "../../src/server/startup/graph-agent-upgrader.js";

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

function createMemoryCipher(): CredentialCipherPort {
  const key = randomBytes(32);
  return {
    isAvailable: async () => true,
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

function makeLegacyExternalPack() {
  const base = structuredClone(bundledModelPack().document);
  base.revision = "legacy-imported-pack-v1";
  let mutated = false;
  for (const file of base.files) {
    if (!Array.isArray(file.rateCards)) continue;
    for (const card of file.rateCards as Array<{ scope?: { providerId?: string } }>) {
      if (card.scope?.providerId === "openai") {
        card.scope.providerId = "codex";
        mutated = true;
      }
    }
    if (mutated) {
      const contents = {
        presets: file.presets,
        ...(file.families !== undefined && { families: file.families }),
        ...(file.templates !== undefined && { templates: file.templates }),
        ...(file.sources !== undefined && { sources: file.sources }),
        ...(file.rateCards !== undefined && { rateCards: file.rateCards }),
      };
      file.sha256 = createHash("sha256").update(JSON.stringify(contents)).digest("hex");
      break;
    }
  }
  base.manifest = base.files.map(f => ({ path: f.path, sha256: f.sha256 }));
  const digest = createHash("sha256").update(JSON.stringify(base)).digest("hex");
  return { document: base, digest };
}

async function seedLegacyGraphAgentProfile(
  dir: string,
  cipher: CredentialCipherPort,
): Promise<void> {
  const business = new GraphBusinessDatabase(dir);
  const db = business.db;
  try {
    db.prepare(
      `INSERT INTO accounts (account_id, provider_id, stable_identity, auth_method, offering_id, display_name, enabled, revision)
       VALUES (?, ?, ?, ?, ?, ?, 1, 1)`,
    ).run(
      "acc-gem-1",
      "gemini",
      "gem-stable-1",
      "api-key",
      "gemini-api-key",
      "Gemini Key",
    );
    db.prepare(
      `INSERT INTO accounts (account_id, provider_id, stable_identity, auth_method, offering_id, display_name, enabled, revision)
       VALUES (?, ?, ?, ?, ?, ?, 1, 1)`,
    ).run(
      "acc-claude-1",
      "claude",
      "claude-stable-1",
      "browser-oauth",
      "claude",
      "Claude Sub",
    );
    db.prepare(
      `INSERT INTO account_sources (source, account_id, observed_json) VALUES (?, ?, ?)`,
    ).run(
      "private",
      "acc-gem-1",
      JSON.stringify({
        provider: "gemini",
        offeringId: "gemini-api-key",
        maskedIdentifier: "AIza***",
        credentialState: "available",
        publicMetadata: { credentialBindingRevision: "default-gem-1" },
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      }),
    );

    const oldIdentity = createHash("sha256")
      .update(JSON.stringify(["gemini", "gem-stable-1", "acc-gem-1"]))
      .digest("hex");
    db.prepare(
      `INSERT INTO model_configs (id, provider_id, offering_id, upstream_model_id, account_id, account_identity, model_type, config_json)
       VALUES (1, 'gemini', 'gemini-api-key', 'gemini-2.5-pro', 'acc-gem-1', ?, 'text-llm', ?)`,
    ).run(
      oldIdentity,
      JSON.stringify({
        displayName: "Gemini 2.5 Pro",
        manual: { visibilityRef: "private", registeredAt: "2026-01-01T00:00:00.000Z" },
        shared: {
          updatedAt: "2026-01-01T00:00:00.000Z",
          revision: "r1",
          cardRefs: { default: ["card-custom-1", "rev-1"] },
        },
      }),
    );

    db.prepare(
      `INSERT INTO model_rate_cards (rate_card_id, revision, card_json) VALUES (?, ?, ?)`,
    ).run(
      "card-custom-1",
      "rev-1",
      JSON.stringify({
        rateCardId: "card-custom-1",
        revision: "rev-1",
        scope: { providerId: "gemini", offeringId: "gemini-api-key", operation: "chat" },
        currency: "USD",
        prices: [],
      }),
    );

    db.prepare(
      `INSERT INTO model_catalogs (visibility_ref, provider_id, offering_id, account_id, updated_at, sources_json, models_json)
       VALUES ('private', 'gemini', 'gemini-api-key', 'acc-gem-1', '2026-01-01T00:00:00.000Z', '{}', '[]')`,
    ).run();

    const legacyPack = makeLegacyExternalPack();
    db.prepare(
      `INSERT INTO model_packs (revision, schema_version, digest, content_json) VALUES (?, 2, ?, ?)`,
    ).run(
      legacyPack.document.revision,
      legacyPack.digest,
      JSON.stringify(legacyPack.document),
    );

    db.exec(`
      DROP TABLE model_state;
      ${legacyModelState(6)}
      INSERT INTO model_state(id, settings_revision, active_pack, selected_config_id, protocol, binding_revision)
      VALUES (1, '0', '$bundled', 1, 'gemini-generate-content', 'old-state-rev');
      DELETE FROM schema_migrations WHERE version = 7;
    `);

    db.prepare(
      `INSERT INTO business_cache (source, kind, entry_key, value_json) VALUES ('shared:v1', 'projection', 'k1', '{}')`,
    ).run();
  } finally {
    db.close();
  }

  // app-settings.json (must preserve provider.kimi.deviceId, migrate gemini.routes.1 -> google.routes.1)
  const appSettings = new GraphStorage(path.join(dir, "app-settings.json"), "settings");
  appSettings.settings.save(
    "provider.kimi.deviceId",
    "ga-kimi-device-42",
    "2026-01-01T00:00:00.000Z",
  );
  appSettings.settings.save(
    "gemini.routes.1",
    { baseUrl: "https://example.test" },
    "2026-01-01T00:00:00.000Z",
  );
  appSettings.close();

  // private-business.json with legacy credential (missing dataVersion)
  const legacyEnv: CredentialEnvelope = {
    version: 1,
    accountId: "acc-gem-1",
    provider: "gemini",
    authMethod: "api-key",
    expiresAt: null,
    secrets: { apiKey: "AIza-fake-test-key" },
  };
  writeFileSync(
    path.join(dir, "private-business.json"),
    JSON.stringify({
      version: 2,
      credentials: [
        {
          accountId: "acc-gem-1",
          encryptionVersion: 1,
          ciphertext: Buffer.from(
            await cipher.encrypt(JSON.stringify(legacyEnv)),
          ).toString("base64"),
          updatedAt: "2026-01-01T00:00:00.000Z",
          providerId: "gemini",
          accountIdentifier: "AIza***",
        },
      ],
    }),
    "utf8",
  );

  // migration-state.json
  const sharingDir = path.join(dir, "credential-sharing");
  mkdirSync(sharingDir, { recursive: true });
  writeFileSync(
    path.join(sharingDir, "migration-state.json"),
    JSON.stringify({
      formatVersion: 1,
      product: "graph-agent",
      migrationState: "private",
      selectedBackend: "private",
      binding: {
        vaultDirectory: "C:/fake/vault",
        clientId: "ga-1",
        version: { vaultId: "v1", storageVersion: "s1", attemptId: "a1", keyId: "k1" },
        sourceWatermark: "w1",
        keyRef: "k1.key",
        recordCount: 1,
        accounts: [
          {
            id: "acc-gem-1",
            provider: "gemini",
            maskedIdentifier: "AIza***",
            canRefresh: false,
            revision: "1",
          },
        ],
      },
    }),
    "utf8",
  );
}

describe("GraphAgent startup upgrader", () => {
  it("upgrades all SQLite tables, recomputes account_identity & binding revisions, updates packs/cards/settings/private creds, and preserves provider.kimi.deviceId", async () => {
    const dir = createTempDir("ga-upgrade-full-");
    const cipher = createMemoryCipher();
    await seedLegacyGraphAgentProfile(dir, cipher);

    const runner = new StartupUpgradeRunner(
      createGraphAgentUpgradePlan({
        directory: dir,
        cipher,
        hasPrivateStorage: true,
        activate: async () => "ga-ok",
      }),
    );

    const outcome = await runner.run({ emit: () => undefined });
    expect(outcome).toEqual({ kind: "ready", upgraded: true, activated: "ga-ok" });
    expect(readDataVersionFile(dir)?.businessDataVersion).toBe(2);

    const db = new Database(path.join(dir, "graph-agent.sqlite3"), { readonly: true });
    try {
      const accounts = db
        .prepare(
          "SELECT account_id, provider_id, offering_id FROM accounts ORDER BY account_id",
        )
        .all();
      expect(accounts).toEqual([
        {
          account_id: "acc-claude-1",
          provider_id: "anthropic",
          offering_id: "claude-code",
        },
        { account_id: "acc-gem-1", provider_id: "google", offering_id: "gemini-api-key" },
      ]);

      const cfg = db
        .prepare(
          "SELECT provider_id, offering_id, account_identity, config_json FROM model_configs WHERE id = 1",
        )
        .get() as {
        provider_id: string;
        offering_id: string;
        account_identity: string;
        config_json: string;
      };
      const expectedIdentity = createHash("sha256")
        .update(JSON.stringify(["google", "gem-stable-1", "acc-gem-1"]))
        .digest("hex");
      expect(cfg.provider_id).toBe("google");
      expect(cfg.offering_id).toBe("gemini-api-key");
      expect(cfg.account_identity).toBe(expectedIdentity);
      const parsedCfg = JSON.parse(cfg.config_json) as {
        manual: { visibilityRef: string };
        shared: { cardRefs: Record<string, [string, string]> };
      };
      expect(parsedCfg.manual.visibilityRef).toBe("private");
      expect(parsedCfg.shared.cardRefs.default).toEqual(["card-custom-1", "rev-1"]);

      const card = db
        .prepare(
          "SELECT card_json FROM model_rate_cards WHERE rate_card_id = 'card-custom-1'",
        )
        .get() as { card_json: string };
      expect(JSON.parse(card.card_json).scope).toMatchObject({
        providerId: "google",
        offeringId: "gemini-api-key",
      });

      const catalog = db
        .prepare("SELECT provider_id, offering_id FROM model_catalogs")
        .get() as { provider_id: string; offering_id: string } | undefined;
      expect(catalog).toBeUndefined();

      const pack = db
        .prepare(
          "SELECT digest, content_json FROM model_packs WHERE revision = 'legacy-imported-pack-v1'",
        )
        .get() as { digest: string; content_json: string };
      const validated = validateModelPack(JSON.parse(pack.content_json));
      expect(validated.digest).toBe(pack.digest);
      expect(
        [...validated.rates.values()].some(r => r.scope?.providerId === "codex"),
      ).toBe(false);

      const state = db
        .prepare(
          "SELECT selected_config_id, binding_revision FROM model_state WHERE id = 1",
        )
        .get() as { selected_config_id: number; binding_revision: string };
      expect(state.selected_config_id).toBe(1);
      expect(state.binding_revision).not.toBe("old-state-rev");

      const projections = db
        .prepare("SELECT COUNT(*) AS count FROM business_cache WHERE kind = 'projection'")
        .get() as { count: number };
      expect(projections.count).toBe(0);
    } finally {
      db.close();
    }

    // app-settings.json
    const settings = new GraphStorage(path.join(dir, "app-settings.json"), "settings");
    expect(settings.settings.get("provider.kimi.deviceId")).toBe("ga-kimi-device-42");
    expect(settings.settings.get("gemini.routes.1")).toBeNull();
    expect(settings.settings.get("google.routes.1")).toEqual({
      baseUrl: "https://example.test",
    });
    settings.close();

    // private-business.json outer & inner ciphertext upgraded to v2
    const privJson = JSON.parse(
      readFileSync(path.join(dir, "private-business.json"), "utf8"),
    ) as {
      credentials: Array<{ providerId: string; dataVersion: number; ciphertext: string }>;
    };
    expect(privJson.credentials[0]!.providerId).toBe("google");
    expect(privJson.credentials[0]!.dataVersion).toBe(2);
    const decrypted = JSON.parse(
      (await cipher.decrypt(Buffer.from(privJson.credentials[0]!.ciphertext, "base64")))
        .plaintext,
    ) as CredentialEnvelope;
    expect(decrypted.provider).toBe("google");
    expect(decrypted.dataVersion).toBe(2);

    // migration-state.json
    const mig = JSON.parse(
      readFileSync(path.join(dir, "credential-sharing", "migration-state.json"), "utf8"),
    ) as { binding: { accounts: Array<{ provider: string }> } };
    expect(mig.binding.accounts[0]!.provider).toBe("google");

    // Second startup is fast-path idle (upgraded: false)
    const run2 = await new StartupUpgradeRunner(
      createGraphAgentUpgradePlan({
        directory: dir,
        cipher,
        hasPrivateStorage: true,
        activate: async () => "fast",
      }),
    ).run({ emit: () => undefined });
    expect(run2).toEqual({ kind: "ready", upgraded: false, activated: "fast" });
  });

  it("blocks on businessDataVersion > 2 and blocks with canSwitchToPrivate=false in Web mode when Broker is not writable", async () => {
    const futureDir = createTempDir("ga-future-");
    writeDataVersionFile(futureDir, { businessDataVersion: 5 });
    const futureRes = await new StartupUpgradeRunner(
      createGraphAgentUpgradePlan({
        directory: futureDir,
        hasPrivateStorage: false,
        activate: async () => "nope",
      }),
    ).run({ emit: () => undefined });
    expect(futureRes.kind).toBe("blocked");
    if (futureRes.kind === "blocked") {
      expect(futureRes.status.error?.code).toBe("business-version-too-new");
    }

    const webDir = createTempDir("ga-web-blocked-");
    const cipher = createMemoryCipher();
    await seedLegacyGraphAgentProfile(webDir, cipher);
    const offlineHost: BrokerHost = {
      localPackageDirectory: webDir,
      inspect: async () => ({
        installState: "installed",
        installedVersion: "0.3.0",
        installedApiLevel: "3",
        installationDirectory: webDir,
      }),
      install: async () => undefined,
      uninstall: async () => undefined,
      connect: async () => {
        throw new BrokerError("forbidden");
      },
    };
    const webRes = await new StartupUpgradeRunner(
      createGraphAgentUpgradePlan({
        directory: webDir,
        host: offlineHost,
        brokerBinding: { vaultDirectory: webDir, clientId: "web-client" },
        hasPrivateStorage: false,
        activate: async () => "nope",
      }),
    ).run({ emit: () => undefined });
    expect(webRes.kind).toBe("blocked");
    if (webRes.kind === "blocked") {
      expect(webRes.status.error?.code).toBe("broker-not-writable");
      expect(webRes.status.error?.canSwitchToPrivate).toBe(false);
    }
    expect(existsSync(path.join(webDir, "data-version.json"))).toBe(false);
  });

  it("opens a v7 database whose model_state has retired test-binding columns without error", async () => {
    const dir = createTempDir("ga-v7-upgrade-");
    const db = new GraphBusinessDatabase(dir);
    db.db.close();

    const res = await new StartupUpgradeRunner(
      createGraphAgentUpgradePlan({
        directory: dir,
        hasPrivateStorage: true,
        activate: async () => "ready",
      }),
    ).run({ emit: () => undefined });
    expect(res.kind).toBe("ready");
  });
});
