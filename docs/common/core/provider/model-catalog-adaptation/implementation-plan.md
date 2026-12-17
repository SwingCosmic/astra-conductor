# 模型目录适配实施计划

状态：已完成（阶段 1–7 全部交付）。设计依据：[模型目录完整展示、目录发现解耦、模型级统一配置与 OpenRouter 接入](./design.md)。字段、算法、交互和错误语义以设计为准，本文维护任务、依赖和验收状态。

## 总体顺序

工作项按硬依赖分阶段推进，最后一阶段统一联调与交付；阶段 6 只涉及模型配置页顶部入口与弹框布局，可与阶段 3、4、5 并行。试聊选型见[试聊选型实施计划](../../../../graph-agent/test-chat-selection/implementation-plan.md)：本计划已交付其所需的账号级聚合目录、五个端点集合和模型级配置。试聊选型在本计划之后实施，并退役本计划留下的全局测试绑定。

```mermaid
flowchart LR
  S1["阶段 1<br/>契约与端点元数据"] --> S2["阶段 2<br/>NewAPI 解析与发现解耦基础"]
  S1 --> S3["阶段 3<br/>目录发现解耦、单份目录与统一配置存储"]
  S2 --> S3
  S2 --> S4["阶段 4<br/>模型配置界面（统一编辑与证据展示）"]
  S3 --> S4
  S3 --> S5["阶段 5<br/>OpenRouter 平台目录与匹配填充"]
  S4 --> S5
  S5 --> S7["阶段 7<br/>联调与交付"]
  S6["阶段 6<br/>「预置模型数据」弹框"]
  S4 --> S7
  S6 --> S7
```

测试夹具使用虚构模型、路径和凭据，按行为与契约边界覆盖目录解析、发现模式、单份聚合与差异嵌套、模型级统一配置与端点覆盖、v5→v6 迁移、OpenRouter 匹配导入及未适配协议展示。

## 阶段 1：契约与端点元数据

依赖：无。本阶段维护类型、端点元数据与命令契约。全局测试绑定的过渡字段与命令（`GraphModelSnapshot.savedSelection`、`ModelListItem.isSavedTestModel`、`saveModelSelection`）保留至试聊选型计划退役。

