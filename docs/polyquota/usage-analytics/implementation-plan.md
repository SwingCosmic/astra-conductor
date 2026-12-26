# PolyQuota 通用用量分析与千问首批接入实施方案

**状态：阶段 1—5 及阶段 6 契约/服务端/文档与全量门禁已完成，待 Electron 桌面端实机与打包验收。** 本方案按[专项设计](./design.md)交付跨供应商通用用量分析能力（多视角、KPI 摘要条、全局/局部筛选、多时间轴与四类可互切图表），首批接入千问 Token Plan 个人版 `getModelMonitorDataWithOss` 历史监控接口（协议依据见[千问用量与授权探索](../../common/exploration/alibaba-qwen-platforms.md#12-千问-token-plan-个人版的用量明细与授权时效2026-12-26)），并同步完成管理登录到期可见性与定向重新授权。

## 依赖与并行关系

```mermaid
flowchart LR
    P1["阶段 1：公共与产品契约"] --> P2["阶段 2：Core 协调、校验与重授权"]
    P1 --> P5["阶段 5：通用图表引擎与界面（先用夹具）"]
    P2 --> P3["阶段 3：千问个人版分析适配器与 OSS 下载"]
    P2 --> P4["阶段 4：PolyQuota 服务端投影与路由"]
    P3 --> P4
    P4 --> P6["阶段 6：双宿主联调、文档同步与验收"]
    P5 --> P6
```

阶段 1 确定契约后，**阶段 5（通用 UI、四类图表引擎与双形态演示夹具）可与阶段 2—4 并行推进**；阶段 3 的千问适配依赖阶段 2 暴露的能力接口与定向授权基础设施。

## 阶段 1　公共与产品契约扩展

依据[第 2.2 节](./design.md#22-轻量入口与只读查询)、[第 3 节](./design.md#3-通用统计契约与多图表模型)与[第 6 节](./design.md#6-管理登录到期可见性与定向重新授权)，建立无框架依赖的公共与产品契约。

1. 在 `packages/contract/src/common/dto/analytics.ts` 定义通用分析 DTO 与纯函数校验器：`Choice`、`AnalyticsGrain`、`UnitKind`（含 `rate`）、`Unit`、`AnalyticsWindow`、`Dimension`、`SummaryScope`（`lifetime` / `billing-cycle`）、`SummaryMetric`（含 `delta`）、`Bucket`、`AnalyticsTimeAxis`、`Series`（含一层 `segments`）、`PanelAnnotation`、`CategoryItem`、`ChartType`、`Panel` 判别联合、`AnalyticsSection`（含分区级 `summaries`）、`AnalyticsData`（顶层 `summaries` 与 `summaryScope` 联动校验）、`AnalyticsSelection`、规模上限常量与合法图表互切校验函数，并从 `packages/contract/src/common/index.ts` 导出。
2. 扩展 `packages/contract/src/common/dto/account.ts` 增加 `tokenExpiryWarningAt?: string | null`；扩展 `packages/contract/src/common/dto/auth.ts` 的 `StartAuthRequest` 增加可选 `target?: { accountId: string; expectedRecordRevision: string }` 及对应输入解析校验。
3. 在 `packages/contract/src/polyquota/dto/analytics.ts` 定义 `AnalyticsEntry`、`UsageAnalyticsRequest`、`UsageAnalyticsResult` 及请求解析校验器。
4. 更新 `packages/contract/src/polyquota/dto/snapshot.ts` 为 `PolyQuotaSnapshot` 增加必需的 `analyticsByAccountId: Record<string, AnalyticsEntry>`；将 `packages/contract/src/polyquota/vocabularies.ts` 中的 `POLYQUOTA_SCHEMA_VERSION` 升至 `8`；在 `packages/contract/src/polyquota/service.ts` 与 `packages/contract/src/polyquota/api.ts` 注册 `queryUsageAnalytics` 与 `POST /api/v1/polyquota/accounts/:accountId/usage-analytics/query`。
5. 在 `packages/contract/test/` 补充契约解析、安全上限（桶数、系列数、ID 格式、非有限数、负构成值）与合法图表互切约束的单元测试。

- [x] `packages/contract` 构建与类型检查通过，所有现有测试在快照版本升级后同步通过。
- [x] 校验器拒绝重复 ID、非安全短标识、越界精度、`missing` 桶携带非 `null` 值、`time-breakdown` 负值、非日粒度声明 `calendar-heatmap`、以及未成对提供 `bar`/`line` 或 `pie`/`bar` 的非法 `allowedCharts`。
- [x] `StartAuthRequest` 合法接受省略 `target`（普通添加）与合法 `target`（定向重授权），拒绝残缺或非法修订格式。

## 阶段 2　Core 通用分析协调、契约守卫与定向重新授权

依赖：阶段 1 完成。依据[第 2.1 节](./design.md#21-供应商能力接口)、[第 4 节](./design.md#4-查询执行合并缓存与错误)与[第 6 节](./design.md#6-管理登录到期可见性与定向重新授权)。

1. 在 `packages/core/src/providers/registry.ts` 与 `packages/core/src/ports.ts` 为 `ProviderUsageCapability` 和 `UsageProviderAdapter` 增加可选的 `analytics?: UsageAnalyticsCapability`；在 `ProviderAccountCapability` 增加可选的 `expiryWarningLeadMs?: number` 与 `supportsTargetedReauthorize?: boolean`。在 `ProviderRegistry` 构造校验中检查能力声明合法性。
2. 新增 `packages/core/src/analytics/validation.ts`，在适配器返回 `AnalyticsData` 后强制复核静态/动态定义一致性、时间轴单调不重叠与区间边界、数值/单位不变量及第 3.3 节图表互切规则；单面板损坏且可定位时隔离为 `unavailable`，时间轴或整体不可信时抛 `upstream`。
3. 扩展 `packages/core/src/credential-vault.ts`，在私有存储模式下按账号维护内存/持久化凭据变更代次（仅保存、替换、移除凭据时递增）并实现 `recordRevision(accountId)` 与 `knownExpiry(accountId)`（读取/保存成功时记录有效期，移除/锁定时失效）；确认 `packages/core/src/credential-service.ts` 的 `SwitchingCredentialService` 在私有与共享模式下统一透传 `recordRevision` 与 `knownExpiry`。
4. 在 `packages/core/src/refresh-coordinator.ts` 新增专用只读方法 `queryUsageAnalytics(...)`：复用同账号串行队列与 `withCurrentCredential` 凭据路径，按完整查询键合并在途相同请求并在最后等待者取消时中止上游 `AbortSignal`；禁止写入 `UsageSnapshot` 或触发 `refreshAccount`。
5. 更新 `packages/core/src/public-api.ts` 与 `packages/core/src/provider-application-service.ts`：`projectAccount` 通过 `credentials.knownExpiry(account.id)` 填充 `tokenExpiresAt` 并按 `expiryWarningLeadMs` 计算 `tokenExpiryWarningAt`；在 `PublicConnectionSummary.actions` 投影 `reauthorize` 动作可用性（只读/共享不可写时返回 `disabled` 及原因）。
6. 扩展 `packages/core/src/auth/types.ts`、`packages/core/src/auth/coordinator.ts` 及 `packages/core/src/http/` 公共供应商路由，支持 `StartAuthRequest.target`：校验上下文、写权限、目标账号与 `supportsTargetedReauthorize`，在授权会话中绑定目标、预期修订与后端上下文，切后端/取消/超时自动清理会话。
7. 在 `packages/core/test/` 补充校验守卫、私有凭据代次、`RefreshCoordinator` 在途合并与取消、`tokenExpiryWarningAt` 投影以及 `AuthCoordinator` 定向会话生命周期测试。

- [x] 私有模式下反复刷新额度只更新 `account.updatedAt`，不改变 `CredentialVault.recordRevision`；保存或替换凭据后代次递增。
- [x] 同一账号、同一查询键的两个并发分析请求只调用一次适配器；首个调用方取消不影响第二个，两个都取消时向上游传播 `AbortSignal`。
- [x] `CommonProviderApplicationService.getSnapshot()` 不触发批量凭据解密，已观察过有效期的账号正确返回 `tokenExpiresAt` 与 `tokenExpiryWarningAt`，支持定向重授权的账号正确投影 `actions.reauthorize`。
- [x] 对不支持定向重授权的账号携带 `target` 调用 `startAuth` 时被服务端显式拒绝，不创建会话。

## 阶段 3　千问 Token Plan 个人版分析适配器与安全 OSS 下载

依赖：阶段 2 完成。依据[第 5 节](./design.md#5-首个适配器--千问-token-plan-个人版)、[第 6.2 节](./design.md#62-绑定已有账号的定向重新授权)与[千问探索报告第 12 节](../../common/exploration/alibaba-qwen-platforms.md#12-千问-token-plan-个人版的用量明细与授权时效2026-12-26)。

1. 新增 `packages/core/src/providers/alibaba/analytics-api.ts`：
   - 复用 `callQianwenFlatApi` 构造 `sfm_bailian` / `BroadScopeAspnGateway` / `zeldaEasy.bailian-telemetry.platform-model.getModelMonitorDataWithOss` 请求，按账号元数据沿用客户端身份与 35 秒共享超时预算，完成三层信封校验并识别 `originData` 与 `dataDownloadUrl`。
   - 实现独立的受控 OSS 下载器：校验 `https:`、默认端口与阿里云 OSS 域后缀，拒绝用户信息、自动重定向与私网/回环目标；不复制任何鉴权头或管理请求头；流式计字节并强制 16 MiB 上限；将 OSS 403/404/超时归类为可重试 `upstream`（不返回 `authentication`），日志与公开错误严禁包含签名 URL 或报文原文。
2. 新增 `packages/core/src/providers/alibaba/analytics-mapper.ts`：
   - 实现 `Asia/Shanghai` 5 个窗口（`last-30-days`、`last-7-days`、`today-hourly`、`last-30-days-hourly`、`today-minute`）的左闭右开自然日/小时/分钟区间换算与桶对齐（`bucketStart = timestamp - step * 1000`），乱序排序、重复点与未对齐/越界校验、当前桶标 `partial`。
   - 映射 `tokens`（`uncached-input`、`cached-input`、`output` 及逐桶与区间加权 `cache-hit-rate` 附注）与 `tools`（5 种工具分项）两个 `time-breakdown` 面板，落地千问稀疏省略规则（至少一条工具返回时其余工具按观测桶补零，全部缺失返回 `empty/not-reported`；`cached_tokens` 整条省略且等式成立时记零；数值矛盾仅隔离 `tokens` 面板为 `unavailable`）。
3. 新增 `packages/core/src/providers/alibaba/analytics.ts`：
   - 实现 `UsageAnalyticsCapability`：`describe` 仅对 `aliyun-token-plan-subscription` 且存在有效个人版快照（`snapshot.plan` 非空）的账号返回定义；按天窗口挂接 `model` 单选维度，动态从 `packages/core/src/protocols/qianwen/catalog.ts` 拉取并过滤 `edition === "PERSONAL" || edition === "BOTH"` 的公开模型目录（带目录失败降级：默认全部模型查询不受阻）。
4. 改造 `packages/core/src/providers/alibaba/auth-flow.ts`、`adapter.ts` 与 `bundle.ts`：
   - 在 `bundle.ts` 注册 `usage.analytics`、`account.expiryWarningLeadMs = 14_400_000`（4 小时）与 `account.supportsTargetedReauthorize = true`。
   - 为定向重授权增加写前核验：完成设备码换票后进入账号串行队列，核对目标账号存在、可见、可写、修订匹配，且新旧双方均存在有效稳定账号身份并完全一致（若任一方降级为令牌指纹或身份不匹配则拒绝写入，不新建也不覆盖其他账号）；通过后保留原 `id`、`createdAt`、自定义名称与启停状态并清空内存 `consoleToken` 缓存。
5. 在 `packages/core/test/` 新增千问监控与重授权测试套件（使用离线夹具，不联网）：覆盖 5 个窗口与跨零时对齐、内联空数组/正常数组与 OSS 下载等价性、`tokens` 缓存命中率逐桶及区间加权计算、工具/缓存稀疏省略、重复点/乱序/总量冲突局部隔离、OSS 非法主机/重定向/超 16 MiB/403 边界、模型目录 `PERSONAL`/`BOTH`/`TEAM` 过滤及定向重授权全分支。

- [x] 相同监控样本经 `originData` 内联与 `dataDownloadUrl` OSS 下载解析后产出完全一致的 `AnalyticsData`。
- [x] `Asia/Shanghai` 跨零时边界下，`timestamp` 为次日 00:00 的日点准确落入前一日桶，当前未结束时段标为 `partial`。
- [x] `tokens` 面板不重复累加 `total_tokens`，逐桶与区间加权 `cache-hit-rate` 与公式一致；当 `cached_tokens > input_tokens` 时仅 `tokens` 面板变为 `unavailable`，`tools` 面板照常展示。
- [x] OSS 下载遇到非 HTTPS、非阿里云域、含 `@` 用户信息、302 重定向、超 16 MiB 或 403 时均按设计拒绝或降级，且错误与日志不含 URL 或密钥；OSS 403 不返回 `authentication`。
- [x] 千问定向重授权用同一账号成功替换凭据且保留自定义名与停用状态；用另一千问账号、无稳定身份（仅指纹）或修订冲突时均失败且原账号与凭据完好。

## 阶段 4　PolyQuota 服务端投影与 HTTP 路由

依赖：阶段 2、3 完成。依据[第 2.2 节](./design.md#22-轻量入口与只读查询)与[第 4 节](./design.md#4-查询执行合并缓存与错误)。

1. 更新 `apps/polyquota/src/server/polyquota-application-service.ts`：
   - 在 `getSnapshot()` 中按可见账号生成 `analyticsByAccountId`，计算不含秘密的 `binding`（纳入 `instanceId`、后端 `contextId`、`accountId`、凭据 `recordRevision` 与 `definition.version`）；普通 Key 账号与无能力账号省略，停用/锁定/已知过期账号返回 `disabled` 与明确原因。
   - 实现 `queryUsageAnalytics(request, signal)`：校验账号可见性、订阅资格与 `binding`，重算 `describe` 并解析默认或用户提交的选择（含 `viewId`、`windowId`、`sectionWindowIds`、`filters`），委托 `RefreshCoordinator.queryUsageAnalytics` 执行并在返回前复核访问权与修订；若本次凭据轮换引起 `binding` 变化则重读绑定最多自动重查一次。
   - 在 `toPublicAccount` 投影中接入与 `CommonProviderApplicationService` 一致的 `tokenExpiresAt` 与 `tokenExpiryWarningAt`。
   - 在定向重授权完成后使分析绑定与旧凭据缓存失效，并对启用账号触发一次去重额度刷新。
2. 更新 `apps/polyquota/src/server/http/create-hono-app.ts`，挂载 `POST /api/v1/polyquota/accounts/:accountId/usage-analytics/query`，解析路径 `accountId` 与 JSON 正文 `{ binding, selection }`，将 `c.req.raw.signal` 传入服务并沿用 `Cache-Control: no-store` 与脱敏错误投影。
3. 在 `apps/polyquota/test/` 补充服务端集成测试：验证快照 `schemaVersion === 8` 与 `analyticsByAccountId` 映射、普通 Key 与停用/过期账号入口状态、Hono 路由校验、绑定失效 `stale-binding`、凭据轮换后单次重查、取消信号传递及分析查询不修改 SQLite 快照。

- [x] 无 `analytics` 能力的账号（含既有 Codex/Grok/Kimi/Key 连接）不出现在 `analyticsByAccountId`，读取快照不发起任何监控请求。
- [x] 已过期的千问账号在快照中返回 `availability: { state: "disabled", reason }`，调用查询路由直接拒绝而不向千问发出站请求。
- [x] 任意分析查询成功或失败后，SQLite 中的 `UsageSnapshot`、账号综合评分、告警状态与后台轮询计划均无变化。
- [x] HTTP 响应头含 `Cache-Control: no-store`，公开 JSON 与日志均不出现管理令牌、二级令牌或 OSS 签名地址。

## 阶段 5　通用分析图表引擎、详情弹窗与恢复入口

依赖：阶段 1 完成（可先基于演示服务和双形态夹具并行开发，阶段 4 完成后联调）。依据[第 1 节](./design.md#1-卡片入口与通用详情窗口)、[第 3.3 节](./design.md#33-图表类型合法互切矩阵与渲染规则)、[第 3.4 节](./design.md#34-通用性验证跨供应商场景对照)与[第 6 节](./design.md#6-管理登录到期可见性与定向重新授权)。

1. **前端服务与双形态演示夹具**：
   - 在 `apps/polyquota/ui/src/services/slices/usage.ts` 增加 `queryUsageAnalytics`；同步 `apps/polyquota/ui/src/services/polyquota-service.ts` 与 `apps/polyquota/ui/src/fixtures/demo-snapshot.ts`。
   - 在演示数据中内置两套对照夹具：**千问个人版夹具**（5 窗口、模型单选、`tokens` 含 `cache-hit-rate` 与 `tools` 双页签）与 **ZCode / Coding Plan 风格多视角仪表盘夹具**（`应用用量`/`个人套餐`、顶层 `summaryScope: "lifetime"` 累计 KPI 条 + 分区级区间摘要含 `delta`、全年 7 行按日 `Token 活动` 热力图及轮次/工具附注、局部 `近 7 日 / 近 30 日` 下的多模型日期序列/含 `segments` 子构成模型柱、模型占比环形图及 7 天解码速率趋势），另配单测用的地区请求 + 延迟趋势夹具。
2. **共享格式化、布局计算与互切状态机**（`apps/polyquota/ui/src/analytics/`）：
   - `format.ts`：按 `Unit.kind` 格式化 `tokens`、`count`、`credits`、`currency`、`duration-ms`/`duration-sec`、`days`、`percent`、`rate` 及 `SummaryMetric.delta`，并按 `timeZone` 格式化桶标签。
   - `chart-state.ts`：实现合法互切集合推导、面板级用户选图记忆、窗口切非日粒度自动降级、图例系列显隐（含 `defaultVisibleSeriesCount`）、选桶同步与状态保持。
   - `layout.ts`：实现单调三次曲线路径生成、高密度柱命中反算、饼图扇区与长尾「其他」合并，以及按 `timeZone` 排布的 7 行按日等分日历矩阵与 $P_{25}/P_{50}/P_{75}$ 四级色阶分桶。
3. **四类纯 Vue + SVG 图表组件**（`apps/polyquota/ui/src/components/analytics/`）：
   - `AnalyticsBarChart.vue`：支持 `time-breakdown` 堆叠柱、带 `segments` 的分组堆叠柱、`time-trend` 分组柱、`category-*` 水平条形图、`partial`/`missing` 视觉区分及 > 120 桶单一指针命中层。
   - `AnalyticsLineChart.vue`：支持多系列单调三次曲线/折线、缺测断开、孤立单点标记、`partial` 末段虚线与 `segments` 明细展示。
   - `AnalyticsPieChart.vue`：支持环形图、中心总量与单位、联动占比列表、零值空环轨与长尾合并。
   - `AnalyticsHeatmapChart.vue`：仅实现 7 行满格按日日历热力图（每格 1 自然日、首日星期取浏览器默认区域设置、纵向完整英文星期缩写 `Sun`–`Sat`、首尾超范围以弱化占位格补齐、统一等宽格子间距、左上角展示热度色阶图例并隐藏构成系列芯片、多系列 `time-trend` 单系列选择器、2D 方向键导航）。
   - 在主题样式中补充 `--chart-series-1..8` 与 `--chart-heat-0..4` 明暗主题色板变量。
4. **通用详情弹窗与卡片挂载**：
   - 新增 `apps/polyquota/ui/src/components/UsageAnalyticsView.vue`：全窗口独立详情视图（左上角提供「返回」按钮并保留原列表滚动位置与筛选状态），按契约渲染顶层 `views`、顶层累计 KPI 条（依 `summaryScope` 标明「全量累计」或「本周期累计」）、全局与局部 `windows`/`dimensions`、`tabs`/`stack`/`grid` 分区（单维度单图、分维度可并列）、每面板图表切换控件、悬停/点击浮动 Tooltip（含该日占比与 `annotations`）、面板标题区区间附注汇总、分页可读数据表、标量监听与请求去重/代次竞态防护及第 4.3 节全部可见状态（含 `authentication` 下的重新授权触发）。
   - 更新 `apps/polyquota/ui/src/components/QuotaCard.vue`：依据 `analyticsByAccountId` 渲染「用量详情 · 查看图表」入口及禁用说明；展示管理登录临近到期与已过期状态，支持直接唤起对应账号的定向重新授权。
5. **共享供应商页到期展示与定向重新授权**：
   - 更新 `packages/shared-ui/src/providers/ProvidersPage.vue` 与 `AuthDialog.vue`：展示 `tokenExpiresAt` 与 `tokenExpiryWarningAt` 临近提醒状态（跨边界定时校准），在 `actions.reauthorize` 可用时展示「重新授权」入口并携带 `target: { accountId, expectedRecordRevision }` 调用 `startAuth`，保留目标账号的原客户端身份选项供确认，处理 `stale-binding` 重读提示。
6. **前端单元测试**：
   - 在 `apps/polyquota/ui/test/` 覆盖四类图表渲染、合法互切矩阵（`bar` ↔ `line`、`calendar-heatmap` ↔ `bar`/`line`、`pie` ↔ `bar`、多系列 `time-trend` 分组柱与单系列热力图、日切小时自动降级）、选桶保持、千问与 ZCode 双形态夹具渲染、请求竞态与断连清空。
   - 在 `packages/shared-ui/test/` 覆盖到期提醒边界、定向重授权交互、`stale-binding` 冲突与只读禁用态。

- [x] 界面源码中不存在按 `provider`、`offeringId`、模型 ID 或千问指标名编写的条件分支。
- [x] 在演示与单测中，同一 `UsageAnalyticsView` 无改动即可同时完整渲染千问（双页签堆叠柱 + 缓存命中率）与 ZCode 风格仪表盘（双视角 + 5 项 KPI + 全年热力图 + 局部范围折线 + 模型环形图）。
- [x] 千问按天面板可在柱状图、折线图、日期热力图、饼图间无缝互切且不发网络请求；切至按小时/按分钟窗口时热力图自动降级为柱状/折线图且无控制台错误。
- [x] 多系列 `time-trend` 切柱状图呈分组柱（非堆叠），切日期热力图提供单系列选择且不展示饼图按钮；切换图表类型前后选中的时段保持不变。
- [x] 明暗主题与窄屏下四类图表、图例、缺测态、可读表格与焦点返回均可用，关闭弹窗或切换后端立即中止请求并释放状态。

## 阶段 6　双宿主联调、文档同步与发布验收

依赖：阶段 4、5 完成。

1. 在 PolyQuota 独立 Web 与 Electron 桌面端分别联调：验证私有库与共享 broker 模式下千问个人版账号的快照入口、5 个时间窗口（覆盖内联与 OSS 返回）、模型筛选、四类图表互切、登录到期提示与定向重新授权全链路（含切后端与断连恢复）。
2. 将最终采纳的长期规则同步回以下长期文档（按[文档维护指引](../../documentation-guide.md)保持单一事实源）：
   - `docs/common/contract/common-api.md`（公共分析 DTO、`PublicAccount.tokenExpiryWarningAt`、`StartAuthRequest.target` 与 `reauthorize` 动作）
   - `docs/polyquota/frontend-contract.md`（快照版本 8、`analyticsByAccountId`、`queryUsageAnalytics`）
   - `docs/polyquota/design.md`（卡片用量详情入口与弹窗定位）
   - `docs/common/core/provider/alibaba-qwen/design.md`（补充个人版监控查询与定向重新授权说明）
3. 按仓库验收规范运行全量门禁：`pnpm format:check`、`pnpm typecheck`、`pnpm test`、`pnpm build`、`pnpm package:polyquota`。

- [ ] PolyQuota Web 与 Electron 均通过千问个人版 5 个窗口与单模型查询，内联与 OSS 返回展示正常且缓存命中率与控制台口径一致。
- [ ] 私有存储与共享 broker 模式下切后端、授权撤销、断连重连及定向重新授权后，旧上下文统计数据不残留，恢复后可按新授权继续查询。
- [ ] `pnpm format:check`、`pnpm typecheck`、`pnpm test`、`pnpm build` 与 `pnpm package:polyquota` 全部通过，且无新增未跟踪临时产物或文档断链。
