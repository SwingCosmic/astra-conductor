# 模型目录完整展示、目录发现解耦、模型级统一配置与 OpenRouter 接入

状态：已实现。需求日期：2026-12-12。本文记录模型目录适配的最终设计，任务分解与验收清单见[实施计划](./implementation-plan.md)。

适用于 GraphAgent Web 与 Electron。Core 中的目录解析、发现策略和公共协议元数据由两产品共用；模型配置、统一存储与弹框属于 GraphAgent。PolyQuota 不增加模型配置入口。

## 1. 范围与既有文档的关系

本轮包含六项：

1. **目录拉取与推理协议族解耦**：将「模型目录发现来源」从「推理协议族」中拆出。`openai`、`anthropic`、`gemini` 三个请求协议族具备标准目录接口；其他无目录接口的协议照常参与端点配置，不阻塞目录拉取。OpenRouter 按站点 Key 目录过滤平台公开目录；NewAPI 使用平台完整目录接口并结合协议 Key 目录过滤当前账号可见子集。
2. **完整展示上游模型目录**：保留未识别协议的名称与地址，并标明尚未适配。
3. **模型级统一配置与单份聚合目录存储**：账号目录持久化为单份去重列表，仅对存在跨来源差异的字段保留稀疏嵌套字典；用户配置以模型为粒度保存在 `model_configs`，采用「公共配置（`shared`）+ 端点稀疏覆盖字典（`endpointOverrides`）」，在一个模型配置中同时管理所有支持的协议并支持一次性统一修改。
4. **协议端点显式声明模型类型与端点多选**：凡是该模型类型可用且供应商已提供的端点均可供选择，无论远端模型数据中是否包含（数据中包含的默认勾选）；目录数量按模型的有效支持端点计算。
5. **「预置模型数据」弹框**：模型配置页顶部的「预置模型数据」入口位于「管理供应商」右侧，点击后以弹框承载预置数据包管理。
6. **内置供应商 OpenRouter 与手动匹配**：登记内置供应商 OpenRouter；参考型号右侧提供「从OpenRouter匹配」，将匹配数据填入当前编辑草稿并标为用户修改。

试聊输入区域直接选择模型与思考强度、退役全局测试绑定，属于 GraphAgent 的产品行为，单独见[试聊选型设计](../../../../graph-agent/test-chat-selection/design.md)及其[实施计划](../../../../graph-agent/test-chat-selection/implementation-plan.md)。该项读取本文定义的 `executableEndpoints` 与跨族聚合条目。

本文涉及的行为以本文为准，其余规则继续沿用原设计；已有文档中的历史阶段记录保持原样。

| 既有设计 | 本轮调整 | 继续沿用的内容 |
| --- | --- | --- |
| [模型类型与选项适用](../model-type-governance/design.md) | 目录拉取独立于推理协议族与端点投影；调用端点支持跨族多选；编辑默认作用于模型公共配置，按需切换具体端点覆盖 | 类型证据、参考型号、字段来源、模态与参数适用性 |
| [模型结构](../model-structure.md) | 账号目录存单份聚合列表与稀疏差异字典；`model_configs` 采用模型级统一行，含 `endpoints`、`shared` 与 `endpointOverrides` | 预置包、事实、调用参数、价卡与端点专属覆盖 |
| [模型配置交互](../../../../graph-agent/ui/model-configuration/interaction.md) | 目录完整展示、「全部」协议族筛选、分页列表与按需详情、统一编辑与端点覆盖、预置数据弹框 | 供应商与账号范围、草稿保存、继承及修订检查 |

本文沿用[项目架构](../../../../architecture.md)规定的 Service → 共享传输 → 产品 Hono → Core 通路；包结构、IPC 通路与产品启动形式保持现状。

## 2. 职责拆分与架构概览

目录拉取、协议路由、目录缓存与用户配置四个职责正交拆分，解除 v5 中按协议族分区缓存和按单端点拆行配置带来的耦合：

| 概念 | 职责与粒度 | 归属 |
| --- | --- | --- |
| **目录发现来源（Catalog Source）** | 决定如何拉取当前账号的远端模型列表（平台完整目录 / 平台目录 + 协议 Key 目录过滤 / 协议原生目录 / 仅手工） | 供应商接入点 / 模板策略（独立于推理协议族） |
| **推理协议族与端点（Protocol / Endpoint）** | 描述具体调用格式、路径、鉴权与支持的模型类型；协议族只作为请求协议分组与界面视图筛选条件 | 契约元数据 + 供应商路由配置 |
| **聚合目录快照（`model_catalogs`）** | 按账号保存 **1 份**去重模型列表，主事实存 1 份，跨来源差异字段用稀疏嵌套字典记录 | `model_catalogs`（账号级单行） |
| **模型统一配置（`model_configs`）** | 按「供应商 + 接入点 + 账号/全部账号 + 模型 ID」保存 **1 行**，含 `endpoints`（多选支持集合）、`shared`（公共配置）与 `endpointOverrides`（按端点稀疏覆盖） | `model_configs`（模型级单行） |

