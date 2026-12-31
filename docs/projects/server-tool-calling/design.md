# GraphAgent 服务端工具调用专项设计

[实施方案](./implementation-plan.md)

模型服务按接入点与账号保存公共配置和端点覆盖，并按协议模拟草稿。[Chat 请求准备](../../../apps/graph-agent/src/server/chat/service.ts)在已保存配置上核对实际绑定及原生声明条件，实际生效项可在「环境与请求预览」查看。

## 资源基础

[模型预置](../../../apps/graph-agent/resources/presets/model/README.md)与[供应商预置](../../../apps/graph-agent/resources/presets/provider/README.md)分别位于 `apps/graph-agent/resources/presets/model/` 和 `provider/`，共用[清单校验脚本](../../../apps/graph-agent/scripts/refresh-presets-manifest.mjs)。原模型包的格式、修订和导入方式保持不变。[模型服务](../../../apps/graph-agent/src/server/models/provider-presets.ts)已从供应商分片读取千问 Token Plan 五项工具与 DeepSeek 指定型号的联网搜索候选。

## 保存与预览

工具配置随模型草稿一次提交。按账号端点、账号公共层、接入点端点、接入点公共层的顺序取首个明确设置的对象。关闭或空表可屏蔽继承，重置后重新继承。预置更新不改写已保存的选择。来源缺失或协议不匹配时保留原行并显示排除原因。

模型配置页按草稿目标展示候选与过滤结果。手填工具只能指定名称、可选标准名和协议，不能提交原生请求片段。预置候选的协议限制同样适用于手填同名项。完整适用条件见[模型结构](../../common/core/provider/model-structure.md#服务端工具调用)。

## 单轮 Chat

准备时按实际账号、接入点、型号和明细协议解析已保存配置。[工具过滤](../../../apps/graph-agent/src/server/models/server-tool-filter.ts)仅对本轮生效的服务端原名和标准名排除冲突的本地工具。强制指定项发生冲突时明确报告原因。上游自动触发的工具无需重复声明，需要声明的工具由 Core 按协议编码。清单与选择约束绑定到一次性准备上下文，出站时再次校验。

[翻译执行器](../../../apps/graph-agent/src/server/chat/stream/TranslationExecutor.ts)归并同一活动的流式增量和终态，保留来源、结果与失败信息。仅有上游工具回执时仍展示公开结果，工具次数以上游报告为准。本地派发与同轮推进归属 [Agent Loop](../agent-loop/design.md)。
