# 正式 Chat 模式升级与输入区选型设计

状态：四个阶段均已实施交付（阶段 4 Gemini GenerateContent 已于 2026-12-19 接入）。需求日期：2026-12-12（2026-12-15 升级为正式 Chat 模式）。本文定义将原单轮试聊升级为正式 `Chat` 模式入口、移除全局测试绑定、在输入区域直接选择模型/端点与思考强度，以及对齐正式聊天请求管线顺序的技术方案。任务分解与验收清单见[实施计划](./implementation-plan.md)。

适用于 GraphAgent Web 与 Electron。可调用模型来自[模型目录适配](../model-catalog-adaptation/design.md)已交付的账号级聚合目录、手工登记和 `executableEndpoints`；目录解析、端点选择存储与模型配置界面仍由该专项维护。

## 1. 范围、阶段边界与既有文档关系

本轮将原「测试对话」升级为正式 `Chat` 模式的首个可用切片，交付五项内容：

1. **正式 Chat 模式入口与上下文**：页面与导航升级为「对话（Chat）」，固定绑定 `chat-restricted` 受限安全策略且 UI 隐藏安全策略选择器；由服务端权威组合 Chat 模式系统提示词与宿主环境快照。
2. **移除全局测试绑定**：退役「用于测试对话」及相关导航、选择保存、`isSavedTestModel` 派生状态，并通过业务库第 7 号迁移删除 `model_state` 的五个测试绑定列。
3. **输入区域直接选型与思考控制**：候选覆盖当前后端可见的全部账号、供应商与接入点，每次选择明确到账号、模型 ID 与一个文本端点；输入区支持调整本次思考开关与思考强度。
4. **请求管线对齐正式聊天顺序，保留各协议原生透明代理**：按 `Admit → Compose → Prepare → Stream` 顺序执行准备与流式发送；现阶段每个协议继续走各自的原生透明代理，不引入统一抽象中间层，也不做跨协议翻译，同时不做费用结算与上下文/Token 统计等响应解析，保持请求响应链路足够简单。
5. **文档拆分重组**：拆分原 `test-chat-streaming.md`，将原生透明代理与正式 Chat 流式呈现归位，与 `02_conversation-and-messaging.md`、`07_modes-and-environment.md` 保持一致。

### 本轮与后续阶段的边界

| 能力 | 本轮状态 | 说明 |
| --- | --- | --- |
| Chat 模式提示词与宿主环境快照 | **本轮交付** | 由服务端生成，按协议原生槽位注入，显式声明当前无工具边界 |
| 输入区跨账号选模型/端点与临时思考强度 | **本轮交付** | 替代全局测试绑定，经 `prepare` 固定上下文后以 `prepareId` 调用代理 |
| OpenAI Chat / Responses / Anthropic Messages 原生代理与流式渲染 | **本轮交付** | 各自走原生透明代理，仅解析正文、公开思考与结束原因，复用 OmniChat 0.4.5 与 `ActivityPanel` |
| Gemini GenerateContent 文本端点 | **已交付（最后独立阶段）** | 额外协议支持，不阻塞前面阶段的 Chat 模式与绑定退役交付；模型名在路径、以动作选择流式，登记后自动进入 Chat 候选 |
| 费用结算、延迟回执、上下文/Token 统计 | **留待后续阶段** | 本轮代理与页面不做旁路 usage 观察、Token 统计与费用估算/实扣，保持请求响应简单 |
| 会话历史、消息与会话持久化、附件、`agentTempDir`、联网工具、Agent Loop 与 ToolCall | **留待后续阶段** | 本轮为单轮无历史纯文本交互，不新增会话或消息业务表 |

### 与既有文档的关系

