# GraphAgent 预置模型族图标、手动家族覆盖与展示回退设计与实施方案

| 项目 | 内容 |
| --- | --- |
| 范围 | `apps/graph-agent/resources/model-presets/` 模型族图标声明与新增 3 组模型（MiniMax / Xiaomi MiMo / Meta Muse）、`model_configs` 手动模型家族覆盖、`packages/shared-ui` 图标资产补充与解析、`@astra-conductor/contract/graph-agent` 契约扩展、GraphAgent 聊天模型选择器与模型配置页展示与编辑 |
| 依据 | [随包模型预置目录说明](../../../apps/graph-agent/resources/model-presets/README.md) · [供应商标识重构与图标分层设计](../../common/core/provider-identity/design.md) · [模型目录适配设计](../../common/core/provider/model-catalog-adaptation/design.md) |

## 1. 现状核查与持久化设计

### 1.1 现状核查

核查 GraphAgent 业务库与持久化结构后，当前各层数据的实际落盘情况如下：

| 存储位置 | 对应类型与文件 | 是否保存 `family` / 图标 | 现状说明 |
| --- | --- | --- | --- |
| `model_catalogs.models_json`（远端目录缓存表） | `StoredCatalogModel[]`（[repository.ts](../../../apps/graph-agent/src/server/models/repository.ts)） | **否** | 仅保存远端目录聚合出的 `modelId`、`displayName`、`observedBy`、`modelType`、`facts`、`prices`、`endpointDeclarations`、`sourceExtras` 等上游事实，不含 `family` 或 `iconKey`。 |
| `model_configs.config_json`（模型配置表） | `ModelConfigDocument`（[repository.ts](../../../apps/graph-agent/src/server/models/repository.ts)） | **无独立字段** | 仅当用户显式绑定了参考预置时，`shared` / `endpointOverrides` 内的 `presetSnapshot.preset` 附带当时的 `PackPreset.family`。未绑定预置的模型无任何家族信息，且用户无法独立指定家族。 |
| `model_packs` 与随包 `families/*.json`（预置包） | `ModelPack` / `PackPreset`（[pack.ts](../../../apps/graph-agent/src/server/models/pack.ts)） | **仅保存 `family` 名称** | 每条 `preset` 带有 `vendor`、`family`、`series`，但未声明模型族图标键。 |

### 1.2 持久化决定：模型级手动 `family` 覆盖

针对命名独特、无法从 ID 自动推断的模型（如 stealth 模型、API Key 目录中的 preview 与定制版本模型），在持久化层采用以下边界：

1. **`model_catalogs`（远端同步缓存）保持不保存 `family`**：同步模型目录（`refreshCatalog` / `mergeAccountCatalog`）绝不自动生成或写入 `family`，目录重刷也不会覆盖用户的手动设定。
2. **`model_configs.config_json`（`ModelConfigDocument`）新增顶层可选字段 `family?: string`**：
   ```ts
   export interface ModelConfigDocument {
     displayName?: string;
     /** 用户手动指定的模型家族覆盖；默认缺省，同步目录与切换参考模型均不修改。 */
     family?: string;
     manual?: { visibilityRef: string; registeredAt: string };
     endpoints?: { mode: "custom"; selected: EndpointProtocol[] };
     shared?: StoredOverrideLayer;
     endpointOverrides?: Partial<Record<EndpointProtocol, StoredOverrideLayer>>;
   }
   ```
   - **默认无值**：新建或存量记录中该字段均缺省（`undefined`），无需 SQLite 表结构迁移。
   - **作用域继承**：随 `model_configs` 天然支持 `scope: "account"`（单账号覆盖）与 `scope: "offering"`（供应商默认）两层，`account` 覆盖优先于 `offering`。
   - **切换参考模型不修改 `family`**：切换或清除 `presetKey`（参考模型匹配）仅改变自动计算层的来源，绝不写入、覆盖或清空 `ModelConfigDocument.family`。
   - **配置判空与列表状态一致**：`compactConfigDocument` 保留 `doc.family`；`isConfigEmpty` 与 `hasAnyUserConfig`（[support.ts](../../../apps/graph-agent/src/server/models/support.ts)）将 `doc.family` 纳入检查，确保仅手动指定了模型家族的模型保留配置行且列表标记为「已配置」。
   - **图标键不落盘**：`familyIconKey` 始终由当前生效的 `family` 实时查询活动预置包（`activePack`）得到；预置包升级或导入新包后，所有模型的家族图标自动更新。

