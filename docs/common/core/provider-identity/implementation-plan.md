# 供应商标识重构与启动数据升级实施方案

设计依据：[供应商标识重构、图标分层与启动数据升级设计](./design.md)。全部标识映射、双轨版本控制、接口字段、计数口径、状态机与视觉规范以主设计为准。

## 阶段总览与依赖关系

```mermaid
flowchart LR
  A["阶段 A<br/>契约扩展、标识映射与 dataVersion 基础"] --> B["阶段 B<br/>Core 供应商重构与 google 合并"]
  A --> C["阶段 C<br/>图标补齐、Shared UI 与模型页对齐"]
  B --> D["阶段 D<br/>双轨升级引擎、Broker 接力升级与两批次门控"]
  C --> D
  D --> E["阶段 E<br/>回归测试、桌面打包与文档回写"]
```

| 阶段 | 主要交付 | 前置依赖 | 可并行项 |
| --- | --- | --- | --- |
| 阶段 A | `contract/common` 供应商级 `iconKey` 与启动升级契约、`core` 标识映射、外层 `data-version.json` 读写与凭据 `dataVersion` 基础 | — | — |
| 阶段 B | `packages/core/src/providers/` 目录与标识重构、`google` 合并、策略/刷新/声明解耦与预置价卡同步 | 阶段 A | 与阶段 C 并行 |
| 阶段 C | 缺失品牌图标补充、`shared-ui` 双层图标解析、`StartupGate` / `StartupUpgradeOverlay` 组件与 GraphAgent `ModelsPage` 对齐 | 阶段 A | 与阶段 B 并行 |
| 阶段 D | PolyQuota 与 GraphAgent 业务库整库升级适配器、私有/共享凭据 `dataVersion` 接力升级器、两批次启动门控与运行期切入共享补升 | 阶段 B、阶段 C | — |
| 阶段 E | 全仓自动化验证、旧库与跨产品接力升级回归、双产品打包与存量设计文档同步 | 阶段 D | — |

---

## 批次 1：契约扩展、标识映射与双轨版本基础

### 阶段 A：扩展公共契约并落地纯函数映射与版本读写层

依赖：无。

