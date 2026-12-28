# PolyQuota 通用用量分析与订阅重新授权

**状态：核心与前后端已实施，待桌面端打包收尾。** 当前版本已支持千问 Token Plan 个人版的订阅额度、加油包和设备授权。本专项在额度卡上增加按需查询的「用量详情」，建立跨供应商的通用统计契约、多图表展示引擎和定向重新授权流程。首批接入千问 Token Plan 个人版的历史用量监控接口；其他供应商（包括具备年度日期热力图、汇总指标条、趋势折线与模型占比饼图的组合统计形态）只需在 Core 注册能力并映射公开契约，前端不新增供应商分支。

[千问用量与授权探索](../../common/exploration/alibaba-qwen-platforms.md#12-千问-token-plan-个人版的用量明细与授权时效2026-12-26)记录协议依据与覆盖范围，[千问接入设计](../../common/core/provider/alibaba-qwen/design.md)继续负责订阅状态与额度计算，实施排期与验收见[实施方案](./implementation-plan.md)。

## 1. 卡片入口与通用详情窗口

### 1.1 入口与额度语义

[额度卡](../../../apps/polyquota/ui/src/components/QuotaCard.vue)在已有重置机会、额外额度和普通附加信息之后增加一行「用量详情 · 查看图表」。一个账号最多一行。点击后进入占满窗口内容区的独立详情视图（左上角提供「返回」按钮），保留原列表滚动位置和页面筛选状态。返回后焦点回到触发入口；入口消失时回到卡片或用量列表。

| 信息 | 数据来源 | 点击行为 |
| --- | --- | --- |
| 套餐剩余条、综合评分和告警 | 现有 `PublicUsage.groups` 与服务端计算的比例 | 沿用现有额度规则 |
| 重置机会、额外额度和普通附加项 | `resetCredits`、`extraCredits`、`extras` | 沿用[快照详情](../usage-credits/design.md)，不发起历史请求 |
| 用量详情 | `PolyQuotaSnapshot.analyticsByAccountId` 投影入口 | 打开后按需查询统计数据，在弹窗内切换视角、筛选与图表类型 |
| 管理登录状态 | `PublicAccount.tokenExpiresAt`、`tokenExpiryWarningAt` 与账号操作 | 临近到期提示，到期或鉴权失效时引导定向重新授权，见第 6 节 |

额度条的分母是本期套餐总量。分析面板的分母是同一统计范围内、同单位可加分项的合计。用户在弹窗中切换视角、时间范围、维度或图表类型只影响弹窗，历史统计不进入套餐余额、综合评分、排序、告警通知、托盘进度或后台轮询。

### 1.2 通用详情窗口布局

详情窗口完全由服务端返回的结构驱动，按以下自上而下的区域组合，省略响应中未提供的区域：

1. **标题区**：展示账号公开名、统计时区（IANA 名称转可读标签）和数据获取时间。当响应声明多个顶层视角（`views`，例如「应用用量」「个人套餐」）时展示分段切换栏；仅一项或省略时不渲染视角栏。
2. **顶层 KPI 摘要条（`summaries`）**：仅用于呈现**全量累计（`lifetime`）或当前订阅周期内累计（`billing-cycle`）**的汇总指标（由供应商按自身接口支持情况择一提供，并在标题旁注明统计口径，不随下方短期时间窗口筛选跳变）。每项各自携带计量单位，可附带纯文本补充说明（如峰值日期）。若供应商不提供此类累计汇总则省略。
3. **全局筛选栏**：渲染未绑定 `sectionId` 的窗口和筛选维度。每个窗口固定跨度与粒度，用户只能选择服务端声明的组合。无筛选项时省略对应控件。切换视角或窗口时保留仍有效的筛选值，自动移除失效条件并给出轻量提示。
4. **内容分区（`sections`）与单维度单图原则**：按响应顺序渲染分区。**同一种数据的同一维度（相同指标、相同统计范围与聚合维度）只展示一个图表**，通过面板右上角的视图切换控件在合法图型间互切，不在同屏重复绘制多个等价图表；**不同维度可分开展示**（例如顶层全量/周期汇总、按日期聚合的时间序列面板、以及区间或指定某日的分类占比面板）。每个分区可携带可选的分区级 `summaries`（仅用于随该分区窗口变化的区间指标，与顶层累计汇总严格区隔）、局部窗口/维度控件，并声明排布模式：
   - `tabs`：分区内多个面板以页签切换，单面板直接显示标题；页签切换复用当前响应，不发请求。
   - `stack`：分区内多个面板纵向依次平铺，适用于将不同维度的面板纵向组合（如年度日活动热力图、短期趋势图与分类占比饼图）。
   - `grid`：宽屏双列并排，窄屏自动折回单列 `stack`。
   - 分区头部渲染绑定到该 `sectionId` 的局部窗口或局部维度控件（如「近 7 日 / 近 30 日」「Credits / 用量」「模型 / 工具」）。
5. **面板工具栏与图表切换**：每个可渲染数据的面板在右上角显示当前合法的图表类型切换控件（柱状图、折线图、饼图、日期热力图，规则见第 3.3 节），仅有一种合法视图时隐藏。多系列面板图例支持勾选显隐单个系列（至少保留一项可见），避免多模型叠加时视觉拥挤。
6. **浮动 Tooltip 明细与可读数据表**：不渲染底部常驻明细栏，改为在悬停、键盘聚焦或点击柱子/折线点/热力格/饼图扇区时，在对应位置附近展示自适应防溢出的浮动 Tooltip（包含时段/状态标记、合计、附注指标如缓存命中率、各系列颜色/数值/占比及子分项）。悬停预览、点击固定/取消固定、点击空白或按 `Esc` 取消固定（无固定 Tooltip 时按 `Esc` 返回列表）。区间级附注汇总（如区间缓存命中率）显示在面板标题栏。每个面板提供「查看表格」切换，以纯文本表格输出完整数据；超过 100 行时按 50 行分页展示。

## 2. 能力如何穿透到卡片

[公共用量 DTO](../../../packages/contract/src/common/dto/usage.ts) 中的 `UsageExtra` 只承载文本摘要和简单条目，[公开投影](../../../packages/core/src/public-api.ts) 按白名单字段复制。将历史序列塞进 `UsageExtra` 会让轮询快照膨胀且丢失类型约束。因此卡片仅复用附加信息的视觉位置，主快照只传轻量入口，统计数据走独立只读查询。

```mermaid
flowchart TB
    A["本地能力声明与订阅事实"] -->|"快照投影 (轻量入口)"| B["额度卡：用量详情入口"]
    B -->|"点击打开 / 变更筛选"| C["通用详情弹窗与四类图表引擎"]
    C -->|"viewId · windowId · filters"| D["PolyQuota Service 与 Hono"]
    D -->|"校验访问权、上下文与 binding"| E["Core 用量分析协调与契约校验"]
    E -->|"凭据检查 + 已解析查询范围"| F["供应商分析适配器"]
    F -->|"受控请求 / 安全下载"| G["供应商管理接口"]
    G -->|"原始统计报文"| F
    F -->|"规范化 axes · summaries · sections"| E
    E -->|"校验单位、时间轴与图表互切合法性"| D
    D -->|"脱敏 UsageAnalyticsResult"| C
```

### 2.1 供应商能力接口

在 [`ProviderUsageCapability`](../../../packages/core/src/providers/registry.ts) 与 [`UsageProviderAdapter`](../../../packages/core/src/ports.ts) 增加可选的 `analytics` 成员。供应商在各自的 `bundle.ts` 显式注册，沿用现有 `usage` 能力与 `registry.getUsage(account.provider)`，不为指标、模型、工具或视角引入全局枚举。

```ts
type AnalyticsDefinition = {
  version: string;
  timeZone: string;
  views?: Choice[];
  defaultViewId?: string;
  defaultWindowId: string;
  defaultSectionWindowIds?: Record<string, string>;
  windows: AnalyticsWindow[];
  resolveRange(
    windowId: string,
    nowMs: number,
    viewId?: string,
  ): { startMs: number; endMs: number };
  dimensions: (Choice & {
    allowAll?: boolean;
    defaultOptionId?: string;
    sectionId?: string;
    viewIds?: string[];
    options:
      | Choice[]
      | ((context: { viewId?: string }, signal: AbortSignal) => Promise<Choice[]>);
  })[];
};

interface UsageAnalyticsCapability {
  describe(account: Account, snapshot: UsageSnapshot | null): AnalyticsDefinition | null;
  query(
    account: Account,
    credential: CredentialEnvelope,
    query: ResolvedAnalyticsQuery,
    signal: AbortSignal,
  ): Promise<AnalyticsData>;
}
```

- `describe` 只读取账号、已提交的用量快照和本地声明，不得解密凭据、联网或依赖展示文案。无能力时返回 `null`。静态结构在注册时校验，账号相关限制在查询前重算。
- `AnalyticsDefinition` 仅存在于 Core。区间换算函数 `resolveRange` 和动态选项加载函数由适配器实现，传输层只接收解析后的数据。`defaultWindowId` 必须存在于 `windows`；当声明 `views` 时，`defaultViewId` 必须合法；窗口引用的 `dimensionIds` 必须已在 `dimensions` 声明；`allowAll: false` 的维度必须声明合法的 `defaultOptionId`。
- 能力目录、统计口径或面板结构发生不兼容变更时递增 `version`，使旧入口 `binding` 立即失效并重新拉取选项。
- `ResolvedAnalyticsQuery` 包含服务端解析完成的 `viewId`、主窗口与各局部窗口的 `{ windowId, grain, startMs, endMs }`、`timeZone` 以及经白名单校验的 `filters`。适配器负责上游鉴权、报文解包、去重、单位换算和派生指标计算；Core 统一校验数据不变量和图表互切合法性，产品服务按白名单投影。
- 公共统计契约（单位、时间轴、面板、图表类型、校验器）归 `packages/contract/src/common/`，Core 只依赖 `contract/common`。入口映射、请求信封与路由定义归 `packages/contract/src/polyquota/`。图表渲染与详情弹窗归 `apps/polyquota/ui/`，账号到期与定向重新授权界面归 `packages/shared-ui/`。Web 与 Electron 共用现有 [Service 与 Hono 路径](../../architecture.md)，GraphAgent 不挂载分析路由。

### 2.2 轻量入口与只读查询

在 [`PolyQuotaSnapshot`](../../../packages/contract/src/polyquota/dto/snapshot.ts) 增加 `analyticsByAccountId: Record<string, AnalyticsEntry>`，随可见账号与 `usageByAccountId` 同一修订提交。

```ts
type AnalyticsEntry = {
  binding: string;
  availability: Exclude<ActionAvailability, { state: "hidden" }>;
};

type AnalyticsSelection = {
  viewId?: string;
  windowId: string;
  sectionWindowIds?: Record<string, string>;
  filters: { dimensionId: string; optionId: string }[];
};

type UsageAnalyticsRequest = {
  accountId: string;
  binding: string;
  selection: AnalyticsSelection | null;
};
```

1. **绑定标识（`binding`）**：服务端对「产品 `instanceId` + 后端 `contextId` + `accountId` + 凭据记录修订 + `definition.version`」取不含秘密的摘要。共享模式使用 broker 的 `recordRevision`；私有模式由 [`CredentialVault`](../../../packages/core/src/credential-vault.ts) 按账号维护单调递增的凭据变更代次（仅在保存、替换、移除凭据时递增，不随用量刷新导致的 `account.updatedAt` 变化）。`binding` 用于识别过期视图，每次查询仍须独立核验账号可见性与访问权。
2. **入口判定**：先经过产品可见集合与 [`supportsSubscriptionUsage`](../../../packages/core/src/providers/usage-eligibility.ts)。普通推理 Key、未注册 `analytics` 或 `describe` 返回 `null` 的账号不出现在 `analyticsByAccountId` 中。支持分析但账号已停用、凭据锁定、缺失或已知登录过期的账号返回 `{ state: "disabled", reason }`。失去访问权时从映射中移除，已打开的弹窗同步清空并关闭。
3. **无供应商分支挂载**：`QuotaCard.vue` 读取 `analyticsByAccountId[account.id]` 生成本地判别项 `kind: "analytics"`。卡片和弹窗均不读取 `provider`、`offeringId`、`extras.key`、模型 ID 或供应商指标名。
4. **只读接口**：在 [`IPolyQuotaProductService`](../../../packages/contract/src/polyquota/service.ts) 新增 `queryUsageAnalytics(request): Promise<ServiceResult<UsageAnalyticsResult>>`，在[操作表](../../../packages/contract/src/polyquota/api.ts)新增 `POST /api/v1/polyquota/accounts/:accountId/usage-analytics/query`。路径使用 URL 编码的 `accountId`，请求体为 `{ binding, selection }`。响应沿用 `Cache-Control: no-store`，查询过程不触发额度刷新或业务库写入。
5. **首次与后续选择**：首次打开传 `selection: null`，服务端按 `defaultViewId`、`defaultWindowId`、`defaultSectionWindowIds` 以及必选维度的 `defaultOptionId` 解析默认选择，可缺省维度默认不限，一次返回可选视角、窗口、维度、生效选择和全部面板。后续请求提交完整选择，省略可缺省维度表示该维度「全部」。前端只能提交能力公开的短 ID，不能提交上游 URL、任意起止时间、查询表达式或上游账号标识。
6. **快照版本**：将 [`POLYQUOTA_SCHEMA_VERSION`](../../../packages/contract/src/polyquota/vocabularies.ts) 从 `7` 升至 `8`，同步更新 [Hono 入口](../../../apps/polyquota/src/server/http/create-hono-app.ts)、[应用服务](../../../apps/polyquota/src/server/polyquota-application-service.ts)、[UI 用量切片](../../../apps/polyquota/ui/src/services/slices/usage.ts)和演示服务。既有 SQLite 用量快照无需表结构迁移，`analyticsByAccountId` 在读时生成。

## 3. 通用统计契约与多图表模型

### 3.1 数据优先契约

契约区分**数据语义**（时间序列可加构成、时间序列独立趋势、分类可加构成、分类独立对比）与**展示视图**（柱状图、折线图、饼图、日期热力图）。多面板可以通过 `axes` 共享同一时间轴（避免重复传输并实现联动选中），也可以引用各自独立的时间轴（例如上方全年每日热力图与下方近 7 日趋势图并存）。

```ts
type Choice = { id: string; label: string };

type AnalyticsGrain = "minute" | "hour" | "day" | "week" | "month";

type UnitKind =
  | "tokens"
  | "count"
  | "credits"
  | "currency"
  | "duration-ms"
  | "duration-sec"
  | "days"
  | "percent"
  | "rate"
  | "custom";

type Unit = {
  id: string;
  kind: UnitKind;
  label: string;
  fractionDigits: number;
  currencyCode?: string;
};

type AnalyticsWindow = Choice & {
  grain: AnalyticsGrain;
  dimensionIds: string[];
  /** 省略表示作用于整个视角；填写时只作用于对应分区。 */
  sectionId?: string;
  viewIds?: string[];
};

type Dimension = Choice & {
  options: Choice[];
  /** 默认 true（提供“全部”）；false 表示始终单选一项（如“Credits / 用量”）。 */
  allowAll?: boolean;
  defaultOptionId?: string;
  sectionId?: string;
  viewIds?: string[];
};

type SummaryMetricDelta = {
  value: number;
  unit: Unit;
  polarity?: "up-good" | "down-good" | "neutral";
};

type SummaryMetric = {
  id: string;
  label: string;
  value: number | null;
  unit: Unit;
  secondaryText?: string;
  delta?: SummaryMetricDelta;
};

type Bucket = {
  startMs: number;
  endMs: number;
  state: "closed" | "partial" | "missing";
};

type AnalyticsTimeAxis = {
  id: string;
  grain: AnalyticsGrain;
  startMs: number;
  endMs: number;
  buckets: Bucket[];
};

type Series = Choice & {
  values: (number | null)[];
  /**
   * 仅适用于 `time-breakdown`：表达该系列内部可加子构成（如单个模型内的
   * 缓存输入 / 未缓存输入 / 输出）。只允许一层嵌套，禁止递归嵌套。
   */
  segments?: (Choice & { values: (number | null)[] })[];
};

type SummaryScope = "lifetime" | "billing-cycle";

type PanelAnnotation = Choice & {
  unit: Unit;
  values: (number | null)[];
  /** 整个轴范围内的汇总值（如加权缓存命中率），由适配器按原始分子分母计算。 */
  summaryValue?: number | null;
};

type CategoryItem = Choice & {
  value: number | null;
  annotations?: { id: string; label: string; value: number | null; unit: Unit }[];
};

type ChartType = "bar" | "line" | "pie" | "calendar-heatmap";

type TimeBreakdownPanel = Choice & {
  kind: "time-breakdown";
  axisId: string;
  unit: Unit;
  defaultChart: ChartType;
  allowedCharts?: ChartType[];
  defaultVisibleSeriesCount?: number;
  series: Series[];
  annotations?: PanelAnnotation[];
};

type TimeTrendPanel = Choice & {
  kind: "time-trend";
  axisId: string;
  unit: Unit;
  defaultChart: Exclude<ChartType, "pie">;
  allowedCharts?: Exclude<ChartType, "pie">[];
  defaultVisibleSeriesCount?: number;
  series: Series[];
  annotations?: PanelAnnotation[];
};

type CategoryBreakdownPanel = Choice & {
  kind: "category-breakdown";
  unit: Unit;
  defaultChart: "pie" | "bar";
  allowedCharts?: ("pie" | "bar")[];
  items: CategoryItem[];
};

type CategoryMetricPanel = Choice & {
  kind: "category-metric";
  unit: Unit;
  defaultChart: "bar";
  items: CategoryItem[];
};

type Panel =
  | TimeBreakdownPanel
  | TimeTrendPanel
  | CategoryBreakdownPanel
  | CategoryMetricPanel
  | (Choice & { kind: "empty"; unit?: Unit; reason: "no-data" | "not-reported" })
  | (Choice & { kind: "unavailable"; unit?: Unit; message: string });

type AnalyticsSection = {
  id: string;
  title?: string;
  layout: "tabs" | "stack" | "grid";
  summaries?: SummaryMetric[];
  panels: Panel[];
};

type AnalyticsData = {
  /** 顶层汇总 KPI 的统计口径：仅允许全量累计或当前订阅周期累计；提供 `summaries` 时必填。 */
  summaryScope?: SummaryScope;
  summaries?: SummaryMetric[];
  axes: AnalyticsTimeAxis[];
  sections: AnalyticsSection[];
};

type UsageAnalyticsResult = AnalyticsData & {
  accountId: string;
  binding: string;
  fetchedAt: string;
  timeZone: string;
  selection: AnalyticsSelection;
  views?: Choice[];
  windows: AnalyticsWindow[];
  dimensions: Dimension[];
};
```

| 对象 | 校验约束与安全上限 |
| --- | --- |
| 标识与文案 | 所有 `id` 非空、ASCII 安全短标识（`/^[a-zA-Z0-9._:-]{1,64}$/`）且在同级集合内唯一。`label`、`message`、`secondaryText` 只按纯文本渲染，禁止 HTML、脚本、公式表达式、任意样式或可执行链接 |
| 规模上限 | `views` ≤ 8、顶层与单分区 `summaries` 各 ≤ 12（顶层 `summaries` 非空时必须同时提供 `summaryScope`）、`sections` ≤ 8、总 `panels` ≤ 16、`axes` ≤ 8、单面板 `series` ≤ 24、单系列 `segments` ≤ 8、`annotations` ≤ 8、分类 `items` ≤ 24、单维度 `options` ≤ 256。单轴 `buckets` 上限按粒度控制：`minute` ≤ 1,500、`hour` ≤ 1,000、`day` ≤ 400、`week` ≤ 160、`month` ≤ 60 |
| 时间轴 | `timeZone` 必须为有效 IANA 名称，`fetchedAt` 为 UTC ISO 时间。`buckets` 严格递增、互不重叠、左闭右开 `[startMs, endMs)`，且全部落在 `[axis.startMs, axis.endMs]` 内。`axes` 只需包含被有效面板引用的轴（局部接口失败导致某面板降级为 `unavailable` 时可省略对应轴）。前端使用 `Intl.DateTimeFormat(..., { timeZone })` 格式化刻度，不用固定毫秒步长推算自然日 |
| 单位 | `fractionDigits` 取 `0..6` 整数。`kind === "currency"` 必须提供 3 字母 `currencyCode`。前端按 `unit.kind` 选择格式化器（如 `duration-sec`/`duration-ms` 格式化为「2 小时 1 分钟」或「80 ms」，`percent` 为「92.6%」，`rate` 为「65.2 tokens/s」），绝不推算汇率、价格或 Credits 折算率 |
| 数值 | 所有非 `null` 数值必须为有限数（`Number.isFinite`）。`tokens`、`count`、`days` 为非负安全整数；`time-breakdown`、`series.segments` 与 `category-breakdown` 的全部非 `null` 值必须 ≥ 0。`series.values.length`、`segment.values.length` 与 `annotation.values.length` 必须等于所引用轴的 `buckets.length`。若系列声明了 `segments`，同一桶内各 `segment` 非 `null` 之和必须与 `series.values[i]` 一致（允许浮点舍入误差 `1e-6`）。`state === "missing"` 的桶内所有系列、子分项与附注值必须为 `null` |

### 3.2 求和、派生指标与缺失值语义

1. **`time-breakdown`（可加时间构成）**：适配器保证系列间互斥、同单位、同覆盖范围且可跨时段相加。上游同时返回总量和分项时，用总量核对分项之和，不把总量作为额外系列；存在包含关系的分项先在适配器拆分（如输入拆成未缓存输入与缓存输入）。
   - 单个桶内所有系列均非 `null` 时，桶合计等于分项之和；分项占比以未舍入原值相除，仅展示时舍入。桶合计为 `0` 时显示 `0` 并省略百分比。
   - 桶内任一系列为 `null` 时，该桶不绘制完整堆叠柱、不计算分项占比、在日期热力图中按缺测/不完整格渲染；明细与表格保留已知分项并标注其余分项缺测。
   - 区间合计只累加全分项齐全的桶；若轴内存在 `missing`、`partial` 或含缺项的桶，汇总标签标为「已上报合计」并注明缺测/进行中桶数。无任何可汇总桶时显示「暂无可汇总数据」。
2. **`time-trend`（独立时间趋势）**：各系列彼此独立（如延迟 `p50` / `p95`、多指标均值）。前端不求和、不堆叠、不计算构成占比。不同计量单位必须分面板。
3. **`category-breakdown` 与 `category-metric`**：前者所有非 `null` 项均可相加，若存在 `null` 项则区间合计标「已上报合计」且不把缺失项折算为零；后者为非可加对比，不展示合计与饼图占比。
4. **`annotations`（附注派生指标）**：例如千问的「缓存命中率」或请求统计的「成功率」。由适配器按原始分子分母计算每个桶的值及区间加权 `summaryValue`，分母为零或任一输入缺测时返回 `null`。前端只读取并格式化展示，不对桶百分比做算术平均。
5. **空数据、零值与局部故障**：成功返回空结果时保留筛选控件和面板槽位，面板返回 `empty/no-data`（某类别完全未上报时返回 `empty/not-reported`）。确认的全零数据正常绘制零基线或零值热力格。单面板字段异常或校验冲突时，仅该面板降级为 `unavailable`，其余有效面板保持可用；若公共时间轴损坏或全部面板不可信，整次查询返回 `upstream`。

### 3.3 图表类型、合法互切矩阵与渲染规则

前端展示引擎统一内置四类核心图表（**柱状图 `bar`**、**折线图 `line`**、**饼图 `pie`**、**日期热力图 `calendar-heatmap`**），使用纯 Vue + SVG 与 `shared-ui` 主题 CSS 变量实现，不引入外部重型图表依赖。

```mermaid
stateDiagram-v2
    state "时间轴面板 (time-breakdown / time-trend)" as TimePanel {
        [*] --> bar: 默认或切回
        [*] --> line: 默认或切回
        [*] --> heatmap: 默认 (仅 grain=day)
        bar --> line: 始终可互切
        line --> bar: 始终可互切
        bar --> heatmap: grain=day
        line --> heatmap: grain=day
        heatmap --> bar: 始终可切回时间柱状图
        heatmap --> line: 始终可切回时间折线图
        bar --> pie_agg: time-breakdown 且多系列
        line --> pie_agg: time-breakdown 且多系列
        heatmap --> pie_agg: time-breakdown 且多系列
        pie_agg --> bar: 切回时间序列
        pie_agg --> line: 切回时间序列
        pie_agg --> heatmap: grain=day
    }

    state "分类构成面板 (category-breakdown)" as CatPanel {
        [*] --> pie_cat: 默认
        pie_cat --> bar_cat: 互切分类柱状图
        bar_cat --> pie_cat: 切回饼图
    }

    state "分类对比面板 (category-metric)" as CatMetric {
        [*] --> bar_only: 仅柱状图
    }
```

#### 合法互切矩阵与 Core 强约束

| 数据集语义 | 轴粒度条件 | 合法视图集合 | 互切与聚合语义 |
| --- | --- | --- | --- |
| `time-breakdown`（单系列） | `day` | `bar` ↔ `line` ↔ `calendar-heatmap` | `bar` 为普通柱；`line` 为单折线；`calendar-heatmap` 直接以该日值着色 |
| `time-breakdown`（多系列） | `day` | `bar` ↔ `line` ↔ `calendar-heatmap` ↔ `pie` | `bar` 为堆叠柱；`line` 为分系列折线（明细仍含桶合计与占比）；`calendar-heatmap` 按每日可加合计着色，选中日期展示全部分项明细；`pie` 按区间内全分项齐全的桶汇总各系列总量与占比 |
| `time-breakdown`（任意系列数） | `minute` / `hour` / `week` / `month` | `bar` ↔ `line`（多系列另含 `pie`） | 非日粒度不提供 `calendar-heatmap` |
| `time-trend`（单系列） | `day` | `line` ↔ `bar` ↔ `calendar-heatmap` | `bar` 为普通柱；`line` 为单折线；`calendar-heatmap` 直接以该日值着色 |
| `time-trend`（多系列） | `day` | `line` ↔ `bar` ↔ `calendar-heatmap` | `bar` 为**分组柱**（并排，禁止堆叠）；`calendar-heatmap` 顶部显示单系列选择器（默认首个系列），每次仅渲染所选单一序列的热度，禁止把不可加系列相加 |
| `time-trend`（任意系列数） | `minute` / `hour` / `week` / `month` | `line` ↔ `bar` | `bar` 为单柱或分组柱；禁止 `pie` 与 `calendar-heatmap` |
| `category-breakdown` | 无时间轴 | `pie` ↔ `bar` | `pie` 为环形图加占比列表；`bar` 为水平分类条形图。不支持 `line` 和 `calendar-heatmap` |
| `category-metric` | 无时间轴 | 仅 `bar` | 水平分类条形图，不展示总计与占比 |

Core 校验器在适配器返回后强制执行三条不变量：
1. `defaultChart` 必须属于该面板的合法视图集合。
2. 若适配器提供 `allowedCharts` 子集，时间面板中 `bar` 与 `line` 必须同时出现；只要包含 `calendar-heatmap`，其引用轴必须满足 `grain === "day"` 且同时包含 `bar` 与 `line`；`category-breakdown` 中 `pie` 与 `bar` 必须同时出现。省略 `allowedCharts` 时自动采用上表完整合法集合。
3. 前端在弹窗本次打开期间按 `panel.id` 记住用户手动切换的图表类型。当用户切换时间窗口导致原图表类型不再合法（例如从 `day` 下的 `calendar-heatmap` 切到 `hour` 窗口）时，自动降级为该面板的 `defaultChart`（若 `defaultChart` 也是 `calendar-heatmap`，则 `time-breakdown` 回退到 `bar`、`time-trend` 回退到 `line`）；返回 `day` 窗口时不覆盖用户的其他有效选择。在 `bar`、`line`、`calendar-heatmap` 之间切换时，**保持当前选中的 `bucketIndex` 与聚焦系列不变**，且绝不触发网络请求。

#### 四类图表的渲染与交互规范

- **配色与图例交互**：系列颜色由稳定系列 ID 按顺序从主题变量 `--chart-series-1..8`（循环带纹理/点型区分）分配，零值或暂时隐藏的系列不改变其余系列配色。多系列时间面板图例支持点击勾选显隐单个系列（至少保留 1 项可见）；当面板声明 `defaultVisibleSeriesCount` 且系列总数大于该值时，初始勾选前 N 项并提供一键「重置/全选」，取消勾选不触发网络请求。明暗与自定义主题下均满足文本与图形对比度要求。
- **柱状图（`bar`）**：
  - 时间轴下按桶等距排布：无 `segments` 的 `time-breakdown` 渲染为单根堆叠柱（单系列退化为普通柱）；当 `time-breakdown` 的系列携带 `segments`（如每个模型内再拆「缓存输入 / 未缓存输入 / 输出」）时，每个可见系列并排成组、组内按 `segments` 堆叠（子层以该系列主色的明暗阶区分）；`time-trend` 始终渲染并排分组柱，禁止堆叠。
  - 桶数 ≤ 120 保留柱间空隙，桶数 > 120（如千问「今天 · 按分钟」1,440 桶）自动切换为紧凑无隙条，使用单一透明 SVG 指针层按水平坐标反算 `bucketIndex`，避免创建上千个独立交互事件监听器，X 轴刻度自适应稀疏到 6–10 个标签。
  - `partial` 桶在顶部与填充层叠加细斜纹或虚线描边；`missing` 桶或分项不全的 `time-breakdown` 桶渲染等宽虚线空槽，不画零高实柱。
  - 分类轴下采用水平条形图，左侧标签截断带完整 tooltip，右侧显示数值与（可加时的）占比。
- **折线图（`line`）**：
  - 仅在连续有效点之间连线，遇到 `null` 或 `missing` 桶处断开路径；左右均缺测的孤立有效点渲染实心圆点，避免单日活跃数据消失。当系列携带 `segments` 时，折线绘制各系列主值 `values`，浮动 Tooltip 同步展示该桶下各系列的 `segments` 子构成。
  - 曲线采用单调三次 Hermite 插值（Monotone Cubic），保证非负指标不会在零基线附近出现过冲负值；密集桶（> 120）自动切回直线段以降低路径复杂度。
  - 若末桶为 `partial`，连接至该桶的线段采用虚线，提示统计仍在进行。
- **饼图 / 环形图（`pie`）**：
  - 采用环形图（与现有 [`UsageScoreRings.vue`](../../../apps/polyquota/ui/src/components/UsageScoreRings.vue) 视觉一致），环心展示总量与单位，右侧（窄屏移至下方）展示分项颜色圆点、名称、格式化数值与占比。
  - `0` 值项不占扇区，仍在列表中显示 `0`。区间总量为 `0` 或无有效可汇总桶时渲染中性空环轨，环心显示 `0` 或「暂无可汇总数据」，禁止产生 `NaN` 弧路径。
  - 当非零分项超过 8 项时，第 8 项之后且单占比 < 1% 的长尾在环图中合并为「其他」扇区，列表与可读表格仍保留全部原始分项。扇区与列表项双向悬停高亮、点击固定。
- **日期热力图（`calendar-heatmap`）**：
  - **仅保留 7 行满格按日模式**：每格严格代表 `result.timeZone` 下的 1 个自然日，矩阵固定为 **7 行 × 周列（从左到右按周递增）**，首日星期取浏览器区域设置默认值（`Intl.Locale` 的 `weekInfo.firstDay`）。左侧完整标注全部 7 个英文星期缩写（如 `Sun`–`Sat` 或 `Mon`–`Sun`），底部按每月 1 日（或首落入日）所在列标注月份标签（跨年时在 1 月前标年份）。**每一周列均渲染满 7 格**，超出 `[axis.startMs, axis.endMs)` 的首尾日期渲染为弱化的范围外不可交互占位格，保持规整矩形与横纵等宽像素间距。热力图模式下不显示系列芯片图例，将五档热度色阶说明（`少 L0..L4 多` + 缺测/进行中）置于左上角图例栏（多系列 `time-trend` 的单系列选择器同栏紧邻展示）。不提供按周柱高或累计柱高的热力图变形；若需查看按周或趋势形态，直接切换窗口粒度或切换为时间轴柱状图 / 折线图。
  - **尺寸自适应**：短跨度（≤ 45 天，如近 7 天、近 30 天）使用较大方格并居中紧凑排布；长跨度（如 52 周全年活动矩阵）采用等分可收缩列（`repeat(N, minmax(0, 1fr))` 配合 `aspect-square`），在常规弹窗宽度内一次完整呈现，不引入嵌套横向滚动条；仅在极窄视口下格子低于 8px 最小尺寸时回退到横向滚动并默认对齐最新一周。
  - **五档热度色阶（`--chart-heat-0..4`）**：
    - `L0`：已确认的 `0` 值。
    - 缺测 / 分项不全：中性斜线填充格 + 虚线描边，明确区别于 `L0`。
    - `partial`（当天进行中）：按当前数值着色，同时叠加强调色虚线边框。
    - `L1..L4`（正值）：取所有正值桶集合 $V^+$。若 $V^+$ 中唯一正值不超过 4 个，按升序直接对应 `L1..Lk`；否则计算 $V^+$ 的 $P_{25}$、$P_{50}$、$P_{75}$ 分位数作为阈值（`<= P25` 为 `L1`，`<= P50` 为 `L2`，`<= P75` 为 `L3`，`> P75` 为 `L4`），防止单日极端峰值把日常活动全部压成最低色阶。底部图例展示「少 `L0..L4` 多」，存在缺测或进行中桶时附带对应图例项。
  - **交互与无障碍**：悬停预览、点击固定日期并通过浮动 Tooltip 展示当日合计、分项占比与 `annotations` 附注计数；键盘支持 `↑`/`↓` 移动 ±1 天、`←`/`→` 移动 ±1 周、`Home`/`End` 跳至首个/末个有效日。

### 3.4 通用性验证：跨供应商场景对照

以下两个非千问场景用于验证契约与组件无需供应商分支即可覆盖异构统计形态。

#### 场景 A：ZCode 应用用量与 BigModel / Z.AI Coding Plan 统计（对照 `references/zcode` 源码验证）

对照 `references/zcode/packages/shared/src/usage-stats.ts`、`bigmodelUsageMonitorMapper.ts`、`AppUsagePanel.tsx` 与 `CodingPlanUsagePanel.tsx`，两个真实数据形态均无需前端特化即可完整映射：

| 真实面板 / 区域 | 通用契约表达 | 前端通用渲染与互切行为 |
| --- | --- | --- |
| 顶层「应用用量 / 个人套餐」 | `views: [{ id: "app-usage", label: "应用用量" }, { id: "coding-plan", label: "个人套餐" }]` | 标题栏分段切换，切换后传 `selection.viewId` 重查 |
| 活动 KPI 条（5 项，汇总维度） | `summaryScope: "lifetime"`（仅支持周期汇总的供应商取 `"billing-cycle"`）+ 顶层 `summaries`：累计 Token（`tokens`）、峰值 Token（`tokens`，`secondaryText` 放 `peakDailyTokensDate`）、累计/最长时长（`duration-ms`）、当前连续天数（`days`）、最长连续天数（`days`） | 顶层等分 KPI 卡片条并标明「全量累计」或「本周期累计」，不随下方局部范围筛选变化 |
| Token 活动热力图（全年按日维度） | 分区 `activity`（`layout: "stack"`）；面板 `time-breakdown`，引用 365 天轴 `axisId: "year-daily"`，`defaultChart: "calendar-heatmap"`，`annotations` 携带每日对话轮次/工具调用数 | 仅展示 7 行按日 52 周等分热力图（不做每周/累计列高变形）；可通过面板右上角切换按钮在「日期热力图 ↔ 柱状图 ↔ 折线图」三向互切，明细同步展示当日轮次/工具数 |
| 应用用量：日期聚合维度 + 区间占比维度 | 分区 `range-detail` 挂局部窗口 `last-7-days` / `last-30-days`；按**日期聚合**的面板 1 为多模型 `time-breakdown`（`defaultChart: "line"`，单图可互切 `bar`/`calendar-heatmap`）；按**模型占比**的面板 2 为 `category-breakdown`（`defaultChart: "pie"`，单图可互切 `bar`） | 两个面板分属不同维度（日期序列 vs 模型占比）可独立呈现，同一维度各自只展示一个图；悬停/点击日期序列中任意一天时，浮动 Tooltip 同步给出该日各模型占比 |
| Coding Plan 详情：局部摘要条 + 指标/对象切换 + 模型子构成柱 | 分区 `detail` 携带分区级 `summaries`（缓存命中率 / 总 Credits / 日均 Credits，含 `delta` 涨跌幅）、局部必选维度 `metric`（`Credits / 用量`）与 `subject`（`模型 / 工具`）；模型面板使用 `time-breakdown` + `defaultVisibleSeriesCount: 3`，每个模型 `series` 携带 `segments`（`cached-input` / `uncached-input` / `output`） | 分区顶部渲染带涨跌色的 3 张摘要卡；图例默认勾选前 3 模型并支持勾选切换；柱状图呈模型分组 + 内部 3 层子构成堆叠，支持切换为折线图、日期热力图或模型占比饼图 |
| Coding Plan 健康度（近 7 天解码速度） | 分区 `health` 引用独立 7 天轴 `axisId: "health-7d"`；面板 `time-trend`，`unit: { id: "tps", kind: "rate", label: "tokens/s", fractionDigits: 1 }`，`series`: `pro-max-decode` / `lite-decode` | 独立 7 天折线图（可切分组柱或单系列热力图，禁用饼图）；若健康接口独立失败则仅该面板降级为 `unavailable` 且 `axes` 省略 `health-7d`，不影响上方活动与详情区 |

#### 场景 B：按地区筛选的请求构成与延迟趋势

| 面板 ID 与标题 | 契约类型与单位 | 系列与值 | 前端通用渲染与互切行为 |
| --- | --- | --- | --- |
| `requests` 请求构成 | `time-breakdown`，`count`（次），`day` 轴，默认 `bar` | `ok` 成功 `[8, 6]`、`failed` 失败 `[2, 0]` | 堆叠柱（高 10 和 6，区间合计 16）；支持互切 `line`、`calendar-heatmap`（按日合计 10/6 着色）与 `pie`（区间成功 87.5% / 失败 12.5%） |
| `latency` 响应延迟 | `time-trend`，`duration-ms`（毫秒），`day` 轴，默认 `line` | `p50` 中位数 `[80, 75]`、`p95` 第 95 百分位 `[260, null]` | 两条独立折线，第二天只显示中位数；切 `bar` 渲染**分组柱**而非堆叠；切 `calendar-heatmap` 弹出系列选择（`p50` 或 `p95`）逐系列着色；禁用 `pie` |

新增上述供应商时只需在 Core 实现 `UsageAnalyticsCapability`，UI 不增加任何供应商字典、字段名或条件分支。

## 4. 查询执行、合并、缓存与错误

### 4.1 读取顺序

1. **应用服务校验**：验证产品实例、当前后端上下文、可见账号集合、账号启停状态、订阅资格和 `binding`。重算 `describe`，拒绝未知 `viewId`、未知窗口、重复维度、不适用的分区窗口或越权选项。动态目录只在打开详情或需要校验筛选值时读取；默认查询（无维度筛选）不依赖动态目录可用性。目录拉取失败时仍允许查全部，已有筛选项失效时要求用户重选，禁止静默扩大查询范围。
2. **Core 协调执行**：在 [`RefreshCoordinator`](../../../packages/core/src/refresh-coordinator.ts) 新增只读分析查询方法，复用同账号串行队列与 `withCurrentCredential` 凭据路径。入队后再次核验上下文与可见性。具备主动刷新协议的账号沿用现有轮换策略，共享模式遵守[记录级更新许可](../../common/core/credential-sharing/design.md)；无刷新协议的账号直接校验有效期。分析查询不调用 `refreshAccount`，不写入 `UsageSnapshot`。
3. **适配与契约校验**：适配器在单次可取消预算内获取并映射数据。Hono 请求取消（`c.req.raw.signal`）、服务停止和绑定失效均触发 `AbortSignal`。Core 校验返回数据的体积、轴长度、数值合法性、图表互切不变量后再投影。返回前复核访问权、绑定和凭据修订；若本次凭据轮换导致 `binding` 变化，重读新绑定后最多自动重查一次，连续变更则提示用户重新打开。
4. **隔离与隐私**：成功结果只返回给本次弹窗。若过程中发生凭据轮换，按原机制发布账号失效事件。分析数据不进入 SSE、日志、SQLite 快照、凭据库或浏览器本地存储。响应与错误不暴露原始报文、签名 URL、网关诊断或任何秘密字段。

### 4.2 请求合并与失效

- **服务端在途合并**：请求键由 `backendContextId + accountId + binding + viewId + 解析后主/局部窗口起止与粒度 + 排序后的 filters` 构成。仅合并相同键的在途请求；所有等待者都取消时才中止上游请求。不同账号和不同后端上下文严格隔离，权限检查早于合并复用。
- **前端状态与竞态防护**：弹窗只保留当前条件结果。切换页签、切换图表类型（`bar`/`line`/`pie`/`calendar-heatmap`）、悬停、键盘移动和打开表格均不发网络请求。切换视角、窗口、维度、主动重试或重开弹窗时递增请求代次，晚到的旧响应直接丢弃。
- **失效清理**：关闭弹窗时中止在途请求并释放数据。收到账号移除、后端切换、共享授权撤销或断连事件时立即清空数据并关闭弹窗。重连后先同步快照，拒绝旧实例响应。仅 `binding` 变化时清空旧数据并重读入口。后台定时额度轮询不触发历史查询。

### 4.3 可见状态矩阵

| 场景 | 弹窗或卡片行为 |
| --- | --- |
| 首次加载 / 切换条件 | 显示当前目标条件与加载态，随时可关闭；旧条件数据不显示在新标题下 |
| 成功但空数据 / 局部缺测 | 按第 3.2 节区分 `empty/no-data`、`empty/not-reported`、局部缺测与确认零值，保留筛选操作 |
| `validation`、`capability-unavailable` | 提示选项已过期或能力变更，重新拉取入口与选项；能力消失时关闭弹窗 |
| `network`、`rate-limit`、`upstream` | 在弹窗内显示脱敏错误，按 `retryable` 提供重试；同条件旧数据可标出原获取时间继续查看，错误不回写额度卡 |
| `authentication` | 清空详情数据，按第 6 节展示「重新授权」恢复入口；保留额度卡上次成功快照与时间，不将登录过期解释为额度耗尽 |
| `permission`、`access-denied`、`stale-context`、`stale-binding`、`service-unavailable` | 清空当前结果并同步账号/后端状态；权限不足不循环发起设备授权，共享后端不可用时不自动回切私有库 |

## 5. 首个适配器 · 千问 Token Plan 个人版

### 5.1 适用判定、窗口与模型目录

[阿里云组合工厂](../../../packages/core/src/providers/alibaba/bundle.ts)只为 `aliyun-token-plan-subscription` 的 `device-code` 账号注册 `analytics` 能力。由适配器依据已提交的个人版订阅快照判定：[`toUsageSnapshot`](../../../packages/core/src/providers/alibaba/adapter.ts) 在个人版订阅生效时将 `tier` 写入 `plan`，未订阅或已到期时为空；无快照或 `plan` 为空时 `describe` 返回 `null`。不强依赖已知档位表命中，也不要求当前存在周或月额度条。未来若同一接入点扩展团队版，先增加显式版本判别后再开放团队统计。

默认视角为单视角（省略 `views`），统计时区固定 `Asia/Shanghai`，提供以下 5 个全局窗口：

| 窗口 ID | 展示名 | `Asia/Shanghai` 区间（左闭右开） | `step`（秒） | `grain` | 支持维度 | 面板合法视图 |
| --- | --- | --- | --- | --- | --- | --- |
| `last-30-days` | 近 30 天 · 按天（默认） | 今日向前 29 天 00:00 至明日 00:00 | 86,400 | `day` | `model`（可全部） | `bar` ↔ `line` ↔ `calendar-heatmap` ↔ `pie` |
| `last-7-days` | 近 7 天 · 按天 | 今日向前 6 天 00:00 至明日 00:00 | 86,400 | `day` | `model`（可全部） | `bar` ↔ `line` ↔ `calendar-heatmap` ↔ `pie` |
| `today-hourly` | 今天 · 按小时 | 今日 00:00 至明日 00:00 | 3,600 | `hour` | 无（全部模型） | `bar` ↔ `line` ↔ `pie` |
| `last-30-days-hourly` | 近 30 天 · 按小时 | 与近 30 天相同 | 3,600 | `hour` | 无（全部模型） | `bar` ↔ `line` ↔ `pie` |
| `today-minute` | 今天 · 按分钟 | 与今天相同 | 60 | `minute` | 无（全部模型） | `bar` ↔ `line` ↔ `pie` |

- `model` 维度选项取自[千问公开目录](../../../packages/core/src/protocols/qianwen/catalog.ts)中 `edition === "PERSONAL" || edition === "BOTH"` 的条目（同时兼容个人独享与个人/团队共用型号），按目录顺序展示模型名称与稳定 `modelId`。目录只提供可筛选候选，不代表账号历史活跃模型或推理 Key 权限。
- 选中「全部模型」时请求省略 `reqDTO.models`；单选时传 `reqDTO.models: [modelId]`。小时与分钟窗口首期仅提供全部模型，不逐模型遍历请求。

### 5.2 管理请求与安全 OSS 下载

按[探索报告第 12.1 节](../../common/exploration/alibaba-qwen-platforms.md#121-历史用量走管理接口)独立实现 `getModelMonitorDataWithOss` 调用与解析，复用 [`callQianwenFlatApi`](../../../packages/core/src/providers/alibaba/qianwen-management-api.ts) 与账号已保存的客户端身份选项。不调用外部 CLI，不引入其运行时代码。

1. **请求构造与超时**：复用千问适配器的管理令牌有效期校验（过期直接报 `authentication` 不发网络请求）。调用 `callQianwenFlatApi` 时传 `product: "sfm_bailian"`、`action: "BroadScopeAspnGateway"`、`params: { Api: "zeldaEasy.bailian-telemetry.platform-model.getModelMonitorDataWithOss", V: "1.0", Data: JSON.stringify(...) }`。`Data` 包含 `cornerstoneParam`（`domain: "cli.qianwenai.com"`、`consoleSite: "QIANWENAI"`、`console: "ONE_CONSOLE"`、`xsp_lang: "zh-CN"`、`protocol: "V2"`、`productCode: "p_efm"`）与 `reqDTO`（`productMode: "TokenPlanPersonal"`、`startTime`、`endTime`、`step`、`metricFilters: [{ aggMethod: "sum", metricName: "model_usage" }]`，单选模型时附带 `models`）。与下载阶段共享 35 秒总超时预算（`AbortSignal.timeout` / 截止时间传递）。
2. **三层信封校验**：`callQianwenFlatApi` 校验外层 `code === "200"` 返回 `data` 后，依次核验网关成功标记（兼容小写布尔 `success` 与上游实际返回的 PascalCase `Success` 布尔/`"true"`/`"false"` 字符串，并校验 `HttpStatus` 与 `ErrorCode`/`errorCode`）、`DataV2.ret[0]` 以 `"SUCCESS::"` 开头（鉴权错误码归类为 `authentication`）、`DataV2.data.success === true`，再读取业务对象 `DataV2.data.data`。接受合法的 `originData` 数组或非空字符串 `dataDownloadUrl`；两者同时缺失、同时冲突（如非空数组与 URL 并存且形态异常）或类型非法时返回 `upstream`。内联空数组为合法空结果。
3. **受控 OSS 下载**：由独立下载函数发起 GET 请求：
   - 仅允许 `https:` 协议、默认端口（443 或省略）和已核准的阿里云 OSS 主机后缀（`.aliyuncs.com` 且符合 OSS 域边界，拒绝任意第三方主机）。
   - 拒绝 URL 中的 `username`/`password`、禁止自动跟随重定向（`redirect: "error"`）、拒绝回环/私网/链路本地目标。
   - 不携带 `Authorization`、`Cookie`、千问客户端头或管理请求体。
   - 内联响应与 OSS 下载流均按实际读取字节数限制上限为 **16 MiB**，超限立即中止流并返回 `upstream`。
   - OSS 返回 403/404 或下载超时仅视为本次详情读取失败（`upstream`，可重试），用户重试时重新调用管理接口获取新地址；OSS 403 不触发订阅账号重新授权。签名 URL、原始异常 URL 与下载正文均不得写入日志或公开错误。

### 5.3 从原始序列到面板与缓存命中率

单分区 `section { id: "qwen-usage", layout: "tabs" }` 包含两个面板（默认展示「模型用量」，次选「工具用量」），共享单条时间轴 `axisId: "primary"`。

解析规则：按 `labels.unit` 与 `labels.usage_type` 匹配指标，核对 `metricName === "model_usage"`、`aggMethod === "sum"`、`step` 等于请求步长且点值为有限非负整数。将每个点 `timestamp - step * 1000` 得到桶起点，按起点对齐至请求区间生成的桶序列。允许乱序点，禁止按数组下标位置拼接。同一指标同桶重复点、未知标签导致的同名冲突、越界或未按步长对齐的时间戳一律判定为数据异常。未到达的未来桶不渲染数据（截断至当前桶或标记 `missing`），覆盖当前时刻的桶标 `state: "partial"`。

| 面板（按页签顺序） | 语义、单位与默认图 | 系列顺序与映射规则 | 附注指标（`annotations`） |
| --- | --- | --- | --- |
| `tokens` 模型用量 | `time-breakdown`，`tokens`（Tokens，0 位小数），默认 `bar` | 1. `uncached-input`（未缓存输入：`input_tokens - cached_tokens`）<br/>2. `cached-input`（缓存输入：`cached_tokens`）<br/>3. `output`（输出：`output_tokens`）<br/>核对 `cached_tokens <= input_tokens` 且 `input_tokens + output_tokens === total_tokens` | `cache-hit-rate`（缓存命中率，`percent`，1 位小数）：单桶在 `input_tokens > 0` 且两项均非 `null` 时取 `cached_tokens / input_tokens * 100`，否则 `null`；区间 `summaryValue` 取区间内所有齐全桶的 `sum(cached_tokens) / sum(input_tokens) * 100` |
| `tools` 工具用量 | `time-breakdown`，`count`（次，0 位小数），默认 `bar` | 1. `code-interpreter`（代码解释器：`code_interpreter_count`）<br/>2. `i2i-search`（图搜图：`i2i_search_count`）<br/>3. `t2i-search`（文搜图：`t2i_search_count`）<br/>4. `web-extractor`（网页抓取：`web_extractor_count`）<br/>5. `web-search`（网页搜索：`web_search_count`） | 无 |

千问特有的稀疏省略规则仅在千问适配器内收敛：
- 当成功返回至少一条已知工具序列时，其余已知工具**整条序列缺失**可在已有工具观测的桶范围内补 `0`；若全部工具序列均未返回，该面板返回 `empty/not-reported`。
- 当 `input_tokens`、`output_tokens`、`total_tokens` 齐全且 `input_tokens + output_tokens === total_tokens`、`cached_tokens` 整条序列被上游省略时，按千问稀疏规则将对应观测桶的缓存输入记为 `0`（未缓存输入等于 `input_tokens`）。
- 已返回序列的中间缺失桶始终保持 `null`，不补零。必要序列（`input_tokens`、`output_tokens`、`total_tokens`）缺项时保持缺测语义；数值违背校验等式（如 `cached_tokens > input_tokens` 或 `input + output !== total`）时仅将 `tokens` 面板隔离为 `unavailable`。
- 若上游新增汇总字段（如 `tool_count`），未经明确核对前只作校验，不与分项叠加。严禁由 Token 或工具次数推算套餐 Credits 扣费比例。

## 6. 管理登录到期可见性与定向重新授权

### 6.1 到期可见性

[供应商管理页](../../../packages/shared-ui/src/providers/ProvidersPage.vue)已具备 `tokenExpiresAt` 展示位，当前 [`CommonProviderApplicationService.projectAccount`](../../../packages/core/src/provider-application-service.ts) 固定传入 `null`。此次统一两个视图的到期投影语义：

- 服务端通过 [`CredentialService.knownExpiry`](../../../packages/core/src/credential-service.ts) 投影已观察到的有效期：在授权保存、正常读取凭据与轮换成功时缓存观察值，按当前后端、授权变化与凭据记录修订失效。列表投影不触发批量解密；未观察到时返回 `null`，界面省略倒计时。
- 在 [`PublicAccount`](../../../packages/contract/src/common/dto/account.ts) 增加可选字段 `tokenExpiryWarningAt?: string | null`。供应商账号能力可声明 `expiryWarningLeadMs`（千问按官方 CLI 取 4 小时 = `14_400_000` ms）；仅当 `tokenExpiresAt` 已知且声明了提前量时，服务端返回 `expiresAt - leadMs` 的 UTC ISO 时间。前端在跨越提醒点或到期点时本地重算状态，窗口唤醒后重新校准；提醒状态不阻断有效调用。
- 区分四类时间：管理登录到期、设备验证链接到期、订阅周期到期、额度重置时间，分别独立展示。管理登录已过期或上游明确返回鉴权失效时，额度卡保留上次成功快照及获取时间，显示「登录已过期 / 需重新授权」并停止依赖该凭据的出站请求。

### 6.2 绑定已有账号的定向重新授权

在 `PublicConnectionSummary.actions` 新增公共操作 `reauthorize`，与 `refreshCredentials` 并列投影：具备主动刷新协议的账号保留「刷新令牌」，支持写前身份核验的账号声明 `reauthorize`（千问个人版仅声明 `reauthorize`）。供应商管理页账号行、额度卡到期提示和详情窗口 `authentication` 错误共用同一重新授权入口；只读或共享受限后端返回 `disabled` 及可读原因，前端不按供应商分支。

```mermaid
sequenceDiagram
    participant UI as 卡片 / 详情 / 供应商页
    participant S as CommonProviderApplicationService
    participant P as 授权适配器 (AuthFlow)
    participant V as CredentialService
    UI->>S: startAuth({ offeringId, method, options, target: { accountId, expectedRecordRevision } })
    S->>S: 校验写权限、上下文、目标账号与 reauthorize 能力
    S->>P: 沿用目标接入点、认证方式与已确认选项
    P->>P: 检查已存账号身份，无法识别时提示删除后重新添加并终止流程
    P-->>S: 创建绑定目标的授权会话
    S-->>UI: 返回设备验证链接与过期时间
    UI->>S: 用户完成验证，请求完成会话
    S->>P: 换取新凭据（暂缓落盘）
    P->>P: 在账号队列内重查目标可见性、写权限、稳定身份与记录修订
    alt 身份一致且修订匹配
        P->>V: saveAccount(原账号元数据, 新凭据, expectedRecordRevision)
        V-->>P: 提交成功或修订冲突
        P-->>S: 返回更新后的账号或 stale-binding
        S-->>UI: 使旧凭据、二级令牌与分析绑定失效并刷新视图
    else 身份不符 / 无法核实稳定身份
        P-->>S: 放弃新凭据，返回错误
        S-->>UI: 保留原账号不变，提示确认登录账号
    end
```

1. **契约扩展**：在 [`StartAuthRequest`](../../../packages/contract/src/common/dto/auth.ts) 增加可选 `target?: { accountId: string; expectedRecordRevision: string }`，沿用 `service.providers.startAuth`、`CommandContext` 与现有会话轮询端点。省略 `target` 保持普通添加行为；收到 `target` 但目标账号或服务不支持定向重授权时直接拒绝。
2. **会话绑定**：授权会话在服务端固定 `target.accountId`、后端 `contextId`、`expectedRecordRevision` 与目标账号当前的稳定身份。等待用户浏览器确认期间不占用账号串行队列和共享更新许可；取消、超时或切换后端时立即中止会话，原凭据保持不变。
3. **写前核验**。[千问授权流程](../../../packages/core/src/providers/alibaba/auth-flow.ts)在写入前进入目标账号串行队列，重验账号存在性、可见性、写权限、上下文、接入点与记录修订，并比对新旧登录的账号身份。发起授权前先按[千问身份核验规则](../../common/core/provider/alibaba-qwen/design.md#61-通道与登录)检查已有账号。无法识别时拒绝申请设备码，提示用户删除该账号后重新添加。新旧任一方缺少可信身份或身份不一致时拒绝写入，保留原记录且不自动新增账号。
4. **保留元信息与并发控制**：校验通过后沿用原 `account.id`、`createdAt`、自定义名称和 `enabled` 状态。私有模式按 `CredentialVault` 预期代次提交，共享模式遵循[凭据共享设计](../../common/core/credential-sharing/design.md)的记录许可与修订检查。修订冲突返回 `stale-binding`，前端重读账号后由用户决定是否重试；网络不确定结果时不自动重放。
5. **成功后失效与恢复**：保存成功后清除旧凭据缓存、千问内存二级令牌、分析入口 `binding` 及在途分析请求，广播账号变更；启用中的账号触发一次去重额度刷新。若用户当前停留在详情弹窗中，重读新 `binding` 后自动按仍有效的条件重查一次。额度刷新失败单独提示，已提交的重新授权保持生效。

## 7. 设计验收边界

| 场景 | 可观察结果 |
| --- | --- |
| 未注册分析能力、普通推理 Key、旧快照 | 无分析入口；原有额度条、额外额度、重置兑换与评分行为不变；读取快照不触发历史监控请求 |
| 千问、ZCode 风格多视角仪表盘与地区/延迟夹具共用前端 | 同一详情弹窗组件按契约生成视角、KPI 条、全局/局部筛选、多分区布局与四类图表，UI 无任何供应商名称或指标硬编码 |
| 四类图表与合法互切矩阵 | 时间轴面板可稳定执行 `bar` ↔ `line` 互切；日粒度时间面板可稳定执行 `calendar-heatmap` ↔ `bar` ↔ `line` 互切且保留选中时段；多系列 `time-trend` 切 `bar` 为分组柱、切 `calendar-heatmap` 走单系列选择器且禁用 `pie`；`category-breakdown` 支持 `pie` ↔ `bar`；从日粒度切至小时/分钟时热力图自动降级且不报错 |
| 切换页签、图表类型、窗口、视角与并发竞态 | 切换页签与图表类型不发网络请求；默认查询不逐模型遍历；相同在途请求合并；慢响应不覆盖新条件；关闭或切换后端立即中止并清空 |
| 千问内联与 OSS、缓存命中率、跨零时、稀疏省略与故障隔离 | 内联与 OSS 产出一致时间轴；`Asia/Shanghai` 自然日无偏移；未缓存/缓存/输出不重复累加且展示逐桶与区间加权缓存命中率；单面板数据矛盾仅隔离该面板；缺测、空数据、全零与错误呈现明确区分 |
| 安全边界与防泄漏 | 拒绝非 HTTPS、非阿里云 OSS 域、重定向、私网目标和超 16 MiB 下载；OSS 403 不触发重新授权；已过期主令牌不发出站请求；响应与日志不含令牌、签名 URL 或原始报文 |
| 到期可见性与定向重新授权 | 卡片与供应商页显示一致的到期时间与提前提醒；仅稳定身份与记录修订双匹配的授权替换目标凭据；错误账号、身份不足、取消、超时与修订冲突均保留原账号不变且不新建重复记录 |
| Web 与 Electron 双宿主一致性 | 两种宿主复用同一 HTTP/Service 契约与 `POLYQUOTA_SCHEMA_VERSION = 8`；切后端、断连重连及重新授权后旧上下文数据不泄漏到新视图 |
