# GraphAgent 正式聊天页转正与三段式主侧栏实施方案

[专项设计](./design.md) · [全仓库专项索引](../README.md)

将原 `TestChatPage.vue` 正式转为 `ChatPage.vue`，并把错误内嵌在聊天页内的会话列表迁入左侧三段式 Harness 主侧栏。实施分为三个顺序阶段，前置依赖仅为已交付的 MSG-1 会话与消息服务及现有 `AppShell`；不会阻塞后端 Agent Loop 与核心文件工具的现有未提交变更。

| 阶段 | 交付范围 | 依赖 |
| --- | --- | --- |
| [SIDEBAR-1](#sidebar-1) | 扩展共用 `AppShell` 支持三段式 Harness 布局、桌面折叠与窄屏抽屉 | 无 |
| [SIDEBAR-2](#sidebar-2) | 抽出根级 `useChatWorkspace`，将新建对话、会话列表与项目占位迁入 GraphAgent 主侧栏 | `SIDEBAR-1` |
| [SIDEBAR-3](#sidebar-3) | 正式版聊天页转正重命名（`ChatPage.vue` / `components/chat/`）、移除内嵌会话栏并全量回归 | `SIDEBAR-2` |

<a id="sidebar-1"></a>

## SIDEBAR-1　扩展共用 `AppShell` 支持三段式 Harness 侧栏与窄屏抽屉

**用户与目标**：共用壳为 GraphAgent 提供“顶区固定、中区独立滚动、底区固定导航与脚栏”的 Harness 侧栏容器及窄屏抽屉能力，同时让 PolyQuota 保持原有 `standard` 布局零回归。

**范围与边界**：遵循[专项设计第 3 节](./design.md#3-主侧栏三段式架构与-appshell-扩展契约)。壳组件不承载会话、项目或业务服务逻辑。

**依赖与步骤**

1. 在 `packages/shared-ui/src/components/icons/` 新增 `panel-left` 与 `menu` 两个 24×24 线性图标并从 `index.ts` 导出。
2. 扩展 `packages/shared-ui/src/shell/AppShell.vue`：增加 `sidebarLayout`（默认 `"standard"`）、`sidebarCollapsible`、`sidebarCollapsed`、`mobileTitle`、`update:sidebarCollapsed` 及 `#sidebar-top`、`#sidebar-body`、`#sidebar-footer-actions`、`#mobile-bar-actions` 四个可选插槽；`harness` 模式下将版本号移至品牌名称右侧展示。
3. 在 `AppShell.vue` 样式中实现 `harness` 桌面态（`280px` 宽、三段弹性布局、中区唯一滚动、受控折叠、底部脚栏左侧紧凑外观切换器与右侧 `#sidebar-footer-actions` 留 `12px` 间距）、窄屏态（`<= 768px` 精简顶栏 + `min(300px, 84vw)` 左侧滑出抽屉 + 遮罩 + `Esc` 关闭）；保持 `standard` 布局（`190px` 宽与 `<= 720px` 顶部导航）规则不变。
4. 调整 `apps/graph-agent/src/platform/electron/main.ts` 默认窗口尺寸为 `1440×900`（`minWidth: 820, minHeight: 600`），保留 `apps/polyquota/src/platform/electron/main.ts` 默认 `1280×800` 不变。
5. 为 `AppShell` 补充或更新单元测试，覆盖默认 `standard` 与 `harness` 两种模式的渲染、版本号位置、折叠事件与抽屉关闭行为。

**验收条件**

- [x] 不传 `sidebarLayout` 时（PolyQuota 使用方式），`AppShell` DOM 结构、190px 桌面宽度、底栏版本号位置及 `<= 720px` 顶部导航条与改动前一致，不渲染抽屉按钮或空白插槽容器；PolyQuota 默认窗口保持 `1280×800`。
- [x] 在 `harness` 模式下侧栏宽 `280px`、版本号位于顶区品牌名称右侧；向 `#sidebar-body` 放入长列表并滚动时，顶区（品牌与 `#sidebar-top`）与底区（管理导航与脚栏）保持固定不动，仅中区产生滚动条。
- [x] 桌面端开启 `sidebarCollapsible` 后，点击折叠按钮触发 `update:sidebarCollapsed(true)` 并隐藏侧栏；在窄屏（`<= 768px`）下点击 `menu` 按钮打开左滑抽屉，按 `Esc` 或点击遮罩可关闭抽屉。
- [x] GraphAgent Electron 启动默认窗口为 `1440×900`。

<a id="sidebar-2"></a>

## SIDEBAR-2　将新建对话、会话列表与项目占位迁入 GraphAgent 左侧主侧栏

**用户与目标**：用户在任意页面都能在左侧主侧栏顶区发起新对话、在中区滚动查看和切换对话列表（以及看到明确的项目任务占位）、在底区进入管理页面；后台运行状态实时更新，从有未保存草稿的模型配置页切回会话时受到 `mayLeave()` 保护。

**范围与边界**：遵循[专项设计第 3.3–4 节](./design.md#33-三段分区交互规则)。本阶段项目分组仅展示克制的占位说明，不实现 Work 项目管理与任务树；未读角标与归档操作继续保持 [MSG-4](../message-persistence-and-translation/implementation-plan.md#msg-4) 承接边界。

**依赖与步骤**

1. 依赖 `SIDEBAR-1`。新建 `apps/graph-agent/ui/src/components/chat/use-chat-workspace.ts`（并导出 `chatWorkspaceKey`），将模型候选读取、`useChatSelection`、`useChatSession`、会话重命名/删除操作以及 `service.subscribe` / `service.subscribeChat` 订阅提升至根级管理；后端 `contextId` 切换时统一清理旧列表并重读。
2. 新建 `apps/graph-agent/ui/src/components/chat/SidebarConversationList.vue`：实现可折叠「对话」分组头、单行截断列表、`activityStatus` 状态指示（`running` / `failed` / 预留 `completed_unread` 槽位 / `idle`）、悬停/聚焦/展开时显现的 `···` **弹出式浮层菜单**（按触发器定位并在底部空间不足时自动向上翻转，点击外部、滚动列表或按 `Esc` 关闭，不向下挤压列表高度）、原位单行重命名、禁用归档占位、运行态禁删与弹框确认删除、空态与加载失败重试。
3. 新建 `apps/graph-agent/ui/src/components/chat/SidebarProjectsPlaceholder.vue`：实现可折叠「项目」分组头（附「即将支持」标签）与简洁占位说明卡片（预留后续项目行 `+` 与弹出式 `···` 浮层交互约定）。
4. 新建 `apps/graph-agent/ui/src/components/chat/GraphAgentSidebar.vue` 组合顶区「新建对话」按钮、中区对话列表与项目占位；更新 `apps/graph-agent/ui/src/App.vue`：路由标识切换为 `"chat"`、底部管理导航保留 3 项（`模型配置`、`供应商`、`凭据管理` 与待续办角标）、通过 `#sidebar-footer-actions` 将「设置」按钮并入底栏深浅色切换区右侧、将侧栏「新建对话」和「打开会话」统一经过 `editor.mayLeave()` 守卫，在桌面折叠态管理页顶部提供展开入口，在窄屏选择会话/菜单/设置后自动关闭抽屉。
5. 编写针对 `GraphAgentSidebar`、`SidebarConversationList`、`use-chat-workspace` 与 `App.vue` 装配关系的单元测试。

**验收条件**

- [x] 左侧主侧栏顶区固定显示品牌（右侧紧邻版本号）、桌面折叠按钮与通栏「新建对话」；中区滚动显示「对话」列表与「项目（即将支持）」占位；底区固定显示 3 个管理菜单（`模型配置` / `供应商` / `凭据管理` 与凭据待续办角标），底部脚栏单行显示左侧紧凑深浅色切换器与右侧更大的「设置」按钮（间距 `12px` 防误触）。
- [x] 点击对话行 `···` 打开弹出式浮层菜单，不改变列表总高度；滚动中区列表、点击外部或按 `Esc` 可关闭浮层。原位单行重命名（含空白校验与 `Esc` 取消）、归档禁用提示、运行中会话禁删及弹框确认删除均按规则生效；删除当前激活会话后自动切回空白新对话草稿态。
- [x] 在 `ModelsPage` 存在未保存修改时，点击侧栏任一会话或「新建对话」均触发 `mayLeave()`；取消离开则保持原页且不改选会话，确认离开则切到聊天页并加载目标会话或新草稿。
- [x] 停留在 `SettingsPage` / `ModelsPage` 期间收到 `subscribeChat` 变更事件时，侧栏会话列表及 `running`/`failed` 状态自动刷新，不卸载或重建当前管理页；切换后端 `contextId` 后清空旧会话列表、关闭行内菜单并重新加载。

<a id="sidebar-3"></a>

## SIDEBAR-3　正式版聊天页转正重命名并移除内嵌会话栏

**用户与目标**：消除代码与界面中的试聊期残留命名及双层侧栏，交付布局清爽、职责单一的正式版对话工作区。

**范围与边界**：遵循[专项设计第 2 节](./design.md#2-正式版聊天页转正重命名与页面收敛)。不改变后端 HTTP/SSE 契约、`OmniChat` 消息投影逻辑、模型/协议/思考选型及现有多步工具调用展示能力。

**依赖与步骤**

1. 依赖 `SIDEBAR-2`。执行文件重命名：`apps/graph-agent/ui/src/pages/TestChatPage.vue` → `ChatPage.vue`，`apps/graph-agent/ui/src/components/test-chat/`（22 个文件）→ `apps/graph-agent/ui/src/components/chat/`，`apps/graph-agent/ui/test/test-chat-page.test.ts` → `chat-page.test.ts`。
2. 全局更新 `apps/graph-agent/ui/` 下全部引用路径（含 `App.vue`、`chat-thinking.test.ts` 及 `chat/` 内部相对路径），确认无残留 `TestChatPage` 或 `components/test-chat` 代码引用。
3. 精简 `ChatPage.vue`：接入注入的 `chatWorkspaceKey`，移除内嵌 `<aside class="chat-sidebar">`、`.graph-chat-workspace` 两列网格、页眉重复「新对话」与冗余「模型配置」按钮及工程副标题；改为单列满高对话工作区，页眉左侧显示当前会话标题与 `Chat 模式` 标签（桌面折叠态附加展开侧栏与快捷新建按钮），右侧保留「环境与请求预览」与开发态「数据回放」。
4. 同步更新 [UI 样式与主题桥接规范](../../common/ui/theme/design.md)中提及的文件路径（如仍有现行文件路径引用），确保文档与代码路径一致。
5. 运行仓库级格式检查、类型检查、Vitest 测试套件与构建命令，并在明暗两种主题及桌面/窄屏视口核对页面表现。

**验收条件**

- [x] 全仓源码与测试检索不到 `TestChatPage` 与 `components/test-chat` 残留引用；聊天页与相关组件均位于 `pages/ChatPage.vue` 与 `components/chat/`。
- [x] `ChatPage.vue` 不再包含内嵌 `.chat-sidebar`、重复「新对话」按钮、冗余页眉「模型配置」按钮及过渡副标题；桌面展开态下主内容区为单列满高对话区，折叠态下顶栏出现展开侧栏与快捷新建按钮。
- [x] 选型、思考控制、单轮/多步工具调用流式展示、停止、预览抽屉、数据回放及空状态「前往模型配置」修复入口均正常；明暗默认主题及切换其他主题时侧栏与聊天区语义变量协调。
- [x] 变更后 `pnpm format:check`、`pnpm typecheck`、`pnpm test`、`pnpm build` 全部通过（涉及打包时按仓库指引补充对应桌面端验证）。
