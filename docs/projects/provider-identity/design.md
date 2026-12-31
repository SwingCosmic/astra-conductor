# 供应商标识重构、图标分层与启动数据升级设计

| 项目 | 内容 |
| --- | --- |
| 范围 | `packages/core/src/providers/` 供应商与接入点标识整理、双层图标体系、GraphAgent 模型管理选择器对齐，以及 PolyQuota / GraphAgent 窗口优先启动（Window-First Splash）、业务库整库升级与凭据数据级版本化升级 |
| 架构依据 | [项目架构](../../architecture.md) · [供应商平台总体设计](../../common/core/provider/design.md) · [Core 详细设计](../../common/core/provider/core-design.md) · [请求策略分派](../../common/core/provider/request-pipeline.md) |
| 配套文档 | [分批实施方案与验收清单](./implementation-plan.md)|

## 1. 供应商与接入点标识规范

### 1.1 命名与归属规则

1. **`providerId` 表示渠道提供方组织、公司或模型开发商**（小写 kebab-case slug，优先与随包模型预置的 `vendor` 一致）。同一提供方名下的订阅接入点与按量 API 接入点归入同一个 `providerId`。
2. **`offeringId` 表示具体的接入产品、订阅计划或 API 渠道**，全局唯一；能力差异（订阅用量、协议路由、认证方式、套餐目录）全部由接入点声明。
3. **Core 源码目录与 `providerId` 一一对应**：位于 `packages/core/src/providers/<providerId>/`。多接入点供应商在目录内按接入点拆分适配器、认证流与策略文件，由单一 `bundle.ts` 导出该供应商的 `ProviderContribution`。
4. **自定义与历史兼容边界**：用户创建的自定义供应商保留 `custom-<uuid>` 格式；2A 遗留的通用兼容模板保留 `compatible-api-key`，仅存在旧账号时可见。

### 1.2 内置供应商重构对照表

现有 11 个内置供应商（15 个接入点）整理为 **10 个内置供应商**（`antigravity` 与 `gemini` 合并为 `google`，其余渠道名归一为组织或开发商名；智谱采用 `zai`，Claude Code 接入点重命名为 `claude-code`）：

| 现状 `providerId` / 目录 | 目标 `providerId` / 目录 | 目标 `displayName` | 供应商 `iconKey` | 目标接入点（`offeringId` · 展示名 · 接入点 `iconKey`） | 能力声明 | 预置 `vendor` 对齐 |
| --- | --- | --- | --- | --- | --- | --- |
| `codex` | `openai` | `OpenAI` | `openai` | `codex`（OpenAI Codex · `codex`）<br/>`openai-api-key`（OpenAI API · `openai`） | `account`, `usage`, `model-catalog`, `inference` | `openai` |
| `claude` | `anthropic` | `Anthropic` | `anthropic` | `claude-code`（Claude Code · `claude`） | `account`, `usage` | `anthropic` |
| `antigravity` + `gemini` | `google`（合并） | `Google` | `google` | `antigravity`（Antigravity · `antigravity`）<br/>`gemini-api-key`（Gemini API · `gemini`） | `account`, `usage`, `model-catalog`, `inference` | `google` |
| `glm` | `zai` | `智谱 / Z.ai` | `zai` | `bigmodel-coding-plan`（BigModel Coding Plan · `bigmodel`）<br/>`zai-coding-plan`（Z.ai Coding Plan · `zai`） | `account`, `usage`, `model-catalog`, `inference` | `zai` |
| `grok-build` | `xai` | `xAI` | `xai` | `grok-build`（Grok Build · `grok`） | `account`, `usage`, `model-catalog`, `inference` | `xai` |
| `kimi` | `moonshot` | `月之暗面 / Moonshot AI` | `moonshot` | `kimi-code-cn`（Kimi Code 国内版 · `kimi`）<br/>`kimi-code-global`（Kimi Code 国际版 · `kimi`）<br/>`kimi-api-key`（Kimi API · `kimi`） | `account`, `usage`, `model-catalog`, `inference` | `moonshot` |
| `deepseek` | `deepseek`（不变） | `DeepSeek` | `deepseek` | `deepseek-api-key`（DeepSeek API · `deepseek`） | `multiple-accounts`, `model-catalog`, `inference` | `deepseek` |
| `github-copilot` | `github` | `GitHub` | `github` | `github-copilot`（GitHub Copilot · `copilot`） | `account`, `usage` | —（渠道组织） |
| `opencode-go` | `opencode` | `OpenCode` | `opencode` | `opencode-go`（OpenCode Go · `opencode`） | `account`, `usage`, `model-catalog`, `inference` | —（渠道组织） |
| `compatible-api-key` | `compatible-api-key`（不变） | `兼容 API Key` | `api-key` | `compatible-api-key`（兼容 API Key · `api-key`） | `multiple-accounts`, `model-catalog`, `inference` | —（历史兼容） |

### 1.3 `google` 合并结构与 Core 内部耦合收敛

`antigravity` 与 `gemini` 合并为 `packages/core/src/providers/google/` 后，采用与 `openai`（`codex` + `openai-api-key`）、`moonshot`（`kimi-code-*` + `kimi-api-key`）一致的混合接入点架构：

```mermaid
flowchart LR
  G["Provider: google<br/>displayName: Google · iconKey: google"] --> O1["Offering: antigravity<br/>browser-oauth · 订阅用量<br/>iconKey: antigravity"]
  G --> O2["Offering: gemini-api-key<br/>api-key · editable-routes · 模型与推理<br/>iconKey: gemini"]
  O1 --> AF["account / usage facet<br/>AntigravityAdapter + AuthFlow"]
  O1 --> MP1["antigravityModelPolicy<br/>（空占位策略，无路由）"]
  O2 --> MP2["geminiModelPolicy<br/>GenerateContent / TTS 路由与事实"]
```

合并与改名同时收口以下 5 处按旧 `providerId` 索引的内部耦合：

