import {
  BrokerError,
  canonical,
  hash,
  id,
  object,
  parseJson,
  requireValue,
  text,
  unb64,
  type BrokerCredential,
  type CredentialDescription,
  type SharedBrokerClient,
} from "@astra-conductor/credentials";
import type {
  CredentialRefresh,
  CredentialRefreshOptions,
  CredentialService,
} from "./credential-service.js";
import { AppError } from "./errors.js";
import { maskApiKey, preserveCustomDisplayName } from "./masking.js";
import {
  credentialSecretKeys,
  type Account,
  type CredentialEnvelope,
  type PublicMetadata,
} from "./models.js";
import type { CredentialRefreshResult, StoragePort } from "./ports.js";
import { subscriptionUsageEligibility } from "./providers/usage-eligibility.js";
import type { ProviderRegistry } from "./providers/registry.js";
import { isOutsideRefreshWindow } from "./providers/credential-reuse-policy.js";
import { endpointProtocols, protocolFamilies } from "@astra-conductor/contract/common";
import { findOffering, isLocalKeyAccount, providerCatalog } from "./providers/catalog.js";
import {
  compatibleKeyId,
  isCustomProviderId,
} from "./providers/compatible-api-key/descriptor.js";
import {
  CURRENT_CREDENTIAL_DATA_VERSION,
  canonicalizeOfferingId,
  canonicalizeProviderId,
  legacyProviderIdsFor,
  parseCredentialDataVersion,
} from "./providers/identity-migration.js";
import {
  resolveModelRoutes,
  routeRevisionKey,
  familyRevisionKey,
  validateEncryptedRoutes,
} from "./providers/model-routes.js";

export const sharedCredentialContentType =
  "application/vnd.astraconductor.account-credential+json";
export const connectionCredentialContentType =
  "application/vnd.astraconductor.api-key-connection+json";

export const localKeyContentType = "application/vnd.astraconductor.provider-key+json";
export const subscriptionCredentialContentType =
  "application/vnd.astraconductor.subscription-credential+json";
export function recordFormat(account: Account, legacySubscription = false) {
  if (isLocalKeyAccount(account))
    return { contentType: localKeyContentType, payloadFormatVersion: 3 };
  if (
    !legacySubscription &&
    account.provider !== compatibleKeyId &&
    findOffering(account.offeringId)?.provider === account.provider
  )
    return { contentType: subscriptionCredentialContentType, payloadFormatVersion: 3 };
  return account.provider === compatibleKeyId
    ? { contentType: connectionCredentialContentType, payloadFormatVersion: 2 }
    : { contentType: sharedCredentialContentType, payloadFormatVersion: 1 };
}
export function isKnownCredentialFormat(
  description: Pick<CredentialDescription, "contentType" | "payloadFormatVersion">,
): boolean {
  return (
    ([localKeyContentType, subscriptionCredentialContentType].includes(
      description.contentType,
    ) &&
      description.payloadFormatVersion === 3) ||
    (description.contentType === sharedCredentialContentType &&
      description.payloadFormatVersion === 1) ||
    (description.contentType === connectionCredentialContentType &&
      description.payloadFormatVersion === 2)
  );
}

const publicFields = new Set([
  "credentialBindingRevision",
  "customDisplayName",
  "supportsUsage",
  "supportsInference",
  ...endpointProtocols.map(routeRevisionKey),
  ...protocolFamilies.map(familyRevisionKey),
  "workspaceId",
  "userId",
  "planType",
  "product",
  "principalType",
  "principalId",
  "email",
  "githubLogin",
  "githubUserId",
  "githubName",
  "githubEmail",
  "projectId",
  "clientProfile",
  "tier",
  "oauthClient",
  "accountUuid",
  "organizationUuid",
  "organizationName",
  "organizationType",
  "rateLimitTier",
  "subscriptionType",
  "plan",
]);

export function isMinimalAccountProjection(account: Account): boolean {
  return account.credentialProjection === "minimal";
}

export interface SharedAccountCredential {
  account: Account;
  credentials: CredentialEnvelope;
  dataVersion: number;
}

// Only claims used by the provider adapters for authentication, account selection or usage.
export const subscriptionClaims: Readonly<Record<string, readonly string[]>> = {
  codex: ["workspaceId", "planType"],
  "claude-code": ["plan", "oauthClient"],
  antigravity: ["projectId", "tier"],
  "grok-build": ["email", "principalId", "principalType", "userId", "clientProfile"],
  "github-copilot": [],
  "bigmodel-coding-plan": [],
  "zai-coding-plan": [],
  "opencode-go": [],
  // 刷新必须复用授权时的设备标识；clientIdentity 决定是否携带 CLI 指纹。
  "kimi-code-cn": [
    "clientIdentity",
    "deviceId",
    "deviceName",
    "deviceModel",
    "osVersion",
  ],
  "kimi-code-global": [
    "clientIdentity",
    "deviceId",
    "deviceName",
    "deviceModel",
    "osVersion",
  ],
  // 千问管理令牌没有刷新协议；订阅查询沿用授权时的客户端身份选择，设备标识用于审计。
  "aliyun-token-plan-subscription": ["clientIdentity", "deviceId"],
};
function offeringClaims(offeringId: string, metadata: PublicMetadata): PublicMetadata {
  return Object.fromEntries(
    (subscriptionClaims[offeringId] ?? [])
      .filter(key => Object.hasOwn(metadata, key))
      .map(key => [key, metadata[key]]),
  );
}

function boundedText(value: unknown, maximum = 4096): string {
  const result = text(value);
  requireValue(result.length > 0 && result.length <= maximum, "invalid-account-payload");
  return result;
}

function timestamp(value: unknown): string {
  const result = boundedText(value, 64);
  requireValue(Number.isFinite(Date.parse(result)), "invalid-account-payload");
  return result;
}

const LEGACY_API_KEY_PLACEHOLDER = "API Key ••••";

function applySharedDisplayName(
  account: Account,
  metadata: Record<string, string>,
): Account {
  if (!Object.hasOwn(metadata, "displayName")) return account;
  const raw = metadata.displayName;
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  const nextMetadata = { ...account.publicMetadata };
  if (
    trimmed &&
    trimmed.length <= 128 &&
    trimmed !== account.maskedIdentifier &&
    trimmed !== LEGACY_API_KEY_PLACEHOLDER
  ) {
    nextMetadata.customDisplayName = true;
    return { ...account, displayName: trimmed, publicMetadata: nextMetadata };
  }
  delete nextMetadata.customDisplayName;
  return {
    ...account,
    displayName: account.maskedIdentifier,
    publicMetadata: nextMetadata,
  };
}

