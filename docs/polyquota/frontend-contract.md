# PolyQuota 前端服务契约

2026-11-08 · 本文只定义 PolyQuota 产品 Service、用量快照与产品事件。产品 Service 与下述组合门面已落地，当前 API 位于 [contract/polyquota](../../packages/contract/src/polyquota/service.ts)；供应商页的模型相关扩展已随[供应商阶段 2B](../projects/provider-ui-three-phase/implementation-plan.md)交付。

公共管理、DTO、错误与事件遵循[公共契约](../common/contract/common-api.md)，共享传输与客户端组合遵循[Service 组合设计](../common/contract/service-composition.md)，包迁移见[契约包设计](../common/contract/design.md#5-从现有契约迁移)。

## 1. IPolyQuotaService

产品专属接口和最终 Service 从 `contract/polyquota` 导出；公共能力由 `ICommonProductService` 组合。

```ts
interface IPolyQuotaProductService {
  getSnapshot(): Promise<ServiceResult<PolyQuotaSnapshot>>;
  subscribe(listener: (event: PolyQuotaChangedEvent) => void): () => void;
  refreshAccount(accountId: string): Promise<ServiceResult<RefreshOutcomeDto>>;
  refreshAll(): Promise<ServiceResult<RefreshBatchOutcomeDto>>;
  getUsagePlanDetail(
    accountId: string,
  ): Promise<ServiceResult<PublicUsagePlanDetail | null>>;
  queryUsageAnalytics(
    request: UsageAnalyticsRequest,
    signal?: AbortSignal,
  ): Promise<ServiceResult<UsageAnalyticsResult>>;
  redeemResetCredit(
    accountId: string,
    redemption: ResetCreditRedemption,
  ): Promise<ServiceResult<RedeemResetCreditOutcomeDto>>;
  saveSettings(settings: Settings): Promise<ServiceResult<void>>;
  getSystemStatus(): Promise<ServiceResult<PublicSystemStatus>>;
}

interface IPolyQuotaService extends ICommonProductService, IPolyQuotaProductService {}
```

`queryUsageAnalytics` 对应 `POST /api/v1/polyquota/accounts/:accountId/usage-analytics/query`（请求体 `{ binding, selection }`，支持 `AbortSignal` 取消，响应携带 `Cache-Control: no-store`）。该接口为纯只读查询，不写入 SQLite 用量快照，也不触发额度刷新；DTO 与请求校验器位于 [analytics.ts](../../packages/contract/src/polyquota/dto/analytics.ts)。

用量页消费门面顶层方法，供应商页和凭据页分别使用 `service.providers`、`service.credentials`。公共管理与产品快照、刷新/兑换、设置等切片类通过[泛型 mixin](../common/contract/service-composition.md#11-通过泛型-mixin-合成功能切片类)合成 `apps/polyquota/ui/src/services/http-polyquota-service.ts` 的 `HttpPolyQuotaService`；组合根 `createServices(mode, apiBase)` 以 `new HttpPolyQuotaService(transport)` 实例化，Electron 传内部协议传输，独立 Web 传回环 HTTP 传输。

## 2. 产品快照与用量呈现

```ts
interface PolyQuotaSnapshot {
  schemaVersion: typeof POLYQUOTA_SCHEMA_VERSION;
  instanceId: string;
  revision: number;
  generatedAt: string;
  providers: PublicProviderDescriptor[];
  accounts: PublicAccount[];
  usageByAccountId: Record<string, PublicUsage | null>;
  analyticsByAccountId: Record<string, AnalyticsEntry>;
  compositeRemaining: PublicCompositeRemaining;
  operations: PublicOperationState[];
  settings: Settings;
  scheduler: PublicRefreshSchedulerState;
}
```

快照读取一个已提交的产品状态。删除账号时，账号、用量和相关操作状态在同一修订移除；刷新后账号状态与新用量一致出现。broker 记录修订与产品快照修订独立，用量成功不能覆盖更新的共享凭据失效状态，也不宣称两库原子提交。

PolyQuota 快照协议版本为 8。账号、套餐配额、重置机会和额外额度直接复用[公共用量事实](../common/contract/common-api.md#6-用量事实与重置额度)，按需分析契约复用[通用用量分析契约](../common/contract/common-api.md#7-通用用量分析契约)。本产品负责以下呈现与行为：

- `analyticsByAccountId` 按可见且具备订阅用量资格的账号在读时投影轻量入口（`binding` 摘要纳入产品 `instanceId`、后端 `contextId`、`accountId`、凭据记录修订与定义 `version`，不含秘密）。无分析能力的账号省略；停用、凭据锁定、缺失或已知登录过期的账号返回 `{ state: "disabled", reason }`，且服务端在查询前直接拒绝而不发上游请求。详情弹窗首次打开传 `selection: null` 解析默认视角/窗口/维度，后续传有效短 ID 组合，凭据轮换引起绑定变化时最多自动重查一次。详见[通用用量分析设计](../projects/usage-analytics/design.md)。

- 消费已解析的 `planLabel`，对 `planKey: null` 给出未知档位提示。配额/附加项标签按原生名称 → 窗口时长等展示计算 → 原 key 回退。
- `PublicUsage.overallRemainingPercentage` 由主进程在投影快照（`toPublicUsage`）时按非排除分组的加权平均统一推导，与 `compositeRemaining` 共用 Core 的分组排除与权重目录（见[整体用量的语义](../projects/polyquota-product-identity-and-runtime-icon/implementation-plan.md#5-整体用量的语义)）；前端卡片顶条、`需关注`（黄色）与 `告警`（红色）统计及剩余排序直接消费该字段。额外额度和重置机会不参与评分、排序与低额通知。
- `resetCredits`、`extraCredits` 在套餐窗口下方各占一行，与普通 `extras` 分组。按 `labelKey` 选择文案，重置统一按次计数，点击按账号和类别从当前快照展开明细。多包合计同单位的独立余额，跨币种只报项数。Antigravity 的「AI点数」逐笔保留并汇总。Codex 的「额外额度」保留可用性和消费限制，未知余额不显示为零。
- 只有 `canRedeem` 为真且有可用次数才显示「使用」。停用或操作中不可提交。确认后按类型或逐卡标识兑换，成功后重取快照，以服务端对账为准。Grok 逐项确认并复查最新列表，失败不自动重放，结果未知时只刷新核对。旧版只读列表、旧计数和所有余额均无消费入口。详见[用量卡片与详情](../projects/usage-credits/design.md#1-卡片与详情)。
- 普通推理 Key 在公共管理页可见，用量快照、评分、轮询、托盘与告警按订阅资格筛选；资格判断归 [Core](../common/core/provider/core-design.md#6-如何判定订阅用量)。

## 3. 产品事件与并发

`PolyQuotaChangedEvent` 保留 `schemaVersion`、`instanceId`、`revision`、`reasons`、`occurredAt` 和重连 `resync` 语义。产品订阅只触发快照重读，握手与重连按[公共 SSE 协定](../common/contract/common-api.md#4-sse-事件与同步规则)执行；现有事件形状见[快照契约](../../packages/contract/src/polyquota/dto/snapshot.ts)。

同账号用量刷新合并重复请求，不同账号可并行。账号删除、凭据刷新、额度兑换和用量刷新通过同一账号队列协调；提交后发布产品失效事件。供应商 OAuth 轮换、认证会话互斥和 broker 许可继续由 [Core 能力](../common/core/provider/core-design.md#34-供应商能力接口)与[凭据共享设计](../common/core/credential-sharing/design.md)约束，不在产品契约另设规则。

## 4. 产品验收

正式 Electron 与开发 Web 使用同一组产品 Service 样本，验证快照一致性、订阅刷新、额度兑换对账、设置保存和普通 Key 的用量排除。页面经 provide/inject 注入 `IPolyQuotaService`，演示与测试使用 `EmptyPolyQuotaService`；公共分组和产品订阅复用共享传输的验收见契约专项。实现现状见[运行与通信说明](./runtime-and-communication-review.md)，交付顺序见[供应商实施方案](../projects/provider-ui-three-phase/implementation-plan.md)。
