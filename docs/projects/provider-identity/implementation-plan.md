# 供应商标识重构与启动数据升级实施方案

设计依据：[供应商标识重构、图标分层与启动数据升级设计](./design.md)。全部标识映射、双轨版本控制、接口契约、状态机与视觉规范以主设计为准。两产品在升级前取得目录独占权的现行规则见[项目架构](../../../architecture.md#3-产品启动与交付)。
**当前状态**：已完成（阶段 A—D 全部交付并通过验收）。

## 阶段总览与依赖关系

```mermaid
flowchart LR
  A["阶段 A<br/>契约、标识映射与双轨版本基础"] --> B["阶段 B<br/>Core 供应商重构与 google 合并"]
  A --> C["阶段 C<br/>品牌图标、Shared UI 与模型页对齐"]
  B --> D["阶段 D<br/>窗口优先启动、双轨升级引擎与端到端回归"]
  C --> D
```

| 阶段 | 状态 | 主要交付 | 前置依赖 | 可并行项 |
| --- | --- | --- | --- | --- |
| 阶段 A | 已完成 | `contract/common` 供应商级 `iconKey` 与完整启动升级契约、`identity-migration.ts`、`data-version-store.ts` 及凭据 `dataVersion` 基础 | — | — |
| 阶段 B | 已完成 | `packages/core/src/providers/` 10 家内置供应商重构、`google` 合并、按 `offeringId` 索引刷新策略与订阅声明、GraphAgent 预置价卡同步 | 阶段 A | 与阶段 C 并行 |
| 阶段 C | 已完成 | 缺失品牌 SVG 补齐、`shared-ui` 双层图标解析、极简 `StartupGate` / `StartupUpgradeOverlay` 与 GraphAgent `ModelsPage` 对齐 | 阶段 A | 与阶段 B 并行 |
| 阶段 D | 已完成 | `core/startup` 升级与门控引擎、双产品升级适配器、四处宿主窗口优先启动改造、双端前端首屏初始化门控与回归验收 | 阶段 B、阶段 C | — |

---

## 阶段 A：公共契约、标识映射与双轨版本基础

依赖：无。

交付物与步骤：

1. 在 `packages/contract/src/common/dto/auth.ts` 与校验器中为 `PublicProviderDescriptor` 新增可选 slug 字段 `iconKey?: string`（见[设计 §2.1](./design.md#21-契约与目录扩展)）。
2. 在 `packages/contract/src/common/dto/startup-upgrade.ts`、`api.ts`、`service.ts` 与 `packages/shared-ui/src/services/slices/startup-upgrade.ts` 定义完整启动升级契约：`StartupUpgradePhase`（含 `initializing`）、`StartupUpgradeStatus`、`StartupUpgradeErrorCode`（含 `startup-init-failed`）、`GET /api/v1/startup/upgrade`、`POST /api/v1/startup/upgrade/retry`、`POST /api/v1/startup/exit` 及 SSE `startup-upgrade` 事件（见[设计 §4.3](./design.md#43-窗口优先启动与启动门控架构)）。
3. 在 `packages/core/src/providers/identity-migration.ts` 实现 `CURRENT_BUSINESS_DATA_VERSION = 2`、`CURRENT_CREDENTIAL_DATA_VERSION = 2`、`LEGACY_PROVIDER_ID_MAP`、`LEGACY_OFFERING_ID_MAP`（`claude -> claude-code`）、`canonicalizeProviderId`、`canonicalizeOfferingId` 与 `parseCredentialDataVersion`（见[设计 §4.4](./design.md#44-映射规则与全量升级明细)）。
4. 在 `packages/core/src/startup/data-version-store.ts` 实现 `<profileDir>/data-version.json` 的读取、空库初始化写入、原子落盘与高版本阻断校验（见[设计 §4.1](./design.md#41-轨道-1外层-json-业务库版本控制)）。
5. 在 `packages/core/src/models.ts`、`apps/graph-agent/src/platform/storage.ts` 与 `packages/core/src/shared-credential-service.ts` 中为私有与共享凭据补齐数据级 `dataVersion`（缺省视为 `1`，新写入固定写 `2`，共享侧校验 `metadata.dataVersion` 与 `payload.dataVersion` 一致，见[设计 §4.2 A](./design.md#a-版本号存储位置区分-revision-与-payloadformatversion)）。
6. 更新 `packages/core/src/credential-vault.ts` 的 `validateEnvelope`，允许 `canonicalizeProviderId(envelope.provider) === account.provider`，并在具备可用 `cipher` 时对 `dataVersion < 2` 或旧 `provider` 密文执行惰性重加密写回。

验收：

- [x] `PublicProviderDescriptor` 接受合法 slug 格式 `iconKey`，拒绝非法字符或超长键名；启动升级 DTO、路由与错误码校验完整。
- [x] `canonicalizeProviderId` 覆盖全部旧标识映射，`canonicalizeOfferingId("claude") === "claude-code"`；对新标识、`deepseek`、`compatible-api-key` 与 `custom-*` 原样返回。
- [x] `data-version-store.ts` 对空目录写入 `{ businessDataVersion: 2 }`，对缺失文件但存在旧库的目录返回 `1`，对 `businessDataVersion > 2` 抛版本不兼容错误。
- [x] 共享凭据编码写入 `metadata.dataVersion = "2"` 与 `payload.dataVersion = 2`；解码旧载荷默认识别为 `1`，双版本不一致时拒绝解析。
- [x] `CredentialVault.load()` 可解密旧 `provider: "codex"` 密文供 `openai` 账号使用并在具备 `cipher` 时写回 `dataVersion: 2`；无关伪造 `provider` 仍抛 `Credential ownership mismatch`。

---

## 阶段 B：Core 供应商重构与 `google` 合并

依赖：阶段 A。可与阶段 C 并行。

交付物与步骤：

1. 在 `packages/core/src/providers/types.ts` 与 `catalog.ts` 为 `ProviderDescriptor` 增加 `iconKey?: string`，补充校验并在 `toPublicProviderDescriptor` 中透出。
2. 按[设计 §1.2](./design.md#12-内置供应商重构对照表)重构 `packages/core/src/providers/` 下的 10 家内置供应商目录与声明，并在 `contributions.ts` 统一注册：
   - `openai`（`codex` + `openai-api-key`）、`anthropic`（`claude-code`）、`google`（合并 `antigravity` + `gemini-api-key` 及对应策略，见[设计 §1.3](./design.md#13-google-合并结构与-core-内部耦合收敛)）、`zai`、`xai`、`moonshot`（保持 `provider.kimi.deviceId` 不变）、`deepseek`、`github`、`opencode`、`compatible-api-key`。
3. 改造 `packages/core/src/providers/credential-reuse-policy.ts` 与 `packages/core/src/shared-credential-service.ts`，将刷新提前窗口与 `subscriptionClaims` 改为按 `offeringId` 索引，并显式映射到 vendored `getRefreshLeadMs` 上游键。
4. 更新 `apps/graph-agent/src/server/models/resolution.ts`（`matchesVendor` 优先按 `providerId === vendor` 匹配）与随包预置 `apps/graph-agent/resources/presets/model/families/openai.json`（`scope.providerId` 改为 `"openai"`），同步刷新 `manifest.json` 并更新 `packages/core/test/` 单测。

验收：

- [x] `ProviderRegistry` 构造期校验通过并注册 10 家内置供应商，其中 `google` 同时提供 `antigravity` 与 `gemini-api-key`，`anthropic` 暴露 `claude-code`，`zai` 暴露 `bigmodel-coding-plan` 与 `zai-coding-plan`。
- [x] PolyQuota `offeringFilter` 下，`google` 仅暴露 `antigravity`、`openai` 仅暴露 `codex`、`moonshot` 仅暴露 `kimi-code-*`，按量 API Key 接入点订阅用量请求数为 0。
- [x] `antigravity`、`codex`、`claude-code`、`grok-build`、`kimi-code-*` 的刷新提前量与 `subscriptionClaims` 均按 `offeringId` 命中。
- [x] 7 个原厂家族（`openai`、`anthropic`、`google`、`zai`、`xai`、`moonshot`、`deepseek`）直接按 `providerId` 命中 `matchesVendor`，随包预置校验通过。

---

## 阶段 C：品牌图标、Shared UI 与模型管理页对齐

依赖：阶段 A。可与阶段 B 并行。

交付物与步骤：

1. 在 `packages/shared-ui/src/assets/icon/` 补齐品牌 SVG（`anthropic`、`api-key`、`deepseek`、`gemini`、`github`、`google`、`moonshot`、`openai`、`opencode`、`xai`），并在 `packages/shared-ui/src/presentation.ts` 注册 `iconAssets`，实现 `resolveProviderIcon` 与 `resolveOfferingIcon`（见[设计 §2.1](./design.md#21-契约与目录扩展)、[§2.2](./design.md#22-图标资产盘点与补充清单)）。
2. 对齐 `apps/graph-agent/ui/src/pages/ModelsPage.vue`（见[设计 §3.1](./design.md#31-模型管理选择器规则)）：供应商与接入点下拉均按双层图标展示，多接入点供应商优先默认选中具备模型路由能力的接入点，纯订阅接入点标注「仅订阅用量」与明确空态说明。
3. 核对并同步 `packages/shared-ui/src/providers/ProvidersPage.vue`、`apps/polyquota/ui/src/fixtures/demo-snapshot.ts` 及相关 UI 单元测试。
4. 在 `packages/shared-ui/src/startup/` 实现共用极简无卡片画布组件 `StartupUpgradeOverlay.vue` 与门控容器 `StartupGate.vue`（见[设计 §5.1](./design.md#51-前端状态转换与视觉规范)）：
   - `initializing` / `hydrating` 期居中展示应用图标与 indeterminate 进度条；
   - 命中升级时在进度条上方展开说明，轨道切为确定进度并在下方显示步骤说明与 `已更新 X / N 条 · P%`；
   - `blocked` / `failed` 时在下方展开错误详情及重试、桌面端切回内置存储、退出应用操作；
   - `StartupGate` 通过异步 `prepare` 钩子在后端就绪后完成前端首屏初始化再挂载主应用并淡出，遵循 `prefers-reduced-motion` 与进度条 ARIA 规范。

验收：

- [x] GraphAgent 模型管理页中，`Google` 下拉显示 `Google` 图标，接入点显示 `Gemini API`（默认选中）与 `Antigravity`（「仅订阅用量」）；`智谱 / Z.ai` 分别显示 `BigModel` 与 `Z.ai` 独立图标。
- [x] 缺失资产的 `iconKey` 降级为 `ProviderMark` 首字符占位，不借用子接入点或其他供应商图标。
- [x] `StartupUpgradeOverlay` 与 `StartupGate` 覆盖常规极简 Splash、确定进度升级、350ms 完成保持与 400ms / 240ms 淡出、`prefers-reduced-motion` 降级、`blocked`（桌面端显示切回内置存储，Web 端隐藏）及后端/`prepare` 失败重试行为。

---

## 阶段 D：窗口优先启动、双轨升级引擎与端到端回归

依赖：阶段 B、阶段 C。

交付物与步骤：

1. 在 `packages/core/src/startup/` 实现通用升级与启动门控基础设施：
   - `upgrade-runner.ts`：两轨合并计数（`businessItems + credentialItems`）、升级前备份与 `manifest.json` 校验和、30ms 节流进度上报、本地事务原子提交与备份回滚、Broker 单条幂等续跑；
   - `gate-controller.ts` 与 `recovery-app.ts`：可热切换 Hono 门控中间件，开放启动状态/重试/退出、SSE `startup-upgrade` 与 `blocked` + `broker-not-writable` 桌面受限“返回内置存储”子路由；其余业务接口在初始化期返回 `503 startup-initializing`、升级/异常期返回 `503 upgrade-in-progress`，业务运行时激活后原子切换至完整路由；
   - `shared-credential-upgrader.ts` 与 `migration-state-upgrader.ts`：共享 Broker 写权限前置门禁（不可写则直接进入 `blocked` 且本地零改动）、按产品识别范围分段接力升级（含旧 v1 转 v3、跳过未知与 `dataVersion >= 2` 记录）、运行期 `adopt` 补升与拦截、`sharedAccountIdentityKey` 双键查重。
2. 实现双产品升级适配器：
   - `apps/polyquota/src/server/startup/polyquota-upgrader.ts`：升级 `polyquota.db`、全部 `shared-business.*.db`、`migration-state.json` 及私有 `credentials` 密文（无 `cipher` 时记录 `pendingPrivateCredentialUpgrade: true`，保持 `provider.kimi.deviceId` 不变），写回 `data-version.json`（见[设计 §4.4 A](./design.md#a-polyquota-升级范围)）；
   - `apps/graph-agent/src/server/startup/graph-agent-upgrader.ts`：升级 `graph-agent.sqlite3`（含 `account_identity`、`manualBinding.revision`、`model_rate_cards`、`model_catalogs`、`model_packs`、`model_state`、`business_cache`）、`app-settings.json`、`migration-state.json` 及 `private-business.json`（外层与密文 `dataVersion = 2`），写回 `data-version.json`（见[设计 §4.4 B](./design.md#b-graphagent-升级范围)）。
3. 改造双产品四处宿主入口为窗口优先架构并接入前端首屏初始化门控（见[设计 §4.3](./design.md#43-窗口优先启动与启动门控架构)）：
   - PolyQuota Electron（`apps/polyquota/src/platform/electron/main.ts`）与 GraphAgent Electron（`apps/graph-agent/src/platform/electron/main.ts`）：出窗前仅保留单实例锁、Profile 锁、热切换协议处理器与 CSP，建窗后异步执行代理配置（无代理环境变量时跳过系统代理设置）、安全存储检测、Phase 0 探测、数据升级与运行时启动，PolyQuota 将托盘与单次 `applyQuotaChrome()` 延后至运行时激活后执行；
   - PolyQuota / GraphAgent Node 宿主（`start-server.ts`）：先挂载启动门控并监听 HTTP 端口，后台异步初始化并热切换完整业务路由，返回句柄暴露 `ready: Promise<void>`；
   - 双产品前端（`main.ts`、`App.vue`）：移除提前执行的 `hydrateTheme()`，接入 `StartupGate` 并在 `prepare` 钩子内完成主题水合、能力/SSE 与首屏快照加载。
4. 在 `packages/core/test/startup-upgrade-gate.test.ts`、`apps/polyquota/test/startup-upgrade.test.ts`、`apps/graph-agent/test/platform/startup-upgrade.test.ts` 与 `packages/shared-ui/test/startup-upgrade.test.ts` 补齐自动化回归，并完成全仓格式、类型、单测、构建与双产品桌面打包验证。

验收：

- [x] 窗口优先启动下，PolyQuota 与 GraphAgent 桌面端建窗不阻塞于代理配置、运行时装配或 Broker 验签；初始化与前端 `prepare` 期间展示极简 Splash，完成后平滑淡出进入已填充数据的主界面，无空壳或主题闪烁。
- [x] 旧版 profile 启动命中升级时，上方展开升级说明并切换为确定进度与 `已更新 X / N 条 · P%`，完成后写入 `data-version.json`（`businessDataVersion: 2`）且保留 `provider.kimi.deviceId`；GraphAgent 账号级模型配置、手工绑定、价卡引用、已保存测试模型与外部导入预置包，以及 PolyQuota 账号、历史快照、托盘与凭据刷新均正常工作。
- [x] 跨产品接力升级：PolyQuota 先升级其认识的旧订阅凭据至 `v2` 且保持 API Key / `custom-*` 为 `v1`；GraphAgent 随后启动跳过已是 `v2` 的记录并补升剩余凭据至 `v2`；此后两产品重启均 `total = 0` 直通首页。
- [x] 共享模式 Broker 离线或只读时直接进入 `blocked`（`broker-not-writable`）且本地数据零改动，恢复写权限重试或桌面端受控切回内置存储后可完成升级；本地写盘/约束异常时完整回滚并支持重试，Broker 中断重试跳过已完成条目；前端 `prepare` 失败时展开错误与重试且不暴露空壳主界面。
- [x] `businessDataVersion > 2` 阻断启动并给出版本提示；共享 Broker `dataVersion > 2` 记录跳过改写不降级。
- [x] 工作区 `pnpm format:check`、`pnpm typecheck`、`pnpm test`、`pnpm build` 与双产品桌面打包均通过。
