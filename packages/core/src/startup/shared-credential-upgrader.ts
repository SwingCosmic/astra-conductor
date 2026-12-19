import {
  BrokerError,
  hash,
  type BrokerCredential,
  type CredentialDescription,
  type CredentialPatch,
  type SharedBrokerClient,
} from "@astra-conductor/credentials";
import type { Account, CredentialEnvelope } from "../models.js";
import { AppError } from "../errors.js";
import { findOffering, isLocalKeyAccount } from "../providers/catalog.js";
import {
  compatibleKeyId,
  isCustomProviderId,
} from "../providers/compatible-api-key/descriptor.js";
import {
  CURRENT_CREDENTIAL_DATA_VERSION,
  canonicalizeOfferingId,
  canonicalizeProviderId,
  parseCredentialDataVersion,
} from "../providers/identity-migration.js";
import type { ProviderRegistry } from "../providers/registry.js";
import {
  connectionCredentialContentType,
  decodeSharedCredential,
  encodeSharedCredential,
  isKnownCredentialFormat,
  localKeyContentType,
  recordFormat,
  sharedCredentialContentType,
  sharedCredentialMetadata,
  subscriptionCredentialContentType,
} from "../shared-credential-service.js";

export type BrokerUpgradeClient = Pick<
  SharedBrokerClient,
  "listCredentials" | "getCredential" | "update"
>;

export interface SharedCredentialScopeOptions {
  readonly providers: ProviderRegistry;
  readonly usageOnly: boolean;
  readonly includeCustomProviders?: boolean;
  readonly targetCredentialVersion?: number;
}

export interface SharedCredentialUpgradeProbe {
  readonly allDescriptions: readonly CredentialDescription[];
  readonly recognized: readonly CredentialDescription[];
  readonly upgradeTargets: readonly CredentialDescription[];
  readonly skippedHigherVersionCount: number;
}

export interface BrokerWriteProbeResult {
  readonly writable: boolean;
  readonly reasonCode?: string;
}

const V1_ONLY_METADATA_KEYS = [
  "offeringId",
  "authMethod",
  "maskedIdentifier",
  "identityKey",
  "accountProjectionHash",
  "supportsInference",
] as const;

const NOT_WRITABLE_BROKER_CODES = new Set([
  "forbidden",
  "access-denied",
  "record-access-denied",
  "broker-disconnected",
  "broker-unavailable",
  "broker-request-timeout",
  "broker-pipe-enoent",
  "broker-pipe-econnreset",
  "broker-pipe-econnrefused",
  "broker-pipe-epipe",
  "broker-pipe-eacces",
  "component-not-installed",
  "component-incompatible",
  "controller-unavailable",
  "vault-directory-missing",
  "sharing-not-active",
  "key-cache-unavailable",
  "key-cache-mismatch",
]);

export function isBrokerNotWritableError(error: unknown): boolean {
  if (error instanceof BrokerError) {
    return (
      NOT_WRITABLE_BROKER_CODES.has(error.code) ||
      error.code.startsWith("broker-handshake-")
    );
  }
  return false;
}

export function isRecognizedSharedCredential(
  description: CredentialDescription,
  options: SharedCredentialScopeOptions,
): boolean {
  if (!isKnownCredentialFormat(description)) return false;

  const rawProvider = description.metadata.provider ?? "";
  if (!rawProvider) return false;
  const provider = canonicalizeProviderId(rawProvider);
  const rawOffering = description.metadata.offeringId ?? "";
  const offeringId = rawOffering ? canonicalizeOfferingId(rawOffering) : "";

  if (options.usageOnly) {
    if (description.contentType === localKeyContentType) return false;
    if (description.contentType === connectionCredentialContentType) return false;
    if (isCustomProviderId(provider) || provider === compatibleKeyId) return false;
    if (description.metadata.supportsUsage === "false") return false;

    if (description.contentType === subscriptionCredentialContentType) {
      return (
        description.metadata.supportsUsage === "true" &&
        Boolean(
          options.providers.getUsage(provider) && options.providers.getAccount(provider),
        )
      );
    }

    if (description.contentType === sharedCredentialContentType) {
      const offering = offeringId
        ? options.providers.findOffering(offeringId)
        : undefined;
      if (!offering || offering.provider !== provider) return false;
      if (offering.offering.supportsSubscriptionUsage === false) return false;
      return Boolean(
        options.providers.getUsage(provider) && options.providers.getAccount(provider),
      );
    }

    return false;
  }

  // Non-usageOnly (GraphAgent): recognizes subscriptions, built-in API keys, compatible-api-key, and custom-*.
  if (description.contentType === localKeyContentType) {
    if (isCustomProviderId(provider)) {
      return options.includeCustomProviders !== false;
    }
    return true;
  }
  if (description.contentType === connectionCredentialContentType) {
    return provider === compatibleKeyId;
  }
  if (description.contentType === subscriptionCredentialContentType) {
    return Boolean(options.providers.getAccount(provider));
  }
  if (description.contentType === sharedCredentialContentType) {
    if (isCustomProviderId(provider)) {
      return options.includeCustomProviders !== false;
    }
    if (provider === compatibleKeyId) return true;
    if (description.metadata.authMethod === "api-key") return true;
    const offering = offeringId ? options.providers.findOffering(offeringId) : undefined;
    return Boolean(
      (offering && offering.provider === provider) ||
        options.providers.getAccount(provider),
    );
  }
  return false;
}

