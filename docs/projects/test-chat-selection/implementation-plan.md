# 正式 Chat 模式升级与输入区选型实施计划

状态：四个阶段均已完成。设计依据：[正式 Chat 模式升级与输入区选型设计](./design.md)。交互、Chat 提示词、请求管线、数据库迁移与错误语义以设计为准，本文维护阶段顺序、依赖和验收状态。

## 总体顺序

模型目录适配的阶段 1–7 已交付。本计划分四个阶段推进：先完成候选读取、Chat 模式上下文准备与界面评审，再以一次切换完成正式 Chat 界面、按请求原生代理与全局测试绑定退役（含 v7 迁移），随后完成联调与文档同步；**Gemini GenerateContent 协议适配放在最后独立阶段（阶段 4），不阻塞前面阶段交付**。

```mermaid
flowchart LR
  DEP["模型目录适配<br/>已交付"] --> S1["阶段 1<br/>候选读取与 Chat 上下文准备"]
  S1 --> S2["阶段 2<br/>正式 Chat 界面、按请求代理与 v7 退役"]
  S2 --> S3["阶段 3<br/>双入口联调、文档同步与交付检查"]
  S3 --> S4["阶段 4（独立扩展）<br/>Gemini GenerateContent 原生协议支持"]
```

已交付的输入是账号级聚合目录、五个端点集合、模型级配置与 `GraphModelSnapshot.accountCatalogs`。候选读取直接使用这些结果；分页模型列表仅服务模型配置页。

测试夹具使用虚构模型、路径和凭据。各协议均走各自的原生透明代理，不引入统一抽象中间层或跨协议翻译。

## 阶段 1：候选读取、Chat 上下文准备与界面评审

依赖：模型目录适配已交付的账号级目录与端点集合。

