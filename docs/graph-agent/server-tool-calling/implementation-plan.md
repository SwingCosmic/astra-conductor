# GraphAgent 服务端工具调用配置实施方案

**阶段一至三（配置契约、供应商预置、保存继承预览、本地同名过滤纯函数与模型编辑器 UI）已完成，后续 Chat 单轮与 Agent Loop 接入待实施。** 本专项交付模型配置、供应商预置、按协议预览和可独立测试的原名与标准名过滤规则。真实 Chat 接入、Chat 提示词适配与 Agent Loop 联调单列在末节。字段、适用条件和优先级以[模型配置通用设计](../../common/core/provider/model-structure.md#服务端工具调用)为准。

当前模型页已有普通工具调用和并行工具调用两个能力项。模型服务按接入点与账号保存公共配置和端点覆盖，支持草稿模拟。现有 [Chat 上下文](../../../apps/graph-agent/src/server/chat/context.ts)限定单轮文本对话。前三阶段沿用现有服务和数据库，保持 Chat 的能力声明与[原生代理](../design/native-proxy.md)的透传行为。

## 资源基础

[模型预置](../../../apps/graph-agent/resources/presets/model/README.md)与[供应商预置](../../../apps/graph-agent/resources/presets/provider/README.md)分别位于 `apps/graph-agent/resources/presets/model/` 和 `provider/`，共用[清单校验脚本](../../../apps/graph-agent/scripts/refresh-presets-manifest.mjs)。原模型包的格式、修订和导入方式保持不变。千问 Token Plan 五项与 DeepSeek 指定型号的联网搜索已有数据分片，尚需接入模型服务。

## 阶段一　确定配置契约与供应商候选

契约和候选清单可并行准备。两者确定后，服务端实现和前端样例可并行开展。

1. 按[前端服务契约](../design/frontend-contract.md#4-模型配置命令与请求预览)在 [GraphAgent 模型契约](../../../packages/contract/src/graph-agent/models.ts)与[命令解析](../../../packages/contract/src/graph-agent/model-operations.ts)中补齐配置、草稿和预览字段。保存与两种预览共用输入校验。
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

按[能力与限制](../ui/model-configuration/interaction.md#能力与限制)扩展 [ModelFactsPanel.vue](../../../apps/graph-agent/ui/src/components/models/ModelFactsPanel.vue)。阶段二完成后联调，以下各项通过即完成配置专项。

1. 接入开关、预置搜索与多选、手填行、可选标准名、协议选择、来源和重置。复用现有草稿、切换提醒与字段错误定位。
2. 在请求预览中展示当前协议的匹配和排除原因。将服务端配置标明为支持信息，避免把预览描述成已经执行的工具调用。
3. 在 `apps/graph-agent/test/models/` 和 `apps/graph-agent/ui/test/` 增加回归用例，覆盖 Web 和 Electron 使用的同一套模型服务与编辑器。

- [x] 普通工具调用为未知或不支持时，文本生成模型仍能单独编辑服务端工具。其他类型隐藏该项。
- [x] 搜索 `web_extract` 能找到千问网页抓取，选中后带入映射，允许修改、清空或移除整行。无预置时可手填仅适用 Messages 的工具。关闭再开启恢复原列表，清空后显示空状态。
- [x] 同时修改工具、调用参数和价格，填错工具名时保留全部草稿。修正并保存后重新打开，值、来源和预览一致。
- [x] 刷新目录、更换参考型号和更新预置不改写选择。现有 Chat 请求、提示词和透明代理传入的 `tools` 均保持原行为。

## 后续 Chat 与 Agent Loop 接入

按 [Chat 中的服务端工具](../design/04_tool-execution.md#chat-中的服务端工具)分三步交付。仅在单次响应内完成的服务端工具先接入单轮 Chat，随后按[08 提示词系统](../design/08_prompt-system.md)适配 Chat 的提示词与环境快照，混合工具和暂停续写再与 Agent Loop 联调。

### Chat 单轮接入

1. 扩展 [Chat 请求准备](../../../apps/graph-agent/src/server/chat/service.ts)与上下文生成，关联获准工具和准备上下文，替换固定的「无网络搜索」提示。接入阶段二过滤、供应商声明编码与出站校验。扩展[原生响应解析](../../../apps/graph-agent/ui/src/services/native-chat-reply.ts)，展示服务端活动、来源和失败状态。

- [ ] 自动触发项无重复声明，需声明项只发送一份原生定义。强制指定的本地工具被排除时明确报告冲突，不静默改变执行方。
- [ ] 工具未适配或本轮不可用时不误删同名合法本地项。更换绑定重新计算。策略禁止且无法阻止上游自动执行时，该绑定停止出站。
- [ ] 同一次搜索的流式增量和终态快照只展示、计费一次。返回最终答案时不额外请求模型，仅有服务端结果时不误报空回复。

### Chat 提示词与环境快照适配

依赖 Chat 单轮接入。[当前 Chat 上下文](../../../apps/graph-agent/src/server/chat/context.ts)在代码内拼接系统提示词，本步按 08 将提示词正文迁入资源包，范围限于单轮 Chat 用到的部分。各协议原生系统槽位的编码方式不变；条件引擎、预算裁剪和 Work 模式提示随 Agent Loop 的接入补齐。

1. 按[资源包目录结构](../design/08_prompt-system.md#21-资源包目录结构)在 `apps/graph-agent/resources/prompts/` 建立 Chat 使用的最小子集：清单、注册表、`chat` 配方以及 Chat 模式和环境模板。清单登记修订号与逐文件 SHA-256，维护方式与预置清单一致。`context.ts` 改为读取模板并填入参数，现有提示词正文迁入模板。
2. 模板内容按[模式提示词](../design/08_prompt-system.md#31-模式提示词定位预算与编写要点)中 `Chat` 一行的要点编写。单轮切片的 `supportsMultiMessage` 取 `false`，提示词不包含分条回复的要求。
3. 能力声明由本轮生效的服务端工具清单生成，与原生声明使用同一份清单。未启用服务端工具时，声明本轮没有可用工具、不能编造检索结果；启用时列出生效的工具名，并按[Web 搜索调用指导](../design/08_prompt-system.md#85-web-搜索与网页研究调用指导)要求直接使用上游返回的结果并引用真实来源。工具名作为数据填入模板。
4. 环境快照按[环境事实与缓存策略](../design/08_prompt-system.md#41-环境事实与缓存策略)的 Chat 范围输出：日期与时区、执行环境的 OS 与架构、当前模式与安全策略、模型与窗口上限，不含终端和代码仓库字段。稳定内容与实时时间分开组织；[环境与请求预览](../test-chat-selection/design.md#51-compose服务端权威-chat-模式提示词与环境快照)同步显示组合后的提示词。用户语言偏好待应用提供对应设置项后补充。
5. 在 `apps/graph-agent/test/chat/` 更新依赖提示词文案的断言，并增加用例覆盖下列验收。

- [ ] `apps/graph-agent/src/server/chat/` 的源码中不再有提示词正文，系统提示由 `apps/graph-agent/resources/prompts/` 下的模板组合生成，写入各协议原生系统槽位的内容与准备结果中的 `systemPrompt` 一致。
- [ ] 未启用服务端工具时，提示词声明本轮没有可用工具。启用后列出生效的工具名和搜索指导，固定的「无网络搜索」声明不再出现；关闭开关或更换协议后，提示词随生效清单变化。
- [ ] 环境快照与提示词中的环境内容来自同一份数据，不含凭据、终端和代码仓库字段；「环境与请求预览」显示组合后的提示词。
- [ ] 模板缺失或与清单不符时，Chat 准备返回明确错误并记录诊断，模型配置等其他功能照常可用。

### Agent Loop 接入

依赖以上两步。

1. 将[当前单轮输入组装](../../../apps/graph-agent/ui/src/services/native-chat-body.ts)扩展为支持受信任的历史和续写项。由宿主执行循环消费结构化事件、判定终态、配对本地结果并管理预算。前端仅展示获准内容，不能用渲染文本还原执行状态。

- [ ] 服务端工具成功、失败或返回流式事件时均不触发同名本地执行。其他本地工具仍按原调用 ID 配对并完成权限校验。
- [ ] Messages 返回 `pause_turn` 时按预算续传原消息。Responses 混合搜索结果和本地函数请求时，仅回填本地结果。取消、超过步数或预算耗尽后停止续写。
