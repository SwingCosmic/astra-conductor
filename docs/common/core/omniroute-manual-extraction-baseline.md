# OmniRoute 手工抽取基线

## 1. 文档用途

本文记录从 OmniRoute 手工复制的协议文件、固定来源、局部改动与特征测试。各模块的依赖和宿主耦合方式不同，部分修正还要对照其他上游版本，现阶段无法按统一规则程序化抽取。同步工具开发已搁置，原目录已移除。所有协议按[源码依据与复用规则](./protocol-source-policy.md)维护。

阶段 2 与阶段 7 的手工样板经依赖调整、取消成员裁剪、合并 `stage7.ts` 和恢复独立帧解码后，从 38 个产物扩至 45 个。Claude Code 与 OpenCode Go 接入后为 49 个，2026-10-16 Antigravity 增加共享模型目录与模型别名后为 51 个，2026-12-02 Kimi Code 与 Moonshot 开放平台增加 9 个协议文件后共 60 个。

## 2. 基线与目录约定

| 项目       | 当前值                                                        |
| ---------- | ------------------------------------------------------------- |
| 上游目录   | `references/omniroute`                                        |
| 固定提交   | `3ee283bb944d6d62cc219f74317d5186942e1780`                    |
| 输出目录   | `packages/core/src/vendor/omniroute`                          |
| 差异目录   | `packages/core/src/vendor/omniroute/.diff/<source-path>.diff` |
| 特征测试   | `packages/core/test/omniroute-vendor.test.ts`                 |
| Codex 测试 | `packages/core/test/omniroute-codex-auth.test.ts`             |
| GLM 测试   | `packages/core/test/glm-adapter.test.ts`                       |
| Grok 测试  | `packages/core/test/grok-build-adapter.test.ts`                |
| Anti 测试  | `packages/core/test/antigravity-adapter.test.ts`               |
| Claude 测试 | `packages/core/test/claude-adapter.test.ts`                    |
| OpenCode 测试 | `packages/core/test/opencode-go-adapter.test.ts`              |
| Kimi 测试  | `packages/core/test/kimi-adapter.test.ts`                       |

vendor 内部使用两个明确的路径别名：

- `@omniroute/open-sse/*` 指向 `packages/core/src/vendor/omniroute/open-sse/*`；
- `@omniroute/src/*` 指向 `packages/core/src/vendor/omniroute/src/*`。

不使用上游的单个 `@/*`，也不安装外部 `@omniroute/*` 包。短的同目录或同子树相对引用保留上游写法；只有原本使用别名或需要跨越 `open-sse` 与 `src` 根目录的引用才改用上述别名。

每个复制产物都必须存在一份 `.diff`。通常按上游相对路径保存；一个上游文件拆成多个目标文件时，新增产物按目标相对路径保存，diff 头仍记录真实来源。当前差异使用以下命令生成，忽略 Windows 检出造成的 CRLF / LF 差异：

```powershell
git -c core.safecrlf=false diff --no-index --ignore-space-at-eol --no-ext-diff --text -- <source> <target>
```

空 diff 表示文本内容没有需要审查的变化，不代表文件哈希一定相同。对比前确认源文件取自本节固定提交，单独记录后续对齐的版本。`.diff` 目录不入库，每次改动 vendor 产物后都应按上述命令整体重算；2026-12-02 重算时发现 Antigravity 批次（`antigravityModelAliases.ts`、`antigravityUpstream.ts`、`antigravityHeaders.ts`、`usage/antigravity.ts`、`usage/quota.ts` 等）提交后遗留的是旧 diff，本文第 7 节的行数已按重算结果更新。

## 3. 复制范围

### 3.1 基础协议叶子

| 上游相对路径                            | 处理方式     | 当前保留内容                                               |
| --------------------------------------- | ------------ | ---------------------------------------------------------- |
| `LICENSE`                               | 整文件复制   | 上游许可证                                                 |
| `open-sse/services/usage/scalars.ts`    | 整文件复制   | 标量、百分比、字段读取和显示文本转换                       |
| `open-sse/services/usage/quota.ts`      | 整文件复制   | 通用配额类型、重置时间解析和配额构造                       |
| `open-sse/services/quotaWindowLabel.ts` | 整文件复制   | 按窗口时长推导配额显示名称                                 |
| `open-sse/config/codexQuotaScopes.ts`   | 整文件复制   | Codex、Review 和 Spark 配额键与显示名                      |
| `open-sse/services/codexUsageQuotas.ts` | 整文件复制   | Codex 主窗口、周窗口、附加窗口和只读重置次数归一化         |
| `open-sse/utils/publicCreds.ts`         | 整文件复制   | 公共凭证编解码与全部嵌入式公开客户端凭证                   |

按最小修改原则收敛后，`publicCreds.ts` 不再裁剪 `EMBEDDED_DEFAULTS` 成员：上游全部公开客户端凭证都是零依赖纯数据，项目当前消费 `codex_id`、`grok_id`、`antigravity_id`、`antigravity_alt`、`kimi_id` 五项（`kimi_id` 经整文件复制的 `oauth.ts` 中 `KIMI_CODING_CONFIG.clientId` 读取），特征测试相应改为断言所需键可解析。

