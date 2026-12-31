# 全仓库专项索引

新专项按[编写指引](../documentation-guide.md#3-确定专项边界与设计内容)在本目录下建立 `<topic>/design.md` 和 `<topic>/implementation-plan.md`。围绕用户故事组织阶段和验收，同一交付目标只登记一次。下表收录 GraphAgent 执行循环相关专项及档位漂移评审，其余专项可从[共享资料](../common/README.md)、[GraphAgent](../graph-agent/README.md)和 [PolyQuota](../polyquota/README.md) 查找。

## 专项入口

| 专项 | 主责与涉及领域 | 交付范围 |
| --- | --- | --- |
| [消息持久化与双向协议翻译](./message-persistence-and-translation/implementation-plan.md) | GraphAgent、Core 协议 | 消息存储、单步执行与调用结算，后续恢复和会话管理 |
| [服务端工具调用](./server-tool-calling/implementation-plan.md) | GraphAgent、Core Provider | 配置、解析与单轮 Chat 接入 |
| [提示词系统](./prompt-system/implementation-plan.md) | GraphAgent | 提示词组合、单轮 Chat、逐步上下文与标准 Work |
| [Agent Loop](./agent-loop/README.md) | GraphAgent | 受限 Chat 宿主循环与标准 Work 接入 |
| [2026-10 供应商档位漂移与包结构排查](./2026-10-drift-review/README.md) | Core Provider、契约、PolyQuota | 已归档。后续确认与处置见[档位变动日志](../logs/tier-drift-log/README.md) |

## 跨专项依赖

[从一条 Chat 消息看四个专项如何协作](./agent-loop/README.md)。当前可先做 LOOP-1.1。下表按可交接的能力排序，阶段内任务和勾选状态由各自实施计划维护。

| 关系 | 工作阶段 | 输入、交付与验收归属 |
| --- | --- | --- |
| 已交付的输入 | [MSG-1](./message-persistence-and-translation/implementation-plan.md#第一批验收与-agent-loop-交接)、[TOOLS-4](./server-tool-calling/implementation-plan.md#tools-4)、[PROMPT-1.2](./prompt-system/implementation-plan.md#prompt-12) | 消息层能接纳、执行和封存。工具解析提供当次有效清单，单轮提示词据此生成指导。三者已能运行单轮 Chat |
| 前置依赖 | [LOOP-1.1](./agent-loop/implementation-plan.md#loop-11) | 用消息执行端口和替身先完成宿主决策、取消与单次封存。无需等待跨轮历史恢复或真实本地工具 |
| 可并行开发 | [PROMPT-1.3](./prompt-system/implementation-plan.md#prompt-13) 与 [LOOP-1.2](./agent-loop/implementation-plan.md#loop-12) | 都从 LOOP-1.1 的步骤边界出发。提示词负责裁剪、配对完整性与快照，Loop 负责绑定核对、准备与停止 |
| 联合交付 | [LOOP-1.2](./agent-loop/implementation-plan.md#joint-chat) | 在此勾选跨专项验收。分别验证下一步只收到一份工具结果，以及容量不足时没有下一次上游调用 |
| 联调后续 | [LOOP-1.3](./agent-loop/implementation-plan.md#loop-13) | 用 Responses 混合工具与 Messages 暂停样例验收派发和同轮推进。完成后仍需分别核对[产品步骤 2.1](../graph-agent/roadmap.md#步骤-21-基础-agent-loop-与文件终端工具)的真实工具、预算和重启安全 |
| 独立排期 | [MSG-2](./message-persistence-and-translation/implementation-plan.md#msg-2) 至 [MSG-5](./message-persistence-and-translation/implementation-plan.md#msg-5) | 均以 MSG-1 为基础。恢复、媒体、留存与目录切换分别验收，不以 Loop 交付为启动条件 |

## 待承接事项

| 触发功能 | 需要同步完成的事项 | 来源与承接位置 |
| --- | --- | --- |
| 标准 Work 提供项目、执行目标与生效策略 | 按目标装配上下文和工具，联合验收 Work 与 Chat 隔离 | [PROMPT-2](./prompt-system/implementation-plan.md#prompt-2) 负责指令，[LOOP-2](./agent-loop/implementation-plan.md#loop-2) 负责联合验收 |
| 新增文件、终端等本地工具 | 接入授权、同名过滤、提示词指导、派发及回执。真实副作用还要覆盖重启后核对 | [混合派发](./agent-loop/implementation-plan.md#loop-13)与[恢复](./message-persistence-and-translation/implementation-plan.md#msg-2)提供边界，各工具专项承接 |
| 预算与账本 | 区分上游报告次数、调用用量与金额，接入预留、结算和额度耗尽后的停止 | [单轮工具](./server-tool-calling/implementation-plan.md#tools-4)与[宿主控制](./agent-loop/implementation-plan.md#loop-11)提供输入，预算专项承接 |
| 项目 Skill、MCP、记忆及子模式 | 只向获准请求注入能力指导，并核对上下文预算 | [Work 提示词](./prompt-system/implementation-plan.md#prompt-2)提供组合能力，各功能专项承接 |
