# 百炼与千问AI平台接入实施方案

状态为第一批（API Key 推理与模型目录）已实现并完成离线测试与构建验证（真实密钥实测待授权密钥与预算后补充），第二批（订阅信息查询）待实施。第一批交付目标为 GraphAgent 可独立配置和调用全部三项，百炼和千问按量各可选六地域；第二批交付目标为 PolyQuota 展示与官网同等的新版 Token Plan 订阅额度。范围以[专项设计](./design.md)为准。

用户实测同一订阅的密钥可跨入口使用。按量、Token Plan 和 Coding Plan 各注册一项，个人版与团队版共用 Token Plan，百炼与千问只作为地址预设。注册测试应核对三个 `offeringId` 均以 `aliyun-` 开头，并与地域配置中的键一致。旧草案尚未注册，无存量 ID 需要迁移。智谱 BigModel 与 Z.ai 继续分别认证。

# 第一批：API Key 接入

## 1. 定义目录与连接预设

- [x] 按[地域和能力配置](./design.md#32-地域和能力配置)将样例移入 Core 并更新文档链接。构建和注册共用校验器，测试重复组合、无效默认值、未知能力、非法主机、缺失引用、静态禁用、hint 投影与同一地址声明冲突，确认构建产物不依赖源码目录。
- [x] 仅改测试 JSON 新增一个地域、只在一个地址关闭 Responses、撤下一个旧地域、静态禁用一个选项。验证 UI、保存、目录和执行同步变化，原连接不被重定向，其他地域不受影响。测试用例从配置枚举路由，不在生产代码固化地域数量。

依据[设计第 2 节](./design.md#2-三个接入点)和[第 3 节](./design.md#3-按量地域选择)，先完成可独立测试的声明和契约。具备可执行策略后再公开注册。

- [x] 在 `packages/core/src/providers/alibaba/` 新建 `descriptor.ts`、`model-policy.ts` 和 `regions.json`。以接入点 ID 查策略，声明一项按量可编辑、一项 Token Plan 限定预设、一项 Coding Plan 固定；按量与 Token Plan 默认地址千问，Coding Plan 固定百炼。用同一份定义生成展示默认值和执行路由。
- [x] 在 `packages/contract/src/common/dto/connection.ts` 增加[路由预设和受限模式](../../../contract/common-api.md)，仅为 Token Plan 声明 `allowKeyReuseAcrossPresets`，补 Core 目录校验和公开投影。拒绝重复键、越界协议及同一预设内同族不同根地址。选项投影可选 `hint` / `disabled`（Token Plan 千问地址配置订阅查询提示）。现有供应商省略字段时投影不变。
- [x] 在 `packages/shared-ui/src/providers/ConnectionDialog.vue` 按声明显示服务地址和适用的地域选项，受限模式禁止手填地址；不按接入点类型分支，有地域配置和预置地址清单即展示选择；禁用选项展示但不可选；hint 选项带圈 i 图标悬浮展示描述、选中后输入框下方展示（含 Token Plan 订阅查询提示）；新建默认千问。覆盖新建、编辑、取消、手填、协议停用再启用和回显。后端校验已知地域一致性，不能只靠界面约束。
- [x] 验收两个平台各六个地域，共 12 组连接逐一保存并重开，仅允许对应配置支持的协议，均指向所选地域。切换草稿无网络请求，改地址或 Key 后旧绑定失效。两种套餐以及智谱 BigModel、Z.ai 的两个独立入口均不出现地域选择。
- [x] 百炼六地分别验证专属 API Host，另测四地兼容主机。法兰克福和东京缺少主机时禁止保存及联网。验证取消覆盖、切换地域清空旧主机、跨地域未换钥、混用平台或业务空间、伪造主机后缀时的处理。检查公开目录不含用户填入的主机。

## 2. 接通凭据和推理

按[设计第 4 节](./design.md#4-认证与出站)复用普通 Key 连接流程和现有协议。Coding Plan 固定主机。Token Plan 只允许用户选择官方预设。

- [x] 按[地址选择规则](./design.md#21-token-plan-地址选择)测试个人版和团队版各自双向切换。保存再打开后只有一个账号、原密钥和正确的模型限制提示，创建时无须选择版本。验证取消、伪造地址、混搭主机、旧绑定失效和失败不回退。按量切换入口未重新提供 Key 时拒绝保存。

- [x] 按现有贡献工厂组装 `bundle.ts`，复用通用密钥处理。核对 `shared-credential-service.ts` 的 `subscriptionClaims` 默认空列表行为，不复制订阅字段，不加刷新策略、旧 ID 映射或数据迁移。
- [x] 实现 Messages 鉴权转换，编译调用和原生代理分别覆盖路径、版本与头。验证产品级上限为 3 条 Chat、3 条 Messages、2 条 Responses 共 8 种组合，逐行按 JSON 验证可用与禁用协议，以及 Coding Plan 对 Responses 的出站前拒绝。
- [x] 用模拟传输覆盖 401、403、429 和网络失败，断言目标主机、账号和计费产品不变。不同团队席位并存、个人与团队共用主机、两个地域同名模型均须独立。更换一方 Key、停用或删除不影响另一方。

## 3. 提供可用模型并注册

依赖前两步，按[设计第 5 节](./design.md#5-模型目录与参数)区分目录来源和模型事实。

- [x] 按量 API 的两组地址均用当前连接的 OpenAI 目录。模拟列表成功、空列表、权限不足、超时和仅启用 Messages，检查同族只请求一次、缓存隔离和手工登记。
- [x] 按[调研来源](../../../exploration/alibaba-qwen-platforms.md#11-来源)核对 Coding Plan 和 Token Plan 的模型 ID，合并个人版与团队版候选并保留版本限制。为 `CatalogDiscoverySpec` 和发现管道增加静态来源，给公开 `CatalogDiscoveryMode` 增加 `static`，同步 GraphAgent 展示和刷新语义。无网络也能加载清单，缺失或无效清单在注册测试中失败。
- [x] 补充预置与型号参数支持表，逐型号逐协议核对思考开关（`enable_thinking`）、强度（`reasoning_effort`）、预算（`thinking_budget`）和工具选项：`reasoningMode: "native-state"` 的型号只有思考开关，UI 不显示强度选项、出站不携带 `reasoning_effort`；`"effort"` 型号按 `effortLevels` 提供强度。用干净安装验证套餐目录不依赖本机预置文件。预置、手工登记和原生代理均不能绕过套餐限制。
- [x] 在 `providers/contributions.ts` 的 `builtInProviderSpecs` 登记一项和三条策略，按需更新 `providers/index.ts`。更新 `packages/core/test/providers-catalog.test.ts` 的目录、能力、图标与顺序断言。每个接入点必须能独立建立连接并解析模型路由。

## 4. 第一批产品验收与交付

- [x] 在各模块 `test/` 下新增或扩展 `*.test.ts`，Core 全程离线。GraphAgent 验收从选择接入点与地址预设到模型选择、流式与非流式调用。PolyQuota 私有及共享模式均无新增目录项、卡片、轮询或通知，Grok Build 保持原行为。
- [x] 检查公开快照、错误、事件、日志和 IPC 回复均不含测试密钥。验证无授权或断开共享后无法继续使用旧凭据。
- [x] 运行 `pnpm format:check`、`pnpm typecheck`、`pnpm test`、`pnpm build`。涉及 Electron 或打包变更时再运行对应产品打包命令。
- [x] 按[套餐使用范围](./design.md#22-套餐使用范围)核对交互式调用与代理的适用性。套餐仅在允许的交互式工具中验证，通用后端和自动化测试不得使用真实套餐 Key。
- [ ] 具备授权密钥和调用预算后，在允许的场景做最小真实推理，Token Plan 分版本核对同一 Key 在两个官方地址的调用结果，按量核对目录，套餐核对清单，并逐地域区分实测与模拟覆盖。未获取对应密钥的组合保留待验状态，禁止拿一把密钥遍试六地。
- [x] 交付时更新总体设计、Core 策略清单、公共契约和专项状态。订阅用量、其他产品和新增套餐不计入第一批验收。

# 第二批：订阅信息查询

依赖第一批交付，先只实现新版 Token Plan。通道、快照与展示按[设计第 6 节](./design.md#6-订阅信息查询第二批)：原生 Device Flow 加千问管理接口，不需要安装 CLI。

## 5. 通道前置

- [ ] 对照 `@qianwenai/qianwen-cli` 构建产物与官方文档，固定 Device Flow（`t.qianwenai.com/cli/device/code` · `/cli/device/token`）与管理 API（`cli.qianwenai.com/data/v2/api.json`）订阅状态的请求 / 响应夹具，记录 CLI 版本。核对管理令牌有效期与刷新方式、个人版百分比量纲。
- [ ] 复用 Kimi 设备码协调器与对话框，为 Token Plan 增加 `device-code` 认证。稳定设备标识存产品设置库，授权与刷新复用同一标识；默认如实身份，CLI 指纹作显式选项。覆盖授权_pending、slow_down、拒绝、过期与成功各状态。
- [ ] 真实账号核对千问 Device Flow 会话可查同一账号在百炼入口购买的订阅；核对订阅状态、到期、组织信息与共享用量包的字段覆盖，未固定的字段不编造。

## 6. 订阅快照与用量能力

- [ ] 按[订阅快照映射](./design.md#62-订阅快照与公共用量映射)将管理 API 返回归一化为 `PublicUsage` 的 groups / extras 与 `planKey` / `planLabel`，个人 / 团队两种形态同时解析。未识别档位保留 null 并可见提示；未知形态显式报错并记入档位变动日志；共享用量包持多包时优先抵扣最近到期的一包。
- [ ] 为 Token Plan 开启 `usage` 与 `supportsSubscriptionUsage`，由 device-code 订阅账号承载，PolyQuota 生成额度卡展示套餐、状态、到期、剩余 / 总额度、刷新时间、团队席位与共享用量包。按量与 Coding Plan 沿用第一批过滤，GraphAgent 不展示用量。
- [ ] 同一订阅多次登录与跨入口连接共享一份快照，不按账号或连接数累加。查询失败保留上次快照并显示原因；未登录 / 未授权显示发起 Device Flow 的引导。
- [ ] 验证共享模式 `subscriptionClaims` 含设备标识与令牌字段、共享后刷新可用；授权丢失或断开后停止用量查询；公开快照、事件、日志和 IPC 回复不含管理令牌、设备授权内部标识或会话。

## 7. 第二批验收与交付

- [ ] 真实账号逐形态核对个人版、团队版与官网“我的订阅”字段一致，区分实测与模拟覆盖。未获取对应账号的形态保留待验状态。
- [ ] 运行 `pnpm format:check`、`pnpm typecheck`、`pnpm test`、`pnpm build`。涉及 Electron 或打包变更时再运行对应产品打包命令。
- [ ] 交付时更新总体设计、Core 策略清单（Token Plan 列入用量表）、公共契约和专项状态。