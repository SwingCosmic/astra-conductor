import type {
  CredentialManagementStatus,
  CredentialWizardProjection,
} from "@astra-conductor/contract/common";

export type CredentialScope = "refresh" | "component" | "release-auth" | "migration";
export type ActiveWizardKind =
  | "export"
  | "import"
  | "return-private"
  | "revalidate"
  | null;

export interface WizardStepDefinition {
  key: string;
  label: string;
}

export const EXPORT_WIZARD_STEPS: readonly WizardStepDefinition[] = [
  { key: "directory", label: "选择文件夹" },
  { key: "publish", label: "导出并检查" },
  { key: "deliver", label: "保存迁移密钥" },
  { key: "migrate", label: "切换到共享" },
];

export const IMPORT_WIZARD_STEPS: readonly WizardStepDefinition[] = [
  { key: "directory", label: "选择文件夹" },
  { key: "verify", label: "验证迁移密钥" },
  { key: "preview", label: "核对账号清单" },
  { key: "migrate", label: "切换到共享" },
];

export const RETURN_PRIVATE_STEPS: readonly WizardStepDefinition[] = [
  { key: "confirm", label: "确认备份来源" },
  { key: "prepare", label: "写入本地备份" },
  { key: "switch", label: "切回内置并收尾" },
];

const ERROR_CODE_MESSAGES: Record<string, string> = {
  "release-rate-limited": "查询更新频率过高，请稍后重试或使用已下载的离线包。",
  "release-no-compatible-version": "暂未找到适用于当前系统的兼容版本。",
  "release-cache-missing": "未找到已缓存的安装包，请先联网下载。",
  "release-older-than-installed": "当前已安装的版本比可下载版本更新。",
  "release-download-failed": "下载凭据共享服务组件失败，请检查网络连接后重试。",
  "release-integrity-failed": "安装包校验未通过，请重新下载后再试。",
  "unsafe-component-path": "安装包内容异常，无法安全安装。",
  "migration-review-required":
    "部分账号内容在导出后发生了更新，请核对下方清单后确认使用最新内容。",
  "component-incompatible": "当前凭据共享服务版本过旧，请升级到兼容版本后再继续。",
  "component-not-installed": "请先安装兼容的凭据共享服务组件。",
  "authorization-in-progress": "当前有账号正在登录授权，请先完成或取消后再操作。",
  "vault-directory-not-empty":
    "所选文件夹中已有其他文件，请选择空文件夹或已有的共享凭据文件夹。",
  "vault-in-use": "其他应用窗口正在使用此共享文件夹，请稍后关闭并重试。",
  "export-component-upgrade-required":
    "当前凭据共享服务版本不支持重建导出目标，请先更新到较新版本。",
  "export-no-longer-conflicts": "目标文件夹状态已变化，请重新检查。",
  "export-target-conflict": "目标文件夹中已有其他共享凭据库，请在下方确认处理方式。",
  "overlapping-vault-paths": "所选文件夹不能与其他共享凭据文件夹相互包含。",
  "service-exit-unconfirmed": "旧的共享服务尚未完全退出，请稍等片刻后重试。",
  "invalid-migration-key": "迁移密钥不正确，请核对后重新输入。",
  "import-preview-expired": "账号核对结果已过期，请重新输入迁移密钥进行验证。",
  "preview-expired": "账号核对结果已过期，请重新输入迁移密钥进行验证。",
  "private-snapshot-stale": "共享库中的账号已更新，请重新同步本地备份。",
  "sharing-not-active": "该共享文件夹尚未完成首次导出，请先在来源应用完成导出。",
  "private-snapshot-readback-failed": "本地备份完整性检查未通过，请重新准备备份。",
  "key-cache-mismatch": "本机保存的共享密钥无法使用，请重新验证迁移密钥。",
  "shared-sync-unavailable": "暂无法同步共享存储状态，请检查共享服务或目录后重试。",
  "sharing-operation-failed": "操作未能完成，请稍后重试。",
  "desktop-unavailable": "当前环境不支持打开系统文件夹选择器，请直接输入完整路径。",
  "secure-storage": "未能安全保存本机密钥，请重试。",
};

const SERVICE_STATE_LABELS: Record<string, string> = {
  READY: "已连接",
  RUNNING: "运行中",
  STOPPED: "未启动",
  STARTING: "正在启动",
  STOPPING: "正在停止",
  UNAVAILABLE: "暂不可用",
  NOT_CHECKED: "待检查",
  UNKNOWN: "待确认",
};

