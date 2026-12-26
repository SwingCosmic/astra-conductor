import type { PublicAccount } from "./account.js";
import type { OfferingRouteConfig } from "./connection.js";
import type { PublicAuthInteraction } from "../vocabularies.js";

/**
 * 声明式授权选项：目录只声明字段键、控件类型与说明，前端按 `type` 渲染
 * 控件并把绑定值放进 `StartAuthRequest.options`；选项的语义完全由供应商
 * 实现在认证时解释，前端不维护任何按选项的分支。
 */
export interface PublicAuthOptionDescriptor {
  key: string;
  type: "boolean";
  label: string;
  description?: string;
  default?: boolean;
}

export interface PublicAuthMethodDescriptor {
  method: string;
  interaction: PublicAuthInteraction;
  sourceLabel?: string;
  sourcePathHint?: string;
  options?: readonly PublicAuthOptionDescriptor[];
}

/**
 * 公开目录里的套餐条目只剩展示事实。数据层标识符（match 键）与倍率是 core
 * 内部事实，不跨传输边界：匹配只发生在主进程构造快照时，前端只消费解析结果。
 */
export interface PublicPlanDescriptor {
  key: string;
  displayName: string;
}

export interface PublicOfferingDescriptor {
  connectionKind?: "editable-routes" | "fixed-routes";
  routeConfig?: OfferingRouteConfig;
  supportsSubscriptionUsage?: boolean;
  id: string;
  provider: string;
  displayName: string;
  description?: string;
  websiteUrl?: string;
  iconKey?: string;
  authMethods: PublicAuthMethodDescriptor[];
  plans: readonly PublicPlanDescriptor[];
}

export interface PublicProviderDescriptor {
  provider: string;
  displayName: string;
  iconKey?: string;
  isCustom?: boolean;
  capabilities?: readonly string[];
  offerings: PublicOfferingDescriptor[];
}

export interface StartAuthTarget {
  accountId: string;
  expectedRecordRevision: string;
}

/**
 * 认证请求以接入点为稳定入口：`offeringId` 从注册表交叉验证并决定 provider、
 * 端点与实现；`method` 必须是该接入点声明的认证方式（主进程交叉查目录）。
 * secret-form 输入统一走可选 `apiKey`，供应商实现在运行时再次校验，不信任
 * renderer 生成的表单。
 */
export interface StartAuthRequest {
  offeringId: string;
  method: string;
  apiKey?: string;
  /** 认证方式声明的授权选项绑定值；未声明的键由主进程按目录拒绝。 */
  options?: Record<string, boolean>;
  /** 绑定已有账号的定向重新授权目标；省略时执行普通新增流程。 */
  target?: StartAuthTarget;
}

export type AuthStartResult =
  | { status: "completed"; account: PublicAccount }
  | {
      status: "pending";
      sessionId: string;
      interaction: "browser-callback";
      authorizationUrl?: string;
    }
  | {
      status: "pending";
      sessionId: string;
      interaction: "device-code";
      /** 需要用户在验证页面手工输入的设备码；验证链接已自带授权信息时省略。 */
      userCode?: string;
      verificationUri: string;
    };

export interface PublicAuthSession {
  sessionId: string;
  offeringId: string;
  method: string;
  interaction: "browser-callback" | "device-code";
  status: "pending" | "finishing" | "completed" | "failed" | "cancelled" | "expired";
  createdAt: string;
  expiresAt: string | null;
  authorizationUrl?: string;
  userCode?: string;
  verificationUri?: string;
  account?: PublicAccount;
  error?: import("./errors.js").PublicError;
}