### 3.2 Codex 完整协议

| 上游相对路径                                        | 处理方式     | 当前保留内容                                          |
| --------------------------------------------------- | ------------ | ----------------------------------------------------- |
| `src/lib/oauth/codexDeviceFlow.ts`                  | 整文件复制   | user code、授权轮询、换票、超时、取消和错误分类       |
| `src/lib/oauth/utils/pkce.ts`                       | 类型补充     | PKCE verifier、challenge、state 生成                  |
| `src/lib/oauth/providers/codex.ts`                  | 类型补充     | 授权 URL、授权码换票、JWT 身份与工作区映射            |
| `src/lib/oauth/services/codexImport.ts`             | 整文件复制   | 批量输入展开、字段归一化和 JWT 身份提取               |
| `src/shared/constants/codexClient.ts`               | 整文件复制   | Codex CLI 版本、originator 和基础身份头               |
| `open-sse/config/codexClient.ts`                    | 别名改写     | 后端用量身份头、版本和 User-Agent                     |
| `open-sse/services/tokenRefresh/shared.ts`          | 类型补充     | 表单构造、刷新错误读取和不可恢复错误识别              |
| `open-sse/services/refreshSerializer.ts`            | 整文件复制   | 全部厂商的刷新串行组、间隔控制和旋转判断              |
| `open-sse/services/usage/codex.ts`                  | 传输注入、余额提取 | Codex 用量请求、工作区绑定、配额归一化和付费额度                |
| `src/lib/oauth/constants/oauth.ts`                  | 整文件复制   | 全部厂商 OAuth 配置与 `PROVIDERS` 汇总表             |
| `src/lib/oauth/utils/codexAuthImport.ts`            | 声明裁剪     | `parseAndValidateCodexAuth`、JWT 解析与返回类型       |
| `src/lib/oauth/utils/codexAuthFile.ts`              | 声明裁剪     | `CodexAuthFileError`                                  |
| `open-sse/services/tokenRefresh.ts`                 | 声明裁剪     | 提前量、全部厂商 lead 成员、废弃 provider 表和 `getRefreshLeadMs` |
| `open-sse/services/tokenRefresh/providers/codex.ts` | 宿主依赖替换 | Codex 刷新请求、旋转 refresh token 和不可恢复错误分类 |

本基线覆盖认证、用量及其依赖，排除页面、数据库和桌面宿主。GraphAgent 所需的模型注册、协议编解码和执行器按[跨供应商服务协议设计](./provider/design.md)另行确定范围和来源。

### 3.3 GLM Coding Plan

| 上游相对路径                                        | 处理方式           | 当前保留内容                                               |
| --------------------------------------------------- | ------------------ | ---------------------------------------------------------- |
| `open-sse/config/glmProvider.ts`                    | 整文件复制、别名改写 | 全部 GLM 配置：区域端点、共享模型表、anthropic 传输端点、团队计划请求头 |
| `open-sse/services/usage/glm.ts`                    | 声明裁剪、传输注入、原始 plan 名附带 | Coding Plan 配额请求及 `CREDIT_LIMIT`、Token、时间窗口解析；`planName` 归一化标识之外附带原始值（`planLabel`），供目录未命中时的展示回退 |
| `open-sse/services/usage/glmResetCards.ts`          | 声明裁剪、传输注入 | 重置卡列表、信封校验、过期过滤和排序                       |

GLM 的 vendor 产物只保留 Coding Plan 的用量读取链路（按量 API 的推理执行不在范围）。国内与国际共用实现，通过 `apiRegion` 选择 `open.bigmodel.cn` 或 `api.z.ai`。整文件恢复后的 `glmProvider.ts` 含上游统一的 `buildGlmResetCardFetch(action)`（含 `/use` 的 URL 构造），vendor 重置卡服务只调用 `"list"` 动作，不保留使用请求体；用户确认后的 `/use` 调用仍由项目自有的 `providers/glm/reset-card-redemption.ts` 实现。真实账号已验证卡片可以使用，ZCode 的剩余次数可能延迟刷新。

### 3.4 Grok Build

| 上游相对路径                                  | 处理方式           | 当前保留内容                                             |
| --------------------------------------------- | ------------------ | -------------------------------------------------------- |
| `open-sse/config/grokBuild.ts`                | 最小补丁（版本同步） | 全部 Grok Build 端点、客户端版本、会话头和授权配置；`GROK_BUILD_DEFAULT_CLIENT_VERSION` 0.2.106 → 1.0.41（随上游 origin/main，2026-06 改版后旧版本号有被拒风险） |
| `src/lib/oauth/providers/grok-cli.ts`         | 宿主解耦、传输注入 | 设备码、浏览器 PKCE、换票、JWT 身份和凭证映射            |
| `src/lib/oauth/utils/grokCliAuthJson.ts`      | 声明裁剪           | 完整 CLI `auth.json` 解析与刷新能力校验                  |
| `open-sse/executors/grok-cli.ts`              | 宿主解耦、传输注入 | 输出为 `tokenRefresh/providers/grok.ts` 的主体化令牌刷新 |
| `open-sse/services/usage/grokCli.ts`          | 宿主解耦、传输注入 | 套餐、账户级与产品级配额、额外积分和自动充值状态         |
| `open-sse/services/grokCliQuotaFrame.ts`      | 整文件复制         | gRPC-web 帧头探测与 Protobuf 解码基础                    |
| `open-sse/services/grokResetCreditsFrame.ts`  | 整文件复制         | 重置卡 Protobuf 帧解码、编码与 RPC 拆帧                  |
| `open-sse/services/grokResetCredits.ts`       | 声明裁剪、传输注入 | 重置卡查询，HTTP 或 gRPC 状态失败时不返回可用条目。兑换由 xAI 适配器独立实现         |

