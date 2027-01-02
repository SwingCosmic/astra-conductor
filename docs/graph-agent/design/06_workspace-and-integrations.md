# 06_工作台与外部对接

| 项目     | 内容                                                                 |
| -------- | -------------------------------------------------------------------- |
| 状态     | 工作台与集成能力的目标设计，采用项目规定的 Vue 前端与 Hono 应用入口 |
| 层级     | 第 6 层：用户交互、外部协议与管理功能                                |
| 依赖     | [01 模板与实例](./01_agent-template-and-instance.md)、[02 消息聊天](./02_conversation-and-messaging.md)、[03 执行层](./03_agent-loop-dispatch-and-execution.md)、[04 工具执行](./04_tool-execution.md)、[05 拦截与记忆](./05_interception-memory-and-skills.md) |

## 1. 导航与首页

应用左侧主侧栏采用三段式 Harness 结构，会话列表直接承载于主侧栏中，不嵌套在对话页内部：

- **顶区（固定）**：产品品牌（右侧紧邻版本号）、桌面端侧栏折叠按钮与通栏「新建对话」主动作按钮。
- **中区（唯一可滚动区）**：承载**对话（Chat）**会话列表与**项目（Projects）**任务分组列表（默认侧栏宽 `280px`，桌面窗口默认 `1440×900`）。当前仅开放 Chat 阶段，「项目」分组先以占位提示呈现，待 Work 模式落地后接入项目与 Goal/Task 树；对话与项目的 `···` 操作按钮均使用弹出式浮层菜单，不向下挤压列表高度。每个 Project 映射独立 Workspace，其下按 Goal 汇总历史任务，展开后显示子 Task，不把每次模型调用都变成一条侧栏会话。未指定项目直接发起 Work 任务时自动归入默认项目。
- **底区（固定）**：保留工作台管理菜单（当前为模型配置、供应商、凭据管理）以及单行脚栏（左侧紧凑外观模式切换器，右侧并入更大的「设置」按钮，两者留 `12px` 间距）；后续新增的职位与员工、记忆与技能、拦截策略、工具与连接、整理/定时任务等管理入口统一收纳至可折叠管理分组或二级管理页，避免底区无限增高挤压中区列表。

侧栏分组、默认项目、Git Worktree 隔离及模式/安全档位控件约定见[07 模式与环境](./07_modes-and-environment.md)，当前从试聊页转正与三段式主侧栏改造方案见[正式聊天页与主侧栏改造](../../projects/chat-page-and-sidebar/design.md)。

首页空状态展示模式切换（`Chat` / `Work` 及可叠加的 `Plan` / `Spec` / `Goal` / `Swarm` 子模式开关；`Plan` 与 `Spec` 互斥，向 `Goal` / `Swarm` 叠加 `Plan` / `Spec` 或 `confirm` 安全策略时给出非阻断阻碍警告）、`Work` 下的安全策略选择器（`Chat` 模式固定使用受限安全策略并隐藏选择器）、目标输入、项目/Worktree 环境选择、预算与授权摘要，以及最近目标。提交后直接进入该会话或 Goal 的执行图。输入框只要求用户提供目标，预算、模型策略、安全策略和资源采用可见默认值，可展开调整；缺失必需配置、特权不满足安全研究策略或 `Work + Swarm` 前置依赖未就绪时返回具体原因与修复入口。

本阶段首页和任务页采用执行图、节点详情及输入区。**不实现 2.5D 办公室、人物动作/气泡和点击人物互动**；普通头像、名称、状态颜色与运行提示服务于执行信息展示。

## 2. 任务工作台

| 区域           | 展示与交互                                                                                  |
| -------------- | ------------------------------------------------------------------------------------------- |
| 顶部 Goal 摘要 | 目标、验收条件、总体状态、预算、关键阻塞、暂停/恢复/停止                                    |
| 主执行图       | Task 节点、派单/依赖/审查、分叉合流、返工轮次、员工和产物摘要                               |
| 节点详情面板   | 固定工作版本、角色与员工、对话、步骤/工具、输入、产物、审查、预算、历史                     |
| 持续输入区     | 给 Goal/员工工作或群聊发送消息；私聊选择模式，群聊按 `@`/通知规则投递，显示接收目标与生效位置 |
| 待处理区       | 用户输入、审批、未知效果核对、预算调整、整理冲突                                            |

