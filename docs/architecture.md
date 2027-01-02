# AstraConductor 项目架构

本文是 PolyQuota 与 GraphAgent 的 workspace 包边界、依赖方向、业务通信和启动形式的权威说明。产品设计定义各自业务，专项文档定义详细实现与验收；涉及项目级边界约束时以本文为准。

## 1. 目标：两个应用，四个共享包

工作区采用「两个独立产品应用 + 四个共享包」的结构。每个应用内的 `ui/`、`src/server/`、`src/platform/` 属于所在产品的同一个 workspace 包。

```text
apps/
  polyquota/
    ui/                    本产品 Web 与 Electron 共用的前端入口
      src/pages/           用量页和产品设置
      src/components/      跨页面复用的通用组件
    src/server/            本产品 Hono 应用、用量投影、轮询和通知服务
    src/platform/          Electron 桌面宿主、开发测试用 Node 宿主
  graph-agent/
    ui/                    本产品 Web 与 Electron 共用的前端入口
      src/pages/           主页、模型配置及后续业务页
      src/components/      页面专属的业务组件按业务域分子目录，根目录放通用组件
    src/server/            本产品 Hono 应用、模型配置和产品业务服务
    src/platform/          正式 Node/Web 宿主和 Electron 桌面宿主
  website/                 纯静态产品官网（@astra-conductor/website，独立展示站，无业务运行时依赖）
packages/
  contract/                两个产品的公开 API 契约
  credentials/             独立 broker 的客户端 SDK 及按平台加载的宿主实现
  core/                    两个产品共用的供应商、账号、凭据与模型业务
  shared-ui/               共用 Vue 壳、基础组件、供应商接入页、凭据管理页
```

| 包 | 对外职责 | 可使用的 workspace 包 |
| --- | --- | --- |
| `@astra-conductor/contract` | 通过 `/common`、`/polyquota`、`/graph-agent` 子入口发布领域接口、产品 Service、共享传输抽象、HTTP 方法与路径、DTO、公开错误、事件及纯格式校验，浏览器与 Node 均可加载 | 无。不引入业务实现、Hono、Vue、Electron 或 broker SDK |
| `@astra-conductor/credentials` | 主入口提供产品无关的 broker 协议、迁移包校验、记录许可和事件；平台子入口（如 `/host/windows`）按需提供本机安装、发现与认证连接，保留独立发布能力 | 无。broker 线协议随 SDK 管理，产品 HTTP API 归 `contract` |
| `@astra-conductor/core` | 实现供应商、账号、凭据、用量、模型目录与请求映射，提供公共应用服务和宿主端口；业务主入口无框架依赖，可选 `/http` 子入口提供公共 Hono 路由适配 | `contract/common`、`credentials` 通用客户端；`/http` 按需使用 Hono |
| `@astra-conductor/shared-ui` | 共用布局、主题、组件与页面；无 Vue 依赖的 `/services` 子入口实现共享 fetch/SSE 传输及公共服务客户端 | `contract/common`（Vue 为 peer 依赖）。前端不直接调用 Core、broker 或宿主系统 API |

- 每个产品的 `ui/` 依赖 `shared-ui`、通用契约和本产品契约，注入品牌、导航和本产品 Service；共用页面的布局与交互只维护一份。
- 每个产品的 `src/server/` 挂载 Core 公共 Hono 子应用与本产品专属子应用；`src/platform/` 装配具体宿主能力。
- 两个应用独立构建、独立交付、独占各自的业务数据目录，彼此没有源码依赖。
- 独立 Credential Broker 通过本机 RPC 运行，拥有独立仓库、发布和升级周期；两产品通过它共享获准凭据，各自的用量、模型缓存与业务库留在产品内部。详见[凭据共享设计](./common/core/credential-sharing/design.md)。
- `@astra-conductor/website`（`apps/website/`）为纯静态官网包，使用 Vue 3 + Vite + TypeScript 构建到 `apps/website/dist/`（相对路径 `base: "./"`），仅承载 PolyQuota 与 GraphAgent 的产品介绍与静态素材，**零运行时耦合**，不依赖 `contract`、`credentials`、`core`、`shared-ui` 或 Electron，对两款产品的 Web/Electron 宿主、业务通信与凭据边界零影响。
- `references/` 仅作为协议研究与受控提取参考，不参与构建或运行时依赖。