---

## 2. 预置数据结构扩展与校验规则

### 2.1 分片声明格式

在 `apps/graph-agent/resources/model-presets/families/<vendor>.json` 顶层新增可选数组 `families[]`，按家族集中声明图标键，避免在每条 `preset` 上重复冗余并防止同一家族图标冲突：

```json
{
  "families": [
    { "name": "Gemini", "iconKey": "gemini" },
    { "name": "Lyria", "iconKey": "google" }
  ],
  "presets": [ ... ],
  "sources": [ ... ]
}
```

字段约束：

- `name`：非空字符串（1–256 字符，无控制字符），全包大小写不敏感唯一，与同包内 `presets[].family` 对应。
- `iconKey`：符合统一图标 slug 规范 `/^[a-z0-9][a-z0-9-]{0,63}$/`（与 `ProviderDescriptor.iconKey` 一致）。
- 归属约定：每个 `families/*.json` 分片声明本分片 `presets[]` 使用的模型族；单个供应商分片可包含多个家族（如 `google.json` 含 `Gemini` 与 `Lyria`，`openai.json` 含 `GPT` 与 `OpenAI`）。

### 2.2 清单摘要、校验器与向后兼容

1. **分片摘要计算口径**（[pack.ts](../../../apps/graph-agent/src/server/models/pack.ts) 与 [refresh-model-presets-manifest.mjs](../../../apps/graph-agent/scripts/refresh-model-presets-manifest.mjs) 同步更新）：
   ```text
   sha256( JSON.stringify({ presets, families?, templates?, sources?, rateCards? }) )
   ```
   - `families` 仅在该分片存在 `families` 字段时写入对象参与哈希；不含 `families` 的分片（如 `parameters/*.json` 与历史已导入的 v2 外部包）序列化结果与原口径完全一致，保持 `schemaVersion: 2` 向后兼容。
2. **校验器规则（`validateModelPack`）**：
   - 分片顶层允许键扩充为 `["presets", "families", "templates", "sources", "rateCards"]`。
   - 校验 `families` 为长度上限 128 的数组，逐项校验 `name` 与 `iconKey` 格式，并校验 `name.toLowerCase()` 全包唯一。
   - 若某分片声明了 `families`，则该分片内每条 `preset.family` 必须在全包 `families` 映射中存在对应项；随包预置测试额外断言全部 `presets[].family` 均已声明有效 `iconKey`。
   - 历史外部 v2 包未提供 `families` 时允许通过校验，其 `familyIcons` 为空映射，UI 自动回退供应商图标。
3. **运行期索引与旧包迁移**：
   - `ValidatedPack` 新增 `familyIcons: ReadonlyMap<string, string>`（键为 `family.toLowerCase()`，值为 `iconKey`）。
   - `migrateLegacyModelPackJson` 重算分片摘要时保留 `f.families`。
   - 更新 [apps/graph-agent/resources/model-presets/README.md](../../../apps/graph-agent/resources/model-presets/README.md) 同步记录 `families[]` 结构、摘要键序与新增 3 组模型的取数来源。

---

## 3. 内置模型族清单、新增分片与图标资产决定

在原有 11 个厂商分片（13 个模型族）基础上，新增 **MiniMax**、**Xiaomi MiMo**、**Meta Muse** 3 个厂商分片，随包总计 **14 个分片、16 个模型族**。

