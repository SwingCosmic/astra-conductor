# 07_模式与环境

| 项目     | 内容                                                                                                                                                                   |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 状态     | 目标设计                                                                                                                                                               |
| 层级     | 横切运行边界：安全权限、工作模式与项目环境                                                                                                                             |
| 依赖     | [01 模板与实例](./01_agent-template-and-instance.md)、[03 执行层](./03_agent-loop-dispatch-and-execution.md)、[04 工具调用](./04_tool-execution.md)、[05 拦截与记忆](./05_interception-memory-and-skills.md) |
| 后续章节 | [06 工作台与外部对接](./06_workspace-and-integrations.md)                                                                                                              |

## 1. 总览与边界

本模块定义 GraphAgent 运行时的三个正交运行边界，统一收口权限控制、工作流形态与工作区环境：

1. **安全策略（Safety Policy）**：控制命令、文件、网络与扩展工具的执行授权强度、自动审批机制、黑名单底线与分级审批路由；面向 `Work` 模式提供四档可选策略，面向 `Chat` 模式绑定单独的固定受限策略并在界面隐藏。
2. **工作模式（Work Mode）**：决定单轮交互或任务的组织形态，分为顶层的 `Chat` 与 `Work`，并在 `Work` 下按需**叠加挂载** `Plan`、`Spec`、`Goal`、`Swarm` 四种附加子模式（`Plan` 与 `Spec` 互斥不得叠加，其余子模式可自由组合）。
3. **项目与环境（Project & Environment）**：为 `Work` 模式提供独立的目录/远程环境、Git 隔离、配置与数据命名空间，为 `Chat` 模式提供受限附件与临时目录。

