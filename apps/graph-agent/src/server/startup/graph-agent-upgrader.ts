import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import {
  BrokerError,
  SharedBrokerClient,
  object,
  requireValue,
  type CredentialDescription,
} from "@astra-conductor/credentials";
import type { BrokerHost } from "@astra-conductor/credentials/host/desktop";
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
  hasGraphAgentBusinessFiles,
  isLegacyRouteSettingKey,
  parseCredentialDataVersion,
  probeBrokerWriteAccess,
  probeMigrationStateUpgrade,
  probeSharedCredentialsForUpgrade,
  readSharedModeSelection,
  resolveBusinessDataVersion,
  resolveModelRoutes,
  silentLogger,
  upgradeMigrationStateFile,
  upgradeSharedBrokerCredentials,
  writeDataVersionFile,
  writeFileAtomically,
  type Account,
  type BackupFileEntry,
  type CredentialCipherPort,
  type CredentialEnvelope,
  type StartupUpgradePlan,
  type UpgradeProbeResult,
} from "@astra-conductor/core/internal";
import { validateModelPack } from "../models/pack.js";
import type { BrokerBinding } from "../../platform/broker-binding.js";

export interface GraphAgentUpgraderOptions<TActivated> {
  readonly directory: string;
  readonly nativeBinding?: string;
  readonly cipher?: CredentialCipherPort;
  readonly host?: BrokerHost;
  readonly brokerBinding?: BrokerBinding;
  readonly hasPrivateStorage: boolean;
  readonly requireSharedBrokerOnline?: boolean;
  readonly now?: () => Date;
  readonly activate: () => Promise<TActivated>;
}

interface GraphAccountRow {
  account_id: string;
  provider_id: string;
  stable_identity: string;
  auth_method: string;
  offering_id: string | null;
  display_name: string;
  enabled: number;
}

interface GraphModelConfigRow {
  id: number;
  provider_id: string;
  offering_id: string;
  route_id: string;
  upstream_model_id: string;
  account_id: string | null;
  account_identity: string | null;
  config_json: string;
}

interface GraphRateCardRow {
  rate_card_id: string;
  revision: string;
  card_json: string;
}

interface GraphCatalogRow {
  visibility_ref: string;
  provider_id?: string;
  offering_id: string;
  account_id: string;
  protocol_family_id?: string;
  family_binding_revision?: string;
  route_id?: string;
  binding_revision?: string;
}

interface GraphPackRow {
  revision: string;
  digest: string;
  content_json: string;
}

interface GraphModelStateRow {
  selected_config_id: number | null;
  binding_revision: string | null;
}

interface StoredPrivateFile {
  version: 1 | 2;
  accounts?: Array<Record<string, unknown>>;
  credentials?: Array<{
    accountId: string;
    encryptionVersion: number;
    ciphertext: string;
    updatedAt: string;
    providerId?: string;
    accountIdentifier?: string;
    dataVersion?: number;
  }>;
  snapshots?: unknown[];
  notifications?: unknown[];
  settings?: Array<[string, unknown]>;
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

function hasTable(db: Database.Database, tableName: string): boolean {
  return Boolean(
    db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(tableName),
  );
}

function tableColumns(db: Database.Database, tableName: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{
    name: string;
  }>;
  return new Set(rows.map(r => r.name));
}

function computeAccountIdentity(
  providerId: string,
  stableIdentity: string,
  accountId: string,
): string {
  return createHash("sha256")
    .update(JSON.stringify([providerId, stableIdentity, accountId]))
    .digest("hex");
}

function resolveAccountRouteSummary(
  providers: ProviderRegistry,
  account: Account | undefined,
  providerId: string,
  offeringId: string,
) {
  if (!account) return [];
  const canonicalAccount: Account = {
    ...account,
    provider: providerId,
    offeringId,
  };
  const policy = providers.getModelPolicy({ providerId, offeringId }) ?? undefined;
  return resolveModelRoutes(canonicalAccount, undefined, undefined, policy);
}

function resolveBuiltinRouteRevision(
  providers: ProviderRegistry,
  account: Account | undefined,
  providerId: string,
  offeringId: string,
  protocol: string,
): string | null {
  const routes = resolveAccountRouteSummary(providers, account, providerId, offeringId);
  return routes.find(item => item.protocol === protocol)?.bindingRevision ?? null;
}

function resolveBuiltinFamilyRevision(
  providers: ProviderRegistry,
  account: Account | undefined,
  providerId: string,
  offeringId: string,
  protocolFamily: string,
): string | null {
  const routes = resolveAccountRouteSummary(providers, account, providerId, offeringId);
  return (
    routes.find(item => item.protocolFamily === protocolFamily)?.familyBindingRevision ??
    null
  );
}

function migrateRateCardScope(raw: unknown): { card: unknown; changed: boolean } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    return { card: raw, changed: false };
  const card = structuredClone(raw) as Record<string, unknown>;
  let changed = false;
  if (card.scope && typeof card.scope === "object" && !Array.isArray(card.scope)) {
    const scope = card.scope as Record<string, unknown>;
    if (typeof scope.providerId === "string") {
      const next = canonicalizeProviderId(scope.providerId);
      if (next !== scope.providerId) {
        scope.providerId = next;
        changed = true;
      }
    }
    if (typeof scope.offeringId === "string") {
      const next = canonicalizeOfferingId(scope.offeringId);
      if (next !== scope.offeringId) {
        scope.offeringId = next;
        changed = true;
      }
    }
  }
  return { card, changed };
}

