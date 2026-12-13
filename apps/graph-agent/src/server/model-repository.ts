import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import type {
  CatalogAnomaly,
  EndpointDeclarationState,
  EndpointProtocol,
  JsonValue,
  ModelCatalogSourceKind,
  ModelFacts,
  ModelOverrides,
  ModelParameters,
  ModelPrice,
  ModelType,
  RateCard,
  UpstreamEndpointDeclaration,
} from "@astra-conductor/contract/graph-agent";
import { AppError } from "@astra-conductor/core/internal";
import {
  bundledModelPack,
  validateModelPack,
  type ValidatedPack,
  type PresetSnapshot,
} from "./model-pack.js";

/** Initial v2 schema kept intact so historical migrations 2..6 replay cleanly from scratch. */
export const modelSchema = `
CREATE TABLE model_packs (revision TEXT PRIMARY KEY, schema_version INTEGER NOT NULL, digest TEXT NOT NULL, content_json TEXT NOT NULL);
CREATE TABLE model_catalogs (visibility_ref TEXT NOT NULL, account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE, offering_id TEXT NOT NULL, route_id TEXT NOT NULL, binding_revision TEXT NOT NULL, retrieved_at TEXT NOT NULL, catalog_revision TEXT NOT NULL, entries_json TEXT NOT NULL, PRIMARY KEY(visibility_ref,account_id,offering_id,route_id,binding_revision));
CREATE TABLE model_configs (id INTEGER PRIMARY KEY, provider_id TEXT NOT NULL, offering_id TEXT NOT NULL, route_id TEXT NOT NULL, upstream_model_id TEXT NOT NULL, account_id TEXT REFERENCES accounts(account_id) ON DELETE CASCADE, account_identity TEXT, model_type TEXT NOT NULL, config_json TEXT NOT NULL);
CREATE UNIQUE INDEX model_configs_offering ON model_configs(provider_id,offering_id,route_id,upstream_model_id) WHERE account_id IS NULL;
CREATE UNIQUE INDEX model_configs_account ON model_configs(account_id,provider_id,offering_id,route_id,upstream_model_id) WHERE account_id IS NOT NULL;
CREATE TABLE model_rate_cards (rate_card_id TEXT NOT NULL, revision TEXT NOT NULL, card_json TEXT NOT NULL,PRIMARY KEY(rate_card_id,revision));
CREATE TABLE model_state (id INTEGER PRIMARY KEY CHECK(id=1), settings_revision TEXT NOT NULL, active_pack TEXT NOT NULL REFERENCES model_packs(revision),previous_pack TEXT REFERENCES model_packs(revision), selected_config_id INTEGER REFERENCES model_configs(id) ON DELETE SET NULL, operation_id TEXT, profile_id TEXT,binding_revision TEXT);
`;

export interface AccountCatalogKey {
  visibilityRef: string;
  providerId: string;
  offeringId: string;
  accountId: string;
}

export interface StoredCatalogSource {
  fetchedAt: string;
  catalogRevision: string;
  bindingRevision: string | null;
  incomplete?: boolean;
  lastError?: { code: string; message: string };
}

export interface StoredModelObservation {
  rawModelId: string;
  bindingRevision: string | null;
  /** Per-source raw facts preserved for incremental single-source refresh/invalidation. */
  facts?: Partial<ModelFacts>;
  displayName?: string;
  prices?: ModelPrice[];
  endpointDeclarations?: UpstreamEndpointDeclaration[];
  endpointDeclarationState?: EndpointDeclarationState;
  catalogRateCard?: RateCard;
  catalogParameters?: Partial<ModelParameters>;
}

