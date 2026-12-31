# GraphAgent 消息持久化与双向协议翻译设计

**待实施。** 本文描述长期目标。交付范围见[独立实施方案](../../projects/message-persistence-and-translation/implementation-plan.md)。仅第一批核心消息链路是 [Agent Loop](../../projects/agent-loop/implementation-plan.md) 的前置依赖。目录切换、中断恢复、历史续写、媒体分离和会话治理按后续批次启用。

---

## 1. 定位、边界与外部参考取舍

### 1.1 职责边界与前置定位

服务端明确划分为两层职责正交的基础设施，前端与未来外部 IM 适配器仅与上层交互：

1. **原生协议透明代理层（保留，不退役、不改原生契约）**：继续由 4 条 `/api/v1/graph-agent/proxy/...` 端点承载协议原生传输，负责 `prepareChat` 与一次性上下文准备、Core 路由解析、`ProviderOfferingModelPolicy` 策略链、凭据注入与 401 单次刷新重试、`SecretGuard` 字节级防回显净化以及协议原生错误外壳。**前端不再直接调用这 4 条透明代理端点**。
2. **消息与双向协议翻译层（新增中间层）**：承接前端内置 IM 与未来外部 IM 适配器的统一消息入口（`POST /api/v1/graph-agent/conversations/:conversationId/messages`），负责会话与消息持久化、历史与同绑定原生续写装配、统一 IR ↔ 四协议双向翻译、**持服务端独立 `AbortSignal` 进程内调用对应原生透明代理端点/管线**、单泵扇出、段边界并行持久化、按内容类型外置对象落盘、用量归一、`ActiveRunStreamBuffer` 断连追赶以及会话状态/归档留存治理。

各关联设计的职责分工如下：

| 关联文档 | 各自负责的规则边界 | 本设计的衔接方式 |
| --- | --- | --- |
| [02 消息聊天](./02_conversation-and-messaging.md) | 会话对象（`ConversationRecord`）、消息语义（`ChatMessage`）、群聊路由、收件箱与挂起临时聊天 | 落地 `conversations`（含运行状态、已读游标与归档留存态）与 `chat_messages` 表；将内置对话页收口为本地 IM 适配器（`platform: "builtin-im"`），承接流式渲染与断连追赶 |
| [03 执行层](./03_agent-loop-dispatch-and-execution.md) | `Turn → Step → CallAttempt` 执行循环、`LoopCheckpoint`、任务图与调度 | 为 `CallAttempt` 落地 `model_call_details` 表，并向上暴露步骤级翻译执行端口，使 Agent Loop 第一批直接驱动多步循环 |
| [04 工具调用](./04_tool-execution.md) | 服务端工具与本地工具区分、工具配对、同绑定原生续写与 `pause_turn` | 在 `model_call_details` 中保存 `continuation_binding_fingerprint` 与 `continuation_object_id`，将协议原生续写材料（调用项、顺序、签名、加密块）按类型外置于 `continuation-state` 对象，仅同绑定复用 |
| [05 拦截与记忆](./05_interception-memory-and-skills.md) | 原始档案长期演进（§2.5）、外置对象目录（`objects/`）、`workspaceArchiveSeq`、记忆与技能目录（`memories/`、`skills/`） | 遵循 `workspace_id` 隔离、`(conversation_id, message_seq)` 唯一、终态分配 `archive_seq`、按 `<userDataDir>/objects/<conversationId>/<objectId>` 分会话目录外置与归档清理规范，并在同一 `<userDataDir>` 预留 `memories/` 与 `skills/` |
| [业务表结构](./business-database.md) | `<graphAgentDataRoot>/graph-agent.sqlite3` Profile 业务库初始化、v1–v7 账号与模型配置表、凭据库隔离 | `graph-agent.sqlite3` 保持 **v7** 不变（仅存账号、供应商与模型配置）；会话、消息与调用详情 3 表独立落入 `<userDataDir>/state.sqlite3`（独立 `schema_migrations` **v1** 起步），确保更换数据目录时零迁移、零删除且与凭据库严格隔离 |
| [Web 共享目录记忆](./web-shared-vault.md) | 通用宿主 `DirectoryPicker` 端口（Electron `dialog.showOpenDialog` + Windows Node Shell `IFileOpenDialog` + 空白实现）与 `broker-binding.json` 原子写盘/路径防重叠规则 | 数据目录选择复用宿主注入的通用 `DirectoryPicker`（由服务端传入固定文案），指针文件 `<graphAgentDataRoot>/data-directory.json` 沿用同一 `fsyncSync` 原子替换与路径/符号链接/防重叠校验规则 |
| [原生协议透明代理](./native-proxy.md) | 四聊天协议透明代理路径挂载、Core 路由解析、`ProviderOfferingModelPolicy` 策略链、`SecretGuard` 防回显与 401 刷新恢复 | **完整保留 4 条 `/proxy/...` 透明代理端点的原生输入/原生输出契约**；前端停止直连，改为由消息与双向翻译层在进程内持服务端独立 `AbortSignal` 调用对应透明代理端点/管线 |
| [前端服务契约](./frontend-contract.md) | `IGraphAgentService` 门面、`IServiceTransport` 共享传输与 SSE 事件流 | 扩展数据目录查询/选择/切换、会话 CRUD、状态筛选、已读回执、归档/解档/原始数据清理、统一消息发送、断连追赶流、显式停止契约，Web 与 Electron 共用同一 Hono 路由 |
| [对话消息展示与工具步骤交互](../../projects/chat-message-presentation/design.md) | OmniChat 0.5.1 透明紧凑步骤排布、正文前折叠卡片、三类计时与工具图标映射 | 将权威分段状态与时间戳计算迁入服务端中间层，前端保留纯视图投影、已清理附件只读占位与本地折叠交互态 |

**与 Agent Loop 的交接。** 首批在默认目录持久化消息和调用，由服务端执行四协议翻译并向界面投影。公开正文可用于连续聊天。本轮内的原生项、签名、工具请求及暂停信号通过服务端执行结果传给宿主，支持下一步调用。跨轮读取历史续写对象、断线追赶和重启恢复分别按后续计划实施。

### 1.2 外部参考取舍

下列取舍依据本地核对提交与公开源码确认（参考仓库仅作设计输入，不引入运行时代码）：

| 参考项目与核对依据 | 借鉴并采纳的机制 | 明确舍弃的部分与原因 |
| --- | --- | --- |
| **OpenCode**（`anomalyco/opencode` `message-v2.ts` / `session.sql.ts` / `processor.ts`） | 消息信封与有序多态 `Part` 分离；`tool` 四态状态机与每段独立起止时间；同绑定条件回放 `providerMetadata`、跨协议降级时剥离控制段 | 舍弃第 4 张独立 `part` 表与逐 token 写库（改为在 `chat_messages.parts_json` 按段边界落盘，控制写放大）；舍弃无节流逐 token 事件广播 |
| **OpenClaw**（`a40554ee` `channels/message/` / `block-reply-pipeline.ts` / `chat-display-projection.core.ts`） | 能力声明式 IM 通道边界与按 `clientMessageId`/`eventId` 幂等入站；语义切换边界强制刷出（思考 ↔ 正文 ↔ 工具）；展示层作为只读纯投影 | 舍弃将 HTTP 断开直接绑定上游取消（`openai-http.ts`）；外部平台投递重试队列留给未来外部适配器，不塞入核心翻译层 |
| **Hermes Agent**（`53a00ef7` `hermes_cli/home_layout.py` / `hermes_cli/config_home.py` / `persistence/sqlite/_schema_ddl.py` / `gateway/stream_consumer.py` / `gateway/platforms/base.py`） | `HomeLayout` 四分桶用户数据目录布局（`state.db` + `memories/` + `skills/` + 可回收 `cache/` 同目录自包含、零 I/O 布局对象、失效符号链接/未挂载目录 fail-closed、切换目录不删除不迁移旧数据）；`SessionSource` 统一会话来源标识；单调序列号排序与 `prompt_snapshot_hash` 去重；流消费器显式段分隔信号 | 舍弃 65 列宽表及在消息表混存 `codex_reasoning_items`/`api_content` 等协议专属列（重载荷按类型外置，索引元信息归入 `model_call_details`）；舍弃将凭据密钥（`.env`/`auth.json`/`vault/`）与用户数据混放在同一目录的做法（GraphAgent 凭据与账号/模型配置严格留在 `<graphAgentDataRoot>`） |
| **OmniRoute**（`2f42a9ac` `open-sse/handlers/usageExtractor.ts` / `utils/streamHandler.ts` / `utils/streamPayloadCollector.ts` / `callLogArtifacts.ts`） | 三独立 Watchdog（字节停滞/首内容停滞/总时长）；实时增量 `SummaryReducer` 与原生档案的写入解耦且永不丢弃 `error`；跨四协议 Token 归一公式；tool_call 缺失 `index` 与拼接 JSON 防护 | 舍弃 N×N 代理间双向转换矩阵与超长单文件（GraphAgent 采用「1 套内部 IR ↔ 4 套协议适配器」星型拓扑）；舍弃 `clientDisconnectGracePeriodMs` 猜测式宽限（运行态显式解耦）；主存储分流改为按内容类型确定性外置，不按体积阈值猜测 |
| **New API**（`bd900c86` `relay/channel/claude/relay-claude.go` / `relay/helper/stream_scanner.go`） | 中断流保留已捕获的 `message_start` 输入/缓存用量并标记来源；以首个有效业务帧而非 TCP 头计算 TTFT | 舍弃无类型大 JSON 杂物列 `Log.Other` 与耦合 HTTP 框架上下文的阻塞读流器 |
| **ZCode**（`82a618d4` `packages/ui/src/v4/sessionDataLayer.ts` / `conversationProjectionStore.ts`） | 「关闭视图 ≠ 停止运行」不变式；服务端权威 `snapshot` 原子替换 + 连续 `delta` 序号校验；断线带 `afterSeq` 追赶或回退快照；乐观发送 2000ms 确认宽限窗 | 舍弃前端多面板共享复杂状态缓存结构，保持薄 IM 客户端单会话投影简洁 |
| **DeepSeek Harness**（`9e7a0955` `packages/session/session-persistence-jsonl/src/index.ts`） | 单调序号偏移、写租约与进程重启后连续性恢复语义 | 舍弃 JSONL 作为主业务存储（GraphAgent 统一以 `<userDataDir>/state.sqlite3` 为主账本，原始与大类载荷按类型外置 `<userDataDir>/objects/<conversationId>/`） |

---

## 2. 双根分离架构、用户数据目录布局与 state.sqlite3 v1 三表设计

### 2.1 双根分离、内容类型分流与 state.sqlite3 v1 约定

系统将「本机 Profile 基础设施与凭据」与「用户可指定的数据目录」严格拆分为两个独立根目录：

1. **Profile 根目录（`<graphAgentDataRoot>`，按 Profile 固定，Windows 默认 `%APPDATA%\GraphAgent`）**：存放 `graph-agent.sqlite3`（保持 **v7**，保存账号、自定义供应商、模型目录/配置、预置包与价卡）、`private-business.json`、`credential-sharing/`、`broker-binding.json`、`app-settings.json`、**`data-directory.json`**（当前活跃用户数据目录指针）、`data-version.json` 以及 Electron Chromium 运行目录。切换数据目录时本目录内容保持不变，**任何凭据、DPAPI 授权文件、OAuth 令牌或认证头严禁进入 `<userDataDir>`**。
2. **用户可指定数据目录（`<userDataDir>`，默认 `<graphAgentDataRoot>/data`，运行时可分步切换，支持进程级临时环境变量 `GRAPH_AGENT_WORKSPACE_DATA_DIR`）**：参考 Hermes Agent 的 `HomeLayout` 四分桶纪律（剔除其密钥与认证目录），作为全部用户自有会话、外置对象与后续自定义技能/记忆的统一自包含根目录：

```text
<userDataDir>/
├── state.sqlite3                  # 独立 SQLite 数据库（WAL、foreign_keys=ON、busy_timeout=5000）
│                                  # 独立 schema_migrations（从 v1 起步）：conversations / chat_messages / model_call_details
│                                  # 后续按需演进 memory_observations / dream_candidates / dream_stage_runs / backfill_batches
├── objects/                       # 按内容类型外置存储，按会话目录隔离
│   └── <conversationId>/
│       └── <objectId>             # 配套 <objectId>.meta.json（5 类外置对象）
├── memories/                      # 预留：用户与工作区 Markdown 记忆（MEMORY.md、USER.md、short-term/、long-term/、journal/、.store/index.sqlite3）
├── skills/                        # 预留：用户自定义技能包（<category>/<skill-slug>/SKILL.md + assets/scripts）
├── prompts/                       # 预留：用户提示词覆盖与自定义人格模板
├── artifacts/                     # 预留：用户/Agent 交付物与计划产物
├── cache/                         # 预留：可回收本地缓存与临时草稿（cache/scratch/），与持久数据严格隔离
└── .graph-agent-data.lock         # 独占目录锁，防止多个进程或不同 Profile 并发打开同一 state.sqlite3
```

**三张会话表放入 `<userDataDir>/state.sqlite3`（而非 `<graphAgentDataRoot>/graph-agent.sqlite3`）的设计理由**：

- **零删除、零迁移且 100% 可逆的目录切换**：若 3 张表留在 `graph-agent.sqlite3` 而仅将 `objects/` 放入可切换目录，更换目录后会立即出现悬空 `objectId` 或两份目录会话混排。将 `state.sqlite3` 与 `objects/`、`memories/`、`skills/` 共同置于 `<userDataDir>` 后，切换至目录 B 即刻呈现目录 B 自身完整的会话、外置对象、技能与记忆（空目录即干净初始态）；切回目录 A 则原封不动恢复全部历史，全程无需迁移或删除任何旧目录文件。
- **独立 Schema 演进**：`<userDataDir>/state.sqlite3` 维护自身的 `schema_migrations` 表，从 **v1** 起步，不修改 `<graphAgentDataRoot>/graph-agent.sqlite3` 的 v1–v7 历史 DDL 与校验和，也不牵动外层 `data-version.json` 的 `businessDataVersion`。
- **与账号/模型配置的松耦合**：`model_call_details.account_id` 与 `conversations.default_selection_json` 仅存逻辑引用快照，不建跨库外键。若目标目录中的历史会话引用了当前 Profile 中已删除或停用的账号/模型，历史消息仍完整可读，用户再次发送时由服务端按实时可用候选校验并提示选择可用模型。

在 `<userDataDir>` 内部，系统采用**按内容类型确定性分流（不按字节大小猜测）**的两介质三层存储模型：