function migrateModelPackProviderScope(
  raw: unknown,
): { document: unknown; digest: string; changed: boolean } | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const copy = structuredClone(raw) as Record<string, unknown>;
  if (!Array.isArray(copy.files)) return null;
  let changed = false;
  for (const file of copy.files) {
    if (!file || typeof file !== "object" || Array.isArray(file)) continue;
    const f = file as Record<string, unknown>;
    if (!Array.isArray(f.rateCards)) continue;
    let fileChanged = false;
    f.rateCards = f.rateCards.map(item => {
      const res = migrateRateCardScope(item);
      if (res.changed) fileChanged = true;
      return res.card;
    });
    if (fileChanged) {
      const contents = {
        presets: f.presets,
        ...(f.families !== undefined && { families: f.families }),
        ...(f.templates !== undefined && { templates: f.templates }),
        ...(f.sources !== undefined && { sources: f.sources }),
        ...(f.rateCards !== undefined && { rateCards: f.rateCards }),
      };
      f.sha256 = createHash("sha256").update(JSON.stringify(contents)).digest("hex");
      changed = true;
    }
  }
  if (!changed) return null;
  copy.manifest = (copy.files as Record<string, unknown>[]).map(f => ({
    path: f.path,
    sha256: f.sha256,
  }));
  const validated = validateModelPack(copy);
  return { document: validated.document, digest: validated.digest, changed: true };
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
    await client.getSnapshotWatermark();
    return client;
  } catch (error) {
    client.close();
    throw error;
  }
}

interface SqliteUpgradePlan {
  readonly accounts: ReadonlyArray<{
    readonly accountId: string;
    readonly nextProviderId: string;
    readonly nextOfferingId: string | null;
  }>;
  readonly modelConfigs: ReadonlyArray<{
    readonly id: number;
    readonly nextProviderId: string;
    readonly nextOfferingId: string;
    readonly routeId: string;
    readonly nextAccountIdentity: string | null;
    readonly nextConfigJson: string;
  }>;
  readonly allConfigsAfter: ReadonlyArray<{
    readonly id: number;
    readonly providerId: string;
    readonly offeringId: string;
    readonly routeId: string;
    readonly upstreamModelId: string;
    readonly accountId: string | null;
  }>;
  readonly rateCards: ReadonlyArray<{
    readonly rateCardId: string;
    readonly revision: string;
    readonly nextCardJson: string;
  }>;
  readonly catalogs: ReadonlyArray<
    | {
        readonly action: "update";
        readonly oldKey: GraphCatalogRow;
        readonly nextProviderId: string;
        readonly nextOfferingId: string;
        readonly nextFamilyBindingRevision: string;
      }
    | { readonly action: "delete"; readonly oldKey: GraphCatalogRow }
  >;
  readonly catalogsHaveProviderId: boolean;
  readonly catalogsAreUnified: boolean;
  readonly packs: ReadonlyArray<{
    readonly revision: string;
    readonly nextDigest: string;
    readonly nextContentJson: string;
  }>;
  readonly modelStateUpdate: {
    readonly selectedConfigId: number;
    readonly nextBindingRevision: string | null;
  } | null;
  readonly clearProjectionCache: boolean;
}

