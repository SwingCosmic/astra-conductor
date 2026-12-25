import type {
  CatalogDiscoveryMode,
  EndpointDeclarationState,
  EndpointProtocol,
  ModelCatalogSourceKind,
  ProtocolFamily,
  ModelPresetOption,
  ModelType,
  RateCard,
  BillingEstimate,
  BillingWorkload,
  ModelPriceField,
  ModelPrice,
  ModelFieldValues,
  FieldSource,
  ModelParameters,
  ActionAvailability,
  BackendContext,
  ChangedEvent,
  CommandContext,
  CommonViewScope,
  JsonValue,
  ModelFacts,
  ModelPriceKey,
  ModelSelection,
  ProviderRouteSelectionInput,
  ProviderOperation,
  PublicError,
  ReadyEvent,
  ServiceResult,
  UpstreamEndpointDeclaration,
  ViewStamp,
} from "../common/index.js";
import type { NativeChatProtocol } from "./chat.js";

export type ServerToolActivation = "automatic" | "declaration";
export type ServerToolSource = "preset" | "manual";

export interface ServerToolConfigInput {
  name: string;
  description?: string;
  standardName?: string;
  protocols: NativeChatProtocol[];
}

export interface ServerToolConfig extends ServerToolConfigInput {
  source?: ServerToolSource;
}

export interface ServerToolCallingInput {
  enabled: boolean;
  tools: ServerToolConfigInput[];
}

export interface ServerToolCallingConfig {
  enabled: boolean;
  tools: ServerToolConfig[];
}

export type ServerToolExclusionReasonCode =
  | "disabled"
  | "non-chat-model"
  | "protocol-mismatch"
  | "protocol-disabled"
  | "model-mismatch"
  | "region-mismatch"
  | "preset-unavailable"
  | "preset-removed"
  | "pending-verification"
  | "adapter-unavailable";

export interface ServerToolPresetCandidate {
  name: string;
  standardName?: string;
  label: string;
  protocols: NativeChatProtocol[];
  activation: ServerToolActivation;
  modelIds?: string[];
  notes?: string;
  referenceUrls: string[];
  verificationStatus: "verified" | "pending-verification";
  unverifiedReason?: string;
}

export interface ResolvedServerToolEntry {
  name: string;
  description?: string;
  standardName?: string;
  label?: string;
  protocols: NativeChatProtocol[];
  source: ServerToolSource;
  activation: ServerToolActivation | "unknown";
  matched: boolean;
  activeProtocols: NativeChatProtocol[];
  exclusionCode?: ServerToolExclusionReasonCode;
  exclusionReason?: string;
}

export type ServerToolEffectiveLayer =
  | "account-endpoint"
  | "account-shared"
  | "offering-endpoint"
  | "offering-shared"
  | "preset"
  | "default";

export interface ServerToolCallingView {
  enabled: boolean;
  tools: ResolvedServerToolEntry[];
  source: FieldSource | null;
  effectiveLayer: ServerToolEffectiveLayer;
  hasOwnOverride: boolean;
  /** 当前接入点支持的聊天协议列表，用于限制适用协议选项。 */
  availableProtocols: NativeChatProtocol[];
  presetsStatus: "ready" | "unavailable";
  presetsUnavailableReason?: string;
  presetsRevision?: string;
  presets: ServerToolPresetCandidate[];
}

export interface PreviewMatchedServerTool {
  name: string;
  description?: string;
  standardName?: string;
  label?: string;
  source: ServerToolSource;
  activation: ServerToolActivation;
}

export interface PreviewExcludedServerTool {
  name: string;
  description?: string;
  standardName?: string;
  label?: string;
  source: ServerToolSource;
  code: ServerToolExclusionReasonCode;
  reason: string;
}

export interface ModelRequestPreviewServerTools {
  enabled: boolean;
  protocol: EndpointProtocol;
  matched: PreviewMatchedServerTool[];
  excluded: PreviewExcludedServerTool[];
}

