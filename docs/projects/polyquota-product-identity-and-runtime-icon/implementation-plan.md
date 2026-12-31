# PolyQuota 产品信息与运行时图标实施方案

产品信息、图标构成与用量计分规则见[专项设计](./design.md)。

## 6. 实施顺序与验收

### 6.1 静态图标与首版综合剩余（已落地基线）

1. 已完成汇聚图形、中央卡片比例、状态色和产品文案评审，并确定母版。
2. 已导出 PNG/ICO，并让 EXE、安装程序、窗口和托盘引用静态品牌图标；不同缩放比例、浅色/深色任务栏和 Windows 图标缓存的人工视觉验收仍需在安装产物上核对。
3. 已落地首版 `S_5h`、`S_weekly`、`R`、托盘换色、Windows 任务栏进度条与用量概览双环。

### 6.2 多分组独立计分与单卡加权状态（待实施）

按以下顺序推进，依赖关系为 `阶段 1 → 阶段 2 → 阶段 3 → 阶段 4`（阶段 2 的顶层计分与单卡加权可并行编写，阶段 3 依赖阶段 2）：

#### 阶段 1：目录模型与分组权重配置

- 扩展 [`packages/core/src/providers/types.ts`](../../../packages/core/src/providers/types.ts)：在 `ProviderOfferingDescriptor` 增加 `excludedUsageGroups?: readonly string[]`，在 `ProviderPlanDescriptor` 增加 `groupMultipliers?: Readonly<Record<string, number>>`。
- 扩展 [`packages/core/src/providers/catalog.ts`](../../../packages/core/src/providers/catalog.ts)：补充 `excludedUsageGroups` 与 `groupMultipliers` 校验规则，导出 `isUsageGroupExcluded` 与 `groupMultiplier`；确认 `toPublicProviderDescriptor` 不外泄权重表。
- 更新多分组与排除分组的供应商描述文件：
  - [`packages/core/src/providers/anthropic/descriptor.ts`](../../../packages/core/src/providers/anthropic/descriptor.ts)：声明 `excludedUsageGroups: ["model-limits"]`。
  - [`packages/core/src/providers/google/descriptor.ts`](../../../packages/core/src/providers/google/descriptor.ts)：声明 `excludedUsageGroups: ["other_models"]`，为 `pro`、`plus`、`free`、`starter`、`lite` 配置 `claude_and_gpt_models: 0.1`，为 `ultra-5x`、`ultra` 配置 `claude_and_gpt_models: 1`（`gemini_models` 沿用对应档位 `multiplier`）。

**验收：**

- [ ] `validateProviderCatalog` 拒绝非正数/非有限 `groupMultipliers` 值、空分组键、重复 `excludedUsageGroups` 以及与 `excludedUsageGroups` 冲突的 `groupMultipliers` 键。
- [ ] `groupMultiplier("antigravity", "Google AI Pro", "gemini_models")` 返回 `1`，Pro 及以下档位（`pro` / `plus` / `free` / `starter` / `lite`）的 `claude_and_gpt_models` 均返回 `0.1`。
- [ ] `groupMultiplier("antigravity", "Google AI Ultra", "gemini_models")` 返回 `20`，`ultra-5x` 与 `ultra` 的 `claude_and_gpt_models` 均返回 `1`。
- [ ] 未单独声明分组的档位（含所有单分组供应商与未来新增独立分组）回退至 `plan.multiplier`；未识别档位回退至 `DEFAULT_PLAN_MULTIPLIER = 5`。

#### 阶段 2：顶层多分组独立计分与单卡分组加权实现

