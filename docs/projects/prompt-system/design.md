# GraphAgent 提示词系统专项设计

[实施方案](./implementation-plan.md)

## 内置资源与组合

Chat 原先在 [context.ts](../../../apps/graph-agent/src/server/chat/context.ts) 内拼接正文。专项将英文模板、区块注册表和 Chat 配方放入[内置资源包](../../../apps/graph-agent/resources/prompts/)，由两个宿主共用。构建时检查引用和变量，加载时校验文件和摘要。资源不可用时拒绝本次准备，保留模型配置入口。

`PromptLoader` 发布不可变版本，`PromptComposer` 按配方顺序和工具条件选择区块，将稳定前缀与动态资料分开，记录来源、修订和省略原因。变量只展开一次。`PromptCompiler` 把组合结果交给 Core 编码到各协议的系统槽位。模板和注入条件见[提示词架构](../../graph-agent/design/08_prompt-system.md#2-配置驱动的提示词架构)。

## 单轮 Chat 与逐步组合

[请求准备](../../../apps/graph-agent/src/server/chat/service.ts)从同一份宿主快照生成环境文本和预览字段，包含时间、时区、运行环境、模式、模型与可用窗口。Chat 使用受限身份，只为本轮可用的工具注入指导。搜索指导使用供应商原名，不把已过滤的本地工具列为可用能力。单轮 Chat 持续读取同一次请求中的多段回复。

接入 [Agent Loop](../agent-loop/design.md) 后，每一步由宿主提供绑定、有效工具、获准历史和已配对结果。绑定与稳定输入不变时复用前缀，新增结果只进入对话资料。裁剪保留工具调用和结果配对，必需区块仍超窗时返回 `context-insufficient`，不发送请求。每次调用关联自己的组合快照。

## 标准 Work

项目与执行目标就绪后，按生效策略加入项目指令和执行环境。Chat 不读取这些资料。子模式、记忆、Skill 与 MCP 的增量指导随相应功能接入。