export interface StoredCatalogModel {
  modelId: string;
  displayName: string;
  observedBy: Partial<Record<ModelCatalogSourceKind, StoredModelObservation>>;
  /** Single modelType when unambiguous; null when unverified or conflicting. */
  modelType?: ModelType | null;
  catalogAnomaly?: CatalogAnomaly;
  facts: Partial<ModelFacts>;
  fieldSources?: Partial<Record<keyof ModelFacts, ModelCatalogSourceKind>>;
  /** Sparse per-field differences across catalog sources (omitted when no conflict). */
  fieldDiffs?: {
    [K in keyof ModelFacts]?: Partial<Record<ModelCatalogSourceKind, ModelFacts[K]>>;
  };
  endpointDeclarations?: UpstreamEndpointDeclaration[];
  endpointDeclarationState?: EndpointDeclarationState;
  prices?: ModelPrice[];
  catalogRateCard?: RateCard;
  catalogParameters?: Partial<ModelParameters>;
  /** Per-catalog-source raw extras (e.g. NewAPI endpointTypes/billing, OpenRouter canonicalSlug). */
  sourceExtras?: Partial<Record<ModelCatalogSourceKind, Record<string, JsonValue>>>;
}

export interface StoredAccountCatalog {
  updatedAt: string;
  sources: Partial<Record<ModelCatalogSourceKind, StoredCatalogSource>>;
  models: StoredCatalogModel[];
}

export interface ConfigKey {
  providerId: string;
  offeringId: string;
  modelId: string;
  accountId: string | null;
}

export type StoredOverrideLayer = Omit<ModelOverrides, "rateCard"> & {
  updatedAt: string;
  revision: string;
  presetSnapshot?: PresetSnapshot;
  stamps?: Record<string, { revision: string; updatedAt: string }>;
  cardRefs?: Record<string, [string, string]>;
  planPrices?: Record<string, ModelOverrides["prices"]>;
};

export interface ModelConfigDocument {
  displayName?: string;
  /** Manual registration is decoupled from route bindingRevision. */
  manual?: { visibilityRef: string; registeredAt: string };
  /** Model-level custom endpoint selection storing pure EndpointProtocol[]. */
  endpoints?: { mode: "custom"; selected: EndpointProtocol[] };
  /** Unified overrides applied to all selected endpoints. */
  shared?: StoredOverrideLayer;
  /** Sparse per-endpoint overrides keyed by EndpointProtocol. */
  endpointOverrides?: Partial<Record<EndpointProtocol, StoredOverrideLayer>>;
}

export interface ConfigRow extends ConfigKey {
  id: number;
  accountIdentity: string | null;
  modelType: ModelType | null;
  document: ModelConfigDocument;
}

interface ConfigRecord extends Omit<ConfigRow, "document"> {
  configJson: string;
}

const columns = `id,provider_id AS providerId,offering_id AS offeringId,upstream_model_id AS modelId,account_id AS accountId,account_identity AS accountIdentity,model_type AS modelType,config_json AS configJson`;
const predicate = `provider_id=@providerId AND offering_id=@offeringId AND upstream_model_id=@modelId AND account_id IS @accountId`;

function config(row: ConfigRecord): ConfigRow {
  const { configJson, ...values } = row;
  return { ...values, document: JSON.parse(configJson) as ModelConfigDocument };
}

export function isLayerEmpty(layer?: StoredOverrideLayer): boolean {
  if (!layer) return true;
  if (Object.keys(layer.facts ?? {}).length > 0) return false;
  if ((layer.prices ?? []).length > 0) return false;
  if (Object.keys(layer.parameters ?? {}).length > 0) return false;
  if (layer.presetKey) return false;
  if (layer.presetOverRemote !== undefined) return false;
  if (layer.ratePlanKey && layer.ratePlanKey !== "default") return false;
  if (layer.cardRefs && Object.keys(layer.cardRefs).length > 0) return false;
  if (
    layer.planPrices &&
    Object.values(layer.planPrices).some((items) => Array.isArray(items) && items.length > 0)
  )
    return false;
  return true;
}

