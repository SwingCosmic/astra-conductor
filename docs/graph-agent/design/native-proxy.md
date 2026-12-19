# GraphAgent 原生协议透明代理设计

状态：现行基础能力（OpenAI Chat、OpenAI Responses、Anthropic Messages、Gemini GenerateContent 四个原生聊天端点与三族目录 GET 已落地，统一通过按请求初始化的上下文头关联[正式 Chat 模式升级与输入区选型](../test-chat-selection/design.md)的 Chat 上下文）。

本文承接原 `test-chat-streaming.md` 中的服务端代理、目录透传与转发安全边界职责。现阶段各协议继续走各自的**原生透明代理**，不设统一抽象中间层，也不做跨协议翻译；本轮不在代理层做响应 usage 解析、Token 统计或费用结算，保持请求响应链路简洁。

## 1. 原生聊天代理入口与上下文状态 ID

产品按所选端点的 `protocolFamily` 选择 API 根，再按协议明细命中固定 POST 路径：

| 协议端点 | 本地 POST 路径（省略 `/api/v1/graph-agent`） | 原生请求体要点（含 Chat 模式系统提示词槽位） |
| --- | --- | --- |
| OpenAI Chat Completions (`openai-chat`) | `/proxy/openai/v1/chat/completions` | `{"model":"<upstreamModelId>","messages":[{"role":"system","content":"..."},{"role":"user","content":"..."}],"stream":true}` |
| OpenAI Responses (`openai-responses`) | `/proxy/openai/v1/responses` | `{"model":"<upstreamModelId>","instructions":"...","input":[{"role":"user","content":[{"type":"input_text","text":"..."}]}],"store":false,"stream":true}` |
| Anthropic Messages (`anthropic-messages`) | `/proxy/anthropic/v1/messages` | `{"model":"<upstreamModelId>","system":"...","messages":[{"role":"user","content":"..."}],"max_tokens":<输出上限>,"stream":true}` |
| Gemini GenerateContent (`gemini-generate-content`) | `/proxy/gemini/v1beta/models/<model>:generateContent`（流式为 `/proxy/gemini/v1beta/models/<model>:streamGenerateContent?alt=sse`） | `{"systemInstruction":{"parts":[{"text":"..."}]},"contents":[{"role":"user","parts":[{"text":"..."}]}]}`（模型名在路径中，请求体不含 `model` 与 `stream`） |

Anthropic Messages 必填的 `max_tokens` 依次取模型「调用参数」中的请求输出预算、模型最大输出事实，两者都缺省时为 65536；其余协议未设置输出预算时不发送该字段。

Gemini 的路径段固定为 `{model}:generateContent` 或 `{model}:streamGenerateContent`。`{model}` 可以是本地模型 ID 或解析后的上游模型 ID，代理按准备上下文核对后，用 `RequestPlan.upstreamModelId` 重建上游地址。流式动作必须且只能携带 `alt=sse` 查询参数，非流式动作不接受查询参数；代理为流式请求补上 `alt=sse` 并以 `text/event-stream` 作为 `Accept`，其余查询参数由协议族绑定决定，调用方不能追加。

端点路径决定请求方言，同名模型不触发跨路由回退。所有请求准备参数（`selection`、修订与临时思考覆写）均在 `POST /api/v1/graph-agent/chat/prepare` 完成校验并初始化为服务端上下文状态；原生聊天透明代理**仅通过单一本地头 `X-GraphAgent-Prepare-Id` 关联该上下文状态**（出站前剥离），不再传递任何 `Provider-Id`、`Account-Id`、`Model-Id`、`Revision` 或 `Effort` 等内部状态头。

其余所有字段（`model`、思考强度与开关、系统提示词、消息等）均走对应协议原生 JSON 格式。代理层依据 `prepareId` 对应的初始化上下文，完成实时授权/绑定复核，并对原生请求体中的 `model`、`effort` 等字段做轻量的目标值还原与 `validateNativeBody` 约束校验（全程保持该协议原生格式，不做跨协议翻译）。

