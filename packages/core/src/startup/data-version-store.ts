import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { AppError } from "../errors.js";
import { CURRENT_BUSINESS_DATA_VERSION } from "../providers/identity-migration.js";

export const DATA_VERSION_FILENAME = "data-version.json";

export interface DataVersionRecord {
  readonly businessDataVersion: number;
  readonly updatedAt: string;
  readonly pendingPrivateCredentialUpgrade?: boolean;
}

export class BusinessDataVersionTooNewError extends AppError {
  readonly startupErrorCode = "business-version-too-new" as const;

  constructor(
    readonly foundVersion: number,
    readonly supportedVersion: number = CURRENT_BUSINESS_DATA_VERSION,
  ) {
    super(
      "storage",
      `本地数据版本 (${foundVersion}) 高于当前应用版本 (${supportedVersion})，请升级应用后再打开`,
      false,
    );
    this.name = "BusinessDataVersionTooNewError";
  }
}

export function dataVersionFilePath(profileDir: string): string {
  return path.join(profileDir, DATA_VERSION_FILENAME);
}

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

export function readDataVersionFile(profileDir: string): DataVersionRecord | null {
  const filename = dataVersionFilePath(profileDir);
  if (!existsSync(filename)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(filename, "utf8"));
  } catch (error) {
    throw new AppError("storage", "Failed to read data-version.json", false, {
      cause: error,
    });
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new AppError("storage", "Invalid data-version.json payload");
  }
  const record = parsed as Record<string, unknown>;
  if (!isPositiveSafeInteger(record.businessDataVersion)) {
    throw new AppError("storage", "Invalid businessDataVersion in data-version.json");
  }
  if (typeof record.updatedAt !== "string" || !record.updatedAt.trim()) {
    throw new AppError("storage", "Invalid updatedAt in data-version.json");
  }
  if (
    record.pendingPrivateCredentialUpgrade !== undefined &&
    typeof record.pendingPrivateCredentialUpgrade !== "boolean"
  ) {
    throw new AppError(
      "storage",
      "Invalid pendingPrivateCredentialUpgrade in data-version.json",
    );
  }
  return {
    businessDataVersion: record.businessDataVersion,
    updatedAt: record.updatedAt,
    ...(record.pendingPrivateCredentialUpgrade !== undefined
      ? { pendingPrivateCredentialUpgrade: record.pendingPrivateCredentialUpgrade }
      : {}),
  };
}

export function writeDataVersionFile(
  profileDir: string,
  input: {
    businessDataVersion: number;
    updatedAt?: string;
    pendingPrivateCredentialUpgrade?: boolean;
  },
  now: () => Date = () => new Date(),
): DataVersionRecord {
  if (!isPositiveSafeInteger(input.businessDataVersion)) {
    throw new AppError("validation", "businessDataVersion must be a positive integer");
  }
  mkdirSync(profileDir, { recursive: true });
  const filename = dataVersionFilePath(profileDir);
  const record: DataVersionRecord = {
    businessDataVersion: input.businessDataVersion,
    updatedAt: input.updatedAt ?? now().toISOString(),
    ...(input.pendingPrivateCredentialUpgrade
      ? { pendingPrivateCredentialUpgrade: true }
      : {}),
  };
  const staged = `${filename}.${randomUUID()}.tmp`;
  let fd: number | null = null;
  try {
    fd = openSync(staged, "wx", 0o600);
    writeSync(fd, `${JSON.stringify(record, null, 2)}\n`, undefined, "utf8");
    fsyncSync(fd);
    closeSync(fd);
    fd = null;
    renameSync(staged, filename);
    return record;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close cleanup failure.
      }
    }
    if (existsSync(staged)) {
      try {
        unlinkSync(staged);
      } catch {
        // Ignore temp file cleanup failure.
      }
    }
  }
}

export function assertSupportedBusinessDataVersion(
  version: number,
  maxSupportedVersion: number = CURRENT_BUSINESS_DATA_VERSION,
): void {
  if (version > maxSupportedVersion) {
    throw new BusinessDataVersionTooNewError(version, maxSupportedVersion);
  }
}

export function hasPolyQuotaBusinessFiles(profileDir: string): boolean {
  if (!existsSync(profileDir)) return false;
  if (existsSync(path.join(profileDir, "polyquota.db"))) return true;
  return readdirSync(profileDir).some(
    entry => entry.startsWith("shared-business.") && entry.endsWith(".db"),
  );
}

export function hasGraphAgentBusinessFiles(profileDir: string): boolean {
  if (!existsSync(profileDir)) return false;
  return (
    existsSync(path.join(profileDir, "graph-agent.sqlite3")) ||
    existsSync(path.join(profileDir, "private-business.json"))
  );
}

export interface ResolveBusinessDataVersionOptions {
  hasExistingBusinessData: boolean | (() => boolean);
  targetVersion?: number;
  now?: () => Date;
}

export interface ResolvedBusinessDataVersion {
  readonly version: number;
  readonly record: DataVersionRecord | null;
  readonly initialized: boolean;
  readonly pendingPrivateCredentialUpgrade: boolean;
}

export function resolveBusinessDataVersion(
  profileDir: string,
  options: ResolveBusinessDataVersionOptions,
): ResolvedBusinessDataVersion {
  const targetVersion = options.targetVersion ?? CURRENT_BUSINESS_DATA_VERSION;
  const existing = readDataVersionFile(profileDir);
  if (existing) {
    assertSupportedBusinessDataVersion(existing.businessDataVersion, targetVersion);
    return {
      version: existing.businessDataVersion,
      record: existing,
      initialized: false,
      pendingPrivateCredentialUpgrade: Boolean(existing.pendingPrivateCredentialUpgrade),
    };
  }
  const hasLegacyData =
    typeof options.hasExistingBusinessData === "function"
      ? options.hasExistingBusinessData()
      : options.hasExistingBusinessData;
  if (hasLegacyData) {
    return {
      version: 1,
      record: null,
      initialized: false,
      pendingPrivateCredentialUpgrade: false,
    };
  }
  const written = writeDataVersionFile(
    profileDir,
    { businessDataVersion: targetVersion },
    options.now,
  );
  return {
    version: targetVersion,
    record: written,
    initialized: true,
    pendingPrivateCredentialUpgrade: false,
  };
}
