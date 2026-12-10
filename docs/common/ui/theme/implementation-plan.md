# PolyQuota 与 GraphAgent 配色规范与主题系统实施方案

设计依据：[配色规范、深浅模式与主题系统设计](./design.md)。所有 Token 命名、色值表、状态转换、配置文件持久化、交互与对比度约束均以设计文档为准；包边界与验证要求遵循[项目架构](../../../architecture.md)。

## 阶段总览与依赖关系

```mermaid
flowchart LR
  S1["阶段 1<br/>样式 Token 化与长 CSS 拆分（UI 基线对齐）"] --> S2["阶段 2<br/>基础设施、主题运行时与首批 4 套主题"]
  S2 --> S3["阶段 3<br/>动态主题切换 UI 与双端入口"]
  S3 --> S4A["阶段 4A（并行）<br/>PolyQuota 样式拆分与适配"]
  S3 --> S4B["阶段 4B（并行）<br/>GraphAgent 与 omnichat 适配"]
  S4A --> S5["阶段 5<br/>扩展其余内置主题"]
  S4B --> S5
  S5 --> S6["阶段 6<br/>供应商与产品图标适配及全量验收"]
```

- **进入下一批条件**：每批完成后须使改动范围内 `pnpm format:check`、`pnpm typecheck` 与受影响包单测全部通过，并满足本批全部验收项。
- **基线优先与样式重构策略**：阶段 1 在完成共用样式与共用组件语义 Token 化的同时，将过长的平铺 CSS（`packages/shared-ui/src/styles.css`，1245 行）拆分重写为模块化 SCSS；仅在单个 `.vue` 组件内部使用的较短样式块保留普通 CSS，不强制转写为 SCSS。阶段 1 保持颜色值与交互同现有 UI 完全一致，先锁定视觉回归基线，再在阶段 2 引入主题运行时与深浅色预设。
- **基础功能可用里程碑**：阶段 4（4A 与 4B 可并行）完成后，两款产品与 `@lovekicher/omnichat` 均已完成适配，具备完整的深浅/跟随系统切换、Default Light/Dark 与 VS Code Light+/Dark+ 主题以及配置文件持久化，基础功能达到可用状态。
- **图标专项**：阶段 3 具备深浅切换能力后即可同步准备图标评审样例；阶段 6 在视觉评审通过后接入代码并完成全量验收。

---

## 阶段 1：设计样式 Token 化与过长 CSS 拆分重写（视觉基线对齐）

**前置依赖**：无。

**目标与交付物**：

