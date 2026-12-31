# GraphAgent 前端服务契约

公共管理、模型配置与单轮测试聊天已接入同一产品门面。本文只定义 GraphAgent 的产品 Service、模型页投影、命令与事件。双向凭据操作与迁移状态由两款产品共用 [contract/common 凭据契约](../../../packages/contract/src/common/dto/credential-sharing.ts)；模型配置按[三阶段实施方案](../../projects/provider-ui-three-phase/implementation-plan.md)阶段二、三交付，聊天与任务 API 随 [02 消息聊天](./02_conversation-and-messaging.md)和 [03 执行层](./03_agent-loop-dispatch-and-execution.md)另行细化。

## 1. 契约归属与入口

本文接口从 `contract/graph-agent` 导出，公共类型来自 `contract/common`。包职责、共享传输及 Hono 组合统一见[契约包设计](../../common/contract/design.md)和[Service 组合设计](../../common/contract/service-composition.md)；发现、参数合并与请求编译由 [Core](../../common/core/provider/core-design.md)实现。

宿主能力遵循[项目架构](../../architecture.md#3-产品启动与交付)：Web 凭据仅经 broker，Electron 可使用私有存储或 broker。未接入时仍可浏览获准的本地设置，依赖凭据的操作显示禁用原因。导入相关的 `GraphApi` 保留在 `contract/graph-agent` 兼容入口，页面业务操作已改走 `IGraphAgentService`；模型方法补齐并通过回归后退役旧入口。

### 1.1 IGraphAgentService 产品门面

New API 模板的公开目录由 `service.customProviders.listSiteModels` 读取，输入为供应商 ID、接入点 ID 和供应商修订。首次用站点 Key 创建账号走 `service.newApi.listOfferingKeys` 和 `createAccountWithKey`。已有账号的 `getUsage`、`listKeys` 和 `selectKey` 还校验当前后端上下文与账号凭据修订。站点地址从已保存的接入点解析，响应只回传公开目录、额度、账号或 Key 元数据。[接口与部署权限](../../common/core/provider/new-api-template.md)

`IGraphAgentService` 组合公共管理分组和顶层模型方法：`service.getSnapshot()` 读取模型快照，`service.providers.getSnapshot()` 读取公共管理快照。

```ts
interface IGraphAgentModelService {
  listChatCandidates(): Promise<ServiceResult<ChatCandidatesSnapshot>>;
  listModels(input: ListModelsRequest): Promise<ServiceResult<ModelListPage>>;
  readModelDetail(input: ReadModelDetailRequest): Promise<ServiceResult<ModelDetailView>>;
  matchOpenRouter(input: MatchOpenRouterRequest): Promise<ServiceResult<OpenRouterMatches>>;
  readEndpointSelection(
    input: ReadEndpointSelectionRequest,
  ): Promise<ServiceResult<ModelEndpointSupport>>;
  saveEndpointSelection(
    input: SaveEndpointSelectionRequest,
  ): Promise<ServiceResult<GraphModelSnapshot>>;
  estimateModelCost(input: EstimateModelCostRequest): Promise<ServiceResult<BillingEstimate>>;
  previewModelDraft(input: SaveModelDraftRequest): Promise<ServiceResult<ModelEntryView>>;
  saveModelDraft(input: SaveModelDraftRequest): Promise<ServiceResult<GraphModelSnapshot>>;
  changeModelPack(input: ChangeModelPackRequest): Promise<ServiceResult<GraphModelSnapshot>>;
  getSnapshot(): Promise<ServiceResult<GraphModelSnapshot>>;
  subscribe(listener: (event: GraphModelChangedEvent) => void): () => void;
  refreshCatalog(input: RefreshCatalogRequest): Promise<ServiceResult<GraphModelSnapshot>>;
  editManualModel(input: EditManualModelRequest): Promise<ServiceResult<GraphModelSnapshot>>;
  selectPreset(input: SelectPresetRequest): Promise<ServiceResult<GraphModelSnapshot>>;
  editModelOverrides(input: EditModelOverrideRequest): Promise<ServiceResult<GraphModelSnapshot>>;
  previewRequest(input: PreviewModelRequest): Promise<ServiceResult<ModelRequestPreview>>;
}

interface IGraphAgentChatService {
  prepareChat(input: PrepareChatRequest): Promise<ServiceResult<PrepareChatResult>>;
  nativeChat(input: NativeChatRequest, signal?: AbortSignal): Promise<Response>;
}

interface IGraphAgentService
  extends ICommonProductService,
    IGraphAgentModelService,
    IGraphAgentChatService {}
```

`HttpGraphAgentService` 由公共管理及模型目录、配置、预览等独立切片类通过[泛型 mixin](../../common/contract/service-composition.md#11-通过泛型-mixin-合成功能切片类)合成，`createGraphAgentService(transport)` 只实例化最终类。模型方法对应第 4 节路由；公共分组、生命周期和单一传输沿用共享规则，页面注入该门面。

## 2. 复用的供应商与凭据 API

`service.providers` / `service.credentials` 直接复用[公共 API](../../common/contract/common-api.md#1-供应商与凭据管理-api)，导入和刷新保留 [A6—A8](../../common/core/credential-sharing/a6-a8-sharing-implementation.md) 的状态语义。

### 2.1 GraphAgent 自定义供应商管理（2B）

2B 的自定义供应商管理使用 GraphAgent 产品契约。列表返回本地实例的 `providerId`、名称、可选图标、offerings 和配置修订，创建入口由页面提供。创建返回新实例的 ID，编辑与删除带实例 ID 及预期修订。删除前可查询关联账号及所属 offering，实际提交以事务内的最新绑定为准；仍有引用时返回可定位的冲突，页面据此引导移走或解绑账号。提交成功后通过现有事件流刷新供应商列表和模型选择器。[供应商页交互](../../projects/model-configuration/interaction.md#供应商页上的自定义供应商)

## 3. GraphAgent 模型页的读取 DTO

本节及第 4 节随 2B 交付同步更新：多操作目录、跨账号共享默认、一次提交整份草稿和独立价卡均已进入公开投影，下列接口与 [contract/graph-agent](../../../packages/contract/src/graph-agent/models.ts) 一致。[数据契约与验收](../../projects/provider-ui-three-phase/implementation-plan.md#模型配置改版的数据实施方案) · [UI 交付顺序](../../projects/model-configuration/implementation-plan.md)

以下投影在[公共模型事实](../../common/contract/common-api.md#2-模型基础事实)上附加字段来源、目录状态、本地修订和选择，公共类型直接从 `contract/common` 导入。

```ts
interface FieldSource {
  kind: "remote" | "preset" | "user";
  scope?: "account" | "offering" | "series";
  revision: string;
  referenceUrl: string | null;
  checkedAt: string | null;
}

type ModelFieldValues = {
  [K in keyof ModelFacts]: { value: ModelFacts[K]; source: FieldSource | null };
};

interface ModelPriceField {
  key: ModelPriceKey;
  amount: { value: string | null; source: FieldSource | null };
}

/** One selectable price row, expanded server-side from base prices or a rate card. */
interface CatalogQuote {
  meter: string;
  meterLabel: string;
  condition: string;
  currency: string;
  amount: string | null;
  access: string;
  planKey: string | null;
}

interface ModelEntryView {
  modelType: ModelType;
  operation: ProviderOperation;
  ioProfile: string;
  ioProfiles: ModelIOProfile[];
  parameterTemplate: ModelParameterTemplate;
  parameters: ModelParameters;
  parameterSources: Partial<Record<keyof ModelParameters, "account" | "offering" | "preset">>;
  accountOverrides: ModelOverrides;
  offeringOverrides: ModelOverrides;
  rateCard: RateCard | null;
  ratePlanKey: string;
  rateCards: Record<string, RateCard>;
  quotes: CatalogQuote[];
  routeFacts: Partial<ModelFacts>;
  selection: ModelSelection;
  displayName: string;
  presence: "remote" | "manual" | "remote-and-manual" | "missing";
  presetKey: string | null;
  fields: ModelFieldValues;
  prices: ModelPriceField[];
  referencePrices: ModelPrice[];
  settingsRevision: string;
  actions: {
    select: ActionAvailability;
    edit: ActionAvailability;
    preview: ActionAvailability;
  };
}

type CatalogState =
  | { state: "not-loaded" }
  | {
      state: "ready";
      catalogRevision: string;
      fetchedAt: string;
      stale: boolean;
    }
  | { state: "unavailable"; reason: string };

interface AccountCatalogSummary {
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

interface ModelListPage {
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
  counts: { all: number; configured: number; executable: number; anomaly: number; unadapted: number };
  items: ModelListItem[];
}

interface ModelDetailView {
  providerId: string;
  offeringId: string;
  accountId: string;
  scope: "account" | "offering";
  modelId: string;
  displayName: string;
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

interface GraphModelSnapshot {
  stamp: ViewStamp<"graph-agent.models">;
  backend: BackendContext;
  generatedAt: string;
  settingsRevision: string;
  pack: { active: string; previous: string | null; updateConfigured: boolean };
  presets: (ModelPresetOption & {
    family: string;
    series: string;
    operations: ProviderOperation[];
  })[];
  accountCatalogs: AccountCatalogSummary[];
}

interface ModelPresetOption {
  key: string;
  vendor: string;
  modelId: string;
  displayName: string;
  revision: string;
  referenceUrl: string | null;
  checkedAt: string | null;
}

interface ModelParameters {
  size?: string | null;
  quality?: string | null;
  count?: number | null;
  voice?: string | null;
  format?: string | null;
  durationSeconds?: number | null;
  dimensions?: number | null;
  topK?: number | null;
  temperature?: number | null;
  topP?: number | null;
  effort: string | null;
  contextWindow: number | null;
  maxOutputTokens: number | null;
}
```

**思考配置。** `ModelParameters` 的思考参数是 `thinkingEnabled`（默认 `true`）与 `effort`（默认 `null`）。读取旧配置时忽略已删除的 `returnFullReasoning`。前置开关关闭时，服务端把有效 `effort` 归一为 `null`。保存、预览和试聊使用同一解析规则，预览使用草稿，执行使用已保存的修订。`reasoningOutputMode` 随绑定投影给 UI，并保留来源。启用思考且该事实为全文或未知时试聊展示全文；为摘要时只展示摘要。[思考参数与可见输出](../../common/core/provider/model-structure.md#思考参数与可见输出)

目录读取状态与模型能力三态分别表达。`ready` 且远端条目为空是一次成功的空列表；`not-loaded` 表示没有成功目录；`unavailable` 表示当前不能发现。刷新失败但有同绑定的成功缓存时保持 `ready`，并设置 `stale` 和 `lastRefreshError`。未完成的分页不发布为新目录。没有列表接口时仍可展示手工条目；手工登记与预置关联仅补充模型配置，实际调用资格仍取决于账号授权与可执行推理实现。

`FieldSource` 标明用户覆盖、账号路由返回或预置及其依据；未知值、能力和计价语义沿用公共契约，预置关联仅提供参数与定价参考。

2A 的 `settingsRevision` 来自活动后端的模型设置；2B 改由 profile SQLite 模型仓储返回，后端切换仍由独立的 `contextId` 约束。目录刷新只改变目录修订，不改写已保存的四元选择。已保存选择不在新目录时仍以 `missing` 显示原 ID 和原因。换 Key 或改址产生新的 `bindingRevision`，旧目录随原绑定失效。`presence: "missing"` 仅用于保留已保存选择或覆盖的引用，不可直接执行调用。条目另携带参数模板、价卡与账号/offering 两层覆盖，支撑三页签编辑器的单草稿保存；`publicEntries` 是「本接入点全部账号」取样生成的公共默认条目，`register` 标记手工登记可用性。`quotes` 由服务端从基础价与全部价卡展开（`planKey` 标记来源卡，无生效卡时为基础价行），目录页只做筛选与排序，不重复实现规则命中。 [2B 表结构](./business-database.md)

## 4. 模型配置命令与请求预览

| 方法与路径                                         | 输入 → 输出                                        |
| -------------------------------------------------- | -------------------------------------------------- |
| `GET /api/v1/graph-agent/models/snapshot`          | 无 → 轻量 `GraphModelSnapshot`（账号摘要、预置与当前测试选择） |
| `POST /api/v1/graph-agent/models/list`             | `ListModelsRequest` → 分页 `ModelListPage`（默认每页 200 条，上限 500） |
| `POST /api/v1/graph-agent/models/detail`           | `ReadModelDetailRequest` → 单模型 `ModelDetailView` |
| `POST /api/v1/graph-agent/models/match-openrouter` | `MatchOpenRouterRequest` → `OpenRouterMatches`（含本地化结构化跳过项） |
| `POST /api/v1/graph-agent/models/endpoints/read`   | `ReadEndpointSelectionRequest` → `ModelEndpointSupport` |
| `POST /api/v1/graph-agent/models/endpoints/save`   | `SaveEndpointSelectionRequest` → `GraphModelSnapshot` |
| `POST /api/v1/graph-agent/models/draft/preview`    | `SaveModelDraftRequest` → `ModelEntryView` |
| `POST /api/v1/graph-agent/models/draft/save` | `SaveModelDraftRequest`（支持 `target: "shared" \| { protocol }`） → 原子提交当前作用域草稿，返回模型快照 |
| `POST /api/v1/graph-agent/models/packs/change` | `ChangeModelPackRequest` → 导入、更新或回滚后的快照 |
| `POST /api/v1/graph-agent/models/pricing/estimate` | `EstimateModelCostRequest` → `BillingEstimate` |
| `POST /api/v1/graph-agent/models/catalogs/refresh` | `RefreshCatalogRequest`（支持账号级刷新与按 `source` 单源重试） → `GraphModelSnapshot` |
| `POST /api/v1/graph-agent/models/entries/edit`     | `EditManualModelRequest`（模型级手工登记/移除，不绑定 `bindingRevision`） → `GraphModelSnapshot` |
| `POST /api/v1/graph-agent/models/presets/select`   | `SelectPresetRequest` → `GraphModelSnapshot`       |
| `POST /api/v1/graph-agent/models/overrides/edit`   | `EditModelOverrideRequest` → `GraphModelSnapshot`  |
| `POST /api/v1/graph-agent/models/selection/save`   | `SaveModelSelectionRequest` → `GraphModelSnapshot` |
| `POST /api/v1/graph-agent/models/request-preview`  | `PreviewModelRequest` → `ModelRequestPreview`      |

**服务端工具调用。** 按[配置与继承](../../common/core/provider/model-structure.md#配置与继承)扩展现有 DTO，沿用草稿和请求预览路由。

- `SaveModelDraftRequest.serverToolCalling` 省略时保持原值，传完整对象时替换目标层，传 `null` 时删除该层覆盖。对象中的 `enabled: false` 表示显式关闭。工具行包含 `name`、`standardName?: string` 和 `protocols`，替换对象时省略标准名即清空该映射。允许只修改这一项，校验错误定位到 `serverToolCalling.tools[i]` 的具体字段。
- `ModelEntryView` 通过现有两层 `ModelOverrides` 返回各自保存的对象，另以 `serverToolCalling` 返回解析值、来源和可选预置。客户端不能通过保存命令修改预置或声明适配器。
- `ModelRequestPreview.serverTools` 返回本次协议匹配的原名、可选标准名及排除项（名称、原因），独立于 `body`。预览草稿与保存使用同一解析器，预览不写库。

```ts
interface BoundModelCommand extends CommandContext {
  selection: ModelSelection;
  expectedBindingRevision: string;
}

interface RouteBindingRequest extends CommandContext {
  accountId: string;
  protocol: EndpointProtocol;
  expectedBindingRevision: string;
}

interface FamilyCatalogRequest extends CommandContext {
  accountId: string;
  protocolFamily: ProtocolFamily;
  expectedFamilyBindingRevision: string;
}

type RefreshCatalogRequest = FamilyCatalogRequest | RouteBindingRequest;

interface EditManualModelRequest extends BoundModelCommand {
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

interface SelectPresetRequest extends BoundModelCommand {
  expectedSettingsRevision: string;
  presetKey: string | null;
}

type ModelFieldChange = {
  [K in keyof ModelFacts]:
    | { field: K; operation: "set"; value: ModelFacts[K] }
    | { field: K; operation: "clear" };
}[keyof ModelFacts];

type ModelPriceChange =
  | { key: ModelPriceKey; operation: "set"; amount: string | null }
  | { key: ModelPriceKey; operation: "clear" };

interface EditModelOverrideRequest extends BoundModelCommand {
  expectedSettingsRevision: string;
  changes: ModelFieldChange[];
  priceChanges: ModelPriceChange[];
}

interface SaveModelSelectionRequest extends CommandContext {
  expectedSettingsRevision: string;
  choice: {
    selection: ModelSelection;
    expectedBindingRevision: string;
    parameters?: ModelParameters;
  } | null;
}

interface PreviewModelRequest extends BoundModelCommand {
  draft?: SaveModelDraftRequest;
  expectedSettingsRevision: string;
  operation: ProviderOperation;
  parameters: ModelParameters;
}

interface ModelRequestPreview {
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
}
```

**协议族目录。** 管理刷新支持按明细协议（`RefreshCatalogRequest`）或按协议族（`{ instanceId, contextId, accountId, protocolFamily, expectedFamilyBindingRevision }`）触发，账号决定 provider 与 offering。快照在族目录上提供 `familyBindingRevision` 和目录修订，明细执行投影单独提供 `protocol` 和有效 `bindingRevision`。模型参数、价卡、手工登记和试聊选择定位明细端点。[目录与存量升级](../../common/core/provider/connections-and-models.md#协议族连接与存量升级)

刷新命令等待一次完整发现，`refreshing` 经失效事件可见。取消只释放本请求的等待者，不终止其他页面共用的发现；失败保留旧目录与错误，改绑丢弃旧结果。任务合并与缓存规则见 [Core 目录服务](../../common/core/provider/core-design.md#7-模型发现缓存和参数)。

手工条目使用用户输入的精确上游 ID 或部署名；同路由按完整 ID 合并发现结果。移除手工来源不删除同 ID 的远端事实、其他覆盖或已保存选择。预置选择只接受快照 `presets` 中已登记的 `key`，其版本和依据可供核对。`presetKey: null` 清除显式关联，恢复唯一精确命中的自动规则；有歧义时保持无关联。覆盖的 `set` 可以主动设为未知值，`clear` 才是删除用户层并恢复下层事实。同一命令重复指定一个事实字段或同一计价键被拒绝，`changes` 与 `priceChanges` 至少一个非空。普通字段中的枚举、模态等数组整项覆盖；价格只按 `priceChanges` 给出的键设置或清除金额覆盖，不替换其他报价。清除输入价覆盖后恢复该键的远端或预置金额，输出与缓存价及其来源不变。

对话页选型由 `GET /api/v1/graph-agent/models/chat-candidates` 聚合返回，每次发送按当次 `selection` 与可选思考覆写向 `POST /api/v1/graph-agent/chat/prepare` 准备上下文，不再持久化全局测试选择；模板和任务的模型策略由 01/03 另行校验、绑定，前端不创建 `ModelLease` 或执行句柄。

预览以已登记的选择、操作和参数运行 Core 固定 4 步管道的 Step 1–3，使用固定虚构消息返回允许展示的结构和 `<redacted>` 秘密占位。页面不能提交任意 URL、消息、Header 或待代发 Body；预览零供应商请求，本地自定义供应商与内置路由免读凭据，严格输出 `ModelRequestPreview` 声明字段。规则经自定义供应商配置维护，实际执行仅由受信任运行时调用。预览展示实际上游模型 ID、`consumedParameters` 与 `ruleSources`。[请求策略与 4 步管道](../../common/core/provider/request-pipeline.md#4-固定四步管道)

### 正式 Chat 单轮准备与原生透明代理

- **候选读取**：`GET /api/v1/graph-agent/models/chat-candidates` 直接从各可见账号已保存的聚合目录与有效手工登记读取可执行文本端点，不自动发起远端目录刷新。
- **准备与上下文初始化**　`POST /api/v1/graph-agent/chat/prepare` 接收当前上下文、`selection`、绑定与配置修订、可选的临时思考覆写 `thinking` 和 `previewOnly`。服务端按本次计划参数和生效工具[组合提示词](./08_prompt-system.md#22-kv-缓存优先装配与编译管线)，`systemPrompt` 中的环境区块与 `environment` 取自同一份宿主快照。资源不可用时返回 `service-unavailable`。非预览模式下成功准备后签发短生命周期、单次消费的 `prepareId`。
- `PrepareChatResult.serverTools` 复用模型预览结构。`matched` 包含本轮已知的自动工具和成功编码的声明，`excluded` 给出未采用的配置与原因。清单之外的上游活动仍可展示。`previewOnly` 与实际发送共用同一编译路径，客户端提交的 `tools` 和选择约束必须与准备结果一致。
- **单状态头原生透明代理**：聊天代理路径位于 `/api/v1/graph-agent/proxy/openai/v1/chat/completions`、`/proxy/openai/v1/responses`、`/proxy/anthropic/v1/messages` 与 `/proxy/gemini/v1beta/models/<model>:<action>`，仅携带唯一本地控制头 `X-GraphAgent-Prepare-Id` 与纯原生协议请求体，出站前剥离该控制头并透传原生 JSON 或 SSE（本轮不做旁路 `usage` 解析或费用结算）。Gemini 在路径中命名模型并以动作选择流式，`NativeChatRequest` 用 `model` 与 `stream` 给出这两项，请求体不含 `model` 与 `stream`。目录不设代理入口，三族原生目录只由管理发现读取。[原生协议透明代理](./native-proxy.md)
- **单轮 JSON 兼容入口**：`POST /api/v1/graph-agent/chat` 接收当前上下文、`selection`、绑定和配置修订、可选 `thinking` 及 `prompt`，走同一套 Chat 上下文与准备管线并返回 `{ text }`，问题和回答均不写入业务库。[聊天契约](../../../packages/contract/src/graph-agent/chat.ts)

### 会话持久化与统一 IM 聊天契约（待实施目标契约，分批落地）

按[消息实施方案](../../projects/message-persistence-and-translation/implementation-plan.md)分批接入 `IGraphAgentService.withGraphChat`，Web 与 Electron 共用 Hono。首批启用会话创建与列表、消息分页与发送、实时订阅和显式停止。其余能力随对应批次开放。聊天界面只接收服务端生成的可靠消息与状态，禁止直连代理或读取内部对象、原生调用档案。原始数据管理和调试另行设计。

| 方法与路径（前缀 `/api/v1/graph-agent`） | 核心输入与返回 | 契约语义 |
| --- | --- | --- |
| `GET /conversations` | `?workspaceId=&archived=false\|true\|all&status=running\|completed_unread\|failed\|idle&cursor=&limit=` → `ConversationListPage`（项为 `ConversationListItem`） | 按最近活跃分页查询并筛选会话列表，每项返回 `activityStatus`（`running` \| `failed` \| `completed_unread` \| `idle`）、`activeRunId?`、`hasUnread`、`unreadCount`、`lastReadSeq`、`lastRunStatus`、`lastErrorSummary?`、`rawRetentionState` 与 `canUnarchive` |
| `POST /conversations` | `CreateConversationRequest` → `ConversationListItem` | 创建会话，可附初始标题与默认选型 |
| `PATCH /conversations/:conversationId` | `UpdateConversationRequest`（含 `expectedRevision`） → `ConversationListItem` | 重命名或更新会话默认选型（若涉及归档切换，遵循与 `archive`/`unarchive` 相同的状态机与 `409 Conflict` 守卫） |
| `POST /conversations/:conversationId/archive` | `{ expectedRevision?: number }` → `ConversationListItem` | 归档空闲活跃会话并置 `rawRetentionState = "reclaimable"`，保留 `chat_messages` 完整只读；运行中拒绝并返回 `409 CONVERSATION_RUN_ACTIVE` |
| `POST /conversations/:conversationId/unarchive` | `{ expectedRevision?: number }` → `ConversationListItem` | 将处于 `reclaimable` 宽限期的归档会话恢复为 `active`；若已 `purged`，严格拒绝并返回 `409 CONVERSATION_RAW_DATA_PURGED` |
| `POST /conversations/:conversationId/purge-raw` | `{ expectedRevision?: number }` → `PurgeConversationRawResult` | 手动清理单条已归档（`reclaimable`）会话的 `model_call_details` 与外置对象目录并置 `purged`，保留 `chat_messages` 完好 |
| `POST /conversations/purge-archived-raw` | `{ workspaceId: string; conversationIds?: string[] }` → `PurgeConversationRawResult` | 批量清理工作区内处于 `reclaimable` 状态的已归档会话原始数据，跳过活跃与运行中会话 |
| `POST /conversations/:conversationId/read` | `MarkConversationReadRequest`（`{ readSeq: number }`） → `MarkConversationReadResponse` | 单调推进 `last_read_seq = MAX(last_read_seq, MIN(readSeq, last_message_seq))`，并广播 `read-state` 事件 |
| `DELETE /conversations/:conversationId` | `DeleteConversationRequest` → `void` | 中止该会话活跃运行，级联删除会话、消息与调用详情，并清理该会话外置对象目录 |
| `GET /conversations/:conversationId/messages` | `?beforeSeq=&limit=` → `ConversationMessagesPage` | 分页加载持久化 `UnifiedChatMessage[]`、当前 `activeRun` 摘要及会话 `rawRetentionState` |
| `POST /conversations/:conversationId/messages` | `SendChatMessageRequest`（含 `clientMessageId`、`parts`、`selection` 与修订基线） → `{ userMessage, assistantMessage, runId, streamCursor }` | 按 `(conversationId, clientMessageId)` 幂等落盘用户消息（自动推进 `last_read_seq`）与助手占位、置 `last_run_status = "running"`，在服务端持独立 `AbortSignal` 进程内调用保留透明代理并启动双向翻译后台任务 |
| `GET /conversations/:conversationId/stream` | `?afterSeq=<n>&runId=<id>` → `text/event-stream` | 订阅会话统一事件流（`ConversationStreamEvent`）；携带 `afterSeq` 时由服务端裁决环缓冲增量追赶或原子 `snapshot` 替换 |
| `POST /conversations/:conversationId/runs/:runId/stop` | `CommandContext` → `{ stopped: boolean }` | 显式中止服务端独立运行态 `AbortController` 并将消息与会话运行态收敛为 `cancelled`；页面卸载或断连仅退订流，不触发停止 |
| `GET /settings/data-directory` | 无 → `DataDirectoryStatus` | 查询当前生效用户数据目录 `<userDataDir>`、默认目录（`<graphAgentDataRoot>/data`）、环境变量覆盖状态、健康态（`ready` / `unavailable`）及宿主目录选择器可用性 |
| `POST /settings/data-directory/select` | 无 → `SelectDataDirectoryResult` | 复用宿主注入的通用 Core `DirectoryPicker` 打开原生目录框（Electron 与 Windows Web 可用，标题与确认文案由服务端固定）；无界面非 Windows Node 返回 `501 desktop-unavailable` 供前端退化为路径输入 |
| `PUT /settings/data-directory` | `UpdateDataDirectoryRequest`（`{ operationId: string; expectedRevision: number; supersedesOperationId?: string; path: string \| null }`） → `DataDirectoryStatus` | 校验活跃运行守卫、路径/符号链接/防重叠/可写探针与目录锁后，执行 分步幂等切换（不删除、不迁移原目录数据）；传 `null` 恢复默认目录 `<graphAgentDataRoot>/data`；成功后广播 `"data-directory"` 事件 |

目录设置按[分步切换契约](./message-persistence-and-translation.md#262-分步切换提交点与失败恢复)分别显示已选路径、实际接入路径和操作阶段。GET 查询进度，PUT 同 ID 同参数重试。切换门控期间业务请求返回 `409 DATA_DIRECTORY_SWITCHING`。所有目录业务写命令携带 `expectedDataDirectoryContextId`，过期返回 `409 DATA_DIRECTORY_CONTEXT_CHANGED`，重读后由用户重新决定。中断操作可按原 ID 重试，或在确认无人执行后由新 PUT 指定 `supersedesOperationId` 替代。阶段通知触发状态重读，仅实际上下文改变时重载会话。

助手消息在首次展示后可继续更新。按 [§5.3](./message-persistence-and-translation.md#53-断连容错缓冲追赶与重连协议) 将工具回执、重试和后续正文合入原消息，只有宿主提交整轮终态才发送 `message-finalized`。

**数据目录不可用与分步切换错误语义**：启动时若已配置的数据目录不可用（磁盘未挂载、指针损坏、失效符号链接或目录锁冲突），应用照常完成启动且绝不静默回退至默认目录，全部目录业务接口返回 HTTP **`503 Service Unavailable`**（错误码 **`DATA_DIRECTORY_UNAVAILABLE`**），数据目录设置接口保持可用以供修复或切换。存在活跃运行会话时切换目录返回 HTTP **`409 Conflict`**（错误码 **`ACTIVE_RUNS_BLOCK_DATA_DIR_SWITCH`**）；环境变量 `GRAPH_AGENT_WORKSPACE_DATA_DIR` 覆盖、禁止路径重叠与目录锁冲突同样返回对应 `409` 错误码，详见[§2.6](./message-persistence-and-translation.md#26-用户可指定数据目录与分步切换机制)。

详细 DTO、列表状态优先级、双根存储布局、事件序列校验与重连退避规则见[消息持久化与双向协议翻译设计 §2](./message-persistence-and-translation.md#2-双根分离架构用户数据目录布局与-statesqlite3-v1-三表设计)、[§3.1](./message-persistence-and-translation.md#31-typescript-契约定义)、[§4.1](./message-persistence-and-translation.md#41-分层架构数据流与端点契约)与[§5.2–5.3](./message-persistence-and-translation.md#52-统一-im-适配器边界内置客户端与未来外部-im-共用)。

## 5. 校验、错误与并发写入

错误与通用写入约束沿用[公共契约](../../common/contract/common-api.md#3-结果错误与写入约束)。模型写入核对读取基线的 `instanceId/contextId`、`expectedSettingsRevision` 和所需 `expectedBindingRevision`；`stamp.revision` 只用于视图失效。客户端不以最新上下文替换旧命令，提交事务再次验证基线，冲突后保留非秘密草稿并重读。只改账号显示名不使目录绑定失效。

## 6. SSE 与页面状态

本产品从 `contract/common` 导入 `ReadyEvent`、`ChangedEvent` 和 `CommonViewScope`，只在 `contract/graph-agent` 组合模型页范围和原因：

```ts
type GraphModelChangeReason = "bindings" | "catalogs" | "model-settings" | "selection" | "charge";
type GraphModelChangedEvent = ChangedEvent<"graph-agent.models", GraphModelChangeReason>;
type GraphReadyEvent = ReadyEvent<CommonViewScope | "graph-agent.models">;
```

`service.subscribe()` 只分发模型页范围；共用 UI 不导入产品事件。模型页按[公共 SSE 规则](../../common/contract/common-api.md#4-sse-事件与同步规则)重取失效快照，不用事件内容替换目录或选择。目录状态、刷新中、错误、字段未知和禁用动作分别展示；失败时可保留带时点的旧数据，操作仍以当前授权为准。

**待实施目标扩展（分批接入）**：全局事件流 `GET /api/v1/events` 将新增 `graph-agent.chat` 视图范围（原因枚举 `"conversations" | "messages" | "run-state" | "read-state" | "data-directory"`），用于会话列表增删改/归档/清理、未读已读游标变化、后台运行状态以及用户数据目录分步切换（触发状态重读，仅上下文变化时清空旧视图并重载）的轻量失效通知；活跃消息正文与步骤增量继续走会话专属追赶流 `GET /api/v1/graph-agent/conversations/:conversationId/stream`，避免高频流式增量阻塞全局管理事件流。详见[消息持久化与双向协议翻译设计 §2.6](./message-persistence-and-translation.md#26-用户可指定数据目录与分步切换机制)与[§4.1](./message-persistence-and-translation.md#41-分层架构数据流与端点契约)。

## 7. 实施与验收

交付顺序见[供应商实施方案](../../projects/provider-ui-three-phase/implementation-plan.md)，公共 Service、传输与凭据回归按对应专项验证。本产品重点覆盖：

- `FakeGraphAgentService` 可直接注入模型页，每个产品方法与第 4 节路由、DTO、成功/错误结果一一对应。
- 空目录、无列表、能力未知、零价、清除覆盖、同名模型隔离、预置歧义和已保存选择缺失均可正确显示。
- Web/Electron 经同组 API 编辑覆盖、保存选择和预览；预览无供应商请求，编码结果与受控运行时样本一致。
- 改址晚到响应、设置冲突、实例重启与后端切换不回写旧快照，旧表单不自动升级上下文；Web 无 broker 时依赖凭据的操作受限。
