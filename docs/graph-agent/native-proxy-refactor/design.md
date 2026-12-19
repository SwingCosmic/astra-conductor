# GraphAgent 原生代理重构设计

**状态：待实施。** 设计确定于 2026-12-19，起点是 Gemini GenerateContent 接入后的四个聊天 POST 和三个目录 GET。第 1 节记录拆分前的调用链以及本次保留、修正的行为，第 2 节记录参考取舍，第 3–10 节定义目标结构、接口和可观察行为。任务顺序与验收见同目录[实施方案](./implementation-plan.md)。

本次将**原生协议的读写与校验、供应商策略的组合、单次出站和响应防护**集中到 Core。GraphAgent 服务端保留产品路径选择、上下文与授权生命周期。范围是四个聊天 POST 和三个目录 GET。Web 和 Electron 共用同一 Hono 子应用，PolyQuota 继续使用共用的账号、认证和模型能力。保持已有 DTO、客户端原生消息和响应读取器、存储格式、数据库版本及兼容单轮接口。

[拆分前](#1-拆分前的调用链) · [参考取舍](#2-参考取舍) · [模块边界](#3-目标边界与组合) · [入口](#4-入口和协议接口) · [内部计划](#5-编译结果与一次性上下文) · [端点](#6-端点编码与消费) · [目录](#7-目录版本与目标构造) · [授权与恢复](#8-一次调用与两次尝试的边界) · [响应](#9-响应发布与资源释放) · [样例](#10-同一输入的推演)

## 1. 拆分前的调用链

### 1.1 一次 GenerateContent 请求经过哪些代码

本节的源码位置指当前工作树，产品路径相对 `apps/graph-agent/src/server/`，Core 路径相对 `packages/core/src/`。第 3 节起的目标路径相对仓库根目录。

```mermaid
flowchart TD
  S["选择模型与临时思考参数"] --> G["GraphChatService.prepareChat"]
  G --> M["readChatCall 固定选型、路由与策略"]
  M --> P["previewModelChat<br/>第一次编译计划，生成模板"]
  P --> U["客户端填充原生消息并选择流式动作"]
  U --> R["routes.ts<br/>识别 Gemini 动作，解析 JSON"]
  R --> C["proxy 消费 ID<br/>prepareRoute 再次编译计划"]
  C --> B["chat/service.ts<br/>核对路径型号，读写强度"]
  B --> V["Core validateNativeBody<br/>再次识别协议字段"]
  V --> T["transfer.ts<br/>组装查询、认证与流式请求头"]
  T --> O["body.ts<br/>检查并交付 JSON 或 SSE"]
  D["目录 GET"] --> F["readFamilyDirectory"]
  F --> T
```

| 拆分前位置 | 怎样工作 | 拆分动因 |
| --- | --- | --- |
| `packages/contract/src/common/dto/model-endpoint.ts` 与 `packages/contract/src/graph-agent/chat.ts` | 端点描述符持有族归属、型号位置、相对路径、方法和认证，族描述符持有本地版本路径与目录路径。产品用 `nativeChatPaths` 限定入口，用 `geminiChatPath` 编码型号并切换动作。 | 产品必须明确开放哪些路径。路由表已经能提供端点键，服务端再声明所属族会引入第二套映射。 |
| `create-hono-app.ts`、`native-proxy/routes.ts` | 原生入口先于通用业务中间件挂载。`chatFamilies` 枚举四对映射，`readGeminiAction` 解析动态段和查询，`readChat` 读取实体并按协议判断输入。`fault` 按族名在本地组装错误体。 | 读取账号之前就要按族返回错误，路由只能靠族名拼装错误体。入口需要在启动时取得族实现，才能消除路由里的协议判断。 |
| `models/service.ts` | `readChatCall` 检查选型、修订和可执行能力，读取事实、参数、目录提示和策略，返回 `localRoute`、`route`、`check` 和 `compilePlan`。`readFamilyDirectory` 能查到本地族路由，但只暴露凭据回调内的路由函数。 | 有规则时，变换后参数校验留在第二次编译的闭包内。删除闭包前要迁移校验。目录也需要暴露已核验的本地路由。 |
| `chat/service.ts` | `prepareChat` 通过 `previewModelChat` 返回模板，Map 只保存调用绑定等上下文。`proxy` 取走 ID，`prepareRoute` 再编译计划、取规则头、检查版本、还原型号与强度并生成 URL。 | 预览编译产物丢失。两次计算可能使用不同依据。无本地路由时，校验只能推迟到凭据回调内执行。 |
| `providers/model-chat.ts`、`model-request-rule.ts`、`model-policy.ts` | `encodeProtocolDraft` 按端点写入字段。`validateNativeBody` 再按端点检查关闭语义和模板消费。关闭提示另在 `compileModelRequestPlan` 中按写死的两个字段判断。 | 同一档位的编码、还原、校验跨包分布。新增端点必须同时更改多处条件。 |
| `native-proxy/transfer.ts`、`body.ts` | `NativeChat` 仅对路径协议提供可选 `model` 和 `stream`。`nativeChatStreams` 再决定读哪个来源。`nativeDestination`、`transferNative` 兼管分页、动作查询、单页形状、超时、发布和读流。 | 传输已经拒绝目录 SSE，`CatalogStreamObserver` 在该链路没有可达的目录输入。可保留字节防护，移除目录事件解析。 |
| `providers/model-routes.ts`、`model-discovery.ts`、`refresh-coordinator.ts` | `modelAuthorization` 复核实际路由并组合认证。`modelDirectoryUrl` 能执行族查询和供应商查询链。可刷新账号的 `withCurrentCredential` 捕获回调中的 `authentication` 后尝试恢复。 | 版本、分页键可共享。回调内的本地认证错误和真实上游 401 需要区分。 |

### 1.2 本次保留与修正的行为

| 情形 | 拆分前 | 本次决定 |
| --- | --- | --- |
| 标准请求或仅替换路径型号 | 已能转发原生请求字节，客户端直接读取响应 | 保留。服务端不构造跨协议消息或中间事件。 |
| 同一准备结果被两个请求并发提交 | `consumePrepared` 查到后立即清除定时器和条目 | 保留单次消费语义。入口格式校验先行，消费后失败也不归还。 |
| DeepSeek Responses 关闭思考 | `providers/deepseek/index.ts` 要求并生成 `reasoning.effort = "none"`。产品 `resolveNativeChatBody` 在无预期强度时拒绝任何已有值，准备阶段返回的模板原样提交也会被拒绝 | 接受策略明确要求的关闭值。删除或修改该值仍失败。 |
| 缺失嵌套强度且父值是字符串或数组 | `asRecord` 将非对象视为缺失，写入时覆盖原值 | 父对象缺失时可创建，类型冲突直接拒绝。还原后再次检查字节上限。 |
| 已准备的模板发往代理 | POST 再执行 `compileModelRequestPlan`，并从路由重新取规则头 | 保存一次编译所得的内部计划与非秘密出站信息。消费阶段只还原授权字段并检查约束。 |
| 可刷新账号在凭据回调中失败 | 通用恢复依据是 `AppError.code === "authentication"`，本地凭据归属错误也会触发轮换 | 增加受控判定。只有首次上游 401 且未发布、未取消时可恢复。 |
| 可刷新账号的加密路由 | `proxy` 没有传入 `beforeRefresh`，校验在轮换之后的回调内执行，无效输入也会先轮换一次凭据 | 校验前移到 `beforeRefresh`。无效输入零轮换、零出站。 |
| 目录查询带同名重复键 | `nativeDestination` 逐项追加，重复键全部转发给上游 | 入口保留重复项并拒绝。 |
| 请求带有另一族的版本头 | 只识别 `anthropic-version`，在消费 ID 之后返回 400 | 入口按各族登记的版本头识别，解析阶段返回 400，不消耗 ID。 |

## 2. 参考取舍

| 来源 | 当时的机制 | 引入的部分和边界 |
| --- | --- | --- |
| 本仓库 `packages/core/src/auth/types.ts` 的 `ProviderAuthFlow`、`packages/core/src/providers/google/bundle.ts` 的 `createGoogleProvider` | 工厂把适配器、授权流程、账号刷新和模型策略组装为供应商贡献，调用方通过稳定接口启动授权。 | 沿用接口、独立实现、组合根分工。协议可被多个 offering 复用，按端点和族分别注册。供应商工厂继续贡献策略，不为每个供应商建立一份协议实现。 |
| 本仓库[请求管道的调用级与尝试级契约](../../common/core/provider/request-pipeline.md#7-调用级与尝试级执行契约)，源自 2026-11 的策略拆分专项 | 计划、协议草稿、授权发送分步，纯变换按声明顺序执行，原生路径与生成路径共用约束。 | 保留四步顺序及调用和尝试的区分。把准备结果的寿命延长到一次性 ID 被消费。 |
| `references/omniroute` 的 `open-sse/executors/registry.ts` | `registerExecutor` 检查别名重复，`registerLazyExecutor` 登记加载器，`loadRegisteredExecutor` 复用进行中的加载并缓存实例。 | 本次仅需四个端点与三个族，采用静态导入、重复键拒绝和共享实例。无需异步加载、动态增删或按供应商别名决定协议。 |
| `references/new-api` 的 `relay/responses_request.go` 的 `PrepareResponsesRequest` | 先处理型号与适配器。透传路径从 BodyStorage 取得可重读实体，另一条路径走转换、移除禁用字段、参数覆盖、最终调整和出站检查。 | 沿用原字节与生成草稿的分流。这里的原生路径只允许还原上下文已固定的目标。重试复用最终字节，禁止重放供应商草稿变换。 |

参考仓库的核对版本登记在[参考源码映射](../reference-code-map.md#1-核对版本)。参考仓库仅提供设计依据。直接用供应商执行器承载全部差异，会让通用中转和内置接入点重复实现相同协议；把差异并入一个通用 Hook 总线，又会模糊谁负责改写、谁有权读凭据。本次用端点、族、已绑定策略三个独立选择解决这两类问题。

## 3. 目标边界与组合

```mermaid
flowchart TD
  L["产品契约<br/>本地路径"] --> R["GraphAgent 路由"]
  R -->|解析入口| N["Core native-proxy"]
  R -->|已解析输入| G["GraphAgent 服务<br/>上下文、授权、门禁、跟踪"]
  G -->|绑定与回调| N
  G -->|编译模板| P["Core providers<br/>计划、草稿、路由与认证"]
  N --> P
  P --> E["Core protocols<br/>静态端点与族索引"]
  N --> E
  E --> D["公共契约描述符"]
  P --> S["已选 offering 策略链"]
  N --> H["宿主 HttpPort"]
  R -->|发布前错误| A["Core HTTP 适配"]
  A --> E
```

### 3.1 文件与依赖

| 目标位置 | 拥有的行为 | 禁止引入的依赖 |
| --- | --- | --- |
| `apps/graph-agent/src/server/native-proxy/routes.ts` | 遍历契约路径、读取本地头、提交完整参数集合、区分聊天和目录、处理未知入口和发布前异常 | 厂商、族名判断、原生字段、动作、版本头名和错误体形状 |
| 同级 `chat/service.ts`、`models/service.ts` | 组合提示词、模型能力、修订、一次性 Map、凭据作用域、门禁、监听与取消 | 读取或改写原生 Body、计算目标 URL、拼认证头 |
| `packages/core/src/protocols/types.ts`、`registry.ts` | 无凭据协议接口、静态组合和一致性检查 | Hono、产品契约、数据库、供应商工厂 |
| `protocols/openai/{family,chat,responses}.ts`、`anthropic/{family,messages}.ts`、`gemini/{family,generate-content}.ts` | 明细端点控制标准字段、动作和编码。族实现控制版本、单页目录、分页键与错误格式。 | 反向导入注册表、上层服务或供应商实现 |
| `packages/core/src/providers/` | `model-chat` 编译和投影，`model-request-rule` 组合规则，`model-policy` 执行通用约束，`model-routes` 校验绑定与授权，`model-discovery` 组织管理发现 | 通过域名或型号猜测接入点，产品专属的头和 ID |
| `packages/core/src/native-proxy/` | `request.ts` 读取并准备出站，`transfer.ts` 管理单次发送，`body.ts` 管理安全字节流，`errors.ts` 有界读取与筛选上游失败 | Hono、Electron、产品仓储、HTTP 子入口 |
| `packages/core/src/http/index.ts` | `formatNativeError` 组合 `publicError`、`errorStatus`、上游安全状态与族投影 | 再次读取上游实体，按供应商猜测错误来源 |

宿主通过 `@astra-conductor/core/internal` 使用第 4.2 节的准备、解析、发送函数及其类型，由 `packages/core/src/internal.ts` 导出；通过 `@astra-conductor/core/http` 使用错误适配。纯协议模块仅依赖公共描述符、基础函数及必要的领域类型。类型引用不产生反向运行时导入。客户端继续只依赖契约。

### 3.2 启动检查

1. 注册表由显式传入的端点数组和族数组构造。先按键检查重复，再建立私有只读索引。用 `modelEndpointDescriptor(protocol).protocolFamily` 关联所属族，两个 OpenAI 端点引用同一实例。生产组合根传入静态导入的实现，测试组合根可传入替身。
2. 未知描述符、缺族、登记的聊天处理器不满足聊天操作、POST 或 JSON 条件、已声明原生目录但缺少目录规则时，组合失败。登记了 Batch 或其他业务端点的描述符不产生聊天权限。
3. GraphAgent 遍历 `nativeChatPaths`，逐项调用 `resolveNativeChat`。目录入口取 `nativeDirectoryFamilies` 返回的族，用族描述符的 `nativeVersionPath` 与 `catalogPath` 拼接本地路径。挂载前把动态段名归一后比较方法和路径，仅参数名不同的动态段也算冲突。只对显式开放的入口要求对应实现。
4. 先挂载精确入口，再挂载已知族兜底及未知族兜底。挂载发生在通用业务中间件之前。匹配入口即可确定错误格式，账号尚未读取也可返回族错误。

## 4. 入口和协议接口

### 4.1 本地 HTTP 契约

准备入口为 `POST /api/v1/graph-agent/chat/prepare`。下表省略共同前缀 `/api/v1/graph-agent/proxy`。上游地址以获准账号的实际根地址为起点，保留网关前缀及版本，不重复拼本地版本段。

| 端点 | POST 路径 | 解析成功的必要条件 | 上游相对目标 |
| --- | --- | --- | --- |
| `openai-chat` | `/openai/v1/chat/completions` | `messages` 数组 | `chat/completions` |
| `openai-responses` | `/openai/v1/responses` | `input` 为字符串或数组 | `responses` |
| `anthropic-messages` | `/anthropic/v1/messages` | `messages` 数组 | `messages` |
| `gemini-generate-content` | `/gemini/v1beta/models/:modelAction` | `contents` 数组，Body 不得含 `stream`，型号和动作由路径给出 | `models/{model}:generateContent` 或 `models/{model}:streamGenerateContent?alt=sse` |

- 聊天只读取本地头 `X-GraphAgent-Prepare-Id`。目录读取 `X-GraphAgent-Instance-Id`、`X-GraphAgent-Context-Id`、`X-GraphAgent-Account-Id`、`X-GraphAgent-Family-Binding-Revision`。每个必需头的值符合 `^[!-~]{1,256}$`。本地头全部终止于宿主。
- `readNativeChat` 取得原始 Request 和整组路径参数，要求媒体类型为 `application/json`，允许媒体参数。声明长度超过 4 MiB 直接拒绝。缺少或伪造长度仍逐块累计，超限立即取消，最终释放读取锁。只读一次，严格 UTF-8 解码，顶层必须是 JSON 对象。保留同源字节与只读视图。
- 前三项要求 Body 的 `model` 为非空字符串，`stream` 缺省为 `false`，出现时必须为布尔值，禁止客户端查询。Gemini 从已解码的 `modelAction` 尾部识别动作，前缀必须非空，禁止二次解码。非流式无查询，流式恰好一个 `alt=sse`。Body 另带 `model` 也不参与目标选择。
- `readNativeDirectory` 只接收族和有序查询项。分页键检查前保留重复项，不通过对象化丢弃重名键。目录不读取聊天实体或消费准备 ID。

### 4.2 Core 的调用面

下表限定各入口的输入输出。`Request` 仅用于读取阶段，后续不传整组客户端头。

| 操作 | 所在模块 | 输入 | 输出与约束 |
| --- | --- | --- | --- |
| `resolveNativeChat` | `protocols/registry.ts` | 公共端点键 | `NativeChatEntry`，含端点实现、描述符与关联族。只查询一次，无默认端点。 |
| `nativeDirectoryFamilies` | `protocols/registry.ts` | 无 | 登记了目录规则的族，供宿主拼接本地目录路径。 |
| `prepareModelChat` | `providers/model-chat.ts` | 账号、路由、本地型号、参数、事实、策略、附加策略、目录提示及系统提示词 | `PreparedModelChat`。公开预览与内部 `PreparedNativePlan` 来自同一次编译，预览调用可丢弃后者。 |
| `readNativeChat` | `native-proxy/request.ts` | `NativeChatEntry`、原始 Request、整组路径参数 | `ParsedNativeChat`。入口族声明的版本头随行，请求带有其他族的版本头时返回 400。 |
| `readNativeDirectory` | `native-proxy/request.ts` | 族实现、有序查询项 | `ParsedNativeDirectory`。 |
| `prepareNativeChat` | `native-proxy/request.ts` | `ParsedNativeChat`、`PreparedNativePlan`、已核验路由 | 核实版本、目标、约束和最终大小，生成聊天 `NativeDispatch`。 |
| `prepareNativeDirectory` | `native-proxy/request.ts` | `ParsedNativeDirectory`、账号、族路由、已选策略和连接来源 | 生成单页目录 `NativeDispatch`。不调用聊天编译器。 |
| `transferNative` | `native-proxy/transfer.ts` | `NativeDispatch` 与第 8.1 节的传输选项 | 一次尝试。`open` 交付响应，返回的 Promise 直到读取完成或终止才结束。 |
| `formatNativeError` | `http/index.ts` | 入口族、任意错误 | 协议错误 `Response`，规则见第 9.2 节。 |
| `nativeAuthRecovery` | `native-proxy/errors.ts` | 回调抛出的错误、宿主的发布与取消状态 | 是否允许协调器恢复一次，条件见第 8.2 节。 |

```ts
interface NativeChatEntry {
  readonly protocol: EndpointProtocol;
  readonly endpoint: ChatProtocol;
  readonly descriptor: ModelEndpointDescriptor;
  readonly family: NativeFamily;
}

interface ParsedNativeChat {
  readonly protocol: EndpointProtocol;
  readonly model: string;
  readonly stream: boolean;
  readonly body: Readonly<Record<string, unknown>>;
  readonly bytes: ArrayBuffer;
  /** 入口族版本头的声明值，未声明为 null。 */
  readonly version: string | null;
}

interface ParsedNativeDirectory {
  readonly family: ProtocolFamily;
  readonly query: URLSearchParams;
}
```

`ChatProtocol` 的五个操作共有同一组字段访问函数。`encode(plan, input)` 生成草稿，`parse(parts)` 从参数、查询和对象提取型号与流式意图，`restore(body, plan)` 必要时沿路径复制，`validate(body, plan)` 只读校验，`target(upstreamModelId, stream)` 只返回相对路径和动作查询。`encode` 和消费均使用 `target`。端点另以 `nativeDisable` 声明“策略已要求协议原生关闭思考”的约束字段与取值：Chat 与 Messages 为 `thinking.type = "disabled"`，Responses 为 `reasoning.effort = "none"`，GenerateContent 的 `thinkingBudget: 0` 由编码器直接写入、不构成约束，因而不声明。

`NativeFamily` 提供 `versionHeader`、`versionHeaders(route)`、可选的 `catalog` 以及 `readErrorType` 和 `formatError`。目录能力含 `pageKeys`、`cursorKey` 和 `validatePage`。读取候选错误类型与向客户端写出安全错误分离。两个接口均不接触凭据信封。接口的完整定义见[协议实现与静态注册](../../common/core/provider/protocol-design.md#3-协议实现与静态注册)。

## 5. 编译结果与一次性上下文

### 5.1 一次编译的顺序

1. **固定输入。** `readChatCall` 核验实例、上下文、设置修订、账号可见性、绑定修订、可执行的文本聊天端点和型号证据。合并临时思考选择并校验参数。按绑定选策略，取得事实、目录提示和路由。GraphAgent 组成系统提示词及环境快照。
2. **计划。** `buildBaseRequestPlan` 以本地型号初始化上游型号。用户关闭思考或模型不支持时清空档位。依次执行 `applyUserRuleDefaults`、显式附加策略、offering 的 `transformRequestPlan`、`applyUserAliasesAndTemplate`。固定最终型号、参数、已消费的 `effort/window`、输出上限字段、抑制标记、约束和警告。请求关闭思考、型号 `reasoningMode` 不是 `none`，且 `requiredFields` 未命中端点的 `nativeDisable` 时，追加“关闭思考参数与展示”的提示。提供请求规则时，宿主对 `plan.parameters` 再执行 `validateParameters(entry, ...)`，失败不返回模板或 ID。
3. **草稿。** 端点按计划编码，依次执行附加策略、offering 的 `transformProtocolRequest`、`applyUserExtensions`。有效规则先按 `models` 判断范围，再叠加 `byModel`。扩展 Body 按族、端点、型号合并，拒绝保留字段、原型键和对象类型冲突。拒绝与族绑定值冲突的规则头。对最终草稿执行第 6 节校验。
4. **分开投影。** 公开预览用空凭据生成占位认证信息。内部计划从已验证的计划和草稿提取必要数据。实际发送时才以真实凭据执行认证链。`previewModelChat` 和兼容单轮调用共用编译器，前者保留原返回类型，后者保留自己的解码与计量。

### 5.2 各层保存什么

| 对象与寿命 | 保存 | 排除 |
| --- | --- | --- |
| `PrepareChatResult`，交给客户端 | 公开选择、修订、协议、方法、根地址和相对路径、上游型号、已消费参数、思考选择、提示词与环境、公开头与模板、警告。正式准备另有 ID 和截止时间。 | 实际密钥、回调、内部约束和私有出站对象。逐字段构造 DTO。 |
| `PreparedNativePlan`，一次准备 | 端点、`RequestPlan`、绑定标识、有效的非秘密规则头和固定查询。对嵌套约束、数组、头和查询作独立快照。 | 预览占位认证头、凭据、消息、请求原字节和可被客户端改动的 DTO 引用。 |
| `PreparedChatContext`，服务端 Map | ID、`instanceId`、`contextId`、到期时间和定时器、含账号身份与实时校验函数的调用绑定、内部计划 | 持久化、跨实例共享和认证材料。 |
| `NativeDispatch`，一次消费或目录调用 | 族、绑定标识、相对目标、查询、非秘密头。`kind: "chat"` 另有端点、上游型号、流式意图与最终字节，`kind: "directory"` 另有单页校验器。 | 绝对入站 URL、凭据、一次尝试生成的 Headers、可重复读取的原始 Request。 |

`readChatCall` 不再返回 `compilePlan` 闭包。宿主在 `prepareModelChat` 之后校验 `plan.parameters`，把 `PreparedNativePlan` 与调用绑定一起存入 Map。`readFamilyDirectory` 额外返回本地可解的族路由，加密路由为 `null`，供调用级提前准备目录出站描述。

绑定标识沿用 `computeRouteBindingRevision` 与 `computeFamilyBindingRevision` 的结果，保留核对所需的端点、族、真实根地址、协议版本与族配置。比较时同时检查账号身份和 offering。凭据轮换后仍须通过真实路由复核。不能仅凭一次相等的设置修订跳过本次授权，也不因无关目录刷新或其他型号的设置变动中断已有流。

### 5.3 内部数据边界

以下类型固定这次拆分所需的数据。`NativeBinding` 必须从核验后的路由构造，缺失族修订时无法创建。`baseUrl` 仅用于比对，最终 URL 从当次实际路由生成。

```ts
interface NativeBinding {
  readonly protocol: EndpointProtocol;
  readonly family: ProtocolFamily;
  readonly bindingRevision: string;
  readonly familyBindingRevision: string;
  readonly baseUrl: string;
  readonly protocolVersion: string | null;
  readonly familyPolicy?: Readonly<ProtocolFamilyPolicy>;
}

interface PreparedNativePlan {
  readonly binding: NativeBinding;
  readonly plan: RequestPlan;
  readonly ruleHeaders: Readonly<Record<string, string>>;
  readonly fixedQuery: Readonly<Record<string, string>>;
}

interface PreparedModelChat {
  /** 字段与配置预览的 ModelRequestPreview 相同，不含内部计划。 */
  readonly preview: CompiledModelChatPreview;
  readonly plan: PreparedNativePlan;
}

interface NativeDestination {
  readonly binding: NativeBinding;
  readonly relativePath: string;
  readonly query: Readonly<Record<string, string>>;
  readonly headers: Readonly<Record<string, string>>;
}

type NativeDispatch = NativeDestination &
  (
    | {
        readonly kind: "chat";
        readonly upstreamModelId: string;
        readonly stream: boolean;
        readonly bytes: ArrayBuffer;
      }
    | {
        readonly kind: "directory";
        readonly validatePage: (value: unknown) => void;
      }
  );
```

目录的 `binding.protocol` 来自解析出的实际路由，只供凭据归属核验和授权使用，目录权限始终按族判断。查询项在检查重复和覆盖之后才转成键值表。`readonly` 只约束类型层面的写入，构造时仍要隔离嵌套引用。最终字节由本次调用独占，发送时禁止转移或改写复用的缓冲区。

`RequestPlan` 至少保留 `localModelId`、`upstreamModelId`、`parameters`、`thinkingActive`、`consumedParameters`、`outputLimitField`、`suppressEffortField`、`suppressSummaryRequest`、`constraints` 与 `warnings` 的原有语义。`constraints` 按点分路径表达 `requiredFields`、`forbiddenFields`、`requiredNonEmptyStrings` 和 `requiredArrayItems`。通用校验只消费这些声明，不需要知道哪家供应商写入。

### 5.4 何时消耗 ID

```mermaid
stateDiagram-v2
  state "等待原生请求" as Waiting
  state "已取走上下文" as Taken
  state "已生成出站描述" as Bound
  state "已发布响应" as Published
  [*] --> Waiting: 正式准备成功
  Waiting --> Waiting: 入口格式错误且仍在有效期
  Waiting --> [*]: 到期或服务停止
  Waiting --> Taken: 同步取出并删除
  Taken --> [*]: 过期、上下文、协议、绑定或约束失败
  Taken --> Bound: 复核与还原成功
  Bound --> Bound: 首次上游 401 且允许恢复一次
  Bound --> [*]: 发布前失败或取消
  Bound --> Published: open 一次
  Published --> [*]: 完成、取消或流错误
```

`previewOnly` 直接返回公开投影。正式准备以随机 UUID 登记 5 分钟的条目，独立定时释放。查表、删除和清理定时器之间不得等待异步操作。取走后再检查绝对截止时间、上下文、协议和绑定。并发到达只有一个请求能取得条目，失败后需要重新准备。

| 请求情况 | ID 结果 | 对外结果 |
| --- | --- | --- |
| 未挂载的方法或路径、未知族 | 未取走 | 404，已知族使用其错误壳 |
| 缺少有效本地头、动作或查询不合法、请求超限、非法 JSON、缺失端点输入、误传其他族的版本头 | 未取走 | 400 |
| ID 不存在、过期、已消费或服务已停止后重用 | 不可用 | 409 |
| 能按另一个端点正确解析，但与已准备协议不一致，或产品上下文失效 | 取走 | 409 |
| 型号或档位不匹配、版本与真实绑定不符、必需约束不满足 | 取走 | 400 |
| 已撤权、换绑或账号不可访问 | 已进入消费则不退回 | 依授权或绑定错误投影，停止本次发送 |

## 6. 端点编码与消费

### 6.1 生成矩阵

| 端点 | 模板与预算 | 强度字段及思考语义 |
| --- | --- | --- |
| Chat | `messages` 首条可放 system。预算字段为计划选定的 `max_tokens` 或默认 `max_completion_tokens`。 | `reasoning_effort`。关闭时拒绝启用 `thinking` 和非 `none` 强度。 |
| Responses | `instructions` 与 `input` 分开，默认 `store: false`，预算写 `max_output_tokens`。 | `reasoning.effort`。摘要模式可写 `reasoning.summary = "auto"`。关闭时拒绝摘要、非 `none` 强度和 `include` 中的推理项。 |
| Messages | 系统词写 `system`。`max_tokens` 依次取请求预算、模型最大输出、65536。 | `output_config.effort`。摘要模式可写 `thinking: { type: "adaptive", display: "summarized" }`。关闭时拒绝启用思考和传入档位。 |
| GenerateContent | `systemInstruction.parts` 和 `contents`。`generationConfig` 下写 `maxOutputTokens`、`temperature`、`topP`。模板省略 Body 型号与流式字段。 | `generationConfig.thinkingConfig.thinkingLevel` 用大写档位，摘要可附 `includeThoughts: true`。支持推理且关闭时写 `thinkingBudget: 0`，拒绝正预算、开启摘要或启用档位。 |

前三项采样字段为 `temperature`、`top_p`。除 Messages 外，无预算则省略。摘要受计划抑制标记控制。编码、还原和校验通过同一组字段访问函数读写强度，第 5.1 节的关闭提示按端点声明的 `nativeDisable` 判断。

### 6.2 还原的判定顺序

先将入口解析的型号与计划的本地、上游 ID 精确比较。其他值一律拒绝。Body 型号只在命中本地别名时替换，路径型号始终使用已固定的上游 ID 生成。随后按以下顺序决定强度处理。

| 优先条件 | 缺失 | 已提供 |
| --- | --- | --- |
| 型号模板已消费强度 | 保持缺失 | 拒绝重复表达。若策略同时要求该路径，准备阶段即失败。 |
| 策略在强度路径上要求关闭值 | 拒绝，禁止代补关闭指令 | 仅接受与所需值严格相等且符合协议关闭语义的值 |
| 开启、未抑制、未消费且有有效档位 | 按端点编码并补齐 | 相等则保留，其他值拒绝 |
| 关闭、未配置或抑制且无上述特例 | 保持缺失 | 拒绝未获准的强度 |

写入时只复制修改路径上的对象。父对象缺失可创建，已有 `null`、数组或标量父值时拒绝，不覆盖原值。保留兄弟字段和未知扩展。`validateNativeBody` 检查 Body 型号、禁用路径、必需值深比较、去空白后非空的字符串、数组必含项，再执行端点关闭与消费检查。必需项按深相等判定，允许原数组保留额外项。检查过程只读，不重新应用草稿策略或覆盖客户端消息。

还原返回原对象时沿用入站字节，保留空白与字段顺序。对象改变才整体编码一次，复核 4 MiB 上限。只改路径、查询或头时不重编码。任何一次认证恢复都复用这里确定的字节。

### 6.3 策略与标准协议交叉时

| 已绑定策略 | 准备所得约束 | 消费或授权时的行为 |
| --- | --- | --- |
| DeepSeek Responses，支持开关且关闭 | `requiredFields["reasoning.effort"] = "none"`，抑制标准档位和摘要 | 原模板通过，删除 `none` 或改成 `high` 失败。相同域名的通用连接不自动得到这条例外。 |
| Codex 订阅 Responses | `stream: true`、`store: false`、`instructions` 非空，禁止 `max_output_tokens`、`temperature`、`top_p` | 生成时可补默认指令，消费时空白指令直接拒绝。 |
| Grok Build Responses | 必须流式，开启思考时 `include` 包含 `reasoning.encrypted_content`，存在有效档位时同时约束该值 | 删除必需项失败，其余可用项保留。 |
| Moonshot 的 Messages | 标准端点保留 Messages 字段，绑定可覆盖认证方式 | 未显式指定其他认证时，策略移除 `x-api-key` 并使用 Bearer。显式配置按绑定执行。 |

## 7. 目录、版本与目标构造

| 族 | 本地 GET 路径，沿用第 4 节前缀 | 允许追加的键 | 单页 JSON 条件 | 默认认证 |
| --- | --- | --- | --- | --- |
| OpenAI | `/openai/v1/models` | `after`、`limit` | `data` 数组，`object` 缺省或为 `"list"` | Bearer |
| Anthropic | `/anthropic/v1/models` | `before_id`、`after_id`、`limit` | `data` 数组且 `has_more` 为布尔值 | `x-api-key` |
| Gemini | `/gemini/v1beta/models` | `pageToken`、`pageSize` | `models` 或兼容的 `data` 为数组 | `x-goog-api-key` |

1. `readFamilyDirectory` 验证上下文、账号可见性和权限，按族及 `familyBindingRevision` 取真实绑定，要求 `familyCatalog === "native"`。缺少族修订或同族根地址冲突时终止。私有目录和禁用目录不借用此入口。
2. `modelDirectoryUrl` 以获准根地址与描述符的 `catalogPath` 构造单页目标。先取族固定查询，再执行一次 `transformCatalogQuery`。逐项检查客户端键，拒绝未知键、重复键、与已绑定查询重名的键，以及长度超过 512 的值。只保存核验后的相对目标和查询。
3. 目录和聊天均只接受本族版本。Anthropic 的 `anthropic-version` 使用绑定值，缺省 `2023-06-01`。客户端提供时必须相同。聊天固定查询来自准备结果，Gemini 流式动作在绑定查询上以 `set` 设置唯一 `alt=sse`。入站地址、客户端指定的根地址或任意下一页 URL 不进入出站目标。
4. 目录原样返回通过检查的一页，禁止跟随游标。管理发现仍逐页解析、运行 `transformCatalogPage`、去重并加工候选。管理入口复用分页键，OpenAI 续页使用 `after`，Anthropic 按 `has_more` 和 `last_id` 设置 `after_id`，Gemini 用 `nextPageToken` 设置 `pageToken`。

## 8. 一次调用与两次尝试的边界

### 8.1 控制流

```mermaid
sequenceDiagram
  participant G as GraphAgent
  participant C as Core 代理
  participant A as 凭据协调器
  participant U as 上游
  G->>G: 进入跟踪和门禁，核验绑定并安装监听
  opt 本地可解路由
    G->>C: 生成一次 NativeDispatch
  end
  G->>A: withModelCredential
  opt 加密路由且可主动刷新
    A->>C: beforeRefresh 提前核验并准备
  end
  loop 首次尝试及至多一次恢复
    A->>G: 进入当前凭据作用域
    G->>C: 复核真实路由，缺少出站描述时准备一次
    C->>U: 重新授权并经 HttpPort 发送
    alt 允许恢复的首次 401
      U-->>C: 401
      C-->>A: 释放本次响应，报告受控错误
      A->>A: 串行刷新或复用已轮换凭据
    else 成功响应
      U-->>C: JSON 或 SSE
      C-->>G: open 发布响应
      C-->>A: 全部读取或终止后退出回调
    else 其他发布前失败
      C-->>A: 清理并抛出错误
    end
  end
  A-->>G: 工作结束，解除监听和跟踪
```

- **调用级。** `track` 包住 `mutations.run` 的完整工作。合并客户端信号与内部中止信号。`binding.check()` 复核当前账号、授权和绑定，`watchCall` 在撤权、改绑或后端切换时中止。本地可解路由先执行 `prepareNativeChat` 或 `prepareNativeDirectory`，失败零凭据读取、零出站。
- **历史 v2。** 加密路由只能在凭据作用域内解析。准备模板时只取路由，无密钥进入计划。消费时把成功的出站描述缓存在本次调用内。可主动刷新的账号由 `beforeRefresh` 在任何轮换之前完成校验与准备，无效输入不触发刷新；其余账号在首次回调内准备。之后的回调仍解析真实路由，与出站描述的绑定标识一致时复用，不一致时终止调用。
- **尝试级。** 每次进入回调检查信号和 `binding.check()`，调用 `binding.route(envelope)`，核对第 5 节绑定标识，再用 `modelAuthorization` 复核凭据归属。每次从当前真实根地址生成新 URL、新 Headers。取族头、版本和认证配置，按操作执行 `transformAuthHeaders`，授权结果覆盖同名普通头。
- **发送。** 丢弃客户端认证、Cookie、Host、逐跳头和本地控制头。聊天为 JSON POST，目录为无 Body 的 GET。流式聊天设置 `Accept: text/event-stream, application/json`，其余为 `application/json`。`HttpPort.fetch` 使用 `credentials: "omit"` 和 `redirect: "manual"`，禁止跨目标跳转。

```ts
interface TransferOptions {
  http: HttpPort;
  account: Account;
  envelope: CredentialEnvelope;
  /** 本次尝试解析出的真实路由。 */
  route: ModelRoute;
  policy?: ProviderOfferingModelPolicy;
  source?: ConnectionProviderSource;
  /** 客户端取消与内部中止合并后的信号，空闲超时在传输内部并入。 */
  signal: AbortSignal;
  /** 客户端原始信号，决定取消时正常关闭下游还是报告中止。 */
  requestSignal: AbortSignal;
  idleTimeoutMs?: number;
  check(): void;
  open(response: Response): void;
  abort(): void;
}
```

### 8.2 恢复判定

保持 `withModelCredential(account, operation, beforeRefresh?)` 的现有调用兼容性，增加可选的错误判定：

```ts
withModelCredential<T>(
  account: Account,
  operation: (envelope: CredentialEnvelope) => Promise<T>,
  beforeRefresh?: (envelope: CredentialEnvelope) => void,
  options?: { retryOn?: (error: unknown) => boolean },
): Promise<T>;
```

回调抛出 `authentication` 且 `retryOn` 返回 `true` 时，协调器才轮换凭据并再次进入回调。未传 `retryOn` 的调用方沿用“`authentication` 即恢复”的现有行为。原生分支由 Core 的 `nativeAuthRecovery(error, { published, aborted })` 实现判定，宿主只提供发布与取消状态。首次使用前按原有凭据新鲜度策略轮换，和上游拒绝后的恢复分别计数。

允许恢复需同时满足以下条件。

1. 错误是受控的 `UpstreamStatus` 且 `status === 401`，即第一次实际发送被上游拒绝。此账号具备主动刷新能力，否则不会进入恢复分支。
2. 还未 `open`，调用未取消。先释放失败响应，再进入协调器的账号串行轮换。
3. 第二次尝试仍须通过全部路由、授权和绑定复核，目标、查询和 Body 字节保持不变。其他调用已轮换时可复用当前凭据。

普通 Key、本地 `authentication`、403、429、超时、取消、已发布或第二次失败均直接结束。传输函数、Hono 和客户端没有叠加的自动重发。两次尝试合计最多两次模型出站，计划、草稿和出站描述各至多生成一次。

## 9. 响应发布与资源释放

### 9.1 字节和背压

聊天空闲上限 180 秒，目录 45 秒。从发送前开始计时，收到响应和读到数据时续期，结束时清除。按上游实际媒体类型分流，成功实体累计上限 8 MiB。没有响应体、媒体不匹配或目录返回 SSE 时终止并释放上游。成功只保留状态、必要的媒体类型与 `Cache-Control: no-store, no-transform`，移除旧长度、编码和 Cookie。

| 媒体 | 发布前 | 发布后 |
| --- | --- | --- |
| JSON | 累计原始字节，严格解码，执行防回显与 JSON 解析。目录另做单页检查。复核信号及绑定，通过后发布原实体。 | 不重新序列化，不进行响应字段改写或用量提取。 |
| 聊天 SSE | 状态、媒体、信号及绑定通过后，建立 `highWaterMark: 0` 的下游流并发布。 | 按 `pull` 驱动读取。每次入队前复核信号与绑定。保留注释、空帧、未知事件、签名和结束标记。收到取消则向上游传播。 |

`SecretGuard` 仅在本次凭据作用域内取得非空秘密及其 JSON 转义形式。流式 UTF-8 解码处理跨块字符，以未发布尾部拼接新片段。命中完整秘密立即中止，否则只暂扣与任一秘密前缀相同的最长后缀，避免拆开代理对。正常 EOF 完成解码并检查尾部，失败则丢弃未发布片段。安全检查不依赖 SSE 事件边界。

### 9.2 发布前错误

`errors.ts` 从失败响应最多读取 16 KiB JSON，只接受 `error.type` 中允许的类型。允许集合为 `invalid_request_error`、`authentication_error`、`permission_error`、`not_found_error`、`request_too_large`、`rate_limit_error`、`insufficient_quota`、`api_error`、`server_error`、`overloaded_error`。`retry-after` 仅允许 1–9 位十进制秒数或符合 HTTP 日期格式的 GMT 值。两者均需通过秘密检查。取消不读取的响应体，原始消息和头集合不返回客户端。

`formatNativeError` 对本地失败使用 `publicError` 与 `errorStatus`，受控上游失败保留其 HTTP 状态。缺少安全类型时按 401、403、404、429 映射到认证、权限、未找到和限流类型，其他 5xx 为 `api_error`，其余为 `invalid_request_error`。Anthropic 使用 `{ type: "error", error: { type, message } }`，其余和未知族使用 `{ error: { type, message } }`。错误禁止缓存，304 无实体。

### 9.3 发布和结束是两个时点

`ready` 仅负责向请求方交付首个 Response 或发布前异常。`work` 负责整个凭据作用域。`open` 在交付前同步标记已发布，防止取消和重试竞争。发布后只允许关闭或中止现有流，不再返回新的错误体。客户端主动取消可正常关闭，超时、撤权、网络中断或防回显命中则终止读取。已交付内容不重放。

每次尝试统一收尾，清除计时器和信号监听，取消未完成的 reader 并释放锁。正常 EOF、异常和取消共享幂等结束操作。最外层在 `work` 完成后才解除 `watchCall`、退出门禁并结束跟踪。服务停止同时清理未消费条目和定时器。

## 10. 同一输入的推演

以下使用虚构绑定，给出本次设计可独立核对的结果。

| 输入与变化 | 预期结果 |
| --- | --- |
| Gemini 计划将 `demo` 映射到 `team/flash`，档位 `high`。提交 `demo:streamGenerateContent?alt=sse`，Body 含 `contents` 数组、`thinkingLevel: "HIGH"` 和 `includeThoughts: true`。 | 绑定根下请求 `models/team%2Fflash:streamGenerateContent?alt=sse`。只变路径，Body 字节一致。客户端直接提交编码后的上游 ID 也得到同一目标。 |
| 同一计划，省略 `thinkingLevel`，保留同层扩展和签名。 | 只补 `HIGH` 并编码一次。改为 `LOW` 则消费后返回 400。重复 `alt` 或 Body 出现 `stream` 则在消费前返回 400。 |
| Responses 计划将 `work` 映射为 `vendor/work-high`，模板消费 `effort`。请求含 `model: "work"`、合法 `input` 和 `reasoning.summary`。 | 替换 Body 型号，保留摘要，禁止再补档位。显式重复 `reasoning.effort` 时零出站。 |
| Gemini 目录的固定查询已含 `pageSize`，客户端也给出 `pageSize`。 | 拒绝覆盖。若仅带可用的 `pageToken`，返回原生一页，即使含 `nextPageToken` 也无第二次 GET。 |
| 可刷新账号首次 401 后返回 SSE，随后中途撤权。 | 同一调用生成一个出站描述，两次授权发送，一次发布。撤权后中止读流，释放资源，不再发第三次请求。 |
| 可刷新账号提交 `thinkingLevel: "LOW"` 的 Gemini 请求。 | 消费 ID 后返回 400。校验早于任何凭据轮换，零出站。 |
| 同一协议分别经内置接入点和同址通用连接发送。 | 两者复用相同端点和族。各自只执行绑定明确选中的策略，通用连接不会按地址获得供应商例外。 |

后续新增族、跨协议续写、Agent Loop、预算计量或异步任务不在本次范围内，在对应长期设计和新的专项中处理。
