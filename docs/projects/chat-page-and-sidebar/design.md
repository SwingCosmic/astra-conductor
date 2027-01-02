# GraphAgent 正式聊天页转正、三段式主侧栏与会话用量可视化设计

在 MSG-1、服务端工具、提示词系统及受限 Chat 闭环（Agent Loop 与核心文件工具）就绪后，原 `TestChatPage.vue` 已转为 GraphAgent 正式版聊天页，并将内嵌会话列表迁入三段式 Harness 左侧主侧栏（`REQ-1`，已交付）。在此基础上，本专项追加聊天输入区上下文占用与会话用量可视化方案（`REQ-2`，待实施）：在输入框右下角提供与 PolyQuota 同源状态色与阈值的 mini 环形图入口，点击展开当前上下文容量构成、压缩次数、会话累计 Token 分布与按模型报价估算花费的明细 Popover。

| 属性 | 内容 |
| --- | --- |
| 类型与主责 | UI 架构调整、模块转正与用量可视化 · GraphAgent 前后端、契约与共用壳（`shared-ui`） |
| 需求来源 | 从需求拆解 · [需求清单](./requirements.md) |
| 涉及产品与模块 | GraphAgent Web 与 Electron（直接修改）、PolyQuota Web 与 Electron（`AppShell` 兼容回归与阈值语义对齐）· `packages/shared-ui`、`packages/contract`、`packages/core`、`apps/graph-agent` |
| 关联领域与产品阶段 | [06 工作台与外部对接](../../graph-agent/design/06_workspace-and-integrations.md#1-导航与首页) · [07 模式与环境](../../graph-agent/design/07_modes-and-environment.md#45-侧栏与工作台交互要点) · [消息持久化与双向协议翻译](../../graph-agent/design/message-persistence-and-translation.md#2-双根分离架构用户数据目录布局与-statesqlite3-v1-三表设计) · [共用 UI 设计](../../common/ui/design.md#3-页面和组件) · [路线图 1.2](../../graph-agent/roadmap.md#步骤-12-私聊与群聊机制) 与 [2.1](../../graph-agent/roadmap.md#步骤-21-基础-agent-loop-与文件终端工具) |
| 实施入口 | [阶段与验收](./implementation-plan.md) · [全仓库专项索引](../README.md) |

## 1. 起点与影响范围

本专项按两批需求演进（原始问题、确认修订与约束见[需求清单](./requirements.md)）：

1. **`REQ-1`（已交付）**：原试聊页与组件目录沿用测试命名，会话列表内嵌在聊天页内形成双层侧栏且切页丢失状态；已通过 `SIDEBAR-1` 至 `SIDEBAR-3` 完成重命名转正与三段式主侧栏改造。
2. **`REQ-2`（待实施）**：服务端 `model_call_details`、`PromptSnapshot` 预算估算与 Core 价卡引擎（`estimateCharge`）已具备会话上下文占用、各类型 Token 消耗及模型单价数据，但聊天界面缺少查看入口，用户无法在输入时感知剩余上下文空间、压缩情况、缓存命中率及预估费用。

| 模块与入口 | 需求与状态 | 处理方式 | 责任 |
| --- | --- | --- | --- |
| `packages/shared-ui/src/shell/AppShell.vue`、`icons/` | `REQ-1` · 已交付 | 扩展 | 提供可选 `harness` 三段式布局、桌面折叠与窄屏左滑抽屉；保持默认 `standard` 兼容 PolyQuota |
| `apps/graph-agent/ui/src/App.vue`、`pages/ChatPage.vue`、`components/chat/`、`src/platform/electron/main.ts` | `REQ-1` · 已交付 | 迁移并改造 | 完成 `ChatPage.vue` / `components/chat/` 转正、根级 `useChatWorkspace`、主侧栏三段式装配与 `1440×900` 默认窗口 |
| `packages/shared-ui/src/theme/tokens.css` | `REQ-2` · 待实施 | 扩展 | 将 PolyQuota 既有的 8 色统计分析色板（`--chart-series-1..8`，仅区分浅/深色）提升至共用 Token 基线，供两款产品统计视图复用 |
| `packages/core/src/model-catalog/context-window.ts` | `REQ-2` · 待实施 | 新增 | 抽出纯函数通用工具 `resolveEffectiveContextWindow`，统一判别上下文上限有效 / 超限 / 明显错误忽略，并为明显错配场景提供后端 `1M` 压缩硬兜底上限（不影响前端展示），供用量聚合、预算裁剪与后续上下文压缩共用 |
| `packages/contract/src/graph-agent/` | `REQ-2` · 待实施 | 扩展 | 新增 `ConversationUsageSummary` 等只读用量契约（含上限状态与异常忽略原因）与 `GET /conversations/:conversationId/usage` 操作定义 |
| `apps/graph-agent/src/server/chat/`、`prompts/budget.ts` | `REQ-2` · 待实施 | 扩展 | 在 `model_call_details.request_meta_json` 写入轻量上下文构成摘要；提供会话用量与报价花费只读聚合接口，并与 `budget.ts` 统一消费 `resolveEffectiveContextWindow` |
| `apps/graph-agent/ui/src/components/chat/` | `REQ-2` · 待实施 | 扩展并新增 | 在 `ChatComposer.vue` 右下角接入 `ChatUsageRing.vue` 与 `ChatUsagePopover.vue`，在 `use-chat-workspace.ts` 维护会话用量同步 |
| `apps/polyquota/ui/src/`、`apps/polyquota/src/platform/electron/main.ts` | 回归与对齐 | 去重继承 | 确认默认 `standard` 布局（190px 宽、`<= 720px` 顶部导航）及默认 `1280×800` 窗口零回归；`_analytics.scss` 去除重复的 `--chart-series-1..8` 声明直接继承 `shared-ui`；`REQ-2` 复用其同源配额阈值与状态色语义 |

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
    SHELL["AppShell (packages/shared-ui)"] --> STD["standard 模式（默认 · PolyQuota）<br/>侧栏 216px · 窗口默认 1280×800"]
    SHELL --> HAR["harness 模式（GraphAgent）<br/>侧栏 280px · 可折叠 · 窗口默认 1440×900"]

    STD --> S_TOP["品牌区 + 右侧版本号"]
    STD --> S_NAV["顶部主导航<br/>用量 / 供应商 / 凭据管理"]
    STD --> S_FOOT["底部脚栏<br/>ThemeQuickSwitch + #sidebar-footer-actions（设置）"]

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
- **主题兼容**：侧栏、占位卡、折叠按钮、抽屉遮罩、用量环形图与用量明细 Popover 全部复用 `packages/shared-ui/src/theme/` 语义变量（`--bg-sidebar`、`--surface`、`--surface-hover`、`--brand-soft`、`--brand-selected`、`--brand-border`、`--brand-text`、`--border`、`--border-subtle`、`--status-success`、`--status-warning`、`--status-danger`、`--status-danger-emphasis`、`--status-info`、`--status-neutral` 等），自动适配明暗及全部预设主题。
- **上下文压缩、MCP/技能与预算账本衔接**：上下文压缩机制上线后，统一调用 `packages/core/src/model-catalog/context-window.ts#resolveEffectiveContextWindow` 消费 `compactionWindowTokens`（正常配置取配置值，明显错配如漏 0 填成 `100000` 时按 `1M` 硬兜底，既避免误触发压缩也避免无限增长导致请求失败；该兜底不影响前端展示）；压缩完成后向 `ConversationUsageSummary.compactionCount` 填入真实压缩次数，并将压缩调用自身计入 `model_call_details` 以纳入累计消耗；MCP 工具与技能系统上线后，其提示词/工具块直接映射到 `context.composition` 预留分类（`mcp-tools`、`skills`）；预算与账本专项上线时复用同一 `estimateCharge` 单次调用估值口径。

## 6. 聊天输入区上下文占用与会话用量可视化（REQ-2）

### 6.1 输入区 Mini 环形图入口与 PolyQuota 同源阈值

- **入口定位**：在 `ChatComposer.vue` 底部工具栏右侧 `.composer-right` 内，紧邻发送/停止按钮左侧放置 `ChatUsageRing.vue` 触发按钮（桌面宽屏位于快捷提示 `Enter 发送 · Shift + Enter 换行` 与发送按钮之间；窄屏隐藏快捷提示时仍保留在发送按钮左侧）。
- **按钮与环形图规格**：
  - 触发器为 `30×30px` 圆形/圆角图标按钮（`aria-haspopup="dialog"`、`aria-expanded`、`title` 摘要如 `上下文 23.8% (119.2K / 500K) · 点击查看用量`），内置 `18×18px` SVG 环形图（`viewBox="0 0 24 24"`、`r="8.5"`、`stroke-width="2.6"`、`stroke-linecap="round"`，旋转 `-90deg` 从 12 点钟方向顺时针填充）。
  - **填充弧长语义**：按当前请求上下文占用比例 `usedRatio = clamp(usedTokens / windowTokens, 0, 1)` 顺时针绘制（空对话或未占用时仅显示轨道；超出 `100%` 时封顶满环）。
  - **流式期只读可用**：与左侧会修改请求参数的模型/协议/思考选择器不同，用量查询为纯只读操作；`streaming === true` 期间保持可点击展开，不禁用按钮，也不因开始/结束流式强制打断已打开的 Popover。
- **PolyQuota 同源状态色与阈值**：按剩余上下文比例 `remainingPct = (1 - usedRatio) * 100` 直接复用 PolyQuota `apps/polyquota/ui/src/presentation.ts#remainingTone` 与 `packages/core/src/composite-remaining.ts#remainingBand` 的完全一致阈值及语义色变量：

| 档位标识 | 剩余比例（PolyQuota 口径） | 已占用比例 / 上限状态 | 环形图与状态条色 | 胶囊背景 / 文字色 | 状态标签 |
| --- | --- | --- | --- | --- | --- |
| `ok` | `remaining > 50%` | `used < 50%` | `--status-success` | `--status-success-bg` / `--status-success-fg` | 充裕 |
| `warning` | `20% < remaining <= 50%` | `50% <= used < 80%` | `--status-warning` | `--status-warning-bg` / `--status-warning-fg` | 偏高 |
| `danger` | `5% < remaining <= 20%` | `80% <= used < 95%` | `--status-danger` | `--status-danger-bg` / `--status-danger-fg` | 紧张 |
| `critical` | `remaining <= 5%` | `95% <= used <= 100%` | `--status-danger` + 外圈 `--status-danger-emphasis` 警示环 | `--status-danger-bg` / `--status-danger-fg` | 接近上限 |
| `exceeded` | 超出静态配置上限 | `100% < used / window <= 125%`（`windowStatus === "exceeded"`） | 满环 `--status-warning` + 右上角极小提醒点（区别于即将爆窗的危急红，因请求已成功） | `--status-warning-bg` / `--status-warning-fg` | 超出配置上限 |
| `unknown` | 无有效上限或尚无样本 | 未配置上限、空白草稿或 `windowStatus === "ignored"`（已忽略明显错误配置） | `--status-neutral`（无进度弧或空轨） | `--status-neutral-bg` / `--status-neutral-fg` | 未配置上限 / 已忽略异常上限 / 空会话 |

- **浮层弹出与关闭行为**：点击 mini 环形图打开 `ChatUsagePopover.vue`（固定定位 `position: fixed`，默认向右对齐触发器并在其上方 `10px` 弹出，视口边界不足时自动钳制，防止被外层容器裁切）。点击 Popover 外部、按 `Esc` 或切换至管理页时关闭；打开用量 Popover 时关闭输入区其他已展开的选型浮层（`model` / `protocol` / `thinking`），反之亦然。

### 6.2 Popover 信息架构、压缩语义与多态规则

Popover 宽度桌面端固定 `356px`（窄屏 `min(356px, calc(100vw - 24px))`），分为上下两个核心区块，严格区分**当前请求视角**与**会话全生命周期累计视角**：

1. **上区 · 当前上下文容量（永远反映当前最近一次有效请求）**
   - **标题行**：左侧为「上下文容量」与 PolyQuota 同源状态胶囊（`充裕` / `偏高` / `紧张` / `接近上限` / `未配置上限`），右侧以 `tabular-nums` 显示紧凑用量与占比（如 `119.2K / 500K (23.8%)`；悬停 `title` 展示精确千分位整数，如 `119,200 / 500,000 tokens`）。
   - **分段占比进度条**（`height: 8px`，圆角轨道）：
     - `windowStatus === "valid"`：进度条总宽对应 `windowTokens`，内部按各上下文分类占 `windowTokens` 的比例堆叠绘制，使条内视觉填充总长严格等于当前上下文占用率。
     - `windowStatus === "exceeded"`（`100% < used / window <= 125%`）：进度条满宽绘制（按 `usedTokens` 归一化各构成段），并在 `windowTokens / usedTokens` 位置叠加一条高对比垂直「配置上限刻度线」，右侧超出区间叠轻斜纹标示；标题行如实展示真实占比（如 `218.0K / 200K (109.0%)`），下方展示一条温和说明提示「模型可能已自动提升上下文窗口，或可在模型配置中核对上限」。
     - `windowStatus === "ignored"`（明显配置错误，已自动忽略）或 `windowStatus === "unconfigured"`：不渲染失真的窗口百分比条；存在构成明细时改按 `usedTokens` 的 `100%` 宽度渲染内部构成分段条，标题行仅显示 `已用 162.4K`；`ignored` 态额外展示一条提醒条，回显被忽略的原配置值与原因（如 `已忽略异常上限 100K：显著低于实际请求 162.4K / 目录参考上限 1M，请前往「模型配置」修正`）。
   - **上下文构成明细**：按占用降序仅列出 `tokens > 0` 的分类（零值分类与尚未启用的未来分类不渲染），每行包含色点、分类名、紧凑 Token 数（悬停看精确值）与占当前上下文百分比：
     - `messages`（消息：历史对话、当前输入、同绑定续写与工具结果）
     - `system-tools`（系统工具：本地工具 Schema 与工具使用指导）
     - `system-prompt`（系统提示词：宿主策略、模式指导、环境快照与能力索引）
     - `mcp-tools`（MCP 工具，后续接入，当前仅 `> 0` 时展示）
     - `skills`（技能，后续接入，当前仅 `> 0` 时展示）
     - `other`（其他：上游实际计入但未归入上述分类的差额与协议包装开销）
   - **压缩次数与裁剪提示行**：
     - 常驻展示本会话的**上下文压缩次数**（`compactionCount`）：当 `compactionCount === 0` 时以中性柔和样式显示 `已压缩 0 次`；当 `compactionCount > 0` 时以醒目标签显示 `已压缩 N 次`，并附简短说明「当前容量为压缩后请求占用，下方累计消耗含压缩前全部调用」。
     - 若最近一次请求触发了预算自动裁剪（`trimmedHistoryCount > 0`），展示一条轻量警示提示（如 `已自动裁剪 4 条早期历史消息以适配窗口`），将其与主动上下文压缩次数清晰区分。
2. **下区 · 会话累计消耗与预估花费（永远含压缩前在内的全会话全部调用）**
   - **汇总头部**：
     - 左侧：「累计消耗」，存在缓存读取时旁置绿色胶囊 `缓存命中 XX%`（计算口径 `tokensCacheRead / tokensIn`）；当 `provenance` 为 `partial` 或 `estimated` 时附中性角标提示。
     - 右侧：加粗展示全会话总消耗 Token（`totalTokens = tokensIn + tokensOut`，多轮或多次压缩后可大幅超过 `windowTokens`）；**仅当会话存在至少一条有效报价估算时**，同区域醒目展示预估总花费（单币种如 `$0.42`，多币种并列如 `$0.42 + ¥1.24`，部分缺失前缀 `约 `，套餐内含显示 `套餐内含`）。
   - **100% 宽度类型分布条与高区分度色板**（`height: 6px`）：直接消费[共用主题设计](../../common/ui/theme/design.md#统计分析多色色板analytics--chart-series-palette)的 8 色统计分析色板（仅区分浅色与深色两套，不逐主题适配），为 5 类 Token 分配色轮跨度最大的 5 个高区分度色相，彻底避免相近色混淆：
     - `常规输入`：`--chart-series-1`（鲜蓝 `#0d6ce8` / `#5ca4ff`）
     - `缓存读取`：`--chart-series-2`（翠绿 `#16a34a` / `#4ade80`）
     - `缓存写入`：`--chart-series-3`（琥珀黄 `#d97706` / `#fbbf24`）
     - `常规输出`：`--chart-series-4`（亮紫 `#7c3aed` / `#c084fc`）
     - `思考推理`：`--chart-series-6`（玫红 `#db2777` / `#f472b6`）
   - **Token 类型分布表**：左至右依次为「色点 + 类型名」「Token 数（`tabular-nums`）」「占总消耗 %」以及**仅在有报价配置时渲染的第 4 列「预估花费」**：
     - 必显行（存在用量时）：`常规输入`、`常规输出`；
     - 条件行（仅 `> 0` 时显示，减少视觉噪音）：`缓存读取`、`缓存写入`、`思考推理`。
   - **底栏脚注**：单行展示总调用次数与计价说明（如 `共 6 次调用 · 按当前模型价卡估算`、`共 18 次调用 · 含 2 个模型按各自价卡累计` 或 `共 4 次调用 · 当前模型未配置报价`）。

**多态展示矩阵**

| 场景 | Mini 环形图表现 | Popover 展示规则 |
| --- | --- | --- |
| 空白新对话草稿态 | 中性空轨（`unknown`） | 上区显示 `0 / <当前所选模型上限>`（若模型无上限则显示 `未配置上限`）与 `已压缩 0 次`；下区提示「发送第一条消息后展示会话消耗与花费」 |
| 流式输出进行中 | 保持可点击，反映最近已完成步骤的上下文占用 | 顶部/底栏显示轻量「回复进行中，数据随步骤完成更新」，不阻塞停止或取消 |
| 多次压缩后累计超窗 | 仅按压缩后当前请求占用着色（例如当前 42.6% 为绿环） | 上区显示压缩后当前占用（如 `85.2K / 200K`）与高亮 `已压缩 3 次`；下区显示含压缩前在内的累计总量（如 `1.64M tokens`）及总花费 |
| 占用超出配置上限（`100% < ratio <= 125%`） | 满环橙色（`exceeded`）+ 右上角小提醒点 | 上区胶囊显示 `超出配置上限`，右侧如实显示 `218.0K / 200K (109.0%)`，进度条标注配置上限刻度线并提示模型可能已自动扩容或配置偏小 |
| 明显配置错误上限（`ignored`） | 中性灰环（`unknown`，不亮误报红灯） | 上区胶囊显示 `已忽略异常上限`，右侧仅显示 `已用 162.4K`（隐藏失真百分比），构成条按 `usedTokens` 100% 展示内部占比，附提示标明被忽略的原值（如 `100K`）及核对引导 |
| 模型未配置 `contextWindow` | 中性灰环（`unknown`） | 上区隐藏窗口百分比进度条，提示「当前模型未配置上下文窗口上限」并保留构成占比与压缩次数；下区完整展示累计 Token 分布与预估花费 |
| 模型未配置报价 / 价卡 | 正常按上下文占比着色 | 下区隐藏总花费与明细表第 4 列，底栏注明「当前模型未配置报价」 |
| 订阅权益覆盖（`included`） | 正常按上下文占比着色 | 总花费位置显示 `套餐内含`，明细列显示 `含在套餐` / `—` |
| 部分调用缺价或用量估算 | 正常按上下文占比着色 | 花费前加 `约 `，用量区旁置 `部分估算` / `估算` 角标并附悬停说明，严格区分 `null`（未上报）与 `0` |
| 上游完全未回报 Token（`unavailable`） | 若有本地预算估算则按估算着色，否则灰环 | 提示「上游未回报 Token 用量」，上下文区回退展示本地估算值并标注「估算」 |

### 6.3 数据来源、聚合口径与服务端只读契约

```mermaid
flowchart TD
    SNAP["PromptSnapshot.blocks + trimmedHistoryCount<br/>（步骤准备期上下文预算产物）"] -->|"写入轻量 contextBreakdown"| META["model_call_details.request_meta_json<br/>（复用 state.sqlite3 v1 既有列）"]
    CALLS["model_call_details<br/>tokens_in / out / cache_read / cache_write / reasoning"] --> AGG["ConversationUsageAggregator<br/>（只读聚合服务）"]
    META --> AGG
    CW["resolveEffectiveContextWindow()<br/>packages/core/src/model-catalog/context-window.ts<br/>（用量展示 / 预算裁剪 / 压缩硬兜底共用）"] --> AGG
    CW -.->|"compactionWindowTokens<br/>（明显错配兜底 1M）"| FUTURE["提示词预算 budget.ts 与后续上下文压缩触发器"]
    RATES["graph-agent.sqlite3<br/>ModelEntryView.rateCard / prices"] -->|"逐条调用 estimateCharge()"| AGG
    AGG -->|"GET /api/v1/graph-agent/conversations/:id/usage"| WS["useChatWorkspace<br/>（会话级只读缓存与刷新）"]
    WS --> RING["ChatUsageRing.vue<br/>（输入区右下角 Mini 环形图）"]
    RING -->|"点击展开 / 流式可用"| POP["ChatUsagePopover.vue<br/>（上下文容量 + 压缩次数 + 累计消耗/花费）"]
```

**通用上下文上限校正工具（新增于 `packages/core/src/model-catalog/context-window.ts`）**

为确保用量展示、提示词预算裁剪（`apps/graph-agent/src/server/prompts/budget.ts`）与后续上下文压缩触发器采用完全一致的上限采信口径，抽出零 I/O 纯函数工具并从 `@astra-conductor/core` 导出：

```ts
export const FALLBACK_COMPACTION_WINDOW_TOKENS = 1_000_000 as const;

export type CompactionCapSource = "configured" | "fallback-1m" | "none";

export interface ContextWindowResolutionInput {
  /** 模型当前配置或解析出的上下文上限 */
  readonly configuredWindowTokens: number | null;
  /** 远端或预置目录中的可信参考上下文上限（若有） */
  readonly referenceWindowTokens?: number | null;
  /** 当前模型生效的最大输出上限（若有） */
  readonly maxOutputTokens?: number | null;
  /** 最近一次上游成功接受的权威实测输入 Token 数（仅传上游实测值，不传本地估算值以防自激） */
  readonly observedInputTokens?: number | null;
}

export interface ContextWindowResolution {
  /**
   * 供前端用量展示（环形图与 Popover 分母）采信的生效上限：
   * - valid / exceeded 时返回 configuredWindowTokens；
   * - ignored / unconfigured 时为 null（后端 1M 兜底上限不透传给前端作为展示分母）。
   */
  readonly effectiveWindowTokens: number | null;
  /**
   * 供后端上下文预算裁剪与后续自动压缩计算的硬上限（不影响前端展示）：
   * - valid：取 configuredWindowTokens（compactionCapSource = "configured"）；
   * - ignored（明显错配，如误填 100000）：强制设为 1,000,000（1M，compactionCapSource = "fallback-1m"），
   *   既避免按错误小上限误触发压缩，也避免无上限放任增长导致上游请求超窗失败；
   * - exceeded：若 configuredWindowTokens < 1,000,000，同样回退 1,000,000 兜底（不按偏小旧值反复压缩）；
   *   若原配置已 >= 1,000,000 则为 null；
   * - unconfigured：为 null（compactionCapSource = "none"）。
   */
  readonly compactionWindowTokens: number | null;
  readonly compactionCapSource: CompactionCapSource;
  readonly configuredWindowTokens: number | null;
  readonly referenceWindowTokens: number | null;
  readonly status: ContextWindowStatus;
  readonly anomalyReason?: ContextWindowAnomalyReason;
}

export function resolveEffectiveContextWindow(
  input: ContextWindowResolutionInput,
): ContextWindowResolution;
```

**核心数据契约（新增于 `packages/contract/src/graph-agent/chat-types.ts`）**

```ts
export type ContextCompositionKey =
  | "messages"
  | "system-tools"
  | "system-prompt"
  | "mcp-tools"
  | "skills"
  | "other";

export interface ContextCompositionItem {
  key: ContextCompositionKey;
  label: string;
  tokens: number;
  /** 占当前已用上下文的比例（0..1） */
  shareOfUsed: number;
}

export type ContextWindowStatus = "valid" | "exceeded" | "ignored" | "unconfigured";

export type ContextWindowAnomalyReason =
  | "too-small"
  | "lte-max-output"
  | "far-below-reference"
  | "greatly-exceeded";

export interface ContextUsageSnapshot {
  /** 经合理性校验后生效的上下文上限；未配置或因明显配置错误被忽略时为 null */
  windowTokens: number | null;
  /** 原始模型配置中的上下文上限（用于 ignored 态回显，方便用户识别漏 0 等误填） */
  configuredWindowTokens: number | null;
  /** 远端或预置目录给出的可信参考上下文上限（若有），用于辅助判别配置误填 */
  referenceWindowTokens: number | null;
  windowStatus: ContextWindowStatus;
  windowAnomalyReason?: ContextWindowAnomalyReason;
  maxOutputTokens: number | null;
  /** 当前最近一次有效请求的上下文占用；空会话为 0，无任何样本且无估算时为 null */
  usedTokens: number | null;
  usedSource: "provider" | "estimated" | "empty";
  /** 最近一次请求因窗口预算自动裁剪的历史消息数（与主动压缩次数区分） */
  trimmedHistoryCount: number;
  /** 上下文构成明细（按 tokens 降序，仅含 > 0 分类） */
  composition: ContextCompositionItem[];
}

export type TokenCategoryKey =
  | "uncached-input"
  | "cache-read"
  | "cache-write"
  | "regular-output"
  | "reasoning";

export interface CurrencyCostTotal {
  currency: string;
  /** Decimal 精确字符串，由前端按币种格式化 */
  amount: string;
  status: "estimated" | "partial" | "included";
}

export interface TokenBreakdownRow {
  key: TokenCategoryKey;
  label: string;
  tokens: number;
  /** 占全会话 totalTokens 的比例（0..1） */
  shareOfTotal: number;
  /** 仅在对应类型可由模型报价估算时返回，按币种列出 */
  costs?: Array<{ currency: string; amount: string }>;
}

export interface ConversationUsageSummary {
  conversationId: string;
  /** 本会话已完成的模型调用总次数（含压缩前所有轮次及压缩调用自身） */
  callCount: number;
  /** 涉及的不同模型数，用于底栏多模型说明 */
  distinctModelCount: number;
  /** 本会话已执行的上下文压缩次数（压缩能力上线前固定为 0） */
  compactionCount: number;
  context: ContextUsageSnapshot;
  tokens: {
    /** 全会话累计总 Token（含压缩前全部消耗，= tokensIn + tokensOut，无重复计数） */
    totalTokens: number | null;
    tokensIn: number | null;
    tokensOut: number | null;
    tokensCacheRead: number | null;
    tokensCacheWrite: number | null;
    tokensReasoning: number | null;
    /** 缓存读取占总输入比例（0..1），无输入或未上报缓存时为 null */
    cacheHitRate: number | null;
    provenance: UsageProvenance;
    rows: TokenBreakdownRow[];
  };
  /** 当会话中至少有一次调用匹配到有效报价时返回；完全无报价配置时为 null */
  cost: {
    totals: CurrencyCostTotal[];
    pricingCoverage: "full" | "partial" | "included";
    /** 若存在未配置报价或缺少条件字段的调用，记录数量用于提示 */
    unpricedCallCount: number;
  } | null;
  updatedAt: string;
}
```

**服务端聚合与口径规则**

1. **零数据库迁移记录上下文构成**：复用 `state.sqlite3` v1 已有的 `model_call_details.request_meta_json` 列，在步骤准备完成（`composeStepChatContext` 产出 `PromptSnapshot`）时一并写入轻量 `contextBudget` 对象（包含 `windowTokens`、`maxOutputTokens`、`estimatedTotalTokens`、`trimmedHistoryCount` 与聚合后的 `composition` 分类估算值）。不增加新表，不修改 `state.sqlite3` v1 校验和。
2. **当前上下文口径与构成校准**：
   - 仅读取该会话最新一条**主对话有效调用**（不含未来独立的压缩总结调用自身）：若该调用已结算且上报了 `tokens_in`，则 `context.usedTokens = tokens_in`（`usedSource = "provider"`）；否则回退到 `request_meta_json.contextBudget.estimatedTotalTokens`（`usedSource = "estimated"`）。
   - `context.configuredWindowTokens` 优先取当前选中模型端点的 `contextWindow`（用户切换模型后立即反映新模型上限对当前上下文的压力），缺失时回退到最近一次调用记录的 `windowTokens`；同时读取该模型在远端/预置目录中的参考上下文上限作为 `referenceWindowTokens`。
   - **通过共用工具 `resolveEffectiveContextWindow()` 执行异常上限判别、超限分级与后端 `1M` 硬兜底（不改写用户已保存配置，兜底值不影响前端展示）**：
     1. `configuredWindowTokens === null || !Number.isFinite(configuredWindowTokens) || configuredWindowTokens <= 0` → `status = "unconfigured"`，`effectiveWindowTokens = null`，`compactionWindowTokens = null`，`compactionCapSource = "none"`。
     2. 命中下列任一「明显配置错误」判据 → `status = "ignored"`，前端展示 `effectiveWindowTokens = null`，后端计算 `compactionWindowTokens = 1_000_000`（`compactionCapSource = "fallback-1m"`，保留 `configuredWindowTokens` 与 `anomalyReason` 供界面提示修正）：
        - `too-small`：`configuredWindowTokens < 4096`（典型如填成 `128` / `200` 漏写 K 单位）；
        - `lte-max-output`：`maxOutputTokens !== null && configuredWindowTokens <= maxOutputTokens`（上下文上限不大于最大输出上限）；
        - `far-below-reference`：存在可信目录/预置参考值 `referenceWindowTokens >= 32768` 且 `configuredWindowTokens <= referenceWindowTokens * 0.2`（典型如参考为 `1,000,000`，手工误填 `100,000` 漏写一个 `0`）；
        - `greatly-exceeded`：上游已成功返回权威实测值 `observedInputTokens > configuredWindowTokens * 1.25`（超出 25% 以上说明配置上限明显偏错或已严重滞后于真实窗口）。
     3. 未命中明显错误，但 `observedInputTokens !== null && observedInputTokens > configuredWindowTokens`（即 `100% < ratio <= 125%`）→ `status = "exceeded"`，前端 `effectiveWindowTokens = configuredWindowTokens`（如实显示超限比例与扩容提示）；后端 `compactionWindowTokens = configuredWindowTokens < 1_000_000 ? 1_000_000 : null`（`compactionCapSource` 相应为 `"fallback-1m"` 或 `"none"`，不按偏小旧静态值反复误触发压缩，同时对 `<1M` 模型保留 `1M` 硬保护）。
     4. 其余情况 → `status = "valid"`，`effectiveWindowTokens = configuredWindowTokens`，`compactionWindowTokens = configuredWindowTokens`，`compactionCapSource = "configured"`。
   - **前后端消费分离约束**：
     - 前端用量接口 `ConversationUsageSummary.context.windowTokens` 仅消费 `effectiveWindowTokens`（`ignored` 态仍为 `null`，不在 UI 中虚构 `/ 1M` 分母）；
     - 后端 `apps/graph-agent/src/server/prompts/budget.ts`（`applyContextWindowBudget`）与后续上下文压缩触发器统一消费 `compactionWindowTokens`：明显错配模型不再按错误小上限提前裁剪或误压缩，但接近 `1M` 硬兜底时仍会正常触发压缩/预算保护，防止实际请求超窗失败。
   - 当权威 `tokens_in` 与准备期启发式 `estimatedTotalTokens` 存在偏差时，将各分类估算值按 `tokens_in / estimatedTotalTokens` 比例缩放校准（若 `estimatedTotalTokens === 0` 则归入 `other`），确保 `sum(composition.tokens) === usedTokens` 且各分类占比之和为 `100%`。
3. **不重复计数的全会话 Token 拆分**：对齐 `packages/core/src/protocols/translation/usage.ts` 跨四协议不变量（`tokensIn` 已含 `tokensCacheRead` 与 `tokensCacheWrite`；`tokensOut` 已含 `tokensReasoning`），对会话内**全部**已结算 `model_call_details` 行（含压缩前所有调用及未来压缩调用自身）逐行拆解后求和：
   - `uncached-input = max(0, tokensIn - (tokensCacheRead ?? 0) - (tokensCacheWrite ?? 0))`
   - `cache-read = tokensCacheRead`
   - `cache-write = tokensCacheWrite`
   - `regular-output = max(0, tokensOut - (tokensReasoning ?? 0))`
   - `reasoning = tokensReasoning`
   - `totalTokens = sum(tokensIn) + sum(tokensOut)`（严格等于五类之和，零重复计数；仅对非 `null` 数值求和，保留 `null` 与 `0` 语义边界）。
4. **逐调用精确报价估算（复用 Core `estimateCharge`）**：
   - 按每条已结算 `model_call_details` 行的 `(provider_id, offering_id, account_id, model_id, protocol)` 解析其有效 `RateCard`（若无独立 `rateCard` 但配置了基础 `prices`，在内存中合成为等价 `RateCard`）；调用 `packages/core/src/model-catalog/pricing.ts#estimateCharge` 使用 `Decimal` 精确计算该次调用各收费行金额。
   - 按币种（`currency`）独立累加总金额与五类 Token 金额，严禁跨币种相加。若某模型价卡以单一 `outputTokens` 计量统一计价（未单设 `reasoningTokens` 费率行），则按该次调用中 `regular-output` 与 `reasoning` 的 Token 占比分摊该条 `outputTokens` 金额，保证明细行之和与总花费严格一致。
   - 所有调用均无报价配置时，`cost` 返回 `null`；部分调用无报价或 `estimateCharge.status === "partial"` 时，`cost.pricingCoverage = "partial"` 并汇总已知金额；全为订阅权益覆盖时返回 `pricingCoverage = "included"`。
5. **只读刷新时机（无轮询）**：
   - 新增只读接口 `GET /api/v1/graph-agent/conversations/:conversationId/usage`（在 `IGraphAgentConversationService` 暴露 `getConversationUsage`）。
   - 前端在以下事件按需拉取并缓存在 `useChatWorkspace`：切换/打开会话、收到会话流 `step-boundary(phase === "finish")` 或 `message-finalized`、收到 `subscribeChat` 的 `messages` / `run-state` 变更、或用户点击打开 Popover 且本地快照已过期时刷新。空白草稿态不发请求，直接依据当前选定模型端点的 `contextWindow` 构造本地空态视图。
