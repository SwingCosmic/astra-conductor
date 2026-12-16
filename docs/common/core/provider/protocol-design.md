# 供应商协议、模型与推理端口详细设计

本文描述服务端协议目标。阶段二已注册目录发现和标准对话的推理 facet。当前注册六个协议族（`openai`、`anthropic`、`gemini`、`grok-video`、`cohere`、`jev`）与十五个明细端点。聊天端点为 OpenAI Chat、OpenAI Responses、Anthropic Messages 与 Gemini GenerateContent（其中前三个已接入 GraphAgent 原生透明代理，Gemini GenerateContent 作为独立阶段接入）。图像、语音、向量、重排、视频、决策和隐藏的 OpenAI Batch 可以编辑模型参数；连接配置保存的协议决定实际上游路由和对应端点能否执行，非聊天执行器随后续阶段交付。协议族已有一条真实连接时，同族明细端点都进入模型编辑。规范消息 IR 与执行事件是未来 Agent Loop 的独立设计。[现有组合](../../../../packages/core/src/providers/contributions.ts) · [已实现的对话编码](../../../../packages/core/src/providers/model-chat.ts) · [Core 详细设计](./core-design.md) · [GraphAgent 原生协议透明代理](../../../graph-agent/design/native-proxy.md) · [GraphAgent 前端契约](../../../graph-agent/design/frontend-contract.md)

下列 TypeScript 表达目标形状。标识、公开协议与模型事实归 `contract/common`。带函数、凭据、端口和执行句柄的类型留在 Core。第 3 节的准备对象与执行事件面向未来服务端 Loop。当前正式单轮 Chat 按第 4 节的原生编解码边界运行。

## 1. API 协议与路由声明

