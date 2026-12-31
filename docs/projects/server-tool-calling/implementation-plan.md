# GraphAgent 服务端工具调用实施方案

**配置阶段一至三与[Chat 单轮接入](#chat-单轮接入)已完成。** 本专项覆盖模型配置、供应商预置、按协议预览、同名过滤和单轮 Chat 的服务端工具调用。字段、适用条件和优先级以[模型配置通用设计](../../common/core/provider/model-structure.md#服务端工具调用)为准。

模型服务按接入点与账号保存公共配置和端点覆盖，并按协议模拟草稿。[Chat 请求准备](../../../apps/graph-agent/src/server/chat/service.ts)在已保存配置上核对实际绑定及原生声明条件，实际生效项可在「环境与请求预览」查看。

## 资源基础

[模型预置](../../../apps/graph-agent/resources/presets/model/README.md)与[供应商预置](../../../apps/graph-agent/resources/presets/provider/README.md)分别位于 `apps/graph-agent/resources/presets/model/` 和 `provider/`，共用[清单校验脚本](../../../apps/graph-agent/scripts/refresh-presets-manifest.mjs)。原模型包的格式、修订和导入方式保持不变。[模型服务](../../../apps/graph-agent/src/server/models/provider-presets.ts)已从供应商分片读取千问 Token Plan 五项工具与 DeepSeek 指定型号的联网搜索候选。

## 阶段一　确定配置契约与供应商候选

契约和候选清单可并行准备。两者确定后，服务端实现和前端样例可并行开展。

1. 按[前端服务契约](../../graph-agent/design/frontend-contract.md#4-模型配置命令与请求预览)在 [GraphAgent 模型契约](../../../packages/contract/src/graph-agent/models.ts)与[命令解析](../../../packages/contract/src/graph-agent/model-operations.ts)中补齐配置、草稿和预览字段。保存与两种预览共用输入校验。
2. 在 GraphAgent 模型服务中按[供应商预置与协议](../../common/core/provider/model-structure.md#供应商预置与协议)装载独立清单，校验后按接入点索引。结合 Core 的路由和协议能力筛选候选。逐项核对 Codex、GLM、Grok Build 的触发条件，证据不足的组合保留为待核实项。
3. 在 `packages/contract/test/` 和 `apps/graph-agent/test/models/` 增加离线用例，覆盖协议限制、接入点隔离、型号差异和资源异常。

- [x] 旧草稿缺省新字段仍可解析。空白原名、非法标准名、重复原名、空协议集合、非聊天协议和额外请求字段均被拒绝，错误指向具体行或字段。
- [x] 供应商分片缺失、摘要不符或路径越界时不发布部分候选。模型包依然可用，导入和回滚模型包不切换供应商预置。
- [x] 千问 Token Plan 的 Responses 候选包含五个准确名称。Chat、Messages、旧 Coding Plan 和同型号的自定义中转站均不自动获得这组预置。
- [x] DeepSeek 两个型号按设计得到不同结果。GLM 视觉理解候选不改变原始输入模态，未核实的客户端条件不会被视为已满足。

## 阶段二　保存、解析与预览

依赖阶段一。以下文件均位于 [GraphAgent 模型服务](../../../apps/graph-agent/src/server/models/)。

1. 在 `drafts.ts`、`repository.ts` 中按[配置与继承](../../common/core/provider/model-structure.md#配置与继承)处理写入、重置和空层压缩。复用 `config_json` 和现有修订校验，随整份草稿一次提交。
2. 在 `resolution.ts`、`views.ts` 中区分本层覆盖、继承值与端点匹配结果。在 `request-preview.ts` 中复用草稿模拟并按预览目标重新解析。预览信息与上游请求体分开返回。
3. 按[请求组装与同名优先级](../../common/core/provider/model-structure.md#请求组装与同名优先级)提取纯函数，输入本轮已可用的服务端原名、可选标准名与本地工具清单，输出保留项和被排除的名称及依据。用离线样例验证，暂不挂到 Chat 出站路径。

- [x] 打开旧库默认关闭。只保存一个显式关闭项，重开后仍能屏蔽接入点默认值。重置后恢复继承，其他配置不变。
- [x] 四层设置不同列表，按优先级逐层重置，每次只出现命中层的列表。账号 A 的单端点修改不影响账号 B。自定义供应商拒绝写入全部账号范围。
- [x] 同一公共配置包含仅限 Responses 和仅限 Messages 的工具。两个预览各命中一项，Chat Completions 不命中。未保存草稿仅影响模拟结果，预览不访问供应商。
- [x] 伪造已知工具的协议范围或使用过期修订提交时整份保存失败。停用端点后原行仍可查看，切换模型类型后不参与匹配。
- [x] 千问 `web_extractor` 映射为 `web_extract` 后，本地同原名项与标准名项都被过滤，原生声明仍用 `web_extractor`。清空映射并重开，只过滤原名相同的项。
- [x] 多个服务端工具指向同一标准名时，本地对应项只移除一次。空集合、大小写不同或切换协议后无命中时，本地清单与顺序保持原样。

## 阶段三　模型编辑器与联合验收

按[能力与限制](../model-configuration/interaction.md#能力与限制)扩展 [ModelFactsPanel.vue](../../../apps/graph-agent/ui/src/components/models/ModelFactsPanel.vue)。阶段二完成后联调，以下各项通过即完成配置专项。

1. 接入开关、预置搜索与多选、手填行、可选标准名、协议选择、来源和重置。复用现有草稿、切换提醒与字段错误定位。
2. 在请求预览中展示当前协议的匹配和排除原因。将服务端配置标明为支持信息，避免把预览描述成已经执行的工具调用。
3. 在 `apps/graph-agent/test/models/` 和 `apps/graph-agent/ui/test/` 增加回归用例，覆盖 Web 和 Electron 使用的同一套模型服务与编辑器。

- [x] 普通工具调用为未知或不支持时，文本生成模型仍能单独编辑服务端工具。其他类型隐藏该项。
- [x] 搜索 `web_extract` 能找到千问网页抓取，选中后带入映射，允许修改、清空或移除整行。无预置时可手填仅适用 Messages 的工具。关闭再开启恢复原列表，清空后显示空状态。
- [x] 同时修改工具、调用参数和价格，填错工具名时保留全部草稿。修正并保存后重新打开，值、来源和预览一致。
- [x] 刷新目录、更换参考型号和更新预置不改写选择。现有 Chat 请求、提示词和透明代理传入的 `tools` 均保持原行为。

## Chat 单轮接入

**已完成。** 按 [Chat 中的服务端工具](../../graph-agent/design/04_tool-execution.md#chat-中的服务端工具)接入可在一次响应内完成的工具。本节交付本轮生效清单、原生请求和响应展示。能力声明见[提示词系统实施方案](../prompt-system/implementation-plan.md#阶段二-适配单轮-chat-与环境快照)，本地工具派发与同轮推进见 [Agent Loop 实施方案](../agent-loop/implementation-plan.md#阶段三-联调混合工具与暂停后继续)。

1. 在 [Chat 请求准备](../../../apps/graph-agent/src/server/chat/service.ts)中按实际绑定与模型配置确定已知服务端工具，复用[阶段二的过滤函数](../../../apps/graph-agent/src/server/models/server-tool-filter.ts)。将生效清单和工具选择约束绑定到一次性准备上下文，供预览、原生声明和出站校验共用。
2. 由 Core 按接入点和协议编码必要的声明，出站前拒绝客户端擅自增补工具或放宽选择约束。[原生透明代理](../../graph-agent/design/native-proxy.md)保留原生响应。
3. 通过[服务端翻译执行器](../../../apps/graph-agent/src/server/chat/stream/TranslationExecutor.ts)解析原生响应，合并 JSON 和流式响应中的同一工具活动，展示进度、来源、结果和失败状态。

- [x] 自动触发项无重复声明，需声明项只发送一份原生定义。强制指定的本地工具被排除时明确报告冲突，不静默改变执行方。
- [x] 工具未适配或本轮不可用时不误删同名合法本地项。更换绑定重新计算。模式工具集只约束本地派发，上游自动提供的工具无需重复声明，清单为空时也可发送。
- [x] 同一次搜索的流式增量和终态快照合并为一条活动，上游返回的累计用量只取一次。返回最终答案时不额外请求模型，仅有服务端结果时不误报空回复。

单轮 Chat 只展示上游报告的工具次数，避免把同一调用的多个事件重复计费。金额核算与结算随[预算与账本](../../graph-agent/design/native-proxy.md#4-后续预算与计量扩展边界)落地。
