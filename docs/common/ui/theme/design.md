# PolyQuota 与 GraphAgent 配色规范、深浅模式与主题系统设计

本文承接[共用 UI、组件与项目结构详细设计](../design.md)及[交互优化与紧凑桌面 Token 规范](../../../projects/interaction-refinement/design.md#12-紧凑桌面工具-token-规范)，统一定义两款产品的 Design Token CSS 变量体系、浅色/深色外观模式、产品默认主题与编辑器主题配色机制，以及全仓分散硬编码颜色的收口规则。包边界与运行形态遵循[项目架构](../../../architecture.md)；分批交付顺序与验收清单见[实施方案](./implementation-plan.md)。

---

## 1. 现状问题与收口范围

按当前源码审计，配色与样式体系存在四类结构性缺口：

1. **主题作用域过窄**：[共用样式](../../../../packages/shared-ui/src/styles/index.scss) 在 `:root` 与 `.app-shell` 重复声明基础变量，产品紫主题 `.theme-purple` 仅挂在 `.app-shell` 节点上。原生 `<dialog>::backdrop`（如 [FormDialog.vue](../../../../packages/shared-ui/src/components/FormDialog.vue)）、`body` 背景、浏览器原生控件及挂载在 `document.body` 的浮层无法继承 `.app-shell` 的主题覆盖。
2. **分散硬编码颜色（23 个文件）**：大量中性灰、边框、状态色、浮层阴影与半透明遮罩直接写入样式文件，无法随明暗或主题切换：
   - 公共包（10 处）：[styles/](../../../../packages/shared-ui/src/styles/index.scss)、[RichSelect.vue](../../../../packages/shared-ui/src/components/RichSelect.vue)、[CollapsiblePanel.vue](../../../../packages/shared-ui/src/components/CollapsiblePanel.vue)、[ConfigField.vue](../../../../packages/shared-ui/src/components/ConfigField.vue)、[DropdownMenu.vue](../../../../packages/shared-ui/src/components/DropdownMenu.vue)、[CredentialsPage.vue](../../../../packages/shared-ui/src/credentials/CredentialsPage.vue)、[TagToggleGroup.vue](../../../../packages/shared-ui/src/components/TagToggleGroup.vue)、[SegmentedControl.vue](../../../../packages/shared-ui/src/components/SegmentedControl.vue)、[ConnectionDialog.vue](../../../../packages/shared-ui/src/providers/ConnectionDialog.vue)、[FormDialog.vue](../../../../packages/shared-ui/src/components/FormDialog.vue)。
   - PolyQuota（1 处）：[apps/polyquota/ui/src/styles/](../../../../apps/polyquota/ui/src/styles/index.scss)（双环轨道、三档配额条与徽章、禁用态、详情弹框阴影等）。
   - GraphAgent（11 处）：[_mixins.scss](../../../../apps/graph-agent/ui/src/styles/_mixins.scss) 中的编译期静态 SCSS 颜色常量（`$border-faint`、`$border-input`、`$surface-soft`、`$text-subtle`、`$danger*`），以及 `_base.scss`、`_catalog.scss`、`_custom-providers.scss`、`_editor.scss`、`_pricing.scss`、`_scope.scss`、[CustomProviderEditor.vue](../../../../apps/graph-agent/ui/src/components/custom-providers/CustomProviderEditor.vue)、[TestChatPage.vue](../../../../apps/graph-agent/ui/src/pages/TestChatPage.vue)（含 `--omnichat-bg-color: #fff`）、[ActivityPanel.vue](../../../../apps/graph-agent/ui/src/components/test-chat/ActivityPanel.vue)、[ModelRequestRuleEditor.vue](../../../../apps/graph-agent/ui/src/components/custom-providers/ModelRequestRuleEditor.vue)。
3. **品牌交互变量语义混用**：现行 `--brand-hover` 同时充当「主按钮悬停背景（配合白字）」与「选中浅底上的品牌文字」。在深色模式下，按钮悬停需要中饱和度填充色，而暗底高亮文字需要高明度浅色，单变量必然导致其中一处对比度不达标。
4. **深色模式资产与宿主缺口**：`copilot.svg`（`fill="#000"`）与 `grok.svg`（`fill="#111827"`）在深色底板上对比度接近零；两产品的 Electron `BrowserWindow` 固定写入浅色 `backgroundColor`（`#f3f4f6` / `#f6f7fa`），且 PolyQuota 生产态 CSP 限制 `script-src 'self'`，防闪烁机制必须规避内联脚本。

---

## 2. 总体架构与根节点契约

### 2.1 分层与数据流

所有颜色、主题预设与外观状态统一归口至 `@astra-conductor/shared-ui`；各产品只声明自身产品标识与入口挂载点，不在业务页面重复定义主题变量。

```mermaid
flowchart TB
  subgraph SharedUI["@astra-conductor/shared-ui"]
    Pref["外观偏好状态<br/>mode / lightTheme / darkTheme"]
    Media["prefers-color-scheme 监听"]
    Resolver["主题解析器 resolveTheme()"]
    Registry["内置主题注册表<br/>6 组 × 浅/深 (12 套预设)"]
    Tokens["tokens.css + presets/{default,upstream}/&lt;id&gt;/{meta.json,theme.css}<br/>编译期变量字典与按需样式"]
    UI["共用外观控件<br/>ThemeSettingsPanel / ThemeQuickSwitch"]
  end

  subgraph DOM["文档根节点 html"]
    Attrs["data-product · data-color-scheme · data-theme<br/>color-scheme: light | dark"]
  end

  subgraph Consumers["样式消费层"]
    SharedStyles["shared-ui/src/styles/<br/>模块化 SCSS 与全部共用组件"]
    PQ["PolyQuota styles/<br/>模块化 SCSS、配额语义映射与设置页"]
    GA["GraphAgent SCSS 与页面<br/>含 @lovekicher/omnichat 桥接"]
  end

  Pref --> Resolver
  Media --> Resolver
  Registry --> Resolver
  Resolver --> Attrs
  Tokens --> Attrs
  UI <--> Pref
  Attrs --> SharedStyles
  Attrs --> PQ
  Attrs --> GA
```

### 2.2 根节点属性契约

主题作用范围从 `.app-shell` 提升至 `document.documentElement`（`<html>`），移除 `.app-shell` 上重复声明的 CSS 变量及 `.theme-purple` 类覆盖。

| 根节点属性 | 允许值 | 职责与优先级 |
| --- | --- | --- |
| `data-product` | `"polyquota" \| "graph-agent"` | 标识当前产品。在主题色板层仅为 `default-light` 与 `default-dark` 选择 PolyQuota 蓝或 GraphAgent 紫产品主色。 |
| `data-color-scheme` | `"light" \| "dark"` | 解析后的实际明暗极性，驱动 `color-scheme`、默认状态语义色、阴影强度及经评审的图标底板。 |
| `data-theme` | `ThemeId`（共 12 个内置值） | 当前生效的具体主题预设，覆盖画布、表面、边框、文字、品牌与交互色令牌。 |

**CSS 选择器层叠顺序（由低到高）：**

1. `:root`：布局/密度静态变量（`--radius-*`、`--control-h-*`）与安全默认浅色基线（等价于 `default-light` + `polyquota`）。
2. `:root[data-color-scheme="light"]` / `:root[data-color-scheme="dark"]`：明暗两套通用状态色、阴影、遮罩与 `color-scheme` 基线。
3. `:root[data-theme="<themeId>"]`：该预设的主题色板（画布、表面、边框、文字、品牌强调色及必要时的主题特化状态色）。
4. 将 `[data-theme="default-light"]` 或 `[data-theme="default-dark"]` 与具体的 `[data-product="polyquota"]` 或 `[data-product="graph-agent"]` 组合为选择器，应用对应产品主色及后续专属微调。其余 10 套编辑器主题只由各自的 `data-theme` 选择器提供色板。

**向后兼容**：[AppShell.vue](../../../../packages/shared-ui/src/shell/AppShell.vue) 的 `AppBrand.theme?: "blue" | "purple"` 保留为可选字段；未显式调用 `initTheme()` 时，`AppShell` 按 `purple -> "graph-agent"`、其余 `-> "polyquota"` 同步写入 `data-product`，避免已有单测与演示入口失色。

---

## 3. Design Token CSS 变量规范

系统沿用现有基础命名（`--bg-canvas`、`--surface`、`--surface-subtle`、`--border`、`--border-subtle`、`--text-primary`、`--text-secondary`、`--text-muted`、`--brand-accent`、`--brand-hover`、`--brand-selected`、`--brand-soft`、`--shadow-card`、`--radius-*`、`--control-h-*`），按以下语义补齐缺失层级并拆分冲突语义。组件样式**只引用语义 Token，禁止直接书写十六进制、RGB/HSL 或命名色字面量**。

### 3.1 表面与层级令牌（Surface）

| Token | 语义与使用范围 | 替代的原硬编码值示例 |
| --- | --- | --- |
| `--bg-canvas` | L0 页面主画布底色、`body` 背景 | `#f4f6fa` |
| `--bg-sidebar` | 左侧主导航栏底色（映射上游 `sideBar.background`） | 沿用 `--surface-subtle` |
| `--surface` | L1 主卡片、模态框、下拉浮层、输入框默认底色 | `#ffffff`、`white`、`#fff` |
| `--surface-subtle` | L2 卡片头、次级内嵌块、只读路径条、价卡分组、开关行底色 | `#f7f9fc`、`#f8fafc` |
| `--surface-soft` | 计数胶囊、停用提示条、头像底色、模型 ID `code` 块 | `#f1f5f9`、`#eef2f6`、`#eef2f7` |
| `--surface-hover` | 侧栏导航项、列表行、次级按钮、折叠头、附加信息按钮悬停底色 | `#eef2f6`、`#eef2f7`、`rgba(15, 23, 42, 0.025)` |
| `--surface-disabled` | 禁用态卡片、禁用输入框与下拉触发器底色 | `#fbfcfd`、`#f8fafc` |
| `--surface-overlay` | 粘性底栏（如 `.editor-sticky-footer`）半透明磨砂底色 | `rgba(255, 255, 255, 0.96)` |
| `--surface-backdrop` | 模态框遮罩（`.modal-backdrop`、`dialog::backdrop`） | `#17203399` |
| `--surface-icon-plate` | 外部自定义或低对比图标容器的高对比安全底板色，见[图标深浅色适配](#61-供应商与产品图标深浅色适配) | 浅色参考 `--surface`，深色采用 `#e8edf4` |

### 3.2 文字与图标令牌（Text）

| Token | 语义与使用范围 | 对比度约束 |
| --- | --- | --- |
| `--text-primary` | 页面主标题 `h1`、卡片标题、正文、输入值、高亮步骤文字 | 对 `--surface` 与 `--bg-canvas` ≥ 7:1（深/浅默认 ≥ 10:1）。Catppuccin Latte 冻结色板的画布组合为 6.57:1。 |
| `--text-secondary` | 次正文、侧栏导航默认文字、表单项说明、次级按钮文字 | 对 `--surface` ≥ 5.5:1 |
| `--text-muted` | 副标题、描述、帮助提示 `.setting-hint`、令牌到期时间 | 对 `--surface` 与 `--bg-canvas` ≥ 4.5:1 |
| `--text-subtle` | 版本号、重置时间、占位符、图标默认前景色、折叠箭头 | 装饰/占位场景 ≥ 3:1；关键可读信息统一改用 `--text-muted` |
| `--text-on-brand` | 实心主按钮 `.primary-action`、选中分段控件、激活步骤圆标前景字 | 对 `--brand-accent` 与 `--brand-hover` 均 ≥ 4.5:1 |

### 3.3 边框与分割线令牌（Border）

| Token | 语义与使用范围 | 替代的原硬编码值示例 |
| --- | --- | --- |
| `--border` | 卡片外框、侧栏右边界、模态框/浮层外框、粘性底栏顶线 | `#dde3ec`、`#e2e8f0` |
| `--border-subtle` | 卡片内部分隔线、列表行横线、表头边框 | `#e8edf4`、`#e8edf3` |
| `--border-faint` | 内嵌轻分组边框（开关行、价卡子分隔） | `#edf1f7`、`#eef2f6` |
| `--border-control` | 输入框、原生 `select`、描边按钮、分段控件、复选标签默认边框 | `#cbd5e1`、`#d4dce7`、`#d8e0ea` |
| `--border-control-hover` | 上述控件与卡片悬停态边框 | `#94a3b8`、`#b7c4d8`、`#cdd6e2` |

### 3.4 品牌与交互强调令牌（Brand）

拆分 `--brand-hover` 的双重职责，新增 `--brand-text` 与 `--brand-border`：

| Token | 语义与使用范围 | 约束 |
| --- | --- | --- |
| `--brand-accent` | 实心主按钮底色、焦点外框、激活开关轨道、选中指示点 | 与 `--text-on-brand` 对比度 ≥ 4.5:1 |
| `--brand-hover` | 实心主按钮悬停底色（**仅用于按钮填充，不再用于浅底文字**） | 与 `--text-on-brand` 对比度 ≥ 4.5:1 |
| `--brand-text` | 品牌高亮文字与链接：侧栏激活项、`.accent-action`、选中选项、覆盖徽章、重置链接 | 对 `--surface`、`--brand-soft` 与 `--brand-selected` 均 ≥ 4.5:1 |
| `--brand-selected` | 侧栏激活项、`RichSelect` 选中项、已选筛选标签与目录选中项底色 | 与 `--surface` 存在清晰色差 |
| `--brand-soft` | `.accent-action`、作用域提示条、设备码展示框、选中端点芯片底色 | 浅色为极浅品牌染色，深色为低亮度暗染色 |
| `--brand-border` | `.accent-action`、选中标签芯片、费用试算卡、激活 Tab 描边 | 替代各处散落的 `color-mix(...)` 与 `#60a5fa` |
| `--focus-ring` | 表单输入焦点外环阴影值 | 浅色 `0 0 0 3px color-mix(in srgb, var(--brand-accent) 16%, transparent)`；深色透明度提升至 `28%` |

### 3.5 状态语义、控件轨道与阴影令牌（Status / Controls / Elevation）

五类状态各成一组（`solid` / `fg` / `bg` / `border`，Danger 另含 `emphasis`）：`[data-color-scheme="light"]` 与 `[data-color-scheme="dark"]` 提供回退默认基线，同时**全部 12 套内置主题均在各自 `:root[data-theme="<id>"]` 块中显式声明与该主题色温及色板协调的 5 组状态色**（`success` / `warning` / `danger` / `info` / `neutral`），避免用量卡片与状态标签在切换主题后因固定通用色而显得突兀。

| 令牌分组 | Token 列表 | 浅色回退基线（`default-light`） | 深色回退基线（`default-dark`） | 典型消费处 |
| --- | --- | --- | --- | --- |
| Success（成功 / 充足） | `--status-success` / `-fg` / `-bg` / `-border` | `#16a34a` / `#117a43` / `#e8f8ef` / `#86d9af` | `#22c55e` / `#4ade80` / `#132d21` / `#1f5138` | 已连接状态点、已启用胶囊、保存成功提示、充足档配额卡与进度条 |
| Warning（警告 / 提醒） | `--status-warning` / `-fg` / `-bg` / `-border` | `#d97706` / `#a64d08` / `#fff4e0` / `#f5c26b` | `#f59e0b` / `#fbbf24` / `#332611` / `#664b19` | 过期/陈旧横幅、目录警告、未识别套餐、提醒档配额卡与进度条、侧栏待续办角标 |
| Danger（错误 / 危险） | `--status-danger` / `-fg` / `-bg` / `-border` / `-emphasis` | `#dc2626` / `#c4231c` / `#fef2f2` / `#fecaca` / `#991b1b` | `#ef4444` / `#f87171` / `#381a1c` / `#6e2c30` / `#fca5a5` | 错误提示、删除按钮悬停、令牌过期、警告/极危档配额卡与进度条 |
| Info（信息 / 主提示） | `--status-info` / `-fg` / `-bg` / `-border` | `#2563eb` / `#1858c8` / `#eff6ff` / `#bfdbfe` | `#3b82f6` / `#60a5fa` / `#17273d` / `#294770` | 全局信息条、供应商默认来源徽章、信息类标签 |
| Neutral（停用 / 未知） | `--status-neutral` / `-fg` / `-bg` / `-border` | `#8592a3` / `#526071` / `#f1f5f9` / `#dde3ec` | `#7e808a` / `#a6a8b0` / `#2e2e33` / `#44454d` | 未连接状态点、已停用胶囊与用量卡顶条/停用提示、旧版套餐标签、未知配额 |
| 控件轨道 | `--track-bg` / `--switch-track` / `--switch-thumb` / `--control-disabled-bg` | `#e5e9f0` / `#cbd5e1` / `#ffffff` / `#bac1cd` | `#3a3d42` / `#4b5058` / `#e5e7eb` / `#4b5058` | 进度条底槽、双环轨道、开关滑轨与圆钮、禁用发送按钮 |
| 阴影海拔 | `--shadow-card` / `--shadow-card-hover` / `--shadow-popover` / `--shadow-modal` / `--shadow-toast` / `--shadow-knob` | 轻灰阴影（透明度 `0.04`–`0.14`） | 深黑阴影（透明度 `0.28`–`0.55`），卡片依靠边框而非重阴影区分层次 | 卡片、下拉浮层、模态框、全局消息、开关圆钮 |

#### 统计分析多色色板（Analytics / Chart Series Palette）

为多序列图表、Token 类型分布条与用量统计卡片提供高色相区分度的专用 8 色色板，统一声明于 `packages/shared-ui/src/theme/tokens.css` 的 `:root`（浅色）与 `:root[data-color-scheme="dark"]`（深色）基线中。**该色板仅区分浅色与深色极性，无需针对各主题预设单独适配**，两款产品（PolyQuota 用量分析图表与 GraphAgent 会话 Token 消耗分布）共用同一定义：

| Token | 色相定位 | 浅色基线（`:root`） | 深色基线（`[data-color-scheme="dark"]`） | 典型消费处 |
| --- | --- | --- | --- | --- |
| `--chart-series-1` | 鲜蓝 | `#0d6ce8` | `#5ca4ff` | 系列 1 · 常规输入 Token |
| `--chart-series-2` | 翠绿 | `#16a34a` | `#4ade80` | 系列 2 · 缓存读取 Token |
| `--chart-series-3` | 琥珀黄 | `#d97706` | `#fbbf24` | 系列 3 · 缓存写入 Token |
| `--chart-series-4` | 亮紫 | `#7c3aed` | `#c084fc` | 系列 4 · 常规输出 Token |
| `--chart-series-5` | 青蓝 | `#0891b2` | `#22d3ee` | 系列 5 · 预留扩展维度 |
| `--chart-series-6` | 玫红 | `#db2777` | `#f472b6` | 系列 6 · 思考推理 Token |
| `--chart-series-7` | 橘红 | `#ea580c` | `#fb923c` | 系列 7 · 预留扩展维度 |
| `--chart-series-8` | 靛蓝 | `#4f46e5` | `#818cf8` | 系列 8 · 预留扩展维度 |

### 3.6 产品与第三方组件桥接规则

1. **PolyQuota 配额语义桥接**（[apps/polyquota/ui/src/styles/index.scss](../../../../apps/polyquota/ui/src/styles/index.scss)）：
   - 用量卡片与总览的 4 类档位（充足绿、提醒橙、警告红、禁用/未知灰）全部通过专用别名消费当前主题的 `--status-*` 令牌，随主题色板同步变化，同时保持[产品族图标设计](../../icon-design/README.md)定义的三档语义（>50% 绿、20–50% 橙、≤20% 红）：
     - `--quota-ok: var(--status-success)` / `--quota-ok-text: var(--status-success-fg)` / `--quota-ok-bg: var(--status-success-bg)`
     - `--quota-warning: var(--status-warning)` / `--quota-warning-text: var(--status-warning-fg)` / `--quota-warning-bg: var(--status-warning-bg)`
     - `--quota-danger: var(--status-danger)` / `--quota-danger-text: var(--status-danger-fg)` / `--quota-danger-bg: var(--status-danger-bg)`
     - `--quota-critical-ring: var(--status-danger-emphasis)`
     - `--quota-unknown: var(--status-neutral)` / `--quota-unknown-text: var(--status-neutral-fg)` / `--quota-unknown-bg: var(--status-neutral-bg)`（覆盖 `.card-tone-unknown::before`、`.is-disabled::before`、`.disabled-note` 与总览默认 `.usage-score-band`）
2. **GraphAgent SCSS 桥接**（[apps/graph-agent/ui/src/styles/_mixins.scss](../../../../apps/graph-agent/ui/src/styles/_mixins.scss)）：
   - 将 `_mixins.scss` 全部静态颜色变量改为指向 Design Token，删除内联十六进制兜底值：
     ```scss
     $border: var(--border);
     $border-subtle: var(--border-subtle);
     $border-faint: var(--border-faint);
     $border-input: var(--border-control);
     $surface: var(--surface);
     $surface-muted: var(--surface-subtle);
     $surface-subtle: var(--surface-subtle);
     $surface-soft: var(--surface-soft);
     $text-secondary: var(--text-secondary);
     $text-subtle: var(--text-muted);
     $danger: var(--status-danger-fg);
     $danger-bg: var(--status-danger-bg);
     $danger-border: var(--status-danger-border);
     ```
3. **GraphAgent `@lovekicher/omnichat` 桥接**（[TestChatPage.vue](../../../../apps/graph-agent/ui/src/pages/TestChatPage.vue)）：
   - 映射全部相关 `--omnichat-*` 变量，消除 `--omnichat-bg-color: #fff` 在深色模式下的白底刺眼问题：
     ```css
     .graph-chat :deep(.omnichat) {
       --omnichat-bg-color: var(--surface);
       --omnichat-text-color: var(--text-primary);
       --omnichat-name-color: var(--text-muted);
       --omnichat-border-color: var(--border);
       --omnichat-other-bg: var(--surface-subtle);
       --omnichat-other-text: var(--text-primary);
       --omnichat-self-bg: var(--brand-selected);
       --omnichat-self-text: var(--text-primary);
       --omnichat-system-bg: var(--surface-soft);
       --omnichat-system-text: var(--text-secondary);
       --omnichat-primary-color: var(--brand-accent);
       --omnichat-primary-hover: var(--brand-hover);
       --omnichat-success-color: var(--status-success);
       --omnichat-warning-color: var(--status-warning);
       --omnichat-error-color: var(--status-danger);
       --omnichat-failed-color: var(--status-danger-fg);
     }
     ```

---

## 4. 浅深模式、主题配对与运行机制

### 4.1 偏好模型与接口契约

在 `packages/shared-ui/src/theme/` 提供与业务服务解耦的主题运行时与 Vue 组合函数：

```ts
export type ProductThemeScope = "polyquota" | "graph-agent";
export type ColorMode = "system" | "light" | "dark";
export type ResolvedColorScheme = "light" | "dark";
export type ThemeFamily = string;
export type LightThemeId = string;
export type DarkThemeId = string;
export type ThemeId = LightThemeId | DarkThemeId;

export interface ThemePreference {
  mode: ColorMode;          // 默认 "system"
  lightTheme: LightThemeId; // 默认 "default-light"
  darkTheme: DarkThemeId;   // 默认 "default-dark"
}

export interface ThemePresetMeta {
  readonly id: ThemeId;
  readonly family: ThemeFamily;
  readonly label: string;
  readonly description: string;
  readonly scheme: ResolvedColorScheme;
  /** 对应 @shikijs/themes (tm-themes) 主题 ID，用于溯源与后续代码块高亮联动 */
  readonly shikiThemeId: string;
  /** 是否受 data-product 产品主色覆盖：仅 default-light 与 default-dark 为 true */
  readonly usesProductBrand: boolean;
  /** 主题卡缩略色预览（由 Vite 插件在编译时直接从对应 theme.css 静态提取，不手工重复维护） */
  readonly preview: {
    canvas: string;
    surface: string;
    accent: string;
    selected: string;
    text: string;
  };
  /** 仅当 usesProductBrand 为 true 时，由 Vite 插件从 [data-product] 规则静态提取产品主色预览 */
  readonly productPreviews?: Readonly<
    Record<ProductThemeScope, Readonly<Partial<ThemePreviewColors>>>
  >;
}
```

**配对解析规则：**

- 首次启动及「恢复默认」使用 `{ mode: "system", lightTheme: "default-light", darkTheme: "default-dark" }`，按系统外观启用 Default Light 或 Default Dark。
- 浅色主题与深色主题独立记忆（`lightTheme` + `darkTheme`）。当 `mode === "system"` 时，操作系统由浅入深自动从 `lightTheme` 切换至 `darkTheme`，保持用户偏好的主题配对而不丢失选择。
- 任意非法、过期或跨极性的存储值按字段分别回退到默认值（`mode -> "system"`、`lightTheme -> "default-light"`、`darkTheme -> "default-dark"`），不抛出未捕获异常。

```mermaid
stateDiagram-v2
  [*] --> Init: main.ts 同步调用 initTheme(product)
  Init --> SystemLight: mode=system 且系统浅色
  Init --> SystemDark: mode=system 且系统深色
  Init --> ForcedLight: mode=light
  Init --> ForcedDark: mode=dark

  state SystemLight {
    [*] --> ApplyLight1: data-color-scheme=light\ndata-theme=pref.lightTheme
  }
  state SystemDark {
    [*] --> ApplyDark1: data-color-scheme=dark\ndata-theme=pref.darkTheme
  }
  state ForcedLight {
    [*] --> ApplyLight2: data-color-scheme=light\ndata-theme=pref.lightTheme
  }
  state ForcedDark {
    [*] --> ApplyDark2: data-color-scheme=dark\ndata-theme=pref.darkTheme
  }

  SystemLight --> SystemDark: matchMedia(prefers-color-scheme) 变暗
  SystemDark --> SystemLight: matchMedia(prefers-color-scheme) 变亮
  SystemLight --> ForcedDark: 用户选深色模式
  SystemDark --> ForcedLight: 用户选浅色模式
  SystemLight --> ForcedLight: 用户选浅色模式
  SystemDark --> ForcedDark: 用户选深色模式
  ForcedLight --> ForcedDark: 用户选深色模式或深色主题卡
  ForcedDark --> ForcedLight: 用户选浅色模式或浅色主题卡
  ForcedLight --> SystemLight: 切回跟随系统且系统浅色
  ForcedLight --> SystemDark: 切回跟随系统且系统深色
  ForcedDark --> SystemLight: 切回跟随系统且系统浅色
  ForcedDark --> SystemDark: 切回跟随系统且系统深色
```

### 4.2 配置文件持久化、CSP 合规防闪烁与 Electron 宿主协调

1. **后端配置文件持久化（权威数据源）**：
   - 遵循[项目架构](../../../architecture.md#2-一条业务请求怎样到达-core)「单一契约来源、统一 Hono 请求通路、不为 Electron 新增绕开 Hono 的业务通道」约束，在 `@astra-conductor/contract/common` 定义 `AppearancePreference` DTO（`mode` 与 kebab-case 主题 ID 纯格式校验）及通用路由 `GET /api/v1/appearance`、`POST /api/v1/appearance`；由 `@astra-conductor/core/http` 提供通用 `createAppearanceRoutes()` 并在两产品 Hono 应用挂载，前端通过 `@astra-conductor/shared-ui/services` 切片调用。
   - 两产品统一写入各自 profile 级 `StoragePort.settings`（键名 `"appearance"`，仅含 `{ mode, lightTheme, darkTheme }`，不含任何凭据或用户标识）：PolyQuota 持久化至 profile 设置存储，GraphAgent 持久化至 `<profile>/app-settings.json`。GraphAgent 桌面端与独立 Web 共用同一 profile，外观偏好自动同步。
   - 新增或移除内置主题时，后端契约仅校验格式而不硬编码主题枚举；渲染端加载到未知或跨极性主题 ID 时按字段回退默认值。
2. **`localStorage` 首屏同步镜像与 CSP 合规防闪烁（Anti-FOUC）**：
   - 使用各产品独立的 `localStorage` 键（`polyquota.appearance.v1` 与 `graphagent.appearance.v1`）作为首屏同步镜像；读写受限时静默降级为内存态。
   - 查证 [page-security.ts](../../../../apps/polyquota/src/platform/electron/page-security.ts) 在生产态施加 `script-src 'self'`，禁止在 `index.html` 编写内联 `<script>`。
   - 启动时序：在 [apps/polyquota/ui/src/main.ts](../../../../apps/polyquota/ui/src/main.ts) 与 [apps/graph-agent/ui/src/main.ts](../../../../apps/graph-agent/ui/src/main.ts) 顶部导入样式后、调用 `createApp()` 之前，同步执行 `initTheme({ product })` 读取 `localStorage` 镜像，等待当前主题样式就绪后写入 `<html>` 属性并挂载应用；服务客户端就绪后调用 `hydrateTheme()` 拉取 `/api/v1/appearance` 对齐权威配置并刷新镜像，后续切换写透至后端配置与镜像。
3. **Electron 窗口初始底色与 `nativeTheme.themeSource` 协调**：
   - 两端主进程在创建 `BrowserWindow` 前从已初始化的 profile 设置读取 `"appearance"`，据此设置 `nativeTheme.themeSource`（`"system" | "light" | "dark"`），并在运行时 `/api/v1/appearance` 更新后同步刷新 `nativeTheme.themeSource`。
   - PolyQuota（[apps/polyquota/src/platform/electron/main.ts](../../../../apps/polyquota/src/platform/electron/main.ts)）已采用 `show: false` + `ready-to-show`；GraphAgent（[apps/graph-agent/src/platform/electron/main.ts](../../../../apps/graph-agent/src/platform/electron/main.ts)）同步补齐 `show: false` + `ready-to-show`。
   - 两端创建 `BrowserWindow` 时，结合已保存模式与 `nativeTheme.shouldUseDarkColors` 选择初始 `backgroundColor`：深色使用 `#1e1e1e`（匹配 `default-dark`），浅色使用 `#f3f3f3`（匹配 `default-light`），消除深色模式启动瞬间的白屏闪烁。

---

## 5. 内置主题体系与 Shiki 提取规范

### 5.1 产品默认主题与上游冻结主题的分离规则

1. 每个主题目录包含同名 ID 的 `meta.json` 与 `theme.css`。注册表递归发现主题，`enabled` 缺省为 true。设置为 false 后，选择器隐藏该主题，已保存的偏好按明暗回退到产品默认主题。目录层级只用于组织文件。
2. 构建工具用 PostCSS 将每份主题 CSS 的顶层主题规则及产品覆盖转换成 `{ base, products }`。字典键去掉两个前导连字符，例如 CSS 的 `--status-success` 对应 `colors["status-success"]`。五个展示色与状态色使用六位十六进制颜色；阴影、焦点环等值保留 CSS 表达式。条件规则和重要声明会触发构建诊断。
3. 注册表同步组合清单和字典。`getThemeColors(id, product)` 返回已合并的产品变量，可在无 DOM 环境读取。设置页使用同一字典生成色卡。基础样式随入口加载，激活主题时按需导入对应 CSS，最新请求加载成功后统一更新根节点属性。加载失败保留已应用的样式，首次启动使用基础样式。开发时编辑主题 CSS 会使对应字典失效并刷新页面，色卡与页面读取同一版本。

**受控提取与零多余运行时依赖**：

- **不引入 `shiki` 或 `@shikijs/themes` 作为运行时依赖**：客户端同步加载预设元数据与变量字典，激活时加载相应的 CSS。
- **确定性 Workbench 键映射规则**：从上游 VS Code / Shiki 主题 JSON 的 `colors` 字段按以下规则提取并经 WCAG AA 对比度校核后固化：

| 本系统 Token | 上游 VS Code / `tm-themes` 主映射键 | 缺失时的推导规则 |
| --- | --- | --- |
| `--bg-canvas` | 浅色：`sideBar.background`；深色：`editor.background`（或更深一层 `sideBar.background`） | 浅色卡片（L1）需高于画布（L0）；深色卡片（L1）需比画布（L0）提亮 4%–6% 形成层次 |
| `--bg-sidebar` | `sideBar.background` | 无声明时取 `--surface-subtle` |
| `--surface` | 浅色：`editor.background`；深色：`sideBar.background` / `editorWidget.background` | 与 `--bg-canvas` 保持可见明度差（ΔL ≥ 3%） |
| `--surface-subtle` | `editorGroupHeader.tabsBackground` / `tab.inactiveBackground` | 由 `--surface` 与 `--bg-canvas` 混合或微调明度得出 |
| `--border` / `--border-subtle` | `sideBar.border` / `panel.border` / `editorGroup.border` | 转为实色低对比灰/主题同色相边界，避免半透明叠加发脏 |
| `--text-primary` / `--text-secondary` / `--text-muted` | `editor.foreground` / `foreground` / `descriptionForeground` | 逐项校验对比度：主文 ≥ 7:1、次文 ≥ 5.5:1、弱文 ≥ 4.5:1（例如 Solarized Light 原生 Base1 `#93a1a1` 对 `#fdf6e3` 仅 2.55:1，必须收深至 `#52676e`） |
| `--brand-accent` / `--brand-hover` / `--brand-text` | `button.background` / `button.hoverBackground` / `focusBorder` / `textLink.foreground` | 按钮填充对白字 ≥ 4.5:1；`--brand-text` 对 `--surface`、`--brand-selected` 与 `--brand-soft` 均 ≥ 4.5:1 |
| `--brand-selected` / `--brand-soft` | `list.activeSelectionBackground` / `editor.selectionBackground` | 保留原主题色相，降低饱和度使其可作为导航与下拉选中底色而不压过文字 |

- **未来代码高亮联动预留**：每套主题在 `ThemePresetMeta.shikiThemeId` 记录精确对应的 `@shikijs/themes` 名称（`default-light` 映射 `light-plus`，`default-dark` 映射 `dark-plus`，其余映射对应上游 ID）。后续 GraphAgent 对话区接入 Shiki 语法高亮时，直接按当前生效主题的 `shikiThemeId` 切换代码块渲染色板。

### 5.2 当前可选主题

以下主题按设置页顺序排列，主色取自 `--brand-accent`。

| 模式 | 名称 | ID | 主色 |
| --- | --- | --- | --- |
| 浅色 | Default Light | `default-light` | PolyQuota `#0d6ce8`、GraphAgent `#6554c9` |
| 浅色 | GitHub Light | `github-light` | `#1a7f37` |
| 浅色 | One Light | `one-light` | `#a626a4` |
| 浅色 | Ayu Light | `ayu-light` | `#b55600` |
| 浅色 | Vitesse Paper | `vitesse-paper` | `#2d5a4c` |
| 浅色 | Sakura Pink | `sakura-pink` | `#d62872` |
| 深色 | Default Dark | `default-dark` | PolyQuota `#1362cf`、GraphAgent `#6350c4` |
| 深色 | VS Code Dark 2026 | `vscode-dark-2026` | `#297aa0` |
| 深色 | Catppuccin Mocha | `catppuccin-mocha` | `#7b47c9` |
| 深色 | Solarized Dark | `solarized-dark` | `#0d6b63` |
| 深色 | Everforest Dark | `everforest-dark` | `#466a22` |
| 深色 | Rosé Pine Dark | `rose-pine-dark` | `#a13d5c` |

### 5.3 新增主题的变量清单

每套主题在自己的 `theme.css` 中通过 `:root[data-theme="<id>"]` 声明下列变量，配套的 `meta.json` 见第 5.1 节。

| 用途 | CSS 变量 |
| --- | --- |
| 画布与表面 | `--bg-canvas`、`--bg-sidebar`、`--surface`、`--surface-subtle`、`--surface-soft`、`--surface-hover`、`--surface-disabled`、`--surface-overlay` |
| 文字 | `--text-primary`、`--text-secondary`、`--text-muted`、`--text-subtle`、`--text-on-brand` |
| 边框 | `--border`、`--border-subtle`、`--border-faint`、`--border-control`、`--border-control-hover` |
| 品牌与焦点 | `--brand-accent`、`--brand-hover`、`--brand-text`、`--brand-selected`、`--brand-soft`、`--brand-border`、`--focus-ring` |
| 成功 | `--status-success`、`--status-success-fg`、`--status-success-bg`、`--status-success-border` |
| 警告 | `--status-warning`、`--status-warning-fg`、`--status-warning-bg`、`--status-warning-border` |
| 危险 | `--status-danger`、`--status-danger-fg`、`--status-danger-bg`、`--status-danger-border`、`--status-danger-emphasis` |
| 信息 | `--status-info`、`--status-info-fg`、`--status-info-bg`、`--status-info-border` |
| 中性 | `--status-neutral`、`--status-neutral-fg`、`--status-neutral-bg`、`--status-neutral-border` |

色卡读取 `--bg-canvas`、`--surface`、`--brand-accent`、`--brand-selected` 和 `--text-primary`。这五项及全部状态色使用六位十六进制颜色；品牌描边、焦点环可使用 CSS 表达式。代码读取变量字典时省略 `--`，例如 `getThemeColors(id, product)["status-success"]`。

控件轨道、阴影和遮罩默认继承 `tokens.css` 的明暗基线。需要调整轨道时，可在主题中覆盖 `--track-bg` 和 `--switch-track`。

**对比度基线**：当前全部 14 组产品/主题组合（`default-light` 双产品 + `default-dark` 双产品 + 10 套独立主题）均满足正文对表面 ≥ 7:1、次文 ≥ 5.5:1、弱文 ≥ 4.5:1、主按钮与悬停态对 `--text-on-brand` ≥ 4.5:1、`--brand-text` 对 `--surface`/`--brand-selected`/`--brand-soft` ≥ 4.5:1；全部 12 套主题的 5 组状态色均满足文字前景对背景/`--surface`/`--surface-subtle` ≥ 4.5:1 且实心状态色对 `--surface` ≥ 3.0:1。

---

## 6. 深色模式专项细节

### 6.1 供应商与产品图标深浅色适配

图标适配按**所有权边界（第三方供应商图标 vs 自有产品族图标）**与**展示尺寸层级（大图标容器 vs 小图标无框 / 系统托盘）**分层设计，不再在深色模式下对所有图标一刀切套用亮白底板。

```mermaid
flowchart TD
  SRC["图标来源"] --> V["第三方供应商 / 接入点图标"]
  SRC --> P["自有产品图标（PolyQuota / GraphAgent）"]

  V --> V1["monochrome 单色 SVG<br/>CSS mask-image + currentColor"]
  V --> V2["官方双变体 SVG<br/>opencode / kimi 按极性切 light/dark"]
  V --> V3["color 彩色透明标 / self-backed 自带底框"]
  V --> V4["外部自定义 URL（颜色未知）"]

  V1 & V2 & V3 --> L["大图标（34×34 卡片/管理页）<br/>主题柔和底板（self-backed 免叠框）"]
  V1 & V2 & V3 --> S["小图标（RichSelect 18–20px / 芯片 14px）<br/>去硬底板，直接渲染或跟随文字色"]
  V4 --> HC["始终高对比托底<br/>--surface-icon-plate"]

  P --> P1["静态 OS 图标（桌面 / 开始菜单 / 资源管理器 / 任务栏）<br/>小帧 0.25px 细浅色描边 · 大帧纯矢量直出（无底色无阴影）"]
  P --> P2["系统托盘（PolyQuota 16–32px 动态额度）<br/>无描边 · OS 任务栏极性实时切换浅/深像素版"]
  P --> P3["应用内图标（侧栏 34×34 · Splash 84×84）<br/>纯矢量母版 + 10% 半透明主色叠加前景圆角矩形（Splash 额外加自适应外阴影）"]
```

#### 6.1.1 资产保真与改色边界

- **第三方供应商图标**：只使用官方发布或明确授权的资产及官方明暗变体，完整保留原有轮廓、比例与品牌配色；禁止自行反色、CSS 滤镜（`filter: invert()` 等）改色、重绘、裁剪、变形或替换品牌色。唯一允许的资产颜色修改仅限两项：
  1. 删除不透明 PNG 的纯白或纯黑背景（仅去底透明，不改前景像素与配色）；
  2. 将单色 SVG 的主要填充/描边（`fill` / `stroke`）改为 `currentColor`，由渲染层按主题文字色承接，不引入自定义硬编码色值。
- **自有产品族图标**（PolyQuota / GraphAgent）：母版归属本仓库 [产品族图标设计](../../icon-design/README.md)，允许在**严格锁定几何比例与品牌色相**的前提下，衍生深色主题高明度矢量变体、OS 静态圆角徽章母版以及深/浅双极性超小像素托盘资产。
- 所有内置 SVG 资产必须满足严格 XML 1.0 规范（如注释内不含 `--`），并在 `packages/shared-ui/test/` 持续回归校验。

#### 6.1.2 供应商与接入点图标：渲染基元与大小图标分层

##### 解决 `<img>` 屏蔽 `currentColor` 的渲染机制

浏览器对 `<img src="...svg">` 施加独立文档隔离，SVG 内部的 `currentColor` 无法继承父级 CSS `color` 而始终退化为纯黑 `#000000`。为使全部 8 个已改写为 `currentColor` 的单色 SVG（`openai`/`codex`、`anthropic`、`xai`、`grok`、`moonshot`、`github`、`copilot`、`api-key`）在小图标场景下无需贴白色底板即可融入全部 12 套浅/深主题，在 `packages/shared-ui/src/components/` 引入共用渲染基元 `BrandGlyph.vue`：

- `kind === "monochrome"`：使用 CSS `mask: var(--glyph-url) center / contain no-repeat; background-color: currentColor;` 渲染（Vite 打包为 `data:` 或 `'self'`，完全符合 PolyQuota `img-src 'self' data:` CSP，且不使用 `filter` 滤镜）。图标自动继承容器文字色（常规 `--text-primary` / `--text-secondary`、选中 `--brand-text`、禁用随父级降透明度）。
- `kind === "color" | "self-backed"` 或外部自定义 URL：继续使用 `<img>` 渲染；具备官方 `dark` 变体（`opencode`、`kimi`）时按当前极性切换资产，加载失败由 `ProviderMark` 回退首字符占位。

##### 大图标 vs 小图标容器策略

| 展示位 | 尺寸与承载组件 | `monochrome`（单色） | 官方双变体（`opencode`、`kimi`） | `color`（彩色透明标） | `self-backed`（`zai`） | 外部自定义 URL |
| --- | --- | --- | --- | --- | --- | --- |
| **大图标 · 管理页与卡片** | `34×34` 容器 / `20–22px` 图（[ProviderMark.vue](../../../../packages/shared-ui/src/components/ProviderMark.vue) `size="md"`，覆盖供应商管理页、用量卡、自定义供应商列表） | 主题柔和底板（浅 `--surface` / 深 `--surface-subtle` + `1px` `--border`）+ `currentColor` 承接 `--text-primary` | 按极性切换官方 `light` / `dark` SVG；`opencode` 走主题柔和底板，`kimi` 自带圆角底框采用 `plate: "none"` 免双层框 | 主题柔和底板（浅 `--surface` / 深 `--surface-subtle` + `1px` `--border`），不再在深色下铺刺眼亮白 `#e8edf4` 方块 | `plate: "none"`，不叠外层底板（自带深底与 `#B7BCBF` 描边，直接贴合圆角） | 强制高对比安全托底 `--surface-icon-plate`（浅 `--surface` / 深 `#e8edf4`）+ `1px` `--border` |
| **小图标 · 下拉列表** | `18–20px` 槽 / `15–16px` 图（[RichSelect.vue](../../../../packages/shared-ui/src/components/RichSelect.vue)） | **无硬底板**：`mask-image` + `currentColor` 跟随行文字色（常规 `--text-primary`、选中 `--brand-text`） | **无硬底板**：按极性切换 `opencode-dark.svg` / `kimi-dark.svg` | **无硬底板**：透明底直接渲染 | **无硬底板**：自带圆角框直接渲染（`16×16`） | **紧凑安全托底**：保留 `20×20` `--surface-icon-plate` 圆角底（内图 `14×14`）防未知深色外链隐身 |
| **小图标 · 筛选芯片** | `14×14` 图（[TagToggleGroup.vue](../../../../packages/shared-ui/src/components/TagToggleGroup.vue)） | **无硬底板**：`mask-image` + `currentColor` 跟随芯片文字色 `--text-secondary` | **无硬底板**：按极性切换官方 `light` / `dark` SVG | **无硬底板**：透明底直接渲染 | **无硬底板**：自带圆角框直接渲染 | **紧凑安全托底**：`16×16` `--surface-icon-plate` 圆角底（内图 `12×12`） |

##### 深浅图片元数据模型与内置资产清单

在 [presentation.ts](../../../../packages/shared-ui/src/presentation.ts) 中以结构化元数据作为渲染分派与极性切换的唯一数据源：

```ts
export interface IconAssetMeta {
  /** 浅色背景主资产（无官方深色变体时的默认资产）。 */
  readonly light: string;
  /** 官方发布或明确授权的深色背景变体；缺省时复用 light。 */
  readonly dark?: string;
  /** 视觉与渲染类别：单色（走 mask-image + currentColor）/ 彩色透明标 / 自带实色底板。 */
  readonly kind: "monochrome" | "color" | "self-backed";
  /**
   * 容器托底策略：
   * - theme：大图标采用主题柔和容器（--surface / --surface-subtle），小图标去硬底板
   * - none：自带实色底板与边界，大/小图标均不额外叠底板
   * - high-contrast：大/小图标均使用高对比中性底板（--surface-icon-plate，深色 #e8edf4），用于外部自定义 URL
   */
  readonly plate: "theme" | "none" | "high-contrast";
  /** 资产来源、许可证与允许改色说明。 */
  readonly source: string;
}
```

- 解析接口（`resolveProviderIcon`、`resolveOfferingIcon`、`resolveCustomProviderIcon`）按极性透出完整解析结果 `{ src, kind, plate }`（保持字符串快捷读取或过渡兼容）；自定义供应商未填 URL 且 `templateKind === "new-api"` 时解析为 `newapi` 元数据；用户显式填写的外部 `icon` URL 固定采用 `kind: "color"`、`plate: "high-contrast"`。
- 当前全部 19 项内置图标元数据清单：

| `iconKey` | 浅色主资产 | 深色变体 (`dark`) | `kind` | `plate` | 来源与允许改色记录 |
| --- | --- | --- | --- | --- | --- |
| `openai` / `codex` | `openai.svg` | —（走 `currentColor`） | `monochrome` | `theme` | OmniRoute `openai.svg`（MIT）；单色改 `currentColor` |
| `anthropic` | `anthropic.svg` | —（走 `currentColor`） | `monochrome` | `theme` | OmniRoute `anthropic.svg`（MIT）；单色改 `currentColor` |
| `claude` | `claude.svg` | —（品牌暖橙 `#D97757` 明暗均清晰） | `color` | `theme` | OmniRoute `claude.svg`（MIT）；未修改 |
| `google` | `google.svg` | —（官方四色 G） | `color` | `theme` | OmniRoute `google.svg`（MIT）；未修改 |
| `antigravity` | `antigravity.png` | —（透明底高亮彩色渐变） | `color` | `theme` | Antigravity 官网；未修改 |
| `gemini` | `gemini.svg` | —（官方四色星标） | `color` | `theme` | OmniRoute `gemini.svg`（MIT）；未修改 |
| `zai` | `zai.svg` | —（自带深黑底 + `#B7BCBF` 亮灰描边 + 白 Z） | `self-backed` | `none` | ZCode `logo-zai.svg`；未修改 |
| `bigmodel` | `bigmodel.svg` | —（内置纯白菱形与蓝紫渐变，深底对比鲜明） | `color` | `theme` | ZCode `logo-bigmodel.svg`；未修改 |
| `xai` | `xai.svg` | —（走 `currentColor`） | `monochrome` | `theme` | OmniRoute `xai.svg`（MIT）；原始 `currentColor` |
| `grok` | `grok.svg` | —（走 `currentColor`） | `monochrome` | `theme` | OmniRoute `grok.svg`（MIT）；单色改 `currentColor` |
| `moonshot` | `moonshot.svg` | —（走 `currentColor`） | `monochrome` | `theme` | OmniRoute `moonshot.svg`（MIT）；原始 `currentColor` |
| `kimi` | `kimi.svg`（黑底白 K） | `kimi-dark.svg`（官方白底黑 K + 蓝点） | `self-backed` | `none` | OmniRoute `kimi-logomark-light.svg` / `kimi-logomark-dark.svg`；未修改 |
| `deepseek` | `deepseek.svg` | —（品牌蓝 `#4D6BFE`） | `color` | `theme` | OmniRoute `deepseek.svg`（MIT）；未修改 |
| `github` | `github.svg` | —（走 `currentColor`） | `monochrome` | `theme` | Primer Octicons `mark-github-24.svg`（MIT）；单色改 `currentColor` |
| `copilot` | `copilot.svg` | —（走 `currentColor`） | `monochrome` | `theme` | GitHub 官网；单色改 `currentColor` |
| `opencode` | `opencode.svg`（浅底 `#211E1E`） | `opencode-dark.svg`（官方深底 `#F1ECEC` + `#4B4646`） | `color` | `theme` | `opencode.ai/brand`（经 ZCode）`model-provider-opencode-light/dark.svg`；未修改 |
| `api-key` | `api-key.svg` | —（走 `currentColor`） | `monochrome` | `theme` | 仓库自绘通用钥匙矢量；单色改 `currentColor` |
| `newapi` | `newapi.png` | —（180×180 透明底高亮青紫粉渐变） | `color` | `theme` | New API `web/public/logo.png`；未修改 |
| 外部自定义 URL | 用户配置 URL | 无 | `color` | `high-contrast` | 外部输入，大小场景统一走 `--surface-icon-plate` 安全托底 |

#### 6.1.3 产品图标全场景适配（PolyQuota & GraphAgent）

##### 0. 标准纯矢量母版升级（新主色 + 更饱满的几何体量）

旧版母版采用深蓝（`#164BDD`）与深紫（`#6423D9`），在深色界面与深色 Windows 任务栏（`#101010` / `#202020`）上对比度仅 **1.65–2.45:1**，且 `1.4–1.6px` 细连线与 `r=5.2` 节点在小尺寸下偏细。本次对**不使用超小尺寸像素优化的标准母版**同步完成两项升级，并坚持**矢量母版只含纯图形，圆角矩形、半透明底色与矩形外阴影全部在展示/大帧打包层叠加**：

- **提亮产品基准主色至深浅双端对比度平衡区（相对亮度 `~0.22`）**：
  - **PolyQuota 亮钴蓝 `#2F7CF6`**：对纯白 **3.94:1**、浅任务栏 **3.39:1**、深任务栏 `#202020` **4.14:1**、深画布 `#1E1E1E` **4.24:1**、Everforest Dark **3.17:1**；
  - **GraphAgent 亮电光紫 `#9366FF`**：对纯白 **3.76:1**、浅任务栏 **3.24:1**、深任务栏 `#202020` **4.33:1**、深画布 `#1E1E1E` **4.43:1**、Everforest Dark **3.32:1**。
- **增大标准图标的节点/四角星、连线粗细与画布占比（`viewBox="0 0 64 64"`）**：
  - **PolyQuota 标准版**：严格保持 120° 三等分节点与中央三格卡片几何，外围圆环半径 `25.992 → 26.6`，节点圆半径 **`5.2 → 6.2`**，圆环与连线宽度 **`1.6 → 2.8`**，中央卡片放大至 `26.4×26.4`，整体画布占比提升至 **91.4% × 95.0%**；
  - **GraphAgent 标准版**：严格保持正四面体旋转 `(12°, 8°, 35°)` 平面投影与质心四角星关系，整体等比放大 `1.095×` 并垂直居中，四个顶点圆半径 **`5.2 → 6.2`**（与 PolyQuota 一致），中央弧形四角星直径 **`15.0 → 21.0`**，轮廓连线宽度 **`1.6 → 3.0`**，画布占比从 83.0%×84.8% 提升至 **92.4% × 94.4%**。

以下按 5 类实际呈现表面分别定义定稿方案：

##### 1. 默认应用图标与任务栏图标（`.ico` / Linux `.png` / 窗口图标）

操作系统在桌面、开始菜单、安装器、资源管理器与未运行时的固定任务栏读取单一静态文件，利用 `.ico` 原生多帧机制按尺寸分别渲染（均基于同一份升级版纯矢量母版由 `icons:generate` 生成）：

- **小尺寸帧（`16 / 20 / 24 / 32px`，任务栏、窗口标题栏、小列表）**：不加圆角矩形底框，在纯图形底层叠加 **`0.25px`（按 24px 显示换算，viewBox 约 `0.67` 单位）抗锯齿极细浅色外描边**（淡品牌白，`0.90` 不透明度，底层外扩不侵占原图笔画）。配合提亮后的 `#2F7CF6` / `#9366FF` 主色与加粗线条，在浅色任务栏（`#EEEEEE`）自然融入、深色任务栏（`#202020` / `#101010`）边缘利落，且 PolyQuota 在 Windows 任务栏进度条（`win.setProgressBar()` 绿/黄/红底条）上方保持清晰辨识。
- **大尺寸帧（`40 / 48 / 64 / 256px` 及 Linux `256/512px` `.png`，桌面快捷方式、资源管理器、开始菜单、安装器）**：**直接输出升级后的纯矢量原图，不加圆角矩形底色与阴影**——提亮主色搭配加粗连线与更大节点/四角星后，在浅/深壁纸与资源管理器大图标下本身已清晰可辨。
- 运行态 `BrowserWindow({ icon })` 复用同一份 `.ico` / `.png`，确保“固定任务栏 ↔ 运行态”零视觉跳变。

##### 2. 系统托盘图标（PolyQuota 动态额度托盘 16–32px）

系统托盘属于超小透明图标场景（Windows 100% DPI 仅 `16×16`、150% DPI 为 `24×24`），Windows 托盘仅对 **`16px` 与 `24px`** 采用专用小尺寸像素优化布局（`small-icon.mjs` `createSmallIconSvg`，不含 `32px`），**不加任何外描边或背景底板方块**，以在 `16px` 下保持最干净锐利的 1px 像素网格；更大尺寸（`32px+`）及 Linux 托盘直接使用升级后的全尺寸标准纯矢量几何（仅按浅/深极性适配色板）。托盘背景极性跟随 **OS 系统任务栏主题**而非应用内主题设置（用户在深色 Windows 任务栏下把应用设为浅色主题时，托盘背景仍为深色）：

- **OS 托盘极性检测与实时监听**：
  - Windows 主进程（[apps/polyquota/src/platform/electron/main.ts](../../../../apps/polyquota/src/platform/electron/main.ts)）使用 Electron `nativeTheme.shouldUseDarkColorsForSystemIntegratedUI`（对应 Windows 注册表 `SystemUsesLightTheme`，独立于应用自身的 `nativeTheme.themeSource`）；Linux 平台回退 `nativeTheme.shouldUseDarkColors`。
  - 监听 `nativeTheme.on("updated", () => applyQuotaChrome())`，系统切换浅/深任务栏时立即热更新 `tray.setImage()`，无需重启。
- **无描边双极性 × 4 档额度动态资源（保持 3 绿 / 2 橙 / 1 红 / 未知 语义不变）**：

| 托盘极性 | 结构框（圆环、连线、3 节点、1px 卡片边框） | 中央卡片内槽与未亮条 | 4 档动态额度条色值（相对内槽对比度） |
| --- | --- | --- | --- |
| **浅色托盘**（Win11 浅灰 `#EEEEEE`） | 新品牌亮钴蓝 `#2F7CF6`（与产品主色一致） | 纯白 `#FFFFFF` | 绿 `#168C4B`（3 条，4.30:1）· 橙 `#E5780B`（2 条，2.99:1）· 红 `#D93025`（1 条，4.77:1）· 未知 `#8C99AD`（3 条） |
| **深色托盘**（Win11 `#202020` / Win10 `#101010` / Linux 深顶栏） | 高明度亮蓝 `#7CB0FF`（对 `#202020` **7.38:1**，对 `#101010` **8.62:1**） | 深蓝灰内槽 `#141923` + 未亮槽 `#263042`（与 `#7CB0FF` 边框对比度 **7.97:1**，杜绝 16px 下浅边框与白底融边） | 绿 `#34D399`（3 条，**9.16:1**）· 橙 `#FBBF24`（2 条，**10.54:1**）· 红 `#F87171`（1 条，**6.36:1**）· 未知 `#94A3B8`（3 条，**6.86:1**） |

- **精简打包策略（Windows `.ico` + Linux 全尺寸 `.png`）**：扩展 [small-icon.mjs](../../../../apps/polyquota/scripts/small-icon.mjs) 与 [generate-icons-electron.mjs](../../../../apps/polyquota/scripts/generate-icons-electron.mjs)，仅针对 4 档实际托盘状态（`green / orange / red / unknown`）输出资源，消除散落的多尺寸托盘 PNG：Windows 端每档状态按浅/深极性封装为 1 个多帧 `.ico`（`tray-{tone}{,-dark}.ico`，内嵌 `16 / 24px` 小图优化帧 + `32 / 256px` 全尺寸标准帧，由 Win32 `LoadImage` 按系统 DPI 原生匹配）；Linux 端直接读取全尺寸 `256px` PNG（`polyquota-{tone}{,-dark}.png`）。
- **GraphAgent 托盘预留**：GraphAgent 当前无系统托盘；后续新增时沿用无描边双极性像素策略（浅托盘 `#9366FF` / 深托盘 `#C0A6FF`）。

##### 3. 应用内侧栏 Logo（`AppShell.vue`）与启动 Splash（`StartupUpgradeOverlay.vue`）

应用内场景覆盖全部 12 套浅/深主题，纯矢量母版与展示容器完全解耦，圆角矩形、半透明底色与外阴影均在展示层由 CSS 叠加：

- **左侧导航栏 Logo（`AppShell.vue`）**：外形和尺寸与供应商大图标托底（`ProviderMark`，宽屏 `34×34px`、圆角 `--radius-md` `8px`、`inset 1px` 边框、内图 `22×22px`；窄屏 `≤720px` 为 `28×28px`、圆角 `7px`、内图 `18×18px`）保持完全一致；仅底板与内描边配色改用**产品主色混入 `15%` 主题前景色（`--text-primary`）后的 `10%` 半透明版本**与侧栏背景混合，内图直接渲染纯矢量母版。
- **启动屏幕 Splash（`StartupUpgradeOverlay.vue` / `StartupGate.vue`，`>64px` 超大图标，默认容器 `84×84px` / 圆角 `21px` / 内图 `56×56px`）**：
  - 在纯矢量母版外叠加与侧栏同配色的半透明主色圆角矩形（`10%` 不透明度 + `15%` 前景色混入）；
  - 额外叠加随深浅色模式自适应的矩形外阴影（默认强度 **`20%`**、模糊 **`24px`**、垂直偏移 **`+8px`**）：**浅色模式下使用深色柔和分层阴影**增强立体与层次感；**深色模式下使用主色提亮柔光叠加深落影**。



### 6.2 原生控件与滚动条

- `:root[data-color-scheme="light"]` 设置 `color-scheme: light`，`:root[data-color-scheme="dark"]` 设置 `color-scheme: dark`，确保 `<select>`、`<input type="time">`、`checkbox` 及默认滚动条与当前极性一致。
- 统一为可滚动容器配置细滚动条样式（`scrollbar-color: var(--border-control) transparent; scrollbar-width: thin;` 及对应 `::-webkit-scrollbar-*` 令牌），使滚动条与 Solarized、Catppuccin 等带色相主题协调。

---

## 7. 外观切换入口与交互原型

两款产品均提供一级「设置」页与侧栏底部快捷入口，采用**一套共用组件 + 两类入口**满足两端一致体验：

| 共用组件 | 位置与适用产品 | 能力与交互规则 |
| --- | --- | --- |
| `ThemeSettingsPanel.vue` | 嵌入 PolyQuota [SettingsView.vue](../../../../apps/polyquota/ui/src/pages/SettingsView.vue)（置顶为「外观与主题」卡）与 GraphAgent [SettingsPage.vue](../../../../apps/graph-agent/ui/src/pages/SettingsPage.vue) | 顶部三段 `SegmentedControl`（附太阳/月亮/太阳月亮组合图标）切换「跟随系统 / 浅色 / 深色」；下方分「浅色主题」与「深色主题」两组可视化色卡，列表**完全从主题注册表配置动态读取**（新增主题无需修改选择器组件），显示实时生效标签与「恢复默认」按钮。所有修改即时生效并持久化至 profile 配置文件（同步更新 `localStorage` 镜像），与 PolyQuota 下方「自动刷新」的手动保存按钮解耦。 |
| `ThemeQuickSwitch.vue` | 挂载于 [AppShell.vue](../../../../packages/shared-ui/src/shell/AppShell.vue) 侧栏底部版本号上方（**PolyQuota 与 GraphAgent 两个产品均默认开启**） | 紧凑触发按钮显示当前外观模式图标（太阳/月亮/组合图标）与模式名称（跟随系统 / 浅色 / 深色）；点击展开上方浮层（支持方向键、`Enter`、`Esc` 关闭并焦点归位、点击外部关闭），仅提供「跟随系统 / 浅色 / 深色」模式切换，并在底部展示当前生效主题名称与「更换主题」入口按钮（点击跳转至对应产品的设置页），避免后续主题扩充后干扰深浅色快捷切换；窄屏（`≤ 720px`）折叠为模式图标按钮。 |

**交互细则：**

- **所见即所得切换**：在「浅色」或「深色」模式下，点击另一极性的主题色卡（例如深色态点击 `GitHub Light`），自动将 `mode` 切换为目标极性并更新对应槽位（`lightTheme`）。在「跟随系统」模式下，点击当前未生效极性的主题色卡仅更新该极性的配对偏好，同时在卡右上角显示“已保存为浅色／深色主题，系统切换后生效”。
- **无障碍**：色卡组使用 `role="radiogroup"` 与 `role="radio"` / `aria-checked`，支持方向键切换；`prefers-reduced-motion: reduce` 下禁用主题切换过渡，避免大面积闪烁。


---

## 8. 分散颜色收口映射与对比度校验

### 8.1 全仓硬编码颜色收口分类

| 归属模块 | 涉及文件 | 主要收口动作 |
| --- | --- | --- |
| 共用基础与按需模式样式 | `packages/shared-ui/src/styles/`（拆分原 1245 行 `styles.css`） | 全局入口仅保留无业务原语（`_base`、`_layout`、`_buttons`、`_primitives`），跨产品页面级模式拆为按需子入口 `styles/patterns/`（`settings-card`、`provider-list`、`dialog`，弹窗类名去业务化为 `.dialog-surface` / `.dialog-form-panel`），单组件私有样式收回对应 `.vue`，PolyQuota 专有样式归位产品包；移除 `.app-shell` 重复变量与颜色耦合，全部字面色值改为语义 Token。 |
| 共用组件与共用页 | `AppShell.vue`、`ProviderMark.vue`、`AuthDialog.vue`、`RichSelect.vue`、`CollapsiblePanel.vue`、`ConfigField.vue`、`DropdownMenu.vue`、`TagToggleGroup.vue`、`SegmentedControl.vue`、`CredentialsPage.vue`、`ConnectionDialog.vue`、`FormDialog.vue`、`ActionButton.vue` | 清除全部字面色值与 `var(--x, #hex)` 中的旧兜底色；`RichSelect` 浮层与 `DropdownMenu` 统一使用 `--shadow-popover`；`RichSelect` 的 `tone-blue/green/amber/neutral` 映射到 `--status-*`。单组件内较短 `<style>` 块保留普通 CSS，不强制转 SCSS。 |
| PolyQuota 样式 | `apps/polyquota/ui/src/styles/`（拆分原 836 行 `styles.css`） | 按职责拆分重写为模块化 SCSS（`_overview`、`_toolbar`、`_quota-card`、`_detail-modal`）；双环轨道、进度条、三档状态文字与胶囊、卡片顶条、禁用态、`plan-tag`、开关控件、详情弹窗阴影与保存提示统一改用 `--quota-*`、`--track-bg`、`--status-*` 与 `--shadow-modal`。 |
| GraphAgent 样式与页 | `_mixins.scss`、`_base.scss`、`_catalog.scss`、`_custom-providers.scss`、`_editor.scss`、`_pricing.scss`、`_scope.scss`、`CustomProviderEditor.vue`、`TestChatPage.vue`、`ActivityPanel.vue`、`ModelRequestRuleEditor.vue` | `_mixins.scss` 静态常量全面转 CSS 变量；清除 `rgba(255,255,255,0.96)`（改 `--surface-overlay`）、`#fff7ed`/`#fffbeb`（改 `--status-warning-bg`）、`#16a34a`（改 `--status-success`）等残留；补齐 `@lovekicher/omnichat` 全部颜色变量桥接；删除 `_base.scss` 窄屏 `.app-shell.theme-purple` 改为 `:root[data-product="graph-agent"] .app-shell`。 |

### 8.2 主题隔离与对比度校验

1. **主题定义隔离**：原始色值字面量统一维护在 `packages/shared-ui/src/theme/`（`tokens.css`、`presets/*.css`、`registry.ts`）与图标资产（`assets/`）中；业务与共用组件样式通过语义 Token 消费。
2. **对比度校验单测**：在 `packages/shared-ui/test/theme-contrast.test.ts` 按主题注册表动态遍历全部已注册预设（含 `default-light` / `default-dark` 的双产品变体）与浅/深状态色，执行 WCAG 2.1 AA（≥ 4.5:1）自动计算断言，后续微调默认主题或新增主题时即时拦截低对比度配色。

---

## 9. 已决事项

以下设计决策已确认并合入正文及[实施方案](./implementation-plan.md)：

| 编号 | 决策项 | 确认方案 |
| --- | --- | --- |
| D1 | 外观偏好持久化位置 | 持久化至各产品后端 profile 配置文件（通过通用 `/api/v1/appearance` 写入 profile 级 `StoragePort.settings`：PolyQuota profile 设置 / GraphAgent `app-settings.json`），同时以 `localStorage` 作为首屏无闪烁同步镜像，Electron 主进程启动时预读并联动 `nativeTheme.themeSource`。 |
| D2 | 侧栏快捷切换与设置页入口范围 | PolyQuota 与 GraphAgent 两个产品均在 `AppShell` 侧栏底部提供 `ThemeQuickSwitch`（仅提供带太阳/月亮图标的深浅模式切换、当前主题名称展示及「更换主题」跳转按钮），并均在一级「设置」页挂载完整 `ThemeSettingsPanel`。 |
