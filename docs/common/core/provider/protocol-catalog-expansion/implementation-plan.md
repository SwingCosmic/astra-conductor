# 协议特性与模型目录扩展实施方案

**状态：待实施。** 本专项基于已完成的[原生代理重构](../../../../graph-agent/native-proxy-refactor/implementation-plan.md)代码基线展开，范围与目标设计见同目录[专项设计](./design.md)。每个阶段验收全部通过后再进入下一阶段。

[现行协议设计](../protocol-design.md) · [现行目录适配设计](../model-catalog-adaptation/design.md) · [现行请求管道](../request-pipeline.md)

## 1. 阶段规划与依赖

```mermaid
flowchart LR
  S1["阶段一<br/>中转站 Key 权限过滤与目录模型统一"] --> S2["阶段二<br/>清除 GraphAgent 目录分支"]
  S2 --> S3["阶段三<br/>传输底座解耦与 JSON 同步非聊天协议"]
  S3 --> S4["阶段四<br/>媒体类与异步任务类协议特性"]
```

阶段一与阶段二聚焦模型目录（Core 与 GraphAgent）；阶段三与阶段四聚焦非聊天模型协议扩展。阶段一、二完成后即可独立交付验收，阶段三、四可按产品需要分批推进。

## 2. 阶段一 · 中转站 Key 权限过滤与目录模型统一

