# PolyQuota 与 GraphAgent 配色规范、深浅模式与主题系统设计

本文承接[共用 UI、组件与项目结构详细设计](../design.md)及[交互优化与紧凑桌面 Token 规范](../../../graph-agent/ui/interaction-refinement/design.md#12-紧凑桌面工具-token-规范)，统一定义两款产品的 Design Token CSS 变量体系、浅色/深色外观模式、产品默认主题与编辑器主题配色机制，以及全仓分散硬编码颜色的收口规则。包边界与运行形态遵循[项目架构](../../../architecture.md)；分批交付顺序与验收清单见[实施方案](./implementation-plan.md)。

---

## 1. 现状问题与收口范围

按当前源码审计，配色与样式体系存在四类结构性缺口：

1. **主题作用域过窄**：[共用样式](../../../../packages/shared-ui/src/styles.css) 在 `:root` 与 `.app-shell` 重复声明基础变量，产品紫主题 `.theme-purple` 仅挂在 `.app-shell` 节点上。原生 `<dialog>::backdrop`（如 [FormDialog.vue](../../../../packages/shared-ui/src/components/FormDialog.vue)）、`body` 背景、浏览器原生控件及挂载在 `document.body` 的浮层无法继承 `.app-shell` 的主题覆盖。
2. **分散硬编码颜色（23 个文件）**：大量中性灰、边框、状态色、浮层阴影与半透明遮罩直接写入样式文件，无法随明暗或主题切换：
   - 公共包（10 处）：[styles.css](../../../../packages/shared-ui/src/styles.css)、[RichSelect.vue](../../../../packages/shared-ui/src/components/RichSelect.vue)、[CollapsiblePanel.vue](../../../../packages/shared-ui/src/components/CollapsiblePanel.vue)、[ConfigField.vue](../../../../packages/shared-ui/src/components/ConfigField.vue)、[DropdownMenu.vue](../../../../packages/shared-ui/src/components/DropdownMenu.vue)、[CredentialsPage.vue](../../../../packages/shared-ui/src/credentials/CredentialsPage.vue)、[TagToggleGroup.vue](../../../../packages/shared-ui/src/components/TagToggleGroup.vue)、[SegmentedControl.vue](../../../../packages/shared-ui/src/components/SegmentedControl.vue)、[ConnectionDialog.vue](../../../../packages/shared-ui/src/providers/ConnectionDialog.vue)、[FormDialog.vue](../../../../packages/shared-ui/src/components/FormDialog.vue)。
   - PolyQuota（1 处）：[apps/polyquota/ui/src/styles.css](../../../../apps/polyquota/ui/src/styles.css)（双环轨道、三档配额条与徽章、禁用态、详情弹框阴影等）。
   - GraphAgent（11 处）：[_mixins.scss](../../../../apps/graph-agent/ui/src/styles/_mixins.scss) 中的编译期静态 SCSS 颜色常量（`$border-faint`、`$border-input`、`$surface-soft`、`$text-subtle`、`$danger*`），以及 `_base.scss`、`_catalog.scss`、`_custom-providers.scss`、`_editor.scss`、`_pricing.scss`、`_scope.scss`、[CustomProviderEditor.vue](../../../../apps/graph-agent/ui/src/pages/CustomProviderEditor.vue)、[TestChatPage.vue](../../../../apps/graph-agent/ui/src/pages/TestChatPage.vue)（含 `--omnichat-bg-color: #fff`）、[ActivityPanel.vue](../../../../apps/graph-agent/ui/src/pages/ActivityPanel.vue)、[ModelRequestRuleEditor.vue](../../../../apps/graph-agent/ui/src/pages/ModelRequestRuleEditor.vue)。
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
    Tokens["tokens.css + presets/default.css + presets/upstream.css<br/>语义 Design Token 契约"]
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
| `--surface-icon-plate` | 供应商和产品图标容器的中性底板色，仅用于[图标专项评审](#61-供应商与产品图标适配)确认的展示位 | 浅色参考 `--surface`，深色可评审浅色托底 |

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

五类状态各成一组（`solid` / `fg` / `bg` / `border`），由 `[data-color-scheme="light"]` 与 `[data-color-scheme="dark"]` 提供默认实现，允许特定主题微调。

| 令牌分组 | Token 列表 | 浅色默认值（Light） | 深色默认值（Dark） | 典型消费处 |
| --- | --- | --- | --- | --- |
| Success（成功 / 健康） | `--status-success` / `-fg` / `-bg` / `-border` | `#16a34a` / `#117a43` / `#e8f8ef` / `#86d9af` | `#22c55e` / `#4ade80` / `#132d21` / `#1f5138` | 已连接状态点、已启用胶囊、保存成功提示、健康配额 |
| Warning（警告 / 注意） | `--status-warning` / `-fg` / `-bg` / `-border` | `#f59e0b` / `#a64d08` / `#fff4e0` / `#fcd34d` | `#f59e0b` / `#fbbf24` / `#332611` / `#664b19` | 过期/陈旧横幅、目录警告、未识别套餐、注意档配额、侧栏待续办角标 |
| Danger（错误 / 危险） | `--status-danger` / `-fg` / `-bg` / `-border` / `-emphasis` | `#ef4444` / `#c4231c` / `#fef2f2` / `#fecaca` / `#991b1b` | `#ef4444` / `#f87171` / `#381a1c` / `#6e2c30` / `#fca5a5` | 错误提示、删除按钮悬停、令牌过期、危险/极危配额 |
| Info（信息 / 供应商默认） | `--status-info` / `-fg` / `-bg` / `-border` | `#2563eb` / `#1858c8` / `#eff6ff` / `#bfdbfe` | `#3b82f6` / `#60a5fa` / `#17273d` / `#294770` | 全局信息条、供应商默认来源徽章、蓝色标签 |
| Neutral（停用 / 未知） | `--status-neutral` / `-fg` / `-bg` / `-border` | `#94a3b8` / `#526071` / `#f1f5f9` / `#dde3ec` | `#71717a` / `#a1a1aa` / `#2c2c30` / `#3f3f46` | 未连接状态点、已停用胶囊、旧版套餐标签、未知配额 |
| 控件轨道 | `--track-bg` / `--switch-track` / `--switch-thumb` / `--control-disabled-bg` | `#e5e9f0` / `#cbd5e1` / `#ffffff` / `#bac1cd` | `#3a3d42` / `#4b5058` / `#e5e7eb` / `#4b5058` | 进度条底槽、双环轨道、开关滑轨与圆钮、禁用发送按钮 |
| 阴影海拔 | `--shadow-card` / `--shadow-card-hover` / `--shadow-popover` / `--shadow-modal` / `--shadow-toast` / `--shadow-knob` | 轻灰阴影（透明度 `0.04`–`0.14`） | 深黑阴影（透明度 `0.28`–`0.55`），卡片依靠边框而非重阴影区分层次 | 卡片、下拉浮层、模态框、全局消息、开关圆钮 |

### 3.6 产品与第三方组件桥接规则

1. **PolyQuota 配额语义桥接**（[apps/polyquota/ui/src/styles.css](../../../../apps/polyquota/ui/src/styles.css)）：
   - 配额档位颜色通过专用别名引用状态 Token，保留[产品族图标设计](../../icon-design/README.md)定义的三档语义（>50% 绿、20–50% 橙、≤20% 红）：
     - `--quota-ok: var(--status-success)` / `--quota-ok-text: var(--status-success-fg)` / `--quota-ok-bg: var(--status-success-bg)`
     - `--quota-warning: var(--status-warning)` / `--quota-warning-text: var(--status-warning-fg)` / `--quota-warning-bg: var(--status-warning-bg)`
     - `--quota-danger: var(--status-danger)` / `--quota-danger-text: var(--status-danger-fg)` / `--quota-danger-bg: var(--status-danger-bg)`
     - `--quota-critical-ring: var(--status-danger-emphasis)`
     - `--quota-unknown: var(--status-neutral)` / `--quota-unknown-text: var(--status-neutral-fg)`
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

export type LightThemeId =
  | "default-light"
  | "vscode-light-plus"
  | "github-light"
  | "solarized-light"
  | "catppuccin-latte"
  | "one-light";

export type DarkThemeId =
  | "default-dark"
  | "vscode-dark-plus"
  | "github-dark"
  | "solarized-dark"
  | "catppuccin-mocha"
  | "one-dark-pro";

export type ThemeId = LightThemeId | DarkThemeId;

export interface ThemePreference {
  mode: ColorMode;          // 默认 "system"
  lightTheme: LightThemeId; // 默认 "default-light"
  darkTheme: DarkThemeId;   // 默认 "default-dark"
}

export interface ThemePresetMeta {
  id: ThemeId;
  family: "default" | "vscode" | "github" | "solarized" | "catppuccin" | "one";
  label: string;
  description: string;
  scheme: ResolvedColorScheme;
  /** 对应 @shikijs/themes (tm-themes) 主题 ID，用于溯源与后续代码块高亮联动 */
  shikiThemeId: string;
  /** 是否受 data-product 产品主色覆盖：仅 default-light 与 default-dark 为 true */
  usesProductBrand: boolean;
  /** 主题卡缩略色预览（L0 画布 / L1 表面 / 强调色 / 选中色；产品默认主题按 product 取对应主色） */
  preview: {
    canvas: string;
    surface: string;
    accent: string;
    selected: string;
    text: string;
  };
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
   - 启动时序：在 [apps/polyquota/ui/src/main.ts](../../../../apps/polyquota/ui/src/main.ts) 与 [apps/graph-agent/ui/src/main.ts](../../../../apps/graph-agent/ui/src/main.ts) 顶部导入样式后、调用 `createApp()` 之前，同步执行 `initTheme({ product })` 读取 `localStorage` 镜像并在首帧前写入 `<html>` 属性；服务客户端就绪后调用 `hydrateTheme()` 拉取 `/api/v1/appearance` 对齐权威配置并刷新镜像，后续切换写透至后端配置与镜像。
3. **Electron 窗口初始底色与 `nativeTheme.themeSource` 协调**：
   - 两端主进程在创建 `BrowserWindow` 前从已初始化的 profile 设置读取 `"appearance"`，据此设置 `nativeTheme.themeSource`（`"system" | "light" | "dark"`），并在运行时 `/api/v1/appearance` 更新后同步刷新 `nativeTheme.themeSource`。
   - PolyQuota（[apps/polyquota/src/platform/electron/main.ts](../../../../apps/polyquota/src/platform/electron/main.ts)）已采用 `show: false` + `ready-to-show`；GraphAgent（[apps/graph-agent/src/platform/electron/main.ts](../../../../apps/graph-agent/src/platform/electron/main.ts)）同步补齐 `show: false` + `ready-to-show`。
   - 两端创建 `BrowserWindow` 时，结合已保存模式与 `nativeTheme.shouldUseDarkColors` 选择初始 `backgroundColor`：深色使用 `#1e1e1e`（匹配 `default-dark`），浅色使用 `#f3f3f3`（匹配 `default-light`），消除深色模式启动瞬间的白屏闪烁。

---

## 5. 内置主题体系与 Shiki 提取规范

### 5.1 产品默认主题与上游冻结主题的分离规则

1. 在 `presets/default.css` 中，将应用映射后的 VS Code Light+ 和 VS Code Dark+ 色板各复制一份，注册为独立的 Default Light（`default-light`）和 Default Dark（`default-dark`）。初版保留复制所得的中性色，以[第 5.2 节](#52-首批-6-组-12-套内置主题色表)的对应色值替换品牌填充、悬停、文字、选中和强调底色。品牌边框和焦点环由替换后的品牌色派生。PolyQuota 使用浅／深蓝，GraphAgent 使用浅／深紫。
2. 后续为贴合产品 UI 调整配色时，使用 `default.css` 内两个默认主题的专属选择器。两端共用的调整写入对应主题，单产品调整写入该主题与 `data-product` 的组合选择器。
3. 在 `presets/upstream.css` 中保留独立可选的 VS Code Light+（`vscode-light-plus`）和 VS Code Dark+（`vscode-dark-plus`）。两款产品始终使用这两套预设各自的原版蓝色。GitHub、Solarized、Catppuccin 和 One 也沿用现有色板。5 组 10 套编辑器主题以第 5.2 节的应用映射值为冻结基线。

**受控提取与零多余运行时依赖**：

- **不引入 `shiki` 或 `@shikijs/themes` 作为运行时依赖**：前端仅打包轻量静态 CSS 预设（12 套主题压缩后总量 < 5 KB）。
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

### 5.2 首批 6 组 12 套内置主题色表

#### 浅色主题（6 套；仅 `default-light` 按产品应用主色）

| 主题 ID | 类别 / 来源 `shikiThemeId` | `--bg-canvas` | `--surface` | `--surface-subtle` | `--border` / `--border-control` | `--text-primary` / `-secondary` / `-muted` | `--brand-accent` / `-hover` / `-text` | `--brand-selected` / `-soft` |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `default-light`（PolyQuota 默认） | 产品默认（复制自 `light-plus`，可微调） | `#f3f3f3` | `#ffffff` | `#f8f8f8` | `#e0e0e0` / `#cccccc` | `#1f1f1f` / `#424242` / `#616161` | `#0d6ce8` / `#0958c4` / `#0958c4` | `#e6f0ff` / `#eef5ff` |
| `default-light`（GraphAgent 默认） | 产品默认（复制自 `light-plus`，可微调） | `#f3f3f3` | `#ffffff` | `#f8f8f8` | `#e0e0e0` / `#cccccc` | `#1f1f1f` / `#424242` / `#616161` | `#6554c9` / `#5342b8` / `#5342b8` | `#efeafd` / `#f5f2ff` |
| `vscode-light-plus` | 原版冻结 · `light-plus`（原版蓝，不随产品变色） | `#f3f3f3` | `#ffffff` | `#f8f8f8` | `#e0e0e0` / `#cccccc` | `#1f1f1f` / `#424242` / `#616161` | `#007acc` / `#0062a3` / `#005a9e` | `#e4f0fb` / `#eef6fd` |
| `github-light` | 原版冻结 · `github-light` | `#f6f8fa` | `#ffffff` | `#f6f8fa` | `#d8dee4` / `#c8d1da` | `#1f2328` / `#424a53` / `#59636e` | `#0969da` / `#0550ae` / `#0550ae` | `#ddf4ff` / `#eef8ff` |
| `solarized-light` | 原版冻结 · `solarized-light` | `#eee8d5` | `#fdf6e3` | `#f5efdc` | `#ddd6c1` / `#c9c0a6` | `#073642` / `#495e65` / `#52676e` | `#1d72b0` / `#165c8f` / `#145687` | `#dce8ed` / `#e6efe8` |
| `catppuccin-latte` | 原版冻结 · `catppuccin-latte` | `#e6e9ef` | `#eff1f5` | `#e6e9ef` | `#ccd0da` / `#bcc0cc` | `#4c4f69` / `#555873` / `#5c5f77` | `#1e66f5` / `#1554d4` / `#1554d4` | `#dce5fb` / `#e6ecfc` |
| `one-light` | 原版冻结 · `one-light` | `#f0f0f1` | `#fafafa` | `#f2f2f3` | `#dbdbdc` / `#c8c8cc` | `#383a42` / `#4f525e` / `#636773` | `#2e67e0` / `#2254c4` / `#2254c4` | `#e2eafc` / `#edf2fe` |

> PolyQuota 蓝主色由原 `#1475f7`（对白字 4.27:1）微调为 `#0d6ce8`（对白字 4.85:1），色相一致且全场景通过 WCAG 2.1 AA（≥ 4.5:1）。GraphAgent 紫沿用既有 `#6554c9`（对白字 5.73:1）。

#### 深色主题（6 套；仅 `default-dark` 按产品应用主色）

| 主题 ID | 类别 / 来源 `shikiThemeId` | `--bg-canvas` | `--surface` | `--surface-subtle` | `--border` / `--border-control` | `--text-primary` / `-secondary` / `-muted` | `--brand-accent` / `-hover` / `-text` | `--brand-selected` / `-soft` |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `default-dark`（PolyQuota 默认） | 产品默认（复制自 `dark-plus`，可微调） | `#1e1e1e` | `#252526` | `#2d2d30` | `#3c3c3c` / `#4a4a4a` | `#e0e0e0` / `#cccccc` / `#9d9d9d` | `#1362cf` / `#1a71e8` / `#75baff` | `#1c3554` / `#182a42` |
| `default-dark`（GraphAgent 默认） | 产品默认（复制自 `dark-plus`，可微调） | `#1e1e1e` | `#252526` | `#2d2d30` | `#3c3c3c` / `#4a4a4a` | `#e0e0e0` / `#cccccc` / `#9d9d9d` | `#6350c4` / `#715dd4` / `#c2b5ff` | `#2f2752` / `#25203f` |
| `vscode-dark-plus` | 原版冻结 · `dark-plus`（原版蓝，不随产品变色） | `#1e1e1e` | `#252526` | `#2d2d30` | `#3c3c3c` / `#4a4a4a` | `#e0e0e0` / `#cccccc` / `#9d9d9d` | `#0e639c` / `#1177bb` / `#75beff` | `#1f3a54` / `#1c2d3e` |
| `github-dark` | 原版冻结 · `github-dark` | `#0d1117` | `#161b22` | `#21262d` | `#30363d` / `#484f58` | `#e6edf3` / `#c9d1d9` / `#8b949e` | `#1a60d1` / `#1f6feb` / `#79c0ff` | `#1a2c44` / `#152236` |
| `solarized-dark` | 原版冻结 · `solarized-dark` | `#002b36` | `#073642` | `#0d404d` | `#1b4d5a` / `#2a6170` | `#eee8d5` / `#a5b4b4` / `#8fa1a3` | `#186399` / `#1f74b2` / `#6cc4f5` | `#0e4456` / `#0a3948` |
| `catppuccin-mocha` | 原版冻结 · `catppuccin-mocha` | `#181825` | `#1e1e2e` | `#252538` | `#313244` / `#45475a` | `#cdd6f4` / `#bac2de` / `#a6adc8` | `#315cd4` / `#3b6ce7` / `#94bfff` | `#283354` / `#222b47` |
| `one-dark-pro` | 原版冻结 · `one-dark-pro` | `#21252b` | `#282c34` | `#2f343f` | `#3a3f4b` / `#4b5263` | `#dcdfe4` / `#abb2bf` / `#8f98a8` | `#2761bc` / `#2f6fd0` / `#7cc0ff` | `#26374f` / `#233044` |

**对比度基线**：上述全部 14 组产品/主题组合（`default-light` 双产品 + `default-dark` 双产品 + 10 套原版主题）均满足正文/次文/弱文对表面 ≥ 4.5:1、主按钮与悬停态对 `--text-on-brand` ≥ 4.5:1、`--brand-text` 对 `--surface`/`--brand-selected`/`--brand-soft` ≥ 4.5:1；状态语义色浅色与深色基线均 ≥ 4.9:1。


---

## 6. 深色模式专项细节

### 6.1 供应商与产品图标适配

- **供应商图标**沿用现有资产的颜色、轮廓和比例。供应商卡片、下拉选项和筛选芯片优先通过容器底板、边框和留白改善可见性。[ProviderMark.vue](../../../../packages/shared-ui/src/components/ProviderMark.vue) 与 [TagToggleGroup.vue](../../../../packages/shared-ui/src/components/TagToggleGroup.vue) 分别提供容器和图标位。浅色可沿用 `--surface`，深色可用中性浅底作为评审候选。重点核对 Copilot、Grok 等深色图标，Claude、BigModel、Antigravity 等彩色图标，自带底色的 Z.AI 以及自定义图标。`ProviderMark` 缺图或加载失败时继续显示名称首字符。
- 供应商图标只可使用现有资产，或经额外视觉评审确认、且供应商官方发布或明确授权使用的明暗变体。记录变体来源和适用展示位，按 [presentation.ts](../../../../packages/shared-ui/src/presentation.ts) 的图标映射选取。禁止自行反色、滤镜改色、重绘、裁剪或变形，包括单色图标和筛选芯片裸图。没有合适的变体时，通过容器改善可见性。
- **产品图标**沿用 [产品族图标母版](../../icon-design/README.md)。两款产品在 [AppShell.vue](../../../../packages/shared-ui/src/shell/AppShell.vue) 的侧栏 Logo 可评审中性托底、留白和尺寸，使用实际宽屏和窄屏展示效果确认辨识度。PolyQuota Windows 托盘、任务栏进度及其图标生成流程继续遵循现有产品图标规范。
- 图标方案单独做视觉评审。用实际资产和实际展示尺寸对照浅色、深色、悬停和禁用状态，提交展示位截图、处理方式及变体来源。评审通过后实施和验收，做法见[实施方案的图标专项](./implementation-plan.md#阶段-6供应商与产品图标适配及全量验收)。本设计的主题原型用于展示外观交互，图标样例供占位。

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