Grok Build 同时保留设备码、浏览器 OAuth PKCE 和完整 CLI 导入。刷新请求继续携带 CLI 响应给出的 `userId`、`email` 与 `principalType`；CLI 导入不接受只有短期 access token、缺少 refresh token 的记录。`grokResetCreditsFrame.ts` 恢复上游结构并重新依赖整文件复制的 `grokCliQuotaFrame.ts`，不再内联解码实现；解码结果回到上游判别联合形态，适配器按 `ok` 分支读取逐项有效期，在服务端生成账号绑定的选择标识。查询同时校验响应头和帧尾的 gRPC 状态。

[项目兑换实现](../../../packages/core/src/providers/xai/reset-card-redemption.ts)独立对照 OmniRoute `ea96ddeb6da8ec12e59f4b16c6666ae207f5c192` 的 [consumeGrokResetCredit 与状态映射](https://github.com/diegosouzapw/OmniRoute/blob/ea96ddeb6da8ec12e59f4b16c6666ae207f5c192/open-sse/services/grokResetCredits.ts#L103-L213) 和[兑换后刷新](https://github.com/diegosouzapw/OmniRoute/blob/ea96ddeb6da8ec12e59f4b16c6666ae207f5c192/src/lib/usage/grokResetCredits.ts#L110-L139)。使用 Grok OAuth Bearer 向 `https://grok.com/prod_mc_billing.ConsumerUiSvc/` 依次 POST `GetRemainingResets` 与 `RedeemReset`。复用现有 gRPC-Web 编解码，选择匹配后才把令牌标识写入 Protobuf 字段 10。gRPC 状态 0 为成功，9 表示已使用或无可用机会，3 且消息含 `token_id` 表示所选项无效。响应消息不透传。接口无幂等键，禁止自动重放，不沿用上游的默认选卡行为。

### 3.5 Antigravity

| 上游相对路径                                         | 处理方式           | 当前保留内容                                   |
| ---------------------------------------------------- | ------------------ | ---------------------------------------------- |
| `open-sse/config/antigravityUpstream.ts`             | 最小补丁（端点同步） | Code Assist 上游端点、onboard 与模型发现 URL；同步 OmniRoute `ANTIGRAVITY_GENERATION_BASE_URLS`（仅 `daily-cloudcode-pa.googleapis.com`） |
| `open-sse/config/antigravitySharedModels.ts`        | 整文件复制         | 共享模型目录（id / 展示名，`buildSurfaceCatalog`） |
| `open-sse/config/antigravityModelAliases.ts`        | 最小补丁（过滤同步） | 模型别名、retired/internal 及 `chat_*`/`tab_*`/`*_weekly` 过滤（对齐 OmniRoute PR #16559）与按模型可见性、展示名解析 |
| `open-sse/services/antigravityHeaders.ts`            | 最小补丁（上游指纹同步） | 全部 IDE / CLI 身份请求头函数与 profile 参数；对齐 OmniRoute `release/v3.8.55`（`3e23a8afe0`，PR #16512 / #16559 / #17913）：IDE 下限 `2.5.5`、CLI 固定为原生抓包形态 `1.4.4`（含 Go `os_type`/`arch` 与 `cl=1003595037`）；截至 2026-11-28 官方实际最新版本为 CLI `1.5.18`（2026-11-26 发布）、IDE/App `2.6.x` |
| `open-sse/services/codeAssistSubscription.ts`        | 声明裁剪、传输注入 | 套餐查询及套餐 ID 提取                         |
| `open-sse/services/tokenRefresh/providers/google.ts` | 宿主解耦、传输注入 | Google refresh token 换票                      |
| `src/lib/oauth/providers/antigravity.ts`             | 宿主解耦、传输注入 | Google 授权码换票、身份读取和 Cloud Code 项目发现 |
| `open-sse/services/usage/antigravity.ts` | 宿主解耦、官方额度窗口 | `retrieveUserQuotaSummary` 改用 `"cli"` 指纹（对齐 OmniRoute PR #18026，避免旧 IDE 指纹导致服务端裁掉 `Gemini Models` 组），额度三源仅请求 `daily-cloudcode-pa.googleapis.com`（瞬时 429/5xx/网络错误短重试一次，不回退到会返回假 100% 的 prod `cloudcode-pa.googleapis.com`），优先读取每周和 5 小时窗口并兼容 `bucket.remaining` 嵌套结构（PR #13739）与独立的 `Gemini 4 Argon` 组。缺少短窗口时用同族可见模型的最低剩余比例估算，实时桶优先于模型目录。缺少周数据时显示“未提供”。无法识别分组的模型在“其它”中单独汇总，不指定周期。满额且无重置时间仍为 100%。 |

Antigravity 不复制上游数据库、连接记录和版本探测网络请求。`antigravityHeaders.ts` 恢复上游签名（含 `AntigravityClientProfile` 参数，默认 `"ide"`），同步 OmniRoute `release/v3.8.55`（`3e23a8afe0`）的客户端指纹更新（PR #16512 / #16559 / #17913），用固定版本（IDE `2.5.5`、CLI `1.4.4` + `cl=1003595037`）替换在线版本缓存依赖，同时在源码注释中标注截至 2026-11-28 的官方实际最新版本（CLI `1.5.18`、IDE/App `2.6.x`）。项目标识、OAuth 客户端选择与套餐信息由适配器保存为公开元数据，刷新凭证仍只进入加密信封；无法发现项目时明确拒绝接入，不用伪造项目 ID 继续请求。用量查询保留上游三源：`retrieveUserQuotaSummary` 使用 `"cli"` profile 获取完整的 `Gemini Models` 与 `Claude and GPT models`（及独立 `Gemini 4 Argon` 组），模型级数据仅作短窗口缺失时的降级补缺。已声明的配额组成员优先于引擎 ID 或目录展示名的族名识别。接入时保存订阅名称，刷新时优先采用实时订阅，缺失时沿用当前账号的快照。Google AI Pro 的付费标识为 `g1-pro-tier`，同一账号的接入档位可为 `free-tier`。

### 3.6 Claude Code 与 OpenCode Go

| 上游相对路径                                             | 处理方式           | 当前保留内容                                      |
| -------------------------------------------------------- | ------------------ | ------------------------------------------------- |
| `src/lib/oauth/utils/claudeAuthImport.ts`                | 声明裁剪           | Claude Code `.credentials.json` 纯解析与校验      |
| `open-sse/services/tokenRefresh/providers/claudeOAuth.ts` | 宿主解耦、传输注入 | Claude OAuth 旋转刷新与不可恢复错误分类（目标产物改名 `tokenRefresh/providers/claude.ts`）           |
| `open-sse/services/usage/claude.ts`                      | 宿主解耦、传输注入 | OAuth 用量、bootstrap 身份及模型范围额度           |
| `open-sse/services/usage/opencode.ts`                    | 合并裁剪、传输注入 | OpenCode Go 三窗口展示；请求和校验逻辑同时参考 `opencodeQuotaFetcher.ts` |

Claude Code 当前只开放官方 CLI OAuth 凭据只读导入，不增加与现有本机回环语义不同的托管回调交互。导入时验证用量；令牌临近到期或用量端点拒绝时走旋转刷新。OpenCode Go 只接收长期 API Key，使用官方 `https://opencode.ai/zen/go/v1/usage` 端点并保留 5 小时、周、月三个窗口。两者均删除 OmniRoute 数据库、缓存注册、限流总线、路由和推理依赖，通过注入的 `fetchImpl` 使用桌面网络宿主。

### 3.7 闭包扩展模块

按最小修改原则，以下纯上游模块为支持整文件复制而扩入 vendor，全部零外部依赖：

| 上游相对路径                                        | 引入原因                                                       |
| ---------------------------------------------------- | -------------------------------------------------------------- |
| `open-sse/config/providerHeaderProfiles.ts`         | `oauth.ts` 与 `grokBuild.ts` 整文件复制的头部指纹来源          |
| `open-sse/config/anthropicHeaders.ts`               | `glmProvider.ts` 整文件复制的 Anthropic 版本头与 beta 头来源  |
| `open-sse/config/context1m.ts`                      | `anthropicHeaders.ts` 的 1M 上下文 beta 判定                  |
| `src/shared/constants/claudeCodeClient.ts`          | `glmProvider.ts` 与 `anthropicHeaders.ts` 的 Claude Code 指纹 |
| `src/shared/constants/antigravityClientProfile.ts`  | `antigravityHeaders.ts` 的 profile 类型                       |
| `open-sse/utils/cursorAgentCliVersionPin.ts`        | `oauth.ts` 的 Cursor 版本固定值                                |
| `src/lib/oauth/gitlab.ts`                           | `oauth.ts` 的 GitLab OAuth 端点构造                            |

### 3.8 GitHub Copilot

| 上游相对路径                            | 处理方式           | 当前保留内容                                       |
| --------------------------------------- | ------------------ | -------------------------------------------------- |
| `open-sse/services/usage/github.ts`     | 传输注入、原始 plan 值透传 | `copilot_internal/user` 付费/免费两形态配额解析（含 #2876 免费档剩余计数语义）；原始 `copilot_plan` / `access_type_sku` 透传为数据层标识，推断合成标签降级为未命中回退（`planLabel`），并补 AI Credits 时代的 Max 分支 |

该叶子随 2026-10-14 的 Copilot 接入加入闭包但当时遗漏了 `.diff`，于 2026-10-15 数据侧批次补建（含 `rawAmounts` 标注、严格 TS 收窄与 plan 透传三族偏差）。

### 3.9 Kimi Code 与 Moonshot 开放平台

| 上游相对路径                                                  | 处理方式                                                    |  当前保留内容                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------------------- | ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `open-sse/config/providers/registry/kimi/coding/runtime.ts`   | 整文件复制                                                  |  Kimi Code CLI 指纹常量、`X-Msh-*` 身份头构造、设备标识归一化与 CLI User-Agent                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `open-sse/utils/kimiDevice.ts`                                | 整文件复制                                                  |  按操作系统推导设备型号                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `open-sse/utils/kimiJwt.ts`                                   | 整文件复制                                                  |  访问令牌 JWT 载荷解析（`sub` / `exp`）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `src/shared/utils/formatting.ts`                              | 整文件复制                                                  |  `safePercentage`（用量叶子的 utilization 回退）与 `maskSegment`                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `src/shared/utils/maskEmail.ts`                               | 整文件复制                                                  |  `formatting.ts` 的邮箱脱敏依赖                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `src/shared/utils/kimiBilling.ts`                             | 最小补丁（去除跟踪参数）                                    |  加油包（Extra Usage）公开契约与展示行；`KIMI_CODE_ADDITIONAL_CREDITS_URL` 去掉上游的 `aff=omniroute` 推广跟踪参数，本项目不复用 OmniRoute 的联盟跟踪身份                                                                                                                                                                                                                                                                                                                                                                                |
| `open-sse/services/usage/kimi.ts`                             | 宿主解耦、传输注入、客户端身份可选、比例池解析              |  `/usages` 用量读取：会员等级映射、`usage` 周窗口与 `limits[]` 滚动窗口（计数形态）、`usages.limit_5h` / `limit_7d` / `limit_month_total` / `limit_month_code` 比例池（`used_ratio` + `reset_time`）、同一窗口计数与比例的合并规则、utilization 回退、加油包钱包定点换算；每个配额带 `rawAmounts`；`plan` 只表示档位（未知为空串，不再回退服务名 “Kimi Coding”）；`fetchImpl` 与 `apiBaseUrl` 注入（国内 `api.kimi.com`、国际 `api.kimi.ai`），CLI 指纹仅在 `clientIdentity = "kimi-code-cli"` 时携带，否则用调用方传入的真实 User-Agent |
| `src/lib/oauth/providers/kimi-coding.ts`                      | 宿主解耦、传输注入、端点参数化                              |  设备码申请与轮询、令牌映射；不再读写 OmniRoute 数据目录（稳定设备标识由调用方的宿主设置提供），鉴权端点作为参数（两个地区各自的主机），验证 URL 只接受 https 或本机回环，`expires_in` 缺失时回退 JWT `exp` 再回退 30 分钟                                                                                                                                                                                                                                                                                                               |
| `open-sse/services/tokenRefresh/providers/kimiCoding.ts`      | 宿主解耦、传输注入（改名 `tokenRefresh/providers/kimi.ts`） |  用持久化的设备身份刷新令牌；删除 `@ts-nocheck`、代理上下文与日志参数，`invalid_grant` / `invalid_request` 归为不可恢复错误，客户端身份同样遵循持久化的 `clientIdentity`                                                                                                                                                                                                                                                                                                                                                                 |

Kimi 的 vendor 产物只保留订阅用量读取与设备码授权两条协议链路；开放平台（按量 API）的推理走项目自有的模型策略与通用协议编译器，不引入上游 executor。客户端身份是本批次的核心偏差：上游无条件携带官方 CLI 指纹（`X-Msh-Platform: kimi_code_cli` 与 `kimi-code-cli/<version>`），而 Kimi 官方社区规范明确禁止篡改客户端身份，因此本项目默认使用真实身份（`astra-conductor`），CLI 指纹改为用户显式开启的兼容选项，并在账号公开元数据记录 `clientIdentity`，刷新与用量读取沿用授权时的选择。国际版端点（`api.kimi.ai` / `auth.kimi.ai`）的 API 主机已由官方模型配置文档确认，鉴权主机仍来自第三方实现的观测，待真实账号验收确认。

`/usages` 存在两种生产形态，上游叶子只认计数形态。2026-12-02 真实账号验收（国内版、设备码、真实身份）确认：Free 账号的返回既没有会员等级也没有任何配额窗口，上游把它回退成 `plan: "Kimi Coding"` 并附带 “Usage tracked per request” 的 `message`，在 PolyQuota 里显示为未识别档位加一张空卡片。同期核对的 CodexBar 线上记录（`steipete/CodexBar` issue #3694 / #3754 / #4306 与 PR #4311，commit `a26ca57b`）表明新版套餐还会返回比例池 `usages.limit_5h` / `limit_7d` / `limit_month_total` / `limit_month_code`（字段 `used_ratio` 与 `reset_time`），并且可以完全没有 `user` 键。本批次的处理：

- 叶子层同时解析两种形态。同一窗口同时存在计数与比例池时，只有在计数是真实读数（上报了 `used` 或 `remaining`）、两者重置时刻相差不超过 2 秒、且计数更耗尽的情况下保留计数；其余情况以有效的比例池为准，无效比例池不压掉计数。`limit_month_total` 作为与 Kimi 其余功能共享的月度总额度窗口，`limit_month_code` 只是其中 Kimi Code 的占用比例，单独上报，不作为独立限额。
- 已连接但没有任何窗口是成功形态；返回体只剩未知键时以 `unrecognizedKeys` 标出，适配器抛出带键名的上游错误，不把形态漂移伪装成“暂无额度”。
- 会员等级缺失或为 `LEVEL_UNSPECIFIED` 时 `plan` 为空串；适配器在“无等级且无任何窗口”时归为 `free`。官方口径是 Kimi Code 仅新套餐 Plus 及以上、旧套餐 Andante 及以上可用，Free 与 Go 不含编程额度；Go 账号的返回是否带等级尚未验证，若同样不带等级会被归为 Free，待校准。

## 4. 手工改动明细

### 4.1 路径别名

| 文件                                                | 上游写法                                   | 当前写法                                          |
| --------------------------------------------------- | ------------------------------------------ | ------------------------------------------------- |
| `open-sse/config/codexClient.ts`                    | `@/shared/constants/codexClient`           | `@omniroute/src/shared/constants/codexClient.ts`  |
| `src/lib/oauth/constants/oauth.ts`                  | `@omniroute/open-sse/utils/publicCreds.ts` | 保持该命名别名                                    |
| `src/lib/oauth/utils/codexAuthImport.ts`            | `@/lib/oauth/utils/codexAuthFile`          | `@omniroute/src/lib/oauth/utils/codexAuthFile.ts` |
| `open-sse/services/tokenRefresh/providers/codex.ts` | 跨目录依赖 OmniRoute 配置模块              | `@omniroute/src/lib/oauth/constants/oauth.ts`     |
| `open-sse/config/glmProvider.ts`                    | `@/shared/constants/claudeCodeClient`      | `@omniroute/src/shared/constants/claudeCodeClient.ts` |
| `open-sse/config/anthropicHeaders.ts`               | `@/shared/constants/claudeCodeClient`      | `@omniroute/src/shared/constants/claudeCodeClient.ts` |
| `open-sse/config/providerHeaderProfiles.ts`         | `@/shared/constants/antigravityClientProfile` | `@omniroute/src/shared/constants/antigravityClientProfile.ts` |
| `open-sse/services/antigravityHeaders.ts`           | `@/shared/constants/antigravityClientProfile` | `@omniroute/src/shared/constants/antigravityClientProfile.ts` |

别名同时配置在 Core 的 TypeScript、Vitest 和 esbuild 构建链中。不得把 `references/omniroute` 变成运行时依赖。

### 4.2 类型补充

类型补充用于让保留代码在本项目的严格 TypeScript 配置下独立编译，不改变请求参数和返回值语义：

- `pkce.ts` 为 `generateCodeVerifier`、`generateCodeChallenge` 和 `generateState` 补充参数或返回类型；
- `providers/codex.ts` 为配置、令牌、JWT claim、post-exchange 结果和映射函数补充局部类型，并把相对导入补全为 `.ts`；
- `tokenRefresh/shared.ts` 删除 `@ts-nocheck`，增加 `RefreshLogger`、表单输入、响应结果和错误对象的类型收窄；
- `tokenRefresh/providers/codex.ts` 增加明确的刷新结果联合类型，并对未知 JSON 字段做运行时类型检查。

这些修改应优先通过 TypeScript Compiler API 定位函数、参数和声明，而不是依赖行号或宽泛正则。

### 4.3 顶层声明和对象成员裁剪

#### `src/lib/oauth/constants/oauth.ts`

历史上的 `stage7.ts` 拆分已在收敛中取消：`oauth.ts` 整文件复制，保留全部厂商 OAuth 配置与 `PROVIDERS` 汇总表，原 `GROK_CLI_CONFIG`、`GROK_BUILD_OAUTH_CONFIG`、`ANTIGRAVITY_CONFIG` 等声明回到同一来源文件，一并保留四个纯依赖模块（见第 3.7 节）。公开客户端凭证继续从 `publicCreds.ts` 读取，不在项目适配器中复制常量。

#### `open-sse/services/refreshSerializer.ts`

整文件复制。历史裁剪只保留 Codex / OpenAI 旋转组，收敛后 `ROTATION_LOCK_GROUP` 保留上游全部成员——串行组映射是零依赖纯数据，未接入厂商的成员不产生任何行为。

#### `open-sse/services/tokenRefresh.ts`

该文件不复制总刷新调度器（其依赖闭包命中 `proxyFetch` 拒绝路径），`select` 保留：

- `TOKEN_EXPIRY_BUFFER_MS`；
- `REFRESH_LEAD_MS`（上游全部厂商成员，含 Antigravity / AGY 的 15 分钟非旋转提前量）；
- `DEPRECATED_PROVIDERS`、`isDeprecatedProvider`、`getDeprecationNotice`；
- `getRefreshLeadMs`。

连接读取、数据库更新、代理、provider 分派、定时任务和全局状态全部删除。

#### `src/lib/oauth/utils/codexAuthImport.ts`

保留 `ParsedCodexAuth`、JWT 纯解析辅助函数和 `parseAndValidateCodexAuth`。删除：

- 数据库 provider 导入；
- 账号查重和选择逻辑；
- `CreateConnectionOptions`；
- `createConnectionFromAuthFile` 以及创建、更新连接的代码。

#### `src/lib/oauth/utils/codexAuthFile.ts`

只保留 `CodexAuthFileError`。删除文件读取、写回、备份、连接同步和其它宿主逻辑。

### 4.4 HTTP 传输与宿主依赖替换

#### `src/lib/oauth/providers/codex.ts` 与 `src/lib/oauth/codexDeviceFlow.ts`

阶段 5 的桌面宿主需要让授权、设备码、刷新和用量请求遵循同一代理边界，因此浏览器授权码换票以及设备码的 user code、轮询和换票函数均增加可选 `fetchImpl` 参数，默认仍使用全局 `fetch`。请求端点、表单、错误分类、轮询间隔和超时行为不变；Core 适配器在桌面运行时注入 Electron 网络传输。

#### `open-sse/services/usage/codex.ts`

为 `getCodexUsage` 增加 `fetchImpl: typeof fetch = fetch` 参数，并把内部请求改为调用该参数。默认行为仍使用全局 `fetch`，测试和阶段 3 适配器可以注入传输；请求 URL、工作区头、身份头和窗口归一化保持不变。

`parsePaidCredits` 独立解析顶层 `credits`。字段参考 [OmniRoute 907ca1c61a 的 parseCodexPaidCredits](https://github.com/diegosouzapw/OmniRoute/blob/907ca1c61a18163ebf0949ebf48b821f4bbbdbec/src/lib/providers/codexPaidCredits.ts) 和 [OpenAI 客户端 map_credits](https://github.com/openai/codex/blob/157d33b49848f1155997c27723e67b6671f7bbb8/codex-rs/backend-client/src/client.rs#L911-L919)。缺失的可用标记与明确的 false 分开，未知余额保留空值。不引入上游的付费开关、预检或路由依赖。

#### `open-sse/services/usage/antigravity.ts` 的积分读取

`googleOneCredits` 从现有 `loadCodeAssist` 响应提取 `paidTier.availableCredits`。独立解析依据 [CLIProxyAPI 的 Antigravity 余额读取](https://github.com/router-for-me/CLIProxyAPI/blob/fb3ba1e15de80ffc2465c635ce82f8e4fe70fe0d/internal/runtime/executor/antigravity_executor_credits.go#L2638-L2664) 和 [Gemini CLI 的 getG1CreditBalance](https://github.com/google-gemini/gemini-cli/blob/153967b395520a79fb9c1839eaa47c0fb73764c0/packages/core/src/billing/billing.ts#L115-L136)。保留每条 Google One AI 余额，非法金额或合计越界时整组留空。舍弃 OmniRoute 的生成请求余额探测、推理重试和余额缓存。

#### GLM 用量与重置卡

`getGlmUsage` 与 `fetchGlmResetCardList` 增加可选 `fetchImpl`，由桌面宿主统一注入 Electron 网络传输。配额解析保留上游区域、窗口和额度语义；重置卡请求失败按不可用处理，不伪造空卡。默认展示不暴露上游记录 ID；可使用条目只把记录 ID 作为不透明 `actionToken` 交给渲染层，主进程在使用前重新读取列表并匹配该标识，API Key 与请求体不进入渲染层。使用成功后应用先移除本地对应条目；后续刷新持续过滤上游仍返回的已用标识，直到供应商首次确认该条目消失，避免缓存旧列表恢复已用次数。

#### Grok Build 与 Antigravity

两家新增协议函数都增加可选 `fetchImpl`，由 Core 适配器注入桌面 HTTP 宿主。Grok Build 删除连接数据库、Cookie 会话和执行器调用，保留 OAuth、完整 CLI 凭据、主体化刷新、用量与重置卡查询；使用协议由 xAI 适配器负责。Antigravity 删除数据库读写、连接选择、代理上下文和在线版本探测，保留 Google OAuth、身份请求头、项目发现、套餐与用量请求，并复用服务无关的额度动作契约承接后续能力。

#### `open-sse/services/tokenRefresh/providers/codex.ts`

主要变化如下：

- 删除 `runWithProxyContext` 和 `proxyConfig`；
- 将 HTTP 传输改为 `fetchImpl: typeof fetch = fetch`；
- 复用裁剪后的 `CODEX_CONFIG.clientId` 和 `CODEX_CONFIG.tokenUrl`；
- 保持刷新表单不发送 `scope`；
- 成功时保存旋转后的 `refresh_token`，上游未返回新值时沿用旧值；
- 将已知 OAuth 错误以及任意 HTTP 401 归为不可恢复错误；
- 对非 JSON 错误、未知响应字段和未知异常做显式类型收窄。

#### Kimi Code

`getKimiUsage`、`requestKimiDeviceCode`、`pollKimiDeviceToken` 与 `refreshKimiCodingToken` 均增加 `fetchImpl`，由 Core 适配器注入桌面 HTTP 宿主。上游的宿主耦合（OmniRoute 数据目录中的设备标识文件、`PROVIDERS` 配置表、代理上下文）全部替换为调用方传入的参数：稳定设备标识保存在产品设置库（`provider.kimi.deviceId`），鉴权端点由 `providers/kimi/regions.ts` 按接入点给出。上游错误体只留在叶子层返回的 `message` 中，适配器按其形态归类为认证失效、上游失败或网络失败，公开错误不回显原文。

用量返回的成功形态不再携带 `message`（上游用 “Usage tracked per request” 表示已连接但无窗口），`message` 只表示失败；形态漂移通过 `unrecognizedKeys` 单独返回，公开错误只回显未知的顶层键名。

代理策略属于阶段 3 的 HTTP 宿主端口，不能重新复制 `proxyFetch` 或 OmniRoute 的全局代理上下文。

## 5. 明确排除的来源

手工复制和后续升级都要检查完整依赖，排除以下内容。

- `src/app/**`、React、Next.js 和 OAuth 页面；
- `src/lib/db/**` 及连接创建、更新、查重和云同步；
- `src/lib/oauth/utils/server.ts` 的回环服务器；
- `open-sse/utils/proxyFetch.ts`、MITM、relay、tunnel 和全局代理上下文；
- `src/lib/oauth/utils/codexSessionImport.ts`；
- `open-sse/executors/grok-web.ts`；
- CLI 凭证回写、备份和本地文件修改；
- Cookie、Web Session、localStorage、浏览器配置目录、DOM 自动化或开发者工具抓取；
- 推理执行器、路由、健康检查总调度器、重置额度兑换和定时任务。

如果保留声明引用了这些模块，应继续缩小声明、改成稳定宿主端口或注入依赖，不能直接扩大复制范围。

## 6. 手工维护与上游升级

1. **固定来源。** 对照上游提交、源路径和许可证确认需要的协议行为。模块另行对齐其他版本时，列明对应提交、行为差异与采用理由。
2. **优先原样复制。** 纯协议文件及其必要的纯依赖可整文件保留。未启用供应商的纯声明若未引入额外依赖，可以保留。只有依赖触及第 5 节排除范围或无法解开宿主耦合时才裁剪。
3. **逐项审查改动。** 别名改写、传输注入、严格类型补充与协议行为修正分别说明。检查所有导入，确保宿主、数据库和代理栈未随依赖带入。
4. **更新基线。** 按第 2 节重算本地 `.diff`，同时更新源文件映射、改动说明和离线特征测试。真实请求暴露遗漏时，先核对来源，再修正实现和用例。
5. **单独升级上游。** 比较新旧提交，逐文件核对新增依赖、失效补丁与已移除的文件。完成类型检查、测试、构建和模块加载检查后，更新固定提交及相关章节。

## 7. 验收基线

以下是当前手工维护的范围与验收结果。

- vendor 共有 60 个 TypeScript 协议产物与一份 LICENSE（含第 3.7 节的 7 个闭包扩展模块、第 3.8 节的 GitHub Copilot 用量叶子与第 3.9 节的 9 个 Kimi 协议叶子），另有 61 份可追溯到上游来源的 `.diff`（60 份产物 diff 与 LICENSE.diff；`github.ts` 的 diff 于 2026-10-15 数据侧批次补建，此前接入时遗漏）；
- 其中 22 个为零 diff 整文件复制（含 Kimi 批次的 5 个整文件复制；`grokBuild.ts` 随版本同步转为带补丁偏差，`antigravityModelAliases.ts` 与 `antigravityUpstream.ts` 随 Antigravity 批次转为带补丁偏差；改名产物 `claude.ts`、`kimi.ts` 按目标路径、`grok.ts` 按上游来源路径保存并对照各自上游来源计算差异）；非空差异共 38 份，合计 -4940 / +2190 行（2026-12-03 按 Kimi 真实账号验收结果补入比例池解析后，按第 2 节命令重算 `usage/kimi.ts` 并更新合计；统计 `^-` / `^+` 行且不含 diff 头；2026-12-02 Kimi 批次后的整体重算发现 Antigravity 批次遗留旧 diff，使此前记录的 -4684 / +1547 偏低）；
- 不存在 `references/omniroute` 运行时导入、单个 `@/*` 或外部 `@omniroute/*` 依赖；vendor 的外部依赖只有 Node 内置模块与 `zod`；
- 浏览器 OAuth、设备授权、CLI 导入、换票、刷新和用量均有无网络特征测试；
- Core 的类型检查、测试、构建和编译后模块加载通过；
- 编译后的 JavaScript 不残留未解析的 `@omniroute/*`；
- Codex 三种认证方式已经完成真实账号闭环；Grok Build 与 Antigravity 已随阶段 7 完成逐种交互式真实账号验收；Claude Code 与 OpenCode Go 已于 2026-10-12 通过真实账号测试验收；Kimi Code 国内版已于 2026-12-02 通过真实账号验证设备码授权（真实身份）与 Free 账号的用量读取，API Key、付费账号的比例池与月度总额度、令牌刷新、国际版以及 Moonshot 开放平台目录 / 推理仍只有无网络特征测试，待真实账号验收。
