# GraphAgent 正式聊天页转正与三段式主侧栏设计

在 MSG-1、服务端工具、提示词系统及受限 Chat 闭环（Agent Loop 与核心文件工具）就绪后，原 `TestChatPage.vue` 转为 GraphAgent 正式版聊天页。同时将错误内嵌在聊天页内的会话列表迁出至应用左侧主侧栏，建立“顶部「新建对话」、中部可滚动对话与项目任务列表、底部固定管理菜单”的 Harness 主侧栏结构。

| 属性 | 内容 |
| --- | --- |
| 类型与主责 | UI 架构调整与模块转正 · GraphAgent 前端与共用壳（`shared-ui`） |
| 涉及产品与模块 | GraphAgent Web 与 Electron（直接修改）、PolyQuota Web 与 Electron（`AppShell` 兼容回归）· `packages/shared-ui`、`apps/graph-agent/ui` |
| 关联领域与产品阶段 | [06 工作台与外部对接](../../graph-agent/design/06_workspace-and-integrations.md#1-导航与首页) · [07 模式与环境](../../graph-agent/design/07_modes-and-environment.md#45-侧栏与工作台交互要点) · [共用 UI 设计](../../common/ui/design.md#3-页面和组件) · [路线图 1.2](../../graph-agent/roadmap.md#步骤-12-私聊与群聊机制) 与 [2.1](../../graph-agent/roadmap.md#步骤-21-基础-agent-loop-与文件终端工具) |
| 实施入口 | [阶段与验收](./implementation-plan.md) · [全仓库专项索引](../README.md) |

## 1. 起点与影响范围

当前前端存在两处与正式产品设计不一致的问题：

1. **命名与文案停留在试聊期**：页面文件 `apps/graph-agent/ui/src/pages/TestChatPage.vue`、组件目录 `apps/graph-agent/ui/src/components/test-chat/`、测试文件 `apps/graph-agent/ui/test/test-chat-page.test.ts` 及页眉工程副标题仍沿用测试对话命名。
2. **双层侧栏挤压主工作区且跨页丢失会话视角**：会话列表被嵌套在 `TestChatPage.vue` 的 `.graph-chat-workspace > aside.chat-sidebar` 内，与 `AppShell` 左侧导航形成两层并列侧栏；切换到模型配置、供应商、凭据管理或设置页后，聊天页卸载，侧栏不再展示会话列表或后台运行态。

| 模块与入口 | 处理方式 | 本次责任 |
| --- | --- | --- |
| `packages/shared-ui/src/shell/AppShell.vue` | 扩展 | 新增可选 `harness` 三段式布局、桌面折叠控制与窄屏左滑抽屉；保持默认 `standard` 布局兼容 PolyQuota |
| `packages/shared-ui/src/components/icons/` | 新增 | 补充 `panel-left`（侧栏折叠/展开）与 `menu`（窄屏抽屉开关）线性图标 |
| `apps/graph-agent/ui/src/App.vue` | 修改 | 装配根级 `useChatWorkspace`、`GraphAgentSidebar` 与三段式 `AppShell`；路由标识由 `"home"` 改为 `"chat"`，统一收口 `mayLeave()` 守卫 |
| `apps/graph-agent/ui/src/components/chat/`（迁自 `test-chat/`） | 迁移并新增 | 迁移全部 22 个现有组件与组合式函数；新增 `use-chat-workspace.ts`、`GraphAgentSidebar.vue`、`SidebarConversationList.vue`、`SidebarProjectsPlaceholder.vue` |
| `apps/graph-agent/ui/src/pages/ChatPage.vue`（迁自 `TestChatPage.vue`） | 迁移并收敛 | 移除内嵌会话栏、重复「新对话」按钮、冗余「模型配置」按钮与过渡文案，收口为单列满高对话工作区 |
| `apps/graph-agent/ui/test/chat-page.test.ts`（迁自 `test-chat-page.test.ts`） | 迁移并扩展 | 更新导入路径与用例断言；补充侧栏、折叠抽屉、跨页跳转与 `mayLeave()` 守卫测试 |
| `apps/graph-agent/src/platform/electron/main.ts` | 调整窗口尺寸 | 桌面默认窗口尺寸由 `1180×830` 调整为 `1440×900`（`minWidth: 820, minHeight: 600`） |
| `apps/polyquota/ui/src/App.vue`、`apps/polyquota/src/platform/electron/main.ts` | 回归 | 不改代码，确认默认 `standard` 布局（190px 宽、`<= 720px` 顶部导航）及默认 `1280×800` 窗口尺寸无视觉与行为回归 |

## 2. 正式版聊天页转正重命名与页面收敛

### 2.1 文件与标识迁移对照

| 变更前路径 / 标识 | 变更后路径 / 标识 | 说明 |
| --- | --- | --- |
| `apps/graph-agent/ui/src/pages/TestChatPage.vue` | `apps/graph-agent/ui/src/pages/ChatPage.vue` | 正式版聊天主页面 |
| `apps/graph-agent/ui/src/components/test-chat/`（22 个文件） | `apps/graph-agent/ui/src/components/chat/` | 正式聊天域专属组件与组合式函数 |
| `apps/graph-agent/ui/test/test-chat-page.test.ts` | `apps/graph-agent/ui/test/chat-page.test.ts` | 页面与对话流集成测试 |
| `apps/graph-agent/ui/test/chat-thinking.test.ts` 等引用 | 同步改为 `../src/components/chat/...` | 清理代码与测试中的 `test-chat` 导入路径 |
| `App.vue` 路由状态 `active = ref("home")` | `active = ref("chat")` | 统一以 `"chat"` 标识对话主视图，移除原底部独立「对话」一级导航项 |

已归档的历史专项设计保持当时的文件记录，不受本轮代码重命名回溯改写。

### 2.2 `ChatPage.vue` 页面减负规则

- **单列满高布局**：删除 `<aside class="chat-sidebar">` 与 `.graph-chat-workspace` 两列网格；对话消息区直接铺满主内容区可用高度（`height: 100dvh` 减去精简页眉与边距，消除双层侧栏与固定 `150px` 偏移假设）。
- **精简正式页眉**：
  - 左侧：当前会话标题（空白新对话草稿态显示「新对话」），旁置紧凑 `Chat 模式` 标签；当桌面侧栏处于折叠态时，在标题最左侧渲染「展开侧栏」图标按钮（`panel-left`）与快捷「新建对话」图标按钮。
  - 右侧：保留「环境与请求预览」开关与开发态「数据回放」开关。
  - 移除原页眉重复的「新对话」按钮、冗余的「模型配置」按钮及工程过渡副标题；无可用模型时的空状态仍保留「读取目录」与「前往模型配置」修复入口。
- **既有能力与测试钩子**：保留 `OmniChatApp`、`ChatComposer`、模型/端点/思考选型、草稿与已完成回答保护、`ChatPreviewDrawer`、`ChatReplayBar` 以及消息流链接安全拦截。原内嵌侧栏的 `data-testid`（`chat-conversation-sidebar`、`chat-conversation-item`、`chat-new-conversation`）随 DOM 迁入主侧栏组件，语义保持不变。

## 3. 主侧栏三段式架构与 `AppShell` 扩展契约

### 3.1 `AppShell` 双布局结构

`AppShell` 继续作为共用壳组件，通过可选 `sidebarLayout` 区分两款产品的侧栏结构，壳组件本身不持有任何产品业务状态或会话接口。

```mermaid
flowchart TD
    SHELL["AppShell (packages/shared-ui)"] --> STD["standard 模式（默认 · PolyQuota）<br/>侧栏 190px · 窗口默认 1280×800"]
    SHELL --> HAR["harness 模式（GraphAgent）<br/>侧栏 280px · 可折叠 · 窗口默认 1440×900"]

    STD --> S_TOP["品牌区"]
    STD --> S_NAV["顶部主导航<br/>用量 / 供应商 / 凭据管理 / 设置"]
    STD --> S_FOOT["底部脚栏<br/>ThemeQuickSwitch + 版本号"]

    HAR --> H_TOP["顶区（固定）<br/>品牌区 + 右侧版本号 + 折叠按钮<br/>#sidebar-top（新建对话）"]
    HAR --> H_MID["中区（唯一可滚动区）<br/>#sidebar-body<br/>对话分组 + 项目分组（当前占位）"]
    HAR --> H_BOT["底区（固定 · 顶边框分隔）<br/>管理导航：模型配置 / 供应商 / 凭据管理<br/>脚栏：ThemeQuickSwitch + #sidebar-footer-actions（设置）"]
```

### 3.2 `AppShell` 新增 Props、Events、Slots 与图标

```ts
export interface AppShellProps {
  brand: AppBrand;
  navigation: readonly NavigationItem[];
  activeId: string;
  width?: "wide" | "normal";
  showThemeSwitch?: boolean;
  /** 侧栏布局模式，默认 "standard" 保持既有行为。 */
  sidebarLayout?: "standard" | "harness";
  /** 桌面端是否允许折叠侧栏，仅 harness 模式下生效，默认 false。 */
  sidebarCollapsible?: boolean;
  /** 桌面端侧栏受控折叠状态。 */
  sidebarCollapsed?: boolean;
  /** 窄屏顶部栏显示的当前页标题，缺省取品牌名。 */
  mobileTitle?: string;
}

// Emits 新增：
// "update:sidebarCollapsed": [collapsed: boolean]

// Slots 新增：
// #sidebar-top             顶区主动作容器（固定不滚动）
// #sidebar-body            中区滚动容器（flex: 1; min-height: 0; overflow-y: auto）
// #sidebar-footer-actions  底部脚栏外观切换器右侧同行按钮区（如「设置」）
// #mobile-bar-actions      窄屏精简顶栏右侧快捷动作
```

图标注册表 `packages/shared-ui/src/components/icons/` 新增两个 24×24 线性图标：`panel-left`（桌面侧栏折叠/展开）与 `menu`（窄屏抽屉开关）。

### 3.3 三段分区交互规则

1. **顶区（固定，不随列表滚动）**
   - 品牌行：GraphAgent 紫色底板图标与产品名称，**版本号 `v<version>` 紧邻产品名称右侧展示**（仅 `harness` 模式；`standard` 模式仍保留在底栏），行尾右侧放置桌面端侧栏折叠按钮（`panel-left`，`aria-label="收起侧栏"`）。
   - 通栏「新建对话」按钮：带 `plus` 图标与「新建对话」文案，采用 `--brand-soft` 底色、`--brand-border` 描边与 `--brand-text` 文字；当 `active === "chat"` 且 `activeConversationId === null` 时进入轻激活态（`--brand-selected`）。
2. **中区（唯一可滚动区，`flex: 1; min-height: 0; overflow-y: auto`）**
   - **对话（Chat）分组**：
     - 分组头支持折叠/展开（带箭头与 `aria-expanded`），右侧在首次或后台刷新时显示轻量加载状态。
     - 条目按服务端 `updatedAt DESC` 排列，单行截断显示 `title || "新对话"`（完整标题写入 `title` 属性）。
     - 行首预留状态指示位，按服务端 `activityStatus` 优先级展示：`running` 动态运行指示、`failed` 警示色点、`completed_unread` 预留未读圆点槽位（待 MSG-4 启用）、`idle` 保持纯净不占视觉噪音。
     - 行尾 `···` 操作按钮在悬停、键盘聚焦、选中或菜单展开时显现，点击打开**弹出式浮层菜单**（固定定位，按触发按钮对齐并在底部空间不足时自动向上翻转，点击外部、滚动列表或按 `Esc` 立即关闭，不占列表高度向下挤压）：包含「重命名」、「归档」（禁用占位，提示「后续版本开放」）与「删除」（`activityStatus === "running"` 时禁用）。重命名在原会话行标题位就地单行编辑（`maxlength="256"`，`Enter` 保存、`Esc` 取消，不撑高行高）；删除通过确认弹框执行永久删除。
     - 空态展示「发送第一条消息后，会话将保存在这里。」；列表读取失败时在分组内显示错误摘要与重试入口。
   - **项目（Projects）分组（当前占位，后续接入 Work）**：
     - 分组头同样支持折叠/展开，旁置中性状态标签「即将支持」。
     - 当前阶段渲染克制的虚线/浅底占位卡，说明 Work 模式与按项目分组的任务列表尚未开放，后续将在此按项目管理多目录工作区与执行图任务；不提供无效假按钮。
     - 后续 Work 模式接入时，仅替换 `SidebarProjectsPlaceholder.vue` 为真实项目任务树，沿用同一中区滚动容器：排序为置顶项目 → 活跃项目 → 默认项目；每个项目行可展开关联 Goal/Task，悬停显现 `+` 新建任务与 `···` 弹出式浮层菜单（`置顶 / 取消置顶`、`项目设置`、`归档项目`）；默认项目不提供「转为正式项目」。
3. **底区（固定，`border-top: 1px solid var(--border-subtle)` 分隔）**
   - 管理导航保留 3 项：`模型配置`、`供应商`、`凭据管理`（保留待续办 `attention` 角标与 `badgeTitle`）。原「对话」一级导航项移出底区（由顶区「新建对话」与中区会话列表共同承载）；原「设置」项移入脚栏与深浅色切换器同行展示。
   - 底部脚栏为单行左右布局（`gap: 12px` 防误触间距）：左侧为紧凑 `ThemeQuickSwitch`（`compact` 模式，`flex: 0 0 auto`、高 `30px`），右侧通过 `#sidebar-footer-actions` 并入更大的「设置」按钮（`flex: 1 1 auto`、高 `32px`、居中图标 + `设置` 文案，选中设置页时呈品牌高亮态）。
   - 阶段 4 引入职位模板、员工、记忆、技能、拦截策略、工具与连接、定时任务等管理页时，统一收纳到可折叠管理分组或二级管理入口，避免底区无限增高挤压中区列表。

### 3.4 响应式、折叠与默认窗口尺寸规则

| 视口与模式 | 侧栏与窗口行为 | 主内容区衔接 |
| --- | --- | --- |
| GraphAgent 桌面（`> 768px`）展开 | 固定左侧 **`280px`** 宽，`position: sticky; top: 0; height: 100dvh`；Electron 默认窗口尺寸 **`1440 × 900`**（`minWidth: 820, minHeight: 600`） | 右侧占满剩余宽度，无双层侧栏 |
| GraphAgent 桌面（`> 768px`）折叠 | 侧栏列收起至 `0px` 并隐藏 | `ChatPage` 顶栏左侧或管理页顶部提供 `panel-left` 展开按钮；`ChatPage` 另附快捷「新建对话」图标按钮 |
| GraphAgent 窄屏（`<= 768px`） | 隐藏常驻侧栏，改为精简顶栏（`menu` 按钮 + `mobileTitle` + 右侧快捷「新建对话」）+ 左侧滑出抽屉（宽 `min(300px, 84vw)` + 半透明遮罩） | 支持点击遮罩或 `Esc` 关闭抽屉；选中会话、「新建对话」或底部管理/设置按钮后自动关闭抽屉 |
| PolyQuota（`standard` 模式） | 保持原有 `190px` 左侧导航、`<= 720px` 顶部水平导航条及 Electron 默认 **`1280 × 800`** 窗口尺寸（`minWidth: 760, minHeight: 560`） | 行为与样式零变化 |

## 4. 状态归属、跨页交互与 `mayLeave()` 守卫

### 4.1 根级共享工作区状态

将原本局限于 `TestChatPage.vue` 生命周期内的模型候选、选型与会话状态提升至 `App.vue` 装配的根级组合式函数 `apps/graph-agent/ui/src/components/chat/use-chat-workspace.ts`，通过 Vue `provide/inject`（如 `chatWorkspaceKey`）提供给 `GraphAgentSidebar` 与 `ChatPage`：

- **根级持有**：`candidates`、`loadError`、`loading`、`refreshingAccounts`、`selection`（`useChatSelection`）、`session`（`useChatSession`，含 `conversations`、`activeConversationId`、`conversationsLoading`、重命名/删除方法）、`service.subscribe`（模型事件）与 `service.subscribeChat`（会话事件）。
- **页面级持有（`ChatPage.vue`）**：`previewOpen`、`replayOpen`、`OmniChat` 主题同步与流式渲染容器。`ChatPage` 卸载时仅调用 `session.detachStream()` 断开当前会话增量流订阅，绝不中止服务端上游任务；重新进入或选中 `activityStatus === "running"` 的会话时，通过 `listMessages` 返回的 `activeRun` 自动重新订阅追赶流。
- **上下文切换清理**：收到 `candidates.contextId` 变更时，根级状态统一执行 `session.clear()`、`selection.reset()`、关闭侧栏行内菜单，并重新拉取新上下文下的会话列表。
- **高亮归属规则**：
  - `active === "chat"` 且 `activeConversationId !== null`：高亮对应会话条目；
  - `active === "chat"` 且 `activeConversationId === null`：顶区「新建对话」按钮呈激活态；
  - `active` 为 `models` / `providers` / `credentials` / `settings` 之一：仅高亮对应底部管理菜单，中区会话条目不标为当前页（可保留弱化最近焦点提示或不附加选中底色）。

### 4.2 跨页跳转守卫与后台同步时序

```mermaid
sequenceDiagram
    actor U as 用户
    participant SB as GraphAgentSidebar
    participant APP as App.vue（根装配）
    participant MP as ModelsPage
    participant WS as useChatWorkspace
    participant CP as ChatPage
    participant SVC as GraphAgent 后端

    Note over U,SVC: 流程一：管理页有未保存草稿时点击侧栏会话或「新建对话」
    U->>SB: 点击会话 item-2（或「新建对话」）
    SB->>APP: emit openConversation("item-2") / newConversation()
    APP->>MP: await editor.mayLeave()
    alt 用户取消离开
        MP-->>APP: false
        APP-->>SB: 保持当前管理页，不切换 activeConversationId
    else 允许离开
        MP-->>APP: true
        APP->>APP: active = "chat"
        APP->>WS: selectConversation("item-2") / createNewConversation()
        WS-->>CP: 挂载并加载目标会话消息（若运行中则重连流）
    end

    Note over U,SVC: 流程二：停留在管理页期间后台会话状态变化
    SVC-->>WS: subscribeChat（conversations / messages / run-state）
    WS->>SVC: listConversations()
    SVC-->>WS: 最新列表与 activityStatus
    WS-->>SB: 更新中区 running / failed 状态，不重建当前管理页
```

## 5. 跨专项衔接与约束

- **MSG-4 会话管理**：[消息专项 MSG-4](../message-persistence-and-translation/implementation-plan.md#msg-4) 交付的状态筛选、未读角标、单调已读游标、归档/解档与清理确认直接在 `SidebarConversationList.vue` 上扩展，无需再次调整主侧栏布局。
- **Work 与项目任务树**：后续 `Work` 模式上线时，用真实项目与 Goal/Task 树组件替换 `SidebarProjectsPlaceholder.vue`，保持顶区与底区契约稳定。
- **共用壳零回归**：`AppShell` 新增的 Props 与 Slots 全部为可选；PolyQuota 保持默认 `sidebarLayout: "standard"` 且不挂载任何新增 Slot。
- **主题兼容**：侧栏、占位卡、折叠按钮与抽屉遮罩全部复用 `packages/shared-ui/src/theme/` 语义变量（`--bg-sidebar`、`--surface`、`--surface-hover`、`--brand-soft`、`--brand-selected`、`--brand-border`、`--brand-text`、`--border`、`--border-subtle`、`--status-danger`、`--status-warning` 等），自动适配明暗及全部预设主题。
