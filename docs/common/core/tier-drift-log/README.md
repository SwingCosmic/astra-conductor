# 供应商档位变动日志

本目录只记录供应商接入发布后的上游档位漂移与变动。首次接入的档位、倍率与来源写入供应商声明和专项设计，由[接入清单](../provider/provider-catalog.md)索引。

按时间顺序记录档位串改名、新增档位、停报档位、倍率依据修正，以及目录与界面的相应处置。每条事件独立成文，文件名为日期 + 供应商，索引按时间顺序排列。

[2026-10 档位漂移排查](../2026-10-drift-review/README.md)是目录现状的基线评审：档位匹配求值顺序、legacy 配对约定与目录校验规则在该轮确定。后续符合上述范围的事件记录在本日志，评审文档保留当时的结论。

## 索引

| 日期 | 供应商 | 事件 | 条目 |
| --- | --- | --- | --- |
| 2026-10-15 | Grok | Premium 档上报内部串 `GrokPro`（2026-11-17 账号确认） | [2026-10-15-grok.md](./2026-10-15-grok.md) |
| 2026-12-16 | Grok | Plus 档上报内部串 `SuperGrokLite`，卡片未识别；12-17 追加免费态并入 Free 档 | [2026-12-16-grok.md](./2026-12-16-grok.md) |
| 2026-12-17 | Kimi Code | 旧档账号 `/usages` 停报会员等级；旧档倍率按价格阶梯回填 | [2026-12-17-kimicode.md](./2026-12-17-kimicode.md) |
| 2026-12-18 | Antigravity | `Antigravity Starter Quota` 长名确认为入门带标签（Free / AI Plus / 无席位 Workspace 共用）；Plus 并入 Free 同带；新增 Pro trial 防御条目 | [2026-12-18-antigravity.md](./2026-12-18-antigravity.md) |
| 2026-12-18 | Claude Code | 新 Pro 账号上报内部串 `default_claude_ai`（rateLimitTier 命名族），键归 pro；官方改名 Max / Ultra，裸 `max` 归 5x | [2026-12-18-claudecode.md](./2026-12-18-claudecode.md) |

## 记录约定

- 文件名 `YYYY-MM-DD-<offering 简称>.md`：日期加产品 offeringId 的简称（`grok` / `kimicode`），不用 providerId（`xai` / `moonshot`）；不概括事件内容——事件会随样本与处置演进，正文承担叙述，避免文件名与内容偏差。
- 同一事件的后续确认与处置补进原条目（标注追加日期），不另开新档；同一供应商不同日期的事件按日期另开新档。
- 条目分节：现象（上游实际返回与对产品的影响）、官方口径（公开来源，附链接）、处置（目录 / 叶子 / 界面的具体变更）、遗留事项、引用（相关代码与文档位置）。
- 档位的当前实现状态以 `packages/core/src/providers/` 下各 descriptor 为准（代码即现状）；[2026-10 基线评审](../2026-10-drift-review/README.md)目录在完成后整体冻结、不再修改，本日志按事件记录发布后的上游变化。