1. **SQLite 展示与会话状态层（`state.sqlite3` 的 `conversations` + `chat_messages`）**：仅存放可查询、可索引与轻量展示摘要字段，服务会话列表状态、未读计数、归档/留存治理、历史加载、OmniChat 渲染与跨协议降级回放。严禁写入凭据、认证头、协议原始请求/响应体、完整工具输出、内联二进制/base64 附件、`thoughtSignature` 或 `encrypted_content`。归档与清理操作永不删改 `chat_messages`。
2. **SQLite 调用索引与统计层（`state.sqlite3` 的 `model_call_details`）**：以逻辑模型调用（`call_id`）为粒度，代理认证重发沿用原调用，仅存放路由与绑定指纹、轻量请求参数摘要（`request_meta_json`）、外置对象引用 ID、结构化可查询 Token 用量、工具计数摘要、停止原因、HTTP 状态、脱敏错误与耗时指标。一条助手 `chat_messages` 记录可关联 1 至 N 条 `model_call_details` 记录（覆盖重试、多步工具循环或 `pause_turn` 续写）。
3. **按会话目录隔离的外置对象库（`<userDataDir>/objects/<conversationId>/<objectId>`）**：按内容类型强制外置 5 类重载荷（原生请求、净化后的原生响应/SSE 事件档案、工具调用完整输入输出、二进制/多模态附件、同绑定原生续写材料）。按 `conversationId` 组织目录，使单会话归档清理具备 O(1) 目录级原子回收能力且不存在跨会话共享引用歧义。

**`state.sqlite3` 初始化与 v1 建表约定**：

- 每个 `<userDataDir>` 打开时初始化独立 `<userDataDir>/state.sqlite3`（WAL 模式、`foreign_keys = ON`、`busy_timeout = 5000`），并创建自身的 `schema_migrations(version INTEGER PRIMARY KEY, checksum TEXT NOT NULL, applied_at TEXT NOT NULL)`。
- **v1 迁移**一次性建立下方 3 张表（`conversations`、`chat_messages`、`model_call_details`）及索引。布局对象（`UserDataDirectoryLayout`）构造阶段零 I/O；仅在显式初始化或打开目录时创建 `objects/` 与 `state.sqlite3`，`memories/`、`skills/`、`prompts/`、`artifacts/`、`cache/` 可随初始化建立或按功能首次写入时按需创建。

```mermaid
erDiagram
    conversations ||--o{ chat_messages : "state.sqlite3: 按 message_seq 有序包含（归档清理永不删改）"
    conversations ||--o{ model_call_details : "state.sqlite3: 归属会话（清理时删除）"
    conversations ||--o{ conversation_objects : "userDataDir/objects/conversationId/ 目录隔离外置对象"
    chat_messages ||--o{ model_call_details : "1 条消息关联 1..N 次调用"
    profile_accounts |o..o{ model_call_details : "跨库逻辑引用 account_id（graph-agent.sqlite3，无外键）"
    chat_messages |o..o{ conversation_objects : "按类型引用 tool-call-detail 与 attachment-blob"
    model_call_details |o..o{ conversation_objects : "按类型引用 native-request/response/continuation/tool"
```

### 2.2 表 1：`conversations`（会话列表表）