设计引用：[目录发现模式](./design.md#31-列表来源与完整性)、[端点声明](./design.md#32-newapi-端点元数据)、[显式支持类型](./design.md#41-协议端点显式声明模型类型)、[端点集合与统一编辑](./design.md#42-自动支持集合与用户选择)、[保存与迁移](./design.md#44-保存继承与迁移)。

步骤：

1. `packages/contract/src/common/dto/model-endpoint.ts`：为 `ModelEndpointDescriptor` 增加 `supportedModelTypes: readonly ModelType[]`，登记 15 个端点基线及决策端点 `jev-decision`（含 `pathOverridable`、可选输入 `image`）；`packages/contract/src/common/dto/connection.ts` 的 `ModelRouteInput` 增加可选 `relativePath` 校验与 `endpointRelativePath`。
2. `packages/contract/src/graph-agent/models.ts` 与 `model-operations.ts`：
   - 定义 `UpstreamEndpointDeclaration`、单一 `modelType` 与 `catalogAnomaly`（类型冲突异常标记）、五个端点集合，以及各目录接口专属扩展容器 `sourceExtras`；
   - 拆分模型列表与模型详情接口：定义轻量分页列表请求/响应（默认 `pageSize = 200`，上限 `500`，仅返回列表展示与筛选必需基础字段）与按 `modelId` 按需读取的模型详情接口；
   - 目录刷新命令支持按账号目录刷新；
   - 端点选择命令与草稿保存的 `endpointSelection` 传递 `EndpointProtocol[]`；
   - `SaveModelDraftRequest` 支持指定编辑目标：`target: "shared"`（默认写入模型公共配置，对所有已选端点生效）或 `{ protocol: EndpointProtocol }`（写入该端点专属稀疏覆盖 `endpointOverrides[protocol]`）。
3. `packages/contract/src/graph-agent/custom-providers.ts`：接入点不提供公开目录来源覆写参数。
4. `packages/contract/test/contract.test.ts`：覆盖 15 个端点的 `supportedModelTypes`、`jev-decision`、`relativePath`、分页列表/详情契约、账号级刷新与公共/端点级草稿校验。

验收：

- [x] `modelEndpointDescriptors` 中 15 个端点的 `supportedModelTypes` 与设计 4.1 的基线表逐项一致。
- [x] `jev-decision` 是 `decision` 操作唯一的内置端点，支持 `relativePath` 覆盖、族鉴权头与可选图片输入，含 API Key 时拒绝带凭据绑定；其余端点携带 `relativePath` 时校验失败。
- [x] 契约完成模型列表（轻量分页，默认 200 条）与模型详情拆分，支持单一 `modelType` + `catalogAnomaly`、账号级目录刷新、`EndpointProtocol[]` 端点选择以及 `shared` / 指定端点两种草稿写入目标。
- [x] `@astra-conductor/contract` 的 `typecheck` 与 `test` 通过。

## 阶段 2：NewAPI 目录解析、端点声明与发现解耦基础

依赖：阶段 1。

设计引用：[发现模式](./design.md#31-列表来源与完整性)、[端点元数据](./design.md#32-newapi-端点元数据)、[缓存与解析](./design.md#33-缓存解析与能力判定)、[一对多映射](./design.md#41-协议端点显式声明模型类型)。

步骤：

1. NewAPI 站点完整目录解析：`packages/core/src/providers/new-api/model-catalog.ts` 的 `readNewApiCatalog` 解析 `/api/pricing` 顶层 `supported_endpoint` 路径表、分组报价与模型事实；保留原始协议键，缺失 `supported_endpoint` 时记为 `not-returned`；单模型声明容量上限为 256 项，超限时报错并保留上次成功目录。
2. 完整声明与一对多映射：
   - `packages/core/src/providers/new-api/model-catalog.ts` 与 `model-policy.ts` 将逐模型声明与路径表合并为 `UpstreamEndpointDeclaration[]`，在 `sourceExtras["site-catalog"]` 完整保留原始 `endpointTypes`（含未适配协议键）；
   - 将上游声明映射为本地端点，包括 `gemini` → `gemini-generate-content`（及 `tts` 模型的 `gemini-tts`，路径校验与匹配兼容 `{model}` 占位符与 `/v1beta` 前缀），图片生成与编辑按设计 4.1 分别关联。
3. NewAPI 发现组合与 Core 发现模式抽象：
   - 将 NewAPI 的「站点完整目录读取」与「协议 Key 目录过滤」拆分为组合流程，站点根匹配覆盖 `/v1`、`/v1beta` 等协议原生版本路径，合并遵循 `site-catalog > 协议 Key 目录` 优先级；
   - 各目录接口分别输出协议无关的共用模型结构与各自的 `sourceExtras`；
   - 在 `packages/core/src/providers/model-policy.ts` 与 `model-discovery.ts` 的策略接口中声明四种目录发现模式（`vendor-full` / `vendor-filtered` / `protocol-native` / `manual-only`）与通用缓存端口，与具体供应商子模块解耦。
4. 测试：`packages/core/test/new-api-model-discovery.test.ts` 覆盖顶层路径表、租户子路径、版本段不重复、完整 URL、100 项保留、257 项超限诊断、仅含未适配协议、`gemini`（`POST /v1beta/models/{model}:generateContent`）映射、`image-generation` 与编辑路径分离、原始 `endpointTypes` 保留在 `sourceExtras`、以及 Key 目录过滤完整站点目录且保持 `site-catalog > key-catalog` 优先级。

验收：

- [x] 夹具的 `/api/pricing` 顶层含 `supported_endpoint` 且站点安装在 `/tenant` 子路径：解析出各协议的方法与路径，`/tenant` 保留、`/v1` 不重复；响应缺少该字段时声明状态为 `not-returned`。
- [x] 夹具的单模型声明 100 种协议：全部保留。声明 257 项：刷新返回明确诊断，上次成功目录仍可读取。
- [x] 夹具的模型只声明本地未适配的协议：模型连同声明出现在发现结果中，适配状态为未适配。
- [x] 模型只声明 `image-generation`：只关联图片生成。声明或路径定义同时覆盖编辑路径：关联生成与编辑两项。
- [x] NewAPI 的 `gemini`（含 `/v1beta/models/{model}:generateContent`）映射为已适配的 `gemini-generate-content`（TTS 型号对应 `gemini-tts`），同时在 `sourceExtras` 保留原始 `endpointTypes`。
- [x] Core 公共发现层声明四种发现模式且不耦合具体供应商子模块；各目录接口输出协议无关的共用模型结构与 `sourceExtras`；NewAPI 合并遵循 `site-catalog > 协议 Key 目录`。
- [x] `@astra-conductor/core` 的 `typecheck` 与 `test` 通过。

## 阶段 3：目录发现解耦、单份聚合目录与模型级统一配置存储

依赖：阶段 1、2。

设计引用：[列表来源](./design.md#31-列表来源与完整性)、[单份缓存](./design.md#33-缓存解析与能力判定)、[聚合视图](./design.md#34-全部协议族与模型-id-聚合)、[字段优先级](./design.md#35-字段补齐优先级与冲突保留)、[端点集合](./design.md#42-自动支持集合与用户选择)、[保存与迁移](./design.md#44-保存继承与迁移)。

步骤：

1. **业务库 v6 迁移与启动升级器适配**：
   - `apps/graph-agent/src/platform/business-database.ts` 新增第 6 号迁移：
     - 重建 `model_configs` 为模型级单行表，唯一键为 `(provider_id, offering_id, upstream_model_id, account_id)`（公共与账号两个部分唯一索引），`model_type` 可空；将 v5 同模型多端点旧行合并为 1 行（单行旧配置迁入 `shared`，多端点旧行提取共性到 `shared`、差异项写入 `endpointOverrides[route_id]`，同步映射 `model_state.selected_config_id` 与新增的 `model_state.protocol` 列）；
     - 重建 `model_catalogs` 为账号级单份聚合表，主键为 `(visibility_ref, provider_id, offering_id, account_id)`，含 `updated_at`、`sources_json` 与 `models_json`（旧缓存重建清空，首次访问自动刷新）。
   - 同步更新 `apps/graph-agent/src/server/startup/graph-agent-upgrader.ts` 对 `model_configs`、`model_catalogs`、`model_state` 的读写适配。
2. **协议无关共用目录持久化与单来源刷新**：
   - 重构 `apps/graph-agent/src/server/models/repository.ts` 与 `apps/graph-agent/src/server/models/service.ts`：按 3.1 的四种发现模式执行账号级目录刷新（`vendor-full` 直读平台目录；`vendor-filtered` 拉取完整站点目录并用协议 Key 目录过滤；`protocol-native` 并发拉取 `openai`/`anthropic`/`gemini` 等具目录接口的协议；`manual-only` 跳过拉取）；
   - 将各目录接口独立映射后的规范化结果写入单份协议无关的 `model_catalogs`（共性字段存 `facts` + `fieldSources`，跨来源差异字段按来源写入稀疏字典 `fieldDiffs`，目录接口专属字段写入 `sourceExtras[source]`，各来源原始观测记录在 `observedBy`）；
   - 保持单一 `modelType` 与唯一自动派生 `operation`（允许多个 `outputModalities`）；来源间类型冲突时置位 `catalogAnomaly` 标记；单来源刷新或单来源绑定失效时只更新/过滤该来源贡献，失败时保留上次完整快照并标明 `incomplete`。
3. **模型级统一配置读写与合并解析**：
   - 重构 `apps/graph-agent/src/server/models/resolution.ts` 与 `apps/graph-agent/src/server/models/aggregation.ts`：
     - 解析具体端点 `P` 时按 `远端/预置基线（含该来源 fieldDiffs）→ offering.shared → offering.endpointOverrides[P] → account.shared → account.endpointOverrides[P]` 合并；
     - 模型显示名优先采用有别于 `modelId` 的有效显示名称；
     - `compatibleEndpoints` 取 `模型类型支持 ∩ 供应商已提供端点`（无论远端数据是否包含）；`autoAvailableEndpoints` 取远端数据包含/推导的端点；`effectiveEndpoints` 在自定义模式取 `endpoints.selected ∩ compatibleEndpoints`；`executableEndpoints` 动态结合实时路由与授权计算，换 Key 或修改同族其他端点保留用户勾选；
     - 跨族 `modelType` 确认统一保存在模型行的 `model_type` 列；
     - 手工登记（`manual: { visibilityRef, registeredAt }`，不绑定 `bindingRevision`）含多端点勾选只写 1 行 `model_configs`，移除手工登记只清该行 `manual` 并在其余覆盖均为空时整行删除；所有配置项清空时自动删除对应行。
4. **列表/详情接口拆分与分页路由**：
   - 在 `apps/graph-agent/src/server/models/routes.ts` 注册分页模型列表（默认 200 条、支持筛选/搜索）与按需模型详情路由；`GraphModelSnapshot` 仅返回页面级元信息与账号目录摘要 `accountCatalogs`。
5. **测试**：
   - `apps/graph-agent/test/platform/business-database.test.ts`：验证 v5→v6 迁移合并单端点与多端点旧配置、`model_state.protocol` 映射与 `model_catalogs` 账号级重建；
   - `apps/graph-agent/test/models/configuration.test.ts` 与 `apps/graph-agent/test/models/aggregation.test.ts`：覆盖四种目录发现模式、单份目录差异字典 `fieldDiffs`、字段优先级与有效零值、部分失败、跨族多选保存与恢复自动、更换 API Key / 修改同族路由后自定义端点选择保留、offering 级选择独立于账号绑定、多端点手工登记与撤销删除、配置清空自动删行、以及 `shared` 统一生效与 `endpointOverrides[p]` 单端点覆写。

验收：

- [x] 业务库第 6 号迁移完成 `model_configs` 模型级单行与 `model_catalogs` 账号级单份聚合重建；v5 旧库升级后单端点与多端点旧覆盖无损合并至 `shared` / `endpointOverrides`，端点集合按自动模式读取。
- [x] 同一账号多协议族中转站（如 OpenAI + Anthropic + Gemini）在 `model_catalogs` 中只存 1 份协议无关的共用模型列表，无冲突模型不生成 `fieldDiffs`，有冲突字段按来源存入稀疏 `fieldDiffs`，目录专属字段隔离在 `sourceExtras`；单一 `modelType` 发生目录冲突时标记 `catalogAnomaly`；无目录接口协议（如 `jev`、`cohere`）不阻塞目录刷新且端点照常可选。
- [x] 模型列表与模型详情已拆分为独立接口：列表只含必要基础字段并支持分页（默认 200 条），详情按选中模型按需加载。
- [x] NewAPI 模板拉取完整 `/api/pricing` 并按协议 Key 目录过滤可见模型与 Key 声明；`site-catalog > Gemini > Anthropic > OpenAI` 优先级与响应顺序无关，有效 `0`、`false` 和空集合被保留；单来源失败时标记 `incomplete` 并保留其余来源与旧快照。
- [x] 凡是模型类型可用且供应商已提供的端点均进入 `compatibleEndpoints`（无论远端模型数据是否包含）；远端数据包含的默认勾选进入 `autoAvailableEndpoints`。
- [x] 1 个模型勾选多个端点、修改公共字段或手工登记多端点，在 `model_configs` 中只占用 1 行；`manual` 不绑定 `bindingRevision`，更换 API Key 后手工登记与自定义端点选择均保留；修改公共配置一次性对所有已选端点生效，修改单端点覆盖仅影响该端点；撤销手工登记及清空全部配置时删除整行。
- [x] 更换 API Key、修改同族其他路由或保存「全部账号」选择后，用户自定义的 `endpoints.selected` 保留且不依赖取样账号绑定；路由移除或撤权时 `executableEndpoints` 即时停用。
- [x] 取消最后一项端点或提交不兼容端点时返回字段级错误并回滚整次写入。
- [x] `@astra-conductor/graph-agent` 服务端测试与启动升级器测试全部通过。

## 阶段 4：模型配置界面（统一编辑与证据展示）

依赖：阶段 2、3。

设计引用：[列表来源](./design.md#31-列表来源与完整性)、[端点元数据展示](./design.md#32-newapi-端点元数据)、[聚合](./design.md#34-全部协议族与模型-id-聚合)、[字段补齐](./design.md#35-字段补齐优先级与冲突保留)、[端点多选与统一编辑](./design.md#42-自动支持集合与用户选择)、[数量口径](./design.md#43-未适配协议与数量口径)。

步骤：

1. **列表分页、按需详情与左侧栏状态呈现**：
   - `apps/graph-agent/ui/src/pages/ModelsPage.vue`：顶部协议族下拉框首项「全部」作为纯视图筛选；刷新按钮触发账号级目录刷新；
   - `apps/graph-agent/ui/src/components/models/CatalogPanel.vue`：
     - 接入分页模型列表接口（默认每页 200 条，底部分页栏支持翻页与 50/100/200/500 页大小切换及服务端筛选），选中模型后按需拉取模型详情；
     - 默认展示全部模型，提供「全部 / 可调用 / 已配置 / 异常 / 未适配」快捷筛选，对存在 `catalogAnomaly` 的模型展示异常徽标；
     - 来源状态呈现：所有来源正常就绪时在刷新按钮旁显示单枚状态胶囊（点击展开各来源同步详情）；存在失败或降级时露出紧凑告警条，展示失败来源、可读失败说明与单源重试入口；
     - 列表端点口径按设计 4.3 展示：有效端点数为 0 且存在未知协议时直接显示「协议尚未适配」。
2. **端点复选、异常引导与统一编辑范围控件**：
   - `apps/graph-agent/ui/src/components/models/ModelFactsPanel.vue`：
     - 存在 `catalogAnomaly` 时在标题下方展示跨源类型冲突异常条，列出各源冲突类型并引导确认唯一 `modelType` 与重选端点；
     - 「支持的协议端点」复选区列出全部 `compatibleEndpoints`（按协议族分组），自动模式默认勾选 `autoAvailableEndpoints` 并标「目录默认」，无远端声明项标「手动可选」，支持「恢复目录默认」与模式标识；
     - 「当前编辑范围」切换条首项为「全部已选端点（公共配置）」（默认选中，保存写入 `shared` 一次生效），其后列出当前已勾选有效端点以及虽已取消勾选但存在历史 `endpointOverrides` 的端点（标「已停用」）；切换编辑范围保留端点勾选草稿；
     - 表单字段显示补齐来源（如「站点目录补齐」）与继承关系，单端点视图可按字段回退公共配置。
3. **只读目录证据页签归位与本地化**：
   - `apps/graph-agent/ui/src/components/models/CatalogEvidence.vue`、`catalog-labels.ts` 与 `ModelFactsPanel.vue`：
     - 统一使用中文标签映射与千分位数字格式化展示字段值、模态、思考档位与计费项；
     - 按页签语义拆分挂载只读折叠区：「能力与限制（模型基本信息）」页签内折叠展示「上游协议端点声明」与「目录字段来源与跨源差异」；「生效价格」页签内折叠展示只读「上游渠道报价」（New API 多分组报价表与 OpenRouter 条件费率表），与上半区用户可编辑生效价格隔离呈现；仅含未适配协议、无编辑页签的只读模型直接在未适配提示下方展示完整只读证据；
     - 缺少 `method` 或 `path` 时省略对应项，未返回端点声明时展示统一空提示，跨源冲突项以对照表呈现。
4. **手工登记**：采用相同的模型级端点复选规则，不绑定 `bindingRevision`，一次提交生成单条模型配置。
5. **测试**：`apps/graph-agent/ui/test/models-page.test.ts` 覆盖跨源异常提示、端点多选与公共/端点级编辑切换及只读证据页签展示。

验收：

- [x] 模型列表分页加载（默认 200 条，支持切页与页大小切换），选中模型后按需加载详情；目录类型冲突的模型展示异常标记并可在顶部异常条确认唯一类型与重选端点；全部来源正常时左栏仅显示状态胶囊，失败时露出紧凑告警条与单源重试；仅有未知协议时行内显示「协议尚未适配」。
- [x] 「全部」视图与单族视图的模型显示名一致，同 ID 模型只显示一行，计数为跨族去重有效端点数。
- [x] 详情默认编辑「全部已选端点（公共配置）」，一次保存对所有已选端点生效；切换到具体端点时仅覆写差异字段并保留端点勾选草稿；编辑切换栏仅包含已勾选及含独立覆盖的端点。
- [x] 「支持的协议端点」包含所有类型匹配且供应商已提供的端点，远端数据包含的默认勾选并标「目录默认」，未包含的可手工勾选并标「手动可选」；取消最后一项时提示至少选择一个协议端点。
- [x] 「能力与限制（模型基本信息）」页签内可折叠查看只读「上游协议端点声明」与「目录字段来源与跨源差异」；「生效价格」页签内可折叠查看只读「上游渠道报价」且与用户已保存价格隔离；字段值、条件费率与单位均使用中文标签与千分位格式。
- [x] `@astra-conductor/graph-agent` 的 `test:ui` 通过。

## 阶段 5：OpenRouter 内置供应商、平台公开目录与匹配填充

依赖：阶段 3、4。首批可执行端点为 `openai-chat` 与 `openai-responses`。

设计引用：[OpenRouter 与平台目录](./design.md#36-内置供应商-openrouter-与独立公开目录)、[字段补齐](./design.md#35-字段补齐优先级与冲突保留)、[匹配规则与填充范围](./design.md#45-参考型号右侧从openrouter匹配)。

步骤：

1. OpenRouter 供应商与 `vendor-full` 发现模式：`packages/core/src/providers/openrouter/` 登记内置供应商 `openrouter`（接入点 `openrouter-api-key`、`supportsSubscriptionUsage: false`），策略声明 `vendor-full` 目录发现模式，通过 `GET https://openrouter.ai/api/v1/models?output_modalities=all` 匿名读取（`accept`、`credentials: "omit"`、`redirect: "error"`）。
2. OpenRouter 目录与报价解析：`packages/core/src/providers/openrouter/model-catalog.ts` 与 `pricing.ts` 解析模型能力、模态、参数、端点声明与条件费率；OpenRouter 专属字段（`canonicalSlug`、`topProviderContextLength`、`supportedParameters`）存入 `sourceExtras["openrouter-catalog"]`，条件价卡使用基于 `openrouter` 与模型 ID 的稳定 `rateCardId`。
3. 图标：`packages/shared-ui/src/presentation.ts` 的 `ICON_ASSET_META` 增加 `openrouter` 及对应素材。
4. 匹配命令与结构化跳过反馈：
   - `apps/graph-agent/src/server/models/matching.ts` 与 `apps/graph-agent/src/server/models/service.ts` 处理 `matchOpenRouter` 命令，跳过原因以本地化字段标签与结构化数组返回；
   - `apps/graph-agent/ui/src/components/models/ModelFactsPanel.vue` 在参考型号行右侧提供「从OpenRouter匹配」按钮，支持加载态、防重、多候选选择弹框、结构化跳过提示、迟到响应核对，以及写入当前编辑范围（公共或指定端点）草稿。
5. 测试：
   - `packages/core/test/openrouter-model-discovery.test.ts`：覆盖匿名完整拉取、非文本模型与未适配端点、单价换算与稳定 `rateCardId`、`top_provider.context_length` 归属 `openrouter-catalog` 并保留于 `sourceExtras`、读取失败保留旧快照；
   - `packages/core/test/providers-catalog.test.ts`、`providers-registry.test.ts`：供应商注册校验；
   - `apps/graph-agent/test/models/matching.test.ts`：`vendor-full` 发现模式端到端验证、匹配命令、保存与重置；
   - `apps/graph-agent/ui/test/models-page.test.ts`：匹配填充、结构化跳过提示与迟到响应。

验收：

- [x] OpenRouter 供应商通过启动时的目录校验，包含名称、图标与 API Key 认证；请求地址带 `output_modalities=all` 且不携带账号凭据。
- [x] OpenRouter 刷新通过 `vendor-full` 平台目录独立完成，来源记为 `openrouter-catalog`，专属字段存入 `sourceExtras`，条件价卡使用稳定 `rateCardId`。
- [x] 「从OpenRouter匹配」唯一命中填充当前编辑范围草稿并标为用户覆盖；多候选展示完整 ID 与名称供确认；跳过原因以本地化结构化列表展示；迟到响应不覆盖新草稿。
- [x] 匹配后保存、放弃、重置行为正确，后续目录更新不改写已保存覆盖。
- [x] `@astra-conductor/core` 与 `@astra-conductor/graph-agent` 的 `typecheck` 与 `test` 通过。

## 阶段 6：「预置模型数据」弹框

依赖：无，可与阶段 3、4、5 并行。

设计引用：[「预置模型数据」弹框](./design.md#5-预置模型数据弹框)。

步骤：

1. 入口：`apps/graph-agent/ui/src/pages/ModelsPage.vue` 顶部按钮区在「管理供应商」右侧提供「预置模型数据」入口，移除底部的 `CollapsiblePanel` 预置数据面板。
2. 弹框：用共享 UI 的 `FormDialog` 承载原有内容——当前修订、可回滚修订、导入本地包、检查并启用更新、回滚、失败提示与禁用原因。
3. 行为：打开只展示状态；草稿与弹框开关互相独立；改变活动包的动作复用现有的保存、放弃、继续编辑处理；执行中防重复提交；关闭后到达的结果先核对上下文。
4. 可访问性：内部滚动、焦点约束、Escape 关闭、关闭后焦点回到入口按钮，操作状态与错误可被读屏读取。
5. 测试：`apps/graph-agent/ui/test/models-page.test.ts` 增加弹框用例。

验收：

- [x] 模型配置页顶部按钮顺序为「管理供应商」「预置模型数据」，底部面板移除。
- [x] 弹框内当前修订、可回滚修订、导入本地包、检查并启用更新、回滚及失败提示齐全；未配置更新源、没有可回滚修订或操作执行中时显示相应的禁用原因。
- [x] 只打开弹框：不发起网络更新检查，不启用数据包。
- [x] 有未保存草稿时打开、关闭弹框：草稿保留。
- [x] 执行改变活动包的动作：出现保存、放弃、继续编辑处理；成功后快照与关联模型视图更新，失败时活动包保持不变。
- [x] 操作执行中重复点击：只提交一次。弹框关闭后到达的结果：只写入未变化的上下文。
- [x] 键盘可完成打开、操作与 Escape 关闭，关闭后焦点回到入口按钮。

## 阶段 7：联调、文档同步与交付检查

依赖：阶段 4、5、6。

步骤：

1. Web 与 Electron 两个入口按各阶段的验收清单走查。
2. 同步事实性文档：
   - `docs/graph-agent/design/business-database.md`：更新 `model_catalogs`（账号级单份聚合表）、`model_configs`（模型级统一行与 `shared`/`endpointOverrides`）及 `model_state.protocol` 说明。
   - `docs/common/core/provider/protocol-design.md`：同步目录发现模式与推理协议族解耦的职责边界。
   - `docs/graph-agent/design/frontend-contract.md`：更新分页列表/按需详情 DTO、账号级目录刷新与统一配置保存命令。
   - `docs/graph-agent/ui/model-configuration/interaction.md`：更新端点多选、公共/端点级编辑范围、只读证据页签归位与预置数据弹框。
   - `docs/common/core/provider/model-structure.md` 与 `docs/common/core/provider/new-api-template.md`：同步四种发现模式、NewAPI 过滤语义与端点声明。
3. 运行 `pnpm format:check`、`pnpm typecheck`、`pnpm test`、`pnpm build`；涉及 Electron 或打包的变更再运行 `pnpm package:polyquota` 与 `pnpm package:graph-agent`。

验收：

- [x] Web 与 Electron 入口使用同一契约、校验、数据升级和界面行为。
- [x] 上述事实性文档与最终实现一致。
- [x] `pnpm format:check`、`pnpm typecheck`、`pnpm test`、`pnpm build` 通过；涉及 Electron 或打包时，对应产品的打包检查通过。
