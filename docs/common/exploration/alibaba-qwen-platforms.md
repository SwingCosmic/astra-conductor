# 阿里系平台接入探索报告：百炼、千问AI平台与 Qoder

| 项目     | 内容                                                                                                                                                                                                                   |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 状态     | 探索结论，作为供应商接入设计与实施方案的输入                                                                                                                                                                           |
| 更新日期 | 2026-12-22（第二批通道核对与评估追记，见第 5.4、5.5 节）                                                                                                                                                             |
| 研究范围 | 阿里云百炼 API Key（国内 / 国际）、百炼 Coding Plan 个人版、百炼 Token Plan 团队版、千问AI平台 API Key 与 Token Plan 个人版 / 团队版的用量通道，以及 Qoder 订阅额度的来源                                                   |
| 证据基线 | 官方文档（2026-12-21 抓取，定价 2026-12-22 复核）；`modelstudioai/cli` @ `13a3d852eb8eb90ab1549eda4f146ec627e6a877`；`@qianwenai/qianwen-cli@1.15.0` npm 包（`qianwen-cli-1.15.0.tgz`，sha256 `9f153e29779f4fff3084a06ee9b2c5962f0c59b3c064a88ca420664f8acde7ec`，仅对 `dist/bin/qianwen.js` 做文本取证，未执行）；`QwenLM/qwen-code` @ `6e6705d477f7`；`references/omniroute` @ `3ee283bb944d`；`references/zcode` @ `29628c9acdb8` 与本机 ZCode 运行时 v4.2.1 |
| 排除范围 | DashScope 原生 API、图像 / 视频 / 语音等非聊天协议、QwenCloud 国际站与 Qwen 账号（`chat.qwen.ai`）订阅的完整接入、Qoder 推理接入                                                                     |
| 实测情况 | 初次调研依据文档与源码。后续用户用订阅账号验证了同一份订阅和 API Key 跨入口可用。第 10 节列出仍需核对的范围。 |

本报告回答两个问题：这五个接入目标各自是什么产品、用什么密钥和端点；以及"带用量"在三方平台上究竟有没有可用的查询通道。仓库侧的接入落点与分批建议见第 8 节，需要先拍板的事项见第 9 节。采纳的规则后续写回[供应商平台总体设计](../core/provider/design.md)，本报告只保留来源与取舍。

## 1. 结论

> 首期范围已确定，见[三个 API Key 接入点设计](../core/provider/alibaba-qwen/design.md)和[实施方案](../core/provider/alibaba-qwen/implementation-plan.md)。第 8 节已更新按量地域划分，用量相关决策后置。

