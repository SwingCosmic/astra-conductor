# GraphAgent 执行循环（Agent Loop）实施方案

**两批均待实施。** 当前 [Chat 服务](../../../apps/graph-agent/src/server/chat/service.ts)准备一次请求，[前端](../../../apps/graph-agent/ui/src/services/native-chat-body.ts)写入本轮用户文本并[读取原生响应](../../../apps/graph-agent/ui/src/services/native-chat-reply.ts)。第一批建立宿主执行循环，用受限 Chat 验证多步续写。第二批在标准 Work 可用后接入项目上下文。执行语义见 [03 Agent Loop](../design/03_agent-loop-dispatch-and-execution.md#4-agent-loop)，工具归属见 [04 工具调用](../design/04_tool-execution.md#2-执行事实与协议投影)。

## 第一批 Work 模式实现前

执行框架可与[提示词框架](../prompt-system/implementation-plan.md#阶段一-搭建提示词框架)并行开发。先在一个用户输入触发的 turn 内跑通多个 step，使用离线模型响应和测试工具验证循环。真实 Chat 联调依赖[服务端工具单轮接入](../server-tool-calling/implementation-plan.md#chat-单轮接入)和[单轮提示词适配](../prompt-system/implementation-plan.md#阶段二-适配单轮-chat-与环境快照)。

### 阶段一 搭建宿主执行框架

1. 在 GraphAgent 服务端按[执行契约](../design/03_agent-loop-dispatch-and-execution.md#45-执行契约)建立 Chat 执行上下文、输入记录和 `LoopPosition`。区分一次输入触发的 `Turn`、一次响应及其工具批次组成的 `Step`、一次实际模型请求 `CallAttempt`。同一输入只领取一次。
2. 按[正常执行路径](../design/03_agent-loop-dispatch-and-execution.md#41-正常执行路径)串联输入领取、上下文组合、请求准备、响应归档、工具派发和步骤结束。由宿主决定继续、等待或结束，通过接口取得模型事件、提示词组合结果、工具执行结果和继续执行的许可。
3. 在步骤边界按[停止条件](../design/03_agent-loop-dispatch-and-execution.md#43-结束循环上限与错误)检查取消、步数、尝试次数和无进展上限。将已消费输入、待处理调用 ID、提示词快照引用及停止原因写入 `LoopCheckpoint`，供[恢复](../design/03_agent-loop-dispatch-and-execution.md#46-执行日志与恢复)时核对。
4. 在 `apps/graph-agent/test/` 用可控的模型事件流和工具回执验证状态变化，测试替身仅放在测试目录。

- [ ] 无输入时没有模型请求。重复投递同一输入只产生一个 turn，普通完整回复结束该 turn。重试产生新的调用记录，保留原步骤和已用次数。
- [ ] 模型流中断时保留已知结果，未闭合的工具参数不派发。恢复时已完成的调用不重复执行，效果未知的调用停在待核对状态。
- [ ] 取消或触及上限后不再请求模型或派发工具，迟到的回执仍关联原调用，不能重新启动循环。

### 阶段二 接入受限 Chat 与可信续写

依赖阶段一，与[提示词系统阶段三](../prompt-system/implementation-plan.md#阶段三-为-agent-loop-的每个步骤组合上下文)联调。Web 与 Electron 共用[产品服务与传输](../../architecture.md#21-产品-service-与共享传输)，[原生透明代理](../design/native-proxy.md)继续负责原生转发。

1. 在现有[单轮输入组装](../../../apps/graph-agent/ui/src/services/native-chat-body.ts)的基础上增加受信任的历史与续写项。由宿主选取本执行上下文已获准的输入、原生输出和已配对结果，交给匹配绑定的协议实现编码。前端只提交用户输入和展示获准内容。
2. 每个新请求重新核验绑定与本地派发权限，单独解析服务端工具，重新准备请求并关联本次提示词快照。按[续写规则](../design/04_tool-execution.md#chat-中的服务端工具)保留原生项、顺序、关联 ID 和必要签名，切换绑定后不沿用旧的续写标识。
3. 由宿主消费结构化事件，合并增量与终态快照，先保存响应和用量事实，再判断是否存在待执行的本地调用或明确的续写信号。界面渲染的文本不参与判定。

- [ ] 仅有服务端工具结果时保留可展示内容。已返回最终答案且没有待处理调用时不追加模型请求。正文中的模拟调用不能启动下一步。
- [ ] 每次续写都有独立的准备上下文。更换绑定后重新计算可用工具，旧绑定的原生状态、前端自行补入的历史或工具结果均不能进入新请求。
- [ ] Chat 在续写后仍无项目绑定，不能获得本地终端、Git 或委托权限。上游执行的工具不受本地模式工具集限制。

### 阶段三 联调混合工具与暂停续写

1. 按[工具派发与结果配对](../design/04_tool-execution.md#2-执行事实与协议投影)区分供应商已执行项与本地请求。只派发本步有效清单中参数完整、通过 schema 与当前权限校验的本地调用，按原调用 ID 配对并按调用顺序回填。
2. 用 Messages 和 Responses 的离线样例验证下列分支。本地调用使用测试替身，预算限制由测试输入模拟。

- [ ] 服务端工具成功、失败或重复发送流式事件时，同名或映射命中的本地工具执行次数均为零，其他获准调用正常配对。
- [ ] Responses 同时返回搜索结果和本地函数请求时，续写保留上游原生项，只回填本地结果。两个本地调用逆序完成时仍各自对应原调用 ID。
- [ ] 支持续写的 Messages 绑定返回 `pause_turn` 时，原样续传暂停的 assistant 消息。取消、步数达到上限或预算耗尽时停止续写。

新增工具随各自功能接入有效目录和派发表，跨轮会话历史随会话持久化能力接入。

## 第二批 Work 模式实现后

[标准 Work](../design/07_modes-and-environment.md#33-work-工作模式与可叠加附加子模式)能提供项目、执行目标和生效策略后，复用首批循环执行绑定到单一目标的工作，保持 Work 与 Chat 的上下文和权限隔离。

- 任务归属、派发和交付验收随任务系统落地，模型回复结束只表示当前 turn 结束。
- 预算预留、结算与软限额收尾随预算系统落地。
- 子模式、子 Agent、跨设备执行与模型热切换随各自功能接入循环。
