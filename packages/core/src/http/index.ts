import { Hono, type Context } from "hono";
export { migrationHttpService } from "./migration-service.js";
export {
  StartupGateController,
  type StartupGateControllerOptions,
} from "../startup/gate-controller.js";
export {
  createStartupRecoveryApp,
  type StartupRecoveryAppOptions,
  type StartupRecoveryHandle,
} from "../startup/recovery-app.js";
import { bodyLimit } from "hono/body-limit";
import { BrokerError } from "@astra-conductor/credentials";
import {
  hasC0Control,
  ContractValidationError,
  parseAccountDisplayName,
  parseAccountId,
  parseAppearancePreference,
  parseCommandContext,
  parseAdoptVaultRequest,
  parseCredentialExportRequest,
  parseSessionId,
  parseStartAuthRequest,
  parseConnectionRequest,
  type AppearancePreference,
  type CreateConnectionRequest,
  type EditConnectionRequest,
  type CommandContext,
  type StartAuthRequest,
  type PublicError,
} from "@astra-conductor/contract/common";
import { AppError, toPublicError } from "../errors.js";
import { UpstreamStatus } from "../native-proxy/errors.js";
import { defaultErrorType } from "../protocols/shared.js";
import type { NativeFamily, SafeErrorDetail } from "../protocols/types.js";

type Awaitable<T> = T | Promise<T>;
export interface ProviderHttpService {
  getConnection(accountId: string): Awaitable<unknown>;
  createConnection(request: CreateConnectionRequest): Awaitable<unknown>;
  editConnection(accountId: string, request: EditConnectionRequest): Awaitable<unknown>;
  getSnapshot(): Awaitable<unknown>;
  startAuth(request: StartAuthRequest): Awaitable<unknown>;
  getAuthSession(sessionId: string): Awaitable<unknown>;
  finishAuth(sessionId: string): Awaitable<unknown>;
  cancelAuth(sessionId: string): Awaitable<unknown>;
  setAccountEnabled(accountId: string, enabled: boolean): Awaitable<unknown>;
  renameAccount?(accountId: string, displayName: string): Awaitable<unknown>;
  deleteAccount(accountId: string, expectedRecordRevision?: string): Awaitable<unknown>;
  refreshCredentials(accountId: string): Awaitable<unknown>;
}
export interface CredentialHttpService {
  currentOperationId?(): string | null;
  getStatus(): Awaitable<unknown>;
  selectDirectory?(): Awaitable<unknown>;
  openDirectory?(target: "local-package" | "installation"): Awaitable<unknown>;
  adoptVault?(vaultDirectory: string, clientId?: string): Awaitable<unknown>;
  checkRelease?(): Awaitable<unknown>;
  setReleaseAuth?(enabled: boolean, accountId: string | null): Awaitable<unknown>;
  installCachedRelease?(): Awaitable<unknown>;
  installRelease?(): Awaitable<unknown>;
  install?(): Awaitable<unknown>;
  uninstall?(): Awaitable<unknown>;
  exportCredentials?(vaultDirectory: string): Awaitable<unknown>;
  resumeExport?(): Awaitable<unknown>;
  restartExport?(vaultDirectory: string): Awaitable<unknown>;
  acknowledgeDelivery?(): Awaitable<unknown>;
  clearExportTarget?(operationId: string, vaultId: string): Awaitable<unknown>;
  cancelExport?(): Awaitable<unknown>;
  cancel?(): Awaitable<unknown>;
  switchToPrivate?(): Awaitable<unknown>;
  relocate?(vaultDirectory: string): Awaitable<unknown>;
  enableShared?(confirmationId?: string): Awaitable<unknown>;
  returnToPrivate?(
    acceptIndependentRefreshRisk: boolean,
    offlineSnapshotAt?: string,
  ): Awaitable<unknown>;
  rejoinShared?(migrationKey: string): Awaitable<unknown>;
  verifyImport?(vaultDirectory: string, migrationKey: string): Awaitable<unknown>;
  confirmImport?(previewId: string): Awaitable<unknown>;
  cancelImport?(): Awaitable<unknown>;
  retry?(): Awaitable<unknown>;
}
export interface AppearanceHttpService {
  getPreference(): Awaitable<AppearancePreference>;
  savePreference(preference: AppearancePreference): Awaitable<AppearancePreference>;
}
export interface CommonRouteOptions {
  assertContext(context: CommandContext): void;
  track?<T>(operation: () => Awaitable<T>): Promise<T>;
}
export interface AppearanceRouteOptions {
  track?<T>(operation: () => Awaitable<T>): Promise<T>;
}