export const LOCAL_PACKAGE_LABELS: Record<
  CredentialManagementStatus["localPackageState"],
  string
> = {
  missing: "未放置离线安装包",
  ready: "离线安装包已就绪",
  invalid: "离线安装包不完整或不兼容",
  unknown: "尚未检查",
};

export const INSTALLED_STATE_LABELS: Record<
  CredentialManagementStatus["installState"],
  string
> = {
  "not-installed": "未安装",
  installed: "已安装",
  damaged: "安装损坏",
  incompatible: "需要升级",
  unknown: "待确认",
};

export const DOWNLOAD_STATE_LABELS: Record<
  CredentialManagementStatus["downloadState"],
  string
> = {
  available: "有可下载版本",
  cached: "已下载缓存",
  downloading: "正在下载",
  verifying: "正在校验安装包",
  installing: "正在安装组件",
  "not-configured": "当前环境不支持自动下载",
};

export function sanitizePlainText(text: string): string {
  return text
    .replace(/\s*[（(][a-z][a-z0-9_-]{2,}[)）]\s*$/gi, "")
    .replace(/回读校验|回读验签/g, "数据完整性检查")
    .replace(/API\s*level\s*3\.1/gi, "较新兼容版本")
    .replace(/API\s*level\s*3/gi, "兼容版本")
    .replace(/API\s+\d+(?:\.\d+)?/gi, "兼容版本")
    .replace(/component\.json/gi, "安装清单文件")
    .replace(/\bbroker\b/gi, "凭据共享服务")
    .replace(/\bSQLite\b/gi, "本机内置存储")
    .replace(/\bTTL\b/gi, "有效时间")
    .replace(/\bREADY\b/g, "已连接")
    .replace(/\bRUNNING\b/g, "运行中")
    .replace(/\bNOT_CHECKED\b/g, "待检查")
    .replace(/\bUNAVAILABLE\b/g, "暂不可用")
    .trim();
}

export function formatUserError(raw: string | null | undefined): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (Object.hasOwn(ERROR_CODE_MESSAGES, trimmed)) {
    return ERROR_CODE_MESSAGES[trimmed]!;
  }
  const bareCodeMatch = /^[a-z][a-z0-9_-]+$/i.exec(trimmed);
  if (bareCodeMatch) {
    return "操作未能完成，请重试或重新检查状态。";
  }
  return sanitizePlainText(trimmed) || "操作未能完成，请重试。";
}

export function activeBackendLabel(
  backend: CredentialManagementStatus["activeBackend"],
): string {
  switch (backend) {
    case "private":
      return "本机内置存储";
    case "shared":
      return "共享存储";
    default:
      return "暂不可用";
  }
}

export function activeBackendTone(
  backend: CredentialManagementStatus["activeBackend"],
): "success" | "info" | "warning" {
  switch (backend) {
    case "shared":
      return "success";
    case "private":
      return "info";
    default:
      return "warning";
  }
}

export function serviceStateLabel(state: string): string {
  if (!state) return "待检查";
  const upper = state.toUpperCase();
  if (Object.hasOwn(SERVICE_STATE_LABELS, upper)) {
    return SERVICE_STATE_LABELS[upper]!;
  }
  return sanitizePlainText(state) || "待确认";
}

export function formatRevisionCount(revision: string | null | undefined): string {
  if (!revision) return "第 1 次更新";
  const match = /\d+/.exec(revision);
  return match ? `第 ${match[0]} 次更新` : "已同步";
}

