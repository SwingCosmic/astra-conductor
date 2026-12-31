# GraphAgent 执行循环（Agent Loop）专项设计

用户只发一条消息。宿主要根据每次模型调用的结果，决定何时等待工具、再次请求模型或结束回复。第一批在受限 Chat 内建立这一能力，第二批再接入具备项目与执行目标的标准 Work。

| 属性 | 内容 |
| --- | --- |
| 类型与主责 | 执行机制改造 · GraphAgent Chat |
| 需求来源 | 从需求拆解 · [用户故事与边界](./requirements.md) |
| 涉及产品与模块 | GraphAgent Web 与 Electron · Chat 服务、消息执行端口、提示词和工具派发 |
| 关联领域与产品阶段 | [执行契约](../../graph-agent/design/03_agent-loop-dispatch-and-execution.md#45-执行契约) · [工具调用](../../graph-agent/design/04_tool-execution.md#2-执行事实与协议投影) · [路线图 2.1](../../graph-agent/roadmap.md#步骤-21-基础-agent-loop-与文件终端工具) |
| 实施入口 | [阶段与验收](./implementation-plan.md) · [跨专项依赖](../README.md#跨专项依赖) |

## 影响范围

| 领域与入口 | 处理方式 | 本次责任 |
| --- | --- | --- |
| [Chat 控制器](../../../apps/graph-agent/src/server/chat/stream/SingleTurnController.ts) | 修改 | 把单次调用后的收尾移到整轮结束，控制下一动作和取消 |
| [消息层](../message-persistence-and-translation/design.md#一次调用如何交给宿主) | 复用 | 提供接纳、单步调用、持久化修订与封存，运行身份始终不变 |
| [工具清单](../../../apps/graph-agent/src/server/chat/server-tools.ts) | 扩展输入 | 提供本地候选，只派发本步保留的调用 |
| [提示词组合](../prompt-system/design.md#每次请求的输入边界) | 联合实施 | 按调用组合、裁剪并关联快照，无法容纳时停止出站 |
| [内置 IM](../../../apps/graph-agent/ui/src/components/test-chat/use-chat-session.ts) | 回归 | 保持发送、订阅与停止入口，核对多步骤只更新一条回复 |

## 交接边界

当前 [SingleTurnController](../../../apps/graph-agent/src/server/chat/stream/SingleTurnController.ts) 每轮只调用一次 `executeStep`，传入空的本地工具清单和 `priorContinuation: null`。同一次请求中，上游可以执行多次服务端工具并返回多条响应。遇到待执行的本地函数或 Messages 的 `pause_turn`，当前控制器给出提示并结束本轮。第一批要由宿主判断何时执行工具、重试当前步、进入下一步或结束本轮。

本文将工具结果回填和暂停后继续统称为**同轮推进**。例如，用户只发送一次消息，模型请求工具，宿主回填结果后再次请求模型，两次调用共同更新同一条助手消息。

| 场景 | 身份与处理规则 |
| --- | --- |
| 同轮推进 | 保持 `turnId` 和助手 `messageId`，分配新 `stepId`，递增 `stepIndex`。下一步使用本轮内存中的原生输出和已配对结果。 |
| 宿主重试当前步 | 保留步骤身份和本步输入，递增 `attemptIndex`，产生新模型调用。代理内部的 401 刷新重发只增加传输和刷新计数。 |
| 客户端重复投递 | 同一会话内复用 `clientMessageId` 时返回已接纳的消息和运行身份，不再启动循环。 |
| 用户重新发送并发起新一轮 | 新输入使用新的 `clientMessageId`。当前可使用已保存的公开正文。若需从已结束轮次的原生档案重建上下文，属于消息层[第二批的跨轮历史续写](../message-persistence-and-translation/implementation-plan.md#msg-2)。 |

## Chat 宿主循环

[消息执行端口](../../../apps/graph-agent/src/server/chat/ports/stream.ts)已经支持单次调用。宿主负责选择下一动作。一次接纳只注册一个运行，首次请求从 `stepIndex = 0`、`attemptIndex = 1` 开始。每次调用重新准备绑定、权限和有效工具，提示词组合与派发共用这份清单。Chat 保持无项目绑定，不开放本地终端、Git 和委托。

历史输入排除正在生成的助手消息。宿主从 `StepExecutionOutcome` 读取状态和停止原因，核对绑定指纹后，将本轮原生项通过 `priorContinuation` 传到下一步。绑定变化或材料不足时停止，不从公开消息补造原生项。

- 服务端工具只更新展示段。没有待处理调用或暂停信号时，最终回复结束本轮。
- 本地工具只派发参数完整且权限有效的请求。用工具调用 ID 配对，按原调用顺序提交 `pairedToolResults`，模型调用 ID 单独用于结算。
- Messages 的 `pause_turn` 与 `requiresPauseTurnContinuation` 同时成立时，下一步原样携带暂停的助手消息，不添加用户输入或工具结果。

在请求和派发前检查取消、权限和限额。步骤边界记录已消费输入、待处理调用和停止原因。效果未知的工具留待核对。每次调用独立结算，整轮结束时排空有序提交队列，用最新修订、消息段和累计用量封存一次，再发布终态并关闭运行。

### 两次模型调用如何更新一条回复

以下展示本地工具正常完成的路径。每次调用分别结算，宿主只在不再继续时封存整轮。

```mermaid
sequenceDiagram
    participant H as Chat 宿主
    participant S as 消息仓储
    participant P as 工具解析与提示词组合
    participant E as 翻译执行器
    participant F as 本地工具
    H->>S: 接纳用户输入
    S-->>H: 返回运行与助手消息身份
    H->>P: 准备首步绑定和有效清单
    P-->>H: 返回一次性准备结果
    H->>E: 执行首步
    E->>S: 提交消息段并结算首次调用
    E-->>H: 返回待派发项与本轮原生输出
    H->>F: 校验后按工具调用 ID 派发
    F-->>H: 返回配对结果
    H->>S: 有序提交工具段状态
    H->>P: 重新准备并核对上下文容量
    P-->>H: 返回下一步准备结果
    H->>E: 传入原生输出与配对结果
    E->>S: 追加正文并结算第二次调用
    E-->>H: 返回最终答复状态
    H->>S: 排空提交队列后封存同一助手消息
```

## 步骤结束时如何选择下一动作

宿主先处理取消、失败和安全限制，再检查工具与暂停信号。单次调用成功只说明可以检查下一动作。以下以 [LOOP-1.1](./implementation-plan.md#loop-11) 建立的循环为起点。

| 观察到的情况 | 宿主动作 | 需要保留的事实 |
| --- | --- | --- |
| 已取消、权限失效、耗尽限额或无进展超限 | 停止新请求和派发，收尾 | 停止原因、已消耗用量、待核对调用 |
| 流中断或参数未闭合 | 不派发残缺调用。只有重试规则允许且无重复副作用风险时才重试 | 同一步输入，新的尝试与模型调用身份 |
| 上游已执行工具并给出答案，无本地工作或暂停 | 直接结束 | 上游原生结果、公开段和累计用量 |
| 有获准的本地调用 | 等本批结果配对完成，再检查下一步条件 | 原生项与工具 ID，迟到回执只关联原调用 |
| 上游明确暂停且绑定支持继续 | 保留暂停消息，重新准备下一步 | 原始消息块及顺序，不伪造本地回执 |

例如首步返回搜索结果和函数 A、B。B 先结束就先更新 B 的展示段，下一步仍以 A、B 的顺序回填。搜索属于原生输出，不再作为第三个本地结果提交。若重试发生在第二步，`stepIndex` 保持 1，`attemptIndex` 从 1 增为 2。三个模型调用分别结算，助手消息只封存一次。

[检查点与恢复](../../graph-agent/design/03_agent-loop-dispatch-and-execution.md#46-执行日志与恢复)在首批只覆盖步骤边界信息。进程重启后的效果核对与历史材料读取不属于这次自动推进。

## 标准 Work 接入

标准 Work 提供项目、单一执行目标和生效策略后复用宿主循环。任务交付、预算结算和跨设备执行由各自功能接入。完整执行语义见 [Agent Loop](../../graph-agent/design/03_agent-loop-dispatch-and-execution.md#4-agent-loop)与[工具派发](../../graph-agent/design/04_tool-execution.md#2-执行事实与协议投影)。
