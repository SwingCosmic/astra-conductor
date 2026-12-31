# GraphAgent 服务端工具调用专项设计

用户可以为模型配置供应商托管的工具，预览哪些会生效，并在回答中看到上游报告的活动。这里的服务端工具由供应商执行。GraphAgent 负责声明和展示，宿主本地函数另行授权。

| 属性 | 内容 |
| --- | --- |
| 类型与主责 | 服务端工具配置与单轮调用 · GraphAgent 模型服务 |
| 涉及产品与模块 | GraphAgent Web 与 Electron · 供应商预置、模型编辑器、Contract、Chat、Core |
| 关联领域与产品阶段 | [模型工具规则](../../common/core/provider/model-structure.md#服务端工具调用) · [工具执行](../../graph-agent/design/04_tool-execution.md#chat-中的服务端工具) · [路线图 2.1](../../graph-agent/roadmap.md#步骤-21-基础-agent-loop-与文件终端工具) |
| 实施入口 | [阶段与验收](./implementation-plan.md) · [跨专项依赖](../README.md#跨专项依赖) |

## 影响范围

| 领域与入口 | 处理方式 | 本次责任 |
| --- | --- | --- |
| [供应商预置](../../../apps/graph-agent/src/server/models/provider-presets.ts) | 新增 | 提供按接入点隔离的候选，不覆盖用户选择 |
| [配置契约](../../../packages/contract/src/graph-agent/models.ts)和[编辑器](../../../apps/graph-agent/ui/src/components/models/ModelFactsPanel.vue) | 修改 | 保存用户意图、显示继承与排除原因 |
| [Core 声明规则](../../../packages/core/src/providers/model-server-tools.ts)与[请求准备](../../../apps/graph-agent/src/server/chat/server-tools.ts) | 联合解析 | 由实际绑定决定可用项，再过滤同名本地候选 |
| [提示词](../prompt-system/design.md)与[执行循环](../agent-loop/design.md) | 消费 | 分别使用生效清单生成指导、限制派发，供应商回执无需本地重做 |

模型服务按接入点与账号保存公共配置和端点覆盖，并按协议模拟草稿。[Chat 请求准备](../../../apps/graph-agent/src/server/chat/service.ts)在已保存配置上核对实际绑定及原生声明条件，实际生效项可在「环境与请求预览」查看。

## 资源基础

[模型预置](../../../apps/graph-agent/resources/presets/model/README.md)与[供应商预置](../../../apps/graph-agent/resources/presets/provider/README.md)分别位于 `apps/graph-agent/resources/presets/model/` 和 `provider/`，共用[清单校验脚本](../../../apps/graph-agent/scripts/refresh-presets-manifest.mjs)。原模型包的格式、修订和导入方式保持不变。[模型服务](../../../apps/graph-agent/src/server/models/provider-presets.ts)已从供应商分片读取千问 Token Plan 五项工具与 DeepSeek 指定型号的联网搜索候选。

## 保存与预览

工具配置随模型草稿一次提交。按账号端点、账号公共层、接入点端点、接入点公共层的顺序取首个明确设置的对象。关闭或空表可屏蔽继承，重置后重新继承。预置更新不改写已保存的选择。来源缺失或协议不匹配时保留原行并显示排除原因。

模型配置页按草稿目标展示候选与过滤结果。手填工具只能指定名称、可选标准名和协议，不能提交原生请求片段。预置候选的协议限制同样适用于手填同名项。完整适用条件见[模型结构](../../common/core/provider/model-structure.md#服务端工具调用)。

## 从草稿到实际执行

以千问的 `web_extractor` 映射为 `web_extract` 为例，原名用于上游协议，标准名用于本地识别。

| 观察位置 | 能确定的事实 | 不应据此推断的行为 |
| --- | --- | --- |
| 模型编辑器 | 用户已选原名、映射与协议 | 预置存在就一定能在当前账号执行 |
| 草稿预览 | 模拟配置在目标协议下的候选和排除原因 | 草稿已经保存或工具已经执行 |
| Chat 请求准备 | 结合实际型号、搜索开关、思考要求及协议适配得到生效项 | 上游一定调用了声明的工具 |
| 原生响应 | 供应商实际报告的活动、结果和用量 | 同名本地函数还需再执行一次 |

只有本轮有效时才排除原名或标准名命中的本地候选。若当前端点不支持该声明，保留本地候选供宿主继续做权限校验。用户强制选择的本地项被排除时报告冲突，不能无提示地切换执行方。

## 单轮 Chat

准备时按实际账号、接入点、型号和明细协议解析已保存配置。[工具过滤](../../../apps/graph-agent/src/server/models/server-tool-filter.ts)仅对本轮生效的服务端原名和标准名排除冲突的本地工具。强制指定项发生冲突时明确报告原因。上游自动触发的工具无需重复声明，需要声明的工具由 Core 按协议编码。清单与选择约束绑定到一次性准备上下文，出站时再次校验。

[翻译执行器](../../../apps/graph-agent/src/server/chat/stream/TranslationExecutor.ts)归并同一活动的流式增量和终态，保留来源、结果与失败信息。仅有上游工具回执时仍展示公开结果，工具次数以上游报告为准。本地派发与同轮推进归属 [Agent Loop](../agent-loop/design.md)。
