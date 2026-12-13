# 试聊输入区域直接选模型与思考强度

状态：设计待实施。需求日期：2026-12-12。本文记录单轮测试对话的选型调整，任务分解与验收清单见[实施计划](./implementation-plan.md)。

适用于 GraphAgent Web 与 Electron。可调用模型来自[模型目录适配](../../common/core/provider/model-catalog-adaptation/design.md)定义的族模型列表、跨族聚合条目和端点集合；目录解析、端点选择的存储与模型配置界面由该专项维护，本文覆盖试聊页面、聊天请求和全局测试绑定的退役。

## 1. 范围与既有文档的关系

本轮包含三项：

1. 移除「用于测试对话」及全局测试绑定，连同为其服务的导航、选择保存和派生状态。
2. 试聊输入区域直接选择模型：候选覆盖当前后端可见的全部账号、供应商及接入点，每次选择明确到账号、模型 ID 和一个端点。
3. 在输入区域调整本次请求的思考强度。

| 既有设计 | 本轮调整 | 继续沿用的内容 |
| --- | --- | --- |
| [单轮测试对话](../design/test-chat-streaming.md) | 用本次明确选择的模型和参数替代全局已保存测试绑定；原生聊天入口增加 Gemini GenerateContent | 原生协议流式输出、单轮问答、取消、思考展示、用量与费用回执 |
| [模型配置交互](../ui/model-configuration/interaction.md) | 移除「用于测试对话」「打开当前测试模型」和测试模型标记 | 供应商与账号范围、草稿保存、继承及修订检查 |
| [业务表结构](../design/business-database.md) | `model_state` 停止保存测试绑定 | `model_configs`、`model_catalogs` 与预置包的表结构 |

试聊候选读取模型目录适配专项的以下结果：