/** GraphAgent 内置工具目录的标准名称列表，供 UI 选择或映射参考。 */
export const graphAgentStandardToolNames = [
  "web_search",
  "web_extract",
  "web_crawl",
  "execute_code",
  "media_view",
  "http_request",
  "http_download",
  "result_read",
  "files_list",
  "files_read",
  "files_search",
  "files_write",
  "files_edit",
  "files_prepare",
  "files_apply",
  "files_diff",
  "files_patch_create",
  "files_merge",
  "process_exec",
  "terminal_run",
  "process_read",
  "process_write",
  "process_wait",
  "process_cancel",
  "process_list",
  "ask_user",
  "todo_read",
  "todo_update",
  "git_status",
  "git_diff",
  "git_log",
  "git_stage",
  "git_commit",
] as const;

/** Wire inputs may select the single registered endpoint of a specialised family. */
export type ModelCommandInput<T> = {
  [K in keyof T]: K extends "selection"
    ? T[K] extends ModelSelection
      ? ProviderRouteSelectionInput
      : T[K]
    : K extends "choice" | "draft"
      ? ModelCommandInput<T[K]>
      : T[K];
};
export interface ModelRefSelection {
  providerId: string;
  accountId: string;
  modelId: string;
  protocol?: EndpointProtocol;
}
export interface ModelTypeConflictEntry {
  source: ModelCatalogSourceKind;
  modelType: ModelType;
}
export interface CatalogAnomaly {
  kind: "model-type-conflict";
  conflicts: ModelTypeConflictEntry[];
}
export interface OpenRouterSkippedField {
  field: string;
  label: string;
  reason: string;
}
export interface MatchOpenRouterRequest extends CommandContext {
  selection: ModelRefSelection;
  expectedBindingRevision?: string;
  expectedSettingsRevision: string;
  scope: "account" | "offering";
  vendor?: string;
  modelType: ModelType;
  operation: ProviderOperation;
  draftRevision: string;
}
export interface ModelImportSource {
  modelId: string;
  observedAt: string;
  referenceUrl: string;
}
export interface OpenRouterCandidate extends ModelImportSource {
  matchId: string;
  displayName: string;
  modelTypes: ModelType[];
  changes: ModelFieldChange[];
  parameterChanges: ModelParameterChange[];
  priceChanges: ModelPriceChange[];
  rateCard?: RateCard;
  skipped: OpenRouterSkippedField[];
}
export interface OpenRouterMatches {
  draftRevision: string;
  candidates: OpenRouterCandidate[];
}
export type ModelListStatusFilter =
  | "all"
  | "configured"
  | "executable"
  | "anomaly"
  | "unadapted";
