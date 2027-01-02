# GraphAgent Agent Loop 核心需求

本文整理 Agent Loop 专项的完整核心功能需求与范围边界，来源于[执行层设计](../../graph-agent/design/03_agent-loop-dispatch-and-execution.md#4-agent-loop)、[工具调用规则](../../graph-agent/design/04_tool-execution.md#2-执行事实与协议投影)、[模式与环境边界](../../graph-agent/design/07_modes-and-environment.md)以及当前单轮 Chat 的能力缺口。技术方案见[专项设计](./design.md)，阶段拆分与验收见[实施方案](./implementation-plan.md)。

## 1. 背景与要解决的问题

当前 [SingleTurnController](../../../apps/graph-agent/src/server/chat/stream/SingleTurnController.ts) 在用户发送消息后只执行一次模型调用（`stepIndex = 0`，`localTools = []`）。当模型请求执行本地工具或返回 Anthropic Messages 的 `pause_turn` 时，宿主直接附加单轮停止提示并封存消息，无法自主执行工具并把结果回填给模型继续推理。

Agent Loop 需要将这一单次调用升级为受控的**多步自主执行循环**：用户一次发送后，宿主按步骤驱动「上下文准备 → 模型调用 → 工具校验与派发 → 结果回填 → 下一步推理 → 最终收尾」，同时保证权限隔离、迭代轮次受限、随时可停止、错误可控且过程可观测。

## 2. 核心功能需求

<a id="req-loop-01"></a>

### REQ-LOOP-01　单轮多步自主执行与统一消息呈现

- 用户发送一条消息后，宿主在同一轮次内（共享同一个 `turnId`/`runId` 与同一条助手 `messageId`）根据模型响应自主推进多个推理步骤，直到得出最终答复或命中停止条件。
- 每次模型调用（含重试）作为独立 `CallAttempt` 记录与结算；中间步骤只提交分段快照和调用结算，不提前封存消息，也不插入“单轮未执行”类中止提示。
- 整轮结束时仅调用一次封存，完整保留所有步骤的思考、工具活动、正文与计时状态；多步 Token 与工具用量正确累加，既不重复计算，也不被最后一步覆盖。
- 承接阶段：[LOOP-1.1](./implementation-plan.md#loop-11)、[LOOP-1.2](./implementation-plan.md#loop-12)。

<a id="req-loop-02"></a>

### REQ-LOOP-02　本地工具校验、派发、并发控制与结果配对

- 宿主根据本步生效的本地工具清单对模型返回的本地工具调用逐项做完整性（截断/未闭合 JSON 拒绝执行）、目录白名单、JSON Schema 与当前权限校验。
- 同一步内存在多个获准本地工具调用时，通过并发度上限保护宿主机系统资源占用率（后续按工具类别独立控制并发数，如终端并发远小于只读文件；本次第一批使用固定并发上限 `4`），并保持共享写入路径串行互斥；各工具完成时按实际完成先后实时更新各自展示段，回填给下一步模型的 `pairedToolResults` 严格按工具调用 ID（`callId`）配对并保持模型原调用顺序（禁止用模型调用 ID 充当配对键）。
- 参数不合法、路径越界或执行失败的本地工具向模型返回结构化错误回执，允许模型在剩余步数内自行修正重试，不直接中断整轮循环。
- 为确保第一批可脱离纯 Mock 完成真实工具闭环验证，配套[核心文件工具专项](../core-file-tools/implementation-plan.md)交付最小核心文件工具（`files_list`、`files_read`、`files_write`、`files_edit`），高级文件管理与其他工具由后续专项承接。
- 承接阶段：[LOOP-1.3](./implementation-plan.md#loop-13) 与 [CFILE-1 至 CFILE-3](../core-file-tools/implementation-plan.md)。

<a id="req-loop-03"></a>

### REQ-LOOP-03　混合工具编排与 `pause_turn` 同轮续写

- 同一模型响应同时包含供应商已执行的服务端工具（如搜索、抓取、代码解释器）和待本地执行的函数调用时，服务端工具仅保留原生输出项与公开展示段，绝不重复派发到本地；只派发并回填获准的本地调用。
- 仅包含最终正文，或仅包含服务端工具结果且无待处理本地调用/暂停信号时直接结束本轮。严禁将普通正文或 Markdown 代码块中的模拟调用当作可执行请求。
- 当支持暂停续写的协议绑定（如 Anthropic Messages）返回 `pause_turn` 且 `requiresPauseTurnContinuation = true` 时，宿主在上限与取消状态允许的前提下原样携带暂停的 assistant 原生消息进入下一步，不创建新用户消息，也不伪造本地工具结果。
- 承接阶段：[LOOP-1.3](./implementation-plan.md#loop-13)。

<a id="req-loop-04"></a>

### REQ-LOOP-04　逐步独立准备、绑定一致性与上下文窗口保护

- 循环内的每一次模型调用（每一步及每一次宿主重试）都重新执行准备：核验当前账号绑定修订、运行权限、服务端工具与本地工具同名过滤清单，生成一次性 `prepareId`，拒绝复用已消费准备上下文，拒绝客户端私自注入历史或工具结果。
- 历史输入只取获准的历史消息与本轮用户输入，排除正在生成的当前助手占位；同轮原生续写材料（项顺序、调用 ID、推理签名与加密块）在内存内向后传递，每步出站前核对 `bindingFingerprint` 与当前绑定一致，绑定变化或必需材料缺失时立即停止推进，不从公开正文补造原生项。
- 与[逐步提示词组合](../prompt-system/implementation-plan.md#prompt-13)协同检查模型上下文窗口并在完整工具配对切点裁剪可选内容；当必需区块超出窗口返回 `context-insufficient` 时，停止发起上游请求，保留已输出内容并向用户展示明确提示。
- 承接阶段：[LOOP-1.2](./implementation-plan.md#loop-12) 与 [PROMPT-1.3](../prompt-system/implementation-plan.md#prompt-13)。

<a id="req-loop-05"></a>

### REQ-LOOP-05　分模式迭代轮次上限与防失控护栏

- 每次 Turn 必须受明确的迭代轮次上限（`maxStepsPerTurn`）、单步重试上限（`maxCallAttemptsPerStep`）以及防异常保底的单 Turn 工具调用总数上限（`maxToolCallsPerTurn`）约束，避免模型无限制运行或异常批量调用耗尽资源。
- `Chat` 与 `Work` 模式采用差异化迭代轮次上限：`Chat` 模式默认 **`32`** 步（配置范围 `1..64`，足以支撑阅读十余个网页并整理资料等多步任务同时防止失控），`Work` 模式默认 **`128`** 步（配置范围 `1..256`）以适配复杂多步工程任务；正常业务不对单 Turn 工具调用次数做低限制，统一设保底上限 **`512`** 次（仅用于兜底异常）。
- 触达 `maxStepsPerTurn` 或 `maxToolCallsPerTurn` 保底上限时，本步不再派发剩余本地工具调用，也不再发起下一次模型请求；宿主保留已有步骤输出和累计用量，向用户展示明确的上限停止提示并以 `incomplete` 状态收尾。
- **后续演进要求（本次先不实现，预留守卫扩展位）**：后续需增加循环文本输出检测与重复相同工具调用检测（含连续无进展熔断），在发现异常循环或原地打转时提前停止循环。
- 承接阶段：[LOOP-1.1](./implementation-plan.md#loop-11)（基础上限与守卫扩展位）、[LOOP-2](./implementation-plan.md#loop-2)（Work 模式上限接入）；循环输出与重复工具调用检测留待后续专项。

<a id="req-loop-06"></a>

### REQ-LOOP-06　幂等接纳、显式取消、受控重试与检查点边界

- 同一会话内重复投递相同 `clientMessageId` 只返回已接纳的消息与运行身份，不启动第二轮循环；活跃运行未结束时阻止同会话并发启动新运行。
- 用户显式停止或授权撤销时立即中止在途模型流与未派发工具；迟到的工具回执或流事件只能关联原调用记录，不能重新启动循环或改写已封存终态。
- 仅在模型流中断或上游返回可重试错误、且本步尚未产生本地工具副作用且未超 `maxCallAttemptsPerStep` 时执行宿主重试（保留 `stepId`/`stepIndex`，递增 `attemptIndex`）；流中断时截断的参数绝不派发；效果未知的写操作停留在待核对状态，不自动重发。
- 在每个步骤边界记录结构化 `LoopCheckpoint`（运行位置、已消费输入、待处理调用 ID、提示词快照引用、停止原因），为后续进程重启恢复提供统一边界。
- 承接阶段：[LOOP-1.1](./implementation-plan.md#loop-11)。

<a id="req-loop-07"></a>

### REQ-LOOP-07　模式权限隔离与标准 Work 复用

- 第一批受限 Chat 全程保持无项目绑定、`chat-restricted` 安全策略与会话级 `agentTempDir`（32 MiB 配额）读写 + 已上传附件只读边界，禁止开放终端、Git、项目代码读写或 Subagent 委托。
- 第二批标准 Work 接入时复用同一套宿主循环状态机，注入绑定项目、单一执行目标、Work 迭代上限（默认 128 步）与四档安全策略（含 `full-access` 下由安全策略放行任意合法路径），与 Chat 交替运行时保持上下文、工具目录和取消作用域完全隔离；单轮回复结束不改变任务交付验收状态。
- 承接阶段：[LOOP-1.2](./implementation-plan.md#loop-12)（Chat 权限边界）、[LOOP-2](./implementation-plan.md#loop-2)（标准 Work 接入）。

## 3. 分批与范围边界

| 能力 | 归属批次 / 专项 | 说明 |
| --- | --- | --- |
| 宿主循环状态机、分模式迭代上限、取消、受控重试、单次封存、步骤检查点 | Agent Loop 第一批（[LOOP-1.1](./implementation-plan.md#loop-11)） | 离线替身先验收，预留 `LoopGuard` 扩展位 |
| 逐步独立准备、绑定指纹校验、上下文窗口保护与受限 Chat 接线 | Agent Loop 第一批（[LOOP-1.2](./implementation-plan.md#loop-12)）+ [PROMPT-1.3](../prompt-system/implementation-plan.md#prompt-13) | 联合验收 |
| 混合工具派发、`pause_turn` 续写与真实核心文件工具闭环 | Agent Loop 第一批（[LOOP-1.3](./implementation-plan.md#loop-13)）+ [核心文件工具](../core-file-tools/implementation-plan.md) | 覆盖 Responses/Messages 离线样例与 Chat `agentTempDir` 真实读写 |
| 标准 Work 接入（项目、目标、Work 上限、策略与隔离） | Agent Loop 第二批（[LOOP-2](./implementation-plan.md#loop-2)）+ [PROMPT-2](../prompt-system/implementation-plan.md#prompt-2) | 依赖标准 Work 项目与策略就绪 |
| 循环文本输出检测、重复相同工具调用检测与无进展熔断 | 后续专项（本次先不加） | 接入第一批预留的 `LoopGuard` 扩展点 |
| 跨轮原生历史续写、断连追赶与进程重启效果核对 | [消息专项第二批](../message-persistence-and-translation/implementation-plan.md#msg-2) | 独立排期 |
| 高级文件管理（`files_search`/`prepare`/`apply`/`diff`/`merge`）与终端/Git/网页等工具 | 后续工具专项 | 复用 `LocalToolRegistry` 与 `LocalToolDispatcher` |
| 预算预留结算、子模式、Subagent 派发与跨设备执行 | 后续对应专项 | 按[产品路线图](../../graph-agent/roadmap.md)推进 |