对齐 [02 消息聊天](./02_conversation-and-messaging.md#7-关键契约) 的 `ConversationRecord`，当前 Chat 模式默认写入固定默认工作区（`workspace_id = 'chat-default'`）、`kind = 'direct'`、`purpose = 'discussion'`；同步内置会话运行态、已读游标与归档原始数据留存治理字段，预留群聊与临时工作群列。

```sql
CREATE TABLE conversations (
  conversation_id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'direct' CHECK(kind IN ('direct', 'group')),
  purpose TEXT NOT NULL DEFAULT 'discussion'
    CHECK(purpose IN ('discussion', 'work', 'temporary', 'recap', 'dream', 'review')),
  title TEXT NOT NULL DEFAULT '',
  title_source TEXT NOT NULL DEFAULT 'auto' CHECK(title_source IN ('auto', 'user')),
  member_refs_json TEXT NOT NULL DEFAULT '[]',
  goal_id TEXT,
  ephemeral INTEGER NOT NULL DEFAULT 0 CHECK(ephemeral IN (0, 1)),
  parent_conversation_id TEXT,
  workstream_id TEXT,
  idle_activation_json TEXT,
  default_selection_json TEXT,
  message_count INTEGER NOT NULL DEFAULT 0,
  last_message_seq INTEGER NOT NULL DEFAULT 0,
  last_read_seq INTEGER NOT NULL DEFAULT 0,
  last_run_status TEXT NOT NULL DEFAULT 'idle'
    CHECK(last_run_status IN ('idle', 'running', 'completed', 'failed', 'cancelled', 'incomplete')),
  last_error_json TEXT,
  last_message_preview TEXT NOT NULL DEFAULT '',
  last_message_at TEXT,
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  archived_at TEXT,
  raw_retention_state TEXT NOT NULL DEFAULT 'active'
    CHECK(raw_retention_state IN ('active', 'reclaimable', 'purged')),
  reclaim_eligible_at TEXT,
  raw_purged_at TEXT,
  raw_purge_reason TEXT
    CHECK(raw_purge_reason IN ('manual', 'quota-pressure', 'retention-expired'))
);

CREATE INDEX idx_conversations_workspace_updated
  ON conversations(workspace_id, archived_at, updated_at DESC);
CREATE INDEX idx_conversations_workspace_status
  ON conversations(workspace_id, archived_at, last_run_status, updated_at DESC);
CREATE INDEX idx_conversations_reclaimable
  ON conversations(workspace_id, raw_retention_state, archived_at ASC)
  WHERE raw_retention_state = 'reclaimable';
CREATE INDEX idx_conversations_goal
  ON conversations(goal_id) WHERE goal_id IS NOT NULL;
```

| 字段 | 类型与约束 | 职责与写入规则 |
| --- | --- | --- |
| `conversation_id` | `TEXT PK` | 稳定会话 ID（UUID），创建后不可变 |
| `workspace_id` | `TEXT NOT NULL` | 工作区隔离键；Chat 模式固定使用 `'chat-default'`，Work 模式绑定对应项目 `workspaceId` |
| `kind` / `purpose` | `TEXT NOT NULL` | 会话形态（私聊/群聊）与业务用途，对齐 `02` 契约 |
| `title` / `title_source` | `TEXT NOT NULL` | 会话标题与来源；`auto` 初始取首条用户消息截断文本，用户手动改名后置为 `user` 且不再自动覆写 |
| `member_refs_json` | `TEXT NOT NULL` | `ConversationActorRef[]` JSON 数组；Chat 私聊默认包含当前用户与默认助手标识 |
| `goal_id` / `ephemeral` / `parent_conversation_id` / `workstream_id` / `idle_activation_json` | 可空 / `INTEGER` | 预留给 Work/Swarm 临时工作群与空闲接话策略，与 `02` §2.2 及 §7 一致 |
| `default_selection_json` | `TEXT` 可空 | 记录该会话最近使用的 `{ providerId, accountId, modelId, protocol, thinking }`，切回会话时恢复选型建议（仍按实时候选核验） |
| `message_count` / `last_message_seq` | `INTEGER NOT NULL` | 冗余统计列，随消息写入在同一事务内单调递增，支撑列表渲染、`message_seq` 分配与未读计数 |
| `last_read_seq` | `INTEGER NOT NULL DEFAULT 0` | 用户已读到的最高 `message_seq`；发送用户消息时在同事务自动推进至该用户消息的 `message_seq`；经已读回执接口严格单调推进 |
| `last_run_status` | `TEXT NOT NULL DEFAULT 'idle'` | 最近一次运行状态（`idle` / `running` / `completed` / `failed` / `cancelled` / `incomplete`）；启动新运行时置 `running`，终态提交或崩溃恢复时同步收敛 |
| `last_error_json` | `TEXT` 可空 | 最近一次失败终态的公开错误摘要 `{ code, message, occurredAt }`；后续新运行启动或运行成功时自动清空为 `NULL` |
| `last_message_preview` / `last_message_at` | `TEXT` | 最近一条可见消息的纯文本摘要（上限 160 字符）与 UTC ISO-8601 时间 |
| `revision` | `INTEGER NOT NULL` | 乐观并发版本号，每次元信息、归档或清理更新递增 |
| `created_at` / `updated_at` / `archived_at` | `TEXT` | UTC ISO-8601 时间戳；`archived_at` 非空表示会话已归档为只读态 |
| `raw_retention_state` | `TEXT NOT NULL DEFAULT 'active'` | 原始数据留存态：`active`（活跃保留）、`reclaimable`（已归档、进入可回收宽限池、允许解档）、`purged`（原始调用与外置对象已清理、永久不可解档） |
| `reclaim_eligible_at` | `TEXT` 可空 | 归档时写入的可选/可配置宽限截止时间戳，供自动存储配额或留存期扫描优先判断；解档或清理后置 `NULL` |
| `raw_purged_at` / `raw_purge_reason` | `TEXT` 可空 | 原始数据完成清理的 UTC 时间戳与触发原因（`manual` / `quota-pressure` / `retention-expired`） |

### 2.3 表 2：`chat_messages`（聊天消息表）

存储前端统一展示消息，是对话页与所有 IM 适配器的唯一展示权威源。`parts_json` 仅保存轻量展示段与外置对象指针；归档与原始数据清理永不修改或删除本表记录。

```sql
CREATE TABLE chat_messages (
  message_id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(conversation_id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL,
  thread_id TEXT,
  message_seq INTEGER NOT NULL,
  turn_id TEXT,
  role TEXT NOT NULL CHECK(role IN ('user', 'assistant', 'system', 'tool')),
  sender_json TEXT NOT NULL,
  client_message_id TEXT,
  reply_to_message_id TEXT,
  mentions_json TEXT NOT NULL DEFAULT '{"mentionInstanceIds":[],"mentionAll":false}',
  status TEXT NOT NULL
    CHECK(status IN ('pending', 'streaming', 'completed', 'failed', 'cancelled', 'incomplete')),
  parts_json TEXT NOT NULL DEFAULT '[]',
  display_meta_json TEXT,
  usage_summary_json TEXT,
  error_json TEXT,
  revision INTEGER NOT NULL DEFAULT 1,
  archive_seq INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT,
  UNIQUE(conversation_id, message_seq)
);

CREATE UNIQUE INDEX idx_chat_messages_client_id
  ON chat_messages(conversation_id, client_message_id)
  WHERE client_message_id IS NOT NULL;
CREATE INDEX idx_chat_messages_conv_seq
  ON chat_messages(conversation_id, message_seq);
CREATE INDEX idx_chat_messages_turn
  ON chat_messages(turn_id) WHERE turn_id IS NOT NULL;
CREATE INDEX idx_chat_messages_archive
  ON chat_messages(workspace_id, archive_seq) WHERE archive_seq IS NOT NULL;
```

| 字段 | 类型与约束 | 职责与写入规则 |
| --- | --- | --- |
| `message_id` | `TEXT PK` | 稳定消息 ID（UUID），与 `call_id` 严格解耦 |
| `conversation_id` / `workspace_id` / `thread_id` | `TEXT` | 所属会话（仅在彻底删除会话时级联删除）、工作区与可选讨论线程 ID |
| `message_seq` | `INTEGER NOT NULL` | 会话内从 1 递增的严格单调序号；前端与历史回放始终按 `message_seq` 排序，禁止按时间戳排序 |
| `turn_id` | `TEXT` 可空 | 关联同一输入触发的回复轮次（用户消息与其触发的助手消息共享 `turn_id`），直接承接 `03` Turn 语义 |
| `role` / `sender_json` | `TEXT NOT NULL` | 逻辑角色与 `ConversationActorRef`（`{ kind: "user", userId }` 或 `{ kind: "agent", instanceId }`） |
| `client_message_id` | `TEXT` 可空 | IM 客户端生成的幂等键；部分唯一索引防止弱网重发产生重复用户消息 |
| `reply_to_message_id` / `mentions_json` | `TEXT` | 回复目标消息 ID 与被提及成员列表（`{ mentionInstanceIds, mentionAll }`） |
| `status` | `TEXT NOT NULL` | 用户消息落盘即为 `completed`；助手消息由 `pending → streaming → completed/failed/cancelled/incomplete` 流转 |
| `parts_json` | `TEXT NOT NULL` | 有序轻量展示 `MessageSegment[]` JSON（详见 §3.1），仅在段边界与终态提交更新；`tool` 段仅保存摘要、短预览与服务端内部 `detailObjectId` 指针（公开投影移除），`file` 段仅保存文件元信息与 `objectId` 指针，不内联完整工具输出或二进制/base64 附件 |
| `display_meta_json` | `TEXT` 可空 | 发送时冻结的 `MessageDisplayMeta`（模型/账号/端点/思考摘要/响应总耗时），不随后续改选模型变化 |
| `usage_summary_json` | `TEXT` 可空 | 本消息关联全部 `CallAttempt` 聚合后的 `NormalizedUsage` 摘要，供展示层直接读取 |
| `error_json` | `TEXT` 可空 | 脱敏后的公开错误 `{ code, message, retryable }`，严禁包含密钥或堆栈 |
| `revision` | `INTEGER NOT NULL` | 每次持久化更新递增，按预期修订相等进行条件更新 |
| `archive_seq` | `INTEGER` 可空 | 消息进入终态时在事务内按 `workspace_id` 分配的单调归档序号，直接承接 [05 §3.2](./05_interception-memory-and-skills.md#32-做梦) 整理水位线 |
| `created_at` / `updated_at` / `completed_at` | `TEXT` | UTC ISO-8601 时间戳；`completed_at` 在终态提交时一次性写入 |

### 2.4 表 3：`model_call_details`（请求响应索引与用量表）

按单次逻辑模型调用（`CallAttempt`）记录调用身份、轻量参数摘要、外置对象指针、同绑定续写指纹、可查询 Token 用量与耗时指标，对齐 [03 §1](./03_agent-loop-dispatch-and-execution.md#1-执行层次) 与 [05 §2.5](./05_interception-memory-and-skills.md#25-原始消息档案)。所有原始请求体、原生响应/SSE 档案、完整工具输入输出及不透明续写载荷一律按类型存入 `<userDataDir>/objects/<conversationId>/<objectId>`，本表不内联重载荷。

```sql
CREATE TABLE model_call_details (
  call_id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(conversation_id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL,
  message_id TEXT NOT NULL REFERENCES chat_messages(message_id) ON DELETE CASCADE,
  turn_id TEXT,
  step_id TEXT,
  attempt_index INTEGER NOT NULL DEFAULT 1,
  transport_attempt_count INTEGER NOT NULL DEFAULT 0,
  auth_refresh_count INTEGER NOT NULL DEFAULT 0,
  provider_id TEXT NOT NULL,
  offering_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  upstream_model_id TEXT NOT NULL,
  protocol TEXT NOT NULL,
  binding_revision TEXT NOT NULL,
  prompt_snapshot_hash TEXT,
  request_meta_json TEXT,
  request_object_id TEXT,
  response_object_id TEXT,
  continuation_object_id TEXT,
  continuation_binding_fingerprint TEXT,
  tool_detail_object_ids_json TEXT NOT NULL DEFAULT '[]',
  object_capture_state TEXT NOT NULL DEFAULT 'pending'
    CHECK(object_capture_state IN ('pending', 'complete', 'incomplete', 'write-failed')),
  tokens_in INTEGER,
  tokens_out INTEGER,
  tokens_cache_read INTEGER,
  tokens_cache_write INTEGER,
  tokens_reasoning INTEGER,
  usage_provenance TEXT
    CHECK(usage_provenance IN ('provider', 'partial', 'estimated', 'unavailable')),
  usage_raw_json TEXT,
  tool_usage_json TEXT,
  finish_reason TEXT,
  stop_reason_normalized TEXT,
  http_status INTEGER,
  error_json TEXT,
  started_at TEXT NOT NULL,
  first_byte_at TEXT,
  first_token_at TEXT,
  completed_at TEXT,
  ttft_ms INTEGER,
  duration_ms INTEGER,
  revision INTEGER NOT NULL DEFAULT 1
);

CREATE INDEX idx_model_call_details_message
  ON model_call_details(message_id, attempt_index);
CREATE INDEX idx_model_call_details_conv_started
  ON model_call_details(conversation_id, started_at DESC);
CREATE INDEX idx_model_call_details_account_started
  ON model_call_details(account_id, started_at DESC);
CREATE INDEX idx_model_call_details_continuation
  ON model_call_details(conversation_id, continuation_binding_fingerprint, completed_at DESC)
  WHERE continuation_object_id IS NOT NULL;
```

| 字段分组 | 字段清单 | 职责与不变式 |
| --- | --- | --- |
| 关联定位 | `call_id`、`conversation_id`、`workspace_id`、`message_id`、`turn_id`、`step_id`、`attempt_index` | 宿主每次尝试独立一行，步骤内从 1 递增。代理内部的 401 刷新重发沿用同一行，`transport_attempt_count` 计实际发送次数，`auth_refresh_count` 计认证刷新次数 |
| 绑定快照 | `provider_id`、`offering_id`、`account_id`、`model_id`、`upstream_model_id`、`protocol`、`binding_revision`、`prompt_snapshot_hash` | 固化本次调用的路由身份与系统提示词 SHA-256 摘要，作为同绑定续写与费用归因依据 |
| 轻量请求参数摘要 | `request_meta_json` | 仅记录可查询的轻量参数摘要（如 `{ temperature, maxTokens, reasoningEffort, toolNames, historyCount, stream }`），禁止存放完整原生请求体或消息正文 |
| 外置对象引用与指纹 | `request_object_id`、`response_object_id`、`continuation_object_id`、`continuation_binding_fingerprint`、`tool_detail_object_ids_json`、`object_capture_state` | 按类型分别指向 `<userDataDir>/objects/<conversationId>/<objectId>` 中的 `native-request`、`native-response`/`native-sse-log`、`continuation-state` 与 `tool-call-detail` 对象；`continuation_binding_fingerprint` 为确定性绑定指纹，支持 SQLite 侧快速命中同绑定校验后再按需读取外置续写对象；`object_capture_state` 记录档案状态（见 §2.5.1） |
| 可查询用量与工具摘要 | `tokens_in`、`tokens_out`、`tokens_cache_read`、`tokens_cache_write`、`tokens_reasoning`、`usage_provenance`、`usage_raw_json`、`tool_usage_json` | 结构化列严格区分 `NULL`（未上报）与 `0`（上报为零）；满足 `tokens_cache_read ≤ tokens_in` 与 `tokens_reasoning ≤ tokens_out` 跨协议不变式；`usage_raw_json` 保留上游原样用量对象；`tool_usage_json` 仅保存工具名、调用次数与状态汇总，不含工具详细入参和返回体 |
| 结果与耗时 | `finish_reason`、`stop_reason_normalized`、`http_status`、`error_json`、`started_at`、`first_byte_at`、`first_token_at`、`completed_at`、`ttft_ms`、`duration_ms` | `ttft_ms` 以首个有效内容/思考/工具增量时刻 `first_token_at` 与 `started_at` 之差计算（忽略纯心跳/空事件帧）；`duration_ms` 为整次调用总耗时 |

### 2.5 按内容类型外置存储、归档宽限期与清理规则

#### 2.5.1 按内容类型确定性分流（不按字节大小猜测）

SQLite 与外置对象库之间**严格按内容类型确定性分流，不按字节大小阈值动态溢出**。所有外置对象统一落盘至按会话隔离的目录 `<userDataDir>/objects/<conversationId>/<objectId>`（配套轻量 JSON 元数据头或固定 `<objectId>.meta.json` 记录 `objectType`、`contentType`、`sha256`、`byteLength`、`createdAt`）：

| 存储介质 | 内容类型标识 | 强制存放内容 | SQLite 引用与关联规则 |
| --- | --- | --- | --- |
| **受限对象库** | `native-request` | 路由确定、策略编译完成后的完整无凭据协议请求体，保留回填的签名、加密块及未知字段 | `model_call_details.request_object_id` |
| **受限对象库** | `native-response` / `native-sse-log` | 经凭据防回显检查的完整响应体或原始 SSE 字节流，保留帧顺序、终止事件、未知字段和协议控制材料 | `model_call_details.response_object_id` 按实际响应类型引用其一 |
| **外置对象库** | `tool-call-detail` | 完整工具调用入参与详细输出（搜索结果列表、代码执行 `stdout`/`stderr`、网页抓取正文、MCP 载荷等） | `model_call_details.tool_detail_object_ids_json` 与 `chat_messages.parts_json` 中 `tool.detailObjectId` |
| **外置对象库** | `attachment-blob` | 嵌入式文件与二进制/多模态附件（图片、PDF、base64 `inlineData`、用户上传文件、生成产物） | `chat_messages.parts_json` 中 `file.objectId` |
| **外置对象库** | `continuation-state` | 协议原生同绑定续写载荷（`encrypted_content`、`thoughtSignature`、Anthropic `thinking`+`signature`/`server_tool_use`+`*_tool_result`/`pause_turn` 块、原生 `output[]`/`content[]`/`parts[]`） | `model_call_details.continuation_object_id`（配套 `continuation_binding_fingerprint`） |
| **SQLite 表** | 展示摘要与索引统计 | `conversations` 元信息/状态/已读/留存态；`chat_messages` 轻量展示 `parts_json`；`model_call_details` 路由、轻量 `request_meta_json`、结构化用量、耗时、错误与对象指针 | 直接参与查询、列表排序、用量统计与 UI 渲染 |

**原生档案与投影分开保存。** 原生档案保留完整无凭据请求体与代理交付的响应体。CoT 签名、`thoughtSignature`、`encrypted_content`、原生工具项和其他协议加密字段允许同时存在于原生档案及按需派生的 `continuation-state`。派生对象仅供执行层使用。展示摘要、`SummaryReducer` 和解析后的事件都不能替代原始档案。

**完整性。** 初始状态为 `pending`。响应通过安全检查后按顺序分块写入临时文件，写入队列有界，必要时等待写盘，不按帧数或累计字节截断正常响应。请求与响应均完整落盘后才标记 `complete`。取消、异常断流、安全阻断或缺失响应标记 `incomplete`，只允许保留通过检查的部分。写盘失败标记 `write-failed`，能写入 SQLite 时继续保存可展示内容、用量和错误。

**写盘顺序与孤立文件清理**：任何外置对象都必须先写入同目录临时文件再原子重命名为 `<userDataDir>/objects/<conversationId>/<objectId>`，写盘完成后再提交对应 SQLite 事务。进程启动维护任务或分步切换目录就绪后扫描 `<userDataDir>/objects/` 目录，清理以下两类残留：(1) 所属会话已删除或已处于 `raw_retention_state = 'purged'` 的残留目录；(2) 无任何 DB 记录引用且创建超过 24 小时的孤立对象文件。

#### 2.5.2 归档 → 可回收宽限期 → 清理 → 不可逆解档守卫

会话的原始请求/响应记录（`model_call_details`）与全部外置对象（`<userDataDir>/objects/<conversationId>/`）遵循四阶段确定性留存生命周期，而 `chat_messages` 在归档与清理全过程中始终保持完整、只读可读：

```mermaid
stateDiagram-v2
    [*] --> Active: 新建会话<br/>archived_at = NULL<br/>raw_retention_state = active

    Active --> Reclaimable: 归档 (POST .../archive)<br/>写入 archived_at 与 reclaim_eligible_at<br/>进入可回收池（chat_messages 不删改）

    Reclaimable --> Active: 宽限期解档 (POST .../unarchive)<br/>清空 archived_at 与 reclaim_eligible_at<br/>恢复完整读写与原生续写

    Reclaimable --> Purged: 清理触发<br/>1) 自动存储配额压力 FIFO (archived_at ASC)<br/>2) 手动单会话/批量清理<br/>删除 model_call_details 与 objects/conversationId/

    Purged --> Purged: 尝试解档被严格拒绝<br/>HTTP 409 Conflict<br/>CONVERSATION_RAW_DATA_PURGED

    Active --> Deleted: 删除会话 (DELETE)
    Reclaimable --> Deleted: 删除会话 (DELETE)
    Purged --> Deleted: 删除会话 (DELETE)
    Deleted --> [*]
```

具体操作约束如下：

1. **归档（`POST /api/v1/graph-agent/conversations/:conversationId/archive` 或等价 `PATCH`）**：
   - 若会话存在运行中的任务（`activityStatus === "running"`），后端拒绝归档并返回 `409 Conflict`（错误码 `CONVERSATION_RUN_ACTIVE`），确保已归档会话不会继续产生新调用或外置对象。
   - 事务内写入 `archived_at = nowIso`、将 `raw_retention_state` 由 `'active'` 置为 `'reclaimable'`，并按配置写入可选宽限截止时间 `reclaim_eligible_at`（如 `archived_at + retentionGraceMs`）。
   - `chat_messages` **永不修改或删除**，前端仍可完整只读浏览全部对话文本与折叠摘要；该会话的 `model_call_details` 行与 `<userDataDir>/objects/<conversationId>/` 整体进入可回收池。
2. **宽限期解档（`POST /api/v1/graph-agent/conversations/:conversationId/unarchive`）**：
   - 当 `raw_retention_state === 'reclaimable'` 时允许解档：清空 `archived_at = NULL`、`reclaim_eligible_at = NULL`，并将 `raw_retention_state` 恢复为 `'active'`；会话重新开放发送消息与同绑定原生续写。
3. **原始数据清理 / Purge**：
   - **触发条件 A · 自动存储配额压力 / 留存期扫描**：当工作区外置对象总占用与可回收归档总占用超过配置配额上限（或到达留存过期策略条件）时，后台回收器仅选取 `raw_retention_state = 'reclaimable'` 且无活跃运行的会话，按 **`archived_at ASC`（FIFO）** 依次清理直至降至安全水位线。**严禁触碰任何 `raw_retention_state = 'active'` 或运行中的会话**。
   - **触发条件 B · 用户显式手动清理**：用户可通过单会话接口 `POST /api/v1/graph-agent/conversations/:conversationId/purge-raw` 或工作区批量接口 `POST /api/v1/graph-agent/conversations/purge-archived-raw` 立即清理处于 `'reclaimable'` 状态的已归档会话（不受宽限截止时间阻塞；对 `'active'` 或运行中会话返回 `409 Conflict`；对已 `'purged'` 会话幂等返回）。
   - **崩溃安全清理顺序**：先在 SQLite 事务内校验 `raw_retention_state = 'reclaimable'`，删除该会话全部 `model_call_details` 记录，并更新 `conversations` 置 `raw_retention_state = 'purged'`、`raw_purged_at = nowIso`、`raw_purge_reason = 'manual' | 'quota-pressure' | 'retention-expired'`、`reclaim_eligible_at = NULL`、`revision = revision + 1`；事务提交后递归删除目录 `<userDataDir>/objects/<conversationId>/`（若进程在两步间崩溃，启动恢复扫描自动补删该目录）。
   - **清理后的展示语义**。保留消息正文与公开工具摘要。已清理附件显示只读占位，不再提供预览。
4. **清理后不可逆解档守卫**：
   - 当 `raw_retention_state === 'purged'` 时，**严格禁止解档**。后端对任何解档请求（`POST .../unarchive` 或试图清空 `archived_at` 的 `PATCH`）均拒绝并返回 HTTP **`409 Conflict`** 与结构化错误码 **`CONVERSATION_RAW_DATA_PURGED`**。
   - 前端依据列表与详情中的 `canUnarchive` 标志禁用或隐藏解档操作，并提示「原始请求与上下文数据已归档清理，仅支持只读查看或删除」。

### 2.6 用户可指定数据目录与分步切换机制

沿用[凭据迁移状态机](../../common/core/credential-sharing/state-machine.md#2-目标状态与提交点)中持久选择、实际接入和未完成操作分离的做法。目录切换可分步验证、重试和恢复，允许短暂暂停聊天服务。只有提交选择时改变目录归属。切换不复制、迁移或删除旧目录的业务数据。

#### 2.6.1 目录解析优先级、指针文件与不可用处理

1. **解析优先级**：
   - **优先级 1（进程级临时覆盖）**：环境变量 `GRAPH_AGENT_WORKSPACE_DATA_DIR` 非空时，解析为绝对路径且仅作用于当前进程，不读取也不修改 `data-directory.json`（与 [Web 共享目录记忆 D3](./web-shared-vault.md#3-已确认的决定) 一致）。当该环境变量生效时，`PUT /api/v1/graph-agent/settings/data-directory` 返回 `409 Conflict`（错误码 `DATA_DIRECTORY_ENV_OVERRIDDEN`），避免界面修改与环境变量覆盖产生歧义。
   - **优先级 2（Profile 持久选择）**：读取 `<graphAgentDataRoot>/data-directory.json`。同一文件保存 `{ version: 1, directory: string | null, revision: number, operation: DirectoryOperation | null }`，拒绝未知字段。仅 `directory` 表示已提交选择，`null` 表示默认目录。各步用同目录临时文件、`fsyncSync` 和原子重命名保存完整记录。
   - **优先级 3（默认目录）**：当 `data-directory.json` 缺失或 `directory === null` 时，使用 `<graphAgentDataRoot>/data`。
2. **启动期目录不可用（Fail-Open 启动、Fail-Closed 聊天存储）**：
   - 若启动时 `data-directory.json` 损坏、配置目录所在磁盘未挂载、路径指向失效符号链接、权限不足或 `.graph-agent-data.lock` 被其他进程占用，**应用照常完成启动**（凭据、模型配置、外观与数据目录设置页仍正常可用），**严禁静默回退写入默认目录**（防止数据误落错误目录）。
   - 此时 `IDataDirectoryService.getStatus()` 返回 `{ status: "unavailable", configuredPath, errorCode, errorMessage }`；所有目录业务接口返回 HTTP `503 Service Unavailable`（错误码 **`DATA_DIRECTORY_UNAVAILABLE`**），引导用户修复挂载或直接切换到有效目录。

#### 2.6.2 分步切换、提交点与失败恢复

```mermaid
stateDiagram-v2
    [*] --> preparing: 记录操作和原选择
    preparing --> verified: 目标加锁、初始化、业务读回
    verified --> committing: 暂停接纳并排空旧操作
    committing --> committed: 提交选择与修订
    committed --> completed: 接入目标并释放旧资源
    preparing --> failed: 校验失败
    verified --> failed: 运行冲突或取消
    committing --> failed: 确认未提交
```

1. **接纳与幂等。** 选择器只返回候选路径。PUT 携带 `operationId`、`expectedRevision` 和目标路径。Profile 串行处理切换，优先查操作回执。同 ID 同参数返回当前进度或继续未完成步骤，同 ID 不同参数、其他未完成操作或旧修订返回 409。保留最近一次操作，较早回执被替换后由修订校验拒绝过期重放。环境覆盖和已有运行分别返回 `409 DATA_DIRECTORY_ENV_OVERRIDDEN`、`409 ACTIVE_RUNS_BLOCK_DATA_DIR_SWITCH`。同一健康目录直接返回，当前目录不可用时允许重新打开。
2. **准备与读回。** 保存 `preparing` 后按下述规则校验目标、独占加锁、打开目标库。迁移和中断恢复各用本库短事务，验证会话查询和对象目录可读写后记录 `verified`。旧目录保持原有服务状态。准备失败释放目标资源，记录 `failed`，保留原选择及已经完成的目标初始化。禁止通过删除目标文件回滚。
3. **提交前隔离。** 在与发送接纳共用的互斥区暂停新目录业务操作，复核源修订、目标身份、锁和活跃运行（包括已接纳尚未启动的任务）。若出现运行则拒绝切换并恢复接纳。记录 `committing`，关闭旧订阅，等待在途读写、提交队列和后台维护退出，超时则中止本次切换。每项操作从接纳到结束固定使用同一组 Store、对象库和布局。暂停期间业务请求返回 `409 DATA_DIRECTORY_SWITCHING`，设置和状态查询保持可用。
4. **唯一选择提交点。** 在门控内再次确认基线，将目标 `directory`、递增的 `revision` 和 `committed` 回执一次写入同一 Profile 文件。此处只提交持久选择，文件初始化、SQLite 事务、运行时接入和资源释放分别执行。写入结果不确定时先重读文件，无法确认则暂停业务并报告不可用。
5. **接入与收尾。** 按已提交选择接入目标，重新生成上下文 ID，失效旧缓存并恢复接纳。随后关闭旧连接、释放旧锁，记录 `completed`。接入失败保持新选择并报告不可用，收尾失败保留 `committed` 和诊断，只重试未完成步骤。重启时旧进程句柄已释放，无需重新打开旧库。切换后的对象对账按 §6.2 独立执行。
6. **恢复。** 启动或重试时以持久选择为准。提交前中断继续使用原选择，重试必须重新获取目标锁并验证，不能凭 `verified` 复用进程句柄。新 PUT 可通过 `supersedesOperationId` 明确替代已中断且无人执行的操作，须核对旧 ID 和当前修订，先结束旧操作再接纳新操作。提交后中断按新选择恢复，禁止重复递增修订或自动切回。若新目录长期不可用，可显式结束待恢复操作并保留已提交选择，再以新操作切换。指针损坏时仅允许用户通过设置明确修复，禁止猜测目标或自动覆盖。
7. **跨窗口隔离。** 所有目录业务写命令（含批量清理）携带 `expectedDataDirectoryContextId`，在接纳时校验，旧值返回 `409 DATA_DIRECTORY_CONTEXT_CHANGED`。旧请求禁止自动改用新基线。读取结果和订阅按上下文隔离，重连先查询状态。SSE 仅用于通知。

#### 2.6.3 路径与宿主约束

1. **严格路径校验**（沿用 `broker-binding.ts` 与 Hermes `config_home.py` 规则）：
   - `path` 为 `null` 时解析为默认目录 `<graphAgentDataRoot>/data`；非空字符串必须为绝对路径、长度 ≤ 4096 且不含 C0 控制字符（Windows 需为合法盘符绝对路径或 UNC 路径），否则返回 `400 Bad Request`（**`INVALID_DATA_DIRECTORY_PATH`**）。
   - 目标路径若已存在且为文件或符号链接/重解析点（`lstat().isSymbolicLink()`），拒绝并返回 `INVALID_DATA_DIRECTORY_PATH`；若任一父级符号链接失效或目标挂载点不可用，fail-closed 拒绝，绝不在空挂载点上强行创建目录。
   - **防重叠保护**：拒绝文件系统根目录（如 `C:\`、`/`）、`<graphAgentDataRoot>` 本身或其任意祖先目录、`<graphAgentDataRoot>/credential-sharing`、以及当前配置或已连接的共享凭据库目录（`vaultDirectory`）及其子/父重叠路径，返回 `409 Conflict`（**`DATA_DIRECTORY_OVERLAPS_FORBIDDEN_PATH`**）。**唯一显式放行的 Profile 内路径为默认目录 `<graphAgentDataRoot>/data`**。
   - **可写性探针**：目标目录不存在时在验证父链有效后递归创建，随后写入并删除探针文件验证读写权限；失败返回 `400 Bad Request`（**`DATA_DIRECTORY_NOT_WRITABLE`**）。
2. **独占目录锁（`.graph-agent-data.lock`）**：复用 `acquireProfileLock` 同等进程锁语义，防止两个不同 Profile 进程并发打开同一 `<userDataDir>/state.sqlite3`。若目标目录已被占用，返回 `409 Conflict`（**`DATA_DIRECTORY_LOCKED`**）。
3. **宿主目录选择器与跨端体验**：`POST /api/v1/graph-agent/settings/data-directory/select` 调用宿主注入的通用 Core `DirectoryPicker`，由服务端传入固定文案 `{ title: "选择聊天与工作区数据目录", confirmLabel: "选择此文件夹", startingDirectory }`（不接受浏览器传入标题）。Electron 使用 `dialog.showOpenDialog`，Windows 独立 Web 使用原生 Shell `IFileOpenDialog`（`directory-picker.exe`），其他无界面 Node 宿主返回 `501 desktop-unavailable` 并由前端退化为手动输入绝对路径。
4. **全局通知**。阶段变化通过 `graph-agent.chat` 的 `data-directory` 通知触发状态重读。实际上下文改变后关闭旧流、清空旧视图并重载。准备阶段仅更新进度。

---

## 3. 统一前端聊天消息、会话列表状态与展示投影契约

### 3.1 TypeScript 契约定义

以下公开契约定义在 `@astra-conductor/contract/graph-agent`，前后端共用：

```ts
export type MessageStatus =
  | "pending"
  | "streaming"
  | "completed"
  | "failed"
  | "cancelled"
  | "incomplete";

export type SegmentState =
  | "pending"
  | "running"
  | "streaming"
  | "completed"
  | "failed"
  | "cancelled"
  | "incomplete";

export type ConversationActivityStatus = "running" | "failed" | "completed_unread" | "idle";

export type ConversationLastRunStatus =
  | "idle"
  | "running"
  | "completed"
  | "failed"
  | "cancelled"
  | "incomplete";

export type RawRetentionState = "active" | "reclaimable" | "purged";

export type RawPurgeReason = "manual" | "quota-pressure" | "retention-expired";

export interface ConversationErrorSummary {
  code: string;
  message: string;
  occurredAt: string;
}

export interface ConversationListItem {
  conversationId: string;
  workspaceId: string;
  kind: "direct" | "group";
  purpose: "discussion" | "work" | "temporary" | "recap" | "dream" | "review";
  title: string;
  titleSource: "auto" | "user";
  defaultSelection?: ModelSelection;
  messageCount: number;
  lastMessageSeq: number;
  lastReadSeq: number;
  lastMessagePreview: string;
  lastMessageAt?: string;
  /** 按确定性优先级计算的会话列表状态：running > failed > completed_unread > idle */
  activityStatus: ConversationActivityStatus;
  activeRunId?: string;
  hasUnread: boolean;
  unreadCount: number;
  lastRunStatus: ConversationLastRunStatus;
  lastErrorSummary?: ConversationErrorSummary;
  archivedAt?: string;
  rawRetentionState: RawRetentionState;
  reclaimEligibleAt?: string;
  rawPurgedAt?: string;
  rawPurgeReason?: RawPurgeReason;
  /** 仅当已归档且 rawRetentionState === "reclaimable" 时为 true */
  canUnarchive: boolean;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface MarkConversationReadRequest {
  readSeq: number;
}

export interface MarkConversationReadResponse {
  conversationId: string;
  lastReadSeq: number;
  hasUnread: boolean;
  unreadCount: number;
  activityStatus: ConversationActivityStatus;
}

export interface PurgeConversationRawResult {
  purgedConversationIds: string[];
  deletedCallDetailCount: number;
  reclaimedBytes: number;
  reason: RawPurgeReason;
}

export interface DirectoryOperation {
  operationId: string;
  expectedRevision: number;
  path: string | null;
  phase: "preparing" | "verified" | "committing" | "committed" | "completed" | "failed";
  errorCode?: string;
}

export type DataDirectoryHealthStatus = "ready" | "unavailable";

export interface DataDirectoryStatus {
  /** 实际接入路径，尚未接入时为 null。configuredPath 表示持久选择。 */
  currentPath: string | null;
  operation: DirectoryOperation | null;
  /** Profile 默认数据目录（<graphAgentDataRoot>/data） */
  defaultPath: string;
  /** 用户配置的原始路径（使用默认目录时为 null） */
  configuredPath: string | null;
  isDefault: boolean;
  /** 是否由进程级环境变量 GRAPH_AGENT_WORKSPACE_DATA_DIR 覆盖 */
  isEnvOverride: boolean;
  status: DataDirectoryHealthStatus;
  /** 每次重新接入生成新上下文 ID，持久修订仅在选择提交时递增。 */
  dataDirectoryContextId: string;
  dataDirectoryRevision: number;
  /** 宿主是否已注入可用目录选择器（Electron 与 Windows Web 为 true） */
  directorySelectionAvailable: boolean;
  errorCode?: string;
  errorMessage?: string;
}

export interface SelectDataDirectoryResult {
  /** 用户取消选择时为 null */
  selectedPath: string | null;
}

export interface UpdateDataDirectoryRequest {
  operationId: string;
  expectedRevision: number;
  /** 显式结束已中断且无人执行的旧操作时指定其 ID。 */
  supersedesOperationId?: string;
  /** null 恢复默认目录。 */
  path: string | null;
}

export interface NormalizedToolUsage {
  searches?: number;
  fetches?: number;
  imageSearches?: number;
  codeExecutions?: number;
  byTool?: Array<{
    name: string;
    count: number;
    failedCount: number;
  }>;
}

export interface NormalizedUsage {
  tokensIn: number | null;
  tokensOut: number | null;
  tokensCacheRead: number | null;
  tokensCacheWrite: number | null;
  tokensReasoning: number | null;
  provenance: "provider" | "partial" | "estimated" | "unavailable";
  toolUsage?: NormalizedToolUsage;
}

export type MessageSegment =
  | {
      id: string;
      seq: number;
      kind: "text";
      text: string;
      state: "streaming" | "completed" | "incomplete";
      startedAt: number;
      endedAt?: number;
    }
  | {
      id: string;
      seq: number;
      kind: "reasoning";
      mode: "full" | "summary" | "activity-only";
      text: string;
      state: "running" | "completed" | "failed" | "cancelled";
      startedAt: number;
      endedAt?: number;
      durationMs?: number;
    }
  | {
      id: string;
      seq: number;
      kind: "tool";
      origin: "server" | "local";
      callId: string;
      name: string;
      state: "pending" | "running" | "completed" | "failed" | "cancelled" | "incomplete";
      summaryText: string;
      sources: Array<{ url: string; title: string }>;
      /** 轻量短预览，完整工具入参与返回体强制外置于 tool-call-detail 对象 */
      inputPreview?: string;
      outputPreview?: string;
      startedAt: number;
      endedAt?: number;
      durationMs?: number;
    }
  | {
      id: string;
      seq: number;
      kind: "file";
      name: string;
      mediaType: string;
      sizeBytes: number;
      /** 媒体批次提供的消息附件标识，与内部档案地址隔离。 */
      objectId: string;
      previewUrl?: string;
    }
  | {
      id: string;
      seq: number;
      kind: "notice";
      level: "info" | "warning" | "error";
      code: string;
      text: string;
    }
  | {
      id: string;
      seq: number;
      kind: "step-boundary";
      phase: "start" | "finish";
      callId: string;
      stepIndex: number;
  attemptIndex: number;
      finishReason?: string;
      workSpanDurationMs?: number;
      usage?: NormalizedUsage;
    };

export interface MessageDisplayMeta {
  providerId: string;
  providerDisplayName: string;
  offeringId: string;
  accountId: string;
  accountDisplayName: string;
  modelId: string;
  modelDisplayName: string;
  protocol: NativeChatProtocol;
  endpointLabel: string;
  thinkingSummary: string | null;
  responseStartedAt: number;
  responseDurationMs?: number;
  /** 正文段 ID -> 其前序折叠工作区间的服务端权威耗时（ms） */
  workSpanDurationsMs?: Record<string, number>;
}

export interface UnifiedChatMessage {
  messageId: string;
  conversationId: string;
  workspaceId: string;
  threadId?: string;
  messageSeq: number;
  turnId?: string;
  role: "user" | "assistant" | "system" | "tool";
  sender: { kind: "user"; userId: string } | { kind: "agent"; instanceId: string };
  clientMessageId?: string;
  replyToMessageId?: string;
  mentions: { mentionInstanceIds: string[]; mentionAll: boolean };
  status: MessageStatus;
  parts: MessageSegment[];
  displayMeta?: MessageDisplayMeta;
  usageSummary?: NormalizedUsage;
  error?: { code: string; message: string; retryable: boolean };
  revision: number;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}
```

#### 会话列表状态确定性优先级与已读游标规则

`GET /api/v1/graph-agent/conversations` 对每条会话按以下**固定优先级**计算 `activityStatus`：

1. `IRunStreamHub` 中存在该会话的活跃运行，或 `conversations.last_run_status === "running"` → **`"running"`**（同时返回 `activeRunId`）。
2. 否则，若 `conversations.last_run_status === "failed"` → **`"failed"`**（同时返回 `lastErrorSummary`）。
3. 否则，若 `conversations.last_message_seq > conversations.last_read_seq` → **`"completed_unread"`**。
4. 否则 → **`"idle"`**。

配套状态与已读规则：

- `hasUnread = last_message_seq > last_read_seq`；`unreadCount = Math.max(0, last_message_seq - last_read_seq)`（同会话 `message_seq` 严格连续单调递增，O(1) 计算）。
- **用户发消息自动推进已读**：`POST /conversations/:conversationId/messages` 在写入用户消息（序号 `userMessageSeq`）的同一事务内自动执行 `last_read_seq = MAX(last_read_seq, userMessageSeq)`、置 `last_run_status = 'running'` 并清空 `last_error_json = NULL`，保证用户自己的消息不会触发未读角标，且新发起运行立即清除历史失败态。
- **显式单调已读回执**：前端打开会话或浏览至最新消息时调用 `POST /api/v1/graph-agent/conversations/:conversationId/read`（载荷 `{ readSeq }`），服务端在事务内执行 `last_read_seq = MAX(last_read_seq, MIN(:readSeq, last_message_seq))`，防止并发旧请求回退已读游标。
- **全局列表事件同步**：每当运行态切换、消息终态落盘、已读游标推进、归档/解档/清理状态变化或用户数据目录分步切换时，服务端通过 `GET /api/v1/events` 的 `graph-agent.chat` 通道推送轻量失效通知（`reasons: "conversations" | "messages" | "run-state" | "read-state" | "data-directory"`）。

**服务端权威计时不变式**：`startedAt`、`endedAt`、`durationMs`、`workSpanDurationsMs` 与 `responseDurationMs` 均由服务端中间层按[对话消息展示与工具步骤交互 §3](../../projects/chat-message-presentation/design.md#3-计时模型区间刻度图与自适应时间单位) 的时钟口径计算并写入 `parts_json` 与 `display_meta_json`：

- 排除 `prepareChat` 与 Turn 间本地组装的客户端空档；包含服务端等待、思考、工具执行与可重试退避等待。
- 始终保持 `单步思考时长 ≤ 所属工作区间时长 ≤ 响应总时长`。
- 终态快照重放（如 OpenAI Responses `response.completed`）允许补全缺失文本后缀，禁止覆盖已首次冻结的 `endedAt` 与 `durationMs`。
- 断连重连或页面刷新后，前端直接读取服务端持久化时间戳；仅对 `state === "running"` 的活跃思考段使用本地 1 秒视觉节拍器推进实时显示。

### 3.2 与 OmniChat 0.5.1 的纯投影映射规则

前端不再维护状态机或拼装增量，仅执行纯函数 `projectToOmniChatMessages(messages: readonly UnifiedChatMessage[], options: { rawRetentionState: RawRetentionState }): ChatMessage[]`：

| `UnifiedChatMessage` / `MessageSegment` | OmniChat 0.5.1 投影目标 | 样式与交互规则 |
| --- | --- | --- |
| `role === "user"` 中的 `text` 段 | `{ role: "user", content: [{ type: "text", data: { text } }] }` | 标准用户气泡 |
| `role === "assistant"` 中紧邻 `text` 段之前的连续 `reasoning` / `tool` 段 | 合并为 1 条独立 `{ presentation: { chrome: "plain", density: "compact" }, content: [{ type: "ai-activity-group", data: { groupId, durationMs, items } }] }` | 默认折叠，标题展示 `已工作 <自适应时长>`；`durationMs` 取 `displayMeta.workSpanDurationsMs[textSegment.id]`（兜底取组内思考耗时最大值与 `1000ms` 的较大值） |
| `role === "assistant"` 中的 `text` 段 | 独立助手气泡 `{ role: "assistant", content: [{ type: "stream", data: { markdown: text, isFinished: state !== "streaming" } }] }` | 正文 Markdown 渲染与安全外链拦截（`linkPolicy: "safe-external-blank"`） |
| `role === "assistant"` 尾部尚未遇到后续 `text` 段的活跃 `reasoning` / `tool` 段 | 逐条映射为独立 `{ presentation: { chrome: "plain", density: "compact" }, content: [{ type: "ai-activity", data }] }` | 推进时默认仅展开最新一步，尊重前端本地 `userExpanded[segment.id]` 手动切换；仅展开消息中的公开工具摘要，若会话 `rawRetentionState === "purged"` 则显示「已归档清理」只读提示 |
| `notice` 段 | 展示于对应消息状态栏或系统提示行 | 承载限长、内容过滤、本地工具等待或中断提示 |
| `step-boundary` 段 | 不直接生成气泡 | 仅用于向调试视图或分组计时提供边界元数据 |
| `file` 段 | 映射为附件卡片 | 展示文件名、大小与受控预览入口；若会话 `rawRetentionState === "purged"` 则禁用预览并标注「已归档清理」 |

### 3.3 同绑定原生续写与跨协议降级回放规则

本批次保留以下基础回放规则。模型或其他上下文切换后的续写链选择、恢复与兼容性另行设计。

当同一会话发起追问或在未来 Agent Loop 中发起下一步续写时，服务端按精确绑定指纹决定历史重构来源：

```ts
interface BindingFingerprint {
  providerId: string;
  offeringId: string;
  accountId: string;
  protocol: NativeChatProtocol;
  upstreamModelId: string;
  bindingRevision: string;
}
```

1. **同绑定原生续写（命中条件）**：会话处于 `raw_retention_state = 'active'`，目标调用计算的确定性指纹串 `continuation_binding_fingerprint` 与前一轮最近完成的 `model_call_details` 记录完全一致，且 `continuation_object_id` 非空（无未关闭的绑定冲突或凭据重绑）：
   - 服务端从 `<userDataDir>/objects/<conversationId>/<continuation_object_id>` 读取 `continuation-state` 外置对象，还原协议原生输出项、调用 ID、顺序与必要续写载荷（如 Anthropic `thinking` + `signature` / `server_tool_use` + `*_tool_result` / `pause_turn` 暂停块、OpenAI Responses 原生输出项与 `encrypted_content`、Gemini `thoughtSignature`）。
   - 该机制直接满足 [04 工具调用 · Chat 中的服务端工具](./04_tool-execution.md#chat-中的服务端工具) 的续写要求。
2. **跨协议/跨供应商降级回放（未命中条件）**：用户切换了供应商、账号、协议端点、上游模型，或历史轮次缺少有效外置 `continuation-state` 对象：
   - 服务端只从表 2 `chat_messages.parts_json` 提取便携公开内容（`user` 与 `assistant` 的 `text` 段，以及未来已结算本地工具的文本化配对结果）。
   - 强制剥离 `step-boundary`、`notice`、所有原生签名、加密块与服务端工具内部载荷，再按目标协议入站编码器生成合法请求。
   - 相邻同角色文本自动合并（以 `\n\n` 连接），避免违反 Anthropic/Gemini 严格交替角色约束。

---

## 4. 双向协议翻译接口、透明代理解耦与流式分叉管线

### 4.1 分层架构、数据流与端点契约

消息与翻译层作为独立中间层坐落于保留的原生透明代理层之上：前端与外部 IM 适配器只与消息层交互；消息层将统一消息编码为目标协议原生请求体后，在进程内调用对应原生透明代理端点/管线并传入服务端自持的 `runAbortController.signal`，从而彻底隔离前端连接断开，同时零重复复用原生透明代理的路由、策略校验、凭据注入、401 刷新重试与 `SecretGuard`。

```mermaid
flowchart TD
    UI["前端内置 IM / 外部 IM 适配器<br/>（不再直连 /proxy/... 端点）"] -->|"统一入站消息<br/>POST /conversations/:id/messages"| IM["消息与双向翻译层<br/>幂等写入用户消息 + 自动推进已读<br/>历史与同绑定续写装配"]
    IM -->|"按选定协议路由"| ENC["入站协议翻译器<br/>统一 IR -> 4 协议原生草稿 + request_meta"]
    ENC -->|"进程内调用 + 服务端独立 AbortSignal"| PROXY["保留的原生协议透明代理层<br/>4 条 /proxy/... 端点（原生入站 -> 原生出站）<br/>Core 4 步编译 + 鉴权/401 刷新 + SecretGuard"]
    PROXY -->|"最终编译后、认证注入前的无凭据请求体"| REQ_OBJ["写入 native-request 外置对象<br/>+ model_call_details 基线行"]
    REQ_OBJ --> OBJ[("外置对象库<br/>userDataDir/objects/<br/>conversationId/objectId")]
    REQ_OBJ --> DB[("userDataDir/state.sqlite3<br/>conversations / chat_messages / model_call_details")]
    PROXY -->|"SecretGuard 净化后的原生响应流"| PUMP["单泵推送扇出<br/>绑定服务端 runAbortController"]
    PUMP -->|"分支 1: 协议解码 -> 统一增量"| BUF["ActiveRunStreamBuffer<br/>帧合并 16-50ms + 环缓冲"]
    BUF -->|"0..N 订阅者可随时断连/追赶"| UI
    PUMP -->|"分支 2: 安全字节存档及独立归约"| RED["完整 native-response / native-sse-log<br/>独立 SummaryReducer<br/>tool-call-detail / continuation-state"]
    PUMP -->|"分支 3: 段完成 / 终态信号"| PAR["并行准备<br/>1. 轻量前端消息与会话状态更新<br/>2. 按类型原子写外置对象<br/>3. 用量归一化与耗时解析"]
    RED --> PAR
    PAR -->|"按类型先写盘再提交"| OBJ
    PAR -->|"按 conversation_id+message_id 串行提交"| DB
```

#### 第一类：保留的 4 条原生协议透明代理端点（原生契约不变，前端不再直连）

以下 4 条端点**保留既有原生透明代理语义，不退役、不修改其协议原生入出站契约**。前端停止直接调用这 4 条端点；消息与双向翻译层通过进程内调度（携带服务端独立的 `runAbortController.signal`）调用对应协议的透明代理管线，复用 Core 的路由解析、`ProviderOfferingModelPolicy` 策略链、凭据注入与 401 单次刷新、`SecretGuard` 防回显净化及协议原生错误外壳：

| 协议端点 | 本地 POST 路径（前缀 `/api/v1/graph-agent`） | 保留的透明代理职责与内部调用方式 |
| --- | --- | --- |
| `openai-chat` | `/proxy/openai/v1/chat/completions` | 原生 OpenAI Chat JSON 入站 → Core 鉴权/路由/401/`SecretGuard` → 原生 OpenAI Chat SSE/JSON 出站；由消息层 `openai-chat` 翻译器进程内调用 |
| `openai-responses` | `/proxy/openai/v1/responses` | 原生 OpenAI Responses JSON 入站 → Core 鉴权/路由/401/`SecretGuard` → 原生 Responses SSE/JSON 出站；由消息层 `openai-responses` 翻译器进程内调用 |
| `anthropic-messages` | `/proxy/anthropic/v1/messages` | 原生 Anthropic Messages JSON 入站 → Core 鉴权/路由/401/`SecretGuard` → 原生 Messages SSE/JSON 出站；由消息层 `anthropic-messages` 翻译器进程内调用 |
| `gemini-generate-content` | `/proxy/gemini/v1beta/models/:modelAction` | 原生 Gemini GenerateContent JSON 入站 → Core 鉴权/路由/401/`SecretGuard` → 原生 GenerateContent SSE/JSON 出站；由消息层 `gemini-generate-content` 翻译器进程内调用 |

消息与双向翻译层共享同一 `BidirectionalTranslationPipeline` 编排器，仅注册各自协议的 `ProtocolTranslator`（入站编码器、出站流解码器、原生 `SummaryReducer`、用量提取器），不引入 N×N 协议互转矩阵。

#### 第二类：会话、消息收发、已读游标、归档清理与流式追赶接口（前端与 IM 适配器唯一业务入口）

挂载在通用业务中间件之后，Web 与 Electron 经 `IGraphAgentService` 共用：

| 方法与路径（前缀 `/api/v1/graph-agent`） | 输入 → 输出 | 职责 |
| --- | --- | --- |
| `GET /conversations` | `?workspaceId=&archived=false\|true\|all&status=running\|completed_unread\|failed\|idle&cursor=&limit=` → `ConversationListPage`（项为 `ConversationListItem`） | 分页读取会话列表（按 `updated_at DESC`），返回每条会话的 `activityStatus`、`activeRunId`、`hasUnread`、`unreadCount`、`lastReadSeq`、`lastRunStatus`、`lastErrorSummary`、`rawRetentionState` 与 `canUnarchive` |
| `POST /conversations` | `CreateConversationRequest` → `ConversationListItem` | 新建会话，可附初始标题与默认选型 |
| `PATCH /conversations/:conversationId` | `UpdateConversationRequest`（含 `expectedRevision`） → `ConversationListItem` | 重命名或更新默认选型（若携带归档切换字段，遵循与 `archive`/`unarchive` 相同的状态机与 `409 Conflict` 守卫） |
| `POST /conversations/:conversationId/archive` | `{ expectedRevision?: number }` → `ConversationListItem` | 将空闲活跃会话归档：`archived_at = now`、`raw_retention_state = 'reclaimable'`、设置 `reclaim_eligible_at`；保留 `chat_messages`；若运行中返回 `409 Conflict`（`CONVERSATION_RUN_ACTIVE`） |
| `POST /conversations/:conversationId/unarchive` | `{ expectedRevision?: number }` → `ConversationListItem` | 将处于 `'reclaimable'` 的归档会话恢复为 `'active'`；若 `raw_retention_state === 'purged'`，严格拒绝并返回 HTTP **`409 Conflict`**（`CONVERSATION_RAW_DATA_PURGED`） |
| `POST /conversations/:conversationId/purge-raw` | `{ expectedRevision?: number }` → `PurgeConversationRawResult` | 手动清理单条已归档（`'reclaimable'`）会话的 `model_call_details` 与 `<userDataDir>/objects/<conversationId>/`，置 `raw_retention_state = 'purged'`、`raw_purge_reason = 'manual'`，`chat_messages` 保持完好 |
| `POST /conversations/purge-archived-raw` | `{ workspaceId: string; conversationIds?: string[] }` → `PurgeConversationRawResult` | 批量清理工作区内处于 `'reclaimable'` 状态的归档会话原始数据，跳过 `'active'` 与运行中会话 |
| `POST /conversations/:conversationId/read` | `MarkConversationReadRequest`（`{ readSeq: number }`） → `MarkConversationReadResponse` | 显式单调推进 `last_read_seq = MAX(last_read_seq, MIN(readSeq, last_message_seq))`，并广播 `read-state` 事件 |
| `DELETE /conversations/:conversationId` | `DeleteConversationRequest` → `void` | 中止该会话活跃运行，级联删除会话、消息与调用详情，并删除 `<userDataDir>/objects/<conversationId>/` |
| `GET /conversations/:conversationId/messages` | `?beforeSeq=&limit=` → `ConversationMessagesPage` | 分页读取持久化 `UnifiedChatMessage[]`、当前活跃运行摘要（`activeRun`）及会话 `rawRetentionState` |
| `POST /conversations/:conversationId/messages` | `SendChatMessageRequest`（含 `clientMessageId`、`parts`、`selection`、`expectedSettingsRevision`、`expectedBindingRevision`、`thinking?`） → `SendChatMessageResult` | 幂等写入用户消息（自动推进 `last_read_seq`）、初始助手占位消息并置会话 `last_run_status = 'running'`、清空 `last_error_json`，装配历史与同绑定续写，启动后台翻译任务并进程内调用透明代理，返回 `{ userMessage, assistantMessage, runId, streamCursor }` |
| `GET /conversations/:conversationId/stream` | `?afterSeq=<n>&runId=<id>` → `text/event-stream` | 订阅会话实时统一消息流；携带 `afterSeq` 时由服务端裁决增量追赶（`resume`）或原子快照（`snapshot`） |
| `POST /conversations/:conversationId/runs/:runId/stop` | `CommandContext` → `{ stopped: boolean }` | 显式触发服务端运行态 `AbortController`，中止进程内透明代理拉流并将当前消息与会话状态收敛为 `cancelled` |
| `GET /settings/data-directory` | 无 → `DataDirectoryStatus` | 查询当前活跃用户数据目录、默认路径、环境变量覆盖态、健康状态（`ready`/`unavailable`）与目录选择器可用性 |
| `POST /settings/data-directory/select` | 无 → `SelectDataDirectoryResult` | 调用宿主注入的通用 `DirectoryPicker` 打开原生目录框（Electron 与 Windows Web 可用，服务端固定标题与按钮文案；无界面 Node 返回 `501 desktop-unavailable`） |
| `PUT /settings/data-directory` | `UpdateDataDirectoryRequest`（`{ operationId: string; expectedRevision: number; supersedesOperationId?: string; path: string \| null }`） → `DataDirectoryStatus` | 执行活跃运行守卫、路径/符号链接/防重叠/可写校验及 分步幂等切换（不删除、不迁移原目录数据）；传 `null` 恢复默认目录 `<graphAgentDataRoot>/data`；成功后广播 `data-directory` SSE 事件 |

全局事件流 `GET /api/v1/events` 新增视图范围 `graph-agent.chat`，原因枚举为 **`"conversations" | "messages" | "run-state" | "read-state" | "data-directory"`**，在会话增删改/归档/清理、消息落盘、运行状态切换、已读游标推进或用户数据目录分步切换时触发轻量列表刷新（其中 `"data-directory"` 触发状态重读，仅上下文变化时清空旧视图并重载）；活跃消息正文与步骤增量继续走会话专属流 `GET /conversations/:conversationId/stream`，避免高频增量阻塞全局管理事件流。

### 4.2 入站翻译与透明代理进程内调用（统一消息 → 四协议原生请求）

消息与双向翻译层完成会话校验（拒绝向已归档会话发消息）并读取历史/同绑定 `continuation-state` 后，由目标协议的 `ProtocolTranslator.encodeRequest` 生成原生协议草稿与轻量 `request_meta_json`，再通过进程内调用接口（`INativeProxyInvoker`）提交至保留的对应 `/proxy/...` 透明代理管线（携带服务端 `runAbortController.signal`）。透明代理层执行 Core 固定 4 步编译管线（`prepareModelChat` + `ProviderOfferingModelPolicy` + `validateNativeBody`）产出无凭据 `NativeDispatch`：

| 映射维度 | `openai-chat` | `openai-responses` | `anthropic-messages` | `gemini-generate-content` |
| --- | --- | --- | --- | --- |
| 系统提示词槽位 | `messages` 首条 `{ role: "system", content }` | 顶层 `instructions` | 顶层 `system` | 顶层 `systemInstruction: { parts: [{ text }] }` |
| 便携多轮历史编码 | `messages: [{ role: "user" \| "assistant", content }]` | `input: [{ role, content: [{ type: "input_text" \| "output_text", text }] }]` | `messages: [{ role: "user" \| "assistant", content }]` | `contents: [{ role: "user" \| "model", parts: [{ text }] }]` |
| 同绑定原生续写 | 从 `continuation-state` 还原原生 `assistant` 工具调用与对应 `tool` 消息（保留 `tool_call_id`） | 还原原生 `output` 项（含 `reasoning` 加密块与 `web_search_call`）并仅补回本地 `function_call_output` | 还原原生 `content[]`（含 `thinking`+`signature`、`server_tool_use`+`*_tool_result` 或 `pause_turn` 块） | 还原原生 `parts[]`（含 `thoughtSignature` 与 `functionCall`/`functionResponse`） |
| 流式与用量开启 | `stream: true`；当供应商策略支持时注入 `stream_options: { include_usage: true }` | `stream: true`、`store: false` | `stream: true` | URL 路径为 `models/<upstream>:streamGenerateContent?alt=sse`；请求体不含 `model` 与 `stream` |
| 输出上限与思考参数 | 按路由规则写 `max_completion_tokens` 或 `max_tokens`；思考写 `reasoning_effort` | `max_output_tokens`；思考写 `reasoning.effort` / `reasoning.summary` | 必填 `max_tokens`；思考写 `thinking` 与 `output_config.effort` | `generationConfig.maxOutputTokens`；思考写 `generationConfig.thinkingConfig.thinkingLevel`（大写枚举） |

**请求归档边界。** 参照[现有 Chat 调用链](../../../apps/graph-agent/src/server/chat/service.ts)，可直接确定的路由先编译并在发送前核验。依赖凭据信封的路由先在 `withModelCredential` 回调内解析真实路由，再完成原生编译。两条路径都在最终绑定核验和编译完成后、向出站请求注入认证信息前触发 `onPreparedDispatch`。代理只传递完整无凭据请求体副本和白名单元信息，不传凭据信封、出站 Headers、认证查询参数或完整调度对象。消息层写入 `native-request` 并建立调用基线，重验取消与绑定状态后才允许发送。

**认证重试。** 每个 `call_id` 仅触发一次请求归档。代理内部 401 单次刷新后重新核验绑定并重发相同请求体，传输与刷新次数在成功、失败、取消路径均回写。中间 401 只计传输状态，响应档案对应代理最终交付的完整响应。宿主决定重新执行时新建 `call_id`，递增 `attempt_index`。

### 4.3 出站分叉管线、单泵扇出与三独立 Watchdog

**单泵推送扇出取代 `ReadableStream.tee()`。** Web 标准 `ReadableStream.tee()` 在任一消费分支背压或暂停时会在内存中无界累积另一分支的数据块，且取消行为与连接生命周期耦合。双向翻译层在接收保留透明代理层返回的原生流后，采用「单服务端泵（Single Pump）」架构：

1. **驱动与取消源**：泵运行在 `GraphChatService` 管理的后台任务中，向进程内透明代理调用传入任务专属的 `runAbortController.signal`（完全独立于任何前端 HTTP `request.signal`）。只有显式调用 `POST .../stop`、账号/绑定实时失效（`models.watchCall`）、Watchdog 超时或服务关闭（`services.stop()`）才会中止该控制器。
2. **安全前置（由透明代理层保障）**：上游响应体先在透明代理层流经 Core 的 [SecretGuard](../../../packages/core/src/native-proxy/body.ts) 滑窗扫描（同时拦截明文密钥与 JSON 转义形式）。命中密钥立即阻断原生流，不向单泵吐出明文，既不发往前端也不写入外置对象或 SQLite。
3. **三路同步扇出**：透明代理层吐出的安全原生字节块进入协议专属 SSE/JSON 帧解析器，安全字节先分流存档，再按帧驱动以下消费者：
   - **分支 1（前端统一转换器）**：产出 `UnifiedDeltaEvent` 写入 `ActiveRunStreamBuffer` 并向 0..N 个在线订阅者推送；慢速订阅者超出缓冲水位时仅断开该订阅者（触发其后续重连追赶），绝不阻塞上游泵。
   - **分支 2（原生归档与归约）**。在帧解析前按 §2.5.1 分流完整安全字节，解析后独立归约用量、工具活动与本轮续写材料。不得将已解析的事件重新序列化作为原始响应。
   - **分支 3（段边界触发器）**：检测语义段闭合或终态事件，异步触发 §4.4 并行三分支持久化。

**三独立 Watchdog 计时器**：

| Watchdog | 默认阈值 | 重置/解除条件 | 防护场景 |
| --- | --- | --- | --- |
| 原始字节停滞计时器 | `180 秒` | 收到任意上游字节即续期 | 防止慢速深度思考模型或高负载上游在正常吐流时被误杀 |
| 首内容停滞计时器（一次性） | `120 秒` | 收到首个有效正文、思考或工具业务增量即永久解除 | 拦截上游只发空心跳或无限 `response.in_progress` 却无任何业务输出的假活流 |
| 单次调用总时长上限 | `30 分钟` | 不可重置，调用结束时清除 | 兜底防止异常无限循环流长期占用连接与内存 |

**四协议解码与畸形流容错规则**：

- **OpenAI Chat Completions**：支持 `choices[0].delta.content` / `refusal` / `reasoning_content` / `tool_calls` 与非流式 `message`；为应对兼容中转站省略续传 `tool_calls[].index` 或复用同一 `index`/`id` 拼接多个 `{...}{...}` 参数的缺陷，解码器维护 `id ↔ index` 双向别名映射，并在参数闭合时校验合法 JSON 边界。
- **OpenAI Responses**：按 `item_id` 与 `output_index` 联合定位输出项；处理 `output_text`、`refusal`、`reasoning_summary_text`、`reasoning_text`、服务端工具事件（`web_search_call` / `code_interpreter_call` / `web_extractor_call` / `mcp_call` 等）及 `function_call`；终态 `response.completed` / `incomplete` / `failed` 仅补充缺失文本后缀，不覆写已冻结的段计时。
- **Anthropic Messages**：按 `content_block` 索引配对 `start → delta → stop`，支持单流多消息、服务端工具块（`server_tool_use` + `*_tool_result`）、`citations_delta`、`thinking_delta` + `signature_delta`（签名保留在受限原生档案和执行材料中）与 `pause_turn`。
- **Gemini GenerateContent**：每个 `alt=sse` 数据帧为增量 `GenerateContentResponse`，读取 `candidates[0].content.parts[]`（`part.thought === true` 归入 `reasoning`，其余文本归入 `text`，`thoughtSignature` 保留在受限原生档案和执行材料中）、`groundingMetadata.groundingChunks` 与 `usageMetadata`；非空 `finishReason` 或 `promptFeedback.blockReason` 判定结束，提前 EOF 标记为 `incomplete`。

### 4.4 段边界判定与段完成后并行三分支

**触发段完成（Segment Completion）的 5 类明确边界**：

1. **思考段闭合**：收到协议级思考结束信号（如 Anthropic `content_block_stop`、Responses `reasoning_*.done`），或同流切换至新 `text` / `tool` 段时自动封口全部 `running` 思考段。
2. **正文段闭合**：收到协议级正文结束信号（`output_text.done` / `content_block_stop`），或正文后切换至新 `tool` / `reasoning` 段。
3. **工具段终态**：服务端工具或本地工具声明达到 `completed` / `failed` / `cancelled` / `incomplete`。
4. **步骤边界**：多响应流中一条上游响应结束（`step-finish`）。
5. **模型调用结束**：无论正常返回、失败、取消或断流，均结算当前 CallAttempt。助手消息和运行的结束由宿主另行决定。

每次触发段完成时，在主泵不阻塞的前提下并行执行三项准备工作，再汇入单写者提交队列：

1. **分支 A · 展示快照**。冻结已结束段的计时，按稳定段 ID 更新 `parts_json`、`display_meta_json` 与累计用量。保留等待工具结果的段，调用完成不冻结整条消息。
2. **分支 B · 外置对象**。段边界可提交已完成的工具详情。调用结束时统一收尾响应档案并按需写入续写对象，返回对象 ID、指纹和采集状态。
3. **分支 C · 响应参数与 Token 用量解析**：从协议原生用量字段提取标准化指标、工具计数摘要（`tool_usage_json` 仅保留名称/次数/状态汇总）、`finish_reason` 映射与耗时指标。

#### 四协议 Token 用量归一化公式表

所有协议统一满足两项核心不变式：**`tokens_cache_read ≤ tokens_in`** 且 **`tokens_reasoning ≤ tokens_out`**；未上报字段严格记为 `null`，明确上报零值记为 `0`：

| 协议 | `tokens_in`（总输入） | `tokens_cache_read` | `tokens_cache_write` | `tokens_out`（总输出） | `tokens_reasoning` | 特殊处理与中断流规则 |
| --- | --- | --- | --- | --- | --- | --- |
| `openai-chat` | `usage.prompt_tokens`（已包含缓存命中） | `prompt_tokens_details.cached_tokens ?? prompt_cache_hit_tokens ?? null` | `null` | `usage.completion_tokens` | `completion_tokens_details.reasoning_tokens ?? null` | 流式依赖末帧 `usage`；若流中断无末帧，记 `provenance = "unavailable"`（或接入估算记 `"estimated"`） |
| `openai-responses` | `usage.input_tokens`（已包含缓存命中） | `input_tokens_details.cached_tokens ?? null` | `null` | `usage.output_tokens` | `output_tokens_details.reasoning_tokens ?? null` | 从 `response.completed` / `response.incomplete` 终态对象读取；中断且未收到终态时标记 `"unavailable"` |
| `anthropic-messages` | `input_tokens + (cache_read ?? 0) + (cache_write ?? 0)`（原生 `input_tokens` 不含缓存） | `cache_read_input_tokens ?? null` | `cache_creation_input_tokens ?? null` | `output_tokens` | 上游显式上报时读取，否则 `null` | 合并 `message_start.message.usage`（输入与缓存）与 `message_delta.usage`（输出）；全量缓存命中时 `input_tokens === 0` 为合法有效值；流在 `message_delta` 前中断时保留 `message_start` 输入/缓存计数并置 `provenance = "partial"` |
| `gemini-generate-content` | `usageMetadata.promptTokenCount` | `usageMetadata.cachedContentTokenCount ?? null` | `null` | `candidatesTokenCount + (thoughtsTokenCount ?? 0)`（原生 `thoughtsTokenCount` 独立于候选输出） | `usageMetadata.thoughtsTokenCount ?? null` | 以最后一个含 `usageMetadata` 的块覆盖前值；若异常中断前已收到中间 `usageMetadata`，保留并置 `provenance = "partial"` |

**停止原因归一化表**（`stop_reason_normalized`）：

| 上游原始值（不区分大小写） | `stop_reason_normalized` | 对应前端提示 |
| --- | --- | --- |
| `stop` / `end_turn` / `completed` | `stop` | 无额外提示 |
| `length` / `max_tokens` / `max_output_tokens` | `length` | 已达到输出长度上限 |
| `refusal` / `content_filter` / `safety` / `recitation` / `prohibited_content` / `spii` / `blocklist` | `content-filter` | 模型服务过滤或拒绝了本次回答 |
| `tool_calls` / `tool_use` / `function_call` | `tool-calls` | Chat 无本地循环时提示未执行本地调用；Agent Loop 接入后触发工具派发 |
| `pause_turn` | `pause-turn` | Chat 无自动续写时提示暂停；Agent Loop 接入后触发同绑定续传 |
| 提前 EOF / 网络断连 / Watchdog 超时 | `interrupted` | 模型回复意外中断，已保留已收到的内容 |
| 用户显式停止 | `cancelled` | 已停止等待回复 |

### 4.5 `better-sqlite3` 单写者并发一致性与提交队列

`better-sqlite3` 在 Node 主线程执行同步事务写入。并行三分支采用「**异步并行准备 + 有序原子提交**」模式兼顾吞吐与严格顺序：

1. 段边界触发时先在每条消息的 `CommitQueue` 登记递增的 `commitSeq`，再并行准备 §4.4 的数据。按登记顺序等待结果并执行短事务，异步写盘完成顺序不能改变提交顺序。外置对象写入失败标记 `write-failed`，保留可落库的正文和错误。
2. **段更新。** 按 `message_id`、预期 `revision` 和 `completed_at IS NULL` 更新快照并递增修订。更新零行则终止整笔事务，禁止继续修改调用、会话和发送成功事件。按 `messageId + segmentId` 合并追加与替换，提交后发布 `segment-committed`。
3. **调用结算。** `finalizeCall` 仅结算对应 `call_id` 的用量、停止原因、对象引用和完成时间。重复结算不重复累计。调用失败可重试，工具请求、暂停或等待回执期间助手消息继续开放，运行仍为 `running`。
4. **整轮收尾。** 宿主停止接纳本轮新步骤，等待工具处理和已登记提交收敛，再调用 `finalizeRun`。在同一事务中按运行归属和修订核验消息，执行消息封存（设置终态、`completed_at`、分配一次 `archive_seq`、冻结总计时），更新会话运行态与错误摘要。提交后发布 `message-finalized` 和列表失效通知。重复收尾返回既有结果，迟到写入不能重开消息。

---

## 5. 前端瘦身与断连容错（内置 IM 客户端）

### 5.1 前端代码瘦身与模块迁移对照

将协议编码、协议解码、工具活动归一化、计时状态机与内存历史管理全部移出浏览器，前端停止直接访问 `/proxy/...` 透明代理端点，收敛为轻量级内置 IM 视图层：

| 现有文件（`apps/graph-agent/ui/src/`） | 处理策略 | 目标落点与职责划分 |
| --- | --- | --- |
| `services/native-chat-body.ts` | **整体迁入服务端并删除前端文件** | 迁入 `apps/graph-agent/src/server/chat/translation/encoders/`（4 协议入站编码与同绑定续写重构） |
| `services/native-chat-reply.ts` | **整体迁入服务端并删除前端文件** | 迁入 `apps/graph-agent/src/server/chat/translation/decoders/`（4 协议 SSE/JSON 解码、停止原因与用量提取） |
| `services/native-chat-tools.ts` | **整体迁入服务端并删除前端文件** | 迁入 `apps/graph-agent/src/server/chat/translation/tools.ts`（服务端工具活动归一、URL 净化、工具详情外置与工具用量汇总） |
| `components/test-chat/chat-content.ts` | **拆分：状态机迁服务端，前端仅留纯投影** | `appendDelta`、`finishContent`、`advanceActivityTimeline`、`finishActivityTimeline` 迁入 `apps/graph-agent/src/server/chat/stream/segment-accumulator.ts`；前端仅保留 `projectToOmniChatMessages` |
| `components/test-chat/use-chat-session.ts` | **大幅瘦身** | 删除 `completedMessages`/`conversationTurns`/`prepareChat → nativeChat → readNativeReply` 编排与 `pagehide` 取消上游；保留会话列表状态筛选、加载持久化消息、统一发送、显式停止、单调已读回执、SSE 断连追赶、监听 `"data-directory"` 广播并重载状态、本地折叠态与 1s 视觉 `nowTick` |
| `pages/TestChatPage.vue` | **演进为内置 IM 对话页** | 新增左侧会话列表栏（新建/切换/重命名/归档/解档/清理原始数据/删除）与数据目录设置入口（展示当前目录、调用系统目录选择器或手动路径输入、恢复默认、不可用态引导），展示 `running` / `completed_unread` / `failed` / `idle` 状态与未读徽标，依据 `canUnarchive` 禁用已清理会话解档并提示原因，渲染已清理附件的「已归档清理」占位 |
| `components/test-chat/use-chat-selection.ts`、`chat-thinking.ts`、`ChatComposer.vue`、`ChatModelPicker.vue`、`ChatThinkingControl.vue` | **保留在前端** | 模型/端点/思考交互选型；切换会话时按 `conversation.defaultSelection` 同步建议选型 |
| `components/test-chat/ActivityPanel.vue`、`ActivityGroupPanel.vue`、`chat-duration.ts`、`chat-tool-meta.ts`、`chat-links.ts`、`chat-markdown.ts` | **保留在前端** | 纯 UI 展示、工具图标映射、自适应时长格式化、外链安全拦截与公开工具摘要展示 |
| `components/test-chat/ChatPreviewDrawer.vue` | **调整展示范围** | 聊天入口不展示原生请求或响应。原始数据的管理调试另行设计 |
| `components/test-chat/ChatReplayBar.vue`、`chat-replay.ts` | **保留并适配** | 开发/测试回放剧本改为消费统一 `ConversationStreamEvent`，验证同一投影链路 |
| `services/model-management.ts`、`graph-agent-service.ts` | **扩展切片** | 拆分新增 `withGraphChat` 切片实现数据目录查询/选择/切换、会话 CRUD、状态筛选、已读回执、归档/解档/原始数据清理、发送、追赶流与显式停止；移除前端直连 `/proxy/...` 的 `nativeChat` 调用 |

### 5.2 统一 IM 适配器边界（内置客户端与未来外部 IM 共用）

服务端将内置 Vue 对话页视为一个标准 IM 通道适配器（`platform: "builtin-im"`），与未来外部平台适配器（Telegram、Discord、Slack、企微等）共用同一套入站与出站端口：

```ts
export interface ImInboundMessage {
  platform: "builtin-im" | string;
  conversationId: string;
  threadId?: string;
  clientMessageId: string;
  sender: { kind: "user"; userId: string };
  parts: Array<
    { kind: "text"; text: string } | { kind: "file"; objectId: string; name: string; mediaType: string }
  >;
  replyToMessageId?: string;
  mentions?: { mentionInstanceIds: string[]; mentionAll: boolean };
  selection?: ModelSelection;
  thinking?: ChatThinkingOverride;
}

export type ConversationStreamEvent =
  | {
      type: "snapshot";
      conversationId: string;
      streamSeq: number;
      messages: UnifiedChatMessage[];
      activeRun: { runId: string; messageId: string; status: MessageStatus } | null;
      rawRetentionState: RawRetentionState;
    }
  | {
      type: "message-created";
      conversationId: string;
      fromSeq: number;
      toSeq: number;
      message: UnifiedChatMessage;
    }
  | {
      type: "segment-delta";
      conversationId: string;
      messageId: string;
      runId: string;
      fromSeq: number;
      toSeq: number;
      segmentId: string;
      kind: "text" | "reasoning" | "tool";
      delta?: string;
      segmentPatch?: Partial<MessageSegment>;
    }
  | {
      type: "segment-committed";
      conversationId: string;
      messageId: string;
      runId: string;
      fromSeq: number;
      toSeq: number;
      segment: MessageSegment;
      displayMeta?: MessageDisplayMeta;
      messageRevision: number;
    }
  | {
      type: "message-finalized";
      conversationId: string;
      messageId: string;
      runId: string;
      fromSeq: number;
      toSeq: number;
      message: UnifiedChatMessage;
    }
  | {
      type: "heartbeat";
      conversationId: string;
      streamSeq: number;
    };
```

- **内置前端**：直接消费 `ConversationStreamEvent` 并投影到 OmniChat 0.5.1；阅读完成后经 `POST /conversations/:conversationId/read` 推进已读游标。
- **未来外部 IM 适配器**：通过同一 `ImInboundMessage` 入口提交消息，订阅同一 `ConversationStreamEvent` 流，在适配器自身内部完成平台专属限流、块合并（如 `BlockReplyPipeline`）、原地编辑消息或长消息分片，无需修改核心翻译器、保留的透明代理层、三表存储或流缓冲。

### 5.3 断连容错、缓冲追赶与重连协议

前端与翻译层之间的临时断连（页面刷新、切页卸载、浏览器休眠、Electron 渲染进程重载或本地 HTTP/SSE 短暂中断）**仅分离订阅者，绝不中断服务端的进程内透明代理拉流、翻译与持久化**。

```mermaid
sequenceDiagram
    actor U as 用户
    participant UI as 内置 IM 前端
    participant HUB as 消息层与 RunStreamHub
    participant PUMP as 双向翻译泵
    participant PROXY as 保留的原生透明代理层
    participant DB as SQLite 与外置对象库
    participant UP as 上游模型服务

    U->>UI: 输入消息并发送
    UI->>HUB: POST /conversations/:id/messages (clientMessageId)
    HUB->>DB: 幂等写入用户消息(推进 last_read_seq) + 占位助手消息 + last_run_status=running
    HUB->>PUMP: 启动后台运行 (独立 runAbortController)
    HUB-->>UI: 200 { userMessage, assistantMessage, runId, streamCursor }
    UI->>HUB: GET /conversations/:id/stream?afterSeq=streamCursor
    PUMP->>PROXY: 进程内调用 /proxy/... (携带 runAbortController.signal)
    PROXY->>DB: 最终路由核验及协议编译后，归档无凭据请求并建调用基线
    PROXY->>UP: 注入凭据发送协议原生请求 (含 401 刷新重试)
    UP-->>PROXY: 原生 SSE 流
    PROXY-->>PUMP: SecretGuard 净化后的安全原生流
    PUMP->>HUB: 扇出统一增量 (seq 1..12)
    HUB-->>UI: 推送合并帧 (16-50ms)
    PUMP->>DB: 段完成 -> 按类型写外置对象并串行提交

    Note over UI,HUB: 前端刷新 / 切页 / 网络抖动导致 SSE 断开
    UI--xHUB: 订阅连接关闭 (仅移除 subscriber)
    Note over PUMP,UP: 进程内透明代理、翻译与段持久化持续运行不受影响
    UP-->>PROXY: 继续推送原生 SSE (seq 13..25)
    PROXY-->>PUMP: 安全原生流
    PUMP->>HUB: 写入 ActiveRunStreamBuffer
    PUMP->>DB: 结算当前模型调用
    PUMP-->>HUB: 返回调用结果
    HUB->>DB: 单轮控制器确认收尾，封存消息并更新会话状态

    Note over UI,HUB: 前端重连并携带上次连续序号
    UI->>HUB: GET /conversations/:id/stream?afterSeq=12
    alt seq 13..25 仍在环缓冲窗口内
        HUB-->>UI: 顺序补发 seq 13..25 后无缝衔接实时尾流
    else 超出环缓冲窗口或服务刚重启
        HUB->>DB: 读取已持久化消息 + 内存活跃段快照
        HUB-->>UI: 下发完整 snapshot (streamSeq=25) 原子替换后衔接实时尾流
    end
    UI->>HUB: POST /conversations/:id/read { readSeq }
    HUB->>DB: 单调推进 last_read_seq (activityStatus -> idle)

    opt 用户点击停止按钮
        U->>UI: 点击停止
        UI->>HUB: POST /conversations/:id/runs/:runId/stop
        HUB->>PUMP: 触发 runAbortController.abort() 中止进程内透明代理调用
        PUMP->>DB: 保留已收到分段并结算调用
        HUB->>DB: 宿主等待提交完成后按 cancelled 收尾
        HUB-->>UI: 推送 message-finalized (cancelled)
    end
```

#### 运行态与消息生命周期

第一批中一次用户输入启动一次运行，关联一个 Turn。以持久化的 `turn_id` 作为本批次的 `runId`，在同一接纳事务写入用户消息与助手占位，调用沿用该值。用户消息接纳即完成，助手消息创建后即可展示。**已发送或已显示的助手消息仍可更新**。前端按稳定的 `messageId` 更新原气泡，按段 ID 追加正文、替换工具状态，按修订去重。流式增量按流序号处理，持久化快照以较新修订为准。

| 边界 | 决策者 | 可继续的操作 |
| --- | --- | --- |
| 段闭合 | 解码器或工具执行器 | 冻结该段计时，后续仍可追加新段或按协议补齐内容 |
| CallAttempt 结束 | 翻译执行器 | 返回单次调用结果，宿主决定重试、派发工具、续写或收尾 |
| Step 结束 | 宿主 | 处理该步工具批次，再决定是否进入下一步。重试保留原 Step 并创建新调用 |
| Run / Turn 结束 | 单轮控制器或 AssignmentLoop | 按 §4.5 封存本轮助手消息，停止接受该运行的新增量 |

下图表示助手消息。单轮控制器在一次调用后按当前能力给出提示并收尾。Agent Loop 可跨多次调用更新同一消息。停止和不可恢复失败均先收敛已接收内容，再由宿主决定终态。

```mermaid
stateDiagram-v2
    [*] --> Pending: 接收统一入站消息并落盘占位<br/>last_run_status = running<br/>清空 last_error_json
    Pending --> Streaming: 进程内透明代理建连或收到首个有效事件
    Pending --> Failed: 准备/鉴权/建连失败<br/>写入 last_error_json
    Pending --> Cancelled: 建连前收到显式 Stop

    Streaming --> Streaming: 增量推送与段边界持久化<br/>前端可任意断连重连追赶
    Streaming --> Streaming: 重试、等待工具、更新原消息或进入下一步
    Streaming --> Completed: 宿主确认整轮完成
    Streaming --> Cancelled: 显式 Stop 命令触发中止<br/>last_run_status = cancelled
    Streaming --> Incomplete: 宿主放弃重试或进程崩溃恢复<br/>last_run_status = incomplete
    Streaming --> Failed: 宿主确认不可恢复失败

    Completed --> [*]
    Cancelled --> [*]
    Incomplete --> [*]
    Failed --> [*]
```

#### 关键容错机制与数值规则

1. **有界环形缓冲（`ActiveRunStreamBuffer`）**：
   - 每个会话维护单调递增 `streamSeq`（从运行期或会话打开起连续编号）与有界环缓冲（上限 **512 条事件** 或 **512 KiB**，先到为准）。
   - 运行结束后，环缓冲额外保留 **30 秒** 宽限期，吸收终态瞬间刷新页面的重连请求；超时后释放内存，后续重连直接走 SQLite 快照。
2. **高频增量合并与语义边界硬刷**：
   - 推送至订阅者的 `segment-delta` 在 **16–50 ms** 窗口内按 `(messageId, segmentId)` 合并同段相邻文本/思考增量，消除逐 token 渲染风暴。
   - 遇到 `message-created`、`segment-committed`、工具状态变化、`message-finalized` 或错误事件时，立即先刷出待发合并帧再投递生命周期事件。
3. **客户端三条严格投影不变式**：
   - 收到 `snapshot` 时以服务端状态**原子替换**当前会话消息列表与 `localSeq`，不做局部合并猜补。
   - 收到增量事件时严格校验 `event.fromSeq === localSeq`；一致则应用并推进 `localSeq = event.toSeq`。
   - 一旦检测到序号缺口（`event.fromSeq !== localSeq`）或 SSE 断开，立即以指数退避（`500ms → 1s → 2s → 5s`，带抖动）携带 `afterSeq = localSeq` 重新订阅，由服务端裁决增量续传或全量快照替换。
4. **乐观发送与幂等宽限窗**：
   - 用户点击发送时，前端生成 UUID `clientMessageId`，本地渲染乐观待发送用户消息并启动 **2000 ms** 确认宽限窗。
   - 服务端按 `(conversation_id, client_message_id)` 唯一索引保证幂等：重试返回已创建的 `userMessage` 与 `runId`，不重复发起模型调用。
   - 若请求响应丢失且宽限窗内未从流收到确认，前端优先触发一次带 `afterSeq` 的流追赶/快照拉取核实状态，不盲目重发新 `clientMessageId`。
5. **退订与显式停止的严格隔离**：
   - 浏览器 `pagehide`、Vue `onBeforeUnmount`、切换会话或关闭窗口只调用前端订阅 `AbortController.abort()`，彻底移除 `use-chat-session.ts` 中 `pagehide → cancel upstream` 的旧逻辑。
   - 仅当用户显式点击「停止」触发 `POST /api/v1/graph-agent/conversations/:conversationId/runs/:runId/stop`、账号撤权/改绑、Watchdog 触发或宿主进程退出时，服务端才中止对应 `runAbortController`。

---

## 6. 安全边界、崩溃恢复与向 Agent Loop 的演进接口

### 6.1 安全红线与脱敏不变式

| 边界 | 强制规则 |
| --- | --- |
| 双根目录与凭据隔离 | 账号、模型配置（`graph-agent.sqlite3`）、私有凭据库（`private-business.json`）、DPAPI 授权与 broker 绑定严格留在 `<graphAgentDataRoot>`；`<userDataDir>` 严禁存放账号凭据或凭据密文，且禁止与 `<graphAgentDataRoot>`（默认 `<graphAgentDataRoot>/data` 除外）或任何共享凭据库目录重叠 |
| 透明代理边界 | 4 条 `/proxy/...` 端点保留原生协议语义，前端禁止直连；所有来自前端和 IM 适配器的消息统一进入消息与双向翻译层，由服务端持独立 `AbortSignal` 进程内调用透明代理层 |
| 防凭据回显 | 上游响应全部字节必须先在透明代理层通过 Core `SecretGuard` 扫描，随后才进入单泵扇出；命中秘密立即中止流，既不发往前端也不写入 `model_call_details` 或外置对象库 |
| 请求隔离 | 按 §4.2 在认证注入前归档完整无凭据请求体。凭据信封、认证头、令牌、Cookie 和包含密钥的地址禁止进入回调、档案、日志和消息 |
| 原生协议材料 | CoT 签名、加密推理块、原始工具回执、响应标识等可保留在受限原生档案与执行材料中，禁止透传到消息投影、前端事件或公开日志 |
| 聊天访问边界 | 统一消息、增量、快照、错误与工具摘要均按公开字段白名单生成。前端不获取内部对象指针，不提供按调用 ID 或对象 ID 读取原始数据的聊天接口。媒体仅通过受控消息附件访问。管理与调试查看另行设计 |
| 跨后端隔离 | 账号切换私有存储/共享 broker 或发生撤权时，`models.watchCall` 立即中止受影响账号的在途运行，并阻止新运行复用失效绑定 |

### 6.2 进程异常退出与启动恢复

- **启动期目录可用性判定（Fail-Open 启动、Fail-Closed 聊天存储）**：
  - 宿主按 §2.6.1 优先级解析 `<userDataDir>`。若 `data-directory.json` 损坏、配置目录缺失/未挂载、路径非法或 `.graph-agent-data.lock` 被其他进程占用，应用仍照常完成启动，`IDataDirectoryService` 标记 `status = "unavailable"`，拒绝静默回退默认目录且不对磁盘写入任何文件；所有会话/消息/对象读写返回 `503 DATA_DIRECTORY_UNAVAILABLE`，待用户修复或通过设置分步切换后即刻恢复。
- **健康目录启动收敛（同样在每次分步切换目标目录的准备阶段执行）**：获取 `<userDataDir>/.graph-agent-data.lock` 并打开 `<userDataDir>/state.sqlite3` 后，在单一事务内扫描 `chat_messages WHERE status IN ('pending', 'streaming')`、`model_call_details WHERE completed_at IS NULL` 与 `conversations WHERE last_run_status = 'running'`：
  - 将遗留活跃消息更新为 `status = 'incomplete'`、写入 `completed_at` 与单调 `archive_seq`，附加 `error_json = { code: "process-interrupted", message: "应用异常退出，已保留已持久化的分段内容", retryable: true }`；已提交的 `parts_json` 完整保留。
  - 将遗留活跃调用详情将尚处于 `pending` 的采集状态置为 `incomplete`，补齐 `completed_at`、`stop_reason_normalized = 'interrupted'` 与 `error_json`，保留已落盘的外置对象引用与部分用量（若有则记 `usage_provenance = 'partial'`）。
  - 将遗留 `last_run_status = 'running'` 的会话收敛为 `last_run_status = 'incomplete'`，防止重启或目录切回后会话列表永久卡在 `running` 态。
- **启动外置对象目录对账**：异步扫描 `<userDataDir>/objects/`，对已删除会话或已标记 `raw_retention_state = 'purged'` 但目录仍残留的会话执行补删，并清理超过 24 小时且无任何 DB 引用的孤立临时/对象文件。
- **优雅停机（`services.stop()`）**：先置停机标志拒绝新发送，中止全部活跃 `runAbortController`，等待各会话 `CommitQueue` 完成当前终态提交（上限 3 秒）并刷盘外置对象，随后对 `<userDataDir>/state.sqlite3` 执行 WAL checkpoint、关闭连接并释放 `.graph-agent-data.lock`，最后关闭 `<graphAgentDataRoot>/graph-agent.sqlite3`。

### 6.3 面向 Agent Loop 第一批的服务端演进接口

为使 [Agent Loop 实施方案](../../projects/agent-loop/implementation-plan.md) 第一批无缝接入而不重写翻译、透明代理或持久化层，本设计在服务端内部明确五组端口契约（落于 `apps/graph-agent/src/server/chat/`）：

```ts
export interface NativeProxyInvocationInput {
  protocol: NativeChatProtocol;
  selection: ModelSelection;
  expectedSettingsRevision: string;
  expectedBindingRevision: string;
  thinking?: ChatThinkingOverride;
  nativeBody: JsonObject;
  /** 对实际传输及刷新逐次通知，失败路径同样记账。 */
  onTransportAttempt: (event: "send" | "auth-refresh") => void;
  /** 最终路由核验及编译后、认证注入前，每次逻辑调用仅触发一次。 */
  onPreparedDispatch: (dispatch: {
    credentialFreeBody: JsonObject;
    promptSnapshotHash?: string;
    upstreamModelId: string;
    bindingRevision: string;
  }) => Promise<void> | void;
  /** 服务端独立拥有的取消信号，与任何前端 HTTP 连接完全解耦 */
  signal: AbortSignal;
}

export interface NativeProxyInvocationResult {
  httpStatus: number;
  contentType: string;
  /** 已经过透明代理层 SecretGuard 滑窗净化的原生响应流 */
  body: ReadableStream<Uint8Array>;
}

/** 消息与翻译层对保留原生透明代理层的进程内调用端口 */
export interface INativeProxyInvoker {
  invoke(input: NativeProxyInvocationInput): Promise<NativeProxyInvocationResult>;
}

export interface StepExecutionInput {
  conversationId: string;
  workspaceId: string;
  messageId: string;
  turnId: string;
  stepId: string;
  stepIndex: number;
  attemptIndex: number;
  selection: ModelSelection;
  expectedSettingsRevision: string;
  expectedBindingRevision: string;
  thinking?: ChatThinkingOverride;
  /** 由调用方（单轮 Chat 或 Agent Loop）提供的当前上下文与工具清单 */
  localTools: readonly LocalToolCandidate[];
  historyMessages: readonly UnifiedChatMessage[];
  priorContinuation?: StoredContinuationState | null;
  signal: AbortSignal;
}

export interface PendingLocalToolCall {
  callId: string;
  name: string;
  rawArguments: string;
  parsedArguments?: JsonValue;
}

export interface StepExecutionOutcome {
  callId: string;
  messageId: string;
  status: "completed" | "failed" | "cancelled" | "incomplete";
  segments: readonly MessageSegment[];
  usage: NormalizedUsage;
  stopReason: string;
  /** 供 Agent Loop 判定是否派发本地工具或执行 pause_turn 原样续传 */
  pendingLocalToolCalls: readonly PendingLocalToolCall[];
  requiresPauseTurnContinuation: boolean;
  continuationState: StoredContinuationState | null;
}

export interface ITranslationExecutor {
  executeStep(input: StepExecutionInput): Promise<StepExecutionOutcome>;
}

export interface ListConversationsQuery {
  workspaceId: string;
  archived?: "false" | "true" | "all";
  status?: ConversationActivityStatus;
  cursor?: string;
  limit?: number;
}

export interface IConversationStore {
  createConversation(input: CreateConversationInput): ConversationListItem;
  listConversations(
    query: ListConversationsQuery,
    activeRuns: ReadonlyMap<string, string>,
  ): ConversationListPage;
  markConversationRead(conversationId: string, readSeq: number): MarkConversationReadResponse;
  archiveConversation(conversationId: string, expectedRevision?: number): ConversationListItem;
  unarchiveConversation(conversationId: string, expectedRevision?: number): ConversationListItem;
  purgeConversationRaw(
    conversationId: string,
    reason: RawPurgeReason,
    expectedRevision?: number,
  ): Promise<PurgeConversationRawResult>;
  purgeArchivedRawBatch(
    workspaceId: string,
    reason: RawPurgeReason,
    conversationIds?: readonly string[],
  ): Promise<PurgeConversationRawResult>;
  appendUserMessage(input: AppendUserMessageInput): {
    message: UnifiedChatMessage;
    deduplicated: boolean;
  };
  commitSegmentSnapshot(input: CommitSegmentInput): void;
  finalizeCall(input: FinalizeCallInput): void;
  finalizeRun(input: FinalizeRunInput): UnifiedChatMessage;
  readLatestContinuation(
    conversationId: string,
    fingerprint: BindingFingerprint,
  ): Promise<StoredContinuationState | null>;
  recoverInterruptedRuns(nowIso: string): number;
}

export type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

export type PublishableStreamEvent = DistributiveOmit<
  ConversationStreamEvent,
  "fromSeq" | "toSeq" | "streamSeq"
>;

export interface IRunStreamHub {
  publish(conversationId: string, event: PublishableStreamEvent): void;
  subscribe(conversationId: string, afterSeq: number | null, signal: AbortSignal): Response;
  requestStop(conversationId: string, runId: string): boolean;
  getActiveRun(conversationId: string): { runId: string; messageId: string } | null;
  listActiveRuns(): ReadonlyMap<string, string>;
}

/** 纯零 I/O 的用户数据目录路径布局（参考 Hermes HomeLayout） */
export interface UserDataDirectoryLayout {
  readonly root: string;
  readonly canonicalKey: string;
  readonly stateDbPath: string;
  readonly objectsDir: string;
  readonly memoriesDir: string;
  readonly skillsDir: string;
  readonly promptsDir: string;
  readonly artifactsDir: string;
  readonly cacheDir: string;
  readonly lockFilePath: string;
}

/** 用户可指定数据目录的生命周期、校验、锁与分步切换端口 */
export interface IDataDirectoryService {
  getStatus(): DataDirectoryStatus;
  selectDirectory(): Promise<SelectDataDirectoryResult>;
  switchDirectory(input: UpdateDataDirectoryRequest): Promise<DataDirectoryStatus>;
  /** 一次接纳固定上下文直到回调完成，切换等待使用者退出。 */
  withDirectory<T>(contextId: string, work: (ctx: DirectoryContext) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}
```

每次 `executeStep` 执行一次模型调用并返回 `StepExecutionOutcome`。单轮控制器或 `AssignmentLoop` 持有运行生命周期，按 §5.3 决定后续步骤，并按 §4.5 统一收尾。
