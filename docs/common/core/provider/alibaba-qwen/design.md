# 阿里云百炼与千问AI平台接入设计

分两批实施：第一批交付三个接入点的 API Key 推理与模型目录；第一批完成后，第二批原生实现千问官方 CLI 同款 Device Flow，先只接入新版 Token Plan 的订阅信息查询。地址预设默认千问。百炼与千问AI平台是同一服务的两个客户入口，订阅与推理 Key 跨入口共用，依据用户实测与[接入探索报告](../../../exploration/alibaba-qwen-platforms.md)。

## 1. 用户选择和产品边界

所测账号上同一份订阅在百炼与千问两个入口均可见，API Key 互用；ZCode 内置模板“阿里云百炼 Token Plan 团队版（中国）”使用千问平台 Key 同样可调用。模板名称与入口域名不决定计费归属，服务端按 Key 识别套餐（[官方 FAQ](https://help.aliyun.com/zh/model-studio/token-plan-faq)）。

GraphAgent 在 `providerId = alibaba` 下展示三个接入点。搜索“百炼”或“千问”都能找到同一组产品。用户选择产品后再选服务地址，无需在两边各建一个账号。百炼和千问仅作为地址预设，不派生账号类型或独立接入点。实际能力按接入点、地域和所选地址解析。

- 合并的是内置目录。不同 Key、团队席位或业务空间仍可分别建连接。不得按邮箱、密钥前缀或同名模型合并已有记录。
- 第二批用量按订阅实例与席位识别同一份权益：多次登录与跨入口连接共享同一用量快照，不按主机、Key 或账号数量累加。[Grok 与 Cursor 订阅捆绑](../../tier-drift-log/2026-10-15-grok.md)的重复计量教训同样适用。
- 第一批 PolyQuota 沿用 `apps/polyquota/src/server/polyquota-application-service.ts` 按 `usage` 和 `supportsSubscriptionUsage` 的目录过滤：不展示这三项、不轮询、不生成空额度卡或通知。第二批开启订阅用量后按第 6 节展示额度卡。共享模式遵守同一过滤与授权规则。

## 2. 三个接入点

百炼和千问最终都由阿里云控制台管理，三个 `offeringId` 统一使用 `aliyun-` 前缀。切换地址预设不改变接入点标识。

三协议指 Chat Completions、Responses、Messages。所有主机使用 HTTPS。

| 展示名 | offeringId | 服务地址 | 协议 |
| --- | --- | --- | --- |
| 百炼 / 千问 API（按量） | `aliyun-api-key` | 百炼或千问，各六地域，见第 3 节 | 三协议 |
| 百炼 Coding Plan · 中国 | `aliyun-coding-plan` | 固定 `coding.dashscope.aliyuncs.com` | Chat、Messages |
| 百炼 / 千问 Token Plan | `aliyun-token-plan` | 北京，两种官方地址可选 | 三协议 |

### 2.1 Token Plan 地址选择

百炼[团队版](https://help.aliyun.com/zh/model-studio/token-plan-team-overview)对应千问的[Token Plan 团队版](https://platform.qianwenai.com/docs/token-plan/overview)。百炼[团队成员管理](https://bailian.console.aliyun.com/cn-beijing/subscription/uac-admin/organization/members/list)分配席位后为每位成员生成独立 Key，普通成员向管理员领取，成员间不共享密钥。[Coding Plan](https://help.aliyun.com/zh/model-studio/coding-plan)单独销售，团队版不走它的主机。

[官方 FAQ](https://help.aliyun.com/zh/model-studio/token-plan-faq)说明服务端按 Key 识别套餐。个人版和团队版统一使用 `aliyun-token-plan`，创建连接不要求选择版本。两个版本共用以下两个地址选项，分别显示百炼和千问图标。新建默认千问，保存前可选百炼。Token Plan 千问地址选项配置提示“该地址支持订阅查询”（订阅查询通道见第 6 节），按第 3.1 节通用提示规则渲染。

| 服务地址 | 固定主机 |
| --- | --- |
| 百炼 | `token-plan.cn-beijing.maas.aliyuncs.com` |
| 千问AI平台 | `token-plan.maas.qianwenaiapi.com` |

例如，用户已用千问地址保存团队版连接，想改用百炼时，在原连接选择百炼并保存即可。账号、密钥和套餐归属保持不变。两族协议同时换主机，旧路由绑定按现有规则失效。只改草稿或取消不会发请求。同时持有个人与团队 Key 时分别保存连接，各自计费。

服务端只接受同一选项下的标准地址和路径，拒绝自填主机、混搭协议族或改为按量地址。用户明确选择后才向目标主机发请求。失败时保留所选地址并报告错误，不自动尝试另一端，也不自动创建第二条连接。

### 2.2 套餐使用范围

[百炼地址表](https://help.aliyun.com/zh/model-studio/base-url)和[第三方工具指南](https://help.aliyun.com/zh/model-studio/more-tools)将套餐 Key 限定在 AI 编程工具与 OpenClaw 类型 Agent 中交互式使用，违规可能暂停订阅或封禁密钥。GraphAgent 的编译调用与原生代理服务于交互式编码工具，仅在该场景内使用套餐 Key；通用后端转发、自动化脚本和 API 测试使用按量 Key。切换地址预设不改变使用范围。第 4 节协议矩阵只描述地址与报文能力。

## 3. 按量地域选择

依据[平台账号与地域规则](../design.md#平台账号与地域)，按量 API 在同一个接入点下先选百炼或千问，再选地域。对照[百炼地域和服务部署范围](https://help.aliyun.com/zh/model-studio/regions)与[千问AI平台地域说明](https://platform.qianwenai.com/docs/developer-guides/getting-started/regions)，两平台的地域清单一致。模型目录与权限按平台、地域和业务空间解析。

| 地域 | 地域 ID | 百炼 DashScope 兼容主机 | 千问按量主机 |
| --- | --- | --- | --- |
| 华北 2（北京，默认） | `cn-beijing` | `dashscope.aliyuncs.com` | `cn-beijing.maas.qianwenaiapi.com` |
| 新加坡 | `ap-southeast-1` | `dashscope-intl.aliyuncs.com` | `ap-southeast-1.maas.qianwenaiapi.com` |
| 美国（弗吉尼亚） | `us-east-1` | `dashscope-us.aliyuncs.com` | `us-east-1.maas.qianwenaiapi.com` |
| 德国（法兰克福） | `eu-central-1` | 无，必填专属主机 | `eu-central-1.maas.qianwenaiapi.com` |
| 中国香港 | `cn-hongkong` | `cn-hongkong.dashscope.aliyuncs.com` | `cn-hongkong.maas.qianwenaiapi.com` |
| 日本（东京） | `ap-northeast-1` | 无，必填专属主机 | `ap-northeast-1.maas.qianwenaiapi.com` |

- **百炼**六地均推荐从控制台复制业务空间的 API Host，格式为 `{WorkspaceId}.{region}.maas.aliyuncs.com`。有兼容主机的四地可直接使用表中默认值。法兰克福、东京必填专属主机，不预填虚构地址。首期不预置试用域名。
- **千问**使用 `{region}.maas.qianwenaiapi.com`，无需填写业务空间主机。新加坡使用千问域名；QwenCloud 为国际站独立域名，留待另议。
- **两平台**的地域决定接入和数据存储位置；推理执行位置由服务部署范围决定。Token Plan 与 Coding Plan 均限定官方地址，不显示地域选择。

### 3.1 配置和保存

现有 `packages/contract/src/common/dto/connection.ts` 的 `OfferingRouteConfig` 只提供一组默认值。拟由 Core 按服务地址和地域生成[公开路由预设](../../../contract/common-api.md)，共用 `ConnectionDialog.vue` 按声明渲染：不感知 api-key 与 Token Plan 等接入点类型差异，只要有地域配置和预置地址清单就展示选择；选项列表由后端按所选接入点动态投影，前端不硬编码，支持静态禁用选项（展示但不可选）。选项可挂通用提示：配置后选项加带圈 i 形图标，鼠标悬浮展示描述，选中后也在输入框下方展示。没有预设的接入点保持现状。

1. 新建默认千问北京。先选服务地址和地域，再填写当地密钥。需要并用多地时，在同一个接入点下分别新建连接，无需关联平台登录账号。
2. 按量切换服务地址或地域只改草稿，先确认覆盖手填地址，再清除原地域的专属主机与草稿密钥。已有按量连接跨入口或跨地域保存须重新提供目标地域密钥，取消编辑保留原连接。禁止沿用旧密钥做自动测试、发现模型或回退探测。
3. 使用默认主机或填写专属 API Host。专属主机只接受单个业务空间标签加当前地域的完整后缀，不接受路径、端口、用户信息或占位符。主机未填完整时禁止保存和联网。例如百炼东京选择后必须填入该空间的主机，不能继续显示北京地址。
4. 按第 4 节的协议根路径同时生成两族 HTTPS 地址，保留启停状态和请求规则。重新启用协议时沿用新地域。保存时后端按实际主机解析地域，拒绝已知跨平台、跨地域或跨业务空间混用，并根据原记录检查跨入口或跨地域换钥要求。
5. 重新打开时按已保存路由匹配预设和专属主机，无法匹配的旧地址保留显示并标记待重新配置，不覆盖为北京。地址或 Key 变更按现有规则使旧目录和模型选择失效，其他连接不受影响。

### 3.2 地域和能力配置

[packages/core/src/providers/alibaba/regions.json](../../../../../packages/core/src/providers/alibaba/regions.json) 是三个接入点的唯一地域数据源。Core 在注册前导入并校验 JSON，利用现有 esbuild 构建随包分发。变更数据后重建发布，不支持运行时从远端替换配置。上表仅供对照，界面和后端不得再维护地域枚举或按地域 ID 分支。

| 配置 | 约定 |
| --- | --- |
| `schemaVersion`、`addresses`、`regions` | 版本、地址预设名称和地域字典。地域 ID 唯一，数组顺序决定显示顺序；地域条目可挂可选 `hint` / `disabled`。 |
| `profiles` | 每组能力声明允许的 `protocols` 和模型目录来源 `discovery`。样例给出候选协议，发布前逐地域核对协议与发现方式。 |
| `offerings` | 每个接入点指定默认地域、默认地址和可选 `routes`；按量与 Token Plan 默认千问，Coding Plan 仅百炼。每行绑定地域、地址、能力组、默认主机或业务空间后缀，可挂可选 `hint` / `disabled`，作用于该接入点下的地址选项；同一地址多行声明不一致时校验报错。未列出的组合不可用。 |

例如某一地域暂不支持 Responses 时，新增一组仅含 Chat 和 Messages 的能力，在受影响的路由引用它，其他地域保持原组。新增地域只需补地域字典和支持它的路由。能力组名称不参与业务判断。新增协议实现或全新的发现方式仍需开发相应处理逻辑。

1. 校验版本、引用、唯一组合、默认项、协议与发现方式兼容性、`hint` / `disabled` 类型与同一地址声明一致性。只允许官方域名范围内的主机或业务空间后缀，拒绝路径、端口和凭据。配置错误须在构建检查中报出字段位置，运行时拒绝注册有误的配置，不回退其他地址。
2. 按所选地址过滤地域，再按匹配行投影可用协议与主机要求。仅一个选项时显示固定值。静态禁用的选项展示但不可选。切换后移除不再支持的协议并提示，未选择有效协议时不能提交。缺少对应地域时要求重新选择，不静默切至默认地域。
3. 后端从实际路由反查唯一配置行，保存、发现、计划编译与出站均检查该行能力。可用协议取产品支持范围、配置能力、用户启用项和模型能力的交集。模型目录来源由该行决定，不能由客户端放宽。手填主机也须匹配该行。
4. 配置更新移除或禁用地域、主机或能力时，保留存量记录，失效受影响的目录与绑定，提示重新配置，禁止向其他地址发送原 Key。名称或排序变化不影响绑定。

## 4. 认证与出站

复用 `packages/core/src/providers/deepseek/index.ts` 的纯密钥声明和 `moonshot/model-policy.ts` 的鉴权头转换。供应商声明 `multiple-accounts`、`model-catalog`、`inference`。第一批每项仅开放 `api-key` / `secret-form`，设置 `plans: []`、`supportsSubscriptionUsage: false`，秘密字段只用 `apiKey`。第二批 Token Plan 增加 `device-code` 认证承载订阅查询，复用 Kimi 已落地的设备码协调器与对话框（[月之暗面绑定](../moonshot-kimi/design.md)）：订阅账号与推理账号各自独立，管理令牌进私有凭据库。沿用现有私有凭据库和共享授权机制。保存不发起网络请求，密钥有效性在首次调用时按 401/403 判定。

| 协议 | Core 根路径 | 端点相对路径 |
| --- | --- | --- |
| `openai-chat` | `/compatible-mode/v1`，Coding Plan 用 `/v1` | `chat/completions` |
| `openai-responses` | `/compatible-mode/v1`，Coding Plan 禁用 | `responses` |
| `anthropic-messages` | `/apps/anthropic/v1` | `messages` |

按 `offeringId` 解析策略，先校验协议和模型，再拼接路径，最后注入一次 Bearer 鉴权。Chat 与 Responses 共用根地址，可编辑项启用 `groupByFamily`。Messages 保留 `anthropic-version: 2023-06-01`，移除 `x-api-key`。例如东京 Messages 最终请求 `https://ap-northeast-1.maas.qianwenaiapi.com/apps/anthropic/v1/messages`。Coding Plan 的 Responses 在目录、计划编译和原生代理均须拦截，不能改走按量地址。

401 提示核对平台、产品、地域和密钥，403 提示核对权限，429 沿用限流处理。错误不回显鉴权头，禁止静默切换平台、套餐或计费方式。日志、公开 DTO、事件和 IPC 回复均不得包含密钥。

## 5. 模型目录与参数

- **按量 API**在配置为 `openai-models` 时沿用 DeepSeek 的 `publisher` 发现，跳过 Anthropic 目录，只请求当前 OpenAI 根地址下的 `GET /models`。未启用 OpenAI 族时允许手工登记。空列表或请求失败时保留同连接有效缓存和手工配置，显示失败原因；密钥无效仅由 401 判定。
- **套餐目录**配置为 `static` 时随包维护官方型号清单，记录来源、核对日期和协议限制。当前 `providers/model-policy.ts` 的 `CatalogDiscoverySpec` 没有静态来源。拟增加 Core 内部静态候选来源，在 `model-discovery.ts` 发起网络请求前直接读取，复用候选规范化、协议过滤、缓存与用户覆盖逻辑。刷新重读清单，不请求控制台。服务端按 Key 校验授权，未授权调用按 403 处理。
- **Token Plan 权限与目录**：实测确认千问与百炼两端的 Token Plan OpenAI 兼容端点均支持 `GET /compatible-mode/v1/models`（HTTP 200，按 Key 返回当前授权的完整模型列表），Anthropic 端点 `GET /apps/anthropic/v1/models` 返回 404。因此 Token Plan 采用 `openai-models` 原生发现并跳过 Anthropic 目录，同时结合官网导出的 [packages/core/src/providers/alibaba/models.json](../../../../../packages/core/src/providers/alibaba/models.json) 补充展示名、版本标注、视觉/思考能力及非聊天模型（生图/生视频/语音）的 `operations` 分类；客户端不做硬编码白名单拦截，实际调用权限以服务端响应为准。
- **模型预置与思考参数**沿用 `apps/graph-agent/resources/model-presets/families/alibaba.json` 补充型号事实：预置只补充事实，套餐范围以静态清单为准，用户显式配置优先。思考能力按型号以 `reasoningMode` 声明：`"effort"` 型号提供推理强度（`effortLevels` / `defaultEffort`，对应 `reasoning_effort`）；`"native-state"` 型号只有思考开关（`enable_thinking`），没有推理强度——部分型号属此类，UI 对其不显示强度选项，编译与原生代理出站不携带 `reasoning_effort`。`thinking_budget` 与 `tool_choice` 按型号和协议核对，已确认受限的 auto 型号禁用预算和 `tool_choice`，未声明的参数不注入。编译请求与原生代理分别验证。

## 6. 订阅信息查询（第二批）

第一批交付后启动，先只实现新版 Token Plan（个人版 / 团队版，Credits 计量）的订阅查询；Coding Plan 与百炼侧用量通道暂缓（第 7 节）。查询结果对照官网“我的订阅”页：套餐与版本、席位规格、订阅状态与到期时间、剩余 / 总额度与刷新时间、团队组织与席位、共享用量包。

### 6.1 通道与登录

通道原生实现千问官方 CLI（`@qianwenai/qianwen-cli`）同款逻辑：Device Flow 管理登录加管理接口订阅状态查询，不需要安装任何 CLI，也不调用百炼 CLI 子进程。Token Plan 在 api-key 之外增加 `device-code` 认证（Kimi 先例），订阅查询账号承载 usage facet，推理 api-key 账号不变。

- Device Flow 端点与官方 CLI 同源：`GET https://t.qianwenai.com/cli/device/code?client_id=<device-id>` 返回 `Data.{Token, VerificationUrl, ExpiresIn, Interval}`；`GET https://t.qianwenai.com/cli/device/token?client_id=<device-id>&token=<Token>` 返回 `Data.Status ∈ authorization_pending | slow_down | access_denied | expired_token | 成功`。client_id 为本地随机设备标识，无需登记应用；稳定标识存产品设置库（`provider.alibaba.deviceId`），授权与刷新复用同一标识。轮询间隔与 slow_down 沿用协调器现有规则。
- 管理令牌进现有私有凭据库（`accessToken` / `refreshToken`），刷新提前量走 `provider-expiry-window`；令牌有效期与刷新方式以 qianwen-cli 构建产物核对并固定夹具，作为第二批前置步骤。共享模式将设备标识与令牌字段列入按 `offeringId` 索引的 `subscriptionClaims`，共享后刷新可用。
- 订阅状态经管理 API `https://cli.qianwenai.com/data/v2/api.json` 查询（官方 CLI 同款接口），返回个人 / 团队两种形态（第 6.2 节）。接口为私有接口，解析器固定夹具、未知形态显式报错并记入[供应商档位变动日志](../../tier-drift-log/README.md)。
- 客户端身份默认如实：Device Flow 不冒用官方客户端；管理接口若要求 CLI 指纹，按 Kimi 先例作为 `device-code` 上的声明式选项，仅用户显式开启时携带。
- 订阅归属阿里云账号，千问 Device Flow 会话可查同一账号在百炼入口购买的订阅（第二批验收以真实账号核对）；用量查询与推理地址无关。未登录 / 未授权时订阅账号显示发起 Device Flow 的引导，不判为推理密钥无效；查询失败保留上次快照并显示原因。

```mermaid
flowchart LR
  subgraph local["后端本机"]
    K["私有凭据库<br/>推理 API Key 账号"] -->|Bearer| D["百炼 / 千问数据面<br/>compatible-mode · apps/anthropic"]
    F["Device Flow 协调器<br/>t.qianwenai.com"] -->|管理令牌| T["私有凭据库<br/>device-code 订阅账号"]
    T -->|管理令牌| M["千问管理 API<br/>cli.qianwenai.com"]
  end
  M -->|PublicUsage groups + extras| P["PolyQuota 额度卡"]
```

### 6.2 订阅快照与公共用量映射

快照归一化为 `PublicUsage`（[用量 DTO](../../../contract/common-api.md#6-用量事实与重置额度)）：额度窗口进 `groups`，套餐进 `planKey` / `planLabel`，订阅归属与席位计数进 `extras`。数据源为管理 API 订阅状态返回，与官方 CLI 同款：个人形态 `individual.tiers[]{tier, windowType, usedPct, remainingPct, resetAt}` · `monthlyCredits` · `harnessAllowances[]`；团队形态 `team.weeklyCredits` · `fiveHourCredits` · `seatSummary` · `seatSummaries[]{seatType, seatCount, assignedCount, totalCredits, remainingCredits, remainingPct, resetAt}`。官网展示而返回未覆盖的字段（订阅状态、到期、组织信息、共享用量包）在前置步骤对照 qianwen-cli 构建产物核实补全，未固定的字段不编造 0 或默认值。

| 官网信息 | 快照内容 | 公共用量落点 |
| --- | --- | --- |
| 套餐名称与版本（Token Plan 个人 / 团队版）、档位 / 席位规格（标准席位等） | 套餐与席位规格 | 目录解析 `planKey` / `planLabel`，未识别档位保留 `planKey: null` 并可见提示 |
| 订阅状态（生效中）、订阅到期时间 | 状态与到期；剩余天数由到期时间推导 | `extras` |
| 剩余 / 总额度（Credits）、剩余百分比、额度刷新时间 | 月度 Credits 窗口 | 配额组 `used/total/remaining/remainingPercentage/resetAt`，上游真实量标 `rawAmounts: true` |
| 团队信息：组织名称、组织 ID、所有者账号 | 订阅归属 | `extras`（版本化扩展） |
| 购买席位数、已分配席位数；单席位规格、到期、剩余 / 总额度 | 席位聚合 | 配额组按席位类型聚合 + `extras` 席位计数 |
| 共享用量包：可用个数、每包额度与到期 | 附加额度池 | `extras`；持多包时优先抵扣最近到期的一包 |
| 个人版百分比窗口与月度 Credits | `individual.tiers[]` 百分比、`monthlyCredits` | 配额组 `remainingPercentage`，绝对值按档位额度推算；量纲（0–1 或百分数）以实测夹具固定 |
| 团队版周 / 5 小时窗口 | `team.weeklyCredits` · `fiveHourCredits` | 附加配额组 |

### 6.3 展示与刷新

- 第二批为 Token Plan 开启 `usage` 与 `supportsSubscriptionUsage`，由 device-code 订阅账号承载，PolyQuota 生成额度卡，展示与官网同等的套餐、状态、到期、额度、刷新时间、团队席位与共享用量包字段；按量与 Coding Plan 沿用第一批过滤。GraphAgent 不展示用量。
- 同一订阅按订阅实例（组织 + 席位规格 + 到期时间）识别，多次 Device Flow 登录与跨入口连接共享一份快照，不按账号或连接数累加。
- 刷新沿用现有用量刷新资格与周期；共享授权丢失或断开后停止用量查询，随凭据清理一并失效。
- 管理 API 返回中的账号标识按公开 DTO 规则投影；管理令牌、设备授权内部标识与会话不进入日志、DTO、事件与 IPC 回复。

## 7. 暂缓范围

Qoder、Qwen 账号、QwenCloud、国际套餐主机、AccessKey 原生签名、百炼 CLI 子进程通道、百炼原生 OAuth 与控制台网关直连、团队版 OpenAPI 用量、Coding Plan 用量及非聊天协议留待另议。订阅查询复用 device-code 现有机制，契约不向推理账号附加用量凭据；若未来需要单账号双凭据或百炼侧通道，再评估探索报告的契约扩展与通道取舍。