function sharedDisplayNameMetadata(account: Account): Record<string, string> {
  const display = account.displayName.trim();
  if (
    !display ||
    display.length > 128 ||
    display === account.maskedIdentifier ||
    display === LEGACY_API_KEY_PLACEHOLDER
  ) {
    return {};
  }
  if (account.publicMetadata.customDisplayName === true || isLocalKeyAccount(account)) {
    return { displayName: display };
  }
  return {};
}

function objectWithOptional(
  value: unknown,
  requiredKeys: readonly string[],
  optionalKeys: readonly string[],
): Record<string, unknown> {
  const record = object(value);
  const allowed = new Set([...requiredKeys, ...optionalKeys]);
  requireValue(
    requiredKeys.every(key => Object.hasOwn(record, key)) &&
      Object.keys(record).every(key => allowed.has(key)),
  );
  return record;
}

function resolveSharedDataVersion(
  payloadDataVersion: unknown,
  metadataDataVersion: unknown,
): number {
  requireValue(
    payloadDataVersion === undefined ||
      (typeof payloadDataVersion === "number" &&
        Number.isSafeInteger(payloadDataVersion) &&
        payloadDataVersion >= 1),
    "invalid-credential-data-version",
  );
  requireValue(
    metadataDataVersion === undefined ||
      (typeof metadataDataVersion === "string" && /^[1-9]\d*$/.test(metadataDataVersion)),
    "invalid-credential-data-version",
  );
  let parsedPayload: number;
  let parsedMetadata: number;
  try {
    parsedPayload = parseCredentialDataVersion(payloadDataVersion);
    parsedMetadata = parseCredentialDataVersion(metadataDataVersion);
  } catch {
    throw new BrokerError("invalid-credential-data-version");
  }
  requireValue(parsedPayload === parsedMetadata, "credential-data-version-mismatch");
  return parsedPayload;
}

