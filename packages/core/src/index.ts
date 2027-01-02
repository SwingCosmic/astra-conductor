/** Business logic runs on Node and must not import Electron. */
export const coreRuntime = "node" as const;

export {
  computeTokenExpiryWarningAt,
  toPublicAccount,
  toPublicUsage,
} from "./public-api.js";
export {
  AppError,
  toPublicError,
  type AppErrorCode,
  type PublicErrorDto,
} from "./errors.js";
export type {
  AuthMethod,
  CredentialState,
  NotificationCandidate,
  ProviderId,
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
  UsageSnapshot,
} from "./models.js";
export type {
  AuthMethodInteraction,
  ProviderAuthMethodDescriptor,
  ProviderCapability,
  ProviderDescriptor,
  ProviderOfferingDescriptor,
  ProviderPlanDescriptor,
  ProviderPlanSource,
} from "./providers/types.js";
export { providerCatalog } from "./providers/catalog.js";
export {
  CommonProviderApplicationService,
  type CommonProviderApplicationOptions,
} from "./provider-application-service.js";
export {
  FALLBACK_COMPACTION_WINDOW_TOKENS,
  resolveEffectiveContextWindow,
  type CompactionCapSource,
  type ContextWindowAnomalyReason,
  type ContextWindowResolution,
  type ContextWindowResolutionInput,
  type ContextWindowStatus,
} from "./model-catalog/context-window.js";