export async function probeSharedCredentialsForUpgrade(
  broker: Pick<BrokerUpgradeClient, "listCredentials">,
  options: SharedCredentialScopeOptions,
): Promise<SharedCredentialUpgradeProbe> {
  const targetVersion =
    options.targetCredentialVersion ?? CURRENT_CREDENTIAL_DATA_VERSION;
  const allDescriptions = await broker.listCredentials();
  const recognized: CredentialDescription[] = [];
  const upgradeTargets: CredentialDescription[] = [];
  let skippedHigherVersionCount = 0;

  for (const description of allDescriptions) {
    if (!isRecognizedSharedCredential(description, options)) continue;
    recognized.push(description);

    let dataVersion: number;
    try {
      dataVersion = parseCredentialDataVersion(description.metadata.dataVersion);
    } catch {
      // Unparseable version is treated defensively as non-upgradable here so we don't corrupt unknown data.
      continue;
    }
    if (dataVersion > targetVersion) {
      skippedHigherVersionCount += 1;
      continue;
    }
    if (dataVersion < targetVersion) {
      upgradeTargets.push(description);
    }
  }

  upgradeTargets.sort((a, b) => a.credentialId.localeCompare(b.credentialId));
  return {
    allDescriptions,
    recognized,
    upgradeTargets,
    skippedHigherVersionCount,
  };
}

/**
 * Verifies write/update permission on the shared Broker without mutating any record:
 * opens a lease on a candidate record and releases it immediately with no commit.
 */
export async function probeBrokerWriteAccess(
  broker: BrokerUpgradeClient,
  candidate: CredentialDescription,
): Promise<BrokerWriteProbeResult> {
  const probeOnce = async (revision: string): Promise<void> => {
    await broker.update(candidate.credentialId, revision, async () => ({
      value: undefined,
    }));
  };

  try {
    await probeOnce(candidate.revision);
    return { writable: true };
  } catch (error) {
    if (error instanceof BrokerError && error.code === "stale-revision") {
      try {
        const latest = await broker.getCredential(candidate.credentialId);
        await probeOnce(latest.description.revision);
        return { writable: true };
      } catch (retryError) {
        if (isBrokerNotWritableError(retryError)) {
          return {
            writable: false,
            reasonCode:
              retryError instanceof BrokerError ? retryError.code : "broker-not-writable",
          };
        }
        throw retryError;
      }
    }
    if (isBrokerNotWritableError(error)) {
      return {
        writable: false,
        reasonCode: error instanceof BrokerError ? error.code : "broker-not-writable",
      };
    }
    throw error;
  }
}

function buildCanonicalUpgradePatch(
  record: BrokerCredential,
  providers: ProviderRegistry,
): CredentialPatch {
  const decoded = decodeSharedCredential(record);
  const nextProvider = canonicalizeProviderId(decoded.account.provider);
  const rawOffering = decoded.account.offeringId;
  let nextOffering = rawOffering ? canonicalizeOfferingId(rawOffering) : "";

  if (!nextOffering && record.description.contentType === localKeyContentType) {
    const matching = providers
      .getDescriptor(nextProvider)
      ?.offerings.filter(
        offering =>
          offering.supportsSubscriptionUsage === false &&
          offering.routeConfig &&
          offering.authMethods.some(({ method }) => method === "api-key"),
      );
    if (matching?.length === 1) {
      nextOffering = matching[0]!.id;
    }
  }

  let nextAccount: Account = {
    ...decoded.account,
    provider: nextProvider,
    offeringId: nextOffering,
  };
  let nextCredentials: CredentialEnvelope = {
    ...decoded.credentials,
    provider: nextProvider,
    dataVersion: CURRENT_CREDENTIAL_DATA_VERSION,
  };

  // Determine target format: convert v1 subscription/api-key records to v3 while keeping compatible-api-key at v2.
  const isLocalKey =
    record.description.contentType === localKeyContentType ||
    (record.description.contentType !== connectionCredentialContentType &&
      isLocalKeyAccount(nextAccount));

  if (isLocalKey && !nextCredentials.credentialBindingRevision) {
    const bindingRevision = hash([
      nextAccount.id,
      nextProvider,
      nextCredentials.secrets.apiKey ?? "",
    ]);
    nextCredentials = {
      ...nextCredentials,
      expiresAt: null,
      credentialBindingRevision: bindingRevision,
    };
    nextAccount = {
      ...nextAccount,
      publicMetadata: {
        ...nextAccount.publicMetadata,
        credentialBindingRevision: bindingRevision,
      },
    };
  }

  // Verify offering ownership for subscription v3 records.
  if (
    !isLocalKey &&
    nextProvider !== compatibleKeyId &&
    nextOffering &&
    findOffering(nextOffering)?.provider !== nextProvider
  ) {
    throw new AppError(
      "storage",
      `共享凭据 ${nextAccount.id} 的接入点 ${nextOffering} 与供应商 ${nextProvider} 不匹配`,
    );
  }

  const format = recordFormat(nextAccount, false);
  const payload = encodeSharedCredential(nextAccount, nextCredentials, false);
  const nextRevision = String(BigInt(record.description.revision) + 1n);
  const setMetadata = sharedCredentialMetadata(
    nextAccount,
    providers,
    nextRevision,
    false,
  );

  const removeKeys: string[] = [];
  if (format.payloadFormatVersion === 3) {
    for (const key of V1_ONLY_METADATA_KEYS) {
      if (
        Object.hasOwn(record.description.metadata, key) &&
        !Object.hasOwn(setMetadata, key)
      ) {
        removeKeys.push(key);
      }
    }
  }

  return {
    payload,
    contentType: format.contentType,
    payloadFormatVersion: format.payloadFormatVersion,
    setMetadata,
    ...(removeKeys.length > 0 ? { removeKeys } : {}),
  };
}