export function compactConfigDocument(doc: ModelConfigDocument): ModelConfigDocument {
  const next: ModelConfigDocument = {};
  if (doc.displayName) next.displayName = doc.displayName;
  if (doc.manual) next.manual = doc.manual;
  if (doc.endpoints?.selected.length) next.endpoints = doc.endpoints;
  if (!isLayerEmpty(doc.shared)) next.shared = doc.shared;
  if (doc.endpointOverrides) {
    const kept: Partial<Record<EndpointProtocol, StoredOverrideLayer>> = {};
    for (const [proto, layer] of Object.entries(doc.endpointOverrides) as [
      EndpointProtocol,
      StoredOverrideLayer | undefined,
    ][]) {
      if (!isLayerEmpty(layer)) kept[proto] = layer;
    }
    if (Object.keys(kept).length > 0) next.endpointOverrides = kept;
  }
  return next;
}

export function isConfigEmpty(doc: ModelConfigDocument, modelType: ModelType | null): boolean {
  const compact = compactConfigDocument(doc);
  return (
    !compact.displayName &&
    !compact.manual &&
    !modelType &&
    !compact.endpoints &&
    !compact.shared &&
    !compact.endpointOverrides
  );
}

export interface ModelState {
  revision: string;
  active: string;
  previous: string | null;
  selectedId: number | null;
  protocol: EndpointProtocol | null;
  operation: string | null;
  ioProfile: string | null;
  bindingRevision: string | null;
}

export function settingsConflict(): never {
  throw new AppError("conflict", "配置修订已变更，请重新读取后再保存");
}

export const BUNDLED_PACK_TOKEN = "$bundled";