```mermaid
sequenceDiagram
  participant P as 对话页与协议客户端
  participant PREP as GraphAgent Chat 准备入口
  participant G as GraphAgent 同协议 Hono 代理
  participant UP as 该账号绑定的上游

  P->>PREP: POST /chat/prepare（selection + 临时参数 + 修订）
  PREP-->>P: prepareId + 含 Chat 提示词与环境快照的原生请求体模板
  P->>G: 纯原生请求体 + 仅 X-GraphAgent-Prepare-Id
  G->>G: 按 prepareId 取出上下文，校验协议与实时绑定，轻量还原目标值并校验 validateNativeBody
  G->>UP: 剥离 X-GraphAgent-Prepare-Id，注入本次认证并转发原生请求
  UP-->>G: HTTP 状态、媒体类型与响应体
  alt 上游返回 SSE
    loop 每次上游送达数据
      G-->>P: 滑窗防回显后直接透传原字节
      break 用户停止 / 撤权 / 改绑
        P-->>G: 取消读取或宿主触发取消
        G-->>UP: 取消上游 fetch 并释放 reader
      end
    end
  else 上游返回 JSON
    G-->>P: 完整实体检查通过后返回原 JSON
  end
```

`IGraphAgentService` 通过共享 fetch 传输消费原生 `Response`，沿用同源基址、取消与生命周期约束。[架构决定](../../architecture.md#21-产品-service-与共享传输) · [4 步请求准备管道](../../common/core/provider/policy-refactor/design.md#3-固定-4-步请求准备与执行管道)

## 2. 协议族原生目录代理

账号绑定有效协议族后，可按族访问原生目录入口（无请求体，不依赖具体模型 ID 或配置修订）：

- `GET /api/v1/graph-agent/proxy/openai/v1/models`
- `GET /api/v1/graph-agent/proxy/anthropic/v1/models`
- `GET /api/v1/graph-agent/proxy/gemini/v1beta/models`

本地头携带 `X-GraphAgent-Instance-Id`、`X-GraphAgent-Context-Id`、`X-GraphAgent-Account-Id` 与 `X-GraphAgent-Family-Binding-Revision`。服务端核验账号、族绑定修订、目录能力与授权后，仅放行该族允许的分页查询参数（OpenAI：`after`、`limit`；Anthropic：`before_id`、`after_id`、`limit`；Gemini：`pageToken`、`pageSize`），禁止调用方覆盖供应商/族固定的租户或身份参数。

## 3. 转发边界、安全校验与错误处理

| 边界 | 行为 |
| --- | --- |
| 入站与出站 | 仅开放已登记的族、方法与原生路径。聊天 POST 入站 JSON 在 **4 MB** 限制内经 `JSON.parse` 与 `validateNativeBody` 校验模型 ID、必填/禁用字段与思考约束后转发；本地自定义供应商与内置路由在读取凭据前完成单次编译校验。出站按授权绑定构造地址与认证，禁止重定向；仅传递经校验的 `Content-Type`、`Accept` 与匹配绑定的 `anthropic-version`，在宿主边界终止客户端认证头、Cookie、Host、本地控制头和逐跳头。 |
| 成功响应 | 保留上游状态、实际 `Content-Type` 与原生 JSON/SSE 实体内容（含未知扩展、原生 ID 与结束标记）。按消费进度透传并保留背压；移除已解压响应的旧编码与长度头，过滤 Cookie 与敏感响应头。代理层不对成功响应执行旁路 usage 解析或费用结算。 |
| 错误与防回显 | 本地校验、Body 限额与异常处理按入口协议族生成安全错误壳（OpenAI 与 Gemini 族为 `error` 对象，Anthropic 族为 `type: "error"` 对象）；上游 HTTP 错误保留状态、受控白名单原协议错误类型与安全 `retry-after`，原始错误体留在宿主。成功响应及流中文本经过单通道前缀感知滑窗防回显检查（同时匹配明文与 JSON 转义密钥，仅暂扣尾部前缀重合字节），命中即阻断流。 |
| 取消与在途边界 | 本次调用的 `track`、凭据回调、变更门禁与绑定观察覆盖读流全程。停止、离页、超时、账号撤权/停用或该端点绑定失效时向上游传递取消，清理只执行一次；其他模型的配置修改或无关目录刷新不中断在途流。认证失败仅在上游明确拒绝且尚未接受调用时按原规则重试刷新凭据一次。 |

## 4. 后续预算与计量扩展边界

本轮原生透明代理保持纯转发语义，不解析响应中的 Token 用量，也不执行价卡估算或延迟费用回执轮询。后续在预算与账本阶段接入计量和费用归因时，再按独立账本设计扩展。
