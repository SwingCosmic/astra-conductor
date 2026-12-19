import { randomUUID } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import {
  BrokerError,
  SharedBrokerClient,
  object,
  requireValue,
} from "@astra-conductor/credentials";
import type { BrokerHost } from "@astra-conductor/credentials/host/windows";
import {
  AppError,
  CURRENT_BUSINESS_DATA_VERSION,
  CURRENT_CREDENTIAL_DATA_VERSION,
  CoreServices,
  MemoryStorage,
  ProviderRegistry,
  ServiceRegistry,
  canonicalizeOfferingId,
  canonicalizeProviderId,
  createProviderContributions,
  hasPolyQuotaBusinessFiles,
  isLegacyRouteSettingKey,
  parseCredentialDataVersion,
  probeBrokerWriteAccess,
  probeMigrationStateUpgrade,
  probeSharedCredentialsForUpgrade,
  readSharedModeSelection,
  resolveBusinessDataVersion,
  silentLogger,
  upgradeMigrationStateFile,
  upgradeSharedBrokerCredentials,
  writeDataVersionFile,
  type BackupFileEntry,
  type CredentialCipherPort,
  type CredentialEnvelope,
  type StartupUpgradePlan,
  type UpgradeProbeResult,
} from "@astra-conductor/core/internal";
import type { CredentialDescription } from "@astra-conductor/credentials";

export interface PolyQuotaUpgraderOptions<TActivated> {
  readonly dataDir: string;
  readonly nativeBinding?: string;
  readonly cipher?: CredentialCipherPort;
  readonly host?: BrokerHost;
  readonly canSwitchToPrivate?: boolean;
  readonly requireSharedBrokerOnline?: boolean;
  readonly now?: () => Date;
  readonly activate: () => Promise<TActivated>;
}

interface PolyQuotaAccountRow {
  id: string;
  provider: string;
  offering_id: string | null;
  stable_identity: string;
}

interface PolyQuotaSettingRow {
  key: string;
  value_json: string;
  updated_at: string;
}

interface PolyQuotaCredentialRow {
  account_id: string;
  encryption_version: number;
  ciphertext: Buffer;
  updated_at: string;
}

interface DbUpgradePlan {
  readonly dbPath: string;
  readonly relativeName: string;
  readonly accountUpdates: ReadonlyArray<{
    readonly id: string;
    readonly nextProvider: string;
    readonly nextOfferingId: string | null;
  }>;
  readonly settingActions: ReadonlyArray<
    | {
        readonly kind: "rename";
        readonly oldKey: string;
        readonly nextKey: string;
        readonly valueJson: string;
        readonly updatedAt: string;
      }
    | { readonly kind: "delete"; readonly key: string }
  >;
  readonly allAccountsAfter: ReadonlyArray<{
    readonly id: string;
    readonly provider: string;
    readonly stableIdentity: string;
  }>;
}

interface PrivateCredentialUpgradeTarget {
  readonly accountId: string;
  readonly encryptionVersion: number;
  readonly envelope: CredentialEnvelope;
}

function createStaticProviderRegistry(): ProviderRegistry {
  const unavailable = async (): Promise<never> => {
    throw new AppError("validation", "Not available during startup upgrade");
  };
  const services = new ServiceRegistry()
    .value(CoreServices.storage, new MemoryStorage())
    .value(CoreServices.http, { fetch: unavailable })
    .value(CoreServices.clock, { now: () => new Date() })
    .value(CoreServices.files, { readText: unavailable })
    .value(CoreServices.environment, { homeDirectory: () => "", env: () => undefined })
    .value(CoreServices.callbackServer, { start: unavailable })
    .value(CoreServices.authorization, { present: async () => "awaiting-user" })
    .value(CoreServices.logger, silentLogger)
    .value(CoreServices.vault, {
      load: unavailable,
      save: unavailable,
      saveAccount: unavailable,
    });
  return new ProviderRegistry(createProviderContributions(services));
}

