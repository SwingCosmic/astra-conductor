# GraphAgent 原生代理重构实施方案

**状态：已完成。** 目录已退出透明代理，改为 `protocols/` 下的目录协议特性；四个聊天 POST 的请求读取、内部计划、授权恢复与传输已全部集中到 Core。重构前的调用链、最终架构和验收依据见[专项设计](./design.md)，本文记录任务顺序、交付物、验收清单与实施记录。

[架构边界](../../architecture.md#21-产品-service-与共享传输) · [现行代理设计](../design/native-proxy.md) · [现行协议设计](../../common/core/provider/protocol-design.md) · [现行请求管道](../../common/core/provider/request-pipeline.md)

以上长期设计已同步为最终规则。

## 1. 改动范围

重构前接入 Gemini GenerateContent 需要同步改动路由解析、对话服务、转发、草稿编码和约束校验，相同的协议事实存在多套判断。本次沿“准备 → 读取 → 绑定 → 发送 → 读流结束”调用链将协议规则、目录解析与聊天传输集中到 Core。

| 位置 | 改动内容 | 重构后原位置保留什么 |
| --- | --- | --- |
| [native-proxy/routes.ts](../../../apps/graph-agent/src/server/native-proxy/routes.ts) | 按注册表挂载四个 POST 与全部已登记族的兜底，动态段归一后检查挂载冲突；请求读取迁入 Core `readNativeChat`，错误交给 `formatNativeError` | Hono 挂载、方法与路径选路、本地头提取、调用服务与返回响应 |
| [chat/service.ts](../../../apps/graph-agent/src/server/chat/service.ts) | 删除目录分支与请求拼装，改为保存 `PreparedNativePlan`，消费时调用 `prepareNativeChat`、`transferNative` 与 `nativeAuthRecovery` | 产品提示词、准备 ID、绑定与调用生命周期 |
| [models/service.ts](../../../apps/graph-agent/src/server/models/service.ts) | 删除 `readFamilyDirectory` 与第二个 `compilePlan` 闭包，参数校验移到准备阶段 | 选型、事实、目录提示、参数合法性、授权和实时绑定读取 |
| `apps/graph-agent/src/server/native-proxy/transfer.ts` 与 `apps/graph-agent/src/server/native-proxy/body.ts` | 将目标查询、上游错误读取、单次传输、限额、超时、防回显、背压和清理整体迁入 Core `native-proxy/`，移除目录分支与 `CatalogStreamObserver` | 已删除两个产品文件和旧导出 |
| `providers/new-api/model-catalog.ts`、`providers/openrouter/{model-catalog,pricing}.ts` | 将五个目录来源的请求形状与响应格式迁入 `protocols/`，匹配逻辑迁入 `model-catalog/openrouter-match.ts`，删除供应商目录下的目录文件 | 模板策略、内置供应商的描述符与策略 |
| [chat.ts](../../../packages/contract/src/graph-agent/chat.ts) 与 [UI 服务切片](../../../apps/graph-agent/ui/src/services/model-management.ts) | 删除 `NativeModelsRequest`、`nativeModelsOperation` 与 `nativeModels` | 聊天准备与原生聊天的契约和客户端 |
| [model-chat.ts](../../../packages/core/src/providers/model-chat.ts)、[model-policy.ts](../../../packages/core/src/providers/model-policy.ts)、[model-request-rule.ts](../../../packages/core/src/providers/model-request-rule.ts) | 标准编码、思考字段、原生关闭能力和消费校验抽到端点并经注册表调用；`prepareModelChat` 将一次编译投影为公开预览与内部计划 | 编译顺序、通用约束、预览和兼容单轮发送 API |
| [model-routes.ts](../../../packages/core/src/providers/model-routes.ts) 与 [model-discovery.ts](../../../packages/core/src/providers/model-discovery.ts) | 复用族版本规则，目录页解析、游标与条目转换交给目录协议，匿名目录读取与缓存合并为 `createCatalogReader` | 授权绑定校验、绑定目录的分页读取、匿名目录读取器及候选加工 |
| [Core HTTP 适配](../../../packages/core/src/http/index.ts)与[凭据协调器](../../../packages/core/src/refresh-coordinator.ts) | `formatNativeError` 组合安全错误投影与族格式；`withModelCredential` 增加可选 `retryOn` 判定，避免本地认证错误触发刷新 | 公共错误映射、凭据轮换、并发串行化及现有调用方的默认行为 |

**兼容范围。** 保留聊天产品路径、DTO、UI 原生消息组装和展示、两种宿主传输、凭据存储与数据库版本。兼容单轮接口的响应解码和计量继续独立执行。目录 GET 的路径与 DTO 随本次重构移除，是产品路径与 DTO 的唯一例外。目录协议特性只负责目录的请求与解析格式，管理目录聚合仍留在产品，跨协议转换与 Agent Loop 不纳入本专项。

## 2. 阶段一 · 固定入口行为与组合边界

先在各模块的 `test/` 下建立协议样本。复用 GraphAgent 的 `chat/mode.test.ts`、`chat/proxy.test.ts`、`chat/effort.test.ts` 和 `native-proxy/`，把产品路由用例与可独立搬迁的协议样本分开。随后按[模块边界](./design.md#3-目标边界与组合)和[入口契约](./design.md#4-入口和协议接口)建立 Core 类型、静态索引与组合检查。

**交付物。** `packages/core/src/protocols/types.ts` 与 `registry.ts`，`packages/core/test/protocols/` 下的组合检查用例与协议样本 `samples.ts`，并入 `packages/core/test/boundary.test.ts` 的依赖方向断言，以及 GraphAgent 的 `test/native-proxy/entry.test.ts` 和记录式 `HttpPort` 替身 `test/helpers/recording-http.ts`。

- [x] Contract 的路径构造器与真实 Hono 挂载逐项匹配，四个聊天 POST 均命中预期入口。未知族、未知动作、未开放方法和同族非聊天端点零出站。缺少或伪造长度时仍按实际字节限流，超限和非法 UTF-8 返回对应族错误。
- [x] 在测试组合根注入重复实现、缺失族、描述符不匹配、缺失端点和路径冲突，均在对外服务前失败。两个 OpenAI 端点取到同一份族实现。
- [x] `protocols/` 不导入 Hono、产品契约和供应商实现，`native-proxy/` 不导入 Hono 与产品仓储，Core 源码不引用 `contract/graph-agent`，客户端不依赖 Core。
- [x] 用模拟 `HttpPort` 记录目标 URL、方法、非秘密头、请求字节和尝试次数。区分入口失败、消费 ID 后失败、发布前失败和流中失败。Core 用例不依赖 Electron、真实密钥或网络。

**实施记录。**

- 未挂载的路径返回 404 和族错误壳；已挂载路径上的未知动作（如 Gemini 的 `:countTokens`）属于“动作不合法”，返回 400，与设计的 ID 消耗表一致。
- 路径冲突由 `assertDistinctNativeRoutes` 检查，在 `createNativeProxyRoutes` 挂载前调用。组合检查用替身覆盖重复、缺失与不匹配。
- 依赖方向：`protocols/` 对 `providers/` 只能有类型引用，否则会与“经注册表调用端点”形成运行时循环；`native-proxy/` 可以复用 `providers/` 的基础函数。
- 记录式 `HttpPort` 在 Core 测试中保留于 `packages/core/test/helpers/recording-http.ts`。

## 3. 阶段二 · 抽取端点和协议族

依赖阶段一。先抽出端点与族共用的字段读写、路径和有界 JSON 读取函数，再按 Chat、Responses、Messages、GenerateContent 逐个接入端点表，同步将生成与原生校验转到同一实现。族模块可并行迁移版本、目录单页和错误投影。让现有函数暂时委托给新实现，随后删除对应的旧判断，同一规则只保留一处。

**交付物。** `protocols/openai/{family,chat,responses}.ts`、`anthropic/{family,messages}.ts`、`gemini/{family,generate-content}.ts`，共用函数 `protocols/shared.ts`；`model-chat.ts`、`model-policy.ts`、`model-request-rule.ts` 改为经注册表调用端点，`model-routes.ts` 复用族版本规则；`packages/core/src/native-proxy/errors.ts` 与 `http/index.ts` 的 `formatNativeError`。Core 用例在 `test/protocols/endpoints.test.ts`、`families.test.ts` 和 `test/native-proxy/errors.test.ts`，产品用例在 GraphAgent 的 `test/chat/restore.test.ts`。

- [x] 四端点的模板按[编码与消费规则](./design.md#6-端点编码与消费)回送均通过。未改动请求逐字节一致，模型别名和遗漏强度只改目标字段，嵌套兄弟键、工具、签名和扩展保持原值。
- [x] 关闭提示只随端点声明的 `nativeDisable` 变化：DeepSeek 三条协议关闭思考时不提示，Gemini 维持现有提示。
- [x] Gemini 的两个动作覆盖本地和上游型号、编码路径段、重复或额外查询、错误动作、Body 的 `stream` 与大写档位。仅路径变化时不重编码 Body。
- [x] DeepSeek Responses 关闭思考时接受策略必需的 `"none"`，缺失或改值失败。模板已消费强度时再次传入失败。Codex 非空指令、Grok 必需数组项和 Kimi 认证覆盖各自由策略生效。同址通用连接不继承内置策略。

**实施记录。**

- **还原顺序。** 端点的 `restore` 先核对 Body 型号，再按“模板已消费、策略要求关闭值、启用且未抑制、其余”处理强度。策略要求关闭值时只接受严格相等的值，不代补。
- **父值类型冲突。** 强度路径上的父对象缺失时创建，已有 `null`、数组或标量时拒绝，不再覆盖。
- **校验顺序。** `validateNativeBody` 先检查通用约束，再由端点核对 Body 型号与标准思考字段。代理流程中型号不符已由 `restore` 先行拒绝。
- **产品入口的检查顺序。** Gemini 请求与另外三个端点一致：先读取准备头，再读请求体并解析动作。动作无效且准备头缺失时返回准备头的提示。
- **读取阶段的版本头。** 入口按全部已登记族的 `versionHeader` 识别，`nativeFamilies()` 为此提供族清单。另一族的版本头在解析阶段返回 400 且不消耗 ID。

## 4. 阶段三 · 目录协议特性

依赖阶段二。按[目录协议特性](./design.md#7-目录协议特性)定义目录接口与能力筛选接口（`ProtocolFeatureMap` 与 `list`/`find`/`resolve`/`supportedEndpoints`），`CatalogSnapshot<TRow, TData>` 保留整页级 `data: TData` 且 `CatalogReader.read` 支持 `timeoutMs` 覆盖与 `redirect: "error"`，条目类型校验内聚到 OpenAI 与 Anthropic 各自目录协议内。依次迁移三个族、New API、OpenRouter 的格式代码至 `protocols/`（`matchOpenRouterModels` 迁至 `packages/core/src/model-catalog/openrouter-match.ts`，中文展示标签留在产品侧 `matching.ts`），切换读取方（含站点广场改用 `CatalogReader`），并删除产品的目录 GET 入口。

**交付物。** `protocols/types.ts` 的 `CatalogProtocol`、`ProtocolFeatureMap` 与去掉 `catalog` 的 `NativeFamily`；`protocols/{openai,anthropic,gemini}/catalog.ts`、`protocols/new-api/catalog.ts`、`protocols/openrouter/{catalog,pricing}.ts`；`model-catalog/openrouter-match.ts`；`registry.ts` 的目录索引、能力筛选接口与一致性检查；`providers/model-discovery.ts` 的通用分页读取与带类型 `createCatalogReader`。删除 `providers/new-api/model-catalog.ts`、`providers/openrouter/{model-catalog,pricing}.ts`、`appendCatalogQuery` 与 `nativeDirectoryFamilies`。产品侧删除三个目录 GET、`readFamilyDirectory`、传输的目录分支，以及契约的 `NativeModelsRequest`、`nativeModelsOperation` 和 UI 切片的 `nativeModels`。Core 用例在 `test/protocols/catalog.test.ts` 与 `test/protocols/registry.test.ts`，产品用例为 `test/native-proxy/entry.test.ts`。

- [x] 五个目录协议均由注册表取得：三个族按族查，New API 与 OpenRouter 按标识查；未登记的标识抛出 `capability-unavailable`。`list("chat")`、`list("catalog")` 与 `supportedEndpoints({ operation, family })` 能按协议类型与操作筛选出已登记实现。族描述符声明了 `catalogPath` 却没有目录协议、首页路径与 `catalogPath` 不一致，或匿名目录登记了族时，组合失败。
- [x] 三个族的管理发现对同一组分页响应产出与迁移前相同的公共模型条目，覆盖 Codex 与 Grok Build 的私有页形状、Gemini 的兼容列表、Anthropic 的档位证据和带计价维度的条目。条目类型校验由各族目录协议自行完成，在测试组合根登记一个虚构族及其目录实现，通用分页读取无需改动即可产出条目。
- [x] `providers/` 不再按族名或协议名判断目录页形状、游标键或条目类型字段。`newApiModelPolicy.transformCatalogPage` 不再判断 `route.protocol`，仅检查站点响应级错误字段。
- [x] New API 的站点行、整页 `data`（`endpointPaths`、`endpointDeclaration`）、分组报价和端点声明与迁移前逐字段一致，Key 目录与站点目录的合并结果不变。站点目录读取失败时沿用上次快照并标记不可用；站点广场经 `CatalogReader` 以 `allowStale: false`、`timeoutMs: 10_000` 读取。
- [x] OpenRouter 的 `vendor-full` 发现、失败回退和手动匹配结果不变，手动匹配继续接受 60 秒内的快照。`protocols/openrouter/` 不含中文展示标签或跨厂商命名空间匹配表；`model-catalog/openrouter-match.ts` 的精确、`canonical_slug`、命名空间与别名匹配规则不变。
- [x] 产品不再挂载目录 GET：三个 `/models` 路径返回 404 与族错误壳，零出站、零凭据读取。契约与 UI 客户端不再包含 `nativeModels`。四个聊天 POST、族兜底与未知族兜底的行为不变。
- [x] `protocols/` 对 `providers/` 仍只有类型引用，不发起 HTTP。GraphAgent 只使用 Core 按名称导出的目录协议、读取器与匹配函数，不再引用供应商目录下的模块。
- [x] 长期设计写明目录协议特性的归属、能力筛选接口并移除目录代理的描述，范围包括协议设计、代理设计、请求管道、项目架构、公共契约说明、连接与模型场景、前端契约和目录适配设计。重构完成后关于中转站 Key 过滤、GraphAgent 目录分支清理与非聊天协议扩展的内容已独立建档至[协议特性与模型目录扩展](../../common/core/provider/protocol-catalog-expansion/implementation-plan.md)。

**实施记录。**

- **条件上下文类型。** `CatalogModelReadContext<TData>` 在 `TData` 为 `undefined` 时退化为 `CatalogReadContext`，避免交叉类型坍缩为 `never`，使五份具体目录协议可无 `any` 放入只读数组 `CatalogProtocol[]`。
- **OpenRouter 结构化跳过项。** `protocols/openrouter/{catalog,pricing}.ts` 不再包含中文标签与文案，仅输出 `OpenRouterSkipReason` 枚举及可选 `index`；展示文案集中到产品侧 `apps/graph-agent/src/server/models/matching.ts`。
- **New API 页级分组倍率。** `group_ratio` 通过模块私有 `WeakMap` 关联到本次解析的 `endpointPaths`，对外快照 `data` 仅暴露 `endpointDeclaration` 与 `endpointPaths`。
- **站点广场并发去重。** `apps/graph-agent/src/server/services.ts` 将 `siteReader` 提升至服务创建作用域，每次读取仍传 `{ allowStale: false, timeoutMs: 10_000 }`。
- **共享读取中止处理。** `createCatalogReader` 对共享的 `pending` Promise 挂接空 `catch`，避免单个等待方中止时触发 Node 未捕获拒绝。

## 5. 阶段四 · 复用准备计划并切换宿主

依赖阶段三。按[编译与消费顺序](./design.md#5-编译结果与一次性上下文)抽出编译结果投影，先切换 `prepareChat` 与模型服务，再切换聊天 POST。用 Core 的 `ParsedNativeChat` 和 `NativeDispatch` 替换产品的可选路径型号、流式标志、分散传递的 URL 与请求头。授权后仍通过 `binding.route(envelope)` 和 `modelAuthorization` 复核真实路由。

**交付物。** `packages/core/src/native-proxy/request.ts`，`prepareModelChat` 与 `PreparedNativePlan`，以及 `chat/service.ts`、`models/service.ts` 的新调用链。

- [x] `previewOnly` 不分配 ID。正式准备加一次 POST 的计划链、草稿链各执行一次，POST 和认证重试均不再编译。规则调整后的参数继续接受模型能力校验。返回 DTO 无内部计划、凭据或私有头。
- [x] 错动作、错查询、误传另一族的版本头或非法实体不消耗 ID，下一次合法请求可用。错协议、改型号、篡改强度或本族版本不符在消费后失败。并发复用只有一次成功，过期、停止和上下文切换后旧 ID 无效。
- [x] 本地可解路由在验证不通过时没有凭据读取和出站，可刷新账号的无效输入不触发凭据轮换。历史 v2 在回调中解析路由后仍校验绑定。准备后换绑或撤权无法沿用旧计划，无关目录刷新不影响已选绑定。

**实施记录。**

- **内部规则头投影。** `prepareModelChat` 从 `compiled.draft.headers` 过滤掉 `content-type` 与 `accept`（不区分大小写）得到冻结的 `ruleHeaders`，避免将预览占位认证头写入内部计划。
- **历史 v2 加密路由。** 对于无 `localRoute` 的加密路由，`GraphChatService.proxy` 将 `prepareNativeChat` 传入 `withModelCredential` 的 `beforeRefresh`，确保可刷新账号在无效输入时零轮换、零出站。
- **测试隔离。** `validateNativeBody` 与 `readNativeChat` / `prepareNativeChat` / `transferNative` 均支持可选注入 `ProtocolRegistry`，便于测试替身独立验证公共编排。

## 6. 阶段五 · 收拢传输与清理旧实现

依赖阶段四。将传输与防回显测试迁至 Core，保留 GraphAgent 的路由、授权、门禁和取消集成测试。按[尝试与恢复](./design.md#8-一次调用与两次尝试的边界)和[发布与收尾](./design.md#9-响应发布与资源释放)切换到同一个 Core 传输实现，移除旧文件、临时委托和目录 SSE 观察器。按[输入推演](./design.md#10-同一输入的推演)核对切换结果。同步更新架构、管道和代理长期设计的实施状态及源码链接。

**交付物。** `packages/core/src/native-proxy/{transfer,body}.ts`，`refresh-coordinator.ts` 的 `retryOn` 选项，`internal.ts` 对上述调用面的导出，以及迁入 Core 测试的记录式 `HttpPort` 替身。删除产品侧 `transfer.ts`、`body.ts` 与临时委托。

- [x] 模拟首次 401 后成功，可刷新账号恰好两次发送，字节一致、认证重新生成。本地凭据归属失败、普通 Key、第二次拒绝、非 401、取消、已发布后的错误均无额外请求。
- [x] JSON 全包检查后发布。聊天 SSE 在慢消费、拆分 UTF-8、跨块明文或转义秘密、超限、空闲超时和中途撤权下符合设计。正常、失败与取消竞争时每个 reader 和监听只清理一次，发布后跟踪持续到读流结束。
- [x] GraphAgent 的 `native-proxy/`、`chat/service.ts` 和两类绑定入口无需判断厂商、协议名、原生字段、认证头或错误壳。通过测试端点替身证明公共编排无需新增条件。
- [x] Web 与 Electron 经同一 Hono 入口分别完成整包聊天、流式聊天与中途停止。PolyQuota 的账号、认证和目录能力保持原行为，未新增产品路由。

**实施记录。**

- **受控认证恢复。** `RefreshCoordinator.withModelCredential` 增加可选 `options.retryOn`；原生代理传入基于 `nativeAuthRecovery(error, { published, aborted })` 的判定，仅未发布、未取消的首次上游 `UpstreamStatus(401)` 触发刷新重试。
- **幂等收尾与防回显。** `packages/core/src/native-proxy/body.ts` 移除未使用的 `CatalogStreamObserver`；`transfer.ts` 以 `settled` 与 `cleaned` 守卫保证正常完成、出错、取消与撤权竞争时定时器、监听和 reader 只释放一次。
- **旧实现清理。** 删除产品侧 `apps/graph-agent/src/server/native-proxy/{transfer,body}.ts` 及其旧测试，相关用例迁入 `packages/core/test/native-proxy/{body,request,transfer}.test.ts`。
