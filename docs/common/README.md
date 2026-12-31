# 共享资料

本目录维护 PolyQuota 与 GraphAgent 共同使用的功能、协议和 UI 设计。项目级包边界与运行形态以[项目架构](../architecture.md)为准。第三方项目研究放在 `exploration/`，跨前后端契约、Service 与传输协定放在 `contract/`，Core 业务按领域放在 `core/`，其中供应商平台位于 `core/provider/`。通用组件设计放在 `ui/`。文档选址、专项归档和事件追加规则见[文档入口与维护指引](../documentation-guide.md)。

## 第三方项目探索

- [OmniRoute 探索报告](./exploration/omniroute.md)
- [ZCode 供应商架构探索报告](./exploration/zcode.md)
- [DeepSeek Harness 供应商架构探索报告](./exploration/deepseek-harness.md)
- [Hermes Agent 供应商架构探索报告](./exploration/hermes-agent.md)
- [dots 设备连接实测报告](./exploration/dots.md)
- [阿里系平台接入探索报告：百炼、千问AI平台与 Qoder](./exploration/alibaba-qwen-platforms.md)
- [OmniRoute 用量页面参考图](./exploration/omniroute.png)

`references/` 下的仓库只作开发参考。协议实现按[源码依据与复用规则](./core/protocol-source-policy.md)核对来源，不引入参考仓库作为运行依赖。

## 前后端契约与公共传输

- [统一契约包设计](./contract/design.md)
- [公共 API、基础 DTO、错误与事件](./contract/common-api.md)
- [产品 Service、共享传输与 Hono 组合](./contract/service-composition.md)

产品专属契约分别见 [GraphAgent](../graph-agent/design/frontend-contract.md)与 [PolyQuota](../polyquota/frontend-contract.md)。公共接口归 `contract/common`，产品自己的模型配置或用量快照归对应产品子入口。

## 供应商平台

平台长期设计按主题维护在 `core/provider/` 根目录。新需求与重构在[全仓库专项索引](../projects/README.md)登记，涉及产品接入时共用同一份专项设计和实施计划。

- [主设计：供应商平台总体边界](./core/provider/design.md)
- [供应商接入清单与来源依据](./core/provider/provider-catalog.md)：按接入点查认证、用量、模型目录、推理协议、上游来源与实现文件
- [供应商接入、模型目录与请求映射](./core/provider/connections-and-models.md)
- [New API 中转站模板、站点目录与 Key 权限](./core/provider/new-api-template.md)
- [Core 功能详细设计](./core/provider/core-design.md)
- [API 协议族与端点实现](./core/provider/protocol-design.md)
- [请求策略与执行管道](./core/provider/request-pipeline.md)
- [模型目录、预置数据与迁移](./core/provider/model-structure.md)
- [模型报价、订阅权益与条件费率](./core/provider/model-pricing.md)
- [参考取舍与 A–G 迁移沿革](./core/provider/migration-history.md)

需求专项：