1. **百炼与千问AI平台为同一订阅提供两个入口。** 用户在所测账号上确认两边使用同一份订阅，推理 Key 可互用。原先根据域名不同推断密钥独立，现已修正。此结果不覆盖管理端登录、按量业务空间、跨地域调用、Qoder 或 Qwen 账号。
2. **推理接入全部可以落在现有协议族上。** 五个目标都是 OpenAI 兼容或 Anthropic 兼容端点加 Bearer 密钥，不需要新增 DashScope 协议族。需要处理的只有三件事：Anthropic 路由改用 Bearer、Coding Plan 不开放 Responses、按量端点使用可编辑路由。
3. **`sk-sp-` 套餐密钥查不到任何套餐的用量。** 官方百炼 CLI 的两个用量命令都要求控制台登录，密钥登录不产生控制台会话。用量只有三条通道：团队版走有官方文档的 OpenAPI（AccessKey 签名）；个人版与 Coding Plan 走控制台私有网关（需要阿里云账号 OAuth）；千问AI平台走其官方 CLI 的 Device Flow 管理登录。
4. **Qoder 的订阅额度来自 Qoder 自家平台**（`qoder.com` / `qoder.com.cn`，接口域 `openapi.qoder.sh`），与百炼、千问AI平台的 Token Plan 和 Coding Plan 无关。在 Qoder 里接入百炼或千问AI平台属于"自定义模型"，走的是另一本账。
5. **仓库侧是一个新供应商、三个接入点。** 图标 `alibaba` / `qwen` 与模型预置 `alibaba` 已存在，UI 对话框完全由目录驱动。通用缺口有两处：账号同时持有推理密钥与用量凭据的表达方式，以及 AccessKey 签名。第二批另注册订阅接入点 `aliyun-token-plan-subscription`（Device Flow），Key 连接接入点不承载订阅查询。
6. **用量通道已决策**：第二批先只实现新版 Token Plan，原生实现千问官方 CLI 同款 Device Flow 与管理接口查询，不需要安装 CLI（见[设计第 6 节](../core/provider/alibaba-qwen/design.md#6-订阅信息查询第二批)）。是否接入 Qoder 留待另议（见第 9 节）。2026-12-22 追记：个人版已按千问通道实现，团队版靠后；千问与百炼两条通道的对照见第 5.5 节。

## 2. 平台全景

| 账号体系                             | 站点                                                     | 产品                                                           | 密钥形态                     | 地域                                                   |
| ------------------------------------ | -------------------------------------------------------- | -------------------------------------------------------------- | ---------------------------- | ------------------------------------------------------ |
| 阿里云百炼（Model Studio）           | `bailian.console.aliyun.com` · `modelstudio.console.alibabacloud.com` | 按量付费 · Coding Plan · Token Plan 个人版 / 团队版            | `sk-`（按量）· `sk-sp-`（套餐） | 北京 · 新加坡 · 法兰克福 · 东京 · 香港 · 弗吉尼亚（按量） |
| 千问AI平台 · QwenCloud               | `platform.qianwenai.com` · `home.qwencloud.com`          | 按量付费 · Token Plan 个人版 / 团队版（不提供 Coding Plan）    | `sk-ws-` 或旧 `sk-` · `sk-sp-` | 北京 · 新加坡 · 法兰克福 · 东京 · 香港 · 弗吉尼亚       |
| Qoder                                | `qoder.com.cn` · `qoder.com`                             | 订阅额度（big model credits）                                  | PAT `pt-`                    | 中国 · 国际                                            |
| Qwen 账号                            | `chat.qwen.ai`                                           | Plus / Pro 订阅，供 Qwen Code 使用                             | Qwen OAuth                   | 国际                                                   |

```mermaid
flowchart LR
  U["用户"] -->|API Key| D["数据面<br/>compatible-mode/v1 · apps/anthropic"]
  U -->|AccessKey 签名| O["OpenAPI 控制面<br/>modelstudio.{region}.aliyuncs.com"]
  U -->|OAuth / Device Flow 管理登录| C["控制台网关<br/>console.* · cs-data.*"]
  D -. 仅推理与模型列表 .-> X["不能查用量"]
  O -->|GetSubscriptionStats| T["团队版 Credits"]
  C -->|zelda* 私有接口| P["个人版窗口 · Coding Plan 三窗口"]
```

三点关系需要特别说明，它们决定了接入点如何划分：

- **区分入口与计费产品。** CodexBar 曾记录团队版订阅在两边控制台可见。用户实测进一步确认了订阅 Key 的互通。官方关于 401 的提示针对混用按量和 Token Plan 的地址或密钥，不能据此推断同一套餐的两种官方地址互斥。
- **QwenCloud 是千问AI平台的国际站。** Qwen Code 把两者作为同一接入方式的两个平台选项（中国 — 千问AI平台 / 国际 — QwenCloud）。本报告以千问AI平台为主，QwenCloud 的端点列在第 3 节备查。
- **Coding Plan 只属于百炼。** 官方国际站导航已把它标为 "Coding Plan (legacy)"，Lite 档自 2026-03-20 停售，仅剩 Pro 档。

## 3. 端点与密钥

百炼官网将团队席位列在 [Token Plan 团队版](https://help.aliyun.com/zh/model-studio/token-plan-team-overview)，由管理员在[成员管理](https://bailian.console.aliyun.com/cn-beijing/subscription/uac-admin/organization/members/list)分配。个人和团队共用 Token Plan 推理域名，另售的 Coding Plan 使用独立域名。详见[官方地址表](https://help.aliyun.com/zh/model-studio/base-url)与[工具使用限制](https://help.aliyun.com/zh/model-studio/more-tools)。

以下地址为官方文档原文。Anthropic 一列是文档给出的 Base URL，不含 `/v1`；Claude Code 一类工具会自行拼接 `/v1/messages`。

| 产品                                  | 地域 | OpenAI 兼容 Base URL                                                 | Anthropic 兼容 Base URL                               | 密钥        |
| ------------------------------------- | ---- | -------------------------------------------------------------------- | ------------------------------------------------------ | ----------- |
| 百炼按量付费（业务空间专属） | 六地域 | `https://{WorkspaceId}.{region}.maas.aliyuncs.com/compatible-mode/v1` | `https://{WorkspaceId}.{region}.maas.aliyuncs.com/apps/anthropic` | `sk-` |
| 百炼 Coding Plan                      | 中国 | `https://coding.dashscope.aliyuncs.com/v1`                           | `https://coding.dashscope.aliyuncs.com/apps/anthropic` | `sk-sp-`    |
| 百炼 Coding Plan                      | 国际 | `https://coding-intl.dashscope.aliyuncs.com/v1`                      | `https://coding-intl.dashscope.aliyuncs.com/apps/anthropic` | `sk-sp-` |
| 百炼 Token Plan（个人版 / 团队版）    | 中国 | `https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1` | `https://token-plan.cn-beijing.maas.aliyuncs.com/apps/anthropic` | `sk-sp-` |
| 百炼 Token Plan（个人版 / 团队版）    | 新加坡 | `https://token-plan.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1` | `https://token-plan.ap-southeast-1.maas.aliyuncs.com/apps/anthropic` | `sk-sp-` |
| 千问AI平台按量付费                    | 六地域 | `https://{region}.maas.qianwenaiapi.com/compatible-mode/v1`        | `https://{region}.maas.qianwenaiapi.com/apps/anthropic` | `sk-ws-` · 旧 `sk-` |
| 千问AI平台 Token Plan（个人 / 团队）  | 北京 | `https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1`        | `https://token-plan.maas.qianwenaiapi.com/apps/anthropic` | `sk-sp-`    |
| QwenCloud 按量付费（备查）            | 新加坡 | `https://ap-southeast-1.maas.qwencloudapi.com/compatible-mode/v1` | —                                                      | `sk-`       |
| QwenCloud Token Plan（备查）          | 新加坡 | `https://token-plan.maas.qwencloudapi.com/compatible-mode/v1`        | —                                                      | `sk-sp-`    |

接入时需要知道的细节：

- **千问AI平台按量支持六个地域。** [官方地域与接入地址](https://platform.qianwenai.com/docs/developer-guides/getting-started/regions)列出北京、新加坡、弗吉尼亚、法兰克福、中国香港和东京。密钥与地域必须匹配，详见[地域表](../core/provider/alibaba-qwen/design.md#3-按量地域选择)。千问新加坡仍使用 `qianwenaiapi.com`，与下文备查的 QwenCloud 域名分开。

- **按量付费域名正在迁移。** 百炼官方说明 DashScope 共享域名"自 2026 年 9 月 30 日起不再支持新特性"，推荐改用业务空间专属域名 `https://{WorkspaceId}.{region}.maas.aliyuncs.com`；法兰克福与东京两地只有专属域名。专属域名包含每个账号不同的 Workspace ID，所以按量接入点必须是可编辑路由，仅北京、新加坡、弗吉尼亚和中国香港可默认使用兼容主机。详见[百炼官方地域表](https://help.aliyun.com/zh/model-studio/regions)与[两平台主机对照](../core/provider/alibaba-qwen/design.md#3-按量地域选择)。千问AI平台的域名格式为 `{region}.maas.qianwenaiapi.com`，不带地域的前缀默认接入北京。
- **Token Plan 只有两个地域。** 百炼与千问AI平台的个人版、团队版都只支持北京，百炼国际站只支持新加坡，切换工作台地域不需要改 Token Plan 地址。
- **协议支持面不同。** 按量付费与 Token Plan 同时支持 OpenAI Chat Completions、Responses 与 Anthropic Messages（官方 Codex 指南使用 `wire_api = "responses"`）；Coding Plan 只支持 Chat Completions 与 Anthropic Messages，官方注明需要 Codex 0.93.0 及更早版本。
- **Anthropic 端点用 Bearer。** 官方 Claude Code 指南设置的是 `ANTHROPIC_AUTH_TOKEN`，即 `Authorization: Bearer`，而不是 `x-api-key`。
- **模型列表。** Qwen Code 对 Coding Plan、Token Plan 与按量端点都启用了 `/models` 发现，可作为 `GET {Base URL}/models` 可用的旁证；OmniRoute 另有走控制台公开目录 `zeldaEasy.bmp.bmpTokenPlanServcie.modelIdList` 的实现。两者都还需要实测确认。

## 4. 套餐与额度

价格以页面为准。官方记录显示 Token Plan 个人版四档额度在 2026-11-09 上调过一次。首次接入采用调整后的额度，匹配与倍率规则见[个人版订阅设计](../core/provider/alibaba-qwen/design.md#62-订阅快照与公共用量映射)。

| 套餐                      | 中国站价格                              | 国际站价格                        | 额度                                                  | 重置规则                                                   |
| ------------------------- | --------------------------------------- | --------------------------------- | ----------------------------------------------------- | ---------------------------------------------------------- |
| Coding Plan Pro           | ¥200 / 月（新客首月 ¥39.90）            | $50 / 月                          | 6,000 次 / 5 小时 · 45,000 次 / 周 · 90,000 次 / 月   | 5 小时窗滚动释放；每周一 00:00；每月订阅日 00:00（UTC+8）  |
| Token Plan 个人版 Lite    | ¥39 / 月（新客 ¥19.5）                  | $6 / 月（新客 $3）                | 20,000 Credits / 月                                   | 按订阅月重置，不结转                                       |
| Token Plan 个人版 Essential | ¥79 / 月（新客 ¥39.5）                | $10 / 月（新客 $5）               | 45,000 Credits / 月                                   | 同上                                                       |
| Token Plan 个人版 Standard  | ¥139 / 月                             | $18 / 月                          | 80,000 Credits / 月                                   | 同上                                                       |
| Token Plan 个人版 Pro     | ¥312 / 月                               | $43 / 月                          | 200,000 Credits / 月                                  | 同上                                                       |
| Token Plan 团队版标准席位 | ¥150 / 席位 / 月                        | $20 / 席位 / 月                   | 25,000 Credits / 席位 / 月                            | 每席位独立计量，不跨席位共享                               |
| Token Plan 团队版高级席位 | ¥550 / 席位 / 月                        | $75 / 席位 / 月                   | 100,000 Credits / 席位 / 月                           | 同上                                                       |
| Token Plan 团队版尊享席位 | ¥1,298 / 席位 / 月                      | $180 / 席位 / 月                  | 250,000 Credits / 席位 / 月                           | 同上                                                       |
| Token Plan 团队版共享用量包 | ¥5,000 / 个（625,000 Credits）       | $700 / 个（625,000 Credits）      | 席位额度用尽后抵扣，有效期 1 个月                     | 持多包时优先抵扣最近到期的一包                             |

千问AI平台的个人版与团队版定价、额度与百炼中国站一致（新客价低至 19.5 元，与调研截图相符）。团队成员只能使用分配到的密钥，**成员无法查看团队用量**，只有所有者与管理员可查——这决定了团队版用量必然是"管理员视角"的能力。

按 Credits 计量的套餐没有固定的次数上限，Credits 由模型单价、输入 / 缓存 / 输出 Token、思考模式与工具调用共同决定，并存在夜间与空闲时段折扣。

## 5. 用量通道

### 5.1 三个鉴权面

| 鉴权面           | 凭据                                     | 入口                                                    | 能做什么                               |
| ---------------- | ---------------------------------------- | ------------------------------------------------------- | -------------------------------------- |
| 数据面            | `sk-` / `sk-sp-` API Key                 | 第 3 节的 Base URL                                      | 推理、模型列表；**不能查用量**         |
| OpenAPI 控制面    | AccessKey（AK 或 STS），ACS3-HMAC-SHA256 | `https://modelstudio.{region}.aliyuncs.com`             | 团队版订阅与席位统计（有官方文档）     |
| 控制台网关（私有）| 阿里云账号 OAuth 会话或浏览器 Cookie     | `bailian-cs.console.aliyun.com/cli/api.json` 等         | 个人版窗口、Coding Plan 三窗口、免费额度 |

关键事实来自官方 CLI 源码：`usage coding-plan` 与 `usage token-plan` 两个命令都声明 `auth: "console"`，而控制台凭据只来自 `aliyun_oauth.console_enabled`（OAuth 登录）或旧版控制台令牌；`bl auth login --api-key` 不产生控制台会话。团队版的 OpenAPI 文档同样写明"不支持 `Authorization: Bearer {API_KEY}` 方式"。

### 5.2 各套餐的通道与数据形状

| 套餐                        | 通道                                             | 鉴权                     | 返回的关键字段                                                                                                      | 证据等级       |
| --------------------------- | ------------------------------------------------ | ------------------------ | ------------------------------------------------------------------------------------------------------------------- | -------------- |
| 百炼 Token Plan 团队版      | `GET /tokenplan/subscription/stats`              | AccessKey 签名           | `Data.SubscriptionStartTime` · `SubscriptionEndTime` · `Items[]{SeatType, SeatRefreshTime, TotalSeats, AssignedSeats, SeatCredits, SeatRemainingCredits}` | 官方文档       |
| 百炼 Token Plan 团队版（按席位） | `GET /tokenplan/subscription/seat-detail`   | AccessKey 签名           | `Items[]{SeatId, SpecType, AssignedStatus, AccountId, EquityList[]{EquityType: "CREDITS", CycleTotalValue, CycleSurplusValue, CycleStartTime, CycleEndTime}}` | 官方文档       |
| 百炼 Token Plan 个人版      | `zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/usage` | 控制台登录         | `per{N}{Hour|Week|Month}{Percentage|ResetTime}`；配套 `subscription` 返回档位 `specCode`，`quota-config` 返回档位额度   | 官方 CLI 源码  |
| 百炼 Coding Plan            | `zeldaEasy.broadscope-bailian.codingPlan.queryCodingPlanInstanceInfoV2` | 控制台登录 | `codingPlanInstanceInfos[]{status, instanceType, codingPlanQuotaInfo{per5HourUsedQuota, per5HourTotalQuota, per5HourQuotaNextRefreshTime, perWeek…, perBillMonth…}}` | 官方 CLI 源码  |
| 千问AI平台 Token Plan 个人版 | 控制台网关 `subscription` / `quota-config` / `usage`，经 Flat API `GenerateCLIAccessToken` 换二级令牌；命令 `qianwen subscription tokenplan status` | Device Flow 管理登录     | `subscription{status, specCode, instanceCode, startTime, endTime, remainingDays, autoRenewFlag}` · `quota-config{<specCode>{weekly, monthly}}` · `usage{per1WeekPercentage, per1MonthPercentage, per1WeekResetTime, per1MonthResetTime}`（比例 0–1）；命令输出是归一化后的 `individual.tiers[]` · `monthlyCredits` | 官方 CLI 构建产物 |
| 千问AI平台 Token Plan 团队版 | Flat API `DescribeFrInstances` / `GetSeatSubscriptionSummary` / `GetSubscriptionSummary` / `GetSubscriptionSeatDetails` / `CheckTokenPlanAutoRenewal` | Device Flow 管理登录     | `SubscriptionGroupList[]{SpecType, EquityList[]{EquityType: "CREDITS", TotalValue, SurplusValue}}` · `TotalValue` / `TotalSurplusValue` · `AutoRenewal`；命令输出是归一化后的 `seatSummary` · `seatSummaries[]`（`weeklyCredits` / `fiveHourCredits` 在 1.15.0 中恒为 null） | 官方 CLI 构建产物 |

两条通道的请求细节，供实现时对照：

```text
# 百炼团队版 OpenAPI（版本 2026-02-10，无请求参数）
GET https://modelstudio.cn-beijing.aliyuncs.com/tokenplan/subscription/stats
x-acs-action: GetSubscriptionStats
x-acs-version: 2026-02-10
x-acs-date: 2026-12-21T12:00:00Z
x-acs-content-sha256: e3b0c442…b855
x-acs-signature-nonce: <随机串>
Authorization: ACS3-HMAC-SHA256 Credential=<AK>,SignedHeaders=host;x-acs-action;x-acs-content-sha256;x-acs-date;x-acs-signature-nonce;x-acs-version,Signature=<HMAC-SHA256>

# 千问AI平台 Device Flow（client_id 为本地随机设备 ID，无需登记应用）
# 2026-12-22 按 1.15.0 构建产物更正：两个端点都是 POST、请求体为空，交互式终端默认 PKCE
POST https://t.qianwenai.com/cli/device/code?client_id=<device-id>&code_challenge=<S256>&code_challenge_method=S256
  → Data.{ Token, VerificationUrl, ExpiresIn, Interval }
POST https://t.qianwenai.com/cli/device/token?client_id=<device-id>&token=<Token>&code_verifier=<verifier>
  → Data.Status ∈ authorization_pending | slow_down | access_denied | expired_token | complete
  → complete 时凭据在 Data.Credentials.{ AccessToken, ExpireTime, User }，没有刷新令牌，也没有用户码
```

补充说明：

- 团队版 OpenAPI 要求 AccessKey 具备相应的 RAM 权限，官方接口页没有列出具体策略名。据 CodexBar 文档，所需权限动作为 `modelstudio:GetSubscriptionSeatDetails`，系统策略 `AliyunTokenPlanReadOnlyAccess` 已包含它。国际站主机为 `modelstudio.ap-southeast-1.aliyuncs.com`。
- Coding Plan 用量接口的国内商品码为 `sfm_codingplan_public_cn`，国际为 `sfm_codingplan_public_intl`，请求体带 `onlyLatestOne: true`；网关在国内是 `bailian-cs.console.aliyun.com`，国际是 `bailian-singapore-cs.alibabacloud.com`，动作分别是 `BroadScopeAspnGateway` 与 `IntlBroadScopeAspnGateway`。
- 个人版 `Percentage` 字段的量纲（0–1 小数还是百分数）社区实现按小数处理，需要实测确认；重置时间为 epoch 毫秒，Coding Plan 的为 epoch 秒。千问 1.15.0 产物按 0–1 解析（展示时乘 100），本仓库实现与之一致，并把大于 1 视为量纲漂移。
- 千问AI平台的管理 API 主机是 `https://cli.qianwenai.com`（`/data/v2/api.json`），控制台网关是 `https://cs-data.qianwenai.com/cli/api.json`，均为私有接口；CLI 把管理令牌存入系统钥匙串（服务名 `qianwen-cli`）或 `~/.qianwen/` 下的加密文件。控制台网关要先经 Flat API 换二级令牌，三层信封与个人版、团队版的调用清单见第 5.4 节。

### 5.3 社区做法的取舍

OmniRoute 与 CodexBar 都尝试过用 Coding Plan 密钥直接请求控制台主机的 `/data/api.json`。CodexBar 的文档明确把它列为次级模式，并记录"部分中国账号即使配置了 API Key 仍返回 `ConsoleNeedLogin`，需要网页会话模式"。两者最终都以官方 CLI 或浏览器 Cookie 作为主通道。**不建议在本仓库实现密钥直连控制台的用法**：它既没有文档背书，也没有稳定的成功率。

### 5.4 千问官方 CLI 1.15.0 产物核对（2026-12-22）

官方文档称 CLI 已开源，但给出的仓库地址返回 404（组织不存在），只能取证 npm 包。镜像站最高 1.14.0，公共 registry 有 1.15.0，取证对象是后者：`dist/bin/qianwen.js` 是约 1.1 MB 的单文件打包产物，只做文本检索，没有安装依赖或执行。

登录：

- 设备码与令牌端点都是 POST，参数在查询串、请求体为空；交互式终端默认 PKCE（S256）。等待态是 HTTP 200 加 `Data.Status`，成功态 `complete`，凭据在 `Data.Credentials.{AccessToken, ExpireTime, User}`。没有用户码，只有验证链接。
- 没有刷新令牌。CLI 用 `new Date(expires_at) <= now` 判过期，剩余不超过 4 小时（`144e5` 毫秒）时提示 `run auth login to refresh`。

管理接口分两层：

| 层 | 地址与形态 | 鉴权 |
| --- | --- | --- |
| Flat API | `POST https://cli.qianwenai.com/data/v2/api.json`，JSON 请求体 `{product, action, region: "cn-beijing", params, version?}`，信封 `code === "200"` | `Authorization: Bearer <管理令牌>` |
| 控制台网关 | `POST https://cs-data.qianwenai.com/cli/api.json?action=BroadScopeAspnGateway&product=sfm_bailian&api=<接口>`，表单体 `params={Api, V: "1.0", Data: {…, cornerstoneParam: {protocol: "V2", console: "ONE_CONSOLE", productCode: "p_efm", switchUserType: 3, consoleSite: "QIANWENAI"}}}` 加 `region` | `Authorization: Bearer <二级令牌>` |

二级令牌由 Flat API `ModelStudioRegional/GenerateCLIAccessToken`（版本 `2026-02-10`）签发，字段 `cliAccessToken`。控制台网关是三层信封：外层 `code` / `successResponse`，中层 `data.success` / `errorCode`（未登录为 `BailianGateway.Login.NotLogined`）与 `data.DataV2.ret[0]`（以 `SUCCESS::` 开头），内层 `data.DataV2.data.{code: "SUCCESS", success: true, data?}`。未订阅时成功响应不带内层 `data` 键。

`subscription tokenplan status` 由十余个调用拼装，总预算 35 秒，逐调用收集诊断，部分失败仍会输出。个人版与团队版用到的调用：

| 用途 | 调用 | 关键字段 |
| --- | --- | --- |
| 个人版订阅状态 | 控制台网关 `zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/subscription`，`commodityCode = sfm_tokenplansolo_public_cn` | `status`、`specCode`、`instanceCode`、`startTime`、`endTime`、`remainingDays`、`autoRenewFlag` |
| 个人版档位额度 | 同前缀 `quota-config` | `<specCode>.weekly` / `.monthly` |
| 个人版用量 | 同前缀 `usage` | `per1WeekPercentage`、`per1MonthPercentage`（0–1）与对应 `ResetTime`（epoch 毫秒） |
| 自动续费复核 | Flat API `BssOpenApi/QueryAvailableInstances` | `RenewalDuration`、`RenewalDurationUnit` |
| 个人版加油包 | 控制台网关同前缀 `addon/list`，`commodityCode = sfm_tokenplansoloaddon_public_cn` | 加油包实例 |
| 团队版实例 | Flat API `BssOpenAPI-V3/DescribeFrInstances`（`Group: "tokenPlan"`） | `Status.Code`、起止时间 |
| 团队版席位汇总 | Flat API `BssOpenAPI-V3/GetSeatSubscriptionSummary`、`GetSubscriptionSummary`、`ModelStudio/GetSubscriptionSeatDetails` | `SubscriptionGroupList[]{SpecType, EquityList[]}`、`TotalValue` / `TotalSurplusValue` |
| 团队版自动续费 | Flat API `BssOpenApi/CheckTokenPlanAutoRenewal`、`BssOpenAPI-V3/CheckInstancesRenewable` | `AutoRenewal`、`RenewalPeriod` |
| 团队共享用量包 | Flat API `BssOpenAPI-V3/DescribeFrInstances`（加油包商品码）、`PageQuerySubscriptionPackDetail` | `Items[]`、分页 |

产物里没有的东西：团队版结果的 `weeklyCredits` / `fiveHourCredits` 只有 null 初始化，没有组织名称与所有者字段。个人版的 `monthlyCredits` 只在月窗口时填充，周窗口落在 `weeklyCredits`。团队席位规格是 `standard` / `pro` / `max`，前两个与个人版档位的 `specCode` 同名。

### 5.5 千问与百炼通道评估（2026-12-22）

用户提出：千问通道若过于复杂，改走百炼 CLI 的逻辑可能更省事，两边拿到的数据应当一致。对照两个官方 CLI 的实现后结论是取千问通道，差异不在网关形态，而在登录与覆盖面：

| 维度 | 千问官方 CLI（1.15.0 产物） | 百炼官方 CLI（`13a3d85` 源码） |
| --- | --- | --- |
| 登录 | Device Flow：`client_id` 是本机随机设备标识，无需登记应用，用户只打开验证链接 | `bl auth login --oauth` 走阿里云 OAuth（scope `openid /internal/bailian/cli`，回环回调），`client_id` 是阿里云自己的 IAM 应用（`4001958595402383681`）；本仓库没有自有应用，沿用就是冒用官方客户端。替代是 `--console`（浏览器回调或手工粘贴令牌）或 `--open-api`（用户 AccessKey） |
| 个人版 Token Plan | 订阅状态、档位额度、用量三个接口，能拼出套餐、到期、Credits 总量与已用 | `usage token-plan` 只有 `usage` 一个接口（`auth: "console"`），拿到的是各窗口百分比与重置时间，没有订阅状态、档位与到期；没有额度基数，Credits 绝对值只能靠本地档位表推算 |
| 团队版 Token Plan | 同一登录下的 Flat API 调用 | 不在控制台登录通道内，要走 AccessKey 签名的 OpenAPI（另一套凭据，本仓库尚无签名实现） |
| 接口形态 | Flat API 加控制台网关（`cs-data.qianwenai.com`），个人版四个调用 | 控制台网关（`bailian-cs.console.aliyun.com`），信封与请求体同形，少一层二级令牌 |
| Coding Plan | 不在通道内 | `usage coding-plan` 可查（控制台登录） |

两边网关的请求体都是 `params={Api, V, Data: {…, cornerstoneParam}}`，只有 `consoleSite` 不同（`QIANWENAI` 与 `BAILIAN_ALIYUN`）。百炼通道的优势是不需要二级令牌且顺带覆盖 Coding Plan，但个人版信息不全、登录依赖官方 IAM 应用或用户 AccessKey，团队版还要再引入 AccessKey 签名；千问通道一次 Device Flow 同时覆盖个人版与团队版，数据更全。复杂度的来源是把十余个私有调用压到额度卡需要的最少几个，而不是通道本身。

决定：按千问通道实现，先交付个人版（订阅状态、到期、Credits），团队版靠后。个人版实现只复刻第 5.4 节的前三个调用，不复刻自动续费复核、诊断与部分容错；实现见[设计第 6 节](../core/provider/alibaba-qwen/design.md#6-订阅信息查询第二批)。

## 6. Qoder 的订阅额度来源

Qoder 的额度由 Qoder 自己的平台计量，单位是 big model credits，按 Qoder 的套餐档位（`PLAN_TIER_FREE` / `PRO` / `TEAM` 等）发放，与用户在百炼或千问AI平台购买的任何套餐无关。

| 证据                                           | 内容                                                                                                                                                                                                 |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OmniRoute `open-sse/services/usage/qoder.ts`   | `GET https://openapi.qoder.sh/api/v3/user/status`，注释称这是官方 qodercli 读取用量角标的同一接口；返回 `plan` · `userTag` · `userType` · `isQuotaExceeded` · `quota` · `nextResetAt`                         |
| OmniRoute `open-sse/services/qoderCli.ts`      | PAT（`pt-`，来自 `qoder.com/account/integrations`）先在 `POST https://openapi.qoder.sh/api/v1/jobToken/exchange` 换成短期 `jt-` 令牌（约 24 小时），再用于用量与推理                                                              |
| CodexBar `docs/qoder.md`                       | 网页会话路径读取 `GET https://qoder.com/api/v2/me/usages/big_model_credits`（中国站 `qoder.com.cn` 同名），显示已用 / 总 Credits                                                                 |
| 百炼与千问AI平台的 Qoder 接入指南              | 在 Qoder 中接入 Model Studio 属于"自定义模型"，填入套餐密钥后出现在模型选择器的 Custom 分组；用量页为 `qoder.com/account/usage`                                                                                            |
| 千问AI平台站点导航                             | 把 Qoder CN 列为平台下的独立应用（智能体工作台），与 Token Plan 分属不同产品                                                                                                                           |

两点容易混淆的地方：

- Qoder 内置模型的推理走的是阿里云的 DashScope。OmniRoute 的 Qoder 执行器对非 PAT 令牌请求 `https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions`，并附带 `x-dashscope-authtype: qwen-oauth` 与 Qwen Code 的 User-Agent。这说明 Qoder 背后由阿里的模型与鉴权体系承载，但**计量与限额归 Qoder 平台**，不占用用户的 Token Plan 或 Coding Plan 额度。
- 用户如果把百炼或千问AI平台的套餐密钥配进 Qoder，那部分调用才会计入阿里侧套餐。两条账路同时存在，互不抵扣。

Qoder 官方文档站（`docs.qoder.ai`）在本次调研网络下无法建立 TLS 连接，以上结论没有官方文档佐证，来自两个开源实现的源码与文档。

## 7. 参考实现对照

| 来源                          | 已有内容                                                                                       | 对本仓库的价值                                                             |
| ----------------------------- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `references/omniroute`        | 四个阿里系 provider family 与地域端点矩阵；Coding Plan 与个人版 Token Plan 两个用量抓取器；完整的 Qoder 供应商 | 端点、响应字段与主机清单可直接对照；Qoder 的令牌交换叶子可受控提取        |
| `references/zcode` 与 ZCode v4.2.1 | 四个百炼内置模板：百炼中国 / 国际、百炼 Coding Plan（中国）、百炼 Token Plan 团队版（中国） | 确认全部为纯 API Key 接入且不带用量；提供模型 ID 与内置模型清单的参照     |
| `QwenLM/qwen-code`            | QwenCloud 与 ModelStudio 两组预设，按平台与接入方式细分                                         | 证实 `/models` 发现可用；密钥前缀校验 `sk-sp-` 的做法可借鉴              |
| `modelstudioai/cli`           | 用量命令、Token Plan 席位管理与 OAuth 登录的完整实现                                             | 第 5 节请求与响应形状的来源之一；通道评估的对照对象（第 5.5 节）           |
| `@qianwenai/qianwen-cli`      | Device Flow 登录与订阅状态命令（仅 1.15.0 构建产物） | 第 5.2、5.4 节千问AI平台通道的来源（文本取证）；文档给出的 GitHub 仓库地址返回 404 |
| `references/new-api`          | 阿里渠道适配器：Chat / Responses / Embeddings 与 Anthropic 透通                                 | 证实 `compatible-mode/v1/responses` 与 `/apps/anthropic/v1/messages` 的路径 |
| `references/hermes-agent` · `references/openclaw` | 端点矩阵与 Qwen OAuth 的刷新逻辑                                                               | 仅作端点交叉验证；两者都没有用量实现                                       |

ZCode 的情况需要单独说明。`references/zcode` 停在 v3.14.3，只含百炼中国 / 国际两个按量模板；本机 ZCode 运行时 v4.2.1 的 `zcode-builtin.json` 已增加到四个模板。四个模板都是 `access.type: "api-key"`，没有任何用量能力，因此 ZCode 不是"带用量"的参考。它的模板密钥保存在个人供应商配置文件里，与现有[智谱 ZCode 导入](../../../packages/core/src/providers/zai/zcode-credentials.ts)读取的 `~/.zcode/v2/credentials.json` 不是同一来源，不能直接复用现有导入通道。

### 7.1 ZCode 模板与套餐识别

用户在 ZCode 的“阿里云百炼 Token Plan 团队版（中国）”模板中使用千问平台的 Key，确认能通过百炼 Token Plan 的 Chat Completions 地址调用。模板名称不能判定扣费归属。[百炼 Token Plan FAQ](https://help.aliyun.com/zh/model-studio/token-plan-faq)说明个人版与团队版各有独立密钥和额度，服务端按 Key 识别套餐。两版共用推理地址，不能由此推断个人 Key 获得团队权益。

这为合并推理表单提供了依据。首期采用统一入口，个人版和团队版的模型清单仍须区分，未知权限时不能将团队专属模型标为已授权。两份订阅并存时允许分别保存连接。

### 7.2 Coding Plan 地址的实际用途

[ZCode 内置模板](https://github.com/zai-org/ZCode/blob/main/config/provider/zcode-builtin.json)中的 `qwen-coding-plan-cn`、[Qwen Code 认证指南](https://github.com/QwenLM/qwen-code/blob/main/docs/users/configuration/auth.md)和[百炼 Cline 指南](https://help.aliyun.com/zh/model-studio/cline)均使用 `https://coding.dashscope.aliyuncs.com/v1`。[Claude Code 指南](https://help.aliyun.com/zh/model-studio/claude-code)使用同一主机的 `/apps/anthropic`。

[百炼 Coding Plan 产品页](https://help.aliyun.com/zh/model-studio/coding-plan)仍列出 Pro 的限量购买方式。停止新购和续费的是 Lite 档。该产品按请求次数计量，使用独立密钥，不能作为 Token Plan 的备用地址。产品页列出购买入口不代表当前有库存。

## 8. 仓库现状与接入落点

### 8.1 可以直接复用

- **UI 与契约**：`AuthDialog` 按 `interaction` 渲染密钥表单，`ConnectionDialog` 按 `routeConfig.mode` 渲染可编辑或固定路由，均无厂商分支。共用页面需增加声明驱动的地域选择和专属主机输入。
- **图标**：`packages/shared-ui/src/presentation.ts` 已登记 `alibaba` 与 `qwen` 两个 `iconKey` 及对应 SVG。
- **模型预置**：`apps/graph-agent/resources/presets/model/families/alibaba.json` 已存在（`vendor: "alibaba"`，族 `Qwen`）。预置按 `vendor === providerId` 匹配，新供应商取 `alibaba` 即可自动命中，但当前只有 5 个型号，需要按套餐模型清单补齐。
- **Bearer 鉴权转换**：`transformAuthHeaders` 已在[月之暗面策略](../../../packages/core/src/providers/moonshot/model-policy.ts)中用于把 Anthropic 的 `x-api-key` 换成 Bearer，可照搬。
- **按接入点选端点**：`moonshot/regions.ts` 与 `zai` 的 `offeringRegions` 已经确立"地域是按 `offeringId` 解析的实现细节，不进入 descriptor"的做法。它适用于独立入口，百炼与千问按量另需可选地域预设。
- **Device Flow**：`authMethod: "device-code"` 与 `interaction: "device-code"` 已在 Kimi 接入中落地，协调器与对话框都支持。

### 8.2 必须新增

| 事项                         | 位置                                                                | 说明                                                                                                                   |
| ---------------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| 供应商目录与贡献             | `packages/core/src/providers/alibaba/`、`providers/contributions.ts`、`providers/index.ts` | `descriptor.ts` · `model-policy.ts` · `adapter.ts` · `bundle.ts`，并在 `builtInProviderSpecs` 增加一项                 |
| 共享凭据声明表               | `packages/core/src/shared-credential-service.ts` 的 `subscriptionClaims` | 每个接入点都要有条目，没有需要复制的字段时为空数组                                                                   |
| 刷新提前量                   | `packages/core/src/providers/credential-reuse-policy.ts`           | 仅 Device Flow 与 OAuth 类账号需要；API Key 账号不需要。千问管理令牌没有刷新令牌，订阅接入点也不需要 |
| AccessKey 签名               | 新增纯函数模块                                                      | ACS3-HMAC-SHA256 只需 `node:crypto`，不必引入阿里云 SDK；签名逻辑应可离线单测                                       |
| 用量凭据表达                 | `packages/core/src/models.ts` 的 `credentialSecretKeys` 与契约表单  | 现有秘密词表只有 `accessToken` · `refreshToken` · `idToken` · `apiKey` · `copilotToken`，没有 AccessKey 对的位置       |
| 枚举与行为测试               | `packages/core/test/providers-catalog.test.ts` 等                   | 目录顺序、接入点清单、图标键与能力的断言需要同步更新；每个接入点补适配器测试                                       |
| 文档 | `docs/common/core/provider/alibaba-qwen/` | 维护专项设计与实施方案，同步[供应商接入清单](../core/provider/provider-catalog.md#百炼与千问) |

新增供应商不需要数据版本升级或迁移条目：`identity-migration.ts` 的旧标识映射只服务于已有供应商改名。

### 8.3 建议的供应商与接入点

单个 `providerId: "alibaba"`，展示名“阿里云 / 千问”。按[三个产品接入点](../core/provider/alibaba-qwen/design.md#2-三个接入点)组织。早期按 ZCode 模板区分国内和国际，之后按地域合并按量入口，用户实测后进一步按产品合并两个客户入口。

- 按量 API 共用配置界面，保留两种主机规则和六地域选择。暂不假设按量密钥互通。
- Token Plan 个人版和团队版合为一项，百炼和千问只作为可切换的地址预设，默认千问。可用地域、主机和能力从[地域配置](../core/provider/alibaba-qwen/design.md#32-地域和能力配置)读取。用量通道已决策为千问 Device Flow（第 9.2 节）；团队版 OpenAPI 与控制台登录保留为取舍记录，不能据此重复计算订阅。订阅查询落在独立的订阅接入点 `aliyun-token-plan-subscription`（2026-12-22 个人版已交付），Key 连接接入点不承载订阅查询。
- Coding Plan 保持百炼中国固定主机。国际套餐主机见第 3 节，留待后续。

### 8.4 路由与策略细节

- **Anthropic 路由的根地址要带版本前缀。** 本仓库的请求地址由 `baseUrl` 加端点相对路径拼成（`messages`），所以套餐的 Anthropic 根地址写成 `https://token-plan.cn-beijing.maas.aliyuncs.com/apps/anthropic/v1`，`protocolVersion` 为 `2023-06-01`，与月之暗面、智谱的写法一致。
- **同族根地址约束。** 一个接入点内同族协议共用一个根地址，OpenAI 族的 Chat 与 Responses 都落在 `compatible-mode/v1` 下，按量接入点应开启 `groupByFamily`。
- **模型目录。** Token Plan 采用[按 Key 过滤的匿名站点目录](../core/provider/alibaba-qwen/design.md#51-token-plan-站点目录与-key-范围)。千问官方 CLI 1.15.0 通过 `listTokenPlanModels` 按版本读取，CLI 网关匿名与登录查询、Web 网关匿名查询的同版本模型条目一致。按量 API 直接读取 OpenAI 族目录，旧版 Coding Plan 使用随包静态清单。
- **思考参数。** 千问混合思考模型使用 `enable_thinking`、`reasoning_effort` 与 `thinking_budget`，`auto` 型号不支持 `tool_choice` 与思考预算。参数映射需要在实施时按型号建立真值表，方式同 DeepSeek 的思考开关。
- **档位倍率。** Credits 套餐的倍率可以按额度线性取值：个人版 Lite / Essential / Standard / Pro 为 1 / 2.25 / 4 / 10，团队版标准 / 高级 / 尊享为 1 / 4 / 10。Coding Plan 目前只有 Pro 一档。每条都带 `sourceUrl` 与 `verifiedAt`。
- **用量到快照的映射。** Coding Plan 是三个次数窗口（5 小时、周、月）；团队版是按席位类型聚合的月度 Credits 窗口；个人版是百分比窗口，绝对值由档位额度推算。

### 8.5 分批（已采纳）

两批划分已采纳进[设计](../core/provider/alibaba-qwen/design.md)与[实施方案](../core/provider/alibaba-qwen/implementation-plan.md)：第一批为三个接入点的推理与模型目录，PolyQuota 沿用用量过滤；第二批为新版 Token Plan 订阅信息查询，通道原生实现千问官方 CLI 同款 Device Flow（第 9 节 D1、D2 已决策）；Coding Plan 与百炼侧通道暂缓。

Token Plan 的模型信息来自匿名站点接口。订阅查询另走登录后的管理接口，推理 Key 与订阅登录相互独立。

2026-12-22：个人版已接入千问 Device Flow，使用四个控制台网关接口查询订阅、额度配置、用量与加油包。团队版用量待实施，调用清单见第 5.4 节。

## 9. 风险与待决策

### 9.1 风险

| 风险                     | 说明                                                                                                                                 |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| 套餐使用条款             | Token Plan 与 Coding Plan 明文限定"仅在 AI 编程工具和 OpenClaw 类型 Agent 中交互式使用"，禁止用于自动化脚本与应用后端，违规可能暂停订阅或封禁密钥。GraphAgent 的原生代理服务的是交互式编码工具，与现有智谱、月之暗面套餐接入的处境相同，但需要在接入说明里向用户讲清 |
| 私有接口漂移             | 控制台网关与千问AI平台管理 API 都没有兼容性承诺。解析器需要固定夹具、对未知形态显式报错，并把字段变化记入档位变动日志     |
| 凭据敏感度               | 主账号 AccessKey 拥有账号全部权限，必须引导用户改用只读的 RAM 用户或最小权限策略（CodexBar 文档提到系统策略 `AliyunTokenPlanReadOnlyAccess`）；按[安全边界](../core/provider/core-design.md#9-安全边界)不得进入日志、DTO 与事件 |
| 客户身份                 | 百炼 CLI 的 OAuth `client_id`（`4001958595402383681`）与 scope `openid /internal/bailian/cli` 属于阿里云自己的 IAM 应用。本仓库不应内置这对值去冒用官方客户端身份，做法与 Kimi 接入"默认如实身份、CLI 身份需显式开启"一致 |
| 官方仓库不可达           | 千问AI平台文档声称 CLI 已开源，但给出的 GitHub 地址返回 404；目前只有 npm 构建产物可供取证，协议细节的可追溯性弱于百炼 CLI |
| 档位与价格变动           | Token Plan 额度在 2026-11 调整过，Coding Plan Lite 已停售。档位表需要 `verifiedAt` 并纳入变动日志                                 |
| 地域与密钥错配           | 密钥与地址必须同地域、同产品，否则 401。接入点命名与默认值要把地域写清楚，避免用户手工改错                           |

### 9.2 待决策

- **D1 用量凭据如何挂到账号上。** 已决策：同一接入点下独立 `device-code` 账号承载订阅查询（Kimi 先例），管理令牌进私有凭据库，推理 api-key 账号不变，契约不附加用量凭据（[设计 §6.1](../core/provider/alibaba-qwen/design.md#61-通道与登录)）。若未来需要单账号双凭据，再评估"账号可附加用量凭据"扩展。
- **D2 订阅用量走哪条通道。** 已决策：第二批先只实现新版 Token Plan，原生实现千问官方 CLI 同款逻辑——Device Flow 管理登录（client_id 为本地随机设备标识，无需登记应用）加管理接口订阅状态查询，不需要安装 CLI，也不新增进程执行端口。百炼 CLI 子进程（[安装文档](https://bailian.aliyun.com/cli/install.md)）、百炼原生 OAuth 与控制台网关保留为取舍记录；原生 OAuth 需要自有 IAM 应用，否则只能冒用官方客户端。2026-12-22 追记：对照两条通道后维持千问通道（第 5.5 节）——百炼 CLI 的个人版用量只有一个 `usage` 接口，拿不到订阅状态、档位与到期，登录依赖官方 IAM 应用或用户 AccessKey。先交付个人版，团队版靠后。
- **D3 是否接入 Qoder。** 用量可以用 PAT 取到，但推理只对 PAT 开放且必须经过本地 `qodercli`（WASM 签名的 Cosy 请求），纯 HTTP 路径已经失效。所以 Qoder 只能作为"仅订阅用量"的供应商接入，形态与 GitHub Copilot 相同，且只能显示剩余量与档位、没有总量。

## 10. 待验证事项

用户实测未逐项区分个人版和团队版，仍需分别核对同一密钥在两个官方地址的协议覆盖。按量密钥在同地域两个入口的适用范围也需独立核对。建议由持有账号的同学在获准环境里验证，并把结果固化为测试夹具。

1. **`GET {Base URL}/models`** 在 Token Plan、Coding Plan 与千问AI平台三个主机上的返回形状，以及是否包含非聊天型号。
2. **Anthropic 端点的鉴权头**：Bearer 是否为唯一可用方式，`x-api-key` 是否被拒绝。
3. **Responses 端点**：Token Plan 与千问AI平台的 `compatible-mode/v1/responses` 是否可用；Coding Plan 是否确实返回 404。
4. **个人版用量的量纲**：`per*Percentage` 是 0–1 小数还是百分数；哪些账号只有月窗口。千问 1.15.0 产物按 0–1 解析，真实账号的月窗口已确认这一量纲。各类账号的窗口分布仍需更多样本。
5. **团队版 OpenAPI 的覆盖范围**：在千问AI平台购买的团队版订阅，是否也能通过同一阿里云账号的 AccessKey 查到。
6. **千问AI平台 Device Flow**：协议已按 1.15.0 产物固定（POST 加 PKCE，没有刷新令牌）；本地账号已使用默认身份完成授权和个人版查询。令牌时长与跨购买入口的覆盖范围仍需按账号核对。
7. **百炼 CLI 用量命令在只登录 API Key 时的实际表现**，确认源码阅读得出的"不可用"结论。
8. **Qoder 用量接口**：`/api/v3/user/status` 的 `quota` 是剩余次数还是 Credits，以及中国站与国际站的主机差异。

## 11. 来源

官方文档（2026-12-21 访问）：

- 百炼 Coding Plan 概述与常见问题：`help.aliyun.com/zh/model-studio/coding-plan`、`coding-plan-faq`
- 百炼通用接入指南：`help.aliyun.com/zh/model-studio/more-tools`
- 百炼 Token Plan：`token-plan-overview`、`token-plan-personal-overview`、`token-plan-team-overview`、`token-plan-usage-quota`、`token-plan-faq`
- 百炼接入地址：`help.aliyun.com/zh/model-studio/regions`、`www.alibabacloud.com/help/en/model-studio/base-url`
- Token Plan OpenAPI：`get-subscription-stats`、`get-subscription-seat-details`（中英文站）
- 千问AI平台：`platform.qianwenai.com/docs/developer-guides/getting-started/regions`、`docs/api-reference/preparation/api-key`、`docs/api-reference/preparation/cli`、`docs/token-plan/team/*`、`docs/developer-guides/clients-and-developer-tools/other-tools`
- Qwen Code 认证文档：`github.com/QwenLM/qwen-code` 的 `docs/users/configuration/auth.md`
- 定价页：`platform.qianwenai.com/pricing/token-plan`、`www.qwencloud.com/pricing/token-plan`

源码与实现：

- `github.com/modelstudioai/cli`：`packages/commands/src/commands/usage/{coding-plan,token-plan}.ts`、`packages/commands/src/commands/token-plan/*`、`packages/core/src/console/gateway.ts`、`packages/core/src/auth/{aliyun-config,aliyun-oauth}.ts`
- `@qianwenai/qianwen-cli@1.15.0`：`dist/bin/qianwen.js`（文本取证，未执行；npm 包 `qianwen-cli-1.15.0.tgz`，sha256 `9f153e29779f4fff3084a06ee9b2c5962f0c59b3c064a88ca420664f8acde7ec`）
- `references/omniroute`：`src/shared/constants/alibabaProviderRegions.ts`、`open-sse/services/bailianQuotaFetcher.ts`、`open-sse/services/qwenTokenPlanQuotaFetcher.ts`、`open-sse/services/usage/qoder.ts`、`open-sse/services/qoderCli.ts`、`open-sse/executors/qoder.ts`
- `steipete/CodexBar` 的 `docs/alibaba-coding-plan.md`、`docs/alibaba-token-plan.md`、`docs/qwen-cloud.md`、`docs/qoder.md`

## 12. 千问 Token Plan 个人版的用量明细与授权时效（2026-12-26）

第 5.4 节的订阅查询回答「套餐还剩多少 Credits」。个人版控制台的「用量详情」另有按时间聚合的监控接口，能回答「哪个时段用了多少 Token、调用了哪些工具」。两条通道共用设备授权。以下结论适用于千问AI平台个人版，团队版和其他购买入口的覆盖范围仍待核对。

### 12.1 历史用量走管理接口

协议依据为第 11 节列出的 `@qianwenai/qianwen-cli@1.15.0` 构建产物中个人版用量查询、网关封装和指标名称映射。CLI 的汇总展示只消费部分字段，工具统计要从监控响应的原始序列提取。使用默认客户端身份和订阅账号的管理令牌即可访问，无需浏览器 Cookie、控制台表单中的 `sec_token`、推理 Key 或控制台二级令牌。

| 层次 | 个人版请求 |
| --- | --- |
| 传输 | 第 5.4 节的 Flat API，`POST https://cli.qianwenai.com/data/v2/api.json`，管理令牌 Bearer 鉴权 |
| 外层 JSON | `product = sfm_bailian`，`action = BroadScopeAspnGateway`，`region = cn-beijing` |
| `params` | `Api = zeldaEasy.bailian-telemetry.platform-model.getModelMonitorDataWithOss`，`V = "1.0"`，`Data` 为下列对象序列化一次所得的 JSON **字符串** |
| `Data.cornerstoneParam` | `domain = cli.qianwenai.com`、`consoleSite = QIANWENAI`、`console = ONE_CONSOLE`、`xsp_lang = zh-CN`、`protocol = V2`、`productCode = p_efm` |
| `Data.reqDTO` | `productMode = TokenPlanPersonal`，`startTime`、`endTime` 为 epoch 毫秒，`step` 为秒，`metricFilters = [{ "aggMethod": "sum", "metricName": "model_usage" }]` |
| 模型 | 省略 `reqDTO.models` 取得全部模型合计，传模型 ID 数组取得所选集合的合计。单个模型用单元素数组 |

复用 [`callQianwenFlatApi`](../../../packages/core/src/providers/alibaba/qianwen-management-api.ts) 时由调用方序列化 `Data`。该函数已检查外层 `code` 并取出 `data`。继续核对网关成功标志、`DataV2.ret[0]` 的 `SUCCESS::` 前缀和 `DataV2.data.success`，再读取 `DataV2.data.data`。此处的业务信封与第 5.4 节的订阅状态接口不同。

| 业务数据字段 | 返回内容 | 观察到的查询形态 |
| --- | --- | --- |
| `originData` | 内联序列数组，成功的空数组表示所选范围没有可返回的序列 | 近 7 天、近 30 天按天，当天按小时，单模型和多模型筛选 |
| `dataDownloadUrl` | 短期 OSS 下载地址，单独获取后解析 JSON 数组，结构与内联序列相同 | 近 30 天按小时、当天按分钟 |

两种返回方式都能取得完整指标。上游未声明固定切换阈值，解析时以字段为准。OSS 请求无需携带管理凭据，下载地址仅供后端本次请求使用。CLI 对查询跨度的本地限制与接口可接受的跨度有差异，个人版管理接口支持 30 天按天查询。

### 12.2 指标与统计口径

序列携带 `metricName`、`aggMethod`、`step`、`labels` 和 `points[]`。`labels.usage_type` 标识指标，`labels.unit` 区分 `tokens` 与「工具调用次数」。点由毫秒时间戳 `timestamp` 和数值 `value` 组成。`legend` 是展示模板，`expr` 是上游表达式，二者均无需在客户端求值。

| `usage_type` | 统计含义 | 用于展示的规则 |
| --- | --- | --- |
| `input_tokens`、`cached_tokens` | 输入量与其中的缓存命中量 | 非缓存输入取两者之差，缓存单列 |
| `output_tokens`、`total_tokens` | 输出量与总量 | 校验总量等于输入加输出，总量不再参与堆叠 |
| `code_interpreter_count` | 代码解释器调用次数 | 独立工具分项 |
| `web_extractor_count`、`web_search_count` | 网页抓取、网页搜索次数 | 两项分别计数 |
| `i2i_search_count`、`t2i_search_count` | 图搜图、文搜图次数 | 来自 CLI 指标映射。控制台显示为零时，原始响应可以省略对应序列，非零返回仍待核对 |

按北京时间对齐自然日，查询区间按左闭右开处理。点标记的是**时段终点**。`timestamp - step × 1000` 得到起点，例如 12 月 27 日零时结束的日柱归入 12 月 26 日。当天小时序列可含尚未结束的时段，分钟序列也可能落后于查询时间。未到达的时段应与已上报的零值区分。

按时段相加后，日、小时和分钟数据在相同覆盖范围内一致，工具分项之和与控制台的总调用次数一致。单模型逐日合计能对齐全部模型的七条有效序列。默认响应没有逐模型标签，多选模型同样只返回合计。需要查看某个模型时再使用筛选参数，模型候选可取个人版公开目录。

这组响应提供 Token 和工具次数，未提供模型请求次数、分项 Credits 或可将工具次数换算成 Credits 的计价明细。工具次数也无法反推出触发它们的模型请求数。按[官方额度规则](https://platform.qianwenai.com/docs/token-plan/token-plan-usage-quota)，套餐进度继续读取订阅窗口的已用比例。两种统计单位分别展示在详情中。

### 12.3 管理登录与重新授权

补充第 10 节第 6 项。个人版新完成的设备授权有约 **48 小时**有效期的实例。有效期来自 `Data.Credentials.ExpireTime`，按账号保存的到期时间判断。多次读取用量、查询订阅和重签控制台二级令牌后，已保存的管理登录到期时间没有顺延。该观察不足以设定统一的两天或三天期限。

- [官方 CLI 的登录状态](https://platform.qianwenai.com/docs/api-reference/preparation/cli)能区分凭据过期。1.15.0 的登录与存储路径未见管理令牌静默续期协议。`GenerateCLIAccessToken` 只签发二级令牌，依赖有效的管理登录。
- [千问适配器](../../../packages/core/src/providers/alibaba/adapter.ts)在到期时直接返回鉴权错误。[供应商管理服务](../../../packages/core/src/provider-application-service.ts)当前将账号到期时间投影为 `null`，并对没有主动刷新协议的账号隐藏「刷新令牌」。这使用户很难发现管理登录何时到期和如何恢复。
- 现有「添加账号」流程可用原账号重新完成设备授权。稳定身份匹配时复用账号，只有令牌指纹可用时存在新建重复记录的可能。针对已有账号的重新授权需要在保存之前核对目标账号、身份和记录修订。

[PolyQuota 通用用量分析专项设计](../../polyquota/usage-analytics/design.md)定义卡片入口、跨供应商统计契约、千问指标映射和授权恢复流程。
