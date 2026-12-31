# Claude Code：新 Pro 账号上报内部串 `default_claude_ai`

- 日期：2026-12-18
- 供应商：Claude Code（offering `claude-code`）

## 现象

新订阅的 Claude Pro 账号用量窗口读取正常，但卡片档位显示未识别（"?"）并落
默认倍率 5x。档位解析明细采样显示原始标识为 `default_claude_ai`：数据层 plan
取 `/usage` 响应的 tier / plan / subscription_type，均缺省时回退 bootstrap 的
`organization_rate_limit_tier`——新账号把订阅档位体现在限流档名而非 tier
字段。Max 档同族串 `default_claude_max_5x` / `default_claude_max_20x` 已有键，
Pro 侧这族串缺键。

## 官方口径

Anthropic 未公开 rateLimitTier 词汇表，串为内部标识。倍率沿用目录既有的官方
5h 倍数口径（Pro = 1x 基线，Max 5x / 20x = 5 / 20）。

## 处置

- `default claude ai` 精确键加入 `pro` 条目（1x，published），卡片解析为
  Pro，不再落默认 5x。
- 目录测试断言 `default_claude_ai` → pro / 1x。

## 遗留事项

- 免费账号是否也上报 `default_claude_ai` 待样本：若是，同一串会覆盖 Free 与
  Pro 两档，需在叶子层按配额形态消歧（同 copilot `individual` 先例）。
- 留意其他 `default_claude_*` 变体（trial、team 等），样本到位后按串建键。

## 后续更新（2026-12-18）：官方档位改名 Max / Ultra

[官方定价页](https://claude.com/pricing)（anthropic.com 迁至 claude.com）改名：
$100 档即 **Max**（原 Max 5x），$200 档为 **Ultra**（原 Max 20x；升级链接内部
标识仍为 `max_20x`，rateLimitTier 内部词汇未变）。Ultra 对 verified 账号取消
5 小时限额，周额度官方口径 Pro / Max / Ultra = 1x / 5x / 10x。

处置：

- 裸 `max` 键自 `max` 条目并入 `max-5x`（原推断"裸标识按最高档 20"废止——
  官方 Max 就是 5x 档），`max-5x` 展示名改 Max。
- `max-20x` 展示名改 Ultra，补 `ultra` 精确键与 `/\bultra\b/` 正则接住营销名
  形态；内部串 `default_claude_max_20x` 的命中不受影响。
- 倍率维持 20：官方不再公布 5h 倍数，周额度 10x 是另一窗口口径，与 Max 行的
  5x（5h 口径）混用会不一致——口径统一待样本校准。

遗留：新订 Max / Ultra 账号的实际上报串待样本（预计仍为 `default_claude_max_*`）；
Ultra 取消 5 小时窗后卡片窗口形态变化待观测。

## 引用

- `packages/core/src/providers/anthropic/descriptor.ts`
- `packages/core/src/vendor/omniroute/open-sse/services/usage/claude.ts`（plan 回退链与 `organization_rate_limit_tier`）
- `packages/core/test/providers-catalog.test.ts`
