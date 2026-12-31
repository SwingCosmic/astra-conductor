# GraphAgent 原生协议透明代理设计

四个聊天 POST 已接入[正式 Chat 模式](../../projects/test-chat-selection/design.md)。本文定义产品入口、一次性上下文、代理模块和透明传输（当前已实现形态），并在第 4 节说明与上层消息及双向协议翻译层解耦后的保留定位与进程内调用边界。三族原生目录只用于管理发现，按 Core 的目录协议特性读取，不设代理入口。[原生代理重构专项](../../projects/native-proxy-refactor/implementation-plan.md)已完成，Core 拥有协议实现、请求读取、内部计划、认证恢复判定与透明传输。

| 代理消费的能力 | 规则来源 |
| --- | --- |
| 账号身份、offering、真实路由与策略选择 | [Core 绑定](../../common/core/provider/core-design.md#8-从模型选择到协议请求) |
| 原生输入、路径动作、字段和错误壳 | [标准协议实现](../../common/core/provider/protocol-design.md#3-协议实现与静态注册) |
| 计划、约束与授权重试 | [请求策略与执行管道](../../common/core/provider/request-pipeline.md) |

## 1. 原生聊天代理入口与上下文状态 ID

产品按所选端点的 `protocolFamily` 选择 API 根，再按协议明细命中固定 POST 路径：

| 协议端点 | 本地 POST 路径（省略 `/api/v1/graph-agent`） | 原生请求体要点（含 Chat 模式系统提示词槽位） |
| --- | --- | --- |
| OpenAI Chat Completions (`openai-chat`) | `/proxy/openai/v1/chat/completions` | `{"model":"<upstreamModelId>","messages":[{"role":"system","content":"..."},{"role":"user","content":"..."}],"stream":true}` |
| OpenAI Responses (`openai-responses`) | `/proxy/openai/v1/responses` | `{"model":"<upstreamModelId>","instructions":"...","input":[{"role":"user","content":[{"type":"input_text","text":"..."}]}],"store":false,"stream":true}` |
| Anthropic Messages (`anthropic-messages`) | `/proxy/anthropic/v1/messages` | `{"model":"<upstreamModelId>","system":"...","messages":[{"role":"user","content":"..."}],"max_tokens":<输出上限>,"stream":true}` |
| Gemini GenerateContent (`gemini-generate-content`) | `/proxy/gemini/v1beta/models/<model>:generateContent`（流式为 `/proxy/gemini/v1beta/models/<model>:streamGenerateContent?alt=sse`） | `{"systemInstruction":{"parts":[{"text":"..."}]},"contents":[{"role":"user","parts":[{"text":"..."}]}]}`（模型名在路径中，请求体不含 `model` 与 `stream`） |

端点路径决定请求方言，同名模型不触发跨路由回退。所有请求准备参数（`selection`、修订与临时思考覆写）均在 `POST /api/v1/graph-agent/chat/prepare` 完成校验并初始化为服务端上下文状态。原生聊天透明代理**仅通过单一本地头 `X-GraphAgent-Prepare-Id` 关联该上下文状态**（出站前剥离），不再传递任何 `Provider-Id`、`Account-Id`、`Model-Id`、`Revision` 或 `Effort` 等内部状态头。

客户端使用与入口匹配的原生消息。字段及动作要求见[四端点矩阵](../../common/core/provider/protocol-design.md#4-标准聊天端点)。Web 与 Electron 通过同一个 `IGraphAgentService` 和 Hono 子应用消费原生 `Response`，沿用[共享传输](../../architecture.md#21-产品-service-与共享传输)的同源与取消约束。

<a id="2-协议族原生目录代理"></a>

## 2. 协议族目录的归属

OpenAI、Anthropic、Gemini 三个协议族的 `GET …/models` 只被管理发现读取：Core 的目录协议把每一页转换为公共模型条目，按族写入聚合目录，规则见[目录协议与错误格式](../../common/core/provider/protocol-design.md#5-目录协议与错误格式)。New API 站点目录和 OpenRouter 公开目录按同一特性实现。目录不设透明代理入口，不使用准备 ID、调用绑定和响应防护；请求 `/api/v1/graph-agent/proxy/{family}/.../models` 由族兜底返回 404 与对应族错误壳。

## 3. 转发边界、安全校验与错误处理

仅转发已登记入口，实际目标由获准绑定和协议实现重建。新建出站请求头，终止客户端认证、Cookie、Host、本地控制头和逐跳头。聊天使用 JSON，流式意图对应 `Accept: text/event-stream, application/json`，其他调用为 `application/json`。

成功响应保留上游状态、实际媒体类型与通过检查的原生实体。响应头只返回必要的内容类型和受控缓存指令，移除 Cookie、旧编码与长度信息。发布前可返回指定协议的安全错误，发布后只能停止流。具体转发机制见[透明传输与错误投影](#7-透明传输与错误投影)。

## 4. 后续预算与计量扩展边界

**当前已实现（透明代理）**：本轮原生透明代理保持纯转发语义，不解析响应中的 Token 用量，也不执行价卡估算或延迟费用回执轮询；上游请求随客户端 HTTP 连接取消而中止。

### 4.1 目标演进：保留透明代理层并与上层消息翻译层解耦（待实施）

[消息实施方案首批](../../projects/message-persistence-and-translation/implementation-plan.md#第一批-核心消息链路)**保留 4 条原生协议透明代理端点**（`/api/v1/graph-agent/proxy/{openai,anthropic,gemini}/...`），**不退役、不修改其协议原生入出站契约**，继续完整承载 Core 的路由解析、`ProviderOfferingModelPolicy` 策略链、凭据注入与 401 单次刷新重试、`SecretGuard` 防回显净化及协议原生错误外壳；演进后的分层边界如下：

- **前端停止直连透明代理，消息翻译层进程内调用**：前端不再直接调用这 4 条 `/proxy/...` 端点，统一改为向 `POST /api/v1/graph-agent/conversations/:conversationId/messages` 提交消息；新增的消息与双向协议翻译层完成入站协议编码后，经 `INativeProxyInvoker` 端口在进程内调用对应透明代理管线（依赖凭据信封的路由先在回调内解析，最终编译后、认证注入前仅向消息层交付完整无凭据请求体及白名单元信息，401 重发沿用同一逻辑调用），消费经 `SecretGuard` 净化后的原生响应流。
- **服务端独立 `AbortSignal` 驱动上游**：消息翻译层向进程内透明代理调用传入服务端运行态独立持有的 `AbortSignal`（与前端 HTTP 连接完全解耦），前端断连或页面刷新仅分离流订阅者，不中止上游请求；仅显式停止命令、账号/绑定失效、Watchdog 超时或服务停机才中止透明代理拉流。
- **翻译、分叉持久化与计量留在上层**：原生透明代理层本身继续保持纯协议原生透传与安全防护语义；四协议出站解码、单泵扇出、段边界与按内容类型外置对象持久化、归一化 Token 用量提取以及后续价卡估算与预算结算均在上层消息翻译与执行层完成。

完整分层架构、`INativeProxyInvoker` 端口契约、入出站编码规则、用量归一公式与容错策略见[消息持久化与双向协议翻译设计 §4](./message-persistence-and-translation.md#4-双向协议翻译接口透明代理解耦与流式分叉管线)。

## 5. 模块边界与组合方式

**一次调用选择一个明细协议、一套族规则和一条绑定策略链。** 明细协议决定如何读写原生请求，协议族负责同族共享的 HTTP 约定。供应商、接入点、型号和中转模板的差异由 `ProviderOfferingModelPolicy` 处理。三个选择分别以契约端点、端点描述符和已核验的账号绑定为依据。

```mermaid
flowchart TD
  R["GraphAgent · Hono 路由<br/>契约路径、方法、本地头"] --> I["Core · 解析原生输入"]
  I -->|通过后交给宿主| C["对话上下文<br/>消费 ID、复核绑定与跟踪"]
  C -->|已核验绑定与原生输入| N["Core · 准备原生出站"]
  E["明细协议<br/>编码、还原、校验"] --> I
  E --> N
  F["协议族<br/>版本与错误格式"] --> I
  F --> N
  P["ProviderRegistry<br/>接入点与模板策略链"] -->|计划与草稿| N
  N -->|无密钥的出站描述| A["Core · 每次尝试<br/>复核路由、认证与转发"]
  C -->|凭据回调及 HttpPort| A
  P -->|认证头| A
  F -->|错误投影| A
  A -->|发布并持续传输| O["原生 Response"]
```

### 5.1 代码归属

| 位置 | 职责与依赖 |
| --- | --- |
| `packages/contract/src/common/dto/model-endpoint.ts` | 持有 `EndpointProtocol`、`ProtocolFamily`、端点与族描述符。明细到族的对应关系、模型位置、相对路径模板、标准认证方式、目录路径和版本前缀以这里为准。 |
| `packages/contract/src/graph-agent/chat.ts` | 持有产品本地路径、`nativeChatPaths`、`NativeChatProtocol`、客户端路径构造器和准备 DTO。客户端与路由继续共享本地地址。 |
| `apps/graph-agent/src/server/native-proxy/routes.ts` | 挂载聊天 POST 与兜底路由，读取本地控制头，将路径参数集合、查询、请求头只读视图和请求体交给 Core，按入口族投影错误。只区分聊天与未知入口。 |
| `apps/graph-agent/src/server/chat/service.ts`、`models/service.ts` | 组合产品提示词、选型、账号可见性、修订、一次性上下文、`track`、变更门禁、绑定监听、凭据作用域与取消。只接触 Core 的输入和出站描述，不读取原生字段。 |
| `packages/core/src/protocols/` | 实现标准端点、目录协议和族规则。端点与目录模块复用同族公共函数，使用 `contract/common` 与 Core 领域类型，不导入供应商实现，不发起 HTTP。 |
| `packages/core/src/providers/` | 维持唯一的供应商贡献清单和策略解析。公共的 `model-chat.ts`、`model-policy.ts`、`model-routes.ts`、`model-discovery.ts` 通过协议表调用标准行为，再按固定顺序组合策略。目录页形状、游标与条目转换取自目录协议。 |
| `packages/core/src/native-proxy/` | 组合协议、策略和受控传输。经现有 `@astra-conductor/core/internal` 导出宿主所需的入口函数与类型。Core 不依赖产品契约、Hono 上下文、SQLite 仓储或 Electron。 |

沿用 [AuthFlow 接口](../../../packages/core/src/auth/types.ts)与[供应商组合工厂](../../../packages/core/src/providers/google/bundle.ts)的分工，协调器控制生命周期，独立实现持有具体行为。协议由多家供应商共享，按标准协议单独登记。Google 的 `gemini-api-key` 和支持 GenerateContent 的通用中转共用同一个端点实现，分别通过各自的策略决定默认事实、路由与认证。

### 5.2 代理模块与入口挂载

```text
apps/graph-agent/src/server/
  native-proxy/routes.ts        产品路由组合、本地头提取与错误投影
  chat/service.ts               准备上下文和调用生命周期
  models/service.ts             选型、账号可见性和绑定复核
packages/core/src/
  protocols/
    types.ts、registry.ts、shared.ts   聊天与目录两类协议特性、族规则与静态索引
    openai/、anthropic/、gemini/       族、聊天端点与目录协议
    new-api/catalog.ts                 站点目录协议
    openrouter/                        公开目录协议与结构化报价换算
  model-catalog/
    openrouter-match.ts                跨厂商命名空间与别名匹配
  native-proxy/
    errors.ts                   有界读取、脱敏、受控上游错误与恢复判定
    request.ts                  读取限长原生请求、绑定计划、组装出站
    transfer.ts                 单次授权发送、媒体检查、背压与收尾
    body.ts                     SecretGuard 与安全字节流
```

**实施状态。** 原生代理重构已完成：Core 的 `protocols/` 与 `native-proxy/{errors,request,transfer,body}.ts` 已交付，产品侧不再挂载目录 GET 或持有 `transfer.ts`/`body.ts`。

GraphAgent 组合时遍历 `nativeChatPaths`，逐项向 Core 解析已登记的聊天端点，再按 Core 登记的族注册族兜底和全局兜底。先注册精确路由，后注册兜底。启动时拒绝路由冲突或声明了路径却缺实现的情况。未开放的端点不会因共用族根而自动开放。

未知入口返回 404。已知入口缺少有效绑定或能力时直接失败。新增协议的产品改动集中在本地契约路径、客户端组装和展示，公共服务不按协议名添加分支。

### 5.3 GraphAgent 的调用面

路由组合示意如下。路径参数整体传入，宿主无需知道哪个端点有动态段。Core 提供的 `resolveNativeChat` 返回已关联族规则的入口。宿主读取本地控制头，Core 入口函数独占请求体读取权，解析结果只保留受控数据。

```ts
for (const [protocol, path] of nativeChatEntries(nativeChatPaths)) {
  const entry = resolveNativeChat(protocol);
  app.post(path, (c) =>
    respond(entry.family, async () => {
      const request = c.req.raw;
      const prepareId = header(request.headers, "Prepare-Id");
      const chat = await readNativeChat(entry, request, c.req.param());
      return services.chat.proxy({ kind: "chat", prepareId, chat }, request.signal, services.track);
    }),
  );
}
```

`createGraphHonoApp` 在通用业务中间件之前挂载原生代理，使限额、未知路径和解析失败都能返回协议错误体。`nativeChatEntries` 只负责保留契约路径表的键类型。`respond` 捕获发布前错误，调用 `@astra-conductor/core/http` 的 `formatNativeError(family, error)`。该适配函数复用 `publicError` 与 `errorStatus`，将脱敏结果交给族实现组装错误体。`protocols/` 和 `native-proxy/` 均不导入 `/http`。入口只向服务传入已解析输入，不传完整请求头。

## 6. 一次性上下文与代理调用

### 6.1 准备、消费与授权

| 阶段 | Core 入口与执行次数 | GraphAgent 持有的状态 |
| --- | --- | --- |
| 准备 | `prepareModelChat` 复用 `compileChatRequest`，执行一次 Step 1–3 和草稿校验。由同一结果生成脱敏预览及独立的 `PreparedNativePlan`。 | 使用规则时对编译结果执行 `validateParameters(entry, plan.parameters)`，失败不创建 ID。`previewOnly` 只返回预览。正式准备创建有效期 5 分钟的一次性 ID，关联账号身份、产品上下文、选择、修订、实时核验函数与内部快照。超时、消费或服务停止时释放。 |
| 入口解析 | `readNativeChat` 要求 `application/json`，同时检查声明长度和实际读入字节，超过 4 MiB 立即取消读取。只读取一次，严格解码 UTF-8 并解析 JSON 对象，交给端点 `parse`。 | 读取第 1 节规定的本地头。格式检查通过后同步取出并删除聊天上下文，随后检查过期、产品上下文、协议、账号和绑定。并发复用只有一个请求能取到。 |
| 调用级准备 | `prepareNativeChat` 复用准备结果执行[原生目标还原和只读校验](../../common/core/provider/request-pipeline.md#6-原生目标还原和只读校验)。每个调用最多生成一份 `NativeDispatch`。 | 调用 `binding.check()`，在可本地解析的路由上先完成校验，再取凭据。历史 v2 连接只在回调内解析加密路由，凭据仅用于提取路由和本次尝试的授权。 |
| 尝试级发送 | `transferNative` 每次进入凭据回调都核对真实路由，调用 `modelAuthorization`，再发送同一份请求。 | 宿主注入 `HttpPort`、取消信号、`check`、`open` 和 `abort`。用 `track`、`mutations.run`、`watchCall` 及 `withModelCredential` 覆盖完整读流期。 |

`PreparedChatContext` 以 `prepareId` 为键，保存 `instanceId`、`contextId`、过期时间、定时器、调用绑定和 Core 的 `PreparedNativePlan`。仅返回公开模板与关联信息。失效、过期或已消费的 ID 返回 409，消费后协议不符同样返回 409。原生入口格式错误返回 400 且不消耗 ID。型号或强度偏离已消费的上下文时返回 400，重发须重新准备。

[单轮 Chat](./04_tool-execution.md#chat-中的服务端工具)将本轮已知服务端工具和原生声明约束绑定到准备计划。[提示词组合器](./08_prompt-system.md#22-kv-缓存优先装配与编译管线)接收生效的原名与参数，预览和发送共用原生系统槽位。客户端不得增加、删除或修改工具声明、选择约束和供应商工具开关，偏离计划时返回 400。重新配置该模型的工具后旧准备失效，须重新准备。代理不限制上游模型提示词提供的工具，原生流持续转发至结束或取消，允许上游多次调用工具并返回多条消息。

`NativeDispatch` 保存协议族、绑定标识、端点、上游型号、流式意图、相对目标、查询、非秘密头和最终字节。准备时核验设置修订，读流期间只跟踪本次授权和绑定，其他模型的设置变动或无关目录刷新不影响在途流。

例如本地别名 `demo` 映射为 `team/flash`，准备档位为 `high`。客户端提交 `demo:streamGenerateContent?alt=sse` 和含 `thinkingLevel: "HIGH"` 的原生 Body。Core 核对后请求绑定根下的 `models/team%2Fflash:streamGenerateContent?alt=sse`，沿用原始 Body。省略档位时仅补入 `HIGH`，改为 `LOW` 则在授权发送前失败。

### 6.2 调用时序

```mermaid
sequenceDiagram
  participant UI as 协议客户端
  participant G as GraphAgent
  participant C as Core
  participant A as 凭据协调器
  participant U as 上游
  UI->>G: POST /chat/prepare
  G->>C: 选型、路由、参数与提示词
  C-->>G: 脱敏模板与内部计划快照
  G-->>UI: 模板与一次性 prepareId
  UI->>G: 原生 POST 与一次性 ID
  G->>C: 解析动作、查询和原生实体
  alt 入口格式无效
    C-->>G: validation
    G-->>UI: 400，保留上下文
  else 入口格式有效
    G->>G: 消费 ID 并复核绑定
    G->>C: 还原与校验目标
    C-->>G: 无凭据的出站描述
    G->>A: withModelCredential
    loop 首次尝试，符合条件时再试一次
      A->>C: 复核路由并授权
      C->>U: 经 HttpPort 发送
      alt 发布前收到可刷新账号的首次 401
        U-->>C: 拒绝请求
        C-->>A: 释放响应，报告 401
        A->>A: 刷新或复用已轮换凭据
      else 成功
        U-->>C: JSON 或 SSE
        C-->>G: open 发布安全 Response
        G-->>UI: 返回响应，按消费进度读取
        C-->>A: 读取结束或中止，回调结束
      end
    end
    A-->>G: 凭据作用域结束
    G->>G: 解除监听与跟踪
  end
```

图中展示成功路径与允许重试的分支。上下文或约束失败直接返回协议错误。已发布响应后的失败只能中止读取。

## 7. 透明传输与错误投影

### 7.1 发布与收尾

Core 通过 `HttpPort.fetch` 发送，使用 `credentials: "omit"` 和 `redirect: "manual"`。聊天默认空闲超时 180 秒，收到响应及读取数据时续期。成功响应累计上限为 8 MiB。以实际媒体类型决定读法，接受 JSON 或 SSE。

- **整包 JSON** 经过防回显、完整解码和 JSON 解析，重新核验绑定后调用一次 `open`。返回原实体，不对解析对象重新序列化。
- **聊天 SSE** 在状态、媒体和绑定通过后发布 `Response`。按下游 `pull` 读取，由 `SecretGuard` 同时扫描明文和 JSON 转义密钥，命中即阻断。仅暂扣块尾与任一秘密前缀匹配的最长后缀，每次入队前检查取消和绑定。保留注释、未知事件、签名、空帧和结束标记，不解析事件或计量。
- **恢复** 宿主向 Core 提供发布和取消状态，由[原生恢复条件](../../common/core/provider/request-pipeline.md#71-原生调用的恢复条件)决定是否允许凭据协调器再进入回调。传输层不自行重试。
- **收尾** 发布结果与工作完成分离。宿主在 `open` 后可立即返回，凭据回调持续等待传输结束。客户端取消、撤权、改绑或超时合并为中止信号。发布前失败走错误投影，发布后只结束或中止流。每次尝试在 `finally` 清理计时器、取消并释放 reader、移除监听，每次调用在外层解除绑定观察、退出门禁和跟踪。

### 7.2 错误投影

错误从命中的入口族选择格式，即使尚未定位账号也可返回正确错误壳。未知族用通用 `{ error: detail }`。本地错误经公共安全投影，状态码沿用 `errorStatus`。上游失败最多读取 16 KiB JSON，只保留白名单内且未命中秘密的类型与安全 `retry-after`，其他情况按状态生成安全类型和消息。304 无实体。 错误体结构与默认类型由[族规则](../../common/core/provider/protocol-design.md#5-目录协议与错误格式)决定。
