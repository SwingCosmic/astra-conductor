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
  constructor(
    private readonly storage: StoragePort,
    private readonly cipher: CredentialCipherPort,
    private readonly now: () => Date = () => new Date(),
    private readonly mutations?: CredentialMutationGate,
  ) {}

  async seal(
    account: Account,
    envelope: CredentialEnvelope,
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
        updatedAt: this.now().toISOString(),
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
  }

  async saveAccount(account: Account, envelope: CredentialEnvelope): Promise<void> {
    const encrypted = await this.seal(account, envelope);
    this.mutations?.assertWritable();
    this.storage.transaction(() => {
      this.storage.accounts.save(account);
      this.storage.credentials.save(encrypted);
    });
  }

  async load(accountId: string): Promise<CredentialEnvelope> {
    const account = this.storage.accounts.get(accountId);
    const encrypted = this.storage.credentials.get(accountId);
    if (!account || !encrypted) {
      throw new AppError("secure-storage", "Credential record is missing");
    }
    if (!(await this.cipher.isAvailable())) {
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
        const replacement = await this.seal(account, resultEnvelope);
        if (!this.mutations?.isFrozen) this.storage.credentials.save(replacement);
      }
      return resultEnvelope;
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError("secure-storage", "Credential decryption failed", false, {
        cause: error,
      });
    }
  }
}