function inspectAccounts(db: Database.Database) {
  const accounts: Array<{
    accountId: string;
    nextProviderId: string;
    nextOfferingId: string | null;
  }> = [];
  const accountMap = new Map<string, Account>();

  if (hasTable(db, "accounts")) {
    const observedByAccount = new Map<string, Record<string, unknown>>();
    if (hasTable(db, "account_sources")) {
      const sourceRows = db
        .prepare("SELECT account_id, observed_json FROM account_sources")
        .all() as Array<{ account_id: string; observed_json: string }>;
      for (const src of sourceRows) {
        if (!observedByAccount.has(src.account_id)) {
          try {
            observedByAccount.set(src.account_id, JSON.parse(src.observed_json));
          } catch {
            // Ignore malformed observed_json during probe.
          }
        }
      }
    }
    const rows = db
      .prepare(
        "SELECT account_id, provider_id, stable_identity, auth_method, offering_id, display_name, enabled FROM accounts ORDER BY account_id",
      )
      .all() as GraphAccountRow[];
    for (const row of rows) {
      const nextProviderId = canonicalizeProviderId(row.provider_id);
      const nextOfferingId =
        row.offering_id !== null ? canonicalizeOfferingId(row.offering_id) : null;
      const observed = observedByAccount.get(row.account_id) ?? {};
      const publicMetadata =
        observed.publicMetadata &&
        typeof observed.publicMetadata === "object" &&
        !Array.isArray(observed.publicMetadata)
          ? (observed.publicMetadata as Account["publicMetadata"])
          : {};
      accountMap.set(row.account_id, {
        id: row.account_id,
        provider: nextProviderId,
        offeringId: nextOfferingId ?? "",
        authMethod: row.auth_method as Account["authMethod"],
        stableIdentity: row.stable_identity,
        displayName: row.display_name,
        maskedIdentifier:
          typeof observed.maskedIdentifier === "string"
            ? observed.maskedIdentifier
            : row.display_name,
        enabled: Boolean(row.enabled),
        credentialState:
          observed.credentialState === "locked" || observed.credentialState === "missing"
            ? observed.credentialState
            : "available",
        publicMetadata,
        createdAt:
          typeof observed.createdAt === "string"
            ? observed.createdAt
            : "1970-01-01T00:00:00.000Z",
        updatedAt:
          typeof observed.updatedAt === "string"
            ? observed.updatedAt
            : "1970-01-01T00:00:00.000Z",
      });
      if (nextProviderId !== row.provider_id || nextOfferingId !== row.offering_id) {
        accounts.push({ accountId: row.account_id, nextProviderId, nextOfferingId });
      }
    }
  }

  return { accounts, accountMap };
}
function inspectModelConfigs(
  db: Database.Database,
  providers: ProviderRegistry,
  accountMap: ReadonlyMap<string, Account>,
) {
  const modelConfigs: Array<{
    id: number;
    nextProviderId: string;
    nextOfferingId: string;
    routeId: string;
    nextAccountIdentity: string | null;
    nextConfigJson: string;
  }> = [];
  const allConfigsAfter: Array<{
    id: number;
    providerId: string;
    offeringId: string;
    routeId: string;
    upstreamModelId: string;
    accountId: string | null;
  }> = [];
  const migratedConfigById = new Map<
    number,
    { accountId: string | null; providerId: string; offeringId: string; routeId: string }
  >();

  if (hasTable(db, "model_configs")) {
    const cfgCols = tableColumns(db, "model_configs");
    const hasRouteId = cfgCols.has("route_id");
    const rows = db
      .prepare(
        hasRouteId
          ? "SELECT id, provider_id, offering_id, route_id, upstream_model_id, account_id, account_identity, config_json FROM model_configs ORDER BY id"
          : "SELECT id, provider_id, offering_id, '' AS route_id, upstream_model_id, account_id, account_identity, config_json FROM model_configs ORDER BY id",
      )
      .all() as GraphModelConfigRow[];
    for (const row of rows) {
      const nextProviderId = canonicalizeProviderId(row.provider_id);
      const nextOfferingId = canonicalizeOfferingId(row.offering_id);
      allConfigsAfter.push({
        id: row.id,
        providerId: nextProviderId,
        offeringId: nextOfferingId,
        routeId: row.route_id,
        upstreamModelId: row.upstream_model_id,
        accountId: row.account_id,
      });
      if (nextProviderId !== row.provider_id || nextOfferingId !== row.offering_id) {
        let nextAccountIdentity = row.account_identity;
        const acc = row.account_id !== null ? accountMap.get(row.account_id) : undefined;
        if (row.account_id !== null && acc) {
          nextAccountIdentity = computeAccountIdentity(
            nextProviderId,
            acc.stableIdentity,
            row.account_id,
          );
        }
        const doc = JSON.parse(row.config_json) as Record<string, unknown>;
        if (
          hasRouteId &&
          doc.manualBinding &&
          typeof doc.manualBinding === "object" &&
          !Array.isArray(doc.manualBinding) &&
          typeof (doc.manualBinding as { revision?: unknown }).revision === "string"
        ) {
          const nextRev = resolveBuiltinRouteRevision(
            providers,
            acc,
            nextProviderId,
            nextOfferingId,
            row.route_id,
          );
          if (nextRev) {
            (doc.manualBinding as { revision: string }).revision = nextRev;
          }
        }
        modelConfigs.push({
          id: row.id,
          nextProviderId,
          nextOfferingId,
          routeId: row.route_id,
          nextAccountIdentity,
          nextConfigJson: JSON.stringify(doc),
        });
        migratedConfigById.set(row.id, {
          accountId: row.account_id,
          providerId: nextProviderId,
          offeringId: nextOfferingId,
          routeId: row.route_id,
        });
      }
    }
  }

  return { modelConfigs, allConfigsAfter, migratedConfigById };
}
function inspectRateCards(db: Database.Database) {
  const rateCards: Array<{ rateCardId: string; revision: string; nextCardJson: string }> =
    [];
  if (hasTable(db, "model_rate_cards")) {
    const rows = db
      .prepare(
        "SELECT rate_card_id, revision, card_json FROM model_rate_cards ORDER BY rate_card_id, revision",
      )
      .all() as GraphRateCardRow[];
    for (const row of rows) {
      const migrated = migrateRateCardScope(JSON.parse(row.card_json));
      if (migrated.changed) {
        rateCards.push({
          rateCardId: row.rate_card_id,
          revision: row.revision,
          nextCardJson: JSON.stringify(migrated.card),
        });
      }
    }
  }

  return rateCards;
}
function inspectCatalogs(
  db: Database.Database,
  providers: ProviderRegistry,
  accountMap: ReadonlyMap<string, Account>,
) {
  const catalogs: Array<
    | {
        action: "update";
        oldKey: GraphCatalogRow;
        nextProviderId: string;
        nextOfferingId: string;
        nextFamilyBindingRevision: string;
      }
    | { action: "delete"; oldKey: GraphCatalogRow }
  > = [];
  let catalogsHaveProviderId = false;
  let catalogsAreUnified = false;
  if (hasTable(db, "model_catalogs")) {
    const cols = tableColumns(db, "model_catalogs");
    catalogsAreUnified = cols.has("models_json");
    catalogsHaveProviderId = cols.has("provider_id") && cols.has("protocol_family_id");
    if (catalogsAreUnified) {
      const rows = db
        .prepare(
          "SELECT visibility_ref, provider_id, offering_id, account_id FROM model_catalogs",
        )
        .all() as GraphCatalogRow[];
      for (const row of rows) {
        if (
          canonicalizeProviderId(row.provider_id ?? "") !== row.provider_id ||
          canonicalizeOfferingId(row.offering_id) !== row.offering_id
        ) {
          catalogs.push({ action: "delete", oldKey: row });
        }
      }
    } else if (catalogsHaveProviderId) {
      const rows = db
        .prepare(
          "SELECT visibility_ref, provider_id, offering_id, account_id, protocol_family_id, family_binding_revision FROM model_catalogs",
        )
        .all() as GraphCatalogRow[];
      for (const row of rows) {
        const nextProviderId = canonicalizeProviderId(row.provider_id ?? "");
        const nextOfferingId = canonicalizeOfferingId(row.offering_id);
        if (nextProviderId !== row.provider_id || nextOfferingId !== row.offering_id) {
          const nextFamilyRev = row.protocol_family_id
            ? resolveBuiltinFamilyRevision(
                providers,
                accountMap.get(row.account_id),
                nextProviderId,
                nextOfferingId,
                row.protocol_family_id,
              )
            : null;
          if (nextFamilyRev) {
            catalogs.push({
              action: "update",
              oldKey: row,
              nextProviderId,
              nextOfferingId,
              nextFamilyBindingRevision: nextFamilyRev,
            });
          } else {
            catalogs.push({ action: "delete", oldKey: row });
          }
        }
      }
    } else {
      const rows = db
        .prepare(
          "SELECT visibility_ref, offering_id, account_id, route_id, binding_revision FROM model_catalogs",
        )
        .all() as GraphCatalogRow[];
      for (const row of rows) {
        if (canonicalizeOfferingId(row.offering_id) !== row.offering_id) {
          catalogs.push({ action: "delete", oldKey: row });
        }
      }
    }
  }

  return { catalogs, catalogsHaveProviderId, catalogsAreUnified };
}
function inspectModelPacks(db: Database.Database) {
  const packs: Array<{ revision: string; nextDigest: string; nextContentJson: string }> =
    [];
  if (hasTable(db, "model_packs")) {
    const rows = db
      .prepare("SELECT revision, digest, content_json FROM model_packs ORDER BY revision")
      .all() as GraphPackRow[];
    for (const row of rows) {
      const migrated = migrateModelPackProviderScope(JSON.parse(row.content_json));
      if (migrated) {
        packs.push({
          revision: row.revision,
          nextDigest: migrated.digest,
          nextContentJson: JSON.stringify(migrated.document),
        });
      }
    }
  }

  return packs;
}
function inspectModelState(
  db: Database.Database,
  providers: ProviderRegistry,
  accountMap: ReadonlyMap<string, Account>,
  migratedConfigById: ReturnType<typeof inspectModelConfigs>["migratedConfigById"],
) {
  let modelStateUpdate: {
    selectedConfigId: number;
    nextBindingRevision: string | null;
  } | null = null;
  if (hasTable(db, "model_state")) {
    const stateCols = tableColumns(db, "model_state");
    if (stateCols.has("selected_config_id") && stateCols.has("binding_revision")) {
      const state = db
        .prepare(
          stateCols.has("protocol")
            ? "SELECT selected_config_id, protocol, binding_revision FROM model_state WHERE id = 1"
            : "SELECT selected_config_id, NULL AS protocol, binding_revision FROM model_state WHERE id = 1",
        )
        .get() as (GraphModelStateRow & { protocol: string | null }) | undefined;
      if (state && state.selected_config_id !== null) {
        const migrated = migratedConfigById.get(state.selected_config_id);
        const routeId = migrated?.routeId || state.protocol || "";
        if (migrated && routeId) {
          const nextBindingRevision = resolveBuiltinRouteRevision(
            providers,
            migrated.accountId !== null ? accountMap.get(migrated.accountId) : undefined,
            migrated.providerId,
            migrated.offeringId,
            routeId,
          );
          modelStateUpdate = {
            selectedConfigId: state.selected_config_id,
            nextBindingRevision,
          };
        }
      }
    }
  }

  return modelStateUpdate;
}
function inspectGraphSqlite(
  dbPath: string,
  providers: ProviderRegistry,
  nativeBinding?: string,
): SqliteUpgradePlan {
  const empty: SqliteUpgradePlan = {
    accounts: [],
    modelConfigs: [],
    allConfigsAfter: [],
    rateCards: [],
    catalogs: [],
    catalogsHaveProviderId: false,
    catalogsAreUnified: false,
    packs: [],
    modelStateUpdate: null,
    clearProjectionCache: false,
  };
  if (!existsSync(dbPath)) return empty;

  const db = new Database(dbPath, { readonly: true, nativeBinding });
  try {
    const { accounts, accountMap } = inspectAccounts(db);
    const { modelConfigs, allConfigsAfter, migratedConfigById } = inspectModelConfigs(
      db,
      providers,
      accountMap,
    );
    const rateCards = inspectRateCards(db);
    const { catalogs, catalogsHaveProviderId, catalogsAreUnified } = inspectCatalogs(
      db,
      providers,
      accountMap,
    );
    const packs = inspectModelPacks(db);
    const modelStateUpdate = inspectModelState(
      db,
      providers,
      accountMap,
      migratedConfigById,
    );
    let clearProjectionCache = false;
    if (hasTable(db, "business_cache")) {
      const countRow = db
        .prepare("SELECT COUNT(*) AS count FROM business_cache WHERE kind = 'projection'")
        .get() as { count: number };
      clearProjectionCache = countRow.count > 0;
    }

    return {
      accounts,
      modelConfigs,
      allConfigsAfter,
      rateCards,
      catalogs,
      catalogsHaveProviderId,
      catalogsAreUnified,
      packs,
      modelStateUpdate,
      clearProjectionCache,
    };
  } finally {
    db.close();
  }
}

