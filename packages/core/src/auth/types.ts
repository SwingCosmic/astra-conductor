import type { Account, AuthMethod, ProviderId } from "../models.js";
import type { OAuthCallbackHandler } from "./callback-handler.js";

/** 定向重新授权目标绑定：由应用服务在启动时校验并注入，不信任外部输入。 */
export interface AuthTargetContext {
  readonly accountId: string;
  readonly expectedRecordRevision: string;
  readonly contextId: string;
  readonly stableIdentity: string;
  readonly offeringId: string;
  readonly method: AuthMethod;
  /**
   * 在目标账号的串行队列内重新校验上下文、可见性、写权限、接入点与记录修订，
   * 校验通过后执行实际落盘回调。
   */
  commitInQueue?<T>(
    commit: (currentAccount: Account, expectedCredentialRevision: string) => Promise<T>,
  ): Promise<T>;
}

/** 会话上绑定的定向目标快照（仅 Core 内部持有，不直接透传给公开 DTO）。 */
export interface AuthSessionTarget {
  readonly accountId: string;
  readonly expectedRecordRevision: string;
  readonly contextId: string;
  readonly stableIdentity: string;
}

/** 可提交输入；接入点、端点与实现由 offeringId 决定，不再携带供应商私有字段。 */
export interface AuthStartOptions {
  apiKey?: string;
  /** 当前认证方式已声明的授权选项绑定值；未声明的键已在协调器被拒绝。 */
  options?: Readonly<Record<string, boolean>>;
  /** 定向重新授权目标；省略时执行普通新增流程。 */
  target?: AuthTargetContext;
}

export type AuthStartResult =
  | { status: "completed"; account: Account }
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
      userCode?: string;
      verificationUri: string;
    };

export type AuthFlowStart =
  | { status: "completed"; account: Account }
  | {
      status: "pending";
      interaction: "browser-callback";
      authorizationUrl?: string;
      expiresAt?: string;
      completion?: Promise<Account>;
      finish(): Promise<Account>;
      cancel(): void;
    }
  | {
      status: "pending";
      interaction: "device-code";
      expiresAt?: string;
      finish(): Promise<Account>;
      cancel(): void;
      /** 需要用户手工输入的设备码；验证链接已自带授权信息（如千问 Device Flow）时省略。 */
      userCode?: string;
      verificationUri: string;
    };

export interface ProviderAuthFlow {
  provider: ProviderId;
  supportedMethods: readonly AuthMethod[];
  start(
    offeringId: string,
    method: AuthMethod,
    options: AuthStartOptions,
  ): Promise<AuthFlowStart>;
}

/**
 * 宿主端口：启动回调监听。处理逻辑在 core 回调处理器中，监听的启动执行
 * （createServer / listen / close）属于宿主；core 不提供默认实现。
 */
export type StartOAuthCallbackServer = (options: {
  label: string;
  host: string;
  port: number;
  handler: OAuthCallbackHandler;
}) => Promise<{ port: number }>;

export type AuthSessionStatus =
  | "pending"
  | "finishing"
  | "completed"
  | "failed"
  | "cancelled"
  | "expired";

export interface AuthSession {
  sessionId: string;
  offeringId: string;
  method: AuthMethod;
  interaction: "browser-callback" | "device-code";
  status: AuthSessionStatus;
  createdAt: string;
  expiresAt: string | null;
  authorizationUrl?: string;
  userCode?: string;
  verificationUri?: string;
  target?: AuthSessionTarget;
  account?: Account;
  error?: import("../errors.js").PublicErrorDto;
}
