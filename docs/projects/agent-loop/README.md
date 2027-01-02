# 从一条 Chat 消息读懂 Agent Loop

**下一步可并行启动 [LOOP-1.1](./implementation-plan.md#loop-11) 与 [CFILE-1](../core-file-tools/implementation-plan.md#cfile-1)。** 先用离线替身建立宿主循环状态机与分模式迭代上限，同时实现最小核心文件工具（`files_list`、`files_read`、`files_write`、`files_edit`），再汇合逐步提示词完成受限 Chat 的真实本地工具多步闭环。

## 以一次混合工具响应为例

用户发送一次请求。假设 Responses 同时返回供应商搜索结果和两个获准的本地文件工具调用（例如读取两份草稿文件），两个读取又以相反顺序完成。下面是第一批的目标行为：

| 时点 | 用户看到什么 | 谁负责，交给下一环什么 |
| --- | --- | --- |
| 发送 | 新会话出现一条用户消息和一条生成中的回复 | [消息层](../message-persistence-and-translation/design.md)接纳一次，给出运行身份、助手消息与修订 |
| 准备 | 预览列出本次绑定可用的服务端工具与受限核心文件工具 | [工具解析](../server-tool-calling/design.md#单轮-chat)过滤同名冲突，[提示词组合](../prompt-system/design.md)与出站共用同一份清单 |
| 首次响应 | 搜索结果出现一次，两个本地文件调用分别显示进度 | [单步执行](../message-persistence-and-translation/design.md#一次调用如何交给宿主)结算模型调用，保留原生顺序并分出待派发项 |
| 校验与派发 | 先完成的本地调用先更新展示状态 | [宿主循环](./design.md#54-本地工具派发展示段更新与有序提交)检查取消与步数上限，经[核心文件工具](../core-file-tools/design.md)在 `chat-temp` 内执行并按 `callId` 原序配对 |
| 下一步 | 同一条助手回复继续输出正文（或继续下一轮工具调用） | [逐步组合](../prompt-system/implementation-plan.md#prompt-13)核对上下文窗口，宿主校验绑定指纹、递增 `stepIndex` 并获取新的一次性 `prepareId` |
| 收尾 | 回复结束，展示累计用量与总耗时 | 宿主排空提交队列后整轮仅封存一次；触达 `chat` 步数上限（默认 32 步）、单轮工具保底上限（512 次）或用户停止时立即安全收尾 |

若上游已给出最终答案且没有待处理项，第三行即可结束。若用户停止，迟到的工具回执只更新原调用记录，不能重新启动循环。

## 实施顺序

箭头表示启动或验收所需的输入。`LOOP-1.1` 与 `CFILE-1/2` 均只需已交付底座，可并行推进；`LOOP-1.2` 与 `PROMPT-1.3` 联合验收后，汇合 `CFILE-3` 在 `LOOP-1.3` 完成真实文件工具的端到端闭环验收。消息恢复可以独立推进。

```mermaid
flowchart TD
    M["MSG-1 消息与单步执行（已完成）"] --> A["LOOP-1.1 宿主循环与分模式上限"]
    M --> R["MSG-2 恢复与跨轮历史"]
    M --> F1["CFILE-1 路径校验、策略与读工具"]
    T["TOOLS-4 单轮工具（已完成）"] --> P["PROMPT-1.2 单轮提示词（已完成）"]
    P --> A
    F1 --> F2["CFILE-2 写与精确替换工具"]
    A --> B["LOOP-1.2 逐步准备与受限 Chat 接入"]
    A --> C["PROMPT-1.3 逐步上下文与窗口裁剪"]
    B --> J["联合验收 · 由 LOOP-1.2 记录"]
    C --> J
    J --> D["LOOP-1.3 混合工具、pause_turn 与真实闭环"]
    F2 --> F3["CFILE-3 挂载受限 Chat 临时目录"]
    J --> F3
    F3 --> D
```

## 按问题阅读

- 想确认 Agent Loop 必须满足哪些核心功能点与分批边界，从[核心需求](./requirements.md)开始。
- 想了解状态机、分模式迭代上限（Chat 默认 32 步、Work 默认 128 步，工具调用保底 512 次、首批并发上限 4）、`LoopGuard` 扩展位及绑定核对规则，查[专项设计](./design.md)。
- 想了解第一批配套的最小本地工具运行时与 4 个核心文件工具设计，查[核心文件工具设计](../core-file-tools/design.md)与[实施方案](../core-file-tools/implementation-plan.md)。
- 要接手开发，按[实施方案](./implementation-plan.md)执行。五个专项的先后关系与联合验收归属见[专项索引](../README.md#跨专项依赖)。
- 要判断产品是否达到[路线图 2.1](../../graph-agent/roadmap.md#步骤-21-基础-agent-loop-与文件终端工具)，还需核对标准 Work、高级文件管理与终端工具、恢复和预算。受限 Chat 验收覆盖其中基础执行循环与核心文件工具子集。
