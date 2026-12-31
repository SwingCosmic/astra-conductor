# 供应商接入清单与来源依据

当前 [Core 注册表](../../../../packages/core/src/providers/contributions.ts) 包含 **12 个内置供应商、20 个接入点**。其中 5 个同时支持订阅用量与推理，6 个仅提供订阅用量，9 个仅提供模型连接。GraphAgent 另有 2 种[自定义模板](#自定义模板)，按用户创建的实例单独管理。

点击 `providerId` 查看供应商声明、协议来源、实现代码与验证范围。两列 ID 前的图标直接引用[共享 UI 资产](../../../../packages/shared-ui/src/presentation.ts)，悬停可查看对应的 `iconKey`。[平台总体设计](./design.md#标识命名规则)定义标识与归属，[Core 详细设计](./core-design.md#35-接入点与模板策略解析)说明绑定规则，[请求管道](./request-pipeline.md#31-策略接口)定义策略回调。

## 内置接入点

“用量”指 PolyQuota 可查询的订阅额度。“目录与推理”列出 GraphAgent 的模型发现方式和可配置协议。Chat、Responses、Messages 分别指 OpenAI Chat Completions、OpenAI Responses、Anthropic Messages。「—」表示该入口仅提供账号与订阅用量，GraphAgent 在模型页标注「仅订阅用量」。单个模型仍受账号授权与模型能力约束。

| `providerId` | `offeringId` 与展示名 | 认证方式 | 用量 | 目录与推理 |
| --- | --- | --- | --- | --- |
| <img src="../../../../packages/shared-ui/src/assets/icon/openai.svg" width="16" height="16" alt="openai" title="openai"> [`openai`](#openai) | <img src="../../../../packages/shared-ui/src/assets/icon/openai.svg" width="16" height="16" alt="codex" title="codex"> `codex`<br/>OpenAI Codex | 浏览器 OAuth、设备码、Codex CLI 导入 | 有 | Codex 目录 · Responses |
| <img src="../../../../packages/shared-ui/src/assets/icon/openai.svg" width="16" height="16" alt="openai" title="openai"> [`openai`](#openai) | <img src="../../../../packages/shared-ui/src/assets/icon/openai.svg" width="16" height="16" alt="openai" title="openai"> `openai-api-key`<br/>OpenAI API | API Key | 无 | 原生目录 · Chat、Responses |
| <img src="../../../../packages/shared-ui/src/assets/icon/zai.svg" width="16" height="16" alt="zai" title="zai"> [`zai`](#智谱与-zai) | <img src="../../../../packages/shared-ui/src/assets/icon/bigmodel.svg" width="16" height="16" alt="bigmodel" title="bigmodel"> `bigmodel-coding-plan`<br/>BigModel Coding Plan | ZCode 导入、API Key | 有 | 国内原生目录 · Chat、Messages |
| <img src="../../../../packages/shared-ui/src/assets/icon/zai.svg" width="16" height="16" alt="zai" title="zai"> [`zai`](#智谱与-zai) | <img src="../../../../packages/shared-ui/src/assets/icon/zai.svg" width="16" height="16" alt="zai" title="zai"> `zai-coding-plan`<br/>Z.ai Coding Plan | ZCode 导入、API Key | 有 | 国际原生目录 · Chat、Messages |
| <img src="../../../../packages/shared-ui/src/assets/icon/xai.svg" width="16" height="16" alt="xai" title="xai"> [`xai`](#xai) | <img src="../../../../packages/shared-ui/src/assets/icon/grok.svg" width="16" height="16" alt="grok" title="grok"> `grok-build`<br/>Grok Build | 设备码、浏览器 OAuth、Grok CLI 导入 | 有 | Grok Build 目录 · Responses |
| <img src="../../../../packages/shared-ui/src/assets/icon/google.svg" width="16" height="16" alt="google" title="google"> [`google`](#google) | <img src="../../../../packages/shared-ui/src/assets/icon/antigravity.png" width="16" height="16" alt="antigravity" title="antigravity"> `antigravity`<br/>Antigravity | 浏览器 OAuth | 有 | — |
| <img src="../../../../packages/shared-ui/src/assets/icon/google.svg" width="16" height="16" alt="google" title="google"> [`google`](#google) | <img src="../../../../packages/shared-ui/src/assets/icon/gemini.svg" width="16" height="16" alt="gemini" title="gemini"> `gemini-api-key`<br/>Gemini API | API Key | 无 | Gemini 原生目录 · GenerateContent、TTS、Interactions TTS |
| <img src="../../../../packages/shared-ui/src/assets/icon/anthropic.svg" width="16" height="16" alt="anthropic" title="anthropic"> [`anthropic`](#anthropic) | <img src="../../../../packages/shared-ui/src/assets/icon/claude.svg" width="16" height="16" alt="claude" title="claude"> `claude-code`<br/>Claude Code | Claude Code CLI 导入 | 有 | — |
| <img src="../../../../packages/shared-ui/src/assets/icon/opencode.svg" width="16" height="16" alt="opencode" title="opencode"> [`opencode`](#opencode) | <img src="../../../../packages/shared-ui/src/assets/icon/opencode.svg" width="16" height="16" alt="opencode" title="opencode"> `opencode-go`<br/>OpenCode Go | API Key | 有 | 原生目录 · Chat |
| <img src="../../../../packages/shared-ui/src/assets/icon/github.svg" width="16" height="16" alt="github" title="github"> [`github`](#github) | <img src="../../../../packages/shared-ui/src/assets/icon/copilot.svg" width="16" height="16" alt="copilot" title="copilot"> `github-copilot`<br/>GitHub Copilot | 设备码 | 有 | — |
| <img src="../../../../packages/shared-ui/src/assets/icon/moonshot.svg" width="16" height="16" alt="moonshot" title="moonshot"> [`moonshot`](#月之暗面) | <img src="../../../../packages/shared-ui/src/assets/icon/kimi.svg" width="16" height="16" alt="kimi" title="kimi"> `kimi-code-cn`<br/>Kimi Code 国内版 | API Key、设备码 | 有 | — |
| <img src="../../../../packages/shared-ui/src/assets/icon/moonshot.svg" width="16" height="16" alt="moonshot" title="moonshot"> [`moonshot`](#月之暗面) | <img src="../../../../packages/shared-ui/src/assets/icon/kimi.svg" width="16" height="16" alt="kimi" title="kimi"> `kimi-code-global`<br/>Kimi Code 国际版 | API Key、设备码 | 有 | — |
| <img src="../../../../packages/shared-ui/src/assets/icon/moonshot.svg" width="16" height="16" alt="moonshot" title="moonshot"> [`moonshot`](#月之暗面) | <img src="../../../../packages/shared-ui/src/assets/icon/kimi.svg" width="16" height="16" alt="kimi" title="kimi"> `kimi-api-key`<br/>Kimi API | API Key | 无 | Moonshot 开放平台目录 · Chat、Responses、Messages |
| <img src="../../../../packages/shared-ui/src/assets/icon/api-key.svg" width="16" height="16" alt="api-key" title="api-key"> [`compatible-api-key`](#兼容-api-key) | <img src="../../../../packages/shared-ui/src/assets/icon/api-key.svg" width="16" height="16" alt="api-key" title="api-key"> `compatible-api-key`<br/>兼容 API Key | API Key | 无 | 按已配置的兼容协议发现或手工登记 |
| <img src="../../../../packages/shared-ui/src/assets/icon/deepseek.svg" width="16" height="16" alt="deepseek" title="deepseek"> [`deepseek`](#deepseek) | <img src="../../../../packages/shared-ui/src/assets/icon/deepseek.svg" width="16" height="16" alt="deepseek" title="deepseek"> `deepseek-api-key`<br/>DeepSeek API | API Key | 无 | OpenAI 兼容目录 · Chat、Responses、Messages |
| <img src="../../../../packages/shared-ui/src/assets/icon/openrouter.svg" width="16" height="16" alt="openrouter" title="openrouter"> [`openrouter`](#openrouter) | <img src="../../../../packages/shared-ui/src/assets/icon/openrouter.svg" width="16" height="16" alt="openrouter" title="openrouter"> `openrouter-api-key`<br/>OpenRouter API | API Key | 无 | 站点 Key 目录过滤 · Chat、Responses |
| <img src="../../../../packages/shared-ui/src/assets/icon/alibaba.svg" width="16" height="16" alt="alibaba" title="alibaba"> [`alibaba`](#百炼与千问) | <img src="../../../../packages/shared-ui/src/assets/icon/qwen.svg" width="16" height="16" alt="qwen" title="qwen"> `aliyun-api-key`<br/>百炼 / 千问 API（按量） | 按量 API Key | 无 | OpenAI 兼容目录 · Chat、Responses、Messages |
| <img src="../../../../packages/shared-ui/src/assets/icon/alibaba.svg" width="16" height="16" alt="alibaba" title="alibaba"> [`alibaba`](#百炼与千问) | <img src="../../../../packages/shared-ui/src/assets/icon/qwen.svg" width="16" height="16" alt="qwen" title="qwen"> `aliyun-token-plan`<br/>百炼 / 千问 Token Plan | Token Plan API Key | 无 | 协议 Key 目录过滤 · Chat、Responses、Messages |
| <img src="../../../../packages/shared-ui/src/assets/icon/alibaba.svg" width="16" height="16" alt="alibaba" title="alibaba"> [`alibaba`](#百炼与千问) | <img src="../../../../packages/shared-ui/src/assets/icon/alibaba.svg" width="16" height="16" alt="alibaba" title="alibaba"> `aliyun-coding-plan`<br/>百炼 Coding Plan（旧版） | Coding Plan API Key | 无 | 旧版随包清单 · Chat、Messages |
| <img src="../../../../packages/shared-ui/src/assets/icon/alibaba.svg" width="16" height="16" alt="alibaba" title="alibaba"> [`alibaba`](#百炼与千问) | <img src="../../../../packages/shared-ui/src/assets/icon/qwen.svg" width="16" height="16" alt="qwen" title="qwen"> `aliyun-token-plan-subscription`<br/>百炼 / 千问 Token Plan 订阅 | 千问设备码 | 个人版 | — |

## 来源与验证口径

所有协议实现均须有可靠的[来源代码依据](../protocol-source-policy.md)。存量条目中仅列出接口文档、服务地址或本项目实现的部分，源码依据待补。实际请求成功与源码可追溯性分别核对。

- **受控抽取**指从 [OmniRoute 固定提交](https://github.com/diegosouzapw/OmniRoute/tree/3ee283bb944d6d62cc219f74317d5186942e1780) 选取协议代码，基线为 `3ee283bb944d6d62cc219f74317d5186942e1780`。运行时使用[仓内副本](../../../../packages/core/src/vendor/omniroute/)。[手工抽取基线](../omniroute-manual-extraction-baseline.md)第 3、4 节记录上游路径、裁剪和补丁。个别模块后续对齐的版本在下文单列。
- **协议参考**指列明来源和核对到的协议细节，由本项目独立实现。npm 包、客户端产物以及许可不明或不兼容的仓库只用于协议参考。[参考源码映射](../../../graph-agent/reference-code-map.md#1-核对版本)登记核对版本。参考仓库的当前检出版本可能与接入依据不同。
- **项目实现**包括账号保存、凭据生命周期、用量归一化、目录合并和推理策略。标准协议由 [OpenAI](../../../../packages/core/src/protocols/openai/)、[Anthropic](../../../../packages/core/src/protocols/anthropic/) 和 [Gemini](../../../../packages/core/src/protocols/gemini/) 模块实现，见[协议设计](./protocol-design.md)与[请求管道](./request-pipeline.md)。
- **验证范围**按能力记录。“实测”限于已确认的账号、接口或操作。“离线”表示仓内测试覆盖相应行为，未确认真实服务结果。登录、用量、目录和实际推理分别判断。

### 单轮服务端工具协议依据

[Core 绑定工具声明](../../../../packages/core/src/providers/model-server-tools.ts)和[Chat 原生回执解析](../../../../packages/core/src/protocols/translation/ToolActivityTracker.ts)按以下来源独立实现，覆盖原生 JSON、SSE、请求约束与重复回执的离线用例。

- [New API](https://github.com/QuantumNous/new-api/tree/bd900c868ca578dbb1316288233fa86cacea929d) 的 `relay/channel/ali/web_search.go` 中 `encodeWebSearch` 与 `ensureAnthropicWebSearchEntrypoint` 对应 Chat 搜索开关和 Messages 系统标识块。`relaykit/relayconvert/internal/toolconv/encode.go` 提供搜索工具类型，`relay/channel/deepseek/web_search.go` 的 `responsesToolUsage` 和 `relay/channel/claude/relay-claude.go` 区分响应项与累计用量。`relaykit/dto/gemini.go` 定义网页来源块。
- OmniRoute `2f42a9ac19d1a247ec9ce5473b790843724b3061` 的 `open-sse/services/webFetchInterception.ts` 中 `WEB_FETCH_TOOL_TYPES` 提供 Messages 抓取类型。GraphAgent 保留上游执行，不引入本地拦截替代。
- 厂商差异按[千问联网搜索](https://platform.qianwenai.com/docs/developer-guides/tool-calling/web-search)、[网页抓取](https://platform.qianwenai.com/docs/developer-guides/tool-calling/web-scraping)、[图片搜索](https://platform.qianwenai.com/docs/developer-guides/tool-calling/image-search)、[代码解释器](https://platform.qianwenai.com/docs/developer-guides/tool-calling/code-interpreter)及 [DeepSeek Responses](https://api-docs.deepseek.com/zh-cn/guides/responses_api/) 的接口说明核对。次数取上游报告的累计值，不将每条进度事件折算为费用。

## 逐供应商依据

每节首行列出供应商展示名与 `capabilities`，点击名称可查看声明文件。同一供应商的不同接入点可分别承载用量、模型目录或推理能力。图标查找和回退遵循[展示元数据规则](./core-design.md#25-展示元数据的归属边界)。

### OpenAI

[OpenAI](../../../../packages/core/src/providers/openai/descriptor.ts) · `account`、`usage`、`model-catalog`、`inference`

- **Codex** 的 OAuth PKCE、设备码、CLI 导入、令牌旋转和用量读取来自 [OmniRoute §3.2](../omniroute-manual-extraction-baseline.md#32-codex-完整协议)。[适配器](../../../../packages/core/src/providers/openai/adapter.ts)组合这些能力。[重置额度兑换](../../../../packages/core/src/providers/openai/reset-card-redemption.ts)按同一基线的 `codexResetCredits` 单独实现。目录查询附带 `client_version`，过滤隐藏条目，优先采用 `slug`。订阅请求要求 `stream: true`、`store: false` 和非空 `instructions`，拒绝温度、top P 与最大输出参数。
- **Codex 付费额度** 由 [getCodexUsage](../../../../packages/core/src/vendor/omniroute/open-sse/services/usage/codex.ts) 读取 `credits`。独立解析参考 OmniRoute `907ca1c61a` 和 OpenAI Codex `157d33b498`，见[来源和字段差异](../omniroute-manual-extraction-baseline.md#open-sseservicesusagecodexts)。只读展示，余额与重置次数互相独立。
- **OpenAI API** 使用项目 Key 和 `https://api.openai.com/v1`。[模型策略](../../../../packages/core/src/providers/openai/model-policy.ts)分别声明 API 与 Codex 的路由和约束。官方预置明确排除聊天操作时禁用聊天，目录仅返回 ID 且无预置依据时需手工确认用途。
- **验证范围**：Codex 三种认证方式和用量已实测。付费额度、兑换、API Key 连接与推理按离线覆盖计。

### 智谱与 Z.ai

[智谱 / Z.ai](../../../../packages/core/src/providers/zai/descriptor.ts) · `account`、`usage`、`model-catalog`、`inference`

- **认证与用量**由[适配器](../../../../packages/core/src/providers/zai/adapter.ts)统一处理。[ZCode 凭据导入](../../../../packages/core/src/providers/zai/zcode-credentials.ts)按 ZCode v2 个人 Coding Plan 凭据格式只读解析，参考 [ZCode 源码](https://github.com/zai-org/ZCode/tree/29628c9acdb81b703bbd4080c207a0e7ce5e276e)。[OmniRoute §3.3](../omniroute-manual-extraction-baseline.md#33-glm-coding-plan)提供区域、额度和重置卡列表协议。[逐卡使用](../../../../packages/core/src/providers/zai/reset-card-redemption.ts)由项目实现，透传可选 `grantType`。
- **目录与推理**按接入点分别认证。BigModel 与 Z.ai 的账号不互通，分别使用 `open.bigmodel.cn` 与 `api.z.ai`。[两组固定路由](../../../../packages/core/src/providers/zai/model-policy.ts)的 Chat 输出上限均使用 `max_tokens`。
- **验证范围**：GLM 接入与重置卡使用有真实账号覆盖。带与不带 `grantType` 的请求有离线用例，未逐地区确认全部兑换组合。

### xAI

[xAI](../../../../packages/core/src/providers/xai/descriptor.ts) · `account`、`usage`、`model-catalog`、`inference`

- **Grok Build** 的设备码、OAuth、CLI 文件导入、刷新和额度解码来自 [OmniRoute §3.4](../omniroute-manual-extraction-baseline.md#34-grok-build)。[客户端配置](../../../../packages/core/src/vendor/omniroute/open-sse/config/grokBuild.ts)单独记录了客户端版本由 `0.2.106` 更新到 `1.0.41` 的差异。
- [适配器](../../../../packages/core/src/providers/xai/adapter.ts)处理凭据与用量。Grok 重置列表保留账号绑定的选择标识与有效期，预付余额按美元分返回。[逐次兑换](../../../../packages/core/src/providers/xai/reset-card-redemption.ts)按 [OmniRoute ea96ddeb6da8](../omniroute-manual-extraction-baseline.md#34-grok-build) 独立实现，先复查后提交，兑换仅有离线覆盖。[模型策略](../../../../packages/core/src/providers/xai/model-policy.ts)使用 `cli-chat-proxy.grok.com/v1` 的模型列表和 Responses，处理会话头、`_meta` 和推理强度，强制流式输出并在启用思考时补充 `include`。
- **验证范围**：三种登录方式与用量已实测。请求字段转换有离线覆盖。

### Google

[Google](../../../../packages/core/src/providers/google/descriptor.ts) · `account`、`usage`、`model-catalog`、`inference`

- **Antigravity** 的 OAuth、刷新、项目识别与配额读取依据 [OmniRoute §3.5](../omniroute-manual-extraction-baseline.md#35-antigravity)。[请求头补丁](../../../../packages/core/src/vendor/omniroute/open-sse/services/antigravityHeaders.ts)另对齐 `release/v3.8.55` 的 `3e23a8afe0`。[适配器](../../../../packages/core/src/providers/google/adapter.ts)处理项目和额度组，配额涉及的模型名称仅用于展示用量。
- **Google One AI 积分** 由 [getAntigravityUsage](../../../../packages/core/src/vendor/omniroute/open-sse/services/usage/antigravity.ts) 复用订阅查询，只读提取余额。独立实现参考 CLIProxyAPI `fb3ba1e15d` 和 Gemini CLI `153967b395`，见[来源和字段差异](../omniroute-manual-extraction-baseline.md#open-sseservicesusageantigravityts-的积分读取)。积分明细按离线覆盖计。
- **Gemini API** 由[模型策略](../../../../packages/core/src/providers/google/model-policy.ts)绑定 `generativelanguage.googleapis.com/v1beta`，[原生目录](../../../../packages/core/src/protocols/gemini/catalog.ts)按 `pageToken` 续页。默认路由为 GenerateContent 与 TTS，另可配置 Interactions TTS。具备推理能力的聊天模型缺少输出模式时默认展示摘要。
- **验证范围**：Antigravity 登录和用量已实测。Gemini API 的路由、目录与参数由[离线用例](../../../../packages/core/test/gemini-provider.test.ts)覆盖。

### Anthropic

[Anthropic](../../../../packages/core/src/providers/anthropic/descriptor.ts) · `account`、`usage`

- **Claude Code** 依据 [OmniRoute §3.6](../omniroute-manual-extraction-baseline.md#36-claude-code-与-opencode-go)导入官方 CLI OAuth 凭据，处理令牌旋转和额度读取。[适配器](../../../../packages/core/src/providers/anthropic/adapter.ts)与[接入声明](../../../../packages/core/src/providers/anthropic/descriptor.ts)仅提供账号与订阅用量。其他供应商复用 Messages 协议时使用各自连接。
- **验证范围**：CLI 凭据导入和用量已实测。

### OpenCode

[OpenCode](../../../../packages/core/src/providers/opencode/descriptor.ts) · `account`、`usage`、`model-catalog`、`inference`

- **OpenCode Go** 的 API Key 用量读取来自 [OmniRoute §3.6](../omniroute-manual-extraction-baseline.md#36-claude-code-与-opencode-go)。[适配器](../../../../packages/core/src/providers/opencode/adapter.ts)读取 `/zen/go/v1/usage` 的 5 小时、周和月窗口。[模型策略](../../../../packages/core/src/providers/opencode/model-policy.ts)固定 `https://opencode.ai/zen/go/v1`，使用 OpenAI 兼容目录与 Chat。
- **验证范围**：API Key 用量已实测。目录与 Chat 的请求行为按离线覆盖计。

### GitHub

[GitHub](../../../../packages/core/src/providers/github/descriptor.ts) · `account`、`usage`

- **GitHub Copilot** 的[适配器](../../../../packages/core/src/providers/github/adapter.ts)实现 GitHub 设备码授权和用户识别。[OmniRoute §3.8](../omniroute-manual-extraction-baseline.md#38-github-copilot)提供客户端请求头所需的配套模块及 [Copilot 用量解析](../../../../packages/core/src/vendor/omniroute/open-sse/services/usage/github.ts)，读取 `copilot_internal/user` 的档位与配额。此入口无推理路由。
- **验证范围**：免费账号配额形态有真实样本，其他档位与异常分支按[离线用例](../../../../packages/core/test/github-copilot-adapter.test.ts)覆盖范围判断。

### 月之暗面

[月之暗面 / Moonshot AI](../../../../packages/core/src/providers/moonshot/descriptor.ts) · `account`、`usage`、`model-catalog`、`inference`

- **Kimi Code 国内版与国际版**共用[适配器](../../../../packages/core/src/providers/moonshot/adapter.ts)，按[地域绑定](../../../../packages/core/src/providers/moonshot/regions.ts)选择主机。设备码、刷新和 `/usages` 来自 [OmniRoute §3.9](../omniroute-manual-extraction-baseline.md#39-kimi-code-与-moonshot-开放平台)。计数窗口与比例池合并另参考 [CodexBar PR #4311](https://github.com/steipete/CodexBar/pull/4311)（`a26ca57b`）。默认以本应用身份请求，用户可显式开启 CLI 兼容模式。
- **Moonshot 开放平台**使用[项目模型策略](../../../../packages/core/src/providers/moonshot/model-policy.ts)。默认地址为 `api.moonshot.cn`，Messages 采用 Bearer 认证。K3 思考强度和固定采样参数见 [Kimi 绑定](./moonshot-kimi/design.md#kimi-绑定)。
- **验证范围**：Kimi Code 与 Moonshot 开放平台已接入，真实账号验收进行中。国内版默认身份的设备码登录和免费账号用量已实测。国际版授权主机来自第三方观测，仍需真实账号确认。两地 API Key 用量、完整付费窗口、刷新与开放平台推理的覆盖范围见[实施方案](./moonshot-kimi/implementation-plan.md)。

### 兼容 API Key

[兼容 API Key](../../../../packages/core/src/providers/compatible-api-key/descriptor.ts) · `multiple-accounts`、`model-catalog`、`inference`

- [内置兼容入口](../../../../packages/core/src/providers/compatible-api-key/descriptor.ts)仅在存在旧账号时可见，保留 `compatible-api-key` 标识。[注册表](../../../../packages/core/src/providers/contributions.ts)为其复用[通用策略](../../../../packages/core/src/providers/custom-templates/generic.ts)。地址来自用户配置，认证、模型列表与出站编码按协议族处理。新增自定义供应商见[自定义模板](#自定义模板)。
- **验证范围**：以[连接测试](../../../../packages/core/test/model-connections.test.ts)及协议用例为依据。具体部署开放的模型和协议由站点决定。

### DeepSeek

[DeepSeek](../../../../packages/core/src/providers/deepseek/index.ts) · `multiple-accounts`、`model-catalog`、`inference`

- [内置声明与模型策略](../../../../packages/core/src/providers/deepseek/index.ts)按 `api.deepseek.com` 的 OpenAI 与 Anthropic 兼容接口实现。目录只查 OpenAI 族。思考开关、强度和输出上限按[三协议参数映射](./core-design.md#462-三条协议的参数映射真值表)处理。自定义站点使用同一域名时仍按所选模板执行。
- `deepseek-v4-pro` 在 Responses 中通过 `tools` 声明一次 `web_search`。工具活动与上游统计见[单轮服务端工具协议依据](#单轮服务端工具协议依据)。
- **验证范围**：路由和请求转换按[模型策略测试](../../../../packages/core/test/model-policy.test.ts)等离线用例覆盖。DeepSeek Harness 是[架构研究对象](../../exploration/deepseek-harness.md)，供应商代码由本项目维护。

### OpenRouter

[OpenRouter](../../../../packages/core/src/providers/openrouter/index.ts) · `multiple-accounts`、`model-catalog`、`inference`

- [站点协议依据](https://openrouter.ai/openapi.json)与[模型策略](../../../../packages/core/src/providers/openrouter/index.ts)对应 `vendor-full` 模式。[Key 目录](../../../../packages/core/src/protocols/openrouter/key-catalog.ts)请求 `/api/v1/models/user` 确定可见范围，[匿名目录](../../../../packages/core/src/protocols/openrouter/catalog.ts)请求 `/api/v1/models` 补充端点、报价与能力。两者均带 `output_modalities=all`。
- **验证范围**：[离线目录测试](../../../../packages/core/test/openrouter-model-discovery.test.ts)覆盖账号范围与公开目录的合并。真实 Key 权限和计费以具体账号为准。

### 百炼与千问

[阿里巴巴](../../../../packages/core/src/providers/alibaba/descriptor.ts) · `account`、`usage`、`multiple-accounts`、`model-catalog`、`inference`

三个 API Key 接入点均已支持模型目录与推理。按量 API 和 Token Plan 各自提供百炼与千问两个地址预设，默认千问。按量 API 还可选择地域。个人版与团队版共用 Token Plan 推理入口，旧版 Coding Plan 固定使用百炼。

[千问模型策略](../../../../packages/core/src/providers/alibaba/model-policy.ts)按[按量 API 预置](../../../../apps/graph-agent/resources/presets/provider/alibaba/aliyun-api-key.json)分别适配 Chat 的 `enable_search` 和 `enable_code_interpreter`、Responses 的 `tools`、Messages 的系统标识块与搜索、抓取声明。Chat 代码解释器要求支持的型号、思考模式和流式输出。

[Token Plan 预置](../../../../apps/graph-agent/resources/presets/provider/alibaba/aliyun-token-plan.json)独立按型号选择 Responses 工具。由宿主在 `tools` 中声明，模型决定何时调用，可连续调用多次。声明覆盖[联网搜索](https://platform.qianwenai.com/docs/developer-guides/tool-calling/web-search)、[网页读取](https://platform.qianwenai.com/docs/developer-guides/tool-calling/web-scraping)、[图片搜索](https://platform.qianwenai.com/docs/developer-guides/tool-calling/image-search)与[代码解释器](https://platform.qianwenai.com/docs/developer-guides/tool-calling/code-interpreter)。网页读取需同时声明搜索，关闭思考时省略网页读取和代码解释器。`qwen3.7-max`、DeepSeek 和 GLM 绑定省略两种图片搜索声明。未声明的上游工具仍可返回。

订阅用量通过独立的千问设备码入口查询，当前支持个人版。团队版用量的权限、席位与共享额度见[实施方案第 8 步](./alibaba-qwen/implementation-plan.md#8-token-plan-团队版订阅用量待实施)。推理地址与协议见[地域配置](../../../../packages/core/src/providers/alibaba/regions.json)和[模型策略](../../../../packages/core/src/providers/alibaba/model-policy.ts)。上游协议依据见[阿里系平台探索报告](../../exploration/alibaba-qwen-platforms.md)。

| 接入点 | 来源与实现 | 验证范围 |
| --- | --- | --- |
| 按量 API | [百炼地域](https://help.aliyun.com/zh/model-studio/regions)与[千问地域](https://platform.qianwenai.com/docs/developer-guides/getting-started/regions)决定默认主机与专属主机要求。项目按 [OpenAI 目录](../../../../packages/core/src/protocols/openai/catalog.ts)查询当前连接 | 两组地址、六地域的选择与校验有离线覆盖。未逐地域确认真实推理 |
| Token Plan API Key | 百炼和千问的 `GET /compatible-mode/v1/models` 决定 Key 可见范围。[千问站点目录](../../../../packages/core/src/protocols/qianwen/catalog.ts)匿名查询 `listTokenPlanModels`，合并个人版与团队版，采用 [vendor-filtered](./alibaba-qwen/design.md#51-token-plan-站点目录与-key-范围) 模式 | 两端的模型列表与千问匿名目录均有实测。跨 Key 隔离、授权收缩、分页和缓存回退由离线测试覆盖 |
| Coding Plan API Key | [旧版套餐文档](https://help.aliyun.com/zh/model-studio/coding-plan)与[随包清单](../../../../packages/core/src/providers/alibaba/static-catalog.ts)限定模型与协议。固定百炼主机，刷新时读取本地清单 | 清单与协议限制有离线覆盖 |
| Token Plan 订阅 | [设备码登录](../../../../packages/core/src/providers/alibaba/qianwen-device-flow.ts)、[管理网关](../../../../packages/core/src/providers/alibaba/qianwen-management-api.ts)、[个人版用量解析](../../../../packages/core/src/providers/alibaba/token-plan-status.ts)和[适配器](../../../../packages/core/src/providers/alibaba/adapter.ts)由项目原生实现 | 默认身份登录、月额度、重置时间和空加油包列表已实测。多包汇总及周窗口有离线覆盖。团队版用量待实现 |

千问站点目录和订阅协议均依据 [`@qianwenai/qianwen-cli@1.15.0` 产物](../../exploration/alibaba-qwen-platforms.md#54-千问官方-cli-1150-产物核对2026-12-22)中的 `dist/bin/qianwen.js`。归档摘要与百炼 CLI 的对照提交见[参考源码映射](../../../graph-agent/reference-code-map.md#1-核对版本)。该 npm 包仅用于核对协议字段和交互流程，代码由本项目独立实现，运行时无需安装 CLI。个人版档位键、额度倍率与来源见[订阅快照设计](./alibaba-qwen/design.md#62-订阅快照与公共用量映射)。

## 自定义模板

| `templateKind` | 接入与依据 | 本地实现与验证范围 |
| --- | --- | --- |
| `generic` | 用户提供服务地址、API Key 和协议。按[目录协议](./protocol-design.md#51-目录协议)读取已配置协议族的模型列表，无目录能力时手工登记 | [通用策略](../../../../packages/core/src/providers/custom-templates/generic.ts)处理输出上限等路由差异。离线验证配置与协议转换 |
| `new-api` | 参考 [QuantumNous/new-api 固定提交](https://github.com/QuantumNous/new-api/tree/669d774976369e986f03b6e24fff1042f6f94832)。匿名 `/api/pricing` 提供全站信息，账号使用 `vendor-filtered`。支持手填 Key 或通过个人访问令牌选择已签发的 Key | [目录协议](../../../../packages/core/src/protocols/new-api/catalog.ts)、[模型策略](../../../../packages/core/src/providers/new-api/model-policy.ts)、[账号服务](../../../../apps/graph-agent/src/server/new-api/service.ts)。[站点目录与账号用例](../../../../apps/graph-agent/test/new-api/)覆盖模拟站点，实际权限取决于[部署配置](./new-api-template.md) |

## 维护规则

1. 新增或修改接入点时，比对 `builtInProviderSpecs`、供应商声明、认证流程与模型策略。同步更新本清单中的标识、展示名、两级图标键、能力、来源和验证范围。自定义模板按 `templateKind` 单列。
2. 按能力登记核对版本、代码位置、协议细节与复用方式。搬运代码时注明许可证、源文件、目标文件与差异。仅参考架构的项目单列，协议依据另行核对。
3. 首次接入的档位、额度和匹配规则保存在供应商声明及专项设计中。供应商接入发布后出现的上游档位漂移或变动，才写入[档位变动日志](../../../logs/tier-drift-log/README.md)。
