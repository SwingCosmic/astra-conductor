# 协议特性与模型目录扩展设计

**状态：第一批已实施，第二批待接入。** 起点为已完成[原生代理重构](../../../../graph-agent/native-proxy-refactor/implementation-plan.md)的当前代码基线：四个聊天 POST 与五个目录协议已落在 `packages/core/src/protocols/`，`ProtocolRegistry` 已提供按特性类型筛选的能力（`list`、`find`、`resolve`、`supportedEndpoints`），请求读取与聊天传输已收拢到 `packages/core/src/native-proxy/`。本专项解决两类扩展需求：一是落地中转站站点级 Key 权限过滤并清除 GraphAgent 目录侧的硬编码分支；二是为非聊天模型协议建立特性接口并解耦传输底座。任务顺序与验收见同目录[实施方案](./implementation-plan.md)。

[起点与待解决问题](#1-起点与待解决问题) · [目录接口与供应商发现模型](#2-目录接口与供应商发现模型) · [中转站权限过滤与合并规则](#3-中转站权限过滤与合并规则) · [消除产品侧目录分支](#4-消除产品侧目录分支) · [非聊天协议特性与传输解耦](#5-非聊天协议特性与传输解耦) · [推演样例](#6-推演样例)

## 1. 起点与待解决问题

原生代理重构完成后，聊天代理链路与 `packages/core/src/providers/` 内的目录解析分支已清除，但仍保留以下四项结构性遗留：

| 位置 | 当前现状 | 本专项处理方式 |
| --- | --- | --- |
| OpenRouter 等中转站的模型权限过滤 | OpenRouter 仅走 `vendor-full` 读取匿名公开目录，未用当前账号的 API Key 过滤可用模型；未来新增中转站缺少统一接入模型 | 统一“公共目录打底 + API Key 目录过滤权限”的中转站发现模型，支持站点级 Key 目录与协议级并集两种过滤路径 |
| `apps/graph-agent/src/server/models/catalog.ts`、`aggregation.ts`、`services.ts` | 直接调用 `createCatalogReader(openRouterCatalog)` / `createCatalogReader(newApiCatalog)`，按 `mode === "vendor-full"`、`"openrouter-catalog"`、`"site-catalog"` 分支决定刷新路径、预期来源与聚合成员过滤 | 目录元数据与策略驱动刷新与聚合，保留既有合并优先级，消除产品侧具名来源分支 |
| `packages/core/src/protocols/types.ts` 的 `CatalogProtocol` | `CatalogProtocolId` 静态写死为 `ProtocolFamily \| "new-api" \| "openrouter"`，仅区分“族绑定分页”与“匿名单页”两类 | 显式区分目录认证与作用域维度，支持站点级 Key 过滤目录、非三族认证目录与分页公开目录 |
| `packages/core/src/native-proxy/` 与 `RequestPlan` | `readNativeChat`、`prepareNativeChat`、`transferNative` 与 `RequestPlan` 绑定 JSON 聊天与思考参数，无法直接承接 `multipart`、二进制音频流和异步任务轮询 | 拆分通用传输底座与操作特性层，按 `ProtocolFeatureMap` 接入非聊天协议并支持按操作类型筛选实现 |

## 2. 目录接口与供应商发现模型

### 2.1 目录接口分类

目录协议按**认证方式**与**协议作用域**拆分为三类接口形态，仍统一登记在 `ProtocolRegistry` 的 `catalog` 特性下：

| 接口类型 | 标识维度 | 认证 | 分页 | 典型代表与用途 |
| --- | --- | --- | --- | --- |
| **绑定 API Key 的协议级目录** | 属于某个 `ProtocolFamily` | 账号凭据（走 `modelAuthorization`） | 支持游标分页 | OpenAI / Anthropic / Gemini `/models`。返回该 API Key 在对应协议族下可用的模型条目 |
| **供应商站点级公共目录** | 站点/平台标识（无族） | 匿名（无凭据） | 单页或可选分页 | New API `/api/pricing`、OpenRouter `/api/v1/models`。提供全站模型元数据、端点声明与报价基础 |
| **站点级 API Key 权限目录** | 站点/平台标识（无族） | 账号凭据 | 单页或可选分页 | OpenRouter 账号可用模型接口（不区分协议）及未来提供全站 Key 权限列表的中转站。仅用于确认当前 Key 的可用模型集合与权限过滤 |

```ts
type CatalogAuthMode = "anonymous" | "account-key";
type CatalogScope = "protocol-family" | "provider-site";

interface CatalogProtocolMeta {
  readonly auth: CatalogAuthMode;
  readonly scope: CatalogScope;
  /** 写入聚合目录的来源标识。 */
  readonly source: ModelCatalogSourceKind;
  /** 是否决定账号成员资格；纯公共元数据目录不单独构成成员来源。 */
  readonly authoritativeMembership: boolean;
  /** 仅 protocol-family 目录声明所属族。 */
  readonly family?: ProtocolFamily;
}
```

### 2.2 两类供应商的目录发现路径

```mermaid
flowchart TD
  Start["刷新账号目录"] --> Kind{"供应商类型"}
  Kind -->|模型发布者| Pub["枚举已绑定且支持目录的协议族<br/>跳过无目录接口的协议"]
  Pub --> PubFetch["并发拉取各协议级 API Key 目录"]
  PubFetch --> PubUnion["按模型 ID 取并集并合并"]

  Kind -->|中转站| RelayPub["读取供应商站点级公共目录<br/>作为元数据与报价基础"]
  Kind -->|中转站| RelayMode{"中转站提供的 Key 目录形态"}
  RelayMode -->|站点提供不区分协议的 Key 目录<br/>如 OpenRouter| SiteKey["拉取站点级 API Key 目录<br/>获取全部可用模型集合"]
  RelayMode -->|站点只提供协议级 API Key 目录<br/>如 New API| ProtoKeys["并发拉取所有支持目录的协议级 Key 目录<br/>跳过不支持的协议，取并集"]
  RelayPub --> Filter["以 Key 目录集合过滤公共目录<br/>合并字段与端点声明"]
  SiteKey --> Filter
  ProtoKeys --> Filter
```

1. **模型发布者（官方供应商，如 OpenAI、Anthropic、Google、DeepSeek、Moonshot 等）**：
   - 只查询绑定 API Key 的协议级目录，使用账号当前已绑定且支持目录接口的所有协议取并集。
   - 供应商对某协议不提供目录接口时（例如 DeepSeek 官方不支持 Anthropic `/models`，或 `grok-video`、`cohere`、`jev` 等无目录协议），路由或策略标记该协议跳过目录拉取，不影响其他协议的刷新，也不产生报错。
2. **中转站（New API 站点、OpenRouter 及未来新增中转站）**：
   - 以**供应商站点级公共目录**作为数据基础（补充模态、上下文窗口、端点声明、分组报价/价卡等），额外使用 **API Key 目录**进行权限过滤，确保目录结果只包含当前 API Key 实际可访问的模型。
   - 用于权限过滤的 API Key 目录不区分协议，目标是获取该账号全部可用模型，分两种路径：
     - **站点级专用 Key 目录**（如 OpenRouter）：调用该网站提供的不区分协议的 Key 目录接口，取得当前 Key 可用模型集合并过滤公共目录；
     - **协议级 Key 目录并集**（如 New API）：并发拉取账号所有支持目录接口的协议级 Key 目录（不支持的协议直接跳过），取并集作为该账号全部可用模型集合，再与站点公共目录合并过滤。

## 3. 中转站权限过滤与合并规则

### 3.1 策略声明驱动，替代硬编码发现模式分支

在 `ProviderOfferingModelPolicy` 上以结构化声明描述目录策略，替代当前分散在 `discoveryMode`、`publicCatalogProvider` 与 GraphAgent 里的特判：

```ts
interface CatalogDiscoverySpec {
  readonly kind: "publisher" | "relay" | "manual-only";
  /** 中转站的站点级公共目录协议标识（如 "new-api"、"openrouter"）。 */
  readonly publicCatalog?: CatalogProtocolId;
  /** 中转站不区分协议的站点级 Key 目录协议标识；缺省时回退到协议级 Key 目录并集。 */
  readonly siteKeyCatalog?: CatalogProtocolId;
  /** 明确跳过目录拉取的协议族（如 DeepSeek 官方跳过 "anthropic"）。 */
  readonly skipCatalogFamilies?: readonly ProtocolFamily[];
}
```

### 3.2 权限过滤与降级语义

| 场景 | 行为 |
| --- | --- |
| 站点公共目录成功 + Key 目录成功 | 以 Key 目录的模型 ID 集合为准过滤公共目录；Key 目录中存在但公共目录缺失的型号保留为仅 Key 来源条目；公共目录存在但 Key 目录未返回的型号不进入账号可用列表 |
| 站点公共目录失败 + Key 目录成功 | 公共目录读取器按 `allowStale` 返回上次完整快照并置 `stale`（或无快照时跳过补充）；Key 目录仍决定最终模型集合，候选标记 `metadataUnavailable`，刷新结果记为 `incomplete` |
| Key 目录失败 | 权限集合无法确认，本次刷新不以公共目录覆盖已保存的账号可用模型集合，保留上次成功快照并报告对应来源错误 |
| 某协议族被 `skipCatalogFamilies` 或 `familyCatalog === "none"` 跳过 | 跳过该协议的目录请求，不记为来源错误；其余已配置协议照常并发拉取并取并集 |

**第一批接口选择。** 按 [OpenRouter OpenAPI 的 `listModelsUser`](https://openrouter.ai/openapi.json) 使用 Bearer 请求 `GET /api/v1/models/user?output_modalities=all`，省略分页参数读取完整集合。该接口按用户偏好、隐私与访问规则过滤，用于账号目录成员判定。实际调用仍由上游逐次授权。401 和 403 记为认证错误，429 记为可重试的限流错误，均保留同一绑定的上次成功快照。

### 3.3 目录合并优先级

聚合目录的字段合并优先级保持既有实现不变（见 `apps/graph-agent/src/server/models/aggregation.ts`）：

| 优先级 | 目录来源 |
| --- | --- |
| `0`（最高） | `site-catalog`、`openrouter-catalog`（供应商站点级公共目录） |
| `1` | `gemini` |
| `2` | `anthropic` |
| `3` | `openai` |
| `4`（默认） | 后续新增的其他协议族来源 |

同优先级冲突时按来源标识字典序稳定决胜，差异继续记录在 `fieldDiffs` 中。

## 4. 消除产品侧目录分支

1. **读取器池替代具名实例。** GraphAgent 的 `ModelCatalog` 与 `services.ts` 不再直接调用 `createCatalogReader(openRouterCatalog)` 与 `createCatalogReader(newApiCatalog)`，改为按 `CatalogProtocolId` 维护 `Map<CatalogProtocolId, CatalogReader>`，由注册表 `resolve("catalog", id)` 按需创建并缓存读取器。手动匹配（OpenRouter）和站点广场（New API）与目录刷新从同一读取器池取得实例。
2. **统一发现入口替代 `if (mode === "vendor-full")` 分支。** Core 提供 `discoverAccountCatalog(http, account, routes, policy, readers, withCredential, signal)`，内部按 `CatalogDiscoverySpec` 编排发布者并集、中转站公共目录 + 站点级 Key 过滤或协议级 Key 并集，返回标准化的 `SourceRefreshBatch[]` 与 `sourceErrors`。GraphAgent 的 `models/catalog.ts` 不再判断 `mode === "vendor-full"` 或写死 `"openrouter-catalog"`。
3. **聚合元数据替代具名字符串判断。** `models/aggregation.ts` 通过目录协议元数据 `authoritativeMembership`（而不是 `src === "site-catalog" || src === "openrouter-catalog"`）判断来源是否决定账号成员资格；`models/catalog.ts` 的 `expectedCatalogSources` 由 Core 的 `resolveExpectedCatalogSources(account, routes, policy)` 计算，产品不维护第二套来源推断逻辑。

## 5. 非聊天协议特性与传输解耦

### 5.1 按请求/响应形态划分特性接口

基于 `ProtocolRegistry` 现有的 `ProtocolFeatureMap`，后续非聊天协议按交互形态归入三类特性接口，不强塞进 `ChatProtocol`：

| 特性键（`ProtocolFeatureKind`） | 覆盖操作（`ProviderOperation`） | 输入输出形态 | 典型端点 |
| --- | --- | --- | --- |
| `chat`（已有） | `chat` | JSON 请求 → JSON / SSE 响应 | `openai-chat`、`openai-responses`、`anthropic-messages`、`gemini-generate-content` |
| `json-sync` | `embeddings`、`rerank`、`decision` | JSON 请求 → JSON 响应 | `openai-embeddings`、`cohere-rerank`、`jev-decision` |
| `media` | `image-generation`、`audio-speech`、`audio-transcription` | JSON 或 `multipart/form-data` → JSON 或二进制流 | `openai-images-generations`、`openai-images-edits`、`openai-audio-speech`、`openai-audio-transcriptions`、`gemini-tts` |
| `async-task` | `video-generation`、`batch` | 提交任务 → 任务 ID → 状态轮询与结果获取 | `grok-video-generations`、`openai-batch` |

所有特性均登记到 `ProtocolRegistry` 的 `ProtocolFeatureMap` 中。调用方通过以下统一查询面按接口协议类型快速筛选已支持的实现，无需新增 `findXxx` / `resolveXxx` 方法：

- `protocolRegistry.list(kind)`：列出某类特性下全部已登记实现；
- `protocolRegistry.find(kind, key)` / `resolve(kind, key)`：按特性类型与协议标识精确解析；
- `protocolRegistry.supportedEndpoints({ operation, family, feature })`：按公共操作类型、协议族或特性类型筛选所有当前已实现的 `EndpointProtocol`。

### 5.2 传输底座解耦

将 `packages/core/src/native-proxy/` 拆分为**通用传输底座**与**操作适配层**：

```mermaid
flowchart LR
  subgraph 通用传输底座["Core native-proxy 通用底座"]
    Auth["路由复核与 modelAuthorization"]
    Retry["首次 401 受控恢复判定"]
    Guard["SecretGuard 防回显与字节上限"]
    Err["上游错误有界读取与族错误投影"]
  end
  Chat["聊天适配<br/>JSON 读取 / 思考还原 / SSE 背压"] --> 通用传输底座
  Sync["JSON 同步适配<br/>embeddings / rerank / decision"] --> 通用传输底座
  Media["媒体适配<br/>multipart 读取 / 二进制流转发"] --> 通用传输底座
  Async["异步任务适配<br/>提交 / 轮询 / 结果读取"] --> 通用传输底座
```

- `RequestPlan` 将聊天专属的思考字段（`thinkingActive`、`suppressEffortField`、`suppressSummaryRequest`）收敛为可选的 `chat?: ChatPlanExtension`，使非聊天操作复用同一型号映射、约束校验与授权管线。
- 通用传输底座只关心 `NativeDispatch`（方法、目标、查询、非秘密头、请求体类型与受控主体）和允许的响应媒体类型集合（JSON / SSE / 声明的二进制 MIME），不再假设所有端点都是 JSON POST 或只返回 JSON/SSE。

## 6. 推演样例

| 场景 | 预期结果 |
| --- | --- |
| DeepSeek 官方账号同时绑定 OpenAI 族与 Anthropic 族，策略声明 `skipCatalogFamilies: ["anthropic"]` | 刷新只请求 OpenAI `/models`，直接跳过 Anthropic `/models`，不报 Anthropic 目录错误，聚合目录正常就绪 |
| OpenRouter 账号刷新目录，其 API Key 仅被授予 12 个模型权限 | 同时读取 OpenRouter 公共目录与 OpenRouter 站点级 Key 目录；聚合目录只保留该 Key 有权的 12 个模型，并附带公共目录的模态、参数与价卡信息 |
| New API 中转站账号同时绑定 OpenAI 与 Gemini 族，站点公共目录返回 200 个模型，两个族的 Key 目录并集返回 40 个模型 | 聚合目录保留 40 个模型，命中公共目录的条目按既有优先级（`site-catalog` 优先）合并事实与端点声明；公共目录读取失败时保留 40 个模型并标记 `metadataUnavailable` |
| 查询当前已支持的向量嵌入协议：`protocolRegistry.supportedEndpoints({ operation: "embeddings" })` | 直接返回 `["openai-embeddings"]`，不扫描未实现的契约枚举，调用方无需按协议名分支 |
| 新增一个中转站（如某兼容站点，提供公开目录与协议级 Key 目录） | 仅需登记该站点的 `CatalogProtocol` 与策略中的 `CatalogDiscoverySpec`，GraphAgent 的 `models/catalog.ts` 与 `aggregation.ts` 零改动 |
