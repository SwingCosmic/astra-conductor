import { walletCredits } from "../extra-credits.js";
import { createHash, randomUUID } from "node:crypto";
import { createCredentialReuseCheck } from "../credential-reuse-policy.js";
import { CoreServices } from "../../services/contracts.js";
import type { ServiceResolver } from "../../services/registry.js";
import { AppError } from "../../errors.js";
import { maskApiKey, preserveCustomDisplayName } from "../../masking.js";
import type {
  Account,
  CredentialEnvelope,
  PublicMetadata,
  UsageQuota,
  UsageSnapshot,
} from "../../models.js";
import type {
  ClockPort,
  CredentialRefreshResult,
  StoragePort,
  UsageProviderAdapter,
} from "../../ports.js";
import { includedQuotas } from "../quota-inclusion.js";
import type { CredentialService } from "../../credential-service.js";
import {
  KIMI_CODE_OAUTH_CLIENT_ID,
  kimiRegionEndpoints,
  kimiRegionForOffering,
  serviceName,
  type KimiRegion,
  type KimiRegionEndpoints,
} from "./regions.js";
import {
  getKimiUsage,
  type KimiUsageSuccess,
} from "@omniroute/open-sse/services/usage/kimi.ts";
import { refreshKimiCodingToken } from "@omniroute/open-sse/services/tokenRefresh/providers/kimi.ts";
import {
  KIMI_CODE_CLI_IDENTITY,
  mapKimiCodingTokens,
  newKimiDeviceId,
  pollKimiDeviceToken,
  requestKimiDeviceCode,
  resolveKimiCodeDeviceIdentity,
  type KimiClientPresentation,
  type KimiCodeDeviceIdentity,
  type KimiMappedTokens,
} from "@omniroute/src/lib/oauth/providers/kimi-coding.ts";
import { parseKimiJwt } from "@omniroute/open-sse/utils/kimiJwt.ts";
import { maskSegment } from "@omniroute/src/shared/utils/formatting.ts";
import type { KimiBillingStatus } from "@omniroute/src/shared/utils/kimiBilling.ts";

/**
 * 本应用的真实客户端身份。默认的授权、刷新与用量请求都用它；只有用户显式开启
 * 兼容选项（`publicMetadata.clientIdentity === "kimi-code-cli"`）的账号才携带
 * 官方 CLI 指纹。
 */
export const KIMI_CLIENT_USER_AGENT = "astra-conductor";

/** 稳定设备标识的保存键：Kimi 按设备签发与刷新令牌，授权与刷新必须复用同一标识。 */
const deviceIdSettingKey = "provider.kimi.deviceId";

/** 月度会员总额度池按自然月重置，窗口长度只用于归类，倒计时以重置时刻为准。 */
const MONTHLY_WINDOW_SECONDS = 2_592_000;

/**
 * 上游未给出会员等级且没有任何 Kimi Code 窗口时的档位。官方口径：新套餐 Plus
 * 及以上、旧套餐 Andante 及以上才能使用 Kimi Code；2026-12-02 真实账号验证，
 * Free 账号的 /usages 既不带等级也不带窗口。同样不带等级的其他无额度档（如 Go）
 * 会落到这里，待 Go 账号验证后校准。
 */
const freeWhenNoEntitlement = "free";

export interface KimiDeviceAuthorization {
  offeringId: string;
  region: KimiRegion;
  cliIdentity: boolean;
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  verificationUriComplete: string;
  intervalSec: number;
  expiresAtMs: number;
}

export interface KimiProvisioningResult {
  authMethod: "api-key" | "device-code";
  offeringId: string;
  stableIdentity: string;
  displayName: string;
  maskedIdentifier: string;
  publicMetadata: PublicMetadata;
  credentials: Omit<CredentialEnvelope, "accountId">;
}

interface VendorQuota {
  used: number;
  total: number;
  remaining?: number;
  remainingPercentage?: number;
  resetAt: string | null;
  unlimited: boolean;
  displayName?: string;
  rawAmounts?: boolean;
}

function fingerprint(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 32);
}

