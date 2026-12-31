# PolyQuota 额外额度与重置机会

**状态：已实施。** 本专项调整用量卡片、详情窗口和它们使用的快照字段。实施顺序与验收见[实施方案](./implementation-plan.md)。

卡片按账号归集两类信息。**重置机会**表示还能重置几次，**额外额度**表示套餐之外还剩多少可用余额。每类最多一行，点击「查看详情」展开该类的全部条目。名称沿用供应商用语，图标、位置和交互由类别决定。

## 1. 卡片与详情

### 1.1 卡片顺序

套餐配额进度条下方先放独立的额度区，再放普通附加信息，最后保留更新时间和刷新操作。以下是各区的显示规则。

| 顺序 | 内容 | 统一图标 | 摘要示例 | 点击结果 |
| --- | --- | --- | --- | --- |
| 1 | 重置机会 | `rotate-ccw` | 重置次数 **3 次**、重置额度 **2 次** | 本账号全部次数分组或逐张明细 |
| 2 | 额外额度 | `sparkles` | 额外额度 **$12.34**、加油包 **2 个 · 剩余 8,250 / 40,000 Credits** | 本账号全部余额或逐包明细 |
| 3 | 普通附加信息 | `info` | 订阅到期、自动续费、自动充值 | 原有的单项信息窗口 |

前两行共用一个独立底色块，图标用主题强调色，数值加粗，整行可点击，右侧保留「查看详情」和箭头。普通信息另起一组，留出组间距，使用次级文字和普通字重。两组靠位置、图标和字重区分，在浅色和深色主题下都能辨认。卡头的供应商标志保持原样。

只渲染有数据的类别，空分区不占位。无套餐窗口但有余额时保留额度区，提示写「当前订阅暂无套餐配额」。窄卡片优先保留名称、单位和详情入口，长摘要允许换行。

### 1.2 供应商文案

| 供应商 | 重置行 | 余额行 | 仍在普通信息区 |
| --- | --- | --- | --- |
| OpenAI Codex | 重置次数 · N 次 | 额外额度 · 12.5 Credits | — |
| Antigravity | 当前无 | AI点数 · 150 | — |
| BigModel / Z.ai Coding Plan | 重置额度 · N 次 | 当前无 | — |
| Grok Build | 重置次数 · N 次 | 额外额度 · 美元余额 | 自动充值 |
| 百炼 / 千问 Token Plan 个人版 | 当前无 | 加油包 · Credits | 订阅到期、自动续费 |
| Kimi Code | 当前无 | 加油包 · 钱包余额 | 加油包状态、本月加油包已用、月度消费上限、本月 Code 占用 |

卡片、窗口标题、无障碍名称和空态沿用表中的名称。所有重置项都按次计数。GLM 显示「重置额度使用成功，剩余 1 次」，Codex 和 Grok 确认时提示「重置次数将减少 1 次」。保留「重置时间」表示套餐窗口的自然恢复时间。

### 1.3 摘要与明细

| 数据 | 卡片摘要 | 详情窗口 |
| --- | --- | --- |
| 按类型统计的重置机会 | 各类型次数之和 | 每种类型一行，列出名称和次数。只提供总数时只列总数 |
| 逐项重置机会 | 按条目计次 | 一项一行，显示已知类型、有效期和允许的操作。缺少类型时按「第 1 次重置」等编号 |
| 只有余额汇总 | 一个余额直接显示金额或数量，多种余额显示「N 项」 | 按余额类型列出金额与币种或数量与单位，无逐包记录时不生成虚构的包 |
| 同一积分类型的多笔余额 | 显示合计，例如「AI点数 150」 | 按来源顺序显示「AI点数 1」「AI点数 2」等及各自数量，保留真实零值 |
| 只有额度状态或触及消费上限 | 显示「可用」「不限」「不可用」或「已达消费上限」 | 说明未提供具体余额，或列出受限前提下仍由上游报告的余额 |
| 逐包额度 | 单包直接显示剩余量，多包显示包数。同单位且可相加时补充合计 | 一包一行，显示名称、剩余量、已知总量和到期时间。同名或无名包按显示顺序编号 |

只对同一计量单位、同一币种且互相独立的额度相加。任一项缺总量时只合计剩余量。混合单位或币种时卡片只显示项数，窗口分别列明单位和币种，不折算。多包按已知到期时间从早到晚排列，无日期的放最后，同期保持返回顺序。沿用重置卡原有顺序。没有到期时间时省去该字段，不借用订阅到期时间。

