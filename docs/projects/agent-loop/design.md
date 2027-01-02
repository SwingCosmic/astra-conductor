# GraphAgent 执行循环（Agent Loop）专项设计

用户只发一条消息，宿主按步骤驱动「准备 → 模型调用 → 工具派发与回填 → 下一轮推理 → 整轮封存」。第一批在受限 Chat 内落地完整执行循环，并配套[核心文件工具专项](../core-file-tools/design.md)完成真实本地工具闭环验证；第二批接入具备项目与执行目标的标准 Work。

| 属性 | 内容 |
| --- | --- |
| 类型与主责 | 执行机制改造 · GraphAgent Chat / Work |
| 需求来源 | 从需求拆解 · [核心需求与边界](./requirements.md) |
| 涉及产品与模块 | GraphAgent Web 与 Electron · Chat 控制器与循环状态机、请求准备、提示词组合、本地工具派发 |
| 关联领域与产品阶段 | [执行契约](../../graph-agent/design/03_agent-loop-dispatch-and-execution.md#45-执行契约) · [工具调用](../../graph-agent/design/04_tool-execution.md#2-执行事实与协议投影) · [模式与环境](../../graph-agent/design/07_modes-and-environment.md) · [路线图 2.1](../../graph-agent/roadmap.md#步骤-21-基础-agent-loop-与文件终端工具) |
| 实施入口 | [阶段与验收](./implementation-plan.md) · [跨专项依赖](../README.md#跨专项依赖) |

## 1. 起点与影响范围

当前 [SingleTurnController](../../../apps/graph-agent/src/server/chat/stream/SingleTurnController.ts) 每次发送仅执行一次 `ITranslationExecutor.executeStep`（`stepIndex = 0`、`attemptIndex = 1`、`localTools = []`、`priorContinuation = null`），遇到 `pendingLocalToolCalls` 或 `pause_turn` 即附加单轮停止提示并封存。与此同时，MSG-1 已在 `TranslationExecutor` 和 `SegmentAccumulator` 中备好同轮交接基础设施：

- `StepExecutionInput` 已支持 `stepId`、`stepIndex`、`attemptIndex`、`localTools`、`priorContinuation`、`pairedToolResults`、`initialMessageRevision`、`initialSegments`、`responseStartedAt`；
- `StepExecutionOutcome` 已返回 `pendingLocalToolCalls`、`requiresPauseTurnContinuation`、`continuationState`、`persistedSegments`、`messageRevision`、`usage`；
- `SegmentAccumulator.finishCall` 在单步成功结束时已将 `origin === "local" && state === "pending"` 的工具段保留为非终态，专供宿主派发后更新。

| 领域与入口 | 处理方式 | 本次责任 |
| --- | --- | --- |
| `apps/graph-agent/src/server/chat/loop/`（新建） | 新增 | 实现循环状态机、分模式迭代上限策略、纯决策函数、`LoopGuard` 扩展位、检查点记录与 `AgentLoopController` |
| [SingleTurnController](../../../apps/graph-agent/src/server/chat/stream/SingleTurnController.ts) 与 [服务端组合入口](../../../apps/graph-agent/src/server/services.ts) | 替换接线 | `assembleChatRuntime` 切换为 `AgentLoopController`，保持 `sendMessage / stopRun / waitForRun / stopAll` 与 HTTP/SSE 契约不变 |
| [Chat 请求准备](../../../apps/graph-agent/src/server/chat/service.ts) 与 [工具过滤](../../../apps/graph-agent/src/server/chat/server-tools.ts) | 扩展 | 新增仅限服务端内部使用的逐步准备接口 `prepareStep`，接收当步本地工具候选、执行同名过滤、生成一次性 `prepareId` 并返回生效工具清单与提示词快照 |
| [Chat 上下文](../../../apps/graph-agent/src/server/chat/context.ts) 与 [提示词组合](../prompt-system/design.md#每次请求的输入边界) | 联合实施 | 解除 `isSingleTurnSlice: true` 硬编码；每步按实际绑定与工具清单组合、校验窗口容量并产出 `PromptSnapshot`，超窗返回 `context-insufficient` |
| [核心文件工具](../core-file-tools/design.md)（`apps/graph-agent/src/server/tools/`） | 配套新专项 | 提供 `LocalToolRegistry`、`LocalToolDispatcher` 与 4 个核心文件工具（`files_list`/`files_read`/`files_write`/`files_edit`），支撑第一批真实工具闭环验证 |
| [消息层](../message-persistence-and-translation/design.md#一次调用如何交给宿主) | 复用 | 提供接纳去重、单步翻译调用、有序提交队列、调用结算与整轮单次封存 |
| [内置 IM](../../../apps/graph-agent/ui/src/components/test-chat/use-chat-session.ts) | 回归 | 保持发送、订阅、停止与渲染协议不变，核对多步骤持续更新同一条助手回复 |

<a id="交接边界"></a>

## 2. 交接边界与身份规则

本文将同一次用户发送内由宿主驱动的**本地工具回填**与 **`pause_turn` 续写**统称为**同轮推进**。

| 场景 | 身份与处理规则 |
| --- | --- |
| 同轮推进（工具回填或 `pause_turn`） | 保持同一 `turnId`（即 `runId`）和助手 `messageId`，生成新 `stepId`，`stepIndex` 递增 1，`attemptIndex` 重置为 `1`。必须重新调用 `prepareStep` 获取新的一次性 `prepareId`，使用本轮内存中的 `continuationState` 和按原序排列的 `pairedToolResults`。 |
| 宿主重试当前步 | 保持 `stepId`、`stepIndex` 和本步输入（`historyMessages`、`priorContinuation`、`pairedToolResults`），`attemptIndex` 递增 1，产生新的 `callId` 与独立调用结算。必须重新调用 `prepareStep` 获取新 `prepareId`，不复用旧准备上下文。 |
| 代理内部 401 刷新重发 | 属于同一次 `CallAttempt` 的传输恢复，由 `GraphChatService.executeNativeTransfer` 处理，只增加 `transportAttemptCount` 与 `authRefreshCount`。 |
| 客户端重复投递 | 同一会话内复用相同 `clientMessageId` 时由 `store.acceptTurn` 去重，直接返回已有消息与运行身份，不启动循环。 |
| 用户发起新一轮 | 新输入使用新的 `clientMessageId`，生成新 `turnId` 与新助手消息。第一批使用已保存的公开正文；从已结束轮次的原生档案重建历史属于 [MSG-2](../message-persistence-and-translation/implementation-plan.md#msg-2)。 |

## 3. 核心模块、契约与分模式迭代上限

### 3.1 目标模块布局

```text
apps/graph-agent/src/server/chat/loop/
  types.ts           LoopProfilePolicy、LoopLimits、LoopPosition、LoopCheckpoint、LoopStopReason、LoopGuard 等契约
  limits.ts          Chat / Work 迭代上限默认配置、合法范围校验与策略解析
  decision.ts        decideNextLoopAction 纯决策函数与绑定指纹核对
  tool-batch.ts      本地工具批次派发、展示段状态更新、CommitQueue 有序提交与原序结果配对
  checkpoint.ts      ILoopCheckpointSink 及第一批内存实现 InMemoryLoopCheckpointSink
  stop-notices.ts    整轮终态提示映射（替代单轮专属提示）
  AgentLoopController.ts  主循环控制器（对外保持 sendMessage / stopRun / waitForRun / stopAll 契约）
  index.ts           统一导出
```

### 3.2 分模式迭代上限、工具并发上限与后续守卫扩展点

为防止模型无限制循环运行或并行工具拉满宿主机资源，每次 Turn 受迭代轮次上限、单 Turn 工具调用保底上限、单步重试上限与并行工具并发度上限四项护栏约束，且 `Chat` 与 `Work` 采用不同的迭代上限（`Chat` 更低）：

| Loop Profile | `maxStepsPerTurn` 默认值 | 允许配置范围 | `maxToolCallsPerTurn`（防异常保底） | `maxCallAttemptsPerStep` 默认值 | 单步并行工具并发上限（第一批） | 适用场景 |
| --- | --- | --- | --- | --- | --- | --- |
| `chat`（受限 Chat） | **`32`** | `1..64`（禁止无上限） | **`512`**（不对常规业务设低限制，仅防异常） | **`2`**（首次 + 最多 1 次宿主重试） | 固定 **`4`**（后续按工具类别差异化配置） | 日常问答、读取十余个网页整理资料、会话临时文件读写与附件查阅 |
| `work`（标准 Work，第二批接入） | **`128`** | `1..256`（仍受 Goal 预算与截止时间约束） | **`512`**（不对常规业务设低限制，仅防异常） | **`3`**（首次 + 最多 2 次宿主重试） | 固定 **`4`**（后续按工具类别差异化配置，如终端远低于读文件） | 复杂多步代码检索、文件编辑、命令验证与修复闭环 |

上限与并发执行规则：

1. **单 Turn 最大迭代步数（`maxStepsPerTurn`）**：`stepIndex` 从 `0` 起计，单轮允许的模型推理步骤序号为 `0 .. maxStepsPerTurn - 1`（共计最多 `maxStepsPerTurn` 步）。当第 `stepIndex` 步成功结束且存在待继续工作（`pendingLocalToolCalls.length > 0` 或 `requiresPauseTurnContinuation === true`）时，宿主**先检查 `stepIndex + 1 >= policy.maxStepsPerTurn`**，再决定是否派发本步本地工具：
   - 若已达上限（例如 `chat` 模式下 `stepIndex = 31` 即第 32 步仍请求工具或暂停）：**不再派发本步任何本地工具调用**（避免执行无下一步模型可消费的副作用），将本步处于 `pending` 的本地工具段统一收敛为 `cancelled`，不再发起下一次模型请求，记录停止原因 `max-steps-reached`，附加用户可见提示（code `"max-steps"`）并以 `incomplete` 状态封存整轮。
   - 若未达上限：继续检查单 Turn 工具调用保底上限。
2. **单 Turn 累计工具调用保底上限（`maxToolCallsPerTurn`，默认 `512`）**：宿主在整轮内统计累计已派发本地工具调用数 `totalLocalToolCallsDispatched`。派发本步 `pendingLocalToolCalls` 前若 `totalLocalToolCallsDispatched + pendingLocalToolCalls.length > policy.maxToolCallsPerTurn`，整批不派发，将本步 `pending` 工具段收敛为 `cancelled`，记录停止原因 `max-tool-calls-reached`，附加提示（code `"max-tool-calls"`）并以 `incomplete` 封存整轮。
3. **并行工具并发上限（`maxConcurrentToolCalls`）**：模型支持并行工具调用并在同一步返回多个本地调用时，由工具派发调度器限制同时执行中的调用数量，避免系统 CPU/IO/内存占用率过高。长期按工具类型差异化配置（如终端进程并发数远小于只读文件），**第一批统一固定为 `4`**，超出的调用按原序排队等候槽位，写操作另受同路径写锁串行保护。
4. **单步重试上限（`maxCallAttemptsPerStep`）**：仅当本步触发可重试失败且**零本地工具已派发**时检查 `attemptIndex < policy.maxCallAttemptsPerStep`；达到上限则不再重试，直接以当前失败/中断结果收尾整轮。
5. **后续防呆守卫（第一批先不实现，预留接口）**：
   - 后续需接入**循环文本输出检测**（如连续重复片段/退化循环输出）与**重复相同工具调用检测**（相同工具名与规范化参数摘要反复触发、或连续无进展熔断），在问题发生时及时停止。
   - 第一批在步骤边界预留可插拔的 `LoopGuard` 列表，**仅内置确定性边界守卫**（取消状态、权限/绑定核验、`maxStepsPerTurn`、`maxToolCallsPerTurn`、`maxCallAttemptsPerStep`、`context-insufficient`）；**不在第一批实现循环输出或重复工具调用启发式检测算法**。

### 3.3 核心 TypeScript 契约

```typescript
export type ActiveLoopProfileId = "chat" | "work";

export interface LoopLimits {
  /** 单轮最大模型步骤数（含首步）。chat 默认 32 (1..64)，work 默认 128 (1..256)。 */
  readonly maxStepsPerTurn: number;
  /** 单轮累计本地工具调用防异常保底上限。默认 512。 */
  readonly maxToolCallsPerTurn: number;
  /** 单步并行工具同时执行上限。第一批固定 4，后续按工具类型独立配置。 */
  readonly maxConcurrentToolCalls: number;
  /** 单步最大模型调用尝试数（含首次）。chat 默认 2，work 默认 3。 */
  readonly maxCallAttemptsPerStep: number;
}

export interface LoopProfilePolicy {
  readonly profileId: ActiveLoopProfileId;
  readonly limits: LoopLimits;
  /** 是否允许在本地工具或 pause_turn 后自动推进下一步 */
  readonly allowContinuation: boolean;
}

export type LoopStopReason =
  | "completed"
  | "cancelled"
  | "max-steps-reached"
  | "max-tool-calls-reached"
  | "max-attempts-reached"
  | "context-insufficient"
  | "binding-mismatch"
  | "missing-continuation"
  | "unknown-tool-effect"
  | "permission-revoked"
  | "guard-stopped"
  | "model-length"
  | "content-filter"
  | "step-failed"
  | "step-interrupted";

export interface LoopPosition {
  readonly loopId: string;
  readonly conversationId: string;
  readonly workspaceId: string;
  readonly executionEpoch: number;
  readonly turnId: string;
  readonly messageId: string;
  readonly stepId: string;
  readonly stepIndex: number;
  readonly attemptIndex: number;
  readonly callId?: string;
}

export interface LoopCheckpoint {
  readonly checkpointId: string;
  readonly position: LoopPosition;
  readonly profileId: ActiveLoopProfileId;
  readonly maxStepsPerTurn: number;
  readonly consumedInputIds: readonly string[];
  readonly pendingToolCallIds: readonly string[];
  readonly lastPromptSnapshotId?: string;
  readonly lastPromptSnapshotHash?: string;
  readonly stopReason?: LoopStopReason;
  readonly createdAt: string;
}

export interface LoopGuardContext {
  readonly policy: LoopProfilePolicy;
  readonly position: LoopPosition;
  readonly outcome: StepExecutionOutcome;
}

export type LoopGuardVerdict =
  | { readonly action: "continue" }
  | { readonly action: "stop"; readonly reason: LoopStopReason; readonly noticeText?: string };

/** 步骤边界扩展守卫：第一批保持空自定义实现，后续挂载循环输出与重复工具调用检测器。 */
export interface LoopGuard {
  readonly id: string;
  evaluateAfterStep(ctx: LoopGuardContext): LoopGuardVerdict;
}

export type LoopStepDecision =
  | { readonly kind: "finish"; readonly status: "completed" | "failed" | "cancelled" | "incomplete"; readonly reason: LoopStopReason }
  | { readonly kind: "retry-step"; readonly nextAttemptIndex: number }
  | { readonly kind: "dispatch-tools"; readonly calls: readonly PendingLocalToolCall[]; readonly nextStepIndex: number }
  | { readonly kind: "continue-pause-turn"; readonly nextStepIndex: number };
```

<a id="chat-宿主循环"></a>

## 4. 宿主循环状态机与执行流程

### 4.1 生命周期状态机

```mermaid
stateDiagram-v2
    [*] --> ADMITTED: acceptTurn 成功并注册唯一 runId
    ADMITTED --> PREPARING: stepIndex = 0, attemptIndex = 1
    PREPARING --> CALLING_MODEL: prepareStep 成功（含一次性 prepareId）
    PREPARING --> FINALIZING: 取消 / 权限失效 / 绑定失配 / context-insufficient
    CALLING_MODEL --> DECIDING: executeStep 结算单次 CallAttempt
    DECIDING --> PREPARING: 可重试失败且无副作用且 attemptIndex < maxCallAttemptsPerStep
    DECIDING --> DISPATCHING_TOOLS: 有待执行本地工具且 stepIndex + 1 < maxStepsPerTurn
    DECIDING --> PREPARING: pause_turn 且绑定支持且 stepIndex + 1 < maxStepsPerTurn
    DECIDING --> FINALIZING: 最终回复 / 取消 / 达步数上限 / 达重试上限 / 不可重试失败
    DISPATCHING_TOOLS --> COMMITTING_TOOLS: 逐项执行并实时更新工具展示段
    COMMITTING_TOOLS --> PREPARING: 全部结果按原序配对完成，stepIndex + 1
    COMMITTING_TOOLS --> FINALIZING: 取消 / 出现 unknown-effect 需核对
    FINALIZING --> [*]: drain CommitQueue -> finalizeRun 一次 -> publish message-finalized -> completeRun
```

### 4.2 两次模型调用如何更新同一条回复

以下展示受限 Chat 中模型先调用两个本地文件工具（后发起者先完成），宿主按完成顺序更新展示段、按原调用顺序回填结果并完成最终答复的完整时序：

```mermaid
sequenceDiagram
    participant H as AgentLoopController
    participant S as IConversationStore / CommitQueue
    participant P as prepareStep + PromptComposer
    participant E as ITranslationExecutor
    participant T as LocalToolDispatcher
    H->>S: acceptTurn（幂等去重，注册唯一 runId）
    S-->>H: userMessage, assistantMessage, turnId
    H->>P: prepareStep(stepIndex=0, attempt=1)
    P-->>H: 一次性 prepareId + 过滤后 localTools + PromptSnapshot
    H->>E: executeStep(stepIndex=0, priorContinuation=null)
    E->>S: 提交文本/工具段并 finalizeCall(call-1)
    E-->>H: pendingLocalToolCalls=[A, B], continuationState
    H->>H: 校验取消、绑定与 stepIndex+1 < maxStepsPerTurn
    H->>T: 按权限与并发规则派发 [A, B]
    T-->>H: B 先完成 -> 更新段 B 并有序提交
    T-->>H: A 后完成 -> 更新段 A 并有序提交
    H->>H: 按原序组装 pairedToolResults=[result(A), result(B)]
    H->>P: prepareStep(stepIndex=1, attempt=1) + 窗口裁剪校验
    P-->>H: 新 prepareId + 新 PromptSnapshot（核对 bindingFingerprint）
    H->>E: executeStep(stepIndex=1, priorContinuation, pairedToolResults)
    E->>S: 追加最终正文并 finalizeCall(call-2)
    E-->>H: status=completed, stopReason=stop
    H->>S: drain CommitQueue -> finalizeRun 一次（累计两步用量）
    H->>S: publish message-finalized & completeRun
```

## 5. 关键步骤与边界规则

### 5.1 逐步独立准备（`prepareStep`）

1. 在 `GraphChatService` 新增仅限服务端内部调用的 `prepareStep`（不改变公共 HTTP `POST /api/v1/graph-agent/chat/prepare` 的入参，客户端无法传入 `localTools`）。
2. 每次调用（包括下一步和宿主重试）都重新读取账号绑定、校验证书/上下文版本、获取当前模式与权限允许的本地工具候选（受限 Chat 为[核心文件工具](../core-file-tools/design.md)的 4 个工具），经 `resolveChatTools` 完成服务端工具同名过滤。
3. 将过滤后的 `localTools`、获准的历史消息（排除正在生成的当前助手占位）、`priorContinuation` 和 `pairedToolResults` 交给 `PromptComposer`（联合 [PROMPT-1.3](../prompt-system/implementation-plan.md#prompt-13)）：
   - 绑定与稳定输入未变时复用稳定前缀，新增工具结果只进入对话资料；
   - 按模型真实窗口检查容量，可选区块裁剪保持工具调用/结果配对完整；
   - 必需区块仍放不下时返回结构化结果 `{ kind: "context-insufficient", diagnostics }`，宿主不向代理发放 `prepareId`，也不发起任何上游请求。
4. 准备成功后生成新的一次性 `prepareId`（5 分钟 TTL，消费即失效）和 `PromptSnapshot` 引用，随 `StepExecutionInput` 交给 `ITranslationExecutor.executeStep`，调用基线记录本次 `promptSnapshotHash`。

### 5.2 绑定指纹与续写材料核对

进入下一步（`stepIndex >= 1`）前，宿主严格核对 `priorContinuation`：

- `priorContinuation` 必须非空且 `priorContinuation.nativeItems.length > 0`；
- `priorContinuation.protocol === prepared.protocol`；
- `priorContinuation.bindingFingerprint` 的全部 6 个字段（`providerId`、`offeringId`、`accountId`、`protocol`、`upstreamModelId`、`bindingRevision`）必须与本次 `prepareStep` 解析出的当前绑定完全相等。

任一条件不满足时，宿主立即以 `binding-mismatch` 或 `missing-continuation` 停止推进，禁止从公开文本段拼接或伪造原生项，也不发起上游调用。

### 5.3 步骤结束决策规则（`decideNextLoopAction`）

宿主按以下严格优先级判定下一步动作（纯函数实现，便于全分支离线测试）：

| 优先级 | 观察到的条件 | 宿主决策 | 保留的事实与收尾行为 |
| --- | --- | --- | --- |
| 1 | `signal.aborted` 或 `outcome.status === "cancelled"` | `finish(cancelled, "cancelled")` | 不再请求模型或派发工具；迟到回执仅关联原调用 |
| 2 | `outcome.status === "failed"` 或 `outcome.status === "incomplete"` | 若 `error?.retryable === true` 且未派发本地副作用且 `attemptIndex < maxCallAttemptsPerStep`，返回 `retry-step(attemptIndex + 1)`；否则 `finish(outcome.status, max-attempts / step-failed / step-interrupted)` | 未闭合的工具参数不派发；每次尝试独立记账 |
| 3 | 注册的 `LoopGuard` 返回 `stop` | `finish(incomplete, reason)` | 记录守卫停止原因与提示 |
| 4 | 无 `pendingLocalToolCalls` 且 `!requiresPauseTurnContinuation` | `finish(completed / incomplete, completed / model-length / content-filter)` | 上游已执行的服务端工具和正文原样保留；正文内模拟调用不触发下一步 |
| 5 | 有 `pendingLocalToolCalls` 或 `requiresPauseTurnContinuation` | 先检查 `stepIndex + 1 >= policy.maxStepsPerTurn`（超限返回 `finish(incomplete, "max-steps-reached")`）；再对本地调用检查 `totalLocalToolCallsDispatched + pendingLocalToolCalls.length > policy.maxToolCallsPerTurn`（超限返回 `finish(incomplete, "max-tool-calls-reached")`）；均通过后有本地调用进入 `dispatch-tools`，仅暂停信号且有合法 `continuationState` 进入 `continue-pause-turn` | 触达任一上限时零派发、零额外上游调用 |

### 5.4 本地工具派发、展示段更新与有序提交

1. **派发前过滤**：仅派发 `call.name` 存在于本步 `effectiveLocalTools` 中的调用；不在清单中或 JSON 参数解析失败/截断的项不执行真实工具，直接生成 `INVALID_ARGUMENT` 或 `PERMISSION_REQUIRED` 的结构化 `PairedLocalToolResult`（若本步已因流中断截断则整批不派发）。
2. **展示段状态推进**：
   - 开始执行某调用前，将内存 `persistedSegments` 中对应 `origin === "local" && callId === call.callId` 的工具段状态置为 `running`，经 `streamHub.publish` 发送 `segment-delta`；
   - 每个调用完成时（按实际完成顺序）：将完整输入/输出写入 `objectStore` 的 `tool-call-detail` 对象（写入失败记诊断但不中断主流程），更新对应工具段的 `state`（`completed` / `failed` / `cancelled`）、`summaryText`、`outputPreview`、`endedAt`、`durationMs` 及内部 `detailObjectId`；
   - 经 `commitQueue.enqueue(scopeKey, ...)` 串行调用 `store.commitSegmentSnapshot`（携带递增的 `expectedRevision`、最新 `parts` 与当前累计用量 `cumulativeUsage`），提交成功后通过 `streamHub.publish` 广播脱敏后的 `segment-committed`（`toPublicSegment` 移除 `detailObjectId`）。
3. **结果配对与副作用边界**：
   - 全部本地调用结算后，严格按原 `pendingLocalToolCalls` 顺序组装 `PairedLocalToolResult[]`（每项绑定原工具 `callId`，绝不使用 `StepExecutionOutcome.callId`）；
   - 若任一写工具返回 `status === "unknown-effect"`，宿主立即停止自动继续，记录 `stopReason: "unknown-tool-effect"`，等待用户核对，绝不自动重试；
   - 若在工具等待期间用户触发停止，未派发工具直接标为 `cancelled`，已派发但迟到的回执只更新原调用记录或归档，绝不触发下一步 `prepareStep` 或模型调用。

### 5.5 累计用量、检查点与整轮单次封存

- **累计用量**：控制器在整轮内存中维护 `cumulativeUsage`（初始 `createEmptyUsage()`）。每次 `executeStep` 返回后执行一次 `cumulativeUsage = aggregateNormalizedUsage(cumulativeUsage, outcome.usage)`；中间步骤通过 `commitSegmentSnapshot` 写入当前累计值，整轮结束时将 `cumulativeUsage` 传给 `finalizeRun`（注意：不再把 `existingMsg.usageSummary` 与当前步重复叠加）。
- **步骤检查点**：每次 `executeStep` 结算后与每次工具批次结束后，向 `ILoopCheckpointSink.record(checkpoint)` 写入一条 `LoopCheckpoint`（第一批使用 `InMemoryLoopCheckpointSink`，记录 `LoopPosition`、已消费输入 ID、待处理工具 ID、提示词快照引用与停止原因；不改动 `state.sqlite3` v1 表结构，待 [MSG-2](../message-persistence-and-translation/implementation-plan.md#msg-2) 接入持久化重启恢复）。
- **整轮单次封存与提示文案**：
  - 退出循环后先 `await commitQueue.drain(scopeKey)` 并重读 `store.getMessage(messageId)`；
  - 用 `SegmentAccumulator` 合并最终分段与已冻结的 `workSpanDurationsMs`，仅在终态需要说明时追加一条 `NoticeMessageSegment`：
    - `max-steps-reached` → `warning` / code `"max-steps"`：“已达到当前模式单轮最大迭代次数上限（N 步），已停止继续执行”
    - `max-tool-calls-reached` → `warning` / code `"max-tool-calls"`：“已达到单轮工具调用防异常保底上限（N 次），已停止继续执行”
    - `context-insufficient` → `warning` / code `"context-insufficient"`：“当前对话上下文超出模型窗口限制，无法继续下一步”
    - `binding-mismatch` / `missing-continuation` → `warning` / code `"binding-mismatch"`：“当前模型绑定已变化或缺少续写上下文，已停止自动继续”
    - `unknown-tool-effect` → `warning` / code `"unknown-tool-effect"`：“存在效果未知的本地工具操作，已暂停自动继续，请先核对结果”
    - `model-length` / `content-filter` / `cancelled` / `step-interrupted` → 复用现有规范提示；正常完成（`completed`）不追加提示。
  - 调用一次 `finalizeRunTiming` 与 `store.finalizeRun`，刷新流缓冲，发布唯一一次 `message-finalized` 后调用 `streamHub.completeRun`。

## 6. 标准 Work 接入（第二批）

标准 Work 提供项目、单一执行目标和生效策略后复用同一套 `AgentLoopController`：

1. 将 `LoopProfilePolicy` 切换为 `work`（默认 `maxStepsPerTurn = 128`、`maxToolCallsPerTurn = 512`、`maxCallAttemptsPerStep = 3`），并继续受 Goal 累计预算与截止时间约束；
2. 将 `IFileAccessPolicy` 切换为 Work 四档安全策略实现（含 `full-access` 下放行根路径、盘符绝对路径、UNC、Linux 挂载设备、`..` 等合法路径，`confirm`/`auto-approve` 对项目根外路径触发审批/决策模型），挂载 Work 提示词（[PROMPT-2](../prompt-system/implementation-plan.md#prompt-2)），并按工具类型细化并行并发度上限；
3. 与 Chat 交替运行时保持独立的 `ExecutionContext`、工具目录与取消作用域，且单轮回复结束不修改 Task/Assignment 交付验收状态。

完整执行语义见 [03 Agent Loop](../../graph-agent/design/03_agent-loop-dispatch-and-execution.md#4-agent-loop) 与 [04 工具调用](../../graph-agent/design/04_tool-execution.md#2-执行事实与协议投影)。
