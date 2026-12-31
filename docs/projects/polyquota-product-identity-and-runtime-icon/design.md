# PolyQuota 产品信息与图标方案

共用的 PolyQuota / GraphAgent 图标最终稿位于 [`../common/icon-design`](../../common/icon-design/README.md)。PolyQuota 已将对应的派生资源接入应用窗口、托盘和 Windows 打包配置；首版综合剩余计分、托盘按 R 换色、任务栏原生进度条与用量概览双环已落地。第 5 节已更新为**多分组独立计分与单卡分组加权状态**目标设计，实施步骤与验收清单见第 6.2 节（待实施）。运行与打包现状见[运行流程与通信机制现状报告](../../polyquota/runtime-and-communication-review.md)。

## 1. 产品信息

- 产品名称：**PolyQuota**。
- 中文说明：**大模型订阅额度聚合**。
- 完整展示：**PolyQuota · 大模型订阅额度聚合**。
- 侧栏以 PolyQuota 为主标题，中文说明作为次级文案；空间不足时放入设置中的产品信息区域。
- 窗口标题、HTML 标题、安装程序、快捷方式、托盘菜单、授权完成页面统一使用新名称；EXE 为 `PolyQuota.exe`，安装包建议为 `PolyQuota-${version}-setup.exe`。
- 版本从实际构建版本生成：Vite 构建时把产品包 `version` 注入 `VITE_APP_VERSION`，侧栏读取该值展示，不再手工维护。

工作区包名使用 `@astra-conductor/*`，PolyQuota 开发与测试环境变量使用 `POLYQUOTA_*`。Electron app name 和 `productName` 为 `PolyQuota`，appId 与 AppUserModelID 为 `io.astraconductor.polyquota`，`userData` 固定在系统 `appData/AstraConductor/PolyQuota`，数据库名为 `polyquota.db`。早期测试数据已在新身份下完成凭据解密与重加密，不再保留旧占位身份兼容代码。跨产品复用仍按[跨产品凭据共享与迁移](../../common/core/credential-sharing/design.md)单独实施。

## 2. 图标构成

当前产品族图标已经定稿。PolyQuota 使用高饱和蓝色、紧凑卡片核心、120° 三等分节点和自下向上填色的三条用量卡片；GraphAgent 使用同族的高饱和紫色和正四面体投影结构。设计总览见 [`product-family-review.svg`](../../common/icon-design/product-family-review.svg)。

PolyQuota 基础资产为 `polyquota.svg` 与 `polyquota-white.svg`，状态资产为 `polyquota-green.svg`、`polyquota-orange.svg`、`polyquota-red.svg` 和 `polyquota-unknown.svg`。SVG 均位于 `docs/common/icon-design`，是独立矢量资产，不依赖外部图片或字体。

应用派生资源位于 `apps/polyquota/assets/icons`。`polyquota.ico` 包含 16、20、24、32、40、48、64、256 像素八种尺寸，全部为标准图形（小尺寸由 256px 缩小），用于 EXE、安装器、卸载器和 Windows 窗口；基础版及绿、橙、红、灰状态均提供 256 像素 PNG，托盘另有 24 像素像素优化 PNG。图标哈希清单 `apps/polyquota/test/fixtures/icons-manifest.json` 保存母版与派生文件的 SHA-256，测试会拒绝母版更新后未重新生成的资源。

### 正式资产范围

| 场景 | 建议资产与行为 |
| --- | --- |
| UI 品牌、产品说明 | 基础蓝色 SVG |
| EXE、安装程序、卸载程序、快捷方式 | 基础蓝色多尺寸 ICO，静态品牌图标 |
| 运行中的窗口 | 同一套标准蓝色 ICO/PNG，不随额度换色 |
| 托盘 | 24px 像素优化 PNG，按全局额度档切换绿、橙、红、灰 |
| 任务栏 | 静态品牌图标；Windows 用原生进度条表达额度与档位色 |
| 用量概览页 | 标题行下方的总览区并排两个放大的环形进度，分别展示 session（5h）与 week，并附账号统计 |

正式 ICO 包含 16、20、24、32、40、48、64、256 像素，窗口与 ICO 始终使用标准图形，小尺寸由 256px 缩小即可。仅托盘 24px 使用像素对齐的超小布局，避免色块在通知区看不清。SVG 先作为母版评审，通过后再导出 PNG/ICO，并纳入开发与打包资源。绿、橙、红、灰状态 PNG 只供给托盘；不要用它们替换窗口、任务栏或 EXE 图标。