节点主身份是 Task/Attempt，展示负责人和参与员工。相同员工在多个节点中出现时可以进入员工详情，不合并不同任务；员工派单关系作为可切换覆盖层，Actor/Worker 部署位置不默认出现在产品图中。

运行节点显示当前步骤和轻量动画；颜色同时配文字/图标，区分执行、等待依赖、排队、配额等待、待用户、审查、暂停、空闲、失败和完成。

图支持缩放、定位当前工作、搜索任务/员工、折叠子图与返工轮次、仅显示失败/等待、时间线与历史版本。初始布局确定后，增量更新尽量保持位置和选择，避免流式 token 导致整图移动。

详情默认展示可解释进度、工具事实和模型已提供的正文；不要求暴露模型未提供的内部推理。大型工具输出显示脱敏摘要与受控附件入口。已验收产物可以打开、导出，并查看输入/验证血缘。

### 2.1 高级任务工作流

以下能力在阶段 4.1 落地，UI 必须能观察和控制，而不是只存在于后台：

- **群聊任务发布与接收**：群成员可以从讨论中发起正式委托，但必须生成 DelegationRequest/Task，不把聊天消息直接变成 Assignment；接收方可接受、拒绝或排队。
- **任务转包**：展示原责任链、授权交集和预算来源；转包不改变最终交付责任，除非用户明确转移。
- **临时会话**：从节点进入挂起并临时聊天，独立显示原工作冻结状态、保留资源和临时上下文。
- **消息打断**：显示 interrupt/queue/steer 的接收目标与实际生效位置；被打断的模型工作段和继续工作的资源分别展示。
- **任务图监控**：分叉合流、返工轮次、等待原因、共享消费者、独占后继和未知效果核对入口。
- **其他高级工作流**：候选竞争、独立评审、批量并行尝试、跨 Goal 产物复用和交接记录。

### 2.2 集群多视图与时间轴回放（`Work + Swarm`）