## 2. 一条业务请求怎样到达 Core

```mermaid
flowchart LR
  W["浏览器 Web"] --> UI["同一产品的 Vue 前端"]
  E["Electron 窗口"] --> UI
  UI --> S["IPolyQuotaService / IGraphAgentService"]
  S --> T["共享 IServiceTransport 实现"]
  T -->|fetch / SSE| H["该产品的 Hono 应用"]
  H --> C["Core 共用应用服务"]
  H --> P["该产品的业务服务"]
  P --> C
  C --> V["活动凭据后端"]
  V --> Local["本产品私有加密存储"]
  V --> SDK["credentials SDK"]
  SDK -->|本机 RPC| Broker["独立凭据 broker"]
```

- **统一请求通路**：每个产品拥有自己的 Hono 应用工厂，Node 与 Electron 宿主装配同一组路由、应用服务和错误/事件投影。浏览器通过 HTTP 访问，Electron 通过受限内部协议转发标准 `Request`，不另建绕开 Hono 的业务 IPC 通道。
- **凭据后端边界**：私有加密存储适用于 PolyQuota 及 GraphAgent Electron；GraphAgent 独立 Web 仅经已授权的 broker 访问凭据，不另设 Node 私有凭据库。
- **宿主能力抽象**：窗口、托盘、系统密钥库、目录选择器等系统交互由各宿主的平台适配器提供，并向前端公开实际可用能力。

### 2.1 产品 Service 与共享传输