export class GraphModelRepository {
  private cachedPack?: ValidatedPack;
  constructor(private readonly db: Database.Database) {
    this.db.transaction(() => {
      if (this.db.prepare("SELECT 1 FROM model_state WHERE id=1").get()) return;
      this.db
        .prepare("INSERT INTO model_state(id,settings_revision,active_pack) VALUES(1,?,?)")
        .run("0", BUNDLED_PACK_TOKEN);
    })();
  }
  private rawState(): ModelState {
    return this.db
      .prepare(
        `SELECT settings_revision AS revision,active_pack AS active,previous_pack AS previous,selected_config_id AS selectedId,protocol AS protocol,operation_id AS operation,profile_id AS ioProfile,binding_revision AS bindingRevision FROM model_state WHERE id=1`,
      )
      .get() as ModelState;
  }
  state(): ModelState {
    const raw = this.rawState();
    const bundledRevision = bundledModelPack().document.revision;
    return {
      ...raw,
      active: raw.active === BUNDLED_PACK_TOKEN ? bundledRevision : raw.active,
      previous: raw.previous === BUNDLED_PACK_TOKEN ? bundledRevision : raw.previous,
    };
  }
  activePack(active = this.state().active): ValidatedPack {
    const bundled = bundledModelPack();
    if (active === BUNDLED_PACK_TOKEN || active === bundled.document.revision) {
      return bundled;
    }
    if (this.cachedPack?.document.revision !== active) {
      const row = this.db
        .prepare("SELECT digest,content_json FROM model_packs WHERE revision=?")
        .get(active) as { digest: string; content_json: string } | undefined;
      if (!row) return bundled;
      const pack = validateModelPack(JSON.parse(row.content_json));
      if (pack.document.revision !== active || pack.digest !== row.digest)
        throw new AppError("storage", "业务库的活动预置与保存的修订或摘要不符");
      this.cachedPack = pack;
    }
    return this.cachedPack;
  }
  private savePack(pack: ValidatedPack): string {
    const bundled = bundledModelPack();
    const { revision } = pack.document;
    if (revision === bundled.document.revision) {
      if (pack.digest !== bundled.digest)
        throw new AppError("validation", "此预置修订已存在且内容不同");
      return BUNDLED_PACK_TOKEN;
    }
    const old = this.db.prepare("SELECT digest FROM model_packs WHERE revision=?").get(revision) as
      | { digest: string }
      | undefined;
    if (old && old.digest !== pack.digest)
      throw new AppError("validation", "此预置修订已存在且内容不同");
    if (!old)
      this.db
        .prepare("INSERT INTO model_packs VALUES(?,?,?,?)")
        .run(revision, 2, pack.digest, JSON.stringify(pack.document));
    return revision;
  }
  activate(pack?: ValidatedPack) {
    const state = this.rawState();
    const nextToken = pack ? this.savePack(pack) : state.previous;
    if (!nextToken) throw new AppError("not-found", "没有可回滚的预置清单");
    if (nextToken !== state.active)
      this.db
        .prepare("UPDATE model_state SET previous_pack=active_pack,active_pack=? WHERE id=1")
        .run(nextToken);
  }
  simulate<T>(readCandidate: () => T): T {
    this.db.exec("SAVEPOINT model_preview");
    try {
      return readCandidate();
    } finally {
      this.db.exec("ROLLBACK TO model_preview; RELEASE model_preview");
    }
  }
  edit(revision: string, mutation: () => void) {
    this.db
      .transaction(() => {
        if (this.state().revision !== revision) settingsConflict();
        mutation();
        this.db.prepare("UPDATE model_state SET settings_revision=? WHERE id=1").run(randomUUID());
      })
      .immediate();
  }
  getAccountCatalog(key: AccountCatalogKey): StoredAccountCatalog | undefined {
    const row = this.db
      .prepare(
        `SELECT updated_at AS updatedAt,sources_json AS sourcesJson,models_json AS modelsJson FROM model_catalogs WHERE visibility_ref=@visibilityRef AND provider_id=@providerId AND offering_id=@offeringId AND account_id=@accountId`,
      )
      .get(key) as { updatedAt: string; sourcesJson: string; modelsJson: string } | undefined;
    if (!row) return undefined;
    return {
      updatedAt: row.updatedAt,
      sources: JSON.parse(row.sourcesJson) as StoredAccountCatalog["sources"],
      models: JSON.parse(row.modelsJson) as StoredCatalogModel[],
    };
  }
  saveAccountCatalog(key: AccountCatalogKey, catalog: StoredAccountCatalog) {
    this.db
      .prepare(
        `INSERT INTO model_catalogs(visibility_ref,provider_id,offering_id,account_id,updated_at,sources_json,models_json)
         VALUES(@visibilityRef,@providerId,@offeringId,@accountId,@updatedAt,@sourcesJson,@modelsJson)
         ON CONFLICT(visibility_ref,provider_id,offering_id,account_id)
         DO UPDATE SET updated_at=excluded.updated_at,sources_json=excluded.sources_json,models_json=excluded.models_json`,
      )
      .run({
        ...key,
        updatedAt: catalog.updatedAt,
        sourcesJson: JSON.stringify(catalog.sources),
        modelsJson: JSON.stringify(catalog.models),
      });
  }
  removeAccountCatalog(key: AccountCatalogKey) {
    this.db
      .prepare(
        "DELETE FROM model_catalogs WHERE visibility_ref=@visibilityRef AND provider_id=@providerId AND offering_id=@offeringId AND account_id=@accountId",
      )
      .run(key);
  }
  get(key: ConfigKey): ConfigRow | undefined {
    const row = this.db
      .prepare(`SELECT ${columns} FROM model_configs WHERE ${predicate}`)
      .get(key) as ConfigRecord | undefined;
    return row && config(row);
  }
  byId(id: number | null): ConfigRow | undefined {
    if (id === null) return;
    const row = this.db.prepare(`SELECT ${columns} FROM model_configs WHERE id=?`).get(id) as
      | ConfigRecord
      | undefined;
    return row && config(row);
  }
  listForOffering(providerId: string, offeringId: string, accountId: string | null): ConfigRow[] {
    return (
      this.db
        .prepare(
          `SELECT ${columns} FROM model_configs WHERE provider_id=? AND offering_id=? AND account_id IS ?`,
        )
        .all(providerId, offeringId, accountId) as ConfigRecord[]
    ).map(config);
  }
  listAccountConfigs(providerId: string, offeringId: string, modelId: string): ConfigRow[] {
    return (
      this.db
        .prepare(
          `SELECT ${columns} FROM model_configs WHERE provider_id=? AND offering_id=? AND upstream_model_id=? AND account_id IS NOT NULL`,
        )
        .all(providerId, offeringId, modelId) as ConfigRecord[]
    ).map(config);
  }
  /** Save unified model config; deletes row automatically when all fields are empty. */
  save(
    key: ConfigKey,
    accountIdentity: string | null,
    modelType: ModelType | null,
    document: ModelConfigDocument,
  ): number | null {
    const existing = this.get(key);
    if (existing && existing.accountIdentity !== accountIdentity)
      throw new AppError("conflict", "保存配置的账号身份与当前账号不符");
    const compact = compactConfigDocument(document);
    if (isConfigEmpty(compact, modelType)) {
      if (existing) this.remove(existing.id);
      return null;
    }
    const json = JSON.stringify(compact);
    if (existing) {
      this.db
        .prepare("UPDATE model_configs SET model_type=?,config_json=? WHERE id=?")
        .run(modelType, json, existing.id);
      return existing.id;
    }
    return Number(
      this.db
        .prepare(
          "INSERT INTO model_configs(provider_id,offering_id,upstream_model_id,account_id,account_identity,model_type,config_json) VALUES(@providerId,@offeringId,@modelId,@accountId,@accountIdentity,@modelType,@json)",
        )
        .run({ ...key, accountIdentity, modelType, json }).lastInsertRowid,
    );
  }
  /** Ensure a lightweight row exists for model_state.selected_config_id FK without writing user overrides or modelType. */
  ensureRow(key: ConfigKey, accountIdentity: string | null): number {
    const existing = this.get(key);
    if (existing) {
      if (existing.accountIdentity !== accountIdentity)
        throw new AppError("conflict", "保存配置的账号身份与当前账号不符");
      return existing.id;
    }
    return Number(
      this.db
        .prepare(
          "INSERT INTO model_configs(provider_id,offering_id,upstream_model_id,account_id,account_identity,model_type,config_json) VALUES(@providerId,@offeringId,@modelId,@accountId,@accountIdentity,NULL,'{}')",
        )
        .run({ ...key, accountIdentity }).lastInsertRowid,
    );
  }
  remove(id: number) {
    this.db.prepare("DELETE FROM model_configs WHERE id=?").run(id);
  }
  select(
    id: number | null,
    protocol: EndpointProtocol | null,
    operation: string | null,
    profile: string | null,
    binding: string | null,
  ) {
    const prevId = this.rawState().selectedId;
    this.db
      .prepare(
        "UPDATE model_state SET selected_config_id=?,protocol=?,operation_id=?,profile_id=?,binding_revision=? WHERE id=1",
      )
      .run(id, protocol, operation, profile, binding);
    if (prevId !== null && prevId !== id) {
      const prev = this.byId(prevId);
      if (prev && isConfigEmpty(prev.document, prev.modelType)) {
        this.remove(prevId);
      }
    }
  }
  card(ref?: [string, string]): RateCard | undefined {
    if (!ref) return;
    const row = this.db
      .prepare("SELECT card_json FROM model_rate_cards WHERE rate_card_id=? AND revision=?")
      .get(...ref) as { card_json: string } | undefined;
    return row && (JSON.parse(row.card_json) as RateCard);
  }
  saveCard(card: RateCard): [string, string] {
    const old = this.card([card.rateCardId, card.revision]);
    if (old && JSON.stringify(old) !== JSON.stringify(card))
      card = { ...card, revision: randomUUID() };
    this.db
      .prepare("INSERT OR IGNORE INTO model_rate_cards VALUES(?,?,?)")
      .run(card.rateCardId, card.revision, JSON.stringify(card));
    return [card.rateCardId, card.revision];
  }
}
