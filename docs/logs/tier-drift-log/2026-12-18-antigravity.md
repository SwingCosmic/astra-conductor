# Antigravity：`Antigravity Starter Quota` 长名确认为入门额度带标签

- 日期：2026-12-18
- 供应商：Antigravity（offering `antigravity`）

## 现象

早期目录只观测到长名 tier 串 `Antigravity Starter Quota`（loadCodeAssist 的 tier
名透传，与 `Antigravity Pro Quota` 同为 Cloud Code 的 "Antigravity <带> Quota"
标签体系），与任何 Google One 营销档名都对不上，只能以 `/starter/` 子串正则兜住
并按入门带取值，归属人群一直悬而未决。官方 Antigravity 内置 skill
（`antigravity_guide` 的 plans-and-billing 参考）与 live plans 文档给出答案：该串
不是独立套餐，而是入门额度带的标签。同轮复核还发现 2026-11-23 落地的 `plus` 0.5
倍率依据（"1 Pro = 2 Plus = 4 Free"）所引用的改版博客中并不存在该比例——它是
Gemini 应用侧比例的代理口径，与 Antigravity 自身的带结构冲突。

## 官方口径

- 个人账号带结构（[plans 文档](https://antigravity.google/docs/plans.md)）：
  **Free and Google AI Plus** 同属一个额度带（"A meaningful quota, refreshed
  weekly"，无 5 小时窗口，模型仅 Gemini 4 Hydrogen）；Paid Google AI Pro 与
  Google AI Ultra 为 5 小时 + weekly；Google AI Pro trial 为独立更低带（更低
  额度、更少模型）。
- `Antigravity Starter Quota` 标签的覆盖人群（官方内置 skill 的
  plans-and-billing 参考）：个人 Free / Google AI Plus 账号，以及**无席位
  Workspace 账号**（无 Team 席位也无 Workspace PAYG，管理员未禁用 Antigravity
  时）。
- Workspace 侧（[workspace 文档](https://antigravity.google/docs/workspace.md)、
  [FAQ](https://antigravity.google/docs/faq.md)）：Team Standard 约 1x Google AI
  Pro（per-seat、不池化）；Team Premium 为 5x Team Standard；Team 档不使用
  5 小时 / weekly 重置（展示为 Gemini Teams Quota 信息卡）；第三方模型需组织
  PAYG（基础 Team 额度只含 Gemini）；Workspace PAYG 无基础额度、按 token 计费；
  Gemini Enterprise 为池化席位许可。

## 处置

- `plus` 主分组倍率 0.5 → 0.25：AI Plus 与 Free 同带，随 Free 取值；Gemini
  应用比例代理口径不适用于 Antigravity 额度。数据层本就无法区分同一账号的两种
  命中串（`Google AI Plus` 完整名与带标签可能并存），修正后两串收敛到同一倍率。
- `free` / `plus` 来源标记由 published 改为 inferred：改版博客只含 Pro / Ultra
  倍率，Free / Plus 的数值比例无 Antigravity 官方出处，0.25 沿用 Gemini 应用
  比例的代理口径；`plus` 的 sourceUrl 改指 plans 文档（带结构的出处）。
- `starter` / `business` / `enterprise` 补注释记录官方带语义与 Workspace 分类，
  倍率不变（`business` 5 与 Team Premium 官方值同值，Team Standard 待样本拆分）。
- 新增 `pro-trial` 防御条目（声明在 `pro` 之前）：官方确认 trial 为独立更低带，
  防御键覆盖完整名与 "Pro Trial" 词形（含带标签词形），避免 trial 词形被
  `/google ai pro/` 接进付费 Pro（1x）；倍率先取 Free（0.25）与 Pro（1）的
  中位 0.5（inferred）。
- 目录测试同步：Plus 0.25；`Antigravity Starter Quota` 断言 0.25；trial 词形
  断言 `pro-trial` 0.5。

## 遗留事项

- AI Plus 账号实际上报串待样本（`Google AI Plus` 完整名还是带标签）；两串倍率
  已收敛，仅影响卡片展示名（Plus 或 Starter）。
- Team Standard / Team Premium / Workspace PAYG / Gemini Enterprise 的上游串
  形态待样本；样本到位后按官方比例（Standard 1x / Premium 5x）拆分 `business`。
- Google AI Pro trial：防御条目 `pro-trial` 已落（0.5，inferred），trial 账号
  真实上报串与额度待样本验证；若实际串不在键表内会落默认 5x 并在卡片以 "?"
  可见，档位解析明细与刷新日志可采集原文回填精确键与倍率。

## 引用

- 官方 Antigravity 内置 skill 参考：Antigravity 配置目录下
  `builtin/skills/antigravity_guide/references/plans-and-billing.md`
- [plans 文档](https://antigravity.google/docs/plans.md)、
  [workspace 文档](https://antigravity.google/docs/workspace.md)、
  [FAQ](https://antigravity.google/docs/faq.md)、
  [改版公告](https://antigravity.google/blog/changes-to-antigravity-plans)
- `packages/core/src/providers/google/descriptor.ts`
- `packages/core/test/providers-catalog.test.ts`
- Plus 0.5 代理口径的历史记录：`docs/projects/polyquota-product-identity-and-runtime-icon/implementation-plan.md`（倍率选取约定节）
