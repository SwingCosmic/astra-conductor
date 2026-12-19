# AstraConductor 文档总览

新增或修改文档前，先读[文档入口与维护指引](./documentation-guide.md)，按职责找到长期设计、实施专项、已归档专项或变动日志。

[项目架构](./architecture.md)是包与依赖结构、Web/Electron 业务请求路径和产品启动形式的权威入口。新增包、修改业务通信或调整交付形态时先在该文档说明变更。其余文档按产品与共享能力维护。

- [PolyQuota](./polyquota/README.md)：当前桌面用量聚合产品的设计、计划与运行机制。
- [GraphAgent](./graph-agent/README.md)：产品启动入口，包含概念、功能模块设计、参考源码映射与分阶段验收计划。
- [共享资料](./common/README.md)：按第三方项目探索、前后端契约与传输、Core 专项、前端重构与共用 UI、产品族图标分类查找。

产品文档不得把另一产品的结构视为默认实现。只有同时约束两个产品或直接对应 `packages/core` 的材料才进入 `common`。
