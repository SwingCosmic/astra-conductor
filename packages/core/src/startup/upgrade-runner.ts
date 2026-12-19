import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import type {
  StartupUpgradeError,
  StartupUpgradePhase,
  StartupUpgradeStatus,
} from "@astra-conductor/contract/common";
import { AppError } from "../errors.js";
import {
  CURRENT_BUSINESS_DATA_VERSION,
  CURRENT_CREDENTIAL_DATA_VERSION,
} from "../providers/identity-migration.js";
import { BusinessDataVersionTooNewError } from "./data-version-store.js";

export interface BackupFileEntry {
  readonly sourcePath: string;
  readonly relativeName: string;
  readonly isSqlite?: boolean;
}

export interface UpgradeProbeResult {
  readonly businessDataVersion: number;
  readonly businessItems: number;
  readonly credentialItems: number;
  readonly backupFiles: readonly BackupFileEntry[];
  readonly needsSilentBusinessStamp?: boolean;
  readonly blocked?: StartupUpgradeError;
}

export interface UpgradeExecutionContext {
  readonly backupDirName?: string;
  readonly backupDirPath?: string;
  readonly reportProgress: (currentLabel: string, delta?: number) => void;
  readonly setLabel: (currentLabel: string) => void;
}

export interface StartupUpgradeStatusEmitter {
  emit(status: StartupUpgradeStatus, immediate?: boolean): void;
}

export interface StartupUpgradePlan<TActivated = unknown> {
  readonly backupsRootDir: string;
  readonly targetBusinessVersion?: number;
  readonly targetCredentialVersion?: number;
  readonly now?: () => Date;
  readonly probe: () => Promise<UpgradeProbeResult>;
  readonly checkpointSqlite?: (dbPath: string) => Promise<void> | void;
  readonly runLocalUpgrade: (ctx: UpgradeExecutionContext) => Promise<void>;
  readonly runBrokerUpgrade?: (ctx: UpgradeExecutionContext) => Promise<void>;
  readonly finalizeBusinessVersion?: () => Promise<void> | void;
  readonly stampSilentBusinessVersion?: () => Promise<void> | void;
  readonly activate: () => Promise<TActivated>;
}

export type StartupUpgradeRunOutcome<TActivated> =
  | { readonly kind: "ready"; readonly upgraded: boolean; readonly activated: TActivated }
  | { readonly kind: "blocked"; readonly status: StartupUpgradeStatus }
  | { readonly kind: "failed"; readonly status: StartupUpgradeStatus };

interface BackupManifestFile {
  readonly relativeName: string;
  readonly sha256: string;
  readonly bytes: number;
}

interface BackupRecord {
  readonly backupDirName: string;
  readonly backupDirPath: string;
  readonly entries: ReadonlyArray<{
    readonly sourcePath: string;
    readonly backupPath: string;
    readonly relativeName: string;
    readonly existed: boolean;
    readonly isSqlite: boolean;
  }>;
}

function formatBackupTimestamp(date: Date): string {
  const pad = (n: number, width = 2) => String(n).padStart(width, "0");
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-` +
    `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

function computeFileHash(filePath: string): { sha256: string; bytes: number } {
  const bytes = readFileSync(filePath);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  return { sha256, bytes: bytes.byteLength };
}

function createBackupDirPath(
  backupsRootDir: string,
  now: Date,
): { name: string; fullPath: string } {
  mkdirSync(backupsRootDir, { recursive: true });
  const base = `provider-identity-v2-${formatBackupTimestamp(now)}`;
  let name = base;
  let fullPath = path.join(backupsRootDir, name);
  let suffix = 1;
  while (existsSync(fullPath)) {
    name = `${base}-${suffix++}`;
    fullPath = path.join(backupsRootDir, name);
  }
  mkdirSync(fullPath, { recursive: true });
  return { name, fullPath };
}

function cleanupSqliteSidecars(dbPath: string): void {
  for (const suffix of ["-wal", "-shm"]) {
    const sidecar = `${dbPath}${suffix}`;
    if (existsSync(sidecar)) {
      try {
        unlinkSync(sidecar);
      } catch {
        // Best-effort cleanup of stale WAL sidecars during restore.
      }
    }
  }
}

export function computeUpgradePercent(
  phase: StartupUpgradePhase,
  completed: number,
  total: number,
): number {
  if (phase === "idle" || phase === "completed") return 100;
  if (phase === "blocked" || phase === "initializing") return 0;
  if (total <= 0) return phase === "activating" ? 100 : 0;
  if (completed >= total) return 100;
  return Math.min(100, Math.max(0, Math.floor((completed * 100) / total)));
}

function sanitizeErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof AppError && error.message.trim()) return error.message.trim();
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  return fallback;
}

export class StartupUpgradeRunner<TActivated = unknown> {
  private readonly targetBusinessVersion: number;
  private readonly targetCredentialVersion: number;
  private readonly now: () => Date;

