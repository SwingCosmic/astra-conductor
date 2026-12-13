# 试聊选型实施计划

状态：待实施。设计依据：[试聊输入区域直接选模型与思考强度](./design.md)。交互、请求语义和错误语义以设计为准，本文维护任务、依赖和验收状态。

## 总体顺序

先交付候选读取与线框原型，再以一次切换完成按请求选型和全局测试绑定的退役，最后统一联调与文档同步。

```mermaid
flowchart LR
  DEP["模型目录适配实施计划<br/>阶段 1、3"] --> S1["阶段 1<br/>候选读取与线框原型"]
  S1 --> S2["阶段 2<br/>按请求选型并退役全局测试绑定"]
  S2 --> S3["阶段 3<br/>联调、文档同步与交付检查"]
```

依赖[模型目录适配实施计划](../../common/core/provider/model-catalog-adaptation/implementation-plan.md)的阶段 1（契约中的端点集合与聚合条目）和阶段 3（聚合模块与端点选择存储）。该计划的阶段 4、5、6 不产出本计划的输入，可与本计划并行。

测试夹具使用虚构模型、路径和凭据。新增测试覆盖候选生成、按请求解析、调用身份篡改拒绝、撤权与改绑取消，以及迁移对旧测试选择的处理。

## 阶段 1：候选读取与线框原型

依赖：模型目录适配实施计划的阶段 1、3。