function textMetadata(value: PublicMetadata[string]): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function cliPresentation(cliIdentity: boolean): KimiClientPresentation {
  return {
    ...(cliIdentity ? { clientIdentity: KIMI_CODE_CLI_IDENTITY } : {}),
    userAgent: KIMI_CLIENT_USER_AGENT,
  };
}

function persistedIdentity(metadata: PublicMetadata): Partial<KimiCodeDeviceIdentity> {
  return {
    deviceId: textMetadata(metadata.deviceId),
    deviceName: textMetadata(metadata.deviceName),
    deviceModel: textMetadata(metadata.deviceModel),
    osVersion: textMetadata(metadata.osVersion),
  };
}

/** 窗口时长由叶子层派生的键还原：`code_5h` / `code_7d_2` / `session (5h)` 等。 */
function windowSeconds(key: string): number | null {
  const derived = /^(?:code_)?(\d+)([hdwm])(?:_\d+)?$/.exec(key);
  if (derived) {
    const unitSeconds: Record<string, number> = {
      h: 3_600,
      d: 86_400,
      w: 604_800,
      m: 60,
    };
    return Number(derived[1]) * (unitSeconds[derived[2]] ?? 0) || null;
  }
  if (key === "session (5h)") return 18_000;
  if (key === "weekly (7d)") return 604_800;
  if (key === "month_total") return MONTHLY_WINDOW_SECONDS;
  return null;
}

function normalizeQuotas(value: Record<string, VendorQuota>): UsageQuota[] {
  return Object.entries(value).map(([key, quota]) => ({
    key,
    displayName: quota.displayName?.trim() || null,
    windowSeconds: windowSeconds(key),
    used: quota.used,
    total: quota.total,
    remaining: typeof quota.remaining === "number" ? quota.remaining : null,
    remainingPercentage:
      typeof quota.remainingPercentage === "number" ? quota.remainingPercentage : null,
    resetAt: quota.resetAt,
    unlimited: quota.unlimited,
    // 只有计数形态上报原始量；比例池与 utilization 回退都是百分比合成刻度。
    rawAmounts: quota.rawAmounts === true,
  }));
}

function formatMoney(cents: number, currency: string): string {
  return new Intl.NumberFormat("zh-CN", {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(cents / 100);
}

const extraUsageStatusTexts: Record<KimiBillingStatus["extraUsageStatus"], string> = {
  enabled: "已启用",
  disabled: "已停用",
  frozen: "已冻结",
  unavailable: "不可用",
};

/** 比例保留一位小数，整数百分比不带小数位。 */
function formatShare(ratio: number): string {
  const percent = Math.round(ratio * 1000) / 10;
  return `${Number.isInteger(percent) ? percent.toFixed(0) : percent.toFixed(1)}%`;
}

/** 加油包状态和月度消费信息走 extras；不暴露上游支付方式等非白名单字段。 */
function billingExtras(
  billing: KimiBillingStatus,
  monthlyCodeShare: number | null,
): UsageSnapshot["extras"] {
  const extras: UsageSnapshot["extras"] = [];
  // Kimi Code 在月度会员总额度中的占用：与网页端“总用量”同源，不是独立限额。
  if (monthlyCodeShare !== null) {
    extras.push({ key: "month-code-share", value: formatShare(monthlyCodeShare) });
  }
  const walletPresent = billing.extraCreditsMinorUnits !== undefined;
  extras.push({
    key: "extra-usage",
    value: extraUsageStatusTexts[billing.extraUsageStatus],
  });
  if (walletPresent) {
    extras.push({
      key: "monthly-used",
      value: formatMoney(billing.monthlyUsedMinorUnits ?? 0, billing.currency),
    });
    const limit = billing.monthlyLimitMinorUnits;
    extras.push({
      key: "monthly-limit",
      value:
        billing.monthlyLimitEnabled !== true || limit === undefined || limit <= 0
          ? "不限"
          : formatMoney(limit, billing.currency),
    });
  }
  return extras;
}

function delay(milliseconds: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(resolve, milliseconds);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timeout);
        reject(new AppError("authentication", "Kimi Code 授权已取消"));
      },
      { once: true },
    );
  });
}

