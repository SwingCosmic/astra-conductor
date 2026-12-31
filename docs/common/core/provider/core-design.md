# 供应商平台 Core 功能详细设计

本文说明 Core 如何注册能力、绑定账号与路由、解析目录并约束请求。按供应商查接入方式、协议来源和实现文件，请看[供应商接入清单](./provider-catalog.md)。模型操作与预置见[模型结构](./model-structure.md)，身份归一见[供应商标识设计](../../../projects/provider-identity/design.md)。第 3 节区分现行接口和候选端口。

## 1. 从现有代码扩展

| 代码落点 | 当前实现与后续边界 |
| ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `providers/types.ts`、`catalog.ts`、`registry.ts` | 校验账号、用量 facet 及接入点模型策略；接入点可显式声明订阅用量资格，账号的协议与地址由路由解析器确定。 |
| `providers/<providerId>/descriptor.ts`、`bundle.ts`、`contributions.ts` | 登记各内置供应商与接入点，源码目录与 `providerId` 一一对应。固定路由和账号自定义路由均按可执行能力装配。 |
| `providers/identity-migration.ts`、`startup/` | 规范供应商标识、业务库整库版本与凭据数据级版本、启动门控、备份回滚及 broker 不可写时的拒绝升级（第 12 节）。 |
| `credential-service.ts`、`credential-vault.ts`、`shared-credential-service.ts` | 在同一个活动凭据后端提供新连接记录的读取与编辑，保留已有 adapter 使用的 `load/saveAccount/refresh`。私有密文和共享 payload 的格式分派收在这里                                                                                 |
| `services/contracts.ts`、`ports.ts` | 复用 HTTP 与存储端口。GraphAgent 模型服务使用活动业务存储保存账号目录、字段覆盖和测试选择。[模型服务](../../../../apps/graph-agent/src/server/models/service.ts) |
| `model-catalog/`、`providers/model-*.ts` | `facts.ts` 保存字段与报价的分层合并逻辑（`resolveModelFacts`），`model-discovery.ts` 解析列表，`model-chat.ts` 负责标准编码与发送。版本化预置数据包在 GraphAgent 侧交付（`apps/graph-agent/resources/presets/model/`（manifest 与数据分片分离），按修订导入 SQLite）；自定义映射按阶段三扩展。 |

实现和现状可分别在注册表、后端选择器及端口中核对。[ProviderRegistry](../../../../packages/core/src/providers/registry.ts) · [CredentialService](../../../../packages/core/src/credential-service.ts) · [CoreServices](../../../../packages/core/src/services/contracts.ts) · [StoragePort](../../../../packages/core/src/ports.ts)

### 公共类型与旧调用方