function invalid(): never {
  throw new ContractValidationError("Invalid request body");
}
export async function readJsonBody(
  c: Context,
  keys?: readonly string[],
): Promise<Record<string, unknown>> {
  const text = await c.req.text();
  if (!text) return {};
  if (!/^application\/json(?:\s*;|$)/i.test(c.req.header("content-type") ?? ""))
    invalid();
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return invalid();
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  const record = value as Record<string, unknown>;
  if (keys && Object.keys(record).some(key => !keys.includes(key))) invalid();
  return record;
}
async function command(c: Context, options: CommonRouteOptions, keys: readonly string[]) {
  const { instanceId, contextId, ...request } = await readJsonBody(c, [
    ...keys,
    "instanceId",
    "contextId",
  ]);
  options.assertContext(parseCommandContext({ instanceId, contextId }));
  return request;
}
function routes(options: Pick<CommonRouteOptions, "track">) {
  const app = new Hono();
  const route = (
    method: "GET" | "POST",
    path: string,
    operation: (c: Context) => Awaitable<unknown>,
  ) => {
    app.on(method, path, async c => {
      const execute = async () => {
        if (method === "GET") await readJsonBody(c, []);
        return operation(c);
      };
      const value = await (options.track ? options.track(execute) : execute());
      return c.json({ ok: true, value: value === undefined ? null : value });
    });
  };
  return { app, route };
}

/** Mount beside the product routes; middleware, lifecycle and SSE belong to the product app. */
export function createProviderRoutes(
  service: ProviderHttpService,
  options: CommonRouteOptions,
): Hono {
  const { app, route } = routes(options);
  route("GET", "/api/v1/providers", () => service.getSnapshot());
  route("GET", "/api/v1/accounts/:accountId/connection", c =>
    service.getConnection(parseAccountId(c.req.param("accountId"))),
  );
  route("POST", "/api/v1/accounts/connections/create", async c =>
    service.createConnection(
      parseConnectionRequest(
        await command(c, options, [
          "operationId",
          "accountIdentifier",
          "displayName",
          "apiKey",
          "routes",
          "providerId",
          "offeringId",
        ]),
        "create",
      ),
    ),
  );
  route("POST", "/api/v1/accounts/:accountId/connection/edit", async c =>
    service.editConnection(
      parseAccountId(c.req.param("accountId")),
      parseConnectionRequest(
        await command(c, options, [
          "expectedRecordRevision",
          "displayName",
          "apiKey",
          "routes",
          "providerId",
          "offeringId",
        ]),
        "edit",
      ),
    ),
  );
  route("POST", "/api/v1/auth/sessions/start", async c =>
    service.startAuth(
      parseStartAuthRequest(
        await command(c, options, [
          "offeringId",
          "method",
          "apiKey",
          "options",
          "target",
        ]),
      ),
    ),
  );
  route("GET", "/api/v1/auth/sessions/:sessionId", c =>
    service.getAuthSession(parseSessionId(c.req.param("sessionId"))),
  );
  for (const action of ["finish", "cancel"] as const) {
    route("POST", `/api/v1/auth/sessions/:sessionId/${action}`, async c => {
      const id = parseSessionId(c.req.param("sessionId"));
      await command(c, options, []);
      return action === "finish" ? service.finishAuth(id) : service.cancelAuth(id);
    });
  }
  route("POST", "/api/v1/accounts/:accountId/set-enabled", async c => {
    const id = parseAccountId(c.req.param("accountId"));
    const request = await command(c, options, ["enabled"]);
    if (typeof request.enabled !== "boolean") invalid();
    return service.setAccountEnabled(id, request.enabled);
  });
  route("POST", "/api/v1/accounts/:accountId/rename", async c => {
    const id = parseAccountId(c.req.param("accountId"));
    const request = await command(c, options, ["displayName"]);
    const displayName = parseAccountDisplayName(request.displayName);
    if (!service.renameAccount)
      throw new AppError("capability-unavailable", "当前服务不支持重命名账号");
    return service.renameAccount(id, displayName);
  });
  route("POST", "/api/v1/accounts/:accountId/delete", async c => {
    const id = parseAccountId(c.req.param("accountId"));
    const request = await command(c, options, ["expectedRecordRevision"]);
    if (
      typeof request.expectedRecordRevision !== "string" ||
      !request.expectedRecordRevision ||
      request.expectedRecordRevision.length > 128 ||
      /\s/.test(request.expectedRecordRevision) ||
      hasC0Control(request.expectedRecordRevision)
    )
      invalid();
    return service.deleteAccount(id, request.expectedRecordRevision);
  });
  route("POST", "/api/v1/accounts/:accountId/refresh-credentials", async c => {
    const id = parseAccountId(c.req.param("accountId"));
    await command(c, options, []);
    return service.refreshCredentials(id);
  });
  return app;
}