export class KimiAdapter implements UsageProviderAdapter {
  readonly canUseCurrentCredentials: (
    account: Account,
    envelope: CredentialEnvelope,
  ) => boolean;
  readonly provider = "moonshot";

  private readonly fetchImpl: typeof fetch;
  private readonly clock: ClockPort;

  constructor(
    services: ServiceResolver,
    private readonly storage: StoragePort,
  ) {
    this.fetchImpl = services.get(CoreServices.http).fetch;
    this.clock = services.get(CoreServices.clock);
    const cnReuse = createCredentialReuseCheck("kimi-code-cn", this.clock);
    const globalReuse = createCredentialReuseCheck("kimi-code-global", this.clock);
    // Kimi Code API Key 没有过期与刷新协议；OAuth 账号按接入点固定提前量判断。
    this.canUseCurrentCredentials = (account, envelope) => {
      if (account.authMethod === "api-key" || envelope.expiresAt === null) return true;
      return account.offeringId === "kimi-code-global"
        ? globalReuse(account, envelope)
        : cnReuse(account, envelope);
    };
  }

  async createProvisioning(
    apiKeyInput: string,
    offeringId: string,
  ): Promise<KimiProvisioningResult> {
    const region = kimiRegionForOffering(offeringId);
    const apiKey = apiKeyInput.trim();
    if (!apiKey) throw new AppError("validation", "请输入 Kimi Code API Key");
    if (apiKey.length > 4096) throw new AppError("validation", "API Key 长度不正确");
    await this.requestUsage(region, { apiKey });
    return {
      authMethod: "api-key",
      offeringId,
      stableIdentity: `kimi-code:${region}:${fingerprint(apiKey)}`,
      displayName: serviceName(region),
      maskedIdentifier: maskApiKey(apiKey),
      publicMetadata: {},
      credentials: {
        version: 1,
        provider: "moonshot",
        authMethod: "api-key",
        expiresAt: null,
        secrets: { apiKey },
      },
    };
  }

  /** 稳定设备标识：首次生成并保存在本机设置，之后授权与刷新复用同一标识。 */
  private identity(): KimiCodeDeviceIdentity {
    const existing = this.storage.settings.get(deviceIdSettingKey);
    let deviceId = typeof existing === "string" ? existing.trim() : "";
    if (!deviceId) {
      deviceId = newKimiDeviceId();
      this.storage.settings.save(
        deviceIdSettingKey,
        deviceId,
        this.clock.now().toISOString(),
      );
    }
    return resolveKimiCodeDeviceIdentity(deviceId);
  }

  private endpoints(region: KimiRegion) {
    const endpoints: KimiRegionEndpoints = kimiRegionEndpoints[region];
    return { ...endpoints, clientId: KIMI_CODE_OAUTH_CLIENT_ID };
  }

  async requestDeviceAuthorization(
    offeringId: string,
    cliIdentity: boolean,
  ): Promise<KimiDeviceAuthorization> {
    const region = kimiRegionForOffering(offeringId);
    let result: Awaited<ReturnType<typeof requestKimiDeviceCode>>;
    try {
      result = await requestKimiDeviceCode(
        this.endpoints(region),
        this.identity(),
        this.fetchImpl,
        cliPresentation(cliIdentity),
      );
    } catch (error) {
      throw new AppError("network", "无法发起 Kimi Code 设备授权", true, {
        cause: error,
      });
    }
    return {
      offeringId,
      region,
      cliIdentity,
      deviceCode: result.deviceCode,
      userCode: result.userCode,
      verificationUri: result.verificationUri,
      verificationUriComplete: result.verificationUriComplete,
      intervalSec: result.interval,
      expiresAtMs: this.clock.now().getTime() + result.expiresIn * 1000,
    };
  }

