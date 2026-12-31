# GraphAgent 与共用 UI 交互优化及数据结构调整设计

本文承接 [模型配置 UI 实施方案](../model-configuration/ui-implementation-plan.md) 首轮界面重构后的交互与结构优化需求，覆盖视觉密度与控件体系、供应商页与凭据页交互、凭据迁移独占向导以及配套数据结构调整。涉及 `packages/shared-ui` 的规则同时作用于 GraphAgent 与 PolyQuota，涉及 `packages/contract`、`packages/core` 与 `apps/graph-agent` 的契约调整遵循 [项目架构](../../../architecture.md) 与 [前端服务契约](../../design/frontend-contract.md)。

分批交付顺序与验收条件见 [实施与验收计划](./implementation-plan.md)。

## 当前实施基线

本专项的**批次 1（视觉密度、折叠过渡与基础组件）、批次 2（数据结构解耦与向导投影）、批次 3（供应商页与模型配置页重构）与批次 4（凭据管理页重构、凭据独占向导、细粒度 Loading 与侧栏提醒角标）均已交付**。以下列出四项跨页面演进与现行约束：

| 演进方向 | 现行实现与权威文档 | 对本设计及批次 4 的约束 |
| --- | --- | --- |
| **12 套深浅色主题与统一 Token** | [主题系统设计](../../../common/ui/theme/design.md)、[tokens.css](../../../../packages/shared-ui/src/theme/tokens.css) 与 `packages/shared-ui/src/theme/presets/`（6 浅色 + 6 深色，其中 `default-light` / `default-dark` 按 `data-product` 切换 PolyQuota 蓝与 GraphAgent 紫） | 样式作用域位于 `<html>` 根节点；组件样式一律引用语义 CSS Token，禁止硬编码颜色字面量。批次 4 的向导、状态横幅、冲突卡片、核对面板与原型必须完整适配 12 套深浅色主题与双产品主色。 |
| **样式模块化与一级导航统一** | [共用样式](../../../../packages/shared-ui/src/styles/index.scss)（`_base` / `_layout` / `_buttons` / `_primitives` 与 `patterns/`）；GraphAgent 侧栏为 5 项（对话、模型配置、供应商、凭据管理、设置），PolyQuota 侧栏为 4 项（用量、供应商、凭据管理、设置），底部均含 `ThemeQuickSwitch` | 两端均已将「凭据管理」设为一级导航并移除了 PolyQuota 设置页内的凭据子视图。批次 4 直接移除 `CredentialsPage` 的 `showBack` 返回设置入口，并为 `AppShell` 的「凭据管理」项接入待续办提醒角标。 |
| **启动恢复层与 GitHub 发行包授权** | [StartupGate.vue](../../../../packages/shared-ui/src/startup/StartupGate.vue) 通过 `#recovery` 插槽挂载 `CredentialsPage`；[CredentialsPage.vue](../../../../packages/shared-ui/src/credentials/CredentialsPage.vue) 已支持 `status.releaseAuth`（复用 GitHub 账号授权检查组件更新） | 独占向导不得依赖 `position: fixed; left: 190px` 假定外层必有侧栏，必须采用容器内流式 Flex + 粘性底栏布局以同时适配常规工作区与 `StartupGate #recovery` 遮罩；重构组件管理卡时完整保留并纳入 `releaseAuth` 的局部 Loading。 |
| **模型目录解耦再演进** | [模型目录适配设计](../../../common/core/provider/model-catalog-adaptation/design.md)（已交付）与 [正式 Chat 模式升级](../../test-chat-selection/design.md) | 批次 2/3 引入的 `FamilyCatalogView` 已进一步演进为账号级单份聚合目录（`AccountCatalogSummary`）与模型级统一配置（`model_configs`）；模型页预置包栏已改为顶部「预置模型数据」弹框。 |

---

## 1. 视觉密度、控件尺度、层级对比与折叠过渡

### 1.1 现状与已落地范围

批次 1 已完成全仓控件尺度收敛、单一焦点按钮层级、折叠面板平滑过渡及模块化样式拆分；随后主题系统将所有颜色值迁入 `tokens.css` 与 12 套主题预设。当前仅 `CredentialsPage.vue` 仍停留在旧版单文件长表单与全局 `busy` 形态，将在批次 4 对齐以下全部规范。

### 1.2 紧凑桌面工具 Token 规范