export interface ListModelsRequest {
  providerId: string;
  offeringId: string;
  accountId: string;
  scope: "account" | "offering";
  protocolFamily?: ProtocolFamily;
  protocol?: EndpointProtocol;
  status?: ModelListStatusFilter;
  modelType?: ModelType;
  search?: string;
  page?: number;
  pageSize?: number;
}
export interface CatalogSourceSummary {
  source: ModelCatalogSourceKind;
  state: "not-loaded" | "ready" | "error";
  fetchedAt: string | null;
  catalogRevision: string | null;
  modelCount: number;
  error: PublicError | null;
}
export type ModelFamilySource = "account" | "offering" | "preset" | null;
export interface ModelFamilyOption {
  name: string;
  iconKey: string | null;
}
export interface ModelListItem {
  modelId: string;
  displayName: string;
  family?: string | null;
  familyIconKey?: string | null;
  presence: "remote" | "manual" | "remote-and-manual" | "missing";
  configured: boolean;
  executable: boolean;
  modelType: ModelType | null;
  typeSource: ModelTypeSource;
  typeSourceLabel: string;
  catalogAnomaly?: CatalogAnomaly;
  inputModalities: string[];
  outputModalities: string[];
  effectiveEndpointCount: number;
  effectiveProtocols: EndpointProtocol[];
  configuredProtocols: EndpointProtocol[];
  unadaptedProtocolCount: number;
}
export interface ModelListPage {
  providerId: string;
  offeringId: string;
  accountId: string;
  scope: "account" | "offering";
  discoveryMode: CatalogDiscoveryMode;
  catalog: CatalogState;
  refreshing: boolean;
  incomplete: boolean;
  sources: CatalogSourceSummary[];
  total: number;
  page: number;
  pageSize: number;
  counts: {
    all: number;
    configured: number;
    executable: number;
    anomaly: number;
    unadapted: number;
  };
  items: ModelListItem[];
}
export interface ReadModelDetailRequest {
  providerId: string;
  offeringId: string;
  accountId: string;
  scope: "account" | "offering";
  modelId: string;
}
export interface ModelDetailView {
  providerId: string;
  offeringId: string;
  accountId: string;
  scope: "account" | "offering";
  modelId: string;
  displayName: string;
  family?: string | null;
  familyIconKey?: string | null;
  familyOverride?: string | null;
  familySource?: ModelFamilySource;
  autoFamily?: string | null;
  presence: "remote" | "manual" | "remote-and-manual" | "missing";
  modelType: ModelType | null;
  typeSource: ModelTypeSource;
  typeSourceLabel: string;
  catalogAnomaly?: CatalogAnomaly;
  settingsRevision: string;
  endpointSupport: ModelEndpointSupport;
  sharedEntry: ModelEntryView | null;
  endpointEntries: Partial<Record<EndpointProtocol, ModelEntryView>>;
  overriddenProtocols: EndpointProtocol[];
  sources: AggregatedModelSource[];
  summaryFields: AggregatedModelFields;
  fieldConflicts: AggregatedFieldConflict[];
  familyVariants: AggregatedModelFamilyVariant[];
  endpointDeclarations: UpstreamEndpointDeclaration[];
  endpointDeclarationState: EndpointDeclarationState;
  catalogPrices: ModelPrice[];
  catalogRateCard: RateCard | null;
  sourceExtras?: Partial<Record<ModelCatalogSourceKind, Record<string, JsonValue>>>;
}
export interface AccountCatalogSummary {
  providerId: string;
  offeringId: string;
  accountId: string;
  accountDisplayName: string;
  discoveryMode: CatalogDiscoveryMode;
  catalog: CatalogState;
  refreshing: boolean;
  incomplete: boolean;
  sources: CatalogSourceSummary[];
  families: ProtocolFamily[];
  endpoints: FamilyEndpointSummary[];
  refresh: ActionAvailability;
  register: ActionAvailability;
  configuredModels: Array<{ modelId: string; displayName: string }>;
}
export interface ChatCandidateEndpoint {
  protocol: NativeChatProtocol;
  protocolFamily: ProtocolFamily;
  label: string;
  relativePath: string;
  bindingRevision: string;
  reasoningMode: ModelFacts["reasoningMode"];
  reasoningOutputMode: ModelFacts["reasoningOutputMode"];
  effortLevels: string[];
  defaultEffort: string | null;
  defaultThinkingEnabled: boolean;
  contextWindow: number | null;
  maxOutputTokens: number | null;
  parameters: ModelParameters;
}

export interface ChatCandidateModel {
  modelId: string;
  displayName: string;
  family?: string | null;
  familyIconKey?: string | null;
  presence: "remote" | "manual" | "remote-and-manual";
  endpoints: ChatCandidateEndpoint[];
}

export interface ChatCandidateAccount {
  providerId: string;
  providerDisplayName: string;
  providerIconKey?: string | null;
  providerIcon?: string | null;
  providerTemplateKind?: string | null;
  offeringId: string;
  offeringDisplayName: string;
  accountId: string;
  accountDisplayName: string;
  discoveryMode: CatalogDiscoveryMode;
  catalog: CatalogState;
  refreshing: boolean;
  incomplete: boolean;
  access: ActionAvailability;
  refresh: ActionAvailability;
  models: ChatCandidateModel[];
}

export interface ChatCandidatesSnapshot {
  instanceId: string;
  contextId: string;
  settingsRevision: string;
  generatedAt: string;
  accounts: ChatCandidateAccount[];
}