/** Only validated product fields leave the decoded broker payload. */
export function decodeSharedCredential(record: {
  description: Pick<
    CredentialDescription,
    "credentialId" | "contentType" | "payloadFormatVersion" | "metadata"
  >;
  payload: string;
}): SharedAccountCredential {
  const { description } = record;
  requireValue(isKnownCredentialFormat(description), "unsupported-credential-payload");
  const bytes = unb64(record.payload);
  try {
    if (description.contentType === localKeyContentType) {
      const payload = objectWithOptional(
        parseJson(bytes),
        ["version", "accountId", "providerId", "accountIdentifier", "credential"],
        ["dataVersion"],
      );
      const dataVersion = resolveSharedDataVersion(
        payload.dataVersion,
        description.metadata.dataVersion,
      );
      const accountId = id(payload.accountId),
        provider = id(payload.providerId),
        accountIdentifier = boundedText(payload.accountIdentifier, 256);
      requireValue(
        payload.version === 3 &&
          description.credentialId === accountId &&
          description.metadata.provider === provider,
        "credential-ownership-mismatch",
      );
      const material = objectWithOptional(
        payload.credential,
        ["apiKey", "bindingRevision"],
        ["offeringId"],
      );
      const apiKey = boundedText(material.apiKey, 4096),
        revision = id(material.bindingRevision),
        rawOfferingId = material.offeringId !== undefined ? id(material.offeringId) : "";
      requireValue(
        /^[!-~]+$/.test(apiKey) &&
          !accountIdentifier.includes(apiKey) &&
          !(
            typeof description.metadata.displayName === "string" &&
            description.metadata.displayName.includes(apiKey)
          ),
        "invalid-account-payload",
      );
      // Built-in multi-offering API key providers persist offeringId in credential;
      // legacy records and custom providers omit it and fall back to unambiguous inference.
      const canonicalProvider =
        dataVersion < CURRENT_CREDENTIAL_DATA_VERSION
          ? canonicalizeProviderId(provider)
          : provider;
      const offerings = providerCatalog
        .find(descriptor => descriptor.provider === canonicalProvider)
        ?.offerings.filter(
          offering =>
            offering.supportsSubscriptionUsage === false &&
            offering.routeConfig &&
            offering.authMethods.some(({ method }) => method === "api-key"),
        );
      const canonicalOfferingId =
        rawOfferingId && dataVersion < CURRENT_CREDENTIAL_DATA_VERSION
          ? canonicalizeOfferingId(rawOfferingId)
          : rawOfferingId;
      const offeringId =
        canonicalOfferingId &&
        offerings?.some(offering => offering.id === canonicalOfferingId)
          ? canonicalOfferingId
          : offerings?.length === 1
            ? offerings[0].id
            : "";
      const account: Account = applySharedDisplayName(
        {
          credentialProjection: "minimal",
          id: accountId,
          provider,
          offeringId,
          authMethod: "api-key",
          stableIdentity: accountId,
          displayName: accountIdentifier,
          maskedIdentifier: accountIdentifier,
          enabled: true,
          credentialState: "available",
          publicMetadata: { credentialBindingRevision: revision },
          createdAt: "1970-01-01T00:00:00.000Z",
          updatedAt: "1970-01-01T00:00:00.000Z",
        },
        description.metadata,
      );
      return {
        account,
        dataVersion,
        credentials: {
          version: 1,
          dataVersion,
          accountId,
          provider,
          authMethod: "api-key",
          expiresAt: null,
          secrets: { apiKey },
          credentialBindingRevision: revision,
        },
      };
    }
    if (description.contentType === subscriptionCredentialContentType) {
      const wrapper = objectWithOptional(
        parseJson(bytes),
        ["version", "accountId", "accountIdentifier", "providerId", "credential"],
        ["dataVersion"],
      );
      const dataVersion = resolveSharedDataVersion(
        wrapper.dataVersion,
        description.metadata.dataVersion,
      );
      const accountId = id(wrapper.accountId),
        provider = id(wrapper.providerId),
        accountIdentifier = boundedText(wrapper.accountIdentifier, 4096);
      const raw = object(wrapper.credential, [
        "offeringId",
        "authMethod",
        "stableIdentity",
        "claims",
        "expiresAt",
        "secrets",
      ]);
      const offeringId = id(raw.offeringId),
        authMethod = id(raw.authMethod),
        canonicalProvider =
          dataVersion < CURRENT_CREDENTIAL_DATA_VERSION
            ? canonicalizeProviderId(provider)
            : provider,
        canonicalOffering =
          dataVersion < CURRENT_CREDENTIAL_DATA_VERSION
            ? canonicalizeOfferingId(offeringId)
            : offeringId,
        owner = findOffering(canonicalOffering);
      requireValue(
        wrapper.version === 3 &&
          description.credentialId === accountId &&
          description.metadata.provider === provider &&
          owner?.provider === canonicalProvider &&
          !owner.offering.connectionKind &&
          owner.offering.authMethods.some(m => m.method === authMethod),
        "credential-ownership-mismatch",
      );
      const fields = object(raw.claims);
      requireValue(
        Object.keys(fields).every(k =>
          subscriptionClaims[canonicalOffering]?.includes(k),
        ),
        "invalid-account-payload",
      );
      const publicMetadata: PublicMetadata = {};
      for (const [key, v] of Object.entries(fields)) {
        requireValue(
          v === null ||
            (typeof v === "string" && v.length <= 4096) ||
            typeof v === "boolean" ||
            (typeof v === "number" && Number.isFinite(v)),
          "invalid-account-payload",
        );
        publicMetadata[key] = v;
      }
      const secrets: CredentialEnvelope["secrets"] = {};
      for (const [key, v] of Object.entries(object(raw.secrets))) {
        requireValue(
          (credentialSecretKeys as readonly string[]).includes(key),
          "invalid-account-payload",
        );
        secrets[key as keyof typeof secrets] = boundedText(v, 256 * 1024);
      }
      requireValue(Object.keys(secrets).length > 0, "invalid-account-payload");
      const stableIdentity = boundedText(raw.stableIdentity, 4096);
      for (const secret of Object.values(secrets))
        requireValue(
          typeof secret === "string" &&
            ![
              stableIdentity,
              accountIdentifier,
              description.metadata.displayName,
              ...Object.values(publicMetadata),
            ].some(v => typeof v === "string" && v.includes(secret)),
          "secret-in-account-metadata",
        );
      return {
        account: applySharedDisplayName(
          {
            credentialProjection: "minimal",
            id: accountId,
            provider,
            offeringId,
            authMethod,
            stableIdentity,
            displayName: accountIdentifier,
            maskedIdentifier: accountIdentifier,
            enabled: true,
            credentialState: "available",
            publicMetadata,
            createdAt: "1970-01-01T00:00:00.000Z",
            updatedAt: "1970-01-01T00:00:00.000Z",
          },
          description.metadata,
        ),
        dataVersion,
        credentials: {
          version: 1,
          dataVersion,
          accountId,
          provider,
          authMethod,
          expiresAt: raw.expiresAt === null ? null : timestamp(raw.expiresAt),
          secrets,
        },
      };
    }
    const payload = objectWithOptional(
      parseJson(bytes),
      ["version", "account", "credentials"],
      ["dataVersion"],
    );
    const dataVersion = resolveSharedDataVersion(
      payload.dataVersion,
      description.metadata.dataVersion,
    );
    requireValue(
      payload.version === description.payloadFormatVersion,
      "unsupported-credential-payload",
    );
    const connection = description.contentType === connectionCredentialContentType;
    const source = object(payload.account, [
      "id",
      "provider",
      "offeringId",
      "authMethod",
      "stableIdentity",
      "displayName",
      "maskedIdentifier",
      "enabled",
      "credentialState",
      "publicMetadata",
      "createdAt",
      "updatedAt",
    ]);
    const credential = objectWithOptional(
      payload.credentials,
      [
        "version",
        "accountId",
        "provider",
        "authMethod",
        "expiresAt",
        "secrets",
        ...(connection ? ["modelRoutes"] : []),
      ],
      ["dataVersion"],
    );
    if (credential.dataVersion !== undefined) {
      requireValue(
        typeof credential.dataVersion === "number" &&
          credential.dataVersion === dataVersion,
        "credential-data-version-mismatch",
      );
    }
    const accountId = id(source.id);
    const provider = id(source.provider);
    const offeringId = id(source.offeringId);
    const authMethod = id(source.authMethod);
    requireValue(
      connection === (provider === compatibleKeyId) &&
        (!connection || (offeringId === provider && authMethod === "api-key")),
      "invalid-account-payload",
    );
    requireValue(
      accountId === description.credentialId &&
        credential.version === 1 &&
        credential.accountId === accountId &&
        credential.provider === provider &&
        credential.authMethod === authMethod,
      "credential-ownership-mismatch",
    );
    for (const [key, value] of Object.entries({ provider, offeringId, authMethod })) {
      requireValue(description.metadata[key] === value, "credential-metadata-mismatch");
    }
    requireValue(typeof source.enabled === "boolean", "invalid-account-payload");
    requireValue(
      ["available", "locked", "missing"].includes(text(source.credentialState)),
      "invalid-account-payload",
    );
    const secrets: CredentialEnvelope["secrets"] = {};
    const rawSecrets = object(credential.secrets);
    requireValue(Object.keys(rawSecrets).length > 0, "invalid-account-payload");
    if (connection)
      requireValue(
        Object.keys(rawSecrets).length === 1 &&
          typeof rawSecrets.apiKey === "string" &&
          credential.expiresAt === null,
        "invalid-account-payload",
      );
    for (const [key, value] of Object.entries(rawSecrets)) {
      requireValue(
        (credentialSecretKeys as readonly string[]).includes(key),
        "invalid-account-payload",
      );
      secrets[key as keyof typeof secrets] = boundedText(value, 256 * 1024);
    }
    const secretValues = Object.values(secrets).filter(
      (value): value is string => typeof value === "string",
    );
    const containsSecret = (value: string) =>
      secretValues.some(secret => value.includes(secret));
    const publicMetadata: PublicMetadata = {};
    for (const [key, value] of Object.entries(object(source.publicMetadata))) {
      if (!publicFields.has(key)) continue;
      requireValue(
        value === null ||
          typeof value === "boolean" ||
          (typeof value === "number" && Number.isFinite(value)) ||
          (typeof value === "string" && value.length <= 4096),
        "invalid-account-payload",
      );
      if (typeof value === "string")
        requireValue(!containsSecret(value), "secret-in-account-metadata");
      publicMetadata[key] = value;
    }
    const account: Account = applySharedDisplayName(
      {
        id: accountId,
        provider,
        offeringId,
        authMethod,
        stableIdentity: boundedText(source.stableIdentity),
        displayName: boundedText(source.displayName),
        maskedIdentifier: boundedText(source.maskedIdentifier),
        enabled: source.enabled,
        credentialState: source.credentialState as Account["credentialState"],
        publicMetadata,
        createdAt: timestamp(source.createdAt),
        updatedAt: timestamp(source.updatedAt),
      },
      description.metadata,
    );
    for (const value of [
      account.stableIdentity,
      account.displayName,
      account.maskedIdentifier,
      ...(typeof description.metadata.displayName === "string"
        ? [description.metadata.displayName]
        : []),
    ]) {
      requireValue(!containsSecret(value), "secret-in-account-metadata");
    }
    const credentials: CredentialEnvelope = {
      version: 1,
      dataVersion,
      accountId,
      provider,
      authMethod,
      expiresAt: credential.expiresAt === null ? null : timestamp(credential.expiresAt),
      secrets,
      ...(connection
        ? { modelRoutes: validateEncryptedRoutes(credential.modelRoutes, secrets.apiKey) }
        : {}),
    };
    if (connection) resolveModelRoutes(account, credentials);
    return { account, credentials, dataVersion };
  } finally {
    bytes.fill(0);
  }
}

