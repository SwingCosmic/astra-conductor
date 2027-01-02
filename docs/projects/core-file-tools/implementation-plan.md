# GraphAgent 核心文件工具实施方案

[专项设计](./design.md) · [跨专项依赖](../README.md#跨专项依赖)

**CFILE-1、CFILE-2、CFILE-3 已完成。** 本专项交付最小本地工具运行时与 4 个核心文件工具（`files_list`、`files_read`、`files_write`、`files_edit`），作为 [Agent Loop 第一批](../agent-loop/implementation-plan.md#第一批-work-模式实现前)的真实本地工具验证底座。高级文件管理（`files_search`、`files_prepare`、`files_apply`、`files_diff`、`files_patch_create`、`files_merge`、`result_read`）与终端、Git、网页等工具由后续专项实施。

CFILE-1 与 CFILE-2 仅依赖现有 Node 文件系统与 `chat/store/layout.ts`，可与 [LOOP-1.1](../agent-loop/implementation-plan.md#loop-11)、[LOOP-1.2](../agent-loop/implementation-plan.md#loop-12) 和 [PROMPT-1.3](../prompt-system/implementation-plan.md#prompt-13) 并行开发；CFILE-3 与 [LOOP-1.3](../agent-loop/implementation-plan.md#loop-13) 共同完成受限 Chat 的真实工具端到端验收。

<a id="cfile-1"></a>

## CFILE-1　路径合法性校验、策略解耦、有界并发运行时与只读文件工具

先建立本地工具注册、派发框架（含固定并发上限 `4`）、路径合法性校验器、文件访问安全策略接口与只读文件工具，严格将“路径语法合法性”与“安全策略权限控制”解耦。 [设计依据](./design.md#2-路径合法性校验与安全策略分层)

1. 在 [用户数据目录布局](../../../apps/graph-agent/src/server/chat/store/layout.ts)中为 `UserDataDirectoryLayout` 增加 `chatTempDir`（`<userDataDir>/chat-temp`）；在 `apps/graph-agent/src/server/tools/chat-temp.ts` 实现会话级 `agentTempDir`（默认配额 **32 MiB**）懒分配与合法 `conversationId` 校验，并在会话删除入口联动回收对应临时子目录。
2. 在 `apps/graph-agent/src/server/tools/` 实现核心运行时模块：
   - `types.ts`：定义 `NormalizedPathTarget`、`IFileAccessPolicy`、`FileAccessDecision`、`LocalToolDefinition`、`LocalToolExecutionResult`、`LocalToolError`；
   - `path-guard.ts`：实现 `validateAndNormalizeFilePath`，**只校验目标路径语法是否合法并规范化标注路径特征**（如根路径、盘符绝对路径、UNC 路径、Linux 挂载设备/目录、`..`、符号链接/junction），不执行权限拒绝；仅拒绝空路径（`files_list` 除外）、超长路径、控制字符/NUL 与平台非法文件名语法；
   - `file-policy.ts`：实现 `ChatRestrictedFilePolicy`（严格限定读写/列举在会话 `agentTempDir` 内且拒绝经 `..`/符号链接逃逸，开放已登记用户上传附件的只读权限——同时为后续 `media_view` 共用该只读清单，其余路径返回 `PERMISSION_REQUIRED`），并保证 `IFileAccessPolicy` 接口天然支持 Work `full-access` 放行任意合法路径（根路径、盘符绝对路径、UNC、Linux 挂载设备、`..` 等）；
   - `resource-lock.ts`：实现按规范化真实路径加锁的 `FileResourceLockManager`（读并行、写串行）；
   - `registry.ts` 与 `dispatcher.ts`：实现工具注册、按模式/权限导出 `LocalToolCandidate[]`、JSON Schema 校验、**固定并发度 `4` 的有界并行调度**（预留按工具类型配置并发上限的扩展口）、批量派发与结果脱敏投影。
3. 在 `apps/graph-agent/src/server/tools/file/` 实现 `revision.ts`（严格 UTF-8 校验、BOM 与换行检测、二进制拒绝、SHA-256 `fileRevision`）、`files-list.ts`（目录列举、可选递归深度、简单 glob、ASCII 稳定排序）与 `files-read.ts`（**单文件读取上限 16 MiB**、1-based 行范围、**超出 1000 行自动截断并返回明确 `truncationNotice` 提醒**、精确正文不含行号前缀）。
4. 在 `apps/graph-agent/test/tools/` 编写离线单元测试，覆盖：路径守卫仅校验合法性（验证根路径、盘符绝对路径、UNC、`..` 等均能通过路径守卫并正确标注特征）、`ChatRestrictedFilePolicy` 拦截越界并放行 `chat-temp` 与已登记只读附件、模拟 Work `full-access` 策略放行合法高风险路径、超 1000 行文本截断提醒、16 MiB 读取上限拦截、二进制拒绝以及超过 4 个并发读调用时最大在途并发恒 `<= 4`。

**验收条件**

- [x] 路径守卫对合法的绝对路径、根路径、UNC 路径、包含 `..` 的路径和符号链接全部通过合法性校验并输出准确 `NormalizedPathTarget.features`，仅对控制字符/NUL/非法畸形路径返回 `INVALID_ARGUMENT`；在接入模拟 `full-access` 策略时，工具可直接读取策略放行的目标目录外合法文件。
- [x] 在 `ChatRestrictedFilePolicy` 下，访问 `chat-temp` 之外的绝对路径、`../` 逃逸路径或指向外部的符号链接统一由策略层拒绝并返回 `PERMISSION_REQUIRED`（输出不含宿主绝对根路径）；访问已登记的只读用户附件可成功读取（`files_read`），但对该附件的写操作返回 `PERMISSION_REQUIRED`。
- [x] `files_list` 按 ASCII 稳定顺序返回带 `directoryId` 与 `relativePath` 的条目；会话首次只读访问尚未建目录的 `chat-temp` 时返回空列表且不建空目录。
- [x] `files_read` 支持最大 16 MiB 单文件读取（超出返回 `OUTPUT_LIMIT`），返回精确正文（不含行号）、`sha256:<hex>` `fileRevision`、`hasBom`、`lineEnding`、`totalLines` 与 `returnedRange`；读取超过 1000 行的文本文件时在 1000 行处截断，设置 `truncated = true`、`returnedRange.hasMoreLines = true` 并返回明确的 `truncationNotice` 提示剩余行数与续读参数；读取二进制或非法 UTF-8 返回 `UNSUPPORTED_CAPABILITY`。
- [x] 同一步派发 8 个并行 `files_read` 调用时，调度器将同时执行中的调用数严格限制在 `<= 4`，全部完成后结果仍按原始调用顺序返回。

<a id="cfile-2"></a>

## CFILE-2　受版本保护的单文件创建、覆盖与精确替换

依赖 CFILE-1。让助手能在策略获准范围内可靠创建文件、基于 `baseRevision` 全量替换或做多处精确局部替换，在版本冲突、匹配歧义、范围重叠或超限时保证零写入，并在落盘后核验结果。 [设计依据](./design.md#33-files_write全量创建或受版本保护的替换)

1. 在 `apps/graph-agent/src/server/tools/file/revision.ts` 补齐同卷临时文件写入（`fsync` + 原子 `rename`）、落盘前策略复核、写后回读摘要校验（`POST_WRITE_CONFLICT`）以及 **4 MiB 单文件写入上限** 与 Chat 临时目录 **32 MiB 总配额**检查。
2. 实现 `apps/graph-agent/src/server/tools/file/files-write.ts`：强制区分 `mode: "create"`（排他创建，已存在返回 `CONFLICT`）与 `mode: "replace"`（强制校验 `baseRevision`，缺失返回 `INVALID_ARGUMENT`，版本变化返回 `CONFLICT` 并附 `currentRevision`），保留原文件 BOM 约定，内容无变化时返回 `outcome: "no-change"`，写入成功返回含 `verification` 的结构化回执。
3. 实现 `apps/graph-agent/src/server/tools/file/files-edit.ts`：所有 `replacements[]` 基于同一原版本 UTF-8 字节定位；空 `oldText` 拒绝；校验每项 `actualMatches === expectedMatches`（零命中返回 `NO_MATCH`，多命中返回 `AMBIGUOUS_MATCH`）与区间无重叠；校验结果不超过 4 MiB 写入上限；任一失败整次零写入；全部通过后按字节逆序一次性替换，`newText` 严格按字面写入（不展开 `$1`/`$&`），返回逐 edit 范围与计数回执。
4. 在 `apps/graph-agent/test/tools/` 增加单元测试，覆盖排他创建冲突、过期 `baseRevision`、4 MiB 写入上限与 32 MiB 临时目录配额超限、多处替换（含同行两处匹配、emoji/多字节、CRLF/BOM、`$1` 字面量）、重叠编辑拒绝、`no-change` 判定、只读附件/目录写拒绝、同路径并发写串行化以及派发前取消零副作用。

**验收条件**

- [x] `files_write(mode: "create")` 在目标不存在时创建文件并返回 `afterRevision` 与 `readBackMatchesProposed = true`；同路径再次 `create` 返回 `CONFLICT` 且原文件不变；单次写入超过 4 MiB 返回 `OUTPUT_LIMIT`，超出 Chat 临时目录 32 MiB 配额返回 `STORAGE_QUOTA_EXCEEDED` 且零写入。
- [x] `files_write(mode: "replace")` 提供匹配的 `baseRevision` 时原子替换并更新修订；提供过期 `baseRevision` 返回 `CONFLICT` 且原文件零改动；提交与原文件字节完全一致的内容返回 `outcome: "no-change"`、`changedFiles = 0`。
- [x] `files_edit` 对同一文件执行两项不重叠替换时，全部基于原版本定位且前一项的 `newText` 不会触发后一项匹配；`newText` 中的 `$1`、`$0` 与反斜杠按字面写入；任意一项零命中、匹配数不符或区间重叠时整次零写入并返回对应错误码（`NO_MATCH` / `AMBIGUOUS_MATCH` / `CONFLICT`）。
- [x] 对只读附件或只读根发起 `files_write`/`files_edit` 返回 `PERMISSION_REQUIRED`；并发对同一路径发起两次写操作时由 `FileResourceLockManager` 串行化，第二次因 `baseRevision` 过期被安全拒绝而非静默覆盖；派发前触发 `AbortSignal` 返回 `cancelled` 且文件未改动。

<a id="cfile-3"></a>

## CFILE-3　挂载至受限 Chat 并联合 Agent Loop 端到端验证

依赖 CFILE-2 与 [LOOP-1.2](../agent-loop/implementation-plan.md#loop-12)。将 4 个核心文件工具挂载到受限 Chat（绑定 `ChatRestrictedFilePolicy`：会话 `agentTempDir` 32 MiB 读写 + 已登记附件只读），与 [LOOP-1.3](../agent-loop/implementation-plan.md#loop-13) 共同完成非 Mock 真实本地工具闭环验收。 [设计依据](./design.md#5-与-chat-提示词及-agent-loop-的接线)

1. 在 `apps/graph-agent/resources/prompts/` 新增 `templates/commands/core-file-tools-guidance.md`，在 `registry.json`、`recipes/chat.json` 与 `manifest.json` 登记（按 `requiresTools` 条件注入，并更新 SHA-256 清单校验）。
2. 更新 [Chat 上下文组合](../../../apps/graph-agent/src/server/chat/context.ts) 与 [Chat 请求准备](../../../apps/graph-agent/src/server/chat/service.ts)：
   - 服务端在受限 Chat 中解析 4 个核心文件工具候选，经 `resolveChatTools` 完成同名过滤后统一提供给提示词组合、请求预览和模型请求编码；
   - 环境块中仅声明 Chat 拥有受限会话临时目录（`chat-temp`）及可用只读附件入口，不暴露宿主机绝对路径，仍不含终端或代码仓库字段；
   - 保持公共 HTTP `POST /prepare` 不接受客户端自造工具清单。
3. 在 [服务端组合入口](../../../apps/graph-agent/src/server/services.ts)将 `LocalToolRegistry`（注册 4 个核心文件工具）与 `LocalToolDispatcher`（并发上限 `4`）装配进 `AgentLoopController`，按会话绑定 `ChatRestrictedFilePolicy`。
4. 在 `apps/graph-agent/test/chat/` 新增端到端闭环用例（使用受控协议响应驱动真实 `LocalToolDispatcher` 与真实临时目录磁盘读写），覆盖多步工具流、超 1000 行分段续读、策略越权纠错恢复与删除会话清理。

**验收条件**

- [x] Chat 请求预览的 `systemPrompt` 包含 4 个核心文件工具指导，实际出站请求包含其原生 schema 与对应指导文本；为兼容公开代理严格固定约束，公开 `prepareChat({ previewOnly: true }).body.tools` 仅保留服务端工具，由内部 `prepareStep` 与 `TranslationExecutor` 将 4 个本地工具 schema 编码进出站请求；当某模型启用了同名服务端工具时，被过滤的本地项同时从出站 schema、提示词指导与可派发清单中移除。
- [x] 在真实临时目录上执行多步闭环：步骤 1 调用 `files_write(create)` 写入草稿 → 步骤 2 调用 `files_read` 取得 `fileRevision` 并调用 `files_edit` 精确修改 → 步骤 3 输出最终答复。磁盘最终内容与回执一致，同一条助手消息按序展示每次工具活动与最终正文，整轮仅封存一次。
- [x] 在真实临时目录中读取超过 1000 行的文本文件，首步收到 1000 行截断结果与提醒后，下一步按 `startLine = 1001` 成功续读剩余内容并完成汇总；传入越界路径（如 `../secret.txt`）或过期 `baseRevision` 时由策略/工具返回结构化错误，模型修正参数后在同轮内成功完成，且不会触碰 `chat-temp/<conversationId>` 与已登记只读附件以外的任何文件。
- [x] 删除该 Chat 会话后，对应的 `<userDataDir>/chat-temp/<conversationId>/` 目录被清理，且不影响其他会话的临时目录。

**后续接入**

- 标准 Work 接入时（[LOOP-2](../agent-loop/implementation-plan.md#loop-2)），直接复用这 4 个核心文件工具与 `LocalToolDispatcher`，将 `IFileAccessPolicy` 切换为 Work 四档安全策略实现（`full-access` 放行任意合法路径，`confirm`/`auto-approve` 对项目根外路径走审批/决策模型），并按工具类别细化并行并发上限。
- `files_search`（ripgrep 捆绑与实时搜索会话）、`files_prepare` / `files_apply`（多文件批量预览与提交）、`files_diff` / `files_patch_create` / `files_merge`、`result_read` 与终端/Git/网页/`media_view` 等其他工具按各自独立专项实现并注册到 `LocalToolRegistry`。
