# GraphAgent 原生代理重构实施方案

**状态：待实施。** 范围是从准备到读流结束的四个聊天 POST 和三个目录 GET。拆分前的调用链、目标结构和验收依据见[专项设计](./design.md)，本文维护任务顺序、交付物和验收。

[架构边界](../../architecture.md#21-产品-service-与共享传输) · [现行代理设计](../design/native-proxy.md) · [现行协议设计](../../common/core/provider/protocol-design.md) · [现行请求管道](../../common/core/provider/request-pipeline.md)

以上长期设计用于核对现行规则。实施中偏离设计时，在对应阶段记录受影响的内容、原因和决定，采纳的规则同步到长期设计。每个阶段的验收全部通过后再进入下一阶段。

## 1. 改动范围

当前 GenerateContent 一条端点的接入需要同步改动路由解析、对话服务、转发、草稿编码和约束校验。相同的协议事实有多套判断，改动任一处都可能让准备成功的模板在代理阶段被拒绝。拆分范围沿着从准备到读流结束的调用链确定。

| 当前实现 | 调整内容 | 切换后原位置保留什么 |
| --- | --- | --- |
| [native-proxy/routes.ts](../../../apps/graph-agent/src/server/native-proxy/routes.ts) | 删除 `chatFamilies`、`readGeminiAction`、`readChat` 的协议分支与 `fault` 的族分支。用 Core 入口接收整组路径参数、查询与请求流。 | Hono 挂载、方法与路径选路、本地头提取、调用服务与返回响应 |
| [chat/service.ts](../../../apps/graph-agent/src/server/chat/service.ts) | 迁出 `effortFields`、`resolveNativeChatBody`、`chatRelativePath`、版本校验及 `prepareRoute` 的请求拼装。将内部计划随一次性上下文保存。 | 产品提示词、准备 ID、绑定与调用生命周期 |
| [models/service.ts](../../../apps/graph-agent/src/server/models/service.ts) | 用共用族类型替代手写三族联合，删除第二个 `compilePlan` 闭包，将其中的有效参数校验移到准备阶段。目录绑定同时返回可在本地核验的路由。 | 选型、事实、目录提示、参数合法性、授权和实时绑定读取 |
| [native-proxy/transfer.ts](../../../apps/graph-agent/src/server/native-proxy/transfer.ts) 与 [native-proxy/body.ts](../../../apps/graph-agent/src/server/native-proxy/body.ts) | 将目标、错误、目录规则拆到对应的端点和族实现，将单次传输、限额、超时、防回显、背压和清理整体迁入 Core。 | 切换后删除两个产品文件和旧导出 |
| [model-chat.ts](../../../packages/core/src/providers/model-chat.ts)、[model-policy.ts](../../../packages/core/src/providers/model-policy.ts)、[model-request-rule.ts](../../../packages/core/src/providers/model-request-rule.ts) | 抽出标准编码、思考字段、原生关闭能力和消费校验。把既有草稿编译结果分别投影为公开预览和内部计划。 | 编译顺序、通用约束、预览和兼容单轮发送 API |
| [model-routes.ts](../../../packages/core/src/providers/model-routes.ts) 与 [model-discovery.ts](../../../packages/core/src/providers/model-discovery.ts) | 复用族版本规则、目录路径和分页键。保留授权绑定校验、目录查询策略及管理发现自己的单页解析与候选加工。 | 认证链和完整目录刷新流程 |
| [Core HTTP 适配](../../../packages/core/src/http/index.ts)与[凭据协调器](../../../packages/core/src/refresh-coordinator.ts) | 由 HTTP 子入口组合安全错误投影与族格式。为原生调用传入可选的重试判定，避免凭据回调内任意认证错误触发刷新。 | 公共错误映射、凭据轮换、并发串行化及现有调用方的默认行为 |

**兼容范围。** 保留产品路径、DTO、UI 原生消息组装和展示、两种宿主传输、凭据存储与数据库版本。兼容单轮接口的响应解码和计量继续独立执行。不得把管理目录聚合、跨协议转换或 Agent Loop 纳入代理。迁移采用同一输入的离线对照和单入口切换，同一次尝试禁止新旧实现双发。

## 2. 阶段一 · 固定入口行为与组合边界

先在各模块的 `test/` 下建立协议样本。复用 GraphAgent 的 `chat/mode.test.ts`、`chat/proxy.test.ts`、`chat/effort.test.ts` 和 `native-proxy/`，把产品路由用例与可独立搬迁的协议样本分开。随后按[模块边界](./design.md#3-目标边界与组合)和[入口契约](./design.md#4-入口和协议接口)建立 Core 类型、静态索引与组合检查。

**交付物。** `packages/core/src/protocols/types.ts` 与 `registry.ts`，`packages/core/test/protocols/` 下的组合检查用例，以及并入 `packages/core/test/boundary.test.ts` 的依赖方向断言。产品仍使用现有转发路径。

- [ ] Contract 的路径构造器与真实 Hono 挂载逐项匹配，四个 POST、三个 GET 均命中预期入口。未知族、未知动作、未开放方法和同族非聊天端点零出站。缺少或伪造长度时仍按实际字节限流，超限和非法 UTF-8 返回对应族错误。
- [ ] 在测试组合根注入重复实现、缺失族、描述符不匹配、缺失端点和路径冲突，均在对外服务前失败。两个 OpenAI 端点取到同一份族实现。
- [ ] `protocols/` 不导入 Hono、产品契约和供应商实现，`native-proxy/` 不导入 Hono 与产品仓储，Core 源码不引用 `contract/graph-agent`，客户端不依赖 Core。
- [ ] 用模拟 `HttpPort` 记录目标 URL、方法、非秘密头、请求字节和尝试次数。区分入口失败、消费 ID 后失败、发布前失败和流中失败。Core 用例不依赖 Electron、真实密钥或网络。

## 3. 阶段二 · 抽取端点和协议族

依赖阶段一。先抽出端点与族共用的字段读写、路径和有界 JSON 读取函数，再按 Chat、Responses、Messages、GenerateContent 逐个接入端点表，同步将生成与原生校验转到同一实现。族模块可并行迁移版本、目录单页和错误投影。让现有函数暂时委托给新实现，随后删除对应的旧判断，同一规则只保留一处。

**交付物。** `protocols/openai/{family,chat,responses}.ts`、`anthropic/{family,messages}.ts`、`gemini/{family,generate-content}.ts`；`model-chat.ts`、`model-policy.ts`、`model-request-rule.ts` 改为经注册表调用端点。

- [ ] 四端点的模板按[编码与消费规则](./design.md#6-端点编码与消费)回送均通过。未改动请求逐字节一致，模型别名和遗漏强度只改目标字段，嵌套兄弟键、工具、签名和扩展保持原值。
- [ ] 关闭提示只随端点声明的 `nativeDisable` 变化：DeepSeek 三条协议关闭思考时不提示，Gemini 维持现有提示。
- [ ] Gemini 的两个动作覆盖本地和上游型号、编码路径段、重复或额外查询、错误动作、Body 的 `stream` 与大写档位。仅路径变化时不重编码 Body。
- [ ] DeepSeek Responses 关闭思考时接受策略必需的 `"none"`，缺失或改值失败。模板已消费强度时再次传入失败。Codex 非空指令、Grok 必需数组项和 Kimi 认证覆盖各自由策略生效。同址通用连接不继承内置策略。
- [ ] 三族目录覆盖[分页、单页](./design.md#7-目录版本与目标构造)与[错误规则](./design.md#92-发布前错误)。未知、重复、超长或覆盖绑定的分页项均失败。私有目录不能借用原生入口，管理刷新仍能走专有策略。

## 4. 阶段三 · 复用准备计划并切换宿主

依赖阶段二。按[编译与消费顺序](./design.md#5-编译结果与一次性上下文)抽出编译结果投影，先切换 `prepareChat` 与模型服务，再切换聊天 POST 和目录 GET。用 Core 的 `ParsedNativeChat` 和 `NativeDispatch` 替换产品的可选路径型号、流式标志、分散传递的 URL 与请求头。授权后仍通过 `binding.route(envelope)` 和 `modelAuthorization` 复核真实路由。

**交付物。** `packages/core/src/native-proxy/request.ts`，`prepareModelChat` 与 `PreparedNativePlan`，以及 `chat/service.ts`、`models/service.ts` 的新调用链。

- [ ] `previewOnly` 不分配 ID。正式准备加一次 POST 的计划链、草稿链各执行一次，POST 和认证重试均不再编译。规则调整后的参数继续接受模型能力校验。返回 DTO 无内部计划、凭据或私有头。
- [ ] 错动作、错查询、误传另一族的版本头或非法实体不消耗 ID，下一次合法请求可用。错协议、改型号、篡改强度或本族版本不符在消费后失败。并发复用只有一次成功，过期、停止和上下文切换后旧 ID 无效。
- [ ] 本地可解路由在验证不通过时没有凭据读取和出站，可刷新账号的无效输入不触发凭据轮换。历史 v2 在回调中解析路由后仍校验绑定。准备后换绑或撤权无法沿用旧计划，无关目录刷新不影响已选绑定。

## 5. 阶段四 · 收拢传输与清理旧实现

依赖阶段三。将传输与防回显测试迁至 Core，保留 GraphAgent 的路由、授权、门禁和取消集成测试。按[尝试与恢复](./design.md#8-一次调用与两次尝试的边界)和[发布与收尾](./design.md#9-响应发布与资源释放)切换到同一个 Core 传输实现，移除旧文件、临时委托和目录 SSE 观察器。按[输入推演](./design.md#10-同一输入的推演)核对切换结果。同步更新架构、管道和代理长期设计的实施状态及源码链接。

**交付物。** `packages/core/src/native-proxy/{transfer,body,errors}.ts`，`http/index.ts` 的 `formatNativeError`，`refresh-coordinator.ts` 的 `retryOn` 选项，以及 `internal.ts` 对上述调用面的导出。删除产品侧 `transfer.ts`、`body.ts` 与临时委托。

- [ ] 模拟首次 401 后成功，可刷新账号恰好两次发送，字节一致、认证重新生成。本地凭据归属失败、普通 Key、第二次拒绝、非 401、取消、已发布后的错误均无额外请求。
- [ ] JSON 全包检查后发布，目录 SSE 被拒绝。聊天 SSE 在慢消费、拆分 UTF-8、跨块明文或转义秘密、超限、空闲超时和中途撤权下符合设计。正常、失败与取消竞争时每个 reader 和监听只清理一次，发布后跟踪持续到读流结束。
- [ ] GraphAgent 的 `native-proxy/`、`chat/service.ts` 和两类绑定入口无需判断厂商、协议名、原生字段、认证头或错误壳。通过测试端点替身证明公共编排无需新增条件。
- [ ] Web 与 Electron 经同一 Hono 入口分别完成单页目录、整包聊天、流式聊天与中途停止。PolyQuota 的账号、认证和目录能力保持原行为，未新增产品路由。