  constructor(private readonly plan: StartupUpgradePlan<TActivated>) {
    this.targetBusinessVersion =
      plan.targetBusinessVersion ?? CURRENT_BUSINESS_DATA_VERSION;
    this.targetCredentialVersion =
      plan.targetCredentialVersion ?? CURRENT_CREDENTIAL_DATA_VERSION;
    this.now = plan.now ?? (() => new Date());
  }

  private buildStatus(
    phase: StartupUpgradePhase,
    total: number,
    completed: number,
    currentLabel: string,
    extra: {
      backupDir?: string;
      error?: StartupUpgradeError;
    } = {},
  ): StartupUpgradeStatus {
    const clampedTotal = Math.max(0, Math.floor(total));
    const clampedCompleted = Math.min(clampedTotal, Math.max(0, Math.floor(completed)));
    return {
      phase,
      targetBusinessVersion: this.targetBusinessVersion,
      targetCredentialVersion: this.targetCredentialVersion,
      total: clampedTotal,
      completed: clampedCompleted,
      percent: computeUpgradePercent(phase, clampedCompleted, clampedTotal),
      currentLabel,
      ...(extra.backupDir ? { backupDir: extra.backupDir } : {}),
      ...(extra.error ? { error: extra.error } : {}),
    };
  }

  private async createBackup(files: readonly BackupFileEntry[]): Promise<BackupRecord> {
    const { name, fullPath } = createBackupDirPath(this.plan.backupsRootDir, this.now());
    const entries: Array<{
      sourcePath: string;
      backupPath: string;
      relativeName: string;
      existed: boolean;
      isSqlite: boolean;
    }> = [];
    const manifestFiles: BackupManifestFile[] = [];

    for (const file of files) {
      const existed = existsSync(file.sourcePath);
      const backupPath = path.join(fullPath, file.relativeName);
      entries.push({
        sourcePath: file.sourcePath,
        backupPath,
        relativeName: file.relativeName,
        existed,
        isSqlite: Boolean(file.isSqlite),
      });
      if (!existed) continue;
      if (file.isSqlite && this.plan.checkpointSqlite) {
        await this.plan.checkpointSqlite(file.sourcePath);
      }
      mkdirSync(path.dirname(backupPath), { recursive: true });
      copyFileSync(file.sourcePath, backupPath);
      const { sha256, bytes } = computeFileHash(backupPath);
      manifestFiles.push({
        relativeName: file.relativeName,
        sha256,
        bytes,
      });
    }

    const manifest = {
      version: 1,
      createdAt: this.now().toISOString(),
      targetBusinessVersion: this.targetBusinessVersion,
      targetCredentialVersion: this.targetCredentialVersion,
      files: manifestFiles,
    };
    writeFileSync(
      path.join(fullPath, "manifest.json"),
      `${JSON.stringify(manifest, null, 2)}\n`,
      {
        encoding: "utf8",
        mode: 0o600,
      },
    );

    return {
      backupDirName: name,
      backupDirPath: fullPath,
      entries,
    };
  }

  private restoreBackup(backup: BackupRecord): void {
    for (const entry of backup.entries) {
      if (entry.isSqlite) {
        cleanupSqliteSidecars(entry.sourcePath);
      }
      if (entry.existed) {
        mkdirSync(path.dirname(entry.sourcePath), { recursive: true });
        copyFileSync(entry.backupPath, entry.sourcePath);
      } else if (existsSync(entry.sourcePath)) {
        try {
          unlinkSync(entry.sourcePath);
        } catch {
          // Best-effort cleanup of newly created file on rollback.
        }
      }
    }
  }

