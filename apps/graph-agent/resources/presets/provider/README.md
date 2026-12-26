# 供应商预置

每个推理接入点使用一个 `<providerId>/<offeringId>.json` 分片。文件中的两个 ID 与路径一致。见[千问按量 API](./alibaba/aliyun-api-key.json)、[千问 Token Plan](./alibaba/aliyun-token-plan.json)和 [DeepSeek API](./deepseek/deepseek-api-key.json)。

分片的 `referenceUrls` 记录适用于该接入点的公开 HTTPS 来源。`tools` 列出[服务端工具调用](../../../../../docs/common/core/provider/model-structure.md#服务端工具调用)的候选项。

| 字段            | 规则                                                                       |
| --------------- | -------------------------------------------------------------------------- |
| `name`、`label` | 供应商原名和界面名称。原名在分片内唯一，区分大小写                         |
| `standardName`  | 可选的 GraphAgent 标准工具名，如 `web_extract`。留空时省略该键             |
| `protocols`     | 非空的聊天端点 ID 列表，精确到明细协议                                     |
| `modelIds`      | 可选的上游型号白名单。省略时按接入点提供候选，调用前仍须核对实际型号和权限 |
| `activation`    | `automatic` 表示上游无需声明即可提供，`declaration` 表示需要适配器显式声明 |
| `rules`         | 可选的型号、地域和协议组合，按当前绑定筛选，`notes` 只作说明               |

[单轮 Chat](../../../../../docs/graph-agent/design/04_tool-execution.md#chat-中的服务端工具)按接入点、型号、地域、协议与配置选择工具。新增 `declaration` 工具时需确认 Core 已支持相应编码。`automatic` 工具不重复声明。上游还可能通过模型提示词提供清单之外的工具，本地配置开关和模式工具集无法限定上游的完整能力。

千问 Token Plan 的 Responses 内置工具使用 `declaration`。适配器在 `tools` 中声明当前型号支持的项，模型按需选择并执行。仅在提示词中列举名称无法启用这些工具。

清单采用 `schemaVersion: 1`。分片摘要为对解析后整个对象执行 `JSON.stringify` 所得 UTF-8 字节的 SHA-256，保留键序。发布新数据时调整本目录 `manifest.json` 的 `revision`，与[模型预置](../model/README.md)独立。

从 GraphAgent 目录运行 `node scripts/refresh-presets-manifest.mjs`，统一检查两类分片并更新有变化的清单。加 `--check` 只检查一致性，发现差异时以非零状态退出。
