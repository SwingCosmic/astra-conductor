# GraphAgent 正式聊天页、主侧栏与会话用量实施方案

[需求清单](./requirements.md) · [专项设计](./design.md) · [全仓库专项索引](../README.md)

本方案承接 [REQ-1](./requirements.md#req-1)（正式聊天页转正与三段式 Harness 主侧栏，已通过 `SIDEBAR-1` 至 `SIDEBAR-3` 完成交付）及 [REQ-2](./requirements.md#req-2)（聊天输入区上下文占用与会话用量可视化，由 `USAGE-1` 与 `USAGE-2` 分两阶段交付）。

| 阶段 | 对应需求 | 交付范围 | 依赖 |
| --- | --- | --- | --- |
| [SIDEBAR-1](#sidebar-1) | `REQ-1` | 扩展共用 `AppShell` 支持三段式 Harness 布局、桌面折叠与窄屏抽屉（已交付） | 无 |
| [SIDEBAR-2](#sidebar-2) | `REQ-1` | 抽出根级 `useChatWorkspace`，将新建对话、会话列表与项目占位迁入 GraphAgent 主侧栏（已交付） | `SIDEBAR-1` |
| [SIDEBAR-3](#sidebar-3) | `REQ-1` | 正式版聊天页转正重命名（`ChatPage.vue` / `components/chat/`）、移除内嵌会话栏并全量回归（已交付） | `SIDEBAR-2` |
| [USAGE-1](#usage-1) | `REQ-2` | 共用上下文上限校正工具、后端会话用量聚合、上下文构成记录、压缩次数契约与按模型报价估算花费接口 | `SIDEBAR-3` |
| [USAGE-2](#usage-2) | `REQ-2` | 聊天输入区右下角 Mini 环形图入口（PolyQuota 同源色/阈值）与用量明细 Popover | `USAGE-1` |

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

<a id="usage-1"></a>

## USAGE-1　后端会话用量聚合、上下文构成记录与预估花费契约

**用户与目标**：服务端能够稳定提供任意会话的当前上下文占用与构成、上下文压缩次数、全会话累计 Token 类型分布（含压缩前所有调用且不重复计数）以及按模型有效报价估算的总花费与分项花费，为聊天界面展示提供单一权威数据来源。

**范围与边界**：遵循[需求清单 REQ-2](./requirements.md#req-2)与[专项设计第 6.3 节](./design.md#63-数据来源聚合口径与服务端只读契约)。本阶段不改动 `state.sqlite3` v1 表结构（复用 `model_call_details.request_meta_json`），不实现上下文压缩执行逻辑本身（`compactionCount` 在压缩功能落地前固定返回 `0` 并保留语义接口）。

**依赖与步骤**

1. 依赖 `SIDEBAR-3`。在 `packages/core/src/model-catalog/context-window.ts` 实现纯函数通用工具 `resolveEffectiveContextWindow`（并导出常量 `FALLBACK_COMPACTION_WINDOW_TOKENS = 1_000_000`），统一判别 `valid` / `exceeded` / `ignored`（`<4096`、`<= maxOutputTokens`、远低于目录参考值 `<= 0.2×`、实测大幅击穿 `> 1.25×`）与 `unconfigured`，分离输出前端展示用 `effectiveWindowTokens` 与后端压缩/预算用 `compactionWindowTokens`（明显错配与 `<1M` 超限兜底为 `1M`，不影响前端展示）；同步接入 `apps/graph-agent/src/server/prompts/budget.ts` 消费 `compactionWindowTokens`。
2. 在 `packages/contract/src/graph-agent/chat-types.ts`、`chat-operations.ts` 与 `chat-parsers.ts` 新增 `ConversationUsageSummary` 及关联类型、`getConversationUsageOperation`（`GET /api/v1/graph-agent/conversations/:conversationId/usage`）并在 `IGraphAgentConversationService` 暴露 `getConversationUsage`。
3. 在 `apps/graph-agent/src/server/chat/` 步骤准备与调用基线写入链路中，将 `PromptSnapshot` 汇总后的轻量 `contextBudget`（`windowTokens`、`maxOutputTokens`、`estimatedTotalTokens`、`trimmedHistoryCount`、`composition` 分类）写入 `model_call_details.request_meta_json`；不引入凭据或原始正文。
4. 在 `apps/graph-agent/src/server/chat/` 新增只读用量聚合模块与 Hono 路由：
   - 取最近一次主对话有效调用计算 `context`（优先权威 `tokens_in`，回退 `estimatedTotalTokens`，按比例校准 `composition`），并复用 `resolveEffectiveContextWindow()` 产出 `windowTokens`、`windowStatus` 与 `windowAnomalyReason`；
   - 遍历该会话全部已结算 `model_call_details` 行（含历史所有轮次及未来压缩调用），按跨协议不变量拆解 `uncached-input`、`cache-read`、`cache-write`、`regular-output`、`reasoning` 与 `totalTokens`，严格区分 `null` 与 `0`；
   - 逐条调用解析对应模型的有效 `RateCard` 或基础 `prices`，调用 `@astra-conductor/core` 的 `estimateCharge` 按币种与类型精确累计，处理无报价、部分报价、多币种与订阅 `included` 场景；
   - 返回 `compactionCount`（当前默认 `0`）。
5. 在 `packages/core/test/`、`apps/graph-agent/test/chat/` 与 `packages/contract/test/` 补充单元测试，覆盖 `resolveEffectiveContextWindow` 全部判据与前后端分离输出（`effectiveWindowTokens` vs `compactionWindowTokens` 的 `1M` 兜底）、`budget.ts` 消费 `compactionWindowTokens` 保护、四协议缓存/推理拆分不重复计数、权威 `tokens_in` 校准上下文构成、多轮/多模型/多币种报价估算、无报价返回 `cost: null`、`null` vs `0` 边界及 `compactionCount` 契约。

**验收条件**

- [x] `packages/core/src/model-catalog/context-window.ts#resolveEffectiveContextWindow` 对 `<4096`、`<= maxOutputTokens`、参考 `1M` 误写 `100000`（`<= 0.2×`）及实测超过 `1.25×` 均返回 `status: "ignored"`、`effectiveWindowTokens: null`、`compactionWindowTokens: 1_000_000`（`compactionCapSource: "fallback-1m"`）；对 `<1M` 且 `100% < ratio <= 125%` 返回 `status: "exceeded"`、`effectiveWindowTokens: configuredWindowTokens`、`compactionWindowTokens: 1_000_000`；前端只读用量接口仍只透出 `effectiveWindowTokens`（不展示虚构的 1M 分母），`budget.ts` 则按 `compactionWindowTokens` 工作，不按误配小上限提前裁剪且保留 `1M` 硬保护。
- [x] 给定包含多轮工具调用、缓存读取/写入及推理 Token 的会话，调用 `GET /api/v1/graph-agent/conversations/:conversationId/usage` 返回的 `tokens.totalTokens` 严格等于五类细分之和（无重复计数），且 `context.usedTokens` 仅反映最新一次有效请求的上下文占用而非历史累加。
- [x] 给定配置了 `RateCard` 或基础 `prices` 的模型调用，聚合结果准确返回对应币种的总花费与分项预估花费；跨币种切换模型时按币种分组返回而不混加；全部调用均无报价时 `cost` 为 `null`。
- [x] 给定模型未配置 `contextWindow`、明显配置错误或轻微超限时，接口复用 `resolveEffectiveContextWindow` 准确返回 `unconfigured`、`ignored`（含 `configuredWindowTokens` 与 `windowAnomalyReason`）与 `exceeded`，不报错且不混淆 `null` 与 `0`。
- [x] 返回体包含 `compactionCount` 字段（当前为 `0`），且不改动 `state.sqlite3` v1 迁移校验和。

<a id="usage-2"></a>

## USAGE-2　聊天输入区 Mini 环形图入口与用量明细 Popover

**用户与目标**：用户在聊天输入框右下角通过一目了然的 mini 环形图实时感知当前上下文健康度（与 PolyQuota 颜色与阈值一致），点击后展开结构清晰的 Popover 查看当前上下文构成、压缩次数、会话累计 Token 分布及预估花费。

**范围与边界**：遵循[需求清单 REQ-2](./requirements.md#req-2)与[专项设计第 6.1–6.2 节](./design.md#61-输入区-mini-环形图入口与-polyquota-同源阈值)。保持只读语义，不阻断流式生成，不挤压输入区既有模型/协议/思考选择器。

**依赖与步骤**

1. 依赖 `USAGE-1`。将 `apps/polyquota/ui/src/styles/_analytics.scss` 中的 8 色统计分析色板（`--chart-series-1` 至 `--chart-series-8`，仅区分浅色与深色基线）提升至 `packages/shared-ui/src/theme/tokens.css`，并在 PolyQuota `_analytics.scss` 移除重复声明确认零视觉回归。
2. 在 `apps/graph-agent/ui/src/components/chat/use-chat-workspace.ts`（或配套组合式函数）接入 `getConversationUsage` 只读状态缓存，在切换会话、收到 `step-boundary(phase === "finish")` / `message-finalized` / `subscribeChat` 变更及按需展开 Popover 时刷新；空白草稿态依据当前选中模型 `contextWindow` 构造本地空态，不发多余请求。
3. 新建 `apps/graph-agent/ui/src/components/chat/ChatUsageRing.vue`：实现 `30×30px` 按钮与 `18×18px` SVG mini 环形图，内置与 PolyQuota `remainingTone` 完全一致的阈值判定（`<50%` 绿、`50%–80%` 橙、`80%–95%` 红、`95%–100%` 危急红、`100%–125%` 超限橙满环、无上限/异常忽略/空态灰）与无障碍标签。
4. 新建 `apps/graph-agent/ui/src/components/chat/ChatUsagePopover.vue`：实现视口钳制固定定位浮层，包含上区「当前上下文容量、分段占比条（含超限配置刻度线与异常忽略降级条）、构成明细、压缩次数与自动裁剪提示」与下区「累计总 Token、缓存命中率、条件预估花费、采用 `--chart-series-1/2/3/4/6` 的 100% 类型分布条、Token 与花费明细表及底栏调用计数」。
5. 在 `apps/graph-agent/ui/src/components/chat/ChatComposer.vue` 右下角发送/停止按钮左侧挂载 `ChatUsageRing` 与 `ChatUsagePopover`，与现有 `model` / `protocol` / `thinking` 浮层保持互斥关闭，并在 `streaming === true` 时保持可点击只读查看。
6. 在 `apps/graph-agent/ui/test/` 补充前端单元测试，覆盖 6 档状态色与阈值临界点（49.9% / 50% / 79.9% / 80% / 94.9% / 95% / 109% 超限 / `ignored` 忽略 / 无上限）、流式期间点击展开、压缩次数与累计总 Token 大于单次上下文上限展示、有报价与无报价列显隐、多币种与空态表现，并运行全仓 `pnpm format:check`、`pnpm typecheck`、`pnpm test`、`pnpm build`。

**验收条件**

- [x] 共用主题基线 `packages/shared-ui/src/theme/tokens.css` 声明 `--chart-series-1..8`（仅区分浅/深色），PolyQuota 统计图与 GraphAgent 会话累计消耗分布均消费该色板，5 类 Token 色相区分清晰且 PolyQuota 统计页无视觉回归。
- [x] 输入框右下角发送按钮左侧渲染 mini 环形图；分别在上下文占用 `23.8%`、`64.2%`、`86.5%`、`96.8%`、`109.0%`（超出配置上限）、异常上限忽略（如误写 `100K`）及无上限场景下，环形图与 Popover 严格呈现对应状态色、刻度/降级提示与状态标签。
- [x] 点击 mini 环形图向上弹出用量明细 Popover，点击外部、按 `Esc` 或切换至其他输入区浮层/管理页时关闭；助手流式回复期间仍可点击查看且不影响发送/停止交互。
- [x] Popover 上区展示当前上下文上限、已占用大小与占比、分段进度条、非零构成明细与压缩次数（当 `compactionCount > 0` 且累计总 Token 远超上下文上限时，当前上下文仍正确反映最新请求占用，累计区正确展示含压缩前的总消耗）。
- [x] 模型有报价时，下区展示总预估花费（多币种分列）及各 Token 类型预估花费；模型无报价时自动隐藏花费总额与花费列并在底栏说明「当前模型未配置报价」。
- [x] 全仓 `pnpm format:check`、`pnpm typecheck`、`pnpm test`、`pnpm build` 全部通过。