export function createCredentialRoutes(
  service: CredentialHttpService,
  options: CommonRouteOptions,
): Hono {
  const { app, route } = routes(options);
  const credentialCommand = async (c: Context, keys: readonly string[]) => {
    const { operationId, ...request } = await command(c, options, [
      ...keys,
      "operationId",
    ]);
    if (operationId !== undefined) {
      if (operationId !== null) parseSessionId(operationId);
      if (operationId !== (service.currentOperationId?.() ?? null))
        throw new AppError("stale-context", "凭据操作已变更，请读取当前状态后继续");
    }
    return request;
  };
  const unavailable = (): never => {
    throw new AppError("capability-unavailable", "当前宿主不提供此凭据操作");
  };
  const key = (value: unknown): string => {
    if (typeof value !== "string" || !/^acm1_[A-Za-z0-9_-]{43}$/.test(value)) invalid();
    return value;
  };
  route("GET", "/api/v1/credential-sharing/status", () => service.getStatus());
  route("POST", "/api/v1/credential-sharing/release-auth", async c => {
    const request = await credentialCommand(c, ["enabled", "accountId"]);
    if (typeof request.enabled !== "boolean") invalid();
    const accountId =
      request.accountId === null ? null : parseAccountId(request.accountId);
    return service.setReleaseAuth
      ? service.setReleaseAuth(request.enabled, accountId)
      : unavailable();
  });
  const actions = {
    "select-directory": "selectDirectory",
    "check-release": "checkRelease",
    "install-cached-release": "installCachedRelease",
    "install-release": "installRelease",
    install: "install",
    uninstall: "uninstall",
    "acknowledge-delivery": "acknowledgeDelivery",
    "export/cancel": "cancelExport",
    "export/resume": "resumeExport",
    "switch-to-private": "switchToPrivate",
    "import/cancel": "cancelImport",
    retry: "retry",
  } as const;
  for (const [path, method] of Object.entries(actions))
    route("POST", `/api/v1/credential-sharing/${path}`, async c => {
      await credentialCommand(c, []);
      const action =
        method === "cancelExport"
          ? (service.cancelExport ?? service.cancel)
          : service[method];
      return action ? action.call(service) : unavailable();
    });
  route("POST", "/api/v1/credential-sharing/open-directory", async c => {
    const request = await credentialCommand(c, ["target"]);
    if (request.target !== "local-package" && request.target !== "installation")
      invalid();
    return service.openDirectory ? service.openDirectory(request.target) : unavailable();
  });
  route("POST", "/api/v1/credential-sharing/adopt", async c => {
    const request = parseAdoptVaultRequest(
      await credentialCommand(c, ["vaultDirectory", "clientId"]),
    );
    return service.adoptVault
      ? service.adoptVault(request.vaultDirectory, request.clientId)
      : unavailable();
  });
  route("POST", "/api/v1/credential-sharing/enable-shared", async c => {
    const request = await credentialCommand(c, ["confirmationId"]);
    const confirmation = request.confirmationId;
    if (
      confirmation !== undefined &&
      (typeof confirmation !== "string" || !/^[a-zA-Z0-9_-]{43}$/.test(confirmation))
    )
      invalid();
    return service.enableShared ? service.enableShared(confirmation) : unavailable();
  });
  route("POST", "/api/v1/credential-sharing/relocate", async c => {
    const request = parseCredentialExportRequest(
      await credentialCommand(c, ["vaultDirectory"]),
    );
    return service.relocate ? service.relocate(request.vaultDirectory) : unavailable();
  });
  route("POST", "/api/v1/credential-sharing/export", async c => {
    const request = parseCredentialExportRequest(
      await credentialCommand(c, ["vaultDirectory"]),
    );
    return service.exportCredentials
      ? service.exportCredentials(request.vaultDirectory)
      : unavailable();
  });
  route("POST", "/api/v1/credential-sharing/export/clear-target", async c => {
    const input = await command(c, options, ["operationId", "vaultId"]);
    return service.clearExportTarget
      ? service.clearExportTarget(
          parseSessionId(input.operationId),
          parseSessionId(input.vaultId),
        )
      : unavailable();
  });
  route("POST", "/api/v1/credential-sharing/export/restart", async c => {
    const request = parseCredentialExportRequest(
      await credentialCommand(c, ["vaultDirectory"]),
    );
    return service.restartExport
      ? service.restartExport(request.vaultDirectory)
      : unavailable();
  });
  route("POST", "/api/v1/credential-sharing/return-to-private", async c => {
    const request = await credentialCommand(c, [
      "acceptIndependentRefreshRisk",
      "offlineSnapshotAt",
    ]);
    const at = request.offlineSnapshotAt;
    if (
      request.acceptIndependentRefreshRisk !== true ||
      (at !== undefined &&
        (typeof at !== "string" || at.length > 64 || !Number.isFinite(Date.parse(at))))
    )
      invalid();
    return service.returnToPrivate ? service.returnToPrivate(true, at) : unavailable();
  });
  route("POST", "/api/v1/credential-sharing/rejoin-shared", async c => {
    const request = await credentialCommand(c, ["migrationKey"]);
    return service.rejoinShared
      ? service.rejoinShared(key(request.migrationKey))
      : unavailable();
  });
  route("POST", "/api/v1/credential-sharing/import/verify", async c => {
    const request = await credentialCommand(c, ["vaultDirectory", "migrationKey"]);
    const { vaultDirectory } = parseCredentialExportRequest({
      vaultDirectory: request.vaultDirectory,
    });
    return service.verifyImport
      ? service.verifyImport(vaultDirectory, key(request.migrationKey))
      : unavailable();
  });
  route("POST", "/api/v1/credential-sharing/import/confirm", async c => {
    const request = await credentialCommand(c, ["previewId"]);
    return service.confirmImport
      ? service.confirmImport(parseSessionId(request.previewId))
      : unavailable();
  });
  return app;
}