## 3. 透明托盘的处理方向

`apps/polyquota/src/main.ts` 已移除内联 SVG data URL，开发环境从 `assets/icons` 加载资源，安装后从 `resources/icons` 加载。窗口在 Windows 使用标准多尺寸 ICO，托盘使用 24 像素优化 PNG，并在资源解码为空时回退到 256 像素基础 PNG。任务栏按 AppUserModelID 取快捷方式图标。仅 NSIS 安装目录（与 EXE 同级存在 `Uninstall PolyQuota.exe`）调用 `app.setAppUserModelId("io.astraconductor.polyquota")`，与安装器写入的开始菜单快捷方式对齐。`pnpm dev:polyquota` 和 `release/win-unpacked` 不设置该 ID、不创建或改写快捷方式，避免把已安装版本的任务栏分组和图标登记冲掉；未安装进程由 Windows 按 EXE 路径隐式分组，窗口与任务栏使用包内 ICO。

生成脚本通过 Electron 的透明离屏窗口直接渲染最终 SVG，并验证输出尺寸同时包含透明和可见像素。electron-builder 将整个图标目录复制到 `resources/icons`，并显式使用基础 ICO 作为应用、NSIS 安装器和卸载器图标。开发启动和 unpacked 应用烟测均已验证实际资源路径；打包后资源与源目录的文件清单及 SHA-256 完全一致，EXE 与安装器也能够提取出 PolyQuota 图标。

