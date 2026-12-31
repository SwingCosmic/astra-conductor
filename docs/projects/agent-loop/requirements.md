# 一次发送，获得完整答复

以下故事从[执行层设计](../../graph-agent/design/03_agent-loop-dispatch-and-execution.md#4-agent-loop)、[工具规则](../../graph-agent/design/04_tool-execution.md#2-执行事实与协议投影)和当前单轮 Chat 的差距整理。它们描述目标行为，交付状态见[实施方案](./implementation-plan.md)。

## 一次发送只产生一轮回复

用户在等待答复时可能因网络重投同一条消息，也可能主动停止。重投不能多出一轮，停止后不能再启动新工作。若工具可能已经造成外部变化，用户需要看到结果仍待核对，系统不能擅自再执行一次。由 [LOOP-1.1](./implementation-plan.md#loop-11) 承接。

## 在原回复中得到后续答案

模型需要更多处理时，用户希望保留已经看到的文字和工具进度，无需复制中间结果重新发送。继续处理时仍要遵守 Chat 的权限边界。切换账号或模型后，上一绑定的专有材料不能发给新的目标。由 [LOOP-1.2](./implementation-plan.md#loop-12) 和 [PROMPT-1.3](../prompt-system/implementation-plan.md#prompt-13) 联合交付。

## 上游做过的事不要再做一次

同一次回复可以包含已经完成的搜索和还需宿主执行的请求。用户希望每件事只执行一次，先返回的结果也能放回正确位置。上游明确要求暂停后继续时，用户无需再发一条消息。由 [LOOP-1.3](./implementation-plan.md#loop-13) 承接。

## 在指定项目内工作

用户进入标准 Work 后，期望执行只作用于所选项目和目标。返回普通 Chat 时不带入项目内容或执行权限。由 [LOOP-2](./implementation-plan.md#loop-2) 承接。

第一批用替身核对本地执行行为，不开放终端、Git 或任务委托。用户主动发送新消息属于新一轮，跨轮恢复材料由[消息专项](../message-persistence-and-translation/implementation-plan.md#msg-2)负责。
