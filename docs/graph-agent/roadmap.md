# GraphAgent 产品路线图

**当前已能和模型持续私聊，下一步让助手在一次发送后完成多步处理。** 基础私聊先于职位模板落地，原定 2.1 的模型调用、消息存储、提示词和工具接入也已有大部分基础能力。用户现在可以追问，但遇到需要宿主执行的函数或上游暂停时，仍需由执行循环接手后续步骤。

## 1. 当前进度与推进顺序

步骤编号沿用各专项和长期设计中的引用。下表按建议交付顺序排列，1.2 拆开私聊和群聊，2.1 拆开已交付的基础能力、Chat 循环和 Work 执行。

| 顺序 | 产品能力 | 当前进度 | 交付后用户可以做什么 |
| --- | --- | --- | --- |
| 已交付 | [1.2 基础私聊](#步骤-12-私聊与群聊机制) | 基础版完成 | 选模型、发送、停止、重开会话并继续追问 |
| 已交付 | [2.1 单次调用与工具展示](#步骤-21-基础-agent-loop-与文件终端工具) | 已提前接入私聊 | 预览环境和工具，查看思考、上游工具活动和回答 |
| 下一步 | [2.1 受限 Chat 循环](#chat-loop) | 前置已满足，待实施 | 只发一次消息，在原回复中获得工具处理后的结果 |
| 随后 | [2.1 标准 Work 与本地工具](#work-tools) | 待实施 | 在指定项目中读取、修改文件和执行命令，能停止并核对结果 |
| 协作准备 | [1.1 职位模板与实例](#步骤-11-模板定义与实例创建) | 未实现，可与单助手执行并行 | 从同一职位创建身份和权限可追溯的员工 |
| 协作接入 | [1.2 员工私聊与群聊](#employee-chat) | 未实现 | 指定员工会话，通过群聊点名、接话并沿原线程回复 |
| 协作执行 | [2.2 本机派发](#步骤-22-简单派发与任意层级-subagent) | 待实施 | 将一个目标拆给多个员工并汇总交付物 |
| 后续增强 | 阶段 3 | 依赖本机协作 | 使用记忆、技能、更多工具、拦截器与跨设备派发 |
| 后续扩展 | 阶段 4 | 按能力分别接入 | 使用高级工作流、定时任务、外部 Agent 与管理看板 |

**优先把单个助手做完整。** 现有 Chat 已有默认助手和模型绑定，可以直接推进宿主循环。标准 Work 需要项目、执行目标和授权策略。职位模板解决员工身份和生命周期，等到引入具名员工和派发时再与执行层结合。群聊界面无需阻塞本机派发开发，两者共用员工收件箱和消息路由。

```mermaid
flowchart TD
    Chat["已交付 · 基础私聊与单次调用"] --> Loop["下一步 · Chat 同轮推进"]
    Loop --> Work["标准 Work 与文件、终端工具"]
    Env["项目、目标与生效策略"] --> Work
    Chat --> Mail["员工私聊、收件箱与路由"]
    Role["职位模板与实例"] --> Mail
    Mail --> Group["群聊与通知"]
    Mail --> Dispatch["本机任务派发"]
    Work --> Dispatch
    Dispatch --> S31["3.1 记忆"]
    S31 --> S32["3.2 技能"]
    Dispatch --> S33["3.3 跨设备派发"]
    Dispatch --> S34["3.4 剩余工具"]
    Dispatch --> S35["3.5 拦截器"]
    Group --> S41["4.1 高级工作流"]
    S33 --> S41
    S34 --> S41
    S35 --> S41
    S31 --> S42["4.2 定时与记忆整理"]
    S32 --> S42
    S35 --> S43["4.3 A2A"]
    S43 --> S44["4.4 外部 Agent"]
    S41 --> S45["4.5 管理看板"]
    S42 --> S45
    S44 --> S45
```

## 2. 从基础私聊到单助手执行

### 步骤 1.2 私聊与群聊机制

**基础私聊已交付。** Web 与 Electron 共用前端和 Hono 服务。用户可跨账号选模型、调整思考参数、预览环境、发送与显式停止。首条输入接纳前，新对话只作占位。接纳后保存消息，重复投递不重复推理。可按标题切换、重命名、删除会话，重开后使用已保存的公开正文继续追问。

现有私聊面向默认助手。与具名员工对话、群成员路由和通知见[员工私聊与群聊](#employee-chat)。已保存历史可供浏览，完整的断连追赶、跨轮原生历史恢复、媒体分离、归档清理与目录切换仍按[消息专项第二至五批](../projects/message-persistence-and-translation/implementation-plan.md#msg-2)分别交付。

### 步骤 2.1 基础 Agent Loop 与文件/终端工具

**已交付的基础能力**直接复用[共享底座](../architecture.md)和[前端服务契约](./design/frontend-contract.md)。供应商、账号、模型目录与路由已接入，凭据使用私有存储或独立 Broker 授权，GraphAgent 不访问 PolyQuota 数据库。

| 能力 | 已经可以复用 | 剩余边界 |
| --- | --- | --- |
| [消息与协议翻译](../projects/message-persistence-and-translation/implementation-plan.md#第一批验收与-agent-loop-交接) | 持久输入、四个聊天端点、真实模型调用、离线替身、流式投影、调用结算和整轮封存 | 执行器能交接步骤结果，当前控制器每轮只调用一次 |
| [提示词](../projects/prompt-system/implementation-plan.md#prompt-12) | 资源包、宿主规则、Chat 身份、环境快照、当前输入与可用工具指导 | 每一步重新组合、裁剪和保存调用快照 |
| [服务端工具](../projects/server-tool-calling/implementation-plan.md#tools-4) | 供应商候选、协议声明、同名过滤、上游工具回执与用量展示 | 本地调用的授权派发、回填与效果核对 |

<a id="chat-loop"></a>

#### 下一步　在受限 Chat 内完成一轮多步处理

1. [LOOP-1.1](../projects/agent-loop/implementation-plan.md#loop-11) 用离线替身驱动宿主自动选择下一动作，内置分模式迭代上限（`chat` 默认 32 步、`work` 默认 128 步，工具调用保底 512 次）与 `LoopGuard` 扩展位，记录步骤位置与检查点，验证取消、受控重试和整轮只封存一次。可与 [CFILE-1 / CFILE-2](../projects/core-file-tools/implementation-plan.md) 并行交付最小本地工具运行时（固定并发 4）、路径校验与策略解耦及 4 个核心文件工具（`files_list`/`files_read`/`files_write`/`files_edit`）。
2. [LOOP-1.2 与 PROMPT-1.3](../projects/agent-loop/implementation-plan.md#joint-chat) 在同一个步骤边界并行接入。用实际生效的工具和绑定组合上下文，核对绑定指纹与上下文窗口，容量不足时停止出站。
3. [LOOP-1.3](../projects/agent-loop/implementation-plan.md#loop-13) 与 [CFILE-3](../projects/core-file-tools/implementation-plan.md#cfile-3) 汇合验收混合工具、`pause_turn` 续写与真实核心文件工具闭环。上游已执行的搜索不重复派发，本地核心文件工具在会话 `chat-temp` 内真实读写并按工具调用 ID 配对，用户在同一条回复中看到最终正文。

**退出条件**　一次输入可以触发受步数上限约束的多次模型调用与真实本地文件工具读写，用户无需重发。停止或触达上限后不再启动新调用或派发未执行工具，迟到回执不能重启循环。Chat 保持无项目绑定，高级文件管理、循环输出与重复工具调用检测、完整跨轮历史恢复由后续阶段独立推进。

<a id="work-tools"></a>

#### 随后　在标准 Work 中交付真实操作结果

先提供项目、单一执行目标和生效策略，再联合接入 [Work 循环](../projects/agent-loop/implementation-plan.md#loop-2)（启用 Work 更高迭代上限）与[项目提示词](../projects/prompt-system/implementation-plan.md#prompt-2)。把项目指令、任务、工具定义和历史限制在获准的执行环境内。返回 Chat 后不沿用 Work 权限。

- 复用首批 4 个核心文件工具（`files_list`/`files_read`/`files_write`/`files_edit`），补齐高级文件管理（`files_search` 实时搜索与 `files_prepare`/`files_apply` 批量预览提交）。
- 终端工具支持直接 argv、受管 shell、stdio 读取、等待和取消。
- 通过 `LoopGuard` 补齐循环文本输出检测与重复相同工具调用检测，在异常循环时及时停止。
- 调用前做基础预算预留，调用后按用量结算。与[中断恢复](../projects/message-persistence-and-translation/implementation-plan.md#msg-2)一起核对工具效果，区分可重试请求与结果未知的写操作。

**2.1 整体验收**

- 用户提出目标后，Agent 可以读取资料、调用文件和终端工具并提交结果；
- 工具参数不完整或截断时不执行，完整结果与工具调用 ID 正确配对；
- 模型流中断、工具失败和重启不会重复执行已发生副作用；
- 工作目录、编码、shell 和进程取消行为在 Windows 样本上可验证；
- 基础预算能预留与结算，复杂软限额和跨设备策略留在 3.3。验收无需任务图、派发、记忆或拦截器。

**关联文档**：[03_Agent Loop、派发与任务执行](./design/03_agent-loop-dispatch-and-execution.md)、[04_工具调用](./design/04_tool-execution.md)、[tools/](./design/tools/README.md)。

## 3. 从单助手到本机多智能体协作

### 步骤 1.1 模板定义与实例创建

**尚未实现。** 用户先发布职位模板，再从指定修订创建持久或临时实例。当前 Chat 中选择的模型只决定推理绑定，不能代替员工身份、技能和授权。

**交付**：

- `AgentTemplateRevision` 的不可变结构：身份、技能契约、模型/工具/委托/记忆/排班策略；
- `AgentInstance` 结构、身份种子、持久/临时雇佣类型和生命周期状态；
- 模板发布、实例创建、释放、page-out 与只读审计记录；
- 用工请求与简单实例选择（sticky、least-loaded、create、queue）；
- fake 存储与时钟，验证模板更新不影响已有实例。

**退出条件**：

- 同一模板可以创建多个持久实例和临时实例，身份、模板修订和权限可追溯；
- 临时实例完成职责后可以生成交接摘要并释放，历史记录仍可查询；
- 模板不可原地修改，实例不能引用不存在的修订；
- 不包含模型调用、任务图或工具执行。

**关联文档**：[01_Agent 模板与实例](./design/01_agent-template-and-instance.md)。

<a id="employee-chat"></a>

### 步骤 1.2 后续　员工私聊与群聊

**群聊尚未实现。** 先让员工收件箱和消息路由可独立验收，供 2.2 复用。群内点名、通知与空闲接话在此基础上扩展。

**交付**：

- 复用已交付的 Conversation 和消息存储，补齐员工与会话成员的关联、AgentInbox、SessionRoute 及线程路由；
- 先在内置聊天界面或测试客户端按实例选择收件人，再接入群聊；
- `@` 与普通群消息的接收规则：未屏蔽 `@` 为 interrupt 正文，普通群消息为 queue 无正文通知；
- 员工可以 `conversation_read` 查看正文，或不回复；
- 群聊回复沿原会话/线程发送，不自动唤醒全群；
- 空闲群聊接话的最小版本：通知合并、轮选、pass、一次替补、冷却和预算占位。

**退出条件**：

- 员工私聊沿指定实例完成一问一答，消息和回复可归档、可重放；
- 群聊中 `@` 的员工收到正文并可以回复，其他成员只收到通知；
- Agent 可以查看或忽略通知，普通回复不产生新的自动激活批次；
- 同一消息重复投递不重复响应；
- 挂起/恢复/停止仍只保留应用管理入口，不作为聊天命令实现。

**关联文档**　[消息聊天](./design/02_conversation-and-messaging.md)。

### 步骤 2.2 简单派发与任意层级 subagent

**目标**　复用单助手执行、员工身份和收件箱，把一个目标拆给本机多个实例。单次调用沿用 2.1 的预算保护，任务间预算分配和亲和策略留到 3.3。

**交付**：

- Goal、Task、TaskAttempt、Assignment 的最小结构；
- 协调 Agent 可以创建子 Task 并派发给其他实例，支持单次批量/分片扇出（`dispatch_group`）与 `writeScopes` 写入范围冲突预警；
- 接受、拒绝、排队的最小协议，及协调者零轮询汇聚（`dispatch_wait` + 可选 `outputSchema`）；
- 子 Agent 可以继续派发 subagent，层级不固定，但受最大深度和实例容量保护；
- 任务终态与交付物最小验收；
- 邮箱顺序处理邀请，长任务让出邮箱；
- 简单恢复：重启后待处理派单和运行中任务不丢失。

**退出条件**：

- 一个入口可以分成多个子任务并合流；
- 子 Agent 可以继续派发，层级深度可配置；
- 多来源同时派单不丢邀请、不混上下文；
- 取消父任务时，独占子工作可取消，共享工作只移除请求者；
- 派发层预算只做占位或简单上限，不做完整预留、软限额和亲和；
- 不要求跨设备，所有实例在本机运行。

**关联文档**：[03_Agent Loop、派发与任务执行](./design/03_agent-loop-dispatch-and-execution.md)、[Swarm 集群派发优化设计](./design/swarm-dispatch-optimization.md)。

## 4. 阶段 3：强化

### 步骤 3.1 内置记忆

**目标**：实现内置记忆，使员工可以跨任务保留可检索知识。

**交付**：

- 原始消息档案与记忆库分离；
- 默认 Markdown 文件/真实目录后端，一份文件一条记忆；
- 短期、长期、journal 三类记忆和 `MEMORY.md`/`USER.md` 自动注入；
- `memory_list/search/read/manage` 与 `conversation_recall` 工具；
- 关键词、标签、目录和时间检索，索引可重建；
- 版本检查、归档、外部编辑冲突和来源引用。

**退出条件**：

- 不调用模型也能建立目录、编辑记忆并检索；
- 通用文件/终端工具不能绕过记忆工具修改宿主管理资源；
- 删除索引后可重建相同知识视图；
- 长期记忆按预算注入，实际采用版本可从调用快照回查；
- 原始消息不被压缩、recap 或记忆更新覆写。

**关联文档**：[05_拦截器、记忆、整理与技能](./design/05_interception-memory-and-skills.md)。

### 步骤 3.2 技能加载与生成

**目标**：实现 Skill 加载与生成，使程序性经验可版本化管理。

**交付**：

- `SKILL.md` 目录包、附件清单和完整包 revision；
- 技能草稿、启用、停用、合并和旧版本保护；
- 按任务与工具授权选择技能，只注入适用摘要、步骤和验证方式；
- recap 可以生成技能草稿；
- 技能依赖的工具缺失时明确不可用，不临时扩权。

**退出条件**：

- 运行中的 Loop 继续使用旧技能版本，合并/停用不破坏执行；
- 技能脚本存在不代表有执行授权；
- 外部导入技能默认不可信；
- 技能正文不提升为宿主规则。

**关联文档**：[05_拦截器、记忆、整理与技能](./design/05_interception-memory-and-skills.md)。

### 步骤 3.3 跨设备多客户端派发与完整策略

**目标**：实现跨设备多客户端派发，并补齐预算、模型选择和亲和机制。

**交付**：

- 控制面与执行面分离，多设备 Worker 注册、心跳、能力和容量；
- 设备位置、资源、trustZone、provider 和反亲和约束；
- 完整 Goal → Task → Assignment 预算树、原子预留、结算、软限额收尾与组级并发泳道（`SwarmGroupLane`）；
- `ModelPolicy` 交集、共享模型目录过滤、`ProviderRouteSelection`、`ModelLease` 与通用安全边界原地模型热切（覆盖单 Agent `Work`、多轮 `Chat`、单点 Subagent 与集群批量切换）；
- 写作者 `worktree` / `clone` 隔离与 `Land-before-Release` 落盘门禁、基于真实进展的活动停滞检测；
- 跨模型/协议交接的可移植摘要和效果核对；
- 多客户端同时连接时的单写入者、epoch 和 fencing；
- 独立的设备注册、DeviceGrant、资源绑定、固定放置与本地 Gate；
- 版本化产物 manifest、跨设备权限、断点续传、哈希核验与交付回执；
- 离线、重连、取消和未知效果处理。

**退出条件**：

- 同一 Workspace 的任务可以派发到不同设备，事实仍由单一 Ledger 管理；
- 并发子任务不能超售同一预算；
- 目录刷新或账号变化不影响在途流；
- 设备丢失不会自动在另一设备重做未知副作用；
- 未获准的 Worker 不能扩大权限或预算；
- 本机模式与跨设备模式使用相同领域契约；
- UI 切换不改变自主 Worker 授权；两台获准设备的独立任务可真正并行；
- start 应答丢失不重复执行，断线暂停/取消区分 pending 与 applied；
- 远端文件未传输时显示所属设备，不能声称目标设备已收到。

**实施切分**：按[跨设备专项设计](./design/cross-device-dispatch-design.md)依次完成 3.3a 身份与注册、3.3b 放置与执行、3.3c 产物与恢复、3.3d 工作台与加固；保留本节预算、模型和亲和交付，与各子阶段共同验收。不依赖阶段 4.4 厂商适配来实现自主 Worker。

**关联文档**：[03_Agent Loop、派发与任务执行](./design/03_agent-loop-dispatch-and-execution.md)、[跨设备任务派发设计](./design/cross-device-dispatch-design.md)、[Swarm 集群派发优化设计](./design/swarm-dispatch-optimization.md)、[dots 设备连接实测报告](../common/exploration/dots.md)、[共享 Provider Platform](../common/core/provider/design.md)。

### 步骤 3.4 剩余工具

**目标**：补齐除文件、终端之外的工具能力。

**交付**：

- `files_prepare/apply`、实时搜索选择、逐项排除和版本化提交；
- `result_read`、文件 diff/patch/三方合并；
- Git 状态、差异、历史、暂存和提交；
- 网页 `web_search/web_extract/web_crawl`，首版优先 Tavily；
- `http_request/http_download`、后台下载与完成/失败事件；
- `media_view` 图片与默认 15 秒内短视频；
- `execute_code` 一次性 Node/Python；
- `ask_user`、`todo_read/todo_update`；
- Browser use 按需安装 Chrome DevTools MCP；桌面能力作为可选扩展。

**退出条件**：

- 每项工具按专项矩阵验证失败、取消、重启和部分失败；
- 大结果可继续读取，不重执行原操作；
- 文件修改返回逐项命中/改动和写后核验；
- 网页结果区分搜索摘要、抽取正文和抓取覆盖；
- 工具存在不代表已授权，远端声明能力默认待验证。

**关联文档**：[04_工具调用](./design/04_tool-execution.md)、[tools/](./design/tools/README.md)。

### 步骤 3.5 拦截器

**目标**：实现可配置的拦截器与策略门。

**交付**：

- 用户输入、派单、消息、上下文读取、模型请求/响应、工具调用/结果、产物发布和记忆写入拦截点；
- `continue/transform/block/require-input/short-circuit` 决策；
- 版本化 binding、处理器顺序、策略快照和审批绑定；
- 确定性安全处理器与受控语义审查员工；
- 变换后重新校验权限、资源和副作用；
- 流式内容的首版完整消息检查与发布。

**退出条件**：

- 秘密在输入、记忆、摘要、附件、工具错误和产物中均不能未授权外发；
- 参数或目标变化使旧审批失效；
- 语义审查不递归调用自身，也不能借 bypass 跳过本地检查；
- 拦截不能扩大权限或直接完成 Task；
- 用户暂停/停止不被拦截器或 Agent 绕过。

**关联文档**：[05_拦截器、记忆、整理与技能](./design/05_interception-memory-and-skills.md)。

## 5. 阶段 4：优化与额外功能

### 步骤 4.1 高级任务工作流

**目标**：实现群聊任务发布与接收、任务转包、临时会话、消息打断、任务图监控和其它高级任务工作流管理。

**交付**：

- 群聊中从讨论发起正式委托，生成 DelegationRequest/Task；`Work + Swarm` 子模式开关与前置依赖校验、基于临时群聊的主群/子群沟通、Kanban 任务卡片与公告栏（CAS 自主认领）及可选只读 `@monitor`；
- 任务转包、责任链、授权交集和预算来源展示；
- 挂起并临时聊天、恢复和资源处理；`contextMode: "fork"` 受控上下文分叉；
- interrupt/queue/steer 的接收目标与生效位置可视化；
- 分叉合流、返工轮次、共享消费者、独占后继和未知效果核对；
- 候选竞争、独立评审、批量并行尝试和跨 Goal 产物复用；
- 工作台中的完整任务图监控、集群多视图（Overview / Kanban / Chats / Members / Graph）与只读时间轴回放及干预入口。

**退出条件**：

- 群聊消息不会直接变成 Assignment；
- 转包不改变最终交付责任，除非用户明确转移；
- 临时会话不自动恢复原工作，原资源和工具结果正确配对；
- 高级工作流不破坏单一交付责任人、版本化输入和预算归因。

**关联文档**：[02_消息聊天](./design/02_conversation-and-messaging.md)、[03_Agent Loop、派发与任务执行](./design/03_agent-loop-dispatch-and-execution.md)、[06_工作台与外部对接](./design/06_workspace-and-integrations.md)、[Swarm 集群派发优化设计](./design/swarm-dispatch-optimization.md)。

### 步骤 4.2 定时任务、Recap、做梦与记忆整理

**目标**：实现定时任务、recap 自我优化、做梦和记忆整理。

**交付**：

- 定时任务配置、时区、目标 namespace、预算、权限快照和通知；
- 任务结算触发 recap，生成短期记忆与技能草稿；
- 手动/空闲/定时做梦，批量用途选择 dreamModel；
- `prepare → reflect(optional) → consolidate → validate → commit → report` 阶段；
- 候选来源门槛、证据复核、CAS、journal、冲突界面和回填；
- 索引维护、失败重试和变更集回滚。

**退出条件**：

- 短任务可以产生有证据的记忆/技能；
- 做梦使用独立上下文，不扮演原员工；
- 并发编辑不覆盖新内容，journal 不可原地改写；
- 合并/删除不破坏运行中的旧技能；
- 整理失败不改变任务终态；
- 无可用批量候选时按配置回退或明确排队。

**关联文档**：[05_拦截器、记忆、整理与技能](./design/05_interception-memory-and-skills.md)、[06_工作台与外部对接](./design/06_workspace-and-integrations.md)。

### 步骤 4.3 A2A 协议适配

**目标**：实现 A2A 导入与发布。

**交付**：

- `AgentDeployment` 和 AgentCard 确定性投影、签名与扩展声明；
- 外部任务 → 内部 StaffingRequest/Assignment 映射；
- 内部状态到 A2A TaskState 的粗粒度映射；
- Artifact 发布、`contextId` 连续性、实例亲和扩展；
- 外部 AgentCard 导入为受限 RemoteAgentTemplate；
- 远端任务 ID、cursor、Artifact、取消和未知消耗处理；
- 固定规范版本和 interop fixture。

**退出条件**：

- 未协商扩展的标准 A2A Client 仍可使用 AgentCard 和 Task API；
- Message 不作为正式结果唯一载体，结果形成 Artifact；
- 外部技能声明默认不可信；
- 取消请求被接受不等于远端已终止；
- 内部 PAUSED/WAITING/UNKNOWN 不伪装成 A2A 新枚举。

**关联文档**：[06_工作台与外部对接](./design/06_workspace-and-integrations.md)。

### 步骤 4.4 外部 Agent 与 Coding Agent 远程调用

**目标**：支持外部 Agent 和 Codex/Claude Code 等外部客户端的远程调用。

**交付**：

- 外部客户端接入 GraphAgent 的受控 API：提交任务、状态流、干预和产物读取；
- GraphAgent 调用外部 coding agent 的 `RemoteAgentPort` 适配器；
- 远端会话 ID、事件 cursor、取消、重连和未知效果处理；
- 工作区路径、工具、预算和凭据的显式授予；
- 产物在纳入本地验收前重新读取和核对；
- 厂商公开 CLI/SDK 或 MCP 适配，不复制其运行时。

**退出条件**：

- 外部客户端不能直接写 Ledger 或绕过用户管理命令；
- 外部 Agent 不能继承内部凭据、记忆库或拦截配置；
- 远端取消和未知结果可解释；
- 远端事件不重复，progress 不被当作本地终态；
- 适配器版本、授权和沙箱行为有固定 fixture。

**关联文档**：[06_工作台与外部对接](./design/06_workspace-and-integrations.md)。

### 步骤 4.5 管理看板

**目标**：实现跨领域的管理看板。

**交付**：

- 运行中 Goal、任务图规模、等待/失败/暂停和关键阻塞；
- 员工容量、排队、Drain、page-out 和实例健康；
- 预算消耗、预留、未知用量、账号窗口和后台整理费用；
- 拦截阻断、审批积压、未知效果和完整性冲突；
- 定时任务、recap/做梦作业、失败重试和变更集回滚入口；
- 外部连接健康与最近错误。

**退出条件**：

- 看板只读聚合投影，管理动作仍走领域应用服务；
- 数据与各领域权威快照一致，不引入第二套状态；
- 凭据和原始秘密不进入看板；
- 关键阻塞和失败原因可定位到对象与命令。

**关联文档**：[06_工作台与外部对接](./design/06_workspace-and-integrations.md)。

## 6. 验证层次

| 层次            | 主要证据                                                                           |
| --------------- | ---------------------------------------------------------------------------------- |
| 领域契约        | 图修改原子性、版本、生命周期、共享取消、循环与权限不变量                           |
| 运行恢复        | 关键提交点注入崩溃、重放、重复投递、旧 epoch、未知工具效果                         |
| 预算与策略      | 并发预留、用量未知/迟到、软限额收尾、辅助任务费用、安全失败                        |
| Provider/工具   | 无网络 fixture、完整工具配对、原生状态、取消与最小真实账号闭环                     |
| Agent Loop/提示 | turn 与任务终态分离、输入边界、截断/中断工具参数、用途能力、来源权威、实际调用快照 |
| 知识整理        | 树目录检索、revision 冲突、独立上下文、journal 不变性、技能版本保护                |
| UI/宿主         | fake 应用服务、图干预、多面板/断线、生命周期、真实宿主资源与打包行为               |
| 外部互操作      | A2A fixture、外部客户端重连/取消、未知远端效果、凭据隔离                           |

## 7. 按交付节点落实的决策

- **受限 Chat 循环**　确认步骤检查点、调用快照与准备上下文的归属，使用现有协议夹具和可用推理路由核对同轮推进。
- **标准 Work 与真实工具**　确定工作区授权、子进程取消、效果核对与基础账本的原子预留规则。核对私有和共享凭据下的撤权行为。
- **职位模板与本机派发**　确定模板修订、员工生命周期、Task 与 Assignment 的恢复和取消语义，验证持久收件箱与事件投递。分别在 Web 和 Electron 验证执行图布局。
- **记忆与技能**　确定 Markdown MemoryStore 与 SQLite 消息档案的发布和恢复协议，以及工作模型与辅助模型的组合。
- 跨设备领域边界按[专项设计](./design/cross-device-dispatch-design.md)落实；工程选型仍需确定控制面宿主、认证与密钥轮换、心跳/租约期限、中继内容库、配额与保留策略，并验证离线恢复。
- A2A 规范版本、外部 coding agent 适配器的固定版本与沙箱行为。