- `IPolyQuotaService` 组合公共管理接口（`.providers`、`.credentials`）与 PolyQuota 用量接口；`IGraphAgentService` 组合相同公共管理接口与 GraphAgent 模型及后续业务接口。
- 公共与产品专属客户端复用单一 `IServiceTransport`（负责 fetch、SSE 握手、重连、错误转换与取消），客户端内部按业务切片组合并由产品契约接口校验。详见[产品 Service 与传输组合设计](./common/contract/service-composition.md)。
- **GraphAgent 原生协议代理与双向翻译演进**。Web 与 Electron 共用 Hono，提供 OpenAI Chat、Responses、Anthropic Messages 和 Gemini GenerateContent 四个聊天入口。[原生代理重构](./projects/native-proxy-refactor/implementation-plan.md)已完成：端点、目录协议与族规则集中在 `packages/core/src/protocols/`，请求读取、内部计划、安全字节流、受控传输与错误投影集中在 `packages/core/src/native-proxy/`。模型目录不经过代理：三个协议族的原生目录、New API 站点目录、OpenRouter 公开目录与站点 Key 权限目录统一为 `protocols/` 下与聊天并列的目录协议特性，只供管理发现读取并转换为公共模型条目；产品不再挂载目录 GET。Core 统一编排账号目录发现与权限过滤，GraphAgent 负责公共读取器池的生命周期、聚合存储、入口组合、产品上下文与绑定。为复用授权与安全转发逻辑，通用传输按操作适配层声明的方法、主体和响应类型执行。JSON 同步、媒体与异步任务已有内部适配接口，生产环境仍只登记四个聊天端点。Core 只依赖公共契约和宿主端口，PolyQuota 继续使用共用的账号、供应商和目录发现能力，不挂载 GraphAgent 的代理路由。详见[原生代理模块边界](./graph-agent/design/native-proxy.md#5-模块边界与组合方式)与[协议编解码边界](./common/core/provider/protocol-design.md#3-协议实现与静态注册)。
  - **待实施架构决定**。按[消息持久化与双向翻译实施方案](./projects/message-persistence-and-translation/implementation-plan.md)分批落地。首批采用固定默认目录，完成核心消息链路即可启动 [Agent Loop](./projects/agent-loop/implementation-plan.md)。两项架构边界如下：(1) **保留**上述 4 条 `/api/v1/graph-agent/proxy/...` 原生协议透明代理端点及其原生透传语义（不退役、不修改原生入出站契约，继续承载 Core 路由解析、策略链、凭据注入、401 单次刷新重试与 `SecretGuard` 防回显净化），同时**前端停止直连这 4 条代理端点**；在其上新增 GraphAgent 消息与双向协议翻译中间层，统一承接前端与未来外部 IM 适配器的消息入口，经 `INativeProxyInvoker` 端口持服务端独立 `AbortSignal` 进程内调用对应透明代理管线。(2) **双根存储分离**：`<graphAgentDataRoot>` 保留 Profile 级配置库（`graph-agent.sqlite3` 维持 **v7**）、加密私有凭据与 broker 授权及目录指针 `data-directory.json`；用户可分步切换的 `<userDataDir>`（默认 `<graphAgentDataRoot>/data`）独立持有 `state.sqlite3`（**v1**：`conversations`、`chat_messages`、`model_call_details`）、按会话隔离的 `objects/` 以及预留的 `memories/`、`skills/`、`prompts/`、`artifacts/`、`cache/`，切换时零删除、零迁移且可无损切回。
  - **变更原因**：将透明代理的协议原生传输职责与上层消息翻译、历史重构、同绑定续写、单泵扇出持久化及会话/归档治理职责正交分层，既避免修改或退役已稳定的透明代理契约，又在 Agent Loop 启动前统一沉淀四协议编解码并实现页面刷新或临时断连不中止上游生成的断连容错；同时通过双根分离让用户可按需指定与无损切换数据目录，且严格隔离敏感凭据与 Profile 配置。
  - **对两款产品的影响**：**PolyQuota** 无影响，继续仅复用 Core 的账号、供应商与目录发现能力，不挂载 GraphAgent 的代理、翻译、会话或数据目录路由，其私有数据库与凭据路径保持不变；**GraphAgent** 的 Web 与 Electron 继续共用同一套 Hono `/api/*` 业务传输路径（不引入绕开 Hono 的桌面业务 IPC），复用宿主 `DirectoryPicker` 端口提供目录选择，前端停止直连 `/proxy/...` 并收敛为断连容错的内置 IM 客户端，协议双向翻译、双根持久化与运行态统一收口至 `apps/graph-agent/src/server/` 中间层。详见[消息持久化与双向协议翻译设计 §2](./graph-agent/design/message-persistence-and-translation.md#2-双根分离架构用户数据目录布局与-statesqlite3-v1-三表设计)、[§2.6](./graph-agent/design/message-persistence-and-translation.md#26-用户可指定数据目录与分步切换机制)与[§4](./graph-agent/design/message-persistence-and-translation.md#4-双向协议翻译接口透明代理解耦与流式分叉管线)。
- **供应商策略依赖方向**：公共请求入口依赖 Core 能力接口，各供应商策略由组合根统一注册；公共模型、认证、传输、计量和界面代码不直接按厂商分支。详见[供应商请求策略设计](./common/core/provider/request-pipeline.md)。

### 2.2 公共与专属 Hono 子应用

Core 主入口保持无框架依赖；可选子入口 `@astra-conductor/core/http` 封装公共应用服务的 Hono handler、契约校验与脱敏投影。两产品在各自 `src/server/` 挂载公共子应用，再组合产品专属子应用、统一中间件与唯一 `GET /api/v1/events` SSE 端点。同一产品内共用一套 Core 服务实例与事件中心；两产品之间的服务实例与业务数据库完全独立。

## 3. 产品启动与交付

| 产品及形态 | 用途 | 启动后的行为与约束 |
| --- | --- | --- |
| PolyQuota · Electron | 正式桌面交付 | 启动 Hono 与产品服务，加载 PolyQuota 前端，连接私有加密存储或已授权 broker，提供托盘与通知 |
| PolyQuota · 独立 Web | 开发、测试与联调 | 独立 Node 进程运行相同业务路由，可配合前端或显式演示模式 |
| GraphAgent · 独立 Web | 正式交付 | 无 Electron 环境下独立运行 Node 宿主，提供同源前端、Hono API 与 SSE；账号凭据仅经已授权 broker，未接入或断连时受限提示 |
| GraphAgent · Electron | 正式桌面交付 | 加载同一 GraphAgent 前端与 Hono 应用，支持系统私有加密存储或接入 broker，业务契约与 Web 保持一致 |
| Website · 纯静态站 | 产品官网交付 | 独立打包至 `apps/website/dist/`，零后端与零运行时依赖，支持 GitHub Pages / 任意静态托管 |

GraphAgent 的桌面端与独立 Web 默认共用同一个本机 profile；切换入口前先退出当前进程，并行运行时指定独立 profile。Web 侧共享目录与绑定规则见[Web 共享目录记忆](./graph-agent/design/web-shared-vault.md)。

**数据目录独占。** PolyQuota 与 GraphAgent 的 Electron、Node 宿主统一通过 `@astra-conductor/core/host/profile-lock` 的 `acquireProfileLock(directory)` 取得目录独占权。桌面端保留 Electron 单实例行为。两个产品都在探测、备份、升级或重置数据之前加锁，Node 还要在监听端口之前加锁。宿主跨初始化重试持锁，待业务操作结束、存储关闭后释放。PolyQuota 的独立服务仍禁止打开桌面产品目录。

Core 仅在该宿主子入口使用 `fs-native-extensions`，对同一目录的 `.astra-profile.lock` 取得非阻塞的操作系统独占文件锁。Windows 使用 `LockFileEx`，Linux 使用 `F_OFD_SETLK`，macOS 使用 `flock`。进程被强制结束时系统会释放锁，避免因残留 PID 或 PID 复用而无法启动。锁文件长期保留，运行期间删除或替换文件会破坏互斥。旧版的 `.runtime-owner.json` 和 `graphagent.lock` 不参与判定。升级前应退出旧版桌面和 Web 进程，新旧锁协议不能互相排斥。

**启动门控。** 两款产品的桌面与 Web 宿主采用窗口优先启动。Electron 在出窗前只执行单实例锁、profile 独占锁、CSP 与可热切换的协议处理器注册；Node/Web 先挂载启动门控并监听 HTTP 端口。代理配置、安全存储检测、业务库打开、broker 验签、数据版本探测与升级在窗口显示后异步执行，业务路由在运行时就绪后原子切换。

| 关注点 | 归属 |
| --- | --- |
| 升级编排、备份回滚、启动门控中间件、共享凭据升级 | `packages/core`（`src/startup/` 与 `src/providers/identity-migration.ts`），两产品共用 |
| 本产品业务库、设置与私有凭据的升级步骤 | 各产品 `src/server/startup/` 的升级器 |
| 首屏 Splash、升级进度、阻断与失败态 | `packages/shared-ui` 的 `StartupGate`；主题与首屏数据加载统一放在其 `prepare` 阶段 |
| 业务数据版本 | profile 外层 `data-version.json` 的 `businessDataVersion` 控制业务库整库升级；每条凭据的 `dataVersion` 控制凭据逐条升级 |

采用该形态的原因是首屏不再等待代理、SQLite 迁移与 broker 校验。对两产品的影响：业务接口在运行时激活前统一返回 503；需要升级而共享 broker 不可写、或本地数据版本高于当前客户端时，宿主拒绝升级并保持本地数据零改动，直至用户恢复写权限、切回内置存储（仅桌面端）或退出。设计见[窗口优先启动与启动门控架构](./projects/provider-identity/design.md#43-窗口优先启动与启动门控架构)。

## 4. 新功能落点与变更规则

1. **先决定功能归属**：新供应商与模型规则进 `core`，两产品复用的页面进 `shared-ui`，单产品业务进各自 `ui/` 或 `server/`，宿主差异留在 `platform/` 或凭据 SDK 平台子入口。
2. **单一契约来源**：同一操作仅在 `contract` 定义一次，由 Hono 与前端分别实现与消费；不为 Electron 新增绕开 Hono 的业务通道。
3. **变更边界先改本文**：新增 workspace 包、调整业务请求路径或交付形态时，先在本文说明理由及对两产品、两类宿主的影响。
4. **以正式入口验证一致性**：同一契约覆盖 Web HTTP 与 Electron 内部入口，分别校验 DTO、错误、SSE 失效与凭据后端约束。

## 5. 从当前仓库迁移

工作区已完成「两应用 + 四共享包」归位，下表保留旧路径到现行结构的对照，供查阅早期文档时定位。

| 迁移来源 | 现行落点与行为 |
| --- | --- |
| `polyquota-contract`、GraphAgent 原 `src/contract.ts` | `contract/common`、`contract/polyquota`、`contract/graph-agent` |
| `credential-host` | `credentials`（主入口协议 SDK，`/host/windows` 本机安装与连接） |
| `polyquota-ui`、GraphAgent 手写 renderer | 各产品 `apps/<product>/ui`，共享 `packages/shared-ui` 壳、公共页与 `/services` 传输 |
| PolyQuota 服务端与宿主平铺代码 | `src/server` 承载 Hono、用量与轮询；`src/platform` 承载 Electron、Node 与存储适配 |
| GraphAgent 原 Electron 最小导入壳 | `src/server` 组合公共 Hono 与产品服务；`src/platform/node` 与 `src/platform/electron` 提供同源服务 |
| 原各产品独立管理接口 | 统一 `/api/v1/providers`、认证/账号/凭据公共路径与 `/api/v1/events` |
| 旧内置供应商标识 `codex`、`glm`、`kimi`、`grok-build`、`claude`、`antigravity` / `gemini`、`github-copilot`、`opencode-go` | 规范 `providerId`：`openai`、`zai`、`moonshot`、`xai`、`anthropic`、`google`、`github`、`opencode`；`packages/core/src/providers/<providerId>/` 与之一一对应，存量数据由启动升级改写。见[迁移沿革 · 阶段 H](./common/core/provider/migration-history.md#阶段-h供应商标识归一与启动数据升级) |

### GraphAgent 业务数据库

GraphAgent 采用双根分离的数据边界（PolyQuota 不受影响，仍独占自身数据目录）：

- **Profile 根目录（`<graphAgentDataRoot>`）**：独占一座 `graph-agent.sqlite3`（保持 **v7**），保存账号展示与启停、自定义供应商、模型目录、统一模型配置、预置包与价卡；应用偏好由 `app-settings.json` 管理，用户数据目录指针由 `data-directory.json` 记录。私有加密凭据库或共享 broker 授权与业务数据库解耦并严格留在 `<graphAgentDataRoot>`，PolyQuota 忽略其不识别的自定义供应商。
- **用户可指定数据目录（`<userDataDir>`，规划中 · 分批交付）**：默认 `<graphAgentDataRoot>/data`，运行时可分步切换且不删除、不迁移旧目录文件；独立持有 `state.sqlite3`（**v1** 起步，按 `workspace_id` 隔离保存会话、消息、调用详情及后续执行/记忆运行态）、按会话隔离的 `objects/` 以及预留的 `memories/`、`skills/`、`prompts/`、`artifacts/`、`cache/`。

表结构与初始化约定见[GraphAgent 业务表结构](./graph-agent/design/business-database.md)与[消息持久化与双向协议翻译设计 §2](./graph-agent/design/message-persistence-and-translation.md#2-双根分离架构用户数据目录布局与-statesqlite3-v1-三表设计)，Core 与 UI 详细设计见[Core 详细设计](./common/core/provider/core-design.md)与[共用 UI 设计](./common/ui/design.md)。
