# 请求策略与执行管道

## 1. 职责与实现状态

请求管道接收已核验的绑定、模型事实、调用参数和规则，决定各项变换的顺序、约束与执行次数。调用方负责自己的会话和选型。供应商能力从 [ProviderRegistry](./core-design.md#3-providerregistry) 获取，标准字段与原生动作由[协议族和端点](./protocol-design.md)实现。

[计划编译](../../../../packages/core/src/providers/model-request-rule.ts)、[策略接口](../../../../packages/core/src/providers/model-policy.ts)、[草稿与计划投影](../../../../packages/core/src/providers/model-chat.ts)、[原生请求与出站准备](../../../../packages/core/src/native-proxy/request.ts)、[透明传输](../../../../packages/core/src/native-proxy/transfer.ts)与[受控认证恢复](../../../../packages/core/src/refresh-coordinator.ts)均已实现，并经[协议注册表](../../../../packages/core/src/protocols/registry.ts)调用独立的端点与目录实现。[原生代理重构专项](../../../graph-agent/native-proxy-refactor/implementation-plan.md)已完成。

## 2. 计划、草稿与内部快照

```ts
/** 协议编码前的请求意图计划：生成路径与原生只读校验共用同一份 constraints */
export interface EncodedServerTools {
  names: string[];
  fields: Record<string, JsonValue>;
}

export interface ChatPlanExtension {
  readonly thinkingActive: boolean;
  readonly suppressEffortField?: boolean;
  readonly suppressSummaryRequest?: boolean;
  readonly serverTools?: readonly string[];
}

export interface RequestPlan {
  readonly localModelId: string;
  readonly upstreamModelId: string;
  readonly parameters: ModelParameters;
  readonly chat?: ChatPlanExtension;
  readonly consumedParameters: readonly ("effort" | "window")[];
  readonly outputLimitField?: "max_tokens" | "max_completion_tokens";
  readonly constraints: {
    readonly requiredFields: Record<string, JsonValue>;
    readonly forbiddenFields: readonly string[];
    readonly requiredNonEmptyStrings?: readonly string[];
    readonly requiredArrayItems?: Record<string, readonly JsonValue[]>;
  };
  readonly warnings: readonly { code: string; message: string }[];
}

/** 协议编码后的原生请求草稿：用于注入厂商专属 Body 字段、扩展头与查询参数 */
export interface ProtocolRequestDraft {
  readonly relativePath: string;
  readonly body: Record<string, JsonValue>;
  readonly headers: Record<string, string>;
  readonly query: Record<string, string>;
}
```

`PreparedNativePlan` 包含 `RequestPlan`、端点、绑定标识、非秘密的有效规则头和固定查询项。绑定标识覆盖端点与族修订、根地址、协议版本和族配置，使用既有绑定修订函数。仅保存校验与出站所需的数据，排除凭据信封、认证头、请求内容和预览占位头。内部计划与 DTO 分别投影，严禁通过对象展开把计划返回前端。配置预览和兼容单轮发送沿用原有 API。

计划内的 `constraints` 使用字段路径表达最终约束。草稿保留原生格式，允许策略增加合法的非秘密字段。公开预览只投影声明的字段，不能携带内部 `ruleHeaders`、授权上下文或可执行函数。

## 3. 供应商与模型策略

Core 按[绑定规则](./core-design.md#35-接入点与模板策略解析)解析策略。各接入点的实现文件见[供应商接入清单](./provider-catalog.md)。公共代码只负责按顺序执行变换，禁止按域名、型号前缀或供应商身份插入特殊分支。账号和凭据归属、修订及取消属于公共校验。

### 3.1 策略接口

```ts
/**
 * Core 内部策略接口：每项能力均为扁平的 (current, context) => next 回调，
 * 支持单策略独立运行，也支持多策略经 applyPolicyChain 按顺序链式组合。
 */
export interface ProviderOfferingModelPolicy {
  readonly offeringId: string;
  /** 静态路由配置（供连接表单投影与服务端校验） */
  readonly routeConfig?: OfferingRouteConfig;
  readonly discovery?: CatalogDiscoverySpec;
  readonly requiresEndpointDeclaration?: boolean;
  readonly catalogMode?: "native" | "vendor" | "none";
  readonly discoverableProtocols?: readonly EndpointProtocol[];
  readonly credentialSecretKey?: "apiKey" | "accessToken";

  /** 1. 模型基础事实与聊天可用性 */
  transformModelFacts?: PolicyTransform<Partial<ModelFacts>, ModelFactsContext>;
  transformChatAvailability?: PolicyTransform<ActionAvailability, ChatAvailabilityContext>;

  /** 2. 目录查询参数、单页解析与候选列表加工/端点过滤 */
  transformCatalogQuery?: PolicyTransform<Record<string, string>, CatalogQueryContext>;
  transformCatalogPage?: PolicyTransform<CatalogPage, CatalogPageContext>;
  transformCatalogCandidates?: AsyncPolicyTransform<DiscoveredModel[], CatalogCandidatesContext>;

  /** 3. 请求计划（参数/思考强度/上游模型名映射/约束）与协议请求草稿 */
  encodeServerTools?: (
    names: ReadonlySet<string>,
    context: ProtocolRequestContext,
  ) => EncodedServerTools | undefined;
  transformRequestPlan?: PolicyTransform<RequestPlan, RequestPlanContext>;
  transformProtocolRequest?: PolicyTransform<ProtocolRequestDraft, ProtocolRequestContext>;

  /** 4. 出站认证头（仅在凭据回调作用域内调用） */
  transformAuthHeaders?: PolicyTransform<Record<string, string>, AuthHeadersContext>;

  /** 5. 单轮响应计量补充 */
  transformUsage?: PolicyTransform<ModelChatUsage, UsageTransformContext>;
}
```

### 3.2 显式组合

```ts
/** 通用同步/异步变换回调：注入待修改值与只读上下文，返回调整后的新值 */
export type PolicyTransform<TValue, TContext> = (current: TValue, context: TContext) => TValue;
export type AsyncPolicyTransform<TValue, TContext> = (
  current: TValue,
  context: TContext,
) => TValue | Promise<TValue>;

/** 显式顺序链式执行：调用方决定顺序，每步接收上一步返回值，未声明的回调直接跳过 */
export function applyPolicyChain<TValue, TContext>(
  initial: TValue,
  context: TContext,
  transforms: readonly (PolicyTransform<TValue, TContext> | undefined)[],
): TValue {
  let current = initial;
  for (const transform of transforms) {
    if (transform) current = transform(current, context);
  }
  return current;
}

export async function applyAsyncPolicyChain<TValue, TContext>(
  initial: TValue,
  context: TContext,
  transforms: readonly (AsyncPolicyTransform<TValue, TContext> | undefined)[],
): Promise<TValue> {
  let current = initial;
  for (const transform of transforms) {
    if (transform) current = await transform(current, context);
  }
  return current;
}
```

### 3.3 链式组合示例：Grok 思考强度映射 → New API 目录匹配 → 用户规则

以下示例说明显式传入型号策略时的组合顺序。实际调用只执行绑定解析出的策略和调用方传入的 `extraPolicies`，不会根据型号字符串自动加载其他厂商的实现。

```ts
// 例如：通过 New API 中转站调用 Grok 型号，同时叠加用户自定义规则
const plan = applyPolicyChain(basePlan, planContext, [
  applyUserRuleDefaults,                    // 1. 填充 requestRule.defaults（思考关闭时跳过 effort）
  grokModelPolicy.transformRequestPlan,     // 2. 校验/补齐 Grok 思考强度与思考约束
  newApiTemplatePolicy.transformRequestPlan, // 3. 结合 New API 目录匹配映射真实上游模型名
  applyUserAliasesAndTemplate,              // 4. 应用用户 aliases / modelTemplate 与 consumedParameters
]);
```

每步只变换负责的字段，不修改共享状态。

- **直连 Grok Build**：链为 `[applyUserRuleDefaults, grokBuildPolicy.transformRequestPlan, applyUserAliasesAndTemplate]`；
- **New API 中转站访问 Grok 型号**：链中先执行 Grok 思考强度映射，再由 New API 模板根据站点目录映射真实上游模型名称；
- **绑定内置 DeepSeek 接入点**：链为 `[applyUserRuleDefaults, deepSeekModelPolicy.transformRequestPlan, applyUserAliasesAndTemplate]`。

## 4. 固定四步管道

```mermaid
flowchart TD
  IN["已核验的绑定快照<br/>route · familyPolicy · requestRule · modelFacts · modelParameters"] --> S1["Step 1 · 基础计划与门控<br/>buildBaseRequestPlan()"]
  S1 --> S2["Step 2 · 计划变换链<br/>applyPolicyChain(plan, ctx, transformRequestPlan[])"]
  S2 --> S3["Step 3 · 协议编码 + 草稿变换链<br/>encodeProtocolDraft() → applyPolicyChain(draft, ctx, transformProtocolRequest[])"]
  S3 -->|配置预览| PV["Step 4a · 脱敏预览<br/>示例消息 + 占位头（本地/内置路由零凭据读取）"]
  S3 -->|Core 单轮发送| SG["Step 4b · 每次尝试执行认证头链<br/>applyPolicyChain(headers, ctx, transformAuthHeaders[]) → 发送"]
  S3 --> PREP["Chat 准备 · 返回脱敏模板<br/>服务端保存计划与一次性上下文"]
  PREP -->|原生 POST| NV["Step 4c · 复核绑定、还原目标、只读校验"]
  NV -->|校验通过| SN["按尝试授权并转发原生请求"]
```

| 步骤 | 输入与输出 | 执行规则 |
| --- | --- | --- |
| 1. 基础计划 | 本地型号、事实、参数 → 初始 `RequestPlan` | `buildBaseRequestPlan` 在明确关闭思考或型号为 `reasoningMode: "none"` 时置 `chat.thinkingActive = false`，清空强度，后续默认值不能重新开启。 |
| 2. 计划变换 | 初始计划 → 最终计划 | `applyUserRuleDefaults` → 适用型号策略 → 接入点或模板的 `transformRequestPlan` → `applyUserAliasesAndTemplate`。固定上游型号、有效参数、已消费参数、输出字段、抑制标志和约束。 |
| 3. 协议编码与草稿变换 | 最终计划、消息、可选系统提示词 → `ProtocolRequestDraft` | 按计划解析生效工具，取得系统提示词。`encodeProtocolDraft` 按端点编码，执行同序的 `transformProtocolRequest` 链与 `applyUserExtensions`，绑定工具字段后校验草稿。 |
| 4. 出口分流 | 草稿或原生输入 → 预览或调用结果 | 配置预览代入示例消息并脱敏。宿主生成以实际消息编码后授权发送。原生准备返回模板并保留计划，消费时按第 6 节还原与校验，跳过第 1–3 步。 |

## 5. 声明式请求规则

`resolveEffectiveModelRule` 在本地型号上选择端点规则和 `byModel` 覆写。保存时按供应商、接入点、操作和型号校验范围，调用时复核实际绑定。别名精确匹配，只改变上游名。模板只允许 `model`、`effort`、`windowLabel` 等已登记变量，禁止脚本。标记已消费的强度与窗口参数，编码器跳过已消费项。未消费的本地上下文窗口不写成上游字段，并产生提示。

Body 按族 → 端点 → 型号合并，普通对象递归合并，数组整项替换。先解析规则层次内的覆盖关系，再与编码器、供应商已设置的字段比较。保留键、同优先级歧义、类型冲突和改写受保护字段返回字段级 `validation`。头名按大小写无关方式处理，禁止规则覆盖固定族头。目录读取不应用推理 Body。

| 对象 | 校验规则 |
| --- | --- |
| `ModelRequestRule.body` 保留键校验 | 仅在**顶层**拒绝协议保留键（`model`、`messages`、`input`、`prompt`、`system`、`instructions`、`tools`、`tool_choice`、`stream`、`stream_options`、`max_tokens`、`max_output_tokens`、`max_completion_tokens`、`reasoning`、`reasoning_effort`、`thinking`、`output_config`、`store`）与原型污染键；嵌套对象只拒绝原型污染键与超深/超大载荷。 |
| `ModelRequestRule.targets` 约束 | 仅在使用 `modelTemplate` 动态拼接上游型号时要求 `targets` 白名单；纯静态 `aliases` 允许省略 `targets`（仍检查无环与标识符格式）。 |
| `ProtocolFamilyPolicy.headers` 校验 | 采用明确**禁止头黑名单**：拒绝认证头（`authorization`、`x-api-key`、`x-goog-api-key`、`proxy-authorization`）、逐跳与宿主控制头（`host`、`cookie`、`set-cookie`、`content-length`、`transfer-encoding`、`connection`、`keep-alive`、`upgrade`、`te`、`trailer`、`proxy-connection`）、内部控制头前缀（`x-graphagent-*`）及含换行/凭据特征的值；允许 `x-idempotency-key`、`x-cache-key`、`http-referer` 等常规业务头。 |

**端到端例子。** 同一账号在所绑定的 offering 启用 OpenAI 和 Anthropic 两个族，根地址分别为 `https://gw.example/team/openai/v1/` 和 `https://gw.example/team/claude/v1/`。OpenAI 族目录返回 `vendor/atlas-pro-high-128k`，Anthropic 族目录返回 `atlas-pro`。在配置预览或宿主主动编译的 Chat 请求中，用户显式登记别名 `work-pro → atlas-pro` 和模板 `vendor/{model}-{effort}-{windowLabel}`，选择 `high` 与 `128k` 后得到 OpenAI 族根地址下的 `chat/completions` 及完整上游 ID。Chat 的操作规则保留在该端点；同一族的公共头和适用的查询项也用于该族目录。修改一族的通用参数仅影响该族；轮换此账号的 Key 会使所有引用该 Key 的族绑定失效。

对于 Azure 风格路由，部署名可作为手工目标，特定 API 的非秘密查询参数与预览头可以在对应操作上配置，认证通过 `api-key` 或该路由支持的其他绑定注入。需要不同部署路径形状时由受支持的协议实现提供分段编码的路径模板，用户输入不直接成为 URL 路径模板。

## 6. 原生目标还原和只读校验

生成路径负责构造完整草稿，原生路径只还原计划允许的型号和强度。两条路径共用 `RequestPlan.constraints`，不重放草稿变换、不拿整份模板与用户消息做深比较。

1. 先核实入口协议与准备上下文一致。将解析出的型号与 `plan.localModelId`、`plan.upstreamModelId` 精确比较，两者均不匹配时返回 `validation`。Body 型号需要转换时只替换该字段。路径型号始终由 `target` 使用上游 ID 重建。
2. 计划启用思考、未抑制、未被模板消费且存在有效档位时，缺失则补齐，匹配则保留，不同则拒绝。缺失父对象可创建，已有父值类型错误则拒绝，禁止覆盖原生兄弟字段。
3. 关闭、未设档位、抑制或模板消费时不补强度。模板已消费时拒绝重复强度。策略在 `requiredFields` 声明的关闭值必须存在且值相同，见 [DeepSeek 策略](./core-design.md#46-deepseek-内置-api-key-绑定)。其余未授权的强度拒绝。策略同时要求和禁止同一路径时在准备阶段报错。
4. `validateNativeBody` 检查禁用路径、必需值深比较、非空字符串和数组必含项，再调用端点的 `validate` 核对 Body 型号与标准思考字段。端点校验细节见[协议字段规则](./protocol-design.md#7-原生字段编码与校验)。生成的草稿与还原后的请求共用该校验器，校验器本身不写字段。
5. `restore` 未修改时返回原对象，沿用原字节和空白。需要还原时仅复制沿途对象，整包编码一次并复核大小。未知扩展、签名、已校验的工具、消息与采样值按原结构保留。仅改变路径、查询或请求头时不重编码 Body。

[工具声明约束](../../../../packages/core/src/providers/model-server-tools.ts)仅在宿主传入 `ModelChatOptions.serverTools` 时生效。自动项只登记原名，需声明项由接入点的 `encodeServerTools` 根据最终计划选出。`systemPrompt` 可传正文或组合回调，回调只接收生效原名与计划参数。协议编码和工具约束共用本次选择结果。需要包裹系统槽位的工具声明可延迟到草稿变换完成后生成字段。

生成的字段进入 `requiredFields`，未声明的工具开关和选择字段进入 `forbiddenFields`。空列表禁止客户端额外添加声明，不约束模型服务自行提供的工具。独立调用未传此选项时保留原生透传行为。

## 7. 调用级与尝试级执行契约

`compileModelRequestPlan` 只为可执行聊天端点生成 `chat` 扩展。非聊天适配通过 `prepareNativeOperation` 复用型号映射、约束检查与绑定复核。JSON 和 multipart 主体在授权前编码，上传上限为 32 MiB，聊天入站仍限 4 MiB。协议声明允许的请求编码和响应 MIME 类型。

`transferNative` 按 `NativeDispatch` 的方法、相对路径、查询、非秘密头和主体发起一次请求。每次复核路由并重新授权，首次 401 的恢复沿用 `nativeAuthRecovery`。响应累计上限 8 MiB，默认空闲超时 180 秒。JSON 完整校验后发布，SSE 与声明的二进制流按下游需求读取，跨分块检查凭据回显，直到流结束或取消才释放本次授权。`runNativeTask` 用独立请求提交、查询状态和读取结果，调用方指定轮询间隔、次数上限和取消信号，等待期间不持有凭据。

一次调用包含一次准备和对该结果的消费。一次尝试对应一次实际 HTTP 出站。预览调用没有出站尝试。认证恢复可以产生第二次尝试，不能改变已选择的目标或参数。

| 环节 | 归属层级 | 执行次数 | 输入与回调链产出 | 失败与副作用语义 |
| --- | --- | --- | --- | --- |
| 1. 绑定与上下文核验 | 调用方 | 准备时核验，消费和出站时复核 | 核验 调用上下文、账号可见性、启用状态、设置修订与绑定修订，从 `ProviderRegistry` 装配本次显式策略链。 | 初次核验失败时零凭据读取、零出站。后续复核失败时停止发送或中止在途流。 |
| 2. 准备计划与草稿（Step 1–3） | Core 纯函数 + 策略回调链 | 每调用 **最多 1 次** | 运行 `buildBaseRequestPlan` → `transformRequestPlan` 链得到 `RequestPlan`。原生输入按第 6 节执行。模板准备、生成与预览路径继续运行 `encodeProtocolDraft` → `transformProtocolRequest` 链得到 `ProtocolRequestDraft`。 | 纯计算，无 I/O、不接触凭据；每个回调不得修改输入对象。校验失败返回字段级 `validation` 错误并阻止出站。本地可解路由零凭据读取，历史 v2 路由见第 7.2 节。 |
| 3. 取凭据与认证头链 | 宿主凭据回调 + `transformAuthHeaders` 链 | 每次尝试 1 次 | 在 `withModelCredential` 内取当前凭据，以协议标准头为起点执行 `transformAuthHeaders` 链。认证结果覆盖同名普通头，固定查询独立合入本次 URL。 | 认证失败（401）且该 offering 支持主动刷新（如 OAuth 订阅）时，**仅在尚未开流且未发布响应前**刷新凭据并重试第 2 次尝试；普通 API Key 401 直接失败，零刷新。重试复用环节 2 的计划与草稿，不重复编译。 |
| 4. 发送与响应检查 | Core 与宿主出站端口 | 每次尝试 1 次 | 禁用自动重定向（`redirect: "manual"`），携带合并取消信号（请求取消 + 绑定失效 + 超时）。检查 HTTP 状态码、媒体类型、大小上限与轻量凭据防回显滑窗。 | 非 2xx 映射为脱敏协议错误，原始上游错误体不离开宿主。开流后遇到网络中断、取消或撤权，保留客户端已收到的可见内容并终止流，不重放请求。 |
| 5. 单轮响应计量 | Core `transformUsage` 链 | 单轮响应完成时 1 次 | 从响应提取用量和实付信息，策略可补充用量。 | 原生透明转发跳过计量。 |
| 6. 统一收尾 | Core 与宿主 | 每次尝试及每次调用分别收尾 | Core 释放本次尝试的流读取器和超时器，宿主解除调用的绑定监听。 | 正常完成、报错、撤权与用户取消竞争时保证幂等，清理只执行一次。 |

每次尝试都从已核验的真实根地址构造新 URL 和 Headers，使用 `modelAuthorization` 检查归属。协议、修订、根地址、版本或族配置与准备依据不一致时终止调用。禁止在新绑定上重放。旧加密路由若支持主动刷新，用 `beforeRefresh` 提前完成同一准备动作，回调复用成功结果。

### 7.1 原生调用的恢复条件

仅允许首次出站明确收到 401、账号支持刷新、尚未发布响应且调用仍有效时，由 `RefreshCoordinator` 负责一次恢复。其余错误不得触发认证重试。第二次尝试复用目标和字节，重新获取授权。入口和传输层均不另设重试循环。目标实现为 `withModelCredential` 增加可选的重试判定 `options.retryOn`，检查受控上游错误类型、状态码、发布标记和取消信号。该判定由 Core 的 `nativeAuthRecovery` 提供，宿主只传递发布和取消状态。凭据归属失败等本地 `authentication` 不得触发恢复。其他调用方沿用原有判定。

### 7.2 安全与隔离

1. **凭据不进入纯策略回调**：`transformModelFacts`、`transformChatAvailability`、`transformCatalogQuery`、`transformCatalogPage`、`transformRequestPlan`、`transformProtocolRequest` 与 `validateNativeBody` 均不接收 `CredentialEnvelope` 或密钥字符串；真实认证头生成、凭据刷新和防回显检查只在授权作用域内使用解密材料。
2. **预览默认零凭据读取**：内置供应商与本地自定义供应商的路由均不存储在加密凭据内，`previewRequest` 无需读取凭据即可生成预览；只有历史 v2 兼容连接在迁移前仍需读取旧加密路由。
3. **不可变返回与确定性取消**：所有策略回调不得原地修改共享配置或模型事实对象；账号撤权、换 Key、改绑或切换凭据后端立即通过 `AbortSignal` 中止在途尝试并丢弃迟到结果。

## 8. 目录策略与计量

管理目录由[发现模式](./core-design.md#模型目录与发现模式)确定来源。页形状、续页游标与条目转换由[目录协议](./protocol-design.md#5-目录协议与错误格式)提供。按族参数调用 `transformCatalogQuery`，逐页调用 `transformCatalogPage`，收齐并去重后才运行 `transformCatalogCandidates` 或按明细投影。目录只经这条路径读取，不设原生代理入口。

兼容单轮发送在完成响应解码后提取标准用量，按策略顺序执行 `transformUsage`。公开结果只携带允许展示的正文、用量和安全回执字段。原生响应流不参与这条解码链。

## 9. 设计取舍与参考实现

此前曾参考六个上游项目构想过一套包含 19 个生命周期阶段、同阶段 `before/after` 拓扑排序、JSON Pointer 写入所有权表、洋葱圈 `aroundSend` 与动态私有阶段的通用 Hook 总线。结合最初评审时的实现规模（3 条聊天协议 + 9 家内置供应商 + 2 种自定义模板），该方案存在三个直接问题：

1. **抽象层次远超真实需求**：当时没有第三方动态插件，也没有跨多贡献竞争修改同一 Body 路径的场景；引入拓扑排序与运行时路径所有权仲裁只会制造难以追踪的隐式控制流。
2. **生成与原生校验容易分裂**：把一次供应商差异拆成多个松散钩子和 `privateState` 袋子，反而让同一个字段的“写入”和“校验”失去单一事实源。
3. **响应透传与钩子语义冲突**：原生试聊代理按原字节转发 SSE/JSON，前端原生读取器直接消费原协议字段；在后端定义模糊的 `observeFrame` 注入公开思考字段既不改写转发字节，又无法直接驱动前端。

因此，Core 明确选择**同构链式回调（`(current, context) => next`）+ 固定 4 步管道**：每个能力槽都是接收待修改对象并返回新对象的普通纯函数（或异步函数），由调用方按显式顺序传入 `applyPolicyChain` / `applyAsyncPolicyChain` 依次执行。例如通过 New API 接入 Grok 型号时，可先执行 Grok 的思考强度映射回调，再执行 New API 目录匹配回调得到真实上游模型名，无需任何插件总线或优先级魔法。

| 参考项目 | 源码机制 | 本项目的明确取舍 |
| --- | --- | --- |
| OmniRoute | 执行器注册表按绑定取实现，错误准入直接终止。[执行器注册表](../../../../references/omniroute/open-sse/executors/registry.ts#L40-L63) | **采用**“启动校验 + 按绑定解析策略”；**不采用**优先级阻塞插件链。 |
| New API | 生成路径在参数覆盖后应用供应商最终调整，透传路径只做只读检查。[Responses 调用顺序](../../../../references/new-api/relay/responses_request.go#L48-L97) | **采用**“生成路径编码 + 原生路径只读校验”共享同一 `RequestPlan.constraints`；**不采用**通用请求插件计划器。 |
| OpenClaw | 供应商分别提供推理输出模式、额外参数与传输参数。[供应商契约](../../../../references/openclaw/src/plugins/provider-plugin.types.ts#L289-L332) | **采用**扁平、同构的可选变换回调（`transformModelFacts`、`transformRequestPlan`、`transformProtocolRequest`、`transformAuthHeaders`）；**不采用**动态流包装器嵌套。 |
| Hermes Agent | 区分对话轮、模型调用与网络出站尝试。[供应商接口](../../../../references/hermes-agent/providers/base.py#L95-L132) | **采用**“调用级准备一次、尝试级授权每次”的边界划分；对话轮上下文留归 GraphAgent 未来 Loop，不提前塞入 Core 钩子。 |
| DeepSeek Harness | 请求准备阶段固定版本快照；上游响应成功后确认效果并消费 SSE。[适配器接收](../../../../references/deepseek-harness/packages/llm/llm-deepseek/src/adapter.ts#L133-L149) | **采用**“调用开始固定策略与绑定修订、仅在开流前允许认证重试”；**不采用**运行时动态扩展注册表。 |
| ZCode | 合并模型参数补丁时检测路径冲突。[路径冲突](../../../../references/zcode/packages/model-option-map/src/merge-patch.ts#L13-L57) | **采用**显式顺序链式变换加顶层保留键检查；**不采用**通用 JSON Pointer 所有权引擎。 |

参考仓库的核对版本见[参考源码映射](../../../graph-agent/reference-code-map.md#1-核对版本)。

未来若新增视频异步任务提交/轮询或地区签名中转站，按需在对应协议族执行器中显式新增步骤或扩展 `transformAuthHeaders` 的只读上下文（如传入请求摘要与时间戳），不为此预埋空壳通用阶段。
