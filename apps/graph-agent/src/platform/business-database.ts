import Database from "better-sqlite3";
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  AppError,
  MemoryStorage,
  isMinimalAccountProjection,
  type Account,
  type StoragePort,
} from "@astra-conductor/core/internal";
import { GraphStorage } from "./storage.js";
import {
  BUNDLED_PACK_TOKEN,
  GraphModelRepository,
  compactConfigDocument,
  isConfigEmpty,
  modelSchema,
  type ModelConfigDocument,
  type StoredOverrideLayer,
} from "../server/models/repository.js";
import {
  bundledModelPack,
  migrateLegacyModelPackJson,
  migrateLegacyRateCardJson,
} from "../server/models/pack.js";
import type {
  EndpointProtocol,
  ModelFacts,
  ModelParameters,
  ModelRoute,
  ModelType,
} from "@astra-conductor/contract/common";

const accountSchema = `
CREATE TABLE accounts (
  account_id TEXT PRIMARY KEY, provider_id TEXT NOT NULL, stable_identity TEXT NOT NULL,
  auth_method TEXT NOT NULL, offering_id TEXT, display_name TEXT NOT NULL, enabled INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX accounts_provider ON accounts(provider_id,offering_id);
CREATE TABLE account_sources (
  source TEXT NOT NULL, account_id TEXT NOT NULL REFERENCES accounts(account_id),
  observed_json TEXT NOT NULL, PRIMARY KEY(source, account_id)
);
CREATE TABLE business_cache (
  source TEXT NOT NULL, kind TEXT NOT NULL, entry_key TEXT NOT NULL, value_json TEXT NOT NULL,
  PRIMARY KEY(source,kind,entry_key)
);
CREATE TABLE custom_providers (
  provider_id TEXT PRIMARY KEY, name TEXT NOT NULL, icon TEXT, offerings_json TEXT NOT NULL,
  revision INTEGER NOT NULL, operation_id TEXT UNIQUE NOT NULL, creation_hash TEXT NOT NULL
);`;

const customProviderTemplateSchema = `
ALTER TABLE custom_providers ADD COLUMN template_kind TEXT NOT NULL DEFAULT 'generic'
  CHECK(template_kind IN ('generic','new-api'));`;
const familyCatalogSchema = `
ALTER TABLE custom_providers ADD COLUMN family_policies_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE model_catalogs RENAME TO legacy_model_catalogs;
CREATE TABLE model_catalogs (
  visibility_ref TEXT NOT NULL, provider_id TEXT NOT NULL, offering_id TEXT NOT NULL,
  account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
  protocol_family_id TEXT NOT NULL, family_binding_revision TEXT NOT NULL,
  retrieved_at TEXT NOT NULL,catalog_revision TEXT NOT NULL,entries_json TEXT NOT NULL,
  PRIMARY KEY(visibility_ref,provider_id,offering_id,account_id,protocol_family_id,family_binding_revision)
);`;

const enumNamingMigrationSchema = `
CREATE TABLE model_state_next (
  id INTEGER PRIMARY KEY CHECK(id=1),
  settings_revision TEXT NOT NULL,
  active_pack TEXT NOT NULL,
  previous_pack TEXT,
  selected_config_id INTEGER REFERENCES model_configs(id) ON DELETE SET NULL,
  operation_id TEXT,
  profile_id TEXT,
  binding_revision TEXT
);
INSERT INTO model_state_next
  SELECT id,settings_revision,active_pack,previous_pack,selected_config_id,operation_id,profile_id,binding_revision
  FROM model_state;
DROP TABLE model_state;
ALTER TABLE model_state_next RENAME TO model_state;`;