export async function upgradeSingleBrokerCredential(
  broker: BrokerUpgradeClient,
  target: CredentialDescription,
  options: {
    readonly providers: ProviderRegistry;
    readonly targetCredentialVersion?: number;
  },
): Promise<{ readonly upgraded: boolean }> {
  const targetVersion =
    options.targetCredentialVersion ?? CURRENT_CREDENTIAL_DATA_VERSION;

  const attempt = async (
    observedRevision: string,
  ): Promise<{ readonly upgraded: boolean }> => {
    const result = await broker.update<{ upgraded: boolean }>(
      target.credentialId,
      observedRevision,
      async record => {
        const currentVersion = parseCredentialDataVersion(
          record.description.metadata.dataVersion,
        );
        if (currentVersion >= targetVersion) {
          return { value: { upgraded: false } };
        }
        const commit = buildCanonicalUpgradePatch(record, options.providers);
        return { value: { upgraded: true }, commit };
      },
    );
    return result.value;
  };

  try {
    return await attempt(target.revision);
  } catch (error) {
    if (error instanceof BrokerError && error.code === "stale-revision") {
      const latest = await broker.getCredential(target.credentialId);
      const latestVersion = parseCredentialDataVersion(
        latest.description.metadata.dataVersion,
      );
      if (latestVersion >= targetVersion) {
        return { upgraded: false };
      }
      return attempt(latest.description.revision);
    }
    throw error;
  }
}

export async function upgradeSharedBrokerCredentials(
  broker: BrokerUpgradeClient,
  targets: readonly CredentialDescription[],
  options: {
    readonly providers: ProviderRegistry;
    readonly targetCredentialVersion?: number;
    readonly onProgress?: (label: string, index: number, total: number) => void;
  },
): Promise<{ readonly upgradedCount: number; readonly skippedCount: number }> {
  let upgradedCount = 0;
  let skippedCount = 0;
  const total = targets.length;

  for (let i = 0; i < total; i++) {
    const target = targets[i]!;
    const result = await upgradeSingleBrokerCredential(broker, target, {
      providers: options.providers,
      targetCredentialVersion: options.targetCredentialVersion,
    });
    if (result.upgraded) upgradedCount += 1;
    else skippedCount += 1;
    options.onProgress?.(`正在升级共享凭据 (${i + 1}/${total})`, i + 1, total);
  }

  return { upgradedCount, skippedCount };
}

/**
 * Used during runtime shared vault activation (`adopt` / `enableShared`):
 * checks whether the newly attached shared vault contains legacy v1 records recognized by this product.
 * If so, verifies write permission (rejecting activation if read-only) and upgrades them to v2 before proceeding.
 */
export async function ensureSharedCredentialsUpgradedOnAttach(
  broker: BrokerUpgradeClient,
  options: SharedCredentialScopeOptions & {
    readonly onProgress?: (label: string, index: number, total: number) => void;
  },
): Promise<{ readonly upgradedCount: number }> {
  const probe = await probeSharedCredentialsForUpgrade(broker, options);
  if (probe.upgradeTargets.length === 0) {
    return { upgradedCount: 0 };
  }
  const writeCheck = await probeBrokerWriteAccess(broker, probe.upgradeTargets[0]!);
  if (!writeCheck.writable) {
    throw new AppError(
      "permission",
      "共享凭据库包含旧版凭据，但当前客户端缺少写入权限，无法接入。请为 Broker 授予可写权限或继续使用内置存储。",
    );
  }
  const result = await upgradeSharedBrokerCredentials(broker, probe.upgradeTargets, {
    providers: options.providers,
    targetCredentialVersion: options.targetCredentialVersion,
    onProgress: options.onProgress,
  });
  return { upgradedCount: result.upgradedCount };
}