export interface IGraphAgentModelService {
  listChatCandidates(): Promise<ServiceResult<ChatCandidatesSnapshot>>;
  listModels(input: ListModelsRequest): Promise<ServiceResult<ModelListPage>>;
  readModelDetail(input: ReadModelDetailRequest): Promise<ServiceResult<ModelDetailView>>;
  matchOpenRouter(
    input: ModelCommandInput<MatchOpenRouterRequest>,
  ): Promise<ServiceResult<OpenRouterMatches>>;
  readEndpointSelection(
    input: ReadEndpointSelectionRequest,
  ): Promise<ServiceResult<ModelEndpointSupport>>;
  saveEndpointSelection(
    input: SaveEndpointSelectionRequest,
  ): Promise<ServiceResult<GraphModelSnapshot>>;
  estimateModelCost(
    input: EstimateModelCostRequest,
  ): Promise<ServiceResult<BillingEstimate>>;
  previewModelDraft(
    input: ModelCommandInput<SaveModelDraftRequest>,
  ): Promise<ServiceResult<ModelEntryView>>;
  saveModelDraft(
    input: ModelCommandInput<SaveModelDraftRequest>,
  ): Promise<ServiceResult<GraphModelSnapshot>>;
  changeModelPack(
    input: ChangeModelPackRequest,
  ): Promise<ServiceResult<GraphModelSnapshot>>;
  getSnapshot(): Promise<ServiceResult<GraphModelSnapshot>>;
  subscribe(listener: (event: GraphModelChangedEvent) => void): () => void;
  refreshCatalog(
    input: RefreshCatalogRequest,
  ): Promise<ServiceResult<GraphModelSnapshot>>;
  editManualModel(
    input: ModelCommandInput<EditManualModelRequest>,
  ): Promise<ServiceResult<GraphModelSnapshot>>;
  selectPreset(
    input: ModelCommandInput<SelectPresetRequest>,
  ): Promise<ServiceResult<GraphModelSnapshot>>;
  editModelOverrides(
    input: ModelCommandInput<EditModelOverrideRequest>,
  ): Promise<ServiceResult<GraphModelSnapshot>>;
  previewRequest(
    input: ModelCommandInput<PreviewModelRequest>,
  ): Promise<ServiceResult<ModelRequestPreview>>;
}

export type ModelTypeSource = "user" | "remote" | "preset" | "series" | "unverified";

export interface ModelOverrides {
  importSources?: Record<string, ModelImportSource>;
  facts: Partial<ModelFacts>;
  prices: Array<ModelPriceKey & { amount: string | null }>;
  parameters: Partial<ModelParameters>;
  serverToolCalling?: ServerToolCallingConfig;
  presetKey?: string;
  /** 取预置值、排在远端目录之前的事实字段。未记录时沿用上一作用域。 */
  presetOverRemote?: string[];
  rateCard?: RateCard;
  ratePlanKey?: string;
  rateCards?: Record<string, RateCard>;
}

export interface ModelParameterRule {
  type: "string" | "number" | "integer" | "boolean";
  minimum?: number;
  maximum?: number;
  choices?: Array<string | number | boolean>;
  unit?: string;
}
export interface ModelParameterTemplate {
  id: string;
  operation: ProviderOperation;
  fields: Partial<Record<keyof ModelParameters, ModelParameterRule>>;
}

export interface ModelIOProfile {
  kind: string;
  requiredInputs: string[];
  optionalInputs: string[];
  outputs: string[];
}

/** One selectable price row of an entry, expanded server-side from prices or a rate card. */
export interface CatalogQuote {
  /** Stable filter key: kind/unit, or meter with denominator and rounding. */
  meter: string;
  meterLabel: string;
  /** Full condition text including scope, entitlement and band parts. */
  condition: string;
  currency: string;
  amount: string | null;
  access: string;
  /** Source card of the row; null when no card exists and base prices are quoted. */
  planKey: string | null;
}

