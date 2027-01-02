# 全仓库专项索引

新专项按[编写指引](../documentation-guide.md#3-确定专项边界与设计内容)在本目录下建立 `<topic>/design.md` 和 `<topic>/implementation-plan.md`。围绕用户故事组织阶段和验收，同一交付目标只登记一次。下表收录 GraphAgent 执行循环相关专项及档位漂移评审，其余专项可从[共享资料](../common/README.md)、[GraphAgent](../graph-agent/README.md)和 [PolyQuota](../polyquota/README.md) 查找。

## 专项入口

| 专项 | 主责与涉及领域 | 交付范围 |
| --- | --- | --- |
| [消息持久化与双向协议翻译](./message-persistence-and-translation/implementation-plan.md) | GraphAgent、Core 协议 | 消息存储、单步执行与调用结算，后续恢复和会话管理 |
| [服务端工具调用](./server-tool-calling/implementation-plan.md) | GraphAgent、Core Provider | 配置、解析与单轮 Chat 接入 |
| [提示词系统](./prompt-system/implementation-plan.md) | GraphAgent | 提示词组合、单轮 Chat、逐步上下文与标准 Work |
| [核心文件工具](./core-file-tools/implementation-plan.md) | GraphAgent 工具运行时 | 最小本地工具运行时与 4 个核心文件工具（`files_list`/`files_read`/`files_write`/`files_edit`），支撑第一批真实闭环验证 |
| [Agent Loop](./agent-loop/README.md) | GraphAgent | 受限 Chat 宿主循环（含分模式迭代上限与核心文件工具闭环）与标准 Work 接入 |
| [正式聊天页、主侧栏与会话用量](./chat-page-and-sidebar/implementation-plan.md) | GraphAgent 前后端、`shared-ui` | [需求清单](./chat-page-and-sidebar/requirements.md) · 已交付正式聊天页转正与三段式 Harness 主侧栏；追加输入区上下文占用 Mini 环形图、压缩次数及会话累计 Token/花费 Popover |
| [2026-10 供应商档位漂移与包结构排查](./2026-10-drift-review/README.md) | Core Provider、契约、PolyQuota | 已归档。后续确认与处置见[档位变动日志](../logs/tier-drift-log/README.md) |

## 跨专项依赖

[从一条 Chat 消息看五个专项如何协作](./agent-loop/README.md)。当前可并行开展 LOOP-1.1 与 CFILE-1。下表按可交接的能力排序，阶段内任务和勾选状态由各自实施计划维护。

| 关系 | 工作阶段 | 输入、交付与验收归属 |
| --- | --- | --- |
| 已交付的输入 | [MSG-1](./message-persistence-and-translation/implementation-plan.md#第一批验收与-agent-loop-交接)、[TOOLS-4](./server-tool-calling/implementation-plan.md#tools-4)、[PROMPT-1.2](./prompt-system/implementation-plan.md#prompt-12) | 消息层能接纳、执行和封存。工具解析提供当次有效清单，单轮提示词据此生成指导。三者已能运行单轮 Chat |
| 前置并行 | [LOOP-1.1](./agent-loop/implementation-plan.md#loop-11) 与 [CFILE-1](./core-file-tools/implementation-plan.md#cfile-1) / [CFILE-2](./core-file-tools/implementation-plan.md#cfile-2) | LOOP-1.1 用离线替身完成宿主循环、分模式迭代上限（`chat` 默认 32 步、`work` 默认 128 步，工具调用保底 512 次）、受控重试、取消与单次封存；CFILE-1/2 并行交付本地工具运行时（固定并发 4）、路径合法性校验与安全策略解耦及 4 个核心文件工具 |
| 可并行开发 | [PROMPT-1.3](./prompt-system/implementation-plan.md#prompt-13) 与 [LOOP-1.2](./agent-loop/implementation-plan.md#loop-12) | 都从 LOOP-1.1 的步骤边界出发。提示词负责裁剪、配对完整性与快照，Loop 负责逐步独立准备、绑定指纹核对与停止 |
| 联合交付 | [LOOP-1.2](./agent-loop/implementation-plan.md#joint-chat) | 在此勾选跨专项验收。分别验证下一步只收到一份工具结果，以及容量不足时没有下一次上游调用 |
| 联调与真实闭环 | [LOOP-1.3](./agent-loop/implementation-plan.md#loop-13) 与 [CFILE-3](./core-file-tools/implementation-plan.md#cfile-3) | 用 Responses 混合工具、Messages `pause_turn` 离线样例以及受限 Chat `agentTempDir` 下的真实核心文件工具验收同轮推进。完成后仍需分别核对[产品步骤 2.1](../graph-agent/roadmap.md#步骤-21-基础-agent-loop-与文件终端工具)的标准 Work、高级文件与终端工具、预算和重启安全 |
| 独立排期 | [MSG-2](./message-persistence-and-translation/implementation-plan.md#msg-2) 至 [MSG-5](./message-persistence-and-translation/implementation-plan.md#msg-5) | 均以 MSG-1 为基础。恢复、媒体、留存与目录切换分别验收，不以 Loop 交付为启动条件 |

## 待承接事项

| 触发功能 | 需要同步完成的事项 | 来源与承接位置 |
| --- | --- | --- |
| 标准 Work 提供项目、执行目标与生效策略 | 切换 `work` 迭代上限（默认 128 步）与 Work 四档文件安全策略（含 `full-access` 放行合法高风险路径），按工具类型细化并行并发上限，按目标装配上下文和工具，联合验收 Work 与 Chat 隔离 | [PROMPT-2](./prompt-system/implementation-plan.md#prompt-2) 负责指令，[LOOP-2](./agent-loop/implementation-plan.md#loop-2) 负责联合验收 |
| 循环输出与重复相同工具调用检测 | 接入 `LoopGuard` 步骤守卫扩展点，检测退化循环输出与重复相同工具调用（含连续无进展熔断），发现异常时提前停止 | [宿主循环](./agent-loop/design.md#32-分模式迭代上限工具并发上限与后续守卫扩展点)预留接口，后续稳定性/防失控专项承接 |
| 高级文件管理与终端、Git、网页等其余工具 | 复用 `LocalToolRegistry` 与 `LocalToolDispatcher`，接入 `files_search`/`prepare`/`apply`/`diff`/`merge`、`result_read`、终端与脚本、Git、网页及媒体工具；真实副作用同步覆盖重启后核对 | [核心文件工具](./core-file-tools/implementation-plan.md)、[混合派发](./agent-loop/implementation-plan.md#loop-13)与[恢复](./message-persistence-and-translation/implementation-plan.md#msg-2)提供边界，各工具专项承接 |
| 预算与账本 | 区分上游报告次数、调用用量与金额，接入预留、结算和额度耗尽后的停止 | [单轮工具](./server-tool-calling/implementation-plan.md#tools-4)与[宿主控制](./agent-loop/implementation-plan.md#loop-11)提供输入，预算专项承接 |
| 项目 Skill、MCP、记忆及子模式 | 只向获准请求注入能力指导，并核对上下文预算 | [Work 提示词](./prompt-system/implementation-plan.md#prompt-2)提供组合能力，各功能专项承接 |
| 主侧栏会话管理增强与项目任务树 | [MSG-4](./message-persistence-and-translation/implementation-plan.md#msg-4) 的会话筛选、未读角标、归档/解档与清理直接扩展主侧栏 `SidebarConversationList.vue`；Work 上线时以真实项目与 Goal/Task 树替换 `SidebarProjectsPlaceholder.vue` | [正式聊天页与主侧栏改造](./chat-page-and-sidebar/design.md#5-跨专项衔接与约束)提供布局容器与根级工作区状态 |