export function createAppearanceRoutes(
  service: AppearanceHttpService,
  options: AppearanceRouteOptions = {},
): Hono {
  const { app, route } = routes(options);
  route("GET", "/api/v1/appearance", () => service.getPreference());
  route("POST", "/api/v1/appearance", async c => {
    const preference = parseAppearancePreference(
      await readJsonBody(c, ["mode", "lightTheme", "darkTheme"]),
    );
    return service.savePreference(preference);
  });
  return app;
}

type HttpErrorStatus = 400 | 401 | 403 | 404 | 409 | 429 | 500 | 501 | 502 | 503;
const brokerErrors: Record<string, readonly [HttpErrorStatus, string, boolean]> = {
  "credential-identity-exists": [
    409,
    "同一供应商账号已存在，请刷新账号清单后重新授权",
    true,
  ],
  "credential-exists": [409, "共享记录已存在，请重新读取账号清单", true],
  forbidden: [403, "当前客户端没有此操作或记录的授权", false],
  "access-denied": [403, "当前客户端没有此记录的访问权限", false],
  "record-access-denied": [403, "当前客户端没有此记录的访问权限", false],
  "broker-disconnected": [503, "凭据共享服务已断开，请重试连接", true],
  "broker-unavailable": [503, "凭据共享服务暂不可用，请重试连接", true],
  "component-incompatible": [409, "凭据共享组件版本不兼容，请检查安装状态", false],
  "protocol-incompatible": [409, "凭据共享服务通信协议不兼容", false],
  "api-incompatible": [409, "凭据共享服务尚不支持所需功能", false],
  "invalid-component-version": [409, "凭据共享组件版本信息无效", false],
  "invalid-migration-key": [400, "迁移密钥无效，请重新输入", false],
  "invalid-master-key": [400, "迁移密钥校验失败，请重新输入", false],
  "invalid-vault-directory": [400, "请选择有效的共享目录", false],
  "vault-directory-missing": [400, "所选目录没有共享库清单", false],
  "overlapping-product-and-vault-paths": [
    400,
    "共享目录不能位于本产品数据目录之内，也不能包含本产品数据目录",
    false,
  ],
  "version-mismatch": [409, "共享版本已变更，请重新验证导入", false],
  "vault-identity-mismatch": [409, "所选目录与当前共享身份不一致", false],
  "operation-in-progress": [409, "凭据操作正在进行，请稍后重试", true],
  "import-not-ready": [409, "导入预览尚未就绪，请重新验证", false],
  "preview-expired": [409, "导入预览已过期，请重新验证", false],
  "import-preview-expired": [409, "导入预览已过期，请重新验证", false],
  "secure-storage-unavailable": [503, "当前宿主没有可用的安全存储", false],
  "ownership-not-transferred": [409, "共享凭据尚未完成接管", false],
};

