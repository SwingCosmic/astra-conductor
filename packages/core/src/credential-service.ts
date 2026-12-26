import type { Account, CredentialEnvelope } from "./models.js";
import type { CredentialRefreshResult } from "./ports.js";
import { AppError } from "./errors.js";

export type CredentialRefresh = (
  current: CredentialEnvelope,
  account: Account,
) => Promise<CredentialRefreshResult>;

export interface CredentialRefreshOptions {
  canUseCurrent?: (account: Account, envelope: CredentialEnvelope) => boolean;
  requestedByUser?: boolean;
}

/** Semantic credentials API; callers never manage ciphertext or a selected storage backend. */
export interface CredentialService {
  load(accountId: string): Promise<CredentialEnvelope>;
  save(account: Account, envelope: CredentialEnvelope): Promise<void>;
  saveAccount(
    account: Account,
    envelope: CredentialEnvelope,
    expectedRevision?: string,
  ): Promise<void>;
  /** Verify a shared record revision before using an outbound binding. */
  loadCurrent?(accountId: string): Promise<CredentialEnvelope>;
  recordRevision?(accountId: string): string | undefined;
  /** Expiry from an already observed credential for display; never initiates a read. */
  knownExpiry?(accountId: string): string | null | undefined;
  /** Clears cached metadata (and advances private revision) on deletion or lock. */
  invalidate?(accountId: string): void;
  removeShared?(accountId: string, expectedRevision?: string): Promise<void>;
  /** Synchronizes a non-secret account display name into shared broker metadata. */
  setSharedDisplayName?(
    accountId: string,
    displayName: string | null,
  ): Promise<Account | void>;
  /** Shared rotations use the current credential returned with the broker's record lease. */
  refresh?(
    account: Account,
    operation: CredentialRefresh,
    options?: CredentialRefreshOptions,
  ): Promise<CredentialRefreshResult>;
}

/** Keeps provider dependencies stable while the host changes the active backend. */
export class SwitchingCredentialService implements CredentialService {
  private shared?: CredentialService;
  constructor(private readonly privateService: CredentialService) {}
  get isShared(): boolean {
    return this.shared !== undefined;
  }
  useShared(service: CredentialService): void {
    this.shared = service;
  }
  usePrivate(): void {
    this.shared = undefined;
  }
  /** Preserve an explicit shared selection even while its broker cannot be reached. */
  useUnavailable(): void {
    const unavailable = async (): Promise<never> => {
      throw new AppError(
        "service-unavailable",
        "共享凭据暂不可用，请重试连接或明确返回内置存储",
        true,
      );
    };
    this.shared = {
      load: unavailable,
      save: unavailable,
      saveAccount: unavailable,
      refresh: unavailable,
    };
  }
  private get active(): CredentialService {
    return this.shared ?? this.privateService;
  }
  load(accountId: string): Promise<CredentialEnvelope> {
    return this.active.load(accountId);
  }
  save(account: Account, envelope: CredentialEnvelope): Promise<void> {
    return this.active.save(account, envelope);
  }
  saveAccount(
    account: Account,
    envelope: CredentialEnvelope,
    expectedRevision?: string,
  ): Promise<void> {
    return this.active.saveAccount(account, envelope, expectedRevision);
  }
  loadCurrent(accountId: string): Promise<CredentialEnvelope> {
    return this.active.loadCurrent?.(accountId) ?? this.active.load(accountId);
  }
  recordRevision(accountId: string): string | undefined {
    return this.shared
      ? this.shared.recordRevision?.(accountId)
      : this.privateService.recordRevision?.(accountId);
  }
  knownExpiry(accountId: string): string | null | undefined {
    // A shared route is already active during migration readback, before the selection commits.
    return this.shared
      ? (this.shared.knownExpiry?.(accountId) ?? null)
      : this.privateService.knownExpiry?.(accountId);
  }
  invalidate(accountId: string): void {
    this.active.invalidate?.(accountId);
  }
  async removeShared(accountId: string, expectedRevision?: string): Promise<void> {
    if (!this.shared?.removeShared)
      throw new AppError("service-unavailable", "共享凭据后端不可用");
    await this.shared.removeShared(accountId, expectedRevision);
  }
  async setSharedDisplayName(
    accountId: string,
    displayName: string | null,
  ): Promise<Account | void> {
    if (!this.shared?.setSharedDisplayName) return;
    return this.shared.setSharedDisplayName(accountId, displayName);
  }
  async refresh(
    account: Account,
    operation: CredentialRefresh,
    options?: CredentialRefreshOptions,
  ): Promise<CredentialRefreshResult> {
    const active = this.active;
    if (active.refresh) return active.refresh(account, operation, options);
    const result = await operation(await active.load(account.id), account);
    if (result.changed) {
      await active.saveAccount(
        { ...account, credentialState: "available", updatedAt: new Date().toISOString() },
        result.envelope,
      );
    }
    return result;
  }
}