| 既有设计 | 本轮调整 | 继续沿用的内容 |
| --- | --- | --- |
| 原 `test-chat-streaming.md` | 拆分重组：透明代理与安全边界迁入[原生协议透明代理](../../graph-agent/design/native-proxy.md)；Chat 流式展示与 OmniChat 接线整合至本文及[02 消息聊天](../../graph-agent/design/02_conversation-and-messaging.md) | 4 MB 入站校验、防回显滑窗、原生 SSE/JSON 正文与思考展示、取消 |
| [02 消息聊天](../../graph-agent/design/02_conversation-and-messaging.md) | 衔接说明从「测试对话」更新为「Chat 模式单轮切片」并承接正式对话的流式呈现规则 | Conversation / ChatMessage / AgentInbox / SessionRoute 目标对象与群聊/挂起机制 |
| [07 模式与环境](../../graph-agent/design/07_modes-and-environment.md) | 落地 `Chat` 模式的首个可用切片：`chat-restricted` 固定隐藏、无项目绑定、Chat 提示词与环境快照 | `Chat` / `Work` 正交边界、四档 Work 安全策略与多目录环境模型 |
| [模型配置交互](../model-configuration/interaction.md) | 移除「用于测试对话」「打开当前测试模型」和测试模型标记 | 供应商与账号范围、草稿保存、继承及修订检查 |
| [业务表结构](../../graph-agent/design/business-database.md) | 通过第 7 号迁移删除 `model_state` 的五个测试绑定列，并清理孤儿空配置行 | `model_configs`、`model_catalogs`、`model_rate_cards` 与预置包结构 |

### 依赖的模型目录适配输入

