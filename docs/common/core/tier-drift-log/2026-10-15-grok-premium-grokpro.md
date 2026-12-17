# Grok：Premium 档沿用内部档位串 `GrokPro`

- 日期：2026-10-15 观测，2026-11-17 账号确认
- 供应商：Grok（`grok-build`）

## 现象

存量账号上报 `subscriptionTier: "GrokPro"`，实际套餐为 2026-06 改版后的统一订阅 Premium（4x）。xAI 将存量 SuperGrok 并入 Premium 后内部档位串不变——新四档（Plus / Premium / Super / Ultra）复用内部 taxonomy，不使用营销名。卡片在最初目录下误挂 legacy `supergrok-pro`（5x）。

## 官方口径

[The X Subscription 公告](https://x.ai/news/x-subscription)：2026-10-12 起统一订阅捆绑 Grok / Grok Bot / Cursor / X，Plus / Premium / Super / Ultra 四档价格与倍率相对 Plus 基线 1 / 4 / 15 / 50。

## 处置

- `grokpro` 精确键从 legacy `supergrok-pro` 移入 `premium`（4x）；legacy `supergrok-pro` / `supergrok-heavy` 保留全名键，兼容仍上报全名的存量账号。
- 其余档位按推测形态补 `/^grok\s*<X>$/` 防御正则；`\b<X>\b` 只兜未知单词形态（单词边界避免 `super` 误吞 `supergrok`）。

## 影响

匹配该串的账号卡片解析为 Premium（4x）。此事件确立"新档复用内部档位串"的先例，后续 [2026-12-16 Plus 档样本](./2026-12-16-grok-plus-supergroklite.md)延续该形态并修正了"`Grok<X>` 统一形态"的推测。

## 引用

- [漂移明细 §3.1](../2026-10-drift-review/provider-subscription-drift.md)
- [目标目录表 §4 注](../2026-10-drift-review/plan-catalog-target.md)
- `packages/core/src/providers/xai/descriptor.ts`