function migrateLegacyEnumDocuments(db: Database.Database) {
  // 1. Detach bundled preset pack from SQLite (read directly from packaged resource);
  //    migrate any remaining user-imported packs in model_packs to the new enum schema.
  const bundledRevision = bundledModelPack().document.revision;
  db.prepare("UPDATE model_state SET active_pack=? WHERE id=1 AND active_pack=?").run(
    BUNDLED_PACK_TOKEN,
    bundledRevision,
  );
  db.prepare("UPDATE model_state SET previous_pack=? WHERE id=1 AND previous_pack=?").run(
    BUNDLED_PACK_TOKEN,
    bundledRevision,
  );
  db.prepare("DELETE FROM model_packs WHERE revision=?").run(bundledRevision);

  const packs = db.prepare("SELECT revision,content_json FROM model_packs").all() as {
    revision: string;
    content_json: string;
  }[];
  const updatePack = db.prepare(
    "UPDATE model_packs SET digest=?,content_json=? WHERE revision=?",
  );
  for (const row of packs) {
    const migrated = migrateLegacyModelPackJson(JSON.parse(row.content_json));
    if (migrated) {
      updatePack.run(migrated.digest, JSON.stringify(migrated.document), row.revision);
    }
  }

  // 2. Migrate model_rate_cards (scope.operationId -> operation, planId -> planKey, protocolRouteId -> protocol)
  const cards = db
    .prepare("SELECT rate_card_id,revision,card_json FROM model_rate_cards")
    .all() as { rate_card_id: string; revision: string; card_json: string }[];
  const updateCard = db.prepare(
    "UPDATE model_rate_cards SET card_json=? WHERE rate_card_id=? AND revision=?",
  );
  for (const row of cards) {
    const migrated = migrateLegacyRateCardJson(JSON.parse(row.card_json));
    if (migrated.changed) {
      updateCard.run(JSON.stringify(migrated.card), row.rate_card_id, row.revision);
    }
  }

  // 3. Migrate custom_providers offerings_json (protocolRouteId -> protocol, protocolFamilyId -> protocolFamily)
  const providers = db
    .prepare("SELECT provider_id,offerings_json FROM custom_providers")
    .all() as {
    provider_id: string;
    offerings_json: string;
  }[];
  const updateProvider = db.prepare(
    "UPDATE custom_providers SET offerings_json=? WHERE provider_id=?",
  );
  for (const row of providers) {
    const offerings = JSON.parse(row.offerings_json) as {
      routes: Record<string, unknown>[];
    }[];
    let changed = false;
    for (const offering of offerings) {
      for (const route of offering.routes ?? []) {
        if ("protocolRouteId" in route) {
          if (!("protocol" in route)) route.protocol = route.protocolRouteId;
          delete route.protocolRouteId;
          changed = true;
        }
        if ("protocolFamilyId" in route) {
          if (!("protocolFamily" in route)) route.protocolFamily = route.protocolFamilyId;
          delete route.protocolFamilyId;
          changed = true;
        }
      }
    }
    if (changed) updateProvider.run(JSON.stringify(offerings), row.provider_id);
  }
}

function freezeLegacyChatFields(db: Database.Database) {
  const rows = db
    .prepare("SELECT provider_id,offerings_json FROM custom_providers")
    .all() as {
    provider_id: string;
    offerings_json: string;
  }[];
  const update = db.prepare(
    "UPDATE custom_providers SET offerings_json=? WHERE provider_id=?",
  );
  for (const row of rows) {
    const offerings = JSON.parse(row.offerings_json) as {
      routes: (ModelRoute & { protocolRouteId?: string })[];
    }[];
    let changed = false;
    for (const offering of offerings)
      for (const route of offering.routes) {
        const protocol = route.protocol ?? route.protocolRouteId;
        if (protocol !== "openai-chat" || route.chatOutputLimitField) continue;
        route.chatOutputLimitField =
          new URL(route.baseUrl).hostname === "api.deepseek.com"
            ? "max_tokens"
            : "max_completion_tokens";
        changed = true;
      }
    if (changed) update.run(JSON.stringify(offerings), row.provider_id);
  }
}

const unifiedModelStorageSchema = `
DROP TABLE IF EXISTS model_catalogs;
CREATE TABLE model_catalogs (
  visibility_ref TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  offering_id TEXT NOT NULL,
  account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
  updated_at TEXT NOT NULL,
  sources_json TEXT NOT NULL,
  models_json TEXT NOT NULL,
  PRIMARY KEY(visibility_ref, provider_id, offering_id, account_id)
);`;