export interface ModelEntryView {
  parameterTemplate: ModelParameterTemplate;
  modelType: ModelType;
  operation: ProviderOperation;
  ioProfile: string;
  ioProfiles: ModelIOProfile[];
  parameters: ModelParameters;
  accountOverrides: ModelOverrides;
  offeringOverrides: ModelOverrides;
  parameterSources: Partial<
    Record<keyof ModelParameters, "account" | "offering" | "preset" | "remote">
  >;
  rateCard: RateCard | null;
  ratePlanKey: string;
  rateCards: Record<string, RateCard>;
  quotes: CatalogQuote[];
  routeFacts: Partial<ModelFacts>;
  /** 型号在当前证据下的全部类型。空数组表示待核实。 */
  modelTypes: ModelType[];
  typeSource: ModelTypeSource;
  typeSourceLabel: string;
  /** 当前作用域生效的「覆盖远端目录」字段。 */
  presetOverRemote: string[];
  /** 可改为取预置值的字段及其预置取值：预置与远端目录同时给出取值，不含 operations。 */
  presetOverRemoteOptions: Partial<ModelFacts>;
  selection: ModelSelection;
  displayName: string;
  presence: "remote" | "manual" | "remote-and-manual" | "missing";
  presetKey: string | null;
  /** A suffix variant needs explicit confirmation before it becomes a saved reference. */
  presetPrefixMatch?: boolean;
  presetDisplayName?: string;
  fields: ModelFieldValues;
  serverToolCalling?: ServerToolCallingView;
  prices: ModelPriceField[];
  referencePrices: ModelPrice[];
  settingsRevision: string;
  actions: {
    select: ActionAvailability;
    edit: ActionAvailability;
    preview: ActionAvailability;
  };
}

export type CatalogState =
  | { state: "not-loaded" }
  | {
      state: "ready";
      catalogRevision: string;
      fetchedAt: string;
      stale: boolean;
    }
  | { state: "unavailable"; reason: string };

export interface ModelCatalogView {
  protocolFamily?: ProtocolFamily;
  familyBindingRevision?: string;
  accountDisplayName: string;
  providerId: string;
  offeringId: string;
  accountId: string;
  protocol: EndpointProtocol;
  bindingRevision: string;
  catalog: CatalogState;
  refreshing: boolean;
  lastRefreshError: PublicError | null;
  entries: ModelEntryView[];
  publicEntries: ModelEntryView[];
  register: ActionAvailability;
  refresh: ActionAvailability;
}

export interface FamilyEndpointSummary {
  protocol: EndpointProtocol;
  protocolFamily: ProtocolFamily;
  label: string;
  modelType: ModelType;
  operation: ProviderOperation;
  bindingRevision: string;
  register: ActionAvailability;
  /** 批处理端点。默认不出现在调用端点清单中。 */
  hidden?: boolean;
}

/** 端点集合中的一项：真实端点 ID 及其所属协议族与当前有效绑定（未绑定路由时为 null）。 */
export interface EndpointSupportItem {
  protocol: EndpointProtocol;
  protocolFamily: ProtocolFamily;
  bindingRevision: string | null;
}

/** 模型的端点支持集合。各项都是跨协议族去重后的完整集合，不随具体协议族筛选收窄。 */
export interface ModelEndpointSupport {
  inheritedEndpoints?: EndpointSupportItem[];
  /** 用户改变勾选并保存后为自定义模式；未保存选择时为自动模式。 */
  mode: "auto" | "custom";
  /** 元数据明确支持该模型类型、且存在协议族连接基础的已适配端点；隐藏端点还须满足各自条件。 */
  compatibleEndpoints: EndpointSupportItem[];
  /** 兼容端点中，按远端声明、预置及既有手工确认规则自动得到的支持集合。 */
  autoAvailableEndpoints: EndpointSupportItem[];
  /** 用户显式保存的非空端点集合；自动模式下为空。 */
  selectedEndpoints: EndpointSupportItem[];
  /** 自动模式取全部自动可用端点；自定义模式取所保存选择中当前仍然有效的项。 */
  effectiveEndpoints: EndpointSupportItem[];
  /** 有效支持端点中，当前账号、真实路由、授权及适配器均允许执行的项。 */
  executableEndpoints: EndpointSupportItem[];
}

