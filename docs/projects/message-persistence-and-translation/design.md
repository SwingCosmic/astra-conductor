# GraphAgent 消息持久化与双向协议翻译专项设计

用户发送后能重开会话并继续查看原回复。为此，服务端同时保留可恢复的调用事实和可公开展示的消息。后续执行循环可以连续调用模型，浏览器无需理解每种协议的原生历史。

| 属性 | 内容 |
| --- | --- |
| 类型与主责 | 存储与协议迁移 · GraphAgent Chat |
| 需求来源 | 从需求拆解 · [用户故事与边界](./requirements.md) |
| 涉及产品与模块 | GraphAgent Web 与 Electron · Core、GraphAgent Contract、Chat 服务、内置 IM |
| 关联领域与产品阶段 | [消息存储与翻译](../../graph-agent/design/message-persistence-and-translation.md) · [协议注册](../../common/core/provider/protocol-design.md#3-协议实现与静态注册) · [路线图 1.2](../../graph-agent/roadmap.md#步骤-12-私聊与群聊机制) 与 [2.1](../../graph-agent/roadmap.md#步骤-21-基础-agent-loop-与文件终端工具) |
| 实施入口 | [阶段与验收](./implementation-plan.md) · [跨专项依赖](../README.md#跨专项依赖) |

## 影响范围

| 领域与入口 | 处理方式 | 本次责任 |
| --- | --- | --- |
| [会话仓储](../../../apps/graph-agent/src/server/chat/store/) | 新增 | 在默认目录持久化消息、调用及外置对象，独立于 Profile 业务库 |
| [Core 协议族](../../../packages/core/src/protocols/) | 迁移 | 四个聊天端点各自编码、解码，共用转换逻辑。保留原生代理调用方的请求与响应行为 |
| [翻译执行器](../../../apps/graph-agent/src/server/chat/stream/TranslationExecutor.ts) | 新增 | 单次调用的归档、事件归约、修订提交和用量结算 |
| [公开契约](../../../packages/contract/src/graph-agent/chat.ts)与[会话视图](../../../apps/graph-agent/ui/src/components/test-chat/use-chat-session.ts) | 修改 | 服务端投影驱动页面，前端保留草稿、选择和折叠状态 |
| [Agent Loop](../agent-loop/design.md#交接边界) | 后续接入 | 宿主决定何时再调用，消息层提供下一步输入和单次收尾能力 |

## 单轮 Chat 的存储与执行边界

改造前由浏览器保存会话内历史、组装原生请求并解析响应。第一批把这些职责交给服务端和 Core，保留原生透明代理入口。Web 和 Electron 使用同一套会话服务，前端只接收公开投影。

Profile 业务库保持 v7。默认用户目录以独立的 `state.sqlite3` 保存会话、消息和模型调用索引，外置对象由服务端管理。新对话在发送前只作占位。接纳首条输入时在同一事务创建会话、用户消息和助手占位。先按会话和 `clientMessageId` 去重，再检查活跃运行。重投返回原身份。

每个模型调用经 [Core 端点注册表](../../../packages/core/src/protocols/registry.ts)选择翻译器。原生代理完成路由与编译后、注入认证信息前归档请求。保留安全响应中的未知字段、签名与加密内容，只有公开段进入实时事件。代理刷新认证只增加传输统计，宿主重试独立记账。

[执行器](../../../apps/graph-agent/src/server/chat/stream/TranslationExecutor.ts)单次读取上游，按序提交消息修订和调用结果。步骤结束返回本轮原生输出、待配对的工具调用和暂停信号。宿主负责整轮封存，首批交接允许 [Agent Loop](../agent-loop/design.md) 在内存中推进，不依赖已结束轮次的原生档案。

## 一次调用如何交给宿主

以返回工具请求的第一步为例。[执行端口](../../../apps/graph-agent/src/server/chat/ports/stream.ts)将同一次响应分成三种用途，下一步不能从页面反推原生内容。

| 使用方 | 得到什么 | 何时使用 |
| --- | --- | --- |
| 内置 IM | 公开消息段、修订与展示计时 | 已提交的变更用于显示。正文起始冻结前一工作区间 |
| 本轮宿主 | `continuationState`、待处理工具调用、暂停信号和本次调用用量 | 绑定核对通过后传递原生项。用最新持久化段与修订初始化后续步骤，按调用累计用量 |
| 服务端存储 | 受限的请求、原生响应、完成状态及对象引用 | 调用结束单独结算。中断或归档失败不能标成完整，跨轮读取另行启用 |

[接纳事务](../../../apps/graph-agent/src/server/chat/store/message-queries.ts)把会话建立与首条输入放在一起，接纳后的模型失败不会删除这次发送。段更新按预留序号提交，旧修订不可覆盖新状态。当前控制器在一次调用后封存，未来由循环在最后一步完成同一操作。

第一批的多步样例由[离线执行器用例](../../../apps/graph-agent/test/chat/stream-executor.test.ts)手动传递步骤结果。宿主自动选择动作的验收归属 [LOOP-1.1](../agent-loop/implementation-plan.md#loop-11)。

## 前端模块迁移对照

下表保留拆分前的文件与原拟目标，包含后续批次的界面功能。第一批实际把编解码放在 [Core 各协议族](../../../packages/core/src/protocols/)，共用转换逻辑放在 [translation](../../../packages/core/src/protocols/translation/)，服务端由 [SegmentAccumulator](../../../apps/graph-agent/src/server/chat/stream/SegmentAccumulator.ts) 维护消息段。

| 现有文件（`apps/graph-agent/ui/src/`） | 处理策略 | 目标落点与职责划分 |
| --- | --- | --- |
| `services/native-chat-body.ts` | **整体迁入服务端并删除前端文件** | 迁入 `apps/graph-agent/src/server/chat/translation/encoders/`（4 协议入站编码与同绑定续写重构） |
| `services/native-chat-reply.ts` | **整体迁入服务端并删除前端文件** | 迁入 `apps/graph-agent/src/server/chat/translation/decoders/`（4 协议 SSE/JSON 解码、停止原因与用量提取） |
| `services/native-chat-tools.ts` | **整体迁入服务端并删除前端文件** | 迁入 `apps/graph-agent/src/server/chat/translation/tools.ts`（服务端工具活动归一、URL 净化、工具详情外置与工具用量汇总） |
| `components/test-chat/chat-content.ts` | **拆分：状态机迁服务端，前端仅留纯投影** | `appendDelta`、`finishContent`、`advanceActivityTimeline`、`finishActivityTimeline` 迁入 `apps/graph-agent/src/server/chat/stream/segment-accumulator.ts`；前端仅保留 `projectToOmniChatMessages` |
| `components/test-chat/use-chat-session.ts` | **大幅瘦身** | 删除 `completedMessages`/`conversationTurns`/`prepareChat → nativeChat → readNativeReply` 编排与 `pagehide` 取消上游；保留会话列表状态筛选、加载持久化消息、统一发送、显式停止、单调已读回执、SSE 断连追赶、监听 `"data-directory"` 广播并重载状态、本地折叠态与 1s 视觉 `nowTick` |
| `pages/TestChatPage.vue` | **演进为内置 IM 对话页** | 新增左侧会话列表栏（新建/切换/重命名/归档/解档/清理原始数据/删除）与数据目录设置入口（展示当前目录、调用系统目录选择器或手动路径输入、恢复默认、不可用态引导），展示 `running` / `completed_unread` / `failed` / `idle` 状态与未读徽标，依据 `canUnarchive` 禁用已清理会话解档并提示原因，渲染已清理附件的「已归档清理」占位 |
| `components/test-chat/use-chat-selection.ts`、`chat-thinking.ts`、`ChatComposer.vue`、`ChatModelPicker.vue`、`ChatThinkingControl.vue` | **保留在前端** | 模型/端点/思考交互选型；切换会话时按 `conversation.defaultSelection` 同步建议选型 |
| `components/test-chat/ActivityPanel.vue`、`ActivityGroupPanel.vue`、`chat-duration.ts`、`chat-tool-meta.ts`、`chat-links.ts`、`chat-markdown.ts` | **保留在前端** | 纯 UI 展示、工具图标映射、自适应时长格式化、外链安全拦截与公开工具摘要展示 |
| `components/test-chat/ChatPreviewDrawer.vue` | **调整展示范围** | 聊天入口不展示原生请求或响应。原始数据的管理调试另行设计 |
| `components/test-chat/ChatReplayBar.vue`、`chat-replay.ts` | **保留并适配** | 开发/测试回放剧本改为消费统一 `ConversationStreamEvent`，验证同一投影链路 |
| `services/model-management.ts`、`graph-agent-service.ts` | **扩展切片** | 拆分新增 `withGraphChat` 切片实现数据目录查询/选择/切换、会话 CRUD、状态筛选、已读回执、归档/解档/原始数据清理、发送、追赶流与显式停止；移除前端直连 `/proxy/...` 的 `nativeChat` 调用 |

## 后续接入边界

断连追赶与启动恢复以已提交修订为准，工具效果未知时先核对。跨轮历史续写由服务端重建同绑定材料。媒体分离、会话归档与清理、数据目录切换分别交付，切换保留原目录数据。三表字段、恢复和切换规则见[长期设计](../../graph-agent/design/message-persistence-and-translation.md)。
