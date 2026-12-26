import type { CredentialService } from "./credential-service.js";
import type { CredentialMutationGate } from "./credential-mutation-gate.js";
import { AppError } from "./errors.js";
import {
  credentialSecretKeys,
  type Account,
  type CredentialEnvelope,
  type EncryptedCredential,
} from "./models.js";
import type { CredentialCipherPort, StoragePort } from "./ports.js";
import {
  CURRENT_CREDENTIAL_DATA_VERSION,
  canonicalizeProviderId,
  parseCredentialDataVersion,
} from "./providers/identity-migration.js";

const secretKeys = new Set<string>(credentialSecretKeys);

function validateEnvelope(account: Account, envelope: CredentialEnvelope): void {
  const providerMatches =
    envelope.provider === account.provider ||
    canonicalizeProviderId(envelope.provider) === account.provider;
  if (
    envelope.version !== 1 ||
    envelope.accountId !== account.id ||
    !providerMatches ||
    envelope.authMethod !== account.authMethod
  ) {
    throw new AppError("secure-storage", "Credential ownership mismatch");
  }
  if (
    envelope.dataVersion !== undefined &&
    (typeof envelope.dataVersion !== "number" ||
      !Number.isSafeInteger(envelope.dataVersion) ||
      envelope.dataVersion < 1)
  ) {
    throw new AppError("validation", "Credential envelope has invalid dataVersion");
  }
  const keys = Object.keys(envelope.secrets);
  const invalid = keys.filter(key => !secretKeys.has(key));
  if (keys.length === 0 || invalid.length) {
    const detail = invalid.length ? `: ${invalid.join(", ")}` : "";
    throw new AppError(
      "validation",
      `Credential envelope contains invalid fields${detail}`,
    );
  }
  for (const value of Object.values(envelope.secrets)) {
    if (value !== undefined && (typeof value !== "string" || value.length === 0)) {
      throw new AppError("validation", "Credential values must be non-empty strings");
    }
  }
}

function parseEnvelope(plaintext: string): CredentialEnvelope {
  try {
    const parsed = JSON.parse(plaintext) as CredentialEnvelope;
    if (!parsed || typeof parsed !== "object" || !parsed.secrets) {
      throw new Error("invalid envelope");
    }
    return parsed;
  } catch (error) {
    throw new AppError("secure-storage", "Credential data is damaged", false, {
      cause: error,
    });
  }
}

export class CredentialVault implements CredentialService {
  private readonly lastDeletedMs = new Map<string, number>();
  private readonly expiries = new Map<string, string | null>();

  constructor(
    private readonly storage: StoragePort,
    private readonly cipher: CredentialCipherPort,
    private readonly now: () => Date = () => new Date(),
    private readonly mutations?: CredentialMutationGate,
  ) {}

  recordRevision(accountId: string): string | undefined {
    const encrypted = this.storage.credentials.get(accountId);
    if (!encrypted) return undefined;
    return `private:${encrypted.updatedAt}`;
  }

  knownExpiry(accountId: string): string | null {
    const account = this.storage.accounts.get(accountId);
    if (
      !account ||
      account.credentialState !== "available" ||
      !this.storage.credentials.get(accountId)
    ) {
      this.expiries.delete(accountId);
      return null;
    }
    return this.expiries.get(accountId) ?? null;
  }

  invalidate(accountId: string): void {
    this.expiries.delete(accountId);
    const existing = this.storage.credentials.get(accountId);
    const existingMs = existing ? Date.parse(existing.updatedAt) : Number.NaN;
    const prevDeleted = this.lastDeletedMs.get(accountId) ?? Number.NEGATIVE_INFINITY;
    const floorMs = Math.max(
      this.now().getTime(),
      Number.isFinite(existingMs) ? existingMs : Number.NEGATIVE_INFINITY,
      prevDeleted,
    );
    this.lastDeletedMs.set(accountId, floorMs);
  }

  private nextCredentialTimestamp(accountId: string): string {
    const existing = this.storage.credentials.get(accountId);
    const existingMs = existing ? Date.parse(existing.updatedAt) : Number.NaN;
    const deletedMs = this.lastDeletedMs.get(accountId);
    let nextMs = this.now().getTime();
    if (Number.isFinite(existingMs) && nextMs <= existingMs) {
      nextMs = existingMs + 1;
    }
    if (deletedMs !== undefined && nextMs <= deletedMs) {
      nextMs = deletedMs + 1;
    }
    return new Date(nextMs).toISOString();
  }

