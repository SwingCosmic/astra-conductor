# GraphAgent

GraphAgent 是以自由执行图（Execution Graph）为核心的多智能体协作产品，提供独立 Node/Web 与 Electron 桌面两种交付形态，共享同一套 Vue 前端与 Hono 业务服务。包边界、通信路径与交付约束以[项目架构](../architecture.md)为准。

从[产品路线图](./roadmap.md)查交付目标，从[全仓库专项索引](../projects/README.md)查跨专项依赖和待承接事项。新专项按[编写指引](../documentation-guide.md)统一建在 `docs/projects/`。

## 核心设计文档

- [概念设计](./concept-design.md)：产品整体构想、核心特色与范围界定（首页 2.5D 办公室仅作概念宣传，不进入实施排期）。
- [功能模块设计总览](./design/README.md)：领域对象、核心模块结构、模式与环境边界、提示词系统、运行主路径、跨模块不变量及工具/跨设备入口。
- [跨设备任务派发设计](./design/cross-device-dispatch-design.md)：多设备自主 Worker 注册、独立授权、资源绑定、租约与跨设备产物交付。
- [Swarm 集群派发优化设计](./design/swarm-dispatch-optimization.md)：`Work + Swarm` 按需子模式的批量分片、`fresh`/`fork`、并发泳道、Worktree 隔离与写入范围治理、临时群聊沟通与子群拆分、Kanban 任务卡片与公告视图、无轮询汇聚与停滞检测。
- [产品路线图](./roadmap.md)：从基础私聊推进到 Chat 同轮处理和标准 Work，再接入职位模板、员工群聊与本机派发。
- [参考源码映射](./reference-code-map.md)：上游研究项目入口与采用边界。

## 基础工作台与数据设计

- [GraphAgent SQLite 业务表结构](./design/business-database.md)：Profile 业务库 `graph-agent.sqlite3`（v7，账号、自定义供应商与模型配置）、凭据隔离边界，以及用户可指定数据目录 `<userDataDir>/state.sqlite3`（v1）的双根分工。
- [前端服务契约](./design/frontend-contract.md)：`IGraphAgentService`、模型配置 DTO、会话与数据目录命令及事件约定。
- [原生协议透明代理设计](./design/native-proxy.md)持续维护产品入口与运行规则。已完成的原生代理重构[专项设计](../projects/native-proxy-refactor/design.md)记录一阶段修改前的调用链与完成后的最终结构，[实施方案](../projects/native-proxy-refactor/implementation-plan.md)维护迁移步骤、验收清单与实施记录。
- [消息持久化与双向协议翻译设计](./design/message-persistence-and-translation.md)：保留原生透明代理并与上层双向协议翻译解耦、双根分离与 Hermes 风格用户可指定数据目录（`<userDataDir>/state.sqlite3` v1 三表 + `objects/`/`memories/`/`skills/`/`prompts/`，零删除零迁移分步切换）、按内容类型外置对象库、归档宽限期与不可逆清理守卫、会话列表运行/未读状态、Token 用量归一化及前端断连容错内置 IM 契约（核心消息链路已验收，其余批次待实施）。
- [Web 共享目录记忆](./design/web-shared-vault.md)：独立 Web 入口复用已授权共享凭据库的绑定与解析规则。
- [模型配置 UI 专题](../projects/model-configuration/design.md) · [UI 交互优化设计](../projects/interaction-refinement/design.md) · [对话消息展示与工具步骤交互优化](../projects/chat-message-presentation/design.md) · [预置模型族图标与展示回退设计](../projects/model-family-icons/design.md)
- [服务端工具调用](../common/core/provider/model-structure.md#服务端工具调用)支持按模型配置内置工具、标准名映射及适用协议。[供应商预置](../../apps/graph-agent/resources/presets/provider/README.md)、配置预览和单轮 Chat 已交付，详见[专项实施方案](../projects/server-tool-calling/implementation-plan.md#tools-4)。
- [模型目录适配设计](../projects/model-catalog-adaptation/design.md)：目录发现解耦、单份聚合目录、模型级统一配置、OpenRouter 接入及匹配填充与预置数据弹框（已交付）· [实施方案](../projects/model-catalog-adaptation/implementation-plan.md)。
- [正式 Chat 模式升级与输入区选型](../projects/test-chat-selection/design.md)已交付单轮文本对话、宿主环境快照和输入区选型。全局测试绑定退役与 v7 迁移见[实施方案](../projects/test-chat-selection/implementation-plan.md)。
- [正式聊天页、三段式主侧栏与会话用量设计](../projects/chat-page-and-sidebar/design.md)（[需求清单](../projects/chat-page-and-sidebar/requirements.md)）：已交付 `ChatPage.vue` / `components/chat/` 转正与三段式 Harness 主侧栏；追加输入区上下文占用 Mini 环形图、压缩次数及会话累计 Token/报价花费 Popover 设计 · [实施方案](../projects/chat-page-and-sidebar/implementation-plan.md)。
- [提示词系统实施方案](../projects/prompt-system/implementation-plan.md)已完成内置资源包、组合框架与 Chat 的环境和工具指导，逐步组合上下文与标准 Work 待接入。
- [消息持久化与双向协议翻译实施方案](../projects/message-persistence-and-translation/implementation-plan.md)分五批交付，首批已验收，满足 Agent Loop 的前置条件。
- [Agent Loop 导读](../projects/agent-loop/README.md)用一次混合工具响应串起消息、工具和提示词的交接。第一批从[宿主执行框架](../projects/agent-loop/implementation-plan.md#loop-11)开始，配套[核心文件工具专项](../projects/core-file-tools/implementation-plan.md)交付最小本地文件工具完成真实闭环验证，第二批接入标准 Work。
- [运行与配置说明](../../apps/graph-agent/README.md)：Web 与桌面端启动命令、Profile 与环境变量说明。

## 共用底座与研究资料

- [供应商平台总体设计](../common/core/provider/design.md)：共用的供应商接入、模型目录、协议路由与能力边界。
- [凭据共享设计](../common/core/credential-sharing/design.md)：私有加密存储与独立 Broker 共享迁移机制。
- [共用 UI 设计](../common/ui/design.md)：供应商接入页与凭据管理页的共用组件约定。
- [dots 设备连接实测报告](../common/exploration/dots.md)：跨设备连接的观察、限制与适配边界。
- [产品族图标设计](../common/icon-design/README.md)