步骤：
1. 在 `packages/contract/src/common/dto/auth.ts` 与请求/响应校验器中，为 `PublicProviderDescriptor` 新增可选 `iconKey?: string` 并执行 slug 校验（见[设计 §2.1](./design.md#21-契约与目录扩展)）。
2. 在 `packages/contract/src/common/` 新增启动升级契约（`StartupUpgradePhase`、`StartupUpgradeStatus`、`/api/v1/startup/upgrade` 与 `/api/v1/startup/upgrade/retry` 路由契约、SSE `startup-upgrade` 事件定义，见[设计 §4.3](./design.md#43-启动门控架构与前后端契约)）。
3. 在 `packages/core/src/providers/identity-migration.ts` 实现 `CURRENT_BUSINESS_DATA_VERSION = 2`、`CURRENT_CREDENTIAL_DATA_VERSION = 2`、`LEGACY_PROVIDER_ID_MAP`、`LEGACY_OFFERING_ID_MAP`（含 `claude -> claude-code`）、`canonicalizeProviderId`、`canonicalizeOfferingId` 与 `parseCredentialDataVersion` 纯函数（见[设计 §4.4](./design.md#44-映射规则与全量升级明细)）。
4. 在 `packages/core/src/startup/data-version-store.ts` 实现外层 JSON 文件 `<profileDir>/data-version.json` 的读取、空库初始化写入、原子落盘与高版本阻断校验（见[设计 §4.1](./design.md#41-轨道-1外层-json-业务库版本控制)）。
5. 为私有凭据 `CredentialEnvelope`（`packages/core/src/models.ts`）、GraphAgent `PrivateCredential`（`apps/graph-agent/src/platform/storage.ts`）与共享 Broker 编码/解码层（`packages/core/src/shared-credential-service.ts`）补齐数据级 `dataVersion` 字段支持（缺失视为 `1`，新写入固定写 `2`，解码校验 `metadata.dataVersion` 与 `payload.dataVersion` 一致性，与 Broker `revision` 及 `payloadFormatVersion` 严格分离，见[设计 §4.2 A](./design.md#a-版本号存储位置区分-revision-与-payloadformatversion)）。
6. 更新 `packages/core/src/credential-vault.ts` 的 `validateEnvelope`，允许 `canonicalizeProviderId(envelope.provider) === account.provider` 通过校验，对 `dataVersion < 2` 或旧 `provider` 在具备可用 `cipher` 时触发惰性重加密写回 `dataVersion = 2`。

验收：
- [x] `PublicProviderDescriptor` 接受合法 slug 格式 `iconKey`，拒绝非法字符或超长键名。
- [x] `canonicalizeProviderId` 将全部旧 `providerId` 映射为目标组织/开发商标识（`glm -> zai`、`codex -> openai`、`claude -> anthropic`、`antigravity/gemini -> google` 等），`canonicalizeOfferingId("claude") === "claude-code"`；对新标识、`deepseek`、`compatible-api-key` 与 `custom-*` 原样返回。
- [x] `data-version-store.ts` 对空目录写 `{ businessDataVersion: 2 }`；对缺失文件但有旧库的目录返回 `1`；对 `businessDataVersion > 2` 抛出版本不兼容错误。
- [x] 共享凭据编码写入 `metadata.dataVersion = "2"` 与 `payload.dataVersion = 2`；解码旧版无 `dataVersion` 载荷时默认识别为 `1`，当 `metadata.dataVersion` 与 `payload.dataVersion` 不一致时拒绝解析。
- [x] `CredentialVault.load()` 可解密旧 `provider: "codex"`（无 `dataVersion`）密文供 `provider: "openai"` 账号使用并在具备 `cipher` 时重加密为 `dataVersion: 2`；无关伪造 `provider` 仍抛 `Credential ownership mismatch`。

---

## 批次 2：Core 供应商重构与 UI 图标/模型页对齐（阶段 B 与 C 可并行）

### 阶段 B：重构 Core 供应商目录、合并 `google` 并收口内部耦合

依赖：阶段 A 完成。

步骤：
1. 在 `packages/core/src/providers/types.ts` 与 `catalog.ts` 为 `ProviderDescriptor` 增加 `iconKey?: string`，补充校验并在 `toPublicProviderDescriptor` 中透出。
2. 按[设计 §1.2](./design.md#12-内置供应商重构对照表)重构内置供应商目录、声明、适配器与组合工厂：
   - `codex/` → `openai/`（`provider: "openai"`，`displayName: "OpenAI"`，`iconKey: "openai"`）；
   - `claude/` → `anthropic/`（`provider: "anthropic"`，`displayName: "Anthropic"`，`iconKey: "anthropic"`，接入点 `id: "claude-code"`）；
   - `antigravity/` + `gemini/` 合并为 `google/`（`provider: "google"`，`displayName: "Google"`，`iconKey: "google"`，挂载 `antigravity` + `gemini-api-key` 两个接入点与对应 `antigravityModelPolicy` / `geminiModelPolicy`，见[设计 §1.3](./design.md#13-google-合并结构与-core-内部耦合收敛)）；
   - `glm/` → `zai/`（`provider: "zai"`，`displayName: "智谱 / Z.ai"`，`iconKey: "zai"`）；
   - `grok-build/` → `xai/`（`provider: "xai"`，`displayName: "xAI"`，`iconKey: "xai"`）；
   - `kimi/` → `moonshot/`（`provider: "moonshot"`，`displayName: "月之暗面 / Moonshot AI"`，`iconKey: "moonshot"`，**保持设备键 `provider.kimi.deviceId` 不变**）；
   - `github-copilot/` → `github/`（`provider: "github"`，`displayName: "GitHub"`，`iconKey: "github"`）；
   - `opencode-go/` → `opencode/`（`provider: "opencode"`，`displayName: "OpenCode"`，`iconKey: "opencode"`）；
   - `deepseek/index.ts` 与 `compatible-api-key/descriptor.ts` 补齐 `provider.iconKey` 与 `offering.iconKey`（`deepseek` / `api-key`）。
3. 更新 `packages/core/src/providers/contributions.ts`，统一注册重构后的 10 家内置供应商。
4. 改造 `packages/core/src/providers/credential-reuse-policy.ts` 与 `packages/core/src/shared-credential-service.ts`：刷新提前窗口与 `subscriptionClaims` 改为按 `offeringId` 索引，并显式映射到 vendored `getRefreshLeadMs` 上游键（见[设计 §1.3](./design.md#13-google-合并结构与-core-内部耦合收敛)）。
5. 同步更新 `apps/graph-agent/src/server/model-resolution.ts`（`matchesVendor` 优先按 `providerId === vendor` 匹配）与随包预置 `apps/graph-agent/resources/model-presets/families/openai.json` 中 `rateCards[0].scope.providerId`（`"codex"` → `"openai"`），运行 `node scripts/refresh-model-presets-manifest.mjs` 更新 `manifest.json`。
6. 更新 `packages/core/test/` 下受影响的目录、适配器与策略单元测试。

验收：
- [x] `ProviderRegistry` 构造期校验全部通过，注册内置供应商为重构后的 10 家，其中 `google` 同时提供 `antigravity`（订阅用量）与 `gemini-api-key`（模型目录与推理），`anthropic` 暴露 `claude-code`，`zai` 暴露 `bigmodel-coding-plan` 与 `zai-coding-plan`。
- [x] PolyQuota 的 `offeringFilter` 下，`google` 仅暴露 `antigravity`、`openai` 仅暴露 `codex`、`moonshot` 仅暴露 `kimi-code-cn` / `kimi-code-global`，所有按量 API Key 接入点的订阅用量请求数为 0。
- [x] `antigravity`、`codex`、`claude-code`、`grok-build`、`kimi-code-*` 的刷新提前量与 `subscriptionClaims` 均按 `offeringId` 正确命中。
- [x] 7 个主要原厂家族（`openai`、`anthropic`、`google`、`zai`、`xai`、`moonshot`、`deepseek`）的模型预置均直接按 `providerId` 命中 `matchesVendor`，随包预置校验通过。

### 阶段 C：补齐缺失图标、扩展 Shared UI 并对齐 GraphAgent 模型管理页

依赖：阶段 A 完成；可与阶段 B 并行。

步骤：
1. 按[设计 §2.2](./design.md#22-图标资产盘点与补充清单)为缺失的 `iconKey`（`google`、`gemini`、`deepseek`、`anthropic`、`xai`、`moonshot`、`github`、`openai`、`api-key`）查找或补充合规 SVG 资产至 `packages/shared-ui/src/assets/icon/`，并在 `packages/shared-ui/src/presentation.ts` 的 `iconAssets` 中注册；未能获取合规素材的条目记录至交付清单供人工后续补放。
2. 在 `packages/shared-ui/src/presentation.ts` 实现 `resolveProviderIcon` 与 `resolveOfferingIcon`（见[设计 §2.1](./design.md#21-契约与目录扩展)），确保供应商图标不借用子接入点图标、接入点优先使用自有 `iconKey`。
3. 改造 `apps/graph-agent/ui/src/pages/ModelsPage.vue`（见[设计 §3.1](./design.md#31-模型管理选择器规则)）：
   - 供应商列表消费重构后的 `management.providers` 并展示供应商自有图标（`showMark: true`）；
   - 接入点下拉移除硬编码 `iconName: "server"`，改用 `showMark: true` 与接入点自有图标（自定义接入点无独立图标时回退供应商图标或 `server`）；
   - 多接入点供应商按具备模型路由能力优先排序作为默认选中项，无模型能力的订阅接入点显示「仅订阅用量」标签与明确空态说明。
4. 在 `packages/shared-ui/src/startup/` 实现共用启动升级组件 `StartupUpgradeOverlay.vue` 与门控容器 `StartupGate.vue`，严格对齐[设计 §5.1](./design.md#51-前端状态转换与动画规范)与[交互原型](./startup-upgrade-prototype.html)（含进度条 ARIA 属性、`tabular-nums` 条数进度、350ms 完成态保持、400ms 淡出动画、`prefers-reduced-motion` 降级、`blocked` 拒绝升级态「重试升级 / 切换到内置存储 / 退出应用」与 `failed` 失败重试界面）。
5. 核对并更新 `packages/shared-ui/src/providers/ProvidersPage.vue`、`apps/polyquota/ui/src/fixtures/demo-snapshot.ts` 及相关 UI 单元测试。

验收：
- [x] GraphAgent 模型管理页中，选择 `Google` 时下拉显示 `Google` 图标，接入点下拉显示 `Gemini API`（Gemini 图标，默认选中）与 `Antigravity`（Antigravity 图标，标注「仅订阅用量」）；选择 `智谱 / Z.ai` 时接入点分别显示 `BigModel` 与 `Z.ai` 独立图标。
- [x] 未提供资产文件的 `iconKey` 自动降级为 `ProviderMark` 首字符占位，不抛出资源加载异常，不借用其他供应商图标。
- [x] `StartupUpgradeOverlay` 在 `total = 24`、`completed` 递增时实时更新百分比与 `X / 24 条`，在 `completed` 状态后保持 350ms 并执行 400ms 淡出过渡后卸载；开启 `prefers-reduced-motion: reduce` 时跳过长过渡与缩放；`blocked`（`broker-not-writable`）状态展示拒绝原因、重试与桌面端「切换到内置存储」入口（Web 端隐藏切换按钮）；`failed` 状态展示回滚说明与重试/退出操作。

---

## 批次 3：双轨升级引擎、凭据接力升级与全窗口门控

### 阶段 D：实现业务库整库升级、凭据数据级版本升级与两批次启动门控

依赖：阶段 B、阶段 C 完成。

步骤：
1. 在 `packages/core/src/startup/` 实现通用 `StartupUpgradeRunner`（两轨合并计数 `total = businessItems + credentialItems`、升级前备份与 `manifest.json` 校验和写入、30ms 节流进度上报、本地事务原子提交与备份还原、Broker 单条幂等续跑与重试入口）。
2. 在 `packages/core/src/http/` 实现升级门控 Hono 中间件与子应用（开放 `GET /api/v1/startup/upgrade`、`POST /api/v1/startup/upgrade/retry`、`GET /api/v1/events` 的 `startup-upgrade` SSE；处于 `blocked` + `broker-not-writable` 且桌面端支持私有存储时额外放行受限“返回内置存储”凭据管理子路由；其余业务路径返回 `503` + `code: "upgrade-in-progress"`）。
3. 实现 **共享 Broker 凭据数据级版本升级器与写权限前置门禁**（见[设计 §4.2 B](./design.md#b-当前产品认识的凭据判定与跨产品接力流程)）：
   - 共享模式下进入升级前先校验 Broker 在线且客户端具备写入权限；若不可写则直接返回 `phase: "blocked"`（`code: "broker-not-writable"`），拒绝升级且零改动本地数据，要求授予写权限或切换至内置存储；
   - 按产品注册表与 `usageOnly` 过滤出“当前产品认识且 `dataVersion < 2`”的记录，通过 `broker.update()` 逐条改写规范标识（含旧 v1 转 v3、已规范记录补打标）并写入 `metadata.dataVersion = "2"` 与 `payload.dataVersion = 2`；
   - 跳过当前产品不认识的记录与 `dataVersion >= 2` 的记录（含 `dataVersion > 2` 高版本保护）；
   - 运行期新接入（`adopt`）共享库若包含本产品认识的 `dataVersion < 2` 记录：有写权限时触发补升，无写权限时直接报错拒绝激活；
   - 同步实现 `sharedAccountIdentityKey` 双键查重。
4. 实现 **PolyQuota 升级适配器**（见[设计 §4.4 A](./design.md#a-polyquota-升级范围)）：`businessDataVersion < 2` 时全量升级 `polyquota.db`、全部 `shared-business.*.db`、`migration-state.json` 及私有 `credentials` 密文（`dataVersion = 2`；无 `cipher` 时写 `pendingPrivateCredentialUpgrade: true`；保持 `provider.kimi.deviceId` 不变），完成后写回 `data-version.json`。
5. 实现 **GraphAgent 升级适配器**（见[设计 §4.4 B](./design.md#b-graphagent-升级范围)）：`businessDataVersion < 2` 时全量升级 `graph-agent.sqlite3`（含 `account_identity`、`manualBinding.revision`、`model_rate_cards`、`model_catalogs`、`model_packs`、`model_state`、`business_cache`）、`app-settings.json`（保持 `provider.kimi.deviceId` 不变）、`migration-state.json` 及 `private-business.json`（含外层与密文 `dataVersion = 2`），完成后写回 `data-version.json`。
6. 改造两款产品的四处启动入口（PolyQuota Electron / Node、GraphAgent Electron / Node）接入两批次启动门控（见[设计 §4.3](./design.md#43-启动门控架构与前后端契约)），并在 `apps/polyquota/ui/src/App.vue`、`apps/graph-agent/ui/src/App.vue` 接入 `StartupGate`（延迟 `hydrateTheme` 至放行首页）。
7. 补充隔离临时目录的自动化升级测试：旧库整库升级、空库/已升级库仅读 `data-version.json` 零延迟直通、**双产品共享 Broker 分段接力升级（PolyQuota 先升订阅凭据至 `v2` → GraphAgent 启动自动检测并补升剩余 API Key 与 `custom-*` 凭据至 `v2`）**、**共享模式 Broker 离线或只读时拒绝升级（`blocked` / `broker-not-writable`，本地数据零改动）与授予写权限重试 / 切换内置存储后恢复升级**、`provider.kimi.deviceId` 升级前后原样保留、`dataVersion > 2` 高版本跳过、无 `cipher` 后桌面端补升、故障回滚与重试续跑。

验收：
- [ ] 使用旧版数据的 PolyQuota 与 GraphAgent 测试 profile 启动，窗口首先全屏展示升级进度条，进度总数等于业务库待更新条数与待升级凭据条数之和，逐条推进至 100% 后淡出进入首页，并生成 `data-version.json`（`businessDataVersion: 2`）；原有 `provider.kimi.deviceId` 保持不变。
- [ ] 升级完成后，GraphAgent 原有账号级模型配置、手工登记模型、自定义价卡引用、已保存测试模型与外部导入预置包均正常回读且可发起请求；PolyQuota 原有账号、历史用量快照与凭据刷新均正常工作。
- [ ] **跨产品接力验收**：共享 Broker 含 3 条旧订阅凭据（`codex`/`antigravity`/`glm`）与 3 条非订阅凭据（`gemini-api-key`/`deepseek-api-key`/`custom-*`）。先启动 PolyQuota，仅升级 3 条认识的订阅凭据并打标 `dataVersion = "2"`，其余 3 条保持 `v1` 不变；随后启动 GraphAgent，自动跳过已是 `v2` 的 3 条，仅以 `total = 3`（叠加本地业务项）升级剩余 3 条并打标 `dataVersion = "2"`；此后两产品重启均检测到 `total = 0` 直接进入首页。
- [ ] **共享 Broker 不可写拒绝升级验收**：共享存储模式下模拟 Broker 离线或客户端仅有只读权限，启动后直接报错进入 `blocked`（`broker-not-writable`）拒绝升级状态，本地数据库与 `data-version.json` 零改动；补齐写权限后点击「重试升级」或经桌面端受控流程切回内置存储后，可正常完成升级进入首页。
- [ ] 模拟本地数据库约束冲突或写盘失败时，本地事务与 JSON 备份完整回滚，`data-version.json` 保持未更新，覆盖层停留在失败态；模拟 Broker 第 2 条更新失败后重试，已升至 `v2` 的第 1 条自动跳过并成功完成剩余条目。
- [ ] 存在 `businessDataVersion > 2` 时阻断启动并给出明确版本提示；共享 Broker 含 `dataVersion = "3"` 记录时跳过改写不降级。

---

## 批次 4：全仓验证、打包与文档同步

### 阶段 E：回归验收、桌面打包与文档更新

依赖：阶段 D 完成。

步骤：
1. 执行全仓静态检查、测试与构建：`pnpm format:check`、`pnpm typecheck`、`pnpm test`、`pnpm build`。
2. 分别执行双产品桌面打包：`pnpm package:polyquota` 与 `pnpm package:graph-agent`，使用隔离旧数据夹具与共享 Broker 夹具对 Electron 打包产物与 Node/Web 入口执行端到端升级烟测。
3. 同步更新既有文档中已过时的示例标识与图标清单（`docs/common/core/provider/design.md`、`docs/common/core/provider/core-design.md`、`docs/common/core/provider/request-dispatch.md`、`docs/common/ui/design.md`）。
4. 整理未自动找到合规素材的缺失图标清单，在最终交付说明中列出待人工补放的文件名及落点路径。

验收：
- [ ] `pnpm format:check`、`pnpm typecheck`、`pnpm test`、`pnpm build` 全部通过。
- [ ] `pnpm package:polyquota` 与 `pnpm package:graph-agent` 均成功生成安装包，且单机与双产品接力升级烟测通过。
- [ ] 全仓无残留按旧 `providerId` 进行运行期业务判断的死分支（仅保留 `identity-migration.ts` 与读侧兼容边界）。
- [ ] 缺失图标清单明确列出每一项待人工补充的 `iconKey` 与目标文件名。
