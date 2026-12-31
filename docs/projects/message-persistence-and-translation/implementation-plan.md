# GraphAgent 消息持久化与双向协议翻译实施方案

**第一批已验收，可交接 Agent Loop。** [Chat 服务端](../../../apps/graph-agent/src/server/chat/)负责会话持久化与执行调度，通过 [Core 协议注册表](../../../packages/core/src/protocols/registry.ts)调用四个端点的翻译器。Web 和 Electron 共用[会话服务](../../../apps/graph-agent/ui/src/services/graph-chat.ts)与统一消息投影。职责边界见[项目架构](../../architecture.md#21-产品-service-与共享传输)与[长期设计](../../graph-agent/design/message-persistence-and-translation.md)。本方案负责交付顺序与验收。

[Agent Loop 第一批](../agent-loop/implementation-plan.md#第一批-work-模式实现前)可直接使用下列执行端口。本方案第二批起独立排期。长期设计里的完整 DTO、路由、目录布局和恢复规则按下表逐批启用，未到批次的接口不要求提前实现。

| 批次 | 交付范围 | 依赖 |
| --- | --- | --- |
| 一 | 默认目录、消息与调用持久化、四协议翻译、实时投影、执行端口 | 当前单轮 Chat 和原生代理 |
| 二 | 断连追赶、中断恢复与历史续写 | 第一批 |
| 三 | 图像、附件与媒体资源分离 | 第一批 |
| 四 | 会话管理、已读、归档与回收 | 第一批，清理覆盖已接入的对象类型 |
| 五 | 用户指定数据目录与分步幂等切换 | 第一批，切换时协调已接入的后台任务 |

## 第一批 核心消息链路

### 阶段一 契约与默认存储

1. 在 `packages/contract/src/graph-agent/chat.ts` 定义统一消息、分段、展示计时、用量、发送结果和实时事件，通过同目录 `index.ts` 导出。前端只消费服务端校验后的消息投影。执行结果、原生载荷和内部对象指针留在服务端。
2. 在 `apps/graph-agent/src/server/chat/store/` 按[三表设计](../../graph-agent/design/message-persistence-and-translation.md#2-双根分离架构用户数据目录布局与-statesqlite3-v1-三表设计)打开固定的 `<graphAgentDataRoot>/data`，独占目录锁，初始化独立 `state.sqlite3` v1、WAL、外键和对象目录。Profile 业务库保持 v7。预留字段允许为空或使用默认值。默认目录不可用时明确报告错误。
3. 实现 `IConversationStore` 的建会话、查询列表、分页读取、接纳、段提交、调用结算和整轮收尾。普通 Chat 每会话只接纳一个活跃运行。事务内先按会话和 `clientMessageId` 去重，再检查运行冲突，写入用户消息和助手占位，共用 `turn_id`。重投返回已有身份，禁止重复请求模型。
4. 按[有序提交规则](../../graph-agent/design/message-persistence-and-translation.md#45-better-sqlite3-单写者并发一致性与提交队列)先登记序号再异步准备，外置文件经临时文件重命名后提交引用。修订冲突回滚整笔事务。停机停止接纳，收敛在途任务后关闭库与目录锁。

### 阶段二 原生调用与双向翻译

1. 提取 `INativeProxyInvoker`，复用[原生代理](../../graph-agent/design/native-proxy.md)及现有四条路由，保留一次性准备、策略编译、绑定检查、撤权取消、认证刷新和 [SecretGuard](../../../packages/core/src/native-proxy/body.ts)。按[归档边界](../../graph-agent/design/message-persistence-and-translation.md#42-入站翻译与透明代理进程内调用统一消息--四协议原生请求)接入 `onPreparedDispatch`。在最终路由确定、协议编译完成后且注入认证信息前保存完整无凭据请求。401 刷新重发只增加传输统计。
2. 按[协议实现与静态注册](../../common/core/provider/protocol-design.md#3-协议实现与静态注册)，在 `packages/core/src/protocols/<协议族>/<端点>/` 实现 OpenAI Chat、Responses、Anthropic Messages、Gemini GenerateContent 四个适配器。迁移编码、SSE/JSON 解码、工具归一化、停止原因和用量提取。保留现有连续聊天的公开正文上下文，由服务端组装。支持本轮传入工具清单和已配对结果。
3. 在 `server/chat/stream/` 用服务端独立取消信号驱动单泵，按[出站管线](../../graph-agent/design/message-persistence-and-translation.md#43-出站分叉管线单泵扇出与三独立-watchdog)处理超时、段边界和计时。完整安全响应按原始顺序流式写入受限档案，保留未知字段、CoT 签名和加密块。消息归约和展示只选公开字段。
4. `ITranslationExecutor.executeStep` 每次结算一次调用，返回 `StepExecutionOutcome`。提供本轮内存中的原生项、调用 ID、工具参数及暂停信号，供宿主组装同一轮的下一步。单轮控制器负责收尾。用离线替身验证多次调用可更新同一消息，真实工具派发和循环控制由 Agent Loop 实施。

### 阶段三 内置 IM 接入

1. 在 Hono 挂载会话创建与列表、消息分页与发送、实时订阅、显式停止。由 `IRunStreamHub` 先提供当前快照和后续增量，避免发送确认到订阅之间漏掉首段。客户端退订只分离订阅者。停止时保存已收到的内容并结束本轮。
2. 在 `apps/graph-agent/ui/src/services/` 通过 `withGraphChat` 接入 `IGraphAgentService`。按[迁移清单](../../graph-agent/design/message-persistence-and-translation.md#51-前端代码瘦身与模块迁移对照)移走协议代码，更新 `use-chat-session.ts`、`chat-content.ts`、`TestChatPage.vue` 和回放剧本。保留选型、思考设置、折叠与计时显示。支持新建、切换会话和重开后浏览已保存消息。
3. Web 和 Electron 共用同一服务契约。前端按消息与段 ID 更新原气泡，只使用统一消息、公开工具摘要和安全状态，不直连代理、不读取原生档案。管理调试查看另行设计。

### 第一批验收与 Agent Loop 交接

契约、协议翻译、服务端与内置 IM 的夹具和替身分别放在对应模块的 `test/` 目录。

- [x] 默认库首次初始化、重开和分页顺序正确。重复提交只启动一次，竞态发送不会覆盖已有运行。旧修订和迟到段不会回写终态。
- [x] 四协议流式及整包夹具覆盖多响应、重复终态、工具参数碎片、缓存命中、推理用量、缺失值和零值。现有原生路由契约保持兼容。
- [x] 本地路由及依赖凭据信封的路由均归档最终请求。模拟 401 刷新成功时一条调用、两次传输、一次刷新。宿主重试产生新调用。
- [x] 逐项核对无凭据请求、响应和 SSE 内容，包括签名、加密字段及未知项。凭据回显被阻断，公开 DTO、事件、日志与页面均无内部材料。写入失败或流中断不得标记完整。
- [x] 单轮发送、实时追加、显式停止和失败收尾在两端一致。模拟工具、暂停、重试与最终正文连续更新同一助手消息，调用独立结算，整轮仅封存一次。
- [x] 宿主可直接调用 `IConversationStore`、`ITranslationExecutor` 和 `IRunStreamHub`，在不读取历史续写对象的情况下完成同轮下一步的离线验证。

## 第二批 中断恢复与历史续写

按[断连协议](../../graph-agent/design/message-persistence-and-translation.md#53-断连容错缓冲追赶与重连协议)、[启动恢复](../../graph-agent/design/message-persistence-and-translation.md#62-进程异常退出与启动恢复)与[历史回放](../../graph-agent/design/message-persistence-and-translation.md#33-同绑定原生续写与跨协议降级回放规则)分步接入。

- [ ] 实现有界缓冲、游标追赶、快照回退、弱网确认与重连。覆盖刷新、超窗和服务重启。
- [ ] 实现异常退出后的消息、调用、工具段及会话状态收敛，核对未完成工具效果，避免重复执行。
- [ ] 接入持久化续写材料与同绑定历史重建。模型及其他上下文切换后的兼容规则留待该阶段另行确定。

## 第三批 图像与媒体资源分离

- [ ] 按[外置存储](../../graph-agent/design/message-persistence-and-translation.md#251-按内容类型确定性分流不按字节大小猜测)接入图像、文件、音视频及生成产物的独立存储、消息关联和受控展示。原生档案保真要求保持不变。
- [ ] 验证上传、历史预览、跨会话隔离、失效占位和孤立资源回收。

## 第四批 会话管理与留存

- [ ] 补齐重命名、删除、列表筛选、错误状态、已读回执和多窗口同步，验证生成中离开页面后的未读状态。
- [ ] 按[归档与清理](../../graph-agent/design/message-persistence-and-translation.md#252-归档--可回收宽限期--清理--不可逆解档守卫)接入归档、解档、手动与自动回收，确定计量保留和宽限策略。验证运行守卫、清理后只读和崩溃补删。

## 第五批 用户数据目录切换

- [ ] 按[分步切换](../../graph-agent/design/message-persistence-and-translation.md#262-分步切换提交点与失败恢复)接入路径校验、环境覆盖、宿主选择器、持久选择、操作进度、目录上下文校验及设置页。
- [ ] 验证重复操作、各阶段中断、旧窗口过期请求、并发发送、目录不可用和 A → B → A 无损切回。切换不迁移或删除原目录数据。