function listPolyQuotaDatabases(
  dataDir: string,
): Array<{ dbPath: string; relativeName: string }> {
  if (!existsSync(dataDir)) return [];
  const result: Array<{ dbPath: string; relativeName: string }> = [];
  const mainDb = path.join(dataDir, "polyquota.db");
  if (existsSync(mainDb)) {
    result.push({ dbPath: mainDb, relativeName: "polyquota.db" });
  }
  const sharedDbs = readdirSync(dataDir)
    .filter(entry => entry.startsWith("shared-business.") && entry.endsWith(".db"))
    .sort();
  for (const name of sharedDbs) {
    result.push({ dbPath: path.join(dataDir, name), relativeName: name });
  }
  return result;
}

function hasTable(db: Database.Database, tableName: string): boolean {
  const row = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(tableName);
  return Boolean(row);
}

function hasColumn(
  db: Database.Database,
  tableName: string,
  columnName: string,
): boolean {
  const columns = db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{
    name: string;
  }>;
  return columns.some(c => c.name === columnName);
}

function inspectDatabase(
  dbPath: string,
  relativeName: string,
  nativeBinding?: string,
): DbUpgradePlan {
  const db = new Database(dbPath, { readonly: true, nativeBinding });
  try {
    const accountUpdates: Array<{
      id: string;
      nextProvider: string;
      nextOfferingId: string | null;
    }> = [];
    const allAccountsAfter: Array<{
      id: string;
      provider: string;
      stableIdentity: string;
    }> = [];

    if (hasTable(db, "accounts")) {
      const hasOffering = hasColumn(db, "accounts", "offering_id");
      const rows = db
        .prepare(
          hasOffering
            ? "SELECT id, provider, offering_id, stable_identity FROM accounts ORDER BY id"
            : "SELECT id, provider, NULL AS offering_id, stable_identity FROM accounts ORDER BY id",
        )
        .all() as PolyQuotaAccountRow[];
      for (const row of rows) {
        const nextProvider = canonicalizeProviderId(row.provider);
        const nextOfferingId =
          row.offering_id !== null ? canonicalizeOfferingId(row.offering_id) : null;
        allAccountsAfter.push({
          id: row.id,
          provider: nextProvider,
          stableIdentity: row.stable_identity,
        });
        if (nextProvider !== row.provider || nextOfferingId !== row.offering_id) {
          accountUpdates.push({ id: row.id, nextProvider, nextOfferingId });
        }
      }
    }

    const settingActions: Array<
      | {
          kind: "rename";
          oldKey: string;
          nextKey: string;
          valueJson: string;
          updatedAt: string;
        }
      | { kind: "delete"; key: string }
    > = [];
    if (hasTable(db, "settings")) {
      const rows = db
        .prepare("SELECT key, value_json, updated_at FROM settings ORDER BY key")
        .all() as PolyQuotaSettingRow[];
      for (const row of rows) {
        if (row.key === "provider.kimi.deviceId") {
          continue;
        }
        if (
          row.key === "credentialSharing.accountProjections.v1" ||
          row.key.startsWith("credentialSharing.privateSnapshot.")
        ) {
          settingActions.push({ kind: "delete", key: row.key });
          continue;
        }
        const routeRename = isLegacyRouteSettingKey(row.key);
        if (routeRename) {
          settingActions.push({
            kind: "rename",
            oldKey: row.key,
            nextKey: routeRename.nextKey,
            valueJson: row.value_json,
            updatedAt: row.updated_at,
          });
        }
      }
    }

    return {
      dbPath,
      relativeName,
      accountUpdates,
      settingActions,
      allAccountsAfter,
    };
  } finally {
    db.close();
  }
}

