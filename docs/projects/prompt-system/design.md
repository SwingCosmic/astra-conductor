# GraphAgent 提示词系统专项设计

用户在预览中看到的环境和工具指导，应当与同样输入下实际发出的请求一致。进入下一步时，模型需要看到新结果，同时保留宿主规则和完整的工具配对。

| 属性 | 内容 |
| --- | --- |
| 类型与主责 | 提示词组合与编译 · GraphAgent |
| 涉及产品与模块 | GraphAgent Web 与 Electron · 内置资源、Chat 准备、Core 协议编码 |
| 关联领域与产品阶段 | [提示词系统](../../graph-agent/design/08_prompt-system.md) · [上下文预算](../../graph-agent/design/03_agent-loop-dispatch-and-execution.md#53-上下文预算与裁剪) · [路线图 2.1](../../graph-agent/roadmap.md#步骤-21-基础-agent-loop-与文件终端工具) |
| 实施入口 | [阶段与验收](./implementation-plan.md) · [跨专项依赖](../README.md#跨专项依赖) |

## 影响范围

| 领域与入口 | 处理方式 | 本次责任 |
| --- | --- | --- |
| [内置资源](../../../apps/graph-agent/resources/prompts/)与[加载器](../../../apps/graph-agent/src/server/prompts/loader.ts) | 修改 | 将正文移出代码，校验后按版本加载 |
| [Chat 准备](../../../apps/graph-agent/src/server/chat/service.ts) | 复用 | 提供核验后的绑定、环境与[本轮工具清单](../server-tool-calling/design.md#单轮-chat) |
| [组合与编译](../../../apps/graph-agent/src/server/prompts/composer.ts) | 扩展 | 预览和正式请求使用同一规则，端点适配器负责原生系统槽位 |
| [Agent Loop](../agent-loop/design.md#chat-宿主循环) | 联合实施 | 宿主提供逐步输入，接收快照和容量不足的结论 |

## 内置资源与组合

Chat 原先在 [context.ts](../../../apps/graph-agent/src/server/chat/context.ts) 内拼接正文。专项将英文模板、区块注册表和 Chat 配方放入[内置资源包](../../../apps/graph-agent/resources/prompts/)，由两个宿主共用。构建时检查引用和变量，加载时校验文件和摘要。资源不可用时拒绝本次准备，保留模型配置入口。

`PromptLoader` 发布不可变版本，`PromptComposer` 按配方顺序和工具条件选择区块，将稳定前缀与动态资料分开，记录来源、修订和省略原因。变量只展开一次。`PromptCompiler` 把组合结果交给 Core 编码到各协议的系统槽位。模板和注入条件见[提示词架构](../../graph-agent/design/08_prompt-system.md#2-配置驱动的提示词架构)。

## 单轮 Chat 与逐步组合

[请求准备](../../../apps/graph-agent/src/server/chat/service.ts)从同一份宿主快照生成环境文本和预览字段，包含时间、时区、运行环境、模式、模型与可用窗口。Chat 使用受限身份，只为本轮可用的工具注入指导。搜索指导使用供应商原名，不把已过滤的本地工具列为可用能力。单轮 Chat 持续读取同一次请求中的多段回复。

接入 [Agent Loop](../agent-loop/design.md) 后，每一步由宿主提供绑定、有效工具、获准历史和已配对结果。绑定与稳定输入不变时复用前缀，新增结果只进入对话资料。裁剪保留工具调用和结果配对，必需区块仍超窗时返回 `context-insufficient`，不发送请求。每次调用关联自己的组合快照。

## 每次请求的输入边界

单轮 Chat 已使用组合器。以下第二步与重试行为在 [PROMPT-1.3](./implementation-plan.md#prompt-13) 和 [LOOP-1.2](../agent-loop/implementation-plan.md#loop-12) 联调。

| 输入 | 组合规则 | 变化时的处理 |
| --- | --- | --- |
| 资源版本、模式与宿主规则 | 按配方建立稳定前缀，保留来源 | 只更新时间时前缀保持一致。资源、模式或有效指导变化时重新求值 |
| 生效工具 | 只按本次过滤后的清单注入指导 | 搜索不再适用时移除搜索指导，不能仅根据预置推断可用性 |
| 对话历史与本轮结果 | 作为资料，保留工具请求和结果的配对 | 先裁剪可选内容。必需内容放不下时返回容量错误 |
| 调用快照 | 向宿主返回实际使用的区块、版本、来源和裁剪信息 | 每次尝试单独关联，旧快照不受下一次准备影响 |

例如模型配置里保留了搜索工具，账号切换后新端点不支持它。新的独立请求应按新绑定组合。若正在尝试继续旧轮次，宿主先核对原生项的绑定指纹，失配即停止，不能通过重组提示词继续发送旧材料。

## 标准 Work

项目与执行目标就绪后，按生效策略加入项目指令和执行环境。Chat 不读取这些资料。子模式、记忆、Skill 与 MCP 的增量指导随相应功能接入。