export function formatTimestamp(value: string | null | undefined): string {
  if (!value) return "暂无";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function storageStatusTitle(status: CredentialManagementStatus): string {
  switch (status.migrationState) {
    case "private":
      return status.keyCleanupPending || status.sessionCleanupPending
        ? "已切回内置存储 · 旧密钥待清理"
        : "本机内置存储";
    case "export-ready":
      return "已导出，等待切换到共享存储";
    case "import-ready":
      return "已导入，等待切换到共享存储";
    case "shared":
      return status.activeBackend === "shared"
        ? "当前使用共享存储"
        : "已选共享存储 · 当前暂不可用";
    case "private-ready":
      return "本地备份已校验，等待切换";
    default:
      return status.activeBackend === "shared" ? "共享凭据已连接" : "尚未接入共享存储";
  }
}

export function resolveWizardProjection(
  status: CredentialManagementStatus,
): CredentialWizardProjection | null {
  if (status.wizard !== undefined) {
    return status.wizard;
  }
  const state = status.migrationState;
  if (!state) return null;
  const op = status.operation;
  const canRecoverDelivery = status.capabilities?.recoverDelivery?.state === "enabled";

  if (state === "private") {
    if (op?.kind === "export") {
      if (op.failedVaultId || op.stepCode === "resolve-conflict") {
        return {
          flow: "export",
          stepCode: "resolve-conflict",
          stepIndex: 2,
          totalSteps: 4,
          resumable: true,
          requiresAttention: true,
          canCancelOperation: true,
          summary: "目标文件夹中已有其他共享凭据库，等待处理",
        };
      }
      if (op.stepCode === "publish-verify") {
        return {
          flow: "export",
          stepCode: "publish-verify",
          stepIndex: 2,
          totalSteps: 4,
          resumable: true,
          requiresAttention: true,
          canCancelOperation: true,
          summary: "导出尚未完成，可继续检查导出结果",
        };
      }
      return {
        flow: "export",
        stepCode: "select-directory",
        stepIndex: 1,
        totalSteps: 4,
        resumable: true,
        requiresAttention: true,
        canCancelOperation: true,
        summary: "导出尚未完成，可继续确认目标文件夹",
      };
    }
    if (op?.kind === "import") {
      if (status.importPreview) {
        return {
          flow: "import",
          stepCode: "preview-import",
          stepIndex: 3,
          totalSteps: 4,
          resumable: true,
          requiresAttention: true,
          canCancelOperation: true,
          summary: "账号清单已就绪，等待确认导入",
        };
      }
      return {
        flow: "import",
        stepCode: "verify-key",
        stepIndex: 2,
        totalSteps: 4,
        resumable: true,
        requiresAttention: true,
        canCancelOperation: true,
        summary: "导入尚未完成，等待验证迁移密钥",
      };
    }
    if (status.keyCleanupPending || status.sessionCleanupPending) {
      return {
        flow: "return-private",
        stepCode: "cleanup-old-key",
        stepIndex: 3,
        totalSteps: 3,
        resumable: true,
        requiresAttention: true,
        canCancelOperation: false,
        summary: "已切回内置存储，本机旧共享密钥待清理",
      };
    }
    return null;
  }

  if (state === "export-ready") {
    if (op?.kind === "enable-shared") {
      return {
        flow: "export",
        stepCode: "reconcile-switch",
        stepIndex: 4,
        totalSteps: 4,
        resumable: true,
        requiresAttention: true,
        canCancelOperation: false,
        summary: "正在确认上次切换到共享存储是否生效",
      };
    }
    if (!status.deliveryAcknowledged) {
      return {
        flow: "export",
        stepCode: "deliver-key",
        stepIndex: 3,
        totalSteps: 4,
        resumable: true,
        requiresAttention: true,
        canCancelOperation: false,
        summary: "导出已完成，请保存并确认迁移密钥",
      };
    }
    return {
      flow: "export",
      stepCode: "review-migrate",
      stepIndex: 4,
      totalSteps: 4,
      resumable: true,
      requiresAttention: true,
      canCancelOperation: false,
      summary: "导出已完成，等待切换到共享存储",
    };
  }

  if (state === "import-ready") {
    if (op?.kind === "enable-shared") {
      return {
        flow: "import",
        stepCode: "reconcile-switch",
        stepIndex: 4,
        totalSteps: 4,
        resumable: true,
        requiresAttention: true,
        canCancelOperation: false,
        summary: "正在确认上次切换到共享存储是否生效",
      };
    }
    if (!status.rememberedKey) {
      return {
        flow: "revalidate",
        stepCode: "verify-key",
        stepIndex: 2,
        totalSteps: 4,
        resumable: true,
        requiresAttention: true,
        canCancelOperation: false,
        summary: "导入已确认，需重新验证迁移密钥",
      };
    }
    return {
      flow: "import",
      stepCode: "review-migrate",
      stepIndex: 4,
      totalSteps: 4,
      resumable: true,
      requiresAttention: true,
      canCancelOperation: false,
      summary: "导入已确认，等待切换到共享存储",
    };
  }

  if (state === "private-ready") {
    if (op?.kind === "switch-private") {
      return {
        flow: "return-private",
        stepCode: "reconcile-switch",
        stepIndex: 3,
        totalSteps: 3,
        resumable: true,
        requiresAttention: true,
        canCancelOperation: false,
        summary: "正在确认上次切回内置存储是否生效",
      };
    }
    return {
      flow: "return-private",
      stepCode: "switch-private",
      stepIndex: 3,
      totalSteps: 3,
      resumable: true,
      requiresAttention: true,
      canCancelOperation: false,
      summary: "本地备份已检查通过，等待切回内置存储",
    };
  }

  if (op?.kind === "prepare-private") {
    return {
      flow: "return-private",
      stepCode: "prepare-snapshot",
      stepIndex: 2,
      totalSteps: 3,
      resumable: true,
      requiresAttention: true,
      canCancelOperation: false,
      summary: "正在写入本地备份并检查完整性",
    };
  }

  if (
    status.activeBackend === "shared" &&
    !status.deliveryAcknowledged &&
    canRecoverDelivery
  ) {
    return {
      flow: "export",
      stepCode: "deliver-key",
      stepIndex: 3,
      totalSteps: 4,
      resumable: true,
      requiresAttention: true,
      canCancelOperation: false,
      summary: "当前已使用共享存储，迁移密钥尚未确认保存",
    };
  }

  if (status.activeBackend === "unavailable") {
    if (!status.rememberedKey) {
      return {
        flow: "revalidate",
        stepCode: "verify-key",
        stepIndex: 2,
        totalSteps: 4,
        resumable: true,
        requiresAttention: true,
        canCancelOperation: false,
        summary: "共享存储当前暂不可用，需重新验证迁移密钥",
      };
    }
    return {
      flow: null,
      stepCode: null,
      stepIndex: 0,
      totalSteps: 0,
      resumable: false,
      requiresAttention: true,
      canCancelOperation: false,
      summary: "共享存储当前暂不可用，请重试连接",
    };
  }

  return null;
}

export function formatPlainWizardSummary(
  status: CredentialManagementStatus,
  wizard: CredentialWizardProjection | null,
): string {
  if (!wizard) return "";
  if (wizard.summary) {
    return sanitizePlainText(wizard.summary);
  }
  switch (wizard.stepCode) {
    case "resolve-conflict":
      return "目标文件夹中已有其他共享凭据库，等待处理";
    case "deliver-key":
      return "导出已完成，请保存并确认迁移密钥";
    case "review-migrate":
      return "准备就绪，等待切换到共享存储";
    case "reconcile-switch":
      return "正在确认上次切换是否生效";
    case "cleanup-old-key":
      return "已切回内置存储，本机旧共享密钥待清理";
    case "switch-private":
      return "本地备份已就绪，等待切回内置存储";
    case "prepare-snapshot":
      return "正在写入本地备份并检查完整性";
    case "preview-import":
      return "账号清单已就绪，等待确认导入";
    case "verify-key":
      return wizard.flow === "revalidate"
        ? "请重新验证迁移密钥以继续使用共享存储"
        : "导入尚未完成，等待验证迁移密钥";
    default:
      return status.activeBackend === "unavailable"
        ? "共享存储当前暂不可用，请重试连接"
        : "有一项凭据设置流程尚未完成";
  }
}

export function wizardResumeButtonLabel(
  wizard: CredentialWizardProjection | null,
): string {
  if (!wizard || !wizard.resumable) return "重试连接";
  switch (wizard.flow) {
    case "export":
      return "继续导出向导 →";
    case "import":
      return "继续导入向导 →";
    case "return-private":
      return wizard.stepCode === "cleanup-old-key"
        ? "查看旧密钥清理 →"
        : "继续切回内置 →";
    case "revalidate":
      return "重新验证迁移密钥 →";
    default:
      return "继续处理 →";
  }
}

export function actionEnabled(
  status: CredentialManagementStatus | null,
  name: string,
): boolean {
  const action = status?.capabilities?.[name];
  return !action || action.state === "enabled";
}

export function actionDisabledReason(
  status: CredentialManagementStatus | null,
  name: string,
): string {
  const action = status?.capabilities?.[name];
  if (!action || action.state !== "disabled") return "";
  return sanitizePlainText(action.reason);
}