async function inspectPrivateCredentials(
  mainDbPath: string,
  cipher: CredentialCipherPort | undefined,
  cipherAvailable: boolean,
  nativeBinding?: string,
): Promise<{
  readonly targets: readonly PrivateCredentialUpgradeTarget[];
  readonly pendingWithoutCipher: boolean;
}> {
  if (!existsSync(mainDbPath)) {
    return { targets: [], pendingWithoutCipher: false };
  }
  const db = new Database(mainDbPath, { readonly: true, nativeBinding });
  let rows: PolyQuotaCredentialRow[] = [];
  try {
    if (!hasTable(db, "credentials")) {
      return { targets: [], pendingWithoutCipher: false };
    }
    rows = db
      .prepare(
        "SELECT account_id, encryption_version, ciphertext, updated_at FROM credentials ORDER BY account_id",
      )
      .all() as PolyQuotaCredentialRow[];
  } finally {
    db.close();
  }

  if (rows.length === 0) {
    return { targets: [], pendingWithoutCipher: false };
  }
  if (!cipher || !cipherAvailable) {
    return { targets: [], pendingWithoutCipher: true };
  }

  const targets: PrivateCredentialUpgradeTarget[] = [];
  for (const row of rows) {
    const decrypted = await cipher.decrypt(new Uint8Array(row.ciphertext));
    const envelope = JSON.parse(decrypted.plaintext) as CredentialEnvelope;
    const version = parseCredentialDataVersion(envelope.dataVersion);
    const nextProvider = canonicalizeProviderId(envelope.provider);
    if (version < CURRENT_CREDENTIAL_DATA_VERSION || nextProvider !== envelope.provider) {
      targets.push({
        accountId: row.account_id,
        encryptionVersion: row.encryption_version,
        envelope: {
          ...envelope,
          provider: nextProvider,
          dataVersion: CURRENT_CREDENTIAL_DATA_VERSION,
        },
      });
    }
  }
  return { targets, pendingWithoutCipher: false };
}

async function connectSharedBroker(
  host: BrokerHost,
  vaultDirectory: string,
  clientId: string,
): Promise<SharedBrokerClient> {
  const installation = await host.inspect();
  if (installation.installState !== "installed") {
    throw new BrokerError(
      installation.installState === "incompatible"
        ? "component-incompatible"
        : "component-not-installed",
    );
  }
  const instanceId = randomUUID();
  const client = new SharedBrokerClient(async () => {
    const connection = await host.connect(vaultDirectory, clientId, instanceId, {
      existingGrantOnly: true,
    });
    try {
      const status = object(await connection.call("status"));
      requireValue(status.ownership === "broker", "sharing-not-active");
      return connection;
    } catch (error) {
      connection.close();
      throw error;
    }
  });
  try {
    await client.getSharingState();
    return client;
  } catch (error) {
    client.close();
    throw error;
  }
}