export function sharedAccountIdentityKey(
  account: Pick<Account, "provider" | "stableIdentity">,
): string {
  return "account-" + hash([account.provider, account.stableIdentity]);
}

export function sharedAccountIdentityKeys(
  account: Pick<Account, "provider" | "stableIdentity">,
): readonly string[] {
  const canonicalProvider = canonicalizeProviderId(account.provider);
  const providers = [canonicalProvider, ...legacyProviderIdsFor(canonicalProvider)];
  if (!providers.includes(account.provider)) {
    providers.unshift(account.provider);
  }
  return [
    ...new Set(
      providers.map(provider => "account-" + hash([provider, account.stableIdentity])),
    ),
  ];
}

// Local enablement, credential status and refresh timestamps are not broker account edits.
function projectionStamp(revision: string, account: Account): string {
  return (
    revision +
    "." +
    hash([
      account.id,
      account.provider,
      account.offeringId,
      account.authMethod,
      account.stableIdentity,
      account.displayName,
      account.maskedIdentifier,
      account.createdAt,
      Object.fromEntries(
        Object.entries(account.publicMetadata).filter(([key]) => publicFields.has(key)),
      ),
    ])
  );
}

function canAddProjectionStamp(metadata: Record<string, string>): boolean {
  return (
    Object.keys(metadata).length <= 64 &&
    Buffer.byteLength(canonical(metadata)) <= 16 * 1024
  );
}

function publicProjection(account: Account): Account {
  return {
    id: account.id,
    provider: account.provider,
    offeringId: account.offeringId,
    authMethod: account.authMethod,
    stableIdentity: account.stableIdentity,
    ...(isMinimalAccountProjection(account)
      ? { credentialProjection: "minimal" as const }
      : {}),
    displayName: account.displayName,
    maskedIdentifier: account.maskedIdentifier,
    enabled: account.enabled,
    credentialState: account.credentialState,
    createdAt: account.createdAt,
    updatedAt: account.updatedAt,
    publicMetadata: Object.fromEntries(
      Object.entries(account.publicMetadata).filter(([key]) => publicFields.has(key)),
    ),
  };
}

export function sharedCredentialMetadata(
  account: Account,
  providers: ProviderRegistry,
  revision = "1",
  legacySubscription = false,
): Record<string, string> {
  const dataVersion = String(CURRENT_CREDENTIAL_DATA_VERSION);
  if (
    recordFormat(account, legacySubscription).contentType ===
    subscriptionCredentialContentType
  )
    return {
      provider: account.provider,
      dataVersion,
      ...supportsUsageMetadata(account, providers),
      ...sharedDisplayNameMetadata(account),
    };
  if (isLocalKeyAccount(account))
    return {
      provider: account.provider,
      dataVersion,
      ...sharedDisplayNameMetadata(account),
    };
  return {
    provider: account.provider,
    dataVersion,
    offeringId: account.offeringId,
    authMethod: account.authMethod,
    maskedIdentifier: account.maskedIdentifier,
    identityKey: sharedAccountIdentityKey(account),
    accountProjectionHash: projectionStamp(revision, account),
    ...credentialPurposeMetadata(account, providers),
  };
}

function supportsUsageMetadata(
  account: Account,
  providers: ProviderRegistry,
): Record<string, string> {
  const status = subscriptionUsageEligibility(account, providers);
  return status === "unknown" ? {} : { supportsUsage: String(status === "eligible") };
}
export function credentialPurposeMetadata(
  account: Account,
  providers: ProviderRegistry,
): Record<string, string> {
  const usage = subscriptionUsageEligibility(account, providers);
  if (usage === "unknown") return {};
  const policy =
    providers.getModelPolicy?.({
      providerId: account.provider,
      offeringId: account.offeringId,
    }) ?? undefined;
  return {
    supportsUsage: usage === "eligible" ? "true" : "false",
    ...(providers.getDescriptor?.(account.provider)?.capabilities.includes("inference") &&
    resolveModelRoutes(account, undefined, undefined, policy).length
      ? { supportsInference: "true" }
      : {}),
  };
}

/** B5 record-level conversion is pure. Unknown payloads and extension metadata round-trip verbatim. */
export function upgradeCredentialMetadata(
  record: BrokerCredential,
  providers: ProviderRegistry,
): BrokerCredential {
  if (
    !isKnownCredentialFormat(record.description) ||
    record.description.payloadFormatVersion === 3
  )
    return record;
  const { account } = decodeSharedCredential(record);
  const derived = credentialPurposeMetadata(account, providers);
  const metadata = { ...derived, ...record.description.metadata };
  return { ...record, description: { ...record.description, metadata } };
}

export function encodeSharedCredential(
  account: Account,
  credentials: CredentialEnvelope,
  legacySubscription = false,
): string {
  const format = recordFormat(account, legacySubscription);
  const dataVersion = CURRENT_CREDENTIAL_DATA_VERSION;
  const dataVersionMetadata = String(dataVersion);
  if (format.contentType === subscriptionCredentialContentType) {
    requireValue(
      credentials.provider === account.provider &&
        credentials.accountId === account.id &&
        credentials.authMethod === account.authMethod &&
        !credentials.modelRoutes,
      "credential-ownership-mismatch",
    );
    const payload = Buffer.from(
      JSON.stringify({
        version: 3,
        dataVersion,
        accountId: account.id,
        providerId: account.provider,
        accountIdentifier: account.maskedIdentifier,
        credential: {
          offeringId: account.offeringId,
          authMethod: account.authMethod,
          stableIdentity: account.stableIdentity,
          claims: offeringClaims(account.offeringId, account.publicMetadata),
          expiresAt: credentials.expiresAt,
          secrets: credentials.secrets,
        },
      }),
      "utf8",
    ).toString("base64url");
    decodeSharedCredential({
      description: {
        ...format,
        credentialId: account.id,
        metadata: { provider: account.provider, dataVersion: dataVersionMetadata },
      },
      payload,
    });
    return payload;
  }
  if (format.contentType === localKeyContentType) {
    requireValue(
      credentials.provider === account.provider &&
        credentials.accountId === account.id &&
        credentials.authMethod === "api-key" &&
        credentials.expiresAt === null &&
        !credentials.modelRoutes &&
        Object.keys(credentials.secrets).length === 1 &&
        credentials.credentialBindingRevision &&
        account.publicMetadata.credentialBindingRevision ===
          credentials.credentialBindingRevision,
      "invalid-account-payload",
    );
    const isBuiltInOffering =
      !isCustomProviderId(account.provider) &&
      findOffering(account.offeringId)?.provider === account.provider;
    const payload = Buffer.from(
      JSON.stringify({
        version: 3,
        dataVersion,
        accountId: account.id,
        providerId: account.provider,
        accountIdentifier: account.maskedIdentifier,
        credential: {
          apiKey: credentials.secrets.apiKey,
          bindingRevision: credentials.credentialBindingRevision,
          ...(isBuiltInOffering ? { offeringId: account.offeringId } : {}),
        },
      }),
      "utf8",
    ).toString("base64url");
    decodeSharedCredential({
      description: {
        ...format,
        credentialId: account.id,
        metadata: { provider: account.provider, dataVersion: dataVersionMetadata },
      },
      payload,
    });
    return payload;
  }
  const { credentialProjection: _localObservation, ...wireAccount } = account;
  const wireCredentials: CredentialEnvelope = { ...credentials, dataVersion };
  const payload = Buffer.from(
    JSON.stringify({
      version: format.payloadFormatVersion,
      dataVersion,
      account: wireAccount,
      credentials: wireCredentials,
    }),
  ).toString("base64url");
  decodeSharedCredential({
    description: {
      credentialId: account.id,
      ...format,
      metadata: {
        provider: account.provider,
        dataVersion: dataVersionMetadata,
        offeringId: account.offeringId,
        authMethod: account.authMethod,
      },
    },
    payload,
  });
  return payload;
}

