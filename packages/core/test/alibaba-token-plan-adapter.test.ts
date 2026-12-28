import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ALIBABA_CLIENT_USER_AGENT,
  ALIYUN_QIANWEN_CLI_IDENTITY_OPTION_KEY,
  AliyunTokenPlanAdapter,
  AliyunTokenPlanProvisioner,
  AuthCoordinator,
  CoreServices,
  CredentialVault,
  MemoryStorage,
  ProviderRegistry,
  QIANWEN_ACCOUNT_INFO_URL,
  QIANWEN_CLI_IDENTITY,
  QIANWEN_CLI_USER_AGENT,
  QIANWEN_CS_DATA_API,
  QIANWEN_CS_DATA_API_URL,
  QIANWEN_DEVICE_CODE_URL,
  QIANWEN_DEVICE_TOKEN_URL,
  QIANWEN_FLAT_API_URL,
  alibabaDescriptor,
  callQianwenCsDataApi,
  callQianwenFlatApi,
  createAlibabaProvider,
  createAliyunTokenPlanAuthFlow,
  decodeSharedCredential,
  encodeSharedCredential,
  fetchAliyunPersonalTokenPlanStatus,
  issueQianwenCliAccessToken,
  parsePersonalQuotaConfig,
  parsePersonalSubscription,
  parsePersonalUsage,
  pollQianwenDeviceToken,
  readQianwenJwtClaims,
  recordFormat,
  requestQianwenDeviceCode,
  sharedCredentialMetadata,
  subscriptionClaims,
  subscriptionUsageEligibility,
  toPublicProviderDescriptor,
  toPublicUsage,
  type Account,
  type CredentialCipherPort,
  type CredentialEnvelope,
  type QianwenBusinessEnvelope,
  type QianwenManagementClient,
} from "../src/internal.js";
import { httpServices } from "./service-helpers.js";

// 协议夹具按 `@qianwenai/qianwen-cli@1.15.0` 构建产物的解析逻辑反推，是合成数据而非真实账号
// 返回；真实账号核对列在专项实施方案的待验项里。
const now = new Date("2026-12-22T08:00:00.000Z");
const dayMs = 86_400_000;
const offeringId = "aliyun-token-plan-subscription";
const deviceIdSettingKey = "provider.alibaba.deviceId";
const verificationUrl = "https://www.qianwenai.com/cli/device?code=QW-1234";

const deviceCodeResponse = {
  Success: true,
  Data: {
    Token: "device-token-1",
    VerificationUrl: verificationUrl,
    ExpiresIn: 600,
    Interval: 5,
  },
};

function tokenComplete(
  accessToken: string,
  expireTime: unknown = new Date(now.getTime() + dayMs).toISOString(),
) {
  return {
    Success: true,
    Data: {
      Status: "complete",
      Credentials: {
        AccessToken: accessToken,
        ExpireTime: expireTime,
        User: {
          Id: "user-1",
          Email: "must-not-be-exposed@example.invalid",
          AliyunId: "1234567890",
        },
      },
    },
  };
}

/** 控制台网关的三层信封：网关状态 → DataV2.ret → 业务信封。 */
function csData(
  business: unknown,
  ret = "SUCCESS::",
  gateway: Record<string, unknown> = {},
) {
  return {
    code: "200",
    successResponse: true,
    data: {
      success: true,
      errorCode: "",
      ...gateway,
      DataV2: { ret: [ret], data: business },
    },
  };
}

/** 业务信封；不带 `data` 键表示未订阅，与 `data: null`（未确认）区分。 */
function businessEnvelope(data?: unknown): QianwenBusinessEnvelope {
  const envelope: QianwenBusinessEnvelope = { code: "SUCCESS", success: true };
  return data === undefined ? envelope : { ...envelope, data };
}