设计引用：[正式 Chat 模式交互与候选范围](./design.md#4-正式-chat-模式交互与候选范围)、[正式 Chat 请求管线与原生透明代理](./design.md#5-正式-chat-请求管线与原生透明代理)。

步骤：

1. 界面评审（设计验证任务）：围绕正式 Chat 模式页面（隐藏安全策略选择器、输入区模型/端点选择器、思考开关与强度控制、环境与请求预览抽屉、空/加载/错误/锁定状态）完成交互评审，确认设计第 6.2 节的待决项后进入阶段 2 界面实现。
2. 候选读取：`apps/graph-agent/src/server/models/service.ts` 新增对话候选读取命令。对每个可见账号读取已保存聚合目录和有效手工登记，按设计第 4.2 节四项条件生成候选；同账号同 `modelId` 聚合为一项并展开可执行文本端点。目录未读取、不完整、`manual-only` 与授权不可用状态按状态表返回，不调用分页列表，也不发起远端刷新。`apps/graph-agent/src/server/models/routes.ts` 注册该命令。
3. Chat 上下文与准备入口：在服务端实现 Chat 模式提示词与宿主环境快照组合器（`host-policy`、`identity`、无工具边界声明与 `environment` 脱敏快照），扩展 Core 协议编码器接受系统指令并写入各协议原生槽位（`messages[0]` / `instructions` / `system`），注册 `POST /api/v1/graph-agent/chat/prepare`（支持 `previewOnly` 预览模式与正式准备模式；正式准备在服务端登记短生命周期、单次消费的初始化上下文并返回 `prepareId`）。
4. 测试：`apps/graph-agent/test/chat/mode.test.ts` 与 Core 测试增加用例——跨账号同 ID 分别列出、单模型多文本端点展开、非文本/未确认类型/`catalogAnomaly`/未登记协议排除、未读取与不完整状态、Chat 提示词与环境快照原生编码（含 Codex `instructions` 合流与零凭据脱敏）、`prepareId` 签发与过期/预览不占位。

验收：

- [x] 两个账号下存在同 ID 文本模型时，候选按账号分别列出并标明供应商、接入点与协议。
- [x] 同账号聚合目录中一个 `modelId` 同时具备 `openai-responses` 与 `anthropic-messages` 可执行文本端点时，候选为一项且两个端点均可选择。
- [x] 图片模型、`modelType` 为空、带 `catalogAnomaly` 以及尚未登记在 `nativeChatPaths` 的端点（含阶段 4 前的 `gemini-generate-content`）均不进入候选。
- [x] 目录未读取与不完整账号按状态返回，候选读取不发起远端发现；`manual-only` 账号仅出现有效手工文本模型且无远端读取动作。
- [x] `POST /api/v1/graph-agent/chat/prepare` 对三种已登记协议分别生成含 Chat 提示词与宿主环境快照的原生请求体模板，并在非预览模式下返回初始化上下文 `prepareId`；不泄露凭据或本机私密路径，且 Codex Responses 的 `instructions` 与 Chat 提示词自然合流。
- [x] 界面交互评审通过并确认设计第 6.2 节待决项。

## 阶段 2：正式 Chat 界面、按请求原生代理与退役全局测试绑定

依赖：阶段 1。入口切换与全局测试绑定退役在同一提交内完成。

设计引用：[移除全局测试绑定与数据库迁移（v7）](./design.md#3-移除全局测试绑定与数据库迁移v7)、[正式 Chat 模式交互与候选范围](./design.md#4-正式-chat-模式交互与候选范围)、[正式 Chat 请求管线与原生透明代理](./design.md#5-正式-chat-请求管线与原生透明代理)。

步骤：

1. 调用契约：`packages/contract/src/graph-agent/chat.ts` 更新 `TestChatRequest`（补充 `selection` 与可选思考覆写参数）并定义 `PrepareChatRequest` / `PrepareChatResult`；`NativeChatRequest` 与 `nativeChatOperation` 收敛为**仅携带单一本地控制头 `X-GraphAgent-Prepare-Id` + 纯原生协议请求体**，移除聊天代理上的其余内部状态请求头。
2. 按请求解析与在途边界：`apps/graph-agent/src/server/models/service.ts` 将 `readSavedCall` 改为按请求 `selection` 与临时思考参数解析（供 `chat/prepare` 与 `POST /chat` 共用），沿用模型级合并顺序（含该端点 `fieldDiffs`）并校验账号可见、启用、授权、绑定、端点处于 `executableEndpoints ∩ nativeChatPaths`、临时思考参数合法及修订一致。调用固定身份、参数与修订；在途 `watchCall` 仅监控该账号与该端点的当前绑定，不再比较 `model_state`，也不因其他模型配置修改误杀在途流。
3. 代理与单轮 JSON 入口切换：`apps/graph-agent/src/server/native-proxy/routes.ts`、`native-proxy/transfer.ts`、`chat/service.ts` 改为通过 `X-GraphAgent-Prepare-Id` 取出并单次消费初始化上下文，核对协议与实时授权/绑定，对原生请求体中的 `model`、`effort` 等协议原生字段执行基于上下文的轻量目标值还原与 `validateNativeBody` 校验，出站前剥离 `X-GraphAgent-Prepare-Id`。本轮原生聊天代理仅做防回显透传与取消，不做旁路 `usage` 解析、价卡锁定或延迟费用回执轮询。`POST /api/v1/graph-agent/chat` 同步按 `selection` + Chat 上下文执行。
4. 退役全局测试绑定与数据库 v7 迁移：
   - 移除 `saveModelSelection`、`SaveModelSelectionRequest`、`GraphModelSnapshot.savedSelection`，以及 `ModelListItem`、`ModelDetailView`、`FamilyModelItem` 上的 `isSavedTestModel`（`packages/contract/src/graph-agent/models.ts`、`model-operations.ts`）。端点勾选计算中的 `savedSelection`（表示 `endpoints.selected`）保持不变。
   - 移除 `models/routes.ts` 的 `selection/save`、`models/service.ts` 的 `saveModelSelection`、`models/repository.ts` 的 `select`，精简 `ModelState` 为 `{ revision, active, previous }`。
   - `apps/graph-agent/src/platform/business-database.ts` 在 `migrations` 末尾追加第 7 号迁移：采用重建表模式删除 `model_state` 的五个测试绑定列，并在同一事务内清理 `model_configs` 中 `model_type IS NULL` 且 `isConfigEmpty` 为真的孤儿空行；不修改第 1–6 号迁移。
   - `apps/graph-agent/src/server/startup/graph-agent-upgrader.ts` 的 `inspectGraphSqlite` 在读取 `model_state` 前检查 `selected_config_id` 与 `binding_revision` 列存在性，同步 `apps/graph-agent/test/platform/startup-upgrade.test.ts` 与 `apps/graph-agent/test/platform/business-database.test.ts`（更新 v5→v6 回放断言并补充 v6→v7 用例）。
   - 移除模型配置页界面入口：`ModelFactsPanel.vue` 的「用于测试对话」「前往测试对话」与「当前测试模型」标记，`ModelsPage.vue` 的「打开当前测试模型」，`CatalogPanel.vue` 的「测试中」标记，`CustomProvidersPanel.vue` 删除影响提示中的「当前测试模型」一行。
5. 正式 Chat 对话界面：升级 `apps/graph-agent/ui/src/pages/TestChatPage.vue` 与 `App.vue` 导航为「对话（Chat 模式）」。界面隐藏安全策略选择器，输入工具栏接入模型选择器（顶部供应商切换 + 搜索 + 账号分组单行列表与行内目录刷新）、折叠为协议族图标（OpenAI / Anthropic / Gemini）的协议端点下拉、两行纯色离散滑块思考控件（左侧标准开关、右侧恢复模型默认；`none` / `native-state` / 能力未知时不展示任何思考控件或状态信息），保留草稿与上一轮已完成回答及固定发送元信息（`<OmniChat>` 仅按 `instanceId + contextId` 建 key），新增「环境与请求预览」抽屉，接入 SSE 候选同步与空/未加载/错误状态。
6. 配套更新与测试：更新 `apps/graph-agent/ui/src/services/model-management.ts`、演示数据与测试夹具；`apps/graph-agent/test/chat/mode.test.ts` 增加按请求准备、`prepareId` 过期/重放/跨协议拒绝、原生字段（`model` / `effort`）基于上下文的轻量目标值还原与约束校验、临时思考越界拒绝、撤权与改绑取消、其他模型修改不中断在途流等用例；新增 `apps/graph-agent/ui/test/test-chat-page.test.ts` 覆盖选型、思考控制、锁定、草稿保留、预览抽屉与空状态。

验收：

- [x] 模型配置页不再出现「用于测试对话」「打开当前测试模型」「测试中」与测试模型标记，源码中无 `saveModelSelection`、`GraphModelSnapshot.savedSelection`、`isSavedTestModel`（端点勾选的 `endpoints.selected` 行为保持正常）。
- [x] 含测试绑定与孤儿空行的第 6 号业务库升级至第 7 号：`model_state` 仅保留 4 列，孤儿空配置行被清理，所有有效 `model_configs` 行与端点选择模式保持不变。
- [x] 启动身份升级器打开已完成第 7 号迁移的库不报错；打开仍带旧列的历史库时既有绑定修订重算正常完成。
- [x] 对话页导航与界面升级为正式 Chat 模式，隐藏安全策略选择器；「环境与请求预览」抽屉展示的 Chat 提示词、环境快照与实际发出的原生请求体一致。
- [x] 输入区可跨供应商、跨账号选择模型并切换同模型多文本端点；同 ID 跨账号独立区分；目录未读取与不完整账号支持按需刷新且进页不自动全量发现。
- [x] OpenAI Chat、OpenAI Responses、Anthropic Messages 三个原生端点逐个流式发送成功，回答固定标识发送时的模型、账号、端点与思考参数，且后续改选模型不清空草稿与上一轮回答（本轮不做费用结算与 Token 统计展示）。
- [x] 调整本次思考开关/强度后发送：预览与实际发送一致，不改写模型默认配置；模型关闭思考或 `reasoningMode = none` 时请求无残留强度参数；强度越界或调用身份篡改在读凭据前被服务端拒绝。
- [x] 生成中锁定模型、端点与思考控制；账号撤权或该端点绑定失效时取消在途请求，而其他模型配置变更不中断当前流。
- [x] 没有可调用模型时输入区保持可见并说明原因与修复入口。
- [x] `@astra-conductor/graph-agent` 的 `test` 通过（含 `test:ui`）。

## 阶段 3：双入口联调、文档同步与交付检查

依赖：阶段 2。

步骤：

1. 在 Web 与 Electron 两个入口按阶段 1–2 验收清单逐项走查。
2. 核对并同步与全局测试绑定或旧试聊描述相关的事实性文档：
   - `docs/graph-agent/design/native-proxy.md`、`docs/graph-agent/design/02_conversation-and-messaging.md`、`docs/graph-agent/design/07_modes-and-environment.md`：核对与实现完全一致。
   - `docs/graph-agent/design/frontend-contract.md`：移除 `savedSelection`、`isSavedTestModel`、`saveModelSelection`，补充候选读取、`POST /chat/prepare` 与按次 `selection` 请求。
   - `docs/graph-agent/design/business-database.md`：更新 `model_state` 第 7 号迁移删列说明、移除关系图中的测试选择连线及 `selected_config_id` 现行描述。
   - `docs/projects/model-configuration/interaction.md`、`docs/projects/interaction-refinement/design.md`、`docs/projects/model-catalog-adaptation/design.md`：清理已退役的「用于测试对话」「测试中」「`isSavedTestModel`」现行表述。
3. 运行 `pnpm format:check`、`pnpm typecheck`、`pnpm test`、`pnpm build`；涉及 Electron 或打包变更时运行 `pnpm package:graph-agent`。

验收：

- [x] Web 与 Electron 入口使用同一契约、Chat 提示词准备、原生代理校验、数据库迁移与界面行为。
- [x] 上述事实性文档与实现一致，除历史阶段记录外无已移除命令和全局测试绑定的现行描述。
- [x] `pnpm format:check`、`pnpm typecheck`、`pnpm test`、`pnpm build`（及必要时的 `pnpm package:graph-agent`）全部通过。

## 阶段 4：额外协议支持 — Gemini GenerateContent（不阻塞前序阶段）

依赖：阶段 3（独立交付，不影响前序正式 Chat 模式上线）。已完成。

设计引用：[Gemini GenerateContent（最后独立阶段）](./design.md#61-gemini-generatecontent最后独立阶段)、[原生协议透明代理](../../graph-agent/design/native-proxy.md)、[原生响应流解析](../../graph-agent/design/02_conversation-and-messaging.md#原生响应流解析与-omnichat-呈现)。

步骤：

1. 协议编码与 Chat 上下文：在 Core `encodeProtocolDraft` 与 `POST /chat/prepare` 中为 `gemini-generate-content` 补齐 `systemInstruction` 原生槽位编码（承载同一套 Chat 模式提示词与宿主环境快照）。
2. 原生透明代理入口：在 `packages/contract/src/graph-agent/chat.ts` 与 `apps/graph-agent/src/server/native-proxy/routes.ts` / `native-proxy/transfer.ts` 为 Gemini 原生路径（`models/{model}:generateContent` 与 `:streamGenerateContent?alt=sse`）接入独立原生透明代理与入站校验（仍不引入跨协议翻译），并登记进入 `nativeChatPaths`。`NativeChatRequest` 以 `model` 与 `stream` 给出路径中的模型名与动作；`isNativeChatPath` 同时识别两种上游动作，使 Web 宿主对其豁免普通请求超时。
3. 前端响应流解析：在 `apps/graph-agent/ui/src/services/native-chat-reply.ts` 补齐 Gemini JSON 与 SSE 响应解析（仅提取正文 `parts[].text`、公开思考 `parts[].thought === true` 与 `finishReason` 提示，不做 Token 统计或费用结算），并在对话页发送逻辑接入 Gemini 原生路径与请求体填充。
4. 测试与文档更新：补充 `chat/mode.test.ts` 与前端解析单测，验证 `gemini-generate-content` 登记后自动进入 Chat 候选并支持流式/JSON 问答；同步更新 `native-proxy.md` 与 `02_conversation-and-messaging.md` 中的已登记原生协议表。

验收：

- [x] 具备可执行 `gemini-generate-content` 文本端点的模型自动出现在 Chat 候选中，其他三种协议行为不受影响。
- [x] Gemini 原生透明代理透传请求与 JSON/SSE 响应，Chat 提示词与环境快照写入原生 `systemInstruction`，公开思考与正文正确渲染。
- [x] 全量 `pnpm format:check`、`pnpm typecheck`、`pnpm test`、`pnpm build` 通过。

## 说明

验收条目初始为未完成状态，确认通过后再勾选。执行命令、调试过程和运行结果存入独立任务记录，不写入本文。