export interface SharedCredentialOptions {
  storage?: StoragePort;
  providers?: ProviderRegistry;
  usageOnly?: boolean;
  includeCustomProviders?: boolean;
  now?: () => Date;
  /** The supplied storage must belong exclusively to this vault and grant. */
  persistProjectionRevisions?: boolean;
}

interface SharedRecordEntry {
  description: CredentialDescription;
  expiresAt?: string | null;
  credentials?: SharedAccountCredential;
  loading?: Promise<SharedAccountCredential>;
}

/** Each instance belongs to a single broker grant and keeps its envelopes only in backend memory. */
export class SharedCredentialService implements CredentialService {
  private readonly entries = new Map<string, SharedRecordEntry>();
  private readonly projections = new Map<
    string,
    { account: Account; revision: string }
  >();
  private discovering?: Promise<CredentialDescription[]>;
  private generation = 0;
  private disposed = false;

  recordRevision(accountId: string): string | undefined {
    return this.entries.get(accountId)?.description.revision;
  }

  knownExpiry(accountId: string): string | null | undefined {
    return this.entries.get(accountId)?.expiresAt;
  }

  invalidate(accountId: string, revision?: string): void {
    const current = this.recordRevision(accountId);
    if (
      revision !== undefined &&
      current !== undefined &&
      BigInt(revision) <= BigInt(current)
    )
      return;
    this.entries.delete(accountId);
    if (revision === undefined) this.projections.delete(accountId);
  }

  clearCache(): void {
    this.generation++;
    this.entries.clear();
    this.projections.clear();
    this.discovering = undefined;
  }

  dispose(): void {
    this.disposed = true;
    this.clearCache();
  }

  constructor(
    private readonly broker: Pick<
      SharedBrokerClient,
      "getCredential" | "listCredentials" | "createCredential" | "update"
    >,
    private readonly options: SharedCredentialOptions = {},
  ) {}

  private accepts(description: CredentialDescription): boolean {
    if (!isKnownCredentialFormat(description)) return false;
    if (this.options.usageOnly && description.metadata.supportsUsage !== "true")
      return false;
    if (description.contentType === subscriptionCredentialContentType)
      return (
        !!description.metadata.provider &&
        (!this.options.providers ||
          !!this.options.providers.getAccount(description.metadata.provider))
      );
    if (description.contentType === localKeyContentType)
      return (
        !this.options.usageOnly &&
        !!description.metadata.provider &&
        (this.options.includeCustomProviders !== false ||
          !isCustomProviderId(description.metadata.provider))
      );
    const providers = this.options.providers;
    if (!providers) return true;
    const provider = description.metadata.provider ?? "";
    if (!this.options.usageOnly && description.metadata.authMethod === "api-key")
      return true;
    const offering = providers.findOffering(description.metadata.offeringId ?? "");
    return (
      !!offering &&
      offering.provider === provider &&
      offering.offering.authMethods.some(
        method => method.method === description.metadata.authMethod,
      ) &&
      !!providers.getAccount(provider) &&
      (!this.options.usageOnly || !!providers.getUsage(provider))
    );
  }

  private async descriptions(): Promise<CredentialDescription[]> {
    requireValue(!this.disposed, "client-closed");
    const generation = this.generation;
    const pending = (this.discovering ??= this.broker.listCredentials(
      this.options.usageOnly ? { metadataEquals: { supportsUsage: "true" } } : undefined,
    ));
    try {
      const descriptions = await pending;
      requireValue(this.generation === generation, "client-closed");
      return descriptions.filter(description => this.accepts(description));
    } finally {
      if (this.discovering === pending) this.discovering = undefined;
    }
  }

  private observe(description: CredentialDescription): SharedRecordEntry {
    requireValue(!this.disposed, "client-closed");
    const existing = this.entries.get(description.credentialId);
    if (existing && BigInt(existing.description.revision) >= BigInt(description.revision))
      return existing;
    const entry = { description };
    this.entries.set(description.credentialId, entry);
    return entry;
  }

  private async entry(
    accountId: string,
    verifyRevision = false,
  ): Promise<SharedRecordEntry> {
    requireValue(!this.disposed, "client-closed");
    const known = this.entries.get(accountId);
    if (known) {
      if (!verifyRevision) return known;
      try {
        // A forced refresh of a visible account must not enumerate (and decrypt) the whole vault.
        const generation = this.generation;
        const record = await this.broker.getCredential(accountId);
        requireValue(this.generation === generation, "client-closed");
        if (this.entries.get(accountId) !== known) return this.entry(accountId);
        requireValue(
          record.description.credentialId === accountId &&
            this.accepts(record.description),
          "credential-not-available",
        );
        return this.observe(record.description);
      } catch (error) {
        if (
          error instanceof BrokerError &&
          error.code === "forbidden" &&
          this.entries.get(accountId) === known
        )
          this.invalidate(accountId);
        throw error;
      }
    }
    const visible = (await this.descriptions()).find(d => d.credentialId === accountId);
    requireValue(visible, "credential-not-available");
    return this.observe(visible);
  }

  private checkEntry(entry: SharedRecordEntry): void {
    requireValue(!this.disposed, "client-closed");
    requireValue(
      this.entries.get(entry.description.credentialId) === entry,
      "stale-revision",
    );
  }

