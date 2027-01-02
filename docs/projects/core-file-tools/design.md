# GraphAgent 核心文件工具专项设计

为 [Agent Loop 第一批](../agent-loop/implementation-plan.md#第一批-work-模式实现前)提供可真实执行的最小本地工具集，避免仅靠离线替身验证同轮工具闭环。本专项交付本地工具注册与派发运行时，以及 4 个无外部二进制依赖的核心单文件/目录工具（`files_list`、`files_read`、`files_write`、`files_edit`）。高级文件管理（`files_search`、`files_prepare`、`files_apply`、`files_diff`、`files_patch_create`、`files_merge`、`result_read`）以及终端、Git、网页、媒体等其余工具由后续专项承接。

| 属性 | 内容 |
| --- | --- |
| 类型与主责 | 最小本地工具运行时与核心文件工具 · GraphAgent |
| 涉及产品与模块 | GraphAgent Web 与 Electron · 服务端工具运行时、Chat 请求准备与提示词资源包 |
| 关联领域与产品阶段 | [04 工具调用](../../graph-agent/design/04_tool-execution.md) · [文件操作设计](../../graph-agent/design/tools/file-operations-and-git.md#3-读取全量写入与局部编辑) · [结果与收据](../../graph-agent/design/tools/results-and-receipts.md) · [Chat 模式边界](../../graph-agent/design/07_modes-and-environment.md#32-chat-聊天模式) · [路线图 2.1](../../graph-agent/roadmap.md#步骤-21-基础-agent-loop-与文件终端工具) |
| 实施入口 | [阶段与验收](./implementation-plan.md) · [跨专项依赖](../README.md#跨专项依赖) |

## 1. 范围与模块边界

### 1.1 纳入与延后范围

| 类别 | 本次实现 | 后续专项承接 |
| --- | --- | --- |
| 本地工具基础运行时 | 工具定义、目录注册、按模式/权限过滤、参数校验、路径合法性校验器、文件访问策略端口（`IFileAccessPolicy`）、并发上限调度（固定 `4`）、规范路径读写锁、统一派发器与结构化回执投影 | 拦截器链（05）、审批流与分级审批路由、按工具类型差异化并发池、跨设备 Worker 放置、大结果 `result_read` 游标读取 |
| 核心文件工具 | `files_list`、`files_read`、`files_write`、`files_edit`（纯 Node `node:fs` / `node:path` / `node:crypto`，零外部二进制依赖） | `files_search`（捆绑 ripgrep 与实时 `SearchSession`）、`files_prepare` / `files_apply`（多文件预览与批量提交）、`files_diff` / `files_patch_create` / `files_merge` |
| 安全策略适配 | `ChatRestrictedFilePolicy`（锁定会话 `agentTempDir` 32 MiB 配额，预留用户上传附件只读清单，供 `files_read` 与后续 `media_view` 共用）；保留 `IFileAccessPolicy` 供 Work 接入 | Work 四档策略的文件策略实现（含 `full-access` 放行根路径/盘符绝对路径/UNC/Linux 挂载设备/`..` 等合法路径）、Chat 附件外置存储（[MSG-3](../message-persistence-and-translation/implementation-plan.md#msg-3)） |
| 其他工具领域 | 无 | 终端与脚本（`process_*`、`terminal_run`、`execute_code`）、Git（`git_*`）、网页与网络（`web_*`、`http_*`）、`media_view`、`ask_user`、`todo_*`、记忆/技能/派发/MCP |

### 1.2 服务端模块落点

工具运行时独立放在 `apps/graph-agent/src/server/tools/`，不耦合到 `chat/`，供 Chat 第一批和后续标准 Work 共用：

```text
apps/graph-agent/src/server/tools/
  types.ts                ToolDefinition、NormalizedPathTarget、IFileAccessPolicy、ToolResult、ToolError 等契约
  registry.ts             LocalToolRegistry：注册本地工具，按模式与权限过滤为 LocalToolCandidate[]
  path-guard.ts           路径语法合法性校验、平台规范化解析与路径特征标注（不控制权限）
  file-policy.ts          IFileAccessPolicy 与 ChatRestrictedFilePolicy（权限边界由安全策略控制）
  resource-lock.ts        FileResourceLockManager：按规范化真实路径执行读并行、写串行锁
  dispatcher.ts           LocalToolDispatcher：校验、策略判定、有界并发调度、加锁、执行与脱敏投影
  chat-temp.ts            会话级 agentTempDir（32 MiB 配额）懒分配、路径解析与会话删除联动清理
  file/
    revision.ts           UTF-8/BOM/换行检测、二进制拒绝、SHA-256 fileRevision 计算与原子写盘
    files-list.ts         files_list 实现与 JSON Schema
    files-read.ts         files_read 实现与 JSON Schema（16 MiB 读取上限、1000 行截断提醒）
    files-write.ts        files_write 实现与 JSON Schema（4 MiB 写入上限、排他创建/版本替换）
    files-edit.ts         files_edit 实现与 JSON Schema（同版本精确替换）
    index.ts              注册 4 个核心文件工具
```

与现有模块的集成点：

| 集成入口 | 处理方式 | 职责 |
| --- | --- | --- |
| [Chat 服务端数据目录布局](../../../apps/graph-agent/src/server/chat/store/layout.ts) | 扩展 | 在 `UserDataDirectoryLayout` 增加 `chatTempDir`（`<userDataDir>/chat-temp`），由会话按 `conversationId` 懒建子目录；会话删除时回收对应子目录 |
| [Chat 请求准备](../../../apps/graph-agent/src/server/chat/service.ts) | 扩展 | 服务端内部准备入口接收本地工具候选，经 [resolveChatTools](../../../apps/graph-agent/src/server/chat/server-tools.ts) 过滤与服务端工具同名冲突后返回生效清单 |
| [Chat 提示词上下文](../../../apps/graph-agent/src/server/chat/context.ts) 与[内置提示词资源包](../../../apps/graph-agent/resources/prompts/) | 扩展 | 新增受 `requiresTools` 控制的本地核心文件工具指导模板；将 `agentTempDir` 逻辑别名写入 Chat 环境块（不暴露未授权宿主绝对路径） |
| [Agent Loop 控制器](../agent-loop/design.md#4-宿主循环状态机与执行流程) | 消费 | 每次模型步骤结束后将获准的 `PendingLocalToolCall[]` 交给 `LocalToolDispatcher` 执行并按 `callId` 配对回填 |

## 2. 路径合法性校验与安全策略分层

**核心原则：`files_*` 工具的路径守卫只校验目标路径是否语法合法并完成解析，不控制访问权限；所有路径权限边界全部交由安全策略（`IFileAccessPolicy`）控制。**

### 2.1 路径守卫（`path-guard.ts`）：只做合法性校验与特征标注

`validateAndNormalizeFilePath(input)` 负责验证路径在当前操作系统下是否合法，并产出结构化的 `NormalizedPathTarget` 供安全策略裁决：

```typescript
export interface NormalizedPathTarget {
  readonly rawPath: string;
  readonly directoryId?: string;
  /** 经 path.resolve 解析后的规范路径 */
  readonly resolvedPath: string;
  /** 经最深已有祖先 realpath 解析后的真实目标路径 */
  readonly realPath: string;
  /** 路径形态与风险特征，交由安全策略裁决 */
  readonly features: {
    readonly isAbsolute: boolean;
    readonly isRootPath: boolean;
    readonly isDriveAbsolute: boolean;
    readonly isUncPath: boolean;
    readonly isLinuxMountedOrDevicePath: boolean;
    readonly hasParentTraversal: boolean;
    readonly hasSymlinkOrReparsePoint: boolean;
  };
}
```

校验规则：

1. **拒绝真正非法的路径语法**（返回 `INVALID_ARGUMENT`）：
   - 空字符串或纯空白路径（仅 `files_list` 允许省略或传入 `"."` / `""` 表示当前默认目录）；
   - 超过最大路径长度（4096 字符）；
   - 包含 C0 控制字符或 NUL 字节（`\0`）；
   - 畸形/当前平台不可解析的非法文件名语法（例如 Windows 普通路径段中含非法字符 `< > " | ? *` 或非盘符位置非法冒号等）。
2. **合法但可能存在风险的路径一律通过合法性校验**：
   - POSIX 根路径（`/`）、Windows 盘符开头绝对路径（`C:\...`、`D:\...`）、Windows UNC 路径（`\\server\share\...`）、Linux 挂载目录或设备路径（如 `/mnt/...`、`/media/...`、`/dev/...`）、包含 `..` 相对回溯段的路径、经过符号链接或 junction/reparse point 的路径，在路径守卫阶段均为**合法路径**，只做规范化解析与特征标注，**不在路径守卫层一刀切拒绝**。
3. **落盘前身份复核**：写入和编辑在落盘前复核目标及父目录当前真实路径，并将变化后的 `realPath` 重新交给安全策略核验，防止 TOCTOU 绕过策略边界。

### 2.2 安全策略（`IFileAccessPolicy`）：按模式控制真实权限

所有文件工具在通过路径合法性校验后，必须调用当前上下文绑定的 `IFileAccessPolicy.authorize(target, intent, operationMeta)` 裁决权限：

```typescript
export interface FileAccessDecision {
  readonly decision: "allow" | "deny" | "require-approval";
  readonly reason?: string;
  /** 模型可读的脱敏展示位置（如 directoryId + relativePath，或完全访问模式下的规范路径） */
  readonly displayLocation?: { readonly directoryId: string; readonly relativePath: string };
}

export interface IFileAccessPolicy {
  readonly policyId: "chat-restricted" | "confirm" | "auto-approve" | "full-access" | "security-research";
  authorize(
    target: NormalizedPathTarget,
    intent: "list" | "read" | "write",
  ): FileAccessDecision;
}
```

不同模式的策略裁决规则：

| 模式与安全策略 | 路径访问边界与裁决行为 | 实施归属 |
| --- | --- | --- |
| **Chat · `chat-restricted`**（第一批实现） | 1. **会话临时目录（可读写与列举）**：严格限定 `target.realPath` 位于当前会话专属 `agentTempDir`（`<userDataDir>/chat-temp/<conversationId>/`）之内，禁止经 `..` 或符号链接逃逸；默认空间配额 **32 MiB**。<br/>2. **用户上传附件（只读）**：允许对当前会话登记的 `attachedFileRefs`（只读文件与媒体，涵盖 `files_read` 与后续 `media_view`）执行只读访问；禁止写入或改写附件。<br/>3. **其余一切路径**（任意绝对路径、根路径、UNC、挂载路径、越界 `..` 或其他会话目录）均由策略返回 `deny`（工具错误码 `PERMISSION_REQUIRED`）。 | 本专项第一批（附件读取槽位预留，真实附件外置随 [MSG-3](../message-persistence-and-translation/implementation-plan.md#msg-3) 填充） |
| **Work · `full-access` / `security-research`** | 允许访问所有通过路径守卫的合法路径——包括根路径、盘符开头绝对路径、UNC 路径、Linux 挂载的设备/目录、包含 `..` 解析后的路径及其他合法但可能存在风险的路径；仅保留内置黑名单硬底线（不阻止合法路径访问）。 | 第二批标准 Work 接入（[LOOP-2](../agent-loop/implementation-plan.md#loop-2)） |
| **Work · `confirm` / `auto-approve`** | 项目授权目录根内的只读（及开启 `autoWriteInProject` 时的项目内写入）按策略放行；超出项目根边界的合法路径（绝对路径、`..` 跳出项目根、UNC、挂载设备、指向项目外的符号链接等）由策略判定返回 `require-approval` 进入分级审批链或决策模型风险评估。 | 第二批标准 Work 接入 |

### 2.3 双根架构下的 Chat `agentTempDir` 与配额

遵循[项目架构](../../architecture.md#5-从当前仓库迁移)的双根分离原则，Chat 会话临时文件落在 `<userDataDir>`（默认 `<graphAgentDataRoot>/data`），与 `<graphAgentDataRoot>` 中的 Profile 配置库及凭据库物理隔离：

- 会话专属临时目录路径为 `<userDataDir>/chat-temp/<conversationId>/`，`conversationId` 仅允许 `[A-Za-z0-9_-]` 单段标识。
- **懒分配**：仅在首次对该会话 `chat-temp` 执行写操作时创建目录；未创建目录前执行 `files_list` 返回空列表 `entries: []` 而不建立空目录。
- **删除回收**：`store.changeConversation(conversationId, { action: "delete" })` 成功后清理对应 `<userDataDir>/chat-temp/<conversationId>/` 目录；清理失败记录诊断但不回滚会话删除。
- **空间与文件大小限制汇总**：
  - 单文件最大读取：**16 MiB**（`DEFAULT_MAX_READ_FILE_BYTES = 16 * 1024 * 1024`）
  - 单文件最大写入：**4 MiB**（`DEFAULT_MAX_WRITE_FILE_BYTES = 4 * 1024 * 1024`；文本写入受模型输出 token 上限制约远低于该值，此上限主要兜底大内容及后续图片生成等写入场景）
  - Chat 会话临时目录总配额：**32 MiB**（`DEFAULT_CHAT_TEMP_QUOTA_BYTES = 32 * 1024 * 1024`，超出返回 `STORAGE_QUOTA_EXCEEDED`）

## 3. 四个核心文件工具契约

所有核心文件工具均返回符合[工具结果与收据](../../graph-agent/design/tools/results-and-receipts.md)的结构化结果，公共封套包含 `operationId`、`status`、`data`、`error`、`truncated`，禁止返回空对象或纯文本“成功”。

### 3.1 `files_list`（目录列表）

- **副作用与并发**：只读，`parallel-read`。
- **输入 Schema**：
  - `directoryId?: string`（可选目录标识；Chat 默认 `"chat-temp"`，Work 支持指定项目目录标识或配合绝对路径）
  - `path?: string`（目标路径，默认 `"."`）
  - `recursive?: boolean`（默认 `false`）
  - `maxDepth?: number`（仅 `recursive: true` 时生效，整数 `1..8`，默认 `3`）
  - `glob?: string`（可选通配过滤，支持 `*`、`?`、`**`）
  - `limit?: number`（整数 `1..500`，默认 `200`）
- **输出 `data`**：
  - `directoryId: string`、`basePath: string`
  - `entries: Array<{ directoryId: string; relativePath: string; kind: "file" | "directory"; sizeBytes?: number }>`（按 ASCII 字典序稳定排序，递归时不自动展开指向策略范围外的符号链接并记录 `skippedSymlinks`）
  - `totalReturned: number`、`truncated: boolean`、`skippedSymlinks: number`
- **边界规则**：目标目录不存在时（且非尚未初始化的 `chat-temp` 根）返回 `NOT_FOUND`；若目标为普通文件返回 `INVALID_ARGUMENT`；`chat-temp` 未建目录时返回 `entries: []`。

### 3.2 `files_read`（分段文本读取）

- **副作用与并发**：只读，`parallel-read`。
- **输入 Schema**：
  - `directoryId?: string`（Chat 下可为 `"chat-temp"` 或 `"attachments"`，省略时默认 `"chat-temp"`）
  - `path: string`（必填，目标文件路径或附件引用路径）
  - `startLine?: number`（1-based 起始行号，默认 `1`）
  - `endLine?: number`（1-based 闭区间结束行号，可选；必须 `>= startLine`）
  - `maxLines?: number`（单次返回最大行数，整数 `1..5000`，**默认 `1000`**）
  - `maxBytes?: number`（可选单次返回正文最大 UTF-8 字节预算，避免单行极长时撑爆上下文，默认 `262144` 即 256 KiB）
- **输出 `data`**：
  - `directoryId: string`、`relativePath: string`
  - `fileRevision: string`（完整文件原始字节的 `sha256:<hex>`，供后续 `files_write` / `files_edit` 传参）
  - `encoding: "utf-8"`、`hasBom: boolean`、`lineEnding: "lf" | "crlf" | "mixed" | "none"`
  - `byteLength: number`、`totalLines: number`
  - `returnedRange: { startLine: number; endLine: number; hasMoreLines: boolean }`
  - `content: string`（精确正文，**不拼入行号前缀**，避免模型误将行号复制到 `oldText`；保留原换行符不做规范化）
  - `truncationNotice?: string`（触发最大行数上限或字节上限截断时必填，例如说明“内容已截断，仅返回第 1–1000 行，共 2450 行，请使用 startLine=1001 继续分段读取”）
- **边界规则**：
  - 目标不存在返回 `NOT_FOUND`；目标为目录返回 `INVALID_ARGUMENT`；目标文件大小超过 **16 MiB** 返回 `OUTPUT_LIMIT`。
  - 使用严格 UTF-8 解码（`new TextDecoder("utf-8", { fatal: true })`）并检测 NUL 字节（`0x00`）；判定为二进制或非有效 UTF-8 时返回 `UNSUPPORTED_CAPABILITY`（图像/音视频附件应交由 `media_view`）。
  - 请求范围超过 **1000 行**或文件总行数超过 1000 行且未限定更窄范围时，固定在 1000 行处截断，`truncated = true`、`returnedRange.hasMoreLines = true` 并附带 `truncationNotice` 明确提醒调用方；按 `maxBytes` 截断时同样对齐完整行边界且不切分多字节 UTF-8 字符。
  - `startLine > totalLines` 时返回 `content: ""` 与准确 `totalLines`，不报错。

### 3.3 `files_write`（全量创建或受版本保护的替换）

- **副作用与并发**：单文件写入，`serial-write`（按目标规范路径持有写锁）。
- **输入 Schema**：
  - `directoryId?: string`
  - `path: string`（必填）
  - `mode: "create" | "replace"`（必填，禁止含糊的默认覆盖）
  - `content: string`（必填，完整 UTF-8 文本；支持空字符串表示创建空文件或显式清空，不执行删除）
  - `baseRevision?: string`（`mode: "replace"` 时**必填**；`mode: "create"` 时禁止提供）
  - `createParents?: boolean`（默认 `true`，仅在策略获准范围内自动创建缺失父目录）
- **执行规则**：
  1. 校验待写入字节长度不超过 **4 MiB**（超出返回 `OUTPUT_LIMIT`）；若处于 `chat-restricted` 策略下，校验写入后会话 `agentTempDir` 总用量不超过 **32 MiB**（超出返回 `STORAGE_QUOTA_EXCEEDED`）。
  2. `mode === "create"`：确认目标不存在，排他落盘（若目标已存在返回 `CONFLICT`）。默认 UTF-8 无 BOM、保留输入正文换行。
  3. `mode === "replace"`：确认目标为普通文件，读取当前完整字节计算 `beforeRevision`；若与 `baseRevision` 不一致立即返回 `CONFLICT`（携带 `currentRevision`）且零写入。缺省保留原文件 BOM 约定；仅当内容与原字节完全一致时返回 `outcome: "no-change"`。
  4. 写入采用同目录临时文件 `.<name>.<opId>.tmp` 写入并 `fsync` 后原子 `rename` 覆盖目标；落盘前复核目标父目录与路径策略；落盘后读回目标字节计算 `readBackDigest` 与拟写字节摘要对比，不一致返回 `POST_WRITE_CONFLICT`（`status: "unknown-effect"`）。
- **输出 `data`**（统一编辑回执）：
  - `outcome: "applied" | "no-change"`
  - `summary: { requestedFiles: 1; changedFiles: 0 | 1; unchangedFiles: 0 | 1; failedFiles: 0 }`
  - `files: [{ directoryId, relativePath, action: "create" | "replace" | "no-change", beforeRevision: string | null, afterRevision: string, beforeBytes: number, afterBytes: number, lineDelta: number }]`
  - `verification: { proposedDigest: string; readBackDigest: string; readBackMatchesProposed: boolean; checkedAt: string }`

### 3.4 `files_edit`（单文件精确文本替换）

- **副作用与并发**：单文件写入，`serial-write`（按目标规范路径持有写锁）。
- **输入 Schema**：
  - `directoryId?: string`
  - `path: string`（必填）
  - `baseRevision: string`（必填，来自 `files_read` 或前一次写回执）
  - `replacements: Array<{ oldText: string; newText: string; expectedMatches?: number }>`（非空数组，最多 50 项；`oldText` 不能为空字符串；`expectedMatches` 为正整数，默认 `1`）
- **核心算法（严格遵守[文件操作设计 §3.3](../../graph-agent/design/tools/file-operations-and-git.md#33-files_edit)）**：
  1. 在写锁保护下读取原文件完整字节，校验文件不超过 16 MiB 读取上限、UTF-8 合法性与 `currentRevision === baseRevision`；不匹配返回 `CONFLICT`。
  2. 去除可选 UTF-8 BOM 后在**同一份原始 UTF-8 字节缓冲**上，为每项 replacement 查找全部精确字面匹配区间 `[byteStart, byteEnd)`（不做模糊匹配、不忽略缩进或换行差异）。
  3. 逐项校验 `actualMatches === expectedMatches`：
     - 实际命中为 0 时返回 `NO_MATCH`（携带 `actualMatches: 0` 与原文件 `currentRevision`），禁止因文件已含 `newText` 而伪装成功；
     - 实际命中多于或少于 `expectedMatches` 时返回 `AMBIGUOUS_MATCH`（携带 `actualMatches` 与候选行号）。
  4. 合并全部待替换区间并排序，校验任意两个区间无重叠；存在重叠返回 `CONFLICT`（`code: "OVERLAPPING_EDITS"`）。
  5. 校验替换后的结果字节不超过 **4 MiB** 写入上限（及 `chat-restricted` 32 MiB 目录配额）。任一校验失败时整次**零写入**。全部通过后按 `byteStart` 降序一次性拼接新字节缓冲（`newText` 严格按字面写入，不解释 `$1`、`$0` 或反斜杠转义，前一项的 `newText` 永不成为后一项的搜索输入）。
  6. 若 `newBytes` 与 `oldBytes` 字节完全相同（例如 `oldText === newText`），不触碰磁盘，返回 `outcome: "no-change"`、`changedMatches: 0`；否则保留原 BOM，按同卷临时文件原子替换并执行写后回读校验。
- **输出 `data`**：
  - `outcome: "applied" | "no-change"`
  - `summary: { requestedFiles: 1; changedFiles: 0 | 1; unchangedFiles: 0 | 1; failedFiles: 0; expectedMatches: number; actualMatches: number; changedMatches: number }`
  - `files`: 同 `files_write` 的单文件变更摘要（`action: "replace" | "no-change"`）
  - `edits: Array<{ editIndex: number; expectedMatches: number; actualMatches: number; changedMatches: number; ranges: Array<{ beforeByteStart: number; beforeByteEnd: number; lineStart: number; lineEnd: number }> }>`
  - `verification`: 同 `files_write` 的写后回读校验对象

## 4. 本地工具派发流水线与并发控制

```mermaid
flowchart TD
    IN["宿主收到 PendingLocalToolCall[]"] --> FILTER{"逐项核验：是否在当步<br/>生效本地工具清单内？"}
    FILTER -->|否| ERR_UNAUTH["返回 PERMISSION_REQUIRED /<br/>UNSUPPORTED_CAPABILITY"]
    FILTER -->|是| PARSE{"参数 JSON 完整且<br/>通过 Schema 校验？"}
    PARSE -->|否| ERR_ARG["返回 INVALID_ARGUMENT<br/>附具体字段路径与说明"]
    PARSE -->|是| PATH["path-guard：校验路径合法性<br/>并标注路径特征"]
    PATH -->|语法非法| ERR_ARG
    PATH -->|合法路径| POLICY{"IFileAccessPolicy<br/>安全策略权限裁决"}
    POLICY -->|deny| ERR_PERM["返回 PERMISSION_REQUIRED"]
    POLICY -->|allow| POOL["进入有界并发池（本次固定 4）<br/>并按规范路径取读/写锁"]
    POOL --> ABORT_CHK{"派发前已取消？"}
    ABORT_CHK -->|是| CANCELLED["返回 cancelled<br/>零副作用"]
    ABORT_CHK -->|否| EXEC["执行工具并生成<br/>ToolResult + 回执"]
    EXEC --> PROJECT["外置完整详情至 tool-call-detail<br/>生成短预览与 PairedLocalToolResult"]
    ERR_UNAUTH --> PROJECT
    ERR_ARG --> PROJECT
    ERR_PERM --> PROJECT
    CANCELLED --> PROJECT
```

### 4.1 关键契约与错误语义

```typescript
export type ToolErrorCode =
  | "INVALID_ARGUMENT"
  | "UNSUPPORTED_CAPABILITY"
  | "NOT_FOUND"
  | "NO_MATCH"
  | "AMBIGUOUS_MATCH"
  | "CONFLICT"
  | "PERMISSION_REQUIRED"
  | "OUTPUT_LIMIT"
  | "STORAGE_QUOTA_EXCEEDED"
  | "POST_WRITE_CONFLICT"
  | "CANCELLED"
  | "INTERNAL_ERROR";

export interface LocalToolError {
  readonly code: ToolErrorCode;
  readonly message: string;
  readonly retryable: boolean;
  readonly effect: "none" | "possible" | "confirmed";
  readonly details?: Record<string, unknown>;
}

export interface LocalToolExecutionResult {
  readonly operationId: string;
  readonly callId: string;
  readonly toolName: string;
  readonly status: "completed" | "failed" | "cancelled" | "unknown-effect";
  readonly data?: Record<string, unknown>;
  readonly error?: LocalToolError;
  readonly truncated?: boolean;
  /** 写入 UI 展示段的简短摘要文本 */
  readonly summaryText: string;
  /** 写入 UI 展示段的受控短预览（最多 512 字符） */
  readonly outputPreview?: string;
  /** 送回下一步模型上下文的序列化 JSON 字符串 */
  readonly modelOutput: string;
}
```

### 4.2 并行并发上限、资源锁与取消边界

- **并行工具并发度上限（`maxConcurrentToolCalls`）**：
  - 当模型在同一步内发起多个并行工具调用时，宿主通过有界并发调度器限制同时执行的数量，防止宿主机 CPU、磁盘 IO 与内存占用率过高。
  - 长期机制按工具类别分配不同并发上限（例如终端/脚本进程的并发上限远小于只读文件工具）；**本次第一批统一使用固定并发上限 `4`（`DEFAULT_MAX_CONCURRENT_TOOL_CALLS = 4`）**，超出 `4` 个的获准调用按原调用顺序排队等候空闲槽位。
- **读写锁（`FileResourceLockManager`）**：以规范化后的真实路径 key（Windows 转小写）作为锁键。在并发槽位允许内，同一路径允许多个 `files_list`/`files_read` 并行进入；`files_write`/`files_edit` 获取独占写锁，等待同路径已进入的读/写完成；不同路径互不阻塞。
- **批内独立容错与原序回填**：任意单个调用校验失败或执行失败不中断同批其余获准调用；各调用完成时实时回调宿主更新对应展示段，全部结算后严格按原始 `PendingLocalToolCall` 顺序生成 `PairedLocalToolResult[]`。
- **取消与副作用**：
  - 取消信号触发时，尚在并发队列等候或未进入执行体的调用直接以 `status: "cancelled"`（`effect: "none"`）结算；
  - 正在读取文件的调用在下一检查点中止并返回 `cancelled`；
  - 已进入临时文件 `rename` 落盘阶段的写调用等待原子重命名结果并回读核验：确认结果则返回真实状态，无法确认则返回 `status: "unknown-effect"`（`effect: "possible"`），防止后续误判重试。
- **安全脱敏**：在 `chat-restricted` 策略下，回传给模型的 `modelOutput` 与公开展示段的 `outputPreview` 均只显示 `directoryId` 与 `relativePath`，不泄露宿主机绝对根路径或凭据目录路径。

## 5. 与 Chat 提示词及 Agent Loop 的接线

1. **提示词指导**：在 `apps/graph-agent/resources/prompts/templates/commands/core-file-tools-guidance.md` 新增简短英文模板，在 `registry.json` 注册为 `core-file-tools`，通过 `requiresTools: ["files_list", "files_read", "files_write", "files_edit"]` 控制——仅当这批工具进入本步生效清单时注入。模板说明：Chat 下仅限 `chat-temp` 会话临时目录读写与已上传附件只读、修改前先读取获取 `fileRevision`、局部修改优先 `files_edit`、全量创建或重写用 `files_write`、大文本超 1000 行截断时按行范围继续读取、不伪造文件回执。
2. **同名优先级**：即使某上游模型提供同名服务端文件工具，`resolveChatTools` 仍先按 `server-tool-filter.ts` 过滤冲突的本地项，保证提示词、模型可见 schema 与本地派发清单三者完全一致。
3. **预览与出站一致**：`prepareChat`（预览）与 `AgentLoopController` 每步的 `prepareStep` 复用同一份 Chat 本地工具目录解析函数，用户在发送前即可在请求预览中看到本次实际挂载的本地核心文件工具。
