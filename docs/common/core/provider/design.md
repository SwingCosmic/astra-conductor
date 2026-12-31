# 供应商平台总体设计

| 项目 | 内容 |
| --- | --- |
| 范围 | PolyQuota 与 GraphAgent 共用的供应商、接入点、账号、凭据、协议路由、模型事实与能力边界 |
| 架构依据 | [项目架构](../../../architecture.md)：包边界、依赖方向、Hono 请求路径与交付形态 |

本文定义平台职责、领域模型与共用规则。查具体供应商时，从[内置接入点](./provider-catalog.md#内置接入点)或[自定义模板](./provider-catalog.md#自定义模板)进入。

| 文档 | 覆盖内容 |
| --- | --- |
| [协议实现的源码依据与复用规则](../protocol-source-policy.md) | 所有协议的来源要求、许可核对与代码复用边界 |
| [供应商接入清单与来源依据](./provider-catalog.md) | 供应商与接入点标识、两级图标键、能力、认证方式、实现文件、上游来源与验证范围 |
| [接入与模型目录](./connections-and-models.md) | 普通 API Key、多协议地址、订阅用量资格、模型来源与请求映射场景 |
| [Core 详细设计](./core-design.md) | 声明、注册、认证、连接记录、模型能力、目录缓存与字段合并 |
| [API 协议族与端点实现](./protocol-design.md) | 标准协议登记、编码、动作、目录页、版本、认证与错误格式 |
| [请求策略与执行管道](./request-pipeline.md) | 策略组合、四步编译、规则冲突、原生校验与授权重试 |
| [模型结构与报价](./model-structure.md) · [模型报价](./model-pricing.md) | 预置目录结构、字段继承、订阅权益与条件费率；模型类型与各类型的选项适用见[类型治理设计](../../../projects/model-type-governance/design.md) |
| [GraphAgent 前端契约](../../../graph-agent/design/frontend-contract.md) · [PolyQuota 前端契约](../../../polyquota/frontend-contract.md) | 两产品各自的 Service、DTO 与事件契约 |
| [共用 UI 设计](../../ui/design.md) · [Service 组合设计](../../contract/service-composition.md) | 共用供应商/凭据页面与传输组合 |
| [供应商标识重构与启动升级设计](../../../projects/provider-identity/design.md) · [实施方案](../../../projects/provider-identity/implementation-plan.md) | 供应商/接入点标识归一、双层图标体系、GraphAgent 模型页对齐与启动期旧数据进度升级 |
| [迁移沿革](./migration-history.md) | 参考取舍与 A–H 演进记录 |

阅读请求链路时，先看 Core 如何解析绑定与标准协议如何定义字段，再看请求管道如何组合两者。产品入口负责接入这条管道。下图箭头表示使用方依赖的设计。

```mermaid
flowchart TD
  G["产品入口与上下文"] --> R["请求策略与执行管道"]
  G --> P["API 协议族与端点实现"]
  R --> C["Core 供应商能力与绑定"]
  R --> P
  C --> D["平台领域模型与命名"]
  P --> D
```

## 1. 目标与能力边界

PolyQuota 与 GraphAgent 共用账号管理。PolyQuota 负责订阅用量与提醒，GraphAgent 负责模型配置、协议代理与推理。平台统一注册、能力发现、调用生命周期、错误处理与凭据边界。接入点声明决定认证方式、用量资格和路由范围。

- **内置订阅**提供账号与用量能力。具备模型路由的订阅还可用于模型发现和推理。
- **内置 Key 连接**按所选接入点保存凭据和路由，支持固定地址、可编辑地址或受限预设。用量资格由[账号与接入点共同判定](./core-design.md#6-如何判定订阅用量)。
- **自定义供应商**按实例保存接入点、地址与协议族配置，模型发现和出站行为由绑定的模板决定。

## 2. 标识、枚举与领域关系

动态业务标识/主键以 `Id` 结尾，固定代码枚举使用语义名或 `Type` / `kind`（详见[公共 API 契约](../../contract/common-api.md#21-协议族与明细协议枚举)）：

| 字段 / 枚举 | 类别与语义 |
| --- | --- |
| `providerId` | 渠道提供方组织、公司或模型开发商的标识，界定实现与凭据所有权域 |
| `offeringId` | 供应商声明或用户创建的接入产品、订阅计划或 API 渠道，全局唯一；能力差异全部由接入点声明 |
| `accountId` | 一次实际接入的稳定账号主键 |
| `modelId` | 上游目录返回的精确模型 ID 或手工登记目标 |
| `authMethod` | 接入点声明的认证方式，具体交互与来源由[认证方法描述](./core-design.md#23-认证方法)提供 |
| `protocolFamily` | 原生 API 协议族，声明共同认证机制、附加参数与目录协议 |
| `protocol` | 归属协议族的明细端点协议，决定实际请求路径与数据格式 |
| `iconKey` | 供应商与接入点各自声明的品牌图标键，由 `shared-ui` 映射为资产 |

### 标识命名规则

1. `providerId` 使用小写 kebab-case，优先与随包模型预置的 `vendor` 一致。同一提供方名下的订阅接入点与按量 API 接入点归入同一个 `providerId`。
2. 内置实现位于 `packages/core/src/providers/<providerId>/`，各接入点按需拆分适配器、认证流与策略，由[组合入口](./core-design.md#41-唯一组合根与供应商组合工厂)统一登记。
3. 用户创建的自定义供应商使用 `custom-<uuid>`。存量连接沿用[历史兼容入口](./provider-catalog.md#兼容-api-key)的标识。
4. 旧标识只出现在 `LEGACY_PROVIDER_ID_MAP` / `LEGACY_OFFERING_ID_MAP` 中，由启动升级改写存量数据（见[供应商标识重构设计](../../../projects/provider-identity/design.md#44-映射规则与全量升级明细)）。运行期按标识精确查找，不做相似匹配。

#### 固定枚举与业务标识

- `Id` 用于主键、业务标识和上游条目编号，例如 `accountId`、`sessionId` 和幂等操作号 `operationId`。
- **固定代码枚举、协议分类、能力/操作类型禁止以 `Id` 结尾**：使用语义清晰的无后缀名或 `xxxType` / `kind` / `category`。

| 重构前名称 | 最终名称 | 说明 |
| --- | --- | --- |
| `ProtocolRouteId` / `protocolRouteId` / `protocolRouteIds` / `defaultProtocolRouteId` / `ModelEndpointDescriptor.id` | **`EndpointProtocol`** / **`protocol`**（`endpointProtocols`、`defaultProtocol`） | 与 `protocolFamily`、`protocolVersion` 形成一致三元组 |
| `ProtocolFamilyId` / `protocolFamilyId` / `protocolFamilyIds` / `ProtocolFamilyDescriptor.id` | **`ProtocolFamily`** / **`protocolFamily`**（`protocolFamilies`、`protocolFamilyDescriptors`、`family`） | 6 项固定协议族枚举 |
| 表示 `ProviderOperation` 的 `operationId` | **`operation`**（编辑手工模型变更对象中为 `modelOperation`） | 与创建接口的幂等 `operationId` 彻底区分 |
| `profileId` / `ModelIOProfile.id` | **`ioProfile`** / **`ModelIOProfile.kind`** | 表达固定 IO 组合形态而非主键 |
| `authMethodId` | **`authMethod`** / **`method`** | 与 `Account.authMethod`、`ProviderAuthMethodDescriptor.method` 统一 |
| `capabilityIds` | **`providerCapabilities`** | 5 项固定能力枚举常量 |
| `vendorId` | **`vendor`** | 与同级 `family` / `series` 统一 |
| `planId` / `ProviderPlanDescriptor.id` / `PublicPlanDescriptor.id` | **`planKey`** / **`key`** | 与 `RateCardRef.planKey`、`ModelEntryView.ratePlanKey` 统一 |
| `NativeChatRoute` / `allowedRouteIds` | **`NativeChatProtocol`** / **`allowedProtocols`** | 固定聊天协议子集 |

存量字段迁移见[请求策略与旧库兼容](./migration-history.md#6-请求策略与旧库兼容)。

### 平台账号与地域

同一平台账号可在不同地域为同一产品创建密钥时，按产品定义一个接入点，由连接选择地域。用户可为各地域分别保存连接，每条连接独立绑定密钥、路由和模型目录。地域不增加 `offeringId`，切换地域不授予跨地域使用密钥的权限。

账号体系独立的平台分别设置接入点。同一产品的多个入口只有在确认订阅与推理凭据均可共用时，才可把服务地址作为连接选项。共享用量池本身不足以证明凭据互通。

### 内置供应商与接入点

一个供应商可以提供多个接入点，同一接入点也可以绑定多个协议族。供应商声明的模型目录与推理能力只对具备相应路由的接入点生效。各接入点的实际范围见[供应商接入清单](./provider-catalog.md#内置接入点)。

账号保存 `providerId`、`offeringId` 与认证方式。长期模型选择由 `providerId + accountId + protocol + modelId` 唯一定位。`familyBindingRevision` 标识当前账号的协议族连接与授权，用于目录读取和缓存失效。执行时再结合明细端点配置核验 `bindingRevision`。

## 3. 共享能力与产品所有权

```mermaid
flowchart LR
  R["ProviderRegistry"] --> A["账号与凭据服务"]
  R --> U["用量能力"]
  R --> M["模型目录与推理能力"]
  A --> V["当前产品的活动凭据后端"]
  U --> P["PolyQuota 应用服务"]
  A --> P
  A --> G["GraphAgent 应用服务"]
  M --> G
  P --> PH["PolyQuota Hono"]
  G --> GH["GraphAgent Hono"]
  PH --> PU["PolyQuota 前端"]
  GH --> GU["GraphAgent 前端"]
```

| 所有者 | 职责 |
| --- | --- |
| `contract/common` | 两产品共用的标识、公开事实、管理 API、错误、事件与纯格式校验 |
| `core` | 供应商声明与注册、认证/刷新、账号用途、用量、模型发现、参数合并、请求映射与协议端口 |
| PolyQuota | 订阅用量快照、综合评分、轮询、托盘与通知 |
| GraphAgent | 模型配置与选择、`ModelPolicy`、`ModelLease`、预算归因、回退策略与 Agent 执行循环 |
| `shared-ui` | 共用外壳、供应商接入页与凭据管理页 |
| 产品宿主 | Hono 装配、产品业务库、网络与系统能力适配 |
| 独立 Broker | 不透明凭据存储、授权、修订、记录级更新许可与变更通知 |

GraphAgent 不调用 PolyQuota 服务，也不访问 PolyQuota 数据库；两款产品共用类型、Core 逻辑与公共页面，但业务数据库彼此独立。

## 4. 前后端契约与调用边界

- 每款产品的 Web 与 Electron 前端通过各自产品 Service（`IPolyQuotaService` / `IGraphAgentService`）经共享传输以 fetch/SSE 访问本产品 Hono 应用，不直接导入 Core、Broker SDK 或宿主原生能力。
- 公共管理路由由 Core 的可选 `/http` 子入口提供，产品组合公共与专属 Hono 子应用。
- 模型配置预览仅使用受限样本与纯编译器，不发起外部请求；真实推理与代理调用由受信任的产品后端校验活动凭据后端、路由与修订后发起。

## 5. 注册、状态与安全不变量

- 应用组合根创建唯一 `ProviderRegistry`；声明与全部能力 facet 按 `providerId` 匹配注册，冲突或归属不匹配时立即失败。内置供应商的 `providerId`、源码目录与模型预置 `vendor` 使用同一套标识（§2 标识命名规则）。
- 能力按需声明：只声明实际可执行的能力，API Key 无需伪造刷新，具备用量能力不暗示具备推理能力。
- 未知 provider、offering、路由或 codec 显式报错，不静默回退到其他供应商或账号，不执行用户提交的任意代码。
- 族目录按后端可见范围、供应商、接入点、账号、协议族与绑定修订隔离；失败保留带时点的旧快照，换绑或切后端后丢弃迟到结果。
- 模型字段合并优先级固定为：`用户覆盖 → 账号路由事实 → 精确预置 → 未知`，保留字段来源，`false` 与零价视为明确事实。
- 普通按量 API Key 不参与 PolyQuota 订阅用量轮询与预警；订阅资格由接入点与账号事实统一判定。
- 凭据秘密、内部授权状态与原始上游错误体不进入公开 DTO、前端状态、事件或日志。
- 共享模式下每次业务操作按权威修订读取凭据，刷新须持记录级更新许可，过期 revision/fence 拒绝提交。
- 供应商原生响应/推理状态（如 tool/reasoning 状态）只交回匹配的 codec/route，有损转换显式声明。
- 存量业务库与凭据按两条版本轨道升级：profile 外层 `data-version.json` 的 `businessDataVersion` 控制业务库整库升级，每条凭据自身的 `dataVersion` 控制凭据逐条升级。版本已对齐时启动不打开业务表扫描。

## 6. 范围边界

- 不引入第三方可执行插件，不复制上游网关的完整运行时或代理宿主，不以无类型 JSON map 替代领域模型。
- 模型推理与代理调用不属于 PolyQuota；GraphAgent 的完整多智能体调度与工作台契约由[GraphAgent 功能模块设计总览](../../../graph-agent/design/README.md)定义；凭据共享与进程生命周期遵循[凭据共享设计](../credential-sharing/design.md)。
- 设计与实施方案按[共享文档索引](../../README.md#供应商平台)定位。各专项维护各自的交付范围和验收状态，历史决策见[迁移沿革](./migration-history.md)。

## 7. 启动门控与数据升级

两款产品的桌面与 Web 宿主采用窗口优先启动：出窗前只执行单实例锁、profile 独占锁与可热切换路由注册，随即创建窗口或监听端口；代理配置、安全存储检测、业务库打开、broker 验签、版本探测与数据升级在窗口显示后异步执行，业务路由在运行时就绪后原子切换。

| 启动期对象 | 归属与职责 |
| --- | --- |
| `core/startup` | 升级编排、备份与回滚、启动门控中间件、共享凭据与迁移状态升级器、`data-version.json` 读写 |
| 产品升级适配器 | PolyQuota 与 GraphAgent 各自改写本产品的业务库、设置与私有凭据密文 |
| 共享 broker 凭据 | 由当前产品只升级自己认识且版本落后的记录，其余留给另一产品启动时接力升级 |
| 前端 `StartupGate` | 首屏 Splash、升级进度、阻断与失败态；后端就绪后在 `prepare` 内完成主题与首屏数据加载再挂载主应用 |

需要升级而共享 broker 不可写、或本地数据版本高于当前客户端时，启动进入拒绝态并保持本地数据零改动。映射规则、版本字段、接口与界面规范见[供应商标识重构、图标分层与启动数据升级设计](../../../projects/provider-identity/design.md#4-双轨版本化升级架构与全窗口进度设计)。