function inspectAppSettings(appSettingsPath: string): {
  readonly renames: ReadonlyArray<{ readonly oldKey: string; readonly nextKey: string }>;
} {
  if (!existsSync(appSettingsPath)) return { renames: [] };
  const raw = JSON.parse(readFileSync(appSettingsPath, "utf8")) as StoredPrivateFile;
  if (!Array.isArray(raw.settings)) return { renames: [] };
  const renames: Array<{ oldKey: string; nextKey: string }> = [];
  for (const [key] of raw.settings) {
    if (key === "provider.kimi.deviceId") continue;
    const match = isLegacyRouteSettingKey(key);
    if (match) {
      renames.push({ oldKey: key, nextKey: match.nextKey });
    }
  }
  return { renames };
}

function inspectPrivateBusinessFile(
  privateBusinessPath: string,
  cipherAvailable: boolean,
): {
  readonly credentialIndices: readonly number[];
  readonly hasLegacyAccounts: boolean;
  readonly pendingWithoutCipher: boolean;
} {
  if (!existsSync(privateBusinessPath)) {
    return {
      credentialIndices: [],
      hasLegacyAccounts: false,
      pendingWithoutCipher: false,
    };
  }
  const raw = JSON.parse(readFileSync(privateBusinessPath, "utf8")) as StoredPrivateFile;
  const credentialIndices: number[] = [];
  let pendingWithoutCipher = false;

  if (Array.isArray(raw.credentials)) {
    for (let i = 0; i < raw.credentials.length; i++) {
      const cred = raw.credentials[i]!;
      const version = parseCredentialDataVersion(cred.dataVersion);
      const legacyProvider =
        typeof cred.providerId === "string" &&
        canonicalizeProviderId(cred.providerId) !== cred.providerId;
      if (version < CURRENT_CREDENTIAL_DATA_VERSION || legacyProvider) {
        if (cipherAvailable) {
          credentialIndices.push(i);
        } else {
          pendingWithoutCipher = true;
        }
      }
    }
  }

  let hasLegacyAccounts = false;
  if (raw.version === 1 && Array.isArray(raw.accounts)) {
    for (const acc of raw.accounts) {
      const provider = typeof acc.provider === "string" ? acc.provider : "";
      const offeringId = typeof acc.offeringId === "string" ? acc.offeringId : "";
      if (
        (provider && canonicalizeProviderId(provider) !== provider) ||
        (offeringId && canonicalizeOfferingId(offeringId) !== offeringId)
      ) {
        hasLegacyAccounts = true;
        break;
      }
    }
  }

  return { credentialIndices, hasLegacyAccounts, pendingWithoutCipher };
}