export interface FamilyModelItem {
  catalogRateCard?: RateCard;
  catalogFacts?: Partial<ModelFacts>;
  catalogPrices?: ModelPrice[];
  modelId: string;
  displayName: string;
  /** 来自远端目录、手工登记或预置的综合存在标记 */
  presence: "remote" | "manual" | "remote-and-manual" | "missing";
  /** 该模型在当前接入点下匹配或已配置覆盖的明细端点列表 */
  availableProtocols: EndpointProtocol[];
  configuredProtocols: EndpointProtocol[];
  /** 若远端或预置已声明，可直接用于目录筛选。取值与 modelTypes 对应的操作一致。 */
  inferredOperations: ProviderOperation[];
  modelTypes: ModelType[];
  typeSource: ModelTypeSource;
  typeSourceLabel: string;
  /** 完整的上游端点声明，含未适配协议；未适配项的 adaptation 为 "unadapted"。 */
  endpointDeclarations?: UpstreamEndpointDeclaration[];
  endpointDeclarationState?: EndpointDeclarationState;
  /** 端点支持集合与选择模式。列表的端点数量取 effectiveEndpoints 的跨族去重数。 */
  endpointSupport?: ModelEndpointSupport;
}

export interface FamilyCatalogView {
  providerId: string;
  offeringId: string;
  accountId: string;
  accountDisplayName: string;
  protocolFamily: ProtocolFamily;
  familyBindingRevision?: string;
  catalog: CatalogState;
  refreshing: boolean;
  lastRefreshError: PublicError | null;
  refresh: ActionAvailability;
  /** 该接入点在此协议族下启用的全部明细端点 */
  endpoints: FamilyEndpointSummary[];
  /** 去重后的族模型列表（远端发现 ∪ 各端点手工登记 ∪ 各端点已保存覆盖） */
  models: FamilyModelItem[];
  publicModels: FamilyModelItem[];
}

/** 聚合条目在单个来源下的观测记录。 */
export interface AggregatedModelSource {
  kind: ModelCatalogSourceKind;
  /** 该来源下规范化后的模型 ID。 */
  modelId: string;
  /** 该来源返回的原始 ID。 */
  rawModelId: string;
  observedAt: string;
  catalogRevision: string;
  /** 公开目录没有族绑定，记为 null。 */
  bindingRevision: string | null;
}

/** 聚合条目中带来源的取值；来源未提供该字段时 source 为 null。 */
export interface AggregatedFieldValue<T> {
  value: T;
  source: ModelCatalogSourceKind | null;
}

export type AggregatedModelFields = {
  [K in keyof ModelFacts]?: AggregatedFieldValue<ModelFacts[K]>;
};

/** 同一字段在不同来源下的不同有效取值，供详情比较。 */
export type AggregatedFieldConflict = {
  [K in keyof ModelFacts]: {
    field: K;
    values: Array<{ value: ModelFacts[K]; source: ModelCatalogSourceKind }>;
  };
}[keyof ModelFacts];

export interface AggregatedModelFamilyVariant {
  protocolFamily: ProtocolFamily;
  /** 该族目录返回的原始字段；未提供的字段不出现。 */
  fields: Partial<ModelFacts>;
  /** 按该族读取的有效字段；该族未提供的字段带补齐来源。 */
  effectiveFields: AggregatedModelFields;
}

/** 跨族端点并集中的一项，保留支持关系的证据来源与连接绑定。 */
export interface AggregatedModelEndpoint {
  protocol: EndpointProtocol;
  protocolFamily: ProtocolFamily;
  source: ModelCatalogSourceKind;
  adaptation: UpstreamEndpointDeclaration["adaptation"];
  /** 所属协议族没有连接基础时为 null。 */
  bindingRevision: string | null;
}

/** 「全部」视图的一行：当前账号范围内按完整模型 ID 聚合的条目。 */
export interface AggregatedModelItem extends FamilyModelItem {
  modelId: string;
  displayName: string;
  sources: AggregatedModelSource[];
  /** 聚合概览中按字段优先级选出的值及其来源。 */
  summaryFields: AggregatedModelFields;
  familyVariants: AggregatedModelFamilyVariant[];
  fieldConflicts: AggregatedFieldConflict[];
  endpoints: AggregatedModelEndpoint[];
  endpointDeclarations: UpstreamEndpointDeclaration[];
  endpointDeclarationState: EndpointDeclarationState;
  endpointSupport: ModelEndpointSupport;
}

