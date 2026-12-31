# 认证服务抽取实施方案

2026-09-30 已完成。以下保留抽取当时的测试范围和执行顺序，接口与组合方式见[专项设计](./design.md)。

## 9. 测试计划

core 侧测试全部无 Electron、无 socket、不读用户目录：flow 依赖经 [设计 §5.2](./design.md#52-flow-工厂) 注入口换 fake，凭据读取经 `readFile` / options 注入临时目录 fixture。

1. `auth-callback-handler.test.ts`（core）——纯逻辑直测处理器：
   - 决策表：路径不匹配 404；正确 code + state → 200 成功页且 completion resolve 该 code；state 不匹配 / 缺 code → 400 失败页且 completion 拒绝 `浏览器授权回调无效`；
   - 短 `timeoutMs` → 超时文案；`signal.abort()` → 取消文案；落定后忽略后续请求与二次 fail；
   - `fail(原始错误)` 包装为 network `无法监听` 文案，`AppError` 透传。
   处理器不绑定任何端口，此前"loopback 是否算 live network"的口径问题在 core 侧不复存在。
2. `auth-coordinator.test.ts`（core）——两个内存 fake flow（codex 型：browser + device；glm 型：恒 completed）：
   - completed / browser-callback / device-code 三种投影与契约字段一致；
   - `finish` 后会话清除、二次 finish 报 `授权会话不存在或已经结束`；
   - `cancel` 触发句柄 cancel、`cancelAll` 清空；
   - 构造校验：重复 provider、目录外 provider、方法集与目录不一致（缺 `cli-import`、多出未声明方式）分别启动失败。
3. `providers-auth-flow.test.ts`（core）——以 `Pick<>` fake adapter + `readFile` / fake `startCallbackServer` + 临时目录 fixture 覆盖：
   - codex cli-import：正常 auth.json / 缺文件报 `请先运行 codex login` / `CODEX_HOME` 覆盖；
   - glm：region 缺失与非法值的校验文案、api-key 空 key 行为与 `createProvisioning` 传参；
   - grok device-code 展示 `verificationUriComplete` 而 codex 展示 `verificationUri`；
   - browser flow 用 fake `startCallbackServer`（内存 resolve code）走完 create→finish 链路，验证 state 晚绑定顺序与监听失败包装文案。
4. `zcode-credentials.test.ts` 自桌面移入，断言不变。
5. `callback-server.test.ts`（桌面）——真实 node:http 实现对接真实 core 处理器，绑定 `127.0.0.1:0` + `fetch` 回打：成功往返、无效 state 400、路径 404、固定端口二次监听 reject、completion 落定后端口释放。
6. `browser-auth-roundtrip.test.ts`（桌面）——按 `main.ts` 同样的方式组装**全部真实部件**的端到端浏览器授权往返：真 `AuthCoordinator` + 真 flow + 真 adapter（仅令牌端点走脚本化 fake fetch）+ 真 provisioner（`MemoryStorage` + fake `CredentialCipherPort`，均为 core 现成导出）+ 真 `startOAuthCallbackServer`，唯一替身是记录型的 `openExternal`。测试从捕获的授权 URL 解析 `state`，用 `fetch(redirectUri?code=...&state=...)` 模拟浏览器回打，断言 200 应答页、`finish(sessionId)` 返回已落库的 `Account`。优先走随机端口的 antigravity 链路，规避 codex / grok 固定端口的冲突风险。这正是端口化的直接收益：现行 `auth-service.ts` 对浏览器授权零测试覆盖，抽取后同一条接线在纯 vitest 环境即可复现生产行为。

现有 22 个桌面测试中，仅 `polyquota-application-service.test.ts` 改类型导入名，其余原样通过。

## 10. 执行顺序与验证

按可独立验证的三步执行，每步后跑 `pnpm typecheck && pnpm test`：

1. **搬 zcode + 拆回调两端**：`zcode-credentials.ts`（及其测试）`git mv` 进 `packages/core/src/providers/glm/`；新建 core `src/auth/callback-handler.ts`（纯搬运决策逻辑）与桌面 `src/auth/callback-server.ts`（纯搬运监听胶水）；`AuthService` 暂改为经二者组合工作。此步零行为变化，现有测试即回归网。
2. **建四个 flow**：`packages/core/src/providers/<id>/auth-flow.ts` 逐家从 `AuthService` 搬运对应分支并接好工厂注入。
3. **落 coordinator + 重接桌面**：新建 `packages/core/src/auth/{types,coordinator}.ts`，更新 `internal.ts` 导出，`main.ts` 换接线，删桌面 `auth-service.ts` 与别名，补全部新测试。

完成后全量验证：`pnpm format:check && pnpm typecheck && pnpm test && pnpm build`，并跑 `POLYQUOTA_CODEX_CLI_SMOKE=1`（有 Codex 凭据的环境）或至少 `POLYQUOTA_SMOKE=1` / `POLYQUOTA_IPC_SMOKE=1` 启动烟测。

落地记录（2026-09-30）：三步已全部完成。core 新增 `src/auth/{types,callback-handler,coordinator}.ts` 与四家 `providers/<id>/auth-flow.ts`；`zcode-credentials.ts`（含测试）`git mv` 进 `providers/glm/`；桌面仅剩 `src/auth/callback-server.ts` 监听端口实现，`auth-service.ts` 与 `CodexAuthService` 别名已删除，`main.ts` 以四工厂 + `AuthCoordinator` 接线。验证：全工作区 typecheck、测试与构建通过，Electron IPC 冒测通过。

预计规模：`auth-service.ts`（428 行）+ `zcode-credentials.ts`（171 行）拆为 coordinator ≈ 100 行、callback-handler ≈ 100 行、桌面 callback-server ≈ 45 行、codex flow ≈ 110 行、glm flow ≈ 70 行、grok flow ≈ 110 行、antigravity flow ≈ 60 行、types ≈ 60 行；桌面 `src/` 净减约 550 行。