const subscriptionData = {
  status: "VALID",
  instanceCode: "inst-1",
  specCode: "pro",
  remainingDays: 45,
  startTime: now.getTime() - 10 * dayMs,
  endTime: now.getTime() + 45 * dayMs,
  autoRenewFlag: true,
};
const quotaConfigData = {
  lite: { monthly: 20_000 },
  essential: { monthly: 45_000 },
  standard: { monthly: 80_000 },
  pro: { monthly: 200_000 },
};
const usageData = {
  per1MonthPercentage: 0.375,
  per1MonthResetTime: now.getTime() + 20 * dayMs,
  per1MonthUsedCredits: 75_000,
  per1MonthTotalCredits: 200_000,
  promoUsedCredits: 0,
  promoTotalCredits: 0,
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
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "none" })}.${encode(payload)}.signature`;
}

function json(value: unknown, status = 200): Response {
  return Response.json(value, { status });
}

interface Recorded {
  url: URL;
  headers: Headers;
  body: string;
}

function recorder(respond: (request: Recorded) => Response | Promise<Response>): {
  fetch: typeof fetch;
  calls: Recorded[];
} {
  const calls: Recorded[] = [];
  const fetchImpl = async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const request: Recorded = {
      url: new URL(String(input)),
      headers: new Headers(init?.headers),
      body: String(init?.body ?? ""),
    };
    calls.push(request);
    return respond(request);
  };
  return { fetch: fetchImpl as typeof fetch, calls };
}

type ManagementRequest = {
  kind: "flat" | "cs-data";
  /** Flat API 的 action，或控制台网关的 api。 */
  name: string;
  body: Record<string, unknown>;
  form: URLSearchParams;
  authorization: string | null;
};

function management(
  respond: (request: ManagementRequest) => Response | Promise<Response>,
): (request: Recorded) => Response | Promise<Response> {
  return request => {
    const shared = {
      form: new URLSearchParams(),
      authorization: request.headers.get("authorization"),
    };
    if (request.url.toString() === QIANWEN_FLAT_API_URL) {
      const body = JSON.parse(request.body) as Record<string, unknown>;
      return respond({ ...shared, kind: "flat", name: String(body.action), body });
    }
    if (`${request.url.origin}${request.url.pathname}` === QIANWEN_CS_DATA_API_URL) {
      const form = new URLSearchParams(request.body);
      const params = JSON.parse(form.get("params") ?? "{}") as Record<string, unknown>;
      return respond({
        ...shared,
        form,
        kind: "cs-data",
        name: String(params.Api),
        body: params,
      });
    }
    return new Response("unexpected request", { status: 500 });
  };
}

function build(respond: (request: Recorded) => Response | Promise<Response>) {
  const http = recorder(respond);
  const storage = new MemoryStorage();
  const vault = new CredentialVault(storage, new FakeCipher());
  const services = httpServices(http.fetch, { now: () => now })
    .value(CoreServices.storage, storage)
    .value(CoreServices.vault, vault);
  const adapter = new AliyunTokenPlanAdapter(services, storage);
  const provisioner = new AliyunTokenPlanProvisioner(storage, vault, () => now);
  return {
    http,
    storage,
    vault,
    services,
    adapter,
    provisioner,
    flow: createAliyunTokenPlanAuthFlow({ adapter, provisioner, storage }),
  };
}

function account(overrides: Partial<Account> = {}): Account {
  return {
    id: "aliyun-1",
    provider: "alibaba",
    offeringId,
    authMethod: "device-code",
    stableIdentity: "aliyun-token-plan:1234567890",
    displayName: "百炼 / 千问 Token Plan",
    maskedIdentifier: "12***90",
    enabled: true,
    credentialState: "available",
    publicMetadata: { deviceId: "device-1" },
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

/** 个人版订阅查询的默认应答：签发一次二级令牌，再依次返回订阅、额度配置、用量与加油包。 */
function personalPlanResponses(
  overrides: {
    subscription?: unknown;
    quotaConfig?: unknown;
    usage?: unknown;
    addons?: unknown;
  } = {},
): (request: ManagementRequest) => Response {
  // 未提供的项用默认值；显式 `null` 原样返回（订阅为 null 表示成功响应不带 data 键）。
  const pick = (key: keyof typeof overrides, fallback: unknown) =>
    Object.hasOwn(overrides, key) ? overrides[key] : fallback;
  return request => {
    if (request.kind === "flat")
      return json({
        code: "200",
        successResponse: true,
        data: { cliAccessToken: "console-token-1" },
      });
    if (request.name === QIANWEN_CS_DATA_API.subscription) {
      const data = pick("subscription", subscriptionData);
      return json(csData(data === null ? businessEnvelope() : businessEnvelope(data)));
    }
    if (request.name === QIANWEN_CS_DATA_API.quotaConfig) {
      return json(csData(businessEnvelope(pick("quotaConfig", quotaConfigData))));
    }
    if (request.name === QIANWEN_CS_DATA_API.addons) {
      return json(
        csData(
          businessEnvelope(
            pick("addons", { pageNum: 1, pageSize: 50, total: 0, items: [] }),
          ),
        ),
      );
    }
    return json(csData(businessEnvelope(pick("usage", usageData))));
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("qianwen device flow leaf", () => {
  it("requests a device code over POST with PKCE and the caller's identity", async () => {
    const http = recorder(() => json(deviceCodeResponse));
    const result = await requestQianwenDeviceCode("device-1", http.fetch, {
      userAgent: "astra-conductor",
    });
    const request = http.calls[0]!;
    expect(`${request.url.origin}${request.url.pathname}`).toBe(QIANWEN_DEVICE_CODE_URL);
    expect(request.url.searchParams.get("client_id")).toBe("device-1");
    expect(request.url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(request.url.searchParams.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(request.body).toBe("");
    expect(request.headers.get("user-agent")).toBe("astra-conductor");
    expect(result).toMatchObject({
      deviceToken: "device-token-1",
      verificationUrl,
      expiresIn: 600,
      intervalSec: 5,
    });
    // challenge 是 verifier 的 S256 摘要，轮询时靠它配对。
    const { createHash } = await import("node:crypto");
    expect(
      createHash("sha256").update(result.codeVerifier, "ascii").digest("base64url"),
    ).toBe(request.url.searchParams.get("code_challenge"));
    expect(result.codeVerifier).toMatch(/^[A-Za-z0-9_-]{43}$/);

    await requestQianwenDeviceCode("device-1", http.fetch, {
      userAgent: QIANWEN_CLI_USER_AGENT,
    });
    expect(http.calls[1]?.headers.get("user-agent")).toBe(QIANWEN_CLI_USER_AGENT);
  });

  it("rejects unsafe verification links and malformed device code responses", async () => {
    for (const VerificationUrl of [
      "javascript:alert(1)",
      "http://evil.example/verify",
      "https://user:pass@qianwenai.com/verify",
      "https://www.qianwenai.com/\nverify",
    ]) {
      const http = recorder(() =>
        json({
          ...deviceCodeResponse,
          Data: { ...deviceCodeResponse.Data, VerificationUrl },
        }),
      );
      await expect(
        requestQianwenDeviceCode("device-1", http.fetch, {
          userAgent: "astra-conductor",
        }),
      ).rejects.toMatchObject({
        code: "upstream",
        message: "千问设备授权返回的验证链接无效",
      });
    }
    for (const payload of [
      { Success: false, Data: deviceCodeResponse.Data },
      { Success: true, Data: { ...deviceCodeResponse.Data, Token: "" } },
      { Success: true, Data: { ...deviceCodeResponse.Data, ExpiresIn: "600" } },
      { Success: true, Data: { ...deviceCodeResponse.Data, Interval: null } },
      null,
    ]) {
      const http = recorder(() => json(payload));
      await expect(
        requestQianwenDeviceCode("device-1", http.fetch, {
          userAgent: "astra-conductor",
        }),
      ).rejects.toMatchObject({
        code: "upstream",
        message: "千问设备授权返回形态未识别",
      });
    }
    const upstream = recorder(
      () => new Response("secret-upstream-body", { status: 502 }),
    );
    const error = await requestQianwenDeviceCode("device-1", upstream.fetch, {
      userAgent: "astra-conductor",
    }).catch((cause: unknown) => cause);
    expect(error).toMatchObject({ code: "upstream", retryable: true });
    expect(String((error as Error).message)).not.toContain("secret-upstream-body");
    const offline = recorder(() => {
      throw new TypeError("fetch failed");
    });
    await expect(
      requestQianwenDeviceCode("device-1", offline.fetch, {
        userAgent: "astra-conductor",
      }),
    ).rejects.toMatchObject({ code: "network", retryable: true });
  });

  it("polls with the device token and verifier, classifying both error transports", async () => {
    const authorization = { deviceToken: "device-token-1", codeVerifier: "verifier-1" };
    const http = recorder(() => json({ Data: { Status: "authorization_pending" } }));
    await expect(
      pollQianwenDeviceToken(authorization, "device-1", http.fetch, {
        userAgent: "astra-conductor",
      }),
    ).resolves.toEqual({ status: "pending" });
    const request = http.calls[0]!;
    expect(`${request.url.origin}${request.url.pathname}`).toBe(QIANWEN_DEVICE_TOKEN_URL);
    expect(request.url.searchParams.get("client_id")).toBe("device-1");
    expect(request.url.searchParams.get("token")).toBe("device-token-1");
    expect(request.url.searchParams.get("code_verifier")).toBe("verifier-1");
    expect(request.body).toBe("");

    const poll = async (respond: () => Response) =>
      pollQianwenDeviceToken(authorization, "device-1", recorder(respond).fetch, {
        userAgent: "astra-conductor",
      });
    // 未知的等待态与 pending 一样继续轮询。
    expect(await poll(() => json({ Data: { Status: "Queued" } }))).toEqual({
      status: "pending",
    });
    expect(await poll(() => json({ status: "slow_down" }))).toEqual({
      status: "slow_down",
    });
    expect(await poll(() => json({ Data: { Status: "access_denied" } }))).toEqual({
      status: "access_denied",
    });
    // HTTP 4xx 加错误文本是另一种失败态表达。
    expect(
      await poll(() => new Response("device code expired", { status: 400 })),
    ).toEqual({
      status: "expired_token",
    });
    expect(
      await poll(() => new Response("access_denied by user", { status: 403 })),
    ).toEqual({
      status: "access_denied",
    });
    expect(
      await poll(() => new Response("slow_down: poll too fast", { status: 429 })),
    ).toEqual({
      status: "slow_down",
    });
    const unknown = await poll(
      () => new Response("secret-upstream-body", { status: 400 }),
    ).catch((cause: unknown) => cause);
    expect(unknown).toMatchObject({ code: "upstream", retryable: true });
    expect(String((unknown as Error).message)).not.toContain("secret-upstream-body");

    const accessToken = jwt({ aliyun_id: "1234567890", sub: "user-1" });
    expect(await poll(() => json(tokenComplete(accessToken)))).toEqual({
      status: "complete",
      credentials: {
        accessToken,
        expiresAtMs: now.getTime() + dayMs,
        user: {
          id: "user-1",
          email: "must-not-be-exposed@example.invalid",
          aliyunId: "1234567890",
        },
      },
    });
    // snake_case 信封同样接受；ExpireTime 兼容毫秒时间戳。
    expect(
      await poll(() =>
        json({
          status: "complete",
          credentials: {
            access_token: accessToken,
            expire_time: now.getTime() + dayMs,
            user: { id: "user-1", organization: "org-1" },
          },
        }),
      ),
    ).toMatchObject({
      status: "complete",
      credentials: {
        expiresAtMs: now.getTime() + dayMs,
        user: { id: "user-1", aliyunId: "org-1" },
      },
    });
    // 授权完成却没有凭据，或有效期无法识别：都不猜。
    await expect(
      poll(() => json({ Data: { Status: "complete" } })),
    ).rejects.toMatchObject({
      code: "upstream",
    });
    expect(
      await poll(() => json(tokenComplete(accessToken, "not-a-date"))),
    ).toMatchObject({ status: "complete", credentials: { expiresAtMs: null } });
  });

  it("reads unverified JWT claims only as an identity fallback", () => {
    expect(readQianwenJwtClaims(jwt({ aliyun_id: "1234567890", sub: "user-1" }))).toEqual(
      {
        aliyunId: "1234567890",
        sub: "user-1",
      },
    );
    expect(readQianwenJwtClaims(jwt({ sub: "user-1" }))).toEqual({ sub: "user-1" });
    expect(readQianwenJwtClaims("opaque-token")).toBeNull();
    expect(readQianwenJwtClaims("a.###.c")).toBeNull();
  });
});

describe("qianwen management API leaf", () => {
  const presentation = { userAgent: "astra-conductor" };

  it("calls the Flat API with a signed management token and returns the envelope data", async () => {
    const http = recorder(() =>
      json({
        code: "200",
        successResponse: true,
        data: { cliAccessToken: "console-token-1" },
      }),
    );
    await expect(
      issueQianwenCliAccessToken("management-token", http.fetch, presentation),
    ).resolves.toBe("console-token-1");
    const request = http.calls[0]!;
    expect(request.url.toString()).toBe(QIANWEN_FLAT_API_URL);
    expect(request.headers.get("authorization")).toBe("Bearer management-token");
    expect(request.headers.get("content-type")).toBe("application/json");
    expect(request.headers.get("user-agent")).toBe("astra-conductor");
    expect(JSON.parse(request.body)).toEqual({
      product: "ModelStudioRegional",
      action: "GenerateCLIAccessToken",
      region: "cn-beijing",
      params: {},
      version: "2026-02-10",
    });

    const params = recorder(() => json({ code: "200", data: { ok: true } }));
    await expect(
      callQianwenFlatApi(
        {
          product: "BssOpenApi",
          action: "QueryAvailableInstances",
          params: { PageNum: 1, OnlyLatestOne: true, InstanceIDs: "inst-1" },
        },
        params.fetch,
        presentation,
      ),
    ).resolves.toEqual({ ok: true });
    expect(params.calls[0]?.headers.get("authorization")).toBeNull();
    expect(JSON.parse(params.calls[0]!.body)).toMatchObject({
      params: { PageNum: "1", OnlyLatestOne: "true", InstanceIDs: "inst-1" },
    });
    expect(JSON.parse(params.calls[0]!.body)).not.toHaveProperty("version");
  });

  it("classifies Flat API failures without echoing the upstream body", async () => {
    const call = (respond: () => Response) =>
      callQianwenFlatApi(
        { product: "p", action: "a", accessToken: "management-token" },
        recorder(respond).fetch,
        presentation,
      ).catch((cause: unknown) => cause);
    expect(await call(() => new Response("secret", { status: 401 }))).toMatchObject({
      code: "authentication",
      retryable: false,
    });
    expect(await call(() => new Response("secret", { status: 429 }))).toMatchObject({
      code: "rate-limit",
      retryable: true,
    });
    expect(await call(() => new Response("secret", { status: 503 }))).toMatchObject({
      code: "upstream",
      retryable: true,
    });
    expect(
      await call(() => json({ code: "403", message: "secret-upstream-body" })),
    ).toMatchObject({
      code: "authentication",
      message: expect.not.stringContaining("secret-upstream-body"),
    });
    const rejected = await call(() =>
      json({ code: "InternalError.CallOverLimit", message: "secret-upstream-body" }),
    );
    expect(rejected).toMatchObject({
      code: "upstream",
      message: "千问管理接口返回错误（InternalError.CallOverLimit）",
    });
    expect(await call(() => json({ code: "<script>", message: "x" }))).toMatchObject({
      code: "upstream",
      message: "千问管理接口返回错误（未知错误码）",
    });
    expect(await call(() => json({ Success: true }))).toMatchObject({
      code: "upstream",
      message: "千问管理接口返回形态未识别",
    });
    expect(await call(() => new Response("not json", { status: 200 }))).toMatchObject({
      code: "upstream",
    });
    const offline = await callQianwenFlatApi(
      { product: "p", action: "a" },
      recorder(() => {
        throw new TypeError("fetch failed");
      }).fetch,
      presentation,
    ).catch((cause: unknown) => cause);
    expect(offline).toMatchObject({ code: "network", retryable: true });
  });

  it("requires a distinct console token from the issuance response", async () => {
    for (const data of [
      {},
      { cliAccessToken: "" },
      { cliAccessToken: "has space" },
      { cliAccessToken: "management-token" },
      null,
    ]) {
      const http = recorder(() => json({ code: "200", data }));
      await expect(
        issueQianwenCliAccessToken("management-token", http.fetch, presentation),
      ).rejects.toMatchObject({
        code: "upstream",
        message: "千问控制台令牌签发返回形态未识别",
      });
    }
  });

  it("calls the console gateway with the cornerstone routing params and unwraps the envelope", async () => {
    const http = recorder(() => json(csData(businessEnvelope({ status: "VALID" }))));
    const result = await callQianwenCsDataApi(
      {
        api: QIANWEN_CS_DATA_API.subscription,
        data: { commodityCode: "sfm_tokenplansolo_public_cn" },
        cliAccessToken: "console-token-1",
      },
      http.fetch,
      presentation,
    );
    expect(result).toEqual({ code: "SUCCESS", success: true, data: { status: "VALID" } });
    const request = http.calls[0]!;
    expect(`${request.url.origin}${request.url.pathname}`).toBe(QIANWEN_CS_DATA_API_URL);
    expect(request.url.searchParams.get("action")).toBe("BroadScopeAspnGateway");
    expect(request.url.searchParams.get("product")).toBe("sfm_bailian");
    expect(request.url.searchParams.get("api")).toBe(QIANWEN_CS_DATA_API.subscription);
    expect(request.headers.get("authorization")).toBe("Bearer console-token-1");
    expect(request.headers.get("content-type")).toBe("application/x-www-form-urlencoded");
    const form = new URLSearchParams(request.body);
    expect(form.get("region")).toBe("cn-beijing");
    expect(JSON.parse(form.get("params")!)).toEqual({
      Api: QIANWEN_CS_DATA_API.subscription,
      V: "1.0",
      Data: {
        commodityCode: "sfm_tokenplansolo_public_cn",
        cornerstoneParam: {
          protocol: "V2",
          console: "ONE_CONSOLE",
          productCode: "p_efm",
          switchUserType: 3,
          consoleSite: "QIANWENAI",
        },
      },
    });

    const usage = recorder(() => json(csData(businessEnvelope(null))));
    await callQianwenCsDataApi(
      { api: QIANWEN_CS_DATA_API.usage, cliAccessToken: "console-token-1" },
      usage.fetch,
      presentation,
    );
    expect(
      JSON.parse(new URLSearchParams(usage.calls[0]!.body).get("params")!).Data,
    ).toEqual({
      cornerstoneParam: expect.objectContaining({ consoleSite: "QIANWENAI" }),
    });
  });

  it("separates gateway rejections, business failures and unknown shapes", async () => {
    const call = (respond: () => Response) =>
      callQianwenCsDataApi(
        { api: QIANWEN_CS_DATA_API.usage, cliAccessToken: "console-token-1" },
        recorder(respond).fetch,
        presentation,
      ).catch((cause: unknown) => cause);
    expect(
      await call(() => json(csData(businessEnvelope({}), "FAIL::secret-upstream-body"))),
    ).toMatchObject({
      code: "upstream",
      retryable: true,
      message: "千问订阅查询未成功（FAIL）",
    });
    expect(
      await call(() =>
        json(csData(businessEnvelope({}), "TOKEN_EXPIRED::secret-upstream-body")),
      ),
    ).toMatchObject({
      code: "authentication",
    });
    expect(
      await call(() =>
        json(
          csData(businessEnvelope({}), "SUCCESS::", {
            success: false,
            errorCode: "BailianGateway.Login.NotLogined",
          }),
        ),
      ),
    ).toMatchObject({ code: "authentication", message: "千问登录已失效，请重新接入" });
    expect(
      await call(() =>
        json(
          csData(businessEnvelope({}), "SUCCESS::", {
            success: true,
            errorCode: "secret-upstream-body",
          }),
        ),
      ),
    ).toMatchObject({ code: "upstream", message: "千问订阅接口返回形态未识别" });
    expect(
      await call(() =>
        json({
          code: "500",
          successResponse: true,
          data: { message: "secret-upstream-body" },
        }),
      ),
    ).toMatchObject({ code: "upstream", message: "千问订阅网关返回错误（500）" });
    expect(
      await call(() => new Response("secret-upstream-body", { status: 403 })),
    ).toMatchObject({
      code: "authentication",
    });
    for (const payload of [
      null,
      {},
      csData({ code: "SUCCESS", success: false }),
      csData(null),
    ]) {
      expect(await call(() => json(payload))).toMatchObject({
        code: "upstream",
        message: "千问订阅接口返回形态未识别",
      });
    }
  });
});

describe("personal Token Plan status", () => {
  it("parses the subscription envelope and keeps unconfirmed states visible", () => {
    expect(parsePersonalSubscription(businessEnvelope(), now.getTime())).toBeNull();
    expect(
      parsePersonalSubscription(businessEnvelope(subscriptionData), now.getTime()),
    ).toEqual({
      instanceCode: "inst-1",
      tier: "pro",
      startTimeMs: subscriptionData.startTime,
      endTimeMs: subscriptionData.endTime,
      remainingDays: 45,
      autoRenew: true,
    });
    // 未知档位原样保留，由目录解析为未识别。
    expect(
      parsePersonalSubscription(
        businessEnvelope({ ...subscriptionData, specCode: "ultra" }),
        now.getTime(),
      )?.tier,
    ).toBe("ultra");

    const rejects = (data: unknown, message: string) => {
      let thrown: unknown;
      try {
        parsePersonalSubscription(businessEnvelope(data), now.getTime());
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toMatchObject({ code: "upstream", message });
    };
    rejects(null, "千问 Token Plan 订阅状态未确认：订阅数据为空");
    rejects({}, "千问 Token Plan 订阅状态未确认：订阅数据为空");
    rejects({ status: 42 }, "千问 Token Plan 订阅状态形态未识别");
    rejects({ status: "UNKNOWN" }, "千问 Token Plan 订阅状态未确认：状态为 UNKNOWN");
    rejects(
      { ...subscriptionData, remainingDays: "45" },
      "千问 Token Plan 订阅状态形态未识别",
    );
    rejects(
      { ...subscriptionData, endTime: subscriptionData.startTime },
      "千问 Token Plan 订阅状态形态未识别",
    );
    rejects(
      { ...subscriptionData, autoRenewFlag: "true" },
      "千问 Token Plan 订阅状态形态未识别",
    );
    rejects(
      { ...subscriptionData, commodityCode: "sfm_tokenplanteams_dp_cn" },
      "千问 Token Plan 订阅状态形态未识别",
    );
    rejects(
      { ...subscriptionData, endTime: now.getTime() },
      "千问 Token Plan 订阅状态未确认：有效期与当前状态不一致",
    );
    rejects(
      { ...subscriptionData, startTime: now.getTime() + dayMs },
      "千问 Token Plan 订阅状态未确认：有效期与当前状态不一致",
    );
  });

  it("parses tier credit configuration and usage ratios on the 0–1 scale", () => {
    expect(parsePersonalQuotaConfig(businessEnvelope(quotaConfigData))).toEqual(
      quotaConfigData,
    );
    expect(
      parsePersonalQuotaConfig(
        businessEnvelope({ pro: { weekly: 50_000 }, unknown: "ignored" }),
      ),
    ).toEqual({
      pro: { weekly: 50_000 },
    });
    expect(() =>
      parsePersonalQuotaConfig(businessEnvelope({ pro: { monthly: -1 } })),
    ).toThrow("千问 Token Plan 档位额度配置（pro）形态未识别");
    expect(() => parsePersonalQuotaConfig(businessEnvelope(null))).toThrow("形态未识别");

    expect(parsePersonalUsage(businessEnvelope(null))).toBeNull();
    expect(parsePersonalUsage(businessEnvelope({}))).toBeNull();
    expect(parsePersonalUsage(businessEnvelope({ data: {} }))).toBeNull();
    expect(parsePersonalUsage(businessEnvelope(usageData))).toEqual({
      cycle: "monthly",
      usedRatio: 0.375,
      resetTimeMs: now.getTime() + 20 * dayMs,
    });
    // 周窗口优先于月窗口。
    expect(
      parsePersonalUsage(
        businessEnvelope({ data: { per1MonthPercentage: 0.9, per1WeekPercentage: 0.2 } }),
      ),
    ).toEqual({ cycle: "weekly", usedRatio: 0.2, resetTimeMs: null });
    for (const data of [
      { per1MonthPercentage: 37.5 },
      { per1MonthPercentage: -0.1 },
      { per1MonthPercentage: "0.5" },
    ]) {
      expect(() => parsePersonalUsage(businessEnvelope(data))).toThrow(
        "千问 Token Plan 额度用量百分比量纲形态未识别",
      );
      expect(() => parsePersonalUsage(businessEnvelope({ data }))).toThrow(
        "千问 Token Plan 额度用量百分比量纲形态未识别",
      );
    }
    expect(() =>
      parsePersonalUsage(
        businessEnvelope({
          data: { per1MonthPercentage: 0.5, per1MonthResetTime: "soon" },
        }),
      ),
    ).toThrow("千问 Token Plan 额度用量重置时间形态未识别");
    // 有字段却一个都不认识：带上键名，而不是伪装成“暂无用量”。
    expect(() =>
      parsePersonalUsage(
        businessEnvelope({ data: { per1MonthUsedRatio: 0.5, extra: 1 } }),
      ),
    ).toThrow("千问 Token Plan 额度用量形态未识别：per1MonthUsedRatio、extra");
    expect(() => parsePersonalUsage(businessEnvelope({ data: [] }))).toThrow(
      "形态未识别",
    );
  });

  it("queries subscription first and only reads credits for an active subscription", async () => {
    const calls: string[] = [];
    const client = (active: boolean): QianwenManagementClient => ({
      callFlatApi: async () => {
        throw new Error("flat API is not part of the personal status flow");
      },
      callCsDataApi: async request => {
        calls.push(request.api);
        if (request.api === QIANWEN_CS_DATA_API.subscription) {
          return businessEnvelope(
            active ? subscriptionData : undefined,
          ) as QianwenBusinessEnvelope;
        }
        if (request.api === QIANWEN_CS_DATA_API.addons) {
          expect(request.data).toEqual({
            commodityCode: "sfm_tokenplansoloaddon_public_cn",
            status: ["ACTIVE"],
            pageNum: 1,
            pageSize: 50,
          });
          return businessEnvelope({ pageNum: 1, pageSize: 50, total: 0, items: [] });
        }
        if (request.api === QIANWEN_CS_DATA_API.quotaConfig) {
          return businessEnvelope({
            pro: { weekly: 50_000, monthly: 200_000 },
          }) as QianwenBusinessEnvelope;
        }
        return businessEnvelope({
          data: { per1WeekPercentage: 0.2 },
        }) as QianwenBusinessEnvelope;
      },
    });
    await expect(
      fetchAliyunPersonalTokenPlanStatus(client(false), { nowMs: now.getTime() }),
    ).resolves.toEqual({
      status: "not_subscribed",
      tier: null,
      subscription: null,
      usage: null,
      totalCredits: null,
    });
    expect(calls).toEqual([QIANWEN_CS_DATA_API.subscription]);

    calls.length = 0;
    const status = await fetchAliyunPersonalTokenPlanStatus(client(true), {
      nowMs: now.getTime(),
    });
    expect(status).toMatchObject({
      status: "active",
      tier: "pro",
      usage: { cycle: "weekly", usedRatio: 0.2 },
      totalCredits: 50_000,
    });
    expect(calls).toEqual([
      QIANWEN_CS_DATA_API.subscription,
      QIANWEN_CS_DATA_API.quotaConfig,
      QIANWEN_CS_DATA_API.usage,
      QIANWEN_CS_DATA_API.addons,
    ]);
  });
});

describe("Alibaba Token Plan adapter", () => {
  it("runs the device-code login with a persisted device identity and no user code", async () => {
    const accessToken = jwt({ sub: "ignored-when-user-is-present" });
    const { http, storage, vault, flow } = build(({ url }) =>
      `${url.origin}${url.pathname}` === QIANWEN_DEVICE_CODE_URL
        ? json(deviceCodeResponse)
        : json(tokenComplete(accessToken)),
    );
    const started = await flow.start(offeringId, "device-code", {});
    if (started.status !== "pending") throw new Error("expected pending");
    expect(started).toMatchObject({
      interaction: "device-code",
      verificationUri: verificationUrl,
      expiresAt: new Date(now.getTime() + 600_000).toISOString(),
    });
    // 千问的验证链接自带授权信息，没有需要手工输入的用户码。
    expect(started).not.toHaveProperty("userCode");
    const deviceId = storage.settings.get(deviceIdSettingKey);
    expect(deviceId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(http.calls[0]?.url.searchParams.get("client_id")).toBe(deviceId);
    // 默认是真实身份。
    expect(http.calls[0]?.headers.get("user-agent")).toBe(ALIBABA_CLIENT_USER_AGENT);

    const saved = await started.finish();
    expect(http.calls[1]?.url.searchParams.get("client_id")).toBe(deviceId);
    expect(http.calls[1]?.url.searchParams.get("code_verifier")).toBeTruthy();
    expect(saved).toMatchObject({
      provider: "alibaba",
      offeringId,
      authMethod: "device-code",
      stableIdentity: "aliyun-token-plan:1234567890",
      displayName: "百炼 / 千问 Token Plan",
      maskedIdentifier: "12***90",
    });
    expect(saved.publicMetadata).toEqual({ deviceId });
    expect(JSON.stringify(saved)).not.toContain("must-not-be-exposed");
    expect(await vault.load(saved.id)).toMatchObject({
      expiresAt: new Date(now.getTime() + dayMs).toISOString(),
      secrets: { accessToken },
    });

    // 同一账号再次登录复用原账号，不新增记录。
    const again = await flow.start(offeringId, "device-code", {});
    if (again.status !== "pending") throw new Error("expected pending");
    expect((await again.finish()).id).toBe(saved.id);
    expect(
      storage.accounts.list().filter(item => item.provider === "alibaba"),
    ).toHaveLength(1);

    await expect(flow.start("aliyun-token-plan", "device-code", {})).rejects.toThrow(
      "Token Plan 订阅不提供接入点：aliyun-token-plan",
    );
    await expect(flow.start(offeringId, "api-key", {})).rejects.toThrow(
      "Token Plan 订阅不支持接入方式：api-key",
    );
  });

  it("records the CLI identity choice and reuses the persisted device identity", async () => {
    // Opaque management tokens require the separate account-info call.
    const { http, storage, flow } = build(({ url }) => {
      if (url.href === QIANWEN_ACCOUNT_INFO_URL)
        return new Response('{"data":{"aliyunId":1234567890123456789}}');
      if (`${url.origin}${url.pathname}` === QIANWEN_DEVICE_CODE_URL)
        return json(deviceCodeResponse);
      return json({
        Success: true,
        Data: {
          Status: "complete",
          Credentials: {
            AccessToken: "opaque-access",
            ExpireTime: new Date(now.getTime() + dayMs).toISOString(),
          },
        },
      });
    });
    storage.settings.save(deviceIdSettingKey, "persisted-device-id");
    const started = await flow.start(offeringId, "device-code", {
      options: { [ALIYUN_QIANWEN_CLI_IDENTITY_OPTION_KEY]: true },
    });
    if (started.status !== "pending") throw new Error("expected pending");
    expect(http.calls[0]?.headers.get("user-agent")).toBe(QIANWEN_CLI_USER_AGENT);
    expect(http.calls[0]?.url.searchParams.get("client_id")).toBe("persisted-device-id");
    const saved = await started.finish();
    expect(saved.publicMetadata).toEqual({
      deviceId: "persisted-device-id",
      clientIdentity: QIANWEN_CLI_IDENTITY,
    });
    expect(http.calls[1]?.headers.get("user-agent")).toBe(QIANWEN_CLI_USER_AGENT);
    expect(http.calls[2]?.url.href).toBe(
      "https://cli.qianwenai.com/api/account/info.json",
    );
    expect(http.calls[2]?.headers.get("user-agent")).toBe(QIANWEN_CLI_USER_AGENT);
    expect(http.calls[2]?.headers.get("authorization")).toBe("Bearer opaque-access");
    expect(saved.stableIdentity).toBe("aliyun-token-plan:1234567890123456789");
    expect(saved.maskedIdentifier).toBe("12***89");
    expect(storage.settings.get(deviceIdSettingKey)).toBe("persisted-device-id");
  });

  it("does not save a new token fingerprint if the account endpoint cannot identify the user", async () => {
    const { flow, storage } = build(({ url }) => {
      if (url.pathname === "/cli/device/code") return json(deviceCodeResponse);
      if (url.href === QIANWEN_ACCOUNT_INFO_URL)
        return json({ data: { email: "ignored@example.invalid" } });
      return json({
        status: "complete",
        credentials: {
          access_token: "opaque-access",
          expire_time: now.getTime() + dayMs,
        },
      });
    });
    const pending = await flow.start(offeringId, "device-code", {});
    if (pending.status !== "pending") throw new Error("expected pending");
    await expect(pending.finish()).rejects.toMatchObject({ code: "validation" });
    expect(storage.accounts.list()).toHaveLength(0);
  });

  it("rejects a completed authorization whose expiry cannot be read", async () => {
    const { flow } = build(({ url }) =>
      `${url.origin}${url.pathname}` === QIANWEN_DEVICE_CODE_URL
        ? json(deviceCodeResponse)
        : json(tokenComplete("opaque-access", "")),
    );
    const started = await flow.start(offeringId, "device-code", {});
    if (started.status !== "pending") throw new Error("expected pending");
    await expect(started.finish()).rejects.toMatchObject({
      code: "upstream",
      message: "千问授权返回的有效期无法识别，请重新接入",
    });
  });

  it("polls until authorized, slows down on request, backs off on failures, and stops on cancel", async () => {
    vi.useFakeTimers();
    const accessToken = jwt({ sub: "user-1" });
    let polls = 0;
    const { flow } = build(({ url }) => {
      if (`${url.origin}${url.pathname}` === QIANWEN_DEVICE_CODE_URL)
        return json(deviceCodeResponse);
      polls += 1;
      // 第 1、2 次是瞬时失败，第 3 次要求降速，第 4 次仍在等待，第 5 次拿到令牌。
      if (polls <= 2) return new Response("bad gateway", { status: 502 });
      if (polls === 3) return json({ Data: { Status: "slow_down" } });
      if (polls === 4) return json({ Data: { Status: "authorization_pending" } });
      return json(tokenComplete(accessToken));
    });
    const started = await flow.start(offeringId, "device-code", {});
    if (started.status !== "pending") throw new Error("expected pending");
    const finishing = started.finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(polls).toBe(1);
    // 失败退避 5s，再次失败退避 10s；降速后的轮询间隔是 5 + 5 = 10s。
    await vi.advanceTimersByTimeAsync(4_999);
    expect(polls).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(polls).toBe(2);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(polls).toBe(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(polls).toBe(3);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(polls).toBe(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(polls).toBe(4);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(polls).toBe(4);
    await vi.advanceTimersByTimeAsync(1);
    await expect(finishing).resolves.toMatchObject({
      stableIdentity: "aliyun-token-plan:1234567890",
    });
    expect(polls).toBe(5);

    const waiting = build(({ url }) =>
      `${url.origin}${url.pathname}` === QIANWEN_DEVICE_CODE_URL
        ? json(deviceCodeResponse)
        : json({ Data: { Status: "authorization_pending" } }),
    );
    const pending = await waiting.flow.start(offeringId, "device-code", {});
    if (pending.status !== "pending") throw new Error("expected pending");
    const cancelled = pending.finish();
    await vi.advanceTimersByTimeAsync(0);
    pending.cancel();
    await expect(cancelled).rejects.toThrow("千问授权已取消");
  });

  it("stops on denied or expired authorizations without retrying", async () => {
    let response: () => Response = () => json({ Data: { Status: "access_denied" } });
    const { flow, http } = build(({ url }) =>
      `${url.origin}${url.pathname}` === QIANWEN_DEVICE_CODE_URL
        ? json(deviceCodeResponse)
        : response(),
    );
    const denied = await flow.start(offeringId, "device-code", {});
    if (denied.status !== "pending") throw new Error("expected pending");
    await expect(denied.finish()).rejects.toThrow("千问授权已被拒绝");

    response = () => new Response("The device code has expired", { status: 400 });
    const expired = await flow.start(offeringId, "device-code", {});
    if (expired.status !== "pending") throw new Error("expected pending");
    await expect(expired.finish()).rejects.toThrow("千问设备授权已超时，请重新发起");
    // 两次流程各一次设备码请求、一次轮询，终端状态不重试。
    expect(http.calls).toHaveLength(4);
  });

  it("maps the personal plan to a Credits snapshot, caches the console token, and leaks nothing", async () => {
    const { adapter, http } = build(management(personalPlanResponses()));
    const owner = account();
    const snapshot = await adapter.fetchUsage(
      owner,
      envelope(owner, { accessToken: "management-token" }),
    );
    expect(snapshot).toEqual({
      accountId: owner.id,
      plan: "pro",
      overallRemainingPercentage: 62.5,
      groups: [
        {
          key: "default",
          displayName: null,
          quotas: [
            {
              key: "monthly",
              displayName: "月 Credits",
              windowSeconds: 2_592_000,
              used: 75_000,
              total: 200_000,
              remaining: 125_000,
              remainingPercentage: 62.5,
              resetAt: new Date(now.getTime() + 20 * dayMs).toISOString(),
              unlimited: false,
              rawAmounts: true,
            },
          ],
        },
      ],
      extras: [
        { key: "subscription-end", value: expect.stringMatching(/（剩余 45 天）$/) },
        { key: "auto-renew", value: "已开启" },
      ],
      extraCredits: { kind: "itemized", labelKey: "addon-pack", entries: [] },
      resetCredits: null,
      fetchedAt: now.toISOString(),
    });
    expect(toPublicUsage(snapshot, offeringId)).toMatchObject({
      planKey: "pro",
      planLabel: "Pro",
      planLegacy: false,
      overallRemainingPercentage: 62.5,
    });
    const names = http.calls.map(call =>
      call.url.toString() === QIANWEN_FLAT_API_URL
        ? `flat:${String(JSON.parse(call.body).action)}`
        : `cs:${call.url.searchParams.get("api")}`,
    );
    expect(names).toEqual([
      "flat:GenerateCLIAccessToken",
      `cs:${QIANWEN_CS_DATA_API.subscription}`,
      `cs:${QIANWEN_CS_DATA_API.quotaConfig}`,
      `cs:${QIANWEN_CS_DATA_API.usage}`,
      `cs:${QIANWEN_CS_DATA_API.addons}`,
    ]);
    expect(http.calls[0]?.headers.get("authorization")).toBe("Bearer management-token");
    expect(
      http.calls
        .slice(1)
        .every(call => call.headers.get("authorization") === "Bearer console-token-1"),
    ).toBe(true);
    expect(
      http.calls.every(
        call => call.headers.get("user-agent") === ALIBABA_CLIENT_USER_AGENT,
      ),
    ).toBe(true);
    // 二级令牌按管理令牌缓存：再查一次不再签发。
    await adapter.fetchUsage(owner, envelope(owner, { accessToken: "management-token" }));
    expect(
      http.calls.filter(call => call.url.toString() === QIANWEN_FLAT_API_URL),
    ).toHaveLength(1);
    const serialized = JSON.stringify(snapshot);
    expect(serialized).not.toContain("management-token");
    expect(serialized).not.toContain("console-token-1");
    expect(serialized).not.toContain("must-not-be-exposed");
    expect(serialized).not.toContain("inst-1");
  });

  it("keeps individual active add-ons separately from the plan and promotional credits", async () => {
    const owner = account();
    const { adapter } = build(
      management(
        personalPlanResponses({
          usage: { ...usageData, promoTotalCredits: 999, promoUsedCredits: 5 },
          addons: {
            pageNum: 1,
            pageSize: 50,
            total: 2,
            items: [
              {
                status: "ACTIVE",
                remainingCredits: "1200.125",
                totalCredits: "20000",
                orderId: "private-order",
              },
              { status: "ACTIVE", remainingCredits: 0, totalCredits: 20000 },
            ],
          },
        }),
      ),
    );
    const snapshot = await adapter.fetchUsage(
      owner,
      envelope(owner, { accessToken: "t" }),
    );
    expect(snapshot.extraCredits).toMatchObject({
      kind: "itemized",
      labelKey: "addon-pack",
      entries: [
        {
          key: "pack-1",
          balance: { kind: "credits", remaining: 1200.125, total: 20000 },
        },
        { key: "pack-2", balance: { kind: "credits", remaining: 0, total: 20000 } },
      ],
    });
    expect(snapshot.overallRemainingPercentage).toBe(62.5);
    expect(snapshot.groups[0]?.quotas).toHaveLength(1);
    expect(JSON.stringify(snapshot)).not.toContain("private-order");
  });

  it("rejects incomplete or inconsistent add-on amounts", async () => {
    const owner = account();
    for (const addons of [
      { pageNum: 1, total: 1, items: [] },
      {
        pageNum: 1,
        total: 1,
        items: [{ status: "ACTIVE", remainingCredits: 20, totalCredits: 10 }],
      },
    ]) {
      const { adapter } = build(management(personalPlanResponses({ addons })));
      await expect(
        adapter.fetchUsage(owner, envelope(owner, { accessToken: "t" })),
      ).rejects.toThrow("加油包");
    }
  });

  it("preserves fractional Credits in flat monthly usage responses", async () => {
    const { adapter } = build(
      management(
        personalPlanResponses({
          usage: {
            ...usageData,
            per1MonthPercentage: 0.25 / 200_000,
            per1MonthUsedCredits: 0.25,
          },
        }),
      ),
    );
    const owner = account();
    const snapshot = await adapter.fetchUsage(
      owner,
      envelope(owner, { accessToken: "t" }),
    );
    expect(snapshot.groups[0]?.quotas[0]).toMatchObject({
      used: 0.25,
      remaining: 199_999.75,
    });
  });

  it("falls back to a percentage scale without tier credits and keeps unknown tiers visible", async () => {
    const { adapter } = build(
      management(
        personalPlanResponses({
          subscription: { ...subscriptionData, specCode: "ultra", autoRenewFlag: false },
          quotaConfig: { pro: { monthly: 200_000 } },
        }),
      ),
    );
    const owner = account();
    const snapshot = await adapter.fetchUsage(
      owner,
      envelope(owner, { accessToken: "management-token" }),
    );
    expect(snapshot.plan).toBe("ultra");
    expect(snapshot.groups[0]?.quotas).toEqual([
      {
        key: "monthly",
        displayName: "月 Credits",
        windowSeconds: 2_592_000,
        used: 37.5,
        total: 100,
        remaining: 62.5,
        remainingPercentage: 62.5,
        resetAt: new Date(now.getTime() + 20 * dayMs).toISOString(),
        unlimited: false,
        rawAmounts: false,
      },
    ]);
    expect(snapshot.extras.at(-1)).toEqual({ key: "auto-renew", value: "未开启" });
    expect(toPublicUsage(snapshot, offeringId)).toMatchObject({
      planKey: null,
      planLabel: "ultra",
    });

    // 周窗口按同一档位的周额度折算。
    const weekly = build(
      management(
        personalPlanResponses({
          quotaConfig: { pro: { weekly: 50_000, monthly: 200_000 } },
          usage: {
            data: {
              per1WeekPercentage: 0.2,
              per1WeekResetTime: now.getTime() + 3 * dayMs,
            },
          },
        }),
      ),
    );
    const weeklySnapshot = await weekly.adapter.fetchUsage(
      owner,
      envelope(owner, { accessToken: "t" }),
    );
    expect(weeklySnapshot.groups[0]?.quotas[0]).toMatchObject({
      key: "weekly",
      displayName: "周 Credits",
      windowSeconds: 604_800,
      used: 10_000,
      total: 50_000,
      remaining: 40_000,
      rawAmounts: true,
    });
  });

  it("reports an unsubscribed or usage-less account as empty instead of inventing quotas", async () => {
    const { adapter, http } = build(
      management(personalPlanResponses({ subscription: null })),
    );
    const owner = account();
    const notSubscribed = await adapter.fetchUsage(
      owner,
      envelope(owner, { accessToken: "t" }),
    );
    expect(notSubscribed).toMatchObject({
      extraCredits: null,
      plan: "",
      overallRemainingPercentage: null,
      groups: [{ key: "default", displayName: null, quotas: [] }],
      extras: [],
    });
    // 未订阅时不再查询额度配置与用量。
    expect(http.calls).toHaveLength(2);
    expect(toPublicUsage(notSubscribed, offeringId)).toMatchObject({
      planKey: null,
      planLabel: null,
    });

    const expired = build(
      management(personalPlanResponses({ subscription: { status: "EXPIRED" } })),
    );
    await expect(
      expired.adapter.fetchUsage(owner, envelope(owner, { accessToken: "t" })),
    ).resolves.toEqual(notSubscribed);
    expect(expired.http.calls).toHaveLength(2);

    const noUsage = build(management(personalPlanResponses({ usage: null })));
    expect(
      await noUsage.adapter.fetchUsage(owner, envelope(owner, { accessToken: "t" })),
    ).toMatchObject({
      plan: "pro",
      overallRemainingPercentage: null,
      groups: [{ key: "default", displayName: null, quotas: [] }],
      extras: [
        { key: "subscription-end", value: expect.any(String) },
        { key: "auto-renew", value: "已开启" },
      ],
    });
  });

  it("re-issues the console token once when the gateway rejects it, then reports authentication", async () => {
    let consoleToken: string | null = null;
    let rejections = 0;
    const { adapter, http } = build(
      management(request => {
        if (request.kind === "flat") {
          consoleToken = consoleToken === null ? "console-token-1" : "console-token-2";
          return json({
            code: "200",
            successResponse: true,
            data: { cliAccessToken: consoleToken },
          });
        }
        // 第一枚二级令牌在用量接口上被网关拒绝。
        if (
          request.name === QIANWEN_CS_DATA_API.usage &&
          request.authorization === "Bearer console-token-1"
        ) {
          rejections += 1;
          return json(
            csData(businessEnvelope({}), "SUCCESS::", {
              success: false,
              errorCode: "BailianGateway.Login.NotLogined",
            }),
          );
        }
        return personalPlanResponses()(request);
      }),
    );
    const owner = account();
    await expect(
      adapter.fetchUsage(owner, envelope(owner, { accessToken: "t" })),
    ).resolves.toMatchObject({
      plan: "pro",
      overallRemainingPercentage: 62.5,
    });
    expect(rejections).toBe(1);
    expect(
      http.calls.filter(call => call.url.toString() === QIANWEN_FLAT_API_URL),
    ).toHaveLength(2);

    // 重新签发后仍被拒绝：如实报告鉴权失败，不再循环。
    const broken = build(
      management(request =>
        request.kind === "flat"
          ? json({
              code: "200",
              successResponse: true,
              data: { cliAccessToken: "console-token" },
            })
          : json(
              csData(businessEnvelope({}), "SUCCESS::", {
                success: false,
                errorCode: "BailianGateway.Login.NotLogined",
              }),
            ),
      ),
    );
    const failure = await broken.adapter
      .fetchUsage(owner, envelope(owner, { accessToken: "t" }))
      .catch((cause: unknown) => cause);
    expect(failure).toMatchObject({
      code: "authentication",
      message: "千问登录已失效，请重新接入",
    });
    expect(broken.http.calls).toHaveLength(4);
  });

  it("classifies usage failures and never sends an expired token", async () => {
    const owner = account();
    const expired = build(management(personalPlanResponses()));
    await expect(
      expired.adapter.fetchUsage(
        owner,
        envelope(owner, { accessToken: "t" }, new Date(now.getTime()).toISOString()),
      ),
    ).rejects.toMatchObject({
      code: "authentication",
      message: "千问登录已过期，请重新接入",
    });
    await expect(
      expired.adapter.fetchUsage(owner, envelope(owner, { accessToken: "t" }, null)),
    ).rejects.toMatchObject({
      code: "authentication",
      message: "千问登录已过期，请重新接入",
    });
    await expect(
      expired.adapter.fetchUsage(owner, envelope(owner, {}, null)),
    ).rejects.toMatchObject({
      code: "authentication",
      message: "千问登录凭据不可用，请重新接入",
    });
    expect(expired.http.calls).toEqual([]);
    expect(
      expired.adapter.canUseCurrentCredentials(
        owner,
        envelope(owner, { accessToken: "t" }),
      ),
    ).toBe(true);
    expect(
      expired.adapter.canUseCurrentCredentials(
        owner,
        envelope(owner, { accessToken: "t" }, new Date(now.getTime() - 1).toISOString()),
      ),
    ).toBe(false);

    const failure = (respond: (request: ManagementRequest) => Response) =>
      build(management(respond))
        .adapter.fetchUsage(owner, envelope(owner, { accessToken: "management-secret" }))
        .catch((cause: unknown) => cause);
    const unauthorized = await failure(
      () => new Response("token management-secret rejected", { status: 401 }),
    );
    expect(unauthorized).toMatchObject({ code: "authentication", retryable: false });
    expect(String((unauthorized as Error).message)).not.toContain("management-secret");
    expect(await failure(() => new Response("down", { status: 503 }))).toMatchObject({
      code: "upstream",
      retryable: true,
    });
    expect(
      await failure(request =>
        request.name === QIANWEN_CS_DATA_API.subscription
          ? json(csData(businessEnvelope({}), "SystemError::secret-upstream-body"))
          : personalPlanResponses()(request),
      ),
    ).toMatchObject({
      code: "upstream",
      retryable: true,
      message: "千问订阅查询未成功（SystemError）",
    });
    // 形态漂移带上键名，保持可见。
    const unknownShape = await failure(request =>
      request.name === QIANWEN_CS_DATA_API.usage
        ? json(csData(businessEnvelope({ data: { per1MonthRatio: 0.5 } })))
        : personalPlanResponses()(request),
    );
    expect(unknownShape).toMatchObject({
      code: "upstream",
      message: "千问 Token Plan 额度用量形态未识别：per1MonthRatio",
    });
    const offline = build(({ url }) =>
      url.toString() === QIANWEN_FLAT_API_URL
        ? Promise.reject(new TypeError("fetch failed"))
        : json({}),
    );
    await expect(
      offline.adapter.fetchUsage(owner, envelope(owner, { accessToken: "t" })),
    ).rejects.toMatchObject({ code: "network", retryable: true });
  });

  it("does not look up identity or write bindings during usage refresh", async () => {
    const { adapter, http, storage } = build(management(personalPlanResponses()));
    const owner = account({
      maskedIdentifier: "千问账号",
      stableIdentity: "aliyun-token-plan:0123456789abcdef0123456789abcdef",
    });
    const save = vi.spyOn(storage.settings, "save");
    await adapter.fetchUsage(owner, envelope(owner, { accessToken: "test-management" }));
    expect(http.calls.map(call => call.url.href)).not.toContain(QIANWEN_ACCOUNT_INFO_URL);
    expect(save).not.toHaveBeenCalled();
  });

  it("sends the official CLI identity on subscription queries only for compatibility accounts", async () => {
    const compat = build(management(personalPlanResponses()));
    const owner = account({
      publicMetadata: { deviceId: "device-1", clientIdentity: QIANWEN_CLI_IDENTITY },
    });
    await compat.adapter.fetchUsage(owner, envelope(owner, { accessToken: "t" }));
    expect(compat.http.calls.map(call => call.headers.get("user-agent"))).toEqual([
      QIANWEN_CLI_USER_AGENT,
      QIANWEN_CLI_USER_AGENT,
      QIANWEN_CLI_USER_AGENT,
      QIANWEN_CLI_USER_AGENT,
      QIANWEN_CLI_USER_AGENT,
    ]);
  });

  it("shares the subscription account with the client identity and device id as claims", async () => {
    const { services } = build(() => json({}));
    const registry = new ProviderRegistry([createAlibabaProvider(services)]);
    const owner = account({
      publicMetadata: { deviceId: "device-1", clientIdentity: QIANWEN_CLI_IDENTITY },
    });
    const credentials = envelope(owner, { accessToken: "shared-management-token" });
    expect(subscriptionUsageEligibility(owner, registry)).toBe("eligible");
    expect(sharedCredentialMetadata(owner, registry)).toMatchObject({
      supportsUsage: "true",
    });
    expect(sharedCredentialMetadata(owner, registry)).not.toHaveProperty(
      "supportsInference",
    );

    const format = recordFormat(owner);
    expect(format).toEqual({
      contentType: "application/vnd.astraconductor.subscription-credential+json",
      payloadFormatVersion: 3,
    });
    const payload = encodeSharedCredential(owner, credentials);
    const decoded = decodeSharedCredential({
      description: {
        ...format,
        credentialId: owner.id,
        metadata: { provider: "alibaba", dataVersion: "2" },
      },
      payload,
    });
    expect(decoded.account).toMatchObject({
      provider: "alibaba",
      offeringId,
      authMethod: "device-code",
      stableIdentity: owner.stableIdentity,
      publicMetadata: { deviceId: "device-1", clientIdentity: QIANWEN_CLI_IDENTITY },
    });
    expect(decoded.credentials).toMatchObject({
      expiresAt: credentials.expiresAt,
      secrets: { accessToken: "shared-management-token" },
    });
    // 声明之外的字段不会进入共享载荷。
    expect(subscriptionClaims[offeringId]).toEqual(["clientIdentity", "deviceId"]);
    const decorated = account({
      publicMetadata: { deviceId: "device-1", alias: "not-a-claim" },
    });
    expect(
      decodeSharedCredential({
        description: {
          ...recordFormat(decorated),
          credentialId: decorated.id,
          metadata: { provider: "alibaba", dataVersion: "2" },
        },
        payload: encodeSharedCredential(
          decorated,
          envelope(decorated, { accessToken: "shared-management-token-2" }),
        ),
      }).account.publicMetadata,
    ).toEqual({ deviceId: "device-1" });
  });

  it("exposes exactly one authenticatable offering and the subscription one to quota clients", async () => {
    const { services } = build(() => json({}));
    const registry = new ProviderRegistry([createAlibabaProvider(services)]);
    const coordinator = new AuthCoordinator(registry);
    expect(registry.getAccount("alibaba")?.supportedMethods).toEqual(["device-code"]);
    await expect(coordinator.start("aliyun-token-plan", "device-code")).rejects.toThrow(
      "此接入点通过 Key 连接创建账号",
    );
    await expect(coordinator.start(offeringId, "api-key")).rejects.toThrow(
      "不支持认证方式：api-key",
    );
    await expect(
      coordinator.start(offeringId, "device-code", { options: { undeclared: true } }),
    ).rejects.toThrow("未声明授权选项：undeclared");

    // PolyQuota 只列订阅接入点；GraphAgent 把没有路由的接入点标成“仅订阅用量”。
    const quotaOfferings = alibabaDescriptor.offerings.filter(
      offering =>
        offering.supportsSubscriptionUsage !== false &&
        alibabaDescriptor.capabilities.includes("usage"),
    );
    expect(quotaOfferings.map(offering => offering.id)).toEqual([offeringId]);
    expect(
      toPublicProviderDescriptor({ ...alibabaDescriptor, offerings: quotaOfferings }),
    ).toMatchObject({
      provider: "alibaba",
      offerings: [
        {
          id: offeringId,
          supportsSubscriptionUsage: true,
          authMethods: [
            {
              method: "device-code",
              interaction: "device-code",
              options: [{ key: "cli-identity", type: "boolean", default: false }],
            },
          ],
          plans: [
            { key: "lite", displayName: "Lite" },
            { key: "essential", displayName: "Essential" },
            { key: "standard", displayName: "Standard" },
            { key: "pro", displayName: "Pro" },
          ],
        },
      ],
    });
  });
});