interface LegacyV5ConfigRow {
  id: number;
  provider_id: string;
  offering_id: string;
  route_id: EndpointProtocol;
  upstream_model_id: string;
  account_id: string | null;
  account_identity: string | null;
  model_type: ModelType;
  config_json: string;
}

interface LegacyV5ConfigDoc {
  displayName?: string;
  modelType?: ModelType;
  manualBinding?: { visibilityRef: string; revision: string };
  operations?: Record<string, StoredOverrideLayer>;
}

function firstOperationLayer(doc: LegacyV5ConfigDoc): StoredOverrideLayer | undefined {
  const layers = Object.values(doc.operations ?? {});
  return layers.find(layer => layer && typeof layer === "object");
}

function tableColumns(db: Database.Database, table: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return new Set(rows.map(r => r.name));
}

function migrateV5ToV6ModelStorage(db: Database.Database) {
  if (!tableColumns(db, "model_state").has("protocol")) {
    db.exec("ALTER TABLE model_state ADD COLUMN protocol TEXT;");
  }
  if (!tableColumns(db, "model_configs").has("route_id")) {
    return;
  }
  db.exec(`
    CREATE TABLE model_configs_next (
      id INTEGER PRIMARY KEY,
      provider_id TEXT NOT NULL,
      offering_id TEXT NOT NULL,
      upstream_model_id TEXT NOT NULL,
      account_id TEXT REFERENCES accounts(account_id) ON DELETE CASCADE,
      account_identity TEXT,
      model_type TEXT,
      config_json TEXT NOT NULL
    );
  `);
  const oldState = db
    .prepare("SELECT selected_config_id FROM model_state WHERE id=1")
    .get() as { selected_config_id: number | null } | undefined;
  const oldRows = db
    .prepare(
      "SELECT id,provider_id,offering_id,route_id,upstream_model_id,account_id,account_identity,model_type,config_json FROM model_configs ORDER BY id",
    )
    .all() as LegacyV5ConfigRow[];

  const groups = new Map<string, LegacyV5ConfigRow[]>();
  for (const row of oldRows) {
    const key = JSON.stringify([
      row.provider_id,
      row.offering_id,
      row.upstream_model_id,
      row.account_id,
    ]);
    const list = groups.get(key) ?? [];
    list.push(row);
    groups.set(key, list);
  }

  const insert = db.prepare(
    "INSERT INTO model_configs_next(provider_id,offering_id,upstream_model_id,account_id,account_identity,model_type,config_json) VALUES(?,?,?,?,?,?,?)",
  );
  let nextSelectedId: number | null = null;
  let nextSelectedProtocol: EndpointProtocol | null = null;
  const now = new Date().toISOString();

  for (const rows of groups.values()) {
    const first = rows[0]!;
    let displayName: string | undefined;
    let manual: ModelConfigDocument["manual"];
    let confirmedType: ModelType | null = null;
    const perProtocol: Array<{ protocol: EndpointProtocol; layer: StoredOverrideLayer }> =
      [];

    for (const row of rows) {
      const doc = JSON.parse(row.config_json) as LegacyV5ConfigDoc;
      if (!displayName && doc.displayName) displayName = doc.displayName;
      if (!manual && doc.manualBinding?.visibilityRef) {
        manual = { visibilityRef: doc.manualBinding.visibilityRef, registeredAt: now };
      }
      if (!confirmedType && doc.modelType) confirmedType = doc.modelType;
      const layer = firstOperationLayer(doc);
      if (layer) perProtocol.push({ protocol: row.route_id, layer });
    }

    let shared: StoredOverrideLayer | undefined;
    let endpointOverrides: ModelConfigDocument["endpointOverrides"];
    if (perProtocol.length === 1) {
      shared = perProtocol[0]!.layer;
    } else if (perProtocol.length > 1) {
      // Extract identical facts & parameters across all legacy endpoint rows into shared,
      // and keep differing values in sparse endpointOverrides[protocol].
      const sharedFacts: Partial<ModelFacts> = {};
      const sharedParams: Partial<ModelParameters> = {};
      const allFactKeys = new Set(
        perProtocol.flatMap(p => Object.keys(p.layer.facts ?? {})),
      );
      for (const k of allFactKeys) {
        const key = k as keyof ModelFacts;
        const vals = perProtocol.map(p =>
          Object.hasOwn(p.layer.facts ?? {}, key)
            ? JSON.stringify(p.layer.facts[key])
            : undefined,
        );
        if (vals.every(v => v !== undefined && v === vals[0])) {
          Object.assign(sharedFacts, { [key]: perProtocol[0]!.layer.facts[key] });
        }
      }
      const allParamKeys = new Set(
        perProtocol.flatMap(p => Object.keys(p.layer.parameters ?? {})),
      );
      for (const k of allParamKeys) {
        const key = k as keyof ModelParameters;
        const vals = perProtocol.map(p =>
          Object.hasOwn(p.layer.parameters ?? {}, key)
            ? JSON.stringify(p.layer.parameters[key])
            : undefined,
        );
        if (vals.every(v => v !== undefined && v === vals[0])) {
          Object.assign(sharedParams, { [key]: perProtocol[0]!.layer.parameters[key] });
        }
      }
      if (Object.keys(sharedFacts).length || Object.keys(sharedParams).length) {
        shared = {
          facts: sharedFacts,
          prices: [],
          parameters: sharedParams,
          updatedAt: perProtocol[0]!.layer.updatedAt,
          revision: perProtocol[0]!.layer.revision,
        };
      }
      const overrides: Partial<Record<EndpointProtocol, StoredOverrideLayer>> = {};
      for (const { protocol, layer } of perProtocol) {
        const diffFacts: Partial<ModelFacts> = {};
        for (const [k, v] of Object.entries(layer.facts ?? {})) {
          if (!Object.hasOwn(sharedFacts, k)) Object.assign(diffFacts, { [k]: v });
        }
        const diffParams: Partial<ModelParameters> = {};
        for (const [k, v] of Object.entries(layer.parameters ?? {})) {
          if (!Object.hasOwn(sharedParams, k)) Object.assign(diffParams, { [k]: v });
        }
        overrides[protocol] = {
          ...layer,
          facts: diffFacts,
          parameters: diffParams,
        };
      }
      endpointOverrides = overrides;
    }

    const nextDoc = compactConfigDocument({
      ...(displayName && { displayName }),
      ...(manual && { manual }),
      ...(shared && { shared }),
      ...(endpointOverrides && { endpointOverrides }),
    });
    const selectedRow = oldState?.selected_config_id
      ? rows.find(r => r.id === oldState.selected_config_id)
      : undefined;
    if (isConfigEmpty(nextDoc, confirmedType) && !selectedRow) continue;
    const newId = Number(
      insert.run(
        first.provider_id,
        first.offering_id,
        first.upstream_model_id,
        first.account_id,
        first.account_identity,
        confirmedType,
        JSON.stringify(nextDoc),
      ).lastInsertRowid,
    );
    if (selectedRow) {
      nextSelectedId = newId;
      nextSelectedProtocol = selectedRow.route_id;
    }
  }

  // Temporarily clear model_state.selected_config_id before replacing model_configs,
  // then repoint to the merged row ID + protocol.
  db.prepare(
    "UPDATE model_state SET selected_config_id=NULL,protocol=NULL WHERE id=1",
  ).run();
  db.exec(`
    DROP TABLE model_configs;
    ALTER TABLE model_configs_next RENAME TO model_configs;
    CREATE UNIQUE INDEX model_configs_offering
      ON model_configs(provider_id, offering_id, upstream_model_id)
      WHERE account_id IS NULL;
    CREATE UNIQUE INDEX model_configs_account
      ON model_configs(account_id, provider_id, offering_id, upstream_model_id)
      WHERE account_id IS NOT NULL;
  `);
  if (nextSelectedId !== null) {
    db.prepare("UPDATE model_state SET selected_config_id=?,protocol=? WHERE id=1").run(
      nextSelectedId,
      nextSelectedProtocol,
    );
  }
}