export interface AggregatedCatalogView {
  providerId: string;
  offeringId: string;
  accountId: string;
  incomplete: boolean;
  models: AggregatedModelItem[];
  publicModels: AggregatedModelItem[];
}
export interface GraphModelSnapshot {
  stamp: ViewStamp<"graph-agent.models">;
  backend: BackendContext;
  generatedAt: string;
  settingsRevision: string;
  pack: { active: string; previous: string | null; updateConfigured: boolean };
  families: ModelFamilyOption[];
  presets: (ModelPresetOption & {
    family: string | null;
    series: string;
    operations: ProviderOperation[];
  })[];
  /** 账号级目录与路由元信息摘要（不再全量下发重型模型树）。 */
  accountCatalogs: AccountCatalogSummary[];
}

export interface BoundModelCommand extends CommandContext {
  selection: ModelSelection;
  expectedBindingRevision: string;
}

export interface AccountCatalogRefreshRequest extends CommandContext {
  accountId: string;
  /** 仅重试指定目录来源时传入；省略时按该账号的发现模式刷新全部来源。 */
  source?: ModelCatalogSourceKind;
}
export interface RouteBindingRequest extends CommandContext {
  accountId: string;
  protocol: EndpointProtocol;
  expectedBindingRevision: string;
}
export interface FamilyCatalogRequest extends CommandContext {
  accountId: string;
  protocolFamily: ProtocolFamily;
  expectedFamilyBindingRevision: string;
}
export type RefreshCatalogRequest =
  | AccountCatalogRefreshRequest
  | FamilyCatalogRequest
  | RouteBindingRequest;

export interface EditManualModelRequest extends CommandContext {
  selection: ModelRefSelection;
  expectedBindingRevision?: string;
  endpointSelection?: SaveEndpointSelectionRequest["choice"];
  expectedSettingsRevision: string;
  change:
    | {
        operation: "upsert";
        displayName: string;
        modelType?: ModelType;
        modelOperation?: ProviderOperation;
        ioProfile?: string;
      }
    | { operation: "remove" };
}

export interface SelectPresetRequest extends BoundModelCommand {
  expectedSettingsRevision: string;
  presetKey: string | null;
}

export type ModelFieldChange = {
  [K in keyof ModelFacts]:
    | { field: K; operation: "set"; value: ModelFacts[K] }
    | { field: K; operation: "clear" };
}[keyof ModelFacts];

export type ModelPriceChange =
  | { key: ModelPriceKey; operation: "set"; amount: string | null }
  | { key: ModelPriceKey; operation: "clear" };

export interface EditModelOverrideRequest extends BoundModelCommand {
  expectedSettingsRevision: string;
  changes: ModelFieldChange[];
  priceChanges: ModelPriceChange[];
}

export interface EstimateModelCostRequest extends CommandContext {
  rateCard: RateCard;
  workload: BillingWorkload;
}

export type ModelParameterChange =
  | { field: keyof ModelParameters; operation: "clear" }
  | {
      field: keyof ModelParameters;
      operation: "set";
      value: string | number | boolean | null;
    };

export type ModelDraftTarget = "shared" | { protocol: EndpointProtocol };

export interface SaveModelDraftRequest extends CommandContext {
  selection: ModelRefSelection;
  expectedBindingRevision?: string;
  expectedSettingsRevision: string;
  /** 写入目标：默认 "shared"（公共配置，对全部已选端点生效），或指定具体协议端点做稀疏覆写。 */
  target?: ModelDraftTarget;
  matchId?: string;
  endpointSelection?: SaveEndpointSelectionRequest["choice"];
  scope: "account" | "offering";
  changes: ModelFieldChange[];
  priceChanges: ModelPriceChange[];
  parameterChanges: ModelParameterChange[];
  /** 服务端工具调用配置：省略保持原值，传完整对象替换目标层，传 null 删除本层覆盖恢复继承。 */
  serverToolCalling?: ServerToolCallingInput | null;
  /** 模型级手动家族覆盖（仅 target="shared" 可写；null / undefined / 空白串视为清空恢复自动匹配）。 */
  family?: string | null;
  presetKey?: string | null;
  operation?: ProviderOperation;
  ioProfile?: string;
  /** 与当前类型不同时表示更改类型。省略时不改已确认的类型。 */
  modelType?: ModelType;
  /** 确认后由服务端计算并保存「覆盖远端目录」字段。 */
  applyPresetOverRemote?: boolean;
  /** 替换本层的覆盖字段列表，用于逐字段重置回远端目录。 */
  presetOverRemote?: string[];
  rateCard?: RateCard | null;
  ratePlanKey?: string;
  expectedPackRevision?: string;
}