- [供应商平台与双产品 UI 三阶段](../projects/provider-ui-three-phase/design.md)（已交付）：[设计沉淀索引](../projects/provider-ui-three-phase/design.md) · [实施方案](../projects/provider-ui-three-phase/implementation-plan.md) · [阶段一交付结果](../projects/provider-ui-three-phase/stage-one-implementation.md)
- 2026-11 供应商请求策略拆分与命名重构（已归档） · [专项设计与出站契约](../projects/provider-policy-refactor/design.md) · [实施方案](../projects/provider-policy-refactor/implementation-plan.md)
- [阿里云百炼与千问AI平台接入](./core/provider/alibaba-qwen/design.md)（第一批 API Key 推理已交付；第二批订阅用量个人版已交付，团队版待实施） · [实施方案](./core/provider/alibaba-qwen/implementation-plan.md)
- [Kimi Code 与 Moonshot 开放平台接入](./core/provider/moonshot-kimi/design.md)：[绑定设计](./core/provider/moonshot-kimi/design.md) · [实施方案](./core/provider/moonshot-kimi/implementation-plan.md)
- [模型类型前置与选项治理](../projects/model-type-governance/design.md)（进行中）：[类型与选项适用设计](../projects/model-type-governance/design.md) · [实施方案](../projects/model-type-governance/implementation-plan.md)
- [模型目录适配：目录发现解耦、单份聚合目录、模型级统一配置与 OpenRouter 接入](../projects/model-catalog-adaptation/design.md)（已交付）：[目录与端点设计](../projects/model-catalog-adaptation/design.md) · [实施方案](../projects/model-catalog-adaptation/implementation-plan.md)
- [协议特性与模型目录扩展：中转站 Key 权限过滤、目录分支清理与非聊天协议扩展](../projects/protocol-catalog-expansion/design.md)（第一批已完成，第二批待实施）：[专项设计](../projects/protocol-catalog-expansion/design.md) · [实施方案](../projects/protocol-catalog-expansion/implementation-plan.md)
- [供应商标识重构、图标分层与启动数据升级](../projects/provider-identity/design.md)：[设计](../projects/provider-identity/design.md) · [实施方案](../projects/provider-identity/implementation-plan.md)

## 凭据共享

- [凭据共享设计](./core/credential-sharing/design.md)
- [凭据导出、导入与本端迁移状态机](./core/credential-sharing/state-machine.md)
- [凭据共享两阶段实施方案](./core/credential-sharing/implementation-plan.md)
- [Credential Broker A1/A2 实施详细设计](./core/credential-sharing/broker-a1-a2-detailed-design.md)
- [A3—A5 本地安装与 PolyQuota 导出侧实施](./core/credential-sharing/a3-a5-export-implementation.md)
- [A6—A8 GraphAgent 导入、统一共享与返回内置](./core/credential-sharing/a6-a8-sharing-implementation.md)
- [B1 凭据 SDK 与 Windows 宿主合包](./core/credential-sharing/b1-credentials-package-implementation.md)
- [凭据共享恢复交付结果](./core/credential-sharing/cancelled-export-recovery.md)

## 服务模式

- [内置 Web 服务模式设计](./core/service-mode/design.md)
- [内置 Web 服务模式实施结果](./core/service-mode/implementation-plan.md)
- [Service mode 开发与分侧验证](./core/service-mode/development.md)
- [Service mode 验收记录与用例矩阵](./core/service-mode/acceptance.md)

## 供应商抽取、排查与专项重构

- [OmniRoute 手工抽取基线](./core/omniroute-manual-extraction-baseline.md)
- [协议实现的源码依据与复用规则](./core/protocol-source-policy.md)（适用于所有供应商）
- [OmniRoute 同步工具原方案](../projects/omniroute-sync-tool/design.md)（已搁置，依赖裁剪和版本修正尚无法统一抽取，工具目录已移除）
- [2026-10 供应商档位漂移与包结构排查](../projects/2026-10-drift-review/README.md)（已结束的评审）
- [供应商档位变动日志](../logs/tier-drift-log/README.md)（持续维护）：只记录接入发布后的上游档位漂移与变动

供应商接入与标识类专项见上文「供应商平台 · 需求专项」。

各实施记录中的包名对应当时的工作区，当前目录与迁移目标见[架构迁移对照](../architecture.md#5-从当前仓库迁移)。

## 前端重构与通用 UI

- [共用 UI 组件与项目结构详细设计](./ui/design.md)
- [配色规范、深浅模式与主题系统设计](./ui/theme/design.md)
- [配色规范与主题系统实施方案](./ui/theme/implementation-plan.md)

## 产品族图标

- [PolyQuota / GraphAgent 图标设计](./icon-design/README.md)
- [产品族图标最终稿](./icon-design/product-family-review.svg)