const retireGlobalTestSelectionSchema = `
CREATE TABLE model_state_next (
  id INTEGER PRIMARY KEY CHECK(id=1),
  settings_revision TEXT NOT NULL,
  active_pack TEXT NOT NULL,
  previous_pack TEXT
);
INSERT INTO model_state_next(id, settings_revision, active_pack, previous_pack)
  SELECT id, settings_revision, active_pack, previous_pack FROM model_state;
DROP TABLE model_state;
ALTER TABLE model_state_next RENAME TO model_state;
`;

/** Only delete provably empty rows. Malformed JSON may contain recoverable user settings. */
function cleanupOrphanEmptyModelConfigs(db: Database.Database): void {
  const rows = db
    .prepare("SELECT id, config_json FROM model_configs WHERE model_type IS NULL")
    .all() as { id: number; config_json: string }[];
  const remove = db.prepare("DELETE FROM model_configs WHERE id=?");
  for (const row of rows) {
    let doc: ModelConfigDocument;
    try {
      doc = JSON.parse(row.config_json) as ModelConfigDocument;
    } catch {
      continue;
    }
    if (isConfigEmpty(doc, null)) remove.run(row.id);
  }
}

interface AccountRow {
  account_id: string;
  provider_id: string;
  stable_identity: string;
  auth_method: string;
  offering_id: string | null;
  display_name: string;
  enabled: number;
  observed_json: string;
}