  async finishDeviceAuthorization(
    authorization: KimiDeviceAuthorization,
    signal?: AbortSignal,
  ): Promise<KimiProvisioningResult> {
    const endpoints = this.endpoints(authorization.region);
    const identity = this.identity();
    const presentation = cliPresentation(authorization.cliIdentity);
    let intervalMs = authorization.intervalSec * 1000;
    while (this.clock.now().getTime() < authorization.expiresAtMs) {
      if (signal?.aborted) throw new AppError("authentication", "Kimi Code 授权已取消");
      let polled: Awaited<ReturnType<typeof pollKimiDeviceToken>>;
      try {
        polled = await pollKimiDeviceToken(
          endpoints,
          authorization.deviceCode,
          identity,
          this.fetchImpl,
          presentation,
        );
      } catch (error) {
        if (signal?.aborted) throw error;
        // 轮询期间的瞬时网络错误不终止授权：等待一个间隔后重试，直至授权超时。
        await delay(intervalMs, signal);
        continue;
      }
      if (polled.ok)
        return this.fromTokens(mapKimiCodingTokens(polled.data, identity), authorization);
      const code = typeof polled.data.error === "string" ? polled.data.error : "";
      if (code === "authorization_pending") {
        await delay(intervalMs, signal);
        continue;
      }
      if (code === "slow_down") {
        intervalMs += 5_000;
        await delay(intervalMs, signal);
        continue;
      }
      if (code === "expired_token") {
        throw new AppError("authentication", "Kimi Code 设备授权已超时");
      }
      if (code === "access_denied")
        throw new AppError("authentication", "Kimi Code 授权已被拒绝");
      throw new AppError("authentication", "Kimi Code 设备授权失败");
    }
    throw new AppError("authentication", "Kimi Code 设备授权已超时");
  }

  async refreshCredentials(
    account: Account,
    envelope: CredentialEnvelope,
    force = false,
  ): Promise<CredentialRefreshResult> {
    if (account.authMethod === "api-key") return { envelope, changed: false };
    if (!force && this.canUseCurrentCredentials(account, envelope)) {
      return { envelope, changed: false };
    }
    const refreshToken = envelope.secrets.refreshToken;
    if (!refreshToken) {
      throw new AppError("authentication", "Kimi Code 授权不可刷新，请重新接入");
    }
    const region = kimiRegionForOffering(account.offeringId);
    const result = await refreshKimiCodingToken(
      refreshToken,
      persistedIdentity(account.publicMetadata),
      this.endpoints(region),
      this.fetchImpl,
      {
        clientIdentity: textMetadata(account.publicMetadata.clientIdentity),
        userAgent: KIMI_CLIENT_USER_AGENT,
      },
    );
    if (!result) throw new AppError("network", "Kimi Code 令牌刷新失败", true);
    if ("error" in result) {
      throw new AppError("authentication", "Kimi Code 授权已失效，请重新接入");
    }
    const expiresAt = new Date(
      this.clock.now().getTime() + result.expiresIn * 1000,
    ).toISOString();
    return {
      changed:
        result.accessToken !== envelope.secrets.accessToken ||
        result.refreshToken !== refreshToken ||
        expiresAt !== envelope.expiresAt,
      envelope: {
        ...envelope,
        expiresAt,
        secrets: {
          ...envelope.secrets,
          accessToken: result.accessToken,
          refreshToken: result.refreshToken,
        },
      },
    };
  }

  async fetchUsage(
    account: Account,
    envelope: CredentialEnvelope,
  ): Promise<UsageSnapshot> {
    const region = kimiRegionForOffering(account.offeringId);
    const result = await this.requestUsage(region, { account, envelope });
    const quotas = includedQuotas(normalizeQuotas(result.quotas));
    const percentages = quotas
      .map(quota => quota.remainingPercentage)
      .filter((value): value is number => value !== null);
    return {
      accountId: account.id,
      // 没有等级也没有窗口的账号按 Free 归档：界面由空的用量区说明“暂无额度信息”。
      plan: result.plan || (quotas.length === 0 ? freeWhenNoEntitlement : ""),
      overallRemainingPercentage: percentages.length ? Math.min(...percentages) : null,
      groups: [{ key: "default", displayName: null, quotas }],
      extras: billingExtras(result.billing, result.monthlyCodeShare ?? null),
      extraCredits: walletCredits(
        "addon-pack",
        result.billing.currency,
        result.billing.extraCreditsMinorUnits,
      ),
      resetCredits: null,
      fetchedAt: this.clock.now().toISOString(),
    };
  }