先核对 OpenRouter 不区分协议的 API Key 权限目录接口规范，再按[目录接口与供应商发现模型](./design.md#2-目录接口与供应商发现模型)和[中转站权限过滤与合并规则](./design.md#3-中转站权限过滤与合并规则)扩展 `CatalogProtocolMeta` 与 `CatalogDiscoverySpec`。

**交付物。** `packages/core/src/protocols/types.ts` 的 `CatalogProtocolMeta`（`auth`、`scope`、`authoritativeMembership`）；`packages/core/src/protocols/openrouter/key-catalog.ts`（OpenRouter 站点级 Key 过滤目录协议）；`packages/core/src/providers/model-policy.ts` 的 `CatalogDiscoverySpec`；`packages/core/src/providers/model-discovery.ts` 的统一发现编排 `discoverAccountCatalog` 与 `resolveExpectedCatalogSources`；DeepSeek 等官方供应商策略声明 `skipCatalogFamilies`。Core 用例在 `packages/core/test/protocols/catalog.test.ts` 与 `packages/core/test/providers/model-discovery.test.ts`。

- [ ] 模型发布者（如 OpenAI、Anthropic、Google、DeepSeek）仅查询绑定 API Key 的协议级目录并取并集；声明了 `skipCatalogFamilies` 或无目录接口的协议（如 DeepSeek 的 Anthropic 族）直接跳过，不报错也不影响其他协议刷新。
- [ ] 中转站走“站点级公共目录打底 + API Key 目录过滤权限”：OpenRouter 使用站点级 Key 目录过滤公共目录，公共目录中无权访问的模型不进入账号目录；New API 使用所有支持协议的 API Key 目录并集过滤站点公共目录。
- [ ] 站点公共目录读取失败时，按 `allowStale` 回退或跳过补充，Key 目录仍决定可用模型集合并标记 `metadataUnavailable`；Key 目录读取失败时不以公共目录覆盖已保存模型集合。
- [ ] 保持既有目录合并优先级（`site-catalog`/`openrouter-catalog` = 0、`gemini` = 1、`anthropic` = 2、`openai` = 3），回归测试核对合并字段与 `fieldDiffs` 与迁移前一致。

## 3. 阶段二 · 清除 GraphAgent 目录分支

依赖阶段一。按[消除产品侧目录分支](./design.md#4-消除产品侧目录分支)将 GraphAgent 的目录读取、预期来源推导与聚合过滤改为元数据与策略驱动。

**交付物。** `apps/graph-agent/src/server/models/catalog.ts` 的读取器池与 `discoverAccountCatalog` 接入；`apps/graph-agent/src/server/models/aggregation.ts` 改用 `authoritativeMembership` 元数据过滤成员来源；`apps/graph-agent/src/server/models/resolution.ts` 与 `services.ts`（站点广场）统一经读取器池消费。测试在 `apps/graph-agent/test/models/`。

- [ ] `apps/graph-agent/src/server/models/catalog.ts` 不再具名实例化 OpenRouter/New API 读取器，不再按 `mode === "vendor-full"` 或 `"openrouter-catalog"` 硬编码分支。
- [ ] `apps/graph-agent/src/server/models/aggregation.ts` 不再硬编码 `src === "site-catalog" || src === "openrouter-catalog"`，按目录元数据判定成员资格，合并优先级保持原行为。
- [ ] 在测试组合根注入一个新的虚构中转站（含站点公共目录与策略声明），无需修改 GraphAgent 目录管理代码即可完成刷新、权限过滤与聚合。
- [ ] 同步更新[模型目录适配设计](../model-catalog-adaptation/design.md)与[API 协议族与端点实现](../protocol-design.md)中的现行发现规则。

## 4. 阶段三 · 传输底座解耦与 JSON 同步非聊天协议

依赖阶段二。按[非聊天协议特性与传输解耦](./design.md#5-非聊天协议特性与传输解耦)将 `packages/core/src/native-proxy/` 拆分为通用底座与聊天适配，在 `ProtocolFeatureMap` 中新增 `json-sync` 特性并接入首批 JSON 同步非聊天协议。

**交付物。** `packages/core/src/native-proxy/` 的通用出站底座（授权复核、401 恢复、防回显、错误投影）；`RequestPlan` 的聊天扩展字段收敛；`protocols/types.ts` 新增 `JsonSyncProtocol` 与 `ProtocolFeatureMap["json-sync"]`；首批实现 `openai/embeddings.ts`、`cohere/rerank.ts`、`jev/decision.ts`；`registry.ts` 启动校验与 `supportedEndpoints` 筛选覆盖。Core 用例在 `packages/core/test/protocols/` 与 `packages/core/test/native-proxy/`。

- [ ] 现有四个聊天 POST 的请求读取、还原、校验、401 恢复与 SSE 背压测试全部回归通过，无行为变更。
- [ ] `protocolRegistry.list("json-sync")` 与 `protocolRegistry.supportedEndpoints({ operation })` 能按 `embeddings`、`rerank`、`decision` 快速筛选出已支持实现；未登记协议抛出 `capability-unavailable`。
- [ ] 首批 JSON 同步非聊天协议复用通用传输底座的授权复核、401 恢复、防回显与错误投影，新增协议不修改传输底座代码。

## 5. 阶段四 · 媒体类与异步任务类协议特性

依赖阶段三。在 `ProtocolFeatureMap` 中补齐 `media` 与 `async-task` 两类特性接口，扩展通用底座对 `multipart/form-data` 请求、二进制响应流与异步任务轮询的支持。

**交付物。** `protocols/types.ts` 新增 `MediaProtocol` 与 `AsyncTaskProtocol`；传输底座支持声明式请求编码（JSON / multipart）与受控二进制流转发；按产品需要接入 `openai/images.ts`、`openai/audio.ts`、`gemini/tts.ts`、`grok-video/generations.ts`、`openai/batch.ts`；同步更新[API 协议族与端点实现](../protocol-design.md)与[项目架构](../../../../architecture.md)。

- [ ] `multipart/form-data` 请求与二进制音频响应流均受字节上限、空闲超时与凭据作用域生命周期约束，不将凭据泄漏到响应或错误体。
- [ ] 异步任务协议独立封装提交、状态路径、轮询与结果读取，不破坏同步/流式传输路径的简单性。
- [ ] `protocolRegistry.supportedEndpoints({ operation, family, feature })` 覆盖全部已实现操作，调用方按接口协议类型筛选支持的实现无需手写协议名分支。
