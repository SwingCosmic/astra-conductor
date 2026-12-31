# GraphAgent 与共用 UI 交互优化实施与验收计划

本计划对应 [交互优化与数据结构调整设计](./design.md)，按依赖顺序分为四个批次：**批次 1 视觉规范、折叠过渡与细粒度 Loading（已完成）→ 批次 2 数据结构与契约解耦（已完成）→ 批次 3 供应商接入页与模型配置页交互重构（已完成）→ 批次 4 凭据独占向导、多主题适配与双端回归（已完成）**。

> [!NOTE]
> 批次 1–3 完成后，全仓已陆续交付 **12 套内置深浅色主题体系**（[主题系统设计](../../../common/ui/theme/design.md)）、**模型目录单份聚合与统一配置**（[模型目录适配设计](../../../common/core/provider/model-catalog-adaptation/design.md)）、**双产品一级「凭据管理」与「设置」导航统一**、**`StartupGate #recovery` 启动恢复层**以及**凭据组件 GitHub 账号授权复用（`releaseAuth`）**。批次 4 的任务与验收条目已全部基于上述最新基线更新。

```mermaid
flowchart LR
    B1["批次 1 · 已完成<br/>视觉 Token / 折叠过渡 / 基础原语"]
    B2["批次 2 · 已完成<br/>契约解耦 / 向导投影 / 用量过滤"]
    B3["批次 3 · 已完成<br/>供应商页与模型配置页重构"]
    BASE["前置已交付演进<br/>12 套深浅主题 / 一级导航<br/>StartupGate / releaseAuth"]
    B4["批次 4 · 已完成<br/>凭据独占向导 / 局部 Loading<br/>多主题与双端全量验收"]

    B1 --> B3
    B2 --> B3
    B1 --> B4
    B2 --> B4
    B3 --> B4
    BASE --> B4
```

---

## 批次 1：视觉规范、折叠过渡与细粒度 Loading 基础设施（已完成）

交付物已沉淀在 `packages/shared-ui` 与 `apps/graph-agent/ui/src/styles/`，后续颜色变量已统一收口至 [tokens.css](../../../../packages/shared-ui/src/theme/tokens.css) 与 12 套主题预设。

### 阶段 1A：紧凑桌面 Token 与按钮层级