窗口复用现有重置卡详情的标题、供应商名、摘要、可滚动列表和关闭操作，保留已有官网入口。点击只读取当前快照，不发起查询或兑换。以账号和类别定位打开的窗口，刷新时同步更新摘要和列表，类别消失或账号移除时关闭。关闭后焦点返回原入口，入口消失时回到卡片或用量列表。

## 2. 实施前的实现与调整点

实施前，[公开用量 DTO](../../../packages/contract/src/common/dto/usage.ts) 已有 `groups`、`resetCredits` 和 `extras`。[用量卡片](../../../apps/polyquota/ui/src/components/QuotaCard.vue) 将重置行与普通附加项放在同一块内，按字段来源选择图标。[展示文案](../../../apps/polyquota/ui/src/presentation.ts) 又将不同来源的重置次数都标成「重置额度」。这使同一含义出现两种图标，也让额外余额与续费开关使用相同的详情布局。

| 当前入口 | 已有事实 | 目标调整 |
| --- | --- | --- |
| [Codex](../../../packages/core/src/providers/openai/adapter.ts) | 已有逐卡列表和 `banked` 计数回退，[用量读取](../../../packages/core/src/vendor/omniroute/open-sse/services/usage/codex.ts)未保留同一响应的 `credits` | 同时返回额外额度和重置机会，保留现有兑换与对账 |
| [Antigravity](../../../packages/core/src/providers/google/adapter.ts) | [用量读取](../../../packages/core/src/vendor/omniroute/open-sse/services/usage/antigravity.ts)已取得订阅响应，当前只提取套餐和付费档位 | 同次解析 Google One AI 积分，保留原有模型配额分组 |
| [GLM](../../../packages/core/src/providers/zai/adapter.ts) | 已有逐卡列表 | 保留现有获取、选择和对账规则，补齐名称及使用能力 |
| [Grok](../../../packages/core/src/providers/xai/adapter.ts) | 次数和美元余额分别写成 `reset-credits`、`extra-credits` 字符串，未接入使用协议 | 逐次确认使用重置机会，金额只读，自动充值留在 `extras` |
| [千问列表解析](../../../packages/core/src/providers/alibaba/token-plan-status.ts) 与 [适配器](../../../packages/core/src/providers/alibaba/adapter.ts) | `parseAddonCredits` 在遍历时累加，`subscriptionExtras` 只留下 `addon-credits` 汇总文案 | 解析时保留每个生效包的数值，UI 由同一份列表生成摘要和明细 |
| [Kimi](../../../packages/core/src/providers/moonshot/adapter.ts) | `billingExtras` 把钱包余额格式化为 `extra-credits` | 只迁移余额和币种，保留状态、消费和上限的原有语义 |

## 3. 返回契约

