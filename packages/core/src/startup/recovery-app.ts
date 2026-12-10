import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import type { BrokerHost } from "@astra-conductor/credentials/host/windows";
import { AppError } from "../errors.js";
import { CredentialMigrationService } from "../credential-migration-service.js";
import { CredentialMutationGate } from "../credential-mutation-gate.js";
import { SwitchingCredentialService } from "../credential-service.js";
import { CredentialVault } from "../credential-vault.js";
import { unavailableDirectoryPicker } from "../directory-picker.js";
import { MemoryStorage } from "../memory-storage.js";
import type { CredentialCipherPort, StoragePort } from "../ports.js";
import { createProviderContributions } from "../providers/contributions.js";
import { ProviderRegistry } from "../providers/registry.js";
import { CoreServices } from "../services/contracts.js";
import { ServiceRegistry } from "../services/registry.js";
import type { Product } from "../credential-migration-profile.js";
import { createCredentialRoutes, installCommonMiddleware } from "../http/index.js";

export interface StartupRecoveryAppOptions {
  readonly product: Product;
  readonly cacheDirectory: string;
  readonly privateDataDirectory: string;
  readonly storage: StoragePort;
  readonly cipher: CredentialCipherPort;
  readonly host: BrokerHost;
}

export interface StartupRecoveryHandle {
  readonly app: Hono;
  dispose(): Promise<void>;
}

/**
 * Restricted credential-management Hono app mounted only while startup is blocked on
 * `broker-not-writable` on desktop hosts that support returning to private storage.
 */
export function createStartupRecoveryApp(
  options: StartupRecoveryAppOptions,
): StartupRecoveryHandle {
  const unavailable = async (): Promise<never> => {
    throw new AppError("service-unavailable", "启动恢复模式仅支持凭据存储切换");
  };
  const mutations = new CredentialMutationGate();
  const switcher = new SwitchingCredentialService(
    new CredentialVault(options.storage, options.cipher, undefined, mutations),
  );
  const serviceRegistry = new ServiceRegistry()
    .value(CoreServices.storage, new MemoryStorage())
    .value(CoreServices.http, { fetch: unavailable })
    .value(CoreServices.clock, { now: () => new Date() })
    .value(CoreServices.files, { readText: unavailable })
    .value(CoreServices.environment, { homeDirectory: () => "", env: () => undefined })
    .value(CoreServices.callbackServer, { start: unavailable })
    .value(CoreServices.vault, switcher);
  const providers = new ProviderRegistry(createProviderContributions(serviceRegistry));
  const instanceId = randomUUID();

  const migration = new CredentialMigrationService({
    product: options.product,
    cacheDirectory: options.cacheDirectory,
    privateDataDirectory: options.privateDataDirectory,
    storage: options.storage,
    cipher: options.cipher,
    mutations,
    providers,
    host: options.host,
    switcher,
    hasActiveAuth: () => false,
    directoryPicker: unavailableDirectoryPicker,
  });

  const app = new Hono();
  installCommonMiddleware(app);
  const credentialService = {
    currentOperationId: () => migration.operationId,
    getStatus: async () => {
      const contextId = migration.getBackendContext().contextId;
      const status = await migration.getStatus();
      return { ...status, instanceId, contextId };
    },
    returnToPrivate: (acceptRisk: boolean, offlineSnapshotAt?: string) =>
      migration.returnToPrivate(acceptRisk, offlineSnapshotAt),
    switchToPrivate: () => migration.switchToPrivate(),
    retry: () => migration.retry(),
  };

  app.route(
    "/",
    createCredentialRoutes(credentialService, {
      assertContext: (context) => {
        if (
          context.instanceId !== instanceId ||
          context.contextId !== migration.getBackendContext().contextId
        ) {
          throw new AppError("stale-context", "凭据状态已变化，请刷新后重试");
        }
      },
    }),
  );

  return {
    app,
    async dispose() {
      await migration.stop().catch(() => undefined);
      options.storage.close();
      await serviceRegistry.dispose().catch(() => undefined);
    },
  };
}
