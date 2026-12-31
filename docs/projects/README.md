# 全仓库专项索引

新专项按[编写指引](../documentation-guide.md#3-确定专项边界与设计内容)在本目录下建立 `<topic>/design.md` 和 `<topic>/implementation-plan.md`。围绕用户故事组织阶段和验收，同一交付目标只登记一次。下表收录 GraphAgent 执行循环相关专项及档位漂移评审，其余专项可从[共享资料](../common/README.md)、[GraphAgent](../graph-agent/README.md)和 [PolyQuota](../polyquota/README.md) 查找。

## 专项入口

| 专项 | 主责与涉及领域 | 交付范围 |
| --- | --- | --- |
| [消息持久化与双向协议翻译](./message-persistence-and-translation/implementation-plan.md) | GraphAgent、Core 协议 | 消息存储、单步执行与调用结算，后续恢复和会话管理 |
| [服务端工具调用](./server-tool-calling/implementation-plan.md) | GraphAgent、Core Provider | 配置、解析与单轮 Chat 接入 |
| [提示词系统](./prompt-system/implementation-plan.md) | GraphAgent | 提示词组合、单轮 Chat、逐步上下文与标准 Work |
| [Agent Loop](./agent-loop/implementation-plan.md) | GraphAgent | 受限 Chat 宿主循环与标准 Work 接入 |
| [2026-10 供应商档位漂移与包结构排查](./2026-10-drift-review/README.md) | Core Provider、契约、PolyQuota | 已归档。后续确认与处置见[档位变动日志](../logs/tier-drift-log/README.md) |

## 跨专项依赖

| 关系 | 工作阶段 | 需要的能力或联合验收入口 |
| --- | --- | --- |
| 前置依赖 | [Loop 第一批](./agent-loop/implementation-plan.md#第一批-work-模式实现前) | [消息第一批交接](./message-persistence-and-translation/implementation-plan.md#第一批验收与-agent-loop-交接)、[服务端工具单轮接入](./server-tool-calling/implementation-plan.md#chat-单轮接入)和[单轮提示词](./prompt-system/implementation-plan.md#阶段二-适配单轮-chat-与环境快照)。同轮推进无需等待跨轮历史恢复。 |
| 前置依赖 | [提示词第一批阶段三](./prompt-system/implementation-plan.md#阶段三-为-agent-loop-的每个步骤组合上下文) | [Loop 第一批阶段一](./agent-loop/implementation-plan.md#阶段一-搭建宿主执行框架)提供步骤执行框架。 |
| 联合交付 | [逐步组合上下文](./prompt-system/implementation-plan.md#阶段三-为-agent-loop-的每个步骤组合上下文)与受限 Chat | 在 [Loop 第一批阶段二](./agent-loop/implementation-plan.md#阶段二-接入受限-chat-与同轮推进)联调同轮推进，提示词专项负责上下文裁剪与快照验收。 |

## 待承接事项

| 触发功能 | 需要同步完成的事项 | 来源与承接位置 |
| --- | --- | --- |
| 标准 Work 提供项目、执行目标与生效策略 | 接入单一目标执行循环、项目指令和执行环境，保持 Chat 权限隔离 | [Loop 第二批](./agent-loop/implementation-plan.md#第二批-work-模式实现后)与[提示词第二批](./prompt-system/implementation-plan.md#第二批-work-模式实现后) |
| 新增本地工具 | 同步接入有效工具清单、派发和提示词指导 | 来源见 [Loop 混合工具联调](./agent-loop/implementation-plan.md#阶段三-联调混合工具与暂停后继续)与[逐步组合上下文](./prompt-system/implementation-plan.md#阶段三-为-agent-loop-的每个步骤组合上下文)，由各工具专项承接 |
