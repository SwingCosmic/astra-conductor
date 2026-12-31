# 协议特性与模型目录扩展实施方案

**状态：第一批已完成，第二批待实施。** 本专项基于已完成的[原生代理重构](../native-proxy-refactor/implementation-plan.md)代码基线展开，范围与目标设计见同目录[专项设计](./design.md)。每个阶段验收全部通过后再进入下一阶段。

[现行协议设计](../../common/core/provider/protocol-design.md) · [现行目录适配设计](../model-catalog-adaptation/design.md) · [现行请求管道](../../common/core/provider/request-pipeline.md)

## 1. 批次与依赖

**第一批（本批）完成全部架构调整和现有协议适配。** 以 `packages/core/src/protocols/registry.ts` 的生产注册表为基线，迁移三个协议族、五个目录协议和四个聊天端点。阶段一的 OpenRouter 站点级 Key 目录仍在本批交付，用于落实账号权限过滤。阶段四验收通过后，本批可独立交付。

**第二批接入新增非聊天端点。** 复用第一批交付的特性接口、注册表和传输能力，按产品需要实现并登记具体协议。契约中已有描述但尚无实现的端点不计入已支持范围。

```mermaid
flowchart TB
  subgraph B1["第一批 · 架构调整与现有协议适配"]
    S1["阶段一 · 目录统一与 Key 权限过滤"] --> S2["阶段二 · GraphAgent 目录迁移"]
    S2 --> S3["阶段三 · 注册表与传输解耦、聊天迁移"]
    S3 --> S4["阶段四 · 媒体与异步任务通用能力、整批验收"]
  end
  subgraph B2["第二批 · 新增非聊天端点"]
    S5["阶段五 · JSON 同步协议"] --> S6["阶段六 · 媒体与异步任务协议"]
  end
  S4 --> S5
```

## 2. 第一批 · 架构调整与现有协议适配

### 阶段一 · 中转站 Key 权限过滤与目录模型统一

