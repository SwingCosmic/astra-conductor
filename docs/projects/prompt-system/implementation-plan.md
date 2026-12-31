# GraphAgent 提示词系统实施方案

[专项设计](./design.md)

**PROMPT-1.1、PROMPT-1.2 已完成。[逐步组合](#prompt-13)与[标准 Work](#prompt-2) 待实施。** [Chat 上下文](../../../apps/graph-agent/src/server/chat/context.ts)已从代码内拼接正文迁到[内置资源包](../../../apps/graph-agent/resources/prompts/)，按本轮生效清单组合工具指导。模板与组合规则见[提示词系统设计](../../graph-agent/design/08_prompt-system.md)，输入来源和快照归属见[执行层的提示词组合](../../graph-agent/design/03_agent-loop-dispatch-and-execution.md#5-提示词组合)。

## 第一批 Work 模式实现前

先用无工具的 Chat 建立资源加载、组合和编译框架，再读取[单轮 Chat](../server-tool-calling/implementation-plan.md#tools-4)已有的生效清单完成适配，最后与 [Agent Loop 第一批](../agent-loop/implementation-plan.md#第一批-work-模式实现前)联调同轮推进。

<a id="prompt-11"></a>

### PROMPT-1.1　同一份配置在两端生成一致的提示词

先在无工具场景建立可复用的加载和编译路径。资源损坏时，用户仍应能打开模型配置定位问题。 [设计依据](./design.md#内置资源与组合)

1. 按[资源包目录结构](../../graph-agent/design/08_prompt-system.md#21-资源包目录结构)在 `apps/graph-agent/resources/prompts/` 建立 `manifest.json`、`registry.json`、`recipes/chat.json` 及 Chat 使用的宿主规则、模式、环境和搜索指导模板。沿用预置清单的维护方式，登记资源包修订号和逐文件 SHA-256。
2. 在 GraphAgent 服务端实现 `PromptLoader`。构建时检查配方引用、模板变量和注册表声明，加载时校验清单和文件，校验通过后发布不可变的资源版本。
3. 按[装配与编译管线](../../graph-agent/design/08_prompt-system.md#22-kv-缓存优先装配与编译管线)实现 `PromptComposer` 与 `PromptCompiler`。组合器按配方顺序求值 `injectWhen` 和 `requiresTools` 等[注入条件](../../graph-agent/design/08_prompt-system.md#23-核心配置与条件契约)，区分稳定前缀与动态数据，单遍渲染并保留来源、修订及省略原因。编译器将组合结果交给 Core 按现有协议编码。

**验收条件**

- [x] 固定资源和输入快照时，Web 与 Electron 的区块顺序和内容一致。只改变本地时间，稳定前缀不变。
- [x] 未声明的模板变量或不存在的单元引用无法通过构建校验。工具名等数据中的 `{{...}}` 不会被再次求值。
- [x] 运行时模板缺失或摘要不符，Chat 准备返回明确错误并记录脱敏诊断，应用仍可启动并使用模型配置。

<a id="prompt-12"></a>

### PROMPT-1.2　发送前能看清本次环境和可用工具

依赖 PROMPT-1.1 与 [TOOLS-4](../server-tool-calling/implementation-plan.md#tools-4)。用同一输入比对预览与出站内容，避免提示词承诺当前账号无法使用的工具。 [设计依据](./design.md#单轮-chat-与逐步组合)

1. 将 `context.ts` 中的提示词正文迁入英文模板，保留 Chat 身份与 `chat-restricted` 边界，按[模式提示词的编写要点](../../graph-agent/design/08_prompt-system.md#31-模式提示词定位预算与编写要点)引导简短自然的回复。`supportsMultiMessage: false` 只省略主动分条回复的提示。单轮限定宿主不自动发起下一次推理。上游在同一次请求中可执行多次工具调用并返回多条响应，客户端持续读取并按序展示。
2. 让 [Chat 请求准备](../../../apps/graph-agent/src/server/chat/service.ts)向组合器提供本轮已知的服务端工具，按供应商原名列出可用项。区分本地工具权限与上游能力，清单为空时只说明宿主未挂载本地工具，禁止编造工具调用或检索结果。搜索可用时注入[搜索指导](../../graph-agent/design/08_prompt-system.md#85-web-搜索与网页研究调用指导)，要求使用上游结果、引用真实来源，避免重复检索。
3. 按[环境事实与缓存策略](../../graph-agent/design/08_prompt-system.md#41-环境事实与缓存策略)从同一份宿主快照生成环境区块和 `environment`。快照包含本地日期时间与时区、执行环境的 OS、架构与宿主形态、模式与安全策略、模型与端点、已知的上下文窗口和输出上限。[环境与请求预览](../test-chat-selection/design.md#52-prepare上下文初始化与各协议原生槽位编码)与发送共用同一套组合逻辑。
4. 更新 [提示词测试](../../../apps/graph-agent/test/chat/prompts.test.ts)中依赖旧文案的断言，用固定时钟和不同协议的生效清单核对预览与出站内容。

**验收条件**

- [x] `apps/graph-agent/src/server/chat/` 内不再保留提示词正文。四个聊天协议的[原生系统槽位](../../graph-agent/design/native-proxy.md#1-原生聊天代理入口与上下文状态-id)中的文本与本次准备结果的 `systemPrompt` 一致。
- [x] 启用服务端搜索时出现原生工具名和引用指导。关闭开关或换到不匹配的协议后，相关指导消失，提示词仍允许使用上游自行提供的能力。被过滤的同名本地工具没有残留指导。
- [x] 「环境与请求预览」显示组合后的提示词，环境区块与 `environment` 一致，均不含凭据、终端或代码仓库字段。
- [x] 一次请求中多次服务端调用与多段回复交错时，完整展示各段公开内容。重复终态不会重复显示，同一序号在不同响应中复用时保留各自结果，宿主不追加模型请求。

<a id="prompt-13"></a>

### PROMPT-1.3　让下一步读到完整结果并保留宿主约束

模型需要使用上一步的结果。对话过长时，必须让宿主知道哪些内容已被裁剪、当前请求是否仍可安全发出。 [设计依据](./design.md#每次请求的输入边界)

依赖 PROMPT-1.2 和 [LOOP-1.1](../agent-loop/implementation-plan.md#loop-11)。本阶段独立核对组合产物，联合场景在 [LOOP-1.2](../agent-loop/implementation-plan.md#joint-chat) 验收。

1. 每一步由宿主传入当前绑定、有效工具、获准的历史与已配对结果，按[组合结构](../../graph-agent/design/03_agent-loop-dispatch-and-execution.md#52-组合结构)分开处理宿主指令和对话资料。
2. 按[上下文窗口与裁剪规则](../../graph-agent/design/03_agent-loop-dispatch-and-execution.md#53-上下文预算与裁剪)检查输入是否超出模型窗口，裁剪时保留完整的工具调用与结果配对。将实际使用的区块、来源、版本和裁剪信息交给 Loop，按调用关联[提示词快照](../../graph-agent/design/03_agent-loop-dispatch-and-execution.md#54-promptsnapshot)。

**验收条件**

- [ ] 同一轮内使用相同绑定进入下一步时复用稳定前缀，新增工具结果只进入对话资料。切换绑定后发起独立请求，按新绑定重新组合，旧调用的快照保持不变。
- [ ] 可选内容裁剪后仍放不下必需区块时，返回 `context-insufficient`，不发送缺失宿主规则或拆散工具配对的请求。

用户语言偏好、主动分条发送和附件边界随相应设置与会话能力开放，新工具进入生效清单后再注入对应指导。

<a id="prompt-2"></a>

## PROMPT-2　只在获准的 Work 请求中带入项目指令

第二批依赖 PROMPT-1.3 和标准 Work 的项目策略。 [设计依据](./design.md#标准-work)

[标准 Work](../../graph-agent/design/07_modes-and-environment.md#33-work-工作模式与可叠加附加子模式)能提供项目、执行目标和生效策略后，复用首批框架组合标准 Work 提示词、获准的项目指令和执行环境，保持 Chat 的受限范围。

1. 按项目授权加载指令，将项目、目标环境和来源绑定到本次组合，重新检查上下文预算。
2. 用不同项目与权限组合核对快照。跨模式请求隔离由 [LOOP-2](../agent-loop/implementation-plan.md#loop-2) 统一验收。

**验收条件**

- [ ] 给定同一模型和两个配置不同的项目，各自只包含获准的指令与环境。撤销某项授权再准备时，对应内容不再出现，之前的快照不变。

**后续接入**

- `Plan`、`Spec`、`Goal`、`Swarm` 的增量提示词随各子模式分别落地。
- 任务要求、预算提醒和长任务指导随任务与预算能力落地。
- 项目 Skill、MCP、记忆、派发和上下文压缩所需的提示词随对应功能接入。