当任务按需开启 `Work + Swarm` 子模式时，任务工作台在顶部 Goal 摘要下方提供派生自同一 Durable Ledger 的五个视图（详见[Swarm 集群派发优化设计 §7](./swarm-dispatch-optimization.md#7-集群工作台多视图与时间轴回放)）：

- **Overview（总览）**：展示 Goal 目标卡片、当前 `Running` 活跃 Worker 的实时脱敏步骤（如正在执行的工具或读群动作）、总任务完成度进度条，以及按 Workstream 聚合的分组推进卡片。
- **Kanban（看板与公告）**：承载所有非消息类的结构化任务与公告——顶部置顶集群公告栏（全局验收口径、定稿接口契约、禁改范围声明），下方按状态列展示任务卡片（负责人、`blockedBy`、`writeScopes` / `writeScopeWarnings`、Worktree 落盘状态、产物链接与认领/干预入口）。
- **Chats（临时群聊）**：展示 Goal 临时主工作群及按子任务/工作流拆分的临时子群切换列表，直接复用标准群聊交互（`@mention`、搜索筛选、用户发送受控消息），Goal 终结后自动转为只读归档。
- **Members（成员）**：集群成员名册，展示角色模板、运行态、`inherit / worktree / clone` 隔离目录与落盘状态、当前模型绑定及消耗，提供单人/按组原地模型热切、临时聊天与 Worktree Diff 入口。
- **Graph（拓扑与时间轴回放）**：除既有 Task DAG 外，支持按 Workstream 聚类的 **Clustered / Hive** 视图与 **Mentions** 群聊通信视图，并配备只读历史时间轴回放条（播放/步进/倍速/回到 `Live`），用于复盘任务卡片迁移、公告发布与群聊协作演化。

## 3. 干预操作

暂停、修改、加派、重试、转交、原地模型热切和插入审查均调用应用服务命令。挂起、恢复和主动停止只有用户可以通过应用内管理入口执行；Agent 和消息平台不提供对应工具/命令。UI 按命令回执和后续事件展示 `accepted / applied / rejected`，进行中的长操作显示 `applying`，收到 `applied` 后再显示已生效。

**原地模型热切**面向所有工作模式开放：用户可在单轮/多轮 `Chat`、普通 `Work` 节点详情以及 `Work + Swarm` 成员列表中按需更换模型、账号或思考强度；若当前存在在途模型流，界面明确提示将在当前步骤结算后生效（或由用户显式中止本轮流后再切换），切换后的新调用保留原任务与上下文，历史轮次仍固定展示当时实际使用的模型元信息（规则见[03 §6.6](./03_agent-loop-dispatch-and-execution.md#66-原地模型热切in-place-model-hot-swap)）。

修改要求先显示新旧版本差异、受影响的已执行工作和下游，再提交 TaskRevision。停止操作展示独占后继、共享消费者与在途工具影响；已有授权范围内不增加额外确认。具体有外部副作用且缺少授权时，由服务返回待授权操作内容。

插入拦截器可以从连线或节点打开 binding 设置，选择阶段、作用范围、处理器和失败策略。连线是配置入口，新策略仅作用于下一次未穿过边界的消息或执行动作，历史已发送内容保持只读。

追加消息明确投递 Goal 协调入口、员工工作上下文或独立私聊/群聊；私聊/显式工作追加可选 interrupt/queue/steer，群聊按规则确定。界面通过收件箱与已有工具记录区分通知应用和正文读取，不强制增加逐消息已读/忽略操作。同名选择稳定实例，不自动送到最近活跃任务；尚未启动的员工被未屏蔽 `@` 时显示以该消息启动的新会话执行段。

接单/作业启动配置分别显示“屏蔽群消息”和“屏蔽私聊”，说明包含 `@`、直到任务终止才以 queue 释放。被屏蔽消息显示仍在收件箱等待任务终止，不显示已经打断或已读；暂停、临时聊天和交接不解除屏蔽。

节点提供“挂起并临时聊天”：显示原工作已冻结、保留的命令/浏览器资源和临时对话；资源可以由获准工具明确取消，界面不会将挂起等同于清空资源。临时聊天有独立导航与正文，关闭面板只结束显示；“结束聊天”和“结束并恢复工作”是明确服务动作。恢复前显示需要处理的工作版本冲突或未知效果。

群设置提供“仅 `@` 响应”和默认“空闲批量接话”，后者显示通知合并窗口、冷却、每小时唤醒上限、聊天模型用途和独立预算。无人接话时展示候选不足、pass、额度或冷却原因，保留 `@` 指定员工的入口。

## 4. 管理页面

| 页面           | 首要功能                                                                            |
| -------------- | ----------------------------------------------------------------------------------- |
| 职位模板       | 查看能力卡、身份、ModelPolicy、工具/委托/记忆策略；编辑草稿并发布不可变修订         |
| 员工           | 身份、模板版本、排班、邮箱队列、当前 Assignment、预算与记忆；Drain/page-out/release |
| 记忆           | 目录树、层级与时间筛选、关键词搜索、内容编辑、版本差异、来源、冲突和归档            |
| 技能           | 前提、步骤、证据、工具依赖、信任与版本；草稿启用、合并、停用                        |
| 拦截策略       | bindings、顺序、处理器版本、试运行结果、阻断记录与受控差异                          |
| 模型与账号     | 共享目录、授权绑定、可执行能力、配额事实时间、ModelPolicy 与辅助模型选择            |
| 工具与连接     | 目录、运行位置、资源范围、权限与健康；本机工具、MCP、后续 A2A                       |
| 整理与定时任务 | recap/做梦记录、定时点、延后原因、消耗、变更集、失败重试、回滚                      |
| 设置           | 工作区默认预算、并发、上下文、知识共享、通知、保留和安全区域                        |

发布模板前验证技能引用、schema、工具与模型最低能力；历史实例仍显示旧修订。模板 `disabled` 与 revision 不可变分开表达，目录状态控制派单，不原地改旧内容。

账号页仅取得共享凭据的脱敏元数据与产品授权绑定；区分“GraphAgent 停用绑定”与“全局删除凭据”。不展示 token，不以 PolyQuota 当前用量页面作为唯一数据来源。

### 4.1 管理看板

管理看板是阶段 4.5 的跨页面汇总视图，至少包含：

- 运行中的 Goal、任务图规模、等待/失败/暂停数量与关键阻塞；
- 员工容量、排队、Drain、page-out 与实例健康；
- 预算消耗、预留、未知用量、账号窗口与后台整理费用；
- 拦截阻断、审批积压、未知效果与完整性冲突；
- 定时任务、recap/做梦作业、失败重试与变更集回滚入口；
- 外部连接（MCP、A2A、远程客户端）的健康与最近错误。

看板只读聚合投影，管理动作仍通过各领域应用服务命令执行。

### 4.2 定时任务

后台定时工作保存触发类型、时间/时区、目标 namespace、启用策略、模型预算、权限快照与通知条件。只在结果、失败、冲突或需要用户操作时通知。空闲判定由运行时执行。宿主退出后的唤醒策略留待定时任务实施时单独验证。

定时任务至少覆盖：recap、做梦/记忆整理、记忆索引维护、后台下载或抓取结果核对、管理看板摘要。同 namespace 的手动、空闲和定时整理触发合并处理，共享后台预算。

## 5. 应用服务契约

GraphAgent 的应用服务按领域提供命令与查询。Web 与 Electron 页面通过同一 fetch/SSE 客户端访问 GraphAgent 的 Hono 应用，由应用服务调用 Actor、文件系统和数据库。产品与共用 API 的路径及契约归属遵循[项目架构](../../architecture.md)。

```mermaid
flowchart LR
    UI["Web / Electron 页面"] -->|"fetch + SSE"| APP["GraphAgent Hono 应用"]
    APP --> SVC["应用服务分组<br/>Goal/Task · 应用管理 · Conversation · Workforce · Policy/Tool<br/>Model/Budget · Memory/Skill · Maintenance · Integration"]
    SVC --> ACT["Actor 与任务图"]
    SVC --> FS["文件系统与工作区"]
    SVC --> DB["profile 业务库 graph-agent.sqlite3"]
    SVC --> CRED["凭据后端（私有存储 / broker）"]
    SVC --> EXT["外部 Coding Agent / 远端 Worker<br/>（RemoteAgentPort）"]
    MCP["MCP 工具宿主"] --> SVC
    A2A["A2A 客户端与远端 Agent"] --> SVC
```

| 服务边界     | 候选能力                                                                                                               |
| ------------ | ---------------------------------------------------------------------------------------------------------------------- |
| Goal/Task    | createGoal、getGoalSnapshot、listGoals、getTaskDetail、proposeGraphChange、reviseTask、retryTask                       |
| 应用管理     | 仅用户的 pause/resume/cancel、suspendForChat、closeTemporaryChat、handoff、addAssignment、getCommandStatus             |
| Conversation | createConversation/Thread、setMembers、sendMessage、readHistory、getInbox、setSessionRoute                            |
| Workforce    | listTemplates/instances、publishTemplateRevision、setPoolPolicy、drain/release                                         |
| Policy/Tool  | listBindings、setBinding、getInterceptionDecision、listTools、setToolGrant、resolveApproval                            |
| Model/Budget | getModelCandidates、setModelPolicy、getBudgetSnapshot、reviseBudget、listAccountBindings                               |
| Memory/Skill | listFolders、searchMemory、getEntry、reviseEntry、archiveEntry、list/revise/activateSkill                              |
| Maintenance  | requestRecap/Dream、listJobs、setSchedule、cancelJob、getChangeSet、revertChangeSet                                    |
| Integration  | listConnections、importAgentCard、publishDeployment、startRemoteSession、cancelRemoteTask、getRemoteArtifact           |

应用管理中的挂起、恢复和主动停止不导出到模型工具目录/消息适配器，服务不能仅凭 UI 或消息自报 `sender=user` 授权。

所有命令携带 `commandId`、目标 ID、`expectedRevision` 和实际操作者上下文；操作者由可信连接/宿主确定，不信 UI 自报权限。命令登记幂等键，重复提交返回相同结果。审批应答绑定原请求与内容 digest。

命令错误有稳定 code、可公开 message、目标对象、可重试性与修复入口。图冲突返回新 revision，权限不足返回所需范围，预算不足返回缺少的计量维度；原始秘密和 provider 请求头不进入公开错误。

## 6. 快照、事件与断线

领域事实以查询快照为权威。GoalSnapshot 至少包含 `schemaVersion`、`goalId`、`revision`、`eventCursor`、任务/连线摘要、当前 Assignment、预算、阻塞和待处理操作；节点大正文按需查询，不能每次刷新整份所有聊天。

订阅与初始读取采用可封闭竞态的协议：先建立通知缓冲，再读取带 cursor 的快照，再消费其后的事件；或由服务原子提供“快照 + 后续订阅”。重复事件按 cursor/eventId 去重，缺口或过期 cursor 返回 `resyncRequired`。界面只显示完整提交版本，不展示半次图修改。

两条通道必须区分：

- **状态失效通知**：提示 Goal/Task revision 已变，客户端重新读权威快照，可合并。
- **正文流/进度投影**：按 `streamId`、`chunkSeq` 与 cursor 获取增量，可降频但不能重复拼接；正文结算后以完整消息版本对账。

审批、终态、产物发布和预算结算不能被普通 progress 合并吞掉。后台详情可降低频率，切回时从已知 cursor 对账；多个面板共享同一节点数据订阅，引用归零后释放。断线显示 `stale/reconnecting`，禁止以旧权限/预算假设继续提交高风险动作。

UI 关闭只释放订阅，不取消 Goal。用户明确停止才发送取消命令；宿主关闭与后台工作能力由运行生命周期规则处理。

## 7. A2A 投影与导入

### 7.1 AgentDeployment 与 AgentCard

`AgentDeployment` 将模板或职位池投影为对外可访问的服务端点：

```typescript
interface AgentDeployment {
  deploymentId: string;
  templateRevisionId: string;
  supportedInterfaces: AgentInterface[];
  capabilities: AgentCapabilities;
  securitySchemes?: Record<string, SecurityScheme>;
  securityRequirements?: SecurityRequirement[];
  poolRef: string;
  enabled: boolean;
}

interface AgentInterface {
  url: string;
  protocolBinding: "JSONRPC" | "GRPC" | "HTTP+JSON" | string;
  protocolVersion: string;
  tenant?: string;
}
```

生成 AgentCard 是确定性投影：

```text
AgentTemplateRevision.a2aProfile
+ AgentDeployment.supportedInterfaces
+ AgentDeployment.capabilities
+ AgentDeployment.securitySchemes/securityRequirements
= unsigned AgentCard
→ canonicalize
→ optional JWS signatures
→ published AgentCard
```

| AgentCard 字段          | 来源                                              |
| ----------------------- | ------------------------------------------------- |
| `name` / `description`  | `a2aProfile`                                      |
| `version`               | `templateVersion`                                 |
| `supportedInterfaces`   | `AgentDeployment.supportedInterfaces`             |
| `capabilities`          | 部署能力及 GraphAgent 扩展声明                    |
| `securitySchemes`       | `AgentDeployment.securitySchemes`                 |
| `defaultInputModes`     | `a2aProfile.defaultInputModes`                    |
| `defaultOutputModes`    | `a2aProfile.defaultOutputModes`                   |
| `skills`                | `a2aProfile.skills`                               |
| `signatures`            | 发布阶段生成，不能从旧卡复制                      |
| `iconUrl`               | `a2aProfile.iconUrl`                              |

GraphAgent 扩展只增加机器可读的技能契约、实例亲和等可选信息；未协商扩展的标准 A2A Client 仍必须能使用 AgentCard 和 Task API。

### 7.2 外部请求与状态映射

默认外部 A2A Client 只寻址职位池，不寻址某位员工：

1. Client 根据 AgentCard 选择 Agent 服务；
2. Client 发送 Message，服务创建或关联 A2A Task；
3. GraphAgent 生成内部 StaffingRequest；
4. 调度器复用或创建 AgentInstance；
5. 实例执行任务，结果以 A2A Artifact 返回。

`contextId` 仅用于维护交互连续性（部署层可在内部维持 `contextId → instanceId` 软亲和映射），与员工实例 ID 分离。需要指定员工时使用可选扩展，实例 ID 放在授权调用方可读的 Message `metadata` 中。

| 内部概念     | A2A 表示                               |
| ------------ | -------------------------------------- |
| 外部委托     | Client `Message`                       |
| 可执行工作项 | `Task`                                 |
| 工作对话     | `Task.history` 中选择性持久化的 Message |
| 正式交付物   | `Artifact`                             |
| 关联会话     | `contextId`                            |
| 关联其他任务 | `Message.referenceTaskIds`             |
| 自定义图信息 | 扩展 URI + `metadata`                  |

| 内部状态                                              | A2A TaskState              |
| ----------------------------------------------------- | -------------------------- |
| `CREATED/OFFERED/QUEUED/WAITING_DEPENDENCY`           | `TASK_STATE_SUBMITTED`     |
| `ACCEPTED/WORKING/REVIEWING/HANDING_OFF`              | `TASK_STATE_WORKING`       |
| `BLOCKED_INPUT`                                       | `TASK_STATE_INPUT_REQUIRED` |
| `BLOCKED_AUTH`                                        | `TASK_STATE_AUTH_REQUIRED` |
| `COMPLETED`                                           | `TASK_STATE_COMPLETED`     |
| `FAILED`                                              | `TASK_STATE_FAILED`        |
| `CANCELED`                                            | `TASK_STATE_CANCELED`      |
| `REJECTED`                                            | `TASK_STATE_REJECTED`      |

排队、依赖等待、暂停和未知效果保留在 GraphAgent 内部，不伪装成 A2A 新枚举。A2A Message 的 `ROLE_USER`/`ROLE_AGENT` 表示客户端/服务端方向，不是员工职位；内部实例身份通过本地事件或协商扩展记录。正式结果必须形成 Artifact，不能只用 Message 交付。

### 7.3 导入外部 Agent

```text
AgentCard → RemoteAgentTemplate → 一个或多个 RemoteAgentInstance/connection lease
```

导入规则：

- 原样保留 AgentCard、协议版本、签名和获取时间；
- `skills` 只视为对方声明的能力，不自动视为已验证能力；
- 本地可以添加信任评分、健康状态和观察到的质量，但不得改写原卡；
- 没有 GraphAgent SkillContract 扩展时，根据 AgentSkill 生成宽松契约并标记 `unverified`；
- 远端 Agent 生命周期可能不可见，本地 `RemoteAgentInstance` 只表示连接、会话或租约；
- 认证材料由本地凭据系统管理，AgentCard 只保存安全方案描述；
- 远端任务 ID、轮询/订阅 cursor、Artifact 和取消结果映射本地 TaskAttempt；远端受理取消请求后状态进入取消中，以远端终态回报或核对结果为准；
- 未知远端消耗显示 estimated/unknown；需要硬金额上界的 Goal 不接收无费用上界的外包。

## 8. 外部客户端与远端执行

### 8.1 MCP

MCP 工具通过[04 工具执行](./04_tool-execution.md)的授权、拦截和效果账本执行，不直接向 UI 暴露任意远端函数。外部凭据由共享/可信服务持有。远端自报的只读能力不能代替本地授权。

### 8.2 远程 Agent 与 Coding Agent 适配

Codex、Claude Code 等外部客户端有两种接入方向：

1. **GraphAgent 作为服务端**：外部客户端通过受控 API 提交目标或任务，获得状态流、干预入口和产物；它不能直接写 Ledger，也不能绕过用户管理命令。
2. **GraphAgent 作为客户端**：把外部 coding agent 作为受限 Worker 调用，用于代码修改、仓库操作或独立验证。

两种方向共用窄适配契约：

```typescript
interface RemoteAgentSession {
  sessionId: string;
  remoteTaskId: string;
  capabilityRevision: string;
  cursor?: string;
  status: "starting" | "working" | "waiting-input" | "completed" | "failed" | "canceled" | "unknown";
}

interface RemoteAgentPort {
  start(input: RemoteTaskInput): Promise<RemoteAgentSession>;
  send(sessionId: string, input: string): Promise<void>;
  stream(sessionId: string, cursor?: string): AsyncIterable<RemoteEvent>;
  cancel(sessionId: string, reason: string): Promise<void>;
  readArtifact(sessionId: string, artifactRef: string): Promise<ArtifactRevision>;
}
```

约束：

- 适配器保留远端会话 ID、协议版本、事件 cursor、模型/工具声明与认证方式；本地 TaskAttempt 与远端会话分离，重连不重复提交。
- 外部 Agent 只获得明确授予的工作区路径、工具和预算；不能继承 GraphAgent 的内部凭据、记忆库或拦截配置。
- 外部 Agent 的声明能力默认 `unverified`；代码修改、命令执行和网络访问仍需本地 Gate，产物在纳入验收前重新读取。
- 远端受理取消请求后状态进入取消中，以远端终态回报或核对结果为准；未知效果按[03 外部操作分类](./03_agent-loop-dispatch-and-execution.md)核对。
- 远端事件按 eventId/cursor 去重，不能把远端 progress 当作本地任务终态。
- 适配器优先使用厂商公开 CLI/SDK 或 MCP，不在 GraphAgent 内复制其运行时；具体版本、授权和沙箱行为在实施阶段固定 fixture 验证。

A2A 完整互操作与本机闭环分离。外部客户端和远端 Worker 不改变内部多来源派单、单一交付责任人和预算归因规则。

### 8.3 自主多设备 Worker 与第三方连接边界

GraphAgent 自主 Worker 的注册、设备授权、连接状态、执行租约、产物传输和工作台投影由[跨设备任务派发设计](./cross-device-dispatch-design.md)统一定义。它是阶段 3.3 的基础设施扩展，独立于阶段 4.3 的 A2A 与阶段 4.4 的厂商客户端适配；厂商客户端会话按外部适配接口接入，不复用完整自主 Worker 协议。

设备页位于“工具与连接”，展示在线、任务授权、能力、容量和执行位置；节点显示实际设备、阻塞原因及产物所属位置。选择设备只改变 UI 焦点，已有任务保持固定放置。未取得目标交付回执的远端路径不显示为本机已交付文件。

[dots 连接实测报告](../../common/exploration/dots.md)区分了 dots 单台个人电脑连接、Codex Remote 多主机访问和 Work Sync。若未来对接第三方，必须遵守相应授权与产品限制；没有公开适配接口时不复制其私有协议或绕过人工授权。

## 9. 验收与选型

- 提交目标后直接看到执行图，可进入任一员工执行节点并发送受控干预。
- 同员工多个任务详情隔离，Task 与 Assignment 版本、等待原因明确。
- 群聊 `@`/全体消息逐收件人可追踪；直接干预 subagent 与挂起临时聊天不会丢掉原资源或自动恢复工作。
- 两面板与后台切换不重复流正文，断线重连不丢审批与终态。
- 记忆树/搜索/历史、做梦变更与冲突可查看；辅助模型与预算可以配置。
- 未具备 inference 的账号不显示为可执行模型；凭据始终脱敏。
- A2A 导入保留原卡与声明能力，发布卡不复制旧签名；取消与未知远端结果可解释。
- 外部 coding agent 会话可重连、可取消，产物纳入本地验收前重新核对。
- 管理看板展示的聚合数据与各领域快照一致，不引入第二套状态。

UI/图布局候选库需用稳定更新、千级折叠图、无障碍、资源加载和详情订阅实验评估。性能规模是选型实验目标，正式验收阈值在工程启动时根据真实原型测量确定。
