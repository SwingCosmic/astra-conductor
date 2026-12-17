# Kimi Code：旧档账号停报会员等级；旧档倍率按价格阶梯回填

- 日期：2026-12-17
- 供应商：Kimi Code（`kimi-code-cn` / `kimi-code-global`，device-code 登录）

## 现象

旧订阅（tempo 档，如 Allegretto）账号的 `/usages` 停报会员等级（`user.membership.level` 缺失或为 `LEVEL_UNSPECIFIED`），额度窗口仍在。三层各自语义正确的空值处理叠加，卡片档位标签整体消失、聚合倍率静默落默认 5x：

1. 叶子按 vendor 既定语义把无等级归"无档位"（service-name 回退一并丢弃）；
2. 适配器对"无等级但有窗口"放行空 `plan`（无等级也无窗口归 free）；
3. UI 对空 `plan` 不渲染标签。

## 官方口径

[会员文档](https://www.kimi.com/code/docs/kimi-code/membership.html)：旧档（Andante / Moderato / Allegretto 等）不受 2026-12 新会员体系影响，档位名与额度规则保持原样——等级在服务端仍存在，停报原因待真实响应样本（字段搬迁与枚举改值均有可能；叶子 `unrecognizedKeys` 只看顶层键，`user.membership` 内部改名不会报错）。上游 omniroute 参考仓库与本地 curated 副本读取同一字段，无新形态处理。

## 处置

- 界面：新增 `isMissingPlan`（有窗口但无档位 → 占位标签"无档位?"，与未识别共用默认倍率提示）；无窗口的空 `plan` 维持不渲染标签。数据层不合成档位标识，保持上游原文为空的事实。
- 目录：旧档倍率由 5x inferred 占位改为按公开价格阶梯预估——旧档 ¥49 / ¥99 / ¥199 / ¥699 与新档 Go / Plus / Pro / Max 同价位对应（价格比例 0.49 / 1.0 / 2.0 / 7.1 与新档官方额度倍数 0.5 / 1 / 2 / 7 吻合），取同位新档倍数（andante 0.5 / moderato 1 / allegretto 2 / allegro 7）；Vivace 未公开定价，按位置取 Ultra 档 14。均为 inferred，随样本回填。

## 遗留事项

- 采集该形态账号的原始 `/usages` 响应后裁决停报机制，决定是否补叶子字段读取（vendor 子集变更，需过基线测试）。
- 旧档额度机制与新档不同（旧档每周独立额度 + 5 小时频控，新档仅 5 小时滚动窗口），价格对齐倍数是粗估。

## 引用

- `packages/core/src/providers/moonshot/descriptor.ts`
- `packages/core/src/providers/moonshot/adapter.ts`（空 `plan` 放行点）
- `packages/core/src/vendor/omniroute/open-sse/services/usage/kimi.ts`（等级读取）
- `apps/polyquota/ui/src/presentation.ts`（`isMissingPlan`）
- 参考来源：[会员套餐价格与权益对比](https://www.kimi.com/help/membership/membership-pricing)