/** Do not echo broker messages or arbitrary remote codes into the public API. */
export function publicError(error: unknown): PublicError {
  if (error instanceof ContractValidationError)
    return {
      code: "validation",
      message: error.message,
      retryable: false,
      ...(error.fieldPath
        ? {
            fields: [
              { path: error.fieldPath, code: "invalid-value", message: error.message },
            ],
          }
        : {}),
    };
  if (error instanceof BrokerError) {
    const known = Object.hasOwn(brokerErrors, error.code)
      ? brokerErrors[error.code]
      : undefined;
    return known
      ? { code: error.code, message: known[1], retryable: known[2] }
      : {
          code: "credential-operation-failed",
          message: "凭据操作未能完成，请检查当前共享状态",
          retryable: false,
        };
  }
  const converted = toPublicError(error);
  return converted.code === "upstream" &&
    converted.message === "Unexpected operation failure"
    ? { code: "internal", message: "操作未能完成", retryable: false }
    : converted;
}

export function errorStatus(error: PublicError): HttpErrorStatus {
  if (Object.hasOwn(brokerErrors, error.code)) return brokerErrors[error.code][0];
  const statuses: Record<string, HttpErrorStatus> = {
    validation: 400,
    authentication: 401,
    permission: 403,
    forbidden: 403,
    "not-found": 404,
    conflict: 409,
    "export-target-conflict": 409,
    "stale-context": 409,
    "stale-binding": 409,
    "capability-unavailable": 409,
    "credential-operation-failed": 409,
    "desktop-unavailable": 501,
    "rate-limit": 429,
    network: 502,
    upstream: 502,
    "secure-storage": 503,
    "service-unavailable": 503,
  };
  return Object.hasOwn(statuses, error.code) ? statuses[error.code] : 500;
}

/**
 * A failure of a native proxy entry takes the shell of that entry's family, or the plain shell
 * for an unknown family. Local failures pass through the public projection; a controlled
 * upstream refusal keeps its status, its safe native type and its safe retry hint.
 */
export function formatNativeError(
  family: NativeFamily | undefined,
  error: unknown,
): Response {
  const safe = publicError(error);
  const status = error instanceof UpstreamStatus ? error.status : errorStatus(safe);
  const detail: SafeErrorDetail = {
    type:
      (error instanceof UpstreamStatus && error.nativeType) || defaultErrorType(status),
    message: safe.message,
  };
  const headers = new Headers({ "cache-control": "no-store" });
  if (error instanceof UpstreamStatus && error.retryAfter) {
    headers.set("retry-after", error.retryAfter);
  }
  if (status === 304) return new Response(null, { status, headers });
  return Response.json(family?.formatError(detail) ?? { error: detail }, {
    status,
    headers,
  });
}

/** Apply once before mounting common and product subapps. */
export function installCommonMiddleware(
  app: Hono,
  bodyLimits: Readonly<Record<string, number>> = {},
): void {
  const limit = (maxSize: number) =>
    bodyLimit({
      maxSize,
      onError: c =>
        c.json(
          {
            ok: false,
            error: {
              code: "validation",
              message: "Request body is too large",
              retryable: false,
            },
          },
          400,
        ),
    });
  const standard = limit(65_536);
  const custom = new Map(
    Object.entries(bodyLimits).map(([path, size]) => [path, limit(size)]),
  );
  app.use("*", (c, next) => (custom.get(c.req.path) ?? standard)(c, next));
  app.use("*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    await next();
  });
  app.onError((error, c) => {
    const converted = publicError(error);
    return c.json({ ok: false, error: converted }, errorStatus(converted));
  });
}
