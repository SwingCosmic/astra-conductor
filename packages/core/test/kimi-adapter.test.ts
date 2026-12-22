import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ModelParameters } from "@astra-conductor/contract/common";
import { httpServices } from "./service-helpers.js";
import {
  CoreServices,
  CredentialVault,
  KimiAccountProvisioner,
  KimiAdapter,
  MemoryStorage,
  buildBaseRequestPlan,
  createKimiAuthFlow,
  encodeProtocolDraft,
  getBuiltInModelPolicy,
  kimiApiKeyModelPolicy,
  resolveModelRoutes,
  toPublicUsage,
  type Account,
  type CredentialCipherPort,
  type CredentialEnvelope,
  type PublicMetadata,
} from "../src/internal.js";
import { KIMI_CLIENT_USER_AGENT } from "../src/providers/moonshot/adapter.js";
import { KIMI_CLI_IDENTITY_OPTION_KEY } from "../src/providers/moonshot/descriptor.js";
import { getKimiUsage } from "../src/vendor/omniroute/open-sse/services/usage/kimi.ts";
import { KIMI_CODE_ADDITIONAL_CREDITS_URL } from "../src/vendor/omniroute/src/shared/utils/kimiBilling.ts";
import {
  mapKimiCodingTokens,
  pollKimiDeviceToken,
  requestKimiDeviceCode,
  type KimiCodeDeviceIdentity,
} from "../src/vendor/omniroute/src/lib/oauth/providers/kimi-coding.ts";
import { refreshKimiCodingToken } from "../src/vendor/omniroute/open-sse/services/tokenRefresh/providers/kimi.ts";
import { getKimiCodeCliUserAgent } from "../src/vendor/omniroute/open-sse/config/providers/registry/kimi/coding/runtime.ts";

// 夹具移植自 OmniRoute 上游 tests/unit/kimi-coding-billing.test.ts（固定提交
// 3ee283bb944d6d62cc219f74317d5186942e1780），仅保留本项目消费的无副作用断言。
const now = new Date("2026-12-02T08:00:00.000Z");
const clientId = "17e5f671-d194-4dfb-9706-5516cb48c098";
const cnEndpoints = {
  deviceCodeUrl: "https://auth.kimi.com/api/oauth/device_authorization",
  tokenUrl: "https://auth.kimi.com/api/oauth/token",
  clientId,
};
const globalEndpoints = {
  deviceCodeUrl: "https://auth.kimi.ai/api/oauth/device_authorization",
  tokenUrl: "https://auth.kimi.ai/api/oauth/token",
  clientId,
};
const identity: KimiCodeDeviceIdentity = {
  deviceId: "12345678-1234-1234-1234-1234567890ab",
  deviceName: "host",
  deviceModel: "model",
  osVersion: "os",
};

class FakeCipher implements CredentialCipherPort {
  async isAvailable(): Promise<boolean> {
    return true;
  }
  async encrypt(plaintext: string): Promise<Uint8Array> {
    return Buffer.from(plaintext);
  }
  async decrypt(
    ciphertext: Uint8Array,
  ): Promise<{ plaintext: string; shouldReEncrypt: boolean }> {
    return { plaintext: Buffer.from(ciphertext).toString(), shouldReEncrypt: false };
  }
}

function jwt(payload: Record<string, unknown>): string {
  return `${Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url")}.${Buffer.from(
    JSON.stringify(payload),
  ).toString("base64url")}.signature`;
}

function json(value: unknown, status = 200): Response {
  return Response.json(value, { status });
}

interface Recorded {
  url: string;
  headers: Headers;
  body: URLSearchParams;
}

function recorder(respond: (request: Recorded) => Response | Promise<Response>): {
  fetch: typeof fetch;
  calls: Recorded[];
} {
  const calls: Recorded[] = [];
  const fetchImpl = async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const request: Recorded = {
      url: String(input),
      headers: new Headers(init?.headers),
      body: new URLSearchParams(String(init?.body)),
    };
    calls.push(request);
    return respond(request);
  };
  return { fetch: fetchImpl as typeof fetch, calls };
}

function usagePayload(boosterWallet?: unknown) {
  return {
    user: {
      membership: { level: "LEVEL_ADVANCED" },
      email: "must-not-be-exposed@example.invalid",
    },
    usage: {
      limit: "1000",
      used: "400",
      remaining: "600",
      resetTime: "2099-08-03T05:20:51Z",
    },
    limits: [
      {
        window: { duration: 300, timeUnit: "TIME_UNIT_MINUTE" },
        detail: {
          limit: "100",
          used: "81",
          remaining: "19",
          resetTime: "2099-08-01T13:38:00Z",
        },
      },
    ],
    ...(boosterWallet === undefined ? {} : { boosterWallet }),
  };
}

const activeWallet = {
  balance: { type: "BOOSTER", amount: "50000000000", amountLeft: "1234000000" },
  status: "STATUS_ACTIVE",
  monthlyChargeLimitEnabled: true,
  monthlyChargeLimit: { priceInCents: "5000", currency: "cny" },
  monthlyUsed: { priceInCents: 234, currency: "CNY" },
  paymentMethodId: "must-not-be-exposed",
};

/** CodexBar #3694（2026-09-16）记录的真实返回：API Key、新版套餐，无周窗口与会员等级。 */
const ratioPoolPayload = {
  limits: [
    {
      window: { duration: 300, timeUnit: "TIME_UNIT_MINUTE" },
      detail: {
        limit: "100",
        used: "25",
        remaining: "75",
        resetTime: "2026-09-16T20:15:44.757047Z",
      },
    },
  ],
  usages: {
    limit_5h: { used_ratio: 0, reset_time: "2026-09-16T20:15:44Z" },
    limit_month_total: { used_ratio: 0.0056, reset_time: "2026-10-17T00:00:00Z" },
    limit_month_code: { used_ratio: 0, reset_time: "2026-10-17T00:00:00Z" },
  },
};

/** CodexBar KimiRatioPoolTests 的“ratio weekly and session”夹具：只有比例池。 */
const ratioOnlyPools = {
  usages: {
    limit_7d: { used_ratio: 0.125, reset_time: "2026-09-20T00:00:00Z" },
    limit_5h: { used_ratio: 0.625 },
  },
};

function account(overrides: Partial<Account> = {}): Account {
  return {
    id: "kimi-1",
    provider: "moonshot",
    offeringId: "kimi-code-cn",
    authMethod: "device-code",
    stableIdentity: "kimi-code:mainland-cn:user-42",
    displayName: "Kimi Code 国内版",
    maskedIdentifier: "us***42",
    enabled: true,
    credentialState: "available",
    publicMetadata: {
      deviceId: identity.deviceId,
      deviceName: "host",
      deviceModel: "model",
      osVersion: "os",
    },
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    ...overrides,
  };
}

