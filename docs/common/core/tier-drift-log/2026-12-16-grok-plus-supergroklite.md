# Grok：Plus 档上报内部串 `SuperGrokLite`

- 日期：2026-12-16
- 供应商：Grok（`grok-build`）

## 现象

新版 Plus 订阅账号上报 `subscriptionTier: "SuperGrokLite"`。目录 Plus 档此前只有 `plus` / `/^grok\s*plus$/` / `/\bplus\b/` 三个键，归一化后的 `supergroklite` 不命中（`\bsuper\b` 因单词边界也无法命中），卡片徽标显示"SuperGrokLite ?"，聚合评分按默认 5x 估算（应 1x）。用量窗口（Weekly / GrokBot）不受影响。

这是新四档复用内部档位串的第二例：Plus 映射 SuperGrok 家族最便宜的内部档。此前"`GrokPlus` / `GrokSuper` / `GrokUltra` 统一形态"的推测不成立——内部串并非统一 `Grok<X>` 形态。

## 官方口径

档位与倍率不变（Plus = 1x 基线），[x.ai/pricing](https://x.ai/pricing)。

## 处置

- `plus` 档补 `superGrokLite` 精确键与 `/^super\s*grok\s*lite$/` 空白变体正则，`verifiedAt` 更新 2026-12-16。
- 目录回归测试覆盖精确键与空白变体均归 plus（1x）。

## 遗留事项

- Super（15x）/ Ultra（50x）的内部串形态待样本；需特别留意新档串与 legacy 全名键碰撞——新 Super 上报 `SuperGrokPro`、新 Ultra 上报 `SuperGrok Heavy` 时会命中 legacy 5x / 20x 且不显示"?"，静默错权重。
- 上游 omniroute 夹具另见 `Free` / `Enterprise` 串，出现真实样本时待收敛。

## 引用

- `packages/core/src/providers/xai/descriptor.ts`
- `packages/core/test/providers-catalog.test.ts`
- [目标目录表 §4](../2026-10-drift-review/plan-catalog-target.md)
