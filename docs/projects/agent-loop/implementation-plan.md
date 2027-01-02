# GraphAgent 执行循环（Agent Loop）实施方案

[场景导读](./README.md) · [核心需求](./requirements.md) · [专项设计](./design.md) · [核心文件工具](../core-file-tools/implementation-plan.md) · [跨专项依赖](../README.md#跨专项依赖)

**第一批（LOOP-1.1、LOOP-1.2、联合验收与 LOOP-1.3）已完成；[LOOP-2](#loop-2) 待实施。** [消息持久化与双向协议翻译第一批](../message-persistence-and-translation/implementation-plan.md#第一批验收与-agent-loop-交接)、[服务端工具单轮接入](../server-tool-calling/implementation-plan.md#tools-4)与[提示词第一批](../prompt-system/implementation-plan.md#prompt-13)均已完成。长期执行语义见 [03 Agent Loop](../../graph-agent/design/03_agent-loop-dispatch-and-execution.md#4-agent-loop)，工具归属见 [04 工具调用](../../graph-agent/design/04_tool-execution.md#2-执行事实与协议投影)。

## 第一批 Work 模式实现前

在受限 Chat 内落地完整的宿主多步执行循环，并结合[核心文件工具专项](../core-file-tools/implementation-plan.md)交付的 4 个核心文件工具（`files_list`、`files_read`、`files_write`、`files_edit`，作用域锁定在会话 `agentTempDir`）完成真实工具端到端验证。

第一批边界说明：
- 依赖本轮内存中的续写材料（`StoredContinuationState`）与内存检查点（`InMemoryLoopCheckpointSink`），不修改 `state.sqlite3` v1 表结构，不要求跨轮历史原生重建或进程重启恢复（由 [MSG-2](../message-persistence-and-translation/implementation-plan.md#msg-2) 独立排期）。
- 内置按模式区分的迭代轮次上限（`chat` 默认 `32` 步、配置范围 `1..64`；`work` 默认 `128` 步、配置范围 `1..256`）、单 Turn 工具调用防异常保底上限（默认 `512` 次）、单步并行工具并发上限（第一批固定 `4` 个，后续按工具类型独立配置）与单步重试上限（`chat` `2` 次、`work` `3` 次），并预留 `LoopGuard` 步骤守卫扩展点；**循环文本输出检测与重复相同工具调用检测不在第一批实现**，留待后续专项接入 `LoopGuard`。
- [CFILE-1](../core-file-tools/implementation-plan.md#cfile-1) 与 [CFILE-2](../core-file-tools/implementation-plan.md#cfile-2) 可与 LOOP-1.1 / LOOP-1.2 / PROMPT-1.3 并行推进，最终与 LOOP-1.3 汇合完成真实本地工具验收。

<a id="loop-11"></a>

### LOOP-1.1　受控的多步循环框架：分模式上限、受控重试、取消与单次封存

对应需求：[REQ-LOOP-01](./requirements.md#req-loop-01)、[REQ-LOOP-05](./requirements.md#req-loop-05)、[REQ-LOOP-06](./requirements.md#req-loop-06)。先以离线替身把宿主循环状态机、迭代上限、取消隔离与单次封存做扎实，为后续接入逐步提示词与真实核心文件工具提供稳定骨架。 [设计依据](./design.md#3-核心模块契约与分模式迭代上限)

1. 在 `apps/graph-agent/src/server/chat/loop/types.ts` 与 `limits.ts` 建立循环核心契约与分模式上限配置：
   - 定义 `ActiveLoopProfileId`（`"chat" | "work"`）、`LoopLimits`、`LoopProfilePolicy`、`LoopPosition`、`LoopCheckpoint`、`LoopStopReason`、`LoopGuard` 与 `LoopStepDecision`；
   - 实现 `resolveLoopPolicy(profileId, overrides?)`：`chat` 默认 `maxStepsPerTurn = 32`（允许范围 `1..64`）、`maxToolCallsPerTurn = 512`、`maxConcurrentToolCalls = 4`、`maxCallAttemptsPerStep = 2`；`work` 默认 `maxStepsPerTurn = 128`（允许范围 `1..256`）、`maxToolCallsPerTurn = 512`、`maxConcurrentToolCalls = 4`、`maxCallAttemptsPerStep = 3`；拒绝零、负数、非整数或越界配置（禁止无上限）。
2. 在 `apps/graph-agent/src/server/chat/loop/decision.ts` 实现纯决策函数 `decideNextLoopAction` 与 `isMatchingBindingFingerprint`：
   - 严格按[决策优先级](./design.md#53-步骤结束决策规则decidenextloopaction)依次处理：取消状态 → 失败/中断重试判定（仅当 `error.retryable === true`、零本地副作用且 `attemptIndex < maxCallAttemptsPerStep`）→ `LoopGuard` 钩子 → 无待处理工作正常结束 → 步数上限校验（`stepIndex + 1 >= maxStepsPerTurn` 返回 `max-steps-reached`）与单 Turn 工具调用保底上限校验（累计超过 `maxToolCallsPerTurn` 返回 `max-tool-calls-reached`，触达任一上限均不派发本步剩余本地工具）→ 本地工具派发或 `pause_turn` 续写；
   - 预留 `LoopGuard` 扩展数组，第一批默认不注册循环输出或重复工具调用检测器。
3. 在 `apps/graph-agent/src/server/chat/loop/checkpoint.ts` 与 `stop-notices.ts` 实现步骤检查点记录器与整轮终态提示映射：
   - 实现 `ILoopCheckpointSink` 与 `InMemoryLoopCheckpointSink`，在每次步骤结算与工具批次结束后写入 `LoopCheckpoint`（记录 `LoopPosition`、已消费输入 ID、待处理工具 ID、提示词快照引用与停止原因）；
   - 实现整轮终态提示映射，覆盖 `max-steps-reached`、`max-tool-calls-reached`、`context-insufficient`、`binding-mismatch`、`unknown-tool-effect` 以及既有的 `length` / `content-filter` / `interrupted` / `cancelled`，中间继续步骤不再附加单轮停止提示。
4. 在 `apps/graph-agent/src/server/chat/loop/AgentLoopController.ts` 实现主循环控制器（复用 [IConversationStore.acceptTurn](../../../apps/graph-agent/src/server/chat/ports/store.ts) 与 [IRunStreamHub](../../../apps/graph-agent/src/server/chat/ports/stream.ts)）：
   - 保持 `sendMessage / stopRun / waitForRun / stopAll` 对外签名与现有单轮控制器兼容；一次接纳只创建一对用户/助手消息、以 `turnId` 作为 `runId` 注册一次运行，后续步骤不再接纳输入或建占位；
   - 首步从 `stepIndex = 0`、`attemptIndex = 1` 开始，将 `initialSegments`、`initialMessageRevision`、`responseStartedAt` 沿步骤传递；每次 `executeStep` 返回后只把本次调用的 `outcome.usage` 经 `aggregateNormalizedUsage` 累加进整轮 `cumulativeUsage`；
   - 将排空 `CommitQueue`、构建最终 `SegmentAccumulator`、调用一次 `store.finalizeRun`、发布 `message-finalized` 与 `streamHub.completeRun` 移至整轮退出处。
5. 在 `apps/graph-agent/test/chat/agent-loop.test.ts` 用可控的 `ITranslationExecutor` 替身与工具替身覆盖完整状态机与边界用例，同时保留[已有单步执行器用例](../../../apps/graph-agent/test/chat/stream-executor.test.ts)通过。

**验收条件**

- [x] 无输入或空请求时不发起模型调用；同一会话重复投递相同 `clientMessageId` 只返回已有运行与消息身份，不启动第二轮；活跃运行未结束时同会话并发发送被拒绝。
- [x] 普通完整回复一步结束并封存一次；多步推进（如 3 步工具往返）共用同一 `turnId` 与 `messageId`，每次调用独立结算，整轮仅调用一次 `finalizeRun`，累计用量等于各步真实用量之和（不重复累加，也不被最后一步覆盖）。
- [x] 分别以 `chat`（默认 32 步）与 `work`（默认 128 步）策略驱动连续工具循环：在 `chat` 下执行到第 32 步仍请求本地工具时，第 32 步的待派发本地工具执行次数为 0，不发起第 33 步模型请求，消息以 `incomplete` 封存并附带 `"max-steps"` 提示；`work` 策略下可突破 32 步并在自身上限处以同样规则停止；单 Turn 累计本地调用超过保底上限 `512`（测试可用较小覆盖值并核验默认值为 `512`）时同样零派发并附带 `"max-tool-calls"` 提示；非法上限（如 `0`、`Infinity` 或超出模式允许范围）被配置校验拒绝。
- [x] 模拟可重试流中断/上游 503：宿主保持 `stepId` 与 `stepIndex`、`attemptIndex` 递增并重新准备后重试，超过 `maxCallAttemptsPerStep` 后停止；流中断产生未闭合工具参数时不派发任何工具；工具返回 `unknown-effect` 时立即停在待核对状态，不自动重发。
- [x] 在模型流式输出中或等待工具返回期间调用 `stopRun`：立即中止在途请求与未派发工具，整轮仅封存一次，随后迟到的工具回执或回调不会重启循环或修改已封存消息；每步边界均在 `ILoopCheckpointSink` 中留下完整 `LoopCheckpoint`。

<a id="loop-12"></a>

### LOOP-1.2　逐步独立准备、绑定核对与受限 Chat 接线

对应需求：[REQ-LOOP-01](./requirements.md#req-loop-01)、[REQ-LOOP-04](./requirements.md#req-loop-04)、[REQ-LOOP-07](./requirements.md#req-loop-07)。依赖 LOOP-1.1，与 [PROMPT-1.3](../prompt-system/implementation-plan.md#prompt-13) 并行开发并在本阶段联合验收。Web 与 Electron 共用[产品服务与传输](../../architecture.md#21-产品-service-与共享传输)，不改变前端发送、订阅和停止契约。 [设计依据](./design.md#51-逐步独立准备preparestep)

1. 扩展 [GraphChatService](../../../apps/graph-agent/src/server/chat/service.ts) 增加服务端内部方法 `prepareStep`（不改变公共 HTTP `POST /api/v1/graph-agent/chat/prepare` 的入参边界，客户端不能传入本地工具或伪造历史）：
   - 每次调用（包括每一步推进与每一次宿主重试）重新校验账号绑定修订、运行权限与服务端工具配置，接收服务端解析的当步本地工具候选，经 [resolveChatTools](../../../apps/graph-agent/src/server/chat/server-tools.ts) 过滤与服务端工具的同名冲突；
   - 生成新的一次性 `prepareId`（禁止跨步骤或跨重试复用已消费 `prepareId`），并将过滤后的 `effectiveLocalTools`、当前 6 字段绑定指纹、`PromptSnapshot` 摘要与裁剪状态一并返回给宿主循环。
2. 更新 [Chat 上下文组合](../../../apps/graph-agent/src/server/chat/context.ts) 与 `PromptComposer` 接线（联合 [PROMPT-1.3](../prompt-system/implementation-plan.md#prompt-13)）：
   - 解除单轮切片限制（`isSingleTurnSlice` 由实际运行形态决定），按本步实际过滤后的 `localTools` 与 `serverTools` 生成提示词与环境快照；
   - 接收当步获准的 `historyMessages`、`priorContinuation` 与 `pairedToolResults` 参与窗口容量评估；返回 `context-insufficient` 时，`prepareStep` 拒绝发放 `prepareId` 并返回容量诊断。
3. 在 `AgentLoopController` 实现步骤间材料组装与安全门禁：
   - `historyMessages` 仅取本会话获准的历史消息与本轮用户输入，排除当前正在生成的助手占位；
   - `stepIndex >= 1` 发起 `executeStep` 前，严格比对 `priorContinuation.bindingFingerprint` 的 6 个字段（`providerId`、`offeringId`、`accountId`、`protocol`、`upstreamModelId`、`bindingRevision`）与 `prepareStep` 最新绑定：失配或 `priorContinuation` 缺失/为空时立即以 `binding-mismatch` / `missing-continuation` 停止，不从公开文本段补造原生项；
   - 使用最新持久化 `parts` 与 `revision` 衔接下一步，保持已冻结的 `workSpanDurationsMs` 与 `responseStartedAt` 连续准确。
4. 在[服务端组合入口](../../../apps/graph-agent/src/server/services.ts)的 `assembleChatRuntime` 中用 `AgentLoopController`（`profileId: "chat"`）替换 `SingleTurnController`，保留 `routes.ts` 路由及前端订阅行为；在 `apps/graph-agent/test/chat/` 增加接线与绑定校验测试，并回归内置 IM 相关用例。

**验收条件**

- [x] 仅有服务端工具结果时保留可展示内容并直接结束；已返回最终答案且无待处理调用或暂停信号时不追加请求；正文或 Markdown 代码块中的模拟工具调用文本不会启动下一步。
- [x] 同轮第 1 步、第 2 步以及宿主重试的每次调用都消耗独立的新 `prepareId`，旧 `prepareId` 不可复用；前端请求无法自行注入本地工具或伪造工具结果进入出站请求。
- [x] 关闭历史原生对象读取后，同轮推进仅凭内存中的 `continuationState` 即可完成；中途修改账号、模型或 `bindingRevision` 导致 `bindingFingerprint` 失配时，宿主立即停止出站并以 `"binding-mismatch"` 提示收尾，不向新绑定发送旧原生材料。
- [x] Chat 在所有步骤中保持无项目绑定与 `chat-restricted` 策略，不会获得本地终端、Git、项目源码写权限或 Subagent 委托权限；上游执行的服务端工具不受本地模式工具集限制。

<a id="joint-chat"></a>

**与 PROMPT-1.3 联合验收**

- [x] 固定模型绑定，首步返回一项本地工具调用，宿主收到配对结果后只发起一次下一步请求。检查实际归档的无凭据出站请求体：稳定前缀在同绑定两步间复用，工具结果只出现一次且配对完整，`model_call_details` 的 `prompt_snapshot_hash` 与每次调用各自的准备结果一致，前端页面始终只更新同一条助手消息。
- [x] 构造必需上下文超出模型窗口的样例：组合器返回 `context-insufficient` 后，宿主不发起下一次上游请求、不消耗新调用配额，保留前一步已生成内容并向用户展示容量不足提示。

<a id="loop-13"></a>

### LOOP-1.3　混合工具派发、`pause_turn` 续写与真实核心文件工具闭环验收

对应需求：[REQ-LOOP-02](./requirements.md#req-loop-02)、[REQ-LOOP-03](./requirements.md#req-loop-03)。依赖 LOOP-1.2 联合验收通过，并与[核心文件工具 CFILE-3](../core-file-tools/implementation-plan.md#cfile-3) 汇合，同时覆盖离线多协议边界样例与真实磁盘文件工具端到端闭环。 [设计依据](./design.md#54-本地工具派发展示段更新与有序提交)

1. 在 `apps/graph-agent/src/server/chat/loop/tool-batch.ts` 实现本地工具批次执行器：
   - 仅派发存在于本步 `effectiveLocalTools` 中、参数 JSON 完整且通过 Schema 与当前权限校验的 `PendingLocalToolCall`；上游已执行的服务端工具保留原生项与展示段，永不进入本地派发；
   - 按工具调用 ID 更新原本地工具段状态（`pending → running → completed / failed / cancelled`），将完整工具详情写入 `objectStore`（`tool-call-detail`），经 `CommitQueue` 串行提交 `commitSegmentSnapshot`，并通过 `IRunStreamHub` 发布脱敏后的 `segment-delta` 与 `segment-committed`；
   - 通过有界并发调度器（第一批固定并发上限 `4`）执行同批并行工具调用并保持同路径写锁串行互斥；全部结算后严格按模型原调用顺序组装 `pairedToolResults`（使用各工具调用的 `callId`，禁止使用 `StepExecutionOutcome.callId`）。
2. 在 `AgentLoopController` 完整接通 `pause_turn` 续写与 `LocalToolDispatcher`（来自 [CFILE-3](../core-file-tools/implementation-plan.md#cfile-3)）：
   - Anthropic Messages 等支持暂停续写的绑定返回 `stopReason === "pause-turn"` 且 `requiresPauseTurnContinuation === true` 时，校验取消、绑定指纹与步数上限后，原样传递暂停的 assistant 原生消息进入下一步（`pairedToolResults` 为空，不插入新用户消息）；
   - 将受限 Chat 的 4 个真实核心文件工具（`files_list`、`files_read`、`files_write`、`files_edit`，作用域锁定当前会话 `<userDataDir>/chat-temp/<conversationId>/`）接入 `AgentLoopController` 与 `prepareStep`。
3. 在 `apps/graph-agent/test/chat/` 编写离线协议样例测试（Responses 混合工具、Messages `pause_turn`、逆序完成、同名服务端优先过滤）以及**真实文件工具端到端闭环测试**（驱动真实磁盘 `agentTempDir` 完成多步读写编辑、纠错恢复、越界拦截与步数上限保护）。

**验收条件**

- [x] 服务端工具成功、失败或重复推送流式事件时，同名或标准名映射命中的本地工具执行次数恒为 `0`，同响应中其他获准的本地工具正常派发与配对。
- [x] OpenAI Responses 同一步同时返回服务端 `web_search` 结果和多个本地函数调用（验证 2 个逆序完成及 6 个并行调用受并发上限 `4` 约束）：先完成的本地调用先更新展示段，同时在途执行数不超过 `4`；下一步实际出站请求保留原 `web_search` 原生项并按原始调用顺序回填全部本地结果，每个结果绑定对应工具 `callId`。
- [x] 支持暂停后继续的 Anthropic Messages 绑定返回 `pause_turn` 且 `requiresPauseTurnContinuation = true` 时，宿主在上限允许范围内原样携带暂停的 assistant 消息进入同轮下一步，不产生新用户消息或伪造工具结果；触达取消或步数上限时立即停止推进。
- [x] **真实核心文件工具端到端闭环（联合 [CFILE-3](../core-file-tools/implementation-plan.md#cfile-3)）**：在受限 Chat 会话中一次发送，驱动真实 `files_write(create)` → `files_read` → `files_edit` 多步工具调用并输出最终回答：磁盘 `chat-temp/<conversationId>/` 内文件与回执一致；传入越界路径（`../`）或过期 `baseRevision` 时返回结构化错误并由模型在同轮下一步修正成功；同一条助手回复完整展示每次工具进度与最终正文，Web 与 Electron 共用服务契约回归通过。

<a id="loop-2"></a>

## LOOP-2　在指定项目和目标内完成一轮工作

对应需求：[REQ-LOOP-05](./requirements.md#req-loop-05)、[REQ-LOOP-07](./requirements.md#req-loop-07)。第二批依赖 LOOP-1.3、核心文件工具（[CFILE-1 至 CFILE-3](../core-file-tools/implementation-plan.md)）和标准 Work（项目、单一执行目标与生效安全策略），联合 [PROMPT-2](../prompt-system/implementation-plan.md#prompt-2) 验收上下文和权限隔离。 [设计依据](./design.md#6-标准-work-接入第二批)

1. 由标准 Work 入口向 `AgentLoopController` 注入 `profileId: "work"`（启用更高的 `maxStepsPerTurn = 128`、`maxToolCallsPerTurn = 512`、`maxCallAttemptsPerStep = 3`）、Work 四档安全策略对应的 `IFileAccessPolicy`（含 `full-access` 放行合法高风险路径）、单一执行目标与生效安全策略；每次工具派发前核对策略与审批授权，与 [PROMPT-2](../prompt-system/implementation-plan.md#prompt-2) 共用同一份目标快照。
2. 在同一宿主实例中交替运行 Work 与 Chat 会话，核对请求准备、工具目录、迭代上限、文件访问策略与取消作用域。

**验收条件**

- [ ] 绑定单一执行目标后，Work 模式使用独立的更高迭代上限（默认 128 步），复用核心文件工具按 Work 安全策略访问文件（`full-access` 放行合法绝对路径/`..`/UNC 等路径，`confirm` 拦截未获准操作）；收回授权后不再启动新的工具或模型请求。
- [ ] 从 Work 切换回 Chat，后续 Chat 请求不含项目指令、项目工作目录、Work 专有工具，文件策略恢复为 `chat-restricted`（仅限 32 MiB 会话临时目录与已上传只读附件），且迭代上限仍保持 Chat 较低阈值（默认 32 步）；结束当前回复不改变任务交付验收状态。

**后续接入**

- **循环输出与重复工具调用检测**：基于第一批预留的 `LoopGuard` 扩展点，新增循环文本输出检测器与重复相同工具调用检测器（含连续无进展熔断），发现异常循环时提前停止并向用户说明原因。
- **高级文件管理与其他工具**：`files_search`（ripgrep 实时会话）、`files_prepare` / `files_apply`、`files_diff` / `files_patch_create` / `files_merge`、`result_read` 以及终端、Git、网页、媒体等工具按各自专项注册到 `LocalToolRegistry`。
- **断连追赶与进程重启恢复**：`LoopCheckpoint` 持久化与重启后未知副作用核对随 [MSG-2](../message-persistence-and-translation/implementation-plan.md#msg-2) 接入。
- **任务系统与预算账本**：任务归属、派发与交付验收随任务系统落地；预算预留、结算与软限额收尾随预算系统落地。
- **子模式、子 Agent、跨设备与模型热切**：随各自专项接入执行循环。