  private async readPayload(entry: SharedRecordEntry): Promise<SharedAccountCredential> {
    const accountId = entry.description.credentialId;
    const record = await this.broker.getCredential(accountId);
    this.checkEntry(entry);
    requireValue(
      record.description.credentialId === accountId && this.accepts(record.description),
      "credential-not-available",
    );
    requireValue(
      BigInt(record.description.revision) >= BigInt(entry.description.revision),
      "stale-revision",
    );
    const value = decodeSharedCredential(record);
    if (record.description.payloadFormatVersion === 3) {
      const local = this.options.storage?.accounts.get(accountId);
      if (
        local &&
        local.provider === value.account.provider &&
        local.stableIdentity === value.account.stableIdentity
      ) {
        const merged: Account = {
          ...local,
          offeringId: value.account.offeringId || local.offeringId,
          maskedIdentifier: value.account.maskedIdentifier,
          publicMetadata: { ...local.publicMetadata, ...value.account.publicMetadata },
        };
        value.account = applySharedDisplayName(merged, record.description.metadata);
      }
    }
    if (record.description.revision !== entry.description.revision)
      entry.credentials = undefined;
    entry.description = record.description;
    entry.expiresAt = value.credentials.expiresAt;
    this.projections.set(accountId, {
      account: value.account,
      revision: record.description.revision,
    });
    return value;
  }

  private async fetch(entry: SharedRecordEntry): Promise<SharedAccountCredential> {
    const pending = (entry.loading ??= this.readPayload(entry));
    try {
      const value = await pending;
      this.checkEntry(entry);
      return value;
    } finally {
      if (entry.loading === pending) entry.loading = undefined;
    }
  }

  private usable(value: SharedAccountCredential): boolean {
    if (value.credentials.expiresAt === null) return true;
    const policy = this.options.providers?.getAccount(
      value.account.provider,
    )?.canUseCurrentCredentials;
    if (policy) return policy(value.account, value.credentials);
    return isOutsideRefreshWindow(
      value.account.offeringId,
      value.credentials.expiresAt,
      this.options.now?.() ?? new Date(),
      value.account.publicMetadata,
    );
  }

  async readAccount(accountId: string): Promise<SharedAccountCredential> {
    const entry = await this.entry(accountId);
    this.checkEntry(entry);
    if (!entry.credentials || !this.usable(entry.credentials)) {
      entry.credentials = undefined;
      const value = await this.fetch(entry);
      this.checkEntry(entry);
      entry.credentials = value;
    }
    return structuredClone(entry.credentials);
  }

  async listAccounts(descriptions?: CredentialDescription[]): Promise<Account[]> {
    requireValue(!this.disposed, "client-closed");
    const generation = this.generation;
    const visible =
      descriptions?.filter(d => this.accepts(d)) ?? (await this.descriptions());
    const ids = new Set(visible.map(d => d.credentialId));
    for (const id of this.entries.keys()) if (!ids.has(id)) this.invalidate(id);
    for (const id of this.projections.keys())
      if (!ids.has(id)) this.projections.delete(id);
    const accounts: Account[] = [];
    const settings = this.options.persistProjectionRevisions
      ? this.options.storage?.settings
      : undefined;
    const projectionKey = "credentialSharing.accountProjections.v1";
    const stored = settings?.get(projectionKey);
    const saved =
      stored && typeof stored === "object" && !Array.isArray(stored) ? stored : {};
    const verified = new Map<string, string>();
    for (const description of visible) {
      requireValue(this.generation === generation, "client-closed");
      const entry = this.observe(description);
      const { credentialId, revision, metadata } = entry.description;
      const projection = this.projections.get(credentialId);
      let account =
        projection?.account ?? this.options.storage?.accounts.get(credentialId);
      const stamp = account && projectionStamp(revision, account);
      if (
        !account ||
        (projection?.revision !== revision &&
          metadata.accountProjectionHash !== stamp &&
          saved[credentialId] !== stamp)
      ) {
        // Legacy records and a previously unseen projection keep full account metadata inside the payload.
        // Discard the envelope after projecting it; only a business read warms the secret cache.
        account = (await this.fetch(entry)).account;
      } else {
        if (!projection) account = publicProjection(account);
        account = applySharedDisplayName(account, metadata);
        this.projections.set(credentialId, { account, revision });
      }
      if (settings)
        verified.set(credentialId, projectionStamp(entry.description.revision, account));
      accounts.push(structuredClone(account));
    }
    requireValue(this.generation === generation, "client-closed");
    if (
      settings &&
      (verified.size !== Object.keys(saved).length ||
        [...verified].some(([id, stamp]) => saved[id] !== stamp))
    ) {
      settings.save(
        projectionKey,
        Object.fromEntries(verified),
        (this.options.now?.() ?? new Date()).toISOString(),
      );
    }
    return accounts;
  }

  async load(accountId: string): Promise<CredentialEnvelope> {
    return (await this.readAccount(accountId)).credentials;
  }

  async loadCurrent(accountId: string): Promise<CredentialEnvelope> {
    const generation = this.generation;
    let record: BrokerCredential;
    try {
      record = await this.broker.getCredential(accountId);
    } catch (error) {
      this.invalidate(accountId);
      throw error;
    }
    requireValue(this.generation === generation, "client-closed");
    requireValue(
      record.description.credentialId === accountId && this.accepts(record.description),
      "credential-not-available",
    );
    const entry = this.observe(record.description);
    requireValue(
      entry.description.revision === record.description.revision,
      "stale-revision",
    );
    const value = decodeSharedCredential(record);
    entry.credentials = value;
    entry.expiresAt = value.credentials.expiresAt;
    return structuredClone(value.credentials);
  }

