# AstraConductor 文档总览

新增或修改文档前，先读[文档入口与维护指引](./documentation-guide.md)，按职责找到长期设计、实施专项、已归档专项或变动日志。

[项目架构](./architecture.md)是包与依赖结构、Web/Electron 业务请求路径和产品启动形式的权威入口。新增包、修改业务通信或调整交付形态时先在该文档说明变更。

查规则时从公共领域或产品长期设计进入。开展一次需求、重构或迁移时从[全仓库专项索引](./projects/README.md)进入。新专项统一放在 `docs/projects/<topic>/`，按[用户故事组织阶段与验收](./documentation-guide.md#4-按用户故事组织实施与验收)。同一交付目标跨 Core、Contract 和产品时共用一份计划。

- [PolyQuota](./polyquota/README.md)：当前桌面用量聚合产品的设计、计划与运行机制。
- [GraphAgent](./graph-agent/README.md)：产品启动入口，包含概念、功能模块设计、参考源码映射与分阶段验收计划。
- [供应商档位变动日志](./logs/tier-drift-log/README.md)按日期查阅接入发布后的上游变化、当时判断和处理结果。
- [共享资料](./common/README.md)：按第三方项目探索、前后端契约与传输、Core 专项、前端重构与共用 UI、产品族图标分类查找。

公共设计维护可独立解释的共享规则，产品设计维护完整业务流程及各自的使用约束。产品文档不得把另一产品的结构视为默认实现。原有专项在迁移前沿用原路径，仍可从各产品和共享资料索引查找。
