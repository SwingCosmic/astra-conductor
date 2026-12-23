# 供应商预置

每个推理接入点使用一个 `<providerId>/<offeringId>.json` 分片。文件中的两个 ID 与路径一致。见[千问 Token Plan](./alibaba/aliyun-token-plan.json)和 [DeepSeek API](./deepseek/deepseek-api-key.json)。

分片的 `referenceUrls` 记录适用于该接入点的公开 HTTPS 来源。`tools` 列出[服务端工具调用](../../../../../docs/common/core/provider/model-structure.md#服务端工具调用)的候选项。

| 字段 | 规则 |
| --- | --- |
| `name`、`label` | 供应商原名和界面名称。原名在分片内唯一，区分大小写 |
| `standardName` | 可选的 GraphAgent 标准工具名，如 `web_extract`。留空时省略该键 |
| `protocols` | 非空的聊天端点 ID 列表，精确到明细协议 |
| `modelIds` | 可选的上游型号白名单。省略时按接入点提供候选，调用前仍须核对实际型号和权限 |
| `activation` | `automatic` 表示上游自动提供，`declaration` 表示需要适配器显式声明 |

清单采用 `schemaVersion: 1`。分片摘要为对解析后整个对象执行 `JSON.stringify` 所得 UTF-8 字节的 SHA-256，保留键序。发布新数据时调整本目录 `manifest.json` 的 `revision`，与[模型预置](../model/README.md)独立。

从 GraphAgent 目录运行 `node scripts/refresh-presets-manifest.mjs`，统一检查两类分片并更新有变化的清单。加 `--check` 只检查一致性，发现差异时以非零状态退出。
