# GraphAgent Swarm 集群派发优化设计

| 项目 | 内容 |
| --- | --- |
| 状态 | 目标设计（纳入[产品路线图](../roadmap.md)阶段 2.2 / 3.3 / 4.1 渐进交付） |
| 模式定位 | `Work` 模式的按需可叠加子模式（`submodes` 包含 `"swarm"`，可与 `goal`、`plan` 或 `spec` 叠加；`plan` 与 `spec` 互斥），前置依赖与组合阻碍警告见[07 §3.3](./07_modes-and-environment.md#33-work-工作模式与可叠加附加子模式) |
| 依据 | [Swarm 集群派发参考核对](../reference-code-map.md#swarm-集群派发参考核对) |
| 主契约 | [01 模板与实例](./01_agent-template-and-instance.md)、[02 消息聊天](./02_conversation-and-messaging.md)、[03 执行层](./03_agent-loop-dispatch-and-execution.md)、[04 工具调用](./04_tool-execution.md)、[06 工作台与外部对接](./06_workspace-and-integrations.md)、[07 模式与环境](./07_modes-and-environment.md)、[08 提示词系统](./08_prompt-system.md) |

## 1. 目标、按需开启与领域兼容

GraphAgent 的自由执行图已具备任意拓扑、单交付责任人、DAG 依赖、邮箱串行、群聊消息与预算预留底座。大规模多智能体并行协作（Swarm / Agent Teams）在复杂工程任务中存在显著派发瓶颈：逐个派单步数长且缺少分片原语、并行写作者在共享目录互相覆盖、父级轮询等待浪费 Token、长耗时子任务静默卡死缺乏客观进展判定、非消息类的任务卡片与全局契约公告容易淹没在高频对话流中。

`Swarm` 在产品形态上作为 **`Work` 模式的按需可叠加子模式（`submodes` 包含 `"swarm"`）**，仅在用户需要多角色大规模并行协作时显式开启。`Swarm` 可单独使用（`Work + Swarm`），也可与 `Goal` 叠加（`Work + Goal + Swarm`，在多轮长期目标迭代中按轮次扇出集群并行推进），或与 `Plan` / `Spec` 之一叠加（`plan` 与 `spec` 互斥）。当 `Swarm` 叠加 `Plan` / `Spec` 或 `confirm`（需要确认）安全策略时，权限取交集（前置门禁阶段仅开放只读调研/评审 Worker，放行后释放写作者与 Worktree 能力），且选择时必须向用户弹出非阻断阻碍警告（见[07 §3.3.5](./07_modes-and-environment.md#5-子模式叠加规则互斥门禁与阻碍警告)）。常规 `Work`（`submodes: []`）默认关闭集群协议，保留轻量单点委托路径。

本设计完全复用既有领域对象，不建立平行任务系统或第二套消息通道：

- **任务与执行复用**：集群批次、分片与工作流分组全部映射到既有 `Goal`、`Task`、`TaskRevision`、`TaskAttempt`、`Assignment`、`AgentInstance` 与 `ArtifactRevision`，事实统一写入单写入者 Durable Ledger。
- **沟通直接复用临时群聊**：集群成员沟通不另建独立消息板数据结构，直接采用[02 消息聊天](./02_conversation-and-messaging.md)的**临时工作群聊**（`ephemeral: true`），天然复用 `@mention` 唤醒、无正文 `notice` 与零成本休眠，并支持按子任务/工作流自动派生临时子群。
- **非消息状态收敛至 Kanban**：与聊天消息无关的任务卡片状态（含 CAS 自主认领与写入范围预警）以及低频持久的集群公告统一放入 **Kanban 视图**。
- **复用通用原地模型热切**：单节点或集群批次在配额耗尽、限流或人工调优时，直接调用[03 §6.6 通用原地模型热切](./03_agent-loop-dispatch-and-execution.md#66-原地模型热切in-place-model-hot-swap)（该能力适用于所有普通与集群场景）。
- **不变量保持**：单交付责任人、DAG 依赖闭环校验、权限交集、单 Agent 单 `boundTargetId` 约束（[07 §4.3](./07_modes-and-environment.md#43-单项目多目录上下文治理与单-agent-单-target-约束)）、Goal 预算树原子预留及“挂起/恢复/停止仅由用户经应用管理入口发起”全部保持不变。

```mermaid
flowchart TD
    PRE["Work + Swarm 前置依赖门禁<br/>Work 模式 · 委托与多实例配额 · 临时群聊 · 预算与泳道"] --> COORD["协调者 / 获准派发者"]
    COORD -->|"batch / sharded fan-out"| LANE["组级并发泳道<br/>SwarmGroupLane"]
    LANE -->|"fresh / fork + worktree"| W1["Worker-1<br/>(写作者 · 独立 Worktree)"]
    LANE -->|"fresh + inherit"| W2["Worker-2<br/>(架构师 / 调研员 · 只读)"]
    LANE -->|"fresh + worktree"| W3["Worker-3<br/>(写作者 · 独立 Worktree)"]
    W1 <-->|"公开 Brief / @mention 对齐 / 子群拆分"| CHAT["临时工作群聊（主群 + 子群）<br/>复用 02 群聊与 @mention 机制"]
    W2 <-->|"直接 @worker-1 @worker-3 对齐契约"| CHAT
    W3 <-->|"进展与求助"| CHAT
    W1 -.->|"CAS 认领 / 更新卡片 / 读公告"| KANBAN["Kanban 视图<br/>任务卡片 + 置顶公告栏"]
    W2 -.->|"发布契约公告"| KANBAN
    W3 -.->|"CAS 认领 / 提交产物"| KANBAN
    MON["停滞检测器 / 可选 @monitor"] -.->|"观察真实活动快照 & 群内点名解阻"| CHAT
    W1 -->|"Artifact + StructuredOutput"| COL["无轮询汇聚器<br/>dispatch_wait / Collector"]
    W2 --> COL
    W3 --> COL
    COL -->|"事件驱动唤醒（零轮询）"| COORD
    KANBAN --> UI["集群工作台多视图<br/>Overview · Kanban · Chats · Members · Graph 回放"]
    CHAT --> UI
```

---

## 2. 子模式前置依赖、批量分片与并发泳道

### 2.1 开启门禁与前置依赖

`Work + Swarm` 默认关闭。创建或切换至包含 `"swarm"` 的 `Work` 任务前，应用服务运行前置依赖与组合校验（完整门禁与阻碍警告定义见[07 §3.3](./07_modes-and-environment.md#33-work-工作模式与可叠加附加子模式)）：

| 依赖类别 | 依赖项 | 必要性 | 缺失时行为 |
| --- | --- | --- | --- |
| 模式与工作区 | 处于 `Work` 模式且绑定有效 `Project`（含默认项目） | 必需 | 拒绝开启（`Chat` 模式禁止 Subagent） |
| 委托与容量 | `DelegationPolicy.mayDelegate === true`、`maxInstances > 1` 且存在活跃职位模板 | 必需 | 拒绝开启并返回缺失配置修复入口 |
| 群聊设施 | [02](./02_conversation-and-messaging.md) 临时群聊创建、成员管理与 `@mention` 路由服务就绪 | 必需 | 拒绝开启并报告会话服务不可用 |
| 预算与限流 | 已设定 Goal 总预算上限与 `SwarmGroupLane` 默认并发上限 | 必需 | 提示先确认预算/并发护栏后再开启 |
| Git 仓库能力 | 绑定目录具备有效 Git 仓库以创建 `worktree` / `clone` | 可选 | 不阻塞开启；非 Git 目录仅允许 `inherit` + `writeScopes` 门禁 |
| 辅助模型路由 | 批量或轻量用途模型可用（用于可选只读 `@monitor` 角色） | 可选 | 不阻塞开启；自动降级为仅运行宿主确定性停滞检测器 |

开启通过后，运行时按需激活该 Goal 的三项资源：注入集群派发与看板工具（`dispatch_group`、`dispatch_wait`、`submit_structured_result`、`kanban_task_*`、`kanban_announcement_*`）、挂载 `modes/work-swarm.md` 增量提示词（[08 §3.1](./08_prompt-system.md#31-模式提示词定位预算与编写要点)）、创建 Goal 临时主工作群（`mentions-only` 模式）。

### 2.2 批量与分片派发原语（Batch / Sharded Fan-out）

单次派单协议（[03 §2.3](./03_agent-loop-dispatch-and-execution.md#23-派单协议)）适合单点委托；面对多模块并行改造或独立多视角评审，集群子模式提供 `dispatch_group`，在单个 `expectedGraphRevision` 原子事务内完成批量建图、拉入临时群聊与派单：

| 模式 | 输入形态 | 命名与任务映射 | 适用场景 |
| --- | --- | --- | --- |
| **单实例具名派发** | `roleName` + `brief` | 单个 Task + 单个实例（如 `architect`、`runtime-designer`） | 明确专职角色、异质协作 |
| **均质多副本派发** | `baseName` + `count: N` + 共享 `brief` | 生成 `<baseName>-1` .. `<baseName>-N` 及各自独立的 `TaskAttempt` / `Assignment` | 独立多视角评审、候选竞争（`any-success`）、多假设并行排查 |
| **分片扇出派发** | `baseName` + `shards: ShardTarget[]` + 共享 `brief` | 生成 `<baseName>-1` .. `<baseName>-K`，每个 Worker 获得共享 `brief` + 专属 `shard` 载荷与独立 `writeScopes` | 按文件/目录/模块/用例切片并行改造或调研 |

规则与约束：

1. **原子建图与唯一 `groupId`**：整个批次分配稳定 `groupId`，在一次图提交事务内校验依赖闭环、最大深度、预算总额与组规模上限；任一分片校验失败则整批回滚，不残留半张图。
2. **集群别名规范**：同一 Goal 内成员别名采用可读短标识符（小写字母、数字、`-`、`_`，最长 24 字符，保留 `coordinator`、`all` 及 `coordinator-*`），在临时群聊 `@mention` 与看板卡片中作为人类与模型可读标签，运行时始终解析并绑定稳定 `instanceId`。
3. **自包含 Brief 契约**：`brief` 写明职责边界（`owns`）、禁改范围（`doNotModify`）、预期写入前缀（`writeScopes`）与完成判据（`doneWhen`）；派发提交后，对应任务卡片立即出现在 Kanban 视图，并自动在目标临时群聊中发布一条 `@member` 派单通知消息以唤醒成员并同步分工。

### 2.3 上下文启动模式：`fresh` 与 `fork`

派发新 Worker 或新 Assignment 时，通过 `contextMode` 显式选择上下文起点：

| 模式 | 上下文内容 | KV 缓存与成本特征 | 适用场景 |
| --- | --- | --- | --- |
| `fresh`（默认） | 仅加载目标模板稳定前缀 + 身份块 + 有效看板公告引用 + `brief` + 显式 `inputRefs` | 上下文干净无污染；同模板并行 Worker 共享完全一致的 `stable` 前缀（见[08 §8.4](./08_prompt-system.md#84-subagent-调用与派发指导)） | 绝大多数并行编写、独立调研、反亲和评审 |
| `fork` | 从指定来源成员（`sourceInstanceId` / `sourceExecutionContextId`，可为 `coordinator` 或其他同 Goal 成员）的**最近已结算安全边界**复制只读对话视图快照，再追加本任务 `brief` | 避免重复读取同一批长文件或重述长调研结论；同模型/同协议路由下可复用上游前缀缓存 | 协调者已完成大范围代码调研，需分叉出 2–3 个 Worker 基于同一理解并行推进不同方案 |

`fork` 硬约束：

- **只读边界截断**：仅从最近已结算的完整 step 边界切取历史，严禁复制未闭合的 `tool_use`、未核对的 `unknown-effect`、流式草稿或运行中进程句柄。
- **权限与敏感度过滤**：复制前按子 Assignment 有效权限交集（`父权限 ∩ 子模板权限 ∩ 安全策略`）过滤历史中的受控附件与受限记忆块；超出子权限的敏感片段替换为脱敏存根，禁止借 `fork` 提权或越界读私有记忆。
- **反亲和互斥**：标记了 `independenceAntiAffinity` 的独立验证或盲审任务禁止使用 `fork` 继承被评者的上下文。
- **原生状态隔离**：`fork` 仅复制规范化对话视图与产物引用，不复制上游供应商不可移植的原生 `response_id` 或加密思考签名。

### 2.4 组级并发泳道（Swarm Group Lane）

大规模分片派发通过按 `groupId`（受所属 `goalId` / `workspaceId` 总限额约束）分层的**组级并发泳道**平滑限流，避免打爆供应商速率限制或宿主机资源：

```mermaid
stateDiagram-v2
    [*] --> RESERVED: 原子预留槽位与组配额
    RESERVED --> QUEUED: 活跃数 >= lane.maxConcurrent
    RESERVED --> LAUNCHING: 泳道有空槽
    QUEUED --> LAUNCHING: 前序 run 释放槽位并触发 pump
    QUEUED --> REMOVED: 取消 / 关闭排水（不启动实例）
    LAUNCHING --> ACTIVE: 实例启动且 ActivityLease 生效
    LAUNCHING --> FAILED: 启动失败，持久化原因并释放槽位
    ACTIVE --> SETTLED: 完成 / 失败 / 中断 / 取消
    SETTLED --> [*]: 释放泳道槽位并唤醒下一个排队项
    FAILED --> [*]
    REMOVED --> [*]
```

泳道规则：

1. **三层容量护栏**（可按 Workspace / Goal 覆盖）：
   - `maxConcurrent`（默认 `6`，上限受宿主与账号并发约束）：单组同时处于 `ACTIVE` 的 Worker 数；
   - `maxChildrenPerGroup`（默认 `50`）：单次批量/分片派发允许创建的子任务数；
   - `maxTotalPerGroup`（默认 `200`）：同一集群在 Goal 生命周期内累计派生的任务总数（含返工与二级子派单）。
2. **预留与启动分离**：调度器先原子 `reserve`（登记 `runId`、扣除组计数与预算占位），再按泳道空槽 `pump` 启动；排队期间不占用模型执行槽与 Worktree 进程资源，Kanban 卡片明确显示 `waitingForCapacity`。
3. **取消与关闭排水（Drain）**：取消尚未启动的排队项直接转入 `REMOVED` 并释放预留与预算占位；已启动项按[03 §3.6](./03_agent-loop-dispatch-and-execution.md#36-暂停交接与取消)取消并回收泳道槽位。

---

## 3. 工作区隔离模式与写入范围治理

### 3.1 派发级工作区模式（Workspace Mode）

沿用[07 §4.2](./07_modes-and-environment.md#42-项目生命周期与环境模型)的目录级 Git Worktree 能力，在每次集群派发或分片请求中显式指定 `workspaceMode`，将“读重型”与“写重型” Worker 分层：

| 模式 | 底层机制 | 适用角色 | 并发写入规则 |
| --- | --- | --- | --- |
| `inherit`（默认） | 直接共享父/项目当前绑定目录的工作树 | 只读调研员、架构师、审查员、停滞监控者，或确定串行/不重叠写入的小任务 | 多个 `inherit` 写作者同时修改重叠路径时触发预警并阻止并发启动 |
| `worktree` | 基于目标目录当前 `HEAD`（或指定基准分支）在托管目录创建独立 Git Worktree，共享同一 `.git` 对象库与分支历史 | 并行代码写作者、独立构建/测试验证者 | **1 写作者 = 1 独立 Worktree**，彼此编辑与临时构建互不污染 |
| `clone` | 创建与主仓库完全独立的浅/全量分支克隆及独立工作目录 | 需要修改 `.git` 配置、重装不同版本依赖或隔离大体积构建缓存的高风险任务 | 完全文件系统隔离，合并通过显式 Patch / 分支拉取完成 |

非 Git 目录仅允许 `inherit`；请求 `worktree` 或 `clone` 时返回 `UNSUPPORTED_CAPABILITY` 并说明目录非 Git 仓库。

### 3.2 声明式写入范围（`writeScopes`）与冲突预警

每个可能写入文件的 `TaskRevision`（或分片项）声明 `writeScopes: string[]`——相对于授权目录根的预期写入路径/目录前缀（规范化 POSIX 相对路径，禁止绝对路径和 `..`；只读任务为 `[]`）。

调度器与 Kanban 任务池在创建、编辑、认领任务时自动执行前缀冲突检测（`prefixA` 包含 `prefixB` 或相等即视为重叠），生成结构化 `writeScopeWarnings` 并在 Kanban 卡片高亮展示：

- **`inherit` 模式**：
  - 两个同目录且均为 `pending` / `in_progress` 的任务若 `writeScopes` 重叠，默认策略为 `warn-and-block-concurrent-start`（允许建图，但在前置任务完成或显式改为 `worktree` / 声明依赖边前，调度器不并发启动重叠项）；
  - 任务运行时若文件写工具尝试写入超出其声明 `writeScopes` 的路径，在严格模式（`writeScopeEnforcement: "strict"`）下由 Policy Gate 拦截并返回 `WRITE_SCOPE_VIOLATION`，在建议模式（`"advisory"`，默认）下放行并向任务卡片与所属群聊记录范围漂移告警。
- **`worktree` / `clone` 模式**：
  - 允许并行执行，同时保留 `writeScopeWarnings` 提示协调者“合并阶段存在冲突面”，引导合理切片或在下游安排专用合流任务。

### 3.3 落盘合并与释放门禁（Land-before-Release）

处于 `worktree` 或 `clone` 模式的 Worker 实例强制执行 **Land-before-Release** 生命周期门禁：

1. 写作者完成开发并提交候选 `ArtifactRevision`（附 `gitDiffRef`、分支名、`baseCommit`、`headCommit` 与验证收据）后，Worktree 进入 `PENDING_LAND` 状态，不随临时实例任务结束而立即删除。
2. 协调者、合流任务或用户完成 Diff 审查与合并（合入主工作树/目标分支、导出 Patch 产物或显式标记 `discarded`）后，应用服务才标记该 Worktree 为 `LANDED` / `DISCARDED` 并允许回收目录与临时分支。
3. 异常终止或用户主动停止集群时，若 Worktree 存在未提交改动或未合入提交，默认保留为只读现场快照并在工作台给出“查看 Diff / 恢复 / 清理”入口，严禁静默丢弃代码。

---

## 4. 临时群聊沟通与 Kanban 视图（任务卡片 + 公告栏）

Swarm 将**动态对话沟通**与**结构化非消息状态**清晰解耦：沟通全面复用既有群聊引擎，任务卡片与置顶公告独立沉淀到 Kanban 视图。

### 4.1 基于临时群聊的成员沟通与子群拆分

`Work + Swarm` 直接复用[02 消息聊天](./02_conversation-and-messaging.md)的群聊模型与工具（`conversation_send` / `conversation_read`），不新增第二套消息存储或 Board 帖子协议：

1. **Goal 临时主工作群（Root Ephemeral Group）**：
   - 开启 `Work + Swarm` 时，运行时自动为该 Goal 创建一条临时工作群聊（`ConversationRecord`：`kind: "group"`、`purpose: "work"`、`ephemeral: true`、`goalId` 绑定当前 Goal、`idleActivation.mode = "mentions-only"`），将协调者与派发加入的集群成员登记为群成员。
   - 公开派单 Brief、同行直接契约对齐（如 `@architect` 在群中直接 `@runtime-designer @mcp-designer` 同步接口约定，无需绕行协调者）、阻塞求助与停滞提醒全部通过既有群聊消息流转。
2. **零成本休眠与按需唤醒（沿用 02 机制）**：
   - 临时工作群默认采用 `mentions-only`（关闭普通人类群的空闲自动接话）；
   - 未被 `@mention` 的群消息仅向其他成员投递无正文 `notice`，休眠中的 `IDLE`/`WAITING` 成员零 Token 消耗，不发生“一消息唤醒全集群”的风暴；
   - 被未屏蔽 `@mention` 的成员收到 `interrupt` 正文并由 `AgentMailbox` 按需唤醒恢复其 `ExecutionContext`；已释放（`RELEASED`）的临时实例不可唤醒。
3. **自动支持拆分子任务群（临时子群 / Sub-group）**：
   - 当某个 Workstream、复杂子任务或二级委托树需要独立讨论空间时，协调者、子任务负责人或用户可直接调用既有建群服务创建关联的**临时子群**（绑定同一 `goalId`、`workstreamId` 与 `parentConversationId`，仅拉入该子分支参与成员与观察者）。
   - 子群复用完全一致的 `@mention` / `notice` / 作业屏蔽规则，天然隔离不同模块的讨论噪音，并支持多层子任务按需分群。
4. **生命周期与只读归档**：
   - 当关联的子任务完成或 Goal 进入终态（`COMPLETED / FAILED / CANCELED`）后，对应的临时群聊自动转为只读归档态（`archivedAt` 置位），不再接受新消息，保留完整消息档案供回溯与时间轴回放，不污染用户常规长期群聊列表。
   - 群聊内的 `@mention` 与讨论仍遵循[02](./02_conversation-and-messaging.md)不变量：属于 `communicates-with`，不自动修改任务图 `depends-on` 边或跳过任务验收服务。

### 4.2 Kanban 视图：任务卡片与置顶公告栏

与即时消息流无关的结构化状态——**任务卡片**与**集群公告**——独立沉淀在 Goal 的 **Kanban 视图**中，避免关键状态被高频群聊消息淹没：

#### 1. 任务卡片（Task Cards）与共享任务池 CAS 认领

Kanban 主体按任务生命周期列投影既有 `Task / TaskRevision / TaskAttempt / Assignment`：

| Kanban 列 | 映射内部状态 | 卡片核心信息 |
| --- | --- | --- |
| **Blocked / Pending** | `CREATED` / `WAITING`（依赖或泳道容量未就绪） | 标题、Workstream 标签、前置 `blockedBy` 列表、容量排队提示 |
| **Ready（可认领）** | `READY` 且无负责人（共享任务池） | 标题、所需技能、预期 `writeScopes`、`revision`、可认领操作 |
| **In Progress** | `WORKING` / `BLOCKED` / `PAUSED` | 负责人别名、实时脱敏动作、Worktree 分支、`writeScopeWarnings`、阻塞/停滞角标 |
| **Review / Pending Land** | `REVIEWING` 或 Worktree `PENDING_LAND` | 候选 `ArtifactRevision` 链接、Diff 审查入口、验收状态 |
| **Done / Failed** | `COMPLETED` / `FAILED` / `CANCELED` | 验收结论、结构化产出摘要、消耗统计与失败原因 |

共享任务池自主认领规则：

- 协调者可在 Kanban 创建无初始负责人的待办任务（`ownerInstanceId = undefined`），声明 `blockedBy`、`requiredSkillIds` 与 `writeScopes`；上游验收通过后下游自动进入 **Ready** 列。
- 符合模板、技能与权限交集的空闲 Worker 通过 `kanban_task_list` / `kanban_task_update` 携带 `expectedRevision` 执行 CAS 操作：
  - `claim`：原子将 `Ready` 任务锁定给自己并生成 `Assignment`；并发争抢仅首位成功，其余收到 `REVISION_CONFLICT` 后重读认领其他卡片；
  - `release`：释放无法继续的卡片回 `Ready`（须附原因）；
  - `reassign`：仅协调者（或获准上级）可将卡片重指派给自身或池内其他存活成员；
  - `complete`：提交候选产物进入 **Review / Pending Land**，终态仍由验收服务提交。
- **状态变更与唤醒解耦**：看板任务新增或变为 `Ready` **不隐式唤醒**空闲模型；空闲 Worker 在完成当前任务后可主动查询 Kanban 认领，或由协调者在对应临时群聊显式 `@mention` 唤醒。

#### 2. 集群公告栏（Kanban Announcements）

公告栏位于 Kanban 视图顶部（支持按全 Goal 或指定 `workstreamId` 过滤），用于存放**低频、持久、对全员或分组持续有效的结构化背景与契约**：

- 典型内容：Goal 总验收标准、架构师已定稿的跨模块接口/命名契约摘要、全局禁改目录声明、公共环境与测试命令基线。
- 每条公告具备稳定 `announcementId`、`revision`、`scope`（`goal` 或 `workstreamId`）、`category`（`goal-brief | contract | constraint | baseline`）、`authorInstanceId`（或用户）与生命周期状态（`active | superseded | archived`）。
- 新加入或 `fresh` 启动的 Worker 在初始化上下文时自动获取所属范围 `active` 公告的紧凑引用列表，可按需读取全文，无需翻爬上百条历史群聊记录。
- 公告只承载背景事实与已确认契约，权威仍低于宿主策略与当前 `TaskRevision`（遵循[03 §5.1](./03_agent-loop-dispatch-and-execution.md#51-来源与权威)）。

---

## 5. 无轮询汇聚与结构化回收（Collector Fan-In）

协调者派发一批并行 Worker 后，严禁在 Loop 中循环调用状态查询或群聊读取工具空转轮询。集群提供**声明式无轮询汇聚原语**与**结构化交付契约**：

### 5.1 无轮询等待：`dispatch_wait`

```typescript
interface DispatchWaitInput {
  /** 要汇聚的 taskId / assignmentId 列表（至少 1 项，上限 1000） */
  targetIds: string[];
  /** all: 全部终态；any: 首个验收成功即返回；settled: 全部达到终态（含失败/取消） */
  waitMode: "all" | "any" | "settled";
  /** 可选有界超时（秒），受 profile 上限约束；省略时等待直至满足 waitMode 或控制中断 */
  timeoutSeconds?: number;
}
```

运行语义：

1. **让出执行槽（Zero-Polling Yield）**：协调者调用 `dispatch_wait` 后，若尚未满足 `waitMode`，运行时登记结构化 `waitRef`（[03 §4.2](./03_agent-loop-dispatch-and-execution.md#42-输入边界与等待)）并**立即释放协调者的模型执行槽**，零模型调用等待。
2. **事件驱动唤醒**：当 `targetIds` 满足 `waitMode`、发生需父级拍板的阻塞（子级审批升级、停滞告警）、达到 `timeoutSeconds` 或收到用户 `interrupt` 控制消息时，运行时一次性组装汇聚结果并以单个工具结果唤醒协调者。
3. **所有权校验**：仅发起方、所属 Goal 协调者或获准消费者可等待对应 `targetIds`；越权或不存在的 ID 在结果 `errors` 中明确标为 `not_owner` / `not_found`。
4. **`any` 模式边界**：首个候选通过验收后立即唤醒调用方；其余在途候选禁止新增派单并按[03 §2.2](./03_agent-loop-dispatch-and-execution.md#22-图关系)规则收尾，未启动的排队项可直接移除释放预留。

### 5.2 结构化输出回收（Structured Collector Output）

派发方可在 `DispatchGroupRequest` 中附带可选 `outputSchema`（JSON Schema）：

- 绑定 `outputSchema` 后，子 Worker 工具目录自动注入 `submit_structured_result(payload)`，提交前由宿主按 Schema 严格校验；失败立即返回字段级错误供修正（受步数上限保护）。
- Worker 结束时，汇聚器为每个子任务产出紧凑摘要对象，不将子 Worker 全量聊天记录灌回协调者上下文：
  - `targetId`、`memberName`、`status`（`done | failed | interrupted | canceled | timeout`）；
  - `structured` 与 `schemaError`（声明了 `outputSchema` 但未提交或校验失败时，**即便子 Worker 正常输出文本也判为 `failed` 并填充 `schemaError`**）；
  - `artifactRefs` 与截断保护后的 `summaryText`（默认上限 4,096 字符，全文经 `result_read` 按需读取）；
  - `runtimeMs` 与 `usage`（`inputTokens / outputTokens`）。
- 汇聚返回的所有文本与结构化载荷统一包裹在[08 §8.4](./08_prompt-system.md#84-subagent-调用与派发指导)的回报隔离框内，标注为“子 Agent 自报、待核验”。

---

## 6. 停滞检测、监控角色与集群批量模型热切

### 6.1 确定性活动追踪与停滞检测（Activity-Based Stall Detector）

运行时为每个活跃 `Assignment` 维护事件驱动的 `SubagentActivitySnapshot`，以**客观进展判定 + 指数退避提醒**取代一刀切硬超时强杀：

1. **真实进展事件（重置 `lastProgressAt`）**：
   - 新模型请求（`ModelRequest`）或完整模型响应（`ModelComplete`）；
   - 工具真正开始执行（`ToolCallStarted`，不含排队时间）或结算结束（`ToolCallResult` / `ToolCallError`）；
   - 审批解决（`PermissionResolved` / `PermissionDenied`）及产物/看板状态提交。
2. **不计为进展的伪心跳**：终端周期输出/tick（卡死进程仍可能持续打日志）、单次模型流的增量 token 分片（模型流由 provider 流式 idle timeout 独立守护）。
3. **免责等待区间**：等待父 Agent 或用户审批（`waitingForPermission === true`）、等待上游 DAG 依赖、`dispatch_wait` 挂起等待子任务、等待配额窗口重置或已被用户暂停（`PAUSED`）；离开免责区间时重新起算 `lastProgressAt`。
4. **Epoch 隔离**：活动快照绑定当前 `executionEpoch`；旧 `executionEpoch` 的迟到事件不得改写新执行快照。
5. **指数退避报告（发现并报告，不盲杀）**：
   - 首次无进展告警在 `firstStallAfterMs`（初始默认 `5 分钟`）触发；后续若仍无进展，告警间隔按 2 倍退避至上限 `maxStallIntervalMs`（默认 `60 分钟`）；出现真实进展后告警计数清零；
   - 告警附带当前在途工具摘要（最多列 5 项，余项仅报数量，每项摘要截断至 200 字符）、无进展时长与最近活动时间，投递给派发者与 Kanban 卡片角标，由协调者、监控角色或用户决定继续等待、`steer`、热切模型还是转交/停止。

```mermaid
flowchart LR
    EVT["Execution Event<br/>(带 executionEpoch)"] --> CHK{"epoch 匹配且<br/>属于运行中任务？"}
    CHK -->|"否"| DROP["忽略迟到事件"]
    CHK -->|"是"| CLASS{"事件分类"}
    CLASS -->|"ModelReq/Done · ToolStart/End<br/>PermResolved · Artifact"| PROG["更新 lastProgressAt<br/>清零停滞提醒计数"]
    CLASS -->|"PermissionRequested /<br/>WaitingDependency / Paused"| EXEMPT["标记免责等待态<br/>暂停停滞计时"]
    CLASS -->|"终端周期心跳 / 流式 delta"| NOOP["不重置 lastProgressAt"]
    PROG --> WATCH["退避停滞检查器"]
    EXEMPT --> WATCH
    WATCH -->|"无进展 >= 当前退避阈值"| ALERT["上报 StallAlert 至父级与 Kanban<br/>（含在途工具摘要）"]
```

### 6.2 可选专用停滞监控角色（`@monitor`）

开启 `Work + Swarm` 且具备可用辅助模型路由时，用户或协调者可勾选启用只读 `@monitor` 角色：

- **职责单一**：只读读取集群 Kanban 投影、活动快照与临时群聊摘要，识别全集群停滞、长期无人认领的就绪关键路径任务或潜在死锁环。
- **静默优先原则（Post only to break a stall）**：集群正常推进时严禁在临时群聊发言刷屏；仅在确认停滞时在对应临时群聊发送单条消息并**精准 `@mention` 唯一可解阻的责任人**（如上游契约作者或 `@coordinator`）。
- **权限最小化**：强制只读（无文件写、无终端、无派单、无停机权），计入 Goal 后台辅助预算。

### 6.3 集群批量复用通用原地模型热切

原地模型热切属于 GraphAgent 通用执行能力，由[03 §6.6 原地模型热切](./03_agent-loop-dispatch-and-execution.md#66-原地模型热切in-place-model-hot-swap)统一定义与实现，不局限于 Swarm 场景。在 `Work + Swarm` 中直接复用该能力并支持批量粒度：

- 当某条模型通道出现配额耗尽或限流时，用户或协调者可对单个 Worker（`instance`）、整个分片组（`group`）或整个 Goal 存活成员（`goal-all-live`）发起 `ModelHotSwapCommand`，在安全步骤边界原地切换至满足 `ModelPolicy` 的候选模型。
- 热切保留成员的 `instanceId`、临时群聊身份、Kanban 认领归属、Worktree 目录现场与未完成任务状态，避免通过“销毁重建”导致上下文丢失与未合入代码风险。

---

## 7. 集群工作台多视图与时间轴回放

扩展[06 §2 任务工作台](./06_workspace-and-integrations.md#2-任务工作台)，当任务开启 `Work + Swarm` 子模式时，顶部 Goal 摘要下方提供五个视图标签（全部派生自同一 Durable Ledger 投影，不维护第二套状态）：

| 视图标签 | 定位与信息边界 | 关键展示与交互 |
| --- | --- | --- |
| **Overview（总览）** | 全局进度与实时活跃脉搏 | Goal 目标与验收摘要、当前 `Running` 活跃 Worker 列表（任务标题 + 脱敏实时动作如 `search_web` / `Write README.md` + 成员徽章）、总任务进度条（`X of Y tasks done`），以及按 Workstream 聚合的分组推进卡片。 |
| **Kanban（看板与公告）** | **所有非消息类的结构化任务与公告** | 顶部置顶**集群公告栏**（全局目标口径、定稿契约、禁改范围，支持按 Workstream 筛选与查看版本）；下方为按状态列组织的**任务卡片**（负责人、`blockedBy`、`writeScopes` / `writeScopeWarnings`、Worktree 落盘状态、产物链接与认领/干预入口）。 |
| **Chats（临时群聊）** | **成员间实时对话与分域子群** | 左侧列出当前 Goal 的临时主工作群及按子任务/Workstream 派生的临时子群（含未读数与归档状态），右侧复用标准群聊面板展示 `@mention` 对齐、搜索筛选与用户直接发送受控消息；Goal 终结后自动切换只读归档视图。 |
| **Members（成员）** | 实例状态、隔离目录与模型管理 | 全员名册：成员别名、模板版本、运行态（`WORKING / WAITING / IDLE / PAUSED / RELEASED`）、工作区模式与 Worktree 落盘状态、当前模型绑定与消耗；提供单人/按组触发[通用原地模型热切](./03_agent-loop-dispatch-and-execution.md#66-原地模型热切in-place-model-hot-swap)、进入临时聊天与查看 Worktree Diff 入口。 |
| **Graph（拓扑与回放）** | 集群结构、通信网络与历史复盘 | 支持 **DAG**（任务依赖与派单）、**Clustered / Hive**（以协调者为中心、各 Workstream 为聚合簇，区分已完成任务边、最新群聊消息弧线与阻塞等待虚线）及 **Mentions**（群聊通信网络）三种视图；顶部配备**只读时间轴回放条**（播放/步进/进度滑块/倍速/`Live` 切换），按 Ledger 事件序列回放任务卡片迁移、公告发布与临时群聊消息演化，不触发任何外部副作用。 |

---

## 8. 核心领域契约

```typescript
type DispatchContextMode = "fresh" | "fork";
type DispatchWorkspaceMode = "inherit" | "worktree" | "clone";
type WriteScopeEnforcement = "advisory" | "strict";

interface ShardTarget {
  shardId: string;
  title: string;
  shardBrief: string;
  inputRefs?: string[];
  writeScopes?: string[];
  workstreamId?: string;
  /** 可选指定归属的临时子群 ID；省略时归入 Goal 主临时工作群 */
  groupConversationId?: string;
}

interface DispatchGroupRequest {
  requestId: string;
  goalId: string;
  expectedGraphRevision: number;
  baseName: string;
  templateSelector: string;
  workstreamId?: string;
  /** 可选：为本批次自动创建一个独立临时子群 */
  createSubgroupChat?: {
    title: string;
    includeCoordinator: boolean;
  };
  brief: string;
  /** count 与 shards 互斥；均省略时派发 1 个具名 Worker */
  count?: number;
  shards?: ShardTarget[];
  contextMode: DispatchContextMode;
  forkSource?: {
    instanceId: string;
    executionContextId: string;
  };
  workspaceMode: DispatchWorkspaceMode;
  baseRef?: string;
  writeScopes?: string[];
  writeScopeEnforcement?: WriteScopeEnforcement;
  outputSchema?: Record<string, unknown>;
  maxConcurrent?: number;
  blockedByTaskIds?: string[];
}

interface SwarmGroupLaneConfig {
  groupId: string;
  goalId: string;
  maxConcurrent: number;       // default: 6
  maxChildrenPerGroup: number; // default: 50
  maxTotalPerGroup: number;    // default: 200
}

interface WorktreeLifecycleRecord {
  worktreeId: string;
  directoryId: string;
  assignmentId: string;
  instanceId: string;
  mode: "worktree" | "clone";
  baseCommit: string;
  branchName: string;
  worktreePath: string;
  landState: "active" | "pending-land" | "landed" | "discarded" | "preserved-on-error";
  headCommit?: string;
  diffArtifactRef?: string;
}

/** 独立于群聊消息流的 Kanban 置顶公告记录 */
interface KanbanAnnouncementRecord {
  announcementId: string;
  goalId: string;
  revision: number;
  scope: { kind: "goal" } | { kind: "workstream"; workstreamId: string };
  category: "goal-brief" | "contract" | "constraint" | "baseline";
  title: string;
  contentObjectId: string;
  authorRef: { kind: "user"; userId: string } | { kind: "agent"; instanceId: string };
  status: "active" | "superseded" | "archived";
  relatedArtifactRefs?: string[];
  createdAt: string;
  updatedAt: string;
}

interface SharedTaskBoardMutation {
  taskId: string;
  expectedRevision: number;
  action: "claim" | "release" | "edit" | "set_dependencies" | "complete" | "reopen" | "reassign";
  writeScopes?: string[];
  blockedByTaskIds?: string[];
  ownerInstanceId?: string;
  reason?: string;
}

interface SubagentActivitySnapshot {
  assignmentId: string;
  instanceId: string;
  executionEpoch: number;
  lastProgressAt: string;
  runningTools: Array<{
    toolCallId: string;
    toolName: string;
    startedAt: string;
    summary?: string;
  }>;
  waitingForPermission: boolean;
  waitingForDependencyOrChild: boolean;
  stallAlertCount: number;
  nextStallCheckAt?: string;
}

interface CollectorItemResult {
  targetId: string;
  instanceId: string;
  memberName: string;
  status: "done" | "failed" | "interrupted" | "canceled" | "timeout";
  summaryText: string;
  summaryTruncated?: boolean;
  structured?: unknown;
  schemaError?: string;
  artifactRefs: string[];
  runtimeMs: number;
  usage?: { inputTokens: number; outputTokens: number };
}
```

通用原地模型热切命令 `ModelHotSwapCommand` 归属[03 §6.6](./03_agent-loop-dispatch-and-execution.md#66-原地模型热切in-place-model-hot-swap)；临时群聊及其子群关联字段（`ephemeral`、`parentConversationId`、`workstreamId`、`archivedAt`）归属[02 §7](./02_conversation-and-messaging.md#7-关键契约)。

---

## 9. 跨模块衔接与待决事项

### 9.1 跨模块衔接

| 模块 | 衔接点 |
| --- | --- |
| [01 模板与实例](./01_agent-template-and-instance.md) | 复用不可变模板修订与临时/长期实例模型；新增集群别名映射与 `@monitor` 只读预设模板 |
| [02 消息聊天](./02_conversation-and-messaging.md) | 复用群聊引擎实现 `ephemeral: true` 的 Goal 主工作群与按子任务/工作流拆分的临时子群，沿用 `mentions-only`、无正文 `notice` 与终态只读归档 |
| [03 执行层](./03_agent-loop-dispatch-and-execution.md) | 扩展派单协议支持批量/分片、并发泳道、Kanban CAS 认领、`dispatch_wait` 无轮询让出与活动停滞检测；集群批量模型热切直接复用 §6.6 通用原地模型热切 |
| [04 工具调用](./04_tool-execution.md) | 按需注册集群工具（`dispatch_group`、`dispatch_wait`、`submit_structured_result`、`kanban_task_list/update`、`kanban_announcement_publish/read`），仅在 `Work + Swarm` 开启时暴露 |
| [06 工作台与外部对接](./06_workspace-and-integrations.md) | 开启 `Work + Swarm` 时提供 Overview / Kanban / Chats / Members / Graph 五视图与只读时间轴回放 |
| [07 模式与环境](./07_modes-and-environment.md) | 将 `Swarm` 定义为 `Work` 按需附加子模式及前置依赖门禁；复用目录级 Git Worktree 与单 Agent 单 `boundTargetId` 硬不变量 |
| [08 提示词系统](./08_prompt-system.md) | 新增 `modes/work-swarm.md` 按需增量模板，由 `work.json` 配方按 `submodes` 包含 `"swarm"` 的条件与其他子模式模板独立叠加 |

### 9.2 待决事项

| 待决项 | 影响范围 | 解决时点 |
| --- | --- | --- |
| `writeScopeEnforcement` 在默认项目与正式项目下的默认级别（`advisory` vs `strict`）及 glob 匹配细粒度规则 | 并行写作者冲突防线与误拦率 | 阶段 2.2 实现 `writeScopes` 校验时确定 |
| 停滞检测默认首报阈值 `firstStallAfterMs` 是否按任务类别（纯调研 / 代码修改 / 构建测试）区分预设 | 误报率与卡死响应速度 | 阶段 3.3 实现活动快照与退避时钟时经真实工作流样本校准 |
| `worktree` 批量合并的冲突自动消解策略（生成三方合并任务由 Agent 处理，或提供 UI 交互合并辅助） | 多写作者并行的端到端交付体验 | 阶段 3.3 / 4.1 落实 Worktree 落盘门禁时确定 |
| 集群 Graph 的 Hive 簇布局与时间轴回放在千消息 / 百任务规模下的渲染性能基线 | 前端图组件选型与回放抽样策略 | 阶段 4.1 工作台原型选型实验时实测确定 |

---

## 10. 验收清单

- [ ] `Work + Swarm` 默认关闭，开启前强制执行前置依赖检查（`Work` 模式、委托与多实例配额、临时群聊服务、预算与并发泳道护栏）；缺失必需依赖时拒绝开启并提示修复项，常规 `Work` 不注入集群工具与 `modes/work-swarm.md`。
- [ ] 单次 `dispatch_group` 请求可原子提交均质副本（`count`）或分片任务（`shards`），任一分片校验失败时整批回滚且不残留半张图。
- [ ] `contextMode: "fork"` 只从已结算安全边界复制只读视图，按子权限交集脱敏且不复制未闭合工具调用与上游原生签名；反亲和验证任务禁止 `fork` 被评者上下文。
- [ ] 组级并发泳道按 `maxConcurrent` 限流启动，超额分片处于 `QUEUED`（不占模型槽与进程资源），前序结算后自动补位，取消排队项立即释放预留与预算占位。
- [ ] 并行写作者使用 `workspaceMode: "worktree"` 获得独立 Git 工作树，释放实例前受 `Land-before-Release` 门禁保护；`inherit` 模式下重叠 `writeScopes` 在 Kanban 卡片预警并阻止并发冲突写入。
- [ ] 集群沟通直接复用 `ephemeral: true` 的临时工作群聊（默认 `mentions-only`），支持按子任务/工作流自动创建临时子群，普通群消息仅投递无正文 `notice` 不唤醒休眠 Worker，Goal 终结后临时群转为只读归档。
- [ ] 非消息类的任务卡片与置顶公告独立呈现于 Kanban 视图；共享任务池支持 `expectedRevision` CAS 自主认领，并发争抢仅首位成功，任务就绪不隐式唤醒空闲模型；新启动/`fresh` Worker 可直接引用有效公告版本。
- [ ] 协调者调用 `dispatch_wait` 后让出模型执行槽并零轮询等待，满足 `all / any / settled` 条件或发生阻塞时一次性事件唤醒；声明 `outputSchema` 但未合法提交结构化载荷的子任务标为 `failed` 并附 `schemaError`。
- [ ] 停滞检测仅以真实模型/工具/审批进展重置计时，忽略终端周期心跳与流式分片，剔除审批与依赖等待时长，按指数退避报告并隔离旧 `executionEpoch` 的迟到事件；`@monitor` 仅在真实停滞时于临时群聊精准 `@mention` 解阻人且无写/停机权限。
- [ ] 集群批量模型热切复用 `03 §6.6` 通用能力，保留群聊身份、Kanban 归属与 Worktree 现场；集群工作台提供 Overview / Kanban / Chats / Members / Graph 五视图与只读时间轴回放，回放不触发任何外部副作用。