本文的工具集、审批和执行范围约束宿主派发的本地工具。由供应商在推理请求内部执行的[服务端工具](./04_tool-execution.md#chat-中的服务端工具)独立于模式工具集，可能由上游模型提示词直接提供。

```mermaid
flowchart LR
    ENV["项目与环境<br/>Project / 默认项目 / Chat Temp"] --> EFF["运行时有效执行策略<br/>EffectiveExecutionPolicy"]
    WM["工作模式<br/>Chat / Work (+ Plan / Spec / Goal / Swarm)"] --> EFF
    SM["安全策略<br/>Work: confirm / auto-approve / full-access / security-research<br/>Chat: chat-restricted（固定隐藏）"] --> EFF
    TPL["模板 / Goal / Assignment 策略"] --> EFF
    EFF --> TOOL["04 工具目录与参数校验"]
    EFF --> GATE["05 拦截链与决策模型"]
    EFF --> LOOP["03 Loop Profile 与委托开关"]
    EFF --> APPR["分级审批路由<br/>Subagent -> 父 Agent -> 主 Agent -> 用户"]
```

**有效权限取交集原则**：任意一次工具调用或委托的最终允许范围，恒等于 `系统硬约束 ∩ 项目/环境边界 ∩ 工作模式与已选全部子模式边界 ∩ 安全策略 ∩ 模板/Goal/Assignment 授权`。放宽安全策略不能突破当前工作模式或任一已叠加子模式的硬限制（例如 `Plan` 阶段禁止改写业务代码、`Chat` 模式禁止使用终端和 Subagent）；切换或叠加工作子模式也不自动放宽安全策略。

**无默认额外沙箱原则**：GraphAgent 默认**不提供额外的 OS 安全沙箱**（不内置容器、微虚拟机或拦截型虚拟文件系统）。受允许的命令与脚本直接在当前宿主机 OS 用户权限下执行，安全边界由**路径/参数规范化校验、黑名单硬拦截、确定性规则拦截器、决策模型风险评估、分级审批链与审计账本**共同保证。外部隔离环境（如用户显式绑定的 Docker/WSL/远程主机）作为环境目标（Execution Target）接入。

---

## 2. 安全策略

安全策略仅负责定义执行授权与审批规则，不改变工作模式语义。`Work` 模式提供四档可配置安全策略；`Chat` 模式使用单独的固定受限安全策略（`chat-restricted`），由运行时强制绑定且在 UI 中隐藏，不提供切换入口。

### 2.1 策略档位定义

| 策略 ID | 显示名称 | 适用模式与可见性 | 默认自动放行范围 | 需要审批的范围 | 黑名单命令行为 | 附加约束 |
| --- | --- | --- | --- | --- | --- | --- |
| `chat-restricted` | 聊天固定受限 | 仅 `Chat`（固定绑定，**UI 隐藏**） | 仅用户传入文件只读、专属 `agentTempDir` 读写与联网搜索 | 无常规命令权限（禁止终端/脚本/Git/Subagent） | 无终端执行入口，硬禁用 | 不可切换至 `Work` 四档策略 |
| `confirm` | 需要确认 | `Work` 可选 | 项目内文件只读（含只读 Git 查询）+ 白名单命令 | 项目内文件写入（受开关控制）、项目外文件读写、非白名单命令、一次性脚本、外部网络/写型 MCP | 直接拒绝，不提供审批 | 提供独立开关 `autoWriteInProject` |
| `auto-approve` | 自动审批 | `Work` 可选 | 只读工具 + 白名单命令 + 经内置拦截器与决策模型判定低风险的操作 | 命中风险规则且决策模型返回 `ESCALATE`，或决策模型不可用/超时的操作 | 直接拒绝，不提供审批 | 由确定性规则 + 决策模型 + 黑白名单共同控制 |
| `full-access` | 完全访问 | `Work` 可选 | 当前工作模式开放的全部工具与命令 | 无常规工具审批（仍受工作模式与模板边界约束） | 直接拒绝，不提供审批 | 不受限访问工具，仅保留黑名单硬底线 |
| `security-research` | 安全研究 | `Work` 特殊可选 | 同 `full-access`，且允许自动加载越狱/攻防研究类 Skill 与插件 | **命中黑名单的命令**转为强制用户单次审批 | **允许用户亲自审批**（仅单次 `once`） | 切换前必须验证 Windows 管理员或 Linux `root` 身份 |

#### 各策略细化规则

0. **聊天固定受限（`chat-restricted`，Chat 专属）**：
   - 随 `Chat` 工作模式自动强制绑定，独立于 `Work` 四档策略，且在 UI 输入栏与会话设置中**隐藏不展示**；
   - 本地工具仅开放受限文件读取（用户传入附件）、`agentTempDir` 读写与联网搜索工具，宿主拒绝本地命令执行、脚本、Git、Subagent 派发及切换至 `confirm` / `auto-approve` / `full-access` / `security-research` 的请求。

1. **需要确认（`confirm`）**：
   - 自动放行项目根边界内的只读工具（`files_list`、`files_read`、`files_search`、`files_diff`、`git_status`、`git_diff`、`git_log`、`result_read`）以及命中有效白名单的只读/安全命令。
   - **项目内文件自动写入开关（`autoWriteInProject: boolean`，默认 `false`）**：开启后，项目根边界内的文件创建与编辑工具（`files_write`、`files_edit`、`files_apply`）自动放行，无需逐次审批。以下情形即使开启该开关仍必须审批：
     - 目标路径经规范化与符号链接解析后落在项目根之外；
     - 目标命中受保护敏感文件规则（如 `.env*`、凭据文件、Git 钩子 `.git/hooks/*`、项目信任配置）；
     - 操作来自 `process_exec` / `terminal_run` / `execute_code` 而非受管文件工具。
   - 除上述自动放行范围外，所有写操作、命令执行、脚本、网络请求、MCP 写入与外部副作用均进入审批链。

2. **自动审批（`auto-approve`）**：
   - 目标是在保证高危操作受控的前提下显著降低审批打断频率。
   - 每次高影响工具调用或命令执行依次经过四阶段管线：
     1. **命令/参数规范化**：展开别名、合并空白、识别 Unicode 混淆字符、拆解复合命令分隔符（`;`、`&&`、`||`、`|`、`$()`、反引号、换行）与外层包装器（`sudo`、`env`、`pwsh -c`、`cmd /c`、`bash -c`）。
     2. **黑白名单快速判定**：命中黑名单直接返回 `block`；命中只读基线或已授权白名单直接返回 `continue`。
     3. **内置确定性风险拦截器**：通过覆盖 POSIX 与 Windows/PowerShell 的危险模式规则集识别高风险操作，包括但不限于：递归删除、权限放宽（`chmod 777` / `icacls` 广泛授权）、修改系统配置目录或壳初始化文件、修改 SSH/凭据文件、SQL `DROP`/`TRUNCATE`/无 `WHERE` 的 `DELETE`、远程下载并管道执行（`curl|sh`、`irm|iex`）、强制结束无关进程、项目外文件写入与内联脚本执行。
     4. **决策模型评估（Decision Model）**：对未命中白名单的高风险或待判操作，调用独立无状态评估活动（使用**安全模型**优先，或已配置的轻量/决策辅助模型，不继承执行员工身份指令），结合当前 Task 摘要、规范化命令/参数与命中规则输出严格三态结果：
        - `APPROVE`：判定为上下文合理的低风险操作（如 `python -c "print(1)"`、清理构建产物 `rm -rf ./dist`、常规依赖安装），自动放行并记录 `approvedBy: "decision-model"` 审计证据；
        - `DENY`：判定为真实破坏性或越界操作，直接拒绝并将原因返回给调用 Agent；
        - `ESCALATE`：风险不明确、涉及不可逆外部副作用或超出模型置信边界，转入分级审批链。
   - **故障安全（Fail-Closed）**：决策模型未配置、调用超时、返回非规范结构或触发外发安全阻断时，一律降级为 `ESCALATE` 进入审批，不自动放行。若命中敏感数据外发风险，严禁将未脱敏原文发往云端决策模型，必须本地规则拦截或直接转人工审批。

3. **完全访问（`full-access`）**：
   - 免除常规文件、命令、脚本、网络与工具审批，全速推进任务。
   - 文件工具的路径守卫只校验路径语法合法性，不拦截访问权限；在 `full-access` 下，安全策略放行所有合法路径——包括根路径、盘符开头绝对路径、UNC 路径、Linux 挂载设备/目录、包含 `..` 解析后的路径及其他合法但可能存在风险的路径。
   - 内置黑名单仍无条件生效并直接拒绝，不因 `full-access` 关闭。

4. **安全研究（`security-research`）**：
   - 仅限安全研究、渗透测试、红队演练与高权限系统排障场景，默认关闭，不允许由 Agent 或提示词触发切换，必须由用户在应用内显式开启并完成二次确认。
   - **特权启动校验（硬门禁）**：切换前宿主必须实时校验当前运行进程的 OS 特权级别：
     - **Windows**：通过原生进程令牌校验管理员提升状态（`TokenElevation` / 内置 `Administrators` 管理员令牌）；普通用户以 UAC 未提权状态启动时直接拒绝切换。
     - **Linux / 类 Unix**：校验有效用户 ID `process.geteuid() === 0`（`root` 身份）；非 `root` 启动时直接拒绝切换。
     - 未满足条件时返回错误码 `PRIVILEGE_REQUIRED`，界面明确告知需以 Windows 管理员或 Linux `root` 身份重新启动 GraphAgent，不提供绕过选项。
   - **模式专属行为**：
     - **越狱与研究类 Skill / 插件自动加载**：解除常规模式下对安全研究、红队、越狱测试类 Skill 与插件的拦截策略，允许按项目或全局清单自动装载；所有加载包仍须保留来源标签 `category: "security-research"` 与版本摘要，退出安全研究策略后立即卸载并失效。
     - **黑名单转人工审批**：原本硬拒绝的黑名单命令不再静默直接阻断，而是触发**强制用户审批**——跳过父 Agent 代批、不允许勾选“本会话记住”或“永久加入白名单”，每次仅限**单次授权（`once`）**或拒绝（`deny`），且审批卡片显式标红展示命令全文、命中黑名单条款与潜在不可逆影响。
     - **持续可视警示与全量审计**：顶部工作台常驻醒目的安全研究策略标识与一键退出入口；该模式下所有黑名单审批、特权命令与越狱 Skill 加载强制写入不可变审计日志。

### 2.2 判定管线与黑白名单体系

```mermaid
flowchart TD
    CALL["工具 / 命令调用请求"] --> NORM["参数规范化与路径 / 命令拆解"]
    NORM --> BL{"命中内置黑名单？"}
    BL -->|"是 & 非安全研究策略"| BLOCK["直接拒绝 BLOCK<br/>不提供审批"]
    BL -->|"是 & 安全研究策略"| USR_ONCE["强制直达用户单次审批<br/>(仅 once / deny)"]
    BL -->|"否"| MODE{"当前安全策略"}
    MODE -->|"full-access / security-research"| ALLOW["放行执行"]
    MODE -->|"confirm"| C_CHK{"项目内只读 / 白名单命令 /<br/>autoWriteInProject 覆盖？"}
    C_CHK -->|"是"| ALLOW
    C_CHK -->|"否"| ROUTE["进入分级审批路由"]
    MODE -->|"auto-approve"| WL{"只读 / 白名单命中？"}
    WL -->|"是"| ALLOW
    WL -->|"否"| RULE{"内置风险规则扫描"}
    RULE -->|"明确低风险且无敏感写"| ALLOW
    RULE -->|"命中风险规则或未分类写/命令"| DM["决策模型评估<br/>(安全模型 / 轻量决策模型)"]
    DM -->|"APPROVE"| ALLOW
    DM -->|"DENY"| BLOCK
    DM -->|"ESCALATE / 超时 / 异常"| ROUTE
    USR_ONCE -->|"批准 once"| ALLOW
    USR_ONCE -->|"拒绝"| BLOCK
```

#### 内置黑名单基线（Hardline Blocklist）

黑名单聚焦“无恢复路径的宿主机毁灭/瘫痪动作”，覆盖 POSIX 与 Windows 平台等价高危模式（含无预设密码的 `sudo -S` 护栏）。所有正则与结构化匹配均作用于规范化后的 `process_exec`（executable + args）、`terminal_run`（脚本正文）与 `execute_code`（启动层特征）：

| 类别 | POSIX / Linux 典型模式 | Windows（PowerShell / cmd / 原生）典型模式 | 拦截说明 |
| --- | --- | --- | --- |
| 根目录与系统目录递归删除 | `rm -rf /`、`rm -rf /*`、递归删除 `/etc` `/usr` `/var` `/bin` `/sbin` `/boot` `/lib` `/home` `/root` `~` `$HOME` | `Remove-Item -Recurse -Force` 指向盘符根（`C:\`）、`C:\Windows`、`C:\Users`、`C:\Program Files`；`rd /s /q <系统根>`；`del /f /s /q <系统根>` | 不可逆文件系统毁灭 |
| 磁盘与分区级覆写/格式化 | `mkfs*`、`dd ... of=/dev/(sd\|nvme\|hd\|mmcblk\|vd\|xvd)*`、重定向写块设备 `> /dev/sd*` | `format <盘符>:`、`Clear-Disk`、`Initialize-Disk`、`Remove-Partition`、`diskpart` 含 `clean`/`delete partition`、写入 `\\.\PhysicalDrive*` | 原始磁盘与分区破坏 |
| Fork Bomb 与全局进程杀灭 | `:(){ :\|:& };:`、`kill -9 -1`、`kill -1` | 批处理自派生炸弹 `%0\|%0`、无界递归启动自身进程风暴 | 宿主机资源耗尽与拒绝服务 |
| 宿主机关机与重启 | 命令起始位 `shutdown`、`reboot`、`halt`、`poweroff`、`init 0/6`、`telinit 0/6`、`systemctl poweroff/reboot/halt/kexec` | `shutdown /s`、`/r`、`/p`、`Stop-Computer`、`Restart-Computer` | 中断宿主机运行 |
| 提权口令爆破与宿主自破坏 | 未配置宿主提权密码时的 `sudo -S` | 直接删除/覆写 GraphAgent 凭据库、策略存储或审计账本路径的命令 | 凭据攻击与安全控制篡改 |

说明：可恢复或项目内常见的中高风险操作（如 `git reset --hard`、删除项目内子目录、`chmod`、包安装等）归入**风险规则集**（由 `confirm` 审批或 `auto-approve` 决策模型裁决），不塞入黑名单，避免造成 `full-access` 模式不可用。

#### 白名单与自定义名单层次

名单按三层合并，**黑名单恒优先于白名单**：

1. **内置只读安全命令基线**：只读信息查看命令（如 `git status/diff/log/branch --show-current`、`rg`、`ls`/`Get-ChildItem`、`cat`/`Get-Content`（限项目内路径）、`pwd`/`Get-Location`、`node -v`、`pnpm --version` 等）。带输出重定向（`>`、`>>`）、危险参数（如 `git -c`、`find -exec`）或管道连接非白名单命令时，**自动退出白名单**。
2. **项目级/全局用户白名单与黑名单**：用户可在设置或项目配置中添加允许的命令前缀/结构化 argv 规则（例如 `pnpm test`、`pnpm typecheck`、`cargo check`）以及额外拒绝模式。用户新增自定义黑名单同样遵循硬拒绝语义。
3. **会话/任务级动态白名单**：审批通过时若选择“在当前任务/会话内允许同类模式”，仅绑定当前 `goalId` / `taskAttemptId` / `workspaceId` 与规范化命令模板，不持久化为全局规则。

### 2.3 分级审批路由（父 Agent 优先，仅主 Agent 发给用户）

在多智能体自由执行图中，数十个 Subagent 同时运行时若将全部审批直接弹窗给用户，会导致严重的审批风暴。GraphAgent 采用**沿派发链逐级审批**机制：

```mermaid
sequenceDiagram
    participant Sub as Subagent（执行者）
    participant Gate as 运行时 Policy Gate
    participant Parent as 父 Agent（派发者）
    participant Orch as 主 Agent（Orchestrator）
    actor User as 用户

    Sub->>Gate: 发起工具 / 命令调用（需审批）
    Gate->>Gate: 固定 envelope + 参数 digest + 风险摘要
    alt 安全研究策略命中黑名单
        Gate->>User: 强制直达用户单次审批（不可代批）
        User-->>Gate: once / deny
    else 普通 Subagent 审批
        Gate->>Parent: 投递 ApprovalRequest 到父 Agent 控制收件箱
        Parent->>Parent: 结合任务意图、预算与自身权限评估
        alt 父 Agent 决策放行或拒绝
            Parent-->>Gate: approve_once / approve_for_task / deny
        else 父 Agent 无法拍板或超出自身权限
            Parent->>Gate: escalate_to_parent（附升级说明）
            Gate->>Orch: 沿派发链上报至上级 / 主 Agent
            Orch->>User: 仅由主 Agent 聚合后向用户发起审批
            User-->>Gate: approve_once / approve_session / deny
        end
    end
    Gate-->>Sub: 校验 digest 与权限交集后放行或返回拒绝原因
```

#### 核心路由与安全约束

1. **审批归属原则**：
   - 每个 `Assignment` 记录其派发来源 `delegatedByAssignmentId` / `delegatedByInstanceId`（见 [03 执行层](./03_agent-loop-dispatch-and-execution.md)）。
   - Subagent 触发审批时，审批请求默认路由给**直接派发该 Assignment 的父 Agent**，不直接推送到用户待处理区。
   - **主 Agent（Orchestrator，即无父 Agent 的 Goal 顶层入口）**是唯一直接面向用户发起常规审批请求的角色：主 Agent 自身操作需审批，或下级父 Agent 显式 `escalate` 上报至主 Agent 且主 Agent 仍需用户确认时，才生成面向用户的待处理审批卡片。
2. **父 Agent 审批权限上限（不扩大权限不变量）**：
   - 父 Agent 只能批准落在**自身有效授权范围**内的操作；若子操作超出父 Agent 自身权限或超出 Goal 授权，父 Agent 无权直接批准，运行时强制要求 `deny` 或 `escalate`。
   - 父 Agent 审批动作仅支持：`approve_once`（绑定当前参数 digest）、`approve_for_task`（限定当前子 `TaskAttempt` 内匹配模板）、`deny`（附原因指导子 Agent 调整）与 `escalate`（向上级汇报）。
   - 父 Agent 不可批准内置黑名单命令；安全研究策略下的黑名单命令强制绕过父 Agent 直达用户单次审批。
3. **异常、超时与防死锁兜底**：
   - **父 Agent 不可用**：若直接父 Agent 处于 `PAUSED`、`COMPLETED`、`FAILED`、`CANCELED` 或 `RELEASED`，运行时自动沿 `delegationChain` 向上寻找最近一个存活的祖先 Agent；若链上无存活祖先，则直接交给主 Agent，由主 Agent 决定处理或提交给用户。
   - **分级超时与逐层重新计时**：
     - **默认审批超时（父 Agent / 代理层）**：**60 秒（`60_000 ms`）**；
     - **顶层用户审批超时**：**5 分钟（`300_000 ms`）**（涵盖主 Agent 上报用户的常规审批，以及安全研究策略下强制直达用户的黑名单单次审批）；
     - **逐层转发重新计时（Reset-on-Escalation）**：每当审批沿派发链向上转发至新承接层（无论是当前父 Agent 主动 `escalate_to_parent`，还是当前层 60 秒超时自动上移至上级父 Agent / 主 Agent / 用户），运行时均开启新的审批跳（hop）并**重置计时器**——转发给上级父 Agent 重新计时 **60 秒**，上报至顶层用户重新计时 **5 分钟**；
     - **终态超时处理（Fail-Closed）**：顶层用户在 5 分钟内未作响应时，审批进入 `expired`，对应工具调用以 `APPROVAL_TIMEOUT` 拒绝（不自动放行），由调用方或主 Agent 决定调整方案、重新发起或挂起等待；同时受派发链深度上限约束以防止审批循环。
   - **防重放与参数绑定**：所有审批回执（无论来自父 Agent 还是用户）均绑定 `operationId + toolId + normalizedArgsDigest + permissionRevision`。参数变更、路径变动或策略版本更新均使旧审批失效（与 [04 工具执行](./04_tool-execution.md)与 [05 拦截器](./05_interception-memory-and-skills.md)一致）。
   - **用户可观测性与接管**：父 Agent 自主批准的记录全部写入审批账本并在任务工作台节点详情中可查；用户可随时在工作台开启“人工复核某节点审批”覆盖策略，或在主 Agent 侧查看聚合后的待审批队列。

### 2.4 安全策略契约

```typescript
/** Work 模式可选的四档安全策略 */
type WorkSafetyPolicyLevel =
  | "confirm"
  | "auto-approve"
  | "full-access"
  | "security-research";

/** 运行时完整安全策略档位（含 Chat 专属固定受限策略） */
type SafetyPolicyLevel = WorkSafetyPolicyLevel | "chat-restricted";

interface SafetyPolicyConfig {
  level: SafetyPolicyLevel;
  /** Chat 的 chat-restricted 策略固定为 true，不在 UI 中暴露切换器 */
  uiHidden: boolean;
  /** 仅 confirm 策略生效：是否允许项目根边界内的受管文件工具免审批写入 */
  autoWriteInProject: boolean;
  /** 自定义白名单规则（结构化 argv/前缀模式） */
  allowlistRules: CommandRulePattern[];
  /** 自定义黑名单规则（优先于白名单，常规模式下不可审批） */
  denylistRules: CommandRulePattern[];
  /** 自动审批决策模型配置 */
  decisionModel: {
    enabled: boolean;
    /** 优先使用安全模型用途组，其次轻量/辅助决策模型 */
    preferredPurpose: "security" | "lightweight";
    timeoutMs: number;
    /** 失败默认 fail-closed -> escalate */
    onFailure: "escalate" | "deny";
  };
  /** 分级审批配置 */
  approvalRouting: {
    /** 默认审批超时（父 Agent / 中间代理层）：60 秒 */
    defaultApprovalTimeoutMs: number; // default: 60_000
    /** 顶层用户审批超时：5 分钟 */
    userApprovalTimeoutMs: number; // default: 300_000
    /** 逐层转发（主动 escalate 或上层超时自动上移）时重置新承接层的计时器 */
    resetTimerOnEscalation: true;
    allowParentTaskScopedGrant: boolean;
    /** 特殊高危类别强制直达用户 */
    alwaysRequireUserCategories: Array<"hardline-in-research" | "credential-access" | "external-publish">;
  };
}

interface PrivilegeCheckResult {
  platform: "win32" | "linux" | "darwin";
  isElevated: boolean;
  principal: string;
  checkedAt: string;
  failureCode?: "PRIVILEGE_REQUIRED" | "PLATFORM_UNSUPPORTED";
}

interface ApprovalHopRecord {
  hopIndex: number;
  approver:
    | { kind: "agent"; instanceId: string; assignmentId: string; depth: number }
    | { kind: "user" };
  /** 本跳独立超时：父 Agent 默认 60_000 ms，顶层用户默认 300_000 ms */
  timeoutMs: number;
  startedAt: string;
  deadlineAt: string;
  outcome?: "approved-once" | "approved-scoped" | "denied" | "escalated" | "expired";
  resolvedAt?: string;
}

interface ApprovalRequestRecord {
  approvalId: string;
  operationId: string;
  workspaceId: string;
  goalId?: string;
  requesterInstanceId: string;
  requesterAssignmentId?: string;
  /** 当前审批承接者：父 Agent、主 Agent 或用户 */
  currentApprover:
    | { kind: "agent"; instanceId: string; assignmentId: string; depth: number }
    | { kind: "user" };
  /** 逐层转发与重计时轨迹 */
  hops: ApprovalHopRecord[];
  toolId: string;
  normalizedArgsDigest: string;
  riskSummary: string;
  matchedRuleIds: string[];
  decisionModelVerdict?: {
    verdict: "APPROVE" | "DENY" | "ESCALATE";
    reason: string;
    modelRef: string;
  };
  /** 仅当 security-research 命中黑名单时为 true，限制仅允许用户 once/deny */
  isHardlineOverride: boolean;
  status: "pending" | "approved-once" | "approved-scoped" | "denied" | "escalated" | "expired";
  createdAt: string;
  resolvedAt?: string;
}
```

---

## 3. 工作模式

### 3.1 模式层级结构

GraphAgent 的工作模式分为两级：**基础模式（Base Work Mode）**决定会话是否绑定项目及核心工具/多智能体能力；**附加子模式（Work Submodes）**作为可叠加集合挂载在 `Work` 模式之下（空集合即标准 `Work`）。除 `Plan` 与 `Spec` 因功能冲突硬互斥外，其余子模式可任意叠加（如 `Goal + Swarm`、`Plan + Swarm`、`Spec + Goal + Swarm`）。

```mermaid
flowchart TD
    ROOT["用户新建会话 / 任务"] --> BASE{"基础工作模式"}
    BASE -->|"Chat（聊天模式）"| CHAT["无项目绑定<br/>仅受限文件 + 联网搜索<br/>仅读用户传入文件 + 读写专属 Temp<br/>禁止 Subagent"]
    BASE -->|"Work（工作模式）"| PROJ{"是否指定 Project？"}
    PROJ -->|"已指定"| P_SEL["绑定目标 Project"]
    PROJ -->|"未指定"| P_DEF["绑定默认项目<br/>Default Project"]
    P_SEL --> SUB["附加子模式集合（可叠加，空集=标准 Work）"]
    P_DEF --> SUB
    SUB --> RESTR["限制 / 门禁型（二选一，硬互斥）<br/>Plan（只读规划） ⊗ Spec（OpenSpec + SDD）"]
    SUB --> OPEN["开放 / 自治型（可自由叠加）<br/>Goal（长期多轮迭代） + Swarm（集群并行协作）"]
    RESTR -.->|"与开放型或 confirm 策略叠加时<br/>允许执行并提示阻碍警告"| WARN["组合阻碍警告<br/>ModeCombinationWarning"]
    OPEN -.-> WARN
```

### 3.2 Chat 聊天模式

`Chat` 面向日常问答、文档解读、轻量联网检索与草稿整理，强调低心智负担与严格最小权限：

1. **无需 Project**：不绑定任何代码仓库或本地项目目录，在侧栏归入独立“对话（Chat）”分组。
2. **独立固定且隐藏的安全策略**：强制绑定 `chat-restricted` 固定受限安全策略，在界面中隐藏安全策略选择器，不允许切换到 `Work` 模式的四档安全策略（`confirm` / `auto-approve` / `full-access` / `security-research`）。
3. **本地工具目录严格裁剪**。以下限制只作用于宿主派发，供应商执行的[服务端工具](./04_tool-execution.md#chat-中的服务端工具)独立于模式工具集。
   - **仅开放两类工具**：
     - 受限文件工具：`files_read`、`files_list`（仅限 temp 目录内）、`files_search`（仅限传入文件与 temp 目录）、`files_write` / `files_edit`（**仅限 temp 目录**）、`media_view`（仅限用户传入媒体或 temp 目录内生成物）；
     - 联网搜索工具：`web_search`、`web_extract`（读取搜索候选正文）。
   - **硬禁用工具**：禁止 `process_exec`、`terminal_run`、`execute_code`、全部 Git 工具、`http_request` / `http_download`、写型 MCP、浏览器操控、桌面控制及任意跨设备工具。
4. **文件访问双边界（由 `chat-restricted` 安全策略控制，文件工具路径守卫仅负责语法合法性校验）**：
   - **用户传入文件（只读）**：用户通过附件上传、拖入或显式选择登记到当前会话的 `attachedFileRefs`，运行时将文件复制或以只读引用登记，Agent 只能通过 `files_read`、`media_view` 等只读入口读取这些明确传入的附件，禁止写入或越权访问其他宿主路径。
   - **Agent 临时目录（可读写，默认 32 MiB 配额）**：每个 Chat 会话由宿主在用户数据目录下按需懒分配唯一 `agentTempDir`（`<userDataDir>/chat-temp/<conversationId>/`，默认落点为 `<graphAgentDataRoot>/data/chat-temp/<conversationId>/`，与 `<graphAgentDataRoot>` 中的凭据库物理隔离），策略锁定真实路径位于该目录内、禁止经 `..` 或符号链接逃逸，Agent 可在其中读写草稿、整理笔记或生成导出产物供用户下载。
5. **禁止 Subagent**：强制 `DelegationPolicy.mayDelegate = false`，不向模型暴露任何用工请求、派单或群聊任务工具，固定由单个 Agent 完成交互。
6. **向 Work 模式升级**：用户在 Chat 中若需进入代码修改、终端执行或多 Agent 协作，可通过显式动作“转为 Work 任务”选择目标 Project（或默认项目），新建关联的 Work 会话并将必要附件/temp 产物显式复制为输入引用，不原地放宽原 Chat 上下文权限。
7. **当前单轮 Chat** 沿用[正式 Chat 模式升级与输入区选型](../../projects/test-chat-selection/design.md)的上下文与单轮输入边界。
   - 保持无项目绑定、`chat-restricted` 固定生效且 UI 隐藏安全策略选择器；
   - 宿主通过[提示词资源包](./08_prompt-system.md#21-资源包目录结构)组合系统提示词和脱敏环境快照，按所选协议写入原生系统槽位。一次 Chat 请求可包含多次服务端工具调用与多条回复，宿主暂不派发本地工具或自动续写。

### 3.3 Work 工作模式与可叠加附加子模式

`Work` 是 GraphAgent 的标准工程与多智能体协作模式，开放完整工具目录、Subagent 执行图、项目记忆/技能、MCP 与四档安全策略控制。进入 `Work` 模式必须关联 `projectId`；未指定时自动绑定系统托管的**默认项目（Default Project）**。

`Work` 下默认不挂载任何附加子模式（`submodes: []`，即标准工作态），并支持按需**叠加挂载**以下四种附加子模式：

#### 1. Plan（计划模式）

- **核心规则**：执行任何代码修改或副作用动作前，必须先完成只读调研并输出可审阅的计划文档。
- **阶段与工具约束**：
  - `planning` 阶段：复用 [03 执行层](./03_agent-loop-dispatch-and-execution.md)的 `plan` Loop Profile，项目业务文件与仓库只读，开放读取/检索/联网调研/`ask_user` 澄清与只读调研型 Subagent（如代码库检索员）；禁止修改项目源码、执行非只读命令或触发外部副作用；仅允许向受管计划产物（`PlanArtifact`）写入结构化实施计划（目标、影响范围、步骤、风险与验证方式）。
  - **模型选择**：默认优先使用**计划模型（Plan Model）**用途组。
  - **确认与切换**：计划产出后进入 `awaiting-approval`，用户审阅、提出修订或直接批准。仅在用户显式点击“批准并开始执行”（或响应 `ask_user` 的 `modeChangeProposal`）后，才由可信服务提交新 Profile Revision，从 `planning` 切入 `executing`（标准 Work 能力），并保留 `planArtifactId` 作为执行与验收对照依据。

#### 2. Spec（规范模式：OpenSpec + SDD）

- **核心规则**：执行前必须先编写严格遵循 **OpenSpec** 格式的规范文档，随后进入 **SDD（Spec-Driven Development，规范驱动开发）** 实现与逐条验收流程。
- **OpenSpec 制品结构与格式门禁**：
  - 变更工作在项目内受管规范目录（默认 `openspec/changes/<change-id>/`，已有基线规范位于 `openspec/specs/<capability>/spec.md`）组织，至少包含：
    - `proposal.md`：变更动机（Why）、变更内容（What Changes）与影响范围（Impact）；
    - `specs/<capability>/spec.md`：增量规范（Delta Spec），严格使用 `## ADDED Requirements` / `## MODIFIED Requirements` / `## REMOVED Requirements` 章节，每条需求使用 `### Requirement: <名称>` 并遵循规范用词（`SHALL` / `MUST`），每条需求至少附带一个 `#### Scenario: <场景名>` 及 `- **WHEN** ...` / `- **THEN** ...` 可验证断言；
    - `design.md`（复杂变更必需）：关键架构决策、接口契约、数据变更与迁移策略；
    - `tasks.md`：带勾选框（`- [ ]`）的实施任务清单，每项任务映射对应的 Spec 需求与验收条件。
  - **机器校验门禁**：宿主在规范提交审核前执行确定性 OpenSpec Schema/Lint 校验（检查必需文件、增量章节合法性、`Requirement` 与 `Scenario` 的 `WHEN/THEN` 完整性、无冲突变更 ID）；校验未通过时阻断进入审批与开发阶段。
- **SDD 生命周期**：

```mermaid
stateDiagram-v2
    [*] --> SPEC_AUTHORING: 进入 Work + Spec
    SPEC_AUTHORING --> SPEC_VALIDATING: 提交规范草案
    SPEC_VALIDATING --> SPEC_AUTHORING: OpenSpec 格式校验失败
    SPEC_VALIDATING --> SPEC_REVIEW: 校验通过，等待用户审批
    SPEC_REVIEW --> SPEC_AUTHORING: 用户要求修订
    SPEC_REVIEW --> SDD_IMPLEMENTING: 用户冻结规范并批准开发
    SDD_IMPLEMENTING --> SDD_VERIFYING: 任务清单与代码完成
    SDD_VERIFYING --> SDD_IMPLEMENTING: 存在未通过的 Scenario / 验收缺口
    SDD_VERIFYING --> SPEC_ARCHIVED: 全部 Scenario 验收通过并归档回主规范
    SPEC_ARCHIVED --> [*]
```

- **阶段边界与模型策略**：
  - `SPEC_AUTHORING` 阶段：业务源码目录严格只读，**仅允许写入 `openspec/changes/<change-id>/` 目录下的规范文档**；优先使用**计划模型（Plan Model）**。
  - `SDD_IMPLEMENTING` 阶段：冻结已批准的 Spec 版本（`specRevisionId`），按 `tasks.md` 派生 DAG `TaskRevision` 并交由工作模型/对应角色员工实现；实现过程中若发现规范缺口，必须先显式修订 Spec 并重新确认，禁止绕过规范静默改需求。
  - `SDD_VERIFYING` 阶段：调度独立验证角色（满足 `independenceAntiAffinity`）逐条对照 `specs/*/spec.md` 中的每个 `Requirement` 与 `Scenario` 执行测试与证据核查，生成 `SpecVerificationReport`；全部通过后方可将 `changes/<change-id>` 合并归档到 `openspec/specs/` 并标记任务完成。

#### 3. Goal（长期目标模式）

- **核心规则**：附加在 `Work` 模式下，用于定义需要跨多轮迭代持续追求的长期目标，直到满足明确验收条件、触达预算/时间边界或用户主动停止。
- **核心构成**：
  - **目标契约**：`objective`（持续追求的终局目标）、`acceptanceCriteria`（可核对验收条目）、`verificationPolicy`（自动/周期验收规则与验证角色）；
  - **资源护栏**：`tokenBudget` / `costBudget`（总预算与软告警阈值，如 80%）、`maxIterations`（最大推进轮次）、`maxWallClockMs` / `deadline`（时间边界）、`maxConsecutiveNoProgress`（连续无进展熔断上限）。
- **持续推进与 Verifier 循环**：
  - 单个模型 Turn 结束仅代表当前推进轮次完成。每完成一轮推进后，宿主依据任务产物与状态触发 **Goal Verifier**（独立检查，产出 `passed: boolean`、`reason`、`nextAction`）：
    - `passed === true`：进入交付汇总，通知用户验收或按策略标记 `COMPLETED`；
    - `passed === false` 且预算、时间与无进展次数均在阈值内：调度器基于 `nextAction` 发起下一轮持久化迭代（并支持按计划间隔或后台续跑）；
    - 接近软预算限额、触达硬预算、连续无进展或遇到需要人工拍板的阻塞：暂停自动推进（状态转为 `PAUSED` 或 `BLOCKED`），生成结构化阶段进展总结与交接清单通知用户。
  - 长期目标自动关联 Recap 与记忆沉淀，确保跨轮次与跨重启后保留事实进度而不依赖无限拉长单段上下文。

#### 4. Swarm（集群协作模式，按需开启）

- **核心规则**：仅在需要多角色并行协作、批量分片改造、独立多视角评审或跨模块实时对齐时由用户显式开启（或在 `Plan` 批准转执行 / `Spec` 冻结进入开发时显式选择以 `Work + Swarm` 承接）；常规 `Work (standard)` 默认不开启 Swarm 集群协议，避免简单任务承担额外建群、看板与监控开销。
- **开启前置依赖门禁（Activation Prerequisites）**：切换到或创建 `Work + Swarm` 任务前，宿主必须执行以下依赖校验；任一必需依赖不满足时拒绝开启并返回缺口与修复入口：
  1. **工作模式与项目绑定（必需）**：仅允许在 `Work` 模式下开启（`Chat` 模式禁止 Subagent，不可开启），且已绑定有效 `Project`（含默认项目）。
  2. **委托与多实例配额（必需）**：当前有效权限交集中 `DelegationPolicy.mayDelegate === true`，Workspace/Goal 并发实例上限 `maxInstances > 1`，且至少存在 1 个活跃可派发职位模板（`AgentTemplateRevision`）或内置协调者预设。
  3. **临时群聊会话能力（必需）**：依赖[02 消息聊天](./02_conversation-and-messaging.md)的临时工作群聊创建、成员管理与 `@mention` 路由服务；任务启动时自动为当前 Goal 创建临时主工作群（支持后续按子任务/工作流派生临时子群）。
  4. **预算与并发泳道护栏（必需）**：已确定 Goal 级总预算上限与组级并发泳道限额（`SwarmGroupLane.maxConcurrent`，默认 `6`），防止扇出失控。
  5. **可选能力依赖（按功能声明、运行时校验）**：
     - **Git 仓库能力**：仅当派发 `workspaceMode: "worktree" | "clone"` 时要求绑定目录为有效 Git 仓库；非 Git 目录仍可开启 Swarm，但强制回落至 `inherit` 模式并启用 `writeScopes` 并发冲突门禁；
     - **批量/轻量辅助模型**：仅当勾选启用可选只读 `@monitor` 停滞监控角色时需要可用辅助模型路由；未配置时降级为仅运行宿主确定性停滞检测器，不阻塞 Swarm 开启。
- **能力激活与隔离边界**：
  - 仅在 `Work + Swarm` 处于开启状态时，向协调者与获准成员的工具目录注入集群派发工具（`dispatch_group`、`dispatch_wait`、`submit_structured_result`、`kanban_*`）并挂载 `modes/work-swarm.md` 增量提示词（[08 提示词系统](./08_prompt-system.md)）；工作台同步启用 Kanban（任务卡片 + 公告栏）与临时群聊切换视图。
  - 完整派发协议、并发泳道、Worktree 落盘门禁、临时群聊与 Kanban 分工、无轮询汇聚与停滞检测详见[Swarm 集群派发优化设计](./swarm-dispatch-optimization.md)。

#### 5. 子模式叠加规则、互斥门禁与阻碍警告

四种附加子模式按能力倾向分为两类：**限制/门禁型**（`plan`、`spec`）与**开放/自治型**（`goal`、`swarm`）。叠加遵循三条规则：

1. **唯一硬互斥（`plan` ⊗ `spec`）**：
   - `plan` 与 `spec` 均承担“执行前只读约束、方案/规范产出与人工审批冻结”职责，两者在制品规范（`PlanArtifact` vs `OpenSpec` 增量规范与 SDD 验收生命周期）上直接功能冲突，**严禁同时叠加**。
   - 后端校验发现 `submodes` 同时包含 `"plan"` 与 `"spec"` 时直接拒绝并返回 `SUBMODE_CONFLICT_PLAN_SPEC`；UI 子模式控件将两者处理为互斥选项（选中其一自动取消或禁用另一项）。
2. **其余组合自由叠加（权限与阶段门禁取交集）**：
   - `goal + swarm`：长期目标的多轮迭代推进与集群并发协作自然叠加——每轮迭代可由协调者按需扇出 Swarm 分片并在收敛后交由 Goal Verifier 核验，统一受 Goal 总预算与泳道限额约束。
   - `plan + swarm` / `spec + swarm`：在 `planning` 或 `SPEC_AUTHORING` 门禁阶段，权限取交集，集群仅允许派发只读调研/评审 Worker（`spec` 编制阶段允许写入规范目录），待用户批准计划或冻结 Spec 转入实施阶段后自动释放写作者与 Worktree 能力。
   - `plan + goal` / `spec + goal`（及三者叠加）：在 `Plan` 批准或 `Spec` 冻结前，Goal Verifier 自动迭代循环处于门禁等待态，不越过规划/规范审批擅自改写源码。
3. **开放型叠加限制型或审核策略的阻碍警告（允许执行，选择时必须提示）**：
   - 当用户同时选择任意**开放/自治型子模式（`goal` 或 `swarm`）**，且叠加了任意**限制/审批阻碍项（`plan` / `spec` 子模式，或 `confirm` 需要确认安全策略）**时，系统允许执行，但必须在配置/启动前向用户展示明确的**非阻断警告（`ModeCombinationWarning`）**：

| 组合触发条件 | 警告代码 | 可能遭遇的阻碍说明 | 界面给出的建议 |
| --- | --- | --- | --- |
| `goal` 或 `swarm` + `plan` / `spec` | `OPEN_SUBMODE_WITH_GATED_SUBMODE` | `Plan` / `Spec` 前置门禁阶段会限制代码修改与写作者并行执行，直到用户人工审批放行后才能进入实施，可能打断 `Goal` 自动推进或降低前期 `Swarm` 并行度 | 确认先完成规划/规范审批，或直接以 `Goal + Swarm` 启动 |
| `goal` 或 `swarm` + `confirm` 安全策略 | `OPEN_SUBMODE_WITH_CONFIRM_POLICY` | `confirm`（需要确认）策略会对常规写文件与非白名单命令触发审批（开启 `autoWriteInProject` 仍会拦截命令与外部操作）；在 `Goal` 持续多轮迭代或 `Swarm` 高并发场景下，容易造成频繁人工打断、父级审批排队或 5 分钟顶层审批超时阻断 | 建议切换至 `auto-approve`（自动审批）并配合明确预算上限，或按需勾选 `autoWriteInProject` 并补全项目白名单 |

### 3.4 安全策略 × 工作模式正交矩阵

| 工作模式 / 阶段 | 允许绑定的安全策略 | 文件访问边界 | 命令与脚本能力 | Subagent 派发 | 审批路由 |
| --- | --- | --- | --- | --- | --- |
| `Chat` | `chat-restricted`（独立固定受限策略，**UI 隐藏**不可切换） | 仅读用户传入文件；仅读写 `agentTempDir` | 禁止 | 禁止 | 无常规命令审批 |
| `Work (standard)` | `confirm` / `auto-approve` / `full-access` / `security-research` | 项目内 + 按安全策略受控的外部路径 | 完整受控 | 允许 | Subagent → 父 Agent → 主 Agent → 用户 |
| `Work + Plan（规划阶段）` | 继承 Work 安全策略，但受 Plan 只读门禁交集裁剪 | 项目源码只读；可写 Plan 制品 | 仅允许白名单只读命令，禁写命令 | 仅只读调研型 Subagent | 切换执行须用户明确批准 |
| `Work + Spec（编制阶段）` | 继承 Work 安全策略，但受 Spec 门禁交集裁剪 | 项目源码只读；仅允许写 `openspec/changes/<id>/` | 仅允许只读与 OpenSpec 校验命令 | 仅只读调研/规范评审 Subagent | 冻结规范切入开发须用户明确批准 |
| `Work + Spec（开发/验收阶段）` | 完整生效所选 4 档安全策略 | 按项目与安全策略边界 | 完整受控 | 允许（验证阶段启用反亲和独立验收） | 同标准 Work |
| `Work + Goal` | 4 档均可（推荐 `auto-approve` + 预算上限） | 按项目与安全策略边界 | 完整受控 | 允许（受 Goal 总预算与轮次约束） | 同标准 Work；达软限额/阻塞通知用户 |
| `Work + Swarm` | 4 档均可（推荐 `auto-approve` + 预算与并发泳道上限） | 按项目与安全策略边界；支持分片 `inherit / worktree / clone` 与 `writeScopes` 约束 | 完整受控 | 允许集群批量/分片派发、临时群聊对齐与 Kanban 自主认领（需通过前置依赖校验） | 同标准 Work（Subagent 经父 Agent，仅主协调者上报用户）；黑名单保持底线 |
| `Work + 多子模式叠加`（如 `Goal + Swarm`、`Plan/Spec + Swarm`） | 同上；`Goal`/`Swarm` 叠加 `confirm` 或 `Plan`/`Spec` 时触发阻碍警告 | 取全部已选子模式与当前阶段的权限交集（如 `Plan`/`Spec` 门禁阶段禁写业务源码） | 取交集（门禁阶段限只读/校验命令） | 取交集（`Plan`/`Spec` 门禁阶段仅只读调研/评审 Worker，放行后开放完整 Swarm 写能力） | 同上；受所有已选子模式的前置审批门禁约束 |

### 3.5 工作模式契约

```typescript
type BaseWorkMode = "chat" | "work";
/** Work 可叠加附加子模式；空数组表示标准 Work；"plan" 与 "spec" 互斥不得共存 */
type WorkSubmode = "plan" | "spec" | "goal" | "swarm";

interface ModeCombinationWarning {
  code: "OPEN_SUBMODE_WITH_GATED_SUBMODE" | "OPEN_SUBMODE_WITH_CONFIRM_POLICY";
  severity: "warning";
  involvedSubmodes: WorkSubmode[];
  safetyPolicy: SafetyPolicyLevel;
  message: string;
  recommendation: string;
}

interface ModeValidationResult {
  valid: boolean;
  errors: Array<
    | { code: "SUBMODE_CONFLICT_PLAN_SPEC"; message: string }
    | { code: "CHAT_DISALLOWS_SUBMODES"; message: string }
    | { code: "SWARM_PREREQUISITES_MISSING"; missing: SwarmPrerequisiteCheck["missingRequired"] }
  >;
  warnings: ModeCombinationWarning[];
}

interface SwarmPrerequisiteCheck {
  ready: boolean;
  missingRequired: Array<
    | "WORK_MODE_REQUIRED"
    | "DELEGATION_DISABLED"
    | "INSUFFICIENT_INSTANCE_CAPACITY"
    | "NO_ACTIVE_TEMPLATE"
    | "EPHEMERAL_GROUP_CHAT_UNAVAILABLE"
    | "BUDGET_GUARD_MISSING"
  >;
  optionalCapabilities: {
    gitWorktreeAvailable: boolean;
    monitorModelAvailable: boolean;
  };
}

interface WorkModeConfig {
  baseMode: BaseWorkMode;
  /** baseMode === "work" 时生效；可多选叠加，缺省为 []（标准 Work）；严禁同时包含 "plan" 与 "spec" */
  submodes?: WorkSubmode[];
  /** baseMode === "work" 时必填；未指定时由宿主解析为默认项目 ID */
  projectId?: string;
  /** Chat 模式专属边界 */
  chatScope?: {
    attachedFileRefs: Array<{
      attachmentId: string;
      displayName: string;
      contentRef: string;
      readOnly: true;
    }>;
    agentTempDirRef: string;
    maxTempBytes: number;
  };
  /** Spec 子模式专属配置 */
  specConfig?: {
    format: "openspec/v1";
    changeId: string;
    phase: "authoring" | "validating" | "review" | "implementing" | "verifying" | "archived";
    frozenSpecRevisionId?: string;
  };
  /** Goal 子模式专属配置 */
  goalConfig?: {
    objective: string;
    acceptanceCriteria: string[];
    tokenBudget?: number;
    maxIterations: number;
    maxConsecutiveNoProgress: number;
    softBudgetWarnRatio: number;
    iterationCount: number;
  };
  /** Swarm 子模式专属配置（按需开启） */
  swarmConfig?: {
    enabled: boolean;
    defaultWorkspaceMode: "inherit" | "worktree";
    maxConcurrentPerGroup: number;
    maxChildrenPerGroup: number;
    maxTotalPerGroup: number;
    writeScopeEnforcement: "advisory" | "strict";
    enableStallMonitorWorker: boolean;
    rootGroupConversationId?: string;
  };
}
```

---

## 4. 项目与环境

### 4.1 Project 与 Workspace 的关系

GraphAgent 运行内核（[01](./01_agent-template-and-instance.md)–[05](./05_interception-memory-and-skills.md)）以 `workspaceId` 作为数据、记忆、技能与账本的隔离边界。在产品层：

- **每个 Project 对应一个独立的 `Workspace`**（`purpose: "project"`，`projectId === workspaceId`），承载该项目下的全部 `Work` 任务/Goal、执行图、项目级记忆、技能、白名单配置与运行账本。
- **默认项目（Default Project）**是一个系统自动托管的特殊 Project（`isDefault: true`，默认目录位于 `<userHome>/GraphAgentProjects/default` 或用户自定义默认项目根），当用户在 `Work` 模式下未显式选择项目时自动绑定，消除冷启动门槛。
- **Chat 区域**对应一个独立的系统级对话工作区（`purpose: "conversation"`），不暴露为代码项目；每个 Chat 会话拥有各自隔离的 `agentTempDir`，不与任何 Project 共享目录或项目记忆。

```mermaid
flowchart TD
    APP["GraphAgent 应用 Profile"] --> CHAT_WS["对话空间<br/>purpose = conversation"]
    APP --> PROJ_LIST["项目列表<br/>purpose = project"]
    CHAT_WS --> C1["Chat 会话 A<br/>只读附件 + chat-temp/conv_a"]
    CHAT_WS --> C2["Chat 会话 B<br/>只读附件 + chat-temp/conv_b"]
    PROJ_LIST --> DEF["默认项目（Default Project）<br/>托管目录 · 不支持转为正式项目"]
    PROJ_LIST --> P1["正式项目（支持多目录 / 跨设备绑定）"]
    P1 --> D1["Target A（如本机）<br/>主目录 + 附加目录（Direct / Worktree）"]
    P1 --> D2["Target B（如远程 Worker / SSH / WSL / Docker）<br/>远端目录绑定"]
    D1 --> A1["Agent 1（仅绑定 Target A）"]
    D2 --> A2["Agent 2（仅绑定 Target B）"]
    A1 -.->|"ArtifactRevision 显式交付"| A2
```

### 4.2 项目生命周期与环境模型

| 维度 | 设计规则 |
| --- | --- |
| **身份解耦** | Project 使用不可变 `projectId` 作为主键，展示名称、图标、置顶与分组顺序可变；移动本机目录后可重绑定对应目录路径，不丢失历史任务与记忆。 |
| **单项目多目录与跨设备绑定** | 单个 Project 允许绑定 **1 至多个目录**，可位于同一执行目标（如本机前端仓库 + 后端仓库）或跨多个设备/执行目标（本机 + `ssh` / `wsl` / `docker` / [跨设备自主 Worker](./cross-device-dispatch-design.md)）。每个目录有稳定 `directoryId` 与语义别名 `alias`，以 `(targetId, canonicalRealPath)` 去重。 |
| **环境目标（Target）** | 支持 `local` 以及标准化远程标识（`remote:ssh:<host>:<port>:<user>:<posixPath>`、`remote:wsl:<distro>[:<user>]:<posixPath>`、`remote:docker:<container>:<posixPath>`），并可绑定到受权 Worker 设备的 `ResourceBinding`。 |
| **Git 与 Worktree 模式** | Git 状态探测与隔离按**单个目录（`directoryId`）**独立管理。启动 `Work` 任务时，对应目录可选：<br/>1. `direct`：直接在目录当前工作树执行；<br/>2. `worktree`：基于选定基准分支为该目录创建独立 Git Worktree，允许多任务并行修改互不冲突，任务完成后提供 Diff 检视、合并/创建 PR 与清理入口。非 Git 目录仅支持 `direct`。 |
| **默认项目（Default Project）** | 首次进入 `Work` 且未选项目时自动初始化，仅用于未指定项目时的托管临时工作区；**默认不提供“默认项目转为正式项目”能力**。需要针对正式仓库或目标目录开展长期开发时，新建或选择对应正式项目，避免默认项目历史上下文、运行中进程与相对路径记忆引用在原位迁移中产生状态污染。 |
| **项目级配置继承** | 每个项目可独立配置：默认安全策略、`autoWriteInProject` 开关、默认工作子模式、项目级黑白名单、默认模型策略与预算上限、环境变量模板与初始化脚本（按目录/Target 生效）。项目未配置项回退到全局应用默认设置；安全底线不可低于系统硬约束。 |
| **规范与信任摘要** | 各绑定目录内的 `AGENTS.md`、OpenSpec 主规范目录与项目级自定义 Hook/Skill 均按 `(directoryId, relativePath)` 登记内容摘要（`sha256`）与用户信任状态，并强制校验符号链接/硬链接防逃逸；外部变更后重新校验。兼容指令文件、项目专属 Skill 与项目 MCP 配置沿用同一登记方式，见 [08 提示词系统](./08_prompt-system.md#6-项目指令项目专属-skill-与项目专属-mcp-的加载规则)。 |
| **数据与临时目录隔离** | 项目知识库与运行产物保存在 `<graphAgentDataRoot>/workspaces/<projectId>/`，不污染用户代码仓库（除用户明确选择在仓库内落盘的 OpenSpec 文档与业务代码修改外）；Chat 临时目录位于 `<userDataDir>/chat-temp/<conversationId>/`（默认 `<graphAgentDataRoot>/data/chat-temp/<conversationId>/`），受容量配额限制并在会话删除或过期清理时回收。 |

### 4.3 单项目多目录上下文治理与单 Agent 单 Target 约束

当单个项目绑定多个目录（甚至跨设备目录）时，必须解决**路径歧义、`AGENTS.md` 上下文膨胀、规则作用域冲突**以及**跨设备混用执行环境**四个核心问题：

#### 1. 多目录上下文治理策略

- **主目录（Primary）与附加目录（Additional）分离**：
  - 在同一 `targetId` 下，至多指定一个**主目录（`isPrimary: true`）**作为该 Target 上 Agent 的默认 `cwd` 与相对路径解析基准；其余同 Target 目录登记为**附加目录（`additionalDirectories`）**。
  - 提示词的 `environment` 区块向执行 Agent 注入**当前绑定 `targetId` 下已授权目录的结构化清单**（含 `directoryId`、`alias`、`rootPath`、`isPrimary`、`accessMode`、`gitBranch` 与用途说明），防止模型盲猜路径。
- **规范文件延迟注入（Lazy Injection）与预算上限**：
  - 会话启动时仅预加载当前绑定 `targetId` **主目录根级**已信任的 `AGENTS.md`（单文件 16 KiB、单会话累计 32 KiB 为初始配额，超限截断并提示按需读取；拒绝符号链接与硬链接逃逸）。
  - **附加目录及各子目录的指令文件不在首轮全量拼入提示词**，默认采用**按需延迟注入**；默认只加载 `AGENTS.md`，可选 `CLAUDE.md` / `GEMINI.md` 兼容开关、递归加载开关，以及项目专属 Skill / MCP 的加载与信任门禁见[08 提示词系统](./08_prompt-system.md#6-项目指令项目专属-skill-与项目专属-mcp-的加载规则)。
- **确定性作用域优先级与路径消歧**：
  - 规则优先级为：`宿主策略 > 当前 TaskRevision > 目标子目录指令（层级越深越具体） > 目录根指令 > 当前 Target 主目录根指令`；同目录启用多个指令文件时按 `AGENTS.md`、`CLAUDE.md`、`GEMINI.md` 的顺序取值。附加目录与子目录的指令只在其所属目录内生效；同级不同目录的规范互不覆盖，冲突时显式报错或由调用方澄清。完整的权威顺序见 [08 §6.1](./08_prompt-system.md#61-指令文件加载与兼容开关)。
  - 文件、搜索、Git 与进程工具支持显式传入 `directoryId`（或以规范化绝对路径唯一反查所属 `directoryId`）；未指定 `directoryId` 时相对路径一律仅基于当前 Target 主目录解析。
  - `files_search` / `files_list` 的返回条目强制附带 `directoryId` 与 `relativePath`，避免多个目录下存在同名文件（如多个 `package.json`）造成误改。
  - `autoWriteInProject` 在多目录场景下仅对**当前 Agent 绑定 `targetId` 内且 `accessMode === "read-write"`** 的已登记目录生效。

#### 2. 硬不变量：禁止单个 Agent 同时跨越多设备 / 多 Target 目录

- **单 Agent / 单 Assignment 绑定唯一 `targetId`**：每个运行中的 `AgentInstance` 在承担某个 `Assignment` 时，由调度器固定唯一 `ExecutionPlacement`（即唯一 `targetId` / 设备与 Worker 会话，与[跨设备任务派发设计](./cross-device-dispatch-design.md)一致）。同一 Agent 在同一 Assignment 中可以同时操作**该唯一 `targetId` 下的多个目录**，但**严禁同时操作分布在不同设备或不同 `target`（例如本机 `local` 与 `wsl` / `docker` / `ssh` / 另一台 Worker 设备）的目录**。
- **运行时强制阻断**：若模型在工具调用（文件、搜索、Git、终端或脚本）中引用了归属其他 `targetId` 的 `directoryId` 或路径，Policy Gate 在 `tool-call-before` 阶段直接拒绝并返回 `CROSS_TARGET_ACCESS_DENIED`（标明当前 Agent 绑定的 `targetId` 与目标目录所属 `targetId`）。该拦截属于结构性硬边界，**不允许通过审批或放宽安全策略绕过**，也不得隐式热切换 Agent 所在设备。
- **跨设备/跨 Target 协作路径**：
  - 协调者（Orchestrator）可在只读环境视图中看到项目全部目录的**元信息索引**（`directoryId`、`alias`、`targetId`、`deviceLabel`、用途摘要），用于制定任务分解方案，但自身工具仍受所绑定单一 `targetId` 约束；
  - 需要联合处理跨设备/跨 Target 目录时，协调者必须按 `targetId` 拆分子 `Task` / `Assignment`，分别派发给放置到对应 `targetId` 的不同 Agent 并行或串行执行；
  - 跨设备数据流转统一通过经校验的 `ArtifactRevision` 授权传输与交付回执完成，不共享底层文件系统路径或进程上下文。

### 4.4 项目与环境契约

```typescript
type WorkspacePurpose = "project" | "conversation";

type EnvironmentTarget =
  | { targetId: string; kind: "local"; label: string }
  | { targetId: string; kind: "ssh"; host: string; port: number; username: string; identityKey: string }
  | { targetId: string; kind: "wsl"; distro: string; user?: string; identityKey: string }
  | { targetId: string; kind: "docker"; container: string; identityKey: string }
  | { targetId: string; kind: "worker-device"; deviceId: string; label: string };

interface ProjectDirectoryBinding {
  /** 稳定目录标识；跨设备场景下对应 ResourceBinding.bindingId */
  directoryId: string;
  /** 面向模型与 UI 的可读短别名（项目内唯一，如 frontend / backend / gpu-node） */
  alias: string;
  target: EnvironmentTarget;
  /** 目标执行环境内的规范化根路径；与 targetId 组成唯一键 */
  rootPath: string;
  /** 同一 targetId 下至多一个主目录作为默认 cwd 与首轮 AGENTS.md 预加载源 */
  isPrimaryForTarget: boolean;
  accessMode: "read-write" | "read-only";
  description?: string;
  git?: {
    isGitRepo: boolean;
    defaultBranch?: string;
    defaultIsolationMode: "direct" | "worktree";
    worktreeRootDir?: string;
  };
  environmentSetup?: {
    setupScript?: string;
    envTemplateRefs: string[];
    shellProfileId?: string;
  };
}

interface ProjectRecord {
  projectId: string; // 与运行时 workspaceId 一一对应
  purpose: "project";
  name: string;
  /** 默认项目为 true；系统不提供转为正式项目的迁移入口 */
  isDefault: boolean;
  pinned: boolean;
  archived: boolean;
  /** 单项目支持 1..N 个目录绑定，可覆盖本机多目录与跨设备/多 Target 目录 */
  directories: ProjectDirectoryBinding[];
  defaults: {
    safetyPolicy: WorkSafetyPolicyLevel;
    autoWriteInProject: boolean;
    /** 默认叠加的 Work 子模式集合，空数组为标准 Work；不可同时包含 plan 与 spec */
    workSubmodes: WorkSubmode[];
    defaultModelPolicyRef?: string;
    defaultBudgetPresetId?: string;
  };
  trustedFiles: Array<{
    directoryId: string;
    relativePath: string;
    kind: "agents-md" | "openspec-config" | "project-hook";
    sha256: string;
    trustedAt: string;
  }>;
  createdAt: string;
  updatedAt: string;
}

/** 单个 Assignment 的运行目录绑定：强制锁定唯一 targetId，禁止跨设备/多 Target 混用 */
interface AssignmentTargetBinding {
  assignmentId: string;
  projectId: string;
  /** 本 Assignment 唯一允许访问的执行目标 */
  boundTargetId: string;
  /** 必须全部归属 boundTargetId */
  primaryDirectoryId: string;
  additionalDirectoryIds: string[];
}
```

### 4.5 侧栏与工作台交互要点

向[06 工作台与外部对接](./06_workspace-and-integrations.md)提供以下侧栏与输入栏交互约束：

1. **侧栏三段式结构**（直接承载于应用左侧主侧栏，不在对话页内部重复嵌套会话栏）：
   - **顶区（固定）**：产品品牌、桌面折叠控制与「新建对话」主动作；
   - **中区（可滚动）**：依次展示 **对话（Chat）** 会话列表与 **项目（Projects）** 分组列表。当前 Chat 阶段「项目」分组以占位呈现；Work 模式落地后按置顶项目 → 活跃项目 → 默认项目排列，每个项目可展开其下的 `Work` 任务/Goal（按状态显示执行中、待审批、待验收、已完成角标，支持按分组或时间整理，支持直接点击“+ 新建任务”）；默认项目不提供“转为正式项目”操作按钮。
   - **底区（固定）**：工作台管理菜单与主题/版本脚栏。具体布局与当前改造范围见[正式聊天页与主侧栏改造](../../projects/chat-page-and-sidebar/design.md)。
2. **输入区模式与环境条**：
   - 明确切换 `Chat` / `Work`；
   - `Chat` 模式下**隐藏安全策略选择器**（自动绑定固定受限策略 `chat-restricted`），仅展示附件上传入口与模型选择；
   - `Work` 模式下提供 Project 选择器（默认显示当前项目或“默认项目”）、多目录/Target 摘要入口（可增删目录、指定各 Target 主目录与只读/读写权限）、**可多选叠加的子模式开关**（`Plan`、`Spec`、`Goal`、`Swarm`；全不选为标准 `Work`；`Plan` 与 `Spec` 互斥不可同时勾选；勾选 `Swarm` 时实时展示前置依赖检查状态与并发上限；当 `Goal`/`Swarm` 叠加了 `Plan`/`Spec` 或 `confirm` 安全策略时，在输入区就地展示非阻断黄色阻碍警告与优化建议）、按目录粒度的分支或 `Worktree` 开关，以及**安全策略选择器**（`需要确认` + 项目内自动写入勾选 / `自动审批` / `完全访问` / `安全研究`）。
3. **高危与状态反馈**：
   - 非管理员/非 `root` 点击 `安全研究` 时，弹窗给出明确特权校验失败原因与以管理员/root 重启指引，保持原安全策略不变；
   - 成功启用 `安全研究` 策略后，窗口顶部常驻醒目警示条（标注“特权安全研究策略已启用：已允许越狱技能加载与黑名单人工审批”），并提供一键退出；
   - 审批中心清晰区分“主 Agent 汇总待用户审批（5 分钟倒计时）”与“父 Agent 自主审批历史（60 秒跳级记录）”，避免在多 Agent 并发场景下刷屏干扰用户。

---

## 5. 与既有模块的衔接及待决事项

### 5.1 跨模块衔接

| 关联模块 | 衔接点 |
| --- | --- |
| [01 Agent 模板与实例](./01_agent-template-and-instance.md) | `AgentInstance` 归属 `workspaceId`（即 `projectId` 或 Chat 空间）；`Chat` 模式强制覆盖 `DelegationPolicy.mayDelegate = false`。 |
| [03 Agent Loop、派发与任务执行](./03_agent-loop-dispatch-and-execution.md) | 扩展 Loop Profile 与阶段门禁：支持 `plan`、`spec-authoring`、`spec-verifying` 与 `goal` 持续迭代 Verifier 循环；派发记录保留完整 `delegationChain` 供分级审批路由与逐层重计时；单 Assignment 绑定唯一 `boundTargetId`。 |
| [04 工具调用](./04_tool-execution.md) | 工具目录按 `Chat` / `Work` 及子模式裁剪；`confirm` 模式的 `autoWriteInProject` 仅放行当前绑定 `targetId` 内已授权可写目录的受管文件写工具；跨 Target 目录引用直接拒绝 `CROSS_TARGET_ACCESS_DENIED`；无默认 OS 沙箱约束与 [终端与脚本](./tools/terminal-and-scripts.md)一致。 |
| [05 拦截器、记忆、整理与技能](./05_interception-memory-and-skills.md) | 黑名单硬拦截、确定性风险拦截器与 `auto-approve` 决策模型接入 `tool-call-before` 管线；安全研究策略开放越狱类 Skill/插件加载策略；记忆按 `projectId` 命名空间隔离。 |
| [06 工作台与外部对接](./06_workspace-and-integrations.md) | 侧栏采用 Chat + Projects 分组结构，输入区提供模式、多目录/Target、安全档位与 Worktree 控件，待处理区仅展示主 Agent 上报审批与安全研究黑名单单次审批。 |
| [08 提示词系统](./08_prompt-system.md) | 承接各工作模式（Chat / Work / Plan / Spec / Goal / Swarm）英文默认提示词、精简环境快照与分类能力发现、`AGENTS.md`（及兼容与递归开关）/ 项目 Skill / 项目 MCP 加载，以及模型定向纠偏与专用命令模板。 |
| [Swarm 集群派发优化设计](./swarm-dispatch-optimization.md) | 细化 `Work + Swarm` 子模式的批量分片、并发泳道、Worktree 隔离与写入范围、临时群聊与 Kanban 视图、无轮询汇聚与停滞监控。 |
| [跨设备任务派发设计](./cross-device-dispatch-design.md) | 跨设备项目目录映射为 `ResourceBinding`，多 Target 协作通过按 `targetId` 拆分子任务并经 `ArtifactRevision` 显式交付实现。 |

### 5.2 待决事项

| 事项 | 影响范围 | 解决时点 |
| --- | --- | --- |
| 决策模型（Decision Model）的默认提示模板、结构化输出 schema 与误报/漏报评测集 | `auto-approve` 模式在常见工程命令上的自动通过率与拦截准确率 | 阶段 3.5 拦截器实施前，基于至少 50 条覆盖 Windows PowerShell 与 POSIX 的混合命令样本完成离线评测 |
| OpenSpec 格式校验器采纳外部 CLI 还是内置 TypeScript Schema 校验 | `Work + Spec` 模式的离线可用性与规范版本同步 | 阶段 2.2 / 4.1 落地 `Spec` 子模式前确定，首版建议内置无外部依赖校验器并固定 `openspec/v1` 规则集 |
| 越狱/攻防研究类 Skill 与插件的标识元数据标准（如 `skill.yaml` 中的 `securityClass: "offensive-research"`） | `security-research` 模式的自动加载过滤与退出清理 | 阶段 3.2 技能系统实施前在 Skill metadata schema 中固定字段 |
| 多目录延迟注入 `AGENTS.md` 的单文件与累计预算取值（[08 §6.1](./08_prompt-system.md#61-指令文件加载与兼容开关) 给出的初始值为 16 KiB / 32 KiB） | 多仓库大型项目中的上下文占用控制 | 阶段 2.1 Prompt Composer 实施时结合实测基线确定 |

---

## 6. 验收清单

### 6.1 安全策略验收

- [ ] `Chat` 模式自动绑定固定受限安全策略 `chat-restricted`，界面隐藏安全策略选择器，且后端拒绝任何将 Chat 会话切换到 `Work` 四档安全策略的请求。
- [ ] `confirm` 策略下，当前绑定 `targetId` 内项目只读文件与白名单命令自动放行；项目内文件写入在 `autoWriteInProject=false` 时触发审批，在 `autoWriteInProject=true` 时仅对同 `targetId` 的 `read-write` 登记目录自动放行（项目外写入、只读目录与受保护敏感文件仍触发审批）。
- [ ] `auto-approve` 策略下，普通白名单命令零审批通过；命中风险规则的低风险命令经决策模型返回 `APPROVE` 自动放行并留审计记录；决策模型返回 `DENY` 直接阻断；返回 `ESCALATE` 或超时降级进入审批链。
- [ ] `full-access` 策略下，当前工作模式允许的普通工具与命令免审批执行，但命中内置黑名单（如根目录递归删除、分区 `dd`/格式化、fork bomb、关机命令）仍直接拒绝且不弹出审批入口。
- [ ] 多层 Subagent 触发审批时，审批请求送达派发它的父 Agent 而非直接推送用户；父 Agent 默认审批超时为 60 秒，逐层向上转发时重新开始 60 秒计时；到达顶层用户时审批超时为 5 分钟并重新计时；顶层用户超时未响应以 `APPROVAL_TIMEOUT` 拒绝而不自动放行；父 Agent 挂起或终态时自动上移兜底不产生死锁。
- [ ] 普通用户（非 Windows 管理员 / 非 Linux `root`）尝试切换到 `security-research` 策略时被宿主直接拒绝并返回 `PRIVILEGE_REQUIRED`；以管理员 / `root` 启动后允许切换，自动加载标记为安全研究/越狱类的 Skill 与插件，且黑名单命令转为强制用户单次审批（5 分钟超时、不可由父 Agent 代批、不可加入永久白名单），退出安全研究策略后研究类 Skill 自动卸载。

### 6.2 工作模式验收

- [ ] `Chat` 模式下模型仅可见受限文件工具与联网搜索工具，无法读取用户未传入的宿主文件，可在专属 `agentTempDir` 内读写，且无法调用任何终端工具或派发 Subagent。
- [ ] `Work` 模式未显式选择项目时自动绑定默认项目并正常运行；指定项目后工具与记忆严格限定在该项目命名空间。
- [ ] `Work + Plan` 在用户显式批准计划前禁止修改项目源码或执行写命令；批准切换后进入标准执行并保留计划血缘。
- [ ] `Work + Spec` 在规范编制阶段仅允许编辑变更规范目录，OpenSpec 格式校验不通过时无法提交评审；审批冻结后进入 SDD 开发，验收阶段逐条核对 OpenSpec Requirements 与 Scenarios，全部通过后归档回主规范。
- [ ] `Work + Goal` 在单轮 Turn 结束后按 Verifier 结果自动推进下一轮迭代，并在达标、预算达软/硬限额或连续无进展时正确暂停/汇报，不失控无限空转。
- [ ] `Work + Swarm` 默认关闭，仅在用户按需开启且通过全部必需前置依赖校验（`Work` 模式、委托与多实例配额、临时群聊服务、预算与并发泳道护栏）后激活集群工具与提示词；缺失必需依赖时明确拒绝并提示修复项，非 Git 目录自动回落 `inherit` 而不阻断开启。
- [ ] `Work` 附加子模式支持多选叠加（如 `Goal + Swarm`、`Plan + Swarm`、`Spec + Goal + Swarm`），权限与门禁严格取已选子模式交集；同时选择 `Plan` 与 `Spec` 时前后端均硬拒绝（`SUBMODE_CONFLICT_PLAN_SPEC`）；向 `Goal` / `Swarm` 叠加 `Plan` / `Spec` 或 `confirm`（需要确认）安全策略时允许执行并在选择时展示明确的阻碍警告与建议。

### 6.3 项目与环境验收

- [ ] 侧栏清晰区分 Chat 与 Projects，Project 下聚合关联任务/Goal，支持置顶、归档与快速新建任务；默认项目不提供“转为正式项目”迁移操作。
- [ ] 单个项目可绑定同设备多个目录（主目录 + 附加目录）及跨设备/跨 Target 目录；首轮仅预加载当前 Target 主目录 `AGENTS.md`，访问附加目录或子目录时按需延迟注入已信任规范并校验 symlink/hardlink 防逃逸，搜索结果附带 `directoryId` 消除同名文件歧义。
- [ ] 单个 Agent / Assignment 固定绑定唯一 `boundTargetId`：允许同时访问该 Target 下的多个项目目录，但在尝试访问项目内另一设备/另一 Target 的目录时被运行时直接拒绝（`CROSS_TARGET_ACCESS_DENIED`）；跨设备目录协作必须拆分子任务派发到对应 Target 的 Agent 并通过 `ArtifactRevision` 交付。
- [ ] 本地 Git 目录支持按任务选择 `direct` 或独立 `worktree` 执行，两个并行任务在不同 Worktree 中互不覆盖文件。
- [ ] 不同项目的记忆、技能、白名单配置与任务账本按 `projectId` 严格隔离；Chat 会话间的 `agentTempDir` 相互隔离并支持清理回收。
