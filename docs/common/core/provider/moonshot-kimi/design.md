# Kimi Code 与 Moonshot 开放平台绑定设计

2026-12-02 接入。本文维护 Moonshot（Kimi）三个接入点的绑定设计：接入点形态、客户端身份边界、用量形态解析、套餐映射、设备标识与开放平台模型策略。供应商声明、注册与组合的通用规则见[Core 详细设计](../core-design.md)；接入实施与验收见 [implementation-plan.md](./implementation-plan.md)。

## Kimi 绑定

Kimi 贡献（2026-12-02 接入）包含三个接入点，归属 `providerId: "moonshot"`（供应商标识重构前为 `kimi`），形态是 `zai`（同一供应商的国内 / 国际两个订阅接入点）与 `openai`（订阅 + 按量 API）两种先例的组合：

| 接入点                  | 能力                     | 认证方式                                                                                     |  说明                                                                                                                                                  |
| ----------------------- | ------------------------ | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `kimi-code-cn`          | 账号 + 订阅用量          | `api-key`（默认标签页）、`device-code`（声明 `cli-identity` 布尔选项）                       |  Kimi Code 国内版：`api.kimi.com/coding/v1`、`auth.kimi.com`                                                                                           |
| `kimi-code-global`      | 账号 + 订阅用量          | 同上                                                                                         |  Kimi Code 国际版：`api.kimi.ai/coding/v1`、`auth.kimi.ai`（API 主机见官方模型配置文档；鉴权主机来自第三方观测，待验收确认）                           |
| `kimi-api-key`          | 模型目录 + 推理          | `api-key`（`connectionKind: "editable-routes"`，经 Key 连接创建账号）                        |  Moonshot 开放平台：`openai-chat` / `openai-responses` 根 `https://api.moonshot.cn/v1`，`anthropic-messages` 根 `https://api.moonshot.cn/anthropic/v1` |

地区与 `zai` 相同，是 Kimi 实现内部按 `offeringId` 解析端点的私有绑定（`providers/moonshot/regions.ts`），不出现在 descriptor、认证输入或账号元数据中。两个订阅接入点本轮只提供账号与用量：供应商虽声明 `model-catalog` / `inference`（由 `kimi-api-key` 承载），但这两个接入点的模型策略不带路由，`resolveModelRoutes` 返回空，不参与目录与推理；Kimi Code 端点上的推理与预置列为后续接入内容。

**客户端身份**是本接入的核心边界。Kimi Code 订阅按官方社区规范“仅限交互式使用、兼容主流编程工具”，同时明确禁止伪造或篡改客户端身份（海外指引注明篡改 User-Agent 可能导致会员权益暂停）。上游 OmniRoute 对授权、刷新与用量请求无条件携带官方 CLI 指纹（`X-Msh-Platform: kimi_code_cli` 与 `kimi-code-cli/<version>`），本项目不沿用：默认以真实身份 `astra-conductor` 发起设备码授权、令牌刷新与 `/usages` 查询（只携带事实性的设备字段）；CLI 指纹改为设备码认证方式上的声明式选项 `cli-identity`，仅当用户显式开启时记录 `publicMetadata.clientIdentity = "kimi-code-cli"`，此后的刷新与用量读取沿用授权时的选择。

其余绑定事实：

