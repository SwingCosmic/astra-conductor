# GraphAgent 对话消息展示与工具步骤交互优化设计

状态：已实施交付。本文定义 GraphAgent 对话页（Chat）中助手回复、思考过程与各类工具调用的透明无间距排布、步骤推进展开策略、正文前工作区间折叠卡片、区间与思考自适应计时、全量工具图标映射，以及开发与测试模式专用的数据回放机制。

适用范围：GraphAgent Web 与 Electron 共用前端（`apps/graph-agent/ui/`）及共用线性图标注册表（`packages/shared-ui/src/components/icons/`）。模型选型与输入区交互归属[正式 Chat 模式升级与输入区选型](../test-chat-selection/design.md)，流式协议解析与完整会话对象演进归属[02 消息聊天](../../graph-agent/design/02_conversation-and-messaging.md)。

> [!NOTE]
> **向服务端权威态演进（待实施）**：[消息持久化与双向协议翻译设计](../../graph-agent/design/message-persistence-and-translation.md)随消息首批落地后，分段边界判定、活动时间轴与工作区间耗时（`startedAt`、`endedAt`、`durationMs`、`workSpanDurationsMs`、`responseDurationMs`）以及消息终态由服务端中间层权威计算并持久化；前端保留无状态 OmniChat 0.5.1 纯视图投影、本地步骤展开/折叠交互态（`userExpanded`）与针对运行中思考段的 1 秒视觉节拍器（`nowTick`），本文定义的视觉排布、自适应时间格式化、工具图标与外链拦截规则保持不变。工具仅展开服务端提供的公开摘要，媒体批次通过消息附件提供受控预览。归档原始数据清理后，消息正文与折叠摘要保持只读展示，对应附件入口统一显示只读的「已归档清理」状态（详见[纯投影映射规则](../../graph-agent/design/message-persistence-and-translation.md#32-与-omnichat-051-的纯投影映射规则)）。

## 1. 视觉与布局规则（透明底、无间距、细导线）

助手单轮执行中的思考过程、工具调用与正常正文回复采用与主流 Agent Harness（参考核对自 ZCode `ConsecutiveSummaryGroup` / `Reasoning` / `ToolSummaryRow` 与 DeepSeek Harness `ToolRow` / `ReasoningRow` / `TurnProcessNodeView`）对齐的极简层次，不搬运任何参考仓库运行时代码：

1. **过程步骤无卡片底色与外框**：`ActivityPanel`（单步思考或工具）与 `ActivityGroupPanel`（折叠工作区间）均声明 `presentation: { chrome: "plain", density: "compact" }`，由 `@lovekicher/omnichat` 原生隐藏装饰气泡层并消除默认外框、内边距与宽度上限；组件自身使用 `background: transparent`、`border: 0`、`border-radius: 0`。
2. **紧凑行高与零额外间距**：步骤触发行高度收敛为 `min-height: 26px`（`padding: 2px 0; font-size: 13px; line-height: 22px`）；相邻 `compact` 过程消息由组件库自动折叠 `--omnichat-gap` 间距实现紧贴排布，折叠工作区间与其紧随的正文气泡通过 `[data-primary-type="ai-activity-group"] + [data-primary-type="stream"]` 保持紧凑过渡间距。
3. **统一左侧细竖线导线**：单步展开详情（思考内容、工具结果与来源）以及折叠工作区间展开后的子步骤列表，统一通过 `margin-left: 7px; padding-left: 15px` 与 `1px solid var(--border)` 左导线建立层级，不再叠加第二层边框卡片。
4. **折叠箭头弱化展示**：单步右侧箭头默认透明，在悬停、键盘聚焦或展开态显现；折叠工作区间组头箭头保持低对比度常驻并在悬停/展开态高亮，所有数值使用 `tabular-nums` 等宽数字避免计时跳动。
5. **专属主题隔离与纯受控收发**：对话页通过 `<OmniChatApp theme="graph-agent" :override-options="chatAppOptions">` 切换至专属纯 CSS 主题 `[data-omnichat-theme="graph-agent"]`（`apps/graph-agent/ui/src/styles/_chat-theme.scss`），整体脱离默认浅色主题，全部气泡与 Markdown 样式直接绑定 `shared-ui` 语义令牌并自动适配明暗主题；同时启用 `managedSending: false` 纯受控模式，由 `useChatSession` 单一维护多轮消息列表。每次输出正常文本回复均作为独立 `stream` 消息气泡呈现，装饰气泡层与内容流（`.omnichat-message__body`）物理分离，避免顶部产生额外 `gap`。
6. **会话内连续追问与轮次隔离**：Chat 模式不引入本地 Agent Loop，每次用户发送消息对应一次原生模型请求并完整呈现服务端返回的思考、服务端工具与正文；后续追问保留当前会话内的前序消息与折叠展开状态（各轮步骤与分组键按轮次前缀隔离），并将前序公开用户/助手正文按目标协议原生格式写入请求体（OpenAI Responses 以 `input_text` / `output_text` 组装 `input` 历史，不含服务端响应 ID 或思考签名；OpenAI Chat、Anthropic Messages 与 Gemini GenerateContent 同步携带对应原生多轮历史），仅在点击「新对话」或切换后端上下文时清空。

## 2. 步骤推进展开与正文折叠状态机

```mermaid
stateDiagram-v2
  [*] --> ActiveSpan: 收到首个非内容步骤（思考 / 工具）
  ActiveSpan --> ActiveSpan: 新非内容步骤到达\n默认仅展开最新一步；保留用户手动切换项
  ActiveSpan --> CollapsedGroup: 收到新的正常文本回复\n冻结区间全局计时并折叠为「已工作 + 时长」
  CollapsedGroup --> ActiveSpan: 正文之后再次收到非内容步骤\n开启新的工作区间计时
  CollapsedGroup --> [*]: 流结束 / 中止 / 失败
  ActiveSpan --> [*]: 流结束 / 中止 / 失败
```

### 2.1 步骤推进展开与用户手动锁定规则

活跃步骤区（尚未遇到后续正常文本回复的连续非内容步骤）维护两组独立状态：

- `timeline.activeStepKey`：当前活跃区间中最新进入的非内容步骤 ID。
- `userExpanded: Record<string, boolean>`：仅在用户显式点击某一步骤切换展开/收起时写入。

单步展开判定函数 `isActivityExpanded(id, inGroup)` 按固定优先级求值：

1. 若 `Object.hasOwn(userExpanded, id)` 为真，返回 `userExpanded[id]`（用户手动展开或收起的步骤在后续步骤推进中保持不变）。
2. 若该步骤位于已折叠的工作区间内部（`inGroup === true`），默认返回 `false`。
3. 否则返回 `id === timeline.activeStepKey`（推进到新步骤时自动展开最新一步、自动合拢前序未手点步骤）。

### 2.2 正文输出触发无边距区间折叠

`toAssistantMessages` 遍历单轮线性 `MessageSegment[]`：

- 遇到连续 `ai-activity` 段时暂存至 `pending`。
- 每当遇到一条 `stream`（正常文本回复）段：
  - 若 `pending` 非空，将其整体封装为一条独立 `ai-activity-group` 消息（`groupId = "group-before-" + textSegmentId`），默认折叠，紧置于该正文消息之前；随后清空 `pending`。
  - 该 `stream` 段作为独立助手消息紧随其后输出。
- 遍历结束后，若尾部仍有未遇到正文的 `pending` 步骤，逐条输出为独立 `ai-activity` 消息，维持活跃推进展示。

折叠分组头不重复罗列步骤明细或工具汇总文案，统一展示 `已工作 <自适应时长>`，避免步骤较少时组头与展开后内部行标题重复。点击组头后展开左侧细竖线内的全部子步骤，组内每条步骤仍可独立展开查看详情。

## 3. 计时模型、区间刻度图与自适应时间单位

对话界面围绕三类互补时长进行度量：

1. **工作区间时长（`已工作 <时长>`）**：衡量单次正文输出前（或中止/不可重试出错前）的非正文工作耗时。**包含服务端等待与可重试异常的自动退避等待**（首包等待、思考、工具调用、步骤间等待、可重试退避与重试请求），**不包含客户端空档**（本地请求准备、新 Turn 上下文与 `system-reminder` 组装、打断后等待用户点击继续）以及正文流式输出本身的耗时。
2. **单步思考时长（`思考 持续了 <时长>`）**：衡量单个思考段从首次收到流式事件到首次结束的耗时。
3. **响应总时长**：衡量从上一个用户消息请求成功发出开始，一直到响应完全停止（正常完成、用户终止或不可重试/重试耗尽错误）为止的总时间，无论中间经过多少段正文、工作区间或自动重试。

### 3.1 计时区间刻度图

#### 主链路：请求发出 → 多段工作与正文 → 连续新 Turn → 终态快照

```mermaid
gantt
  title 对话主链路计时区间刻度图（横轴为相对时间）
  dateFormat mm:ss
  axisFormat %M:%S

  section 时间轴事件
  客户端本地准备 prepareChat（客户端空档，不计入） :done, c0, 00:00, 1s
  服务端等待首包 TTFT（计入工作区间 1） :active, s1, 00:01, 2s
  思考 1 reasoning（计入工作区间 1 与单步思考 1） :active, r1, 00:03, 3s
  正文 1 流式输出（中间反馈无整轮 done，不计入工作区间） :crit, m1, 00:06, 3s
  服务端等待与工具调用（计入工作区间 2） :active, t1, 00:09, 4s
  正文 2 流式输出至当前 Turn 结束（不计入工作区间） :crit, m2, 00:13, 3s
  客户端空档 · 新 Turn 组装上下文与 system-reminder（不计入工作区间） :done, c1, 00:16, 2s
  新 Turn 服务端等待与思考 2（计入工作区间 3） :active, r2, 00:18, 3s
  正文 3 流式输出至响应完全停止（不计入工作区间） :crit, m3, 00:21, 2s
  终态重复快照 response.completed（忽略，不改写已冻结耗时） :milestone, snap, 00:23, 0s

  section 各指标测量范围
  工作区间 1 · 已工作 5 秒（01s→06s） :w1, 00:01, 5s
  单步思考 1 · 持续了 3 秒（03s→06s） :rs1, 00:03, 3s
  工作区间 2 · 已工作 4 秒（09s→13s） :w2, 00:09, 4s
  工作区间 3 · 已工作 3 秒（18s→21s） :w3, 00:18, 3s
  响应总时长 · 22 秒（01s→23s，贯穿全部工作与正文） :tot, 00:01, 22s
```

#### 异常重试、打断与续行链路：可重试退避继续计时 / 不可重试错误冻结 → 点击继续

```mermaid
gantt
  title 异常重试、打断与续行场景计时区间刻度图（横轴为相对时间）
  dateFormat mm:ss
  axisFormat %M:%S

  section 事件时间轴
  请求发出与服务端等待 :active, a1, 00:00, 2s
  可重试异常（网络错误/空输出/带 Retry-After 限流） :milestone, rerr, 00:02, 0s
  自动退避等待与重试请求（不终止计时，计入同一工作区间） :active, bo, 00:02, 3s
  思考与工具执行中 :active, a2, 00:05, 2s
  用户终止或不可重试错误（拒答/账号异常/额度用尽等） :milestone, err, 00:07, 0s
  客户端空档 · 会话暂停等待用户点击继续（不计入） :done, gap, 00:07, 4s
  点击继续且续行请求成功发出 :milestone, res, 00:11, 0s
  续行服务端等待与工具执行 :active, b1, 00:11, 3s
  正文开始输出至完成 :crit, b2, 00:14, 2s

  section 各指标测量范围
  原工作区间 · 含退避重试，冻结于 07s（7 秒） :wa, 00:00, 7s
  原响应总时长 · 含退避重试，冻结于 07s（7 秒） :ta, 00:00, 7s
  续行工作区间 · 已工作 3 秒（11s→14s） :wb, 00:11, 3s
  续行响应总时长 · 5 秒（11s→16s） :tb, 00:11, 5s
```

### 3.2 工作区间的有效开始与结束时刻

#### 有效开始时刻（启动工作区间计时）

| 开始时刻类型 | 精确触发点 | 与客户端空档的边界 | 当前状态 |
| --- | --- | --- | --- |
| 用户发送新消息 / 追加提问请求成功 | `prepareChat` 完成并成功发出上游 `nativeChat` 请求的时刻 | 排除发送前输入与本地 `prepareChat` 准备空档，包含此后全部服务端等待 | 已实现（`use-chat-session.ts`） |
| 模型中间状态反馈正文结束且未返回整轮 `done` | 当前正文段收到段级 `done`（如 `output_text.done` / `content_block_stop`）或最后一条正文增量的时刻 | 忽略 `output_item.done` / `response.completed` 对已结束正文的空终态重放 | 已实现（`chat-content.ts`） |
| 单个 Turn 结束且预期继续新 Turn | 新 Turn 完成上下文与 `system-reminder` 组装并成功启动请求的时刻 | 排除 Turn 间本地上下文拼接与规则注入空档 | 多 Turn 接入时复用同一契约（待实施） |
| 打断的会话点击继续 | 用户触发继续并成功发出续行请求的时刻 | 排除打断后等待用户操作与本地准备空档 | 会话续行接入时复用同一契约（待实施） |

#### 有效结束时刻（冻结工作区间计时）

| 结束时刻类型 | 覆盖情形 | 冻结与展示行为 |
| --- | --- | --- |
| 正文开始输出 | 收到新一段非空正文的首个增量 | 计算 `durationMs = max(1000, nowMs - activeSpanStartedAt)`（且不小于组内任一单步思考时长），将前序连续非内容步骤折叠为 `已工作 <时长>`，并切换至跟踪该段正文结束时刻 |
| 用户终止输出 | 用户点击停止或页面卸载中止请求 | 冻结当前工作区间与运行中思考段（标记为 `cancelled`），同步冻结响应总时长 |
| 不可重试的响应错误 | 拒答（refusal / safety / content_filter）、账号异常、额度用尽、不可恢复的请求/响应损坏，或可重试异常在重试次数耗尽后最终失败 | 冻结当前工作区间与运行中思考段（标记为 `failed`），同步冻结响应总时长 |

**可重试异常不触发结束**：当响应异常终止且满足重试条件（如瞬时网络错误、空输出、触发限流且携带 `Retry-After` 等）时，**不终止**当前工作区间与响应总时长计时；包括退避等待（backoff / `Retry-After`）与重试发包在内的时间均连续计入同一工作区间。仅当重试耗尽转为最终失败，或遇到不可重试错误时，才按上表终止计时。

### 3.3 计时器生命周期与防偏差不变量

| 计时对象 | 字段位置 | 启动时机 | 运行态行为 | 冻结时机 |
| --- | --- | --- | --- | --- |
| 工作区间全局计时器 | `ActivityTimelineState.activeSpanStartedAt` / `groupDurationsMs` | 上表 4 类有效开始时刻 | 保持起点不变以累计服务端等待、思考、工具调用及可重试退避等待；正文流式输出期间刷新正文结束时刻供下一区间衔接 | 遇到 3 类有效结束时刻时冻结；正文开始输出时写入 `groupDurationsMs[groupId]` |
| 单步思考计时器 | `ReasoningActivity.startedAt` / `endedAt` / `durationMs` | 该思考段首次创建时记录 `startedAt` | 存在 `state === "running"` 的思考段时启用 `1000ms` 定时器刷新 `nowTick`，展示 `思考中 已持续 <时长>`（带平滑滚动进入动效） | 收到段级 `done`、后续新段进入（冻结前面全部运行态思考段）或整轮结束/中止/不可重试失败时首次冻结，固定展示 `思考 持续了 <时长>` 并停止定时器 |
| 响应总时长计时器 | `ActivityTimelineState.responseStartedAt` / `responseDurationMs`（`useChatSession.lastResponseDurationMs`） | 上一个用户消息请求成功发出（或续行请求发出）时记录 `responseStartedAt` | 贯穿整个响应周期，无论中间包含多少段正文、工具调用、连续工作区间或自动重试退避 | 响应完全停止（正常完成、用户终止或不可重试/重试耗尽错误）时冻结为 `max(1000, nowMs - responseStartedAt)`；UI 展示位随后续消息元信息设计接入 |

防偏差不变量：

1. **包含关系不变量**：同一工作区间内始终满足 `单步思考时长 ≤ 所属工作区间时长 ≤ 响应总时长`。
2. **终态重放幂等**：已结束的思考段与正文段再次收到 `done: true` 终态快照（如 `response.completed`）时，允许补全摘要文本，但严禁覆写首次冻结的 `endedAt`、`durationMs` 或下一区间起点。
3. **全量冻结前序思考段**：新段进入时冻结 `activeSegments` 中全部仍处于 `running` 的思考段，防止思考与工具交错时思考段延续至整轮结束。
4. **客户端空档与自动退避边界**：本地准备阶段（`prepareChat`）、Turn 间本地上下文与 `system-reminder` 组装、打断后等待用户点击继续属于客户端空档，不计入工作区间；可重试异常引发的自动退避等待（如网络重试、`Retry-After` 等待）属于服务端恢复等待，连续计入同一工作区间与响应总时长。

### 3.4 自适应时间单位格式化

公共函数 `formatWorkDuration(durationMs)`（`apps/graph-agent/ui/src/components/test-chat/chat-duration.ts`）统一供折叠组头与思考步骤消费，按总秒数 `max(1, round(durationMs / 1000))` 选择最多两档最大非零单位：

| 时长区间 | 格式规则 | 示例 |
| --- | --- | --- |
| `< 60 秒` | `<秒> 秒` | `已工作 8 秒`、`思考 持续了 12 秒` |
| `60 秒 ≤ t < 60 分钟` | `<分>分钟<秒>秒`（整分省略秒） | `已工作 7分钟28秒`、`已工作 2分钟` |
| `1 小时 ≤ t < 24 小时` | `<时>小时<分>分钟`（整时省略分） | `已工作 3小时54分钟`、`已工作 2小时` |
| `≥ 24 小时` | `<天>天<时>小时`（整天省略小时） | `已工作 1天4小时`、`已工作 2天` |

## 4. 全量工具调用图标与名称映射

共用线性图标表（`packages/shared-ui/src/components/icons/`）补齐工具类 24×24 线性图标（`globe`、`terminal`、`file-search`、`git-branch`、`link`、`wrench`、`alert-circle`、`book`、`list-checks`），由 `resolveToolMeta(name)`（`apps/graph-agent/ui/src/components/test-chat/chat-tool-meta.ts`）统一解析当前服务端工具与规划中的本地/协作工具：

| 类别 | 覆盖工具名（精确映射 + 关键词兜底） | 图标 |
| --- | --- | --- |
| 思考过程 | `reasoning` | `sparkles` |
| 状态覆盖 | 运行中（`running`）/ 失败（`failed`） | `loader`（旋转）/ `alert-circle`（危险色） |
| 联网检索 | `web_search` | `search` |
| 网页读取与浏览器 | `web_fetch`、`web_extractor`、`web_crawl`、`browser_*` | `globe` |
| 图片与媒体 | `web_search_image`、`image_search` / `image_generation`、`media_view` | `image-search` / `modality-image` |
| 终端与代码执行 | `code_execution`、`code_interpreter`、`execute_code`、`terminal`、`shell`、`bash`、`powershell`、`run_command` | `terminal` |
| 文件读取 | `file_read`、`read_file`、`view_file` | `modality-file` |
| 文件编辑与写入 | `file_edit`、`edit_file`、`patch_file`、`apply_patch`、`replace_file`、`write_file`、`create_file` | `edit` |
| 文件删除 | `delete_file`、`remove_file` | `trash` |
| 文件与代码搜索 | `file_search`、`search_files`、`find_files`、`grep`、`glob` | `file-search` |
| 目录浏览 | `list_dir`、`list_files` | `folder-open` |
| Git 版本控制 | `git`、`git_status`、`git_diff`、`git_commit`、`git_log` | `git-branch` |
| 文件下载 | `http_download`、`download` | `download` |
| 子代理与派发 | `subagent`、`dispatch`、`delegate`、`agent` | `users` |
| 会话消息 | `conversation_send`、`conversation_read` | `chat` |
| 记忆与技能 | `memory_*`、`skill_*` | `book` |
| 待办与计划 | `todo_*`、`plan_*` | `list-checks` |
| 引用来源 / MCP 与兜底 | `citations` / `mcp_call`、`server_tool`、未知工具 | `link` / `wrench` |

## 5. 回复超链接安全拦截与模型选择器定位

- **模型选择器打开自动定位**（`ChatModelPicker.vue`）：弹出时若存在已选模型且其所属供应商仍在候选列表内，自动将顶部供应商筛选设为当前供应商，并在列表滚动容器内居中定位到当前已选模型行（不带动外层页面滚动）；用户仍可手动切换至其他供应商或「全部供应商」。
- **回复超链接安全拦截**（`OmniChatApp`、`chat-links.ts`、`TestChatPage.vue` 与 `apps/graph-agent/src/platform/electron/main.ts`）：正文 Markdown 区域由 `<OmniChatApp>` 全局配置 `stream.linkPolicy: "safe-external-blank"` 原生处理左键与中键点击，禁止应用页内导航并仅放行显式 `http://` / `https://` 无凭据外链通过新窗口打开；自定义步骤插槽（如工具来源列表）内的链接由 `handleChatLinkActivation` 复用同源 `parseSafeExternalHref` 兜底拦截，且跳过已由 `.stream-message` 处理的事件以避免重复打开。Electron 主进程同步对 `setWindowOpenHandler` 做异常兜底并允许 `http:` / `https:` 交由系统浏览器打开，配合 `will-navigate`、`will-frame-navigate` 与 `will-attach-webview` 防止任何页内导航白屏。
- **Electron 顶部精简菜单栏**（`apps/graph-agent/src/platform/electron/main.ts`）：主窗口不隐藏顶部菜单栏（移除 `autoHideMenuBar: true`），通过 `Menu.setApplicationMenu` 仅保留精简的 `工具 → 开发者工具`（支持 `Ctrl+Shift+I` 与 `F12`）作为后续菜单项的统一扩展入口，去除 Electron 默认冗余菜单。

## 6. 开发与测试模式专用的数据回放

数据回放用于在不依赖真实上游模型的情况下，使用预置历史消息事件序列直接验证分组折叠、自适应时长、工具图标与逐步推进交互。

### 6.1 环境门控与生产隔离

`isChatReplayEnabled()`（`apps/graph-agent/ui/src/components/test-chat/chat-replay.ts`）仅在满足以下条件之一时返回 `true`：

- `import.meta.env.DEV`（Vite 开发模式）
- `import.meta.env.MODE === "test"`（Vitest 测试环境）
- `import.meta.env.VITE_ENABLE_CHAT_REPLAY === "1"`（显式开发调试开关）

常规生产构建与安装包中，`replayEnabled` 恒为 `false`，页面不渲染「数据回放」入口与回放控制栏。

### 6.2 预置剧本与渲染管线复用

回放事件直接复用与真实流式解析一致的 `ReplyDelta` 契约，经 `useChatSession` 的 `startReplay`、`applyReplayEvent`、`replayPresetInstant` 注入同一套 `appendDelta → advanceActivityTimeline → toAssistantMessages` 渲染状态机，支持：

- **一键渲染历史**：按事件声明的 `simStepMs` 推进模拟时钟，直接渲染完整最终态（覆盖多步检索、分钟/小时长耗时单位与全量工具图标集）。
- **流式回放与单步推进**：按 `delayMs` 与倍速（1x / 2x / 4x）逐步回放，支持随时暂停、单步推进与重置，便于肉眼与自动化测试核验步骤展开锁定与思考秒表。

## 7. 验收清单

- [x] 模型选择器打开时默认定位当前供应商并滚动至已选模型，仍支持切换全部供应商。
- [x] 思考过程与工具调用采用透明底、无外框、紧凑单行与左侧细导线排布，相邻步骤无多余垂直间距。
- [x] 活跃步骤推进时默认仅展开最新一步，用户手动展开或折叠的前序步骤在后续推进中保持不变。
- [x] 每次正常文本回复开始时，其前序连续非内容步骤自动折叠为无边距 `已工作 <自适应时长>` 卡片；区间总耗时由全局区间计时器记录。
- [x] 思考过程展示实时滚动秒表，结束后冻结；时长按秒、分秒、时分、天时自适应格式化。
- [x] 全量工具调用类型（含规划中的文件读写/编辑/搜索、Git、终端、子代理等）具备语义图标与兜底映射。
- [x] 回复中的合法 `http(s)` 超链接通过外部打开，相对或非法链接拦截后不跳转、不白屏。
- [x] 开发/测试模式下可通过预置历史数据一键渲染或单步回放，生产构建不展示回放入口。
