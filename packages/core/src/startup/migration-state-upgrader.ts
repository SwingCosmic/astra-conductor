import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  canonicalizeProviderId,
  LEGACY_PROVIDER_ID_MAP,
} from "../providers/identity-migration.js";
import type { Product } from "../credential-migration-profile.js";

export interface MigrationStateProbe {
  readonly exists: boolean;
  readonly needsUpgrade: boolean;
}

export interface SharedModeSelection {
  readonly selectedBackend: "private" | "shared";
  readonly vaultDirectory?: string;
  readonly clientId?: string;
}

export function isLegacyRouteSettingKey(
  key: string,
): { oldProvider: string; newProvider: string; nextKey: string } | null {
  const marker = ".routes.";
  const index = key.indexOf(marker);
  if (index <= 0) return null;
  const oldProvider = key.slice(0, index);
  if (!Object.hasOwn(LEGACY_PROVIDER_ID_MAP, oldProvider)) return null;
  const newProvider = LEGACY_PROVIDER_ID_MAP[oldProvider]!;
  return {
    oldProvider,
    newProvider,
    nextKey: `${newProvider}${key.slice(index)}`,
  };
}

export function writeFileAtomically(filename: string, content: string): void {
  mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 });
  const staged = `${filename}.${randomUUID()}.tmp`;
  let fd: number | null = null;
  try {
    fd = openSync(staged, "wx", 0o600);
    writeSync(fd, content, undefined, "utf8");
    fsyncSync(fd);
    closeSync(fd);
    fd = null;
    renameSync(staged, filename);
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close failure.
      }
    }
    if (existsSync(staged)) {
      try {
        unlinkSync(staged);
      } catch {
        // Ignore cleanup failure.
      }
    }
  }
}

export function readSharedModeSelection(
  cacheDirectory: string,
  product: Product,
): SharedModeSelection {
  const file = path.join(cacheDirectory, "migration-state.json");
  if (!existsSync(file)) {
    return { selectedBackend: "private" };
  }
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      parsed.product !== product ||
      parsed.selectedBackend !== "shared"
    ) {
      return { selectedBackend: "private" };
    }
    const binding = parsed.binding as Record<string, unknown> | null | undefined;
    if (
      binding &&
      typeof binding === "object" &&
      typeof binding.vaultDirectory === "string" &&
      typeof binding.clientId === "string"
    ) {
      return {
        selectedBackend: "shared",
        vaultDirectory: binding.vaultDirectory,
        clientId: binding.clientId,
      };
    }
    return { selectedBackend: "shared" };
  } catch {
    return { selectedBackend: "private" };
  }
}

export function probeMigrationStateUpgrade(
  migrationStatePath: string,
): MigrationStateProbe {
  if (!existsSync(migrationStatePath)) {
    return { exists: false, needsUpgrade: false };
  }
  try {
    const parsed = JSON.parse(readFileSync(migrationStatePath, "utf8")) as Record<
      string,
      unknown
    >;
    const binding = parsed?.binding as Record<string, unknown> | null | undefined;
    const accounts = binding?.accounts;
    if (Array.isArray(accounts)) {
      for (const item of accounts) {
        if (
          item &&
          typeof item === "object" &&
          typeof (item as { provider?: unknown }).provider === "string"
        ) {
          const provider = (item as { provider: string }).provider;
          if (canonicalizeProviderId(provider) !== provider) {
            return { exists: true, needsUpgrade: true };
          }
        }
      }
    }
    return { exists: true, needsUpgrade: false };
  } catch {
    return { exists: true, needsUpgrade: false };
  }
}

export function upgradeMigrationStateFile(migrationStatePath: string): boolean {
  if (!existsSync(migrationStatePath)) return false;
  const raw = JSON.parse(readFileSync(migrationStatePath, "utf8")) as Record<
    string,
    unknown
  >;
  const binding = raw?.binding as Record<string, unknown> | null | undefined;
  if (!binding || typeof binding !== "object") return false;

  let changed = false;
  if (Array.isArray(binding.accounts)) {
    for (const item of binding.accounts) {
      if (
        item &&
        typeof item === "object" &&
        typeof (item as { provider?: unknown }).provider === "string"
      ) {
        const entry = item as { provider: string };
        const nextProvider = canonicalizeProviderId(entry.provider);
        if (nextProvider !== entry.provider) {
          entry.provider = nextProvider;
          changed = true;
        }
      }
    }
  }

  if (changed) {
    // Invalidate legacy private snapshot digests so return-to-private re-verifies against canonical records.
    if (Object.hasOwn(binding, "privateSnapshot")) {
      delete binding.privateSnapshot;
    }
    if (Object.hasOwn(binding, "privateBaseline")) {
      delete binding.privateBaseline;
    }
    writeFileAtomically(migrationStatePath, `${JSON.stringify(raw, null, 2)}\n`);
  }
  return changed;
}