1. 在 [tokens.css](../../../../packages/shared-ui/src/theme/tokens.css) 与 [共用样式](../../../../packages/shared-ui/src/styles/index.scss) 落地圆角（`4/6/8/10px`）、控件高度（`28/32/34px`）、语义表面层级与阴影 CSS 变量，收敛页面内边距、标题字阶、`.provider-mark`、`.account-avatar` 与按钮尺寸，提供 `.primary-action`、`.accent-action`、`.outline-action`、`.ghost-action` 与 `.icon-action-btn`（规范见 [设计第 1.2–1.3 节](./design.md#12-紧凑桌面工具-token-规范)）。
2. 同步收敛 [RichSelect.vue](../../../../packages/shared-ui/src/components/RichSelect.vue)、[ConfigField.vue](../../../../packages/shared-ui/src/components/ConfigField.vue)、[SegmentedControl.vue](../../../../packages/shared-ui/src/components/SegmentedControl.vue)、[TagToggleGroup.vue](../../../../packages/shared-ui/src/components/TagToggleGroup.vue) 及 [GraphAgent 样式表](../../../../apps/graph-agent/ui/src/styles/) 的高度、圆角与主题变量消费。
3. 在 [CredentialsPage.vue](../../../../packages/shared-ui/src/credentials/CredentialsPage.vue) 先期落地 `.input-with-action` 与 `.path-field`（批次 4 抽至共用样式供向导组件复用）。

### 阶段 1B：公共折叠组件、菜单原语与按钮 Loading

1. 实现并导出 [CollapsiblePanel.vue](../../../../packages/shared-ui/src/components/CollapsiblePanel.vue)（CSS Grid `0fr → 1fr` 过渡、键盘与 `prefers-reduced-motion` 支持）、[DropdownMenu.vue](../../../../packages/shared-ui/src/components/DropdownMenu.vue)，增强 [RichSelect.vue](../../../../packages/shared-ui/src/components/RichSelect.vue)。
2. 新增 `loader` 旋转图标与共用加载按钮组件 [ActionButton.vue](../../../../packages/shared-ui/src/components/ActionButton.vue)，支持 `:loading`、`:loading-label`、`minWidth` 与 `aria-busy`。
3. 全仓替换无过渡折叠区（`ProvidersPage`、`CustomProvidersPanel`、`CustomProviderEditor`、`ModelRequestRuleEditor`、`CatalogPanel`、`CatalogEvidence`、`ModelFactsPanel`、`RateCardEditor`、`ActivityPanel`；`ModelsPage` 预置数据包管理已升级为顶部 `FormDialog` 弹框）。

### 批次 1 验收

- [x] **控件等高与圆角一致**：常规表单行内 `input`、`select`、`RichSelect` 与标准按钮实测高度均为 `32px`、圆角 `6px`；账号行内文字按钮与图标按钮实测高度均为 `28px`，无高低错落。
- [x] **按钮层级与单焦点**：供应商行内「添加账号」改为 `.accent-action`，页面顶部仅主操作使用实心 `.primary-action`。
- [x] **折叠过渡与无障碍**：点击任意折叠面板，高度与透明度平滑过渡，箭头旋转同步；开启系统「减弱动态效果」后过渡时长为 `0ms`；键盘 `Enter` / `Space` 可正常切换且 `aria-expanded` 同步更新。
- [x] **组件测试**：已为 `CollapsiblePanel`、`ActionButton` 与 `DropdownMenu` 补充 Vitest 组件测试到 `packages/shared-ui/test/`，回归 PolyQuota UI 与 GraphAgent 测试全部通过。

---

## 批次 2：数据结构与契约解耦（已完成）

协议族目录、Gemini 接入、凭据向导投影 `status.wizard`、GitHub 发行包授权 `status.releaseAuth` 与 PolyQuota 用量准入过滤均已在 `contract`、`core` 与服务端全部就绪。

### 阶段 2A：模型目录与协议族解耦（已完成，后续由模型目录适配演进）

1. 完成 [model-endpoint.ts](../../../../packages/contract/src/common/dto/model-endpoint.ts) 与 `gemini`（`gemini-api-key`）内置供应商及 `gemini-generate-content` 协议接入。
2. 完成 Gemini `/v1beta/models` 发现解析及非 `chat` 端点模型池共享；后续在 [模型目录适配设计](../../../common/core/provider/model-catalog-adaptation/design.md) 进一步演进为账号级单份聚合目录（`AccountCatalogSummary`）与模型级统一配置（`model_configs`）。
3. 完成 `isCustom`、`authMethodLabel` 与 `parameterTemplate.fields.effort.choices` 下发，消除前端硬编码。

### 阶段 2B：凭据向导结构化投影（已完成）

1. 在 [credential-sharing.ts](../../../../packages/contract/src/common/dto/credential-sharing.ts) 新增 `CredentialWizardFlow`、`CredentialWizardStepCode`、`CredentialWizardProjection` 与 `CredentialReleaseAuthStatus`，扩展 `CredentialManagementStatus.wizard` 及 `operation.stepCode`。
2. 在 [credential-migration-service.ts](../../../../packages/core/src/credential-migration-service.ts) 的 `computeCredentialWizardProjection()` 中实现全状态推导（覆盖 `A`、`B1`、`B2`、`B3`、`C`、未确认交付、冲突、分歧、核对态、共享不可用与待清理态，见 [设计第 3.2 节](./design.md#32-状态机与向导步骤精确映射表)）。
3. Web 凭据服务返回 `wizard: null` 兼容投影。

### 阶段 2C：PolyQuota 供应商与账号用量能力过滤（已完成）

1. 在 [catalog.ts](../../../../packages/core/src/providers/catalog.ts) 投影 `capabilities` 与 `supportsSubscriptionUsage`。
2. 在 [provider-application-service.ts](../../../../packages/core/src/provider-application-service.ts) 与 [start-runtime.ts](../../../../apps/polyquota/src/server/runtime/start-runtime.ts) 启用订阅用量 offering 准入过滤。

### 批次 2 验收

- [x] **单协议族直接发现**：非 `chat` 端点不再阻塞目录发现，目录可脱离单一端点加载。
- [x] **多端点共享一次拉取**：同一账号多端点共享聚合目录（后续已升级为账号级单份聚合目录 `model_catalogs`）。
- [x] **Gemini 目录发现与供应商接入**：`gemini-generate-content` 与 `gemini-api-key` 目录发现及对话执行通过测试。
- [x] **PolyQuota 供应商准入过滤**：PolyQuota 隐藏并拒绝创建非订阅用量 offering 连接，共享库已有非用量记录不受破坏。
- [x] **向导投影全状态覆盖**：`computeCredentialWizardProjection()` 全状态单元测试通过。
- [x] **向后兼容**：既有契约与单元测试全部通过。

---

## 批次 3：供应商接入页与模型配置页交互重构（已完成）

### 阶段 3A：供应商接入页三段布局与局部 Loading

1. 重构 [ProvidersPage.vue](../../../../packages/shared-ui/src/providers/ProvidersPage.vue) 与 [CustomProvidersPanel.vue](../../../../apps/graph-agent/ui/src/components/custom-providers/CustomProvidersPanel.vue)，落地三段 Flex 布局、操作收纳 `DropdownMenu` 与按实体隔离的 `pendingAccountActions` / `pendingProviders`。
2. 调整 [CustomProviderEditor.vue](../../../../apps/graph-agent/ui/src/components/custom-providers/CustomProviderEditor.vue)，按协议族聚合根地址与族公共参数。

### 阶段 3B：模型配置页重构

1. 重构 [ModelsPage.vue](../../../../apps/graph-agent/ui/src/pages/ModelsPage.vue)、[CatalogPanel.vue](../../../../apps/graph-agent/ui/src/components/models/CatalogPanel.vue) 与 [ModelFactsPanel.vue](../../../../apps/graph-agent/ui/src/components/models/ModelFactsPanel.vue)（并在后续模型目录适配中升级为聚合目录 + 统一配置 + 预置数据弹框）。

### 批次 3 验收

- [x] **账号行对齐与操作不换行**：宽屏单行水平居中对齐，窄屏对齐身份文字起点换行，超过 4 个动作通过「⋯」菜单收纳并支持键盘操作。
- [x] **供应商页局部 Loading**：单账号操作仅锁定本行状态按钮并展示 Spinner，其余供应商与操作保持可用。
- [x] **模型列表直接加载与多端点配置**：选定供应商与账号后直接加载展示目录，右侧可按端点编辑与预览。
- [x] **多协议族切换与筛选**：多协议族账号支持按协议族筛选与独立视图切换。
- [x] **自定义供应商协议族表单**：同族仅展示 1 个 API 根地址输入框并正确保存。

---

## 批次 4：凭据独占向导、多主题适配与双端全量回归（已完成）

前置条件：批次 1、批次 2B、12 套深浅色主题体系、双产品一级「凭据管理」导航、`StartupGate #recovery` 与 `releaseAuth` 均已就绪；可交互 12 主题原型评审确认。

### 阶段 4A：凭据页模块拆分、局部 Loading 与样式 Token 化

1. **提取共用布局与危险按钮样式**：
   - 将 `.input-with-action` 与 `.path-field` 从 `CredentialsPage.vue` 提升至 [settings-card.scss](../../../../packages/shared-ui/src/styles/patterns/settings-card.scss)（或共用原语样式），在 [\_buttons.scss](../../../../packages/shared-ui/src/styles/_buttons.scss) 补充 `.danger-action`（基于 `--status-danger` 与 `--text-on-brand`，供冲突清空等高危确认使用）。
2. **拆分 [CredentialsPage.vue](../../../../packages/shared-ui/src/credentials/CredentialsPage.vue) 为协调容器与视图子组件**（置于 `packages/shared-ui/src/credentials/`）：
   - `CredentialsPage.vue`：状态加载、代次守卫、`service.subscribe()` 增量刷新、4 域局部 Loading（`scope:refresh` / `scope:component` / `scope:release-auth` / `scope:migration`）与概览 / 向导切换；移除已废弃的 `showBack` 返回设置入口，提供可选 `recovered` 事件供 `StartupGate #recovery` 联动。
   - `CredentialsOverview.vue`：顶部待续办横幅（消费 `status.wizard`）、当前存储状态摘要卡（2×2 指标格 + 同行路径条与变更目录）、按状态展示的向导入口卡、`CollapsiblePanel` 折叠脱敏账号清单，以及独立组件管理卡 `BrokerComponentCard.vue`（含官方发行包进度、本地包、安装与 API 状态、**完整保留 `.release-auth-row` GitHub 授权复用复选框 + `RichSelect`**，并以 `FormDialog` 取代卸载组件的 `window.confirm`）。
   - `CredentialWizardShell.vue`：四段流式 Flex + 粘性底栏骨架（顶部暂离栏 + 步骤进度胶囊 + 当前存储胶囊 + 可选取消按钮、横向 Stepper、中央任务卡 `max-width: 740px`、底部粘性操作栏），同时适配常规 `AppShell` 工作区与无侧栏的 `StartupGate #recovery` 容器。
   - `ExportWizardFlow.vue`、`ImportWizardFlow.vue`、`ReturnPrivateWizardFlow.vue` 与 `WebAdoptVaultFlow.vue`：按 [设计第 3.3 节](./design.md#33-四条路径的单步交互细节) 与 [界面文案规范](./design.md#35-界面文案规范面向普通用户) 实现全部步骤与内联冲突 / 预览过期 / 账号更新核对 / 核对态 / 清理收尾面板；**清除 `CredentialsPage.vue` 全部 4 处原生 `window.confirm`**（导出目标冲突、准备返回内置、卸载组件、未确认交付离开提示）。
3. **严格执行 12 套深浅色主题 Token 规范**：
   - 新增全部组件样式按 [设计第 3.6 节](./design.md#36-多主题12-套深浅色主题视觉与-token-绑定规范) 消费 `tokens.css` 语义变量（`--bg-*`、`--surface*`、`--border*`、`--text*`、`--brand-*`、`--status-*`、`--shadow-*`），零硬编码颜色字面量。

### 阶段 4B：双产品侧栏提醒角标与启动恢复层联动（可与 4A 并行收口）

1. 在 [AppShell.vue](../../../../packages/shared-ui/src/shell/AppShell.vue) 的 `NavigationItem` 新增可选 `badge?: "attention"` 与 `badgeTitle?: string` 字段，在导航按钮右侧渲染 `--status-warning` 提醒圆点并绑定无障碍提示。
2. 在 [GraphAgent App.vue](../../../../apps/graph-agent/ui/src/App.vue) 与 [PolyQuota App.vue](../../../../apps/polyquota/ui/src/App.vue) 中订阅 `service.credentials`（初始化读取 `getStatus()` + `subscribe()` 增量同步，卸载时取消订阅），将 `status.wizard?.requiresAttention` 与 `status.wizard?.summary` 透传至「凭据管理」一级导航项；移除传给 `CredentialsPage` 的旧 `:show-back="false"` 属性，并在 `StartupGate` 的 `#recovery` 槽接入 `recovered` 刷新联动。

### 阶段 4C：自动化测试、12 主题回归与文档收尾

1. 扩展 [management-pages.test.ts](../../../../packages/shared-ui/test/management-pages.test.ts) 及凭据向导专项测试，覆盖：
   - 概览页待续办横幅（`resumable === true` 与 `C 不可用 + rememberedKey` 仅重连态）、同行输入、4 域局部 Loading（验证点击「检查最新版本」或切换 `releaseAuth` 不锁迁移入口）与卸载 `FormDialog`；
   - 导出 4 步闭环（含内联 `export-target-conflict` 清空确认、Step 3 复制与暂离 `FormDialog` 确认、Step 4 分歧核对与核对态）；
   - 导入 4 步闭环（含输错密钥保留目录、预览 TTL 过期退回 Step 2、冲突账号高亮、B2 重启直达 Step 4）；
   - 返回内置 3 步闭环（含在线/离线快照选择、B3 续办、切回 A 后 `keyCleanupPending` 收尾与重试清理）；
   - Web 两步轻量接入流、`StartupGate #recovery` 挂载形态以及 `AppShell` 提醒角标渲染。
2. 补充多主题静态与对比度回归（确认 `packages/shared-ui/src/credentials/` 零硬编码色值，校验 12 套主题与双产品主色下的向导组件渲染正常）。
3. 运行全量质量门禁：`pnpm format:check`、`pnpm typecheck`、`pnpm test`、`pnpm build`；验证 GraphAgent Web / Electron 与 PolyQuota UI 回归无异常。
4. 批次 4 验收通过后，移除 [design.md](./design.md) 中的原型引用章节与临时原型文件。

### 批次 4 验收

- [x] **凭据页同行输入与 4 域局部 Loading**：所有目录输入行中，文本框与「选择目录」/「变更共享目录」按钮保持同行等高不换行；点击组件卡「检查最新版本」「下载并安装发行包」或切换「复用 GitHub 账号授权检查更新」时，仅锁定对应作用域并在触发控件展示加载反馈，顶部「重新检查」与迁移入口（非卸载场景）保持可用。
- [x] **GitHub 账号授权复用完整保留**：桌面端组件卡正常展示并保存 `status.releaseAuth` 复选框与 `RichSelect` 账号选择，无可用 GitHub 账号时正确禁用并给出占位说明，行为与 `setReleaseAuth` 契约一致。
- [x] **零原生 `window.confirm`**：导出目标冲突、准备返回内置快照、卸载组件、未确认迁移密钥交付暂离全部采用内联确认卡片或 `FormDialog`，源码中不再出现 `window.confirm`。
- [x] **导出向导闭环（A → B1 → C）**：按 4 步完成目录选择、发布校验、复制并确认迁移密钥交付、切换共享；注入 `export-target-conflict` 时卡片内联展示清空确认；在 Step 3 暂离或重启后，侧栏出现角标、概览页置顶续办横幅，一键直达 Step 3 并可恢复密钥交付。
- [x] **导入向导闭环（A → B2 → C）**：输错密钥原地重试且保留目录；预览过期自动退回 Step 2 并保留目录；存在同身份账号冲突时 Step 3 高亮展示脱敏冲突清单；进入 B2 后重启应用，点击续办横幅直接进入 Step 4 切换共享，无需重新输入密钥。
- [x] **返回内置向导闭环（C → B3 → A）**：在 Step 1 内联确认在线/离线备份来源与独立更新风险；进入 B3 后暂离或重启仍保持共享存储与密钥不删，通过横幅一键回到 Step 3；切换失败保留 B3 并恢复连接共享存储；切回 A 但注入删钥失败时，界面明确显示「已切回内置存储且可正常使用」并提供独立「重试清理旧密钥」。
- [x] **面向普通用户的清晰文案**：凭据概览、向导步骤、确认弹窗与错误提示全部遵循 [界面文案规范](./design.md#35-界面文案规范面向普通用户)，界面不出现 `A/B1/B2/B3/C`、`水位`、`接线`、`写屏障`、错误码或内部代码标识。
- [x] **双产品侧栏角标与 `StartupGate #recovery` 适配**：GraphAgent 与 PolyQuota 顶层「凭据管理」一级导航在 `status.wizard?.requiresAttention` 为真时均显示琥珀提醒角标与摘要提示；在 `StartupGate` 启动恢复层中打开凭据页与独占向导时布局无错位、不遮挡顶栏返回按钮，恢复后可顺利触发重新检查启动。
- [x] **Web 宿主适配**：GraphAgent Web 下不展示桌面三向导，通过两步轻量接入流完成共享目录接入/更换，同行输入与局部 Loading 生效。
- [x] **12 套深浅色主题与双产品主色全面适配**：在全部 12 套启用主题（6 浅色 + 6 深色）及 PolyQuota / GraphAgent 两个产品下，凭据概览页、待续办横幅、向导 Stepper、冲突/核对/清理卡片、脱敏表格、密钥展示框与侧栏角标均无硬编码颜色残留，文字与交互对比度清晰达标。
- [x] **安全与隐私红线**：离开向导、刷新页面或切换路由后，内存中 `inputKey` 与明文 `delivery` 清空；确认交付后普通状态查询与重试不再回显迁移密钥；所有预览、日志与报错仅含脱敏标识。
- [x] **双产品构建与全量回归**：`pnpm format:check`、`pnpm typecheck`、`pnpm test`、`pnpm build` 及两端 UI 回归测试全部通过。