  async save(
    account: Account,
    envelope: CredentialEnvelope,
    expectedRevision?: string,
  ): Promise<void> {
    const generation = this.generation;
    const descriptions = await this.descriptions();
    const existing = descriptions.find(item => item.credentialId === account.id);
    if (
      expectedRevision !== undefined &&
      (existing?.revision ?? "new") !== expectedRevision
    )
      throw new AppError("conflict", "连接已被其他客户端修改，请重新读取");
    const legacySubscription = existing?.contentType === sharedCredentialContentType;
    const format = recordFormat(account, legacySubscription);
    const payload = encodeSharedCredential(account, envelope, legacySubscription);
    const revision = existing ? String(BigInt(existing.revision) + 1n) : "1";
    const uniqueKey = sharedAccountIdentityKey(account);
    const metadata: Record<string, string> = this.options.providers
      ? sharedCredentialMetadata(
          account,
          this.options.providers,
          revision,
          legacySubscription,
        )
      : format.payloadFormatVersion === 3
        ? {
            provider: account.provider,
            dataVersion: String(CURRENT_CREDENTIAL_DATA_VERSION),
            ...sharedDisplayNameMetadata(account),
          }
        : {
            provider: account.provider,
            dataVersion: String(CURRENT_CREDENTIAL_DATA_VERSION),
            offeringId: account.offeringId,
            authMethod: account.authMethod,
            maskedIdentifier: account.maskedIdentifier,
            accountProjectionHash: projectionStamp(revision, account),
          };
    if (
      existing &&
      Object.hasOwn(existing.metadata, "displayName") &&
      !Object.hasOwn(metadata, "displayName")
    ) {
      metadata.displayName = "";
    }
    if (existing && !canAddProjectionStamp({ ...existing.metadata, ...metadata }))
      delete metadata.accountProjectionHash;
    let description: CredentialDescription;
    if (existing) {
      const result = await this.broker.update(
        account.id,
        existing.revision,
        async record => {
          requireValue(this.generation === generation, "client-closed");
          const previous = decodeSharedCredential(record).account;
          requireValue(
            previous.provider === account.provider &&
              previous.stableIdentity === account.stableIdentity,
            "credential-ownership-mismatch",
          );
          return { value: undefined, commit: { payload, setMetadata: metadata } };
        },
      );
      requireValue(result.operation.resultRevision, "commit-outcome-unknown");
      description = {
        ...existing,
        revision: result.operation.resultRevision,
        metadata: { ...existing.metadata, ...metadata },
      };
    } else {
      // Older published records have no broker uniqueness key. Check all records
      // for this provider (canonical or legacy) so dual-key deduplication catches un-upgraded records too.
      const canonicalProvider = canonicalizeProviderId(account.provider);
      const candidateKeys = new Set(sharedAccountIdentityKeys(account));
      const allDescriptions = await this.broker.listCredentials();
      for (const item of allDescriptions) {
        if (canonicalizeProviderId(item.metadata.provider ?? "") !== canonicalProvider)
          continue;
        if (item.metadata.identityKey && candidateKeys.has(item.metadata.identityKey)) {
          throw new BrokerError("credential-identity-exists");
        }
        if (!item.metadata.identityKey) {
          const decoded = decodeSharedCredential(
            await this.broker.getCredential(item.credentialId),
          );
          if (
            sharedAccountIdentityKeys(decoded.account).some(key => candidateKeys.has(key))
          ) {
            throw new BrokerError("credential-identity-exists");
          }
        }
      }
      requireValue(this.generation === generation, "client-closed");
      const created = await this.broker.createCredential({
        uniqueKey,
        credentialId: account.id,
        ...format,
        payload,
        metadata:
          format.payloadFormatVersion === 3
            ? metadata
            : { ...metadata, identityKey: uniqueKey },
      });
      description = created.description;
    }
    requireValue(this.generation === generation, "client-closed");
    const entry = this.observe(description);
    if (entry.description.revision !== description.revision) return;
    const projected = publicProjection(account);
    this.projections.set(account.id, {
      account: projected,
      revision: description.revision,
    });
    entry.expiresAt = envelope.expiresAt;
    this.options.storage?.accounts.save(account);
    this.persistProjectionStamp(account.id, description.revision, projected);
  }

  private persistProjectionStamp(
    accountId: string,
    revision: string,
    account: Account,
  ): void {
    if (!this.options.persistProjectionRevisions || !this.options.storage?.settings)
      return;
    const projectionKey = "credentialSharing.accountProjections.v1";
    const stored = this.options.storage.settings.get(projectionKey);
    const saved =
      stored && typeof stored === "object" && !Array.isArray(stored) ? stored : {};
    this.options.storage.settings.save(
      projectionKey,
      { ...saved, [accountId]: projectionStamp(revision, account) },
      (this.options.now?.() ?? new Date()).toISOString(),
    );
  }

  saveAccount(
    account: Account,
    envelope: CredentialEnvelope,
    expectedRevision?: string,
  ): Promise<void> {
    return this.save(account, envelope, expectedRevision);
  }

  async setSharedDisplayName(
    accountId: string,
    displayName: string | null,
  ): Promise<Account | undefined> {
    const generation = this.generation;
    const observed = (await this.descriptions()).find(
      item => item.credentialId === accountId,
    );
    requireValue(observed && this.accepts(observed), "credential-not-available");
    const nextValue = displayName === null ? "" : displayName.trim();
    requireValue(nextValue.length <= 128, "invalid-account-payload");
    const result = await this.broker.update<{
      account: Account;
      setMetadata?: Record<string, string>;
    }>(accountId, observed.revision, async record => {
      requireValue(this.generation === generation, "client-closed");
      requireValue(
        record.description.credentialId === accountId && this.accepts(record.description),
        "credential-not-available",
      );
      const current = decodeSharedCredential(record);
      if (nextValue) {
        const secrets = Object.values(current.credentials.secrets).filter(
          (value): value is string => typeof value === "string" && value.length > 0,
        );
        requireValue(
          !secrets.some(secret => nextValue.includes(secret)),
          "secret-in-account-metadata",
        );
      }
      const recomputedMask =
        current.account.authMethod === "api-key" && current.credentials.secrets.apiKey
          ? maskApiKey(current.credentials.secrets.apiKey)
          : current.account.maskedIdentifier;
      const maskChanged = recomputedMask !== current.account.maskedIdentifier;
      const nameUnchanged =
        Object.hasOwn(record.description.metadata, "displayName") &&
        record.description.metadata.displayName === nextValue;
      const baseAccount = maskChanged
        ? { ...current.account, maskedIdentifier: recomputedMask }
        : current.account;
      const nextMetadata = { ...record.description.metadata, displayName: nextValue };
      const updatedAccount = applySharedDisplayName(baseAccount, nextMetadata);
      if (!maskChanged && nameUnchanged) {
        return { value: { account: updatedAccount } };
      }
      const nextRevision = String(BigInt(record.description.revision) + 1n);
      const setMetadata: Record<string, string> = { displayName: nextValue };
      const payload = maskChanged
        ? encodeSharedCredential(
            updatedAccount,
            current.credentials,
            record.description.contentType === sharedCredentialContentType,
          )
        : undefined;
      if (payload) {
        setMetadata.dataVersion = String(CURRENT_CREDENTIAL_DATA_VERSION);
      }
      if (record.description.payloadFormatVersion !== 3) {
        if (maskChanged) setMetadata.maskedIdentifier = recomputedMask;
        if (
          canAddProjectionStamp({
            ...nextMetadata,
            ...setMetadata,
            accountProjectionHash: projectionStamp(nextRevision, updatedAccount),
          })
        ) {
          setMetadata.accountProjectionHash = projectionStamp(
            nextRevision,
            updatedAccount,
          );
        }
      }
      return {
        value: { account: updatedAccount, setMetadata },
        commit: { ...(payload ? { payload } : {}), setMetadata },
      };
    });
    requireValue(this.generation === generation, "client-closed");
    const projected = publicProjection(result.value.account);
    if (!result.operation.resultRevision) return projected;
    const nextRevision = result.operation.resultRevision;
    const nextDescription: CredentialDescription = {
      ...observed,
      revision: nextRevision,
      metadata: {
        ...observed.metadata,
        ...(result.value.setMetadata ?? { displayName: nextValue }),
      },
    };
    const entry = this.observe(nextDescription);
    if (entry.description.revision !== nextRevision) return projected;
    this.projections.set(accountId, { account: projected, revision: nextRevision });
    if (entry.credentials) {
      entry.credentials = structuredClone({
        ...entry.credentials,
        account: projected,
      });
    }
    this.persistProjectionStamp(accountId, nextRevision, projected);
    return projected;
  }