export class GraphBusinessDatabase {
  readonly db: Database.Database;
  readonly models: GraphModelRepository;
  constructor(directory: string, nativeBinding?: string) {
    mkdirSync(directory, { recursive: true });
    const db = (this.db = new Database(path.join(directory, "graph-agent.sqlite3"), {
      nativeBinding:
        nativeBinding ??
        (process.versions.electron
          ? fileURLToPath(
              new URL("../../lib/better-sqlite3/better_sqlite3.node", import.meta.url),
            )
          : undefined),
    }));
    try {
      db.pragma("foreign_keys = ON");
      db.pragma("journal_mode = WAL");
      db.pragma("busy_timeout = 5000");
      const migrations = [
        accountSchema,
        modelSchema,
        customProviderTemplateSchema,
        familyCatalogSchema,
        enumNamingMigrationSchema,
        unifiedModelStorageSchema,
        retireGlobalTestSelectionSchema,
      ];
      this.models = db.transaction(() => {
        db.exec(
          "CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY, checksum TEXT NOT NULL, applied_at TEXT NOT NULL)",
        );
        const applied = db
          .prepare("SELECT version,checksum FROM schema_migrations ORDER BY version")
          .all() as { version: number; checksum: string }[];
        if (
          applied.length > migrations.length ||
          applied.some((r, i) => r.version !== i + 1)
        )
          throw new AppError("storage", "业务库版本不兼容");
        migrations.forEach((sql, index) => {
          const hash = createHash("sha256").update(sql).digest("hex");
          if (applied[index]) {
            if (applied[index].checksum !== hash)
              throw new AppError("storage", "业务库结构校验失败");
            return;
          }
          db.exec(sql);
          if (index === 3) freezeLegacyChatFields(db);
          if (index === 4) migrateLegacyEnumDocuments(db);
          if (index === 5) migrateV5ToV6ModelStorage(db);
          if (index === 6) cleanupOrphanEmptyModelConfigs(db);
          db.prepare("INSERT INTO schema_migrations VALUES (?,?,?)").run(
            index + 1,
            hash,
            new Date().toISOString(),
          );
        });
        return new GraphModelRepository(db);
      })();
    } catch (error) {
      db.close();
      throw error;
    }
  }

