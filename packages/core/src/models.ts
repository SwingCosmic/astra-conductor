/**
 * 协议 DTO 的单源是 `@astra-conductor/contract/common`（UI 与宿主
 * 共用的轻量契约包）；core 在此 re-export，禁止再建副本。供应商 /
 * 认证方式是随目录扩张的动态集合：类型不封闭为字面量联合，已知集合由
 * `providers/catalog.ts` 从注册 descriptors 收集导出（providerIds / authMethods）。
 * 公共 DTO 与产品投影分别由 contract/common 和对应产品子入口维护。
 */
import type {
  CredentialState,
  JsonPrimitive,
  PublicAccount,
  PublicMetadata,
  PublicUsage,
  ResetCreditItem,
  ResetCreditRedemption,
  ResetCredits,
  ResetFacts,
  ExtraCredits,
  ExtraBalance,
  ExtraCreditEntry,
  PublicResetCredits,
  LegacyExtraCredits,
  UsageExtra,
  UsageExtraItem,
  UsageQuota,
  UsageQuotaGroup,
} from "@astra-conductor/contract/common";

export type {
  CredentialState,
  JsonPrimitive,
  PublicAccount,
  PublicMetadata,
  PublicUsage,
  ResetCreditItem,
  ResetCreditRedemption,
  ResetCredits,
  ResetFacts,
  ExtraCredits,
  ExtraBalance,
  ExtraCreditEntry,
  PublicResetCredits,
  LegacyExtraCredits,
  UsageExtra,
  UsageExtraItem,
  UsageQuota,
  UsageQuotaGroup,
};

/** slug 格式（`^[a-z0-9][a-z0-9-]{0,63}$`）；已知集合见 catalog 导出的 providerIds。 */
export type ProviderId = string;
/** slug 格式；已知集合见 catalog 导出的 authMethods（目录声明供源）。 */
export type AuthMethod = string;

export interface Account {
  /** Minimal broker observations supply credential identity without profile-local account preferences. */
  credentialProjection?: "minimal";
  id: string;
  provider: ProviderId;
  /** 接入点：账号的展示事实、计费目录查表键与 GLM 端点选择都由它决定。 */
  offeringId: string;
  authMethod: AuthMethod;
  stableIdentity: string;
  displayName: string;
  maskedIdentifier: string;
  enabled: boolean;
  credentialState: CredentialState;
  publicMetadata: PublicMetadata;
  createdAt: string;
  updatedAt: string;
}

/**
 * 凭据密钥的封闭词表——类型与运行时校验共用的唯一来源。新增密钥形态只改
 * 这一处；CredentialSecrets 与 credential-vault 的校验集都由它派生。
 * `copilotToken` 是历史形态：v2/token 会话令牌层退役后不再写入，保留在词表
 * 内是让存量加密信封继续可读（迁移在 copilot 适配器的 refreshCredentials 里
 * 随首次刷新完成）。
 */
export const credentialSecretKeys = [
  "accessToken",
  "refreshToken",
  "idToken",
  "apiKey",
  "copilotToken",
] as const;

export type CredentialSecretKey = (typeof credentialSecretKeys)[number];

export type CredentialSecrets = Partial<Record<CredentialSecretKey, string>>;

export interface CredentialEnvelope {
  version: 1;
  /** Data-level business schema version (missing defaults to 1; new writes use 2). */
  dataVersion?: number;
  accountId: string;
  provider: ProviderId;
  authMethod: AuthMethod;
  expiresAt: string | null;
  secrets: CredentialSecrets;
  /** Opaque generation changed whenever the managed Key is rotated. */
  credentialBindingRevision?: string;
  /** Only legacy 2A compatible connections embedded configurable destinations. */
  modelRoutes?: import("@astra-conductor/contract/common").ModelRoute[];
}

export interface EncryptedCredential {
  accountId: string;
  encryptionVersion: 1;
  ciphertext: Uint8Array;
  updatedAt: string;
}

/**
 * 供应商内部用量快照（持久化形态）。`plan` 是上游原始标识（数据层标识符）：
 * 档位匹配与展示标签解析在主进程构造公开快照时进行（`toPublicUsage`），
 * 结果（`planKey` / `planLabel`）随公开 DTO 下发，不在存储层固化。
 */
export interface UsageSnapshot {
  accountId: string;
  /** 上游原始标识（数据层标识符）：目录匹配的输入，也是展示的最后回退。 */
  plan: string;
  /**
   * 上游原始展示名（若原始接口包含）：目录未命中、拿不到定义 displayName
   * 时的展示回退（回退顺序 目录 displayName → 本字段 → `plan` 原始串）。
   * 叶子层归一化改写（glm TitleCase）或合成标签（copilot 推断名）之前形态。
   */
  rawPlanLabel?: string | null;
  overallRemainingPercentage: number | null;
  groups: UsageQuotaGroup[];
  extras: UsageExtra[];
  resetCredits: ResetFacts | null;
  extraCredits: ExtraCredits | null;
  fetchedAt: string;
}

export type NotificationLevel = "warning" | "critical";

export interface NotificationState {
  accountId: string;
  quotaKey: string;
  resetAt: string | null;
  level: NotificationLevel;
  lastNotifiedAt: string;
  deliveryConfirmed: boolean;
}

export type SettingValue = JsonPrimitive | JsonPrimitive[] | PublicMetadata;

export interface NotificationCandidate {
  accountId: string;
  quotaKey: string;
  displayName: string | null;
  windowSeconds: number | null;
  level: NotificationLevel;
  remainingPercentage: number;
  resetAt: string | null;
}
