# PolyQuota

PolyQuota 在桌面汇总多账号订阅配额，提供分级预警、重置机会与额外余额管理。正式交付 Electron，独立 Node/Web 入口复用同一套前端与业务 API，供开发和测试使用。产品启动形态、包依赖和页面归属以[项目架构](../architecture.md)为准。

## 使用与介绍

- [产品功能概览](../../README.md#polyquota已实现) · [套餐识别反馈与新供应商建议](./feedback.md)
- [Windows 桌面安装与共享凭据组件下载](../../README.md#windows-x64-桌面安装)

## 产品与实现

- [设计说明](./design.md)
- [前端服务契约与公开投影](./frontend-contract.md)
- 额外额度与重置机会 · [专项设计](../projects/usage-credits/design.md) · [实施方案](../projects/usage-credits/implementation-plan.md)
- 通用用量分析与订阅重新授权 · [专项设计](../projects/usage-analytics/design.md) · [实施方案](../projects/usage-analytics/implementation-plan.md)，覆盖卡片详情、跨供应商多图表契约与千问个人版首批接入
- [实施计划](./plan.md)
- [运行流程与通信机制现状报告](./runtime-and-communication-review.md)
- [认证服务抽取设计](../projects/auth-service-extraction/design.md)
- [产品信息与运行时图标设计](../projects/polyquota-product-identity-and-runtime-icon/design.md) · [实施方案](../projects/polyquota-product-identity-and-runtime-icon/implementation-plan.md)
- [共享 Core 与协议资料](../common/README.md)
- [共用产品族图标](../common/icon-design/README.md)
