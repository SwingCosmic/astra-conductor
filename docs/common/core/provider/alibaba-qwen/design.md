# 阿里云百炼与千问AI平台接入设计

分两批实施：第一批交付三个接入点的 API Key 推理与模型目录；第二批原生实现千问官方 CLI 同款 Device Flow，接入新版 Token Plan 的订阅信息查询，先交付个人版，团队版待实施（第 6 节）。订阅查询由独立的订阅接入点 `aliyun-token-plan-subscription` 承载。地址预设默认千问。百炼与千问AI平台是同一服务的两个客户入口，订阅与推理 Key 跨入口共用，依据用户实测与[接入探索报告](../../../exploration/alibaba-qwen-platforms.md)。

## 1. 用户选择和产品边界

所测账号上同一份订阅在百炼与千问两个入口均可见，API Key 互用；ZCode 内置模板“阿里云百炼 Token Plan 团队版（中国）”使用千问平台 Key 同样可调用。模板名称与入口域名不决定计费归属，服务端按 Key 识别套餐（[官方 FAQ](https://help.aliyun.com/zh/model-studio/token-plan-faq)）。

GraphAgent 在 `providerId = alibaba` 下展示三个 Key 连接接入点；第二批的订阅接入点 `aliyun-token-plan-subscription` 只提供账号与订阅用量，在模型页标注「仅订阅用量」。搜索“百炼”或“千问”都能找到同一组产品。用户选择产品后再选服务地址，无需在两边各建一个账号。百炼和千问仅作为地址预设，不派生账号类型或独立接入点。实际能力按接入点、地域和所选地址解析。

- 合并的是内置目录。不同 Key、团队席位或业务空间仍可分别建连接。不得按邮箱、密钥前缀或同名模型合并已有记录。
- 订阅查询账号按阿里云账号识别：同一账号多次 Device Flow 登录复用同一条账号记录，不按登录次数或连接数累加。团队版按订阅实例与席位的识别留待其实施时确定；[Grok 与 Cursor 订阅捆绑](../../../../logs/tier-drift-log/2026-10-15-grok.md)的重复计量教训同样适用。
- PolyQuota 沿用 `apps/polyquota/src/server/polyquota-application-service.ts` 按 `usage` 和 `supportsSubscriptionUsage` 的目录过滤：三个 Key 连接接入点不展示、不轮询、不生成额度卡或通知；第二批只把订阅接入点列入，按第 6 节展示额度卡。共享模式遵守同一过滤与授权规则。

## 2. 三个接入点

百炼和千问最终都由阿里云控制台管理，三个 `offeringId` 统一使用 `aliyun-` 前缀。切换地址预设不改变接入点标识。

三协议指 Chat Completions、Responses、Messages。所有主机使用 HTTPS。

| 展示名 | offeringId | 服务地址 | 协议 |
| --- | --- | --- | --- |
| 百炼 / 千问 API（按量） | `aliyun-api-key` | 百炼或千问，各六地域，见第 3 节 | 三协议 |
| 百炼 Coding Plan（旧版） | `aliyun-coding-plan` | 固定 `coding.dashscope.aliyuncs.com` | Chat、Messages |
| 百炼 / 千问 Token Plan | `aliyun-token-plan` | 北京，两种官方地址可选 | 三协议 |

三个都是 Key 连接。第二批另注册的订阅接入点 `aliyun-token-plan-subscription` 不是连接，只承载登录与订阅查询，见第 6 节。

### 2.1 Token Plan 地址选择

百炼[团队版](https://help.aliyun.com/zh/model-studio/token-plan-team-overview)对应千问的[Token Plan 团队版](https://platform.qianwenai.com/docs/token-plan/overview)。百炼[团队成员管理](https://bailian.console.aliyun.com/cn-beijing/subscription/uac-admin/organization/members/list)分配席位后为每位成员生成独立 Key，普通成员向管理员领取，成员间不共享密钥。[Coding Plan](https://help.aliyun.com/zh/model-studio/coding-plan)单独销售，团队版不走它的主机。

[官方 FAQ](https://help.aliyun.com/zh/model-studio/token-plan-faq)说明服务端按 Key 识别套餐。个人版和团队版统一使用 `aliyun-token-plan`，创建连接不要求选择版本。两个版本共用以下两个地址选项，分别显示百炼和千问图标。新建默认千问，保存前可选百炼。订阅查询本身经独立的订阅接入点登录千问AI平台账号完成，与推理连接所选的地址无关。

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
- **千问**使用 `{region}.maas.qianwenaiapi.com`，无需填写业务空间主机。按量 API 的千问地址提示「可用的地域更广」，指可直接使用默认主机的地域覆盖六地。新加坡使用千问域名；QwenCloud 为国际站独立域名，留待另议。
- **两平台**的地域决定接入和数据存储位置；推理执行位置由服务部署范围决定。Token Plan 与 Coding Plan 均限定官方地址，不显示地域选择。

### 3.1 配置和保存

Core 按服务地址和地域生成[公开路由预设](../../../contract/common-api.md)，通过 `OfferingRouteConfig` 下发给共用的 `ConnectionDialog.vue`。对话框按配置显示地址与地域选项。禁用选项可见但不可选。带提示的选项显示信息图标，悬浮时显示说明，选中后也在选项下方显示。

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

复用 `packages/core/src/providers/deepseek/index.ts` 的纯密钥声明和 `moonshot/model-policy.ts` 的鉴权头转换。供应商在第一批声明 `multiple-accounts`、`model-catalog`、`inference`，第二批随订阅接入点增加 `account` 与 `usage`。三个 Key 连接接入点仅开放 `api-key` / `secret-form`，设置 `plans: []`、`supportsSubscriptionUsage: false`，秘密字段只用 `apiKey`。订阅查询在独立的订阅接入点上增加 `device-code` 认证（第 6 节），复用 Kimi 已落地的设备码协调器与对话框（[月之暗面绑定](../moonshot-kimi/design.md)）：订阅账号与推理账号各自独立，管理令牌进私有凭据库。沿用现有私有凭据库和共享授权机制。保存不发起网络请求，密钥有效性在首次调用时按 401/403 判定。

| 协议 | Core 根路径 | 端点相对路径 |
| --- | --- | --- |
| `openai-chat` | `/compatible-mode/v1`，Coding Plan 用 `/v1` | `chat/completions` |
| `openai-responses` | `/compatible-mode/v1`，Coding Plan 禁用 | `responses` |
| `anthropic-messages` | `/apps/anthropic/v1` | `messages` |

按 `offeringId` 解析策略，先校验协议和模型，再拼接路径，最后注入一次 Bearer 鉴权。Chat 与 Responses 共用根地址，可编辑项启用 `groupByFamily`。Messages 保留 `anthropic-version: 2023-06-01`，移除 `x-api-key`。例如东京 Messages 最终请求 `https://ap-northeast-1.maas.qianwenaiapi.com/apps/anthropic/v1/messages`。Coding Plan 的 Responses 在目录、计划编译和原生代理均须拦截，不能改走按量地址。

401 提示核对平台、产品、地域和密钥，403 提示核对权限，429 沿用限流处理。错误不回显鉴权头，禁止静默切换平台、套餐或计费方式。日志、公开 DTO、事件和 IPC 回复均不得包含密钥。

## 5. 模型目录与参数

- **按量 API**在配置为 `openai-models` 时沿用 DeepSeek 的 `publisher` 发现，跳过 Anthropic 目录，只请求当前 OpenAI 根地址下的 `GET /models`。未启用 OpenAI 族时允许手工登记。空列表或请求失败时保留同连接有效缓存和手工配置，显示失败原因；密钥无效仅由 401 判定。
- **Coding Plan** 通过 `CatalogDiscoverySpec` 的 `static` 来源加载随包型号清单。刷新时重读清单，复用候选规范化、协议过滤、缓存与用户覆盖逻辑。服务端按 Key 校验授权，未授权调用按 403 处理。
- **Token Plan** 采用 `vendor-filtered`，由当前连接的 Key 列表确定可见模型，再按完整模型 ID 匹配千问匿名站点目录。百炼和千问两个推理地址共用同一份站点数据，详见第 5.1 节。
- **模型预置与思考参数**沿用 `apps/graph-agent/resources/presets/model/families/alibaba.json` 补充型号事实：预置只补充事实，Coding Plan 候选范围以静态清单为准，用户显式配置优先。思考能力按型号以 `reasoningMode` 声明：`"effort"` 型号提供推理强度（`effortLevels` / `defaultEffort`，对应 `reasoning_effort`）；`"native-state"` 型号只有思考开关（`enable_thinking`），没有推理强度——部分型号属此类，UI 对其不显示强度选项，编译与原生代理出站不携带 `reasoning_effort`。`thinking_budget` 与 `tool_choice` 按型号和协议核对，已确认受限的 auto 型号禁用预算和 `tool_choice`，未声明的参数不注入。编译请求与原生代理分别验证。

### 5.1 Token Plan 站点目录与 Key 范围

| 来源 | 请求 | 作用 |
| --- | --- | --- |
| `openai` | 向所选 Token Plan 地址发送携带当前 API Key 的 `GET /compatible-mode/v1/models` | 决定当前账号可见的模型 ID。Anthropic 的 `GET /apps/anthropic/v1/models` 返回 404，跳过该族目录。 |
| `qianwen-catalog` | 按 [千问目录协议](../protocol-design.md#51-目录协议)匿名读取 `listTokenPlanModels` | 补充同 ID 的本地化名称、套餐版本、输入输出模态和模型能力。 |

站点目录通过 [CatalogReaderPool](../../../../../packages/core/src/providers/model-discovery.ts) 复用匿名读取器。个人版与团队版均分页读取，跨版本的同一模型合并能力，单个版本独有的模型在名称中标注版本。站点请求不携带推理 Key、订阅管理令牌或 Cookie，无需 PolyQuota 登录。

账号刷新单独保存 Key 和站点来源的观测。仅站点返回的模型不进入账号目录。仅 Key 返回的模型保留，供新型号发现和手工补充。图像、视频和语音等能力按 `operations` 分类。接口未提供的上下文、思考强度和受限参数由[型号参数修正](../../../../../packages/core/src/protocols/qianwen/model-facts.ts)补充，修正规则不能增加账号成员。

同一版本内出现重复 ID、页号或总数不一致、任一版本请求失败时，保留上次完整的站点快照并标记信息不完整。没有可用快照时只使用本次 Key 的返回结果。刷新站点来源也会重新核对当前 Key 范围。Key 请求失败时按连接的刷新错误处理，禁止用公开目录补出可见模型。

## 6. 订阅信息查询（第二批）

查询新版 Token Plan（Credits 计量）的订阅状态，结果对照官网「我的订阅」页。2026-12-22 起分两步：个人版已实现，覆盖到期时间、套餐额度、加油包额度与刷新时间。团队版（席位规格、席位计数、共享用量包）待实施（第 6.4 节）。Coding Plan 与百炼侧用量通道暂缓（第 7 节）。

订阅查询由独立的订阅接入点 `aliyun-token-plan-subscription`（展示名「百炼 / 千问 Token Plan 订阅」）承载：只有 `device-code` 认证，没有路由，`resolveModelRoutes` 返回空，不参与目录与推理。不在 `aliyun-token-plan` 上直接开启：它是 Key 连接，认证协调器拒绝在声明了 `connectionKind` 的接入点上发起登录，Key 连接的账号规则又依赖它的 `supportsSubscriptionUsage === false`。三个 Key 连接接入点保持第一批形态，PolyQuota 只把订阅接入点列入用量监控。

### 6.1 通道与登录

通道原生实现千问官方 CLI（`@qianwenai/qianwen-cli@1.15.0`）同款逻辑：Device Flow 管理登录加管理接口订阅状态查询，不需要安装任何 CLI，也不调用百炼 CLI 子进程。协议事实取自该版本 npm 包的构建产物（取证基线见[探索报告第 5 节](../../../exploration/alibaba-qwen-platforms.md#5-用量通道)）；官方文档所称的开源仓库不可公开访问。百炼 CLI 通道经评估不采用，取舍见[探索报告 D2](../../../exploration/alibaba-qwen-platforms.md#92-待决策)。

- **Device Flow**：设备码与令牌端点都是 POST，参数在查询串、请求体为空。`POST https://t.qianwenai.com/cli/device/code` 带 `client_id`、`code_challenge`（S256），返回 `Data.{Token, VerificationUrl, ExpiresIn, Interval}`；`POST https://t.qianwenai.com/cli/device/token` 带 `client_id`、`token`、`code_verifier`。等待态是 HTTP 200 加 `Data.Status`（`authorization_pending`、`slow_down`），拒绝、过期与降速也可能是 HTTP 4xx 加错误文本；成功态 `Data.Status = "complete"`，凭据在 `Data.Credentials.{AccessToken, ExpireTime, User}`。
- **设备标识**：`client_id` 是本机随机设备标识，无需登记应用。首次生成后存产品设置库（`provider.alibaba.deviceId`），之后的授权复用同一标识，并作为 `deviceId` 进入共享凭据声明。
- **验证方式**：授权结果只有验证链接，没有手工输入的用户码。对话框在没有用户码时不显示验证码框，`AuthStartResult.userCode` 因此改为可选。
- **管理令牌与定向重新授权**：设备码换到的 `AccessToken` 进私有凭据库（`secrets.accessToken` 加 `expiresAt`）。协议没有刷新令牌，账号不提供刷新能力，也不进刷新提前量表；供应商账号能力声明 `expiryWarningLeadMs = 14_400_000`（到期前 4 小时提醒）与 `supportsTargetedReauthorize = true`。到期或临近到期时可发起绑定原账号的定向重新授权：换票完成后在目标账号串行队列内核验上下文、可见性、写权限、记录修订，且要求新旧双方均具备非令牌指纹的已核实稳定身份并完全一致，通过后保留原 `id`、`createdAt`、自定义名称与启停状态并清空内存 `consoleToken` 缓存；身份不符、缺少稳定身份或修订冲突均拒绝写入并保留原账号不变。有效期取上游 `ExpireTime`，支持毫秒时间戳或可解析的日期字符串。
- **客户端身份**默认如实（`User-Agent: astra-conductor`），Device Flow 不冒用官方客户端。`device-code` 上的声明式选项「兼容模式：以千问 CLI 客户端身份请求」仅在用户显式开启后，让授权与订阅查询携带官方 CLI 的 `User-Agent`（`qianwen-cli/1.15.0`），并在账号公开元数据记录 `clientIdentity`（Kimi 先例）。本地真实账号已使用默认身份完成授权和用量查询。
- **账号身份**。新接入账号的 `stableIdentity` 为 `aliyun-token-plan:<账号标识>`。依次读取设备授权凭据的 `User.aliyunId`、`User.id` 和管理令牌的账号声明。缺失时沿用 `@qianwenai/qianwen-cli@1.15.0` 中登录与 `getAuthStatus` 的查询方式，携带管理令牌向固定地址 `GET https://cli.qianwenai.com/api/account/info.json` 请求 `data.aliyunId`。请求禁止重定向，最长等待 5 秒，响应上限 64 KiB。账号 ID 保留完整十进制数字。无法核验时拒绝保存，邮箱、设备标识、显示名称和令牌指纹均不能证明账号归属。
- **重新授权前检查**。供应商管理页和用量卡片根据已存账号身份判断能否重新授权。记录必须包含有效的千问账号 ID，且脱敏标识与该 ID 相符。无法识别时，提示在「供应商」页删除该账号后重新添加。服务端在申请设备码前再次检查，失败时不读取原凭据、不请求千问接口、不创建授权会话。刷新用量只查询用量，身份查询仅用于新授权返回的凭据。
- **订阅归属**阿里云账号，用量查询与推理地址无关。未登录 / 未授权时订阅账号显示发起 Device Flow 的引导，不判为推理密钥无效；查询失败保留上次快照并显示原因。

```mermaid
flowchart LR
  subgraph local["后端本机"]
    K["私有凭据库<br/>推理 API Key 账号"] -->|Bearer| D["百炼 / 千问数据面<br/>compatible-mode · apps/anthropic"]
    F["Device Flow 协调器<br/>t.qianwenai.com"] -->|管理令牌| T["私有凭据库<br/>device-code 订阅账号"]
    T -->|管理令牌| M["千问管理 API<br/>cli.qianwenai.com"]
    M -->|二级令牌| C["千问控制台网关<br/>cs-data.qianwenai.com"]
  end
  C -->|PublicUsage groups + extras| P["PolyQuota 额度卡"]
```

### 6.2 订阅快照与公共用量映射

订阅状态不是一次管理 API 的返回：官方 CLI 的 `subscription tokenplan status` 由十余个私有调用拼装。个人版额度卡使用 1.15.0 的订阅和加油包查询流程，共五个调用。

| 步骤 | 接口 | 取得的事实 |
| --- | --- | --- |
| 1 | Flat API `POST https://cli.qianwenai.com/data/v2/api.json`：`ModelStudioRegional/GenerateCLIAccessToken`（版本 `2026-02-10`），`Authorization: Bearer <管理令牌>` | 控制台网关的二级令牌 `cliAccessToken` |
| 2 | 控制台网关 `POST https://cs-data.qianwenai.com/cli/api.json`（`action=BroadScopeAspnGateway&product=sfm_bailian`）：`zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/subscription`，参数 `commodityCode = sfm_tokenplansolo_public_cn` | 是否订阅、档位 `specCode`、起止时间、剩余天数、`autoRenewFlag` |
| 3 | 同上：`…/quota-config` | 各档位在周 / 月窗口内的 Credits 总量 |
| 4 | 同上：`…/usage` | 当前计费窗口的已用比例（0–1）与重置时间 |
| 5 | 控制台网关 `…/tokenplan/personal/api/v2/addon/list`，`commodityCode = sfm_tokenplansoloaddon_public_cn`，`status = ["ACTIVE"]`，`pageNum = 1`，`pageSize = 50` | 生效中的个人版加油包 |

二级令牌与签发方绑定，只在内存中按管理令牌缓存，不写入凭据库；被网关以未登录拒绝时重新签发一次，仍失败则如实报告。第 2 步确认未订阅或已到期时返回空配额和空附加信息。订阅生效时并发执行第 3 至 5 步。整个查询有 35 秒总预算（同官方 CLI），超时保留上次快照。

快照归一化为 `PublicUsage`（[用量 DTO](../../../contract/common-api.md#6-用量事实与重置额度)）：额度窗口进 `groups`，套餐进 `planKey` / `planLabel`，加油包逐包写入 `extraCredits`，订阅到期与自动续费进 `extras`。

| 上游字段 | 快照内容 | 公共用量落点 |
| --- | --- | --- |
| `subscription.specCode` | 档位 `lite` / `essential` / `standard` / `pro` | `plan`，经订阅接入点的 `plans` 解析为 `planKey` / `planLabel`；未识别档位保留 `planKey: null` 并可见提示 |
| `quota-config[档位].weekly` / `.monthly` | 当前计费窗口的 Credits 总量 | 配额项 `total` |
| `usage.per1WeekPercentage` / `per1MonthPercentage`（0–1），周窗口优先 | 当前窗口已用比例 | `remainingPercentage`；有档位额度时按比例折算 `used` / `remaining`，是真实 Credits 刻度（`rawAmounts: true`）；额度配置缺失时退回 0–100 合成刻度（`rawAmounts: false`） |
| `usage.per1WeekResetTime` / `per1MonthResetTime`（epoch 毫秒） | 额度刷新时间 | `resetAt`；缺失为 null，不编造 |
| `subscription.startTime` / `endTime` / `remainingDays` | 到期时间与上游剩余天数 | `extras` 中的 `subscription-end` |
| `addon/list.items[].remainingCredits` / `totalCredits` | 保留每个生效包的剩余量与总量 | `extraCredits` 的 `itemized` 列表，按同一列表生成合计和详情，空列表显示「暂无」 |
| `subscription.autoRenewFlag` | 自动续费 | `extras`：`auto-renew`（已开启 / 未开启） |

额度窗口进入唯一配额组 `default`，配额项以计费窗口为键：`weekly` 展示「周 Credits」（窗口 7 天），`monthly` 展示「月 Credits」（窗口 30 天）。上游暂无窗口（`usage` 的 `data` 为 null）时没有配额项，保留加油包额度、订阅到期和自动续费。加油包独立展示，不计入套餐剩余百分比。订阅实例标识 `instanceCode` 只用于解析，不进入公开快照。自动续费直接取 `autoRenewFlag`；官方 CLI 另调 Flat API `BssOpenApi/QueryAvailableInstances` 复核，本仓库不复核。

解析从严，任何一层失败都让本次刷新失败，由 PolyQuota 保留上次快照并显示原因；不复刻官方 CLI 的部分容错与诊断信息：

- 成功响应不带 `data` 键表示未订阅，`status = "EXPIRED"` 表示已到期。`data` 为 null 或空对象属于未确认，显式报错，不当作未订阅。
- 订阅生效要求字段自洽：`status = "VALID"`，档位、实例标识、起止时间与剩余天数类型正确，且当前时间落在有效期内。未知状态或生效状态与有效期冲突时报告未确认。
- 个人版加油包规格为 100 元 / 20,000 Credits，最多 5 个，有效期 1 个月。按官方 CLI 一次请求 50 条，校验第一页包含全部实例。额度取接口值，每项须为生效状态，且剩余量在零与总量之间。订单标识不进入快照。
- 已用比例必须是 0–1 的有限数，大于 1 视为量纲漂移并报错，不换算。
- 控制台网关是三层信封（`code` / `successResponse` → `success` / `DataV2.ret[0]` → `code` / `success` / `data`），`DataV2.ret[0]` 以 `SUCCESS::` 开头才算成功。任何一层失败、未登录或形态未识别都报错，公开错误只含机器可读的错误码与 HTTP 状态。
- 私有接口的响应结构由解析用例覆盖。发布后上游调整档位标识或额度时，按[档位变动日志](../../../../logs/tier-drift-log/README.md)记录影响与处置。

[个人版档位声明](../../../../../packages/core/src/providers/alibaba/descriptor.ts)按 `specCode` 同名匹配 `lite`、`essential`、`standard`、`pro`，均标注 `source: "published"` 和 `verifiedAt: "2026-12-22"`。根据[千问个人版概览](https://platform.qianwenai.com/docs/token-plan/personal/token-plan-personal-overview)和[定价页](https://platform.qianwenai.com/pricing/token-plan)，四档月度 Credits 分别为 20,000、45,000、80,000 和 200,000。相对 Lite 的倍率 1、2.25、4 和 10 仅用于综合评分。卡片总量读取 `quota-config`，缺失时回退到百分比刻度。价格与接入前的额度调整见[套餐与额度](../../../exploration/alibaba-qwen-platforms.md#4-套餐与额度)。

### 6.2.1 个人版历史用量监控与安全 OSS 下载

千问 Token Plan 个人版注册了 Core 的 `usage.analytics` 能力（仅对 `aliyun-token-plan-subscription` 且已有非空个人版快照 `snapshot.plan` 的 `device-code` 账号启用），通过 Flat API `sfm_bailian` / `BroadScopeAspnGateway` 调用 `zeldaEasy.bailian-telemetry.platform-model.getModelMonitorDataWithOss` 按需查询历史明细（与下载共享 35 秒超时预算，沿用账号已保存的 `clientIdentity`）：

- **时间窗口与模型筛选**：固定 `Asia/Shanghai` 时区，提供 5 个左闭右开窗口：`last-30-days`（默认，按天）、`last-7-days`（按天）、`today-hourly`（按小时）、`last-30-days-hourly`（按小时）与 `today-minute`（按分钟）。两个按天窗口支持按 `model` 单选筛选，候选目录动态取自[千问公开目录](../../../../../packages/core/src/protocols/qianwen/catalog.ts)中 `edition === "PERSONAL" || edition === "BOTH"` 的模型（目录拉取失败时仍允许查询全部模型，禁止对已有单选筛选静默放宽）。
- **网关三层信封**：外层 `code === "200"` 后依次核验网关成功标记（同时兼容小写布尔 `success` 与上游实际返回的 PascalCase `Success: "true" | "false" | boolean`，并检查 `HttpStatus` 与 `ErrorCode`/`errorCode`）、`DataV2.ret[0]` 以 `"SUCCESS::"` 开头以及 `DataV2.data.success === true`，再读取业务对象中的内联 `originData` 或 `dataDownloadUrl`。
- **受控 OSS 下载**：下载器独立于管理 API，仅接受 `https:`、默认端口和公开阿里云 OSS 主机（`oss-*.aliyuncs.com`，拒绝 `-internal`、IP/回环/私网、URL 用户信息与重定向 `redirect: "error"`），不携带 `Authorization`、`Cookie` 或千问客户端头，流式计字节并强制 16 MiB 上限。OSS 403/404/超时均归类为可重试 `upstream`，不误判为 `authentication`；签名地址与原始报文不进入日志或公开错误。
- **面板与口径映射**：单分区 `qwen-usage`（`tabs`）输出「模型用量（`tokens`：`uncached-input`、`cached-input`、`output` 及逐桶与区间加权 `cache-hit-rate` 附注）」与「工具用量（`tools`：5 种工具计数）」，按 `bucketStart = timestamp - step * 1000` 对齐桶并落地稀疏省略规则与单面板矛盾隔离，详见[PolyQuota 通用用量分析设计](../../../../projects/usage-analytics/design.md#5-首个适配器--千问-token-plan-个人版)。

### 6.3 展示与刷新

- PolyQuota 为订阅接入点生成额度卡，展示套餐、加油包额度、到期与剩余天数、Credits 已用 / 总量 / 剩余、自动续费与刷新时间。按量、Token Plan 与 Coding Plan 三个 Key 连接接入点沿用第一批过滤。GraphAgent 不展示用量。
- 同一订阅账号的多次登录共享一份快照（第 6.1 节稳定身份），不按账号或连接数累加。
- 刷新沿用现有用量刷新资格与周期。令牌过期时适配器直接判定且不联网，失败原因随刷新结果显示。
- 共享模式把 `deviceId` 与 `clientIdentity` 列入按 `offeringId` 索引的 `subscriptionClaims`。协议没有刷新令牌，共享后同样不能刷新，到期后由发起方重新授权。授权丢失或断开后停止用量查询，随凭据清理一并失效。
- 管理令牌、二级令牌、设备授权内部标识、邮箱与订阅实例标识不进入日志、公开 DTO、事件与 IPC 回复。

### 6.4 待实施：团队版

团队版用量是管理员视角：只有所有者与管理员能查，成员看不到团队用量。下列调用已在 1.15.0 产物中核对，实现前同样须固定夹具并做真实账号核对。

| 官网信息 | Flat API 调用 | 关键字段 |
| --- | --- | --- |
| 团队订阅实例、规格与到期 | `BssOpenAPI-V3/DescribeFrInstances`（`Group: "tokenPlan"`，商品码为团队版） | 实例标识、`SpecType`、起止时间 |
| 购买席位数、已分配席位数 | `BssOpenAPI-V3/GetSeatSubscriptionSummary`、`ModelStudio/GetSubscriptionSeatDetails` | `SubscriptionGroupList[]{SpecType, EquityList[]}` |
| 单席位规格、剩余 / 总额度 | `BssOpenAPI-V3/GetSubscriptionSummary` | `TotalValue` / `TotalSurplusValue` |
| 自动续费 | `BssOpenApi/CheckTokenPlanAutoRenewal`、`BssOpenAPI-V3/CheckInstancesRenewable` | `AutoRenewal`、`RenewalPeriod` |
| 团队共享用量包 | `BssOpenAPI-V3/DescribeFrInstances`（商品码为加油包）、`PageQuerySubscriptionPackDetail` | 个数、额度与到期 |

- 团队席位规格为 `standard` / `pro` / `max`，其中前两个与个人版档位的 `specCode` 同名。实现时须在 `plan` 的匹配串里区分，不能直接套用个人版的档位目录。
- 1.15.0 产物的团队版结果从不填充周 / 5 小时窗口，也没有组织名称与所有者字段。这两类信息不展示，不编造；待官方通道提供后再评估。
- 团队版由 Flat API 直接返回，不经过控制台网关，不需要二级令牌。

### 6.5 个人版验证范围

本地真实账号使用默认客户端身份完成了登录和用量查询。月窗口的已用比例为 0–1，按总量折算后与上游已用 Credits 一致。该账号的加油包列表为空。周窗口、多个加油包以及已到期订阅由离线用例覆盖。管理令牌按每次授权返回的到期时间处理，订阅购买入口和不同账号的窗口分布不作统一假设。

## 7. 暂缓范围

Qoder、Qwen 账号、QwenCloud、国际套餐主机、AccessKey 原生签名、百炼 CLI 子进程通道、百炼原生 OAuth 与百炼侧控制台网关（`bailian-cs.console.aliyun.com`）直连、团队版 OpenAPI 用量、Coding Plan 用量及非聊天协议留待另议。订阅查询复用 device-code 现有机制，契约不向推理账号附加用量凭据；若未来需要单账号双凭据或百炼侧通道，再评估探索报告的契约扩展与通道取舍。团队版订阅汇总属于第二批剩余范围（第 6.4 节），不在此列。