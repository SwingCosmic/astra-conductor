import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AuthCoordinator,
  CommonProviderApplicationService,
  CoreServices,
  CredentialVault,
  MemoryStorage,
  ProviderRegistry,
  RefreshCoordinator,
  serviceId,
  type Account,
  type CredentialCipherPort,
  type CredentialEnvelope,
  type ProviderContribution,
} from "../src/internal.js";
import {
  ALIBABA_CLIENT_USER_AGENT,
  ALIBABA_EXPIRY_WARNING_LEAD_MS,
  ALIYUN_QIANWEN_CLI_IDENTITY_OPTION_KEY,
  ALIYUN_TOKEN_PLAN_SUBSCRIPTION_OFFERING_ID,
  QIANWEN_ACCOUNT_INFO_URL,
  QIANWEN_CLI_IDENTITY,
  QIANWEN_CLI_USER_AGENT,
  QIANWEN_CS_DATA_API,
  QIANWEN_CS_DATA_API_URL,
  QIANWEN_DEVICE_CODE_URL,
  QIANWEN_FLAT_API_URL,
  createAlibabaProvider,
  hasVerifiedAliyunStableIdentity,
} from "../src/providers/alibaba/index.js";
import { httpServices } from "./service-helpers.js";

const OFFERING_ID = ALIYUN_TOKEN_PLAN_SUBSCRIPTION_OFFERING_ID;
const alibabaProvider = serviceId<ProviderContribution>("test.alibaba");
const BASE_NOW = new Date("2026-12-26T08:00:00.000Z");
const DAY_MS = 86_400_000;

class PlaintextCipher implements CredentialCipherPort {
  async isAvailable(): Promise<boolean> {
    return true;
  }
  async encrypt(plaintext: string): Promise<Uint8Array> {
    return Buffer.from(plaintext, "utf8");
  }
  async decrypt(
    ciphertext: Uint8Array,
  ): Promise<{ plaintext: string; shouldReEncrypt: boolean }> {
    return {
      plaintext: Buffer.from(ciphertext).toString("utf8"),
      shouldReEncrypt: false,
    };
  }
}

const deviceCodeResponse = {
  Success: true,
  Data: {
    Token: "device-token-reauth",
    VerificationUrl: "https://www.qianwenai.com/cli/device?code=REAUTH-1",
    ExpiresIn: 600,
    Interval: 5,
  },
};

function tokenCompleteResponse(options: {
  accessToken: string;
  expiresAtMs: number;
  aliyunId?: string | null;
  userId?: string | null;
}) {
  const user: Record<string, unknown> = {};
  if (options.aliyunId) user.AliyunId = options.aliyunId;
  if (options.userId) user.Id = options.userId;
  return {
    Success: true,
    Data: {
      Status: "complete",
      Credentials: {
        AccessToken: options.accessToken,
        ExpireTime: new Date(options.expiresAtMs).toISOString(),
        ...(Object.keys(user).length > 0 ? { User: user } : {}),
      },
    },
  };
}

interface RecordedCall {
  url: URL;
  headers: Headers;
  body: string;
}

function createHarness(options: {
  respond: (call: RecordedCall) => Response | Promise<Response>;
  writable?: () => boolean;
  contextId?: () => string;
  visibleAccountIds?: () => ReadonlySet<string> | null;
  now?: () => Date;
}) {
  const calls: RecordedCall[] = [];
  const fetchImpl = async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const call: RecordedCall = {
      url: new URL(String(input)),
      headers: new Headers(init?.headers),
      body: typeof init?.body === "string" ? init.body : "",
    };
    calls.push(call);
    return options.respond(call);
  };

  let currentNow = options.now ?? (() => BASE_NOW);
  const storage = new MemoryStorage();
  const vault = new CredentialVault(storage, new PlaintextCipher());
  const services = httpServices(fetchImpl as typeof fetch, { now: () => currentNow() })
    .value(CoreServices.storage, storage)
    .value(CoreServices.vault, vault)
    .register(
      alibabaProvider,
      [CoreServices.storage, CoreServices.vault, CoreServices.http, CoreServices.clock],
      createAlibabaProvider,
    );
  const contribution = services.get(alibabaProvider);
  const registry = new ProviderRegistry([contribution]);
  const auth = new AuthCoordinator(registry, undefined, {
    now: () => currentNow(),
    authorization: {
      present: async () => "opened",
    },
  });
  const refresh = new RefreshCoordinator(storage, vault, registry);
  const service = new CommonProviderApplicationService({
    storage,
    credentials: vault,
    registry,
    auth,
    refresh,
    now: () => currentNow(),
    backend: () => ({
      contextId: options.contextId ? options.contextId() : "private-ctx-1",
      selected: "private",
      active: "private",
    }),
    assertWritable: () => {
      if (options.writable && !options.writable()) {
        throw new Error("read-only");
      }
    },
    visibleAccountIds: () => options.visibleAccountIds?.() ?? null,
  });

  return {
    calls,
    storage,
    vault,
    registry,
    auth,
    refresh,
    service,
    contribution,
    setNow(next: Date) {
      currentNow = () => next;
    },
  };
}