设计引用：[候选范围与交互](./design.md#4-候选范围与交互)、[本次思考强度](./design.md#51-本次思考强度)。

步骤：

1. 线框原型（设计验证任务）：试聊输入区工具栏的模型选择器（按账号分组、多端点展开）、思考强度选择器、无可调用模型的状态。使用虚构数据，覆盖加载、空、错误状态；评审通过后作为阶段 2 的实现依据。
2. 候选读取：`apps/graph-agent/src/server/model-service.ts` 新增试聊候选读取命令，从各账号已取得的目录与手工登记生成 `text-llm` 候选，按账号、供应商、接入点标识并列出可执行端点，标明尚未读取目录的账号；`apps/graph-agent/src/server/model-routes.ts` 注册该命令。
3. 测试：`apps/graph-agent/test/server.test.ts` 增加候选用例——跨账号同 ID 模型分别列出、跨族同 ID 模型合并、多端点展开、非文本模型与未适配端点排除、目录未读取的账号状态。

验收：

- [ ] 夹具的两个账号下有同 ID 的文本模型：候选按账号分别列出，并标明供应商、接入点与协议。
- [ ] 同一账号的模型在 OpenAI 族声明 Responses、在 Anthropic 族声明 Messages：候选合并为一项，两个端点均可选择。
- [ ] 夹具含图片模型、类型待核实的模型和只有未适配协议的模型：候选只列出符合设计第 4 节四项条件的文本模型。
- [ ] 账号尚未读取目录：候选结果中该账号标为目录未读取；候选读取只使用已缓存的目录，不发起远端发现。
- [ ] 线框原型经评审，覆盖模型选择器、思考强度选择器及无可调用模型的状态。

## 阶段 2：按请求选型并退役全局测试绑定

依赖：阶段 1，以及模型目录适配实施计划的阶段 1、3。开始前确认设计第 6 节的待决项「原生代理携带调用身份的具体形式」和「`model_state` 四个旧字段的退役方式」。入口切换与全局测试绑定的移除在同一提交内完成。

设计引用：[移除全局测试绑定](./design.md#3-移除全局测试绑定)、[候选范围与交互](./design.md#4-候选范围与交互)、[本次思考强度](./design.md#51-本次思考强度)、[请求携带调用身份](./design.md#52-请求携带调用身份)。

步骤：

1. 调用身份契约：`packages/contract/src/graph-agent/chat.ts` 的 `TestChatRequest` 与 `NativeChatRequest` 增加 `selection` 与本次参数，更新 `parseTestChatRequest`；`nativeChatOperation` 按确定的方案携带调用身份。
2. 按请求解析：`apps/graph-agent/src/server/model-service.ts` 的 `readSavedCall` 改为按 `selection` 解析并校验（账号可见、启用、有权访问、绑定有效、修订一致），调用固定身份、参数、价卡和修订。
3. 入口切换：`apps/graph-agent/src/server/chat-service.ts` 的 `proxy` 与 `testChat`、`native-proxy-routes.ts`、`native-proxy.ts` 改用本次选择；入站校验 URL 所属协议、所选端点、精确模型 ID 与请求体一致。
4. Gemini 文本端点：在 `packages/contract/src/graph-agent/chat.ts` 的 `nativeChatPaths` 登记 `gemini-generate-content`，补齐页面请求、代理与 JSON/SSE 读取（`apps/graph-agent/ui/src/services/native-chat-reply.ts`）。
5. 退役全局绑定：
   - 移除契约中的 `saveModelSelection`、`SaveModelSelectionRequest`、`GraphModelSnapshot.savedSelection`、`FamilyModelItem.isSavedTestModel`（`packages/contract/src/graph-agent/models.ts`、`model-operations.ts`）。
   - 移除 `model-routes.ts` 的 `selection/save` 命令、`model-service.ts` 的 `saveModelSelection`、`model-repository.ts` 的 `select` 及对 `model_state` 旧字段的读写。
   - 在 `apps/graph-agent/src/platform/business-database.ts` 的 `migrations` 中退役 `model_state` 的 `selected_config_id`、`operation_id`、`profile_id`、`binding_revision`，按待决项确定的清空取值或随表重建删除执行；与模型目录适配实施计划阶段 3 的建表迁移同批落地时并入该迁移，否则追加下一项。
   - 移除界面入口：`ModelFactsPanel.vue` 的「用于测试对话」「前往测试对话」与「当前测试模型」标记，`ModelsPage.vue` 的「打开当前测试模型」。
6. 试聊界面：`apps/graph-agent/ui/src/pages/TestChatPage.vue` 工具栏加入模型选择器与思考强度选择器，含「使用模型默认」、生成期间锁定与无可调用模型时的说明。
7. 配套更新：`apps/graph-agent/ui/src/services/model-management.ts` 移除 `saveModelSelection` 并接入新命令；`CatalogPanel.vue` 去掉对已保存测试选择的依赖；`CustomProvidersPanel.vue` 的供应商删除影响提示去掉「当前测试模型」一行；同步演示数据与测试夹具。
8. 测试：`apps/graph-agent/test/server.test.ts` 增加按请求解析、调用身份篡改拒绝、撤权与改绑取消等用例；新增 `apps/graph-agent/ui/test/test-chat-page.test.ts` 覆盖选择器、强度、锁定与空状态。

验收：

- [ ] 模型页编辑或切换模型：界面没有「用于测试对话」「打开当前测试模型」和测试模型标记，服务端不再写入全局测试绑定。
- [ ] 契约、服务端和前端的源码中没有 `saveModelSelection`、`savedSelection`、`isSavedTestModel` 的引用。
- [ ] 升级含旧测试选择的业务库：原配置行保留，`model_state` 读出的测试绑定为空，模型端点集合按自动模式读取。
- [ ] 试聊可跨供应商、跨账号选择模型：所有符合设计第 4 节四项条件且已取得目录的文本模型可选，同 ID 模型按账号区分，多端点可分别选择。
- [ ] 尚未读取目录的账号显示加载状态与读取动作；进入试聊不触发所有账号的远端发现。
- [ ] Chat、Responses、Anthropic Messages 与 Gemini GenerateContent 四个文本端点逐个发送成功，回答、用量与费用标识发送时的模型、账号、端点与参数。
- [ ] 调整强度后发送：请求预览与实际发送使用同一临时强度；重读模型配置时默认参数未被修改，其他页面不受影响。
- [ ] 模型关闭思考或思考能力为 `none`：请求中没有残留强度参数。
- [ ] 强度不在所选模型的候选档位内，或调用身份被篡改：服务端在发送前拒绝，没有上游请求。
- [ ] 生成中尝试切换模型或强度：选择锁定。生成中撤权、改绑或收到迟到事件：请求取消，回答、计量和费用没有错配。
- [ ] 没有可调用模型：输入区域可见并说明原因。
- [ ] `@astra-conductor/graph-agent` 的 `test` 通过（含 `test:ui`）。

## 阶段 3：联调、文档同步与交付检查

依赖：阶段 2。

步骤：

1. Web 与 Electron 两个入口按各阶段的验收清单走查。
2. 同步事实性文档：
   - `docs/graph-agent/design/test-chat-streaming.md`：「原生请求与绑定」一节及请求时序图，原生入口表增加 Gemini GenerateContent。
   - `docs/graph-agent/design/frontend-contract.md`：`GraphModelSnapshot` 中的 `savedSelection`、模型配置命令与单轮测试聊天请求。
   - `docs/graph-agent/design/business-database.md`：`model_state` 的字段说明与关系图中的「已保存选择」连线。
   - `docs/graph-agent/ui/model-configuration/interaction.md`：测试选择相关的入口、删除影响提示与验收表述。
   - `docs/graph-agent/ui/interaction-refinement/design.md`：涉及测试选择的表述。
3. 运行 `pnpm format:check`、`pnpm typecheck`、`pnpm test`、`pnpm build`；涉及 Electron 或打包的变更再运行 `pnpm package:graph-agent`。

验收：

- [ ] Web 与 Electron 入口使用同一契约、校验、数据升级和界面行为。
- [ ] 上述文档与实现一致；除历史阶段记录外，文档中没有对已移除命令和全局测试绑定的现行描述。
- [ ] `pnpm format:check`、`pnpm typecheck`、`pnpm test`、`pnpm build` 通过；涉及 Electron 或打包时，GraphAgent 的打包检查通过。

## 说明

验收条目初始为未完成状态，确认通过后再勾选。执行命令、调试过程和运行结果存入独立任务记录，不写入本文。