- 改造 [`packages/core/src/composite-remaining.ts`](../../../packages/core/src/composite-remaining.ts)：
  - `computeCompositeRemaining` 改为按启用账号的非排除分组逐组调用窗口族推导与折算，按 `groupMultiplier` 生成独立计分单元并分别加权汇总 `S_5h` / `S_weekly`；`scoredAccountCount` 保持账号粒度统计。
  - 新增并导出 `computeAccountOverallRemaining(snapshot, offeringId)`，实现[设计第 5.4 节](./design.md#54-单卡状态与分组加权平均)的单卡分组加权平均算法。
- 更新 [`packages/core/src/public-api.ts`](../../../packages/core/src/public-api.ts)：`toPublicUsage(snapshot, offeringId)` 统一使用 `computeAccountOverallRemaining` 计算 `PublicUsage.overallRemainingPercentage`；核对 [`packages/core/src/providers/google/adapter.ts`](../../../packages/core/src/providers/google/adapter.ts) 与其他适配器落库值与该口径一致。

**验收：**

- [ ] Antigravity Pro 单账号下，`Gemini Models` 为 100%/100%、`Claude and GPT models` 为 0%/0% 时，`S_5h`、`S_weekly`、`R` 与 `overallRemainingPercentage` 均约为 `90.9`（按 `1 : 0.1`），档位均为绿色（`healthy` / `ok`）。
- [ ] Antigravity Ultra 20x 单账号下，`Gemini Models` 100%、`Claude and GPT models` 0% 时 `R` 与 `overallRemainingPercentage` 约为 `95.2`（绿色）；`Gemini Models` 15%、`Claude and GPT models` 100% 时约为 `19.0`（红色）。
- [ ] 跨账号混合（如 Codex Plus + Antigravity Pro）时，顶层 `S_5h` / `S_weekly` 按全部独立分组权重加总，`scoredAccountCount` 为 `2`（不超过 `enabledAccountCount`）。
- [ ] 多分组中某独立分组仅含周窗口时，该分组在组内独立折算 5h，不与其他分组周窗口做 `min` 合并；`other_models` 与 Claude `model-limits` 均不进入顶层或单卡计分。
- [ ] 单分组供应商（Codex、GLM、Claude `default`、Grok Build、Copilot、Kimi Code、OpenCode Go）全部既有单测口径与单卡状态（含 Copilot / OpenCode Go 月度低额显示红色）保持正确。
- [ ] 某多分组账号单个分组全为 `null` 时跳过该分组而不按 0 计分；账号全部非排除分组无有效读数时 `overallRemainingPercentage` 为 `null` 且顶层 `status = "incomplete"`。

#### 阶段 3：UI 总览卡片调整、一致性核对与演示数据同步

- 更新 [`apps/polyquota/ui/src/usage-filters.ts`](../../../apps/polyquota/ui/src/usage-filters.ts)、[`apps/polyquota/ui/src/pages/UsageView.vue`](../../../apps/polyquota/ui/src/pages/UsageView.vue) 与 [`apps/polyquota/ui/src/styles/_overview.scss`](../../../apps/polyquota/ui/src/styles/_overview.scss)：
  - 将右上角原「计入评分」卡片改为「需关注」，统计已启用且 `20 < overallRemainingPercentage ≤ 50` 的黄色账号数，数量 > 0 时使用 `--status-warning-*` 配色；
  - 将原「需关注」卡片更名为「告警」，统计已启用且 `overallRemainingPercentage ≤ 20` 的红色账号数，数量 > 0 时使用 `--status-danger-*` 配色；
  - 确认卡片顶条与「剩余从低到高」排序直接消费新的 `overallRemainingPercentage`，无需新增 IPC 字段。
- 核对 [`apps/polyquota/ui/src/components/QuotaCard.vue`](../../../apps/polyquota/ui/src/components/QuotaCard.vue)：将 `groupRemainingPercentage` 对 `unlimited: true` 的处理统一为按 `100%` 计，与单卡组内取值规则一致；确认分组折叠摘要仍显示各分组自身最小剩余及颜色。
- 更新 [`apps/polyquota/ui/src/fixtures/demo-snapshot.ts`](../../../apps/polyquota/ui/src/fixtures/demo-snapshot.ts) 中 Antigravity 演示样本的 `overallRemainingPercentage` 与 `compositeRemaining`，并补充多分组及「需关注 / 告警」卡片的 UI 单元测试。

**验收：**

- [ ] `UsageView` 右上角 2×2 指标卡依次展示「已接入账号」「已启用」「需关注」「告警」；已启用账号单卡加权剩余在 `(20, 50]` 时计入「需关注」并呈黄色警告态，`≤ 20` 时计入「告警」并呈红色危险态，停用账号或无读数账号均不计入。
- [ ] Antigravity Pro 账号 `Gemini Models` 充足、`Claude and GPT models` 为 0% 时：卡片顶部色条为绿色，既不计入「需关注」也不计入「告警」，「剩余从低到高」不排在真正耗尽账号之前；折叠状态下 `Claude and GPT models` 分组摘要仍显示红色 `0%`。
- [ ] 托盘图标、任务栏进度条与 `UsageView` 顶览双环对同一份快照给出完全一致的得分与档位。
- [ ] 低额度通知仍按单个配额（`group.key:quota.key`）独立触发，行为不受单卡加权影响。

#### 阶段 4：回归验证

- 运行全工作区格式检查、类型检查、单元测试与构建，确认所有 Core、UI 与应用服务测试通过。