图标资产策略已确定：**GLM 复用现有 `zai.svg`；本次共补充 6 个品牌图标资产（`qwen.svg`、`cohere.svg`、`alibaba.svg`、`minimax.svg`、`meta.svg`、`mimo.png`）；其余缺失资产（`hunyuan`、`microsoft`）本次暂不补充**（保留规范 `iconKey` 声明，UI 自动回退至供应商图标或首字符占位）。

| 分片文件 | `vendor` | `family` | `iconKey` | `shared-ui` 资产处理 |
| --- | --- | --- | --- | --- |
| `openai.json` | `openai` | `GPT` | `openai` | 复用现有 `openai.svg`（`monochrome` / `theme`） |
| `openai.json` | `openai` | `OpenAI` | `openai` | 复用现有 `openai.svg`（`monochrome` / `theme`） |
| `anthropic.json` | `anthropic` | `Claude` | `claude` | 复用现有 `claude.svg`（`color` / `theme`） |
| `google.json` | `google` | `Gemini` | `gemini` | 复用现有 `gemini.svg`（`color` / `theme`） |
| `google.json` | `google` | `Lyria` | `google` | 复用现有 `google.svg`（`color` / `theme`） |
| `deepseek.json` | `deepseek` | `DeepSeek` | `deepseek` | 复用现有 `deepseek.svg`（`color` / `theme`） |
| `moonshot.json` | `moonshot` | `Kimi` | `kimi` | 复用现有 `kimi.svg` / `kimi-dark.svg`（`self-backed` / `none`） |
| `xai.json` | `xai` | `Grok` | `grok` | 复用现有 `grok.svg`（`monochrome` / `theme`） |
| `zai.json` | `zai` | `GLM` | `zai` | 复用现有 `zai.svg`（`self-backed` / `none`） |
| `alibaba.json` | `alibaba` | `Qwen` | `qwen` | **本次补充**：引入 `references/omniroute/public/providers/qwen.svg`（MIT）并登记（同步引入 `alibaba.svg` 登记为 `alibaba`） |
| `cohere.json` | `cohere` | `Rerank` | `cohere` | **本次补充**：引入 `references/omniroute/public/providers/cohere.svg`（MIT）并登记 |
| `tencent.json` | `tencent` | `Hunyuan` | `hunyuan` | 暂不补资产，UI 自动回退供应商图标 |
| `microsoft.json` | `microsoft` | `Decision` | `microsoft` | 暂不补资产，UI 自动回退供应商图标 |
| `minimax.json`（阶段四新增） | `minimax` | `MiniMax` | `minimax` | **本次补充**：引入 `references/omniroute/public/providers/minimax.svg`（MIT）并登记 |
| `xiaomi.json`（阶段四新增） | `xiaomi` | `MiMo` | `mimo` | **本次补充**：引入 `references/zcode/packages/ui/src/assets/provider-icons/model-provider-xiaomi-mimo.png`，重命名为 `mimo.png` 并登记 |
| `meta.json`（阶段四新增） | `meta` | `Muse` | `meta` | **本次补充**：引入 `references/omniroute/public/providers/meta.svg`（MIT）并登记 |

补充说明：`alibaba` 图标资产（`references/omniroute/public/providers/alibaba.svg`）随本批一并引入并登记到 `ICON_ASSET_META`，供后续阿里云供应商/品牌展示复用。

### 新增 3 组预置分片的取数规范

`families/minimax.json`、`families/xiaomi.json`、`families/meta.json` 沿用 [model-presets/README.md](../../../apps/graph-agent/resources/model-presets/README.md) 的现有数据规范：

