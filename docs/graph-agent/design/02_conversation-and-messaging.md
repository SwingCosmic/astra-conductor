# 02_消息聊天

| 项目     | 内容                                                                 |
| -------- | -------------------------------------------------------------------- |
| 状态     | 目标设计                                                             |
| 层级     | 第 2 层：在实例之上建立可用的消息交互                                |
| 依赖     | [01 模板与实例](./01_agent-template-and-instance.md)                 |
| 后续章节 | [03 执行层](./03_agent-loop-dispatch-and-execution.md)               |

## 1. 三个对象

- **Conversation**：私聊或群聊及成员，是交互与消息归档对象。
- **ExecutionContext**：某个员工实际推理和执行的上下文。
- **Assignment**：任务职责。

三者各自独立：一个群聊对应多个员工执行上下文；一个工作上下文可接收多个获准会话的消息；员工可挂起工作后切换到临时聊天。Provider 原生 session/response 链仅维护调用续接状态，与上述三个产品对象分离。

消息只决定如何到达员工；模型与工具 step 由[03 Agent Loop](./03_agent-loop-dispatch-and-execution.md)执行。

### 正式 Chat 模式单轮切片、流式呈现与完整会话的演进

**当前 Chat。** 用户可跨账号选择模型和端点、调整思考强度，并在发送前查看[服务端提示词与环境快照](./08_prompt-system.md#21-资源包目录结构)。[消息第一批](../../projects/message-persistence-and-translation/implementation-plan.md#第一批验收与-agent-loop-交接)已交付默认目录持久化和实时展示。首条输入接纳前，新对话只是草稿。接纳后，用户可重开会话、改名或删除。列表只显示标题，归档入口暂不可用。

**一次输入与一次调用。** 当前 [Chat 控制器](../../../apps/graph-agent/src/server/chat/stream/SingleTurnController.ts)每轮发起一次模型调用。供应商可以在这次调用中执行多次[服务端工具](./04_tool-execution.md#chat-中的服务端工具)。用户再次发送时开启新一轮，由服务端装入获准的公开历史。[Agent Loop 第一批](../../projects/agent-loop/README.md)将接入同轮多步处理。

- **保留透明代理层并与消息翻译层解耦**：4 条 `/api/v1/graph-agent/proxy/...` 原生透明代理端点继续保留原生契约不退役，负责 Core 路由、凭据注入、401 刷新与 `SecretGuard` 防回显；前端不再直连代理端点，改为向统一消息入口提交消息，由服务端消息与双向翻译层经 `INativeProxyInvoker` 持独立 `AbortSignal` 进程内调用对应透明代理管线。
以下是[消息存储与翻译](./message-persistence-and-translation.md)的完整目标。默认目录与三表已启用。断连追赶、跨轮原生历史、媒体分离、完整会话管理和目录切换按 [MSG-2 至 MSG-5](../../projects/message-persistence-and-translation/implementation-plan.md#msg-2) 分批交付。

- **双根分离、独立 `state.sqlite3` v1、按内容类型外置与归档不可逆清理守卫**：Profile 业务库 `<graphAgentDataRoot>/graph-agent.sqlite3` 保持 v7 不变（账号、供应商与模型配置）且凭据严格留在 `<graphAgentDataRoot>`；用户可指定数据目录 `<userDataDir>`（默认 `<graphAgentDataRoot>/data`，支持不删除、不迁移旧目录的分步幂等切换，见[§2.6](./message-persistence-and-translation.md#26-用户可指定数据目录与分步切换机制)）持有独立的 `<userDataDir>/state.sqlite3`（v1：`conversations`、`chat_messages`、`model_call_details`）与按会话隔离的外置对象库 `<userDataDir>/objects/<conversationId>/<objectId>`（同时预留 `memories/`、`skills/`、`prompts/`、`artifacts/`、`cache/`）。前端展示权威数据落盘至 `conversations` 与 `chat_messages`（轻量协议无关分段结构）；原始原生请求/响应/SSE、完整工具调用详情、嵌入式附件与同绑定原生续写载荷一律按内容类型确定性外置至 `<userDataDir>/objects/<conversationId>/<objectId>`，`model_call_details` 仅存查询索引、轻量元信息、对象指针与归一化用量。同绑定追问从外置续写对象还原原生上下文，跨协议或跨供应商切换时拟使用 `chat_messages` 中的便携历史，具体兼容条件留待 MSG-2 确定。会话归档进入 `reclaimable` 宽限池后，自动配额回收或手动清理会删除 `model_call_details` 与外置对象目录并置 `purged`，期间 `chat_messages` 保持完整只读可见，清理后永久禁止解档（`409 CONVERSATION_RAW_DATA_PURGED`）。
- **前端收敛为断连容错内置 IM 客户端与会话列表状态**：内置对话页收口为标准 IM 适配器（`platform: "builtin-im"`），移除浏览器端四协议解析与历史组装，只负责统一提交用户输入、渲染纯视图投影及维护本地步骤展开状态；会话列表由服务端按确定性优先级聚合 `running` / `failed` / `completed_unread` / `idle` 状态、单调已读游标（`lastReadSeq`）及 `canUnarchive` 标志。上游拉流绑定服务端独立 `AbortController`，页面刷新或临时断连只分离 SSE 订阅者，重连通过 `afterSeq` 增量追赶或原子快照恢复，仅显式停止命令才中止上游生成。

**完整会话与 Agent Loop 接入**：演进到完整会话层时，本地与外部 IM 适配器共用同一消息入口，提交带发送者、会话、线程和回复目标的消息，经下节接纳规则送入员工收件箱。同一个 Loop turn 可包含多个模型调用：`callId` 定位单次模型执行，`messageId` 定位沿原会话或线程发布的消息。执行中的流式草稿只进入获准观察者的视图，待本轮选定回复并通过发布检查后写入一次正文引用，通知按接收者权限投影。对话页面的停止按钮触发显式停止命令取消当前运行，作业级挂起/恢复/停止仍由应用管理入口发起。

#### 原生响应流解析与 OmniChat 呈现

> [Core 各协议族](../../../packages/core/src/protocols/)负责请求编码、响应解码和工具活动归一。GraphAgent 服务端负责调用编排、分段计时与持久化，前端接收公开投影。改造前的文件与实际落点见[模块迁移对照](../../projects/message-persistence-and-translation/design.md#前端模块迁移对照)。

[响应读取器](../../../apps/graph-agent/src/server/chat/stream/TranslationExecutor.ts)读取整份 JSON 或持续消费 SSE 到流结束。一次请求可返回多个服务端工具调用、多个助手消息或连续的响应。按到达顺序保留公开内容，以响应、输出项 ID 和内容块索引归并增量和快照。后续响应可从零重新编号。同一响应的重复终态只补充已有内容。工具次数只取上游报告值，同一响应以累计值为准，不同响应汇总。

`thinkingEnabled = false` 只隐藏思考。启用思考且 `reasoningOutputMode` 为 `full` 或 `unknown` 时显示公开思考全文，为 `summary` 时仅展示摘要，为 `activity-only` 时仅展示原生阶段信号。展示策略不修改代理透传字节。对话页通过 `use-chat-selection.ts` 和 `use-chat-session.ts` 编排选型与多轮追问。点击「新对话」或切换后端上下文时，页面清空当前视图，已保存的消息仍留在原目录。`chat-thinking.ts` 与服务端 `readChatCall` 共用[思考参数规则](../../common/core/provider/model-structure.md#思考参数与可见输出)。[原生请求体](../../../apps/graph-agent/src/server/chat/stream/TranslationExecutor.ts)在准备结果中按目标协议原生结构写入会话历史与本轮输入（OpenAI Responses 以 `input_text` / `output_text` 组装 `input`，OpenAI Chat / Anthropic Messages 写入 `messages`，Gemini GenerateContent 以 `user` / `model` 写入 `contents`）和流式意图。

| 协议 | 正文与公开思考的原生提取来源 | 结束判定 |
| --- | --- | --- |
| OpenAI Chat Completions | `choices[0].delta.content`（或整包 `message.content` / `refusal`）进入正文；启用思考且模式为全文或未知时拼接 `reasoning_content`（摘要模式不送入全文） | 记录 `finish_reason`，读至 `[DONE]` 结束 |
| OpenAI Responses | `response.output_text.delta` 进入正文，`response.reasoning_summary_text.delta` 标识摘要；公开全文时读取 `response.reasoning_text.delta`。同项 `done`/终态快照只补缺失后缀；整包按 `output` 顺序读取 `output_text` 与 `reasoning.summary[]` | 分别处理 `response.completed`、`response.incomplete`、`response.failed` 与 `error` |
| Anthropic Messages | 按 `content_block` 索引配对，`text_delta` 进入正文，`thinking_delta.thinking` 按全文或摘要语义进入活动，`content_block_stop` 封口。整包按 `content[]` 顺序读取文本与工具块 | `message_delta` 提供停止原因，`message_stop` 结束当前消息，继续读取同一流中的后续消息 |
| Gemini GenerateContent | 每个 `data:` 事件是一个只含新增部件的 `GenerateContentResponse`：读取 `candidates[0].content.parts[]`，`part.thought === true` 按全文或摘要语义进入活动，其余 `part.text` 进入正文；`thoughtSignature` 不进入消息段。整包 JSON 按相同规则读取 | 任一块出现非空 `finishReason` 或 `promptFeedback.blockReason` 即结束本轮；`MAX_TOKENS` 提示限长，`SAFETY`、`RECITATION` 等过滤原因给出提示；流在出现结束原因前断开视为意外中断 |

- **原生材料隔离**。签名、`encrypted_content` 等字段保留在服务端的受限原生档案和本轮执行结果中，不进入公开消息段、普通日志或浏览器历史。跨轮读取由[消息第二批](../../projects/message-persistence-and-translation/implementation-plan.md#msg-2)接入。
- **OmniChat 0.5.1 接线**：外层 `<OmniChat>` 绑定 `v-model` 与 `operations`（仅按后端 `instanceId + contextId` 建 key，切换模型不重建组件）。用户消息使用 `text` 段；助手侧按[对话消息展示与工具步骤交互优化](../../projects/chat-message-presentation/design.md)渲染：活跃中的思考过程与工具调用（`ai-activity`）以透明底无间距紧凑单行呈现，步骤推进默认仅展开最新一步并保留用户手动切换；每当开始一段新的正常文本回复（`stream`）气泡时，自动将前序连续非内容步骤收拢为无边距 `ai-activity-group` 折叠卡片（标题仅展示区间全局计时 `已工作 <自适应时长>`），思考步骤自身展示实时滚动用时并在结束时冻结。
- **回复超链接安全拦截**：消息区内所有 `<a>` 的点击与中键点击一律先 `preventDefault()` 阻止当前窗口导航（避免相对路径、非法地址或当前页跳转导致白屏）；仅显式 `http://` / `https://` 且无内嵌凭据的合法外部链接通过 `window.open(..., "_blank", "noopener,noreferrer")` 在新标签页或 Electron 系统浏览器（`shell.openExternal`）打开，其余链接静默拦截。Electron 主进程同步对 `setWindowOpenHandler` 做异常兜底与 `will-navigate` / `will-frame-navigate` 导航限制。
- **状态收尾与元信息固定**：思考转正文时封口当前活动；[服务端](../../../apps/graph-agent/src/server/chat/stream/segment-creators.ts)在首个正文段建立时冻结前一工作区间的时长，正文输出耗时不计入该区间。正常结束、失败与主动中止均由宿主封存消息，保留已输出正文与活动状态，并对限长、过滤、工具调用停止及提前 EOF 给出原因提示。每轮回复固定标注发送时的模型、账号、供应商/接入点、协议端点与思考参数，不随后续改选模型变化。[参考实现映射](../reference-code-map.md#单轮试聊的原生代理与展示)

## 2. 私聊、群聊与接收目标

内置聊天界面是一个本地 IM 适配器，用户和员工都是成员。外部平台适配器使用同一事件入口：

```mermaid
sequenceDiagram
    participant U as 发送者（用户/员工/平台）
    participant N as 归一适配器
    participant R as 路由与接纳检查
    participant B as 员工收件箱
    participant L as Agent Loop
    U->>N: 平台事件或内置消息
    N->>R: 归一消息（发送者、会话/线程、mention、正文引用）
    R->>R: 成员/权限 → 作业屏蔽 → 分类
    alt 未屏蔽 @、@全体 或私聊
        R->>B: interrupt 正文
        B->>L: 按需启动 session，以该消息为首输入
    else 普通群消息
        R->>B: queue 无正文通知（锚点/未读数）
        B->>L: 按 idle-batched 策略有界唤醒
    end
    L-->>U: 回复沿原会话/线程发布
```

聊天侧只保留四类概念：

| 概念         | 内容                                                               |
| ------------ | ------------------------------------------------------------------ |
| Conversation | 私聊或群及其成员；讨论线程用 `threadId` 表示                        |
| ChatMessage  | 发送者、会话/线程、正文/附件、mentions、replyTo；原文只存一份       |
| AgentInbox   | 员工收件箱：消息或消息范围引用、模式、可接纳时间                    |
| SessionRoute | 用员工、会话/线程和工作范围定位既有 ExecutionContext               |

用户或获准员工可以私聊任意 subagent，也可以在群中提及它。群聊会话与任务依赖图相互独立。默认一个员工只有一个推进中的 Loop；工作中的聊天路由到该员工明确绑定的作业，独立讨论按“员工 + 会话/线程”保持上下文。

成员与提及按普通 IM 处理：适配器把平台成员/mention ID 映射为稳定员工 ID；同名时由界面或平台明确选择。加入群不自动获得此前私有历史；`@全体` 取发送时成员集合，默认排除发送者。实际身份、成员和访问权由宿主确认。

### 2.1 通知与正文

- 未屏蔽 `@` 给被提及者 **interrupt 正文**，其余群成员只获得 **queue 无正文通知**。
- 普通群广播全部是通知；`@全体` 全部是 interrupt 正文。
- 通知只说明哪个会话有新消息并提供锚点/未读数，不带正文预览、摘要或附件信息。
- Agent 可以用 `conversation_read` 查看，或直接无视；不要求回复。
- 普通回复不自动提及全群，也不自动加载未读群历史。

未屏蔽 `@` 到达而员工尚未启动会话时，按 route 按需启动新 session，以该消息为首输入；来源为群时仍在原群/线程回复。并发启动通过员工邮箱去重。普通通知不逐条启动模型。已释放的临时员工不能复活旧 ID。

### 2.2 临时工作群聊与子群拆分

`ConversationRecord` 支持将群聊标记为临时性工作群（`kind: "group"`、`purpose: "work"`、`ephemeral: true`），作为 `Work + Swarm` 子模式及多智能体任务分组协作的直接沟通基础设施（详见[Swarm 集群派发优化设计 §4](./swarm-dispatch-optimization.md#4-临时群聊沟通与-kanban-视图任务卡片--公告栏)）：

- **复用既有路由与休眠机制**：临时工作群默认采用 `idleActivation.mode = "mentions-only"`（关闭空闲自动接话），成员在群内直接 `@mention` 同行对齐接口契约或求助，未提及的休眠成员仅收到无正文 `notice`（零 Token 消耗），彻底避免广播唤醒风暴。
- **自动支持拆分子任务群**：协调者、子任务负责人或用户可针对具体子任务或工作流创建关联的临时子群（绑定同一 `goalId`、`workstreamId` 与 `parentConversationId`，仅拉入相关参与成员），天然隔离不同分支的讨论噪音。
- **职责分离与只读归档**：临时群聊只承载动态对话沟通；与消息无关的任务卡片状态与置顶公告独立归属 Kanban 视图。关联子任务或 Goal 进入终态后，临时群聊自动置 `archivedAt` 转为只读归档，保留消息历史但不污染常规长期群聊列表。

## 3. 空闲群聊接话

群配置提供 `mentions-only`（仅被 `@` 时响应）和 `idle-batched`（空闲员工批量接话），默认采用后者的保守预设。没有获准预算时只保留通知，不隐式消耗 Goal 预算。

默认流程：

1. 新的非 `@` 人类发言进入群/线程后合并通知；默认 5 秒安静窗口，持续输入时最迟 20 秒检查一次。检查只读元信息、成员状态和既有回复记录，不调用模型做逐消息路由。
2. 已有员工响应或被 `@` 员工正在响应时取消本批。否则从允许自动参与、没有未终止作业、未被用户挂起/停止/禁用的员工中轮选一人；等待中的工作员工不算空闲。
3. 选中员工取得群/线程唯一的自动接话槽，用原 queue 通知启动一次 chat turn。它可以先 pass，也可以 `conversation_read` 后回复。自动 turn 最多 2 个模型 step，每 step 默认一次调用尝试；只有读取本批正文后才发布针对其内容的回复。pass 使用固定输出契约，不发布占位文字。
4. 首人 pass、未回应或失败时，本批最多尝试一名不同的空闲替补；替补也未回复则结束本批并保留未接话状态。员工普通回复不产生新的自动激活批次。

默认限制：同一群/线程每 60 秒最多开始一次自动接话；每小时最多唤醒 6 次，首人、替补和失败均计入；群内各线程共享小时上限和预算。预算耗尽或本批候选全部 pass/失败时，本批结束并保留未接话状态。这些数值是可调整的设计预设。

自动接话使用批量用途中满足工具/上下文契约的经济模型，复用 chat profile 的受限配置：只读本群，最终回复沿原路发布，不启用技能、派单或资源工具。轻量用途不支持工具，不能承担读取循环。

## 4. interrupt、queue、steer

私聊和显式工作追加可以选择模式；群聊由 `@`/通知规则决定。

| 模式      | 行为                                                         |
| --------- | ------------------------------------------------------------ |
| queue     | 排入后续 turn；普通群消息只提供通知，Agent 可查看或无视      |
| steer     | 当前 turn 的下一安全 step 加入；turn 已结束则进入下一 turn   |
| interrupt | 中断当前模型工作段，优先处理正文；保留已发生效果和未完成工作 |

已发送请求不被新消息改写，中断后不执行不完整工具参数。运行中的命令和浏览器资源不因 interrupt 默认终止，结果仍由原工具调用结算。消息按 `source messageId + recipient instanceId` 去重，消费位置记录在 LoopInput/checkpoint，不建立第二套投递生命周期。queue 保持原顺序，steer 的步骤消费与回退互斥。

### 4.1 作业期间的群消息/私聊屏蔽

接受任务并启动作业时，在作业配置登记 `muteGroupMessages` 与 `muteDirectMessages`。命中屏蔽的通道包含 `@`、`@全体` 以及私聊的 interrupt/steer：消息保留在员工收件箱并标记 `holdUntilTaskAttemptId`，直到该 TaskAttempt 终态后才全部以 queue 可获取，不补做迟到打断。普通群消息届时仍只有通知，定向 `@`/私聊保留获准正文。

暂停、等待、临时聊天、交接和重启都不解除屏蔽。终态通过持久邮箱/outbox 释放，保持顺序并防止重复。接纳顺序固定为：**成员/权限 → 作业屏蔽 → `@` interrupt 或普通群通知 queue → 按需启动 session**。工具结果、审批、任务验收和暂停/停止等控制事实不属于普通聊天屏蔽。屏蔽和未读正文不能被自动历史回填、压缩或记忆预取绕过。

## 5. 挂起工作与临时聊天

挂起、恢复和主动停止**只有用户可以从应用内管理入口发起**。它们不注册为 Agent 工具，也不暴露为消息平台命令；即使消息来自用户本人，`/pause`、`/resume`、`/stop` 或自然语言要求也只是聊天内容。Agent 可以报告建议，但不能通过修改图、清空会话或释放仍工作的实例间接执行这些动作。

挂起只冻结原工作 Loop，不主动通知父员工，不取消子工作，不关闭运行命令、浏览器和其他资源。图与主动查询仍展示真实状态。

```mermaid
flowchart TD
    A[用户从管理入口发起挂起] --> B[冻结原 Loop 并保存恢复位置]
    B --> C[同一员工开启临时 session<br/>读取获准工作/资源状态]
    C --> D[处理插入事项并明确选择取消哪些操作]
    D --> E[结束临时聊天]
    E --> F{用户下达明确恢复命令}
    F -->|校验工作版本、资源结果、权限和预算通过| G[原工作继续]
    F -->|校验未通过或未恢复| H[保持挂起，未核对效果继续阻塞]
```

临时上下文使用原身份与独立模型调用序列；结束 turn 或关闭面板不自动恢复原工作。后台结果继续归原工具调用与效果账本，不迁移 tool-call 或重复执行未知效果。临时 session 使用原工作让出的模型槽，后台资源仍占实际容量。首版只保留一个有效挂起 checkpoint，不建立无限挂起栈。

用户挂起或停止的对象不会被自动接话、`@` 或配额恢复重新启动。

## 6. 内置会话工具

| 工具                | 职责                                                           |
| ------------------- | -------------------------------------------------------------- |
| `conversation_send` | 沿 room/thread/replyTo 发送消息                                |
| `conversation_read` | 按通知锚点或获准消息范围读取正文                               |

发送与读取均须经过宿主授权、作业屏蔽和外发检查。已读与忽略状态通过收件箱游标投影维护，无需独立忽略工具。创建群/线程通过会话应用服务完成。

## 7. 关键契约

```typescript
type ConversationActorRef =
  | { kind: "user"; userId: string }
  | { kind: "agent"; instanceId: string };

interface ConversationRecord {
  conversationId: string;
  workspaceId: string;
  kind: "direct" | "group";
  memberRefs: ConversationActorRef[];
  purpose: "work" | "discussion" | "temporary" | "recap" | "dream" | "review";
  goalId?: string;
  /** 临时工作群聊标记（如 Work + Swarm 主群及子任务群）；Goal 终态后自动归档为只读 */
  ephemeral?: boolean;
  /** 子任务群所属的上级群聊与工作流标识 */
  parentConversationId?: string;
  workstreamId?: string;
  archivedAt?: string;
  revision: string;
  idleActivation?: GroupIdleActivationPolicy;
}

interface GroupIdleActivationPolicy {
  mode: "mentions-only" | "idle-batched";
  quietWindowMs: number;
  minWakeIntervalMs: number;
  maxWakeupsPerHour: number;
  budgetAccountId: string;
}

interface ChatMessage {
  messageId: string;
  conversationId: string;
  threadId?: string;
  messageSeq: number;
  sender: ConversationActorRef;
  mentionInstanceIds: string[];
  mentionAll: boolean;
  replyToMessageId?: string;
  contentObjectId: string;
  createdAt: string;
}

interface AgentInboxEntry {
  entryId: string;
  instanceId: string;
  conversationId: string;
  threadId?: string;
  messageIds: string[];
  presentation: "message" | "notice";
  mode: "interrupt" | "queue" | "steer";
  holdUntilTaskAttemptId?: string;
  state: "pending" | "consumed";
  appliedAt?: LoopPosition;
}

interface SessionRoute {
  instanceId: string;
  conversationId: string;
  threadId?: string;
  scope:
    | { kind: "work"; assignmentId: string }
    | { kind: "chat" }
    | { kind: "temporary"; suspensionFrameId: string };
  executionContextId?: string;
}

interface JobMessagePolicy {
  taskAttemptId: string;
  assignmentId: string;
  muteGroupMessages: boolean;
  muteDirectMessages: boolean;
}
```

`ChatMessage` 复用[05 原始消息档案](./05_interception-memory-and-skills.md)的内容对象，不再保存第二份正文。通知只渲染元信息与消息锚点。`JobMessagePolicy` 附在作业配置；`SuspensionFrame` 归属运行时 checkpoint 的恢复元数据。跨存储的消息接纳与任务终态释放复用既有幂等邮箱/outbox。

## 8. 验收场景

- 用户或获准员工可直达任意 subagent；interrupt、queue、steer 的实际生效位置可查，steer 回退不重复响应。
- 未屏蔽 `@`/`@全体` 使用 interrupt 正文；普通群消息只产生 queue 无正文通知，Agent 可查看或忽略。
- 尚未启动的员工被未屏蔽 `@` 时以该消息启动新会话执行段；普通通知不逐条启动，只在配置的空闲接话策略下有界唤醒。
- 无任务员工按安静窗口、单接话槽、轮选/一次替补、冷却和小时预算参与；pass 不发布占位回复，员工回复不自动启动新批次。
- 作业开始可分别屏蔽群聊/私聊，连 `@` 一并延后；只有任务终态释放为 queue，暂停/交接/重启不能提前释放。
- 通知应用与正文读取能由既有 Loop/工具日志区分；自动补群历史或记忆预取不偷带正文。
- 挂起后的临时聊天使用同一身份与独立上下文；原命令/浏览器继续，原工具结果仍正确配对，不主动通知父员工。
- 关闭临时聊天不自动恢复；停止原工作后旧挂起帧不能恢复它。
- 重启不自动退出挂起；重复挂起/恢复与模型调用重试不重做效果或重复扣费。
