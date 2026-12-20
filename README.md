# AstraConductor

AstraConductor 是面向本地与多设备 AI 工作流的开源产品族，包含两款独立交付的产品及两者共用的多供应商、模型与安全凭据底座：

- **PolyQuota**：常驻系统托盘的本地 LLM 订阅用量聚合与低额度预警工具，以 Windows 桌面端为首要形态。
- **GraphAgent**：以自由执行图为核心的多智能体协作平台与模型工作台，提供独立 Web 服务与 Electron 桌面端。

---

## PolyQuota（已实现）

![PolyQuota 用量概览（VS Code Dark 2026 主题）](./docs/polyquota/screenshots/usage-vscode-dark-2026.png)

> **VS Code Dark 2026** 主题下的多订阅用量聚合界面示例

PolyQuota 聚焦「添加账号 → 定时轮询 → 统一展示 → 低额度提醒」的轻量桌面闭环，不代理模型请求、不回写官方 CLI 凭据：

- **多订阅统一聚合**：支持 Claude Code、OpenAI Codex、Antigravity、智谱 GLM 等主流订阅服务，支持同供应商多账号与独立启停。
- **多种原生接入方式**：支持 OAuth、设备码、API Key 以及常见官方 CLI 凭据的只读导入，不修改本地原有配置。
- **直观配额与状态联动**：按短周期、周/月窗口或模型分组呈现剩余额度与重置倒计时，页头双环汇总综合剩余度；支持多家订阅重置卡的查询与确认使用，系统托盘与 Windows 任务栏进度实时联动。
- **分级低额度提醒**：剩余量降至 20% 与 5% 时触发两级系统通知，同一重置周期自动去重。
- **轻量易用与安全落盘**：自动跟随环境与系统代理且切换无需重启；内置多套浅/深色主题；采用与 GraphAgent 一致的逐账号加密落盘与全程脱敏机制。

---

## GraphAgent

GraphAgent 致力于突破传统「单主控 + 固定流水线」的智能体编排限制，**完全放开 Subagent 与协作拓扑**——从一个目标出发，任意获准智能体均可按需自由派生、委托、讨论与评审，最终形成一张实时可观察、可干预、可恢复的执行图。

![GraphAgent 概念效果图（仅供参考）](./docs/graph-agent/prototypes/任务效果图.png)

> 多智能体执行图与可视化工作台的概念效果图，**仅供参考**，真实产品功能、UI 交互请以实际为准。

### 现阶段重点已实现特性

#### 1. 安全性：多层加密、严格脱敏与 Broker 强鉴权隔离