沿用[公共用量事实](../../common/contract/common-api.md#6-用量事实与重置额度)和[产品快照](../../polyquota/frontend-contract.md)。以下为契约摘要，省略套餐、账号、时间等不变部分。

```ts
type ResetFacts =
  | ResetCredits
  | { kind: "inventory"; items: readonly { expiresAt: string | null }[] };

type ExtraBalance =
  | { kind: "money"; currency: string; remainingCents: number; totalCents: number | null }
  | { kind: "credits"; remaining: number; total: number | null }
  | {
      kind: "credit-status";
      status: "available" | "unlimited" | "unavailable" | "limit-reached";
      remaining: number | null;
    };

interface ExtraCreditEntry {
  key: string;
  displayName: string | null;
  balance: ExtraBalance;
  expiresAt: string | null;
}

interface ExtraCredits {
  labelKey: "extra-credits" | "addon-pack" | "paid-credits" | "google-one-ai";
  kind: "aggregate" | "itemized";
  entries: readonly ExtraCreditEntry[];
}

type LegacyExtraCredits = {
  kind: "legacy";
  labelKey: ExtraCredits["labelKey"];
  text: string;
};

interface PublicUsageFields {
  groups: UsageQuotaGroup[];
  resetCredits: (ResetFacts & {
    labelKey: "reset-opportunity" | "reset-card";
    canRedeem: boolean;
  }) | null;
  extraCredits: ExtraCredits | LegacyExtraCredits | null;
  extras: UsageExtra[];
}
```

PolyQuota 的快照协议版本由 6 升至 7。服务与页面需要一同升级；磁盘中的旧数据由 Core 兼容读取，现有兑换请求保持不变。

### 3.1 字段职责

- [Core 快照](../../../packages/core/src/models.ts)保存 `resetCredits: ResetFacts | null` 和 `extraCredits: ExtraCredits | null`。新快照显式写出两个字段。每类至多一个对象，多个余额、多个包或多次机会分别放入该对象的数组。普通 `extras` 不再返回 `reset-credits`、`extra-credits`、`addon-credits`。
- 重置沿用现有 `ResetCredits` 的 `aggregate.totals[]` 和 `itemized.items[]`。前者按唯一 `type` 给出非负整数 `total`，后者保留逐卡 `id/type/expiresAt`。新增 `inventory` 表达有逐项有效期、无可公开兑换标识的只读列表，按数组长度计次。它不参与逐卡对账，也没有对应兑换请求。
- 余额的 `aggregate` 每项代表一个独立余额池，`itemized` 每项代表一个包。同一组只返回一种粒度，禁止同时把合计和组成它的明细写入数组。金额按当前两家协议使用非负安全整数分和三字母大写币种，显示时除以 100 并保留两位小数。Credits 使用非负有限数，保留小数，求和后再按千问现有最多六位小数格式化。已知总量必须大于等于剩余量。
- `credit-status` 用于明确的可用性、无限额度或消费限制。状态优先展示，`remaining` 仅在上游另有可靠数值时供详情展示，缺失填 `null`。状态项不参与余额求和。可用性描述供应商返回的状态，不赋予 PolyQuota 消费权限。
- `key` 在本次列表内唯一。优先使用安全的余额类型键，无公开标识时按快照内序号生成。条目名称仅取允许公开的名称。到期时间使用 ISO 8601 字符串或 `null`。只读条目的序号、名称和键都不能用于兑换。
- `labelKey` 决定展示文案。余额由适配器指定，重置由 [`toPublicUsage`](../../../packages/core/src/public-api.ts) 按接入点映射。重置的 `reset-opportunity`、`reset-card` 分别显示为「重置次数」「重置额度」。余额的 `extra-credits` 和 `paid-credits` 均显示为「额外额度」，`addon-pack` 显示为「加油包」，`google-one-ai` 显示为「AI点数」。
- [应用服务](../../../apps/polyquota/src/server/polyquota-application-service.ts)按账号的订阅资格和当前适配器是否实现 `redeemResetCard` 向投影传入使用能力，缺失时默认关闭。`inventory` 和旧计数转换的单桶始终返回 `canRedeem: false`。能力不写入存储，UI 不按供应商名称推断权限。
- 初始快照、单账号刷新和批量刷新中的 `PublicUsage` 使用同一投影。后端按字段白名单构造结果，禁止返回 Grok 令牌及其标识、订单号、订阅实例标识、支付方式和原始响应。现有可兑换卡片的不透明选择标识仅供原协议回传。

### 3.2 返回示例

千问两个生效包。卡片显示「加油包 2 个 · 剩余 8,250 / 40,000 Credits」，窗口分别显示 250 和 8,000 Credits 的剩余量。「自动续费」另列。

```json
{
  "resetCredits": null,
  "extraCredits": {
    "labelKey": "addon-pack",
    "kind": "itemized",
    "entries": [
      {
        "key": "pack-1",
        "displayName": null,
        "balance": { "kind": "credits", "remaining": 250, "total": 20000 },
        "expiresAt": null
      },
      {
        "key": "pack-2",
        "displayName": null,
        "balance": { "kind": "credits", "remaining": 8000, "total": 20000 },
        "expiresAt": null
      }
    ]
  },
  "extras": [{ "key": "auto-renew", "value": "未开启" }]
}
```

Grok 同时返回两次可选择的重置机会和零余额。卡片显示「重置次数 2 次」和「额外额度 $0.00」。重置详情逐项提供「使用」，余额只读。以下选择标识为示例。

```json
{
  "resetCredits": {
    "labelKey": "reset-opportunity",
    "kind": "itemized",
    "canRedeem": true,
    "items": [
      { "id": "example-first", "type": "grok-reset", "expiresAt": "2027-01-15T00:00:00Z" },
      { "id": "example-second", "type": "grok-reset", "expiresAt": null }
    ]
  },
  "extraCredits": {
    "labelKey": "extra-credits",
    "kind": "aggregate",
    "entries": [
      {
        "key": "prepaid",
        "displayName": null,
        "balance": { "kind": "money", "currency": "USD", "remainingCents": 0, "totalCents": null },
        "expiresAt": null
      }
    ]
  },
  "extras": []
}
```

## 4. 数据来源与操作

### 4.1 供应商映射

| 来源 | 写入规则 |
| --- | --- |
| Codex | 重置使用 `reset-opportunity`。有明细时返回 `itemized`，已知为零时保留空列表，只有可靠计数时使用 `aggregate` 的 `banked` 桶。另将顶层 `credits` 映射为 `paid-credits` 聚合余额，见[额外额度](#61-codex-额外额度) |
| Antigravity | 将 `paidTier.availableCredits[]` 中的 Google One AI 余额映射为 `google-one-ai` 聚合余额，见[积分读取](#62-antigravity-ai点数)。当前核对的来源未提供重置机会，`resetCredits` 维持 `null` |
| GLM 国内与国际 | 使用 `reset-card`。逐张保留类型、到期时间和现有选择标识，5 小时卡和每周卡在同一窗口分行 |
| Grok Build | 使用 `reset-opportunity`。查询成功时从[已解析的列表](../../../packages/core/src/vendor/omniroute/open-sse/services/grokResetCreditsFrame.ts)逐项生成账号绑定的选择标识，连同 `expiresAt` 写入 `itemized`。旧版 `inventory` 和计数仅供查看，刷新取得逐项明细后开放使用。将 `billing.extraCreditsMinorUnits` 按美元分写入 `extra-credits` 聚合余额 |
| 千问个人版 | 使用 `addon-pack` 和 `itemized`。沿用[列表完整性和生效状态校验](../../common/core/provider/alibaba-qwen/design.md)，逐项复制 `remainingCredits` 和 `totalCredits`。当前未确认的包名、到期时间填 `null`。已订阅且列表为空时保留空数组，未订阅或已到期时整个字段为 `null` |
| Kimi Code | 使用 `addon-pack` 和 `aggregate`。将已解析的 `billing.extraCreditsMinorUnits` 与 `billing.currency` 一起写入。无钱包余额事实时返回 `null`。月度消费上限不能充当钱包总额 |

两类数据独立于套餐窗口，均不进入 `groups`、综合剩余评分、低额提醒和剩余排序。只变更快照与呈现，沿用当前查询协议、刷新时机及 Web / Electron 共用的业务 API。

### 4.2 空值、零与查询失败

| 条件 | 卡片与窗口 |
| --- | --- |
| 不支持或没有可信数据，字段为 `null` | 隐藏该行。其他类别正常显示 |
| 已确认重置次数为零或列表为空 | 保留「0 次」，窗口显示「暂无可用的重置次数」或「暂无可用的重置额度」，无使用操作 |
| 已确认没有加油包，`entries: []` | 保留「加油包 暂无」，窗口显示「暂无生效的加油包」 |
| 钱包余额为零或某包已用尽 | 显示带单位的零，保留对应条目和已知总量 |
| 可选查询失败，如 Grok 重置查询无结果 | 当次该项返回 `null`，保留成功取得的钱包和套餐信息 |
| 整次刷新失败，如千问列表分页不全 | 保留上次成功快照及更新时间，沿用刷新失败提示。首次失败时维持无数据状态 |

### 4.3 使用重置机会

额外额度只提供查看。重置机会须由用户在详情中选择并确认，摘要行不触发消耗。只读窗口隐藏「使用」和使用后刷新提示。

1. `canRedeem` 为真且有可用条目时显示操作。账号停用、操作进行中或桶内次数为零时禁用对应按钮。取消确认不发请求。
2. 复用 `ResetCreditRedemption`。逐卡传 `{ kind: "item", itemId }`，聚合传 `{ kind: "aggregate", type }`，单桶可省略类型。服务端根据当前快照重新校验账号、订阅权限、能力和选择，拒绝只读列表和旧计数的使用请求。适配器沿用原有的使用前复核。
3. 成功后读取服务端最新快照。逐卡继续按已使用的标识对账，聚合次数以刷新结果为准。刷新失败时明确提示使用成功、用量待刷新，避免用户重复操作。使用失败则显示原因，前端不自行扣减。

### 4.4 Grok 逐次使用

[适配器](../../../packages/core/src/providers/xai/adapter.ts)按令牌去重，有效期早的排在前面，未提供日期的排在最后。每项用账号 ID 与上游令牌标识共同生成稳定的 SHA-256 摘要作为选择标识。重置详情按顺序编号，确认框显示所选编号及已知有效期。刷新改变顺序时，仍按选择标识查找原项。

[服务端](../../../apps/polyquota/src/server/polyquota-application-service.ts)拒绝同一账号同时提交两次兑换。[账号队列](../../../packages/core/src/refresh-coordinator.ts)在执行时核对可见性、启用状态、当前快照与适配器能力，并通过原有凭据服务准备有效凭据。共享凭据沿用记录租约。认证错误不触发写操作重放。

[兑换协议](../../../packages/core/src/providers/xai/reset-card-redemption.ts)在发送前重新查询当前账号的列表，仅在所选项仍有效时调用一次 `RedeemReset`。选择失败不改用其他项。原始令牌只在请求期间用于匹配和构造报文，不写入数据库、日志或公开错误。

| 结果 | 处理 |
| --- | --- |
| 查询失败 | 不发起兑换，提示刷新后重试 |
| 所选项消失、过期或已被使用 | 提示该项不可用，刷新列表并过滤旧快照中的失效项，不提示本次使用成功 |
| 兑换成功 | 刷新并沿用逐卡对账。刷新失败时保留成功提示并标出用量尚未刷新 |
| 超时、连接中断或响应不能确认结果 | 只刷新用量，提示用户核对结果。前端和服务端均不重发兑换，也不推断该项已经消耗 |

## 5. 旧快照与切换

旧数据在 Core 读取和公开投影时兼容，下一次正常刷新写入新结构，无需清空历史快照。卡片只读新契约。新增 `inventory` 后，原先把所有非逐卡结果视为聚合的调用方需要显式分支。服务端、Web 页面和 Electron 随同一版本交付。

| 旧数据 | 兼容处理 |
| --- | --- |
| 已有结构化 `resetCredits` | 保留原形态，投影时补文案和能力。Grok 旧快照中 `resetCredits: null` 与旧计数键并存时，仍读取旧计数 |
| 历史数字型 `resetCredits` 或旧 `reset-credits` | 只接受非负安全整数或纯数字的安全整数文本，转换为只读聚合单桶。刷新取得正式结构后恢复对应能力 |
| 只有 `extra-credits` 或 `addon-credits` 的格式化字符串 | 不反向解析币种、分隔符、包数或总量。临时保留原文作为只读摘要，提示「刷新后查看明细」 |
| 同类新旧字段并存 | 有效新结构优先，移除对应旧键，包括新结构明确返回空列表或零值的情况。其他普通附加项保持原顺序 |

只读兼容分支 `LegacyExtraCredits` 仅由投影产生，按接入点映射名称，继续使用额度区图标。适配器和新存储快照禁止写入该分支。旧键在投影后从 `extras` 移除，无法确认的重置计数按缺失处理。

## 6. Codex 与 Antigravity 的余额来源

两项均已纳入只读用量查询。沿用现有只读请求，供应商返回相应字段时才显示。按[协议源码规则](../../common/core/protocol-source-policy.md)独立实现字段解析，以下固定版本仅用于核对协议。OmniRoute 对照版本为 `907ca1c61a18163ebf0949ebf48b821f4bbbdbec`，与仓库锁定的子模块 `2f42a9ac19d1a247ec9ce5473b790843724b3061` 有差异。只补必要字段，保留仓内传输、认证和配额解析逻辑。

### 6.1 Codex 额外额度

[OmniRoute 的 getCodexUsage](https://github.com/diegosouzapw/OmniRoute/blob/907ca1c61a18163ebf0949ebf48b821f4bbbdbec/open-sse/services/usage/codex.ts#L143-L160) 分别返回 `paidCredits` 和 `bankedResetCredits`。[buildCodexUsageQuotas](https://github.com/diegosouzapw/OmniRoute/blob/907ca1c61a18163ebf0949ebf48b821f4bbbdbec/open-sse/services/codexUsageQuotas.ts#L374) 将顶层 `credits` 交给 [parseCodexPaidCredits](https://github.com/diegosouzapw/OmniRoute/blob/907ca1c61a18163ebf0949ebf48b821f4bbbdbec/src/lib/providers/codexPaidCredits.ts#L4-L26)。[OpenAI 客户端的 map_credits](https://github.com/openai/codex/blob/157d33b49848f1155997c27723e67b6671f7bbb8/codex-rs/backend-client/src/client.rs#L911-L919) 同样保留可用标记、无限标记和可空余额。消费上限标记及驼峰别名取自 OmniRoute。

复用 `GET https://chatgpt.com/backend-api/wham/usage`、Bearer 认证和已绑定工作区的 `chatgpt-account-id`。在 `getCodexUsage` 返回前提取额外额度，适配器写入一个 `key: "paid"` 的聚合条目。独立解析 `rate_limit_reset_credits.available_count`，继续按原逻辑查询重置卡。窗口、额外限流分组和付费余额分别处理。

`balance` 接受非负有限数或完整十进制数字字符串，单位为 Credits。空串、缺失和非法值按余额未知处理。布尔字段只接受真实布尔值，兼容 `has_credits / hasCredits`、`overage_limit_reached / overageLimitReached`。从上到下取首条命中的规则。

| 条件 | `balance` 的归一化结果 | 卡片摘要 |
| --- | --- | --- |
| `overage_limit_reached: true` | `credit-status`，状态 `limit-reached`，详情保留已知余额 | 已达消费上限 |
| `unlimited: true` | `credit-status`，状态 `unlimited` | 不限 |
| 明确余额为零 | `credits`，剩余 0，总量未知 | 0 Credits |
| `has_credits: false` | `credit-status`，状态 `unavailable`，详情保留已知余额 | 不可用 |
| 有明确正余额 | `credits`，保留小数，总量未知 | 例如 12.5 Credits |
| `has_credits: true` 且未提供有效余额 | `credit-status`，状态 `available`，剩余量为 `null` | 可用，详情说明「供应商未提供具体余额」 |
| 缺少 `credits` 或没有可识别的事实 | `extraCredits: null` | 隐藏余额行 |

例如同一响应中有 3 次重置机会且 `credits` 为 `{ "has_credits": true, "unlimited": false, "balance": null }`，卡片同时显示「重置次数 3 次」和「额外额度 可用」。额外额度不显示美元符号，不提供开启扣费、充值或切换路由的操作。

### 6.2 Antigravity AI点数

[OmniRoute 的 probeAntigravityCreditBalanceUncached](https://github.com/diegosouzapw/OmniRoute/blob/907ca1c61a18163ebf0949ebf48b821f4bbbdbec/open-sse/services/usage/antigravity.ts#L517-L570) 通过生成请求读取 `remainingCredits`，可能消耗积分。PolyQuota 的定时刷新、单账号刷新和刷新全部均不调用该探测，也不启用付费重试。

只读路径有两处源码依据。[CLIProxyAPI 的 Antigravity 适配器](https://github.com/router-for-me/CLIProxyAPI/blob/fb3ba1e15de80ffc2465c635ce82f8e4fe70fe0d/internal/runtime/executor/antigravity_executor_credits.go#L2555-L2664) 在 `loadCodeAssist` 响应中读取 `paidTier.availableCredits`。[Google Gemini CLI 的订阅刷新](https://github.com/google-gemini/gemini-cli/blob/153967b395520a79fb9c1839eaa47c0fb73764c0/packages/core/src/code_assist/server.ts#L300-L312) 使用同一字段，[getG1CreditBalance](https://github.com/google-gemini/gemini-cli/blob/153967b395520a79fb9c1839eaa47c0fb73764c0/packages/core/src/billing/billing.ts#L115-L136) 汇总同类型的多条记录。

1. 复用 `getAntigravityUsage` 中 `subscriptionInfo` 已发送的 `POST /v1internal:loadCodeAssist`。沿用现有 Google OAuth Bearer、IDE 请求头和 `metadata`，不新增请求或变更端点顺序。
2. 从当次响应的 `paidTier.availableCredits[]` 选取 `creditType === "GOOGLE_ONE_AI"`。读取 `creditAmount` 的十进制整数字符串或安全整数，保留零。忽略其他类型。最低使用门槛 `minimumCreditAmountForUsage` 不参与余额、总额或重置次数计算。
3. 每笔余额对应一条 `credits` 记录，使用 `google-one-ai-1` 等快照内键，总量、名称和到期时间未知时填 `null`。卡片合计，详情逐笔展示。只有一笔时直接展示，不拆成多份。
4. 订阅查询失败、数组缺失或没有匹配项时隐藏余额行。任一匹配项缺少合法非负数值或合计超出安全整数范围时，整组按未知处理，避免把部分余额当成合计。保留原有套餐回退及配额组成功条件，不从历史档位推算积分。

例如同一响应包含 100 和 50 两笔 Google One AI 积分，以及 20 个其他类型积分，卡片显示「AI点数 150」，详情列出 100 和 50。若只返回一笔明确的零值，显示「AI点数 0」。