export interface ModelPack {
  schemaVersion: 2;
  revision: string;
  manifest: { path: string; sha256: string }[];
  files: {
    path: string;
    sha256: string;
    presets: unknown[];
    families?: unknown[];
    templates?: unknown[];
    sources?: unknown[];
    rateCards?: unknown[];
  }[];
}

export interface ChangeModelPackRequest extends CommandContext {
  expectedSettingsRevision: string;
  action: "import" | "update" | "rollback";
  pack?: ModelPack;
}

/** 端点选择按供应商、接入点、账号与模型 ID 定位；协议族不在定位键中。 */
export interface EndpointSelectionTarget extends CommandContext {
  accountId: string;
  providerId: string;
  modelId: string;
}

export interface ReadEndpointSelectionRequest extends EndpointSelectionTarget {
  scope: "account" | "offering";
}

export interface SaveEndpointSelectionRequest extends ReadEndpointSelectionRequest {
  expectedSettingsRevision: string;
  /** 保存所选协议端点集合；传 null 删除本层选择覆盖，恢复自动模式。 */
  choice: { endpoints: EndpointProtocol[] } | null;
}

/** Display labels for billing meters shared by the catalog and the rate-card editor. */
export const modelMeterLabels: Record<string, string> = {
  inputImages: "输入图片张数",
  inputImageTokens: "输入图片 tokens",
  outputImageTokens: "输出图片 tokens",
  webSearches: "联网搜索次数",
  inputAudioTokens: "输入音频 tokens",
  outputAudioTokens: "输出音频 tokens",
  cachedAudioTokens: "缓存音频 tokens",
  cacheWrite1hTokens: "缓存写入 1 小时 tokens",
  inputTokens: "总输入 tokens",
  uncachedInputTokens: "普通输入 tokens",
  outputTokens: "输出 tokens",
  cachedInputTokens: "缓存读取 tokens",
  cacheWriteTokens: "缓存写入 tokens",
  reasoningTokens: "推理 tokens",
  requests: "请求次数",
  images: "图像张数",
  outputPixels: "输出像素",
  videoSeconds: "视频秒数",
  outputAudioSeconds: "音频秒数",
  bytes: "字节",
};

export interface PreviewModelRequest extends BoundModelCommand {
  draft?: SaveModelDraftRequest;
  expectedSettingsRevision: string;
  operation: ProviderOperation;
  parameters: ModelParameters;
}

export interface ModelRequestPreview {
  instanceId: string;
  contextId: string;
  selection: ModelSelection;
  bindingRevision: string;
  settingsRevision: string;
  operation: ProviderOperation;
  method: "POST";
  baseUrl: string;
  relativePath: string;
  upstreamModelId: string;
  consumedParameters: ("effort" | "window")[];
  ruleSources?: string[];
  headers: Record<string, string>;
  body: Record<string, JsonValue>;
  warnings: { code: string; message: string }[];
  /** 当前协议的服务端工具匹配与排除说明，与上游请求体分开返回。 */
  serverTools?: ModelRequestPreviewServerTools;
}
export type GraphModelChangeReason = "bindings" | "catalogs" | "model-settings";
export type GraphModelChangedEvent = ChangedEvent<
  "graph-agent.models",
  GraphModelChangeReason
>;
export type GraphReadyEvent = ReadyEvent<CommonViewScope | "graph-agent.models">;