- 从 OpenRouter 目录 API（`https://openrouter.ai/api/v1/models`）与对应官方模型/定价页采集当前在役模型（如 MiniMax 主力文本模型、Xiaomi MiMo 系列、Meta Muse 系列）的 `modelId`、上下文窗口、输出上限、模态、推理模式与阶梯价格。
- 每条 `preset` 完整填写 `key`（`<vendor>/<modelId>`）、`vendor`、`family`、`series`、`capabilities[]`（含 `ioProfiles`、`facts`、`parameterTemplateRef: "chat"`）、`prices[]` 与同分片 `sources[]`（满足 `sourceRef` / `referenceUrl` / `checkedAt` 三者一致）。
- 分片顶层同步声明 `families[]`（`MiniMax` → `minimax`、`MiMo` → `mimo`、`Muse` → `meta`），最后运行 `node apps/graph-agent/scripts/refresh-model-presets-manifest.mjs` 登记分片摘要并通过 `validateModelPack`。

---

## 4. 服务端解析、编辑契约与 UI 回退规则

### 4.1 服务端模型族与图标键解析

在 [apps/graph-agent/src/model-family.ts](../../../apps/graph-agent/src/model-family.ts)（或 [pack.ts](../../../apps/graph-agent/src/server/models/pack.ts)）新增纯函数 `resolveModelFamilyInfo(input)`，统一供 [views.ts](../../../apps/graph-agent/src/server/models/views.ts) 与 [candidates.ts](../../../apps/graph-agent/src/server/chat/candidates.ts) 调用：

```ts
export type ModelFamilySource = "account" | "offering" | "preset" | null;

export interface ResolvedModelFamily {
  /** 最终生效的模型家族（手动覆盖优先于自动推导）。 */
  family: string | null;
  /** 最终生效家族对应的预置图标键（未命中活动预置包时为 null）。 */
  familyIconKey: string | null;
  /** 当前作用域生效的手动覆盖值；未手动指定时为 null。 */
  familyOverride: string | null;
  /** 最终生效值的来源：account / offering 手动覆盖、preset 自动推导、或 null 未匹配。 */
  familySource: ModelFamilySource;
  /** 仅按自动规则（参考模型 → 预置匹配 → 分词）计算得到的家族，不受手动覆盖影响。 */
  autoFamily: string | null;
}
```

解析分为**自动推导层**与**手动覆盖层**两条独立路径，最终由手动覆盖层优先取值：

```mermaid
flowchart TD
  IN["输入：modelId, providerId, localRow, commonRow, pack"] --> OVR{"存在手动家族覆盖？<br/>（localRow.document.family → commonRow.document.family）"}
  IN --> A1{"存在参考模型 presetKey？<br/>（localRow.shared → commonRow.shared）"}
  A1 -->|是| K1["查 pack.byKey(presetKey)<br/>未命中回退 presetSnapshot.preset"]
  K1 -->|命中| AUTO["得到 autoFamily"]
  A1 -->|否| A2["精确 / 最长前缀匹配 matchPreset<br/>先查完整 modelId，再查去除 '/' 前缀的裸 ID"]
  K1 -->|未命中| A2
  A2 -->|单候选命中，或多候选按 providerId==vendor 消歧| AUTO
  A2 -->|未命中| A3["分词匹配 modelFamily(modelId, pack.presets)"]
  A3 -->|命中| AUTO
  A3 -->|未命中| AUTONULL["autoFamily = null"]

  OVR -->|命中 localRow| EFF1["family = localRow.document.family<br/>familySource = 'account'"]
  OVR -->|命中 commonRow| EFF2["family = commonRow.document.family<br/>familySource = 'offering'"]
  OVR -->|均无覆盖| EFF3["family = autoFamily<br/>familySource = autoFamily ? 'preset' : null"]

  EFF1 --> ICON["查 pack.familyIcons.get(family.toLowerCase())"]
  EFF2 --> ICON
  EFF3 --> ICON
  ICON --> OUT["输出 family / familyIconKey / familyOverride / familySource / autoFamily"]
```

关键边界规则：