参考：[Electron nativeImage](https://www.electronjs.org/docs/latest/api/native-image#supported-formats)、[Electron Tray](https://www.electronjs.org/docs/latest/api/tray)。

## 4. Windows 运行时效果

运行时只做两件事：`Tray.setImage` 切换托盘状态图，`BrowserWindow.setProgressBar` 设置任务栏进度。不要调用 `setIcon` 或 `setOverlayIcon` 去换窗口/任务栏图标。EXE、快捷方式和窗口标题栏始终使用标准蓝色品牌图。

原生任务栏进度的 `mode` 提供 `normal`、`paused`、`error`，Windows 分别画成绿色、黄色和红色。产品橙色关注档映射为 `paused`；进度条颜色由系统绘制，文案仍写“关注”，不得把额度不足说成应用暂停或崩溃。进度长度按第 5 节综合剩余 R（0–100 的得分）映射：R ≥ 5 时为 R / 100；**R < 5 时始终画成 0.05**，避免红色进度细到看不见。档位仍按真实 R 判定（R = 0 也是 `error`）。可提供“任务栏显示额度进度”开关，默认开启；关闭只取消原生进度，托盘换色继续。

最小化但仍有任务栏按钮时继续显示进度；关闭并隐藏到托盘后只保留托盘状态，恢复窗口时按最新 R 重设进度。

参考：[Electron 窗口进度与图标 API](https://www.electronjs.org/docs/latest/api/browser-window#winsetprogressbarprogress-options)、[Microsoft 任务栏状态与颜色](https://learn.microsoft.com/en-us/windows/win32/api/shobjidl_core/nf-shobjidl_core-itaskbarlist3-setprogressstate)。

## 5. 整体用量的语义

托盘换色、Windows 任务栏进度与用量概览页双环（`S_5h` / `S_weekly`）使用**应用级综合剩余 R**；每张用量卡片的顶部状态条、`UsageView`「需关注 / 告警」计数与「剩余从低到高」排序使用**单卡分组加权剩余 `overallRemainingPercentage`**。两者共用 Core 各家 `descriptor.ts` 维护的同一套**分组排除清单**与**档位/分组权重表**，公开快照 DTO（`PublicCompositeRemaining` 与 `PublicUsage`）不增删字段。

核心原则：

- **按独立用量分组计分**：有多个独立配额池的订阅（如 Antigravity 的 `Gemini Models`、`Claude and GPT models`），每个非排除分组作为独立计分单元分别推导窗口族剩余并按自身权重参与顶层加权；单分组订阅只有 1 个计分单元，与原账号级计分等价。
- **单卡状态等于内部非排除分组的加权平均**：每个分组先在组内取有效配额的最低剩余百分比，再按各分组权重求加权平均得到卡片总剩余。单个低权重分组耗尽（如 Google AI Pro 下 `Claude and GPT models` 归零）会如实反映在该分组的进度条与折叠摘要上，而不会把整张卡片压成红色。
- **禁止用 `quota.total` 跨账号或跨组赋权**：多数供应商把百分比归一成 100 或 1000，权重与展示名统一由 Core `descriptor.ts` 声明并在运行时查表。

```mermaid
flowchart TB
  SNAP["UsageSnapshot.groups"] --> FILTER{"命中 excludedUsageGroups 或 model-limits?"}
  FILTER -->|是| DROP["排除：仅卡片内展示，不参与顶层与单卡计分"]
  FILTER -->|否| WEIGHT["查表 groupMultiplier(offeringId, plan, group.key)"]

  WEIGHT --> TOP["顶层综合剩余 computeCompositeRemaining"]
  WEIGHT --> CARD["单卡分组加权状态 computeAccountOverallRemaining"]

  TOP --> WIN["逐组窗口族推导与折算（session / week / month）"]
  WIN --> AGG["跨启用账号的全部有效分组分别加权求 S_5h、S_weekly"]
  AGG --> R["R = min(S_5h, S_weekly)"]
  R --> RINGS["UsageView 双环 / 托盘 / 任务栏"]

  CARD --> GMIN["逐组取组内有效配额最小剩余 p_g"]
  GMIN --> WAVG["组间加权平均 Σ(p_g × w_g) / Σw_g"]
  WAVG --> OVERALL["PublicUsage.overallRemainingPercentage"]
  OVERALL --> UI["QuotaCard 顶条 / 需关注与告警 / 剩余排序"]
```

### 5.1 窗口族与分组归属

配额按窗口时长归入三族，上限放宽以避免 24h session 或跨周窗口被错分到更长族：

| 窗口族 | 判定 | 是否进入 R |
| --- | --- | --- |
| session（5h） | `windowSeconds` 有限且 **≤ 24 小时**（86400 秒）。3h、5h、6h、24h 的 session 都算这一族 | 计入 `S_5h` |
| week | 24 小时 < `windowSeconds` ≤ **14 天**（1209600 秒），或时长缺失但 key / 名称可识别为 weekly | 计入 `S_weekly` |
| 月 | `windowSeconds` 长于 14 天，或时长缺失但 key / 名称可识别为 monthly | **只用于折算成 week / session，不参与 R 的 min 比较** |

窗口族归属与分组规则：

1. **时长优先于 key**：名为 `session` 但窗口为 30 天的配额归入月，只走折算。
2. **组内取低、组间独立**：同一独立分组内的同一窗口族存在多条配额时，取剩余比例最低且有效的一条；不同独立分组各自产出独立的 `(r_5h, r_weekly)`，互相不做 `min` 合并。
3. **分组分类与排除**：
   - **独立用量分组**（如各家 `default`、Antigravity 的 `gemini_models` 与 `claude_and_gpt_models`）：各自作为一个独立计分单元参与顶层综合剩余与单卡加权。
   - **附属模型限额分组**（如 Claude 的 `model-limits`）：属于主池内部子限额，通过 `excludedUsageGroups` 排除，不参与顶层综合剩余与单卡加权。
   - **无周期兜底分组**（如 Antigravity 的 `other_models`）：上游未提供分组或周期信息，通过 `excludedUsageGroups` 排除，不参与顶层综合剩余与单卡加权。

### 5.2 档位与分组加权计分

#### 目录结构与查表契约

在 Core 目录模型（[`packages/core/src/providers/types.ts`](../../../packages/core/src/providers/types.ts)）中为接入点与套餐新增两个可选字段：

```ts
export interface ProviderOfferingDescriptor {
  // 既有字段省略
  /** 不参与综合剩余与单卡加权的规范化分组键列表（如 ["model-limits"]、["other_models"]）。 */
  excludedUsageGroups?: readonly string[];
  plans: readonly ProviderPlanDescriptor[];
}

export interface ProviderPlanDescriptor {
  key: string;
  displayName: string;
  match: readonly (string | RegExp)[];
  /** 默认分组权重：单分组订阅直接作为账号权重；多分组订阅作为未单独声明分组的回退权重。 */
  multiplier: number;
  /** 可选分组权重映射：键为规范化后的 group.key，值采用与 multiplier 相同的供应商基线刻度（有限正数）。 */
  groupMultipliers?: Readonly<Record<string, number>>;
  source: ProviderPlanSource;
  legacy?: boolean;
  legacyUntil?: string;
  sourceUrl?: string;
  verifiedAt?: string;
}
```

目录校验与查询规则（[`packages/core/src/providers/catalog.ts`](../../../packages/core/src/providers/catalog.ts)）：

- `validateProviderCatalog` 校验 `excludedUsageGroups` 非空、无重复、键符合 `/^[a-z0-9][a-z0-9_-]{0,63}$/`；校验 `groupMultipliers` 的每个键非空、不与同接入点 `excludedUsageGroups` 冲突，每个值为有限正数。
- `isUsageGroupExcluded(offeringId, groupKey)`：规范化 `groupKey`（`trim().toLowerCase()`）后，若等于全局保留键 `model-limits` 或命中对应接入点的 `excludedUsageGroups`，返回 `true`。
- `groupMultiplier(offeringId, plan, groupKey)` 按以下顺序解析分组权重 `w_g`：
  1. 调用 `matchOfferingPlan(offeringId, plan)`；未命中任何档位时返回 `DEFAULT_PLAN_MULTIPLIER`（`5`）。
  2. 命中档位且 `matched.groupMultipliers` 包含规范化后的 `groupKey` 时，返回该分组声明值。
  3. 其余情况（所有单分组订阅，以及多分组订阅下尚未单独配置的新分组）回退至 `matched.multiplier`。
- 公开目录投影 `toPublicProviderDescriptor` 保持精简，不下发 `groupMultipliers` 或 `excludedUsageGroups`；权重解析完全留在 Core / 主进程内完成。

#### 顶层加权公式

遍历所有启用账号的当前快照，对其每个非排除分组 `g` 执行第 5.3 节的窗口族推导，得到计分单元 `(w_g, r_{g,5h}, r_{g,weekly})`。按窗口族分别对有效单元加权汇总：

```text
W_5h     = Σ w_g  （仅累加 r_{g,5h} !== null 且 w_g > 0 的分组单元）
S_5h     = Σ (r_{g,5h} × 100 × w_g / W_5h)

W_weekly = Σ w_g  （仅累加 r_{g,weekly} !== null 且 w_g > 0 的分组单元）
S_weekly = Σ (r_{g,weekly} × 100 × w_g / W_weekly)

R        = min(S_5h, S_weekly)   （仅一条有有效得分时取该条）
```

`r` 为该分组在该窗口族的剩余比例，范围 0–1；全部有效分组加总满分为 100。单分组账号只产生 1 个单元，退化为按账号加权；所有 `w_g` 相同时退化为等权平均。月用量只用于组内折算，不形成 `S_monthly`，也不进入 `R` 的 `min`。

R 驱动托盘色与任务栏进度；两个环形进度分别展示 `S_5h` 与 `S_weekly`；卡片内各分组与进度条仍如实展示原始配额。

#### 各家档位来源与权重推定规则

**各供应商可获取字段：**

| 来源 | `usage.plan` 档位名 | 供应商内有序倍数与分组结构 | `quota.total` 是否真实容量 |
| --- | --- | --- | --- |
| GLM | 有（Lite / Pro / Max） | 单分组；周积分 10000 / 60000 / 140000，即 **1 : 6 : 14** | 有时有积分绝对值；周窗口偶发只有百分比，此时 total 写成 100 |
| Codex | 有（free / go / plus / prolite / pro / team / …） | 单分组；按套餐档位阶梯加权 | 否，只有 `used_percent`，total 固定 100 |
| Claude | 有（tier / plan / Max 5x 等） | 主分组 `default`（Pro=1、Max 5x=5、Max 20x=20）；`model-limits` 为附属限额，排除计分 | 否，utilization 0–100，total 固定 100 |
| OpenCode Go | 固定产品名 | 单分组，无分档 | 有，美元帽 $12 / $30 / $60，但只有一档产品 |
| Grok Build | 有 `subscriptionTier` | 单分组，按档位阶梯加权 | 否，只有 `creditUsagePercent` |
| GitHub Copilot | 有（free / pro / pro+ / max / …） | 单分组，按 AI Credits 月额度阶梯加权 | 有原始计数，跨供应商不可比 |
| Kimi Code | 有（free / go / 付费档） | 单分组；Free / Go 无额度窗口，不进入计分 | 部分窗口为比例池 |
| Antigravity | 有（Free / Plus / Pro / Ultra 5x / Ultra 20x 等） | **多独立分组**（`gemini_models` 与 `claude_and_gpt_models`；`other_models` 排除计分）；主分组以 Pro=1 为基线，各分组实际容量差异显著 | 否，`remainingFraction` 合成 total=1000 |

写入或调整 `descriptor.ts` 权重表的推定规则（具体数值只维护在各家 `descriptor.ts`，可随观测更新）：

1. 供应商已公布相对倍数 → 用公布值。
2. 名称里带明确倍率（`5x`、`20x`）→ 用该数字。
3. 免费、超轻量（`free` / `go` / `starter` / `lite`）→ 无官方比例时取 **0.1**；有官方比例时按官方比例（如 Antigravity 主分组官方 `1 Pro = 2 Plus = 4 Free`，Free 主分组为 **0.25**）。
4. 只有档位标识、无倍数：从低到高 **0.1 / 1 / 5 / 20**，对应 starter·lite / plus / pro / max·ultra。
5. 套餐未知或无公开信息 → **5**（中档）。
6. **多分组独立权重推定（以 Antigravity 为例）**：各分组权重使用与套餐 `multiplier` 相同的供应商基线刻度：
   - 主分组 `gemini_models`：使用该档位的基线 `multiplier`（官方 `1 Pro = 2 Plus = 4 Free` 仅适用于主 Gemini 用量，即 Free / Starter / Lite = 0.25、Plus = 0.5、Pro = 1、Ultra 5x = 5、Ultra 20x = 20）。
   - 独立第三方分组 `claude_and_gpt_models`：Pro 及以下档位（`pro`、`plus`、`free`、`starter`、`lite`）统一取 **0.1**；Ultra 档（`ultra-5x`、`ultra`）相当于 Pro 主分组，取 **1**。
   - 未来上游新增且未在 `groupMultipliers` 单独声明的独立分组：默认回退至当前档位 `multiplier`，确认真实额度比例后再单独配置。

运行时：`usage.plan` 经规范化（小写、折叠空白/`_`/`-`）后，先按声明顺序对字符串键精确匹配，再按声明顺序试正则。未命中的新字符串 `w_g = 5`，卡片展示名回退上游原文。卡片套餐名由主进程经快照 `planLabel` 下发，圆头标签贴在供应商名称右侧，账号标识单独一行。

### 5.3 缺窗口时的折算

折算规则在**单个独立分组内部**执行，不同分组之间互不影响。只允许从更长窗口折到更短窗口；缺更长窗口时该族按 `r = 1`（满分贡献），不从短窗口反推。折算按各家已公布的配额比例，弃用日历时长比（5/168）。

**周 → 5h 系数取 1/5。** 依据：

| 来源 | 5h / 周 | 口径 |
| --- | --- | --- |
| 智谱 GLM Coding Plan Lite / Pro / Max | **1/5** | 官方积分：2000/10000、12000/60000、28000/140000，三档相同 |
| GLM 历史 V2 套餐 | 1/5 | 官方约 80/400、400/2000、1600/8000 prompts |
| OpenCode Go | 2/5 | 产品美元帽 $12 / 5h 对 $30 / week |
| Claude Pro 实测（2026-10） | 约 1/12 | 一周约 12 个满 5h 窗口 |
| Claude Max 20x 实测 | 约 1/6.4 | 一周约 6.4 个满 5h 窗口 |
| Codex Plus | 约 1/3～1/2 | 官方只公布 5h 消息区间；社区称 2–3 个满窗口即可打空周额度 |
| 按日历 5 小时 / 168 小时 | 约 1/33.6 | 远小于所有已公布配额，弃用 |

采用 **1/5** 的原因：GLM 对 5h 与周均公布绝对额度且三档比例一致；OpenCode Go 的 2/5 偏松；Claude 的 1/12 用于仅周用量账号时会偏乐观。

单分组窗口推导条件与结果：

- **同时存在 session 与 week**：直接取各自组内最小有效剩余比例 `r_5h`、`r_weekly`；某族存在配额条目但有效读数全为 `null`（例如 Antigravity 汇总接口失败回退模型估算时 weekly 为 `null`）时，该族返回 `null`（计分时跳过该族，不伪造为 0 或 1）。
- **没有 5h 族、有周族**（例如当前 Grok Build 或仅含周窗口的独立分组）：`r_weekly = 周剩余比例`，`r_5h = min(1, r_weekly × 5)`（周剩余 > 20% 时 5h 为 100%，否则按 `r_weekly × 5` 线性折算）。
- **有 5h 族、没有周族**：`r_5h = 5h 剩余比例`，`r_weekly = 1`。
- **只有月用量**（无 5h 与周族）：`rawWeekly = r_monthly × 4`，`r_weekly = min(1, rawWeekly)`，`r_5h = min(1, rawWeekly × 5)`。月用量本身不进入 `R = min(S_5h, S_weekly)`。
- **无任何可识别窗口族**：返回 `{ session: null, weekly: null }`，该分组不产生计分单元。
- 无限额度（`unlimited: true`）且未给出有效剩余比例的配额按 `r = 1` 计。

#### 数值示例

**1. 单分组同权与跨档加权（既有规则不变）：**

- 同权双账号（`w` 均为 1）：A 的 5h 80%、周 40%；B 的 5h 20%、周 90% → `S_5h = 50`，`S_weekly = 65`，`R = 50`。
- GLM Lite（`w=1`）与 GLM Max（`w=14`），同上读数，`W=15` → `S_5h ≈ 24.0`，`S_weekly ≈ 86.7`，`R = 24.0`。
- 再加仅周用量账号 C（周剩余 50%、`w=1`，同权 N=3）：C 折算 5h 为 100% → `S_5h ≈ 66.7`，`S_weekly = 60.0`，`R = 60.0`；若 C 周剩余 10%，则 `r_5h = 0.50`。
- 仅月用量账号：月剩余 50% → 周 100%、5h 100%；月剩余 10% → 周 40%、5h 100%；月剩余 4% → 周 16%、5h 80%。

**2. Antigravity 多分组独立计分（新规则）：**

- **Google AI Pro 单账号**：`Gemini Models`（`w=1`）5h 100%、周 100%；`Claude and GPT models`（`w=0.1`）5h 0%、周 0%。总权重 `W = 1.1`：

```text
S_5h     = (1.00 × 100 × 1 + 0.00 × 100 × 0.1) / 1.1 ≈ 90.9
S_weekly = (1.00 × 100 × 1 + 0.00 × 100 × 0.1) / 1.1 ≈ 90.9
R        ≈ 90.9（绿色：充足）
```

- **Google AI Ultra 20x 单账号**：`Gemini Models`（`w=20`）与 `Claude and GPT models`（`w=1`），总权重 `W = 21`：
  - `Gemini Models` 100%、`Claude and GPT models` 0% → `S_5h = S_weekly = R = 2000 / 21 ≈ 95.2`（绿色：充足）。
  - `Gemini Models` 15%、`Claude and GPT models` 100% → `S_5h = S_weekly = R = (300 + 100) / 21 ≈ 19.0`（红色：紧张）。
- **跨账号混合**：Codex Plus（`default`，`w=1`，5h 80%、周 40%）+ 上述 Antigravity Pro 账号（`gemini_models` `w=1` 100%/100%，`claude_and_gpt_models` `w=0.1` 0%/0%），总权重 `W = 2.1`：

```text
S_5h     = (80×1 + 100×1 + 0×0.1) / 2.1 ≈ 85.7
S_weekly = (40×1 + 100×1 + 0×0.1) / 2.1 ≈ 66.7
R        ≈ 66.7（绿色：充足）
```

- **单组仅含周窗口的多分组账号**：若某独立分组仅返回周窗口（如剩余 60%），该分组在组内独立折算 `r_5h = min(1, 0.60 × 5) = 1.00`、`r_weekly = 0.60`，不与同账号其他分组的周窗口做 `min` 合并。

### 5.4 单卡状态与分组加权平均

单张用量卡片的整体状态值由 `PublicUsage.overallRemainingPercentage` 表达，驱动 `QuotaCard` 顶部 3px 状态色条（`cardTone`）、`UsageView` 总览区「需关注」（黄色，已启用且 `20 < overallRemainingPercentage ≤ 50`）与「告警」（红色，已启用且 `overallRemainingPercentage ≤ 20`）计数，以及「剩余从低到高」排序。

#### 计算归属与算法

Core 提供纯函数 `computeAccountOverallRemaining(snapshot, offeringId)`，由主进程 `toPublicUsage(snapshot, offeringId)` 在构造公开快照时统一计算并写入 `PublicUsage.overallRemainingPercentage`（各适配器落库时同步复用同一口径）。调整 `descriptor.ts` 中的分组权重或排除清单后，重启或重新读取快照即可对已缓存快照生效，无需等待上游刷新。

算法步骤：

1. 遍历 `snapshot.groups`，跳过命中 `isUsageGroupExcluded(offeringId, group.key)` 的分组。
2. 对每个保留分组 `g`，收集组内全部有效配额剩余百分比：`unlimited === true` 映射为 `100`；否则取有限且落在 `[0, 100]` 内的 `remainingPercentage`；忽略 `null` 与非法值。取组内最小值作为该分组剩余百分比 `p_g`（组内无有效读数时 `p_g = null`，跳过该分组）。
3. 查表获取分组权重 `w_g = groupMultiplier(offeringId, snapshot.plan, g.key)`。
4. 对所有 `p_g !== null` 且 `w_g > 0` 的分组求加权平均，并裁剪至 `[0, 100]`：

```text
P_card = Σ (p_g × w_g) / Σ w_g
```

无任何有效分组时返回 `null`（卡片顶部色条为灰色 `unknown`，不计入「需关注」与「告警」，排序时置于分段末尾）。

#### 设计取舍与边界说明

- **先组内取低、再组间加权，而非直接套用顶层窗口折算公式**：
  - 单分组账号（Codex、GLM、Claude 排除 `model-limits` 后、Grok Build、GitHub Copilot、Kimi Code、OpenCode Go）退化为唯一分组的 `p_default`，与卡片上实际展示的最低进度条保持一致。例如 GitHub Copilot 仅月度窗口剩 15% 或 OpenCode Go 月度窗口剩 10% 时，单卡顶条保持红色，不会被月→周折算拉成绿色。
  - 多分组账号中，组内 `p_g` 与 `QuotaCard` 折叠分组标题栏展示的百分比（`groupRemainingPercentage`，同步将 `unlimited: true` 视作 `100%`）口径一致，跨组按真实容量权重加权，避免低权重分组归零拖红整张卡片，也避免一个分组的充裕长窗口掩盖另一分组已耗尽的短窗口。
- **示例对照**：
  - Google AI Pro：`Gemini Models`（`w=1`）组内最小剩余 100%，`Claude and GPT models`（`w=0.1`）组内最小剩余 0% → `P_card = (100×1 + 0×0.1) / 1.1 ≈ 90.9%`（卡片顶部绿色，不计入「需关注」与「告警」）；同时卡片内 `Claude and GPT models` 的折叠摘要仍显示红色 `0%`，展开进度条仍为红色 `0%`。
  - Google AI Ultra 20x：`Gemini Models`（`w=20`）100%、`Claude and GPT models`（`w=1`）0% → `P_card ≈ 95.2%`（绿色）；若 `Gemini Models` 40%、`Claude and GPT models` 100% → `P_card ≈ 42.9%`（黄色，计入「需关注」）；若 `Gemini Models` 15%、`Claude and GPT models` 100% → `P_card ≈ 19.0%`（红色，计入「告警」）。
- **低额度系统通知口径不变**：`RefreshCoordinator.notificationCandidates` 仍按单条配额（`group.key:quota.key`）独立判定 ≤20% / ≤5% 与周期去重，本次设计不改变通知规则。

### 5.5 档位映射

托盘和任务栏按综合剩余 R 上色；每个环形进度按各自得分上色（`S_5h` 或 `S_weekly`）；单卡顶条与分组摘要按各自百分比上色，统一采用 50 / 20 边界：

| 得分 | 托盘（用 R）/ 该环填色 | 原生任务栏进度（用 R） |
| --- | --- | --- |
| > 50 | 绿色：充足 | `normal`（系统绿），进度 R / 100 |
| 20 < 得分 ≤ 50 | 橙色：关注 | `paused`（系统黄），进度 R / 100 |
| 5 ≤ 得分 ≤ 20 | 红色：紧张 | `error`（系统红），进度 R / 100 |
| 0 ≤ 得分 < 5 | 红色：紧张 | `error`（系统红），**进度固定 0.05** |

例如 `S_5h = 80`、`S_weekly = 40` 时 R = 40：托盘和任务栏为橙色，5h 环仍为绿色、周环为橙色。R < 5 时环形进度和托盘按真实值（环可显示 0%）；Windows 任务栏将进度长度固定在 0.05，保持红条可见。提示文案可写“即将耗尽”；R 表示加权综合剩余度，托盘文案写作“综合剩余”，避免与跨订阅可合并余额混淆。

### 5.6 用量概览环形进度与统计

在用量概览页标题行下方的独立总览区并排两个放大的环形进度（直径约 120px），左 session（5h）、右 week：

- 每个环心显示该条整数百分比（四舍五入）与「综合剩余」小字，环右侧标注「5 小时」「本周」及档位文案（充足 / 偏低 / 紧张 / 暂无数据）。
- 左环弧长与填色跟 `S_5h`，右环跟 `S_weekly`；不套用任务栏的 5% 下限。
- 无有效得分时该环显示「—」，灰色；无启用账号时两个环均为灰色空环，与托盘「暂无启用账号」一致。
- 数据不完整时，已算出的那条环保留对应档位色，缺少数据的环显示灰色。
- 总览区右侧 2×2 指标卡片展示四项账号级统计（标题行保留标题、说明与「刷新全部」）：
  - **已接入账号**：全部账号数；
  - **已启用**：已启用账号数；
  - **需关注**（替换原「计入评分」）：已启用且单卡加权剩余落入黄色关注档（`20% < overallRemainingPercentage ≤ 50%`）的账号数；数量 > 0 时应用警告态样式（`--status-warning-border` / `--status-warning-bg` / `--status-warning-fg`），为 0 时保持默认中性卡片样式；
  - **告警**（替换原「需关注」）：已启用且单卡加权剩余落入红色告警档（`overallRemainingPercentage ≤ 20%`）的账号数；数量 > 0 时应用危险态样式（`--status-danger-border` / `--status-danger-bg` / `--status-danger-fg`），为 0 时保持默认中性卡片样式。
- `PublicCompositeRemaining.scoredAccountCount` 保留在快照 DTO 中用于完整性判定（`status === "incomplete"`）与托盘提示，不单独占用总览区指标卡片；该计数维持账号粒度（启用账号只要至少有 1 个非排除分组产出有效窗口读数即计为 1，保证 `scoredAccountCount ≤ enabledAccountCount`）。

### 5.7 数据规则

- `R` 与 `overallRemainingPercentage` 均为纯计算派生：每次构造快照时由当前启用账号的可见分组用量推导，不缓存上一次综合得分。启动、定时刷新、手动刷新、增删账号、启停账号共用同一函数，相同输入始终得到相同结果。
- 禁用账号不参与顶层综合剩余，不计入 `enabledAccountCount` 与 `scoredAccountCount`。没有启用账号时托盘灰色、文案“暂无启用账号”，清除任务栏进度。
- 非有限数、超出 0–1 的 `r`、`null`、无快照都不作为有效比例。多分组账号中，某分组全部窗口读数无效时跳过该分组，不按 0 拉低 `R` 或 `P_card`；若某启用账号没有任何非排除分组产出有效窗口读数，该账号不计入 `scoredAccountCount`，且 `status` 标为 `incomplete`，由其余启用账号算出 `R`。
- 环形进度、托盘色和任务栏进度按本次算出的 `sessionScore` / `weeklyScore` / `remaining` 上色，`incomplete` 仅作为托盘提示后缀等状态说明，不改写档位。
- 刷新过程中保留上一次有效状态，不把任务进度动画与额度进度混用；刷新失败单独标注，不以红色额度档替代网络或认证错误。
- 旧快照若缺少 `groups` 数组，`toPublicUsage` 仍先归一为单组 `default`，随后走同一套单卡与顶层计算，无需数据库迁移。

托盘提示示例：`PolyQuota · 综合剩余 50% · 关注`。数据不完整且已有 R 时为 `PolyQuota · 综合剩余 50% · 关注 · 部分数据待刷新`，不显示原始账号标识或凭证。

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
  - 新增并导出 `computeAccountOverallRemaining(snapshot, offeringId)`，实现第 5.4 节的单卡分组加权平均算法。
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