核心入口：[目录与模型服务](../../../../../apps/graph-agent/src/server/models/service.ts)、[配置存储](../../../../../apps/graph-agent/src/server/models/repository.ts)、[NewAPI 目录协议](../../../../../packages/core/src/protocols/new-api/catalog.ts)、[NewAPI 策略](../../../../../packages/core/src/providers/new-api/model-policy.ts)、[OpenRouter 目录协议](../../../../../packages/core/src/protocols/openrouter/catalog.ts)、[OpenRouter 匹配](../../../../../packages/core/src/model-catalog/openrouter-match.ts)。目录读取统一通过 `createCatalogReader`，见[目录协议与错误格式](../protocol-design.md#5-目录协议与错误格式)。

```mermaid
flowchart TD
  subgraph DISC["目录发现策略（独立于推理协议族）"]
    OR["OpenRouter 平台目录<br/>GET /api/v1/models?output_modalities=all"]
    NEWAPI_SITE["NewAPI 完整站点目录<br/>GET /api/pricing"]
    PROTO["协议原生 Key 目录<br/>OpenAI / Anthropic / Gemini /models"]
    MANUAL["手工登记与已保存配置<br/>（含无目录接口的协议）"]
  end

  OR --> ORFILTER["按站点 Key 目录过滤"]
  ORKEY["OpenRouter /models/user"] --> ORFILTER
  ORFILTER --> STORE["model_catalogs<br/>每账号 1 份聚合模型列表<br/>+ sources_json 来源头<br/>+ 差异字段稀疏字典"]
  NEWAPI_SITE -->|"完整元数据、报价与路径表"| FILTER["按协议 Key 目录过滤<br/>账号可见模型 ID 与 Key 声明"]
  PROTO -->|"NewAPI 模板：过滤完整站点目录"| FILTER
  FILTER --> STORE
  PROTO -->|"普通内置 / 通用中转：并发拉取并合并"| STORE

  STORE --> VIEW["统一模型视图<br/>（顶部协议族下拉框仅做筛选）"]
  MANUAL --> VIEW
  CFG["model_configs<br/>每模型 1 行统一配置<br/>endpoints + shared + endpointOverrides"] --> VIEW
```

## 3. 完整目录、发现解耦与未适配协议详情

### 3.1 列表来源与完整性

目录发现与推理协议族拆分后，每个供应商接入点按策略声明一种**目录发现模式**：

| 发现模式 | 适用对象 | 拉取行为与模型范围 |
| --- | --- | --- |
| **站点 Key 过滤（`vendor-full`）** | OpenRouter 内置接入 | 匿名读取 `GET https://openrouter.ai/api/v1/models?output_modalities=all`，以 `/models/user?output_modalities=all` 的 ID 集合确定账号成员，公开目录补充字段、报价与端点声明，不请求推理协议族的 `/models` 接口。 |
| **平台完整目录 + 协议 Key 目录过滤（`vendor-filtered`）** | NewAPI 自定义模板 | 读取站点完整目录 `GET {siteBaseUrl}/api/pricing`（获取全站模型事实、分组报价、`supported_endpoint` 路径表与站点协议声明）以及当前 Key 在已配置且具目录接口的协议上拉取的 `/models` 列表（按各协议对应的版本路径匹配，如 `/v1`、`/v1beta`）；**以协议 Key 目录返回的模型 ID 集合（及 Key 级 `supported_endpoint_types`）过滤完整站点目录**，得到账号可见模型集合。站点广场浏览入口独立展示未过滤的完整站点目录。 |
| **协议原生目录（`protocol-native`）** | 普通内置供应商、通用自定义中转站 | 对当前接入点已配置、且对应协议具备原生 `/models` 目录接口的来源（当前为 `openai`、`anthropic`、`gemini` 三个协议族）并发执行完整分页拉取并合并。未提供目录接口的协议（如 `grok-video`、`cohere`、`jev` 或后续新增协议）跳过目录拉取，不影响其他来源刷新，且其端点在模型编辑时照常可选。 |
| **仅手工登记（`manual-only`）** | 既无平台目录也未配置原生目录协议的接入点（如纯 `jev` 或纯 `cohere` 接入） | 不发起远端拉取，目录由该范围的手工登记与已保存配置构成；刷新按钮禁用并说明通过手工登记管理模型。 |

**目录与代理的边界**：三个协议族的原生目录只服务于本节的管理发现，不设透明代理入口，原 `GET /proxy/{openai|anthropic|gemini}/.../models` 已移除。

账号模型列表由单份聚合目录、该范围的手工登记和已保存配置合并生成，端点适配结果与支持集合挂到对应模型条目上。默认展示全部模型，包括类型待核实、只有未知协议、已识别但尚不能执行、没有匹配端点的模型；「可调用」「已配置」「异常」「未适配」等状态由用户主动筛选。模型总数按当前账号范围内的完整模型 ID 去重。

模型详情优先显示模型类型、模态、支持的协议端点与可编辑配置。只读目录信息按页签语义折叠呈现：「能力与限制」页签下方折叠展示上游协议端点声明与目录字段来源及跨源差异；「生效价格」页签下方折叠展示按套餐、币种、单位和时长分组的只读上游渠道报价，同一组的输入、输出和缓存单价并列显示，与用户保存的基础报价与价卡隔离；仅含未适配协议、无编辑页签的只读模型直接在未适配提示下方折叠展示上述只读信息。

未适配模型可搜索、选中、展开详情和查看上游事实与报价。没有可配置兼容端点时，详情区只展示目录详情与只读证据面板，不渲染端点配置表单。

### 3.2 NewAPI 端点元数据

除逐模型的 `supported_endpoint_types`，解析公开 `/api/pricing` 响应顶层的 `supported_endpoint`，将协议键关联到 `path` 和 `method`。保留远端协议原始键；展示名称缺失时直接使用该键。

字段研究依据为 [NewAPI pricing 响应](../../../../../references/new-api/controller/pricing.go)、[端点路径汇总](../../../../../references/new-api/model/pricing.go)与[端点默认定义](../../../../../references/new-api/common/endpoint_defaults.go)。该参考仓库按需获取，运行时不依赖 `references/`；站点响应缺少 `supported_endpoint` 时按 3.3 的「未返回端点声明」处理。

规范化结构如下：

```ts
interface UpstreamEndpointDeclaration {
  key: string; // 上游原始协议键，按原样保留
  displayName: string;
  path: string | null;
  method: string | null;
  source: "key-catalog" | "site-catalog" | "openrouter-catalog";
  protocolFamily: ProtocolFamily | null; // 站点或平台公开元数据时为 null
  familyBindingRevision: string | null;
  addressSource: "remote" | "adapter" | "unknown";
  adaptation: "adapted" | "unadapted";
  protocols: EndpointProtocol[]; // 一项上游声明可以关联多个本地端点
  address: string | null; // 仅用于展示；未给出地址且无本地适配时为 null
}
```

`source` 的三个取值依次表示协议 Key 列表、NewAPI 站点公开目录、OpenRouter 公开目录。

逐模型成员关系由协议 Key 列表决定；单模型的端点声明优先采用 Key 列表的有效非空 `supported_endpoint_types`，缺失时采用站点完整目录的同 ID 声明。端点名称、地址和事实分别记录来源：地址来自站点公开目录时，该项保持 `site-catalog` 来源，不升级为 Key 确认。

详情中的地址按来源分别展示：

| 地址来源 | 详情展示 |
| --- | --- |
| 上游给出路径和方法 | 显示上游协议名称、方法、原始路径和解析后的展示地址 |
| 上游给出完整 HTTP(S) 地址 | 原样语义展示为上游声明地址，展示前清除其中可能包含的凭据；连接目标保持已配置的值 |
| 上游没有给地址，本地有精确适配 | 显示适配器定义的地址，并标明「本地协议定义」 |
| 未适配且上游没有给地址 | 保留名称，地址显示「上游未提供端点地址」 |

路径解析以站点部署根路径为基准，保留租户前缀，保证 `/tenant` 不丢失、`/v1` 不重复。测试夹具覆盖站点根路径、子路径安装、已带版本的端点路径以及完整 URL。协议名称、路径模板和可展示地址均作为纯文本展示；缺少 `method` 或 `path` 时省略对应项。

详情对每个未知协议提示「该协议尚未适配」，例如 Doubao Video、MiniMax Async Speech、Midjourney Async Image（实际键和地址取自响应）。多个协议逐项列出；部分已适配时，已适配项参与端点自动勾选，其余项继续列为未适配。

上游描述的地址只用于展示。执行地址由已配置连接和受控适配器解析，代理调用只接受已适配端点。

### 3.3 缓存、解析与能力判定

**协议无关的共用目录持久化**：`model_catalogs` 按 `(visibility_ref, provider_id, offering_id, account_id)` 唯一存储，一个账号只维护 **1 份**协议无关的共用去重模型列表。各模型目录接口（OpenAI `/v1/models`、Anthropic `/v1/models`、Gemini `/v1beta/models`、NewAPI `/api/pricing`、OpenRouter `/api/v1/models?output_modalities=all`）分别经独立映射器转换为共用标准字段；各目录接口的专属原始字段按来源命名空间存入独立的 `sourceExtras` JSON，保持共用顶层结构协议无关。

```sql
CREATE TABLE model_catalogs (
  visibility_ref TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  offering_id TEXT NOT NULL,
  account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
  updated_at TEXT NOT NULL,
  sources_json TEXT NOT NULL,
  models_json TEXT NOT NULL,
  PRIMARY KEY (visibility_ref, provider_id, offering_id, account_id)
);
```

- `sources_json` 记录各已抓取目录来源的状态头：`Partial<Record<ModelCatalogSourceKind, StoredCatalogSource>>`，包含 `fetchedAt`、`catalogRevision`、`bindingRevision`（协议原生来源为 `familyBindingRevision`，平台公开来源为 `null`）以及可选的 `incomplete` 与 `lastError`。
- `models_json` 保存按完整 `modelId` 去重后的协议无关共用模型列表，每条记录的结构为：

```ts
interface StoredModelObservation {
  rawModelId: string;
  bindingRevision: string | null;
  facts?: Partial<ModelFacts>;
  displayName?: string;
  prices?: ModelPrice[];
  endpointDeclarations?: UpstreamEndpointDeclaration[];
  endpointDeclarationState?: EndpointDeclarationState;
  catalogRateCard?: RateCard;
  catalogParameters?: Partial<ModelParameters>;
}

interface StoredCatalogModel {
  modelId: string;
  displayName: string;
  /** 各来源的原始观测记录，用于单来源刷新替换与绑定失效过滤 */
  observedBy: Partial<Record<ModelCatalogSourceKind, StoredModelObservation>>;
  /** 单一模型类型（对应唯一 operation）；冲突或无法判定时为 null */
  modelType?: ModelType | null;
  /** 目录异常标记：当不同来源或声明推导出互相冲突的 modelType 时置位，提示按支持端点重选 */
  catalogAnomaly?: CatalogAnomaly;
  /** 按优先级合并后的共用主事实（单份保存，允许多个 outputModalities） */
  facts: Partial<ModelFacts>;
  /** 每个主事实字段对应的胜出来源 */
  fieldSources?: Partial<Record<keyof ModelFacts, ModelCatalogSourceKind>>;
  /**
   * 稀疏差异嵌套字典：仅当不同来源对同一字段给出了不同有效值时才写入；
   * 无冲突时整项省略。例如：{ contextWindow: { anthropic: 200000, gemini: 90000 } }
   */
  fieldDiffs?: {
    [K in keyof ModelFacts]?: Partial<Record<ModelCatalogSourceKind, ModelFacts[K]>>;
  };
  /** 去重后的上游协议端点声明（含本地未适配协议） */
  endpointDeclarations?: UpstreamEndpointDeclaration[];
  endpointDeclarationState?: EndpointDeclarationState;
  prices?: ModelPrice[];
  catalogRateCard?: RateCard;
  catalogParameters?: Partial<ModelParameters>;
  /**
   * 各目录接口专属扩展 JSON（按目录来源分命名空间存放，与共用模型结构解耦）：
   * - site-catalog (NewAPI)：原始 endpointTypes（含尚未适配的协议键）、billing、enableGroups 等
   * - openrouter-catalog：canonicalSlug、topProviderContextLength、supportedParameters 等
   * - gemini / anthropic / openai：各原生目录接口特有的原始扩展字段
   */
  sourceExtras?: Partial<Record<ModelCatalogSourceKind, Record<string, JsonValue>>>;
}
```

- **单来源增量刷新与失效**：
  - 刷新单个来源（或并发刷新全部来源）时，仅更新该来源对应的 `sources_json[source]` 与 `models_json` 中该来源贡献的 `observedBy`、声明、字段与 `sourceExtras[source]`，并重算主事实、`modelType`、`catalogAnomaly` 与 `fieldDiffs`；移除 `observedBy` 中已无任何成员来源（Key 列表或 OpenRouter 平台目录）的模型。
  - 单个来源的 `bindingRevision` 变更或撤权时，读取阶段自动屏蔽该来源的观测贡献与执行资格，其他未变更来源的结果保持可用。
  - 读取完整目录（含平台公开目录）失败时，保留 `model_catalogs` 中上次成功的快照，并在状态中标明失败来源与 `incomplete: true`。

解析保持有界，单模型端点声明的容量上限为 256 项，独立于本地支持协议数量。声明超过 256 项时本次刷新返回明确诊断，并保留上次成功目录。

可选的公开元数据读取失败或部分地址字段无效时，保留本次成功的 Key 模型 ID 列表及有效声明，并提示元数据缺失。详情分别记录三项独立信息：

| 信息 | 判定 |
| --- | --- |
| 协议适配状态 | 上游声明的协议在本地有对应适配，记为已适配；否则记为未知协议 |
| 地址 | 展示地址来自上游声明、本地适配器，或两者都没有 |
| 端点声明 | 响应是否返回端点声明；未返回时记为 `not-returned`（仅对支持端点声明的来源展示提示） |

**单一模型类型与异常冲突处理**：一个模型仅允许一种 `modelType` 以及由此自动生成的唯一 `operation`（允许同时具备多个 `outputModalities`，主输出由 `modelType` 固定）。完整端点声明与各目录来源统一解析为类型证据：证据一致时确定唯一 `modelType`；若不同来源或端点声明指向互相冲突的多种 `modelType`，记为 `catalogAnomaly`（异常数据），在列表与详情醒目标注，由用户结合支持的协议端点重新选择唯一的 `modelType` 与有效端点集合。未知声明的类型由用户确认或预置提供。

### 3.4 「全部」协议族与模型 ID 聚合

顶部协议族下拉框首项为「全部」，其后列出当前接入点已配置的协议族。**协议族下拉框仅作为界面筛选视图**：请求路由使用具体协议端点，缓存与配置均在账号 / 模型级统一维护，切换协议族筛选不丢失任何来源数据、端点勾选或草稿。

账号目录刷新动作以**账号目录**为单位执行：按 3.1 的发现模式，并发拉取该接入点启用的目录来源，NewAPI 或 OpenRouter 平台目录在同次刷新中只读取一次并复用；没有目录接口的协议族不发起网络请求。

聚合范围是当前后端与可见范围内的 `providerId + offeringId + accountId + modelId`。「全部账号」配置视图沿用一个明确取样账号读取目录。授权、连接与专属字段按供应商、接入点和账号分别保存，模型 ID 相同也各自独立。

各来源返回的模型按规范化后的完整模型 ID 精确分组（ID 规范化只做接口明确要求的部分，如移除 Gemini 资源名的 `models/` 前缀），一组在列表中只显示一行。各来源的 `rawModelId` 保留在 `observedBy` 中，实际请求按所选协议的 ID 规则发送。

在 NewAPI（`vendor-filtered`）模式下，站点公开目录只为至少出现在一个账号协议 Key 目录中的同 ID 模型补充字段、报价与端点声明；只在广场挂牌的模型只出现在公开站点目录浏览入口。

**模型列表与模型详情拆分及分页**：模型读取拆分为页面快照、分页列表与按需详情三层。`GraphModelSnapshot` 仅承载页面级元信息与账号目录摘要（`accountCatalogs`），模型条目通过以下两个独立接口读取：

1. **模型列表接口（`POST /api/v1/graph-agent/models/list`，轻量 + 分页）**：按当前供应商、接入点、账号/全部账号作用域、协议族筛选与搜索/状态筛选条件分页返回基础条目，默认每页 200 条（`pageSize` 默认 `200`，上限 `500`）。每条 `ModelListItem` 仅包含展示与筛选必需的基础字段：

| 列表字段 | 语义 |
| --- | --- |
| `modelId`、`displayName` | 去重后的模型 ID 与显示名（优先采用有别于 `modelId` 的显示名） |
| `presence`、`configured`、`executable` | 来源存在标记、是否含用户配置覆盖、是否存在可执行端点 |
| `modelType`、`typeSource`、`typeSourceLabel`、`catalogAnomaly` | 单一模型类型（未确定或冲突时为空）、类型来源及目录异常标记 |
| `inputModalities`、`outputModalities` | 列表图标展示所需的输入/输出模态摘要 |
| `effectiveEndpointCount`、`effectiveProtocols`、`configuredProtocols`、`unadaptedProtocolCount` | 跨族去重有效端点数、有效端点清单、存在独立覆盖的端点清单与未适配协议数 |

2. **模型详情接口（`POST /api/v1/graph-agent/models/detail`，按需加载）**：选中单个模型时按 `(providerId, offeringId, accountId, scope, modelId)` 读取完整的 `ModelDetailView`，包含：
   - 完整来源观测 `sources`、主事实 `summaryFields`、稀疏冲突 `fieldConflicts` 与按需派生的协议族变体 `familyVariants`；
   - 端点声明 `endpointDeclarations`、五个端点集合 `endpointSupport` 与 `catalogAnomaly` 诊断；
   - 模型公共配置 `sharedEntry`、各端点配置视图 `endpointEntries` 与已覆盖端点集合 `overriddenProtocols`；
   - 只读渠道报价 `catalogPrices` / `catalogRateCard` 与来源专属扩展 `sourceExtras`。

### 3.5 字段补齐优先级与冲突保留

远端目录合并逐字段采用固定优先级，与各来源响应完成顺序无关：

```text
NewAPI 站点 / OpenRouter 平台目录 > Gemini > Anthropic > OpenAI
```

NewAPI 站点目录与 OpenRouter 平台目录互斥启用：NewAPI 模板固定使用本站公开目录，OpenRouter 内置供应商固定使用 OpenRouter 公开目录，其余供应商不自动补充公开元数据。接入点不提供来源选择参数。手动匹配独立于自动目录。

优先来源缺少某字段时才取下一来源的有效值。「缺失」只指 `null` 或 `undefined`：有效的 `0`、`false` 和明确的空集合视为已提供并参与比较，无效值不参与补齐。未提供、未知与明确不支持三种状态分别记录。价格按操作、计量、币种、单位、分组及其他适用条件全部匹配后才补齐。

该优先级只用于远端目录合并与缺失字段补齐。用户覆盖、参考型号、「覆盖远端目录」沿用既有规则。

同一字段有多个不同的有效值时：主事实 `facts` 保留优先级最高的值，`fieldSources` 记录胜出来源，其余来源的不同值按来源键写入稀疏字典 `fieldDiffs[field][source]`。当读取或校验某个具体协议族的端点时，若 `fieldDiffs` 中存在该协议族的值，优先以该族值为准；否则采用主事实并标明补齐来源。

例如，虚构模型 `example-model` 的 NewAPI 站点声明上下文 `128,000`，Anthropic 列表声明 `200,000`，OpenAI 列表未提供该字段：

- `facts.contextWindow = 128000`，`fieldSources.contextWindow = "site-catalog"`；
- `fieldDiffs.contextWindow = { anthropic: 200000 }`；
- 聚合概览显示 `128,000` 并提示差异；Anthropic Messages 端点读取与容量校验使用 `200,000`；OpenAI 端点读取 `128,000` 并显示「站点目录补齐」。

同一模型在 OpenAI 列表声明 Responses、在 Anthropic 列表声明 Messages 时，端点声明求并集，与字段优先级无关。

刷新部分失败时在左侧目录顶栏展示紧凑告警条（包含失败来源、可读失败说明与单源重试入口），同时保留仍在有效绑定内的旧成功快照并标明聚合结果不完整；所有来源均正常就绪时，在刷新按钮旁以单枚状态胶囊收口，点击可展开各来源同步数量与详情。

### 3.6 内置供应商 OpenRouter 与独立公开目录

内置供应商 `providerId: "openrouter"`，显示名 OpenRouter，API Key 接入点 ID 为 `openrouter-api-key`。通过供应商贡献注册机制登记，描述、模型策略和目录适配位于 `packages/core/src/providers/openrouter/`；前端通过目录读取名称、图标及认证信息。

按[项目架构](../../../../architecture.md#21-产品-service-与共享传输)的供应商策略依赖方向，公共模型、认证、传输、计量和界面代码不按厂商分支。OpenRouter 的目录协议位于 `packages/core/src/protocols/openrouter/`，发现策略位于 `packages/core/src/providers/openrouter/`，图标素材映射位于 `packages/shared-ui/src/presentation.ts`。目录数据中用 `providerId: "openrouter"` 和来源取值 `openrouter-catalog` 标识来源。

账号连接采用 OpenRouter 官方 API 根地址 `https://openrouter.ai/api/v1`。首批开放 `openai-chat` 和 `openai-responses`，默认勾选集合取这两项与远端 `endpoints` 声明的交集，其余端点按 3.2 规则展示为未适配。不提供订阅用量查询（`supportsSubscriptionUsage: false`）。

`discoverAccountCatalog` 按接入点的 `CatalogDiscoverySpec` 编排发现，`resolveExpectedCatalogSources` 使用同一策略推导来源。模型发布者按绑定族取并集，跳过无目录能力的族和 `skipCatalogFamilies`（如 DeepSeek 的 Anthropic 族）。聚合时仅 `authoritativeMembership` 为真的来源可决定成员资格。

OpenRouter 保留 `vendor-full` 展示模式。账号刷新使用 Bearer 请求 [OpenRouter API](https://openrouter.ai/openapi.json) 的 `GET /api/v1/models/user?output_modalities=all`，将 ID 集合独立保存为 `openrouter-key`。Key 独有型号保留，公开目录独有型号排除。Key 请求失败保留同一绑定的上次成功快照，成功返回空集则清空。绑定变化或只有旧版公开快照时需重新刷新。公开目录失败时允许复用上次完整元数据或跳过补充，标记 `metadataUnavailable` 和 `incomplete`。

公共元数据通过 Core 的 HTTP 端口匿名读取 `GET https://openrouter.ai/api/v1/models?output_modalities=all`（不带账号 Key、`credentials: "omit"`、`redirect: "error"`），作为独立来源 `openrouter-catalog` 写入目录，不请求推理协议族的 `/models` 接口。`output_modalities=all` 使结果包含非文本输出模型；只有完整请求的结果可替换缓存。参见[官方模型列表结构](https://openrouter.ai/docs/api/api-reference/models/list-all-models-and-their-properties)与[完整输出类别查询规则](https://openrouter.ai/docs/guides/overview/models#output_modalities)。

OpenRouter 目录使用独立解析器，处理以下字段：

| OpenRouter 字段 | 本地用途 |
| --- | --- |
| `id`、`canonical_slug`、`name` | 精确目录身份、匹配辅助标识、显示名；保留完整命名空间及变体后缀 |
| `context_length`、`top_provider.context_length`、`top_provider.max_completion_tokens` | 容量规格：主上下文取 `context_length ?? top_provider.context_length`，来源记为 `openrouter-catalog`；`top_provider.context_length` 原值另存于 `sourceExtras["openrouter-catalog"]` |
| `architecture.input_modalities`、`architecture.output_modalities` | 输入输出模态及操作类型判定的证据 |
| `supported_parameters`、`default_parameters` | 映射已知能力、参数支持及有效默认值；列表缺项时该能力保持未知 |
| `endpoints` | OpenRouter 对该模型实际暴露的协议路径，映射到本地端点并保留未适配路径 |
| `pricing` | 保留金额、原始单位与条件，按现有价卡规则规范化，并使用基于 `openrouter` 与模型 ID 的稳定 `rateCardId` |

字段含义对照[官方模型目录说明](https://openrouter.ai/docs/guides/overview/models)。token 单价按每 token 报价，规范化时换算为每百万 token；输入图片价格与生成图片价格分属不同操作和计量维度。未知能力或未提供档位保持未知，思考强度档位只取有明确依据的值。

OpenRouter 作为供应商时，进入账号视图须先有该供应商的有效账号绑定；执行资格按所选账号的余额、权限和路由逐次校验。公开数据按 OpenRouter 来源与抓取修订缓存复用，自动目录与 4.5 手动匹配共用解析与缓存，读取公开参考数据无需 OpenRouter 账号。

预置数据的[来源记录](../../../../../apps/graph-agent/resources/presets/model/README.md)与运行时解析器共用可复用的规范化规则；预置包及其中人工核实值保持原样。

## 4. 协议元数据、端点多选与统一配置存储

### 4.1 协议端点显式声明模型类型

`ModelEndpointDescriptor` 显式声明 `supportedModelTypes: readonly ModelType[]`，筛选与保存校验以该集合为依据。

`operation` 和 `ioProfile` 继续定位端点下的调用用途及配置分组。端点增加类型的前提是同时具备对应的操作、参数模板和输入输出组合映射。单值 `modelType` 保留为兼容字段，候选生成只读取 `supportedModelTypes`。

| 本地端点 | 基础支持类型 |
| --- | --- |
| OpenAI Chat、OpenAI Responses、Anthropic Messages、Gemini GenerateContent | `text-llm` |
| OpenAI 图片生成、OpenAI 图片编辑 | `image` |
| Gemini 两种 TTS、OpenAI Speech | `tts` |
| OpenAI Transcriptions | `asr` |
| OpenAI Embeddings | `embedding` |
| Grok 视频生成 | `video` |
| Cohere Rerank | `rerank` |
| Jev Decision | `decision` |
| OpenAI Batch | 沿用已实现操作的支持范围与批处理条件 |

端点能否执行由适配器实现决定。上游协议与本地端点按协议定义对应，相似用途或名称的协议各自适配（例如 Doubao 视频与 Grok 视频是两个独立协议）。

决策端点 Jev Decision（`jev-decision`）提交 `state` 与类型化问题（`choice`、`noul`、`score`、`box`），返回带概率的结构化答案。它是专用单端点族 `jev` 的默认端点，`POST /v1/systemone`，Bearer 认证。必填输入为 `text` 与 `choice`，可选输入为 `image`，输出为 `choice`，与预置包的 `decision` 档案一致。决策执行器就绪前，该端点提供资料与参数编辑，型号靠手工登记或由平台目录提供。[决策与工具](../../../../graph-agent/ui/model-configuration/decision-and-tools.md)

TypeSafe Jev、OpenRouter 统一决策接口、Gemini decision 与 Cloudflare clef 共用 `jev-decision`，站点差异按连接配置：

| 差异 | 配置位置 | 例子 |
| --- | --- | --- |
| 资源名 | 路由的 `relativePath` 覆盖端点默认的 `systemone`；版本前缀写入 API 根地址 | OpenRouter：根地址 `https://openrouter.ai/api/alpha`，`relativePath` 为 `decisions`。Gemini：根地址 `https://generativelanguage.googleapis.com/v1beta`，`relativePath` 为 `decisions` |
| 鉴权 | 族策略 `familyPolicies.jev.authentication` 覆盖端点默认的 Bearer | Gemini 填 `x-goog-api-key` |
| 多模态 | 型号的输入模态 | 支持图片的型号在 `inputModalities` 中加入 `image`，档案将其列为可选输入 |

`ModelEndpointDescriptor.pathOverridable` 标记允许覆盖资源名的端点，当前只有 `jev-decision`；其余端点携带 `relativePath` 时校验失败。`relativePath` 由不以斜杠开头或结尾的路径段组成，不含查询串、片段、`.` 与 `..`，不能包含 API Key，与端点默认值相同时按省略处理。GraphAgent 的自定义供应商编辑器在端点的「专属参数」中提供「路径后缀」输入，端点芯片显示生效路径。只改 `relativePath` 时该明细的 `bindingRevision` 失效，`familyBindingRevision` 保留。OpenAI 的 `/v1/decisions` 使用另一套协议，接入时登记独立端点。

NewAPI 的协议映射支持一对多并覆盖全部已适配上游协议键，同时在 `sourceExtras["site-catalog"]` 完整保留原始 `endpointTypes`（含尚未适配的上游协议键）：

- `openai` → `openai-chat`
- `openai-response` → `openai-responses`
- `anthropic` → `anthropic-messages`
- `gemini` → `gemini-generate-content`（以及面向 `tts` 模型类型的 `gemini-tts`）：上游默认路径为 `POST /v1beta/models/{model}:generateContent`，路径校验与匹配兼容 `{model}` 路径模板占位符，站点根匹配覆盖 `/v1beta` 等协议族原生版本路径。
- `image-generation` → `openai-images-generations`（以及路径覆盖 `/v1/images/edits` 时关联 `openai-images-edits`）
- `embeddings` → `openai-embeddings`

图片生成与图片编辑各自保留请求路径和 IO 要求；上游声明或路径定义同时覆盖两者时才自动关联两项，仅有 `image-generation` 声明时只关联生成。

### 4.2 自动支持集合与用户选择

模型的配置与端点选择按 `providerId + offeringId + accountId(或全部账号) + upstreamModelId` 合并为 **1 份模型配置**，可同时包含多个协议族的端点；协议族不在唯一键中。

定义以下五个端点集合：

| 集合 | 含义 |
| --- | --- |
| `compatibleEndpoints` | **可选端点池**：当前供应商/接入点已提供连接基础、且 `supportedModelTypes` 包含该模型类型的全部已适配端点（隐藏端点须满足各自条件）。无论该模型的远端目录数据中是否声明了该协议，只要供应商提供了该端点且类型匹配，即出现在可选池中。 |
| `autoAvailableEndpoints` | **默认勾选集合**：在 `compatibleEndpoints` 中，远端模型数据明确声明支持（或无端点声明的原生目录按来源推导）的端点集合。 |
| `selectedEndpoints` | **用户自定义勾选**：`config_json.endpoints.selected` 中保存的非空 `EndpointProtocol[]`；未设置时为自动模式。 |
| `effectiveEndpoints` | **有效支持端点**：自动模式取 `autoAvailableEndpoints`；自定义模式取 `selectedEndpoints ∩ compatibleEndpoints`。 |
| `executableEndpoints` | **当前可执行端点**：`effectiveEndpoints` 中当前账号、实时有效路由、授权及适配器均允许执行的项。 |

```mermaid
flowchart LR
  META["端点元数据<br/>supportedModelTypes"] --> COMPAT["compatibleEndpoints<br/>模型类型可用 ∩ 供应商已提供"]
  ROUTE["供应商/接入点已提供端点"] --> COMPAT
  COMPAT --> AUTO["autoAvailableEndpoints<br/>远端数据包含 → 默认勾选"]
  COMPAT --> SELECT["selectedEndpoints<br/>用户勾选的 EndpointProtocol[]"]
  AUTO -->|"自动模式"| EFF["effectiveEndpoints<br/>有效支持端点"]
  SELECT -->|"自定义模式（取 ∩ compatible）"| EFF
  EFF -->|"动态核验当前路由与授权"| EXE["executableEndpoints<br/>当前可执行端点"]
  EFF --> COUNT["列表「n 个端点」<br/>跨族去重"]
```

`executableEndpoints` 中的文本端点是试聊候选的来源，筛选条件与选择交互见[试聊选型设计](../../../../graph-agent/test-chat-selection/design.md#4-正式-chat-模式交互与候选范围)。

**编辑页的核心控件与页签信息布局**：

1. **顶部提示区**（按需出现）：
   - **目录异常冲突条**：当模型存在 `catalogAnomaly` 时展示冲突来源对照表，引导用户确认唯一 `modelType` 并重新勾选支持端点。
   - **OpenRouter 匹配反馈卡**：匹配后以结构化卡片展示「已应用 N 项」与中文化的「已跳过 M 项（字段名称与原因）」。
2. **「支持的协议端点」复选区**（按协议族列出全部 `compatibleEndpoints`，至少保留 1 项）：
   - 自动模式下默认勾选 `autoAvailableEndpoints` 并标「目录默认」；目录数据未包含但供应商已提供的端点默认未勾并标「手动可选」，勾选后即加入有效集合，远端目录缓存保持原样。
   - 改变勾选即进入自定义模式；「恢复目录默认」删除本层 `endpoints` 覆盖，重新沿用继承值或自动集合。自定义模式下后续目录新增端点保持未勾，界面明确标识当前模式。
3. **「当前编辑范围」切换条**（与勾选集合正交，切换不丢勾选草稿）：
   - **默认选中「全部已选端点（公共配置）」**：在此视图下修改能力、参数、参考型号或价格并保存，写入 `config_json.shared`，一次保存对该模型所有已选协议端点统一生效。
   - **按需切换具体端点**：紧随其后列出当前已勾选的有效端点，以及已存有独立覆盖但暂时取消勾选的端点（标注「已停用」）；存在专属覆盖的端点显示圆点标记。切换到某个具体端点（如 `openai-images-edits` 或 `openai-responses`）时，仅修改的字段写入 `config_json.endpointOverrides[protocol]`，其余字段标注「继承公共配置」，并可单字段回退公共配置；「预览请求」针对具体端点执行。
4. **只读上游目录信息按语义归位至对应页签**（所有枚举值、模态、计费项与数字均使用中文标签与千分位格式）：
   - **模型基本信息页签（「能力与限制」页签）**：在可编辑能力与限制下方折叠展示只读的「上游协议端点声明」与「目录字段来源与跨源差异」对照表；缺少 `method` 或 `path` 时省略对应项，未返回声明时展示统一空提示。
   - **价格页签（「生效价格」页签）**：上半区展示用户可编辑的生效单价；下半区折叠展示只读的「上游渠道报价」（含 New API 多分组渠道报价与 OpenRouter 条件费率），与上半区用户保存的生效价格隔离呈现。
   - **仅含未适配协议、无编辑页签的只读模型**：在未适配提示下方直接展示上述只读折叠区（目录字段来源与差异、上游协议端点声明与上游渠道报价）。

手工登记采用相同的端点复选规则，一次提交写入 1 行 `model_configs`（同时写入 `displayName`、`model_type`、`manual` 与 `endpoints`）。已知类型只有一个候选时默认勾选；待核实模型先确认类型，再保存非空端点集合。

「至少一个端点」只约束新增或修改模型配置。上游目录记录没有这项约束，只有未知协议的模型照常完整展示在目录中。

### 4.3 未适配协议与数量口径

左侧「n 个端点」显示模型完整 `effectiveEndpoints` 的跨族去重数量。选择具体协议族筛选时，只过滤列表范围并可补充「本族 m 个」，完整支持总数保持不变。

未适配的上游协议在详情单独列出，不计入本地配置端点数：

- 同时存在有效端点与未适配协议时，模型行显示「2 个端点 · 3 种协议未适配」。
- 只有未知协议、有效端点数为 0 时，模型行直接显示「协议尚未适配」。

`configuredProtocols` 表示在 `endpointOverrides` 中存在专属覆盖的端点集合（模型存在公共覆盖时整体标记「已配置」），计数与勾选状态由 `effectiveEndpoints` 决定。取消某端点的勾选时保留其 `endpointOverrides[protocol]`，重新勾选后恢复生效。

批处理端点保持隐藏与能力约束，满足条件并进入有效集合时才计数。当前账号撤权或删除某路由时，用户保存的 `endpoints.selected` 保留，`executableEndpoints` 即时排除该端点。

### 4.4 保存、继承与迁移

业务库第 6 号迁移将 `model_configs` 升维为模型级单行存储，并将 `model_catalogs` 重构为账号级单份聚合表：

```sql
-- 模型级统一配置表
CREATE TABLE model_configs (
  id INTEGER PRIMARY KEY,
  provider_id TEXT NOT NULL,
  offering_id TEXT NOT NULL,
  upstream_model_id TEXT NOT NULL,
  account_id TEXT REFERENCES accounts(account_id) ON DELETE CASCADE,
  account_identity TEXT,
  model_type TEXT,
  config_json TEXT NOT NULL
);
CREATE UNIQUE INDEX model_configs_offering
  ON model_configs(provider_id, offering_id, upstream_model_id)
  WHERE account_id IS NULL;
CREATE UNIQUE INDEX model_configs_account
  ON model_configs(account_id, provider_id, offering_id, upstream_model_id)
  WHERE account_id IS NOT NULL;
```

| 表 | 定位键 | 保存内容 | 相比 v5 的结构变化 |
| --- | --- | --- | --- |
| `model_catalogs` | `(visibility_ref, provider_id, offering_id, account_id)` | 每账号 1 份去重聚合目录（`sources_json` + `models_json`，差异字段稀疏嵌套） | 主键收口至账号级，按账号保存单份聚合目录 |
| `model_configs` | `(provider_id, offering_id, upstream_model_id, account_id)`；`account_id IS NULL` 表示「全部账号」 | 模型级 `displayName`、`manual`、`endpoints`、`shared`（公共覆盖）与 `endpointOverrides`（按协议端点稀疏覆盖） | 取消 `route_id` 拆行，改为模型级单行并内置 `endpoints` 多选 |
| `model_state` | 固定单行 `id = 1` | 仅保留 `settings_revision`、`active_pack`、`previous_pack` | v6 过渡期增列后已由 v7 迁移正式退役全局测试绑定列 |

```mermaid
erDiagram
    accounts ||--o{ model_catalogs : "每账号 1 份聚合目录（级联删除）"
    accounts |o..o{ model_configs : "每模型 1 行统一配置（可空表示全部账号，级联删除）"
    model_rate_cards |o..o{ model_configs : "价卡引用（shared 或 endpointOverrides）"
```

**继承与合并顺序**（解析账号 `A` 上模型 `M` 的端点 `P`）：

1. 远端目录基线：读取 `model_catalogs` 中 `M` 的主事实 `facts`，若 `fieldDiffs` 存在 `P` 所属来源的差异值则以该来源值为准；结合预置与「覆盖远端目录」规则形成下层基线；
2. 公共默认层（`account_id IS NULL`，仅内置供应商）：依次应用 `offering.shared` → `offering.endpointOverrides[P]`；
3. 账号覆盖层（`account_id = A`）：依次应用 `account.shared` → `account.endpointOverrides[P]`；
4. 端点选择继承：`account.endpoints` 优先于 `offering.endpoints`，均缺省时走自动模式（`autoAvailableEndpoints`）。

**写入事务与边界规则**：

| 情况 | 处理 |
| --- | --- |
| 保存端点选择或配置草稿 | 在同一 `repo.edit` 事务内校验 `expectedSettingsRevision`、模型类型及涉及端点的合法性；写入 `endpoints`、`shared` 或 `endpointOverrides[protocol]`。`endpoints.selected` 仅存储 `EndpointProtocol[]`，不持久化绑定修订。 |
| 所有配置项均已清空 | 事务结束时若 `displayName`、`manual`、`model_type`、`endpoints`、`shared`、`endpointOverrides` 全为空，直接 `DELETE` 该行。 |
| 更换 API Key 或修改同族其他端点 | `endpoints.selected` 仅存 `EndpointProtocol[]`，用户选择保留；实际出站资格按最新路由与授权动态计算。 |
| 撤销手工登记 | `manual` 仅保存 `{ visibilityRef, registeredAt }`（不绑定 `bindingRevision`，更换 API Key 或修改路由保留手工登记模型；删除账号随外键级联清理）。撤销登记时清除该模型行的 `manual`（以及登记写入的 `displayName` / 登记类型确认）；若无其他覆盖则删除整行。 |
| 更改模型类型 | 一个模型仅保留单一 `modelType` 与对应的唯一 `operation`（允许多个 `outputModalities`）。预览重新计算 `compatibleEndpoints`，提示与新类型不兼容的已选端点；提交时更新该行的 `model_type`（跨族唯一，消除 `catalogAnomaly` 冲突标记）并要求至少保留 1 项有效端点。 |
| 取消某个端点 | 从 `endpoints.selected` 移除该 `protocol`，保留 `endpointOverrides[protocol]`；该端点退出可执行候选。 |
| 上游撤掉端点或删除路由 | 自动模式重算；自定义模式保留 `endpoints.selected` 供修正，失效端点显示诊断且停止调用。 |
| v5 旧库升级（第 6 号迁移） | 1. 按 `(provider_id, offering_id, upstream_model_id, account_id)` 合并 v5 `model_configs`：单行旧记录迁入 `shared`；多端点旧记录提取共性到 `shared`、差异项放入 `endpointOverrides[route_id]`；旧行不生成 `endpoints`（按自动模式读取）；同步把原 `model_state.selected_config_id` 与旧行 `route_id` 映射到新行 ID 与 `model_state.protocol`。<br/>2. 重建 `model_catalogs` 为账号级单份结构（旧缓存属于可重拉快照，升级时清空待首次访问自动刷新）。<br/>3. 同步更新启动升级器 `graph-agent-upgrader.ts` 的表列适配。 |

### 4.5 参考型号右侧「从OpenRouter匹配」

在参考型号下拉框右侧提供按钮「从OpenRouter匹配」，与既有「覆盖远端目录」入口并列；窄窗口允许按钮换行，按钮在语义上属于参考型号这一行。按钮主动查找并填充当前模型数据，内置供应商与自定义供应商均可使用。

该动作独立于自动目录聚合：匹配结果作为用户草稿处理，接入点的自动发现模式保持不变。NewAPI 接入同样可以主动使用。

**匹配对象与规则：** 使用正在编辑的模型 ID、已知原厂标识、模型类型和当前操作查找 OpenRouter 完整目录，按以下顺序确定候选：

1. 匹配完整 `id` 或明确登记的 `canonical_slug`。
2. 未命中时，按已验证的厂商命名空间和明确别名，把原厂完整 ID 对应到 OpenRouter 的同型号。去除命名空间后的完整 ID 命中、候选唯一且厂商相符时可直接采用。
3. 连字符与点分版本的转换以别名登记为依据；日期、版本与 `:free` 等变体后缀参与比较。

匹配依据限于以上三种；任意标点替换、最长前缀回退和显示名模糊匹配都不产生候选。

```mermaid
flowchart TD
  CLICK(["点击「从OpenRouter匹配」"]) --> LOAD["读取完整目录快照<br/>显示加载状态并防重复点击"]
  LOAD --> CAND["按完整 id 或已登记的 canonical_slug 查找候选"]
  CAND --> MISS{"没有候选？"}
  MISS -->|是| ALIAS["按已验证的厂商命名空间与别名查找同型号"]
  MISS -->|否| COUNT{"候选数量"}
  ALIAS --> COUNT
  COUNT -->|0 个| NONE["显示「未找到对应模型」<br/>草稿保持原样"]
  COUNT -->|多个| PICK["列出完整 ID 与名称供选择<br/>选定前草稿不变"]
  COUNT -->|1 个| CHECK
  PICK --> CHECK{"模型、作用域、类型、编辑范围与草稿版本未变？"}
  CHECK -->|已变化| DROP["丢弃本次结果"]
  CHECK -->|未变| TYPE{"类型校验"}
  TYPE -->|"类型一致，或来源能确定兼容类型"| FILL["填充可映射字段<br/>标记「用户修改」与未保存"]
  TYPE -->|"与已有类型冲突"| DIFF["展示差异<br/>按类型与端点校验处理"]
```

**填充范围：** 将确定匹配记录中能映射为当前类型、操作及 IO 配置的可编辑事实、调用默认参数、报价和价卡条件填入当前草稿（公共编辑视图写入 `shared` 草稿，具体端点视图写入该端点草稿）。来源未提供、当前类型不适用、无法无损表达或尚不识别的字段保留原值，跳过原因使用本地化字段名称以结构化列表展示。

模型类型待核实时，若来源能明确确定兼容类型，按正常类型变更走预览确认；已有类型与来源冲突时展示差异，写入前照常通过类型与端点校验。`operations`、`vision`、固定主输出及派生字段按原规则计算，保持只读。

所有实际填充的可编辑字段立即显示「用户修改／用户覆盖」及未保存状态。填充值与当前继承值相同时同样记为修改，字段来源从继承转为显式用户覆盖。保存后落盘为可追溯的用户覆盖（记录精确匹配 ID、抓取时间、来源地址和字段清单）。放弃草稿撤销本次填充；重置字段恢复下层有效值；已保存覆盖固定为保存时的值，后续目录更新不影响已存值。

此动作只填充草稿字段：上游请求 ID、供应商、账号、连接地址、支持端点勾选集合和参考型号选择保持不变。

执行匹配期间显示加载状态并防重复点击；网络失败保留完整草稿。响应到达时核对模型、作用域、类型、编辑范围和草稿版本，不一致则丢弃本次结果。解析与候选查询通过现有产品 Service 和 Hono 通路，请求匿名发往 OpenRouter。

## 5. 「预置模型数据」弹框

模型配置页顶部按钮顺序为「管理供应商」「预置模型数据」。入口按钮打开复用现有对话框体系的弹框，标题为「预置模型数据」。

弹框保留当前修订、可回滚修订、导入本地包、检查并启用更新、回滚及原有失败提示。未配置更新源、没有可回滚修订或正在执行操作时，沿用相应禁用原因。打开弹框只展示状态；网络更新检查和启用数据包由弹框内的操作触发。

模型草稿与弹框开关互相独立：打开、关闭弹框后草稿保留；执行会改变活动包的动作前，复用现有的保存、放弃、继续编辑处理。操作成功后更新快照和关联模型视图，失败保留当前活动包。动作执行中禁止重复提交；弹框关闭后到达的结果，先核对上下文未变再应用。

弹框支持内部滚动、键盘焦点约束、Escape 关闭及关闭后焦点回到入口按钮；操作状态和错误可被读屏读取。预置包校验和快照规则沿用既有实现。

## 6. 交付范围与关键决定

任务分解、依赖与验收清单见[实施计划](./implementation-plan.md)。本轮交付目录发现解耦、单份聚合目录、模型级统一配置、端点多选、分页列表与按需详情、完整未适配协议展示、预置数据弹框和 OpenRouter 接入；媒体协议的执行器不在本轮范围。

| 关键决定 | 最终方案 |
| --- | --- |
| 目录发现与协议族解耦 | 推理协议族与目录拉取拆开；OpenAI / Anthropic / Gemini 使用各自原生目录，无目录接口的协议不阻塞拉取；OpenRouter 使用 `vendor-full` 站点 Key 过滤，NewAPI 使用 `vendor-filtered`（协议 Key 目录过滤完整站点目录）。 |
| 持久化粒度 | `model_catalogs` 按账号保存 1 份协议无关的共用模型列表，差异字段按来源做稀疏嵌套字典 `fieldDiffs`，各目录接口专属字段统一存入 `sourceExtras` JSON；`model_configs` 按模型保存 1 行（含 `manual`、`endpoints`、`shared` 与 `endpointOverrides`），`manual` 不绑定 `bindingRevision`。 |
| 模型类型与列表分页 | 一个模型仅允许单一 `modelType` 与自动派生的唯一 `operation`，允许多个 `outputModalities`；目录类型冲突时标记 `catalogAnomaly` 并引导按支持端点重选。模型列表与模型详情拆分为独立接口，列表仅含基础字段并支持分页（默认 200 条）。 |
| NewAPI 协议映射 | 在 `sourceExtras["site-catalog"]` 保留原始 `endpointTypes`；映射 `gemini` → `gemini-generate-content` / `gemini-tts`，路径解析与校验兼容 `{model}` 占位符与 `/v1beta` 前缀。 |
| 端点可选池与默认勾选 | 凡是模型类型可用且供应商已提供的端点均可选，无论远端模型数据是否包含；远端数据包含的默认勾选；`endpoints.selected` 仅存 `EndpointProtocol[]`。 |
| OpenRouter 首批可执行端点 | 开放 `openai-chat` 与 `openai-responses`，其他路径保留在目录详情。 |
| 模型配置与匹配界面 | 默认编辑「全部已选端点（公共配置）」，按需切换已勾选端点做稀疏覆盖；切换编辑范围保留勾选集合；左侧来源状态正常时收口为状态胶囊，失败时露出紧凑告警条与单源重试；匹配多候选时由用户核对完整 ID 和名称后选择，跳过原因结构化本地化展示。 |
| 只读目录信息页签归位 | 「能力与限制（模型基本信息）」页签内折叠展示只读「上游协议端点声明」与「目录字段来源与跨源差异」；「生效价格」页签内折叠展示只读「上游渠道报价」（与用户编辑价格隔离）；仅含未适配协议的无页签模型在提示下方直接展示完整只读证据。 |
