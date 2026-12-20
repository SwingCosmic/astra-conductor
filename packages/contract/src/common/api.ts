import { COMMON_SCHEMA_VERSION } from "./vocabularies.js";
import type {
  ApiOperation,
  CommandContext,
  EventChannel,
  ProviderChangedEvent,
  ProviderManagementSnapshot,
} from "./service.js";
import type { AppearancePreference } from "./dto/appearance.js";
import type { AuthStartResult, PublicAuthSession, StartAuthRequest } from "./dto/auth.js";
import type { PublicAccount } from "./dto/account.js";
import type {
  PublicConnection,
  CreateConnectionRequest,
  EditConnectionRequest,
} from "./dto/connection.js";
import type { CredentialRefreshOutcomeDto } from "./dto/operations.js";
import type {
  CredentialDirectoryTarget,
  CredentialExportDelivery,
  CredentialImportPreview,
  CredentialManagementStatus,
} from "./dto/credential-sharing.js";
import {
  ContractValidationError,
  isStartupUpgradePhase,
  parseAccountId,
  parseSessionId,
  parseStartupUpgradeStatus,
  validateSnapshotProviderIconKeys,
} from "./validation/request.js";
import type { StartupUpgradeStatus } from "./dto/startup-upgrade.js";
import type {
  HostCapabilities,
  NotificationDeliveryStatus,
  NotificationRequest,
} from "./dto/host.js";

export function apiOperation<TInput, TOutput>(
  method: "GET" | "POST",
  path: string | ((input: TInput) => string),
  options: Omit<ApiOperation<TInput, TOutput>, "method" | "path"> = {},
): ApiOperation<TInput, TOutput> {
  return Object.freeze({
    method,
    path: typeof path === "string" ? () => path : path,
    ...options,
  });
}

type WithContext<T> = T & CommandContext;
type AccountCommand = WithContext<{ accountId: string }>;
type SessionCommand = WithContext<{ sessionId: string }>;
const accountPath = (input: { accountId: string }): string =>
  encodeURIComponent(parseAccountId(input.accountId));
const sessionPath = (input: { sessionId: string }): string =>
  encodeURIComponent(parseSessionId(input.sessionId));
const body = <T>(input: T): T => input;
const contextBody = (input: CommandContext): CommandContext => ({
  instanceId: input.instanceId,
  contextId: input.contextId,
});

export const providerOperations = {
  getConnection: apiOperation<{ accountId: string }, PublicConnection>(
    "GET",
    input => `/api/v1/accounts/${accountPath(input)}/connection`,
  ),
  createConnection: apiOperation<WithContext<CreateConnectionRequest>, PublicConnection>(
    "POST",
    "/api/v1/accounts/connections/create",
    { body },
  ),
  editConnection: apiOperation<AccountCommand & EditConnectionRequest, PublicConnection>(
    "POST",
    input => `/api/v1/accounts/${accountPath(input)}/connection/edit`,
    { body: ({ accountId: _, ...input }) => input },
  ),
  getSnapshot: apiOperation<void, ProviderManagementSnapshot>(
    "GET",
    "/api/v1/providers",
    {
      parseOutput: value => {
        if (
          !value ||
          typeof value !== "object" ||
          (value as { schemaVersion?: unknown }).schemaVersion !== COMMON_SCHEMA_VERSION
        )
          throw new ContractValidationError("服务通信协议版本不一致");
        validateSnapshotProviderIconKeys((value as { providers?: unknown }).providers);
        return value as ProviderManagementSnapshot;
      },
    },
  ),
  startAuth: apiOperation<WithContext<StartAuthRequest>, AuthStartResult>(
    "POST",
    "/api/v1/auth/sessions/start",
    { body },
  ),
  getAuthSession: apiOperation<{ sessionId: string }, PublicAuthSession>(
    "GET",
    input => `/api/v1/auth/sessions/${sessionPath(input)}`,
  ),
  finishAuth: apiOperation<SessionCommand, PublicAccount>(
    "POST",
    input => `/api/v1/auth/sessions/${sessionPath(input)}/finish`,
    { body: contextBody },
  ),
  cancelAuth: apiOperation<SessionCommand, void>(
    "POST",
    input => `/api/v1/auth/sessions/${sessionPath(input)}/cancel`,
    { body: contextBody, voidResult: true },
  ),
  setAccountEnabled: apiOperation<
    WithContext<{ accountId: string; enabled: boolean }>,
    void
  >("POST", input => `/api/v1/accounts/${accountPath(input)}/set-enabled`, {
    body: input => ({ ...contextBody(input), enabled: input.enabled }),
    voidResult: true,
  }),
  renameAccount: apiOperation<
    WithContext<{ accountId: string; displayName: string }>,
    void
  >("POST", input => `/api/v1/accounts/${accountPath(input)}/rename`, {
    body: input => ({ ...contextBody(input), displayName: input.displayName }),
    voidResult: true,
  }),
  deleteAccount: apiOperation<AccountCommand & { expectedRecordRevision: string }, void>(
    "POST",
    input => `/api/v1/accounts/${accountPath(input)}/delete`,
    {
      body: input => ({
        ...contextBody(input),
        expectedRecordRevision: input.expectedRecordRevision,
      }),
      voidResult: true,
    },
  ),
  refreshCredentials: apiOperation<AccountCommand, CredentialRefreshOutcomeDto>(
    "POST",
    input => `/api/v1/accounts/${accountPath(input)}/refresh-credentials`,
    { body: contextBody },
  ),
} as const;

