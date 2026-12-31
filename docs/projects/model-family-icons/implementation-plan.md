# GraphAgent 预置模型族图标、手动家族覆盖与展示回退实施方案

预置结构、手动覆盖和图标回退规则见[专项设计](./design.md)。

## 5. 实施阶段与验收清单

本任务规模适中，按单个批次 4 个阶段顺序实施。前 3 个阶段仅在现有 11 个分片上补齐 `families[]` 与图标资产，先打通并验证存量数据链路；阶段四再新增 3 组真实模型预置数据。

### 阶段一：图标资产补充、预置校验器与存量分片 `families[]`

1. 补充 6 个品牌图标资产至 `packages/shared-ui/src/assets/icon/`：
   - 从 `references/omniroute/public/providers/` 引入 `qwen.svg`、`cohere.svg`、`alibaba.svg`、`minimax.svg`、`meta.svg`；
   - 从 `references/zcode/packages/ui/src/assets/provider-icons/model-provider-xiaomi-mimo.png` 复制并重命名为 `mimo.png`。
   - 在 [presentation.ts](../../../packages/shared-ui/src/presentation.ts) 登记上述 6 个键到 `ICON_ASSET_META`（核对单色/彩色/透明底板策略），并导出 `resolveModelIconMeta`。
2. 扩展 [pack.ts](../../../apps/graph-agent/src/server/models/pack.ts)（`ValidatedPack.familyIcons`、`validateModelPack`、`readModelPackDirectory`、`migrateLegacyModelPackJson`）与 [refresh-presets-manifest.mjs](../../../apps/graph-agent/scripts/refresh-presets-manifest.mjs) 支持分片顶层 `families[]`。
3. 为现有 11 个 `families/*.json` 分片补齐 `families[]` 图标映射（其中 `GLM` 映射 `zai`），运行 `node apps/graph-agent/scripts/refresh-presets-manifest.mjs` 刷新 `manifest.json`，并更新 [presets/model/README.md](../../../apps/graph-agent/resources/presets/model/README.md)。

- [x] `node apps/graph-agent/scripts/refresh-presets-manifest.mjs --check` 通过。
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

1. 按[设计第 3 节](./design.md#3-内置模型族清单新增分片与图标资产决定)取数规范，采集并编写 3 个新分片：`families/minimax.json`（`MiniMax` / `minimax`）、`families/xiaomi.json`（`MiMo` / `mimo`）、`families/meta.json`（`Muse` / `meta`），补齐真实 `presets[]`、`sources[]` 与 `families[]`。
2. 运行 `node apps/graph-agent/scripts/refresh-presets-manifest.mjs` 更新 `manifest.json`，并在 [presets/model/README.md](../../../apps/graph-agent/resources/presets/model/README.md) 记录本次新增模型的数据来源与核对日期。
3. 补充针对新增 3 组模型家族的匹配与图标解析测试（覆盖直连 ID 与带渠道前缀 ID）。

- [x] `node apps/graph-agent/scripts/refresh-presets-manifest.mjs --check` 通过。
- [x] 随包预置单测验证 14 个分片、14 个命名模型族（已移除 `Rerank` / `Decision` / `OpenAI` 非系列占位并拆分 `GPT Image`）全部通过 `validateModelPack`，新增 3 组模型（MiniMax / MiMo / Muse）在聊天模型列表与模型配置页均解析到对应家族图标。
- [x] `pnpm format:check`、`pnpm typecheck`、`pnpm test`、`pnpm build` 全部通过。
