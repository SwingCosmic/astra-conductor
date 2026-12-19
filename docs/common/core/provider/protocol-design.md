# API 协议族与端点实现设计

本文定义标准协议在字节、路径、请求字段和响应结构上的约定。协议实现接收已解析的请求计划与路由，不选择账号、推断供应商或持有凭据。端点描述和四个聊天端点已具备实现，第 3 节的独立模块与静态索引为待迁移的目标结构。

## 1. API 协议与路由声明

**公共契约使用 `ProtocolFamily`（字段 `protocolFamily`）与 `EndpointProtocol`（字段 `protocol`）。** 固定代码枚举不以 `Id` 结尾。同一套 API 的入口、认证和目录规则提升到协议族级，明细协议继续区分实际调用。[当前端点码表](../../../../packages/contract/src/common/dto/model-endpoint.ts) · [公共契约](../../contract/common-api.md#21-协议族与明细协议枚举)

| 枚举或绑定 | 职责 | 例子 |
| --- | --- | --- |
| `protocolFamily` (`ProtocolFamily`) | 稳定的协议族枚举。族描述符声明原生版本路径、可选的模型目录方法及分页方言。 | `openai`、`anthropic`、`gemini`、`grok-video`、`cohere`、`jev`。前三个族声明原生目录；`grok-video` 与 `jev` 是只含一个业务端点的专用族，分别对应视频生成与决策。音乐与图像识别尚未登记明细端点，型号按类型归档。OpenAI 族已登记隐藏端点 `openai-batch`；其他族的批处理端点按同一规则补登。[结果返回方式与批处理](./model-type-governance/design.md#结果返回方式与批处理) |
| `protocol` (`EndpointProtocol`) | 明确属于某个族的明细端点协议枚举，声明方法、相对路径、输入输出及适用操作。族归属通过注册表查找。 | `openai-chat`、`openai-responses` 都属于 `openai`，`anthropic-messages` 属于 `anthropic`。 |
| 路由的 `relativePath` | 覆盖明细端点的默认相对路径，仅描述带 `pathOverridable` 的端点接受；省略时取端点描述的 `relativePath`。 | `jev-decision` 默认 `systemone`；兼容站点可填 `decisions`，版本前缀写在根地址里。[Jev 兼容站点](./model-catalog-adaptation/design.md#41-协议端点显式声明模型类型) |
| 族配置 | 同一 `providerId + protocolFamily` 维护认证机制和公共附加参数。offering 提供该族的 API 根地址及可用明细协议，调用时按获准账号和活动后端取得密钥与有效配置。 | 一个中转供应商可同时发布 OpenAI 和 Anthropic 两个族；同一族也可由其他供应商独立提供。 |

**默认明细只用于专用单端点族。** 族描述符可显式指定唯一业务协议 `defaultProtocol`。此时调用方提供 `protocolFamily`，省略的 `protocol` 与显式 `null` 等价；宿主解析出真实协议后执行与持久化。模型列表和同一操作的状态查询不参与端点计数。通用 LLM 的 Chat、Responses、Messages、GenerateContent 选择始终显式，即使 offering 只启用了其中一个端点或完全没有目录接口。[输入与默认路由规则](../../contract/common-api.md#专用单端点族的默认选择)

## 2. 路径与协议描述符

根地址包含版本和可选网关前缀。端点描述符提供 `method`、`relativePath`、`modelIdLocation`、`bodyEncodings`、`authentication`、`operation` 和结果形态。仅允许相对路径，不接受绝对地址、跳转段或任意下一页 URL。路径变量逐段编码，查询项单独附加。族描述符的 `nativeVersionPath` 用于本地入口声明，不重复追加到上游根地址。

同一 OpenAI 族的目录 GET、Chat POST 和 Responses POST 共用认证和适用的族参数。GET 不合并请求体。协议族只表示格式，访问权由调用方核验。

## 3. 协议实现与静态注册

```text
packages/core/src/
  protocols/
    types.ts                    协议接口与无凭据的输入输出
    registry.ts                 只读索引、描述符一致性检查
    openai/
      family.ts                 同族目录、错误与版本规则
      chat.ts                   Chat Completions
      responses.ts              Responses
    anthropic/
      family.ts
      messages.ts
    gemini/
      family.ts
      generate-content.ts
```

```mermaid
flowchart LR
  D["公共端点描述符"] --> R["只读协议索引"]
  E["端点实现"] --> R
  F["协议族实现"] --> R
  R -->|protocol| C["编码、解析、目标还原和校验"]
  R -->|protocolFamily| H["目录页、版本与错误格式"]
```

- `registry.ts` 显式导入实现，以 `protocol` 和 `family` 分别建立只读索引。族归属由 `modelEndpointDescriptor(protocol).protocolFamily` 推导，不在应用维护第二张对应表。两个 OpenAI 端点共享一份族实现。按需复用普通函数，避免为每个供应商复制端点类。
- 构造时拒绝重复键、未知描述符、缺失族实现、描述符不满足聊天 POST 和 JSON 编码的端点、声明原生目录却缺少目录规则的族。协议模块只引用类型和基础函数，禁止反向导入注册表或上层编排模块。

只为已实现的操作注册处理器。找不到实现时报告能力不可用，禁止按域名、模型名或请求体形状改选其他端点。新增端点时先登记公共描述符与对应实现，再由需要它的产品显式开放入口。

### 3.1 明细端点与协议族接口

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
  readonly catalog?: {
    readonly pageKeys: readonly string[];
    readonly cursorKey: string;
    validatePage(value: unknown): void;
  };
  readErrorType(value: unknown): string | undefined;
  formatError(detail: SafeErrorDetail): JsonValue;
}
```

`EncodeInput` 包含路由、事实、消息和可选系统提示词。`encode` 复用 `target` 构造草稿路径，标准路径和参数位置只维护一处。`NativeTarget` 只提供相对路径及协议动作必需的查询项，根地址始终从已授权路由取得。`SafeErrorDetail` 只有经过筛选的 `type`、`message`。公共入口把 `parse` 返回的两个必填值与端点、原生对象、字节和版本声明合成 `ParsedNativeChat`，后续流程不再猜测型号或流式开关来自哪个位置。请求带有其他族登记的版本头时在入口返回 400。`nativeDisable` 供计划编译判断策略是否已要求原生关闭思考，避免提示与端点实际写入的字段脱节。该对象没有规范消息、工具或响应事件模型。

## 4. 标准聊天端点

| 端点模块 | 入站解析与形状 | 模型与动作 | 编码和目标还原共用的强度位置 |
| --- | --- | --- | --- |
| `openai/chat.ts` | `messages` 数组，系统提示放首条 system 消息 | Body 的 `model`、`stream`，固定 `chat/completions` | `reasoning_effort` |
| `openai/responses.ts` | `input` 为字符串或数组，系统提示写 `instructions` | Body 的 `model`、`stream`，固定 `responses` | `reasoning.effort`，保留同层 `summary` |
| `anthropic/messages.ts` | `messages` 数组，系统提示写 `system`，`max_tokens` 依次取请求预算、模型最大输出、65536 | Body 的 `model`、`stream`，固定 `messages` | `output_config.effort` |
| `gemini/generate-content.ts` | `contents` 数组，系统提示写 `systemInstruction.parts`，拒绝 Body 的 `stream` | 路径中的型号和动作，非流式无查询，流式仅 `alt=sse` | `generationConfig.thinkingConfig.thinkingLevel`，档位大写，保留同层 `includeThoughts` |

前三个端点复用同一函数，要求非空字符串 `model`，可选 `stream` 只能为布尔值，缺省为 `false`，拒绝客户端查询项。Gemini 读取路由传入的已解码参数 `modelAction`，只识别非空型号后的 `:generateContent` 与 `:streamGenerateContent`，不再次解码。上游型号用 `encodeURIComponent` 作为单段代入描述符模板，流式切换动作并设置唯一的 `alt=sse`。流式动作在绑定查询上用 `set` 设置 `alt=sse`，覆盖同名绑定值。不拼接入站 URL。模板不生成 Body 的 `model`，调用方附加的同名字段不参与路由选择。

Chat 的输出预算使用计划选定的 `max_tokens` 或默认 `max_completion_tokens`。Responses 使用 `max_output_tokens`，默认 `store: false`。Gemini 将预算和采样项写入 `generationConfig`。除 Messages 外，未配置预算时省略输出上限。前三个端点的采样项为 `temperature` 和 `top_p`，Gemini 为 `temperature` 和 `topP`。

## 5. 原生目录与错误格式

| 族 | 可追加的分页键 | 成功单页 JSON 验收 | 对外错误体 |
| --- | --- | --- | --- |
| OpenAI | `after`、`limit` | `data` 为数组，`object` 缺省或为 `"list"` | `{ error: detail }` |
| Anthropic | `before_id`、`after_id`、`limit` | `data` 为数组，`has_more` 为布尔值 | `{ type: "error", error: detail }` |
| Gemini | `pageToken`、`pageSize` | `models` 或兼容的 `data` 为数组 | `{ error: detail }` |

族目录从 `catalogPath` 取路径。OpenAI 用 `after` 续页，Anthropic 用 `has_more` 和 `last_id` 决定下一次的 `after_id`，Gemini 将 `nextPageToken` 放入 `pageToken`。单页校验只判断原生结构。管理目录的聚合、型号投影和缓存属于独立流程。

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