  async run(
    emitter: StartupUpgradeStatusEmitter,
  ): Promise<StartupUpgradeRunOutcome<TActivated>> {
    emitter.emit(this.buildStatus("initializing", 0, 0, ""), true);

    let probeResult: UpgradeProbeResult;
    try {
      probeResult = await this.plan.probe();
    } catch (error) {
      if (error instanceof BusinessDataVersionTooNewError) {
        const blockedStatus = this.buildStatus(
          "blocked",
          0,
          0,
          "本地数据版本高于当前应用版本",
          {
            error: {
              code: "business-version-too-new",
              message: error.message,
              retryable: false,
            },
          },
        );
        emitter.emit(blockedStatus, true);
        return { kind: "blocked", status: blockedStatus };
      }
      const failedStatus = this.buildStatus("failed", 0, 0, "启动初始化失败", {
        error: {
          code: "startup-init-failed",
          message: sanitizeErrorMessage(error, "启动初始化失败，请重试"),
          retryable: true,
        },
      });
      emitter.emit(failedStatus, true);
      return { kind: "failed", status: failedStatus };
    }

    if (probeResult.blocked) {
      const total = Math.max(0, probeResult.businessItems + probeResult.credentialItems);
      const blockedStatus = this.buildStatus(
        "blocked",
        total,
        0,
        "前置检查未通过，已暂停升级",
        {
          error: probeResult.blocked,
        },
      );
      emitter.emit(blockedStatus, true);
      return { kind: "blocked", status: blockedStatus };
    }

    const total = Math.max(0, probeResult.businessItems + probeResult.credentialItems);

    if (total === 0) {
      try {
        if (
          probeResult.needsSilentBusinessStamp &&
          this.plan.stampSilentBusinessVersion
        ) {
          await this.plan.stampSilentBusinessVersion();
        }
        const activated = await this.plan.activate();
        return { kind: "ready", upgraded: false, activated };
      } catch (error) {
        const failedStatus = this.buildStatus("failed", 0, 0, "启动服务初始化失败", {
          error: {
            code: "startup-init-failed",
            message: sanitizeErrorMessage(error, "服务初始化失败，请重试"),
            retryable: true,
          },
        });
        emitter.emit(failedStatus, true);
        return { kind: "failed", status: failedStatus };
      }
    }

    let backup: BackupRecord | undefined;
    let completed = 0;
    let currentLabel = "正在准备升级前备份…";

    try {
      emitter.emit(this.buildStatus("preparing", total, 0, currentLabel), true);
      if (probeResult.backupFiles.length > 0) {
        backup = await this.createBackup(probeResult.backupFiles);
      }
    } catch (error) {
      const failedStatus = this.buildStatus("failed", total, 0, "创建升级前备份失败", {
        error: {
          code: "migration-failed",
          message: sanitizeErrorMessage(error, "无法创建升级前备份，原数据未改动"),
          retryable: true,
        },
      });
      emitter.emit(failedStatus, true);
      return { kind: "failed", status: failedStatus };
    }

    const ctx: UpgradeExecutionContext = {
      ...(backup
        ? { backupDirName: backup.backupDirName, backupDirPath: backup.backupDirPath }
        : {}),
      reportProgress: (label: string, delta = 1) => {
        currentLabel = label;
        completed = Math.min(total, completed + Math.max(0, delta));
        const immediate = completed === 0 || completed >= total;
        emitter.emit(
          this.buildStatus("upgrading", total, completed, currentLabel, {
            ...(backup ? { backupDir: backup.backupDirName } : {}),
          }),
          immediate,
        );
      },
      setLabel: (label: string) => {
        currentLabel = label;
        emitter.emit(
          this.buildStatus("upgrading", total, completed, currentLabel, {
            ...(backup ? { backupDir: backup.backupDirName } : {}),
          }),
          false,
        );
      },
    };

    emitter.emit(
      this.buildStatus("upgrading", total, 0, "正在升级供应商数据…", {
        ...(backup ? { backupDir: backup.backupDirName } : {}),
      }),
      true,
    );

    try {
      await this.plan.runLocalUpgrade(ctx);
    } catch (error) {
      if (backup) {
        try {
          this.restoreBackup(backup);
        } catch {
          // Preserve original migration failure message even if rollback had secondary issues.
        }
      }
      const failedStatus = this.buildStatus(
        "failed",
        total,
        completed,
        "本地数据升级失败，已回滚",
        {
          ...(backup ? { backupDir: backup.backupDirName } : {}),
          error: {
            code: "migration-failed",
            message: sanitizeErrorMessage(
              error,
              "本地数据升级失败，已自动回滚至备份状态",
            ),
            retryable: true,
          },
        },
      );
      emitter.emit(failedStatus, true);
      return { kind: "failed", status: failedStatus };
    }

    if (this.plan.runBrokerUpgrade) {
      try {
        await this.plan.runBrokerUpgrade(ctx);
      } catch (error) {
        const failedStatus = this.buildStatus(
          "failed",
          total,
          completed,
          "共享凭据升级中断",
          {
            ...(backup ? { backupDir: backup.backupDirName } : {}),
            error: {
              code: "migration-failed",
              message: sanitizeErrorMessage(
                error,
                "共享凭据升级中断，已完成条目已保留，可点击重试继续升级剩余条目",
              ),
              retryable: true,
            },
          },
        );
        emitter.emit(failedStatus, true);
        return { kind: "failed", status: failedStatus };
      }
    }

    try {
      if (this.plan.finalizeBusinessVersion) {
        await this.plan.finalizeBusinessVersion();
      }
      completed = total;
      emitter.emit(
        this.buildStatus("activating", total, total, "正在校验完整性并启动服务…", {
          ...(backup ? { backupDir: backup.backupDirName } : {}),
        }),
        true,
      );
      const activated = await this.plan.activate();
      return { kind: "ready", upgraded: true, activated };
    } catch (error) {
      const failedStatus = this.buildStatus(
        "failed",
        total,
        completed,
        "升级后激活服务失败",
        {
          ...(backup ? { backupDir: backup.backupDirName } : {}),
          error: {
            code: "migration-failed",
            message: sanitizeErrorMessage(error, "数据升级后启动服务失败，请重试"),
            retryable: true,
          },
        },
      );
      emitter.emit(failedStatus, true);
      return { kind: "failed", status: failedStatus };
    }
  }
}
