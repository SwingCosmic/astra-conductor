import type { ProviderAuthOptionDescriptor } from "../types.js";

/**
 * Token Plan 订阅接入点。推理 Key 查不到套餐用量，订阅查询用千问 Device Flow 登录的独立账号
 * 承载；Key 连接接入点 `aliyun-token-plan` 保持第一批的形态（本地 Key 账号，不参与用量），
 * 两者不合并为同一个接入点，否则既有 Key 连接的存储格式会随 `supportsSubscriptionUsage` 改变。
 */
export const ALIYUN_TOKEN_PLAN_SUBSCRIPTION_OFFERING_ID =
  "aliyun-token-plan-subscription";
export const ALIYUN_TOKEN_PLAN_SUBSCRIPTION_DISPLAY_NAME = "百炼 / 千问 Token Plan 订阅";

export const ALIYUN_QIANWEN_CLI_IDENTITY_OPTION_KEY = "cli-identity";

/**
 * 设备码授权的声明式附加选项。默认以本应用的真实身份发起授权与订阅查询；官方 CLI 指纹只能
 * 由用户显式开启，并在账号元数据记录 `clientIdentity = "qianwen-cli"`。
 */
export const ALIYUN_QIANWEN_CLI_IDENTITY_OPTION: ProviderAuthOptionDescriptor = {
  key: ALIYUN_QIANWEN_CLI_IDENTITY_OPTION_KEY,
  type: "boolean",
  label: "兼容模式：以千问 CLI 客户端身份请求",
  description:
    "默认使用本应用的真实身份。仅当真实身份被上游拒绝时再开启：开启后设备授权与订阅查询会携带官方千问 CLI 的客户端标识，可能违反平台的使用约定并导致账号被限制。",
  default: false,
};