1. **手动覆盖绝对优先且与参考模型解耦**：
   - 用户为 stealth 模型（如 `horizon-alpha`）或定制 preview 模型手动指定 `family = "Claude"` 后，无论是否绑定参考模型或后续切换参考模型（如从 `claude-sonnet-5-2` 切换到 `gpt-6-sol`），`family` 仍保持 `"Claude"`、`familyOverride` 保持 `"Claude"`；只有 `autoFamily` 随之变为 `"GPT"`。
   - 当用户清除手动覆盖（`family: null`）后，`family` 立即回落到当前的 `autoFamily`。
2. **渠道前缀剥离**：OpenRouter、New API 等聚合渠道的模型 ID 常为 `anthropic/claude-sonnet-5-2`、`openai/gpt-6-sol`、`qwen/qwen4-max`、`minimax/minimax-...`。剥离最后一个 `/` 之前的前缀后再走 `matchPreset` 与 `modelFamily`，确保跨渠道模型优先展示原模型族图标。
3. **多候选消歧**：当同一裸 ID 在 `byExactId` 命中多个厂商预置时，优先选取 `preset.vendor.toLowerCase() === providerId.toLowerCase()` 的条目；若全部候选属于同一 `family` 亦可直接确定，否则继续进入分词匹配。
4. **作用域一致**：`ModelViews` 在 `scope === "offering"` 时 `localRow` 为 `undefined`，自动仅读取 `commonRow.document.family` 与 `commonRow.document.shared?.presetKey`。

### 4.2 契约 DTO 与保存接口扩展

在 [packages/contract/src/graph-agent/models.ts](../../../packages/contract/src/graph-agent/models.ts)（及对应请求解析器）中扩展以下契约（全部向后兼容）：

1. **读模型**：
   - `ModelPack["files"][number]`：新增 `families?: unknown[];`。
   - `GraphModelSnapshot`：新增 `families: Array<{ name: string; iconKey: string | null }>;`（由活动预置包 `activePack` 投影，按名称排序，供配置页家族选择器直接渲染全部可选模型族及图标）。
   - `ModelListItem`：新增 `family?: string | null;` 与 `familyIconKey?: string | null;`。
   - `ModelDetailView`：新增 `family?: string | null;`、`familyIconKey?: string | null;`、`familyOverride?: string | null;`、`familySource?: "account" | "offering" | "preset" | null;`、`autoFamily?: string | null;`。
   - `ChatCandidateModel`：新增 `family?: string | null;` 与 `familyIconKey?: string | null;`。
2. **写接口（`SaveModelDraftRequest`）**：
   - 新增可选字段 `family?: string | null;`。
   - 服务端（[drafts.ts](../../../apps/graph-agent/src/server/models/drafts.ts)）处理规则：
     - **端点覆盖保存（`target !== "shared"`）**：`doc.family` 属于模型级属性，保持原值不改动；若此时显式传入 `input.family !== undefined`，抛出 `ContractValidationError("模型家族仅可在公共配置中修改", "family")`。
     - **公共配置保存（`target === "shared"`，默认）**：
       - `input.family` 为 `null`、`undefined` 或 `trim()` 后为空字符串：均视为清空，删除 `doc.family`，恢复 `autoFamily` 自动推导。
       - `input.family` 为非空字符串：校验 `trim()` 后长度 1–64 且不含控制字符；若与 `pack.familyNames` 大小写不敏感匹配，规范化为活动预置包的标准拼写（如 `"claude"` → `"Claude"`），写入 `doc.family`。
   - 调用方约定：前端在公共配置保存草稿（包括切换 `presetKey`、修改参数/事实/价格）时，将当前有效的手动覆盖值作为 `family` 一并提交（未设置覆盖或用户选择「自动匹配」时传 `null` 或省略），确保切换参考模型不会误清空已有的手动家族覆盖。

### 4.3 共享 UI 图标解析与两处页面落点

在 [packages/shared-ui/src/presentation.ts](../../../packages/shared-ui/src/presentation.ts) 新增统一解析函数：

