# 供应商模型与请求策略分派设计

**已归档专项，2026-11-20 交付。** 本文由原 `request-dispatch.md` 与 `request-hooks.md` 合并而成，保留完整设计（第 1–7 节）与出站契约（第 8 节）。文中的“当前”、接口、源码路径与执行行为指交付时的状态，后续变化只在长期设计中维护。

| 查找现行规则 | 持续维护的设计 |
| --- | --- |
| 策略组合、四步管道、调用与尝试、扩展点取舍 | [请求策略与执行管道](../../common/core/provider/request-pipeline.md) |
| 供应商注册、接入点及 DeepSeek 映射 | [Core 详细设计](../../common/core/provider/core-design.md#3-providerregistry) · [DeepSeek 绑定](../../common/core/provider/core-design.md#46-deepseek-内置-api-key-绑定) |
| 标准端点与原生字段 | [API 协议族与端点实现](../../common/core/provider/protocol-design.md) |
| 命名、数据兼容与随包预置 | [平台命名规则](../../common/core/provider/design.md#标识命名规则) · [迁移沿革](../../common/core/provider/migration-history.md#6-请求策略与旧库兼容) · [模型数据](../../common/core/provider/model-structure.md#数据文件与更新) |
| 产品代理与传输 | [GraphAgent 原生协议透明代理](../../graph-agent/design/native-proxy.md) |

**结项范围。** 协议族代理、OmniChat 流式试聊、New API 中转站模板、声明式 `ModelRequestRule` 与内置供应商差异已统一收敛至**同构链式回调策略（`ProviderOfferingModelPolicy`）+ 固定 4 步请求管道**，并完成固定枚举命名规范重构、DeepSeek 完整接入、数据与校验精简，以及随包模型预置直读与 SQLite v5 迁移。[扩展点取舍与出站契约](#8-请求管道的扩展点取舍与出站契约) · [2026-11 专项重构实施与完成状态](./implementation-plan.md)

## 1. 重构前的现状问题

重构前，供应商差异与请求校验以硬编码分支和碎片文件散落在 Core、契约包、共用表单与 GraphAgent 服务端：

| 问题类别 | 重构前落点 | 存在的问题与交叉影响 |
| --- | --- | --- |
| 空壳 Facet 与碎片化文件 | `contributions.ts`、`registry.ts` 与 6 个碎片文件（`model-destination.ts`、`native-model-policy.ts`、`codex/chat-profile.ts`、`grok-build/chat-profile.ts`、`grok-build/model-profile.ts`、`deepseek/profile.ts`） | `contributions.ts` 给所有供应商贴上同一套通用包装函数，再在公共函数内写 `if (account.provider === ...)`；修改一家供应商需同步改动 7–9 处。 |
| 公共契约与共用 UI 泄漏 DeepSeek 特判 | `contract/common/dto/connection.ts`、`ConnectionDialog.vue`、`provider-application-service.ts`、`model-routes.ts` | `contract/common` 硬编码 `deepSeekDefaultRoutes` 和 `if (deepSeek)`；两产品共用的 `ConnectionDialog.vue` 硬编码 DeepSeek 复选框；自定义路由按 `deepseek.routes.<keyRevision>` 写入只增不删的设置键；默认路由比对忽略 `requestRule` 导致官方地址附加规则被丢弃。 |
| 单条试聊消息触发 3 次编译 | `TestChatPage.vue`、`model-service.ts`、`chat-service.ts` | 页面先请求预览（服务端为此解密凭据并编译第 1 次），发起原生代理后 `beforeRefresh` 与主回调又各自重复编译与校验。 |
| 事实、发现与回执分散硬编码 | `model-discovery.ts`、`model-chat.ts`、`model-chat-receipt.ts`、`model-resolution.ts` | 公共发现与解析混入 Codex / Grok / New API / DeepSeek / Claude 分支；对话与代理直接硬编码 OpenRouter 回执调用。 |
| 过度防御校验、预置重复落库与枚举误用 `xxxId` | `model-endpoint.ts`、`model-request-rule.ts`、`native-proxy-routes.ts`、`native-proxy-body.ts`、`model-repository.ts` | 固定协议与操作枚举误用 `protocolRouteId` / `protocolFamilyId` / `operationId` / `profileId` / `vendorId` / `planId`；`reserved` 正则递归误杀嵌套扩展键；`parseFamilyPolicy` 封杀 `x-idempotency-key` 等合法头；纯别名强制填 `targets`；原生代理限 64 KB 且手写正则扫描 JSON 重复键；`SecretGuard` 逐帧全树 DFS 并复制三协议字段名；`previewRequest` 泄漏 `ruleHeaders`；随包预置 JSON 被复制进 SQLite 导致版本升级滞后。 |

**公共层与策略层的边界。** 凭据归属核验（`account.provider === envelope.provider`）、按 `protocol` 分派标准协议格式与错误壳、绑定修订校验和取消/超时管理归公共层。按供应商、接入点、模板、主机名或型号前缀决定请求、目录与计量行为，全部收拢到策略回调。

## 2. 目标架构：同构链式回调与 `ProviderOfferingModelPolicy`

**核心决定：用统一的 `(current, context) => next` 普通回调取代多阶段动态钩子引擎。** Core 不引入拓扑排序、JSON Pointer 所有权表或动态私有阶段。`ProviderOfferingModelPolicy` 上的每一项行为能力都抽离为扁平的普通回调方法：**接收待修改参数与只读上下文，调整后返回新值**。多个策略通过极简顺序函数 `applyPolicyChain` / `applyAsyncPolicyChain` 显式链式组合，既零魔法又天然支持跨层叠加（例如先执行 Grok 思考强度映射，再执行 New API 模型目录匹配映射得到真实上游模型名，最后叠加用户 `requestRule`）。

```mermaid
flowchart LR
  C["providers/各供应商与模板目录<br/>Descriptor + ModelPolicy"] --> L["Core 单一贡献清单<br/>contributions.ts"]
  L --> D["公开描述快照<br/>含 offering.routeConfig"]
  L --> R["唯一 ProviderRegistry<br/>按 (providerId, offeringId, templateKind) 索引"]
  D --> UI["两产品共用 ConnectionDialog<br/>数据驱动，无厂商特判"]
  B["已核验的账号、offering<br/>本地模板与路由配置"] --> R
  R --> CHAIN["显式策略链<br/>[型号/厂商策略?, 接入点或模板策略, 用户规则回调]"]
  CHAIN --> PIPE["固定 4 步管道 · applyPolicyChain<br/>Plan 链 → 协议编码 → Draft 链 → 预览/发送/原生校验"]
  CHAIN --> CAT["目录链 · applyAsyncPolicyChain<br/>Query 链 → Page 链 → Candidates 链"]
  CHAIN --> MET["计量与回执链<br/>Usage 链 → Receipt 链"]
```

### 2.1 同构回调与链式组合工具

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

### 2.2 `ProviderOfferingModelPolicy` 接口定义

下列接口全部使用重构后的规范字段名（`protocol: EndpointProtocol`、`protocolFamily: ProtocolFamily`、`operation: ProviderOperation`，见第 6 节命名规范）：

```ts
export interface DefaultProtocolRoute {
  readonly protocol: EndpointProtocol;
  readonly baseUrl: string;
  readonly protocolVersion?: string | null;
}

/** 公开可投影的连接路由声明，归属 ProviderOfferingDescriptor，取代各处硬编码 */
export interface OfferingRouteConfig {
  readonly mode: "fixed" | "editable";
  readonly allowedProtocols: readonly EndpointProtocol[];
  readonly defaults: readonly DefaultProtocolRoute[];
  /** 为 true 时，同协议族端点在表单中共用一个根地址输入并勾选启用的协议 */
  readonly groupByFamily?: boolean;
}

/** 协议编码前的请求意图计划：生成路径与原生只读校验共用同一份 constraints */
export interface RequestPlan {
  readonly localModelId: string;
  readonly upstreamModelId: string;
  readonly parameters: ModelParameters;
  readonly thinkingActive: boolean;
  readonly consumedParameters: readonly ("effort" | "window")[];
  readonly outputLimitField?: "max_tokens" | "max_completion_tokens";
  readonly suppressEffortField?: boolean;
  readonly suppressSummaryRequest?: boolean;
  readonly constraints: {
    readonly requiredFields: Record<string, JsonValue>;
    readonly forbiddenFields: readonly string[];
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

/**
 * Core 内部策略接口：每项能力均为扁平的 (current, context) => next 回调，
 * 支持单策略独立运行，也支持多策略经 applyPolicyChain 按顺序链式组合。
 */
export interface ProviderOfferingModelPolicy {
  readonly offeringId: string;
  /** 静态路由配置（供连接表单投影与服务端校验） */
  readonly routeConfig?: OfferingRouteConfig;
  /** 目录获取模式（省略时按协议族默认） */
  readonly catalogMode?: "native" | "vendor" | "none";

  /** 1. 模型基础事实与聊天可用性 */
  transformModelFacts?: PolicyTransform<Partial<ModelFacts>, ModelFactsContext>;
  transformChatAvailability?: PolicyTransform<ActionAvailability, ChatAvailabilityContext>;

  /** 2. 目录查询参数、单页解析与候选列表加工/端点过滤 */
  transformCatalogQuery?: PolicyTransform<Record<string, string>, CatalogQueryContext>;
  transformCatalogPage?: PolicyTransform<CatalogPage, CatalogPageContext>;
  transformCatalogCandidates?: AsyncPolicyTransform<DiscoveredModel[], CatalogCandidatesContext>;

  /** 3. 请求计划（参数/思考强度/上游模型名映射/约束）与协议请求草稿 */
  transformRequestPlan?: PolicyTransform<RequestPlan, RequestPlanContext>;
  transformProtocolRequest?: PolicyTransform<ProtocolRequestDraft, ProtocolRequestContext>;

  /** 4. 出站认证头（仅在凭据回调作用域内调用） */
  transformAuthHeaders?: PolicyTransform<Record<string, string>, AuthHeadersContext>;

  /** 5. 响应计量补充与可选延迟回执 */
  transformUsage?: PolicyTransform<ModelChatUsage, UsageTransformContext>;
  transformReceipt?: AsyncPolicyTransform<ActualChargeReceipt | null, ReceiptContext>;
}
```

### 2.3 链式组合示例：Grok 思考强度映射 → New API 目录匹配 → 用户规则

当多个能力需要叠加时，无需设计复杂插件总线，调用方只需按确定顺序构造策略链并交给 `applyPolicyChain`：

```ts
// 例如：通过 New API 中转站调用 Grok 型号，同时叠加用户自定义规则
const plan = applyPolicyChain(basePlan, planContext, [
  applyUserRuleDefaults,                    // 1. 填充 requestRule.defaults（思考关闭时跳过 effort）
  grokModelPolicy.transformRequestPlan,     // 2. 校验/补齐 Grok 思考强度与思考约束
  newApiTemplatePolicy.transformRequestPlan,// 3. 结合 New API 目录匹配映射真实上游模型名
  applyUserAliasesAndTemplate,              // 4. 应用用户 aliases / modelTemplate 与 consumedParameters
]);
```

每一步只关心自己负责的字段并返回新的 `RequestPlan` 对象（不原地偷偷改写共享状态）：
- **直连 Grok Build**：链为 `[applyUserRuleDefaults, grokBuildPolicy.transformRequestPlan, applyUserAliasesAndTemplate]`；
- **New API 中转站访问 Grok 型号**：链中先执行 Grok 思考强度映射，再由 New API 模板根据站点目录映射真实上游模型名称；
- **直连或代理访问 DeepSeek**：链为 `[applyUserRuleDefaults, deepSeekModelPolicy.transformRequestPlan, applyUserAliasesAndTemplate]`。

### 2.4 注册表索引与启动校验

1. **单一清单。** `packages/core/src/providers/contributions.ts` 是唯一收集内置供应商与自定义模板（`generic`、`new-api`）的入口，`catalog.ts` 从同一清单派生 `providerCatalog`、`providerIds` 与 `authMethods`。
2. **绑定解析。** `ProviderRegistry.resolveModelPolicy(binding)` 按 `{ providerId, offeringId, templateKind? }` 精确索引：
   - 内置绑定：按 `(providerId, offeringId)` 查找，`openai` 的 `codex` 订阅与 `openai-api-key` 官方 Key 命中独立策略；
   - 自定义实例（`custom-*`）：按业务库保存的 `templateKind`（`"generic"` | `"new-api"`）查找，移除 `registry.ts` 将 `custom-*` 改写为 `compatible-api-key` 的分支；
   - 历史兼容连接（`compatible-api-key`）：命中 `generic` 策略；
   - 未知 `providerId`、`offeringId` 或 `templateKind` 在出站前抛 `capability-unavailable`，不回退默认实现。
3. **启动校验。** `ProviderRegistry` 构造期校验 `offeringId` 全局唯一、策略归属与 `descriptor.offerings` 一致、`routeConfig.defaults` 均属于 `allowedProtocols` 且同族根地址一致。

## 3. 固定 4 步请求准备与执行管道

所有聊天请求出口——**配置页预览（`previewRequest`）**、**宿主生成发送（`POST /chat`）**、**原生试聊代理（`POST /proxy/...`）**——统一经由同一套纯函数管道，消除 3 次重复编译。

```mermaid
flowchart TD
  IN["已核验的绑定快照<br/>route · familyPolicy · requestRule · modelFacts · modelParameters"] --> S1["Step 1 · 基础计划与门控<br/>buildBaseRequestPlan()"]
  S1 --> S2["Step 2 · 计划变换链<br/>applyPolicyChain(plan, ctx, transformRequestPlan[])"]
  S2 -->|原生试聊 POST| NV["Step 4c · 原生只读校验<br/>validateNativeBody(parsedBody, plan)"]
  S2 -->|预览或宿主生成| S3["Step 3 · 协议编码 + 草稿变换链<br/>encodeProtocolDraft() → applyPolicyChain(draft, ctx, transformProtocolRequest[])"]
  S3 -->|配置预览| PV["Step 4a · 脱敏预览<br/>示例消息 + 占位头（本地/内置路由零凭据读取）"]
  S3 -->|旧单轮 POST /chat| SG["Step 4b · 单次取凭据 + 认证头链<br/>applyPolicyChain(headers, ctx, transformAuthHeaders[]) → 发送"]
  NV -->|校验通过| SN["单次取凭据 + 认证头链<br/>转发原始请求体"]
```

### 3.1 四步执行规则

| 步骤 | 输入与输出 | 确定性规则与错误处理 |
| --- | --- | --- |
| **Step 1 · 基础计划与门控** `buildBaseRequestPlan` | 输入：`localModelId`、`modelFacts`、`modelParameters`；输出：初始 `RequestPlan` | 若 `modelParameters.thinkingEnabled === false` 或 `modelFacts.reasoningMode === "none"`，强制 `thinkingActive = false`、`parameters.effort = null`。 |
| **Step 2 · 计划变换链** `transformRequestPlan` 链 | 输入：初始 `RequestPlan` + `RequestPlanContext`；输出：最终 `RequestPlan` | 依次执行：`applyUserRuleDefaults` → 适用厂商/型号策略 `transformRequestPlan` → 模板策略 `transformRequestPlan` → `applyUserAliasesAndTemplate`。最终固定 `upstreamModelId`、`effectiveParameters`、`consumedParameters`、`outputLimitField`、`suppress*` 与 `constraints`（`requiredFields` / `forbiddenFields`）。仅使用 `modelTemplate` 时强制校验 `targets`；纯静态 `aliases` 允许省略 `targets`。 |
| **Step 3 · 协议编码与草稿变换链** `encodeProtocolDraft` + `transformProtocolRequest` 链 | 输入：最终 `RequestPlan` + `prompt`；输出：最终 `ProtocolRequestDraft` | 1. 协议编码器仅按 `route.protocol`（`openai-chat` / `openai-responses` / `anthropic-messages`）生成标准 `ProtocolRequestDraft`。<br/>2. 经 `applyPolicyChain` 依次执行：适用策略的 `transformProtocolRequest`（写入厂商专属 Body 字段并检查 `forbiddenFields`）→ `applyUserExtensions`（按 `familyPolicy.body` → `endpoint requestRule.body` → `byModel.body` 递归合并普通对象、数组整项替换，并合并 `headers` 与 `query`）。覆写顶层保留键或与已设值冲突时返回字段级 `validation` 错误。 |
| **Step 4 · 出口分流与单次授权** | 预览 / `POST /chat` / `POST /proxy/...` | - **预览（4a）**：使用示例消息，对本地自定义供应商与内置路由**零凭据读取**（仅历史 v2 加密连接需解密旧路由）；严格投影为 `ModelRequestPreview` DTO，不泄漏内部字段。<br/>- **宿主生成（4b）**：单次进入凭据回调，运行 `transformAuthHeaders` 链（协议标准认证头 → 策略自定义认证头 → 非秘密 `draft.headers`），发送请求。<br/>- **原生试聊代理（4c）**：跳过 Step 3，仅运行 Step 1 + Step 2 一次得到 `plan`，用 `validateNativeBody(parsedBody, plan)` 校验入站 JSON，通过后再进入凭据回调并运行 `transformAuthHeaders` 链转发原始请求体，**不在 `beforeRefresh` 与主回调重复编译**。 |

### 3.2 原生代理只读校验与试聊协作

```mermaid
sequenceDiagram
  participant UI as TestChatPage
  participant M as GraphModelService
  participant C as GraphChatService
  participant P as 策略链与绑定
  participant U as 上游接口
  UI->>M: 参数或修订变更时读取预览模板（本地/内置路由零凭据读取）
  M->>P: Step 1 + Step 2 + Step 3（纯计算）
  P-->>M: ModelRequestPreview
  Note over UI: 用户发送消息：替换消息内容并按能力附 stream
  UI->>C: POST /proxy/{protocolFamily}/v1/...（原生 Body + 修订头）
  C->>P: 核验上下文/修订 + Step 1 + Step 2（每调用仅执行 1 次）
  P-->>C: RequestPlan（含 upstreamModelId 与 constraints）
  C->>C: validateNativeBody(parsedBody, plan)
  alt 校验不通过
    C-->>UI: 400/409 协议格式错误（零凭据读取，零上游请求）
  else 校验通过
    C->>U: 单次取凭据 → transformAuthHeaders 链 → 转发原始请求体
    U-->>C: 原生 JSON 或 SSE
    C-->>UI: 经轻量滑窗防回显检查的原生响应流（附 X-GraphAgent-Call-Id）
  end
```

`validateNativeBody(parsedBody, plan)` 只断言声明的约束，不构造假预览体做全字段深度比对：
1. `parsedBody.model === plan.upstreamModelId`。
2. `plan.constraints.forbiddenFields` 中的顶层键均不存在于 `parsedBody`。
3. `plan.constraints.requiredFields` 中的路径在 `parsedBody` 上具有相同值。
4. 若 `plan.thinkingActive === false`，检查当前 `protocol` 对应的标准思考字段未被开启。
5. 若 `plan.consumedParameters.includes("effort")`，禁止当前 `protocol` 对应位置重复出现强度字段（`reasoning_effort` / `reasoning.effort` / `output_config.effort`）。
6. 其余原生消息、工具、采样参数与兼容扩展字段原样放行。

## 4. DeepSeek 详细设计

DeepSeek 作为首个落地同构回调策略的内置 API Key 供应商，全部实现集中于 `packages/core/src/providers/deepseek/index.ts`，移除分散在 `connection.ts`、`ConnectionDialog.vue`、`provider-application-service.ts`、`model-routes.ts`、`model-destination.ts`、`model-chat.ts`、`model-resolution.ts` 的全部 DeepSeek 特判。

### 4.1 身份、连接存储与 UI 边界

| 维度 | 设计决定 |
| --- | --- |
| 标识与能力 | `providerId: "deepseek"`、`offeringId: "deepseek-api-key"`、`authMethod: "api-key"`、`supportsSubscriptionUsage: false`；PolyQuota 将其作为普通推理 Key 管理，订阅用量请求数为 0。 |
| 数据驱动 `routeConfig` | 在 `deepSeekDescriptor.offerings[0].routeConfig` 声明：`mode: "editable"`、`groupByFamily: true`、`allowedProtocols: ["openai-chat", "openai-responses", "anthropic-messages"]`；`defaults` 为：`openai-chat` 与 `openai-responses` 共用 OpenAI 族根 `https://api.deepseek.com`，`anthropic-messages` 使用 `https://api.deepseek.com/anthropic/v1`（版本 `2023-06-01`）。 |
| 共用表单与契约清理 | 删除 `contract/common/dto/connection.ts` 的 `deepSeekDefaultRoutes` 与 `if (deepSeek)`；删除 `ConnectionDialog.vue` 全部 `deepSeek` 变量和条件分支。`ConnectionDialog.vue` 统一读取 `offering.routeConfig` 渲染，PolyQuota 与 `shared-ui` 零厂商特判。 |
| 统一账号路由存储 | 删除按修订号堆积的孤儿键 `deepseek.routes.<keyRevision>`。所有 `routeConfig.mode === "editable"` 的内置账号统一以 **`account.routes.<accountId>`** 单条存储覆写路由，随账号删除清理。凭据信封继续使用最小 `provider-key+json` v3（仅含 `apiKey` 与 `credentialBindingRevision`）。 |
| 修复默认路由折叠缺口 | 比较输入路由是否等价于 `routeConfig.defaults` 时，必须逐条核对 `protocol`、`baseUrl`、`protocolVersion`、`chatOutputLimitField`、`requestRule` 五项；任一项偏离默认即落盘到 `account.routes.<accountId>` 并生成新绑定修订。 |
| 配置入口边界 | 两产品共用的 `ConnectionDialog` 只编辑 API Key、账号名称与协议族根地址/启用协议，不塞入 GraphAgent 的 JSON 请求规则编辑器。需要针对中转站配置自定义别名、模板和扩展 Body 时，由 GraphAgent 自定义供应商或后续专属端点规则入口提供。 |

### 4.2 三条协议的参数映射真值表

设经 Step 1 与 `applyUserRuleDefaults` 后：
- `supportsToggle = (facts.reasoningMode !== "none")`；
- `thinkingActive = (parameters.thinkingEnabled !== false) && supportsToggle`；
- `effectiveEffort = (thinkingActive && !consumedParameters.includes("effort")) ? parameters.effort : null`。

| 协议 (`protocol`) | `outputLimitField` | `thinkingActive = true`（思考开启） | `thinkingActive = false`（思考关闭） | `facts.reasoningMode === "none"`（明确非推理型号） | 响应思考展示（不写入请求体；界面按 `thinkingEnabled` 与 `reasoningOutputMode` 决定） |
| --- | --- | --- | --- | --- | --- |
| `openai-chat` | 固定 `"max_tokens"` | `body.thinking = { type: "enabled" }`；`effectiveEffort != null` 时写 `reasoning_effort` | `body.thinking = { type: "disabled" }`；不写 `reasoning_effort`；约束 `required: { "thinking.type": "disabled" }`、`forbidden: ["reasoning_effort"]` | 不写 `thinking` 与 `reasoning_effort`；约束 `forbidden: ["thinking", "reasoning_effort"]` | JSON 读 `choices[0].message.reasoning_content`，SSE 读 `choices[0].delta.reasoning_content`。启用思考且模式为全文或未知时展示全文；为摘要时只展示摘要。 |
| `openai-responses` | 标准 `"max_output_tokens"` | `suppressSummaryRequest = true`（DeepSeek Responses 不生成 `reasoning.summary`）；`effectiveEffort != null` 时写 `reasoning: { effort }` | `suppressSummaryRequest = true`；`body.reasoning = { effort: "none" }`；约束 `required: { "reasoning.effort": "none" }` | `suppressSummaryRequest = true`；不写 `reasoning`；约束 `forbidden: ["reasoning"]` | SSE 读 `response.reasoning_text.delta` / `.done`，JSON 读 `reasoning` 项的 `reasoning_text` 块。启用思考且模式为全文或未知时展示全文；为摘要时只展示摘要。 |
| `anthropic-messages` | 标准 `"max_tokens"`（缺省 1024） | `suppressSummaryRequest = true`（不写 `thinking.display: "summarized"`）；`body.thinking = { type: "enabled" }`；`effectiveEffort != null` 时写 `output_config: { effort }` | `suppressSummaryRequest = true`；`body.thinking = { type: "disabled" }`；不写 `output_config.effort`；约束 `required: { "thinking.type": "disabled" }`、`forbidden: ["output_config.effort"]` | `suppressSummaryRequest = true`；不写 `thinking` 与 `output_config.effort`；约束 `forbidden: ["thinking"]` | 读 `thinking` 块 / `thinking_delta.thinking`。启用思考且模式为全文或未知时展示全文；为摘要时按摘要展示。 |

**边界规则：**
1. `transformModelFacts`：仅在 `operation === "chat"` 时，按 `facts.reasoningMode === "none" ? "none" : "full"` 返回默认 `reasoningOutputMode`（可被目录事实、预置或用户覆盖）。
2. `reasoningMode === "unknown"` 时，默认按 `supportsToggle = true` 编码并在 `plan.warnings` 附带“思考开关能力尚未核实”提示；DeepSeek 三条协议均有原生关闭字段，思考关闭时不产生“上游仍可能自行推理”的通用告警。
3. 模板消费 `effort` 时，`effectiveEffort` 为 `null`，编码器跳过强度字段，`thinking.type` 仍按 `thinkingActive` 决定。
4. 同址隔离：内置 `deepseek` 账号无论指向官方地址还是自建网关均命中 `deepSeekModelPolicy`；`custom-*` 通用供应商即使填 `https://api.deepseek.com` 也命中 `generic` 策略，不启用 DeepSeek 思考字段规则。

### 4.3 DeepSeek 策略实现与预期出站 JSON

```ts
export const deepSeekModelPolicy: ProviderOfferingModelPolicy = {
  offeringId: "deepseek-api-key",
  routeConfig: {
    mode: "editable",
    groupByFamily: true,
    allowedProtocols: ["openai-chat", "openai-responses", "anthropic-messages"],
    defaults: [
      { protocol: "openai-chat", baseUrl: "https://api.deepseek.com" },
      { protocol: "openai-responses", baseUrl: "https://api.deepseek.com" },
      {
        protocol: "anthropic-messages",
        baseUrl: "https://api.deepseek.com/anthropic/v1",
        protocolVersion: "2023-06-01",
      },
    ],
  },

  transformModelFacts(facts, { operation }) {
    if (operation !== "chat" || facts.reasoningOutputMode) return facts;
    return {
      ...facts,
      reasoningOutputMode: facts.reasoningMode === "none" ? "none" : "full",
    };
  },

  transformRequestPlan(plan, { protocol, facts }) {
    const supportsToggle = facts.reasoningMode !== "none";
    const warnings =
      facts.reasoningMode === "unknown"
        ? [
            ...plan.warnings,
            { code: "reasoning-unverified", message: "该型号的思考开关能力尚未从目录或预置核实。" },
          ]
        : plan.warnings;
    const requiredFields = { ...plan.constraints.requiredFields };
    const forbiddenFields = [...plan.constraints.forbiddenFields];

    if (protocol === "openai-chat") {
      if (!supportsToggle) {
        forbiddenFields.push("thinking", "reasoning_effort");
        return {
          ...plan,
          outputLimitField: "max_tokens",
          suppressEffortField: true,
          constraints: { requiredFields, forbiddenFields },
          warnings,
        };
      }
      const type = plan.thinkingActive ? "enabled" : "disabled";
      requiredFields["thinking.type"] = type;
      if (!plan.thinkingActive) forbiddenFields.push("reasoning_effort");
      return {
        ...plan,
        outputLimitField: "max_tokens",
        suppressEffortField: !plan.thinkingActive,
        constraints: { requiredFields, forbiddenFields },
        warnings,
      };
    }

    if (protocol === "openai-responses") {
      if (!supportsToggle) {
        forbiddenFields.push("reasoning");
        return {
          ...plan,
          suppressEffortField: true,
          suppressSummaryRequest: true,
          constraints: { requiredFields, forbiddenFields },
          warnings,
        };
      }
      if (!plan.thinkingActive) requiredFields["reasoning.effort"] = "none";
      return {
        ...plan,
        suppressEffortField: !plan.thinkingActive,
        suppressSummaryRequest: true,
        constraints: { requiredFields, forbiddenFields },
        warnings,
      };
    }

    // anthropic-messages
    if (!supportsToggle) {
      forbiddenFields.push("thinking");
      return {
        ...plan,
        suppressEffortField: true,
        suppressSummaryRequest: true,
        constraints: { requiredFields, forbiddenFields },
        warnings,
      };
    }
    const type = plan.thinkingActive ? "enabled" : "disabled";
    requiredFields["thinking.type"] = type;
    if (!plan.thinkingActive) forbiddenFields.push("output_config.effort");
    return {
      ...plan,
      suppressEffortField: !plan.thinkingActive,
      suppressSummaryRequest: true,
      constraints: { requiredFields, forbiddenFields },
      warnings,
    };
  },

  transformProtocolRequest(draft, { protocol, plan, facts }) {
    if (facts.reasoningMode === "none") return draft;
    if (protocol === "openai-responses") {
      if (plan.thinkingActive) return draft;
      return {
        ...draft,
        body: { ...draft.body, reasoning: { effort: "none" } },
      };
    }
    return {
      ...draft,
      body: {
        ...draft.body,
        thinking: { type: plan.thinkingActive ? "enabled" : "disabled" },
      },
    };
  },
};
```

**同一模型设置（`deepseek-flash`、`maxOutputTokens = 512`、`effort = "high"`、启用思考）下的预期原生出站 Body：**

- **`openai-chat`（思考开启）**：`{"model":"deepseek-flash","messages":[{"role":"user","content":"你好"}],"max_tokens":512,"reasoning_effort":"high","thinking":{"type":"enabled"}}`
- **`openai-chat`（思考关闭）**：`{"model":"deepseek-flash","messages":[{"role":"user","content":"你好"}],"max_tokens":512,"thinking":{"type":"disabled"}}`
- **`openai-responses`（思考关闭）**：`{"model":"deepseek-flash","input":[{"role":"user","content":[{"type":"input_text","text":"你好"}]}],"store":false,"max_output_tokens":512,"reasoning":{"effort":"none"}}`
- **`anthropic-messages`（思考开启）**：`{"model":"deepseek-flash","messages":[{"role":"user","content":"你好"}],"max_tokens":512,"output_config":{"effort":"high"},"thinking":{"type":"enabled"}}`

## 5. 供应商与模板的策略实现清单

内置供应商的策略文件位于 `packages/core/src/providers/<providerId>/`，目录名即规范 `providerId`（见[总体设计 §2](../../common/core/provider/design.md#内置供应商与接入点)）。

| 供应商 (`providerId`) | 接入点 (`offeringId`) | 落点文件 | 使用的回调方法 | 职责说明 |
| --- | --- | --- | --- | --- |
| DeepSeek (`deepseek`) | `deepseek-api-key` | [providers/deepseek/index.ts](../../../packages/core/src/providers/deepseek/index.ts) | `routeConfig`、`transformModelFacts`、`transformRequestPlan`、`transformProtocolRequest` | 内置可编辑按族路由、三条协议思考开关与输出上限映射、聊天默认 `reasoningOutputMode` |
| OpenAI (`openai`) | `codex` | [providers/openai/model-policy.ts](../../../packages/core/src/providers/openai/model-policy.ts) | `routeConfig`（fixed）、`catalogMode: "vendor"`、`transformAuthHeaders`、`transformCatalogQuery`、`transformCatalogPage`、`transformModelFacts`、`transformRequestPlan`、`transformProtocolRequest` | 订阅专用头、`client_version` 与 slug/可见性解析、禁采样/输出上限参数、强制 `stream`/`store`/`instructions` |
| OpenAI (`openai`) | `openai-api-key` | [providers/openai/model-policy.ts](../../../packages/core/src/providers/openai/model-policy.ts) | `routeConfig`（fixed：`openai-chat` + `openai-responses`）、`transformModelFacts`、`transformChatAvailability` | 官方标准 Chat / Responses 端点与非聊天型号拦截提示 |
| 智谱 / Z.ai (`zai`) | `bigmodel-coding-plan` / `zai-coding-plan` | [providers/zai/model-policy.ts](../../../packages/core/src/providers/zai/model-policy.ts) | `routeConfig`（fixed 两接入点）、`credentialSecretKey`、`transformRequestPlan` | 两接入点固定端点与 Chat `max_tokens` 输出上限字段 |
| xAI (`xai`) | `grok-build` | [providers/xai/model-policy.ts](../../../packages/core/src/providers/xai/model-policy.ts) | `routeConfig`（fixed）、`catalogMode: "vendor"`、`transformAuthHeaders`、`transformCatalogPage`、`transformRequestPlan`、`transformProtocolRequest` | models/session 头、`_meta` 列表解析、型号级 `effort` 校验与默认值、`stream`/`include` 注入 |
| Google (`google`) | `gemini-api-key` | [providers/google/model-policy.ts](../../../packages/core/src/providers/google/model-policy.ts) | `routeConfig`（editable、按族分组）、`transformModelFacts` | Gemini API 可编辑的按族路由；聊天推理型号默认 `reasoningOutputMode: "summary"` |
| Google (`google`) | `antigravity` | [providers/google/model-policy.ts](../../../packages/core/src/providers/google/model-policy.ts) | 无（仅 `offeringId` 的占位策略） | 订阅接入点只提供账号与用量，没有路由 |
| Anthropic (`anthropic`) | `claude-code` | [providers/anthropic/model-policy.ts](../../../packages/core/src/providers/anthropic/model-policy.ts) | `transformModelFacts` | Messages 推理型号默认 `reasoningOutputMode: "summary"` |
| OpenCode (`opencode`) | `opencode-go` | [providers/opencode/model-policy.ts](../../../packages/core/src/providers/opencode/model-policy.ts) | `routeConfig`（fixed）、`transformRequestPlan` | 固定端点与 Chat `max_tokens` 输出上限字段 |
| Moonshot (`moonshot`) | `kimi-code-cn` / `kimi-code-global` | [providers/moonshot/model-policy.ts](../../../packages/core/src/providers/moonshot/model-policy.ts) | 无（仅 `offeringId` 的占位策略） | 订阅接入点本轮只提供账号与用量：没有路由，`resolveModelRoutes` 返回空，不参与目录与推理 |
| Moonshot (`moonshot`) | `kimi-api-key` | [providers/moonshot/model-policy.ts](../../../packages/core/src/providers/moonshot/model-policy.ts) | `routeConfig`（editable：Chat / Responses / Messages）、`transformModelFacts`、`transformChatAvailability`、`transformRequestPlan`、`transformProtocolRequest`、`transformAuthHeaders` | Moonshot 开放平台可编辑按族路由；K3 系列思考始终开启（拒绝关闭与非 `low / high / max` 强度）、完整推理输出；服务端固定采样参数（编译请求丢弃温度与 top P 并告警，原生代理请求体由 `forbiddenFields` 拒绝，Chat 另禁 `thinking`）；Messages 端点改用 Bearer 鉴权 |
下表前三类不绑定内置供应商：自定义模板按业务库保存的 `templateKind` 解析，历史兼容模板沿用通用策略，回执策略对所有绑定按目的地叠加。

| 类别 | 匹配范围 | 落点文件 | 使用的回调方法 | 职责说明 |
| --- | --- | --- | --- | --- |
| 通用自定义模板（`generic`） | `templateKind = "generic"` 的 `custom-*`，以及历史 `compatible-api-key`（`offeringId` 改为该模板自身） | [providers/custom-templates/generic.ts](../../../packages/core/src/providers/custom-templates/generic.ts) | `transformRequestPlan` | 按路由保存的 `chatOutputLimitField` 设置 Chat 输出上限字段 |
| New API 模板（`new-api`） | `templateKind = "new-api"` 的 `custom-*` | [providers/new-api/model-policy.ts](../../../packages/core/src/providers/new-api/model-policy.ts) | `transformCatalogCandidates`、`transformRequestPlan` | 合并同站 `/api/pricing` 并按 `protocol` 端点过滤；支持按目录匹配映射真实上游模型名 |
| OpenRouter 回执 | 目的地为 OpenRouter 的任意绑定 | `providers/openrouter-receipt.ts` | `transformReceipt` | 核验精确 `openrouter.ai/api/v1` 目的地与 `gen-*` 标识，异步获取实扣回执 |

重构前分散的 7 个碎片文件（`model-destination.ts`、`native-model-policy.ts`、`codex/chat-profile.ts`、`grok-build/chat-profile.ts`、`grok-build/model-profile.ts`、`deepseek/profile.ts`、`model-chat-receipt.ts`）已全部移除。

## 6. 类型与字段命名规范

**命名规则**：
- **`xxxId` 仅用于数据库主键、运行时动态生成的业务标识或上游动态条目编号**：`accountId`、`providerId`、`offeringId`、`modelId` / `upstreamModelId`、`sessionId`、`callId`、`instanceId`、`contextId`、`previewId`、`confirmationId`、`notificationId`、`eventId`、`generationId`、`itemId`、`rateCardId`、`workspaceId`、`userId` 以及幂等操作号 `operationId`。
- **固定代码枚举、协议分类、能力/操作类型禁止以 `Id` 结尾**：使用语义清晰的无后缀名或 `xxxType` / `kind` / `category`。

| 重构前名称 | 最终名称 | 说明 |
| --- | --- | --- |
| `ProtocolRouteId` / `protocolRouteId` / `protocolRouteIds` / `defaultProtocolRouteId` / `ModelEndpointDescriptor.id` | **`EndpointProtocol`** / **`protocol`**（`endpointProtocols`、`defaultProtocol`） | 与 `protocolFamily`、`protocolVersion` 形成一致三元组 |
| `ProtocolFamilyId` / `protocolFamilyId` / `protocolFamilyIds` / `ProtocolFamilyDescriptor.id` | **`ProtocolFamily`** / **`protocolFamily`**（`protocolFamilies`、`protocolFamilyDescriptors`、`family`） | 5 项固定协议族枚举 |
| 表示 `ProviderOperation` 的 `operationId` | **`operation`**（编辑手工模型变更对象中为 `modelOperation`） | 与创建接口的幂等 `operationId` 彻底区分 |
| `profileId` / `ModelIOProfile.id` | **`ioProfile`** / **`ModelIOProfile.kind`** | 表达固定 IO 组合形态而非主键 |
| `authMethodId` | **`authMethod`** / **`method`** | 与 `Account.authMethod`、`ProviderAuthMethodDescriptor.method` 统一 |
| `capabilityIds` | **`providerCapabilities`** | 5 项固定能力枚举常量 |
| `vendorId` | **`vendor`** | 与同级 `family` / `series` 统一 |
| `planId` / `ProviderPlanDescriptor.id` / `PublicPlanDescriptor.id` | **`planKey`** / **`key`** | 与 `RateCardRef.planKey`、`ModelEntryView.ratePlanKey` 统一 |
| `NativeChatRoute` / `allowedRouteIds` | **`NativeChatProtocol`** / **`allowedProtocols`** | 固定聊天协议子集 |

**持久化兼容**：SQLite 物理列名（如 `model_configs.route_id`、`model_catalogs.protocol_family_id`、`model_state.operation_id` / `profile_id`）通过仓储层别名映射保持兼容；GraphAgent v5 迁移在启动事务内自动升级旧库 `model_rate_cards`、`custom_providers` 及用户导入的 `model_packs` 中的旧键名，Core 同时兼容解码旧加密 v2 路由与旧 `<provider>.routes.<revision>` 设置键。

## 7. 数据结构、预置资源与校验规则

| 对象 / 模块 | 重构前做法 | 最终规则 |
| --- | --- | --- |
| `ModelRequestRule.body` 保留键校验 | `reserved` 正则递归作用于所有嵌套层级并按关键字拒绝嵌套扩展键。 | 仅在**顶层**拒绝协议保留键（`model`、`messages`、`input`、`prompt`、`system`、`instructions`、`tools`、`tool_choice`、`stream`、`stream_options`、`max_tokens`、`max_output_tokens`、`max_completion_tokens`、`reasoning`、`reasoning_effort`、`thinking`、`output_config`、`store`）与原型污染键；嵌套对象只拒绝原型污染键与超深/超大载荷。 |
| `ModelRequestRule.targets` 约束 | 纯静态 `aliases` 也强制填写 `targets`。 | 仅在使用 `modelTemplate` 动态拼接上游型号时要求 `targets` 白名单；纯静态 `aliases` 允许省略 `targets`（仍检查无环与标识符格式）。 |
| `ProtocolFamilyPolicy.headers` 校验 | 限定 `x-` 前缀并封杀含 `key`/`token`/`url` 的头名。 | 采用明确**禁止头黑名单**：拒绝认证头（`authorization`、`x-api-key`、`x-goog-api-key`、`proxy-authorization`）、逐跳与宿主控制头（`host`、`cookie`、`set-cookie`、`content-length`、`transfer-encoding`、`connection`、`keep-alive`、`upgrade`、`te`、`trailer`、`proxy-connection`）、内部控制头前缀（`x-graphagent-*`）及含换行/凭据特征的值；允许 `x-idempotency-key`、`x-cache-key`、`http-referer` 等常规业务头。 |
| 原生代理体上限与 JSON 解析 | 硬限制 64 KB；手写正则词法扫描重复键。 | 上限为 **4 MB**；使用标准 UTF-8 解码与 `JSON.parse` 校验结构与约束。 |
| 响应凭据防回显（`SecretGuard`） | 逐帧解析 SSE 并全树 DFS，硬编码 3 种协议字段名。 | 采用**单通道前缀感知滑窗文本扫描**：同时匹配明文密钥与 `JSON.stringify(secret).slice(1, -1)` 转义串，仅暂扣当前块尾部与密钥前缀重合的最小后缀，安全字节零延迟实时放行，命中即阻断流；旁路 `SseUsageObserver` 独立只读观察计量。 |
| 随包模型预置资源 | 启动时将 `resources/model-presets.json` 复制一份写入 SQLite `model_packs` 表。 | 默认预置经 `model_state.active_pack = "$bundled"` **直接读取随应用打包的资源目录 `resources/presets/model/`（manifest 携带修订与哈希，数据分片按家族/参数拆分）**并做进程内缓存，不写入 `model_packs`；`model_packs` 仅保存用户手动导入或在线更新的外部预置包并支持回滚至 `$bundled`。v5 迁移自动清理旧库冗余随包副本并移除 `model_state` 对 `model_packs` 的外键约束。 |
| 契约与修订边界 | `previewRequest` 泄漏 `ruleHeaders`；清空规则依赖 `{ operation: "chat" }` 哨兵；多处手拼绑定修订哈希。 | `previewRequest` 严格返回 `ModelRequestPreview` 声明字段；清空规则使用显式 `undefined`；绑定修订计算统一由 Core `model-routes.ts` 的 `computeRouteBindingRevision` / `computeFamilyBindingRevision` 提供。 |

## 8. 请求管道的扩展点取舍与出站契约

本节记录为何不在 Core 中构建多阶段 Hook 总线，而是将供应商能力抽离为同构的 `(current, context) => next` 普通回调并通过 `applyPolicyChain` / `applyAsyncPolicyChain` 显式链式调用，同时定义一次模型/目录调用从准备到出站尝试、认证重试、计量、取消与收尾的执行契约。

### 8.1 为何收敛为同构链式回调（设计取舍）

此前曾参考六个上游项目构想过一套包含 19 个生命周期阶段、同阶段 `before/after` 拓扑排序、JSON Pointer 写入所有权表、洋葱圈 `aroundSend` 与动态私有阶段的通用 Hook 总线。结合当前仓库的实际形态（3 条聊天协议 + 9 家内置供应商 + 2 种自定义模板），该方案存在三个直接问题：

1. **抽象层次远超真实需求**：当前不存在第三方动态插件，也没有跨多贡献竞争修改同一 Body 路径的场景；引入拓扑排序与运行时路径所有权仲裁只会制造难以追踪的隐式控制流。
2. **生成与原生校验容易分裂**：把一次供应商差异拆成多个松散钩子和 `privateState` 袋子，反而让同一个字段的“写入”和“校验”失去单一事实源。
3. **响应透传与钩子语义冲突**：原生试聊代理按原字节转发 SSE/JSON，前端原生读取器直接消费原协议字段；在后端定义模糊的 `observeFrame` 注入公开思考字段既不改写转发字节，又无法直接驱动前端。

因此，Core 明确选择**同构链式回调（`(current, context) => next`）+ 固定 4 步管道**：每个能力槽都是接收待修改对象并返回新对象的普通纯函数（或异步函数），由调用方按显式顺序传入 `applyPolicyChain` / `applyAsyncPolicyChain` 依次执行。例如通过 New API 接入 Grok 型号时，可先执行 Grok 的思考强度映射回调，再执行 New API 目录匹配回调得到真实上游模型名，无需任何插件总线或优先级魔法。

| 参考项目 | 源码机制 | 本项目的明确取舍 |
| --- | --- | --- |
| OmniRoute | 执行器注册表按绑定取实现，错误准入直接终止。[执行器注册表](../../../references/omniroute/open-sse/executors/registry.ts#L40-L63) | **采用**“启动校验 + 按绑定解析策略”；**不采用**优先级阻塞插件链。 |
| New API | 生成路径在参数覆盖后应用供应商最终调整，透传路径只做只读检查。[Responses 调用顺序](../../../references/new-api/relay/responses_request.go#L48-L97) | **采用**“生成路径编码 + 原生路径只读校验”共享同一 `RequestPlan.constraints`；**不采用**通用请求插件计划器。 |
| OpenClaw | 供应商分别提供推理输出模式、额外参数与传输参数。[供应商契约](../../../references/openclaw/src/plugins/provider-plugin.types.ts#L289-L332) | **采用**扁平、同构的可选变换回调（`transformModelFacts`、`transformRequestPlan`、`transformProtocolRequest`、`transformAuthHeaders`）；**不采用**动态流包装器嵌套。 |
| Hermes Agent | 区分对话轮、模型调用与网络出站尝试。[供应商接口](../../../references/hermes-agent/providers/base.py#L95-L132) | **采用**“调用级准备一次、尝试级授权每次”的边界划分；对话轮上下文留归 GraphAgent 未来 Loop，不提前塞入 Core 钩子。 |
| DeepSeek Harness | 请求准备阶段固定版本快照；上游响应成功后确认效果并消费 SSE。[适配器接收](../../../references/deepseek-harness/packages/llm/llm-deepseek/src/adapter.ts#L133-L149) | **采用**“调用开始固定策略与绑定修订、仅在开流前允许认证重试”；**不采用**运行时动态扩展注册表。 |
| ZCode | 合并模型参数补丁时检测路径冲突。[路径冲突](../../../references/zcode/packages/model-option-map/src/merge-patch.ts#L13-L57) | **采用**显式顺序链式变换加顶层保留键检查；**不采用**通用 JSON Pointer 所有权引擎。 |

参考仓库的核对版本见[参考源码映射](../../graph-agent/reference-code-map.md#1-核对版本)。

未来若新增视频异步任务提交/轮询或地区签名中转站，按需在对应协议族执行器中显式新增步骤或扩展 `transformAuthHeaders` 的只读上下文（如传入请求摘要与时间戳），不为此预埋空壳通用阶段。

### 8.2 调用级与尝试级执行契约

“**调用（Call）**”指一次目录读取、配置预览、旧单轮对话或原生试聊请求；“**尝试（Attempt）**”指调用内的一次实际 HTTP 出站。

| 环节 | 归属层级 | 执行次数 | 输入与回调链产出 | 失败与副作用语义 |
| --- | --- | --- | --- | --- |
| 1. 绑定与上下文核验 | 宿主（`GraphModelService` / `GraphChatService`） | 每调用 1 次 | 核验 `instanceId`、`contextId`、账号可见性、启用状态、设置修订与绑定修订，从 `ProviderRegistry` 装配本次显式策略链。 | 任一核验失败立即返回 `conflict` / `stale-binding` / `not-found`，零凭据读取、零出站。 |
| 2. 准备计划与草稿（Step 1–3） | Core 纯函数 + 策略回调链 | 每调用 **最多 1 次** | 运行 `buildBaseRequestPlan` → `transformRequestPlan` 链得到 `RequestPlan`。原生代理路径直接执行 `validateNativeBody(parsedBody, plan)`；生成与预览路径继续运行 `encodeProtocolDraft` → `transformProtocolRequest` 链得到 `ProtocolRequestDraft`。 | 纯计算，无 I/O、不接触凭据；每个回调返回新对象，不原地污染入参。校验失败返回字段级 `validation` 错误，零凭据读取、零出站。 |
| 3. 取凭据与认证头链 | 宿主凭据回调 + `transformAuthHeaders` 链 | 每次尝试 1 次 | 在 `withModelCredential` 内取当前凭据，经 `applyPolicyChain` 依次生成协议标准认证头、策略专用头并合并非秘密 `draft.headers` 与 `query`。 | 认证失败（401）且该 offering 支持主动刷新（如 OAuth 订阅）时，**仅在尚未开流且未发布响应前**刷新凭据并重试第 2 次尝试；普通 API Key 401 直接失败，零刷新。重试复用环节 2 的计划与草稿，不重复编译。 |
| 4. 发送与响应检查 | 宿主出站端口 | 每次尝试 1 次 | 禁用自动重定向（`redirect: "manual"`），携带合并取消信号（请求取消 + 绑定失效 + 超时）。检查 HTTP 状态码、媒体类型、大小上限与轻量凭据防回显滑窗。 | 非 2xx 映射为脱敏协议错误，原始上游错误体不离开宿主。开流后遇到网络中断、取消或撤权，保留客户端已收到的可见内容并终止流，不重放请求。 |
| 5. 旁路计量与回执链 | Core 计量器 + `transformUsage` / `transformReceipt` 链 | 响应完成时 1 次（延迟回执按需异步） | 从已检查的原生 JSON 或 SSE 终止帧提取标准化用量后经 `transformUsage` 链补充；若尚无实扣且策略链含 `transformReceipt`，宿主在原调用仍开放时另起受限回查，按 `(callId, eventId)` 去重。 | 计量或回执失败不影响已成功的正文回答，费用状态回退为估算或未知。调用关闭、撤权或改绑立即取消回查。 |
| 6. 统一收尾 | 宿主 | 每调用恰好 1 次 | 释放流读取器、解除绑定监听、清理超时器；未发布响应的失败调用立即释放费用占位记录。 | 正常完成、报错、撤权与用户取消竞争时保证幂等，清理只执行一次。 |

```mermaid
flowchart TD
  A["1. 宿主核验上下文、账号与修订<br/>装配本次策略链"] --> B{"操作类型"}
  B -->|配置预览| P["Step 1–3 链式纯计算<br/>返回脱敏预览（零上游请求）"]
  B -->|原生目录 GET| D["transformCatalogQuery 链构造目录 URL"]
  B -->|原生试聊 POST| N["Step 1–2（transformRequestPlan 链）→ validateNativeBody<br/>（每调用 1 次，零凭据读取）"]
  B -->|旧单轮 POST /chat| G["Step 1–3（Plan 链 + Draft 链）编码原生 Body<br/>（每调用 1 次）"]
  D --> ATT["3. 进入出站尝试<br/>取凭据 + transformAuthHeaders 链"]
  N --> ATT
  G --> ATT
  ATT --> SEND["4. 受控 HTTP 发送<br/>禁重定向 · 绑取消信号"]
  SEND -->|401 且支持刷新且未开流| REFRESH["刷新凭据后重试一次<br/>复用已准备计划"]
  REFRESH --> ATT
  SEND -->|非 2xx 或网络失败| ERR["映射为脱敏错误"]
  SEND -->|2xx 接受| STREAM["轻量防回显检查 + 透传/解码<br/>旁路运行 transformUsage 链"]
  STREAM -->|完成| DONE["5. 更新费用估算/实扣<br/>必要时异步运行 transformReceipt 链"]
  STREAM -->|断流 / 取消 / 撤权| STOP["保留已交付内容，不重放"]
  ERR --> FIN["6. 统一收尾（幂等执行一次）"]
  DONE --> FIN
  STOP --> FIN
```

### 8.3 安全与隔离不变量

1. **凭据不进入纯策略回调**：`transformModelFacts`、`transformChatAvailability`、`transformCatalogQuery`、`transformCatalogPage`、`transformRequestPlan`、`transformProtocolRequest` 与 `validateNativeBody` 均不接收 `CredentialEnvelope` 或密钥字符串；只有 `transformAuthHeaders`（及凭据刷新、`transformReceipt`）在宿主的凭据回调作用域内接触解密材料。
2. **预览默认零凭据读取**：内置供应商与 GraphAgent 本地自定义供应商的路由均不存储在加密凭据内，`previewRequest` 无需读取凭据即可完成完整预览；只有历史 v2 兼容连接在迁移前仍需读取旧加密路由。
3. **不可变返回与确定性取消**：所有策略回调不得原地修改共享配置或模型事实对象；账号撤权、换 Key、改绑或切换凭据后端立即通过 `AbortSignal` 中止在途尝试并丢弃迟到结果。
