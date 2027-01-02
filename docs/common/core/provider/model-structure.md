# 模型目录、预置数据与迁移

目录中的最小可选项是某个账号在已解析端点上的一项操作。协议族已有真实连接时，同族明细端点都可以编辑参数；试聊还要求该端点可以执行。同一型号可以有多个操作，同一操作也可以由专用模型、供应商服务或一个封装后的 LLM 实现。模型配置页据此生成筛选项、参数表单和报价视图。

`ProviderOperation` 含聊天、图像、视频、音乐、向量、重排、语音合成、转写、决策和图像识别十项；每项对应一种模型类型。`ModelFacts` 按型号在具体端点上的条目逐字段合并，`ModelParameters` 按作用域保存为模型配置的调用参数。类型如何决定选项、型号如何投影到端点，以及结果返回方式、批处理、调用级参数、模态图标、来源标识与「覆盖远端目录」，见[模型类型与选项适用](../../../projects/model-type-governance/design.md#模型类型与选项适用)。工具绑定与决策输出契约仍属后续设计。[现有 DTO](../../../../packages/contract/src/common/dto/model.ts) · [实施进度](../../../projects/model-type-governance/implementation-plan.md#模型类型前置与选项治理)

## 模型类型与选项适用

型号类型的证据判定、类型驱动的编辑顺序与各类型的选项适用，以及结果返回方式、批处理、调用级参数、模态图标、来源标识与「覆盖远端目录」，见[模型类型与选项适用设计](../../../projects/model-type-governance/design.md)；实施进度见[模型类型前置与选项治理](../../../projects/model-type-governance/implementation-plan.md)。

## 身份、能力、部署与报价

| 对象 | 标识与主要字段 | 归属和用途 |
| --- | --- | --- |
| 型号预置 `ModelPreset` | 稳定的 `key`（如 `openai/gpt-4.1-mini`），原厂 `vendor`，`family / series / modelId`，`displayName`、`checkedAt`、`referenceUrl`、`sourceRef`，可选 `inherit`（`presetKey + fields + referenceUrl`）与 `prices` | 随应用打包的可更新数据文件。保存原厂身份和有证据的能力；部署照用原始上游 ID。`inherit.fields` 是同系列允许继承的字段白名单 |
| 能力条目 `capabilities[]` | 预置内按 `operation` 一条，含 `ioProfiles[]`（`kind / requiredInputs / optionalInputs / outputs`）、`facts`、`parameters`（建议默认值）、`parameterTemplateRef`、`rateCardRefs[]`（`rateCardId + revision + planKey`） | 一个操作拥有自己的输入输出组合、限额、可调整参数及价卡引用。目录行可以折叠成一个型号，筛选与调用会定位到具体操作 |
| 路由部署 | 供应商、接入点、账号、明细协议（`protocol`）、`upstreamModelId` 与 `bindingRevision` 选择；按 `operation` 记录实际开放的 `ioProfile` 与报价 | 账号发现提供观测值，宿主核对执行能力及授权。手工部署即使没有精确预置也能管理。绑定保留原始 ID；匹配预置不会改写请求目标 |
| [服务端工具调用](#服务端工具调用) | 调用方模型配置中的支持开关、工具名与适用协议 | 记录供应商在本次模型请求内可执行的工具，供请求组装时排除同名本地工具 |
| 工具绑定（后续设计） | 有方向的「主调能力 → 工具 → 模型能力或服务能力」、执行位置与已批准的绑定 | 需要指定执行目标时，分别登记供应商托管和 GraphAgent 代调的目标。[决策与工具绑定](../../../projects/model-configuration/decision-and-tools.md) |
| 价目表 `RateCard` | `rateCardId`、版本、接入产品、套餐、区域、币种、生效期、计费行及条件规则 | 同一型号在官方 API、中转和订阅下可有不同报价。用「部署 × 操作 × 接入产品/套餐」选定适用的卡与版本；单价、阶梯、峰谷及订阅权益保存在价目表。[报价结构与计算](./model-pricing.md) |

网关聚合目录、当前令牌的可见目录、GraphAgent 的可执行绑定分别保留证据。对网关内部的渠道可见性按实际回执记录；公开挂牌价与当前账号价格分开。无型号的网页搜索服务可作为工具目标进入会话费用明细，无需增加一个虚构模型预置。[New API 与 Hermes 源码对照](../../../projects/model-configuration/implementation-references.md)

**账号级目录发现与发现模式。** 数据包里的 `family` 描述原厂型号家族（如 GPT）；连接的 `protocolFamily` 描述原生推理 API 协议族（如 `openai`）。模型目录发现与推理协议族解耦，由账号级发现模式（`vendor-full`、`vendor-filtered`、`protocol-native`、`manual-only`）决定拉取来源，拉取结果合并为当前账号的一份与协议无关的去重模型清单，目录源专属原始字段隔离存放在 `sourceExtras` 中。同一模型只保存一份模型级配置（`shared` 公共层 + 稀疏 `endpointOverrides[protocol]`），凡当前供应商提供且支持该模型类型的已适配端点均可勾选，不受该协议族是否具备独立目录接口的限制。[账号级目录与模型配置表](../../../graph-agent/design/business-database.md#模型配置表)

通用 LLM 的模型选择始终携带具体 `protocol`，包括当前供应商只开放一个端点或没有列表接口的情形。注册为单一业务端点的专用族允许用 `protocolFamily` 选择默认端点，输入省略 `protocol` 与显式 `null` 归一为同一选择。服务端解析注册的唯一稳定协议，绑定、价卡和能力校验都使用解析后的端点；目录有无列表单独判断。

若同一部署可选择多个服务层或套餐，为每种获准的接入方案分别保留对应的 `rateCardId`。执行时固定所选方案和报价修订；UI 只在已选定的方案内展示金额。

模型身份和可执行部署分开更新。例如网关可以把自定义部署命名为 `draw-prod`，管理员将它关联到某个图像预置。目录可以展示该型号的建议尺寸，但请求仍带 `draw-prod`，只发往该账号批准的地址。两个账号同名部署分别保留自己的限额、授权和套餐。

## 操作与输入输出

操作描述用途，模态描述 API 收发的语义内容。每项操作对应一种[模型类型](../../../projects/model-type-governance/design.md#类型与操作的对应)。下表是形状示例，具体型号只声明实测或来源明确的组合。一个音频输入可以供转写、音乐生成或聊天使用，单看模态无法决定操作。

| `operation` | 典型输入 → 输出 | 参数和结果形状示例 |
| --- | --- | --- |
| `chat` 对话／文本生成 | 文本，可附图像等 → 文本 | 支持的采样参数、上下文和输出预算、推理强度；可选工具调用 |
| `image-generation` 图像生成／编辑 | 文本 → 图像；文本 + 图像 → 图像，可附文本 | 尺寸、宽高比、质量、张数、可选遮罩；结果为图像资产，可同时返回说明文本 |
| `video-generation` 视频生成 | 文本，可附图像、视频或音频 → 视频，可附音轨 | 输出时长、分辨率、帧率、是否含音轨；可返回异步任务，完成后取得视频 |
| `music-generation` 音乐生成 | 描述或歌词，可附参考音频 → 音频 | 时长、纯音乐／人声、可用风格、输出格式；按当前模型声明展示 |
| `embeddings` 向量化 | 文本或图像等 → 向量 | 批量上限、允许维度、编码；结果记录每个输入的索引与向量 |
| `rerank` 重排序 | 查询文本 + 候选文档 → 相关性分数或有序引用 | 候选数、top K、分数类型；各项可回指原始文档。普通相关性分数不可当作选项概率 |
| `audio-speech` TTS | 文本，可附参考音频 → 音频 | 音色、语速、编码、采样率，结果为语音或音频流 |
| `audio-transcription` ASR | 音频 → 文本 | 语种、时间戳、声道等；带时间戳的片段是文本结果的结构化元数据 |
| `image-recognition` 图像识别 | 图像，可附文本提示或约束 → 文本 | OCR、图像数据标注、图像分割、内容识别；经专有 API 接入，结果为文本 |
| `decision` 决策 | 状态和具体问题，含候选 → 选择 | 分支 ID、二分类结果或候选 ID 顺序由输出契约约束；可附有来源的分数、概率或置信度 |

**双向模态词表。** `text` 文本、`image` 图像、`video` 视频、`audio` 音频、`file` 文件、`choice` 选择。另有 `vector`（向量）和 `scores`（带索引或候选 ID 的数值结果）。同一词表用于输入和输出；`choice` 也可以作为下游能力的输入。语音和音乐通过操作及可选音频子类型区分。文件可声明允许的 MIME、字节上限和页数。图像以 URL 返回、音频通过文件上传，仍属于图像或音频；确实对外接收 PDF 等文档并处理其内容的端点才声明 `file`。JSON、base64、文件 ID 或下载地址属于传输编码。

**组合以一次调用为准。** 每个 `ioProfile` 有稳定的 `kind`、`requiredInputs`、`optionalInputs` 和 `outputs`。必需输入同时满足，可选输入可随同提交。同一型号上某种输入可带可不带时（如生成图像时附参考图），用一个 profile 的 `optionalInputs` 表达；两种组合由不同端点承接时分别建 profile（如图片生成与图片编辑）。输出列表表示同一结果可交付的模态；与主输出一同返回的可选输出（如图像附带的说明文本）登记在[型号的输出模态](../../../projects/model-type-governance/design.md#各类型的选项适用)上，互斥结果或独立端点用不同 profile。细化约束放在对应 profile 下，如文件类型、候选数量、输入长度或结果编码。一个型号的多个 profile 的输入并集和输出并集只用于展示概览。搜索「音频 → 图像」时，两端必须命中同一可用 profile。[筛选语义](../../../projects/model-configuration/interaction.md#查询语义)

**事实、可调项和本地默认值。** `facts` 存已知规格或硬上限。`parameterTemplateRef` 指向数据包内按操作登记的参数模板，声明值类型、单位、范围和枚举；`parameters` 保存该操作的建议默认值，用户可逐项覆盖。例如「最长可生成 30 秒」是视频能力事实，「本次生成 8 秒」是请求参数，「每生成 1 秒」是计费单位。三项各有来源，变更一项不会自动改写另外两项。对不适用的字段隐藏控件；适用但资料缺失的字段显示「未知」。

### 服务端工具调用

**模型配置和单轮 Chat 已接入。** 文本生成模型的 `chat` 操作在「工具调用」旁提供「服务端工具调用」开关。开启后可从供应商预置勾选或手填支持的工具。这里的服务端指在同一次推理请求内执行工具的上游供应商。由 GraphAgent 调用的函数、独立搜索服务和本地挂载的 MCP 工具都算本地工具，即使服务部署在远端。

`toolCalling` 描述模型能否向宿主发起工具调用，`parallelToolCalling` 描述能否并行发起。服务端工具与这两个事实独立。例如纯文本模型可通过供应商的图像理解工具获取描述，模型自身的 `inputModalities` 和派生的 `vision` 保持原值，附件仍按实际端点的输入约束校验。

#### 配置与继承

在 GraphAgent 的 `ModelOverrides` 中增加可选的 `serverToolCalling`。开关与列表作为一个配置项保存和重置。下例只选择了千问的两项工具。

```json
{
  "serverToolCalling": {
    "enabled": true,
    "tools": [
      { "name": "web_search", "protocols": ["openai-responses"] },
      { "name": "web_extractor", "standardName": "web_extract", "protocols": ["openai-responses"] }
    ]
  }
}
```

- `enabled` 为布尔值。各层均未设置时使用当前绑定匹配的已核实预置，无可用预置时默认关闭。关闭保留已填列表，生效集合为空。开启但未填工具时也为空，界面提示「尚未添加服务端工具」。开关记录本地对支持情况的配置，无法禁止上游自行触发内置工具。
- `tools` 每行填写供应商公开的 `name` 和非空的 `EndpointProtocol[]`。名称去除首尾空白后区分大小写，禁止空名、内部空白和控制字符。相同名称只保留一行，多协议在该行勾选。重复名称、重复协议、未知协议或非聊天端点按行报错。显示名只用于展示。
- 每行可填一个标准工具名 `standardName`，对应 GraphAgent 工具目录中的稳定名称，采用小写 ASCII `snake_case`。去除首尾空白后为空则省略。未填时只匹配原名，不做模糊匹配。映射仅用于识别冲突，协议声明、回执与续写始终保留供应商原名和原生参数。
- 按账号端点、账号公共层、接入点端点、接入点公共层的顺序，取首个明确设置的完整对象。编辑公共层时跳过端点层，自定义供应商只读写账号范围。显式关闭或空表可屏蔽继承项，重置删除本层对象。数组不跨层拼接。切到其他模型类型后保留旧值、停止生效并拒绝新增或修改。
- 现有 `shared` 和 `endpointOverrides[protocol]` 随模型配置保存。添加预置时复制工具名、协议和可选映射。用户可修改或清空映射，读取时不再用预置补回。刷新目录、改参考型号、更新预置均不自动改写选择。工具配置不参与型号系列继承、覆盖远端目录或普通调用参数序列化。

#### 供应商预置与协议

GraphAgent 的[供应商预置](../../../../apps/graph-agent/resources/presets/provider/README.md)按 `provider/<providerId>/<offeringId>.json` 拆分。每项记录工具名、可选标准名、中文标签、明细协议、适用型号、触发方式和来源。模型服务负责读取和筛选数据，Core 负责协议编码和接入点硬约束。工具清单留在资源文件中，新增同类工具无需修改供应商代码。

供应商和[模型预置](../../../../apps/graph-agent/resources/presets/model/README.md)共用[清单校验脚本](../../../../apps/graph-agent/scripts/refresh-presets-manifest.mjs)，各自维护修订与分片摘要。导入或回滚模型包只影响模型预置。加载供应商清单时，先校验路径、摘要和结构，再发布候选。加载失败时显示预置不可用，保留已保存配置，依赖该预置的行暂停生效。

相同协议族下的 `openai-chat` 与 `openai-responses` 分别匹配。只限 Anthropic Messages 的工具只登记 `anthropic-messages`。同名模型经中转站接入时，按中转站实际能力配置。

| 接入范围 | 工具与依据 | 适用条件 |
| --- | --- | --- |
| 千问 Token Plan 推理接入点 `alibaba / aliyun-token-plan` | 联网搜索 `web_search`、文搜图 `web_search_image`、图搜图 `image_search`、网页抓取 `web_extractor`、代码解释器 `code_interpreter`。[个人版](https://platform.qianwenai.com/docs/token-plan/personal/token-plan-personal-overview) · [团队版](https://platform.qianwenai.com/docs/token-plan/team/token-plan-team-overview) | 限 `openai-responses`。按[型号与接入点](./provider-catalog.md#百炼与千问)声明支持的工具，模型自动选择是否调用，按 Credits 抵扣 |
| DeepSeek API | 联网搜索 `web_search`。[Responses 工具支持表](https://api-docs.deepseek.com/zh-cn/guides/responses_api/) | `deepseek-v4-pro` 的 `openai-responses` 需原生声明。排除忽略此工具的 `deepseek-flash` |
| GLM Coding Plan | [通用图像理解](https://docs.bigmodel.cn/cn/coding-plan/mcp/vision-mcp-server.md) `image_analysis`、[联网搜索](https://docs.bigmodel.cn/cn/coding-plan/mcp/search-mcp-server.md) | 官方内置说明限定 Claude Code 场景。核实 GraphAgent 的接入点、客户端条件、协议和公开名后再开放对应预置，单独安装的 MCP 工具另计 |
| Codex、Grok Build | [Codex 网页搜索](https://developers.openai.com/codex/config-basic/)、[Grok Responses 搜索](https://docs.x.ai/developers/rest-api-reference/inference/responses) | 分别核实订阅接入点上的工具名、型号与触发方式。通用 API 或原厂客户端的支持情况只作候选依据 |

已知工具只允许在预置的协议范围内缩小选择。手填同名项也受相同限制。手填未收录的工具标为「手动」，由配置者确认该接入点在所选协议下已自动提供此工具。需显式声明的工具必须先适配。表单只接收名称、可选标准名和协议，不接受请求片段、地址或凭据。

保存时由宿主按接入点和工具名判定来源，在存储行附记 `source: "preset" | "manual"`。原预置下架时保留原行并标为待核实，避免将其误判为手动确认的自动工具。协议停用、型号不匹配或接入条件待核实时，同样保留原行并显示排除原因。

#### 请求组装与同名优先级

模型配置页预览只展示候选与排除原因，不向草稿样例增加原生工具声明。[单轮 Chat](../../../projects/server-tool-calling/implementation-plan.md#tools-4)按实际账号、接入点、型号、地域与明细协议解析已保存配置。

模式工具集只约束本地工具。服务端模型提示词可能提供额外能力，已知清单用于声明、预览与同名过滤，无法完整枚举或禁用上游工具。

1. 用当次绑定重新筛选配置。开关开启、协议命中且上游条件满足的服务端工具进入候选。单独按模式和授权筛选本地工具。换账号、换模型或切换协议时重新计算。
2. 自动提供的工具只登记名称。需原生声明的工具由适配器成功生成声明后登记，未适配或条件未满足时提示原因。上游另行提供工具不影响绑定可用性。
3. **服务端优先。** 对每个已生效的服务端工具，收集原名和可选标准名。若本地工具的模型可见名称与服务端原名相同，或本地标准名命中该集合，则从本轮本地清单移除，并记录冲突来源。多项工具映射到同一标准名时只过滤一次，保留各自的服务端原名。
4. 用过滤后的清单生成声明、工具选择约束与本地派发表。自动提供的工具无需重复发送。保留本地注册和原有次序。服务端结果不触发本地执行，服务端失败也不自动改派同名本地工具。

例如本地提供 `web_search`、`web_extract` 和 `web_crawl`。上例通过 Responses 调用且两项服务端工具可用时，第一项按原名、第二项按映射排除，本地只提供 `web_crawl`。清空映射后恢复 `web_extract`。改用 Messages、关闭开关或清空列表后，三项本地工具都可按原权限进入清单。

### 思考参数与可见输出

模型的 `reasoningMode`、`effortLevels`、`defaultEffort` 与 `reasoningOutputMode` 都是能力事实。`reasoningOutputMode` 是型号在此绑定上的 CoT 输出类型，取 `full`、`summary`、`activity-only`、`none` 或 `unknown`，由型号与协议端点决定：请求无法把只公开摘要的型号改成全文，也无法让不公开思考内容的型号公开。它只能作为事实更正并保留来源，没有对应的调用参数。有全文的绑定若也报告摘要，按原生字段分别识别。`ModelParameters` 的思考配置只有 `thinkingEnabled` 与 `effort`，按同一部署与操作保存，账号覆盖继续优先于继承值。[当前模型 DTO](../../../../packages/contract/src/common/dto/model.ts)

| 模型参数 | 默认值 | 生效规则 |
| --- | --- | --- |
| `thinkingEnabled`（启用思考） | `true` | 控制本模型配置是否启用思考相关参数。开启后按已核实的能力提供子项。模型明确不支持时有效值为关闭；能力未知时允许沿用协议默认，保留「待核实」标记。 |
| `effort`（思考强度） | `null`，协议默认 | 仅在前置开关开启、绑定允许该强度时生效。关闭前置开关后有效值为 `null`，包括供应商的强度默认注入及映射规则均须跳过。 |

`ModelParameters` 不含 `returnFullReasoning`。读取旧配置时忽略该键，已有行无需改写。试聊在启用思考且 `reasoningOutputMode` 为 `full` 或 `unknown` 时展示思考全文；为 `summary` 时只展示标为摘要的内容。

旧记录缺少 `thinkingEnabled` 时，先按原作用域解析本层及继承配置，再使用默认值，保留已保存的合法强度。关闭前置开关时，保存结果归一为 `effort: null`；只修改本作用域，保留上层模型默认。预览与执行共用该归一规则。对于提供原生禁用设置的型号，适配器按该型号约定发出禁用值；强制推理或无法控制内部推理的型号只关闭本地参数与思考展示，预览说明其上游行为。

| `reasoningOutputMode` | 请求与可见结果 |
| --- | --- |
| `full` | 接口公开全部思考文本。启用思考时界面按到达顺序展示全文 |
| `summary` | 适配器按型号的原生字段请求公开摘要，界面把摘要明确标为摘要；预览与保存指出该绑定不提供全文 |
| `activity-only` | 只显示原生阶段，不展示思考文本 |
| `none` | 不展示思考内容 |
| `unknown` | 标为「待核实」，试聊按原生响应识别实际公开的等级 |

| 实际绑定 | 请求与可见结果 |
| --- | --- |
| DeepSeek 等公开全文的 OpenAI 兼容 Chat 端点 | 适配器按型号组装原生思考模式及强度。DeepSeek 的 `reasoning_content` 是响应字段，不需要作为请求开关发送：JSON 取 `choices[0].message.reasoning_content`，流式按到达顺序拼接 `choices[0].delta.reasoning_content`。[DeepSeek 思考模式](https://api-docs.deepseek.com/guides/thinking_mode/) |
| DeepSeek 的 Responses 端点 | 此供应商的 Responses 方言以 `response.reasoning_text.delta` 和 `response.reasoning_text.done` 公开思考文本，按原生输出项累积增量，done 携带的全文只补齐尚未展示的后缀。其 `reasoning.summary` 参数虽能被接收，当前接口不会为此生成摘要。[DeepSeek Responses 兼容说明](https://api-docs.deepseek.com/guides/responses_api/) |
| Anthropic Messages | JSON 取公开的 `thinking` 块，流式按 block index 收集 `thinking_delta.thinking`。返回内容的语义取决于供应商与型号：明确公开全文的兼容绑定按全文读取；只提供摘要的型号按其模式请求 `thinking.display: "summarized"`，在界面标为摘要。`signature` 与 `redacted_thinking` 留作原生续写状态。[Claude 思考输出](https://platform.claude.com/docs/en/build-with-claude/thinking) |
| OpenAI 官方 Responses | 支持摘要的型号通过 `reasoning.summary` 请求公开摘要。绑定标记为仅摘要时不提供全文；`reasoning.encrypted_content` 和推理 token 计数不进入可见文本。[OpenAI Reasoning summaries](https://developers.openai.com/api/docs/guides/reasoning#reasoning-summaries) |

出站请求不提供 CoT 输出类型的选择。准备请求只按 `reasoningOutputMode` 为该型号准备它公开内容所需的原生字段，取值以该型号支持的模式为准。启用思考时，页面展示该型号公开的内容：全文、明确标识的摘要或原生阶段。模型代理照原协议透传响应，UI 按该次调用固定的 `thinkingEnabled` 与绑定的 `reasoningOutputMode` 选择展示内容。上游实际公开的等级与事实不符时，试聊结束后提示更正该事实，不在请求或读取阶段截断内容。

### 上下文压缩触发阈值

**目标设计（随上下文压缩机制一并接入，当前模型配置暂未开放编辑）。** 文本生成模型的 `chat` 操作在模型配置中支持配置「上下文压缩触发阈值（百分比）」，决定会话上下文占用达到生效窗口上限的何种比例时触发自动上下文压缩。

- **四级配置与生效优先级（由低到高）**：
  1. **全局（Global）**：全产品默认基线，**默认值为 `80%`**，用户可在全局模型配置修改。
  2. **供应商（Provider / Offering）**：覆盖该供应商或接入点下所有模型的触发阈值。
  3. **模型家族（Model Family）**：覆盖指定 `family`（如 Claude / GPT / Gemini / DeepSeek）的触发阈值。
  4. **特定模型（Specific Model）**：覆盖具体型号（含账号级覆盖）的触发阈值，优先级最高。
- **继承与重置**：按「特定模型 → 模型家族 → 供应商 → 全局」自高向低取首个明确设置的百分比；清除任一层覆盖后自动回退到下一级取值，全部未覆写时回落至全局默认 `80%`。
- **与异常上下文上限校正配合**：计算实际触发 Token 阈值时，以经通用上下文上限校正工具判定的后端生效上限（正常配置取模型 `contextWindow`，明显错配如漏 0 填成 `100,000` 时按 `1,000,000` 硬兜底）乘以生效百分比，避免模型窗口误配导致过早误压缩或超窗失败。
- 对于支持服务端上下文压缩的模型，配置为 `100%` 防止本地触发。

## 一个预置的完整路径

以下为虚构的音乐生成预置和已经发现的部署投影，用来说明文件间的引用、模板与实际调用的区别。示例的 `schemaVersion: 2` 是当前数据版本；`maxOutputDurationSeconds` 是[待补充的常见配置](../../../projects/model-type-governance/design.md#待补充的常见配置)中的事实键。可下载的数据包包含公共预置、参数模板及有来源的价目表，产品存储持有账号专属观测、覆盖与绑定。账号绑定留在产品存储，工具与报价的完整样例分别见各自专题。

```json
{
  "schemaVersion": 2,
  "revision": "example-2026-11-15",
  "manifest": [{"path": "families/example.json", "sha256": "…"}],
  "files": [
    {
      "path": "families/example.json",
      "sha256": "…",
      "presets": [
        {
          "key": "example/studio-music-small",
          "vendor": "example",
          "family": "Studio Music",
          "series": "studio-music",
          "modelId": "studio-music-small",
          "displayName": "Studio Music Small",
          "checkedAt": "2026-11-15",
          "referenceUrl": "https://example.com/docs/studio-music",
          "sourceRef": "fixture-spec",
          "capabilities": [
            {
              "operation": "music-generation",
              "ioProfiles": [
                {"kind": "compose", "requiredInputs": ["text"], "optionalInputs": [], "outputs": ["audio"]},
                {"kind": "remix", "requiredInputs": ["text", "audio"], "optionalInputs": [], "outputs": ["audio"]}
              ],
              "facts": {"operations": ["music-generation"], "maxOutputDurationSeconds": 30},
              "parameters": {"durationSeconds": 8, "format": "wav"},
              "parameterTemplateRef": "music-generation",
              "rateCardRefs": [{"rateCardId": "example-relay/media-api/music-standard", "revision": "example-r1", "planKey": "default"}]
            }
          ]
        }
      ],
      "templates": [
        {
          "id": "music-generation",
          "operationId": "music-generation",
          "fields": {
            "durationSeconds": {"type": "integer", "minimum": 1, "maximum": 30, "unit": "seconds"},
            "format": {"type": "string", "choices": ["wav", "mp3"]}
          }
        }
      ]
    }
  ]
}
```

此例若绑定到已登记单一音乐生成端点的专用族，选择可携带供应商、账号、`protocolFamilyId` 和上游 ID `music-prod`；`protocolRouteId` 可省略或填写已登记端点。宿主解析出唯一端点后，模型页按所选操作开放 `compose` profile、生成参数表单并挂接价卡。账号覆盖与测试选择保存在 profile 业务库的模型配置表中，请求始终携带部署的原始上游 ID。

这个部署引用的示例价卡如下。每生成 1 秒收取 0.06 USD，按本路由默认值提交 5 秒，预估为 0.30 USD。结算采用回执中的实际生成秒数。

```json
{
  "rateCardId": "example-relay/media-api/music-standard",
  "revision": "example-r1",
  "scope": {"providerId": "example-relay", "offeringId": "media-api", "upstreamModelId": "music-prod", "operationId": "music-generation", "access": "api"},
  "currency": "USD",
  "effectiveFrom": "2026-11-01T00:00:00Z",
  "effectiveUntil": null,
  "source": {"kind": "example", "checkedAt": "2026-11-15"},
  "chargeLines": [
    {"lineId": "generated-audio", "meter": "outputAudioSeconds", "per": {"quantity": 1, "unit": "second"}, "amount": "0.06", "rounding": {"mode": "exact"}}
  ],
  "overrides": [],
  "entitlements": []
}
```

筛选「音乐生成 · 文本 → 音频」时示例部署命中。「必须接受参考音频」只命中预置的 `remix`；当前部署仅开放 `compose`，因此可用目录中没有这个结果。异步任务的轮询方式属于适配器，按此卡只有实际生成音频产生费用。

<a id="目录发现与旧数据迁移"></a>

## 目录发现与模型初始化

1. **四种目录发现模式。** OpenRouter 使用 `vendor-full` 模式，仅匿名拉取 `https://openrouter.ai/api/v1/models?output_modalities=all`，不调用 OpenAI `/models`，不伪造 `openai` 来源，条件价卡使用稳定的 `openrouter/<modelId>` 标识。New API 使用 `vendor-filtered` 模式，先通过已配置协议族的 Key 列表接口确定当前 Key 可见范围，再以站点 `/api/pricing` 完整目录过滤补齐能力、端点声明与分组报价。内置供应商与通用兼容连接使用 `protocol-native` 模式并发拉取支持列表的协议族目录；仅配置无目录接口协议族时走 `manual-only` 模式，仅通过手工登记维护模型。[模型目录适配设计](../../../projects/model-catalog-adaptation/design.md)
2. **型号的类型按证据判定。** 用户确认、远端目录声明与参考型号共同决定型号的类型，没有证据的型号保持「待核实」。聊天协议下重新发现或手工登记的部署不再默认写入文本生成模型；输入模态、工具调用与推理能力各自以预置、远端或用户登记的值为准。见[型号的类型如何确定](../../../projects/model-type-governance/design.md#型号的类型如何确定)。

   2B 从 profile 业务库读取目录、覆盖和测试选择。空库使用随包预置，已建库沿用保存的配置；凭据切换时重新核实账号身份。[业务库启动与验收](../../../graph-agent/design/business-database.md#业务库启动与验收)

3. **新库内的基础报价按明确单位升级。** 例如 USD／百万 tokens 的输入价可成为输入 token 计费行。旧 `tier` 只有“长上下文”一段文字时，保留说明并标「缺少阈值」，等待补齐计算条件。无法确定单位的金额继续可见，试算返回未知。[费率迁移与冲突](./model-pricing.md)
4. **前端按能力投影。** 模型详情在同一个型号下允许切换操作；每个操作渲染自己的参数、工具关系、价格和测试入口。聊天测试继续使用已支持的聊天绑定。媒体与决策可先管理资料；只有相应执行器与结果控件就绪才开放试调用。筛选结果不能提升授权、注册适配器或切换计费套餐。

## 首批家族证据

下表是 2026-11-15 核查的七组原厂家族样本，用于验证身份、来源及字段继承。另按聊天、生图、视频、音乐、向量、重排、TTS、ASR、决策九项操作建立能力覆盖矩阵，图像识别操作随类型新增后一并纳入。同一家族可以跨多项操作，新增决策或生成媒体的型号也能独立归档。一个数据包可以并列多个代际、尺寸及快照，并为历史型号保留修订和退役状态。目录发现仍决定当前账号可见的上游 ID。

| 家族 · 作者 | 首批可核对的型号/变种 | 容量、模态与能力样本 | 首方依据 |
| --- | --- | --- | --- |
| GPT · OpenAI | `gpt-5.4-mini`，另保留 4.1 系列 standard、mini、nano 的精确项供兼容 | 5.4 mini 上下文 400,000、最大输出 128,000，支持图文输入。4.1 standard 和 nano 均为上下文 1,047,576、最大输出 32,768。各尺寸的报价独立。 | [5.4 mini](https://developers.openai.com/api/docs/models/gpt-5.4-mini) · [4.1](https://developers.openai.com/api/docs/models/gpt-4.1) · [4.1 mini](https://developers.openai.com/api/docs/models/gpt-4.1-mini) · [4.1 nano](https://developers.openai.com/api/docs/models/gpt-4.1-nano) |
| Claude · Anthropic | `claude-sonnet-5-5`、`claude-haiku-5-5` | 标准 API 均列 1M 上下文、128K 最大输出，图文输入、文本输出。默认思考强度分别为 `high` 和 `medium`。 | [型号总表](https://platform.claude.com/docs/en/models/overview) · [Sonnet 规格](https://platform.claude.com/docs/en/models/sonnet-5-5/overview) |
| Gemini · Google | `gemini-3.8-flash` | 输入上限 1,048,576，输出上限 65,536，输入含文字、图片、视频、音频与 PDF，输出文本。将输入上限写入 `maxInputTokens`，总窗口另寻明确依据。 | [Gemini Flash 型号页](https://ai.google.dev/gemini-api/docs/models/gemini-3.8-flash) |
| Grok · xAI | `grok-4.3` | 上下文 1,000,000，图文输入、文本输出。推理强度有 `none/low/medium/high`。输出上限缺少明确数值时留空。Grok Build 另建系列。 | [4.3 型号页](https://docs.x.ai/developers/models/grok-4.3) · [版本迁移与强度](https://docs.x.ai/developers/migration/may-15-retirement) |
| DeepSeek · DeepSeek | `deepseek-flash`、`deepseek-v4-pro` | 表中上下文 1M、最大输出 384K，支持工具调用。Flash 滚动 ID 对应的服务版本要单独记录，只有当前版本文档明确的视觉等能力进入该变种。 | [官方规格及版本说明](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/) |
| GLM · 智谱 | `glm-4.7`、`glm-4.7-flash` | 官方系列页列出 200K 上下文、128K 最大输出。文本输入、文本输出，支持工具调用。国内与国际接入点的订阅目录、访问限制及报价分别记录。 | [智谱国内文档](https://docs.bigmodel.cn/cn/guide/models/text/glm-4.7) · [Z.AI 系列与变种](https://docs.z.ai/guides/llm/glm-4.7) |
| Qwen · 阿里千问 | `qwen3.7-max`、`qwen3.7-max-2026-05-20` | 百炼服务列出上下文 1,000,000、最大输出 131,072，文本输入、文本输出。思考模式下最大输入 983,616，普通模式 991,808，按模式保存。 | [百炼官方型号与快照](https://help.aliyun.com/zh/model-studio/qwen3-7-max) |

录入时保留文档中的数量、单位与适用条件。官方仅写 1M/128K 时保留原文，取得该厂商对单位的定义或 Models API 整数后再用于硬校验。推理模式、区域、渠道、缓存时长和长上下文计价条件都可能改变数值。公开权重的本地服务也需要单独的部署条件，例如 Qwen3-32B 的原生上下文是 32,768，131,072 依赖部署启用 YaRN。[Qwen 官方模型卡](https://huggingface.co/Qwen/Qwen3-32B)

## 数据文件与更新

GraphAgent 的随包模型预置目录为 `apps/graph-agent/resources/presets/model/`，默认经 `model_state.active_pack = "$bundled"` 直接从打包资源读取并做进程内缓存，不再复制写入 SQLite `model_packs`；本地导入和在线更新使用相同的 UTF-8 JSON 包并存入 `model_packs`（支持回滚至 `$bundled`）。目录内数据与校验信息分离：

- `manifest.json` 单独承载 `schemaVersion`、`revision`（内容版本）与 `files`（每个分片的相对路径和 SHA-256），不含任何模型数据。
- `parameters/operations.json` 存放模型类型限定的参数模板：每种模型类型一份默认模板（`id` 等于该类型的操作名），只包含该类型适用的参数键及取值范围——例如聊天模板不提供图像尺寸字段。
- `parameters/families.json` 存放厂商/家族限定的参数模板变体（如 `image.gpt-image-1` 的尺寸与画质枚举）。预置能力通过 `parameterTemplateRef` 引用变体时使用变体，其余型号使用该类型的默认模板。
- `families/<vendor>.json` 按模型家族陈列模型数据：`presets`（含 `operation`、`ioProfiles`、`facts`、`parameters`、`parameterTemplateRef`、`rateCardRefs`）、`sources`（`sourceRef` 指向的资料）与该家族的价卡。

装配与校验：装载时按清单逐片读取，分片物理文件只含 `{presets?, families?, templates?, sources?, rateCards?}`（模板分片物理上无 `presets` 键，装配补空槽），对 `{presets, families?, templates?, sources?, rateCards?}` 的紧凑 `JSON.stringify` UTF-8 字节计算摘要并与清单比对，再走与导入包相同的 `validateModelPack`。清单与实际分片一一对应。每个操作用 `parameterTemplateRef` 引用包内模板，型号用 `sourceRef` 引用资料。限于具体渠道的价卡用 ID、修订和套餐键绑定，保存与试算时校验供应商及 offering。宿主从 `GRAPH_AGENT_MODEL_PACK_URL` 读取管理员指定的更新地址（单文件 JSON 包，导入/更新通道格式不变），完整校验后在 SQLite 中切换活动版本。[随包预置目录](../../../../apps/graph-agent/resources/presets/model/README.md#清单与摘要) · [模型配置表](../../../graph-agent/design/business-database.md#模型配置表)

已交付的数据包结构以上文为准：型号标识使用 `key / vendor / family / series / modelId`，能力内联 `operation`、`ioProfiles`（`kind / requiredInputs / optionalInputs / outputs`）、`facts`、`parameters`、`parameterTemplateRef` 与 `rateCardRefs`（`rateCardId + revision + planKey`），系列继承用预置上的 `inherit`（`presetKey + fields + referenceUrl`）表达。变体细分（`variantId / exactIds`）、按 profile 的参数 schema 引用（`parameterSchemaRef`）与决策输出契约（`decisionContractRef`）仍属后续设计，随后续数据包批次落地。

- **清单**登记 `schemaVersion`、发布修订、发布时间、各数据文件相对路径与摘要。独立更新整套数据时共用一个发布修订。同一型号各项证据保留各自的核查日期。发布时检查型号、操作、参数模板、决策契约和价目表引用能否在同一修订内解析；本地账号绑定保存在数据包之外。
- **分类**显式记录 `vendor / family / series / modelId`。精确项另存上游可识别 ID、快照、模态与生命周期。模型原厂、接入供应商、账号和协议路由各自有独立标识，例如可在百炼访问第三方模型。分类字段使用稳定键，名称支持本地化。
- **字段**分开表示「值」「计量维度」「适用范围」与「依据」。每个字段或同源字段组引用 `sourceId`，来源包括官方文档或型号 API、检查日期与证据范围。一个型号可以有多项能力，各自保存输入输出组合、硬上限和可调项。报价按适用渠道和操作建卡，支持多收费行、用量单位、时间及用量条件。用户设置的本地估价保留用户来源。
- **更新入口**在模型配置页显示数据版本，提供「更新预置清单」及导入本地目录文件。请求发给宿主，按管理员配置的数据源拉取版本索引，以发布修订及内容摘要判断更新。手动导入与在线更新共用校验。校验路径边界、版本兼容性、字段类型、引用、匹配歧义及各文件摘要，完整通过后原子切换生效版本并通知视图刷新。保留上一个版本用于回滚，离线、部分下载或格式错误时继续使用最后可用版本。
- **可用的种子数据。** Cline 将 models.dev 的大部分内置目录生成 SDK 快照，并在导入边界处理协议及方向性模态；Zoo 的内置型号表也可核对缓存读写费、分档与模型上限。GraphAgent 可从此类目录引入候选，同时保存来源修订、转换单位、渠道与核查日期。模型作者的规格和具体渠道的现行价格分别核实；生成物或客户端静态常量只作对应版本的证据。[客户端实现对照](../../../projects/model-configuration/implementation-references.md)
- **维护流程**从官方面向开发者的型号页、规格页和计费页核对变更，发布前展示字段差异及受影响变种。供应商删除条目时标记停用或退役，保留已有用户关联。更新数据包无需重新构建产品，用户覆盖、凭据、请求目标、已保存选择和进行中的调用各自保持原有修订语义。

下例是 v2 数据包中的 GPT‑4.1 系列分片。`key` 的原厂前缀与 `family / series` 由解析器补到各预置的展示信息；系列继承经预置上的 `inherit` 字段表达，`fields` 即该系列允许继承的字段白名单。字段引用落在指定操作、指定 profile 内。跨操作的例子见[音乐生成预置与路由实例](#一个预置的完整路径)。

```json
{
  "schemaVersion": 2,
  "revision": "example-2026-11-15",
  "files": [
    {
      "path": "families/openai-gpt-4.1.json",
      "sha256": "…",
      "presets": [
        {
          "key": "openai/gpt-4.1-mini",
          "vendor": "openai",
          "family": "GPT",
          "series": "gpt-4.1",
          "modelId": "gpt-4.1-mini",
          "referenceUrl": "https://developers.openai.com/api/docs/models/gpt-4.1-mini",
          "checkedAt": "2026-11-15",
          "capabilities": [{
            "operation": "chat",
            "ioProfiles": [{"kind": "text", "requiredInputs": ["text"], "optionalInputs": ["image"], "outputs": ["text"]}],
            "facts": {"reasoningMode": "none", "contextWindow": 1047576, "maxOutputTokens": 32768},
            "parameters": {},
            "parameterTemplateRef": "chat"
          }]
        },
        {
          "key": "openai/gpt-4.1",
          "vendor": "openai",
          "family": "GPT",
          "series": "gpt-4.1",
          "modelId": "gpt-4.1",
          "referenceUrl": "https://developers.openai.com/api/docs/models/gpt-4.1",
          "checkedAt": "2026-11-15",
          "inherit": {
            "presetKey": "openai/gpt-4.1-mini",
            "fields": ["toolCalling", "reasoningMode", "structuredOutput"],
            "referenceUrl": "https://developers.openai.com/api/docs/models/gpt-4.1-mini"
          },
          "capabilities": [{
            "operation": "chat",
            "ioProfiles": [{"kind": "message", "requiredInputs": ["text"], "optionalInputs": ["image"], "outputs": ["text"]}],
            "facts": {"contextWindow": 1047576, "maxOutputTokens": 32768},
            "parameters": {},
            "parameterTemplateRef": "chat"
          }]
        }
      ]
    }
  ]
}
```

## 同代变种如何套用参数

1. **识别模型身份。** 优先读取已保存的参考型号快照。没有保存 ID 时先全字匹配，再查找不截断版本号的最长前缀。非全字命中需要用户确认保存。请求保留原路由与完整上游 ID。见[参考型号匹配与保存](../../../projects/model-type-governance/design.md#参考型号匹配与保存)。
2. **逐字段选值。** 从高到低依次查账号显式覆盖 → 内置供应商同一接入点和协议的显式公共覆盖 → 当前账号路由的明确事实 → 参考型号预置 → 供应商策略按接入点给出的默认值 → 同厂商、同代、同模态系列允许继承的主型号字段 → 未知。自定义供应商省略公共覆盖层。字段经[覆盖远端目录](../../../projects/model-type-governance/design.md#覆盖远端目录)改取预置值时（`operations` 除外），参考型号预置排到当前账号路由的明确事实之前。只有明确保存到公共作用域的值跨账号生效。某个账号返回的价格、模型可见性与远端事实继续标明观察账号。已保存的配置使用保存时的预置修订。
3. **限定可继承字段。** 各系列用字段白名单表达共同能力，经核实的共同文本输出、推理模式、工具支持或容量等可进入系列基线。默认不从邻近型号推算价格、数值上限、推理强度列表、默认预算、视觉/音频能力、部署特性或长上下文权限。输入/输出/缓存单价保留完整计价条件。字段缺失、明确不支持、未知价格与已知零价各自保留独立表示。硬上限和可调用性由当前路由、凭据授权、协议实现及供应商约束再次校验。
4. **就地调整。** 一个尚无精确预置的第三方部署经管理员确认属于 GPT‑4.1 mini 文本系列后，当该 profile 的系列规则允许继承推理模式时，表单在「推理模式」显示「无 · 继承自 GPT‑4.1」。网关给出的输出上限 8,192 显示为该路由事实。用户把已有配置的输出预算调为 4,096，另一个账号仍可有自己的限额。清除覆盖恢复当前下层值。新数据包增加该变种时，已保存的参考快照保持不变。用户可继续沿用手工关联或改为自动匹配。

**批量以主型号为起点。** 用户明确知道某部署接近某个主型号时，可选「从此型号填入」并勾选需要复制的字段。确认前并列展示当前值、参考值和受影响的账号范围；有独立远端限制的字段标出差异。复制结果是所选作用域的用户覆盖，可以继续微调或清除。未保存参考型号的自动系列继承随数据版本更新；手工复制的值保持用户确认时的数值和参考修订。

## 数据包验收

| 场景 | 可观察结果 |
| --- | --- |
| 首次离线启动。随后导入有效的新版本 | 七个家族可按厂商、代际、变种浏览。导入后两个宿主使用相同解析规则，版本刷新可见，无需改代码或升级安装包。 |
| 两个网关使用同名部署。其中一个没有原厂证据 | 精确或系列命中依据可展开。无依据的条目保持未知或等待手工关联。请求 URL 和上游模型 ID 在关联前后相同。 |
| 未登记的同系列变种、某账号的远端值及两层用户覆盖同时存在 | 表单显示每项当前生效的值及来源，依次清除账号覆盖、公共覆盖会恢复对应的远端或预置值。换账号只显示该账号可见目录和授权。 |
| 信息缺失、零价、不同计价档位或新变种独有的音频能力 | 未知数值保留空值，零价可见。同代缺少价格或音频证据时保持待核实。一个报价覆盖只影响同一计价键。 |
| 目录包缺文件、引用失效、匹配冲突或部分请求失败 | 更新失败指明具体文件和字段。上次有效版本和已保存覆盖仍可使用。回滚后可以重现旧修订的参数来源。 |
| OpenAI API 目录含预置只声明图像生成的型号（`gpt-image-2.5-sunburst`）与未收录的型号 | 图像型号显示为「图像生成模型」，出现在该族的图像生成与图像编辑端点上，参数可编辑，试聊停用。Chat 与 Responses 的条目中没有该型号，能力页不显示工具调用「支持」。未收录的型号显示「待核实」，选择类型后才能调用 |
| Gemini 族目录中只声明 `generateContent` 的语音型号 | 条目类型为语音合成模型，主输出为音频且不可更改，能力页没有工具调用、结构化输出、推理与缓存选项 |
| 给待核实型号选择类型，或更改已有型号的类型 | 端点候选随类型变化；原类型分组下已保存的覆盖不再生效；向不适用的字段提交修改时返回字段级错误，草稿保留 |
| 打开存有 `text-llm` 行与聊天分组覆盖的旧业务库 | 型号显示「文本生成模型」，原有覆盖、价卡引用与测试选择保持有效 |
| 图像生成、语音合成或视频生成型号带可选输入（图生图、音色克隆、参考视频），或同时返回图像与文本 | 模态图标组显示对应的可选输入与可选输出，类型保持不变；保存只影响该型号 |
| 不接受文本输入的图生图型号 | 取消文本主输入并勾选图像后，输入图标组只显示图像，且为主输入；主输出仍为图像，不可更改 |
| 目录中有返回任务标识的图像或视频型号，与同一端点下同步返回的型号并存 | 两者的 `asyncMode` 分别显示为进度查询与同步，异步型号的试调用显示进度；`asyncMode` 不出现在调用参数与请求预览中 |
| 型号登记了并发上限、RPM 或 TPM | 派发按绑定读取限额并排队超出部分；请求预览中没有这些参数 |
| 型号的 `batchSupported` 为「支持」 | 能力页显示「支持」并带来源，调用参数与请求预览中没有该项。操作匹配时，调用端点包含该协议族已登记的隐藏批处理端点；OpenAI 聊天型号包含 `openai-batch` |
| 只做识别的型号 | 显示为「图像识别模型」，主输入为图像，主输出为文本且不可更改；该型号不出现在聊天等通用协议的端点下 |
| 旧配置里保存过 `returnFullReasoning` 的模型 | 仍能读取与保存，调用参数与请求预览中没有该项；`reasoningOutputMode` 为 `full` 且启用思考时试聊展示全文，为 `summary` 时只展示标为摘要的内容 |
| 输入模态只含文本与视频的型号，以及输入模态未知的型号 | 前者的 `vision` 显示「支持」，后者显示「未知」 |
| 同一页签内有账号覆盖、型号预置与远端目录三种来源的字段 | 三者的边框与来源标签依次为橙色、主色与默认色；点击标签弹出「设为未知」「重置」，没有本层覆盖的字段「重置」置灰 |
| 供应商默认改过某个字段，分别在「全部账号」范围与指定账号下查看 | 前者该字段为橙色，标签为「用户覆盖」；后者为默认边框，标签为「供应商默认」 |
| 自动匹配到预置的型号，以及手动指定参考型号的型号 | 两者来自预置的字段都是主色；精确命中的标为「型号预置」，经系列继承得到的标为「系列参考」 |
| 对有本层覆盖的字段选择「重置」 | 字段当场显示下层取值、来源和对应颜色，字段名后出现主色圆点。保存后圆点消失，本层覆盖清除 |
| 依次查看由类型固定、未保存、两种范围的覆盖、预置、远端目录、供应商策略与未知的字段 | 颜色与标签和判定表逐行一致；切换编辑范围后，供应商默认的字段在「全部账号」范围为橙色，在指定账号下为默认边框 |
| 主输出、取预置值的「支持的操作」，以及推理模式为「无」时的 CoT 输出类型 | 三者都是禁用的输入框，边框为偏灰后的来源颜色：主输出为默认边框，标签「类型固定」；「支持的操作」为偏灰后的主色，标签「型号预置」；CoT 输出类型按判定表着色。来源标签保持原色，点击后「设为未知」置灰，没有本层覆盖时「重置」置灰 |
| 旧版本在「支持的操作」上保存过覆盖的型号 | 存续期间型号的类型以该覆盖为准，「支持的操作」为橙色，「重置」可用；重置并保存后覆盖消失，型号按证据重新判定，「支持的操作」按新的来历着色与标注 |
| 中转站目录把某型号的上下文登记为 128K，预置为 1M。点击「覆盖远端目录」并确认 | 点击后先弹出确认，列出将改用的字段与前后取值。确认后上下文显示 1M，标签为「型号预置」；只有远端目录提供的字段仍标「远端目录」；报价不变，型号类型不变 |
| 对取预置值的字段选择「重置」；对远端目录没有提供取值的预置字段选择「重置」 | 前者保存后改回远端目录的取值并标「远端目录」，其余字段不变；后者「重置」置灰，取值不变 |
| 对已退回的字段再次「重置」，然后再点一次「覆盖远端目录」并确认 | 再次「重置」没有任何变化；按钮把该字段与其余已退回的字段一并重新改为取预置值，确认框列出这些字段 |
| 覆盖若干字段并把其中一字段重置后，把参考型号换成别的再换回来，每次都保存 | 换回后这些字段回到初始状态：按默认顺序取值，远端目录有取值的字段标「远端目录」，之前的覆盖与逐字段重置都不保留 |
| 在「全部账号」范围更换参考型号 | 自选了参考型号的账号保留各自的覆盖状态；没有自选的账号随「全部账号」一并回到初始状态 |
| 没有预置、远端或用户取值的型号 | 由供应商策略补出的字段标为「供应商策略」，使用默认边框 |