export function createGraphAgentUpgradePlan<TActivated>(
  options: GraphAgentUpgraderOptions<TActivated>,
): StartupUpgradePlan<TActivated> {
  const now = options.now ?? (() => new Date());
  const providers = createStaticProviderRegistry();

  const sqlitePath = path.join(options.directory, "graph-agent.sqlite3");
  const appSettingsPath = path.join(options.directory, "app-settings.json");
  const privateBusinessPath = path.join(options.directory, "private-business.json");
  const migrationStatePath = path.join(
    options.directory,
    "credential-sharing",
    "migration-state.json",
  );

  let sqlitePlan: SqliteUpgradePlan | null = null;
  let appSettingRenames: ReadonlyArray<{ oldKey: string; nextKey: string }> = [];
  let migrationStateNeedsUpgrade = false;
  let privateCredentialIndices: readonly number[] = [];
  let privateHasLegacyAccounts = false;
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
    backupsRootDir: path.join(options.directory, "backups"),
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
      sqlitePlan = null;
      appSettingRenames = [];
      migrationStateNeedsUpgrade = false;
      privateCredentialIndices = [];
      privateHasLegacyAccounts = false;
      pendingPrivateWithoutCipher = false;
      brokerTargets = [];

      const resolved = resolveBusinessDataVersion(options.directory, {
        hasExistingBusinessData: () => hasGraphAgentBusinessFiles(options.directory),
        now,
      });

      const cipherAvailable = options.cipher ? await options.cipher.isAvailable() : false;
      const canSwitchToPrivate = options.hasPrivateStorage && cipherAvailable;

      let businessItems = 0;
      if (resolved.version < CURRENT_BUSINESS_DATA_VERSION) {
        sqlitePlan = inspectGraphSqlite(sqlitePath, providers, options.nativeBinding);
        businessItems +=
          sqlitePlan.accounts.length +
          sqlitePlan.modelConfigs.length +
          sqlitePlan.rateCards.length +
          sqlitePlan.catalogs.length +
          sqlitePlan.packs.length +
          (sqlitePlan.modelStateUpdate ? 1 : 0) +
          (sqlitePlan.clearProjectionCache ? 1 : 0);

        const settingsProbe = inspectAppSettings(appSettingsPath);
        appSettingRenames = settingsProbe.renames;
        businessItems += appSettingRenames.length;

        const migProbe = probeMigrationStateUpgrade(migrationStatePath);
        migrationStateNeedsUpgrade = migProbe.needsUpgrade;
        if (migrationStateNeedsUpgrade) businessItems += 1;
      }

      let credentialItems = 0;
      if (existsSync(privateBusinessPath)) {
        const priv = inspectPrivateBusinessFile(privateBusinessPath, cipherAvailable);
        privateCredentialIndices = priv.credentialIndices;
        privateHasLegacyAccounts =
          resolved.version < CURRENT_BUSINESS_DATA_VERSION && priv.hasLegacyAccounts;
        pendingPrivateWithoutCipher = priv.pendingWithoutCipher;
        credentialItems += privateCredentialIndices.length;
        if (privateHasLegacyAccounts) businessItems += 1;
      }

      // Resolve shared Broker binding (Desktop shared mode or Web mode binding).
      let sharedBinding: BrokerBinding | undefined;
      if (options.hasPrivateStorage) {
        const selection = readSharedModeSelection(
          path.join(options.directory, "credential-sharing"),
          "graph-agent",
        );
        if (
          selection.selectedBackend === "shared" &&
          selection.vaultDirectory &&
          selection.clientId
        ) {
          sharedBinding = {
            vaultDirectory: selection.vaultDirectory,
            clientId: selection.clientId,
          };
        }
      } else {
        sharedBinding = options.brokerBinding;
      }

      if (sharedBinding && options.host) {
        try {
          brokerClient = await connectSharedBroker(
            options.host,
            sharedBinding.vaultDirectory,
            sharedBinding.clientId,
          );
          const sharedProbe = await probeSharedCredentialsForUpgrade(brokerClient, {
            providers,
            usageOnly: false,
            includeCustomProviders: true,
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
            (options.hasPrivateStorage && existsSync(sharedBinding.vaultDirectory)) ||
            (!options.hasPrivateStorage &&
              existsSync(sharedBinding.vaultDirectory) &&
              (
                await options.host
                  .inspect()
                  .catch(() => ({ installState: "not-installed" }))
              ).installState === "installed");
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
      if (existsSync(sqlitePath)) {
        backupFiles.push({
          sourcePath: sqlitePath,
          relativeName: "graph-agent.sqlite3",
          isSqlite: true,
        });
      }
      if (existsSync(appSettingsPath)) {
        backupFiles.push({
          sourcePath: appSettingsPath,
          relativeName: "app-settings.json",
        });
      }
      if (existsSync(privateBusinessPath)) {
        backupFiles.push({
          sourcePath: privateBusinessPath,
          relativeName: "private-business.json",
        });
      }
      if (existsSync(migrationStatePath)) {
        backupFiles.push({
          sourcePath: migrationStatePath,
          relativeName: path.join("credential-sharing", "migration-state.json"),
        });
      }
      backupFiles.push({
        sourcePath: path.join(options.directory, "data-version.json"),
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
      // 1. Pre-compute private-business.json re-encryption in memory before modifying disk.
      let nextPrivateBusinessContent: string | null = null;
      if (
        existsSync(privateBusinessPath) &&
        (privateCredentialIndices.length > 0 || privateHasLegacyAccounts)
      ) {
        const raw = JSON.parse(
          readFileSync(privateBusinessPath, "utf8"),
        ) as StoredPrivateFile;
        if (privateCredentialIndices.length > 0) {
          if (!options.cipher) {
            throw new AppError(
              "secure-storage",
              "系统安全存储不可用，无法升级私有凭据密文",
            );
          }
          const timestamp = now().toISOString();
          for (let i = 0; i < privateCredentialIndices.length; i++) {
            const idx = privateCredentialIndices[i]!;
            const cred = raw.credentials![idx]!;
            const decrypted = await options.cipher.decrypt(
              Buffer.from(cred.ciphertext, "base64"),
            );
            const envelope = JSON.parse(decrypted.plaintext) as CredentialEnvelope;
            const nextProvider = canonicalizeProviderId(envelope.provider);
            const nextEnvelope: CredentialEnvelope = {
              ...envelope,
              provider: nextProvider,
              dataVersion: CURRENT_CREDENTIAL_DATA_VERSION,
            };
            const encrypted = await options.cipher.encrypt(JSON.stringify(nextEnvelope));
            cred.ciphertext = Buffer.from(encrypted).toString("base64");
            cred.providerId = cred.providerId
              ? canonicalizeProviderId(cred.providerId)
              : nextProvider;
            cred.dataVersion = CURRENT_CREDENTIAL_DATA_VERSION;
            cred.updatedAt = timestamp;
            ctx.reportProgress(
              `正在升级私有凭据 (${i + 1}/${privateCredentialIndices.length})`,
              1,
            );
          }
        }
        if (
          privateHasLegacyAccounts &&
          raw.version === 1 &&
          Array.isArray(raw.accounts)
        ) {
          for (const acc of raw.accounts) {
            if (typeof acc.provider === "string") {
              acc.provider = canonicalizeProviderId(acc.provider);
            }
            if (typeof acc.offeringId === "string") {
              acc.offeringId = canonicalizeOfferingId(acc.offeringId);
            }
          }
          ctx.reportProgress("正在升级私有业务账号…", 1);
        }
        nextPrivateBusinessContent = JSON.stringify(raw);
      }

      // 2. Apply graph-agent.sqlite3 updates atomically after pre-checking unique indexes.
      if (
        sqlitePlan &&
        (sqlitePlan.accounts.length > 0 ||
          sqlitePlan.modelConfigs.length > 0 ||
          sqlitePlan.rateCards.length > 0 ||
          sqlitePlan.catalogs.length > 0 ||
          sqlitePlan.packs.length > 0 ||
          sqlitePlan.modelStateUpdate !== null ||
          sqlitePlan.clearProjectionCache)
      ) {
        const offeringKeys = new Set<string>();
        const accountKeys = new Set<string>();
        for (const cfg of sqlitePlan.allConfigsAfter) {
          if (cfg.accountId === null) {
            const key = JSON.stringify([
              cfg.providerId,
              cfg.offeringId,
              cfg.routeId,
              cfg.upstreamModelId,
            ]);
            if (offeringKeys.has(key)) {
              throw new AppError(
                "conflict",
                `升级 model_configs 时检测到接入点级唯一键冲突（${cfg.providerId}/${cfg.offeringId}/${cfg.upstreamModelId}）`,
              );
            }
            offeringKeys.add(key);
          } else {
            const key = JSON.stringify([
              cfg.accountId,
              cfg.providerId,
              cfg.offeringId,
              cfg.routeId,
              cfg.upstreamModelId,
            ]);
            if (accountKeys.has(key)) {
              throw new AppError(
                "conflict",
                `升级 model_configs 时检测到账号级唯一键冲突（${cfg.providerId}/${cfg.offeringId}/${cfg.upstreamModelId}）`,
              );
            }
            accountKeys.add(key);
          }
        }

        const db = new Database(sqlitePath, { nativeBinding: options.nativeBinding });
        try {
          db.pragma("foreign_keys = ON");
          db.pragma("busy_timeout = 5000");

          const commitTx = db.transaction(() => {
            if (sqlitePlan!.accounts.length > 0) {
              const updateAccount = db.prepare(
                "UPDATE accounts SET provider_id = ?, offering_id = ?, revision = revision + 1 WHERE account_id = ?",
              );
              const selectSources = hasTable(db, "account_sources")
                ? db.prepare(
                    "SELECT source, observed_json FROM account_sources WHERE account_id = ?",
                  )
                : null;
              const updateSource = hasTable(db, "account_sources")
                ? db.prepare(
                    "UPDATE account_sources SET observed_json = ? WHERE source = ? AND account_id = ?",
                  )
                : null;

              for (const acc of sqlitePlan!.accounts) {
                updateAccount.run(acc.nextProviderId, acc.nextOfferingId, acc.accountId);
                if (selectSources && updateSource) {
                  const sources = selectSources.all(acc.accountId) as Array<{
                    source: string;
                    observed_json: string;
                  }>;
                  for (const src of sources) {
                    const parsed = JSON.parse(src.observed_json) as Record<
                      string,
                      unknown
                    >;
                    let changed = false;
                    if (typeof parsed.provider === "string") {
                      const nextP = canonicalizeProviderId(parsed.provider);
                      if (nextP !== parsed.provider) {
                        parsed.provider = nextP;
                        changed = true;
                      }
                    }
                    if (typeof parsed.offeringId === "string") {
                      const nextO = canonicalizeOfferingId(parsed.offeringId);
                      if (nextO !== parsed.offeringId) {
                        parsed.offeringId = nextO;
                        changed = true;
                      }
                    }
                    if (changed) {
                      updateSource.run(JSON.stringify(parsed), src.source, acc.accountId);
                    }
                  }
                }
              }
            }

            if (sqlitePlan!.modelConfigs.length > 0) {
              const updateConfig = db.prepare(
                "UPDATE model_configs SET provider_id = ?, offering_id = ?, account_identity = ?, config_json = ? WHERE id = ?",
              );
              for (const cfg of sqlitePlan!.modelConfigs) {
                updateConfig.run(
                  cfg.nextProviderId,
                  cfg.nextOfferingId,
                  cfg.nextAccountIdentity,
                  cfg.nextConfigJson,
                  cfg.id,
                );
              }
            }

            if (sqlitePlan!.rateCards.length > 0) {
              const updateCard = db.prepare(
                "UPDATE model_rate_cards SET card_json = ? WHERE rate_card_id = ? AND revision = ?",
              );
              for (const card of sqlitePlan!.rateCards) {
                updateCard.run(card.nextCardJson, card.rateCardId, card.revision);
              }
            }

            if (sqlitePlan!.catalogs.length > 0) {
              if (sqlitePlan!.catalogsAreUnified) {
                const deleteUnifiedCatalog = db.prepare(
                  "DELETE FROM model_catalogs WHERE visibility_ref = ? AND provider_id = ? AND offering_id = ? AND account_id = ?",
                );
                for (const item of sqlitePlan!.catalogs) {
                  const k = item.oldKey;
                  deleteUnifiedCatalog.run(
                    k.visibility_ref,
                    k.provider_id,
                    k.offering_id,
                    k.account_id,
                  );
                }
              } else if (sqlitePlan!.catalogsHaveProviderId) {
                const deleteNewCatalog = db.prepare(
                  "DELETE FROM model_catalogs WHERE visibility_ref = ? AND provider_id = ? AND offering_id = ? AND account_id = ? AND protocol_family_id = ? AND family_binding_revision = ?",
                );
                const updateNewCatalog = db.prepare(
                  "UPDATE OR REPLACE model_catalogs SET provider_id = ?, offering_id = ?, family_binding_revision = ? WHERE visibility_ref = ? AND provider_id = ? AND offering_id = ? AND account_id = ? AND protocol_family_id = ? AND family_binding_revision = ?",
                );
                for (const item of sqlitePlan!.catalogs) {
                  const k = item.oldKey;
                  if (item.action === "delete") {
                    deleteNewCatalog.run(
                      k.visibility_ref,
                      k.provider_id,
                      k.offering_id,
                      k.account_id,
                      k.protocol_family_id,
                      k.family_binding_revision,
                    );
                  } else {
                    updateNewCatalog.run(
                      item.nextProviderId,
                      item.nextOfferingId,
                      item.nextFamilyBindingRevision,
                      k.visibility_ref,
                      k.provider_id,
                      k.offering_id,
                      k.account_id,
                      k.protocol_family_id,
                      k.family_binding_revision,
                    );
                  }
                }
              } else {
                const deleteOldCatalog = db.prepare(
                  "DELETE FROM model_catalogs WHERE visibility_ref = ? AND account_id = ? AND offering_id = ? AND route_id = ? AND binding_revision = ?",
                );
                for (const item of sqlitePlan!.catalogs) {
                  const k = item.oldKey;
                  deleteOldCatalog.run(
                    k.visibility_ref,
                    k.account_id,
                    k.offering_id,
                    k.route_id,
                    k.binding_revision,
                  );
                }
              }
            }

            if (sqlitePlan!.packs.length > 0) {
              const updatePack = db.prepare(
                "UPDATE model_packs SET digest = ?, content_json = ? WHERE revision = ?",
              );
              for (const pack of sqlitePlan!.packs) {
                updatePack.run(pack.nextDigest, pack.nextContentJson, pack.revision);
              }
            }

            if (sqlitePlan!.modelStateUpdate) {
              db.prepare("UPDATE model_state SET binding_revision = ? WHERE id = 1").run(
                sqlitePlan!.modelStateUpdate.nextBindingRevision,
              );
            }

            if (sqlitePlan!.clearProjectionCache) {
              db.prepare("DELETE FROM business_cache WHERE kind = 'projection'").run();
            }
          });
          commitTx.immediate();
        } finally {
          db.close();
        }

        const reportStep = (label: string, count: number): void => {
          for (let i = 0; i < count; i++) {
            ctx.reportProgress(`${label} (${i + 1}/${count})`, 1);
          }
        };
        if (sqlitePlan.accounts.length > 0)
          reportStep("正在升级业务库账号", sqlitePlan.accounts.length);
        if (sqlitePlan.modelConfigs.length > 0)
          reportStep("正在升级模型配置", sqlitePlan.modelConfigs.length);
        if (sqlitePlan.rateCards.length > 0)
          reportStep("正在升级价卡范围", sqlitePlan.rateCards.length);
        if (sqlitePlan.catalogs.length > 0)
          reportStep("正在升级模型目录缓存", sqlitePlan.catalogs.length);
        if (sqlitePlan.packs.length > 0)
          reportStep("正在升级外部模型预置包", sqlitePlan.packs.length);
        if (sqlitePlan.modelStateUpdate)
          ctx.reportProgress("正在更新默认测试模型状态…", 1);
        if (sqlitePlan.clearProjectionCache)
          ctx.reportProgress("正在清理旧版投影缓存…", 1);
      }

      // 3. Upgrade app-settings.json atomically (preserving provider.kimi.deviceId).
      if (appSettingRenames.length > 0 && existsSync(appSettingsPath)) {
        const raw = JSON.parse(
          readFileSync(appSettingsPath, "utf8"),
        ) as StoredPrivateFile;
        if (Array.isArray(raw.settings)) {
          const existingKeys = new Set(raw.settings.map(([k]) => k));
          const renameMap = new Map(appSettingRenames.map(r => [r.oldKey, r.nextKey]));
          const nextSettings: Array<[string, unknown]> = [];
          for (const [key, value] of raw.settings) {
            const targetKey = renameMap.get(key);
            if (!targetKey) {
              nextSettings.push([key, value]);
            } else if (!existingKeys.has(targetKey)) {
              nextSettings.push([targetKey, value]);
              existingKeys.add(targetKey);
            }
          }
          raw.settings = nextSettings;
          writeFileAtomically(appSettingsPath, JSON.stringify(raw));
          for (let i = 0; i < appSettingRenames.length; i++) {
            ctx.reportProgress(
              `正在升级应用设置 (${i + 1}/${appSettingRenames.length})`,
              1,
            );
          }
        }
      }

      // 4. Write upgraded private-business.json atomically.
      if (nextPrivateBusinessContent !== null) {
        writeFileAtomically(privateBusinessPath, nextPrivateBusinessContent);
      }

      // 5. Upgrade migration-state.json atomically.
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
        options.directory,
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
        options.directory,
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
