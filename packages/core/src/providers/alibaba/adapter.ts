import { createHash, randomUUID } from "node:crypto";
import { CoreServices } from "../../services/contracts.js";
import type { ServiceResolver } from "../../services/registry.js";
import { AppError } from "../../errors.js";
import { preserveCustomDisplayName } from "../../masking.js";
import type {
  Account,
  CredentialEnvelope,
  PublicMetadata,
  UsageExtra,
  UsageQuota,
  UsageSnapshot,
} from "../../models.js";
import type { ClockPort, StoragePort, UsageProviderAdapter } from "../../ports.js";
import type { AuthTargetContext } from "../../auth/types.js";
import type { UsageAnalyticsCapability } from "../../analytics/types.js";
import type { CredentialService } from "../../credential-service.js";
import { includedQuotas } from "../quota-inclusion.js";
import { maskSegment } from "@omniroute/src/shared/utils/formatting.ts";
import {
  QIANWEN_CLI_IDENTITY,
  QIANWEN_CLI_USER_AGENT,
  pollQianwenDeviceToken,
  readQianwenJwtClaims,
  requestQianwenDeviceCode,
  type QianwenClientPresentation,
  type QianwenDeviceCredentials,
} from "./qianwen-device-flow.js";
import {
  callQianwenFlatApi,
  callQianwenCsDataApi,
  issueQianwenCliAccessToken,
  type QianwenBusinessEnvelope,
  type QianwenCsDataApi,
  type QianwenFlatApiRequest,
} from "./qianwen-management-api.js";
import {
  fetchAliyunPersonalTokenPlanStatus,
  type AliyunPersonalTokenPlanStatus,
  type AliyunPersonalUsage,
  type AliyunTokenPlanCycle,
  type QianwenManagementClient,
} from "./token-plan-status.js";
import { ALIYUN_TOKEN_PLAN_SUBSCRIPTION_DISPLAY_NAME } from "./subscription.js";
import { createQianwenUsageAnalytics } from "./analytics.js";

/**
 * 本应用的真实客户端身份。默认的授权与订阅查询都用它；只有用户显式开启兼容选项
 * （`publicMetadata.clientIdentity === "qianwen-cli"`）的账号才携带官方 CLI 的 User-Agent。
 */
export const ALIBABA_CLIENT_USER_AGENT = "astra-conductor";

/** 稳定设备标识的保存键：官方 CLI 把 `client_id` 作为本机设备标识持久化并复用。 */
const deviceIdSettingKey = "provider.alibaba.deviceId";

/** 订阅状态查询的总预算，同官方 CLI；超时后保留上次快照。 */
const STATUS_TIMEOUT_MS = 35_000;
/** 轮询失败后的最长退避。 */
const MAX_POLL_BACKOFF_MS = 30_000;

const WINDOW_SECONDS: Record<AliyunTokenPlanCycle, number> = {
  weekly: 604_800,
  monthly: 2_592_000,
};
const WINDOW_LABELS: Record<AliyunTokenPlanCycle, string> = {
  weekly: "周 Credits",
  monthly: "月 Credits",
};

export interface AliyunDeviceAuthorization {
  offeringId: string;
  cliIdentity: boolean;
  deviceToken: string;
  verificationUrl: string;
  intervalSec: number;
  expiresAtMs: number;
  codeVerifier: string;
}

export interface AliyunTokenPlanProvisioning {
  authMethod: "device-code";
  offeringId: string;
  stableIdentity: string;
  /** true 表示身份来自真实阿里云/千问账号标识；false 表示退回了访问令牌指纹，不可用于定向重新授权。 */
  hasStableIdentity: boolean;
  displayName: string;
  maskedIdentifier: string;
  publicMetadata: PublicMetadata;
  credentials: Omit<CredentialEnvelope, "accountId">;
}

const FINGERPRINT_FALLBACK_MASKED_IDENTIFIER = "千问账号";

/**
 * 判定已有千问订阅账号是否持有真实稳定账号身份（而非访问令牌指纹降级形态）。
 * 降级账号在首次保存时 `maskedIdentifier` 固定为 `"千问账号"`，不可仅凭指纹或展示名做定向覆盖。
 */