- **全程加密与脱敏，阻止 Agent 无意识读取**：私有模式下凭据经系统安全存储逐账号加密落盘，不以明文文件或环境变量暴露；业务库与凭据库物理隔离，界面、接口与日志全程脱敏，原始凭据仅在服务端请求作用域内短暂驻留并随断连或切换立即清空。**在真实开发与调试中，这套加密与脱敏机制已多次阻止 Coding Agent 对凭据与账号信息的无意识读取，直接避免了密钥和令牌泄露。**
- **独立 Broker 的复杂鉴权与锁定防护**：共享与独立 Web 模式依托独立发布、应用内验签安装的 [Astra Credential Broker](https://github.com/SwingCosmic/astra-credential-broker/releases) 托管凭据，采用强认证加密存储、无开放 HTTP 端口，仅通过本机受限命名管道通信，并叠加双向握手鉴权、系统级独占锁与锁定态保护。相比将凭据明文存放在本地目录的常见工具，**外部木马即便落入同机环境，也需要窃取系统安全凭据并完整打通 Broker 的复杂鉴权通信与锁定机制才能读取数据，窃取难度远超大部分 Harness 工具。**

#### 2. 全面的模型管理：多账号/多协议覆盖继承与请求级完全掌控

- **多维度自定义配置与覆盖继承**：面向多账号、多供应商与多原生协议场景，提供账号级聚合目录与「预置默认 → 模型共享层 → 单端点 / 单账号覆盖」的继承体系。同一模型既可复用基础配置，又能按协议端点或账号精细覆写能力事实、调用参数与价卡。
- **原生 New API 中转站支持**：内置 New API 中转站模板，按站址自动装配多协议端点；支持接入前匿名浏览站点公开模型与挂牌报价、按 Key 发现可用模型与端点、一键查询用量，以及通过个人访问令牌直接选用站点 Key。
- **完全掌控模型请求细节**：支持自定义供应商与灵活的请求规则配置，涵盖全局及单模型级的请求头与请求体定制、上游模型映射、思考与推理强度控制；配合版本化预置包更新与回滚、发送前出站请求预览以及原生多协议流式试聊与费用试算，让每一次模型调用都清晰可控。

#### 3. Web 与 Electron 同源交付及跨产品凭据协同

- **一套代码双端运行**：同一套前端与业务服务同时交付 Electron 桌面端与独立 Node/Web 服务，内置多套浅/深色主题并自动同步偏好。
- **与 PolyQuota 安全共享凭据**：两款产品默认各自使用独立加密私有库；需要协同时可在应用内一键验签安装 Broker，实现跨产品加密导入导出、共享切换与可控切回私有存储，业务数据库始终严格隔离。

### 多智能体协作引擎（设计中）

> 以下聚焦 GraphAgent 区别于传统 Agent Harness 的核心设计亮点与产品理念，详细方案与演进路线见 [GraphAgent 功能设计总览](./docs/graph-agent/design/README.md) 与 [分阶段实施计划](./docs/graph-agent/plan.md)。

#### 1. 无限制子智能体派发、任务发布与正式验收

- **打破层级与流水线限制**：不再局限于「单主控 + 固定角色流水线」，任意获准智能体都可按需自由派生多层子智能体，支持多上游并发汇合与依赖驱动的自动分叉；返工与评审自动展开为可控的新轮次，整张协作拓扑始终清晰有序。
- **像真实团队一样发布与验收任务**：派单不是盲目塞给子 Agent 一段提示词，而是完整的任务协商流程——支持邀约、接单、说明理由拒单、排队、转包、多候选竞争与独立评审；任务是否完成由可核验的正式交付物决定，而非模型最后一句文本。

#### 2. 职位模板与持久化员工实例

- **岗位契约与运行实体分离**：「职位模板」固化岗位职责、能力边界、用模策略与委托权限，版本演进不会破坏正在进行的任务；由模板派生的「员工实例」拥有独立身份、收件箱与私有记忆，可在多个任务间持续积累项目经验。
- **常驻主力与弹性扩容混编**：既支持围绕工作区长期留存记忆的持久化员工，也支持在批量任务爆发时按需拉起、交付后自动交接释放的临时员工，并结合任务亲和与评审隔离策略智能选派。

#### 3. 全程可监控、可追溯、可暂停还原

- **实时可视化监控与完整追溯**：在执行图工作台中直观查看每个节点的负责员工、当前进度、阻塞原因、预算占用与产物血缘，每一次派单、工具执行、产物修订与费用消耗均可回溯核对。
- **随时介入、挂起临时会话与安全还原**：任务进行中可随时追加/修订需求、增派或更换负责人，也可像在 IM 中一样直接私聊或群聊任意工作中的子智能体；支持一键**挂起正在执行的节点**并开启独立临时会话处理异常，同时保留终端与浏览器现场、不打扰父节点，确认后再校验恢复；进程异常退出后可通过检查点安全还原，防止重复触发不可逆操作。

#### 4. 外部 Agent 协作与跨设备派发

- **外部 Coding Agent 双向集成**：通过统一适配层将 Codex、Claude Code 等外部 Harness 纳入执行图，按明确的工作区路径、工具边界与预算派发执行，产物经本地重新核验后再进入验收；同时也支持外部工具反向接入调用 GraphAgent。
- **标准 A2A 协议双向互操作**：既可将内部职位模板或员工池对外发布为标准 A2A 服务供外部调用，也可导入第三方 A2A 智能体，在本地预算、授权与产物验收边界内与内部员工协同工作。
- **跨设备自主派发**：同一工作区可将多台经授权的个人设备注册为自主 Worker 并行分担任务，各设备的文件与仓库权限严格隔离，通过租约与校验通道保障断线重连后的可靠执行与产物回传。

#### 5. 预算治理、安全策略门与可演进记忆

- **层级预算树与自动收尾**：在目标到子任务的各级节点间建立原子预留的预算边界，临近上限或配额吃紧时自动停止新分叉、收尾并沉淀检查点；按任务用途自动分流不同档位模型，平衡效果、隐私与成本。
- **全链路拦截器与策略门**：在派单、消息、模型外发、工具调用与产物发布等关键节点挂载规则或语义审查，用于阻断高危命令、防止敏感数据泄露或触发人工审批，让高自由度协作始终处于可控护栏内。
- **可读记忆、技能包与「做梦」自我优化**：长期记忆与版本化技能包以透明可编辑的本地目录沉淀；单任务结束后自动做短期复盘整理，系统空闲时再以独立客观上下文进行跨任务「做梦」反思，去重合并技能、修正矛盾记忆并保留可回滚记录。

---

## 架构概览与当前进度

### 产品族与凭据架构

```mermaid
flowchart TB
  subgraph Products["独立产品（独立运行身份与业务数据库）"]
    GA["GraphAgent<br/>Web / Electron · 多智能体协作与模型工作台"]
    PQ["PolyQuota<br/>Electron 托盘 · 订阅用量聚合与预警"]
  end

  subgraph Shared["共享底座（@astra-conductor/*）"]
    CORE["多供应商接入 · 模型目录与原生协议 · 共用 UI"]
  end

  subgraph Vault["凭据存储（按产品按需选择）"]
    LOCAL["本端私有加密存储"]
    BROKER["Astra Credential Broker<br/>跨产品共享加密凭据库"]
  end

  GA --> CORE
  PQ --> CORE
  CORE --> LOCAL
  CORE --> BROKER
```

### GraphAgent 多智能体引擎架构（设计中）

```mermaid
flowchart LR
  U["用户目标 / 群聊与私聊"] --> G["自由执行图<br/>DAG 调度 · 派单协商 · 预算树"]
  G --> P["职位模板与员工池<br/>持久实例 / 临时扩容"]
  P --> I["拦截器与策略门<br/>规则 + 语义审查"]
  I --> E1["本地工具集 & MCP<br/>文件 · 终端 · Git · 网页 · 浏览器"]
  I --> E2["跨设备自主 Worker<br/>能力探测 · 租约 · 产物传输"]
  I --> E3["外部 Harness 与 A2A<br/>Codex / Claude Code CLI · AgentCard"]
  G --> M["分层记忆与技能包<br/>Recap 短期整理 · Dreaming 做梦优化"]
```

### 当前进度总览

| 模块                     | 状态   | 概览                                                                   |
| ------------------------ | ------ | ---------------------------------------------------------------------- |
| 共享供应商与加密凭据底座 | 已实现 | 多供应商接入、全程脱敏、双向凭据导入导出、独立 Broker 强鉴权共享与切换 |
| PolyQuota 桌面端         | 已实现 | 多账号订阅配额实时聚合、重置卡使用、多主题切换、托盘与任务栏分级预警   |
| GraphAgent 基础工作台    | 已实现 | Web / Electron 同源交付、高强度凭据防护、全面模型管理与原生多协议试聊  |
| GraphAgent 多智能体引擎  | 设计中 | 自由执行图、持久员工、类 IM 协作、预算治理、跨设备派发、开放生态与记忆 |

---

## 快速开始与安装

### Linux 桌面安装

在 glibc x64 或 arm64 桌面环境中按下方源码步骤安装依赖，使用本机架构的 Node.js。编译 SQLite 原生模块需要 Python 3、make 和 C++ 编译器。运行 `pnpm package:polyquota` 或 `pnpm package:graph-agent` 后，在对应应用的 `release/` 目录生成 .deb 和 AppImage。若桌面环境没有托盘，重新启动 PolyQuota 可唤回隐藏的窗口。

在 Debian / Ubuntu 上调试时，可以只构建两个 .deb 包。在仓库根目录执行以下命令，按当前源码版本和系统架构安装。

```bash
pnpm package:deb
arch=$(dpkg --print-architecture)
pq=$(node -p "require('./apps/polyquota/package.json').version")
ga=$(node -p "require('./apps/graph-agent/package.json').version")
sudo apt install "./apps/polyquota/release/PolyQuota-$pq-$arch.deb" \
  "./apps/graph-agent/release/GraphAgent-$ga-$arch.deb"
```

安装后可分别在终端运行 `polyquota --enable-logging` 和 `graph-agent --enable-logging`。调试前先退出已有实例，确保新进程使用本次启动参数。

- 请使用普通用户登录图形桌面并解锁系统钥匙环。私有凭据需要 Electron 可用的系统加密后端。
- 开启跨产品共享还需 D-Bus 会话、提供默认钥匙环的 Secret Service 和 `/usr/bin/secret-tool`（Debian / Ubuntu 可安装 `libsecret-tools`）。优先使用桌面会话提供的 `XDG_RUNTIME_DIR`，确保该目录归当前用户所有且权限为 `0700`。
- 在「凭据管理」中安装 [Broker 0.3.2](https://github.com/SwingCosmic/astra-credential-broker/releases/tag/v0.3.2) 或兼容的 Linux 版本。两个客户端共用组件，分别授权。无需另装 .NET。详见 [Broker Linux 说明](https://github.com/SwingCosmic/astra-credential-broker/blob/v0.3.2/docs/linux.md)。

### Windows x64 桌面安装

| 产品             | 打包命令                   | 默认安装包产物                                            |
| ---------------- | -------------------------- | --------------------------------------------------------- |
| PolyQuota 0.7.1  | `pnpm package:polyquota`   | `apps/polyquota/release/PolyQuota-0.7.1-setup-x64.exe`    |
| GraphAgent 0.3.4 | `pnpm package:graph-agent` | `apps/graph-agent/release/GraphAgent-0.3.4-setup-x64.exe` |

使用 GraphAgent 独立 Web 入口时，先在桌面端完成共享凭据接入并退出桌面端，再启动 Web 服务即可复用同一 Profile 的已授权共享凭据，详见 [GraphAgent 运行说明](./apps/graph-agent/README.md)。

### 从源码运行

需要 **Node.js 22.24.0 及以上的 22.x 版本或 Node.js 24+** 与 **pnpm 10**。

```bash
# 1. 拉取必需参考子模块（仅协议基线校验需要）
git submodule update --init references/omniroute

# 2. 安装依赖
pnpm install

# 3. 启动开发环境
pnpm dev:polyquota         # 启动 PolyQuota 桌面端
pnpm dev:graph-agent       # 启动 GraphAgent 桌面端
pnpm start:graph-agent:web # 启动 GraphAgent 正式 Web 服务（需先执行 pnpm build）

# 4. 构建与检查
pnpm build
pnpm typecheck
pnpm test
```

---

## 文档导航

- [文档总览](./docs/README.md) · [项目架构与边界](./docs/architecture.md)
- **GraphAgent**：[产品入口](./docs/graph-agent/README.md) · [概念设计](./docs/graph-agent/concept-design.md) · [六层功能模块设计](./docs/graph-agent/design/README.md) · [跨设备任务派发设计](./docs/graph-agent/design/cross-device-dispatch-design.md) · [分阶段路线图](./docs/graph-agent/plan.md) · [运行说明](./apps/graph-agent/README.md)
- **PolyQuota**：[产品入口](./docs/polyquota/README.md) · [设计说明](./docs/polyquota/design.md)
- **共享底座**：[共享文档目录](./docs/common/README.md) · [供应商平台设计](./docs/common/core/provider/design.md) · [凭据共享设计](./docs/common/core/credential-sharing/design.md)