1. **`google` 能力与注册不变量**：`googleDescriptor` 声明 `capabilities: ["account", "usage", "model-catalog", "inference"]`。`AuthCoordinator` 构造对账自动跳过声明了 `connectionKind` 的 `gemini-api-key`，仅核对 `antigravity` 的 `browser-oauth`。`google` 为 `antigravity` 注册空占位 `antigravityModelPolicy`（`{ offeringId: "antigravity" }`），满足 `ProviderRegistry` 对声明模型能力的供应商须覆盖每个 offering 的校验；`usage.fetchUsage` 校验 `account.offeringId === "antigravity"`，`gemini-api-key` 声明 `supportsSubscriptionUsage: false` 自动排除出 PolyQuota 订阅监控。
2. **凭据提前刷新策略按 `offeringId` 索引**（[credential-reuse-policy.ts](../../../packages/core/src/providers/credential-reuse-policy.ts)）：将 `policies` 从按 `providerId` 改为按 `offeringId` 索引，并显式指定传给 vendored `getRefreshLeadMs(vendorKey, metadata)` 的上游键名（`antigravity -> "antigravity"`、`codex -> "codex"`、`claude-code -> "claude"`、`grok-build -> "grok-build"`、`kimi-code-cn` / `kimi-code-global` -> `"kimi-coding"`），避免因 `providerId` 改为 `google` / `openai` / `anthropic` 导致刷新窗口错配，并修复 `kimi` 原先未命中 `"kimi-coding"` 的问题。
3. **共享凭据订阅声明白名单按 `offeringId` 索引**（[shared-credential-service.ts](../../../packages/core/src/shared-credential-service.ts)）：`subscriptionClaims` 改由 `offeringId` 索引（`codex`、`claude-code`、`antigravity`、`grok-build`、`github-copilot`、`bigmodel-coding-plan`、`zai-coding-plan`、`opencode-go`、`kimi-code-cn`、`kimi-code-global`），同一供应商下新增其他订阅接入点时字段白名单互相隔离。
4. **设备标识设置键保持不变**（[moonshot/adapter.ts](../../../packages/core/src/providers/moonshot/adapter.ts)）：`provider.kimi.deviceId` 针对编程产品 Kimi Code，目录迁至 `moonshot/` 后继续沿用原设置键名 `provider.kimi.deviceId`，不做键名迁移。
5. **模型预置厂商匹配与随包价卡更新**：
   - [models/resolution.ts](../../../apps/graph-agent/src/server/models/resolution.ts) 中 `matchesVendor` 以 `selection.providerId.toLowerCase() === vendor.toLowerCase()` 为主匹配路径，7 个模型原厂（`openai`、`anthropic`、`google`、`zai`、`xai`、`moonshot`、`deepseek`）全部直接精确命中，移除依赖 `displayName` 英文分词拼接的隐式约束。
   - 更新随包预置 [`families/openai.json`](../../../apps/graph-agent/resources/presets/model/README.md#sources-与-ratecards) 中 `rateCards[0].scope.providerId`（`"codex"` → `"openai"`），并运行 `node scripts/refresh-presets-manifest.mjs` 刷新 `manifest.json` 摘要。

---

## 2. 图标分层模型与缺失资产清单

### 2.1 契约与目录扩展

在 Core 与公共契约中为供应商层级补齐 `iconKey`，形成“供应商图标 + 接入点图标”双层模型：

```ts
// packages/core/src/providers/types.ts
export interface ProviderDescriptor {
  readonly provider: ProviderId;
  readonly displayName: string;
  readonly iconKey?: string; // 新增：供应商（公司/组织）品牌图标键
  readonly capabilities: readonly ProviderCapability[];
  readonly offerings: readonly ProviderOfferingDescriptor[];
}

// packages/contract/src/common/dto/auth.ts
export interface PublicProviderDescriptor {
  readonly provider: string;
  readonly displayName: string;
  readonly iconKey?: string; // 新增：透出供应商图标键
  readonly isCustom?: boolean;
  readonly capabilities?: readonly ProviderCapability[];
  readonly offerings: readonly PublicOfferingDescriptor[];
}
```

- **校验规则**：`validateProviderCatalog`（[catalog.ts](../../../packages/core/src/providers/catalog.ts)）与 `contract/common` 响应解析器均校验 `provider.iconKey`（若提供）符合 slug 规则 `/^[a-z0-9][a-z0-9-]{0,63}$/`。
- **UI 解析优先级**（[presentation.ts](../../../packages/shared-ui/src/presentation.ts)）：
  - **供应商图标** `resolveProviderIcon(descriptor)`：仅查询 `iconAssets[descriptor.iconKey]`；未命中时返回 `undefined`，由 `ProviderMark` 渲染 `displayName` 首字符占位，不借用任意子接入点的图标。
  - **接入点图标** `resolveOfferingIcon(offering, provider)`：依次查询 `iconAssets[offering.iconKey]` → `iconAssets[provider.iconKey]` → `undefined`（`ProviderMark` 首字符占位）。

### 2.2 图标资产盘点与补充清单

所有内置品牌图标统一存放于 `packages/shared-ui/src/assets/icon/`，并在 `presentation.ts` 的 `iconAssets` 中注册。资产格式规范：优先使用 `SVG`（正方形 `viewBox`，透明背景，单色徽标在深浅主题均清晰可读；如品牌色标自带配色则保留原色）。

| `iconKey` | 使用位置（供应商 / 接入点） | 当前资产状态 | 补充计划 |
| --- | --- | --- | --- |
| `openai` | 供应商 `openai` · 接入点 `openai-api-key` | 已有 `gpt.png`（原键名 `codex`） | 映射 `openai` 至规范 OpenAI 图标（优先补齐清晰 SVG，否则复用 `gpt.png`） |
| `codex` | 接入点 `codex` | 已有 `gpt.png` | 保持映射，可独立替换为 Codex 专属图标 |
| `anthropic` | 供应商 `anthropic` | **缺失** | 补充 `anthropic.svg`（Anthropic 品牌标；未能获取合规来源则留待人工补充） |
| `claude` | 接入点 `claude-code` | 已有 `claude.svg` | 保持 |
| `google` | 供应商 `google` | **缺失** | 补充 `google.svg`（Google G 标；未能获取合规来源则留待人工补充） |
| `antigravity` | 接入点 `antigravity` | 已有 `antigravity.png` | 保持 |
| `gemini` | 接入点 `gemini-api-key` | **缺失**（原误标 `api-key`） | 补充 `gemini.svg`（Gemini 星形标；未能获取合规来源则留待人工补充） |
| `zai` | 供应商 `zai` · 接入点 `zai-coding-plan` | 已有 `zai.svg` | 保持 |
| `bigmodel` | 接入点 `bigmodel-coding-plan` | 已有 `bigmodel.svg` | 保持 |
| `xai` | 供应商 `xai` | **缺失** | 补充 `xai.svg`（xAI 品牌标；未能获取合规来源则留待人工补充） |
| `grok` | 接入点 `grok-build` | 已有 `grok.svg` | 保持 |
| `moonshot` | 供应商 `moonshot` | **缺失** | 补充 `moonshot.svg`（Moonshot AI 品牌标；未能获取合规来源则留待人工补充） |
| `kimi` | 接入点 `kimi-code-cn` / `kimi-code-global` / `kimi-api-key` | 已有 `kimi.svg` | 保持 |
| `deepseek` | 供应商 `deepseek` · 接入点 `deepseek-api-key` | **缺失**（原误标 `api-key`） | 补充 `deepseek.svg`（DeepSeek 鲸鱼标；未能获取合规来源则留待人工补充） |
| `github` | 供应商 `github` | **缺失** | 补充 `github.svg`（GitHub 品牌标；未能获取合规来源则留待人工补充） |
| `copilot` | 接入点 `github-copilot` | 已有 `copilot.svg` | 保持 |
| `opencode` | 供应商 `opencode` · 接入点 `opencode-go` | 已有 `opencode.png` | 保持 |
| `api-key` | 兼容模板 `compatible-api-key` | **缺失** | 补充通用矢量 `api-key.svg`（钥匙图标） |

未能自动找到合适矢量资源的条目在实施阶段保持 `iconKey` 声明到位，UI 通过 `ProviderMark` 首字符占位正常渲染，并在交付说明中列出待人工补放的文件名清单（仅需把对应 `<iconKey>.svg` 放入资产目录并登记到 `iconAssets`）。

---

## 3. GraphAgent 模型管理与共用供应商页对齐

### 3.1 模型管理选择器规则

GraphAgent 模型管理页（[ModelsPage.vue](../../../apps/graph-agent/ui/src/pages/ModelsPage.vue)）按以下规则构建筛选选择器：

1. **供应商列表**：直接从 `management.providers`（已重构的内置目录，排除无旧账号时的 `compatible-api-key`）叠加本地 `customProviders` 构建。每一项携带：
   - `id = provider.provider`、`name = provider.displayName`
   - `icon = resolveProviderIcon(provider)`（不再取首个 offering 的图标），`RichSelectOption` 设置 `showMark: true`。
2. **接入点列表**：取当前选中供应商下的全部接入点。每一项携带：
   - 内置接入点：`id = offering.id`、`name = offering.displayName`、`icon = resolveOfferingIcon(offering, provider)`，`RichSelectOption` 设置 **`showMark: true` 与 `icon: o.icon`**，移除当前硬编码的 `iconName: "server"`。
   - 自定义接入点：若自定义接入点无独立图标，回退使用所属自定义供应商 `customOwner.icon`（`showMark: true`），若供应商也未设图标则回退 `iconName: "server"`。
3. **接入点排序与能力标识**：
   - 内置多接入点供应商将具备模型路由能力（`offering.routeConfig` 存在）的接入点排在前面；切换供应商时 `applyDefaults()` 自动选中排序第一的接入点（例如选 `Google` 默认选中 `Gemini API`，选 `月之暗面 / Moonshot AI` 默认选中 `Kimi API`，避免默认落入无模型连接的订阅接入点）。
   - 无模型路由能力的接入点（`antigravity`、`kimi-code-cn`、`kimi-code-global`、`claude-code`、`github-copilot`）在下拉选项附加标签 `tag: "仅订阅用量"`（`tagTone: "neutral"`）；选中后空态文案显示“该接入点当前仅支持订阅用量监控，暂未开放模型目录与推理”，保持供应商与接入点 1:1 对应且状态明确。
4. **面包屑与单接入点展示**：当供应商只有 1 个接入点时保持隐藏接入点下拉框以维持表单紧凑；若 `offering.displayName !== provider.displayName`（如 `DeepSeek / DeepSeek API`、`xAI / Grok Build`），面包屑仍同时展示供应商名与接入点名。

### 3.2 共用供应商接入页与测试夹具同步

- [ProvidersPage.vue](../../../packages/shared-ui/src/providers/ProvidersPage.vue)：继续按接入点渲染连接行并使用 `offering.iconKey`；核对 `expanded` 初始值与所有 `"compatible-api-key"` 过滤条件。
- PolyQuota 用量筛选条（`usage-filters.ts`）与卡片（`QuotaCard.vue`）经 `accountPresentation` 自动消费重构后的 `offering.iconKey` 与 `displayName`。

---

## 4. 双轨版本化升级架构与全窗口进度设计

数据升级按**所有权边界**拆分为两条正交版本轨道，统一由启动升级编排器检测、汇总条数并在全窗口进度条中推进：

| 轨道 | 适用对象 | 版本号落点与语义 | 升级模式 |
| --- | --- | --- | --- |
| **轨道 1 · 业务库整库版本** | 当前产品独占的业务数据库与外层设置 | Profile 目录外层 JSON `<profileDir>/data-version.json` 中的 `businessDataVersion`（正整数；历史无文件视为 `1`，本次目标为 **`2`**） | **始终全量升级**。低于目标版本时升级当前 profile 下全部业务库，完成后一次性写回目标版本号；已达目标版本时启动直接跳过业务库扫描。 |
| **轨道 2 · 凭据数据级版本** | 每条私有凭据记录与每条共享 Broker 凭据记录 | 写在**每条凭据数据本身**的 `dataVersion`（正整数；历史缺失视为 `1`，本次目标为 **`2`**）。**独立于 Broker 并发修订号 `revision` 与传输容器格式版本 `payloadFormatVersion`**。 | **按产品识别范围分段接力升级**。当前产品只升级自己认识且 `dataVersion < 2` 的凭据并打标 `dataVersion = 2`；剩余未被当前产品认识的凭据保持原版本，由另一个产品启动检测到版本不一致时主动补升。 |

### 4.1 轨道 1：外层 JSON 业务库版本控制

两款产品共用 `packages/core/src/startup/data-version-store.ts`，读写 `<profileDir>/data-version.json`：

```json
{
  "businessDataVersion": 2,
  "updatedAt": "2026-12-08T00:00:00.000Z"
}
```

判定与行为规则：
1. **全新空 Profile**（PolyQuota 不存在 `polyquota.db` 与 `shared-business.*.db`；GraphAgent 不存在 `graph-agent.sqlite3` 与 `private-business.json`）：不进入升级流程，初始化完成后直接写入 `{ "businessDataVersion": 2 }`。
2. **需要整库升级**（存在历史业务库且 `data-version.json` 缺失或 `businessDataVersion < 2`）：统计当前 profile 全部业务库中需迁移的条目数 `businessItems`，在单次升级中完成全量升级后原子写入 `{ "businessDataVersion": 2 }`（即使 `businessItems === 0`，如仅含 `deepseek` 账号的旧库，也在静默核对后直接补写 `data-version.json` 为 `2`，不弹出空进度条）。
3. **版本已对齐**（`businessDataVersion === 2`）：启动 `Phase 0` 仅读此 1 个 JSON 文件即判定业务库无需升级（`businessItems = 0`），不打开 SQLite 扫描业务表。
4. **版本高于当前客户端**（`businessDataVersion > 2`）：阻止启动并提示“本地数据版本高于当前应用版本，请升级应用后再打开”，防止降级损坏数据。

### 4.2 轨道 2：凭据数据级版本化与跨产品接力升级

#### A. 版本号存储位置（区分 `revision` 与 `payloadFormatVersion`）

| 凭据载体 | `dataVersion` 存储位置 | 历史缺失语义 | 与其他版本字段的区别 |
| --- | --- | --- | --- |
| **共享 Broker 记录** | 1. 外层 `CredentialDescription.metadata.dataVersion`（字符串 `"2"`，用于 `listCredentials()` 零解密 O(1) 探测）。<br/>2. 内层加密 `payload.dataVersion`（整数 `2`，解码时校验 `String(payload.dataVersion) === metadata.dataVersion` 防篡改）。 | 缺失视为 `1` | `description.revision` 是 Broker 并发乐观锁单调递增号；`payloadFormatVersion`（`1`/`2`/`3`）是信封容器格式版本；`dataVersion` 表达凭据内业务语义（如供应商标识体系）版本。 |
| **GraphAgent 私有凭据**（`private-business.json`） | 1. 外层条目 `PrivateCredential.dataVersion`（整数 `2`，零解密探测）。<br/>2. 内层密文 `CredentialEnvelope.dataVersion`（整数 `2`）。 | 缺失视为 `1` | `encryptionVersion: 1` 仅标识 OS 加密方式，不承载业务数据版本。 |
| **PolyQuota 私有凭据**（`polyquota.db` `credentials` 表） | 内层密文 `CredentialEnvelope.dataVersion`（整数 `2`）；外层由 `data-version.json` 随业务库一并触发升级，并另在 `data-version.json` 记录 `pendingPrivateCredentialUpgrade?: boolean` 标记无 `cipher` 时延迟到桌面端补升的私有密文。 | 缺失视为 `1` | 与 `encryption_version` 解耦。 |

#### B. “当前产品认识的凭据”判定与跨产品接力流程

不同产品对同一共享 Broker 凭据库具有不同的供应商与能力可见范围：
- **PolyQuota 认识的凭据**：`supportsUsage === "true"` 且（规范化后）归属本产品支持订阅用量的内置接入点（`openai/codex`、`anthropic/claude-code`、`google/antigravity`、`zai/bigmodel-coding-plan`、`zai/zai-coding-plan`、`xai/grok-build`、`opencode/opencode-go`、`github/github-copilot`、`moonshot/kimi-code-cn`、`moonshot/kimi-code-global`）。PolyQuota **不认识** `provider-key+json` 按量 API Key 及 `custom-*` 凭据。
- **GraphAgent 认识的凭据**：全部内置供应商订阅凭据、全部内置 API Key 凭据（`openai/openai-api-key`、`google/gemini-api-key`、`moonshot/kimi-api-key`、`deepseek/deepseek-api-key`）、历史兼容 `compatible-api-key` 及本库已知或未知的 `custom-*` 凭据。

```mermaid
sequenceDiagram
  participant PQ as PolyQuota 启动
  participant BK as 共享 Credential Broker
  participant GA as GraphAgent 稍后启动
  Note over BK: 存量凭据均无 dataVersion（视为 v1）：<br/>• 3 条订阅凭据 (codex/antigravity/glm)<br/>• 2 条 API Key (gemini/deepseek) + 1 条 custom-*
  PQ->>BK: listCredentials() 探测 metadata.dataVersion < 2
  BK-->>PQ: 返回 6 条描述
  Note over PQ: 筛选本产品认识的 3 条订阅凭据<br/>（忽略 API Key 与 custom-*）
  loop 逐条申请更新租约 broker.update()
    PQ->>BK: 改写 provider/offeringId + 写入 metadata.dataVersion="2" & payload.dataVersion=2
  end
  Note over BK: 当前状态（部分升级）：<br/>• 3 条订阅凭据 = v2<br/>• 2 条 API Key + 1 条 custom-* = 仍为 v1
  GA->>BK: listCredentials() 探测 metadata.dataVersion < 2
  BK-->>GA: 返回 6 条描述
  Note over GA: 3 条订阅凭据已是 v2 → 跳过<br/>剩余 3 条本产品认识且为 v1 → 计入 total=3 展示进度条
  loop 逐条申请更新租约 broker.update()
    GA->>BK: 改写 gemini→google 等 + 全部写入 dataVersion="2"
  end
  Note over BK: 全部 6 条凭据均已升级至 v2<br/>此后两产品重启均命中 0 条待升级，零延迟直通首页
```

关键边界规则：
1. **已规范供应商也打标 `dataVersion = 2`**：对于标识未变更但被当前产品认识的凭据（例如 `deepseek`、`custom-*`、`compatible-api-key`），升级器仍为其写入 `dataVersion = 2`（不改写其 `providerId`），确保后续启动不会反复命中 `dataVersion < 2`。
2. **Broker 历史 v1 容器一并归一**：当识别到旧版 `account-credential+json`（`payloadFormatVersion: 1`）且 `dataVersion < 2` 时，升级器在同一更新租约内将其转换为规范的 v3 容器（`subscription-credential+json` 或 `provider-key+json`）、更新规范 `providerId` / `offeringId` 并写入 `dataVersion = 2`。
3. **共享 Broker 写入权限硬约束与高版本保护**：
   - **共享存储模式下 Broker 不可写（离线、未就绪、锁定或客户端缺少写入权限）**：在改动任何本地业务库之前执行写权限前置检查。若当前需要升级（业务库 `businessDataVersion < 2`，或共享 Broker 存在本产品认识且 `dataVersion < 2` 的凭据，或因 Broker 不可达无法完成探测），**直接报错进入拒绝升级状态（`phase: "blocked"`，`code: "broker-not-writable"`）**，本地数据零改动，绝不静默跳过或降级放行。用户必须完成以下两条路径之一方可继续：
     1. **授予/恢复 Broker 可写入权限**后点击「重试升级」；
     2. **切换到内置私有存储**（仅支持内置存储的 Electron 桌面端，经受限凭据存储恢复视图按既有私有快照校验与主密钥清理流程切回私有模式后自动重新检测升级；无内置存储的 GraphAgent Web 宿主仅允许恢复 Broker 可写权限或退出）。
   - **运行期切入（`adopt`）共享库同样遵守此约束**：若接入的共享库包含本产品认识且 `dataVersion < 2` 的凭据但当前客户端无写入权限，拒绝激活并要求提供可写权限或继续使用内置存储。
   - **Broker 记录 `dataVersion > 2`**：跳过改写且不降级覆盖，保护更高版本客户端写入的数据。
   - **查重与 `uniqueKey`**：由于 Broker `uniqueKey` 仅在创建时写入不可通过 `CredentialPatch` 修改，`SharedCredentialService` 查重与重复检测同时核对规范键与旧键 `sharedAccountIdentityKey([provider, stableIdentity])`；新创建的凭据直接携带规范 `providerId` 与 `dataVersion = 2`。
4. **私有密文无 `cipher` 场景**：若在无系统密钥的宿主（如 Node 开发模式）执行业务库升级，无法解密 `CredentialEnvelope` 时保留密文 `dataVersion = 1` 并在 `data-version.json` 记录 `pendingPrivateCredentialUpgrade: true`；读侧 `CredentialVault.load()` 允许 `canonicalizeProviderId(envelope.provider) === account.provider`；下次在 Electron 桌面端启动时自动检测到该标记（或 `private-business.json` 中 `dataVersion < 2` 条目），补升剩余私有密文并写回 `dataVersion = 2`。

### 4.3 窗口优先启动与启动门控架构

两款产品的桌面与 Web 宿主统一采用**窗口优先（Window-First）+ 可热切换启动门控**架构，避免在窗口加载或端口监听前阻塞执行代理配置、SQLite 迁移、Broker 验签连接或数据升级探测：

1. **出窗前最小同步路径**（Electron 桌面端）：
   - 先取得单实例锁和 Core 的 Profile 目录独占锁（`acquireProfileLock`），再处理 CLI 专用早退模式（PolyQuota 的 `resetData` / smoke）、CSP 安装与**可热切换协议处理器**注册，随即创建并显示 `BrowserWindow`（`backgroundColor` 跟随系统外观，通过 `ready-to-show` 呈现，防止白屏闪烁）。
   - **移出出窗前阻塞链路的操作**：
     - **PolyQuota**：`configureSessionProxy()` 移入窗口加载后的异步初始化阶段（仅当存在 `HTTP_PROXY` / `HTTPS_PROXY` 环境变量时调用 `setProxy({ mode: "fixed_servers", ... })`，无代理环境变量时跳过 `setProxy({ mode: "system" })` 以避免阻塞持久分区）；`startRuntime()`（SQLite 打开、服务装配、`credentialSharing.start()` 中的 Broker 组件校验 / `brokerctl.exe` / PowerShell DPAPI 验签）、`ElectronSafeStorageCipher.isAvailable()` 均在异步初始化阶段执行；`createTray()` 与单次 `applyQuotaChrome()` 延后至业务运行时激活后执行，消除窗口显示前后的重复 `getSnapshot()` 与私有密文解密。
     - **GraphAgent**：`createGraphServices()`（`GraphBusinessDatabase` 打开、`safeStorage` 检测与 `migration.start()`）同样移入窗口加载后的异步初始化阶段。
2. **Node / Web 宿主**：
   - 取得同一目录独占锁后，注册可热切换 Hono 路由（初始指向启动门控）并立即开始监听 HTTP 端口，随后在后台执行异步初始化、Phase 0 探测与业务运行时激活，激活完成后原子切换至完整业务 Hono 应用。服务启动函数同时暴露 `ready: Promise<void>` 供自动化测试或调用方按需等待业务就绪。
3. **前端首屏初始化门控**：
   - 窗口加载后立即挂载 `StartupGate` 并呈现统一极简 Splash 画布（应用图标 + indeterminate 进度条动画）。
   - 后端完成初始化与（如有）数据升级、热切换至完整业务路由并推送 `idle` 或 `completed` 后，前端继续保持 Splash 遮罩，在 `prepare` 钩子内执行应用级首屏初始化接口：
     - **PolyQuota**：`hydrateTheme(service.appearance)`、`host.getCapabilities()`、`service.waitForEvents()` 与首屏 `getSnapshot()`；
     - **GraphAgent**：`hydrateTheme(service.appearance)`、`service.waitForEvents()` 与首屏模型快照预加载（`getModelsSnapshot()`）。
   - 全部首屏初始化接口完成后，底层挂载已具备完整主题与首屏数据的主应用内容，Splash 覆盖层平滑淡出并卸载。若首屏初始化接口失败，停留在当前画布下方展开错误详情与「重试 / 退出应用」操作，不暴露空壳主界面。

```mermaid
flowchart TD
  S["进程启动 · 单实例锁与 Profile 独占锁"] --> BIND["注册可热切换路由（初始挂载启动门控，phase = initializing）"]
  BIND --> WIN["立即创建并显示 Electron 窗口 / 开始 Node HTTP 监听"]
  WIN --> UI["前端立即挂载 StartupGate<br/>呈现 ZCode 极简画布（图标 + indeterminate 动画）"]
  BIND --> P0["后台异步初始化（Phase 0）<br/>1) 代理配置与安全存储可用性检测<br/>2) 读 data-version.json 与探测 dataVersion < 2 凭据<br/>3) 共享模式需升级时校验 Broker 写权限"]
  P0 -->|共享存储且 Broker 不可写 / 版本过高| BLK["phase = blocked（本地零改动）<br/>画布下方展开原因、重试与切回内置存储"]
  BLK -->|恢复写权限重试或切回内置存储| P0
  P0 -->|异步初始化异常| ERR["phase = failed<br/>画布下方展开错误详情、重试与退出"]
  P0 -->|total === 0 且版本对齐| FAST["启动业务运行时（startRuntime / createGraphServices）<br/>热切换完整业务 Hono 路由 → 推送 phase = idle"]
  P0 -->|前置通过且 total > 0| RUN["phase = preparing → upgrading<br/>备份 → 业务库整库升级 → 凭据逐条升级<br/>画布上方展开说明，进度条切为确定进度"]
  RUN -->|执行失败| ROLL["回滚本地事务并还原备份 → phase = failed<br/>画布下方展开错误详情、重试与退出"]
  ROLL -->|点击重试| P0
  ERR -->|点击重试| P0
  RUN -->|升级完成| ACT["写回 data-version.json → phase = activating<br/>启动业务运行时并热切换完整业务 Hono 路由<br/>推送 phase = completed (100%)"]
  FAST --> PREP["前端保持 Splash 执行首屏初始化接口<br/>（主题水合 / 宿主能力 / SSE 就绪 / 首屏快照）"]
  ACT --> PREP
  PREP -->|初始化接口失败| ERR
  PREP -->|全部完成| FADE["底层挂载主应用内容<br/>覆盖层平滑淡出并卸载"]
```

公共启动升级契约位于 `packages/contract/src/common/dto/startup-upgrade.ts`：

```ts
export type StartupUpgradePhase =
  | "initializing" // 窗口打开后的后台异步初始化（代理/安全存储、Phase 0 探测、常规运行时启动）
  | "idle"         // 无需数据升级且业务服务已就绪，允许前端执行首屏初始化接口后进入主界面
  | "blocked"      // 前置条件不满足（如共享 Broker 不可写、本地版本过高），拒绝开始升级，数据零改动
  | "preparing"    // 创建升级前备份并校验目标文件
  | "upgrading"    // 逐项更新业务数据与凭据数据
  | "activating"   // 数据升级完成，正在启动业务运行时并切换业务路由
  | "completed"    // 数据升级与业务服务均已就绪，允许前端执行首屏初始化接口后淡出进入主界面
  | "failed";      // 异步初始化或升级执行中发生异常（升级异常已回滚），等待重试或退出

export interface StartupUpgradeStatus {
  readonly phase: StartupUpgradePhase;
  readonly targetBusinessVersion: number;
  readonly targetCredentialVersion: number;
  readonly total: number;        // 需要更新的总条数（businessItems + credentialItems）
  readonly completed: number;    // 已完成条数（0 .. total）
  readonly percent: number;      // 0 .. 100，floor(completed * 100 / total)，completed === total 时为 100
  readonly currentLabel: string; // 脱敏可读步骤描述，如“正在升级共享凭据 (3/5)”
  readonly backupDir?: string;   // 仅展示备份目录名（非完整敏感路径）
  readonly error?: {
    readonly code:
      | "broker-not-writable"
      | "business-version-too-new"
      | "migration-failed"
      | "startup-init-failed"
      | string;
    readonly message: string;
    readonly retryable: boolean;
    readonly canSwitchToPrivate?: boolean; // 支持内置私有存储的桌面宿主为 true，GraphAgent Web 为 false
  };
}
```

接口与事件约定：
- `GET /api/v1/startup/upgrade`：返回 `StartupUpgradeStatus`（`Cache-Control: no-store`）。异步初始化未完成时返回 `phase: "initializing"`；无需升级且业务运行时已就绪时返回 `{ phase: "idle", total: 0, completed: 0, percent: 100, currentLabel: "" }`。
- `POST /api/v1/startup/upgrade/retry`：在 `phase === "blocked"` 或 `phase === "failed"` 时接受重试（重置为 `initializing` 并重新执行 `Phase 0` 探测与初始化），其他状态返回 `409 Conflict`。
- `POST /api/v1/startup/exit`（仅桌面宿主开放）：在启动门控处于 `blocked` 或 `failed` 时触发主进程安全退出 `app.quit()`；Web 宿主不开放该动作并隐藏「退出应用」按钮。
- **非白名单业务接口门控**：路由尚未切换至完整业务 Hono 应用前，除启动接口、SSE 与受限恢复路由外，其余 `/api/v1/*` 均返回 `503`：
  - `phase === "initializing"` → `code: "startup-initializing"`（`retryable: true`）；
  - `phase === "preparing" | "upgrading" | "activating" | "blocked" | "failed"` → `code: "upgrade-in-progress"`（`retryable: true`）。
- **受限凭据存储恢复路由**：当 `phase === "blocked"` 且 `error.code === "broker-not-writable"` 且 `canSwitchToPrivate === true` 时，启动门控额外放行只用于“返回内置存储”的凭据管理子路由（仍执行原有私有快照验证与主密钥清理状态机，业务 API 保持 `503` 封锁）；成功切回内置私有存储后自动重新触发 `Phase 0` 检测与初始化。
- `GET /api/v1/events`：复用现有 SSE 通道；门控期在 `event: ready` 后推送 `event: startup-upgrade`（载荷为 `StartupUpgradeStatus`），进度更新按 30ms 合并节流、状态切换与首尾帧立即推送；业务路由激活后平滑衔接常规业务事件流。
- **主题无闪烁**：前端 `main.ts` 保留 `initTheme()` 从 `localStorage` 同步应用缓存主题，使窗口首帧与 Splash 画布即具备正确主题色；移除 `main.ts` 中的提前 `hydrateTheme()`，统一放进 `StartupGate` 的 `prepare` 钩子在后端就绪后执行。

### 4.4 映射规则与全量升级明细

核心纯函数映射模块位于 `packages/core/src/providers/identity-migration.ts`：

```ts
export const CURRENT_BUSINESS_DATA_VERSION = 2;
export const CURRENT_CREDENTIAL_DATA_VERSION = 2;

export const LEGACY_PROVIDER_ID_MAP: Readonly<Record<string, string>> = {
  codex: "openai",
  claude: "anthropic",
  antigravity: "google",
  gemini: "google",
  glm: "zai",
  "grok-build": "xai",
  kimi: "moonshot",
  "github-copilot": "github",
  "opencode-go": "opencode",
};

export const LEGACY_OFFERING_ID_MAP: Readonly<Record<string, string>> = {
  claude: "claude-code",
};
```

**总条数 `total` 计算口径**：`total = businessItems + credentialItems`，其中 `businessItems` 仅当 `businessDataVersion < 2` 时计入，`credentialItems` 统计当前产品认识且 `dataVersion < 2` 的私有与可写共享凭据条数。

#### A. PolyQuota 升级范围

覆盖 `polyquota.db`、数据目录下全部 `shared-business.<hash>.db`、`credential-sharing/migration-state.json` 及当前产品认识的私有/共享凭据：

| 轨道与存储位置 | 计数单位 | 迁移操作与衍生字段处理 | 冲突与边界处理 |
| --- | --- | --- | --- |
| **轨道 1** · `polyquota.db` 与所有 `shared-business.*.db` · `accounts` 表 | 每条命中旧 `provider` 或旧 `offering_id` 的账号行（1 行 = 1 条） | 更新 `provider` 与 `offering_id`。 | 写前预检 `UNIQUE(provider, stable_identity)`；存在异常冲突时报错并整库回滚。 |
| **轨道 1** · 上述各库 `settings` 表 | 每条需改写的设置键（1 键 = 1 条） | 1. `<oldProvider>.routes.<rev>` → `<newProvider>.routes.<rev>`。<br/>2. 清理 `credentialSharing.accountProjections.v1` 投影缓存。<br/>3. 失效旧 `credentialSharing.privateSnapshot.<vaultId>` 摘要。 | `provider.kimi.deviceId` 针对 Kimi Code 产品，保持键名不变；其余目标键已存在时跳过覆盖并删除旧键。 |
| **轨道 1** · `credential-sharing/migration-state.json` | 命中旧 `provider` 字段时计 1 条 | 更新 `binding.accounts[].provider`；存在旧 `privateBaseline` / `privateSnapshot` 时同步重算或标记重新校验。 | 文件不存在或无旧字段时跳过。 |
| **轨道 2** · 私有 `credentials` 表密文 | 每条 `dataVersion < 2` 的私有密文（1 条 = 1 条） | `cipher.isAvailable()` 时解密 `CredentialEnvelope`，改写 `provider` 为规范值并写入 `dataVersion = 2`，重新加密写回。 | 无可用 `cipher` 时跳过并写 `pendingPrivateCredentialUpgrade: true`，待桌面端启动补升。 |
| **轨道 2** · 共享 Broker 订阅凭据 | 每条 PolyQuota 认识且 `metadata.dataVersion < 2` 的 Broker 记录（1 条 = 1 条） | 通过 `broker.update()` 更新租约改写 `provider` / `offeringId`（含旧 v1 升 v3），写入 `metadata.dataVersion = "2"` 与 `payload.dataVersion = 2`。 | Broker 离线或不可写时前置拒绝升级（`blocked` / `broker-not-writable`），须授予写权限或切换至内置存储；不触碰 PolyQuota 不认识的 API Key / `custom-*` 记录。 |

#### B. GraphAgent 升级范围

覆盖 `graph-agent.sqlite3`、`app-settings.json`、`credential-sharing/migration-state.json`、`private-business.json` 及当前产品认识的共享凭据：

| 轨道与存储位置 | 计数单位 | 迁移操作与衍生字段处理 | 冲突与边界处理 |
| --- | --- | --- | --- |
| **轨道 1** · `graph-agent.sqlite3` · `accounts` 表 | 每条命中旧 `provider_id` / `offering_id` 的账号行（1 行 = 1 条） | 直接通过 SQL 更新 `provider_id`、`offering_id`（绕过运行期 `save()` 不可变守卫）。 | 主键 `account_id` 不变。 |
| **轨道 1** · `graph-agent.sqlite3` · `model_configs` 表 | 每条命中旧 `provider_id` / `offering_id` 的模型配置行（1 行 = 1 条） | 1. 更新 `provider_id`、`offering_id`。<br/>2. 对非空 `account_id` 行**重算 `account_identity = sha256(JSON.stringify([newProviderId, stableIdentity, accountId]))`**。<br/>3. 若存在 `config_json.manualBinding.revision` 且路由可解析，调用 `computeRouteBindingRevision` 重算写回。 | 写前检查两个部分唯一索引 `model_configs_offering` 与 `model_configs_account`，冲突即整库回滚。 |
| **轨道 1** · `graph-agent.sqlite3` · `model_rate_cards` 表 | 每条 `card_json.scope.providerId` / `offeringId` 命中旧值的价卡行（1 行 = 1 条） | 改写 `card_json.scope.providerId` 与 `scope.offeringId`；保持原 `rate_card_id` 与 `revision`，维持 `model_configs` 中的 `cardRefs` 引用完整性。 | 新生成基础价卡按新 `providerId` 计算新 ID，互不冲突。 |
| **轨道 1** · `graph-agent.sqlite3` · `model_catalogs` 表 | 每条命中旧 `provider_id` / `offering_id` 的目录快照行（1 行 = 1 条） | 可解析路由时同步更新 `provider_id`、`offering_id` 与 `family_binding_revision`；无法解析时删除可重建缓存行。 | 远端目录缓存缺失时按需刷新重建。 |
| **轨道 1** · `graph-agent.sqlite3` · `model_packs` 表 | 每个包含旧 `scope.providerId` / `offeringId` 的外部导入预置包（1 包 = 1 条） | 复用 v5 迁移模式（[models/pack.ts](../../../apps/graph-agent/src/server/models/pack.ts)）：改写 `files[].rateCards[].scope`，重算分片 `sha256` 与包 `digest` 并通过 `validateModelPack`。 | `$bundled` 随包预置直接读取随包文件，无需库内迁移。 |
| **轨道 1** · `graph-agent.sqlite3` · `model_state` 表 | 当 `selected_config_id` 指向被迁移的 `model_configs` 行时计 1 条 | 按新标识重算 `binding_revision`；路由暂不可解析时清空 `binding_revision` 并保留 `selected_config_id`。 | 单行记录，未受影响时不计数。 |
| **轨道 1** · `app-settings.json`、`business_cache`、`migration-state.json` | 每命中 1 项需改写键/缓存/状态文件计 1 条 | 搬迁旧 `<oldProvider>.routes.<rev>`（`provider.kimi.deviceId` 保持不变）；清理 `business_cache` 中 `kind = 'projection'` 旧缓存；更新 `migration-state.json`。 | 备份后原子替换。 |
| **轨道 2** · `private-business.json` | 每条 `dataVersion < 2` 的私有凭据条目（1 条 = 1 条） | 1. 更新明文 `providerId` 并写入 `dataVersion: 2`。<br/>2. `cipher.isAvailable()` 时解密 `ciphertext`，改写 `CredentialEnvelope.provider` 并写入 `dataVersion: 2`，重新加密写回。<br/>3. 存在遗留 v1 `accounts[]` 时同步改写。 | 临时文件 + `fsync` + 原子重命名。Node/Web 模式无此文件时跳过。 |
| **轨道 2** · 共享 Broker 全部可识别凭据 | 每条 GraphAgent 认识且 `metadata.dataVersion < 2` 的 Broker 记录（1 条 = 1 条） | 通过 `broker.update()` 逐条升级剩余未升级记录（含 PolyQuota 未认识的 API Key、`deepseek`、`custom-*` 等），统一写入规范标识与 `dataVersion = 2`。 | 已被 PolyQuota 升至 `v2` 的订阅记录自动跳过；Broker 离线或不可写时前置拒绝升级（`blocked` / `broker-not-writable`），须授予写权限或切换至内置存储。 |

### 4.5 备份、原子提交、幂等与失败恢复

1. **升级前备份**：进入 `preparing` 后，先对涉及的 SQLite 文件执行 `PRAGMA wal_checkpoint(TRUNCATE)`，将全部待改动的 `.db` / `.sqlite3` 及 JSON 文件备份至 `<userData>/backups/provider-identity-v2-<YYYYMMDD-HHmmss>/`，附 `manifest.json` 校验和。备份失败立即中止，原数据零改动。
2. **原子提交与实时进度**：
   - **私有密文与业务库**：先在内存完成全部密文解密/重加密预计算（不落盘，逐条上报进度），再对每个 SQLite 库在单个 `BEGIN IMMEDIATE ... COMMIT` 事务内原子提交全部表更新；JSON 文件（含 `data-version.json`）通过“临时文件 → 原子 rename”写回，任一本地文件失败即从备份还原全部已改动文件。
   - **共享 Broker 逐条幂等提交**：每条 Broker 记录在各自独立的更新租约内原子提交（单条成功即带上 `dataVersion = "2"`）；若第 k 条因网络或锁竞争失败，前 k-1 条已稳定处于 `v2`，进入错误态供用户点击「重试升级」时自动跳过已达 `v2` 的条目，仅续跑剩余 `dataVersion < 2` 条目。
3. **运行期切入共享库触发补升与写权限拦截**：当产品在运行期间经凭据页新接入（`adopt` / 切换启用）共享 Broker 时，若检测到本产品认识的记录存在 `dataVersion < 2`：具备写权限则复用同一套凭据升级器与全窗口进度遮罩完成补升后再开放业务视图；无写权限则直接报错拒绝激活，提示授予 Broker 可写权限或继续使用内置存储。
4. **拒绝态与失败态交互**：
   - `blocked`（拒绝升级，如 `broker-not-writable`）：本地零改动，明确提示原因并提供「重试升级」、桌面端「切换到内置存储」（打开受限凭据存储恢复视图完成切回私有流程）与「退出应用」。
   - `failed`（执行异常回滚）：展示脱敏错误摘要与原数据已安全保留说明，提供「重试升级」与「退出应用」。
   - 在升级通过并激活业务运行时之前，绝不放行进入首页。

---

## 5. 统一启动 Splash 与升级界面规范

### 5.1 前端状态转换与视觉规范

常规初始化、数据升级与前端首屏接口预热统一承载于同一个全窗口极简画布中（参考 ZCode 启动页，移除外层卡片边框与阴影），保持居中应用图标与进度条轨道的视觉锚点稳定不跳动：

```mermaid
stateDiagram-v2
  [*] --> SplashInit: 窗口加载即显示图标 + indeterminate 进度条，请求 /api/v1/startup/upgrade
  SplashInit --> Hydrating: phase == idle（保持图标 + indeterminate，执行前端首屏初始化接口）
  SplashInit --> Upgrading: phase == preparing / upgrading / activating
  SplashInit --> Blocked: phase == blocked（如共享 Broker 不可写）
  SplashInit --> Failed: phase == failed
  Blocked --> SplashInit: 恢复写权限点击重试，或完成切换至内置存储
  Blocked --> [*]: 点击退出应用
  Upgrading --> Upgrading: 收到 SSE 进度（更新步骤说明、completed / total 与百分比）
  Upgrading --> Failed: 收到 phase == failed
  Upgrading --> HydratingAfterUpgrade: 收到 phase == completed（100%，执行前端首屏初始化接口）
  Failed --> SplashInit: 点击重试（POST /retry 或重跑前端初始化）
  Failed --> [*]: 点击退出应用
  Hydrating --> Failed: 前端首屏初始化接口失败
  HydratingAfterUpgrade --> Failed: 前端首屏初始化接口失败
  Hydrating --> FadingOut: 接口全部完成 → 底层挂载主应用（240ms 淡出）
  HydratingAfterUpgrade --> FadingOut: 接口完成且满足 350ms 完成态保持 → 底层挂载主应用（400ms 淡出）
  FadingOut --> Home: 淡出结束，卸载覆盖层
```

界面与无障碍规则：
- **极简画布布局**：`position: fixed; inset: 0; z-index: 1000`，背景直接铺满当前产品主题 `--bg-canvas`（不包裹白色卡片容器、无边框与投影）。中心放置单列居中内容栈（常规态宽 `260px`；展开升级说明或错误详情时最大宽 `420px`）。
- **三态视觉演进（图标与进度条位置保持锚定）**：
  1. **常规初始化与前端预热态（`initializing` / `hydrating`）**：
     - 居中展示产品品牌图标（`56px × 56px` 圆角图标）与下方单条细进度轨道（宽 `240px`、高 `5px`、圆角 `999px`、槽底 `--surface-soft`）；
     - 进度条播放平滑循环的 **indeterminate 流光平移动画**（填充色 `--brand-accent`，PolyQuota 蓝 / GraphAgent 紫；容器标注 `role="progressbar"` 与 `aria-busy="true"`，不设 `aria-valuenow`）；
     - 不展示标题文字、条数或百分比，保持极简静默加载体验。
  2. **命中数据升级态（`preparing` / `upgrading` / `activating` / `completed`）**：
     - **进度条上方平滑展开**升级说明区：主标题（“正在升级供应商数据” / 完成态“供应商数据升级完成”）与简短副标题（如“检测到旧版供应商标识，升级前已自动备份，请勿关闭应用”）；
     - **同一进度条轨道无缝切换**为确定进度模式（`aria-valuemin="0"`、`aria-valuemax="total"`、`aria-valuenow="completed"`，宽度随 `percent` 执行 `transition: width 160ms ease-out`，完成态变为 `--status-success`）；
     - **进度条下方展示**当前步骤说明 `currentLabel`（单行省略）与右侧量化进度（`font-variant-numeric: tabular-nums`，如 `已更新 18 / 24 条 · 75%`）。
  3. **阻断与失败态（`blocked` / `failed`）**：
     - 上方标题更新为“无法开始数据升级” / “数据升级未能完成” / “应用初始化未能完成”，进度条切换为错误色 `--status-danger` 并停止动画；
     - **进度条下方平滑展开**错误详情区块（含脱敏错误码、原因说明；`failed` 升级失败时附带回滚与 `backupDir` 备份目录名说明，`role="alert"`）与操作按钮行（「重试升级 / 重试」、桌面端 `broker-not-writable` 时的「切换到内置存储」、桌面端「退出应用」）。
- **淡出动画与动效降级**：
  - 进入 `fading-out` 时，底层主应用已携带水合后的主题与首屏数据完成首次渲染；覆盖层执行 `opacity: 1 → 0` 与微幅缩放 `transform: scale(1 → 1.015)`（`cubic-bezier(0.22, 1, 0.36, 1)`，`pointer-events: none`；普通初始化态 `240ms`，升级完成态保持 `350ms` 后执行 `400ms` 淡出）。
  - 在 `@media (prefers-reduced-motion: reduce)` 下，indeterminate 位移动画降级为低频静态高亮/微呼吸，进度宽度过渡、状态展开与淡出过渡缩短为即时切换（`0ms`）。