  private fromTokens(
    tokens: KimiMappedTokens,
    session: KimiDeviceAuthorization,
  ): KimiProvisioningResult {
    const { sub } = parseKimiJwt(tokens.accessToken) ?? {};
    const subject = typeof sub === "string" && sub.trim() ? sub.trim() : "";
    // 优先用令牌主体作为稳定身份；缺失时退回 refresh token 指纹（Kimi 每次刷新都会
    // 旋转 refresh token，该形态跨重新授权不稳定，属降级）。
    const identityKey = subject || fingerprint(tokens.refreshToken ?? tokens.accessToken);
    const publicMetadata: PublicMetadata = {
      deviceId: tokens.identity.deviceId,
      deviceName: tokens.identity.deviceName,
      deviceModel: tokens.identity.deviceModel,
      osVersion: tokens.identity.osVersion,
      ...(session.cliIdentity ? { clientIdentity: KIMI_CODE_CLI_IDENTITY } : {}),
    };
    return {
      authMethod: "device-code",
      offeringId: session.offeringId,
      stableIdentity: `kimi-code:${session.region}:${identityKey}`,
      displayName: serviceName(session.region),
      maskedIdentifier: maskSegment(subject || "kimi-code", 2, 2),
      publicMetadata,
      credentials: {
        version: 1,
        provider: "moonshot",
        authMethod: "device-code",
        expiresAt: new Date(
          this.clock.now().getTime() + tokens.expiresIn * 1000,
        ).toISOString(),
        secrets: {
          accessToken: tokens.accessToken,
          ...(tokens.refreshToken ? { refreshToken: tokens.refreshToken } : {}),
        },
      },
    };
  }

  private async requestUsage(
    region: KimiRegion,
    input: { apiKey: string } | { account: Account; envelope: CredentialEnvelope },
  ): Promise<KimiUsageSuccess> {
    const apiKey = "apiKey" in input ? input.apiKey : undefined;
    const account = "account" in input ? input.account : undefined;
    const accessToken =
      "envelope" in input ? input.envelope.secrets.accessToken : undefined;
    if (!apiKey && !accessToken) {
      throw new AppError("authentication", "Kimi Code 凭据不可用，请重新接入");
    }
    try {
      const result = await getKimiUsage(
        accessToken,
        apiKey,
        account?.publicMetadata ?? {},
        this.fetchImpl,
        kimiRegionEndpoints[region].apiBaseUrl,
        KIMI_CLIENT_USER_AGENT,
      );
      if ("message" in result) {
        // 上游错误体只留在叶子层的 message 里，不进入公开错误。叶子层把网络异常
        // 也收进 message（"Unable to fetch usage"），据此区分网络与上游失败。
        if (/Unable to fetch usage/.test(result.message)) {
          throw new AppError("network", "无法获取 Kimi Code 用量", true);
        }
        const authentication = /API Error (401|403)\b/.test(result.message);
        throw new AppError(
          authentication ? "authentication" : "upstream",
          authentication
            ? "Kimi Code 凭据无效或已失效，请重新接入"
            : "Kimi Code 用量请求失败",
          !authentication,
        );
      }
      // 返回体只剩未知键时不猜测为“无额度”：带上键名让形态漂移保持可见。
      if (result.unrecognizedKeys) {
        throw new AppError(
          "upstream",
          `Kimi Code 用量返回形态未识别：${result.unrecognizedKeys.join("、")}`,
          true,
        );
      }
      return result;
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError("network", "无法获取 Kimi Code 用量", true, { cause: error });
    }
  }
}

export class KimiAccountProvisioner {
  constructor(
    private readonly storage: StoragePort,
    private readonly vault: CredentialService,
    private readonly now: () => Date = () => new Date(),
    private readonly createId: () => string = randomUUID,
  ) {}

  async save(input: KimiProvisioningResult): Promise<Account> {
    const timestamp = this.now().toISOString();
    const existing = this.storage.accounts.findByStableIdentity(
      "moonshot",
      input.stableIdentity,
    );
    const preserved = preserveCustomDisplayName(
      existing,
      input.displayName,
      input.publicMetadata,
    );
    const account: Account = {
      id: existing?.id ?? this.createId(),
      provider: "moonshot",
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
}