| 输入 | 定义位置 | Chat 候选中的用途 |
| --- | --- | --- |
| 账号级聚合目录 | [缓存、解析与能力判定](../model-catalog-adaptation/design.md#33-缓存解析与能力判定) | 每个可见账号一份已保存目录；同一 `modelId` 只有一条记录，候选在该记录下展开端点 |
| 手工登记 | [保存、继承与迁移](../model-catalog-adaptation/design.md#44-保存继承与迁移) | `manual-only` 账号和目录中的手工模型；登记不绑定 `bindingRevision` |
| `executableEndpoints` | [自动支持集合与用户选择](../model-catalog-adaptation/design.md#42-自动支持集合与用户选择) | 候选端点取该集合与已登记 `nativeChatPaths` 的交集 |
| 账号目录摘要 | [「全部」协议族与模型 ID 聚合](../model-catalog-adaptation/design.md#34-全部协议族与模型-id-聚合) | `accountCatalogs` 区分未读取、不完整和仅手工登记，并提供现有刷新动作 |

请求通路沿用[项目架构](../../architecture.md#21-产品-service-与共享传输)规定的 `Service → 共享传输 → 产品 Hono → Core`。

## 2. 现状与核心调整点

当前代码存在以下耦合与缺口：

- **全局测试绑定耦合**：模型详情「用于测试对话」写入 `model_state` 的 `selected_config_id`、`protocol`、`operation_id`、`profile_id`、`binding_revision`；若该模型原本无任何覆盖，还会经 `ensureRow` 在 `model_configs` 创建空行。`ModelListItem`、`ModelDetailView`、`FamilyModelItem` 携带 `isSavedTestModel`。
- **试聊依赖已保存选择且无 Chat 上下文**：`TestChatPage.vue` 读取 `GraphModelSnapshot.savedSelection`，通过 `previewRequest` 获取模板后在前端替换单条纯文本用户消息，不含 Chat 模式提示词与宿主环境快照；切换 `identity` 会清空草稿与历史展示并重建 `<OmniChat>`。
- **原生代理未携带按次选择与临时参数**：`readSavedCall` 从 `model_state` 读取绑定，无法表达单次请求临时调整后的思考开关/思考强度，若前端修改强度会导致 `validateNativeBody` 与模型默认 `RequestPlan` 冲突。
- **协议接入现状**：`nativeChatPaths` 已登记 `openai-chat`、`openai-responses`、`anthropic-messages`；`gemini-generate-content` 已有 Core 基础编码和目录映射，代理入口与响应流解析延后至最后独立阶段补齐。

现状入口：[聊天契约](../../../packages/contract/src/graph-agent/chat.ts)、[调用解析](../../../apps/graph-agent/src/server/models/service.ts)、[聊天服务](../../../apps/graph-agent/src/server/chat/service.ts)、[原生代理入口](../../../apps/graph-agent/src/server/native-proxy/routes.ts)、[配置存储](../../../apps/graph-agent/src/server/models/repository.ts)、[业务库迁移](../../../apps/graph-agent/src/platform/business-database.ts)、[启动升级器](../../../apps/graph-agent/src/server/startup/graph-agent-upgrader.ts)、[对话页面](../../../apps/graph-agent/ui/src/pages/TestChatPage.vue)。

## 3. 移除全局测试绑定与数据库迁移（v7）

### 3.1 界面与接口清理

移除以下界面元素与契约符号：

| 位置 | 移除的元素 |
| --- | --- |
| 模型详情（`ModelFactsPanel.vue`） | 「用于测试对话」按钮、「前往测试对话」导航、「当前测试模型」状态标记 |
| 模型配置页顶部（`ModelsPage.vue`） | 「打开当前测试模型」 |
| 模型目录列表（`CatalogPanel.vue`） | 已保存测试模型的「测试中」标记 |
| 删除自定义供应商影响提示（`CustomProvidersPanel.vue`） | 「当前测试模型」一行 |
| 导航与事件（`App.vue`） | 首页导航从「测试对话」更名为「对话」，清理已无来源的测试跳转事件 |

服务端与契约同步删除 `saveModelSelection`、`SaveModelSelectionRequest`、`GraphModelSnapshot.savedSelection`、`selection/save` 命令、`ModelRepository.select`，以及 `ModelListItem`、`ModelDetailView`、`FamilyModelItem` 上的 `isSavedTestModel`。端点勾选计算中的 `savedSelection` 参数表示 `endpoints.selected`，属于模型配置，保持不变。

### 3.2 数据库第 7 号迁移方案（已定稿）

本轮**不新增**会话或消息表，仅在 `apps/graph-agent/src/platform/business-database.ts` 的 `migrations` 末尾追加**第 7 号迁移**退役全局测试绑定，不改动已落地的第 1–6 号迁移及校验和：

1. **采用重建表删列（而非留列清空或 `ALTER TABLE DROP COLUMN`）**：
   - `model_state.selected_config_id` 带有 `REFERENCES model_configs(id) ON DELETE SET NULL` 外键，SQLite 不允许对参与外键的列执行 `ALTER TABLE DROP COLUMN`。
   - 沿用第 5 号迁移已验证的重建模式，将 `model_state` 精简为 4 列：
     ```sql
     CREATE TABLE model_state_next (
       id INTEGER PRIMARY KEY CHECK(id=1),
       settings_revision TEXT NOT NULL,
       active_pack TEXT NOT NULL,
       previous_pack TEXT
     );
     INSERT INTO model_state_next(id, settings_revision, active_pack, previous_pack)
       SELECT id, settings_revision, active_pack, previous_pack FROM model_state;
     DROP TABLE model_state;
     ALTER TABLE model_state_next RENAME TO model_state;
     ```
2. **清理孤儿空配置行**：
   - 过去点击「用于测试对话」会经 `ensureRow` 在 `model_configs` 插入 `model_type IS NULL` 且 `config_json = '{}'` 的空行以承载外键。
   - 第 7 号迁移在重建 `model_state` 后，在事务内扫描 `model_configs`，删除满足 `model_type IS NULL` 且经 `isConfigEmpty(doc, null)` 判定为空的孤儿行；所有含覆盖、端点选择、手工登记、显示名或已确认类型的配置行保持不变。
3. **启动身份升级器兼容**：
   - `apps/graph-agent/src/server/startup/graph-agent-upgrader.ts` 的 `inspectGraphSqlite` 读取 `model_state` 前先检查 `stateCols.has("selected_config_id") && stateCols.has("binding_revision")`。
   - 对仍带旧列的历史库（启动升级在打开业务库执行 v7 之前运行），既有测试绑定修订重算继续正常工作；对已完成 v7 的库，直接跳过该段而不报错。
4. **配套仓储与测试更新**：
   - `GraphModelRepository` 的 `ModelState` 精简为 `{ revision, active, previous }`。
   - `business-database.test.ts` 中历史 v5→v6 回放用例同步兼容最新迁移版本 v7，并新增 v6→v7 专项用例验证删列、保留有效 `model_configs` 及清理孤儿空行。

## 4. 正式 Chat 模式交互与候选范围

### 4.1 页面定位与模式边界

- 侧栏与页面标题为**「对话」**，标注 `Chat 模式`。遵循[07 模式与环境](../../graph-agent/design/07_modes-and-environment.md#32-chat-聊天模式)：不绑定项目，强制生效 `chat-restricted` 固定受限安全策略，**界面隐藏安全策略选择器**。
- 页面明确提示当前阶段为**单轮独立问答**（自动附带 Chat 模式提示词与宿主环境快照，暂不保留多轮历史与工具调用），并提供「新对话」清空按钮。
- 顶部提供轻量的**「环境与请求预览」**抽屉入口（默认折叠），只读展示当前 Chat 提示词、环境快照、本地控制头与编译后的原生请求体（零上游调用，敏感凭据脱敏）。

### 4.2 候选范围与状态行为

```mermaid
flowchart LR
  CAT["各可见账号已保存的聚合目录"] --> LIST["按 modelId 列出的模型"]
  MANUAL["有效手工登记"] --> LIST
  LIST --> TYPE["modelType 为 text-llm<br/>且调用组合支持文本输入与回答"]
  TYPE --> EXE["executableEndpoints<br/>与已登记 nativeChatPaths 的交集"]
  EXE --> CAND["对话候选<br/>按账号、供应商、接入点分组"]
  CAND --> PICK["页面选择<br/>账号、模型 ID 与一个文本端点"]
  PICK --> CALL["本次调用<br/>固定身份、Chat 上下文、参数与修订"]
```

候选覆盖当前后端可见的全部账号、供应商及接入点，直接读取已保存聚合目录和有效手工登记，不调用分页列表接口，也不自动发起远端目录刷新。

| 账号目录状态 | 选择器展示与行为 |
| --- | --- |
| 发现模式会远端拉取且未读取 | 标为「目录未读取」，提供行内「读取目录」按钮调用现有 `refreshCatalog` |
| 目录不完整 | 使用快照中仍有效的模型，标为「目录不完整」并提供「刷新」按钮 |
| `manual-only` | 仅列出符合条件的手工登记模型，不显示远端读取按钮 |
| 授权不可用或凭据锁定 | 标明原因，不列出可执行模型 |
| 目录就绪 | 列出符合条件的模型 |

可选择项同时满足四项条件：
1. `modelType === "text-llm"` 且调用组合支持文本输入与文本回答；`modelType` 为空或含 `catalogAnomaly` 的模型排除。
2. 端点属于模型的 `executableEndpoints`，且 `supportedModelTypes` 包含 `text-llm`。
3. 账号可见、启用、有权访问且当前端点绑定有效。
4. 端点协议已登记在 `nativeChatPaths`（`openai-chat`、`openai-responses`、`anthropic-messages` 与 `gemini-generate-content`）。

### 4.3 输入区选型、草稿与回答状态规则

- **模型选择器（顶部供应商切换 + 简洁单行模型列表）**：
  - 触发按钮仅展示模型图标与模型名称，不捆绑思考强度文字。
  - 弹出层顶部放置供应商切换条（支持「全部供应商」或切换到具体供应商，展开侧边供应商列表），其下为模型搜索框（按名称或模型 ID 筛选）。
  - 打开弹出层时，若当前已有已选模型且其所属供应商仍在候选列表内，默认选中当前供应商并自动滚动定位到当前已选模型；无已选模型时默认展示「全部供应商」。
  - 列表按**账号（含接入点）分组**，每条模型保持简洁单行展示（图标 + 模型名 + 选中勾选，不捆绑思考强度）。跨账号同 ID 模型分别位于各自账号分组下；目录未读取与不完整账号在分组头展示状态与行内「读取目录 / 刷新」动作。
- **协议端点选择器（折叠为协议族图标下拉）**：
  - 输入区工具栏不平铺长协议名，折叠为紧凑的**协议族图标下拉按钮**（复用 OpenAI / Anthropic / Gemini 协议族图标，悬停提示当前端点全名）。
  - 点击展开当前所选模型在该账号下的全部可执行文本端点（标注图标、端点名称与相对路径），切换端点后按该端点的合并配置重读字段、绑定与思考参数；单端点模型仍保留协议族图标展示当前协议。
- **思考强度与开关（两行纯色离散滑块）**：

| 模型思考能力 | 输入区控件行为 |
| --- | --- |
| `reasoningMode = effort` | 工具栏展示思考图标与当前强度按钮；点击弹出两行控制卡（不展示模型名称）：第 1 行为左侧标准开关（Toggle Switch，不使用闪电图标）、中间当前强度文案、右侧「恢复模型默认」重置按钮；第 2 行为纯色填充的离散档位滑块条（按参数模板 → 模型 `effortLevels` → 通用档位顺序生成刻度点，不含渐变特效）。关闭思考时滑块置灰禁用且不发送强度参数 |
| `reasoningMode = toggle` | 仅提供思考开关与「恢复模型默认」，不显示强度滑块 |
| `none` 或 `native-state` | **不展示任何思考控件或状态信息**；`none` 请求不带思考或强度参数，`native-state` 按既有协议默认规则构建 |
| 能力未知（`unknown`） | 不展示强度控件，按既有协议默认规则构建 |

- **默认选择与页面状态**：当前选择和临时思考参数是页面级状态。前端可在本地存储（如 `localStorage`）记住上一次有效选择的四元组 `(providerId, accountId, modelId, protocol)` 作为回访默认值；加载候选后校验其仍在候选集合内，失效、切换后端或账号不可见时自动清除选择。
- **草稿与已有回答保护**：切换模型、端点或思考参数时，**保留输入草稿**，且**不清空**上一轮已完成的回答。每轮助手回复固定标注**发送时**的模型、账号、供应商/接入点、端点协议与思考设置，不随后续改选变化。`<OmniChat>` 仅以 `instanceId + contextId` 作为组件 key。
- **切换与锁定规则**：切换模型或端点时按目标端点重新读取合并后的有效参数与强度候选（远端基线含 `fieldDiffs` → offering 公共与端点覆盖 → 账号公共与端点覆盖）；若当前临时强度不在新候选档位内，自动回退为「使用模型默认」。生成期间锁定模型、协议图标与思考控件，停止请求后恢复可切换。
- **空状态与 SSE 同步**：没有可调用模型时输入区域保持可见（发送按钮禁用）并给出具体原因（目录未读取、授权缺失或协议未适配）及对应操作入口（读取目录 / 前往模型配置）。收到 `bindings`、`catalogs`、`model-settings` 变更事件时重读候选清单。

## 5. 正式 Chat 请求管线与原生透明代理

本轮将请求执行顺序对齐[03 Agent Loop](../../graph-agent/design/03_agent-loop-dispatch-and-execution.md#41-正常执行路径)的正式管线（`Admit → Compose → Prepare → Stream`；费用结算与上下文/Token 统计留待后续预算账本阶段，本轮不做），同时严格保持**各协议独立原生透明代理、无统一抽象中间层、无跨协议翻译**。所有业务参数与选型上下文在 `prepare` 阶段一次收口并初始化为服务端上下文状态；透明代理处仅携带一个初始化完成的上下文状态 ID（`X-GraphAgent-Prepare-Id`），其余所有值（含 `model`、思考强度与开关、系统提示词、消息等）均走对应协议的原生格式，不传递多余的内部状态请求头。

```mermaid
sequenceDiagram
  actor U as 用户
  participant P as 对话页面（Chat）
  participant PREP as GraphAgent Chat 准备入口
  participant PROXY as GraphAgent 原生透明代理
  participant M as 模型服务 & Core 编译链
  participant UP as 账号绑定上游

  U->>P: 选择账号/模型/端点与思考参数，输入问题并发送
  P->>PREP: POST /chat/prepare（selection + 临时思考参数 + 修订）
  PREP->>M: 1. Admit：校验账号、授权、绑定、端点与修订
  PREP->>PREP: 2. Compose：生成权威 Chat 模式提示词与宿主环境快照
  PREP->>M: 3. Prepare：按协议原生槽位编码 + 4 步编译链，登记上下文状态 prepareId
  PREP-->>P: 返回 prepareId、原生请求体模板与脱敏预览摘要

  P->>P: 将用户输入填入该协议原生位置并按能力开启 stream
  P->>PROXY: 4. Stream：POST /proxy/{family}/v1/...（纯原生 Body + 仅 X-GraphAgent-Prepare-Id）
  PROXY->>PROXY: 按 prepareId 取出初始化上下文，校验协议、TTL、实时授权与绑定
  PROXY->>M: 轻量还原/校验原生 Body 中的目标值（model、effort 等）并运行 validateNativeBody
  PROXY->>UP: 剥离 X-GraphAgent-Prepare-Id，注入本次认证并转发原生请求
  UP-->>PROXY: 原生 SSE 或 JSON
  PROXY-->>P: 防回显检查后直接透传获准字节（不做旁路 usage 或费用解析）
```

### 5.1 Compose：服务端权威 Chat 模式提示词与环境快照

由 GraphAgent 服务端（而非前端硬编码）组合本轮 Chat 上下文，复用 [03 提示词组合](../../graph-agent/design/03_agent-loop-dispatch-and-execution.md#5-提示词组合)的区块语义（本轮仅启用无持久化的最小子集）：

1. **宿主策略与身份区块（`host-policy` + `identity`）**：
   - 声明当前为 GraphAgent 正式 `Chat` 模式助手，固定受限安全策略 `chat-restricted`，不绑定任何代码项目或外部工作区。
   - **显式声明当前阶段无工具能力**：当前对话为单轮纯文本模式，未挂载文件读写、终端执行、联网检索或 Subagent 工具，不得虚构工具调用结果或声称已访问本地文件。
2. **动态环境区块（`environment`）**：
   - 仅注入宿主权威脱敏事实：当前本地日期时间与时区、运行平台（OS 与架构、Desktop/Web 宿主形态）、工作模式 `chat`、安全策略 `chat-restricted`、当前所选模型/端点及上下文与输出上限摘要。
   - 严禁注入凭据、本机敏感路径、账号邮箱或未授权数据。

### 5.2 Prepare：上下文初始化与各协议原生槽位编码

服务端准备入口（`POST /api/v1/graph-agent/chat/prepare`，接收 `instanceId`、`contextId`、`expectedSettingsRevision`、`expectedBindingRevision`、`selection`、可选思考参数覆写 `thinkingEnabled` / `effort` 以及可选 `previewOnly`）与页面「环境与请求预览」抽屉共用同一编译链：

1. **Admit 与参数门控**：核验账号可见性、启用状态、凭据授权、端点处于 `executableEndpoints ∩ nativeChatPaths`、绑定与配置修订一致；当 `thinkingEnabled === false` 或 `reasoningMode === "none"` 时强制停用思考并清空 `effort`；显式指定 `effort` 时校验其属于该模型/端点的合法候选档位。
2. **原生系统指令编码**：将 Compose 产出的 Chat 系统提示词与环境快照写入所选协议的原生系统槽位：
   - `openai-chat`：`messages` 首条 `{ role: "system", content: <chatSystemPrompt> }`
   - `openai-responses`：顶层 `instructions: <chatSystemPrompt>`（自然满足 Codex Responses 的 `requiredNonEmptyStrings: ["instructions"]` 约束，取代旧测试占位文案）
   - `anthropic-messages`：顶层 `system: <chatSystemPrompt>`
   - `gemini-generate-content`：顶层 `systemInstruction: { parts: [{ text: <chatSystemPrompt> }] }`
3. **4 步编译与上下文状态登记**：经由既有 4 步管道（`buildBaseRequestPlan → transformRequestPlan → encodeProtocolDraft → transformProtocolRequest → applyUserExtensions`）输出原生请求体模板。
   - 当 `previewOnly !== true` 时，服务端在内存中登记短生命周期、单次消费的上下文状态对象并返回不透明 UUID `prepareId`，其内部绑定固定后的 `instanceId`、`contextId`、`selection`、`account`、`bindingRevision`、`RequestPlan`、有效参数与实时检查函数 `check()`；带短 TTL（默认 5 分钟），后端切换或服务停止时统一清空。
   - 当 `previewOnly === true` 时仅返回脱敏预览结果，不登记 `prepareId`。模型配置页的 `previewRequest` 继续服务配置页草稿预览，职责与 Chat 准备解耦。

### 5.3 Stream：单状态 ID 透明代理与轻量原生目标值还原

原生透明代理继续按协议族划分固定路径（`/api/v1/graph-agent/proxy/openai/v1/chat/completions`、`/proxy/openai/v1/responses`、`/proxy/anthropic/v1/messages`、`/proxy/gemini/v1beta/models/<model>:<action>`）。聊天请求体保持各协议 100% 原生 JSON，**除唯一本地控制头 `X-GraphAgent-Prepare-Id` 外，不再传递任何 `Provider-Id` / `Account-Id` / `Model-Id` / `Settings-Revision` / `Binding-Revision` / `Effort` 等额外内部状态头**（`X-GraphAgent-Prepare-Id` 在出站前剥离）：

| 机制 | 行为规则 |
| --- | --- |
| 唯一上下文状态头 | 仅读取 `X-GraphAgent-Prepare-Id`，在服务端查找对应已初始化上下文并标记消费（防重放）。若状态不存在、已过期、已消费、服务已重启、当前后端 `contextId` 已切换，或 URL 所属协议与上下文 `protocol` 不一致，立即在读取凭据前拒绝。 |
| 原生格式与轻量还原转换 | `model`、`reasoning_effort` / `reasoning.effort` / `output_config.effort`、`generationConfig.thinkingConfig.thinkingLevel`、`thinking` 等全部按对应协议原生字段出现（Gemini 的型号在 URL 路径段中）。代理层依据已初始化的上下文状态（`RequestPlan`、路由规则与供应商策略）对原生请求做轻量的目标值还原与一致性校验：按协议原生位置核对或还原解析后的目标 `upstreamModelId`、有效思考字段与模板消费规则，再执行 `validateNativeBody` 校验全部必填与禁用约束，全程不跨协议翻译。 |
| 实时授权核验与出站 | 校验通过后执行上下文的实时 `check()`（核验账号仍可见/启用/有权访问且该端点绑定修订未失效），随后仅读取一次凭据注入认证头并转发至上游。 |
| 兼容单轮 JSON 入口 | `POST /api/v1/graph-agent/chat` 同步改为按请求携带的 `selection` 与可选思考参数走同一套 Admit → Compose → Prepare 管线。 |

### 5.4 在途取消与响应读取边界

- **在途取消边界**：单次调用固定开始时的身份、参数与绑定修订。流式期间的 `watchCall` 仅监控本次调用的账号可见性/启用/授权与该端点的有效绑定修订；**其他模型的配置修改或无关目录刷新不会中断在途流**。停止按钮、离页、撤权、端点改绑或后端切换立即取消上游 fetch 并释放资源。
- **极简响应路径（不做费用结算与 Token 统计）**：代理层仅执行防回显滑窗并透传原生 SSE/JSON 字节，不做旁路 `usage` 解析、价卡锁定或延迟费用回执追踪；前端 `native-chat-reply.ts` 仅提取正文、公开思考与结束原因送入 OmniChat 0.4.5 渲染，不展示 Token 用量或费用结算条。费用结算与上下文 Token 统计留待后续预算账本阶段统一接入。

## 6. 后续协议支持与待决事项

### 6.1 Gemini GenerateContent（最后独立阶段）

`gemini-generate-content` 在最后独立阶段接入，与另外三种协议共用同一套 Admit → Compose → Prepare → Stream 管线和 `X-GraphAgent-Prepare-Id` 上下文头；登记进 `nativeChatPaths` 后，具备可执行文本端点的模型自动进入 Chat 候选。其余协议把模型放在请求体并用 `stream` 字段选择流式，Gemini 把两者都放在 URL，由此产生以下规则：

| 环节 | 规则 |
| --- | --- |
| 本地路径 | `/api/v1/graph-agent/proxy/gemini/v1beta/models/{model}:generateContent`，流式为 `…/{model}:streamGenerateContent?alt=sse`；流式动作必须且只能携带 `alt=sse`，非流式动作不接受查询参数 |
| 请求体 | Chat 提示词与环境快照写入顶层 `systemInstruction: { parts: [{ text }] }`，用户输入写入 `contents[0].parts[0].text`；请求体不含 `model` 与 `stream`，出现 `stream` 字段时在读凭据前拒绝 |
| 前端请求 | `NativeChatRequest` 以 `model` 给出准备结果中的 `upstreamModelId`，以 `stream: true` 选择流式动作；`Accept` 随之为 `text/event-stream, application/json` |
| 代理校验 | 路径中的 `{model}` 只接受本地模型 ID 或 `RequestPlan.upstreamModelId`，上游地址按后者重建并补上 `alt=sse`。思考档位的原生字段是 `generationConfig.thinkingConfig.thinkingLevel`，取值为大写枚举 `MINIMAL` / `LOW` / `MEDIUM` / `HIGH` / `XHIGH`，与本地档位名按大写形式核对与补全 |
| 响应 | `alt=sse` 下每个 `data:` 事件是一个只含新增部件的 `GenerateContentResponse`；按[原生响应流解析](../../graph-agent/design/02_conversation-and-messaging.md#原生响应流解析与-omnichat-呈现)提取 `part.thought === true` 的公开思考摘要与正文，`finishReason` 与 `promptFeedback.blockReason` 给出结束原因 |
| 上游超时 | Web 宿主用 `isNativeChatPath` 识别模型调用并豁免普通请求的 30 秒超时；该识别同时覆盖 `:generateContent` 与 `:streamGenerateContent` 两种上游路径 |

### 6.2 待确认事项

| 待决项 | 说明与建议 | 解决时点 |
| --- | --- | --- |
| 发送新一轮消息时的页面展示行为 | 建议继续「替换当前问答对」并在空状态/页眉提示单轮无历史（同时保留「新对话」清空按钮）；如需在内存里视觉保留多条独立单轮记录（但不发历史给模型），可在界面实现前确认 | 实施计划阶段 2 界面实现前 |
| 刷新页面或重启后是否记住上次选择的模型 | 建议用前端 `localStorage` 记住上次有效 `(providerId, accountId, modelId, protocol)`，候选加载后校验失效则清零，业务库仍不存全局绑定 | 实施计划阶段 2 界面实现前 |
| `POST /api/v1/graph-agent/chat` 兼容单轮 JSON 接口的去留 | 建议本轮按 `selection` + Chat 上下文保留以兼容既有调用与自动化测试，待正式持久化会话（02）落地后再评估退役 | 实施计划阶段 2 开始前 |