  async seal(
    account: Account,
    envelope: CredentialEnvelope,
    options?: { preserveUpdatedAt?: string },
  ): Promise<EncryptedCredential> {
    this.mutations?.assertWritable();
    validateEnvelope(account, envelope);
    if (!(await this.cipher.isAvailable())) {
      throw new AppError(
        "secure-storage",
        this.cipher.unavailableReason ?? "System credential protection is unavailable",
      );
    }
    const existingDataVersion = parseCredentialDataVersion(envelope.dataVersion);
    const normalized: CredentialEnvelope = {
      ...envelope,
      provider: account.provider,
      dataVersion:
        existingDataVersion > CURRENT_CREDENTIAL_DATA_VERSION
          ? existingDataVersion
          : CURRENT_CREDENTIAL_DATA_VERSION,
    };
    try {
      return {
        accountId: account.id,
        encryptionVersion: 1,
        ciphertext: await this.cipher.encrypt(JSON.stringify(normalized)),
        updatedAt: options?.preserveUpdatedAt ?? this.nextCredentialTimestamp(account.id),
      };
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError("secure-storage", "Credential encryption failed", false, {
        cause: error,
      });
    }
  }

  async save(account: Account, envelope: CredentialEnvelope): Promise<void> {
    const encrypted = await this.seal(account, envelope);
    this.mutations?.assertWritable();
    this.storage.credentials.save(encrypted);
    this.expiries.set(account.id, envelope.expiresAt);
  }

  async saveAccount(
    account: Account,
    envelope: CredentialEnvelope,
    expectedRevision?: string,
  ): Promise<void> {
    const encrypted = await this.seal(account, envelope);
    this.mutations?.assertWritable();
    if (expectedRevision !== undefined) {
      const currentRevision = this.recordRevision(account.id);
      if (expectedRevision === "new") {
        if (currentRevision !== undefined) {
          throw new AppError("conflict", "账号凭据记录已存在");
        }
      } else if (currentRevision !== expectedRevision) {
        throw new AppError("stale-binding", "凭据记录已变更，请重新读取后再试");
      }
    }
    this.storage.transaction(() => {
      this.storage.accounts.save(account);
      this.storage.credentials.save(encrypted);
    });
    this.expiries.set(account.id, envelope.expiresAt);
  }

  async load(accountId: string): Promise<CredentialEnvelope> {
    const account = this.storage.accounts.get(accountId);
    const encrypted = this.storage.credentials.get(accountId);
    if (!account || !encrypted) {
      this.expiries.delete(accountId);
      throw new AppError("secure-storage", "Credential record is missing");
    }
    if (!(await this.cipher.isAvailable())) {
      this.expiries.delete(accountId);
      throw new AppError(
        "secure-storage",
        this.cipher.unavailableReason ?? "System credential protection is unavailable",
      );
    }
    try {
      const decrypted = await this.cipher.decrypt(encrypted.ciphertext);
      const envelope = parseEnvelope(decrypted.plaintext);
      validateEnvelope(account, envelope);
      const dataVersion = parseCredentialDataVersion(envelope.dataVersion);
      const needsUpgrade =
        dataVersion < CURRENT_CREDENTIAL_DATA_VERSION ||
        envelope.provider !== account.provider;
      const resultEnvelope: CredentialEnvelope = needsUpgrade
        ? {
            ...envelope,
            provider: account.provider,
            dataVersion:
              dataVersion > CURRENT_CREDENTIAL_DATA_VERSION
                ? dataVersion
                : CURRENT_CREDENTIAL_DATA_VERSION,
          }
        : envelope;
      if ((decrypted.shouldReEncrypt || needsUpgrade) && !this.mutations?.isFrozen) {
        const replacement = await this.seal(account, resultEnvelope, {
          preserveUpdatedAt: encrypted.updatedAt,
        });
        if (!this.mutations?.isFrozen) this.storage.credentials.save(replacement);
      }
      this.expiries.set(accountId, resultEnvelope.expiresAt);
      return resultEnvelope;
    } catch (error) {
      this.expiries.delete(accountId);
      if (error instanceof AppError) throw error;
      throw new AppError("secure-storage", "Credential decryption failed", false, {
        cause: error,
      });
    }
  }
}