export type CredentialCommandContext = CommandContext & { operationId?: string | null };
const credentialPath = "/api/v1/credential-sharing";
const credentialVoid = (path: string, timeoutMs?: number) =>
  apiOperation<CredentialCommandContext, void>("POST", `${credentialPath}/${path}`, {
    ...(timeoutMs ? { timeoutMs } : {}),
    body,
    voidResult: true,
  });
export const credentialOperations = {
  getStatus: apiOperation<void, CredentialManagementStatus>(
    "GET",
    `${credentialPath}/status`,
  ),
  selectDirectory: apiOperation<CredentialCommandContext, string | null>(
    "POST",
    `${credentialPath}/select-directory`,
    { body, timeoutMs: 300_000 },
  ),
  openDirectory: apiOperation<
    CredentialCommandContext & { target: CredentialDirectoryTarget },
    void
  >("POST", `${credentialPath}/open-directory`, { body, voidResult: true }),
  adoptVault: apiOperation<
    CredentialCommandContext & { vaultDirectory: string; clientId?: string },
    void
  >("POST", `${credentialPath}/adopt`, { body, voidResult: true }),
  checkRelease: credentialVoid("check-release", 130_000),
  setReleaseAuth: apiOperation<
    CredentialCommandContext & { enabled: boolean; accountId: string | null },
    void
  >("POST", `${credentialPath}/release-auth`, { body, voidResult: true }),
  installCachedRelease: credentialVoid("install-cached-release", 180_000),
  installRelease: apiOperation<CredentialCommandContext, void>(
    "POST",
    `${credentialPath}/install-release`,
    { body, voidResult: true, timeoutMs: 420_000 },
  ),
  install: credentialVoid("install"),
  uninstall: credentialVoid("uninstall"),
  exportCredentials: apiOperation<
    CredentialCommandContext & { vaultDirectory: string },
    CredentialExportDelivery
  >("POST", `${credentialPath}/export`, { body }),
  acknowledgeDelivery: credentialVoid("acknowledge-delivery"),
  clearExportTarget: apiOperation<
    CredentialCommandContext & { operationId: string; vaultId: string },
    void
  >("POST", `${credentialPath}/export/clear-target`, { body, voidResult: true }),
  cancelExport: credentialVoid("export/cancel"),
  resumeExport: apiOperation<CredentialCommandContext, CredentialExportDelivery | null>(
    "POST",
    `${credentialPath}/export/resume`,
    { body },
  ),
  restartExport: apiOperation<
    CredentialCommandContext & { vaultDirectory: string },
    CredentialExportDelivery
  >("POST", `${credentialPath}/export/restart`, { body }),
  enableShared: apiOperation<
    CredentialCommandContext & { confirmationId?: string },
    void
  >("POST", `${credentialPath}/enable-shared`, { body, voidResult: true }),
  switchToPrivate: credentialVoid("switch-to-private"),
  relocate: apiOperation<CredentialCommandContext & { vaultDirectory: string }, void>(
    "POST",
    `${credentialPath}/relocate`,
    { body, voidResult: true },
  ),
  returnToPrivate: apiOperation<
    CredentialCommandContext & {
      acceptIndependentRefreshRisk: boolean;
      offlineSnapshotAt?: string;
    },
    void
  >("POST", `${credentialPath}/return-to-private`, { body, voidResult: true }),
  rejoinShared: apiOperation<CredentialCommandContext & { migrationKey: string }, void>(
    "POST",
    `${credentialPath}/rejoin-shared`,
    { body, voidResult: true },
  ),
  verifyImport: apiOperation<
    CredentialCommandContext & { vaultDirectory: string; migrationKey: string },
    CredentialImportPreview
  >("POST", `${credentialPath}/import/verify`, { body }),
  confirmImport: apiOperation<CredentialCommandContext & { previewId: string }, void>(
    "POST",
    `${credentialPath}/import/confirm`,
    { body, voidResult: true },
  ),
  cancelPreview: credentialVoid("import/cancel"),
  retry: credentialVoid("retry"),
} as const;

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function commonEventChannel(
  scope: "providers" | "credentials",
): EventChannel<ProviderChangedEvent> {
  return {
    type: "changed",
    accepts(value) {
      const event = record(value);
      if (!event) return false;
      const stamp = record(event.stamp);
      return (
        stamp?.scope === scope ||
        event.scope === scope ||
        (Array.isArray(event.stamps) &&
          event.stamps.some(value => record(value)?.scope === scope))
      );
    },
    parse(value, resync) {
      const event = record(value)!;
      const stamp = (record(event.stamp) ??
        (Array.isArray(event.stamps)
          ? event.stamps.map(record).find(item => item?.scope === scope)
          : null))!;
      return {
        schemaVersion:
          typeof event.schemaVersion === "number"
            ? event.schemaVersion
            : COMMON_SCHEMA_VERSION,
        instanceId: String(stamp?.instanceId ?? event.instanceId ?? ""),
        revision: Number(stamp?.revision ?? event.revision ?? 0),
        occurredAt:
          typeof event.occurredAt === "string"
            ? event.occurredAt
            : new Date().toISOString(),
        reasons: Array.isArray(event.reasons)
          ? event.reasons.filter((item): item is string => typeof item === "string")
          : [],
        ...(stamp
          ? {
              stamp: {
                instanceId: String(stamp.instanceId),
                scope,
                revision: Number(stamp.revision),
              },
            }
          : {}),
        ...(typeof event.contextId === "string" ? { contextId: event.contextId } : {}),
        ...(resync ? { resync: true } : {}),
      };
    },
  };
}