Core 消费 `contract/common` 的公开事实与格式校验，保留自身 facet、凭据、存储行及 HTTP 端口。契约包的三个子入口、类型归属及从 `polyquota-contract` 解耦的迁移步骤统一见[契约包设计](../../contract/design.md#5-从现有契约迁移)，本节只约束 Core 不依赖产品专属契约。

### 页面操作与宿主调用

前端以 `IPolyQuotaService` / `IGraphAgentService` 组合通用管理接口和产品专属接口，共用传输。服务端由 Core 公共应用服务提供供应商与凭据能力，`core/http` 可选子入口将这些能力装配为公共 Hono 子应用，两产品再分别组合本产品的用量或模型子应用。纯业务模块不依赖 Hono，也不重新实现公开 HTTP handler。[Service 与 Hono 组合](../../contract/service-composition.md) · [架构决策](../../../architecture.md#22-公共与专属-hono-子应用)

共用 HTTP 方法、DTO、错误与 SSE 规则见[公共契约](../../contract/common-api.md)，GraphAgent 专属视图与模型命令见[产品契约](../../../graph-agent/design/frontend-contract.md)，PolyQuota 的产品快照和用量操作见[产品契约](../../../polyquota/frontend-contract.md)。Core 能力和执行端口只在服务端使用；预览调用纯编译器，实际推理仅供受信任的产品服务使用，不对页面提供通用代发入口。

## 2. 供应商声明与认证边界

### 2.1 JSON 与版本化扩展

`JsonValue`、`PublicExtension` 和公开扩展的命名空间、版本、未知值保留及秘密限制统一见[公共契约](../../contract/common-api.md#5-json-与版本化扩展)。Core 的 descriptor 与公开投影直接复用该定义，不再维护另一份公共结构。

### 2.2 供应商声明

[声明类型](../../../../packages/core/src/providers/types.ts)分三层。新增能力时先确定它属于哪一层，再由[目录校验器](../../../../packages/core/src/providers/catalog.ts)检查标识、归属、唯一性及字段取值。

| 声明 | 归属与约束 |
| --- | --- |
| `ProviderDescriptor` | 供应商标识、名称、图标、接入点与能力集合。具体账号能执行哪些操作，还取决于接入点声明和当前授权。 |
| `ProviderOfferingDescriptor` | 接入点持有认证方式、连接类型、路由配置、订阅用量资格、排除的用量分组和套餐目录。同一供应商的接入点可独立演进。 |
| `ProviderPlanDescriptor` | 档位键、展示名、匹配规则、倍率及来源。匹配规则和评分权重仅在 Core 使用。 |

账号按持久化的 `offeringId` 查找套餐。Core 归一化上游档位串，先精确匹配，未命中再尝试正则。[公开投影](../../../../packages/core/src/public-api.ts)只向目录提供档位键和名称，用量快照返回 `planKey` 与 `planLabel`。未命中时 `planKey` 为 `null`，名称依次取上游展示名、原始标识，均缺失时保留空值。UI 不推断档位或倍率。

### 2.3 认证方法

每种认证方式声明 `method` 和 `interaction`。同一接入点内方法唯一。[认证协调器](../../../../packages/core/src/auth/coordinator.ts)在启动时核对目录和认证流的 `supportedMethods`。声明 `connectionKind` 的接入点经连接服务保存，跳过认证流对账并拒绝从登录入口发起授权。

- 本地导入的 `sourceLabel` 和 `sourcePathHint` 由声明提供。认证流负责解析环境变量、平台差异与实际路径，提示与解析逻辑同源维护。
- `options` 只声明键、控件类型、说明与默认值。契约允许最多 8 个布尔选项，键为 slug。`AuthDialog` 按类型渲染并提交 `StartAuthRequest.options`，协调器核对键是否已声明，供应商的 `startAuth` 校验并解释取值。

### 2.4 内部认证开始结果

[认证流接口](../../../../packages/core/src/auth/types.ts)通过 `start(offeringId, method, options)` 发起认证。同步完成时返回账号，等待用户操作时返回 `pending`，由创建会话的认证流持有 `finish`、`cancel` 及回调状态。浏览器授权可提供授权地址和异步完成通知。设备码流程必须提供验证地址，链接已包含授权信息时省略用户码。

`AuthCoordinator` 按 `sessionId` 找回原会话，完成或取消时始终调用创建该会话的实现。只向前端投影会话标识、交互类型和所需的授权展示字段。私有句柄、上游设备授权标识、PKCE 校验值和令牌留在后端。详见[认证服务设计](../../../projects/auth-service-extraction/design.md)。

认证流通过各自的 provisioner 保存凭据。应用侧负责会话、候选验证与令牌刷新。共享模式下先取得 broker 的记录级更新许可，再读取、更新并提交信封。broker 校验权限、许可、修订与字节格式，原子保存记录和回执。产品绑定通过本地事务恢复，跨库操作按可重试流程处理。

### 2.5 展示元数据的归属边界

- Core 通过公开目录提供接入点名称、描述、网站、认证来源与图标键。UI 用账号的 `offeringId` 恢复入口，未知接入点显示占位或明确报错，禁止按地域、`presentationId` 或目录顺序猜测。
- UI 负责封闭枚举的文案、用量标签、窗口时长与布局。配额优先使用上游 `displayName`，缺失时根据窗口等信息展示，最后回退到原始键。
- [图标解析](../../../../packages/shared-ui/src/presentation.ts)由 UI 持有资产。供应商只查自身 `iconKey`，接入点先查自身再查所属供应商，均未命中时使用名称首字符。

## 3. ProviderRegistry

### 3.1 构造规则

应用组合根一次性提交全部 `ProviderContribution`。账号和用量按供应商注册，目录和推理使用接入点的 `modelPolicies`。`ProviderRegistry` 解析供应商贡献。标准协议索引按端点和族查找协议行为，两者独立。

注册表构造必须完整校验：

1. 每个 facet 的 `providerId` 都等于 `descriptor.provider`；
2. `providerId` 全局唯一；
3. `offeringId` 全局唯一，并且 `offering.provider` 指向当前贡献；
4. 一个 offering 内 `authMethod` 唯一；
5. 每个 `protocol` 在端点注册表中唯一且只属于一个 `protocolFamily`。不同供应商可以实现同一族，offering 只能启用该绑定已声明的明细端点。
6. capability、认证方式与实际 facet 完整相符；
7. route 的 operation、协议与 inference capability 声明相容；
8. 所有公开 URL、扩展和默认值符合 schema；
9. 实现声明的必需依赖已经提供。

任一错误都使整个注册表构造失败。禁止后注册覆盖、跳过坏条目后继续启动，或把请求交给默认实现。

动态模型目录在运行时发现。写入快照前核对产生目录的供应商、offering、可见账号及族绑定。返回的显式端点能力另行校验。模型仅出现在族列表时，成员端点的可执行性仍按该型号、操作与绑定的证据判定。

### 3.2 当前运行形态

首阶段注册表在应用启动后不可变。新增供应商通过源码、构建和发布进入应用，不从用户目录执行代码。

测试可以为每个测试实例构造独立注册表。未来若确需动态实现，再增加带 disposer 的原子替换 API；在明确签名、权限、进程隔离和升级回滚方案前，不开放第三方插件加载。

### 3.3 查找规则

- 新增认证：先由 `offeringId` 找声明，再取得其唯一 `providerId` 和实现；
- 已有账号操作按账号保存的 `providerId` 找对应 facet，再校验 `offeringId` 与账号用途，以决定可执行的认证、用量或协议操作。
- 模型选择先核对账号归属及 offering，再从端点注册表核对明细路由所属协议族。专用单端点族可在输入时按[默认选择规则](../../contract/common-api.md#专用单端点族的默认选择)解析缺省明细。通用 LLM 始终要求具体端点。随后在该账号的族目录或手工来源中解析 `modelId`，执行前检查端点操作能力与当前 `bindingRevision`。
- 缺少实现：账号进入 `provider-unavailable` 状态，保留本地数据，禁止刷新和认证；
- 未知 offering：拒绝新增认证，不按 provider 的第一个 offering 猜测；
- 未知账号 provider：拒绝执行并保留可诊断错误，不迁移到相似标识。旧标识只在启动升级阶段按显式映射表归一（第 12 节），运行期查找一律使用规范标识。

### 3.4 供应商能力接口

现行[注册表](../../../../packages/core/src/providers/registry.ts)使用以下贡献形状。每个提供的能力都要与声明及所属供应商一致。只有支持主动刷新的账号能力才实现刷新函数。

```ts
interface ProviderAccountCapability {
  readonly providerId: ProviderId;
  readonly supportedMethods: readonly AuthMethod[];
  startAuth(
    offeringId: string,
    method: AuthMethod,
    options: AuthStartOptions,
  ): Promise<AuthFlowStart>;
  canUseCurrentCredentials?(account: Account, envelope: CredentialEnvelope): boolean;
  refreshCredentials?(
    account: Account,
    credential: CredentialEnvelope,
    options: { force: boolean },
  ): Promise<CredentialRefreshResult>;
}

interface ProviderUsageCapability {
  readonly providerId: ProviderId;

  fetchUsage(account: Account, credential: CredentialEnvelope): Promise<UsageSnapshot>;

  redeemResetCard?(
    account: Account,
    credential: CredentialEnvelope,
    request: ResetCreditRedemption,
  ): Promise<void>;
}

interface ProviderContribution {
  descriptor: ProviderDescriptor;
  account?: ProviderAccountCapability;
  usage?: ProviderUsageCapability;
  modelPolicies?: readonly ProviderOfferingModelPolicy[];
  dispose?(): void;
}
```

`redeemResetCard` 是用量实现的可选动作。[公开用量](../../contract/common-api.md#6-用量事实与重置额度)通过 `resetCredits` 区分聚合计数、逐卡明细和只读列表。只读列表与独立的 `extraCredits` 余额不支持消耗。聚合模式按类型消耗，多桶时必须指定类型，由服务端选卡。逐卡模式须提交对应卡的标识。应用服务通过 `RefreshCoordinator.redeemResetCredit` 在账号队列中校验选择并准备凭据，经 `ProviderRegistry.requireUsage(provider).redeemResetCard` 分派。兑换不参与认证失败后的自动重试。

### 3.5 接入点与模板策略解析

[贡献清单](../../../../packages/core/src/providers/contributions.ts)统一收集内置声明、接入点策略和自定义模板。`catalog.ts` 由此派生供应商目录、供应商标识与认证方式集合。[注册表](../../../../packages/core/src/providers/registry.ts)在构造时检查策略归属和唯一性，并校验声明与策略的路由配置是否一致。

`ProviderRegistry.resolveModelPolicy(binding)` 对内置连接按 `providerId + offeringId` 精确查找，对自定义实例按业务库中的 `templateKind` 查找。自定义实例未指定模板时使用 `generic`，历史兼容连接也复用通用策略。未知模板或缺少内置绑定时，在出站前返回 `capability-unavailable`。地址相同不会改变策略归属。

策略回调的输入、顺序与覆盖规则见[请求管道](./request-pipeline.md#3-供应商与模型策略)。[公开连接契约](../../../../packages/contract/src/common/dto/connection.ts)只投影可序列化的路由配置。

### 3.6 后续推理端口候选设计

以下接口与时序供未来 Agent Loop 评审。当前注册表没有独立的 `models` 和 `inference` 方法槽，现行原生代理直接消费 HTTP 响应。未来的 `ProviderContext` 只注入受控的 HTTP、时钟、日志和凭据绑定解析端口，实现不得自行打开产品数据库或持有调用结束后的解密材料。

```ts
interface ProviderModelCatalogCapability {
  readonly providerId: ProviderId;

  getModelCatalog(
    context: ProviderContext,
    scope: ModelCatalogScope,
    familyBindingRevision: BindingRevision,
  ): Promise<ModelCatalogSnapshot>;
}

/** 后续 Agent Loop 的服务端端口。当前单轮 Chat 原生透明代理直接消费 HTTP Response。 */
interface ProviderInferenceCapability {
  readonly providerId: ProviderId;

  prepareCall(
    context: ProviderContext,
    request: ProviderInferenceRequest,
  ): Promise<PreparedProviderCall>;
}

interface PreparedProviderCall {
  readonly selection: ProviderRouteSelection;
  readonly bindingRevision: BindingRevision;
  readonly implementationGeneration: string;
  readonly modelCatalogRevision: string;
  execute(signal: AbortSignal): AsyncIterable<ModelStreamEvent>;
}

// 未来 Loop 的进程内候选接口，随工具循环和多轮上下文设计细化。
interface ProviderInferenceRequest {
  selection: ProviderRouteSelection;
  operation: ProviderOperation;
  request: CanonicalModelRequestEnvelope;
}

type ModelStreamEvent =
  | ModelOutputEvent
  | ModelToolCallEvent
  | ModelReasoningEvent
  | ModelUsageEvent
  | ModelErrorEvent
  | ModelCompletedEvent;
```

`prepareCall` 在一次调用开始前固定账号、模型、协议路由、实现代次、`bindingRevision` 与目录 revision。准备对象只持有非秘密调用计划，执行前重新核验活动后端和权威绑定修订；匹配后在本次请求内解析地址与秘密。改绑、撤权或后端切换使旧准备结果过期，在途请求取消并丢弃迟到结果。目录普通刷新不自动更换已选账号或路由。GraphAgent 的 `ModelLease` 可以在此基础上增加预算、过期时间和任务归因。

```mermaid
sequenceDiagram
  participant G as GraphAgent 服务
  participant I as inference facet
  participant E as PreparedProviderCall 与 Executor
  participant H as 宿主 HTTP 端口
  G->>I: prepareCall(selection, request)
  I->>I: 固定账号、路由、实现代次、bindingRevision、目录 revision
  I-->>G: PreparedProviderCall（非秘密调用计划）
  G->>E: execute(signal)
  E->>E: 核验活动后端与绑定，解析本次地址与秘密
  E->>H: 发送已编码的请求
  H-->>E: 返回原生响应字节流
  E-->>G: 通过选定 codec 解码为 ModelStreamEvent 序列
  Note over G,H: 改绑、撤权或切后端使准备结果过期：取消在途请求并丢弃迟到结果
```

## 4. 应用组合与绑定

### 4.1 唯一组合根与供应商组合工厂

Node 和 Electron 宿主提供 HTTP、浏览器、回调服务、存储与凭据端口。每个产品运行实例只构建一次注册表，认证、刷新、模型目录、推理准备、快照和诊断共用这一实例。

```ts
const providerRegistry = new ProviderRegistry(createProviderContributions(services));
```

[组合入口](../../../../packages/core/src/providers/contributions.ts)通过 `ServiceResolver` 调用各供应商的 `bundle.ts` 工厂，装配适配器、凭据保存、认证流与用量动作。仅提供模型连接的实现可以直接登记声明与策略。组合根无需按供应商名称分派。

### 4.2 多接入点的能力隔离

账号与用量实现按供应商复用，模型策略按接入点解析。声明模型能力的供应商必须为每个接入点注册策略。仅支持订阅用量的接入点可注册无路由策略，`resolveModelRoutes` 返回空列表。仅用于推理的 Key 连接通过 `supportsSubscriptionUsage: false` 退出[订阅监控](#6-如何判定订阅用量)。

凭据处理也按 `offeringId` 隔离。

- [凭据复用策略](../../../../packages/core/src/providers/credential-reuse-policy.ts)决定刷新前检查和上游提前量键。没有刷新协议的账号在凭据到期后重新授权。
- [共享凭据服务](../../../../packages/core/src/shared-credential-service.ts)通过 `subscriptionClaims` 限定可共享的订阅字段。同一供应商的其他接入点不会继承这些字段。

### 4.3 连接路由与本地覆盖

`ConnectionDialog` 读取 `OfferingRouteConfig`。`fixed` 使用固定地址，`editable` 允许编辑根地址，`preset-only` 只接受完整预设。`groupByFamily` 控制同族端点共用根地址。后端校验协议范围、同族地址一致性和预设切换时的密钥复用资格，详见[连接规则](./connections-and-models.md)。

[连接服务](../../../../packages/core/src/provider-application-service.ts)将内置账号的路由覆盖保存在本机 `account.routes.<accountId>`，随账号删除清理。提交空路由时使用默认配置。非空路由只有数量、协议、根地址和协议版本均与默认配置相符，且未设置 `chatOutputLimitField` 和 `requestRule` 时，才能省略覆盖。变更绑定时更新修订。共享的 `provider-key+json` v3 记录在 `credential` 中保存 `apiKey`、`bindingRevision` 和内置接入点的 `offeringId`，路由覆盖保留在本机，见[存储边界](#数据放在哪里)。

### 4.4 GraphAgent 绑定

GraphAgent 在自己的产品上下文中使用 Core，不调用 `IPolyQuotaService`。单轮试聊绑定已保存的具体选择。用量与额度可以参与调度，模型、协议、预算与回退由 GraphAgent 决定。Core 校验目录成员、账号授权、协议能力与绑定修订。

完整 Agent 执行的[候选端口](#36-后续推理端口候选设计)由策略层筛选模型，在授权、预算和策略检查通过后调用 `prepareCall`。`ModelLease` 持有固定实现代次的 `PreparedProviderCall`，规范流事件交给上下文与工具循环。

### 4.5 预告但未实现的供应商

产品预告由 UI 独立管理。若宿主需要返回未安装条目，可使用标记 `availability: "unavailable"` 的独立 `ProviderCatalogEntry`。候选条目不得进入可执行注册表或接受认证请求。

### 4.6 DeepSeek 内置 API Key 绑定

#### 4.6.1 身份、连接存储与 UI 边界

[DeepSeek 策略](../../../../packages/core/src/providers/deepseek/index.ts)展示了同一接入点如何适配多种协议。Chat 与 Responses 共用 `https://api.deepseek.com`，Messages 默认使用 `https://api.deepseek.com/anthropic/v1` 和版本 `2023-06-01`。允许使用自建网关，目录不可用时可手工登记模型。连接编辑遵循[通用路由规则](#43-连接路由与本地覆盖)。同址通用账号保留原身份和 v4 迁移固化的 `chatOutputLimitField`。

#### 4.6.2 三条协议的参数映射真值表

设经 Step 1 与 `applyUserRuleDefaults` 后：
- `supportsToggle = (facts.reasoningMode !== "none")`；
- `thinkingActive = (parameters.thinkingEnabled !== false) && supportsToggle`；
- `effectiveEffort = (thinkingActive && !consumedParameters.includes("effort")) ? parameters.effort : null`。

| 协议 (`protocol`) | `outputLimitField` | `thinkingActive = true`（思考开启） | `thinkingActive = false`（思考关闭） | `facts.reasoningMode === "none"`（明确非推理型号） | 响应思考展示（不写入请求体；界面按 `thinkingEnabled` 与 `reasoningOutputMode` 决定） |
| --- | --- | --- | --- | --- | --- |
| `openai-chat` | 固定 `"max_tokens"` | `body.thinking = { type: "enabled" }`；`effectiveEffort != null` 时写 `reasoning_effort` | `body.thinking = { type: "disabled" }`；不写 `reasoning_effort`；约束 `required: { "thinking.type": "disabled" }`、`forbidden: ["reasoning_effort"]` | 不写 `thinking` 与 `reasoning_effort`；约束 `forbidden: ["thinking", "reasoning_effort"]` | JSON 读 `choices[0].message.reasoning_content`，SSE 读 `choices[0].delta.reasoning_content`。启用思考且模式为全文或未知时展示全文；为摘要时只展示摘要。 |
| `openai-responses` | 标准 `"max_output_tokens"` | `suppressSummaryRequest = true`（DeepSeek Responses 不生成 `reasoning.summary`）；`effectiveEffort != null` 时写 `reasoning: { effort }` | `suppressSummaryRequest = true`；`body.reasoning = { effort: "none" }`；约束 `required: { "reasoning.effort": "none" }` | `suppressSummaryRequest = true`；不写 `reasoning`；约束 `forbidden: ["reasoning"]` | SSE 读 `response.reasoning_text.delta` / `.done`，JSON 读 `reasoning` 项的 `reasoning_text` 块。启用思考且模式为全文或未知时展示全文；为摘要时只展示摘要。 |
| `anthropic-messages` | 标准 `"max_tokens"`（缺省 1024） | `suppressSummaryRequest = true`（不写 `thinking.display: "summarized"`）；`body.thinking = { type: "enabled" }`；`effectiveEffort != null` 时写 `output_config: { effort }` | `suppressSummaryRequest = true`；`body.thinking = { type: "disabled" }`；不写 `output_config.effort`；约束 `required: { "thinking.type": "disabled" }`、`forbidden: ["output_config.effort"]` | `suppressSummaryRequest = true`；不写 `thinking` 与 `output_config.effort`；约束 `forbidden: ["thinking"]` | 读 `thinking` 块 / `thinking_delta.thinking`。启用思考且模式为全文或未知时展示全文；为摘要时按摘要展示。 |

**边界规则**

1. `transformModelFacts`：仅在 `operation === "chat"` 时，按 `facts.reasoningMode === "none" ? "none" : "full"` 返回默认 `reasoningOutputMode`（可被目录事实、预置或用户覆盖）。
2. `reasoningMode === "unknown"` 时，默认按 `supportsToggle = true` 编码并在 `plan.warnings` 附带“思考开关能力尚未核实”提示；DeepSeek 三条协议均有原生关闭字段，思考关闭时不产生“上游仍可能自行推理”的通用告警。
3. 模板消费 `effort` 时，`effectiveEffort` 为 `null`，编码器跳过强度字段，`thinking.type` 仍按 `thinkingActive` 决定。
4. 同址隔离：内置 `deepseek` 账号无论指向官方地址还是自建网关均命中 `deepSeekModelPolicy`；使用 `generic` 模板的 `custom-*` 供应商即使填 `https://api.deepseek.com` 也命中 `generic` 策略，不启用 DeepSeek 思考字段规则。

#### 4.6.3 预期出站示例

以下示例使用 `deepseek-flash`，设置 `maxOutputTokens = 512` 和 `effort = "high"`，分别展示思考开启和关闭时的原生请求体。

- **`openai-chat`（思考开启）**：`{"model":"deepseek-flash","messages":[{"role":"user","content":"你好"}],"max_tokens":512,"reasoning_effort":"high","thinking":{"type":"enabled"}}`
- **`openai-chat`（思考关闭）**：`{"model":"deepseek-flash","messages":[{"role":"user","content":"你好"}],"max_tokens":512,"thinking":{"type":"disabled"}}`
- **`openai-responses`（思考关闭）**：`{"model":"deepseek-flash","input":[{"role":"user","content":[{"type":"input_text","text":"你好"}]}],"store":false,"max_output_tokens":512,"reasoning":{"effort":"none"}}`
- **`anthropic-messages`（思考开启）**：`{"model":"deepseek-flash","messages":[{"role":"user","content":"你好"}],"max_tokens":512,"output_config":{"effort":"high"},"thinking":{"type":"enabled"}}`

## 5. 连接、记录与并发写入

### 身份与路由

2A 创建普通 Key 时生成随机 `accountId`，并以该 ID 构造通用接入点的 `stableIdentity`。现有 SQLite 约束为 `UNIQUE(provider, stable_identity)`。用户可在同一地址建立两把 Key，明确编辑已有账号时沿用账号 ID。名称、URL 和密钥指纹均不参与自动合并。存量供应商保留各自已落盘的身份策略。[账号表](../../../../apps/polyquota/src/platform/common/migrations.ts)

拟议的宿主内部类型如下。`ModelCatalogScope`、`ProviderRouteSelection` 和 `ModelSelection` 直接使用[公共模型契约](../../contract/common-api.md#22-来源目录与选择)的定义，公开配置读取另做脱敏投影。

```ts
interface RouteBinding {
  protocol: EndpointProtocol;
  protocolFamily: ProtocolFamily; // 从端点注册表核对归属
  bindingRevision: string;
  familyBinding: { // 以下为当前账号解析的族绑定，仅在宿主使用
    familyBindingRevision: string;
    baseUrl: string;
    auth: { scheme: string; secretRef: string };
    rules: readonly RequestRule[];
  };
  rules: readonly RequestRule[];
}
```

结构以 `providerId + protocolFamily` 声明公共认证机制和非秘密额外参数。offering 提供已启用的族、受控根地址和厂商适用配置，具体账号在当前授权下提供认证材料。族目录和所属明细共享这份有效绑定，按操作应用适用的版本头、查询项等参数。测试选择引用具体账号的模型行、操作及明细协议，执行前核验协议所属族及账号授权。

配置编辑只接受根地址，例如 `https://relay.example/openai/v1`。宿主允许 HTTP(S) 自建地址、端口及子路径，拒绝 URL 内嵌认证、查询串及片段。先规范化目录结尾的斜线，再拼接协议持有的相对路径 `models`、`chat/completions`、`responses` 或 `messages`。需要的查询项以命名字段独立编码。绝对路径、含跳转段的路径、上游给出的任意下一页 URL 都不能覆盖目标。认证请求关闭自动重定向，3xx 返回可诊断的端点错误。

### 读写原子性与版本

2A 的地址和秘密曾在一份凭据记录内提交。2B 将编辑拆回各自的写入边界：修改端点校验本地供应商修订，换 Key 校验私有或 broker 凭据记录修订，改账号展示与绑定校验本地账号。跨业务库与凭据后端的创建、重绑按操作 ID 可重试，任一侧未完成时不开放出站。只读表单回显 `configured` 与可编辑的非秘密字段，秘密输入显式区分沿用、替换与删除。仍被路由引用的秘密不可单独删除。两个编辑器同时打开，先提交者更新修订，后提交者收到冲突并重新读取，不能以旧快照覆盖不相关路由。

| 版本或身份         | 用途                                                                                                                                                          |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 记录修订           | 整条记录的乐观并发条件。私有库用受事务保护的修订列，共享用 broker 记录修订、许可和 fence。后台换密文与旧表单写入也应校验观察到的记录，避免迟到写入            |
| `familyBindingRevision` | 固定获准账号的有效族绑定。族根地址、认证、影响目录或调用的公共参数变更时，失效该范围的目录与所有所属端点。换 Key 时失效该账号引用该 Key 的每个族。 |
| `bindingRevision` | 明细端点的有效修订，包含当前族绑定与该端点自身的配置修订。仅调整某个端点的操作映射时更新该端点；族目录和其他端点可继续使用。删除再建生成新修订。 |
| 当前后端身份和代次 | 持久命名空间区分本地 profile 与共享 vault，运行时在切换活动后端/身份后递增代次并停止旧任务。即使私有、共享使用相同账号 ID，也不能共用旧请求或缓存             |
| `catalogRevision` | 一次完整成功的族目录快照版本。刷新成功后更新目录修订；单纯刷新不会改变族绑定或明细执行修订。 |

2A 在后端选择器中以同一个活动引用提供凭据及连接记录操作。私有实现先验证、加密候选，再在事务内校验修订并一次写入账号、密文和新修订。共享编辑在记录许可内重新读取、核对编辑基线、修改和提交。公开管理列表采用描述投影，只有需要配置的操作在本次调用内读取记录。凭据刷新仍经现有 `refresh` 许可路径。只读目录请求本身不占供应商刷新许可，若需刷新授权，完成许可内刷新后重新读取绑定再发起发现。共享不可达时复用选择器的 unavailable 状态。

在 Core 内以以下操作向调用方提供连接端口。账号创建使用宿主生成的稳定 ID，传输重试沿用同一操作标识。对外返回的编辑结果始终经过脱敏投影。读取回调只交给受信任的宿主适配器，2B 在回调内把本地供应商端点与当前凭据后端获准的授权材料组合，禁止携带到调用结束以后的缓存。

```ts
interface ConnectionRecordStore {
  create(command: CreateConnectionCommand): Promise<ConnectionView>;
  edit(command: EditConnectionCommand): Promise<ConnectionView>;
  withCurrentBinding<T>(
    scope: ModelCatalogScope,
    use: (current: RequestScopedBinding) => Promise<T>,
  ): Promise<T>;
}
```

`EditConnectionCommand` 携带 `accountId`、预期记录修订和显式变更项。PolyQuota 继续使用本产品的 better-sqlite3。GraphAgent 的业务 SQLite 仓储在服务端。Electron 的私有凭据可使用 safeStorage；独立 Node/Web 的认证材料只通过已启用的 broker 保存和读取，账号的展示、启停与接入点绑定进入产品业务库，不建立 Node 私有凭据后端。未接入、锁定或权限不足时返回对应操作不可用。浏览器只经 Hono 提交本次输入并回读脱敏状态。两种正式宿主分别验证其允许后端的并发写入、失败回滚与重启恢复。[项目架构](../../../architecture.md)

### 数据放在哪里

GraphAgent 业务库使用产品 SQLite 短事务承载账号、供应商与模型配置，事务提交、回滚与重开行为已在 Electron 与 Node 宿主联调中验证。GraphAgent 正式 Web 的 broker 接入、业务数据恢复和两个入口的 Hono/SSE 联调已随供应商阶段一交付，见[阶段一交付结果](../../../projects/provider-ui-three-phase/stage-one-implementation.md)；阶段二的连接与模型持久化随 2B 交付。

**2B 的数据归属。** 2A 的兼容连接使用带 `modelRoutes` 的加密记录。2B 自定义 URL 由本地供应商配置提供，创建账号或重绑时选定 offering。[业务表结构与启动流程](../../../graph-agent/design/business-database.md#业务库启动与验收)

| 数据           | 持有者与格式                                                                                                                                                                | 读取与迁移                                                                                                                                                                                        |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 既有订阅账号   | 原私有 v1 `CredentialEnvelope` 及共享 `application/vnd.astraconductor.account-credential+json`                                                                              | 2A 存量用原 decoder 及秘密白名单读取。新记录遵守最小凭据格式，固定端点由注册表声明提供。旧 provider 只收到其已支持的信封                                                                                                             |
| 新兼容连接     | 业务库保存账号展示、启停与唯一 offering 绑定。自定义供应商表持有名称、可选图标、各 offering 的端点与未来传参配置 | 凭据记录仅含 `accountId`、`providerId`、账号标识文本及不透明凭据内容。出站按业务账号与端点解析并核验，PolyQuota 自动忽略不认识的自定义供应商 |
| 描述、事件     | broker 的用途与身份等有限字符串字段，本地保存获准的脱敏事实                                                                                                                 | 支持字符串精确筛选。用途变更后重新列描述。事件只用于失效，不携带或长期镜像秘密                                                                                                                    |
| 目录、本地参数 | 产品自己的目录缓存、手工条目、预置关联、模型覆盖和选择                                                                                                                      | 凭据迁移/切回只处理凭据。路由、未来的非秘密传参及出站映射归自定义供应商，参考预置、参数覆盖和测试选择归本地模型配置                                             |

原共享 decoder 对旧 content type 直接执行 v1 白名单校验。新连接若沿用该 content type，旧 GraphAgent 的混合包预览会尝试解码并失败。新类型由老客户端按未知记录处理。新实现先按 content type 和版本分派，未知记录只可显示获准的描述，已知且损坏的记录返回校验错误。只有能完整解码并编码的记录允许写回。按版本迁移的纯函数依输入产生同样的用途字段，保留未知扩展和陌生 payload。双向导出及库级升级另由凭据专项实施。[现有私有校验](../../../../packages/core/src/credential-vault.ts) · [共享编解码](../../../../packages/core/src/shared-credential-service.ts) · [导入预览](../../../../packages/core/src/credential-migration-service.ts) · [凭据专项](../credential-sharing/implementation-plan.md#双向导出与存储切换)

## 6. 如何判定订阅用量

给每个 offering 显式声明订阅用量用途。Core 提供一个纯函数，输入经校验的账号归属、offering 声明及已知账号级资格，得到 `eligible | ineligible | unknown`。已知的订阅 offering 在本地存在对应 usage 实现时可刷新。账号级事实明确排除时退出监控。通用按量 offering 为 `ineligible`。未知身份或未知记录格式按 `unknown` 处理。缺套餐名、免费档、首次刷新、网络故障和禁用开关都不改写凭据的固有用途，禁用开关仅影响本地操作许可。

导出与共享元数据使用同一个函数生成 `supportsUsage`，前两种分别写字符串 `"true"`、`"false"`，未知省略。已有已知 v1 账号按原 offering 计算。共享用量发现先按 `"true"` 查询，再核对本地 provider/offering/method、用途和使用权限。将这一判断同时接入 PolyQuota 的可见用量快照、批量/定时/单账号刷新、兑换、托盘、评分和告警。记录失去资格时取消未启动任务并移出用量视图。通用凭据列表、导出和切回快照有各自的获准范围。[导出侧现状](../../../../packages/core/src/credential-migration-snapshot.ts) · [当前刷新协调器](../../../../packages/core/src/refresh-coordinator.ts)

## 7. 模型发现、缓存和参数

### 模型目录与发现模式

发现模式由接入点策略、协议族的目录能力和当前绑定共同决定。各供应商采用的模式见[接入清单](./provider-catalog.md#内置接入点)，上游路径与分页格式见[目录协议](./protocol-design.md#51-目录协议)。

| 发现模式 | 如何确定可见模型 |
| --- | --- |
| `vendor-full` | 站点 Key 目录决定成员，匿名站点目录补充同 ID 的信息。 |
| `vendor-filtered` | 已配置协议族的 Key 列表决定成员，匿名站点目录补充同 ID 的信息。 |
| `protocol-native` | 并发读取已配置且具备目录能力的协议族，合并完整列表。 |
| `static` | 读取随包清单，按启用协议过滤。 |
| `manual-only` | 用户手工登记，不请求远端目录。 |

不同目录接口统一映射为协议无关的共用模型清单，各目录源专属的原始字段隔离保存在 `sourceExtras[source]` 中。`ModelCatalogScope`、`ModelRef`、`ModelDescriptor`、`ModelCatalogSnapshot` 和解析后的模型选择使用[公共来源目录与选择](../../contract/common-api.md#22-来源目录与选择)中的同一类型。以下 `ModelCapabilityRequirement` 是 Core 内部的业务过滤条件：

```ts
type ModelCapabilityRequirement =
  | { kind: "operation"; operation: ProviderOperation }
  | { kind: "input-modality"; modality: string }
  | { kind: "output-modality"; modality: string }
  | { kind: "tool-calling"; parallel?: boolean }
  | { kind: "structured-output"; minimum: "json" | "schema" }
  | { kind: "reasoning"; mode?: "effort" | "native-state" }
  | { kind: "extension"; namespace: string; requirement: JsonValue };
```

模型目录把 OmniRoute `RegistryModel` 中已经证明必要的能力提升为共享契约，包括模型级目标协议、上下文限制、工具调用、结构化输出、推理状态、模态和不支持参数，但不在当前阶段复制其全部字段。候选过滤设计使用结构化 `ModelCapabilityRequirement` 过滤候选，不能把能力重新退化成约定俗成的字符串标签。静态声明与远端发现可以合并，必须保留来源和 revision；远端刷新暂时失败时，现有租约不能因为目录瞬时缺失而被悄悄改绑。

`ModelDescriptor` 是一个来源提供的候选事实；`facts` 中省略的字段表示该来源未报告，不能填入推测的默认值。`ModelFacts` 与 `ModelPrice` 是同一套 `contract/common` 基础事实，其完整字段见 [公共有效模型参数与报价](../../contract/common-api.md#23-有效模型参数与报价)。它们包括操作、输入/输出模态、容量、并行工具、结构化输出级别、独立的思考参数、缓存能力、不支持参数及按计价条件区分的金额。Core 合并远端、预置和用户输入后产生有效事实；产品读取投影额外附上每字段来源和修订，不另建一套供应商模型体系。

模型管理按具体账号、供应商、offering 与 `protocolFamily` 发现目录。可见范围和 `familyBindingRevision` 相同的 Chat 与 Responses 共用一次完整刷新。修订变化时丢弃旧结果。模型出现在族目录中只表明该绑定可见，执行前仍需具体明细端点、操作与能力匹配。族目录不说明型号的用途：一个型号只投影到与其操作证据相符的明细端点，判定规则见[型号的类型如何确定](../../../projects/model-type-governance/design.md#型号的类型如何确定)。模型参数包括缓存能力和输入、输出、缓存的价格，预置按同名模型逐字段补充。字段来源、覆盖顺序、刷新与失效规则见[供应商接入与模型目录](./connections-and-models.md)。

### 发现与刷新

管理刷新按后端可见范围、供应商、offering、账号与 `protocolFamily` 解析族绑定并固定 `familyBindingRevision`；目录查询参数、单页解析与候选过滤统一委托给 `ProviderOfferingModelPolicy` 的 `transformCatalogQuery`、`transformCatalogPage` 与 `transformCatalogCandidates` 回调链，写入完整族目录后按明细投影。[发现与分页](../../../../packages/core/src/providers/model-discovery.ts) · [快照仓储](../../../../apps/graph-agent/src/server/models/repository.ts)

管理刷新读取完整列表，按目录协议的游标规则续页，接入点的私有页形状由策略修正。只在管理投影内提取白名单字段，限制页数与条数，拒绝重复游标或内容冲突的重复 ID。未注册目录能力的协议族允许手工登记。页形状、游标键与条目转换由[目录协议](./protocol-design.md#5-目录协议与错误格式)提供，迁移前在 `model-discovery.ts` 内按族分支。

建议先用产品 SQLite 的两类数据实现仓储端口，内存适配器执行同一组 contract tests。

| 存储对象     | 键与内容                                                                                                                                                   |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 协议族目录快照 | 按 profile、后端可见范围、供应商、offering、账号、`protocolFamily` 及 `familyBindingRevision` 隔离。整份候选列表连同目录修订和成功时间原子替换；有同一模型的多个明细端点共用此快照。 |
| 本地模型设置 | 2B 按产品 profile、接入点／经核实的账号、路由、精确模型与操作保存。后端切换保留同一账号配置；授权、目录证据和路由修订单独复核。[GraphAgent 业务表](../../../graph-agent/design/business-database.md) |

默认先展示当前族的有效缓存，到期后台刷新；手动刷新跳过 TTL。相同作用域、后端代次和族绑定修订合并为一个在途刷新，切换同族端点沿用该任务。换 Key、改变族根地址或公共参数、撤权和切后端时取消受影响的旧任务。写缓存前重新核验可见性、后端代次和族修订，迟到结果丢弃。目录仅作为来源证据，过滤端点适用性后才向具体模型操作投影。

| 结果                               | 对目录与选择的影响                                                                                                                 |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| 全部分页成功                       | 一次提交，合法空列表也替换旧远端结果。已移除的选中模型仍能按 ID 显示“当前目录不可用”。新发现与手工条目按精确 ID 合并并保留手工来源 |
| 暂时失败、分页中断、限流或格式错误 | 不发布半个目录，保留相同绑定上次成功快照，记录可重试原因与时点。401/403 显示授权异常，重新授权后重新发现                           |
| 网关缺少列表端点                   | 返回发现不可用。允许保存连接并手工登记该路由的上游 ID/部署名。手工和预置均不能将一次授权失败变成可用证明                           |
| 刷新期间变更配置或退出账号 | 丢弃过时结果。同族所有明细端点共同观察目录刷新状态；另一协议族及其他账号各自独立。 |

### 参数事实与合并规则

存储四种独立输入：远端返回的事实、版本化厂商预置、手工条目和单字段用户覆盖。目录服务按需生成有效视图，为每个已知字段返回取值与来源（`remote/preset/user`）及来源修订。模型可用性单独记录发现/手工来源。预置用“厂商 + 精确标准 ID”索引。唯一同名自动命中，有歧义或带前后缀时要求显式关联。清除覆盖只移除本地值。预置更新后可重新计算目录展示，无需请求上游。

| 字段       | 表达与校验                                                                                                                                                                              |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 限额       | `contextWindow`、`maxInputTokens`、`maxOutputTokens` 分存正整数 token，缺失返回未知。用户选定上下文档位单独记录，不能从模型名推导真实上限                                               |
| 模态和能力 | 输入/输出模态分别保存，视觉、工具调用、结构化输出和 prompt cache 的读/写可分别为支持、不支持或未知。仅对明确报告对应含义的字段填值                                                      |
| 思考       | 模式、可用强度枚举及默认值分开。明确禁用、支持可调强度和上游未说明是三种情况。请求选择的强度在有限集合内校验                                                                            |
| 报价       | 每项记录输入、输出、缓存读或缓存写、十进制金额串、币种、单位及可选时长/上下文档位。同一计价条件才逐字段覆盖。币种、单位或阶梯不同的报价独立展示，不混加。缺价显示未知，金额为零才是免费 |

字段合并次序为 **用户覆盖 → 本账号路由明确给出的值 → 精确预置 → 未知**。已知的 `false` 或零价能覆盖预置。数组视为一个值，例如网关只报告 `low/high` 两档时不会被预置的其他档位扩充。设置页展示命中的来源、预置版本、官方依据与核对时间，便于区分厂商参考价与自定义网关价。

思考模式、强度列表与默认强度分别合并并保留来源；合并后的默认值还须符合有效模式和强度范围。报价按种类、币种、单位、上下文档位与时长条件逐项定位，仅对应金额独立覆盖，不能用一次输入价编辑替换整张价表。远端的未报告或未知不压掉预置的明确值；用户显式设置未知表示遮蔽该字段，清除覆盖才恢复下层事实。共同事实形状见[公共模型契约](../../contract/common-api.md#2-模型基础事实)，产品覆盖命令见 [GraphAgent 契约](../../../graph-agent/design/frontend-contract.md#4-模型配置命令与请求预览)。

### 模型配置改版的数据契约

第一步从当前模型级事实升级到按操作、按绑定解析的结构。实现顺序、OpenAI 双接入点验证和计费交接条件见[供应商数据实施方案](../../../projects/provider-ui-three-phase/implementation-plan.md)（阶段 2B）。下表说明各层保存什么，以及服务如何对齐同一条数据。

| 对象 | 持久化与校验 |
| --- | --- |
| 型号和操作 | JSON 数据包分发，GraphAgent 校验后按修订导入 SQLite；以 `modelKey` 标识型号，保存原厂、家族、系列、变种。每个 `operation` 定义自己的输入输出组合、事实、参数模板和来源。只有同代白名单内的字段可回落到系列值。[型号结构](./model-structure.md#身份能力部署与报价) |
| 部署与目录 | 部署保留具体账号、offering、明细协议与上游型号，参数、价格和操作能力仍按端点区分。目录读取固定 `familyBindingRevision`，执行固定有效 `bindingRevision`，完整目录替换更新 `catalogRevision`。公共默认以 offering 为范围，权限和远端证据归实际账号。 |
| 基础价格 | 首轮可编辑项为 `input`、`output` 两行，含币种和每百万 tokens 的非负十进制金额。只改当前作用域中对应的普通 token 行，显式零、未知和删除覆盖分别编码。其他计量及条件行保留旧键、来源和原值。 |
| 条件价卡 | 第三步为部署、操作和接入产品绑定 `rateCardId + revision`。将现有普通价投影为无条件行，再引入缓存、阶梯、日历和订阅权益。Core 计算收费明细，2B 单轮界面临时持有费用投影，关闭即释放。[报价数据结构](./model-pricing.md#一张价目表的结构) |

## 8. 从模型选择到协议请求

Core 从 `ModelSelection` 解析固定账号、路由、目录或手工条目，检查操作、型号、能力、参数范围和绑定修订。凭据用途、上游是否列出模型及用户启停分别检查。一个路由失败时不自动改选账号。

| 交给请求管道的输入 | 来源 |
| --- | --- |
| 账号、offering、绑定标识、真实路由解析与复核能力 | 第 5 节的连接与版本规则 |
| 有效模型事实、调用参数、目录提示 | 第 7 节的候选投影和参数合并 |
| 接入点或模板策略、族配置和声明式规则 | 第 3 节的绑定查找与第 4 节的供应商贡献 |

绑定层只交付这些输入和受控的凭据访问能力。策略执行顺序、草稿构造和重试时机由请求管道统一定义。

## 9. 安全边界

### 9.1 不进入 renderer 的数据

- access token、refresh token、id token、API Key；
- PKCE verifier、上游 device auth ID、授权码；
- 原始认证文件内容；
- 原始或含秘密的请求头和 Cookie；允许回显经白名单校验的非秘密配置与脱敏预览；
- 原始上游错误体；
- Provider contribution、各能力 facet、PreparedProviderCall、HTTP client 或函数引用；
- 配置页面不返回 GraphAgent 完整提示词、工具参数或模型原始响应；未来工作台的获准业务内容由产品查询契约单独投影。

### 9.2 输入约束

共享迁移向导允许一次性显示系统生成的迁移密钥，并由用户填入接受方后台；这是显式设计的迁移交互，不开放供应商 token 或存储主密钥读取。加密包只在后台解密，UI 取得脱敏预览；迁移密钥不进入普通查询、事件、缓存或日志，具体规则见[凭据共享设计](../credential-sharing/design.md)。

- 所有标识使用长度和字符集受限的 schema；
- `offeringId`、`authMethod` 必须从注册表交叉验证；
- `providerId`、`accountId`、`modelId` 和 `protocol` 必须作为一个 selection 交叉验证；
- `fields` 只允许 descriptor 声明的键，并限制字符串长度；
- 重置额度分体 `itemId` 只回传给所属 provider 的兑换协议并限制长度，不做跨 provider 解释；
- secret 字段只在当前调用中存在，不写日志和公开操作状态；
- 外部 URL 来自供应商声明或实现返回的已校验交互，renderer 不能让主进程打开任意协议；
- 扩展 namespace 和 schemaVersion 必须由注册贡献声明，不能由页面任意注入；
- 模型请求只交给 selection 绑定的 route，不能由请求体中的 `baseUrl`、模型名前缀或兼容格式覆盖账号归属。

### 9.3 未知与缺失实现

未知供应商、未注册实现、版本不支持或能力缺失都必须安全失败。禁止：

- 退回第一个供应商；
- 因 API 形状相似而改用通用实现；
- 根据基础地址选择其他账号的凭据；
- 因 codec 转换失败而静默改用另一个 API 协议；
- 在 UI 隐藏错误后继续调用；
- 让后注册实现静默覆盖现有实现。

## 10. 新供应商接入流程

1. 确定供应商和接入点标识、认证方式、用量资格及协议范围。在[接入清单](./provider-catalog.md#维护规则)登记来源和实现入口，按声明的能力选择下列测试。
2. 账号与用量实现通过注入的 `HttpPort` 访问上游。用离线夹具覆盖认证、刷新、用量解析、缺失字段、限流和错误归一化。
3. 提供模型能力时，声明目录策略、路由与操作。复用或补充协议编解码器，验证参数、流事件、工具调用、推理状态与错误语义。
4. 在[组合入口](../../../../packages/core/src/providers/contributions.ts)登记贡献，验证构造期约束、宿主绑定和公开投影。UI 按声明渲染，仅补充必要的视觉资源。
5. 离线验证通过后，按授权范围核对实际登录、用量、目录或最小推理调用。逐项更新接入清单的验证范围。

## 11. 交付和验证

### 11.1 本轮交付样本

| 交付边界         | 正式入口与验证样本                                                                                                                                                                                                                               |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 注册与契约迁移   | 从两个产品的 Hono 组合根分别构建注册表。检验声明与实现缺一、错归属、重复路由被拒。回归既有账号的认证、刷新与历史用量投影。浏览器契约的构建产物不含 Core、Node 或 Electron 依赖                                                     |
| 连接持久化与资格 | 从 Electron 私有后端及获准的 broker 后端分别新增同 URL 的两把 Key，换 Key、改名和并发编辑后重启，核对稳定 ID、冲突和秘密回读。旧私有 v1、旧共享 v1、新连接、未知 content type 混合测试。普通 Key 用量请求为零，订阅 Key 首次获取或未知套餐仍刷新 |
| 目录与参数       | 受控 HTTP 返回不同账号/路由的列表、多页、重复游标、空列表及拒绝授权。令旧响应晚于改址与私有/共享切换，验证缓存隔离与重启行为。覆盖视觉三态、强度子集、缓存读写差价、零价、清除覆盖、同名歧义和手工部署名                                         |
| 请求准备与执行   | fake HTTP 捕获真实构造的 URL、头和 Body，对照预览的结构与占位符。用前缀、组别名、已消费的强度/上下文、部署头及嵌套对象组合，并覆盖改绑后执行、重定向、取消和错误脱敏。GraphAgent 的独立 Web 与 Electron 共用 Hono 路由验收此流程                 |

交付顺序见[三阶段实施方案](../../../projects/provider-ui-three-phase/implementation-plan.md)。Core 离线用例落在 `packages/core/test/`，两个宿主分别验证实际持久化、传输和脱敏投影。所有协议实现均须按[源码依据与复用规则](../protocol-source-policy.md)注明可靠出处并补充特征测试。OmniRoute 模块的依赖与版本差异需要逐项核对，按[手工抽取基线](../omniroute-manual-extraction-baseline.md)维护。

### 11.2 通用行为测试

#### 通用注册表测试

- descriptor 与任一 facet 的 `providerId` 不一致时拒绝；
- 重复 `providerId`、`offeringId`、认证方式时拒绝；
- 重复 `protocol`、模型引用未知协议或声明能力缺少实现时拒绝；
- 候选集合中任一项无效时没有部分注册；
- 未知 offering、provider、account 明确失败；
- 同一供应商的多个接入点可共用账号与用量实现，各自的模型策略和凭据声明仍按接入点隔离；
- 不同供应商的请求不能跨供应商分派；
- 相同 API 协议的两个 provider route 不会因格式相同而互换账号。

#### Provider contract suite

每个账号/用量实现复用对应的行为测试：

- descriptor 和能力完整；
- 每个认证方式只接受声明的输入；
- pending 认证支持完成、取消、重复完成与退出取消；
- 不提供主动刷新方法的 API Key 账号继续使用现有凭据，不调用伪造的 refresh；
- OAuth 在需要时刷新，认证失败只强制重试一次；
- `fetchUsage` 只返回所属 `accountId` 的规范快照；
- 重置机会只读列表不提供兑换，两种可兑换形态完整：聚合计数按类型分桶且消耗带类型（单桶可省略），分体逐项含 id / 类型 / 过期时间且消耗按 id，消耗后按形态正确对账；
- 错误转换后没有秘密；
- AbortSignal 能终止等待和请求；
- 上游缺字段时保持未知，不编造值。

测试传入脚本化 fake fetch 和 fixture，不监听真实端口，不打开浏览器，不读用户目录。

#### 模型与协议 contract suite

- 模型目录引用的 route、operation 与能力一致；
- Chat Completions、Responses、Anthropic 和 Gemini 的黄金夹具分别保留原生语义；
- 文本、工具调用/结果、reasoning 状态、usage、错误和完成原因映射为稳定事件；
- 不可逆或未知字段产生显式转换结果，不静默丢弃；
- 同一原生状态只能交回原 codec/route；
- `prepareCall` 后注册表或目录更新不改变进行中的调用；
- fake Executor 可以验证请求、流事件顺序、取消和错误映射，全程不访问网络。

#### 公开投影测试

- 快照中的目录、账号和用量属于同一 revision；
- 内部 CredentialEnvelope 不可序列化进 DTO；
- 未知版本扩展可透传且不会破坏共同字段；
- 原生配额名称和窗口信息保留；
- 账号缺失实现时仍可显示和删除，但不能刷新；
- 变更事件只在新状态提交后发送。

#### UI 测试

UI 测试直接注入 `FakePolyQuotaService`：

- 不修改 `window`；
- 不构造不完整的类型断言；
- 可以独立模拟空状态、多个供应商、认证等待、刷新失败和差异扩展；
- 可以断言组件只发送 `offeringId`、`authMethodId`、`accountId` 和声明字段。

#### 产品宿主边界测试

同一套通用 API 用例覆盖两产品的 Web 与 Electron，核对方法、相对路径、DTO、错误和 SSE 订阅释放。Electron 验证沙箱及宿主桥对系统能力的限制。GraphAgent 另从独立 Node/Web 启动，验证无需 Electron 的 broker 凭据读写及重启恢复，未接入 broker 时凭据操作明确不可用。Electron 私有后端单独验证。PolyQuota 的独立 Web 用例验证开发测试入口。

## 12. 供应商标识归一与启动数据升级

[供应商标识重构设计](../../../projects/provider-identity/design.md)维护历史标识对照、各产品升级范围与界面规范。升级器按数据版本应用显式映射，当前注册范围见[接入清单](./provider-catalog.md)。

| 模块 | 职责 |
| --- | --- |
| [identity-migration.ts](../../../../packages/core/src/providers/identity-migration.ts) | `LEGACY_PROVIDER_ID_MAP`、`LEGACY_OFFERING_ID_MAP`、`canonicalizeProviderId` / `canonicalizeOfferingId`、当前业务库版本与凭据数据版本常量、`parseCredentialDataVersion` |
| [data-version-store.ts](../../../../packages/core/src/startup/data-version-store.ts) | 读写 profile 外层 `data-version.json` 的 `businessDataVersion`、`updatedAt` 与 `pendingPrivateCredentialUpgrade`；空 profile 初始化、原子落盘、高版本阻断 |
| [upgrade-runner.ts](../../../../packages/core/src/startup/upgrade-runner.ts) | `StartupUpgradeRunner` 执行产品提交的 `StartupUpgradePlan`：合并两轨计数、升级前备份与清单校验和、节流上报进度、本地事务原子提交、失败时从备份还原 |
| [gate-controller.ts](../../../../packages/core/src/startup/gate-controller.ts) · [recovery-app.ts](../../../../packages/core/src/startup/recovery-app.ts) | 可热切换启动门控：启动状态、重试、退出接口与 `startup-upgrade` 事件；业务路由激活前其余 `/api/v1/*` 返回 503 |
| [shared-credential-upgrader.ts](../../../../packages/core/src/startup/shared-credential-upgrader.ts) | broker 写权限前置检查、按产品识别范围逐条升级共享凭据、运行期接入共享库时的补升与拦截 |
| [migration-state-upgrader.ts](../../../../packages/core/src/startup/migration-state-upgrader.ts) | `migration-state.json` 的探测与改写、旧 `<provider>.routes.<rev>` 设置键识别、文件原子写入 |
| [PolyQuota 升级器](../../../../apps/polyquota/src/server/startup/polyquota-upgrader.ts) · [GraphAgent 升级器](../../../../apps/graph-agent/src/server/startup/graph-agent-upgrader.ts) | `createPolyQuotaUpgradePlan` / `createGraphAgentUpgradePlan` 组织本产品的业务库、设置与私有凭据升级步骤 |

```mermaid
flowchart TD
  S["进程启动：单实例锁与 profile 独占锁"] --> G["注册可热切换路由，初始挂载启动门控"]
  G --> W["创建窗口 / 开始 HTTP 监听"]
  W --> P["后台初始化：代理、安全存储、读 data-version.json、探测凭据版本"]
  P -->|需要升级且 broker 不可写或本地版本过高| B["blocked：本地零改动"]
  P -->|初始化异常| F["failed"]
  P -->|版本已对齐| R["启动业务运行时并切换完整路由"]
  P -->|存在待升级条目| U["preparing → upgrading：备份、业务库整库升级、凭据逐条升级"]
  U -->|执行失败并已回滚| F
  U --> R
  B -->|重试| P
  F -->|重试| P
  R --> V["写回目标版本，推送 completed 或 idle"]
```

升级器只负责探测与改写本产品的数据；备份、进度、原子提交与回滚由 `StartupUpgradeRunner` 统一执行。凭据数据级版本 `dataVersion` 独立于 broker 并发修订号 `revision` 与容器格式版本 `payloadFormatVersion`：当前产品只升级自己认识且版本落后的凭据并打标，其余记录保留原版本，由另一产品启动时接力升级。

凭据读取在升级未完成时保持可用：`CredentialVault.load()` 接受 `canonicalizeProviderId(envelope.provider)` 与账号 `provider` 一致的旧标识密文，并在具备可用 `cipher` 时写回规范标识与当前数据版本。缺少系统密钥的宿主保留旧密文，由 `pendingPrivateCredentialUpgrade` 标记，下次在桌面端启动时补升。
