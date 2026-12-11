# Kimi Code 与 Moonshot 开放平台接入

代码与自动化测试已完成，真实账号验收进行中（已完成项与剩余项见下方清单）。设计见 [Kimi Code 与 Moonshot 开放平台绑定设计](./design.md#kimi-绑定)，vendor 产物见[手工抽取基线 §3.9](../../omniroute-manual-extraction-baseline.md)。

- [x] 声明式授权选项：契约 `PublicAuthOptionDescriptor` / `StartAuthRequest.options`、目录校验与投影、协调器交叉校验、共享 `AuthDialog` 的通用渲染与绑定（前端不解释选项语义）。
- [x] vendor 扩入 9 个 Kimi 协议叶子（5 个整文件复制、4 个宿主解耦 / 传输注入 / 客户端身份可选），`.diff` 与基线文档同步。
- [x] `providers/moonshot/`（接入时为 `providers/kimi/`，供应商标识重构后目录随 `providerId` 更名）：`kimi-code-cn` / `kimi-code-global`（API Key + 设备码，账号与订阅用量）与 `kimi-api-key`（开放平台三协议可编辑路由）；默认真实客户端身份，CLI 指纹为显式兼容选项。
- [x] 模型预置：`kimi-k3` / `kimi-k3.1-pro` 对齐官方口径并补 `kimi-k3.1-pro-highspeed`（预置数据按仓库约定不入库，为本机改动）。
- [x] UI：`iconAssets.kimi`、PolyQuota 加油包附加信息文案。
- [x] 真实账号验收修正（2026-12-02，国内版 / 设备码 / 真实身份）：登录与用量读取成功，真实身份被 `/usages` 接受。Free 账号的返回既没有会员等级也没有任何配额窗口，原先显示为未识别档位 “Kimi Coding?” 加一张空卡片。修正为：`plan` 只表示档位（未知为空串）；无等级且无窗口时归为 `free`；PolyQuota 卡片在没有任何额度窗口时于用量区显示“当前订阅暂无额度信息”（套餐名照常展示）。
- [x] `/usages` 比例池形态：新版套餐返回 `usages.limit_5h` / `limit_7d` / `limit_month_total` / `limit_month_code`（`used_ratio` + `reset_time`），可以完全没有 `user` 键。叶子层补齐解析与合并规则（同一窗口、重置时刻相差不超过 2 秒时取更耗尽的读数，其余以有效比例池为准），月度总额度池作为窗口、Code 占用作为附加信息；返回体只剩未知键时报带键名的上游错误。
- [ ] 真实账号验收（剩余）：两个地区的 API Key 用量读取；付费账号的比例池与月度总额度；`cli-identity` 兼容模式对照；令牌刷新沿用设备标识；开放平台目录发现与一次 Chat 调用；国际版鉴权主机确认；Go 账号是否带会员等级（不带则会被归为 Free，需要原始返回体校准）；新档 `membership.level` 取值校准（倍率已按官方定价页的 Agent 额度倍数落定）。

### 后续接入内容（本轮不处理）

- Kimi Code CLI 凭据导入（`~/.kimi-code/credentials/kimi-code.json`）。
- Kimi Code 订阅端点上的推理与对应预置（`k3` / `k3.1-pro`，真实 User-Agent）。
- Moonshot 开放平台余额查询（`/v1/users/me/balance`）。
- PolyQuota 演示数据中的 Kimi 样例。