export const providerEventChannel = commonEventChannel("providers");
export const credentialEventChannel = commonEventChannel("credentials");

export const appearanceOperations = {
  getPreference: apiOperation<void, AppearancePreference>("GET", "/api/v1/appearance"),
  savePreference: apiOperation<AppearancePreference, AppearancePreference>(
    "POST",
    "/api/v1/appearance",
    { body },
  ),
} as const;

export const hostOperations = {
  getCapabilities: apiOperation<void, HostCapabilities>(
    "GET",
    "/api/v1/host/capabilities",
  ),
  showWindow: apiOperation<void, void>("POST", "/api/v1/host/window/show", {
    voidResult: true,
  }),
  acknowledge: apiOperation<
    { notificationId: string; status: NotificationDeliveryStatus },
    void
  >(
    "POST",
    input =>
      `/api/v1/notifications/${encodeURIComponent(input.notificationId)}/acknowledge`,
    { body: input => ({ status: input.status }), voidResult: true },
  ),
} as const;

export const notificationEventChannel: EventChannel<NotificationRequest> = {
  type: "notification",
  accepts: value => !!record(value) && typeof record(value)?.notificationId === "string",
  parse: value => value as NotificationRequest,
};

export const startupUpgradeOperations = {
  getStatus: apiOperation<void, StartupUpgradeStatus>("GET", "/api/v1/startup/upgrade", {
    parseOutput: parseStartupUpgradeStatus,
  }),
  retry: apiOperation<void, StartupUpgradeStatus>(
    "POST",
    "/api/v1/startup/upgrade/retry",
    {
      parseOutput: parseStartupUpgradeStatus,
    },
  ),
  exit: apiOperation<void, void>("POST", "/api/v1/startup/exit", {
    voidResult: true,
  }),
} as const;

export const startupUpgradeEventChannel: EventChannel<StartupUpgradeStatus> = {
  type: "startup-upgrade",
  accepts: value => {
    const event = record(value);
    return !!event && isStartupUpgradePhase(event.phase);
  },
  parse: value => parseStartupUpgradeStatus(value),
};