  unlinkDeletedAccount(accountId: string): void {
    this.db
      .prepare(
        `UPDATE accounts SET offering_id=NULL,revision=revision+1
      WHERE account_id=? AND NOT EXISTS (SELECT 1 FROM account_sources WHERE account_id=?)`,
      )
      .run(accountId, accountId);
  }

  /** Accounts keep a profile identity and independent observations from each credential source. */
  source(
    source: string,
    auxiliary: StoragePort = new MemoryStorage(),
    privateVault = false,
  ): StoragePort {
    const db = this.db;
    const view =
      "SELECT a.*,s.observed_json FROM accounts a JOIN account_sources s USING(account_id) WHERE s.source=?";
    const rowToAccount = (row: AccountRow): Account => ({
      ...JSON.parse(row.observed_json),
      id: row.account_id,
      provider: row.provider_id,
      stableIdentity: row.stable_identity,
      authMethod: row.auth_method,
      displayName: row.display_name,
      offeringId: row.offering_id ?? "",
      enabled: !!row.enabled,
    });
    const get = (id: string) => {
      const row = db.prepare(view + " AND a.account_id=?").get(source, id) as
        | AccountRow
        | undefined;
      return row ? rowToAccount(row) : null;
    };
    const save = (account: Account) => {
      const current = db
        .prepare("SELECT * FROM accounts WHERE account_id=?")
        .get(account.id) as AccountRow | undefined;
      if (
        current &&
        (current.provider_id !== account.provider ||
          current.stable_identity !== account.stableIdentity ||
          current.auth_method !== account.authMethod)
      )
        throw new AppError("conflict", "同一记录 ID 的账号身份不一致");
      const fromMinimal = account.provider.startsWith("custom-") && !account.offeringId;
      const offering =
        (fromMinimal && current ? current.offering_id : account.offeringId) || null;
      if (account.provider.startsWith("custom-") && offering) {
        const binding = db
          .prepare(
            "SELECT 1 FROM custom_providers p, json_each(p.offerings_json) o WHERE p.provider_id=? AND json_extract(o.value,'$.offeringId')=?",
          )
          .get(account.provider, offering);
        if (!binding)
          throw new AppError("conflict", "自定义供应商或接入点已变更，请重新绑定账号");
      }
      const display =
        (fromMinimal || isMinimalAccountProjection(account)) && current
          ? current.display_name
          : account.displayName;
      const enabled = current ? current.enabled : Number(account.enabled);
      db.prepare(
        `INSERT INTO accounts(account_id,provider_id,stable_identity,auth_method,offering_id,display_name,enabled) VALUES(?,?,?,?,?,?,?)
        ON CONFLICT(account_id) DO UPDATE SET offering_id=excluded.offering_id,display_name=excluded.display_name,revision=revision+1
        WHERE accounts.offering_id IS NOT excluded.offering_id OR accounts.display_name IS NOT excluded.display_name`,
      ).run(
        account.id,
        account.provider,
        account.stableIdentity,
        account.authMethod,
        offering,
        display,
        enabled,
      );
      const observed = {
        maskedIdentifier: account.maskedIdentifier,
        publicMetadata: account.publicMetadata,
        createdAt: account.createdAt,
        updatedAt: account.updatedAt,
        credentialState: account.credentialState,
      };
      db.prepare(
        `INSERT INTO account_sources VALUES(?,?,?) ON CONFLICT(source,account_id) DO UPDATE SET
        observed_json=excluded.observed_json WHERE observed_json<>excluded.observed_json`,
      ).run(source, account.id, JSON.stringify(observed));
    };
    // Older private credential envelopes are still read through their owning vault. Model data has no legacy read path.
    const loadPrivateAccount = (id: string) => {
      const known = get(id);
      if (known || !privateVault) return known;
      const legacy = auxiliary.accounts.get(id);
      if (legacy) db.transaction(() => save(legacy))();
      return legacy;
    };
    const list = () => {
      if (privateVault)
        for (const legacy of auxiliary.accounts.list()) loadPrivateAccount(legacy.id);
      return (
        db.prepare(view + " ORDER BY a.account_id").all(source) as AccountRow[]
      ).map(rowToAccount);
    };
    const update = (id: string, patch: Partial<Account>) => {
      const account = loadPrivateAccount(id);
      if (!account) throw new AppError("not-found", "账号不存在");
      if (patch.enabled !== undefined)
        db.prepare(
          "UPDATE accounts SET enabled=?,revision=revision+1 WHERE account_id=?",
        ).run(Number(patch.enabled), id);
      save({ ...account, ...patch });
    };
    const cached = (kind: string, key: string) => {
      const row = db
        .prepare(
          "SELECT value_json FROM business_cache WHERE source=? AND kind=? AND entry_key=?",
        )
        .get(source, kind, key) as { value_json: string } | undefined;
      return row ? JSON.parse(row.value_json) : null;
    };
    const cache = (kind: string, key: string, value: unknown) => {
      db.prepare(
        "INSERT INTO business_cache VALUES(?,?,?,?) ON CONFLICT(source,kind,entry_key) DO UPDATE SET value_json=excluded.value_json",
      ).run(source, kind, key, JSON.stringify(value));
    };
    return {
      accounts: {
        list,
        get: loadPrivateAccount,
        findByStableIdentity: (provider, identity) =>
          list().find(a => a.provider === provider && a.stableIdentity === identity) ??
          null,
        save: a => db.transaction(() => save(a))(),
        setEnabled: (id, enabled, updatedAt) =>
          db.transaction(() => update(id, { enabled, updatedAt }))(),
        setDisplayName: (id, displayName, customDisplayName, updatedAt) =>
          db.transaction(() => {
            const account = loadPrivateAccount(id);
            if (!account) throw new AppError("not-found", "账号不存在");
            const nextMetadata = { ...account.publicMetadata };
            if (customDisplayName) nextMetadata.customDisplayName = true;
            else delete nextMetadata.customDisplayName;
            db.prepare(
              "UPDATE accounts SET display_name=?,revision=revision+1 WHERE account_id=?",
            ).run(displayName, id);
            const observed = {
              maskedIdentifier: account.maskedIdentifier,
              publicMetadata: nextMetadata,
              createdAt: account.createdAt,
              updatedAt,
              credentialState: account.credentialState,
            };
            db.prepare(
              `INSERT INTO account_sources VALUES(?,?,?) ON CONFLICT(source,account_id) DO UPDATE SET
              observed_json=excluded.observed_json WHERE observed_json<>excluded.observed_json`,
            ).run(source, id, JSON.stringify(observed));
          })(),
        setCredentialState: (id, credentialState, updatedAt) =>
          db.transaction(() => update(id, { credentialState, updatedAt }))(),
        delete: id => {
          db.prepare("DELETE FROM account_sources WHERE source=? AND account_id=?").run(
            source,
            id,
          );
          if (privateVault) auxiliary.accounts.delete(id);
        },
      },
      credentials:
        privateVault && auxiliary instanceof GraphStorage
          ? {
              get: auxiliary.credentials.get,
              save: credential => {
                const owner = loadPrivateAccount(credential.accountId);
                if (!owner) throw new AppError("not-found", "私有凭据缺少对应账号");
                auxiliary.savePrivateCredential(credential, owner);
              },
            }
          : auxiliary.credentials,
      snapshots: {
        get: id => cached("usage", id),
        save: v => cache("usage", v.accountId, v),
      },
      notifications: {
        list: id => cached("notifications", id) ?? [],
        save: v => {
          const entries = (cached("notifications", v.accountId) ?? []) as ReturnType<
            StoragePort["notifications"]["list"]
          >;
          cache("notifications", v.accountId, [
            ...entries.filter(row => row.quotaKey !== v.quotaKey),
            v,
          ]);
        },
      },
      settings:
        source === "private"
          ? auxiliary.settings
          : {
              get: k => cached("projection", k),
              save: (k, v) => cache("projection", k, v),
            },
      transaction: <T>(op: () => T) => db.transaction(() => auxiliary.transaction(op))(),
      close: () => auxiliary.close(),
    };
  }
}