export function hasVerifiedAliyunStableIdentity(
  account: Pick<Account, "stableIdentity" | "maskedIdentifier">,
): boolean {
  if (!account.stableIdentity.startsWith("aliyun-token-plan:")) return false;
  const key = account.stableIdentity.slice("aliyun-token-plan:".length).trim();
  if (!key) return false;
  if (account.maskedIdentifier === FINGERPRINT_FALLBACK_MASKED_IDENTIFIER) return false;
  return true;
}

function fingerprint(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 32);
}

function textMetadata(value: PublicMetadata[string]): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function presentation(cliIdentity: boolean): QianwenClientPresentation {
  return { userAgent: cliIdentity ? QIANWEN_CLI_USER_AGENT : ALIBABA_CLIENT_USER_AGENT };
}

function delay(milliseconds: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const cancelled = () => reject(new AppError("authentication", "千问授权已取消"));
    if (signal?.aborted) return cancelled();
    const onAbort = () => {
      clearTimeout(timeout);
      cancelled();
    };
    const timeout = setTimeout(() => {
      // 轮询会反复等待：正常结束时移除监听，避免在同一个 signal 上堆积 abort 监听器。
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, milliseconds);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function formatTimestamp(milliseconds: number): string {
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(milliseconds));
}

function creditsQuota(
  usage: AliyunPersonalUsage,
  totalCredits: number | null,
): UsageQuota {
  const remainingRatio = Math.min(1, Math.max(0, 1 - usage.usedRatio));
  const total = totalCredits !== null && totalCredits > 0 ? totalCredits : 100;
  // 有档位额度时按真实 Credits 刻度折算已用 / 剩余；否则退回百分比合成刻度。
  const rawAmounts = totalCredits !== null && totalCredits > 0;
  // 千问按小数 Credits 计量，直接用已用比例折算，避免小额用量被取整为零。
  const used = total * usage.usedRatio;
  return {
    key: usage.cycle,
    displayName: WINDOW_LABELS[usage.cycle],
    windowSeconds: WINDOW_SECONDS[usage.cycle],
    used,
    total,
    remaining: total - used,
    remainingPercentage: remainingRatio * 100,
    resetAt:
      usage.resetTimeMs === null ? null : new Date(usage.resetTimeMs).toISOString(),
    unlimited: false,
    rawAmounts,
  };
}

function subscriptionExtras(status: AliyunPersonalTokenPlanStatus): UsageExtra[] {
  if (status.status !== "active") return [];
  const { subscription } = status;
  return [
    {
      key: "subscription-end",
      value: `${formatTimestamp(subscription.endTimeMs)}（剩余 ${subscription.remainingDays} 天）`,
    },
    { key: "auto-renew", value: subscription.autoRenew ? "已开启" : "未开启" },
  ];
}

function toUsageSnapshot(
  status: AliyunPersonalTokenPlanStatus,
  accountId: string,
  fetchedAt: string,
): UsageSnapshot {
  const quotas = status.usage ? [creditsQuota(status.usage, status.totalCredits)] : [];
  const included = includedQuotas(quotas);
  const percentages = included
    .map(quota => quota.remainingPercentage)
    .filter((value): value is number => value !== null);
  return {
    accountId,
    plan: status.tier ?? "",
    overallRemainingPercentage: percentages.length ? Math.min(...percentages) : null,
    groups: [{ key: "default", displayName: null, quotas: included }],
    extras: subscriptionExtras(status),
    extraCredits:
      status.status === "active"
        ? {
            labelKey: "addon-pack",
            kind: "itemized",
            entries: status.addonCredits.map(({ remaining, total }, index) => ({
              key: `pack-${index + 1}`,
              displayName: null,
              expiresAt: null,
              balance: { kind: "credits", remaining, total },
            })),
          }
        : null,
    resetCredits: null,
    fetchedAt,
  };
}

export class AliyunTokenPlanAdapter implements UsageProviderAdapter {
  readonly provider = "alibaba";
  readonly canUseCurrentCredentials: (
    account: Account,
    envelope: CredentialEnvelope,
  ) => boolean;
  readonly analytics: UsageAnalyticsCapability;

  private readonly fetchImpl: typeof fetch;
  private readonly clock: ClockPort;
  /** 控制台网关的二级令牌按管理令牌在内存中缓存，不写入凭据库。 */
  private consoleToken: { key: string; value: Promise<string> } | undefined;

  constructor(
    services: ServiceResolver,
    private readonly storage: StoragePort,
  ) {
    this.fetchImpl = services.get(CoreServices.http).fetch;
    this.clock = services.get(CoreServices.clock);
    // 协议没有刷新令牌：管理令牌到期后只能重新授权，没有刷新协议的账号不提供刷新能力。
    this.canUseCurrentCredentials = (_account, envelope) =>
      envelope.expiresAt !== null &&
      Date.parse(envelope.expiresAt) > this.clock.now().getTime();
    this.analytics = createQianwenUsageAnalytics({
      fetchImpl: this.fetchImpl,
      clock: this.clock,
      defaultUserAgent: ALIBABA_CLIENT_USER_AGENT,
      validateAccessToken: envelope => this.usableAccessToken(envelope),
    });
  }

  /** 清空内存缓存的控制台二级令牌（定向重新授权或凭据替换后调用）。 */
  clearConsoleToken(): void {
    this.consoleToken = undefined;
  }

  /** 稳定设备标识：首次生成并保存在本机设置，之后的授权复用同一标识。 */
  private deviceId(): string {
    const existing = this.storage.settings.get(deviceIdSettingKey);
    let deviceId = typeof existing === "string" ? existing.trim() : "";
    if (!deviceId) {
      deviceId = randomUUID();
      this.storage.settings.save(
        deviceIdSettingKey,
        deviceId,
        this.clock.now().toISOString(),
      );
    }
    return deviceId;
  }

  async requestDeviceAuthorization(
    offeringId: string,
    cliIdentity: boolean,
  ): Promise<AliyunDeviceAuthorization> {
    const authorization = await requestQianwenDeviceCode(
      this.deviceId(),
      this.fetchImpl,
      presentation(cliIdentity),
    );
    return {
      offeringId,
      cliIdentity,
      ...authorization,
      expiresAtMs: this.clock.now().getTime() + authorization.expiresIn * 1000,
    };
  }

  async finishDeviceAuthorization(
    authorization: AliyunDeviceAuthorization,
    signal?: AbortSignal,
  ): Promise<AliyunTokenPlanProvisioning> {
    const deviceId = this.deviceId();
    const clientPresentation = presentation(authorization.cliIdentity);
    let intervalMs = authorization.intervalSec * 1000;
    let failures = 0;
    while (this.clock.now().getTime() < authorization.expiresAtMs) {
      if (signal?.aborted) throw new AppError("authentication", "千问授权已取消");
      let polled: Awaited<ReturnType<typeof pollQianwenDeviceToken>>;
      try {
        polled = await pollQianwenDeviceToken(
          authorization,
          deviceId,
          this.fetchImpl,
          clientPresentation,
        );
      } catch (error) {
        if (signal?.aborted) throw new AppError("authentication", "千问授权已取消");
        // 轮询期间的瞬时失败按指数退避重试，直至授权超时；上游正文不进入公开错误。
        await delay(
          Math.min(intervalMs * 2 ** Math.min(failures, 3), MAX_POLL_BACKOFF_MS),
          signal,
        );
        failures += 1;
        continue;
      }
      failures = 0;
      if (polled.status === "complete") {
        return this.fromCredentials(polled.credentials, authorization, deviceId);
      }
      if (polled.status === "access_denied") {
        throw new AppError("authentication", "千问授权已被拒绝");
      }
      if (polled.status === "expired_token") {
        throw new AppError("authentication", "千问设备授权已超时，请重新发起");
      }
      if (polled.status === "slow_down") intervalMs += 5_000;
      await delay(intervalMs, signal);
    }
    throw new AppError("authentication", "千问设备授权已超时，请重新发起");
  }

  private fromCredentials(
    credentials: QianwenDeviceCredentials,
    session: AliyunDeviceAuthorization,
    deviceId: string,
  ): AliyunTokenPlanProvisioning {
    if (credentials.expiresAtMs === null) {
      throw new AppError("upstream", "千问授权返回的有效期无法识别，请重新接入", true);
    }
    const claims = readQianwenJwtClaims(credentials.accessToken);
    // 稳定身份取阿里云账号标识；缺失时退回访问令牌指纹（跨重新授权不稳定，属降级形态）。
    const subject =
      credentials.user.aliyunId ?? credentials.user.id ?? claims?.aliyunId ?? claims?.sub;
    const identityKey = subject || fingerprint(credentials.accessToken);
    const publicMetadata: PublicMetadata = {
      deviceId,
      ...(session.cliIdentity ? { clientIdentity: QIANWEN_CLI_IDENTITY } : {}),
    };
    return {
      authMethod: "device-code",
      offeringId: session.offeringId,
      stableIdentity: `aliyun-token-plan:${identityKey}`,
      hasStableIdentity: Boolean(subject),
      displayName: ALIYUN_TOKEN_PLAN_SUBSCRIPTION_DISPLAY_NAME,
      maskedIdentifier: subject
        ? maskSegment(subject, 2, 2)
        : FINGERPRINT_FALLBACK_MASKED_IDENTIFIER,
      publicMetadata,
      credentials: {
        version: 1,
        provider: "alibaba",
        authMethod: "device-code",
        expiresAt: new Date(credentials.expiresAtMs).toISOString(),
        secrets: { accessToken: credentials.accessToken },
      },
    };
  }

  /** 管理令牌缺失或已过期时直接判定，不带着失效令牌联网。 */
  usableAccessToken(envelope: CredentialEnvelope): string {
    const accessToken = envelope.secrets.accessToken;
    if (!accessToken)
      throw new AppError("authentication", "千问登录凭据不可用，请重新接入");
    const expiresAt = Date.parse(envelope.expiresAt ?? "");
    if (!(expiresAt > this.clock.now().getTime())) {
      throw new AppError("authentication", "千问登录已过期，请重新接入");
    }
    return accessToken;
  }

  private async consoleAccessToken(
    accessToken: string,
    clientPresentation: QianwenClientPresentation,
    signal?: AbortSignal,
  ): Promise<string> {
    const key = createHash("sha256").update(accessToken).digest("hex");
    if (this.consoleToken?.key !== key) {
      const value = issueQianwenCliAccessToken(
        accessToken,
        this.fetchImpl,
        clientPresentation,
        signal,
      );
      this.consoleToken = { key, value };
      // 签发失败不缓存，下一次查询重新签发。
      void value.catch(() => {
        if (this.consoleToken?.value === value) this.consoleToken = undefined;
      });
    }
    return this.consoleToken.value;
  }

  private managementClient(
    accessToken: string,
    cliIdentity: boolean,
    signal?: AbortSignal,
  ): QianwenManagementClient {
    const clientPresentation = presentation(cliIdentity);
    const callFlatApi = (request: QianwenFlatApiRequest, callSignal?: AbortSignal) =>
      callQianwenFlatApi(
        { ...request, accessToken },
        this.fetchImpl,
        clientPresentation,
        callSignal ?? signal,
      );
    const callCsDataApi = async (
      request: { api: QianwenCsDataApi; data?: Readonly<Record<string, unknown>> },
      callSignal?: AbortSignal,
    ): Promise<QianwenBusinessEnvelope> => {
      const attempt = async () =>
        callQianwenCsDataApi(
          {
            ...request,
            cliAccessToken: await this.consoleAccessToken(
              accessToken,
              clientPresentation,
              callSignal ?? signal,
            ),
          },
          this.fetchImpl,
          clientPresentation,
          callSignal ?? signal,
        );
      try {
        return await attempt();
      } catch (error) {
        // 二级令牌被网关拒绝：重新签发一次再重试，仍失败则如实报告（同官方 CLI）。
        const key = createHash("sha256").update(accessToken).digest("hex");
        if (
          !(error instanceof AppError) ||
          error.code !== "authentication" ||
          this.consoleToken?.key !== key
        ) {
          throw error;
        }
        this.consoleToken = undefined;
        return attempt();
      }
    };
    return { callFlatApi, callCsDataApi };
  }

  async fetchUsage(
    account: Account,
    envelope: CredentialEnvelope,
  ): Promise<UsageSnapshot> {
    const accessToken = this.usableAccessToken(envelope);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), STATUS_TIMEOUT_MS);
    timer.unref?.();
    try {
      const status = await fetchAliyunPersonalTokenPlanStatus(
        this.managementClient(
          accessToken,
          account.publicMetadata.clientIdentity === QIANWEN_CLI_IDENTITY,
          controller.signal,
        ),
        { nowMs: this.clock.now().getTime(), signal: controller.signal },
      );
      return toUsageSnapshot(status, account.id, this.clock.now().toISOString());
    } finally {
      clearTimeout(timer);
    }
  }
}