function makeStoredAccount(overrides: Partial<Account> = {}): Account {
  return {
    id: "acc-qwen-1",
    provider: "alibaba",
    offeringId: OFFERING_ID,
    authMethod: "device-code",
    stableIdentity: "aliyun-token-plan:1234567890",
    displayName: "我的千问主力号",
    maskedIdentifier: "12***90",
    enabled: false,
    credentialState: "available",
    publicMetadata: {
      deviceId: "device-1",
      customDisplayName: true,
    },
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-20T00:00:00.000Z",
    ...overrides,
  };
}

function makeEnvelope(
  account: Account,
  accessToken: string,
  expiresAt: string,
): CredentialEnvelope {
  return {
    version: 1,
    accountId: account.id,
    provider: account.provider,
    authMethod: account.authMethod,
    expiresAt,
    secrets: { accessToken },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("Alibaba targeted reauthorization", () => {
  it("replaces credentials in-place for the same account while preserving id, createdAt, customDisplayName, enabled state, and clearing consoleToken cache", async () => {
    let consoleIssueCount = 0;
    const oldExpiresAt = new Date(BASE_NOW.getTime() + 2 * 3_600_000).toISOString();
    const newExpiresAtMs = BASE_NOW.getTime() + 48 * 3_600_000;

    const h = createHarness({
      respond: call => {
        const path = `${call.url.origin}${call.url.pathname}`;
        if (path === QIANWEN_DEVICE_CODE_URL) return Response.json(deviceCodeResponse);
        if (path === QIANWEN_FLAT_API_URL) {
          consoleIssueCount += 1;
          return Response.json({
            code: "200",
            successResponse: true,
            data: { cliAccessToken: `console-token-${consoleIssueCount}` },
          });
        }
        if (path === QIANWEN_CS_DATA_API_URL) {
          const api = call.url.searchParams.get("api");
          if (api === QIANWEN_CS_DATA_API.subscription) {
            return Response.json({
              code: "200",
              successResponse: true,
              data: {
                success: true,
                errorCode: "",
                DataV2: {
                  ret: ["SUCCESS::"],
                  data: { code: "SUCCESS", success: true },
                },
              },
            });
          }
        }
        return Response.json(
          tokenCompleteResponse({
            accessToken: "new-management-token",
            expiresAtMs: newExpiresAtMs,
            aliyunId: "1234567890",
          }),
        );
      },
    });

    const original = makeStoredAccount({
      enabled: false,
      publicMetadata: {
        deviceId: "device-1",
        customDisplayName: true,
        clientIdentity: QIANWEN_CLI_IDENTITY,
      },
    });
    await h.vault.saveAccount(
      original,
      makeEnvelope(original, "old-management-token", oldExpiresAt),
    );

    // Warm the adapter's in-memory consoleToken cache using the old token.
    await h.contribution.usage!.fetchUsage(
      original,
      makeEnvelope(original, "old-management-token", oldExpiresAt),
    );
    expect(consoleIssueCount).toBe(1);

    const beforeSnap = await h.service.getSnapshot();
    const conn = beforeSnap.connections.find(c => c.accountId === original.id)!;
    const pubAccount = beforeSnap.accounts.find(a => a.id === original.id)!;
    expect(conn.actions.reauthorize).toEqual({ state: "enabled" });
    expect(pubAccount.tokenExpiresAt).toBe(oldExpiresAt);
    expect(pubAccount.tokenExpiryWarningAt).toBe(
      new Date(Date.parse(oldExpiresAt) - ALIBABA_EXPIRY_WARNING_LEAD_MS).toISOString(),
    );

    // Advance time slightly and perform targeted reauthorize (omitting options preserves cliIdentity).
    const later = new Date(BASE_NOW.getTime() + 60_000);
    h.setNow(later);

    const started = await h.service.startAuth({
      offeringId: OFFERING_ID,
      method: "device-code",
      target: {
        accountId: original.id,
        expectedRecordRevision: conn.recordRevision,
      },
    });
    expect(started.status).toBe("pending");
    if (started.status !== "pending") throw new Error("expected pending");

    // Device code call inherited the target account's CLI identity presentation.
    const deviceCodeCall = h.calls.find(
      c => `${c.url.origin}${c.url.pathname}` === QIANWEN_DEVICE_CODE_URL,
    )!;
    expect(deviceCodeCall.headers.get("user-agent")).toBe(QIANWEN_CLI_USER_AGENT);

    const updated = await h.service.finishAuth(started.sessionId);
    expect(updated.id).toBe(original.id);
    expect(updated.displayName).toBe("我的千问主力号");
    expect(updated.enabled).toBe(false);
    expect(updated.tokenExpiresAt).toBe(new Date(newExpiresAtMs).toISOString());
    expect(updated.tokenExpiryWarningAt).toBe(
      new Date(newExpiresAtMs - ALIBABA_EXPIRY_WARNING_LEAD_MS).toISOString(),
    );

    const stored = h.storage.accounts.get(original.id)!;
    expect(stored.createdAt).toBe("2026-12-01T00:00:00.000Z");
    expect(stored.enabled).toBe(false);
    expect(stored.displayName).toBe("我的千问主力号");
    expect(stored.publicMetadata.customDisplayName).toBe(true);
    expect(stored.publicMetadata.clientIdentity).toBe(QIANWEN_CLI_IDENTITY);
    expect(h.storage.accounts.list()).toHaveLength(1);

    const savedEnvelope = await h.vault.load(original.id);
    expect(savedEnvelope.secrets.accessToken).toBe("new-management-token");
    expect(savedEnvelope.expiresAt).toBe(new Date(newExpiresAtMs).toISOString());

    // Record revision incremented on replacement.
    const afterSnap = await h.service.getSnapshot();
    const afterConn = afterSnap.connections.find(c => c.accountId === original.id)!;
    expect(afterConn.recordRevision).not.toBe(conn.recordRevision);

    // In-memory consoleToken cache was cleared -> next fetchUsage re-issues console token.
    await h.contribution.usage!.fetchUsage(stored, savedEnvelope);
    expect(consoleIssueCount).toBe(2);

    // Explicit option false switches back to real client identity.
    const startedDefaultId = await h.service.startAuth({
      offeringId: OFFERING_ID,
      method: "device-code",
      options: { [ALIYUN_QIANWEN_CLI_IDENTITY_OPTION_KEY]: false },
      target: {
        accountId: original.id,
        expectedRecordRevision: afterConn.recordRevision,
      },
    });
    if (startedDefaultId.status !== "pending") throw new Error("expected pending");
    await h.service.finishAuth(startedDefaultId.sessionId);
    expect(
      h.storage.accounts.get(original.id)!.publicMetadata.clientIdentity,
    ).toBeUndefined();
    const lastDeviceCall = h.calls
      .filter(c => `${c.url.origin}${c.url.pathname}` === QIANWEN_DEVICE_CODE_URL)
      .at(-1)!;
    expect(lastDeviceCall.headers.get("user-agent")).toBe(ALIBABA_CLIENT_USER_AGENT);
  });

  it("rejects login with a different Qwen account and preserves original account & credentials untouched", async () => {
    const h = createHarness({
      respond: call =>
        `${call.url.origin}${call.url.pathname}` === QIANWEN_DEVICE_CODE_URL
          ? Response.json(deviceCodeResponse)
          : Response.json(
              tokenCompleteResponse({
                accessToken: "other-account-token",
                expiresAtMs: BASE_NOW.getTime() + DAY_MS,
                aliyunId: "9999999999", // Different AliyunId!
              }),
            ),
    });

    const original = makeStoredAccount({ enabled: true });
    await h.vault.saveAccount(
      original,
      makeEnvelope(
        original,
        "original-token",
        new Date(BASE_NOW.getTime() + DAY_MS).toISOString(),
      ),
    );
    const rev = h.vault.recordRevision(original.id)!;

    const started = await h.service.startAuth({
      offeringId: OFFERING_ID,
      method: "device-code",
      target: { accountId: original.id, expectedRecordRevision: rev },
    });
    if (started.status !== "pending") throw new Error("expected pending");

    await expect(h.service.finishAuth(started.sessionId)).rejects.toMatchObject({
      code: "validation",
    });

    // Original account & credentials untouched; no duplicate account created.
    expect(h.storage.accounts.list()).toHaveLength(1);
    expect((await h.vault.load(original.id)).secrets.accessToken).toBe("original-token");
    expect(h.vault.recordRevision(original.id)).toBe(rev);
  });

  it("preserves the original record when the new login cannot be identified", async () => {
    const hNewFallback = createHarness({
      respond: call =>
        `${call.url.origin}${call.url.pathname}` === QIANWEN_DEVICE_CODE_URL
          ? Response.json(deviceCodeResponse)
          : Response.json(
              tokenCompleteResponse({
                accessToken: "opaque-token-without-claims",
                expiresAtMs: BASE_NOW.getTime() + DAY_MS,
              }),
            ),
    });
    const verifiedAccount = makeStoredAccount();
    await hNewFallback.vault.saveAccount(
      verifiedAccount,
      makeEnvelope(
        verifiedAccount,
        "old-token-1",
        new Date(BASE_NOW.getTime() + DAY_MS).toISOString(),
      ),
    );
    const rev1 = hNewFallback.vault.recordRevision(verifiedAccount.id)!;
    const s1 = await hNewFallback.service.startAuth({
      offeringId: OFFERING_ID,
      method: "device-code",
      target: { accountId: verifiedAccount.id, expectedRecordRevision: rev1 },
    });
    if (s1.status !== "pending") throw new Error("expected pending");
    await expect(hNewFallback.service.finishAuth(s1.sessionId)).rejects.toMatchObject({
      code: "validation",
    });
    expect(hNewFallback.storage.accounts.list()).toHaveLength(1);
    expect((await hNewFallback.vault.load(verifiedAccount.id)).secrets.accessToken).toBe(
      "old-token-1",
    );
  });

  it.each([
    {
      stableIdentity: "aliyun-token-plan:0123456789abcdef0123456789abcdef",
      maskedIdentifier: "千问账号",
    },
    { stableIdentity: "aliyun-token-plan:", maskedIdentifier: "12***90" },
    { stableIdentity: "aliyun-token-plan:unknown", maskedIdentifier: "un***wn" },
    { stableIdentity: "invalid:1234567890", maskedIdentifier: "12***90" },
  ])(
    "rejects an unidentifiable target before device authorization ($stableIdentity)",
    async fields => {
      const h = createHarness({
        respond: () => {
          throw new Error("unexpected HTTP");
        },
      });
      const original = makeStoredAccount(fields);
      await h.vault.saveAccount(
        original,
        makeEnvelope(
          original,
          "original",
          new Date(BASE_NOW.getTime() + DAY_MS).toISOString(),
        ),
      );
      const rev = h.vault.recordRevision(original.id)!;
      const load = vi.spyOn(h.vault, "load");
      expect(hasVerifiedAliyunStableIdentity(original)).toBe(false);
      const snapshot = await h.service.getSnapshot();
      const actions = snapshot.connections[0]!.actions;
      expect(actions.reauthorize).toEqual({
        state: "disabled",
        reason: expect.stringContaining("删除该账号后重新添加"),
      });
      expect(actions.delete.state).toBe("enabled");
      await expect(
        h.service.startAuth({
          offeringId: OFFERING_ID,
          method: "device-code",
          target: { accountId: original.id, expectedRecordRevision: rev },
        }),
      ).rejects.toMatchObject({
        code: "validation",
        message: expect.stringContaining("删除该账号后重新添加"),
      });
      expect(h.calls).toHaveLength(0);
      expect(load).not.toHaveBeenCalled();
      expect(h.auth.hasActiveSessions()).toBe(false);
      expect(h.vault.recordRevision(original.id)).toBe(rev);
      expect(h.storage.accounts.list()).toEqual([original]);
    },
  );

  it("enables reauthorization after the user deletes and recreates an unidentified account", async () => {
    const h = createHarness({
      respond: call => {
        if (call.url.pathname === "/cli/device/code")
          return Response.json(deviceCodeResponse);
        if (call.url.href === QIANWEN_ACCOUNT_INFO_URL)
          return Response.json({ data: { aliyunId: "1234567890" } });
        return Response.json(
          tokenCompleteResponse({
            accessToken: "fresh-login",
            expiresAtMs: BASE_NOW.getTime() + DAY_MS,
          }),
        );
      },
    });
    const original = makeStoredAccount({
      stableIdentity: "aliyun-token-plan:0123456789abcdef0123456789abcdef",
      maskedIdentifier: "千问账号",
    });
    await h.vault.saveAccount(
      original,
      makeEnvelope(original, "expired", BASE_NOW.toISOString()),
    );
    const before = await h.service.getSnapshot();
    expect(before.connections[0].actions.reauthorize?.state).toBe("disabled");
    await h.service.deleteAccount(original.id, before.connections[0].recordRevision);
    const start = await h.service.startAuth({
      offeringId: OFFERING_ID,
      method: "device-code",
    });
    if (start.status !== "pending") throw new Error("expected pending");
    const completedAt = new Date(BASE_NOW.getTime() + 30_000);
    h.setNow(completedAt);
    const created = await h.service.finishAuth(start.sessionId);
    expect(created.id).not.toBe(original.id);
    expect(h.storage.accounts.get(created.id)?.createdAt).toBe(completedAt.toISOString());
    expect(h.storage.accounts.get(created.id)?.stableIdentity).toBe(
      "aliyun-token-plan:1234567890",
    );
    const after = await h.service.getSnapshot();
    expect(after.connections).toHaveLength(1);
    expect(after.connections[0].actions.reauthorize).toEqual({ state: "enabled" });
  });

  it("reuses a verified account after an opaque device response and a fresh lookup", async () => {
    const h = createHarness({
      respond: call => {
        if (call.url.href === QIANWEN_ACCOUNT_INFO_URL)
          return Response.json({ data: { aliyunId: "1234567890" } });
        if (call.url.pathname === "/cli/device/code")
          return Response.json(deviceCodeResponse);
        return Response.json(
          tokenCompleteResponse({
            accessToken: "new-opaque",
            expiresAtMs: BASE_NOW.getTime() + DAY_MS,
          }),
        );
      },
    });
    const original = makeStoredAccount();
    await h.vault.saveAccount(
      original,
      makeEnvelope(original, "expired", BASE_NOW.toISOString()),
    );
    const started = await h.service.startAuth({
      offeringId: OFFERING_ID,
      method: "device-code",
      target: {
        accountId: original.id,
        expectedRecordRevision: h.vault.recordRevision(original.id)!,
      },
    });
    if (started.status !== "pending") throw new Error("expected pending");
    expect(h.calls.map(call => call.url.pathname)).toEqual(["/cli/device/code"]);
    const result = await h.service.finishAuth(started.sessionId);
    expect(result.id).toBe(original.id);
    expect(h.storage.accounts.list()).toHaveLength(1);
    expect((await h.vault.load(original.id)).secrets.accessToken).toBe("new-opaque");
    const lookups = h.calls.filter(call => call.url.href === QIANWEN_ACCOUNT_INFO_URL);
    expect(lookups).toHaveLength(1);
    expect(lookups[0].headers.get("authorization")).toBe("Bearer new-opaque");
  });

  it("rejects stale-binding on revision conflict both before start and concurrently before commit", async () => {
    const h = createHarness({
      respond: call =>
        `${call.url.origin}${call.url.pathname}` === QIANWEN_DEVICE_CODE_URL
          ? Response.json(deviceCodeResponse)
          : Response.json(
              tokenCompleteResponse({
                accessToken: "reauth-token",
                expiresAtMs: BASE_NOW.getTime() + DAY_MS,
                aliyunId: "1234567890",
              }),
            ),
    });
    const original = makeStoredAccount();
    await h.vault.saveAccount(
      original,
      makeEnvelope(
        original,
        "token-v1",
        new Date(BASE_NOW.getTime() + DAY_MS).toISOString(),
      ),
    );
    const rev1 = h.vault.recordRevision(original.id)!;

    // Stale revision at startAuth
    await expect(
      h.service.startAuth({
        offeringId: OFFERING_ID,
        method: "device-code",
        target: { accountId: original.id, expectedRecordRevision: "wrong-rev" },
      }),
    ).rejects.toMatchObject({ code: "stale-binding" });

    // Start with valid rev1, then mutate credentials concurrently before finishAuth
    const started = await h.service.startAuth({
      offeringId: OFFERING_ID,
      method: "device-code",
      target: { accountId: original.id, expectedRecordRevision: rev1 },
    });
    if (started.status !== "pending") throw new Error("expected pending");

    await h.vault.saveAccount(
      original,
      makeEnvelope(
        original,
        "concurrent-token-v2",
        new Date(BASE_NOW.getTime() + DAY_MS).toISOString(),
      ),
    );
    const rev2 = h.vault.recordRevision(original.id)!;
    expect(rev2).not.toBe(rev1);

    await expect(h.service.finishAuth(started.sessionId)).rejects.toMatchObject({
      code: "stale-binding",
    });
    expect((await h.vault.load(original.id)).secrets.accessToken).toBe(
      "concurrent-token-v2",
    );
  });

  it("rejects when context changes, account becomes invisible, or session is cancelled", async () => {
    let ctxId = "ctx-1";
    let visible = new Set(["acc-qwen-1"]);
    const h = createHarness({
      contextId: () => ctxId,
      visibleAccountIds: () => visible,
      respond: call =>
        `${call.url.origin}${call.url.pathname}` === QIANWEN_DEVICE_CODE_URL
          ? Response.json(deviceCodeResponse)
          : Response.json(
              tokenCompleteResponse({
                accessToken: "new-token",
                expiresAtMs: BASE_NOW.getTime() + DAY_MS,
                aliyunId: "1234567890",
              }),
            ),
    });

    const original = makeStoredAccount();
    await h.vault.saveAccount(
      original,
      makeEnvelope(
        original,
        "orig-token",
        new Date(BASE_NOW.getTime() + DAY_MS).toISOString(),
      ),
    );
    const rev = h.vault.recordRevision(original.id)!;

    // Context switch invalidates pending session
    const sCtx = await h.service.startAuth({
      offeringId: OFFERING_ID,
      method: "device-code",
      target: { accountId: original.id, expectedRecordRevision: rev },
    });
    if (sCtx.status !== "pending") throw new Error("expected pending");
    ctxId = "ctx-2";
    await expect(h.service.finishAuth(sCtx.sessionId)).rejects.toMatchObject({
      code: "stale-context",
    });
    expect((await h.vault.load(original.id)).secrets.accessToken).toBe("orig-token");

    // Visibility loss before commit rejects with not-found
    const sVis = await h.service.startAuth({
      offeringId: OFFERING_ID,
      method: "device-code",
      target: { accountId: original.id, expectedRecordRevision: rev },
    });
    if (sVis.status !== "pending") throw new Error("expected pending");
    visible = new Set();
    await expect(h.service.finishAuth(sVis.sessionId)).rejects.toMatchObject({
      code: "not-found",
    });
    expect((await h.vault.load(original.id)).secrets.accessToken).toBe("orig-token");

    // Cancel leaves original account intact
    visible = new Set(["acc-qwen-1"]);
    const sCancel = await h.service.startAuth({
      offeringId: OFFERING_ID,
      method: "device-code",
      target: { accountId: original.id, expectedRecordRevision: rev },
    });
    if (sCancel.status !== "pending") throw new Error("expected pending");
    h.service.cancelAuth(sCancel.sessionId);
    expect(h.auth.getSession(sCancel.sessionId).status).toBe("cancelled");
    await expect(h.auth.finish(sCancel.sessionId)).rejects.toMatchObject({
      code: "authentication",
    });
    await expect(h.service.finishAuth(sCancel.sessionId)).rejects.toMatchObject({
      code: "stale-context",
    });
    expect((await h.vault.load(original.id)).secrets.accessToken).toBe("orig-token");
  });
});