| 输入 | 定义位置 | 试聊中的用途 |
| --- | --- | --- |
| 族模型列表 | [列表来源与完整性](../../common/core/provider/model-catalog-adaptation/design.md#31-列表来源与完整性) | 提供各账号已取得的目录与有效手工登记 |
| 跨族聚合条目 | [「全部」协议族与模型 ID 聚合](../../common/core/provider/model-catalog-adaptation/design.md#34-全部协议族与模型-id-聚合) | 同一账号的跨族同 ID 模型合并为一个选择项 |
| `executableEndpoints` | [自动支持集合与用户选择](../../common/core/provider/model-catalog-adaptation/design.md#42-自动支持集合与用户选择) | 判断模型在该账号下是否存在可执行端点 |

本轮涉及的行为以本文为准，其余规则继续使用原设计，已有文档中的历史阶段记录保持原样。请求通路沿用[项目架构](../../architecture.md#21-产品-service-与共享传输)规定的 Service → 共享传输 → 产品 Hono → Core。

## 2. 现状

截至需求日期，代码存在以下关系：

- 试聊使用全局测试绑定。模型详情的「用于测试对话」把选择保存到 `model_state` 的 `selected_config_id`、`operation_id`、`profile_id`、`binding_revision`；试聊页读取快照中的 `GraphModelSnapshot.savedSelection` 得到当前模型、可用状态和参数，没有已保存的测试模型时提示前往模型配置。
- `readSavedCall` 按全局测试绑定读取配置行并解析调用。原生聊天代理的三个入口和单轮 JSON 入口都经过它；原生聊天请求执行期间，全局测试选择或绑定修订发生变化时在途请求终止。
- 原生聊天入口登记了 OpenAI Chat、OpenAI Responses、Anthropic Messages 三种。Gemini GenerateContent 已有端点描述和 Core 能力，页面请求、代理执行和响应读取尚未接入。
- 原生请求通过本地请求头携带实例、后端上下文、设置修订和绑定修订，模型信息取自已保存的测试选择。

现状入口：[聊天契约](../../../packages/contract/src/graph-agent/chat.ts)、[调用解析](../../../apps/graph-agent/src/server/model-service.ts)、[聊天服务](../../../apps/graph-agent/src/server/chat-service.ts)、[原生代理入口](../../../apps/graph-agent/src/server/native-proxy-routes.ts)、[配置存储](../../../apps/graph-agent/src/server/model-repository.ts)、[试聊页面](../../../apps/graph-agent/ui/src/pages/TestChatPage.vue)。

本轮以请求为单位表达选择：页面状态保存当前选择与临时参数，每次发送把当前选择固定为该次请求的调用身份。

## 3. 移除全局测试绑定

移除以下界面元素：

| 位置 | 移除的元素 |
| --- | --- |
| 模型详情 | 「用于测试对话」按钮、「前往测试对话」导航、「当前测试模型」状态标记 |
| 模型配置页顶部 | 「打开当前测试模型」 |
| 模型目录列表 | 已保存测试模型的「测试中」标记 |
| 删除自定义供应商的影响提示 | 「当前测试模型」一行 |

移除 `saveModelSelection`、`SaveModelSelectionRequest`、`GraphModelSnapshot.savedSelection`、`FamilyModelItem.isSavedTestModel` 及 `selection/save` 命令，服务端与前端同步删除。`readSavedCall` 改为按请求中明确指定的 `selection` 解析调用（5.2）。移除与聊天入口的切换同批交付，批次内先完成按请求解析。

`model_state` 保留活动包、上一预置包和设置修订的职责。`selected_config_id` 及测试操作、IO 与绑定字段在业务库结构迁移中退役，旧测试选择随之丢弃，原配置行保留；字段采用清空取值还是随表重建删除，见第 6 节的待决项。模型的端点支持集合按自动模式读取，规则见模型目录适配的[保存、继承与迁移](../../common/core/provider/model-catalog-adaptation/design.md#44-保存继承与迁移)。

## 4. 候选范围与交互

试聊底部输入框的工具栏加入模型选择器和思考强度选择器，直接在输入区域完成选型。

```mermaid
flowchart LR
  CATALOG["各账号已取得的族目录<br/>完整分页结果"] --> LIST["族模型列表与跨族聚合条目"]
  MANUAL["有效手工登记"] --> LIST
  LIST --> TYPE["类型含 text-llm<br/>且调用组合支持文本输入与回答"]
  TYPE --> EXE["executableEndpoints 中的文本端点<br/>请求构建、代理执行与响应读取已适配"]
  EXE --> CAND["试聊候选<br/>按账号、供应商、接入点分组"]
  CAND --> PICK["选择项<br/>账号、模型 ID 与一个端点"]
  PICK --> CALL["本次调用<br/>固定身份、参数、价卡与修订"]
```

候选覆盖当前后端可见的全部账号、供应商及接入点。候选从各账号已取得的完整目录和有效手工登记生成，以账号各协议族目录为准；公开站点目录只为其中已有的模型补充字段。尚未读取目录的账号显示加载状态并提供读取动作，远端发现由用户触发。

可选择项同时满足：

1. 模型类型包含 `text-llm`，且当前调用组合支持文本输入和文本回答。
2. 该模型有效支持集合内存在真实可执行的文本端点。
3. 账号可见、启用、有权访问，当前绑定有效。
4. 当前端点具有已完成的请求构建、代理执行和响应读取适配。

已适配的判定依据是端到端能力：页面请求、代理执行和响应读取三部分都已完成。当前原生聊天代理登记了 Chat、Responses、Anthropic 三种入口；Gemini 已有类型描述和 Core 能力，本轮补齐页面请求、代理和 JSON/SSE 读取后进入候选。

选择项显示模型名称、供应商、接入点、账号和协议，相同 ID 在不同账号下是不同选项。一个模型有多个可执行端点时，在该模型下选择具体端点。每次选择都明确到账号、模型 ID 和一个端点。

同一账号的跨族同 ID 模型按聚合条目展示一次，其 Responses、Messages 等端点均可选择。切换端点后，请求改用该族的字段变体、绑定及模型参数。

没有可调用模型时输入区域保持可见，并说明原因（目录未加载、授权缺失或协议未适配）。模型选择和临时参数是当前页面状态；切换到不可见账号或后端时清除相关选择。

## 5. 本次参数与请求身份

### 5.1 本次思考强度

选中模型后读取其有效配置作为本次参数基线。思考强度是页面级临时参数，只影响本页面的后续发送；模型默认配置和其他标签页保持不变。

候选强度沿用既有顺序：参数模板候选、模型 `effortLevels`、通用档位。「使用模型默认」清除临时强度，发送时按模型默认配置构建；选择具体档位则显式发送该强度。

| 模型思考能力 | 输入区域行为 |
| --- | --- |
| `reasoningMode = effort` 且允许强度参数 | 可调整支持档位；保留思考开关及其既有语义 |
| `thinkingEnabled = false` | 强度不生效；重新启用后才参与构建 |
| `none` | 不提供强度控件，请求不带强度参数 |
| `native-state` 或能力未知 | 显示能力状态，按既有协议默认规则构建 |

切换模型或端点时重新读取其参数和强度候选；临时强度不属于新候选档位时改用模型默认。输入草稿保留；生成期间锁定模型和强度选择，停止当前请求后可切换。当前回答和费用标识发送时的模型、账号、端点与参数。

### 5.2 请求携带调用身份

试聊请求明确携带 `selection`、本次参数以及实例、后端上下文、设置修订、绑定修订。`selection` 沿用现有 [`ModelSelection`](../../../packages/contract/src/common/dto/model.ts) 结构：`providerId`、`accountId`、`modelId` 和端点 `protocol`。

原生代理通过受控本地请求头或等效契约携带调用身份，与上游 body 分离，本地控制字段在上游请求中剥离。服务端校验 URL 所属协议、所选端点、精确模型 ID 与实际 body 一致后，按 `selection` 指定的账号及其凭据发起调用。

```mermaid
sequenceDiagram
  actor U as 用户
  participant P as 试聊页面
  participant G as GraphAgent 原生代理入口
  participant M as 模型服务
  participant C as Core
  participant UP as 该账号绑定的上游
  U->>P: 选择账号、模型、端点与思考强度并发送
  P->>G: 原生请求体，以及携带修订与调用身份的本地请求头
  G->>M: 按 selection 解析调用
  M->>M: 校验账号可见、启用、授权、绑定与修订
  M-->>G: 固定的身份、参数、价卡与修订
  G->>G: 校验 URL 所属协议、端点、模型 ID 与请求体一致
  G->>C: 按同一编译链构建出站请求
  C->>UP: 注入本次认证并转发
  UP-->>C: 原生 SSE 或 JSON
  C-->>G: 转发获准的响应字节
  G-->>P: 响应头返回本地调用 ID，流式返回正文
```

请求预览和实际发送使用同一份临时参数和同一调用编译链。原生代理与兼容的单轮 JSON 入口都按本次 `selection` 解析调用。

每次调用固定身份、参数、价卡和修订。执行资格逐次请求校验，候选项的可用状态用于页面展示。停止、离页、撤权、换 Key 或相关绑定失效时取消当前请求；取消与费用查询按原有调用 ID 处理。页面上的选择变化只影响后续请求。

## 6. 实施、验收与待决事项

任务分解、依赖与验收清单见[实施计划](./implementation-plan.md)。本轮在模型目录适配实施计划的阶段 1、3 之后进行：契约中的端点集合与聚合条目、端点选择存储就位后，试聊候选和按请求选型才有输入。

实施时更新单轮测试对话、模型配置交互、业务表结构和前端服务契约中的事实性说明，并从实施记录链接本文；既有阶段验收记录保留为历史。

| 待决项 | 影响 | 解决时点 |
| --- | --- | --- |
| 原生代理携带调用身份的具体形式（本地请求头字段或等效契约） | 决定契约 `chat.ts` 与 `native-proxy-routes.ts` 的改动范围 | 实施计划阶段 2 开始前 |
| `model_state` 四个旧字段的退役方式 | 清空取值并保留列时，v1→v2 数据升级读取 `selected_config_id` 的逻辑保持不变；重建表删列时须同步调整该升级 | 实施计划阶段 2 开始前 |
| 试聊输入区的线框原型 | 作为选择器与强度控件的实现和评审依据 | 实施计划阶段 2 的界面实现前 |
