# GraphAgent 执行循环（Agent Loop）实施方案

[场景导读](./README.md) · [用户故事](./requirements.md) · [专项设计](./design.md) · [跨专项依赖](../README.md#跨专项依赖)

**第一批前置条件已满足，Agent Loop 两批均待实施。** [消息持久化与双向协议翻译第一批](../message-persistence-and-translation/implementation-plan.md#第一批验收与-agent-loop-交接)已验收。执行语义见 [03 Agent Loop](../../graph-agent/design/03_agent-loop-dispatch-and-execution.md#4-agent-loop)，工具归属见 [04 工具调用](../../graph-agent/design/04_tool-execution.md#2-执行事实与协议投影)。

## 第一批 Work 模式实现前

复用已交付的[服务端工具单轮接入](../server-tool-calling/implementation-plan.md#tools-4)与[单轮提示词适配](../prompt-system/implementation-plan.md#prompt-12)。第一批依赖内存中的步骤结果，不要求读取历史原生对象或实现进程重启恢复。

<a id="loop-11"></a>

### LOOP-1.1　一次发送只启动一轮，停止后不再追加请求

先证明宿主能独立控制运行。用可控替身覆盖成功、取消、重投和可重试失败，使提示词和工具接入都能复用同一套步骤边界。 [设计依据](./design.md#步骤结束时如何选择下一动作)

1. 按[执行契约](../../graph-agent/design/03_agent-loop-dispatch-and-execution.md#45-执行契约)建立 Chat 执行上下文、输入记录和 `LoopPosition`。复用 [IConversationStore.acceptTurn](../../../apps/graph-agent/src/server/chat/ports/store.ts) 的去重与活跃运行检查。一次接纳只创建一对用户和助手消息，以 `turnId` 作为 `runId`，在 [IRunStreamHub](../../../apps/graph-agent/src/server/chat/ports/stream.ts) 注册一次运行。后续步骤不再接纳输入或创建助手占位。
2. 按[正常执行路径](../../graph-agent/design/03_agent-loop-dispatch-and-execution.md#41-正常执行路径)编排上下文组合、请求准备、模型调用、工具批次与步骤结束。首步 `stepIndex = 0`，每步从 `attemptIndex = 1` 开始。一次 `ITranslationExecutor.executeStep` 负责一次逻辑模型调用（`CallAttempt`）的协议转换、流式更新、归档与调用结算。宿主根据结果决定下一动作。
3. 每次请求和派发前检查取消、授权与剩余限额。在步骤边界按[停止条件](../../graph-agent/design/03_agent-loop-dispatch-and-execution.md#43-结束循环上限与错误)检查步数、尝试次数与无进展上限。将已消费输入、待处理工具调用 ID、提示词快照引用及停止原因写入 `LoopCheckpoint`，供后续[恢复](../../graph-agent/design/03_agent-loop-dispatch-and-execution.md#46-执行日志与恢复)核对。
4. 将现有控制器的收尾逻辑移到整轮结束处。等待有序提交队列排空，按最新修订、完整消息段和本轮累计用量调用一次 `finalizeRun`，发布 `message-finalized` 后调用 `completeRun`。中间步骤只结算调用，不能提前封存消息或追加单轮结束提示。
5. 在 `apps/graph-agent/test/` 用可控的模型执行替身和工具回执驱动宿主循环。[已有消息层离线用例](../../../apps/graph-agent/test/chat/stream-executor.test.ts)手动串联多次调用，本阶段由宿主自动选择下一动作。

**验收条件**

- [ ] 无输入时没有模型请求。重复投递同一输入只产生一个 Turn。普通完整回复结束该轮。宿主重试保留步骤身份和已用次数，调用独立结算。
- [ ] 模型流中断时保留已知结果，未闭合的工具参数不派发。效果未知的调用停在待核对状态，不自动重发。
- [ ] 取消或触及上限后不再请求模型或派发工具，迟到的回执仍关联原调用，不能重新启动循环。整轮仅封存一次，累计用量不重复也不被最后一次调用覆盖。

<a id="loop-12"></a>

### LOOP-1.2　在同一条回复中安全地继续回答

用户不必重新发送中间结果。先用给定的下一步材料核对 Chat 接线、绑定和权限，真实的工具选择分支由 LOOP-1.3 覆盖。 [设计依据](./design.md#chat-宿主循环)

依赖 LOOP-1.1，与 [PROMPT-1.3](../prompt-system/implementation-plan.md#prompt-13)联调。Web 与 Electron 已共用[产品服务与传输](../../architecture.md#21-产品-service-与共享传输)。在[服务端组合入口](../../../apps/graph-agent/src/server/services.ts)接入循环，保持现有消息发送、订阅和显式停止契约。

1. 扩展[请求准备](../../../apps/graph-agent/src/server/chat/service.ts)中当前为空的本地工具候选。每次宿主调用都重新核验绑定、权限和工具冲突，生成一次性准备上下文。提示词、`StepExecutionInput.localTools` 与派发校验共用过滤后的清单。按调用关联提示词快照，重试不复用已消费的 `prepareId`。
2. 按[执行端口](../../../apps/graph-agent/src/server/chat/ports/stream.ts)组装 `StepExecutionInput`。`historyMessages` 只取获准的历史与本轮用户输入，排除当前助手占位及其分段。宿主保留本轮原生项的顺序、调用 ID、签名与加密块，核对 `continuationState.bindingFingerprint` 与当前绑定后，经 `priorContinuation` 传入下一步。缺少必需材料或绑定不匹配时停止推进，不从界面文本或历史档案补造。
3. 先检查 `StepExecutionOutcome.status` 和停止原因，再根据 `pendingLocalToolCalls` 与 `requiresPauseTurnContinuation` 判断是否有待处理工作。仅在有效调用完成并获准继续时进入下一步。用最新持久化消息段与修订衔接步骤，保留工具状态与已冻结的计时。公开投影只供展示。

**验收条件**

- [ ] 仅有服务端工具结果时保留可展示内容。已返回最终答案且没有待处理调用或暂停信号时不追加请求。正文中的模拟调用不能启动下一步。
- [ ] 每次宿主调用独立准备。前端自行补入的历史或工具结果不能进入请求。关闭历史原生对象读取后仍能完成同轮推进，绑定不匹配时不发送旧材料。
- [ ] Chat 在所有步骤中保持无项目绑定，不能获得本地终端、Git 或委托权限。上游执行的工具不受本地模式工具集限制。

<a id="joint-chat"></a>

**与 PROMPT-1.3 联合验收**

- [ ] 固定绑定，首步返回一项本地请求，宿主收到配对结果后只发起一次下一步请求。检查实际出站内容，工具结果只出现一次，提示词快照指向本次准备，页面始终只有原来的一条助手回复。
- [ ] 让必需上下文超出窗口。组合器返回 `context-insufficient` 后，宿主不再请求上游，保留前一步内容并向用户说明停止原因。

<a id="loop-13"></a>

### LOOP-1.3　混合工具只执行一次，暂停后继续原回复

依赖 LOOP-1.2 与逐步提示词联调完成。用户应能看到每次工具活动及最终答复，供应商已经执行的请求不再交给本地。 [设计依据](./design.md#步骤结束时如何选择下一动作)

1. 按[工具派发与结果配对](../../graph-agent/design/04_tool-execution.md#2-执行事实与协议投影)区分供应商已执行项与本地请求。只派发本步有效清单中参数完整、通过 schema 与当前权限校验的本地调用。按工具调用 ID 配对，按原调用顺序将结果写入下一步的 `pairedToolResults`。`StepExecutionOutcome.callId` 标识模型调用，不能用作工具结果的配对键。
2. 按工具调用 ID 更新原有本地工具段，经 `commitSegmentSnapshot` 有序提交，再由 `IRunStreamHub` 广播公开状态。用 Messages 和 Responses 的离线样例验证以下分支。本地调用使用测试替身，预算限制由测试输入模拟。

**验收条件**

- [ ] 服务端工具成功、失败或重复发送流式事件时，同名或映射命中的本地工具执行次数均为零，其他获准调用正常配对。
- [ ] Responses 同时返回搜索结果和本地函数请求时，保留本轮上游原生项，只回填本地结果。两个本地调用逆序完成时仍各自对应原调用 ID。
- [ ] 支持暂停后继续的 Messages 绑定返回 `pause_turn` 且 `requiresPauseTurnContinuation = true` 时，将暂停的 assistant 消息原样传给同轮下一步，不创建新用户消息或伪造工具结果。取消、步数达到上限或预算耗尽时停止推进。

新增工具随各自功能接入有效目录和派发表。

<a id="loop-2"></a>

## LOOP-2　在指定项目和目标内完成一轮工作

第二批依赖 LOOP-1.3 和标准 Work，联合 [PROMPT-2](../prompt-system/implementation-plan.md#prompt-2) 验收上下文隔离。 [设计依据](./design.md#标准-work-接入)

[标准 Work](../../graph-agent/design/07_modes-and-environment.md#33-work-工作模式与可叠加附加子模式)能提供项目、执行目标和生效策略后，复用首批循环执行绑定到单一目标的工作，保持 Work 与 Chat 的上下文和权限隔离。

1. 由 Work 入口提供项目、目标和生效策略，每次派发前核对授权。与 [PROMPT-2](../prompt-system/implementation-plan.md#prompt-2) 共用同一份目标信息。
2. 在同一宿主交替运行 Work 和 Chat，核对请求、工具目录与取消作用域。

**验收条件**

- [ ] 绑定单一执行目标后，只有该目标获准的调用可派发。收回授权后不再启动新的工具或模型请求。
- [ ] 从 Work 回到 Chat，后续 Chat 请求没有项目指令、工作目录和 Work 专有工具。结束当前回复不改变任务交付状态。

**后续接入**

- 任务归属、派发和交付验收随任务系统落地，模型回复结束只表示当前 turn 结束。
- 预算预留、结算与软限额收尾随预算系统落地。
- 子模式、子 Agent、跨设备执行与模型热切换随各自功能接入循环。