- 用量读取 `GET {apiBaseUrl}/usages` 有两种生产形态，叶子层同时解析：计数形态（`usage` 为周窗口、`limits[]` 为各自独立的滚动窗口，键由窗口时长派生，如 `code_5h` / `code_7d`，`rawAmounts` 为真）与比例池形态（`usages.limit_5h` / `limit_7d` / `limit_month_total` / `limit_month_code`，字段 `used_ratio` + `reset_time`，百分比合成刻度）。同一窗口两种形态并存时，只有计数是真实读数、重置时刻相差不超过 2 秒且计数更耗尽才保留计数，其余以有效比例池为准（来源：CodexBar 线上 issue #3694 / #3754 / #4306 的合并规则）。`limit_month_total` 是与 Kimi 其余功能共享的月度总额度窗口（`month_total`）；`limit_month_code` 只是其中 Kimi Code 的占用，作为附加信息 `month-code-share` 输出。utilization 回退形态同样是百分比合成刻度。加油包（`boosterWallet`）的余额和币种写入 `extraCredits` 聚合余额，`extra-usage` 状态、`monthly-used`、`monthly-limit` 保留在 `extras`。上游支付方式等非白名单字段不进入快照。
- 无额度账号（2026-12-02 真实账号验证）：Free 账号的返回既没有会员等级也没有任何窗口。已连接但无窗口是成功形态，快照的分组为空，由 PolyQuota 卡片在用量区显示“当前订阅暂无额度信息”；返回体只剩未知键时抛出带顶层键名的上游错误（`用量返回形态未识别`），不把形态漂移伪装成无额度。
- 套餐标识是叶子层映射后的档位名：上游未给出等级（缺省或 `LEVEL_UNSPECIFIED`）时为空串，公开快照不显示套餐标签；适配器在“无等级且无任何窗口”时归为 `free`（官方口径：Kimi Code 仅新套餐 Plus 及以上、旧套餐 Andante 及以上可用，Free 与 Go 不含编程额度；Go 账号是否带等级待验证）。旧档 `Allegro` 等按 `legacy` 保留，新档倍率以 Plus 为基准 1（`go` 0.5、`plus` 1、`pro` 2、`max` 7、`ultra` 14，`published`：官方会员定价页的 Agent 额度倍数相对 Go 为 2 / 4 / 14 / 28，Kimi Code 与会员共享同一额度），详见[套餐目录目标](../../../../projects/2026-10-drift-review/plan-catalog-target.md) 第 9 节。
- 设备标识：Kimi 按设备签发并在每次刷新旋转令牌，授权与刷新必须复用同一 `deviceId`。稳定标识保存在产品设置库（`provider.kimi.deviceId`，供应商标识重构不改此键名），设备名称 / 型号 / 系统版本随授权结果写入 `publicMetadata`；这些键与 `clientIdentity` 一并列入共享凭据的订阅声明（`subscriptionClaims` 按 `offeringId` 索引的 `kimi-code-cn` / `kimi-code-global`），共享模式下刷新同样可用。
- 账号稳定身份：API Key 账号为 `kimi-code:<region>:<sha256 指纹>`；设备码账号优先取访问令牌 JWT 的 `sub`，缺失时退回 refresh token 指纹（跨重新授权不稳定，属降级形态）。刷新提前量走 `provider-expiry-window`；API Key 账号没有过期与刷新协议，`canUseCurrentCredentials` 恒为真。
- 开放平台策略 `kimiApiKeyModelPolicy`：K3 系列思考始终开启（拒绝关闭与 `low / high / max` 之外的强度）、推理输出为完整思考内容；采样参数由服务端固定（`temperature` 1.0、`top_p` 0.95、`n` 1、两项 penalty 0），编译请求丢弃所设温度与 top P 并告警，原生代理请求体中的这些字段由 `forbiddenFields` 显式拒绝；Chat Completions 额外禁止 `thinking` 开关字段。Moonshot 的 Messages 端点同样是 Bearer 鉴权，`transformAuthHeaders` 把 `x-api-key` 换成 `Authorization: Bearer`（自定义供应商显式选择鉴权头时尊重其选择）。
- 模型预置的 `vendor` 为 `moonshot`，与 `providerId` 一致，`moonshot` 家族的预置（`kimi-k3` / `kimi-k3.1-pro` / `kimi-k3.1-pro-highspeed`）经 `matchesVendor` 直接按 `providerId` 命中 `kimi-api-key`。

[Kimi 组合工厂](../../../../../packages/core/src/providers/moonshot/bundle.ts) · [Kimi 适配器](../../../../../packages/core/src/providers/moonshot/adapter.ts) · [Kimi 策略](../../../../../packages/core/src/providers/moonshot/model-policy.ts) · [特征测试](../../../../../packages/core/test/kimi-adapter.test.ts)