export class AliyunTokenPlanProvisioner {
  constructor(
    private readonly storage: StoragePort,
    private readonly vault: CredentialService,
    private readonly now: () => Date = () => new Date(),
    private readonly createId: () => string = randomUUID,
  ) {}

  async save(input: AliyunTokenPlanProvisioning): Promise<Account> {
    const timestamp = this.now().toISOString();
    const existing = this.storage.accounts.findByStableIdentity(
      "alibaba",
      input.stableIdentity,
    );
    const preserved = preserveCustomDisplayName(
      existing,
      input.displayName,
      input.publicMetadata,
    );
    const account: Account = {
      id: existing?.id ?? this.createId(),
      provider: "alibaba",
      offeringId: input.offeringId,
      authMethod: input.authMethod,
      stableIdentity: input.stableIdentity,
      displayName: preserved.displayName,
      maskedIdentifier: input.maskedIdentifier,
      enabled: existing?.enabled ?? true,
      credentialState: "available",
      publicMetadata: preserved.publicMetadata,
      createdAt: existing?.createdAt ?? timestamp,
      updatedAt: timestamp,
    };
    await this.vault.saveAccount(account, {
      ...input.credentials,
      accountId: account.id,
    });
    return account;
  }

  /**
   * 定向重新授权写前核验与提交：
   * - 进入目标账号串行队列（若协调层注入 `commitInQueue`，复用上下文/可见性/写权限/修订复核）；
   * - 要求目标账号与新凭据双方都具备真实稳定身份（拒绝令牌指纹降级）且完全一致；
   * - 保留原 `id`、`createdAt`、`customDisplayName` 与 `enabled` 状态，按预期记录修订提交凭据。
   */
  async saveTargetedReauthorize(
    input: AliyunTokenPlanProvisioning,
    target: AuthTargetContext,
  ): Promise<Account> {
    const commitAccount = async (
      currentAccount: Account,
      expectedCredentialRevision: string,
    ): Promise<Account> => {
      if (
        currentAccount.id !== target.accountId ||
        currentAccount.provider !== "alibaba" ||
        currentAccount.offeringId !== input.offeringId ||
        currentAccount.authMethod !== input.authMethod
      ) {
        throw new AppError("stale-binding", "目标账号信息已变更，请重新读取后再试");
      }
      if (!hasVerifiedAliyunStableIdentity(currentAccount)) {
        throw new AppError(
          "validation",
          "目标账号缺少可核验的稳定身份标识，无法定向重新授权，请移除后重新接入",
        );
      }
      if (!input.hasStableIdentity) {
        throw new AppError(
          "validation",
          "本次授权未返回可核验的稳定账号身份，已保留原账号不变",
        );
      }
      if (currentAccount.stableIdentity !== target.stableIdentity) {
        throw new AppError("stale-binding", "目标账号身份已变更，请重新读取后再试");
      }
      if (input.stableIdentity !== currentAccount.stableIdentity) {
        throw new AppError(
          "validation",
          "本次登录的千问账号与目标账号不一致，已保留原账号不变",
        );
      }

      const timestamp = this.now().toISOString();
      const preserved = preserveCustomDisplayName(
        currentAccount,
        input.displayName,
        input.publicMetadata,
      );
      const updated: Account = {
        id: currentAccount.id,
        provider: "alibaba",
        offeringId: currentAccount.offeringId,
        authMethod: currentAccount.authMethod,
        stableIdentity: currentAccount.stableIdentity,
        displayName: preserved.displayName,
        maskedIdentifier: input.maskedIdentifier,
        enabled: currentAccount.enabled,
        credentialState: "available",
        publicMetadata: preserved.publicMetadata,
        createdAt: currentAccount.createdAt,
        updatedAt: timestamp,
      };
      await this.vault.saveAccount(
        updated,
        {
          ...input.credentials,
          accountId: updated.id,
        },
        expectedCredentialRevision,
      );
      return updated;
    };

    if (target.commitInQueue) {
      return target.commitInQueue(commitAccount);
    }

    // 直接调用 auth-flow/provisioner（未经过应用服务队列）时同样执行存在性与修订复核。
    const current = this.storage.accounts.get(target.accountId);
    if (!current) {
      throw new AppError("not-found", "目标账号不存在或不可访问");
    }
    const currentRevision = this.vault.recordRevision?.(current.id) ?? current.updatedAt;
    if (currentRevision !== target.expectedRecordRevision) {
      throw new AppError("stale-binding", "账号记录已变更，请重新读取后再试");
    }
    return commitAccount(current, target.expectedRecordRevision);
  }
}