```ts
export function resolveModelIconMeta(
  model: { familyIconKey?: string | null } | null | undefined,
  fallbackProviderIcon?: IconAssetMeta | null,
): IconAssetMeta | undefined {
  return getIconAssetMeta(model?.familyIconKey) ?? fallbackProviderIcon ?? undefined;
}
```

图标渲染优先级固定为：**匹配/指定的模型族图标（`getIconAssetMeta(model.familyIconKey)`） → 当前账号所属供应商图标 → `ProviderMark` 首字符占位**（占位字符优先取 `model.family`，无家族时取供应商展示名）。未补资产的 `iconKey`（`hunyuan`、`microsoft`）在 `getIconAssetMeta` 返回 `undefined`，直接进入供应商图标回退。

两处页面的具体调整：

| 页面与组件 | 调整位置 | 交互与图标规则 | 不变边界 |
| --- | --- | --- | --- |
| **聊天模型选择器**<br/>[ChatModelPicker.vue](../../../apps/graph-agent/ui/src/components/test-chat/ChatModelPicker.vue) | 1. 模型列表每一行（`.model-row-btn`）<br/>2. 底部触发胶囊按钮（`.model-picker-trigger`，已选中 `activeModel` 时） | 使用 `resolveModelIconMeta(model, resolveAccountProviderIcon(account))`；未选中模型但有 `activeAccount` 时仍显示供应商图标。 | 顶部**供应商筛选下拉**（`provider-switch-btn` 与 `provider-submenu`）代表渠道供应商，保持显示供应商图标。 |
| **模型配置页（展示）**<br/>[ModelsPage.vue](../../../apps/graph-agent/ui/src/pages/ModelsPage.vue)<br/>[CatalogPanel.vue](../../../apps/graph-agent/ui/src/components/models/CatalogPanel.vue)<br/>[ModelFactsPanel.vue](../../../apps/graph-agent/ui/src/components/models/ModelFactsPanel.vue) | 1. `ModelsPage.vue` 计算当前供应商的 `IconAssetMeta`（`resolveProviderIconMeta` / `resolveCustomProviderIconMeta`）与 `providerName`，透传给 `CatalogPanel`<br/>2. `CatalogPanel.vue` 左侧模型列表每一行 `.catalog-item-head` 前置 `<ProviderMark size="sm" />`<br/>3. 右侧详情页标题行（`ModelFactsPanel.vue` 与 `CatalogPanel.vue` 兜底详情头的 `.editor-title-row`）前置 `<ProviderMark size="sm" />` | 均使用 `resolveModelIconMeta(itemOrDetail, props.providerIcon)`；列表行保留现有右侧 `ModelTypeIcon`（表示文本/图像/音频类型），品牌标与类型标分工明确不重叠。 | 顶部供应商/接入点下拉选择器仍遵循[图标分层设计](../../common/core/provider-identity/design.md#31-模型管理选择器规则)使用供应商/接入点图标。 |
| **模型配置页（手动指定模型家族）**<br/>[ModelFactsPanel.vue](../../../apps/graph-agent/ui/src/components/models/ModelFactsPanel.vue) | 基础配置区（与「模型类型」「参考模型」同区）新增「模型家族」`ConfigField` | 1. 下拉首项为「自动匹配（当前：`autoFamily` / 未匹配）」，其余项来自 `snapshot.families`（带模型族图标）。<br/>2. 展示当前来源标签（`用户覆盖` / `供应商默认` / `自动匹配`），存在当前层覆盖时提供「重置为自动」动作。<br/>3. 切换参考模型（`presetKey`）时仅更新「自动匹配」项的预览家族，不修改已选中的手动家族草稿或已保存覆盖。<br/>4. 仅在公共配置视图（`editTarget === "shared"`）可编辑，端点覆盖视图只读展示；提交公共配置草稿时始终携带当前家族草稿值（手动覆盖值，或 `null` 表示清空恢复自动匹配）。 | 同步远端目录、手工登记模型表单默认不写入 `family`；未手动指定时始终保持 `null`（走自动推导）。 |

---

## 5. 实施阶段与验收清单

本任务规模适中，按单个批次 4 个阶段顺序实施。前 3 个阶段仅在现有 11 个分片上补齐 `families[]` 与图标资产，先打通并验证存量数据链路；阶段四再新增 3 组真实模型预置数据。

### 阶段一：图标资产补充、预置校验器与存量分片 `families[]`

1. 补充 6 个品牌图标资产至 `packages/shared-ui/src/assets/icon/`：
   - 从 `references/omniroute/public/providers/` 引入 `qwen.svg`、`cohere.svg`、`alibaba.svg`、`minimax.svg`、`meta.svg`；
   - 从 `references/zcode/packages/ui/src/assets/provider-icons/model-provider-xiaomi-mimo.png` 复制并重命名为 `mimo.png`。
   - 在 [presentation.ts](../../../packages/shared-ui/src/presentation.ts) 登记上述 6 个键到 `ICON_ASSET_META`（核对单色/彩色/透明底板策略），并导出 `resolveModelIconMeta`。
2. 扩展 [pack.ts](../../../apps/graph-agent/src/server/models/pack.ts)（`ValidatedPack.familyIcons`、`validateModelPack`、`readModelPackDirectory`、`migrateLegacyModelPackJson`）与 [refresh-model-presets-manifest.mjs](../../../apps/graph-agent/scripts/refresh-model-presets-manifest.mjs) 支持分片顶层 `families[]`。
3. 为现有 11 个 `families/*.json` 分片补齐 `families[]` 图标映射（其中 `GLM` 映射 `zai`），运行 `node apps/graph-agent/scripts/refresh-model-presets-manifest.mjs` 刷新 `manifest.json`，并更新 [model-presets/README.md](../../../apps/graph-agent/resources/model-presets/README.md)。

- [x] `node apps/graph-agent/scripts/refresh-model-presets-manifest.mjs --check` 通过。
- [x] 随包预置单测验证现有 11 个分片、内置命名模型族均具备符合 slug 规范的 `iconKey`；已具备资产的 14 个键（`openai`、`claude`、`gemini`、`google`、`deepseek`、`kimi`、`grok`、`zai`、`qwen`、`cohere`、`alibaba`、`minimax`、`meta`、`mimo`）均在 `ICON_ASSET_META` 注册。
- [x] 不含 `families` 字段的历史 v2 预置包仍可通过 `validateModelPack` 校验，摘要计算无破坏性变更。

### 阶段二：手动 `family` 覆盖持久化、服务端解析与契约透出

1. 在 [repository.ts](../../../apps/graph-agent/src/server/models/repository.ts) 的 `ModelConfigDocument`、`compactConfigDocument`、`isConfigEmpty` 及 [support.ts](../../../apps/graph-agent/src/server/models/support.ts) 的 `hasAnyUserConfig` 中支持可选 `family?: string`。
2. 实现统一解析函数 `resolveModelFamilyInfo`，分层输出 `family`、`familyIconKey`、`familyOverride`、`familySource`、`autoFamily`。
3. 扩展 [packages/contract/src/graph-agent/models.ts](../../../packages/contract/src/graph-agent/models.ts) 与 [model-operations.ts](../../../packages/contract/src/graph-agent/model-operations.ts) 中的 `ModelPack`、`GraphModelSnapshot`、`ModelListItem`、`ModelDetailView`、`ChatCandidateModel` 与 `SaveModelDraftRequest`。
4. 在 [drafts.ts](../../../apps/graph-agent/src/server/models/drafts.ts) 的 `saveDraft` 中支持写入与清空 `doc.family`（保证切换 `presetKey` 不改写 `doc.family`），并在 [views.ts](../../../apps/graph-agent/src/server/models/views.ts)、[candidates.ts](../../../apps/graph-agent/src/server/chat/candidates.ts) 与 [catalog.ts](../../../apps/graph-agent/src/server/models/catalog.ts) 中透出家族与图标字段。

- [x] 单元测试验证：同步模型目录后 `model_catalogs` 与 `model_configs` 均不自动写入 `family`。
- [x] 单元测试验证：手动指定 `family`（账号级与供应商默认级）覆盖自动推导结果；切换参考模型（`presetKey`）仅改变 `autoFamily`，不改写已保存的 `familyOverride`；公共配置保存传入 `family: null`、`undefined` 或 `trim()` 后空串均清空 `doc.family` 并恢复 `autoFamily`；端点覆盖保存不触碰 `doc.family`。
- [x] 单元测试覆盖：原厂直连模型（`gpt-6-sol`）、聚合渠道带前缀模型（`anthropic/claude-opus-5-5`）、未收录新型号（`qwen7-max`）、以及 stealth / 定制命名模型（未覆盖返回 `null`，手动指定后返回对应家族与图标）。

### 阶段三：GraphAgent 前端展示、手动编辑与回退验证（存量数据）

1. 更新 [ChatModelPicker.vue](../../../apps/graph-agent/ui/src/components/test-chat/ChatModelPicker.vue)：模型列表行与触发胶囊优先渲染模型族图标，未命中或资产缺失时回退账号供应商图标；保持供应商筛选菜单为供应商图标。
2. 更新 [ModelsPage.vue](../../../apps/graph-agent/ui/src/pages/ModelsPage.vue)、[CatalogPanel.vue](../../../apps/graph-agent/ui/src/components/models/CatalogPanel.vue) 与 [ModelFactsPanel.vue](../../../apps/graph-agent/ui/src/components/models/ModelFactsPanel.vue)：
   - 在模型列表项与模型详情标题行展示图标（优先模型族图标，未命中或资产缺失时回退当前供应商图标）。
   - 在 `ModelFactsPanel.vue` 增加「模型家族」配置控件，支持选择内置模型族覆盖或重置为自动匹配，且切换参考模型时不修改用户已选的手动家族覆盖。
3. 补充前端组件测试，覆盖“自动命中模型族图标”“手动覆盖模型族覆盖参考模型/自动推导”“未命中模型族或未补图标资产回退供应商图标/首字符占位”与“切换参考模型不改写手动家族”场景。

- [x] 基于现有 11 个预置分片，聊天模型列表、触发按钮与模型配置页（左侧列表 + 右侧详情标题）均正确展示模型族图标与回退图标；手动指定/重置模型家族后两处即时同步更新。
- [x] `pnpm format:check`、`pnpm typecheck`、`pnpm test`、`pnpm build` 全部通过。

### 阶段四：补充 MiniMax、Xiaomi MiMo 与 Meta Muse 真实模型预置数据

1. 按第 3 节取数规范，采集并编写 3 个新分片：`families/minimax.json`（`MiniMax` / `minimax`）、`families/xiaomi.json`（`MiMo` / `mimo`）、`families/meta.json`（`Muse` / `meta`），补齐真实 `presets[]`、`sources[]` 与 `families[]`。
2. 运行 `node apps/graph-agent/scripts/refresh-model-presets-manifest.mjs` 更新 `manifest.json`，并在 [model-presets/README.md](../../../apps/graph-agent/resources/model-presets/README.md) 记录本次新增模型的数据来源与核对日期。
3. 补充针对新增 3 组模型家族的匹配与图标解析测试（覆盖直连 ID 与带渠道前缀 ID）。

- [x] `node apps/graph-agent/scripts/refresh-model-presets-manifest.mjs --check` 通过。
- [x] 随包预置单测验证 14 个分片、14 个命名模型族（已移除 `Rerank` / `Decision` / `OpenAI` 非系列占位并拆分 `GPT Image`）全部通过 `validateModelPack`，新增 3 组模型（MiniMax / MiMo / Muse）在聊天模型列表与模型配置页均解析到对应家族图标。
- [x] `pnpm format:check`、`pnpm typecheck`、`pnpm test`、`pnpm build` 全部通过。
