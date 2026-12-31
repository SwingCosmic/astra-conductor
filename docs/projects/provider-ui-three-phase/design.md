# 供应商平台与双产品 UI 三阶段 · 设计沉淀索引

本需求按阶段一（项目结构调整与 UI 抽离）→ 2A（连接、模型配置与单轮测试）→ 2B（模型配置改版与计费）→ 测试对话与协议重构 → 阶段三（规则编辑与双产品联调）的顺序交付，已全部完成。实施时的设计随各阶段沉淀为平台现状设计，由下列文档按主题维护，本文不复制其内容：

| 主题 | 设计文档 |
| --- | --- |
| 平台总体边界、标识规则与内置供应商目录 | [供应商平台总体设计](../../common/core/provider/design.md) |
| Core 注册、认证、连接记录、目录缓存、字段合并与请求编译 | [供应商平台 Core 功能详细设计](../../common/core/provider/core-design.md) |
| 连接、协议族绑定、模型目录与请求映射场景 | [供应商接入、模型目录与双产品共用界面](../../common/core/provider/connections-and-models.md) |
| 协议族、明细端点、推理端口与原生试聊代理 | [供应商协议、模型与推理端口详细设计](../../common/core/provider/protocol-design.md) |
| 预置数据包结构、字段继承与家族证据 | [模型目录、预置数据与迁移](../../common/core/provider/model-structure.md) |
| 价卡结构、条件费率与试算 | [模型报价、订阅权益与条件费率](../../common/core/provider/model-pricing.md) |
| New API 中转站模板 | [New API 中转站模板](../../common/core/provider/new-api-template.md) |
| 请求策略分派与 4 步管道（阶段三之后的策略拆分专项） | [请求策略与执行管道](../../common/core/provider/request-pipeline.md) |
| 供应商标识归一、图标分层与启动数据升级 | [供应商标识重构设计](../provider-identity/design.md) |

## 后续调整的边界

- 实施与验收归档在 [implementation-plan.md](./implementation-plan.md) 与[阶段一交付结果](./stage-one-implementation.md)。验收条目保持交付当时的状态，不随后续需求改写；架构调整改变当时约定时，由新专项的设计文档注明替代关系。
- 平台行为的现状以主题文档为准。新需求修改平台行为时，在对应主题文档更新，并在新需求自己的专项目录记录设计与实施。