**公共契约使用 `ProtocolFamily`（字段 `protocolFamily`）与 `EndpointProtocol`（字段 `protocol`）。** 固定代码枚举不以 `Id` 结尾。同一套 API 的入口、认证和目录规则提升到协议族级，明细协议继续区分实际调用。[当前端点码表](../../../../packages/contract/src/common/dto/model-endpoint.ts) · [公共契约](../../contract/common-api.md#21-协议族与明细协议枚举)

| 枚举或绑定 | 职责 | 例子 |
| --- | --- | --- |
| `protocolFamily` (`ProtocolFamily`) | 稳定的协议族枚举。族描述符声明原生版本路径、可选的模型目录方法及分页方言。 | `openai`、`anthropic`、`gemini`、`grok-video`、`cohere`、`jev`。前三个族声明原生目录；`grok-video` 与 `jev` 是只含一个业务端点的专用族，分别对应视频生成与决策。音乐与图像识别尚未登记明细端点，型号按类型归档。OpenAI 族已登记隐藏端点 `openai-batch`；其他族的批处理端点按同一规则补登。[结果返回方式与批处理](./model-type-governance/design.md#结果返回方式与批处理) |
| `protocol` (`EndpointProtocol`) | 明确属于某个族的明细端点协议枚举，声明方法、相对路径、输入输出及适用操作。族归属通过注册表查找。 | `openai-chat`、`openai-responses` 都属于 `openai`，`anthropic-messages` 属于 `anthropic`。 |
| 路由的 `relativePath` | 覆盖明细端点的默认相对路径，仅描述带 `pathOverridable` 的端点接受；省略时取端点描述的 `relativePath`。 | `jev-decision` 默认 `systemone`；OpenRouter 与 Gemini 的决策接口填 `decisions`，版本前缀写在根地址里。[Jev 兼容站点](./model-catalog-adaptation/design.md#41-协议端点显式声明模型类型) |
| 供应商的族配置 | 同一 `providerId + protocolFamily` 维护认证机制和公共附加参数。offering 提供该族的 API 根地址及可用明细协议，调用时按获准账号和活动后端取得密钥与有效配置。 | 一个中转供应商可同时发布 OpenAI 和 Anthropic 两个族；同一族也可由其他供应商独立提供。 |

**默认明细只用于专用单端点族。** 族描述符可显式指定唯一业务协议 `defaultProtocol`。此时调用方提供 `protocolFamily`，省略的 `protocol` 与显式 `null` 等价；宿主解析出真实协议后执行与持久化。模型列表和同一操作的状态查询不参与端点计数。通用 LLM 的 Chat、Responses、Messages、GenerateContent 选择始终显式，即使 offering 只启用了其中一个端点或完全没有目录接口。[输入与默认路由规则](../../contract/common-api.md#专用单端点族的默认选择)

目录 GET、Chat POST 和 Responses POST 在同一个 OpenAI 族绑定上共用认证与适用的附加 header、query。共同的原生 Body 默认值用于适用的有体请求，GET 使用族目录声明的查询参数。厂商确实要求的用途差异由同一族策略按动作附加，例如 Codex 订阅列模型的 `client_version` 或 Grok Build 的目录头与会话头。出站凭据始终取自所选账号的授权；族 ID 本身不授予账号访问权。[当前授权实现](../../../../packages/core/src/providers/model-routes.ts) · [族连接与存量升级](./connections-and-models.md#协议族连接与存量升级)

## 2. 模型目录与发现模式

模型目录发现与推理协议族解耦。`openai`、`anthropic`、`gemini` 三个协议族恰好拥有原生模型列表接口；其他协议族（如 `grok-video`、`cohere`、`jev`）无原生列表接口；部分供应商拥有独立于推理协议的平台目录接口。Core 通过四种显式发现模式调度拉取：

| 发现模式 (`CatalogDiscoveryMode`) | 拉取行为 | 适用对象 |
| --- | --- | --- |
| `vendor-full` | 仅调用平台完整目录接口，不调用推理协议的 `/models` | OpenRouter（`GET https://openrouter.ai/api/v1/models?output_modalities=all`） |
| `vendor-filtered` | 调用各已配置协议族的 Key 列表接口确定当前 Key 可见范围，并以平台完整目录 `/api/pricing` 补齐能力、端点声明与分组报价 | New API 中转站模板 |
| `protocol-native` | 按已配置且具备列表能力的协议族并发拉取原生目录 | 内置供应商与通用兼容接口 |
| `manual-only` | 不发远端列表请求，仅通过手工登记维护模型 | 仅配置无目录能力协议族的连接 |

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

模型目录把 OmniRoute `RegistryModel` 中已经证明必要的能力提升为共享契约，包括模型级目标协议、上下文限制、工具调用、结构化输出、推理状态、模态和不支持参数，但不在当前阶段复制其全部字段。GraphAgent 使用结构化 `ModelCapabilityRequirement` 过滤候选，不能把能力重新退化成约定俗成的字符串标签。静态声明与远端发现可以合并，必须保留来源和 revision；远端刷新暂时失败时，现有租约不能因为目录瞬时缺失而被悄悄改绑。

`ModelDescriptor` 是一个来源提供的候选事实；`facts` 中省略的字段表示该来源未报告，不能填入推测的默认值。`ModelFacts` 与 `ModelPrice` 是同一套 `contract/common` 基础事实，其完整字段见 [公共有效模型参数与报价](../../contract/common-api.md#23-有效模型参数与报价)。它们包括操作、输入/输出模态、容量、并行工具、结构化输出级别、独立的思考参数、缓存能力、不支持参数及按计价条件区分的金额。Core 合并远端、预置和用户输入后产生有效事实；产品读取投影额外附上每字段来源和修订，不另建一套供应商模型体系。

模型管理按具体账号、供应商、offering 与 `protocolFamily` 发现目录。可见范围和 `familyBindingRevision` 相同的 Chat 与 Responses 共用一次完整刷新。修订变化时丢弃旧结果。模型出现在族目录中只表明该绑定可见，执行前仍需具体明细端点、操作与能力匹配。族目录不说明型号的用途：一个型号只投影到与其操作证据相符的明细端点，判定规则见[型号的类型如何确定](./model-type-governance/design.md#型号的类型如何确定)。模型参数包括缓存能力和输入、输出、缓存的价格，预置按同名模型逐字段补充。字段来源、覆盖顺序、刷新与失效规则见[供应商接入与模型目录](./connections-and-models.md)。

## 3. 能力化运行实现

下列端口与时序图描述未来 Loop 作为服务端调用方的情形。当前原生编解码与代理边界见第 4 节。

```ts
interface ProviderAccountCapability {
  readonly providerId: ProviderId;
  readonly supportedMethods: readonly AuthMethod[];
  startAuth(
    offeringId: string,
    method: AuthMethod,
    options: AuthStartOptions,
  ): Promise<AuthFlowStart>;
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

interface ProviderContribution {
  descriptor: ProviderDescriptor;
  account?: ProviderAccountCapability;
  usage?: ProviderUsageCapability;
  models?: ProviderModelCatalogCapability;
  inference?: ProviderInferenceCapability;

  dispose?(): Promise<void> | void;
}
```

账号与用量 facet 沿用当前注册表的签名；端口在组合工厂中注入。新增模型与推理 facet 使用的 `ProviderContext` 只包含受控端口，例如 HTTP、时钟、日志，以及当前调用的凭据绑定解析能力。实现不能导入 Electron，也不能自行打开产品数据库或持有请求结束后的解密材料。[当前 facet](../../../../packages/core/src/providers/registry.ts) · [组合与绑定](./core-design.md#4-应用组合与绑定)

能力面是可选的，供应商不需要为空缺能力实现无效果方法。若声明了 `account`、`usage`、`model-catalog` 或 `inference`，对应 facet 必须存在且 `providerId` 一致；未声明能力时对应 facet 也不得伪装成可执行。`refreshCredentials` 同样只由确实有主动刷新协议的账号实现提供。API Key 是否需要轮换是账号能力内部的凭据生命周期差异，不再迫使 API Key、纯推理或纯目录实现提供无效果刷新方法。

`redeemResetCard` 是用量侧用户动作（已落地为 usage facet 的可选方法）：获得侧统一随 `fetchUsage` 的 `resetCredits` 一等字段返回（[公共用量 DTO](../../contract/common-api.md#6-用量事实与重置额度)），消耗侧以判别联合表达两种形态——聚合不传卡 id、按类型消耗（多桶时指定类型，由服务端挑选），分体传对应重置卡 id；`zai`（智谱）分体，`openai` 的 Codex 订阅常规分体（明细端点暂不可用时如实退回聚合计数），兑换协议在 core `providers/<providerId>/reset-card-redemption.ts`。应用服务经 `ProviderRegistry.requireUsage(provider).redeemResetCard` 通用分派，组合根不再维护按供应商的映射（[Core 组合根](./core-design.md#41-唯一组合根与供应商组合工厂)已达成）。

`prepareCall` 在一次调用开始前固定账号、模型、协议路由、实现代次、`bindingRevision` 与目录 revision。准备对象只持有非秘密调用计划，执行前重新核验活动后端和权威绑定修订；匹配后在本次请求内解析地址与秘密。改绑、撤权或后端切换使旧准备结果过期，在途请求取消并丢弃迟到结果。目录普通刷新不自动更换已选账号或路由。完整处理见 [Core 请求编译与执行](./core-design.md#8-从模型选择到协议请求)。GraphAgent 的 `ModelLease` 可以在此基础上增加预算、过期时间和任务归因。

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

## 4. 规范消息与协议编解码边界

现阶段不引入统一规范消息 IR 或跨协议翻译，各聊天协议继续保持原生请求与响应格式。模型请求的供应商分派统一收口到 Core 的同构链式回调策略与固定 4 步管道（见第 5 节）。Core 对外只提供两类单协议原语：一是协议编译（`encodeProtocolDraft` + 策略链），供配置预览、Chat 准备接口生成原生模板及兼容单轮 JSON 接口使用；二是原生 Body 只读校验（`validateNativeBody`），供上层透明代理校验入站请求。[策略分派设计](./policy-refactor/design.md) · [已实现的对话编码](../../../../packages/core/src/providers/model-chat.ts)

GraphAgent 侧的协议族原生目录 `GET`、正式单轮 Chat 的 `POST /chat/prepare` + 单头（`X-GraphAgent-Prepare-Id`）原生透明代理路由表、轻量目标值还原、转发安全边界与错误处理，统一由 [GraphAgent 原生协议透明代理设计](../../../graph-agent/design/native-proxy.md) 定义。当前单轮 Chat 透明代理不做响应 `usage` 解析、Token 统计或费用结算，留待后续预算与账本阶段扩展。

未来 Agent Loop 如果需要跨协议续写、工具参数转换或规范消息 IR，再由执行层单独确定 `ProtocolCodecRegistry` 的方向、可逆性与原生状态归属。目录与业务代理均以各自协议族的原生入口为边界。正式会话复用已绑定的出站连接和消息展示组件。[消息聊天设计](../../../graph-agent/design/02_conversation-and-messaging.md#正式-chat-模式单轮切片流式呈现与完整会话的演进) · [正式 Chat 模式升级](../../../graph-agent/test-chat-selection/design.md)

## 5. 请求参数的转换、映射与自定义调整

**当前实现。** 自定义供应商编辑器在明细端点维护 `requestRule`。Core 先匹配本地模型、应用参数默认及别名，再由端点准备器与内置供应商规则生成原生 Body（Chat 模式额外写入系统提示词到各协议原生槽位）。预览与 Chat 准备接口复用同一编译链，原生透明代理复用 `RequestPlan` 做轻量目标值还原与 `validateNativeBody` 校验后转发原生 JSON。[规则契约](../../../../packages/contract/src/common/dto/model-request-rule.ts) · [模型映射](../../../../packages/core/src/providers/model-request-rule.ts) · [请求准备](../../../../packages/core/src/providers/model-chat.ts)

### 各层负责的规则

| 归属 | 负责什么 | 实例 |
| --- | --- | --- |
| 协议族与明细端点 | 声明原生路径、操作、标准字段的形状与位置、可用的流事件。每次准备只选一个原生端点。 | Chat 写 `messages`（含首条 `system`），Responses 写 `instructions` 与 `input`，Messages 在顶层写 `system` 与 `max_tokens`。 |
| 内置供应商 contribution | 在 `providers/<providerId>/` 登记该厂商针对族、offering、端点或型号的 `ProviderOfferingModelPolicy` 回调，包括字段名差异、开关映射、缺省值、禁止组合及返回的思考字段语义。内置规则区分可覆盖的默认值与必须满足的约束。 | DeepSeek 拥有 `thinking.type`、Chat 输出上限字段和公开 `reasoning_content` 的处理；Codex 订阅要求固定指令拼接和 SSE；Grok Build 负责特定型号的 effort 默认和允许值。[Grok 策略实现](../../../../packages/core/src/providers/xai/model-policy.ts) |
| 用户配置与中转规则 | 在自己的供应商／offering 下登记族级非秘密公共参数，以及按明细、操作、模型限定的别名、模板和扩展字段。指定另一个 endpoint 只修改目的地，采用哪套供应商规则由绑定的 `providerId` 决定。 | 同族模型列表与推理共用租户 header。仅某个模型的 Chat 调用附加 `vendor_options.prompt_cache`。表单保存声明式数据，宿主执行已登记的规则。[中转规则样例](./connections-and-models.md#3-中转站请求映射) |
| 宿主执行与代理 | 核验本次请求的选型与修订，按本次账号注入认证和受控 header/query，取消失效调用。预览、Chat 准备与兼容单轮接口消费 Core 编译产物；原生透明代理按已初始化上下文轻量还原目标值，校验后转发原生 JSON。 | 正文、工具、签名与未知原生扩展通过原协议。响应流仅做防回显滑窗检查，显示组件直接消费所选协议的可见文本与公开思考片段。 |

**硬约束。** 公共请求代码只按已核验的绑定取得 `ProviderOfferingModelPolicy` 并经 `applyPolicyChain` 执行，禁止直接按供应商 ID、offering、域名、型号前缀或厂商私有字段分派，也禁止在公共模块用映射表间接选择厂商实现。协议族与明细协议决定原生格式，同构回调链决定该绑定的差异。策略接口、链式组合示例、DeepSeek 详细设计与命名规范见[供应商模型与请求策略分派设计](./policy-refactor/design.md)。

同一绑定内，参数映射与约束准备按调用执行一次，认证头链按实际出站尝试次数执行；当前单轮 Chat 透明代理不执行旁路计量或费用回执，未来预算与账本阶段再按需接入。各环节执行次数与失败/重试边界见[请求管道的扩展点取舍与出站契约](./policy-refactor/request-hooks.md)。

### 应用顺序与冲突

1. **基础计划与思考门控（Step 1）。** 解析显式或专用默认 `protocol`，固定 `providerId`、offering、`protocolFamily`、真实 `protocol`、本地所选型号和修订。若 `thinkingEnabled=false` 或 `facts.reasoningMode="none"`，强制关闭思考并将 `effort` 归一为 `null`。
2. **计划变换链（Step 2 · `transformRequestPlan` 链）。** 经 `applyPolicyChain` 按显式顺序执行：`applyUserRuleDefaults` → 适用型号/厂商策略的 `transformRequestPlan`（如 Grok 思考强度映射、DeepSeek 上限与开关约束）→ 模板策略的 `transformRequestPlan`（如 New API 目录匹配得到真实上游模型名）→ `applyUserAliasesAndTemplate`（展开 `aliases`/`modelTemplate` 并记录 `consumedParameters`）。仅使用 `modelTemplate` 时强制校验 `targets` 白名单；纯静态别名允许省略 `targets`。最终产出包含 `upstreamModelId` 与 `constraints`（`requiredFields` / `forbiddenFields`）的 `RequestPlan`。
3. **协议编码与草稿变换链（Step 3 · 预览、Chat 准备与兼容单轮接口）。** 协议编码器仅按 `protocol` 写入标准字段（含可选 `systemPrompt` 对应的原生槽位）得到 `ProtocolRequestDraft`，再经 `applyPolicyChain` 依次执行适用策略的 `transformProtocolRequest`（写入厂商专属 Body 字段）与 `applyUserExtensions`（按 `familyPolicy.body` → `endpoint requestRule.body` → `byModel.body` 递归合并普通对象、数组整项替换，并合并 `headers` 与 `query`）。仅顶层协议保留键与与已设值冲突的字段报字段级错误。header 禁止覆盖认证头、逐跳头与内部控制头。
4. **出口分流与单次授权（Step 4）。**
   - **配置预览**：代入示例消息，对本地自定义供应商与内置路由零凭据读取，严格按 `ModelRequestPreview` DTO 返回脱敏结果。
   - **兼容单轮 JSON（`POST /chat`）**：按请求 `selection` 与 Chat 系统提示词代入真实 prompt，单次取凭据并经 `transformAuthHeaders` 链注入认证头后发送，返回最终文本。
   - **正式单轮 Chat（准备 + 原生透明代理）**：准备阶段执行 Step 1–3 生成原生模板并初始化上下文；代理阶段跳过 Step 3，基于该上下文的 `RequestPlan` 对入站原生 JSON 执行轻量目标值还原与 `validateNativeBody` 校验，通过后单次取凭据并经 `transformAuthHeaders` 链出站转发（具体路由与上下文头见 [GraphAgent 原生协议透明代理设计](../../../graph-agent/design/native-proxy.md)）。

```mermaid
flowchart TD
  M["已核验的账号、offering 与族绑定"] --> K["ProviderRegistry 装配策略链"]
  K --> S1["Step 1 · buildBaseRequestPlan（门控）"]
  S1 --> S2["Step 2 · transformRequestPlan 链<br/>（用户默认 → 厂商/型号 → 模板映射 → 别名/模板）"]
  S2 -->|预览 / Chat 准备 / 兼容 POST /chat| S3["Step 3 · 协议编码（含可选 systemPrompt）+ transformProtocolRequest 链"]
  S3 --> P["配置预览：示例输入与脱敏字段（免读凭据）"]
  S3 --> PREP["Chat 准备：返回原生模板与一次性上下文 ID"]
  S3 --> G["兼容 POST /chat：transformAuthHeaders 链发送"]
  S2 -->|原生代理 POST（按上下文 ID）| NV["Step 4c · 轻量目标值还原 + validateNativeBody 校验"]
  NV --> H["单次授权（transformAuthHeaders 链）并转发原生 JSON"]
  H --> S["绑定的上游端点"]
```

例如内置 DeepSeek 的 OpenAI Chat 绑定切到自建网关时，依然命中 `deepSeekModelPolicy`，按型号能力与三条协议真值表准备或校验请求。另一条独立的 `custom-*` 通用兼容连接即使填入相同地址，也命中 `generic` 策略，不继承 DeepSeek 的思考字段规则。[DeepSeek 详细设计](./policy-refactor/design.md#4-deepseek-详细设计) · [DeepSeek 内置接入](./core-design.md#46-deepseek-内置-api-key-绑定)