  async removeShared(accountId: string, expectedRevision?: string): Promise<void> {
    const generation = this.generation;
    const observed = (await this.descriptions()).find(
      item => item.credentialId === accountId,
    );
    requireValue(observed, "credential-not-available");
    if (expectedRevision !== undefined && expectedRevision !== observed.revision)
      throw new AppError("conflict", "账号记录已变更，请重新读取后确认删除");
    await this.broker.update(accountId, observed.revision, async record => {
      requireValue(this.generation === generation, "client-closed");
      requireValue(
        record.description.credentialId === accountId && this.accepts(record.description),
        "credential-not-available",
      );
      return { value: undefined, commit: { delete: true } };
    });
    this.invalidate(accountId);
  }

  async refresh(
    account: Account,
    operation: CredentialRefresh,
    options: CredentialRefreshOptions = {},
  ): Promise<CredentialRefreshResult> {
    const { canUseCurrent } = options;
    if (canUseCurrent) {
      const value = await this.readAccount(account.id);
      if (canUseCurrent(value.account, value.credentials))
        return { envelope: value.credentials, changed: false };
      return this.refreshById(
        account.id,
        (envelope, current) =>
          canUseCurrent(current, envelope)
            ? Promise.resolve({ envelope, changed: false })
            : operation(envelope, current),
        options,
      );
    }
    return this.refreshById(account.id, operation, options);
  }

  async refreshById(
    accountId: string,
    operation: CredentialRefresh,
    options: CredentialRefreshOptions = {},
  ): Promise<CredentialRefreshResult> {
    const generation = this.generation;
    // A manual rotation starts from the broker revision visible when it was requested.
    // A peer rotation already completed before this action is not its result.
    const entry = await this.entry(accountId, options.requestedByUser);
    this.checkEntry(entry);
    const observed = entry.description;
    const revision = observed.revision;
    try {
      const result = await this.broker.update<{
        refreshed: CredentialRefreshResult;
        account: Account;
        dataVersion: number;
        setMetadata?: Record<string, string>;
      }>(accountId, revision, async (record, context) => {
        // A queued lease can outlive a disconnect or a local backend switch.
        requireValue(this.generation === generation, "client-closed");
        this.checkEntry(entry);
        requireValue(
          record.description.credentialId === accountId &&
            this.accepts(record.description),
          "credential-not-available",
        );
        const current = decodeSharedCredential(record);
        const refreshed = await operation(current.credentials, current.account);
        if (context.signal.aborted) throw new BrokerError("lease-expired");
        if (!refreshed.changed) {
          return {
            value: {
              refreshed,
              account: current.account,
              dataVersion: current.dataVersion,
            },
          };
        }
        const updated = {
          ...current.account,
          credentialState: "available" as const,
          updatedAt: (this.options.now?.() ?? new Date()).toISOString(),
        };
        const payload = encodeSharedCredential(
          updated,
          refreshed.envelope,
          record.description.contentType === sharedCredentialContentType,
        );
        const stamp = projectionStamp(String(BigInt(revision) + 1n), updated);
        const setMetadata: Record<string, string> = {
          dataVersion: String(CURRENT_CREDENTIAL_DATA_VERSION),
          ...(record.description.payloadFormatVersion !== 3 &&
          canAddProjectionStamp({
            ...record.description.metadata,
            dataVersion: String(CURRENT_CREDENTIAL_DATA_VERSION),
            accountProjectionHash: stamp,
          })
            ? { accountProjectionHash: stamp }
            : {}),
        };
        return {
          value: {
            refreshed,
            account: updated,
            dataVersion: CURRENT_CREDENTIAL_DATA_VERSION,
            setMetadata,
          },
          commit: { payload, setMetadata },
        };
      });
      requireValue(this.generation === generation, "client-closed");
      const currentRevision = result.operation.resultRevision ?? revision;
      // An event may have removed this grant while the upstream operation was in flight.
      if (this.entries.get(accountId) !== entry) await this.entry(accountId);
      const current = this.observe({
        ...observed,
        revision: currentRevision,
        metadata: {
          ...observed.metadata,
          ...(result.value.setMetadata ?? {}),
        },
      });
      if (current.description.revision !== currentRevision)
        return { envelope: await this.load(accountId), changed: false };
      this.projections.set(accountId, {
        account: result.value.account,
        revision: currentRevision,
      });
      current.expiresAt = result.value.refreshed.envelope.expiresAt;
      // Only an authorized read can warm an envelope for use outside an update lease.
      if (entry.credentials)
        current.credentials = structuredClone({
          credentials: {
            ...result.value.refreshed.envelope,
            dataVersion: result.value.dataVersion,
          },
          account: result.value.account,
          dataVersion: result.value.dataVersion,
        });
      const storage = this.options.storage;
      if (storage) {
        const local = storage.accounts.get(accountId);
        const hasSharedName = Object.hasOwn(current.description.metadata, "displayName");
        const preserved = hasSharedName
          ? {
              displayName: result.value.account.displayName,
              publicMetadata: result.value.account.publicMetadata,
            }
          : preserveCustomDisplayName(
              local,
              result.value.account.displayName,
              result.value.account.publicMetadata,
            );
        storage.accounts.save({
          ...result.value.account,
          ...preserved,
          enabled: local?.enabled ?? result.value.account.enabled,
        });
      }
      return result.value.refreshed;
    } catch (error) {
      if (
        this.generation !== generation ||
        !(error instanceof BrokerError) ||
        error.code !== "stale-revision"
      ) {
        if (this.entries.get(accountId) === entry) this.invalidate(accountId);
        throw error;
      }
      if (this.entries.get(accountId) === entry)
        this.entries.set(accountId, { description: entry.description });
      const latest = await this.readAccount(accountId);
      // A peer may have changed just the display name. Retry the lease once if the
      // actual credentials still cannot serve this request.
      if (
        options.canUseCurrent &&
        !options.canUseCurrent(latest.account, latest.credentials)
      )
        return this.refreshById(accountId, operation);
      return { envelope: latest.credentials, changed: false };
    }
  }
}
