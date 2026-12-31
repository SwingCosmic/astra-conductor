# API 协议族与端点实现设计

本文定义标准协议在字节、路径、请求字段和响应结构上的约定。协议实现接收已解析的请求计划与路由，不选择账号、推断供应商或持有凭据。端点描述、四个聊天端点及其双向翻译器、三个协议族、七个目录协议以及第 3 节的独立模块与静态索引均已实现。

## 1. API 协议与路由声明

**公共契约使用 `ProtocolFamily`（字段 `protocolFamily`）与 `EndpointProtocol`（字段 `protocol`）。** 固定代码枚举不以 `Id` 结尾。同一套 API 的入口、认证和目录规则提升到协议族级，明细协议继续区分实际调用。[当前端点码表](../../../../packages/contract/src/common/dto/model-endpoint.ts) · [公共契约](../../contract/common-api.md#21-协议族与明细协议枚举)

| 枚举或绑定 | 职责 | 例子 |
| --- | --- | --- |
| `protocolFamily` (`ProtocolFamily`) | 稳定的协议族枚举。族描述符声明原生版本路径，以及是否提供原生目录及其路径。 | `openai`、`anthropic`、`gemini`、`grok-video`、`cohere`、`jev`。前三个族声明原生目录；`grok-video` 与 `jev` 是只含一个业务端点的专用族，分别对应视频生成与决策。音乐与图像识别尚未登记明细端点，型号按类型归档。OpenAI 族已登记隐藏端点 `openai-batch`；其他族的批处理端点按同一规则补登。[结果返回方式与批处理](../../../projects/model-type-governance/design.md#结果返回方式与批处理) |
| `protocol` (`EndpointProtocol`) | 明确属于某个族的明细端点协议枚举，声明方法、相对路径、输入输出及适用操作。族归属通过注册表查找。 | `openai-chat`、`openai-responses` 都属于 `openai`，`anthropic-messages` 属于 `anthropic`。 |
| 路由的 `relativePath` | 覆盖明细端点的默认相对路径，仅描述带 `pathOverridable` 的端点接受；省略时取端点描述的 `relativePath`。 | `jev-decision` 默认 `systemone`；兼容站点可填 `decisions`，版本前缀写在根地址里。[Jev 兼容站点](../../../projects/model-catalog-adaptation/design.md#41-协议端点显式声明模型类型) |
| 族配置 | 同一 `providerId + protocolFamily` 维护认证机制和公共附加参数。offering 提供该族的 API 根地址及可用明细协议，调用时按获准账号和活动后端取得密钥与有效配置。 | 一个中转供应商可同时发布 OpenAI 和 Anthropic 两个族；同一族也可由其他供应商独立提供。 |

**默认明细只用于专用单端点族。** 族描述符可显式指定唯一业务协议 `defaultProtocol`。此时调用方提供 `protocolFamily`，省略的 `protocol` 与显式 `null` 等价；宿主解析出真实协议后执行与持久化。模型列表和同一操作的状态查询不参与端点计数。通用 LLM 的 Chat、Responses、Messages、GenerateContent 选择始终显式，即使 offering 只启用了其中一个端点或完全没有目录接口。[输入与默认路由规则](../../contract/common-api.md#专用单端点族的默认选择)

## 2. 路径与协议描述符

根地址包含版本和可选网关前缀。端点描述符提供 `method`、`relativePath`、`modelIdLocation`、`bodyEncodings`、`authentication`、`operation` 和结果形态。仅允许相对路径，不接受绝对地址、跳转段或任意下一页 URL。路径变量逐段编码，查询项单独附加。族描述符的 `nativeVersionPath` 用于本地入口声明，不重复追加到上游根地址。

同一 OpenAI 族的目录 GET、Chat POST 和 Responses POST 共用认证和适用的族参数。GET 不合并请求体。协议族只表示格式，访问权由调用方核验。

## 3. 协议实现与静态注册

`protocols/` 按协议特性组织。生产注册表包含原生聊天端点、双向消息翻译器与目录实现。端点归入对应的协议族，跨端点的消息转换逻辑放在 `translation/`。JSON 同步、媒体和异步任务已定义特性接口与传输适配，具体端点在[第二批](../../../projects/protocol-catalog-expansion/implementation-plan.md#3-第二批--新增非聊天端点)接入。版本头与错误格式由族实现提供。

```text
packages/core/src/
  protocols/
    types.ts                    协议特性接口 ChatProtocol、CatalogProtocol 与族接口 NativeFamily
    shared.ts                   端点、族与目录共用的字段读写、解析、还原与错误类型
    registry.ts                 聊天、翻译、目录与族的只读索引、一致性检查与生产组合
    translation/
      types.ts                  ChatProtocolTranslator、请求、流式事件与解码结果
      translator.ts             复用流式解码器处理完整 JSON 响应
      history.ts                提取可移植的公开历史文本
      request-meta.ts           构造请求摘要，合并工具名称
      reasoning.ts              思考内容展示策略
      usage.ts                  统一用量约束、来源判定与聚合
      tool-usage.ts             兼容端点共用的工具用量字段读取
      stop-reason.ts            通用结束原因、映射函数与提示文案
      json.ts                   JSON 安全读取与转换
      SseByteParser.ts          SSE 字节分帧
      ToolActivityTracker.ts    跟踪工具状态、公开摘要与独立详情
    openai/
      family.ts                 版本头与错误格式
      chat/                     Chat Completions
      responses/                Responses
        index.ts                组合该端点的协议与翻译能力
        protocol.ts             原生请求编码、解析、还原与校验
        translator.ts           绑定请求编码器、解码器与结束原因映射
        encode.ts               统一消息转换为原生请求
        decode.ts               处理响应事件流
        decode-reply.ts         单个响应的状态与解析
        usage.ts                提取原生 Token 字段
        server-tools.ts         识别服务端工具事件
      catalog.ts                GET /models
    anthropic/
      family.ts
      messages/
      catalog.ts                GET /models
    gemini/
      family.ts
      generate-content/
      catalog.ts                GET /models
    new-api/
      catalog.ts                GET /api/pricing
    openrouter/
      key-catalog.ts            GET /models/user 账号可用型号
      catalog.ts                GET /models 结构化解析（不含匹配与 UI 文案）
      pricing.ts                报价与条件费率换算
```

```mermaid
flowchart LR
  D["公共端点与族描述符"] --> R["只读协议索引"]
  E["聊天端点模块"] --> R
  T["公共转换能力"] --> A["端点翻译器"]
  A --> E
  C["目录协议实现"] --> R
  F["协议族实现"] --> R
  R -->|protocol| X["编码、解析、目标还原和校验"]
  R -->|resolveChatTranslator| M["统一消息编码与原生响应解码"]
  R -->|catalog| L["目录页与条目解析"]
  R -->|protocolFamily| H["版本头与错误格式"]
```

- 特性实现只描述格式：聊天端点编码、解析、还原和校验请求，目录协议解析响应，族实现提供版本头与错误格式。三者都不发起 HTTP，不读取凭据，不选择账号。
- 聊天端点目录以 `index.ts` 导出一个 `ChatEndpointModule`，包含原生 `ChatProtocol` 和可选的翻译器定义 `TranslatorDefinition`。透明代理只使用原生能力。翻译器将统一消息编码为原生请求，将 SSE 事件或完整 JSON 响应解码为统一事件与摘要。每次调用独立创建解码器，累加状态由本次调用持有。
- 目录树以 Responses 展示端点内部结构。各端点按需拆出工具、单响应解析和增量累加器。协议族内复用的规则留在族目录。跨端点的转换代码只依赖公共类型与工具，不导入具体端点。原生 Token 字段、结束原因别名和续接数据格式由端点解释，公共层统一处理用量约束和聚合。
- `registry.ts` 的 `chatEndpoints` 只登记一次各端点模块，从中分别生成原生端点与翻译器索引。注册时合并各端点声明的结束原因别名，兼容网关跨格式返回的原始值。端点与翻译器的协议标识不一致，或同一别名映射到不同结果时拒绝启动。调用方通过 `findChatTranslator` 或 `resolveChatTranslator` 获取翻译器。目录协议和族各自建立只读索引。聊天端点的族归属由 `modelEndpointDescriptor(protocol).protocolFamily` 推导，目录协议自行声明所属族，不在应用维护对应表。两个 OpenAI 端点引用同一份族实现。
- 生产组合根是 `protocolRegistry`；`createProtocolRegistry` 供测试组合根传入替身。注册表按特性映射 `ProtocolFeatureMap` 提供统一索引与筛选：`list(kind)` 列举指定特性下的全部已登记实现，`find(kind, key)` / `resolve(kind, key)` 按特性与标识查找，`supportedEndpoints(filter?)` 按 `operation`、`family` 与 `feature` 快速筛选已支持的端点协议。`resolveNativeChat`、`findNativeChat`、`findNativeFamily`、`nativeFamilies`、`findFamilyCatalog`、`findCatalog` 与 `resolveCatalog` 作为具名便捷方法保留。未登记时 `resolve*` 抛出 `capability-unavailable`，不回退到其他实现。宿主挂载前调用 `assertDistinctNativeRoutes`，把动态段名归一后比较方法和路径。
- 构造时拒绝重复键、未知描述符、缺失族实现、操作或请求编码与特性不符的端点，以及指向不安全路径的 `nativeDisable`。族描述符声明了 `catalogPath` 的族必须恰有一个目录协议且首页路径与之一致，未声明目录的族和匿名目录不得登记族归属。协议模块禁止反向导入注册表或上层编排模块。`protocols/` 对 `providers/` 只作类型引用。
- `shared.ts` 提供端点、族与目录共用的函数：点分路径的读取与写入、按计划还原型号与强度、解析 Body 型号与流式意图、`nativeDraft` 的公共头与绑定查询、原生错误类型与按状态的默认类型、列表页与条目公共字段的解析。同一条规则只在端点、目录、族或这些函数之一中实现。

只为已实现的操作注册处理器。找不到实现时报告能力不可用，禁止按域名、模型名或请求体形状改选其他端点。新增端点时先登记公共描述符与对应实现，再由需要它的产品显式开放入口。

**新增一类协议特性。** 先在 `types.ts` 定义特性接口并将其加入 `ProtocolFeatureMap`；每个明细协议或目录来源在所属目录提供实现；`registry.ts` 在组合根接入该特性的启动一致性检查；`providers/` 和宿主经 `list` / `find` / `resolve` / `supportedEndpoints` 调用。公共代码不按协议名、族名或供应商分支。

### 3.1 协议特性与协议族接口

以下接口属于 Core。请求只读视图与原始字节由同一次读取产生。公共入口从各族登记的 `versionHeader` 提取可选版本，其他客户端头不进入协议模型。

```ts
interface NativeRequestParts {
  readonly params: Readonly<Record<string, string>>;
  readonly query: Pick<URLSearchParams, "get" | "size">;
  readonly body: Readonly<Record<string, unknown>>;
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

interface ChatProtocol {
  readonly protocol: EndpointProtocol;
  encode(plan: RequestPlan, input: EncodeInput): ProtocolRequestDraft;
  parse(input: NativeRequestParts): { model: string; stream: boolean };
  restore(body: ParsedNativeChat["body"], plan: RequestPlan): ParsedNativeChat["body"];
  validate(body: ParsedNativeChat["body"], plan: RequestPlan): void;
  target(upstreamModelId: string, stream: boolean): NativeTarget;
  /** 策略以此约束要求协议原生关闭思考；未声明表示该端点没有这类字段。 */
  readonly nativeDisable?: { readonly field: string; readonly value: JsonValue };
}

interface NativeFamily {
  readonly family: ProtocolFamily;
  readonly versionHeader?: string;
  versionHeaders(route: ModelRoute): Record<string, string>;
  readErrorType(value: unknown): string | undefined;
  formatError(detail: SafeErrorDetail): JsonValue;
}

type CatalogProtocolId = string;

interface CatalogPage<TData = undefined> {
  /** 本页的原始条目，供应商策略可以替换或过滤；无法识别时为 null。 */
  readonly entries: readonly unknown[] | null;
  readonly hasMore: boolean;
  /** 续页游标，没有下一页时缺省。 */
  readonly cursor?: string;
  /** 解析条目时需要的整页数据。 */
  readonly data: TData;
}

/** 读取器交给条目解析的本次读取标识。 */
interface CatalogReadContext {
  /** 本次读取的根地址。 */
  readonly root: string | null;
  readonly revision: string;
  readonly observedAt: string;
}

interface CatalogProtocol<TRow = unknown, TData = undefined> {
  readonly protocol: CatalogProtocolId;
  readonly auth: "anonymous" | "account-key";
  readonly scope: "protocol-family" | "provider-site";
  readonly authoritativeMembership: boolean;
  /** 写入聚合目录时的来源种类。 */
  readonly source: ModelCatalogSourceKind;
  /** 作为协议族的原生目录时登记的族，站点公共目录没有族。 */
  readonly family?: ProtocolFamily;
  /** 单次响应的读取上限。 */
  readonly maxBytes: number;
  /** 默认单次请求超时（毫秒），调用方可通过读取选项覆盖。 */
  readonly defaultTimeoutMs?: number;
  /** 站点目录的固定根地址；族目录和按站点根读取的目录没有固定根地址。 */
  readonly root?: string;
  /** 读取一页的目标。cursor 为 null 表示首页。 */
  page(cursor: string | null): NativeTarget;
  /** 校验并解析一页响应（含本族条目类型检查），格式无效时抛出 `upstream`。 */
  parsePage(raw: unknown): CatalogPage<TData>;
  /** 把一个条目转换为该目录的行。 */
  parseModel(entry: unknown, read: CatalogReadContext & TData): TRow;
}

interface ProtocolFeatureMap {
  readonly "json-sync": { readonly key: EndpointProtocol; readonly entry: JsonSyncProtocol };
  readonly media: { readonly key: EndpointProtocol; readonly entry: MediaProtocol };
  readonly "async-task": { readonly key: EndpointProtocol; readonly entry: AsyncTaskProtocol };
  readonly chat: { readonly key: EndpointProtocol; readonly entry: NativeChatEntry };
  readonly catalog: { readonly key: CatalogProtocolId; readonly entry: CatalogProtocol };
}
type ProtocolFeatureKind = keyof ProtocolFeatureMap;
```

`EncodeInput` 包含路由、事实、单轮用户文本和可选系统提示词。`encode` 复用 `target` 构造草稿路径，标准路径和参数位置只维护一处。`NativeTarget` 只提供相对路径及协议动作必需的查询项。聊天的根地址始终从已授权路由取得；目录的根地址取账号的真实路由、目录声明的固定根地址或调用方给出的站点根。`SafeErrorDetail` 只有经过筛选的 `type`、`message`。公共入口把 `parse` 返回的两个必填值与端点、原生对象、字节和版本声明合成 `ParsedNativeChat`，后续流程不再猜测型号或流式开关来自哪个位置。请求带有其他族登记的版本头时在入口返回 400。`nativeDisable` 供计划编译判断策略是否已要求原生关闭思考，避免提示与端点实际写入的字段脱节。`restore` 沿端点自己的强度字段工作，顺序见[原生目标还原](./request-pipeline.md#6-原生目标还原和只读校验)。该对象没有规范消息、工具或响应事件模型。

`CatalogProtocol` 的 `parsePage` 校验整页并返回原始条目、续页游标和整页数据，`parseModel` 把一个条目转换为该目录的行，同时取得本次读取的根地址、修订与观测时间。三个族和站点 Key 目录返回模型条目。OpenRouter 公开目录由 `toModel` 提取模型，New API 由模板策略处理站点模型与路径表。读取由调用方完成，规则见[目录协议与错误格式](#5-目录协议与错误格式)。

## 4. 标准聊天端点

| 端点模块 | 入站解析与形状 | 模型与动作 | 编码和目标还原共用的强度位置 |
| --- | --- | --- | --- |
| `openai/chat/protocol.ts` | `messages` 数组，系统提示放首条 system 消息 | Body 的 `model`、`stream`，固定 `chat/completions` | `reasoning_effort` |
| `openai/responses/protocol.ts` | `input` 为字符串或数组，系统提示写 `instructions` | Body 的 `model`、`stream`，固定 `responses` | `reasoning.effort`，保留同层 `summary` |
| `anthropic/messages/protocol.ts` | `messages` 数组，系统提示写 `system`，`max_tokens` 依次取请求预算、模型最大输出、65536 | Body 的 `model`、`stream`，固定 `messages` | `output_config.effort` |
| `gemini/generate-content/protocol.ts` | `contents` 数组，系统提示写 `systemInstruction.parts`，拒绝 Body 的 `stream` | 路径中的型号和动作，非流式无查询，流式仅 `alt=sse` | `generationConfig.thinkingConfig.thinkingLevel`，档位大写，保留同层 `includeThoughts` |

前三个端点复用同一函数，要求非空字符串 `model`，可选 `stream` 只能为布尔值，缺省为 `false`，拒绝客户端查询项。Gemini 读取路由传入的已解码参数 `modelAction`，只识别非空型号后的 `:generateContent` 与 `:streamGenerateContent`，不再次解码。上游型号用 `encodeURIComponent` 作为单段代入描述符模板，流式切换动作并设置唯一的 `alt=sse`。流式动作在绑定查询上用 `set` 设置 `alt=sse`，覆盖同名绑定值。不拼接入站 URL。模板不生成 Body 的 `model`，调用方附加的同名字段不参与路由选择。

Chat 的输出预算使用计划选定的 `max_tokens` 或默认 `max_completion_tokens`。Responses 使用 `max_output_tokens`，默认 `store: false`。Gemini 将预算和采样项写入 `generationConfig`。除 Messages 外，未配置预算时省略输出上限。前三个端点的采样项为 `temperature` 和 `top_p`，Gemini 为 `temperature` 和 `topP`。

## 5. 目录协议与错误格式

### 5.1 目录协议

目录只服务于管理发现。目录接口分为**绑定 API Key 的协议级目录**、**供应商站点级公共目录**与**站点级 Key 权限目录**三类；读取结果转换为公共模型条目后按[发现模式](../../../projects/model-catalog-adaptation/design.md#31-列表来源与完整性)进入聚合目录，产品不提供目录的透明代理入口。

| 目录协议 | 接口类型 | 登记 | 聚合目录来源 | 所属族 | 请求 | 页与条目 |
| --- | --- | --- | --- | --- | --- | --- |
| OpenAI 模型列表 | 绑定 API Key 的协议级目录 | `openai` | `openai` | `openai` | 族绑定下的 `GET {根地址}/models`，`after` 续页 | `data` 数组、`has_more` 与 `last_id`。条目取 `id`、容量、模态与报价，内部校验 `object` 为 `"model"`（如提供） |
| Anthropic 模型列表 | 绑定 API Key 的协议级目录 | `anthropic` | `anthropic` | `anthropic` | 族绑定下的 `GET {根地址}/models`，`after_id` 续页，携带本族版本头 | 列表形状同上。`max_tokens` 作为输出上限，`capabilities.effort` 与 `thinking` 决定推理模式与档位，内部校验 `type` 为 `"model"`（如提供） |
| Gemini 模型列表 | 绑定 API Key 的协议级目录 | `gemini` | `gemini` | `gemini` | 族绑定下的 `GET {根地址}/models`，`pageToken` 续页 | `models` 数组与 `nextPageToken`，兼容 `data` 列表。按 `supportedGenerationMethods` 推导操作 |
| New API 站点目录 | 供应商站点级公共目录 | `new-api` | `site-catalog` | 无 | 匿名 `GET {站点根}/api/pricing`，单页 | `data` 行、整页 `data` 保留 `endpointDeclaration` 与 `endpointPaths`。行含计费方式、分组报价与端点声明 |
| 千问 Token Plan 站点目录 | 供应商站点级公共目录 | `qianwen-token-plan` | `qianwen-catalog` | 无 | 匿名表单 `POST https://cs-data.qianwenai.com/cli/api.json` | 按个人版与团队版分页，提取 `data.DataV2.data.data.list`，由 Key 目录限定成员 |
| OpenRouter 账号目录 | 站点级 Key 权限目录 | `openrouter-key` | `openrouter-key` | 无 | Bearer `GET https://openrouter.ai/api/v1/models/user?output_modalities=all` | 只取 `data[].id`，空列表清空成员，错误或截断保留原快照 |
| OpenRouter 公开目录 | 供应商站点级公共目录 | `openrouter` | `openrouter-catalog` | 无 | 匿名 `GET https://openrouter.ai/api/v1/models?output_modalities=all`，单页 | `data` 条目。行另带 `canonical_slug`、操作类型、支持的参数、报价与结构化跳过项，不含 UI 文案 |

绑定 API Key 的协议级目录由 `discoverRouteModels` 在账号的族绑定下逐页读取：以真实根地址拼首页路径，先取族固定查询再执行 `transformCatalogQuery`，每页经 `transformCatalogPage` 后转换为条目，按游标续页，最多 100 页、10000 个条目；供应商对某协议不提供目录接口时直接跳过。站点级公共目录由 `createCatalogReader` 返回的带类型读取器读取：同一目录与根地址的并发读取合并，快照同时保留 `models` 与整页级 `data`，支持调用方覆盖 `timeoutMs`，读取失败时按 `allowStale` 返回上次完整快照并标记 `stale`。New API 站点目录的行与整页路径表由模板策略合并进 Key 目录的候选，站点广场经同一读取器直接展示；OpenRouter 公开目录供 `vendor-full` 发现与手动匹配共用，匹配接受 60 秒内的快照。跨厂商型号匹配 `matchOpenRouterModels` 位于 `packages/core/src/model-catalog/openrouter-match.ts`，不进入 `protocols/`。`CatalogReaderPool` 仅复用匿名读取器。站点 Key 读取器在本次凭据回调内创建，授权根地址必须与绑定一致。

千问沿用 `@qianwenai/qianwen-cli@1.15.0` 的控制台网关表单。API 为 `zeldaHttp.dashscopeModel./zelda/api/v1/modelCenter/listTokenPlanModels`。请求的 `Data.input` 指定 `edition`（`PERSONAL`、`TEAM`）、从 1 起的 `pageNo` 和 `pageSize = 100`。网关成功后要求业务层 `code = "200"` 且 `success = true`。订阅业务的成功码仍为 `"SUCCESS"`。同一版本的各页总数须一致，每个 ID 只出现一次。仅明确声明合并规则的目录协议允许跨版本重复 ID。

**实施状态。** 七个目录协议与 `createCatalogReader` 均已落地，产品已移除目录 GET 入口。

### 5.2 错误格式

| 族 | 对外错误体 |
| --- | --- |
| OpenAI | `{ error: detail }` |
| Anthropic | `{ type: "error", error: detail }` |
| Gemini | `{ error: detail }` |

`readErrorType` 只提取候选类型，`formatError` 接收已脱敏的错误详情。默认错误类型按 401、403、404、429 分别映射到 `authentication_error`、`permission_error`、`not_found_error`、`rate_limit_error`，其余 5xx 使用 `api_error`，其他错误使用 `invalid_request_error`。原始上游消息和头集合不进入客户端。

## 6. 认证与版本

标准认证由族配置的 `authentication` 或端点默认值决定。OpenAI 使用 Bearer，Anthropic 使用 `x-api-key`，Gemini 使用 `x-goog-api-key`。族实现只声明版本头与非秘密值，调用方在授权作用域内注入实际密钥。其他族的版本头一律拒绝。Anthropic 的 `anthropic-version` 取绑定值，缺省为 `2023-06-01`，入站声明如有提供必须一致。

## 7. 原生字段编码与校验

`encode` 和 `restore` 共享第 4 节的字段访问函数。前者按协议生成模板，后者仅修改调用方授权还原的字段。处理嵌套对象时保留兄弟键，缺失父对象可创建，已有父值类型不符则拒绝。无修改返回原对象。模型位于路径的端点由 `target` 生成目标，Body 型号端点才比较 `body.model`。

| 端点 | 标准思考语义 |
| --- | --- |
| Chat | 关闭时禁止启用 `thinking` 或传入非 `none` 强度。 |
| Responses | 摘要模式允许 `reasoning.summary = "auto"`。关闭时禁止摘要、非 `none` 强度与推理相关 `include`。 |
| Messages | 摘要模式可写 `thinking: { type: "adaptive", display: "summarized" }`。关闭时禁止启用 `thinking` 及传入 `output_config.effort`。 |
| GenerateContent | 有效档位转大写，摘要模式可附 `includeThoughts: true`。支持推理且关闭时写 `thinkingBudget: 0`。关闭时拒绝开启 `includeThoughts`、正预算或启用档位。 |

`validate` 执行标准字段检查，绑定可以施加更严格的必需值和禁用路径。协议模块不推断某个型号是否支持思考，也不决定本次是否允许补写档位。

## 8. 其他操作与编解码边界

图像、语音、向量、重排、视频、决策和隐藏的 Batch 端点按各自描述符声明参数、媒体类型和结果形态。配置可编辑或所属族可用，不自动授予执行能力。异步任务的状态路径、轮询与结果获取归对应操作实现。

聊天请求与响应保持原生格式。未来 Agent Loop 如需跨协议续写、工具参数转换或规范消息 IR，执行层再确定 `ProtocolCodecRegistry` 的转换方向、可逆性和原生状态归属。当前端点接口不依赖未来事件模型。