export function createPolyQuotaUpgradePlan<TActivated>(
  options: PolyQuotaUpgraderOptions<TActivated>,
): StartupUpgradePlan<TActivated> {
  const now = options.now ?? (() => new Date());
  const providers = createStaticProviderRegistry();

  let dbPlans: DbUpgradePlan[] = [];
  let migrationStatePath = path.join(
    options.dataDir,
    "credential-sharing",
    "migration-state.json",
  );
  let migrationStateNeedsUpgrade = false;
  let privateTargets: readonly PrivateCredentialUpgradeTarget[] = [];
  let pendingPrivateWithoutCipher = false;
  let brokerClient: SharedBrokerClient | null = null;
  let brokerTargets: readonly CredentialDescription[] = [];

  const closeBroker = (): void => {
    if (brokerClient) {
      brokerClient.close();
      brokerClient = null;
    }
  };

  return {
    backupsRootDir: path.join(options.dataDir, "backups"),
    targetBusinessVersion: CURRENT_BUSINESS_DATA_VERSION,
    targetCredentialVersion: CURRENT_CREDENTIAL_DATA_VERSION,
    now,
    checkpointSqlite(dbPath: string): void {
      if (!existsSync(dbPath)) return;
      const db = new Database(dbPath, { nativeBinding: options.nativeBinding });
      try {
        db.pragma("wal_checkpoint(TRUNCATE)");
      } finally {
        db.close();
      }
    },
    async probe(): Promise<UpgradeProbeResult> {
      closeBroker();
      dbPlans = [];
      migrationStateNeedsUpgrade = false;
      privateTargets = [];
      pendingPrivateWithoutCipher = false;
      brokerTargets = [];

      const resolved = resolveBusinessDataVersion(options.dataDir, {
        hasExistingBusinessData: () => hasPolyQuotaBusinessFiles(options.dataDir),
        now,
      });

      const cipherAvailable = options.cipher ? await options.cipher.isAvailable() : false;
      const canSwitchToPrivate = options.canSwitchToPrivate ?? cipherAvailable;
      const dbs = listPolyQuotaDatabases(options.dataDir);
      migrationStatePath = path.join(
        options.dataDir,
        "credential-sharing",
        "migration-state.json",
      );

      let businessItems = 0;
      if (resolved.version < CURRENT_BUSINESS_DATA_VERSION) {
        for (const { dbPath, relativeName } of dbs) {
          const plan = inspectDatabase(dbPath, relativeName, options.nativeBinding);
          dbPlans.push(plan);
          businessItems += plan.accountUpdates.length + plan.settingActions.length;
        }
        const migProbe = probeMigrationStateUpgrade(migrationStatePath);
        migrationStateNeedsUpgrade = migProbe.needsUpgrade;
        if (migrationStateNeedsUpgrade) {
          businessItems += 1;
        }
      }

      let credentialItems = 0;
      if (
        resolved.version < CURRENT_BUSINESS_DATA_VERSION ||
        resolved.pendingPrivateCredentialUpgrade
      ) {
        const mainDbPath = path.join(options.dataDir, "polyquota.db");
        const priv = await inspectPrivateCredentials(
          mainDbPath,
          options.cipher,
          cipherAvailable,
          options.nativeBinding,
        );
        privateTargets = priv.targets;
        pendingPrivateWithoutCipher = priv.pendingWithoutCipher;
        credentialItems += privateTargets.length;
      }

      // Track 2: Shared Broker credentials (subscription usage only for PolyQuota).
      const sharedMode = readSharedModeSelection(
        path.join(options.dataDir, "credential-sharing"),
        "polyquota",
      );
      if (
        sharedMode.selectedBackend === "shared" &&
        sharedMode.vaultDirectory &&
        sharedMode.clientId &&
        options.host
      ) {
        try {
          brokerClient = await connectSharedBroker(
            options.host,
            sharedMode.vaultDirectory,
            sharedMode.clientId,
          );
          const sharedProbe = await probeSharedCredentialsForUpgrade(brokerClient, {
            providers,
            usageOnly: true,
            includeCustomProviders: false,
          });
          brokerTargets = sharedProbe.upgradeTargets;
          credentialItems += brokerTargets.length;

          const writeCandidate =
            brokerTargets[0] ??
            (resolved.version < CURRENT_BUSINESS_DATA_VERSION
              ? sharedProbe.recognized[0]
              : undefined);
          if (writeCandidate) {
            const writeCheck = await probeBrokerWriteAccess(brokerClient, writeCandidate);
            if (!writeCheck.writable) {
              closeBroker();
              return {
                businessDataVersion: resolved.version,
                businessItems,
                credentialItems,
                backupFiles: [],
                blocked: {
                  code: "broker-not-writable",
                  message: canSwitchToPrivate
                    ? "当前使用共享凭据存储，但 Broker 不可写（离线或缺少写入权限）。本地数据未作任何改动；请授予可写权限后重试，或切换回内置私有存储。"
                    : "当前使用共享凭据存储，但 Broker 不可写（离线或缺少写入权限）。本地数据未作任何改动；请授予可写权限后重试。",
                  retryable: true,
                  canSwitchToPrivate,
                },
              };
            }
          }
          if (brokerTargets.length === 0) {
            closeBroker();
          }
        } catch {
          closeBroker();
          const shouldBlock =
            resolved.version < CURRENT_BUSINESS_DATA_VERSION ||
            options.requireSharedBrokerOnline === true ||
            existsSync(sharedMode.vaultDirectory);
          if (shouldBlock) {
            return {
              businessDataVersion: resolved.version,
              businessItems,
              credentialItems,
              backupFiles: [],
              blocked: {
                code: "broker-not-writable",
                message: canSwitchToPrivate
                  ? "当前使用共享凭据存储，但无法连接到可写的 Broker 服务。本地数据未作任何改动；请启动并恢复 Broker 写权限后重试，或切换回内置私有存储。"
                  : "当前使用共享凭据存储，但无法连接到可写的 Broker 服务。本地数据未作任何改动；请启动并恢复 Broker 写权限后重试。",
                retryable: true,
                canSwitchToPrivate,
              },
            };
          }
        }
      }

      const backupFiles: BackupFileEntry[] = [];
      for (const { dbPath, relativeName } of dbs) {
        backupFiles.push({ sourcePath: dbPath, relativeName, isSqlite: true });
      }
      if (existsSync(migrationStatePath)) {
        backupFiles.push({
          sourcePath: migrationStatePath,
          relativeName: path.join("credential-sharing", "migration-state.json"),
        });
      }
      const dataVersionPath = path.join(options.dataDir, "data-version.json");
      backupFiles.push({
        sourcePath: dataVersionPath,
        relativeName: "data-version.json",
      });

      const needsSilentBusinessStamp =
        resolved.version < CURRENT_BUSINESS_DATA_VERSION ||
        (resolved.pendingPrivateCredentialUpgrade && !pendingPrivateWithoutCipher);

      return {
        businessDataVersion: resolved.version,
        businessItems,
        credentialItems,
        backupFiles,
        needsSilentBusinessStamp,
      };
    },
    async runLocalUpgrade(ctx): Promise<void> {
      // 1. Pre-compute re-encrypted private credentials in memory before touching SQLite.
      const reencryptedPrivate: Array<{
        accountId: string;
        encryptionVersion: number;
        ciphertext: Buffer;
        updatedAt: string;
      }> = [];
      if (privateTargets.length > 0) {
        if (!options.cipher) {
          throw new AppError(
            "secure-storage",
            "系统安全存储不可用，无法升级私有凭据密文",
          );
        }
        const timestamp = now().toISOString();
        for (let i = 0; i < privateTargets.length; i++) {
          const item = privateTargets[i]!;
          const encrypted = await options.cipher.encrypt(JSON.stringify(item.envelope));
          reencryptedPrivate.push({
            accountId: item.accountId,
            encryptionVersion: item.encryptionVersion,
            ciphertext: Buffer.from(encrypted),
            updatedAt: timestamp,
          });
          ctx.reportProgress(`正在升级私有凭据 (${i + 1}/${privateTargets.length})`, 1);
        }
      }

      // 2. Pre-check UNIQUE(provider, stable_identity) across every DB before mutating.
      for (const plan of dbPlans) {
        const seen = new Set<string>();
        for (const account of plan.allAccountsAfter) {
          const key = JSON.stringify([account.provider, account.stableIdentity]);
          if (seen.has(key)) {
            throw new AppError(
              "conflict",
              `升级 ${plan.relativeName} 账号表时检测到唯一键冲突（${account.provider}）`,
            );
          }
          seen.add(key);
        }
      }

      // 3. Apply each SQLite DB in a single atomic BEGIN IMMEDIATE transaction.
      const timestamp = now().toISOString();
      const mainDbPath = path.join(options.dataDir, "polyquota.db");
      const appliedMainDb = new Set<string>();

      for (const plan of dbPlans) {
        const needsCredentialsWrite =
          plan.dbPath === mainDbPath && reencryptedPrivate.length > 0;
        if (
          plan.accountUpdates.length === 0 &&
          plan.settingActions.length === 0 &&
          !needsCredentialsWrite
        ) {
          continue;
        }
        appliedMainDb.add(plan.dbPath);
        const db = new Database(plan.dbPath, { nativeBinding: options.nativeBinding });
        try {
          db.pragma("foreign_keys = ON");
          db.pragma("busy_timeout = 2500");
          const hasOffering = hasColumn(db, "accounts", "offering_id");
          const updateAccountWithOffering = hasOffering
            ? db.prepare(
                "UPDATE accounts SET provider = ?, offering_id = ?, updated_at = ? WHERE id = ?",
              )
            : db.prepare("UPDATE accounts SET provider = ?, updated_at = ? WHERE id = ?");
          const getSetting = db.prepare("SELECT 1 FROM settings WHERE key = ?");
          const insertSetting = db.prepare(
            "INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)",
          );
          const deleteSetting = db.prepare("DELETE FROM settings WHERE key = ?");
          const updateCredential = db.prepare(
            "UPDATE credentials SET encryption_version = ?, ciphertext = ?, updated_at = ? WHERE account_id = ?",
          );

          const commitTx = db.transaction(() => {
            for (const item of plan.accountUpdates) {
              if (hasOffering) {
                updateAccountWithOffering.run(
                  item.nextProvider,
                  item.nextOfferingId,
                  timestamp,
                  item.id,
                );
              } else {
                updateAccountWithOffering.run(item.nextProvider, timestamp, item.id);
              }
            }
            for (const action of plan.settingActions) {
              if (action.kind === "delete") {
                deleteSetting.run(action.key);
              } else {
                const exists = getSetting.get(action.nextKey);
                if (!exists) {
                  insertSetting.run(action.nextKey, action.valueJson, action.updatedAt);
                }
                deleteSetting.run(action.oldKey);
              }
            }
            if (needsCredentialsWrite) {
              for (const cred of reencryptedPrivate) {
                updateCredential.run(
                  cred.encryptionVersion,
                  cred.ciphertext,
                  cred.updatedAt,
                  cred.accountId,
                );
              }
            }
          });
          commitTx.immediate();
        } finally {
          db.close();
        }

        for (let i = 0; i < plan.accountUpdates.length; i++) {
          ctx.reportProgress(
            `正在升级 ${plan.relativeName} 账号 (${i + 1}/${plan.accountUpdates.length})`,
            1,
          );
        }
        for (let i = 0; i < plan.settingActions.length; i++) {
          ctx.reportProgress(
            `正在升级 ${plan.relativeName} 设置 (${i + 1}/${plan.settingActions.length})`,
            1,
          );
        }
      }

      // Case: businessDataVersion was already 2, only pendingPrivateCredentialUpgrade ran.
      if (reencryptedPrivate.length > 0 && !appliedMainDb.has(mainDbPath)) {
        const db = new Database(mainDbPath, { nativeBinding: options.nativeBinding });
        try {
          db.pragma("foreign_keys = ON");
          db.pragma("busy_timeout = 2500");
          const updateCredential = db.prepare(
            "UPDATE credentials SET encryption_version = ?, ciphertext = ?, updated_at = ? WHERE account_id = ?",
          );
          const commitTx = db.transaction(() => {
            for (const cred of reencryptedPrivate) {
              updateCredential.run(
                cred.encryptionVersion,
                cred.ciphertext,
                cred.updatedAt,
                cred.accountId,
              );
            }
          });
          commitTx.immediate();
        } finally {
          db.close();
        }
      }

      // 4. Upgrade migration-state.json if needed.
      if (migrationStateNeedsUpgrade) {
        upgradeMigrationStateFile(migrationStatePath);
        ctx.reportProgress("正在升级凭据共享状态…", 1);
      }
    },
    async runBrokerUpgrade(ctx): Promise<void> {
      try {
        if (!brokerClient || brokerTargets.length === 0) return;
        await upgradeSharedBrokerCredentials(brokerClient, brokerTargets, {
          providers,
          onProgress: label => ctx.reportProgress(label, 1),
        });
      } finally {
        closeBroker();
      }
    },
    finalizeBusinessVersion(): void {
      writeDataVersionFile(
        options.dataDir,
        {
          businessDataVersion: CURRENT_BUSINESS_DATA_VERSION,
          ...(pendingPrivateWithoutCipher
            ? { pendingPrivateCredentialUpgrade: true }
            : {}),
        },
        now,
      );
    },
    stampSilentBusinessVersion(): void {
      writeDataVersionFile(
        options.dataDir,
        {
          businessDataVersion: CURRENT_BUSINESS_DATA_VERSION,
          ...(pendingPrivateWithoutCipher
            ? { pendingPrivateCredentialUpgrade: true }
            : {}),
        },
        now,
      );
    },
    async activate(): Promise<TActivated> {
      closeBroker();
      return options.activate();
    },
  };
}