function envelope(
  owner: Account,
  secrets: CredentialEnvelope["secrets"],
  expiresAt: string | null = new Date(now.getTime() + 3_600_000).toISOString(),
): CredentialEnvelope {
  return {
    version: 1,
    accountId: owner.id,
    provider: owner.provider,
    authMethod: owner.authMethod,
    expiresAt,
    secrets,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("vendored Kimi usage leaf", () => {
  it("reads Kimi Code usage with an API key without any CLI fingerprint", async () => {
    const http = recorder(() => json(usagePayload(activeWallet)));
    const usage = await getKimiUsage(undefined, "sk-kimi-fixture", {}, http.fetch);

    expect(http.calls[0]?.url).toBe("https://api.kimi.com/coding/v1/usages");
    expect(http.calls[0]?.headers.get("x-api-key")).toBe("sk-kimi-fixture");
    expect(http.calls[0]?.headers.get("authorization")).toBeNull();
    expect(http.calls[0]?.headers.get("x-msh-platform")).toBeNull();
    if ("message" in usage) throw new Error(usage.message);
    expect(usage.plan).toBe("Allegro");
    expect(usage.quotas).toEqual({
      code_7d: {
        displayName: "Code · 7d",
        used: 400,
        total: 1000,
        remaining: 600,
        remainingPercentage: 60,
        resetAt: "2099-08-03T05:20:51.000Z",
        unlimited: false,
        rawAmounts: true,
      },
      code_5h: {
        displayName: "Code · 5h",
        used: 81,
        total: 100,
        remaining: 19,
        remainingPercentage: 19,
        resetAt: "2099-08-01T13:38:00.000Z",
        unlimited: false,
        rawAmounts: true,
      },
    });
    expect(usage.billing).toEqual({
      currency: "CNY",
      extraCreditsMinorUnits: 1234,
      monthlyUsedMinorUnits: 234,
      monthlyLimitEnabled: true,
      monthlyLimitMinorUnits: 5000,
      extraUsageStatus: "enabled",
      additionalCreditsUrl: KIMI_CODE_ADDITIONAL_CREDITS_URL,
    });
    // [astra] 偏差：推广跟踪参数已去掉；上游非白名单字段不进入结果。
    expect(KIMI_CODE_ADDITIONAL_CREDITS_URL).not.toContain("aff=");
    const serialized = JSON.stringify(usage);
    expect(serialized).not.toContain("sk-kimi-fixture");
    expect(serialized).not.toContain("must-not-be-exposed");
  });

  it("sends the official CLI fingerprint only for compatibility accounts", async () => {
    const http = recorder(() => json(usagePayload()));
    const metadata: PublicMetadata = {
      deviceId: "123456781234123412341234567890ab",
      deviceName: "host",
      deviceModel: "model",
      osVersion: "os",
    };

    await getKimiUsage(
      "oauth-token",
      undefined,
      metadata,
      http.fetch,
      "https://api.kimi.ai/coding/v1",
      "astra-conductor",
    );
    expect(http.calls[0]?.url).toBe("https://api.kimi.ai/coding/v1/usages");
    expect(http.calls[0]?.headers.get("authorization")).toBe("Bearer oauth-token");
    expect(http.calls[0]?.headers.get("user-agent")).toBe("astra-conductor");
    expect(http.calls[0]?.headers.get("x-msh-platform")).toBeNull();
    expect(http.calls[0]?.headers.get("x-msh-device-id")).toBeNull();

    await getKimiUsage(
      "oauth-token",
      undefined,
      { ...metadata, clientIdentity: "kimi-code-cli" },
      http.fetch,
      undefined,
      "astra-conductor",
    );
    expect(http.calls[1]?.url).toBe("https://api.kimi.com/coding/v1/usages");
    expect(http.calls[1]?.headers.get("user-agent")).toBe(getKimiCodeCliUserAgent());
    expect(http.calls[1]?.headers.get("user-agent")).toMatch(/^kimi-code-cli\//);
    expect(http.calls[1]?.headers.get("x-msh-platform")).toBe("kimi_code_cli");
    expect(http.calls[1]?.headers.get("x-msh-device-id")).toBe(identity.deviceId);
    expect(http.calls[1]?.headers.get("x-msh-device-name")).toBe("host");
  });

  it("converts booster fixed-point values and never fabricates a wallet", async () => {
    const wallet = (amountLeft: unknown) => ({
      balance: { type: "BOOSTER", amount: 50_000_000, amountLeft },
      monthlyChargeLimitEnabled: false,
    });
    for (const [amountLeft, expected] of [
      [0, 0],
      [1, 1],
      [999_999, 1],
      [1_000_000, 1],
      [1_499_999, 1],
      [1_500_000, 2],
      [1_234_000_000, 1234],
    ] as const) {
      const usage = await getKimiUsage(
        undefined,
        "sk",
        {},
        recorder(() => json(usagePayload(wallet(amountLeft)))).fetch,
      );
      if ("message" in usage) throw new Error(usage.message);
      expect(usage.billing.extraCreditsMinorUnits).toBe(expected);
    }
    for (const invalid of [
      undefined,
      {},
      { balance: { type: "OTHER", amount: 50_000_000, amountLeft: 25_000_000 } },
      { balance: { type: "BOOSTER" }, status: "STATUS_UNKNOWN" },
    ]) {
      const usage = await getKimiUsage(
        undefined,
        "sk",
        {},
        recorder(() => json(usagePayload(invalid))).fetch,
      );
      if ("message" in usage) throw new Error(usage.message);
      expect(usage.billing).toEqual({
        currency: "USD",
        extraUsageStatus: "unavailable",
        additionalCreditsUrl: KIMI_CODE_ADDITIONAL_CREDITS_URL,
      });
    }
  });

  it("keeps failures message-only so the caller can sanitize them", async () => {
    const usage = await getKimiUsage(
      undefined,
      "sk-kimi-secret",
      {},
      recorder(() => new Response("secret-upstream-body", { status: 500 })).fetch,
    );
    expect("message" in usage).toBe(true);
    expect(JSON.stringify(usage)).not.toContain("sk-kimi-secret");
  });

  it("reads the ratio-pool shape and keeps the more exhausted reading of a shared window", async () => {
    const read = async (payload: unknown) => {
      const usage = await getKimiUsage(
        undefined,
        "sk-kimi-fixture",
        {},
        recorder(() => json(payload)).fetch,
      );
      if ("message" in usage) throw new Error(usage.message);
      return usage;
    };

    // CodexBar #3694（2026-09-16，API Key）：没有周窗口也没有会员等级，5 小时窗口
    // 同时给出计数与比例池。重置时刻相差 0.76 秒，计数更耗尽（25% > 0%），计数胜出。
    const ratioOnlyPlan = await read(ratioPoolPayload);
    expect(ratioOnlyPlan.plan).toBe("");
    expect(ratioOnlyPlan.unrecognizedKeys).toBeUndefined();
    expect(ratioOnlyPlan.monthlyCodeShare).toBe(0);
    expect(ratioOnlyPlan.quotas).toEqual({
      code_5h: {
        displayName: "Code · 5h",
        used: 25,
        total: 100,
        remaining: 75,
        remainingPercentage: 75,
        resetAt: "2026-09-16T20:15:44.757Z",
        unlimited: false,
        rawAmounts: true,
      },
      // 月度会员总额度池是与 Kimi 其余功能共享的真实限额；比例池是百分比合成刻度。
      month_total: {
        displayName: "Kimi · Monthly total",
        used: 0.56,
        total: 100,
        remaining: 99.44,
        remainingPercentage: 99.44,
        resetAt: "2026-10-17T00:00:00.000Z",
        unlimited: false,
        rawAmounts: false,
      },
    });

    // CodexBar #4306（国际版）：计数已耗尽而比例池仍为 0。
    const exhausted = await read({
      limits: [
        {
          window: { duration: 300, timeUnit: "TIME_UNIT_MINUTE" },
          detail: { limit: "100", used: "100", resetTime: "2026-10-06T13:23:46.915474Z" },
        },
      ],
      usages: {
        limit_5h: { used_ratio: 0, reset_time: "2026-10-06T13:23:46Z" },
        limit_month_total: { used_ratio: 0.5531, reset_time: "2026-10-22T14:26:29Z" },
        limit_month_code: { used_ratio: 0, reset_time: "2026-10-22T14:26:29Z" },
      },
    });
    expect(exhausted.quotas.code_5h).toMatchObject({
      used: 100,
      remaining: 0,
      rawAmounts: true,
    });
    expect(exhausted.quotas.month_total).toMatchObject({ used: 55.31, remaining: 44.69 });

    // CodexBar #3754（国际版 Allegro）：计数非零而比例池为 0，时钟相差约 1.45 秒。
    const mixed = await read({
      usage: {
        limit: "100",
        used: "19",
        remaining: "81",
        resetTime: "2026-09-19T16:45:59.449979Z",
      },
      limits: [
        {
          window: { duration: 300, timeUnit: "TIME_UNIT_MINUTE" },
          detail: {
            limit: "100",
            used: "1",
            remaining: "99",
            resetTime: "2026-09-19T14:45:59.449979Z",
          },
        },
      ],
      usages: {
        limit_5h: { used_ratio: 0, reset_time: "2026-09-19T14:45:58Z" },
        limit_7d: { used_ratio: 0, reset_time: "2026-09-19T16:45:58Z" },
      },
    });
    expect(mixed.quotas.code_7d).toMatchObject({ used: 19, rawAmounts: true });
    expect(mixed.quotas.code_5h).toMatchObject({ used: 1, rawAmounts: true });
  });

  it("falls back to ratio pools only when counts cannot vouch for the same period", async () => {
    const read = async (payload: unknown) => {
      const usage = await getKimiUsage(
        undefined,
        "sk-kimi-fixture",
        {},
        recorder(() => json(payload)).fetch,
      );
      if ("message" in usage) throw new Error(usage.message);
      return usage.quotas;
    };

    // 只有比例池：直接成为窗口，不伪造原始量。
    expect(await read(ratioOnlyPools)).toEqual({
      code_7d: {
        displayName: "Code · 7d",
        used: 12.5,
        total: 100,
        remaining: 87.5,
        remainingPercentage: 87.5,
        resetAt: "2026-09-20T00:00:00.000Z",
        unlimited: false,
        rawAmounts: false,
      },
      code_5h: {
        displayName: "Code · 5h",
        used: 62.5,
        total: 100,
        remaining: 37.5,
        remainingPercentage: 37.5,
        resetAt: null,
        unlimited: false,
        rawAmounts: false,
      },
    });

    // 重置时刻相差 3 秒：不是同一周期，计数不能借给比例池的窗口。
    expect(
      (
        await read({
          usage: { limit: "100", used: "19", resetTime: "2026-09-19T16:46:02Z" },
          usages: { limit_7d: { used_ratio: 0, reset_time: "2026-09-19T16:45:59Z" } },
        })
      ).code_7d,
    ).toMatchObject({ used: 0, rawAmounts: false });
    // 计数既无 used 也无 remaining：静默零不是读数，比例池说了算。
    expect(
      (
        await read({
          usage: { limit: "100" },
          usages: { limit_7d: { used_ratio: 0.4, reset_time: "2026-09-19T16:45:59Z" } },
        })
      ).code_7d,
    ).toMatchObject({ used: 40, rawAmounts: false });
    // 无效比例池（负数）不能压掉可用的计数。
    expect(
      (
        await read({
          usage: { limit: "100", used: "25" },
          usages: { limit_7d: { used_ratio: -0.5 } },
        })
      ).code_7d,
    ).toMatchObject({ used: 25, rawAmounts: true });

    // 超额比例截到 100%；Code 占用不是限额，单独上报，畸形值不出现在结果里。
    const overage = await getKimiUsage(
      undefined,
      "sk-kimi-fixture",
      {},
      recorder(() =>
        json({
          usages: {
            limit_month_total: { used_ratio: 1.05 },
            limit_month_code: { used_ratio: "malformed" },
          },
        }),
      ).fetch,
    );
    if ("message" in overage) throw new Error(overage.message);
    expect(overage.quotas.month_total).toMatchObject({ used: 100, remaining: 0 });
    expect(overage.monthlyCodeShare).toBeUndefined();
  });

  it("reports an unknown tier as no plan and flags bodies it cannot interpret", async () => {
    const read = async (payload: unknown) => {
      const usage = await getKimiUsage(
        undefined,
        "sk-kimi-fixture",
        {},
        recorder(() => json(payload)).fetch,
      );
      if ("message" in usage) throw new Error(usage.message);
      return usage;
    };

    // protobuf 零值与缺省等级都表示“没有会员等级”，不再变成未识别档位。
    expect((await read(ratioPoolPayload)).plan).toBe("");
    expect(
      (
        await read({
          user: { membership: { level: "LEVEL_UNSPECIFIED" } },
          usage: { limit: "100" },
        })
      ).plan,
    ).toBe("");
    expect((await read({ user: { membership: { level: "LEVEL_FREE" } } })).plan).toBe(
      "free",
    );
    expect(
      (
        await read({
          user: { membership: { level: "LEVEL_ULTRA" } },
          usage: { limit: "100" },
        })
      ).plan,
    ).toBe("ultra");

    // 空对象（全部字段缺省的 proto 消息）与已知键是“已连接但无窗口”的正常形态。
    const emptyBody = await read({});
    expect(emptyBody).toMatchObject({ plan: "", quotas: {} });
    expect(emptyBody.unrecognizedKeys).toBeUndefined();
    expect(
      (await read({ authentication: { method: "METHOD_API_KEY" } })).unrecognizedKeys,
    ).toBeUndefined();
    // 只剩未知键或不是对象：疑似形态漂移，带上键名让调用方保持可见。
    expect((await read({ data: { limits: [] } })).unrecognizedKeys).toEqual(["data"]);
    expect((await read([])).unrecognizedKeys).toEqual(["<non-object>"]);
  });
});

describe("vendored Kimi OAuth leaves", () => {
  const deviceCodeResponse = {
    device_code: "device-1",
    user_code: "KM-1234",
    verification_uri: "https://auth.kimi.com/coding/device",
    verification_uri_complete: "https://auth.kimi.com/coding/device?user_code=KM-1234",
    interval: 5,
    expires_in: 1800,
  };

  it("requests device codes against the given region endpoints with a truthful identity", async () => {
    const http = recorder(() => json(deviceCodeResponse));
    const result = await requestKimiDeviceCode(globalEndpoints, identity, http.fetch, {
      userAgent: "astra-conductor",
    });
    expect(http.calls[0]?.url).toBe(globalEndpoints.deviceCodeUrl);
    expect(http.calls[0]?.body.get("client_id")).toBe(clientId);
    expect(http.calls[0]?.headers.get("content-type")).toBe(
      "application/x-www-form-urlencoded",
    );
    expect(http.calls[0]?.headers.get("user-agent")).toBe("astra-conductor");
    expect(http.calls[0]?.headers.get("x-msh-platform")).toBeNull();
    expect(http.calls[0]?.headers.get("x-msh-version")).toBeNull();
    expect(http.calls[0]?.headers.get("x-msh-device-id")).toBe(identity.deviceId);
    expect(result).toMatchObject({
      deviceCode: "device-1",
      userCode: "KM-1234",
      verificationUri: "https://auth.kimi.com/coding/device",
      verificationUriComplete: "https://auth.kimi.com/coding/device?user_code=KM-1234",
      interval: 5,
      expiresIn: 1800,
    });

    await requestKimiDeviceCode(globalEndpoints, identity, http.fetch, {
      clientIdentity: "kimi-code-cli",
    });
    expect(http.calls[1]?.headers.get("x-msh-platform")).toBe("kimi_code_cli");
    expect(http.calls[1]?.headers.get("user-agent")).toBe(getKimiCodeCliUserAgent());
  });

  it("rejects verification URLs the host must not open", async () => {
    for (const verificationUriComplete of [
      "javascript:alert(1)",
      "http://evil.example/verify",
      "https://evil.example/\nverify",
    ]) {
      const http = recorder(() =>
        json({
          ...deviceCodeResponse,
          verification_uri_complete: verificationUriComplete,
        }),
      );
      await expect(
        requestKimiDeviceCode(cnEndpoints, identity, http.fetch),
      ).rejects.toThrow(/verification URL/);
    }
  });

  it("polls the token endpoint with the device-code grant", async () => {
    const http = recorder(() => json({ error: "authorization_pending" }, 400));
    await expect(
      pollKimiDeviceToken(cnEndpoints, "device-1", identity, http.fetch, {
        userAgent: "astra-conductor",
      }),
    ).resolves.toEqual({ ok: false, data: { error: "authorization_pending" } });
    expect(http.calls[0]?.url).toBe(cnEndpoints.tokenUrl);
    expect(http.calls[0]?.body.get("grant_type")).toBe(
      "urn:ietf:params:oauth:grant-type:device_code",
    );
    expect(http.calls[0]?.body.get("device_code")).toBe("device-1");
    expect(http.calls[0]?.body.get("client_id")).toBe(clientId);
    expect(http.calls[0]?.headers.get("x-msh-platform")).toBeNull();
  });

  it("derives the token lifetime from expires_in, then the JWT exp", () => {
    const exp = Math.floor(now.getTime() / 1000) + 900;
    expect(
      mapKimiCodingTokens({ access_token: jwt({ sub: "u" }), expires_in: 120 }, identity)
        .expiresIn,
    ).toBe(120);
    const fromJwt = mapKimiCodingTokens(
      { access_token: jwt({ sub: "u", exp }) },
      identity,
    );
    expect(fromJwt.expiresIn).toBeGreaterThan(0);
    expect(fromJwt.expiresIn).toBeLessThanOrEqual(900);
    expect(fromJwt.refreshToken).toBeNull();
    expect(mapKimiCodingTokens({ access_token: "opaque" }, identity).expiresIn).toBe(
      1800,
    );
    expect(() => mapKimiCodingTokens({ refresh_token: "r" }, identity)).toThrow(
      "missing access_token",
    );
  });

  it("refreshes with the persisted device identity and classifies unrecoverable errors", async () => {
    const ok = recorder(() =>
      json({
        access_token: "new-access",
        refresh_token: "new-refresh",
        expires_in: 3600,
      }),
    );
    await expect(
      refreshKimiCodingToken("refresh-1", identity, cnEndpoints, ok.fetch, {
        userAgent: "astra-conductor",
      }),
    ).resolves.toEqual({
      accessToken: "new-access",
      refreshToken: "new-refresh",
      expiresIn: 3600,
    });
    expect(ok.calls[0]?.url).toBe(cnEndpoints.tokenUrl);
    expect(ok.calls[0]?.body.get("grant_type")).toBe("refresh_token");
    expect(ok.calls[0]?.body.get("refresh_token")).toBe("refresh-1");
    expect(ok.calls[0]?.headers.get("x-msh-device-id")).toBe(identity.deviceId);
    expect(ok.calls[0]?.headers.get("x-msh-platform")).toBeNull();

    const compat = recorder(() => json({ access_token: "a2" }));
    await refreshKimiCodingToken(
      "refresh-1",
      { deviceId: "123456781234123412341234567890ab" },
      cnEndpoints,
      compat.fetch,
      { clientIdentity: "kimi-code-cli" },
    );
    expect(compat.calls[0]?.headers.get("x-msh-platform")).toBe("kimi_code_cli");
    expect(compat.calls[0]?.headers.get("x-msh-device-id")).toBe(identity.deviceId);

    const unrecoverable = recorder(() => json({ error: "invalid_grant" }, 400));
    await expect(
      refreshKimiCodingToken("refresh-1", identity, cnEndpoints, unrecoverable.fetch),
    ).resolves.toEqual({ error: "unrecoverable_refresh_error", code: "invalid_grant" });

    const transient = recorder(() => new Response("bad gateway", { status: 502 }));
    await expect(
      refreshKimiCodingToken("refresh-1", identity, cnEndpoints, transient.fetch),
    ).resolves.toBeNull();
  });
});

describe("Kimi adapter", () => {
  function build(respond: (request: Recorded) => Response | Promise<Response>) {
    const http = recorder(respond);
    const storage = new MemoryStorage();
    const vault = new CredentialVault(storage, new FakeCipher());
    const services = httpServices(http.fetch, { now: () => now })
      .value(CoreServices.storage, storage)
      .value(CoreServices.vault, vault);
    const adapter = new KimiAdapter(services, storage);
    const provisioner = new KimiAccountProvisioner(storage, vault, () => now);
    return {
      http,
      storage,
      vault,
      services,
      adapter,
      provisioner,
      flow: createKimiAuthFlow({ adapter, provisioner }),
    };
  }

  it("validates a Kimi Code API key against the matching regional usage endpoint", async () => {
    const { http, adapter } = build(() => json(usagePayload()));
    const cn = await adapter.createProvisioning("  sk-cn-key  ", "kimi-code-cn");
    expect(http.calls.map(call => call.url)).toEqual([
      "https://api.kimi.com/coding/v1/usages",
    ]);
    expect(cn).toMatchObject({
      authMethod: "api-key",
      offeringId: "kimi-code-cn",
      displayName: "Kimi Code 国内版",
      maskedIdentifier: "sk-cn-***",
      publicMetadata: {},
    });
    const fingerprint = createHash("sha256")
      .update("sk-cn-key")
      .digest("hex")
      .slice(0, 32);
    expect(cn.stableIdentity).toBe(`kimi-code:mainland-cn:${fingerprint}`);
    expect(cn.credentials).toEqual({
      version: 1,
      provider: "moonshot",
      authMethod: "api-key",
      expiresAt: null,
      secrets: { apiKey: "sk-cn-key" },
    });

    await adapter.createProvisioning("sk-global-key", "kimi-code-global");
    expect(http.calls[1]?.url).toBe("https://api.kimi.ai/coding/v1/usages");
    await expect(adapter.createProvisioning("key", "kimi-api-key")).rejects.toThrow(
      "Kimi Code 不提供接入点：kimi-api-key",
    );
    await expect(adapter.createProvisioning("   ", "kimi-code-cn")).rejects.toThrow(
      "请输入 Kimi Code API Key",
    );
  });

  it("reports rejected keys without echoing the upstream body", async () => {
    const { adapter } = build(
      () => new Response('{"error":"invalid token sk-kimi-secret"}', { status: 401 }),
    );
    const error = await adapter
      .createProvisioning("sk-kimi-secret", "kimi-code-cn")
      .catch((cause: unknown) => cause);
    expect(error).toMatchObject({
      code: "authentication",
      retryable: false,
      message: "Kimi Code 凭据无效或已失效，请重新接入",
    });
    expect(String((error as Error).message)).not.toContain("sk-kimi-secret");
  });

  it("runs the device-code login with a persisted device identity", async () => {
    const accessToken = jwt({
      sub: "user-42",
      exp: Math.floor(now.getTime() / 1000) + 3600,
    });
    const { http, storage, vault, flow } = build(({ url }) => {
      if (url.endsWith("/device_authorization")) {
        return json({
          device_code: "device-1",
          user_code: "KM-1234",
          verification_uri: "https://auth.kimi.com/coding/device",
          verification_uri_complete:
            "https://auth.kimi.com/coding/device?user_code=KM-1234",
          interval: 5,
          expires_in: 600,
        });
      }
      return json({
        access_token: accessToken,
        refresh_token: "refresh-1",
        expires_in: 3600,
      });
    });

    const started = await flow.start("kimi-code-cn", "device-code", {});
    if (started.status !== "pending") throw new Error("expected pending");
    expect(started).toMatchObject({
      interaction: "device-code",
      userCode: "KM-1234",
      verificationUri: "https://auth.kimi.com/coding/device?user_code=KM-1234",
      expiresAt: new Date(now.getTime() + 600_000).toISOString(),
    });
    const deviceId = storage.settings.get("provider.kimi.deviceId");
    expect(deviceId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(http.calls[0]?.url).toBe(cnEndpoints.deviceCodeUrl);
    // 默认是真实身份：不带官方 CLI 的平台 / 版本声明。
    expect(http.calls[0]?.headers.get("user-agent")).toBe(KIMI_CLIENT_USER_AGENT);
    expect(http.calls[0]?.headers.get("x-msh-platform")).toBeNull();
    expect(http.calls[0]?.headers.get("x-msh-device-id")).toBe(deviceId);

    const saved = await started.finish();
    expect(saved).toMatchObject({
      provider: "moonshot",
      offeringId: "kimi-code-cn",
      authMethod: "device-code",
      stableIdentity: "kimi-code:mainland-cn:user-42",
      displayName: "Kimi Code 国内版",
      maskedIdentifier: "us***42",
    });
    expect(saved.publicMetadata).toEqual({
      deviceId,
      deviceName: expect.any(String),
      deviceModel: expect.any(String),
      osVersion: expect.any(String),
    });
    expect(http.calls[1]?.url).toBe(cnEndpoints.tokenUrl);
    expect(http.calls[1]?.headers.get("x-msh-device-id")).toBe(deviceId);
    expect(http.calls[1]?.body.get("device_code")).toBe("device-1");
    expect(await vault.load(saved.id)).toMatchObject({
      expiresAt: new Date(now.getTime() + 3_600_000).toISOString(),
      secrets: { accessToken, refreshToken: "refresh-1" },
    });

    await expect(flow.start("kimi-code-cn", "browser-oauth", {})).rejects.toThrow(
      "Kimi Code 不支持接入方式：browser-oauth",
    );
    await expect(flow.start("kimi-api-key", "device-code", {})).rejects.toThrow(
      "Kimi Code 不提供接入点：kimi-api-key",
    );
  });

  it("records the compatibility choice per account and reuses the device identity", async () => {
    const accessToken = jwt({ sub: "user-42" });
    const { http, storage, flow } = build(({ url }) =>
      url.endsWith("/device_authorization")
        ? json({
            device_code: "device-1",
            user_code: "KM-1234",
            verification_uri_complete:
              "https://auth.kimi.ai/coding/device?user_code=KM-1234",
            expires_in: 600,
          })
        : json({ access_token: accessToken, refresh_token: "refresh-1" }),
    );
    storage.settings.save("provider.kimi.deviceId", "persisted-device-id");

    const started = await flow.start("kimi-code-global", "device-code", {
      options: { [KIMI_CLI_IDENTITY_OPTION_KEY]: true },
    });
    if (started.status !== "pending") throw new Error("expected pending");
    expect(http.calls[0]?.url).toBe(globalEndpoints.deviceCodeUrl);
    expect(http.calls[0]?.headers.get("x-msh-platform")).toBe("kimi_code_cli");
    expect(http.calls[0]?.headers.get("x-msh-device-id")).toBe("persisted-device-id");

    const saved = await started.finish();
    expect(saved.offeringId).toBe("kimi-code-global");
    expect(saved.stableIdentity).toBe("kimi-code:global:user-42");
    expect(saved.publicMetadata.clientIdentity).toBe("kimi-code-cli");
    expect(http.calls[1]?.url).toBe(globalEndpoints.tokenUrl);
    expect(http.calls[1]?.headers.get("x-msh-platform")).toBe("kimi_code_cli");
    expect(storage.settings.get("provider.kimi.deviceId")).toBe("persisted-device-id");
  });

  it("polls until the user authorizes, then stops on cancel or expiry", async () => {
    vi.useFakeTimers();
    let polls = 0;
    const accessToken = jwt({ sub: "user-42" });
    const { flow } = build(({ url }) => {
      if (url.endsWith("/device_authorization")) {
        return json({
          device_code: "device-1",
          user_code: "KM-1234",
          verification_uri_complete:
            "https://auth.kimi.com/coding/device?user_code=KM-1234",
          interval: 1,
          expires_in: 600,
        });
      }
      polls += 1;
      return polls < 2
        ? json({ error: "authorization_pending" }, 400)
        : json({ access_token: accessToken, refresh_token: "refresh-1" });
    });
    const started = await flow.start("kimi-code-cn", "device-code", {});
    if (started.status !== "pending") throw new Error("expected pending");
    const finishing = started.finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(polls).toBe(1);
    await vi.advanceTimersByTimeAsync(1_000);
    // 第二次轮询返回令牌：不再等待下一个间隔。
    await expect(finishing).resolves.toMatchObject({
      stableIdentity: "kimi-code:mainland-cn:user-42",
    });
    expect(polls).toBe(2);

    // 一直等待授权时，取消会中断轮询。
    const waiting = build(({ url }) =>
      url.endsWith("/device_authorization")
        ? json({
            device_code: "device-2",
            user_code: "KM-5678",
            verification_uri_complete:
              "https://auth.kimi.com/coding/device?user_code=KM-5678",
            interval: 30,
          })
        : json({ error: "authorization_pending" }, 400),
    );
    const pending = await waiting.flow.start("kimi-code-cn", "device-code", {});
    if (pending.status !== "pending") throw new Error("expected pending");
    const cancelled = pending.finish();
    await vi.advanceTimersByTimeAsync(0);
    pending.cancel();
    await expect(cancelled).rejects.toThrow("Kimi Code 授权已取消");
  });

  it("refreshes OAuth tokens with the persisted identity and leaves API keys alone", async () => {
    let response: (request: Recorded) => Response = () =>
      json({
        access_token: "new-access",
        refresh_token: "new-refresh",
        expires_in: 3600,
      });
    const { http, adapter } = build(request => response(request));
    const keyAccount = account({
      id: "kimi-key",
      authMethod: "api-key",
      publicMetadata: {},
    });
    const keyEnvelope = envelope(keyAccount, { apiKey: "sk-kimi" }, null);
    expect(adapter.canUseCurrentCredentials(keyAccount, keyEnvelope)).toBe(true);
    await expect(
      adapter.refreshCredentials(keyAccount, keyEnvelope, true),
    ).resolves.toEqual({
      envelope: keyEnvelope,
      changed: false,
    });
    expect(http.calls).toEqual([]);

    const globalAccount = account({ offeringId: "kimi-code-global" });
    const expiring = envelope(globalAccount, {
      accessToken: "old",
      refreshToken: "refresh-1",
    });
    expect(adapter.canUseCurrentCredentials(globalAccount, expiring)).toBe(true);
    const soon = envelope(
      globalAccount,
      { accessToken: "old", refreshToken: "refresh-1" },
      new Date(now.getTime() + 60_000).toISOString(),
    );
    expect(adapter.canUseCurrentCredentials(globalAccount, soon)).toBe(false);

    const refreshed = await adapter.refreshCredentials(globalAccount, soon);
    expect(refreshed.changed).toBe(true);
    expect(refreshed.envelope).toMatchObject({
      expiresAt: new Date(now.getTime() + 3_600_000).toISOString(),
      secrets: { accessToken: "new-access", refreshToken: "new-refresh" },
    });
    expect(http.calls[0]?.url).toBe(globalEndpoints.tokenUrl);
    expect(http.calls[0]?.headers.get("x-msh-device-id")).toBe(identity.deviceId);
    expect(http.calls[0]?.headers.get("x-msh-platform")).toBeNull();

    response = () => json({ error: "invalid_grant" }, 400);
    await expect(
      adapter.refreshCredentials(globalAccount, soon, true),
    ).rejects.toMatchObject({
      code: "authentication",
      message: "Kimi Code 授权已失效，请重新接入",
    });
    response = () => new Response("bad gateway", { status: 502 });
    await expect(
      adapter.refreshCredentials(globalAccount, soon, true),
    ).rejects.toMatchObject({
      code: "network",
      retryable: true,
    });

    const compatAccount = account({
      publicMetadata: { ...account().publicMetadata, clientIdentity: "kimi-code-cli" },
    });
    response = () => json({ access_token: "a2" });
    await adapter.refreshCredentials(
      compatAccount,
      envelope(compatAccount, { accessToken: "a1", refreshToken: "r1" }),
      true,
    );
    expect(http.calls.at(-1)?.headers.get("x-msh-platform")).toBe("kimi_code_cli");
    expect(http.calls.at(-1)?.body.get("refresh_token")).toBe("r1");
  });

  it("normalizes quota windows, booster wallet extras and failures", async () => {
    let response: () => Response = () => Response.json(usagePayload(activeWallet));
    const { adapter } = build(() => response());
    const owner = account();
    const snapshot = await adapter.fetchUsage(
      owner,
      envelope(owner, { accessToken: "token" }),
    );
    expect(snapshot).toMatchObject({
      accountId: owner.id,
      plan: "Allegro",
      overallRemainingPercentage: 19,
      fetchedAt: now.toISOString(),
      extraCredits: {
        labelKey: "addon-pack",
        kind: "aggregate",
        entries: [
          {
            balance: {
              kind: "money",
              currency: "CNY",
              remainingCents: 1234,
              totalCents: null,
            },
          },
        ],
      },
      resetCredits: null,
    });
    expect(snapshot.groups[0]?.quotas).toEqual([
      {
        key: "code_7d",
        displayName: "Code · 7d",
        windowSeconds: 604_800,
        used: 400,
        total: 1000,
        remaining: 600,
        remainingPercentage: 60,
        resetAt: "2099-08-03T05:20:51.000Z",
        unlimited: false,
        rawAmounts: true,
      },
      {
        key: "code_5h",
        displayName: "Code · 5h",
        windowSeconds: 18_000,
        used: 81,
        total: 100,
        remaining: 19,
        remainingPercentage: 19,
        resetAt: "2099-08-01T13:38:00.000Z",
        unlimited: false,
        rawAmounts: true,
      },
    ]);
    expect(snapshot.extras).toEqual([
      { key: "extra-usage", value: "已启用" },
      { key: "monthly-used", value: "¥2.34" },
      { key: "monthly-limit", value: "¥50.00" },
    ]);
    const serialized = JSON.stringify(snapshot);
    expect(serialized).not.toContain("must-not-be-exposed");
    expect(serialized).not.toContain("token");

    // utilization 回退形态是百分比合成刻度，且月度上限未启用时显示“不限”。
    response = () =>
      Response.json({
        user: { membership: { level: "LEVEL_PLUS" } },
        five_hour: { utilization: 30, resets_at: "2099-08-01T13:38:00Z" },
        boosterWallet: {
          balance: { type: "BOOSTER", amountLeft: 0 },
          monthlyChargeLimitEnabled: false,
          monthlyChargeLimit: { priceInCents: 10000, currency: "CNY" },
          status: "STATUS_FROZEN",
        },
      });
    const fallback = await adapter.fetchUsage(
      owner,
      envelope(owner, { accessToken: "token" }),
    );
    expect(fallback.plan).toBe("plus");
    expect(fallback.groups[0]?.quotas).toEqual([
      {
        key: "session (5h)",
        displayName: null,
        windowSeconds: 18_000,
        used: 70,
        total: 100,
        remaining: 30,
        remainingPercentage: 30,
        resetAt: "2099-08-01T13:38:00.000Z",
        unlimited: false,
        rawAmounts: false,
      },
    ]);
    expect(fallback.extraCredits?.entries[0]?.balance).toMatchObject({
      remainingCents: 0,
      currency: "CNY",
    });
    expect(fallback.extras).toEqual([
      { key: "extra-usage", value: "已冻结" },
      { key: "monthly-used", value: "¥0.00" },
      { key: "monthly-limit", value: "不限" },
    ]);

    // 有等级但没有窗口（如 Go）：保留上游等级，用量区为空。
    response = () => json({ user: { membership: { level: "LEVEL_BASIC" } } });
    const tiered = await adapter.fetchUsage(
      owner,
      envelope(owner, { accessToken: "token" }),
    );
    expect(tiered).toMatchObject({ plan: "Moderato", overallRemainingPercentage: null });
    expect(tiered.groups[0]?.quotas).toEqual([]);
    expect(tiered.extras).toEqual([{ key: "extra-usage", value: "不可用" }]);

    // 2026-12-02 真实账号验证（Free，设备码登录）：既没有等级也没有任何窗口。
    // 套餐归为 Free，公开快照解析出目录档位，界面在用量区说明“暂无额度信息”。
    response = () => json({});
    const free = await adapter.fetchUsage(
      owner,
      envelope(owner, { accessToken: "token" }),
    );
    expect(free).toMatchObject({ plan: "free", overallRemainingPercentage: null });
    expect(free.groups[0]?.quotas).toEqual([]);
    expect(free.extraCredits).toBeNull();
    expect(free.extras).toEqual([{ key: "extra-usage", value: "不可用" }]);
    expect(toPublicUsage(free, "kimi-code-cn")).toMatchObject({
      planKey: "free",
      planLabel: "Free",
      planLegacy: false,
    });

    // 新版套餐的比例池：有窗口但没有等级时不改写成 Free，套餐标签留空而不是未识别。
    response = () => json(ratioPoolPayload);
    const pooled = await adapter.fetchUsage(
      owner,
      envelope(owner, { accessToken: "token" }),
    );
    expect(pooled.plan).toBe("");
    expect(pooled.overallRemainingPercentage).toBe(75);
    expect(pooled.groups[0]?.quotas).toEqual([
      {
        key: "code_5h",
        displayName: "Code · 5h",
        windowSeconds: 18_000,
        used: 25,
        total: 100,
        remaining: 75,
        remainingPercentage: 75,
        resetAt: "2026-09-16T20:15:44.757Z",
        unlimited: false,
        rawAmounts: true,
      },
      {
        key: "month_total",
        displayName: "Kimi · Monthly total",
        windowSeconds: 2_592_000,
        used: 0.56,
        total: 100,
        remaining: 99.44,
        remainingPercentage: 99.44,
        resetAt: "2026-10-17T00:00:00.000Z",
        unlimited: false,
        rawAmounts: false,
      },
    ]);
    expect(pooled.extras).toEqual([
      { key: "month-code-share", value: "0%" },
      { key: "extra-usage", value: "不可用" },
    ]);
    expect(toPublicUsage(pooled, "kimi-code-cn")).toMatchObject({
      planKey: null,
      planLabel: null,
    });
    response = () =>
      json({
        usages: {
          limit_month_total: { used_ratio: 0.5 },
          limit_month_code: { used_ratio: 0.0426 },
        },
      });
    expect(
      (await adapter.fetchUsage(owner, envelope(owner, { accessToken: "token" })))
        .extras[0],
    ).toEqual({ key: "month-code-share", value: "4.3%" });

    // 只剩未知键：形态漂移保持可见，不伪装成“暂无额度信息”。
    response = () => json({ data: { limits: [] } });
    await expect(
      adapter.fetchUsage(owner, envelope(owner, { accessToken: "token" })),
    ).rejects.toMatchObject({
      code: "upstream",
      retryable: true,
      message: "Kimi Code 用量返回形态未识别：data",
    });

    response = () => new Response('{"error":"token rejected"}', { status: 401 });
    await expect(
      adapter.fetchUsage(owner, envelope(owner, { accessToken: "token" })),
    ).rejects.toMatchObject({
      code: "authentication",
      message: "Kimi Code 凭据无效或已失效，请重新接入",
    });
    response = () => new Response("secret-upstream-body", { status: 500 });
    await expect(
      adapter.fetchUsage(owner, envelope(owner, { accessToken: "token" })),
    ).rejects.toMatchObject({
      code: "upstream",
      retryable: true,
      message: "Kimi Code 用量请求失败",
    });
    response = () => {
      throw new TypeError("fetch failed");
    };
    await expect(
      adapter.fetchUsage(owner, envelope(owner, { accessToken: "token" })),
    ).rejects.toMatchObject({
      code: "network",
      retryable: true,
    });
    await expect(
      adapter.fetchUsage(owner, envelope(owner, {}, null)),
    ).rejects.toMatchObject({
      code: "authentication",
    });
  });
});

describe("Kimi model policy", () => {
  const facts = {
    reasoningMode: "effort" as const,
    effortLevels: ["low", "high", "max"],
    defaultEffort: "max",
  };

  it("keeps the Kimi Code subscription offerings route-less", () => {
    for (const offeringId of ["kimi-code-cn", "kimi-code-global"]) {
      const owner = account({ offeringId });
      expect(resolveModelRoutes(owner)).toEqual([]);
      expect(getBuiltInModelPolicy({ providerId: "moonshot", offeringId })).toEqual({
        offeringId,
      });
    }
    const api = account({ offeringId: "kimi-api-key", authMethod: "api-key" });
    expect(resolveModelRoutes(api).map(route => route.protocol)).toEqual([]);
  });

  it("compiles pay-as-you-go requests with fixed sampling and always-on thinking", () => {
    // ModelParameters 的必填上下文 / 输出上限与采样约束无关，这里统一给基线值。
    const parameters = (overrides: Partial<ModelParameters> = {}): ModelParameters => ({
      effort: "max",
      contextWindow: 1_048_576,
      maxOutputTokens: 4096,
      ...overrides,
    });
    const context = (
      protocol: "openai-chat" | "openai-responses" | "anthropic-messages",
    ) => ({
      providerId: "moonshot",
      offeringId: "kimi-api-key",
      protocol,
      route: {
        protocol,
        baseUrl: "https://api.moonshot.cn/v1",
        protocolVersion: null,
        bindingRevision: "v1",
      },
      facts,
    });
    const transform = kimiApiKeyModelPolicy.transformRequestPlan!;
    const plan = transform(
      buildBaseRequestPlan("kimi-k3", facts, parameters({ temperature: 0.3, topP: 0.9 })),
      context("openai-chat"),
    );
    expect(plan.parameters).toEqual({
      effort: "max",
      contextWindow: 1_048_576,
      maxOutputTokens: 4096,
      temperature: null,
      topP: null,
    });
    expect(plan.warnings).toEqual([
      { code: "fixed-sampling", message: expect.stringContaining("服务端固定") },
    ]);
    expect(plan.constraints.forbiddenFields).toContain("thinking");
    const draft = encodeProtocolDraft(
      plan,
      context("openai-chat").route,
      "Hello",
      kimiApiKeyModelPolicy.transformModelFacts!(facts, {
        providerId: "moonshot",
        offeringId: "kimi-api-key",
        protocol: "openai-chat",
        operation: "chat",
        modelId: "kimi-k3",
      }),
    );
    expect(draft.relativePath).toBe("chat/completions");
    expect(draft.body).toMatchObject({
      model: "kimi-k3",
      reasoning_effort: "max",
      max_completion_tokens: 4096,
    });
    expect(draft.body).not.toHaveProperty("temperature");
    expect(draft.body).not.toHaveProperty("top_p");

    expect(() =>
      transform(
        buildBaseRequestPlan(
          "kimi-k3",
          facts,
          parameters({ effort: null, thinkingEnabled: false }),
        ),
        context("openai-chat"),
      ),
    ).toThrow("思考始终开启");
    expect(() =>
      transform(
        buildBaseRequestPlan("kimi-k3", facts, parameters({ effort: "xhigh" })),
        context("openai-chat"),
      ),
    ).toThrow("low / high / max");
    // 非 Chat 协议不额外禁止 thinking 字段（官方只声明 Chat Completions 不支持开关）。
    expect(
      transform(
        buildBaseRequestPlan("kimi-k3", facts, parameters({ effort: "low" })),
        context("anthropic-messages"),
      ).constraints.forbiddenFields,
    ).not.toContain("thinking");
    // 原生代理的固定采样字段由约束显式拒绝。
    const native = transform(
      buildBaseRequestPlan("kimi-k3", facts, parameters({ effort: "low" })),
      context("openai-responses"),
    );
    expect(native.constraints.forbiddenFields).toEqual(
      expect.arrayContaining([
        "temperature",
        "top_p",
        "n",
        "presence_penalty",
        "frequency_penalty",
      ]),
    );
    expect(native.constraints.forbiddenFields).not.toContain("thinking");
    // 未设置采样参数时不产生告警。
    expect(
      transform(
        buildBaseRequestPlan("kimi-k3", facts, parameters()),
        context("openai-chat"),
      ).warnings,
    ).toEqual([]);
  });

  it("uses Bearer for the Messages endpoint and marks full reasoning output", () => {
    const auth = kimiApiKeyModelPolicy.transformAuthHeaders!;
    const base = {
      account: account({ offeringId: "kimi-api-key", authMethod: "api-key" }),
      envelope: envelope(account(), { apiKey: "sk-moonshot" }),
      operation: "chat" as const,
      modelId: "kimi-k3",
      secret: "sk-moonshot",
    };
    expect(
      auth(
        { "x-api-key": "sk-moonshot", "anthropic-version": "2023-06-01" },
        { ...base, route: { protocol: "anthropic-messages" } as never },
      ),
    ).toEqual({ "anthropic-version": "2023-06-01", Authorization: "Bearer sk-moonshot" });
    expect(
      auth(
        { "x-api-key": "<redacted>" },
        { ...base, envelope: null, route: { protocol: "anthropic-messages" } as never },
      ),
    ).toEqual({ Authorization: "<redacted>" });
    // 自定义供应商显式选择鉴权头时尊重其选择；OpenAI 族协议保持原样。
    const openAi = { Authorization: "Bearer sk-moonshot" };
    expect(
      auth(openAi, { ...base, route: { protocol: "openai-chat" } as never }),
    ).toEqual(openAi);
    expect(
      auth(
        { "x-api-key": "k" },
        {
          ...base,
          route: {
            protocol: "anthropic-messages",
            familyPolicy: { authentication: "x-api-key" },
          } as never,
        },
      ),
    ).toEqual({ "x-api-key": "k" });

    const modelFacts = kimiApiKeyModelPolicy.transformModelFacts!;
    const context = {
      providerId: "moonshot",
      offeringId: "kimi-api-key",
      protocol: "openai-chat" as const,
      operation: "chat" as const,
      modelId: "kimi-k3",
    };
    expect(modelFacts({ reasoningMode: "effort" }, context).reasoningOutputMode).toBe(
      "full",
    );
    expect(modelFacts({ reasoningMode: "none" }, context).reasoningOutputMode).toBe(
      "none",
    );
    expect(
      modelFacts(
        { reasoningMode: "effort" },
        { ...context, operation: "image-generation" },
      ),
    ).toEqual({
      reasoningMode: "effort",
    });
  });
});