按[目录接口与供应商发现模型](./design.md#2-目录接口与供应商发现模型)和[中转站权限过滤与合并规则](./design.md#3-中转站权限过滤与合并规则)扩展 `CatalogProtocolMeta` 与 `CatalogDiscoverySpec`。

**交付物。** `packages/core/src/protocols/types.ts` 的 `CatalogProtocolMeta`（`auth`、`scope`、`authoritativeMembership`）；`packages/core/src/protocols/openrouter/key-catalog.ts`（OpenRouter 站点级 Key 过滤目录协议）；`packages/core/src/providers/model-policy.ts` 的 `CatalogDiscoverySpec`；`packages/core/src/providers/model-discovery.ts` 的统一发现编排 `discoverAccountCatalog` 与 `resolveExpectedCatalogSources`；DeepSeek 等官方供应商策略声明 `skipCatalogFamilies`。Core 用例在 `packages/core/test/protocols/catalog.test.ts` 与 `packages/core/test/providers/model-discovery.test.ts`。

- [x] OpenAI、Anthropic、Gemini 三个族目录均按协议族使用账号凭据并保留分页能力。New API、OpenRouter 两个公共目录均按站点匿名读取，只补充元数据。OpenRouter 站点级 Key 目录独立登记并决定账号成员资格。
- [x] 模型发布者（如 OpenAI、Anthropic、Google、DeepSeek）仅查询绑定 API Key 的协议级目录并取并集；声明了 `skipCatalogFamilies` 或无目录接口的协议（如 DeepSeek 的 Anthropic 族）直接跳过，不报错也不影响其他协议刷新。
- [x] 中转站走“站点级公共目录打底 + API Key 目录过滤权限”：OpenRouter 使用站点级 Key 目录过滤公共目录，公共目录中无权访问的模型不进入账号目录；New API 使用所有支持协议的 API Key 目录并集过滤站点公共目录。
- [x] 站点公共目录读取失败时，按 `allowStale` 回退或跳过补充，Key 目录仍决定可用模型集合并标记 `metadataUnavailable`；Key 目录读取失败时不以公共目录覆盖已保存模型集合。
- [x] 保持既有目录合并优先级（`site-catalog`/`openrouter-catalog` = 0、`gemini` = 1、`anthropic` = 2、`openai` = 3），回归测试核对合并字段与 `fieldDiffs` 与迁移前一致。

### 阶段二 · 清除 GraphAgent 目录分支

依赖阶段一。按[消除产品侧目录分支](./design.md#4-消除产品侧目录分支)将 GraphAgent 的目录读取、预期来源推导与聚合过滤改为元数据与策略驱动。

**交付物。** `apps/graph-agent/src/server/models/catalog.ts` 的读取器池与 `discoverAccountCatalog` 接入；`apps/graph-agent/src/server/models/aggregation.ts` 改用 `authoritativeMembership` 元数据过滤成员来源；`apps/graph-agent/src/server/models/resolution.ts` 与 `services.ts`（站点广场）统一经读取器池消费。测试在 `apps/graph-agent/test/models/`。

- [x] `apps/graph-agent/src/server/models/catalog.ts` 不再具名实例化 OpenRouter/New API 读取器，不再按 `mode === "vendor-full"` 或 `"openrouter-catalog"` 硬编码分支。
- [x] `apps/graph-agent/src/server/models/aggregation.ts` 不再硬编码 `src === "site-catalog" || src === "openrouter-catalog"`，按目录元数据判定成员资格，合并优先级保持原行为。
- [x] 在测试组合根注入一个新的虚构中转站（含站点公共目录与策略声明），无需修改 GraphAgent 目录管理代码即可完成刷新、权限过滤与聚合。
- [x] 同步更新[模型目录适配设计](../model-catalog-adaptation/design.md)与[API 协议族与端点实现](../../common/core/provider/protocol-design.md)中的现行发现规则。

### 阶段三 · 统一特性注册、拆分传输底座并迁移聊天协议

依赖阶段二。按[特性接口与统一查询](./design.md#51-按请求响应形态划分特性接口)和[传输底座解耦](./design.md#52-传输底座解耦)完成以下调整。

1. 在 `packages/core/src/protocols/types.ts` 中为 `ProtocolFeatureMap` 增加 `json-sync`、`media`、`async-task`，分别定义 `JsonSyncProtocol`、`MediaProtocol`、`AsyncTaskProtocol`。扩展 `EndpointFilter` 与 `registry.ts` 的启动校验和查询逻辑，按特性校验端点描述与实现。
2. 将 `RequestPlan` 的思考参数收敛到 `chat?: ChatPlanExtension`，同步迁移计划编译与消费方。型号映射、约束校验与授权流程允许省略聊天扩展。
3. 将 `packages/core/src/native-proxy/` 拆为通用传输底座与操作适配层。底座按 `NativeDispatch` 和允许的响应媒体类型执行，统一处理路由与授权复核、首次 401 受控恢复、凭据防回显、字节上限和族错误投影。聊天适配负责 JSON 读取、思考还原与 SSE 背压，JSON 同步适配复用底座收发 JSON。
4. 将 OpenAI、Anthropic、Gemini 三个协议族与全部聊天端点接入新路径。在 `packages/core/test/protocols/` 和 `packages/core/test/native-proxy/` 中覆盖现有实现与测试专用适配器。

- [x] `openai-chat`、`openai-responses`、`anthropic-messages`、`gemini-generate-content` 逐一通过请求读取、还原、校验、授权、401 恢复、错误投影和 JSON / SSE 转发回归，流式背压行为保持不变。
- [x] 注册表拒绝重复键、缺失协议族和与特性不匹配的端点描述。`list`、`find`、`resolve` 按特性隔离聊天与目录实现，未登记项的 `find` 返回 `undefined`，`resolve` 抛出 `capability-unavailable`。
- [x] 测试专用 JSON 同步实现省略 `chat` 后可完成计划编译、校验和传输，复用授权复核、401 恢复、防回显与错误投影，无需改动通用底座。

### 阶段四 · 完成媒体与异步任务通用能力并验收第一批

依赖阶段三。按[传输底座解耦](./design.md#52-传输底座解耦)实现媒体适配的声明式请求编码、受控二进制转发，以及异步任务适配的提交、任务 ID 提取、状态轮询与结果读取流程。具体路径和字段由协议实现提供。本批在 Core 测试中注入媒体和异步任务实现，生产注册表保留现有聊天端点。

- [x] 媒体适配按声明发送 JSON 或 `multipart/form-data`，仅转发允许的二进制 MIME 类型。上传和响应流受字节上限、空闲超时与凭据作用域约束，响应及错误体均无凭据回显。
- [x] 测试任务从提交取得 ID，按声明的状态路径轮询并读取结果。同步请求和 SSE 转发均不进入轮询流程。
- [x] 在测试注册表中分别登记三类非聊天实现，验证 `list`、`find`、`resolve` 与 `supportedEndpoints({ operation, family, feature })` 的组合筛选结果。生产注册表的三类非聊天列表均为空，未过滤的 `supportedEndpoints()` 只返回原有四个聊天端点。
- [x] 逐项复核阶段一至三的目录发现、GraphAgent 聚合与聊天回归，确认全部现有协议已迁移。同步更新[API 协议族与端点实现](../../common/core/provider/protocol-design.md)、[请求管道](../../common/core/provider/request-pipeline.md)与[项目架构](../../architecture.md)，区分已交付的通用能力与待接入端点。

## 3. 第二批 · 新增非聊天端点

### 阶段五 · 接入 JSON 同步协议

依赖第一批验收通过。按[特性接口与操作映射](./design.md#51-按请求响应形态划分特性接口)在 `packages/core/src/protocols/` 实现并登记 `openai/embeddings.ts`、`cohere/rerank.ts`、`jev/decision.ts`，补齐所需协议族实现和协议用例。

- [ ] `protocolRegistry.list("json-sync")` 包含三个实现。按 `embeddings`、`rerank`、`decision` 查询 `supportedEndpoints`，分别返回 `openai-embeddings`、`cohere-rerank`、`jev-decision`。
- [ ] 三个端点分别通过请求编码、响应读取、授权复核、401 恢复、防回显与错误投影测试，直接复用第一批的 JSON 同步适配和通用传输底座。

### 阶段六 · 接入媒体与异步任务协议

依赖阶段五。按[特性接口与操作映射](./design.md#51-按请求响应形态划分特性接口)和产品需要选择端点，逐项实现、登记并验收。

- [ ] 媒体协议在 `openai/images.ts`、`openai/audio.ts`、`gemini/tts.ts` 中接入图像生成与编辑、语音合成及音频转写。按各端点声明验证 JSON 或 multipart 请求及 JSON 或二进制响应。
- [ ] 异步任务协议在 `grok-video/generations.ts`、`openai/batch.ts` 中接入视频生成和批处理。按各协议的任务 ID、状态路径和结果格式验证提交、轮询与结果读取。
- [ ] 每个已接入端点均可按操作、协议族和特性筛选，未接入的端点不出现在结果中。调用方无需按协议名分支。同步更新[API 协议族与端点实现](../../common/core/provider/protocol-design.md)中的已支持范围。