- `pnpm-workspace.yaml` 与 `packages/shared-ui/package.json`、`apps/polyquota/package.json`、`apps/graph-agent/package.json`：将 `sass` 纳入 workspace `catalog:`，并在 `shared-ui` 与 `polyquota` 补齐 `devDependencies`（保证 pnpm 依赖隔离下各包 Vite 构建与 Vitest 单测均可正常编译 SCSS）。
- `packages/shared-ui/src/theme/tokens.css`：建立 `:root` 布局静态变量与[第 3 节](./design.md#3-design-token-css-变量规范)定义的全部语义颜色 Token，初始色值严格对齐现有浅色 UI 基线（含 PolyQuota 现有蓝 `#1475f7` 与 GraphAgent 现有紫 `#6554c9`），不改变现行视觉表现与交互。
- `packages/shared-ui/src/styles/`（拆分重写原 1245 行 `packages/shared-ui/src/styles.css`，移除旧平铺文件，按**全局底座 / 按需页面模式 / 组件内聚 / 单产品归位**四类清晰分层）：
  - **全局基础入口**（`@astra-conductor/shared-ui/styles` → `src/styles/index.scss`，仅保留无业务语义的 Design System 底座）：
    - `index.scss`：按层叠顺序 `@use` 引入 `../theme/tokens` 与以下基础分片；
    - `_base.scss`：全局重置、字体、焦点外环、`.tabular-nums` 及 `prefers-reduced-motion`；
    - `_layout.scss`：`.content-page`、`.content-header`、`.setting-hint` 及窄屏页面内边距；
    - `_buttons.scss`：`.outline-action`、`.primary-action`、`.accent-action`、`.ghost-action`、`.icon-button`、`.icon-action-btn`、`.danger-text` 及图标旋转/折叠动效；
    - `_primitives.scss`：跨页高频基础原语（`.empty-state`、`.status-dot`、`.method-chips` / `.method-chip`、`.status-pill`、`.form-message`）。
  - **跨产品按需页面模式**（`@astra-conductor/shared-ui/styles/patterns/*` → `src/styles/patterns/*.scss`，**不在 `index.scss` 中默认加载**，由实际消费页面/组件显式导入）：
    - `patterns/settings-card.scss`：`.settings-card`、`.setting-row`（由 `CredentialsPage.vue`、PolyQuota `SettingsView.vue` 与 `HostStatus.vue` 显式引入）；
    - `patterns/provider-list.scss`：`.provider-list`、`.provider-row`、`.provider-summary`、`.provider-accounts`、`.provider-account-row` / `.account-row` 及窄屏适配（由 `ProvidersPage.vue` 与 GraphAgent `CustomProvidersPanel.vue` 显式引入）；
    - `patterns/dialog.scss`：`.modal-backdrop`、`.dialog-surface`（原 `.auth-modal`，去业务化命名）、`.dialog-form-panel`（原 `.api-key-panel`，去业务化命名），本次仅修正含业务含义的类名，不合并弹窗组件实现（由 `FormDialog.vue`、`AuthDialog.vue`、`ConnectionDialog.vue` 与 PolyQuota `QuotaCard.vue` 显式引入）。
  - **单组件私有样式内聚与单产品样式归位**：
    - `AppShell.vue` 收回 `.app-shell`、`.sidebar`、`.brand`、`.version`、`.main-panel`（移除原 `.app-shell` 重复声明的基础变量块）；`ProviderMark.vue` 收回 `.provider-mark`；`AuthDialog.vue` 收回 `.auth-tabs` / `.auth-steps` / `.device-code` / `.cli-import-panel` / `.auth-options`；`CredentialsPage.vue` 收回 `.path-field` / `.input-with-action`；
    - 仅 PolyQuota 使用的 `.global-message`、`.settings-page` 迁回 `apps/polyquota/ui/src/styles.css`，移除 `shared-ui` 中被 PolyQuota 覆盖的旧版 `.group-toggle` / `.group-summary`。
  - 重写过程中利用 SCSS 嵌套与 `@use` 消除冗长重复选择器，全部硬编码颜色替换为语义 Token；拆分浅底品牌文字（`--brand-text`）与主按钮悬停填充（`--brand-hover`），基线阶段两者赋相同现行色值以保证像素一致。
- `packages/shared-ui/package.json` 与两端 `main.ts`：导出 `"./styles": "./src/styles/index.scss"` 与 `"./styles/patterns/*": "./src/styles/patterns/*.scss"`（同步更新 `apps/polyquota/ui/src/main.ts` 与 `apps/graph-agent/ui/src/main.ts` 的全局样式导入，以及消费页面的按需 Pattern 导入）。
- `packages/shared-ui/src/shell/AppShell.vue`：将产品标识同步至 `<html>` 的 `data-product` 属性，移除对 `.theme-${brand.theme}` 的颜色耦合，同时保留 `AppBrand.theme` 向后兼容映射。
- 共用 `.vue` 组件样式 Token 化：`RichSelect.vue`、`CollapsiblePanel.vue`、`ConfigField.vue`、`DropdownMenu.vue`、`TagToggleGroup.vue`、`SegmentedControl.vue`、`FormDialog.vue`、`ActionButton.vue`、`CredentialsPage.vue`、`ConnectionDialog.vue`、`AuthDialog.vue`、`ProviderMark.vue`，清理全部字面色值与冗余的 `var(--x, #hex)` 硬编码兜底。**上述仅在单组件内部使用的较短 `<style>` 块保留普通 CSS，不强制改写为 SCSS。**

**步骤**：

1. 将 `sass` 加入 `pnpm-workspace.yaml` `catalog:` 并同步至 `shared-ui`、`polyquota`、`graph-agent` 的 `devDependencies`。
2. 创建 `packages/shared-ui/src/theme/tokens.css`，按[第 3 节](./design.md#3-design-token-css-变量规范)声明全量表面、文字、边框、品牌、状态、控件轨道与阴影 Token，并填入与当前线上 UI 一致的浅色基线值（同时声明 `:root[data-product="graph-agent"]` 紫色基线并兼容 `.theme-purple`）。
3. 将 `packages/shared-ui/src/styles.css` 按全局底座（`styles/_base`、`_layout`、`_buttons`、`_primitives`）、跨产品按需页面模式（`styles/patterns/settings-card`、`provider-list`、`dialog`）、单组件内聚与单产品归位进行拆分重写；弹窗共享类名去业务化为 `.dialog-surface` 与 `.dialog-form-panel`（不合并弹窗实现）；更新包导出、两端 `main.ts` 与消费方按需导入；同步更新 `AppShell.vue`，使 `body`、原生 `<dialog>::backdrop` 与浮层均可直接继承 `:root` Token。
4. 逐个改造共用 `.vue` 文件的 `<style>` 块，统一改用语义 Token（单组件内较短样式保留普通 CSS 语法，不强制转 SCSS）。
5. 回归 `packages/shared-ui` 与双产品 UI 单测，对照改造前界面逐页核对渲染与交互基线一致。

**验收**：

- [x] `packages/shared-ui/src/styles.css` 已按“全局底座 + 按需 `patterns/` 子入口 + 单组件内聚 + 单产品归位”完成拆分重写，弹窗共享类名已去除业务词前缀（`.dialog-surface` / `.dialog-form-panel`），两端与测试均可正常编译加载；单组件内较短样式块保持普通 CSS 未过度迁移。
- [x] PolyQuota 与 GraphAgent 启动后的页面配色、边框、阴影、悬停/选中反馈与交互行为与改造前完全一致，无可见视觉回归。
- [x] `packages/shared-ui/src/styles/` 与全部共用 `.vue` 组件样式均已改用语义 Token，原生 `<dialog>::backdrop` 与浮层正确继承 `:root` 变量。
- [x] `packages/shared-ui` 及受影响 UI 单测、工作区 `pnpm format:check`、`pnpm typecheck` 与 `pnpm build` 全部通过。

---

## 阶段 2：基础设施与主题运行时（Default Light/Dark 与原版 VS Code Light+/Dark+）

**前置依赖**：阶段 1 完成。

**目标与交付物**：

- `packages/shared-ui/src/theme/legacy.css`：将阶段 1 的旧版浅色 UI 基线（原 PolyQuota `#1475f7` / `#f4f6fa` 与 GraphAgent 紫基线）归档保存为独立文件以备查，不在运行时入口加载。
- `packages/shared-ui/src/theme/tokens.css`：将双产品 `:root` 默认浅色基线切换为 `Default Light`（PolyQuota 默认蓝 `#0d6ce8` + GraphAgent 默认紫 `#6554c9`，且在写入显式 `data-theme` 时不干扰冻结主题），并补齐 `:root[data-color-scheme="light"]` 与 `:root[data-color-scheme="dark"]` 两套通用状态语义色、控件轨道、阴影、遮罩与 `color-scheme` 基线。
- `packages/shared-ui/src/theme/presets/default/<id>/theme.css`：声明产品默认主题 `default-light` 与 `default-dark`（复制自 VS Code Light+/Dark+ 中性色板，按 `[data-product="polyquota"]` / `[data-product="graph-agent"]` 替换蓝/紫品牌与交互 Token，后续产品配色微调均落于此文件）。
- `packages/shared-ui/src/theme/presets/upstream/<id>/theme.css`：声明首批原版冻结主题 `vscode-light-plus` 与 `vscode-dark-plus`（保持原版 VS Code 蓝，不编写 `[data-product]` 覆盖规则）。
- `packages/shared-ui/src/theme/registry.ts`：定义并导出主题配置注册表与动态查询方法（`THEME_PRESETS`、`getThemesByScheme()`、`getThemePreset()`、`isValidThemeId()` 等）及类型 `ThemeId`、`ColorMode`、`ThemePreference`、`ThemePresetMeta`。首批注册 `default-light`、`default-dark`、`vscode-light-plus`、`vscode-dark-plus` 4 套主题，为后续按配置扩展提供唯一数据源。
- `packages/shared-ui/src/theme/runtime.ts`：实现 `initTheme()`、`hydrateTheme()`、`useTheme()`、`resolveTheme()`、`resetTheme()`、`prefers-color-scheme` 实时监听与清理、非法/未知/跨极性字段回退，以及后端配置读写适配器与 `localStorage` 首屏同步镜像。
- 配置文件持久化契约与服务（落实[第 4.2 节](./design.md#42-配置文件持久化csp-合规防闪烁与-electron-宿主协调)）：
  - `packages/contract/src/common/`：新增 `AppearancePreference` DTO、纯格式校验器、通用 `appearanceOperations`（`GET /api/v1/appearance`、`POST /api/v1/appearance`）及 `IAppearanceService` 切片。
  - `packages/core/src/` 与 `packages/core/src/http/`：新增基于 `StoragePort.settings`（键 `"appearance"`，对应 PolyQuota profile 设置与 GraphAgent `app-settings.json`）的通用外观偏好服务与 `createAppearanceRoutes()`，支持注册变更回调供宿主联动。
  - `apps/polyquota/src/server/http/create-hono-app.ts` 与 `apps/graph-agent/src/server/create-hono-app.ts`：挂载 `createAppearanceRoutes()`。
  - `packages/shared-ui/src/services/`：新增 `appearance` 公共服务客户端切片，保持 `/services` 子入口无 Vue 与 DOM 依赖。
- `packages/shared-ui/src/index.ts` 与 `packages/shared-ui/src/styles/index.scss`：在 `styles/index.scss` 顶部按层叠顺序引入 `../theme/tokens`、`../theme/presets/upstream`、`../theme/presets/default`；在 `index.ts` 导出主题类型、注册表查询与运行时接口。
- 单测：`packages/shared-ui/test/theme-runtime.test.ts`、`packages/shared-ui/test/theme-contrast.test.ts`（按注册表动态遍历执行 WCAG 2.1 AA 对比度断言）以及 `contract` / `core` 外观配置路由单测。

**步骤**：

1. 在 `tokens.css` 补全明暗通用状态色与阴影基线，在 `presets/upstream/<id>/theme.css` 与 `presets/default/<id>/theme.css` 落地 `vscode-light-plus`、`vscode-dark-plus`、`default-light`、`default-dark` 4 套主题色板（变量见[新增主题的变量清单](./design.md#53-新增主题的变量清单)）。
2. 实现 `registry.ts` 与 `runtime.ts`：默认偏好为 `{ mode: "system", lightTheme: "default-light", darkTheme: "default-dark" }`，支持幂等初始化、跨组件响应式共享、系统极性切换监听、本地首屏镜像与后端配置文件回填/写透。
3. 在 `contract/common`、`core/http`、`shared-ui/services` 及两端 Hono 应用中接入 `/api/v1/appearance` 配置文件持久化链路，确保不新增绕开 Hono 的业务 IPC 通道。
4. 编写运行时、对比度与配置文件持久化单测。

**验收**：

- [x] 调用 `initTheme({ product })` 后同步写入 `<html data-product="..." data-color-scheme="..." data-theme="...">`；无历史记录时按系统极性生效 `default-light` 或 `default-dark`。
- [x] `default-light` 与 `default-dark` 按 `data-product` 分别呈现 PolyQuota 蓝与 GraphAgent 紫；切换至 `vscode-light-plus` 或 `vscode-dark-plus` 时两端均保持原版 VS Code 蓝，不受 `data-product` 影响。
- [x] `mode === "system"` 时 `prefers-color-scheme` 变化可自动在 `lightTheme` 与 `darkTheme` 间切换且不覆盖未激活极性偏好；损坏 JSON、未知主题 ID 或跨极性主题 ID 仅回退非法字段且不抛异常。
- [x] `GET /api/v1/appearance` 与 `POST /api/v1/appearance` 可在两端正常读写 profile 配置文件（PolyQuota profile 设置 / GraphAgent `app-settings.json`），重启服务后偏好保留。
- [x] `theme-contrast.test.ts` 对当前已注册的 6 组产品/主题组合（`default-light` 双产品 + `default-dark` 双产品 + `vscode-light-plus` / `vscode-dark-plus`）与明暗状态色执行 WCAG 2.1 AA（≥ 4.5:1）断言全部通过。
- [x] `packages/shared-ui/services` 子入口构建与单测无 DOM/Vue 依赖泄漏。

---

## 阶段 3：UI 切换和外观入口（动态主题配置与双端接线）

**前置依赖**：阶段 2 完成。

**目标与交付物**：

- `packages/shared-ui/src/components/ThemeSettingsPanel.vue`：完整外观设置面板（带太阳/月亮/组合图标的模式三段切换 + 浅/深两组可视化色卡网格 + 恢复默认），色卡列表**完全通过注册表配置动态获取**（调用 `getThemesByScheme("light")` / `getThemesByScheme("dark")`），组件内不硬编码主题 ID、数量或文案。
- `packages/shared-ui/src/components/ThemeQuickSwitch.vue`：侧栏底部紧凑外观模式触发器（模式图标 + 模式名称）与浮层菜单（仅提供跟随系统 / 浅色 / 深色切换 + 底部展示当前主题名称与「更换主题」跳转按钮，支持键盘导航、点击外部关闭与焦点归位），窄屏（`≤ 720px`）折叠为图标按钮。
- `packages/shared-ui/src/shell/AppShell.vue`：在侧栏底部版本号上方默认挂载 `ThemeQuickSwitch` 并透传 `openThemeSettings` 事件，**PolyQuota 与 GraphAgent 两个产品均提供快捷切换入口**。
- `apps/polyquota/ui/src/pages/SettingsView.vue` 与 `apps/graph-agent/ui/src/pages/SettingsPage.vue`：两端设置页挂载「外观与主题」`settings-card` 并嵌入 `ThemeSettingsPanel`（PolyQuota 置顶且与下方「自动刷新」草稿及手动保存按钮解耦；GraphAgent 新增一级「设置」导航页），侧栏「更换主题」均跳转至对应设置页。
- `apps/polyquota/ui/src/main.ts` 与 `apps/graph-agent/ui/src/main.ts`：在 `createApp()` 前通过 `localStorage` 镜像同步调用 `initTheme({ product })` 消除首帧闪烁（满足 PolyQuota `script-src 'self'` CSP），应用服务就绪后调用 `hydrateTheme()` 从后端配置文件同步并绑定写透。
- `apps/polyquota/src/platform/electron/main.ts` 与 `apps/graph-agent/src/platform/electron/main.ts`：创建 `BrowserWindow` 前从 profile 配置读取已保存的外观偏好，同步设置 `nativeTheme.themeSource`（并在运行时偏好变更后实时更新）与匹配的初始 `backgroundColor`（`#1e1e1e` / `#f3f3f3`）；GraphAgent 补齐 `show: false` + `ready-to-show`。
- `packages/shared-ui/test/theme-components.test.ts`：覆盖 `ThemeSettingsPanel`、`ThemeQuickSwitch` 的动态配置渲染、键盘交互、所见即所得切换规则及配置写透回调。

**步骤**：

1. 实现 `ThemeSettingsPanel.vue` 与 `ThemeQuickSwitch.vue` 并从 `packages/shared-ui/src/index.ts` 导出；所有主题选项由注册表动态驱动，`usesProductBrand === true` 的主题缩略预览按当前 `product` 取产品色，其余主题取自身色板。
2. 在 `AppShell.vue` 侧栏底部默认启用 `ThemeQuickSwitch`（同时覆盖 PolyQuota 与 GraphAgent）并适配窄屏折叠布局。
3. 在 PolyQuota `SettingsView.vue` 接入 `ThemeSettingsPanel`。
4. 在两端 `main.ts` 完成同步首屏初始化与后端配置双向同步接线，并在两端 Electron 主进程接入配置文件预读、`nativeTheme.themeSource` 联动、`backgroundColor` 动态选择与 `ready-to-show`。
5. 编写并运行 `theme-components.test.ts`。

**验收**：

- [x] `ThemeSettingsPanel` 展示的主题列表完全来自主题注册表配置，不含硬编码主题枚举；在测试中增减注册项时选择器渲染结果自动同步，无需修改组件代码。
- [x] PolyQuota 与 GraphAgent 侧栏底部均提供 `ThemeQuickSwitch` 快捷入口（图标 + 模式名称，浮层仅切换深浅/跟随系统模式并展示当前主题名称与「更换主题」按钮），支持方向键、`Enter`、`Esc` 关闭并归位焦点，点击浮层外区域自动收起；两端设置页均提供完整 `ThemeSettingsPanel`，点击「更换主题」可跳转进入设置页。
- [x] 两端切换模式或主题（Default Light/Dark、VS Code Light+/Dark+）后即时生效并持久化至配置文件，刷新页面、重启 Electron 后保持不变；GraphAgent 桌面端与独立 Web 共用同一 profile 时偏好保持一致。
- [x] 在「跟随系统」模式下点击非当前极性主题卡仅更新该极性配对偏好并提示，不退出「跟随系统」；固定浅/深模式下点击另一极性主题卡自动切至目标极性并即时展示；点击「恢复默认」回到「跟随系统」与 Default Light/Dark。
- [x] 深色操作系统或已保存深色偏好下启动两端 Electron 窗口无首帧白屏闪烁，且 PolyQuota 生产态无 CSP 控制台报错。

---

## 阶段 4：双产品样式适配与 `@lovekicher/omnichat` 桥接（基础功能可用）

**前置依赖**：阶段 3 完成。阶段 4A 与 4B 互不修改同一文件，可并行实施。

### 阶段 4A：PolyQuota 样式拆分与适配

**交付物**：

- `apps/polyquota/ui/src/styles/`（将原 836 行平铺 `apps/polyquota/ui/src/styles.css` 拆分重写为模块化 SCSS，移除旧平铺文件；单组件内部较短样式保持普通 CSS 不强制转 SCSS）：
  - `index.scss`：统一入口，按[第 3.6 节](./design.md#36-产品与第三方组件桥接规则)声明 `--quota-*` 别名映射并 `@use` 引入各分片；
  - `_overview.scss`：用量总览双环轨道、三档环色与账号统计卡；
  - `_toolbar.scss`：筛选工具栏与空态；
  - `_quota-card.scss`：账号卡片网格、顶条与悬停阴影、禁用态、未识别/旧版套餐标签、开关轨道与圆钮、进度条、附加信息列表与卡片页脚；
  - `_detail-modal.scss`：重置额度详情弹窗、保存提示与宿主状态辅助样式。
- `apps/polyquota/ui/src/main.ts`：改为引入 `./styles/index.scss`。

**步骤**：

1. 将 `apps/polyquota/ui/src/styles.css` 拆分重写至 `apps/polyquota/ui/src/styles/` 各 SCSS 分片，并在入口声明 `--quota-*` 语义映射变量。
2. 将全部 55 处字面色值替换为 `--quota-*`、`--status-*`、`--track-bg`、`--switch-*`、`--surface-*` 与 `--shadow-*` Token，同步更新 `main.ts` 导入。
3. 回归 `apps/polyquota/ui/test/` 全部单测。

### 阶段 4B：GraphAgent 样式适配与 `@lovekicher/omnichat` 桥接

**交付物**：

- `apps/graph-agent/ui/src/styles/_mixins.scss`：将全部静态 SCSS 颜色常量改为引用语义 CSS 变量（见[第 3.6 节](./design.md#36-产品与第三方组件桥接规则)）。
- `apps/graph-agent/ui/src/styles/_base.scss`、`_catalog.scss`、`_custom-providers.scss`、`_editor.scss`、`_pricing.scss`、`_scope.scss`：替换残余硬编码色，将 `_base.scss` 窄屏 `.app-shell.theme-purple` 迁移为 `:root[data-product="graph-agent"] .app-shell`。
- `apps/graph-agent/ui/src/pages/TestChatPage.vue`、`CustomProviderEditor.vue`、`ActivityPanel.vue`、`ModelRequestRuleEditor.vue`：清理全部字面色与冗余 `var(--x, #hex)` 兜底，并在 `TestChatPage.vue` 补全 `@lovekicher/omnichat` 全部 16 个 `--omnichat-*` 颜色变量桥接。

**步骤**：

1. 更新 `_mixins.scss` 并确认 SCSS 编译无对 CSS 变量调用 `darken()`/`rgba()` 等编译期函数错误。
2. 替换 `_editor.scss`（`.editor-sticky-footer` 改 `--surface-overlay`、`.stale-banner`、`.saved-notice`、`.endpoint-dot.is-configured`）、`_catalog.scss`（`.catalog-warning`）及其他 SCSS 子文件中的全部硬编码色。
3. 在 `TestChatPage.vue` 补全 `--omnichat-*` 桥接并替换发送按钮禁用色（`--control-disabled-bg`）及按钮文字（`--text-on-brand`）；清理其余三个页面组件的硬编码色值。
4. 回归 `apps/graph-agent/ui/test/` 全部单测。

**里程碑验收（基础功能可用）**：

- [x] PolyQuota 在 Default Light/Dark 与 VS Code Light+/Dark+ 4 套主题下，用量总览双环、三档配额条（健康/注意/危险/极危/未知）、禁用态账号卡、未识别套餐虚线签与重置额度详情弹窗均清晰可辨、无白底残留。
- [x] GraphAgent 在上述 4 套主题下，测试对话页（消息列表、用户/助手/系统气泡、`ActivityPanel` 思考过程折叠卡、输入框与发送按钮）与模型配置页（粘性底栏磨砂背景、陈旧警告横幅、端点指示点、价卡表头、自定义供应商协议卡片）均与当前主题协调、无白底块。
- [x] 两款产品在 Web 与 Electron 正式入口均可完成模式切换、首批 4 套主题切换与配置文件持久化，相关包单测与构建全部通过。

---

## 阶段 5：扩展其余内置主题支持

**前置依赖**：阶段 4 完成。

**目标与交付物**：

- 每个主题包提供 `meta.json` 与 `theme.css`，变量转换、启用状态与样式加载遵循[主题设计](./design.md)。
  - 浅色（5 套独立主题 + `default-light`）：`github-light`（Primer 翡翠绿）、`one-light`（Atom 紫）、`ayu-light`（琥珀金橙）、`vitesse-paper`（棉纸深松墨）、`sakura-pink`（樱花亮玫粉）
  - 深色（5 套独立主题 + `default-dark`）：`vscode-dark-2026`（官方钢青蓝 `#297AA0`）、`catppuccin-mocha`（Mauve 粉紫）、`solarized-dark`（孔雀青 Teal）、`everforest-dark`（森林苔绿）、`rose-pine-dark`（玫瑰莓红）
  - 归档隐藏（保留 CSS 规则与禁用元数据，暂不展示 UI 入口）：`vscode-light-plus`、`solarized-light`、`catppuccin-latte`、`vscode-dark-plus`、`github-dark`、`one-dark-pro`
- `packages/shared-ui/src/theme/registry.ts`：更新 `THEME_PRESETS` 注册上述 12 套活跃主题（6 浅 + 6 深，含 `shikiThemeId`、`usesProductBrand: false` 与 `preview` 色块），同时将 6 套退场主题设置为 `enabled: false` 以隐藏入口而不删除代码。

**步骤**：

1. 在 `presets/upstream/<id>/theme.css` 写入 10 套高辨识度独立主题色板（不添加 `[data-product]` 覆盖），并将 6 套旧版主题放在同级目录，通过各自的 `enabled: false` 禁用。
2. 通过注册表组合元数据和无前缀变量字典，以 `enabled` 过滤主题，保留既有色卡接口。
3. 运行 `theme-contrast.test.ts` 与 `theme-runtime.test.ts`，在两端目视回归全部 12 套主题。

**验收**：
- [x] PolyQuota 打开外观设置即可显示全部启用主题的色卡，选择新主题时加载相应 CSS。
- [x] 通过无 DOM 接口读取产品覆盖及状态色，导出键名省略 CSS 的双连字符。

- [x] 未改动 `ThemeSettingsPanel.vue` 代码，两端设置页外观选择器自动呈现全部 6 套浅色与 6 套深色活跃主题（6 套归档旧主题入口已隐藏且样式代码保留），侧栏 `ThemeQuickSwitch` 当前主题名随切换自动同步。
- [x] 两款产品逐一应用全部 10 套独立主题，色卡与主题 CSS 一致且不受 `data-product` 影响。
- [x] `theme-contrast.test.ts` 对全部 14 组产品/主题组合（`default-light` 双产品 + `default-dark` 双产品 + 10 套独立主题）及全部 12 套主题下的明暗状态色执行 WCAG 2.1 AA（≥ 4.5:1）断言全部通过。

---

## 阶段 6：供应商与产品图标深浅色适配及全量验收

**前置依赖**：阶段 5 完成。渲染分层机制、资产改色红线、产品 5 场景规范与元数据模型见[供应商与产品图标深浅色适配](./design.md#61-供应商与产品图标深浅色适配)。

**步骤与交付物**：

1. **视觉评审与参数定稿**：供应商/接入点方案与产品图标架构均已锁定（PolyQuota `#2F7CF6`、GraphAgent `#9366FF`；升级标准矢量母版的节点/四角星/连线粗细与画布占比；托盘无描边双极性；`.ico` 小帧 `0.25px` 细描边、资源管理器/桌面大帧直出纯原图；应用内侧栏与供应商大图标 `34×34` 托底同形同尺寸并采用主色 `10%` 半透明混入前景；启动屏 `84×84` 超大圆角矩形额外叠加深浅自适应外阴影 `20% / 24px / +8px`），在视觉评审后最终核对后落地代码。
2. **供应商与接入点图标适配（大小图标分层 + `currentColor` 生效）**：
   - 将官方深色变体 `opencode-dark.svg`（来源 `opencode.ai/brand`）与 `kimi-dark.svg`（来源 OmniRoute `kimi-logomark-dark.svg`）纳入 `packages/shared-ui/src/assets/icon/` 并通过 SVG XML 规范校验；
   - 在 [presentation.ts](../../../../packages/shared-ui/src/presentation.ts) 落地 `IconAssetMeta`（`light` / `dark`、`kind: "monochrome" | "color" | "self-backed"`、`plate: "theme" | "none" | "high-contrast"`、`source`）与按极性解析逻辑；
   - 新增 `packages/shared-ui/src/components/BrandGlyph.vue`（`monochrome` 走 CSS `mask-image` + `currentColor` 继承文字色，其余走 `<img>`），改造 `ProviderMark.vue`（大图标主题柔和底板、`self-backed` 免叠框、外部 URL 走 `--surface-icon-plate`）、`RichSelect.vue`（下拉小图标去硬底板）与 `TagToggleGroup.vue`（筛选芯片 14px 去硬底板）。
3. **产品图标母版升级、多 DPI 动态托盘与 Electron/UI 接线**：
   - 更新 `docs/common/icon-design/` 下的纯矢量标准母版（`polyquota.svg`、`polyquota-white.svg`、4 档状态 SVG、`graphagent.svg`、`graphagent-white.svg`、`graphagent-construction.svg`）、`product-family-review.svg` 与 `docs/common/icon-design/README.md`，落定新主色（`#2F7CF6` / `#9366FF`）与放大后的节点/四角星/连线/画布占比（保持母版不含圆角矩形、底色与阴影）；
   - 扩展 `apps/polyquota/scripts/small-icon.mjs`、`generate-icons-electron.mjs` 与 `apps/graph-agent/scripts/generate-icons-electron.mjs`：`.ico` 小尺寸帧（`16/20/24/32px`）基于纯矢量叠加 `0.25px` 细浅色描边，大尺寸帧（`40/48/64/256px`）及 Linux `.png` 直接输出升级后的纯矢量原图（不加底色和阴影）；PolyQuota 托盘仅针对 4 档状态（`green/orange/red/unknown`）按浅/深极性封装 Windows 多帧 `.ico`（`tray-{tone}{,-dark}.ico`，内嵌 `16/24px` 小图优化帧 + `32/256px` 全尺寸标准帧）与 Linux 全尺寸 `256px` PNG（`polyquota-{tone}{,-dark}.png`），不输出散落托盘 PNG，运行双产品 `icons:generate` 并同步 `icons-manifest.json`；
   - 更新 `apps/polyquota/src/platform/electron/quota-chrome.ts` 与 `main.ts`：通过 `nativeTheme.shouldUseDarkColorsForSystemIntegratedUI`（Linux 回退 `shouldUseDarkColors`）与 `nativeTheme.on("updated", ...)` 实时切换无描边浅/深动态托盘图标（Windows 加载多帧 `.ico` 原生匹配 DPI，Linux 加载全尺寸 `.png`）；
   - 更新 `AppShell.vue`（左侧导航栏 Logo 外形与尺寸对齐 `ProviderMark` 的 `34×34px` / 圆角 `8px` / 内图 `22×22px`，窄屏 `28×28px`，CSS 叠加主色 `10%` 半透明混入前景的圆角矩形包裹纯矢量母版）与 `StartupUpgradeOverlay.vue` / `StartupGate.vue`（Splash 升级为 `84×84px` 超大圆角矩形包裹 `56×56px` 纯矢量，同款 `10%` 半透明主色底 + 深浅自适应外阴影 `20% / 24px / +8px`）。
4. **全量验证与视觉回归**：执行 `packages/shared-ui` 图标解析与 XML 校验单测、`apps/polyquota` 托盘极性/DPI 单测、工作区 `pnpm format:check`、`pnpm typecheck`、`pnpm test`、`pnpm build`、`pnpm package`，并在 PolyQuota 与 GraphAgent 的 Web 与 Electron 正式入口（含浅/深 Windows 任务栏与系统托盘）执行全量视觉回归。

**验收**：

- [x] 视觉评审参数已确认（小图 `0.25px` 细描边、圆角矩形半透明主色/前景色混入、启动屏 `>64px` 外阴影），且全部第三方内置资产满足改色红线并通过 SVG XML 规范校验。
- [x] 大图标场景（供应商管理页、用量卡片）中，单色与彩色图标在主题柔和底板内清晰协调、`self-backed` 图标（`zai`、`kimi`）无双层边框冲突、外部自定义 URL 始终走 `--surface-icon-plate` 安全托底、缺图或加载失败回退名称首字符。
- [x] 小图标场景（`RichSelect` 下拉与 `TagToggleGroup` 筛选芯片）无杂乱白底贴纸：`monochrome` 图标经 `mask-image` + `currentColor` 自动跟随常规/选中/禁用文字色，`opencode` / `kimi` 随极性切换官方深浅变体，仅外部自定义 URL 保留紧凑安全托底。
- [x] 两款产品纯矢量标准母版已升级新主色（`#2F7CF6` / `#9366FF`）与更大的节点/四角星/连线粗细及画布占比；静态应用图标（小帧 `0.25px` 细描边、大帧纯矢量直出无底色无阴影）在浅/深壁纸、资源管理器及浅/深任务栏均清晰可辨，固定态与运行态一致；PolyQuota 任务栏进度条上方主体辨识清晰。
- [x] PolyQuota 系统托盘采用无描边双极性资产，在浅色与深色 Windows 任务栏（含独立于应用内主题的系统浅/深切换）下自动热切换，Windows `.ico`（16/24px 优化 + 32/256px 全尺寸）与 Linux 全尺寸 PNG 均线条锐利无发虚，绿（3 格）/ 橙（2 格）/ 红（1 格）/ 未知 4 档动态额度清晰可辨。
- [x] 两款产品应用内左侧导航栏（`34×34` / 圆角 `8px` 与 `ProviderMark` 同形同尺寸，主色 `10%` 半透明叠加前景）与启动 Splash（`84×84` 超大圆角矩形 + 深浅自适应外阴影 `20% / 24px / +8px`）在全部 6 浅 + 6 深主题下清晰可辨、具有立体层次感，无暗色沉底或生硬白块。
- [x] `theme-contrast.test.ts` 与工作区全量 `pnpm format:check`、`pnpm typecheck`、`pnpm test`、`pnpm build` 全部通过。
- [x] PolyQuota 与 GraphAgent 的 `pnpm package`（或分别执行 `pnpm package:polyquota`、`pnpm package:graph-agent`）均构建成功。
- [x] 两款产品在以下矩阵均无视觉截断、不可读文字、白底残留或图标消失问题：
  - 产品默认主题：`default-light`（PolyQuota 蓝 / GraphAgent 紫）与 `default-dark`（PolyQuota 深蓝 / GraphAgent 深紫）；
  - 独立内置主题：浅色 `github-light`（翡翠绿）、`one-light`（Atom 紫）、`ayu-light`（琥珀橙）、`vitesse-paper`（棉纸深松墨）、`sakura-pink`（樱花亮玫粉）；深色 `vscode-dark-2026`（钢青蓝 `#297AA0`）、`catppuccin-mocha`（Mauve 紫）、`solarized-dark`（孔雀青）、`everforest-dark`（森林苔绿）、`rose-pine-dark`（玫瑰莓红），均不随产品变色；
  - 宽屏（≥ 1280px）、中等宽度（900px）与最小受支持窄屏（720px）；
  - 模态框（`AuthDialog`、`ConnectionDialog`、`FormDialog`、详情弹框）、下拉浮层（`RichSelect`、`DropdownMenu`、`ThemeQuickSwitch`）与折叠面板（`CollapsiblePanel`）。