布局与控件尺度静态变量以及全部配色语义 Token 统一定义在 [tokens.css](../../../../packages/shared-ui/src/theme/tokens.css) 的 `:root` 与主题预设中，作用于 `document.documentElement`（`data-product`、`data-color-scheme`、`data-theme`）；[共用样式](../../../../packages/shared-ui/src/styles/index.scss)、[GraphAgent 样式变量](../../../../apps/graph-agent/ui/src/styles/_mixins.scss) 与 [PolyQuota 样式表](../../../../apps/polyquota/ui/src/styles/index.scss) 共同消费同一套 CSS 变量。详细配色映射与 12 套主题清单见 [主题系统设计](../../../common/ui/theme/design.md#3-design-token-css-变量规范)。

| 维度 | Token 定义 | 目标值 / 语义 | 适用范围 |
| --- | --- | --- | --- |
| 圆角 | `--radius-xs` | `4px` | 状态徽章、来源短签、行内 `code`、状态机步骤胶囊 |
| 圆角 | `--radius-sm` | `6px` | 输入框、原生 `select`、按钮、`RichSelect` 触发器、分段控件、标签芯片、只读路径条 |
| 圆角 | `--radius-md` | `8px` | 常规卡片、折叠面板、下拉浮层、账号列表容器、内嵌表单区、待续办横幅 |
| 圆角 | `--radius-lg` | `10px` | 模态框（`FormDialog` / `AuthDialog`）、测试对话主面板、向导中央任务卡 |
| 控件高度 | `--control-h-sm` | `28px` | 账号行内按钮、图标操作按钮（`28×28`）、表格与筛选区紧凑控件 |
| 控件高度 | `--control-h-md` | `32px` | 常规表单输入框、原生 `select`、`RichSelect` 触发器、标准按钮、路径输入条 |
| 控件高度 | `--control-h-lg` | `34px` | 向导底栏主操作按钮、空状态主 CTA |
| 表面层级 | `--bg-canvas` / `--bg-sidebar` / `--surface` / `--surface-subtle` / `--surface-soft` | 随 12 套主题动态切换（L0 画布 / 侧栏 / L1 主卡 / L2 次级头与只读条 / L3 胶囊与代码块） | 严禁使用 `#fff`、`#f4f6fa` 等字面量；深色主题依靠明度差与实色边框区分层级 |
| 边框与阴影 | `--border` / `--border-subtle` / `--border-faint` / `--border-control` / `--shadow-card` | 随主题与明暗极性切换 | 卡片边界、内部横线、表单控件描边与海拔阴影 |
| 品牌强调 | `--brand-accent` / `--brand-hover` / `--brand-text` / `--brand-selected` / `--brand-soft` / `--brand-border` / `--text-on-brand` | 按钮填充与浅/暗底文字职责分离 | `--brand-hover` 仅用于实心按钮悬停填充；浅底与暗底品牌文字一律使用 `--brand-text` |
| 状态语义 | `--status-{success,warning,danger,info,neutral}` 及 `-fg` / `-bg` / `-border`（Danger 另含 `-emphasis`） | 12 套主题逐一校核 WCAG AA 对比度 | 状态胶囊、待续办横幅、冲突告警、核对面板、清理提示、侧栏角标 |

字阶与留白规则：

- `.content-page` 内边距为 `24px 28px 36px`（`< 720px` 时为 `22px 14px 32px`）；页面主标题 `h1` 为 `22px`（`font-weight: 680; line-height: 1.25`），副标题 `13px`，卡片标题 `14.5px`，分节标题 `13.5px`，字段标签 `12.5px`。
- `.provider-mark` 为 `34px × 34px`、`border-radius: var(--radius-md)`（内部图标 `20–22px`，深浅适配遵循 `BrandGlyph` 与 `IconAssetMeta`）；`.account-avatar` 为 `26px × 26px`。
- `RichSelect`、`ConfigField`、`.graph-field` 与凭据管理页内所有常规输入框与按钮统一 `height: var(--control-h-md)`（`32px`；多行 `textarea` 为 `line-height: 1.5; padding: 6px 10px`），确保同行输入框与按钮严格齐平。
- 数值展示（记录条数、修订号、版本号、金额、token 上限、步骤序号）统一开启 `font-variant-numeric: tabular-nums`（公共类 `.tabular-nums`）。

### 1.3 按钮主次与色彩权重规则

每个可视工作区遵守单一焦点原则，样式统一定义在 [\_buttons.scss](../../../../packages/shared-ui/src/styles/_buttons.scss) 并由 [ActionButton.vue](../../../../packages/shared-ui/src/components/ActionButton.vue) 封装：

| 按钮层级 | CSS 类名 / `ActionButton` `variant` | 视觉样式（语义 Token） | 使用限制 |
| --- | --- | --- | --- |
| 主操作（Primary） | `.primary-action` / `primary` | 背景 `--brand-accent`（悬停 `--brand-hover`）+ `--text-on-brand` 文字 | 每页 / 每模态框 / 每向导步最多 **1 个** 主 CTA（如「创建自定义供应商」「继续导出向导 →」「进入下一步」）。列表行内禁止重复放置实心主按钮。 |
| 强调次操作（Tinted） | `.accent-action` / `accent` | `--brand-soft` 底色 + `--brand-border` 描边 + `--brand-text` 文字（悬停 `--brand-selected`） | 高频业务入口（如账号行「模型配置 →」、单行「添加账号」、复制迁移密钥），视觉权重高于普通描边且弱于页面主 CTA。 |
| 次级操作（Outline） | `.outline-action` / `outline` | `--surface` 底色 + `--border-control` 描边 + `--text-primary` 文字（悬停 `--surface-subtle` / `--border-control-hover`） | 辅助工具动作（如「重新检查」「选择目录」「暂离返回概览」「更新内置快照」）。 |
| 低频 / 图标操作 | `.ghost-action` / `.icon-action-btn`（`ghost` / `icon`） | `28×28` 图标按钮或无边框文字按钮 | 编辑、刷新、删除、收起/展开、恢复继承；危险操作配合 `.danger-text`（`--status-danger-fg`），悬停显示 `--status-danger-bg` 与 `--status-danger-emphasis`。 |
| 危险确认主操作 | `.danger-action`（批次 4 向导冲突清空等高危动作） | `--status-danger` 实心底 + `--text-on-brand` 文字（配合必选风险确认复选框方可启用） | 仅用于不可逆数据清空（如「清空目标并重新导出」），严禁与页面主 CTA 同屏竞争。 |

### 1.4 统一折叠面板组件与过渡规范（已交付）

公共组件 [CollapsiblePanel.vue](../../../../packages/shared-ui/src/components/CollapsiblePanel.vue) 已替代全仓无过渡 `v-if` 折叠块与原生 `<details>`：

- **组件接口**：Props 支持 `open?: boolean`（受控）、`defaultOpen?: boolean`、`title?: string`、`summary?: string`、`variant?: "card" | "subtle" | "inline" | "plain"`、`disabled?: boolean`、`lazy?: boolean`、`headerClass?: string`、`bodyClass?: string`；Slots 支持 `#header`、`#title`、`#default`；Events 为 `update:open`。
- **过渡与无障碍**：内容区采用 CSS Grid 行轨道动画（`grid-template-rows: 0fr → 1fr` 与 `opacity` 联动，`min-height: 0; overflow: hidden`），展开箭头复用 `ChevronIcon`（`180ms ease`），暴露 `aria-expanded` / `aria-controls` / `role="region"` / `aria-labelledby`，并遵循 `prefers-reduced-motion: reduce`。
- **全仓落地状态**：`ProvidersPage.vue`、`CustomProvidersPanel.vue`、`CustomProviderEditor.vue`、`ModelRequestRuleEditor.vue`、`CatalogPanel.vue`、`CatalogEvidence.vue`、`ModelFactsPanel.vue`、`RateCardEditor.vue` 与 `ActivityPanel.vue` 均已完成替换；`ModelsPage.vue` 的预置数据包管理已升级为顶部「预置模型数据」弹框（`FormDialog`）。批次 4 的凭据概览页将复用 `CollapsiblePanel` 折叠「共享库脱敏账号清单」。

---

## 2. 凭据页与供应商页布局修正及细粒度 Loading 机制

### 2.1 凭据管理页同行输入组合与单行路径条

- **现状**：[CredentialsPage.vue](../../../../packages/shared-ui/src/credentials/CredentialsPage.vue) 已局部实现 `.input-with-action`（`grid-template-columns: minmax(0, 1fr) auto; gap: 8px; align-items: center`）与单行只读路径条 `.path-field`（`height: var(--control-h-md)`、等宽字体、单行省略 + `title` 悬浮全文）。
- **批次 4 收口**：将 `.input-with-action` 与 `.path-field` 提升至共用样式（[patterns/settings-card.scss](../../../../packages/shared-ui/src/styles/patterns/settings-card.scss) 或 `_primitives.scss`），供 `CredentialsOverview`、三条桌面向导及 `WebAdoptVaultFlow` 共同复用；容器宽度 `< 520px` 时切换单列堆叠且按钮左对齐（`justify-self: start`）。

### 2.2 分层细粒度 Loading 与非阻塞状态反馈

`ProvidersPage.vue` 与 `CustomProvidersPanel.vue` 已在批次 3 完成按实体隔离的 `pendingAccountActions` / `pendingProviders` 局部 Loading 并接入 [ActionButton.vue](../../../../packages/shared-ui/src/components/ActionButton.vue)。**批次 4 将彻底替换 `CredentialsPage.vue` 中残留的单一全局 `busy = ref(false)`**：

1. **按钮内 Loading 规范**：统一使用 `ActionButton` 的 `:loading` 与 `:loading-label`（内部渲染 `<AppIcon name="loader" class="is-spinning" />`，设置 `aria-busy="true"` 与 `disabled`，并按需指定 `min-width` 防止同行抖动）。
2. **冲突域锁定矩阵**：

| 页面 | 冲突域 Key | 触发动作示例 | 锁定范围 | 保持可用的交互 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 供应商接入页 | `account:<accountId>` | 刷新令牌、启用/停用、删除账号、变更绑定 | 仅锁定该账号行内状态变更按钮，仅触发按钮展示 Spinner | 其他账号行、供应商展开/收起、非删除中「模型配置 →」 | 已交付 |
| 供应商接入页 | `provider:<providerId>` | 查询删除引用、删除自定义供应商 | 仅锁定该供应商卡片的编辑/删除按钮 | 其他供应商卡片、内置供应商列表、展开/收起 | 已交付 |
| 凭据管理页 | `scope:refresh` | 顶部「重新检查」 | 仅在「重新检查」按钮展示 Spinner 并防重入 | 已有只读状态、折叠面板、向导切换 | 批次 4 |
| 凭据管理页 | `scope:component` | 检查最新版本、下载并安装发行包、安装已缓存发行包、安装本地包、卸载组件 | 仅锁定「凭据服务组件」卡片内的组件操作按钮（下载/安装期间通过进度文案显示百分比） | 顶部「重新检查」、上方存储状态与向导入口（卸载中除外） | 批次 4 |
| 凭据管理页 | `scope:release-auth` | 切换「复用 GitHub 账号授权检查更新」开关、更换授权 GitHub 账号（`setReleaseAuth`） | 仅锁定 `.release-auth-row` 内的复选框与 `RichSelect`，状态提示内联显示 | 上方存储状态、向导入口、其余只读信息与折叠面板 | 批次 4 |
| 凭据管理页 | `scope:migration` | 导出发布、清空目标、验证密钥、确认导入、迁移到共享、准备快照、切换到内置、变更共享目录、重试清理、Web `adoptVault` | 仅锁定当前向导主操作及与后端写屏障冲突的写操作（`status.frozen === true` 时由后端 `capabilities` 同步禁用） | 「暂离返回概览」（非临界提交瞬态）、查看脱敏账号、复制密钥、切换非冲突页面 | 批次 4 |

- **SSE 刷新与局部 Loading 协作**：局部请求进行中收到 `service.subscribe` 推送时，不清空非冲突域的表单草稿或向导内当前输入；仅按最新快照更新对应实体状态，请求完成后精确释放该域锁（`pendingScopes.delete(scope)`），并按 `instanceId / vaultDirectory / storageVersion` 代次守卫丢弃过期响应。

### 2.3 供应商接入页三段 Flex 布局与账号行对齐（已交付）

`ProvidersPage.vue` 与 `CustomProvidersPanel.vue` 已完成三段式 Flex 布局重构（共用样式沉淀于 [provider-list.scss](../../../../packages/shared-ui/src/styles/patterns/provider-list.scss)）：供应商卡片头部左侧身份块 + 右侧固定操作组与贴右展开箭头，行内「添加账号」使用 `.accent-action`；账号行统一为左段身份区 + 中段元数据区（认证方式芯片 + `.status-pill`）+ 右段 `.account-row-actions`（所有内置按钮与 `#account-actions` 统一收纳，超过 4 个动作自动通过 `DropdownMenu`「⋯」菜单收纳）；`< 900px` 窄屏自动左对齐身份文字起点换行。

---

## 3. 凭据导入／导出／切回独占窗口向导设计（批次 4 核心交付）

### 3.1 设计目标、双视图结构与多宿主适配

[凭据状态机规范](../../../common/core/credential-sharing/state-machine.md) 包含 5 个已提交状态（`A`、`B1`、`B2`、`B3`、`C`）、3 条桌面主路径（导出、导入、显式返回内置）、密钥交付、快照分歧核对、写屏障与旧密钥清理。现行 [CredentialsPage.vue](../../../../packages/shared-ui/src/credentials/CredentialsPage.vue) 将全部表单、预览、交付框、状态行与组件安装平铺在单页，且残留 4 处原生 `window.confirm`。

批次 4 将凭据管理重构为**双视图结构**并同时适配全部四种宿主上下文：

1. **凭据存储概览页（默认视图 `CredentialsOverview.vue`）**：
   - 顶部操作栏：页面标题、副标题与独立作用域的「重新检查」`ActionButton`（不再渲染旧版 `返回设置` 按钮，移除 `showBack` prop）。
   - **待续办流程横幅（Resume Banner）**：当 `status.wizard?.requiresAttention` 为真时固定置顶；`resumable === true` 时提供唯一主 CTA 一键直达断点步骤，`resumable === false`（如状态 `C` 共享暂不可用且主密钥已记住）时提供「重试连接」主动作。
   - **当前存储状态摘要卡**：卡片头左列标题 + 状态机徽章、右列「实际生效后端」状态胶囊；卡片体为 2×2 紧凑指标格（所选凭据存储、共享版本与条数、本端共享主密钥、迁移密钥交付 / 已验证快照），底部附同行路径条 `.path-field`（桌面已绑定时同行提供「变更共享目录」按钮）。
   - **凭据共享向导入口区**：按后端状态与能力展示合法入口卡片（状态 `A` 空闲时并列「导出到共享存储」「从共享库导入」；状态 `B1/B2/B3` 挂起时高亮对应续办入口并明确禁用的互斥入口原因；状态 `C` 时提供「返回内置加密存储」入口及离线/断连恢复动作）。
   - **共享库脱敏账号清单**：复用 `CollapsiblePanel`（默认折叠，头部展示脱敏账号数量，展开展示供应商、脱敏标识与修订号）。
   - **凭据服务组件卡（独立作用域 `scope:component` + `scope:release-auth`）**：
     - 展示安装状态徽章、官方发行包（GitHub · Windows x64 · 最新兼容版 / 已缓存版 / 下载校验进度）、本地安装包状态与 `.path-field` 路径、组件安装版本与目录、API 能力对比与服务运行状态。
     - 组件操作行使用 `ActionButton`（检查最新版本、下载并安装发行包、安装已缓存发行包、安装/重装本地包、卸载组件）；**卸载组件移除 `window.confirm`**，改为共用 `FormDialog` 危险确认弹窗。
     - **完整保留「复用 GitHub 账号授权检查更新」行（`.release-auth-row`）**：桌面端且 `status.downloadState !== "not-configured" && status.releaseAuth` 时渲染复选框 + `RichSelect` 选择未停用 GitHub 账号，绑定 `scope:release-auth` 局部状态，不触发全局置灰。
2. **独占内容区向导（`CredentialWizardShell.vue`）**：
   - 启动或续办任一多步骤流程后，向导接管当前容器的工作区（隐藏概览卡与组件管理卡，保留常规模式下的左侧主导航以便随时暂离），由**顶部向导栏 + 横向步骤条 + 中央单步任务卡（`max-width: 740px`）+ 底部粘性操作栏**四段骨架组成。
3. **四种宿主上下文布局约束**：

| 宿主上下文 | 外层容器 | 导航与主题 | 向导布局行为 |
| --- | --- | --- | --- |
| **GraphAgent 桌面端** | `AppShell`（左侧 `190px` 侧栏：对话 / 模型配置 / 供应商 / 凭据管理 / 设置 + 底部 `ThemeQuickSwitch`） | 侧栏「凭据管理」显示提醒角标；主题通过 `ThemeQuickSwitch` 或设置页切换 | 向导作为 `.main-panel` 内流式全高容器（`min-height: 100vh; display: flex; flex-direction: column`），顶部栏与底栏使用 `position: sticky`（`top: 0` / `bottom: 0`），不写死 `left: 190px` |
| **PolyQuota 桌面端** | `AppShell`（左侧 `190px` 侧栏：用量 / 供应商 / 凭据管理 / 设置 + 底部 `ThemeQuickSwitch`） | 与 GraphAgent 共用同一套一级「凭据管理」导航与提醒角标 | 与 GraphAgent 完全一致；在 `default-light` / `default-dark` 下自动呈现 PolyQuota 蓝主色，在其余 10 套主题下自动呈现主题主色 |
| **`StartupGate #recovery` 恢复层** | `.startup-recovery-body`（无外层侧栏，宽度上限 `860px`，外层已有「返回升级提示」顶栏） | 无侧栏，继承 `<html>` 当前已初始化主题 | 流式 Flex + 容器内 `sticky` 骨架自适应无侧栏窄容器，不会出现固定定位遮挡「返回升级提示」按钮；恢复完成后支持通过 `StartupGate` 提供的 `refresh` 回调重新检查启动状态 |
| **GraphAgent Web 宿主** | `AppShell`（`migrationState === null` 且 `role === "receiver"`） | 无私有内置库与桌面三向导 | 概览页隐藏桌面三向导，直接提供「接入共享目录 / 更换共享目录」两步轻量接入流（`WebAdoptVaultFlow.vue`） |

```mermaid
flowchart TD
    Overview["凭据管理概览页<br/>(续办横幅 + 状态摘要 + 合法入口 + 脱敏账号 + 组件卡/GitHub授权)"]

    Overview -->|"状态 A：导出到共享库<br/>或 B1 / 未完成导出续办"| ExportWiz["导出独占向导 (4 步)<br/>1.选目录 → 2.发布校验/冲突处理 → 3.交付密钥 → 4.切换共享"]
    Overview -->|"状态 A：从共享库导入<br/>或 B2 / 未完成导入 / 重新验钥续办"| ImportWiz["导入独占向导 (4 步)<br/>1.选目录 → 2.验密钥 → 3.预览与冲突核对 → 4.切换共享"]
    Overview -->|"状态 C：返回内置存储<br/>或 B3 / 清理收尾续办"| ReturnWiz["返回内置独占向导 (3 步)<br/>1.确认快照来源与风险 → 2.写入校验(B3) → 3.切换与清理(A)"]
    Overview -->|"GraphAgent Web<br/>(migrationState === null)"| WebAdopt["Web 轻量接入流 (2 步)<br/>1.选择已授权目录与客户端身份 → 2.核验 broker 接入"]

    ExportWiz -->|"暂离 / 切页 / 重启<br/>(保留持久 B1 或 operation)"| Overview
    ImportWiz -->|"暂离 / 切页 / 重启<br/>(保留持久 B2 或目录上下文)"| Overview
    ReturnWiz -->|"暂离 / 切页 / 重启<br/>(保留持久 B3 快照与共享密钥)"| Overview

    ExportWiz -->|"Step 4 成功 (C)"| Overview
    ImportWiz -->|"Step 4 成功 (C)"| Overview
    ReturnWiz -->|"Step 3 成功 (A)"| Overview
```

### 3.2 状态机与向导步骤精确映射表

后端已在 [credential-migration-service.ts](../../../../packages/core/src/credential-migration-service.ts) 的 `computeCredentialWizardProjection()` 中统一计算 `status.wizard`。前端严格消费该投影驱动续办横幅、侧栏角标与向导断点恢复：

| 后端 `migrationState` | 附加条件 | `wizard.flow` / `stepCode` | 步骤索引 | `resumable` / `requiresAttention` | `canCancelOperation` | 页面主行为与状态标题 |
| --- | --- | --- | --- | --- | --- | --- |
| `private` (A) | 无进行中操作、无待清理 | `null` / `null` | `0/0` | `false` / `false` | `false` | 概览页（展示「导出」「导入」两入口）；标题「初始 · 内置存储」 |
| `private` (A) | `operation.kind === "export"` 且初始选目录 | `export` / `select-directory` | `1/4` | `true` / `true` | `true` | 导出向导 Step 1（锁定原目录） |
| `private` (A) | `operation.kind === "export"` 且 `stepCode === "publish-verify"` | `export` / `publish-verify` | `2/4` | `true` / `true` | `true` | 导出向导 Step 2（续查发布回执） |
| `private` (A) | `operation.kind === "export"` 且存在 `failedVaultId` 或 `resolve-conflict` | `export` / `resolve-conflict` | `2/4` | `true` / `true` | `true` | 导出向导 Step 2（内联目标目录冲突处理） |
| `private` (A) | `operation.kind === "import"` 且无有效 `importPreview` | `import` / `verify-key` | `2/4` | `true` / `true` | `true` | 导入向导 Step 2（保留原目录，补输密钥） |
| `private` (A) | `operation.kind === "import"` 且 `importPreview` 有效 | `import` / `preview-import` | `3/4` | `true` / `true` | `true` | 导入向导 Step 3（脱敏预览与冲突核对） |
| `private` (A) | `keyCleanupPending \|\| sessionCleanupPending` | `return-private` / `cleanup-old-key` | `3/3` | `true` / `true` | `false` | 概览页横幅或返回内置向导 Step 3 收尾态（「已切回内置且可写 + 重试清理」） |
| `export-ready` (B1) | `!deliveryAcknowledged` | `export` / `deliver-key` | `3/4` | `true` / `true` | `false` | 导出向导 Step 3（交付并确认迁移密钥）；标题「导出完成，等待迁移」 |
| `export-ready` (B1) | `deliveryAcknowledged === true` | `export` / `review-migrate` | `4/4` | `true` / `true` | `false` | 导出向导 Step 4（核对分歧并切换到共享） |
| `export-ready` (B1) | `operation.kind === "enable-shared"` | `export` / `reconcile-switch` | `4/4` | `true` / `true` | `false` | 导出向导 Step 4（写屏障核对态：正在核对迁移结果） |
| `import-ready` (B2) | `rememberedKey === true` | `import` / `review-migrate` | `4/4` | `true` / `true` | `false` | 导入向导 Step 4（免重输密钥，核对并切换共享）；标题「导入成功，等待迁移」 |
| `import-ready` (B2) | `rememberedKey === false` | `revalidate` / `verify-key` | `2/4` | `true` / `true` | `false` | 重新验钥模式 Step 2（目录只读带入，仅补验迁移密钥） |
| `import-ready` (B2) | `operation.kind === "enable-shared"` | `import` / `reconcile-switch` | `4/4` | `true` / `true` | `false` | 导入向导 Step 4（写屏障核对态：正在核对迁移结果） |
| `shared` (C) | `activeBackend === "shared"` 且 `!deliveryAcknowledged && canRecoverDelivery` | `export` / `deliver-key` | `3/4` | `true` / `true` | `false` | 概览页置顶横幅一键恢复密钥交付 |
| `shared` (C) | `activeBackend === "shared"` 且已确认交付（或不可恢复交付） | `null` / `null` | `0/0` | `false` / `false` | `false` | 概览页正常态（提供「返回内置存储」入口）；标题「迁移完成 · 当前使用共享存储」 |
| `shared` (C) | `activeBackend === "unavailable"` 且 `!rememberedKey` | `revalidate` / `verify-key` | `2/4` | `true` / `true` | `false` | 概览页横幅直达重新验钥 Step 2；同时允许具备已验证快照时进入返回内置向导 |
| `shared` (C) | `activeBackend === "unavailable"` 且 `rememberedKey === true` | `null` / `null` | `0/0` | `false` / `true` | `false` | 概览页顶部提示共享暂不可用并提供「重试连接」（侧栏保持角标提醒）；具备已验证快照时提供「返回内置存储」入口 |
| `shared` (C) | `operation.kind === "prepare-private"` | `return-private` / `prepare-snapshot` | `2/3` | `true` / `true` | `false` | 返回内置向导 Step 2（写入内置快照与回读核验） |
| `private-ready` (B3) | 正常等待 | `return-private` / `switch-private` | `3/3` | `true` / `true` | `false` | 返回内置向导 Step 3（核对已验证快照并确认切换内置）；标题「内置写入成功，等待切换」 |
| `private-ready` (B3) | `operation.kind === "switch-private"` | `return-private` / `reconcile-switch` | `3/3` | `true` / `true` | `false` | 返回内置向导 Step 3（写屏障核对态：正在核对切换结果） |

### 3.3 四条路径的单步交互细节

1. **导出凭据向导（A → B1 → C，4 步，`ExportWizardFlow.vue`）**：
   - **Step 1 · 选择共享目录**：使用 `.input-with-action` 选择或输入目标目录；醒目提示「导出副本与内置库从此独立更新，轮换令牌在两端同时刷新可能失效」；若 `operation.kind === "export"` 存在则锁定原目录并标明正在续办，顶栏右侧提供「取消本次导出」。
   - **Step 2 · 发布快照与回读校验**：发起 `exportCredentials`（或 `resumeExport`），步内展示阶段进度（排空写入 → 发布共享版本 → 回读验签 → 保存本端主密钥）。遇到 `export-target-conflict` 时**取消原生 `window.confirm`**，在当前卡片内切换为结构化冲突处理区：展示冲突目录与风险提示、必须勾选的风险确认框，并提供「取消本次导出」「更换目录」「重试原操作」「清空目标并重新导出（危险主操作）」。
   - **Step 3 · 交付迁移密钥（已提交 B1）**：展示已验证目录、版本号、条数及主密钥已记住胶囊；专用等宽只读区显示一次性 `migrationKey` 与 `.accent-action`「复制迁移密钥」按钮（点击后内联展示「✓ 已复制到剪贴板」）；说明确认后不再明文回显。若重入时尚无内存明文，步内先提供「恢复密钥交付」按钮调用 `resumeExport()`。主 CTA「我已安全保存，进入下一步 →」调用 `acknowledgeDelivery()` 后推进 Step 4；次操作「暂离，稍后再迁移」保留 B1。
   - **Step 4 · 切换到共享存储（B1 → C）**：若后端返回 `migrationReview`（快照分歧），本步内联列出受影响的脱敏账号，主 CTA 自动切换为「使用共享当前值并迁移」；执行 `enableShared(confirmationId)` 时在按钮内展示 Spinner；提交结果未知（`stepCode === "reconcile-switch"`）时切换为信息态核对卡片（「正在核对迁移结果…」+ 写屏障说明 +「重试核对并续办切换」）；成功后展示完成摘要并引导返回概览。

2. **导入凭据向导（A → B2 → C，4 步，`ImportWizardFlow.vue`）**：
   - **Step 1 · 选择共享目录**：`.input-with-action` 选取已有共享库目录（`flow === "revalidate"` 时跳过此步，目录只读带入 `status.vaultDirectory`）。
   - **Step 2 · 输入并验证迁移密钥**：密码框输入迁移密钥（提交后立即清空前端内存变量），点击「验证迁移密钥」；密钥错误原地展示报错并保留所选目录直接重输。
   - **Step 3 · 预览与冲突核对（A → B2）**：表格化展示共享版本、条数、脱敏账号列表及修订号；存在 `preview.conflicts` 时在行内及下方告警卡标注「本端有独立副本」并说明保留内置私有副本、切换后使用共享当前值；若确认导入返回 `preview-expired` / `import-preview-expired`，自动跳回 Step 2 并保留原目录，提示重新输入迁移密钥。点击「确认导入并记住主密钥 →」调用 `confirmImport(previewId)` 提交 B2。
   - **Step 4 · 切换到共享存储（B2 → C）**：与导出向导 Step 4 共用组件；应用重启后重新进入可直接从 Step 4 续办，无需再次输入有效密钥。

3. **显式返回内置存储向导（C → B3 → A，3 步，`ReturnPrivateWizardFlow.vue`）**：
   - **Step 1 · 确认快照来源与风险**：取代原生 `window.confirm`，在卡片内明确展示快照来源（`activeBackend === "shared"` 时为「在线共享库当前获准记录」，`activeBackend === "unavailable"` 时为「上次已验证快照及其时点」，离线且无快照时禁用主 CTA 并提示重连），勾选理解独立刷新风险后点击「准备内置快照」。
   - **Step 2 · 写入内置快照与回读校验（C → B3）**：展示写入与完整性校验状态；失败留在 C 保留共享绑定与密钥并提供「重试准备」。校验通过提交 B3 后自动推进至 Step 3。
   - **Step 3 · 切换到内置存储与旧密钥清理（B3 → A）**：展示已验证快照来源、时点、条数与 4 条安全切换保障说明；提供次操作「重新同步本地备份」应对共享库账号更新，主操作「切换到内置存储」调用 `switchToPrivate()`。核对中进入 `reconcile-switch` 核对卡；成功提交 A 后，如 `keyCleanupPending` / `sessionCleanupPending` 为真，本步直接切换为「已切回内置存储且可正常使用 + 本机旧共享密钥待清理」收尾面板与「重试清理旧密钥」按钮。

4. **GraphAgent Web 宿主适配（`migrationState === null`，`WebAdoptVaultFlow.vue`）**：
   - Web 宿主不提供私有内置库，概览页不渲染桌面三向导入口；直接展示两步轻量接入流：Step 1 使用 `.input-with-action` 填选已授权共享目录与可选客户端身份 → Step 2 核验 broker 连接状态与脱敏账号列表，保持与桌面一致的控件密度、12 主题适配与 `scope:migration` 局部 Loading。

### 3.4 中断退出与重新进入机制

向导严格区分**「暂离」**与**「取消未提交操作」**，并彻底消除原生 `window.confirm`：

- **暂离向导**（点击顶部「← 暂离返回概览」、切换侧栏其他页面、或关闭窗口/重启应用）：
  - 不撤销任何已提交状态（`B1` / `B2` / `B3`）或后端持久操作记录（`operation`）。
  - 离开前立即清除纯内存秘密（`inputKey` 与明文 `delivery`）；若当前正在展示尚未确认保存的明文迁移密钥，弹出应用内共用 `FormDialog` 轻确认（「离开将隐藏当前明文，稍后可在概览页恢复交付」），用户确认后安全离开。
- **取消未提交操作**（仅当 `status.wizard?.canCancelOperation === true`，即状态 `A` 尚未提交 `B1`/`B2` 时在顶栏显示「取消本次导出 / 取消本次导入」）：
  - 调用 `cancelExport()` 或 `cancelPreview()` 释放临时候选，保留已有内置账号与其他绑定。
- **中断后重新进入的 3 个确定入口**：
  1. **侧栏「凭据管理」一级导航提醒角标**：[AppShell.vue](../../../../packages/shared-ui/src/shell/AppShell.vue) 的 `NavigationItem` 扩展 `badge?: "attention"` 与 `badgeTitle?: string`；GraphAgent 与 PolyQuota 顶层 `App.vue` 订阅凭据状态，当 `status.wizard?.requiresAttention` 为真时在「凭据管理」右侧渲染 `--status-warning` 实心圆点并附 `status.wizard.summary` 悬浮提示。
  2. **凭据概览页顶部「待续办流程横幅」**：固定置顶展示当前进度（例如「第 3/4 步 + 导出尚未完成 + 当前仍在使用内置存储」），右侧唯一主 CTA 一键直达断点步骤。
  3. **当前存储状态卡与向导入口区同步状态**：与顶部横幅保持一致，不重复展示互斥的导出/导入实心主按钮。

### 3.5 界面文案规范（面向普通用户）

凭据概览页、向导步骤、确认弹窗与状态横幅面向普通终端用户，**所有界面可见文案必须使用自然、直白的中文，禁止暴露底层技术细节、内部状态代号或代码标识**：

| 禁止出现在界面中的内容 | 面向用户的标准表达 |
| --- | --- |
| 内部状态代号：`A`、`B1`、`B2`、`B3`、`C`、`状态机：A → B1 → C` | 用当前步骤与业务含义表达，如「第 3 / 4 步」「已导出，等待切换到共享」「已启用共享存储」「仅使用本机内置存储」 |
| 晦涩工程隐喻：`水位`、`接线`、`写屏障`、`代次钥槽`、`在途写入`、`排空`、`回读验签` | 「共享库里的账号有更新」「恢复连接共享存储」「确认期间暂停修改账号，避免数据冲突」「本机保存的旧共享密钥」「等待当前操作完成」「检查文件完整」 |
| 内部错误码与字段名：`export-target-conflict`、`migrationReview`、`reconcile-switch`、`keyCleanupPending`、`sessionCleanupPending`、`flow=revalidate`、`op_xxx`、`rev-12`、`TTL`、`RUNNING`、`READY` | 「目标文件夹中已有其他共享凭据库」「以下账号在导出后发生了更新」「正在确认上次切换是否生效」「本机保存的旧共享密钥尚未移除」「第 12 次」「此预览仅短时间有效」「运行中」「已连接」 |
| 实现组件与底层词：`broker`、`SQLite`、`profile`、`FormDialog`、`window.confirm`、`component.json`、`OAuth`、`API 3`、`StartupGate` | 「凭据共享服务」「本机内置存储」「当前应用」「离线安装包目录」「需要自动续期的登录账号」「与当前应用版本兼容」「启动修复」 |

> [!NOTE]
> 上述约束仅针对**渲染给用户的界面文案**；文档中的契约映射表（第 3.2 节）与后端代码继续使用准确的协议字段与枚举名。

### 3.6 多主题（12 套深浅色主题）视觉与 Token 绑定规范

为保证凭据概览页与独占向导在全部 12 套内置主题（6 浅色：`default-light`、`github-light`、`one-light`、`ayu-light`、`vitesse-paper`、`sakura-pink`；6 深色：`default-dark`、`vscode-dark-2026`、`catppuccin-mocha`、`solarized-dark`、`everforest-dark`、`rose-pine-dark`）及双产品主色下视觉统一、对比度全部达标，批次 4 新增组件严格按以下 Token 映射实现：

| UI 区域 / 状态元素 | 背景 Token | 边框 Token | 文字 / 图标 Token | 说明 |
| --- | --- | --- | --- | --- |
| 向导顶部栏 / 底部粘性栏 | `--surface` / `--surface-overlay` | `--border` | `--text-primary` / `--text-muted` | 粘性底栏支持 `backdrop-filter: blur(8px)`，深浅色不泛白也不刺眼 |
| 横向 Stepper 底带 | `--surface-subtle` | `--border-subtle` | — | 与 L1 中央任务卡（`--surface`）形成清晰层次 |
| Stepper 节点：已完成 / 当前 / 未开始 | `--status-success` / `--brand-accent` / `--surface` | 无 / `--brand-soft` 外环 / `--border-control` | `--text-on-brand` / `--text-on-brand` / `--text-subtle` | 节点下方标签对应 `--status-success-fg` / `--brand-text` / `--text-muted` |
| 待续办横幅（Resume Banner） | `--status-warning-bg` | `--status-warning-border` + 左侧 `3px` `--status-warning` 强调条 | `--status-warning-fg`（正文使用 `--text-primary` / `--text-secondary` 保持柔和可读） | 在深色主题（如 Catppuccin Mocha / Rosé Pine Dark）下自动呈现暗暖底 + 高亮琥珀字 |
| 进度胶囊 / 当前存储胶囊 | `--brand-selected` / `--status-success-bg` / `--status-info-bg` / `--status-warning-bg` | 无或对应 `-border` | `--brand-text` / `--status-success-fg` / `--status-info-fg` / `--status-warning-fg` | 全部带 `6px` 实心状态圆点 |
| 迁移密钥展示框 / 只读路径条 | `--surface-subtle` | `--border-control` / `--border-subtle` | `--text-primary` / `--text-secondary` | 等宽字体，深色模式下底色温和不刺眼 |
| 冲突告警 / 危险确认区 | `--status-danger-bg`（风险勾选框用 `--status-warning-bg`） | `--status-danger-border` / `--status-warning-border` | `--status-danger-fg` / `--status-danger-emphasis` | 「清空并重新导出」仅在勾选确认后启用 |
| 核对中（`reconcile-switch`）卡片 | `--status-info-bg` | `--status-info-border` | `--status-info-fg` + `--status-info` 旋转指示器 | 与普通错误态、警告态明确区分 |
| 切回成功 + 待清理收尾卡 | 成功条 `--status-success-bg`；清理项 `--status-warning-bg` / `--surface-subtle` | `--status-success-border` / `--status-warning-border` | `--status-success-fg` / `--status-warning-fg` | 明确传达「内置存储已可用」与「旧密钥清理不影响当前使用」 |
| 侧栏提醒角标 | `--status-warning`（`7px` 实心圆点） | 必要时 `0 0 0 2px var(--bg-sidebar)` 描边 | — | 避免在侧栏选中态 `--brand-selected` 上融合难辨 |

---

## 4. 影响交互的数据结构调整设计（批次 2 已交付与后续演进）

### 4.1 模型目录加载与协议族解耦（已交付并进一步演进）

- **本专项批次 2/3 交付**：补齐 `gemini-generate-content` 协议、`gemini`（`gemini-api-key`）内置供应商与 `/v1beta/models` 分页发现；将目录发现资格从端点级 `canDiscover` 提升至协议族层，使图片、语音、向量等非 chat 端点可复用同族模型列表；前端模型配置页去除「必须先选具体协议端点才加载列表」的阻塞。
- **后续演进（现行权威）**：在后续已交付的 [模型目录适配设计](../../../common/core/provider/model-catalog-adaptation/design.md) 中，底层目录进一步解耦为**协议无关的账号级单份聚合目录**（`model_catalogs` 单行 + `AccountCatalogSummary`）与**模型级统一配置**（`model_configs`：`endpoints` + `shared` + `endpointOverrides`），顶部协议族下拉框仅作为筛选条件（含「全部」），并接入 OpenRouter 平台目录与手动匹配。现行 DTO 与服务接口直接以 [模型目录适配设计](../../../common/core/provider/model-catalog-adaptation/design.md) 及 [前端服务契约](../../design/frontend-contract.md) 为准。

### 4.2 凭据向导结构化恢复投影与发行包授权状态（已交付）

在 [credential-sharing.ts](../../../../packages/contract/src/common/dto/credential-sharing.ts) 与 [credential-migration-service.ts](../../../../packages/core/src/credential-migration-service.ts) 中，以下契约均已就绪：

1. **向导恢复投影 `status.wizard: CredentialWizardProjection | null`**：
   - `flow: "export" | "import" | "return-private" | "revalidate" | null`
   - `stepCode: "select-directory" | "publish-verify" | "resolve-conflict" | "deliver-key" | "verify-key" | "preview-import" | "review-migrate" | "confirm-snapshot" | "prepare-snapshot" | "switch-private" | "reconcile-switch" | "cleanup-old-key" | null`
   - `stepIndex` / `totalSteps` / `resumable` / `requiresAttention` / `canCancelOperation` / `summary`
   - Web 凭据服务返回 `wizard: null`；桌面 `getStatus()` 在后端原子计算 `wizard`，批次 4 前端不再自行用多个布尔值猜测当前所处阶段。
2. **GitHub 发行包授权状态 `status.releaseAuth?: CredentialReleaseAuthStatus`**：
   - 包含 `enabled: boolean`、`accountId: string | null` 与 `accounts: CredentialReleaseAuthAccount[]`（已脱敏，附 `authMethodLabel` 与 `publicMetadata`）。
   - 前端通过 `service.setReleaseAuth(enabled, accountId)` 更新，仅触发 `scope:release-auth` 局部状态，批次 4 拆分 `CredentialsPage` 时必须完整保留该契约与校验逻辑。

### 4.3 前端硬编码收口与自定义供应商协议族表单（已交付）

- `ProviderSummary` / `AccountConnectionSummary` 已显式下发 `isCustom` 与 `authMethodLabel`；推理强度候选随 `parameterTemplate.fields.effort.choices` 下发，标签文案收口至 [catalog-labels.ts](../../../../apps/graph-agent/ui/src/components/models/catalog-labels.ts)。
- [CustomProviderEditor.vue](../../../../apps/graph-agent/ui/src/components/custom-providers/CustomProviderEditor.vue) 已按协议族卡片聚合根地址与族公共参数，消除同族重复输入框。
- PolyQuota 已在 [start-runtime.ts](../../../../apps/polyquota/src/server/runtime/start-runtime.ts) 与 [provider-application-service.ts](../../../../packages/core/src/provider-application-service.ts) 接入订阅用量 offering 准入过滤。

---

## 5. 批次 4 已收口决策与边界约束

原文档中的两项待决事项（PolyQuota 一级导航形态、Gemini `/v1beta/models` 夹具验证）均已在前期交付中解决。批次 4 实施前明确以下工程约束：

| 约束项 | 确定规则 | 影响文件 |
| --- | --- | --- |
| **双产品侧栏角标订阅时机** | 两产品 `App.vue` 在进入主界面后调用一次 `service.credentials.getStatus()` 并订阅 `service.credentials.subscribe()`，仅提取 `{ requiresAttention, summary }` 更新「凭据管理」导航项；不因未打开凭据页而漏显角标，卸载时释放订阅。 | `packages/shared-ui/src/shell/AppShell.vue`、`apps/graph-agent/ui/src/App.vue`、`apps/polyquota/ui/src/App.vue` |
| **`StartupGate #recovery` 恢复联动** | `CredentialsPage` 接受可选事件 `recovered`（或监听切回 `private` / 恢复 `shared` 连接成功），在 `StartupGate` 的 `#recovery` 槽内使用时，用户完成恢复后可立即点击「返回并继续启动」触发 `StartupGate` 的 `refresh()` 重新检查启动门禁。 | `packages/shared-ui/src/credentials/CredentialsPage.vue`、`apps/graph-agent/ui/src/App.vue`、`apps/polyquota/ui/src/App.vue` |
| **零硬编码颜色与多主题回归** | 批次 4 新增的全部 `.vue` 与 `.scss` 文件不得出现十六进制、RGB/HSL 或命名色字面量；所有状态色与表面层级引用 `tokens.css` 语义变量，并通过双产品及 12 套主题静态与渲染回归。 | `packages/shared-ui/src/credentials/`、`packages/shared-ui/test/` |
