# GraphAgent 执行循环（Agent Loop）专项设计

[实施方案](./implementation-plan.md)

## 交接边界

当前 [SingleTurnController](../../../apps/graph-agent/src/server/chat/stream/SingleTurnController.ts) 每轮只调用一次 `executeStep`，传入空的本地工具清单和 `priorContinuation: null`。同一次请求中，上游可以执行多次服务端工具并返回多条响应。遇到待执行的本地函数或 Messages 的 `pause_turn`，当前控制器给出提示并结束本轮。第一批要由宿主判断何时执行工具、重试当前步、进入下一步或结束本轮。

本文将工具结果回填和暂停后继续统称为**同轮推进**。例如，用户只发送一次消息，模型请求工具，宿主回填结果后再次请求模型，两次调用共同更新同一条助手消息。

| 场景 | 身份与处理规则 |
| --- | --- |
| 同轮推进 | 保持 `turnId` 和助手 `messageId`，分配新 `stepId`，递增 `stepIndex`。下一步使用本轮内存中的原生输出和已配对结果。 |
| 宿主重试当前步 | 保留步骤身份和本步输入，递增 `attemptIndex`，产生新模型调用。代理内部的 401 刷新重发只增加传输和刷新计数。 |
| 客户端重复投递 | 同一会话内复用 `clientMessageId` 时返回已接纳的消息和运行身份，不再启动循环。 |
| 用户重新发送并发起新一轮 | 新输入使用新的 `clientMessageId`。当前可使用已保存的公开正文。若需从已结束轮次的原生档案重建上下文，属于消息层[第二批的跨轮历史续写](../message-persistence-and-translation/implementation-plan.md#第二批-中断恢复与历史续写)。 |

## Chat 宿主循环

[消息执行端口](../../../apps/graph-agent/src/server/chat/ports/stream.ts)已经支持单次调用。宿主负责选择下一动作。一次接纳只注册一个运行，首次请求从 `stepIndex = 0`、`attemptIndex = 1` 开始。每次调用重新准备绑定、权限和有效工具，提示词组合与派发共用这份清单。Chat 保持无项目绑定，不开放本地终端、Git 和委托。

历史输入排除正在生成的助手消息。宿主从 `StepExecutionOutcome` 读取状态和停止原因，核对绑定指纹后，将本轮原生项通过 `priorContinuation` 传到下一步。绑定变化或材料不足时停止，不从公开消息补造原生项。

- 服务端工具只更新展示段。没有待处理调用或暂停信号时，最终回复结束本轮。
- 本地工具只派发参数完整且权限有效的请求。用工具调用 ID 配对，按原调用顺序提交 `pairedToolResults`，模型调用 ID 单独用于结算。
- Messages 的 `pause_turn` 与 `requiresPauseTurnContinuation` 同时成立时，下一步原样携带暂停的助手消息，不添加用户输入或工具结果。

在请求和派发前检查取消、权限和限额。步骤边界记录已消费输入、待处理调用和停止原因。效果未知的工具留待核对。每次调用独立结算，整轮结束时排空有序提交队列，用最新修订、消息段和累计用量封存一次，再发布终态并关闭运行。

## 标准 Work 接入

标准 Work 提供项目、单一执行目标和生效策略后复用宿主循环。任务交付、预算结算和跨设备执行由各自功能接入。完整执行语义见 [Agent Loop](../../graph-agent/design/03_agent-loop-dispatch-and-execution.md#4-agent-loop)与[工具派发](../../graph-agent/design/04_tool-execution.md#2-执行事实与协议投影)。
