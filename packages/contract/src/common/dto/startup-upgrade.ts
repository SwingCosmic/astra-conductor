export const startupUpgradePhases = [
  "initializing",
  "idle",
  "blocked",
  "preparing",
  "upgrading",
  "activating",
  "completed",
  "failed",
] as const;

export type StartupUpgradePhase = (typeof startupUpgradePhases)[number];

export type StartupUpgradeErrorCode =
  | "broker-not-writable"
  | "business-version-too-new"
  | "migration-failed"
  | "startup-init-failed"
  | (string & {});

export interface StartupUpgradeError {
  readonly code: StartupUpgradeErrorCode;
  readonly message: string;
  readonly retryable: boolean;
  readonly canSwitchToPrivate?: boolean;
}

export interface StartupUpgradeStatus {
  readonly phase: StartupUpgradePhase;
  readonly targetBusinessVersion: number;
  readonly targetCredentialVersion: number;
  readonly total: number;
  readonly completed: number;
  readonly percent: number;
  readonly currentLabel: string;
  readonly backupDir?: string;
  readonly error?: StartupUpgradeError;
}
